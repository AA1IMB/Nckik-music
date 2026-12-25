package com.nckik.music.ui

import com.nckik.music.ui.sheets.artistNames
import org.junit.Assert.assertEquals
import org.junit.Test

class ArtistSheetTest {
    @Test fun multipleArtistsAndUploaderNames() {
        assertEquals(listOf("甲", "乙"), artistNames("甲 / 乙 / 甲", "netease"))
        assertEquals(listOf("甲", "乙"), artistNames("甲/乙", "qq"))
        assertEquals(listOf("AC/DC"), artistNames("AC/DC", "local"))
        assertEquals(listOf("甲 / 乙"), artistNames("甲 / 乙", "bilibili"))
        assertEquals(emptyList<String>(), artistNames("   ", "local"))
    }
}
