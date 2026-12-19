package com.nckik.music.storage

import android.content.Context
import android.graphics.Typeface
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.ui.text.font.FontFamily
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.StandardCopyOption

data class ImportedFontMeta(val displayName: String, val fileName: String, val sizeBytes: Long)

sealed interface FontValidationResult {
    data class Valid(val extension: String) : FontValidationResult
    data class Invalid(val message: String) : FontValidationResult
}

sealed interface FontImportResult {
    data class Success(val meta: ImportedFontMeta) : FontImportResult
    data class Failure(val message: String) : FontImportResult
}

internal const val MAX_CUSTOM_FONT_BYTES = 25L * 1024 * 1024
private val fontExtensions = setOf("ttf", "otf", "ttc")

internal fun validateFontBytes(
    headerBytes: ByteArray,
    totalBytes: Long,
    rawFileName: String? = null,
): FontValidationResult {
    if (totalBytes <= 0) return FontValidationResult.Invalid("字体文件为空")
    if (totalBytes > MAX_CUSTOM_FONT_BYTES) return FontValidationResult.Invalid("字体文件过大（上限 25 MB）")
    if (totalBytes < 4 || headerBytes.size < 4) return FontValidationResult.Invalid("不是有效的字体文件")

    val magic = ByteBuffer.wrap(headerBytes).int
    val name = rawFileName.orEmpty().trimEnd()
    if (magic == 0x774F4646 || magic == 0x774F4632 ||
        name.endsWith(".woff", ignoreCase = true) || name.endsWith(".woff2", ignoreCase = true)
    ) {
        return FontValidationResult.Invalid("Android 暂不支持 WOFF/WOFF2 格式，请导入 .ttf 或 .otf 字体")
    }
    return when (magic) {
        0x00010000, 0x74727565 -> FontValidationResult.Valid("ttf")
        0x4F54544F -> FontValidationResult.Valid("otf")
        0x74746366 -> FontValidationResult.Valid("ttc")
        else -> FontValidationResult.Invalid("不支持的字体格式，请选择有效的 .ttf / .otf 字体文件")
    }
}

internal fun normalizeFontDisplayName(rawFileName: String?): String {
    val name = rawFileName.orEmpty().substringAfterLast('/').substringAfterLast('\\').trim()
    val base = if (name.substringAfterLast('.', "").lowercase() in fontExtensions) name.substringBeforeLast('.') else name
    return base.take(48).trimEnd { it.isWhitespace() || it.isHighSurrogate() }.ifEmpty { "自定义字体" }
}

object CustomFontStore {
    fun fontPickerMimeTypes(): Array<String> = arrayOf(
        "font/ttf", "font/otf", "font/collection",
        "application/x-font-ttf", "application/x-font-otf", "application/x-font-truetype",
        "application/vnd.ms-opentype", "application/font-sfnt", "application/octet-stream",
    )

    /** 查询、复制和字体解析均涉及阻塞操作，请在 IO 线程调用。 */
    fun importFont(context: Context, uri: Uri): FontImportResult = try {
        val resolver = context.contentResolver
        // 部分文档提供方只允许打开流，缺少名称仍可按文件头判断格式。
        val rawFileName = runCatching {
            val column = OpenableColumns.DISPLAY_NAME
            resolver.query(uri, arrayOf(column), null, null, null)?.use { cursor ->
                val index = cursor.getColumnIndex(column)
                if (index >= 0 && cursor.moveToFirst()) cursor.getString(index) else null
            }
        }.getOrNull()
        importFont(context.filesDir, rawFileName, { resolver.openInputStream(uri) }) { parseTypeface(it) != null }
    } catch (_: Exception) {
        FontImportResult.Failure("无法读取或保存字体文件")
    }

    @Synchronized
    internal fun importFont(
        filesDir: File,
        rawFileName: String?,
        openStream: () -> InputStream?,
        canParse: (File) -> Boolean,
    ): FontImportResult {
        val directory = File(filesDir, "fonts")
        if (!directory.mkdirs() && !Files.isDirectory(directory.toPath(), LinkOption.NOFOLLOW_LINKS)) {
            return FontImportResult.Failure("无法创建字体目录")
        }
        val tempFile = File.createTempFile("custom_", ".tmp", directory)
        try {
            val header = ByteArray(4)
            val totalBytes = openStream()?.use { copyFont(it, tempFile, header) }
                ?: return FontImportResult.Failure("无法读取字体文件")
            val extension = when (val result = validateFontBytes(header, totalBytes, rawFileName)) {
                is FontValidationResult.Invalid -> return FontImportResult.Failure(result.message)
                is FontValidationResult.Valid -> result.extension
            }
            if (!runCatching { canParse(tempFile) }.getOrDefault(false)) {
                return FontImportResult.Failure("字体文件已损坏或无法解析")
            }

            var timestamp = System.currentTimeMillis()
            var target: File
            do {
                target = File(directory, "custom_${timestamp++}.$extension")
            } while (Files.exists(target.toPath(), LinkOption.NOFOLLOW_LINKS))
            Files.move(tempFile.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
            removeOldFonts(directory, keep = target)
            return FontImportResult.Success(ImportedFontMeta(normalizeFontDisplayName(rawFileName), target.name, totalBytes))
        } finally {
            tempFile.delete()
        }
    }

    // 只缓存文件头与一个数据块。多读一个字节即可区分恰好达到上限和超限。
    private fun copyFont(input: InputStream, target: File, header: ByteArray): Long {
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        var total = 0L
        target.outputStream().use { output ->
            while (true) {
                val remaining = MAX_CUSTOM_FONT_BYTES - total
                val count = input.read(buffer, 0, minOf(buffer.size, remaining.toInt() + 1))
                if (count == -1) break
                if (count == 0) throw IOException("字体文件读取中断")
                if (count > remaining) return total + count
                if (total < header.size) {
                    val offset = total.toInt()
                    buffer.copyInto(header, offset, 0, minOf(count, header.size - offset))
                }
                output.write(buffer, 0, count)
                total += count
            }
        }
        return total
    }

    fun resolveFontFile(filesDir: File, fileName: String?): File? {
        if (fileName.isNullOrBlank() || ".." in fileName || '/' in fileName || '\\' in fileName || ':' in fileName) {
            return null
        }
        return runCatching {
            val directory = File(filesDir, "fonts")
            if (!Files.isDirectory(directory.toPath(), LinkOption.NOFOLLOW_LINKS)) return null
            File(directory, fileName).takeIf { Files.isRegularFile(it.toPath(), LinkOption.NOFOLLOW_LINKS) }
        }.getOrNull()
    }

    private fun parseTypeface(file: File): Typeface? =
        Typeface.createFromFile(file).takeUnless { it === Typeface.DEFAULT }

    fun loadTypeface(context: Context, fileName: String?): Typeface? = runCatching {
        resolveFontFile(context.filesDir, fileName)?.let(::parseTypeface)
    }.getOrNull()

    fun loadFontFamily(context: Context, fileName: String?): FontFamily? = runCatching {
        loadTypeface(context, fileName)?.let { FontFamily(it) }
    }.getOrNull()

    fun clearCustomFonts(context: Context) = clearCustomFonts(context.filesDir)

    @Synchronized
    fun clearCustomFonts(filesDir: File) {
        removeOldFonts(File(filesDir, "fonts"))
    }

    private fun removeOldFonts(directory: File, keep: File? = null) {
        if (!Files.isDirectory(directory.toPath(), LinkOption.NOFOLLOW_LINKS)) return
        directory.listFiles()?.forEach { file ->
            if (file != keep && file.name.startsWith("custom_") &&
                (file.extension.lowercase() in fontExtensions || file.extension == "tmp") &&
                Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)
            ) {
                file.delete()
            }
        }
    }
}
