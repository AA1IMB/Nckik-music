package com.nckik.music.audio

import android.content.ComponentName
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.os.Looper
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
import com.nckik.music.core.Theme
import com.nckik.music.data.AppPreferencesStore
import com.nckik.music.data.AppSettingsState
import com.nckik.music.data.BindingSaveResult
import com.nckik.music.data.LocalLibraryScanner
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.LyricLine
import com.nckik.music.data.LyricMatchStore
import com.nckik.music.data.toOnlineTrack
import com.nckik.music.data.trackSourceId
import com.nckik.music.sources.OnlineTrack
import com.nckik.music.sources.SourceRegistry
import com.nckik.music.data.isPrivateTrack
import com.nckik.music.sources.coverUrl
import com.nckik.music.sources.toLyricLines
import com.nckik.music.storage.AccountAvatarLoader
import com.nckik.music.storage.RemoteArtworkLoader
import com.nckik.music.storage.SecureCredentialStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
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
    val stoppedOrEnded: Boolean = false,
    val positionSec: Double = 0.0,
    val durationSec: Double = 0.0,
    val lyrics: List<LyricLine> = emptyList(),
    val cover: Bitmap? = null,
    val coverAccent: String? = null,
    val error: String? = null,
    val streamQualityLabel: String = "",
    val seekRevision: Long = 0L,
) {
    /** 同名歌词与内嵌歌词使用底层音频文件的时间轴。 */
    val lyricPositionSec: Double get() = positionSec + (currentTrack?.startSec ?: 0.0)
}

// 停止和播完后底层仍可能保留播放请求，缓冲期间则应允许用户直接暂停。
internal fun effectivePlayWhenReady(playWhenReady: Boolean, playbackState: Int): Boolean =
    playWhenReady && playbackState != Player.STATE_IDLE && playbackState != Player.STATE_ENDED

internal fun Player.playFromCurrentState() {
    if (mediaItemCount == 0) return
    if (playbackState == Player.STATE_ENDED) seekToDefaultPosition()
    if (playbackState == Player.STATE_IDLE) prepare()
    play()
}

internal fun Player.toggleWidgetPlayback() {
    if (effectivePlayWhenReady(playWhenReady, playbackState)) pause() else playFromCurrentState()
}

// 播放中会话同步可能短暂落后于上一帧。真实跳转和暂停定位不受该阈值限制。
internal fun stablePlaybackPositionSec(
    lastSec: Double,
    sampleSec: Double,
    playing: Boolean,
    discontinuity: Boolean = false,
): Double {
    if (!sampleSec.isFinite()) return if (discontinuity) 0.0 else lastSec
    val next = sampleSec.coerceAtLeast(0.0)
    // 毫秒转为秒后，容许 1 纳秒的浮点误差，确保恰好回跳 350 毫秒也能重置。
    return if (playing && !discontinuity && lastSec - next < .35 - 1e-9) maxOf(lastSec, next) else next
}

// 逐帧读取和低频状态发布共享上次采样值，避免用 60 毫秒前的位置判断回跳幅度。
internal class PlaybackPositionClock {
    var positionSec = 0.0
        private set
    var seekRevision = 0L
        private set

    fun sample(positionMs: Long, playing: Boolean, sameTrack: Boolean = true): Double {
        val sample = if (positionMs == C.TIME_UNSET) Double.NaN else positionMs / 1000.0
        positionSec = stablePlaybackPositionSec(positionSec, sample, playing, discontinuity = !sameTrack)
        return positionSec
    }

    fun seekTo(positionMs: Long) {
        seekRevision++
        sample(positionMs, playing = false)
    }
}

internal fun playMode(player: Player): String = when {
    player.shuffleModeEnabled -> "shuffle"
    player.repeatMode == Player.REPEAT_MODE_ONE -> "one"
    player.repeatMode == Player.REPEAT_MODE_ALL -> "loop"
    else -> "seq"
}

internal fun shouldLoadLyrics(uiVisible: Boolean, desktopEnabled: Boolean, playing: Boolean): Boolean =
    uiVisible || (desktopEnabled && playing)

internal fun LocalTrack.clipLyrics(lines: List<LyricLine>): List<LyricLine> {
    val start = startSec ?: 0.0
    return if (start == 0.0 && endSec == null) lines
    else lines.filter { it.t >= start && (endSec == null || it.t < endSec) }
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
    private val lyricMatches: LyricMatchStore = LyricMatchStore(context.applicationContext.filesDir),
) : AutoCloseable {
    private data class PendingQueue(val tracks: List<LocalTrack>, val index: Int, val play: Boolean, val positionMs: Long, val resume: Boolean)

    private val appContext = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val mutableState = MutableStateFlow(PlaybackUiState())
    val state = mutableState.asStateFlow()
    val rhythmFlow = PlaybackService.rhythmFlow
    val streamQualityLabelFlow = PlaybackService.streamQualityLabelFlow
    val sleepTimer = PlaybackService.sleepTimer
    internal val fallbackNoticeFlow = PlaybackService.fallbackNoticeFlow
    internal val historyRevisionFlow = PlaybackService.historyRevisionFlow
    internal val statsRevisionFlow = PlaybackService.statsRevisionFlow

    private var controller: MediaController? = null
    private var settings = initialSettings ?: AppSettingsState()
    private var pendingMode = initialSettings?.playMode
    private var pendingQueue: PendingQueue? = null
    private val rhythmClient = Any()
    private var uiVisible = false
    private var closed = false
    private val positionClock = PlaybackPositionClock()
    private var ticker: Job? = null
    private var coverJob: Job? = null
    private var lyricJob: Job? = null
    private var desktopTypeface: Typeface? = null
    private var rememberedLyrics = false
    private var showingAutoLyrics = false
    // 仅在主线程访问。空列表也表示一次手动选择，切歌后仍优先于原词和自动匹配。
    private val lyricOverrides = LinkedHashMap<String, List<LyricLine>>(64, .75f, true)
    private val coverCache = object : LruCache<String, Bitmap>(4 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount
    }

    private val playerListener = object : Player.Listener {
        override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
            // 包含外部控制器跳转和同一媒体项的单曲循环，普通时钟校准不重置。
            if (reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION) {
                positionClock.seekTo(newPosition.positionMs)
            }
        }

        override fun onEvents(player: Player, events: Player.Events) {
            if (events.size() == 1 && events.contains(Player.EVENT_VOLUME_CHANGED)) return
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
            PlaybackService.updatePeqConfig(it.peq)
            PlaybackService.updateReplayGain(it.replayGain, it.rgPreamp)
            PlaybackService.updateGapless(it.gapless)
            PlaybackService.updateUsbExclusiveMode(it.usbExclusive)
            PlaybackService.updateStreamCacheLimit(it.streamCacheLimit)
            PlaybackService.updateLowLatencyAudio(it.lowLatencyAudio)
            PlaybackService.updateLiveUpdates(it.liveUpdatesEnabled)
            PlaybackService.updateUnplayableAction(it.trackAction)
            PlaybackService.updateDesktopLyricConfig(it.desktopLyrics)
            syncDesktopAppearance()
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

    internal fun handoffState(): PlaybackUiState {
        val current = state.value
        val player = controller
        if (player == null || current.currentIndex != player.currentMediaItemIndex && current.queue.isNotEmpty() ||
            !sameQueue(player, current.queue)) {
            throw com.nckik.music.data.LanTransferException("播放队列正在更新，请稍后重试")
        }
        return current.copy(positionSec = player.currentPosition.coerceAtLeast(0) / 1000.0, isPlaying = player.isPlaying)
    }

    fun setQueue(tracks: List<LocalTrack>, startIndex: Int = 0, playWhenReady: Boolean = true, positionMs: Long = C.TIME_UNSET, resume: Boolean = false) {
        if (closed) return
        if (resume && pendingQueue != null) return
        val request = PendingQueue(tracks.toList(), startIndex, playWhenReady, positionMs, resume)
        val player = controller
        if (player == null) pendingQueue = request else PlaybackService.changeQueue {
            if (controller === player && !closed) submitQueue(player, request)
        }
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

    /** 弱网或在线取流失败时原地重试当前曲目。 */
    fun retryCurrentTrack() {
        val player = controller ?: return
        val queue = PlaybackService.queueFlow.value
        val index = player.currentMediaItemIndex
        val track = queue.getOrNull(index)
        if (track != null && track.isOnline && queue.size == player.mediaItemCount && track.id == player.currentMediaItem?.mediaId) {
            val positionMs = player.currentPosition.coerceAtLeast(0L)
            player.setMediaItems(queue.map(PlaybackService::requestItem), index, positionMs)
            player.prepare()
            player.play()
        } else if (player.mediaItemCount > 0) {
            player.prepare()
            player.play()
        }
    }

    /** 在播放队列内调整曲目顺序（不中断当前播放，提交前校验队列快照与曲目身份一致）。 */
    fun moveQueueItem(fromIndex: Int, toIndex: Int, expectedTrackId: String? = null, expectedQueue: List<LocalTrack>? = null) {
        val player = controller ?: return
        val queue = PlaybackService.queueFlow.value
        val count = player.mediaItemCount
        if (count != queue.size || fromIndex == toIndex || fromIndex !in 0 until count || toIndex !in 0 until count) return
        if (expectedQueue != null && !sameQueue(player, expectedQueue)) return
        if (expectedTrackId != null) {
            if (queue[fromIndex].id != expectedTrackId || player.getMediaItemAt(fromIndex).mediaId != expectedTrackId) return
        }
        player.moveMediaItem(fromIndex, toIndex)
    }

    private fun sameQueue(player: Player, expected: List<LocalTrack>): Boolean {
        val actual = PlaybackService.queueFlow.value
        return expected.size == player.mediaItemCount && expected.size == actual.size && expected.indices.all {
            val row = expected[it]
            row.queueEntryId == actual[it].queueEntryId && player.getMediaItemAt(it).mediaId == row.id && actual[it].id == row.id
        }
    }

    fun playSelectedNext(original: List<LocalTrack>, selected: Set<Int>, current: Int, mode: String,
                         undo: Boolean = false): Boolean {
        val player = controller ?: return false
        if (current !in original.indices || (selected - current).isEmpty() ||
            selected.any { it !in original.indices }) return false
        val expected = if (undo) QueueEdits.ordered(original, current, selected) else original
        if (!sameQueue(player, expected)) return false
        if (!undo && (player.currentMediaItemIndex != current || playMode(player) != mode)) return false
        val moves = QueueEdits.next(original.size, current, selected)
        for ((from, end, destination) in if (undo) QueueEdits.inverse(moves) else moves)
            player.moveMediaItems(from, end, destination)
        return true
    }

    // 按原下标操作，保留正在播放的媒体项。撤销只补回删除项，不重新加载音频。
    fun editQueue(original: List<LocalTrack>, selected: Set<Int>, undo: Boolean): Boolean {
        val player = controller ?: return false
        if (selected.isEmpty() || selected.any { it !in original.indices }) return false
        val expected = if (undo) original.filterIndexed { i, _ -> i !in selected } else original
        if (!sameQueue(player, expected)) return false
        val groups = QueueEdits.ranges(selected)
        if (undo) {
            for (range in groups) player.addMediaItems(range.first, range.map { PlaybackService.requestItem(original[it]) })
        } else {
            if (player.currentMediaItemIndex in selected) return false
            for (range in groups.asReversed()) player.removeMediaItems(range.first, range.last + 1)
        }
        return true
    }

    fun removeQueueItem(index: Int, expectedTrackId: String? = null, expectedQueue: List<LocalTrack>? = null) {
        val player = controller ?: return
        val queue = PlaybackService.queueFlow.value
        val count = player.mediaItemCount
        if (count != queue.size || index !in 0 until count) return
        if (expectedQueue != null && !sameQueue(player, expectedQueue)) return
        if (expectedTrackId != null) {
            if (queue[index].id != expectedTrackId || player.getMediaItemAt(index).mediaId != expectedTrackId) return
        }
        player.removeMediaItem(index)
    }

    fun play() {
        pendingQueue = pendingQueue?.copy(play = true)
        controller?.playFromCurrentState()
    }

    fun pause() {
        // 连接尚未完成时也要取消待提交队列的自动播放。
        pendingQueue = pendingQueue?.copy(play = false)
        controller?.pause()
    }

    fun setSleepTimer(minutes: Int) = PlaybackService.setSleepTimer(minutes)
    fun extendSleepTimer() = PlaybackService.extendSleepTimer()
    fun sleepAfterCurrent() = PlaybackService.sleepAfterCurrent()

    internal fun readLyricPositionSec(trackId: String, revision: Long): Double? {
        val player = controller ?: return null
        val state = mutableState.value
        val track = state.currentTrack?.takeIf { it.id == trackId } ?: return null
        // 旧歌词页可能在跳转后的重组之前再请求一帧，不能把新位置画到退场行上。
        if (revision != positionClock.seekRevision || player.currentMediaItem?.mediaId != trackId) return null
        return positionClock.sample(player.currentPosition, player.isPlaying) + (track.startSec ?: 0.0)
    }

    fun seekTo(positionSec: Double) {
        val player = controller ?: return
        if (!positionSec.isFinite() || !player.isCommandAvailable(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)) return
        val positionMs = (positionSec.coerceAtLeast(0.0) * 1000).roundToLong()
        val duration = player.duration
        val targetMs = if (duration >= 0) positionMs.coerceAtMost(duration) else positionMs
        val before = positionClock.seekRevision
        player.seekTo(targetMs)
        // 有些跳转没有同步回调。即使只回退几毫秒，也立即一起发布目标位置和跳转序号。
        if (positionClock.seekRevision == before) positionClock.seekTo(targetMs)
        if (mutableState.value.seekRevision != positionClock.seekRevision) {
            mutableState.value = mutableState.value.copy(
                positionSec = positionClock.positionSec, seekRevision = positionClock.seekRevision,
            )
        }
    }

    // 由会话增量追加，保留正在解码的曲目及其播放位置。
    internal fun insertTracks(tracks: List<LocalTrack>, next: Boolean = false): Boolean {
        val player = controller ?: return false
        if (tracks.isEmpty()) return false
        val count = player.mediaItemCount
        val at = if (next && count > 0) (player.currentMediaItemIndex + 1).coerceIn(0, count) else count
        player.addMediaItems(at, tracks.map(PlaybackService::requestItem))
        return true
    }

    internal fun removePendingRadio(keep: Set<String>, remove: (LocalTrack) -> Boolean = { true }) {
        val player = controller ?: return
        val queue = PlaybackService.queueFlow.value
        if (player.currentMediaItemIndex !in queue.indices || !sameQueue(player, queue)) return
        val indices = QueueEdits.pendingRadio(queue, player.currentMediaItemIndex, keep, remove)
        for (range in QueueEdits.ranges(indices).asReversed())
            player.removeMediaItems(range.first, range.last + 1)
    }

    internal fun trimRadioHistory() {
        val player = controller ?: return
        if (player.currentMediaItemIndex > 40) player.removeMediaItems(0, player.currentMediaItemIndex - 20)
    }

    fun playQueueItem(index: Int) {
        val player = controller ?: return
        if (index !in 0 until player.mediaItemCount) return
        if (index == player.currentMediaItemIndex) {
            play()
            return
        }
        skipTo(index)
        if (!player.playWhenReady) player.play()
    }

    private fun skipTo(index: Int) {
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
            !rememberedLyrics && track.id !in lyricOverrides &&
            (current.lyrics.isEmpty() || showingAutoLyrics || track.toOnlineTrack().sourceId == "bilibili")
        val refreshAppearance = this.settings.customTheme != settings.customTheme ||
            this.settings.themeMode != settings.themeMode || !this.settings.desktopLyrics.enabled && settings.desktopLyrics.enabled
        this.settings = settings
        PlaybackService.updateUsbExclusiveMode(settings.usbExclusive)
        PlaybackService.updateStreamCacheLimit(settings.streamCacheLimit)
        PlaybackService.updateUnplayableAction(settings.trackAction)
        PlaybackService.updateDesktopLyricConfig(settings.desktopLyrics)
        if (refreshAppearance) syncDesktopAppearance()
        PlaybackService.updatePeqConfig(settings.peq)
        PlaybackService.updateReplayGain(settings.replayGain, settings.rgPreamp)
        PlaybackService.updateGapless(settings.gapless)
        PlaybackService.updateAudioSettings(settings)
        PlaybackService.updateLowLatencyAudio(settings.lowLatencyAudio)
        PlaybackService.updateLiveUpdates(settings.liveUpdatesEnabled)
        if (mutableState.value.playMode != settings.playMode) setPlayMode(settings.playMode)
        if (refreshLyrics) reloadLyrics() else {
            syncDesktopTrack()
            updateAssets(track)
        }
        updateRhythm()
    }

    internal fun updateDesktopTypeface(typeface: Typeface?) {
        desktopTypeface = typeface
        syncDesktopAppearance()
    }

    private fun syncDesktopAppearance() {
        val accent = Theme.resolveThemeTokens(settings.customTheme, settings.themeMode, mutableState.value.coverAccent).accent
        PlaybackService.updateDesktopLyricAppearance(Color.parseColor(accent), desktopTypeface)
    }

    private fun syncDesktopTrack() {
        val state = mutableState.value
        val track = state.currentTrack ?: return
        PlaybackService.updateDesktopLyricTrack(
            track.id, state.lyrics, track.startSec ?: 0.0, state.durationSec,
            settings.lyricOffsets[track.id] ?: 0.0, track.title,
        )
    }

    internal fun applyMatchedLyrics(track: LocalTrack, lines: List<LyricLine>) {
        if (closed) return
        lyricOverrides[track.id] = lines
        if (lyricOverrides.size > 64) lyricOverrides.remove(lyricOverrides.keys.first())
        if (mutableState.value.currentTrack?.id != track.id) return
        lyricJob?.cancel()
        rememberedLyrics = true
        showingAutoLyrics = false
        mutableState.value = mutableState.value.copy(lyrics = track.clipLyrics(lines))
        syncDesktopTrack()
    }

    internal fun clearMatchedLyrics(track: LocalTrack) = applyMatchedLyrics(track, emptyList())

    internal fun restoreDefaultLyrics(trackId: String) {
        lyricOverrides.remove(trackId)
        if (mutableState.value.currentTrack?.id == trackId) reloadLyrics()
    }

    /** 备份导入或扫描重绑后失效受影响曲目的内存歌词覆盖，并在命当前播放曲目时立即重载。 */
    internal fun invalidateLyrics(trackIds: Set<String>) {
        if (closed || trackIds.isEmpty()) return
        for (id in trackIds) lyricOverrides.remove(id)
        if (mutableState.value.currentTrack?.id in trackIds) reloadLyrics()
    }

    private fun reloadLyrics() {
        lyricJob?.cancel()
        lyricJob = null
        rememberedLyrics = false
        showingAutoLyrics = false
        mutableState.value = mutableState.value.copy(lyrics = emptyList())
        syncDesktopTrack()
        updateAssets(mutableState.value.currentTrack)
    }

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
        if (request.resume && player.mediaItemCount != 0) return
        val items = request.tracks.mapIndexed { i, track -> PlaybackService.requestItem(track, request.resume && i == index) }
        if (!request.play) player.pause()
        player.setMediaItems(items, index, request.positionMs)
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

    private fun syncState() {
        val player = controller
        val queue = PlaybackService.queueFlow.value
        val index = player?.currentMediaItemIndex ?: -1
        val id = player?.currentMediaItem?.mediaId
        val previous = mutableState.value
        // 移动/移除队列曲目时 MediaController 索引与 queueFlow 可能存在短暂异步差，按 mediaId 保底定位避免误清空当前曲目资源。
        val track = queue.getOrNull(index)?.takeIf { it.id == id }
            ?: id?.let { mediaId ->
                previous.currentTrack?.takeIf { it.id == mediaId }
                    ?: queue.firstOrNull { it.id == mediaId }
            }
        val sameTrack = previous.currentTrack == track
        mutableState.value = previous.copy(
            isConnected = player != null,
            queue = queue,
            currentIndex = if (player != null && player.mediaItemCount > 0) index else -1,
            currentTrack = track,
            playMode = player?.let(::playMode) ?: pendingMode ?: previous.playMode,
            isPlaying = player?.isPlaying == true,
            playWhenReady = player != null && effectivePlayWhenReady(player.playWhenReady, player.playbackState),
            isBuffering = player?.playbackState == Player.STATE_BUFFERING,
            stoppedOrEnded = player?.playbackState == Player.STATE_ENDED ||
                (player?.playbackState == Player.STATE_IDLE && !player.playWhenReady),
            positionSec = positionClock.sample(player?.currentPosition ?: 0L, player?.isPlaying == true, sameTrack),
            seekRevision = positionClock.seekRevision,
            durationSec = player?.duration?.takeIf { it >= 0 }?.div(1000.0) ?: track?.durationSec ?: 0.0,
            streamQualityLabel = if (track?.isOnline == true) streamQualityLabelFlow.value else "",
            lyrics = if (sameTrack) previous.lyrics else emptyList(),
            cover = previous.cover.takeIf { sameTrack },
            coverAccent = previous.coverAccent.takeIf { sameTrack },
            error = if (player == null) previous.error else if (player.playerError != null) {
                // 自动跳过时服务会清空错误，只显示跳过提示，不闪现重试条。
                PlaybackService.errorDetailFlow.value ?: player.playerError?.localizedMessage?.takeUnless { track?.isOnline == true }
            } else null,
        )
        if (!sameTrack) {
            showingAutoLyrics = false
            rememberedLyrics = false
            lyricJob?.cancel()
            lyricJob = null
            coverJob?.cancel()
            coverJob = null
            syncDesktopAppearance()
        }
        if (!sameTrack || settings.desktopLyrics.enabled || previous.durationSec != mutableState.value.durationSec) syncDesktopTrack()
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
                    val player = controller ?: break
                    val previous = mutableState.value
                    if (player.currentMediaItem?.mediaId != previous.currentTrack?.id ||
                        previous.seekRevision != positionClock.seekRevision
                    ) continue
                    val position = positionClock.sample(player.currentPosition, player.isPlaying)
                    mutableState.value = previous.copy(positionSec = position)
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
        if (track == null) return
        val backgroundLyrics = settings.desktopLyrics.enabled || settings.notificationLyrics
        val loadLyricsNow = shouldLoadLyrics(uiVisible, backgroundLyrics, mutableState.value.isPlaying)
        // 开启悬浮窗后，暂停或短暂缓冲时让在途请求完成。完成的任务也标记本曲已尝试过。
        if (!uiVisible && !backgroundLyrics && lyricJob?.isActive == true) {
            lyricJob?.cancel()
            lyricJob = null
        }
        if (loadLyricsNow && lyricJob == null && !rememberedLyrics) {
            val override = lyricOverrides[track.id]
            val autoMatch = settings.bilAutoLyric
            lyricJob = scope.launch {
                val lyrics = withContext(Dispatchers.IO) { loadLyrics(track, override, autoMatch) }
                if (mutableState.value.currentTrack?.id != track.id) return@launch
                showingAutoLyrics = lyrics.automatic
                rememberedLyrics = lyrics.remembered
                mutableState.value = mutableState.value.copy(lyrics = track.clipLyrics(lyrics.lines))
                syncDesktopTrack()
            }
        }
        if (track.id.isPrivateTrack) return
        if (!uiVisible && (!settings.desktopLyrics.enabled || settings.customTheme.accentMode != "cover")) {
            // 失败的远端封面仅在下次进入前台或切歌后重试，普通播放事件不会重复请求。
            if (coverJob?.isActive == true || (mutableState.value.cover == null && !track.coverUrl.isNullOrBlank())) {
                coverJob?.cancel()
                coverJob = null
            }
            return
        }
        if (!loadLyricsNow) return
        if (coverJob == null) {
            coverJob = scope.launch {
                // 请求大图时先沿用列表缩略图，避免弱网等待期间封面空白。
                val preview = if (track.isOnline) track.coverUrl?.coverUrl()?.let(AccountAvatarLoader::cached) else null
                if (preview != null && mutableState.value.currentTrack?.id == track.id) {
                    mutableState.value = mutableState.value.copy(cover = preview)
                }
                val (cover, accent) = withContext(Dispatchers.IO) {
                    val local = if (track.isOnline) null else LocalLibraryScanner.loadCoverBitmap(appContext, track, 800)
                    val bitmap = local ?: loadOnlineCover(track.coverUrl) ?: preview
                    bitmap to bitmap?.let(::extractAccent)
                }
                if (mutableState.value.currentTrack?.id == track.id) {
                    mutableState.value = mutableState.value.copy(cover = cover, coverAccent = accent)
                    syncDesktopAppearance()
                }
            }
        }
    }

    private suspend fun loadLyrics(track: LocalTrack, override: List<LyricLine>?, autoMatch: Boolean): PlaybackLyrics =
        resolvePlaybackLyrics(
            override = override,
            remembered = { lyricMatches.load(track.id) },
            offset = track.startSec ?: 0.0,
            autoMatch = autoMatch && !track.id.isPrivateTrack,
            original = {
                if (!track.isOnline) LocalLibraryScanner.loadTrackLyrics(appContext, track)
                else {
                    val online = track.toOnlineTrack()
                    if (online.sourceId == "bilibili") emptyList()
                    else sourceRegistry.fetchLyrics(online).takeIf { it.ok }?.data?.toLyricLines().orEmpty()
                }
            },
            automatic = {
                sourceRegistry.autoMatchLyrics(track).takeIf { it.ok }?.data
                    ?.toLyricLines(track.startSec ?: 0.0).orEmpty()
            },
            resolveCandidate = { binding ->
                // 跨端备份导入的轻量配词绑定（无离线正文）按 candidateId 懒加载并落盘缓存。
                val candId = binding.candidateId ?: return@resolvePlaybackLyrics emptyList()
                val sourceId = candId.trackSourceId()
                if (sourceId == "local") return@resolvePlaybackLyrics emptyList()
                val candidate = OnlineTrack(
                    id = candId,
                    sourceId = sourceId,
                    title = binding.candidateTitle ?: track.title,
                    artist = binding.candidateArtist ?: track.artist,
                )
                val resolved = sourceRegistry.fetchCandidateLyrics(candidate).takeIf { it.ok }?.data
                    ?: return@resolvePlaybackLyrics emptyList()
                val effective = if (binding.saveTr) resolved else resolved.copy(tr = "")
                val lines = effective.toLyricLines(track.startSec ?: 0.0)
                if (lines.isNotEmpty() && lyricMatches.saveResolvedForBinding(track.id, binding, effective) == BindingSaveResult.STALE) {
                    // 联网期间用户已修改、切换译文或清除该曲目配词，丢弃过期结果；若仅磁盘缓存写入失败仍正常显示歌词。
                    return@resolvePlaybackLyrics emptyList()
                }
                lines
            },
        )

    private suspend fun loadOnlineCover(rawUrl: String?): Bitmap? {
        val url = rawUrl?.coverUrl() ?: return null
        coverCache.get(url)?.let { return it }
        val bitmap = RemoteArtworkLoader.load(url, 800) ?: return null
        currentCoroutineContext().ensureActive()
        synchronized(coverCache) {
            coverCache.put(url, bitmap)
            val keys = coverCache.snapshot().keys
            keys.take((keys.size - 24).coerceAtLeast(0)).forEach(coverCache::remove)
        }
        return bitmap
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
