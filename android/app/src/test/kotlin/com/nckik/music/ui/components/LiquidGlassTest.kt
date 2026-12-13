package com.nckik.music.ui.components

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertTrue
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class LiquidGlassTest {
    @Test
    fun cornersAreClockwiseAndBoundedByShortSide() {
        fun corners(rtl: Boolean) = liquidRadii(80f, 24f, 15f, -1f, 3f, 7f, rtl)
        assertArrayEquals(floatArrayOf(12f, 0f, 3f, 7f), corners(false), 0f)
        assertArrayEquals(floatArrayOf(0f, 12f, 7f, 3f), corners(true), 0f)
        assertArrayEquals(FloatArray(4), liquidRadii(0f, 52f, 6f, 6f, 6f, Float.NaN, false), 0f)
    }

    @Test
    fun vibrancyPreservesNeutralsAndAlpha() {
        val matrix = vibrancyMatrix()
        assertEquals(20, matrix.size)
        assertEquals(1.34628f, matrix[0], .00001f)
        assertEquals(-.3146f, matrix[1], .00001f)
        assertEquals(-.03168f, matrix[2], .00001f)
        for (i in listOf(0, 5, 10)) {
            assertEquals(1f, matrix[i] + matrix[i + 1] + matrix[i + 2], .00001f)
            assertEquals(0f, matrix[i + 3], 0f)
            assertEquals(3.06f, matrix[i + 4], .00001f)
        }
        assertArrayEquals(floatArrayOf(0f, 0f, 0f, 1f, 0f), matrix.copyOfRange(15, 20), 0f)
    }

    @Test
    fun powerSavingAlwaysDisablesEffects() {
        for (api in 26..36) {
            assertEquals(LiquidMode.Static, liquidMode(api, true))
            val expected = when (api) {
                in 26..30 -> LiquidMode.Static
                31, 32 -> LiquidMode.Blur
                else -> LiquidMode.Lens
            }
            assertEquals(expected, liquidMode(api, false))
        }
    }

    @Test
    fun lensClampsInvalidInputsAndAllowsPureRefraction() {
        assertEquals(LiquidLens(14f, 10f, .65f), liquidLens(68f, 14f, 10f, .65f))
        assertEquals(LiquidLens(5f, 5f, 1f), liquidLens(10f, 14f, 90f, 2f))
        assertEquals(LiquidLens(6f, 4f, 0f), liquidLens(24f, 6f, 4f, -1f))
        assertEquals(LiquidLens(0f, 0f, 0f), liquidLens(1f, -4f, 2f, Float.NaN))
        assertEquals(LiquidLens(0f, 0f, 0f), liquidLens(Float.NaN, 4f, Float.POSITIVE_INFINITY, 0f))
    }

    @Test
    fun specsSeparateSurfaceDepthAndOptics() {
        val frost = glassSpec(GlassLevel.Floating, false)
        val liquid = glassSpec(GlassLevel.Floating, true)
        val control = glassSpec(GlassLevel.Control, true)
        assertEquals(26.dp, frost.blur)
        assertEquals(.75.dp, frost.border)
        assertTrue(frost.shadowAlpha in .06f.. .10f)
        assertEquals(0.dp, frost.amount)
        assertEquals(4.dp, liquid.blur)
        assertTrue(liquid.height > control.height && liquid.amount > control.amount)
        assertTrue(control.amount > 0.dp && liquid.dispersion > 0f)
        assertEquals(0f, control.dispersion, 0f)
        for (style in listOf(false, true)) {
            val highlights = GlassLevel.entries.take(4).map { glassSpec(it, style).highlight }
            assertTrue(highlights.zipWithNext().all { (a, b) -> a < b })
            for (level in listOf(GlassLevel.Sheet, GlassLevel.Elevated)) {
                val spec = glassSpec(level, style)
                assertTrue(spec.windowBlurPx in if (style) 32..36 else 44..56)
                assertEquals(0.dp, spec.blur)
            }
        }
    }

    @Test
    fun onlyFloatingAndLiquidControlsMaySampleOnSupportedDevices() {
        for (level in GlassLevel.entries) for (liquid in listOf(false, true)) {
            val spec = glassSpec(level, liquid)
            val samples = level == GlassLevel.Floating || (liquid && level == GlassLevel.Control)
            for (sdk in 26..36) {
                assertEquals(LiquidMode.Static, spec.sampleMode(sdk, lowMotion = true, hasBackdrop = true))
                assertEquals(LiquidMode.Static, spec.sampleMode(sdk, lowMotion = false, hasBackdrop = false))
                val expected = when {
                    !samples || sdk < 31 -> LiquidMode.Static
                    liquid && sdk >= 33 -> LiquidMode.Lens
                    else -> LiquidMode.Blur
                }
                assertEquals(expected, spec.sampleMode(sdk, lowMotion = false, hasBackdrop = true))
                assertEquals(0, spec.windowBlur(sdk, lowMotion = true))
                val window = level == GlassLevel.Sheet || level == GlassLevel.Elevated
                assertEquals(if (window && sdk >= 31) spec.windowBlurPx else 0, spec.windowBlur(sdk, false))
            }
        }
    }
}
