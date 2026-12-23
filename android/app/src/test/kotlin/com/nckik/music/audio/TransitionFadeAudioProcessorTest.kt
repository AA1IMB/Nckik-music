package com.nckik.music.audio

import org.junit.Assert.*
import org.junit.Test
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessingPipeline
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.util.UnstableApi
import com.google.common.collect.ImmutableList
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

    @Test fun emptyBufferNeverThrowsInNormalOrExclusiveMode() {
        for (enc in formats) {
            with(processor(enc)) {
                // Media3 管线在启动和刷空阶段会传入 EMPTY_BUFFER，不能触发同缓冲 put 异常。
                queueInput(AudioProcessor.EMPTY_BUFFER)
                assertFalse(output.hasRemaining())
                ramp(true, 90)
                queueInput(AudioProcessor.EMPTY_BUFFER)
                val out = samples(enc, 16)
                assertEquals(16, out.size)
                queueInput(AudioProcessor.EMPTY_BUFFER)

                exclusive = true
                exclusiveGain = 1.0
                flush()
                queueInput(AudioProcessor.EMPTY_BUFFER)
                assertFalse(output.hasRemaining())
                val bytes = ByteArray(48) { it.toByte() }
                queueInput(ByteBuffer.wrap(bytes))
                assertArrayEquals(bytes, ByteArray(bytes.size).also { output.get(it) })
            }
        }
        val invalid = TransitionFadeAudioProcessor()
        assertEquals(AudioFormat.NOT_SET, invalid.configure(AudioFormat(0, 2, C.ENCODING_PCM_16BIT)))
        assertEquals(AudioFormat.NOT_SET, invalid.configure(AudioFormat(44100, 0, C.ENCODING_PCM_16BIT)))
    }

    @Test fun dynamicExclusiveMuteAndBitPerfectAndResetClearsStaleFade() {
        for (enc in formats) {
            with(processor(enc)) {
                exclusive = true
                exclusiveGain = 1.0
                flush()
                val raw = ByteArray(240) { (it + 7).toByte() }
                queueInput(ByteBuffer.wrap(raw))
                assertArrayEquals(raw, ByteArray(raw.size).also { output.get(it) })

                // 不调用 flush() 直接切到 0%，首帧即必须全零静音
                exclusiveGain = 0.0
                queueInput(ByteBuffer.wrap(raw))
                val muted = ByteArray(raw.size).also { output.get(it) }
                assertTrue("dynamic mute must zero first frame for $enc", muted.all { it == 0.toByte() })

                // 切到 45% 再不经 flush() 恢复 100%，首帧即恢复逐字节位完美直通
                exclusiveGain = usbExclusivePercentToLinearGain(45, false)
                samples(enc, 8)
                exclusiveGain = 1.0
                queueInput(ByteBuffer.wrap(raw))
                assertArrayEquals(raw, ByteArray(raw.size).also { output.get(it) })
            }
        }

        // 淡出中途 reset() 并重建，旧淡出指令不得污染新流
        with(processor(C.ENCODING_PCM_FLOAT)) {
            ramp(false, 110)
            samples(C.ENCODING_PCM_FLOAT, 200)
            reset()
            configure(AudioFormat(10000, 1, C.ENCODING_PCM_FLOAT))
            flush()
            val fresh = samples(C.ENCODING_PCM_FLOAT, 32)
            assertEquals(.5, fresh.first(), .0001)
            assertEquals(.5, fresh.last(), .0001)
        }
    }

    @Test fun media3PipelineHandlesEmptyBufferAndUnalignedTail() {
        val peq = PeqAudioProcessor()
        val fade = TransitionFadeAudioProcessor()
        val rhythm = RhythmAudioProcessor()
        val pipeline = AudioProcessingPipeline(ImmutableList.of(peq, fade, rhythm))
        val format = AudioFormat(48_000, 2, C.ENCODING_PCM_16BIT)
        assertEquals(format, pipeline.configure(format))
        pipeline.flush()
        assertTrue(pipeline.isOperational)

        // 启动阶段喂入 EMPTY_BUFFER + 正常双声道帧 + 5 字节非帧对齐缓冲均不得崩溃
        pipeline.queueInput(AudioProcessor.EMPTY_BUFFER)
        assertFalse(pipeline.output.hasRemaining())

        fade.ramp(true, 90)
        val pcm = ByteBuffer.allocateDirect(64).order(ByteOrder.LITTLE_ENDIAN)
        repeat(32) { pcm.putShort(12000) }
        pcm.flip()
        pipeline.queueInput(pcm)
        val out = pipeline.output
        assertEquals(64, out.remaining())
        out.position(out.limit())

        val odd = ByteBuffer.allocateDirect(5).order(ByteOrder.LITTLE_ENDIAN).apply {
            putShort(1000); putShort(2000); put(0x7f); flip()
        }
        pipeline.queueInput(odd)
        assertEquals(5, pipeline.output.remaining())
    }
}
