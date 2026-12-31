package com.nckik.music.audio

import com.nckik.music.core.Lyrics
import com.nckik.music.data.LyricLine
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.isPrivateTrack
import com.nckik.music.sources.coverUrl

// 只在会话中传递不透明的封面标识，避免曲目 ID、文件路径和带签名的地址出现在系统卡片中。
internal fun notificationCoverKey(track: LocalTrack): String {
    val fields = listOf(track.id, track.tagRevision.toString(), track.albumArtUri, track.coverUrl)
    return java.util.UUID.nameUUIDFromBytes(fields.joinToString("\u0000").toByteArray()).toString()
}

internal fun notificationCoverUrls(track: LocalTrack): List<String> =
    if (track.id.isPrivateTrack) emptyList()
    else listOfNotNull(track.coverUrl?.coverUrl(), track.albumArtUri?.coverUrl()).distinct()

internal data class CardCaption(val title: String, val subtitle: String)

internal fun cardCaption(line: String?, owner: String?, current: String?, title: CharSequence?,
    artist: CharSequence?): CardCaption? {
    if (current == null || owner != current || line.isNullOrBlank()) return null
    val detail = listOfNotNull(title, artist).map { it.toString().trim() }.filter { it.isNotEmpty() }
    return CardCaption(line, detail.joinToString(" · "))
}

internal fun notificationLine(
    lines: List<LyricLine>, position: Double, offset: Double, playing: Boolean,
): String? {
    if (!playing || lines.isEmpty()) return null
    // 未分句的整篇纯文本没有换句时间，避免把全文写进系统媒体标题。
    if (lines.size == 1 && lines[0].t == 0.0 && lines[0].text.any { it == '\n' || it == '\r' }) return null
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
