package com.nckik.music.ui

import com.nckik.music.data.*
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class OfflineTransfersTest {
    private val pc = LanLinkTarget("192.168.1.5", 3333, "secret-token", "e".repeat(64))
    private val songs = (1..3).map {
        LanTrackItem("lan:" + it.toString().repeat(24), "第${it}首", canSave = true).playable()
    }

    private fun saveLocally(dir: File, song: LocalTrack): LocalTrack {
        val sha = "f".repeat(64)
        val file = dir.resolve("$sha.wav")
        file.writeBytes(byteArrayOf(1, 2, 3))
        return song.copy(id = "pcfile:$sha:${song.id.substringAfter(':')}", sourceId = "local",
            fileSize = 3, fileName = file.name, uri = "content://test/${file.name}")
    }

    private suspend fun OfflineTransfers.waitIdle() = withTimeout(5000) { status.first { !it.busy } }

    @Test fun retryAfterRestartUsesOriginalOrderAndSkipsCompletedFiles() = runBlocking {
        val dir = Files.createTempDirectory("pc-restart").toFile()
        try {
            val journal = OfflineJournal(dir)
            val library = mutableListOf<LocalTrack>()
            val store = AppPreferencesStore(dir)
            val calls = mutableListOf<String>()
            var fail = true
            fun controller(server: LanLinkTarget) = OfflineTransfers(this, journal, dir, { library }, { server },
                { _, song, progress ->
                    calls.add(song.title)
                    if (song == songs[1] && fail) throw LanTransferException("文件已更改")
                    progress(80)
                    saveLocally(dir, song).also { library.add(it) }
                },
                { name, id, saved ->
                    store.createFromTracks(name, saved, id)
                    store.createFromTracks(name, saved, id)
                    Unit
                })
            val first = controller(pc)
            first.restore()
            first.start(songs, "顺序测试")
            assertEquals(songs[1].title, first.waitIdle().titles)
            assertEquals(2, library.size)
            assertFalse(dir.resolve("pc-save.json").readText().contains(pc.token))
            assertTrue(store.loadUserLists()["playlists"]!!.jsonArray.isEmpty())
            val other = controller(pc.copy(pin = "a".repeat(64)))
            other.restore()
            other.start()
            assertTrue(other.waitIdle().message.contains("原电脑"))
            assertEquals(3, calls.size)
            fail = false
            val next = controller(pc.copy(port = 4444, host = "192.168.1.20"))
            next.restore()
            assertTrue(next.status.value.pending)
            next.start()
            assertFalse(next.waitIdle().pending)
            assertEquals(songs.map { it.title } + songs[1].title, calls)
            val list = store.loadUserLists()["playlists"]!!.jsonArray.single().jsonObject
            assertEquals(songs.map { it.title }, list["tracks"]!!.jsonArray.map { it.jsonObject["title"]!!.jsonPrimitive.content })
            assertNull(journal.restore())
            assertEquals(1, dir.listFiles()!!.count { it.extension == "wav" })
        } finally { dir.deleteRecursively() }
    }

    @Test fun pauseResumeAndDiscardNeverRemoveSavedFiles() = runBlocking {
        val dir = Files.createTempDirectory("pc-pause").toFile()
        try {
            val journal = OfflineJournal(dir)
            val library = mutableListOf<LocalTrack>()
            val reached = CompletableDeferred<Unit>()
            val controller = OfflineTransfers(this, journal, dir, { library }, { pc }, { _, song, _ ->
                if (song == songs[1]) {
                    reached.complete(Unit)
                    awaitCancellation()
                }
                saveLocally(dir, song).also { library.add(it) }
            }, { _, _, _ -> fail("普通保存不创建歌单") })
            controller.restore()
            controller.start(songs)
            withTimeout(5000) { reached.await() }
            controller.pause()
            assertTrue(controller.waitIdle().pending)
            assertEquals(1, library.size)
            val old = journal.restore()!!
            assertEquals(setOf(0), journal.completed(old, library, dir).keys)
            assertTrue(journal.completed(old, emptyList(), dir).isEmpty())
            controller.discard()
            assertFalse(controller.waitIdle().pending)
            assertNull(journal.restore())
            assertTrue(dir.resolve(library.single().fileName).isFile)
        } finally { dir.deleteRecursively() }
    }

    @Test fun rejectWrongSessionAndInvalidEntries() {
        val temp = pc.copy(pin = "")
        assertNotEquals(temp.offlineIdentity(), temp.copy(token = "new").offlineIdentity())
        assertNotEquals(temp.offlineIdentity(), temp.copy(port = 8888).offlineIdentity())
        for (bad in listOf("ne:1", "lan:../a", "wd:123", "nd:123")) {
            assertThrows(IllegalArgumentException::class.java) {
                OfflinePlan.create(pc, listOf(songs[0].copy(id = bad)), null)
            }
        }
        assertThrows(IllegalArgumentException::class.java) {
            OfflinePlan.create(pc, listOf(songs[0].copy(startSec = 1.0)), null)
        }
    }
}
