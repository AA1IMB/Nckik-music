package com.nckik.music.storage

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.StandardCopyOption
import kotlinx.serialization.Serializable

@Serializable
data class CustomBackdropConfig(
    val fileName: String = "",
    val displayName: String = "",
    val revision: Long = 0L,
    val blurDp: Float = 8f,
    val dimAlpha: Float = 0.52f,
) {
    val enabled: Boolean get() = fileName.isNotBlank()

    fun normalized(): CustomBackdropConfig = copy(
        fileName = fileName.trim(),
        displayName = if (enabled) displayName.trim() else "",
        blurDp = if (blurDp.isFinite()) blurDp.coerceIn(0f, 24f) else 8f,
        dimAlpha = if (dimAlpha.isFinite()) dimAlpha.coerceIn(0.25f, 0.85f) else 0.52f,
    )
}

data class ImportedBackdrop(val displayName: String, val fileName: String, val revision: Long)

class CustomBackdropValidationException(message: String) : IllegalArgumentException(message)

object CustomBackdropStore {
    const val MAX_IMAGE_BYTES: Long = 20L * 1024L * 1024L
    const val MAX_EDGE_PX: Int = 1600

    private val imageName = Regex("""custom_backdrop_[a-zA-Z0-9_-]+\.(jpg|png|webp)""")
    private val tempName = Regex("""custom_backdrop_[a-zA-Z0-9_-]+\.tmp""")
    private val jpeg = byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte())
    private val png = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)

    fun imagePickerMimeTypes(): Array<String> = arrayOf("image/jpeg", "image/png", "image/webp")

    fun isSafeBackdropFileName(name: String): Boolean = imageName.matches(name)

    fun validateImageHeader(header: ByteArray): String? = when {
        header.hasSignature(jpeg) -> "jpg"
        header.hasSignature(png) -> "png"
        header.hasSignature("RIFF".toByteArray()) && header.hasSignature("WEBP".toByteArray(), 8) -> "webp"
        else -> null
    }

    private fun ByteArray.hasSignature(signature: ByteArray, offset: Int = 0): Boolean =
        size >= offset + signature.size && signature.indices.all { this[offset + it] == signature[it] }

    // 先按二次幂采样，保留足够的像素供最后一次等比缩放。
    fun computeSampleSize(width: Int, height: Int, maxEdge: Int = MAX_EDGE_PX): Int {
        require(maxEdge > 0) { "图片最长边必须大于零" }
        return Integer.highestOneBit((maxOf(width, height) / maxEdge).coerceAtLeast(1))
    }

    /** 查询、复制和图片编解码均为阻塞操作，请在 IO 线程调用。 */
    fun importImage(context: Context, uri: Uri): ImportedBackdrop {
        val resolver = context.contentResolver
        val displayName = runCatching {
            val column = OpenableColumns.DISPLAY_NAME
            resolver.query(uri, arrayOf(column), null, null, null)?.use { cursor ->
                val index = cursor.getColumnIndex(column)
                if (index >= 0 && cursor.moveToFirst()) cursor.getString(index) else null
            }
        }.getOrNull()
        return importImage(context.filesDir, displayName, { resolver.openInputStream(uri) }, ::convertToJpeg)
    }

    @Synchronized
    internal fun importImage(
        filesDir: File,
        displayName: String?,
        openStream: () -> InputStream?,
        convert: (File) -> Unit,
    ): ImportedBackdrop {
        val dir = File(filesDir, "backdrops")
        if (!dir.mkdirs() && !Files.isDirectory(dir.toPath(), LinkOption.NOFOLLOW_LINKS)) {
            throw IOException("无法创建背景图片目录")
        }
        val temp = File.createTempFile("custom_backdrop_", ".tmp", dir)
        try {
            val header = openStream()?.use { copyImage(it, temp) } ?: throw IOException("无法读取背景图片")
            if (validateImageHeader(header) == null) {
                throw CustomBackdropValidationException("请选择有效的 JPEG、PNG 或 WebP 图片")
            }
            convert(temp)
            var revision = System.currentTimeMillis()
            var target = File(dir, "custom_backdrop_$revision.jpg")
            while (Files.exists(target.toPath(), LinkOption.NOFOLLOW_LINKS)) {
                revision++
                target = File(dir, "custom_backdrop_$revision.jpg")
            }
            Files.move(temp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
            clearExcept(dir, target.name)
            val name = displayName.orEmpty().substringAfterLast('/').substringAfterLast('\\')
                .filterNot { it.isISOControl() }.trim().take(80).trimEnd { it.isWhitespace() || it.isHighSurrogate() }
            return ImportedBackdrop(name.ifEmpty { "自定义背景" }, target.name, revision)
        } finally {
            temp.delete()
        }
    }

    private fun copyImage(input: InputStream, temp: File): ByteArray {
        val header = ByteArray(12)
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        var total = 0
        temp.outputStream().use { output ->
            while (true) {
                val remaining = MAX_IMAGE_BYTES.toInt() - total
                val count = input.read(buffer, 0, minOf(buffer.size, remaining + 1))
                if (count == -1) break
                if (count == 0) throw IOException("背景图片读取中断")
                if (count > remaining) throw CustomBackdropValidationException("背景图片不能超过 20 MB")
                if (total < header.size) buffer.copyInto(header, total, 0, minOf(count, header.size - total))
                output.write(buffer, 0, count)
                total += count
            }
        }
        return header.copyOf(minOf(total, header.size))
    }

    private fun decodeScaled(file: File): Bitmap? {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, options)
        if (options.outWidth <= 0 || options.outHeight <= 0) return null
        options.inSampleSize = computeSampleSize(options.outWidth, options.outHeight)
        options.inJustDecodeBounds = false
        val decoded = BitmapFactory.decodeFile(file.path, options) ?: return null
        val edge = maxOf(decoded.width, decoded.height)
        if (edge <= MAX_EDGE_PX) return decoded
        fun scaled(size: Int) = (size.toLong() * MAX_EDGE_PX / edge).toInt().coerceAtLeast(1)
        return try {
            Bitmap.createScaledBitmap(decoded, scaled(decoded.width), scaled(decoded.height), true)
        } finally {
            decoded.recycle()
        }
    }

    private fun convertToJpeg(temp: File) {
        val bitmap = decodeScaled(temp) ?: throw CustomBackdropValidationException("背景图片已损坏或无法解析")
        try {
            // 解码完成后复用同目录的临时文件，压缩成功后才替换旧背景。
            temp.outputStream().use { output ->
                if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 90, output)) throw IOException("无法保存背景图片")
            }
        } finally {
            bitmap.recycle()
        }
    }

    fun loadBackdropBitmap(context: Context, fileName: String): Bitmap? = runCatching {
        if (!isSafeBackdropFileName(fileName)) return null
        val dir = File(context.filesDir, "backdrops")
        if (!Files.isDirectory(dir.toPath(), LinkOption.NOFOLLOW_LINKS)) return null
        val file = File(dir, fileName)
        if (!Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)) return null
        decodeScaled(file)
    }.getOrNull()

    fun clearAll(context: Context) = clearExcept(File(context.filesDir, "backdrops"), null)

    @Synchronized
    fun clearExcept(dir: File, keepFileName: String?) {
        if (!Files.isDirectory(dir.toPath(), LinkOption.NOFOLLOW_LINKS)) return
        dir.listFiles()?.forEach { file ->
            if (file.name != keepFileName && (isSafeBackdropFileName(file.name) || tempName.matches(file.name)) &&
                Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)
            ) {
                file.delete()
            }
        }
    }
}
