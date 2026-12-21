package com.nckik.music.audio

import org.junit.Assert.*
import org.junit.Test
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.util.UnstableApi
import com.nckik.music.data.AppSettingsState
import java.nio.ByteBuffer
import java.nio.ByteOrder

@androidx.annotation.OptIn(UnstableApi::class)
class TransitionFadeAudioProcessorTest {
    private val formats = listOf(C.ENCODING_PCM_16BIT, C.ENCODING_PCM_FLOAT, C.ENCODING_PCM_24BIT, C.ENCODING_PCM_32BIT)
    private fun processor(enc: Int) = TransitionFadeAudioProcessor().apply {
        configure(AudioFormat(10000, 1, enc))
        flush()
    }

    private fun TransitionFadeAudioProcessor.samples(enc: Int, n: Int): List<Double> {
        val input = ByteBuffer.allocate(4 * n).order(ByteOrder.LITTLE_ENDIAN)
        repeat(n) { input.writeSample(enc, .5) }
        input.flip()
        queueInput(input)
        val result = output
        return List(n) { result.readSample(enc) }
    }

    @Test fun microAndSleep() {
        for (enc in formats) with(processor(enc)) {
            ramp(false, 110)
            val out = samples(enc, 1100)
            assertTrue(out.zipWithNext().all { it.first >= it.second })
            assertEquals(.25, out[549], .0001)
            assertEquals(0.0, out.last(), .0001)
            ramp(true, 90)
            val incoming = samples(enc, 900)
            assertEquals(.25, incoming[449], .0001)
            assertEquals(.5, incoming.last(), .0001)
            sleepGain = .25
            assertEquals(.125, samples(enc, 1).single(), .0001)
            sleepGain = 1.0
            assertEquals(.5, samples(enc, 1).single(), .0001)
        }
    }

    @Test fun exclusiveIsByteIdentical() {
        for (enc in formats) with(processor(enc)) {
            exclusive = true
            exclusiveGain = 1.0
            sleepGain = .01
            ramp(false, 100)
            val bytes = ByteArray(240) { it.toByte() }
            queueInput(ByteBuffer.wrap(bytes))
            assertArrayEquals(bytes, ByteArray(bytes.size).also { output.get(it) })
        }
    }

    @Test fun exclusiveMuteZeroesBytesAndSoftwareGainAttenuates() {
        for (enc in formats) with(processor(enc)) {
            exclusive = true
            exclusiveGain = 0.0
            flush()
            val bytes = ByteArray(240) { 0x55 }
            queueInput(ByteBuffer.wrap(bytes))
            val outBytes = ByteArray(240).also { output.get(it) }
            assertTrue("format $enc must output literal zeros when muted", outBytes.all { it == 0.toByte() })

            val targetGain = usbExclusivePercentToLinearGain(45, false)
            exclusiveGain = targetGain
            flush()
            val out = samples(enc, 40)
            assertEquals(0.5 * targetGain, out.last(), 0.002)
        }
    }

    @Test fun naturalBoundaryAndGapless() {
        val s = AppSettingsState(crossfadeSec = 3)
        assertEquals(0, transitionPlan(s, "甲", "甲").crossfadeMs)
        val half = transitionPlan(s, "甲", "乙").crossfadeMs / 2
        assertEquals(1500, half)
        val enc = C.ENCODING_PCM_FLOAT
        with(processor(enc)) {
            plan(5000, half)
            timestamp(3500000, 0)
            val out = samples(enc, 15000)
            assertEquals(.5, out.first(), .0001)
            assertTrue(out.last() < .001)
            timestamp(5000000, 5000000)
            val incoming = samples(enc, 15000)
            assertEquals(0.0, incoming.first(), .0001)
            assertEquals(.5, incoming.last(), .0001)
        }
    }
}
