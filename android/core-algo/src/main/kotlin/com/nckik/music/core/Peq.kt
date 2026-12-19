package com.nckik.music.core

import java.math.BigDecimal
import kotlin.math.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

@Serializable
data class PeqBand(
    val type: String, val freq: Double, val gain: Double,
    val q: Double = if (type.equals("PK", true)) 1.414 else 0.7071,
    val enabled: Boolean = true,
)

@Serializable
data class PeqPreset(
    val id: String, val name: String, val preamp: Double = 0.0, val bands: List<PeqBand> = emptyList(),
)

@Serializable
data class PeqConfig(
    val enabled: Boolean = false, val bypassBitPerfect: Boolean = true, val activePresetId: String = "flat",
    val presets: List<PeqPreset> = emptyList(), val devicePresets: Map<String, String> = emptyMap(),
)

@Serializable
data class AutoEqResult(val ok: Boolean, val preset: PeqPreset?, val warnings: List<String>, val error: String?)

@Serializable
data class BiquadCoeffs(
    val b0: Double = 1.0, val b1: Double = 0.0, val b2: Double = 0.0,
    val a1: Double = 0.0, val a2: Double = 0.0,
)

@Serializable
data class HeadroomAnalysis(
    val maxBoostDb: Double, val recommendedPreampDb: Double, val clippingRiskDb: Double, val hasClippingRisk: Boolean,
)

@Serializable
data class EffectivePeq(
    val active: Boolean, val bypassed: Boolean, val preset: PeqPreset, val resolvedPresetId: String,
    val fromDeviceMemory: Boolean, val preampLinear: Double, val activeBands: List<PeqBand>,
)

object Peq {
    val BUILTIN_PRESETS = mapOf(
        "flat" to PeqPreset("flat", "平直（Flat）"),
        "harman_bass" to PeqPreset("harman_bass", "低频微暖（Harman +2 dB）", -2.2, listOf(
            PeqBand("LSQ", 105.0, 2.2, 0.71), PeqBand("PK", 3200.0, 0.8, 1.2),
        )),
        "vocal_clear" to PeqPreset("vocal_clear", "人声明亮", -2.0, listOf(
            PeqBand("PK", 250.0, -1.2, 1.0), PeqBand("PK", 2800.0, 2.0, 1.4),
        )),
    )

    private val validId = Regex("[a-zA-Z0-9_-]{1,48}")
    private val nonSlug = Regex("[^a-z0-9_-]+")
    private val spaces = Regex("""[\s\p{Z}\uFEFF]+""")
    private fun String.trimSpace() = trim { it == '\uFEFF' || it.isWhitespace() && it !in '\u001c'..'\u001f' }
    private fun String.clean(limit: Int) = filterNot { it.isISOControl() }.trimSpace().take(limit)
        .dropLastWhile { it.isHighSurrogate() }.trimSpace()
    private fun deviceName(name: String) = name.trimSpace().lowercase().replace(spaces, " ").clean(80)
    private fun JsonElement?.string() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content?.trimSpace().orEmpty()
    private fun JsonElement?.number() = (this as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
    private fun JsonElement?.items() = (this as? JsonArray).orEmpty().asSequence().filterIsInstance<JsonObject>()
    private fun Double.clamp(min: Double, max: Double) = coerceIn(min, max) + 0.0

    fun normalizePeqBand(b: PeqBand): PeqBand? {
        val type = when (b.type.trimSpace().uppercase()) {
            "LS", "LSC", "LSQ" -> "LSQ"
            "HS", "HSC", "HSQ" -> "HSQ"
            "PK" -> "PK"
            else -> return null
        }
        if (!b.freq.isFinite() || !b.gain.isFinite()) return null
        return b.copy(type = type, freq = b.freq.clamp(20.0, 20000.0), gain = b.gain.clamp(-24.0, 24.0),
            q = if (b.q.isFinite()) b.q.clamp(0.1, 20.0) else if (type == "PK") 1.414 else 0.7071)
    }

    fun normalizePeqBand(raw: JsonObject): PeqBand? {
        val type = raw["type"].string()
        return normalizePeqBand(PeqBand(type, raw["freq"].number() ?: return null, raw["gain"].number() ?: return null,
            raw["q"].number() ?: Double.NaN, raw["enabled"] != JsonPrimitive(false)))
    }

    private fun preset(id: String, label: String, preamp: Double, bands: List<PeqBand>): PeqPreset {
        val name = label.clean(60).ifEmpty { "自定义" }
        val key = id.trimSpace().takeIf(validId::matches)
            ?: name.lowercase().replace(nonSlug, "_").trim('_').take(48).ifEmpty { "custom" }
        return PeqPreset(key, name, preamp.clamp(-24.0, 12.0), bands)
    }

    fun normalizePeqPreset(raw: JsonObject) = preset(raw["id"].string(), raw["name"].string(),
        raw["preamp"].number() ?: 0.0, raw["bands"].items().mapNotNull(::normalizePeqBand).take(20).toList())

    fun normalizePeqPreset(raw: PeqPreset) = preset(raw.id, raw.name, raw.preamp.takeIf { it.isFinite() } ?: 0.0,
        raw.bands.asSequence().mapNotNull(::normalizePeqBand).take(20).toList())

    fun normalizePeqConfig(raw: JsonObject) = config(
        raw["enabled"] == JsonPrimitive(true), raw["bypassBitPerfect"] != JsonPrimitive(false),
        raw["activePresetId"].string(), raw["presets"].items().map(::normalizePeqPreset),
        (raw["devicePresets"] as? JsonObject).orEmpty().asSequence().map { it.key to it.value.string() },
    )

    fun normalizePeqConfig(raw: PeqConfig) = config(
        raw.enabled, raw.bypassBitPerfect, raw.activePresetId.trimSpace(),
        raw.presets.asSequence().map(::normalizePeqPreset),
        raw.devicePresets.asSequence().map { it.key to it.value.trimSpace() },
    )

    private fun config(
        enabled: Boolean, bypass: Boolean, active: String,
        candidates: Sequence<PeqPreset>, mappings: Sequence<Pair<String, String>>,
    ): PeqConfig {
        val ids = BUILTIN_PRESETS.keys.toMutableSet()
        val presets = candidates.filter { ids.add(it.id) }.take(24).toList()
        val devices = mutableMapOf<String, String>()
        for ((key, id) in mappings) {
            val name = deviceName(key)
            if (name.isNotEmpty() && id in ids) devices[name] = id
            if (devices.size == 64) break
        }
        return PeqConfig(enabled, bypass, active.takeIf { it in ids } ?: "flat", presets, devices)
    }

    private const val number = """([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)"""
    private val preampLine = Regex("""Preamp\s*:\s*$number\s*dB""", RegexOption.IGNORE_CASE)
    private val filterLine = Regex(
        """Filter\s*\d+\s*:\s*(ON|OFF)\s+(\w+)\s+Fc\s+$number\s*Hz\s+Gain\s+$number\s*dB(?:\s+Q\s*$number)?""",
        RegexOption.IGNORE_CASE,
    )
    private val metadata = Regex("""# Nckik PEQ ([a-zA-Z0-9_-]{1,48}) (.+)""")

    fun parseAutoEqText(text: String, fallbackName: String = "AutoEQ"): AutoEqResult {
        val warnings = mutableListOf<String>()
        val bands = mutableListOf<PeqBand>()
        var name = fallbackName
        var id = ""
        var preamp: Double? = null
        var truncated = false
        for ((index, raw) in text.splitToSequence('\n').withIndex()) {
            val line = raw.substringBefore('#').trimSpace().replace(spaces, " ")
            val row = index + 1
            if (line.isEmpty()) {
                metadata.matchEntire(raw.removeSuffix("\r"))?.let {
                    id = it.groupValues[1]
                    name = it.groupValues[2]
                }
                continue
            }
            val pre = preampLine.matchEntire(line)?.groupValues?.get(1)?.toDouble()
            if (pre != null && pre.isFinite()) {
                preamp = pre.clamp(-24.0, 12.0)
                if (preamp != pre) warnings.add("第 $row 行前级增益已限幅")
                continue
            }
            val m = filterLine.matchEntire(line)?.groupValues
            val band = m?.let {
                val q = it[5].toDoubleOrNull()
                if (q != null && !q.isFinite()) null
                else normalizePeqBand(PeqBand(it[2], it[3].toDouble(), it[4].toDouble(),
                    q ?: Double.NaN, it[1].equals("ON", true)))
            }
            when {
                band == null -> warnings.add("第 $row 行不支持或格式错误，已忽略")
                bands.size == 20 -> truncated = true
                else -> {
                    if (band.gain != m[4].toDouble()) warnings.add("第 $row 行滤波增益已限幅")
                    bands.add(band)
                }
            }
        }
        if (truncated) warnings.add("仅保留前 20 个有效滤波器")
        if (bands.isEmpty() && preamp == null) {
            return AutoEqResult(false, null, warnings, "未识别到有效的 AutoEQ / EqualizerAPO 滤波参数")
        }
        val preset = preset(id, name, preamp ?: 0.0, bands)
        if (computeHeadroomAnalysis(preset).hasClippingRisk) warnings.add("存在削波风险，建议降低前级增益")
        return AutoEqResult(true, preset, warnings, null)
    }

    private fun Double.formatDbNumber(): String {
        val decimal = BigDecimal.valueOf(this).stripTrailingZeros()
        return if (abs(this) in 0.0..<1e-6 && this != 0.0) decimal.toString().lowercase() else decimal.toPlainString()
    }

    fun exportAutoEqText(raw: PeqPreset): String = buildString {
        val preset = normalizePeqPreset(raw)
        appendLine("Preamp: " + preset.preamp.formatDbNumber() + " dB")
        preset.bands.forEachIndexed { i, b ->
            val state = if (b.enabled) "ON" else "OFF"
            appendLine("Filter " + (i + 1) + ": $state " + b.type + " Fc " + b.freq.formatDbNumber() +
                " Hz Gain " + b.gain.formatDbNumber() + " dB Q " + b.q.formatDbNumber())
        }
        append("# Nckik PEQ " + preset.id + " " + preset.name)
    }

    private val identity = BiquadCoeffs()
    fun computeBiquadCoeffs(band: PeqBand, sampleRate: Double): BiquadCoeffs {
        val b = normalizePeqBand(band) ?: return identity
        if (!b.enabled || abs(b.gain) < 1e-6 || !sampleRate.isFinite() || sampleRate <= 0 ||
            band.freq <= 0 || band.freq >= sampleRate * 0.495 || b.freq >= sampleRate * 0.495) return identity
        val a = 10.0.pow(b.gain / 40)
        val w = 2 * PI * b.freq / sampleRate
        val c = cos(w)
        val alpha = sin(w) / (2 * b.q)
        if (b.type == "PK") {
            val a0 = 1 + alpha / a
            return BiquadCoeffs((1 + alpha * a) / a0, -2 * c / a0, (1 - alpha * a) / a0,
                -2 * c / a0, (1 - alpha / a) / a0)
        }
        val t = 2 * sqrt(a) * alpha
        val low = b.type == "LSQ"
        val p = a + 1
        val m = a - 1
        val x = p - m * c
        val y = p + m * c
        val b0 = a * ((if (low) x else y) + t)
        val b1 = if (low) 2 * a * (m - p * c) else -2 * a * (m + p * c)
        val b2 = a * ((if (low) x else y) - t)
        val a0 = (if (low) y else x) + t
        val a1 = if (low) -2 * (m + p * c) else 2 * (m - p * c)
        val a2 = (if (low) y else x) - t
        return BiquadCoeffs(b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0)
    }

    fun biquadMagnitudeDb(coeffs: BiquadCoeffs, freqHz: Double, sampleRate: Double): Double {
        if (!(sampleRate > 0) || !freqHz.isFinite()) return 0.0
        val sine = sin(PI * freqHz / sampleRate)
        val phi = sine * sine
        fun power(x: Double, y: Double, z: Double): Double {
            val sum = x + y + z
            return max(1e-24, sum * sum - 4 * (x * y + 4 * x * z + y * z) * phi + 16 * x * z * phi * phi)
        }
        val (b0, b1, b2, a1, a2) = coeffs
        return 10 * log10(power(b0, b1, b2) / power(1.0, a1, a2))
    }

    val DEFAULT_RESPONSE_FREQS = List(61) { 20 * 1000.0.pow(it / 60.0) }
    fun sampleFrequencyResponse(
        preset: PeqPreset, sampleRate: Double = 48000.0, freqs: List<Double> = DEFAULT_RESPONSE_FREQS,
    ): List<Double> {
        val coeffs = preset.bands.map { computeBiquadCoeffs(it, sampleRate) }
        return freqs.map { f -> coeffs.fold(preset.preamp) { db, c -> db + biquadMagnitudeDb(c, f, sampleRate) } }
    }

    fun computeHeadroomAnalysis(preset: PeqPreset, sampleRate: Double = 48000.0): HeadroomAnalysis {
        val boost = max(0.0, sampleFrequencyResponse(preset.copy(preamp = 0.0), sampleRate).max())
        val recommended = (-boost * 10).roundToInt().div(10.0).clamp(-24.0, 0.0)
        val risk = max(0.0, boost + preset.preamp)
        return HeadroomAnalysis(boost, recommended, risk, risk > 0.2)
    }

    fun resolveEffectivePeq(
        config: PeqConfig, activeDeviceName: String?, isExclusive: Boolean = false, isBitPerfect: Boolean = false,
    ): EffectivePeq {
        val settings = normalizePeqConfig(config)
        val deviceId = settings.devicePresets[deviceName(activeDeviceName.orEmpty())]
        val id = deviceId ?: settings.activePresetId
        val preset = settings.presets.firstOrNull { it.id == id } ?: BUILTIN_PRESETS.getValue(id)
        val bypassed = settings.enabled && settings.bypassBitPerfect && (isExclusive || isBitPerfect)
        val active = settings.enabled && !bypassed
        return EffectivePeq(active, bypassed, preset, id, deviceId != null,
            if (active) 10.0.pow(preset.preamp / 20) else 1.0,
            if (active) preset.bands.filter { it.enabled } else emptyList())
    }
}
