package com.nckik.music.audio

import com.nckik.music.core.Peq
import com.nckik.music.core.DeviceProfiles
import com.nckik.music.data.AppSettingsState
import com.nckik.music.data.ResumePosition
import com.nckik.music.data.ResumeQueue
import kotlin.math.roundToInt
import com.nckik.music.core.PeqConfig
import com.nckik.music.core.EffectivePeq
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.IntentFilter
import android.media.AudioDeviceCallback
import androidx.core.content.ContextCompat
import android.media.AudioDeviceInfo
import android.media.AudioManager
import com.nckik.music.storage.OnlineAudioCacheStore
import com.nckik.music.storage.StreamCacheLimit
import com.nckik.music.storage.onlineStreamCacheKey
import com.nckik.music.widget.PlaybackWidgetProvider
import com.nckik.music.widget.PlaybackWidgetSnapshot
import com.nckik.music.widget.WidgetCommand
import com.nckik.music.widget.parseWidgetCommand
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.media.AudioFormat
import android.media.AudioTrack
import android.net.Uri
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.util.LruCache
import androidx.annotation.MainThread
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.BitmapLoader
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DataSource
import com.nckik.music.data.isPrivateTrack
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.exoplayer.DecoderReuseEvaluation
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.DefaultAudioTrackBufferSizeProvider
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import androidx.media3.session.SessionError
import com.nckik.music.data.toTrackReference
import com.nckik.music.data.userListsRevision
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import com.nckik.music.MainActivity
import com.nckik.music.core.LibraryIndex
import com.nckik.music.core.ListeningStats
import com.nckik.music.core.ReplayGain
import com.nckik.music.data.AppPreferencesStore
import com.nckik.music.data.LocalLibraryScanner
import com.nckik.music.data.toOnlineTrack
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.LyricLine
import com.nckik.music.sources.SourceRegistry
import com.nckik.music.storage.RemoteArtworkLoader
import com.nckik.music.storage.SecureCredentialStore
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlin.math.roundToLong

// 倍速仅影响实际输出，不覆盖用户选择或设备场景中的独占偏好。
internal fun practiceOutput(rate: Float, preferred: UsbExclusiveMode): UsbExclusiveMode =
    if (rate == 1f) preferred else UsbExclusiveMode.Off

// 起点也要给终点留出最短区间，避免短曲和曲尾形成无法完成的标记。
internal fun validPracticeRange(start: Long?, end: Long?, duration: Long): Boolean {
    if (start == null) return end == null
    if (duration < 400L || start < 0L || start > duration - 400L) return false
    return end == null || end in (start + 400L)..duration
}

@androidx.annotation.OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val bitPerfectController = UsbBitPerfectController()
    private val uacEngine by lazy { UsbUacEngine(this) }
    private lateinit var usbSink: UsbUserSpaceAudioSink
    private val cacheStore by lazy { sharedCache(applicationContext) }
    private val cacheLimits = Channel<StreamCacheLimit>(Channel.CONFLATED)
    @Volatile private var streamCacheLimit = StreamCacheLimit.Mb512
    private var widgetSource: Bitmap? = null
    private var widgetCover: Bitmap? = null
    private var widgetBackdrop: Bitmap? = null
    private var widgetTextureJob: Job? = null

    private fun refreshWidgetTexture() {
        widgetTextureJob?.cancel()
        widgetBackdrop = null
        val source = widgetSource ?: return
        if (!PlaybackWidgetProvider.needsCover) return
        val background = PlaybackWidgetProvider.needsBackdrop
        val cached = widgetCover
        val config = settings
        widgetTextureJob = scope.launch {
            // 只为已添加的组件生成图像，播放、暂停时复用同一份小图。
            val (cover, backdrop) = withContext(Dispatchers.Default) {
                val small = cached ?: runCatching { PlaybackWidgetProvider.roundedCover(source) }.getOrNull()
                val texture = if (!background || !isActive) null else runCatching {
                    com.nckik.music.widget.widgetTexture(source, config.flowBlur, config.flowStrength, config.flowingLight)
                }.getOrNull()
                small to texture
            }
            if (widgetSource === source && isActive) {
                widgetCover = cover
                widgetBackdrop = backdrop
                updateWidget()
            }
        }
    }

    private var lastWidget: PlaybackWidgetSnapshot? = null
    @Volatile private var outputLabel = ""
    private val outputCallback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
            refreshOutput()
            if (addedDevices.any { it.isSink && (it.type == AudioDeviceInfo.TYPE_USB_DEVICE ||
                    it.type == AudioDeviceInfo.TYPE_USB_HEADSET || it.type == AudioDeviceInfo.TYPE_USB_ACCESSORY) }
            ) retryUsbOutput()
        }
        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) = refreshOutput()
    }

    @Volatile private lateinit var settings: AppSettingsState
    @Volatile private var scene: DeviceScene? = null
    private var lastVolume = 0.0
    private var hardware = false
    private var forgotten = false
    @Volatile private var syncingSystemVolume = false
    @Volatile private var exclusiveMutedState = false
    @Volatile private var lastOfficialExclusive = false
    private var volumeReceiverRegistered = false
    private val volumeReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (syncingSystemVolume) return
            if (intent.action == "android.media.VOLUME_CHANGED_ACTION" ||
                intent.action == "android.media.STREAM_MUTE_CHANGED_ACTION"
            ) {
                syncExclusiveVolumeFromSystem()
            }
        }
    }

    private fun setSystemVolumeSilently(percent: Int) {
        val media = AudioOutputHelper.mediaVolumeState(this)
        if (media.max <= media.min) return
        val clamped = percent.coerceIn(0, 100)
        val step = if (clamped <= 0) media.min
        else (media.min + ((media.max - media.min) * clamped / 100.0).roundToInt()).coerceIn(media.min + 1, media.max)
        if (step == media.current && (clamped <= 0) == media.effectivelyMuted) return
        syncingSystemVolume = true
        try {
            AudioOutputHelper.setMediaVolume(this, step)
        } finally {
            scope.launch {
                delay(180)
                syncingSystemVolume = false
            }
        }
    }

    private fun syncExclusiveVolumeFromSystem(overridePercent: Int? = null, overrideMuted: Boolean? = null) {
        if (!::usbSink.isInitialized) return
        val media = AudioOutputHelper.mediaVolumeState(this)
        val percent = (overridePercent ?: if (media.effectivelyMuted) 0 else media.percent).coerceIn(0, 100)
        val muted = overrideMuted ?: (media.effectivelyMuted || percent <= 0)
        exclusiveMutedState = muted
        if (!usbSink.isExclusiveActive()) {
            fade.exclusiveGain = 1.0
            lastVolume = if (muted) 0.0 else media.fraction.toDouble()
            return
        }
        if (usbSink.isOfficialBitPerfect()) {
            fade.exclusiveGain = usbExclusivePercentToLinearGain(percent, muted)
            usbSink.setExclusiveOutputVolume(percent, muted)
        } else if (usbSink.isUsingUac()) {
            fade.exclusiveGain = 1.0
            usbSink.setExclusiveOutputVolume(percent, muted)
        }
        lastVolume = if (muted) 0.0 else percent / 100.0
        applyVolume()
        publishAudioPath()
    }

    private fun saveScene(next: AppSettingsState) {
        if (next == settings) return
        settings = next
        sceneSettings.value = next
        scope.launch(Dispatchers.IO) {
            try {
                preferences.saveDeviceSettings(next) { sceneSettings.value === next }
            } catch (_: IOException) {
                fallbackNotices.tryEmit("设备配置保存失败")
            }
        }
    }

    private fun rememberScene() {
        val active = scene ?: return
        forgotten = false
        saveScene(active.remember(settings, lastVolume, effectivePeqState.value.resolvedPresetId))
    }

    private fun refreshOutput() {
        if (!scope.isActive) return
        val path = usbSink.currentAudioPath()
        val device = AudioOutputHelper.connectedOutputs(this).firstOrNull { it.active }
        val usb = path.exclusiveActive || device?.kind == AudioOutputKind.Usb
        val label = if (path.exclusiveActive && device?.kind != AudioOutputKind.Usb) path.outputDeviceLabel
            else device?.label.orEmpty()
        if (label.isBlank()) return
        val next = DeviceScene(DeviceProfiles.normalizeDeviceKey(label),
            if (usb) "usb" else device?.kind?.name?.lowercase() ?: return)
        val media = AudioOutputHelper.mediaVolumeState(this)
        val dac = path.dacHardwareVolumePercent
        val current = dac?.div(100.0) ?: media.fraction.toDouble()
        if (scene == next && hardware == (dac != null)) {
            lastVolume = current
            return
        }
        val previous = scene
        if (settings.deviceProfilesEnabled && !forgotten && previous != next) rememberScene()
        scene = next
        hardware = dac != null
        forgotten = false
        outputLabel = label
        val (restored, volume) = next.restore(settings, current)
        lastVolume = current
        if (settings.deviceProfilesEnabled) {
            if (volume != current) runCatching {
                if (dac != null) {
                    val targetPercent = (volume * 100).roundToInt().coerceIn(0, 100)
                    check(usbSink.setExclusiveOutputVolume(targetPercent, targetPercent <= 0))
                    setSystemVolumeSilently(targetPercent)
                    lastVolume = (usbSink.currentAudioPath().dacHardwareVolumePercent ?: targetPercent) / 100.0
                } else {
                    val steps = volume * (media.max - media.min)
                    val known = (settings.deviceProfiles[next.key] as? kotlinx.serialization.json.JsonObject)?.containsKey("volume") == true
                    AudioOutputHelper.setMediaVolume(this, media.min + if (known) steps.roundToInt() else steps.toInt())
                    lastVolume = AudioOutputHelper.mediaVolumeState(this).fraction.toDouble()
                }
            }.onFailure { fallbackNotices.tryEmit("无法自动调整音量，请检查设备音量") }
            saveScene(restored)
            updatePeqConfig(restored.peq)
            updateReplayGain(restored.replayGain, restored.rgPreamp)
            updateUsbExclusiveMode(restored.usbExclusive)
            if (previous != null || next.kind != "speaker") {
                fallbackNotices.tryEmit("已切换至 $label · 音量 ${(lastVolume * 100).roundToInt()}%")
            }
        }
        syncExclusiveVolumeFromSystem()
        publishAudioPath()
    }

    private var networkWake = false
    private lateinit var player: ExoPlayer
    private lateinit var peqProcessor: PeqAudioProcessor
    private var appliedPeq: EffectivePeq? = null
    private lateinit var processor: RhythmAudioProcessor
    private lateinit var bufferSizes: LowLatencyBufferSizeProvider
    private lateinit var islandPresenter: IslandPresenter
    private lateinit var artworkLoader: TrackArtworkLoader
    private var coverRequest = NotificationCoverRequest<Uri>(null, null)
    private var coverRetry: Job? = null
    private var sessionCover: ByteArray? = null
    private var session: MediaSession? = null
    private var rhythmJob: Job? = null
    private var gapJob: Job? = null
    private var sleepBoundaryArmed = false
    private var timerJob: Job? = null
    private val fade = TransitionFadeAudioProcessor()
    private var sleepGain = 1.0
    private var manualGain = 1.0
    private var replayLevel = 1.0
    private val timer = ServiceSleepTimer(timerState, {
        if (sleepGain != it) {
            sleepGain = it
            applyVolume()
        }
    }) {
        clearPendingGap()
        player.pause()
        fallbackNotices.tryEmit("定时睡眠已生效，已暂停播放")
    }

    private fun startTimer(minutes: Int) {
        timerJob?.cancel()
        setSleepBoundary(false)
        timer.start(minutes, SystemClock.elapsedRealtime())
        if (minutes > 0) timerJob = scope.launch {
            while (timerState.value.active) {
                timer.tick(SystemClock.elapsedRealtime())
                delay(if (timerState.value.remainingSec <= 16) 40L else 500L)
            }
        }
    }
    private lateinit var sourceRegistry: SourceRegistry
    private lateinit var preferences: AppPreferencesStore
    @Volatile private var unplayableAction = UnplayableTrackAction.Fallback
    private val skipGuard = UnplayableSkipGuard()
    private lateinit var desktopLyricOverlay: DesktopLyricOverlay
    private var desktopTrackId: String? = null
    private var cardLines = emptyList<LyricLine>()
    private var cardOffset = 0.0
    private var cardLine: String? = null
    private var cardOwner: String? = null
    private var cardJob: Job? = null
    private var favoriteIds = emptySet<String>()
    private var lastButtons: Pair<Boolean, Boolean>? = null
    private val heart = SessionCommand("com.nckik.music.HEART", Bundle.EMPTY)
    private val overlay = SessionCommand("com.nckik.music.OVERLAY", Bundle.EMPTY)

    private fun refreshButtons() {
        val media = session ?: return
        val liked = currentTrack()?.id in favoriteIds
        val enabled = desktopLyricConfigState.value?.enabled == true
        if (lastButtons == (liked to enabled)) return
        lastButtons = liked to enabled
        media.setCustomLayout(notificationButtons(liked, enabled, heart, overlay))
    }

    private fun refreshCard(metadataChanged: Boolean = false) {
        refreshButtons()
        val running = settings.notificationLyrics && fadeIntent.effectiveIsPlaying(player.isPlaying) && cardLines.isNotEmpty()
        val position = if (running) desktopPositionSec() else 0.0
        val line = if (running) notificationLine(cardLines, position, cardOffset, true) else null
        val owner = line?.let { desktopTrackId }
        // 播放器会在切歌或解析标签后再次发布原始标题，需在同一批事件末尾重新应用当前句。
        if (line != cardLine || owner != cardOwner || (metadataChanged && line != null)) {
            cardLine = line
            cardOwner = owner
            islandPresenter.refresh()
            publishCardMetadata()
        }
        cardJob?.cancel()
        cardJob = null
        if (!running) return
        val wait = nextCardDelayMs(cardLines, position, cardOffset, player.playbackParameters.speed) ?: return
        cardJob = scope.launch {
            delay(wait)
            cardJob = null
            refreshCard()
        }
    }

    private val resumeWrites = Channel<ResumeQueue?>(Channel.CONFLATED)
    private var resumeRevision = ""
    private var resumeEntry: Long? = null
    private var radioQueue = false
    private var lastResume: ResumePosition? = null

    private fun checkpoint() {
        val track = currentTrack() ?: return
        if (radioQueue || player.playerError != null || resumeRevision.isEmpty()) return
        if (resumeEntry == track.queueEntryId && player.playbackState != Player.STATE_READY) return
        val index = player.currentMediaItemIndex
        val tracks = queueState.value
        if (tracks.getOrNull(index)?.queueEntryId != track.queueEntryId) return
        val point = ResumePosition(resumeRevision, index, track.id, player.currentPosition.coerceAtLeast(0), playMode(player))
        if (point == lastResume) return
        lastResume = point
        resumeWrites.trySend(ResumeQueue(tracks, point))
    }

    private fun startCheckpoints() {
        val disk = AppPreferencesStore(noBackupFilesDir)
        // 服务退出时关闭通道，让最后一次写入在后台完成，不阻塞音频线程。
        CoroutineScope(Dispatchers.IO).launch {
            var written = ""
            for (snapshot in resumeWrites) {
                try {
                    if (snapshot == null) {
                        disk.clearResume()
                        written = ""
                    } else {
                        disk.saveResume(snapshot, written != snapshot.position.revision)
                        written = snapshot.position.revision
                    }
                } catch (error: IOException) {
                    android.util.Log.w("PlaybackService", "保存续听位置失败", error)
                } catch (error: kotlinx.serialization.SerializationException) {
                    android.util.Log.w("PlaybackService", "续听队列包含无效数据", error)
                }
            }
        }
        scope.launch {
            while (isActive) {
                delay(5_000L)
                if (player.isPlaying) checkpoint()
            }
        }
    }

    private val historyWrites = Channel<LocalTrack>(Channel.UNLIMITED)
    private var recordedTrack: LocalTrack? = null
    private class StatsSession(
        val eventId: String,
        val track: LocalTrack,
        val startedAt: Long,
        var listenedMs: Long = 0L,
        var durationSec: Int = 0,
        var lastAnchorElapsedMs: Long = 0L,
        var lastCommittedSec: Int = 0,
    )
    private val statsWrites = Channel<ListeningStats.PlayEvent>(Channel.UNLIMITED)
    private var statsSession: StatsSession? = null
    private var statsTickJob: Job? = null

    // 每个在线媒体项都有独立 URI，预加载和音质重载不会覆盖其他媒体项的标签。
    private class StreamRequest(val track: LocalTrack, var qualityLabel: String = "")
    private val streamRequests = mutableMapOf<Uri, StreamRequest>()
    private var queuedStreamUris = emptySet<Uri>()
    private var activeStreamUri: Uri? = null
    private var nextStreamId = 0L
    private var nextQueueEntryId = 0L

    // 加载线程可能早于主线程的队列变更回调打开媒体项。
    private val artworkTracks = NotificationArtworkTracks<Uri>()

    override fun onCreate() {
        super.onCreate()
        // 旧系统的通知模板默认只读 title 和 artist，单独映射展示字段。
        val delegate = object : androidx.media3.session.DefaultMediaNotificationProvider(this) {
            override fun getNotificationContentTitle(metadata: MediaMetadata): CharSequence? =
                metadata.displayTitle ?: super.getNotificationContentTitle(metadata)

            override fun getNotificationContentText(metadata: MediaMetadata): CharSequence? =
                metadata.subtitle ?: super.getNotificationContentText(metadata)
        }
        val dismissed = PendingIntent.getService(this, 0,
            Intent(this, PlaybackService::class.java).setAction(NOTIFICATION_DISMISSED)
                .putExtra("instance", notificationInstance),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        setMediaNotificationProvider(PlaybackNotificationProvider(delegate, dismissed, ::notificationActive))
        preferences = AppPreferencesStore(applicationContext)
        val savedSettings = preferences.loadSettings()
        settings = savedSettings
        gaplessEnabled = savedSettings.gapless
        streamCacheLimit = cacheOverride ?: savedSettings.streamCacheLimit
        cacheLimits.trySend(streamCacheLimit)
        scope.launch(Dispatchers.IO) {
            for (limit in cacheLimits) {
                synchronized(cacheStore) {
                    if (isActive) cacheStore.updateLimit(limit)
                }
            }
        }
        gainSettings = gainOverride ?: ReplayGain.Settings(savedSettings.replayGain, savedSettings.rgPreamp, true)
        unplayableAction = actionOverride ?: savedSettings.trackAction
        bufferSizes = LowLatencyBufferSizeProvider(lowLatencyOverride ?: savedSettings.lowLatencyAudio) {
            ::usbSink.isInitialized && usbSink.isOfficialBitPerfect()
        }
        sourceRegistry = SourceRegistry(SecureCredentialStore(applicationContext), preferences)
        scope.launch(Dispatchers.IO) {
            for (track in historyWrites) {
                try {
                    preferences.recordHistory(track)
                    historyRevision.value++
                } catch (_: IOException) {
                    // 播放可继续，下一次播放仍会尝试写入历史。
                }
            }
        }
        scope.launch(Dispatchers.IO) {
            for (event in statsWrites) {
                try {
                    preferences.recordPlayEvent(event)
                    statsRevision.value++
                } catch (_: IOException) {
                    // 统计写盘异常不阻塞音频播放。
                }
            }
        }
        peqConfig = savedSettings.peq
        peqProcessor = PeqAudioProcessor()
        processor = RhythmAudioProcessor()
        val renderers = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(
                context: Context,
                enableFloatOutput: Boolean,
                enableAudioTrackPlaybackParams: Boolean,
            ): AudioSink = DefaultAudioSink.Builder(context)
                .setEnableFloatOutput(enableFloatOutput)
                .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                .setAudioProcessors(arrayOf(peqProcessor, fade, processor))
                .setAudioTrackBufferSizeProvider(bufferSizes)
                .setAudioTrackProvider(bufferSizes::createAudioTrack)
                .build().let { inner ->
                    UsbUserSpaceAudioSink(
                        context, inner, usbOverride ?: savedSettings.usbExclusive, bitPerfectController, uacEngine,
                        onTimestamp = fade::timestamp,
                        initialDacVolume = { name, percent ->
                            // 用户态独占不经过系统混音器：首帧前综合手机媒体音量、静音与设备安全上限收敛，绝不以 DAC 默认满音量炸耳。
                            val media = AudioOutputHelper.mediaVolumeState(this@PlaybackService)
                            val baseVol = if (media.effectivelyMuted) 0.0
                            else minOf(media.fraction.toDouble(), percent.coerceIn(0, 100) / 100.0)
                            val dac = scene?.takeIf { it.kind == "usb" }
                                ?: DeviceScene(DeviceProfiles.normalizeDeviceKey(name), "usb")
                            val target = if (media.effectivelyMuted) 0.0 else dac.restore(settings, baseVol).second
                            val targetPercent = (target * 100 + 1e-6).toInt().coerceIn(0, 100)
                            scope.launch {
                                if (usbSink.mode != UsbExclusiveMode.Off) setSystemVolumeSilently(targetPercent)
                            }
                            targetPercent
                        },
                        onExclusiveDetached = {
                            scope.launch {
                                clearPendingGap()
                                player.pause()
                                fallbackNotices.tryEmit("USB DAC 已断开，已暂停播放")
                            }
                        },
                        onAudioPathChanged = {
                            // 在接收器写入首帧前同步旁路与官方位完美音量/静音，防止开播瞬间爆音或静音漏音。
                            fade.exclusive = it.exclusiveActive
                            val isOfficial = it.exclusiveActive && it.engineKind == OutputEngineKind.AndroidBitPerfect
                            val enteringOfficial = isOfficial && !lastOfficialExclusive
                            lastOfficialExclusive = isOfficial
                            if (it.exclusiveActive) {
                                fade.resetRamp()
                                if (isOfficial) {
                                    val media = AudioOutputHelper.mediaVolumeState(this@PlaybackService)
                                    val target = if (media.effectivelyMuted) 0.0
                                    else if (enteringOfficial) {
                                        val dac = DeviceScene(DeviceProfiles.normalizeDeviceKey(it.outputDeviceLabel.ifBlank { "USB DAC" }), "usb")
                                        dac.restore(settings, media.fraction.toDouble()).second
                                    } else {
                                        media.fraction.toDouble()
                                    }
                                    val pct = (target * 100 + 1e-6).toInt().coerceIn(0, 100)
                                    val muted = media.effectivelyMuted || pct <= 0
                                    exclusiveMutedState = muted
                                    fade.exclusiveGain = usbExclusivePercentToLinearGain(pct, muted)
                                    if (enteringOfficial && !muted && pct < media.percent) {
                                        scope.launch {
                                            if (usbSink.mode != UsbExclusiveMode.Off) setSystemVolumeSilently(pct)
                                        }
                                    }
                                } else {
                                    fade.exclusiveGain = 1.0
                                }
                            } else {
                                fade.exclusiveGain = 1.0
                                exclusiveMutedState = false
                            }
                            updateEffectivePeq()
                            scope.launch {
                                refreshOutput()
                                syncExclusiveVolumeFromSystem()
                                applyReplayGain()
                            }
                        },
                    ).also { usbSink = it }
                }
        }
        val attributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()
        val http = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(12_000)
            .setReadTimeoutMs(12_000)
        val regular = DefaultDataSource.Factory(this, cacheStore.wrapHttpDataSourceFactory(http))
        val dataSource = ResolvingDataSource.Factory(
            DataSource.Factory { PrivateStreamDataSource(regular.createDataSource()) }, ::resolveDataSpec,
        )
        player = ExoPlayer.Builder(this, renderers)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSource))
            .setAudioAttributes(attributes, true)
            .setHandleAudioBecomingNoisy(true)
            .setPauseAtEndOfMediaItems(!gaplessEnabled)
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .build()
        val openActivity = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        artworkLoader = TrackArtworkLoader(applicationContext, scope, artworkTracks::get)
        islandPresenter = IslandPresenter(this, controls, openActivity, liveUpdatesOverride ?: savedSettings.liveUpdatesEnabled)
        desktopLyricOverlay = DesktopLyricOverlay(
            context = this,
            readPositionSec = ::desktopPositionSec,
            onYFractionChanged = { y -> changeDesktopLyrics { it.copy(yFraction = y) } },
            onRequestLockToggle = { locked -> changeDesktopLyrics { it.copy(locked = locked) } },
            onRequestClose = { changeDesktopLyrics { it.copy(enabled = false) } },
        )
        val config = desktopLyricConfigState.value ?: savedSettings.desktopLyrics
        desktopLyricConfigState.value = config
        desktopLyricOverlay.updateConfig(config)
        desktopAppearance?.let { (accent, font) -> desktopLyricOverlay.updateAppearance(accent, font) }
        player.addAnalyticsListener(object : AnalyticsListener {
            override fun onAudioUnderrun(eventTime: AnalyticsListener.EventTime, bufferSize: Int,
                bufferSizeMs: Long, elapsedSinceLastFeedMs: Long) {
                if (usbSink.isOfficialBitPerfect()) android.util.Log.i("NckikUAC",
                    "系统位完美输出断供，缓冲=${bufferSizeMs}ms 距上次写入=${elapsedSinceLastFeedMs}ms")
            }

            override fun onAudioInputFormatChanged(
                eventTime: AnalyticsListener.EventTime,
                format: Format,
                decoderReuseEvaluation: DecoderReuseEvaluation?,
            ) {
                publishAudioPath(format)
            }
        })
        player.addListener(object : Player.Listener {
            override fun onEvents(player: Player, events: Player.Events) {
                if (events.size() == 1 && events.contains(Player.EVENT_VOLUME_CHANGED)) return
                if (player.playbackState == Player.STATE_READY && player.isPlaying) {
                    skipGuard.reset()
                    errorDetailState.value = null
                }
                if (player.playbackState == Player.STATE_READY) resumeEntry = null
                if (events.containsAny(Player.EVENT_PLAYBACK_STATE_CHANGED, Player.EVENT_PLAY_WHEN_READY_CHANGED,
                        Player.EVENT_IS_PLAYING_CHANGED, Player.EVENT_POSITION_DISCONTINUITY,
                        Player.EVENT_MEDIA_ITEM_TRANSITION, Player.EVENT_TIMELINE_CHANGED,
                        Player.EVENT_REPEAT_MODE_CHANGED, Player.EVENT_SHUFFLE_MODE_ENABLED_CHANGED)) checkpoint()
                val metadataChanged = events.contains(Player.EVENT_MEDIA_METADATA_CHANGED)
                syncDesktopPlayback(metadataChanged)
                updateArtwork()
                // Media3 也会缓存原始标签事件参数，当前句由 refreshCard 重新发布。
                if (metadataChanged && cardLine == null) publishCardMetadata()
                updateWidget()
                publishAudioPath()
                islandPresenter.refresh()
                val track = player.currentMediaItem?.localConfiguration?.tag as? LocalTrack
                if (recordedTrack != track) recordedTrack = null
                if (track != null && player.isPlaying && recordedTrack == null) {
                    recordedTrack = track
                    historyWrites.trySend(track)
                }
            }

            override fun onTimelineChanged(timeline: Timeline, reason: Int) {
                if (reason != Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED) return
                skipGuard.reset()
                val items = List(player.mediaItemCount, player::getMediaItemAt)
                val uris = items.mapNotNullTo(hashSetOf()) {
                    it.localConfiguration?.uri?.takeIf { uri -> uri.scheme == ONLINE_SCHEME }
                }
                synchronized(streamRequests) {
                    streamRequests.keys.removeAll(queuedStreamUris - uris)
                    queuedStreamUris = uris
                    updateActiveStream(player.currentMediaItem)
                }
                queueState.value = items.map { item ->
                    checkNotNull(item.localConfiguration?.tag as? LocalTrack)
                }
                if (items.isEmpty() && resumeRevision.isNotEmpty() && !radioQueue) resumeWrites.trySend(null)
                radioQueue = queueState.value.any { it.radioItem }
                resumeRevision = if (items.isEmpty() || radioQueue) "" else java.util.UUID.randomUUID().toString()
                artworkTracks.commit(items.associate { item ->
                    checkNotNull(item.mediaMetadata.artworkUri) to checkNotNull(item.localConfiguration?.tag as? LocalTrack)
                })
            }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                updateArtwork()
                if (practice.value.a != null) setLoop()
                if (sleepBoundaryArmed) {
                    player.pause()
                    finishSleepBoundary()
                }
                flushStatsSession(clear = true)
                synchronized(streamRequests) { updateActiveStream(mediaItem) }
                syncDesktopPlayback()
                applyReplayGain()
                if (player.isPlaying) startOrResumeStatsSession()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) {
                    refreshOutput()
                    startOrResumeStatsSession()
                } else {
                    pauseStatsSession()
                }
                syncDesktopPlayback()
                updateRhythm()
            }

            override fun onPositionDiscontinuity(
                oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int,
            ) {
                statsSession?.lastAnchorElapsedMs = SystemClock.elapsedRealtime()
                syncDesktopPlayback()
            }

            override fun onPlayerError(error: PlaybackException) {
                val root = error.cause
                val track = currentTrack()
                if (resumeEntry != null && resumeEntry == track?.queueEntryId) {
                    player.pause()
                    errorDetailState.value = "无法续听，已保留进度。请检查文件、网络或登录状态后重试"
                    return
                }
                if (track?.isOnline == true) {
                    val resolution = generateSequence(root) { it.cause }.filterIsInstance<StreamResolutionException>().firstOrNull()
                    if ((track.radioItem || unplayableAction == UnplayableTrackAction.Skip) &&
                        (resolution != null || isStreamFailure(error.errorCode))
                    ) {
                        skipUnplayable(track)
                    } else {
                        errorDetailState.value = resolution?.message ?: "在线音频播放失败，请重试或跨源换源"
                    }
                    return
                }
                val detail = buildString {
                    append(error.errorCodeName)
                    if (root != null) {
                        append(": ")
                        append(root.javaClass.simpleName)
                        if (!root.message.isNullOrBlank()) append(" - ").append(root.message)
                    } else if (!error.message.isNullOrBlank()) {
                        append(": ").append(error.message)
                    }
                }
                errorDetailState.value = detail
                if (com.nckik.music.BuildConfig.DEBUG) {
                    runCatching {
                        java.io.File(filesDir, "last_player_error.txt").writeText(
                            "$detail\n\n${error.stackTraceToString()}\n\nCause:\n${root?.stackTraceToString().orEmpty()}"
                        )
                    }
                }
            }

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                android.util.Log.d("PlaybackService", "播放意图 $playWhenReady reason=$reason")
                clearPendingGap()
                if (reason != Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM) return
                if (sleepBoundaryArmed) {
                    finishSleepBoundary()
                } else if (!gaplessEnabled && (player.hasNextMediaItem() || player.repeatMode == Player.REPEAT_MODE_ONE)) {
                    gapJob = scope.launch {
                        // 关闭无缝时，在自然换曲边界保留短暂间隔。
                        delay(220)
                        gapJob = null
                        if (player.playbackState != Player.STATE_ENDED && player.playerError == null) player.play()
                    }
                }
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (sleepBoundaryArmed && playbackState == Player.STATE_ENDED) finishSleepBoundary()
            }
        })
        session = MediaSession.Builder(this, controls)
            .setBitmapLoader(artworkLoader)
            .setSessionActivity(openActivity)
            .setCallback(SessionCallback())
            .build()
        activeService = this
        startCheckpoints()
        refreshButtons()
        scope.launch {
            userListsRevision.collect {
                favoriteIds = withContext(Dispatchers.IO) {
                    val rows = preferences.loadUserLists()["favorites"] as? JsonArray
                    rows.orEmpty().mapNotNull { ((it as? JsonObject)?.get("id") as? JsonPrimitive)?.content }.toSet()
                }
                refreshButtons()
            }
        }
        // 媒体路由切换不一定触发设备增删回调。
        scope.launch {
            while (isActive) {
                delay(1000)
                if (settings.deviceProfilesEnabled ||
                    audioPathState.subscriptionCount.value > 0
                ) refreshOutput()
            }
        }
        getSystemService(AudioManager::class.java)?.registerAudioDeviceCallback(outputCallback, null)
        runCatching {
            val filter = IntentFilter().apply {
                addAction("android.media.VOLUME_CHANGED_ACTION")
                addAction("android.media.STREAM_MUTE_CHANGED_ACTION")
            }
            ContextCompat.registerReceiver(this, volumeReceiver, filter, ContextCompat.RECEIVER_EXPORTED)
            volumeReceiverRegistered = true
        }
        refreshOutput()
        scope.launch { streamQualityLabelFlow.collect { publishAudioPath() } }
    }

    private var manualJob: Job? = null
    private val fadeIntent = ManualFadeIntent()
    private val controlListeners = java.util.concurrent.CopyOnWriteArraySet<Player.Listener>()

    private fun notifyControlPlayState(playWhenReady: Boolean, isPlaying: Boolean) {
        refreshCard()
        val events = Player.Events(
            androidx.media3.common.FlagSet.Builder()
                .add(Player.EVENT_PLAY_WHEN_READY_CHANGED)
                .add(Player.EVENT_IS_PLAYING_CHANGED)
                .build(),
        )
        for (listener in controlListeners) {
            listener.onPlayWhenReadyChanged(playWhenReady, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
            listener.onIsPlayingChanged(isPlaying)
            listener.onEvents(controls, events)
        }
    }

    // 已进入系统输出缓冲区的帧无法重写，用播放器音量同步衔接这段缓冲。
    private suspend fun rampOutput(to: Double, duration: Int) {
        val from = manualGain
        val start = SystemClock.elapsedRealtime()
        do {
            val fraction = ((SystemClock.elapsedRealtime() - start).toDouble() / duration).coerceIn(0.0, 1.0)
            manualGain = from + (to - from) * fraction * fraction * (3 - 2 * fraction)
            applyVolume()
            if (fraction >= 1.0) break
            delay(5)
        } while (true)
    }

    private fun launchManualJob(clearPendingPauseOnFinish: Boolean = false, block: suspend () -> Unit) {
        manualJob?.cancel()
        val job = scope.launch(start = CoroutineStart.LAZY) {
            val self = coroutineContext[Job]
            try {
                block()
            } finally {
                if (manualJob === self) {
                    if (clearPendingPauseOnFinish) fadeIntent.clearIfPause()
                    manualJob = null
                }
            }
        }
        manualJob = job
        job.start()
    }

    private fun resetManual(apply: Boolean = true, clearPending: Boolean = true) {
        val wasPendingPause = clearPending && fadeIntent.isPendingPause
        manualJob?.cancel()
        manualJob = null
        if (clearPending) fadeIntent.clear()
        fade.resetRamp()
        manualGain = 1.0
        if (!apply) return
        applyVolume()
        if (wasPendingPause && player.playWhenReady) {
            notifyControlPlayState(player.playWhenReady, player.isPlaying)
        }
    }

    private fun manual(pause: Boolean = false, action: () -> Unit) {
        val plan = transitionPlan(settings, "", "", manual = true)
        if (!player.isPlaying || usbSink.isExclusiveActive() || plan.fadeOutMs == 0) {
            if (pause) {
                fadeIntent.beginPause()
                notifyControlPlayState(playWhenReady = false, isPlaying = false)
            }
            try {
                resetManual(clearPending = !pause)
            } finally {
                if (pause) fadeIntent.clearIfPause()
            }
            action()
            return
        }
        if (pause) {
            fadeIntent.beginPause()
            // 立刻同步 MediaSession 缓存的 PlayerInfo，防止 90ms 淡出期间 onVolumeChanged 回推旧的 playWhenReady=true 导致按钮闪烁。
            notifyControlPlayState(playWhenReady = false, isPlaying = false)
        } else {
            val wasPendingPause = fadeIntent.isPendingPause
            fadeIntent.clear()
            if (wasPendingPause && player.playWhenReady) {
                notifyControlPlayState(player.playWhenReady, player.isPlaying)
            }
        }
        launchManualJob(clearPendingPauseOnFinish = pause) {
            fade.ramp(false, plan.fadeOutMs)
            rampOutput(0.0, plan.fadeOutMs)
            if (pause) fadeIntent.clearIfPause()
            action()
            if (!pause && !usbSink.isExclusiveActive()) fade.ramp(true, plan.fadeInMs)
            else fade.resetRamp()
            manualGain = 1.0
            applyVolume()
        }
    }

    private val controls by lazy {
        object : androidx.media3.common.ForwardingPlayer(player) {
            // 只修改会话展示信息，保留播放器曲名、队列和统计标识。
            override fun getMediaMetadata(): MediaMetadata {
                val original = super.getMediaMetadata()
                val caption = cardCaption(cardLine, cardOwner, currentTrack()?.id, original.title, original.artist)
                val item = player.currentMediaItem ?: return original
                val cover = coverRequest.image(item.mediaMetadata.artworkUri, currentTrack()?.queueEntryId,
                    sessionCover, artworkLoader.placeholder.jpeg)
                return original.buildUpon().apply {
                    if (caption != null) setTitle(caption.title).setDisplayTitle(caption.title)
                        .setArtist(caption.subtitle).setSubtitle(caption.subtitle)
                    setArtworkUri(item.mediaMetadata.artworkUri)
                    setArtworkData(cover, MediaMetadata.PICTURE_TYPE_FRONT_COVER)
                }.build()
            }
            override fun addListener(listener: Player.Listener) {
                controlListeners.add(listener)
                super.addListener(listener)
            }
            override fun removeListener(listener: Player.Listener) {
                controlListeners.remove(listener)
                super.removeListener(listener)
            }
            override fun getPlayWhenReady(): Boolean = fadeIntent.effectivePlayWhenReady(super.getPlayWhenReady())
            override fun isPlaying(): Boolean = fadeIntent.effectiveIsPlaying(super.isPlaying())
            override fun pause() = manual(true) { player.pause() }
            override fun stop() {
                // 淡出被停止打断时，先清除意图再恢复音量，避免向会话短暂回报正在播放。
                player.stopAndClearIntent(::clearPendingGap) {
                    resetManual(apply = false, clearPending = true)
                }
                applyVolume()
            }
            override fun setPlayWhenReady(ready: Boolean) {
                if (ready) play() else pause()
            }
            override fun play() {
                // 队列定位后常紧跟播放命令。重复播放不能取消尚在淡出中的定位，暂停反悔仍需立即处理。
                if (fadeIntent.keepTransitionOnPlay(player.playWhenReady, manualJob?.isActive == true)) return
                val reversingFadeOut = fadeIntent.isPendingPause && manualJob?.isActive == true
                val needFadeIn = (!player.playWhenReady || reversingFadeOut || manualJob?.isActive == true) &&
                    settings.fadeOnPause && !usbSink.isExclusiveActive()
                val savedGain = manualGain
                // 在 player.play() 之前调整音量会同步触发 onVolumeChanged，先同步播放意图避免 MediaSession 回推旧的暂停态。
                fadeIntent.beginPlay()
                notifyControlPlayState(playWhenReady = true, isPlaying = player.isPlaying)
                try {
                    resetManual(apply = !needFadeIn, clearPending = false)
                    if (needFadeIn) {
                        manualGain = if (reversingFadeOut && player.isPlaying) savedGain else 0.0
                        applyVolume()
                        fade.ramp(true, 90)
                    }
                } finally {
                    fadeIntent.clear()
                }
                player.play()
                if (!player.playWhenReady) {
                    fade.resetRamp()
                    manualGain = 1.0
                    applyVolume()
                    notifyControlPlayState(playWhenReady = false, isPlaying = false)
                } else if (needFadeIn) {
                    launchManualJob { rampOutput(1.0, 90) }
                }
            }
            override fun seekTo(positionMs: Long) = manual { player.seekTo(positionMs) }
            override fun seekTo(mediaItemIndex: Int, positionMs: Long) = manual {
                if (mediaItemIndex in 0 until player.mediaItemCount) player.seekTo(mediaItemIndex, positionMs)
            }
            override fun seekToDefaultPosition(mediaItemIndex: Int) = seekTo(mediaItemIndex, C.TIME_UNSET)
            override fun seekToDefaultPosition() = manual { player.seekToDefaultPosition() }
            override fun seekToNext() = manual { player.seekToNext() }
            override fun seekToPrevious() = manual { player.seekToPrevious() }
            override fun seekToNextMediaItem() = manual { player.seekToNextMediaItem() }
            override fun seekToPreviousMediaItem() = manual { player.seekToPreviousMediaItem() }
            override fun seekForward() = manual { player.seekForward() }
            override fun seekBack() = manual { player.seekBack() }
        }
    }

    private val notificationInstance = java.util.UUID.randomUUID().toString()
    private var lastDismissRefresh: Long? = null

    private fun notificationActive() = notificationActive(controls.isPlaying, controls.playWhenReady,
        player.playbackState, gapJob != null, player.playerError != null)

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val now = SystemClock.elapsedRealtime()
        val decision = dismissal(intent?.action, notificationActive(), lastDismissRefresh?.let { now - it < 2000 } == true)
        if (decision != Dismissal.PassThrough) {
            // 服务允许外部控制器连接，只处理本实例签发的删除回调。
            if (intent?.getStringExtra("instance") != notificationInstance) {
                if (player.mediaItemCount == 0) stopSelfResult(startId)
                return START_NOT_STICKY
            }
            android.util.Log.d("PlaybackService", "通知删除 $decision state=${player.playbackState} gap=${gapJob != null}")
            when (decision) {
                Dismissal.Refresh -> session?.let {
                    lastDismissRefresh = now
                    onUpdateNotification(it, isPlaybackOngoing)
                }
                Dismissal.Stop -> {
                    controls.stop()
                    stopSelfResult(startId)
                }
                else -> Unit
            }
            return START_NOT_STICKY
        }
        when (parseWidgetCommand(intent?.action)) {
            WidgetCommand.Previous -> controls.seekToPrevious()
            WidgetCommand.TogglePlayPause -> controls.toggleWidgetPlayback()
            WidgetCommand.Next -> controls.seekToNext()
            null -> return super.onStartCommand(intent, flags, startId)
        }
        if (player.mediaItemCount == 0) stopSelfResult(startId)
        return START_NOT_STICKY
    }

    private fun updateWidget() {
        val track = currentTrack()
        val snapshot = PlaybackWidgetSnapshot(
            title = track?.title.orEmpty(), artist = track?.artist.orEmpty(), album = track?.album.orEmpty(),
            sourceLabel = if (track == null) "" else if (track.isOnline) "在线" else "本地",
            isPlaying = effectivePlayWhenReady(controls.playWhenReady, player.playbackState),
            hasTrack = track != null, cover = widgetCover, backdrop = widgetBackdrop,
        )
        if (snapshot == lastWidget) return
        lastWidget = snapshot
        PlaybackWidgetProvider.updateAll(this, snapshot)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    private fun currentTrack(): LocalTrack? = player.currentMediaItem?.localConfiguration?.tag as? LocalTrack

    private fun desktopPositionSec(): Double =
        player.currentPosition.coerceAtLeast(0L) / 1000.0 + (currentTrack()?.startSec ?: 0.0)

    private fun syncDesktopPlayback(metadataChanged: Boolean = false) {
        val track = currentTrack()
        if (track?.id != desktopTrackId) {
            desktopTrackId = track?.id
            cardLines = emptyList()
            desktopLyricOverlay.updateTrack(
                emptyList(), track?.startSec ?: 0.0, track?.durationSec ?: 0.0, 0.0, track?.title.orEmpty(),
            )
        }
        desktopLyricOverlay.updatePlayback(player.isPlaying, desktopPositionSec())
        refreshCard(metadataChanged)
    }

    private fun changeDesktopLyrics(transform: (DesktopLyricConfig) -> DesktopLyricConfig) {
        val next = transform(desktopLyricConfigState.value ?: return).normalized()
        updateDesktopLyricConfig(next)
        scope.launch(Dispatchers.IO) {
            try {
                preferences.saveDesktopLyrics(next) { desktopLyricConfigState.value == next }
            } catch (_: IOException) {
                fallbackNotices.tryEmit("桌面歌词设置保存失败")
            }
        }
    }

    private fun skipUnplayable(track: LocalTrack) {
        // 已暂停或正在淡出时，不允许迟到的失败回调触发下一首。
        if (!controls.playWhenReady || currentTrack()?.id != track.id) return
        val decision = skipGuard.onUnplayable(
            queueSize = player.mediaItemCount,
            currentIndex = player.currentMediaItemIndex,
            currentTrackId = track.id,
            playMode = playMode(player),
            nextShuffledIndex = player.nextMediaItemIndex,
            trackIdAt = { player.getMediaItemAt(it).mediaId },
        )
        when (decision) {
            is SkipDecision.SkipTo -> {
                fallbackNotices.tryEmit(buildSkippedTrackNotice(track.title))
                errorDetailState.value = null
                player.seekToDefaultPosition(decision.index)
                player.prepare()
                player.play()
            }
            is SkipDecision.Stop -> {
                errorDetailState.value = decision.reason
                // 出错后播放器已进入空闲状态，取消继续播放意图并保留错误供手动重试。
                player.pause()
            }
        }
    }

    private fun updateActiveStream(item: MediaItem?) {
        activeStreamUri = item?.localConfiguration?.uri?.takeIf { it.scheme == ONLINE_SCHEME }
        streamQualityLabelState.value = activeStreamUri?.let { streamRequests[it]?.qualityLabel }.orEmpty()
    }

    private fun resolveDataSpec(spec: DataSpec): DataSpec {
        if (spec.uri.scheme != ONLINE_SCHEME) return spec
        val request = synchronized(streamRequests) { streamRequests[spec.uri] }
            ?: throw StreamResolutionException("在线曲目已离开播放队列")
        val settings = preferences.loadSettings()
        val result = runBlocking {
            withTimeoutOrNull(45_000) {
                val action = if (request.track.radioItem) UnplayableTrackAction.Skip else unplayableAction
                val first = sourceRegistry.resolveStreamWithAction(request.track, settings.streamQuality, action)
                if (request.track.radioItem && first.code == com.nckik.music.sources.SourceErrorCode.NETWORK) {
                    delay(350)
                    sourceRegistry.resolveStreamWithAction(request.track, settings.streamQuality, action)
                } else first
            }
        }
        val selection = result?.data ?: throw StreamResolutionException(
            result?.message?.takeIf { it.isNotBlank() } ?: "在线取流超时，请重试",
        )
        synchronized(streamRequests) {
            request.qualityLabel = selection.stream.qualityLabel
            if (spec.uri == activeStreamUri) streamQualityLabelState.value = request.qualityLabel
        }
        selection.fallbackSource?.let { fallbackNotices.tryEmit("已自动跨源换源至 ${it.label}") }
        // 签名地址及认证头仅供本次读取，保留原始位置和长度，绕过共享磁盘缓存。
        if (request.track.id.isPrivateTrack) return spec.buildUpon().setCustomData(selection.stream).build()
        val enabled = streamCacheLimit != StreamCacheLimit.Off
        val headers = (spec.httpRequestHeaders + selection.stream.headers)
            .filterKeys { !it.equals("Cache-Control", ignoreCase = true) }
        return spec.buildUpon().setUri(Uri.parse(selection.stream.url))
            .setHttpRequestHeaders(if (enabled) headers else headers + ("Cache-Control" to "no-store"))
            .setKey(if (enabled) onlineStreamCacheKey(request.track.id, settings.streamQuality) else null)
            .build()
    }

    private class StreamResolutionException(message: String) : IOException(message)

    override fun onTaskRemoved(rootIntent: Intent?) {
        checkpoint()
        if (!keepPlayback(player.playWhenReady, player.playbackState, gapJob != null)) pauseAllPlayersAndStopSelf()
    }

    override fun onDestroy() {
        android.util.Log.d("PlaybackService", "服务销毁 state=${player.playbackState}")
        checkpoint()
        resumeWrites.close()
        timer.cancel()
        sceneSettings.value = null
        setLoop()
        practiceState.value = Practice()
        activeService = null
        getSystemService(AudioManager::class.java)?.unregisterAudioDeviceCallback(outputCallback)
        if (volumeReceiverRegistered) {
            runCatching { unregisterReceiver(volumeReceiver) }
            volumeReceiverRegistered = false
        }
        audioPathState.value = AudioPathSnapshot()
        effectivePeqState.value = Peq.resolveEffectivePeq(peqConfig, "")
        PlaybackWidgetProvider.updateAll(this, PlaybackWidgetSnapshot())
        desktopLyricOverlay.destroy()
        islandPresenter.updateEnabled(false)
        processor.enabled = false
        flushStatsSession(clear = true)
        statsTickJob?.cancel()
        statsWrites.close()
        historyWrites.close()
        scope.cancel()
        rhythmState.value = RhythmFrame.SILENT
        synchronized(streamRequests) {
            streamRequests.clear()
            updateActiveStream(null)
        }
        queueState.value = emptyList()
        session?.release()
        session = null
        player.release()
        synchronized(cacheStore) { cacheStore.release() }
        super.onDestroy()
    }

    private fun buildStatsEvent(session: StatsSession): ListeningStats.PlayEvent? {
        val track = session.track
        val durationSec = session.durationSec.takeIf { it > 0 } ?: kotlin.math.round(track.durationSec).toInt().coerceAtLeast(0)
        val listenedSec = (session.listenedMs / 1000L).toInt()
        if (!ListeningStats.isValidPlay(listenedSec.toDouble(), durationSec.toDouble())) return null
        val pathSnap = audioPathState.value
        val qualityLabel = streamQualityLabelState.value
        val sampleRate = if (track.sampleRate > 0) track.sampleRate else pathSnap.sourceSampleRateHz
        val bitDepth = if (track.bitDepth > 0) track.bitDepth else pathSnap.sourceBitDepth
        val codec = track.codec.ifBlank {
            when {
                qualityLabel.contains("FLAC", ignoreCase = true) -> "FLAC"
                qualityLabel.contains("WAV", ignoreCase = true) -> "WAV"
                qualityLabel.contains("ALAC", ignoreCase = true) -> "ALAC"
                qualityLabel.contains("AAC", ignoreCase = true) -> "AAC"
                qualityLabel.contains("MP3", ignoreCase = true) -> "MP3"
                else -> ""
            }
        }.uppercase()
        val trackMeta = mapOf<String, Any?>("sampleRate" to sampleRate, "bitDepth" to bitDepth, "codec" to codec)
        val hiRes = qualityLabel.contains("Hi-Res", ignoreCase = true) || LibraryIndex.isHiResTrack(trackMeta)
        val lossless = hiRes || qualityLabel.contains("无损") || LibraryIndex.isLosslessTrack(trackMeta)
        val trackKey = preferences.portableStatsKey(track)
        val source = ListeningStats.normalizeSource(track.toOnlineTrack().sourceId, trackKey)
        return ListeningStats.normalizeEvent(
            ListeningStats.PlayEvent(
                id = session.eventId,
                trackKey = trackKey,
                title = track.title.ifBlank { "未知曲目" },
                artist = track.artist,
                album = track.album,
                source = source,
                playedAt = session.startedAt,
                listenedSec = listenedSec,
                durationSec = durationSec,
                hiRes = hiRes,
                lossless = lossless,
                codec = codec,
                device = "android",
            ),
        )
    }

    private fun sampleStatsElapsed(session: StatsSession) {
        val now = SystemClock.elapsedRealtime()
        if (session.lastAnchorElapsedMs > 0L) {
            val delta = (now - session.lastAnchorElapsedMs).coerceIn(0L, 2_500L)
            session.listenedMs += delta
        }
        session.lastAnchorElapsedMs = now
        val playerDur = player.duration.takeIf { it > 0L && it != C.TIME_UNSET }?.let { (it / 1000L).toInt() } ?: 0
        if (playerDur > 0) session.durationSec = playerDur
    }

    private fun commitStatsSession(session: StatsSession) {
        val event = buildStatsEvent(session) ?: return
        if (event.listenedSec <= session.lastCommittedSec) return
        session.lastCommittedSec = event.listenedSec
        statsWrites.trySend(event)
    }

    private val statsOrigin by lazy { com.nckik.music.data.localStatsPrefix(this) }

    private fun startOrResumeStatsSession() {
        val track = currentTrack() ?: return
        val existing = statsSession
        if (existing != null && existing.track.id != track.id) {
            flushStatsSession(clear = true)
        }
        val active = statsSession ?: run {
            val startedAt = System.currentTimeMillis()
            val id = "${statsOrigin}${startedAt}_${ListeningStats.fnv1a32(track.id)}"
            StatsSession(
                eventId = id,
                track = track,
                startedAt = startedAt,
                durationSec = kotlin.math.round(track.durationSec).toInt().coerceAtLeast(0),
            ).also { statsSession = it }
        }
        active.lastAnchorElapsedMs = SystemClock.elapsedRealtime()
        statsTickJob?.cancel()
        statsTickJob = scope.launch {
            while (isActive && player.isPlaying) {
                delay(1_000L)
                val current = statsSession ?: break
                if (currentTrack()?.id != current.track.id) break
                sampleStatsElapsed(current)
                if (current.lastCommittedSec == 0) commitStatsSession(current)
            }
        }
    }

    private fun pauseStatsSession() {
        statsTickJob?.cancel()
        statsTickJob = null
        val active = statsSession ?: return
        sampleStatsElapsed(active)
        active.lastAnchorElapsedMs = 0L
        commitStatsSession(active)
    }

    private fun flushStatsSession(clear: Boolean) {
        statsTickJob?.cancel()
        statsTickJob = null
        val active = statsSession ?: return
        if (active.lastAnchorElapsedMs > 0L) {
            sampleStatsElapsed(active)
            active.lastAnchorElapsedMs = 0L
        }
        commitStatsSession(active)
        if (clear) statsSession = null
    }

    private fun publishCardMetadata() {
        val metadata = controls.mediaMetadata
        val events = Player.Events(androidx.media3.common.FlagSet.Builder().add(Player.EVENT_MEDIA_METADATA_CHANGED).build())
        for (listener in controlListeners) {
            listener.onMediaMetadataChanged(metadata)
            listener.onEvents(controls, events)
        }
    }

    private fun updateArtwork() {
        val uri = player.currentMediaItem?.mediaMetadata?.artworkUri
        val entry = currentTrack()?.queueEntryId
        if (coverRequest.matches(uri, entry)) return
        coverRetry?.cancel()
        coverRetry = null
        coverRequest = NotificationCoverRequest(uri, entry)
        sessionCover = artworkLoader.publishCover(null)
        widgetSource = null
        widgetCover = null
        refreshWidgetTexture()
        islandPresenter.updateArtwork(uri, if (entry == null) null else artworkLoader.placeholder.bitmap)
        publishCardMetadata()
        if (uri != null) loadCurrentCover(coverRequest, 0)
    }

    private fun loadCurrentCover(request: NotificationCoverRequest<Uri>, attempt: Int) {
        val uri = request.key ?: return
        fun current() = scope.isActive && request.accepts(coverRequest,
            player.currentMediaItem?.mediaMetadata?.artworkUri, currentTrack()?.queueEntryId)
        val future = artworkLoader.loadArtwork(uri)
        future.addListener({
            if (!current()) return@addListener
            val artwork = runCatching { future.get() }.getOrNull()
            if (artwork == null) {
                val remote = currentTrack()?.let { notificationCoverUrls(it).isNotEmpty() } == true
                val wait = request.retryDelay(attempt, remote) ?: return@addListener
                coverRetry = scope.launch {
                    delay(wait)
                    if (current()) loadCurrentCover(request, attempt + 1)
                }
                return@addListener
            }
            widgetSource = artwork.bitmap
            sessionCover = artworkLoader.publishCover(artwork)
            islandPresenter.updateArtwork(uri, artwork.bitmap)
            updateWidget()
            refreshWidgetTexture()
            publishCardMetadata()
        }, mainExecutorCompat)
    }

    private val mainExecutorCompat by lazy { androidx.core.content.ContextCompat.getMainExecutor(this) }

    private fun updateRhythm() {
        val enabled = rhythmClients.isNotEmpty() && player.isPlaying
        processor.enabled = enabled
        if (!enabled) {
            rhythmJob?.cancel()
            rhythmJob = null
            rhythmState.value = RhythmFrame.SILENT
        } else if (rhythmJob == null) {
            rhythmJob = scope.launch {
                while (isActive) {
                    processor.takeFrame()?.let { rhythmState.value = it }
                    delay(33)
                }
            }
        }
    }

    private fun renegotiateOutput(releaseUsb: Boolean = false) {
        val prepared = player.playbackState == Player.STATE_READY || player.playbackState == Player.STATE_BUFFERING
        // 与渲染器共用播放线程。停止、交还设备、重新准备按顺序执行，不依赖下一帧触发 configure。
        switchUsbOutput(prepared, releaseUsb, player::stop, {
            android.os.Handler(player.playbackLooper).post { usbSink.releaseExclusive() }
        }, player::prepare)
        applyReplayGain()
    }

    private fun applyVolume() {
        player.volume = if (usbSink.isExclusiveActive()) {
            if (exclusiveMutedState) 0f else 1f
        } else {
            (replayLevel * manualGain * sleepGain).toFloat()
        }
    }

    private fun applyReplayGain() {
        val track = currentTrack()
        val playback = ReplayGain.Playback(isExclusive = usbSink.isExclusiveActive(), vol = 1.0, muted = false)
        val gain = ReplayGain.computeRgGain(ReplayGain.Track(track?.replayGain), gainSettings, playback)
        replayLevel = gain.gain
        applyVolume()
        publishAudioPath()
    }

    @Synchronized
    private fun updateEffectivePeq(): EffectivePeq {
        val label = usbSink.currentAudioPath().outputDeviceLabel.ifBlank { outputLabel }
        val resolved = Peq.resolveEffectivePeq(
            when {
                peqTempBypass -> peqConfig.copy(enabled = false)
                usbSink.isExclusiveActive() -> peqConfig.copy(bypassBitPerfect = true)
                else -> peqConfig
            },
            label, usbSink.isExclusiveActive(), usbSink.isBitPerfectActive(),
        )
        // 相同参数不重复下发，保留滤波器延迟状态。
        if (appliedPeq != resolved) {
            peqProcessor.updateEffective(resolved)
            appliedPeq = resolved
            effectivePeqState.value = resolved
        }
        return resolved
    }

    private fun publishAudioPath(inputFormat: Format? = player.audioFormat) {
        val track = currentTrack()
        val format = inputFormat.takeIf { track != null }
        val path = if (track == null) AudioPathSnapshot() else usbSink.currentAudioPath()
        // 解析音源、切歌和重新协商 DAC 时输出路径可能暂时为空，不能在这段时间反复释放网络锁。
        // Media3 根据播放意图和缓冲状态持有锁，暂停、停止和释放时自动归还。
        val needsNetwork = track?.isOnline == true && (path.exclusiveActive || usbSink.mode != UsbExclusiveMode.Off)
        if (networkWake != needsNetwork) {
            player.setWakeMode(if (needsNetwork) C.WAKE_MODE_NETWORK else C.WAKE_MODE_LOCAL)
            networkWake = needsNetwork
        }
        val bypass = path.exclusiveActive && gainSettings.replayGain != "off"
        val gain = ReplayGain.computeRgGain(
            ReplayGain.Track(track?.replayGain), gainSettings, ReplayGain.Playback(path.exclusiveActive, 1.0, false),
        )
        val peq = updateEffectivePeq()
        val nextIndex = if (player.repeatMode == Player.REPEAT_MODE_ONE) player.currentMediaItemIndex else player.nextMediaItemIndex
        val next = if (nextIndex in 0 until player.mediaItemCount) player.getMediaItemAt(nextIndex).localConfiguration?.tag as? LocalTrack else null
        val plan = transitionPlan(settings, track?.album.orEmpty(), next?.album.orEmpty())
        val half = if (next == null || sleepBoundaryArmed || path.exclusiveActive) 0 else plan.crossfadeMs / 2
        fade.plan(player.duration.takeIf { it > 0 } ?: ((track?.durationSec ?: 0.0) * 1000).toLong(), half)
        val fadeLabel = when {
            path.bitPerfect -> "位完美直通已旁路淡变"
            path.exclusiveActive -> "USB 独占已旁路淡变"
            half > 0 -> "平滑过渡 ${settings.crossfadeSec}s"
            plan.mode == "gapless" -> "同专辑无间隙"
            settings.fadeOnPause -> "微淡变"
            else -> "淡变关闭"
        }
        val replay = when {
            bypass -> "USB 位完美直通已旁路 ReplayGain"
            gain.active -> String.format(java.util.Locale.ROOT, "ReplayGain %+.1f dB", gain.db)
            else -> ""
        }
        audioPathState.value = path.copy(
            sourceCodec = if (track == null) "" else codecNameFromMime(format?.sampleMimeType ?: track.mimeType)
                .ifBlank { path.sourceCodec },
            sourceSampleRateHz = format?.sampleRate?.takeIf { it > 0 } ?: path.sourceSampleRateHz,
            sourceBitDepth = format?.let { pcmEncodingToBitDepth(it.pcmEncoding) }?.takeIf { it > 0 } ?: path.sourceBitDepth,
            sourceChannels = format?.channelCount?.takeIf { it > 0 } ?: path.sourceChannels,
            sourceQualityLabel = streamQualityLabelState.value, isOnline = track?.isOnline == true,
            replayGainMode = gainSettings.replayGain, replayGainDb = gain.db.takeIf { gain.active },
            replayGainBypassed = bypass,
            fadeLabel = fadeLabel,
            dspLabel = listOf(replay, fadeLabel, peq.dspSummary(), path.dspLabel.takeUnless { it == "直通" }.orEmpty())
                .filter(String::isNotBlank).joinToString(" · ").ifEmpty { "原始 PCM 直通" },
            engineKind = if (!path.exclusiveActive && bufferSizes.enabled) OutputEngineKind.LowLatency else path.engineKind,
            outputDeviceLabel = usbSink.currentAudioPath().outputDeviceLabel.ifBlank { outputLabel },
        )
    }

    private fun clearPendingGap() {
        gapJob?.cancel()
        gapJob = null
    }

    private fun applyGapless(enabled: Boolean) {
        player.pauseAtEndOfMediaItems = !enabled || sleepBoundaryArmed
        if (enabled && gapJob != null) {
            clearPendingGap()
            player.play()
        }
    }

    private fun setSleepBoundary(armed: Boolean): Boolean {
        if (armed && (player.currentMediaItem == null || player.playbackState == Player.STATE_ENDED)) return false
        sleepBoundaryArmed = armed
        publishAudioPath()
        player.pauseAtEndOfMediaItems = armed || !gaplessEnabled
        return true
    }

    private fun finishSleepBoundary() {
        // 播放器在音频边界直接停住，避免无缝播放提前输出下一曲。
        setSleepBoundary(false)
        timer.cancel()
        fallbackNotices.tryEmit("定时睡眠已生效，已暂停播放")
    }

    private inner class SessionCallback : MediaSession.Callback {
        @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
        override fun onPlayerCommandRequest(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            playerCommand: Int,
        ): Int {
            if (playerCommand == Player.COMMAND_STOP || playerCommand == Player.COMMAND_PLAY_PAUSE) {
                android.util.Log.d("PlaybackService", "会话指令 $playerCommand state=${player.playbackState}")
            }
            // 只有外部的播放、重试和切歌命令经过会话。自动跳过直接调用播放器，不能重置本轮记录。
            when (playerCommand) {
                Player.COMMAND_PREPARE, Player.COMMAND_PLAY_PAUSE, Player.COMMAND_SEEK_TO_MEDIA_ITEM,
                Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> skipGuard.reset()
            }
            if (cancelsPlaybackGap(playerCommand)) clearPendingGap()
            return super.onPlayerCommandRequest(session, controller, playerCommand)
        }

        override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
            if (session.isMediaNotificationController(controller)) {
                val commands = MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS.buildUpon()
                    .add(heart).add(overlay).build()
                return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                    .setAvailableSessionCommands(commands).build()
            }
            if (isAppController(controller)) return super.onConnect(session, controller)
            // 系统媒体控件保留传输控制，曲库条目仅由应用内控制器设置。
            val commands = MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS.buildUpon()
                .removeAll(Player.COMMAND_SET_MEDIA_ITEM, Player.COMMAND_CHANGE_MEDIA_ITEMS, Player.COMMAND_SET_VOLUME)
                .build()
            return MediaSession.ConnectionResult.AcceptedResultBuilder(session).setAvailablePlayerCommands(commands).build()
        }

        override fun onCustomCommand(
            session: MediaSession, controller: MediaSession.ControllerInfo,
            customCommand: SessionCommand, args: Bundle,
        ): ListenableFuture<SessionResult> {
            if (!session.isMediaNotificationController(controller)) {
                return super.onCustomCommand(session, controller, customCommand, args)
            }
            when (customCommand) {
                heart -> {
                    val track = currentTrack() ?: return Futures.immediateFuture(SessionResult(SessionError.ERROR_INVALID_STATE))
                    scope.launch {
                        runCatching { withContext(Dispatchers.IO) { preferences.toggleFavorite(track.toTrackReference(), false) } }
                            .onSuccess { historyRevision.value++ }
                            .onFailure { android.widget.Toast.makeText(this@PlaybackService, "保存红心失败，请重试", android.widget.Toast.LENGTH_SHORT).show() }
                    }
                }
                overlay -> {
                    if (desktopLyricConfigState.value?.enabled != true && !android.provider.Settings.canDrawOverlays(this@PlaybackService)) {
                        android.widget.Toast.makeText(this@PlaybackService, "请在系统设置中允许本应用显示悬浮窗", android.widget.Toast.LENGTH_LONG).show()
                        return Futures.immediateFuture(SessionResult(SessionError.ERROR_PERMISSION_DENIED))
                    }
                    changeDesktopLyrics { it.copy(enabled = !it.enabled) }
                }
                else -> return super.onCustomCommand(session, controller, customCommand, args)
            }
            return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
        }

        override fun onAddMediaItems(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            mediaItems: List<MediaItem>,
        ): ListenableFuture<List<MediaItem>> {
            if (!isAppController(controller)) {
                return Futures.immediateFailedFuture(SecurityException("仅应用内控制器可以设置播放队列"))
            }
            return try {
                val items = mediaItems.map { item ->
                    val raw = requireNotNull(item.requestMetadata.extras?.getString(TRACK_EXTRA))
                    val track = Json.decodeFromString(LocalTrack.serializer(), raw).copy(queueEntryId = ++nextQueueEntryId)
                    if (item.requestMetadata.extras?.getBoolean("resumeEntry") == true) resumeEntry = track.queueEntryId
                    val uri = if (track.isOnline) {
                        Uri.parse("$ONLINE_SCHEME://${Uri.encode(track.id)}").buildUpon()
                            .appendQueryParameter("item", (++nextStreamId).toString()).build()
                    } else {
                        Uri.parse(track.uri).also { require(it.scheme == "content") { "本地曲目必须使用 content URI" } }
                    }
                    val start = ((track.startSec ?: 0.0) * 1000).roundToLong()
                    val clip = MediaItem.ClippingConfiguration.Builder().setStartPositionMs(start)
                    track.endSec?.let { end ->
                        clip.setEndPositionMs((end * 1000).roundToLong().coerceAtLeast(start + 1))
                    }
                    val metadata = MediaMetadata.Builder()
                        .setTitle(track.title)
                        .setArtist(track.artist)
                        .setAlbumTitle(track.album)
                        .setArtworkUri(TrackArtworkLoader.artworkUri(track))
                        .build()
                    MediaItem.Builder().setMediaId(track.id).setUri(uri).setTag(track)
                        .setClippingConfiguration(clip.build()).setMediaMetadata(metadata).build()
                }
                artworkTracks.stage(items.associate { item ->
                    checkNotNull(item.mediaMetadata.artworkUri) to checkNotNull(item.localConfiguration?.tag as? LocalTrack)
                })
                synchronized(streamRequests) {
                    for (item in items) {
                        val config = checkNotNull(item.localConfiguration)
                        if (config.uri.scheme == ONLINE_SCHEME) {
                            streamRequests[config.uri] = StreamRequest(config.tag as LocalTrack)
                        }
                    }
                }
                Futures.immediateFuture(items)
            } catch (error: IllegalArgumentException) {
                Futures.immediateFailedFuture(error)
            }
        }

        private fun isAppController(controller: MediaSession.ControllerInfo): Boolean =
            controller.uid == Process.myUid() && controller.packageName == packageName
    }

    companion object {
        private const val ONLINE_SCHEME = "nckik-online"
        private const val TRACK_EXTRA = "com.nckik.music.LOCAL_TRACK"
        internal val sceneSettings = MutableStateFlow<AppSettingsState?>(null)

        fun rememberDevice() {
            val service = activeService ?: return
            service.refreshOutput()
            service.rememberScene()
            fallbackNotices.tryEmit("已记住 ${service.outputLabel} 的音频配置")
        }

        internal fun changeQueue(action: () -> Unit) {
            val service = activeService
            if (service == null) action() else service.manual(action = action)
        }

        internal fun updateAudioSettings(next: AppSettingsState) {
            val service = activeService ?: return
            val key = service.scene?.key
            val old = service.settings
            if (key != null && key in old.deviceProfiles && key !in next.deviceProfiles) service.forgotten = true
            if (old.fadeOnPause && !next.fadeOnPause) {
                val finishPause = service.fadeIntent.isPendingPause
                service.resetManual()
                if (finishPause) service.player.pause()
            }
            service.settings = next
            if (old.flowBlur != next.flowBlur || old.flowStrength != next.flowStrength || old.flowingLight != next.flowingLight) {
                service.refreshWidgetTexture()
            }
            service.refreshCard()
            sceneSettings.value = null
            if (!old.deviceProfilesEnabled && next.deviceProfilesEnabled) {
                service.scene = null
                service.refreshOutput()
            }
            service.publishAudioPath()
        }

        private val fallbackNotices = MutableSharedFlow<String>(extraBufferCapacity = 4)
        internal val fallbackNoticeFlow = fallbackNotices.asSharedFlow()
        private val historyRevision = MutableStateFlow(0L)
        internal val historyRevisionFlow = historyRevision.asStateFlow()
        private val statsRevision = MutableStateFlow(0L)
        internal val statsRevisionFlow = statsRevision.asStateFlow()
        private val queueState = MutableStateFlow<List<LocalTrack>>(emptyList())
        internal val queueFlow = queueState.asStateFlow()

        internal fun protectedOfflineId(): String? {
            val player = activeService?.player ?: return null
            return player.currentMediaItem?.mediaId?.takeUnless {
                player.playbackState == Player.STATE_ENDED ||
                    (player.playbackState == Player.STATE_IDLE && !player.playWhenReady)
            }
        }

        // 直接改服务端的单个媒体项，保留队列位置和正在播放的解码器。
        internal fun replaceOfflineItems(oldId: String, saved: LocalTrack) {
            val service = activeService ?: return
            val player = service.player
            check(protectedOfflineId() != oldId)
            for (i in 0 until player.mediaItemCount) {
                val item = player.getMediaItemAt(i)
                if (item.mediaId != oldId) continue
                val prior = item.localConfiguration?.tag as? LocalTrack ?: continue
                val track = saved.copy(queueEntryId = prior.queueEntryId, radioItem = prior.radioItem)
                val artwork = TrackArtworkLoader.artworkUri(track)
                val metadata = item.mediaMetadata.buildUpon().setTitle(track.title).setArtist(track.artist)
                    .setAlbumTitle(track.album).setArtworkUri(artwork).build()
                service.artworkTracks.stage(mapOf(artwork to track))
                player.replaceMediaItem(i, item.buildUpon().setMediaId(track.id).setUri(track.uri)
                    .setTag(track).setMediaMetadata(metadata).build())
            }
        }

        internal fun refreshTags(track: LocalTrack) {
            val service = activeService ?: return
            val player = service.player
            for (i in 0 until player.mediaItemCount) {
                val item = player.getMediaItemAt(i)
                if (item.mediaId != track.id) continue
                val artwork = TrackArtworkLoader.artworkUri(track)
                val metadata = item.mediaMetadata.buildUpon().setTitle(track.title)
                    .setArtist(track.artist).setAlbumTitle(track.album).setArtworkUri(artwork).build()
                service.artworkTracks.stage(mapOf(artwork to track))
                val entry = item.localConfiguration?.tag as? LocalTrack ?: continue
                player.replaceMediaItem(i, item.buildUpon().setTag(track.copy(queueEntryId = entry.queueEntryId,
                    radioItem = entry.radioItem)).setMediaMetadata(metadata).build())
            }
            queueState.value = queueState.value.map { if (it.id == track.id) track.copy(queueEntryId = it.queueEntryId, radioItem = it.radioItem) else it }
            if (player.currentMediaItem?.mediaId == track.id) service.applyReplayGain()
        }
        private val streamQualityLabelState = MutableStateFlow("")
        val streamQualityLabelFlow: StateFlow<String> = streamQualityLabelState.asStateFlow()
        private val errorDetailState = MutableStateFlow<String?>(null)
        internal val errorDetailFlow = errorDetailState.asStateFlow()
        private val rhythmState = MutableStateFlow(RhythmFrame.SILENT)
        val rhythmFlow = rhythmState.asStateFlow()
        private val timerState = MutableStateFlow(SleepTimerState())
        val sleepTimer = timerState.asStateFlow()

        // 服务和控制器均使用主线程。
        private val rhythmClients = mutableSetOf<Any>()
        @Volatile private var activeService: PlaybackService? = null
        @Volatile private var peqConfig = PeqConfig()
        @Volatile private var peqTempBypass = false
        private val effectivePeqState = MutableStateFlow(Peq.resolveEffectivePeq(peqConfig, ""))
        val effectivePeqFlow: StateFlow<EffectivePeq> = effectivePeqState.asStateFlow()

        fun updatePeqConfig(config: PeqConfig) {
            peqConfig = config
            val service = activeService
            if (service != null) service.publishAudioPath()
            else effectivePeqState.value = Peq.resolveEffectivePeq(config, "")
        }

        fun setPeqTempBypass(bypass: Boolean) {
            peqTempBypass = bypass
            activeService?.publishAudioPath()
        }

        private val audioPathState = MutableStateFlow(AudioPathSnapshot())
        val audioPathFlow: StateFlow<AudioPathSnapshot> = audioPathState.asStateFlow()
        data class Practice(val rate: Float = 1f, val a: Long? = null, val b: Long? = null)
        private val practiceState = MutableStateFlow(Practice())
        val practice: kotlinx.coroutines.flow.StateFlow<Practice> = practiceState
        private var loopJob: kotlinx.coroutines.Job? = null

        fun speed(rate: Float) {
            val service = activeService ?: return
            if (rate !in .5f..2f || rate == practice.value.rate) return
            practiceState.value = practice.value.copy(rate = rate)
            service.player.setPlaybackSpeed(rate)
            applyPracticeOutput(service, usbOverride ?: service.settings.usbExclusive)
        }

        fun setLoop(start: Long? = null, end: Long? = null): Boolean {
            val service = activeService ?: return false
            val player = service.player
            if (!validPracticeRange(start, end, player.duration)) return false
            loopJob?.cancel()
            loopJob = null
            practiceState.value = practice.value.copy(a = start, b = end)
            if (start != null && end != null) {
                player.seekTo(start)
                loopJob = service.scope.launch {
                    while (isActive) {
                        if (player.isPlaying && player.currentPosition >= end - 35 * practice.value.rate) player.seekTo(start)
                        delay(if (player.isPlaying) 25L else 120L)
                    }
                }
            }
            return true
        }
        fun markStart() = setLoop(activeService?.player?.currentPosition ?: -1L)
        fun markEnd() = practice.value.a?.let { setLoop(it, activeService?.player?.currentPosition) } ?: false

        private var usbOverride: UsbExclusiveMode? = null
        private var cacheOverride: StreamCacheLimit? = null
        private var gainOverride: ReplayGain.Settings? = null
        // 只保留应用上下文，服务销毁时释放缓存和数据库。
        @android.annotation.SuppressLint("StaticFieldLeak")
        private var cache: OnlineAudioCacheStore? = null

        @Synchronized
        private fun sharedCache(context: Context): OnlineAudioCacheStore =
            cache ?: OnlineAudioCacheStore(context.applicationContext).also { cache = it }

        fun updateStreamCacheLimit(limit: StreamCacheLimit) {
            cacheOverride = limit
            val service = activeService ?: return
            if (service.streamCacheLimit == limit) return
            service.streamCacheLimit = limit
            service.cacheLimits.trySend(limit)
        }

        fun currentStreamCacheBytes(context: Context): Long = sharedCache(context).currentCacheBytes()
        fun clearStreamCache(context: Context): Long = sharedCache(context).clearCache()

        fun retryUsbOutput() {
            val service = activeService ?: return
            if (service.usbSink.mode != UsbExclusiveMode.Off && !service.usbSink.isExclusiveActive()) {
                service.renegotiateOutput()
            }
        }

        fun updateUsbExclusiveMode(mode: UsbExclusiveMode) {
            usbOverride = mode
            applyPracticeOutput(activeService ?: return, mode)
        }

        private fun applyPracticeOutput(service: PlaybackService, preferred: UsbExclusiveMode) {
            val target = practiceOutput(practice.value.rate, preferred)
            if (service.usbSink.mode == target) return
            service.usbSink.mode = target
            service.renegotiateOutput(releaseUsb = target == UsbExclusiveMode.Off)
        }

        fun setDacHardwareVolume(percent: Int): Boolean {
            val service = activeService ?: return false
            val clamped = percent.coerceIn(0, 100)
            val ok = service.usbSink.setExclusiveOutputVolume(clamped, clamped <= 0)
            if (ok) {
                // USB 硬件控制传输在后台 IO 线程执行，ExoPlayer 与音频路径状态更新必须切回主线程。
                service.scope.launch {
                    if (activeService !== service || !service.scope.isActive ||
                        service.usbSink.mode == UsbExclusiveMode.Off || !service.usbSink.isExclusiveActive()
                    ) return@launch
                    service.exclusiveMutedState = clamped <= 0
                    service.lastVolume = clamped / 100.0
                    service.setSystemVolumeSilently(clamped)
                    service.applyVolume()
                    service.publishAudioPath()
                }
            }
            return ok
        }

        fun queryUsbDacInfo(context: Context): UsbDacInfo? {
            val official = UsbBitPerfectController().queryUsbDacCapabilities(context)
            val usb = activeService?.uacEngine?.dacInfo ?: UsbUacEngine(context).inspectConnectedDac() ?: return official
            if (official == null) return usb
            return usb.copy(
                audioDeviceId = official.audioDeviceId,
                supportsOfficialBitPerfect = official.supportsOfficialBitPerfect,
                supportedSampleRates = (official.supportedSampleRates + usb.supportedSampleRates).distinct().sorted(),
            )
        }

        fun requestUsbDacPermission(context: Context, deviceName: String): Boolean {
            val engine = UsbUacEngine(context)
            val device = engine.connectedDevices().firstOrNull { it.deviceName == deviceName } ?: return false
            return engine.requestPermission(context, device)
        }

        private var gainSettings = ReplayGain.Settings()
        private var gaplessEnabled = true
        private var lowLatencyOverride: Boolean? = null
        private var liveUpdatesOverride: Boolean? = null
        private var actionOverride: UnplayableTrackAction? = null
        private val desktopLyricConfigState = MutableStateFlow<DesktopLyricConfig?>(null)
        val desktopLyricConfigFlow: StateFlow<DesktopLyricConfig?> = desktopLyricConfigState.asStateFlow()
        private var desktopAppearance: Pair<Int, Typeface?>? = null

        @MainThread
        fun updateUnplayableAction(action: UnplayableTrackAction) {
            actionOverride = action
            activeService?.unplayableAction = action
        }

        @MainThread
        fun updateDesktopLyricConfig(config: DesktopLyricConfig) {
            val next = config.normalized()
            desktopLyricConfigState.value = next
            activeService?.desktopLyricOverlay?.updateConfig(next)
            activeService?.refreshButtons()
        }

        @MainThread
        fun updateDesktopLyricTrack(
            trackId: String?, lines: List<LyricLine>, clipStartSec: Double, durationSec: Double,
            offsetSec: Double, fallbackTitle: String,
        ) {
            val service = activeService ?: return
            // 控制器与服务的切歌回调可能交错，旧曲目的异步结果不得覆盖新标题。
            if (trackId != service.currentTrack()?.id) return
            service.desktopTrackId = trackId
            service.cardLines = lines
            service.cardOffset = offsetSec
            service.desktopLyricOverlay.updateTrack(lines, clipStartSec, durationSec, offsetSec, fallbackTitle)
            service.syncDesktopPlayback()
        }

        @MainThread
        fun updateDesktopLyricAppearance(accentColor: Int, typeface: Typeface?) {
            desktopAppearance = accentColor to typeface
            activeService?.desktopLyricOverlay?.updateAppearance(accentColor, typeface)
        }

        fun setRhythmEnabled(client: Any, enabled: Boolean) {
            if (enabled) rhythmClients.add(client) else rhythmClients.remove(client)
            activeService?.updateRhythm()
        }

        fun updateReplayGain(mode: String, preampDb: Double) {
            gainSettings = ReplayGain.Settings(mode, preampDb, rgBypassBitPerfect = true)
            gainOverride = gainSettings
            activeService?.applyReplayGain()
        }

        fun updateGapless(enabled: Boolean) {
            if (gaplessEnabled == enabled) return
            gaplessEnabled = enabled
            activeService?.applyGapless(enabled)
        }

        fun updateLowLatencyAudio(enabled: Boolean) {
            lowLatencyOverride = enabled
            activeService?.bufferSizes?.enabled = enabled
            activeService?.publishAudioPath()
        }

        fun updateLiveUpdates(enabled: Boolean) {
            liveUpdatesOverride = enabled
            activeService?.islandPresenter?.updateEnabled(enabled)
        }

        internal fun refreshLiveUpdates() {
            activeService?.islandPresenter?.refresh()
        }

        internal fun setSleepTimer(minutes: Int): Boolean {
            val service = activeService ?: return false
            service.startTimer(minutes)
            return true
        }

        internal fun extendSleepTimer() {
            activeService?.timer?.extend(SystemClock.elapsedRealtime())
        }

        internal fun sleepAfterCurrent(): Boolean {
            val service = activeService ?: return false
            if (!service.setSleepBoundary(true)) return false
            service.timerJob?.cancel()
            service.timer.boundary()
            return true
        }

        internal fun resetStatsSession() {
            activeService?.apply {
                statsTickJob?.cancel()
                statsSession = null
                if (player.isPlaying) startOrResumeStatsSession()
            }
        }

        internal fun onWidgetAdded(needsBackdrop: Boolean) {
            val service = activeService ?: return
            if (service.widgetCover == null || (needsBackdrop && service.widgetBackdrop == null)) {
                service.refreshWidgetTexture()
            }
        }

        internal fun checkpointNow() { activeService?.checkpoint() }

        internal fun requestItem(track: LocalTrack): MediaItem = requestItem(track, false)

        internal fun requestItem(track: LocalTrack, resume: Boolean): MediaItem = MediaItem.Builder()
            .setMediaId(track.id)
            .setRequestMetadata(MediaItem.RequestMetadata.Builder().setExtras(Bundle().apply {
                if (resume) putBoolean("resumeEntry", true)
                putString(TRACK_EXTRA, Json.encodeToString(LocalTrack.serializer(), track))
            }).build())
            .build()
    }
}

// 仅用于明确的停止请求。USB 切换输出时的内部 stop/prepare 必须保留原播放意图。
internal inline fun Player.stopAndClearIntent(clearGap: () -> Unit, resetTransition: () -> Unit) {
    clearGap()
    resetTransition()
    pause()
    stop()
}

// 网络、资源及容器错误属于取流失败。音频设备、系统和渲染器故障仍交给重试条处理。
internal fun isStreamFailure(code: Int): Boolean = when (code) {
    PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
    PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
    PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE,
    PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
    PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
    PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
    PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
    PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
    PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED -> true
    else -> false
}

@androidx.annotation.OptIn(UnstableApi::class)
private class LowLatencyBufferSizeProvider(
    @Volatile var enabled: Boolean,
    private val officialUsb: () -> Boolean,
) : DefaultAudioSink.AudioTrackBufferSizeProvider {
    private val standard = DefaultAudioTrackBufferSizeProvider.Builder().build()
    private val lowLatency = DefaultAudioTrackBufferSizeProvider.Builder()
        .setMinPcmBufferDurationUs(40_000)
        .setMaxPcmBufferDurationUs(120_000)
        .setPcmBufferMultiplicationFactor(1)
        .build()

    // 播放线程在配置音频输出时读取开关，现有输出可继续播放。
    private var requestLowLatency = false

    override fun getBufferSizeInBytes(
        minBufferSizeInBytes: Int,
        encoding: Int,
        outputMode: Int,
        pcmFrameSize: Int,
        sampleRate: Int,
        bitrate: Int,
        maxAudioTrackPlaybackSpeed: Double,
    ): Int {
        val usb = officialUsb() && outputMode == DefaultAudioSink.OUTPUT_MODE_PCM
        requestLowLatency = enabled && !usb && outputMode == DefaultAudioSink.OUTPUT_MODE_PCM
        val provider = if (requestLowLatency) lowLatency else standard
        val size = provider.getBufferSizeInBytes(
            minBufferSizeInBytes, encoding, outputMode, pcmFrameSize, sampleRate, bitrate, maxAudioTrackPlaybackSpeed,
        )
        return if (usb) usbOutputBufferBytes(size, sampleRate, pcmFrameSize) else size
    }

    fun createAudioTrack(config: AudioSink.AudioTrackConfig, attributes: AudioAttributes, sessionId: Int): AudioTrack {
        if (requestLowLatency && !officialUsb() && !config.tunneling && !config.offload && Util.isEncodingLinearPcm(config.encoding)) {
            val fastTrack = runCatching {
                AudioTrack.Builder()
                    .setAudioAttributes(attributes.getAudioAttributesV21().audioAttributes)
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setEncoding(config.encoding)
                            .setSampleRate(config.sampleRate)
                            .setChannelMask(config.channelConfig)
                            .build(),
                    )
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .setBufferSizeInBytes(config.bufferSize)
                    .setSessionId(sessionId)
                    .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
                    .build()
            }.getOrNull()
            if (fastTrack != null) return fastTrack
        }
        return DefaultAudioSink.AudioTrackProvider.DEFAULT.getAudioTrack(config, attributes, sessionId)
    }
}

@androidx.annotation.OptIn(UnstableApi::class)
private class TrackArtworkLoader(
    private val context: Context,
    private val scope: CoroutineScope,
    private val trackForUri: (Uri) -> LocalTrack?,
) : BitmapLoader {
    class Artwork(val bitmap: Bitmap, val jpeg: ByteArray)

    // 系统卡片单独复用占位图，不写入曲目缓存或小组件。
    val placeholder by lazy {
        // 系统会把封面横向铺满整张媒体卡片，按真实封面尺寸绘制以免放大模糊。
        val bitmap = Bitmap.createBitmap(COVER_SIZE, COVER_SIZE, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(0xff414753.toInt())
        context.getDrawable(com.nckik.music.R.drawable.ic_stat_music)?.apply {
            val inset = COVER_SIZE * 5 / 24
            setBounds(inset, inset, COVER_SIZE - inset, COVER_SIZE - inset)
            draw(Canvas(bitmap))
        }
        Artwork(bitmap, jpeg(bitmap))
    }

    private val cache = LruCache<Uri, Artwork>(16)
    private val pending = mutableMapOf<Uri, ListenableFuture<Artwork>>()

    @Volatile private var publishedCover: Artwork? = null

    fun publishCover(art: Artwork?): ByteArray? {
        publishedCover = art
        return art?.jpeg
    }

    override fun supportsMimeType(mimeType: String): Boolean = mimeType.startsWith("image/")

    override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> {
        // 系统歌词每换一句都会发布元数据，复用已解码的同一张封面。
        if (placeholder.jpeg.contentEquals(data)) return Futures.immediateFuture(placeholder.bitmap)
        val current = publishedCover
        if (current != null && current.jpeg.contentEquals(data)) return Futures.immediateFuture(current.bitmap)
        return submit { decode(data)?.let(::squareCover) ?: throw IOException("无法解码媒体封面") }
    }

    override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> =
        Futures.transform(loadArtwork(uri), { it.bitmap }, Runnable::run)

    // 直接交付同一份位图和压缩数据，防止高速切歌时主线程二次查询已被淘汰的缓存。
    fun loadArtwork(uri: Uri): ListenableFuture<Artwork> = synchronized(pending) {
        cache.get(uri)?.let { return@synchronized Futures.immediateFuture(it) }
        pending[uri]?.let { return@synchronized Futures.nonCancellationPropagating(it) }
        val track = trackForUri(uri)
        val future = submit {
            val bitmap = when (uri.scheme) {
                ART_SCHEME -> track?.let {
                    if (it.id.isPrivateTrack) return@let null
                    val local = if (it.isOnline) null else LocalLibraryScanner.loadCoverBitmap(context, it, DECODE_SIZE)
                    local ?: notificationCoverUrls(it).firstNotNullOfOrNull { url -> RemoteArtworkLoader.load(url, COVER_SIZE) }
                }
                "https" -> RemoteArtworkLoader.load(uri.toString(), COVER_SIZE)
                "content" -> LocalLibraryScanner.decodeCover(DECODE_SIZE) { options ->
                    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
                }
                else -> null
            }?.let(::squareCover) ?: throw IOException("无法读取曲目封面")
            Artwork(bitmap, jpeg(bitmap)).also { cache.put(uri, it) }
        }
        pending[uri] = future
        future.addListener({ synchronized(pending) { pending.remove(uri) } }, Runnable::run)
        Futures.nonCancellationPropagating(future)
    }

    private fun <T : Any> submit(load: suspend () -> T): ListenableFuture<T> {
        val result = SettableFuture.create<T>()
        scope.launch(Dispatchers.IO) {
            try {
                if (!result.isCancelled) result.set(load())
            } catch (error: CancellationException) {
                result.cancel(false)
                throw error
            } catch (error: Exception) {
                result.setException(error)
            }
        }.invokeOnCompletion { error -> if (error != null) result.cancel(false) }
        return result
    }

    private fun decode(bytes: ByteArray): Bitmap? =
        LocalLibraryScanner.decodeCover(DECODE_SIZE) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, it) }

    private fun squareCover(bitmap: Bitmap): Bitmap {
        if (bitmap.width == COVER_SIZE && bitmap.height == COVER_SIZE) return bitmap
        val edge = minOf(bitmap.width, bitmap.height)
        val left = (bitmap.width - edge) / 2
        val top = (bitmap.height - edge) / 2
        val square = Bitmap.createBitmap(COVER_SIZE, COVER_SIZE, Bitmap.Config.ARGB_8888)
        Canvas(square).drawBitmap(bitmap, Rect(left, top, left + edge, top + edge),
            Rect(0, 0, COVER_SIZE, COVER_SIZE), Paint(Paint.FILTER_BITMAP_FLAG))
        return square
    }

    private fun jpeg(bitmap: Bitmap): ByteArray {
        val output = ByteArrayOutputStream()
        for (quality in 90 downTo 10 step 10) {
            output.reset()
            if (bitmap.compress(Bitmap.CompressFormat.JPEG, quality, output) && output.size() <= 200 * 1024) {
                return output.toByteArray()
            }
        }
        throw IOException("无法压缩曲目封面")
    }

    companion object {
        private const val ART_SCHEME = "nckik-art"
        private const val COVER_SIZE = 512
        private const val DECODE_SIZE = COVER_SIZE * 2

        fun artworkUri(track: LocalTrack): Uri {
            return Uri.Builder().scheme(ART_SCHEME).authority("cover").appendPath(notificationCoverKey(track)).build()
        }
    }
}

/**
 * 同步微淡入/微淡出过渡期间的播放意图：
 * - `play()` 在调用 `player.play()` 前预置淡入起始音量会同步触发 `EVENT_VOLUME_CHANGED`，
 *   此时对外返回 `playWhenReady = true`，避免 MediaSession 回推旧的暂停态造成按钮闪烁。
 * - `pause()` 在 90ms 淡出完成前对外返回 `playWhenReady = false` 且 `isPlaying = false`，
 *   避免淡出音量步进期间回推旧的播放态造成按钮闪烁。
 */
internal class ManualFadeIntent {
    private var pendingPlayWhenReady: Boolean? = null

    val isPendingPause: Boolean
        get() = pendingPlayWhenReady == false

    fun keepTransitionOnPlay(ready: Boolean, active: Boolean) = ready && active && !isPendingPause

    fun beginPlay() {
        pendingPlayWhenReady = true
    }

    fun beginPause() {
        pendingPlayWhenReady = false
    }

    fun clear() {
        pendingPlayWhenReady = null
    }

    fun clearIfPause() {
        if (pendingPlayWhenReady == false) pendingPlayWhenReady = null
    }

    fun effectivePlayWhenReady(actual: Boolean): Boolean = pendingPlayWhenReady ?: actual

    fun effectiveIsPlaying(actual: Boolean): Boolean = if (pendingPlayWhenReady == false) false else actual
}
