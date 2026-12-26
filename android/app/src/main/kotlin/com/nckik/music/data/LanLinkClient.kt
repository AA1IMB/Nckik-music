package com.nckik.music.data

import com.nckik.music.core.ListeningStats
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*

@Serializable
data class LanServerConfig(
    val host: String = "", val port: Int = 0, val deviceName: String = "", val appVersion: String = "",
    val autoCollection: Boolean = false, val autoStats: Boolean = false,
)

data class LanLinkTarget(val host: String, val port: Int, val token: String) {
    override fun toString() = "LanLinkTarget(host=$host, port=$port)"
}

@Serializable
data class LanLinkInfo(
    val appVersion: String, val deviceName: String, val capabilities: List<String>, val trackCount: Int,
)

@Serializable
data class LanTrackItem(
    val id: String, val title: String, val artist: String = "", val album: String = "",
    val duration: Double = 0.0, val mimeType: String = "", val startSec: Double? = null,
    val endSec: Double? = null, val hasCover: Boolean = false, val hasLyrics: Boolean = false,
)

@Serializable
data class LanLibraryPage(val total: Int, val offset: Int, val limit: Int, val items: List<LanTrackItem>)

@Serializable
data class LanRemoteTrack(
    val id: String = "", val title: String = "", val artist: String = "", val album: String = "", val source: String = "",
)

@Serializable
data class LanRemoteState(
    val playing: Boolean = false, val positionSec: Double = 0.0, val durationSec: Double = 0.0,
    val volume: Double = 1.0, val muted: Boolean = false, val playMode: String = "seq",
    val exclusive: Boolean = false, val bitPerfect: Boolean = false, val audioPath: String = "",
    val track: LanRemoteTrack? = null, val queueIndex: Int = -1, val queueLength: Int = 0,
)

@Serializable
data class LanHandoffItem(
    val id: String, val title: String = "", val artist: String = "", val album: String = "",
    val duration: Double = 0.0, val source: String = "", val startSec: Double? = null,
    val endSec: Double? = null, val coverUrl: String? = null,
)

@Serializable
data class LanHandoffPayload(
    val schema: String = "nckik-handoff", val version: Int = 1, val exportedAt: Long = 0L,
    val playing: Boolean = false, val positionSec: Double = 0.0, val currentIndex: Int = 0,
    val items: List<LanHandoffItem> = emptyList(),
)

/** 阻塞式请求，请在后台线程调用。配对令牌仅从安全凭据存储加载。 */
object LanLinkClient {
    private const val MAX_BYTES = 4 * 1024 * 1024
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    fun parseAndValidatePairUrl(rawUrl: String): LanLinkTarget {
        val raw = rawUrl.trim()
        val uri = runCatching { URI(raw) }.getOrNull()
        require(uri != null && uri.rawPath in setOf("/pair", "/api/info")) { "配对链接路径无效" }
        val target = LanTransferClient.parseAndValidateLanUrl(raw.replaceFirst(uri.rawPath + "?", "/api/info?"))
        return LanLinkTarget(target.host, target.port, target.token).also { validate(it) }
    }

    private fun validate(target: LanLinkTarget) {
        require(target.host.all { it in '0'..'9' || it == '.' } &&
            target.token.isNotBlank() && target.token.all { it in '!'..'~' }) { "局域网地址或令牌无效" }
        // 直接构造的目标也必须通过与扫码相同的私有地址检查。
        LanTransferClient.parseAndValidateLanUrl("http://${target.host}:${target.port}/api/info?token=check")
    }

    private fun url(target: LanLinkTarget, path: String): String {
        validate(target)
        return "http://${target.host}:${target.port}$path"
    }

    private fun encode(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    fun authHeaders(target: LanLinkTarget): Map<String, String> {
        validate(target)
        return mapOf("Authorization" to "Bearer ${target.token}")
    }

    fun streamUrl(target: LanLinkTarget, trackId: String) = url(target, "/api/stream/${encode(trackId)}")

    fun coverUrl(target: LanLinkTarget, trackId: String) = url(target, "/api/cover/${encode(trackId)}")

    fun fetchInfo(target: LanLinkTarget): LanLinkInfo = decode { json.decodeFromJsonElement(request(target, "/api/info")) }

    fun fetchLibrary(target: LanLinkTarget, query: String = "", offset: Int = 0, limit: Int = 200): LanLibraryPage =
        decode { json.decodeFromJsonElement(request(target, "/api/library?q=${encode(query)}&offset=$offset&limit=$limit")) }

    fun fetchLyrics(target: LanLinkTarget, trackId: String): Pair<String, String> = decode {
        val lyrics = request(target, "/api/lyrics/${encode(trackId)}")
        lyrics["lrc"]?.jsonPrimitive?.contentOrNull.orEmpty() to
            lyrics["tr"]?.jsonPrimitive?.contentOrNull.orEmpty()
    }

    fun fetchRemoteState(target: LanLinkTarget): LanRemoteState =
        remoteState(request(target, "/api/remote/state"))

    fun sendRemoteCommand(target: LanLinkTarget, cmd: String, params: Map<String, Any?> = emptyMap()): LanRemoteState {
        val body = buildJsonObject {
            params.forEach { (key, value) -> put(key, parameter(value)) }
            put("command", cmd)
        }
        return remoteState(request(target, "/api/remote/command", body.toString()))
    }

    private fun parameter(value: Any?): JsonElement = when (value) {
        null -> JsonNull
        is JsonElement -> value
        is Boolean -> JsonPrimitive(value)
        is Number -> JsonPrimitive(value)
        is String -> JsonPrimitive(value)
        is Iterable<*> -> JsonArray(value.map(::parameter))
        is Map<*, *> -> buildJsonObject { value.forEach { (key, item) -> put(key.toString(), parameter(item)) } }
        else -> throw LanTransferException("不支持的遥控参数")
    }

    private fun publicTrack(item: JsonElement): JsonObject {
        val fields = item as? JsonObject ?: JsonObject(mapOf("id" to item))
        val id = fields["id"] ?: fields["path"] ?: fields["trackId"] ?: invalid()
        return JsonObject(fields + ("id" to id))
    }

    private fun remoteState(reply: JsonObject): LanRemoteState = decode {
        val state = (reply["state"] ?: reply).jsonObject.toMutableMap()
        state["track"]?.takeUnless { it == JsonNull }?.let { state["track"] = publicTrack(it) }
        state["playMode"]?.let { state["playMode"] = JsonPrimitive(it.jsonPrimitive.content) }
        json.decodeFromJsonElement(JsonObject(state))
    }

    fun exportHandoffFromPc(target: LanLinkTarget): LanHandoffPayload = decode {
        val reply = request(target, "/api/handoff/export")
        val payload = (reply["handoff"] ?: reply).jsonObject
        if ("schema" !in payload || "version" !in payload) invalid()
        val fields = payload.toMutableMap()
        fields["items"] = JsonArray(payload["items"]?.jsonArray?.map(::publicTrack) ?: invalid())
        fields["exportedAt"]?.let { fields["exportedAt"] = JsonPrimitive(it.jsonPrimitive.longOrNull ?: 0L) }
        json.decodeFromJsonElement<LanHandoffPayload>(JsonObject(fields)).also(::checkPayload)
    }

    private fun checkPayload(payload: LanHandoffPayload) {
        if (payload.schema != "nckik-handoff" || payload.version != 1) invalid()
    }

    fun sendHandoffToPc(target: LanLinkTarget, payload: LanHandoffPayload): Int {
        checkPayload(payload)
        val reply = request(target, "/api/handoff/receive", json.encodeToString(payload))
        return (reply["appliedCount"] as? JsonPrimitive)?.intOrNull?.takeIf { it >= 0 } ?: invalid()
    }

    private inline fun <T> decode(block: () -> T): T = try {
        block()
    } catch (_: IllegalArgumentException) {
        invalid()
    }

    private fun invalid(): Nothing = throw LanTransferException("电脑端返回的数据无效")

    fun syncCollection(target: LanLinkTarget, local: JsonObject): JsonObject {
        if ("collection" !in fetchInfo(target).capabilities) {
            throw LanTransferException("请在电脑端开启允许同步在线曲库，再启动局域网服务")
        }
        val reply = request(target, "/api/collection/sync", json.encodeToString(local), 8 * 1024 * 1024)
        return CollectionSync.sanitize(reply["collection"] as? JsonObject ?: invalid())
    }

    fun syncStats(target: LanLinkTarget, local: ListeningStats.StatsStore): ListeningStats.StatsStore {
        if ("stats" !in fetchInfo(target).capabilities) {
            throw LanTransferException("请在电脑端勾选允许同步听歌统计，再开启局域网服务")
        }
        val reply = request(target, "/api/stats/sync", json.encodeToString(local), 32 * 1024 * 1024)
        val stats = reply["stats"] as? JsonObject ?: invalid()
        if (stats["version"] != JsonPrimitive(ListeningStats.STATS_VERSION) || stats["events"] !is JsonArray) invalid()
        return ListeningStats.normalizeStatsStore(stats)
    }

    private fun request(target: LanLinkTarget, path: String, body: String? = null, limit: Int = MAX_BYTES): JsonObject {
        val connection = URL(url(target, path)).openConnection(Proxy.NO_PROXY) as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 10_000
            connection.readTimeout = 10_000
            connection.useCaches = false
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Accept-Encoding", "identity")
            authHeaders(target).forEach(connection::setRequestProperty)
            if (body != null) {
                val bytes = body.toByteArray()
                if (bytes.size > limit) throw LanTransferException("发送数据超过 ${limit / 1048576} MiB")
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            when (val status = connection.responseCode) {
                in 200..299 -> Unit
                401, 403 -> throw LanTransferException("电脑端拒绝访问，请重新配对")
                else -> throw LanTransferException("电脑端请求失败（HTTP $status）")
            }
            val output = ByteArrayOutputStream()
            connection.inputStream.use { input ->
                val buffer = ByteArray(8192)
                while (true) {
                    val size = input.read(buffer)
                    if (size < 0) break
                    if (size + output.size() > limit) throw LanTransferException("响应超过 ${limit / 1048576} MiB")
                    output.write(buffer, 0, size)
                }
            }
            val reply = json.parseToJsonElement(output.toString("UTF-8")).jsonObject
            if (reply["ok"] == JsonPrimitive(false)) throw LanTransferException("电脑端未能完成请求")
            return reply
        } catch (error: LanTransferException) {
            throw error
        } catch (_: java.io.IOException) {
            throw LanTransferException("连接电脑端失败，请检查网络或配对状态")
        } catch (_: IllegalArgumentException) {
            invalid()
        } finally {
            connection.disconnect()
        }
    }
}
