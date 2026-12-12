package com.nckik.music.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nckik.music.audio.PlaybackUiState
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.toPlayableTrack
import com.nckik.music.sources.OnlinePlaylist
import com.nckik.music.sources.RecommendationCard
import com.nckik.music.sources.RecommendationKind
import com.nckik.music.sources.SourceErrorCode
import com.nckik.music.sources.SourceResult
import com.nckik.music.sources.coverKey
import com.nckik.music.sources.localRecommendationCards
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.components.LiquidBackdrop
import com.nckik.music.ui.components.RemoteCoverThumbnail
import com.nckik.music.ui.components.ScrollEdgeBlur
import com.nckik.music.ui.components.glassOption
import com.nckik.music.ui.components.glassSurface
import com.nckik.music.ui.components.rememberLiquidBackdrop
import com.nckik.music.ui.sheets.AddToPlaylistDialog
import com.nckik.music.ui.sheets.LibraryTrackRow
import com.nckik.music.ui.sheets.PlayAllButton
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons
import java.time.LocalTime
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

internal val librarySources = listOf(MusicSourceId.NETEASE, MusicSourceId.QQ, MusicSourceId.BILIBILI, MusicSourceId.LOCAL)
private val sourceLabels = listOf("网易云", "QQ 音乐", "哔哩哔哩", "本地")
private val miniPlayerBottom = 22.dp
private val miniPlayerHeight = 68.dp

private data class LibraryPageKey(val source: MusicSourceId, val loginRevision: Long?, val refresh: Int)

@Composable
internal fun LibraryHomeScreen(
    state: MainUiState,
    viewModel: MainViewModel,
    onSettings: () -> Unit,
    onLogin: (MusicSourceId) -> Unit,
    onScan: () -> Unit,
    onManageLocal: () -> Unit,
    onExpand: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val accountPage = librarySources.indexOf(state.accounts.selectedSource()).let { if (it < 0) librarySources.lastIndex else it }
    val pager = rememberPagerState(initialPage = accountPage) { librarySources.size }
    val activeSource = librarySources[pager.currentPage]
    val scrollStates = librarySources.map { source -> key(source) { rememberLazyListState() } }
    var draft by rememberSaveable { mutableStateOf("") }
    var submitted by rememberSaveable { mutableStateOf("") }
    var searchedSource by rememberSaveable { mutableStateOf<MusicSourceId?>(null) }
    var searchRevision by rememberSaveable { mutableIntStateOf(0) }
    val refreshes = remember { mutableStateMapOf<MusicSourceId, Int>() }
    val playlists = remember { mutableStateMapOf<MusicSourceId, Pair<LibraryPageKey, SourceResult<List<OnlinePlaylist>>>>() }
    val recommendations = remember {
        mutableStateMapOf<MusicSourceId, Pair<LibraryPageKey, SourceResult<List<RecommendationCard>>>>()
    }
    val currentAccountPage by rememberUpdatedState(accountPage)
    val isLoading by rememberUpdatedState(state.loading)
    LaunchedEffect(accountPage, state.loading) {
        if (!state.loading && !pager.isScrollInProgress && pager.currentPage != accountPage) {
            pager.scrollToPage(accountPage)
        }
    }
    LaunchedEffect(pager) {
        snapshotFlow { pager.settledPage }.collect { page ->
            if (!isLoading && page != currentAccountPage) viewModel.selectMusicSource(librarySources[page])
        }
    }
    val submit: () -> Unit = {
        focus.clearFocus()
        submitted = draft.trim()
        searchedSource = activeSource
        searchRevision++
    }
    val greeting by produceState(greetingFor(LocalTime.now().hour)) {
        while (true) {
            value = greetingFor(LocalTime.now().hour)
            delay(30_000)
        }
    }
    val searchStates = key(draft.trim(), searchRevision) { librarySources.map { rememberLazyListState() } }
    val activeList = if (draft.isBlank()) scrollStates[pager.currentPage] else searchStates[pager.currentPage]
    val navigationBottom = with(LocalDensity.current) { WindowInsets.navigationBars.getBottom(this).toDp() }
    val bottomPadding = navigationBottom + miniPlayerHeight + miniPlayerBottom + 32.dp
    val listBackdrop = rememberLiquidBackdrop()

    Box(Modifier.fillMaxSize().background(tokens.base).drawWithCache {
        val strength = if (tokens.isDark) .38f else .3f
        val glow = Brush.radialGradient(
            colors = listOf(tokens.ac.copy(alpha = (tokens.acA1 * strength).coerceAtMost(.16f)), Color.Transparent),
            center = Offset(size.width * .85f, 0f),
            radius = size.minDimension * 1.1f,
        )
        onDrawBehind { drawRect(glow) }
    }) {
        // 底部留给浮动栏，列表内容可以从栏下方滚过。
        Column(Modifier.fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
            Row(
                Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, top = 6.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(greeting, Modifier.weight(1f), fontSize = 26.sp, fontWeight = FontWeight.Bold, color = tokens.fg)
                IconButton(onClick = onSettings) { Icon(NckikIcons.Settings, "设置", tint = tokens.fg) }
            }
            LibrarySearchBar(
                source = activeSource,
                query = draft,
                onChange = { draft = it.take(240) },
                onSubmit = submit,
                onClear = {
                    draft = ""
                    submitted = ""
                    searchedSource = null
                    focus.clearFocus()
                },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            )
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).selectableGroup(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                sourceLabels.forEachIndexed { index, label ->
                    val selected = pager.currentPage == index
                    Box(
                        Modifier.weight(1f).glassOption(selected)
                            .selectable(selected = selected, role = Role.Tab) {
                                focus.clearFocus()
                                scope.launch {
                                    if (state.settings.lowMotion) pager.scrollToPage(index)
                                    else pager.animateScrollToPage(index)
                                }
                            }.heightIn(min = 42.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(label, color = if (selected) tokens.acInk else tokens.ctl,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                            style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            ScrollEdgeBlur(
                activeList, Modifier.weight(1f).fillMaxWidth(), veil = tokens.base,
                backdrop = listBackdrop,
                bottom = {
                    if (!tokens.isLiquidGlass) MiniPlayerFrost(it, navigationBottom, Modifier.align(Alignment.BottomCenter))
                },
            ) {
                HorizontalPager(state = pager, modifier = Modifier.fillMaxSize(), key = { librarySources[it].id }) { page ->
                    val source = librarySources[page]
                    val profile = state.accounts.profiles[source.id]?.takeIf { it.loggedIn }
                    val refresh = refreshes[source] ?: 0
                    val pageKey = LibraryPageKey(source, profile?.updatedAtMs, refresh)
                    val playlistResult = playlists[source]?.takeIf { it.first == pageKey }?.second
                    val recommendationResult = recommendations[source]?.takeIf { it.first == pageKey }?.second
                    val query = draft.trim()
                    if (query.isNotEmpty()) {
                        val requested = submitted.takeIf { searchedSource == source && it == query }.orEmpty()
                        LibrarySearchResults(source, query, requested, searchRevision, state.tracks,
                            bottomPadding, searchStates[page], viewModel, onLogin)
                    } else {
                        LaunchedEffect(pageKey, state.loading) {
                            if (!state.loading && source != MusicSourceId.LOCAL) {
                                if (profile != null && playlistResult == null) launch {
                                    playlists[source] = pageKey to libraryRequest { viewModel.sourceRegistry.userPlaylists(source) }
                                }
                                if (recommendationResult == null) launch {
                                    recommendations[source] = pageKey to libraryRequest {
                                        viewModel.sourceRegistry.fetchRecommendations(source)
                                    }
                                }
                            }
                        }
                        LibrarySourcePage(
                            source, profile?.updatedAtMs, state, playlistResult, recommendationResult, viewModel,
                            bottomPadding, scrollStates[page], onLogin,
                            onRefresh = { refreshes[source] = refresh + 1 },
                            onManageLocal = onManageLocal,
                            onOpen = { card ->
                                when {
                                    card.kind == RecommendationKind.Scan -> if (!state.scanning) onScan()
                                    profile == null && card.kind in setOf(RecommendationKind.Daily, RecommendationKind.PrivateFm) ->
                                        onLogin(source)
                                    else -> viewModel.openRecommendation(card)
                                }
                            },
                        )
                    }
                }
            }
        }
        FloatingMiniPlayer(
            playback = state.playback,
            backdrop = listBackdrop,
            modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding()
                .padding(start = 16.dp, end = 16.dp, bottom = miniPlayerBottom),
            onExpand = { focus.clearFocus(); onExpand() },
            onPlayPause = viewModel::togglePlayPause,
            onNext = viewModel::skipNext,
        )
    }
}

private fun greetingFor(hour: Int) = when (hour) {
    in 5..11 -> "早上好"
    in 12..13 -> "中午好"
    in 14..17 -> "下午好"
    else -> "晚上好"
}

@Composable
private fun LibrarySearchBar(
    source: MusicSourceId,
    query: String,
    onChange: (String) -> Unit,
    onSubmit: () -> Unit,
    onClear: () -> Unit,
    modifier: Modifier,
) {
    val tokens = LocalNckikTheme.current
    val shape = RoundedCornerShape(tokens.cardRadiusDp)
    BasicTextField(
        value = query,
        onValueChange = onChange,
        modifier = modifier,
        singleLine = true,
        textStyle = MaterialTheme.typography.bodyMedium.copy(color = tokens.fg),
        cursorBrush = SolidColor(tokens.acInk),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { onSubmit() }),
        decorationBox = { field ->
            Row(
                Modifier.fillMaxWidth().glassSurface(shape, tokens.glassCardStrong).heightIn(min = 52.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onSubmit) { Icon(NckikIcons.Search, "搜索", tint = tokens.ctl) }
                Box(Modifier.weight(1f)) {
                    if (query.isEmpty()) {
                        Text("搜索 ${source.label} 歌曲…", style = MaterialTheme.typography.bodyMedium, color = tokens.ctl)
                    }
                    field()
                }
                if (query.isNotEmpty()) {
                    IconButton(onClick = onClear) { Icon(NckikIcons.Close, "清除搜索", tint = tokens.ctl) }
                }
            }
        },
    )
}

@Composable
private fun LibrarySearchResults(
    source: MusicSourceId,
    query: String,
    submitted: String,
    searchRevision: Int,
    localTracks: List<LocalTrack>,
    bottom: Dp,
    scrollState: LazyListState,
    viewModel: MainViewModel,
    onLogin: (MusicSourceId) -> Unit,
) {
    var addingTrack by remember { mutableStateOf<LocalTrack?>(null) }
    val result by key(source, submitted, searchRevision) {
        produceState<SourceResult<List<LocalTrack>>?>(null) {
            if (source != MusicSourceId.LOCAL && submitted.isNotEmpty()) {
                val response = libraryRequest { viewModel.sourceRegistry.search(source, submitted, limit = 30) }
                value = SourceResult(response.ok, response.data?.map { it.toPlayableTrack() }, response.code, response.message)
            }
        }
    }
    val local = source == MusicSourceId.LOCAL
    val tracks = if (local) remember(localTracks, query) {
        localTracks.filter {
            it.title.contains(query, true) || it.artist.contains(query, true) || it.album.contains(query, true)
        }
    } else result?.data.orEmpty()
    val playable = remember(tracks) { viewModel.playablePlaylist(tracks) }
    val indices = remember(playable) { playable.mapIndexed { index, track -> track.id to index }.toMap() }
    val response = result
    val message = when {
        !local && submitted.isEmpty() -> "轻点搜索图标或按键盘搜索"
        !local && response == null -> "正在搜索…"
        response?.ok == false -> response.message.ifBlank { "搜索失败，请重试" }
        tracks.isEmpty() -> "未找到匹配的曲目"
        else -> null
    }
    LazyColumn(
        Modifier.fillMaxSize(), state = scrollState,
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = bottom),
    ) {
        item {
            LibrarySectionHeader("搜索结果")
            PlayAllButton(playable.size, enabled = playable.isNotEmpty()) { viewModel.playAll(playable) }
        }
        if (message != null) item { LibraryMessage(message) }
        if (response?.code in setOf(SourceErrorCode.UNAUTHENTICATED, SourceErrorCode.EXPIRED)) {
            item { GlassTextButton(onClick = { onLogin(source) }) { Text("登录") } }
        }
        items(tracks) { track ->
            val index = indices[track.id]
            LibraryTrackRow(track, enabled = index != null, onAddToPlaylist = { addingTrack = track }) {
                if (index != null) viewModel.playTrackInQueue(playable, index, fromDiscovery = !local)
            }
        }
    }
    addingTrack?.let { track ->
        AddToPlaylistDialog(track, viewModel, onLogin, onDismiss = { addingTrack = null })
    }
}

@Composable
private fun LibrarySourcePage(
    source: MusicSourceId,
    accountRevision: Long?,
    state: MainUiState,
    playlists: SourceResult<List<OnlinePlaylist>>?,
    recommendations: SourceResult<List<RecommendationCard>>?,
    viewModel: MainViewModel,
    bottom: Dp,
    scrollState: LazyListState,
    onLogin: (MusicSourceId) -> Unit,
    onRefresh: () -> Unit,
    onManageLocal: () -> Unit,
    onOpen: (RecommendationCard) -> Unit,
) {
    val local = source == MusicSourceId.LOCAL
    val personalCards = if (local) remember(state.userLists) {
        state.userLists.rows("playlists").map { list ->
            val tracks = list.rows("tracks")
            val id = list.text("id")
            RecommendationCard("local:playlist:$id", source.id, RecommendationKind.Playlist,
                list.text("name"), "${tracks.size} 首曲目", playlistId = id)
        }
    } else remember(playlists) {
        playlists?.data.orEmpty().map { list ->
            RecommendationCard("${source.id}:playlist:${list.id}", source.id, RecommendationKind.Playlist,
                list.name, "${list.trackCount} 首曲目", list.coverUrl, list.id)
        }
    }
    val featuredCards = if (local) remember(state.userLists, state.tracks.size, state.scanning) {
        localRecommendationCards(state.userLists.rows("favorites").size, state.userLists.rows("history").size,
            state.tracks.size).map { if (it.kind == RecommendationKind.Scan && state.scanning) it.copy(subtitle = "正在扫描…") else it }
    } else recommendations?.data.orEmpty()
    val covers by viewModel.recommendationCovers.collectAsState()
    val localById = remember(local, state.tracks, state.playback.queue) {
        if (local) (state.playback.queue + state.tracks).associateBy { it.id } else emptyMap()
    }
    val tile: @Composable (RecommendationCard, Dp) -> Unit = { card, cardSize ->
        val localTracks = remember(card, state.userLists, state.tracks, localById) {
            if (local) localRecommendationTracks(card, state, localById) else emptyList()
        }
        val cover = card.coverUrl?.takeIf(String::isNotBlank) ?: covers[card.coverKey(accountRevision)]
        if (!local && card.coverUrl.isNullOrBlank()) {
            LaunchedEffect(card, accountRevision) { viewModel.prefetchRecommendationCover(card, accountRevision) }
        }
        RecommendationTile(card, cardSize, cover, localTracks) { onOpen(card) }
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val horizontalPadding = 16.dp
        val columnGap = 14.dp
        val cardSize = ((maxWidth - horizontalPadding * 2 - columnGap) / 2).coerceIn(136.dp, 180.dp)
        LazyColumn(
            state = scrollState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = 4.dp, bottom = bottom),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                val expired = playlists?.code in setOf(SourceErrorCode.UNAUTHENTICATED, SourceErrorCode.EXPIRED)
                val needsLogin = !local && (accountRevision == null || expired)
                LibrarySectionHeader(if (local) "本地歌单" else "自建歌单", Modifier.padding(horizontal = horizontalPadding)) {
                    when {
                        local -> GlassTextButton(onClick = onManageLocal) { Text("管理") }
                        needsLogin -> GlassTextButton(onClick = { onLogin(source) }) { Text("登录") }
                        else -> GlassTextButton(onClick = onRefresh, enabled = playlists != null) { Text("刷新") }
                    }
                }
                when {
                    state.loading -> LibraryMessage("正在读取曲库…", Modifier.padding(horizontal = horizontalPadding))
                    needsLogin -> {
                        Box(Modifier.padding(horizontal = horizontalPadding)) {
                            LibraryArtworkCard(
                                title = if (source == MusicSourceId.BILIBILI) "扫码登录查看收藏夹" else "扫码登录查看自建歌单",
                                subtitle = source.label, cover = null, monogram = "", edge = cardSize,
                                onClick = { onLogin(source) },
                            )
                        }
                    }
                    personalCards.isNotEmpty() -> LazyRow(
                        contentPadding = PaddingValues(horizontal = horizontalPadding),
                        horizontalArrangement = Arrangement.spacedBy(columnGap),
                    ) {
                        items(personalCards, key = { it.id }) { card -> tile(card, cardSize) }
                    }
                    else -> LibraryMessage(
                        when {
                            local -> "暂无本地歌单"
                            playlists == null -> "正在加载歌单…"
                            !playlists.ok -> playlists.message.ifBlank { "加载歌单失败，请刷新" }
                            else -> "暂无自建歌单"
                        },
                        Modifier.padding(horizontal = horizontalPadding),
                    )
                }
            }
            item {
                LibrarySectionHeader("每日推荐与精选", Modifier.padding(horizontal = horizontalPadding)) {
                    if (!local && recommendations?.ok == false) GlassTextButton(onClick = onRefresh) { Text("重试") }
                }
                if (featuredCards.isEmpty()) {
                    LibraryMessage(
                        when {
                            recommendations == null -> "正在加载推荐…"
                            !recommendations.ok -> recommendations.message.ifBlank { "加载推荐失败，请重试" }
                            else -> "暂无推荐"
                        },
                        Modifier.padding(horizontal = horizontalPadding),
                    )
                }
            }
            items(featuredCards.chunked(2), key = { it.first().id }) { cards ->
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = horizontalPadding),
                    horizontalArrangement = Arrangement.spacedBy(columnGap),
                ) {
                    cards.forEach { card ->
                        key(card.id) { tile(card, cardSize) }
                    }
                }
            }
        }
    }
}

@Composable
private fun LibrarySectionHeader(
    title: String,
    modifier: Modifier = Modifier,
    action: @Composable () -> Unit = {},
) {
    Row(modifier.fillMaxWidth().heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), color = LocalNckikTheme.current.fg,
            style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        action()
    }
}

@Composable
private fun LibraryMessage(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier.padding(vertical = 10.dp), color = LocalNckikTheme.current.ctl,
        style = MaterialTheme.typography.bodyMedium)
}

@Composable
private fun RecommendationTile(
    card: RecommendationCard,
    edge: Dp,
    cover: String?,
    tracks: List<LocalTrack>,
    onClick: () -> Unit,
) {
    val monogram = when (card.kind) {
        RecommendationKind.Daily -> "日"
        RecommendationKind.PrivateFm -> "FM"
        RecommendationKind.Popular -> "热"
        RecommendationKind.Highlights -> "集"
        RecommendationKind.Favorites -> "♥"
        RecommendationKind.History -> "近"
        RecommendationKind.LocalTracks -> "曲"
        RecommendationKind.Scan -> "扫"
        else -> card.title.take(1).ifBlank { "♪" }
    }
    LibraryArtworkCard(card.title, card.subtitle, cover, monogram, edge, tracks, onClick)
}

@Composable
private fun LibraryArtworkCard(
    title: String,
    subtitle: String,
    cover: String?,
    monogram: String,
    edge: Dp,
    tracks: List<LocalTrack> = emptyList(),
    onClick: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val shape = RoundedCornerShape(tokens.cardRadiusDp)
    Column(
        Modifier.wrapContentWidth(Alignment.Start, unbounded = true).width(edge)
            .clickable(role = Role.Button, onClick = onClick),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        RemoteCoverThumbnail(
            cover,
            Modifier.fillMaxWidth().aspectRatio(1f).glassSurface(shape, tokens.glassCardStrong)
                .background(Brush.linearGradient(listOf(tokens.ac.copy(alpha = .22f), tokens.ac.copy(alpha = .04f)))),
            tracks = tracks,
        ) {
            if (monogram.isEmpty()) Icon(NckikIcons.QrCode, null, Modifier.size(44.dp), tint = tokens.acInk)
            else Text(monogram, color = tokens.acInk, fontSize = 40.sp, fontWeight = FontWeight.SemiBold)
        }
        Column {
            Text(title, color = tokens.fg, style = MaterialTheme.typography.titleSmall,
                maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(subtitle, color = tokens.ctl, style = MaterialTheme.typography.bodySmall,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun MiniPlayerFrost(layer: GraphicsLayer?, navigationBottom: Dp, modifier: Modifier) {
    val base = LocalNckikTheme.current.base
    Box(
        modifier.fillMaxWidth().height(navigationBottom + miniPlayerHeight + miniPlayerBottom + 42.dp)
            .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
            .drawWithContent {
                drawContent()
                drawRect(Brush.verticalGradient(0f to Color.Transparent, .42f to Color.Black, 1f to Color.Black),
                    blendMode = BlendMode.DstIn)
            },
    ) {
        if (layer != null) {
            Canvas(Modifier.fillMaxSize().blur(20.dp)) {
                // 重绘列表底部的真实像素，再用遮罩让模糊区平滑过渡。
                translate(top = size.height - layer.size.height) { drawLayer(layer) }
            }
        }
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(
            0f to base.copy(alpha = 0f), .5f to base.copy(alpha = .66f), 1f to base.copy(alpha = .90f),
        )))
    }
}

@Composable
private fun FloatingMiniPlayer(
    playback: PlaybackUiState,
    backdrop: LiquidBackdrop?,
    modifier: Modifier,
    onExpand: () -> Unit,
    onPlayPause: () -> Unit,
    onNext: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val shape = RoundedCornerShape(tokens.cardRadiusDp)
    val cover = remember(playback.cover) { playback.cover?.asImageBitmap() }
    val expand by rememberUpdatedState(onExpand)
    val track = playback.currentTrack
    val progress = if (playback.durationSec > 0) {
        (playback.positionSec / playback.durationSec).toFloat().coerceIn(0f, 1f)
    } else 0f
    Box(
        modifier.fillMaxWidth().height(miniPlayerHeight)
            .then(if (tokens.isLiquidGlass) Modifier else Modifier.shadow(8.dp, shape, clip = false))
            .glassSurface(shape, tokens.glassSheet, elevated = true, backdrop = backdrop)
            .pointerInput(Unit) {
                val distanceThreshold = 36.dp.toPx()
                val flingThreshold = 680.dp.toPx()
                val flingDistance = 8.dp.toPx()
                val velocity = VelocityTracker()
                var distance = 0f
                detectVerticalDragGestures(
                    onDragStart = { distance = 0f; velocity.resetTracking() },
                    onVerticalDrag = { change, drag ->
                        distance += drag
                        velocity.addPosition(change.uptimeMillis, change.position)
                    },
                    onDragEnd = {
                        if (distance < -distanceThreshold ||
                            (distance < -flingDistance && velocity.calculateVelocity().y < -flingThreshold)
                        ) expand()
                    },
                )
            }
            .clickable(role = Role.Button, onClickLabel = "打开播放页", onClick = onExpand),
    ) {
        Box(Modifier.fillMaxWidth().height(2.dp).background(tokens.ac.copy(alpha = .17f)))
        Box(Modifier.fillMaxWidth(progress).height(2.dp).background(tokens.acInk))
        Row(
            Modifier.fillMaxSize().padding(start = 10.dp, end = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(46.dp).clip(RoundedCornerShape(tokens.thumbRadiusDp)).background(tokens.ac.copy(alpha = .16f)),
                contentAlignment = Alignment.Center,
            ) {
                if (cover != null) Image(cover, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                else Icon(NckikIcons.MusicNote, null, tint = tokens.acInk)
            }
            Column(Modifier.weight(1f)) {
                Text(track?.title?.ifBlank { "未知曲目" } ?: "播放页", fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold, color = tokens.fg, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(if (track == null) "未播放 · 轻点或上滑打开播放页" else track.artist.ifBlank { "未知艺人" },
                    fontSize = 12.sp, color = tokens.fg.copy(alpha = .70f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                val playing = playback.playWhenReady
                IconButton(onClick = onPlayPause, enabled = track != null) {
                    Icon(if (playing) NckikIcons.Pause else NckikIcons.Play, if (playing) "暂停" else "播放",
                        tint = if (track == null) tokens.ctl else tokens.fg)
                }
                IconButton(onClick = onNext, enabled = track != null) {
                    Icon(NckikIcons.SkipNext, "下一首", tint = if (track == null) tokens.ctl else tokens.fg)
                }
            }
        }
    }
}

private suspend fun <T> libraryRequest(request: suspend () -> SourceResult<T>): SourceResult<T> =
    withTimeoutOrNull(18_000) { request() }
        ?: SourceResult(false, code = SourceErrorCode.NETWORK, message = "请求超时，请重试")
