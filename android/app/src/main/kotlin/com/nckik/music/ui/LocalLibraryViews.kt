package com.nckik.music.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nckik.music.core.LibraryIndex
import com.nckik.music.core.LibraryTrack
import com.nckik.music.data.*
import com.nckik.music.core.FavoriteAlbums
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.ui.platform.LocalContext
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.components.*
import com.nckik.music.ui.sheets.*
import com.nckik.music.ui.theme.LocalNckikTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private val labels = listOf("歌曲", "专辑", "歌手", "文件夹", "Hi-Res", "智能")
private fun List<LibraryTrack>.originals() = map { it["track"] as LocalTrack }
internal fun localSearch(tracks: List<LocalTrack>, query: String) =
    LibraryIndex.searchLocalTracks(tracks.map { it.indexEntry() }, query).originals()

internal data class LocalRows(
    val tracks: List<LocalTrack> = emptyList(),
    val albums: List<LibraryIndex.Album> = emptyList(),
    val artists: List<LibraryIndex.Artist> = emptyList(),
    val folders: List<LibraryIndex.Folder> = emptyList(),
    val parent: String? = null,
    val directoryTracks: List<LocalTrack> = emptyList(),
)

internal fun localRows(entries: List<LibraryTrack>, mode: Int, path: String?): LocalRows = when (mode) {
    0 -> LocalRows(LibraryIndex.groupBySongs(entries).tracks.originals())
    1 -> LocalRows(albums = LibraryIndex.groupByAlbums(entries))
    2 -> LocalRows(artists = LibraryIndex.groupByArtists(entries))
    3 -> {
        val tree = LibraryIndex.buildFolderTree(entries)
        val nodes = tree.folders.associateBy { it.path }
        val current = nodes[path]
        LocalRows(current?.directTracks.orEmpty().originals(),
            folders = (current?.childPaths ?: tree.rootPaths).mapNotNull(nodes::get), parent = current?.parentPath,
            directoryTracks = tree.folders.filter {
                current == null || it == current || it.path.startsWith(current.path.trimEnd('/') + "/")
            }.flatMap { it.directTracks }.originals())
    }
    else -> LocalRows(LibraryIndex.filterHiRes(entries).originals())
}

internal fun LocalTrack.qualityLabel() = listOfNotNull(
    bitDepth.takeIf { it > 0 }?.let { "$it-bit" },
    sampleRate.takeIf { it > 0 }?.let { "${(it / 1000.0).toString().removeSuffix(".0")} kHz" },
).joinToString(" · ")

@Composable
internal fun LocalLibraryViews(
    state: MainUiState, model: MainViewModel, bottom: Dp, scan: () -> Unit, manage: () -> Unit,
    login: (MusicSourceId) -> Unit, playlists: @Composable () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    var mode by rememberSaveable { mutableIntStateOf(0) }
    var favoriteSortBy by rememberSaveable { mutableStateOf("favoritedAt") }
    var favoriteSourceFilter by rememberSaveable { mutableStateOf("all") }
    val scopes = remember(state.accounts, state.settings.navidrome, state.settings.webdav) { model.activeFavoriteAlbumScopes() }
    var selected by remember(scopes) { mutableStateOf<LibraryTrack?>(null) }
    selected?.let { record ->
        AlbumSheet(record.albumSeed(), state, model, favoriteRecord = record, onLogin = login) { selected = null }
    }
    var healthOpen by remember { mutableStateOf(false) }
    if (healthOpen) HealthSheet(state.tracks, model.health) { healthOpen = false }
    var smart by rememberSaveable { mutableStateOf(SmartGroup.Top) }
    var path by rememberSaveable { mutableStateOf<String?>(null) }
    var detail by remember { mutableStateOf<Pair<String, List<LocalTrack>>?>(null) }
    var adding by remember { mutableStateOf<LocalTrack?>(null) }
    var entries by remember { mutableStateOf(emptyList<LibraryTrack>()) }
    LaunchedEffect(state.tracks) {
        entries = withContext(Dispatchers.Default) { state.tracks.map { it.indexEntry() } }
    }
    Column(Modifier.fillMaxSize().padding(top = 6.dp)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp)
            .glassSurface(tokens.capsuleShape).padding(3.dp)) {
            labels.forEachIndexed { i, label ->
                val tab = if (i == 5) 6 else i
                val selected = mode == tab
                Box(Modifier.weight(if (i == 3 || i == 4) 1.2f else 1f)
                    .background(if (selected) tokens.panel else androidx.compose.ui.graphics.Color.Transparent,
                        tokens.capsuleShape).clickable { mode = tab }.padding(vertical = 10.dp), Alignment.Center) {
                    Text(label, color = if (selected) tokens.acInk else tokens.ctl,
                        style = MaterialTheme.typography.labelLarge, maxLines = 1)
                }
            }
        }
        if (mode == 6) {
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp)) {
                GlassTextButton({ healthOpen = true }) { Text("曲库体检") }
                SmartGroup.entries.forEach { item ->
                    GlassTextButton({ smart = item }) {
                        Text(item.title, color = if (smart == item) tokens.acInk else tokens.ctl,
                            fontWeight = if (smart == item) androidx.compose.ui.text.font.FontWeight.Bold else null)
                    }
                }
            }
            smart.hint?.let { Text(it, Modifier.padding(horizontal = 16.dp), color = tokens.ctl, style = MaterialTheme.typography.bodySmall) }
        }
        key(mode, path, smart) {
            var rows by remember { mutableStateOf<LocalRows?>(null) }
            if (mode == 6) {
                LaunchedEffect(state.tracks, state.listeningStats, state.hiddenStatsTracks, state.hiddenStatsSources) {
                    rows = withContext(Dispatchers.Default) {
                        LocalRows(smartTracks(state.tracks, state.listeningStats.events, smart,
                            state.hiddenStatsTracks, state.hiddenStatsSources))
                    }
                }
            } else LaunchedEffect(entries) {
                rows = if (mode == 5) LocalRows()
                else withContext(Dispatchers.Default) { localRows(entries, mode, path) }
            }
            val currentRows = rows ?: LocalRows()
            val all = if (mode == 3) currentRows.directoryTracks else currentRows.tracks
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                if (all.isNotEmpty()) GlassTextButton({ model.playAll(all) }) { Text("播放全部 (${all.size})") }
                if (mode == 6 && all.isNotEmpty()) {
                    GlassTextButton({ model.playAll(all.shuffled()) }) { Text("随机播放") }
                    GlassTextButton({ model.enqueueAll(all) }) { Text("加入队列") }
                }
                GlassTextButton({ mode = if (mode == 5) 0 else 5 }) { Text(if (mode == 5) "返回歌曲" else "歌单与精选") }
                var menu by remember { mutableStateOf(false) }
                Box {
                    GlassTextButton({ menu = true }) { Text(if (state.scanning) "扫描中" else "管理") }
                    GlassDropdownMenu(menu, { menu = false }) {
                        if (!state.scanning) GlassDropdownMenuItem("扫描本地音乐") { menu = false; scan() }
                        GlassDropdownMenuItem("管理本地歌单") { menu = false; manage() }
                    }
                }
            }
            if (mode == 1 && state.favoriteAlbumUndo != null) AlbumUndoBar(model)
            if (mode == 5) {
                playlists()
            } else {
                if (mode == 3 && path != null) {
                    BackHandler { path = currentRows.parent }
                    Row(Modifier.horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                        GlassTextButton({ path = null }) { Text("全部目录") }
                        var prefix = if (path.orEmpty().startsWith('/')) "/" else ""
                        path.orEmpty().split('/').filter { it.isNotBlank() }.forEach { segment ->
                            val target = prefix + segment
                            prefix = "$target/"
                            Text("›", color = tokens.ctl)
                            GlassTextButton({ path = target }) { Text(segment) }
                        }
                    }
                }
                BoxWithConstraints(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
                    val screen = LocalConfiguration.current
                    val columns = when {
                        maxWidth >= 850.dp -> 4
                        maxWidth >= 560.dp || screen.orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE -> 3
                        else -> 2
                    }
                    val query = remember(mode, state.favoriteAlbums, scopes, favoriteSortBy, favoriteSourceFilter) {
                        if (mode != 1) FavoriteAlbums.Query(emptyList(), emptyList()) else
                            FavoriteAlbums.queryFavorites(state.favoriteAlbums, scopes, favoriteSortBy, favoriteSourceFilter)
                    }
                    LaunchedEffect(query.sources, mode, state.loading) {
                        if (mode == 1 && !state.loading && favoriteSourceFilter !in query.sources) favoriteSourceFilter = "all"
                    }
                    val hasFavorites = query.items.isNotEmpty()
                    if (hasFavorites || currentRows.albums.isNotEmpty()) {
                        var library by remember(state.tracks) { mutableStateOf<List<LibraryTrack>?>(null) }
                        LaunchedEffect(state.tracks, query.sources) {
                            if ("local" in query.sources) library = withContext(Dispatchers.Default) {
                                state.tracks.map { it.favoriteAlbumEntry() }
                            }
                        }
                        val edge = (maxWidth - 12.dp * (columns - 1)) / columns
                        LazyVerticalGrid(GridCells.Fixed(columns), contentPadding = PaddingValues(top = 4.dp, bottom = bottom),
                            horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            if (hasFavorites) {
                                item(span = { GridItemSpan(maxLineSpan) }) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                        Text("已收藏的专辑", color = tokens.fg, style = MaterialTheme.typography.titleMedium)
                                        Text("本机保存 · 按当前账号隔离", color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
                                    }
                                }
                                item(span = { GridItemSpan(maxLineSpan) }) {
                                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        AlbumChip("收藏时间", favoriteSortBy == "favoritedAt") { favoriteSortBy = "favoritedAt" }
                                        AlbumChip("名称", favoriteSortBy == "name") { favoriteSortBy = "name" }
                                        Spacer(Modifier.width(4.dp))
                                        for (source in listOf("all") + query.sources) {
                                            AlbumChip(FavoriteAlbums.labels[source] ?: "全部", favoriteSourceFilter == source) {
                                                favoriteSourceFilter = source
                                            }
                                        }
                                    }
                                }
                                items(query.items, key = { "fav:${it["key"]}" }) { record ->
                                    SavedAlbumCard(record, library, edge) { selected = record }
                                }
                                if (currentRows.albums.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }) {
                                    Text("本地专辑", color = tokens.fg, style = MaterialTheme.typography.titleMedium)
                                }
                            }
                            items(currentRows.albums) { album ->
                                Box {
                                    val tracks = remember(album) { album.tracks.originals() }
                                    LibraryArtworkCard(album.album, listOfNotNull(album.albumArtist, album.year?.toString(),
                                        "${album.trackCount} 首").joinToString(" · "), null,
                                        album.album.take(1), edge, tracks) { detail = album.album to tracks }
                                    if (album.isHiRes) Text("Hi-Res", Modifier.padding(8.dp)
                                        .background(tokens.panel, tokens.capsuleShape).padding(7.dp, 3.dp),
                                        color = tokens.acInk, style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                    } else {
                        val list = rememberLazyListState()
                        LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(bottom = bottom)) {
                            items(currentRows.artists) { artist ->
                                Row(Modifier.fillMaxWidth().clickable { detail = artist.artist to artist.tracks.originals() }
                                    .padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                                    TrackCover(artist.tracks.first()["track"] as LocalTrack)
                                    Text(artist.artist, Modifier.weight(1f).padding(horizontal = 10.dp), color = tokens.fg)
                                    Text("${artist.trackCount} 首", color = tokens.ctl)
                                }
                            }
                            items(currentRows.folders) { folder ->
                                Row(Modifier.fillMaxWidth().clickable { path = folder.path }.padding(vertical = 16.dp)) {
                                    Text(folder.name, Modifier.weight(1f), color = tokens.fg)
                                    Text("${folder.totalTrackCount} 首  ›", color = tokens.ctl)
                                }
                            }
                            itemsIndexed(currentRows.tracks) { index, track ->
                                LibraryTrackRow(track, true, showCover = true, current = state.playback.currentTrack?.id == track.id,
                                    quality = if (mode == 4) track.qualityLabel() else null,
                                    onScanGain = { model.scanLoudness(listOf(track)) }, onEdit = { model.editTags(listOf(track)) }, onAddToPlaylist = { adding = track }) {
                                    model.playTrackInQueue(currentRows.tracks, index)
                                }
                            }
                            if (rows != null && currentRows.tracks.isEmpty() && currentRows.artists.isEmpty() && currentRows.folders.isEmpty()) item {
                                if (state.tracks.isEmpty()) {
                                    GlassTextButton(scan, enabled = !state.scanning) { Text(if (state.scanning) "扫描中…" else "扫描本地音乐") }
                                } else Text(if (mode == 4) "暂无 Hi-Res 无损曲目" else "暂无匹配曲目", Modifier.padding(20.dp), color = tokens.ctl)
                            }
                        }
                    }
                }
            }
        }
    }
    adding?.let { AddToPlaylistDialog(it, model, login, onDismiss = { adding = null }) }
    detail?.let { (title, original) ->
        // 补齐或切换版本后仍在当前弹层，不能继续使用打开时的旧地址。
        val tracks = remember(original, state.tracks, mode) {
            val keys = original.filter { it.isPcCopy && !it.albumId.isNullOrBlank() }.map { it.albumId }.toSet()
            if (mode != 1 || keys.isEmpty()) original
            else original.filterNot { it.isPcCopy && it.albumId in keys } +
                state.tracks.filter { it.isPcCopy && it.albumId in keys }
        }
        var albumOpen by remember(original) { mutableStateOf(false) }
        val context = LocalContext.current
        var plan by remember(tracks) { mutableStateOf<FavoriteAlbums.Plan?>(null) }
        LaunchedEffect(tracks) {
            if (mode == 1) plan = withContext(Dispatchers.IO) {
                FavoriteAlbums.buildAlbumPlaybackPlan(tracks.map { it.checkedAlbumTrack(context).favoriteAlbumEntry() })
            }
        }
        val playable = remember(plan, tracks) { plan?.playable?.originals() ?: tracks }
        UtilitySheet(title, { detail = null }) {
            PlayAllButton(playable.size, enabled = mode != 1 || plan != null) { model.playAll(playable); detail = null }
            plan?.takeIf { it.skippedCount > 0 }?.let {
                Text("可播放 ${it.playableCount} 首（跳过 ${it.skippedCount} 首不可播）")
            }
            if (mode == 1 && tracks.firstOrNull()?.album?.isNotBlank() == true)
                GlassTextButton({ albumOpen = true }) { Text("专辑详情") }
            if (mode == 1) GlassTextButton({ model.scanLoudness(tracks) }) { Text("扫描专辑响度") }
            if (mode == 1 && tracks.none { it.isPcCopy }) GlassTextButton({ detail = null; model.editTags(tracks, true) }) { Text("批量编辑专辑标签") }
            LazyColumn(Modifier.heightIn(max = 380.dp)) {
                itemsIndexed(plan?.ordered?.originals() ?: tracks) { index, track ->
                    val position = if (mode == 1) playable.indexOfFirst { it === track } else index
                    LibraryTrackRow(track, position >= 0 && (mode != 1 || plan != null), onScanGain = { model.scanLoudness(listOf(track)) }, onEdit = { detail = null; model.editTags(listOf(track)) },
                        onAddToPlaylist = { adding = track }) { model.playTrackInQueue(playable, position); detail = null }
                }
            }
        }
        if (albumOpen && mode == 1 && tracks.isNotEmpty()) {
            com.nckik.music.ui.sheets.AlbumSheet(tracks.first(), state, model, tracks, onLogin = login) { albumOpen = false }
        }
    }
}

@Composable
private fun AlbumChip(label: String, selected: Boolean, click: () -> Unit) {
    val tokens = LocalNckikTheme.current
    Box(Modifier.background(if (selected) tokens.ac.copy(alpha = .24f) else tokens.glassCard, tokens.capsuleShape)
        .clickable(onClick = click).padding(horizontal = 12.dp, vertical = 9.dp)) {
        Text(label, style = MaterialTheme.typography.labelLarge, color = if (selected) tokens.fg else tokens.ctl,
            fontWeight = if (selected) androidx.compose.ui.text.font.FontWeight.Bold else null)
    }
}

@Composable
private fun SavedAlbumCard(record: LibraryTrack, library: List<LibraryTrack>?, edge: Dp, click: () -> Unit) {
    val context = LocalContext.current
    val source = record.albumText("source")
    var resolution by remember(record, library) { mutableStateOf<FavoriteAlbums.Resolution?>(null) }
    LaunchedEffect(record, library) {
        if (source == "local" && library != null) resolution = withContext(Dispatchers.IO) {
            resolveSavedLocalAlbum(context, record, library)
        }
    }
    val refs = record.albumRefs()
    val status = when {
        source == "local" -> resolution?.let {
            when {
                it.foundCount == 0 -> "未找到原版"
                edge < 160.dp -> "已找到 ${it.foundCount} 首\n本机可播 ${it.playableCount} 首"
                else -> "已找到 ${it.foundCount} 首 · 本机可播 ${it.playableCount} 首"
            }
        } ?: "正在核对曲目"
        record["loggedOut"] == true -> "账号已退出"
        refs.isNotEmpty() -> "已保存 ${refs.size} 首引用"
        else -> "打开核对曲目"
    }
    val info = listOfNotNull(FavoriteAlbums.labels[source], record.albumText("albumArtist"), record.albumText("year"))
        .filter(String::isNotBlank).joinToString(" · ")
    LibraryArtworkCard(record.albumTitle(), info, record.albumText("coverUrl").ifBlank { null },
        record.albumTitle().take(1), edge, resolution?.tracks.orEmpty().originals(), status, click)
}
