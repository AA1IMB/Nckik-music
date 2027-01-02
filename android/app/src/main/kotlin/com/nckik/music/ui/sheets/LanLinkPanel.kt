package com.nckik.music.ui.sheets

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.ui.unit.dp
import androidx.compose.ui.Alignment
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.nckik.music.data.*
import com.nckik.music.sources.LAN_KEY
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.*
import kotlinx.coroutines.*

@Composable
internal fun LanLinkPanel(model: MainViewModel, settings: AppSettingsState, enabled: Boolean,
    scanner: @Composable () -> Unit) {
    val pc = settings.lanServer
    val paired = pc.host.isNotEmpty()
    var tab by remember(pc.pin, pc.host) { mutableIntStateOf(0) }
    if (paired) GlassChoiceRow(pc.deviceName, tab, listOf(0 to "配对", 1 to "电脑曲库", 2 to "遥控接力")) {
        if (enabled) tab = it
    }
    when (tab) {
        0 -> {
            var scan by remember(pc.pin, pc.host) { mutableStateOf(!paired) }
            if (paired) {
                val task = rememberLibraryTask()
                GlassSection("已配对 · ${pc.deviceName}", "v${pc.appVersion}") {
                    Text("${pc.host}:${pc.port}")
                    GlassButton(onClick = {
                        task.runAt("stats") {
                            val seconds = model.syncListeningStats()
                            task.message = "同步完成 · 累计 ${com.nckik.music.core.ListeningStats.formatDurationText(seconds)}"
                        }
                    }, modifier = Modifier.fillMaxWidth(), enabled = enabled && !task.busy) { Text("同步听歌记录") }
                    task.Status("stats")
                    val pending by model.statsReview.collectAsState()
                    pending?.let { item ->
                        val date = java.text.DateFormat.getDateInstance()
                        Text("本次跳过旧记录或时间异常记录 ${item.count} 条（${date.format(java.util.Date(item.from))} 至 ${date.format(java.util.Date(item.to))}），5 分钟内可导入。")
                        Row {
                            GlassTextButton(enabled = enabled && !task.busy, onClick = { model.reviewHistory(item.token, true) }) { Text("导入旧记录") }
                            GlassTextButton(enabled = enabled && !task.busy, onClick = { model.reviewHistory(item.token, false) }) { Text("跳过") }
                        }
                    }
                    SwitchRow("自动同步听歌记录", pc.autoStats) { value ->
                        model.updateSettings { it.copy(lanServer = it.lanServer.copy(autoStats = value)) }
                    }
                    if (pc.pin.isNotEmpty()) {
                        val palette = com.nckik.music.ui.theme.LocalNckikTheme.current
                        fun hex(color: androidx.compose.ui.graphics.Color) = "#%06x".format(color.toArgb() and 0xffffff)
                        Text("共享配色 · 仅背景、面板和强调色", style = MaterialTheme.typography.bodySmall)
                        GlassTextButton(enabled = enabled && !task.busy, onClick = {
                            task.runAt("theme") {
                                model.exchangeColors("send", SharedColors(hex(palette.base), hex(palette.panel), hex(palette.ac)))
                                task.message = "请在电脑上于 5 分钟内预览配色"
                            }
                        }) { Text("发送当前配色到电脑") }
                        GlassTextButton(enabled = enabled && !task.busy, onClick = {
                            task.runAt("theme") {
                                if (model.exchangeColors("peek") == null) task.message = "暂无待接收的配色"
                            }
                        }) { Text("在播放页预览电脑配色") }
                        task.Status("theme")
                    }
                    CollectionControls(model, pc, enabled, task)
                    if (pc.autoStats || pc.autoCollection || pc.pin.isNotEmpty()) {
                        val status by model.syncStatus.collectAsState()
                        if (pc.pin.isNotEmpty()) Text("已保存配对信息 · 加密连接", style = MaterialTheme.typography.bodySmall)
                        if (pc.autoStats || pc.autoCollection) Text("应用在前台时每 5 分钟同步一次。", style = MaterialTheme.typography.bodySmall)
                        if (status.isNotBlank()) Text(status, style = MaterialTheme.typography.bodySmall)
                    }
                    GlassTextButton(onClick = {
                        task.runAt("pair") { model.configureLibrary(LAN_KEY, "") { it.copy(lanServer = LanServerConfig()) } }
                    }, enabled = enabled && !task.busy) { Text(if (pc.pin.isEmpty()) "断开连接" else "忘记电脑") }
                    GlassTextButton(onClick = { scan = !scan }, enabled = enabled && !task.busy) {
                        Text(if (scan) "收起扫码" else "扫码或粘贴链接")
                    }
                    task.Status("pair")
                }
            }
            if (model.previousColors.collectAsState().value != null) {
                GlassTextButton(onClick = model::undoColors) { Text("撤销应用配色") }
            }
            if (scan) Text("请在可信的局域网内扫码配对，或用一次性链接收发备份和主题。",
                style = MaterialTheme.typography.bodySmall)
            SaveStatus(model)
            OfflinePanel(model, enabled)
            if (scan) scanner()
        }
        1 -> key(pc) { PcLibrary(model, settings) }
        2 -> RemotePanel(model, settings)
    }
}

@Composable
private fun OfflinePanel(model: MainViewModel, enabled: Boolean) {
    var open by remember { mutableStateOf(false) }
    GlassTextButton(onClick = { open = true }, enabled = enabled) { Text("管理离线音乐") }
    if (!open) return
    val state by model.uiState.collectAsState()
    val tracks = remember(state.tracks) { state.tracks.filter { it.isPcCopy } }
    val task = rememberLibraryTask()
    var usage by remember { mutableStateOf(OfflineMusic.Usage(0, 0)) }
    var confirm by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf(emptyList<LocalTrack>()) }
    val transfer by model.offlineTransfers.status.collectAsState()
    val canManage = !task.busy && !transfer.busy
    var albums by remember { mutableStateOf(false) }
    var checking by remember { mutableStateOf<String?>(null) }
    checking?.let { OfflineAlbumDiffSheet(model, it) { checking = null } }
    val groups = remember(tracks, albums) {
        if (albums) tracks.groupBy { it.albumId ?: it.id }.values.toList() else tracks.map { listOf(it) }
    }
    val context = androidx.compose.ui.platform.LocalContext.current
    fun size(bytes: Long) = android.text.format.Formatter.formatShortFileSize(context, bytes)
    LaunchedEffect(tracks, transfer.busy) { usage = model.offlineUsage() }
    AlertDialog(onDismissRequest = { open = false }, title = { Text("离线音乐 · ${size(usage.bytes)}") },
        text = {
            Column {
                Text("移除手机副本不会更改电脑上的文件。")
                task.Status()
                if (usage.reclaimable > 0) GlassTextButton(enabled = canManage, onClick = {
                    selected = emptyList()
                    confirm = true
                }) { Text("清理未引用文件 · ${size(usage.reclaimable)}") }
                if (tracks.isEmpty()) Text("暂无离线歌曲")
                else GlassChoiceRow("查看方式", albums, listOf(false to "歌曲", true to "专辑")) { albums = it }
                androidx.compose.foundation.lazy.LazyColumn {
                    items(groups.size) { index ->
                        val group = groups[index]
                        val track = group.first()
                        Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(if (albums) track.album.ifBlank { track.title } else track.title, maxLines = 2)
                                val bytes = group.distinctBy { it.fileName }.sumOf { it.fileSize }
                                val detail = if (albums) "${group.size} 首" else track.artist
                                Text("$detail · ${size(bytes)}", style = MaterialTheme.typography.bodySmall, maxLines = 1)
                            }
                            if (albums && !track.albumId.isNullOrBlank())
                                GlassTextButton(enabled = canManage, onClick = { checking = track.albumId }) { Text("检查变化") }
                            GlassTextButton(enabled = canManage, onClick = {
                                selected = group
                                confirm = true
                            }) { Text("移除") }
                        }
                    }
                }
            }
        }, confirmButton = { GlassTextButton(onClick = { open = false }) { Text("完成") } })
    if (confirm) AlertDialog(onDismissRequest = { confirm = false },
        title = { Text(when (selected.size) {
            0 -> "清理未引用文件？"
            1 -> "移除《${selected.first().title}》的离线副本？"
            else -> "移除《${selected.first().album}》的 ${selected.size} 首离线歌曲？"
        }) },
        text = { Text(if (selected.isEmpty()) "未完成的下载需要重新开始。" else "仍在队列、红心或歌单中的歌曲会保留。") },
        confirmButton = { GlassTextButton(enabled = canManage, onClick = {
            confirm = false
            val songs = selected
            task.run {
                val (next, count) = model.removeOffline(songs)
                usage = next
                task.message = if (songs.isEmpty()) "已清理" else "已移除 $count 首，保留 ${songs.size - count} 首"
            }
        }) { Text(if (selected.isEmpty()) "清理" else "移除") } },
        dismissButton = { GlassTextButton(onClick = { confirm = false }) { Text("取消") } })
}

@Composable
private fun SaveStatus(model: MainViewModel) {
    val controller = model.offlineTransfers
    val status by controller.status.collectAsState()
    var confirm by remember { mutableStateOf(false) }
    if (status.message.isBlank()) return
    Text(status.message, style = MaterialTheme.typography.bodySmall, maxLines = 3)
    status.fraction?.let { fraction ->
        LinearProgressIndicator(progress = { fraction }, modifier = Modifier.fillMaxWidth())
    }
    if (status.titles.isNotEmpty()) Text(status.titles, maxLines = 2, style = MaterialTheme.typography.bodySmall)
    if (status.busy) GlassTextButton(onClick = controller::pause) { Text("暂停保存") }
    else if (status.pending) Row {
        GlassTextButton(onClick = { controller.start() }) { Text("继续保存") }
        GlassTextButton(onClick = { confirm = true }) { Text("移除任务") }
    }
    if (confirm) AlertDialog(onDismissRequest = { confirm = false },
        title = { Text("移除保存任务？") },
        text = { Text("保留已保存的歌曲。未完成的分段可在「管理离线音乐」中清理。") },
        confirmButton = { GlassTextButton(onClick = {
            confirm = false
            controller.discard()
        }) { Text("移除") } },
        dismissButton = { GlassTextButton(onClick = { confirm = false }) { Text("取消") } })
}

@Composable
private fun PcLibrary(model: MainViewModel, settings: AppSettingsState) {
    var query by remember { mutableStateOf("") }
    var offset by remember { mutableIntStateOf(0) }
    var retry by remember { mutableIntStateOf(0) }
    var total by remember { mutableIntStateOf(0) }
    var tracks by remember { mutableStateOf(emptyList<LocalTrack>()) }
    var allowed by remember { mutableStateOf(emptySet<String>()) }
    val transfer = rememberLibraryTask()
    val status by model.offlineTransfers.status.collectAsState()
    val canStart = !status.busy && !status.pending && !transfer.busy
    var selected by remember { mutableStateOf<LocalTrack?>(null) }
    var album by remember { mutableStateOf(emptyList<LocalTrack>()) }
    var shared by remember { mutableStateOf(false) }
    var lists by remember { mutableStateOf(emptyList<PcPlaylist>()) }
    var listName by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    val task = rememberLibraryTask()
    LaunchedEffect(query, offset, retry) {
        loading = true
        task.execute {
            if (query.isNotBlank() && offset == 0) delay(320)
            val search = query.trim()
            val start = offset
            val page = withContext(Dispatchers.IO) {
                LanLinkClient.fetchLibrary(model.privateLibrary.target(settings), search, start, 100)
            }
            allowed = (if (start == 0) emptySet() else allowed) + page.items.filter { it.canSave }.map { it.id }
            shared = page.offlinePlaylists
            total = page.total
            tracks = tracks.take(start) + page.items.map { it.playable() }
        }
        loading = false
    }
    GlassTextField(query, { query = it; offset = 0; tracks = emptyList(); total = 0 },
        { Text("搜索电脑曲库") }, Modifier.fillMaxWidth())
    Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        Text("已载入 ${tracks.size} / $total 首", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
        GlassTextButton(enabled = !loading && !transfer.busy, onClick = {
            offset = 0
            retry++
        }) { Text("刷新曲库") }
    }
    SaveStatus(model)
    transfer.Status()
    if (shared) GlassTextButton(enabled = canStart, onClick = {
        transfer.run {
            lists = withContext(Dispatchers.IO) { LanLinkClient.playlists(model.privateLibrary.target(settings)) }
            if (lists.isEmpty()) transfer.message = "电脑歌单中暂无可保存的本地歌曲"
        }
    }) { Text("查看电脑歌单") }
    if (lists.isNotEmpty()) AlertDialog(onDismissRequest = { lists = emptyList() },
        title = { Text("电脑歌单") },
        text = {
            androidx.compose.foundation.lazy.LazyColumn {
                items(lists.size) { i ->
                    val list = lists[i]
                    LibraryRow(list.name, "可保存 ${list.count} 首本地歌曲") {
                        lists = emptyList()
                        transfer.run {
                            album = withContext(Dispatchers.IO) {
                                LanLinkClient.playlist(model.privateLibrary.target(settings), list)
                            }
                            listName = list.name
                        }
                    }
                }
            }
        }, confirmButton = { GlassTextButton(onClick = { lists = emptyList() }) { Text("关闭") } })
    selected?.let { seed ->
        AlertDialog(onDismissRequest = { selected = null }, title = { Text(seed.title, maxLines = 2) },
            text = { Text(seed.album, maxLines = 2) },
            confirmButton = { GlassTextButton(onClick = {
                selected = null
                model.offlineTransfers.start(listOf(seed))
            }) { Text("仅保存这首") } },
            dismissButton = { GlassTextButton(onClick = {
                selected = null
                transfer.run {
                    listName = null
                    album = model.pcAlbum(seed)
                }
            }) { Text("查看整张专辑") } })
    }
    if (album.isNotEmpty()) {
        AlertDialog(onDismissRequest = { album = emptyList() },
            title = { Text(listName ?: album.first().album, maxLines = 2) },
            text = {
                androidx.compose.foundation.lazy.LazyColumn {
                    items(album.size) { i -> Text("${i + 1}  ${album[i].title}", maxLines = 2) }
                }
            },
            confirmButton = { GlassTextButton(onClick = {
                model.offlineTransfers.start(album, listName)
                album = emptyList()
            }) { Text(if (listName == null) "保存 ${album.size} 首" else "新建歌单并保存 ${album.size} 首") } },
            dismissButton = { GlassTextButton(onClick = { album = emptyList() }) { Text("取消") } })
    }
    TrackList(tracks, action = { track ->
        if (track.id in allowed) GlassTextButton(enabled = canStart, onClick = {
            if (track.albumId != null) selected = track else model.offlineTransfers.start(listOf(track))
        }) { Text("保存到手机") }
    }) { model.playTrackInQueue(tracks, it) }
    if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
    task.Status()
    if (!loading && (tracks.size < total || task.message.isNotEmpty())) {
        GlassTextButton(onClick = { offset = tracks.size; retry++ }) {
            Text(if (task.message.isEmpty()) "加载更多" else "重试")
        }
    }
}

private fun clock(seconds: Double) = seconds.toInt().coerceAtLeast(0).let {
    "${it / 60}:${(it % 60).toString().padStart(2, '0')}"
}

@Composable
private fun RemotePanel(model: MainViewModel, settings: AppSettingsState) {
    val task = rememberLibraryTask()
    var state by remember { mutableStateOf(LanRemoteState()) }
    var offline by remember { mutableStateOf(false) }
    var volume by remember { mutableStateOf<Float?>(null) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val library = model.privateLibrary
    var revision by remember { mutableIntStateOf(0) }
    var handoff by remember(settings.lanServer) { mutableStateOf<HandoffPlan?>(null) }
    LaunchedEffect(lifecycle, settings.lanServer) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive) {
                if (!task.busy && handoff == null) {
                    val request = revision
                    val result = withContext(Dispatchers.IO) {
                        runCatching { LanLinkClient.fetchRemoteState(library.target(settings)) }
                    }
                    if (request == revision) {
                        offline = result.isFailure
                        result.getOrNull()?.let { state = it }
                    }
                }
                delay(2000)
            }
        }
    }
    fun command(name: String, params: Map<String, Any?> = emptyMap()) = task.run {
        revision++
        state = withContext(Dispatchers.IO) {
            val pc = library.target(settings)
            if (name.isEmpty()) LanLinkClient.fetchRemoteState(pc) else LanLinkClient.sendRemoteCommand(pc, name, params)
        }
        offline = false
    }
    GlassSection(state.track?.title?.ifBlank { "电脑播放" } ?: "电脑播放",
        if (offline) "连接中断" else if (state.playing) "播放中" else "已暂停") {
        state.track?.artist?.takeIf { it.isNotBlank() }?.let { Text(it) }
        if (state.durationSec > 0) {
            LinearProgressIndicator(progress = { (state.positionSec / state.durationSec).toFloat().coerceIn(0f, 1f) },
                modifier = Modifier.fillMaxWidth())
        }
        Text("${clock(state.positionSec)} / ${clock(state.durationSec)}")
        val output = state.audioPath.ifBlank { if (state.exclusive) "WASAPI 独占" else "系统混音" }
        Text(if (state.bitPerfect) "$output · 位完美" else output,
            style = MaterialTheme.typography.labelMedium)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            GlassTextButton(onClick = { command("prev") }, enabled = !task.busy) { Text("上一首") }
            GlassButton(onClick = { command("toggle") }, enabled = !task.busy) { Text(if (state.playing) "暂停" else "播放") }
            GlassTextButton(onClick = { command("next") }, enabled = !task.busy) { Text("下一首") }
        }
        val level = volume ?: state.volume.toFloat().coerceIn(0f, 1f)
        Text("音量 ${(level * 100).toInt()}%" + if (state.muted) " · 静音" else "")
        Slider(level, { volume = it }, enabled = !task.busy, onValueChangeFinished = {
            command("volume", mapOf("value" to (volume ?: level).toDouble()))
            volume = null
        })
        GlassTextButton(onClick = { command("") }, enabled = !task.busy) { Text("刷新播放状态") }
    }
    task.Status()
    fun preview(toPc: Boolean) = task.run {
        revision++
        handoff = model.previewHandoff(toPc)
    }
    GlassButton(onClick = { preview(true) }, modifier = Modifier.fillMaxWidth(), enabled = !task.busy) {
        Text("接力到电脑")
    }
    GlassButton(onClick = { preview(false) }, modifier = Modifier.fillMaxWidth(), enabled = !task.busy) {
        Text("接力到手机")
    }
    handoff?.let { plan ->
        HandoffSheet(plan, task, close = { handoff = null }) {
            task.run {
                try {
                    task.message = model.confirmHandoff(plan)
                } finally { handoff = null }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HandoffSheet(plan: HandoffPlan, task: LibraryTask, close: () -> Unit, confirm: () -> Unit) {
    val review = plan.review
    val destination = if (plan.toPc) "电脑" else "手机"
    val size = review.payload.items.size
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true,
        confirmValueChange = { it != SheetValue.Hidden || !task.busy })
    GlassModalSheet(onDismissRequest = { if (!task.busy) close() }, sheetState = sheet) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(.72f).padding(horizontal = 20.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("接力到$destination", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                GlassTextButton(onClick = close, enabled = !task.busy) { Text("取消") }
            }
            task.Status()
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                item {
                    if (review.allowed) {
                        val current = review.current!!
                        Text(current.title.ifBlank { "当前歌曲" }, style = MaterialTheme.typography.titleMedium)
                        Text("${clock(review.payload.positionSec)} · ${if (review.payload.playing) "继续播放" else "保持暂停"}")
                        Text("用这 $size 首歌替换${destination}的播放队列，原歌单不变。")
                    } else Text("当前歌曲无法在${destination}上播放。请切换歌曲后重试。")
                    if (review.omitted > 0) Text("一次最多接力 500 首。本次只检查第 ${review.offset + 1} 至 ${review.offset + 500} 首。")
                    if (review.allowed && review.payload.playing && review.revision.isBlank()) Text("电脑版本较旧，接力后请手动暂停原设备。")
                    if (review.payload.items.any { !it.id.startsWith("lan:") })
                        Text("在线歌曲能否播放取决于${destination}上的账号权限。", style = MaterialTheme.typography.bodySmall)
                }
                if (review.skipped.isNotEmpty()) item {
                    Text(if (review.allowed) "将跳过 ${review.skipped.size} 首" else "无法接力的歌曲", style = MaterialTheme.typography.titleMedium)
                }
                items(review.skipped, key = { it.index }) { skipped ->
                    val reason = when (skipped.reason) {
                        "private" -> "私有音源不支持接力"
                        "local" -> "仅在手机上可用"
                        else -> "电脑上找不到文件"
                    }
                    val name = skipped.title.takeIf { it.isNotBlank() }?.let { "$it · " }.orEmpty()
                    Text("第 ${skipped.index + 1} 首 · $name$reason", style = MaterialTheme.typography.bodyMedium)
                }
            }
            if (review.allowed) GlassButton(onClick = confirm, enabled = !task.busy,
                modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                Text("确认接力 $size 首")
            }
        }
    }
}
