package com.nckik.music.ui

import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp as lerpColor
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.unit.sp
import com.nckik.music.audio.AudioOutputDevice
import com.nckik.music.audio.AudioOutputHelper
import com.nckik.music.audio.AudioOutputKind
import com.nckik.music.audio.PlaybackUiState
import com.nckik.music.audio.RhythmFrame
import com.nckik.music.audio.formatLyricOffsetLabel
import com.nckik.music.data.AppSettingsState
import com.nckik.music.data.LocalTrack
import com.nckik.music.storage.AccountsDisplayState
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.components.AccountAvatar
import com.nckik.music.ui.components.GlassButton
import com.nckik.music.ui.components.GlassCircleButton
import com.nckik.music.ui.components.GlassDropdownMenu
import com.nckik.music.ui.components.GlassDropdownMenuItem
import com.nckik.music.ui.components.GlassOutlinedButton
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.components.LyricsStream
import com.nckik.music.ui.components.PlayerBackdrop
import com.nckik.music.ui.components.PlayerTimeline
import com.nckik.music.ui.components.RhythmCoverHalo
import com.nckik.music.ui.components.interactiveGlass
import com.nckik.music.ui.sheets.AddToPlaylistDialog
import com.nckik.music.ui.sheets.AppUpdateActions
import com.nckik.music.ui.sheets.LanTransferSheet
import com.nckik.music.ui.sheets.LibraryQueueSheet
import com.nckik.music.ui.sheets.LyricMatchSheet
import com.nckik.music.ui.sheets.PeqSheet
import com.nckik.music.ui.sheets.OutputDeviceSheet
import com.nckik.music.ui.sheets.PlaylistDetailSheet
import com.nckik.music.ui.sheets.QrLoginDialog
import com.nckik.music.ui.sheets.SettingsActions
import com.nckik.music.ui.sheets.SettingsSheet
import com.nckik.music.ui.sheets.SleepTimerSheet
import com.nckik.music.ui.sheets.SourceAccountSheet
import com.nckik.music.ui.sheets.StatsReportSheet
import com.nckik.music.ui.sheets.WebLoginPlatform
import com.nckik.music.ui.sheets.WebViewLoginDialog
import com.nckik.music.ui.sheets.countdownLabel
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons
import com.nckik.music.ui.theme.NckikMotion
import com.nckik.music.ui.theme.NckikSpacing
import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private enum class StageOverlay { PeqSettings, PeqOutput, Queue, Settings, StatsReport, LanTransfer, Navidrome, WebDav, Output, SourceAccount, SleepTimer }

@Composable
fun PlayerStageScreen(
    state: MainUiState,
    rhythmFrame: () -> RhythmFrame,
    viewModel: MainViewModel,
    settingsActions: SettingsActions,
) {
    val tokens = LocalNckikTheme.current
    val playback = state.playback
    val track = playback.currentTrack
    val lowMotion = state.settings.lowMotion
    val darkBackdrop = tokens.base.luminance() <= .179f
    val ink = if (darkBackdrop) Color.White else Color.Black
    val authorizeGain = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult(),
    ) { viewModel.resolveGainRequest(it.resultCode == android.app.Activity.RESULT_OK) }
    LaunchedEffect(viewModel) {
        viewModel.gainRequests.collect { sender ->
            runCatching { authorizeGain.launch(androidx.activity.result.IntentSenderRequest.Builder(sender).build()) }
                .onFailure { viewModel.resolveGainRequest(false) }
        }
    }
    val customBackdrop by viewModel.customBackdropBitmap.collectAsState()
    val cover = remember(playback.cover) { playback.cover?.asImageBitmap() }
    val favorite = remember(state.userLists, track?.id) {
        track != null && state.userLists.rows("favorites").any { it.text("id") == track.id }
    }
    val onFavorite: () -> Unit = { if (track != null) viewModel.toggleFavorite(track) }
    val pager = rememberPagerState { 2 }
    val scope = rememberCoroutineScope()
    val returnToPlayer: () -> Unit = {
        scope.launch {
            if (lowMotion) pager.animateScrollToPage(0, animationSpec = snap())
            else pager.animateScrollToPage(0)
        }
    }

    var overlay by rememberSaveable { mutableStateOf<StageOverlay?>(null) }
    var addingTrack by remember { mutableStateOf<LocalTrack?>(null) }
    var openAccountCategory by rememberSaveable { mutableStateOf(false) }
    var loginSource by rememberSaveable { mutableStateOf<MusicSourceId?>(null) }
    var useBilibiliWebLogin by rememberSaveable { mutableStateOf(false) }
    val closeLogin: () -> Unit = {
        loginSource = null
        useBilibiliWebLogin = false
    }
    val openLogin: (MusicSourceId) -> Unit = { source ->
        if (source in setOf(MusicSourceId.NETEASE, MusicSourceId.QQ, MusicSourceId.BILIBILI)) {
            useBilibiliWebLogin = false
            loginSource = source
        }
    }
    val stageState = rememberSaveableStateHolder()
    var showLibraryFirst by rememberSaveable { mutableStateOf(false) }
    val openQueue = { libraryFirst: Boolean ->
        showLibraryFirst = libraryFirst
        overlay = StageOverlay.Queue
    }
    val openSettings = {
        openAccountCategory = false
        overlay = StageOverlay.Settings
    }
    val toggleDesktopLyrics = { viewModel.toggleDesktopLyrics(settingsActions.onRequestOverlayPermission) }
    var playerExpanded by rememberSaveable { mutableStateOf(false) }
    val playlistDetail by viewModel.playlistDetail.collectAsState()
    val lyricMatch by viewModel.lyricMatch.collectAsState()
    val overlayVisible = overlay != null || lyricMatch != null
    val playerProgress = animateFloatAsState(
        targetValue = if (playerExpanded) 1f else 0f,
        animationSpec = if (lowMotion) snap() else NckikMotion.StageExpandSpring,
        label = "曲库与播放舞台切换",
    )
    val outputs = rememberAudioOutputs(overlay == StageOverlay.Output)
    val inLyricsMode by remember(pager) { derivedStateOf { pager.lyricsProgress >= .85f } }
    val canReturnToPlayer by remember(pager) { derivedStateOf { pager.lyricsProgress >= .05f } }
    var controlsVisible by remember { mutableStateOf(true) }
    var lastInteractionToken by remember { mutableLongStateOf(0L) }
    val noteInteraction: () -> Unit = remember {
        {
            controlsVisible = true
            lastInteractionToken++
        }
    }
    LaunchedEffect(track?.id) { noteInteraction() }
    LaunchedEffect(inLyricsMode, lastInteractionToken, overlayVisible) {
        controlsVisible = true
        if (inLyricsMode && !overlayVisible) {
            delay(10_000L)
            controlsVisible = false
        }
    }
    val showControls = !inLyricsMode || overlayVisible || controlsVisible
    val controlsAlpha by animateFloatAsState(
        targetValue = if (showControls) 1f else 0f,
        animationSpec = if (lowMotion) snap() else tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing),
        label = "播放控制栏透明度",
    )
    val onSeek: (Long) -> Unit = {
        noteInteraction()
        viewModel.seekTo(it)
    }
    val playerCanGoBack = playerExpanded && !overlayVisible && addingTrack == null && loginSource == null &&
        playlistDetail == null && state.importPreview == null
    BackHandler(enabled = playerCanGoBack) {
        if (canReturnToPlayer) returnToPlayer() else playerExpanded = false
    }
    Box(Modifier.fillMaxSize().clipToBounds().background(Color.Black)) {
        Box(Modifier.fillMaxSize().layout { measurable, constraints ->
            val progress = playerProgress.value.coerceIn(0f, 1f)
            // 保留首页和舞台的组合状态；完全隐藏时跳过测量与绘制，降低布局开销。
            if (progress >= 1f) return@layout layout(constraints.maxWidth, constraints.maxHeight) {}
            val placeable = measurable.measure(constraints)
            layout(placeable.width, placeable.height) {
                placeable.placeRelativeWithLayer(0, 0) {
                    scaleX = 1f - .06f * progress
                    scaleY = scaleX
                    alpha = 1f - .28f * progress
                    if (progress > 0f) {
                        val radius = tokens.cardRadiusDp * progress
                        shape = RoundedCornerShape(topStart = radius, topEnd = radius)
                        clip = true
                    } else {
                        clip = false
                    }
                }
            }
        }) {
            LibraryHomeScreen(
                state = state,
                viewModel = viewModel,
                onStats = { overlay = StageOverlay.StatsReport },
                onSettings = openSettings,
                onLogin = openLogin,
                onScan = settingsActions.onScan,
                onManageLocal = { openQueue(true) },
                onExpand = { playerExpanded = true },
            )
        }
        Box(Modifier.fillMaxSize().layout { measurable, constraints ->
            val progress = playerProgress.value.coerceIn(0f, 1f)
            if (progress <= 0f) return@layout layout(constraints.maxWidth, constraints.maxHeight) {}
            val placeable = measurable.measure(constraints)
            layout(placeable.width, placeable.height) {
                placeable.placeRelativeWithLayer(0, (placeable.height * (1f - progress)).roundToInt()) {
                    if (progress < 1f) {
                        val radius = tokens.sheetRadiusDp * (1f - progress)
                        shape = RoundedCornerShape(topStart = radius, topEnd = radius)
                        clip = true
                    } else {
                        clip = false
                    }
                }
            }
        }) {
            MorphingStage(
                state = state,
                pager = pager,
                stageState = stageState,
                cover = cover,
                customBackdrop = customBackdrop,
                ink = ink,
                darkBackdrop = darkBackdrop,
                rhythmFrame = rhythmFrame,
                favorite = favorite,
                controlsAlpha = controlsAlpha,
                readLyricPositionSec = viewModel::readLyricPositionSec,
                externalAudioConnected = outputs.any {
                    it.kind == AudioOutputKind.Bluetooth || it.kind == AudioOutputKind.Usb
                },
                onOutput = { overlay = StageOverlay.Output },
                onSourceAccount = { overlay = StageOverlay.SourceAccount },
                onSleepTimer = { overlay = StageOverlay.SleepTimer },
                onInteraction = noteInteraction,
                onFavorite = {
                    noteInteraction()
                    onFavorite()
                },
                onSeek = onSeek,
                onMode = {
                    noteInteraction()
                    viewModel.cyclePlayMode()
                },
                onPrevious = {
                    noteInteraction()
                    viewModel.skipPrev()
                },
                onPlayPause = {
                    noteInteraction()
                    viewModel.togglePlayPause()
                },
                onNext = {
                    noteInteraction()
                    viewModel.skipNext()
                },
                onReturnToPlayer = returnToPlayer,
                collapseEnabled = playerCanGoBack && !canReturnToPlayer,
                onCollapse = { playerExpanded = false },
                onQueue = { openQueue(false) },
                moreMenu = {
                    TrackMenu(track, state.settings, ink, viewModel, toggleDesktopLyrics, openSettings) { addingTrack = it }
                },
                onLibrary = { openQueue(true) },
                onScan = settingsActions.onScan,
                onAddFolder = settingsActions.onAddFolder,
                onMatchOnlineLyrics = { track?.let(viewModel::openLyricMatch) },
                onRetry = {
                    noteInteraction()
                    viewModel.retryCurrentTrack()
                },
            )
        }
    }

    lyricMatch?.let { LyricMatchSheet(it, viewModel) }

    playlistDetail?.let { detail ->
        PlaylistDetailSheet(
            detail = detail,
            viewModel = viewModel,
            currentId = track?.id,
            onLogin = openLogin,
        )
    }

    if (overlay == StageOverlay.Queue) {
        LibraryQueueSheet(
            queue = playback.queue,
            library = state.tracks,
            userLists = state.userLists,
            accounts = state.accounts,
            currentId = track?.id,
            scanning = state.scanning,
            initialLibraryTab = showLibraryFirst,
            viewModel = viewModel,
            onPlay = { tracks, index, discovery ->
                viewModel.playTrackInQueue(tracks, index, fromDiscovery = discovery)
                overlay = null
            },
            onLogin = openLogin,
            onScan = settingsActions.onScan,
            onAddFolder = settingsActions.onAddFolder,
            onDismiss = { overlay = null },
        )
    }
    if (overlay == StageOverlay.Settings || overlay == StageOverlay.Output) {
        LaunchedEffect(overlay, outputs) { viewModel.refreshUsbDacInfo() }
    }
    if (overlay == StageOverlay.Settings) {
        val audioPath by viewModel.audioPath.collectAsState()
        val usbDacInfo by viewModel.usbDacInfo.collectAsState()
        val streamCacheBytes by viewModel.streamCacheBytes.collectAsState()
        LaunchedEffect(state.settings.streamCacheLimit) {
            while (true) {
                viewModel.refreshStreamCacheBytes()
                delay(5000)
            }
        }
        val appUpdateState by viewModel.appUpdateState.collectAsState()
        stageState.SaveableStateProvider("settings") {
            SettingsSheet(
                progress = viewModel.loudnessProgress.collectAsState().value,
                scanGain = { viewModel.scanLoudness(missingOnly = it) },
                cancelGain = viewModel::cancelLoudness,
                onOpenPeq = { overlay = StageOverlay.PeqSettings },
                peqName = viewModel.effectivePeq.collectAsState().value.preset.name,
                audioPath = audioPath,
                usbDacInfo = usbDacInfo,
                streamCacheBytes = streamCacheBytes,
                onRequestUsbPermission = viewModel::requestUsbDacPermission,
                onClearStreamCache = viewModel::clearStreamCache,
                settings = state.settings,
                accounts = state.accounts,
                initialAccountCategory = openAccountCategory,
                scanning = state.scanning,
                onUpdate = { viewModel.updateSettings(it) },
                onToggleDesktopLyrics = toggleDesktopLyrics,
                onUpdateDesktopLyrics = viewModel::updateDesktopLyrics,
                onGatewayEnabled = viewModel::setCustomGatewayEnabled,
                onGatewayUrl = viewModel::setCustomGatewayUrl,
                onLogin = openLogin,
                onLogout = viewModel::signOutSource,
                actions = settingsActions,
                appUpdateState = appUpdateState,
                appUpdateActions = AppUpdateActions(
                    onCheck = viewModel::checkForAppUpdate,
                    onDownload = viewModel::downloadAppUpdate,
                    onCancelDownload = viewModel::cancelAppUpdateDownload,
                    onInstall = viewModel::installDownloadedUpdate,
                    onRetry = viewModel::retryAppUpdate,
                    onOpenUrl = viewModel::openUrl,
                ),
                libraryModel = viewModel,
                listeningStats = state.listeningStats,
                onOpenStats = { overlay = StageOverlay.StatsReport },
                onClearStats = viewModel::clearListeningStats,
                onBrowse = { overlay = if (it) StageOverlay.WebDav else StageOverlay.Navidrome },
                onOpenLanTransfer = { overlay = StageOverlay.LanTransfer },
                onDismiss = {
                    stageState.removeState("settings")
                    overlay = null
                },
            )
        }
    }
    if (overlay == StageOverlay.StatsReport) {
        val customTypeface by viewModel.customTypeface.collectAsState()
        StatsReportSheet(
            statsStore = state.listeningStats,
            customTypeface = customTypeface,
            onNotify = viewModel::notify,
            onDismiss = { overlay = null },
        )
    }
    if (overlay == StageOverlay.Navidrome || overlay == StageOverlay.WebDav) {
        com.nckik.music.ui.sheets.PrivateLibrarySheet(viewModel, state.settings, overlay == StageOverlay.WebDav,
            onDismiss = { overlay = StageOverlay.Settings }, onPlayed = { overlay = null })
    }
    if (overlay == StageOverlay.LanTransfer) {
        val lanState by viewModel.lanState.collectAsState()
        LanTransferSheet(
            model = viewModel,
            settings = state.settings,
            state = lanState,
            onConnect = viewModel::inspectAndFetchLanUrl,
            onImport = viewModel::confirmLanImport,
            onUpload = viewModel::confirmLanUpload,
            onDismiss = {
                if (!viewModel.lanState.value.committing) {
                    viewModel.clearLanState()
                    overlay = StageOverlay.Settings
                }
            },
        )
    }
    if (overlay == StageOverlay.PeqSettings || overlay == StageOverlay.PeqOutput) {
        PeqSheet(
            config = state.settings.peq,
            path = viewModel.audioPath.collectAsState().value,
            onUpdate = viewModel::updatePeq,
            onImport = settingsActions.onImportAutoEq,
            onExport = settingsActions.onExportAutoEq,
            onDismiss = { overlay = if (overlay == StageOverlay.PeqOutput) StageOverlay.Output else StageOverlay.Settings },
        )
    }
    if (overlay == StageOverlay.Output) {
        stageState.SaveableStateProvider("output") {
            OutputDeviceSheet(
                settings = state.settings, onUpdate = viewModel::updateSettings,
                onOpenPeq = { overlay = StageOverlay.PeqOutput },
                audioPath = viewModel.audioPath.collectAsState().value,
                onDacHardwareVolumeChange = viewModel::setDacHardwareVolume,
                devices = outputs,
                streamQuality = state.settings.streamQuality,
                isOnline = track?.isOnline,
                activeQualityLabel = playback.streamQualityLabel,
                onQualityChange = { quality -> viewModel.updateSettings { it.copy(streamQuality = quality) } },
                onOpenFailed = { viewModel.notify("无法打开系统音频设置") },
                onDismiss = { overlay = null },
            )
        }
    }
    if (overlay == StageOverlay.SourceAccount) {
        SourceAccountSheet(
            accounts = state.accounts,
            onSelect = { source ->
                viewModel.selectMusicSource(source)
                overlay = null
            },
            onLogin = openLogin,
            onLogout = viewModel::signOutSource,
            onOpenAccountSettings = {
                openAccountCategory = true
                overlay = StageOverlay.Settings
            },
            onDismiss = { overlay = null },
        )
    }
    if (overlay == StageOverlay.SleepTimer) {
        SleepTimerSheet(
            timer = state.sleepTimer,
            canStopAfterTrack = track != null,
            onPreset = viewModel::setSleepTimer,
            onExtend = viewModel::extendSleepTimer,
            onStopAfterTrack = viewModel::sleepAfterCurrentTrack,
            onDismiss = { overlay = null },
        )
    }
    addingTrack?.let { selected ->
        AddToPlaylistDialog(selected, viewModel, openLogin, onDismiss = { addingTrack = null })
    }
    viewModel.editingTags.collectAsState().value?.let {
        com.nckik.music.ui.sheets.TrackTagEditorSheet(it, viewModel)
    }
    when (val source = loginSource) {
        MusicSourceId.NETEASE, MusicSourceId.QQ ->
            QrLoginDialog(source, viewModel, onDismiss = closeLogin)
        MusicSourceId.BILIBILI -> if (useBilibiliWebLogin) {
            WebViewLoginDialog(WebLoginPlatform.BILIBILI, viewModel::verifySourceLogin, onDismiss = closeLogin)
        } else {
            QrLoginDialog(source, viewModel, onDismiss = closeLogin, onWebLogin = { useBilibiliWebLogin = true })
        }
        else -> Unit
    }
}

@Composable
private fun rememberAudioOutputs(refreshActiveRoute: Boolean): List<AudioOutputDevice> {
    val context = LocalContext.current
    var devices by remember(context) { mutableStateOf(AudioOutputHelper.connectedOutputs(context)) }
    DisposableEffect(context) {
        val manager = context.getSystemService(AudioManager::class.java)
        val callback = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
                devices = AudioOutputHelper.connectedOutputs(context)
            }

            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
                devices = AudioOutputHelper.connectedOutputs(context)
            }
        }
        manager?.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
        onDispose { manager?.unregisterAudioDeviceCallback(callback) }
    }
    LaunchedEffect(context, refreshActiveRoute) {
        // 系统可在设备保持连接时改变媒体路由，面板打开期间刷新当前输出。
        while (refreshActiveRoute) {
            devices = AudioOutputHelper.connectedOutputs(context)
            delay(1000)
        }
    }
    return devices
}

private val PagerState.lyricsProgress: Float
    get() = (currentPage + currentPageOffsetFraction).coerceIn(0f, 1f)

@Composable
private fun MorphingStage(
    state: MainUiState,
    pager: PagerState,
    stageState: SaveableStateHolder,
    cover: ImageBitmap?,
    customBackdrop: android.graphics.Bitmap?,
    ink: Color,
    darkBackdrop: Boolean,
    rhythmFrame: () -> RhythmFrame,
    favorite: Boolean,
    controlsAlpha: Float,
    readLyricPositionSec: (String, Long) -> Double?,
    externalAudioConnected: Boolean,
    onOutput: () -> Unit,
    onSourceAccount: () -> Unit,
    onSleepTimer: () -> Unit,
    onInteraction: () -> Unit,
    onFavorite: () -> Unit,
    onSeek: (Long) -> Unit,
    onMode: () -> Unit,
    onPrevious: () -> Unit,
    onPlayPause: () -> Unit,
    onNext: () -> Unit,
    onReturnToPlayer: () -> Unit,
    collapseEnabled: Boolean,
    onCollapse: () -> Unit,
    onQueue: () -> Unit,
    moreMenu: @Composable () -> Unit,
    onLibrary: () -> Unit,
    onScan: () -> Unit,
    onAddFolder: () -> Unit,
    onMatchOnlineLyrics: () -> Unit,
    onRetry: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val playback = state.playback
    val track = playback.currentTrack
    val trackId = track?.id
    val lyricOffset = state.settings.lyricOffsets[trackId] ?: 0.0
    val seekRevision = playback.seekRevision
    val readPositionSec = remember(trackId, seekRevision, readLyricPositionSec) {
        trackId?.let { id -> { readLyricPositionSec(id, seekRevision) } }
    }
    val lowMotion = state.settings.lowMotion
    val targetAccent = remember(playback.coverAccent, tokens.ac) {
        playback.coverAccent?.let { hex ->
            runCatching { Color(android.graphics.Color.parseColor(hex)) }.getOrNull()
        } ?: tokens.ac
    }
    val ambientAccent by animateColorAsState(
        targetAccent, if (lowMotion) snap() else tween(NckikMotion.BackdropTransitionDurationMs),
        label = "专辑环境色",
    )
    val collapse by rememberUpdatedState(onCollapse)
    val density = LocalDensity.current
    val layoutDirection = LocalLayoutDirection.current
    val insets = WindowInsets.safeDrawing.asPaddingValues()
    var dockHeight by remember { mutableStateOf(126.dp) }

    BoxWithConstraints(
        Modifier.fillMaxSize().clipToBounds().pointerInput(pager, collapseEnabled) {
            if (!collapseEnabled) return@pointerInput
            val threshold = 48.dp.toPx()
            var distance = 0f
            var startedOnPlayer = false
            detectVerticalDragGestures(
                onDragStart = {
                    startedOnPlayer = pager.currentPage == 0 && pager.lyricsProgress < .05f
                    distance = 0f
                },
                onDragEnd = {
                    if (startedOnPlayer && pager.lyricsProgress < .05f && distance >= threshold) collapse()
                },
                onVerticalDrag = { _, delta -> distance += delta },
            )
        }.pointerInput(onInteraction) {
            awaitPointerEventScope {
                while (true) {
                    awaitPointerEvent(PointerEventPass.Initial)
                    onInteraction()
                }
            }
        },
    ) {
        val safeLeft = insets.calculateLeftPadding(layoutDirection)
        val safeRight = insets.calculateRightPadding(layoutDirection)
        val safeTop = insets.calculateTopPadding()
        val safeBottom = insets.calculateBottomPadding()
        val safeWidth = (maxWidth - safeLeft - safeRight).coerceAtLeast(0.dp)
        val safeHeight = (maxHeight - safeTop - safeBottom).coerceAtLeast(0.dp)
        if (safeWidth > safeHeight * 1.15f) {
            val sidePadding = (safeWidth * .035f).coerceIn(12.dp, 32.dp)
            val verticalPadding = (safeHeight * .03f).coerceIn(6.dp, 16.dp)
            val headerHeight = maxOf(48.dp, with(density) { (42.sp * tokens.fontScale).toDp() })
            val utilityHeight = 48.dp
            val columnGap = NckikSpacing.xs
            val coverAreaHeight = (safeHeight - verticalPadding * 2 - headerHeight -
                utilityHeight - columnGap * 2).coerceAtLeast(0.dp)

            PlayerBackdrop(
                playback.cover, darkBackdrop, rhythmFrame, playback.isPlaying, lowMotion,
                ambientAccent = ambientAccent,
                customBackdrop = customBackdrop,
                customBackdropConfig = state.settings.customBackdrop,
                coverCenterY = safeTop + verticalPadding + coverAreaHeight / 2,
            )
            Row(
                Modifier.fillMaxSize()
                    .absolutePadding(left = safeLeft, top = safeTop, right = safeRight, bottom = safeBottom)
                    .clipToBounds()
                    .padding(horizontal = sidePadding, vertical = verticalPadding),
                horizontalArrangement = Arrangement.spacedBy(NckikSpacing.md),
            ) {
                Column(
                    Modifier.weight(.44f).fillMaxHeight(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(columnGap),
                ) {
                    BoxWithConstraints(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                        val edge = minOf(maxWidth * .86f, maxHeight * .94f, 480.dp)
                        StageCover(
                            cover = cover,
                            edge = edge,
                            radius = tokens.coverRadiusDp,
                            haloAlpha = 1f,
                            ambientAccent = ambientAccent,
                            darkBackdrop = darkBackdrop,
                            playback = playback,
                            rhythmFrame = rhythmFrame,
                            lowMotion = lowMotion,
                            onClick = null,
                            modifier = Modifier,
                        )
                    }
                    TrackHeader(
                        track, ink, favorite, onFavorite, moreMenu, 1f,
                        Modifier.widthIn(max = 420.dp).fillMaxWidth().height(headerHeight),
                    )
                    BottomUtilityBar(
                        state.accounts, state.sleepTimer, externalAudioConnected, ink, tokens.ac,
                        Modifier.widthIn(max = 420.dp).fillMaxWidth().height(utilityHeight),
                        onOutput, onSourceAccount, onSleepTimer,
                    )
                }
                Column(
                    Modifier.weight(.56f).fillMaxHeight(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    if (track != null) {
                        val clipStart = track.startSec ?: 0.0
                        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().clipToBounds()) {
                            val feather = (maxHeight * .14f).coerceAtMost(32.dp)
                            LyricsStream(
                                lines = playback.lyrics,
                                lyricOffsetSec = lyricOffset,
                                showTranslation = state.settings.lyricShowTranslation,
                                positionSec = playback.lyricPositionSec,
                                trackId = trackId,
                                seekRevision = seekRevision,
                                playing = playback.isPlaying,
                                readPositionSec = readPositionSec,
                                clipStartSec = clipStart,
                                durationSec = playback.durationSec,
                                ink = ink,
                                lowMotion = lowMotion,
                                onSeek = onSeek,
                                headerClearance = 0.dp,
                                dockClearance = 0.dp,
                                topFeather = feather,
                                bottomFeather = feather,
                                onMatchOnlineLyrics = onMatchOnlineLyrics,
                                modifier = Modifier.fillMaxSize(),
                            )
                        }
                        stageState.SaveableStateProvider("wideControls") {
                            Column(Modifier.widthIn(max = 600.dp).fillMaxWidth()) {
                                playback.error?.let { message ->
                                    PlaybackErrorPill(message, ink, onRetry)
                                }
                                PlayerTimeline(playback, track, ink, rhythmFrame, lowMotion, onSeek, onInteraction)
                                TransportRow(playback, ink, onMode, onPrevious, onPlayPause, onNext, onQueue)
                            }
                        }
                    } else {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            EmptyStage(state.loading, state.scanning, state.tracks.isNotEmpty(), ink, onScan, onAddFolder, onLibrary)
                        }
                    }
                }
            }
            return@BoxWithConstraints
        }

        val lyricsProgress = pager.lyricsProgress
        val eased = FastOutSlowInEasing.transform(lyricsProgress)
        val transition = if (lyricsProgress > 0f && lyricsProgress < 1f) {
            sin(lyricsProgress * PI).toFloat().coerceIn(0f, 1f)
        } else 0f
        val canBlur = !lowMotion && Build.VERSION.SDK_INT >= 31

        val gutter = NckikSpacing.section
        val miniSize = 48.dp
        val miniTop = NckikSpacing.xs
        val miniLeft = gutter
        val mainTop = (maxHeight * 0.095f).coerceIn(38.dp, 90.dp)
        val dockBottomMargin = (maxHeight * 0.122f).coerceIn(76.dp, 124.dp)
        val titleGap = NckikSpacing.page
        val mainHeaderHeight = maxOf(64.dp, with(density) { (60.sp * tokens.fontScale).toDp() })
        val miniHeaderHeight = maxOf(miniSize, with(density) { (46.sp * tokens.fontScale).toDp() })
        // 短屏优先给封面、标题和播放控件留空间，按比例收紧留白。
        val utilityHeight = 48.dp
        val minimumDockBottom = utilityHeight + NckikSpacing.sm
        val stageRoom = (safeHeight - mainHeaderHeight - dockHeight).coerceAtLeast(0.dp)
        val variableDockMargin = dockBottomMargin - minimumDockBottom
        val gapScale = ((stageRoom - miniSize - minimumDockBottom) / (mainTop + titleGap + variableDockMargin + NckikSpacing.sm))
            .coerceIn(0f, 1f)
        val coverTop = (mainTop * gapScale).coerceAtLeast(48.dp)
        val dockBottom = minimumDockBottom + variableDockMargin * gapScale
        val coverRoom = stageRoom - coverTop - dockBottom - (titleGap + NckikSpacing.sm) * gapScale
        val mainSize = minOf(safeWidth * .86f, 540.dp, coverRoom).coerceAtLeast(1.dp)
        val mainLeft = (safeWidth - mainSize) / 2

        val headerBottom = safeTop + miniTop + miniHeaderHeight
        val dockInset = safeBottom + dockBottom + dockHeight
        val topFeather = (headerBottom + NckikSpacing.xl).coerceAtMost(maxHeight * .45f)
        val shownBottomFeather = (dockInset + NckikSpacing.xl).coerceAtMost(maxHeight * .95f - topFeather)
        val idleBottomFeather = (safeBottom + NckikSpacing.section).coerceAtMost(shownBottomFeather)
        val bottomFeather = lerp(idleBottomFeather, shownBottomFeather, controlsAlpha)

        PlayerBackdrop(
            playback.cover, darkBackdrop, rhythmFrame, playback.isPlaying, lowMotion,
            ambientAccent = ambientAccent,
            customBackdrop = customBackdrop,
            customBackdropConfig = state.settings.customBackdrop,
            coverCenterY = safeTop + coverTop + mainSize / 2,
        )
        // 分页器负责手势和歌词内容，共享元素由外层舞台独立定位。
        HorizontalPager(
            state = pager,
            modifier = Modifier.fillMaxSize(),
            reverseLayout = layoutDirection == LayoutDirection.Rtl,
        ) { page ->
            if (page == 0) {
                Box(Modifier.fillMaxSize())
            } else {
                val clipStart = track?.startSec ?: 0.0
                val lyricsBlur = if (canBlur && transition > 0f) Modifier.blur((transition * 7f).dp) else Modifier
                val headerClearance = headerBottom + NckikSpacing.sm
                val dockClearance = dockInset + NckikSpacing.sm
                LyricsStream(
                    lines = playback.lyrics,
                    lyricOffsetSec = lyricOffset,
                    showTranslation = state.settings.lyricShowTranslation,
                    positionSec = playback.lyricPositionSec,
                    trackId = trackId,
                    seekRevision = seekRevision,
                    playing = playback.isPlaying,
                    readPositionSec = readPositionSec,
                    clipStartSec = clipStart,
                    durationSec = playback.durationSec,
                    ink = ink,
                    lowMotion = lowMotion,
                    onSeek = onSeek,
                    headerClearance = headerClearance,
                    dockClearance = dockClearance,
                    topBlockedHeight = headerClearance,
                    bottomBlockedHeight = dockClearance,
                    topFeather = topFeather,
                    bottomFeather = bottomFeather,
                    onMatchOnlineLyrics = onMatchOnlineLyrics.takeIf { track != null },
                    modifier = Modifier.fillMaxSize()
                        .absolutePadding(left = safeLeft, right = safeRight)
                        .then(lyricsBlur),
                )
            }
        }

        if (!lowMotion && transition > 0f) {
            val curtainWidth = maxWidth * .36f
            val curtainCenter = lerp(maxWidth * 1.15f, maxWidth * -.15f, lyricsProgress)
            val curtainBlur = if (canBlur) Modifier.blur(18.dp, BlurredEdgeTreatment.Unbounded) else Modifier
            Box(
                Modifier.align(AbsoluteAlignment.TopLeft).absoluteOffset(x = curtainCenter - curtainWidth / 2)
                    .width(curtainWidth).fillMaxHeight().then(curtainBlur)
                    .background(
                        Brush.horizontalGradient(
                            listOf(Color.Transparent, tokens.panel.copy(alpha = .28f * transition), Color.Transparent),
                        ),
                    ),
            )
        }

        StageCover(
            cover = cover,
            edge = lerp(mainSize, miniSize, eased),
            radius = lerp(tokens.coverRadiusDp, tokens.thumbRadiusDp, eased),
            haloAlpha = (1f - lyricsProgress / .35f).coerceIn(0f, 1f),
            ambientAccent = ambientAccent,
            darkBackdrop = darkBackdrop,
            playback = playback,
            rhythmFrame = rhythmFrame,
            lowMotion = lowMotion,
            onClick = onReturnToPlayer.takeIf { lyricsProgress >= .85f },
            modifier = Modifier.align(AbsoluteAlignment.TopLeft).absoluteOffset(
                x = safeLeft + lerp(mainLeft, miniLeft, eased),
                y = safeTop + lerp(coverTop, miniTop, eased),
            ),
        )
        if (lyricsProgress < .5f && collapseEnabled) {
            Box(
                Modifier.align(Alignment.TopCenter).padding(top = safeTop).size(64.dp, 48.dp)
                    .graphicsLayer { alpha = 1f - lyricsProgress * 2f }
                    .clip(tokens.capsuleShape)
                    .clickable(role = Role.Button, onClickLabel = "收起播放页", onClick = onCollapse)
                    .semantics { contentDescription = "轻点或下滑收起播放页" },
                contentAlignment = Alignment.Center,
            ) {
                Box(Modifier.size(36.dp, 4.dp).background(ink.copy(alpha = .35f), CircleShape))
            }
        }
        val headerLeft = lerp(gutter, miniLeft + miniSize + NckikSpacing.sm, eased)
        // 大封面先收拢，标题再向上贴合缩略图，避免文字横穿封面。
        val headerRise = eased * eased * eased * eased
        TrackHeader(
            track, ink, favorite, onFavorite, moreMenu, eased,
            Modifier.align(AbsoluteAlignment.TopLeft).absoluteOffset(
                x = safeLeft + headerLeft,
                y = safeTop + lerp(coverTop + mainSize + titleGap * gapScale, miniTop, headerRise),
            ).width((safeWidth - headerLeft - gutter).coerceAtLeast(0.dp))
                .heightIn(min = lerp(mainHeaderHeight, miniHeaderHeight, eased)),
        )

        // 退场后移除控件的触摸区域，保留时间显示方式供下次恢复。
        if (controlsAlpha >= .05f) {
            val controlsFade = Modifier.graphicsLayer {
                alpha = controlsAlpha
                translationY = lerp(18.dp, 0.dp, controlsAlpha).toPx()
            }
            Column(
                Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                    .padding(start = gutter, end = gutter, bottom = dockBottom),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                stageState.SaveableStateProvider("controls") {
                    Column(
                        Modifier.widthIn(max = 540.dp).fillMaxWidth()
                            .onSizeChanged { dockHeight = with(density) { it.height.toDp() } }
                            .then(controlsFade),
                    ) {
                        if (track != null) {
                            playback.error?.let { message ->
                                PlaybackErrorPill(message, ink, onRetry)
                            }
                            PlayerTimeline(playback, track, ink, rhythmFrame, lowMotion, onSeek, onInteraction)
                            TransportRow(playback, ink, onMode, onPrevious, onPlayPause, onNext, onQueue)
                        } else {
                            EmptyStage(state.loading, state.scanning, state.tracks.isNotEmpty(), ink, onScan, onAddFolder, onLibrary)
                        }
                    }
                }
            }
            Box(
                Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                    .padding(start = gutter, end = gutter, bottom = (dockBottom - utilityHeight) / 2)
                    .then(controlsFade),
                contentAlignment = Alignment.Center,
            ) {
                BottomUtilityBar(
                    accounts = state.accounts,
                    timer = state.sleepTimer,
                    externalAudioConnected = externalAudioConnected,
                    ink = ink,
                    accent = tokens.ac,
                    modifier = Modifier.widthIn(max = 540.dp).fillMaxWidth().height(utilityHeight),
                    onOutput = onOutput,
                    onSourceAccount = onSourceAccount,
                    onSleepTimer = onSleepTimer,
                )
            }
        }
    }
}

@Composable
private fun BottomUtilityBar(
    accounts: AccountsDisplayState,
    timer: SleepTimerState,
    externalAudioConnected: Boolean,
    ink: Color,
    accent: Color,
    modifier: Modifier,
    onOutput: () -> Unit,
    onSourceAccount: () -> Unit,
    onSleepTimer: () -> Unit,
) {
    val source = accounts.selectedSource()
    val profile = accounts.profiles[source.id]
    val nickname = profile?.takeIf { it.loggedIn }?.nickname.orEmpty()
    val accountDescription = listOf("音源与账号", source.label, nickname).filter { it.isNotBlank() }.joinToString("，")
    // 底部工具按键直接悬浮在播放背景上，不额外套长条形胶囊底框。
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            IconButton(onClick = onOutput) {
                Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                    Icon(NckikIcons.OutputDevice, contentDescription = "音频输出", tint = ink, modifier = Modifier.size(24.dp))
                    if (externalAudioConnected) {
                        Box(Modifier.align(Alignment.TopEnd).size(6.dp).background(accent, CircleShape))
                    }
                }
            }
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            IconButton(
                onClick = onSourceAccount,
                modifier = Modifier.semantics { contentDescription = accountDescription },
            ) { AccountAvatar(source, profile, ink) }
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            IconButton(onClick = onSleepTimer) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(NckikIcons.SleepTimer, contentDescription = "睡眠定时", tint = if (timer.active) accent else ink)
                    if (timer.active) {
                        Text(
                            timer.countdownLabel(),
                            color = accent,
                            style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                            maxLines = 1,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun StageCover(
    cover: ImageBitmap?,
    edge: Dp,
    radius: Dp,
    haloAlpha: Float,
    ambientAccent: Color,
    darkBackdrop: Boolean,
    playback: PlaybackUiState,
    rhythmFrame: () -> RhythmFrame,
    lowMotion: Boolean,
    onClick: (() -> Unit)?,
    modifier: Modifier,
) {
    val tokens = LocalNckikTheme.current
    val shape = if (radius == tokens.coverRadiusDp) tokens.coverShape else RoundedCornerShape(radius)
    val scale = animateFloatAsState(
        if (lowMotion || playback.isPlaying || cover == null) 1f else .94f,
        animationSpec = if (lowMotion) snap() else NckikMotion.StageExpandSpring, label = "播放封面缩放",
    )
    val shade = lerpColor(Color.Black, ambientAccent, .32f).copy(alpha = .32f)
    val click = if (onClick == null) Modifier else {
        Modifier.clickable(role = Role.Button, onClickLabel = "返回播放器", onClick = onClick)
    }
    Box(modifier.size(edge)) {
        if (haloAlpha > 0f) {
            RhythmCoverHalo(
                rhythmFrame, tokens.customTheme.rhythm, playback.isPlaying, lowMotion, edge,
                ambientAccent = ambientAccent,
                dark = darkBackdrop,
                modifier = Modifier.matchParentSize()
                    .wrapContentSize(Alignment.Center, unbounded = true)
                    .size(edge * 2.8f)
                    .graphicsLayer {
                        alpha = haloAlpha
                        compositingStrategy = CompositingStrategy.ModulateAlpha
                    },
            )
        }
        CoverArt(
            cover, edge * .22f,
            Modifier.matchParentSize().graphicsLayer {
                scaleX = 1f - (1f - scale.value) * haloAlpha
                scaleY = scaleX
            }.shadow(NckikSpacing.md * haloAlpha, shape, ambientColor = shade, spotColor = shade).clip(shape)
                .then(click)
                .semantics { contentDescription = "专辑封面" },
        )
    }
}

@Composable
private fun CoverArt(cover: ImageBitmap?, noteSize: Dp, modifier: Modifier) {
    Box(
        modifier.background(LocalNckikTheme.current.glassCardStrong),
        contentAlignment = Alignment.Center,
    ) {
        if (cover == null) {
            Icon(NckikIcons.MusicNote, contentDescription = null, tint = LocalNckikTheme.current.fg, modifier = Modifier.size(noteSize))
        } else {
            Image(cover, contentDescription = null, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
    }
}

@Composable
private fun TrackHeader(
    track: LocalTrack?,
    ink: Color,
    favorite: Boolean,
    onFavorite: () -> Unit,
    moreMenu: @Composable () -> Unit,
    progress: Float,
    modifier: Modifier,
) {
    val scale = LocalNckikTheme.current.fontScale
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(NckikSpacing.xxs)) {
            Text(
                track?.title?.ifBlank { "未知曲目" } ?: "未播放",
                fontSize = lerp(24.sp, 17.sp, progress) * scale,
                lineHeight = lerp(31.sp, 23.sp, progress) * scale,
                fontWeight = FontWeight.Bold,
                color = ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (track != null) {
                Text(
                    track.artist.ifBlank { "未知艺人" },
                    fontSize = lerp(16.sp, 13.sp, progress) * scale,
                    lineHeight = lerp(23.sp, 19.sp, progress) * scale,
                    color = ink.copy(alpha = .72f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (track != null) {
            val heartTint = if (!favorite) ink else if (ink == Color.White) Color(0xFFFF789C) else Color(0xFFA51A49)
            GlassCircleButton(
                if (favorite) NckikIcons.HeartFilled else NckikIcons.HeartOutline,
                if (favorite) "取消红心" else "添加红心", onFavorite, heartTint,
            )
        }
        moreMenu()
    }
}

@Composable
private fun TrackMenu(
    track: LocalTrack?,
    settings: AppSettingsState,
    ink: Color,
    viewModel: MainViewModel,
    onToggleDesktopLyrics: () -> Unit,
    onSettings: () -> Unit,
    onAddToPlaylist: (LocalTrack) -> Unit,
) {
    val desktop = settings.desktopLyrics
    var expanded by remember(track?.id) { mutableStateOf(false) }
    var adjusting by remember(track?.id) { mutableStateOf(false) }
    Box {
        GlassCircleButton(NckikIcons.More, "更多操作", { adjusting = false; expanded = true }, ink)
        GlassDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            if (adjusting && track != null) {
                // 原地收成一行按钮，连续点击时保持菜单打开，方便对照当前歌词。
                val offset = settings.lyricOffsets[track.id] ?: 0.0
                Text("歌词偏移微调", Modifier.padding(horizontal = NckikSpacing.md),
                    style = MaterialTheme.typography.titleSmall, color = LocalNckikTheme.current.fg)
                Row(Modifier.padding(horizontal = NckikSpacing.xs), verticalAlignment = Alignment.CenterVertically) {
                    GlassTextButton({ viewModel.adjustLyricOffset(track.id, -.1) }, enabled = offset > -15.0) {
                        Text("−0.1s")
                    }
                    GlassTextButton(
                        { viewModel.resetLyricOffset(track.id) },
                        Modifier.widthIn(min = 80.dp).semantics { contentDescription = "重置歌词偏移" },
                    ) { Text(formatLyricOffsetLabel(offset)) }
                    GlassTextButton({ viewModel.adjustLyricOffset(track.id, .1) }, enabled = offset < 15.0) {
                        Text("+0.1s")
                    }
                }
                Text("正值提前，点击中间数值重置", Modifier.padding(horizontal = NckikSpacing.md),
                    style = MaterialTheme.typography.bodySmall, color = LocalNckikTheme.current.ctl)
                return@GlassDropdownMenu
            }
            if (track != null) {
                GlassDropdownMenuItem("添加到歌单") {
                    expanded = false
                    onAddToPlaylist(track)
                }
                if (!track.isOnline) GlassDropdownMenuItem("扫描响度") {
                    expanded = false
                    viewModel.scanLoudness(listOf(track))
                }
                if (!track.isOnline) GlassDropdownMenuItem("编辑标签与导出歌词") {
                    expanded = false
                    viewModel.editTags(listOf(track))
                }
                GlassDropdownMenuItem("在线配词") {
                    expanded = false
                    viewModel.openLyricMatch(track)
                }
                GlassDropdownMenuItem(if (settings.lyricShowTranslation) "隐藏双语译文" else "显示双语译文") {
                    expanded = false
                    viewModel.updateSettings { it.copy(lyricShowTranslation = !it.lyricShowTranslation) }
                }
                GlassDropdownMenuItem("歌词偏移微调") { adjusting = true }
            }
            GlassDropdownMenuItem(if (desktop.enabled) "关闭桌面歌词" else "开启桌面歌词") {
                expanded = false
                onToggleDesktopLyrics()
            }
            if (desktop.locked) {
                GlassDropdownMenuItem("解锁桌面歌词") {
                    expanded = false
                    viewModel.updateDesktopLyrics { it.copy(locked = false) }
                }
            }
            GlassDropdownMenuItem("设置") {
                expanded = false
                onSettings()
            }
        }
    }
}

@Composable
private fun PlaybackErrorPill(
    message: String,
    ink: Color,
    onRetry: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val shape = tokens.controlShape
    // 播放页错误提示条跟随舞台明暗前景色 ink，确保深浅专辑背景上都保持高对比度。
    Row(
        Modifier.fillMaxWidth().padding(bottom = NckikSpacing.xs)
            .clip(shape)
            .background(ink.copy(alpha = .12f))
            .border(1.dp, ink.copy(alpha = .22f), shape)
            .padding(start = NckikSpacing.sm, end = NckikSpacing.xxs, top = NckikSpacing.xxs, bottom = NckikSpacing.xxs),
        horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            message,
            Modifier.weight(1f),
            color = ink.copy(alpha = .92f),
            style = MaterialTheme.typography.bodySmall,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        GlassTextButton(onClick = onRetry) { Text("重试", color = ink) }
    }
}

@Composable
private fun TransportRow(
    playback: PlaybackUiState,
    ink: Color,
    onMode: () -> Unit,
    onPrevious: () -> Unit,
    onPlayPause: () -> Unit,
    onNext: () -> Unit,
    onQueue: () -> Unit,
) {
    val (mode, modeLabel) = when (playback.playMode) {
        "loop" -> NckikIcons.ModeLoop to "列表循环"
        "one" -> NckikIcons.ModeOne to "单曲循环"
        "shuffle" -> NckikIcons.ModeShuffle to "随机播放"
        else -> NckikIcons.ModeSeq to "顺序播放"
    }
    val playing = playback.playWhenReady
    Row(Modifier.fillMaxWidth().padding(top = NckikSpacing.xs), verticalAlignment = Alignment.CenterVertically) {
        StageIcon(mode, "$modeLabel，切换播放模式", onMode, ink, modifier = Modifier.weight(1f))
        StageIcon(NckikIcons.SkipPrev, "上一首", onPrevious, ink, 32.dp, Modifier.weight(1f))
        StageIcon(
            if (playing) NckikIcons.Pause else NckikIcons.Play,
            if (playing) "暂停" else "播放", onPlayPause, ink, 48.dp, Modifier.size(56.dp),
        )
        StageIcon(NckikIcons.SkipNext, "下一首", onNext, ink, 32.dp, Modifier.weight(1f))
        StageIcon(NckikIcons.Queue, "队列和曲库", onQueue, ink, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun EmptyStage(
    loading: Boolean,
    scanning: Boolean,
    hasTracks: Boolean,
    ink: Color,
    onScan: () -> Unit,
    onAddFolder: () -> Unit,
    onLibrary: () -> Unit,
) {
    Column(
        Modifier.fillMaxWidth().padding(bottom = NckikSpacing.xs),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(NckikSpacing.xxs),
    ) {
        Text(
            when {
                loading -> "正在加载曲库"
                scanning -> "正在扫描本机音乐"
                hasTracks -> "选择一首曲目"
                else -> "本地曲库为空"
            },
            style = MaterialTheme.typography.titleMedium,
            color = ink,
        )
        if (!loading) {
            if (hasTracks) {
                GlassButton(onClick = onLibrary) { Text("打开本地曲库") }
            } else {
                GlassButton(onClick = onScan, enabled = !scanning) { Text("授权并扫描本地音乐") }
                GlassOutlinedButton(onClick = onAddFolder) { Text("选择音乐文件夹", color = ink) }
            }
        }
    }
}

@Composable
private fun StageIcon(
    image: ImageVector,
    label: String,
    onClick: () -> Unit,
    tint: Color,
    glyphSize: Dp = 24.dp,
    modifier: Modifier = Modifier,
) {
    val source = remember { MutableInteractionSource() }
    IconButton(onClick = onClick, interactionSource = source,
        modifier = modifier.heightIn(min = 48.dp).interactiveGlass(CircleShape, source)) {
        Icon(image, contentDescription = label, tint = tint, modifier = Modifier.size(glyphSize))
    }
}
