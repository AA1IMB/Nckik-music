package com.nckik.music.ui.sheets

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nckik.music.core.FavoriteAlbums
import com.nckik.music.core.LibraryTrack
import com.nckik.music.data.*
import com.nckik.music.sources.NavidromeProvider
import com.nckik.music.sources.WebDavProvider
import com.nckik.music.sources.SourceErrorCode
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.CancellationException
import com.nckik.music.sources.AlbumDetails
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.MainUiState
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.*
import com.nckik.music.ui.theme.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal fun LocalTrack.albumPlayable() = playable && !isTrial && (isOnline || uri.isNotBlank())
internal fun LocalTrack.albumNumber() = trackNumber.substringBefore('/').trim().toIntOrNull()?.takeIf { it > 0 }
    ?: cueTrackIndex?.takeIf { it > 0 }

internal fun LocalTrack.albumSubtitle(): String {
    val seconds = durationSec.toInt()
    val time = if (seconds > 0) "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}" else ""
    return listOf(time, artist).filter { it.isNotBlank() }.joinToString(" · ")
}

private fun List<LocalTrack>.inAlbumOrder() = FavoriteAlbums
    .buildAlbumPlaybackPlan(map { it.favoriteAlbumEntry() }).ordered.map { it["track"] as LocalTrack }

// 搜索、曲库和队列会重复引用同一条记录。专辑接口的每个位置则独立保留。
internal fun albumCandidates(seed: LocalTrack, candidates: List<LocalTrack>): List<LocalTrack> {
    fun LocalTrack.albumSource() = id.trackSourceId().takeUnless { it == "local" } ?: sourceId
    val source = seed.albumSource()
    val artist = seed.albumArtist.ifBlank { seed.artist }.trim()
    val pool = if (seed.isOnline) sequenceOf(seed) + candidates.asSequence()
        else if (candidates.any { it.id == seed.id }) candidates.asSequence() else sequenceOf(seed) + candidates.asSequence()
    return pool.filter { t ->
        t.isPcCopy == seed.isPcCopy && t.albumSource() == source && when {
            t.id == seed.id -> true
            !seed.albumId.isNullOrBlank() || !t.albumId.isNullOrBlank() -> !seed.albumId.isNullOrBlank() && seed.albumId == t.albumId
            else -> artist.isNotBlank() && t.album.trim().equals(seed.album.trim(), true) &&
                t.albumArtist.ifBlank { t.artist }.trim().equals(artist, true) && t.year.trim() == seed.year.trim()
        }
    }.distinctBy { it.id }.toList().inAlbumOrder()
}

internal fun albumSongs(seed: LocalTrack, candidates: List<LocalTrack>) =
    albumCandidates(seed, candidates).filter { it.albumPlayable() }

internal data class AlbumPage(
    val rows: List<LocalTrack>, val total: Int? = null, val artist: String = "", val date: String = "",
    val failed: Boolean = false, val notice: String = "", val candidates: List<LibraryTrack> = emptyList(),
) {
    val playable = rows.filter { it.albumPlayable() }
    val partial = total == null || total > rows.size || playable.size < rows.size
    val summary = buildList {
        add(if (total == null) "已找到 ${rows.size} 首" else "已载入 ${rows.size} / $total 首")
        if (playable.size < rows.size) add("${rows.size - playable.size} 首不可播放")
        val seconds = playable.sumOf { it.durationSec }.toInt()
        if (seconds > 0) add("${seconds / 60}分${seconds % 60}秒")
    }.joinToString(" · ")
}

internal fun AlbumDetails.toPage(): AlbumPage {
    val date = if (published > 0) java.time.Instant.ofEpochMilli(published)
        .atZone(java.time.ZoneOffset.ofHours(8)).toLocalDate().toString() else ""
    val rows = entries.map { entry ->
        entry.song.toPlayableTrack().copy(discNumber = entry.disc,
            trackNumber = entry.number.takeIf { it > 0 }?.toString().orEmpty(), albumArtist = artist, year = date.take(4))
    }.inAlbumOrder()
    return AlbumPage(rows, total, artist, date)
}

@Composable
internal fun AlbumUndoBar(vm: MainViewModel) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("已取消收藏专辑", Modifier.weight(1f), color = LocalNckikTheme.current.fg)
        GlassTextButton(vm::undoUnfavoriteAlbum) { Text("撤销") }
    }
}

private const val unavailable = "目录权限失效或本地文件不可用"
private const val offline = "来源暂时离线或无法更新，已保留本机记录"
private const val missing = "未找到原版专辑"

private suspend fun savedOnlinePage(record: LibraryTrack, seed: LocalTrack, state: MainUiState,
                                    vm: MainViewModel, fallback: AlbumPage): AlbumPage? {
    val source = seed.sourceId
    val provider = MusicSourceId.entries.find { it.id == source }
    val scope = record.albumText("accountScope")
    val id = seed.albumId.orEmpty()
    var originalMissing = false
    val hits = when {
        source == "navidrome" -> {
            val config = state.settings.navidrome
            val secret = vm.privateLibrary.secret(source, state.settings)
            if (id.isNotEmpty()) {
                val response = NavidromeProvider.albumTracks(config, secret, id)
                if (response.data == null && response.code != SourceErrorCode.NOT_FOUND) return null
                val rows = response.data.orEmpty().filter { it.albumId == id }.map { it.toPlayableTrack() }
                if (rows.isNotEmpty()) return AlbumPage(rows.inAlbumOrder())
                originalMissing = true
            }
            NavidromeProvider.search(config, secret, seed.album, 60).data?.map { it.toPlayableTrack() }
        }
        source == "webdav" -> {
            val config = state.settings.webdav
            val status = WebDavProvider.testConnection(config, vm.privateLibrary.secret(source, state.settings))
            if (!status.ok) return null
            vm.privateLibrary.index().map { it.playable() }
        }
        provider != null -> {
            if (provider == MusicSourceId.NETEASE && id.isNotBlank()) {
                val response = vm.sourceRegistry.neteaseAlbum(seed.toOnlineTrack())
                val page = response.data?.toPage()
                if (page == null && response.code != SourceErrorCode.NOT_FOUND) return null
                if (page != null && (seed.year.isBlank() || page.date.isBlank() || seed.year == page.date.take(4))) return page
                originalMissing = true
                if (page != null) {
                    val candidates = FavoriteAlbums.findRebindCandidates(record, page.rows.map { it.favoriteAlbumEntry(scope) })
                    if (candidates.isNotEmpty()) return fallback.copy(notice = missing, candidates = candidates)
                }
            }
            vm.sourceRegistry.search(provider, seed.album, 60).data?.map { it.toPlayableTrack() }
        }
        else -> null
    } ?: return null
    val entries = hits.map { it.favoriteAlbumEntry(scope) }
    val exact = entries.filter { FavoriteAlbums.albumKey(it) == record["key"] }
    if (!originalMissing && exact.isNotEmpty()) return AlbumPage(exact.map { it["track"] as LocalTrack }.inAlbumOrder())
    return fallback.copy(notice = missing, candidates = FavoriteAlbums.findRebindCandidates(record, entries))
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AlbumSheet(track: LocalTrack, state: MainUiState, vm: MainViewModel,
    libraryRows: List<LocalTrack>? = null, searchRows: List<LocalTrack> = emptyList(), directory: Boolean = false,
    favoriteRecord: LibraryTrack? = null, onLogin: ((MusicSourceId) -> Unit)? = null, close: () -> Unit) {
    var rebound by remember(favoriteRecord) { mutableStateOf<LibraryTrack?>(null) }
    val saved = rebound ?: favoriteRecord
    val seed = rebound?.albumSeed() ?: track
    val context = LocalContext.current
    GlassRegion("library") {
        val source = seed.toOnlineTrack().sourceId
        val canonical = if (source == "qq") "qqapp" else source
        val scope = remember(state.accounts, state.settings.navidrome, state.settings.webdav, canonical) {
            vm.activeFavoriteAlbumScopes()[canonical]
        }
        val provider = MusicSourceId.entries.find { it.id == source && source != "local" && !seed.isPcCopy }
        val account = state.accounts.profiles[source]
        var page by remember(seed, account, saved) { mutableStateOf<AlbumPage?>(null) }
        var retry by remember(seed, account) { mutableIntStateOf(0) }
        var loading by remember(seed, account, saved) { mutableStateOf(true) }
        LaunchedEffect(seed, account, saved, retry, state.tracks, scope) {
            loading = true
            page = withContext(Dispatchers.IO) {
                if (saved != null) {
                    val fallback = AlbumPage(saved.albumRefs().map { saved.albumSeed(it) }.inAlbumOrder())
                    if (source == "local") {
                        val result = resolveSavedLocalAlbum(context, saved, state.tracks.map { it.favoriteAlbumEntry() })
                        val notice = when {
                            result.candidates.isNotEmpty() -> missing
                            result.playableCount == 0 -> unavailable
                            else -> "已找到 ${result.foundCount} 首 · 本机可播 ${result.playableCount} 首"
                        }
                        return@withContext AlbumPage(result.tracks.map { it["track"] as LocalTrack },
                            notice = notice, candidates = result.candidates)
                    }
                    if (saved["loggedOut"] == true) return@withContext fallback.copy(notice = "账号已退出，请登录后更新或播放")
                    val fresh = try {
                        withTimeoutOrNull(12000) { savedOnlinePage(saved, seed, state, vm, fallback) }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) { null }
                    return@withContext fresh ?: fallback.copy(failed = true, notice = offline)
                }
                val pool = if (directory) emptyList() else if (source == "local") state.tracks
                    else searchRows + state.tracks + state.playback.queue
                val rows = if (seed.isPcCopy && !seed.albumId.isNullOrBlank()) {
                    state.tracks.filter { it.isPcCopy && it.albumId == seed.albumId }.inAlbumOrder()
                } else libraryRows?.inAlbumOrder() ?: albumCandidates(seed, pool)
                val fallback = AlbumPage(if (source == "local") rows.map { it.checkedAlbumTrack(context) } else rows)
                val official = provider == MusicSourceId.NETEASE && (seed.albumId?.toLongOrNull() ?: 0) > 0
                val fresh = if (directory && !official) fallback else when (provider) {
                    null -> fallback
                    MusicSourceId.NETEASE -> withTimeoutOrNull(12000) {
                        vm.sourceRegistry.neteaseAlbum(seed.toOnlineTrack()).data?.toPage()
                    }
                    else -> withTimeoutOrNull(10000) {
                        vm.sourceRegistry.search(provider, seed.album, 60).data?.let { hits ->
                            AlbumPage(albumCandidates(seed, hits.map { it.toPlayableTrack() } + pool))
                        }
                    }
                }
                val previous = page ?: fallback
                if (fresh == null || (previous.total != null && (fresh.total == null || fresh.rows.size < previous.rows.size)))
                    previous.copy(failed = true) else fresh
            }
            loading = false
        }
        GlassModalSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true)) {
            Column(Modifier.fillMaxWidth().fillMaxHeight(.82f).padding(horizontal = NckikSpacing.page)) {
                val result = remember(page, seed.sourceLocked) {
                    page?.let { current ->
                        if (seed.sourceLocked) current.copy(rows = current.rows.map { it.copy(sourceLocked = true) }) else current
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    TrackCover(seed)
                    Column(Modifier.weight(1f)) {
                        Text(saved?.albumTitle() ?: seed.album, style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        val artist = result?.artist.orEmpty().ifBlank {
                            seed.albumArtist.ifBlank {
                                if (result?.rows?.any { it.artist != seed.artist } == true) "群星" else seed.artist
                            }
                        }
                        Text(listOf(artist, result?.date.orEmpty().ifBlank { seed.year }).filter { it.isNotBlank() }.joinToString(" · "),
                            color = LocalNckikTheme.current.ctl, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    val record = remember(saved, seed, scope, result) {
                        saved ?: FavoriteAlbums.sanitizeRecord(seed.favoriteAlbumEntry(scope) + mapOf(
                            "albumId" to (seed.albumId ?: result?.rows?.firstOrNull()?.albumId),
                            "albumArtist" to result?.artist.orEmpty().ifBlank { seed.albumArtist },
                            "year" to seed.year.ifBlank { result?.date.orEmpty().take(4) },
                            "trackRefs" to result?.rows.orEmpty().map { it.favoriteAlbumEntry() }))
                    }
                    if (record != null && (canonical !in listOf("navidrome", "webdav") || scope != null || saved != null)) {
                        val favorite = state.favoriteAlbums.items.any { it["key"] == record["key"] }
                        var menu by remember { mutableStateOf(false) }
                        Box {
                            IconButton(onClick = { menu = true }, enabled = !loading || saved != null) {
                                Icon(NckikIcons.MoreVert, "专辑操作")
                            }
                            var checking by remember { mutableStateOf(false) }
                            if (checking) OfflineAlbumDiffSheet(vm, seed.albumId.orEmpty()) { checking = false }
                            GlassDropdownMenu(menu, { menu = false }) {
                                if (seed.isPcCopy && !seed.albumId.isNullOrBlank()) GlassDropdownMenuItem("检查变化") {
                                    menu = false
                                    checking = true
                                }
                                GlassDropdownMenuItem(if (favorite) "取消收藏专辑" else "收藏专辑") {
                                    menu = false
                                    vm.toggleFavoriteAlbum(record, favorite)
                                }
                            }
                        }
                    }
                    IconButton(onClick = close) { Icon(NckikIcons.Close, "关闭") }
                }
                if (state.favoriteAlbumUndo != null) AlbumUndoBar(vm)
                if (result == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                else DetailSongs(result.rows, state, vm, close, album = true) {
                    Column(Modifier.fillMaxWidth()) {
                        Text(result.notice.ifBlank { result.summary }, Modifier.padding(vertical = 6.dp), style = MaterialTheme.typography.bodyMedium)
                        if (saved != null) {
                            if (saved["loggedOut"] == true) {
                                when (provider) {
                                    MusicSourceId.KUGOU -> Text("当前暂不支持酷狗音乐登录")
                                    null -> Text("请在私有曲库重新连接服务器")
                                    else -> if (onLogin != null) GlassTextButton({ close(); onLogin(provider) }) { Text("去登录") }
                                }
                            }
                            for (candidate in result.candidates) {
                                Text(listOf(candidate.albumTitle(), candidate.albumText("albumArtist"),
                                    candidate.albumText("year"), "${candidate["trackCount"]} 首")
                                    .filter(String::isNotBlank).joinToString(" · "))
                                GlassTextButton({
                                    vm.rebindFavoriteAlbum(saved.albumText("key"), candidate) { rebound = it }
                                }) { Text("确认关联此版本") }
                            }
                        }
                        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
                        else if (saved != null && result.notice in listOf(offline, unavailable, missing)) {
                            GlassTextButton({ retry++ }) { Text("重试") }
                        } else if (result.failed || (result.total ?: 0) > result.rows.size) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(if (result.failed) "未能更新专辑，已保留现有曲目" else "部分曲目尚未载入",
                                    Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                                GlassTextButton({ retry++ }) { Text("重试") }
                            }
                        }
                        val list = result.playable
                        val skipped = result.rows.size - list.size
                        if (skipped > 0) Text("可播放 ${list.size} 首（跳过 $skipped 首不可播）",
                            color = LocalNckikTheme.current.ctl, style = MaterialTheme.typography.bodySmall)
                        if (list.isNotEmpty()) {
                            if (result.partial && skipped == 0) Text("可播放 ${list.size} 首",
                                color = LocalNckikTheme.current.ctl, style = MaterialTheme.typography.bodySmall)
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                GlassTextButton({ vm.playAll(list); close() }, enabled = !loading) {
                                    Text(if (result.partial) "播放 ${list.size} 首" else "播放全部")
                                }
                                GlassTextButton({ vm.playAll(list.shuffled()); close() }, enabled = !loading) { Text("随机") }
                                GlassTextButton({ vm.enqueueAll(list, album = true) }, enabled = !loading) { Text("加入队列") }
                            }
                        }
                    }
                }
            }
        }
    }
}
