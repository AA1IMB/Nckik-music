package com.nckik.music.core

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject

@Serializable
data class RhythmEffects(val ambient: Boolean = true, val bars: Boolean = false, val ring: Boolean = false)

@Serializable
data class RhythmConfig(
    val enabled: Boolean = false,
    val effects: RhythmEffects = RhythmEffects(),
    val barsMode: String = "compact",
    val barScale: Double = 1.0,
    val barOpacity: Double = 0.45,
    val intensity: Double = 0.85,
    val smoothing: Double = 0.72,
)

@Serializable
data class CustomTheme(
    val preset: String = "default",
    val accentMode: String = "cover",
    val accentColor: String = "#8ab4ff",
    val customBase: String = "",
    val customPanel: String = "",
    val glowStrength: Double = 1.0,
    val radius: Double = 14.0,
    val lyricBlur: Double = 1.0,
    val fontScale: Double = 1.0,
    val fontFamily: String = "",
    val fontFile: String = "",
    val bgImage: String = "",
    val bgBlur: Double = 18.0,
    val bgOpacity: Double = 0.24,
    val cover3d: Boolean = false,
    val rhythm: RhythmConfig = RhythmConfig(),
)

@Serializable
data class ResolvedThemeTokens(
    val mode: String,
    val base: String,
    val panel: String,
    val fg: String,
    val accent: String,
    val acInk: String,
    val acDeep: String,
    val acRgb: String,
    val glowStrength: Double,
    val radius: Double,
    val lyricBlur: Double,
    val fontScale: Double,
    val fontFamily: String,
    val fontFile: String,
    val bgImage: String,
    val bgBlur: Double,
    val bgOpacity: Double,
    val rhythm: RhythmConfig,
)

@OptIn(ExperimentalSerializationApi::class)
internal val codecJson = Json {
    encodeDefaults = true
    prettyPrint = true
    prettyPrintIndent = "  "
}

private const val JSON_DELIMITERS = " \t\r\n{}[],:\""
private val jsonNumber = Regex("""-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?""")

internal fun parseWireJson(text: String): JsonElement {
    val body = text.removePrefix("\ufeff")
    // 树解析器允许部分非标准字面量，先验证 JSON.parse 要求的词法规则。
    var index = 0
    while (index < body.length) {
        when (val char = body[index]) {
            '"' -> {
                index++
                while (index < body.length && body[index] != '"') {
                    if (body[index] < ' ') throw SerializationException("JSON 字符串含有未转义的控制字符")
                    if (body[index] == '\\') index++
                    index++
                }
                index++
            }
            in JSON_DELIMITERS -> index++
            else -> {
                val start = index++
                while (index < body.length && body[index] !in JSON_DELIMITERS) index++
                val literal = if (index == start + 1) char.toString() else body.substring(start, index)
                if (literal != "true" && literal != "false" && literal != "null" && !jsonNumber.matches(literal)) {
                    throw SerializationException("JSON 字面量无效")
                }
            }
        }
    }
    return Json.parseToJsonElement(body)
}
internal fun JsonElement?.wireString(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
internal fun JsonElement?.wireNumber(): Double? = (this as? JsonPrimitive)
    ?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
internal fun JsonElement?.wireBoolean(): Boolean? = (this as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull
internal fun Char.isWireSpace(): Boolean =
    this in '\u0009'..'\u000d' || this == '\u2028' || this == '\u2029' || this == '\ufeff' ||
        Character.getType(this) == Character.SPACE_SEPARATOR.toInt()
internal fun String.trimWire(): String = trim(Char::isWireSpace)

object Theme {
    const val THEME_SCHEMA = "nckik-theme"
    const val THEME_SCHEMA_VERSION = 1
    val GLASS_STYLES = listOf("frosted", "liquid")
    private const val TEXT_MIN_BG = 4.5
    private const val DARK = "#000000"
    private const val LIGHT = "#ffffff"

    data class Colors(val base: String, val panel: String)
    data class Preset(val dark: Colors, val light: Colors)

    val THEME_PRESETS = mapOf(
        "default" to Preset(Colors("#0b0b0e", "#121216"), Colors("#f2f2f6", "#fafafc")),
        "oled" to Preset(Colors("#000000", "#101014"), Colors("#f4f4f6", "#ffffff")),
        "warm-paper" to Preset(Colors("#211a16", "#2a211b"), Colors("#f3e8d6", "#fff7e9")),
        "mist" to Preset(Colors("#171f29", "#222d39"), Colors("#e6edf1", "#f4f8fa")),
    )
    val DEFAULT_CUSTOM_THEME = CustomTheme()

    private val fontFamilies = listOf(
        "", "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", "SimSun", "SimHei", "DengXian",
        "Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Arial",
        "Helvetica Neue", "Verdana", "Tahoma", "system-ui", "sans-serif", "serif", "monospace",
    ).associateBy { it.lowercase() }
    private val hexColor = Regex("#[0-9a-fA-F]{6}")
    private val appVersionPattern = Regex("[0-9a-zA-Z][0-9a-zA-Z.+-]{0,63}")
    private val localPath = Regex("""^(?:[a-zA-Z]:[\\/]|\\\\[^\\]+\\[^\\]+|/(?!/))""")
    private val effectKeys = setOf("ambient", "bars", "ring")
    private val rhythmKeys = setOf("enabled", "style", "effects", "barsMode", "barScale", "barOpacity", "intensity", "smoothing")
    private val themeKeys = codecJson.encodeToJsonElement(DEFAULT_CUSTOM_THEME).jsonObject.keys

    private class Fields(input: JsonElement?, private val strict: Boolean, keys: Set<String>) {
        val record = input as? JsonObject ?: if (strict) {
            throw IllegalArgumentException("主题字段必须为对象")
        } else {
            JsonObject(emptyMap())
        }

        init {
            require(!strict || record.keys.all { it in keys }) { "主题文件含有未知字段" }
        }

        fun <T : Any> read(key: String, default: T, parse: (JsonElement) -> T?): T {
            val value = record[key] ?: return default
            val parsed = parse(value)
            require(!strict || parsed != null) { "主题字段值无效：$key" }
            return parsed ?: default
        }

        fun flag(key: String, default: Boolean): Boolean = read(key, default) { it.wireBoolean() }
        fun choice(key: String, default: String, choices: Collection<String>): String =
            read(key, default) { it.wireString()?.takeIf { value -> value in choices } }

        fun range(key: String, default: Double, min: Double, max: Double): Double =
            read(key, default) {
                it.wireNumber()?.takeIf { value -> !strict || value in min..max }?.let { value -> Palette.clamp(value, min, max) }
            }

        fun color(key: String, default: String): String =
            read(key, default) { it.wireString()?.let { value -> if (default.isEmpty() && value.isEmpty()) value else hex(value) } }

        fun path(key: String): String = read(key, "") {
            it.wireString()?.takeIf { path ->
                path.isEmpty() || (!strict && localPath.containsMatchIn(path) && path.none { char ->
                    char <= '\u001f' || char == '\u007f'
                })
            }
        }
    }

    private fun hex(value: String?): String? = value?.takeIf(hexColor::matches)?.lowercase()
    private fun validAppVersion(value: String?): Boolean =
        value != null && (value.isEmpty() || appVersionPattern.matches(value))

    private fun parseEffects(raw: JsonElement, strict: Boolean): RhythmEffects {
        require(!strict || (raw is JsonObject && raw.keys.containsAll(effectKeys))) {
            "主题字段 effects 必须包含三个布尔开关"
        }
        val fields = Fields(raw, strict, effectKeys)
        return RhythmEffects(fields.flag("ambient", true), fields.flag("bars", false), fields.flag("ring", false))
    }

    private fun parseRhythm(raw: JsonElement, strict: Boolean): RhythmConfig {
        val defaults = DEFAULT_CUSTOM_THEME.rhythm
        val fields = Fields(raw, strict, rhythmKeys)
        val enabled = fields.flag("enabled", defaults.enabled)
        val style = fields.choice("style", "ambient", listOf("off", "ambient", "bars", "ring"))
        val effects = fields.read("effects", RhythmEffects(style == "ambient", style == "bars", style == "ring")) {
            parseEffects(it, strict)
        }
        return RhythmConfig(
            enabled, effects,
            fields.choice("barsMode", defaults.barsMode, listOf("compact", "backdrop")),
            fields.range("barScale", defaults.barScale, 0.5, 2.0),
            fields.range("barOpacity", defaults.barOpacity, 0.1, 1.0),
            fields.range("intensity", defaults.intensity, 0.0, 1.5),
            fields.range("smoothing", defaults.smoothing, 0.0, 1.0),
        )
    }

    private fun parseTheme(raw: JsonElement?, strict: Boolean): CustomTheme {
        val defaults = DEFAULT_CUSTOM_THEME
        val fields = Fields(raw, strict, themeKeys)
        return CustomTheme(
            preset = fields.choice("preset", defaults.preset, THEME_PRESETS.keys + "custom"),
            accentMode = fields.choice("accentMode", defaults.accentMode, listOf("cover", "fixed", "mono")),
            accentColor = fields.color("accentColor", defaults.accentColor),
            customBase = fields.color("customBase", defaults.customBase),
            customPanel = fields.color("customPanel", defaults.customPanel),
            glowStrength = fields.range("glowStrength", defaults.glowStrength, 0.0, 1.5),
            radius = fields.range("radius", defaults.radius, 6.0, 22.0),
            lyricBlur = fields.range("lyricBlur", defaults.lyricBlur, 0.0, 1.5),
            fontScale = fields.range("fontScale", defaults.fontScale, 0.85, 1.25),
            fontFamily = fields.read("fontFamily", defaults.fontFamily) {
                it.wireString()?.takeIf { name -> name.length <= 64 && name.none { char -> char in ";{}()<>\\/\"'" } }
                    ?.let { name -> fontFamilies[name.trimWire().lowercase()] }
            },
            fontFile = fields.path("fontFile"),
            bgImage = fields.path("bgImage"),
            bgBlur = fields.range("bgBlur", defaults.bgBlur, 0.0, 40.0),
            bgOpacity = fields.range("bgOpacity", defaults.bgOpacity, 0.05, 0.65),
            cover3d = fields.flag("cover3d", defaults.cover3d),
            rhythm = fields.read("rhythm", defaults.rhythm) { parseRhythm(it, strict) },
        )
    }

    fun normalizeCustomTheme(raw: JsonElement?, stripLocal: Boolean = false): CustomTheme {
        val theme = parseTheme(raw, strict = false)
        return if (stripLocal) theme.copy(bgImage = "", fontFile = "") else theme
    }

    private fun readablePanel(panel: String, base: String, fg: String): String {
        if (Palette.contrast(panel, fg) >= TEXT_MIN_BG) return panel
        // 将面板向底色混合，保留满足字色对比度的最小混合量。
        var low = 0.0
        var high = 1.0
        var readable = base
        repeat(10) {
            val amount = (low + high) / 2
            val candidate = Palette.mixHex(panel, base, amount)
            if (Palette.contrast(candidate, fg) >= TEXT_MIN_BG) {
                readable = candidate
                high = amount
            } else {
                low = amount
            }
        }
        return readable
    }

    fun resolveThemeTokens(raw: JsonElement?, resolvedMode: String? = null, coverAccent: String? = null): ResolvedThemeTokens =
        resolveNormalizedTheme(normalizeCustomTheme(raw), resolvedMode, coverAccent)

    fun resolveThemeTokens(
        customTheme: CustomTheme, resolvedMode: String? = null, coverAccent: String? = null,
    ): ResolvedThemeTokens = resolveThemeTokens(codecJson.encodeToJsonElement(customTheme), resolvedMode, coverAccent)

    private fun resolveNormalizedTheme(theme: CustomTheme, resolvedMode: String?, coverAccent: String?): ResolvedThemeTokens {
        val dark = resolvedMode != "light"
        val preset = THEME_PRESETS[theme.preset] ?: THEME_PRESETS.getValue("default")
        val colors = if (dark) preset.dark else preset.light
        val base = theme.customBase.takeIf { theme.preset == "custom" && it.isNotEmpty() } ?: colors.base
        val panel = theme.customPanel.takeIf { theme.preset == "custom" && it.isNotEmpty() } ?: colors.panel
        val foregrounds = listOf(Palette.FG.forMode(dark), Palette.FG.forMode(!dark), if (dark) LIGHT else DARK, if (dark) DARK else LIGHT)
        val readable = foregrounds.filterIndexed { index, fg ->
            // 为非黑白字色保留歌词强调色的双边对比度和舍入余量。
            val minimum = if (index < 2) Palette.INK_MIN_BG * Palette.INK_MIN_FG + 0.4 else TEXT_MIN_BG
            Palette.contrast(fg, base) >= minimum
        }
        val fg = readable.firstOrNull { Palette.contrast(it, panel) >= TEXT_MIN_BG } ?: readable.first()
        val accent = when (theme.accentMode) {
            "fixed" -> theme.accentColor
            "mono" -> "#808080"
            else -> hex(coverAccent) ?: "#5b5b66"
        }
        val (r, g, b) = Palette.hex2rgb(accent)
        return ResolvedThemeTokens(
            if (dark) "dark" else "light", base, readablePanel(panel, base, fg), fg, accent,
            Palette.inkFor(accent, dark, base, fg), Palette.mixHex(accent, DARK, 0.52),
            listOf(r.toInt(), g.toInt(), b.toInt()).joinToString(","),
            theme.glowStrength, theme.radius, theme.lyricBlur, theme.fontScale, theme.fontFamily,
            theme.fontFile, theme.bgImage, theme.bgBlur, theme.bgOpacity, theme.rhythm,
        )
    }

    internal fun portableTheme(raw: JsonElement?): JsonObject =
        JsonObject(codecJson.encodeToJsonElement(normalizeCustomTheme(raw)).jsonObject - setOf("bgImage", "fontFile"))

    fun normalizeGlassStyle(value: String?): String = if (value in GLASS_STYLES) value!! else "frosted"

    data class DecodedThemePackage(val theme: CustomTheme, val glassStyle: String? = null)

    fun encodeThemeFile(customTheme: CustomTheme, appVersion: String = "", glassStyle: String? = null): String =
        encodeThemeFile(codecJson.encodeToJsonElement(customTheme), appVersion, glassStyle)

    fun encodeThemeFile(raw: JsonElement?, appVersion: String = "", glassStyle: String? = null): String {
        val fields = linkedMapOf<String, JsonElement>(
            "schema" to JsonPrimitive(THEME_SCHEMA), "version" to JsonPrimitive(THEME_SCHEMA_VERSION),
            "appVersion" to JsonPrimitive(appVersion.takeIf(::validAppVersion).orEmpty()), "theme" to portableTheme(raw),
        )
        if (glassStyle == "liquid") fields["glassStyle"] = JsonPrimitive("liquid")
        return codecJson.encodeToString(JsonObject.serializer(), JsonObject(fields))
    }

    fun decodeThemePackage(text: String): DecodedThemePackage {
        val parsed = try {
            parseWireJson(text)
        } catch (error: SerializationException) {
            throw IllegalArgumentException("主题文件 JSON 无效", error)
        }
        val file = parsed as? JsonObject
        require(file != null && file["schema"].wireString() == THEME_SCHEMA) { "主题文件类型无效" }
        require(file["version"].wireNumber() == THEME_SCHEMA_VERSION.toDouble()) { "主题文件版本不受支持" }
        require(file.keys.all { it in setOf("schema", "version", "appVersion", "theme", "glassStyle") }) { "主题文件含有未知字段" }
        require("appVersion" !in file || validAppVersion(file["appVersion"].wireString())) { "主题文件的应用版本无效" }
        val glass = if ("glassStyle" in file) {
            file["glassStyle"].wireString()?.takeIf { it in GLASS_STYLES }
                ?: throw IllegalArgumentException("主题字段值无效：glassStyle")
        } else null
        return DecodedThemePackage(parseTheme(file["theme"], strict = true), glass)
    }

    fun decodeThemeFile(text: String): CustomTheme = decodeThemePackage(text).theme
}
