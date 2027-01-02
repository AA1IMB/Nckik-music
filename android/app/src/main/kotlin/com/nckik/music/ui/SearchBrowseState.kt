package com.nckik.music.ui

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import com.nckik.music.core.SearchCatalog
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.trackSourceId
import com.nckik.music.data.toPlayableTrack
import com.nckik.music.sources.*
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import kotlinx.coroutines.*

internal enum class SearchKind(val label: String) { SONGS("单曲"), ALBUMS("专辑"), ARTISTS("歌手") }

internal data class SearchEntry(
    val kind: SearchKind, val seed: LocalTrack, val candidates: List<LocalTrack>,
    val stableId: String = "", val info: String = "", val avatar: String? = null,
) {
    val name get() = if (kind == SearchKind.ALBUMS) seed.album else seed.artist
}

internal fun directoryRows(source: String, kind: SearchKind, tracks: List<LocalTrack>, query: String = ""): List<SearchEntry> {
    val albums = kind == SearchKind.ALBUMS
    val terms = query.trim().split(Regex("\\s+"))
    // 先分开文件和电脑副本，再按共享规则分组，下标只映射回本组。
    return tracks.filter { (it.id.trackSourceId().takeUnless { id -> id == "local" } ?: it.sourceId) == source }
        .groupBy { it.isPcCopy to it.offlineOwner }.values.flatMap { pool ->
            val inputs = pool.map { t ->
                SearchCatalog.Track(source, t.album, t.artist, t.albumArtist, t.albumId.orEmpty(),
                    title = t.title, year = t.year, discNumber = t.discNumber.toString(),
                    trackNumber = t.trackNumber.ifBlank { t.cueTrackIndex?.toString().orEmpty() },
                    performers = t.performers.map { SearchCatalog.Person(it.name, it.id?.toString().orEmpty(), it.mid) })
            }
            SearchCatalog.catalog(if (source == "qq") "qqapp" else source, if (albums) "albums" else "artists",
                inputs, derived = source != "local").mapNotNull { entry ->
                val first = pool[entry.indices.first()]
                val info = listOf(entry.artist, entry.year, entry.version, entry.alias,
                    if (first.isPcCopy) "电脑副本" else "", "${entry.indices.size} 首")
                    .filter { it.isNotBlank() }.joinToString(" · ")
                if (!terms.all { "${entry.name} ${entry.artist} ${entry.year} ${entry.version} ${entry.alias}".contains(it, true) }) return@mapNotNull null
                val seed = if (albums) first else first.copy(artist = entry.name)
                SearchEntry(kind, seed, entry.indices.map(pool::get), entry.stableId, info)
            }
        }
}

internal data class SearchBatch(
    val songs: List<LocalTrack> = emptyList(), val entries: List<SearchEntry> = emptyList(),
    val more: Boolean = false, val consumed: Int = songs.size,
)
internal data class SearchPage(
    val songs: List<LocalTrack> = emptyList(), val entries: List<SearchEntry> = emptyList(),
    val offset: Int = 0, val page: Int = 1, val more: Boolean = false,
    val busy: Boolean = false, val failure: SourceErrorCode? = null,
) {
    val size get() = songs.size + entries.size
}
internal data class SearchKey(val source: MusicSourceId, val kind: SearchKind) {
    val derived get() = kind != SearchKind.SONGS && source != MusicSourceId.LOCAL && source != MusicSourceId.NETEASE
    val supported get() = source != MusicSourceId.BILIBILI || kind != SearchKind.ALBUMS
}

internal suspend fun SourceRegistry.onlinePage(key: SearchKey, term: String, cursor: SearchPage): SourceResult<SearchBatch> {
    val limit = if (key.source == MusicSourceId.BILIBILI) 20 else 30
    if (key.kind == SearchKind.SONGS) {
        val result = search(key.source, term, limit, offset = cursor.offset, page = cursor.page)
        val songs = result.data.orEmpty().filter { it.sourceId == key.source.id }
            .map { it.toPlayableTrack().copy(sourceLocked = true) }
        return SourceResult(result.ok, SearchBatch(songs, more = songs.size >= limit), result.code)
    }
    require(key.source == MusicSourceId.NETEASE)
    val album = key.kind == SearchKind.ALBUMS
    val result = if (album) searchAlbums(term, limit, cursor.offset) else searchArtists(term, limit, cursor.offset)
    val data = result.data ?: return SourceResult(false, code = result.code)
    val entries = data.hits.map { hit ->
        val seed = LocalTrack("", "", "", if (album) hit.artist else hit.name, if (album) hit.name else "", 0.0,
            sourceId = key.source.id, coverUrl = hit.cover, albumId = hit.id.takeIf { album },
            year = hit.year, sourceLocked = true, playable = false)
        val info = listOfNotNull(hit.artist, hit.year, hit.version, hit.alias, hit.albums?.let { "$it 张专辑" },
            hit.songs?.let { "$it 首" }).filter { it.isNotBlank() }.joinToString(" · ")
        SearchEntry(key.kind, seed, emptyList(), hit.id, info, hit.cover)
    }
    return SourceResult(true, SearchBatch(entries = entries, more = data.hasMore, consumed = data.consumed))
}

internal class SearchBrowseState(
    private val scope: CoroutineScope,
    private val local: () -> List<LocalTrack>,
    private val timeoutMs: Long = 15000,
    private val fetch: suspend (SearchKey, String, SearchPage) -> SourceResult<SearchBatch>,
) {
    var draft by mutableStateOf("")
        private set
    var submitted by mutableStateOf("")
        private set
    var multi by mutableStateOf(false)
        private set
    var kind by mutableStateOf(SearchKind.SONGS)
        private set
    var sources by mutableStateOf(emptyList<MusicSourceId>())
        private set
    private val pages = mutableStateMapOf<SearchKey, SearchPage>()
    val limits = mutableStateMapOf<SearchKey, Int>()
    private val scroll = mutableMapOf<Pair<MusicSourceId?, SearchKind>, LazyListState>()
    private var generation = 0L
    private val jobs = mutableMapOf<SearchKey, Job>()
    private var accounts: Map<String, Triple<String, Boolean, Long>>? = null
    var stack by mutableStateOf(emptyList<SearchEntry>())
        private set
    var choices by mutableStateOf(emptyList<SearchEntry>())
    var selected by mutableStateOf<String?>(null)
        private set

    fun list(source: MusicSourceId?) = scroll.getOrPut(source to kind) { LazyListState() }
    fun page(key: SearchKey) = pages[key]

    fun accountsChanged(profiles: Map<String, AccountProfile>): Boolean {
        val next = profiles.mapValues { (_, p) -> Triple(p.uid, p.loggedIn, p.updatedAtMs) }
        val changed = accounts != null && accounts != next
        accounts = next
        if (changed) clear()
        return changed
    }

    private fun clear() {
        generation++
        pages.clear()
        jobs.values.forEach { it.cancel() }
        jobs.clear()
        scroll.clear()
        limits.clear()
        selected = null
        stack = emptyList()
        choices = emptyList()
        sources = emptyList()
        submitted = ""
        kind = SearchKind.SONGS
    }

    fun edit(value: String, active: MusicSourceId) {
        if (draft == value) return
        clear()
        draft = value.take(240)
        if (draft.isBlank()) multi = false
        else if (!multi && active == MusicSourceId.LOCAL) start(listOf(active))
    }

    fun submit(chosen: List<MusicSourceId>, aggregate: Boolean) {
        clear()
        submitted = draft.trim()
        multi = aggregate && submitted.isNotEmpty()
        if (submitted.isNotEmpty()) start(chosen)
    }

    private fun start(chosen: List<MusicSourceId>) {
        sources = chosen.distinct()
        select(SearchKind.SONGS)
    }

    fun select(category: SearchKind) {
        if (sources.none { SearchKey(it, category).supported }) return
        kind = category
        selected = null
        sources.forEach { load(SearchKey(it, category)) }
    }

    fun load(key: SearchKey, advance: Boolean = false) {
        if (key.source !in sources || !key.supported) return
        val old = pages[key]
        if (old != null && (!advance || old.busy || (!old.more && old.failure == null))) return
        val songs = pages[key.copy(kind = SearchKind.SONGS)]
        if (key.derived && (songs == null || songs.busy || songs.failure != null && songs.songs.isEmpty())) return
        val request = (old ?: SearchPage()).copy(busy = true, failure = null)
        pages[key] = request
        val term = draft.trim()
        jobs[key] = scope.launch {
            val result = try {
                withTimeoutOrNull(timeoutMs) {
                    when {
                        key.source == MusicSourceId.LOCAL -> withContext(Dispatchers.Default) {
                            val tracks = local().filterNot { it.isOnline }
                            SourceResult(true, if (key.kind == SearchKind.SONGS) SearchBatch(localSearch(tracks, term))
                            else SearchBatch(entries = directoryRows("local", key.kind, tracks, term)))
                        }
                        key.derived -> withContext(Dispatchers.Default) {
                            SourceResult(true, SearchBatch(entries = directoryRows(key.source.id, key.kind, songs!!.songs)))
                        }
                        else -> fetch(key, term, request)
                    }
                } ?: SourceResult(false, code = SourceErrorCode.NETWORK)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                SourceResult(false, code = SourceErrorCode.NETWORK)
            }
            // 即使底层请求忽略取消，只有当前游标持有的请求才能写回。
            if (pages[key] !== request) return@launch
            val batch = result.data
            pages[key] = if (!result.ok || batch == null) request.copy(busy = false, failure = result.code)
            else request.copy(songs = request.songs + batch.songs, entries = request.entries + batch.entries,
                offset = request.offset + batch.consumed, page = request.page + 1, more = batch.more, busy = false)
            if (key.kind == SearchKind.SONGS && key.source !in listOf(MusicSourceId.LOCAL, MusicSourceId.NETEASE)) {
                for (category in listOf(SearchKind.ALBUMS, SearchKind.ARTISTS)) {
                    val target = key.copy(kind = category)
                    pages.remove(target)
                    if (kind == category) load(target)
                }
            }
        }
    }

    fun openSong(track: LocalTrack, songs: List<LocalTrack>, category: SearchKind, row: String) {
        val pool = if (track.isOnline) songs else local()
        val request = generation
        val origin = kind
        scope.launch {
            val matches = withContext(Dispatchers.Default) {
                directoryRows(track.sourceId, category, pool).filter { group ->
                    group.candidates.any { it.id == track.id }
                }
            }
            if (request != generation || kind != origin || stack.isNotEmpty()) return@launch
            if (matches.size > 1) {
                selected = row
                choices = matches
            } else matches.singleOrNull()?.let { open(it, row) }
        }
    }

    fun open(entry: SearchEntry, row: String? = null) {
        if (stack.isNotEmpty() && (stack.last().kind != SearchKind.ARTISTS || entry.kind != SearchKind.ALBUMS)) return
        choices = emptyList()
        if (row != null) selected = row
        val songs = pages[SearchKey(MusicSourceId.NETEASE, SearchKind.SONGS)]?.songs.orEmpty()
        val detail = if (entry.seed.sourceId == "netease" && entry.candidates.isEmpty())
            entry.copy(candidates = songs.filter { song ->
                if (entry.kind == SearchKind.ALBUMS) song.albumId == entry.stableId
                else song.performers.any { it.id?.toString() == entry.stableId }
            }) else entry
        stack = stack + detail
    }

    fun back() {
        if (stack.isNotEmpty()) stack = stack.dropLast(1)
    }

    fun position(groups: List<SearchKey>, limit: Int): Int? {
        val target = selected ?: return null
        var index = 0
        for (key in groups) {
            val count = minOf(page(key)?.size ?: 0, limits[key] ?: limit)
            if (target.startsWith("${key.source}:")) {
                val row = target.substringAfter(':').toIntOrNull() ?: return null
                return (index + 1 + row).takeIf { row in 0 until count }
            }
            index += count + 2
        }
        return null
    }
}
