package com.nckik.music.data

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URI
import java.net.URISyntaxException
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull

class LanTarget internal constructor(val host: String, val port: Int, internal val token: String)

enum class LanMode(internal val endpoint: String) { Send("/api/payload"), Receive("/api/upload") }

enum class LanKind(val label: String) { Backup("备份"), Theme("主题") }

data class LanSessionInfo(
    val mode: LanMode,
    val kind: LanKind,
    val appVersion: String,
    val expiresAt: Long,
    val apiUrl: String,
)

class LanTransferException(message: String, val stopBatch: Boolean = false) : IOException(message)

/** 网络操作为阻塞式，请在后台线程调用。 */
object LanTransferClient {
    private const val MAX_BYTES = 4 * 1024 * 1024
    private const val TIMEOUT_MS = 10_000
    private val ipv4 = Regex("(?:0|[1-9][0-9]{0,2})(?:\\.(?:0|[1-9][0-9]{0,2})){3}")

    fun parseAndValidateLanUrl(rawUrl: String): LanTarget {
        val uri = parseUri(rawUrl.trim())
        require(uri.scheme.equals("http", ignoreCase = true)) { "局域网链接必须使用 HTTP" }
        val host = uri.host.orEmpty()
        require(isPrivateHost(host)) { "局域网链接必须使用私有 IPv4 地址或 127.0.0.1" }
        require(uri.port in 1..65535 && uri.rawUserInfo == null && uri.rawFragment == null) {
            "局域网链接的端口或格式无效"
        }
        require(uri.rawPath == "/t" || uri.rawPath == "/api/info") { "局域网链接路径无效" }
        val tokens = uri.rawQuery.orEmpty().split('&').mapNotNull { parameter ->
            if (decodeQuery(parameter.substringBefore('=')) == "token") {
                decodeQuery(parameter.substringAfter('=', ""))
            } else null
        }
        val token = tokens.singleOrNull()
        require(!token.isNullOrBlank()) { "局域网链接必须包含一个有效令牌" }
        return LanTarget(host, uri.port, token)
    }

    fun inspectSession(target: LanTarget): LanSessionInfo {
        val info = parseObject(request(target, "/api/info"))
        val mode = when (info.string("mode")) {
            "send" -> LanMode.Send
            "receive" -> LanMode.Receive
            else -> invalidResponse()
        }
        val kind = when (info.string("kind")) {
            "backup" -> LanKind.Backup
            "theme" -> LanKind.Theme
            else -> invalidResponse()
        }
        val version = info["version"] as? JsonPrimitive
        val expiry = info["expiresAt"] as? JsonPrimitive
        val expiresAt = expiry?.takeUnless { it.isString }?.longOrNull ?: invalidResponse()
        val appVersion = info.string("appVersion")?.takeIf { it.isNotBlank() } ?: invalidResponse()
        val apiUrl = info.string("apiUrl") ?: invalidResponse()
        if (info.string("schema") != "nckik-lan-transfer" ||
            version == null || version.isString || version.longOrNull != 1L ||
            apiUrl != endpointUrl(target, mode.endpoint)
        ) invalidResponse()
        if (expiresAt <= System.currentTimeMillis()) throw LanTransferException("电脑端会话已过期，请重新生成二维码")
        return LanSessionInfo(mode, kind, appVersion, expiresAt, apiUrl)
    }

    fun downloadPayload(target: LanTarget): String = request(target, LanMode.Send.endpoint)

    fun uploadPayload(target: LanTarget, jsonBody: String): Boolean {
        if (jsonBody.length > MAX_BYTES) tooLarge()
        val body = try {
            jsonBody.encodeToByteArray(throwOnInvalidSequence = true)
        } catch (_: CharacterCodingException) {
            throw LanTransferException("发送的数据无法编码为 UTF-8")
        }
        if (body.size > MAX_BYTES) tooLarge()
        val response = parseObject(request(target, LanMode.Receive.endpoint, body))
        return (response["ok"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull == true
    }

    private fun request(target: LanTarget, path: String, body: ByteArray? = null): String {
        // 校验后直接连接数字地址，避免系统代理或重定向改变目标。
        require(isPrivateHost(target.host) && target.port in 1..65535 && target.token.isNotBlank()) {
            "局域网链接无效"
        }
        @Suppress("DEPRECATION")
        val connection = URL(endpointUrl(target, path)).openConnection(Proxy.NO_PROXY) as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            connection.useCaches = false
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Accept-Encoding", "identity")
            if (body != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }
            when (val status = connection.responseCode) {
                in 200..299 -> Unit
                403 -> throw LanTransferException("电脑端拒绝访问，请检查链接或重新生成二维码")
                409 -> throw LanTransferException("电脑端正在传输，请稍后重试")
                413 -> tooLarge()
                else -> throw LanTransferException("电脑端请求失败（HTTP $status）")
            }
            if (connection.contentLengthLong > MAX_BYTES) tooLarge()
            val bytes = connection.inputStream.use { input ->
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (output.size() < MAX_BYTES) {
                    val count = input.read(buffer, 0, minOf(buffer.size, MAX_BYTES - output.size()))
                    if (count < 0) break
                    output.write(buffer, 0, count)
                }
                if (output.size() == MAX_BYTES && input.read() != -1) tooLarge()
                output.toByteArray()
            }
            return try {
                Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
            } catch (_: CharacterCodingException) {
                throw LanTransferException("电脑端返回的数据不是有效的 UTF-8")
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun isPrivateHost(host: String): Boolean {
        if (!ipv4.matches(host)) return false
        val octets = host.split('.').map(String::toInt)
        if (octets.any { it > 255 }) return false
        val (first, second) = octets
        return host == "127.0.0.1" || first == 10 || (first == 172 && second in 16..31) ||
            (first == 192 && second == 168)
    }

    private fun endpointUrl(target: LanTarget, path: String): String =
        "http://${target.host}:${target.port}$path?token=${URLEncoder.encode(target.token, "UTF-8")}"

    private fun parseUri(text: String): URI = try {
        URI(text)
    } catch (_: URISyntaxException) {
        throw IllegalArgumentException("局域网链接格式无效")
    }

    private fun decodeQuery(text: String): String = URLDecoder.decode(text, "UTF-8")

    private fun parseObject(text: String): JsonObject = try {
        Json.parseToJsonElement(text) as? JsonObject ?: invalidResponse()
    } catch (_: IllegalArgumentException) {
        invalidResponse()
    }

    private fun JsonObject.string(key: String): String? =
        (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun tooLarge(): Nothing = throw LanTransferException("数据超过 4 MiB")

    private fun invalidResponse(): Nothing = throw LanTransferException("电脑端返回的会话数据无效")
}
