package com.nckik.music.audio

import com.nckik.music.core.PlaybackFade
import kotlinx.coroutines.flow.MutableStateFlow

data class SleepTimerState(
    val active: Boolean = false,
    val stopAfterCurrentTrack: Boolean = false,
    val remainingSec: Int = 0,
    val totalMinutes: Int = 0,
)

internal class ServiceSleepTimer(
    private val state: MutableStateFlow<SleepTimerState>,
    private val gain: (Double) -> Unit,
    private val pause: () -> Unit,
) {
    private var deadline = 0L

    fun start(minutes: Int, now: Long) {
        require(minutes in 0..240)
        cancel()
        if (minutes == 0) return
        deadline = now + minutes * 60000L
        state.value = SleepTimerState(true, remainingSec = minutes * 60, totalMinutes = minutes)
    }

    fun boundary() {
        cancel()
        state.value = SleepTimerState(true, stopAfterCurrentTrack = true)
    }

    fun extend(now: Long) {
        if (deadline == 0L) return
        deadline += 600000L
        state.value = state.value.copy(totalMinutes = state.value.totalMinutes + 10)
        tick(now)
    }

    fun tick(now: Long) {
        if (deadline == 0L) return
        val left = deadline - now
        if (left <= 0) {
            pause()
            cancel()
            return
        }
        gain(PlaybackFade.sleepFadeGain(left / 1000.0, 15.0))
        val seconds = ((left + 999) / 1000).toInt()
        if (seconds != state.value.remainingSec) state.value = state.value.copy(remainingSec = seconds)
    }

    fun cancel() {
        deadline = 0L
        gain(1.0)
        state.value = SleepTimerState()
    }
}
