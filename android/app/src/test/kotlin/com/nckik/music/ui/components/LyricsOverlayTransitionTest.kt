package com.nckik.music.ui.components

import com.nckik.music.core.Lyrics
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LyricsOverlayTransitionTest {
    @Test
    fun inactiveHighlightTransitionsStrictlyMonotonicallyForAllDistances() {
        // 覆盖浏览态（0.78）、紧邻行（0.64）、中距行（0.565）与远距行（0.42 / 0.415），包括遮罩关闭的临界区。
        // 已唱区严格单调递减，未唱区沿 [0.56 -> inactiveAlpha] 严格单调过渡，零下探回升、零过冲闪白。
        for (inactiveAlpha in listOf(0.78f, 0.64f, 0.565f, 0.42f, 0.415f)) {
            assertEquals(0.56f, lyricUnsungAlpha(1f, 1f), 1e-4f)
            assertEquals(1f, lyricUnsungAlpha(0f, inactiveAlpha), 1e-4f)
            val expectIncreasing = inactiveAlpha >= 0.56f
            var prevSung = Float.MAX_VALUE
            var prevUnsung: Float? = null
            for (step in 2000 downTo 0) {
                val h = step / 2000f
                val rowOpacity = inactiveAlpha + (1f - inactiveAlpha) * h
                val sungBrightness = 1f * rowOpacity
                val unsungBrightness = lyricUnsungAlpha(h, rowOpacity) * rowOpacity
                assertEquals(inactiveAlpha + (.56f - inactiveAlpha) * h, unsungBrightness, 1e-5f)
                assertTrue("已唱区应在 h=$h 处单调不增", sungBrightness <= prevSung + 1e-5f)
                prevUnsung?.let { prev ->
                    if (expectIncreasing) {
                        assertTrue("未唱区($inactiveAlpha)在 h=$h 不应回落 ($unsungBrightness < $prev)", unsungBrightness >= prev - 1e-5f)
                    } else {
                        assertTrue("未唱区($inactiveAlpha)在 h=$h 不应回升 ($unsungBrightness > $prev)", unsungBrightness <= prev + 1e-5f)
                    }
                }
                prevSung = sungBrightness
                prevUnsung = unsungBrightness
            }
        }
    }

    @Test
    fun interruptedExitMatchesUnmaskedTextEvenIfOpacityIsStillAnimating() {
        for (target in listOf(.415f, .565f, .64f, .78f)) {
            for (step in 0..100) {
                // 高亮先归零时，行透明度可能还在向新的距离目标过渡。
                val opacity = target + (1f - target) * step / 100
                assertEquals(1f, lyricUnsungAlpha(0f, opacity), 0f)
                assertEquals(opacity, lyricUnsungAlpha(.001f, opacity) * opacity, .00045f)
                assertEquals(opacity - .44f * .002f, lyricUnsungAlpha(.002f, opacity) * opacity, 1e-6f)
            }
        }
        assertEquals(1f, lyricUnsungAlpha(0f, 0f), 0f)
    }

    @Test
    fun exitingLineFreezesLastDrawEvenBeforeSelectionRecomposes() {
        val line = Lyrics.Line(0.0, "一二三四五六七八")
        val clock = LyricClock(LyricTimeline(listOf(line, Lyrics.Line(1.0, "下一行")), 0.0), .90)
        val wipe = LyricWipe(line, wholeLineLrc = false)
        val oldSnapshot = wipe.drawProgress(clock.positionFor(0), 1.0)
        clock.update(.951, playing = true)
        val rendered = wipe.drawProgress(clock.positionFor(0), 1.0)
        assertTrue(rendered > oldSnapshot && rendered < line.text.length)
        // 40 毫秒提前切行，旧行最后一帧不能被时钟补满，也不能退回上一轮重组值。
        clock.update(.961, playing = true)
        assertEquals(1, clock.activeSlot)
        assertNull(clock.positionFor(0))
        assertEquals(rendered, wipe.drawProgress(clock.positionFor(0), 1.0), 0f)
        assertEquals(rendered, wipe.drawProgress(null, 1.0), 0f)
        assertEquals(1.6f, wipe.drawProgress(.2, 1.0), 1e-5f)
    }

    @Test
    fun inactiveLyricRowsReceiveProgressiveBlurIncludingNextLine() {
        // 激活句、手动浏览态、低动效与模糊倍率 0 时均为零模糊
        assertEquals(0f, lyricRowBlurDp(selected = true, browsing = false, lowMotion = false, distance = 0, blurScale = 1f), 1e-5f)
        assertEquals(0f, lyricRowBlurDp(selected = false, browsing = true, lowMotion = false, distance = 1, blurScale = 1f), 1e-5f)
        assertEquals(0f, lyricRowBlurDp(selected = false, browsing = false, lowMotion = true, distance = 1, blurScale = 1f), 1e-5f)
        assertEquals(0f, lyricRowBlurDp(selected = false, browsing = false, lowMotion = false, distance = 1, blurScale = 0f), 1e-5f)

        // 紧邻下一句（distance = 1）在默认倍率下具备清晰可见的柔和景深模糊，且随距离递增
        val nextLine = lyricRowBlurDp(selected = false, browsing = false, lowMotion = false, distance = 1, blurScale = 1f)
        val secondLine = lyricRowBlurDp(selected = false, browsing = false, lowMotion = false, distance = 2, blurScale = 1f)
        val farLine = lyricRowBlurDp(selected = false, browsing = false, lowMotion = false, distance = 4, blurScale = 1f)
        assertTrue("下一句应有可见模糊: $nextLine", nextLine >= 0.8f)
        assertTrue("模糊应随距离递增: $nextLine < $secondLine < $farLine", nextLine < secondLine && secondLine < farLine)
        assertTrue("高倍率下不应超过上限 4.5dp", lyricRowBlurDp(false, false, false, 4, 1.5f) <= 4.5f)
    }
}
