package com.nckik.music.sources

import com.nckik.music.data.toPlayableTrack
import com.nckik.music.ui.SearchKind
import com.nckik.music.ui.directoryRows
import org.junit.Assert.*
import org.junit.Test

class DirectorySearchTest {
    private val ne = NeteaseSourceProvider(SourceHttpClient()) { "" }

    @Test fun albumFieldsAndRawCursor() {
        assertTrue(ne.directoryPath("词", 10, 30, 60).contains("type=10&limit=30&offset=60"))
        val page = ne.parseDirectory("""{"result":{"albumCount":33,"albums":[
            {"id":12,"name":"同名","artist":{"name":"甲"},"size":9,"subType":"现场","alias":["别名"],
             "publishTime":1609459200000,"picUrl":"https://example.org/a?token=secret"},
            {"id":0,"name":"无编号"}]}}""".parseObject(), 10, 30, 30)
        assertEquals(2, page.consumed)
        assertTrue(page.hasMore)
        assertEquals(CatalogHit("12", "同名", "甲", 1609459200000, "2021", "别名", "现场",
            "https://example.org/a", 9, null), page.hits.single())
    }

    @Test fun artistFieldsAndNamesakes() {
        assertTrue(ne.directoryPath("词", 100, 30, 0).contains("type=100&"))
        val page = ne.parseDirectory("""{"result":{"hasMore":false,"artists":[
            {"id":1,"name":"同名","alias":["甲"],"albumSize":3,"musicSize":8,"img1v1Url":"//example.org/a"},
            {"id":2,"name":"同名"},{"id":"bad","name":"错误"}]}}""".parseObject(), 100, 2, 0)
        assertFalse(page.hasMore)
        assertEquals(listOf("1", "2"), page.hits.map { it.id })
        assertEquals(3, page.hits.first().albums)
        assertEquals(8, page.hits.first().songs)
        assertEquals("https://example.org/a", page.hits.first().cover)
    }

    @Test fun singerMidSurvivesConversion() {
        val song = QqMusicSourceProvider(SourceHttpClient(), { "" }).track(
            """{"mid":"Song1234","singer":[{"name":"同名","mid":"Artist01"},{"name":"同名","mid":"Artist02"}]}""".parseObject())!!
        assertEquals(listOf("Artist01", "Artist02"), directoryRows("qq", SearchKind.ARTISTS,
            listOf(song.toPlayableTrack())).map { it.stableId })
    }
}
