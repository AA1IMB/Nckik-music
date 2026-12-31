#include <jni.h>
#include <android/log.h>
#include <time.h>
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
// 系统 releaseInterface 成功只代表接口已释放。仅在音频控制接口仍无驱动时
// 补一次内核重绑，不重置整台设备，不解绑已经接管的系统驱动或其他应用。
template <typename Request>
void restoreAudioDriver(int fd, int controlId, Request request) {
    if (fd < 0 || controlId < 0 || controlId > 255) return;
    usbdevfs_getdriver driver{};
    driver.interface = static_cast<unsigned>(controlId);
    if (request(fd, USBDEVFS_GETDRIVER, &driver) >= 0 || errno != ENODATA) return;
    usbdevfs_ioctl connect{controlId, USBDEVFS_CONNECT, nullptr};
    request(fd, USBDEVFS_IOCTL, &connect);
}

// 兼顾高采样率的供数余量和拖动进度时的内存开销，容量保持为二的幂以支持计数回绕。
constexpr unsigned kCapacity = 4 * 1024 * 1024;
constexpr unsigned bufferLimit(unsigned rate, unsigned frame) {
    const unsigned target = rate * frame;
    return target < 256 * 1024 ? 256 * 1024 : target > kCapacity ? kCapacity : target;
}
static_assert(bufferLimit(48000, 4) == 256 * 1024);
static_assert(bufferLimit(192000, 8) == 1536000);
static_assert(bufferLimit(384000, 8) == 3072000);
static_assert(bufferLimit(768000, 8) == kCapacity);

// 断供后零星到达的 PCM 先积累一小段，避免每个短包都在声音和静音之间反复切换。
// 正常启动不等待，短尾音也有明确的等待上限。只看帧数，不改变采样值或播放时钟。
struct Recovery {
    unsigned threshold = 0, waited = 0;
    bool pending = false;

    constexpr void reset(bool starved = false) {
        pending = starved;
        waited = 0;
    }

    constexpr bool hold(unsigned available, unsigned frames) {
        if (!pending) return false;
        if (!available) return true;
        if (available >= threshold || waited >= threshold) {
            reset();
            return false;
        }
        waited += frames;
        return true;
    }
};
constexpr bool recoveryCheck() {
    Recovery r{3840};
    if (r.hold(1, 48)) return false;
    r.reset(true);
    if (!r.hold(0, 48) || !r.hold(48, 48) || r.hold(3840, 48)) return false;
    r.reset(true);
    for (int i = 0; i < 80; ++i) if (!r.hold(1, 48)) return false;
    return !r.hold(1, 48) && !r.pending;
}
static_assert(recoveryCheck());
// 高速短间隔端点合并微帧，减少线程唤醒。单次提交限制在 48 KiB 内。
constexpr unsigned kPackets = 32;
constexpr unsigned kPool = 40;
struct Schedule {
    unsigned packets, slots;
};
constexpr Schedule schedule(unsigned ticks, unsigned interval, unsigned maxPacket) {
    const unsigned perMs = ticks / 1000;
    unsigned packets = 8;
    while (packets < kPackets && packets * interval < 4 * perMs &&
           packets * 2 * maxPacket <= 48 * 1024) packets *= 2;
    const unsigned duration = packets * interval;
    // PCM 缓存只能抵御解码延迟。另给内核预排约 80 ms，覆盖后台 USB 线程迟醒。
    const unsigned slots = (80 * perMs + duration - 1) / duration;
    return {packets, slots < 4 ? 4 : slots};
}
static_assert(schedule(8000, 1, 1024).packets == 32 && schedule(8000, 1, 1024).slots == 20);
static_assert(schedule(8000, 1, 3072).packets == 16 && schedule(8000, 1, 3072).slots <= kPool);
static_assert(schedule(8000, 2, 1024).slots == 20 && schedule(8000, 4, 1024).slots == 20);
static_assert(schedule(1000, 1, 1023).slots == 10 && schedule(1000, 2, 1023).slots == 5);
constexpr bool queueFull(unsigned queued, int error) {
    return queued >= 2 && (error == EAGAIN || error == ENOSPC || error == ENOMEM);
}
static_assert(queueFull(2, EAGAIN) && !queueFull(1, EAGAIN) && !queueFull(4, ENODEV));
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
    Recovery recovery;
    Slot pool[kPool];
    unsigned poolSize = 4, packetCount = 8;
    // 仅工作线程写入，退出后汇总。只统计恢复过的缺帧，排除启动前及尾音后的静音。
    bool started = false, starved = false;
    unsigned underruns = 0;
    int64_t lastCompletion = 0, maxGapUs = 0;
    pthread_t thread;
    bool running = false;
    std::atomic<bool> stop{false}, disconnected{false}, paused{false}, muted{false}, draining{false};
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
        if (underruns || maxGapUs > 20000) {
            __android_log_print(ANDROID_LOG_INFO, "NckikUAC",
                "供数中断=%u 最大回收间隔=%lldus 每组包数=%u 组数=%u",
                underruns, static_cast<long long>(maxGapUs), packetCount, poolSize);
        }
        lastCompletion = maxGapUs = underruns = 0;
        started = starved = false;
        recovery.reset();
        running = false;
    }

    void prepare(Slot& slot) {
        auto* urb = slot.urb;
        memset(urb, 0, kUrbSize);
        urb->type = USBDEVFS_URB_TYPE_ISO;
        urb->flags = USBDEVFS_URB_ISO_ASAP;
        urb->endpoint = endpoint;
        urb->number_of_packets = packetCount;
        urb->buffer = slot.payload;
        for (unsigned i = 0; i < packetCount; ++i) {
            // 分子保留余数，例如全速 44.1 kHz 每十包中有一包为 45 帧。
            phase += increment;
            unsigned frames = phase / ticks;
            phase %= ticks;
            if (frames > maxPacket / frameSize) frames = maxPacket / frameSize;
            const unsigned bytes = frames * frameSize;
            auto* dst = slot.payload + urb->buffer_length;
            const bool idle = paused.load(std::memory_order_relaxed);
            // 解码器已交付尾帧时不再等下一批数据。只有实际写入设备的帧才推进时钟。
            if (recovery.pending && draining.load(std::memory_order_acquire)) recovery.reset();
            const bool waiting = !idle && recovery.pending && recovery.hold(
                (ring.head.load(std::memory_order_acquire) - ring.tail.load(std::memory_order_relaxed)) / frameSize, frames);
            const unsigned media = idle || waiting ? 0 : ring.read(dst, bytes);
            if (idle) {
                started = starved = false;
                recovery.reset();
            } else if (bytes && !waiting) {
                if (media && starved) ++underruns;
                started = started || media;
                starved = started && media < bytes;
                if (starved) recovery.reset(true);
            }
            if (media > 0 && muted.load(std::memory_order_relaxed)) {
                memset(dst, 0, media);
            }
            slot.mediaBytes[i] = media;
            memset(dst + media, 0, bytes - media);
            urb->iso_frame_desc[i].length = bytes;
            urb->buffer_length += bytes;
        }
    }

    bool submitPrepared(Slot& slot) {
        auto* urb = slot.urb;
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
        Slot* deferred = nullptr;
        for (unsigned i = 0; i < poolSize; ++i) {
            if (stop.load()) return true;
            prepare(pool[i]);
            if (!submitPrepared(pool[i])) {
                // 部分控制器的队列比目标短。保留已经取出的 PCM，回收第一个请求后原样补交。
                if (!queueFull(i, errno)) return false;
                deferred = &pool[i];
                break;
            }
        }
        while (!stop.load()) {
            // 先连续取完已完成的请求，队列空时才等待，避免延迟唤醒后反复轮询。
            usbdevfs_urb* urb = nullptr;
            if (ioctl(fd, USBDEVFS_REAPURBNDELAY, &urb) < 0) {
                if (errno == EINTR) continue;
                if (errno == EAGAIN) {
                    pollfd pfd{fd, POLLOUT, 0};
                    const int result = poll(&pfd, 1, 8);
                    if (result < 0 && errno == EINTR) continue;
                    if (result < 0 || (pfd.revents & (POLLHUP | POLLERR | POLLNVAL))) return false;
                    continue;
                }
                // 包括 ENODEV、ESHUTDOWN、EPIPE，终止会话，交由上层回退。
                return false;
            }
            Slot* slot = find(urb);
            if (!slot) return false;
            slot->active = false;
            if (urb->status != 0) return false;
            timespec ts{};
            clock_gettime(CLOCK_MONOTONIC, &ts);
            const int64_t now = static_cast<int64_t>(ts.tv_sec) * 1000000 + ts.tv_nsec / 1000;
            if (lastCompletion && now - lastCompletion > maxGapUs) maxGapUs = now - lastCompletion;
            lastCompletion = paused.load(std::memory_order_relaxed) ? 0 : now;
            unsigned frames = 0;
            for (unsigned i = 0; i < packetCount; ++i) {
                const auto& packet = urb->iso_frame_desc[i];
                if (packet.status != 0 || packet.actual_length < slot->mediaBytes[i]) {
                    played.fetch_add(frames);
                    return false;
                }
                frames += slot->mediaBytes[i] / frameSize;
            }
            played.fetch_add(frames);
            if (stop.load()) break;
            if (deferred) {
                if (!submitPrepared(*deferred)) return false;
                deferred = nullptr;
            } else {
                prepare(*slot);
                if (!submitPrepared(*slot)) return false;
            }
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
        pthread_setname_np(pthread_self(), "NckikUsbAudio");
        if (setpriority(PRIO_PROCESS, 0, -19) != 0) setpriority(PRIO_PROCESS, 0, -16);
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

extern "C" JNIEXPORT void JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeRestoreAudioDriver(JNIEnv*, jclass, jint fd, jint controlId) {
    restoreAudioDriver(fd, controlId, [](int file, unsigned long op, void* data) {
        int status;
        do {
            status = ioctl(file, op, data);
        } while (status < 0 && errno == EINTR);
        return status;
    });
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
    const unsigned reserve = static_cast<unsigned>(sampleRate) * 80 / 1000;
    const unsigned maxReserve = e->ring.limit / e->frameSize / 3;
    e->recovery.threshold = reserve < maxReserve ? reserve : maxReserve;
    e->ticks = ticks;
    e->increment = static_cast<unsigned>(increment);
    const auto plan = schedule(ticks, intervalFrames, maxPacketSize);
    e->packetCount = plan.packets;
    e->poolSize = plan.slots;
    for (unsigned i = 0; i < e->poolSize; ++i) {
        auto& slot = e->pool[i];
        slot.urb = static_cast<usbdevfs_urb*>(calloc(1, kUrbSize));
        slot.payload = static_cast<uint8_t*>(malloc(e->packetCount * maxPacketSize));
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
    // 单写端已按可写帧数转换完 PCM，此时不能因句柄锁短暂占用而丢掉音量渐变进度。
    Guard guard;
    Engine* e = lookup(handle);
    if (!e || e->disconnected.load()) return -1;
    e->draining.store(false, std::memory_order_release);
    return static_cast<int>(e->ring.write(src + offset, length, e->frameSize));
}

extern "C" JNIEXPORT void JNICALL
Java_com_nckik_music_audio_UsbUacNative_nativeDrain(JNIEnv*, jclass, jlong handle) {
    Guard guard;
    if (Engine* e = lookup(handle)) e->draining.store(true, std::memory_order_release);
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
    e->draining.store(false);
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
