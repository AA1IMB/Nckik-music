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

    @Test
    fun handleDragRequiresDeliberateDownwardDirection() {
        assertFalse(shouldStartSheetHandleDrag(0f, 10f, 16f))
        assertFalse(shouldStartSheetHandleDrag(20f, 20f, 16f))
        assertFalse(shouldStartSheetHandleDrag(0f, -24f, 16f))
        assertTrue(shouldStartSheetHandleDrag(8f, 24f, 16f))
        assertTrue(shouldCancelSheetHandleDrag(20f, 4f, 16f))
        assertTrue(shouldCancelSheetHandleDrag(0f, -20f, 16f))
        assertFalse(shouldCancelSheetHandleDrag(6f, 24f, 16f))
    }

    @Test
    fun playerStageCollapseAndMiniPlayerExpandRejectDiagonalAndShortSwipes() {
        assertFalse(shouldCollapsePlayerStage(0f, 100f, 100f, 2f))
        assertFalse(shouldCollapsePlayerStage(160f, 180f, 2000f, 2f))
        assertTrue(shouldCollapsePlayerStage(20f, 180f, 0f, 2f))
        assertTrue(shouldCollapsePlayerStage(10f, 80f, 1900f, 2f))

        assertFalse(shouldExpandMiniPlayer(60f, -72f, -1500f, 2f))
        assertFalse(shouldExpandMiniPlayer(0f, 80f, 1500f, 2f))
        assertTrue(shouldExpandMiniPlayer(10f, -76f, 0f, 2f))
        assertTrue(shouldExpandMiniPlayer(4f, -30f, -1400f, 2f))
    }
}
