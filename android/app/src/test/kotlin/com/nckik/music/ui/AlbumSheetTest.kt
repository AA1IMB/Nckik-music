package com.nckik.music.ui

import com.nckik.music.data.LocalTrack
import com.nckik.music.data.indexEntry
import com.nckik.music.audio.canWriteGain
import com.nckik.music.ui.sheets.albumSongs
import com.nckik.music.ui.sheets.toPage
import com.nckik.music.sources.NeteaseSourceProvider
import com.nckik.music.sources.SourceHttpClient
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class AlbumSheetTest {
    private val seed = LocalTrack("b", "b", "歌", "甲", "海", 120.0, year = "2024", trackNumber = "2/10")

    @Test fun albumResponsePreservesPositionsAndExcludesOtherEditions() {
        val json = Json.parseToJsonElement(File("../../player/core/fixtures/album-294.json").readText()).jsonObject
        val page = NeteaseSourceProvider(SourceHttpClient()) { "" }.parseAlbum(27, json).toPage()
        assertEquals("群星", page.artist)
        assertEquals("2024-01-01", page.date)
        assertEquals("已载入 5 / 6 首 · 1 首不可播放 · 4分0秒", page.summary)
        assertEquals(listOf("序曲", "暂缺", "潮汐", "再会", "未编号"), page.rows.map { it.title })
        assertEquals(listOf("ne:11", "ne:14", "ne:11", "ne:13"), page.playable.map { it.id })
    }

    @Test fun repeatedQueueActionFillsOnlyMissingPositions() {
        val tracks = listOf(seed, seed.copy(id = "x"), seed.copy(queueEntryId = 99))
        val existing = listOf(seed)
        val extra = queueAdditions(tracks, existing, album = true)
        assertEquals(listOf("x", "b"), extra.map { it.id })
        assertEquals(0L, extra.last().queueEntryId)
        assertEquals(emptyList<LocalTrack>(), queueAdditions(tracks, existing + extra, album = true))
        assertEquals(listOf("x"), queueAdditions(tracks, existing, album = false).map { it.id })
    }

    @Test fun unknownAlbumSizeDoesNotPromiseCompleteList() {
        val json = Json.parseToJsonElement("""{"album":{"id":27},"songs":[{"id":1,"name":"甲"}]}""").jsonObject
        val page = NeteaseSourceProvider(SourceHttpClient()) { "" }.parseAlbum(27, json).toPage()
        assertEquals("已找到 1 首", page.summary)
        assertEquals(true, page.partial)
    }

    @Test fun separateLibraryEditionsWhenYearsConflict() {
        val tracks = listOf(seed, seed.copy(id = "new", year = "2025"), seed.copy(id = "unknown", year = ""))
        assertEquals(3, localRows(tracks.map { it.indexEntry() }, 1, null).albums.size)
    }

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
