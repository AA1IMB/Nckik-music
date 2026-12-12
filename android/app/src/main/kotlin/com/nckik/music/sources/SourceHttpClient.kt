package com.nckik.music.sources

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.util.zip.GZIPInputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

internal class SourceHttpResponse(
    val body: ByteArray,
    val headers: Map<String, List<String>>,
    val status: Int,
) {
    val text: String get() = body.toString(Charsets.UTF_8)
    fun header(name: String): List<String> = headers.entries.firstOrNull { it.key.equals(name, true) }?.value.orEmpty()
}

class SourceHttpClient {
    suspend fun get(url: String, headers: Map<String, String> = emptyMap()): String =
        request(url, headers, null, "").text

    suspend fun postForm(url: String, fields: Map<String, String>, headers: Map<String, String> = emptyMap()): String =
        formResponse(url, fields, headers).text

    suspend fun postJson(url: String, body: JsonObject, headers: Map<String, String> = emptyMap()): String =
        jsonResponse(url, body, headers).text

    internal suspend fun getResponse(url: String, headers: Map<String, String> = emptyMap(), allowRedirect: Boolean = false) =
        request(url, headers, null, "", allowRedirect)

    internal suspend fun formResponse(
        url: String, fields: Map<String, String>, headers: Map<String, String>, allowRedirect: Boolean = false,
    ) = request(url, headers, queryString(fields), "application/x-www-form-urlencoded; charset=UTF-8", allowRedirect)

    internal suspend fun jsonResponse(url: String, body: JsonObject, headers: Map<String, String>) =
        request(url, headers, body.toString(), "application/json; charset=UTF-8")

    private suspend fun request(
        url: String, headers: Map<String, String>, body: String?, contentType: String, allowRedirect: Boolean = false,
    ): SourceHttpResponse =
        withContext(Dispatchers.IO) {
            val target = URL(url)
            if (target.protocol !in setOf("http", "https") || target.userInfo != null) throw IOException("接口地址无效")
            val connection = target.openConnection() as HttpURLConnection
            try {
                connection.connectTimeout = 12_000
                connection.readTimeout = 12_000
                connection.instanceFollowRedirects = false
                connection.useCaches = false
                connection.setRequestProperty("Accept-Encoding", "gzip")
                connection.setRequestProperty("Accept", "application/json")
                headers.forEach { (key, value) -> connection.setRequestProperty(key, value) }
                if (body != null) {
                    val payload = body.toByteArray(Charsets.UTF_8)
                    connection.requestMethod = "POST"
                    connection.doOutput = true
                    connection.setRequestProperty("Content-Type", contentType)
                    connection.setFixedLengthStreamingMode(payload.size)
                    connection.outputStream.use { it.write(payload) }
                }
                val status = connection.responseCode
                when (status) {
                    401 -> sourceFailure(SourceErrorCode.EXPIRED, "登录已失效，请重新登录")
                    403 -> sourceFailure(SourceErrorCode.UNPLAYABLE, "平台拒绝了此请求")
                    404 -> sourceFailure(SourceErrorCode.NOT_FOUND, "平台找不到所请求的内容")
                    412, 429 -> sourceFailure(SourceErrorCode.RATE_LIMITED, "请求过于频繁，请稍后重试")
                }
                val responseHeaders = connection.headerFields.filterKeys { it != null }
                if (allowRedirect && status in 300..399) {
                    return@withContext SourceHttpResponse(byteArrayOf(), responseHeaders, status)
                }
                if (status !in 200..299) throw IOException("平台请求失败")
                connection.inputStream.use { raw ->
                    val stream = if (connection.contentEncoding.equals("gzip", true)) GZIPInputStream(raw) else raw
                    stream.use {
                        val output = ByteArrayOutputStream()
                        val buffer = ByteArray(8192)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val length = stream.read(buffer, 0, minOf(buffer.size, MAX_BYTES - output.size() + 1))
                            if (length < 0) break
                            if (length > MAX_BYTES - output.size()) throw IOException("平台响应过大")
                            output.write(buffer, 0, length)
                        }
                        SourceHttpResponse(output.toByteArray(), responseHeaders, status)
                    }
                }
            } finally {
                connection.disconnect()
            }
        }

    private companion object {
        const val MAX_BYTES = 4 * 1024 * 1024
    }
}

internal class SourceFailure(val code: SourceErrorCode, message: String) : Exception(message)
internal fun sourceFailure(code: SourceErrorCode, message: String): Nothing = throw SourceFailure(code, message)
internal suspend fun <T> sourceCall(action: suspend () -> T): SourceResult<T> = try {
    SourceResult(true, action())
} catch (error: CancellationException) {
    throw error
} catch (error: SourceFailure) {
    SourceResult(false, code = error.code, message = error.message.orEmpty())
} catch (_: Exception) {
    SourceResult(false, code = SourceErrorCode.NETWORK, message = "无法读取平台响应，请稍后重试")
}

internal fun <T> SourceResult<T>.requireData(): T = data?.takeIf { ok } ?: sourceFailure(code, message)
internal fun encodeQuery(value: String): String = URLEncoder.encode(value, Charsets.UTF_8.name())
    .replace("+", "%20").replace("%7E", "~")
internal fun queryString(fields: Map<String, String>): String =
    fields.entries.joinToString("&") { (key, value) -> "${encodeQuery(key)}=${encodeQuery(value)}" }
internal fun String.withQuery(vararg fields: Pair<String, Any>): String =
    this + "?" + queryString(fields.associate { (key, value) -> key to value.toString() })

internal fun String.parseObject(): JsonObject {
    val text = trim().removePrefix("\uFEFF")
    val payload = if (text.startsWith("{")) text else text.substringAfter('(', "").substringBeforeLast(')')
    return Json.parseToJsonElement(payload) as? JsonObject ?: throw IOException("平台响应格式无效")
}

internal fun JsonElement?.obj(): JsonObject = this as? JsonObject ?: JsonObject(emptyMap())
internal fun JsonObject.obj(key: String): JsonObject = get(key).obj()
internal fun JsonObject.text(vararg keys: String): String =
    keys.firstNotNullOfOrNull { key -> (get(key) as? JsonPrimitive)?.contentOrNull?.takeIf(String::isNotBlank) }.orEmpty()
internal fun JsonObject.rows(key: String): List<JsonObject> = (get(key) as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()
internal fun JsonObject.number(vararg keys: String): Double = text(*keys).toDoubleOrNull()?.takeIf(Double::isFinite) ?: 0.0
internal fun JsonObject.flag(key: String): Boolean = text(key) in setOf("true", "1")
internal fun String.webUrl(): String? {
    val value = if (startsWith("//")) "https:$this" else this
    val uri = try { URI(value) } catch (_: Exception) { return null }
    return value.takeIf { uri.scheme in setOf("http", "https") && uri.host != null && uri.userInfo == null }
}
internal fun String.coverUrl(): String? {
    val raw = trim()
    val url = when {
        raw.startsWith("//") -> "https:$raw"
        raw.startsWith("http://", ignoreCase = true) -> "https://" + raw.substring(7)
        raw.startsWith("https://", ignoreCase = true) -> "https://" + raw.substring(8)
        else -> return null
    }
    val uri = runCatching { URI(url) }.getOrNull() ?: return null
    return url.takeIf { !uri.host.isNullOrBlank() && uri.rawUserInfo == null && uri.port in -1..65535 }
}
internal fun String.cookieFields(): Map<String, String> = split(';').mapNotNull {
    val name = it.substringBefore('=').trim()
    val value = it.substringAfter('=', "").trim()
    if (name.isEmpty() || value.isEmpty()) null else name to value
}.toMap()
internal fun cookieHeaders(cookie: String): Map<String, String> =
    if (cookie.isBlank()) emptyMap() else mapOf("Cookie" to cookie)
internal const val WEB_USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

