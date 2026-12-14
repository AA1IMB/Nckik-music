"""为 Nckik's music Apple Keynote 风格宣传片合成 60 秒 48kHz 立体声原创配乐与逐帧频谱数据。"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, sosfilt

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / ".tmp" / "apple-promo"

SR = 48000
DURATION = 60.0
N = int(SR * DURATION)
FPS = 60
FRAMES = int(DURATION * FPS)  # 3600 帧
BPM = 120.0
BEAT = 60.0 / BPM  # 0.5 秒 / 拍
BAR = BEAT * 4.0   # 2.0 秒 / 小节

# Dm9 -> Bbmaj7 -> Fmaj9 -> Cadd9（Apple 发布会标志性现代抒情和声进行）
CHORDS_MIDI = [
    [50, 57, 60, 64, 69],  # Dm9: D3 A3 C4 E4 A4
    [46, 53, 57, 60, 65],  # Bbmaj7: Bb2 F3 A3 C4 F4
    [41, 53, 57, 60, 64],  # Fmaj9: F2 F3 A3 C4 E4
    [48, 55, 59, 62, 67],  # Cadd9/maj7: C3 G3 B3 D4 G4
]
BASS_MIDI = [38, 34, 41, 36]  # D2, Bb1, F2, C2
ARP_POOL = [
    [62, 64, 69, 72, 74, 76],  # Dm9 亮色琶音音池
    [62, 65, 69, 72, 74, 77],  # Bbmaj7
    [60, 64, 67, 69, 72, 76],  # Fmaj9
    [62, 64, 67, 71, 74, 79],  # Cadd9
]


def midi_hz(m: float) -> float:
    return 440.0 * (2.0 ** ((m - 69.0) / 12.0))


def add_stereo(buf: np.ndarray, t0: float, sig_l: np.ndarray, sig_r: np.ndarray | None = None) -> None:
    """将立体声或单声道片段安全叠加到主缓冲中。"""
    if sig_r is None:
        sig_r = sig_l
    i0 = int(round(t0 * SR))
    if i0 >= N:
        return
    i1 = min(N, i0 + len(sig_l))
    if i1 <= 0:
        return
    src0 = max(0, -i0)
    dst0 = max(0, i0)
    length = i1 - dst0
    buf[dst0:i1, 0] += sig_l[src0:src0 + length]
    buf[dst0:i1, 1] += sig_r[src0:src0 + length]


def pan_stereo(mono: np.ndarray, pan: float) -> tuple[np.ndarray, np.ndarray]:
    """等功率声像定位，pan ∈ [-1, 1]。"""
    angle = (np.clip(pan, -1.0, 1.0) + 1.0) * (math.pi * 0.25)
    return mono * math.cos(angle), mono * math.sin(angle)


def synth_felted_piano(freq: float, dur: float, vel: float = 0.8) -> np.ndarray:
    """温暖毛毡电钢音色：柔和基频 + 渐衰减泛音 + 微弱琴槌瞬态。"""
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float64) / SR
    sig = np.zeros(n, dtype=np.float64)
    # 模拟毛毡钢琴泛音衰减（高次泛音更快收束）
    partials = [
        (1.000, 1.00, 1.45),
        (2.001, 0.34, 2.35),
        (3.003, 0.12, 3.60),
        (4.008, 0.045, 5.20),
        (5.015, 0.018, 7.00),
    ]
    for mult, amp, decay in partials:
        if freq * mult > 14000:
            continue
        env = np.exp(-t * decay)
        # 轻微双弦拍频增加自然呼吸感
        sig += amp * env * (
            0.55 * np.sin(2.0 * math.pi * freq * mult * t)
            + 0.45 * np.sin(2.0 * math.pi * (freq * mult + 0.35) * t + 0.4)
        )
    # 柔和起音包络，避免生硬咔哒
    attack = 1.0 - np.exp(-t / 0.009)
    release = np.clip((dur - t) / 0.08, 0.0, 1.0)
    # 琴槌微弱低频叩击感
    thump = 0.07 * np.exp(-t / 0.012) * np.sin(2.0 * math.pi * 165.0 * t)
    return (sig * attack + thump) * release * vel * 0.28


def synth_glass_chime(freq: float, dur: float, vel: float = 0.7) -> np.ndarray:
    """晶莹液态玻璃钟琴音色：FM 纯净泛音 + 空气感余韵。"""
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float64) / SR
    mod_env = np.exp(-t * 6.5)
    mod = 1.15 * mod_env * np.sin(2.0 * math.pi * freq * 2.756 * t)
    carrier = np.sin(2.0 * math.pi * freq * t + mod)
    overtone = 0.28 * np.exp(-t * 3.8) * np.sin(2.0 * math.pi * freq * 2.0 * t + 0.3)
    shimmer = 0.10 * np.exp(-t * 5.2) * np.sin(2.0 * math.pi * freq * 4.004 * t)
    env = (1.0 - np.exp(-t / 0.004)) * np.exp(-t * 1.95) * np.clip((dur - t) / 0.06, 0.0, 1.0)
    return (carrier + overtone + shimmer) * env * vel * 0.22


def synth_pluck(freq: float, dur: float, vel: float = 0.6) -> np.ndarray:
    """现代电子弹拨琶音音色：清澈干脆、不刺耳。"""
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float64) / SR
    sig = (
        0.65 * np.sin(2.0 * math.pi * freq * t)
        + 0.25 * np.sin(2.0 * math.pi * freq * 2.0 * t) * np.exp(-t * 14.0)
        + 0.12 * np.sin(2.0 * math.pi * freq * 3.0 * t) * np.exp(-t * 22.0)
    )
    env = (1.0 - np.exp(-t / 0.003)) * np.exp(-t * 8.5) * np.clip((dur - t) / 0.02, 0.0, 1.0)
    return sig * env * vel * 0.20


def synth_kick(vel: float = 1.0) -> np.ndarray:
    """紧致 Apple 电子底鼓：干净深沉、无浑浊低频拖尾。"""
    n = int(SR * 0.28)
    t = np.arange(n, dtype=np.float64) / SR
    # 快速音高下潜 138Hz -> 44Hz
    f_t = 44.0 + 94.0 * np.exp(-t / 0.024)
    phase = 2.0 * math.pi * np.cumsum(f_t) / SR
    body = np.sin(phase) * np.exp(-t / 0.075) * (1.0 - np.exp(-t / 0.002))
    click = 0.18 * np.sin(2.0 * math.pi * 1150.0 * t) * np.exp(-t / 0.005)
    return np.tanh((body + click) * 1.15) * vel * 0.44


def synth_hihat(rng: np.random.Generator, dur: float = 0.055, vel: float = 0.5) -> np.ndarray:
    """细腻高频闭镲：高通滤波白噪。"""
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float64) / SR
    noise = rng.standard_normal(n)
    sos = butter(3, [7200, 15500], btype="bandpass", fs=SR, output="sos")
    filt = sosfilt(sos, noise)
    env = (1.0 - np.exp(-t / 0.0015)) * np.exp(-t / (dur * 0.26))
    return filt * env * vel * 0.16


def synth_rimshot(rng: np.random.Generator, vel: float = 0.6) -> np.ndarray:
    """清脆柔和的电子边击/拍手替代音色。"""
    n = int(SR * 0.10)
    t = np.arange(n, dtype=np.float64) / SR
    tone = np.sin(2.0 * math.pi * 410.0 * t) * np.exp(-t / 0.011)
    tone += 0.5 * np.sin(2.0 * math.pi * 1680.0 * t) * np.exp(-t / 0.007)
    noise = sosfilt(butter(2, [1800, 7500], btype="bandpass", fs=SR, output="sos"), rng.standard_normal(n))
    noise *= np.exp(-t / 0.022) * 0.35
    return (tone * 0.55 + noise) * vel * 0.24


def synth_tactile_tick(freq: float = 1320.0, vel: float = 0.45) -> np.ndarray:
    """Apple Bento 卡片弹入时的精致触感微玻璃提示音。"""
    n = int(SR * 0.09)
    t = np.arange(n, dtype=np.float64) / SR
    sig = (
        np.sin(2.0 * math.pi * freq * t) * np.exp(-t / 0.016)
        + 0.4 * np.sin(2.0 * math.pi * freq * 1.5 * t) * np.exp(-t / 0.009)
    )
    return sig * (1.0 - np.exp(-t / 0.0012)) * vel * 0.20


def synth_riser(rng: np.random.Generator, dur: float, vel: float = 0.35) -> tuple[np.ndarray, np.ndarray]:
    """平滑滤波上升转场气流感（Apple 镜头切换专属）。"""
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float64) / SR
    u = t / dur
    # 利用多频正弦扫频 + 带通气流混合，细腻不吵耳
    f_sweep = 180.0 * (2.0 ** (3.4 * u * u))
    phase = 2.0 * math.pi * np.cumsum(f_sweep) / SR
    air = sosfilt(butter(2, [600, 4800], btype="bandpass", fs=SR, output="sos"), rng.standard_normal(n))
    env = (u ** 2.4) * np.clip((1.0 - u) / 0.06, 0.0, 1.0)
    tone = 0.28 * np.sin(phase) + 0.22 * np.sin(phase * 1.5 + 0.5)
    sig_l = (air * 0.38 + tone) * env * vel
    air_r = sosfilt(butter(2, [650, 5000], btype="bandpass", fs=SR, output="sos"), rng.standard_normal(n))
    sig_r = (air_r * 0.38 + tone) * env * vel
    return sig_l, sig_r


def build_pad_track() -> np.ndarray:
    """生成贯穿全曲的温暖宽声场 Juno 模拟弦乐 Pad（带章节包络控制）。"""
    t = np.arange(N, dtype=np.float64) / SR
    pad = np.zeros((N, 2), dtype=np.float64)
    # 每 2 小节（4 秒）换一个和弦，循环覆盖 60 秒（共 15 段）
    seg_dur = BAR * 2.0  # 4.0s
    for idx in range(15):
        t0 = idx * seg_dur
        i0 = int(t0 * SR)
        i1 = min(N, int((t0 + seg_dur + 0.45) * SR))
        ln = i1 - i0
        ts = np.arange(ln, dtype=np.float64) / SR
        chord = CHORDS_MIDI[idx % 4]
        # 平滑交叉淡入淡出
        fade_in = np.clip(ts / 0.45, 0.0, 1.0) ** 1.4
        fade_out = np.clip((seg_dur + 0.45 - ts) / 0.55, 0.0, 1.0) ** 1.4
        env = fade_in * fade_out
        seg_l = np.zeros(ln, dtype=np.float64)
        seg_r = np.zeros(ln, dtype=np.float64)
        for k, m in enumerate(chord):
            f = midi_hz(m)
            # 3 路微失谐模拟温暖合唱
            v_l = (
                np.sin(2.0 * math.pi * (f * 0.9975) * ts + k * 0.7)
                + 0.45 * np.sin(2.0 * math.pi * (f * 2.002) * ts + k)
                + 0.16 * np.sin(2.0 * math.pi * (f * 3.0) * ts)
            )
            v_r = (
                np.sin(2.0 * math.pi * (f * 1.0025) * ts + k * 1.3)
                + 0.45 * np.sin(2.0 * math.pi * (f * 1.998) * ts + k * 0.5)
                + 0.16 * np.sin(2.0 * math.pi * (f * 3.004) * ts)
            )
            seg_l += v_l
            seg_r += v_r
        pad[i0:i1, 0] += seg_l * env * 0.042
        pad[i0:i1, 1] += seg_r * env * 0.042

    # 温暖模拟低通滤除毛刺
    sos_lp = butter(3, 1850.0, btype="lowpass", fs=SR, output="sos")
    pad[:, 0] = sosfilt(sos_lp, pad[:, 0])
    pad[:, 1] = sosfilt(sos_lp, pad[:, 1])

    # 按章节控制 Pad 呼吸起伏
    macro = np.ones(N, dtype=np.float64)
    macro *= np.clip((t - 1.2) / 4.8, 0.0, 1.0) * 0.85 + 0.15  # 开场渐入
    macro *= np.where((t >= 42.0) & (t < 47.0), 1.18, 1.0)     # 白底演播室段更明亮饱满
    macro *= np.where((t >= 47.0) & (t < 54.0), 1.28, 1.0)     # Bento 高潮
    # 54 秒后缓慢回落淡出
    outro = np.where(t >= 54.0, np.exp(-(t - 54.0) / 2.2) * np.clip((60.0 - t) / 1.4, 0.0, 1.0), 1.0)
    macro *= outro
    pad *= macro[:, None]
    return pad


def build_bass_track() -> np.ndarray:
    """温暖深沉的脉冲电子贝斯（11s–54s 驱动全曲律动）。"""
    bass = np.zeros(N, dtype=np.float64)
    # 6s–11s 预热低频 Drone
    t_pre = np.arange(int(5.0 * SR), dtype=np.float64) / SR
    f_d = midi_hz(38)
    drone = (np.sin(2.0 * math.pi * f_d * t_pre) + 0.25 * np.sin(4.0 * math.pi * f_d * t_pre))
    drone *= np.clip(t_pre / 2.0, 0.0, 1.0) * np.clip((5.0 - t_pre) / 0.4, 0.0, 1.0) * 0.16
    i0 = int(6.0 * SR)
    bass[i0:i0 + len(drone)] += drone

    # 11s–54s 同步 120 BPM 八分音符/附点脉冲贝斯
    for beat_i in range(22, 108):  # t = 11.0s .. 53.5s
        t0 = beat_i * BEAT
        # 35.0s–36.0s 短暂停顿制造液态玻璃双机对比张力
        if 35.0 <= t0 < 36.0:
            continue
        chord_idx = int(t0 // 4.0) % 4
        root = BASS_MIDI[chord_idx]
        # 轻微律动跳音：每 4 拍第 4 拍的半拍上行八度
        sub_steps = [(0.0, root, 0.42, 0.95), (0.25, root + (12 if beat_i % 4 == 3 else 0), 0.20, 0.62)]
        for off, note, dur, vel in sub_steps:
            st = t0 + off
            if st >= 54.0:
                continue
            n = int(SR * dur)
            tt = np.arange(n, dtype=np.float64) / SR
            f = midi_hz(note)
            # 模拟正弦+三角暖贝斯
            sig = (
                0.78 * np.sin(2.0 * math.pi * f * tt)
                + 0.28 * np.sin(2.0 * math.pi * f * 2.0 * tt) * np.exp(-tt * 7.0)
                + 0.12 * np.sin(2.0 * math.pi * f * 3.0 * tt) * np.exp(-tt * 14.0)
            )
            env = (1.0 - np.exp(-tt / 0.008)) * np.exp(-tt * 3.2) * np.clip((dur - tt) / 0.025, 0.0, 1.0)
            idx0 = int(st * SR)
            idx1 = min(N, idx0 + n)
            boost = 1.15 if st >= 47.0 else (0.88 if 42.0 <= st < 47.0 else 1.0)
            bass[idx0:idx1] += sig[:idx1 - idx0] * env[:idx1 - idx0] * vel * 0.26 * boost

    sos = butter(3, 320.0, btype="lowpass", fs=SR, output="sos")
    return sosfilt(sos, bass)


def make_reverb_ir(rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    """构造平滑立体声演播厅脉冲响应（约 1.6 秒尾韵，温暖无金属感）。"""
    ir_len = int(SR * 1.65)
    t = np.arange(ir_len, dtype=np.float64) / SR
    decay = np.exp(-t * 3.6) * (1.0 - np.exp(-t / 0.022))
    ir_l = rng.standard_normal(ir_len) * decay
    ir_r = rng.standard_normal(ir_len) * decay
    # 高频自然吸收
    sos = butter(2, 3400.0, btype="lowpass", fs=SR, output="sos")
    ir_l = sosfilt(sos, ir_l)
    ir_r = sosfilt(sos, ir_r)
    # 早期反射微脉冲
    for ms, g_l, g_r in [(18, 0.35, 0.15), (31, 0.14, 0.32), (47, 0.22, 0.19), (68, 0.15, 0.20)]:
        k = int(ms * SR / 1000.0)
        ir_l[k] += g_l
        ir_r[k] += g_r
    norm = max(np.sqrt(np.sum(ir_l ** 2)), np.sqrt(np.sum(ir_r ** 2)), 1e-6)
    return ir_l / norm, ir_r / norm


def compute_sync(stereo: np.ndarray) -> dict:
    """提取 3600 帧 @ 60fps 的精准音频同步数据（频段、能量、节拍脉冲）。"""
    mono = 0.5 * (stereo[:, 0] + stereo[:, 1])
    win_size = 2048
    hop = SR // FPS  # 800 samples/frame
    window = np.hanning(win_size)
    freqs = np.fft.rfftfreq(win_size, d=1.0 / SR)
    edges = np.geomspace(45.0, 14500.0, 33)
    band_masks = [(freqs >= edges[i]) & (freqs < edges[i + 1]) for i in range(32)]

    raw_bars = np.zeros((FRAMES, 32), dtype=np.float64)
    raw_rms = np.zeros(FRAMES, dtype=np.float64)
    for fi in range(FRAMES):
        center = fi * hop + hop // 2
        i0 = center - win_size // 2
        chunk = np.zeros(win_size, dtype=np.float64)
        s0 = max(0, i0)
        s1 = min(N, i0 + win_size)
        d0 = s0 - i0
        if s1 > s0:
            chunk[d0:d0 + (s1 - s0)] = mono[s0:s1]
        raw_rms[fi] = math.sqrt(float(np.mean(chunk * chunk)) + 1e-12)
        mag = np.abs(np.fft.rfft(chunk * window)) / (win_size * 0.25)
        for bi, mask in enumerate(band_masks):
            if np.any(mask):
                val = float(np.sqrt(np.mean(mag[mask] ** 2)))
                # 轻度高频补偿让视觉频谱更均衡
                raw_bars[fi, bi] = val * (1.0 + 0.065 * bi)

    # 稳健归一化 + 电影级平滑攻防包络
    p98 = np.percentile(raw_bars, 98.5, axis=0) + 1e-6
    norm_bars = np.clip((raw_bars / p98) ** 0.72, 0.0, 1.0)
    smooth_bars = np.zeros_like(norm_bars)
    prev = np.zeros(32, dtype=np.float64)
    for fi in range(FRAMES):
        cur = norm_bars[fi]
        alpha = np.where(cur > prev, 0.56, 0.17)
        prev = prev + alpha * (cur - prev)
        smooth_bars[fi] = prev

    rms_norm = np.clip(raw_rms / (np.percentile(raw_rms, 98.0) + 1e-6), 0.0, 1.0)
    bass_arr = np.mean(smooth_bars[:, :6], axis=1)
    mid_arr = np.mean(smooth_bars[:, 6:18], axis=1)
    high_arr = np.mean(smooth_bars[:, 18:], axis=1)

    frames_out = []
    for fi in range(FRAMES):
        t = fi / FPS
        # 120 BPM 精确节拍脉冲包络（仅在有节奏段激活）
        beat_phase = (t % BEAT) / BEAT
        active_beat = 1.0 if (11.0 <= t < 54.0 and not (35.0 <= t < 36.0)) else (0.35 if t < 11.0 else 0.15)
        beat_pulse = math.exp(-beat_phase * 5.8) * active_beat
        frames_out.append({
            "r": round(float(rms_norm[fi]), 3),
            "b": round(float(bass_arr[fi]), 3),
            "m": round(float(mid_arr[fi]), 3),
            "h": round(float(high_arr[fi]), 3),
            "p": round(float(beat_pulse), 3),
            "s": [round(float(x), 3) for x in smooth_bars[fi]],
        })

    return {
        "fps": FPS,
        "duration": DURATION,
        "bpm": BPM,
        "bands": 32,
        "frames": frames_out,
    }


def main() -> None:
    WORK.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(20261213)

    dry = np.zeros((N, 2), dtype=np.float64)
    wet_send = np.zeros((N, 2), dtype=np.float64)
    drums = np.zeros((N, 2), dtype=np.float64)

    # 1. 贯穿全片的毛毡电钢主题（开场独奏、各幕点缀、片尾收束）
    piano_pattern = [
        (0.0, 0, 0.72), (0.5, 2, 0.56), (1.0, 3, 0.64), (1.5, 4, 0.70),
        (2.0, 1, 0.60), (2.5, 3, 0.54), (3.0, 4, 0.68), (3.5, 2, 0.52),
    ]
    for seg in range(14):
        t_seg = seg * 4.0
        if t_seg >= 54.0:
            break
        chord = CHORDS_MIDI[seg % 4]
        section_gain = 1.0 if t_seg < 12.0 else (0.76 if t_seg < 42.0 else 0.92)
        for off, note_idx, vel in piano_pattern:
            t_note = t_seg + off
            if t_note >= 54.0:
                continue
            note = chord[note_idx]
            sig = synth_felted_piano(midi_hz(note), 2.1, vel * section_gain)
            pan = (note - 60) * 0.032
            sl, sr_s = pan_stereo(sig, pan)
            add_stereo(dry, t_note, sl * 0.68, sr_s * 0.68)
            add_stereo(wet_send, t_note, sl * 0.85, sr_s * 0.85)

    # 结尾纯净大九和弦延音（54.0s）+ 标志性单音泛音（56.0s）
    for k, note in enumerate([50, 57, 60, 64, 69, 74]):
        sig = synth_felted_piano(midi_hz(note), 5.6, 0.62 - k * 0.04)
        sl, sr_s = pan_stereo(sig, -0.35 + k * 0.14)
        add_stereo(dry, 54.0 + k * 0.045, sl * 0.65, sr_s * 0.65)
        add_stereo(wet_send, 54.0 + k * 0.045, sl * 1.0, sr_s * 1.0)
    finale_chime = synth_glass_chime(midi_hz(86), 3.8, 0.68)
    add_stereo(wet_send, 56.0, finale_chime * 0.72, finale_chime * 0.72)
    add_stereo(dry, 56.0, finale_chime * 0.35, finale_chime * 0.35)

    # 2. 开场与关键时刻的液态玻璃钟琴高光提示音
    for t_c, m_c, v_c, pan_c in [
        (2.0, 81, 0.65, -0.25),   # 液态玻璃棱镜折射高光
        (4.0, 86, 0.75, 0.20),    # Nckik's music 标题浮现
        (6.0, 76, 0.60, 0.0),     # 双端剪影升起
        (25.0, 84, 0.72, 0.25),   # Android 2.5MB 登场
        (36.0, 88, 0.78, -0.20),  # 毛玻璃 vs 液态玻璃双机展开
        (43.5, 81, 0.62, -0.35),  # 局域网光学互传脉冲 1
        (45.0, 86, 0.68, 0.35),   # 局域网光学互传脉冲 2
    ]:
        ch = synth_glass_chime(midi_hz(m_c), 2.8, v_c)
        sl, sr_s = pan_stereo(ch, pan_c)
        add_stereo(dry, t_c, sl * 0.45, sr_s * 0.45)
        add_stereo(wet_send, t_c, sl * 0.95, sr_s * 0.95)

    # 3. 科技感 16 分音符弹拨琶音（19s–54s，含左右 Ping-Pong 回声）
    step = BEAT * 0.5  # 0.25s（8分音符主脉，优雅不杂乱）
    arp_idx = 0
    t_a = 19.0
    while t_a < 54.0:
        if not (35.0 <= t_a < 36.0):
            chord_i = int(t_a // 4.0) % 4
            pool = ARP_POOL[chord_i]
            note = pool[(arp_idx * 2 + (arp_idx // 6)) % len(pool)]
            # Android 段与高潮段音色更通透晶莹
            if 25.0 <= t_a < 42.0:
                sig = synth_glass_chime(midi_hz(note + 12), 0.75, 0.34 if arp_idx % 2 == 0 else 0.24)
            else:
                sig = synth_pluck(midi_hz(note), 0.48, 0.65 if t_a >= 47.0 else 0.48)
            pan = -0.45 if (arp_idx % 2 == 0) else 0.45
            sl, sr_s = pan_stereo(sig, pan)
            add_stereo(dry, t_a, sl * 0.55, sr_s * 0.55)
            add_stereo(wet_send, t_a, sl * 0.65, sr_s * 0.65)
            # 附点回声
            sl_e, sr_e = pan_stereo(sig * 0.32, -pan)
            add_stereo(wet_send, t_a + 0.375, sl_e, sr_e)
        arp_idx += 1
        t_a += step

    # 4. Act 8 高潮八度主旋律合成器（47s–54s）
    lead_notes = [
        (47.0, 74, 0.9), (48.0, 76, 0.9), (49.0, 81, 1.4), (50.5, 79, 0.45),
        (51.0, 76, 0.9), (52.0, 74, 0.9), (53.0, 72, 0.95),
    ]
    for t_l, m_l, d_l in lead_notes:
        sig = synth_felted_piano(midi_hz(m_l), d_l + 0.6, 0.88) + synth_glass_chime(midi_hz(m_l + 12), d_l + 0.6, 0.42)
        sl, sr_s = pan_stereo(sig, 0.0)
        add_stereo(dry, t_l, sl * 0.55, sr_s * 0.55)
        add_stereo(wet_send, t_l, sl * 0.85, sr_s * 0.85)

    # 5. 极简精准电子鼓组（11s–54s）+ Bento 卡片触感音
    kick_wave = synth_kick(1.0)
    rim_wave = synth_rimshot(rng, 0.72)
    for beat_i in range(22, 108):  # 11.0s .. 53.5s
        t_b = beat_i * BEAT
        if 35.0 <= t_b < 36.0:
            continue
        k_vel = 1.05 if t_b >= 47.0 else (0.78 if 42.0 <= t_b < 47.0 else 0.92)
        add_stereo(drums, t_b, kick_wave * k_vel)
        if beat_i % 2 == 1:
            sl_r, sr_r = pan_stereo(rim_wave * (0.85 if t_b >= 47.0 else 0.62), 0.12)
            add_stereo(drums, t_b, sl_r, sr_r)
        # 16 分音符细腻闭镲
        for sub in range(4):
            ht_t = t_b + sub * (BEAT * 0.25)
            if ht_t >= 54.0:
                continue
            vel_h = [0.28, 0.52, 0.78, 0.42][sub] * (1.1 if t_b >= 47.0 else 0.85)
            hh = synth_hihat(rng, 0.048 if sub != 2 else 0.075, vel_h)
            sl_h, sr_h = pan_stereo(hh, -0.22 if sub % 2 == 0 else 0.24)
            add_stereo(drums, ht_t, sl_h, sr_h)

    # 8 张 Bento 卡片依次弹入的触感微提示音（47.5s .. 51.0s）
    bento_pitches = [880, 987.7, 1174.6, 1318.5, 1396.9, 1568.0, 1760.0, 2093.0]
    for idx, freq in enumerate(bento_pitches):
        t_pop = 47.5 + idx * 0.45
        tk = synth_tactile_tick(freq, 0.46)
        sl_t, sr_t = pan_stereo(tk, -0.35 + idx * 0.10)
        add_stereo(dry, t_pop, sl_t, sr_t)
        add_stereo(wet_send, t_pop, sl_t * 0.4, sr_t * 0.4)

    # 6. 转场气流上升扫频
    for t_start, dur_r, vel_r in [
        (9.8, 1.2, 0.30),    # 进入 Windows 主秀
        (23.8, 1.2, 0.30),   # 甩镜进入 Android
        (40.9, 1.1, 0.28),   # 切入白底演播室双端协同
        (45.9, 1.1, 0.34),   # 切入暗黑 Bento 高潮
    ]:
        rl, rr = synth_riser(rng, dur_r, vel_r)
        add_stereo(wet_send, t_start, rl, rr)

    # 7. Pad 与 Bass 轨道 + 温和侧链呼吸压缩（让底鼓通透有力）
    pad = build_pad_track()
    bass_mono = build_bass_track()

    t_all = np.arange(N, dtype=np.float64) / SR
    beat_phase_all = (t_all % BEAT) / BEAT
    kick_active = (t_all >= 11.0) & (t_all < 54.0) & ~((t_all >= 35.0) & (t_all < 36.0))
    duck = np.where(kick_active, 1.0 - 0.36 * np.exp(-beat_phase_all * 10.0), 1.0)
    pad *= duck[:, None]
    bass_mono *= np.where(kick_active, 1.0 - 0.28 * np.exp(-beat_phase_all * 12.0), 1.0)

    # 8. 演播厅立体声卷积混响
    ir_l, ir_r = make_reverb_ir(rng)
    rev_l = fftconvolve(wet_send[:, 0], ir_l, mode="full")[:N]
    rev_r = fftconvolve(wet_send[:, 1], ir_r, mode="full")[:N]
    # 混响略微交叉增加沉浸空间感
    reverb = np.column_stack([rev_l * 0.78 + rev_r * 0.22, rev_r * 0.78 + rev_l * 0.22]) * 0.42

    # 9. 总线混音与母带处理
    mix = dry + pad + reverb + drums
    mix[:, 0] += bass_mono
    mix[:, 1] += bass_mono

    # 滤除 25Hz 以下超低频直流偏移
    sos_hp = butter(2, 25.0, btype="highpass", fs=SR, output="sos")
    mix[:, 0] = sosfilt(sos_hp, mix[:, 0])
    mix[:, 1] = sosfilt(sos_hp, mix[:, 1])

    # 柔和尾声绝对静音防爆音
    tail_fade = np.clip((DURATION - t_all) / 0.25, 0.0, 1.0)
    head_fade = np.clip(t_all / 0.04, 0.0, 1.0)
    mix *= (tail_fade * head_fade)[:, None]

    # 柔和模拟软限幅 + 归一化至 -1.0 dBFS（0.891）
    mix = np.tanh(mix * 1.18) / np.tanh(1.18)
    peak = float(np.max(np.abs(mix)))
    if peak > 0:
        mix *= 0.891 / peak

    if not np.all(np.isfinite(mix)):
        raise RuntimeError("音频缓冲出现非法值 NaN/Inf")

    rms_db = 20.0 * math.log10(float(np.sqrt(np.mean(mix ** 2))) + 1e-12)
    peak_db = 20.0 * math.log10(float(np.max(np.abs(mix))) + 1e-12)

    pcm16 = np.clip(np.round(mix * 32767.0), -32768, 32767).astype(np.int16)
    wav_path = WORK / "score_apple.wav"
    wavfile.write(wav_path, SR, pcm16)

    sync = compute_sync(mix)
    sync_path = WORK / "audio_sync.json"
    sync_path.write_text(json.dumps(sync, separators=(",", ":")), encoding="utf-8")

    print(f"配乐生成完成: {wav_path} ({wav_path.stat().st_size / 1e6:.2f} MB)")
    print(f"时长: {N / SR:.2f}s | 峰值: {peak_db:.2f} dBFS | RMS: {rms_db:.2f} dBFS")
    print(f"音频同步数据: {sync_path} ({sync_path.stat().st_size / 1e3:.1f} KB, {len(sync['frames'])} 帧)")


if __name__ == "__main__":
    main()
