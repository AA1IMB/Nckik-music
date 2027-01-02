package com.nckik.music.sources

import android.os.SystemClock
import com.nckik.music.core.Lyrics
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import java.security.MessageDigest
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

class BilibiliSourceProvider(
    private val http: SourceHttpClient,
    private val cookie: suspend () -> String,
) : SourceProvider {
    override val source = MusicSourceId.BILIBILI
    private val signingLock = Mutex()
    private var signingKey = ""
    private var signingExpires = 0L

    override suspend fun startQrLogin() = sourceCall {
        val data = checked(http.get("$QR_API/generate", HEADERS).parseObject(), "")
        val url = data.text("url").webUrl()?.takeIf { it.startsWith("https://") }
        val key = data.text("qrcode_key")
        if (url == null || key.isBlank()) sourceFailure(SourceErrorCode.NETWORK, "无法获取哔哩哔哩二维码")
        QrLoginSession(source, key, SystemClock.elapsedRealtime() + 180_000, qrUrl = url)
    }

    override suspend fun pollQrLogin(session: QrLoginSession): QrPollResult {
        if (session.source != source || SystemClock.elapsedRealtime() >= session.expiresAt) return QrPollResult.Expired
        val result = sourceCall {
            val response = http.getResponse("$QR_API/poll".withQuery("qrcode_key" to session.key), HEADERS)
            val data = checked(response.text.parseObject(), "")
            when (data.text("code")) {
                "86101" -> QrPollResult.Waiting
                "86090" -> QrPollResult.Scanned
                "86038" -> QrPollResult.Expired
                "0" -> {
                    val fields = response.header("Set-Cookie").joinToString("; ") { it.substringBefore(';') }
                        .cookieFields().filterKeys { it in QR_COOKIE_NAMES }
                    val credential = fields.entries.joinToString("; ") { (name, value) -> "$name=$value" }
                    val verified = verifyCookie(credential)
                    val profile = verified.data
                    if (verified.ok && profile != null) QrPollResult.Authorized(profile, credential)
                    else QrPollResult.Failed("扫码会话校验失败，请刷新二维码或改用网页登录")
                }
                else -> QrPollResult.Failed("哔哩哔哩返回了未知扫码状态，请刷新二维码")
            }
        }
        return result.data ?: QrPollResult.Failed(result.message, retryable = result.code == SourceErrorCode.NETWORK)
    }

    override suspend fun verifyCookie(cookieHeader: String) = sourceCall {
        requireLogin(cookieHeader)
        val data = checked(get(NAV, cookieHeader), cookieHeader)
        val uid = data.text("mid").takeIf { (it.toLongOrNull() ?: 0) > 0 }
        if (!data.flag("isLogin") || uid == null) sourceFailure(SourceErrorCode.EXPIRED, "哔哩哔哩登录已失效")
        AccountProfile(source.id, true, uid, data.text("uname"), data.text("face").coverUrl().orEmpty(),
            if (data.obj("vip").number("status") == 1.0 || data.number("vipStatus") == 1.0) "大会员" else "")
    }

    override suspend fun search(query: String, limit: Int, purpose: String, offset: Int, page: Int) = sourceCall {
        if (query.isBlank() || limit <= 0) return@sourceCall emptyList()
        val credential = cookie()
        val params = mapOf("search_type" to "video", "keyword" to query.trim(), "order" to "click", "page" to page.coerceAtLeast(1).toString())
        signedOrPlain("/x/web-interface/wbi/search/type", "/x/web-interface/search/type", params, credential)
            .rows("result").mapNotNull(::video)
            .sortedByDescending { it.artist.trim() == "VV音乐局" }
            .take(limit).filter { purpose != "fallback" || it.durationSec > 15 && it.durationSec < 900 }
    }

    suspend fun resolveMultiPages(bvid: String): SourceResult<List<OnlineTrack>> = sourceCall {
        if (!BVID.matches(bvid)) sourceFailure(SourceErrorCode.NOT_FOUND, "视频号无效")
        val credential = cookie()
        val data = checked(get("/x/web-interface/view".withQuery("bvid" to bvid), credential), credential)
        val base = video(data) ?: sourceFailure(SourceErrorCode.NOT_FOUND, "找不到视频")
        val pages = data.rows("pages")
        pages.mapNotNull { page ->
            val cid = page.text("cid").toLongOrNull()?.takeIf { it > 0 } ?: return@mapNotNull null
            val part = plainTitle(page.text("part"))
            base.copy(id = "bil:$bvid:$cid", cid = cid, pageCount = pages.size,
                durationSec = page.number("duration").takeIf { it > 0 } ?: base.durationSec,
                title = if (pages.size > 1) part.ifBlank { base.title } else base.title)
        }.ifEmpty { listOfNotNull(base.takeIf { (it.cid ?: 0) > 0 }) }
    }

    override suspend fun userPlaylists() = sourceCall {
        val credential = cookie()
        val account = verifyCookie(credential).requireData()
        val path = "/x/v3/fav/folder/created/list-all".withQuery("up_mid" to account.uid)
        val data = checked(get(path, credential), credential)
        if (data.isEmpty()) sourceFailure(SourceErrorCode.EXPIRED, "哔哩哔哩登录已失效")
        data.rows("list").mapNotNull { row ->
            val id = row.text("id").takeIf(String::isNotBlank) ?: return@mapNotNull null
            OnlinePlaylist(id, source.id, row.text("title").ifBlank { "未命名收藏夹" }, row.text("cover").coverUrl(),
                row.number("media_count").toInt(), account.nickname)
        }
    }

    override suspend fun addTrackToPlaylist(playlist: OnlinePlaylist, track: OnlineTrack) = sourceCall {
        val credential = cookie()
        requireLogin(credential)
        val csrf = credential.cookieFields()["bili_jct"]
            ?: sourceFailure(SourceErrorCode.EXPIRED, "哔哩哔哩登录已失效，请重新登录")
        val folderId = playlist.id.removePrefix("bil:")
        if ((folderId.toLongOrNull() ?: 0) <= 0) sourceFailure(SourceErrorCode.NOT_FOUND, "收藏夹标识无效")
        val bvid = track.bvid ?: track.id.removePrefix("bil:").substringBefore(':')
        if (!BVID.matches(bvid)) sourceFailure(SourceErrorCode.NOT_FOUND, "视频号无效")
        val video = checked(get("/x/web-interface/view".withQuery("bvid" to bvid), credential), credential)
        val aid = video.text("aid").toLongOrNull()?.takeIf { it > 0 }
            ?: sourceFailure(SourceErrorCode.NOT_FOUND, "找不到视频编号")
        val response = http.postForm(
            "$API/x/v3/fav/resource/deal",
            mapOf("rid" to aid.toString(), "type" to "2", "add_media_ids" to folderId,
                "del_media_ids" to "", "csrf" to csrf),
            HEADERS + mapOf("Origin" to "https://www.bilibili.com") + cookieHeaders(credential),
        ).parseObject()
        when (response.text("code").toIntOrNull()) {
            0 -> "已添加到收藏夹「${playlist.name}」"
            11201 -> "该视频已在收藏夹「${playlist.name}」中"
            -101, -111 -> sourceFailure(SourceErrorCode.EXPIRED, "哔哩哔哩登录已失效，请重新登录")
            else -> {
                checked(response, credential)
                sourceFailure(SourceErrorCode.NETWORK, "哔哩哔哩收藏夹写入失败，请稍后重试")
            }
        }
    }

    override suspend fun playlistTracks(playlistId: String) = sourceCall {
        val id = playlistId.removePrefix("bil:")
        if ((id.toLongOrNull() ?: 0) <= 0) sourceFailure(SourceErrorCode.NOT_FOUND, "收藏夹标识无效")
        val credential = cookie()
        requireLogin(credential)
        val tracks = mutableListOf<OnlineTrack>()
        for (page in 1..1000) {
            val path = "/x/v3/fav/resource/list".withQuery("media_id" to id, "pn" to page, "ps" to 20,
                "platform" to "web", "keyword" to "", "order" to "mtime", "type" to 0, "tid" to 0)
            val data = checked(get(path, credential), credential)
            if (data.isEmpty()) sourceFailure(SourceErrorCode.EXPIRED, "哔哩哔哩登录已失效")
            val rows = data.rows("medias")
            tracks += rows.mapNotNull { row ->
                video(row)?.copy(album = "哔哩哔哩收藏夹", playable = row.number("attr") == 0.0)
            }
            if (rows.isEmpty() || !data.flag("has_more")) break
        }
        tracks.distinctBy { it.id }
    }

    override suspend fun fetchRecommendations() = sourceCall {
        val popular = popularMusic().data.orEmpty()
        listOf(
            RecommendationCard("bil:popular", source.id, RecommendationKind.Popular, "音乐区热门",
                "哔哩哔哩音乐区排行榜", popular.firstOrNull()?.coverUrl),
            RecommendationCard("bil:highlights", source.id, RecommendationKind.Highlights, "精选音乐合集",
                "发现热门歌单与音乐现场"),
        )
    }

    override suspend fun recommendationTracks(card: RecommendationCard): SourceResult<List<OnlineTrack>> =
        when (card.kind) {
            RecommendationKind.Popular -> popularMusic()
            RecommendationKind.Highlights -> search("音乐精选 合集", 24, "play")
            else -> super<SourceProvider>.recommendationTracks(card)
        }

    private suspend fun popularMusic() = sourceCall {
        val credential = cookie()
        val ranking = sourceCall {
            checked(get("/x/web-interface/ranking/v2?rid=3", credential), credential).rows("list")
        }
        val rows = ranking.data.orEmpty().ifEmpty {
            checked(get("/x/web-interface/popular?ps=40&pn=1", credential), credential)
                .rows("list").filter { it.number("tid").toInt() in MUSIC_TIDS }
        }
        rows.mapNotNull(::video).distinctBy { it.id }.take(30)
    }

    override suspend fun resolveStream(track: OnlineTrack, quality: String) = sourceCall {
        val bvid = track.bvid ?: track.id.removePrefix("bil:").substringBefore(':')
        if (!BVID.matches(bvid)) sourceFailure(SourceErrorCode.NOT_FOUND, "视频号无效")
        val requested = track.cid ?: track.id.split(':').getOrNull(2)?.toLongOrNull()
        val cid = requested?.takeIf { it > 0 } ?: resolveMultiPages(bvid).requireData().firstOrNull()?.cid
            ?: sourceFailure(SourceErrorCode.NOT_FOUND, "这个视频没有可用分 P")
        val credential = cookie()
        val params = mapOf("bvid" to bvid, "cid" to cid.toString(), "fnval" to "4048", "fnver" to "0", "fourk" to "1")
        val data = signedOrPlain("/x/player/wbi/playurl", "/x/player/playurl", params, credential)
        val dash = data.obj("dash")
        val available = dash.rows("audio")
        val flacAudio = dash.obj("flac").obj("audio")
        val preferred = when (quality.lowercase()) {
            "standard" -> available.sortedBy { it.number("bandwidth") }
            "lossless", "hires" -> listOf(flacAudio) + available.sortedByDescending { it.number("bandwidth") }
            else -> available.sortedByDescending { it.number("bandwidth") }
        }
        val audio = preferred
            .firstNotNullOfOrNull { row -> mediaUrl(row, "baseUrl", "base_url")?.let { row to it } }
        val trial = data.flag("is_preview") || data.flag("isPreview")
        if (audio != null) {
            val (row, url) = audio
            val bitrate = (row.number("bandwidth") / 1000).toInt()
            val label = when {
                row == flacAudio -> if (dash.obj("flac").flag("display") || bitrate >= 1100) "Hi-Res" else "无损"
                bitrate > 0 -> "${bitrate} kbps"
                else -> ""
            }
            ResolvedStream(url, HEADERS, row.text("mimeType", "mime_type").ifBlank { "audio/mp4" }, bitrate, trial, label)
        } else {
            val url = data.rows("durl").singleOrNull()?.let { mediaUrl(it, "url") }
                ?: sourceFailure(SourceErrorCode.UNPLAYABLE, "这个视频没有可用音轨")
            ResolvedStream(url, HEADERS, "video/mp4", isTrial = trial)
        }
    }

    override suspend fun fetchLyrics(track: OnlineTrack): SourceResult<ResolvedLyrics> =
        SourceResult(false, code = SourceErrorCode.UNSUPPORTED, message = "哔哩哔哩歌词可通过跨源匹配获取")

    private suspend fun get(path: String, credential: String): JsonObject =
        http.get(API + path, HEADERS + cookieHeaders(credential)).parseObject()

    private fun checked(response: JsonObject, credential: String): JsonObject {
        when (response.text("code").toIntOrNull()) {
            0 -> return response.obj("data")
            -101, -400, -10403 -> sourceFailure(
                if (response.text("code") != "-101") SourceErrorCode.UNPLAYABLE
                else if (credential.isEmpty()) SourceErrorCode.UNAUTHENTICATED else SourceErrorCode.EXPIRED,
                "哔哩哔哩未授权访问此内容",
            )
            -404, 62002, 62004 -> sourceFailure(SourceErrorCode.NOT_FOUND, "视频不存在或已失效")
            -352, -412, -509 -> sourceFailure(SourceErrorCode.RATE_LIMITED, "哔哩哔哩暂时限制请求")
            -403 -> sourceFailure(SourceErrorCode.UNPLAYABLE, "哔哩哔哩拒绝了此请求")
            else -> sourceFailure(SourceErrorCode.NETWORK, "哔哩哔哩接口暂不可用")
        }
    }

    private suspend fun signedOrPlain(signed: String, plain: String, params: Map<String, String>, credential: String): JsonObject {
        val result = sourceCall {
            var response = signedRequest(signed, params, credential, false)
            if (response.text("code") == "-403") {
                response = signedRequest(signed, params, credential, true)
            }
            if (response.text("code") == "-403") sourceFailure(SourceErrorCode.UNSUPPORTED, "签名接口暂不可用")
            checked(response, credential)
        }
        if (result.code != SourceErrorCode.UNSUPPORTED) return result.requireData()
        return checked(get(plain + "?" + queryString(params), credential), credential)
    }

    private suspend fun signedRequest(path: String, params: Map<String, String>, credential: String, refresh: Boolean): JsonObject {
        val query = signature(params, key(credential, refresh))
        return try {
            get("$path?$query", credential)
        } catch (error: SourceFailure) {
            if (error.code == SourceErrorCode.NOT_FOUND) sourceFailure(SourceErrorCode.UNSUPPORTED, "签名接口暂不可用")
            throw error
        }
    }

    private suspend fun key(credential: String, refresh: Boolean): String = signingLock.withLock {
        if (!refresh && SystemClock.elapsedRealtime() < signingExpires) return@withLock signingKey
        val img = get(NAV, credential).obj("data").obj("wbi_img")
        val raw = listOf("img_url", "sub_url").joinToString("") {
            img.text(it).substringBefore('?').substringAfterLast('/').substringBeforeLast('.')
        }
        if (raw.length < 64) sourceFailure(SourceErrorCode.UNSUPPORTED, "无法获取哔哩哔哩签名参数")
        signingKey = MIXIN.joinToString("") { raw[it].toString() }
        signingExpires = SystemClock.elapsedRealtime() + 20 * 60_000
        signingKey
    }

    private fun signature(params: Map<String, String>, key: String): String {
        val clean = params.filterValues(String::isNotEmpty).mapValues { (_, value) -> value.replace(Regex("[!'()*]"), "") }
        val query = queryString((clean + ("wts" to (System.currentTimeMillis() / 1000).toString())).toSortedMap())
        val hash = MessageDigest.getInstance("MD5").digest((query + key).toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        return "$query&w_rid=$hash"
    }

    private fun video(row: JsonObject): OnlineTrack? {
        val bvid = row.text("bvid").takeIf(BVID::matches) ?: return null
        val cid = row.text("cid").toLongOrNull()?.coerceAtLeast(0) ?: 0L
        val duration = row.text("duration").split(':').fold(0.0) { total, part -> total * 60 + (part.toDoubleOrNull() ?: 0.0) }
        val author = row.text("author").ifBlank { row.obj("owner").text("name").ifBlank { row.obj("upper").text("name") } }
        return OnlineTrack("bil:$bvid:$cid", source.id, plainTitle(row.text("title")).take(120).ifBlank { bvid },
            author, "哔哩哔哩", duration, row.text("pic", "cover").coverUrl(),
            bvid = bvid, cid = cid, pageCount = row.number("videos", "page").toInt())
    }

    private fun mediaUrl(row: JsonObject, vararg keys: String): String? {
        val backups = (row["backupUrl"] ?: row["backup_url"]) as? JsonArray
        val urls = listOf(row.text(*keys)) + backups.orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
        return urls.mapNotNull(String::webUrl).minByOrNull { if (java.net.URI(it).host.contains("mcdn", true)) 1 else 0 }
    }

    private fun requireLogin(credential: String) {
        if (credential.cookieFields()["SESSDATA"].isNullOrBlank()) sourceFailure(SourceErrorCode.UNAUTHENTICATED, "请先登录哔哩哔哩")
    }

    private fun plainTitle(text: String) = Lyrics.decodeHtmlEntities(text.replace(Regex("<[^>]*>"), ""))

    private companion object {
        const val API = "https://api.bilibili.com"
        const val QR_API = "https://passport.bilibili.com/x/passport-login/web/qrcode"
        val QR_COOKIE_NAMES = setOf("SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5", "sid", "buvid3", "buvid4")
        const val NAV = "/x/web-interface/nav"
        val BVID = Regex("BV[0-9A-Za-z]{10}")
        val MUSIC_TIDS = setOf(3, 28, 29, 30, 31, 59, 130, 193, 243, 244, 265, 266, 267)
        val HEADERS = mapOf("Referer" to "https://www.bilibili.com", "User-Agent" to WEB_USER_AGENT)
        val MIXIN = intArrayOf(46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
            27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13)
    }
}

