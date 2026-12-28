package com.nckik.music.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.nckik.music.audio.PlaybackService

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PracticeSheet(close: () -> Unit) {
    val state by PlaybackService.practice.collectAsState()
    var message by remember(state.a, state.b) { mutableStateOf("") }
    GlassModalSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true)) {
        GlassSheetHeader("倍速与复读", onDismiss = close)
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp).navigationBarsPadding()) {
            Text("播放速度  " + state.rate + "×")
            Slider(state.rate, { PlaybackService.speed(kotlin.math.round(it * 20) / 20) }, valueRange = .5f..2f, steps = 29)
            listOf(.5f, .75f, 1f, 1.25f, 1.5f, 1.75f, 2f).chunked(4).forEach { group ->
                Row { group.forEach { rate ->
                    GlassTextButton({ PlaybackService.speed(rate) }, Modifier.weight(1f)) { Text("$rate×") }
                } }
            }
            Text("倍速保持音调，暂时停用 USB 独占。恢复原速后自动还原。", style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(16.dp))
            Text(state.a?.let { "A " + it / 1000.0 + " 秒" + (state.b?.let { b -> " 至 B " + b / 1000.0 + " 秒" } ?: " · 请设置终点") } ?: "长按歌词可复读这一句。")
            Row {
                GlassTextButton({ message = if (PlaybackService.markStart()) "" else "请在曲目结束前至少 0.4 秒设置起点。" }) { Text("设起点") }
                GlassTextButton({ message = if (PlaybackService.markEnd()) "" else "终点至少要比起点晚 0.4 秒。" }, enabled = state.a != null) { Text("设终点") }
                GlassTextButton({ PlaybackService.setLoop(); message = "" }, enabled = state.a != null) { Text("清除区间") }
            }
            if (message.isNotBlank()) Text(message)
        }
    }
}
