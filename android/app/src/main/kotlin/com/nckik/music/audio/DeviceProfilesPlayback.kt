package com.nckik.music.audio

import com.nckik.music.core.DeviceProfiles
import com.nckik.music.data.AppSettingsState
import kotlinx.serialization.json.*

internal data class DeviceScene(val key: String, val kind: String) {
    fun remember(s: AppSettingsState, volume: Double, preset: String = s.peq.activePresetId): AppSettingsState {
        val profile = buildJsonObject {
            put("updatedAt", System.currentTimeMillis())
            put("volume", volume)
            put("peqPresetId", preset)
            put("replayGain", s.replayGain)
            if (kind == "usb") put("exclusive", if (s.usbExclusive == UsbExclusiveMode.Off) "off" else "on")
        }
        return s.copy(deviceProfiles = DeviceProfiles.normalizeDeviceProfiles(JsonObject(s.deviceProfiles + (key to profile))))
    }

    fun restore(s: AppSettingsState, current: Double): Pair<AppSettingsState, Double> {
        val profile = (s.deviceProfiles[key] as? JsonObject)?.takeIf { s.deviceProfilesEnabled }
        fun field(name: String) = (profile?.get(name) as? JsonPrimitive)?.content
        val volume = DeviceProfiles.resolveDeviceVolume(buildJsonObject {
            profile?.let { put("profile", it) }
            put("deviceKind", kind)
            put("currentVolume", current)
            put("safeCapEnabled", s.deviceProfilesEnabled && s.deviceSafeVolumeCap)
            put("safeCapMax", s.deviceSafeVolumeMax)
        })
        val mode = when (if (kind == "usb" && !s.usbExclusiveBlocked) field("exclusive") else null) {
            "off" -> UsbExclusiveMode.Off
            "on" -> if (s.usbExclusive == UsbExclusiveMode.Off) UsbExclusiveMode.Auto else s.usbExclusive
            else -> s.usbExclusive
        }
        return s.copy(
            peq = s.peq.copy(activePresetId = field("peqPresetId") ?: s.peq.activePresetId),
            replayGain = field("replayGain")?.takeUnless { it == "inherit" } ?: s.replayGain,
            usbExclusiveMode = mode.id,
        ) to volume
    }
}
