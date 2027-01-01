package com.nckik.music.ui

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.pager.PagerState
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import androidx.compose.animation.core.snap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import com.nckik.music.ui.components.GlassSwitch
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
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
import com.nckik.music.ui.components.GlassCircleButton
import com.nckik.music.ui.components.GlassLevel
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.components.LiquidBackdrop
import com.nckik.music.ui.components.RemoteCoverThumbnail
import com.nckik.music.ui.components.shouldExpandMiniPlayer
import com.nckik.music.ui.components.ScrollEdgeBlur
import com.nckik.music.ui.components.glassSurface
import com.nckik.music.ui.components.interactiveGlass
import com.nckik.music.ui.components.rememberGlassBackdrop
import com.nckik.music.ui.sheets.AddToPlaylistDialog
import com.nckik.music.ui.sheets.LibraryTrackRow
import com.nckik.music.ui.sheets.PlayAllButton
import androidx.compose.foundation.layout.offset
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.MiniPlayerMetrics
import com.nckik.music.ui.theme.NckikIcons
import com.nckik.music.ui.theme.NckikSpacing
import java.time.LocalTime
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

internal fun LocalTrack.canEnterPlaylist() = isOnline || (playable && uri.isNotBlank())

internal val librarySources = listOf(MusicSourceId.NETEASE, MusicSourceId.QQ, MusicSourceId.BILIBILI, MusicSourceId.LOCAL)
private val sourceLabels = listOf("网易云", "QQ 音乐", "哔哩哔哩", "本地")
private val sourceIcons = listOf(NckikIcons.SourceCloud, NckikIcons.SourceMusic, NckikIcons.SourceVideo, NckikIcons.SourceLibrary)

private data class LibraryPageKey(val source: MusicSourceId, val loginRevision: Long?, val refresh: Int)

@Composable
internal fun LibraryHomeScreen(
    state: MainUiState,
    viewModel: MainViewModel,
    onStats: () -> Unit,
    onSettings: () -> Unit,
    onLogin: (MusicSourceId) -> Unit,
    onScan: () -> Unit,
    onManageLocal: () -> Unit,
    onExpand: () -> Unit,
    split: Boolean = false,
) {
    com.nckik.music.ui.theme.GlassRegion("library") {
        val tokens = LocalNckikTheme.current
        val focus = LocalFocusManager.current
        val accountPage = librarySources.indexOf(state.accounts.selectedSource()).let { if (it < 0) librarySources.lastIndex else it }
        val pager = rememberPagerState(initialPage = accountPage) { librarySources.size }
        val activeSource = librarySources[pager.currentPage]
        val scrollStates = librarySources.map { source -> key(source) { rememberLazyListState() } }
        var multi by rememberSaveable { mutableStateOf(false) }
        val chosen = librarySources.filter { it != MusicSourceId.LOCAL && it.id in state.settings.searchSources }.toSet()
        var draft by rememberSaveable { mutableStateOf("") }
        var submitted by rememberSaveable { mutableStateOf("") }
        var searchedSource by rememberSaveable { mutableStateOf<MusicSourceId?>(null) }
        var searchRevision by rememberSaveable { mutableIntStateOf(0) }
        // 搜索结果只保留在本次浏览中。账号切换时丢弃结果、取消选中并关闭旧账号的专辑。
        val accounts = state.accounts.profiles.mapValues { (_, p) -> Triple(p.uid, p.loggedIn, p.updatedAtMs) }
        var previousAccounts by remember { mutableStateOf(accounts) }
        val accountChanged = previousAccounts != accounts && !state.loading
        LaunchedEffect(accounts, state.loading) {
            if (!state.loading) {
                if (accountChanged && draft.isNotBlank()) {
                    viewModel.albumRequest.value = null
                    submitted = ""
                    searchedSource = null
                    searchRevision++
                }
                previousAccounts = accounts
            }
        }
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
        val browsing = remember(draft.trim(), searchRevision, accounts, multi, chosen) { SearchBrowseState() }
        val searchStates = key(draft.trim(), searchRevision, accounts) { librarySources.map { rememberLazyListState() } }
        val activeList = if (draft.isBlank()) scrollStates[pager.currentPage] else searchStates[pager.currentPage]
        val navigationBottom = with(LocalDensity.current) { WindowInsets.navigationBars.getBottom(this).toDp() }
        val searching = WindowInsets.ime.getBottom(LocalDensity.current) > 0
        val configuration = androidx.compose.ui.platform.LocalConfiguration.current
        val compact = configuration.screenHeightDp < 520 && configuration.screenWidthDp >= 520
        val controlsHeight = when {
            split && multi -> 0.dp
            split -> MiniPlayerMetrics.sourceHeight + MiniPlayerMetrics.safeGap
            compact || multi -> MiniPlayerMetrics.height + MiniPlayerMetrics.safeGap
            else -> MiniPlayerMetrics.stackHeight
        }
        val bottomPadding = NckikSpacing.section + if (searching) 0.dp else navigationBottom + controlsHeight
        val listBackdrop = rememberGlassBackdrop()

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
            Column(Modifier.fillMaxSize().imePadding()
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
                val searchBar: @Composable (Modifier) -> Unit = { modifier ->
                    LibrarySearchBar(
                        source = activeSource,
                        query = draft,
                        onChange = { draft = it.take(240); if (multi) submitted = ""; if (draft.isBlank()) multi = false },
                        multi = multi,
                        onSubmit = submit,
                        onClear = {
                            multi = false
                            draft = ""
                            submitted = ""
                            searchedSource = null
                            focus.clearFocus()
                        },
                        modifier = modifier,
                    )
                }
                if (compact) {
                    Row(
                        Modifier.padding(horizontal = NckikSpacing.page),
                        horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        searchBar(Modifier.weight(1f))
                        GlassCircleButton(NckikIcons.BarChart, "听歌统计", onStats, tokens.fg)
                        GlassCircleButton(NckikIcons.Settings, "设置", onSettings, tokens.fg)
                    }
                } else {
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = NckikSpacing.page, vertical = NckikSpacing.xs),
                        horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(greeting, Modifier.weight(1f), style = MaterialTheme.typography.headlineLarge, color = tokens.fg)
                        GlassCircleButton(NckikIcons.BarChart, "听歌统计", onStats, tokens.fg)
                        GlassCircleButton(NckikIcons.Settings, "设置", onSettings, tokens.fg)
                    }
                    searchBar(Modifier.fillMaxWidth().padding(horizontal = NckikSpacing.page))
                }
                if (draft.isNotBlank()) {
                    LibrarySectionHeader("搜索结果", Modifier.padding(horizontal = NckikSpacing.page)) {
                        GlassSwitch(multi, { enabled ->
                            multi = enabled
                            submit()
                        }, Modifier.semantics { contentDescription = "聚合搜索" })
                    }
                }
                if (multi) {
                    key(browsing) {
                        MultiResults(chosen, submitted.takeUnless { accountChanged || state.loading }.orEmpty(),
                            bottomPadding, viewModel, onLogin, browsing)
                    }
                } else ScrollEdgeBlur(
                    activeList, Modifier.weight(1f).fillMaxWidth(),
                    backdrop = listBackdrop,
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
                            val requested = submitted.takeIf { !accountChanged && !state.loading && searchedSource == source && it == query }.orEmpty()
                            LibrarySearchResults(source, query, requested, browsing, state.tracks,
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
                            if (source == MusicSourceId.LOCAL) {
                                LocalLibraryViews(state, viewModel, bottomPadding, onScan, onManageLocal, onLogin) {
                                    LibrarySourcePage(source, null, state, null, null, viewModel,
                                        bottomPadding, scrollStates[page], onLogin, {}, onManageLocal,
                                        onOpen = { if (it.kind == RecommendationKind.Scan) onScan() else viewModel.openRecommendation(it) })
                                }
                            } else LibrarySourcePage(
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
            if (!searching) {
                val controls = Modifier.align(Alignment.BottomCenter).navigationBarsPadding()
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
                    .padding(horizontal = NckikSpacing.md).padding(bottom = MiniPlayerMetrics.safeGap)
                val mini: @Composable () -> Unit = {
                    FloatingMiniPlayer(
                        playback = state.playback,
                        backdrop = listBackdrop,
                        onExpand = { focus.clearFocus(); onExpand() },
                        onPlayPause = viewModel::togglePlayPause,
                        onNext = viewModel::skipNext,
                    )
                }
                if (split) {
                    if (!multi) Box(controls) { FloatingSourceBar(pager, listBackdrop) { focus.clearFocus() } }
                } else if (multi) {
                    // 多源模式没有单源分页器，底部只保留播放栏。
                    Box(controls) { mini() }
                } else if (compact) {
                    Row(controls, horizontalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
                        verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { mini() }
                        Box(Modifier.weight(1f)) { FloatingSourceBar(pager, listBackdrop) { focus.clearFocus() } }
                    }
                } else Column(controls, verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                    mini()
                    FloatingSourceBar(pager, listBackdrop) { focus.clearFocus() }
                }
            }
        }
    }
}

// 只在字形周围补足对比度，让两个胶囊的中部保持通透。
@Composable
private fun dockShadow(): Shadow? {
    val tokens = LocalNckikTheme.current
    if (!tokens.isLiquidGlass || tokens.lowMotion) return null
    return with(LocalDensity.current) {
        Shadow(tokens.base.copy(alpha = .75f), Offset(0f, .5.dp.toPx()), 2.dp.toPx())
    }
}

internal fun sourcePosition(page: Int, offset: Float) =
    (page + offset).coerceIn(0f, sourceLabels.lastIndex.toFloat())

internal fun sourceWeight(position: Float, index: Int) = 1f - abs(position - index).coerceIn(0f, 1f)

@Composable
private fun FloatingSourceBar(pager: PagerState, backdrop: LiquidBackdrop?, clearFocus: () -> Unit) {
    com.nckik.music.ui.theme.GlassRegion("dock") {
        val tokens = LocalNckikTheme.current
        val shape = tokens.capsuleShape
        val scope = rememberCoroutineScope()
        val haptic = LocalHapticFeedback.current
        var direct by remember { mutableStateOf<Float?>(null) }
        var dragging by remember { mutableStateOf(false) }
        var motion by remember { mutableStateOf<Job?>(null) }
        val release by rememberUpdatedState<(Int) -> Unit> { target ->
            clearFocus()
            val start = direct ?: sourcePosition(pager.currentPage, pager.currentPageOffsetFraction)
            dragging = false
            motion?.cancel()
            motion = scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
                val curve = if (tokens.lowMotion) snap<Float>() else spring(dampingRatio = .86f, stiffness = 480f)
                coroutineScope {
                    launch {
                        animate(start, target.toFloat(), animationSpec = curve) { value, _ ->
                            direct = sourcePosition(0, value)
                        }
                    }
                    launch {
                        if (tokens.lowMotion) pager.scrollToPage(target)
                        else pager.animateScrollToPage(target, animationSpec = curve)
                    }
                }
            }.also { job -> job.invokeOnCompletion { if (motion === job && !dragging) direct = null } }
            motion?.start()
        }
        val lift by animateFloatAsState(if (dragging) 1f else 0f,
            if (tokens.lowMotion) snap() else spring(.72f, 560f), label = "玻璃按压")
        BoxWithConstraints(
            Modifier.fillMaxWidth().height(MiniPlayerMetrics.sourceHeight)
                .glassSurface(shape, level = GlassLevel.Floating, backdrop = backdrop)
                .padding(NckikSpacing.xxs).selectableGroup()
                .pointerInput(pager, haptic) {
                    fun rawSlot(x: Float) = x * sourceLabels.size / size.width - .5f
                    var grabOffset = 0f
                    detectHorizontalDragGestures(
                        onDragStart = {
                            dragging = true
                            motion?.cancel()
                            val cur = direct ?: sourcePosition(pager.currentPage, pager.currentPageOffsetFraction)
                            val pointerSlot = rawSlot(it.x)
                            // 起手落在当前焦点框内部时保留相对抓握偏移，避免拖动开始瞬间发生跳变。
                            grabOffset = if (abs(pointerSlot - cur) <= .55f) cur - pointerSlot else 0f
                            direct = sourcePosition(0, pointerSlot + grabOffset)
                        },
                        onDragCancel = { dragging = false; direct = null },
                        onDragEnd = { direct?.let { release(it.roundToInt()) } },
                    ) { change, _ ->
                        change.consume()
                        val next = sourcePosition(0, rawSlot(change.position.x) + grabOffset)
                        if (next.roundToInt() != direct?.roundToInt()) {
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        }
                        direct = next
                    }
                },
        ) {
            val slotWidth = maxWidth / sourceLabels.size
            val position = direct ?: sourcePosition(pager.currentPage, pager.currentPageOffsetFraction)
            val rimTint = if (tokens.isDark) Color.White else tokens.fg
            val light = rimTint.copy(alpha = (if (tokens.isDark) .36f else .22f) + lift * .20f)
            val rim = if (tokens.isLiquidGlass) Brush.linearGradient(listOf(light, Color.Transparent, light.copy(.23f)))
                else Brush.verticalGradient(listOf(light, Color.Transparent))
            // 让布局坐标跟随手势和松手动画，透镜始终从当前位置读取列表的实时绘制节点。
            val liveLens = tokens.isLiquidGlass && !tokens.lowMotion && backdrop != null &&
                android.os.Build.VERSION.SDK_INT >= 31
            Box(Modifier.width(slotWidth).fillMaxHeight()
                .offset {
                    val livePosition = direct ?: sourcePosition(pager.currentPage, pager.currentPageOffsetFraction)
                    IntOffset((slotWidth.toPx() * livePosition).roundToInt(), (-1.5.dp.toPx() * lift).roundToInt())
                }
                .graphicsLayer {
                    scaleX = 1f + .05f * lift
                    scaleY = 1f + .055f * lift
                }.then(
                if (liveLens)
                    Modifier.glassSurface(shape, Color.Transparent, level = GlassLevel.Control, backdrop = backdrop)
                else Modifier
            ).clip(shape).background(tokens.panel.copy(alpha = when {
                liveLens -> .10f - lift * .06f
                tokens.isLiquidGlass -> .24f
                else -> .82f
            }))
                // 实时透镜已有轮廓高光，避免第二道描边与主题色带叠加。
                .then(if (liveLens) Modifier else Modifier
                    .background(Brush.verticalGradient(listOf(Color.White.copy(if (tokens.isDark) .08f else .22f), Color.Transparent)))
                    .border(.8.dp, rim, shape)))
            Row(Modifier.fillMaxSize()) {
                sourceLabels.forEachIndexed { index, label ->
                    val weight = sourceWeight(position, index)
                    val ink = lerp(tokens.fg.copy(alpha = .94f), if (liveLens) tokens.fg else tokens.acInk, weight)
                    Column(
                        Modifier.weight(1f).fillMaxHeight().clip(shape)
                            .selectable(position.roundToInt() == index, remember { MutableInteractionSource() },
                                indication = null, role = Role.Tab) { release(index) },
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Icon(sourceIcons[index], null, Modifier.size(22.dp), tint = ink)
                        Text(label, color = ink, style = MaterialTheme.typography.labelSmall.copy(shadow = dockShadow()),
                            fontWeight = if (weight > .5f) FontWeight.SemiBold else FontWeight.Medium,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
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
    multi: Boolean,
    source: MusicSourceId,
    query: String,
    onChange: (String) -> Unit,
    onSubmit: () -> Unit,
    onClear: () -> Unit,
    modifier: Modifier,
) {
    val tokens = LocalNckikTheme.current
    val shape = tokens.searchShape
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
                Modifier.fillMaxWidth().glassSurface(shape, level = GlassLevel.Control).heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onSubmit) { Icon(NckikIcons.Search, "搜索", tint = tokens.ctl) }
                Box(Modifier.weight(1f)) {
                    if (query.isEmpty()) {
                        Text(if (multi) "搜索歌曲…" else "搜索 ${source.label} 歌曲…", style = MaterialTheme.typography.bodyMedium, color = tokens.ctl)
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

// 身份包含来源与源内行号，同一首歌出现在不同位置时只标记用户打开的那一行。
internal data class SearchRow(val source: MusicSourceId, val row: Int, val id: String)

internal class SearchBrowseState {
    val responses = mutableStateMapOf<MusicSourceId, SourceResult<List<LocalTrack>>>()
    val limits = mutableStateMapOf<MusicSourceId, Int>()
    var selected by mutableStateOf<SearchRow?>(null)
    var returning by mutableStateOf(false)

    suspend fun load(source: MusicSourceId, request: suspend () -> SourceResult<List<LocalTrack>>) {
        if (source in responses) return
        responses[source] = try {
            libraryRequest(request)
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            SourceResult(false, code = SourceErrorCode.NETWORK, message = "搜索失败，请重试")
        }
    }

    suspend fun search(model: MainViewModel, source: MusicSourceId, query: String, limit: Int) = load(source) {
        val result = model.sourceRegistry.search(source, query, limit = limit)
        SourceResult(result.ok, result.data?.map { it.toPlayableTrack() }, result.code, result.message)
    }

    fun position(sources: List<MusicSourceId>): Int? {
        val target = selected ?: return null
        var index = 0
        for (source in sources) {
            val result = responses[source]
            val size = if (result?.ok == true) result.data.orEmpty().size else 0
            val limit = limits[source] ?: 5
            index++ // 分组标题
            if (source == target.source) {
                return (index + target.row).takeIf {
                    target.row < limit && result?.data?.getOrNull(target.row)?.id == target.id
                }
            }
            index += minOf(size, limit).coerceAtLeast(1)
            if (size > limit) index++
        }
        return null
    }

    fun openAlbum(source: MusicSourceId, row: Int, track: LocalTrack, model: MainViewModel) {
        selected = SearchRow(source, row, track.id)
        returning = true
        model.albumRequest.value = MainViewModel.AlbumRequest(track, responses[source]?.data.orEmpty())
    }
}

// 旋转后视口可能变矮，仅在选中行不再完整可见时调整位置。
@Composable
private fun RestoreSearchRow(state: LazyListState, browsing: SearchBrowseState, model: MainViewModel, index: Int?) {
    if (!browsing.returning || index == null) return
    val album by model.albumRequest.collectAsState()
    LaunchedEffect(album, index) {
        if (album != null) return@LaunchedEffect
        val layout = state.layoutInfo
        if (layout.visibleItemsInfo.none { it.index == index && it.offset >= 0 &&
                it.offset + it.size <= layout.viewportEndOffset - layout.afterContentPadding }) {
            state.scrollToItem(index)
        }
        browsing.returning = false
    }
}

@Composable
internal fun MultiResults(
    chosen: Set<MusicSourceId>, query: String, bottom: Dp, model: MainViewModel,
    onLogin: (MusicSourceId) -> Unit, browsing: SearchBrowseState,
) {
    val responses = browsing.responses
    val retries = remember { mutableStateMapOf<MusicSourceId, Int>() }
    val limits = browsing.limits
    var adding by remember { mutableStateOf<LocalTrack?>(null) }
    val sources = librarySources.filter { it in chosen }
    val listState = rememberLazyListState()
    RestoreSearchRow(listState, browsing, model, browsing.position(sources))
    // 请求独立于列表可见范围，滚动不会重发关键词。
    if (query.isNotEmpty() && sources.isNotEmpty()) sources.forEach { source ->
        LaunchedEffect(source, retries[source], query) {
            browsing.search(model, source, query, 40)
        }
    }
    LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(
        start = NckikSpacing.page, end = NckikSpacing.page, bottom = bottom,
    )) {
        if (query.isBlank() || sources.isEmpty()) {
            item { LibraryMessage(if (sources.isEmpty()) "请在设置 → 曲库中选择搜索音源" else "按搜索键查看结果") }
        } else sources.forEach { source ->
            val response = responses[source]
            val tracks = response?.data.orEmpty()
            val limit = limits[source] ?: 5
            item(key = "header:${source.id}") { LibrarySectionHeader(source.label) }
            when {
                response == null -> item { LibraryMessage("正在搜索…") }
                !response.ok -> item {
                    LibraryMessage(response.message.ifBlank { "搜索失败" })
                    if (response.code in setOf(SourceErrorCode.UNAUTHENTICATED, SourceErrorCode.EXPIRED)) {
                        GlassTextButton(onClick = { onLogin(source) }) { Text("登录 ${source.label}") }
                    }
                    GlassTextButton(onClick = {
                        responses.remove(source)
                        retries[source] = (retries[source] ?: 0) + 1
                    }) { Text("重试 ${source.label}") }
                }
                tracks.isEmpty() -> item { LibraryMessage("未找到匹配的曲目") }
                else -> {
                    val queue = tracks.filter { it.playable }.map { it.copy(sourceLocked = true) }
                    var nextPosition = 0
                    val positions = tracks.map { if (it.playable) nextPosition++ else -1 }
                    items(minOf(tracks.size, limit), key = { "${source.id}:$it:${tracks[it].id}" }) { row ->
                        val track = tracks[row]
                        val index = positions[row]
                        LibraryTrackRow(track, enabled = index >= 0,
                            current = browsing.selected == SearchRow(source, row, track.id),
                            onAlbum = { browsing.openAlbum(source, row, track.copy(sourceLocked = true), model) },
                            onScanGain = { model.scanLoudness(listOf(track)) },
                            onEdit = { model.editTags(listOf(track)) }, onArtist = { model.showArtist(track) },
                            onAddToPlaylist = { adding = track }) {
                            if (index >= 0) model.playTrackInQueue(queue, index, fromDiscovery = true)
                        }
                    }
                    if (tracks.size > limit) item {
                        GlassTextButton(onClick = { limits[source] = limit + 10 }) { Text("展开更多 · ${source.label}") }
                    }
                }
            }
        }
    }
    adding?.let { AddToPlaylistDialog(it, model, onLogin, onDismiss = { adding = null }) }
}

@Composable
private fun LibrarySearchResults(
    source: MusicSourceId,
    query: String,
    submitted: String,
    browsing: SearchBrowseState,
    localTracks: List<LocalTrack>,
    bottom: Dp,
    scrollState: LazyListState,
    viewModel: MainViewModel,
    onLogin: (MusicSourceId) -> Unit,
) {
    var addingTrack by remember { mutableStateOf<LocalTrack?>(null) }
    // 翻页后返回或从详情返回时复用本次结果，避免再次向平台发送关键词。
    LaunchedEffect(browsing, source, submitted) {
        if (source != MusicSourceId.LOCAL && submitted.isNotEmpty()) {
            browsing.search(viewModel, source, submitted, 30)
        }
    }
    val result = browsing.responses[source].takeIf { submitted.isNotEmpty() }
    val local = source == MusicSourceId.LOCAL
    val tracks = if (local) {
        var matches by remember(localTracks, query) { mutableStateOf(emptyList<LocalTrack>()) }
        LaunchedEffect(localTracks, query) {
            matches = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
                localSearch(localTracks, query)
            }
        }
        matches
    } else result?.data.orEmpty()
    val playable = remember(tracks) { viewModel.playablePlaylist(tracks) }
    val indices = remember(tracks) {
        var next = 0
        IntArray(tracks.size) { if (tracks[it].canEnterPlaylist()) next++ else -1 }
    }
    val selected = browsing.selected
    if (selected?.source == source && tracks.getOrNull(selected.row)?.id == selected.id) {
        RestoreSearchRow(scrollState, browsing, viewModel, selected.row + 1)
    }
    val response = result
    val message = when {
        !local && submitted.isEmpty() -> "按搜索键查看结果"
        !local && response == null -> "正在搜索…"
        response?.ok == false -> response.message.ifBlank { "搜索失败，请重试" }
        tracks.isEmpty() -> "未找到匹配的曲目"
        else -> null
    }
    LazyColumn(
        Modifier.fillMaxSize(), state = scrollState,
        contentPadding = PaddingValues(start = NckikSpacing.page, end = NckikSpacing.page, top = NckikSpacing.sm, bottom = bottom),
    ) {
        item {
            PlayAllButton(playable.size, enabled = playable.isNotEmpty()) { viewModel.playAll(playable) }
        }
        if (message != null) item { LibraryMessage(message) }
        if (response?.code in setOf(SourceErrorCode.UNAUTHENTICATED, SourceErrorCode.EXPIRED)) {
            item { GlassTextButton(onClick = { onLogin(source) }) { Text("登录") } }
        }
        itemsIndexed(tracks, key = { row, track -> "${source.id}:$row:${track.id}" }) { row, track ->
            val index = indices[row].takeIf { it >= 0 }
            LibraryTrackRow(track, enabled = index != null, current = browsing.selected == SearchRow(source, row, track.id),
                onAlbum = { browsing.openAlbum(source, row, track, viewModel) }, onScanGain = { viewModel.scanLoudness(listOf(track)) }, onEdit = { viewModel.editTags(listOf(track)) }, onArtist = { viewModel.showArtist(track) }, onAddToPlaylist = { addingTrack = track }) {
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
        val horizontalPadding = NckikSpacing.page
        val columnGap = NckikSpacing.md
        // 折叠屏、平板或横屏时自动扩展至 3~4 列，手机竖屏保持 2 列。
        val availableWidth = (maxWidth - horizontalPadding * 2).coerceAtLeast(1.dp)
        val columns = when {
            availableWidth >= 820.dp -> 4
            availableWidth >= 560.dp -> 3
            else -> 2
        }
        val cardSize = ((availableWidth - columnGap * (columns - 1)) / columns).coerceIn(1.dp, 220.dp)
        LazyColumn(
            state = scrollState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = NckikSpacing.sm, bottom = bottom),
            verticalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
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
                LibrarySectionHeader("每日推荐与精选", Modifier.padding(horizontal = horizontalPadding)
                    .padding(top = NckikSpacing.section - NckikSpacing.sm)) {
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
            items(featuredCards.chunked(columns), key = { it.first().id }) { cards ->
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
    Row(modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), color = LocalNckikTheme.current.fg,
            style = MaterialTheme.typography.headlineSmall)
        action()
    }
}

@Composable
private fun LibraryMessage(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier.fillMaxWidth().padding(vertical = NckikSpacing.section), color = LocalNckikTheme.current.ctl,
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
internal fun LibraryArtworkCard(
    title: String,
    subtitle: String,
    cover: String?,
    monogram: String,
    edge: Dp,
    tracks: List<LocalTrack> = emptyList(),
    onClick: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val shape = tokens.cardShape
    Column(
        Modifier.wrapContentWidth(Alignment.Start, unbounded = true).width(edge)
            .clickable(role = Role.Button, onClick = onClick),
        verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
    ) {
        RemoteCoverThumbnail(
            cover,
            // 列表网格卡片用细轮廓替代每项独立硬件投影，避免滚动时产生过多 RenderNode 阴影通道。
            Modifier.fillMaxWidth().aspectRatio(1f).clip(shape)
                .border(.5.dp, tokens.fg.copy(alpha = if (tokens.isDark) .09f else .07f), shape),
            tracks = tracks,
        ) {
            Box(
                Modifier.fillMaxSize().background(tokens.glassCard)
                    .background(Brush.linearGradient(listOf(tokens.ac.copy(alpha = .28f), tokens.ac.copy(alpha = .04f)))),
                contentAlignment = Alignment.Center,
            ) {
                when (monogram) {
                    "" -> Icon(NckikIcons.QrCode, null, Modifier.size(44.dp), tint = tokens.acInk)
                    "♥" -> Icon(NckikIcons.HeartFilled, null, Modifier.size(56.dp), tint = tokens.acInk)
                    else -> Text(monogram, color = tokens.acInk, fontSize = 40.sp, fontWeight = FontWeight.SemiBold)
                }
            }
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
private fun FloatingMiniPlayer(
    playback: PlaybackUiState,
    backdrop: LiquidBackdrop?,
    onExpand: () -> Unit,
    onPlayPause: () -> Unit,
    onNext: () -> Unit,
) {
    com.nckik.music.ui.theme.GlassRegion("dock") {
        val tokens = LocalNckikTheme.current
        val shape = if (tokens.isLiquidGlass) tokens.capsuleShape else tokens.miniPlayerShape
        val source = remember { MutableInteractionSource() }
        val cover = remember(playback.cover) { playback.cover?.asImageBitmap() }
        val expand by rememberUpdatedState(onExpand)
        val track = playback.currentTrack
        val progress = if (playback.durationSec > 0) {
            (playback.positionSec / playback.durationSec).toFloat().coerceIn(0f, 1f)
        } else 0f
        Box(
            Modifier.fillMaxWidth().height(MiniPlayerMetrics.height)
                .interactiveGlass(shape, source)
                .glassSurface(shape, level = GlassLevel.Floating, backdrop = backdrop)
                .pointerInput(Unit) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                        val velocity = VelocityTracker()
                        velocity.addPosition(down.uptimeMillis, Offset.Zero)
                        val slop = viewConfiguration.touchSlop
                        var total = Offset.Zero
                        var intercepted = false
                        var multiTouch = false
                        var released = false
                        while (true) {
                            // 在 Initial 阶段监听：位移未超过 touchSlop 时完全放行点击和按钮；
                            // 一旦超过 touchSlop 或多指触控则消费移动与抬手，彻底阻止 clickable 误触发打开播放页。
                            val event = awaitPointerEvent(PointerEventPass.Initial)
                            if (event.changes.size > 1) {
                                multiTouch = true
                                intercepted = true
                            }
                            if (event.changes.none { it.pressed }) {
                                val change = event.changes.firstOrNull { it.id == down.id }
                                if (intercepted) event.changes.forEach { it.consume() }
                                if (change != null && !multiTouch) released = true
                                break
                            }
                            val change = event.changes.firstOrNull { it.id == down.id }
                            if (change == null) {
                                multiTouch = true
                                intercepted = true
                                event.changes.forEach { it.consume() }
                                continue
                            }
                            if (change.isConsumed) return@awaitEachGesture
                            val delta = change.positionChange()
                            total += delta
                            velocity.addPosition(change.uptimeMillis, total)
                            if (!intercepted && total.getDistance() > slop) {
                                intercepted = true
                            }
                            if (intercepted) {
                                event.changes.forEach { it.consume() }
                            }
                        }
                        if (released && intercepted && !multiTouch &&
                            shouldExpandMiniPlayer(total.x, total.y, velocity.calculateVelocity().y, density)
                        ) expand()
                    }
                }
                .clickable(source, indication = null, role = Role.Button, onClickLabel = "打开播放页", onClick = onExpand),
        ) {
            Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                .padding(horizontal = tokens.miniPlayerRadiusDp).padding(bottom = MiniPlayerMetrics.progress)
                .height(MiniPlayerMetrics.progress).clip(tokens.capsuleShape).background(tokens.fg.copy(alpha = .13f))) {
                Box(Modifier.fillMaxWidth(progress).height(MiniPlayerMetrics.progress).background(tokens.acInk, tokens.capsuleShape))
            }
            Row(
                Modifier.fillMaxSize().padding(start = MiniPlayerMetrics.inset, end = NckikSpacing.xxs),
                horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    Modifier.size(MiniPlayerMetrics.cover)
                        .clip(tokens.concentricShape(tokens.miniPlayerRadiusDp, MiniPlayerMetrics.inset))
                        .background(tokens.ac.copy(alpha = .16f)),
                    contentAlignment = Alignment.Center,
                ) {
                    if (cover != null) Image(cover, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                    else Icon(NckikIcons.MusicNote, null, tint = tokens.acInk)
                }
                Column(Modifier.weight(1f)) {
                    Text(track?.title?.ifBlank { "未知曲目" } ?: "未播放", style = MaterialTheme.typography.titleSmall.copy(shadow = dockShadow()),
                        fontWeight = FontWeight.SemiBold, color = tokens.fg, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(if (track == null) "上滑打开播放页" else track.artist.ifBlank { "未知艺人" },
                        style = MaterialTheme.typography.labelMedium.copy(shadow = dockShadow()), color = tokens.fg.copy(alpha = .82f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val playing = playback.playWhenReady
                    IconButton(onClick = onPlayPause, enabled = track != null, modifier = Modifier.size(48.dp).interactiveGlass(tokens.capsuleShape, enabled = tokens.isLiquidGlass && track != null)) {
                        Icon(if (playing) NckikIcons.Pause else NckikIcons.Play, if (playing) "暂停" else "播放",
                            tint = if (track == null) tokens.ctl else tokens.fg)
                    }
                    IconButton(onClick = onNext, enabled = track != null, modifier = Modifier.size(48.dp)) {
                        Icon(NckikIcons.SkipNext, "下一首", tint = if (track == null) tokens.ctl else tokens.fg)
                    }
                }
            }
        }
    }
}

private suspend fun <T> libraryRequest(request: suspend () -> SourceResult<T>): SourceResult<T> =
    withTimeoutOrNull(18_000) { request() }
        ?: SourceResult(false, code = SourceErrorCode.NETWORK, message = "请求超时，请重试")
