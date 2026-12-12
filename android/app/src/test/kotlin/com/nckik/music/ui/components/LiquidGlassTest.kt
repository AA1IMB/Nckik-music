package com.nckik.music.ui.components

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
}
