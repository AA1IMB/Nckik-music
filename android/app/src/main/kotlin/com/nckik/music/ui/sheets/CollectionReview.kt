package com.nckik.music.ui.sheets

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.nckik.music.data.*
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.theme.NckikIcons
import com.nckik.music.ui.components.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

private val categories = mapOf("favorites" to "红心收藏", "playlists" to "自建歌单", "lyrics" to "配词与偏移", "radio" to "电台记录")
private val names = mapOf('f' to "红心", 'p' to "歌单", 'o' to "歌词偏移", 'b' to "配词", 'd' to "不感兴趣", 'r' to "电台已播")
private val kinds = mapOf("add" to "新增", "edit" to "修改", "remove" to "移除", "conflict" to "冲突", "restore" to "恢复")

@Composable
internal fun CollectionControls(model: MainViewModel, pc: LanServerConfig, enabled: Boolean, task: LibraryTask) {
    if (pc.pin.isBlank()) {
        var started by remember(model, pc.host, pc.port) { mutableStateOf<Boolean?>(null) }
        LaunchedEffect(model, pc.host, pc.port) {
            started = model.hasCollectionHistory()
        }
        if (started == null) return
        if (started == true) {
            Text("曲库已有同步记录。请扫描电脑上的加密配对码后再同步。", style = MaterialTheme.typography.bodySmall)
            return
        }
        GlassButton(onClick = { task.run { model.syncCollection(); task.message = "已合并在线曲库" } },
            modifier = Modifier.fillMaxWidth(), enabled = enabled && !task.busy) { Text("合并在线曲库") }
        task.Status()
        Text("临时连接只合并新增记录。要预览变更，请使用加密配对", style = MaterialTheme.typography.bodySmall)
        return
    }
    var plan by remember(pc.pin) { mutableStateOf<CollectionPlan?>(null) }
    var status by remember(pc.pin) { mutableStateOf(Triple(0L, false, false)) }
    var peer by remember(pc.pin) { mutableStateOf(MainViewModel.CollectionPeer()) }
    var reset by remember { mutableStateOf(false) }
    var expanded by remember { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current
    LaunchedEffect(pc.pin, task.busy, plan, lifecycle) {
        if (task.busy || plan != null) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            var checkVersion = true
            while (true) {
                try {
                    status = model.collectionStatus(pc.pin)
                    peer = model.collectionPeer(checkVersion)
                    checkVersion = !peer.available
                } catch (e: CancellationException) { throw e }
                catch (error: Exception) {
                    val hint = (error as? LanTransferException)?.message ?: "无法读取同步状态，请检查两端连接。"
                    peer = MainViewModel.CollectionPeer(available = false, hint = hint)
                    checkVersion = true
                }
                delay(if (checkVersion) 60_000L else 15_000L)
            }
        }
    }
    DisposableEffect(plan) {
        model.reviewingCollection(plan != null)
        onDispose { model.reviewingCollection(false) }
    }
    val canUse = enabled && !task.busy
    if (peer.legacy) {
        Text("这台电脑只支持合并新增记录。更新电脑端后可预览变更。", style = MaterialTheme.typography.bodySmall)
        GlassButton(onClick = { task.run { model.syncCollection(); task.message = "已合并在线曲库" } },
            modifier = Modifier.fillMaxWidth(), enabled = canUse) { Text("合并在线曲库") }
        task.Status()
        return
    }
    val pending = status.third || peer.pending
    GlassTextButton({ expanded = !expanded }, enabled = canUse) {
        Text(if (expanded) "收起同步范围" else "同步范围 · 已选 ${pc.syncScope.size} 项")
    }
    if (expanded) {
        for ((id, label) in categories) {
            val checked = id in pc.syncScope
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                .toggleable(checked, enabled = canUse, role = Role.Checkbox) { value ->
                    if (!value && pc.syncScope.size <= 1) task.message = "至少保留一项同步内容"
                    else model.updateSettings {
                        val set = it.lanServer.syncScope
                        val next = if (value) set + id else set - id
                        it.copy(lanServer = it.lanServer.copy(syncScope = next.ifEmpty { set }))
                    }
                }, verticalAlignment = Alignment.CenterVertically) {
                Text(label, Modifier.weight(1f))
                Checkbox(checked, onCheckedChange = null)
            }
        }
    }
    if (peer.hint.isNotBlank() && task.message != peer.hint) Text(peer.hint, style = MaterialTheme.typography.bodySmall)
    if (peer.requested) Text("电脑请求同步，请先查看变更")
    if (status.first > 0) {
        val formatted = java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.SHORT, java.text.DateFormat.SHORT)
            .format(java.util.Date(status.first))
        Text("上次同步  $formatted", style = MaterialTheme.typography.bodySmall)
    }
    GlassButton(onClick = { task.run { plan = model.previewCollection() } },
        modifier = Modifier.fillMaxWidth(), enabled = canUse) {
        Text(if (pending) "继续上次同步" else "预览曲库变更")
    }
    if (plan == null) task.Status()
    SwitchRow("自动同步曲库", pc.autoCollection) { value ->
        if (canUse) model.updateSettings { it.copy(lanServer = it.lanServer.copy(autoCollection = value)) }
    }
    Text("首次同步、移除记录和处理冲突都需要确认。音乐文件会保留。", style = MaterialTheme.typography.bodySmall)
    if (pending) GlassTextButton({ reset = true }, enabled = canUse) { Text("重新核对两端记录") }
    else if (status.second) GlassTextButton({ task.run { plan = model.previewCollection(restore = true) } },
        enabled = canUse) { Text("预览恢复") }
    if (reset) AlertDialog(onDismissRequest = { reset = false }, title = { Text("重新核对两端记录？") },
        text = { Text("结束未完成的同步，保留两端已有的修改。下次同步前请重新选择要保留的内容") },
        confirmButton = { TextButton(onClick = {
            reset = false
            task.run { model.restartCollection(); plan = model.previewCollection() }
        }) { Text("重新核对") } },
        dismissButton = { TextButton(onClick = { reset = false }) { Text("取消") } })
    plan?.let { p ->
        key(p.ticket) { CollectionDialog(model, p, task) { plan = null } }
    }
}

private fun describe(key: String, value: JsonElement): String {
    if (value.absent()) return "无记录"
    return when (key[0]) {
        'f' -> listOf("title", "artist").map(value.jsonObject::syncText).filter(String::isNotBlank).joinToString(" · ")
        'p' -> value.jsonObject.syncText("name") + " · " + value.jsonObject.getValue("tracks").jsonArray.size + " 首"
        'b' -> if (value.jsonObject["disabled"] == JsonPrimitive(true)) "已清除配词"
            else value.jsonObject.syncText("title").ifBlank { value.jsonObject.syncText("key") }
        'o' -> value.jsonPrimitive.content + " 秒"
        else -> "已记录"
    }
}

private fun SyncRow.label(option: String): String {
    if (option == "copy") return "另存副本"
    if (option == "skip") return "暂时跳过"
    val dest = if (option == "pc") "手机" else "电脑"
    val from = if (option == "pc") pc else phone
    return when {
        from.absent() -> when (key[0]) {
            'f' -> "取消${dest}上的红心"
            'p' -> "删除${dest}上的歌单"
            'b' -> "清除${dest}上的配词"
            'o' -> "重置${dest}上的偏移"
            'r' -> "移除${dest}上的已播记录"
            else -> "允许${dest}再次推荐"
        }
        kind == "add" -> "同步到$dest"
        kind == "remove" && key[0] == 'p' -> "更新${dest}歌单并移除歌曲"
        kind == "remove" && key[0] == 'b' -> "清除${dest}配词"
        option == "pc" -> "采用电脑版"
        else -> "采用手机版"
    }
}

private fun CollectionPlan.trackNames(): Map<String, String> = buildMap {
    fun add(key: String, item: JsonElement) {
        if (item.absent()) return
        when (key[0]) {
            'f' -> put(key.drop(2), describe("f", item))
            'p' -> for (song in item.jsonObject.getValue("tracks").jsonArray)
                put(song.jsonObject.syncText("id"), describe("f", song))
        }
    }
    for ((key, item) in current.values) if (CollectionDelta.scope(key) in scope) add(key, item)
    for (row in rows) { add(row.key, row.pc); add(row.key, row.phone) }
}

private fun SyncRow.title(tracks: Map<String, String>): String {
    if (key[0] in "fp") return describe(key, if (pc.absent()) phone else pc)
    val id = key.drop(2)
    val source = when (id.substringBefore(':')) {
        "ne" -> "网易云"
        "bil" -> "哔哩哔哩"
        "qq" -> "QQ 音乐"
        "kg" -> "酷狗"
        else -> "离线曲目"
    }
    return tracks[id] ?: "$source · " + id.substringAfter(':').takeLast(10)
}

internal fun SyncRow.reviewPriority() = when {
    kind == "conflict" -> 0
    kind == "remove" -> 1
    pick == "skip" -> 2
    else -> 3
}

internal fun List<SyncRow>.needsReviewSearch() = size > 40 || any { row ->
    row.key.startsWith("p|") && listOf(row.pc, row.phone).any {
        !it.absent() && it.jsonObject.getValue("tracks").jsonArray.size > 40
    }
}

internal fun SyncRow.matchesReview(query: String, tracks: Map<String, String>): Boolean {
    fun String?.match() = this?.contains(query, ignoreCase = true) == true
    if (kinds[kind].match() || names[key[0]].match() || key.drop(2).match() || title(tracks).match()) return true
    fun side(value: JsonElement): Boolean {
        if (value.absent()) return false
        if (describe(key, value).match()) return true
        return key[0] == 'p' && value.jsonObject.getValue("tracks").jsonArray.any { describe("f", it).match() }
    }
    return side(pc) || side(phone)
}

@Composable
private fun CompareRecord(row: SyncRow, restore: Boolean, pick: String, query: String, choose: (String) -> Unit) {
    val sides = if (restore) listOf("当前" to row.phone, "恢复后" to row.pc)
        else listOf("电脑" to row.pc, "手机" to row.phone)
    for ((label, value) in sides) {
        Text("$label · ${describe(row.key, value)}")
        if (row.key[0] == 'p' && !value.absent()) {
            val tracks = value.jsonObject.getValue("tracks").jsonArray
            if (tracks.isNotEmpty()) key(query, label) {
                val first = remember(tracks, query) {
                    if (query.isBlank()) -1 else tracks.indexOfFirst { describe("f", it).contains(query, ignoreCase = true) }
                }
                val state = key(first) { rememberLazyListState(initialFirstVisibleItemIndex = first.coerceAtLeast(0)) }
                LazyColumn(Modifier.heightIn(max = 140.dp).fillMaxWidth(), state = state) {
                    items(tracks.size) { n ->
                        Text("${n + 1}. " + describe("f", tracks[n]), style = MaterialTheme.typography.bodySmall,
                            fontWeight = if (n == first) androidx.compose.ui.text.font.FontWeight.Bold else null)
                    }
                }
            }
        }
    }
    if (!restore) {
        GlassChoiceRow("处理方式", pick, row.options.map { it to row.label(it) },
            if (row.options.any { row.label(it).length > 7 }) 1 else 2, choose)
        if (row.copyKey.isNotEmpty()) Text("另存副本会保留电脑歌单，并将手机歌单另存一份。", style = MaterialTheme.typography.bodySmall)
    }
    Spacer(Modifier.height(8.dp))
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CollectionDialog(model: MainViewModel, plan: CollectionPlan, task: LibraryTask, close: () -> Unit) {
    var choices by remember { mutableStateOf(emptyMap<String, String>()) }
    var expanded by remember { mutableStateOf("") }
    var showSkipped by remember { mutableStateOf(false) }
    val rows = remember(plan) { plan.rows.sortedBy { it.reviewPriority() } }
    val labels = remember(plan) { plan.trackNames() }
    val listState = rememberLazyListState()
    var query by remember { mutableStateOf("") }
    val text = query.trim()
    var matches by remember(plan) { mutableStateOf<List<SyncRow>?>(null) }
    LaunchedEffect(text) {
        matches = null
        if (text.isNotEmpty()) {
            delay(120)
            matches = withContext(Dispatchers.Default) { rows.filter { it.matchesReview(text, labels) } }
        }
        listState.scrollToItem(0)
    }
    val visible = if (text.isEmpty()) rows else matches.orEmpty()
    val counts = remember(plan) { rows.groupingBy { it.kind }.eachCount().map { "${kinds[it.key]} ${it.value}" }.joinToString("　") }
    val selected = remember(choices, rows) { rows.count { (choices[it.key] ?: it.pick) != "skip" } }
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true,
        confirmValueChange = { it != SheetValue.Hidden || !task.busy })
    GlassModalSheet(onDismissRequest = { if (!task.busy) close() }, sheetState = sheet) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(.84f).padding(horizontal = 20.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(if (plan.restore) "恢复手机记录" else "曲库变更", Modifier.weight(1f),
                    style = MaterialTheme.typography.titleLarge)
                GlassTextButton(onClick = close, enabled = !task.busy) { Text("关闭") }
            }
            task.Status()
            if (remember(rows) { rows.needsReviewSearch() }) GlassTextField(
                query, { query = it }, { Text("搜索变更、歌曲或歌单") },
                modifier = Modifier.fillMaxWidth(), enabled = !task.busy,
                trailingIcon = if (query.isNotEmpty()) {
                    { IconButton({ query = "" }) { Icon(NckikIcons.Close, "清除搜索") } }
                } else null,
            )
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = listState, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (text.isNotEmpty()) item {
                    Text(when {
                        matches == null -> "正在搜索…"
                        visible.isEmpty() -> "没有匹配的变更"
                        else -> "找到 ${visible.size} 项变更"
                    }, style = MaterialTheme.typography.titleSmall)
                } else item {
                    if (counts.isNotBlank()) Text(counts, style = MaterialTheme.typography.titleSmall)
                    if (plan.skipped.isNotEmpty()) {
                        GlassTextButton({ showSkipped = !showSkipped }) {
                            Text(if (showSkipped) "收起已跳过的项目" else "已跳过 ${plan.excluded} 项 · 查看原因")
                        }
                        if (showSkipped) Text("部分曲目只在一台设备上可用。含这些曲目的歌单会完整保留。",
                            style = MaterialTheme.typography.bodySmall)
                    } else if (plan.excluded > 0) Text(if (plan.restore) "已跳过后来修改或无法匹配的 ${plan.excluded} 项"
                        else "已跳过 ${plan.excluded} 项无法匹配的记录", style = MaterialTheme.typography.bodySmall)
                    when {
                        plan.restore -> Text("只恢复手机上的记录，音乐文件不变")
                        rows.isEmpty() -> Text("没有待处理的变更")
                        plan.first -> Text("首次同步请核对变更。手动跳过的项目不会自动同步。")
                    }
                    if (!plan.restore && rows.isNotEmpty()) GlassTextButton(onClick = {
                        task.run {
                            val result = model.collectionChoices(plan)
                            if (result == null) task.message = "请先在电脑上发送选择"
                            else { choices = result; task.message = "已读取电脑上的选择，请核对后同步" }
                        }
                    }, enabled = !task.busy) { Text("读取电脑上的选择") }
                }
                if (showSkipped && text.isEmpty()) items(plan.skipped) { (type, label) ->
                    Text("${names[type]} · $label", style = MaterialTheme.typography.bodySmall)
                }
                items(visible, key = { it.key }) { row ->
                    val pick = choices[row.key] ?: row.pick
                    HorizontalDivider()
                    Column(Modifier.fillMaxWidth().clickable(enabled = !task.busy,
                        onClickLabel = if (expanded == row.key) "收起详情" else "比较两端记录") {
                        expanded = if (expanded == row.key) "" else row.key
                    }.padding(vertical = 10.dp)) {
                        Text("${kinds[row.kind]} · ${names[row.key[0]]} · ${row.title(labels)}", maxLines = 2,
                            overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
                        if (!plan.restore) Text(row.label(pick), style = MaterialTheme.typography.bodySmall)
                    }
                    if (expanded == row.key) CompareRecord(row, plan.restore, pick, text) {
                        if (!task.busy) choices = choices + (row.key to it)
                    }
                }
            }
            // 搜索只改变可见范围。清除筛选再确认，避免把未显示的变更当作未选中。
            if (text.isNotEmpty()) GlassButton({ query = "" }, Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                Text("返回全部变更")
            } else if (selected > 0 || choices.isNotEmpty() || plan.first || plan.common.isNotEmpty()) GlassButton(enabled = !task.busy,
                modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp), onClick = {
                    task.run {
                        try {
                            model.applyCollection(plan, choices)
                            task.message = when {
                                plan.restore -> "已恢复手机记录"
                                selected == 0 && rows.isNotEmpty() -> "已跳过 ${rows.size} 项，可稍后重新预览"
                                selected < rows.size -> "已同步 $selected 项，跳过 ${rows.size - selected} 项"
                                else -> "曲库已同步"
                            }
                        } finally { close() }
                    }
                }) {
                Text(when {
                    plan.restore -> "恢复 $selected 项"
                    selected > 0 -> "同步 $selected 项"
                    choices.isNotEmpty() -> "保存选择"
                    plan.first -> "确认同步范围"
                    else -> "确认同步结果"
                })
            }
        }
    }
}
