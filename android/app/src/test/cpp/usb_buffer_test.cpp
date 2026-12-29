// 使用 NDK 编译后在模拟器运行。只调用生产代码的装包部分，不访问 USB 设备。
#include "../../main/cpp/nckik_usb_audio.cpp"
#include <cassert>
#include <cstdio>
#include <memory>
#include <vector>

static void exercise(unsigned rate, unsigned frame, unsigned ticks) {
    auto engine = std::make_unique<Engine>();
    auto& e = *engine;
    e.frameSize = frame;
    e.maxPacket = 1024;
    e.endpoint = 1;
    e.ticks = ticks;
    e.increment = rate;
    e.ring.limit = bufferLimit(rate, frame);
    e.recovery.threshold = rate * 80 / 1000;
    e.packetCount = ticks / 1000;
    Slot& slot = e.pool[0];
    slot.urb = static_cast<usbdevfs_urb*>(calloc(1, kUrbSize));
    slot.payload = static_cast<uint8_t*>(malloc(e.packetCount * e.maxPacket));
    assert(slot.urb && slot.payload);
    // 从计数器回绕前开始，覆盖跨环尾的非二次幂帧宽。
    e.ring.head.store(UINT32_MAX - 13);
    e.ring.tail.store(UINT32_MAX - 13);
    auto fill = [&](unsigned frames) {
        std::vector<uint8_t> input(frames * frame, 0x7b);
        assert(e.ring.write(input.data(), input.size(), frame) == input.size());
    };
    auto submit = [&]() {
        e.prepare(slot);
        unsigned total = 0, used = 0;
        for (unsigned i = 0; i < e.packetCount; ++i) {
            const unsigned bytes = slot.urb->iso_frame_desc[i].length;
            assert(slot.mediaBytes[i] % frame == 0 && bytes >= slot.mediaBytes[i]);
            for (unsigned j = 0; j < bytes; ++j) {
                const bool audio = j < slot.mediaBytes[i] && !e.muted.load();
                assert(slot.payload[total + j] == (audio ? 0x7b : 0));
            }
            used += slot.mediaBytes[i];
            total += bytes;
        }
        assert(total == static_cast<unsigned>(slot.urb->buffer_length));
        return used / frame;
    };
    // 十秒连续流，44.1 kHz 的余数不得丢失。
    for (int window = 0; window < 100; ++window) {
        fill(rate / 10);
        unsigned count = 0;
        for (int i = 0; i < 100; ++i) count += submit();
        assert(count == rate / 10 && !e.recovery.pending);
    }
    assert(!submit() && e.recovery.pending);
    fill(rate / 100);
    for (int i = 0; i < 10; ++i) assert(!submit());
    fill(rate * 7 / 100);
    unsigned count = 0;
    for (int i = 0; i < 80; ++i) count += submit();
    assert(count == rate * 8 / 100 && e.underruns == 1);
    assert(!submit());
    fill(1);
    for (int i = 0; i < 80; ++i) assert(!submit());
    assert(submit() == 1);
    e.paused.store(true);
    fill(rate / 100);
    assert(!submit() && !e.recovery.pending);
    e.paused.store(false);
    e.muted.store(true);
    count = 0;
    for (int i = 0; i < 10; ++i) count += submit();
    assert(count == rate / 100);
    printf("%u Hz, %u B: OK\n", rate, frame);
}

int main() {
    exercise(44100, 4, 1000);
    exercise(48000, 6, 1000);
    exercise(96000, 6, 8000);
    exercise(192000, 8, 8000);
    exercise(384000, 8, 8000);
    return 0;
}
