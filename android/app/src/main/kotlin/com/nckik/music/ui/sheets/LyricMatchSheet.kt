package com.nckik.music.ui.sheets

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nckik.music.sources.LyricSearchCandidate
import com.nckik.music.ui.LyricMatchSheetState
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.GlassButton
import com.nckik.music.ui.components.GlassCard
import com.nckik.music.ui.components.GlassDivider
import com.nckik.music.ui.components.GlassModalSheet
import com.nckik.music.ui.components.GlassOutlinedButton
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.components.GlassTextField
import com.nckik.music.ui.components.glassOption
import com.nckik.music.ui.components.glassSurface
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LyricMatchSheet(state: LyricMatchSheetState, viewModel: MainViewModel) {
    val tokens = LocalNckikTheme.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    GlassModalSheet(onDismissRequest = viewModel::dismissLyricMatch, sheetState = sheetState) {
        val focus = LocalFocusManager.current
        val list = rememberLazyListState()
        val selected = state.selectedCandidate
        val preview = selected != null && state.previewLyrics != null && state.previewLines.isNotEmpty()
        LaunchedEffect(preview, state.error, state.searching, state.applying) {
            if (preview || state.error != null || state.searching || state.applying) {
                list.scrollToItem(if (preview && list.firstVisibleItemIndex > 0) 1 else 0)
            }
        }
        Column(Modifier.fillMaxWidth().fillMaxHeight(.88f).padding(horizontal = 18.dp)) {
            Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).padding(horizontal = 8.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text("在线配词", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    Text("${state.track.title.ifBlank { "未知曲目" }} · ${state.track.artist.ifBlank { "未知艺人" }}",
                        style = MaterialTheme.typography.bodySmall, color = tokens.ctl,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                SheetIconButton(NckikIcons.Close, "关闭在线配词", viewModel::dismissLyricMatch)
            }
            GlassDivider()
            // 搜索区和预览随候选一起滚动，横屏或键盘弹出时仍能访问全部操作。
            LazyColumn(
                Modifier.fillMaxWidth().weight(1f), state = list,
                contentPadding = PaddingValues(vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                item(key = "search") { LyricSearchControls(state, viewModel) }
                if (preview) {
                    item(key = "preview") { LyricPreview(state, selected, viewModel::applyPreviewedLyrics) }
                }
                if (state.searching || state.applying || state.error != null || state.candidates.isEmpty()) {
                    item(key = "status") {
                        Row(Modifier.padding(8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            if (state.searching || state.applying) LyricProgress()
                            Text(when {
                                state.applying -> "正在自动匹配歌词…"
                                state.searching -> "正在搜索歌词…"
                                else -> state.error ?: "输入歌名或艺人后搜索"
                            }, color = tokens.ctl, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
                items(state.candidates, key = { it.track.id }) { candidate ->
                    LyricCandidateRow(
                        candidate, selected?.track?.id == candidate.track.id,
                        loading = state.loadingCandidateId == candidate.track.id, enabled = !state.applying,
                    ) {
                        focus.clearFocus()
                        viewModel.previewLyricCandidate(candidate)
                    }
                }
            }
        }
    }
}

@Composable
private fun LyricSearchControls(state: LyricMatchSheetState, viewModel: MainViewModel) {
    val focus = LocalFocusManager.current
    val search = {
        focus.clearFocus()
        viewModel.searchLyricMatch()
    }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        state.memoryLabel?.let { label ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                    color = LocalNckikTheme.current.ctl, maxLines = 2, overflow = TextOverflow.Ellipsis)
                GlassTextButton(onClick = viewModel::restoreDefaultLyrics, enabled = !state.applying) {
                    Text("恢复默认")
                }
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            GlassTextField(
                value = state.query, onValueChange = viewModel::updateLyricMatchQuery,
                label = { Text("歌名或艺人") }, modifier = Modifier.weight(1f), enabled = !state.applying,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { search() }),
            )
            GlassButton(onClick = search, enabled = !state.searching && !state.applying && state.query.isNotBlank()) {
                Text("搜索")
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically) {
            GlassOutlinedButton(onClick = {
                focus.clearFocus()
                viewModel.autoMatchLyricInSheet()
            }, enabled = !state.applying) { Text("自动匹配") }
            if (state.hasCurrentLyrics) {
                GlassTextButton(onClick = viewModel::clearTrackLyrics, enabled = !state.applying) { Text("清除歌词") }
            }
        }
    }
}

@Composable
private fun LyricPreview(state: LyricMatchSheetState, candidate: LyricSearchCandidate, onApply: () -> Unit) {
    val tokens = LocalNckikTheme.current
    GlassCard(fill = tokens.glassCardStrong) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(candidate.track.title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                LyricBadge(candidate.sourceLabel)
                if (!state.previewLyrics?.yrc.isNullOrBlank() || state.previewLines.any { !it.words.isNullOrEmpty() }) {
                    LyricBadge("逐字")
                }
                if (state.previewLines.any { !it.tr.isNullOrBlank() }) LyricBadge("双语")
            }
            GlassDivider()
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                state.previewLines.take(4).forEach { line ->
                    Text(line.text, style = MaterialTheme.typography.bodyMedium, maxLines = 1,
                        overflow = TextOverflow.Ellipsis)
                }
            }
            GlassButton(onClick = onApply, modifier = Modifier.fillMaxWidth()) { Text("应用此歌词") }
        }
    }
}

@Composable
private fun LyricCandidateRow(
    candidate: LyricSearchCandidate, selected: Boolean, loading: Boolean, enabled: Boolean, onClick: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val track = candidate.track
    val seconds = track.durationSec.toInt()
    val duration = if (seconds > 0) "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}" else "--:--"
    Row(
        Modifier.fillMaxWidth().glassOption(selected).clickable(enabled = enabled && !loading, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(track.title, style = MaterialTheme.typography.titleSmall, color = if (selected) tokens.acInk else tokens.fg,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("${track.artist.ifBlank { "未知艺人" }} · $duration", color = tokens.ctl,
                style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (loading) LyricProgress()
        LyricBadge(candidate.sourceLabel)
    }
}

@Composable
private fun LyricBadge(text: String) {
    val tokens = LocalNckikTheme.current
    Text(text, Modifier.glassSurface(RoundedCornerShape(tokens.badgeRadiusDp), tokens.glassCardStrong)
        .padding(horizontal = 7.dp, vertical = 3.dp),
        style = MaterialTheme.typography.labelSmall, color = tokens.acInk, maxLines = 1)
}

@Composable
private fun LyricProgress() {
    CircularProgressIndicator(Modifier.size(18.dp), color = LocalNckikTheme.current.acInk, strokeWidth = 2.dp)
}
