package com.nckik.music.ui.sheets

import android.text.format.Formatter
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.nckik.music.core.OfflineAlbumDiff
import com.nckik.music.data.AlbumUnavailable
import com.nckik.music.data.OfflineAlbumCheckResult
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.GlassTextButton
import kotlinx.coroutines.*

@Composable
internal fun OfflineAlbumDiffSheet(vm: MainViewModel, key: String, close: () -> Unit) {
    var retry by remember { mutableIntStateOf(0) }
    var check by remember { mutableStateOf<OfflineAlbumCheckResult?>(null) }
    var selected by remember { mutableStateOf(emptySet<String>()) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf(false) }
    var summary by remember { mutableStateOf<String?>(null) }
    var progress by remember { mutableStateOf("") }
    var job by remember { mutableStateOf<Job?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(key, retry) {
        error = null
        try {
            val tracks = vm.uiState.value.tracks.filter { it.isPcCopy && it.albumId == key }
            val result = vm.checkOfflineAlbumDiff(tracks)
            selected = result.defaultSelectedIds
            check = result
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = if (e is AlbumUnavailable) e.message else "无法连接电脑，暂时无法核对"
        }
    }
    val result = check
    val diff = result?.diff
    val selection = remember(diff, selected) { diff?.let { OfflineAlbumDiff.summarizeSelection(it, selected) } }
    val count = selection?.selectedIds?.size ?: 0
    val context = LocalContext.current
    fun size(bytes: Long) = Formatter.formatShortFileSize(context, bytes)
    fun start(confirmed: Boolean) {
        if (result == null || job != null) return
        job = scope.launch {
            try {
                summary = vm.fillOfflineAlbum(result, selected, confirmed) { progress = it }
            } catch (e: CancellationException) {
                summary = "已取消，未完成的曲目保留原副本"
                throw e
            } finally {
                job = null
            }
        }
    }
    val preview = diff?.hasChanges == true && summary == null && job == null
    AlertDialog(onDismissRequest = { if (job == null) close() },
        title = { Text(when {
            error != null -> "暂时无法核对"
            summary != null -> "补齐结果"
            job != null -> "正在补齐"
            else -> "检查变化"
        }) },
        text = {
            when {
                error != null -> Text(error.orEmpty())
                summary != null -> Text(summary.orEmpty(), Modifier.verticalScroll(rememberScrollState()))
                job != null -> Column {
                    Text(progress)
                    LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 12.dp))
                }
                diff == null -> Column {
                    Text("正在核对电脑清单…")
                    LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 12.dp))
                }
                !diff.hasChanges -> Text("专辑与电脑一致，无需传输")
                else -> Column {
                    Text(result.albumTitle, maxLines = 1, style = MaterialTheme.typography.titleMedium)
                    Text("已选 $count 首 · 预计传输 ${size(selection!!.estimatedBytes)}")
                    LazyColumn {
                        for ((label, rows) in listOf("本机缺失" to diff.missing, "新增" to diff.added,
                            "已变化" to diff.changed, "仅手机保留" to diff.phoneOnly)) {
                            if (rows.isEmpty()) continue
                            item { Text(label, Modifier.padding(top = 12.dp), color = MaterialTheme.colorScheme.primary) }
                            items(rows, key = { it.pcTrackId }) { row ->
                                val pc = row.pc
                                if (pc == null) {
                                    Text(row.phone!!.title)
                                    Text("保留在手机上，不会删除", style = MaterialTheme.typography.bodySmall)
                                } else {
                                    val checked = pc.id in selected
                                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(checked) {
                                        selected = if (it) selected + pc.id else selected - pc.id
                                    }, verticalAlignment = Alignment.CenterVertically) {
                                        Checkbox(checked, onCheckedChange = null)
                                        Text(pc.title, Modifier.weight(1f).padding(horizontal = 8.dp), maxLines = 2)
                                        val old = row.phone?.takeIf { it.fileExists }?.let { size(it.fileSize) + " → " }.orEmpty()
                                        Text(old + size(pc.size), style = MaterialTheme.typography.bodySmall)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },
        dismissButton = {
            if (preview || error != null) GlassTextButton(onClick = close) { Text(if (preview) "取消" else "关闭") }
        },
        confirmButton = {
            when {
                job != null -> GlassTextButton(onClick = { job?.cancel() }) { Text("取消") }
                error != null -> GlassTextButton(onClick = { retry++ }) { Text("重试") }
                preview -> GlassTextButton(enabled = count > 0, onClick = {
                    if (selection?.needsOverwriteConfirm == true) confirm = true else start(false)
                }) { Text("开始补齐（$count 首）") }
                else -> GlassTextButton(onClick = close) { Text("关闭") }
            }
        })
    if (confirm) AlertDialog(onDismissRequest = { confirm = false },
        title = { Text("更新已有文件") },
        text = { Text("将更新 ${selection?.changedIds?.size} 首已有离线文件。校验成功后才切换引用，失败保留原副本。正在播放的文件将在切歌、停止或播放结束后替换。") },
        dismissButton = { GlassTextButton(onClick = { confirm = false }) { Text("取消") } },
        confirmButton = { GlassTextButton(onClick = { confirm = false; start(true) }) { Text("确认更新") } })
}
