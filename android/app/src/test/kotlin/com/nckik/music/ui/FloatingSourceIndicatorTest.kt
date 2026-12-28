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

    @Test fun dragAcrossEverySlotKeepsContinuousFocus() {
        var last = 0f
        for (step in -100..400) {
            val position = sourcePosition(0, step / 100f)
            assertEquals((step / 100f).coerceIn(0f, 3f), position, .00001f)
            val weights = (0..3).map { sourceWeight(position, it) }
            assertEquals(1f, weights.sum(), .00001f)
            assertEquals(true, position >= last && position - last <= .01001f)
            last = position
        }
    }

    @Test fun adjacentColoursBlend() {
        assertEquals(.25f, sourceWeight(1.75f, 1))
        assertEquals(.75f, sourceWeight(1.75f, 2))
        assertEquals(0f, sourceWeight(1.75f, 3))
        assertEquals(1f, sourceWeight(0f, 0))
    }
}
