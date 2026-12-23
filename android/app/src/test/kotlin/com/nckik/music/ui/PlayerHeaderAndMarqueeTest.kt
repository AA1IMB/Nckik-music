package com.nckik.music.ui

import com.nckik.music.ui.components.computeEffectiveMarqueeGapPx
import com.nckik.music.ui.components.computeMarqueeCycleDistancePx
import com.nckik.music.ui.components.computeMarqueeDurationMs
import com.nckik.music.ui.components.computeStartEdgeFadeFraction
import com.nckik.music.ui.components.resolveMarqueeScrollRtl
import kotlin.math.roundToInt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerHeaderAndMarqueeTest {
    private val headerButtonsAndGapsDp = 48f + 8f + 48f + 8f

    @Test
    fun portraitPhoneHeaderAlignsStrictlyWithAlbumCover() {
        val safeWidth = 411.4f
        val coverSize = safeWidth * .86f
        val coverLeft = (safeWidth - coverSize) / 2f
        val bounds = computeCoverAlignedHeaderBounds(
            containerWidthDp = safeWidth,
            coverLeftDp = coverLeft,
            coverSizeDp = coverSize,
            fallbackEndMarginDp = 24f,
            trailingVisualInsetDp = 4f,
            isRtl = false,
        )
        assertEquals(coverLeft, bounds.leftDp, 0.001f)
        // 右侧圆形图标视觉外缘（width - 4dp 触控留白）应与专辑封面右缘严格齐平。
        assertEquals(coverLeft + coverSize, bounds.leftDp + bounds.widthDp - 4f, 0.001f)
        assertTrue(bounds.widthDp - headerButtonsAndGapsDp > 200f)
    }

    @Test
    fun portraitTabletAndRtlHeaderPreserveStrictCoverEdgeAlignment() {
        val tablet = computeCoverAlignedHeaderBounds(
            containerWidthDp = 800f,
            coverLeftDp = 130f,
            coverSizeDp = 540f,
            fallbackEndMarginDp = 24f,
            trailingVisualInsetDp = 4f,
            isRtl = false,
        )
        assertEquals(130f, tablet.leftDp, 0.001f)
        assertEquals(670f, tablet.leftDp + tablet.widthDp - 4f, 0.001f)

        val rtl = computeCoverAlignedHeaderBounds(
            containerWidthDp = 411.4f,
            coverLeftDp = 28.8f,
            coverSizeDp = 353.8f,
            fallbackEndMarginDp = 24f,
            trailingVisualInsetDp = 4f,
            isRtl = true,
        )
        // RTL 下标题右缘（left + width）与封面右缘对齐，左侧按钮视觉外缘与封面左缘对齐。
        assertEquals(28.8f + 353.8f, rtl.leftDp + rtl.widthDp, 0.001f)
        assertEquals(28.8f, rtl.leftDp + 4f, 0.001f)
    }

    @Test
    fun splitScreenNarrowCoverKeepsStartAlignmentAndReadableTitleWidth() {
        val ltr = computeCoverAlignedHeaderBounds(
            containerWidthDp = 411f,
            coverLeftDp = 125.5f,
            coverSizeDp = 160f,
            fallbackEndMarginDp = 24f,
            trailingVisualInsetDp = 4f,
            minWidthDp = 240f,
            isRtl = false,
        )
        assertEquals(125.5f, ltr.leftDp, 0.001f)
        assertEquals(240f, ltr.widthDp, 0.001f)
        assertEquals(128f, ltr.widthDp - headerButtonsAndGapsDp, 0.001f)
        assertTrue(ltr.leftDp + ltr.widthDp <= 411f)

        val rtl = computeCoverAlignedHeaderBounds(
            containerWidthDp = 411f,
            coverLeftDp = 125.5f,
            coverSizeDp = 160f,
            fallbackEndMarginDp = 24f,
            trailingVisualInsetDp = 4f,
            minWidthDp = 240f,
            isRtl = true,
        )
        assertEquals(125.5f + 160f, rtl.leftDp + rtl.widthDp, 0.001f)
        assertEquals(240f, rtl.widthDp, 0.001f)
        assertTrue(rtl.leftDp >= 0f)
    }

    @Test
    fun extremeShortLandscapeNeverCrushesTitleToZeroWidth() {
        // 复现 Codex P1-01：420x180dp 矮横屏左列约 165dp，封面约 52.64dp、左缘 56.18dp。
        val colWidthPx = 165
        val edgePx = 53
        val coverLeftPx = ((colWidthPx - edgePx) / 2f).roundToInt()
        val ltr = computeCoverAlignedHeaderBoundsPx(
            containerWidthPx = colWidthPx,
            coverLeftPx = coverLeftPx,
            coverSizePx = edgePx,
            fallbackEndMarginPx = 0,
            trailingVisualInsetPx = 4,
            minWidthPx = 240,
            isRtl = false,
        )
        assertEquals(0, ltr.leftPx)
        assertEquals(165, ltr.widthPx)
        assertTrue("歌名可用宽度必须保持可读", ltr.widthPx - headerButtonsAndGapsDp.roundToInt() >= 50)

        val rtl = computeCoverAlignedHeaderBoundsPx(
            containerWidthPx = colWidthPx,
            coverLeftPx = coverLeftPx,
            coverSizePx = edgePx,
            fallbackEndMarginPx = 0,
            trailingVisualInsetPx = 4,
            minWidthPx = 240,
            isRtl = true,
        )
        assertEquals(0, rtl.leftPx)
        assertEquals(165, rtl.widthPx)
    }

    @Test
    fun landscapeIntegerPixelBoundsEliminateRoundingDriftAcrossDensities() {
        // 复现 Codex P2-02：801x360dp mdpi 与多种分数密度下封面与标题整数像素起点严格相等（0px 误差）。
        val cases = listOf(
            Triple(321, 212, 1.0f),
            Triple((321 * 1.5f).roundToInt(), (212.44f * 1.5f).roundToInt(), 1.5f),
            Triple((321 * 2.625f).roundToInt(), (212.44f * 2.625f).roundToInt(), 2.625f),
            Triple((321 * 3.5f).roundToInt(), (212.44f * 3.5f).roundToInt(), 3.5f),
        )
        for ((colWidthPx, edgePx, density) in cases) {
            val coverLeftPx = ((colWidthPx - edgePx) / 2f).roundToInt()
            val insetPx = (4f * density).roundToInt()
            val minWidthPx = (240f * density).roundToInt()
            val ltr = computeCoverAlignedHeaderBoundsPx(
                containerWidthPx = colWidthPx,
                coverLeftPx = coverLeftPx,
                coverSizePx = edgePx,
                fallbackEndMarginPx = 0,
                trailingVisualInsetPx = insetPx,
                minWidthPx = minWidthPx,
                isRtl = false,
            )
            assertEquals("density=$density LTR 左缘必须单像素严格对齐", coverLeftPx, ltr.leftPx)
            assertTrue(ltr.leftPx + ltr.widthPx <= colWidthPx)

            val rtl = computeCoverAlignedHeaderBoundsPx(
                containerWidthPx = colWidthPx,
                coverLeftPx = coverLeftPx,
                coverSizePx = edgePx,
                fallbackEndMarginPx = 0,
                trailingVisualInsetPx = insetPx,
                minWidthPx = minWidthPx,
                isRtl = true,
            )
            assertEquals(
                "density=$density RTL 右缘必须单像素严格对齐",
                coverLeftPx + edgePx,
                rtl.leftPx + rtl.widthPx,
            )
            assertTrue(rtl.leftPx >= 0)
        }
    }

    @Test
    fun portraitTransitionInterpolationStaysContinuousWithinSafeBounds() {
        val safeWidth = 411.4f
        val gutter = 24f
        val mainSize = safeWidth * .86f
        val mainLeft = (safeWidth - mainSize) / 2f
        val mainBounds = computeCoverAlignedHeaderBounds(safeWidth, mainLeft, mainSize, gutter, 4f, isRtl = false)
        val miniLeft = gutter + 48f + 12f
        val miniWidth = safeWidth - miniLeft - gutter

        var prevLeft = -1f
        for (eased in listOf(0f, 0.25f, 0.5f, 0.75f, 1f)) {
            val left = mainBounds.leftDp + (miniLeft - mainBounds.leftDp) * eased
            val width = mainBounds.widthDp + (miniWidth - mainBounds.widthDp) * eased
            assertTrue(left >= prevLeft)
            assertTrue(width > headerButtonsAndGapsDp)
            assertTrue(left + width <= safeWidth + 0.001f)
            prevLeft = left
        }
    }

    @Test
    fun degenerateContainerInputsClampSafely() {
        val zero = computeCoverAlignedHeaderBounds(0f, 10f, 100f, 24f)
        assertEquals(0f, zero.leftDp, 0.001f)
        assertEquals(0f, zero.widthDp, 0.001f)

        val zeroPx = computeCoverAlignedHeaderBoundsPx(0, 10, 100, 24, 4, 240)
        assertEquals(0, zeroPx.leftPx)
        assertEquals(0, zeroPx.widthPx)
    }

    @Test
    fun marqueeGapCapsInNarrowViewportsAndDirectionFollowsParagraphBidi() {
        // 常规视窗保留 48px 期望间距；窄视窗按视窗宽度一半封顶，避免整屏周期性空白（Codex P2-06）。
        assertEquals(48, computeEffectiveMarqueeGapPx(48, 240))
        assertEquals(18, computeEffectiveMarqueeGapPx(48, 36))
        assertEquals(11, computeEffectiveMarqueeGapPx(48, 22))
        assertEquals(0, computeEffectiveMarqueeGapPx(48, 0))

        // 双向文字按首个强方向字符决定滚动方向，纯中性字符回退到界面布局方向（Codex P2-05）。
        assertFalse(resolveMarqueeScrollRtl("夜间独白 - deca joins", layoutRtl = false))
        assertFalse(resolveMarqueeScrollRtl("Bohemian Rhapsody", layoutRtl = true))
        assertTrue(resolveMarqueeScrollRtl("مرحبا بالعالم أغنية طويلة جداً", layoutRtl = false))
        assertTrue(resolveMarqueeScrollRtl("שיר ארוך מאוד בעברית", layoutRtl = false))
        assertFalse(resolveMarqueeScrollRtl("12345 - !!!", layoutRtl = false))
        assertTrue(resolveMarqueeScrollRtl("12345 - !!!", layoutRtl = true))
    }

    @Test
    fun marqueeCycleDurationAndAdaptiveStartEdgeFadeBehaveSmoothly() {
        assertEquals(0, computeMarqueeCycleDistancePx(0, 48))
        assertEquals(548, computeMarqueeCycleDistancePx(500, 48))
        assertEquals(0, computeMarqueeDurationMs(0, 100f))
        assertEquals(0, computeMarqueeDurationMs(500, 0f))
        assertEquals(0, computeMarqueeDurationMs(500, Float.NaN))
        assertEquals(5000, computeMarqueeDurationMs(500, 100f))
        // 暂停恢复后剩余 200px 应按同速度用 2000ms 续播完本轮周期。
        assertEquals(2000, computeMarqueeDurationMs(200, 100f))

        // 静止在起点与无缝回正瞬间，起始边缘渐变为 0，保证首字与封面严格锐利对齐。
        assertEquals(0f, computeStartEdgeFadeFraction(0f, 600f, 36f), 0.001f)
        assertEquals(0.5f, computeStartEdgeFadeFraction(18f, 600f, 36f), 0.001f)
        assertEquals(1f, computeStartEdgeFadeFraction(36f, 600f, 36f), 0.001f)
        assertEquals(1f, computeStartEdgeFadeFraction(300f, 600f, 36f), 0.001f)
        assertEquals(0.5f, computeStartEdgeFadeFraction(582f, 600f, 36f), 0.001f)
        assertEquals(0f, computeStartEdgeFadeFraction(600f, 600f, 36f), 0.001f)
        assertEquals(0f, computeStartEdgeFadeFraction(Float.NaN, 600f, 36f), 0.001f)
    }
}
