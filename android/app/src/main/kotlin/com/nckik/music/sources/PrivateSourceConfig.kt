package com.nckik.music.sources

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URI
import java.security.MessageDigest
import kotlinx.serialization.Serializable

/** 密码由 SecureCredentialStore 以 navidrome 为键单独保存。 */
@Serializable
data class NavidromeServerConfig(
    val enabled: Boolean = false,
    val serverUrl: String = "",
    val username: String = "",
    val serverVersion: String = "",
)

/** 密码或令牌由 SecureCredentialStore 以 webdav 为键单独保存。 */
@Serializable
data class WebDavServerConfig(
    val enabled: Boolean = false,
    val serverUrl: String = "",
    val rootPath: String = "/",
    val authType: String = "basic",
    val username: String = "",
)

fun normalizePrivateServerUrl(raw: String): String? {
    val uri = runCatching { URI(raw.trim()) }.getOrNull() ?: return null
    if (uri.scheme?.lowercase() !in setOf("http", "https") || uri.host.isNullOrBlank() ||
        uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null ||
        uri.rawAuthority.endsWith(':') || (uri.port != -1 && uri.port !in 1..65535)
    ) return null
    return uri.toASCIIString().trimEnd('/')
}

internal fun privateServer(raw: String) = normalizePrivateServerUrl(raw)
    ?: sourceFailure(SourceErrorCode.UNSUPPORTED, "服务器地址无效")

internal fun String.digestHex(algorithm: String): String =
    MessageDigest.getInstance(algorithm).digest(toByteArray()).joinToString("") { "%02x".format(it) }

internal fun <T> privateSourceCall(action: () -> T): SourceResult<T> = try {
    SourceResult(true, action())
} catch (error: SourceFailure) {
    SourceResult(false, code = error.code, message = error.message.orEmpty())
} catch (_: Exception) {
    SourceResult(false, code = SourceErrorCode.NETWORK, message = "无法读取私有曲库响应，请检查服务器地址及网络")
}

internal fun checkPrivateStatus(status: Int) {
    when (status) {
        in 200..299 -> Unit
        401, 403 -> sourceFailure(SourceErrorCode.UNAUTHENTICATED, "服务器拒绝访问，请检查凭据")
        404 -> sourceFailure(SourceErrorCode.NOT_FOUND, "服务器找不到所请求的内容")
        429 -> sourceFailure(SourceErrorCode.RATE_LIMITED, "请求过于频繁，请稍后重试")
        else -> sourceFailure(SourceErrorCode.NETWORK, "服务器请求失败（HTTP $status）")
    }
}

internal const val PRIVATE_MAX_BYTES = 4 * 1024 * 1024

internal fun InputStream.readPrivateText(): String {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (true) {
        val count = read(buffer)
        if (count < 0) break
        if (output.size() + count > PRIVATE_MAX_BYTES) sourceFailure(SourceErrorCode.NETWORK, "服务器响应过大")
        output.write(buffer, 0, count)
    }
    return output.toString("UTF-8").removePrefix("\uFEFF")
}

internal fun privateGet(url: String, headers: Map<String, String> = emptyMap()): String {
    val connection = URI(url).toURL().openConnection(Proxy.NO_PROXY) as HttpURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 12_000
        connection.readTimeout = 12_000
        connection.setRequestProperty("Accept-Encoding", "identity")
        headers.forEach(connection::setRequestProperty)
        checkPrivateStatus(connection.responseCode)
        return connection.inputStream.use { it.readPrivateText() }
    } finally {
        connection.disconnect()
    }
}
