package com.nckik.music.audio

import com.nckik.music.core.Lyrics
import com.nckik.music.data.LyricLine

internal fun notificationLine(
    lines: List<LyricLine>, position: Double, offset: Double, playing: Boolean,
): String? {
    if (!playing || lines.isEmpty()) return null
    val time = position + normalizeLyricOffsetSec(offset)
    if (time < lines.first().t) return null
    val index = Lyrics.findActiveLyricIndex(lines, time)
    return lines.getOrNull(index)?.text?.trim()?.takeIf { it.isNotEmpty() }
}

// 换句时唤醒。定位、变速和暂停由播放器事件重新调度，末句无需继续轮询。
internal fun nextCardDelayMs(lines: List<LyricLine>, position: Double, offset: Double, rate: Float): Long? {
    if (lines.isEmpty()) return null
    val time = position + normalizeLyricOffsetSec(offset)
    val next = if (time < lines.first().t) lines.first().t else {
        val index = Lyrics.findActiveLyricIndex(lines, time)
        lines.getOrNull(index + 1)?.t?.minus(.04) ?: return null
    }
    return kotlin.math.ceil((next - time) * 1000 / rate.coerceIn(.5f, 2f)).toLong().coerceIn(16L, 5000L)
}
