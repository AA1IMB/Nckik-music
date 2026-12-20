package com.nckik.music.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class FloatingSourceIndicatorTest {
    @Test fun pagerIsContinuous() {
        assertEquals(0f, sourcePosition(0, -.4f))
        assertEquals(3f, sourcePosition(3, .3f))
        assertEquals(sourcePosition(1, .5f), sourcePosition(2, -.5f))
        assertEquals(1.75f, sourcePosition(2, -.25f))
    }

    @Test fun adjacentColoursBlend() {
        assertEquals(.25f, sourceWeight(1.75f, 1))
        assertEquals(.75f, sourceWeight(1.75f, 2))
        assertEquals(0f, sourceWeight(1.75f, 3))
        assertEquals(1f, sourceWeight(0f, 0))
    }
}
