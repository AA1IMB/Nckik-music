package com.nckik.music.ui.components

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LyricsOverlayTransitionTest {
    @Test
    fun inactiveHighlightTransitionsStrictlyMonotonicallyForAllDistances() {
        // 覆盖浏览态（0.78）、紧邻行（0.64）、中距行（0.565）与远距行（0.42 / 0.415）的 21 帧连续亮度：
        // 已唱区严格单调递减，未唱区沿 [0.56 -> inactiveAlpha] 严格单调过渡，零下探回升、零过冲闪白。
        for (inactiveAlpha in listOf(0.78f, 0.64f, 0.565f, 0.42f, 0.415f)) {
            assertEquals(0.56f, lyricUnsungAlpha(1f, 1f, inactiveAlpha), 1e-4f)
            assertEquals(1f, lyricUnsungAlpha(0f, inactiveAlpha, inactiveAlpha), 1e-4f)
            val expectIncreasing = inactiveAlpha >= 0.56f
            var prevSung = Float.MAX_VALUE
            var prevUnsung: Float? = null
            for (step in 20 downTo 0) {
                val h = step / 20f
                val rowOpacity = inactiveAlpha + (1f - inactiveAlpha) * h
                val sungBrightness = 1f * rowOpacity
                val unsungBrightness = lyricUnsungAlpha(h, rowOpacity, inactiveAlpha) * rowOpacity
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
    fun exitingLineFreezesWipeSnapshotInsteadOfSnappingFull() {
        assertEquals(8f, computeLyricWipeTarget(selected = false, textLength = 8, activeProgress = 8f, frozenProgress = 8f), 1e-4f)
        assertEquals(4.2f, computeLyricWipeTarget(selected = false, textLength = 8, activeProgress = 7.9f, frozenProgress = 4.2f), 1e-4f)
        assertEquals(5.5f, computeLyricWipeTarget(selected = true, textLength = 8, activeProgress = 5.5f, frozenProgress = 4.2f), 1e-4f)
    }
}
