package com.nckik.music.data

import org.junit.Assert.*
import org.junit.Test

class RadioRecordsTest {
    @Test fun resettingOneSourcePreservesOtherSourcesAndSharedAliases() {
        val identity = "song|同曲|同歌手"
        val ne = RadioRecords.keys("ne:1", identity)
        val qq = RadioRecords.keys("qq:12345678", identity)
        val local = RadioRecords.keys("pcfile:示例", "song|本地|歌手")
        val next = RadioRecords.reset(ne + qq + local, "netease")
        assertEquals(qq + local, next)
        assertFalse(RadioRecords.reset(next, "qq").contains(identity))
        assertEquals(local, RadioRecords.clean(next - "qq:12345678"))
    }

    @Test fun feedbackAssociationsNeverTravelWithRadioIds() {
        val records = RadioRecords.keys("ne:1", "song|私人|歌手") + RadioRecords.keys("nd:private", "song|收藏|私有")
        val data = PhoneCollection(com.nckik.music.core.PlaylistCodec.normalizeUserLists(null), emptyMap(),
            kotlinx.serialization.json.JsonObject(emptyMap()), records, records)
        val view = CollectionDelta.project(data, emptySet(), false)
        assertEquals(setOf("r|ne:1", "d|ne:1"), view.values.keys)
        assertTrue(RadioRecords.reset(setOf("ne:2", "song|旧版|别名"), "netease").isEmpty())
    }
}
