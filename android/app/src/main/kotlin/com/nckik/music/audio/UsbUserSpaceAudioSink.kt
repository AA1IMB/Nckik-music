package com.nckik.music.audio

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioTrack
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import java.nio.ByteBuffer

@androidx.annotation.OptIn(UnstableApi::class)
class UsbUserSpaceAudioSink(
    context: Context,
    private val delegate: DefaultAudioSink = DefaultAudioSink.Builder(context).setEnableFloatOutput(true).build(),
    @Volatile var mode: UsbExclusiveMode = UsbExclusiveMode.Off,
    private val bitPerfectController: UsbBitPerfectController = UsbBitPerfectController(),
    private val uacEngine: UsbUacEngine = UsbUacEngine(context),
    private val onExclusiveDetached: () -> Unit = {},
    private val onAudioPathChanged: (AudioPathSnapshot) -> Unit = {},
) : ForwardingAudioSink(delegate) {
    private val app = context.applicationContext
    @Volatile private var snapshot = AudioPathSnapshot()
    private var listener: AudioSink.Listener? = null
    private var preferredDevice: AudioDeviceInfo? = null
    private var input: Format? = null
    private var bufferSize = 0
    private var channelMap: IntArray? = null
    private var playing = false
    private var configuredMode = UsbExclusiveMode.Off
    private var usingUac = false
    private var needsDelegateConfig = false
    private var endRequested = false
    private var firstTimestampUs = C.TIME_UNSET
    private var official: BitPerfectNegotiationResult.Activated? = null
    private var callback: AutoCloseable? = null

    fun currentAudioPath(): AudioPathSnapshot = snapshot
    fun isExclusiveActive(): Boolean = snapshot.exclusiveActive
    fun isBitPerfectActive(): Boolean = snapshot.bitPerfect

    private fun publish(path: AudioPathSnapshot) {
        if (snapshot == path) return
        snapshot = path
        onAudioPathChanged(path)
    }

    @Synchronized
    fun setDacHardwareVolume(percent: Int): Boolean {
        if (!usingUac || !uacEngine.setDacHardwareVolume(percent)) return false
        publish(snapshot.copy(dacHardwareVolumePercent = uacEngine.dacInfo?.hardwareVolumePercent))
        return true
    }

    override fun setListener(listener: AudioSink.Listener) {
        this.listener = listener
        delegate.setListener(object : AudioSink.Listener by listener {
            // Kotlin 的接口委托不会转发 Java 接口中带默认实现的方法。
            override fun onPositionAdvancing(playoutStartSystemTimeMs: Long) =
                listener.onPositionAdvancing(playoutStartSystemTimeMs)
            override fun onOffloadBufferEmptying() = listener.onOffloadBufferEmptying()
            override fun onOffloadBufferFull() = listener.onOffloadBufferFull()
            override fun onAudioSinkError(audioSinkError: Exception) = listener.onAudioSinkError(audioSinkError)
            override fun onAudioCapabilitiesChanged() = listener.onAudioCapabilitiesChanged()
            override fun onAudioTrackReleased(config: AudioSink.AudioTrackConfig) = listener.onAudioTrackReleased(config)
            override fun onSilenceSkipped() = listener.onSilenceSkipped()

            override fun onAudioTrackInitialized(config: AudioSink.AudioTrackConfig) {
                val active = official
                if (active != null && (config.encoding != active.negotiatedEncoding ||
                        config.sampleRate != active.negotiatedSampleRate ||
                        config.channelConfig != active.negotiatedChannelMask)
                ) {
                    clearOfficial()
                    publish(systemPath("实际 AudioTrack 格式与协商结果不符"))
                }
                if (!usingUac) {
                    publish(snapshot.copy(
                        outputSampleRateHz = config.sampleRate,
                        outputBitDepth = pcmEncodingToBitDepth(config.encoding),
                        outputChannels = Integer.bitCount(config.channelConfig),
                    ))
                }
                listener.onAudioTrackInitialized(config)
            }
        })
    }

    override fun setVolume(volume: Float) {
        delegate.setVolume(if (official != null) 1f else volume)
    }

    override fun setPreferredDevice(audioDeviceInfo: AudioDeviceInfo?) {
        preferredDevice = audioDeviceInfo
        delegate.setPreferredDevice(official?.device ?: audioDeviceInfo)
    }

    override fun setAudioAttributes(audioAttributes: AudioAttributes) {
        if (official != null && delegate.audioAttributes != audioAttributes) {
            clearOfficial()
            publish(systemPath("音频属性已改变，等待重新协商"))
        }
        delegate.setAudioAttributes(audioAttributes)
    }

    @Synchronized
    override fun configure(inputFormat: Format, specifiedBufferSize: Int, outputChannels: IntArray?) {
        val requested = mode
        val encoding = inputFormat.pcmEncoding
        val rate = inputFormat.sampleRate
        val channels = inputFormat.channelCount
        val depth = pcmEncodingToBitDepth(encoding)
        val source = AudioPathSnapshot(
            sourceCodec = codecNameFromMime(inputFormat.sampleMimeType),
            sourceSampleRateHz = rate.coerceAtLeast(0), sourceBitDepth = depth,
            sourceChannels = channels.coerceAtLeast(0),
        )
        val direct = inputFormat.sampleMimeType == MimeTypes.AUDIO_RAW && rate > 0 && channels > 0 &&
            UsbPcmConverter.supports(encoding) &&
            (outputChannels == null || (outputChannels.size == channels && outputChannels.indices.all { outputChannels[it] == it }))
        val previous = input
        input = inputFormat
        channelMap = outputChannels?.copyOf()
        bufferSize = specifiedBufferSize
        endRequested = false
        if (usingUac && requested == configuredMode && direct &&
            previous?.sampleRate == rate && previous.channelCount == channels && previous.pcmEncoding == encoding &&
            !uacEngine.isDisconnected()
        ) return

        configuredMode = requested
        releaseDevices()
        needsDelegateConfig = false
        var note = if (!direct && requested != UsbExclusiveMode.Off) "当前格式需要系统处理" else ""
        val officialAllowed = delegate.playbackParameters == PlaybackParameters.DEFAULT && !delegate.skipSilenceEnabled
        if (direct && !officialAllowed && requested == UsbExclusiveMode.BitPerfect) {
            note = "变速或跳过静音时无法保证位完美输出"
        }
        if (direct && officialAllowed && (requested == UsbExclusiveMode.Auto || requested == UsbExclusiveMode.BitPerfect)) {
            val mask = Util.getAudioTrackChannelConfig(channels)
            val attributes = delegate.audioAttributes.getAudioAttributesV21().audioAttributes
            when (val result = bitPerfectController.configureForFormat(app, rate, encoding, mask, attributes)) {
                is BitPerfectNegotiationResult.Unavailable -> note = result.reason
                is BitPerfectNegotiationResult.Activated -> {
                    // 默认接收器可能把高位深整数转换成 16 位或浮点；只接受可原样交付的格式。
                    if (result.negotiatedChannelMask == mask && result.negotiatedEncoding == encoding &&
                        delegate.getFormatSupport(inputFormat) == AudioSink.SINK_FORMAT_SUPPORTED_DIRECTLY
                    ) {
                        official = result
                        delegate.setVolume(1f)
                        delegate.setPreferredDevice(result.device)
                        callback = bitPerfectController.registerDeviceCallback(app, {}, {
                            synchronized(this) {
                                if (official === result) {
                                    pauseForDetach()
                                    clearOfficial()
                                    publish(systemPath("USB 音频设备已断开"))
                                }
                            }
                        })
                    } else {
                        bitPerfectController.release(app)
                        note = "系统接收器不能原样输出协商的 PCM 格式"
                    }
                }
            }
        }
        if (direct && official == null &&
            (requested == UsbExclusiveMode.Auto || requested == UsbExclusiveMode.UserSpace)
        ) {
            if (UsbUacNative.isLoaded && uacEngine.open(rate, encoding, channels, ::onUsbDetached)) {
                val alt = uacEngine.activeSetting
                val dac = uacEngine.dacInfo
                if (alt != null && dac != null) {
                    delegate.pause()
                    delegate.flush()
                    usingUac = true
                    if (playing) uacEngine.play()
                    val intact = encoding != C.ENCODING_PCM_FLOAT && alt.bitResolution >= depth
                    publish(source.copy(
                        engineKind = OutputEngineKind.UsbUserSpace, exclusiveActive = true, bitPerfect = intact,
                        outputSampleRateHz = rate, outputBitDepth = alt.bitResolution, outputChannels = alt.channels,
                        outputDeviceLabel = dac.displayName, dacHardwareVolumePercent = dac.hardwareVolumePercent,
                        dspLabel = if (intact) "直通" else "转换为 ${alt.bitResolution} 位 PCM",
                    ))
                    return
                }
                uacEngine.close()
            }
            val reason = if (!UsbUacNative.isLoaded) "未加载 USB 原生库" else "无可用的已授权 USB PCM 通道"
            note = listOf(note, reason).filter(String::isNotEmpty).joinToString("，")
        }
        try {
            delegate.configure(inputFormat, specifiedBufferSize, outputChannels)
            if (playing) delegate.play()
        } catch (e: Exception) {
            clearOfficial()
            publish(source.copy(statusNote = "音频输出配置失败"))
            throw e
        }
        val active = official
        publish(source.copy(
            engineKind = if (active == null) OutputEngineKind.SystemMix else OutputEngineKind.AndroidBitPerfect,
            exclusiveActive = active != null, bitPerfect = active != null,
            outputSampleRateHz = active?.negotiatedSampleRate ?: source.sourceSampleRateHz,
            outputBitDepth = active?.negotiatedBitDepth ?: depth,
            outputChannels = outputChannels?.size ?: source.sourceChannels,
            outputDeviceLabel = active?.deviceLabel.orEmpty(), statusNote = note,
        ))
    }

    @Synchronized
    override fun handleBuffer(buffer: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
        if (usingUac) {
            val count = uacEngine.write(buffer)
            if (count >= 0) {
                if (count > 0 && firstTimestampUs == C.TIME_UNSET) firstTimestampUs = presentationTimeUs
                return !buffer.hasRemaining()
            }
            fallBack()
        }
        if (needsDelegateConfig) {
            val format = checkNotNull(input)
            try {
                delegate.configure(format, bufferSize, channelMap)
                if (playing) delegate.play() else delegate.pause()
                needsDelegateConfig = false
            } catch (_: AudioSink.ConfigurationException) {
                throw AudioSink.WriteException(AudioTrack.ERROR_INVALID_OPERATION, format, true)
            }
        }
        return delegate.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
    }

    override fun play() {
        playing = true
        if (usingUac) uacEngine.play() else delegate.play()
    }

    override fun pause() {
        playing = false
        if (usingUac) uacEngine.pause() else delegate.pause()
    }

    override fun getCurrentPositionUs(sourceEnded: Boolean): Long {
        if (!usingUac) return if (needsDelegateConfig) AudioSink.CURRENT_POSITION_NOT_SET
            else delegate.getCurrentPositionUs(sourceEnded)
        if (uacEngine.isDisconnected()) {
            fallBack()
            return AudioSink.CURRENT_POSITION_NOT_SET
        }
        if (firstTimestampUs == C.TIME_UNSET) return AudioSink.CURRENT_POSITION_NOT_SET
        return firstTimestampUs + uacEngine.playedFrames() * 1_000_000L / snapshot.outputSampleRateHz
    }

    override fun handleDiscontinuity() {
        if (usingUac) {
            flush()
            listener?.onPositionDiscontinuity()
        } else delegate.handleDiscontinuity()
    }

    override fun playToEndOfStream() {
        if (usingUac || needsDelegateConfig) endRequested = true else delegate.playToEndOfStream()
    }

    override fun hasPendingData(): Boolean = when {
        usingUac -> uacEngine.hasPendingData()
        needsDelegateConfig -> false
        else -> delegate.hasPendingData()
    }

    override fun isEnded(): Boolean = if (usingUac || needsDelegateConfig) endRequested && !hasPendingData()
        else delegate.isEnded

    override fun getPlaybackParameters(): PlaybackParameters =
        if (usingUac) PlaybackParameters.DEFAULT else delegate.playbackParameters

    override fun setPlaybackParameters(playbackParameters: PlaybackParameters) {
        if (official != null && playbackParameters != PlaybackParameters.DEFAULT) {
            clearOfficial()
            publish(systemPath("变速时关闭位完美输出"))
        }
        delegate.setPlaybackParameters(playbackParameters)
    }

    override fun setSkipSilenceEnabled(skipSilenceEnabled: Boolean) {
        if (official != null && skipSilenceEnabled) {
            clearOfficial()
            publish(systemPath("跳过静音时关闭位完美输出"))
        }
        delegate.setSkipSilenceEnabled(skipSilenceEnabled)
    }

    override fun getSkipSilenceEnabled(): Boolean = !usingUac && delegate.skipSilenceEnabled

    override fun flush() {
        endRequested = false
        firstTimestampUs = C.TIME_UNSET
        if (usingUac) uacEngine.flush() else delegate.flush()
    }

    private fun systemPath(reason: String) = snapshot.copy(
        engineKind = OutputEngineKind.SystemMix, exclusiveActive = false, bitPerfect = false,
        outputDeviceLabel = "", dacHardwareVolumePercent = null, dspLabel = "直通",
        outputSampleRateHz = snapshot.sourceSampleRateHz, outputBitDepth = snapshot.sourceBitDepth,
        outputChannels = channelMap?.size ?: snapshot.sourceChannels, statusNote = reason,
    )

    private fun clearOfficial() {
        callback?.close()
        callback = null
        bitPerfectController.release(app)
        if (official != null) delegate.setPreferredDevice(preferredDevice)
        official = null
    }

    private fun releaseDevices() {
        clearOfficial()
        if (usingUac) uacEngine.close()
        usingUac = false
        firstTimestampUs = C.TIME_UNSET
    }

    @Synchronized
    private fun onUsbDetached() {
        if (usingUac && uacEngine.activeSetting == null) fallBack()
    }

    private fun pauseForDetach() {
        // 主线程暂停命令抵达前，禁止回退的 AudioTrack 开始播放。
        playing = false
        delegate.pause()
        onExclusiveDetached()
    }

    private fun fallBack() {
        pauseForDetach()
        releaseDevices()
        needsDelegateConfig = true
        publish(systemPath("USB 音频通道已断开，回退至系统输出"))
        listener?.onPositionDiscontinuity()
    }

    @Synchronized
    fun releaseExclusive() {
        if (usingUac) needsDelegateConfig = true
        releaseDevices()
        publish(systemPath(""))
    }

    override fun reset() {
        releaseDevices()
        input = null
        channelMap = null
        playing = false
        needsDelegateConfig = false
        endRequested = false
        delegate.reset()
        publish(AudioPathSnapshot())
    }

    override fun release() {
        reset()
        delegate.release()
    }
}
