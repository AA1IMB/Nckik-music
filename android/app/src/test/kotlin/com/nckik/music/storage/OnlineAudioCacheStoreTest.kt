package com.nckik.music.storage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class OnlineAudioCacheStoreTest {
    @Test
    fun restoresKnownLimitsAndDefaultsUnknownPositiveValuesTo512Mb() {
        for (limit in StreamCacheLimit.entries) {
            assertEquals(limit, StreamCacheLimit.fromMb(limit.mb))
        }
        assertEquals(StreamCacheLimit.Off, StreamCacheLimit.fromMb(Int.MIN_VALUE))
        assertEquals(StreamCacheLimit.Off, StreamCacheLimit.fromMb(0))
        for (unknown in listOf(1, 768, 1500, Int.MAX_VALUE)) {
            assertEquals(StreamCacheLimit.Mb512, StreamCacheLimit.fromMb(unknown))
        }
    }

    @Test
    fun usesBinaryMegabytesWithoutOverflow() {
        assertEquals(0L, StreamCacheLimit.Off.maxBytes)
        assertEquals(536_870_912L, StreamCacheLimit.Mb512.maxBytes)
        assertEquals(1_073_741_824L, StreamCacheLimit.Gb1.maxBytes)
        assertEquals(2_147_483_648L, StreamCacheLimit.Gb2.maxBytes)
    }

    @Test
    fun keyIsStableAndSeparatesTracksAndQualities() {
        val key = onlineStreamCacheKey("track:42", "high")
        assertEquals("nckik_stream_v1:4fa2f55788a99d732872a3ba1a8b2935e13db95e64ef93e5f1b209ad36998541", key)
        assertEquals(key, onlineStreamCacheKey("track:42", "high"))
        assertNotEquals(key, onlineStreamCacheKey("track:43", "high"))
        assertNotEquals(key, onlineStreamCacheKey("track:42", "无损"))
        assertNotEquals(onlineStreamCacheKey("a|b", "c"), onlineStreamCacheKey("a", "b|c"))
        assertNotEquals(onlineStreamCacheKey("a%7Cb", "c"), onlineStreamCacheKey("a|b", "c"))
    }

    @Test
    fun onlyKeyedHttpAndHttpsRequestsAreEligible() {
        for (scheme in listOf("http", "https", "HTTPS")) {
            assertTrue(isKeyedHttpRequest("track", scheme))
            assertFalse(isKeyedHttpRequest(null, scheme))
        }
        for (scheme in listOf(null, "", "content", "file", "asset", "ftp", "httpx")) {
            assertFalse(isKeyedHttpRequest("track", scheme))
        }
    }

    @Test
    fun formatsBytesAndBinaryUnitsWithAtMostOneDecimal() {
        assertEquals("0 B", formatStorageBytes(-1))
        assertEquals("0 B", formatStorageBytes(0))
        assertEquals("1023 B", formatStorageBytes(1023))
        assertEquals("1 KB", formatStorageBytes(1024))
        assertEquals("1.5 KB", formatStorageBytes(1536))
        assertEquals("1 MB", formatStorageBytes(1024L * 1024))
        assertEquals("512 MB", formatStorageBytes(StreamCacheLimit.Mb512.maxBytes))
        assertEquals("1.5 GB", formatStorageBytes(1536L * 1024 * 1024))
        assertEquals("2 GB", formatStorageBytes(StreamCacheLimit.Gb2.maxBytes))
    }
}
