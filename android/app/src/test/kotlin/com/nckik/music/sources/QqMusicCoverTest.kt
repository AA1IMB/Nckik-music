package com.nckik.music.sources

import com.nckik.music.audio.notificationCoverUrls
import com.nckik.music.data.LocalTrack
import com.nckik.music.storage.artworkUrls
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class QqMusicCoverTest {
    private val provider = QqMusicSourceProvider(SourceHttpClient(), { "" })
    private val base = "https://y.gtimg.cn/music/photo_new/T002R300x300M000Album123.jpg"

    @Test fun searchPlaylistDailyAndChartRows() {
        val rows = listOf(
            """{"mid":"Song1234","album":{"mid":"Album123","pmid":"Other123"}}""",
            """{"songmid":"Song1234","albummid":"Album123","albumname":"测试专辑"}""",
            """{"songInfo":{"mid":"Song1234","album":{"mid":"无效","pmid":"Album123"}}}""",
            """{"songInfo":{"mid":"Song1234"},"albumMid":"Album123"}""",
        )
        for (raw in rows) {
            val track = requireNotNull(provider.track(Json.parseToJsonElement(raw).jsonObject))
            assertEquals("Album123", track.albumId)
            assertEquals(base, track.coverUrl)
        }
    }

    @Test fun invalidIdCannotInjectAddressOrFallBackToSongId() {
        val raw = """{"mid":"Song1234","album":{"mid":"bad?sig=test"},"cover":"https://invalid.test/?key=x"}"""
        val track = requireNotNull(provider.track(Json.parseToJsonElement(raw).jsonObject))
        assertNull(track.coverUrl)
        assertNull(track.albumId)
    }

    @Test fun restoredAlbumHasSizeFallbackWithoutChangingSignedUrls() {
        val track = LocalTrack("qq:Song1234", "", "测试", "", "", 30.0, albumId = "Album123")
        assertEquals(listOf(base), notificationCoverUrls(track))
        assertEquals(listOf(base, base.replace("300x300", "500x500")), artworkUrls(base, 512))
        assertEquals(listOf("$base?sig=test"), artworkUrls("$base?sig=test", 512))
    }
}
