package com.nckik.music.core

import kotlinx.serialization.Serializable
import kotlin.math.log10
import kotlin.math.pow

object ReplayGain {
    @Serializable
    data class Tags(
        val trackGainDb: Double? = null,
        val trackPeak: Double? = null,
        val albumGainDb: Double? = null,
        val albumPeak: Double? = null,
        val tg: Double? = null,
        val tp: Double? = null,
        val ag: Double? = null,
        val ap: Double? = null,
    )

    /** 元数据读取器可以提供数字、字符串或含 dB / ratio 的对象。 */
    data class Metadata(
        val common: Map<String, Any?> = emptyMap(),
        val native: Map<String, List<NativeTag>> = emptyMap(),
    )

    data class NativeTag(val id: String, val value: Any?)

    @Serializable
    data class Track(val rg: Tags? = null)

    @Serializable
    data class Settings(
        val replayGain: String = "off",
        val rgPreamp: Double = 0.0,
        val rgBypassBitPerfect: Boolean = false,
    ) {
        constructor(replayGain: String, rgPreamp: String, rgBypassBitPerfect: Boolean = false) :
            this(replayGain, parsePreamp(rgPreamp), rgBypassBitPerfect)
    }

    @Serializable
    data class Playback(val isExclusive: Boolean, val vol: Double, val muted: Boolean)

    @Serializable
    data class Gain(val active: Boolean, val gain: Double, val db: Double, val mode: String, val bypassed: Boolean)

    private val fields = listOf(
        "replaygain_track_gain", "replaygain_track_peak", "replaygain_album_gain", "replaygain_album_peak",
    )
    private val valuePattern = Regex(
        """([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)[\s\p{Z}\uFEFF]*(dB)?""",
        RegexOption.IGNORE_CASE,
    )
    private val tagPrefix = Regex("^TXXX[:/]", RegexOption.IGNORE_CASE)
    private val edgeSpace = Regex("""^[\s\p{Z}\uFEFF]+|[\s\p{Z}\uFEFF]+$""")
    private val decimal = Regex("""[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|Infinity)""")

    fun parseReplayGain(meta: Metadata): Tags? {
        val values = Array<Double?>(fields.size) { index -> readValue(meta.common[fields[index]], index % 2 == 1) }
        if (values.any { it == null }) {
            for (tags in meta.native.values) {
                for ((id, value) in tags) {
                    val index = fields.indexOf(id.replaceFirst(tagPrefix, "").lowercase())
                    if (index >= 0 && values[index] == null) values[index] = readValue(value, index % 2 == 1)
                }
            }
        }
        if (values.all { it == null }) return null
        return Tags(tg = values[0], tp = values[1], ag = values[2], ap = values[3])
    }

    fun computeRgGain(track: Track?, settings: Settings?, playback: Playback): Gain {
        val mode = settings?.replayGain
        val rg = track?.rg
        if (rg == null || settings == null || (mode != "track" && mode != "album")) return off()
        val album = mode == "album"
        val trackGain = rg.trackGainDb ?: rg.tg
        val albumGain = rg.albumGainDb ?: rg.ag
        val firstGain = if (album) albumGain else trackGain
        val fallbackGain = if (album) trackGain else albumGain
        val gainDb = firstGain?.takeIf { it.isFinite() } ?: fallbackGain?.takeIf { it.isFinite() } ?: return off()

        if (playback.isExclusive && settings.rgBypassBitPerfect && playback.vol >= 0.999 && !playback.muted) {
            return off(bypassed = true)
        }

        val trackPeak = rg.trackPeak ?: rg.tp
        val albumPeak = rg.albumPeak ?: rg.ap
        val firstPeak = if (album) albumPeak else trackPeak
        val fallbackPeak = if (album) trackPeak else albumPeak
        val peak = firstPeak?.takeIf(::validPeak) ?: fallbackPeak?.takeIf(::validPeak)
        val preamp = (settings.rgPreamp.takeUnless { it.isNaN() } ?: 0.0).coerceIn(-6.0, 6.0)
        val raw = 10.0.pow((gainDb + preamp) / 20)
        val ceiling = peak?.let { 1 / it } ?: Double.POSITIVE_INFINITY
        val limited = minOf(raw, ceiling)
        val gain = if (playback.isExclusive) limited.coerceIn(0.05, 4.0) else limited.coerceIn(0.1, 1.0)
        return Gain(active = true, gain = gain, db = 20 * log10(gain), mode = mode, bypassed = false)
    }

    private fun readValue(raw: Any?, peak: Boolean): Double? {
        val value = if (raw is Map<*, *>) raw[if (peak) "ratio" else "dB"] else raw
        val number = when (value) {
            is Number -> value.toDouble()
            is String -> {
                val match = valuePattern.matchEntire(value.replace(edgeSpace, "")) ?: return null
                if (peak && match.groupValues[2].isNotEmpty()) return null
                match.groupValues[1].toDoubleOrNull() ?: return null
            }
            else -> return null
        }
        return number.takeIf { it.isFinite() && (!peak || validPeak(it)) }
    }

    private fun parsePreamp(raw: String): Double {
        val value = raw.replace(edgeSpace, "")
        if (value.isEmpty()) return 0.0
        val radix = when (value.take(2).lowercase()) {
            "0x" -> 16
            "0o" -> 8
            "0b" -> 2
            else -> return if (decimal.matches(value)) value.toDoubleOrNull() ?: 0.0 else 0.0
        }
        val digits = value.drop(2)
        if (digits.isEmpty() || digits.any { it !in "0123456789abcdefABCDEF" || it.digitToInt(16) >= radix }) return 0.0
        return digits.toBigInteger(radix).toDouble()
    }

    private fun validPeak(value: Double): Boolean = value.isFinite() && value > 0

    private fun off(bypassed: Boolean = false) = Gain(false, 1.0, 0.0, "off", bypassed)
}
