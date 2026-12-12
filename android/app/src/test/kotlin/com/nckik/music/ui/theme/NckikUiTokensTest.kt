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
