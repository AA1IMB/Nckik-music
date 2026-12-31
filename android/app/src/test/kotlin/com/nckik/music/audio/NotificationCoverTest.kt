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
}
