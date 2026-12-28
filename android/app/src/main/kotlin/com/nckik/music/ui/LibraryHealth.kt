package com.nckik.music.ui

import android.app.Application
import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.dp
import com.nckik.music.data.*
import com.nckik.music.sources.*
import com.nckik.music.storage.RemoteArtworkLoader
import com.nckik.music.ui.components.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private val healthSpaces = Regex("\\s+")
private fun healthTag(value: String) = value.trim().lowercase().replace(healthSpaces, " ")
    .takeUnless { it == "<unknown>" || it == "未知艺人" }.orEmpty()

internal fun healthScore(t: LocalTrack, c: OnlineTrack): Int {
    fun same(a: String, b: String) = healthTag(a).let { it.isNotEmpty() && it == healthTag(b) }
    return (if (same(t.title, c.title)) 45 else 0) +
        (if (same(t.artist, c.artist)) 30 else 0) +
        (if (same(t.album, c.album)) 10 else 0) +
        (if (t.durationSec > 0 && c.durationSec > 0 && kotlin.math.abs(t.durationSec - c.durationSec) <= 3) 15 else 0)
}

internal data class Inspection(val track: LocalTrack, val flags: Set<String>, val info: String) {
    val eligible get() = "缺封面" in flags || "缺歌词" in flags
    fun acceptsLyrics(lyrics: ResolvedLyrics) = "缺歌词" in flags || lyrics.tr.isNotBlank()
    fun needsLyrics(manual: Boolean) = "缺歌词" in flags || (manual && "缺译文" in flags)
}

internal data class Repair(val candidate: LyricSearchCandidate, val cover: Bitmap?, val lyrics: ResolvedLyrics?)

// 按批公布进度，取消时也保留最后一批已经完成的检查。
internal suspend fun collectInspections(
    tracks: List<LocalTrack>,
    publish: (List<Inspection>) -> Unit,
    inspect: suspend (Int, LocalTrack) -> Inspection,
) {
    val result = mutableListOf<Inspection>()
    publish(emptyList())
    try {
        tracks.forEachIndexed { index, track ->
            val row = inspect(index, track)
            if (row.flags.isNotEmpty()) result.add(row)
            if ((index + 1) % 20 == 0) publish(result.toList())
        }
    } finally {
        publish(result.toList())
    }
}

internal class LibraryHealth(
    private val app: Application, private val registry: SourceRegistry, private val memory: LyricMatchStore,
    private val lock: Mutex, private val scope: CoroutineScope,
) {
    val rows = MutableStateFlow<List<Inspection>>(emptyList())
    val status = MutableStateFlow("")
    val running = MutableStateFlow(false)
    val paused = MutableStateFlow(false)
    var preferred by mutableStateOf("netease")
    private var task: Job? = null
    private suspend fun checkpoint() {
        currentCoroutineContext().ensureActive()
        while (paused.value) delay(100)
    }
    fun cancel() { task?.cancel() }
    private fun start(action: suspend () -> Unit) {
        if (running.value) return
        running.value = true
        paused.value = false
        task = scope.launch {
            try { action() }
            catch (e: CancellationException) { status.value = "已取消"; throw e }
            catch (_: Exception) { status.value = "操作失败，请重试" }
            finally { paused.value = false; running.value = false }
        }
    }

    fun scan(tracks: List<LocalTrack>) = start {
        val groups = withContext(Dispatchers.Default) {
            tracks.filterNot { it.isOnline }.groupBy { it.radioIdentity() }
        }
        val local = groups.values.flatten()
        collectInspections(local, { rows.value = it }) { index, t ->
            checkpoint()
            status.value = "正在检查 " + (index+1) + " / " + local.size
            withContext(Dispatchers.IO) {
                try {
                    app.contentResolver.openFileDescriptor(Uri.parse(t.uri), "r")?.close() ?: error("无法读取")
                    val flags = mutableSetOf<String>()
                    if (LocalLibraryScanner.loadCoverBitmap(app, t, 64) == null) flags.add("缺封面")
                    val saved = memory.load(t.id)
                    val lyrics = saved?.lyrics?.toLyricLines()?.takeIf { it.isNotEmpty() } ?: LocalLibraryScanner.loadTrackLyrics(app, t)
                    if (lyrics.isEmpty()) flags.add("缺歌词") else if (lyrics.none { !it.tr.isNullOrBlank() }) flags.add("缺译文")
                    if (listOf(t.title,t.artist,t.album).any { healthTag(it).isBlank() }) flags.add("标签不全")
                    if ((groups[t.radioIdentity()]?.size ?: 0) > 1) flags.add("疑似重复")
                    val kbps = if (t.durationSec > 0 && t.cueTrackIndex == null) (t.fileSize * .008 / t.durationSec).toInt() else 0
                    if (kbps in 1..191 && t.codec.lowercase() !in listOf("flac","alac","pcm")) flags.add("低码率")
                    val info = listOf(t.codec.ifBlank { t.mimeType }, t.qualityLabel(), if (kbps>0) "约 $kbps kbps" else "",
                        if (t.fileSize>0) "%.1f MB".format(t.fileSize/1048576.0) else "", t.fileName).filter { it.isNotBlank() }.joinToString(" · ")
                    Inspection(t, flags, info)
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { Inspection(t,setOf("无法读取"),t.fileName) }
            }
        }
        status.value = "已检查 " + local.size + " 首"
    }

    suspend fun search(t: LocalTrack): List<LyricSearchCandidate> {
        val result = registry.searchLyricCandidates(t.title + " " + t.artist, t.durationSec)
        if (!result.ok) error("查询失败")
        return result.data.orEmpty().sortedWith(compareByDescending<LyricSearchCandidate> { healthScore(t,it.track) }
            .thenByDescending { it.track.sourceId == preferred })
    }
    suspend fun fetch(row: Inspection, candidate: LyricSearchCandidate, manual: Boolean): Repair = withContext(Dispatchers.IO) {
        val track = candidate.track
        val cover = if ("缺封面" in row.flags) track.coverUrl?.let { RemoteArtworkLoader.load(it, 640) } else null
        checkpoint()
        val lyrics = if (row.needsLyrics(manual))
            registry.fetchCandidateLyrics(track).data?.takeIf { row.acceptsLyrics(it) && it.toLyricLines().isNotEmpty() } else null
        Repair(candidate,cover,lyrics)
    }
    suspend fun apply(row: Inspection, repair: Repair, manual: Boolean) {
        val flags = row.flags.toMutableSet()
        withContext(Dispatchers.IO) {
            checkpoint()
            repair.cover?.let { image ->
                val file = LocalLibraryScanner.healthCover(app,row.track)
                val temp = java.io.File.createTempFile("art", ".jpg",file.parentFile)
                try {
                    temp.outputStream().use { check(image.compress(Bitmap.CompressFormat.JPEG,92,it)) }
                    check(temp.renameTo(file))
                    flags.remove("缺封面")
                } finally { temp.delete() }
            }
            repair.lyrics?.takeIf { "缺歌词" in flags || (manual && it.tr.isNotBlank()) }?.let { lyrics ->
                lock.withLock {
                    val old = memory.load(row.track.id)
                    if (manual || old == null) {
                        memory.saveMatch(row.track.id,lyrics,repair.candidate)
                        flags.remove("缺歌词")
                        if (lyrics.tr.isNotBlank()) flags.remove("缺译文") else flags.add("缺译文")
                    }
                }
            }
        }
        check(flags != row.flags)
        flags.remove("匹配失败")
        rows.value = rows.value.map { if (it == row) row.copy(flags = flags) else it }
    }
    fun batch(selection: List<Inspection>) = start {
        val work = selection.filter { it.eligible }
        var done = 0
        work.forEachIndexed { i,row ->
            checkpoint()
            status.value = "正在匹配 " + (i+1) + " / " + work.size
            try {
                val best = search(row.track).firstOrNull() ?: return@forEachIndexed
                if (healthScore(row.track,best.track) < 90) return@forEachIndexed
                checkpoint()
                apply(row, fetch(row, best, manual = false), false)
                done++
            } catch(e: CancellationException) { throw e }
            catch (_: Exception) { rows.value = rows.value.map { if (it == row) row.copy(flags = row.flags + "匹配失败") else it } }
        }
        status.value = "已更新 $done 首，其余可手动匹配"
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HealthSheet(tracks: List<LocalTrack>, model: LibraryHealth, close: () -> Unit) {
    val rows by model.rows.collectAsState()
    val status by model.status.collectAsState()
    val busy by model.running.collectAsState()
    val paused by model.paused.collectAsState()
    var filter by remember { mutableStateOf("全部") }
    var target by remember { mutableStateOf<Inspection?>(null) }
    val selection = remember(rows, filter) { rows.filter { filter == "全部" || filter in it.flags } }
    GlassModalSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true)) {
        GlassSheetHeader("曲库体检", onDismiss = close)
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).navigationBarsPadding()) {
            val row = target
            if (row != null) {
                var choices by remember(row) { mutableStateOf(emptyList<LyricSearchCandidate>()) }
                var selected by remember(row) { mutableStateOf<LyricSearchCandidate?>(null) }
                var attempt by remember(row) { mutableIntStateOf(0) }
                var saving by remember(row) { mutableStateOf(false) }
                var preview by remember(row) { mutableStateOf<Repair?>(null) }
                var message by remember(row) { mutableStateOf("正在查找匹配项…") }
                val scope = rememberCoroutineScope()
                LaunchedEffect(row) {
                    try {
                        choices = model.search(row.track)
                        message = if (choices.isEmpty()) "没有找到匹配项" else "选择版本预览"
                    } catch (e: CancellationException) { throw e }
                    catch (_: Exception) { message = "查询失败，请检查网络后重试" }
                }
                LaunchedEffect(row, selected, attempt) {
                    val candidate = selected ?: return@LaunchedEffect
                    preview = null
                    message = "正在加载…"
                    try {
                        val result = model.fetch(row, candidate, manual = true)
                        if (result.cover == null && result.lyrics == null) message = "没有可用的封面或歌词"
                        else {
                            preview = result
                            message = ""
                        }
                    }
                    catch (e: CancellationException) { throw e }
                    catch (_: Exception) { message = "加载失败，请换个版本" }
                }
                GlassTextButton({ target = null }, enabled = !saving) { Text("返回体检结果") }
                Text(listOf(row.track.title, message).filter { it.isNotBlank() }.joinToString(" · "))
                LazyColumn {
                    item {
                        preview?.let { data ->
                            data.cover?.let { Image(it.asImageBitmap(),"封面预览",Modifier.size(80.dp)) }
                            data.lyrics?.let { Text(it.lrc.take(100),maxLines=4) }
                            GlassTextButton({
                                if (!saving) {
                                    saving = true
                                    scope.launch {
                                        try { model.apply(row,data,true); target = null; model.status.value = "已保存，下次播放时生效" }
                                        catch (e: CancellationException) { throw e }
                                        catch (_: Exception) { message = "未能补齐，请换个版本重试" }
                                        finally { saving = false }
                                    }
                                }
                            }, enabled = !saving) { Text("应用到曲库") }
                        }
                    }
                    items(choices) { c ->
                        GlassTextButton({ preview = null; selected = c; attempt++ }, enabled = !saving) { Text(listOf(c.track.title,c.track.artist,c.track.album,c.sourceLabel).joinToString(" · ")) }
                    }
                }
            } else {
                Text("扫描仅在本机进行。匹配时会向网易云和 QQ 音乐查询歌曲信息。批量补齐只保存匹配度高的封面和歌词，原文件不变。",style=MaterialTheme.typography.bodySmall)
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    if (busy) {
                        GlassTextButton({ model.paused.value = !paused }) { Text(if (paused) "继续" else "暂停") }
                        GlassTextButton({ model.cancel() }) { Text("取消") }
                    } else {
                        GlassTextButton({ model.scan(tracks) }) { Text("扫描曲库") }
                        GlassTextButton({ model.preferred = if (model.preferred == "netease") "qq" else "netease" }) {
                            Text(if (model.preferred == "netease") "优先网易云" else "优先 QQ 音乐")
                        }
                        GlassTextButton({ model.batch(selection) },enabled = selection.any { it.eligible }) { Text("批量补齐") }
                    }
                }
                if (status.isNotBlank()) Text(status)
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    listOf("全部","缺封面","缺歌词","缺译文","标签不全","疑似重复","无法读取","低码率","匹配失败").forEach { label ->
                        GlassTextButton({ filter = label }) { Text(if (filter == label) "$label · " + selection.size else label) }
                    }
                }
                LazyColumn {
                    items(selection) { item ->
                        Column(Modifier.fillMaxWidth().padding(vertical=8.dp)) {
                            Text(item.track.title + " · " + item.track.artist)
                            Text(item.flags.joinToString(" / ").ifEmpty { "已补齐" },style=MaterialTheme.typography.bodyMedium)
                            Text(item.info,style=MaterialTheme.typography.bodySmall)
                            if (!busy && (item.eligible || "缺译文" in item.flags)) GlassTextButton({ target = item }) { Text("匹配") }
                        }
                    }
                }
            }
        }
    }
}
