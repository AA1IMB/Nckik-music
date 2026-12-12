package com.nckik.music.sources

import org.junit.Assert.assertEquals
import org.junit.Test

class MatchedLyricLinesTest {
    @Test
    fun cueOffsetMovesEnhancedLrcAndKeepsTranslation() {
        val lyrics = ResolvedLyrics(
            lrc = "[00:01.00]<00:01.00>你<00:01.50>好\n[00:03.00]再见",
            tr = "[00:01.00]Hello",
        )
        val first = lyrics.toLyricLines(60.5).first()
        assertEquals("Hello", first.tr)
        assertEquals(61.5, first.t, 0.001)
        assertEquals(62.0, first.words!!.last().t, 0.001)
        assertEquals(61.5, first.chars!!.first().t0, 0.001)
        assertEquals(62.0, first.chars!!.first().t1, 0.001)
        assertEquals(63.5, first.nextT!!, 0.001)
    }

    @Test
    fun yrcKeepsCharacterTimingAndTakesPriorityOverLrc() {
        val lyrics = ResolvedLyrics(
            lrc = "[00:01.00]原词", yrc = "[1200,800](1200,400,0)逐(1600,400,0)字",
        )
        val line = lyrics.toLyricLines(30.0).single()
        assertEquals("逐字", line.text)
        assertEquals(31.2, line.t, 0.001)
        assertEquals(31.6, line.chars!!.last().t0, 0.001)
        assertEquals(32.0, line.chars!!.last().t1, 0.001)
        assertEquals(1.2, lyrics.toLyricLines().single().t, 0.001)
    }
}
