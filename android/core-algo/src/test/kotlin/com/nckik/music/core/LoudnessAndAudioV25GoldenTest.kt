package com.nckik.music.core

import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class LoudnessAndAudioV25GoldenTest {
    private fun analyze(signal: JsonObject): Loudness.Track {
        val rate = signal.getValue("rate").jsonPrimitive.int
        val channels = signal.getValue("channels").jsonPrimitive.int
        val amplitudes = signal.getValue("amplitudes").jsonArray.map { it.jsonPrimitive.double }
        val hz = signal.getValue("hz").jsonPrimitive.double
        val phase = signal.getValue("phase").jsonPrimitive.double
        val hop = (rate * 0.1).roundToInt()
        val analyzer = LoudnessAnalyzer(rate, channels)
        for (start in 0 until hop * amplitudes.size step 733) {
            val frames = minOf(733, hop * amplitudes.size - start)
            val samples = DoubleArray(frames * channels) {
                val n = start + it / channels
                amplitudes[n / hop] * sin(2 * PI * hz * n / rate + phase)
            }
            analyzer.processInterleaved(samples, frames)
        }
        return analyzer.finish(signal.getValue("target").jsonPrimitive.double)
    }

    @Test fun audioVectors() = verifyFixture("loudness") { operation, args ->
        val first = args.first()
        fun numbers(values: JsonElement) = values.jsonArray.map { it.jsonPrimitive.double }
        when (operation) {
            "designKWeightingFilters" -> goldenJson(Loudness.designKWeightingFilters(first.jsonPrimitive.int))
            "analyze" -> goldenJson(analyze(first.jsonObject))
            "computeAlbumLoudness" -> goldenJson(Loudness.computeAlbumLoudness(
                first.jsonArray.map(::numbers), numbers(args[1]), args[2].jsonPrimitive.double))
            "normalizeTargetLufs" -> goldenJson(Loudness.normalizeTargetLufs(first.wireNumber()))
            "formatReplayGainTags" -> with(first.jsonObject) {
                val track = Loudness.Track(null, get("trackGainDb").wireNumber(), 0.0, getValue("truePeak").jsonPrimitive.double, emptyList())
                val album = Loudness.Album(null, get("albumGainDb").wireNumber(), getValue("albumPeak").jsonPrimitive.double)
                goldenJson(Loudness.formatReplayGainTags(track, album))
            }
            "normalizeFadeSettings" -> goldenJson(PlaybackFade.normalizeFadeSettings(first.jsonObject))
            "resolveTransitionPlan" -> goldenJson(PlaybackFade.resolveTransitionPlan(first.jsonObject))
            "equalPowerGains" -> goldenJson(PlaybackFade.equalPowerGains(first.jsonPrimitive.double))
            "sleepFadeGain" -> goldenJson(PlaybackFade.sleepFadeGain(first.jsonPrimitive.double))
            "normalizeDeviceProfiles" -> DeviceProfiles.normalizeDeviceProfiles(first.jsonObject, args[1].jsonObject)
            "mergeDeviceProfiles" -> DeviceProfiles.mergeDeviceProfiles(first.jsonObject, args[1].jsonObject)
            "resolveDeviceVolume" -> goldenJson(DeviceProfiles.resolveDeviceVolume(first.jsonObject))
            "backup" -> {
                val backup = PlaylistCodec.createBackup("test", 1, first.jsonObject)
                PlaylistCodec.decodeBackup(backup.toString()).getValue("settings")
            }
            else -> error("未知音频向量操作 $operation")
        }
    }

    @Test fun limitsAndLfe() {
        val analyzer = LoudnessAnalyzer(48000, 6)
        analyzer.processInterleaved(floatArrayOf(0f, 0f, 0f, 1f, 0f, 0f))
        assertNull(analyzer.finish().integratedLufs)
        assertEquals(1.0, analyzer.finish().samplePeak, 0.0)
        val devices = DeviceProfiles.normalizeDeviceProfiles(buildJsonObject {
            repeat(50) { put("设备$it", buildJsonObject { put("updatedAt", it) }) }
        })
        assertEquals(48, devices.size)
        assertFalse("设备1" in devices)
        assertTrue("设备49" in devices)
        val merged = PlaylistCodec.mergeBackupSettings(buildJsonObject { put("deviceProfiles", devices) },
            fixtureJson.parseToJsonElement("""{"deviceProfiles":{"设备49":{"updatedAt":1}}}""").jsonObject, "merge")
        assertEquals(devices, merged["deviceProfiles"])
    }
}
