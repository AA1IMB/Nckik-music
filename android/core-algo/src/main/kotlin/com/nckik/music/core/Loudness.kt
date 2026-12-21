package com.nckik.music.core

import kotlin.math.*
import kotlinx.serialization.Serializable
import java.math.BigDecimal
import java.math.RoundingMode

object Loudness {
    @Serializable data class Filter(val b0: Double, val b1: Double, val b2: Double, val a1: Double, val a2: Double)
    @Serializable data class Track(val integratedLufs: Double?, val trackGainDb: Double?, val samplePeak: Double,
        val truePeak: Double, val blockEnergies: List<Double>)
    @Serializable data class Album(val albumLufs: Double?, val albumGainDb: Double?, val albumPeak: Double)

    internal val absolute = 10.0.pow((-70 + 0.691) / 10)
    fun normalizeTargetLufs(value: Double?) = value?.takeIf { it.isFinite() }?.coerceIn(-24.0, -10.0) ?: -18.0

    fun designKWeightingFilters(sampleRate: Int): List<Filter> {
        require(sampleRate in 8000..384000) { "采样率无效" }
        fun stage(f: Double, q: Double, shelf: Boolean): Filter {
            val k = tan(PI * f / sampleRate)
            val k2 = k * k
            val d = 1 + k / q + k2
            val h = 10.0.pow(3.999843853973347 / 20)
            val m = h.pow(0.4996667741545416)
            return Filter(
                if (shelf) (h + m * k / q + k2) / d else 1.0,
                if (shelf) 2 * (k2 - h) / d else -2.0,
                if (shelf) (h - m * k / q + k2) / d else 1.0,
                2 * (k2 - 1) / d, (1 - k / q + k2) / d)
        }
        return listOf(stage(1681.974450955533, 0.7071752369554196, true), stage(38.13547087602444, 0.5003270373238773, false))
    }

    internal fun integrate(blocks: List<Double>): Double? {
        if (blocks.isEmpty()) return null
        val threshold = blocks.average() * 0.1
        var sum = 0.0
        var count = 0
        for (z in blocks) if (z > threshold) {
            sum += z
            count++
        }
        return -0.691 + 10 * log10(sum / count)
    }

    fun computeAlbumLoudness(trackBlockLists: List<List<Double>>, trackPeaks: List<Double>, targetLufs: Double = -18.0): Album {
        val pool = buildList { for (list in trackBlockLists) for (z in list) if (z.isFinite() && z > absolute) add(z) }
        val lufs = integrate(pool)
        return Album(lufs, lufs?.let { normalizeTargetLufs(targetLufs) - it },
            trackPeaks.fold(0.0) { v, p -> if (p.isFinite()) max(v, p) else v })
    }

    fun formatReplayGainTags(result: Track, album: Album? = null): Map<String, String> = buildMap {
        // 直接从二进制浮点数舍入，与 JS 的 toFixed 一致。
        fun fixed(value: Double, digits: Int): String {
            val magnitude = BigDecimal(abs(value)).setScale(digits, RoundingMode.HALF_UP).toPlainString()
            return if (value < 0) "-$magnitude" else magnitude
        }
        fun add(scope: String, gain: Double?, peak: Double?) {
            if (gain != null && gain.isFinite()) put("replaygain${scope}Gain", fixed(gain, 2) + " dB")
            if (peak != null && peak.isFinite() && peak > 0) {
                val text = fixed(peak, 6)
                if (text != "0.000000") put("replaygain${scope}Peak", text)
            }
        }
        add("Track", result.trackGainDb, result.truePeak)
        add("Album", album?.albumGainDb, album?.albumPeak)
    }
}

private class Biquad(val filter: Loudness.Filter) {
    private var s1 = 0.0
    private var s2 = 0.0
    fun apply(x: Double): Double = with(filter) {
        val y = b0 * x + s1
        s1 = b1 * x - a1 * y + s2
        s2 = b2 * x - a2 * y
        y
    }
}

// 汉明窗截断的 sinc，每相直流增益归一。第零相直接取原样本，第三相镜像第一相。
private val quarter = doubleArrayOf(
    -0.004943543324663, 0.013803063034349, -0.033324330054876, 0.071811327227205,
    -0.163362581116304, 0.899060898146966, 0.290335879851395, -0.105738568255454,
    0.049236887150793, -0.021901340288485, 0.008316270725821, -0.003293963096746
)
private val half = doubleArrayOf(
    -0.005555892479313, 0.015240669224847, -0.038412939337363, 0.084198597372779,
    -0.184239179733936, 0.628768744952986, 0.628768744952986, -0.184239179733936,
    0.084198597372779, -0.038412939337363, 0.015240669224847, -0.005555892479313
)
private fun interpolate(history: DoubleArray, x: Double): Double {
    var a = 0.0
    var b = 0.0
    var c = 0.0
    for (i in 11 downTo 0) {
        val v = if (i == 0) x else history[i - 1]
        history[i] = v
        a += v * quarter[i]
        b += v * half[i]
        c += v * quarter[11 - i]
    }
    return maxOf(abs(a), abs(b), abs(c))
}

class LoudnessAnalyzer(sampleRate: Int, private val channels: Int) {
    init { require(channels > 0) { "声道数无效" } }
    private val filters = Loudness.designKWeightingFilters(sampleRate)
    private val pre = Array(channels) { Biquad(filters[0]) }
    private val high = Array(channels) { Biquad(filters[1]) }
    private val history = Array(channels) { DoubleArray(12) }
    private val weights = DoubleArray(channels) { i ->
        when {
            channels >= 6 && i == 3 -> 0.0
            i >= (if (channels == 4) 2 else 3) -> 1.41
            else -> 1.0
        }
    }
    private val hop = max(1, (sampleRate * 0.1).roundToInt())
    private val parts = DoubleArray(4)
    private val blocks = mutableListOf<Double>()
    private var frames = 0L
    private var samplePeak = 0.0
    private var truePeak = 0.0

    fun processInterleaved(samples: FloatArray, frameCount: Int = samples.size / channels) =
        feed(samples.size, frameCount) { samples[it].toDouble() }

    fun processInterleaved(samples: DoubleArray, frameCount: Int = samples.size / channels) =
        feed(samples.size, frameCount) { samples[it] }

    private inline fun feed(size: Int, frameCount: Int, sample: (Int) -> Double) {
        require(frameCount in 0..size / channels) { "帧数无效" }
        var pos = 0
        repeat(frameCount) {
            var energy = 0.0
            for (i in 0 until channels) {
                val x = sample(pos++)
                val y = high[i].apply(pre[i].apply(x))
                samplePeak = max(samplePeak, abs(x))
                truePeak = max(truePeak, interpolate(history[i], x))
                energy += weights[i] * y * y
            }
            val part = (frames / hop % 4).toInt()
            if (frames % hop == 0L) parts[part] = 0.0
            parts[part] += energy
            frames++
            if (frames % hop == 0L && frames >= 4 * hop) {
                val z = parts.sum() / (4 * hop)
                if (z > Loudness.absolute) blocks.add(z)
            }
        }
    }

    fun finish(targetLufs: Double = -18.0): Loudness.Track {
        val energies = blocks.toMutableList()
        if (frames in 1L until 4L * hop) {
            val z = parts.sum() / frames
            if (z > Loudness.absolute) energies.add(z)
        }
        var peak = max(samplePeak, truePeak)
        for (channel in history) {
            val tail = channel.copyOf()
            repeat(11) { peak = max(peak, interpolate(tail, 0.0)) }
        }
        val lufs = Loudness.integrate(energies)
        return Loudness.Track(lufs, lufs?.let { Loudness.normalizeTargetLufs(targetLufs) - it }, samplePeak, peak, energies)
    }
}
