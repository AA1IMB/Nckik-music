package com.nckik.music.storage

import androidx.compose.material3.Typography
import androidx.compose.ui.text.font.FontFamily
import com.nckik.music.ui.theme.systemTypography
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CustomFontStoreTest {
    @get:Rule val folder = TemporaryFolder()

    @Test
    fun acceptsTrueTypeOpenTypeAndCollectionsBySignature() {
        val cases = listOf(
            byteArrayOf(0, 1, 0, 0) to "ttf",
            "true".toByteArray() to "ttf",
            "OTTO".toByteArray() to "otf",
            "ttcf".toByteArray() to "ttc",
        )
        for ((header, extension) in cases) {
            val expected = FontValidationResult.Valid(extension)
            assertEquals(expected, validateFontBytes(header, 4))
            assertEquals(expected, validateFontBytes(header + 1, MAX_CUSTOM_FONT_BYTES, "字体.bin"))
        }
    }

    @Test
    fun rejectsWebFontsBySignatureOrSuffix() {
        val expected = FontValidationResult.Invalid("Android 暂不支持 WOFF/WOFF2 格式，请导入 .ttf 或 .otf 字体")
        for (magic in listOf("wOFF", "wOF2")) {
            assertEquals(expected, validateFontBytes(magic.toByteArray(), 12, "伪装.ttf"))
        }
        for (name in listOf("样例.woff", "样例.woff2", "样例.WoFf2  ")) {
            assertEquals(expected, validateFontBytes("OTTO".toByteArray(), 12, name))
        }
    }

    @Test
    fun rejectsEmptyShortOversizedAndUnknownFiles() {
        assertEquals(25L * 1024 * 1024, MAX_CUSTOM_FONT_BYTES)
        for (size in listOf(0L, -1L)) {
            assertEquals(FontValidationResult.Invalid("字体文件为空"), validateFontBytes(byteArrayOf(), size))
        }
        assertEquals(FontValidationResult.Invalid("不是有效的字体文件"), validateFontBytes(byteArrayOf(0, 1, 0), 12))
        assertEquals(
            FontValidationResult.Invalid("字体文件过大（上限 25 MB）"),
            validateFontBytes("true".toByteArray(), MAX_CUSTOM_FONT_BYTES + 1),
        )
        assertEquals(
            FontValidationResult.Invalid("不支持的字体格式，请选择有效的 .ttf / .otf 字体文件"),
            validateFontBytes(byteArrayOf(-9, 76, 0, 33, 15, 64), 6, "损坏.otf"),
        )
    }

    @Test
    fun cleansDisplayNamesAndLimitsLength() {
        assertEquals("思源 黑体", normalizeFontDisplayName("/sdcard/Download/  思源 黑体 .TTF  "))
        assertEquals("字体.v2", normalizeFontDisplayName("C:\\目录\\字体.v2.Otf"))
        assertEquals("集合", normalizeFontDisplayName("../目录\\集合.ttc"))
        assertEquals("保留.bin", normalizeFontDisplayName("保留.bin"))
        assertEquals("长".repeat(48), normalizeFontDisplayName("长".repeat(60) + ".ttf"))
        assertEquals("长".repeat(47), normalizeFontDisplayName("长".repeat(47) + "🎵.ttf"))
        for (name in listOf(null, "", " \t ", "   .ttf", "/目录/")) {
            assertEquals("自定义字体", normalizeFontDisplayName(name))
        }
    }

    @Test
    fun resolvesOnlyExistingFilesDirectlyInsideFonts() {
        val fonts = folder.newFolder("fonts")
        val font = File(fonts, "custom_1.ttf").apply { createNewFile() }
        folder.newFile("x.ttf")
        val nested = folder.newFolder("fonts", "a")
        File(nested, "b.ttf").createNewFile()
        File(fonts, "a..b.ttf").createNewFile()
        assertEquals(font, CustomFontStore.resolveFontFile(folder.root, font.name))
        for (name in listOf(null, "", " ", ".", "..", "../x.ttf", "..\\x.ttf", "a/b.ttf", "a\\b.ttf",
            "a..b.ttf", "a", font.absolutePath, "missing.ttf", "bad\u0000.ttf")
        ) {
            assertNull(name, CustomFontStore.resolveFontFile(folder.root, name))
        }
    }

    @Test
    fun clearsOnlyImportedFontsAndAbandonedTemporaryFiles() {
        CustomFontStore.clearCustomFonts(folder.root)
        val fonts = folder.newFolder("fonts")
        val imports = listOf("custom_1.ttf", "custom_2.otf", "custom_3.ttc", "custom_4.tmp")
            .map { File(fonts, it).apply { createNewFile() } }
        val keep = listOf("other.ttf", "custom_notes.txt").map { File(fonts, it).apply { createNewFile() } }
        val nested = folder.newFolder("fonts", "custom_5.ttf")
        repeat(2) { CustomFontStore.clearCustomFonts(folder.root) }
        assertTrue(imports.none { it.exists() })
        assertTrue(keep.all { it.isFile })
        assertTrue(nested.isDirectory)
    }

    @Test
    fun importsShortReadsAndReplacesOldFontOnlyAfterParsing() {
        val fonts = folder.newFolder("fonts")
        val previous = File(fonts, "custom_1.ttf").apply { createNewFile() }
        val bytes = "OTTO模拟内容".toByteArray()
        val stream = object : ByteArrayInputStream(bytes) {
            override fun read(buffer: ByteArray, offset: Int, length: Int) = super.read(buffer, offset, 1)
        }
        val result = CustomFontStore.importFont(folder.root, "/目录/新字体.ttf", { stream }) { temp ->
            assertTrue(previous.isFile)
            assertEquals("tmp", temp.extension)
            assertArrayEquals(bytes, temp.readBytes())
            true
        } as FontImportResult.Success
        val meta = result.meta
        assertEquals("新字体", meta.displayName)
        assertEquals(bytes.size.toLong(), meta.sizeBytes)
        assertTrue(meta.fileName.matches(Regex("custom_[0-9]+\\.otf")))
        assertFalse(previous.exists())
        assertEquals(listOf(meta.fileName), fonts.list()!!.toList())
        assertArrayEquals(bytes, CustomFontStore.resolveFontFile(folder.root, meta.fileName)!!.readBytes())
    }

    @Test
    fun failedValidationAndParsingPreservePreviousFontAndRemoveTemporaryFiles() {
        val fonts = folder.newFolder("fonts")
        val previous = File(fonts, "custom_1.ttf").apply { writeText("原字体") }
        val truncated = CustomFontStore.importFont(folder.root, null, { "OTT".byteInputStream() }) {
            error("不应解析不完整的文件头")
        }
        assertEquals(FontImportResult.Failure("不是有效的字体文件"), truncated)
        for (exception in listOf(null, RuntimeException(), IOException())) {
            val result = CustomFontStore.importFont(folder.root, "损坏.otf", { "OTTO".byteInputStream() }) {
                if (exception != null) throw exception
                false
            }
            assertEquals(FontImportResult.Failure("字体文件已损坏或无法解析"), result)
        }
        assertEquals(listOf(previous.name), fonts.list()!!.toList())
        assertEquals("原字体", previous.readText())
    }

    @Test
    fun stopsReadingUnknownLengthStreamAtFirstExcessByte() {
        val stream = object : InputStream() {
            var received = 0L
            override fun read(): Int = error("应按块读取")
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                received += length
                check(received <= MAX_CUSTOM_FONT_BYTES + 1)
                return length
            }
        }
        val result = CustomFontStore.importFont(folder.root, null, { stream }) { error("不应解析超限文件") }
        assertEquals(FontImportResult.Failure("字体文件过大（上限 25 MB）"), result)
        assertEquals(MAX_CUSTOM_FONT_BYTES + 1, stream.received)
        assertTrue(File(folder.root, "fonts").list()!!.isEmpty())
    }

    @Test
    fun pickerIncludesFontAndGenericMimeTypes() {
        val types = CustomFontStore.fontPickerMimeTypes()
        for (type in listOf("font/ttf", "font/otf", "application/x-font-ttf", "application/x-font-otf", "application/octet-stream")) {
            assertTrue(type, type in types)
        }
    }

    @Test
    fun allTypographySlotsUseSelectedFamilyAndKeepDefaultMetrics() {
        fun Typography.styles() = listOf(
            displayLarge, displayMedium, displaySmall,
            headlineLarge, headlineMedium, headlineSmall,
            titleLarge, titleMedium, titleSmall,
            bodyLarge, bodyMedium, bodySmall,
            labelLarge, labelMedium, labelSmall,
        )
        val customFamily = FontFamily.Serif
        val defaults = systemTypography(1f).styles()
        val custom = systemTypography(1f, customFamily).styles()
        assertEquals(15, custom.size)
        for (index in custom.indices) {
            assertSame(FontFamily.SansSerif, defaults[index].fontFamily)
            assertSame(customFamily, custom[index].fontFamily)
            assertEquals(defaults[index].copy(fontFamily = customFamily), custom[index])
        }
    }
}
