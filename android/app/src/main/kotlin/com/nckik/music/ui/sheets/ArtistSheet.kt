package com.nckik.music.ui.sheets

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.toOnlineTrack
import com.nckik.music.data.toPlayableTrack
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.sources.ArtistIdentity
import com.nckik.music.ui.CatalogRow
import com.nckik.music.ui.SearchEntry
import com.nckik.music.ui.SearchKind
import com.nckik.music.ui.directoryRows
import com.nckik.music.ui.MainUiState
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.*
import com.nckik.music.ui.rows
import com.nckik.music.ui.text
import com.nckik.music.ui.theme.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal fun artistNames(value: String, source: String): List<String> =
    (when (source) {
        "bilibili" -> listOf(value)
        "netease", "qq" -> value.split("/", "、", ";", "；", " feat. ")
        else -> value.split(" / ", "、", ";", "；", " feat. ")
    })
        .map { it.trim() }.filter { it.isNotEmpty() }.distinct()

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ArtistSheet(track: LocalTrack, state: MainUiState, vm: MainViewModel, directory: SearchEntry? = null, close: () -> Unit) {
    com.nckik.music.ui.theme.GlassRegion("library") {
        val source = track.toOnlineTrack().sourceId
        val revision = state.accounts.profiles[source]?.updatedAtMs
        var names by remember(track, revision) { mutableStateOf<List<ArtistIdentity>?>(null) }
        LaunchedEffect(track, revision) {
            if (directory != null) {
                names = listOf(ArtistIdentity(directory.name, directory.stableId.toLongOrNull()?.takeIf { source == "netease" }))
                return@LaunchedEffect
            }
            val resolved = if (source == "netease") withTimeoutOrNull(6000) {
                vm.sourceRegistry.neteasePerformers(track.id).data
            } else null
            names = resolved.orEmpty().ifEmpty { artistNames(track.artist, source).map { ArtistIdentity(it) } }
        }
        var selected by remember(track, revision) { mutableStateOf<ArtistIdentity?>(null) }
        val person = selected ?: names?.singleOrNull()
        val name = person?.name
        val tokens = LocalNckikTheme.current
        var avatar by remember(track, person, revision) { mutableStateOf<String?>(null) }
        var hot by remember(track, person, revision) { mutableStateOf(false) }
        var songs by remember(track, person, revision) { mutableStateOf<List<LocalTrack>?>(null) }
        var ranked by remember(name) { mutableStateOf(false) }
        LaunchedEffect(track, person, revision) {
            if (name == null) return@LaunchedEffect
            val provider = MusicSourceId.entries.find { it.id == source && source != "local" }
            val details = person.id?.let { id ->
                withTimeoutOrNull(8000) { vm.sourceRegistry.neteaseArtist(id).data }
            }
            avatar = details?.avatar ?: directory?.avatar
            val popular = details?.hotSongs.orEmpty().filter { it.playable && !it.isTrial }.distinctBy { it.id }
            if (directory != null) {
                hot = popular.isNotEmpty()
                songs = (popular.map { it.toPlayableTrack().copy(sourceLocked = true) } + directory.candidates)
                    .filter { it.albumPlayable() }.distinctBy { it.id }
                return@LaunchedEffect
            }
            if (popular.isNotEmpty()) {
                hot = true
                songs = popular.map { it.toPlayableTrack() }
                return@LaunchedEffect
            }
            val remote = if (provider == null) emptyList() else withTimeoutOrNull(12000) {
                vm.sourceRegistry.search(provider, name, 60).data.orEmpty().map { it.toPlayableTrack() }
            }.orEmpty()
            val result = withContext(Dispatchers.Default) {
                val matches = (sequenceOf(track) + remote.asSequence() + state.tracks.asSequence() + state.playback.queue.asSequence())
                    .filter { it.playable && !it.isTrial && it.toOnlineTrack().sourceId == source &&
                        artistNames(it.artist, source).any { part -> part.equals(name, true) } }
                    .distinctBy { it.id }.toList()
                val counts = if (source == "local") vm.artistPlayCounts(matches, state) else emptyMap()
                matches.sortedByDescending { counts[it.id] ?: 0 } to counts.values.any { it > 0 }
            }
            ranked = result.second
            songs = result.first
        }
        GlassModalSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true)) {
            Column(Modifier.fillMaxWidth().fillMaxHeight(.78f).padding(horizontal = NckikSpacing.page)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    RemoteCoverThumbnail(avatar, Modifier.size(54.dp).clip(CircleShape)
                        .background(tokens.acInk.copy(alpha = .12f))) {
                        Text(name?.let { String(Character.toChars(it.codePointAt(0))) } ?: "♪",
                            style = MaterialTheme.typography.headlineSmall, color = tokens.acInk)
                    }
                    Text(name ?: if (names == null) track.artist else "选择歌手", Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall,
                        maxLines = 2, overflow = TextOverflow.Ellipsis)
                    IconButton(onClick = close) { Icon(NckikIcons.Close, "关闭") }
                }
                if (name == null) {
                    SheetLazyColumn(Modifier.fillMaxSize()) {
                        items(names.orEmpty()) { choice ->
                            Text(choice.name, Modifier.fillMaxWidth().clickable { selected = choice }.padding(vertical = 16.dp))
                        }
                    }
                    return@Column
                }
                val rows = songs.orEmpty()
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(when {
                        hot -> "热门歌曲"
                        ranked -> "我常听的"
                        source == "local" -> "本地歌曲"
                        source == "bilibili" -> "相关投稿"
                        else -> "相关歌曲"
                    }, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    GlassTextButton(onClick = { vm.playAll(rows); close() }, enabled = rows.isNotEmpty()) {
                        Text("播放全部")
                    }
                }
                if (rows.isEmpty()) Text(if (songs == null) "正在加载…" else "暂无可播放的歌曲")
                var albums by remember(rows, directory) { mutableStateOf(emptyList<SearchEntry>()) }
                LaunchedEffect(rows, directory) {
                    if (directory != null) albums = withContext(Dispatchers.Default) {
                        directoryRows(source, SearchKind.ALBUMS, rows)
                    }
                }
                DetailSongs(rows, state, vm, close, albums = albums)
            }
        }
    }
}

@Composable
internal fun ColumnScope.DetailSongs(
    rows: List<LocalTrack>, state: MainUiState, vm: MainViewModel, close: () -> Unit, album: Boolean = false,
    albums: List<SearchEntry> = emptyList(),
    header: (@Composable () -> Unit)? = null,
) {
    val tokens = LocalNckikTheme.current
    val favoriteIds = remember(state.userLists) { state.userLists.rows("favorites").map { it.text("id") }.toSet() }
    val playable = remember(rows, album) { if (album) rows.filter { it.albumPlayable() } else rows }
    val positions = remember(rows, album) {
        var next = 0
        IntArray(rows.size) { if (!album || rows[it].albumPlayable()) next++ else -1 }
    }
    val now = state.playback.currentTrack
    val highlighted = remember(rows, now?.id, state.playback.currentIndex, state.playback.queue, album) {
        val index = state.playback.currentIndex
        val aligned = album && index in playable.indices && playable[index].id == now?.id &&
            state.playback.queue.size == playable.size && playable.indices.all { playable[it].id == state.playback.queue[it].id }
        if (aligned) positions.indexOf(index)
        else rows.indices.firstOrNull { positions[it] >= 0 && rows[it].id == now?.id } ?: -1
    }
    val multiDisc = remember(rows, album) { album && rows.any { it.discNumber > 1 } }
    SheetLazyColumn(Modifier.fillMaxWidth().weight(1f)) {
        if (header != null) item { header() }
        if (albums.isNotEmpty()) {
            item { Text("专辑 · 来自当前结果", style = MaterialTheme.typography.titleSmall) }
            items(albums) { entry -> CatalogRow(entry) { vm.searchBrowse.open(entry) } }
            item { Text("单曲", style = MaterialTheme.typography.titleSmall) }
        }
        items(rows.size, key = { if (album) "$it:${rows[it].id}" else rows[it].id }) { i ->
            val item = rows[i]
            val favorite = item.id in favoriteIds
            var expanded by remember { mutableStateOf(false) }
            val disc = item.discNumber.coerceAtLeast(1)
            if (multiDisc && (i == 0 || disc != rows[i-1].discNumber.coerceAtLeast(1))) {
                Text("第 $disc 碟", Modifier.padding(vertical = 8.dp), style = MaterialTheme.typography.titleSmall)
            }
            Row(Modifier.fillMaxWidth().trackHighlight(i == highlighted)
                .clickable(enabled = positions[i] >= 0) { vm.playTrackInQueue(playable, positions[i]); close() }.padding(horizontal = if (album) 8.dp else 0.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                if (album) Text(item.albumNumber()?.toString() ?: "–", Modifier.widthIn(min = 26.dp),
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center, color = if (i == highlighted) tokens.acInk else tokens.ctl)
                else TrackCover(item)
                Column(Modifier.weight(1f).padding(start = 12.dp)) {
                    Text(item.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(if (album) item.albumSubtitle() else item.album.ifBlank { item.artist }, color = tokens.ctl, maxLines = 1,
                        style = MaterialTheme.typography.bodySmall, overflow = TextOverflow.Ellipsis)
                }
                if (positions[i] < 0) {
                    Text("不可播放", color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
                    return@Row
                }
                IconButton(onClick = { vm.toggleFavorite(item) }) {
                    Icon(if (favorite) NckikIcons.HeartFilled else NckikIcons.HeartOutline,
                        if (favorite) "取消红心" else "添加红心", tint = if (favorite) tokens.acInk else tokens.ctl)
                }
                Box {
                    IconButton(onClick = { expanded = true }) { Icon(NckikIcons.More, "曲目操作") }
                    GlassDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                        GlassDropdownMenuItem("下一首播放") { expanded = false; vm.enqueue(item, true) }
                        GlassDropdownMenuItem("加入队列") { expanded = false; vm.enqueue(item, false) }
                    }
                }
            }
        }
    }
}
