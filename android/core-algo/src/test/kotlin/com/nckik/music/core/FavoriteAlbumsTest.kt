package com.nckik.music.core

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class FavoriteAlbumsTest {
    private val f = FavoriteAlbums
    private fun JsonElement.value(): Any? = when (this) {
        is JsonObject -> row()
        is JsonArray -> map { it.value() }
        JsonNull -> null
        is JsonPrimitive -> if (isString) content else booleanOrNull ?: longOrNull ?: doubleOrNull
    }
    private fun JsonElement.row(): LibraryTrack = jsonObject.mapValues { it.value.value() }
    private fun JsonElement.tracks() = jsonArray.map { it.row() }

    @Test fun golden() = verifyFixture("favorite-albums-296") { op, args ->
        when (op) {
            "key" -> goldenJson(f.albumKey(args[0].row()))
            "cover" -> goldenJson(f.sanitizeRecord(args[0].row())!!["coverUrl"].toString())
            "query" -> goldenJson(f.queryFavorites(f.normalizeStore(args[0].row()),
                args[1].jsonObject.mapValues { it.value.jsonPrimitive.content },
                args[2].jsonPrimitive.content, args[3].jsonPrimitive.content).items.map {
                    it["album"].toString() + ":" + it["status"]
                })
            "plan" -> goldenJson(f.buildAlbumPlaybackPlan(args[0].tracks()).playable.map { it["id"].toString() })
            "resolve" -> f.resolveLocalAlbum(args[0].row(), args[1].tracks()).let {
                goldenJson(listOf(it.foundCount,it.playableCount,it.unplayableCount,it.candidates.size))
            }
            else -> error(op)
        }
    }
    @Test fun updateAndRebind() {
        val a = mapOf("album" to "甲", "year" to 2020)
        val b = a + ("year" to 2022)
        val s = f.upsert(f.upsert(FavoriteAlbums.Store(), a, 1), a, 2)
        assertEquals(2L, s.items.single()["updatedAt"])
        val both = f.upsert(s,b,3)
        assertEquals(2, both.items.size)
        val next = f.rebindRecord(both,f.albumKey(a),b,4).items.single()
        assertEquals(1L,next["favoritedAt"])
        assertEquals("2022",next["year"])
    }
    @Test fun credentials() {
        val refs = listOf(mapOf("id" to "privaudio://session")) + List(350) { mapOf("id" to "a") }
        val record = f.sanitizeRecord(mapOf("album" to "甲", "tracks" to refs,
            "coverUrl" to "https://u:p@example.org/x.jpg", "alias" to "cookie=secret"))!!
        assertEquals(300,(record["trackRefs"] as List<*>).size)
        assertFalse(record.toString().contains("secret"))
        assertEquals("",record["coverUrl"])
    }
}
