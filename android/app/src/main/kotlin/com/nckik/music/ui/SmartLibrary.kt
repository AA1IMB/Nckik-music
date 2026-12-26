package com.nckik.music.ui

import com.nckik.music.core.ListeningStats
import com.nckik.music.data.LocalTrack
import java.text.Normalizer
import kotlin.math.roundToInt

internal enum class SmartGroup(val title: String, val hint: String? = null) {
    Top("常听前 50"),
    Added("近 30 天新增", "从本版本起记录导入日期。"),
    Unplayed("从未听过"),
    Rediscover("久未听过", "上次播放距今已超过 30 天。"),
    Duplicates("疑似重复", "歌名、歌手、专辑和时长相同，仅供核对。"),
    Tags("标签不全", "缺少歌手或专辑，可在曲目菜单中编辑。"),
}

private data class SmartKey(val title: String, val artist: String, val album: String, val duration: Int)
private fun String.foldMetadata() = Normalizer.normalize(trim(), Normalizer.Form.NFC).lowercase()
private fun LocalTrack.smartKey() = SmartKey(title.foldMetadata(), artist.foldMetadata(), album.foldMetadata(),
    durationSec.takeIf { it.isFinite() }?.roundToInt() ?: 0)

internal fun smartTracks(
    tracks: List<LocalTrack>, events: List<ListeningStats.PlayEvent>, group: SmartGroup,
    hiddenTracks: Set<String> = emptySet(), hiddenSources: Set<String> = emptySet(),
    now: Long = System.currentTimeMillis(),
): List<LocalTrack> {
    val local = tracks.filterNot { it.isOnline }
    val cutoff = now - 30L * 86_400_000
    when (group) {
        SmartGroup.Added -> return local.filter { it.libraryAddedAt > 0 && it.libraryAddedAt in cutoff..now }
            .sortedByDescending { it.libraryAddedAt }
        SmartGroup.Tags -> return local.filter { it.artist.isBlank() || it.album.isBlank() }
        SmartGroup.Duplicates -> return local.filter { it.title.isNotBlank() && it.durationSec > 0 }
            .groupBy { it.smartKey() }.values.filter { it.size > 1 }.flatten()
        else -> Unit
    }
    if ("local" in hiddenSources) return emptyList()
    val blocked = hashSetOf<SmartKey>()
    val counts = mutableMapOf<SmartKey, Int>()
    val last = mutableMapOf<SmartKey, Long>()
    for (event in events) {
        if (event.source != "local" || event.playedAt > now) continue
        val key = SmartKey(event.title.foldMetadata(), event.artist.foldMetadata(), event.album.foldMetadata(), event.durationSec)
        if (event.trackKey in hiddenTracks) {
            blocked.add(key)
            continue
        }
        counts[key] = counts.getOrDefault(key, 0) + 1
        last[key] = maxOf(last[key] ?: 0L, event.playedAt)
    }
    val rows = local.map { it to it.smartKey() }.filterNot { it.second in blocked }
    return when (group) {
        SmartGroup.Unplayed -> rows.filter { it.second !in counts }
        SmartGroup.Rediscover -> rows.filter { (last[it.second] ?: Long.MAX_VALUE) < cutoff }.sortedBy { last[it.second] }
        else -> rows.filter { it.second in counts }.sortedWith(
            compareByDescending<Pair<LocalTrack, SmartKey>> { counts[it.second] }.thenByDescending { last[it.second] },
        ).take(50)
    }.map { it.first }
}
