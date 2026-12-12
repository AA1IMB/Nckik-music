package com.nckik.music.audio

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

class RhythmFrame(val rms: Float, val bass: Float, val mid: Float, val treble: Float, bands: FloatArray) {
    private val energies = bands.copyOf()
    val bands: FloatArray get() = energies.copyOf()
    internal fun bandAt(index: Int): Float = energies.getOrElse(index) { 0f }

    companion object {
        const val BAND_COUNT = 28
        val SILENT = RhythmFrame(0f, 0f, 0f, 0f, FloatArray(BAND_COUNT))
    }
}

@androidx.annotation.OptIn(UnstableApi::class)
class RhythmAudioProcessor : BaseAudioProcessor() {
    // 奇数表示启用，每次切换递增，以区分连续两次启用采样的结果。
    @Volatile private var analysisVersion = 0
    var enabled: Boolean
        get() = analysisVersion and 1 != 0
        set(value) {
            if (value != enabled) analysisVersion++
        }

    private val samples = FloatArray(FFT_SIZE)
    private val real = FloatArray(FFT_SIZE)
    private val imaginary = FloatArray(FFT_SIZE)
    private val window = FloatArray(FFT_SIZE) { (0.5 - 0.5 * cos(2 * PI * it / (FFT_SIZE - 1))).toFloat() }
    private val reverse = IntArray(FFT_SIZE) { Integer.reverse(it) ushr (32 - FFT_BITS) }
    private val twiddleReal = FloatArray(FFT_SIZE / 2) { cos(-2 * PI * it / FFT_SIZE).toFloat() }
    private val twiddleImaginary = FloatArray(FFT_SIZE / 2) { sin(-2 * PI * it / FFT_SIZE).toFloat() }
    private val bandPowers = FloatArray(RhythmFrame.BAND_COUNT)
    private val bandBinCounts = IntArray(RhythmFrame.BAND_COUNT)
    private var writeIndex = 0
    private var sampleCount = 0
    private var captureVersion = -1
    private var lastAnalysisNs = 0L

    // 音频线程只写入原始数值，读取方在主线程验证版本后构造快照。
    @Volatile private var sequence = 0
    private var publishedVersion = -1
    private var publishedRms = 0f
    private var publishedBass = 0f
    private var publishedMid = 0f
    private var publishedTreble = 0f
    private val publishedBands = FloatArray(RhythmFrame.BAND_COUNT)
    private var consumedSequence = 0

    override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat = inputAudioFormat

    override fun queueInput(inputBuffer: ByteBuffer) {
        val remaining = inputBuffer.remaining()
        if (remaining == 0) return
        val version = analysisVersion
        if (version and 1 != 0) capture(inputBuffer, version)
        val output = replaceOutputBuffer(remaining)
        output.put(inputBuffer)
        output.flip()
    }

    override fun onFlush() {
        captureVersion = -1
        sequence++
        publishedVersion = -1
        sequence++
    }

    /** 由主线程读取尚未发布给界面的最新一帧。 */
    internal fun takeFrame(): RhythmFrame? {
        val version = analysisVersion
        val before = sequence
        if (before == consumedSequence || before and 1 != 0 || version and 1 == 0 || publishedVersion != version) return null
        val frame = RhythmFrame(publishedRms, publishedBass, publishedMid, publishedTreble, publishedBands)
        if (sequence != before || analysisVersion != version) return null
        consumedSequence = before
        return frame
    }

    private fun capture(input: ByteBuffer, version: Int) {
        val encoding = inputAudioFormat.encoding
        val sampleBytes = when (encoding) {
            C.ENCODING_PCM_16BIT -> 2
            C.ENCODING_PCM_24BIT -> 3
            C.ENCODING_PCM_32BIT, C.ENCODING_PCM_FLOAT -> 4
            else -> return
        }
        if (captureVersion != version) {
            captureVersion = version
            writeIndex = 0
            sampleCount = 0
            lastAnalysisNs = 0L
        }
        val channels = inputAudioFormat.channelCount
        if (channels <= 0) return
        val frameBytes = channels * sampleBytes
        val frames = input.remaining() / frameBytes
        if (frames == 0) return
        val retained = minOf(frames, FFT_SIZE)
        var offset = input.position() + (frames - retained) * frameBytes
        repeat(retained) {
            var sum = 0f
            for (channel in 0 until channels) {
                sum += readSample(input, offset + channel * sampleBytes, encoding)
            }
            samples[writeIndex] = sum / channels
            writeIndex = (writeIndex + 1) and (FFT_SIZE - 1)
            offset += frameBytes
        }
        sampleCount = minOf(FFT_SIZE, sampleCount + retained)
        if (sampleCount < FFT_SIZE) return
        val now = System.nanoTime()
        if (lastAnalysisNs != 0L && now - lastAnalysisNs < FRAME_INTERVAL_NS) return
        lastAnalysisNs = now
        analyze(version)
    }

    private fun readSample(input: ByteBuffer, offset: Int, encoding: Int): Float {
        // Media3 的 PCM 缓冲使用原生字节序，24 位格式按小端打包。
        return when (encoding) {
            C.ENCODING_PCM_16BIT -> input.getShort(offset) / 32768f
            C.ENCODING_PCM_24BIT -> {
                val low = input.get(offset).toInt() and 0xff
                val middle = input.get(offset + 1).toInt() and 0xff
                val high = input.get(offset + 2).toInt()
                (low or (middle shl 8) or (high shl 16)) / 8388608f
            }
            C.ENCODING_PCM_32BIT -> input.getInt(offset) / 2147483648f
            else -> {
                val sample = input.getFloat(offset)
                if (sample.isFinite()) sample.coerceIn(-1f, 1f) else 0f
            }
        }
    }

    private fun analyze(version: Int) {
        var squares = 0f
        var sum = 0f
        for (sample in samples) {
            squares += sample * sample
            sum += sample
        }
        val mean = sum / FFT_SIZE
        for (i in 0 until FFT_SIZE) {
            real[reverse[i]] = (samples[(writeIndex + i) and (FFT_SIZE - 1)] - mean) * window[i]
            imaginary[reverse[i]] = 0f
        }
        transform()
        bandPowers.fill(0f)
        bandBinCounts.fill(0)
        var bass = 0f
        var mid = 0f
        var treble = 0f
        var band = 0
        val binWidth = inputAudioFormat.sampleRate.toFloat() / FFT_SIZE
        for (bin in 1..FFT_SIZE / 2) {
            val hz = bin * binWidth
            if (hz < MIN_HZ) continue
            if (hz > MAX_HZ) break
            while (band < bandPowers.lastIndex && hz >= bandEdges[band + 1]) band++
            val power = binPower(bin)
            bandPowers[band] += power
            bandBinCounts[band]++
            when {
                hz < 250 -> bass += power
                hz < 4000 -> mid += power
                else -> treble += power
            }
        }
        sequence++
        publishedVersion = version
        publishedRms = perceptualLevel(sqrt((squares / FFT_SIZE - mean * mean).coerceAtLeast(0f)))
        val energyGain = 2.31f / FFT_SIZE
        publishedBass = perceptualLevel(sqrt(bass) * energyGain)
        publishedMid = perceptualLevel(sqrt(mid) * energyGain)
        publishedTreble = perceptualLevel(sqrt(treble) * energyGain, tiltDb = 6f)
        for (i in bandPowers.indices) {
            val centerHz = bandCenters[i]
            val count = bandBinCounts[i]
            val meanPower = when {
                count > 0 -> bandPowers[i] / count
                centerHz > inputAudioFormat.sampleRate * .5f -> 0f
                else -> {
                    // 低频窄带没有落入 FFT 频点时，在相邻频点之间插值。
                    val centerBin = (centerHz / binWidth).coerceAtLeast(1f)
                    val left = centerBin.toInt().coerceAtMost(FFT_SIZE / 2 - 1)
                    val fraction = centerBin - left
                    binPower(left) * (1f - fraction) + binPower(left + 1) * fraction
                }
            }
            // 汉宁窗使正弦峰值减半，单边频谱再补偿一倍。
            publishedBands[i] = perceptualLevel(sqrt(meanPower) * (4f / FFT_SIZE), bandTilt[i])
        }
        sequence++
    }

    private fun transform() {
        var span = 2
        while (span <= FFT_SIZE) {
            val half = span / 2
            val stride = FFT_SIZE / span
            var block = 0
            while (block < FFT_SIZE) {
                for (i in 0 until half) {
                    val first = block + i
                    val second = first + half
                    val rotation = i * stride
                    val re = real[second] * twiddleReal[rotation] - imaginary[second] * twiddleImaginary[rotation]
                    val im = real[second] * twiddleImaginary[rotation] + imaginary[second] * twiddleReal[rotation]
                    real[second] = real[first] - re
                    imaginary[second] = imaginary[first] - im
                    real[first] += re
                    imaginary[first] += im
                }
                block += span
            }
            span *= 2
        }
    }

    private fun binPower(bin: Int): Float = real[bin] * real[bin] + imaginary[bin] * imaginary[bin]

    private fun perceptualLevel(magnitude: Float, tiltDb: Float = 0f): Float {
        val db = 20f * log10(magnitude + 1e-6f) + tiltDb
        return ((db + 60f) / 48f).coerceIn(0f, 1f)
    }

    private companion object {
        const val FFT_BITS = 12
        const val FFT_SIZE = 1 shl FFT_BITS
        const val FRAME_INTERVAL_NS = 33_000_000L
        const val MIN_HZ = 40f
        const val MAX_HZ = 16_000f
        val bandEdges = FloatArray(RhythmFrame.BAND_COUNT + 1) { index ->
            MIN_HZ * (MAX_HZ / MIN_HZ).pow(index.toFloat() / RhythmFrame.BAND_COUNT)
        }
        val bandCenters = FloatArray(RhythmFrame.BAND_COUNT) { sqrt(bandEdges[it] * bandEdges[it + 1]) }
        val bandTilt = FloatArray(RhythmFrame.BAND_COUNT) {
            (log10(bandCenters[it] / 1000f) / log10(MAX_HZ / 1000f)).coerceIn(0f, 1f) * 8f
        }
    }
}
