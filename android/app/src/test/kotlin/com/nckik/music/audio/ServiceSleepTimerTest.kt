package com.nckik.music.audio

import org.junit.Assert.*
import org.junit.Test
import kotlinx.coroutines.flow.MutableStateFlow

class ServiceSleepTimerTest {
    private val state = MutableStateFlow(SleepTimerState())
    private var gain = 1.0
    private var pauses = 0
    private val timer = ServiceSleepTimer(state, { gain = it }, { pauses++ })

    @Test fun customAndExtendDuringFade() {
        timer.start(73, 50)
        assertEquals(4380, state.value.remainingSec)
        val end = 4380050L
        timer.tick(end - 15000)
        assertEquals(1.0, gain, 0.0)
        timer.tick(end - 7500)
        assertEquals(kotlin.math.sqrt(.5), gain, 1e-8)
        timer.extend(end - 7500)
        assertEquals(608, state.value.remainingSec)
        assertEquals(1.0, gain, 0.0)
        timer.tick(end + 599900)
        assertTrue(gain < .02)
        timer.tick(end + 600000)
        timer.tick(end + 700000)
        assertEquals(1, pauses)
        assertFalse(state.value.active)
        assertEquals(1.0, gain, 0.0)
    }

    @Test fun cancelAndBoundaryDisarmDeadline() {
        timer.start(1, 0)
        timer.tick(59999)
        timer.cancel()
        assertEquals(1.0, gain, 0.0)
        timer.start(240, 0)
        timer.boundary()
        timer.tick(15000000)
        assertTrue(state.value.stopAfterCurrentTrack)
        assertEquals(0, pauses)
        assertTrue(runCatching { timer.start(241, 0) }.isFailure)
    }
}
