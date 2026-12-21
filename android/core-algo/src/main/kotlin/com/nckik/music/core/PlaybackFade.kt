package com.nckik.music.core

import kotlin.math.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

object PlaybackFade {
    @Serializable data class Settings(val crossfadeSec: Double, val fadeOnPause: Boolean, val crossfadeSameAlbumGapless: Boolean)
    @Serializable data class Plan(val mode: String, val reason: String, val fadeOutMs: Int,
        val fadeInMs: Int, val crossfadeMs: Int)
    @Serializable data class Gains(val outGain: Double, val inGain: Double)

    fun normalizeFadeSettings(raw: JsonObject?) = Settings(
        ((raw?.get("crossfadeSec").wireNumber() ?: 0.0).coerceIn(0.0, 12.0) * 10).roundToInt() / 10.0,
        raw?.get("fadeOnPause").wireBoolean() ?: true,
        raw?.get("crossfadeSameAlbumGapless").wireBoolean() ?: true)

    fun resolveTransitionPlan(input: JsonObject): Plan {
        if (input["isBitPerfect"].wireBoolean() == true) return Plan("bypass", "bit-perfect", 0, 0, 0)
        val s = normalizeFadeSettings(input["settings"] as? JsonObject)
        val manual = input["isManualSkip"].wireBoolean() == true
        fun album(key: String) = (input[key] as? JsonObject)?.get("album").wireString().orEmpty().trim()
        if (!manual && input["gaplessEnabled"].wireBoolean() == true && s.crossfadeSameAlbumGapless &&
            album("currentTrack").isNotEmpty() && album("currentTrack") == album("nextTrack")) return Plan("gapless", "same-album", 0, 0, 0)
        if (manual && s.fadeOnPause) return Plan("micro-fade", "manual-skip", 110, 90, 0)
        val ms = ((input["maxCrossfadeSec"].wireNumber() ?: 6.0).coerceIn(0.0, s.crossfadeSec) * 1000).roundToInt()
        if (!manual && ms > 0) return Plan("crossfade", "natural", ms, ms, ms)
        return Plan("none", "disabled", 0, 0, 0)
    }

    fun equalPowerGains(progress: Double): Gains {
        val angle = progress.coerceIn(0.0, 1.0) * PI / 2
        return Gains(cos(angle), sin(angle))
    }

    fun sleepFadeGain(remainingSec: Double, fadeWindowSec: Double = 15.0) = when {
        remainingSec <= 0 -> 0.0
        remainingSec >= fadeWindowSec -> 1.0
        else -> sin(remainingSec / fadeWindowSec * PI / 2)
    }
}
