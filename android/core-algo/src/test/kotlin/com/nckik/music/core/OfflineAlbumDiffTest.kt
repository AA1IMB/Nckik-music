package com.nckik.music.core

import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Test

class OfflineAlbumDiffTest {
    private val data = fixtureJson.parseToJsonElement(
        File(System.getProperty("nckik.fixtures.dir"), "offline-album-diff-296.json").readText()
    ).jsonObject
    private fun JsonObject.str(key: String) = getValue(key).jsonPrimitive.content
    private fun String.ids() = map { if (it == '!') "!" else "lan:" + it.toString().repeat(24) }

    @Test fun classification() {
        val pc = fixtureJson.decodeFromJsonElement<Map<String, OfflineAlbumDiff.PcItem>>(data.getValue("pc"))
        val phone = fixtureJson.decodeFromJsonElement<Map<String, OfflineAlbumDiff.PhoneCopy>>(data.getValue("phone"))
        for (row in data.getValue("cases").jsonArray) with(row.jsonObject) {
            val name = str("name")
            val items = str("pc").map { pc.getValue(it.toString()) }
            val copies = str("phone").map { phone.getValue(it.toString()) }
            val diff = OfflineAlbumDiff.classifyOfflineAlbumDiff(items, copies)
            assertEquals(name, diff, OfflineAlbumDiff.classifyOfflineAlbumDiff(items, copies))
            val groups = mapOf("missing" to diff.missing, "added" to diff.added, "changed" to diff.changed,
                "phoneOnly" to diff.phoneOnly, "unchanged" to diff.unchanged)
            for ((key, entries) in groups) assertEquals(name, str(key).ids(), entries.map { it.pcTrackId })
            fun bytes(key: String) = str(key).sumOf { pc.getValue(it.toString()).size }
            assertEquals(name, bytes("missing"), diff.missingBytes)
            assertEquals(name, bytes("added"), diff.addedBytes)
            assertEquals(name, bytes("changed"), diff.changedBytes)
            val count = str("missing").length + str("added").length + str("changed").length
            assertEquals(name, count + str("phoneOnly").length, diff.totalDiffCount)
            assertEquals(name, count > 0, diff.hasTransferableChanges)
            assertEquals(name, diff.totalDiffCount > 0, diff.hasChanges)
            assertEquals(name, str("missing").ids(), diff.defaultSelectedIds)
            val selected = str("selected").ids()
            fun subset(key: String) = str(key).ids().filter { it in selected }
            assertEquals(name, OfflineAlbumDiff.Selection(selected, subset("missing"), subset("added"),
                subset("changed"), str("estimatedBytes").toLong(), subset("changed").isNotEmpty()),
                OfflineAlbumDiff.summarizeSelection(diff, str("select").ids()))
        }
    }

    @Test fun preconditions() {
        for (row in data.getValue("checks").jsonArray) {
            val input = row.jsonObject.getValue("input").jsonObject
            val actual = OfflineAlbumDiff.checkDiffPreconditions(input.str("albumId"),
                input.getValue("phoneOwners").jsonArray.map { it.jsonPrimitive.content },
                input.str("connectedOwner"), input.str("pcSupported").toBoolean(), input.str("pcOnline").toBoolean())
            assertEquals(row.jsonObject.getValue("expected"), fixtureJson.encodeToJsonElement(actual))
        }
    }
}
