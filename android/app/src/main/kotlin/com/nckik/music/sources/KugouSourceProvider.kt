package com.nckik.music.sources

import com.nckik.music.core.Lyrics
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import java.io.IOException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlin.math.roundToLong

class KugouSourceProvider(
    private val http: SourceHttpClient,
    private val cookie: suspend () -> String,
    private val gatewayUrl: suspend () -> String? = { null },
) : SourceProvider {
    override val source = MusicSourceId.KUGOU

    override suspend fun verifyCookie(cookieHeader: String) = sourceCall {
        val gateway = requireGateway()
        if (!gateway.startsWith("https://", true)) {
            sourceFailure(SourceErrorCode.UNSUPPORTED, "酷狗账号验证需要兼容的 HTTPS 自定义网关")
        }
        val fields = cookieHeader.cookieFields()
        val uid = fields["userid"]?.takeIf { (it.toLongOrNull() ?: 0) > 0 }
        if (uid == null || fields["token"].isNullOrBlank()) {
            sourceFailure(SourceErrorCode.UNAUTHENTICATED, "缺少酷狗音乐账号凭据")
        }
        val verification = sourceCall { gatewayGet(gateway, "/user/detail", cookieHeader) }
        if (verification.code == SourceErrorCode.NOT_FOUND) {
            sourceFailure(SourceErrorCode.UNSUPPORTED, "自定义网关不支持酷狗账号验证")
        }
        val result = verification.requireData()
        val profile = result.obj("user").ifEmpty { result }
        val returnedId = profile.text("userid", "userId", "uid")
        val nickname = profile.text("nickname", "nickName", "username")
        val avatar = profile.text("pic", "avatar", "avatarUrl").replace("{size}", "400").coverUrl().orEmpty()
        if (result.isEmpty() || (returnedId.isNotBlank() && returnedId != uid) ||
            (returnedId.isBlank() && nickname.isBlank() && avatar.isBlank())) {
            sourceFailure(SourceErrorCode.EXPIRED, "酷狗音乐登录已失效或网关未确认账号")
        }
        AccountProfile(source.id, true, uid, nickname.ifBlank { "酷狗音乐用户" }, avatar)
    }

    override suspend fun search(query: String, limit: Int, purpose: String, offset: Int, page: Int) = sourceCall {
        if (query.isBlank() || limit <= 0) return@sourceCall emptyList()
        val path = "/api/v3/search/song".withQuery("keyword" to query.trim(), "page" to page.coerceAtLeast(1),
            "pagesize" to limit.coerceAtMost(30), "plat" to 0, "version" to 8000, "showtype" to 1)
        val raw = try {
            http.get("https://mobilecdn.kugou.com$path", SEARCH_HEADERS)
        } catch (_: IOException) {
            // 旧版公开搜索接口仍提供纯 HTTP 入口，该请求只发送搜索词。
            http.get("http://mobilecdn.kugou.com$path", SEARCH_HEADERS)
        }
        val result = raw.parseObject()
        if (result.text("status").let { it.isNotBlank() && it != "1" }) {
            sourceFailure(SourceErrorCode.NETWORK, "酷狗音乐搜索暂不可用")
        }
        result.obj("data").rows("info").mapNotNull(::track).take(limit)
    }

    override suspend fun userPlaylists() = sourceCall {
        val gateway = requireGateway()
        val credential = cookie()
        val playlists = mutableListOf<OnlinePlaylist>()
        for (page in 1..200) {
            val data = gatewayGet(gateway, "/user/playlist".withQuery("page" to page, "pagesize" to 30), credential)
            val rows = data.rows("info").ifEmpty { data.rows("list") }
            playlists += rows.mapNotNull { row ->
                val id = row.text("global_collection_id", "listid", "specialid", "id").takeIf(String::isNotBlank)
                    ?: return@mapNotNull null
                OnlinePlaylist(id, source.id, row.text("name", "listname", "specialname").ifBlank { "歌单" },
                    row.text("pic", "imgurl", "cover").replace("{size}", "400").coverUrl(),
                    row.number("count", "songcount", "songCount").toInt(), row.text("nickname", "creator"))
            }
            val total = data.number("total").toInt()
            if (rows.size < 30 || total in 1..(page * 30)) break
        }
        playlists.distinctBy { it.id }
    }

    override suspend fun playlistTracks(playlistId: String): SourceResult<List<OnlineTrack>> = sourceCall {
        val gateway = requireGateway()
        val credential = cookie()
        val id = playlistId.removePrefix("kg:").trim()
        if (id.isBlank()) sourceFailure(SourceErrorCode.NOT_FOUND, "酷狗音乐歌单标识无效")
        val collection = id.startsWith("collection_")
        val path = if (collection) "/playlist/track/all" else "/playlist/track/all/new"
        val key = if (collection) "id" else "listid"
        val tracks = mutableListOf<OnlineTrack>()
        for (page in 1..200) {
            val data = gatewayGet(gateway, path.withQuery(key to id, "page" to page, "pagesize" to 30), credential)
            val rows = data.rows("songs").ifEmpty { data.rows("info").ifEmpty { data.rows("list") } }
            tracks += rows.mapNotNull { row -> track(row.obj("audio_info").ifEmpty { row }) }
            val total = data.number("total").toInt()
            if (rows.size < 30 || total in 1..(page * 30)) break
        }
        tracks
    }

    override suspend fun resolveStream(track: OnlineTrack, quality: String) = sourceCall {
        val hash = songHash(track)
        val preferred = if (quality.equals("standard", true)) "128" else "320"
        val gateway = gatewayUrl()
        if (gateway != null) {
            val credential = cookie()
            val tiers = when (quality.lowercase()) {
                "hires" -> listOf("hires", "flac", "320", "128")
                "lossless" -> listOf("flac", "320", "128")
                "standard" -> listOf("128", "320")
                else -> listOf("320", "128")
            }
            for (tier in tiers) {
                val remote = sourceCall {
                    val data = gatewayGet(gateway, "/song/url".withQuery("hash" to hash.lowercase(), "quality" to tier), credential)
                    gatewayStream(data, requestedKbps = tier.toIntOrNull() ?: 0)
                }
                remote.data?.let { return@sourceCall it }
            }
        }
        val data = playInfo(hash)
        if (data.number("pay_type") > 0 || data.flag("is_vip")) {
            sourceFailure(SourceErrorCode.UNPLAYABLE, "这首酷狗音乐歌曲需要平台播放权限")
        }
        val keys = if (preferred == "128") listOf("backup_url", "url") else listOf("url", "backup_url")
        val picked = keys.firstNotNullOfOrNull { key -> data.text(key).webUrl()?.let { key to it } }
            ?: sourceFailure(SourceErrorCode.UNPLAYABLE, "酷狗音乐没有提供免费的播放地址")
        val kbps = if (picked.first == "backup_url") 128 else {
            val rate = data.number("bitRate").toInt()
            when {
                rate > 1000 -> rate / 1000
                rate > 0 -> rate
                else -> 320
            }
        }
        ResolvedStream(picked.second, HEADERS, "audio/mpeg", kbps,
            data.flag("tryPlay") || data.obj("freeTrialInfo").isNotEmpty(), "${kbps} kbps")
    }

    override suspend fun fetchLyrics(track: OnlineTrack) = sourceCall {
        val hash = songHash(track)
        val seconds = track.durationSec.takeIf { it.isFinite() && it > 0 } ?: sourceCall {
            val data = playInfo(hash)
            data.number("timeLength").takeIf { it > 0 } ?: (data.number("timeLengthMs") / 1000)
        }.data ?: 0.0
        val path = "/app/i/krc.php".withQuery("cmd" to 100, "hash" to hash, "timelength" to (seconds * 1000).roundToLong())
        val lrc = Lyrics.decodeHtmlEntities(http.get(MOBILE + path, HEADERS))
        if (Lyrics.parseLRC(lrc).isEmpty()) sourceFailure(SourceErrorCode.NOT_FOUND, "酷狗音乐暂无带时间轴的歌词")
        ResolvedLyrics(lrc, matchedSource = "酷狗")
    }

    private suspend fun playInfo(hash: String): JsonObject =
        http.get(MOBILE + "/app/i/getSongInfo.php".withQuery("cmd" to "playInfo", "hash" to hash,
            "album_id" to 0, "album_audio_id" to 0), HEADERS).parseObject()

    private suspend fun gatewayGet(base: String, path: String, credential: String): JsonObject {
        // 网关可使用自身的授权会话。仅通过 HTTPS 转交客户端的酷狗凭据。
        val headers = if (base.startsWith("https://", true)) cookieHeaders(credential) else emptyMap()
        val result = http.get(base + path, headers).parseObject()
        if (result.text("status") == "0" || result.number("error_code") != 0.0) {
            sourceFailure(SourceErrorCode.UNPLAYABLE, "酷狗音乐网关拒绝了此请求")
        }
        return when (val data = result["data"]) {
            is JsonObject -> data
            is JsonArray -> JsonObject(mapOf("list" to data))
            else -> result
        }
    }

    private suspend fun requireGateway(): String = gatewayUrl()
        ?: sourceFailure(SourceErrorCode.UNSUPPORTED, "酷狗音乐账号和歌单需要兼容的自定义网关")

    private fun track(row: JsonObject): OnlineTrack? {
        val hash = row.text("hash", "FileHash", "audio_hash").uppercase().takeIf(HASH::matches) ?: return null
        val filename = row.text("filename", "fileName", "FileName")
        val title = row.text("songname", "songName", "SongName", "name").ifBlank { filename.substringAfter(" - ") }
        val artist = row.text("singername", "singerName", "SingerName", "author_name")
            .ifBlank { filename.substringBefore(" - ", "") }
        val vip = row.number("privilege") > 8 || row.number("pay_type") > 0
        return OnlineTrack("kg:$hash", source.id, title, artist, row.text("album_name", "albumname", "AlbumName"),
            row.number("duration", "Duration"), row.text("img", "imgurl", "album_img").replace("{size}", "400").coverUrl(),
            albumId = row.text("album_id", "albumid", "AlbumID").ifBlank { null }, hash = hash, vip = vip)
    }

    private fun songHash(track: OnlineTrack): String =
        (track.hash ?: track.id.removePrefix("kg:")).uppercase().takeIf(HASH::matches)
            ?: sourceFailure(SourceErrorCode.NOT_FOUND, "酷狗音乐曲目标识无效")

    private companion object {
        const val MOBILE = "https://m.kugou.com"
        val HASH = Regex("[0-9A-F]{32}")
        val HEADERS = mapOf("User-Agent" to WEB_USER_AGENT, "Referer" to "https://www.kugou.com/")
        val SEARCH_HEADERS = HEADERS + ("User-Agent" to
            "Mozilla/5.0 (Linux; Android 12; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36")
    }
}

internal fun gatewayStream(response: JsonObject, requestedKbps: Int = 0): ResolvedStream {
    val data = response.obj("data").ifEmpty { response }
    if (response.text("ok") == "false" || response.text("status") == "0" || response.number("error_code") != 0.0) {
        sourceFailure(SourceErrorCode.UNPLAYABLE, "自定义网关未授权播放此曲")
    }
    val raw = data["url"]
    val entries = if (raw is JsonArray) raw else listOfNotNull(raw)
    val url = entries.firstNotNullOfOrNull { item ->
        (if (item is JsonPrimitive) item.contentOrNull else item.obj().text("url"))?.webUrl()
    } ?: sourceFailure(SourceErrorCode.UNPLAYABLE, "自定义网关没有提供播放地址")
    val kbps = data.number("bitrateKbps", "bitrate", "br").toInt().let {
        if (it > 1000) it / 1000 else if (it > 0) it else requestedKbps
    }
    return ResolvedStream(url, mimeType = data.text("mimeType").ifEmpty {
        if (url.substringBefore('?').endsWith(".flac", true)) "audio/flac" else "audio/mpeg"
    }, bitrateKbps = kbps, isTrial = data.flag("isTrial") || data.flag("freeTrial") ||
        data.obj("freeTrialInfo").isNotEmpty(), qualityLabel = data.text("qualityLabel"))
}

