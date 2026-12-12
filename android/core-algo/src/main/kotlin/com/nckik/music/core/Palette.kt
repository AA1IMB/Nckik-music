package com.nckik.music.core

import kotlinx.serialization.Serializable
import kotlin.math.abs
import kotlin.math.pow

object Palette {
    @Serializable
    data class Rgb(val r: Double, val g: Double, val b: Double)

    @Serializable
    data class Hsl(val h: Double, val s: Double, val l: Double)

    @Serializable
    data class ModeColors(val dark: String, val light: String) {
        fun forMode(dark: Boolean): String = if (dark) this.dark else light
    }

    val FG = ModeColors(dark = "#f5f5f7", light = "#141418")
    val BG = ModeColors(dark = "#0b0b0e", light = "#f6f6f8")
    const val INK_MIN_FG = 2.2
    const val INK_MIN_BG = 3.0

    fun clamp(value: Double, min: Double, max: Double): Double = minOf(max, maxOf(min, value))

    private val hexPrefix = Regex("""^[\s\p{Z}\uFEFF]*([+-]?)([0-9a-f]+)""", RegexOption.IGNORE_CASE)

    fun hex2rgb(hex: String): Rgb {
        val value = hex.replaceFirst("#", "")
        val expanded = if (value.length == 3) buildString {
            for (digit in value) append(digit).append(digit)
        } else value
        fun channel(offset: Int): Double {
            val text = expanded.drop(offset).take(2)
            if (text.equals("0x", ignoreCase = true)) return Double.NaN
            val digits = hexPrefix.find(text) ?: return Double.NaN
            val number = digits.groupValues[2].toInt(16).toDouble()
            return if (digits.groupValues[1] == "-") -number else number
        }
        return Rgb(channel(0), channel(2), channel(4))
    }

    fun rgb2hex(rgb: Rgb): String = rgb2hex(rgb.r, rgb.g, rgb.b)

    fun rgb2hex(r: Number, g: Number, b: Number): String {
        fun channel(value: Number): String {
            val number = value.toDouble()
            if (number.isNaN()) return "NaN"
            return clamp(Math.round(number).toDouble(), 0.0, 255.0).toInt().toString(16).padStart(2, '0')
        }
        return "#${channel(r)}${channel(g)}${channel(b)}"
    }

    fun mixHex(a: String, b: String, t: Double): String {
        val (ar, ag, ab) = hex2rgb(a)
        val (br, bg, bb) = hex2rgb(b)
        return rgb2hex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t)
    }

    fun rgb2hsl(rgb: Rgb): Hsl = rgb2hsl(rgb.r, rgb.g, rgb.b)

    fun rgb2hsl(red: Number, green: Number, blue: Number): Hsl {
        val r = red.toDouble() / 255
        val g = green.toDouble() / 255
        val b = blue.toDouble() / 255
        val max = maxOf(r, g, b)
        val min = minOf(r, g, b)
        val lightness = (max + min) / 2
        if (max == min) return Hsl(0.0, 0.0, lightness)
        val delta = max - min
        val saturation = if (lightness > 0.5) delta / (2 - max - min) else delta / (max + min)
        val hue = when (max) {
            r -> (g - b) / delta + if (g < b) 6 else 0
            g -> (b - r) / delta + 2
            else -> (r - g) / delta + 4
        }
        return Hsl(hue / 6, saturation, lightness)
    }

    fun hsl2rgb(hsl: Hsl): Rgb = hsl2rgb(hsl.h, hsl.s, hsl.l)

    fun hsl2rgb(h: Double, s: Double, l: Double): Rgb {
        if (s == 0.0) {
            val gray = (l * 255).let { if (it.isFinite()) Math.round(it).toDouble() else it }
            return Rgb(gray, gray, gray)
        }
        val q = if (l < 0.5) l * (1 + s) else l + s - l * s
        val p = 2 * l - q
        fun hueChannel(hue: Double): Double {
            var t = hue
            if (t < 0) t += 1
            if (t > 1) t -= 1
            return when {
                t < 1.0 / 6 -> p + (q - p) * 6 * t
                t < 0.5 -> q
                t < 2.0 / 3 -> p + (q - p) * (2.0 / 3 - t) * 6
                else -> p
            }
        }
        return Rgb(hueChannel(h + 1.0 / 3) * 255, hueChannel(h) * 255, hueChannel(h - 1.0 / 3) * 255)
    }

    fun relLum(hex: String): Double {
        fun linear(value: Double): Double {
            val channel = value / 255
            return if (channel <= 0.03928) channel / 12.92 else ((channel + 0.055) / 1.055).pow(2.4)
        }
        val (r, g, b) = hex2rgb(hex)
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }

    fun contrast(a: String, b: String): Double {
        val l1 = relLum(a)
        val l2 = relLum(b)
        return (maxOf(l1, l2) + 0.05) / (minOf(l1, l2) + 0.05)
    }

    fun inkFor(
        accent: String,
        dark: Boolean,
        bgHex: String = BG.forMode(dark),
        fgHex: String = FG.forMode(dark),
    ): String {
        val base = if (dark) mixHex(accent, "#ffffff", 0.12) else mixHex(accent, "#000000", 0.18)
        if (contrast(base, fgHex) >= INK_MIN_FG && contrast(base, bgHex) >= INK_MIN_BG) return base

        val (h, s, originalLightness) = rgb2hsl(hex2rgb(accent))
        var best: String? = null
        var bestDistance = Double.POSITIVE_INFINITY
        var fallback = base
        var fallbackScore = -1.0
        var lightness = 0.08
        while (lightness <= 0.9201) {
            val candidate = rgb2hex(hsl2rgb(h, s, lightness))
            val fgContrast = contrast(candidate, fgHex)
            val bgContrast = contrast(candidate, bgHex)
            val distance = abs(lightness - originalLightness)
            if (fgContrast >= INK_MIN_FG && bgContrast >= INK_MIN_BG && distance < bestDistance) {
                bestDistance = distance
                best = candidate
            }
            val score = minOf(fgContrast / INK_MIN_FG, bgContrast / INK_MIN_BG)
            if (score > fallbackScore) {
                fallbackScore = score
                fallback = candidate
            }
            lightness += 0.02
        }
        if (best != null) return best

        // 自定义前景和背景下，原色相可能没有满足双边阈值的解。
        for (gray in 0..255) {
            val candidate = rgb2hex(gray, gray, gray)
            val distance = abs(gray / 255.0 - originalLightness)
            if (distance < bestDistance &&
                contrast(candidate, fgHex) >= INK_MIN_FG && contrast(candidate, bgHex) >= INK_MIN_BG
            ) {
                bestDistance = distance
                best = candidate
            }
        }
        return best ?: fallback
    }

    /** 像素按 R、G、B、A 顺序排列，每个通道为 0 至 255。 */
    fun extractAccentFromRgba(rgba: IntArray?): String? {
        if (rgba == null) return null
        var red = 0.0
        var green = 0.0
        var blue = 0.0
        var totalWeight = 0.0
        for (i in 0 until rgba.size - 3 step 4) {
            if (rgba[i + 3] == 0) continue
            val r = rgba[i]
            val g = rgba[i + 1]
            val b = rgba[i + 2]
            val luminance = (r * 0.299 + g * 0.587 + b * 0.114) / 255
            if (luminance < 0.07 || luminance > 0.95) continue
            val saturation = (maxOf(r, g, b) - minOf(r, g, b)) / 255.0
            val weight = 0.12 + saturation * 1.9
            red += r * weight
            green += g * weight
            blue += b * weight
            totalWeight += weight
        }
        if (totalWeight == 0.0) return null
        val (h, s, l) = rgb2hsl(red / totalWeight, green / totalWeight, blue / totalWeight)
        if (s < 0.10) {
            val gray = Math.round(clamp(l, 0.30, 0.55) * 255)
            return rgb2hex(gray, gray, gray)
        }
        return rgb2hex(hsl2rgb(h, clamp(s, 0.44, 0.74), clamp(l, 0.40, 0.56)))
    }
}
