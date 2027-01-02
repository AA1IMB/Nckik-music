package com.nckik.music.data

import com.nckik.music.core.ListeningStats
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*

@Serializable
data class LanServerConfig(
    val host: String = "", val port: Int = 0, val deviceName: String = "", val appVersion: String = "",
    val autoCollection: Boolean = false, val autoStats: Boolean = false, val pin: String = "",
    val syncScope: Set<String> = setOf("favorites", "playlists", "lyrics", "radio"),
)

data class LanLinkTarget(val host: String, val port: Int, val token: String, val pin: String = "") {
    override fun toString() = "LanLinkTarget(host=$host, port=$port)"
}

internal data class SharedColors(val base: String, val panel: String, val accent: String, val ticket: String = "") {
    init {
        require(listOf(base, panel, accent).all { Regex("#[0-9a-fA-F]{6}").matches(it) })
    }

    fun applyTo(theme: com.nckik.music.core.CustomTheme) = theme.copy(
        preset = "custom", accentMode = "fixed", customBase = base, customPanel = panel, accentColor = accent,
    )
}

@Serializable
data class LanLinkInfo(
    val appVersion: String, val deviceName: String, val capabilities: List<String>, val trackCount: Int,
)

@Serializable
data class LanTrackItem(
    val id: String, val title: String, val artist: String = "", val album: String = "",
    val duration: Double = 0.0, val mimeType: String = "", val startSec: Double? = null,
    val endSec: Double? = null, val hasCover: Boolean = false, val hasLyrics: Boolean = false, val canSave: Boolean = false,
    val offlineAlbum: String? = null, val trackNumber: Int = 0,
    val albumArtist: String = "", val year: String = "", val discNumber: Int = 0,
    val sampleRate: Int = 0, val bitDepth: Int = 0,
)

@Serializable
data class LanLibraryPage(val total: Int, val offset: Int, val limit: Int, val items: List<LanTrackItem>,
    val offlinePlaylists: Boolean = false, val name: String = "")

@Serializable
internal data class PcPlaylist(val id: String, val name: String, val count: Int)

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
        if (uri.scheme == "https") {
            require(uri.rawPath == "/pair" && uri.rawUserInfo == null &&
                Regex("[0-9a-f]{64}").matches(uri.rawFragment.orEmpty()) &&
                Regex("token=[a-zA-Z0-9_-]{32}").matches(uri.rawQuery.orEmpty()))
            return LanLinkTarget(uri.host.orEmpty(), uri.port, uri.rawQuery.substringAfter('='), uri.rawFragment).also(::validate)
        }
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
        val scheme = if (target.pin.isEmpty()) "http" else "https"
        return "$scheme://${target.host}:${target.port}$path"
    }

    private fun encode(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    fun authHeaders(target: LanLinkTarget): Map<String, String> {
        validate(target)
        return mapOf("Authorization" to "Bearer ${target.token}")
    }

    fun streamUrl(target: LanLinkTarget, trackId: String) = url(target, "/api/stream/${encode(trackId)}")

    fun coverUrl(target: LanLinkTarget, trackId: String) = url(target, "/api/cover/${encode(trackId)}")

    internal fun enroll(target: LanLinkTarget, name: String): LanLinkTarget {
        require(target.pin.isNotEmpty())
        val result = request(target, "/api/enroll", buildJsonObject { put("name", name.take(48)) }.toString())
        val token = result["token"]?.jsonPrimitive?.contentOrNull ?: invalid()
        if (!Regex("[a-zA-Z0-9_-]{43}").matches(token)) invalid()
        return target.copy(token = token)
    }

    internal fun reachable(target: LanLinkTarget): Boolean = runCatching {
        val conn = LanSecure.open(url(target, "/api/ping"), target.pin)
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 1500
            conn.readTimeout = 1500
            conn.useCaches = false
            authHeaders(target).forEach(conn::setRequestProperty)
            conn.responseCode == 204
        } finally { conn.disconnect() }
    }.getOrDefault(false)

    fun fetchInfo(target: LanLinkTarget): LanLinkInfo = decode { json.decodeFromJsonElement(request(target, "/api/info")) }

    internal fun offlineAlbum(target: LanLinkTarget, albumKey: String): LanOfflineAlbumResponse {
        require(lanKey.matches(albumKey)) { "专辑标识无效，暂时无法核对" }
        return try {
            json.decodeFromJsonElement<LanOfflineAlbumResponse>(
                request(target, "/api/offline-album/${encode(albumKey)}")
            ).validated(albumKey)
        } catch (e: AlbumUnavailable) {
            throw e
        } catch (_: java.io.IOException) {
            throw albumError(0)
        } catch (_: IllegalArgumentException) {
            throw AlbumUnavailable("INVALID", "电脑清单无效，暂时无法核对")
        }
    }

    fun fetchLibrary(target: LanLinkTarget, query: String = "", offset: Int = 0, limit: Int = 200): LanLibraryPage =
        decode { json.decodeFromJsonElement(request(target, "/api/library?q=${encode(query)}&offset=$offset&limit=$limit")) }

    private val playlistId = Regex("[a-f0-9]{24}")

    internal fun playlists(target: LanLinkTarget): List<PcPlaylist> = decode {
        val lists = json.decodeFromJsonElement<List<PcPlaylist>>(
            request(target, "/api/offline-playlists")["playlists"] ?: invalid())
        if (lists.size > 100 || lists.any { !playlistId.matches(it.id) || it.name.isBlank() ||
                it.name.length > 60 || it.count !in 1..2000 }) invalid()
        lists
    }

    internal fun playlist(target: LanLinkTarget, list: PcPlaylist): List<LocalTrack> = decode {
        if (!playlistId.matches(list.id)) invalid()
        val page = json.decodeFromJsonElement<LanLibraryPage>(request(target, "/api/offline-playlists/${list.id}"))
        if (page.name != list.name || page.total != list.count)
            throw LanTransferException("歌单已更改，请重新打开")
        if (page.total !in 1..2000 || page.total != page.items.size || page.items.any { !it.canSave ||
                !Regex("lan:[a-f0-9]{24}").matches(it.id) || (it.startSec ?: 0.0) != 0.0 || it.endSec != null }) invalid()
        page.items.map { it.playable() }
    }

    internal fun album(target: LanLinkTarget, seed: LocalTrack): List<LocalTrack> = decode {
        val page = json.decodeFromJsonElement<LanLibraryPage>(request(target, "/api/album/${encode(seed.id)}"))
        if (seed.albumId == null || page.total != page.items.size || page.items.none { it.id == seed.id } ||
            page.items.any { !it.canSave || it.offlineAlbum != seed.albumId || !Regex("lan:[a-f0-9]{24}").matches(it.id) }) invalid()
        page.items.map { it.playable() }
    }

    internal fun offlineCover(target: LanLinkTarget, id: String): ByteArray? {
        val connection = LanSecure.open(coverUrl(target, id), target.pin)
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 5000
            connection.readTimeout = 5000
            connection.useCaches = false
            authHeaders(target).forEach(connection::setRequestProperty)
            if (connection.responseCode != 200 || connection.contentType !in setOf("image/png", "image/jpeg", "image/webp") ||
                connection.contentLength !in 1..8 * 1024 * 1024) return null
            val bytes = ByteArray(connection.contentLength)
            java.io.DataInputStream(connection.inputStream).use { it.readFully(bytes) }
            return bytes
        } finally { connection.disconnect() }
    }

    private fun accessDenied(connection: HttpURLConnection): LanTransferException =
        if (connection.getHeaderField("X-Nckik-Offline") == "disabled")
            LanTransferException("请在电脑端打开「允许保存到手机」，然后重试", stopBatch = true)
        else LanTransferException("电脑端拒绝访问，请重新配对", stopBatch = true)

    internal fun manifest(target: LanLinkTarget, id: String): OfflineManifest =
        decode { json.decodeFromJsonElement(request(target, "/api/manifest/${encode(id)}")) }

    internal fun download(target: LanLinkTarget, id: String, info: OfflineManifest, offset: Long,
        consume: (java.io.InputStream) -> Unit) {
        val connection = LanSecure.open(url(target, "/api/download/${encode(id)}"), target.pin)
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 10_000
            connection.readTimeout = 20_000
            connection.useCaches = false
            authHeaders(target).forEach(connection::setRequestProperty)
            connection.setRequestProperty("Accept-Encoding", "identity")
            connection.setRequestProperty("If-Match", info.etag)
            connection.setRequestProperty("Range", "bytes=$offset-")
            when (connection.responseCode) {
                206 -> Unit
                412 -> throw LanTransferException("电脑上的文件已更改，请重新保存")
                429 -> throw LanTransferException("电脑正在传输其他歌曲，请稍后重试", stopBatch = true)
                403 -> throw accessDenied(connection)
                else -> throw LanTransferException("下载中断，请重新保存以继续")
            }
            if (connection.getHeaderField("ETag") != info.etag ||
                connection.getHeaderField("Content-Range") != "bytes $offset-${info.size - 1}/${info.size}" ||
                connection.contentLengthLong != info.size - offset) throw LanTransferException("文件分段不匹配，请重试")
            connection.inputStream.use(consume)
        } finally {
            connection.disconnect()
        }
    }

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

    internal fun previewFromPc(target: LanLinkTarget, enhanced: Boolean): HandoffReview = decode {
        if (!enhanced) {
            val payload = exportHandoffFromPc(target)
            return@decode HandoffReview(payload, payload.items.size, 0, payload.currentIndex).validated()
        }
        val reply = request(target, "/api/handoff/preview", """{"op":"export"}""")
        val result = json.decodeFromJsonElement<HandoffReview>(reply["review"] ?: invalid())
        require(result.revision.length in 1..100)
        result.validated()
    }

    internal fun checkHandoff(target: LanLinkTarget, payload: LanHandoffPayload, enhanced: Boolean): HandoffCheck = decode {
        val ids = payload.items.mapNotNull { it.id.takeIf { id -> id.startsWith("lan:") } }.toSet()
        if (!enhanced) {
            // 旧版只提供分页曲库。没有电脑本地曲目时无需请求曲库。
            val missing = ids.toMutableSet()
            var offset = 0
            while (missing.isNotEmpty()) {
                val page = fetchLibrary(target, offset = offset)
                missing.removeAll(page.items.map { it.id }.toSet())
                offset += page.items.size
                if (page.items.isEmpty() || offset >= page.total || offset >= 20000) break
            }
            return@decode HandoffCheck(missing = missing)
        }
        val reply = request(target, "/api/handoff/preview", buildJsonObject {
            put("op", "check")
            put("ids", JsonArray(ids.map(::JsonPrimitive)))
        }.toString())
        val missing = reply.getValue("missing").jsonArray.map { it.jsonPrimitive.content }.toSet()
        val revision = reply.syncText("revision")
        require(revision.length in 1..100 && ids.containsAll(missing))
        HandoffCheck(revision, missing)
    }

    internal fun pauseHandoff(target: LanLinkTarget, revision: String): Boolean = decode {
        if (revision.isEmpty()) return@decode false
        val reply = request(target, "/api/handoff/preview", buildJsonObject {
            put("op", "pause")
            put("revision", revision)
        }.toString())
        reply["paused"] == JsonPrimitive(true)
    }

    internal fun sendReviewedHandoff(target: LanLinkTarget, review: HandoffReview): Boolean = decode {
        val payload = review.validated().payload
        require(review.allowed)
        val body = json.encodeToJsonElement(payload).jsonObject.toMutableMap()
        if (review.revision.isNotEmpty()) body["revision"] = JsonPrimitive(review.revision)
        val reply = request(target, "/api/handoff/receive", JsonObject(body).toString())
        if (reply["appliedCount"]?.jsonPrimitive?.intOrNull != payload.items.size) invalid()
        review.revision.isNotEmpty() && reply["started"] == JsonPrimitive(true)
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

    internal fun exchangeColors(target: LanLinkTarget, action: String, colors: SharedColors?): SharedColors? {
        if (target.pin.isBlank()) throw LanTransferException("请先加密配对")
        val body = buildJsonObject {
            put("action", action)
            if (action == "send" && colors != null) {
                put("base", colors.base)
                put("panel", colors.panel)
                put("accent", colors.accent)
            }
            if (action == "consume") put("ticket", colors?.ticket.orEmpty())
        }
        val reply = request(target, "/api/theme", body.toString(), 2048)
        if (reply["ok"]?.jsonPrimitive?.booleanOrNull != true) throw LanTransferException("共享失败")
        val row = reply["colors"] as? JsonObject ?: return null
        return try {
            SharedColors(row.getValue("base").jsonPrimitive.content, row.getValue("panel").jsonPrimitive.content,
                row.getValue("accent").jsonPrimitive.content, row.getValue("ticket").jsonPrimitive.content.also {
                    require(it.length in 1..64)
                })
        } catch (_: Exception) {
            throw LanTransferException("配色无效，请重新发送")
        }
    }

    internal fun collectionDelta(target: LanLinkTarget, body: JsonObject): JsonObject {
        if (target.pin.isBlank()) throw LanTransferException("请扫描电脑上的加密配对码")
        val reply = request(target, "/api/collection/delta", body.toString(), 8 * 1024 * 1024)
        val error = reply["syncError"]?.jsonPrimitive?.content ?: return reply
        throw LanTransferException(when (error) {
            "stale" -> "曲库已变更，请重新预览"
            "pending" -> "上次同步未完成，请继续同步"
            "denied" -> "授权已变更，请在电脑上检查同步权限"
            "limit" -> "变更过多，请减少同步范围或清理歌单后重试"
            "damaged" -> "电脑曲库读取不完整，已暂停同步。请在电脑上恢复备份后重试。"
            "storage" -> "电脑未能保存，请检查磁盘空间后重试"
            else -> "无法读取变更，请更新两端应用后重试"
        })
    }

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
        val connection = LanSecure.open(url(target, path), target.pin)
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 10_000
            connection.readTimeout = when {
                path.startsWith("/api/manifest/") || path.startsWith("/api/offline-album/") -> 60_000
                path == "/api/collection/delta" -> 25_000
                path.startsWith("/api/handoff/") -> 18_000
                else -> 10_000
            }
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
            val status = connection.responseCode
            if (status !in 200..299 && path.startsWith("/api/offline-album/"))
                throw albumError(status, connection.getHeaderField("X-Nckik-Offline"))
            when (status) {
                in 200..299 -> Unit
                401, 403 -> {
                    if (path == "/api/collection/delta") throw LanTransferException("请在电脑上允许这台手机同步曲库")
                    if (path.startsWith("/api/offline-playlists"))
                        throw LanTransferException("请检查电脑上的歌单共享和保存权限")
                    throw accessDenied(connection)
                }
                404 -> if (path == "/api/theme") throw LanTransferException("请将电脑端更新至 2.9.4 或更高版本")
                    else if (path == "/api/collection/delta") throw LanTransferException("请更新电脑端并开启曲库同步")
                    else throw LanTransferException("电脑上找不到此内容，请刷新后重试")
                409 -> if (path.startsWith("/api/handoff/")) throw LanTransferException("电脑队列已变更或为空，请重新预览")
                    else throw LanTransferException("电脑上的内容已变更，请刷新后重试")
                429 -> throw LanTransferException("电脑正忙，请稍后重试", stopBatch = true)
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
            throw LanTransferException("连接电脑端失败，请检查网络或配对状态", stopBatch = true)
        } catch (_: IllegalArgumentException) {
            invalid()
        } finally {
            connection.disconnect()
        }
    }
}
