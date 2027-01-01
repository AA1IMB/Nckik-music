package com.nckik.music.ui

import com.nckik.music.data.LocalTrack
import com.nckik.music.sources.SourceResult
import com.nckik.music.storage.MusicSourceId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SearchBrowseStateTest {
    private val first = MusicSourceId.NETEASE
    private val second = MusicSourceId.BILIBILI
    private val sources = listOf(first, second)
    private val rows = List(18) { LocalTrack("same", "", "同曲", "歌手", "版本$it", 120.0) }

    @Test fun onlyExplicitRetryOrNewSessionFetchesAgain() = kotlinx.coroutines.runBlocking {
        val state = SearchBrowseState()
        var requests = 0
        val fetch: suspend () -> SourceResult<List<LocalTrack>> = {
            requests++
            SourceResult(true, rows)
        }
        state.load(first, fetch)
        state.load(second) { throw IllegalStateException("网络异常") }
        state.load(first, fetch)
        state.load(second, fetch)
        assertEquals(1, requests)
        assertEquals(false, state.responses[second]?.ok)
        state.responses.remove(second)
        state.load(second, fetch)
        assertEquals(2, requests)
        SearchBrowseState().load(first, fetch)
        assertEquals(3, requests)
    }

    @Test fun duplicatePositionSurvivesLateFirstGroup() {
        val state = SearchBrowseState()
        state.responses[second] = SourceResult(true, rows)
        state.limits[second] = 15
        state.selected = SearchRow(second, 9, "same")
        assertEquals(12, state.position(sources))
        state.responses[first] = SourceResult(false, message = "超时")
        assertEquals(12, state.position(sources))
        state.responses[first] = SourceResult(true, rows)
        assertEquals(17, state.position(sources))
        state.limits[first] = 25
        assertEquals(29, state.position(sources))
        assertEquals("版本9", state.responses[second]?.data?.get(9)?.album)
    }

    @Test fun hiddenOrReplacedRowsAreNotRestored() {
        val state = SearchBrowseState()
        state.responses[second] = SourceResult(true, rows)
        state.selected = SearchRow(second, 9, "same")
        assertNull(state.position(sources))
        state.limits[second] = 15
        assertNull(state.position(listOf(first)))
        state.responses[second] = SourceResult(true, rows.map { it.copy(id = "new") })
        assertNull(state.position(sources))
    }
}
