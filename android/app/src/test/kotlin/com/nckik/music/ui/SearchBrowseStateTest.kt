package com.nckik.music.ui

import com.nckik.music.data.LocalTrack
import com.nckik.music.sources.*
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class SearchBrowseStateTest {
    private val first = MusicSourceId.NETEASE
    private val second = MusicSourceId.BILIBILI
    private val sources = listOf(first, second)
    private val rows = List(18) { LocalTrack("same", "file", "同曲", "歌手", "版本$it", 120.0) }
    private val songs = sources.map { SearchKey(it, SearchKind.SONGS) }

    private suspend fun CoroutineScope.settle() { coroutineContext.job.children.toList().joinAll() }

    @Test fun onlyExplicitRetryOrNewSessionFetchesAgain() = runBlocking {
        val requests = mutableListOf<SearchKey>()
        val state = SearchBrowseState(this, { emptyList() }) { key, _, _ ->
            requests.add(key)
            if (key.source == second && requests.size == 2) error("网络异常")
            SourceResult(true, SearchBatch(rows))
        }
        state.edit("词", first)
        state.submit(sources, true)
        settle()
        state.select(SearchKind.SONGS)
        assertEquals(songs, requests)
        assertEquals(SourceErrorCode.NETWORK, state.page(songs.last())?.failure)
        state.load(songs.last(), true)
        settle()
        assertEquals(songs + songs.last(), requests)
        state.submit(listOf(first), false)
        settle()
        assertEquals(4, requests.size)
    }

    @Test fun duplicatePositionSurvivesLateFirstGroup() = runBlocking {
        val late = CompletableDeferred<Unit>()
        val state = SearchBrowseState(this, { emptyList() }) { key, _, _ ->
            if (key.source == first) late.await()
            SourceResult(true, SearchBatch(rows))
        }
        state.edit("词", first)
        state.submit(sources, true)
        yield()
        state.open(SearchEntry(SearchKind.ALBUMS, rows[9], rows), "$second:9")
        assertNull(state.position(songs, 5))
        state.limits[songs.last()] = 15
        assertEquals(3 + 9, state.position(songs, 5))
        late.complete(Unit)
        settle()
        assertEquals(17, state.position(songs, 5))
        state.limits[songs.first()] = 25
        assertEquals(30, state.position(songs, 5))
        assertEquals("版本9", state.page(songs.last())?.songs?.get(9)?.album)
        assertNull(state.position(songs.take(1), 5))
        state.edit("新词", second)
        assertNull(state.position(songs, 5))
    }

    @Test fun localDirectoryPreservesVersionDiscsCopiesAndUnknowns() {
        val seed = rows.first().copy(album = "同名", artist = "甲", year = "2025")
        val tracks = listOf(seed.copy(discNumber = 2), seed.copy(trackNumber = "2"), seed.copy(trackNumber = "1"),
            seed.copy(artist = "乙"), seed.copy(title = "同曲（现场）"), seed.copy(title = "同曲（原版）"),
            seed.copy(artist = ""), seed.copy(artist = ""), seed.copy(id = "pcfile:1"),
            seed.copy(id = "nd:1"), seed.copy(id = "wd:1"))
        val albums = directoryRows("local", SearchKind.ALBUMS, tracks, "同名")
        assertEquals(7, albums.size)
        assertEquals(listOf(tracks[2], tracks[1], tracks[0]), albums.first().candidates)
        assertTrue(albums.last().seed.isPcCopy)
        assertEquals(1, directoryRows("navidrome", SearchKind.ALBUMS, tracks).single().candidates.size)
        assertEquals(1, directoryRows("webdav", SearchKind.ALBUMS, tracks).single().candidates.size)
    }

    @Test fun selectedOnlyLoginAndIndependentTimeoutRetry() = runBlocking {
        val calls = mutableListOf<Pair<SearchKey, Int>>()
        val qq = MusicSourceId.QQ
        val state = SearchBrowseState(this, { emptyList() }, timeoutMs = 100) { key, _, cursor ->
            calls.add(key to cursor.offset)
            when {
                key.source == qq -> SourceResult(false, code = SourceErrorCode.UNAUTHENTICATED)
                cursor.offset > 0 && calls.size == 3 -> awaitCancellation()
                else -> SourceResult(true, SearchBatch(rows, more = true))
            }
        }
        state.edit("词", first)
        state.submit(listOf(first, qq), true)
        settle()
        assertEquals(SourceErrorCode.UNAUTHENTICATED, state.page(SearchKey(qq, SearchKind.SONGS))?.failure)
        state.load(songs.first(), true)
        settle()
        assertEquals(SourceErrorCode.NETWORK, state.page(songs.first())?.failure)
        assertEquals(18, state.page(songs.first())?.size)
        state.load(songs.first(), true)
        settle()
        assertEquals(36, state.page(songs.first())?.size)
        assertEquals(listOf(0, 0, 18, 18), calls.map { it.second })
        repeat(2) { state.select(SearchKind.ALBUMS); settle(); state.select(SearchKind.ARTISTS); settle() }
        assertEquals(listOf(first, qq, first, first, first, first), calls.map { it.first.source })
    }

    @Test fun changedTermAndAccountInvalidateLateResultsAndDetails() = runBlocking {
        val late = CompletableDeferred<Unit>()
        val state = SearchBrowseState(this, { emptyList() }) { _, term, _ ->
            if (term != "新") withContext(NonCancellable) { late.await() }
            SourceResult(true, SearchBatch(listOf(rows[0].copy(title = term))))
        }
        val profile = AccountProfile("netease", true, "1")
        state.accountsChanged(mapOf("netease" to profile))
        for (term in listOf("旧", "新")) {
            state.edit(term, first)
            state.submit(listOf(first), false)
            yield()
        }
        assertEquals("新", state.page(songs.first())?.songs?.single()?.title)
        state.edit("更换", first)
        state.submit(listOf(first), false)
        yield()
        state.open(SearchEntry(SearchKind.ARTISTS, rows.first(), rows))
        for (new in listOf(profile.copy(uid = "2"), profile.copy(uid = "2", loggedIn = false),
            profile.copy(uid = "2", loggedIn = false, updatedAtMs = 1))) {
            assertTrue(state.accountsChanged(mapOf("netease" to new)))
        }
        late.complete(Unit)
        settle()
        assertNull(state.page(songs.first()))
        assertTrue(state.stack.isEmpty())
    }

    @Test fun artistAlbumBackPreservesSearchAndQueue() = runBlocking {
        val queue = rows.take(3).mapIndexed { i, it -> it.copy(id = "qq:$i", sourceId = "qq") }
        val original = queue.toList()
        var calls = 0
        val state = SearchBrowseState(this, { emptyList() }) { _, _, _ ->
            calls++
            SourceResult(true, SearchBatch(queue))
        }
        val qq = MusicSourceId.QQ
        state.edit("歌手", qq)
        state.submit(listOf(qq), false)
        settle()
        state.select(SearchKind.ARTISTS)
        settle()
        val key = SearchKey(qq, SearchKind.ARTISTS)
        val artist = state.page(key)!!.entries.single()
        state.open(artist, "$qq:0")
        state.open(directoryRows("qq", SearchKind.ALBUMS, artist.candidates).first())
        state.back()
        assertSame(artist, state.stack.single())
        state.back()
        assertTrue(state.stack.isEmpty())
        assertEquals(1, state.position(listOf(key), 5))
        assertEquals("歌手", state.submitted)
        assertEquals(SearchKind.ARTISTS, state.kind)
        assertEquals(1, calls)
        assertEquals(original, queue)
    }
}
