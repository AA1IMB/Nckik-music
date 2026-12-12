package com.nckik.music.storage

import com.nckik.music.sources.coverUrl
import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RemoteArtworkLoaderTest {
    @Test
    fun normalizesOnlyValidWebAddresses() {
        val expected = "https://i.example.org/A%20b?x=1"
        for (prefix in listOf("//", "HtTp://", "HTTPS://", "https://")) {
            assertEquals(expected, " ${prefix}i.example.org/A%20b?x=1 ".coverUrl())
        }
        listOf("", "http://", "content://example.org/a", "https:///x", "https://user@cdn.qq.com/a",
            "//example.org:90000/a", "https://bad host/x", "/relative").forEach { assertNull(it.coverUrl()) }
    }

    @Test
    fun matchesWholeDomainLabelsOnly() {
        val domains = mapOf(
            "https://www.bilibili.com/" to listOf("hdslb.com", "BILIBILI.COM"),
            "https://music.163.com/" to listOf("music.126.net"),
            "https://y.qq.com/" to listOf("gtimg.cn", "qq.com"),
            "https://www.kugou.com/" to listOf("kugou.com", "kgimg.com"),
        )
        domains.forEach { (referer, hosts) ->
            hosts.forEach {
                assertEquals(referer, artworkReferer(it))
                assertEquals(referer, artworkReferer("cdn.$it"))
                assertNull(artworkReferer("fake$it"))
                assertNull(artworkReferer("$it.example.org"))
            }
        }
    }

    @Test
    fun neteaseSizesPreserveOriginalSignatureAndFragmentForFallback() {
        val base = "https://p1.music.126.net/a.jpg"
        for (edge in listOf(360, 512, 800)) {
            assertEquals(listOf("$base?param=${edge}y$edge", base), artworkUrls(base, edge))
        }
        val signed = "$base?otherparam=1&sig=%2F#id"
        assertEquals(listOf("$base?otherparam=1&sig=%2F&param=800y800#id", signed), artworkUrls(signed, 800))
        val existing = "$base?param=640y640"
        assertEquals(listOf(existing), artworkUrls(existing, 800))
        assertEquals(listOf("https://i.qq.com/p"), artworkUrls("//i.qq.com/p", 800))
    }

    @Test
    fun queryOnlyRedirectKeepsPathAndStopsAfterFiveHops() {
        val from = URI("https://img.qq.com/base/album.jpg?old=1#old")
        assertEquals("https://img.qq.com/base/album.jpg?new=2", artworkRedirect(from, "?new=2", 4))
        assertNull(artworkRedirect(from, "?new=3", 5))
    }

    @Test
    fun resolvesRelativeAndRevalidatesCrossHostRedirects() {
        val from = URI("https://img.qq.com/base/album.jpg")
        assertEquals("https://img.qq.com/c.jpg", artworkRedirect(from, "../c.jpg", 0))
        assertEquals("https://i.hdslb.com/a", artworkRedirect(from, " //i.hdslb.com/a ", 0))
        assertEquals("https://i.hdslb.com/a", artworkRedirect(from, "HTTP://i.hdslb.com/a", 0))
        assertNull(artworkRedirect(from, "//user@i.hdslb.com/a", 0))
        assertNull(artworkRedirect(from, "file:///x", 0))
        assertNull(artworkRedirect(from, " ", 0))
    }
}
