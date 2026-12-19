package com.nckik.music.audio

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.util.UnstableApi
import com.nckik.music.core.EffectivePeq
import com.nckik.music.core.PeqBand
import com.nckik.music.core.PeqPreset
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.random.Random
import org.junit.Assert.*
import org.junit.Test

@androidx.annotation.OptIn(UnstableApi::class)
class PeqAudioProcessorTest {
    private val rate = 48000
    private val formats = listOf(C.ENCODING_PCM_16BIT, C.ENCODING_PCM_24BIT, C.ENCODING_PCM_32BIT, C.ENCODING_PCM_FLOAT)
    private val peak = PeqBand("PK", 1000.0, 6.0, 2.0)

    private fun settings(vararg bands: PeqBand, preamp: Double = 0.0): EffectivePeq {
        val preset = PeqPreset("test", "测试", preamp, bands.toList())
        return EffectivePeq(true, false, preset, preset.id, false, 10.0.pow(preamp / 20), preset.bands)
    }

    private fun processor(encoding: Int, settings: EffectivePeq) = PeqAudioProcessor().apply {
        val format = AudioFormat(rate, 2, encoding)
        assertSame(format, configure(format))
        flush()
        updateEffective(settings)
    }

    private fun PeqAudioProcessor.process(bytes: ByteArray): ByteArray {
        val input = ByteBuffer.allocateDirect(bytes.size).order(ByteOrder.LITTLE_ENDIAN)
        input.put(bytes).flip()
        queueInput(input)
        assertFalse(input.hasRemaining())
        val result = output
        assertEquals(bytes.size, result.remaining())
        return ByteArray(bytes.size).also { result.get(it) }
    }

    private fun encode(encoding: Int, samples: DoubleArray): ByteArray {
        val bytes = AudioFormat(rate, 1, encoding).bytesPerFrame
        val buffer = ByteBuffer.allocate(samples.size * bytes).order(ByteOrder.LITTLE_ENDIAN)
        for (x in samples) {
            when (encoding) {
                C.ENCODING_PCM_16BIT -> buffer.putShort((x * 32768).roundToInt().toShort())
                C.ENCODING_PCM_24BIT -> {
                    val n = (x * 8388608).roundToInt()
                    for (shift in 0..16 step 8) buffer.put((n shr shift).toByte())
                }
                C.ENCODING_PCM_32BIT -> buffer.putInt((x * 2147483648.0).roundToInt())
                else -> buffer.putFloat(x.toFloat())
            }
        }
        return buffer.array()
    }

    private fun decode(encoding: Int, bytes: ByteArray): DoubleArray {
        val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        return DoubleArray(bytes.size / AudioFormat(rate, 1, encoding).bytesPerFrame) {
            when (encoding) {
                C.ENCODING_PCM_16BIT -> buffer.short / 32768.0
                C.ENCODING_PCM_24BIT -> {
                    val low = buffer.get().toInt() and 255
                    val mid = buffer.get().toInt() and 255
                    (low + 256 * mid + 65536 * buffer.get().toInt()) / 8388608.0
                }
                C.ENCODING_PCM_32BIT -> buffer.int / 2147483648.0
                else -> buffer.float.toDouble()
            }
        }
    }

    private fun stereo(left: Int, right: Int, amplitude: Double = 0.2) =
        DoubleArray(2 * (512 + 4800)) { i ->
            val hz = if (i % 2 == 0) left else right
            amplitude * sin(2 * PI * hz * (i / 2) / rate)
        }

    // 跳过前 512 帧，后续两个声道分别取整周期计算均方根之比。
    private fun gainDb(input: DoubleArray, output: DoubleArray, channel: Int): Double {
        var before = 0.0
        var after = 0.0
        for (i in 1024 + channel until input.size step 2) {
            before += input[i] * input[i]
            after += output[i] * output[i]
        }
        return 10 * log10(after / before)
    }

    @Test fun passThroughIsBitExactWhenDisabledOrBypassed() {
        val enabled = settings(peak, preamp = -6.0)
        for (encoding in formats) {
            val p = processor(encoding, enabled)
            val bytes = Random(42).nextBytes(6144)
            for (config in listOf(
                enabled.copy(active = false), enabled.copy(active = false, bypassed = true),
                settings(), settings(peak.copy(enabled = false), peak.copy(gain = 0.0)),
                settings().copy(preampLinear = 1.0 + 1e-8),
            )) {
                p.updateEffective(config)
                assertFalse(p.isProcessingActive())
                assertArrayEquals(bytes, p.process(bytes))
            }
        }
    }

    @Test fun peakingFilterBoostsTargetFrequencyAndLeavesFarFrequencyIntact() {
        val input = stereo(1000, 100)
        val encoding = C.ENCODING_PCM_16BIT
        val p = processor(encoding, settings(peak))
        assertTrue(p.isProcessingActive())
        val output = decode(encoding, p.process(encode(encoding, input)))
        assertEquals(6.0, gainDb(input, output, 0), 0.3)
        assertTrue(abs(gainDb(input, output, 1)) < 0.3)
    }

    @Test fun lowShelfAndHighShelfAndPreampWorkIn24BitAnd32BitAndFloat() {
        val input = stereo(100, 12000)
        val shelves = settings(PeqBand("LSQ", 1000.0, 6.0), PeqBand("HSQ", 3000.0, -6.0))
        for (encoding in formats.drop(1)) {
            val p = processor(encoding, settings(preamp = -6.0))
            val bytes = encode(encoding, input)
            val attenuated = decode(encoding, p.process(bytes))
            assertEquals(0.501, attenuated[240] / input[240], 0.01)
            val expected = decode(encoding, bytes).map { it * 10.0.pow(-0.3) }.toDoubleArray()
            val tolerance = when (encoding) {
                C.ENCODING_PCM_24BIT -> 6e-8
                C.ENCODING_PCM_32BIT -> 2.4e-10
                else -> 1e-8
            }
            assertArrayEquals(expected, attenuated, tolerance)
            p.updateEffective(shelves)
            val filtered = decode(encoding, p.process(bytes))
            assertEquals(6.0, gainDb(input, filtered, 0), 0.3)
            assertEquals(-6.0, gainDb(input, filtered, 1), 0.3)
        }
    }

    @Test fun antiClippingPreventsWrapAroundOnExtremeBoost() {
        val input = stereo(1000, 1000, 0.99)
        for (encoding in formats) {
            val p = processor(encoding, settings(peak.copy(gain = 18.0)))
            val output = decode(encoding, p.process(encode(encoding, input)))
            assertTrue(output.all { it.isFinite() && it in -1.0..1.0 })
            for (i in 1024 until input.size) {
                if (input[i] > 0.2) assertTrue(output[i] > 0.9999)
                if (input[i] < -0.2) assertEquals(-1.0, output[i], 0.0)
            }
        }
    }

    @Test fun flushResetsFilterStateCleanly() {
        val encoding = C.ENCODING_PCM_FLOAT
        val p = processor(encoding, settings(peak))
        val impulse = encode(encoding, doubleArrayOf(0.5, -0.5))
        val zeros = ByteArray(512)
        p.process(impulse)
        assertFalse(p.process(zeros).contentEquals(zeros))
        p.process(impulse)
        p.flush()
        assertArrayEquals(zeros, p.process(zeros))
    }

    @Test fun snapshotSurvivesListMutationAndRecompilesAtNewRate() {
        val encoding = C.ENCODING_PCM_FLOAT
        val bands = mutableListOf(peak)
        val p = processor(encoding, settings().copy(activeBands = bands))
        bands.clear()
        val input = stereo(1000, 100)
        val bytes = encode(encoding, input)
        val split = 800
        val output = p.process(bytes.copyOfRange(0, split)) + p.process(bytes.copyOfRange(split, bytes.size))
        assertArrayEquals(processor(encoding, settings(peak)).process(bytes), output)

        // 采样率减半后，原先的 1000 Hz 波形对应 500 Hz。
        p.configure(AudioFormat(rate / 2, 2, encoding))
        p.flush()
        val changed = decode(encoding, p.process(bytes))
        assertTrue(gainDb(input, changed, 0) < 1.0)
        val target = stereo(2000, 100)
        val boosted = decode(encoding, p.process(encode(encoding, target)))
        assertEquals(6.0, gainDb(target, boosted, 0), 0.3)
    }

    @Test fun rejectsUnsupportedFormats() {
        val p = PeqAudioProcessor()
        assertSame(AudioFormat.NOT_SET, p.configure(AudioFormat(rate, 2, C.ENCODING_AC3)))
        assertSame(AudioFormat.NOT_SET, p.configure(AudioFormat(0, 2, C.ENCODING_PCM_FLOAT)))
        assertSame(AudioFormat.NOT_SET, p.configure(AudioFormat(rate, 0, C.ENCODING_PCM_16BIT)))
    }

    @Test fun nonFiniteFloatSamplesDoNotPoisonFeedback() {
        val encoding = C.ENCODING_PCM_FLOAT
        val p = processor(encoding, settings(peak))
        val input = doubleArrayOf(Double.NaN, Double.POSITIVE_INFINITY, 0.25, -0.25)
        val output = decode(encoding, p.process(encode(encoding, input)))
        assertEquals(0.0, output[0], 0.0)
        assertEquals(0.0, output[1], 0.0)
        assertTrue(output[2] > 0.0 && output[3] < 0.0)
    }
}
