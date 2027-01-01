package com.nckik.music.ui.sheets

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.runtime.withFrameNanos
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.UserLists
import com.nckik.music.data.toOnlinePlayableTrack
import com.nckik.music.data.toOnlineTrack
import com.nckik.music.data.toPlayableTrack
import com.nckik.music.sources.OnlinePlaylist
import com.nckik.music.sources.OnlineTrack
import com.nckik.music.sources.RecommendationCard
import com.nckik.music.sources.RecommendationKind
import com.nckik.music.sources.SourceErrorCode
import com.nckik.music.sources.SourceRegistry
import com.nckik.music.sources.SourceResult
import com.nckik.music.storage.AccountsDisplayState
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.GlassBadge
import com.nckik.music.ui.components.GlassButton
import com.nckik.music.ui.components.GlassDialog
import com.nckik.music.ui.components.GlassDropdownMenu
import com.nckik.music.ui.components.GlassDropdownMenuItem
import com.nckik.music.ui.components.GlassModalSheet
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.components.GlassTextField
import com.nckik.music.ui.components.RemoteCoverThumbnail
import com.nckik.music.ui.components.SheetLazyColumn
import com.nckik.music.ui.components.glassSurface
import com.nckik.music.ui.components.interactiveGlass
import com.nckik.music.ui.rows
import com.nckik.music.ui.text
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons
import com.nckik.music.ui.theme.NckikMotion
import com.nckik.music.ui.theme.NckikSpacing
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject

private data class TrackRow(
    val track: LocalTrack?,
    val reference: JsonObject? = null,
    val queueIndex: Int? = null,
    val listIndex: Int? = null,
) {
    val id get() = track?.id ?: reference?.text("id").orEmpty()
    val title get() = track?.title ?: reference?.text("title").orEmpty()
    val artist get() = track?.artist ?: reference?.text("artist").orEmpty()
    val album get() = track?.album ?: reference?.text("album").orEmpty()
    val coverUrl get() = track?.coverUrl?.takeIf(String::isNotBlank) ?: reference?.text("coverUrl")

    fun matches(query: String): Boolean =
        if (query.isNotBlank() && track != null && !track.isOnline)
            com.nckik.music.ui.localSearch(listOf(track), query).isNotEmpty()
        else title.contains(query, ignoreCase = true) || artist.contains(query, ignoreCase = true) ||
            album.contains(query, ignoreCase = true)

    fun fallbackTrack(): LocalTrack? = track ?: reference?.takeIf { title.isNotBlank() }?.let {
        val duration = it.text("duration").toDoubleOrNull()?.takeIf { value -> value.isFinite() && value >= 0 } ?: 0.0
        LocalTrack(id, "", title, artist, album, duration)
    }
}

private fun JsonObject.toTrackRow(tracksById: Map<String, LocalTrack>) =
    TrackRow(tracksById[text("id")] ?: toOnlinePlayableTrack(), this)

private data class TrackActions(
    val artist: (LocalTrack) -> Unit,
    val scanGain: (LocalTrack) -> Unit,
    val edit: (LocalTrack) -> Unit,
    val play: (List<LocalTrack>, Int) -> Unit,
    val favorite: (LocalTrack) -> Unit,
    val add: (LocalTrack) -> Unit,
    val fallback: (LocalTrack) -> Unit,
    val removeFavorite: ((JsonObject) -> Unit)? = null,
    val removeFromPlaylist: ((Int) -> Unit)? = null,
    val moveQueueItem: ((Int, Int, String) -> Unit)? = null,
    val removeFromQueue: ((Int, String) -> Unit)? = null,
)

@Composable
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
fun LibraryQueueSheet(
    queue: List<LocalTrack>,
    library: List<LocalTrack>,
    userLists: UserLists,
    accounts: AccountsDisplayState,
    currentId: String?,
    currentIndex: Int,
    scanning: Boolean,
    initialLibraryTab: Boolean,
    viewModel: MainViewModel,
    onPlay: (List<LocalTrack>, Int, Boolean) -> Unit,
    onLogin: (MusicSourceId) -> Unit,
    onScan: () -> Unit,
    onAddFolder: () -> Unit,
    onDismiss: () -> Unit,
) {
    var tab by rememberSaveable { mutableIntStateOf(if (initialLibraryTab) 1 else 0) }
    com.nckik.music.ui.theme.GlassRegion(if (tab == 0) "queue" else "library") {
        val tokens = LocalNckikTheme.current
        val source = accounts.selectedSource()
        val loginRevision = accounts.profiles[source.id]?.takeIf { it.loggedIn }?.updatedAtMs
        var editing by remember(tab) { mutableStateOf(false) }
        var selected by remember(tab, queue) { mutableStateOf(emptySet<Int>()) }
        var undo by remember(tab) { mutableStateOf<(() -> Boolean)?>(null) }
        var saveSelection by remember { mutableStateOf<List<LocalTrack>?>(null) }
        var confirmClear by remember(tab, queue, currentIndex) { mutableStateOf(false) }
        var query by rememberSaveable { mutableStateOf("") }
        var playlistId by rememberSaveable { mutableStateOf<String?>(null) }
        var onlinePlaylist by remember(source, loginRevision) { mutableStateOf<OnlinePlaylist?>(null) }
        var recentOnly by rememberSaveable { mutableStateOf(false) }
        var addingTrack by remember { mutableStateOf<LocalTrack?>(null) }
        var fallbackTrack by remember { mutableStateOf<LocalTrack?>(null) }
        var creating by rememberSaveable { mutableStateOf(false) }
        var renaming by rememberSaveable { mutableStateOf(false) }
        var deleting by rememberSaveable { mutableStateOf(false) }
        val favorites = remember(userLists) { userLists.rows("favorites") }
        val favoriteIds = remember(favorites) { favorites.mapTo(hashSetOf()) { it.text("id") } }
        val playlists = remember(userLists) { userLists.rows("playlists") }
        val playlist = remember(playlistId, playlists) { playlists.firstOrNull { it.text("id") == playlistId } }
        val tracksById = remember(library, queue) { (queue + library).associateBy { it.id } }
        val rows = remember(tab, queue, library, userLists, playlist, tracksById) {
            val references = when (tab) {
                2 -> favorites
                3 -> if (playlist == null) userLists.rows("history") else playlist.rows("tracks")
                else -> emptyList()
            }
            when (tab) {
                0 -> queue.mapIndexed { idx, it -> TrackRow(it, queueIndex = idx) }
                1 -> library.map { TrackRow(it) }
                else -> references.mapIndexed { index, row -> row.toTrackRow(tracksById).copy(listIndex = index) }
            }
        }
        val discovery = tab == 1 && source != MusicSourceId.LOCAL
        val playlistOverview = tab == 3 && playlist == null && onlinePlaylist == null && !recentOnly
        val loadOnline = playlistOverview && source != MusicSourceId.LOCAL && loginRevision != null
        var onlineRevision by remember(source, loginRevision) { mutableIntStateOf(0) }
        val onlineLists = rememberOnlinePlaylists(source, loginRevision, loadOnline, onlineRevision, viewModel.sourceRegistry)
        val playlistOverviewState = rememberLazyListState()
        val search = query.trim()
        val actions = TrackActions(
            artist = viewModel::showArtist,
            scanGain = { viewModel.scanLoudness(listOf(it)) },
            edit = { viewModel.editTags(listOf(it)) },
            play = { tracks, index -> onPlay(tracks, index, discovery) },
            favorite = { viewModel.toggleFavorite(it) },
            add = { addingTrack = it },
            fallback = { fallbackTrack = it },
            removeFavorite = viewModel::removeUnavailableFavorite,
            removeFromPlaylist = playlist?.takeIf { tab == 3 }?.let { list ->
                { position -> viewModel.removeTrackFromCustomPlaylist(list, position) }
            },
            moveQueueItem = if (tab == 0 && search.isEmpty()) { from, to, id ->
                undo = null
                viewModel.moveQueueItem(from, to, id, queue)
            } else null,
            removeFromQueue = if (tab == 0) { index, id ->
                undo = null
                viewModel.removeQueueItem(index, id, queue)
            } else null,
        )

        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        val tabletPage = com.nckik.music.ui.components.useTabletPage()
        val sheetScope = rememberCoroutineScope()
        var closing by remember { mutableStateOf(false) }
        val playAll: (List<LocalTrack>) -> Unit = { tracks ->
            if (!closing && tracks.isNotEmpty()) {
                closing = true
                viewModel.playAll(tracks)
                if (tabletPage) onDismiss() else sheetScope.launch {
                    try {
                        sheetState.hide()
                    } finally {
                        if (!sheetState.isVisible) onDismiss()
                        else closing = false
                    }
                }
            }
        }
        GlassModalSheet(
            handleDragOnly = true,
            onDismissRequest = onDismiss,
            sheetState = sheetState,
        ) {
            Column(
                Modifier.fillMaxWidth().fillMaxHeight(.88f).padding(horizontal = NckikSpacing.page),
                verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
            ) {
                val segment = tokens.concentricShape(tokens.cardRadiusDp, NckikSpacing.xxs)
                Row(
                    Modifier.fillMaxWidth().selectableGroup()
                        .glassSurface(tokens.cardShape)
                        .padding(NckikSpacing.xxs),
                ) {
                    listOf("当前队列", if (source == MusicSourceId.LOCAL) "曲库" else "在线发现", "红心", "歌单")
                        .forEachIndexed { index, label ->
                            val selected = index == tab
                            val fill by animateColorAsState(
                                if (selected) tokens.acInk.copy(alpha = .16f) else Color.Transparent,
                                if (tokens.lowMotion) snap() else tween(NckikMotion.SelectionDurationMs),
                                label = "队列分类",
                            )
                            Box(
                                Modifier.weight(1f)
                                    .interactiveGlass(segment).clip(segment).background(fill)
                                    .selectable(selected, role = Role.Tab) {
                                        tab = index
                                        query = ""
                                        playlistId = null
                                        onlinePlaylist = null
                                        recentOnly = false
                                    }
                                    .heightIn(min = 48.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(label, style = MaterialTheme.typography.labelMedium,
                                    maxLines = 1, color = if (selected) tokens.fg else tokens.ctl)
                            }
                        }
                    if (tabletPage) IconButton(onClick = onDismiss) {
                        Icon(NckikIcons.Close, "关闭")
                    }
                }
                val selectedOnline = onlinePlaylist
                if (discovery) {
                    key(source, loginRevision) {
                        OnlineDiscovery(
                            source, loginRevision,
                            viewModel, currentId, favoriteIds, actions, onLogin, playAll, closing,
                            Modifier.weight(1f),
                        )
                    }
                } else if (tab == 3 && selectedOnline != null) {
                    OnlinePlaylistDetail(
                        selectedOnline, source, loginRevision, viewModel, currentId, favoriteIds,
                        actions, onLogin, playAll, closing, Modifier.weight(1f),
                        onBack = { onlinePlaylist = null },
                    )
                } else {
                    if (tab == 3) {
                        if (playlist != null) {
                            val firstTrack = rows.firstOrNull()
                            PlaylistHeader(
                                playlist.text("name"), "自建歌单 · ${rows.size} 首曲目",
                                coverUrl = playlist.text("coverUrl").ifBlank { firstTrack?.coverUrl },
                                artworkTracks = remember(firstTrack) { listOfNotNull(firstTrack?.track) },
                                onBack = { playlistId = null; query = "" },
                            ) {
                                var menu by remember(playlistId) { mutableStateOf(false) }
                                Box {
                                    IconButton(onClick = { menu = true }) {
                                        Icon(NckikIcons.More, "歌单操作", tint = tokens.ctl)
                                    }
                                    GlassDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                        GlassDropdownMenuItem("重命名歌单") {
                                            menu = false
                                            renaming = true
                                        }
                                        GlassDropdownMenuItem("删除歌单") {
                                            menu = false
                                            deleting = true
                                        }
                                    }
                                }
                            }
                        } else if (recentOnly) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                IconButton(onClick = { recentOnly = false; query = "" }) {
                                    Icon(NckikIcons.ArrowBack, "返回歌单")
                                }
                                Text("最近播放", style = MaterialTheme.typography.titleMedium)
                            }
                        } else {
                            Row(horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                                GlassTextButton(onClick = { creating = true }) { Text("新建歌单") }
                                GlassTextButton(onClick = { recentOnly = true; query = "" }) { Text("最近播放") }
                            }
                        }
                    }
                    if (tab == 1 || tab == 2 || tab == 3 && playlist != null) {
                        val playable = remember(rows) { viewModel.playablePlaylist(rows.mapNotNull { it.track }) }
                        PlayAllButton(playable.size, enabled = !closing) { playAll(playable) }
                    }
                    GlassTextField(
                        value = query,
                        onValueChange = { query = it },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                        label = { Text(if (playlistOverview) "搜索歌单或最近播放" else "搜索曲名、艺人或专辑") },
                        trailingIcon = if (query.isNotEmpty()) {
                            { IconButton(onClick = { query = "" }) { Icon(NckikIcons.Close, "清除搜索") } }
                        } else null,
                        shape = tokens.searchShape,
                    )
                    val radioState by viewModel.uiState.collectAsState()
                    if (tab == 0) {
                        val active by viewModel.radio.active.collectAsState()
                        val starting by viewModel.radio.starting.collectAsState()
                        Row(horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                            GlassTextButton(onClick = {
                                when {
                                    active -> viewModel.radio.restore()
                                    starting -> viewModel.radio.cancelStart()
                                    else -> viewModel.radio.start()
                                }
                            }) {
                                Text(if (active) "返回原队列" else if (starting) "取消选曲" else "进入个性电台")
                            }
                            val artist = radioState.playback.currentTrack?.artist.orEmpty().trim()
                            if (active) {
                                var feedback by remember { mutableStateOf(false) }
                                val radio = viewModel.radio
                                val reduced by radio.reducedArtists.collectAsState()
                                val undo by radio.undo.collectAsState()
                                androidx.compose.foundation.layout.Box {
                                    GlassTextButton({ feedback = true }) { Text("调整推荐") }
                                    GlassDropdownMenu(expanded = feedback, onDismissRequest = { feedback = false }) {
                                        GlassDropdownMenuItem("不感兴趣") { feedback = false; radio.dislike() }
                                        if (artist.isNotBlank()) {
                                            GlassDropdownMenuItem(if (artist.lowercase() in reduced) "恢复推荐" else "少推荐这位歌手") { feedback = false; radio.toggleArtist(artist) }
                                            GlassDropdownMenuItem("多推荐类似歌曲") { feedback = false; radio.similar(artist) }
                                        }
                                        if (undo != null) GlassDropdownMenuItem("撤销上次反馈") {
                                            feedback = false
                                            undo?.invoke()
                                            radio.undo.value = null
                                        }
                                    }
                                }
                            }
                        }
                    } else if (tab == 1 || (tab == 0 && queue.isEmpty())) {
                        Row(horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                            GlassTextButton(onClick = onScan, enabled = !scanning) {
                                Icon(NckikIcons.Refresh, null)
                                Text(if (scanning) " 正在扫描" else " 扫描本机音乐")
                            }
                            GlassTextButton(onClick = onAddFolder) {
                                Icon(NckikIcons.Folder, null)
                                Text(" 添加目录")
                            }
                        }
                    }
                    val results = remember(rows, search) { rows.filter { it.matches(search) } }
                    key(tab, playlistId, recentOnly) {
                        val listState = if (playlistOverview) playlistOverviewState else rememberLazyListState()
                        val drag = remember(rows, search) { QueueDrag() }
                        if (tab == 0 && queue.isNotEmpty()) {
                            fun remove(indices: Set<Int>) {
                                val remove = indices - currentIndex
                                if (remove.isEmpty()) {
                                    viewModel.notify(if (indices.isEmpty()) "没有重复歌曲" else "已保留正在播放的歌曲")
                                } else if (viewModel.editQueue(queue, remove, false)) {
                                    undo = { viewModel.editQueue(queue, remove, true) }
                                    editing = false
                                    selected = emptySet()
                                    viewModel.notify("已移除 ${remove.size} 首")
                                } else viewModel.notify("队列已变化，请重新选择")
                            }
                            val mode = radioState.playback.playMode
                            var more by remember(queue, editing) { mutableStateOf(false) }
                            var confirmNext by remember(queue, currentIndex, selected, mode) { mutableStateOf(false) }
                            val movable = selected - currentIndex
                            fun moveNext() {
                                if (viewModel.playSelectedNext(queue, movable, currentIndex, mode)) {
                                    undo = { viewModel.playSelectedNext(queue, movable, currentIndex, mode, undo = true) }
                                    editing = false
                                    selected = emptySet()
                                    viewModel.notify("已将 ${movable.size} 首移到当前歌曲之后")
                                } else viewModel.notify("队列已变化，请重新选择")
                            }
                            fun saveAsPlaylist() {
                                saveSelection = if (editing) queue.filterIndexed { i, _ -> i in selected } else queue
                            }
                            // 多选时让选择范围和操作分行，给长数字、大字号和撤销留出空间。
                            if (editing) {
                                val allSelected = results.isNotEmpty() && results.all { it.queueIndex in selected }
                                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween) {
                                    GlassTextButton(onClick = { editing = false; selected = emptySet() }) { Text("完成") }
                                    Text("已选 ${selected.size} 首", style = MaterialTheme.typography.bodyMedium)
                                    GlassTextButton(onClick = {
                                        val visible = results.mapNotNull { it.queueIndex }.toSet()
                                        selected = if (allSelected) selected - visible else selected + visible
                                    }, enabled = results.isNotEmpty()) {
                                        Text(if (allSelected) "取消全选" else "全选")
                                    }
                                }
                                FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    GlassTextButton(onClick = {
                                        if (mode == "shuffle" || mode == "one") confirmNext = true else moveNext()
                                    }, enabled = movable.isNotEmpty() && currentIndex in queue.indices) { Text("下一首播放") }
                                    GlassTextButton(onClick = ::saveAsPlaylist, enabled = selected.isNotEmpty()) { Text("存为歌单") }
                                    GlassTextButton(onClick = { remove(movable) }, enabled = movable.isNotEmpty()) {
                                        Text(if (movable.isEmpty()) "移除" else "移除 ${movable.size} 首")
                                    }
                                }
                            } else FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                GlassTextButton(onClick = { editing = true; selected = emptySet() }) { Text("多选") }
                                GlassTextButton(onClick = {
                                    query = ""
                                    sheetScope.launch {
                                        androidx.compose.runtime.withFrameNanos { }
                                        listState.scrollToItem(currentIndex.coerceIn(queue.indices))
                                    }
                                }, enabled = currentIndex in queue.indices) { Text("定位当前") }
                                val action = undo
                                if (action != null) GlassTextButton(onClick = {
                                    if (!action()) viewModel.notify("队列已变化，无法撤销")
                                    undo = null
                                }) { Text("撤销") }
                                else GlassTextButton(onClick = ::saveAsPlaylist) { Text("存为歌单") }
                                Box {
                                    IconButton(onClick = { more = true }) { Icon(NckikIcons.More, "更多队列操作", tint = tokens.ctl) }
                                    GlassDropdownMenu(expanded = more, onDismissRequest = { more = false }) {
                                        if (action != null) GlassDropdownMenuItem("存为歌单") {
                                            more = false
                                            saveAsPlaylist()
                                        }
                                        GlassDropdownMenuItem("移除重复歌曲") {
                                            more = false
                                            val seen = hashSetOf<String>()
                                            queue.getOrNull(currentIndex)?.let { seen.add(it.id) }
                                            remove(queue.indices.filter { it != currentIndex && !seen.add(queue[it].id) }.toSet())
                                        }
                                        if (queue.size > 1 && currentIndex in queue.indices) GlassDropdownMenuItem("清空其余歌曲") {
                                            more = false
                                            confirmClear = true
                                        }
                                    }
                                }
                            }
                            if (confirmNext) GlassDialog(
                                onDismissRequest = { confirmNext = false },
                                title = { Text("切换到顺序播放？") },
                                text = { Text("当前歌曲结束后，按队列顺序播放选中的 ${movable.size} 首。") },
                                confirmButton = { GlassTextButton(onClick = {
                                    confirmNext = false
                                    moveNext()
                                }) { Text("切换并排序") } },
                                dismissButton = { GlassTextButton(onClick = { confirmNext = false }) { Text("取消") } },
                            )
                            if (confirmClear) GlassDialog(
                                onDismissRequest = { confirmClear = false },
                                title = { Text("清空其余 ${queue.size - 1} 首？") },
                                text = { Text("当前歌曲会继续播放，原歌单不变。") },
                                confirmButton = { GlassTextButton(onClick = {
                                    confirmClear = false
                                    remove(queue.indices.toSet())
                                }) { Text("清空") } },
                                dismissButton = { GlassTextButton(onClick = { confirmClear = false }) { Text("取消") } },
                            )
                        }
                        val reorder = if (!editing && actions.moveQueueItem != null && rows.size > 1) {
                            queueDragModifier(listState, rows, drag, actions.moveQueueItem)
                        } else Modifier
                        SheetLazyColumn(Modifier.fillMaxWidth().weight(1f).then(reorder), state = listState) {
                            if (playlistOverview) {
                                items(playlists.filter { it.text("name").contains(search, ignoreCase = true) }) { list ->
                                    CustomPlaylistRow(list, tracksById) {
                                        playlistId = list.text("id")
                                        query = ""
                                    }
                                }
                                if (loadOnline) {
                                    onlinePlaylistRows(onlineLists, search, source, loginRevision, viewModel,
                                        onRetry = { onlineRevision++ }, onLogin = { onLogin(source) },
                                    ) { onlinePlaylist = it }
                                }
                                item {
                                    Text("最近播放", Modifier.padding(start = NckikSpacing.xs, top = NckikSpacing.md, bottom = NckikSpacing.xs),
                                        style = MaterialTheme.typography.titleSmall)
                                }
                            }
                            if (results.isEmpty()) {
                                item {
                                    EmptyList(when {
                                        search.isNotEmpty() -> "未找到匹配的曲目"
                                        scanning && tab == 1 -> "正在扫描本机音乐"
                                        tab == 0 -> "当前队列为空"
                                        tab == 1 -> "本地曲库为空"
                                        tab == 2 -> "还没有收藏歌曲"
                                        playlist == null -> "暂无播放记录"
                                        else -> "歌单为空"
                                    })
                                }
                            }
                            trackRows(results, rows, currentId, favoriteIds, actions, currentIndex = currentIndex, drag = drag,
                                selection = if (editing) selected else null,
                                toggle = { i -> selected = if (i in selected) selected - i else selected + i })
                        }
                    }
                }
            }

            addingTrack?.let { track ->
                AddToPlaylistDialog(track, viewModel, onLogin, onDismiss = { addingTrack = null })
            }
            saveSelection?.let { tracks ->
                NewLocalPlaylistDialog(onDismiss = { saveSelection = null }) { name ->
                    viewModel.saveQueueSelection(name, tracks)
                    saveSelection = null
                }
            }
            if (creating) {
                NewLocalPlaylistDialog(onDismiss = { creating = false }) { name ->
                    viewModel.createCustomPlaylist(name)
                    creating = false
                }
            }
            if (renaming && playlist != null) {
                RenameLocalPlaylistDialog(
                    initialName = playlist.text("name"),
                    onDismiss = { renaming = false },
                ) { name ->
                    viewModel.renameCustomPlaylist(playlist.text("id"), name)
                    renaming = false
                }
            }
            if (deleting && playlist != null) {
                GlassDialog(
                    onDismissRequest = { deleting = false },
                    title = { Text("删除歌单") },
                    text = { Text("删除「${playlist.text("name")}」？", Modifier.verticalScroll(rememberScrollState())) },
                    confirmButton = {
                        GlassTextButton(onClick = {
                            viewModel.deleteCustomPlaylist(playlist.text("id"))
                            playlistId = null
                            deleting = false
                        }) { Text("删除") }
                    },
                    dismissButton = { GlassTextButton(onClick = { deleting = false }) { Text("取消") } },
                )
            }
            fallbackTrack?.let { track ->
                key(track) {
                    FallbackPicker(track, viewModel.sourceRegistry, onDismiss = { fallbackTrack = null }) {
                        fallbackTrack = null
                        onPlay(listOf(it), 0, false)
                    }
                }
            }
        }
    }
}

@Composable
private fun OnlineDiscovery(
    source: MusicSourceId,
    loginRevision: Long?,
    viewModel: MainViewModel,
    currentId: String?,
    favoriteIds: Set<String>,
    actions: TrackActions,
    onLogin: (MusicSourceId) -> Unit,
    onPlayAll: (List<LocalTrack>) -> Unit,
    closing: Boolean,
    modifier: Modifier,
) {
    val tokens = LocalNckikTheme.current
    val registry = viewModel.sourceRegistry
    val login = onLogin.takeUnless { source == MusicSourceId.KUGOU }?.let { { it(source) } }
    val focus = LocalFocusManager.current
    var draft by rememberSaveable { mutableStateOf("") }
    var submitted by rememberSaveable { mutableStateOf("") }
    var playlist by remember { mutableStateOf<OnlinePlaylist?>(null) }
    var revision by remember { mutableIntStateOf(0) }
    var tracks by remember { mutableStateOf<SourceResult<List<OnlineTrack>>?>(null) }
    val selected = playlist
    val browse = draft.isBlank()
    val playlists = rememberOnlinePlaylists(
        source, loginRevision, selected == null && browse && loginRevision != null, revision, registry,
    )
    if (selected != null) {
        OnlinePlaylistDetail(
            selected, source, loginRevision, viewModel, currentId, favoriteIds, actions,
            onLogin, onPlayAll, closing, modifier, onBack = { playlist = null },
        )
        return
    }
    val requestTracks = submitted.isNotBlank() && draft.trim() == submitted
    LaunchedEffect(source, loginRevision, requestTracks, submitted, revision) {
        tracks = null
        if (requestTracks) {
            tracks = discoveryRequest { registry.search(source, submitted) }
        }
    }
    val submit: () -> Unit = {
        val text = draft.trim()
        if (text.isNotEmpty()) {
            tracks = null
            submitted = text
            revision++
            focus.clearFocus()
        }
    }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
        GlassTextField(
            value = draft,
            onValueChange = {
                draft = it.take(240)
                if (draft.isBlank()) submitted = ""
            },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            label = { Text("搜索${source.label}") },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
            trailingIcon = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (draft.isNotEmpty()) {
                        IconButton(onClick = { draft = ""; submitted = "" }) { Icon(NckikIcons.Close, "清除搜索") }
                    }
                    GlassTextButton(onClick = submit, enabled = draft.isNotBlank()) { Text("搜索") }
                }
            },
            shape = tokens.searchShape,
        )
        val results = remember(tracks) { tracks?.data.orEmpty().map { TrackRow(it.toPlayableTrack()) } }
        val trackResult = tracks
        key(submitted) {
            SheetLazyColumn(Modifier.fillMaxWidth().weight(1f)) {
                when {
                    browse && loginRevision == null -> item {
                        if (login == null) EmptyList("暂不支持读取酷狗音乐账号歌单")
                        else LoginPlaylists(login)
                    }
                    browse -> {
                        onlinePlaylistRows(playlists, "", source, loginRevision, viewModel,
                            onRetry = { revision++ }, onLogin = login,
                        ) {
                            focus.clearFocus()
                            playlist = it
                        }
                    }
                    !requestTracks -> item { EmptyList("输入曲名或艺人后搜索") }
                    trackResult == null -> item { EmptyList("正在搜索…") }
                    !trackResult.ok -> item {
                        DiscoveryError(trackResult, onRetry = { revision++ }, onLogin = login)
                    }
                    results.isEmpty() -> item { EmptyList("未找到匹配的曲目") }
                    else -> trackRows(results, results, currentId, favoriteIds, actions, showPlay = true)
                }
            }
        }
    }
}

@Composable
internal fun rememberOnlinePlaylists(
    source: MusicSourceId,
    loginRevision: Long?,
    enabled: Boolean,
    revision: Int,
    registry: SourceRegistry,
): SourceResult<List<OnlinePlaylist>>? {
    var result by remember(source, loginRevision, revision) {
        mutableStateOf<SourceResult<List<OnlinePlaylist>>?>(null)
    }
    LaunchedEffect(source, loginRevision, enabled, revision) {
        if (enabled && result == null) result = discoveryRequest { registry.userPlaylists(source) }
    }
    return result
}

private fun OnlinePlaylist.toRecommendationCard(source: MusicSourceId) =
    RecommendationCard(id, source.id, RecommendationKind.Playlist, name, creator, coverUrl, playlistId = id)

private fun LazyListScope.onlinePlaylistRows(
    result: SourceResult<List<OnlinePlaylist>>?,
    search: String,
    source: MusicSourceId,
    loginRevision: Long?,
    viewModel: MainViewModel,
    onRetry: () -> Unit,
    onLogin: (() -> Unit)?,
    onSelect: (OnlinePlaylist) -> Unit,
) {
    when {
        result == null -> item { EmptyList("正在加载我的歌单…") }
        !result.ok -> item { DiscoveryError(result, onRetry, onLogin) }
        result.data.isNullOrEmpty() -> item { EmptyList("暂无在线歌单") }
        else -> items(result.data.orEmpty().filter { it.name.contains(search, ignoreCase = true) }) { list ->
            val card = remember(list, source) { list.toRecommendationCard(source) }
            var firstCover by remember(card, loginRevision) { mutableStateOf<String?>(null) }
            if (list.coverUrl.isNullOrBlank()) {
                LaunchedEffect(card, loginRevision) {
                    val tracks = viewModel.loadRecommendationTracks(card, loginRevision, refresh = false, background = true)
                    firstCover = tracks?.data?.firstOrNull()?.coverUrl
                }
            }
            PlaylistRow(list.name, list.trackCount, source.label, list.coverUrl?.takeIf(String::isNotBlank) ?: firstCover) {
                onSelect(list)
            }
        }
    }
}

@Composable
private fun OnlinePlaylistDetail(
    playlist: OnlinePlaylist,
    source: MusicSourceId,
    loginRevision: Long?,
    viewModel: MainViewModel,
    currentId: String?,
    favoriteIds: Set<String>,
    actions: TrackActions,
    onLogin: (MusicSourceId) -> Unit,
    onPlayAll: (List<LocalTrack>) -> Unit,
    closing: Boolean,
    modifier: Modifier,
    onBack: () -> Unit,
) {
    val card = remember(playlist, source) { playlist.toRecommendationCard(source) }
    val login = onLogin.takeUnless { source == MusicSourceId.KUGOU }?.let { { it(source) } }
    var revision by remember(card, loginRevision) { mutableIntStateOf(0) }
    var result by remember(card, loginRevision, revision) { mutableStateOf<SourceResult<List<OnlineTrack>>?>(null) }
    LaunchedEffect(card, loginRevision, revision) {
        result = viewModel.loadRecommendationTracks(card, loginRevision, refresh = revision > 0)
            ?: SourceResult(false, code = SourceErrorCode.NETWORK, message = "请求超时，请重试")
    }
    val response = result
    val tracks = remember(response) { response?.data.orEmpty().map { it.toPlayableTrack() } }
    val rows = remember(tracks) { tracks.map { TrackRow(it) } }
    val playable = remember(tracks) { viewModel.playablePlaylist(tracks) }
    val count = if (response?.ok == true) tracks.size else playlist.trackCount
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
        PlaylistHeader(
            playlist.name,
            listOf(source.label, playlist.creator, "$count 首曲目").filter(String::isNotBlank).joinToString(" · "),
            playlist.coverUrl, remember(tracks) { listOfNotNull(tracks.firstOrNull()) }, onBack,
        )
        PlayAllButton(playable.size, enabled = !closing) { onPlayAll(playable) }
        SheetLazyColumn(Modifier.fillMaxWidth().weight(1f)) {
            when {
                response == null -> item { EmptyList("正在加载曲目…") }
                !response.ok -> item {
                    DiscoveryError(response, onRetry = { revision++ }, onLogin = login)
                }
                rows.isEmpty() -> item { EmptyList("歌单为空") }
                else -> trackRows(rows, rows, currentId, favoriteIds, actions, showPlay = true)
            }
        }
    }
}

private suspend fun <T> discoveryRequest(request: suspend () -> SourceResult<T>): SourceResult<T> =
    withTimeoutOrNull(25_000) { request() }
        ?: SourceResult(false, code = SourceErrorCode.NETWORK, message = "请求超时，请重试")

@Composable
private fun LoginPlaylists(onLogin: () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(NckikSpacing.sm), contentAlignment = Alignment.Center) {
        GlassTextButton(onClick = onLogin) { Text("登录查看我的歌单") }
    }
}

@Composable
private fun DiscoveryError(result: SourceResult<*>, onRetry: () -> Unit, onLogin: (() -> Unit)?) {
    EmptyList(result.message.ifBlank { "歌曲或歌单加载失败" })
    if (result.code == SourceErrorCode.UNAUTHENTICATED || result.code == SourceErrorCode.EXPIRED) {
        if (onLogin == null) EmptyList("当前无法登录酷狗音乐") else LoginPlaylists(onLogin)
    } else {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            GlassTextButton(onClick = onRetry) { Text("重试") }
        }
    }
}

@Composable
internal fun PlayAllButton(count: Int, enabled: Boolean, onClick: () -> Unit) {
    GlassButton(onClick = onClick, enabled = enabled && count > 0, modifier = Modifier.fillMaxWidth()) {
        Icon(NckikIcons.Play, contentDescription = null)
        Spacer(Modifier.width(NckikSpacing.xs))
        Text("播放全部 ($count)")
    }
}

@Composable
internal fun PlaylistHeader(
    name: String,
    subtitle: String,
    coverUrl: String?,
    artworkTracks: List<LocalTrack>,
    onBack: () -> Unit,
    trailing: @Composable () -> Unit = {},
) {
    val tokens = LocalNckikTheme.current
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onBack) { Icon(NckikIcons.ArrowBack, "返回歌单") }
        PlaylistCover(coverUrl, artworkTracks, 72.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(NckikSpacing.xxs)) {
            Text(name, style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (subtitle.isNotBlank()) {
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = tokens.ctl,
                    maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        trailing()
    }
}

@Composable
internal fun CustomPlaylistRow(
    list: JsonObject, tracksById: Map<String, LocalTrack>, enabled: Boolean = true, onClick: () -> Unit,
) {
    val references = remember(list) { list.rows("tracks") }
    val firstTrack = remember(references, tracksById) { references.firstOrNull()?.toTrackRow(tracksById) }
    PlaylistRow(
        list.text("name"), references.size, "自建歌单",
        list.text("coverUrl").ifBlank { firstTrack?.coverUrl },
        remember(firstTrack) { listOfNotNull(firstTrack?.track) },
        enabled, onClick,
    )
}

@Composable
internal fun PlaylistRow(
    name: String,
    count: Int,
    source: String,
    coverUrl: String?,
    artworkTracks: List<LocalTrack> = emptyList(),
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    Row(
        Modifier.fillMaxWidth().clip(tokens.controlShape)
            .clickable(enabled = enabled, onClick = onClick).padding(horizontal = NckikSpacing.xs, vertical = NckikSpacing.xs),
        horizontalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PlaylistCover(coverUrl, artworkTracks, 56.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(NckikSpacing.xxs)) {
            Text(name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs), verticalAlignment = Alignment.CenterVertically) {
                Text("$count 首曲目", style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
                GlassBadge(source)
            }
        }
        Icon(NckikIcons.ChevronRight, null, tint = tokens.ctl)
    }
}

@Composable
private fun PlaylistCover(url: String?, tracks: List<LocalTrack>, size: Dp) {
    val tokens = LocalNckikTheme.current
    RemoteCoverThumbnail(
        url = url,
        tracks = tracks,
        modifier = Modifier.size(size).clip(tokens.thumbShape).background(tokens.fg.copy(alpha = .07f)),
    ) { Icon(NckikIcons.Queue, contentDescription = null, tint = tokens.ctl) }
}

@Composable
internal fun Modifier.trackHighlight(current: Boolean): Modifier {
    val tokens = LocalNckikTheme.current
    return clip(tokens.controlShape).then(
        if (current) Modifier.background(tokens.acInk.copy(alpha = .10f)) else Modifier,
    )
}

@Composable
internal fun TrackCover(track: LocalTrack?, current: Boolean = false, url: String? = track?.coverUrl) {
    val tokens = LocalNckikTheme.current
    val shape = tokens.thumbShape
    val border = if (current) Modifier.border(1.5.dp, tokens.acInk, shape) else Modifier
    RemoteCoverThumbnail(
        url = url,
        tracks = remember(track) { listOfNotNull(track) },
        modifier = Modifier.size(44.dp).then(border).clip(shape).background(tokens.fg.copy(alpha = .07f)),
    ) { Icon(NckikIcons.MusicNote, contentDescription = null, tint = tokens.ctl, modifier = Modifier.size(20.dp)) }
}

private class QueueDrag {
    var from by mutableIntStateOf(-1)
    var to by mutableIntStateOf(-1)
    var y = 0f

    fun update(state: LazyListState, position: Float) {
        val layout = state.layoutInfo
        y = position
        val at = position.coerceIn(0f, (layout.viewportSize.height - 1).coerceAtLeast(0).toFloat()) +
            layout.viewportStartOffset
        to = layout.visibleItemsInfo.lastOrNull { it.offset <= at }?.index
            ?: layout.visibleItemsInfo.firstOrNull()?.index ?: from
    }
}

@Composable
private fun queueDragModifier(
    state: LazyListState, rows: List<TrackRow>, drag: QueueDrag, move: (Int, Int, String) -> Unit,
): Modifier {
    val haptic = LocalHapticFeedback.current
    val edge = with(LocalDensity.current) { 48.dp.toPx() }
    LaunchedEffect(drag, drag.from) {
        if (drag.from < 0) return@LaunchedEffect
        var last = withFrameNanos { it }
        while (drag.from >= 0) {
            val now = withFrameNanos { it }
            if (drag.from < 0) break
            val height = state.layoutInfo.viewportSize.height
            val speed = (drag.y - height + edge).coerceAtLeast(0f) + (drag.y - edge).coerceAtMost(0f)
            if (speed != 0f) {
                state.scrollBy(speed.coerceIn(-edge, edge) * 10f * ((now - last) / 1e9f).coerceAtMost(.05f))
                drag.update(state, drag.y)
            }
            last = now
        }
    }
    // 将手势绑定在列表上，拖出屏幕后原行被回收也不会中断。仅在长按成功后接管事件。
    return Modifier.pointerInput(state, drag) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            val press = awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
            val layout = state.layoutInfo
            val y = press.position.y + layout.viewportStartOffset
            val from = layout.visibleItemsInfo.firstOrNull { y >= it.offset && y < it.offset + it.size }?.index
                ?: return@awaitEachGesture
            if (from !in rows.indices) return@awaitEachGesture
            drag.from = from
            drag.update(state, press.position.y)
            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
            try {
                while (true) {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    val change = event.changes.singleOrNull() ?: break
                    if (change.id != press.id || change.isConsumed) break
                    change.consume()
                    drag.update(state, change.position.y)
                    if (!change.pressed) {
                        if (drag.to != from && drag.to in rows.indices) move(from, drag.to, rows[from].id)
                        break
                    }
                }
            } finally {
                drag.from = -1
                drag.to = -1
            }
        }
    }
}

private fun LazyListScope.trackRows(
    displayRows: List<TrackRow>,
    allRows: List<TrackRow>,
    currentId: String?,
    favoriteIds: Set<String>,
    actions: TrackActions,
    showPlay: Boolean = false,
    currentIndex: Int = -1,
    drag: QueueDrag? = null,
    selection: Set<Int>? = null,
    toggle: (Int) -> Unit = {},
) {
    val queue = ArrayList<LocalTrack>(allRows.size)
    // 过滤结果保留原行对象。播放下标只计入可用歌曲，移除时仍用原歌单行号。
    val indices = java.util.IdentityHashMap<TrackRow, Int>()
    for (row in allRows) row.track?.let { track ->
        indices[row] = queue.size
        queue.add(track)
    }
    itemsIndexed(displayRows) { _, row ->
        val index = row.queueIndex ?: indices[row]
        TrackListRow(
            row = row,
            current = if (row.queueIndex != null) row.queueIndex == currentIndex else row.id == currentId,
            drag = drag,
            favorite = row.id in favoriteIds,
            actions = actions,
            showPlay = showPlay,
            queueIndex = index,
            queueSize = queue.size,
            checked = selection?.contains(index),
        ) {
            if (index != null) {
                if (selection != null) toggle(index) else actions.play(queue, index)
            }
        }
    }
}

@Composable
private fun TrackListRow(
    row: TrackRow, current: Boolean, favorite: Boolean, actions: TrackActions,
    drag: QueueDrag? = null, showPlay: Boolean, queueIndex: Int? = null, queueSize: Int = 0, checked: Boolean? = null, onPlay: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val track = row.track
    Row(
        Modifier.fillMaxWidth().drawBehind {
            if (drag != null && drag.from >= 0) {
                if (queueIndex == drag.from) drawRect(tokens.acInk.copy(alpha = .18f))
                else if (queueIndex == drag.to) {
                    val line = 3.dp.toPx()
                    val y = if (drag.to < drag.from) line / 2 else size.height - line / 2
                    drawLine(tokens.acInk, Offset(0f, y), Offset(size.width, y), line)
                }
            }
        }.trackHighlight(current).clickable(enabled = track != null, onClickLabel = if (checked == null) "播放" else "切换选择", onClick = onPlay)
            .heightIn(min = 64.dp).padding(start = NckikSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TrackCover(track, current, row.coverUrl)
        Spacer(Modifier.width(NckikSpacing.sm))
        Column(Modifier.weight(1f).padding(vertical = NckikSpacing.xs)) {
            Text(row.title.ifBlank { "未知曲目" }, color = if (current) tokens.acInk else tokens.fg,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = if (current) FontWeight.SemiBold else FontWeight.Medium,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            val details = if (track == null) "未在本机找到"
            else listOf(row.artist, row.album).filter(String::isNotBlank).joinToString(" · ")
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                if (track?.isOnline == true) {
                    GlassBadge(sourceLabel(track))
                }
                if (details.isNotEmpty()) {
                    Text(details, color = tokens.ctl, style = MaterialTheme.typography.bodySmall,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        if (checked != null) {
            androidx.compose.material3.Checkbox(checked = checked, onCheckedChange = { onPlay() })
            return@Row
        }
        if (showPlay && track != null) {
            IconButton(onClick = onPlay) { Icon(NckikIcons.Play, "播放", tint = tokens.acInk) }
        }
        if (track != null || (favorite && row.reference != null && actions.removeFavorite != null)) {
            IconButton(onClick = {
                if (track != null) actions.favorite(track) else row.reference?.let { actions.removeFavorite?.invoke(it) }
            }) {
                Icon(if (favorite) NckikIcons.HeartFilled else NckikIcons.HeartOutline,
                    if (favorite) "取消红心" else "添加红心", tint = if (favorite) tokens.acInk else tokens.ctl)
            }
        }
        val fallback = row.fallbackTrack()
        val moveUpIndex = queueIndex?.takeIf { actions.moveQueueItem != null && it > 0 }
        val moveDownIndex = queueIndex?.takeIf { actions.moveQueueItem != null && it < queueSize - 1 }
        val removeQueueIndex = queueIndex?.takeIf { actions.removeFromQueue != null }
        if (fallback != null || actions.removeFromPlaylist != null || moveUpIndex != null || moveDownIndex != null || removeQueueIndex != null) {
            var menu by remember(row.id, queueIndex) { mutableStateOf(false) }
            Box {
                IconButton(onClick = { menu = true }) { Icon(NckikIcons.More, "曲目操作", tint = tokens.ctl) }
                GlassDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    if (track != null && track.artist.isNotBlank()) GlassDropdownMenuItem("查看歌手") {
                        menu = false
                        actions.artist(track)
                    }
                    if (moveUpIndex != null) {
                        GlassDropdownMenuItem("上移一位") {
                            menu = false
                            actions.moveQueueItem?.invoke(moveUpIndex, moveUpIndex - 1, row.id)
                        }
                    }
                    if (moveDownIndex != null) {
                        GlassDropdownMenuItem("下移一位") {
                            menu = false
                            actions.moveQueueItem?.invoke(moveDownIndex, moveDownIndex + 1, row.id)
                        }
                    }
                    if (track != null) {
                        if (!track.isOnline) GlassDropdownMenuItem("扫描响度") { menu = false; actions.scanGain(track) }
                        if (!track.isOnline) GlassDropdownMenuItem("编辑标签与歌词") { menu = false; actions.edit(track) }
                        GlassDropdownMenuItem("添加到歌单") { menu = false; actions.add(track) }
                    }
                    if (fallback != null) {
                        GlassDropdownMenuItem("手动跨源换源") { menu = false; actions.fallback(fallback) }
                    }
                    if (removeQueueIndex != null) {
                        GlassDropdownMenuItem("移出队列") {
                            menu = false
                            actions.removeFromQueue?.invoke(removeQueueIndex, row.id)
                        }
                    }
                    if (row.listIndex != null) actions.removeFromPlaylist?.let { remove ->
                        GlassDropdownMenuItem("从歌单移除") { menu = false; remove(row.listIndex) }
                    }
                }
            }
        }
    }
}

@Composable
private fun FallbackPicker(track: LocalTrack, registry: SourceRegistry, onDismiss: () -> Unit, onSelect: (LocalTrack) -> Unit) {
    var result by remember { mutableStateOf<SourceResult<List<OnlineTrack>>?>(null) }
    LaunchedEffect(track) { result = discoveryRequest { registry.findS2Fallback(track.toOnlineTrack()) } }
    val response = result
    val candidates = response?.data.orEmpty()
    GlassDialog(
        onDismissRequest = onDismiss,
        title = { Text("手动跨源换源") },
        text = {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) {
                when {
                    response == null -> Text("正在搜索其他音源…")
                    candidates.isEmpty() -> Text(response.message.ifBlank { "其他音源中没有找到匹配的歌曲" })
                    else -> candidates.forEach { candidate ->
                        val item = candidate.toPlayableTrack()
                        Row(
                            Modifier.fillMaxWidth().clip(LocalNckikTheme.current.controlShape).heightIn(min = 48.dp)
                                .clickable(onClickLabel = "播放") { onSelect(item) }.padding(NckikSpacing.xs),
                            horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            TrackCover(item)
                            Column {
                                Text(item.title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(listOf(sourceLabel(item), item.artist).filter(String::isNotBlank).joinToString(" · "),
                                    style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { GlassTextButton(onClick = onDismiss) { Text("关闭") } },
    )
}

private fun sourceLabel(track: LocalTrack): String {
    val source = track.toOnlineTrack().sourceId
    return MusicSourceId.entries.firstOrNull { it.id == source }?.label ?: source
}

@Composable
private fun EmptyList(text: String) {
    Box(Modifier.fillMaxWidth().padding(NckikSpacing.page), contentAlignment = Alignment.Center) {
        Text(text, color = LocalNckikTheme.current.ctl, style = MaterialTheme.typography.bodyMedium)
    }
}
