package com.nckik.music.ui.components

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SheetGestureTest {
    @Test
    fun slowPullMustExceedTheSmallerDistanceThreshold() {
        assertFalse(shouldDismissSheet(110f, 100f, 500f, 1f))
        assertTrue(shouldDismissSheet(111f, 100f, 500f, 1f))
        assertFalse(shouldDismissSheet(260f, 0f, 2000f, 2f))
        assertTrue(shouldDismissSheet(261f, 0f, 2000f, 2f))
    }

    @Test
    fun fastFlickNeedsBothSpeedAndTravelInDp() {
        assertFalse(shouldDismissSheet(55f, 9000f, 2000f, 2f))
        assertFalse(shouldDismissSheet(56f, 1799f, 2000f, 2f))
        assertTrue(shouldDismissSheet(56f, 1800f, 2000f, 2f))
        assertFalse(shouldDismissSheet(56f, -1800f, 2000f, 2f))
        assertFalse(shouldDismissSheet(56f, 1800f, 0f, 2f))
        assertFalse(shouldDismissSheet(0f, 9000f, 500f, 1f))
    }

    @Test
    fun scrollEdgeIsClearAtRestAndSaturatesAfterFirstBand() {
        assertEquals(0f, scrollEdgeProgress(0, 0, 48f))
        assertEquals(.5f, scrollEdgeProgress(0, 24, 48f))
        assertEquals(1f, scrollEdgeProgress(0, 48, 48f))
        assertEquals(1f, scrollEdgeProgress(0, 80, 48f))
        assertEquals(1f, scrollEdgeProgress(1, 0, 48f))
    }
}
