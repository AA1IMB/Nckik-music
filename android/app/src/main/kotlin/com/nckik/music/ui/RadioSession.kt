package com.nckik.music.ui

import com.nckik.music.audio.PlaybackController
import com.nckik.music.audio.PlaybackUiState
import com.nckik.music.core.Radio
import com.nckik.music.data.AppPreferencesStore
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.PhoneCollection
import com.nckik.music.data.RadioRecords
import com.nckik.music.data.trackSourceId
import com.nckik.music.data.toOnlineTrack
import com.nckik.music.data.toOnlinePlayableTrack
import com.nckik.music.sources.RecommendationCard
import com.nckik.music.sources.RecommendationKind
import com.nckik.music.sources.SourceErrorCode
import com.nckik.music.sources.SourceResult
import com.nckik.music.storage.MusicSourceId
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

// 手机操作和同步写入保持先后顺序。磁盘忙时只挂起待写入的协程，不阻塞主线程。
internal class RadioWrites(private val scope: CoroutineScope) {
    private val lock = Mutex()
    fun edit(block: () -> Unit) = scope.launch { lock.withLock { block() } }
    suspend fun <T> transaction(block: () -> T): T = lock.withLock { block() }
}

/** 主线程管理会话，网络请求和打分完成后重新核对音源、账号和播放意图。 */
internal class RadioSession(
    private val vm: MainViewModel, private val playback: PlaybackController,
    private val store: AppPreferencesStore, private val scope: CoroutineScope,
) {
    val active = MutableStateFlow(false)
    val starting = MutableStateFlow(false)
    private var saved: PlaybackUiState? = null
    private var startup: Job? = null
    private var request: Job? = null
    private var lastAttempt: Triple<Int, Int, String>? = null
    private var expected: String? = null
    private var key = ""
    private var startupRefill = false
    private val unavailable = mutableSetOf<String>()
    val reducedArtists = MutableStateFlow<Set<String>>(emptySet())

    private val dislikes = vm.getApplication<android.app.Application>()
        .getSharedPreferences("radio_dislikes", android.content.Context.MODE_PRIVATE)
    @Volatile private var boosted = emptySet<String>()
    @Volatile private var skipArtists = emptyList<String>()
    val undo = MutableStateFlow<(() -> Unit)?>(null)
    private val feedback = RadioWrites(scope)
    private val pendingPlayed = mutableSetOf<String>()

    fun dislike() {
        val track = playback.state.value.currentTrack ?: return
        if (!active.value) return
        val id = track.radioIdentity()
        val original = saved
        feedback.edit {
            val added = RadioRecords.keys(track.id, id).filterNot(dislikes::contains)
            dislikes.edit().apply { added.forEach { putBoolean(it, true) } }.apply()
            if (active.value && original === saved) undo.value = {
                feedback.edit { dislikes.edit().apply { added.forEach { remove(it) } }.apply() }
            }
        }
        vm.notify("已设为不感兴趣")
        playback.next()
    }
    fun similar(artist: String) {
        val old = boosted
        undo.value = { boosted = old }
        boosted += artist.trim().lowercase()
        vm.notify("本次电台将多推荐这位歌手的歌曲")
    }

    fun toggleArtist(artist: String) {
        if (!active.value || artist.isBlank()) return
        val key = artist.trim().lowercase()
        val old = reducedArtists.value
        undo.value = { reducedArtists.value = old }
        reducedArtists.value = if (key in old) old - key else old + key
        vm.notify(if (key in old) "已恢复推荐" else "本次电台将少推荐这位歌手")
    }

    private val skipped = ArrayDeque<String>()
    private val played = vm.getApplication<android.app.Application>()
        .getSharedPreferences("radio_played", android.content.Context.MODE_PRIVATE)

    fun playedIds(): Set<String> = played.all.keys

    fun dislikedIds(): Set<String> = dislikes.all.keys

    suspend fun <T> saveWithFeedback(before: PhoneCollection, after: PhoneCollection, save: (() -> Unit) -> T): T {
        if (before.played == after.played && before.disliked == after.disliked) return save {}
        return feedback.transaction { save { syncFeedback(before, after) } }
    }

    private fun syncFeedback(before: PhoneCollection, after: PhoneCollection) {
        fun update(prefs: android.content.SharedPreferences, a: Set<String>, b: Set<String>) {
            if (a == b) return
            val editor = prefs.edit()
            for (id in a - b) editor.remove(id)
            for (id in b - a) editor.putBoolean(id, true)
            if (!editor.commit()) throw java.io.IOException("无法保存电台记录")
        }
        if (before.played != playedIds() || before.disliked != dislikedIds())
            throw com.nckik.music.data.LanTransferException("电台记录已变更，请重新预览")
        try {
            update(played, before.played, after.played)
            update(dislikes, before.disliked, after.disliked)
            if (before.disliked != after.disliked) undo.value = null
        } catch (error: java.io.IOException) {
            update(played, after.played, before.played)
            update(dislikes, after.disliked, before.disliked)
            throw error
        }
    }

    fun reconcileQueue() {
        if (!active.value) return
        playback.removePendingRadio(manual) { track ->
            val key = track.radioIdentity()
            played.contains(track.id) || played.contains(key) || dislikes.contains(track.id) || dislikes.contains(key)
        }
    }

    fun mergePlayed(ids: Set<String>) = feedback.edit {
        val editor = played.edit()
        ids.forEach { if (!played.contains(it)) editor.putBoolean(it, true) }
        editor.apply()
        reconcileQueue()
    }

    fun resetHistory(source: MusicSourceId) {
        feedback.edit { resetSource(source) }
    }

    private fun resetSource(source: MusicSourceId) {
        val before = playedIds()
        val next = RadioRecords.reset(before, source.id)
        val remove = before - next
        played.edit().apply { remove.forEach { remove(it) } }.apply()
        unavailable.removeAll { it.trackSourceId() == source.id }
        lastAttempt = null
        onPlayback(playback.state.value)
        vm.notify("已重置${source.label}的电台已播记录")
    }

    private val manual = mutableSetOf<String>()
    fun keep(id: String) { if (active.value) manual += id }

    fun identity(state: MainUiState): String {
        val source = state.settings.radioSource.takeUnless { it == "follow" } ?: state.accounts.selectedSource().id
        return "$source:${state.accounts.profiles[source]?.updatedAtMs}"
    }

    private val resumeStore = AppPreferencesStore(vm.getApplication<android.app.Application>().noBackupFilesDir)
    private var launchQueue: PlaybackUiState? = null
    private var automaticRequest = false

    private fun restoreLaunchQueue(play: Boolean) {
        val original = launchQueue ?: return
        launchQueue = null
        if (playback.state.value.queue.isNotEmpty()) return
        playback.setPlayMode(original.playMode)
        playback.setQueue(original.queue, original.currentIndex, play,
            (original.positionSec * 1000).toLong(), resume = true)
    }

    fun launchFromHome() {
        startup = scope.launch {
            val ready = withTimeoutOrNull(15000) {
                vm.uiState.first { !it.loading && it.playback.isConnected }
            } ?: return@launch
            if (ready.playback.queue.isNotEmpty()) return@launch
            val snapshot = withContext(Dispatchers.IO) {
                val saved = resumeStore.loadResume() ?: return@withContext null
                // 旧版队列没有封面，按同源完整 ID 从收藏和历史补回，不按同名曲目猜测。
                val artwork = (ready.userLists.rows("favorites") + ready.userLists.rows("history"))
                    .mapNotNull { it.toOnlinePlayableTrack() }
                    .mapNotNull { item -> item.coverUrl?.let { item.id to it } }.toMap()
                saved.copy(tracks = saved.tracks.map { item ->
                    if (item.coverUrl.isNullOrBlank() && item.id in artwork) item.copy(coverUrl = artwork[item.id]) else item
                })
            }
            if (playback.state.value.queue.isNotEmpty()) return@launch
            val settings = vm.uiState.value.settings
            launchQueue = snapshot?.let {
                val point = it.position
                PlaybackUiState(queue = it.tracks, currentIndex = point.index, currentTrack = it.tracks[point.index],
                    playMode = point.playMode, positionSec = point.positionMs / 1000.0)
            }
            if (!settings.startupAutoplay || !settings.radioEnabled) {
                restoreLaunchQueue(settings.startupAutoplay)
                return@launch
            }
            if (identity(ready).startsWith("local:") && ready.tracks.isEmpty()) {
                withTimeoutOrNull(4000) { vm.uiState.first { it.tracks.isNotEmpty() } }
            }
            startup = null
            val latest = vm.uiState.value.settings
            if (!latest.startupAutoplay || !latest.radioEnabled) restoreLaunchQueue(false)
            else if (playback.state.value.queue.isEmpty()) start(automatic = true) else launchQueue = null
        }
    }

    fun settingsChanged() {
        if (key.isNotEmpty() && identity(vm.uiState.value) != key) {
            val retry = starting.value
            // 自动选曲时切换账号或来源，取消旧请求并静默恢复，不能按手动电台重试。
            if (retry && automaticRequest) {
                request?.cancel()
                restoreLaunchQueue(false)
                cancelStart()
                key = identity(vm.uiState.value)
                return
            }
            request?.cancel()
            cancelStart()
            skipped.clear()
            unavailable.clear()
            lastAttempt = null
            val previous = key
            key = identity(vm.uiState.value)
            if (retry) start()
            else if (active.value) {
                if (previous.substringBefore(':') == key.substringBefore(':')) {
                    restore()
                } else {
                    playback.removePendingRadio(manual)
                    onPlayback(playback.state.value)
                }
            }
        }
    }

    fun cancelStart() {
        launchQueue = null
        startup?.cancel()
        startup = null
        if (starting.value) request?.cancel()
        starting.value = false
    }

    fun leave() {
        cancelStart()
        request?.cancel()
        expected = null
        lastAttempt = null
        if (active.value) playback.setPlayMode(saved?.playMode ?: vm.uiState.value.settings.playMode)
        startupRefill = false
        active.value = false
        manual.clear()
        reducedArtists.value = emptySet()
        boosted = emptySet()
        skipArtists = emptyList()
        undo.value = null
        saved = null
    }

    fun restore() {
        val original = saved
        val allowResume = playback.state.value.playWhenReady
        leave()
        if (original != null) playback.setQueue(original.queue, original.currentIndex.coerceAtLeast(0),
            original.playWhenReady && allowResume, (original.positionSec * 1000).toLong())
    }

    fun manualSkip() {
        cancelStart()
        val state = playback.state.value
        if (!active.value || !state.isPlaying || state.positionSec >= 15) return
        state.currentTrack?.let { skipped.addLast(it.id)
            skipArtists = (skipArtists + it.artist.trim().lowercase()).takeLast(20) }
        if (skipped.size > 20) skipped.removeFirst()
    }

    fun start(automatic: Boolean = false) {
        if (active.value || starting.value) return
        startup?.cancel()
        startup = null
        unavailable.clear()
        fetch(true, automatic)
    }

    fun onPlayback(state: PlaybackUiState) {
        if (!active.value || !state.isConnected || state.currentIndex < 0) return
        expected?.let { if (state.currentTrack?.id != it && state.currentTrack?.radioItem != true) return else expected = null }
        if (!state.isPlaying) return
        val current = state.currentTrack ?: return
        val identity = current.radioIdentity()
        if ((!played.contains(current.id) || !played.contains(identity)) && pendingPlayed.add(current.id)) {
            feedback.edit {
                try {
                    val keys = RadioRecords.keys(current.id, identity)
                    played.edit().apply { keys.forEach { putBoolean(it, true) } }.apply()
                } finally {
                    pendingPlayed.remove(current.id)
                }
            }
        }
        val threshold = if (startupRefill) RADIO_BATCH_SIZE - 1 else 9
        if (state.queue.size - state.currentIndex > threshold || request?.isActive == true) return
        startupRefill = false
        val attempt = Triple(state.queue.size, state.currentIndex, state.currentTrack?.id.orEmpty())
        if (lastAttempt == attempt) return
        lastAttempt = attempt
        fetch(false)
    }

    private fun fetch(initial: Boolean, automatic: Boolean = false) {
        request?.cancel()
        val state = vm.uiState.value
        val before = playback.state.value
        key = identity(state)
        val sourceKey = key
        val source = MusicSourceId.entries.find { it.id == key.substringBefore(':') } ?: return
        automaticRequest = automatic
        starting.value = initial
        val skipIds = skipped.toSet()
        request = scope.launch(start = CoroutineStart.LAZY) {
            try {
                val result = withTimeoutOrNull(18000) {
                    if (source == MusicSourceId.LOCAL) {
                        withContext(Dispatchers.Default) {
                            select(state, before, state.tracks.filterNot { it.isOnline }, skipIds, initial)
                        }
                    } else online(source, state, before, skipIds, initial)
                }
                ensureActive()
                val latest = vm.uiState.value
                // 手动电台不受启动开关影响。自动选曲等待期间若用户改变主意，不再起播。
                if (automatic && (!latest.settings.startupAutoplay || !latest.settings.radioEnabled)) return@launch
                if (identity(latest) != sourceKey) return@launch
                val now = playback.state.value
                if (initial && (now.queue != before.queue || now.currentIndex != before.currentIndex ||
                        now.playWhenReady != before.playWhenReady)) return@launch
                // 首次选曲和补队都要避开请求期间同步来的已播及屏蔽记录。
                val picked = freshRadioTracks(result.orEmpty(), if (initial) emptyList() else now.queue,
                    played::contains, dislikes::contains)
                if (picked.isEmpty()) {
                    if (!initial && now.currentIndex < now.queue.lastIndex) return@launch
                    vm.notify(when {
                        result == null -> "电台选曲超时，请检查网络后重试"
                        source != MusicSourceId.LOCAL -> "暂时没有新歌。可切换音源，或在播放设置中重置该音源的已播记录。"
                        state.tracks.isEmpty() -> "请先扫描本地音乐"
                        else -> "电台歌曲已听完。可切换音源，或在播放设置中重置已播记录。"
                    })
                    return@launch
                }
                if (initial) {
                    com.nckik.music.audio.PlaybackService.checkpointNow()
                    saved = launchQueue ?: now.copy(cover = null, lyrics = emptyList())
                    launchQueue = null
                    startupRefill = source != MusicSourceId.LOCAL && picked.size < RADIO_BATCH_SIZE
                    expected = picked.first().id
                    active.value = true
                    playback.setQueue(picked)
                    playback.setPlayMode("seq")
                } else if (active.value) {
                    if (playback.insertTracks(picked)) playback.trimRadioHistory()
                }
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (error: RadioLoadFailure) {
                if (initial || playback.state.value.run { currentIndex >= queue.lastIndex }) vm.notify(error.hint)
            } catch (_: Exception) {
                vm.notify("电台加载失败，请检查网络和音源设置")
            } finally {
                if (request === coroutineContext[Job]) {
                    starting.value = false
                    request = null
                    if (initial && active.value) onPlayback(playback.state.value)
                    else if (initial) restoreLaunchQueue(false)
                }
            }
        }
        request?.start()
    }

    private suspend fun online(
        source: MusicSourceId, state: MainUiState, before: PlaybackUiState, skipIds: Set<String>, initial: Boolean,
    ): List<LocalTrack> {
        val registry = vm.sourceRegistry
        val excluded = playedIds() + if (initial) emptyList() else before.queue.map { it.id }
        val batch = RadioBatch(source.id, initial, excluded, unavailable,
            rank = { rows -> withContext(Dispatchers.Default) { select(state, before, rows, skipIds, initial) } },
            resolve = { track ->
                val first = registry.resolveStream(track.toOnlineTrack(), state.settings.streamQuality)
                if (first.code == SourceErrorCode.NETWORK) {
                    delay(350)
                    registry.resolveStream(track.toOnlineTrack(), state.settings.streamQuality)
                } else first
            },
        )
        suspend fun offer(card: RecommendationCard): List<LocalTrack>? {
            val result = withTimeoutOrNull(4000) { registry.recommendationTracks(card) }
                ?: SourceResult(false, code = SourceErrorCode.NETWORK, message = "推荐歌曲加载超时")
            return batch.offer(result)
        }
        suspend fun gather(): List<LocalTrack>? {
            // 网易云的两个固定入口无需等待首页歌单加载。
            if (source == MusicSourceId.NETEASE) {
                offer(RecommendationCard("ne:daily", source.id, RecommendationKind.Daily, "每日推荐", ""))?.let { return it }
                offer(RecommendationCard("ne:fm", source.id, RecommendationKind.PrivateFm, "私人 FM", ""))?.let { return it }
            }
            val liked = state.userLists.rows("favorites").mapNotNull { it.toOnlinePlayableTrack() }
                .filter { it.sourceId == source.id }.map { it.toOnlineTrack() }
            batch.offer(SourceResult(true, liked))?.let { return it }
            val cards = withTimeoutOrNull(2500) { registry.fetchRecommendations(source).data }.orEmpty()
                .filter { it.sourceId == source.id }
            if (source != MusicSourceId.NETEASE) {
                for (card in cards.take(4)) offer(card)?.let { return it }
            }
            val lists = withTimeoutOrNull(2000) { registry.userPlaylists(source).data }.orEmpty()
                .filter { it.sourceId == source.id }.shuffled()
            for (list in lists.take(if (source == MusicSourceId.NETEASE) 1 else 2)) {
                val result = withTimeoutOrNull(2500) { registry.playlistTracks(source, list.id) } ?: continue
                batch.offer(result)?.let { return it }
            }
            if (source == MusicSourceId.NETEASE) {
                cards.filter { it.kind == RecommendationKind.Playlist }.randomOrNull()?.let { card ->
                    offer(card)?.let { return it }
                }
            }
            val seed = boosted.firstOrNull() ?: before.currentTrack?.takeIf { it.sourceId == source.id }?.artist
                ?: liked.randomOrNull()?.artist
            if (!seed.isNullOrBlank() && seed.lowercase() !in reducedArtists.value) {
                val related = withTimeoutOrNull(2200) { registry.search(source, seed, 30) }
                if (related != null) batch.offer(related)?.let { return it }
            }
            return null
        }
        // 给打分留出时间。部分接口超时时，已收集的歌曲仍可用于补队。
        val ready = if (initial) gather() else withTimeoutOrNull(15_000) { gather() }
        if (ready != null) return ready
        return batch.finish()
    }

    private fun select(state: MainUiState, before: PlaybackUiState, candidates: List<LocalTrack>,
                       skipIds: Set<String>, initial: Boolean): List<LocalTrack> {
        val stats = state.visibleStats()
        val history = stats.groupBy { it.trackKey }
        val artists = stats.groupingBy { it.artist.trim().lowercase() }.eachCount()
        val favorites = state.userLists.rows("favorites").map { it.text("id") }.toSet()
        val pending = if (initial) emptySet() else before.queue.map { it.id }.toSet()
        val seen = if (initial) mutableSetOf() else before.queue.mapTo(mutableSetOf()) { it.radioIdentity() }
        val tracks = candidates.filter { it.playable && !it.isTrial && it.id !in pending && !played.contains(it.id) && !dislikes.contains(it.id) &&
            (it.isOnline || it.uri.isNotBlank()) && it.radioIdentity().let { id ->
                !played.contains(id) && !dislikes.contains(id) && seen.add(id)
            } }.associateBy { it.id }
        val ids = mutableMapOf<String, String>()
        val reduced = reducedArtists.value
        val songs = tracks.values.map { track ->
            val portable = if (stats.isEmpty()) track.id else store.portableStatsKey(track)
            ids[portable] = track.id
            val events = history[portable].orEmpty()
            val artist = track.artist.trim().lowercase()
            Radio.Song(track.id, artist, artist in boosted || track.id in favorites, events.size + events.count { it.durationSec > 0 && it.listenedSec >= .9 * it.durationSec }, events.sumOf { it.listenedSec },
                if (artist.isEmpty()) 0 else artists[artist] ?: 0, track.id in skipIds || artist in reduced || (artist.isNotBlank() && skipArtists.count { it == artist } >= 2), track.album.trim().lowercase())
        }
        val recent = stats.sortedBy { it.playedAt }.takeLast(20).mapNotNull { ids[it.trackKey] } +
            if (initial) emptyList() else before.queue.takeLast(20).map { it.id }
        val seed = before.currentTrack
        return Radio.pick(songs, recent, before.queue.lastOrNull()?.artist.orEmpty().trim().lowercase(), RADIO_BATCH_SIZE,
            state.settings.radioMode, state.settings.radioDiscovery,
            seed?.artist.orEmpty().trim().lowercase(), seed?.album.orEmpty().trim().lowercase())
            .mapNotNull(tracks::get).map { it.copy(radioItem = true) }
    }
}

internal fun freshRadioTracks(
    picked: List<LocalTrack>,
    queue: List<LocalTrack>,
    played: (String) -> Boolean,
    disliked: (String) -> Boolean,
): List<LocalTrack> {
    val ids = queue.mapTo(mutableSetOf()) { it.id }
    val identities = queue.mapTo(mutableSetOf()) { it.radioIdentity() }
    return buildList {
        for (track in picked) {
            val key = track.radioIdentity()
            if (track.id in ids || key in identities || played(track.id) || played(key) || disliked(track.id) || disliked(key)) continue
            ids.add(track.id)
            identities.add(key)
            add(track)
        }
    }
}

private val radioSpaces = Regex("\\s+")

internal fun LocalTrack.radioIdentity(): String = if (title.isBlank() || artist.isBlank() || artist.trim() == "未知艺人") id else
    "song|" + listOf(title, artist).joinToString("|") { it.trim().lowercase().replace(radioSpaces, " ") }
