package com.nckik.music.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.nckik.music.core.CustomTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NckikUiTokensTest {
    private val theme = NckikUiTokens(
        base = Color.Black, fg = Color.White, ctl = Color.White, panel = Color.DarkGray,
        veilA = Color.Black, veilB = Color.Black, ac = Color.Cyan, acInk = Color.Cyan,
        acA1 = .34f, acA2 = .18f, isDark = true, radiusDp = 14.dp, coverRadiusDp = 17.5.dp,
        blurScale = 1f, fontScale = 1f, customTheme = CustomTheme(),
    )

    private fun radii(radius: Float) = with(theme.copy(radiusDp = radius.dp)) {
        listOf(badgeRadiusDp, thumbRadiusDp, controlRadiusDp, cardRadiusDp, sheetRadiusDp)
    }

    @Test
    fun unknownMaterialUsesFrosted() {
        for (id in listOf(null, "", "unknown", "frosted")) assertEquals(GlassStyle.Frosted, GlassStyle.fromId(id))
        assertEquals(GlassStyle.Liquid, GlassStyle.fromId("liquid"))
        assertEquals(GlassStyle.Frosted, theme.glassStyle)
    }

    @Test
    fun materialPalettesKeepFrostedValuesAndIncreaseLiquidContrastInLowMotion() {
        for (dark in listOf(true, false)) {
            val normal = if (dark) theme else theme.copy(isDark = false, fg = Color.Black, panel = Color.White)
            for (lowMotion in listOf(true, false)) {
                val frost = normal.copy(lowMotion = lowMotion)
                assertEquals(frost.panel.copy(alpha = if (dark) .78f else .84f), frost.glassSheet)
                assertEquals(Color.White.copy(alpha = if (dark) .075f else .58f), frost.glassCard)
                assertEquals(Color.White.copy(alpha = if (dark) .12f else .76f), frost.glassCardStrong)
                assertEquals(Color.White.copy(alpha = if (dark) .18f else .82f), frost.glassBorderTop)
                assertEquals(frost.fg.copy(alpha = if (dark) .05f else .10f), frost.glassBorderBottom)
                assertEquals(Color.Black.copy(alpha = if (dark) .42f else .24f), frost.glassScrim)

                val liquid = frost.copy(glassStyle = GlassStyle.Liquid)
                assertTrue(liquid.isLiquidGlass)
                assertTrue(liquid.glassBorderTop.alpha > frost.glassBorderTop.alpha)
                assertTrue(liquid.glassCard.alpha < liquid.glassCardStrong.alpha)
                assertTrue(liquid.glassSheet.alpha < frost.glassSheet.alpha)
                if (lowMotion) {
                    val moving = liquid.copy(lowMotion = false)
                    assertTrue(liquid.glassSheet.alpha > moving.glassSheet.alpha)
                    assertTrue(liquid.glassCard.alpha > moving.glassCard.alpha)
                    assertTrue(liquid.glassCardStrong.alpha > moving.glassCardStrong.alpha)
                } else {
                    assertEquals(liquid.panel.copy(alpha = if (dark) .58f else .66f), liquid.glassSheet)
                    assertEquals(Color.White.copy(alpha = if (dark) .06f else .40f), liquid.glassCard)
                    assertEquals(Color.White.copy(alpha = if (dark) .11f else .56f), liquid.glassCardStrong)
                }
            }
        }
    }

    @Test
    fun radiusLimitsAndDefault() {
        assertEquals(listOf(4.dp, 6.dp, 8.dp, 10.dp, 18.dp), radii(6f))
        assertEquals(listOf(8.dp, 14.dp, 20.dp, 24.dp, 30.dp), radii(22f))
        val defaults = radii(14f)
        listOf(5.6f, 9.1f, 14f, 16f, 24f).forEachIndexed { index, expected ->
            assertEquals(expected, defaults[index].value, .001f)
        }
    }

    @Test
    fun radiiStayOrderedAndNeverShrink() {
        var previous = radii(6f)
        for (step in 60..220) {
            val current = radii(step / 10f)
            val (badge, thumb, control, card, sheet) = current
            assertTrue(badge < thumb && thumb <= control && control <= card && card <= sheet)
            assertTrue(previous.zip(current).all { (before, after) -> before <= after })
            previous = current
        }
    }

    @Test
    fun glassPaletteFollowsThemeMode() {
        val day = theme.copy(isDark = false, fg = Color.Black, panel = Color.White)
        assertEquals(theme.panel.copy(alpha = .78f), theme.glassSheet)
        assertEquals(day.panel.copy(alpha = .84f), day.glassSheet)
        for (tokens in listOf(theme, day)) {
            assertTrue(tokens.glassCard.alpha < tokens.glassCardStrong.alpha)
            assertTrue(tokens.glassBorderTop.alpha > tokens.glassBorderBottom.alpha)
        }
        assertTrue(day.glassScrim.alpha < theme.glassScrim.alpha)
    }
}
