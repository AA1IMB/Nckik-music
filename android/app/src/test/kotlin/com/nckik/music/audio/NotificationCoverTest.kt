package com.nckik.music.audio

import com.nckik.music.data.LocalTrack
import org.junit.Assert.*
import org.junit.Test

class NotificationCoverTest {
    private val track = LocalTrack("ne:7", "", "样本", "测试", "专辑", 10.0,
        coverUrl = "https://example.org/cover", albumArtUri = "//example.org/other")

    @Test fun sameAlbumDoesNotMixUpTracksOrEdits() {
        val key = notificationCoverKey(track)
        assertEquals(key, notificationCoverKey(track.copy(title = "修改标题")))
        assertNotEquals(key, notificationCoverKey(track.copy(id = "ne:8")))
        assertNotEquals(key, notificationCoverKey(track.copy(tagRevision = 1)))
        assertNotEquals(key, notificationCoverKey(track.copy(coverUrl = null)))
    }

    @Test fun blankOrStaleAddressAllowsFallbackButPrivateTracksStayPrivate() {
        assertEquals(listOf("https://example.org/cover", "https://example.org/other"), notificationCoverUrls(track))
        assertEquals(listOf("https://example.org/other"), notificationCoverUrls(track.copy(coverUrl = "")))
        assertTrue(notificationCoverUrls(track.copy(id = "wd:private")).isEmpty())
    }

    @Test fun stagedAppendSurvivesAnotherTimelineAndTagEdit() {
        val tracks = NotificationArtworkTracks<String>()
        val other = track.copy(id = "ne:8")
        val edited = track.copy(tagRevision = 2)
        tracks.stage(mapOf("A" to track))
        tracks.stage(mapOf("B" to other))
        tracks.commit(mapOf("A" to track))
        tracks.stage(mapOf("新标签" to edited))
        tracks.commit(mapOf("新标签" to edited))
        assertNull(tracks["A"])
        assertSame(other, tracks["B"])
        assertSame(edited, tracks["新标签"])
        tracks.commit(mapOf("B" to other))
        tracks.commit(emptyMap())
        assertNull(tracks["B"])
    }

    @Test fun transitionAndRapidReturnRejectLateResults() {
        val first = NotificationCoverRequest("A", 1)
        val second = NotificationCoverRequest("B", 2)
        val returned = NotificationCoverRequest("A", 1)
        assertEquals("占位", first.image("B", 2, "旧图", "占位"))
        assertFalse(first.accepts(second, "B", 2))
        assertFalse(first.accepts(returned, "A", 1))
        assertFalse(returned.accepts(returned, "A", 3))
        assertTrue(returned.accepts(returned, "A", 1))
    }

    @Test fun failedRemoteDisplaysPlaceholderUntilBoundedRetrySucceeds() {
        val request = NotificationCoverRequest("A", 1)
        assertNull(request.retryDelay(0, false))
        assertEquals(1500L, request.retryDelay(0, true))
        assertEquals(5000L, request.retryDelay(1, true))
        assertNull(request.retryDelay(2, true))
        assertEquals("占位", request.image("A", 1, null, "占位"))
        assertEquals("新图", request.image("A", 1, "新图", "占位"))
        assertEquals("占位", request.image(null, null, "新图", "占位"))
    }
}
