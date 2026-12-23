package com.nckik.music.audio

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import com.nckik.music.core.PlaybackFade
import com.nckik.music.data.AppSettingsState
import kotlinx.serialization.json.*
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.sin

internal fun transitionPlan(settings: AppSettingsState, album: String, next: String, manual: Boolean = false) =
    PlaybackFade.resolveTransitionPlan(buildJsonObject {
        put("isManualSkip", manual)
        put("gaplessEnabled", settings.gapless)
        putJsonObject("settings") {
            put("crossfadeSec", settings.crossfadeSec)
            put("fadeOnPause", settings.fadeOnPause)
            put("crossfadeSameAlbumGapless", settings.crossfadeSameAlbumGapless)
        }
        putJsonObject("currentTrack") { put("album", album) }
        putJsonObject("nextTrack") { put("album", next) }
    })

@androidx.annotation.OptIn(UnstableApi::class)
internal class TransitionFadeAudioProcessor : BaseAudioProcessor() {
    @Volatile var exclusive = false
    @Volatile var exclusiveGain = 1.0
    @Volatile var sleepGain = 1.0
    private var activeExclusiveGain = 1.0
    private class Ramp(val incoming: Boolean, val ms: Int)
    private data class TrackFadePlan(val durationUs: Long, val halfUs: Long)
    @Volatile private var request: Ramp? = null
    @Volatile private var trackPlan = TrackFadePlan(0L, 0L)
    private var seen: Ramp? = null
    private var start = 1.0
    private var level = 1.0
    private var target = 1.0
    private var frames = 0
    private var index = 0
    private var positionUs = 0L
    private var incomingUs = 0L
    private var outgoingUs = 0L
    private var offset = C.TIME_UNSET

    fun ramp(incoming: Boolean, ms: Int) {
        request = Ramp(incoming, ms)
    }

    fun resetRamp() {
        request = null
    }

    fun plan(durationMs: Long, halfMs: Int) {
        trackPlan = TrackFadePlan(durationMs.coerceAtLeast(0) * 1000L, halfMs.coerceAtLeast(0) * 1000L)
    }

    // 用渲染线程的流偏移定位曲界，避免提前缓冲时依赖界面时钟。
    fun timestamp(timeUs: Long, streamOffsetUs: Long) {
        if (offset != streamOffsetUs) {
            incomingUs = if (exclusive) 0 else outgoingUs
            outgoingUs = 0
            offset = streamOffsetUs
        }
        val nextUs = (timeUs - streamOffsetUs).coerceAtLeast(0)
        if (nextUs + 100000 < positionUs && incomingUs == 0L) outgoingUs = 0
        positionUs = nextUs
    }

    override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat {
        if (inputAudioFormat.sampleRate <= 0 || inputAudioFormat.channelCount <= 0 || inputAudioFormat.bytesPerFrame <= 0) {
            return AudioFormat.NOT_SET
        }
        return when (inputAudioFormat.encoding) {
            C.ENCODING_PCM_16BIT, C.ENCODING_PCM_24BIT, C.ENCODING_PCM_32BIT, C.ENCODING_PCM_FLOAT -> inputAudioFormat
            else -> AudioFormat.NOT_SET
        }
    }

    override fun onFlush() {
        activeExclusiveGain = exclusiveGain.coerceIn(0.0, 1.0)
    }

    override fun onReset() {
        request = null
        seen = null
        start = 1.0
        level = 1.0
        target = 1.0
        frames = 0
        index = 0
        positionUs = 0L
        incomingUs = 0L
        outgoingUs = 0L
        offset = C.TIME_UNSET
        activeExclusiveGain = exclusiveGain.coerceIn(0.0, 1.0)
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        val size = inputBuffer.remaining()
        if (size == 0) return
        val f = inputAudioFormat
        val out = replaceOutputBuffer(size).order(ByteOrder.LITTLE_ENDIAN)
        if (f.bytesPerFrame <= 0 || f.sampleRate <= 0) {
            out.put(inputBuffer).flip()
            return
        }
        val cmd = request
        if (exclusive) {
            seen = null
            level = 1.0
            frames = 0
            incomingUs = 0
            outgoingUs = 0
            val goal = exclusiveGain.coerceIn(0.0, 1.0)
            if (goal >= 0.999999) {
                activeExclusiveGain = 1.0
                out.put(inputBuffer).flip()
                return
            }
            if (goal <= 0.000001) {
                activeExclusiveGain = 0.0
                val n = inputBuffer.remaining()
                inputBuffer.position(inputBuffer.limit())
                repeat(n) { out.put(0) }
                out.flip()
                return
            }
            val order = inputBuffer.order()
            inputBuffer.order(ByteOrder.LITTLE_ENDIAN)
            val step = 1.0 / (f.sampleRate.coerceAtLeast(8_000) * 0.015).coerceAtLeast(1.0)
            while (inputBuffer.remaining() >= f.bytesPerFrame) {
                if (activeExclusiveGain != goal) {
                    activeExclusiveGain = if (activeExclusiveGain < goal) minOf(goal, activeExclusiveGain + step)
                    else maxOf(goal, activeExclusiveGain - step)
                }
                val g = activeExclusiveGain
                repeat(f.channelCount) {
                    val x = inputBuffer.readSample(f.encoding)
                    out.writeSample(f.encoding, x * g)
                }
            }
            inputBuffer.order(order)
            if (inputBuffer.hasRemaining()) out.put(inputBuffer)
            out.flip()
            return
        }
        if (seen !== cmd) {
            seen = cmd
            incomingUs = 0
            outgoingUs = 0
            index = 0
            if (cmd == null) {
                level = 1.0
                frames = 0
            } else {
                start = if (cmd.incoming) 0.0 else level
                target = if (cmd.incoming) 1.0 else 0.0
                frames = (cmd.ms * f.sampleRate / 1000).coerceAtLeast(1)
            }
        }
        val sleep = sleepGain
        val currentPlan = trackPlan
        val end = currentPlan.durationUs
        val half = currentPlan.halfUs
        val limitUs = positionUs + inputBuffer.remaining().toLong() / f.bytesPerFrame * 1000000L / f.sampleRate
        if (sleep == 1.0 && level == 1.0 && index >= frames && positionUs >= incomingUs &&
            (half == 0L || end == 0L || limitUs <= end - half)) {
            positionUs = limitUs
            out.put(inputBuffer).flip()
            return
        }
        if (half > 0 && end > 0 && limitUs >= end - 100000 && positionUs < end) outgoingUs = half
        val order = inputBuffer.order()
        inputBuffer.order(ByteOrder.LITTLE_ENDIAN)
        var n = 0L
        while (inputBuffer.remaining() >= f.bytesPerFrame) {
            if (index < frames) {
                val x = (++index).toDouble() / frames
                level = start + (target - start) * x * x * (3 - 2 * x)
            }
            val t = positionUs + n++ * 1000000L / f.sampleRate
            var gain = sleep * level
            if (t < incomingUs) gain *= sin(t.toDouble() / incomingUs * PI / 2)
            if (half > 0 && end > 0 && t > end - half && t >= incomingUs) {
                gain *= sin((end - t).coerceAtLeast(0).toDouble() / half * PI / 2)
            }
            repeat(f.channelCount) {
                val x = inputBuffer.readSample(f.encoding)
                out.writeSample(f.encoding, x * gain)
            }
        }
        positionUs += n * 1000000L / f.sampleRate
        inputBuffer.order(order)
        if (inputBuffer.hasRemaining()) out.put(inputBuffer)
        out.flip()
    }
}
