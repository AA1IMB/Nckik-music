package com.nckik.music.ui.components

import com.nckik.music.core.Lyrics
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LyricWipeTest {
    @Test fun plainLrcStaysLitOnClockCorrectionsAndWordTimingStillWins() {
        val lines = Lyrics.buildLyrics(Lyrics.Source(text = "[00:01.00]测试句子\n[00:05.00]下一句"))
        val full = LyricWipe(lines.first())
        assertTrue(full.wholeLine)
        listOf(1.0, 2.0, 1.98, null, 3.0).forEach { assertEquals(4f, full.drawProgress(it, 5.0), 0f) }
        assertTrue(LyricWipe(lines.first(), false).drawProgress(1.2, 5.0) < 4f)
        val timed = Lyrics.buildLyrics(Lyrics.Source(text = "[00:01.00]<00:01.00>测试<00:03.00>句子"))
        assertTrue(!LyricWipe(timed.first()).wholeLine)
    }

    @Test
    fun emptyAndPlainLinesClampAtBothEnds() {
        assertEquals(0f, LyricWipe(Lyrics.Line(0.0, "")).drawProgress(7.0, 10.0), 0f)
        assertNull(lyricMaskOffset("", 0f))
        val wipe = LyricWipe(Lyrics.Line(1.0, "春夏秋冬"), wholeLineLrc = false)
        assertEquals(0f, wipe.drawProgress(.9, 5.0), 0f)
        assertEquals(0f, wipe.drawProgress(1.0, 5.0), 0f)
        assertEquals(2f, wipe.drawProgress(3.0, 5.0), 0f)
        assertEquals(4f, wipe.drawProgress(5.0, 5.0), 0f)
        assertEquals(4f, wipe.drawProgress(7.0, 5.0), 0f)
        assertEquals(0, lyricMaskOffset("春夏秋冬", -5f))
        assertNull(lyricMaskOffset("春夏秋冬", 4f))
        assertNull(lyricMaskOffset("春夏秋冬", 99f))
    }

    @Test
    fun timedCharactersPreservePausesAndUtf16Offsets() {
        val text = "唱🎵 歌"
        val chars = listOf(
            Lyrics.TimedChar("唱", 0.0, 1.0),
            Lyrics.TimedChar("🎵", 1.0, 2.0),
            Lyrics.TimedChar(" ", 2.5, 2.6),
            Lyrics.TimedChar("歌", 2.6, 3.0),
        )
        val wipe = LyricWipe(Lyrics.Line(0.0, text, chars = chars))
        assertEquals(0f, wipe.drawProgress(-1.0, 4.0), 0f)
        assertEquals(1.5f, wipe.drawProgress(1.25, 4.0), 0f)
        assertEquals(2f, wipe.drawProgress(1.5, 4.0), 0f)
        assertEquals(2.5f, wipe.drawProgress(1.75, 4.0), 0f)
        assertEquals(3f, wipe.drawProgress(2.25, 4.0), 0f)
        assertEquals(5f, wipe.drawProgress(3.0, 4.0), 0f)
        assertEquals(1, lyricMaskOffset(text, 2.5f))
        assertEquals(3, lyricMaskOffset(text, 3f))
        val mismatched = LyricWipe(Lyrics.Line(0.0, "另配", chars = chars))
        assertEquals(.75f, mismatched.drawProgress(1.5, 4.0), 1e-6f)
        assertEquals(2f, mismatched.drawProgress(3.0, 4.0), 0f)
    }

    @Test
    fun surrogatePairAndSpacesHaveContinuousMeasuredAdvances() {
        val measured = mutableListOf<Int>()
        val band = LyricMaskLine("唱🎵 歌", 0, 5, 0f, 40f, false, 0f, 24f) {
            measured.add(it)
            when (it) {
                1 -> 16f
                3 -> 4f
                else -> 10f
            }
        }
        assertEquals(listOf(0, 1, 3, 4), measured)
        assertEquals(lyricMaskEdge(0f, 40f, 18f / 40, false), band.edgeAt(2f), 1e-5f)
        assertEquals(lyricMaskEdge(0f, 40f, 28f / 40, false), band.edgeAt(3.5f), 1e-5f)
        for (i in 1..100) assertTrue(band.edgeAt(i / 20f) >= band.edgeAt((i - 1) / 20f))
    }

    @Test
    fun wrappedLinesSwitchAtTheFirstCharacterAndIgnoreTrailingWhitespace() {
        val text = "甲乙 \nאב"
        val first = LyricMaskLine(text, 0, 2, 0f, 20f, false, 0f, 24f) { 10f }
        val second = LyricMaskLine(text, 4, text.length, 20f, 40f, true, 24f, 48f) { 10f }
        assertEquals(-4f, first.edgeAt(-1f), 0f)
        assertEquals(-4f, first.edgeAt(0f), 0f)
        assertEquals(10f, first.edgeAt(1f), 0f)
        assertEquals(24f, first.edgeAt(2f), 0f)
        assertEquals(24f, first.edgeAt(3.9f), 0f)
        assertEquals(4, lyricMaskOffset(text, 4f))
        assertEquals(44f, second.edgeAt(4f), 0f)
        assertEquals(30f, second.edgeAt(5f), 0f)
        assertEquals(16f, second.edgeAt(6f), 0f)
        assertEquals(16f, second.edgeAt(99f), 0f)
        assertNull(lyricMaskOffset(text, 6f))
    }

    @Test
    fun zeroWidthGlyphsAndEmptyWrapsDoNotDivideByZero() {
        val blank = LyricMaskLine("\n", 0, 0, 0f, 0f, false, 0f, 24f) { error("空行不应请求字形") }
        assertTrue(blank.edgeAt(.5f).isFinite())
        for (rtl in listOf(false, true)) {
            val zero = LyricMaskLine("  ", 0, 2, 0f, 10f, rtl, 0f, 24f) { 0f }
            assertEquals(5f, zero.edgeAt(1f), 0f)
            assertEquals(if (rtl) 14f else -4f, zero.edgeAt(0f), 0f)
            assertEquals(if (rtl) -4f else 14f, zero.edgeAt(2f), 0f)
        }
    }
}
