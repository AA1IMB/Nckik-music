package com.nckik.music.ui.components

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LyricsOverlayTapTest {
    private fun portraitTap(y: Float) = isLyricTapAllowed(
        tapYInStreamPx = y,
        streamHeightPx = 800f,
        topBlockedPx = 120f,
        bottomBlockedPx = 200f,
    )

    @Test
    fun blocksTapsInCoverHeader() {
        assertFalse(portraitTap(0f))
        assertFalse(portraitTap(119.5f))
    }

    @Test
    fun blocksTapsInPlaybackControls() {
        assertFalse(portraitTap(600.5f))
        assertFalse(portraitTap(800f))
    }

    @Test
    fun allowsTapsInReadingAreaIncludingBothEdges() {
        assertTrue(portraitTap(120f))
        assertTrue(portraitTap(360f))
        assertTrue(portraitTap(600f))
    }

    @Test
    fun rejectsEmptyOrOverlappingReadingArea() {
        assertFalse(isLyricTapAllowed(0f, 0f, 0f, 0f))
        assertFalse(isLyricTapAllowed(0f, -1f, 0f, 0f))
        assertFalse(isLyricTapAllowed(40f, 100f, 40f, 60f))
        assertFalse(isLyricTapAllowed(40f, 100f, 50f, 70f))
        assertFalse(isLyricTapAllowed(0f, 100f, 0f, 120f))
    }

    @Test
    fun allowsEntireStreamInLandscape() {
        for (y in listOf(0f, 150f, 300f)) {
            assertTrue(isLyricTapAllowed(y, 300f, 0f, 0f))
        }
    }

    @Test
    fun negativeBlockedHeightsDoNotExtendTheStream() {
        assertTrue(isLyricTapAllowed(0f, 300f, -10f, -20f))
        assertTrue(isLyricTapAllowed(300f, 300f, -10f, -20f))
        assertFalse(isLyricTapAllowed(-1f, 300f, -10f, -20f))
        assertFalse(isLyricTapAllowed(301f, 300f, -10f, -20f))
    }
}
