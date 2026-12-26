package com.nckik.music.audio

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import com.nckik.music.core.BiquadCoeffs
import com.nckik.music.core.EffectivePeq
import com.nckik.music.core.Peq
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.roundToInt

@androidx.annotation.OptIn(UnstableApi::class)
class PeqAudioProcessor : BaseAudioProcessor() {
    @Volatile private var pending: EffectivePeq? = null

    // 以下状态仅由音频线程读写。
    private var compiled: EffectivePeq? = null
    private var compiledRate = 0
    private var stateChannels = 0
    private var stages = emptyArray<BiquadCoeffs>()
    private var z1 = DoubleArray(0)
    private var z2 = DoubleArray(0)

    fun updateEffective(effective: EffectivePeq) {
        // 在发布前复制列表，避免调用方后续修改影响正在处理的缓冲区。
        pending = effective.copy(
            preset = effective.preset.copy(bands = effective.preset.bands.toList()),
            activeBands = effective.activeBands.filter { it.enabled && it.gain != 0.0 },
        )
    }

    private fun EffectivePeq.needsProcessing() = active && !bypassed &&
        (abs(preampLinear - 1.0) >= 1e-7 || activeBands.isNotEmpty())

    fun isProcessingActive(): Boolean = pending?.needsProcessing() == true

    override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat {
        if (inputAudioFormat.sampleRate <= 0 || inputAudioFormat.channelCount <= 0) return AudioFormat.NOT_SET
        return when (inputAudioFormat.encoding) {
            C.ENCODING_PCM_16BIT, C.ENCODING_PCM_24BIT, C.ENCODING_PCM_32BIT,
            C.ENCODING_PCM_FLOAT -> inputAudioFormat
            else -> AudioFormat.NOT_SET
        }
    }

    private fun prepare(effective: EffectivePeq, rate: Int, channels: Int) {
        val count = effective.activeBands.size
        val resize = count != stages.size || channels != stateChannels
        if (compiled !== effective || compiledRate != rate) {
            stages = Array(count) { Peq.computeBiquadCoeffs(effective.activeBands[it], rate.toDouble()) }
            compiled = effective
            compiledRate = rate
            if (!resize) clearDelays()
        }
        if (resize) {
            z1 = DoubleArray(count * channels)
            z2 = DoubleArray(count * channels)
            stateChannels = channels
        }
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        val size = inputBuffer.remaining()
        if (size == 0) return
        val output = replaceOutputBuffer(size)
        val effective = pending
        val format = inputAudioFormat
        if (effective == null || !effective.needsProcessing() || format.bytesPerFrame <= 0) {
            output.put(inputBuffer)
            output.flip()
            return
        }

        val channels = format.channelCount
        prepare(effective, format.sampleRate, channels)
        val originalOrder = inputBuffer.order()
        inputBuffer.order(ByteOrder.LITTLE_ENDIAN)
        output.order(ByteOrder.LITTLE_ENDIAN)
        while (inputBuffer.remaining() >= format.bytesPerFrame) {
            for (ch in 0 until channels) {
                val sample = inputBuffer.readSample(format.encoding)
                // 在进入反馈回路前隔离异常浮点值，避免污染后续帧。
                var x = if (sample.isFinite()) sample * effective.preampLinear else 0.0
                var idx = ch
                for (c in stages) {
                    val y = c.b0 * x + z1[idx]
                    z1[idx] = c.b1 * x - c.a1 * y + z2[idx]
                    z2[idx] = c.b2 * x - c.a2 * y
                    x = y
                    idx += channels
                }
                val result = if (sample.isFinite() && x.isFinite()) x.coerceIn(-1.0, 1.0) else 0.0
                output.writeSample(format.encoding, result)
            }
        }
        inputBuffer.order(originalOrder)
        if (inputBuffer.hasRemaining()) output.put(inputBuffer)
        output.flip()
    }

    private fun clearDelays() {
        z1.fill(0.0)
        z2.fill(0.0)
    }

    override fun onFlush() = clearDelays()

    override fun onReset() = clearDelays()
}

@androidx.annotation.OptIn(UnstableApi::class)
internal fun ByteBuffer.readSample(encoding: Int): Double = when (encoding) {
    C.ENCODING_PCM_16BIT -> short / 32768.0
    C.ENCODING_PCM_24BIT -> {
        val low = short.toInt() and 0xffff
        (low or (get().toInt() shl 16)) / 8388608.0
    }
    C.ENCODING_PCM_32BIT -> int / 2147483648.0
    else -> float.toDouble()
}

@androidx.annotation.OptIn(UnstableApi::class)
internal fun ByteBuffer.writeSample(encoding: Int, x: Double) {
    when (encoding) {
        C.ENCODING_PCM_16BIT -> putShort((x * 32768.0).roundToInt().coerceIn(-32768, 32767).toShort())
        C.ENCODING_PCM_24BIT -> {
            val value = (x * 8388608.0).roundToInt().coerceIn(-8388608, 8388607)
            putShort(value.toShort())
            put((value shr 16).toByte())
        }
        // roundToInt 在超出 Int 范围时饱和到相应的边界值。
        C.ENCODING_PCM_32BIT -> putInt((x * 2147483648.0).roundToInt())
        else -> putFloat(x.toFloat())
    }
}
