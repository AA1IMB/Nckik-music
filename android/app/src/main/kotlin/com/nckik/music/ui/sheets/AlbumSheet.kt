package com.nckik.music.ui.sheets

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.trackSourceId
import com.nckik.music.data.toOnlineTrack
import com.nckik.music.data.toPlayableTrack
import com.nckik.music.sources.AlbumDetails
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.MainUiState
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.*
import com.nckik.music.ui.theme.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal fun LocalTrack.albumPlayable() = playable && !isTrial && (isOnline || uri.isNotBlank())
internal fun LocalTrack.albumNumber() = trackNumber.substringBefore('/').trim().toIntOrNull()?.takeIf { it > 0 }
    ?: cueTrackIndex?.takeIf { it > 0 }

internal fun LocalTrack.albumSubtitle(): String {
    val seconds = durationSec.toInt()
    val time = if (seconds > 0) "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}" else ""
    return listOf(time, artist).filter { it.isNotBlank() }.joinToString(" · ")
}

private fun List<LocalTrack>.inAlbumOrder() = sortedWith(compareBy<LocalTrack> { it.discNumber.coerceAtLeast(1) }
    .thenBy { it.albumNumber() ?: Int.MAX_VALUE })

// 搜索、曲库和队列会重复引用同一条记录。专辑接口的每个位置则独立保留。
internal fun albumCandidates(seed: LocalTrack, candidates: List<LocalTrack>): List<LocalTrack> {
    fun LocalTrack.albumSource() = id.trackSourceId().takeUnless { it == "local" } ?: sourceId
    val source = seed.albumSource()
    val artist = seed.albumArtist.ifBlank { seed.artist }.trim()
    val pool = if (seed.isOnline) sequenceOf(seed) + candidates.asSequence()
        else if (candidates.any { it.id == seed.id }) candidates.asSequence() else sequenceOf(seed) + candidates.asSequence()
    return pool.filter { t ->
        t.isPcCopy == seed.isPcCopy && t.albumSource() == source && when {
            t.id == seed.id -> true
            !seed.albumId.isNullOrBlank() || !t.albumId.isNullOrBlank() -> !seed.albumId.isNullOrBlank() && seed.albumId == t.albumId
            else -> artist.isNotBlank() && t.album.trim().equals(seed.album.trim(), true) &&
                t.albumArtist.ifBlank { t.artist }.trim().equals(artist, true) && t.year.trim() == seed.year.trim()
        }
    }.distinctBy { it.id }.toList().inAlbumOrder()
}

internal fun albumSongs(seed: LocalTrack, candidates: List<LocalTrack>) =
    albumCandidates(seed, candidates).filter { it.albumPlayable() }

internal data class AlbumPage(
    val rows: List<LocalTrack>, val total: Int? = null, val artist: String = "", val date: String = "",
    val failed: Boolean = false,
) {
    val playable = rows.filter { it.albumPlayable() }
    val partial = total == null || total > rows.size || playable.size < rows.size
    val summary = buildList {
        add(if (total == null) "已找到 ${rows.size} 首" else "已载入 ${rows.size} / $total 首")
        if (playable.size < rows.size) add("${rows.size - playable.size} 首不可播放")
        val seconds = playable.sumOf { it.durationSec }.toInt()
        if (seconds > 0) add("${seconds / 60}分${seconds % 60}秒")
    }.joinToString(" · ")
}

internal fun AlbumDetails.toPage(): AlbumPage {
    val date = if (published > 0) java.time.Instant.ofEpochMilli(published)
        .atZone(java.time.ZoneOffset.ofHours(8)).toLocalDate().toString() else ""
    val rows = entries.map { entry ->
        entry.song.toPlayableTrack().copy(discNumber = entry.disc,
            trackNumber = entry.number.takeIf { it > 0 }?.toString().orEmpty(), albumArtist = artist, year = date.take(4))
    }.inAlbumOrder()
    return AlbumPage(rows, total, artist, date)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AlbumSheet(track: LocalTrack, state: MainUiState, vm: MainViewModel, libraryRows: List<LocalTrack>? = null, searchRows: List<LocalTrack> = emptyList(), close: () -> Unit) {
    GlassRegion("library") {
        val source = track.toOnlineTrack().sourceId
        val account = state.accounts.profiles[source]?.updatedAtMs
        var page by remember(track, account) { mutableStateOf<AlbumPage?>(null) }
        var retry by remember(track, account) { mutableIntStateOf(0) }
        var loading by remember(track, account) { mutableStateOf(true) }
        LaunchedEffect(track, account, retry) {
            loading = true
            val provider = MusicSourceId.entries.find { it.id == source && source != "local" && !track.isPcCopy }
            val local = withContext(Dispatchers.Default) {
                if (source == "local") state.tracks else searchRows + state.tracks + state.playback.queue
            }
            val fallback = withContext(Dispatchers.Default) {
                AlbumPage(libraryRows?.inAlbumOrder() ?: albumCandidates(track, local))
            }
            if (page == null) page = fallback
            val fresh = when (provider) {
                null -> fallback
                MusicSourceId.NETEASE -> withTimeoutOrNull(12000) {
                    withContext(Dispatchers.Default) {
                        vm.sourceRegistry.neteaseAlbum(track.toOnlineTrack()).data?.toPage()
                    }
                }
                else -> withTimeoutOrNull(10000) {
                    vm.sourceRegistry.search(provider, track.album, 60).data?.let { hits ->
                        withContext(Dispatchers.Default) {
                            AlbumPage(albumCandidates(track, hits.map { it.toPlayableTrack() } + local))
                        }
                    }
                }
            }
            val previous = page ?: fallback
            page = if (fresh == null || (previous.total != null && (fresh.total == null || fresh.rows.size < previous.rows.size)))
                previous.copy(failed = true) else fresh
            loading = false
        }
        GlassModalSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true)) {
            Column(Modifier.fillMaxWidth().fillMaxHeight(.82f).padding(horizontal = NckikSpacing.page)) {
                val result = remember(page, track.sourceLocked) {
                    page?.let { current ->
                        if (track.sourceLocked) current.copy(rows = current.rows.map { it.copy(sourceLocked = true) }) else current
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    TrackCover(track)
                    Column(Modifier.weight(1f)) {
                        Text(track.album, style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        val artist = result?.artist.orEmpty().ifBlank {
                            track.albumArtist.ifBlank {
                                if (result?.rows?.any { it.artist != track.artist } == true) "群星" else track.artist
                            }
                        }
                        Text(listOf(artist, result?.date.orEmpty().ifBlank { track.year }).filter { it.isNotBlank() }.joinToString(" · "),
                            color = LocalNckikTheme.current.ctl, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    IconButton(onClick = close) { Icon(NckikIcons.Close, "关闭") }
                }
                if (result == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                else DetailSongs(result.rows, state, vm, close, album = true) {
                    Column(Modifier.fillMaxWidth()) {
                        Text(result.summary, Modifier.padding(vertical = 6.dp), style = MaterialTheme.typography.bodyMedium)
                        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
                        else if (result.failed || (result.total ?: 0) > result.rows.size) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(if (result.failed) "未能更新专辑，已保留现有曲目" else "部分曲目尚未载入",
                                    Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                                GlassTextButton({ retry++ }) { Text("重试") }
                            }
                        }
                        val list = result.playable
                        if (list.isNotEmpty()) {
                            if (result.partial) Text("可播放 ${list.size} 首",
                                color = LocalNckikTheme.current.ctl, style = MaterialTheme.typography.bodySmall)
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                GlassTextButton({ vm.playAll(list); close() }, enabled = !loading) {
                                    Text(if (result.partial) "播放 ${list.size} 首" else "播放全部")
                                }
                                GlassTextButton({ vm.playAll(list.shuffled()); close() }, enabled = !loading) { Text("随机") }
                                GlassTextButton({ vm.enqueueAll(list, album = true) }, enabled = !loading) { Text("加入队列") }
                            }
                        }
                    }
                }
            }
        }
    }
}
