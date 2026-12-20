package com.nckik.music.ui

import com.nckik.music.data.*
import com.nckik.music.ui.sheets.exportLrc
import java.io.File
import org.junit.Assert.*
import org.junit.Test

class LocalLibraryViewsTest {
    private val a = LocalTrack("a", "", "晴天", "周杰伦", "叶惠美", 12.0,
        codec = "flac", folderPath = "收藏/华语", sampleRate = 96000, bitDepth = 24, trackNumber = "3")
    private val b = a.copy(id = "b", title = "ABC", trackNumber = "1", bitDepth = 16, sampleRate = 48000)
    private val tracks = listOf(a, b)
    private val entries = tracks.map { it.indexEntry() }

    @Test fun views() {
        assertEquals(listOf(b, a), localRows(entries, 0, null).tracks)
        assertEquals(2, localRows(entries, 1, null).albums.single().trackCount)
        assertEquals("周杰伦", localRows(entries, 2, null).artists.single().artist)
        assertEquals("收藏", localRows(entries, 3, null).folders.single().name)
        assertEquals(tracks, localRows(entries, 3, "收藏/华语").tracks)
        assertEquals(tracks, localRows(entries, 3, "收藏").directoryTracks)
        assertEquals(listOf(a), localRows(entries, 4, null).tracks)
        assertEquals("24-bit · 96 kHz", a.qualityLabel())
        assertEquals(2, localSearch(tracks, "zjl").size)
    }

    @Test fun threshold() {
        val extra = listOf(b.copy(bitDepth = 24), b.copy(sampleRate = 88200), a.copy(codec = "aac"))
        assertEquals(2, localRows(extra.map { it.indexEntry() }, 4, null).tracks.size)
    }

    @Test fun highResolutionHeaders() {
        val flac = File("src/test/resources/tags/sample.flac").readBytes()
        val bits = (96000 shl 12) or (1 shl 9) or (23 shl 4)
        repeat(4) { flac[18 + it] = (bits ushr (24 - it * 8)).toByte() }
        assertEquals(AudioHeader("flac", 96000, 24), audioHeader(flac))
        val wav = File("src/test/resources/tags/sample.wav").readBytes()
        wav[34] = 24
        assertEquals(AudioHeader("pcm", 44100, 24), audioHeader(wav))
    }

    @Test fun realHeaders() {
        for (ext in listOf("mp3", "flac", "ogg", "wav", "opus", "m4a")) {
            val bytes = File("src/test/resources/tags/sample.$ext").readBytes()
            assertEquals(ext, if (ext == "opus") 48000 else 44100, audioHeader(bytes)?.rate)
        }
    }

    @Test fun cueRelativeTimeAndTranslation() {
        val lines = listOf(LyricLine(31.0, "原文", tr = "译文"))
        assertEquals("[00:00.80]原文", exportLrc(lines, 30.0, .2, false))
        assertTrue(exportLrc(lines, 30.0, .2, true).contains("[00:00.80]译文"))
    }
}
