package com.nckik.music.ui

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Test

class LibraryPaneTest {
    @Test fun phoneAndShortWindowsKeepSinglePage() {
        assertEquals(0.dp, libraryPaneWidth(839.dp, 900.dp, 1f))
        assertEquals(0.dp, libraryPaneWidth(1200.dp, 519.dp, 1f))
        assertEquals(360.dp, libraryPaneWidth(840.dp, 520.dp, 1f))
    }

    @Test fun fontAndPlayerReserveSpace() {
        assertEquals(390.dp, libraryPaneWidth(840.dp, 600.dp, 1.3f))
        assertEquals(0.dp, libraryPaneWidth(840.dp, 600.dp, 1.6f))
        assertEquals(0.dp, libraryPaneWidth(960.dp, 530.dp, 1.3f))
        assertEquals(480.dp, libraryPaneWidth(1600.dp, 900.dp, 1.3f))
    }

    @Test
    fun idleDeadlineFollowsLastTouchAndHoldsDuringPress() {
        val clock = StageIdleClock()
        clock.touch(0)
        clock.touch(9_900)
        assertEquals(9_900L, clock.remaining(10_000))
        clock.pressed = true
        org.junit.Assert.assertTrue(clock.remaining(25_000) > 0)
        clock.pressed = false
        clock.touch(25_000)
        assertEquals(1L, clock.remaining(34_999))
        assertEquals(0L, clock.remaining(35_000))
    }
}
