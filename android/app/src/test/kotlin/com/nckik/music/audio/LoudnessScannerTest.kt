package com.nckik.music.audio

import org.junit.Assert.*
import org.junit.Test
import com.nckik.music.core.Loudness
import com.nckik.music.data.LocalTrack
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first

class LoudnessScannerTest {
    @Test fun albumWeightsBlocksAndKeepsHighestPeak() {
        val a = Loudness.Track(null, null, .1, .2, listOf(.01))
        val b = a.copy(truePeak = .8, blockEnergies = listOf(.04, .04, .04))
        val album = poolAlbum(listOf(a, b), -14.0)
        assertEquals(.8, album.albumPeak, 0.0)
        val lufs = -.691 + 10 * kotlin.math.log10(.0325)
        assertEquals(lufs, album.albumLufs!!, 1e-8)
        assertEquals(-14 - lufs, album.albumGainDb!!, 1e-8)
    }

    @Test fun virtualTracksNeverRequestWrite() {
        val t = LocalTrack("local:1", "file:///music.flac", "曲", "人", "辑", 60.0)
        assertTrue(t.canWriteGain())
        assertFalse(t.copy(cueTrackIndex = 1).canWriteGain())
        assertFalse(t.copy(cueSourceUri = "file:///album.cue").canWriteGain())
        assertFalse(t.copy(startSec = 0.0).canWriteGain())
    }

    @Test fun cancelAllowsRestart() = runBlocking {
        val scanner = LoudnessScanner(this)
        val started = CompletableDeferred<Unit>()
        scanner.launchScan(2) { started.complete(Unit); awaitCancellation() }
        started.await()
        scanner.cancel()
        val last = withTimeout(3000) { scanner.progress.first { !it.running } }
        assertEquals("已取消", last.error)
        scanner.launchScan(1) {}
        withTimeout(3000) { scanner.progress.first { !it.running } }
        assertNull(scanner.progress.value.error)
    }
}
