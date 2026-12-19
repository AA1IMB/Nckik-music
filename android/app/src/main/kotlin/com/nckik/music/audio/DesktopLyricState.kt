package com.nckik.music.audio

import com.nckik.music.core.Lyrics
import com.nckik.music.data.LyricLine
import kotlinx.serialization.Serializable
import kotlin.math.roundToInt

@Serializable
data class DesktopLyricConfig(
    val enabled: Boolean = false,
    val locked: Boolean = false,
    val yFraction: Float = 0.14f,
    val fontScale: Float = 1.0f,
    val bgAlpha: Float = 0f,
    val showTranslation: Boolean = true,
    val twoLine: Boolean = true,
    val sungColor: String = "",
    val unsungColor: String = "",
)

internal val sungColorPresets = listOf(
    "" to "跟随主题", "#FFFFFF" to "纯净白", "#5AC8FA" to "冰川蓝", "#34D399" to "薄荷青",
    "#FB923C" to "落日橙", "#F472B6" to "樱花粉", "#FACC15" to "暖金黄", "#A78BFA" to "紫罗兰",
)
internal val unsungColorPresets = listOf(
    "" to "默认浅白", "#D1D5DB" to "柔和灰", "#1C1F26" to "炭黑（适合浅底）",
)

private val desktopLyricHex = Regex("[0-9a-fA-F]{6}")

internal fun normalizeDesktopLyricHex(raw: String?): String {
    val digits = raw.orEmpty().trim().removePrefix("#")
    return if (desktopLyricHex.matches(digits)) "#" + digits.uppercase() else ""
}

internal fun desktopLyricArgb(raw: String?): Int? {
    val hex = normalizeDesktopLyricHex(raw)
    return if (hex.isEmpty()) null else 0xFF000000.toInt() or hex.substring(1).toInt(16)
}

internal data class DesktopLyricColors(val sung: Int, val unsung: Int, val secondary: Int)

internal fun DesktopLyricConfig.resolveDesktopLyricColors(themeHighlight: () -> Int): DesktopLyricColors {
    val rgb = desktopLyricArgb(unsungColor)?.and(0xFFFFFF)
    return DesktopLyricColors(
        sung = desktopLyricArgb(sungColor) ?: themeHighlight(),
        unsung = if (rgb == null) 0xB8FFFFFF.toInt() else 0xC7000000.toInt() or rgb,
        secondary = if (rgb == null) 0xDEFFFFFF.toInt() else 0xE6000000.toInt() or rgb,
    )
}

internal fun desktopLyricShadow(argb: Int): Int {
    // 按感知亮度选择对比色，不让文字本身的透明度改变阴影方向。
    val red = argb ushr 16 and 255
    val green = argb ushr 8 and 255
    val blue = argb and 255
    return if (299 * red + 587 * green + 114 * blue >= 128_000) 0xE6000000.toInt() else 0xD8FFFFFF.toInt()
}

internal fun Float.normalizedLyricY(): Float = if (isNaN()) 0.14f else coerceIn(0.04f, 0.88f)

fun DesktopLyricConfig.normalized(): DesktopLyricConfig = copy(
    yFraction = yFraction.normalizedLyricY(),
    fontScale = if (fontScale.isNaN()) 1f else fontScale.coerceIn(0.8f, 1.5f),
    bgAlpha = if (bgAlpha.isNaN()) 0f else bgAlpha.coerceIn(0f, 0.9f),
    sungColor = normalizeDesktopLyricHex(sungColor),
    unsungColor = normalizeDesktopLyricHex(unsungColor),
)

internal class DesktopLyricLayout(
    private val width: Int,
    density: Float,
    primarySpacing: Float,
    secondarySpacing: Float?,
    locked: Boolean,
) {
    val textWidth = (width - 32 * density).coerceAtLeast(1f)
    val textLeft = (width - textWidth) * 0.5f
    fun centeredTextX(measuredWidth: Float) = (width - measuredWidth) * 0.5f

    private val extraHeight = secondarySpacing?.let { it + 2 * density } ?: 0f
    val lyricHeight = (primarySpacing + extraHeight + 20 * density).roundToInt()
    private val controlsHeight = (38 * density).roundToInt()
    val controlAreaHeight = if (locked) 0 else controlsHeight
    val windowHeight = lyricHeight + controlAreaHeight
    // 锁定只收起按钮，位置换算始终预留解锁所需的空间。
    val positioningHeight = lyricHeight + controlsHeight
    val buttonWidth = minOf((44 * density).roundToInt(), width / 2)
    val buttonHeight = (32 * density).roundToInt()
    val buttonTop = positioningHeight - buttonHeight
    val lockLeft = width / 2 - buttonWidth
    val closeLeft = width / 2
}

internal fun normalizeLyricOffsetSec(rawSec: Double): Double {
    if (!rawSec.isFinite()) return 0.0
    // 与桌面端 Math.round 一致，恰好半格时向正无穷取整，-0.05 也归为正零。
    return Math.round(rawSec * 10).coerceIn(-150L, 150L) / 10.0
}

internal fun formatLyricOffsetLabel(offsetSec: Double): String {
    val value = normalizeLyricOffsetSec(offsetSec)
    return (if (value > 0) "+" else "") + value + "s"
}

@Serializable
internal data class DesktopLyricSnapshot(
    val primaryText: String,
    val secondaryText: String?,
    val primaryProgress: Float,
    val activeLineIndex: Int,
    val isInterlude: Boolean = false,
)

// 时长迟到时保持本句已唱进度，同时允许译文更新。切歌、重新配词或回跳时传入 null。
internal fun DesktopLyricSnapshot.keepLineProgress(previous: DesktopLyricSnapshot?): DesktopLyricSnapshot {
    if (previous == null || activeLineIndex != previous.activeLineIndex || isInterlude != previous.isInterlude ||
        primaryText != previous.primaryText || primaryProgress >= previous.primaryProgress
    ) return this
    return if (secondaryText == previous.secondaryText) previous else copy(primaryProgress = previous.primaryProgress)
}

/** positionSec 和歌词时间戳均在原音频时间轴上，分轨起点只参与首尾边界计算。 */
internal fun resolveDesktopLyricSnapshot(
    lines: List<LyricLine>,
    positionSec: Double,
    clipStartSec: Double,
    durationSec: Double,
    offsetSec: Double = 0.0,
    showTranslation: Boolean = true,
    twoLine: Boolean = true,
    fallbackTitle: String = "",
): DesktopLyricSnapshot? {
    if (lines.isEmpty()) {
        return if (fallbackTitle.isBlank()) null else DesktopLyricSnapshot(fallbackTitle, null, 1f, -1)
    }
    val effectivePos = positionSec + normalizeLyricOffsetSec(offsetSec)
    val active = Lyrics.findActiveLyricIndex(lines, effectivePos)
    val first = lines.first().t
    // 普通换行保留核心算法的 40 毫秒提前量，间奏则等到下一句真正开唱。
    val gap = when {
        effectivePos < first && first - clipStartSec > 3.0 -> Lyrics.Gap(-1, clipStartSec, first, 0)
        active > 0 && effectivePos < (lines[active].chars?.firstOrNull()?.t0 ?: lines[active].t) ->
            Lyrics.findLyricGap(lines, active - 1, effectivePos)
        else -> Lyrics.findLyricGap(lines, active, effectivePos)
    }
    if (gap != null) {
        val progress = Lyrics.computeGapProgress(effectivePos, gap.from, gap.to)
        return DesktopLyricSnapshot(
            primaryText = "…",
            secondaryText = if (twoLine) lines.getOrNull(gap.index + 1)?.text else null,
            primaryProgress = (progress.percent / 100.0).toFloat(),
            activeLineIndex = gap.index,
            isInterlude = true,
        )
    }

    val index = active.coerceAtLeast(0)
    val line = lines[index]
    val next = lines.getOrNull(index + 1)
    val chars = line.chars
    val progress = when {
        active < 0 -> 0.0
        !chars.isNullOrEmpty() -> Lyrics.computeLineProgress(chars, effectivePos) / 100.0
        else -> {
            val span = (next?.t ?: (clipStartSec + durationSec)) - line.t
            if (span > 0.0 && span.isFinite()) (effectivePos - line.t) / span else 0.0
        }
    }
    val translation = if (showTranslation) line.tr?.takeIf { it.isNotBlank() } else null
    return DesktopLyricSnapshot(
        primaryText = line.text,
        secondaryText = translation ?: if (twoLine) next?.text else null,
        primaryProgress = progress.coerceIn(0.0, 1.0).toFloat(),
        activeLineIndex = active,
    )
}

// 比例以窗口顶部可移动的距离为基准，换屏或改变字号后仍能完整显示。
private fun overlayTravel(screenHeightPx: Int, viewHeightPx: Int): Int =
    (screenHeightPx.coerceAtLeast(0) - viewHeightPx.coerceAtLeast(0)).coerceAtLeast(0)

internal fun clampOverlayY(rawYPx: Int, screenHeightPx: Int, viewHeightPx: Int): Int =
    rawYPx.coerceIn(0, overlayTravel(screenHeightPx, viewHeightPx))

internal fun yPxToFraction(yPx: Int, screenHeightPx: Int, viewHeightPx: Int): Float {
    val travel = overlayTravel(screenHeightPx, viewHeightPx)
    return if (travel == 0) 0f else clampOverlayY(yPx, screenHeightPx, viewHeightPx).toFloat() / travel
}

internal fun fractionToYPx(fraction: Float, screenHeightPx: Int, viewHeightPx: Int): Int {
    if (fraction.isNaN()) return 0
    return (fraction.coerceIn(0f, 1f) * overlayTravel(screenHeightPx, viewHeightPx)).roundToInt()
}
