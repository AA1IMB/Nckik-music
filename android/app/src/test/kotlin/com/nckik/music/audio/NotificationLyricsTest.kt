package com.nckik.music.audio

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import com.nckik.music.data.AppSettingsState
import com.nckik.music.data.LyricLine
import com.nckik.music.ui.components.lyricFillColor
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test

class NotificationLyricsTest {
    private val lines = listOf(LyricLine(2.0, "第一句"), LyricLine(4.0, "第二句"), LyricLine(6.0, " "))

    @Test fun scheduleOnlyUpcomingLines() {
        assertNull(nextCardDelayMs(emptyList(), 0.0, 0.0, 1f))
        assertEquals(1000L, nextCardDelayMs(lines, 0.0, 0.0, 2f))
        assertEquals(500L, nextCardDelayMs(lines, 1.0, .5, 1f))
        assertTrue(nextCardDelayMs(lines, 3.0, 0.0, 2f)!! in 479L..481L)
        assertNull(nextCardDelayMs(lines, 6.0, 0.0, 1f))
        assertEquals(5000L, nextCardDelayMs(listOf(LyricLine(60.0, "远句")), 0.0, 0.0, 1f))
    }

    @Test fun titleFallback() {
        assertNull(notificationLine(emptyList(), 3.0, 0.0, true))
        assertNull(notificationLine(lines, 1.0, 0.0, true))
        assertNull(notificationLine(lines, 3.0, 0.0, false))
        assertNull(notificationLine(lines, 6.0, 0.0, true))
    }

    @Test fun seekAndOffset() {
        assertEquals("第二句", notificationLine(lines, 3.5, .6, true))
        assertEquals("第一句", notificationLine(lines, 4.2, -.5, true))
        assertEquals("第一句", notificationLine(lines, 2.0, 0.0, true))
    }

    @Test fun metadataFollowsOnlyCurrentSong() {
        assertEquals(CardCaption("当前句", "歌名 · 歌手"), cardCaption("当前句", "a", "a", "歌名", "歌手"))
        assertNull(cardCaption("上一首", "a", "b", "歌名", "歌手"))
        assertNull(cardCaption(null, "b", "b", "歌名", "歌手"))
        assertNull(notificationLine(listOf(LyricLine(0.0, "纯文本\n第二行")), 1.0, 0.0, true))
    }

    @Test fun defaultsAndRestore() {
        val old = Json.decodeFromString<AppSettingsState>("{}")
        assertFalse(old.notificationLyrics)
        assertEquals("", old.lyricFill)
        for (choice in listOf("cover", "#123ABC")) {
            val saved = old.copy(notificationLyrics = true, lyricFill = choice)
            val next = Json.decodeFromString<AppSettingsState>(Json.encodeToString(saved)).normalizedSettings()
            assertTrue(next.notificationLyrics)
            assertEquals(choice, next.lyricFill)
        }
        assertEquals("", old.copy(lyricFill = "bad").normalizedSettings().lyricFill)
    }

    @Test fun contrastAndMissingCover() {
        assertEquals(Color.White, lyricFillColor("cover", null, Color.White))
        assertEquals(Color.Black, lyricFillColor("", "#FFFFFF", Color.Black))
        assertTrue(lyricFillColor("cover", "#000000", Color.White).luminance() >= .32f)
        assertTrue(lyricFillColor("#FFFFFF", null, Color.Black).luminance() <= .17f)
        assertEquals(lyricFillColor("#FF0000", null, Color.Black), lyricFillColor("cover", "#FF0000", Color.Black))
    }
}
