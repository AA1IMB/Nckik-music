package com.nckik.music.data

import com.nckik.music.core.PlaylistCodec
import java.io.File
import java.nio.file.Files
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class CollectionBridgeTest {
    private fun packet(s: String) = Json.parseToJsonElement(s).jsonObject
    private fun empty() = PhoneCollection(PlaylistCodec.normalizeUserLists(null), emptyMap(), JsonObject(emptyMap()), emptySet(), emptySet())
    private fun patch(data: PhoneCollection, changes: String) = CollectionDelta.apply(data, packet(changes))

    @Test fun sharedDeltaExamples() {
        val inputs = Json.parseToJsonElement(File("../../player/core/fixtures/collection-v2.json").readText()).jsonArray
        for (sample in inputs) {
            val row = sample.jsonObject
            val key = row.syncText("key")
            val base = row["base"] ?: JsonNull
            val pc = row["pc"] ?: JsonNull
            val phone = row["phone"] ?: JsonNull
            for (v in listOf(pc, phone, base)) CollectionDelta.valid(key, v, emptySet(), false)
            fun asMap(v: JsonElement) = if (v.absent()) emptyMap() else mapOf(key to v)
            val changed = CollectionDelta.diff(asMap(base), asMap(phone), CollectionDelta.scopes.toSet(), emptySet())
            assertEquals(!CollectionDelta.same(key, base, phone), key in changed)
            val input = CollectionDelta.apply(empty(), asMap(phone))
            val result = CollectionDelta.apply(input, mapOf(key to pc))
            val projection = CollectionDelta.project(result, emptySet(), false)
            assertTrue(key, CollectionDelta.same(key, pc, projection.values[key]))
            assertTrue(CollectionDelta.diff(asMap(pc), projection.values, CollectionDelta.scopes.toSet(), emptySet()).isEmpty())
        }
    }

    @Test fun untrustedFieldsAndUnmappedLists() {
        val data = patch(empty(), """{"f|ne:1":{"id":"ne:1","coverUrl":"https://private","title":"file:///secret"},"p|a":{"name":"本地","tracks":[]}}""")
        val view = CollectionDelta.project(data, emptySet(), false)
        assertFalse(view.values.toString().contains("secret"))
        assertFalse(view.values.toString().contains("private"))
        val mixed = data.copy(lists = packet("""{"playlists":[{"id":"a","name":"本地","tracks":[{"id":"content://private"}]}]}"""))
        val projected = CollectionDelta.project(mixed, emptySet(), false)
        assertEquals(setOf("p|a"), projected.blocked)
        assertFalse("p|a" in CollectionDelta.diff(view.values, projected.values, setOf("playlists"), projected.blocked))
        for (v in listOf("""{"f|ne:2":{"id":"ne:1"}}""", """{"o|ne:1":16}""", """{"p|a":{"name":"非法","tracks":[{"id":"lan:000000000000000000000001"}]}}""",
            """{"b|ne:1":{"key":"file:///secret"}}""", """{"o|file:///secret":0.1}""")) {
            assertThrows(IllegalArgumentException::class.java) { patch(data, v) }
        }
    }

    @Test fun projectionUsesVerifiedSourceAndRejectsAmbiguity() {
        val pin = "c".repeat(64)
        val song = LocalTrack("pcfile:" + "d".repeat(64) + ":" + "a".repeat(24), "content://test", "本地", "", "", 0.0, offlineOwner = pin)
        val key = "lan:" + "a".repeat(24)
        assertEquals(mapOf(key to song.id), CollectionDelta.copies(listOf(song), pin))
        assertTrue(CollectionDelta.copies(listOf(song), "e".repeat(64)).isEmpty())
        assertTrue(CollectionDelta.copies(listOf(song, song), pin).isEmpty())
        val data = empty().copy(copies = mapOf(key to song.id))
        val result = patch(data, """{"f|$key":{"id":"$key","title":"本地"}}""")
        assertEquals(song.id, result.lists.getValue("favorites").jsonArray.single().jsonObject.syncText("id"))
        assertEquals(setOf("f|$key"), CollectionDelta.project(result, setOf(key), false).values.keys)
    }

    @Test fun bindingOnVerifiedOfflineCopySurvivesRestart() {
        val dir = Files.createTempDirectory("sync-pcfile").toFile()
        try {
            val id = "pcfile:" + "b".repeat(64) + ":" + "a".repeat(24)
            val key = "lan:" + "a".repeat(24)
            val data = empty().copy(copies = mapOf(key to id))
            val withLyrics = patch(data, """{"b|$key":{"key":"ne:7","saveTr":true}}""")
            LyricMatchStore(dir).syncBindings(data.bindings, withLyrics.bindings) {}
            val loaded = LyricMatchStore(dir).exportBindings()
            assertEquals("ne:7", loaded.getValue(id).jsonObject.syncText("key"))
            assertTrue(PlaylistCodec.normalizeLyricBindings(loaded).isEmpty())
        } finally { dir.deleteRecursively() }
    }

    @Test fun rejectsReversedDirectionAndHiddenRemoval() {
        val dir = Files.createTempDirectory("sync-check").toFile()
        try {
            val data = patch(empty(), """{"f|ne:1":{"id":"ne:1"}}""")
            val target = LanLinkTarget("localhost", 1, "test", "c".repeat(64))
            val peer = CollectionBridge(CollectionJournal(dir), { data }, { _, _ -> fail("不能写入") }) { _, body ->
                if (body.syncText("op") == "hello") packet("""{"copies":[],"localLists":false}""")
                else packet("""{"ticket":"11111111-1111-4111-8111-111111111111","first":true,"common":{},"excluded":0,"rows":[
                    {"key":"f|ne:1","kind":"add","pc":null,"phone":{"id":"ne:1"},"pick":"pc","suggested":"pc"}]}""")
            }
            assertThrows(IllegalArgumentException::class.java) { runBlocking { peer.preview(target, setOf("favorites")) } }
        } finally { dir.deleteRecursively() }
    }

    @Test fun journalRejectsMissingSidesBadKeysAndInvalidScopes() {
        val dir = Files.createTempDirectory("sync-journal").toFile()
        try {
            val pin = "f".repeat(64)
            val journal = CollectionJournal(dir)
            val file = dir.resolve("collection-$pin.json")
            val before = mapOf("f|ne:1" to JsonNull)
            val after = packet("""{"f|ne:1":{"id":"ne:1"}}""")
            val tx = CollectionIntent("10000000-0000-4000-8000-000000000001", setOf("favorites"), true, before, after)
            val book = CollectionBook(tx.ticket, after, tx.scope, undo = CollectionUndo(before, after), intent = tx)
            journal.save(pin, book)
            assertEquals(book, journal.read(pin))
            for (bad in listOf(
                book.copy(revision = "损坏"), book.copy(at = -1L), book.copy(scope = emptySet()),
                book.copy(base = before), book.copy(deleted = setOf("r|file:///song")),
                book.copy(base = packet("""{"f|ne:1":{"id":"ne:2"}}""")),
                book.copy(undo = CollectionUndo(before, emptyMap())),
                book.copy(undo = CollectionUndo(before, packet("""{"f|ne:1":false}"""))),
                book.copy(intent = tx.copy(before = emptyMap())), book.copy(intent = tx.copy(ticket = "")),
                book.copy(intent = tx.copy(scope = setOf("lyrics"))),
            )) {
                journal.save(pin, bad)
                val stored = file.readText()
                assertThrows(LanTransferException::class.java) { journal.read(pin) }
                assertEquals(stored, file.readText())
            }
            // 设备断开后仍能检查本地副本的同步记录，写回时必须重新验证映射。
            val localId = "lan:" + "c".repeat(24)
            val local = mapOf("f|$localId" to buildJsonObject { put("id", localId) })
            journal.save(pin, book.copy(base = local, undo = null, intent = null))
            assertEquals(local, journal.read(pin).base)
            assertThrows(IllegalArgumentException::class.java) { CollectionDelta.apply(empty(), local) }
        } finally { dir.deleteRecursively() }
    }

    @Test fun largeCollectionKeepsOrderAndComputesOnlyTheNewOffset() {
        val favorites = (1..2500).map { i -> buildJsonObject { put("id", "ne:$i"); put("title", "样例 $i") } }
        val repeated = List(2000) { favorites[it % 977] }
        val changes = buildJsonObject {
            favorites.forEachIndexed { i, track -> put("f|ne:${i + 1}", track) }
            put("p|mixed", buildJsonObject { put("name", "循环队列"); put("tracks", JsonArray(repeated)) })
            for (i in 1..10000) put("r|ne:$i", true)
        }
        val merged = CollectionDelta.apply(empty(), changes)
        val first = CollectionDelta.project(merged, emptySet(), false).values
        assertEquals(12501, first.size)
        val saved = first.getValue("p|mixed").jsonObject.getValue("tracks").jsonArray
        assertEquals(repeated.map { it["id"] }, saved.map { it.jsonObject["id"] })
        val scopes = CollectionDelta.scopes.toSet()
        assertTrue(CollectionDelta.diff(changes, first, scopes, emptySet()).isEmpty())
        val changed = merged.copy(offsets = mapOf("ne:12" to -0.7))
        val second = CollectionDelta.project(changed, emptySet(), false).values
        assertEquals(mapOf("o|ne:12" to JsonPrimitive(-0.7)), CollectionDelta.diff(first, second, scopes, emptySet()))
        val full = (1..100).associate { "p|$it" to packet("""{"name":"新歌单","tracks":[]}""") }
        assertThrows(LanTransferException::class.java) { CollectionDelta.apply(merged, full) }
        assertEquals(1, merged.lists.getValue("playlists").jsonArray.size)
    }

    @Test fun rollbackOnWriteFailurePreservesHistoryAndLyrics() {
        val dir = Files.createTempDirectory("collection-store").toFile()
        try {
            val store = AppPreferencesStore(dir)
            val lyrics = LyricMatchStore(dir)
            val old = empty()
            val updated = patch(old, """{"f|ne:1":{"id":"ne:1"},"o|ne:1":1.5,"b|ne:1":{"key":"ne:2"}}""")
            store.recordHistory(LocalTrack("ne:5", "", "播放中", "", "", 10.0))
            assertThrows(java.io.IOException::class.java) {
                store.applyCollection(old, updated, lyrics) { throw java.io.IOException("空间不足") }
            }
            assertTrue(lyrics.exportBindings().isEmpty())
            assertTrue(store.loadSettings().lyricOffsets.isEmpty())
            assertTrue(store.loadUserLists().getValue("favorites").jsonArray.isEmpty())
            store.applyCollection(old, updated, lyrics) {}
            assertEquals(1, store.loadUserLists().getValue("history").jsonArray.size)
            assertEquals("ne:2", lyrics.load("ne:1")?.candidateId)
            assertEquals(mapOf("ne:1" to 1.5), store.loadSettings().lyricOffsets)
            assertThrows(LanTransferException::class.java) { store.applyCollection(old, updated, lyrics) {} }
        } finally { dir.deleteRecursively() }
    }

    @Test fun repeatedPlaylistEntriesAreRemovedByPosition() {
        val dir = Files.createTempDirectory("sync-repeats").toFile()
        try {
            val store = AppPreferencesStore(dir)
            val withRepeats = patch(empty(), """{"p|shared":{"name":"合辑","tracks":[{"id":"ne:1"},{"id":"ne:2"},{"id":"ne:1"},{"id":"ne:3"}]}}""")
            store.saveUserLists(withRepeats.lists)
            fun rows() = store.loadListsForSync().getValue("playlists").jsonArray.single()
                .jsonObject.getValue("tracks").jsonArray.map { it.jsonObject }
            val old = rows()
            assertEquals(4, old.size)
            store.removeTrackFromCustomPlaylist("shared", 2, old)
            assertEquals(listOf("ne:1", "ne:2", "ne:3"), rows().map { it.syncText("id") })
            assertThrows(IllegalArgumentException::class.java) { store.removeTrackFromCustomPlaylist("shared", 2, old) }
            assertEquals(3, rows().size)
        } finally { dir.deleteRecursively() }
    }

    @Test fun unreadableFilesNeverBecomeDeletions() {
        val dir = Files.createTempDirectory("sync-corrupt").toFile()
        try {
            val store = AppPreferencesStore(dir)
            val lyrics = LyricMatchStore(dir)
            val before = empty()
            val after = patch(before, """{"f|ne:2":{"id":"ne:2","title":"新收藏"}}""")
            assertEquals(before.lists, store.loadListsForSync())
            assertTrue(lyrics.exportBindings(strict = true).isEmpty())
            val lists = dir.resolve("user_lists.json")
            for (raw in listOf("{", "{}", """{"favorites":[{"id":""}],"playlists":[]}""",
                """{"favorites":[],"playlists":[{"id":"a","name":"收藏","tracks":[{}]}]}""")) {
                lists.writeText(raw)
                assertThrows(LanTransferException::class.java) { store.loadListsForSync() }
                assertThrows(LanTransferException::class.java) { store.applyCollection(before, after, lyrics) {} }
                assertEquals(raw, lists.readText())
            }
            store.saveUserLists(before.lists)
            dir.resolve("settings.json").writeText("{")
            assertThrows(LanTransferException::class.java) { store.applyCollection(before, after, lyrics) {} }
            assertEquals(before.lists, store.loadListsForSync())
            lyrics.saveCleared("ne:2")
            dir.resolve("lyric_matches").listFiles()!!.single().writeText("{")
            assertThrows(LanTransferException::class.java) { lyrics.exportBindings(strict = true) }
            assertTrue(lyrics.exportBindings().isEmpty())
        } finally { dir.deleteRecursively() }
    }

    @Test fun realServerPreviewRecoveryAndRecheck() = runBlocking {
        val tools = File("../../player/tools")
        org.junit.Assume.assumeTrue(tools.resolve("../node_modules/node-forge").isDirectory)
        val process = ProcessBuilder("node", "lan-test-server.cjs").directory(tools).start()
        val dir = Files.createTempDirectory("collection-interop").toFile()
        try {
            val link = LanLinkClient.parseAndValidatePairUrl(process.inputStream.bufferedReader().readLine())
            val target = LanLinkClient.enroll(link, "测试手机")
            assertTrue("collection-v2" in LanLinkClient.fetchInfo(target).capabilities)
            val scope = CollectionDelta.scopes.toSet()
            var data = patch(empty(), """{"p|desktop":{"name":"手机歌单","tracks":[{"id":"ne:101"}]},"o|ne:25":-1.5}""")
            var lost = "commit"
            val packets = mutableListOf<JsonObject>()
            fun bridge() = CollectionBridge(CollectionJournal(dir), { data }, { old, next ->
                assertEquals(old, data)
                data = next
            }) { pc, body ->
                packets += body
                val result = LanLinkClient.collectionDelta(pc, body)
                if (body.syncText("op") == lost) {
                    lost = ""
                    throw LanTransferException("网络中断")
                }
                result
            }
            val first = bridge().preview(target, scope)
            assertTrue(first.first)
            assertEquals(1, first.needsReview)
            assertEquals(0, data.played.size)
            assertThrows(LanTransferException::class.java) { runBlocking { bridge().preview(target, scope, auto = true) } }
            assertThrows(LanTransferException::class.java) { runBlocking { bridge().commit(target, first, mapOf("p|desktop" to "copy")) } }
            val next = bridge().preview(target, scope)
            assertFalse(next.first)
            assertEquals(emptyList<SyncRow>(), next.rows)
            assertTrue(packets.last().getValue("changes").jsonObject.isEmpty())
            assertEquals(2, data.lists.getValue("playlists").jsonArray.size)
            assertTrue("ne:999" in data.played && "ne:888" in data.disliked)
            assertEquals("ne:25", data.bindings.getValue("ne:15").jsonObject.syncText("key"))
            data = patch(data, """{"f|ne:15":null,"o|ne:25":0.1}""")
            val change = bridge().preview(target, scope, auto = true)
            assertEquals(2, packets.last().getValue("changes").jsonObject.size)
            assertEquals(1, change.needsReview)
            bridge().commit(target, change, emptyMap(), auto = true)
            val delete = bridge().preview(target, scope)
            assertEquals("remove", delete.rows.single().kind)
            lost = "ack"
            assertThrows(LanTransferException::class.java) {
                runBlocking { bridge().commit(target, delete, mapOf("f|ne:15" to "phone")) }
            }
            // 确认丢失后又修改了同一项，恢复时应留下这次新编辑，不能重放之前的删除。
            data = patch(data, """{"f|ne:15":{"id":"ne:15","title":"重新收藏"}}""")
            val recollect = bridge().preview(target, scope)
            assertEquals("conflict", recollect.rows.single().kind)
            bridge().commit(target, recollect, mapOf("f|ne:15" to "phone"))
            assertFalse("f|ne:15" in CollectionJournal(dir).read(target.pin).deleted)
            assertTrue(bridge().preview(target, scope).rows.isEmpty())
            val stale = bridge().preview(target, scope)
            data = patch(data, """{"o|ne:25":0.8}""")
            assertThrows(LanTransferException::class.java) {
                runBlocking { bridge().commit(target, stale, emptyMap()) }
            }
            val undo = bridge().restorePlan(target.pin)
            assertTrue(undo.rows.isNotEmpty())
            bridge().restore(undo)
            assertEquals(0.8, data.offsets.getValue("ne:25"), 0.0)
            assertNull(CollectionJournal(dir).read(target.pin).undo)
            val hearts = bridge().preview(target, setOf("favorites"))
            data = patch(data, """{"r|ne:48":true,"o|ne:25":1.2}""")
            // 恢复手机记录产生了新的取消红心操作，也必须明确确认。
            assertEquals("remove", hearts.rows.single().kind)
            assertEquals("skip", hearts.rows.single().pick)
            bridge().commit(target, hearts, mapOf("f|ne:15" to "phone"))
            assertTrue("ne:48" in data.played)
            assertEquals(1.2, data.offsets.getValue("ne:25"), 0.0)
            // 只跳过一项，下一轮自动补齐其余新增，跳过的项仍需手动选择。
            data = patch(data, """{"f|ne:901":{"id":"ne:901","title":"稍后确认"}}""")
            val scopeHearts = setOf("favorites")
            val deferred = bridge().preview(target, scopeHearts)
            bridge().commit(target, deferred, mapOf("f|ne:901" to "skip"))
            data = patch(data, """{"f|ne:902":{"id":"ne:902","title":"普通新增"}}""")
            val automatic = bridge().preview(target, scopeHearts, auto = true)
            assertEquals(1, automatic.needsReview)
            bridge().commit(target, automatic, emptyMap(), auto = true)
            val manual = bridge().preview(target, scopeHearts)
            val row = manual.rows.single()
            assertEquals("f|ne:901", row.key)
            assertEquals(listOf("skip", "phone"), row.options)
            bridge().commit(target, manual, mapOf(row.key to "phone"))
            assertTrue(bridge().preview(target, scopeHearts).rows.isEmpty())
        } finally {
            dir.deleteRecursively()
            process.outputStream.close()
            if (!process.waitFor(3, TimeUnit.SECONDS)) process.destroyForcibly()
        }
    }
}
