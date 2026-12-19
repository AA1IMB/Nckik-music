package com.nckik.music.audio

import com.nckik.music.core.Lyrics
import com.nckik.music.data.LyricLine
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DesktopLyricStateTest {
    private val plain = listOf(
        LyricLine(2.0, "第一句", tr = "译文"),
        LyricLine(6.0, "第二句", tr = "   "),
        LyricLine(8.0, "末句"),
    )
    private val timed = Lyrics.buildLyrics(
        Lyrics.Source(yrc = "[0,2000](0,500,0)你(1000,1000,0)好\n[6500,1000](6500,1000,0)再见"),
    )

    @Test
    fun defaultColorsAndBackgroundAlsoApplyToMissingFields() {
        for (config in listOf(DesktopLyricConfig(), Json.decodeFromString<DesktopLyricConfig>("{}"))) {
            assertEquals(0f, config.bgAlpha, 0f)
            assertEquals("", config.sungColor)
            assertEquals("", config.unsungColor)
        }
    }

    @Test
    fun colorsRequireExactlySixHexDigitsAndUseOpaqueRgb() {
        for (raw in listOf("ff6699", "#FF6699", "  #fF6699\n", " FF6699 ")) {
            assertEquals("#FF6699", normalizeDesktopLyricHex(raw))
            assertEquals(0xFFFF6699.toInt(), desktopLyricArgb(raw))
        }
        assertEquals(0xFF000001.toInt(), desktopLyricArgb("#000001"))
        for (raw in listOf(null, "", "  ", "#", "#fff", "12345", "#1234567", "FFFFFFFF", "##ABCDEF",
            "0x123456", "AB CDEF", "GGCCDD", "+12345", "１２３４５６")) {
            assertEquals("", normalizeDesktopLyricHex(raw))
            assertNull(desktopLyricArgb(raw))
        }
        for ((hex, _) in sungColorPresets + unsungColorPresets) {
            assertEquals(hex, normalizeDesktopLyricHex(hex))
        }
    }

    @Test
    fun configNormalizesBothColorsIndependentlyAndShadowsIgnoreAlpha() {
        val config = DesktopLyricConfig(sungColor = " 5ac8fa", unsungColor = "#1c1F26 ").normalized()
        assertEquals("#5AC8FA", config.sungColor)
        assertEquals("#1C1F26", config.unsungColor)
        assertEquals(config.copy(sungColor = ""), config.copy(sungColor = "invalid").normalized())
        assertEquals(config.copy(unsungColor = ""), config.copy(unsungColor = "#123").normalized())
        assertEquals(0xE6000000.toInt(), desktopLyricShadow(0xB8FFFFFF.toInt()))
        assertEquals(0xE6000000.toInt(), desktopLyricShadow(0xFF5AC8FA.toInt()))
        assertEquals(0xD8FFFFFF.toInt(), desktopLyricShadow(0xC71C1F26.toInt()))
    }

    @Test
    fun onlyTheDefaultHighlightUsesThemeBrightening() {
        val theme = 0xFF88E5FF.toInt()
        val defaults = DesktopLyricConfig().resolveDesktopLyricColors { theme }
        assertEquals(DesktopLyricColors(theme, 0xB8FFFFFF.toInt(), 0xDEFFFFFF.toInt()), defaults)
        val custom = DesktopLyricConfig(sungColor = "#010203", unsungColor = "#1C1F26")
        val colors = custom.resolveDesktopLyricColors { error("自定义高亮色不应调用主题提亮") }
        assertEquals(0xFF010203.toInt(), colors.sung)
        assertEquals(0xC71C1F26.toInt(), colors.unsung)
        assertEquals(0xE61C1F26.toInt(), colors.secondary)
        assertEquals(colors.copy(sung = theme), custom.copy(sungColor = "").resolveDesktopLyricColors { theme })
    }

    @Test
    fun bothRowsStayCenteredAndKeepTheirYWhenControlsAreHidden() {
        for (width in listOf(720, 1081)) {
            for (secondary in listOf(null, 36f)) {
                val open = DesktopLyricLayout(width, 2f, 48f, secondary, locked = false)
                val locked = DesktopLyricLayout(width, 2f, 48f, secondary, locked = true)
                assertEquals(if (secondary == null) 88 else 128, open.lyricHeight)
                assertEquals(open.lyricHeight, locked.lyricHeight)
                assertEquals(width - 64f, open.textWidth, 0f)
                assertEquals(open.textWidth, locked.textWidth, 0f)
                assertEquals(32f, open.textLeft, 0f)
                assertEquals(open.textLeft, locked.textLeft, 0f)
                for (measured in listOf(42.5f, 320f, open.textWidth)) {
                    val x = open.centeredTextX(measured)
                    assertEquals(width * .5f, x + measured * .5f, 0f)
                    assertEquals(x, locked.centeredTextX(measured), 0f)
                }
                assertEquals(76, open.controlAreaHeight)
                assertEquals(0, locked.controlAreaHeight)
                assertEquals(locked.lyricHeight, locked.windowHeight)
                assertEquals(open.lyricHeight + 76, open.windowHeight)
                assertEquals(open.lyricHeight + 12, open.buttonTop)
                assertEquals(open.windowHeight, open.buttonTop + open.buttonHeight)
                assertEquals(open.closeLeft, open.lockLeft + open.buttonWidth)
                assertEquals(width / 2f, (open.lockLeft + open.closeLeft + open.buttonWidth) / 2f, .5f)
                assertEquals(open.windowHeight, open.positioningHeight)
                val y = fractionToYPx(.88f, 1920, open.positioningHeight)
                val saved = yPxToFraction(y, 1920, open.positioningHeight)
                assertEquals(y, fractionToYPx(saved, 1920, locked.positioningHeight))
            }
        }
    }

    @Test
    fun configClampsNumericFieldsAndRoundTrips() {
        val config = DesktopLyricConfig(enabled = true, locked = true, showTranslation = false, twoLine = false)
        assertEquals(config.copy(yFraction = 0.04f, fontScale = 0.8f, bgAlpha = 0f),
            config.copy(yFraction = -1f, fontScale = 0f, bgAlpha = -1f).normalized())
        assertEquals(config.copy(yFraction = 0.88f, fontScale = 1.5f, bgAlpha = 0.9f),
            config.copy(yFraction = 1f, fontScale = 2f, bgAlpha = 1f).normalized())
        assertEquals(config, config.normalized())
        assertEquals(config, config.copy(yFraction = Float.NaN, fontScale = Float.NaN, bgAlpha = Float.NaN).normalized())
        assertEquals(config, Json.decodeFromString<DesktopLyricConfig>(Json.encodeToString(config)))
        assertEquals(DesktopLyricConfig(), Json.decodeFromString<DesktopLyricConfig>("{}"))
    }

    @Test
    fun offsetUsesDesktopRoundingAndFixedTenths() {
        assertEquals(0.3, normalizeLyricOffsetSec(0.26), 0.0)
        assertEquals(-1.2, normalizeLyricOffsetSec(-1.24), 0.0)
        assertEquals(0.1, normalizeLyricOffsetSec(0.05), 0.0)
        assertEquals(0.0, normalizeLyricOffsetSec(-0.05), 0.0)
        assertEquals(-1.2, normalizeLyricOffsetSec(-1.25), 0.0)
        assertEquals(-0.1, normalizeLyricOffsetSec(-0.0501), 0.0)
        assertEquals("+0.3s", formatLyricOffsetLabel(0.1 + 0.2))
        assertEquals("-1.2s", formatLyricOffsetLabel(-1.19))
        assertEquals("+1.0s", formatLyricOffsetLabel(1.0))
    }

    @Test
    fun offsetLimitsAndInvalidValues() {
        for (value in listOf(15.0, 15.1, Double.MAX_VALUE)) {
            assertEquals(15.0, normalizeLyricOffsetSec(value), 0.0)
            assertEquals(-15.0, normalizeLyricOffsetSec(-value), 0.0)
            assertEquals("+15.0s", formatLyricOffsetLabel(value))
            assertEquals("-15.0s", formatLyricOffsetLabel(-value))
        }
        for (value in listOf(-0.0, 0.04999, -0.04999, Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY)) {
            assertEquals(0.0, normalizeLyricOffsetSec(value), 0.0)
            assertEquals("0.0s", formatLyricOffsetLabel(value))
        }
    }

    @Test
    fun emptyLyricsRequireANonBlankTitle() {
        assertNull(resolveDesktopLyricSnapshot(emptyList(), 0.0, 0.0, 20.0))
        assertNull(resolveDesktopLyricSnapshot(emptyList(), 0.0, 0.0, 20.0, fallbackTitle = "  "))
        assertEquals(DesktopLyricSnapshot("曲名", null, 1f, -1),
            resolveDesktopLyricSnapshot(emptyList(), 2.5, 0.0, 20.0, fallbackTitle = "曲名"))
    }

    @Test
    fun introUsesClipStartAndEndsExactlyAtTheFirstLine() {
        val lines = listOf(LyricLine(16.5, "开唱"))
        fun at(time: Double, twoLine: Boolean = true) =
            resolveDesktopLyricSnapshot(lines, time, 12.0, 10.0, twoLine = twoLine)!!
        assertEquals(DesktopLyricSnapshot("…", "开唱", 0.5f, -1, true), at(14.0))
        assertNull(at(14.0, twoLine = false).secondaryText)
        assertTrue(at(16.49).isInterlude)
        assertEquals(DesktopLyricSnapshot("开唱", null, 0f, 0), at(16.5))
        val preview = resolveDesktopLyricSnapshot(lines, 13.5, 13.5, 10.0)!!
        assertFalse(preview.isInterlude)
        assertEquals("开唱", preview.primaryText)
        assertEquals(0f, preview.primaryProgress, 0f)
    }

    @Test
    fun gapStartsAfterLastCharacterAndPreviewsNextLine() {
        fun at(time: Double, twoLine: Boolean = true) =
            resolveDesktopLyricSnapshot(timed, time, 0.0, 10.0, twoLine = twoLine)!!
        assertFalse(at(1.99).isInterlude)
        assertEquals(DesktopLyricSnapshot("…", "再见", 0f, 0, true), at(2.0))
        assertEquals(DesktopLyricSnapshot("…", null, 0.5f, 0, true), at(4.0, twoLine = false))
        assertTrue(at(6.49).isInterlude)
        assertEquals(DesktopLyricSnapshot("再见", null, 0f, 1), at(6.5))
    }

    @Test
    fun exactlyThreeSecondsIsNotAnInterlude() {
        val lines = Lyrics.buildLyrics(Lyrics.Source(yrc = "[0,1000](0,1000,0)一\n[4000,1000](4000,1000,0)二"))
        assertEquals(DesktopLyricSnapshot("一", "二", 1f, 0), resolveDesktopLyricSnapshot(lines, 2.0, 0.0, 8.0))
    }

    @Test
    fun yrcFollowsUnequalCharacterDurationsAndHoldsDuringPauses() {
        fun progress(time: Double) = resolveDesktopLyricSnapshot(timed, time, 0.0, 10.0)!!.primaryProgress
        assertEquals(0.25f, progress(0.25), 0f)
        assertEquals(0.5f, progress(0.75), 0f)
        assertEquals(0.75f, progress(1.5), 0f)
        assertEquals(1f, progress(9.0), 0f)
    }

    @Test
    fun plainLrcUsesNextTimestampOrAbsoluteClipEnd() {
        fun at(time: Double) = resolveDesktopLyricSnapshot(plain, time, 2.0, 10.0)!!
        assertEquals(DesktopLyricSnapshot("第一句", "译文", 0.5f, 0), at(4.0))
        assertEquals(DesktopLyricSnapshot("第二句", "末句", 0f, 1), at(5.98))
        assertEquals(DesktopLyricSnapshot("末句", null, 0.5f, 2), at(10.0))
        assertEquals(1f, at(20.0).primaryProgress, 0f)
        assertEquals(0f, resolveDesktopLyricSnapshot(plain, 8.0, 0.0, 8.0)!!.primaryProgress, 0f)
        assertEquals(0f, resolveDesktopLyricSnapshot(plain, 8.2, 0.0, 0.0)!!.primaryProgress, 0f)
    }

    @Test
    fun lateDurationChangesCannotReverseAnOngoingLine() {
        val first = resolveDesktopLyricSnapshot(plain, 10.0, 0.0, 12.0)!!
        val later = resolveDesktopLyricSnapshot(plain, 10.1, 0.0, 16.0)!!
        assertTrue(later.primaryProgress < first.primaryProgress)
        assertEquals(first, later.keepLineProgress(first))
        val translated = later.copy(secondaryText = "新译文")
        assertEquals(first.copy(secondaryText = "新译文"), translated.keepLineProgress(first))
        assertEquals(later, later.keepLineProgress(null))
    }

    @Test
    fun newLineGapAndBackwardSeekResetProgressEvenWhenTextRepeats() {
        val line = DesktopLyricSnapshot("重复句", null, 0.9f, 2)
        val repeated = line.copy(primaryProgress = 0.1f, activeLineIndex = 3)
        val gap = line.copy(primaryText = "…", primaryProgress = 0f, isInterlude = true)
        assertEquals(repeated, repeated.keepLineProgress(line))
        assertEquals(gap, gap.keepLineProgress(line))
        assertEquals(line.copy(primaryProgress = 0.1f), line.copy(primaryProgress = 0.1f).keepLineProgress(null))
        assertEquals(10.0, stablePlaybackPositionSec(10.0, 9.8, playing = true), 0.0)
        assertEquals(9.65, stablePlaybackPositionSec(10.0, 9.65, playing = true), 0.0)
        assertEquals(9.8, stablePlaybackPositionSec(10.0, 9.8, playing = false), 0.0)
    }

    @Test
    fun offsetsAdvanceOrDelayLineSelectionAndProgress() {
        fun at(time: Double, offset: Double) = resolveDesktopLyricSnapshot(plain, time, 0.0, 10.0, offset)!!
        assertEquals(0, at(5.8, 0.0).activeLineIndex)
        assertEquals(1, at(5.8, 0.26).activeLineIndex)
        assertEquals(0.05f, at(5.8, 0.26).primaryProgress, 1e-6f)
        assertEquals(0, at(6.1, -0.26).activeLineIndex)
        assertEquals(0.95f, at(6.1, -0.26).primaryProgress, 1e-6f)
        assertTrue(resolveDesktopLyricSnapshot(timed, 1.9, 0.0, 10.0, 0.2)!!.isInterlude)
    }

    @Test
    fun translationHasPriorityAndTwoLineOnlyControlsPreview() {
        fun secondary(translate: Boolean, preview: Boolean) =
            resolveDesktopLyricSnapshot(plain, 3.0, 0.0, 10.0, showTranslation = translate, twoLine = preview)!!.secondaryText
        assertEquals("译文", secondary(true, true))
        assertEquals("译文", secondary(true, false))
        assertEquals("第二句", secondary(false, true))
        assertNull(secondary(false, false))
        assertEquals("末句", resolveDesktopLyricSnapshot(plain, 7.0, 0.0, 10.0)!!.secondaryText)
    }

    @Test
    fun yUsesAvailableHeightAndRoundTripsToThePixel() {
        assertEquals(0, clampOverlayY(-20, 1000, 100))
        assertEquals(900, clampOverlayY(1100, 1000, 100))
        assertEquals(0f, yPxToFraction(-30, 1000, 100), 0f)
        assertEquals(1f, yPxToFraction(975, 1000, 100), 0f)
        assertEquals(0, fractionToYPx(-1f, 1000, 100))
        assertEquals(900, fractionToYPx(2f, 1000, 100))
        assertEquals(126, fractionToYPx(0.14f, 1000, 100))
        for (y in 0..1703) {
            assertEquals(y, fractionToYPx(yPxToFraction(y, 1920, 217), 1920, 217))
        }
    }

    @Test
    fun noTravelWhenViewFillsOrExceedsScreen() {
        for (screen in listOf(-1, 0, 90, 100)) {
            assertEquals(0, clampOverlayY(30, screen, 100))
            assertEquals(0f, yPxToFraction(30, screen, 100), 0f)
            assertEquals(0, fractionToYPx(0.75f, screen, 100))
        }
        assertEquals(0, fractionToYPx(Float.NaN, 1000, 100))
    }
}
