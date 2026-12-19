package com.nckik.music.storage

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import kotlinx.serialization.json.Json
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CustomBackdropStoreTest {
    @get:Rule val folder = TemporaryFolder()

    private val jpeg = byteArrayOf(-1, -40, -1)
    private val png = byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10)
    private val webp = "RIFF".toByteArray() + byteArrayOf(40, 0, 0, 0) + "WEBP".toByteArray()

    @Test
    fun normalizesNamesAndRestrictsBlurAndDimming() {
        val empty = CustomBackdropConfig(" \n", "旧背景").normalized()
        assertFalse(empty.enabled)
        assertEquals(CustomBackdropConfig(), empty)
        val config = CustomBackdropConfig(" custom_backdrop_1.jpg ", " 山谷 ", 123, 30f, 0.01f).normalized()
        assertTrue(config.enabled)
        assertEquals(CustomBackdropConfig("custom_backdrop_1.jpg", "山谷", 123, 24f, 0.25f), config)
        val other = config.copy(blurDp = -1f, dimAlpha = 1f).normalized()
        assertEquals(config.copy(blurDp = 0f, dimAlpha = 0.85f), other)
        assertEquals(other, other.normalized())
        for (value in listOf(Float.NaN, Float.POSITIVE_INFINITY, Float.NEGATIVE_INFINITY)) {
            assertEquals(CustomBackdropConfig(), CustomBackdropConfig(blurDp = value, dimAlpha = value).normalized())
        }
        assertEquals(CustomBackdropConfig(), Json.decodeFromString<CustomBackdropConfig>("{}"))
    }

    @Test
    fun permitsOnlyGeneratedImageBasenames() {
        for (name in listOf("custom_backdrop_123.jpg", "custom_backdrop_ab-3.png", "custom_backdrop_A_1.webp")) {
            assertTrue(name, CustomBackdropStore.isSafeBackdropFileName(name))
        }
        for (name in listOf(
            "", "  ", "custom_backdrop_.jpg", "custom_backdrop_1.JPEG", "other.jpg", "custom_backdrop_a.tmp",
            "../custom_backdrop_a.jpg", "..\\custom_backdrop_a.jpg", "/custom_backdrop_a.jpg",
            "custom_backdrop_a/b.jpg", "custom_backdrop_a\\b.jpg", "custom_backdrop_a..b.png",
            "custom_backdrop_1.jpg\n", "custom_backdrop_a\u0000.png", "custom_backdrop_x:y.webp",
        )) {
            assertFalse(name, CustomBackdropStore.isSafeBackdropFileName(name))
        }
    }

    @Test
    fun acceptsOnlySupportedSignaturesAndMimeTypes() {
        assertArrayEquals(arrayOf("image/jpeg", "image/png", "image/webp"), CustomBackdropStore.imagePickerMimeTypes())
        for ((header, extension) in listOf(jpeg to "jpg", png to "png", webp to "webp")) {
            assertEquals(extension, CustomBackdropStore.validateImageHeader(header))
            assertEquals(extension, CustomBackdropStore.validateImageHeader(header + byteArrayOf(0, 1)))
            assertNull(CustomBackdropStore.validateImageHeader(header.copyOf(header.size - 1)))
        }
        for (bytes in listOf(
            byteArrayOf(), byteArrayOf(3, 4, 5), "GIF89a".toByteArray(), "<svg/>".toByteArray(),
            "BM".toByteArray(), "RIFF0000WAVE".toByteArray(), "00000000WEBP".toByteArray(),
        )) {
            assertNull(CustomBackdropStore.validateImageHeader(bytes))
        }
    }

    @Test
    fun samplesByLongestEdgeWithoutUndershootingTarget() {
        assertEquals(1600, CustomBackdropStore.MAX_EDGE_PX)
        assertEquals(1, CustomBackdropStore.computeSampleSize(0, 0))
        assertEquals(1, CustomBackdropStore.computeSampleSize(1600, 100))
        assertEquals(1, CustomBackdropStore.computeSampleSize(3199, 2000))
        assertEquals(2, CustomBackdropStore.computeSampleSize(3200, 100))
        assertEquals(4, CustomBackdropStore.computeSampleSize(2000, 8000))
        assertEquals(8, CustomBackdropStore.computeSampleSize(8000, 1, 1000))
        assertEquals(1 shl 30, CustomBackdropStore.computeSampleSize(Int.MAX_VALUE, 1, 1))
    }

    @Test
    fun cleanupPreservesSelectedImageUnrelatedFilesAndSubdirectories() {
        val dir = folder.newFolder("backdrops")
        val keep = File(dir, "custom_backdrop_1.jpg").apply { createNewFile() }
        val old = listOf("2.jpg", "3.png", "4.webp", "5.tmp").map {
            File(dir, "custom_backdrop_$it").apply { createNewFile() }
        }
        val unrelated = listOf("other.jpg", "custom_backdrop_notes.txt").map { File(dir, it).apply { createNewFile() } }
        val nested = folder.newFolder("backdrops", "custom_backdrop_nested.jpg")
        CustomBackdropStore.clearExcept(dir, keep.name)
        assertTrue(keep.isFile)
        assertTrue(old.none { it.exists() })
        repeat(2) { CustomBackdropStore.clearExcept(dir, null) }
        assertFalse(keep.exists())
        assertTrue(unrelated.all { it.isFile })
        assertTrue(nested.isDirectory)
    }

    @Test
    fun publishesConvertedImageOnlyAfterSuccessfulShortReads() {
        val dir = folder.newFolder("backdrops")
        val previous = File(dir, "custom_backdrop_old.jpg").apply { createNewFile() }
        val stream = object : ByteArrayInputStream(webp) {
            override fun read(buffer: ByteArray, offset: Int, length: Int) = super.read(buffer, offset, 1)
        }
        val result = CustomBackdropStore.importImage(folder.root, null, { stream }) { temp ->
            assertTrue(previous.exists())
            assertArrayEquals(webp, temp.readBytes())
            temp.writeBytes(jpeg)
        }
        assertEquals("自定义背景", result.displayName)
        assertEquals("custom_backdrop_${result.revision}.jpg", result.fileName)
        assertEquals(listOf(result.fileName), dir.list()!!.toList())
        assertArrayEquals(jpeg, File(dir, result.fileName).readBytes())
    }

    @Test
    fun invalidInputAndFailedConversionPreservePreviousImage() {
        val dir = folder.newFolder("backdrops")
        val previous = File(dir, "custom_backdrop_old.jpg").apply { writeBytes(jpeg) }
        assertThrows(CustomBackdropValidationException::class.java) {
            CustomBackdropStore.importImage(folder.root, null, { "GIF89a".byteInputStream() }) {
                error("不应转换不支持的格式")
            }
        }
        assertThrows(IOException::class.java) {
            CustomBackdropStore.importImage(folder.root, null, { png.inputStream() }) {
                it.writeBytes(byteArrayOf(1))
                throw IOException("压缩失败")
            }
        }
        assertEquals(listOf(previous.name), dir.list()!!.toList())
        assertArrayEquals(jpeg, previous.readBytes())
    }

    @Test
    fun stopsUnknownLengthStreamAfterFirstExcessByte() {
        assertEquals(20L * 1024 * 1024, CustomBackdropStore.MAX_IMAGE_BYTES)
        val stream = object : InputStream() {
            var received = 0L
            override fun read(): Int = error("应按块读取")
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                received += length
                check(received <= CustomBackdropStore.MAX_IMAGE_BYTES + 1)
                return length
            }
        }
        val error = assertThrows(CustomBackdropValidationException::class.java) {
            CustomBackdropStore.importImage(folder.root, null, { stream }) { error("不应转换超限图片") }
        }
        assertEquals("背景图片不能超过 20 MB", error.message)
        assertEquals(CustomBackdropStore.MAX_IMAGE_BYTES + 1, stream.received)
        assertTrue(File(folder.root, "backdrops").list()!!.isEmpty())
    }
}
