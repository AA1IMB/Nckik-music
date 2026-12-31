package com.nckik.music.audio

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioMixerAttributes
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.annotation.RequiresApi
import java.util.concurrent.atomic.AtomicBoolean

sealed interface BitPerfectNegotiationResult {
    data class Activated(
        val device: AudioDeviceInfo,
        val negotiatedSampleRate: Int,
        val negotiatedBitDepth: Int,
        val negotiatedEncoding: Int,
        val deviceLabel: String,
        val negotiatedChannelMask: Int = 0,
    ) : BitPerfectNegotiationResult

    data class Unavailable(val reason: String) : BitPerfectNegotiationResult
}

class UsbBitPerfectController {
    private data class Active(
        val device: AudioDeviceInfo,
        val attributes: AudioAttributes,
        val matchedFormat: AudioFormat,
    )

    @Volatile private var active: Active? = null
    val activeDevice: AudioDeviceInfo? get() = active?.device

    private fun AudioDeviceInfo.isUsbOutput() = isSink && when (type) {
        AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET,
        AudioDeviceInfo.TYPE_USB_ACCESSORY -> true
        else -> false
    }

    private fun AudioDeviceInfo.label() = productName?.toString()?.trim().orEmpty().ifBlank { "USB DAC" }

    fun findConnectedUsbOutputDevice(context: Context): AudioDeviceInfo? = runCatching {
        context.getSystemService(AudioManager::class.java)
            ?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)?.firstOrNull { it.isUsbOutput() }
    }.getOrNull()

    fun queryUsbDacCapabilities(context: Context): UsbDacInfo? {
        val device = findConnectedUsbOutputDevice(context) ?: return null
        val candidates = if (Build.VERSION.SDK_INT >= 34) {
            runCatching {
                val manager = context.getSystemService(AudioManager::class.java) ?: return null
                Api34.candidates(manager, device)
            }.getOrDefault(emptyList())
        } else emptyList()
        return UsbDacInfo(
            displayName = device.label(),
            audioDeviceId = device.id,
            supportsOfficialBitPerfect = candidates.any { it.isBitPerfect },
            supportedSampleRates = (device.sampleRates.toList() + candidates.map { it.sampleRate })
                .filter { it > 0 }.distinct().sorted(),
        )
    }

    @Synchronized
    fun configureForFormat(
        context: Context,
        sampleRate: Int,
        encoding: Int,
        channelMask: Int,
        audioAttributes: AudioAttributes,
    ): BitPerfectNegotiationResult {
        if (Build.VERSION.SDK_INT < 34) {
            return BitPerfectNegotiationResult.Unavailable("需要 Android 14+ 才支持官方位完美通道")
        }
        release(context)
        return runCatching {
            val manager = context.getSystemService(AudioManager::class.java)
                ?: return BitPerfectNegotiationResult.Unavailable("音频服务不可用")
            val device = findConnectedUsbOutputDevice(context)
                ?: return BitPerfectNegotiationResult.Unavailable("未连接 USB 音频输出设备")
            val label = device.label()
            val format = Api34.configure(manager, device, audioAttributes, sampleRate, encoding, channelMask)
                ?: return BitPerfectNegotiationResult.Unavailable("设备或系统不支持此格式的位完美输出")
            active = Active(device, audioAttributes, format)
            BitPerfectNegotiationResult.Activated(
                device, format.sampleRate, pcmEncodingToBitDepth(format.encoding),
                format.encoding, label, format.channelMask,
            )
        }.getOrElse {
            release(context)
            BitPerfectNegotiationResult.Unavailable("系统拒绝设置 USB 位完美通道")
        }
    }

    fun applyPreferredDevice(track: AudioTrack) {
        activeDevice?.let { device -> runCatching { track.setPreferredDevice(device) } }
    }

    @Synchronized
    fun release(context: Context) {
        val previous = active ?: return
        active = null
        if (Build.VERSION.SDK_INT >= 34) {
            runCatching {
                context.getSystemService(AudioManager::class.java)?.let { Api34.clear(it, previous) }
            }
        }
    }

    fun registerDeviceCallback(
        context: Context,
        onUsbChanged: (connected: Boolean) -> Unit,
        onActiveUsbDetached: () -> Unit,
    ): AutoCloseable {
        val manager = context.getSystemService(AudioManager::class.java) ?: return AutoCloseable {}
        val closed = AtomicBoolean()
        val callback = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
                if (!closed.get() && addedDevices.any { it.isUsbOutput() }) onUsbChanged(true)
            }

            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
                if (closed.get() || removedDevices.none { it.isUsbOutput() }) return
                val detached = synchronized(this@UsbBitPerfectController) {
                    val id = activeDevice?.id
                    removedDevices.any { it.id == id }.also { if (it) release(context) }
                }
                if (detached) onActiveUsbDetached()
                onUsbChanged(findConnectedUsbOutputDevice(context) != null)
            }
        }
        val handler = Looper.myLooper()?.let { Handler(it) }
        runCatching { manager.registerAudioDeviceCallback(callback, handler) }
            .onFailure { closed.set(true) }
        return AutoCloseable {
            if (closed.compareAndSet(false, true)) runCatching { manager.unregisterAudioDeviceCallback(callback) }
        }
    }

    @RequiresApi(34)
    private object Api34 {
        private fun candidate(attr: AudioMixerAttributes) = MixerCandidate(
            attr.format.encoding, attr.format.sampleRate, attr.format.channelMask,
            attr.mixerBehavior == AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT,
        )

        fun candidates(manager: AudioManager, device: AudioDeviceInfo) =
            manager.getSupportedMixerAttributes(device).map(::candidate)

        fun configure(
            manager: AudioManager,
            device: AudioDeviceInfo,
            attributes: AudioAttributes,
            rate: Int,
            encoding: Int,
            mask: Int,
        ): AudioFormat? {
            val supported = manager.getSupportedMixerAttributes(device)
            val best = selectBestBitPerfectCandidate(supported.map(::candidate), rate, encoding, mask)
                ?: return null
            val matched = supported.first { candidate(it) == best }
            return if (manager.setPreferredMixerAttributes(attributes, device, matched)) matched.format else null
        }

        fun clear(manager: AudioManager, previous: Active) {
            val attributes = previous.attributes
            val device = previous.device
            if (runCatching { manager.clearPreferredMixerAttributes(attributes, device) }.getOrDefault(false)) return
            // 路由切换时首次清除可能被拒绝。仅在原位完美配置仍生效时重试。
            val current = manager.getPreferredMixerAttributes(attributes, device) ?: return
            if (current.mixerBehavior == AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT &&
                current.format == previous.matchedFormat
            ) manager.clearPreferredMixerAttributes(attributes, device)
        }
    }
}
