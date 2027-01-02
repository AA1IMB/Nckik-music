package com.nckik.music.audio

import androidx.media3.common.Player
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayPauseIntentTest {
    // 只记录本组测试涉及的播放器调用，模拟底层 stop 本身不会重置播放意图。
    private class Recorder(var state: Int, var ready: Boolean, val count: Int = 1) {
        val calls = mutableListOf<String>()
        val player = Proxy.newProxyInstance(Player::class.java.classLoader, arrayOf(Player::class.java)) { _, method, _ ->
            when (method.name) {
                "getPlaybackState" -> state
                "getPlayWhenReady" -> ready
                "getMediaItemCount" -> count
                else -> {
                    calls += method.name
                    when (method.name) {
                        "play" -> ready = true
                        "pause" -> ready = false
                        "stop" -> state = Player.STATE_IDLE
                        "prepare", "seekToDefaultPosition" -> state = Player.STATE_BUFFERING
                        else -> error("未预期的播放器调用 ${method.name}")
                    }
                    null
                }
            }
        } as Player
    }

    @Test fun activeIntentOnlyAppliesToReadyAndBuffering() {
        for (state in listOf(Player.STATE_IDLE, Player.STATE_ENDED, Player.STATE_BUFFERING, Player.STATE_READY)) {
            assertFalse(effectivePlayWhenReady(false, state))
            assertEquals(state == Player.STATE_BUFFERING || state == Player.STATE_READY,
                effectivePlayWhenReady(true, state))
        }
    }

    @Test fun widgetPreparesOrRewindsWithOnePress() {
        fun toggle(state: Int, ready: Boolean, count: Int = 1): List<String> {
            val recorder = Recorder(state, ready, count)
            recorder.player.toggleWidgetPlayback()
            return recorder.calls
        }
        for (ready in listOf(true, false)) {
            assertEquals(listOf("prepare", "play"), toggle(Player.STATE_IDLE, ready))
            assertEquals(listOf("seekToDefaultPosition", "play"), toggle(Player.STATE_ENDED, ready))
        }
        for (state in listOf(Player.STATE_BUFFERING, Player.STATE_READY)) {
            assertEquals(listOf("pause"), toggle(state, true))
            assertEquals(listOf("play"), toggle(state, false))
        }
        assertTrue(toggle(Player.STATE_IDLE, false, 0).isEmpty())
    }

    @Test fun stopCancelsGapAndFadeBeforeClearingRawIntent() {
        for (pausing in listOf(false, true)) {
            val recorder = Recorder(Player.STATE_READY, true)
            val fade = ManualFadeIntent()
            if (pausing) fade.beginPause() else fade.beginPlay()
            recorder.player.stopAndClearIntent(
                { recorder.calls += "间隙" },
                { recorder.calls += "淡变"; fade.clear() },
            )
            assertEquals(listOf("间隙", "淡变", "pause", "stop"), recorder.calls)
            assertFalse(recorder.ready)
            assertFalse(fade.isPendingPause)
            recorder.player.prepare()
            assertFalse(fade.effectivePlayWhenReady(recorder.ready))
        }
    }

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
