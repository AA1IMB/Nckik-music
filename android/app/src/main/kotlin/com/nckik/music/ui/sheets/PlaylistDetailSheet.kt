package com.nckik.music.ui.sheets

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nckik.music.data.LocalTrack
import com.nckik.music.sources.RecommendationKind
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.PlaylistDetailState
import com.nckik.music.ui.components.GlassDropdownMenu
import com.nckik.music.ui.components.GlassDropdownMenuItem
import com.nckik.music.ui.components.GlassModalSheet
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.components.SheetLazyColumn
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons
import com.nckik.music.ui.theme.NckikSpacing
import kotlinx.coroutines.launch

@Composable
@OptIn(ExperimentalMaterial3Api::class)
internal fun PlaylistDetailSheet(
    detail: PlaylistDetailState,
    viewModel: MainViewModel,
    currentId: String?,
    onLogin: (MusicSourceId) -> Unit,
) {
    com.nckik.music.ui.theme.GlassRegion("library") {
        val tokens = LocalNckikTheme.current
        val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        val tabletPage = com.nckik.music.ui.components.useTabletPage()
        val scope = rememberCoroutineScope()
        var closing by remember { mutableStateOf(false) }
        var addingTrack by remember(detail.card) { mutableStateOf<LocalTrack?>(null) }
        val playable = remember(detail.tracks) { viewModel.playablePlaylist(detail.tracks) }
        fun finish(action: () -> Unit) {
            if (closing) return
            closing = true
            action()
            if (tabletPage) viewModel.dismissPlaylistDetail() else scope.launch {
                try {
                    sheet.hide()
                } finally {
                    if (!sheet.isVisible) viewModel.dismissPlaylistDetail()
                    else closing = false
                }
            }
        }
        GlassModalSheet(
            handleDragOnly = true,
            onDismissRequest = viewModel::dismissPlaylistDetail,
            sheetState = sheet,
        ) {
            Column(
                Modifier.fillMaxWidth().fillMaxHeight(.87f).padding(horizontal = NckikSpacing.page),
                verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
            ) {
                val subtitle = if (detail.loading || detail.error != null) detail.card.subtitle
                    else listOf(detail.card.subtitle, "${detail.tracks.size} 首曲目").filter(String::isNotBlank).distinct().joinToString(" · ")
                PlaylistHeader(
                    detail.card.title, subtitle, detail.card.coverUrl,
                    remember(detail.tracks) { listOfNotNull(detail.tracks.firstOrNull()) },
                    onBack = viewModel::dismissPlaylistDetail,
                ) {
                    if (detail.card.kind == RecommendationKind.PrivateFm && detail.error == null) {
                        GlassTextButton(
                            enabled = !detail.loading && !closing,
                            onClick = { viewModel.openRecommendation(detail.card, refresh = true) },
                        ) { Text("换一批") }
                    }
                }
                PlayAllButton(playable.size, enabled = !closing) { finish { viewModel.playAll(playable) } }
                when {
                    detail.loading -> Text("正在加载曲目…", color = tokens.ctl)
                    detail.error != null -> {
                        Text(detail.error, color = tokens.ctl)
                        val loginSource = detail.loginSource
                        if (loginSource != null) GlassTextButton(onClick = {
                            viewModel.dismissPlaylistDetail()
                            onLogin(loginSource)
                        }) { Text("登录") }
                        else GlassTextButton(onClick = { viewModel.openRecommendation(detail.card, refresh = true) }) { Text("重试") }
                    }
                    detail.tracks.isEmpty() -> Text("暂无曲目", color = tokens.ctl)
                    else -> {
                        val indices = remember(playable) { playable.mapIndexed { index, track -> track.id to index }.toMap() }
                        SheetLazyColumn(Modifier.fillMaxWidth().weight(1f)) {
                            items(detail.tracks) { track ->
                                val index = indices[track.id]
                                LibraryTrackRow(track, enabled = index != null && !closing, showCover = true,
                                    current = track.id == currentId, onScanGain = { viewModel.scanLoudness(listOf(track)) },
                                    onEdit = { viewModel.editTags(listOf(track)) }, onArtist = { viewModel.showArtist(track) }, onAddToPlaylist = { addingTrack = track }) {
                                    if (index != null) finish { viewModel.playTrackInQueue(playable, index) }
                                }
                            }
                        }
                    }
                }
            }
            addingTrack?.let { track ->
                AddToPlaylistDialog(track, viewModel, onLogin, onDismiss = { addingTrack = null })
            }
        }
    }
}

@Composable
internal fun LibraryTrackRow(
    track: LocalTrack,
    enabled: Boolean,
    showCover: Boolean = false,
    current: Boolean = false,
    onScanGain: (() -> Unit)? = null,
    onEdit: (() -> Unit)? = null,
    quality: String? = null,
    onArtist: (() -> Unit)? = null,
    onAddToPlaylist: (() -> Unit)? = null,
    onAlbum: (() -> Unit)? = null,
    onClick: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    Row(
        Modifier.fillMaxWidth().trackHighlight(current).clickable(enabled = enabled, onClickLabel = "播放", onClick = onClick)
            .heightIn(min = 64.dp).padding(horizontal = NckikSpacing.xs),
        horizontalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (showCover) TrackCover(track, current)
        Column(Modifier.weight(1f).padding(vertical = NckikSpacing.xs)) {
            Text(track.title.ifBlank { "未知曲目" }, style = MaterialTheme.typography.titleMedium,
                color = if (current) tokens.acInk else tokens.fg, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val subtitle = if (!enabled) "暂不可播放"
                else listOf(track.artist, track.album).filter(String::isNotBlank).joinToString(" · ")
            if (quality != null) Text(quality, color = tokens.acInk, style = MaterialTheme.typography.labelSmall)
            if (subtitle.isNotBlank()) {
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = tokens.ctl,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (enabled) Icon(NckikIcons.Play, contentDescription = null, tint = tokens.acInk)
        if (onAddToPlaylist != null) {
            var expanded by remember(track.id) { mutableStateOf(false) }
            Box {
                IconButton(onClick = { expanded = true }, modifier = Modifier.size(48.dp)) {
                    Icon(NckikIcons.More, "曲目操作", tint = tokens.ctl)
                }
                GlassDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                    if (onAlbum != null && track.album.isNotBlank()) GlassDropdownMenuItem("查看专辑") {
                        expanded = false
                        onAlbum()
                    }
                    if (onArtist != null && track.artist.isNotBlank()) GlassDropdownMenuItem("查看歌手") {
                        expanded = false
                        onArtist()
                    }
                    if (!track.isOnline && onScanGain != null) GlassDropdownMenuItem("扫描响度") {
                        expanded = false
                        onScanGain()
                    }
                    if (!track.isOnline && onEdit != null) GlassDropdownMenuItem("编辑标签与歌词") {
                        expanded = false
                        onEdit()
                    }
                    GlassDropdownMenuItem("添加到歌单") {
                        expanded = false
                        onAddToPlaylist()
                    }
                }
            }
        }
    }
}
