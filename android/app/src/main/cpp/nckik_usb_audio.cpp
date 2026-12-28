#include <jni.h>
#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <new>
#include <linux/usbdevice_fs.h>
#include <poll.h>
#include <pthread.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <unistd.h>

namespace {
// 高采样率下为解码线程调度抖动预留约 250 毫秒。普通格式维持原容量。
constexpr unsigned kCapacity = 512 * 1024;
constexpr unsigned bufferLimit(unsigned rate, unsigned frame) {
    const unsigned target = rate * frame / 4;
    return target < 256 * 1024 ? 256 * 1024 : target > kCapacity ? kCapacity : target;
}
static_assert(bufferLimit(48000, 4) == 256 * 1024);
static_assert(bufferLimit(192000, 8) == 384000);
static_assert(bufferLimit(384000, 8) == kCapacity);
constexpr unsigned kPackets = 8;
constexpr unsigned kPool = 16;
constexpr size_t kUrbSize = sizeof(usbdevfs_urb) + kPackets * sizeof(usbdevfs_iso_packet_desc);
static_assert(std::atomic<uint32_t>::is_always_lock_free);

// 单写单读。仅在工作线程退出后清零两个计数器，利用无符号差值处理回绕。
struct Ring {
    uint8_t data[kCapacity];
    unsigned limit = kCapacity;
    std::atomic<uint32_t> head{0}, tail{0};

    unsigned write(const uint8_t* src, unsigned bytes, unsigned frame) {
        const uint32_t w = head.load(std::memory_order_relaxed);
        const unsigned free = limit - (w - tail.load(std::memory_order_acquire));
        if (bytes > free) bytes = free;
        bytes -= bytes % frame;
        const unsigned start = w % kCapacity;
        const unsigned first = bytes < kCapacity - start ? bytes : kCapacity - start;
        memcpy(data + start, src, first);
        memcpy(data, src + first, bytes - first);
        head.store(w + bytes, std::memory_order_release);
        return bytes;
    }

    unsigned read(uint8_t* dst, unsigned bytes) {
        const uint32_t r = tail.load(std::memory_order_relaxed);
        const unsigned available = head.load(std::memory_order_acquire) - r;
        if (bytes > available) bytes = available;
        const unsigned start = r % kCapacity;
        const unsigned first = bytes < kCapacity - start ? bytes : kCapacity - start;
        memcpy(dst, data + start, first);
        memcpy(dst + first, data, bytes - first);
        tail.store(r + bytes, std::memory_order_release);
        return bytes;
    }
};

struct Slot {
    usbdevfs_urb* urb = nullptr;
    uint8_t* payload = nullptr;
    unsigned mediaBytes[kPackets];
    bool active = false;

    ~Slot() {
        free(urb);
        free(payload);
    }
};

struct Engine {
    jlong id;
    Engine* next;
    int fd = -1;
    unsigned endpoint, maxPacket, frameSize, ticks, increment;
    unsigned phase = 0;
    Ring ring;
    Slot pool[kPool];
    unsigned poolSize = 4;
    pthread_t thread;
    bool running = false;
    std::atomic<bool> stop{false}, disconnected{false}, paused{false}, muted{false};
    std::atomic<int64_t> played{0};

    ~Engine() {
        shutdown();
        if (fd >= 0) close(fd);
    }

    void destroy() {
        this->~Engine();
        free(this);
    }

    bool start() {
        stop.store(false);
        running = pthread_create(&thread, nullptr, run, this) == 0;
        if (!running) disconnected.store(true);
        return running;
    }

    void shutdown() {
        if (!running) return;
        stop.store(true);
        pthread_join(thread, nullptr);
        running = false;
    }

    bool submit(Slot& slot) {
        auto* urb = slot.urb;
        memset(urb, 0, kUrbSize);
        urb->type = USBDEVFS_URB_TYPE_ISO;
        urb->flags = USBDEVFS_URB_ISO_ASAP;
        urb->endpoint = endpoint;
        urb->number_of_packets = kPackets;
        urb->buffer = slot.payload;
        for (unsigned i = 0; i < kPackets; ++i) {
            // 分子保留余数，例如全速 44.1 kHz 每十包中有一包为 45 帧。
            phase += increment;
            unsigned frames = phase / ticks;
            phase %= ticks;
            if (frames > maxPacket / frameSize) frames = maxPacket / frameSize;
            const unsigned bytes = frames * frameSize;
            auto* dst = slot.payload + urb->buffer_length;
            const unsigned media = paused.load() ? 0 : ring.read(dst, bytes);
            if (media > 0 && muted.load(std::memory_order_relaxed)) {
                memset(dst, 0, media);
            }
            slot.mediaBytes[i] = media;
            memset(dst + media, 0, bytes - media);
            urb->iso_frame_desc[i].length = bytes;
            urb->buffer_length += bytes;
        }
        int result;
        do {
            result = ioctl(fd, USBDEVFS_SUBMITURB, urb);
        } while (result < 0 && errno == EINTR);
        slot.active = result == 0;
        return slot.active;
    }

    Slot* find(usbdevfs_urb* urb) {
        for (auto& slot : pool) {
            if (slot.urb == urb && slot.active) return &slot;
        }
        return nullptr;
    }

    bool pump() {
        for (unsigned i = 0; i < poolSize; ++i) {
            if (stop.load()) return true;
            if (!submit(pool[i])) return false;
        }
        while (!stop.load()) {
            pollfd pfd{fd, POLLOUT, 0};
            const int result = poll(&pfd, 1, 5);
            if (result < 0 && errno == EINTR) continue;
            if (result < 0 || (pfd.revents & (POLLHUP | POLLERR | POLLNVAL))) return false;
            if (result == 0) continue;
            usbdevfs_urb* urb = nullptr;
            if (ioctl(fd, USBDEVFS_REAPURBNDELAY, &urb) < 0) {
                if (errno == EAGAIN || errno == EINTR) continue;
                // 包括 ENODEV、ESHUTDOWN、EPIPE，终止会话，交由上层回退。
                return false;
            }
            Slot* slot = find(urb);
            if (!slot) return false;
            slot->active = false;
            if (urb->status != 0) return false;
            unsigned frames = 0;
            for (unsigned i = 0; i < kPackets; ++i) {
                const auto& packet = urb->iso_frame_desc[i];
                if (packet.status != 0 || packet.actual_length < slot->mediaBytes[i]) {
                    played.fetch_add(frames);
                    return false;
                }
                frames += slot->mediaBytes[i] / frameSize;
            }
            played.fetch_add(frames);
            if (!stop.load() && !submit(*slot)) return false;
        }
        return true;
    }

    // 提交、撤销和回收均由同一线程执行。dup 与 Java 连接共享完成队列。
    void cancel() {
        unsigned pending = 0;
        for (auto& slot : pool) {
            if (!slot.active) continue;
            ++pending;
            while (ioctl(fd, USBDEVFS_DISCARDURB, slot.urb) < 0 && errno == EINTR) {}
        }
        while (pending > 0) {
            usbdevfs_urb* urb = nullptr;
            if (ioctl(fd, USBDEVFS_REAPURBNDELAY, &urb) < 0) {
                if (errno == EINTR) continue;
                disconnected.store(true);
                break;
            }
            auto* slot = find(urb);
            if (!slot) {
                disconnected.store(true);
                break;
            }
            slot->active = false;
            --pending;
        }
    }

    static void* run(void* arg) {
        auto* engine = static_cast<Engine*>(arg);
        setpriority(PRIO_PROCESS, 0, -19);
        if (!engine->pump()) engine->disconnected.store(true);
        engine->cancel();
        return nullptr;
    }
};

// 数字句柄不复用指针，关闭后再次访问或重复关闭均不会解引用已释放内存。
// 锁只用于 JNI 侧的生命周期管理，USB 工作线程不获取此锁。
pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
Engine* engines = nullptr;
jlong nextId = 1;

struct Guard {
    Guard() { pthread_mutex_lock(&mutex); }
    ~Guard() { pthread_mutex_unlock(&mutex); }
};

Engine* lookup(jlong id) {
    for (Engine* e = engines; e; e = e->next) {
        if (e->id == id) return e;
    }
    return nullptr;
}
} // 匿名命名空间

extern "C" JNIEXPORT jint JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeGetSpeed(JNIEnv*, jclass, jint fd) {
    return ioctl(fd, USBDEVFS_GET_SPEED, 0);
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeOpen(
    JNIEnv*, jclass, jint fd, jint endpointAddress, jint maxPacketSize, jint sampleRate,
    jint channels, jint subframeBytes, jint intervalFrames, jboolean isHighSpeed) {
    if (fd < 0 || endpointAddress < 1 || endpointAddress > 15 ||
        maxPacketSize < 1 || maxPacketSize > 3072 || sampleRate < 1 || sampleRate > 1536000 ||
        channels < 1 || channels > 255 || subframeBytes < 2 || subframeBytes > 4 ||
        intervalFrames < 1 || intervalFrames > 32768 || maxPacketSize < channels * subframeBytes) {
        return 0;
    }
    const unsigned ticks = isHighSpeed ? 8000 : 1000;
    const int64_t increment = static_cast<int64_t>(sampleRate) * intervalFrames;
    if (increment > static_cast<int64_t>(maxPacketSize / (channels * subframeBytes)) * ticks) return 0;
    // 使用原地构造，避免静态链接时引入全局 new 的异常处理依赖。
    void* memory = malloc(sizeof(Engine));
    if (!memory) return 0;
    auto* e = new (memory) Engine;
    e->fd = dup(fd);
    if (e->fd < 0) {
        e->destroy();
        return 0;
    }
    e->endpoint = endpointAddress;
    e->maxPacket = maxPacketSize;
    e->frameSize = channels * subframeBytes;
    e->ring.limit = bufferLimit(sampleRate, e->frameSize);
    e->ticks = ticks;
    e->increment = static_cast<unsigned>(increment);
    // 高速端点每微帧一次时，原四组请求仅覆盖 4 ms，后台线程稍晚唤醒就会断流。
    // 将高速短间隔端点预排到 16 ms，全速和较长间隔仍保持四组。
    if (isHighSpeed && intervalFrames < 4) e->poolSize = kPool / intervalFrames;
    for (unsigned i = 0; i < e->poolSize; ++i) {
        auto& slot = e->pool[i];
        slot.urb = static_cast<usbdevfs_urb*>(calloc(1, kUrbSize));
        slot.payload = static_cast<uint8_t*>(malloc(kPackets * maxPacketSize));
        if (!slot.urb || !slot.payload) {
            e->destroy();
            return 0;
        }
    }
    if (!e->start()) {
        e->destroy();
        return 0;
    }
    Guard guard;
    e->id = nextId++;
    e->next = engines;
    engines = e;
    return e->id;
}

extern "C" JNIEXPORT jint JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeWritableFrames(JNIEnv*, jclass, jlong handle) {
    Guard guard;
    Engine* e = lookup(handle);
    if (!e || e->disconnected.load()) return -1;
    const auto used = e->ring.head.load() - e->ring.tail.load();
    return static_cast<jint>((e->ring.limit - used) / e->frameSize);
}

extern "C" JNIEXPORT jint JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeWrite(
    JNIEnv* env, jclass, jlong handle, jobject data, jint offset, jint length) {
    if (!data || offset < 0 || length < 0 ||
        static_cast<jlong>(offset) + length > env->GetDirectBufferCapacity(data)) return -1;
    auto* src = static_cast<uint8_t*>(env->GetDirectBufferAddress(data));
    if (!src) return -1;
    if (pthread_mutex_trylock(&mutex) != 0) return 0;
    Engine* e = lookup(handle);
    const int result = (!e || e->disconnected.load()) ? -1 :
        static_cast<int>(e->ring.write(src + offset, length, e->frameSize));
    pthread_mutex_unlock(&mutex);
    return result;
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeGetPlayedFrames(JNIEnv*, jclass, jlong handle) {
    Guard guard;
    Engine* e = lookup(handle);
    return e ? e->played.load() : 0;
}

extern "C" JNIEXPORT void JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeSetPaused(JNIEnv*, jclass, jlong handle, jboolean value) {
    Guard guard;
    if (Engine* e = lookup(handle)) e->paused.store(value);
}

extern "C" JNIEXPORT void JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeSetMuted(JNIEnv*, jclass, jlong handle, jboolean value) {
    Guard guard;
    if (Engine* e = lookup(handle)) e->muted.store(value, std::memory_order_relaxed);
}

extern "C" JNIEXPORT void JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeFlush(JNIEnv*, jclass, jlong handle) {
    Guard guard;
    Engine* e = lookup(handle);
    if (!e || e->disconnected.load()) return;
    e->shutdown();
    e->ring.tail.store(0);
    e->ring.head.store(0);
    e->played.store(0);
    e->phase = 0;
    if (!e->disconnected.load()) e->start();
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeIsDisconnected(JNIEnv*, jclass, jlong handle) {
    Guard guard;
    Engine* e = lookup(handle);
    return !e || e->disconnected.load();
}

extern "C" JNIEXPORT void JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeClose(JNIEnv*, jclass, jlong handle) {
    Guard guard;
    Engine** link = &engines;
    while (*link && (*link)->id != handle) link = &(*link)->next;
    if (Engine* e = *link) {
        *link = e->next;
        e->destroy();
    }
}
