package com.nckik.music.ui.components

import androidx.compose.foundation.lazy.LazyListItemInfo
import org.junit.Assert.assertEquals
import org.junit.Test

class LyricsOverlayScrollTest {
    private data class Item(
        override val index: Int,
        override val offset: Int,
        override val size: Int,
        val gap: Boolean = false,
    ) : LazyListItemInfo {
        override val key: Any get() = index
    }

    private fun delta(target: Item, vararg others: Item): Float {
        val visible = (others.toList() + target).sortedBy { it.index }
        return computeLyricScrollDelta(target, visible, anchorOffset = 100f, gapHeightPx = 32) { index ->
            visible.first { it.index == index }.gap
        }
    }

    @Test
    fun ordinaryLineUsesMeasuredCenter() {
        assertEquals(60.5f, delta(Item(3, 130, 61), Item(2, 70, 60)), 0f)
    }

    @Test
    fun enteringGapUsesExpandedHeightFromTheFirstFrame() {
        for (size in listOf(0, 12, 32)) {
            assertEquals(46f, delta(Item(3, 130, size, gap = true)), 0f)
        }
    }

    @Test
    fun nextLineDiscountsOnlyRemainingGapHeight() {
        for (remaining in listOf(32, 17, 0)) {
            val gap = Item(3, 84, remaining, gap = true)
            assertEquals(14f, delta(Item(4, 84 + remaining, 60), gap), 0f)
        }
    }

    @Test
    fun seekingBackIgnoresCollapsingGapBelowTarget() {
        assertEquals(-46f, delta(Item(2, 24, 60), Item(3, 84, 32, gap = true)), 0f)
    }

    @Test
    fun rapidSeeksDiscountAllGapsAboveTheNewGap() {
        val first = Item(1, 0, 12, gap = true)
        val second = Item(3, 72, 18, gap = true)
        val target = Item(5, 150, 0, gap = true)
        assertEquals(36f, delta(target, first, Item(2, 12, 60), second, Item(4, 90, 60)), 0f)
    }

    @Test
    fun firstLineStaysCenteredAfterIntroCollapses() {
        val padding = Item(0, -14, 84)
        val intro = Item(1, 70, 10, gap = true)
        assertEquals(0f, delta(Item(2, 80, 60), padding, intro), 0f)
    }

    @Test
    fun followCarriesOnlyBoundedForwardMomentum() {
        assertEquals(210f, lyricFollowVelocity(210f, 100f), 0f)
        assertEquals(0f, lyricFollowVelocity(210f, -100f), 0f)
        assertEquals(-24f, lyricFollowVelocity(-210f, -2f), 0f)
    }

    @Test
    fun gaussianKeepsFlatEdgesAndSoftensTransitions() {
        val white = IntArray(48 * 48) { -1 }
        org.junit.Assert.assertArrayEquals(white, blurArtwork(white, 48))
        val result = blurArtwork(IntArray(48 * 48) { if (it % 48 < 24) -1 else -16777216 }, 48)
        assertEquals(result[23], result[23 + 48 * 24])
        org.junit.Assert.assertTrue((result[23] and 255) in 128..145)
        org.junit.Assert.assertTrue((result[17] and 255) in 195..240)
    }

    @Test
    fun shortLinesAndFasterPlaybackReduceSettlingTime() {
        val normal = followStiffness(100, 1f, 3.0, false)
        assertEquals(245f, normal, 0f)
        org.junit.Assert.assertTrue(followStiffness(150, 1f, 3.0, false) > normal)
        org.junit.Assert.assertTrue(followStiffness(100, 2f, .5, false) > normal)
        assertEquals(2200f, followStiffness(150, 2f, .01, true), 0f)
    }

    @Test
    fun strongerFlowBlurSpreadsColorFurther() {
        val source = IntArray(48 * 48) { if (it % 48 < 24) -1 else -16777216 }
        val soft = blurArtwork(source, 48, 60)
        val strong = blurArtwork(source, 48, 140)
        org.junit.Assert.assertTrue((strong[31] and 255) > (soft[31] and 255))
        assertEquals(-1, strong.first())
    }

    @Test
    fun flowAngleKeepsPhaseOnPauseAndBoundsLongFrames() {
        assertEquals(42f, nextFlowAngle(42f, 100_000_000L, 0), .001f)
        assertEquals(42f, nextFlowAngle(42f, -1L, 100), .001f)
        assertEquals(42.4f, nextFlowAngle(42f, 30_000_000_000L, 100), .001f)
        assertEquals(.4f, nextFlowAngle(359.6f, 100_000_000L, 200), .001f)
    }

    @org.junit.Test fun slowLinesDoNotOvershoot() {
        assertEquals(80f, boundedFollowVelocity(120f, 10f, 64f), .001f)
        assertEquals(-80f, boundedFollowVelocity(-120f, -10f, 64f), .001f)
        assertEquals(20f, boundedFollowVelocity(20f, 10f, 64f), .001f)
    }
}
