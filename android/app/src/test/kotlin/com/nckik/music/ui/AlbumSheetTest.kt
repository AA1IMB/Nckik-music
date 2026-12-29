package com.nckik.music.ui

import com.nckik.music.data.LocalTrack
import com.nckik.music.data.indexEntry
import com.nckik.music.audio.canWriteGain
import com.nckik.music.ui.sheets.albumSongs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class AlbumSheetTest {
    private val seed = LocalTrack("b", "b", "歌", "甲", "海", 120.0, year = "2024", trackNumber = "2/10")

    @Test fun separatesEditionsAndSortsNumbers() {
        val first = seed.copy(id = "a", trackNumber = "1")
        val rows = listOf(seed.copy(id = "c", trackNumber = "10"), first, first, seed.copy(id = "d", year = "2010"),
            seed.copy(id = "e", artist = "乙"), seed.copy(id = "f", isTrial = true), seed.copy(id = "g", sourceId = "netease"))
        assertEquals(listOf("a", "b", "c"), albumSongs(seed, rows).map { it.id })
    }

    @Test fun albumIdentitySupportsCompilations() {
        val current = seed.copy(albumId = "12")
        val guest = current.copy(id = "guest", artist = "乙")
        assertEquals(listOf(current, guest), albumSongs(current, listOf(guest, current.copy(id = "other", albumId = "13"))))
    }

    @Test fun offlineCompilationsRespectDiscOrderAndEditions() {
        val one = seed.copy(id = "pcfile:1", albumId = "lan:1", discNumber = 1, trackNumber = "4")
        val two = one.copy(id = "pcfile:2", artist = "乙", discNumber = 2, trackNumber = "1")
        val other = one.copy(id = "pcfile:3", albumId = "lan:2")
        val library = listOf(two, one, other, seed)
        val albums = localRows(library.map { it.indexEntry() }, 1, null).albums
        assertEquals(3, albums.size)
        val compilation = albums.single { it.trackCount == 2 }
        assertEquals("群星", compilation.albumArtist)
        assertEquals(listOf(one.id, two.id), compilation.tracks.map { it["id"] })
        assertEquals(listOf(one, two), albumSongs(two, library))
        assertEquals(listOf(one, two), albumSongs(one, library))
        assertFalse(one.canWriteGain())
    }
}
