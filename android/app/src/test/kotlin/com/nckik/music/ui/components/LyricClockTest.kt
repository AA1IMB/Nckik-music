package com.nckik.music.ui.components

import androidx.media3.common.C
import com.nckik.music.audio.PlaybackPositionClock
import com.nckik.music.core.Lyrics
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LyricClockTest {
    private val lines = listOf(Lyrics.Line(0.0, "第一句"), Lyrics.Line(10.0, "第二句"))
    private val timeline = LyricTimeline(lines, 0.0)

    @Test
    fun offsetAppliesOnceToInitialFrameTickerAndPausedSeeks() {
        val clock = LyricClock(timeline, 9.9, lyricOffsetSec = .1)
        assertEquals(1, clock.activeSlot)
        assertEquals(10.0, clock.positionFor(1)!!, 1e-9)
        clock.update(9.927, playing = true)
        assertEquals(10.027, clock.positionFor(1)!!, 1e-9)
        clock.update(9.8, playing = false)
        assertEquals(9.9, clock.positionFor(0)!!, 1e-9)
        val delayed = LyricClock(timeline, 10.0, lyricOffsetSec = -.1)
        assertEquals(9.9, delayed.positionFor(0)!!, 1e-9)
        delayed.update(10.01, playing = true)
        assertEquals(9.91, delayed.positionFor(0)!!, 1e-9)
    }

    @Test
    fun offsetChangeCanReverseHighlightInsideTheJitterWindow() {
        val wipe = LyricWipe(lines.first(), wholeLineLrc = false)
        val before = LyricClock(timeline, 5.0)
        assertEquals(1.5f, wipe.drawProgress(before.positionFor(0), 10.0), 1e-6f)
        val after = LyricClock(timeline, 5.0, lyricOffsetSec = -.1)
        assertEquals(1.47f, wipe.drawProgress(after.positionFor(0), 10.0), 1e-6f)
        val intro = LyricClock(timeline, .1, lyricOffsetSec = -1.0)
        intro.update(.2, playing = true)
        assertEquals(-1, intro.activeSlot)
        assertNull(intro.positionFor(0))
    }

    @Test
    fun tappingALineReversesBothClipStartAndNormalizedOffset() {
        assertEquals(3700L, lyricSeekPositionMs(16.0, 12.0, .27))
        assertEquals(4300L, lyricSeekPositionMs(16.0, 12.0, -.27))
        assertEquals(0L, lyricSeekPositionMs(12.0, 12.0, 1.0))
        assertEquals(19000L, lyricSeekPositionMs(16.0, 12.0, -30.0))
    }

    @Test
    fun smallCorrectionsCannotReverseTheWipeOrReactivateThePreviousLine() {
        val clock = LyricClock(timeline, 9.97)
        for (sample in listOf(9.94, 9.82, 9.96, 9.621, Double.NaN)) {
            clock.update(sample, playing = true)
            assertEquals(1, clock.activeSlot)
            assertEquals(9.97, clock.positionFor(1)!!, 0.0)
        }
        clock.update(10.012, playing = true)
        assertEquals(10.012, clock.positionFor(1)!!, 0.0)
    }

    @Test
    fun frameSamplesAdvanceWithoutWaitingForTheNextTicker() {
        val clock = LyricClock(timeline, 2.0)
        val wipe = LyricWipe(lines.first(), wholeLineLrc = false)
        for (i in 0..6) {
            val frame = 2.0 + i * .008
            clock.update(frame, playing = true)
            assertEquals((frame * 3 / 10).toFloat(), wipe.drawProgress(clock.positionFor(0), 10.0), 1e-6f)
        }
    }

    @Test
    fun tickerAndFramesUseTheLastSampleEvenBeforePublication() {
        val playback = PlaybackPositionClock()
        assertEquals(9.95, playback.sample(9950, playing = true), 0.0)
        assertEquals(10.0, playback.sample(10000, playing = true), 0.0)
        assertEquals(10.0, playback.sample(9970, playing = true), 0.0)
        assertEquals(10.0, playback.sample(9850, playing = true), 0.0)
        assertEquals(10.0, playback.sample(C.TIME_UNSET, playing = true), 0.0)
        assertEquals(9.65, playback.sample(9650, playing = true), 0.0)
        assertEquals(9.5, playback.sample(9500, playing = true, sameTrack = false), 0.0)
        assertEquals(9.4, playback.sample(9400, playing = false), 0.0)
        playback.seekTo(407)
        assertEquals(.407, playback.sample(58, playing = true), 0.0)
        assertEquals(.057, playback.sample(57, playing = true), 0.0)
    }

    @Test
    fun explicitSeekResetsEvenWithinTheJitterWindow() {
        val playback = PlaybackPositionClock()
        val clock = LyricClock(timeline, playback.sample(10000, playing = true))
        clock.update(9.8, playing = true)
        assertEquals(1, clock.activeSlot)
        // 跳转序号变化时，新时钟直接从目标起步，下一帧沿新时间轴推进。
        playback.seekTo(9800)
        assertEquals(1L, playback.seekRevision)
        val afterSeek = LyricClock(timeline, playback.positionSec)
        assertEquals(9.8, afterSeek.positionFor(0)!!, 0.0)
        afterSeek.update(playback.sample(9815, playing = true), playing = true)
        assertEquals(9.815, afterSeek.positionFor(0)!!, 0.0)
        playback.seekTo(120000)
        assertEquals(120.0, playback.positionSec, 0.0)
        playback.seekTo(200)
        assertEquals(.2, playback.positionSec, 0.0)
        playback.seekTo(0)
        assertEquals(4L, playback.seekRevision)
        assertEquals(0.0, playback.positionSec, 0.0)
    }

    @Test
    fun pausedSeeksLargeJumpsAndLoopResetAreImmediate() {
        val clock = LyricClock(timeline, 10.0)
        clock.update(9.9, playing = false)
        assertEquals(9.9, clock.positionFor(0)!!, 0.0)
        clock.update(10.0, playing = true)
        clock.update(9.65, playing = true)
        assertEquals(9.65, clock.positionFor(0)!!, 0.0)
        clock.update(120.0, playing = true)
        assertEquals(120.0, clock.positionFor(1)!!, 0.0)
        clock.update(2.0, playing = true)
        assertEquals(2.0, clock.positionFor(0)!!, 0.0)
        clock.update(0.0, playing = true)
        assertEquals(0.0, clock.positionFor(0)!!, 0.0)
    }

    @Test
    fun changingTrackOrLyricsDoesNotInheritThePreviousSlot() {
        val old = LyricClock(timeline, 10.0)
        assertEquals(1, old.activeSlot)
        val newTrack = LyricClock(timeline, 9.9)
        assertEquals(0, newTrack.activeSlot)
        val newLyrics = LyricTimeline(listOf(Lyrics.Line(15.0, "换词")), clipStartSec = 9.0)
        val clock = LyricClock(newLyrics, 9.9)
        assertEquals(-1, newLyrics.slots[clock.activeSlot].lineIndex)
        assertEquals(9.9, clock.positionFor(clock.activeSlot)!!, 0.0)
    }

    @Test
    fun interludeUsesTheSameMonotonicClockAndExactEndTime() {
        val lyrics = Lyrics.buildLyrics(Lyrics.Source(yrc = "[0,1000](0,1000,0)唱\n[6000,1000](6000,1000,0)完"))
        val withGap = LyricTimeline(lyrics, 0.0)
        val clock = LyricClock(withGap, 1.01)
        val slot = clock.activeSlot
        val gap = withGap.slots[slot].gap!!
        fun fill() = Lyrics.computeGapProgress(clock.positionFor(slot)!!, gap.from, gap.to).percent
        val initial = fill()
        clock.update(.98, playing = true)
        assertEquals(initial, fill(), 0.0)
        clock.update(3.5, playing = true)
        val middle = fill()
        clock.update(3.35, playing = true)
        assertEquals(middle, fill(), 0.0)
        clock.update(5.99, playing = true)
        assertEquals(slot, clock.activeSlot)
        clock.update(6.0, playing = true)
        assertNull(clock.positionFor(slot))
        clock.update(5.85, playing = true)
        assertEquals(1, withGap.slots[clock.activeSlot].lineIndex)
    }
}
