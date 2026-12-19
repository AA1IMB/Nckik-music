package com.nckik.music.sources

import com.nckik.music.data.JvmHttpServer
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.Assert.*
import org.junit.Test

class WebDavProviderTest {
    private val provider = WebDavProvider

    private fun listing(vararg paths: String) = """
        <D:multistatus xmlns:D="DAV:" xmlns:x="DAV:">
        ${paths.joinToString("") { path ->
            """<D:response><x:href>$path</x:href><D:propstat><x:prop>
              <D:resourcetype>${if (path.endsWith('/')) "<x:collection/>" else ""}</D:resourcetype>
              <x:getcontentlength>123</x:getcontentlength><D:getetag>&quot;v1&quot;</D:getetag>
              </x:prop><x:status>HTTP/1.1 200 OK</x:status></D:propstat></D:response>"""
        }}
        </D:multistatus>
    """.trimIndent()

    @Test
    fun mixedNamespacesChinesePathsAndUntrustedXml() {
        val base = URI("https://example.org/music/")
        val entries = provider.parsePropfindXml(listing(
            "/music/%E6%AD%8C+1.flac", "https://elsewhere.org/music/a.mp3", "/music/%2e%2e/a.mp3",
        ), base)
        val file = entries.single()
        assertEquals("/music/歌+1.flac", file.path)
        assertEquals("https://example.org/music/%E6%AD%8C+1.flac", file.url)
        assertEquals(123L, file.fileSize)
        assertEquals("\"v1\"", file.etag)
        val xml = """<!DOCTYPE a [<!ENTITY x SYSTEM "file:///never-read">]><multistatus>&x;</multistatus>"""
        assertThrows(IllegalArgumentException::class.java) { provider.parsePropfindXml(xml, base) }
    }

    @Test
    fun propfindAndSidecars() {
        val server = JvmHttpServer()
        val requests = CopyOnWriteArrayList<String>()
        val dir = "/dav/music/album/"
        val stem = dir + "甲 - 歌"
        server.createContext("/") { exchange ->
            val path = exchange.requestURI.path
            requests.add("${exchange.requestMethod} $path ${exchange.header("Depth")}")
            val auth = exchange.header("Authorization")
            val status = when {
                auth != "Basic dTpw" -> 401
                exchange.requestMethod == "PROPFIND" -> 207
                else -> 200
            }
            val bytes = when (path) {
                "/dav/music/" -> listing("/dav/music/", dir, "/dav/music/readme.txt", "/outside/")
                dir -> listing(dir, "$stem.flac", "$stem.lrc", "$stem.zh.lrc", dir + "cover.jpg", dir + "two.mp3", "../")
                "$stem.lrc" -> "歌词"
                "$stem.zh.lrc" -> "译文"
                else -> ""
            }.toByteArray()
            exchange.sendResponseHeaders(status, if (path == dir) 0L else bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val config = WebDavServerConfig(serverUrl = "http://127.0.0.1:${server.port}/dav",
                rootPath = "/music", username = "u")
            assertEquals(SourceErrorCode.UNAUTHENTICATED, provider.testConnection(config, "bad").code)
            assertTrue(provider.testConnection(config, "p").requireData())
            assertEquals("PROPFIND /dav/music/ 0", requests.last())
            assertTrue(provider.scanLibrary(config, "p", maxDepth = 0).requireData().isEmpty())
            val tracks = provider.scanLibrary(config, "p").requireData()
            assertEquals(listOf("PROPFIND /dav/music/ 1", "PROPFIND $dir 1"), requests.takeLast(2))
            assertEquals(2, tracks.size)
            val track = tracks.first()
            assertTrue(track.id.matches(Regex("wd:[0-9a-f]{24}")))
            assertEquals("甲", track.artist)
            assertEquals("歌", track.title)
            assertEquals("album", track.album)
            assertTrue(track.coverUrl!!.endsWith("cover.jpg"))
            assertEquals(track.id, provider.scanLibrary(config, "p", maxTracks = 1).requireData().single().id)
            val stream = provider.resolveStream(config, "p", track).requireData()
            assertEquals("Basic dTpw", stream.headers["Authorization"])
            assertEquals("audio/flac", stream.mimeType)
            assertEquals("Bearer abc", provider.authHeaders(config.copy(authType = "bearer"), "abc")["Authorization"])
            assertTrue(provider.authHeaders(config.copy(authType = "anonymous"), "").isEmpty())
            assertFalse(provider.resolveStream(config, "p", track.copy(url = "https://other.org/song")).ok)
            assertEquals(ResolvedLyrics("歌词", "译文", matchedSource = "webdav"),
                provider.fetchLyrics(config, "p", track).requireData())
        } finally {
            server.stop()
        }
    }
}
