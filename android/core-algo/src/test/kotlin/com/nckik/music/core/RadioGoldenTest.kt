package com.nckik.music.core

import kotlinx.serialization.json.*
import org.junit.Test

class RadioGoldenTest {
    @Test fun sharedRadioCases() = verifyFixture("radio") { _, args ->
        val songs = args[0].jsonArray.map {
            val row = it.jsonObject
            Radio.Song(row.getValue("id").jsonPrimitive.content, row.getValue("artist").jsonPrimitive.content,
                row["favorite"]?.jsonPrimitive?.boolean ?: false,
                row["plays"]?.jsonPrimitive?.int ?: 0, row["seconds"]?.jsonPrimitive?.int ?: 0,
                row["artistPlays"]?.jsonPrimitive?.int ?: 0, row["skipped"]?.jsonPrimitive?.boolean ?: false)
        }
        val numbers = args[4].jsonArray.iterator()
        goldenJson(Radio.pick(songs, args[1].jsonArray.map { it.jsonPrimitive.content },
            args[2].jsonPrimitive.content, args[3].jsonPrimitive.int) { numbers.next().jsonPrimitive.double })
    }
}
