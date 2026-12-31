package com.nckik.music.ui.sheets

import com.nckik.music.data.SyncRow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class CollectionReviewTest {
    @Test fun singleLargePlaylistNeedsSearchOnEitherDevice() {
        val tracks = List(41) { """{"id":"ne:$it"}""" }.joinToString(",")
        val playlist = Json.parseToJsonElement("""{"name":"收藏","tracks":[$tracks]}""")
        val row = SyncRow("p|mix", "add", playlist, JsonNull, "pc")
        assertTrue(listOf(row).needsReviewSearch())
        assertTrue(listOf(row.copy(pc = JsonNull, phone = playlist)).needsReviewSearch())
        val played = SyncRow("r|ne:2", "add", JsonNull, JsonPrimitive(true), "phone")
        assertFalse(List(40) { played }.needsReviewSearch())
        assertTrue(List(41) { played }.needsReviewSearch())
    }

    @Test fun attentionFirstAndBothSidesSearchable() {
        val old = Json.parseToJsonElement("""{"name":"晨跑","tracks":[{"id":"ne:1","title":"Morning","artist":"艺人一"}]}""")
        val new = Json.parseToJsonElement("""{"name":"晚风","tracks":[{"id":"ne:2","title":"Evening","artist":"艺人二"}]}""")
        val conflict = SyncRow("p|mix", "conflict", old, new, "skip")
        val remove = SyncRow("o|ne:1", "remove", JsonNull, JsonPrimitive(1.2), "skip", suggested = "pc")
        val add = SyncRow("r|ne:2", "add", JsonNull, JsonPrimitive(true), "phone")
        val deferred = add.copy(key = "r|ne:3", pick = "skip")
        val source = listOf(add, deferred, remove, conflict)
        assertEquals(listOf(conflict, remove, deferred, add), source.sortedBy { it.reviewPriority() })
        for (query in listOf("歌单", "冲突", "晨跑", "晚风", "MORNING", "evening", "艺人二")) {
            assertTrue(query, conflict.matchesReview(query, emptyMap()))
        }
        assertFalse(conflict.matchesReview("无关", emptyMap()))
        assertTrue(remove.matchesReview("偏移", emptyMap()))
        assertTrue(add.matchesReview("曲名", mapOf("ne:2" to "曲名")))
        assertTrue(add.matchesReview("ne:2", emptyMap()))
        assertEquals("phone", source.first().pick)
    }
}
