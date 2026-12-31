package com.nckik.music.ui.components

import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.ResolvedTextDirection
import com.nckik.music.core.Lyrics
import com.nckik.music.data.LyricLine
import kotlin.math.abs
import kotlin.math.round

// 只由绘制阶段更新，不写入快照状态。退场读取最后画过的位置，不能用下一行的时间补满本句。
internal class LyricWipe(private val line: LyricLine, wholeLineLrc: Boolean = true) {
    val wholeLine = wholeLineLrc && (line.estimatedTiming || line.chars.isNullOrEmpty())
    private val offsets by lazy(LazyThreadSafetyMode.NONE) {
        val chars = line.chars.orEmpty()
        if (chars.joinToString("") { it.c } == line.text) {
            chars.runningFold(0) { offset, char -> offset + char.c.length }
        } else null
    }
    private var lastPosition = Double.NEGATIVE_INFINITY
    private var rendered = 0f

    fun drawProgress(positionSec: Double?, nextTime: Double): Float {
        if (wholeLine) return line.text.length.toFloat()
        if (positionSec == null || !positionSec.isFinite()) return rendered
        val progress = progressAt(positionSec, nextTime).coerceIn(0f, line.text.length.toFloat())
        // 时长信息迟到时也不倒退。时钟已过滤抖动，时间变小表示真实回跳。
        rendered = if (positionSec < lastPosition) progress else maxOf(rendered, progress)
        lastPosition = positionSec
        return rendered
    }

    private fun progressAt(positionSec: Double, nextTime: Double): Float {
        val chars = line.chars
        if (chars.isNullOrEmpty()) {
            val span = (nextTime - line.t).coerceAtLeast(.1)
            return (((positionSec - line.t) / span).coerceIn(0.0, 1.0) * line.text.length).toFloat()
        }
        val boundaries = offsets
            ?: return (Lyrics.computeLineProgress(chars, positionSec) * line.text.length / 100).toFloat()
        val active = Lyrics.findActiveLyricChar(chars, positionSec)
        val index = active.chIdx.coerceIn(0, chars.size)
        val start = boundaries[index]
        val end = boundaries.getOrElse(index + 1) { start }
        return (start + (end - start) * active.frac).toFloat()
    }
}

// 软边总宽 8 个物理像素，两端各多走半个软边，让首尾笔画能完全熄灭或点亮。
internal const val LyricFeatherPx = 4f

internal fun lyricMaskEdge(left: Float, right: Float, fraction: Float, rtl: Boolean): Float {
    val t = fraction.coerceIn(0f, 1f)
    return left - LyricFeatherPx + (right - left + 2 * LyricFeatherPx) * (if (rtl) 1f - t else t)
}

internal fun lyricMaskOffset(text: String, progress: Float): Int? {
    if (text.isEmpty() || progress >= text.length) return null
    val offset = progress.toInt().coerceIn(0, text.lastIndex)
    return if (offset > 0 && Character.isSurrogatePair(text[offset - 1], text[offset])) offset - 1 else offset
}

// 仅度量当前折行。按段落方向累加字形宽度，遇到反向数字、空格或零宽字符时分界不会折返。
internal class LyricMaskLine(
    text: String,
    private val start: Int,
    visibleEnd: Int,
    private val left: Float,
    private val right: Float,
    val rtl: Boolean,
    val top: Float,
    val bottom: Float,
    glyphWidth: (Int) -> Float,
) {
    private val advances = FloatArray(visibleEnd.coerceIn(start, text.length) - start + 1)

    init {
        var i = 0
        while (i < advances.lastIndex) {
            val offset = start + i
            val width = abs(glyphWidth(offset))
            // 时间轴使用 UTF-16 偏移，代理对共享字形宽度，不向排版引擎查询低代理项。
            val units = Character.charCount(text.codePointAt(offset)).coerceAtMost(advances.lastIndex - i)
            if (units == 2) advances[i + 1] = advances[i] + width / 2f
            advances[i + units] = advances[i] + width
            i += units
        }
    }

    fun edgeAt(progress: Float): Float {
        val offset = (progress - start).coerceIn(0f, advances.lastIndex.toFloat())
        val i = offset.toInt()
        val fraction = when {
            i >= advances.lastIndex -> 1f
            advances.last() == 0f -> offset / advances.lastIndex
            else -> (advances[i] + (advances[i + 1] - advances[i]) * (offset - i)) / advances.last()
        }
        return lyricMaskEdge(left, right, fraction, rtl)
    }
}

internal class LyricMaskLayout(private val layout: TextLayoutResult) {
    private var cachedIndex = -1
    private var cachedLine: LyricMaskLine? = null

    fun lineAt(progress: Float): LyricMaskLine? {
        val text = layout.layoutInput.text.text
        if (layout.lineCount == 0) return null
        val offset = lyricMaskOffset(text, progress) ?: return null
        val index = layout.getLineForOffset(offset).coerceIn(0, layout.lineCount - 1)
        if (index == cachedIndex) return cachedLine
        val start = layout.getLineStart(index)
        // 相邻折行共用同一条整像素边界，首尾覆盖到画布边缘，保留上下伸部。
        cachedLine = LyricMaskLine(
            text, start, layout.getLineEnd(index, visibleEnd = true),
            layout.getLineLeft(index), layout.getLineRight(index),
            layout.getParagraphDirection(start) == ResolvedTextDirection.Rtl,
            if (index == 0) 0f else round(layout.getLineTop(index)),
            if (index == layout.lineCount - 1) layout.size.height.toFloat() else round(layout.getLineTop(index + 1)),
        ) { layout.getBoundingBox(it).width }
        cachedIndex = index
        return cachedLine
    }
}
