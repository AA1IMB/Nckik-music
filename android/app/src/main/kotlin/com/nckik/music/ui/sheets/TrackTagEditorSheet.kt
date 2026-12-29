package com.nckik.music.ui.sheets

import android.app.Activity
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import com.nckik.music.audio.AudioTags
import com.nckik.music.audio.TagStorage
import com.nckik.music.audio.WriteConsent
import com.nckik.music.core.LibraryIndex
import com.nckik.music.data.LocalLibraryScanner
import com.nckik.music.data.LyricLine
import com.nckik.music.ui.EditingTags
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.*
import com.nckik.music.ui.theme.LocalNckikTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToLong

internal fun exportLrc(lines: List<LyricLine>, start: Double, offset: Double, bilingual: Boolean): String {
    fun timed(translation: Boolean) = lines.joinToString("\n") {
        val millis = ((it.t - start) * 1000).roundToLong().coerceAtLeast(0)
        val text = if (translation) it.tr.orEmpty() else it.text
        "[$millis,0]$text"
    }
    return LibraryIndex.buildExportLrc(timed(false), timed(true), -offset, bilingual)
}

@Composable
internal fun TrackTagEditorSheet(edit: EditingTags, model: MainViewModel) = key(edit) {
    val tracks = edit.tracks
    val track = tracks.first()
    val cue = tracks.any { it.cueTrackIndex != null || it.cueSourceUri != null }
    val offline = tracks.any { it.isPcCopy }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val tokens = LocalNckikTheme.current
    val initial = remember {
        if (edit.album) listOf(
            "",
            tracks.map { it.artist }.distinct().singleOrNull().orEmpty(),
            tracks.map { it.album }.distinct().singleOrNull().orEmpty(),
            tracks.map { it.year }.distinct().singleOrNull().orEmpty(),
            "",
        ) else listOf(track.title, track.artist, track.album, track.year, track.trackNumber)
    }
    val fields = remember { initial.toMutableStateList() }
    var cover by remember { mutableStateOf<ByteArray?>(null) }
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    var pending by remember { mutableStateOf<AudioTags?>(null) }
    var progress by remember { mutableIntStateOf(0) }
    var lrc by remember { mutableStateOf("") }
    var translated by remember { mutableStateOf(true) }
    var bake by remember { mutableStateOf(false) }
    val offset = model.uiState.value.settings.lyricOffsets[track.id] ?: 0.0
    val close = { if (!busy) model.editingTags.value = null }

    fun runJob(block: suspend () -> Unit) {
        busy = true
        status = ""
        scope.launch {
            try {
                block()
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                status = "已完成 $progress 首 · " + (failure.message ?: "操作失败，请检查文件与权限")
            } finally {
                busy = false
            }
        }
    }

    val saveDocument = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri ->
        if (uri != null && lrc.isNotEmpty()) runJob {
            withContext(Dispatchers.IO) {
                checkNotNull(context.contentResolver.openOutputStream(uri, "wt")).use { it.write(lrc.toByteArray()) }
            }
            status = "已导出 .lrc"
        }
    }
    val chooseCover = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri != null) runJob { cover = withContext(Dispatchers.IO) { TagStorage.cover(context, uri) } }
    }
    var consent by remember { mutableStateOf<IntentSenderRequest?>(null) }
    suspend fun save(patch: AudioTags, retry: Boolean = false) {
        pending = patch
        val first = progress
        while (progress < tracks.size) {
            try {
                model.saveTags(tracks[progress], patch, if (bake && patch.lyrics != null) offset else 0.0)
                progress++
            } catch (request: WriteConsent) {
                if (retry && progress == first) error("授权后仍无法写入，请重新选择可写目录")
                consent = IntentSenderRequest.Builder(request.sender).build()
                return
            }
        }
        model.notify("已写入 $progress 首曲目")
        model.editingTags.value = null
    }
    val authorize = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) {
        val patch = pending
        if (it.resultCode == Activity.RESULT_OK && patch != null) runJob { save(patch, true) }
        else status = "已取消授权，已写入 $progress 首"
    }
    LaunchedEffect(consent) {
        consent?.let {
            consent = null
            authorize.launch(it)
        }
    }

    fun lyrics(embed: Boolean) = runJob {
        progress = 0
        val lines = model.exportLines(track)
        val text = exportLrc(lines, track.startSec ?: 0.0, if (bake) offset else 0.0, translated)
        require(text.isNotBlank()) { "暂无可导出的歌词，请先在线配词" }
        if (embed) {
            save(AudioTags(lyrics = text))
        } else if (!offline && withContext(Dispatchers.IO) { TagStorage.exportBeside(context, track, text) }) {
            status = "已导出到音频同目录"
        } else {
            lrc = text
            saveDocument.launch(if (offline) "${track.title}.lrc" else LocalLibraryScanner.sidecarName(track) ?: "歌词.lrc")
        }
    }

    UtilitySheet(if (edit.album) "批量编辑 · ${tracks.size} 首" else "标签与歌词", close) {
        if (offline) Text("离线副本只读。请在电脑上编辑标签后重新保存。", color = tokens.ctl)
        else if (cue) Text("CUE 虚拟分轨不能改写整轨音频。请从单曲导出独立 .lrc。", color = tokens.ctl)
        else GlassSection("音频标签", if (edit.album) "仅修改填写过的公共字段，逐首保存" else track.fileName) {
            listOf("标题", "歌手", "专辑", "年份", "曲目号").forEachIndexed { i, label ->
                if (!edit.album || i in 1..3) GlassTextField(
                    value = fields[i],
                    onValueChange = { input -> fields[i] = if (i == 3 || i == 4) input.filter(Char::isDigit).take(if (i == 3) 4 else 5) else input },
                    label = { Text(label) },
                    modifier = Modifier.fillMaxWidth(),
                    enabled = !busy,
                    placeholder = if (edit.album && initial[i].isEmpty()) ({ Text("留空保持原值") }) else null,
                    keyboardOptions = if (i == 3 || i == 4) KeyboardOptions(keyboardType = KeyboardType.Number) else KeyboardOptions.Default,
                )
            }
            Row {
                GlassTextButton({ chooseCover.launch(arrayOf("image/jpeg", "image/png")) }, enabled = !busy) {
                    Text(if (cover?.isNotEmpty() == true) "已选封面" else "选择封面")
                }
                GlassTextButton({ cover = byteArrayOf() }, enabled = !busy) {
                    Text(if (cover?.isEmpty() == true) "将清除封面" else "清除封面")
                }
                if (cover != null) GlassTextButton({ cover = null }, enabled = !busy) { Text("撤销") }
            }
            GlassTextButton({
                fun field(i: Int) = fields[i].takeIf { it != initial[i] && (!edit.album || it.isNotBlank()) }?.trim()
                val change = AudioTags(field(0), field(1), field(2), field(3), field(4),
                    coverBytes = cover, coverMime = if (cover != null) "image/jpeg" else null)
                progress = 0
                runJob { save(change) }
            }, enabled = !busy && (fields != initial || cover != null)) { Text("保存标签") }
        }
        if (!edit.album) GlassSection("歌词", "使用当前匹配或本地歌词，写入歌词会单独保存") {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("包含双语译文", Modifier.weight(1f), color = tokens.fg)
                GlassSwitch(translated, { translated = it })
            }
            if (offset != 0.0) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("将偏移 ${offset}s 写入时间轴", Modifier.weight(1f), color = tokens.fg)
                GlassSwitch(bake, { bake = it })
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(com.nckik.music.ui.theme.NckikSpacing.xs)) {
                GlassTextButton({ lyrics(false) }, enabled = !busy) { Text(if (offline) "导出 .lrc" else "导出同目录 .lrc") }
                if (!cue && !offline) GlassTextButton({ lyrics(true) }, enabled = !busy) { Text("写回音频内嵌歌词") }
            }
        }
        if (busy || status.isNotEmpty()) Text(if (busy) "处理中 · $progress / ${tracks.size}" else status, color = tokens.ctl)
    }
}
