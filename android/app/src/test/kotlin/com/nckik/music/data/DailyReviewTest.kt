package com.nckik.music.data

import com.nckik.music.core.ListeningStats
import com.nckik.music.core.CustomTheme
import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class DailyReviewTest {
    @Test fun midnightAndPrivacy() {
        val fixture = Json.parseToJsonElement(File("../../player/core/fixtures/daily-294.json").readText()).jsonObject
        val events = fixture.getValue("events").jsonArray.mapNotNull { ListeningStats.normalizeEvent(it) }
        val options = ListeningStats.FilterOptions("7d", fixture.getValue("nowMs").jsonPrimitive.long, 480, setOf("ne:3"))
        val review = ListeningStats.dailyReview(events, options)
        assertEquals(280L, review.recent)
        assertEquals(110L, review.previous)
        assertEquals(setOf("2026-12-30", "2026-12-31"), review.days.keys)
        val day = ListeningStats.dashboard(review.days.getValue("2026-12-31"), options)
        assertEquals(190L, day.report.totalSec)
        assertEquals(2, day.report.totalPlays)
        assertEquals("ne:2", day.report.topTracks.first().trackKey)
        assertEquals(70L, day.insights.devices["other"])
        assertEquals(120L, ListeningStats.dailyReview(events.filter { it.device == "android" }, options).recent)
    }

    @Test fun simultaneousPhonesRemainSeparate() {
        fun play(id: String, offset: Long, sec: Int) = ListeningStats.PlayEvent(id, "ne:1", "同曲",
            playedAt = 1798689600000L + offset, listenedSec = sec, device = "android")
        val rows = ListeningStats.dedupeEvents(listOf(
            play("and_aaaaaaaaaaaaaaaa_1", 0, 40), play("and_bbbbbbbbbbbbbbbb_1", 1000, 60),
            play("and_aaaaaaaaaaaaaaaa_2", 2000, 80)))
        assertEquals(listOf(60, 80), rows.map { it.listenedSec })
        assertEquals(rows, ListeningStats.dedupeEvents(rows))
    }

    @Test fun colorsOnly() {
        val before = CustomTheme(fontScale = 1.1, radius = 19.0)
        val colors = SharedColors("#123456", "#654321", "#abcdef")
        assertEquals(before.copy(preset = "custom", accentMode = "fixed", customBase = "#123456",
            customPanel = "#654321", accentColor = "#abcdef"), colors.applyTo(before))
        assertTrue(runCatching { colors.copy(base = "file:///wallpaper") }.isFailure)
    }
}
