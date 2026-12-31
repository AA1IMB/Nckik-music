package com.nckik.music.data

import java.nio.file.Files
import java.security.MessageDigest
import org.junit.Assert.*
import org.junit.Test

class OfflineMusicTest {
    private val audio = ByteArray(152000) { it.toByte() }
    private val sha = MessageDigest.getInstance("SHA-256").digest(audio).joinToString("") { "%02x".format(it) }
    private val info = OfflineManifest(audio.size.toLong(), "\"$sha\"", sha, "flac")

    @Test fun cleanupPreservesReferencesAndUnknownFiles() {
        val dir = Files.createTempDirectory("pc-clean").toFile()
        try {
            val first = LocalTrack("pcfile:1", "", "甲", "", "", 0.0, fileName = "$sha.flac")
            val duplicate = first.copy(id = "pcfile:2")
            val audio = dir.resolve(first.fileName).apply { writeBytes(ByteArray(10)) }
            val partial = dir.resolve("$sha.part").apply { writeBytes(ByteArray(3)) }
            val unknown = dir.resolve("personal.flac").apply { writeBytes(ByteArray(5)) }
            assertEquals(OfflineMusic.Usage(13, 3), OfflineMusic.manage(dir.resolve("."), listOf(first)))
            assertEquals(OfflineMusic.Usage(13, 3), OfflineMusic.manage(dir, listOf(duplicate), listOf(first)))
            assertTrue(audio.exists())
            assertEquals(OfflineMusic.Usage(10, 0), OfflineMusic.manage(dir, listOf(duplicate), clearUnused = true))
            assertFalse(partial.exists())
            OfflineMusic.manage(dir, emptyList(), listOf(duplicate))
            assertFalse(audio.exists())
            assertTrue(unknown.exists())
        } finally { dir.deleteRecursively() }
    }

    @Test fun albumRemovalPreservesSharedAudioAndTranslatedLyrics() {
        val dir = Files.createTempDirectory("pc-album").toFile()
        try {
            val tr = OfflineMusic.attachment(dir, "lrc") { "译文".toByteArray() }!!
            val original = OfflineMusic.attachment(dir, "lrc") { "原文".toByteArray() }!!
            val first = LocalTrack("pcfile:1", "", "甲", "", "", 0.0, fileName = "$sha.flac",
                sidecarLrcUri = original.toURI().toString(), sidecarTranslationUri = tr.toURI().toString())
            val file = dir.resolve(first.fileName).apply { writeBytes(audio) }
            val other = first.copy(id = "pcfile:2", sidecarLrcUri = null)
            OfflineMusic.manage(dir, listOf(other), listOf(first, first.copy(id = "pcfile:3")))
            assertTrue(tr.isFile && file.isFile)
            assertFalse(original.exists())
            assertEquals(0L, OfflineMusic.manage(dir, emptyList(), listOf(other)).bytes)
        } finally { dir.deleteRecursively() }
    }

    @Test fun independentAttachmentsAndMissingLyrics() {
        val dir = Files.createTempDirectory("pc-extra").toFile()
        try {
            val first = OfflineMusic.attachment(dir, "lrc") { "第一份".toByteArray() }
            val second = OfflineMusic.attachment(dir, "lrc") { "第二份".toByteArray() }
            assertNotEquals(first, second)
            assertEquals(first, OfflineMusic.attachment(dir, "lrc") { "第一份".toByteArray() })
            assertNull(OfflineMusic.attachment(dir, "cover") { throw java.io.IOException() })
            assertNull(OfflineMusic.attachment(dir, "lrc") { ByteArray(1024 * 1024 + 1) })
            assertEquals(2, dir.listFiles()!!.size)
        } finally { dir.deleteRecursively() }
    }

    @Test fun permissionChangeKeepsPairing() {
        val server = JvmHttpServer()
        server.createContext("/") { exchange ->
            exchange.responseHeader("X-Nckik-Offline", "disabled")
            exchange.sendResponseHeaders(403, -1)
            exchange.responseBody.close()
        }
        server.start()
        try {
            val target = LanLinkTarget("127.0.0.1", server.port, "test")
            val error = assertThrows(LanTransferException::class.java) {
                LanLinkClient.manifest(target, "lan:0123456789abcdef01234567")
            }
            assertTrue(error.stopBatch)
            assertTrue(error.message.orEmpty().contains("允许保存到手机"))
            assertFalse(error.message.orEmpty().contains("重新配对"))
        } finally { server.stop() }
    }

    @Test fun checkRangeBeforeAppending() {
        val server = JvmHttpServer()
        val id = "lan:0123456789abcdef01234567"
        server.createContext("/") { exchange ->
            assertEquals("Bearer test", exchange.header("Authorization"))
            val offset = exchange.header("Range")!!.substringAfter("=").substringBefore("-").toInt()
            assertEquals(info.etag, exchange.header("If-Match"))
            exchange.responseHeader("ETag", info.etag)
            exchange.responseHeader("Content-Range", "bytes 100-${audio.lastIndex}/${audio.size}")
            exchange.sendResponseHeaders(206, (audio.size - offset).toLong())
            // 错位分段应在读取响应头后立即断开。服务端不再向已关闭的连接写入。
            if (offset == 100) exchange.responseBody.use { it.write(audio, offset, audio.size - offset) }
            else exchange.close()
        }
        server.start()
        try {
            val pc = LanLinkTarget("127.0.0.1", server.port, "test")
            LanLinkClient.download(pc, id, info, 100) { assertArrayEquals(audio.copyOfRange(100, audio.size), it.readBytes()) }
            assertThrows(LanTransferException::class.java) {
                LanLinkClient.download(pc, id, info, 101) { fail("不能拼接错位分段") }
            }
        } finally { server.stop() }
    }

    @Test fun resumeAndReuse() {
        val dir = Files.createTempDirectory("pc-audio").toFile()
        try {
            assertThrows(LanTransferException::class.java) {
                OfflineMusic.save(dir, info, {}, {}) { _, consume -> consume(audio.inputStream(0, 100)) }
            }
            val file = OfflineMusic.save(dir, info, {}, {}) { start, consume ->
                assertEquals(100L, start)
                consume(audio.inputStream(100, audio.size - 100))
            }
            assertArrayEquals(audio, file.readBytes())
            assertEquals(file, OfflineMusic.save(dir, info, {}, {}) { _, _ -> fail("不应再次下载") })
            assertEquals(1, dir.listFiles()!!.size)
        } finally { dir.deleteRecursively() }
    }

    @Test fun rejectCorruptOrUnsafeFiles() {
        val dir = Files.createTempDirectory("pc-bad").toFile()
        try {
            for (bad in listOf(info.copy(ext = "../x"), info.copy(sha256 = "../bad"),
                info.copy(size = Long.MAX_VALUE), info.copy(etag = "bad\r\n"))) {
                assertThrows(LanTransferException::class.java) {
                    OfflineMusic.save(dir, bad, {}, {}) { _, _ -> fail("应先检查文件与空间") }
                }
            }
            assertThrows(LanTransferException::class.java) {
                OfflineMusic.save(dir, info, {}, {}) { _, consume -> consume(ByteArray(audio.size).inputStream()) }
            }
            assertTrue(dir.listFiles()!!.isEmpty())
        } finally { dir.deleteRecursively() }
    }
}
