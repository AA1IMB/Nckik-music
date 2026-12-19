package com.nckik.music.audio

import android.net.Uri
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import com.nckik.music.sources.ResolvedStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL

// 私有请求禁止重定向，避免跨主机转发认证头。对播放器始终只暴露原始曲目标识。
@UnstableApi
internal class PrivateStreamDataSource(private val regular: DataSource) : DataSource by regular {
    private var privateUri: Uri? = null
    private val transport = PrivateStreamTransport()

    override fun open(dataSpec: DataSpec): Long {
        val stream = dataSpec.customData as? ResolvedStream ?: return regular.open(dataSpec)
        privateUri = dataSpec.uri
        return transport.open(stream, dataSpec.position, dataSpec.length)
    }

    override fun getUri(): Uri? = privateUri ?: regular.uri

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
        if (privateUri == null) regular.read(buffer, offset, length) else transport.read(buffer, offset, length)

    override fun close() {
        if (privateUri == null) return regular.close()
        privateUri = null
        transport.close()
    }
}

internal class PrivateStreamTransport : java.io.Closeable {
    private var connection: HttpURLConnection? = null
    private var input: InputStream? = null
    private var remaining = -1L

    fun open(stream: ResolvedStream, position: Long, length: Long): Long {
        try {
            val http = URL(stream.url).openConnection(Proxy.NO_PROXY) as HttpURLConnection
            connection = http
            http.instanceFollowRedirects = false
            http.useCaches = false
            http.connectTimeout = 12000
            http.readTimeout = 12000
            http.setRequestProperty("Accept-Encoding", "identity")
            stream.headers.forEach(http::setRequestProperty)
            privateRange(position, length)?.let { http.setRequestProperty("Range", it) }
            val status = http.responseCode
            if (status == 416 && http.getHeaderField("Content-Range") == "bytes */${position}") {
                remaining = 0
                return 0
            }
            if (status != 200 && status != 206) throw IOException()
            if (status == 206 && http.getHeaderField("Content-Range")?.startsWith("bytes ${position}-") != true)
                throw IOException()
            val body = http.inputStream
            input = body
            var skip = if (status == 200) position else 0L
            remaining = when {
                length >= 0 -> length
                http.contentLengthLong >= 0 -> (http.contentLengthLong - skip).coerceAtLeast(0)
                else -> -1L
            }
            while (skip > 0) {
                val count = body.skip(skip)
                if (count > 0) skip -= count
                else if (body.read() < 0) throw IOException() else skip--
            }
            return remaining
        } catch (_: Exception) {
            close()
            throw IOException("私有音频请求失败，请检查连接与权限")
        }
    }

    fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (remaining == 0L) return -1
        val count = try {
            input!!.read(buffer, offset, if (remaining in 1 until length.toLong()) remaining.toInt() else length)
        } catch (_: IOException) {
            throw IOException("私有音频读取失败")
        }
        if (count < 0 && remaining > 0) throw IOException("私有音频传输中断")
        if (remaining > 0) remaining -= count
        return count
    }

    override fun close() {
        runCatching { input?.close() }
        connection?.disconnect()
        input = null
        connection = null
    }
}

internal fun privateRange(position: Long, length: Long): String? = when {
    length > 0 -> "bytes=$position-${position + length - 1}"
    position > 0 -> "bytes=$position-"
    else -> null
}
