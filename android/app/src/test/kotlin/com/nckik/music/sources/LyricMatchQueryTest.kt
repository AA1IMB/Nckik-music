package com.nckik.music.sources

import org.junit.Assert.assertEquals
import org.junit.Test

class LyricMatchQueryTest {
    @Test
    fun bilibiliRemovesVideoNoiseAndUploader() {
        assertEquals("晴天 周杰伦", defaultLyricMatchQuery(
            "【4K 修复】周杰伦《晴天》官方 MV 1080P 中文字幕", "音乐搬运站", true,
        ))
        assertEquals("4K", defaultLyricMatchQuery("  4K  ", "音乐搬运站", true))
    }

    @Test
    fun normalTracksTrimMetadataAndSkipUnknownArtist() {
        assertEquals("晴天 周杰伦", defaultLyricMatchQuery(" 晴天 ", " 周杰伦 ", false))
        assertEquals("晴天", defaultLyricMatchQuery(" 晴天 ", " 未知艺人 ", false))
        assertEquals("晴天", defaultLyricMatchQuery("晴天", "", false))
    }

    @Test
    fun blankTitleUsesOnlyAvailableMetadata() {
        assertEquals("周杰伦", defaultLyricMatchQuery(" ", "周杰伦", false))
        assertEquals("", defaultLyricMatchQuery("", "未知艺人", false))
        assertEquals("", defaultLyricMatchQuery("  ", "音乐搬运站", true))
    }

    @Test
    fun limitsQueryTo240Characters() {
        val limit = "歌".repeat(240)
        assertEquals(limit, defaultLyricMatchQuery(limit, "", false))
        assertEquals(limit, defaultLyricMatchQuery(limit + "名", "艺人", false))
        assertEquals(limit, defaultLyricMatchQuery(limit + "名", "上传者", true))
        assertEquals("歌名 " + "人".repeat(237), defaultLyricMatchQuery("歌名", "人".repeat(300), false))
    }
}
