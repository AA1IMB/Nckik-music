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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons
import kotlinx.coroutines.launch

@Composable
@OptIn(ExperimentalMaterial3Api::class)
internal fun PlaylistDetailSheet(
    detail: PlaylistDetailState,
    viewModel: MainViewModel,
    currentId: String?,
    onLogin: (MusicSourceId) -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    var closing by remember { mutableStateOf(false) }
    var addingTrack by remember(detail.card) { mutableStateOf<LocalTrack?>(null) }
    val playable = remember(detail.tracks) { viewModel.playablePlaylist(detail.tracks) }
    fun finish(action: () -> Unit) {
        if (closing) return
        closing = true
        action()
        scope.launch {
            try {
                sheet.hide()
            } finally {
                if (!sheet.isVisible) viewModel.dismissPlaylistDetail()
                else closing = false
            }
        }
    }
    ModalBottomSheet(
        onDismissRequest = viewModel::dismissPlaylistDetail,
        sheetState = sheet,
        shape = RoundedCornerShape(topStart = tokens.radiusDp, topEnd = tokens.radiusDp),
        containerColor = tokens.panel,
        contentColor = tokens.fg,
    ) {
        Column(
            Modifier.fillMaxWidth().fillMaxHeight(.87f).padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val subtitle = if (detail.loading || detail.error != null) detail.card.subtitle
                else listOf(detail.card.subtitle, "${detail.tracks.size} 首曲目").filter(String::isNotBlank).distinct().joinToString(" · ")
            PlaylistHeader(
                detail.card.title, subtitle, detail.card.coverUrl,
                remember(detail.tracks) { listOfNotNull(detail.tracks.firstOrNull()) },
                onBack = viewModel::dismissPlaylistDetail,
            ) {
                if (detail.card.kind == RecommendationKind.PrivateFm && detail.error == null) {
                    TextButton(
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
                    if (loginSource != null) TextButton(onClick = {
                        viewModel.dismissPlaylistDetail()
                        onLogin(loginSource)
                    }) { Text("登录") }
                    else TextButton(onClick = { viewModel.openRecommendation(detail.card, refresh = true) }) { Text("重试") }
                }
                detail.tracks.isEmpty() -> Text("暂无曲目", color = tokens.ctl)
                else -> {
                    val indices = remember(playable) { playable.mapIndexed { index, track -> track.id to index }.toMap() }
                    LazyColumn(Modifier.fillMaxWidth().weight(1f)) {
                        items(detail.tracks) { track ->
                            val index = indices[track.id]
                            LibraryTrackRow(track, enabled = index != null && !closing, showCover = true,
                                current = track.id == currentId, onAddToPlaylist = { addingTrack = track }) {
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

@Composable
internal fun LibraryTrackRow(
    track: LocalTrack,
    enabled: Boolean,
    showCover: Boolean = false,
    current: Boolean = false,
    onAddToPlaylist: (() -> Unit)? = null,
    onClick: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled, onClickLabel = "播放", onClick = onClick)
            .heightIn(min = 58.dp).padding(horizontal = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (showCover) TrackCover(track, current)
        Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
            Text(track.title.ifBlank { "未知曲目" }, color = tokens.fg, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val subtitle = if (!enabled) "暂不可播放"
                else listOf(track.artist, track.album).filter(String::isNotBlank).joinToString(" · ")
            if (subtitle.isNotBlank()) {
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = tokens.ctl,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (enabled) Icon(NckikIcons.Play, contentDescription = null, tint = tokens.acInk)
        if (onAddToPlaylist != null) {
            var expanded by remember(track.id) { mutableStateOf(false) }
            Box {
                IconButton(onClick = { expanded = true }, modifier = Modifier.size(44.dp)) {
                    Icon(NckikIcons.More, "曲目操作", tint = tokens.ctl)
                }
                DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                    DropdownMenuItem(
                        text = { Text("添加到歌单") },
                        onClick = {
                            expanded = false
                            onAddToPlaylist()
                        },
                    )
                }
            }
        }
    }
}
