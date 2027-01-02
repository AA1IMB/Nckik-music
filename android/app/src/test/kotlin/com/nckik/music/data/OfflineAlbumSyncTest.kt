package com.nckik.music.data

import com.nckik.music.core.OfflineAlbumDiff
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class OfflineAlbumSyncTest {
    @get:Rule val temp = TemporaryFolder()
    private val dir get() = temp.root
    private val key = "lan:" + "a".repeat(24)
    private val pc = LanLinkTarget("127.0.0.1", 1234, "test", "b".repeat(64))
    private val info = LanLinkInfo("2.9.6", "电脑", listOf("offline-album-diff"), 3)
    private val bytes = byteArrayOf(1, 2, 3)
    private val sha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    private val manifest = OfflineManifest(3, "\"$sha\"", sha, "mp3")
    private fun song(n: Int) = LanOfflineAlbumTrack("lan:" + n.toString().repeat(24), "歌曲$n",
        3, manifest.etag, sha, "mp3", canSave = true, offlineAlbum = key)
    private fun copy(n: Int, hash: String = "c".repeat(64)) = LocalTrack(
        "pcfile:$hash:" + n.toString().repeat(24), "content://本地/$hash", "歌曲$n", "", "专辑", 5.0,
        fileName = "$hash.mp3", fileSize = 3, albumId = key, offlineOwner = pc.pin)
    private fun check(tracks: List<LocalTrack>, vararg songs: LanOfflineAlbumTrack) =
        checkOfflineAlbumDiff(dir, tracks, pc, { info }) { _, _ ->
            LanOfflineAlbumResponse(LanOfflineAlbumMeta(key, total = songs.size), songs.toList())
        }

    @Test fun 分类选择与只读检查() = runBlocking {
        val old = copy(1)
        dir.resolve(old.fileName).writeBytes(bytes)
        val result = check(listOf(old, copy(2, "d".repeat(64)), copy(4)), song(1), song(2), song(3))
        assertEquals(setOf(song(2).id), result.defaultSelectedIds)
        assertEquals(song(1).id, result.diff.changed.single().pcTrackId)
        assertEquals(song(3).id, result.diff.added.single().pcTrackId)
        assertEquals(song(4).id, result.diff.phoneOnly.single().pcTrackId)
        val selected = OfflineAlbumDiff.summarizeSelection(result.diff, (1..4).map { song(it).id })
        assertEquals(9L, selected.estimatedBytes)
        assertTrue(selected.needsOverwriteConfirm)
        dir.resolve(copy(1, sha).fileName).writeBytes(bytes)
        var downloads = 0
        repeat(2) {
            val same = check(listOf(copy(1, sha)), song(1))
            assertFalse(same.diff.hasChanges)
            syncOfflineAlbum(same, setOf(song(1).id), true) { _, _, _, _ -> downloads++; false }
        }
        assertEquals(0, downloads)
    }

    @Test fun 确认校验与延后切换() = runBlocking {
        val old = copy(1)
        val file = dir.resolve(old.fileName).apply { writeBytes(byteArrayOf(3, 2, 1)) }
        val result = check(listOf(old), song(1))
        val ids = setOf(song(1).id)
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { syncOfflineAlbum(result, ids, false) { _, _, _, _ -> error("不能下载") } }
        }
        val saved = copy(1, sha)
        val refs = JsonArray(listOf(old.toTrackReference()))
        val lists = buildJsonObject {
            put("favorites", refs)
            put("playlists", JsonArray(listOf(buildJsonObject { put("tracks", refs) })))
        }
        val summary = syncOfflineAlbum(result, ids, true) { item, prior, _, _ ->
            item.verify(manifest)
            OfflineMusic.save(dir, manifest, {}, {}) { _, consume -> consume(bytes.inputStream()) }
            val pending = PendingOfflineReplacement(prior!!, saved)
            assertFalse(pending.ready(listOf(old), old.id))
            OfflineMusic.manage(dir, listOf(old, saved), clearUnused = true)
            assertTrue(file.exists())
            assertFalse(pending.ready(emptyList(), null))
            assertTrue(pending.ready(listOf(old), null))
            assertTrue(pending.ready(listOf(old), "下一首"))
            val next = replaceOfflineReferences(lists, old, saved)
            assertFalse(next.toString().contains(old.id))
            assertEquals(2, next.toString().split(saved.id).size - 1)
            OfflineMusic.manage(dir, listOf(saved), listOf(old))
            assertFalse(file.exists())
            assertArrayEquals(bytes, dir.resolve(saved.fileName).readBytes())
            true
        }
        assertTrue(summary.contains("延后替换 1 首"))
    }

    @Test fun 传输失败不得覆盖旧文件() = runBlocking {
        val old = copy(1)
        val original = byteArrayOf(9, 8, 7)
        val file = dir.resolve(old.fileName).apply { writeBytes(original) }
        val result = check(listOf(old), song(1))
        for (mode in 0..5) {
            try {
                val summary = syncOfflineAlbum(result, setOf(song(1).id), true) { item, _, _, _ ->
                    if (mode == 0) item.verify(manifest.copy(size = 4))
                    if (mode == 1) throw IOException()
                    if (mode == 2) throw LanTransferException("撤权", true)
                    val version = if (mode == 3) manifest.copy(size = Long.MAX_VALUE) else manifest
                    OfflineMusic.save(dir, version, { if (mode == 4) throw CancellationException() }, {}) {
                        _, consume -> consume(original.inputStream())
                    }
                    error("不应切换")
                }
                assertTrue(summary.contains("失败 1 首"))
                assertNotEquals(4, mode)
            } catch (_: CancellationException) {
                assertEquals(4, mode)
            }
            assertArrayEquals(original, file.readBytes())
        }
    }

    @Test fun 不可核对时不得生成差异() {
        for (status in listOf(0, 403, 404, 503, 409, 429)) {
            val error = assertThrows(AlbumUnavailable::class.java) {
                checkOfflineAlbumDiff(dir, listOf(copy(1)), pc, { info }) { _, _ -> throw albumError(status) }
            }
            assertEquals(albumError(status).code, error.code)
        }
        for (mode in 0..3) {
            val error = assertThrows(AlbumUnavailable::class.java) {
                val track = if (mode == 0) copy(1).copy(offlineOwner = "") else copy(1)
                checkOfflineAlbumDiff(dir, listOf(track), if (mode == 1) null else pc, {
                    if (mode == 2) throw IOException()
                    info.copy(capabilities = emptyList())
                }) { _, _ -> error("不可请求清单") }
            }
            assertTrue(error.message!!.contains(if (mode == 3) "原有保存入口" else "暂时无法核对"))
        }
    }

    @Test fun 校验后同步持久化曲库与红心歌单() {
        val store = AppPreferencesStore(dir)
        val old = copy(1)
        val saved = copy(1, sha)
        val refs = JsonArray(listOf(old.toTrackReference()))
        store.saveLibraryCache(listOf(old))
        store.saveUserLists(buildJsonObject {
            put("favorites", refs)
            put("playlists", JsonArray(listOf(buildJsonObject {
                put("id", "list1")
                put("name", "歌单")
                put("tracks", refs)
            })))
        })
        store.saveOfflineChange(listOf(old), listOf(saved), old, saved)
        assertEquals(saved, store.loadLibraryCache().single())
        val lists = store.loadUserLists()
        assertEquals(saved.id, lists["favorites"]!!.jsonArray.single().jsonObject["id"]!!.jsonPrimitive.content)
        assertEquals(saved.id, lists["playlists"]!!.jsonArray.single().jsonObject["tracks"]!!
            .jsonArray.single().jsonObject["id"]!!.jsonPrimitive.content)
    }

    @Test fun 拒绝不完整和越界清单() {
        val item = song(1)
        for (invalid in listOf(item.copy(id = "ne:1"), item.copy(canSave = false), item.copy(startSec = 5.0),
            item.copy(endSec = 6.0), item.copy(size = 0), item.copy(offlineAlbum = "其他"),
            item.copy(sha256 = "错误"), item.copy(etag = sha))) {
            assertEquals("INVALID", assertThrows(AlbumUnavailable::class.java) {
                check(listOf(copy(1)), invalid)
            }.code)
        }
        assertThrows(AlbumUnavailable::class.java) { check(listOf(copy(1))) }
        assertThrows(AlbumUnavailable::class.java) { check(listOf(copy(1)), item, item) }
        assertTrue(albumError(403, "disabled").message!!.contains("允许保存到手机"))
    }
}
