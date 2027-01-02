package com.nckik.music.storage

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.SystemClock
import com.nckik.music.sources.coverUrl
import java.io.ByteArrayOutputStream
import java.net.URI
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

private fun String.matchesDomain(domain: String) = equals(domain, true) || endsWith(".$domain", true)

internal fun artworkReferer(host: String): String? = when {
    host.matchesDomain("hdslb.com") || host.matchesDomain("bilibili.com") -> "https://www.bilibili.com/"
    host.matchesDomain("music.126.net") -> "https://music.163.com/"
    host.matchesDomain("gtimg.cn") || host.matchesDomain("qq.com") -> "https://y.qq.com/"
    host.matchesDomain("kugou.com") || host.matchesDomain("kgimg.com") -> "https://www.kugou.com/"
    else -> null
}

private val qqAlbumPath = Regex("/music/photo_new/T002R300x300M000[0-9A-Za-z]{8,24}\\.jpg")

internal fun artworkUrls(raw: String, maxEdge: Int): List<String> {
    val url = raw.coverUrl() ?: return emptyList()
    val uri = URI(url)
    // 与桌面端一致，仅替换公共专辑图的尺寸，不改写签名地址。
    if (uri.host.equals("y.gtimg.cn", true) && uri.rawQuery == null && uri.rawFragment == null &&
        qqAlbumPath.matches(uri.rawPath)) {
        return listOf(url, url.replace("T002R300x300", "T002R500x500"))
    }
    if (!uri.host.matchesDomain("music.126.net") ||
        uri.rawQuery.orEmpty().split('&').any { it.startsWith("param=", true) }) return listOf(url)
    val base = url.substringBefore('#')
    val separator = if (uri.rawQuery == null) "?" else if (base.endsWith('?') || base.endsWith('&')) "" else "&"
    val sized = "$base${separator}param=${maxEdge}y$maxEdge" + url.removePrefix(base)
    return listOf(sized, url)
}

private val redirectCodes = setOf(301, 302, 303, 307, 308)
private const val MAX_REDIRECTS = 5

internal fun artworkRedirect(from: URI, location: String, redirects: Int): String? = runCatching {
    if (redirects >= MAX_REDIRECTS) return null
    val target = location.trim().ifEmpty { return null }
    // URI.resolve 对仅有查询参数的地址会丢掉最后一段路径。
    val resolved = if (target.startsWith('?')) from.toString().substringBefore('#').substringBefore('?') + target
    else from.resolve(target).toString()
    resolved.coverUrl()
}.getOrNull()

/** 调用方在 IO 线程加载，重定向时按新域名重新选择请求头。 */
internal object RemoteArtworkLoader {
    private const val MAX_BYTES = 8 * 1024 * 1024
    private const val USER_AGENT =
        "Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

    suspend fun load(raw: String, maxEdge: Int): Bitmap? {
        val urls = artworkUrls(raw, maxEdge)
        for (url in urls) {
            currentCoroutineContext().ensureActive()
            try {
                download(url, maxEdge)?.let { return it }
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                // 缩放参数可能使签名失效，继续尝试原始地址。
            }
        }
        return if (maxEdge > 360) urls.firstNotNullOfOrNull(AccountAvatarLoader::cached) else null
    }

    private suspend fun download(startUrl: String, maxEdge: Int): Bitmap? {
        var current = startUrl
        var redirects = 0
        while (true) {
            val uri = URI(current)
            currentCoroutineContext().ensureActive()
            val connection = uri.toURL().openConnection() as HttpsURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.useCaches = true
                connection.connectTimeout = 10_000
                connection.readTimeout = 10_000
                connection.setRequestProperty("User-Agent", USER_AGENT)
                artworkReferer(uri.host)?.let { connection.setRequestProperty("Referer", it) }
                val code = connection.responseCode
                if (code in redirectCodes) {
                    val location = connection.getHeaderField("Location") ?: return null
                    current = artworkRedirect(uri, location, redirects++) ?: return null
                    continue
                }
                if (code != HttpsURLConnection.HTTP_OK || connection.contentLengthLong > MAX_BYTES) {
                    return null
                }
                val deadline = SystemClock.elapsedRealtime() + 15_000
                val bytes = connection.inputStream.use { input ->
                    val output = ByteArrayOutputStream()
                    val buffer = ByteArray(8192)
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val remaining = MAX_BYTES - output.size()
                        val count = input.read(buffer, 0, minOf(buffer.size, remaining + 1))
                        if (count == -1) break
                        if (count > remaining || SystemClock.elapsedRealtime() >= deadline) return null
                        output.write(buffer, 0, count)
                    }
                    output.toByteArray()
                }
                val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
                if (options.outWidth <= 0 || options.outHeight <= 0) return null
                options.inSampleSize = 1
                val edge = maxOf(options.outWidth, options.outHeight)
                while (edge / options.inSampleSize >= 2 * maxEdge) options.inSampleSize *= 2
                options.inJustDecodeBounds = false
                val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
                val decodedEdge = maxOf(decoded.width, decoded.height)
                if (decodedEdge <= maxEdge) return decoded
                val scaled = Bitmap.createScaledBitmap(decoded,
                    (decoded.width.toLong() * maxEdge / decodedEdge).toInt().coerceAtLeast(1),
                    (decoded.height.toLong() * maxEdge / decodedEdge).toInt().coerceAtLeast(1), true)
                if (scaled !== decoded) decoded.recycle()
                return scaled
            } finally {
                connection.disconnect()
            }
        }
    }
}
