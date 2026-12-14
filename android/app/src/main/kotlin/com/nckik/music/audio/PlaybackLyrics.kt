package com.nckik.music.audio

import com.nckik.music.data.LyricLine
import com.nckik.music.data.LyricMatch
import com.nckik.music.sources.toLyricLines

internal data class PlaybackLyrics(
    val lines: List<LyricLine>,
    val remembered: Boolean = false,
    val automatic: Boolean = false,
)

internal suspend fun resolvePlaybackLyrics(
    override: List<LyricLine>?,
    remembered: () -> LyricMatch?,
    offset: Double,
    autoMatch: Boolean,
    original: suspend () -> List<LyricLine>,
    automatic: suspend () -> List<LyricLine>,
    resolveCandidate: (suspend (LyricMatch) -> List<LyricLine>)? = null,
): PlaybackLyrics {
    // 空列表是明确的清除选择，只有未命中时才继续查询下一层。
    if (override != null) return PlaybackLyrics(override, remembered = true)
    remembered()?.let { entry ->
        if (entry.cleared) return PlaybackLyrics(emptyList(), remembered = true)
        val lines = entry.lyrics.toLyricLines(offset)
        if (lines.isNotEmpty()) return PlaybackLyrics(lines, remembered = true)
        if (!entry.candidateId.isNullOrBlank() && resolveCandidate != null) {
            val fetched = resolveCandidate(entry)
            if (fetched.isNotEmpty()) return PlaybackLyrics(fetched, remembered = true)
        }
    }
    val lines = original()
    if (lines.isNotEmpty() || !autoMatch) return PlaybackLyrics(lines)
    val matched = automatic()
    return PlaybackLyrics(matched, automatic = matched.isNotEmpty())
}
