package com.nckik.music.ui.sheets

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.nckik.music.data.LocalTrack
import com.nckik.music.sources.SourceErrorCode
import com.nckik.music.sources.SourceResult
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.GlassDialog
import com.nckik.music.ui.components.GlassDivider
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.components.GlassTextField
import com.nckik.music.ui.rows
import com.nckik.music.ui.text
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikSpacing

@Composable
internal fun AddToPlaylistDialog(
    track: LocalTrack,
    viewModel: MainViewModel,
    onLogin: (MusicSourceId) -> Unit,
    onDismiss: () -> Unit,
) {
    val state by viewModel.uiState.collectAsState()
    val source = state.accounts.selectedSource()
    val hasAccountPlaylists = source in setOf(MusicSourceId.NETEASE, MusicSourceId.QQ, MusicSourceId.BILIBILI)
    val loginRevision = state.accounts.profiles[source.id]?.takeIf { it.loggedIn }?.updatedAtMs
    var retry by remember(source, loginRevision) { mutableIntStateOf(0) }
    var creating by rememberSaveable(track.id) { mutableStateOf(false) }
    var submitting by remember(track.id) { mutableStateOf(false) }
    var failure by remember(source, loginRevision, track.id) { mutableStateOf<SourceResult<String>?>(null) }
    val accountLists = rememberOnlinePlaylists(source, loginRevision,
        enabled = hasAccountPlaylists && loginRevision != null, revision = retry, registry = viewModel.sourceRegistry)
    val localLists = remember(state.userLists) { state.userLists.rows("playlists") }
    val queue = state.playback.queue
    val library = state.tracks
    val tracksById = remember(queue, library) { (queue + library).associateBy { it.id } }
    val tokens = LocalNckikTheme.current
    val enabled = !submitting

    if (creating) {
        NewLocalPlaylistDialog(onDismiss = { creating = false }) { name ->
            viewModel.createCustomPlaylist(name, track)
            onDismiss()
        }
        return
    }
    GlassDialog(
        onDismissRequest = { if (!submitting) onDismiss() },
        title = { Text(if (enabled) "添加到歌单" else "正在添加到歌单…") },
        text = {
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 400.dp)) {
                if (hasAccountPlaylists) {
                    item { Text("当前使用账号歌单", style = MaterialTheme.typography.titleSmall) }
                    when {
                        loginRevision == null -> item {
                            AccountPlaylistMessage("登录${source.label}后可添加到账号歌单", "登录", enabled) {
                                onLogin(source)
                            }
                        }
                        accountLists == null -> item {
                            Row(
                                Modifier.fillMaxWidth().padding(vertical = NckikSpacing.sm),
                                horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                                Text("正在加载${source.label}歌单…", color = tokens.ctl)
                            }
                        }
                        !accountLists.ok -> item {
                            val login = accountLists.code == SourceErrorCode.EXPIRED || accountLists.code == SourceErrorCode.UNAUTHENTICATED
                            AccountPlaylistMessage(accountLists.message.ifBlank { "账号歌单加载失败" },
                                if (login) "登录" else "重试", enabled) {
                                if (login) onLogin(source) else retry++
                            }
                        }
                        else -> {
                            val lists = accountLists.data.orEmpty()
                            if (lists.isEmpty()) item {
                                Text("暂无账号歌单", Modifier.padding(vertical = NckikSpacing.xs), color = tokens.ctl)
                            }
                            val error = failure
                            if (error?.code == SourceErrorCode.EXPIRED || error?.code == SourceErrorCode.UNAUTHENTICATED) {
                                item {
                                    AccountPlaylistMessage("登录已失效，请重新登录", "登录", enabled) { onLogin(source) }
                                }
                            }
                            items(lists) { playlist ->
                                PlaylistRow(playlist.name, playlist.trackCount, source.label, playlist.coverUrl, enabled = enabled) {
                                    if (!submitting) {
                                        submitting = true
                                        failure = null
                                        viewModel.addTrackToAccountPlaylist(source, playlist, track) { result ->
                                            submitting = false
                                            if (result.ok) onDismiss() else failure = result
                                        }
                                    }
                                }
                            }
                        }
                    }
                    item { GlassDivider(Modifier.padding(vertical = NckikSpacing.xs)) }
                }
                item { Text("本地自建歌单", style = MaterialTheme.typography.titleSmall) }
                if (localLists.isEmpty()) item {
                    Text("暂无本地歌单", Modifier.padding(vertical = NckikSpacing.xs), color = tokens.ctl)
                }
                items(localLists) { list ->
                    CustomPlaylistRow(list, tracksById, enabled = enabled) {
                        if (!submitting) {
                            viewModel.addTrackToCustomPlaylist(list.text("id"), track)
                            onDismiss()
                        }
                    }
                }
            }
        },
        confirmButton = {
            GlassTextButton(enabled = enabled, onClick = { if (!submitting) creating = true }) { Text("新建本地歌单") }
        },
        dismissButton = { GlassTextButton(enabled = enabled, onClick = { if (!submitting) onDismiss() }) { Text("取消") } },
    )
}

@Composable
private fun AccountPlaylistMessage(message: String, action: String, enabled: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(message, Modifier.weight(1f), color = LocalNckikTheme.current.ctl,
            style = MaterialTheme.typography.bodySmall)
        GlassTextButton(onClick = onClick, enabled = enabled) { Text(action) }
    }
}

@Composable
internal fun NewLocalPlaylistDialog(onDismiss: () -> Unit, onCreate: (String) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    GlassDialog(
        onDismissRequest = onDismiss,
        title = { Text("新建本地歌单") },
        text = {
            GlassTextField(
                value = name,
                onValueChange = { name = it.take(60) },
                singleLine = true,
                label = { Text("歌单名称") },
            )
        },
        confirmButton = {
            GlassTextButton(onClick = { onCreate(name) }, enabled = name.isNotBlank()) { Text("创建") }
        },
        dismissButton = { GlassTextButton(onClick = onDismiss) { Text("取消") } },
    )
}

@Composable
internal fun RenameLocalPlaylistDialog(
    initialName: String,
    onDismiss: () -> Unit,
    onRename: (String) -> Unit,
) {
    var name by rememberSaveable(initialName) { mutableStateOf(initialName.take(60)) }
    val trimmed = name.trim()
    GlassDialog(
        onDismissRequest = onDismiss,
        title = { Text("重命名歌单") },
        text = {
            GlassTextField(
                value = name,
                onValueChange = { name = it.take(60) },
                singleLine = true,
                label = { Text("歌单名称") },
            )
        },
        confirmButton = {
            GlassTextButton(
                onClick = { onRename(trimmed) },
                enabled = trimmed.isNotEmpty() && trimmed != initialName.trim(),
            ) { Text("保存") }
        },
        dismissButton = { GlassTextButton(onClick = onDismiss) { Text("取消") } },
    )
}
