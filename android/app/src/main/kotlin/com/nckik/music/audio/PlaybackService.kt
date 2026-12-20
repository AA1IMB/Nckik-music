package com.nckik.music.audio

import com.nckik.music.core.Peq
import com.nckik.music.core.PeqConfig
import com.nckik.music.core.EffectivePeq
import android.app.PendingIntent
import android.content.Context
import android.media.AudioDeviceCallback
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
import com.nckik.music.sources.coverUrl
import com.nckik.music.storage.RemoteArtworkLoader
import com.nckik.music.storage.SecureCredentialStore
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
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

@androidx.annotation.OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val bitPerfectController = UsbBitPerfectController()
    private val uacEngine by lazy { UsbUacEngine(this) }
    private lateinit var usbSink: UsbUserSpaceAudioSink
    private val cacheStore by lazy { sharedCache(applicationContext) }
    private val cacheLimits = Channel<StreamCacheLimit>(Channel.CONFLATED)
    @Volatile private var streamCacheLimit = StreamCacheLimit.Mb512
    private var widgetCover: Bitmap? = null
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

    private fun refreshOutput() {
        if (!scope.isActive) return
        val label = AudioOutputHelper.connectedOutputs(this).firstOrNull { it.active }?.label.orEmpty()
        if (label == outputLabel) return
        outputLabel = label
        publishAudioPath()
    }

    private lateinit var player: ExoPlayer
    private lateinit var peqProcessor: PeqAudioProcessor
    private var appliedPeq: EffectivePeq? = null
    private lateinit var processor: RhythmAudioProcessor
    private lateinit var bufferSizes: LowLatencyBufferSizeProvider
    private lateinit var islandPresenter: IslandPresenter
    private lateinit var artworkLoader: TrackArtworkLoader
    private var currentArtworkUri: Uri? = null
    private var session: MediaSession? = null
    private var rhythmJob: Job? = null
    private var gapJob: Job? = null
    private var sleepBoundaryArmed = false
    private lateinit var sourceRegistry: SourceRegistry
    private lateinit var preferences: AppPreferencesStore
    @Volatile private var unplayableAction = UnplayableTrackAction.Fallback
    private val skipGuard = UnplayableSkipGuard()
    private lateinit var desktopLyricOverlay: DesktopLyricOverlay
    private var desktopTrackId: String? = null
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

    // 加载线程可能早于主线程的队列变更回调打开媒体项。
    @Volatile private var queuedArtworkTracks: Map<Uri, LocalTrack> = emptyMap()
    @Volatile private var incomingArtworkTracks: Map<Uri, LocalTrack> = emptyMap()

    override fun onCreate() {
        super.onCreate()
        preferences = AppPreferencesStore(applicationContext)
        val savedSettings = preferences.loadSettings()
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
        bufferSizes = LowLatencyBufferSizeProvider(lowLatencyOverride ?: savedSettings.lowLatencyAudio)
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
                .setAudioProcessors(arrayOf(peqProcessor, processor))
                .setAudioTrackBufferSizeProvider(bufferSizes)
                .setAudioTrackProvider(bufferSizes::createAudioTrack)
                .build().let { inner ->
                    UsbUserSpaceAudioSink(
                        context, inner, usbOverride ?: savedSettings.usbExclusive, bitPerfectController, uacEngine,
                        onExclusiveDetached = {
                            scope.launch {
                                clearPendingGap()
                                player.pause()
                                fallbackNotices.tryEmit("USB DAC 已断开，已暂停播放")
                            }
                        },
                        onAudioPathChanged = {
                            // 在接收器写入首帧前切换旁路，避免位完美输出混入已调音的样本。
                            updateEffectivePeq()
                            scope.launch { applyReplayGain() }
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
        artworkLoader = TrackArtworkLoader(applicationContext, scope) { uri ->
            incomingArtworkTracks[uri] ?: queuedArtworkTracks[uri]
        }
        islandPresenter = IslandPresenter(this, player, openActivity, liveUpdatesOverride ?: savedSettings.liveUpdatesEnabled)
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
                if (player.playbackState == Player.STATE_READY && player.isPlaying) {
                    skipGuard.reset()
                    errorDetailState.value = null
                }
                syncDesktopPlayback()
                updateArtwork()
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
                queuedArtworkTracks = items.associate { item ->
                    checkNotNull(item.mediaMetadata.artworkUri) to checkNotNull(item.localConfiguration?.tag as? LocalTrack)
                }
                incomingArtworkTracks = emptyMap()
            }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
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
                if (track?.isOnline == true) {
                    val resolution = generateSequence(root) { it.cause }.filterIsInstance<StreamResolutionException>().firstOrNull()
                    if (unplayableAction == UnplayableTrackAction.Skip &&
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
        session = MediaSession.Builder(this, player)
            .setBitmapLoader(artworkLoader)
            .setSessionActivity(openActivity)
            .setCallback(SessionCallback())
            .build()
        activeService = this
        // 媒体路由切换不一定触发设备增删回调。
        scope.launch {
            while (isActive) {
                delay(1000)
                if ((player.isPlaying && peqConfig.devicePresets.isNotEmpty()) ||
                    audioPathState.subscriptionCount.value > 0
                ) refreshOutput()
            }
        }
        getSystemService(AudioManager::class.java)?.registerAudioDeviceCallback(outputCallback, null)
        refreshOutput()
        scope.launch { streamQualityLabelFlow.collect { publishAudioPath() } }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (parseWidgetCommand(intent?.action)) {
            WidgetCommand.Previous -> player.seekToPrevious()
            WidgetCommand.TogglePlayPause -> if (player.playWhenReady) player.pause() else player.play()
            WidgetCommand.Next -> player.seekToNext()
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
            isPlaying = player.isPlaying, hasTrack = track != null, cover = widgetCover,
        )
        if (snapshot == lastWidget) return
        lastWidget = snapshot
        PlaybackWidgetProvider.updateAll(this, snapshot)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    private fun currentTrack(): LocalTrack? = player.currentMediaItem?.localConfiguration?.tag as? LocalTrack

    private fun desktopPositionSec(): Double =
        player.currentPosition.coerceAtLeast(0L) / 1000.0 + (currentTrack()?.startSec ?: 0.0)

    private fun syncDesktopPlayback() {
        val track = currentTrack()
        if (track?.id != desktopTrackId) {
            desktopTrackId = track?.id
            desktopLyricOverlay.updateTrack(
                emptyList(), track?.startSec ?: 0.0, track?.durationSec ?: 0.0, 0.0, track?.title.orEmpty(),
            )
        }
        desktopLyricOverlay.updatePlayback(player.isPlaying, desktopPositionSec())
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
                sourceRegistry.resolveStreamWithAction(request.track, settings.streamQuality, unplayableAction)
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
        val active = gapJob != null ||
            (player.playWhenReady && (player.playbackState == Player.STATE_BUFFERING || player.playbackState == Player.STATE_READY))
        if (!active) pauseAllPlayersAndStopSelf()
    }

    override fun onDestroy() {
        activeService = null
        getSystemService(AudioManager::class.java)?.unregisterAudioDeviceCallback(outputCallback)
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

    private fun startOrResumeStatsSession() {
        val track = currentTrack() ?: return
        val existing = statsSession
        if (existing != null && existing.track.id != track.id) {
            flushStatsSession(clear = true)
        }
        val active = statsSession ?: run {
            val startedAt = System.currentTimeMillis()
            val id = "and_${startedAt}_${ListeningStats.fnv1a32(track.id)}"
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

    private fun updateArtwork() {
        val uri = player.currentMediaItem?.mediaMetadata?.artworkUri
        if (uri == currentArtworkUri) return
        currentArtworkUri = uri
        widgetCover = null
        islandPresenter.updateArtwork(uri, null)
        if (uri == null) return
        val future = artworkLoader.loadBitmap(uri)
        future.addListener({
            if (scope.isActive && currentArtworkUri == uri) {
                widgetCover = runCatching { future.get() }.getOrNull()
                islandPresenter.updateArtwork(uri, widgetCover)
                updateWidget()
            }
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

    private fun renegotiateOutput() {
        if (player.playbackState == Player.STATE_READY || player.playbackState == Player.STATE_BUFFERING) {
            player.stop()
            player.prepare()
        }
        applyReplayGain()
    }

    private fun applyReplayGain() {
        val track = player.currentMediaItem?.localConfiguration?.tag as? LocalTrack
        val playback = ReplayGain.Playback(isExclusive = usbSink.isExclusiveActive(), vol = 1.0, muted = false)
        val gain = ReplayGain.computeRgGain(ReplayGain.Track(track?.replayGain), gainSettings, playback)
        player.volume = if (playback.isExclusive) 1f else gain.gain.toFloat()
        publishAudioPath()
    }

    @Synchronized
    private fun updateEffectivePeq(): EffectivePeq {
        val label = usbSink.currentAudioPath().outputDeviceLabel.ifBlank { outputLabel }
        val resolved = Peq.resolveEffectivePeq(
            if (peqTempBypass) peqConfig.copy(enabled = false) else peqConfig,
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
        val bypass = path.exclusiveActive && gainSettings.replayGain != "off"
        val gain = ReplayGain.computeRgGain(
            ReplayGain.Track(track?.replayGain), gainSettings, ReplayGain.Playback(path.exclusiveActive, 1.0, false),
        )
        val peq = updateEffectivePeq()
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
            dspLabel = listOf(replay, peq.dspSummary(), path.dspLabel.takeUnless { it == "直通" }.orEmpty())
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
        player.pauseAtEndOfMediaItems = armed || !gaplessEnabled
        return true
    }

    private fun finishSleepBoundary() {
        // 播放器在音频边界直接停住，避免无缝播放提前输出下一曲。
        setSleepBoundary(false)
        sleepBoundaryState.value++
    }

    private inner class SessionCallback : MediaSession.Callback {
        @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
        override fun onPlayerCommandRequest(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            playerCommand: Int,
        ): Int {
            // 只有外部的播放、重试和切歌命令经过会话。自动跳过直接调用播放器，不能重置本轮记录。
            when (playerCommand) {
                Player.COMMAND_PREPARE, Player.COMMAND_PLAY_PAUSE, Player.COMMAND_SEEK_TO_MEDIA_ITEM,
                Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> skipGuard.reset()
            }
            if (playerCommand == Player.COMMAND_PLAY_PAUSE || playerCommand == Player.COMMAND_STOP ||
                playerCommand == Player.COMMAND_CHANGE_MEDIA_ITEMS || playerCommand == Player.COMMAND_SET_MEDIA_ITEM
            ) clearPendingGap()
            return super.onPlayerCommandRequest(session, controller, playerCommand)
        }

        override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
            if (isAppController(controller)) return super.onConnect(session, controller)
            // 系统媒体控件保留传输控制，曲库条目仅由应用内控制器设置。
            val commands = MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS.buildUpon()
                .removeAll(Player.COMMAND_SET_MEDIA_ITEM, Player.COMMAND_CHANGE_MEDIA_ITEMS, Player.COMMAND_SET_VOLUME)
                .build()
            return MediaSession.ConnectionResult.AcceptedResultBuilder(session).setAvailablePlayerCommands(commands).build()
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
                    val track = Json.decodeFromString(LocalTrack.serializer(), raw)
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
                incomingArtworkTracks = items.associate { item ->
                    checkNotNull(item.mediaMetadata.artworkUri) to checkNotNull(item.localConfiguration?.tag as? LocalTrack)
                }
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
        private val fallbackNotices = MutableSharedFlow<String>(extraBufferCapacity = 4)
        internal val fallbackNoticeFlow = fallbackNotices.asSharedFlow()
        private val historyRevision = MutableStateFlow(0L)
        internal val historyRevisionFlow = historyRevision.asStateFlow()
        private val statsRevision = MutableStateFlow(0L)
        internal val statsRevisionFlow = statsRevision.asStateFlow()
        private val queueState = MutableStateFlow<List<LocalTrack>>(emptyList())
        internal val queueFlow = queueState.asStateFlow()

        internal fun refreshTags(track: LocalTrack) {
            val service = activeService ?: return
            val player = service.player
            for (i in 0 until player.mediaItemCount) {
                val item = player.getMediaItemAt(i)
                if (item.mediaId != track.id) continue
                val artwork = TrackArtworkLoader.artworkUri(track)
                val metadata = item.mediaMetadata.buildUpon().setTitle(track.title)
                    .setArtist(track.artist).setAlbumTitle(track.album).setArtworkUri(artwork).build()
                service.queuedArtworkTracks = service.queuedArtworkTracks + (artwork to track)
                player.replaceMediaItem(i, item.buildUpon().setTag(track).setMediaMetadata(metadata).build())
            }
            queueState.value = queueState.value.map { if (it.id == track.id) track else it }
        }
        private val streamQualityLabelState = MutableStateFlow("")
        val streamQualityLabelFlow: StateFlow<String> = streamQualityLabelState.asStateFlow()
        private val errorDetailState = MutableStateFlow<String?>(null)
        internal val errorDetailFlow = errorDetailState.asStateFlow()
        private val rhythmState = MutableStateFlow(RhythmFrame.SILENT)
        val rhythmFlow = rhythmState.asStateFlow()
        private val sleepBoundaryState = MutableStateFlow(0L)
        internal val sleepBoundaryFlow = sleepBoundaryState.asStateFlow()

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
            val service = activeService ?: return
            if (service.usbSink.mode == mode) return
            service.usbSink.mode = mode
            service.renegotiateOutput()
        }

        fun setDacHardwareVolume(percent: Int): Boolean =
            activeService?.usbSink?.setDacHardwareVolume(percent.coerceIn(0, 100)) == true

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

        fun requestUsbDacPermission(context: Context): Boolean {
            val engine = UsbUacEngine(context)
            return engine.requestPermission(context, engine.connectedDevices().firstOrNull() ?: return false)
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

        internal fun armSleepBoundary(armed: Boolean): Boolean = activeService?.setSleepBoundary(armed) ?: false

        internal fun requestItem(track: LocalTrack): MediaItem = MediaItem.Builder()
            .setMediaId(track.id)
            .setRequestMetadata(MediaItem.RequestMetadata.Builder().setExtras(Bundle().apply {
                putString(TRACK_EXTRA, Json.encodeToString(LocalTrack.serializer(), track))
            }).build())
            .build()
    }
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
        requestLowLatency = enabled && outputMode == DefaultAudioSink.OUTPUT_MODE_PCM
        val provider = if (requestLowLatency) lowLatency else standard
        return provider.getBufferSizeInBytes(
            minBufferSizeInBytes, encoding, outputMode, pcmFrameSize, sampleRate, bitrate, maxAudioTrackPlaybackSpeed,
        )
    }

    fun createAudioTrack(config: AudioSink.AudioTrackConfig, attributes: AudioAttributes, sessionId: Int): AudioTrack {
        if (requestLowLatency && !config.tunneling && !config.offload && Util.isEncodingLinearPcm(config.encoding)) {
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
    private class Artwork(val bitmap: Bitmap, val jpeg: ByteArray)

    private val cache = LruCache<Uri, Artwork>(16)
    private val pending = mutableMapOf<Uri, ListenableFuture<Bitmap>>()

    override fun supportsMimeType(mimeType: String): Boolean = mimeType.startsWith("image/")

    override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> = submit {
        decode(data)?.let(::squareCover) ?: throw IOException("无法解码媒体封面")
    }

    override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> = synchronized(pending) {
        cache.get(uri)?.let { return@synchronized Futures.immediateFuture(it.bitmap) }
        pending[uri]?.let { return@synchronized Futures.nonCancellationPropagating(it) }
        val track = trackForUri(uri)
        val future = submit {
            val bitmap = when (uri.scheme) {
                ART_SCHEME -> track?.let {
                    if (it.id.isPrivateTrack) return@let null
                    val local = if (it.isOnline) null else LocalLibraryScanner.loadCoverBitmap(context, it, DECODE_SIZE)
                    local ?: it.coverUrl?.let { url -> RemoteArtworkLoader.load(url, COVER_SIZE) }
                }
                "https" -> RemoteArtworkLoader.load(uri.toString(), COVER_SIZE)
                "content" -> LocalLibraryScanner.decodeCover(DECODE_SIZE) { options ->
                    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
                }
                else -> null
            }?.let(::squareCover) ?: throw IOException("无法读取曲目封面")
            cache.put(uri, Artwork(bitmap, jpeg(bitmap)))
            bitmap
        }
        pending[uri] = future
        future.addListener({ synchronized(pending) { pending.remove(uri) } }, Runnable::run)
        Futures.nonCancellationPropagating(future)
    }

    private fun submit(load: suspend () -> Bitmap): ListenableFuture<Bitmap> {
        val result = SettableFuture.create<Bitmap>()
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
            if (track.isOnline && !track.id.isPrivateTrack) (track.coverUrl ?: track.albumArtUri)?.coverUrl()?.let { return Uri.parse(it) }
            return Uri.Builder().scheme(ART_SCHEME).authority(track.id)
                .apply { if (track.tagRevision != 0L) appendQueryParameter("rev", track.tagRevision.toString()) }.build()
        }
    }
}
