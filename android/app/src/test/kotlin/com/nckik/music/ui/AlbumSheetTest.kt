package com.nckik.music.ui

import com.nckik.music.data.LocalTrack
import com.nckik.music.ui.sheets.albumSongs
import org.junit.Assert.assertEquals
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
}
