package com.nckik.music.ui.sheets

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nckik.music.data.*
import com.nckik.music.sources.*
import com.nckik.music.ui.SearchEntry
import com.nckik.music.ui.SearchKind
import com.nckik.music.ui.directoryRows
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.*
import kotlinx.coroutines.*

internal class LibraryTask(private val scope: CoroutineScope) {
    var busy by mutableStateOf(false)
        private set
    var message by mutableStateOf("")

    private var location by mutableStateOf<String?>(null)

    fun run(action: suspend () -> Unit) = runAt(null, action)

    // 同一张设置卡共用忙碌状态，但结果只显示在发起操作的控件旁。
    fun runAt(section: String?, action: suspend () -> Unit) {
        if (busy) return
        location = section
        busy = true
        scope.launch {
            try {
                execute(action)
            } finally {
                busy = false
            }
        }
    }

    suspend fun execute(action: suspend () -> Unit) {
        message = ""
        try {
            action()
        } catch (error: CancellationException) {
            throw error
        } catch (error: LanTransferException) {
            message = error.message.orEmpty()
        } catch (error: SourceFailure) {
            message = error.message.orEmpty()
        } catch (_: Exception) {
            message = "操作失败，请检查服务器连接和配置"
        }
    }

    @Composable
    fun Status(section: String? = null) {
        if (section != location) return
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (message.isNotBlank()) Text(message, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
internal fun rememberLibraryTask(): LibraryTask {
    val scope = rememberCoroutineScope()
    return remember(scope) { LibraryTask(scope) }
}

@Composable
internal fun LibraryRow(title: String, detail: String, onClick: () -> Unit) {
    Column(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 10.dp)) {
        Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
        if (detail.isNotBlank()) Text(detail, maxLines = 1, overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
internal fun TrackList(tracks: List<LocalTrack>, action: (@Composable (LocalTrack) -> Unit)? = null, onPlay: (Int) -> Unit) {
    LazyColumn(Modifier.fillMaxWidth().heightIn(max = 390.dp)) {
        items(tracks.size) { i ->
            val track = tracks[i]
            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) {
                    LibraryRow(track.title, listOf(track.artist, track.album).filter { it.isNotBlank() }.joinToString(" · ")) { onPlay(i) }
                }
                action?.invoke(track)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PrivateLibrarySheet(model: MainViewModel, settings: AppSettingsState, initialDav: Boolean,
    onDismiss: () -> Unit, onPlayed: () -> Unit) {
    com.nckik.music.ui.theme.GlassRegion("library") {
        var dav by remember { mutableStateOf(initialDav) }
        GlassModalSheet(onDismiss, rememberModalBottomSheetState(skipPartiallyExpanded = true), handleDragOnly = true) {
            GlassSheetHeader("私有曲库", onDismiss = onDismiss)
            Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                GlassChoiceRow("音源", dav, listOf(false to "Navidrome", true to "WebDAV")) { dav = it }
                key(dav, settings.navidrome, settings.webdav) {
                    if (if (dav) settings.webdav.enabled else settings.navidrome.enabled) {
                        LibraryBrowser(model, settings, dav) { tracks, index ->
                            model.playTrackInQueue(tracks, index)
                            onPlayed()
                        }
                    } else Text("请先在设置 → 账号中连接曲库")
                }
            }
        }
    }
}

@Composable
private fun LibraryBrowser(model: MainViewModel, settings: AppSettingsState, dav: Boolean,
    play: (List<LocalTrack>, Int) -> Unit) {
    val library = model.privateLibrary
    val config = settings.navidrome
    val task = rememberLibraryTask()
    var query by remember { mutableStateOf("") }
    var index by remember { mutableStateOf(emptyList<WebDavIndexedTrack>()) }
    var tracks by remember { mutableStateOf(emptyList<LocalTrack>()) }
    var lists by remember { mutableStateOf(emptyList<OnlinePlaylist>()) }
    var albums by remember { mutableStateOf(emptyList<OnlinePlaylist>()) }
    var loading by remember { mutableStateOf(false) }
    GlassTextField(query, { query = it }, { Text("搜索歌曲、歌手或专辑") }, Modifier.fillMaxWidth())
    if (dav) {
        LaunchedEffect(Unit) { index = withContext(Dispatchers.IO) { library.index() } }
        GlassTextButton(onClick = {
            task.run { index = withContext(Dispatchers.IO) { library.scan(settings) } }
        }, enabled = !task.busy) { Text("重新扫描 · 已索引 ${index.size} 首") }
    }
    LaunchedEffect(query, index) {
        loading = true
        tracks = emptyList()
        task.execute {
            val q = query.trim()
            if (q.isNotBlank()) delay(300)
            if (dav) {
                tracks = withContext(Dispatchers.Default) {
                    index.filter { q.isEmpty() || "${it.title} ${it.artist} ${it.album}".contains(q, true) }.map { it.playable() }
                }
            } else if (q.isNotEmpty()) {
                tracks = withContext(Dispatchers.IO) {
                    NavidromeProvider.search(config, library.secret(ND_KEY, settings), q, 100).requireData().map { it.toPlayableTrack() }
                }
            } else {
                val secret = withContext(Dispatchers.IO) { library.secret(ND_KEY, settings) }
                coroutineScope {
                    val playlists = async(Dispatchers.IO) { NavidromeProvider.userPlaylists(config, secret) }
                    val newest = async(Dispatchers.IO) { NavidromeProvider.albums(config, secret) }
                    lists = playlists.await().data.orEmpty()
                    albums = newest.await().data.orEmpty()
                    task.message = listOf(playlists.await(), newest.await()).firstOrNull { !it.ok }?.message.orEmpty()
                }
            }
        }
        loading = false
    }
    task.Status()
    if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
    if (dav || query.isNotBlank()) {
        if (!loading && tracks.isEmpty()) Text(if (dav && index.isEmpty()) "请先扫描曲库" else "没有匹配的歌曲")
        var kind by remember(query) { mutableStateOf(SearchKind.SONGS) }
        if (query.isNotBlank()) GlassChoiceRow("来自当前结果", kind, SearchKind.entries.map { it to it.label }) { kind = it }
        if (kind == SearchKind.SONGS) TrackList(tracks) { play(tracks, it) }
        else {
            var entries by remember(tracks, kind) { mutableStateOf(emptyList<SearchEntry>()) }
            LaunchedEffect(tracks, kind) {
                entries = withContext(Dispatchers.Default) {
                    directoryRows(if (dav) "webdav" else "navidrome", kind, tracks.map { it.copy(sourceLocked = true) })
                }
            }
            LazyColumn(Modifier.heightIn(max = 420.dp)) {
                items(entries) { entry -> LibraryRow(entry.name, entry.info) { model.searchBrowse.open(entry) } }
            }
        }
    } else {
        fun open(item: OnlinePlaylist, album: Boolean) = task.run {
            val queue = withContext(Dispatchers.IO) {
                val secret = library.secret(ND_KEY, settings)
                val result = if (album) NavidromeProvider.albumTracks(config, secret, item.id)
                    else NavidromeProvider.playlistTracks(config, secret, item.id)
                result.requireData().map { it.toPlayableTrack() }
            }
            if (queue.isEmpty()) task.message = "暂无歌曲" else play(queue, 0)
        }
        LazyColumn(Modifier.heightIn(max = 420.dp)) {
            item { Text("我的歌单", style = MaterialTheme.typography.titleMedium) }
            items(lists) { LibraryRow(it.name, "${it.trackCount} 首 · ${it.creator}") { open(it, false) } }
            item { Text("最新专辑", style = MaterialTheme.typography.titleMedium) }
            items(albums) { LibraryRow(it.name, it.creator) { open(it, true) } }
        }
    }
}
