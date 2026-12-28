package com.nckik.music.ui.sheets

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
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
    var tab by remember(pc) { mutableIntStateOf(0) }
    if (paired) GlassChoiceRow(pc.deviceName, tab, listOf(0 to "配对", 1 to "电脑曲库", 2 to "遥控接力")) {
        if (enabled) tab = it
    }
    when (tab) {
        0 -> {
            var scan by remember(pc) { mutableStateOf(!paired) }
            if (paired) {
                val task = rememberLibraryTask()
                GlassSection("已配对 · ${pc.deviceName}", "v${pc.appVersion}") {
                    Text("${pc.host}:${pc.port}")
                    GlassButton(onClick = {
                        task.run {
                            val seconds = model.syncListeningStats()
                            task.message = "同步完成 · 累计 ${com.nckik.music.core.ListeningStats.formatDurationText(seconds)}"
                        }
                    }, modifier = Modifier.fillMaxWidth(), enabled = enabled && !task.busy) { Text("同步听歌记录") }
                    SwitchRow("自动同步听歌记录", pc.autoStats) { value ->
                        model.updateSettings { it.copy(lanServer = it.lanServer.copy(autoStats = value)) }
                    }
                    GlassButton(onClick = {
                        task.run {
                            model.syncCollection()
                            task.message = "在线曲库已同步"
                        }
                    }, modifier = Modifier.fillMaxWidth(), enabled = enabled && !task.busy) { Text("同步在线曲库") }
                    SwitchRow("自动同步在线曲库", pc.autoCollection) { value ->
                        model.updateSettings { it.copy(lanServer = it.lanServer.copy(autoCollection = value)) }
                    }
                    Text("合并在线红心、歌单、电台已播记录和歌词偏移。保留本机偏移，不同步删除。", style = MaterialTheme.typography.bodySmall)
                    if (pc.autoStats || pc.autoCollection || pc.pin.isNotEmpty()) {
                        val status by model.syncStatus.collectAsState()
                        if (pc.pin.isNotEmpty()) Text("已记住电脑 · 加密连接", style = MaterialTheme.typography.bodySmall)
                        if (pc.autoStats || pc.autoCollection) Text("应用在前台时每 5 分钟同步一次。", style = MaterialTheme.typography.bodySmall)
                        if (status.isNotBlank()) Text(status, style = MaterialTheme.typography.bodySmall)
                    }
                    GlassTextButton(onClick = {
                        task.run { model.configureLibrary(LAN_KEY, "") { it.copy(lanServer = LanServerConfig()) } }
                    }, enabled = enabled && !task.busy) { Text(if (pc.pin.isEmpty()) "断开连接" else "忘记电脑") }
                    GlassTextButton(onClick = { scan = !scan }, enabled = enabled && !task.busy) {
                        Text(if (scan) "收起扫码" else "扫码互传或重新配对")
                    }
                    task.Status()
                }
            }
            Text("扫描配对码，或使用一次性链接收发备份和主题。仅在可信局域网中连接。",
                style = MaterialTheme.typography.bodySmall)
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
    val tracks = remember(state.tracks) { state.tracks.filter { it.id.startsWith("pcfile:") } }
    val task = rememberLibraryTask()
    var usage by remember { mutableStateOf(OfflineMusic.Usage(0, 0)) }
    var confirm by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf<LocalTrack?>(null) }
    val context = androidx.compose.ui.platform.LocalContext.current
    fun size(bytes: Long) = android.text.format.Formatter.formatShortFileSize(context, bytes)
    LaunchedEffect(tracks) { usage = model.offlineUsage() }
    AlertDialog(onDismissRequest = { open = false }, title = { Text("离线音乐 · ${size(usage.bytes)}") },
        text = {
            Column {
                Text("移除手机副本不会更改电脑上的文件。")
                task.Status()
                if (usage.reclaimable > 0) GlassTextButton(enabled = !task.busy, onClick = {
                    selected = null
                    confirm = true
                }) { Text("清理未引用文件 · ${size(usage.reclaimable)}") }
                if (tracks.isEmpty()) Text("暂无离线歌曲")
                androidx.compose.foundation.lazy.LazyColumn {
                    items(tracks.size) { index ->
                        val track = tracks[index]
                        Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                            Text(track.title, Modifier.weight(1f), maxLines = 2)
                            GlassTextButton(enabled = !task.busy, onClick = {
                                selected = track
                                confirm = true
                            }) { Text("移除") }
                        }
                    }
                }
            }
        }, confirmButton = { GlassTextButton(onClick = { open = false }) { Text("完成") } })
    if (confirm) AlertDialog(onDismissRequest = { confirm = false },
        title = { Text(selected?.let { "移除《${it.title}》的离线副本？" } ?: "清理未引用文件？") },
        text = { Text(if (selected == null) "未完成的下载需要重新开始。" else "仍在队列、红心或歌单中的歌曲会保留。") },
        confirmButton = { GlassTextButton(onClick = {
            confirm = false
            val track = selected
            task.run { usage = model.removeOffline(track) }
        }) { Text(if (selected == null) "清理" else "移除") } },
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
    var transferJob by remember { mutableStateOf<Job?>(null) }
    var selected by remember { mutableStateOf<LocalTrack?>(null) }
    var album by remember { mutableStateOf(emptyList<LocalTrack>()) }
    var failures by remember { mutableStateOf(emptyList<LocalTrack>()) }
    // 只有用户暂停时才复制剩余条目，避免长专辑逐首复制整段列表。
    var remaining by remember { mutableStateOf<(() -> List<LocalTrack>)?>(null) }
    fun save(items: List<LocalTrack>) {
        transfer.run {
            transferJob = currentCoroutineContext()[Job]
            val failed = mutableListOf<LocalTrack>()
            var reason = ""
            failures = emptyList()
            for ((index, track) in items.withIndex()) {
                remaining = { failed + items.drop(index) }
                currentCoroutineContext().ensureActive()
                val count = "${index + 1}/${items.size}"
                transfer.message = "$count · 正在准备《${track.title}》"
                try {
                    model.savePcTrack(track) { percent ->
                        transfer.message = if (percent == 100) "$count · 正在校验文件" else "$count · 正在保存 $percent%"
                    }
                } catch (error: LanTransferException) {
                    failed.add(track)
                    reason = error.message.orEmpty()
                    if (error.stopBatch) {
                        failed.addAll(items.drop(index + 1))
                        break
                    }
                }
            }
            remaining = null
            failures = failed.toList()
            transfer.message = if (failed.isEmpty()) "已保存 ${items.size} 首到本地曲库"
                else "已保存 ${items.size - failed.size} 首，${failed.size} 首未保存。$reason"
        }
    }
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
    transfer.Status()
    if (transfer.busy) GlassTextButton(onClick = {
        transferJob?.cancel()
        failures = remaining?.invoke() ?: failures
        remaining = null
        transfer.message = if (failures.isEmpty()) "已取消" else "已暂停，剩余 ${failures.size} 首"
    }) { Text(if (remaining == null) "取消" else "暂停保存") }
    if (failures.isNotEmpty() && !transfer.busy) {
        Text(failures.joinToString("、", limit = 3) { it.title }, maxLines = 2)
        GlassTextButton(onClick = { save(failures) }) { Text("继续保存 ${failures.size} 首") }
    }
    selected?.let { seed ->
        AlertDialog(onDismissRequest = { selected = null }, title = { Text(seed.title, maxLines = 2) },
            text = { Text(seed.album, maxLines = 2) },
            confirmButton = { GlassTextButton(onClick = {
                selected = null
                save(listOf(seed))
            }) { Text("仅保存这首") } },
            dismissButton = { GlassTextButton(onClick = {
                selected = null
                transfer.run {
                    transferJob = currentCoroutineContext()[Job]
                    album = model.pcAlbum(seed)
                }
            }) { Text("查看整张专辑") } })
    }
    if (album.isNotEmpty()) {
        AlertDialog(onDismissRequest = { album = emptyList() },
            title = { Text(album.first().album, maxLines = 2) },
            text = {
                androidx.compose.foundation.lazy.LazyColumn {
                    items(album.size) { i -> Text("${i + 1}  ${album[i].title}", maxLines = 2) }
                }
            },
            confirmButton = { GlassTextButton(onClick = {
                save(album)
                album = emptyList()
            }) { Text("保存 ${album.size} 首") } },
            dismissButton = { GlassTextButton(onClick = { album = emptyList() }) { Text("取消") } })
    }
    TrackList(tracks, action = { track ->
        if (track.id in allowed) GlassTextButton(enabled = !transfer.busy, onClick = {
            if (track.albumId != null) selected = track else save(listOf(track))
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
    LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive) {
                if (!task.busy) {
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
        Text(listOfNotNull(if (state.exclusive) "WASAPI 独占" else "共享输出",
            if (state.bitPerfect) "Bit-perfect" else null, state.audioPath.ifBlank { null }).joinToString(" · "),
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
    GlassButton(onClick = {
        task.run {
            revision++
            val payload = try { model.currentHandoff() } catch (e: IllegalArgumentException) {
                task.message = e.message.orEmpty()
                return@run
            }
            val count = withContext(Dispatchers.IO) { LanLinkClient.sendHandoffToPc(library.target(settings), payload) }
            if (count == payload.items.size) model.pauseAfterHandoff(payload)
            task.message = "电脑已接收 $count 首"
        }
    }, modifier = Modifier.fillMaxWidth(), enabled = !task.busy) { Text("在电脑上继续播放") }
    GlassButton(onClick = {
        task.run {
            revision++
            val payload = withContext(Dispatchers.IO) { LanLinkClient.exportHandoffFromPc(library.target(settings)) }
            model.receiveHandoff(payload)
            task.message = "已接收 ${payload.items.size} 首"
            if (payload.playing) {
                try {
                    state = withContext(Dispatchers.IO) { LanLinkClient.sendRemoteCommand(library.target(settings), "pause") }
                } catch (_: java.io.IOException) { task.message = "手机已开始播放，请手动暂停电脑" }
            }
        }
    }, modifier = Modifier.fillMaxWidth(), enabled = !task.busy) { Text("在手机上继续播放") }
}
