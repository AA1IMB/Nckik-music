package com.nckik.music.audio

import androidx.media3.common.PlaybackException
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.LyricLine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackIntegrationTest {
    @Test
    fun onlyStreamErrorsAllowAutomaticSkipping() {
        assertTrue(isStreamFailure(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT))
        assertTrue(isStreamFailure(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS))
        assertTrue(isStreamFailure(PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED))
        assertFalse(isStreamFailure(PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED))
        assertFalse(isStreamFailure(PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED))
        assertFalse(isStreamFailure(PlaybackException.ERROR_CODE_UNSPECIFIED))
    }

    @Test
    fun onlyActiveDesktopPlaybackStartsBackgroundLyricLoads() {
        for (visible in listOf(true, false)) {
            for (enabled in listOf(true, false)) {
                for (playing in listOf(true, false)) {
                    assertEquals(visible || enabled && playing, shouldLoadLyrics(visible, enabled, playing))
                }
            }
        }
    }

    @Test
    fun stageAndDesktopShareClipBoundariesTimeAndOffset() {
        val track = LocalTrack("片段", "", "第二曲", "", "", 10.0, startSec = 30.0, endSec = 40.0)
        val lines = listOf(
            LyricLine(29.9, "上一曲"), LyricLine(30.0, "首句"), LyricLine(33.0, "本句"), LyricLine(40.0, "下一曲"),
        )
        val clipped = track.clipLyrics(lines)
        assertEquals(lines.subList(1, 3), clipped)
        val state = PlaybackUiState(currentTrack = track, positionSec = 2.9, lyrics = clipped)
        val frame = resolveDesktopLyricSnapshot(clipped, state.lyricPositionSec, 30.0, 10.0, offsetSec = .1)
        assertEquals("本句", frame?.primaryText)
        assertEquals(1, frame?.activeLineIndex)
    }
}
