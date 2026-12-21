package com.nckik.music.core

import kotlin.math.floor
import kotlinx.serialization.json.*

object DeviceProfiles {
    private val controls = Regex("[\\x00-\\x1f\\x7f-\\x9f]")
    private val spaces = Regex("[\\s\\p{Z}\\uFEFF]+")
    private fun clean(value: String) = value.replace(controls, "").trim().take(120)
        .dropLastWhile { it.isHighSurrogate() }.trim()
    fun normalizeDeviceKey(key: String) = clean(key.lowercase().replace(spaces, " "))

    private fun collect(sources: List<JsonObject>, legacy: JsonObject?): JsonObject {
        val result = mutableMapOf<String, JsonObject>()
        for (source in sources) for ((key, value) in source) {
            val k = normalizeDeviceKey(key)
            if (k.isEmpty() || value !is JsonObject) continue
            val timestamp = floor(value["updatedAt"].wireNumber() ?: 0.0).coerceIn(0.0, 9007199254740991.0).toLong()
            if ((result[k]?.get("updatedAt").wireNumber() ?: 0.0) > timestamp) continue
            result[k] = buildJsonObject {
                put("updatedAt", timestamp)
                value["volume"].wireNumber()?.let { put("volume", it.coerceIn(0.0, 1.0)) }
                clean(value["peqPresetId"].wireString().orEmpty()).takeIf { it.isNotEmpty() }?.let { put("peqPresetId", it) }
                value["replayGain"].wireString()?.takeIf { it in listOf("inherit", "off", "track", "album") }?.let { put("replayGain", it) }
                value["exclusive"].wireString()?.takeIf { it in listOf("inherit", "on", "off") }?.let { put("exclusive", it) }
            }
        }
        for ((key, value) in legacy.orEmpty()) {
            val k = normalizeDeviceKey(key)
            val preset = clean(value.wireString().orEmpty())
            if (k.isEmpty() || preset.isEmpty()) continue
            val old = result[k] ?: buildJsonObject { put("updatedAt", 0) }
            if ("peqPresetId" !in old) result[k] = JsonObject(old + ("peqPresetId" to JsonPrimitive(preset)))
        }
        val keys = result.keys.sortedWith(compareByDescending<String> { result[it]?.get("updatedAt").wireNumber() }.thenBy { it })
        return JsonObject(keys.take(48).associateWith { result.getValue(it) })
    }

    fun normalizeDeviceProfiles(raw: JsonObject?, legacyPeqDevicePresets: JsonObject? = null) =
        collect(listOfNotNull(raw), legacyPeqDevicePresets)

    fun mergeDeviceProfiles(base: JsonObject, incoming: JsonObject) = collect(listOf(base, incoming), null)

    fun resolveDeviceVolume(input: JsonObject): Double {
        (input["profile"] as? JsonObject)?.get("volume").wireNumber()?.let { return it.coerceIn(0.0, 1.0) }
        val current = (input["currentVolume"].wireNumber() ?: 0.0).coerceIn(0.0, 1.0)
        if (input["safeCapEnabled"].wireBoolean() == true && input["deviceKind"].wireString() in listOf("usb", "wired", "bluetooth"))
            return minOf(current, (input["safeCapMax"].wireNumber() ?: 0.45).coerceIn(0.0, 1.0))
        return current
    }
}
