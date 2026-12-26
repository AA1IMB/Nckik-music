package com.nckik.music.ui

import com.nckik.music.core.ListeningStats
import com.nckik.music.data.LocalTrack
import org.junit.Assert.assertEquals
import org.junit.Test

class SmartLibraryTest {
    private val now = 1_735_689_600_000L
    private val old = now - 31L * 86_400_000
    private val a = LocalTrack("a", "a", "ABC", "歌手", "专辑", 120.0)
    private val b = a.copy(id = "b", title = "B", album = "", libraryAddedAt = now)
    private val event = ListeningStats.PlayEvent("event1234", "local:a", "abc", "歌手", "专辑",
        playedAt = old, listenedSec = 60, durationSec = 120, device = "android")

    @Test fun smartPlaylists() {
        val tracks = listOf(a, b, b.copy(id = "ne:1"))
        fun group(mode: SmartGroup) = smartTracks(tracks, listOf(event), mode, now = now)
        assertEquals(listOf(a), group(SmartGroup.Top))
        assertEquals(listOf(a), group(SmartGroup.Rediscover))
        assertEquals(listOf(b), group(SmartGroup.Unplayed))
        assertEquals(listOf(b), group(SmartGroup.Added))
        assertEquals(listOf(b), group(SmartGroup.Tags))
        val copy = a.copy(id = "c")
        assertEquals(listOf(a, copy), smartTracks(tracks + copy, emptyList(), SmartGroup.Duplicates))
        assertEquals(emptyList<LocalTrack>(), smartTracks(tracks, listOf(event), SmartGroup.Top, setOf(event.trackKey)))
        assertEquals(emptyList<LocalTrack>(), smartTracks(tracks, emptyList(), SmartGroup.Unplayed, hiddenSources = setOf("local")))
    }

    @Test fun mergedDashboard() {
        val win = event.copy(id = "event5678", trackKey = "local:b", playedAt = now - 60000, device = "windows", listenedSec = 90)
        val events = listOf(event, win, win)
        val options = ListeningStats.FilterOptions(nowMs = now, tzOffsetMin = 480)
        val result = ListeningStats.dashboard(events, options)
        assertEquals(mapOf("windows" to 90L, "android" to 60L), result.insights.devices)
        assertEquals(150L, result.report.totalSec)
        assertEquals("2025-01-01", result.insights.peakDate)
        assertEquals(90L, result.insights.peakSec)
        assertEquals(mapOf("android" to 60L), ListeningStats.dashboard(events, options.copy(hiddenTracks = setOf(win.trackKey))).insights.devices)
        assertEquals(null, ListeningStats.dashboard(events, options.copy(hiddenSources = setOf("local"))).insights.peakDate)
    }
}
