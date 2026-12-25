package com.nckik.music.audio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayPauseIntentTest {
    @Test
    fun repeatedPlayPreservesSeekButCanReversePause() {
        val intent = ManualFadeIntent()
        assertTrue(intent.keepTransitionOnPlay(ready = true, active = true))
        assertFalse(intent.keepTransitionOnPlay(ready = false, active = true))
        assertFalse(intent.keepTransitionOnPlay(ready = true, active = false))
        intent.beginPause()
        assertFalse(intent.keepTransitionOnPlay(ready = true, active = true))
    }

    @Test
    fun playFadePrepReportsPlayWhenReadyTrueBeforeUnderlyingPlay() {
        val intent = ManualFadeIntent()
        assertFalse(intent.effectivePlayWhenReady(actual = false))

        // 模拟 controls.play() 在 player.play() 之前执行 applyVolume() 触发 MediaSession 快照。
        intent.beginPlay()
        assertTrue(intent.effectivePlayWhenReady(actual = false))
        assertFalse(intent.effectiveIsPlaying(actual = false))

        // 进入 player.play() 前清除临时覆盖，交由底层真实状态接管（如焦点被拒时真实回退 false）。
        intent.clear()
        assertTrue(intent.effectivePlayWhenReady(actual = true))
        assertFalse(intent.effectivePlayWhenReady(actual = false))
    }

    @Test
    fun pauseFadeOutReportsPausedStateThroughoutRampAndSupportsReversal() {
        val intent = ManualFadeIntent()
        assertTrue(intent.effectivePlayWhenReady(actual = true))
        assertTrue(intent.effectiveIsPlaying(actual = true))

        // 模拟 controls.pause() 90ms 淡出期间 rampOutput() 持续改音量触发快照。
        intent.beginPause()
        assertTrue(intent.isPendingPause)
        assertFalse(intent.effectivePlayWhenReady(actual = true))
        assertFalse(intent.effectiveIsPlaying(actual = true))

        // 淡出中途用户快速反手点播放：切换为 play 意图且旧 pause 清理不得误清。
        intent.beginPlay()
        assertFalse(intent.isPendingPause)
        intent.clearIfPause()
        assertTrue(intent.effectivePlayWhenReady(actual = false))

        intent.clear()
        assertTrue(intent.effectivePlayWhenReady(actual = true))
        assertTrue(intent.effectiveIsPlaying(actual = true))
    }

    @Test
    fun pauseCompletionHandsOffCleanlyToUnderlyingPausedState() {
        val intent = ManualFadeIntent()
        intent.beginPause()
        assertFalse(intent.effectivePlayWhenReady(actual = true))

        intent.clearIfPause()
        assertFalse(intent.isPendingPause)
        assertFalse(intent.effectivePlayWhenReady(actual = false))
        assertFalse(intent.effectiveIsPlaying(actual = false))
    }
}
