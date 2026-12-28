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
