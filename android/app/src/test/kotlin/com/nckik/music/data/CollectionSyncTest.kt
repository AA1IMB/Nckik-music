package com.nckik.music.data

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class CollectionSyncTest {
    @Test fun onlyPublicFieldsSurviveRoundTrip() {
        val input = Json.parseToJsonElement("""{"favorites":[{"id":"file:///private"},{"id":"ne:123","title":"测试","coverUrl":"https://example.org/private"}],"history":[{"id":"ne:99"}],"playlists":[]}""").jsonObject
        val packet = CollectionSync.packet(input, setOf("ne:123", "file:///private"), mapOf("ne:123" to -2.0, "file:///private" to 2.0))
        assertEquals(setOf("ne:123"), CollectionSync.played(packet))
        assertEquals(mapOf("ne:123" to -2.0), CollectionSync.offsets(packet))
        assertEquals(1, packet.getValue("favorites").jsonArray.size)
        assertFalse(packet.toString().contains("private"))
        assertFalse(packet.toString().contains("ne:99"))
        assertEquals(packet, CollectionSync.sanitize(packet))
    }
}
