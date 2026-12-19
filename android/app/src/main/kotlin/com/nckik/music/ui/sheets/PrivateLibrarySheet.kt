package com.nckik.music.ui.sheets

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nckik.music.data.*
import com.nckik.music.sources.*
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.*
import kotlinx.coroutines.*

internal class LibraryTask(private val scope: CoroutineScope) {
    var busy by mutableStateOf(false)
        private set
    var message by mutableStateOf("")

    fun run(action: suspend () -> Unit) {
        if (busy) return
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
    fun Status() {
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
internal fun PrivateAccounts(model: MainViewModel, settings: AppSettingsState, browse: (Boolean) -> Unit) {
    key(settings.navidrome) { AccountForm(model, settings, false, browse) }
    key(settings.webdav) { AccountForm(model, settings, true, browse) }
}

@Composable
private fun AccountForm(model: MainViewModel, settings: AppSettingsState, dav: Boolean, browse: (Boolean) -> Unit) {
    val nd = settings.navidrome
    val wd = settings.webdav
    val enabled = if (dav) wd.enabled else nd.enabled
    var url by remember { mutableStateOf(if (dav) wd.serverUrl else nd.serverUrl) }
    var root by remember { mutableStateOf(wd.rootPath) }
    var auth by remember { mutableStateOf(if (dav) wd.authType else "basic") }
    var user by remember { mutableStateOf(if (dav) wd.username else nd.username) }
    var password by remember { mutableStateOf("") }
    var count by remember { mutableIntStateOf(0) }
    val task = rememberLibraryTask()
    LaunchedEffect(enabled) {
        if (dav && enabled) count = withContext(Dispatchers.IO) { model.privateLibrary.index().size }
    }
    val status = when {
        !enabled -> "未配置"
        dav -> "已索引 $count 首"
        else -> "已连接 · v${nd.serverVersion}"
    }
    GlassSection(if (dav) "WebDAV 私有网盘" else "Navidrome（Subsonic）", status) {
        GlassTextField(url, { if (url != it) password = ""; url = it }, { Text("服务器地址") }, Modifier.fillMaxWidth(), enabled = !task.busy)
        if (url.trim().startsWith("http://", true)) Text("HTTP 未加密，请仅在可信网络中使用", style = MaterialTheme.typography.bodySmall)
        if (dav) {
            GlassTextField(root, { root = it }, { Text("根路径") }, Modifier.fillMaxWidth(), enabled = !task.busy)
            GlassChoiceRow("认证方式", auth, listOf("basic" to "Basic", "bearer" to "Bearer", "anonymous" to "匿名")) {
                if (!task.busy) { auth = it; password = "" }
            }
        }
        if (auth == "basic") GlassTextField(user, { user = it }, { Text("用户名") }, Modifier.fillMaxWidth(), enabled = !task.busy)
        if (auth != "anonymous") OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(),
            label = { Text(if (auth == "bearer") "访问令牌" else "密码") }, singleLine = true, enabled = !task.busy,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            visualTransformation = PasswordVisualTransformation())
        task.Status()
        Row {
            GlassButton(onClick = {
                task.run {
                    val address = normalizePrivateServerUrl(url)
                        ?: sourceFailure(SourceErrorCode.UNSUPPORTED, "请输入有效的 HTTP 或 HTTPS 地址")
                    if (dav) {
                        val config = WebDavServerConfig(true, address, root.trim().ifBlank { "/" }, auth,
                            if (auth == "basic") user.trim() else "")
                        withContext(Dispatchers.IO) { WebDavProvider.testConnection(config, password).requireData() }
                        model.configureLibrary(WD_KEY, password) { it.copy(webdav = config) }
                        count = 0
                    } else {
                        val config = NavidromeServerConfig(true, address, user.trim())
                        val version = withContext(Dispatchers.IO) { NavidromeProvider.testConnection(config, password).requireData() }
                        model.configureLibrary(ND_KEY, password) { it.copy(navidrome = config.copy(serverVersion = version)) }
                    }
                    password = ""
                    task.message = "连接已保存"
                }
            }, enabled = !task.busy && url.isNotBlank() && (auth != "basic" || user.isNotBlank()) &&
                (auth == "anonymous" || password.isNotEmpty())) { Text("连接并保存") }
            GlassTextButton(onClick = { browse(dav) }, enabled = enabled && !task.busy) { Text("浏览曲库") }
        }
        if (enabled) Row {
            if (dav) GlassTextButton(onClick = {
                task.run { count = withContext(Dispatchers.IO) { model.privateLibrary.scan(settings).size } }
            }, enabled = !task.busy) { Text("扫描曲库") }
            GlassTextButton(onClick = {
                task.run {
                    model.configureLibrary(if (dav) WD_KEY else ND_KEY, "") {
                        if (dav) it.copy(webdav = WebDavServerConfig()) else it.copy(navidrome = NavidromeServerConfig())
                    }
                }
            }, enabled = !task.busy) { Text("断开清除") }
        }
    }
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
internal fun TrackList(tracks: List<LocalTrack>, onPlay: (Int) -> Unit) {
    LazyColumn(Modifier.fillMaxWidth().heightIn(max = 390.dp)) {
        items(tracks.size) { i ->
            val track = tracks[i]
            LibraryRow(track.title, listOf(track.artist, track.album).filter { it.isNotBlank() }.joinToString(" · ")) { onPlay(i) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PrivateLibrarySheet(model: MainViewModel, settings: AppSettingsState, initialDav: Boolean,
    onDismiss: () -> Unit, onPlayed: () -> Unit) {
    var dav by remember { mutableStateOf(initialDav) }
    GlassModalSheet(onDismiss, rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        GlassSheetHeader("私有曲库", onDismiss = onDismiss)
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            GlassChoiceRow("音源", dav, listOf(false to "Navidrome", true to "WebDAV")) { dav = it }
            key(dav) {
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
        TrackList(tracks) { play(tracks, it) }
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
