package com.nckik.music.ui.sheets

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.toOnlineTrack
import com.nckik.music.data.toPlayableTrack
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.MainUiState
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.*
import com.nckik.music.ui.theme.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal fun albumSongs(seed: LocalTrack, candidates: List<LocalTrack>): List<LocalTrack> {
    val source = seed.toOnlineTrack().sourceId
    return (sequenceOf(seed) + candidates.asSequence()).filter { t ->
        t.playable && !t.isTrial && t.toOnlineTrack().sourceId == source &&
            if (seed.isPcCopy != t.isPcCopy) false
            else if (!seed.albumId.isNullOrBlank() && !t.albumId.isNullOrBlank()) t.albumId == seed.albumId
            else t.album.trim().equals(seed.album.trim(), true) &&
                t.artist.trim().equals(seed.artist.trim(), true) &&
                (seed.year.isBlank() || t.year.isBlank() || t.year == seed.year)
    }.distinctBy { it.id }.sortedWith(compareBy<LocalTrack> { it.discNumber.coerceAtLeast(1) }.thenBy {
        it.trackNumber.substringBefore('/').trim().toIntOrNull()?.takeIf { n -> n > 0 }
            ?: it.cueTrackIndex ?: Int.MAX_VALUE
    }).toList()
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AlbumSheet(track: LocalTrack, state: MainUiState, vm: MainViewModel, close: () -> Unit) {
    GlassRegion("library") {
        val source = track.toOnlineTrack().sourceId
        val account = state.accounts.profiles[source]?.updatedAtMs
        var songs by remember(track, account) { mutableStateOf<List<LocalTrack>?>(null) }
        LaunchedEffect(track, account) {
            val provider = MusicSourceId.entries.find { it.id == source && source != "local" }
            val remote = if (provider == null) emptyList() else withTimeoutOrNull(10000) {
                vm.sourceRegistry.search(provider, track.album, 60).data.orEmpty().map { it.toPlayableTrack() }
            }.orEmpty()
            songs = withContext(Dispatchers.Default) {
                albumSongs(track, remote + state.tracks + state.playback.queue)
            }
        }
        GlassModalSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true)) {
            Column(Modifier.fillMaxWidth().fillMaxHeight(.78f).padding(horizontal = NckikSpacing.page)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    TrackCover(track)
                    Column(Modifier.weight(1f)) {
                        Text(track.album, style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(listOf(track.artist, track.year).filter { it.isNotBlank() }.joinToString(" · "),
                            color = LocalNckikTheme.current.ctl, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    IconButton(onClick = close) { Icon(NckikIcons.Close, "关闭") }
                }
                val rows = songs.orEmpty()
                val seconds = rows.sumOf { it.durationSec }.toInt()
                Text(when {
                    songs == null -> "正在加载…"
                    rows.isEmpty() -> "暂无可播放的歌曲"
                    else -> "${rows.size} 首" + if (seconds > 0) " · ${seconds / 60} 分 ${seconds % 60} 秒" else ""
                }, Modifier.padding(vertical = 8.dp), style = MaterialTheme.typography.bodyMedium)
                if (rows.isNotEmpty()) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        GlassTextButton(onClick = { vm.playAll(rows); close() }) { Text("播放全部") }
                        GlassTextButton(onClick = { vm.playAll(rows.shuffled()); close() }) { Text("随机播放") }
                        GlassTextButton(onClick = { vm.enqueueAll(rows) }) { Text("加入队列") }
                    }
                    DetailSongs(rows, state, vm, close, album = true)
                }
            }
        }
    }
}
