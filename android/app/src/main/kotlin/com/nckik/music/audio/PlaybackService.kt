package com.nckik.music.audio

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.media.AudioFormat
import android.media.AudioTrack
import android.net.Uri
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.util.LruCache
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.BitmapLoader
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.ResolvingDataSource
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
import com.nckik.music.core.ReplayGain
import com.nckik.music.data.AppPreferencesStore
import com.nckik.music.data.LocalLibraryScanner
import com.nckik.music.data.LocalTrack
import com.nckik.music.sources.SourceRegistry
import com.nckik.music.sources.coverUrl
import com.nckik.music.storage.SecureCredentialStore
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URL
import javax.net.ssl.HttpsURLConnection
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
    private lateinit var player: ExoPlayer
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
    private val historyWrites = Channel<LocalTrack>(Channel.UNLIMITED)
    private var recordedTrack: LocalTrack? = null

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
        processor = RhythmAudioProcessor()
        val renderers = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(
                context: Context,
                enableFloatOutput: Boolean,
                enableAudioTrackPlaybackParams: Boolean,
            ): AudioSink = DefaultAudioSink.Builder(context)
                .setEnableFloatOutput(enableFloatOutput)
                .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                .setAudioProcessors(arrayOf(processor))
                .setAudioTrackBufferSizeProvider(bufferSizes)
                .setAudioTrackProvider(bufferSizes::createAudioTrack)
                .build()
        }
        val attributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()
        val http = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(12_000)
            .setReadTimeoutMs(12_000)
        val dataSource = ResolvingDataSource.Factory(DefaultDataSource.Factory(this, http), ::resolveDataSpec)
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
        player.addListener(object : Player.Listener {
            override fun onEvents(player: Player, events: Player.Events) {
                updateArtwork()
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
                synchronized(streamRequests) { updateActiveStream(mediaItem) }
                applyReplayGain()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                updateRhythm()
            }

            override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                val root = error.cause
                if ((player.currentMediaItem?.localConfiguration?.tag as? LocalTrack)?.isOnline == true) {
                    errorDetailState.value = (root as? StreamResolutionException)?.message ?: "在线音频播放失败，请重试或跨源换源"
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
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    private fun updateActiveStream(item: MediaItem?) {
        activeStreamUri = item?.localConfiguration?.uri?.takeIf { it.scheme == ONLINE_SCHEME }
        streamQualityLabelState.value = activeStreamUri?.let { streamRequests[it]?.qualityLabel }.orEmpty()
    }

    private fun resolveDataSpec(spec: DataSpec): DataSpec {
        if (spec.uri.scheme != ONLINE_SCHEME) return spec
        val request = synchronized(streamRequests) { streamRequests[spec.uri] }
            ?: throw StreamResolutionException("在线曲目已离开播放队列")
        val result = runBlocking {
            val settings = preferences.loadSettings()
            withTimeoutOrNull(45_000) {
                sourceRegistry.resolveStreamWithFallback(request.track, settings.streamQuality, settings.autoFallback)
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
        val headers = (spec.httpRequestHeaders + selection.stream.headers)
            .filterKeys { !it.equals("Cache-Control", ignoreCase = true) } + ("Cache-Control" to "no-store")
        return spec.withUri(Uri.parse(selection.stream.url)).withRequestHeaders(headers)
    }

    private class StreamResolutionException(message: String) : IOException(message)

    override fun onTaskRemoved(rootIntent: Intent?) {
        val active = gapJob != null ||
            (player.playWhenReady && (player.playbackState == Player.STATE_BUFFERING || player.playbackState == Player.STATE_READY))
        if (!active) pauseAllPlayersAndStopSelf()
    }

    override fun onDestroy() {
        activeService = null
        islandPresenter.updateEnabled(false)
        processor.enabled = false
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
        super.onDestroy()
    }

    private fun updateArtwork() {
        val uri = player.currentMediaItem?.mediaMetadata?.artworkUri
        if (uri == currentArtworkUri) return
        currentArtworkUri = uri
        islandPresenter.updateArtwork(uri, null)
        if (uri == null) return
        val future = artworkLoader.loadBitmap(uri)
        future.addListener({
            if (scope.isActive && currentArtworkUri == uri) {
                islandPresenter.updateArtwork(uri, runCatching { future.get() }.getOrNull())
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

    private fun applyReplayGain() {
        val track = player.currentMediaItem?.localConfiguration?.tag as? LocalTrack
        val playback = ReplayGain.Playback(isExclusive = false, vol = 1.0, muted = false)
        player.volume = ReplayGain.computeRgGain(ReplayGain.Track(track?.replayGain), gainSettings, playback).gain.toFloat()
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
        private val queueState = MutableStateFlow<List<LocalTrack>>(emptyList())
        internal val queueFlow = queueState.asStateFlow()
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
        private var activeService: PlaybackService? = null
        private var gainSettings = ReplayGain.Settings()
        private var gaplessEnabled = true
        private var lowLatencyOverride: Boolean? = null
        private var liveUpdatesOverride: Boolean? = null

        fun setRhythmEnabled(client: Any, enabled: Boolean) {
            if (enabled) rhythmClients.add(client) else rhythmClients.remove(client)
            activeService?.updateRhythm()
        }

        fun updateReplayGain(mode: String, preampDb: Double) {
            gainSettings = ReplayGain.Settings(mode, preampDb)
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
                    if (it.isOnline) it.coverUrl?.coverUrl()?.let(::download)
                    else LocalLibraryScanner.loadCoverBitmap(context, it, DECODE_SIZE)
                }
                "https" -> download(uri.toString())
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

    private fun submit(load: () -> Bitmap): ListenableFuture<Bitmap> {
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

    private fun download(address: String): Bitmap? {
        val url = URL(address)
        if (url.protocol != "https" || url.userInfo != null) return null
        val connection = url.openConnection() as HttpsURLConnection
        try {
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            if (connection.responseCode !in 200..299 || connection.contentLengthLong > MAX_DOWNLOAD_BYTES) return null
            val deadline = SystemClock.elapsedRealtime() + TIMEOUT_MS
            return connection.inputStream.use { input ->
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    if (SystemClock.elapsedRealtime() >= deadline) throw IOException("下载封面超时")
                    val count = input.read(buffer, 0, minOf(buffer.size, MAX_DOWNLOAD_BYTES - output.size() + 1))
                    if (count < 0) break
                    if (output.size() + count > MAX_DOWNLOAD_BYTES) return null
                    output.write(buffer, 0, count)
                }
                decode(output.toByteArray())
            }
        } finally {
            connection.disconnect()
        }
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
        private const val MAX_DOWNLOAD_BYTES = 4 * 1024 * 1024
        private const val TIMEOUT_MS = 10_000

        fun artworkUri(track: LocalTrack): Uri {
            val realUri = (track.coverUrl ?: track.albumArtUri)?.let(Uri::parse)
            if (track.isOnline && realUri?.scheme == "https") return realUri
            return Uri.Builder().scheme(ART_SCHEME).authority(track.id).build()
        }
    }
}
