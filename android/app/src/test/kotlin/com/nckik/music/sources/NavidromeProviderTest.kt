package com.nckik.music.sources

import com.nckik.music.data.JvmHttpServer
import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.Assert.*
import org.junit.Test

class NavidromeProviderTest {
    private val provider = NavidromeProvider
    private val password = "private-password"

    private fun parameters(uri: URI) = uri.rawQuery.split('&').associate {
        it.substringBefore('=') to URLDecoder.decode(it.substringAfter('='), "UTF-8")
    }

    private fun checkAuth(uri: URI) {
        val fields = parameters(uri)
        val salt = fields.getValue("s")
        assertTrue(salt.isNotBlank())
        val expected = MessageDigest.getInstance("MD5").digest((password + salt).toByteArray())
            .joinToString("") { "%02x".format(it) }
        assertEquals(expected, fields["t"])
        assertEquals("1.16.1", fields["v"])
        assertEquals("NckiksMusic", fields["c"])
        assertEquals("json", fields["f"])
        assertEquals("测试 +", fields["u"])
        assertFalse("p" in fields || password in uri.toString())
    }

    @Test
    fun authenticatedLibraryAndLyrics() {
        val requests = CopyOnWriteArrayList<URI>()
        val server = JvmHttpServer()
        val song = """{"id":"42","title":"歌","artist":"甲","duration":99,"coverArt":"art"}"""
        server.createContext("/rest/") { exchange ->
            val uri = exchange.requestURI
            requests.add(uri)
            val fields = when (uri.path.substringAfterLast('/')) {
                "ping.view" -> """"version":"1.16.1","serverVersion":"0.55""""
                "search3.view" -> """"searchResult3":{"song":[$song]}"""
                "getPlaylists.view" -> """"playlists":{"playlist":[{"id":"p","name":"列表","songCount":1}]}"""
                "getPlaylist.view" -> """"playlist":{"entry":[$song]}"""
                "getAlbumList2.view" -> """"albumList2":{"album":[{"id":"a","name":"专辑"}]}"""
                "getAlbum.view" -> """"album":{"song":[$song]}"""
                "getLyricsBySongId.view" -> when (parameters(uri)["id"]) {
                    "42" -> """"lyricsList":{"structuredLyrics":[{"synced":true,"line":[{"start":61234,"value":"词"}]}]}"""
                    "43" -> """"lyricsList":{"structuredLyrics":[{"synced":false,"line":[{"value":"纯文本"}]}]}"""
                    else -> """"lyricsList":{}"""
                }
                "getLyrics.view" -> """"lyrics":{"value":"旧版歌词"}"""
                else -> """"unknown":true"""
            }
            val body = """{"subsonic-response":{"status":"ok",$fields}}""".toByteArray()
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val config = NavidromeServerConfig(serverUrl = "http://127.0.0.1:${server.port}/", username = "测试 +")
            assertEquals("0.55", provider.testConnection(config, password).requireData())
            val track = provider.search(config, password, "甲 & 乙").requireData().single()
            assertEquals("甲 & 乙", parameters(requests.last())["query"])
            assertEquals("nd:42", track.id)
            assertEquals("navidrome", track.sourceId)
            checkAuth(URI(track.coverUrl!!))
            val playlist = provider.userPlaylists(config, password).requireData().single()
            assertEquals(1, playlist.trackCount)
            assertEquals(track.id, provider.playlistTracks(config, password, playlist.id).requireData().single().id)
            val album = provider.albums(config, password).requireData().single()
            assertEquals("专辑", album.name)
            assertEquals(track.id, provider.albumTracks(config, password, album.id).requireData().single().id)
            for ((quality, value) in mapOf("lossless" to "raw", "hires" to "raw", "standard" to "128", "high" to "320")) {
                val uri = URI(provider.resolveStream(config, password, track.id, quality).requireData().url)
                checkAuth(uri)
                assertEquals("/rest/stream.view", uri.path)
                assertEquals("42", parameters(uri)["id"])
                assertEquals(value, parameters(uri)[if (value == "raw") "format" else "maxBitRate"])
            }
            fun lyrics(id: String) = provider.fetchLyrics(config, password, id, "甲", "歌").requireData().lrc
            assertEquals("[01:01.234]词", lyrics(track.id))
            assertEquals("纯文本", lyrics("43"))
            assertEquals("旧版歌词", lyrics("44"))
            assertEquals("甲", parameters(requests.last())["artist"])
            requests.forEach(::checkAuth)
            assertEquals(requests.size, requests.map { parameters(it)["s"] }.distinct().size)
        } finally {
            server.stop()
        }
    }

    @Test
    fun validatesServerUrl() {
        assertEquals("https://example.org/sub", normalizePrivateServerUrl(" https://example.org/sub/// "))
        for (url in listOf("ftp://a", "http://user@a", "http://a?q=1", "https://a#frag", "http://a:65536")) {
            assertNull(normalizePrivateServerUrl(url))
        }
    }
}
