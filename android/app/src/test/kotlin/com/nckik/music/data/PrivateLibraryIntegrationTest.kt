package com.nckik.music.data

import com.nckik.music.audio.PlaybackUiState
import com.nckik.music.audio.privateRange
import com.nckik.music.audio.PrivateStreamTransport
import com.nckik.music.sources.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PrivateLibraryIntegrationTest {
    @get:Rule val directory = TemporaryFolder()

    @Test fun prefixesWorkWithoutExplicitSource() {
        for ((id, source) in mapOf("lan:1" to "lan", "nd:2" to "navidrome", "wd:3" to "webdav")) {
            val track = LocalTrack(id, "", "歌曲", "", "", 1.0)
            assertTrue(track.isOnline)
            assertEquals(source, id.trackSourceId())
            assertEquals(source, track.toOnlineTrack().sourceId)
            assertTrue(track.toTrackReference().toOnlinePlayableTrack()!!.isOnline)
        }
        assertFalse(LocalTrack("local:1", "", "", "", "", 0.0).isOnline)
    }

    @Test fun deviceConfigurationIndexAndSignedUrlsStayOutOfBackup() {
        val store = AppPreferencesStore(directory.root)
        val settings = AppSettingsState(
            lanServer = LanServerConfig("192.168.3.46", 9000, "private-computer", "2.2.0"),
            navidrome = NavidromeServerConfig(true, "https://nd.example", "private-user", "1.16"),
            webdav = WebDavServerConfig(true, "https://wd.example", "/private-root", "basic", "private-user"),
        )
        store.saveSettings(settings)
        assertEquals(settings, store.loadSettings())
        val entry = WebDavIndexedTrack("wd:1", "/private-root", "https://wd.example/private-song",
            "标题", "", "", "audio/flac", 789)
        store.saveWebDavCache(listOf(entry))
        assertEquals(listOf(entry), store.loadWebDavCache())
        val song = OnlineTrack("nd:1", "navidrome", "歌曲", coverUrl = "https://nd.example/art?t=secret-token").toPlayableTrack()
        assertNull(song.coverUrl)
        store.saveUserLists(kotlinx.serialization.json.buildJsonObject {
            put("favorites", kotlinx.serialization.json.JsonArray(listOf(song.toTrackReference())))
        })
        val backup = store.exportBackupJson(listOf(song, entry.playable()))
        for (value in listOf("lanServer", "lan_link", "\"navidrome\":", "\"webdav\":", "192.168.3.46",
            "private-computer", "nd.example", "wd.example", "private-root", "private-user", "secret-token",
            "Authorization", "password", "private-song")) assertFalse(value, backup.contains(value))
        store.importBackupJson(backup, emptyList())
        assertEquals(settings.navidrome, store.loadSettings().navidrome)
        store.saveWebDavCache(emptyList())
        assertTrue(store.loadWebDavCache().isEmpty())
    }

    @Test fun handoffPreservesCueAndPlaybackWithoutSharingAddresses() {
        val song = LanTrackItem("lan:0123456789abcdef01234567", "曲目", startSec = 42.5, endSec = 60.5).playable()
        val state = PlaybackUiState(queue = listOf(song.copy(id = "ne:1"), song), currentIndex = 1,
            positionSec = 2.125, isPlaying = true)
        val payload = state.handoff()
        assertEquals(1, payload.currentIndex)
        assertTrue(payload.playing)
        assertEquals(2.125, payload.positionSec, 0.0)
        assertEquals(song, payload.playableQueue()[1])
        assertThrows(IllegalArgumentException::class.java) {
            state.copy(queue = listOf(song, song.copy(id = "wd:1"))).handoff()
        }
    }

    @Test fun authenticatedSeekAndRedirectIsolation() {
        val server = JvmHttpServer()
        val base = "http://127.0.0.1:${server.port}"
        val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
        server.createContext("/") { exchange ->
            requests.add("${exchange.requestURI.path} ${exchange.header("Authorization")} ${exchange.header("Range")}")
            when (exchange.requestURI.path) {
                "/range" -> {
                    exchange.responseHeader("Content-Range", "bytes 2-4/6")
                    exchange.sendResponseHeaders(206, 3)
                    exchange.responseBody.use { it.write("cde".toByteArray()) }
                }
                "/redirect" -> {
                    exchange.responseHeader("Location", "$base/leak")
                    exchange.sendResponseHeaders(302, -1)
                }
                else -> {
                    exchange.sendResponseHeaders(200, 6)
                    exchange.responseBody.use { it.write("abcdef".toByteArray()) }
                }
            }
        }
        server.start()
        try {
            val pc = LanLinkTarget("127.0.0.1", server.port, "test-only")
            val headers = LanLinkClient.authHeaders(pc)
            val basic = WebDavProvider.authHeaders(WebDavServerConfig(username = "a"), "b")
            for ((path, auth) in listOf("range" to headers, "full" to basic)) {
                PrivateStreamTransport().use {
                    assertEquals(3L, it.open(ResolvedStream("$base/$path", auth), 2, 3))
                    val bytes = ByteArray(3)
                    var count = 0
                    while (count < bytes.size) {
                        val n = it.read(bytes, count, bytes.size - count)
                        assertTrue(n > 0)
                        count += n
                    }
                    assertEquals("cde", String(bytes))
                    assertEquals(-1, it.read(bytes, 0, 3))
                }
            }
            val error = assertThrows(java.io.IOException::class.java) {
                PrivateStreamTransport().use { it.open(ResolvedStream("$base/redirect?t=signed", headers), 0, -1) }
            }
            assertFalse(error.stackTraceToString().contains("signed"))
            assertEquals(listOf("/range Bearer test-only bytes=2-4", "/full Basic YTpi bytes=2-4",
                "/redirect Bearer test-only null"), requests)
        } finally {
            server.stop()
        }
    }

    @Test fun rangeRequestsPreserveMediaOffsets() {
        assertNull(privateRange(0, -1))
        assertEquals("bytes=0-2047", privateRange(0, 2048))
        assertEquals("bytes=9876543210-", privateRange(9876543210, -1))
        assertEquals("bytes=8192-8192", privateRange(8192, 1))
    }
}
