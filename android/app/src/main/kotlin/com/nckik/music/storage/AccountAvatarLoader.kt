package com.nckik.music.storage

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.SystemClock
import android.util.LruCache
import java.io.ByteArrayOutputStream
import java.net.URI
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

object AccountAvatarLoader {
    private const val MAX_BYTES = 6 * 1024 * 1024
    private const val MAX_EDGE = 360
    private const val MAX_REDIRECTS = 3
    private const val USER_AGENT =
        "Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    private val cache = object : LruCache<String, Bitmap>(12 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount
    }

    suspend fun load(avatarUrl: String): Bitmap? = withContext(Dispatchers.IO) {
        val normalized = normalizeArtworkUrl(avatarUrl) ?: return@withContext null
        cache.get(normalized) ?: download(normalized)?.also { cache.put(normalized, it) }
    }

    private fun normalizeArtworkUrl(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        val upgraded = when {
            trimmed.startsWith("//") -> "https:$trimmed"
            trimmed.startsWith("http://", ignoreCase = true) -> "https://" + trimmed.substring(7)
            else -> trimmed
        }
        val uri = runCatching { URI(upgraded) }.getOrNull() ?: return null
        if (!uri.scheme.equals("https", ignoreCase = true) || uri.host == null || uri.userInfo != null) return null
        val host = uri.host.lowercase()
        if (host.endsWith("music.126.net") && "param=" !in upgraded) {
            val sep = if ('?' in upgraded) '&' else '?'
            return "${upgraded}${sep}param=360y360"
        }
        return upgraded
    }

    private fun refererFor(host: String): String? = when {
        host.endsWith("hdslb.com") || host.endsWith("bilibili.com") -> "https://www.bilibili.com/"
        host.endsWith("music.126.net") -> "https://music.163.com/"
        host.endsWith("gtimg.cn") || host.endsWith("qq.com") -> "https://y.qq.com/"
        else -> null
    }

    private fun download(startUrl: String): Bitmap? = runCatching {
        var current = startUrl
        var redirects = 0
        while (true) {
            val uri = URI(current)
            if (!uri.scheme.equals("https", ignoreCase = true) || uri.host == null || uri.userInfo != null) {
                return@runCatching null
            }
            val connection = uri.toURL().openConnection() as HttpsURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.useCaches = true
                connection.connectTimeout = 10_000
                connection.readTimeout = 10_000
                connection.setRequestProperty("User-Agent", USER_AGENT)
                refererFor(uri.host.lowercase())?.let { connection.setRequestProperty("Referer", it) }
                val code = connection.responseCode
                if (code in setOf(301, 302, 303, 307, 308)) {
                    val location = connection.getHeaderField("Location") ?: return@runCatching null
                    if (++redirects > MAX_REDIRECTS) return@runCatching null
                    val resolved = uri.resolve(location).toString()
                    current = normalizeArtworkUrl(resolved) ?: return@runCatching null
                    continue
                }
                if (code != HttpsURLConnection.HTTP_OK || connection.contentLengthLong > MAX_BYTES) {
                    return@runCatching null
                }
                val deadline = SystemClock.elapsedRealtime() + 15_000
                val bytes = connection.inputStream.use { input ->
                    val output = ByteArrayOutputStream()
                    val buffer = ByteArray(8192)
                    while (true) {
                        val remaining = MAX_BYTES - output.size()
                        val count = input.read(buffer, 0, minOf(buffer.size, remaining + 1))
                        if (count == -1) break
                        if (count > remaining || SystemClock.elapsedRealtime() >= deadline) return@runCatching null
                        output.write(buffer, 0, count)
                    }
                    output.toByteArray()
                }
                val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
                if (options.outWidth <= 0 || options.outHeight <= 0) return@runCatching null
                options.inSampleSize = 1
                val edge = maxOf(options.outWidth, options.outHeight)
                while (edge / options.inSampleSize >= 2 * MAX_EDGE) options.inSampleSize *= 2
                options.inJustDecodeBounds = false
                val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return@runCatching null
                val decodedEdge = maxOf(decoded.width, decoded.height)
                if (decodedEdge <= MAX_EDGE) return@runCatching decoded
                val scaled = Bitmap.createScaledBitmap(decoded,
                    (decoded.width.toLong() * MAX_EDGE / decodedEdge).toInt().coerceAtLeast(1),
                    (decoded.height.toLong() * MAX_EDGE / decodedEdge).toInt().coerceAtLeast(1), true)
                if (scaled !== decoded) decoded.recycle()
                return@runCatching scaled
            } finally {
                connection.disconnect()
            }
        }
        @Suppress("UNREACHABLE_CODE")
        null
    }.getOrNull()
}
