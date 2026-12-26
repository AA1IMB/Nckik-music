package com.nckik.music.core

import org.junit.Assert.assertEquals
import org.junit.Test

class LyricsRomaTest {
    @Test fun keepsTranslationAndRomanizationIndependent() {
        val lines = Lyrics.buildLyrics(Lyrics.Source("[00:01]甲", "[00:01]译文", roma = "[00:01]jia"))
        assertEquals("译文", lines.single().tr)
        assertEquals("jia", lines.single().roma)
    }
}
