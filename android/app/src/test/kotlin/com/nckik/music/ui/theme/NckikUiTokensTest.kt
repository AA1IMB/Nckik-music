package com.nckik.music.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nckik.music.core.CustomTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NckikUiTokensTest {
    private val theme = NckikUiTokens(
        base = Color.Black, fg = Color.White, ctl = Color.White, panel = Color.DarkGray,
        veilA = Color.Black, veilB = Color.Black, ac = Color.Cyan, acInk = Color.Cyan,
        acA1 = .34f, acA2 = .18f, isDark = true, radiusDp = 14.dp,
        blurScale = 1f, fontScale = 1f, customTheme = CustomTheme(),
    )

    @Test
    fun miniPlayerUsesConcentricInsetsAndReservesBothControls() {
        with(MiniPlayerMetrics) {
            assertEquals(9.dp, inset)
            assertEquals(height, cover + inset * 2)
            assertEquals(19.dp, theme.concentricRadius(theme.miniPlayerRadiusDp, inset))
            assertTrue(sourceHeight - NckikSpacing.xxs * 2 >= 48.dp)
            assertEquals(12.dp, safeGap)
            assertEquals(142.dp, stackHeight)
            assertTrue(progress * 2 < inset)
        }
    }

    private fun radii(radius: Float) = with(theme.copy(radiusDp = radius.dp)) {
        listOf(badgeRadiusDp, thumbRadiusDp, controlRadiusDp, cardRadiusDp, searchRadiusDp,
            coverRadiusDp, miniPlayerRadiusDp, dialogRadiusDp, sheetRadiusDp)
    }

    @Test
    fun unknownMaterialUsesFrosted() {
        for (id in listOf(null, "", "unknown", "frosted")) assertEquals(GlassStyle.Frosted, GlassStyle.fromId(id))
        assertEquals(GlassStyle.Liquid, GlassStyle.fromId("liquid"))
        assertEquals(GlassStyle.Frosted, theme.glassStyle)
    }

    @Test
    fun radiusLimitsAndDefault() {
        assertEquals(listOf(4, 6, 8, 10, 12, 12, 16, 18, 20).map { it.dp }, radii(6f))
        assertEquals(listOf(6, 10, 16, 20, 20, 24, 28, 28, 32).map { it.dp }, radii(14f))
        assertEquals(listOf(9, 15, 22, 26, 28, 30, 34, 34, 38).map { it.dp }, radii(22f))
        assertEquals(radii(6f), radii(-10f))
        assertEquals(radii(22f), radii(42f))
    }

    @Test
    fun radiiStayOrderedAndNeverShrink() {
        var previous = radii(6f)
        for (step in 61..220) {
            val current = radii(step / 10f)
            assertTrue(current.zipWithNext().all { (inner, outer) -> inner <= outer })
            assertTrue(previous.zip(current).all { (before, after) -> before < after })
            previous = current
        }
    }

    @Test
    fun concentricCornersRespectBothLimits() {
        with(theme) {
            assertEquals(20.dp, concentricRadius(28.dp, 8.dp))
            assertEquals(28.dp, concentricRadius(28.dp, 0.dp))
            assertEquals(28.dp, concentricRadius(28.dp, (-4).dp))
            assertEquals(badgeRadiusDp, concentricRadius(28.dp, 40.dp))
            assertEquals(2.dp, concentricRadius(2.dp, 40.dp))
            assertEquals(0.dp, concentricRadius(0.dp, 1.dp))
            assertEquals(cardShape, concentricShape(miniPlayerRadiusDp, NckikSpacing.xs))
        }
    }

    @Test
    fun palettesKeepDepthTintAndIncreaseContrastInLowMotion() {
        val day = theme.copy(isDark = false, fg = Color.Black, panel = Color.White)
        assertTrue(day.glassScrim.alpha < theme.glassScrim.alpha)
        for (normal in listOf(theme, day)) {
            val liquid = normal.copy(glassStyle = GlassStyle.Liquid)
            assertEquals(if (normal.isDark) .20f else .36f, liquid.glassFloating.alpha, .003f)
            assertTrue(liquid.glassBorderTop.alpha > normal.glassBorderTop.alpha)
            assertTrue(liquid.copy(liquidLevel = 100).glassSheet.alpha < liquid.glassSheet.alpha)
            assertTrue(liquid.copy(liquidLevel = 0).glassSheet.alpha > liquid.glassSheet.alpha)
            assertEquals(normal.glassSheet, normal.copy(liquidLevel = 100).glassSheet)
            assertTrue(liquid.glassFloating.alpha < normal.glassFloating.alpha)
            for (tokens in listOf(normal, liquid)) {
                fun colors(t: NckikUiTokens) = with(t) {
                    listOf(glassCard, glassCardStrong, glassFloating, glassSheet, glassElevated)
                }
                val moving = colors(tokens)
                val still = colors(tokens.copy(lowMotion = true))
                assertTrue(tokens.copy(lowMotion = true).glassFloating.alpha >= .83f)
                assertTrue(moving.zip(still).all { (a, b) -> a.alpha < b.alpha })
                assertTrue(moving.zip(colors(tokens.copy(ac = Color.Red))).all { (a, b) -> a != b })
                for (palette in listOf(moving, still)) {
                    assertTrue(palette.zipWithNext().all { (a, b) -> a.alpha < b.alpha })
                }
                assertTrue(tokens.glassBorderTop.alpha > tokens.glassBorderBottom.alpha)
                assertTrue(tokens.badgeFill.alpha < tokens.glassCardStrong.alpha)
            }
        }
    }

    @Test
    fun selectedTextKeepsContrastOnNeutralPanels() {
        val gray = Color(0xFF696973)
        val dark = Color(0xFF19191D)
        val light = Color(0xFFF3F3F7)
        val night = glassInk(gray, Color.White, dark)
        val day = glassInk(gray, Color.Black, light)
        assertTrue((night.luminance() + .05f) / (dark.luminance() + .05f) >= 8f)
        assertTrue((light.luminance() + .05f) / (day.luminance() + .05f) >= 8f)
        assertEquals(Color.Cyan, glassInk(Color.Cyan, Color.White, dark))
    }

    @Test
    fun typographyScalesChineseLineHeightsWithText() {
        for (scale in listOf(.85f, 1f, 1.25f)) {
            with(systemTypography(scale)) {
                val styles = listOf(headlineLarge, headlineSmall, titleLarge, titleMedium, titleSmall,
                    bodyMedium, bodySmall, labelLarge, labelMedium, labelSmall)
                assertEquals(listOf(32, 22, 22, 16, 15, 14, 13, 14, 12, 11).map { it.sp * scale },
                    styles.map { it.fontSize })
                assertEquals(listOf(38, 28, 28, 22, 20, 20, 18, 18, 16, 14).map { it.sp * scale },
                    styles.map { it.lineHeight })
                assertEquals(listOf(700, 600, 700, 600, 500, 400, 400, 500, 500, 500).map { FontWeight(it) },
                    styles.map { it.fontWeight })
            }
        }
    }
}
