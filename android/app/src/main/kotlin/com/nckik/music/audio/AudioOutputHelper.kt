package com.nckik.music.audio

import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaRouter2
import android.os.Build
import android.provider.Settings
import kotlin.math.roundToInt

enum class AudioOutputKind(val label: String) {
    Speaker("扬声器"), Bluetooth("蓝牙耳机"), Wired("有线耳机"), Usb("USB 音频"),
    Earpiece("听筒"), Hdmi("HDMI 音频"), Other("其他音频设备"),
}

data class AudioOutputDevice(val label: String, val kind: AudioOutputKind, val active: Boolean)

data class MediaVolumeState(val current: Int, val min: Int, val max: Int, val isMuted: Boolean = false) {
    val fraction: Float
        get() = if (isMuted || max <= min) 0f else ((current - min).toFloat() / (max - min)).coerceIn(0f, 1f)
    val percent: Int get() = (fraction * 100).roundToInt()
    val effectivelyMuted: Boolean get() = isMuted || current <= min
}

object AudioOutputHelper {
    private const val MEDIA_OUTPUT = "com.android.systemui.action.LAUNCH_MEDIA_OUTPUT_DIALOG"
    private const val LEGACY_MEDIA_OUTPUT = "com.android.settings.panel.action.MEDIA_OUTPUT"
    private val mediaAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
        .build()

    fun mediaVolumeState(context: Context): MediaVolumeState {
        val manager = context.getSystemService(AudioManager::class.java) ?: return MediaVolumeState(0, 0, 0)
        return mediaVolumeState(manager)
    }

    fun setMediaVolume(context: Context, volume: Int) {
        val manager = context.getSystemService(AudioManager::class.java) ?: return
        val state = mediaVolumeState(manager)
        val clamped = volume.coerceIn(state.min, state.max.coerceAtLeast(state.min))
        if (clamped > state.min && runCatching { manager.isStreamMute(AudioManager.STREAM_MUSIC) }.getOrDefault(false)) {
            runCatching { manager.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, 0) }
        }
        manager.setStreamVolume(AudioManager.STREAM_MUSIC, clamped, 0)
    }

    private fun mediaVolumeState(manager: AudioManager): MediaVolumeState {
        val stream = AudioManager.STREAM_MUSIC
        val min = if (Build.VERSION.SDK_INT >= 28) manager.getStreamMinVolume(stream) else 0
        val current = manager.getStreamVolume(stream)
        val max = manager.getStreamMaxVolume(stream)
        val muted = runCatching { manager.isStreamMute(stream) }.getOrDefault(false) || current <= min
        return MediaVolumeState(current, min, max, muted)
    }

    fun connectedOutputs(context: Context): List<AudioOutputDevice> {
        val manager = context.getSystemService(AudioManager::class.java) ?: return emptyList()
        val devices = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            .filter { it.type != AudioDeviceInfo.TYPE_REMOTE_SUBMIX && it.type != AudioDeviceInfo.TYPE_TELEPHONY }
        val activeIds = if (Build.VERSION.SDK_INT >= 33) {
            runCatching { manager.getAudioDevicesForAttributes(mediaAttributes).map { it.id }.toSet() }
                .getOrDefault(emptySet())
        } else emptySet()
        val selectedIds = activeIds.intersect(devices.map { it.id }.toSet()).ifEmpty {
            setOfNotNull(inferActiveOutput(manager, devices)?.id)
        }
        return devices.map { device ->
            val kind = classify(device.type)
            val name = device.productName?.toString()?.trim().orEmpty()
            val builtin = kind == AudioOutputKind.Speaker || kind == AudioOutputKind.Earpiece
            val label = if (builtin || name.isBlank() || name.equals(Build.MODEL, ignoreCase = true) || name == kind.label) {
                kind.label
            } else {
                "${if (kind == AudioOutputKind.Bluetooth) "蓝牙" else kind.label} · $name"
            }
            AudioOutputDevice(label, kind, device.id in selectedIds)
        }.groupBy { it.kind to it.label }.values.map { duplicates ->
            duplicates.first().copy(active = duplicates.any { it.active })
        }.sortedWith(compareByDescending<AudioOutputDevice> { it.active }.thenBy { it.kind.ordinal }.thenBy { it.label })
    }

    @Suppress("DEPRECATION")
    private fun inferActiveOutput(manager: AudioManager, devices: List<AudioDeviceInfo>): AudioDeviceInfo? {
        if (Build.VERSION.SDK_INT >= 31 && manager.mode != AudioManager.MODE_NORMAL) {
            val communicationId = runCatching { manager.communicationDevice?.id }.getOrNull()
            devices.firstOrNull { it.id == communicationId }?.let { return it }
        }
        if (manager.isBluetoothA2dpOn) {
            devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP }?.let { return it }
        }
        if (manager.isWiredHeadsetOn) {
            devices.firstOrNull { classify(it.type) == AudioOutputKind.Wired }?.let { return it }
        }
        val priorities = listOf(
            AudioOutputKind.Usb, AudioOutputKind.Bluetooth, AudioOutputKind.Wired, AudioOutputKind.Hdmi,
            AudioOutputKind.Speaker, AudioOutputKind.Earpiece, AudioOutputKind.Other,
        )
        return priorities.firstNotNullOfOrNull { kind -> devices.firstOrNull { classify(it.type) == kind } }
    }

    private fun classify(type: Int): AudioOutputKind = when (type) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER_SAFE -> AudioOutputKind.Speaker
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> AudioOutputKind.Earpiece
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_HEARING_AID,
        AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER, AudioDeviceInfo.TYPE_BLE_BROADCAST -> AudioOutputKind.Bluetooth
        AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
        AudioDeviceInfo.TYPE_LINE_ANALOG, AudioDeviceInfo.TYPE_LINE_DIGITAL -> AudioOutputKind.Wired
        AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_ACCESSORY, AudioDeviceInfo.TYPE_USB_HEADSET -> AudioOutputKind.Usb
        AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_HDMI_ARC, AudioDeviceInfo.TYPE_HDMI_EARC -> AudioOutputKind.Hdmi
        else -> AudioOutputKind.Other
    }

    @Suppress("DEPRECATION")
    fun openSystemMediaOutputSwitcher(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 34 &&
            runCatching { MediaRouter2.getInstance(context).showSystemOutputSwitcher() }.getOrDefault(false)
        ) return true

        if (Build.VERSION.SDK_INT >= 30) {
            val dialog = Intent(MEDIA_OUTPUT).setPackage("com.android.systemui")
                .putExtra("package_name", context.packageName)
            val packages = context.packageManager
            val receiver = packages.queryBroadcastReceivers(dialog, 0)
                .firstOrNull { isAccessibleSystemComponent(context, it.activityInfo) }
            if (receiver != null && runCatching { context.sendBroadcast(dialog) }.isSuccess) return true
            val activity = packages.queryIntentActivities(dialog, 0)
                .firstOrNull { isAccessibleSystemComponent(context, it.activityInfo) }
            if (activity != null && startActivity(context, dialog)) return true

            val panel = Intent(LEGACY_MEDIA_OUTPUT).putExtra("com.android.settings.panel.extra.PACKAGE_NAME", context.packageName)
            val settings = packages.queryIntentActivities(panel, 0)
                .firstOrNull { isAccessibleSystemComponent(context, it.activityInfo) }
            if (settings != null && startActivity(context, panel.setPackage(settings.activityInfo.packageName))) return true
        }
        if (Build.VERSION.SDK_INT >= 29 && startActivity(context, Intent(Settings.Panel.ACTION_VOLUME))) return true
        return startActivity(context, Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
    }

    private fun isAccessibleSystemComponent(context: Context, info: ActivityInfo?): Boolean {
        if (info == null || !info.exported) return false
        val system = info.applicationInfo.flags and (ApplicationInfo.FLAG_SYSTEM or ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)
        val permission = info.permission
        return system != 0 && (permission == null || context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED)
    }

    private fun startActivity(context: Context, intent: Intent): Boolean = runCatching {
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }.isSuccess
}
