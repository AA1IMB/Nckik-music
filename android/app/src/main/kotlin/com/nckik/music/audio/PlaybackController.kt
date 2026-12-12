package com.nckik.music.audio

import android.content.ComponentName
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Looper
import android.os.SystemClock
import android.util.LruCache
import androidx.annotation.MainThread
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.nckik.music.core.Palette
import com.nckik.music.core.Queue
import com.nckik.music.data.AppPreferencesStore
import com.nckik.music.data.AppSettingsState
import com.nckik.music.data.LocalLibraryScanner
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.LyricLine
import com.nckik.music.data.toOnlineTrack
import com.nckik.music.sources.SourceRegistry
import com.nckik.music.sources.coverUrl
import com.nckik.music.sources.toLyricLines
import com.nckik.music.storage.SecureCredentialStore
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToLong

data class PlaybackUiState(
    val isConnected: Boolean = false,
    val queue: List<LocalTrack> = emptyList(),
    val currentIndex: Int = -1,
    val currentTrack: LocalTrack? = null,
    val playMode: String = "seq",
    val isPlaying: Boolean = false,
    val playWhenReady: Boolean = false,
    val isBuffering: Boolean = false,
    val positionSec: Double = 0.0,
    val durationSec: Double = 0.0,
    val lyrics: List<LyricLine> = emptyList(),
    val cover: Bitmap? = null,
    val coverAccent: String? = null,
    val error: String? = null,
    val streamQualityLabel: String = "",
) {
    /** 同名歌词与内嵌歌词使用底层音频文件的时间轴。 */
    val lyricPositionSec: Double get() = positionSec + (currentTrack?.startSec ?: 0.0)
}

/** 在主线程创建和调用。界面进入或离开前台时调用 setUiVisible。 */
@MainThread
@androidx.annotation.OptIn(UnstableApi::class)
class PlaybackController(
    context: Context,
    initialSettings: AppSettingsState? = null,
    private val sourceRegistry: SourceRegistry = SourceRegistry(
        SecureCredentialStore(context.applicationContext), AppPreferencesStore(context.applicationContext),
    ),
) : AutoCloseable {
    private data class PendingQueue(val tracks: List<LocalTrack>, val index: Int, val play: Boolean)

    private val appContext = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val mutableState = MutableStateFlow(PlaybackUiState())
    val state = mutableState.asStateFlow()
    val rhythmFlow = PlaybackService.rhythmFlow
    val streamQualityLabelFlow = PlaybackService.streamQualityLabelFlow
    internal val sleepBoundaryFlow = PlaybackService.sleepBoundaryFlow
    internal val fallbackNoticeFlow = PlaybackService.fallbackNoticeFlow
    internal val historyRevisionFlow = PlaybackService.historyRevisionFlow

    private var controller: MediaController? = null
    private var settings = initialSettings ?: AppSettingsState()
    private var pendingMode = initialSettings?.playMode
    private var pendingQueue: PendingQueue? = null
    private val rhythmClient = Any()
    private var uiVisible = false
    private var closed = false
    private var ticker: Job? = null
    private var assetJob: Job? = null
    private var loadedTrack: LocalTrack? = null
    private var lyricRevision = 0L
    private var showingAutoLyrics = false
    // 仅在主线程访问。空列表也表示一次手动选择，切歌后仍优先于原词和自动匹配。
    private val lyricOverrides = LinkedHashMap<String, List<LyricLine>>(64, .75f, true)
    private val coverCache = object : LruCache<String, Bitmap>(4 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount
    }

    private val playerListener = object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
            syncState()
        }
    }

    private val connection = MediaController.Builder(
        appContext, SessionToken(appContext, ComponentName(appContext, PlaybackService::class.java)),
    ).setApplicationLooper(Looper.getMainLooper())
        .setListener(object : MediaController.Listener {
            override fun onDisconnected(controller: MediaController) {
                if (closed) return
                this@PlaybackController.controller = null
                syncState()
                mutableState.value = mutableState.value.copy(error = "播放服务已断开连接")
            }
        }).buildAsync()

    init {
        initialSettings?.let {
            PlaybackService.updateReplayGain(it.replayGain, it.rgPreamp)
            PlaybackService.updateGapless(it.gapless)
            PlaybackService.updateLowLatencyAudio(it.lowLatencyAudio)
            PlaybackService.updateLiveUpdates(it.liveUpdatesEnabled)
        }
        scope.launch { PlaybackService.queueFlow.collect { syncState() } }
        scope.launch { PlaybackService.errorDetailFlow.collect { syncState() } }
        scope.launch { streamQualityLabelFlow.collect { syncState() } }
        connection.addListener({
            if (!closed) {
                val connected = try {
                    connection.get()
                } catch (_: Exception) {
                    mutableState.value = mutableState.value.copy(error = "无法连接播放服务")
                    null
                }
                if (connected != null) {
                    controller = connected
                    connected.addListener(playerListener)
                    pendingMode?.let { setPlayMode(it) }
                    pendingQueue?.let { submitQueue(connected, it) }
                    pendingQueue = null
                    syncState()
                }
            }
        }, ContextCompat.getMainExecutor(appContext))
    }

    fun setQueue(tracks: List<LocalTrack>, startIndex: Int = 0, playWhenReady: Boolean = true) {
        if (closed) return
        val request = PendingQueue(tracks.toList(), startIndex, playWhenReady)
        val player = controller
        if (player == null) pendingQueue = request else submitQueue(player, request)
    }

    fun reloadCurrentOnlineTrack() {
        val player = controller ?: return
        val queue = PlaybackService.queueFlow.value
        val index = player.currentMediaItemIndex
        val track = queue.getOrNull(index) ?: return
        if (!track.isOnline || queue.size != player.mediaItemCount || track.id != player.currentMediaItem?.mediaId) return
        val positionMs = player.currentPosition.coerceAtLeast(0L)
        val playWhenReady = player.playWhenReady
        player.setMediaItems(queue.map(PlaybackService::requestItem), index, positionMs)
        player.prepare()
        player.playWhenReady = playWhenReady
    }

    fun play() {
        val player = controller ?: return
        if (player.mediaItemCount == 0) return
        if (player.playbackState == Player.STATE_ENDED) player.seekToDefaultPosition()
        if (player.playbackState == Player.STATE_IDLE) player.prepare()
        player.play()
    }

    fun pause() {
        controller?.pause()
    }

    internal fun armSleepBoundary(armed: Boolean): Boolean = PlaybackService.armSleepBoundary(armed)

    internal fun readLyricPositionSec(trackId: String): Double? {
        val player = controller ?: return null
        val track = mutableState.value.currentTrack?.takeIf { it.id == trackId } ?: return null
        if (player.currentMediaItem?.mediaId != trackId) return null
        return player.currentPosition.coerceAtLeast(0L) / 1000.0 + (track.startSec ?: 0.0)
    }

    fun seekTo(positionSec: Double) {
        val player = controller ?: return
        if (!positionSec.isFinite()) return
        val positionMs = (positionSec.coerceAtLeast(0.0) * 1000).roundToLong()
        val duration = player.duration
        player.seekTo(if (duration >= 0) positionMs.coerceAtMost(duration) else positionMs)
    }

    fun skipTo(index: Int) {
        val player = controller ?: return
        if (index in 0 until player.mediaItemCount) {
            player.seekToDefaultPosition(index)
            if (player.playbackState == Player.STATE_IDLE) player.prepare()
        }
    }

    fun next() = step(1)

    fun previous() = step(-1)

    fun setPlayMode(mode: String) {
        if (closed) return
        val normalized = if (mode in Queue.MODES || mode == "loop") mode else "seq"
        val player = controller
        if (player == null) {
            pendingMode = normalized
            mutableState.value = mutableState.value.copy(playMode = normalized)
            return
        }
        pendingMode = null
        player.shuffleModeEnabled = normalized == "shuffle"
        player.repeatMode = when (normalized) {
            "one" -> Player.REPEAT_MODE_ONE
            "loop", "shuffle" -> Player.REPEAT_MODE_ALL
            else -> Player.REPEAT_MODE_OFF
        }
        syncState()
    }

    fun applySettings(settings: AppSettingsState) {
        if (closed) return
        val current = mutableState.value
        val track = current.currentTrack
        val refreshLyrics = this.settings.bilAutoLyric != settings.bilAutoLyric && track != null &&
            track.id !in lyricOverrides &&
            (current.lyrics.isEmpty() || showingAutoLyrics || track.toOnlineTrack().sourceId == "bilibili")
        this.settings = settings
        PlaybackService.updateReplayGain(settings.replayGain, settings.rgPreamp)
        PlaybackService.updateGapless(settings.gapless)
        PlaybackService.updateLowLatencyAudio(settings.lowLatencyAudio)
        PlaybackService.updateLiveUpdates(settings.liveUpdatesEnabled)
        if (mutableState.value.playMode != settings.playMode) setPlayMode(settings.playMode)
        if (refreshLyrics) {
            assetJob?.cancel()
            assetJob = null
            loadedTrack = null
            showingAutoLyrics = false
            mutableState.value = mutableState.value.copy(lyrics = emptyList())
            updateAssets(mutableState.value.currentTrack)
        }
        updateRhythm()
    }

    internal fun applyMatchedLyrics(track: LocalTrack, lines: List<LyricLine>) {
        if (closed) return
        lyricOverrides[track.id] = lines
        if (lyricOverrides.size > 64) lyricOverrides.remove(lyricOverrides.keys.first())
        if (mutableState.value.currentTrack?.id != track.id) return
        lyricRevision++
        showingAutoLyrics = false
        mutableState.value = mutableState.value.copy(lyrics = lines)
    }

    internal fun clearMatchedLyrics(track: LocalTrack) = applyMatchedLyrics(track, emptyList())

    fun setUiVisible(visible: Boolean) {
        if (closed || uiVisible == visible) return
        uiVisible = visible
        if (visible) PlaybackService.refreshLiveUpdates()
        syncState()
    }

    override fun close() {
        if (closed) return
        closed = true
        PlaybackService.setRhythmEnabled(rhythmClient, false)
        controller?.removeListener(playerListener)
        controller = null
        coverCache.evictAll()
        lyricOverrides.clear()
        scope.cancel()
        MediaController.releaseFuture(connection)
        mutableState.value = PlaybackUiState()
    }

    private fun submitQueue(player: MediaController, request: PendingQueue) {
        if (request.tracks.isEmpty()) {
            player.pause()
            player.clearMediaItems()
            return
        }
        val index = request.index.coerceIn(request.tracks.indices)
        val items = request.tracks.map(PlaybackService::requestItem)
        if (!request.play) player.pause()
        player.setMediaItems(items, index, C.TIME_UNSET)
        player.prepare()
        if (request.play) player.play()
    }

    private fun step(direction: Int) {
        val player = controller ?: return
        val mode = playMode(player)
        // 使用会话内的随机顺序，使应用和锁屏控件沿同一个队列切换。
        val shuffledIndex = if (direction > 0) player.nextMediaItemIndex else player.previousMediaItemIndex
        val index = Queue.computeStepIndex(
            player.mediaItemCount, player.currentMediaItemIndex, direction, mode, Queue.StepOptions(shuffleIndex = shuffledIndex),
        )
        skipTo(index)
    }

    private fun playMode(player: Player): String = when {
        player.shuffleModeEnabled -> "shuffle"
        player.repeatMode == Player.REPEAT_MODE_ONE -> "one"
        player.repeatMode == Player.REPEAT_MODE_ALL -> "loop"
        else -> "seq"
    }

    private fun syncState() {
        val player = controller
        val queue = PlaybackService.queueFlow.value
        val index = player?.currentMediaItemIndex ?: -1
        val id = player?.currentMediaItem?.mediaId
        val track = queue.getOrNull(index)?.takeIf { it.id == id }
        val previous = mutableState.value
        val sameTrack = previous.currentTrack == track
        mutableState.value = previous.copy(
            isConnected = player != null,
            queue = queue,
            currentIndex = if (player != null && player.mediaItemCount > 0) index else -1,
            currentTrack = track,
            playMode = player?.let(::playMode) ?: pendingMode ?: previous.playMode,
            isPlaying = player?.isPlaying == true,
            playWhenReady = player?.playWhenReady == true,
            isBuffering = player?.playbackState == Player.STATE_BUFFERING,
            positionSec = (player?.currentPosition ?: 0L).coerceAtLeast(0L) / 1000.0,
            durationSec = player?.duration?.takeIf { it >= 0 }?.div(1000.0) ?: track?.durationSec ?: 0.0,
            streamQualityLabel = if (track?.isOnline == true) streamQualityLabelFlow.value else "",
            lyrics = if (sameTrack) previous.lyrics else emptyList(),
            cover = previous.cover.takeIf { sameTrack },
            coverAccent = previous.coverAccent.takeIf { sameTrack },
            error = if (player == null) previous.error else if (player.playerError != null) {
                PlaybackService.errorDetailFlow.value ?: if (track?.isOnline == true) "在线音频播放失败"
                else player.playerError?.localizedMessage
            } else null,
        )
        if (!sameTrack) {
            showingAutoLyrics = false
            loadedTrack = null
            assetJob?.cancel()
            assetJob = null
        }
        updateAssets(track)
        updateTicker()
        updateRhythm()
    }

    private fun updateTicker() {
        if (!uiVisible || !mutableState.value.isPlaying) {
            ticker?.cancel()
            ticker = null
        } else if (ticker == null) {
            ticker = scope.launch {
                while (isActive) {
                    delay(60)
                    val position = controller?.currentPosition ?: break
                    mutableState.value = mutableState.value.copy(positionSec = position.coerceAtLeast(0L) / 1000.0)
                }
            }
        }
    }

    private fun updateRhythm() {
        val rhythm = settings.customTheme.rhythm
        val effects = rhythm.effects
        PlaybackService.setRhythmEnabled(
            rhythmClient, uiVisible && controller != null && !settings.lowMotion && rhythm.enabled &&
                rhythm.intensity > 0 && (effects.ambient || effects.bars || effects.ring),
        )
    }

    private fun updateAssets(track: LocalTrack?) {
        if (!uiVisible || track == null) {
            assetJob?.cancel()
            assetJob = null
        } else if (loadedTrack != track && assetJob?.isActive != true) {
            val revision = lyricRevision
            val bilAutoLyric = settings.bilAutoLyric
            assetJob = scope.launch {
                coroutineScope {
                    val override = lyricOverrides[track.id]
                    if (override != null) {
                        mutableState.value = mutableState.value.copy(lyrics = override)
                    } else launch {
                        val (lyrics, automatic) = withContext(Dispatchers.IO) { loadLyrics(track, bilAutoLyric) }
                        if (revision == lyricRevision && mutableState.value.currentTrack?.id == track.id) {
                            showingAutoLyrics = automatic
                            mutableState.value = mutableState.value.copy(lyrics = lyrics)
                        }
                    }
                    val (cover, accent) = withContext(Dispatchers.IO) {
                        val bitmap = if (track.isOnline) loadOnlineCover(track.coverUrl)
                        else LocalLibraryScanner.loadCoverBitmap(appContext, track)
                        bitmap to bitmap?.let(::extractAccent)
                    }
                    mutableState.value = mutableState.value.copy(cover = cover, coverAccent = accent)
                }
                loadedTrack = track
            }
        }
    }

    private suspend fun loadLyrics(track: LocalTrack, autoMatch: Boolean): Pair<List<LyricLine>, Boolean> {
        val original = if (!track.isOnline) {
            LocalLibraryScanner.loadTrackLyrics(appContext, track)
        } else {
            val online = track.toOnlineTrack()
            if (online.sourceId == "bilibili") emptyList()
            else sourceRegistry.fetchLyrics(online).takeIf { it.ok }?.data?.toLyricLines().orEmpty()
        }
        if (original.isNotEmpty() || !autoMatch) return original to false
        val matched = sourceRegistry.autoMatchLyrics(track).takeIf { it.ok }?.data
            ?.toLyricLines(track.startSec ?: 0.0).orEmpty()
        return matched to matched.isNotEmpty()
    }

    private suspend fun loadOnlineCover(rawUrl: String?): Bitmap? {
        val url = rawUrl?.coverUrl() ?: return null
        coverCache.get(url)?.let { return it }
        val bitmap = try {
            val bytes = downloadCover(url) ?: return null
            LocalLibraryScanner.decodeCover(512) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, it) }
        } catch (_: IOException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        } ?: return null
        currentCoroutineContext().ensureActive()
        synchronized(coverCache) {
            coverCache.put(url, bitmap)
            val keys = coverCache.snapshot().keys
            keys.take((keys.size - 24).coerceAtLeast(0)).forEach(coverCache::remove)
        }
        return bitmap
    }

    private suspend fun downloadCover(url: String): ByteArray? {
        val connection = URL(url).openConnection() as HttpsURLConnection
        try {
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 8_000
            connection.readTimeout = 8_000
            connection.setRequestProperty("Cache-Control", "no-store")
            val limit = 4 * 1024 * 1024
            if (connection.responseCode !in 200..299 || connection.contentLengthLong > limit) return null
            val deadline = SystemClock.elapsedRealtime() + 10_000
            return connection.inputStream.use { input ->
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val count = input.read(buffer, 0, minOf(buffer.size, limit - output.size() + 1))
                    if (count < 0) break
                    if (count > limit - output.size() || SystemClock.elapsedRealtime() >= deadline) return null
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun extractAccent(bitmap: Bitmap): String? {
        val width = minOf(bitmap.width, 24)
        val height = minOf(bitmap.height, 24)
        val rgba = IntArray(width * height * 4)
        var offset = 0
        for (y in 0 until height) {
            for (x in 0 until width) {
                val argb = bitmap.getPixel(x * bitmap.width / width, y * bitmap.height / height)
                rgba[offset++] = argb ushr 16 and 0xff
                rgba[offset++] = argb ushr 8 and 0xff
                rgba[offset++] = argb and 0xff
                rgba[offset++] = argb ushr 24
            }
        }
        return Palette.extractAccentFromRgba(rgba)
    }
}
