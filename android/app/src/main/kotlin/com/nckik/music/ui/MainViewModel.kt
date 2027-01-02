package com.nckik.music.ui

import com.nckik.music.core.Peq
import com.nckik.music.core.PeqConfig
import android.Manifest
import android.app.Application
import android.graphics.Bitmap
import com.nckik.music.audio.AudioPathSnapshot
import com.nckik.music.audio.UsbExclusiveMode
import com.nckik.music.audio.UsbPermissionPrompt
import com.nckik.music.audio.UsbUacNative
import com.nckik.music.storage.CustomBackdropConfig
import com.nckik.music.storage.CustomBackdropStore
import com.nckik.music.data.CollectionSync
import com.nckik.music.data.CollectionBridge
import com.nckik.music.data.CollectionPlan
import com.nckik.music.data.CollectionDelta
import com.nckik.music.data.CollectionJournal
import com.nckik.music.data.PhoneCollection
import com.nckik.music.data.SharedColors
import com.nckik.music.data.LanLinkTarget
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import android.content.BroadcastReceiver
import android.content.Context
import android.content.IntentFilter
import android.hardware.usb.UsbManager
import com.nckik.music.audio.UsbUacEngine
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import androidx.compose.runtime.Immutable
import androidx.compose.ui.text.font.FontFamily
import androidx.core.content.ContextCompat
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import com.nckik.music.audio.DesktopLyricConfig
import com.nckik.music.audio.DesktopLyricOverlay
import com.nckik.music.audio.PlaybackController
import com.nckik.music.audio.PlaybackService
import com.nckik.music.audio.AudioTags
import com.nckik.music.audio.TagStorage
import com.nckik.music.audio.clipLyrics
import com.nckik.music.audio.PlaybackUiState
import com.nckik.music.audio.RhythmFrame
import com.nckik.music.core.ListeningStats
import com.nckik.music.core.PlaylistCodec
import com.nckik.music.core.Lyrics
import com.nckik.music.core.Theme
import com.nckik.music.core.FavoriteAlbums
import com.nckik.music.core.LibraryTrack
import com.nckik.music.data.activeFavoriteAlbumScopes
import com.nckik.music.data.withAlbumScopes
import com.nckik.music.data.withoutAlbum
import com.nckik.music.data.restoreAlbum
import com.nckik.music.data.AppPreferencesStore
import com.nckik.music.data.decodeAndroidBackup
import com.nckik.music.data.AppSettingsState
import com.nckik.music.data.AppUpdater
import com.nckik.music.data.LanKind
import com.nckik.music.data.LanMode
import com.nckik.music.data.LanSessionInfo
import com.nckik.music.data.LanTarget
import com.nckik.music.data.LanTransferClient
import com.nckik.music.data.LanLinkClient
import com.nckik.music.data.LanServerConfig
import com.nckik.music.data.LanHandoffPayload
import com.nckik.music.data.playableQueue
import com.nckik.music.data.HandoffPlan
import com.nckik.music.data.handoffMark
import com.nckik.music.data.phoneReview
import kotlinx.coroutines.flow.first
import com.nckik.music.sources.LAN_KEY
import com.nckik.music.data.LanTransferException
import com.nckik.music.data.LocalLibraryScanner
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.LyricLine
import com.nckik.music.data.LyricMatchStore
import com.nckik.music.data.mergeLyricOffsets
import com.nckik.music.data.UserLists
import com.nckik.music.data.toOnlineTrack
import com.nckik.music.data.toOnlinePlayableTrack
import com.nckik.music.data.toPlayableTrack
import com.nckik.music.data.toTrackReference
import com.nckik.music.sources.LyricSearchCandidate
import com.nckik.music.sources.OnlinePlaylist
import com.nckik.music.sources.QrLoginSession
import com.nckik.music.sources.QrPollResult
import com.nckik.music.sources.RecommendationCard
import com.nckik.music.sources.RecommendationKind
import com.nckik.music.sources.ResolvedLyrics
import com.nckik.music.sources.SourceErrorCode
import com.nckik.music.sources.SourceRegistry
import com.nckik.music.sources.SourceResult
import com.nckik.music.sources.coverKey
import com.nckik.music.sources.defaultLyricMatchQuery
import com.nckik.music.sources.toLyricLines
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.AccountsDisplayState
import com.nckik.music.storage.CustomFontStore
import com.nckik.music.storage.FontImportResult
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.storage.SecureCredentialStore
import com.nckik.music.storage.isValidGatewayUrl
import com.nckik.music.ui.sheets.WebLoginPlatform
import java.net.SocketTimeoutException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import com.nckik.music.data.OfflineMusic
import com.nckik.music.data.OfflineAlbumCheckResult
import com.nckik.music.data.LanOfflineAlbumTrack
import com.nckik.music.data.PendingOfflineReplacement
import com.nckik.music.data.syncOfflineAlbum
import com.nckik.music.data.OfflineJournal
import com.nckik.music.data.offlineIdentity
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.CompletableDeferred
import com.nckik.music.audio.LoudnessScanner
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

typealias SleepTimerState = com.nckik.music.audio.SleepTimerState

internal fun MainUiState.visibleStats() = listeningStats.events.filterNot {
    it.trackKey in hiddenStatsTracks || it.source in hiddenStatsSources
}

// 专辑按同曲出现次数补齐，其他批量入口沿用每首只加入一次的规则。
internal fun queueAdditions(tracks: List<LocalTrack>, queue: List<LocalTrack>, album: Boolean): List<LocalTrack> {
    val queued = queue.groupingBy { it.id }.eachCount()
    val seen = mutableMapOf<String, Int>()
    return tracks.filter {
        val count = (seen[it.id] ?: 0) + 1
        seen[it.id] = count
        (album || count == 1) && count > (queued[it.id] ?: 0)
    }.map { it.copy(radioItem = false, queueEntryId = 0L) }
}

data class MainUiState(
    val tracks: List<LocalTrack> = emptyList(),
    val settings: AppSettingsState = AppSettingsState(),
    val userLists: UserLists = JsonObject(emptyMap()),
    val listeningStats: ListeningStats.StatsStore = ListeningStats.StatsStore(),
    val hiddenStatsTracks: Set<String> = emptySet(),
    val hiddenStatsSources: Set<String> = emptySet(),
    val playback: PlaybackUiState = PlaybackUiState(),
    val rhythmFrame: RhythmFrame = RhythmFrame.SILENT,
    val loading: Boolean = true,
    val scanning: Boolean = false,
    val toast: String? = null,
    val importPreview: String? = null,
    val favoriteAlbums: FavoriteAlbums.Store = FavoriteAlbums.Store(),
    val favoriteAlbumUndo: LibraryTrack? = null,
    val accounts: AccountsDisplayState = AccountsDisplayState(),
    val sleepTimer: SleepTimerState = SleepTimerState(),
)

internal data class EditingTags(val tracks: List<LocalTrack>, val album: Boolean)

internal data class LyricMatchSheetState(
    val track: LocalTrack,
    val query: String,
    val searching: Boolean = false,
    val candidates: List<LyricSearchCandidate> = emptyList(),
    val error: String? = null,
    val loadingCandidateId: String? = null,
    val selectedCandidate: LyricSearchCandidate? = null,
    val previewLyrics: ResolvedLyrics? = null,
    val previewLines: List<LyricLine> = emptyList(),
    val applying: Boolean = false,
    val hasCurrentLyrics: Boolean = false,
    val memoryLabel: String? = null,
)

internal data class PlaylistDetailState(
    val card: RecommendationCard,
    val tracks: List<LocalTrack> = emptyList(),
    val loading: Boolean = true,
    val error: String? = null,
    val loginSource: MusicSourceId? = null,
)

internal fun localRecommendationTracks(
    card: RecommendationCard,
    state: MainUiState,
    byId: Map<String, LocalTrack>,
): List<LocalTrack> {
    val references = when (card.kind) {
        RecommendationKind.Favorites -> state.userLists.rows("favorites")
        RecommendationKind.History -> state.userLists.rows("history")
        RecommendationKind.Playlist -> state.userLists.rows("playlists")
            .firstOrNull { it.text("id") == card.playlistId }?.rows("tracks").orEmpty()
        RecommendationKind.LocalTracks -> return state.tracks
        else -> return emptyList()
    }
    return references.mapNotNull { ref ->
        val id = ref.text("id").takeIf(String::isNotBlank) ?: return@mapNotNull null
        val remoteCover = ref.text("coverUrl").ifBlank { null }
        byId[id]?.let { track ->
            if (track.coverUrl.isNullOrBlank() && remoteCover != null) track.copy(coverUrl = remoteCover) else track
        }
            ?: ref.toOnlinePlayableTrack()
            ?: LocalTrack(id, "", ref.text("title"), ref.text("artist"), ref.text("album"), 0.0,
                coverUrl = remoteCover, playable = false)
    }
}

sealed interface LanPreview {
    val kind: LanKind

    data class Download(override val kind: LanKind, val summary: String) : LanPreview
    data class Upload(override val kind: LanKind) : LanPreview
}

data class LanTransferUiState(
    val preview: LanPreview? = null,
    val busyMessage: String? = null,
    val committing: Boolean = false,
    val error: String? = null,
    val result: String? = null,
)

sealed interface AppUpdateUiState {
    data object Idle : AppUpdateUiState
    data object Checking : AppUpdateUiState
    data object UpToDate : AppUpdateUiState
    data class Available(val release: AppUpdater.Release) : AppUpdateUiState
    data class Downloading(val downloadedBytes: Long, val totalBytes: Long) : AppUpdateUiState
    data class ReadyToInstall(
        val release: AppUpdater.Release,
        val download: AppUpdater.DownloadResult,
        val needsPermission: Boolean = false,
    ) : AppUpdateUiState
    data class Error(val message: String, val retryFrom: AppUpdateUiState = Idle) : AppUpdateUiState
}

internal fun JsonObject.text(key: String): String = (get(key) as? JsonPrimitive)?.content.orEmpty()

internal fun JsonObject.rows(key: String): List<JsonObject> =
    (get(key) as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()

internal val streamQualityOptions = listOf("standard" to "标准", "high" to "高品", "lossless" to "无损", "hires" to "Hi-Res")

internal val audioPermission: String
    get() = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO
    else Manifest.permission.READ_EXTERNAL_STORAGE

class MainViewModel(
    private val application: Application,
    private val savedState: SavedStateHandle,
) : AndroidViewModel(application) {
    private val store = AppPreferencesStore(application)
    private val credentialStore = SecureCredentialStore(application)
    val sourceRegistry = SourceRegistry(credentialStore, store)
    internal val qrLogin = QrLoginFlow(viewModelScope, sourceRegistry::startQrLogin, ::pollSourceQrLogin)
    private val scanner = LocalLibraryScanner
    private val lyricMatches = LyricMatchStore(application.filesDir)
    private val playback = PlaybackController(application, sourceRegistry = sourceRegistry, lyricMatches = lyricMatches)
    private val writes = Mutex()
    private val offlineWriter = Mutex()
    private val offlineDir get() = java.io.File(application.filesDir, "pc-music")

    internal val offlineTransfers: OfflineTransfers = OfflineTransfers(viewModelScope, OfflineJournal(application.noBackupFilesDir),
        offlineDir, { uiState.value.tracks }, { privateLibrary.target(uiState.value.settings) }, ::savePcTrack
    ) { name, id, items ->
        writes.withLock {
            val lists = io {
                try { store.createFromTracks(name, items, id) }
                catch (_: IllegalArgumentException) { throw LanTransferException("歌单已满，请移除一个歌单后继续") }
            }
            mutableState.update { it.copy(userLists = lists) }
        }
    }

    private val pendingOffline = mutableMapOf<String, PendingOfflineReplacement>()
    private fun protectedCopies() = PlaybackService.queueFlow.value + pendingOffline.values.map { it.newTrack }

    internal suspend fun offlineUsage() = offlineWriter.withLock {
        val keep = uiState.value.tracks + protectedCopies()
        io { OfflineMusic.manage(offlineDir, keep) }
    }

    internal suspend fun removeOffline(selection: List<LocalTrack>) = offlineWriter.withLock {
        writes.withLock {
            if (offlineTransfers.status.value.busy) throw LanTransferException("请先暂停保存")
            val state = uiState.value
            val clean = selection.isEmpty()
            val removed = if (clean) emptyList() else {
                val current = state.tracks.associateBy { it.id }
                if (selection.any { !it.isPcCopy || current[it.id] != it })
                    throw LanTransferException("曲库已更新，请重新选择")
                val lists = io { store.loadUserLists() }
                fun JsonObject.rows(key: String) = (get(key) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
                val refs = lists.rows("favorites") + lists.rows("playlists").flatMap { it.rows("tracks") }
                val protected = refs.mapNotNull { it["id"] }.toMutableSet()
                playback.state.value.queue.mapTo(protected) { JsonPrimitive(it.id) }
                selection.filterNot { JsonPrimitive(it.id) in protected }.ifEmpty {
                    throw LanTransferException("请先从播放队列、红心和歌单中移除歌曲")
                }
            }
            val ids = removed.mapTo(hashSetOf()) { it.id }
            val updated = state.tracks.filterNot { it.id in ids }
            withContext(NonCancellable) {
                if (!clean) {
                    io { store.saveLibraryCache(updated) }
                    mutableState.update { it.copy(tracks = updated) }
                }
                val discarded = ids.mapNotNull { pendingOffline.remove(it)?.newTrack }
                val keep = updated + protectedCopies()
                io { OfflineMusic.manage(offlineDir, keep, clearUnused = clean,
                    removed = removed + discarded) } to removed.size
            }
        }
    }

    internal suspend fun pcAlbum(seed: LocalTrack) = io {
        LanLinkClient.album(privateLibrary.target(uiState.value.settings), seed)
    }

    private suspend fun savePcTrack(owner: String, track: LocalTrack, progress: (Int) -> Unit): LocalTrack = offlineWriter.withLock {
        val saved = downloadPcTrack(owner, track, progress)
        mergePcTrack(saved)
    }

    private suspend fun downloadPcTrack(owner: String, track: LocalTrack, progress: (Int) -> Unit,
        expected: LanOfflineAlbumTrack? = null): LocalTrack {
        val settings = uiState.value.settings
        return withContext(Dispatchers.IO) {
            val pc = privateLibrary.target(settings)
            if (pc.offlineIdentity() != owner) throw LanTransferException("请重新连接原电脑", stopBatch = true)
            fun checkPc() {
                val current = uiState.value.settings.lanServer
                if (pc.pin != current.pin || pc.host != current.host || pc.port != current.port)
                    throw LanTransferException("连接已更改，请继续保存", stopBatch = true)
            }
            val info = LanLinkClient.manifest(pc, track.id)
            expected?.verify(info)
            val file = try {
                OfflineMusic.save(offlineDir, info, {
                    ensureActive()
                    checkPc()
                }, progress) { start, consume -> LanLinkClient.download(pc, track.id, info, start, consume) }
            } catch (error: LanTransferException) {
                throw error
            } catch (_: java.io.IOException) {
                throw LanTransferException("保存中断，请检查网络和手机空间，再次保存可继续", stopBatch = true)
            }
            fun localUri(asset: java.io.File) = androidx.core.content.FileProvider.getUriForFile(
                application, application.packageName + ".fileprovider", asset).toString()
            ensureActive()
            checkPc()
            val pair = try { LanLinkClient.fetchLyrics(pc, track.id) } catch (_: java.io.IOException) { null }
            fun lyric(text: String?) = OfflineMusic.attachment(offlineDir, "lrc") {
                text?.takeIf { it.isNotBlank() }?.toByteArray()
            }
            val lyrics = lyric(pair?.first)
            val translation = lyric(pair?.second)
            ensureActive()
            checkPc()
            val cover = OfflineMusic.attachment(offlineDir, "cover") {
                LanLinkClient.offlineCover(pc, track.id)
            }
            ensureActive()
            checkPc()
            LocalTrack("pcfile:${info.sha256}:${track.id.substringAfter(':')}", localUri(file), track.title, track.artist,
                track.album, track.durationSec, track.mimeType, file.name, "电脑离线音乐", info.size,
                albumArtUri = cover?.let(::localUri), sidecarLrcUri = lyrics?.let(::localUri),
                sidecarTranslationUri = translation?.let(::localUri),
                albumArtist = track.albumArtist, year = track.year, discNumber = track.discNumber,
                sampleRate = track.sampleRate, bitDepth = track.bitDepth,
                albumId = track.albumId, trackNumber = track.trackNumber,
                codec = info.ext, libraryAddedAt = System.currentTimeMillis(), offlineOwner = pc.pin)
        }
    }

    private suspend fun mergePcTrack(saved: LocalTrack): LocalTrack =
        writes.withLock {
            val current = uiState.value.tracks
            val existing = current.firstOrNull { it.id == saved.id }
            val merged = existing?.copy(offlineOwner = saved.offlineOwner, title = saved.title, artist = saved.artist, album = saved.album, albumId = saved.albumId,
                albumArtist = saved.albumArtist, year = saved.year, discNumber = saved.discNumber,
                sampleRate = saved.sampleRate, bitDepth = saved.bitDepth,
                albumArtUri = saved.albumArtUri ?: existing.albumArtUri,
                sidecarLrcUri = saved.sidecarLrcUri ?: existing.sidecarLrcUri,
                sidecarTranslationUri = saved.sidecarTranslationUri ?: existing.sidecarTranslationUri,
                trackNumber = saved.trackNumber.ifBlank { existing.trackNumber }) ?: saved
            if (merged != existing) {
                val updated = if (existing == null) current + merged else current.map { if (it.id == saved.id) merged else it }
                withContext(NonCancellable) {
                    io { store.saveLibraryCache(updated) }
                    mutableState.update { it.copy(tracks = updated) }
                }
            }
            merged
        }

    internal suspend fun checkOfflineAlbumDiff(albumTracks: List<LocalTrack>) = io {
        val pc = runCatching { privateLibrary.target(uiState.value.settings) }.getOrNull()
        com.nckik.music.data.checkOfflineAlbumDiff(offlineDir, albumTracks, pc)
    }

    internal suspend fun fillOfflineAlbum(check: OfflineAlbumCheckResult, selected: Set<String>, confirmed: Boolean,
        progress: (String) -> Unit) = syncOfflineAlbum(check, selected, confirmed) { item, old, n, count ->
        offlineWriter.withLock {
            fun report(percent: Int) = progress("$n / $count · ${item.title} · $percent%")
            report(0)
            val saved = downloadPcTrack(check.owner, item.playable(), ::report, item)
            writes.withLock {
                if (check.owner != uiState.value.settings.lanServer.pin)
                    throw LanTransferException("请重新连接原电脑", stopBatch = true)
                val library = uiState.value.tracks
                if (old != null && old !in library || old == null && library.any {
                        it.isPcCopy && it.offlineOwner == check.owner && it.id.substringAfterLast(':') == item.id.substringAfter(':')
                    }) throw LanTransferException("曲库已更新，请重新核对")
                commitOffline(old, saved)
            }
        }
    }

    private fun activeOfflineId() = PlaybackService.protectedOfflineId() ?:
        playback.state.value.takeUnless { it.stoppedOrEnded }?.currentTrack?.id

    // 调用方按离线写锁、曲库写锁的顺序持锁。下载和校验期间不改动任何引用。
    private suspend fun commitOffline(old: LocalTrack?, saved: LocalTrack): Boolean = withContext(NonCancellable) {
        val before = uiState.value.tracks
        fun defer(): Boolean {
            if (old == null || old.id != activeOfflineId()) return false
            pendingOffline[old.id] = PendingOfflineReplacement(old, saved)
            return true
        }
        if (defer()) return@withContext true
        val updated = if (old == null) before + saved else before.map { if (it == old) saved else it }.distinctBy { it.id }
        val (prior, lists) = io { store.saveOfflineChange(before, updated, old, saved) }
        // 写盘期间可能刚好切回旧歌。此时回退磁盘记录，下一次切歌再提交。
        var committed = false
        try {
            if (defer()) return@withContext true
            if (old != null) PlaybackService.replaceOfflineItems(old.id, saved)
            committed = true
        } finally {
            if (!committed) io {
                store.saveLibraryCache(before)
                if (prior != lists) store.saveUserLists(prior)
            }
        }
        mutableState.update { it.copy(tracks = updated, userLists = lists) }
        if (old != null) {
            mutablePlaylistDetail.update { detail ->
                detail?.copy(tracks = detail.tracks.map { if (it.id == old.id) saved else it })
            }
            pendingOffline.remove(old.id)
            val keep = updated + protectedCopies()
            io { OfflineMusic.manage(offlineDir, keep, removed = listOf(old)) }
        }
        false
    }

    private val scans = Channel<Boolean>(Channel.CONFLATED)
    private val mutableState = MutableStateFlow(MainUiState())
    val uiState = mutableState.asStateFlow()
    private val backdrop = MutableStateFlow<Bitmap?>(null)
    val customBackdropBitmap: StateFlow<Bitmap?> = backdrop.asStateFlow()
    val effectivePeq = PlaybackService.effectivePeqFlow
    val audioPath: StateFlow<AudioPathSnapshot> = PlaybackService.audioPathFlow
    private val usbPrompt = UsbPermissionPrompt()
    private var usbCheck: Job? = null
    private var uiVisible = false
    private val cacheBytes = MutableStateFlow(0L)
    val streamCacheBytes: StateFlow<Long> = cacheBytes.asStateFlow()
    private val mutableCustomFontFamily = MutableStateFlow<FontFamily?>(null)
    val customFontFamily = mutableCustomFontFamily.asStateFlow()
    private val mutableCustomTypeface = MutableStateFlow<Typeface?>(null)
    val customTypeface = mutableCustomTypeface.asStateFlow()
    private val mutableAppUpdateState = MutableStateFlow<AppUpdateUiState>(AppUpdateUiState.Idle)
    val appUpdateState = mutableAppUpdateState.asStateFlow()
    private var appUpdateDownload: Job? = null
    private var queueRequest: Job? = null
    internal val radio by lazy { RadioSession(this, playback, store, viewModelScope) }
    internal data class AlbumRequest(val track: LocalTrack, val candidates: List<LocalTrack> = emptyList())
    internal val albumRequest = MutableStateFlow<AlbumRequest?>(null)
    internal val searchBrowse = SearchBrowseState(viewModelScope, { uiState.value.tracks }, fetch = sourceRegistry::onlinePage)
    internal val artistTrack = MutableStateFlow<LocalTrack?>(null)
    internal fun filterStats(tracks: Set<String>, sources: Set<String>) {
        mutableState.update { it.copy(hiddenStatsTracks = tracks, hiddenStatsSources = sources) }
    }

    internal fun artistPlayCounts(tracks: List<LocalTrack>, state: MainUiState): Map<String, Int> {
        val counts = state.visibleStats().groupingBy { it.trackKey }.eachCount()
        return tracks.associate { it.id to (counts[store.portableStatsKey(it)] ?: 0) }
    }
    internal fun showArtist(track: LocalTrack) { artistTrack.value = track }
    internal fun enqueueAll(tracks: List<LocalTrack>, album: Boolean = false) {
        val items = queueAdditions(playablePlaylist(tracks), playback.state.value.queue, album)
        if (items.isEmpty()) return notify("歌曲已在播放队列中")
        radio.cancelStart()
        if (!playback.insertTracks(items)) return notify("播放服务尚未连接")
        items.forEach { radio.keep(it.id) }
        notify("已加入队列，共 ${items.size} 首")
    }

    internal fun enqueue(track: LocalTrack, next: Boolean) {
        radio.cancelStart()
        val state = playback.state.value
        val index = state.queue.indexOfFirst { it.id == track.id }
        if (index == state.currentIndex && index >= 0) return notify("正在播放这首歌")
        if (index >= 0 && !next) return notify("已在播放队列中")
        if (index >= 0) {
            val target = state.currentIndex + if (index < state.currentIndex) 0 else 1
            playback.moveQueueItem(index, target.coerceIn(state.queue.indices), track.id)
        } else if (!playback.insertTracks(listOf(track.copy(radioItem = false)), next)) return notify("播放服务尚未连接")
        radio.keep(track.id)
        notify(if (next) "已设为下一首" else "已加入队列")
    }

    internal fun onLauncherStart() {
        if (launcherHandled) return
        launcherHandled = true
        radio.launchFromHome()
    }
    private var launcherHandled = false
    private var recommendationRequest: Job? = null
    private val mutableLyricMatch = MutableStateFlow<LyricMatchSheetState?>(null)
    internal val lyricMatch = mutableLyricMatch.asStateFlow()
    private var lyricRequest: Job? = null
    private var lyricRequestId = 0L
    private val lyricWrites = Mutex()
    internal val health by lazy { LibraryHealth(application,sourceRegistry,lyricMatches,lyricWrites,viewModelScope) }
    private val mutablePlaylistDetail = MutableStateFlow<PlaylistDetailState?>(null)
    internal val playlistDetail = mutablePlaylistDetail.asStateFlow()
    private val mutableRecommendationCovers = MutableStateFlow<Map<Triple<String, String, Long?>, String?>>(emptyMap())
    internal val recommendationCovers = mutableRecommendationCovers.asStateFlow()

    private enum class FileType { Theme, Backup }

    private data class PendingImport(val type: FileType, val text: String)

    private var pendingImport: PendingImport? = null
    private data class PendingUpload(val target: LanTarget, val session: LanSessionInfo)

    private val mutableLanState = MutableStateFlow(LanTransferUiState())
    val lanState = mutableLanState.asStateFlow()
    private var lanJob: Job? = null
    private var pendingLanImport: PendingImport? = null
    private var pendingLanUpload: PendingUpload? = null

    private val usbReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == UsbUacEngine.ACTION_USB_PERMISSION) {
                if (uiState.value.settings.usbExclusive == UsbExclusiveMode.Off) return
                if (intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)) PlaybackService.retryUsbOutput()
                else notify("未获 USB 授权。需要时可重新打开 USB 独占。")
                return
            }
            if (intent.action == UsbManager.ACTION_USB_DEVICE_DETACHED) usbPrompt.reset()
            checkUsbPermission()
        }
    }

    init {
        viewModelScope.launch {
            playback.state.map { it.currentTrack?.id to it.stoppedOrEnded }.distinctUntilChanged().collect {
                if (pendingOffline.isEmpty()) return@collect
                offlineWriter.withLock {
                    writes.withLock {
                        for (pending in pendingOffline.values.toList()) {
                            val library = uiState.value.tracks
                            if (pending.old !in library) pendingOffline.remove(pending.oldTrackId)
                            else if (pending.ready(library, activeOfflineId())) {
                                try {
                                    if (!commitOffline(pending.old, pending.newTrack))
                                        notify("已将《${pending.newTrack.title}》切换为新版离线副本")
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Exception) {
                                    notify("切换失败，已保留原副本")
                                }
                            }
                        }
                    }
                }
            }
        }
        viewModelScope.launch {
            uiState.map { it.accounts.profiles }.distinctUntilChanged().collect { profiles ->
                if (searchBrowse.accountsChanged(profiles)) {
                    albumRequest.value = null
                    artistTrack.value = null
                }
            }
        }
        viewModelScope.launch {
            uiState.map { it.settings.navidrome to it.settings.webdav }.distinctUntilChanged().collect {
                if (searchBrowse.stack.firstOrNull()?.seed?.sourceId in setOf("navidrome", "webdav")) {
                    while (searchBrowse.stack.isNotEmpty()) searchBrowse.back()
                }
            }
        }
        viewModelScope.launch {
            uiState.map { radio.identity(it) }.distinctUntilChanged().collect { radio.settingsChanged() }
        }
        val filter = IntentFilter(UsbUacEngine.ACTION_USB_PERMISSION).apply {
            addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
            addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
        }
        ContextCompat.registerReceiver(application, usbReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        viewModelScope.launch {
            kotlinx.coroutines.flow.combine(
                uiState.map { it.settings.usbExclusive }.distinctUntilChanged(),
                audioPath.map { it.needsUsbFallback }.distinctUntilChanged(),
            ) { mode, fallback -> mode to fallback }.collect { (mode, _) ->
                if (mode == UsbExclusiveMode.Off) usbPrompt.reset()
                checkUsbPermission()
            }
        }
        viewModelScope.launch {
            writes.withLock {
                val (saved, lists, tracks) = io {
                    Triple(store.loadSettings(), store.loadUserLists(), store.loadLibraryCache())
                }
                val stats = io { store.loadListeningStats() }
                val font = saved.customFontFile.takeIf(String::isNotBlank)?.let { file ->
                    io { CustomFontStore.loadTypeface(application, file) }
                }
                val accounts = io {
                    store.updateAccountsDisplayState { state ->
                        val active = state.selectedSource().takeIf { it in librarySources } ?: MusicSourceId.LOCAL
                        val profiles = state.profiles.mapValues { (id, profile) ->
                            val source = MusicSourceId.entries.firstOrNull { it.id == id && it != MusicSourceId.LOCAL }
                            if (source != null && profile.loggedIn && !credentialStore.hasCredential(source.id)) {
                                AccountProfile(source.id)
                            } else profile
                        }
                        state.copy(activeSource = active.id, profiles = profiles)
                    }
                }
                backdrop.value = saved.customBackdrop.takeIf { it.enabled }?.let {
                    io { CustomBackdropStore.loadBackdropBitmap(application, it.fileName) }
                }
                val scene = PlaybackService.sceneSettings.value
                val settings = saved.copy(
                    deviceProfiles = scene?.deviceProfiles ?: saved.deviceProfiles,
                    replayGain = scene?.replayGain ?: saved.replayGain,
                    peq = scene?.peq ?: saved.peq,
                    usbExclusiveMode = scene?.usbExclusiveMode ?: saved.usbExclusiveMode,
                    desktopLyrics = PlaybackService.desktopLyricConfigFlow.value ?: saved.desktopLyrics,
                    customBackdrop = if (backdrop.value == null) CustomBackdropConfig() else saved.customBackdrop,
                )
                if (settings.customBackdrop != saved.customBackdrop) io { store.saveSettings(settings) }
                val albums = mergeAlbumScopes(io { store.loadFavoriteAlbums() }, accounts, settings)
                mutableState.update {
                    it.copy(settings = settings, userLists = lists, listeningStats = stats, tracks = tracks,
                        favoriteAlbums = albums, accounts = accounts, loading = false)
                }
                playback.applySettings(settings)
                applyFont(font)
                if (saved.customFontFile.isNotBlank() && font == null) {
                    saveSettings(settings.copy(customFontName = "", customFontFile = "", customFontRevision = 0L))
                    notify("本机字体不可用，已恢复系统默认")
                }
                if ((tracks.none { !it.id.startsWith("pcfile:") } || tracks.any { it.codec.isBlank() }) && (hasAudioPermission() || settings.safFolderUris.isNotEmpty())) {
                    scans.trySend(false)
                }
            }
            offlineTransfers.restore()
            for (announce in scans) runScan(announce)
        }
        viewModelScope.launch {
            var lastError: String? = null
            playback.state.collect { state ->
                mutableState.update { it.copy(playback = state) }
                radio.onPlayback(state)
                val current = state.currentTrack?.id
                mutableLyricMatch.value?.let { sheet ->
                    if (sheet.track.id != current) dismissLyricMatch()
                    else if (sheet.hasCurrentLyrics != state.lyrics.isNotEmpty()) {
                        mutableLyricMatch.value = sheet.copy(hasCurrentLyrics = state.lyrics.isNotEmpty())
                    }
                }
                if (state.error != null && state.error != lastError) notify(state.error)
                lastError = state.error
            }
        }
        viewModelScope.launch {
            playback.rhythmFlow.collect { frame -> mutableState.update { it.copy(rhythmFrame = frame) } }
        }
        viewModelScope.launch {
            playback.sleepTimer.collect { timer -> mutableState.update { it.copy(sleepTimer = timer) } }
        }
        viewModelScope.launch {
            PlaybackService.sceneSettings.collect { scene ->
                if (scene != null) writes.withLock {
                    if (PlaybackService.sceneSettings.value === scene) mutableState.update {
                        it.copy(settings = it.settings.copy(peq = scene.peq, replayGain = scene.replayGain,
                            deviceProfiles = scene.deviceProfiles, usbExclusiveMode = scene.usbExclusiveMode))
                    }
                }
            }
        }
        viewModelScope.launch { playback.fallbackNoticeFlow.collect(::notify) }
        viewModelScope.launch {
            PlaybackService.desktopLyricConfigFlow.collect { config ->
                if (config != null) updateSettings { current ->
                    // 与导入、滑块和其他设置写入串行，丢弃排队期间已被新操作替换的配置。
                    if (config == PlaybackService.desktopLyricConfigFlow.value) current.copy(desktopLyrics = config)
                    else current
                }
            }
        }
        viewModelScope.launch {
            playback.historyRevisionFlow.collect {
                writes.withLock {
                    val lists = io { store.loadUserLists() }
                    mutableState.update { state -> state.copy(userLists = lists) }
                }
            }
        }
        viewModelScope.launch {
            playback.statsRevisionFlow.collect {
                writes.withLock {
                    val stats = io { store.loadListeningStats() }
                    mutableState.update { state -> state.copy(listeningStats = stats) }
                }
            }
        }
    }

    fun hasAudioPermission(): Boolean =
        ContextCompat.checkSelfPermission(application, audioPermission) == PackageManager.PERMISSION_GRANTED

    internal val editingTags = MutableStateFlow<EditingTags?>(null)

    internal fun editTags(tracks: List<LocalTrack>, album: Boolean = false) {
        if (tracks.isEmpty() || tracks.any { it.isOnline }) return
        val library = uiState.value.tracks.associateBy { it.id }
        editingTags.value = EditingTags(tracks.map { library[it.id] ?: it }, album)
    }

    internal suspend fun exportLines(track: LocalTrack): List<com.nckik.music.data.LyricLine> {
        val current = playback.state.value
        if (current.currentTrack?.id == track.id && current.lyrics.isNotEmpty()) return current.lyrics
        return io {
            val match = lyricMatches.load(track.id)
            if (match?.cleared == true) emptyList()
            else track.clipLyrics(match?.lyrics?.toLyricLines(track.startSec ?: 0.0)?.takeIf { it.isNotEmpty() }
                ?: scanner.loadTrackLyrics(application, track))
        }
    }

    internal suspend fun saveTags(track: LocalTrack, patch: AudioTags, bakedOffset: Double) = writes.withLock {
        // 界面旋转时也必须完成已开始的单文件提交及缓存同步。
        withContext(kotlinx.coroutines.NonCancellable) { commitTags(track, patch, bakedOffset) }
    }

    private suspend fun commitTags(track: LocalTrack, patch: AudioTags, bakedOffset: Double) {
        check(!uiState.value.scanning && !loudnessProgress.value.running) { "请在扫描结束后写入" }
        val updated = io { TagStorage.write(application, track, patch) }
        val library = uiState.value.tracks.map { if (it.id == updated.id) updated else it }
        mutableState.update { it.copy(tracks = library) }
        mutablePlaylistDetail.update { detail ->
            detail?.copy(tracks = detail.tracks.map { if (it.id == updated.id) updated else it })
        }
        PlaybackService.refreshTags(updated)
        patch.lyrics?.let { text ->
            // 当前播放时钟已经叠加了单曲偏移，避免即时预览再次提前。
            val preview = if (bakedOffset == 0.0) text else
                com.nckik.music.core.LibraryIndex.buildExportLrc(text, offsetSec = bakedOffset)
            playback.applyMatchedLyrics(updated, Lyrics.buildLyrics(Lyrics.Source(text = preview)))
        }
        try {
            val lists = io {
                store.saveLibraryCache(library)
                store.rebindStoredLocalTracks(library)
            }
            mutableState.update { it.copy(userLists = lists) }
        } catch (failure: Exception) {
            throw IllegalStateException("音频已写入，但曲库缓存未保存，请重新扫描", failure)
        }
    }

    private val loudness = LoudnessScanner(viewModelScope)
    val loudnessProgress = loudness.progress
    private val requests = Channel<android.content.IntentSender>()
    internal val gainRequests = requests.receiveAsFlow()
    private var permission: CompletableDeferred<Boolean>? = null

    init {
        viewModelScope.launch {
            var scanning = false
            loudnessProgress.collect { result ->
                if (scanning && !result.running) {
                    notify(result.error ?: "响度扫描完成 · 写入 ${result.written} · 跳过写盘 ${result.skipped} · 失败 ${result.failed}")
                }
                scanning = result.running
            }
        }
    }

    fun resolveGainRequest(allowed: Boolean) {
        permission?.complete(allowed)
        permission = null
    }

    fun cancelLoudness() = loudness.cancel()

    fun scanLoudness(tracks: List<LocalTrack>? = null, missingOnly: Boolean = false) {
        val state = uiState.value
        if (state.scanning || loudnessProgress.value.running || permission != null) {
            notify("请等待当前扫描或授权结束")
            return
        }
        val selection = if (tracks == null) state.tracks else {
            val library = state.tracks.associateBy { it.id }
            tracks.map { library[it.id] ?: it }
        }
        if (selection.isEmpty()) {
            notify("本地曲库为空")
            return
        }
        notify("已开始扫描响度，可在播放设置中查看进度")
        loudness.scan(application, selection, state.settings.rgTargetLufs.toDouble(), missingOnly,
            oneAlbum = tracks != null, consent = { sender ->
                withContext(Dispatchers.Main) {
                    val answer = CompletableDeferred<Boolean>()
                    permission = answer
                    try {
                        requests.send(sender)
                        answer.await()
                    } finally {
                        if (permission === answer) permission = null
                    }
                }
            }, currentTrack = { playback.state.value.currentTrack?.id }, publish = { changes ->
                writes.withLock {
                    val byId = changes.associateBy { it.id }
                    val library = uiState.value.tracks.map { byId[it.id] ?: it }
                    mutableState.update { it.copy(tracks = library) }
                    mutablePlaylistDetail.update { detail ->
                        detail?.copy(tracks = detail.tracks.map { byId[it.id] ?: it })
                    }
                    changes.forEach(PlaybackService::refreshTags)
                    val lists = io {
                        store.saveLibraryCache(library)
                        store.rebindStoredLocalTracks(library)
                    }
                    mutableState.update { it.copy(userLists = lists) }
                }
            })
    }

    fun scanLibrary() {
        scans.trySend(true)
    }

    private suspend fun runScan(announce: Boolean) {
        writes.withLock {
            if (loudnessProgress.value.running) {
                notify("请先结束响度扫描")
                return
            }
            mutableState.update { it.copy(scanning = true) }
        }
        try {
            val folders = uiState.value.settings.safFolderUris
            val hasPermission = hasAudioPermission()
            val cached = uiState.value.tracks.associateBy { it.id }
            val scannedTracks = io {
                val saf = scanner.scanSafFolders(application, folders)
                val media = if (hasPermission) scanner.scanMediaStore(application) else emptyList()
                val importedAt = System.currentTimeMillis()
                (saf + media).distinctBy { it.id }.map { scanned ->
                    val track = scanned.copy(libraryAddedAt = cached[scanned.id]?.libraryAddedAt ?: importedAt)
                    val old = cached[track.id]
                    if (old?.replayGain != null && old.fileSize == track.fileSize &&
                        (track.replayGain == null || old.localGainOnly)) {
                        track.copy(replayGain = old.replayGain, localGainOnly = old.localGainOnly)
                    } else track
                }.sortedBy { it.title.lowercase() }
            }
            writes.withLock {
                val state = uiState.value
                if (folders != state.settings.safFolderUris || hasPermission != hasAudioPermission()) return@withLock
                // 扫描期间可能有新下载，合并时以写锁内的最新曲库为准。
                // 保留缺失记录，供用户在专辑检查中选择补齐。
                val tracks = scannedTracks + state.tracks.filter { it.isPcCopy }
                val rebound = io {
                    store.saveLibraryCache(tracks)
                    store.rebindStoredLocalTracks(tracks)
                }
                val offsets = state.settings.lyricOffsets
                if (offsets.keys.any(portableTrackId::matches)) {
                    val bound = io { PlaylistCodec.bindBackupLyricOffsets(offsets, store.backupLibrary(tracks)) }
                    if (bound != offsets) saveSettings(state.settings.copy(lyricOffsets = bound))
                }
                // 先导入备份再扫描曲库时，同步重绑此前暂存的 local:<sha256> 配词指纹；部分失败时仍失效已落盘曲目。
                val reboundLyrics = linkedSetOf<String>()
                try {
                    lyricWrites.withLock {
                        io { lyricMatches.rebindLocalBindings(store.backupLibrary(tracks), reboundLyrics) }
                    }
                } finally {
                    if (reboundLyrics.isNotEmpty()) playback.invalidateLyrics(reboundLyrics)
                }
                mutableState.update { it.copy(tracks = tracks, userLists = rebound) }
                if (announce) notify("已扫描 ${tracks.size} 首曲目")
            }
        } catch (error: Exception) {
            reportFailure("扫描曲库失败", error)
        } finally {
            mutableState.update { it.copy(scanning = false) }
        }
    }

    fun addSafFolder(uri: Uri) = changeFolder(uri, add = true)

    fun removeSafFolder(uri: Uri) = changeFolder(uri, add = false)

    private fun changeFolder(uri: Uri, add: Boolean) = operation("更新曲库目录失败") {
        val state = uiState.value
        val folders = state.settings.safFolderUris
        val rawUri = uri.toString()
        val updated = if (add) (folders + rawUri).distinct() else folders - rawUri
        if (updated != folders) saveSettings(state.settings.copy(safFolderUris = updated))
        if (!add) {
            io {
                try {
                    val resolver = application.contentResolver
                    val permission = resolver.persistedUriPermissions.firstOrNull { it.uri == uri }
                    val flags = (if (permission?.isReadPermission == true) Intent.FLAG_GRANT_READ_URI_PERMISSION else 0) or
                        (if (permission?.isWritePermission == true) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0)
                    if (flags != 0) resolver.releasePersistableUriPermission(uri, flags)
                } catch (_: SecurityException) {
                    // 已撤销的目录授权无需再次释放。
                }
            }
        }
        scans.trySend(true)
    }

    fun playTrackInQueue(tracks: List<LocalTrack>, index: Int, fromDiscovery: Boolean = false) {
        val track = tracks.getOrNull(index) ?: return
        queueRequest?.cancel()
        if (tracks == playback.state.value.queue && playback.state.value.isConnected) {
            radio.cancelStart()
            playback.playQueueItem(index)
            return
        }
        radio.leave()
        val video = track.takeIf { it.isOnline }?.toOnlineTrack()?.takeIf { it.sourceId == MusicSourceId.BILIBILI.id }
        val bvid = video?.bvid
        if (bvid != null && (fromDiscovery || track.pageCount > 1 || (video.cid ?: 0) <= 0) && track.playable) {
            queueRequest = viewModelScope.launch {
                val result = withTimeoutOrNull(15_000) { sourceRegistry.resolveMultiPages(bvid) }
                val pages = result?.data.orEmpty().map { it.copy(pageCount = 1).toPlayableTrack().copy(sourceLocked = track.sourceLocked) }
                if (pages.size == 1) {
                    submitTrackQueue(tracks.mapIndexed { i, queued -> if (i == index) pages.single() else queued }, index)
                } else if (pages.isNotEmpty()) {
                    val start = pages.indexOfFirst { it.id == track.id }.coerceAtLeast(0)
                    submitTrackQueue(pages, start)
                } else {
                    if (track.pageCount > 1) notify(result?.message?.ifBlank { "无法加载分 P，尝试播放当前视频" }
                        ?: "加载分 P 超时，尝试播放当前视频")
                    submitTrackQueue(tracks, index)
                }
            }
        } else submitTrackQueue(tracks, index)
    }

    internal fun playablePlaylist(tracks: List<LocalTrack>): List<LocalTrack> =
        tracks.filter { it.canEnterPlaylist() }

    internal fun playAll(tracks: List<LocalTrack>) {
        val playable = playablePlaylist(tracks)
        if (playable.isEmpty()) return
        queueRequest?.cancel()
        radio.leave()
        playback.setQueue(playable, 0)
    }

    internal suspend fun prefetchRecommendationCover(card: RecommendationCard, accountRevision: Long?) {
        if (card.kind in setOf(RecommendationKind.Daily, RecommendationKind.PrivateFm) && accountRevision == null) return
        if (card.coverKey(accountRevision) !in mutableRecommendationCovers.value) {
            loadRecommendationTracks(card, accountRevision, refresh = false, background = true)
        }
    }

    internal suspend fun loadRecommendationTracks(
        card: RecommendationCard, accountRevision: Long?, refresh: Boolean, background: Boolean = false,
    ) =
        sourceRegistry.cachedRecommendationTracks(card, accountRevision, viewModelScope, refresh, background).also { result ->
            if (result?.ok == true) {
                val cover = result.data.orEmpty().firstNotNullOfOrNull { it.coverUrl?.takeIf(String::isNotBlank) }
                mutableRecommendationCovers.update { it + (card.coverKey(accountRevision) to cover) }
            }
        }

    fun openRecommendation(card: RecommendationCard, refresh: Boolean = false) {
        recommendationRequest?.cancel()
        val source = MusicSourceId.entries.firstOrNull { it.id == card.sourceId } ?: return
        if (source == MusicSourceId.LOCAL) {
            val state = uiState.value
            val byId = (state.playback.queue + state.tracks).associateBy { it.id }
            val tracks = localRecommendationTracks(card, state, byId)
            mutablePlaylistDetail.value = PlaylistDetailState(card, tracks, loading = false)
            return
        }

        mutablePlaylistDetail.value = PlaylistDetailState(card)
        recommendationRequest = viewModelScope.launch {
            val accountRevision = uiState.value.accounts.profiles[source.id]?.takeIf { it.loggedIn }?.updatedAtMs
            val result = loadRecommendationTracks(card, accountRevision, refresh)
            val tracks = result?.data.orEmpty().map { it.toPlayableTrack() }
            val login = source.takeIf {
                result?.code in setOf(SourceErrorCode.UNAUTHENTICATED, SourceErrorCode.EXPIRED)
            }
            val error = when {
                result == null -> "加载超时，请重试"
                !result.ok -> result.message.ifBlank { "加载曲目失败，请重试" }
                else -> null
            }
            mutablePlaylistDetail.value = PlaylistDetailState(card, tracks, loading = false,
                error = error, loginSource = login)
        }
    }

    internal fun dismissPlaylistDetail() {
        recommendationRequest?.cancel()
        mutablePlaylistDetail.value = null
    }

    private fun submitTrackQueue(tracks: List<LocalTrack>, index: Int) {
        if (tracks == playback.state.value.queue && playback.state.value.isConnected) {
            playback.playQueueItem(index)
        } else {
            playback.setQueue(tracks, index)
        }
    }

    fun openLyricMatch(track: LocalTrack) {
        val current = playback.state.value
        if (current.currentTrack?.id != track.id) return
        val query = defaultLyricMatchQuery(track.title, track.artist, track.toOnlineTrack().sourceId == "bilibili")
        mutableLyricMatch.value = LyricMatchSheetState(track, query, hasCurrentLyrics = current.lyrics.isNotEmpty())
        searchLyricMatch()
        viewModelScope.launch {
            val memory = lyricWrites.withLock { io { lyricMatches.load(track.id) } } ?: return@launch
            val label = if (memory.cleared) "已记住：不显示歌词" else {
                val title = memory.candidateTitle?.takeIf(String::isNotBlank) ?: track.title
                val source = memory.sourceLabel ?: memory.lyrics.matchedSource
                "已记住配词：" + listOf(title, source).filter(String::isNotBlank).joinToString(" · ")
            }
            val sheet = mutableLyricMatch.value ?: return@launch
            if (sheet.track.id == track.id) mutableLyricMatch.value = sheet.copy(memoryLabel = label)
        }
    }

    private fun cancelLyricRequest() {
        lyricRequestId++
        lyricRequest?.cancel()
        lyricRequest = null
    }

    fun dismissLyricMatch() {
        cancelLyricRequest()
        mutableLyricMatch.value = null
    }

    fun updateLyricMatchQuery(value: String) {
        val sheet = mutableLyricMatch.value ?: return
        if (sheet.applying) return
        val query = value.take(240)
        if (query == sheet.query) return
        cancelLyricRequest()
        mutableLyricMatch.value = LyricMatchSheetState(
            sheet.track, query, hasCurrentLyrics = sheet.hasCurrentLyrics, memoryLabel = sheet.memoryLabel,
        )
    }

    private fun requestLyrics(
        pending: LyricMatchSheetState,
        load: suspend () -> LyricMatchSheetState,
    ) {
        cancelLyricRequest()
        val requestId = lyricRequestId
        mutableLyricMatch.value = pending
        lyricRequest = viewModelScope.launch {
            val result = try {
                withContext(Dispatchers.IO) { load() }
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                pending.copy(error = "在线配词失败，请稍后重试")
            }
            // 搜索、预览、自动匹配共用序号，换曲或关闭后旧请求也不能应用歌词。
            if (requestId != lyricRequestId || playback.state.value.currentTrack?.id != pending.track.id) return@launch
            mutableLyricMatch.value = result.copy(
                searching = false, loadingCandidateId = null, applying = false,
                hasCurrentLyrics = playback.state.value.lyrics.isNotEmpty(),
                memoryLabel = mutableLyricMatch.value?.memoryLabel,
            )
            if (pending.applying && result.error == null) applyPreviewedLyrics()
        }
    }

    fun searchLyricMatch() {
        val sheet = mutableLyricMatch.value ?: return
        if (sheet.applying) return
        val track = sheet.track
        val request = LyricMatchSheetState(
            track, sheet.query.trim(), hasCurrentLyrics = sheet.hasCurrentLyrics, memoryLabel = sheet.memoryLabel,
        )
        if (request.query.isBlank()) {
            cancelLyricRequest()
            mutableLyricMatch.value = request.copy(error = "请输入歌名或艺人")
            return
        }
        requestLyrics(request.copy(searching = true)) {
            val result = sourceRegistry.searchLyricCandidates(
                request.query, track.durationSec, track.toOnlineTrack().sourceId == "bilibili",
            )
            request.copy(candidates = result.data.orEmpty(), error = when {
                !result.ok -> result.message.ifBlank { "搜索失败，请稍后重试" }
                result.data.isNullOrEmpty() -> "没有找到相关歌曲，试试修改歌名或艺人"
                else -> null
            })
        }
    }

    internal fun previewLyricCandidate(candidate: LyricSearchCandidate) = loadLyricMatch(candidate)

    fun autoMatchLyricInSheet() = loadLyricMatch(null)

    private fun loadLyricMatch(candidate: LyricSearchCandidate?) {
        val sheet = mutableLyricMatch.value ?: return
        if (sheet.applying || (candidate != null && candidate !in sheet.candidates)) return
        val track = sheet.track
        val pending = sheet.copy(
            searching = false, selectedCandidate = candidate, loadingCandidateId = candidate?.track?.id,
            previewLyrics = null, previewLines = emptyList(), applying = candidate == null, error = null,
        )
        requestLyrics(pending) {
            val result = if (candidate != null) sourceRegistry.fetchCandidateLyrics(candidate.track)
            else withTimeoutOrNull(50_000) { sourceRegistry.autoMatchLyrics(track) }
            val lyrics = result?.takeIf { it.ok }?.data
            val lines = lyrics?.toLyricLines(track.startSec ?: 0.0).orEmpty()
            if (lines.isEmpty()) {
                pending.copy(error = result?.message?.ifBlank { "未找到带时间轴的歌词" } ?: "在线配词超时，请重试")
            } else pending.copy(previewLyrics = lyrics, previewLines = lines)
        }
    }

    fun applyPreviewedLyrics() {
        val sheet = mutableLyricMatch.value ?: return
        val lyrics = sheet.previewLyrics ?: return
        val track = sheet.track
        if (sheet.previewLines.isEmpty() || playback.state.value.currentTrack?.id != track.id) return
        playback.applyMatchedLyrics(track, sheet.previewLines)
        dismissLyricMatch()
        persistLyrics("歌词已应用，记住配词失败") {
            io { lyricMatches.saveMatch(track.id, lyrics, sheet.selectedCandidate) }
            if (track.isOnline) {
                notify("已应用并记住该曲目配词")
                return@persistLyrics
            }
            try {
                io {
                    val offset = track.startSec ?: 0.0
                    val lrc = lyrics.lrc.takeIf { Lyrics.parseLRC(it).isNotEmpty() } ?: Lyrics.yrcToLrc(lyrics.yrc)
                    val sidecar = if (offset == 0.0) lrc else Lyrics.upstreamLyricLrc(
                        Lyrics.parseLRC(lrc).map { it.copy(t = it.t + offset) },
                    )
                    scanner.saveMatchedLyrics(application, track, sidecar)
                }
                notify("已应用并保存配词")
            } catch (error: Exception) {
                reportFailure("已记住配词，保存本地歌词文件失败", error)
            }
        }
    }

    fun clearTrackLyrics() {
        val track = mutableLyricMatch.value?.track ?: return
        playback.clearMatchedLyrics(track)
        dismissLyricMatch()
        persistLyrics("歌词已清除，记住设置失败") {
            io { lyricMatches.saveCleared(track.id) }
            notify("已清除并记住该曲目歌词设置")
        }
    }

    fun restoreDefaultLyrics() {
        val track = mutableLyricMatch.value?.track ?: return
        dismissLyricMatch()
        persistLyrics("恢复默认歌词失败") {
            io { lyricMatches.remove(track.id) }
            playback.restoreDefaultLyrics(track.id)
            notify("已恢复默认歌词设置")
        }
    }

    // 写入独立于面板生命周期，应用、清除和恢复按提交顺序执行。
    private fun persistLyrics(failure: String, action: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                lyricWrites.withLock { action() }
            } catch (error: Exception) {
                reportFailure(failure, error)
            }
        }
    }

    fun togglePlayPause() {
        radio.cancelStart()
        val state = playback.state.value
        if (state.playWhenReady) playback.pause() else playback.play()
    }

    fun skipNext() {
        radio.manualSkip()
        playback.next()
    }

    fun skipPrev() {
        radio.cancelStart()
        playback.previous()
    }

    fun seekTo(ms: Long) {
        radio.cancelStart()
        playback.seekTo(ms / 1000.0)
    }

    internal fun readLyricPositionSec(trackId: String, revision: Long): Double? =
        playback.readLyricPositionSec(trackId, revision)

    fun setSleepTimer(minutes: Int) {
        if (!playback.setSleepTimer(minutes)) notify("播放服务尚未连接")
    }

    fun extendSleepTimer() = playback.extendSleepTimer()

    fun sleepAfterCurrentTrack() {
        if (!playback.sleepAfterCurrent()) notify("请先选择可播放的曲目")
    }

    fun selectMusicSource(source: MusicSourceId) {
        if (source in librarySources) updateAccounts { it.copy(activeSource = source.id) }
    }

    suspend fun pollSourceQrLogin(session: QrLoginSession): QrPollResult {
        var refreshAccounts = true
        try {
            val result = sourceRegistry.pollQrLogin(session)
            refreshAccounts = result is QrPollResult.Authorized
            return result
        } finally {
            if (refreshAccounts) withContext(NonCancellable) {
                writes.withLock { reloadAccounts() }
            }
        }
    }

    suspend fun verifySourceLogin(source: MusicSourceId, cookie: String): SourceResult<AccountProfile> {
        try {
            return sourceRegistry.verifyAndSaveCookie(source, cookie)
        } finally {
            withContext(NonCancellable) {
                writes.withLock { reloadAccounts() }
            }
        }
    }

    fun signOutSource(source: MusicSourceId) = operation("退出登录失败，请重试") {
        val result = sourceRegistry.signOut(source)
        if (!result.ok) {
            notify("退出登录失败，请重试")
            return@operation
        }
        WebLoginPlatform.forSource(source)?.awaitClear()
        reloadAccounts()
    }

    fun setCustomGatewayEnabled(enabled: Boolean) = updateAccounts { it.copy(customGatewayEnabled = enabled) }

    fun setCustomGatewayUrl(rawUrl: String) = updateAccounts {
        val url = rawUrl.trim()
        require(url.isEmpty() || isValidGatewayUrl(url))
        it.copy(customGatewayUrl = url)
    }

    private var albumUndoTimer: Job? = null

    internal fun activeFavoriteAlbumScopes() = uiState.value.let { activeFavoriteAlbumScopes(it.accounts, it.settings) }

    private suspend fun mergeAlbumScopes(storeBefore: FavoriteAlbums.Store, accounts: AccountsDisplayState,
                                         settings: AppSettingsState): FavoriteAlbums.Store {
        val next = storeBefore.withAlbumScopes(activeFavoriteAlbumScopes(accounts, settings))
        if (next.lastScopes == storeBefore.lastScopes) return storeBefore
        val updated = next.copy(updatedAt = System.currentTimeMillis())
        // 收藏文件写入异常不应阻塞登录或曲库启动。
        try {
            io { store.saveFavoriteAlbums(updated) }
        } catch (error: Exception) {
            reportFailure("专辑收藏账号信息保存失败", error)
        }
        return updated
    }

    private suspend fun applyAlbumAccounts(accounts: AccountsDisplayState, settings: AppSettingsState = uiState.value.settings) {
        val changed = activeFavoriteAlbumScopes() != activeFavoriteAlbumScopes(accounts, settings)
        val albums = mergeAlbumScopes(uiState.value.favoriteAlbums, accounts, settings)
        if (changed) albumUndoTimer?.cancel()
        mutableState.update { it.copy(accounts = accounts, settings = settings, favoriteAlbums = albums,
            favoriteAlbumUndo = if (changed) null else it.favoriteAlbumUndo) }
    }

    private suspend fun commitAlbums(next: FavoriteAlbums.Store, removed: LibraryTrack? = null) {
        io { store.saveFavoriteAlbums(next) }
        albumUndoTimer?.cancel()
        mutableState.update { it.copy(favoriteAlbums = next, favoriteAlbumUndo = removed) }
        if (removed != null) albumUndoTimer = viewModelScope.launch {
            delay(12_000)
            dismissFavoriteAlbumUndo()
        }
    }

    internal fun toggleFavoriteAlbum(record: LibraryTrack, onRemoved: Boolean) = operation("专辑收藏保存失败") {
        val albums = uiState.value.favoriteAlbums
        val clean = FavoriteAlbums.sanitizeRecord(record) ?: return@operation
        val key = clean["key"] as String
        val source = clean["source"] as String
        val active = activeFavoriteAlbumScopes()
        val now = System.currentTimeMillis()
        if (onRemoved) {
            val old = albums.items.find { it["key"] == key } ?: return@operation
            if (FavoriteAlbums.visibleForScopes(albums, active).any { it["key"] == key })
                commitAlbums(albums.withoutAlbum(key, now), old)
        } else if (clean["accountScope"] == (active[source] ?: "$source:guest") && albums.items.none { it["key"] == key }) {
            commitAlbums(FavoriteAlbums.upsert(albums, clean, now))
        }
    }

    internal fun undoUnfavoriteAlbum() = operation("撤销失败") {
        val record = uiState.value.favoriteAlbumUndo ?: return@operation
        commitAlbums(uiState.value.favoriteAlbums.restoreAlbum(record, System.currentTimeMillis()))
    }

    internal fun dismissFavoriteAlbumUndo() {
        mutableState.update { it.copy(favoriteAlbumUndo = null) }
    }

    internal fun rebindFavoriteAlbum(oldKey: String, target: LibraryTrack, onSaved: (LibraryTrack) -> Unit) =
        operation("关联专辑失败") {
            val albums = uiState.value.favoriteAlbums
            val old = FavoriteAlbums.visibleForScopes(albums, activeFavoriteAlbumScopes())
                .find { it["key"] == oldKey && it["loggedOut"] != true } ?: return@operation
            val next = FavoriteAlbums.rebindRecord(albums, oldKey, target, System.currentTimeMillis())
            val key = FavoriteAlbums.albumKey(target + ("accountScope" to old["accountScope"]))
            val saved = next.items.find { it["key"] == key } ?: return@operation
            commitAlbums(next)
            onSaved(saved)
        }

    private fun updateAccounts(transform: (AccountsDisplayState) -> AccountsDisplayState) = operation("保存账号设置失败") {
        val updated = io { store.updateAccountsDisplayState(transform) }
        applyAlbumAccounts(updated)
    }

    private suspend fun reloadAccounts() {
        val updated = io { store.loadAccountsDisplayState() }
        applyAlbumAccounts(updated)
    }

    fun cyclePlayMode() = updateSettings {
        if (radio.active.value) {
            notify("请先在当前队列返回原队列，再切换播放模式")
            return@updateSettings it
        }
        val next = when (playback.state.value.playMode) {
            "seq" -> "loop"
            "loop" -> "one"
            "one" -> "shuffle"
            else -> "seq"
        }
        it.copy(playMode = next)
    }

    fun toggleFavorite(track: LocalTrack) = toggleFavorite(track.toTrackReference())

    internal fun removeUnavailableFavorite(track: JsonObject) = toggleFavorite(track, removeOnly = true)

    private fun toggleFavorite(track: JsonObject, removeOnly: Boolean = false) =
        updateLists("保存红心失败") { store.toggleFavorite(track, removeOnly) }

    fun saveQueueSelection(name: String, tracks: List<LocalTrack>) =
        updateLists("保存失败，每个歌单最多 2000 首，最多创建 100 个歌单") {
            store.createFromTracks(name, tracks)
        }

    fun playSelectedNext(original: List<LocalTrack>, selected: Set<Int>, current: Int, mode: String,
                         undo: Boolean = false): Boolean {
        if (!playback.playSelectedNext(original, selected, current, mode, undo)) return false
        if (!undo) for (index in selected) radio.keep(original[index].id)
        if (mode in setOf("one", "shuffle") && (!undo || playback.state.value.playMode == "seq")) {
            val next = if (undo) mode else "seq"
            playback.setPlayMode(next)
            updateSettings { it.copy(playMode = next) }
        }
        return true
    }

    fun editQueue(original: List<LocalTrack>, selected: Set<Int>, undo: Boolean): Boolean =
        playback.editQueue(original, selected, undo)

    fun createCustomPlaylist(name: String, firstTrack: LocalTrack? = null) =
        updateLists("新建歌单失败，请检查名称或歌单数量") {
            store.createCustomPlaylist(name, firstTrack)
        }

    fun addTrackToCustomPlaylist(listId: String, track: LocalTrack) =
        updateLists("添加曲目失败，请检查歌单容量") { store.addTrackToCustomPlaylist(listId, track) }

    fun addTrackToAccountPlaylist(
        source: MusicSourceId, playlist: OnlinePlaylist, track: LocalTrack, onDone: (SourceResult<String>) -> Unit,
    ) {
        viewModelScope.launch {
            val result = try {
                withTimeoutOrNull(20_000) { sourceRegistry.addTrackToAccountPlaylist(source, playlist, track) }
                    ?: SourceResult(false, code = SourceErrorCode.NETWORK, message = "添加到账号歌单超时，请稍后重试")
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                SourceResult(false, code = SourceErrorCode.NETWORK, message = "添加到账号歌单失败，请重试")
            }
            notify(if (result.ok) result.data ?: "已添加到「${playlist.name}」"
                else result.message.ifBlank { "添加到账号歌单失败，请重试" })
            onDone(result)
        }
    }

    fun removeTrackFromCustomPlaylist(playlist: JsonObject, position: Int) =
        updateLists("未能移除歌曲，请重新打开歌单后再试") {
            store.removeTrackFromCustomPlaylist(playlist.text("id"), position, playlist.rows("tracks"))
        }

    fun renameCustomPlaylist(listId: String, name: String) =
        updateLists("重命名歌单失败，请检查名称") { store.renameCustomPlaylist(listId, name) }

    fun deleteCustomPlaylist(listId: String) =
        updateLists("删除歌单失败") { store.deleteCustomPlaylist(listId) }

    fun moveQueueItem(fromIndex: Int, toIndex: Int, expectedTrackId: String, queue: List<LocalTrack>) =
        playback.moveQueueItem(fromIndex, toIndex, expectedTrackId, queue)

    fun removeQueueItem(index: Int, expectedTrackId: String, queue: List<LocalTrack>) =
        playback.removeQueueItem(index, expectedTrackId, queue)

    fun retryCurrentTrack() = playback.retryCurrentTrack()

    private fun updateLists(error: String, update: () -> UserLists) = operation(error) {
        val lists = io(update)
        mutableState.update { it.copy(userLists = lists) }
    }

    fun checkForAppUpdate() {
        when (mutableAppUpdateState.value) {
            AppUpdateUiState.Checking, is AppUpdateUiState.Downloading -> return
            else -> Unit
        }
        mutableAppUpdateState.value = AppUpdateUiState.Checking
        viewModelScope.launch {
            try {
                val result = AppUpdater.checkForUpdate()
                val release = result.release
                mutableAppUpdateState.value = if (result.hasUpdate && release != null) {
                    AppUpdateUiState.Available(release)
                } else {
                    AppUpdateUiState.UpToDate
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                mutableAppUpdateState.value = AppUpdateUiState.Error(
                    updateErrorMessage(error, "无法检查 GitHub 更新，请检查网络连接后重试"),
                )
            }
        }
    }

    fun downloadAppUpdate() {
        val available = mutableAppUpdateState.value as? AppUpdateUiState.Available ?: return
        mutableAppUpdateState.value = AppUpdateUiState.Downloading(0, available.release.apk.sizeBytes)
        appUpdateDownload = viewModelScope.launch {
            try {
                val download = AppUpdater.downloadApk(application, available.release) { downloaded, total ->
                    mutableAppUpdateState.value = AppUpdateUiState.Downloading(downloaded, total)
                }
                mutableAppUpdateState.value = AppUpdateUiState.ReadyToInstall(available.release, download)
                installDownloadedUpdate()
            } catch (error: CancellationException) {
                mutableAppUpdateState.value = available
                throw error
            } catch (error: Exception) {
                mutableAppUpdateState.value = AppUpdateUiState.Error(
                    updateErrorMessage(error, "无法下载安装包，请检查网络连接或存储空间后重试"),
                    retryFrom = available,
                )
            }
        }
    }

    fun cancelAppUpdateDownload() {
        if (mutableAppUpdateState.value is AppUpdateUiState.Downloading) appUpdateDownload?.cancel()
    }

    fun installDownloadedUpdate() {
        val ready = mutableAppUpdateState.value as? AppUpdateUiState.ReadyToInstall ?: return
        try {
            val result = AppUpdater.installApk(application, ready.download.file)
            mutableAppUpdateState.value = ready.copy(needsPermission = result == AppUpdater.InstallLaunchResult.NeedsPermission)
        } catch (error: Exception) {
            val retryFrom = if (ready.download.file.isFile) ready else AppUpdateUiState.Available(ready.release)
            mutableAppUpdateState.value = AppUpdateUiState.Error(
                updateErrorMessage(error, "无法打开系统安装界面，请重试"),
                retryFrom = retryFrom,
            )
        }
    }

    fun retryAppUpdate() {
        val error = mutableAppUpdateState.value as? AppUpdateUiState.Error ?: return
        mutableAppUpdateState.value = error.retryFrom
        when (error.retryFrom) {
            is AppUpdateUiState.Available -> downloadAppUpdate()
            is AppUpdateUiState.ReadyToInstall -> installDownloadedUpdate()
            else -> checkForAppUpdate()
        }
    }

    fun openUrl(url: String) {
        if (!AppUpdater.isAllowedUrl(url)) {
            notify("GitHub 链接不受信任")
            return
        }
        try {
            application.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: Exception) {
            notify("无法打开浏览器，请确认设备已安装浏览器")
        }
    }

    private fun updateErrorMessage(error: Exception, fallback: String): String = when (error) {
        is AppUpdater.UpdateException -> error.message ?: fallback
        is SocketTimeoutException -> "连接 GitHub 超时，请稍后重试"
        else -> fallback
    }

    private fun applyFont(typeface: Typeface?) {
        // 界面与悬浮窗使用同一次解析的字体，避免重复读取大文件。
        mutableCustomTypeface.value = typeface
        mutableCustomFontFamily.value = typeface?.let { FontFamily(it) }
        playback.updateDesktopTypeface(typeface)
    }

    fun clearListeningStats() = operation("清空听歌统计失败") {
        val empty = io { store.clearListeningStats() }
        com.nckik.music.audio.PlaybackService.resetStatsSession()
        mutableState.update { it.copy(listeningStats = empty) }
        notify("已清空全部本地听歌统计")
    }

    fun importCustomBackdrop(uri: Uri) = operation("背景导入失败，请选择 20 MB 内的 JPEG、PNG 或 WebP 图片") {
        val image = io { CustomBackdropStore.importImage(application, uri) }
        val bitmap = io { checkNotNull(CustomBackdropStore.loadBackdropBitmap(application, image.fileName)) }
        val current = uiState.value.settings
        saveSettings(current.copy(customBackdrop = current.customBackdrop.copy(
            fileName = image.fileName, displayName = image.displayName, revision = image.revision,
        )))
        backdrop.value = bitmap
    }

    fun resetCustomBackdrop() = operation("恢复封面背景失败") {
        saveSettings(uiState.value.settings.copy(customBackdrop = CustomBackdropConfig()))
        backdrop.value = null
        io { CustomBackdropStore.clearAll(application) }
    }

    private fun checkUsbPermission() {
        usbCheck?.cancel()
        if (!uiVisible || uiState.value.settings.usbExclusive == UsbExclusiveMode.Off) return
        usbCheck = viewModelScope.launch {
            val dac = io { if (UsbUacNative.isLoaded) PlaybackService.queryUsbDacInfo(application) else null }
            if (!uiVisible || uiState.value.settings.usbExclusive == UsbExclusiveMode.Off) return@launch
            val device = usbPrompt.take(dac, audioPath.value.needsUsbFallback) ?: return@launch
            if (!PlaybackService.requestUsbDacPermission(application, device)) notify("无法请求 USB DAC 授权")
        }
    }

    fun setDacHardwareVolume(percent: Int) {
        viewModelScope.launch {
            if (!io { PlaybackService.setDacHardwareVolume(percent) }) notify("无法调整 DAC 硬件音量")
        }
    }

    fun refreshStreamCacheBytes() {
        viewModelScope.launch { cacheBytes.value = io { PlaybackService.currentStreamCacheBytes(application) } }
    }

    fun clearStreamCache() = operation("清理在线缓存失败") {
        io { PlaybackService.clearStreamCache(application) }
        refreshStreamCacheBytes()
    }

    fun importCustomFont(uri: Uri) = operation("字体导入失败，请检查文件和可用空间") {
        when (val result = io { CustomFontStore.importFont(application, uri) }) {
            is FontImportResult.Failure -> notify(result.message)
            is FontImportResult.Success -> {
                val meta = result.meta
                val font = io { CustomFontStore.loadTypeface(application, meta.fileName) }
                    ?: return@operation notify("无法加载导入的字体，请重新选择")
                val current = uiState.value.settings
                saveSettings(current.copy(
                    customFontName = meta.displayName,
                    customFontFile = meta.fileName,
                    customFontRevision = current.customFontRevision + 1,
                ))
                applyFont(font)
                notify("已应用字体「${meta.displayName}」")
            }
        }
    }

    fun resetCustomFont() = operation("恢复默认字体失败") {
        val current = uiState.value.settings
        saveSettings(current.copy(customFontName = "", customFontFile = "", customFontRevision = 0L))
        applyFont(null)
        io { CustomFontStore.clearCustomFonts(application) }
        notify("已恢复系统默认字体")
    }

    fun updateDesktopLyrics(transform: (DesktopLyricConfig) -> DesktopLyricConfig) {
        val current = PlaybackService.desktopLyricConfigFlow.value ?: uiState.value.settings.desktopLyrics
        PlaybackService.updateDesktopLyricConfig(transform(current))
    }

    private fun canShowDesktopLyrics() = runCatching {
        DesktopLyricOverlay.canDrawOverlays(application)
    }.getOrDefault(false)

    fun toggleDesktopLyrics(requestPermission: () -> Unit) {
        val current = PlaybackService.desktopLyricConfigFlow.value ?: uiState.value.settings.desktopLyrics
        if (!current.enabled && !canShowDesktopLyrics()) {
            savedState["pendingDesktopLyrics"] = true
            requestPermission()
            return
        }
        updateDesktopLyrics { it.copy(enabled = !it.enabled) }
    }

    fun onOverlayPermissionRequestFailed() {
        savedState.remove<Boolean>("pendingDesktopLyrics")
        notify("无法打开悬浮窗设置，请在系统设置中允许本应用显示在其他应用上层")
    }

    fun onOverlayPermissionMaybeChanged() = operation("检查悬浮窗权限失败") {
        val pending = savedState.remove<Boolean>("pendingDesktopLyrics") == true
        val current = PlaybackService.desktopLyricConfigFlow.value ?: uiState.value.settings.desktopLyrics
        if (!pending && !current.enabled) return@operation
        val granted = canShowDesktopLyrics()
        updateDesktopLyrics { it.copy(enabled = granted) }
        if (!granted) notify("未获得悬浮窗权限，桌面歌词已关闭")
    }

    fun adjustLyricOffset(trackId: String, deltaSec: Double) = updateSettings { current ->
        val value = (current.lyricOffsets[trackId] ?: 0.0) + deltaSec
        current.copy(lyricOffsets = mergeLyricOffsets(current.lyricOffsets, mapOf(trackId to value)))
    }

    fun resetLyricOffset(trackId: String) = updateSettings { it.copy(lyricOffsets = it.lyricOffsets - trackId) }

    fun updateSettings(transform: (AppSettingsState) -> AppSettingsState) = operation("保存设置失败") {
        val current = uiState.value.settings
        val next = transform(current).normalizedSettings()
        if (next != current) {
            saveSettings(next)
            if (current.streamQuality != next.streamQuality) {
                if (playback.state.value.currentTrack?.isOnline == true) playback.reloadCurrentOnlineTrack()
                val label = streamQualityOptions.firstOrNull { it.first == next.streamQuality }?.second ?: "高品"
                notify("已切换在线音质为「${label}」")
            }
            if (current.lowLatencyAudio != next.lowLatencyAudio) {
                notify("低延迟输出设置将在下次重新准备播放时生效")
            }
        }
    }

    private suspend fun saveSettings(settings: AppSettingsState) {
        val previous = uiState.value.settings
        io { store.saveSettings(settings) }
        if (previous.navidrome != settings.navidrome || previous.webdav != settings.webdav)
            applyAlbumAccounts(uiState.value.accounts, settings)
        else mutableState.update { it.copy(settings = settings) }
        applyPlaybackSettings(previous, settings)
    }

    private fun applyPlaybackSettings(previous: AppSettingsState, next: AppSettingsState) {
        val activeMode = if (previous.playMode != next.playMode) next.playMode else playback.state.value.playMode
        playback.applySettings(next.copy(
            playMode = activeMode,
            desktopLyrics = PlaybackService.desktopLyricConfigFlow.value ?: next.desktopLyrics,
        ))
    }

    fun updatePeq(config: PeqConfig) = updateSettings { it.copy(peq = Peq.normalizePeqConfig(config)) }

    fun importAutoEq(text: String) = operation("导入 AutoEQ 失败") {
        val result = io { Peq.parseAutoEqText(text) }
        val preset = result.preset ?: return@operation notify(result.error ?: "无法识别预设")
        val settings = uiState.value.settings
        val config = settings.peq
        if (config.presets.size >= 24) return@operation notify("最多保存 24 个自定义预设")
        val added = config.addPreset(preset, audioPath.value.outputDeviceLabel)
        saveSettings(settings.copy(peq = added))
        notify((listOf("已导入 ${preset.bands.size} 个频段") + result.warnings).joinToString("，"))
    }

    suspend fun exportAutoEq(): String = writes.withLock {
        val preset = Peq.resolveEffectivePeq(uiState.value.settings.peq, audioPath.value.outputDeviceLabel).preset
        Peq.exportAutoEqText(preset)
    }

    suspend fun exportThemeJson(): String = writes.withLock { io { store.exportThemeJson() } }

    suspend fun exportBackupJson(): String = writes.withLock {
        val state = uiState.value
        val tracks = state.tracks
        val knownTrackIds = linkedSetOf<String>()
        tracks.forEach { knownTrackIds += it.id }
        state.playback.queue.forEach { knownTrackIds += it.id }
        state.userLists.rows("favorites").forEach { it.text("id").takeIf(String::isNotBlank)?.let(knownTrackIds::add) }
        state.userLists.rows("history").forEach { it.text("id").takeIf(String::isNotBlank)?.let(knownTrackIds::add) }
        state.userLists.rows("playlists").forEach { list ->
            list.rows("tracks").forEach { it.text("id").takeIf(String::isNotBlank)?.let(knownTrackIds::add) }
        }
        val bindings = lyricWrites.withLock { io { lyricMatches.exportBindings(knownTrackIds) } }
        io { store.exportBackupJson(tracks, bindings) }
    }

    fun importThemeJson(text: String) = previewImport(FileType.Theme, text)

    fun importBackupJson(text: String) = previewImport(FileType.Backup, text)

    private fun previewImport(type: FileType, text: String) = operation("读取导入文件失败") {
        val message = io {
            when (type) {
                FileType.Theme -> {
                    Theme.decodeThemeFile(text)
                    "应用此主题文件中的外观与音乐律动设置？"
                }
                FileType.Backup -> {
                    val summary = PlaylistCodec.backupSummary(PlaylistCodec.decodeBackup(text))
                    val statsNote = summary.text("statsEvents").takeIf { it.isNotBlank() && it != "0" }
                        ?.let { "和 $it 条听歌统计（含清空前的记录）" }.orEmpty()
                    "将合并 ${summary.text("favorites")} 首红心曲目、${summary.text("playlists")} 个歌单、" +
                        "${summary.text("history")} 条播放历史$statsNote，并应用备份中的兼容设置。"
                }
            }
        }
        pendingImport = PendingImport(type, text)
        mutableState.update { it.copy(importPreview = message) }
    }

    fun confirmImport() {
        val pending = pendingImport ?: return
        dismissImport()
        operation("导入失败") {
            notify(applyImport(pending))
        }
    }

    private suspend fun applyImport(pending: PendingImport): String {
        val current = uiState.value
        val updatedLyricIds = linkedSetOf<String>()
        try {
            when (pending.type) {
                FileType.Theme -> io { store.importThemeJson(pending.text) }
                FileType.Backup -> lyricWrites.withLock {
                    io {
                        store.importBackupJson(pending.text, current.tracks) { bindings ->
                            lyricMatches.importBindings(bindings, updatedLyricIds)
                        }
                    }
                }
            }
        } finally {
            val (settings, lists) = io { store.loadSettings() to store.loadUserLists() }
            val stats = io { store.loadListeningStats() }
            mutableState.update { it.copy(settings = settings, userLists = lists, listeningStats = stats) }
            applyPlaybackSettings(current.settings, settings)
            if (updatedLyricIds.isNotEmpty()) playback.invalidateLyrics(updatedLyricIds)
        }
        return if (pending.type == FileType.Theme) "主题已导入" else "备份已合并"
    }

    fun dismissImport() {
        pendingImport = null
        mutableState.update { it.copy(importPreview = null) }
    }

    internal val privateLibrary get() = sourceRegistry.privateLibrary

    internal suspend fun configureLibrary(key: String, secret: String, change: (AppSettingsState) -> AppSettingsState) {
        writes.withLock {
            val next = change(uiState.value.settings)
            withContext(kotlinx.coroutines.NonCancellable) {
                io { privateLibrary.save(key, next, secret) }
                saveSettings(next)
            }
        }
    }

    internal suspend fun previewHandoff(toPc: Boolean): HandoffPlan {
        val pc = privateLibrary.target(uiState.value.settings)
        val snapshot = playback.handoffState()
        val review = withContext(Dispatchers.IO) {
            val enhanced = "handoff-preview" in LanLinkClient.fetchInfo(pc).capabilities
            if (toPc) {
                val probe = LanLinkClient.checkHandoff(pc, snapshot.phoneReview(pc.pin).payload, enhanced)
                snapshot.phoneReview(pc.pin, probe)
            } else LanLinkClient.previewFromPc(pc, enhanced)
        }
        return HandoffPlan(toPc, pc, snapshot.handoffMark(), review)
    }

    internal suspend fun confirmHandoff(plan: HandoffPlan): String {
        fun current() = playback.handoffState().also {
            if (privateLibrary.target(uiState.value.settings) != plan.pc || it.handoffMark() != plan.mark)
                throw LanTransferException("播放队列或设备已变更，请重新预览")
        }
        if (!plan.review.allowed) throw LanTransferException("当前歌曲无法接力，请先切换歌曲")
        val pc = plan.pc
        val enhanced = plan.review.revision.isNotBlank()
        val snapshot = current()
        val fresh = withContext(Dispatchers.IO) {
            if (plan.toPc) LanLinkClient.checkHandoff(pc, snapshot.phoneReview(pc.pin).payload, enhanced)
            else null
        }
        val review = if (fresh != null) current().phoneReview(pc.pin, fresh)
            else withContext(Dispatchers.IO) { LanLinkClient.previewFromPc(pc, enhanced) }
        if (!review.sameQueue(plan.review)) throw LanTransferException("可接力的歌曲已变更，请重新预览")
        current()
        val payload = review.payload
        val count = payload.items.size
        if (plan.toPc) {
            val started = withContext(Dispatchers.IO) { LanLinkClient.sendReviewedHandoff(pc, review) }
            if (!payload.playing) return "电脑已接收 $count 首"
            if (!started) return "电脑已接收 $count 首，确认播放后请手动暂停手机"
            if (runCatching { current() }.isSuccess) playback.pause()
            else return "电脑已开始播放。手机队列已变更，未自动暂停"
            return "已在电脑上继续播放"
        }
        receiveHandoff(payload)
        if (!payload.playing) return "手机已接收 $count 首"
        // 等待新队列真正起播，不能把旧队列同名歌曲的播放回调当成接力成功。
        val oldEntries = plan.mark.entries.mapTo(mutableSetOf()) { it.second }
        val started = withTimeoutOrNull(12_000) {
            playback.state.first { state ->
                state.currentIndex == payload.currentIndex && state.queue.size == count &&
                    state.currentTrack?.queueEntryId?.let { it > 0 && it !in oldEntries } == true &&
                    state.queue.indices.all { state.queue[it].id == payload.items[it].id } &&
                    (state.isPlaying || state.error != null)
            }.isPlaying
        } == true
        if (!started) return "手机尚未开始播放，电脑会继续播放"
        val paused = try {
            privateLibrary.target(uiState.value.settings) == pc &&
                withContext(Dispatchers.IO) { LanLinkClient.pauseHandoff(pc, review.revision) }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) { false }
        return if (paused) "已在手机上继续播放" else "手机已开始播放，请检查电脑是否需要暂停"
    }

    private val collectionJournal = CollectionJournal(application.noBackupFilesDir)
    @Volatile private var reviewingCollection = false

    internal val colorPreview = MutableStateFlow<SharedColors?>(null)
    internal val previousColors = MutableStateFlow<com.nckik.music.core.CustomTheme?>(null)
    private var previewPin = ""

    internal suspend fun exchangeColors(action: String, colors: SharedColors? = null): SharedColors? {
        val settings = uiState.value.settings
        val pin = settings.lanServer.pin
        if (pin.isBlank() || (action == "consume" && pin != previewPin)) throw LanTransferException("请重新配对并接收")
        val result = withContext(Dispatchers.IO) {
            LanLinkClient.exchangeColors(privateLibrary.target(settings), action, colors)
        }
        if (pin != uiState.value.settings.lanServer.pin) throw LanTransferException("配对已变更")
        if (action == "peek" && result != null) {
            previewPin = pin
            colorPreview.value = result
        }
        return result
    }

    internal suspend fun finishPreview(colors: SharedColors, apply: Boolean) {
        exchangeColors("consume", colors)
        if (!colorPreview.compareAndSet(colors, null) || !apply) return
        updateSettings { settings ->
            if (settings.lanServer.pin != previewPin) return@updateSettings settings
            previousColors.value = settings.customTheme
            settings.copy(customTheme = colors.applyTo(settings.customTheme))
        }
    }

    internal fun undoColors() = updateSettings { settings ->
        val old = previousColors.value ?: return@updateSettings settings
        previousColors.value = null
        settings.copy(customTheme = settings.customTheme.copy(preset = old.preset, accentMode = old.accentMode,
            customBase = old.customBase, customPanel = old.customPanel, accentColor = old.accentColor))
    }

    private fun collectionBridge(target: LanLinkTarget): CollectionBridge {
        fun checkTarget() {
            if (privateLibrary.target(uiState.value.settings) != target) throw LanTransferException("配对已变更，请重新预览")
        }
        fun read(): PhoneCollection {
            checkTarget()
            return PhoneCollection(store.loadListsForSync(), store.loadSettingsForSync().lyricOffsets, lyricMatches.exportBindings(strict = true),
                radio.playedIds(), radio.dislikedIds(), CollectionDelta.copies(uiState.value.tracks, target.pin))
        }
        return CollectionBridge(collectionJournal, ::read, { before, after ->
            // 仅在提交本机数据时持锁，网络等待不阻塞播放、收藏和配词。
            withContext(NonCancellable) {
                writes.withLock {
                    lyricWrites.withLock {
                        val lists = radio.saveWithFeedback(before, after) { saveRadio ->
                            checkTarget()
                            store.applyCollection(before, after, lyricMatches, saveRadio)
                        }
                        val changed = (before.bindings.keys + after.bindings.keys).filterTo(mutableSetOf()) {
                            before.bindings[it] != after.bindings[it]
                        }
                        withContext(Dispatchers.Main.immediate) {
                            val previous = uiState.value.settings
                            val next = previous.copy(lyricOffsets = after.offsets)
                            mutableState.update { it.copy(userLists = lists, settings = next) }
                            if (previous != next) applyPlaybackSettings(previous, next)
                            if (changed.isNotEmpty()) playback.invalidateLyrics(changed)
                            if (before.played != after.played || before.disliked != after.disliked) radio.reconcileQueue()
                        }
                    }
                }
            }
        }) { pc, body ->
            checkTarget()
            LanLinkClient.collectionDelta(pc, body)
        }
    }

    private suspend fun <T> withCollection(block: suspend (CollectionBridge, LanLinkTarget, LanServerConfig) -> T): T =
        syncLock.withLock {
            withContext(Dispatchers.IO) {
                val settings = uiState.value.settings
                val target = privateLibrary.target(settings)
                if (target.pin.isEmpty()) throw LanTransferException("请先扫描电脑上的加密配对码")
                try {
                    block(collectionBridge(target), target, settings.lanServer)
                } catch (error: LanTransferException) {
                    throw error
                } catch (_: java.io.IOException) {
                    throw LanTransferException("手机未能保存变更，请检查存储空间后继续")
                } catch (_: IllegalArgumentException) {
                    throw LanTransferException("两端数据不一致，请重新预览")
                }
            }
        }

    internal suspend fun hasCollectionHistory() = io { collectionJournal.started() }

    internal suspend fun collectionStatus(pin: String) = io {
        val book = collectionJournal.read(pin)
        Triple(book.at, book.undo != null, book.intent != null)
    }

    internal data class CollectionPeer(val requested: Boolean = false, val pending: Boolean = false,
        val legacy: Boolean = false, val available: Boolean = true, val hint: String = "")

    internal suspend fun collectionPeer(checkVersion: Boolean) = withCollection { _, target, _ ->
        if (checkVersion) {
            val capabilities = LanLinkClient.fetchInfo(target).capabilities
            if ("collection-v2" !in capabilities) {
                val legacy = "collection" in capabilities
                return@withCollection CollectionPeer(legacy = legacy && !collectionJournal.started(), available = false,
                    hint = if (legacy) "请更新电脑端后再同步，避免恢复已经删除的记录。"
                        else "请在电脑的「设备互联」中开启「允许同步曲库」，并允许这台手机同步。")
            }
        }
        val reply = LanLinkClient.collectionDelta(target, kotlinx.serialization.json.buildJsonObject {
            put("version", kotlinx.serialization.json.JsonPrimitive(2))
            put("op", kotlinx.serialization.json.JsonPrimitive("hello"))
        })
        CollectionPeer(reply["requested"] == kotlinx.serialization.json.JsonPrimitive(true),
            (reply["pending"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.isNotEmpty() == true)
    }

    internal suspend fun previewCollection(restore: Boolean = false) = withCollection { bridge, pc, config ->
        if (restore) bridge.restorePlan(pc.pin) else bridge.preview(pc, config.syncScope)
    }

    internal fun reviewingCollection(open: Boolean) { reviewingCollection = open }

    internal suspend fun collectionChoices(plan: CollectionPlan) = withCollection { bridge, pc, _ ->
        bridge.decisions(pc, plan)
    }

    internal suspend fun restartCollection() = withCollection { bridge, pc, _ -> bridge.restart(pc) }

    internal suspend fun applyCollection(plan: CollectionPlan, choices: Map<String, String>) =
        withCollection { bridge, pc, config ->
            if (pc.pin != plan.pin || (!plan.restore && config.syncScope != plan.scope)) {
                throw LanTransferException("同步范围已变更，请重新预览")
            }
            if (plan.restore) bridge.restore(plan) else bridge.commit(pc, plan, choices)
        }

    private suspend fun autoCollection(): String {
        if (uiState.value.settings.lanServer.pin.isBlank()) {
            syncCollection()
            return ""
        }
        return withCollection { bridge, target, config ->
            if (reviewingCollection || !config.autoCollection) return@withCollection "请在手机上确认变更"
            val plan = bridge.preview(target, config.syncScope, auto = true)
            if (plan.first) return@withCollection "请先在设备互联中确认同步范围"
            if (reviewingCollection || uiState.value.settings.lanServer != config)
                return@withCollection "请在手机上确认变更"
            if (plan.rows.size > plan.needsReview || plan.common.isNotEmpty()) {
                bridge.commit(target, plan, emptyMap(), auto = true)
            }
            when {
                plan.needsReview > 0 -> "有 ${plan.needsReview} 项变更待确认"
                plan.excluded > 0 -> "已跳过 ${plan.excluded} 项无法匹配的记录"
                else -> ""
            }
        }
    }

    private val syncLock = Mutex()
    internal val syncStatus = MutableStateFlow("")

    internal suspend fun autoSync() {
        uiState.map { it.settings.lanServer }.distinctUntilChanged().collectLatest { pc ->
            if (pc.host.isBlank() || (pc.pin.isBlank() && !pc.autoCollection && !pc.autoStats)) return@collectLatest
            syncStatus.value = ""
            while (true) {
                delay(3000)
                suspend fun attempt(action: suspend () -> Unit): Boolean = try {
                    action()
                    true
                } catch (cancel: kotlinx.coroutines.CancellationException) {
                    throw cancel
                } catch (_: Exception) { false }
                if (pc.pin.isNotEmpty()) {
                    val found = io {
                        runCatching { com.nckik.music.data.LanSecure.locate(privateLibrary.target(uiState.value.settings)) }.getOrNull()
                    }
                    if (found == null) {
                        syncStatus.value = "暂时连不上电脑，请检查共享和设备授权"
                        delay(27000)
                        continue
                    }
                    if (found.host != pc.host || found.port != pc.port) {
                        writes.withLock {
                            val state = uiState.value.settings
                            if (state.lanServer == pc && found.pin == pc.pin)
                                saveSettings(state.copy(lanServer = pc.copy(host = found.host, port = found.port)))
                        }
                        return@collectLatest
                    }
                    if (!pc.autoCollection && !pc.autoStats) {
                        syncStatus.value = "已连接"
                        delay(57000)
                        continue
                    }
                }
                var detail = ""
                val collectionOk = !pc.autoCollection || attempt {
                    detail = try { autoCollection() } catch (e: LanTransferException) { e.message.orEmpty() }
                }
                val statsOk = !pc.autoStats || attempt { syncListeningStats() }
                val ok = collectionOk && statsOk
                syncStatus.value = if (ok) detail.ifEmpty { "已自动同步" } else "自动同步未完成，请检查电脑端授权和连接"
                delay(297000)
            }
        }
    }

    internal suspend fun syncCollection() = syncLock.withLock {
        val settings = uiState.value.settings
        val target = io { privateLibrary.target(settings) }
        val incoming = io {
            if (collectionJournal.started()) throw LanTransferException("已有曲库同步记录，请使用新版电脑端加密配对")
            if (target.pin.isNotEmpty() && "collection-v2" in LanLinkClient.fetchInfo(target).capabilities)
                throw LanTransferException("电脑支持预览，请重新打开设备互联查看变更")
            val packet = CollectionSync.packet(store.loadListsForSync(), radio.playedIds(), settings.lyricOffsets)
            LanLinkClient.syncCollection(target, packet)
        }
        writes.withLock {
            val current = uiState.value.settings
            if (io { privateLibrary.target(current) } != target) throw IllegalStateException("配对已变更")
            val lists = io { store.mergeCollection(incoming) }
            mutableState.update { it.copy(userLists = lists) }
            radio.mergePlayed(CollectionSync.played(incoming))
            val additions = CollectionSync.offsets(incoming).filterKeys { it !in current.lyricOffsets }
                .entries.take((200 - current.lyricOffsets.size).coerceAtLeast(0)).associate { it.toPair() }
            if (additions.isNotEmpty()) saveSettings(current.copy(lyricOffsets = current.lyricOffsets + additions))
        }
    }

    internal val statsReview = store.statsReview

    internal fun reviewHistory(token: String, accept: Boolean) = operation("处理听歌记录失败") {
        val result = io { store.reviewHistory(token, accept) }
        if (result == null) notify("记录已更新或过期，请重新同步")
        else mutableState.update { it.copy(listeningStats = result) }
    }

    internal suspend fun syncListeningStats(): Long = syncLock.withLock {
        val settings = uiState.value.settings
        val remote = io {
            val target = privateLibrary.target(settings)
            LanLinkClient.syncStats(target, store.loadListeningStats())
        }
        // 网络等待期间允许清空，收到响应后以本机最新状态为准。
        writes.withLock {
            check(uiState.value.settings.lanServer == settings.lanServer) { "已切换电脑，请重新同步" }
            val merged = io { store.mergeListeningStats(remote) }
            mutableState.update { it.copy(listeningStats = merged) }
            merged.events.sumOf { it.listenedSec.toLong() }
        }
    }

    private fun receiveHandoff(payload: LanHandoffPayload) {
        val tracks = payload.playableQueue()
        queueRequest?.cancel()
        radio.leave()
        playback.setQueue(tracks, payload.currentIndex, payload.playing,
            kotlin.math.round(payload.positionSec * 1000).toLong())
    }

    fun inspectAndFetchLanUrl(rawUrl: String) {
        val state = mutableLanState.value
        if (state.busyMessage != null || state.preview != null || state.result != null) return
        if (runCatching { java.net.URI(rawUrl.trim()).rawPath }.getOrNull() == "/pair") {
            runLanOperation("正在配对…", "配对失败，请检查地址、令牌和电脑端服务") {
                val link = LanLinkClient.parseAndValidatePairUrl(rawUrl)
                val target = if (link.pin.isEmpty()) link else io { LanLinkClient.enroll(link, android.os.Build.MODEL) }
                val info = io { LanLinkClient.fetchInfo(target) }
                configureLibrary(LAN_KEY, target.token) {
                    it.copy(lanServer = LanServerConfig(target.host, target.port, info.deviceName, info.appVersion, pin = target.pin))
                }
                LanTransferUiState()
            }
            return
        }
        val target = try {
            LanTransferClient.parseAndValidateLanUrl(rawUrl)
        } catch (error: IllegalArgumentException) {
            mutableLanState.value = LanTransferUiState(error = error.message ?: "局域网链接格式无效")
            return
        }
        runLanOperation("正在连接电脑…", "无法读取传输，请检查两台设备是否连接同一局域网") {
            val session = io { LanTransferClient.inspectSession(target) }
            when (session.mode) {
                LanMode.Send -> {
                    val tracks = uiState.value.tracks
                    val (pending, summary) = io {
                        val json = LanTransferClient.downloadPayload(target)
                        val type = if (session.kind == LanKind.Backup) FileType.Backup else FileType.Theme
                        val description = try {
                            when (type) {
                                FileType.Backup -> describeLanBackup(json, tracks)
                                FileType.Theme -> {
                                    val theme = Theme.decodeThemeFile(json)
                                    val preset = when (theme.preset) {
                                        "oled" -> "OLED 纯黑"
                                        "warm-paper" -> "暖纸"
                                        "mist" -> "极简灰雾"
                                        "custom" -> "自定义"
                                        else -> "默认"
                                    }
                                    "主题预设 $preset\n音乐律动 ${if (theme.rhythm.enabled) "已开启" else "已关闭"}"
                                }
                            }
                        } catch (_: IllegalArgumentException) {
                            throw LanTransferException("电脑端发送的${session.kind.label}格式无效")
                        }
                        PendingImport(type, json) to description
                    }
                    pendingLanImport = pending
                    LanTransferUiState(preview = LanPreview.Download(session.kind, summary))
                }
                LanMode.Receive -> {
                    pendingLanUpload = PendingUpload(target, session)
                    LanTransferUiState(preview = LanPreview.Upload(session.kind))
                }
            }
        }
    }

    fun confirmLanImport() {
        val pending = pendingLanImport ?: return
        runLanOperation("正在导入…", "导入失败，请重试", committing = true) {
            val message = writes.withLock { applyImport(pending) }
            pendingLanImport = null
            LanTransferUiState(result = message)
        }
    }

    fun confirmLanUpload() {
        val pending = pendingLanUpload ?: return
        runLanOperation("正在发送…", "发送失败，请检查电脑端会话", committing = true) {
            val body = when (pending.session.kind) {
                LanKind.Backup -> exportBackupJson()
                LanKind.Theme -> exportThemeJson()
            }
            if (pending.session.expiresAt <= System.currentTimeMillis()) {
                throw LanTransferException("电脑端会话已过期，请重新生成二维码")
            }
            if (!io { LanTransferClient.uploadPayload(pending.target, body) }) {
                throw LanTransferException("电脑端未确认收到数据")
            }
            pendingLanUpload = null
            LanTransferUiState(result = "${pending.session.kind.label}已发送，请在电脑端确认导入")
        }
    }

    fun clearLanState() {
        if (mutableLanState.value.committing) return
        lanJob?.cancel()
        lanJob = null
        pendingLanImport = null
        pendingLanUpload = null
        mutableLanState.value = LanTransferUiState()
    }

    private fun runLanOperation(
        busyMessage: String,
        fallbackError: String,
        committing: Boolean = false,
        action: suspend () -> LanTransferUiState,
    ) {
        val previous = mutableLanState.value
        if (previous.busyMessage != null) return
        mutableLanState.value = previous.copy(busyMessage = busyMessage, committing = committing, error = null)
        lanJob = viewModelScope.launch {
            mutableLanState.value = try {
                action()
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                val message = when (error) {
                    is LanTransferException -> error.message ?: fallbackError
                    is SocketTimeoutException -> "连接电脑超时，请检查网络后重试"
                    else -> fallbackError
                }
                previous.copy(error = message)
            }
        }
    }

    private fun describeLanBackup(json: String, tracks: List<LocalTrack>): String {
        val backup = decodeAndroidBackup(json)
        val summary = PlaylistCodec.backupSummary(backup)
        val lists = backup.getValue("userLists") as JsonObject
        val bound = if (tracks.isEmpty()) 0 else {
            val rebound = store.bindLocalTracks(lists, tracks)
            (portableTrackIds(lists) - portableTrackIds(rebound)).size
        }
        val statsLine = summary.text("statsEvents").takeIf { it.isNotBlank() && it != "0" }
            ?.let { "\n听歌记录 $it 条，含清空前的记录，重复记录只计一次" }.orEmpty()
        return "红心 ${summary.text("favorites")} 首\n播放历史 ${summary.text("history")} 条\n" +
            "自建歌单 ${summary.text("playlists")} 个\n设置 ${summary.text("settingsKeys")} 项$statsLine\n" +
            "本地曲目重绑命中 $bound 首"
    }

    private fun portableTrackIds(lists: JsonObject): Set<String> =
        (lists.rows("favorites") + lists.rows("history") + lists.rows("playlists").flatMap { it.rows("tracks") })
            .map { it.text("id") }.filter { portableTrackId.matches(it) }.toSet()

    private val portableTrackId = Regex("local:[a-f0-9]{64}")

    fun setUiVisible(visible: Boolean) {
        uiVisible = visible
        playback.setUiVisible(visible)
        checkUsbPermission()
    }

    fun notify(message: String) = mutableState.update { it.copy(toast = message) }

    fun consumeToast() = mutableState.update { it.copy(toast = null) }

    private fun operation(errorMessage: String, action: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                writes.withLock { action() }
            } catch (error: Exception) {
                reportFailure(errorMessage, error)
            }
        }
    }

    private fun reportFailure(message: String, error: Exception) {
        if (error is CancellationException) throw error
        notify(message)
    }

    private suspend fun <T> io(action: () -> T): T = withContext(Dispatchers.IO) { action() }

    override fun onCleared() {
        application.unregisterReceiver(usbReceiver)
        scans.close()
        playback.close()
        super.onCleared()
    }
}
