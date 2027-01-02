package com.nckik.music.sources

import android.os.SystemClock
import android.util.Base64
import com.nckik.music.core.Lyrics
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

class QqMusicSourceProvider(
    private val http: SourceHttpClient,
    private val cookie: suspend () -> String,
    private val gatewayUrl: suspend () -> String? = { null },
) : SourceProvider {
    override val source = MusicSourceId.QQ
    private val lyricsCooldownUntil = AtomicLong()

    override suspend fun startQrLogin(): SourceResult<QrLoginSession> = sourceCall {
        val data = musicu(loginIdentity(), "music.login.LoginServer", "CreateQRCode", buildJsonObject {
            put("tmeAppID", "qqmusic")
            put("ct", 11)
            put("cv", 14090008)
        }, APP_LOGIN_HEADERS)
        val id = data.text("qrcodeID")
        val image = data.text("qrcode")
        if (id.isBlank() || !image.startsWith("data:image/") || !image.substringBefore(',').endsWith(";base64")) {
            sourceFailure(SourceErrorCode.NETWORK, "无法获取 QQ 音乐二维码")
        }
        val png = Base64.decode(image.substringAfter(','), Base64.DEFAULT)
        val ttlSeconds = (data.text("expiresIn").toLongOrNull() ?: 900L).coerceIn(1L, 840L)
        val push = QqMusicQrPush(id)
        val session = AppQrSession(id, SystemClock.elapsedRealtime() + ttlSeconds * 1_000, png, push)
        var ready = false
        try {
            ready = withTimeoutOrNull(12_000) { push.awaitReady() } == true
            if (!ready) sourceFailure(SourceErrorCode.NETWORK, "无法连接 QQ 音乐扫码通道，请刷新二维码")
            session
        } finally {
            if (!ready) session.close()
        }
    }

    override suspend fun pollQrLogin(session: QrLoginSession): QrPollResult {
        val appSession = session as? AppQrSession ?: return QrPollResult.Expired
        if (SystemClock.elapsedRealtime() >= session.expiresAt) return QrPollResult.Expired
        val push = appSession.push
        val confirmation = push.confirmation
        if (confirmation == null) {
            if (push.disconnected) return appSession.reconnect()
            return when {
                push.scanned != null -> QrPollResult.Scanned
                appSession.reconnected -> QrPollResult.Failed("连接已恢复。若已确认但未登录，请刷新二维码重新扫码。", true)
                else -> QrPollResult.Waiting
            }
        }
        val result = sourceCall {
            // 已换取登录凭据后只重试账号核验，不重复使用一次性扫码授权。
            appSession.exchanged?.let { auth ->
                val profile = verifyAppSession(auth, push.scanned?.text("userNick").orEmpty(), push.scanned?.text("userLogo").orEmpty())
                return@sourceCall QrPollResult.Authorized(profile, auth.header + "; tmeLoginType=" + auth.loginType)
            }
            fun field(vararg names: String) = names.firstNotNullOfOrNull { name ->
                when (val value = confirmation[name]) {
                    is JsonObject -> value.text("value")
                    is JsonPrimitive -> value.contentOrNull
                    else -> null
                }?.takeIf(String::isNotBlank)
            }
            val token = field("qqmusic_key", "qqmusic_key_at")
                ?: sourceFailure(SourceErrorCode.UNAUTHENTICATED, "QQ 音乐未下发授权令牌，请重新扫码")
            val musicId = field("qqmusic_uin", "uin")?.toLongOrNull()?.takeIf { it > 0 }
                ?: sourceFailure(SourceErrorCode.UNAUTHENTICATED, "QQ 音乐未下发有效的账号标识")
            val exchanged = musicu(loginIdentity(loginType = 6), "music.login.LoginServer", "Login", buildJsonObject {
                put("musicid", musicId)
                put("qrCodeID", field("qrcode_id") ?: session.key)
                put("token", token)
            }, APP_LOGIN_HEADERS)
            val key = exchanged.text("musickey").takeIf(String::isNotBlank)
                ?: sourceFailure(SourceErrorCode.UNAUTHENTICATED, "QQ 音乐未下发登录凭据，请重新扫码")
            val uid = exchanged.text("str_musicid").ifBlank { musicId.toString() }
            val loginType = exchanged.text("loginType").toIntOrNull()?.takeIf { it in setOf(2, 6) } ?: 2
            val credential = "uin=$uid; qqmusic_uin=$uid; qm_keyst=$key; qqmusic_key=$key; tmeLoginType=$loginType"
            val auth = this.session(credential) ?: sourceFailure(SourceErrorCode.UNAUTHENTICATED, "QQ 音乐登录凭据无效")
            appSession.exchanged = auth
            val scanned = push.scanned
            val nick = exchanged.text("nick").ifBlank { scanned?.text("userNick").orEmpty() }
            val profile = verifyAppSession(auth, nick, scanned?.text("userLogo").orEmpty())
            QrPollResult.Authorized(profile, credential)
        }
        if (result.code == SourceErrorCode.NETWORK && appSession.networkRetries++ < 2) {
            return QrPollResult.Failed("已收到确认，正在重试登录…", true)
        }
        return result.data ?: QrPollResult.Failed(result.message)
    }

    override suspend fun verifyCookie(cookieHeader: String) = sourceCall {
        val auth = session(cookieHeader) ?: sourceFailure(SourceErrorCode.UNAUTHENTICATED, "请先登录 QQ 音乐")
        verifyAppSession(auth)
    }

    private suspend fun verifyAppSession(auth: Session, nick: String = "", avatar: String = ""): AccountProfile {
        val info = musicu(loginIdentity(auth, loginType = 2), "music.UserInfo.userInfoServer", "GetLoginUserInfo",
            buildJsonObject {}, APP_LOGIN_HEADERS + cookieHeaders(auth.header)).obj("info")
        val infoUid = info.text("uin", "uid").removePrefix("o").trimStart('0')
        if (infoUid.isNotEmpty() && infoUid != auth.uid) sourceFailure(SourceErrorCode.EXPIRED, "QQ 音乐登录账号不一致")
        val name = info.text("nick", "nickname", "name").ifBlank { nick }
        val icon = info.text("icon", "headurl", "headUrl", "headpic", "avatarUrl", "pic").ifBlank { avatar }
        return AccountProfile(source.id, true, auth.uid, Lyrics.decodeHtmlEntities(name).ifBlank { "QQ 音乐用户" },
            icon.coverUrl().orEmpty())
    }

    private class AppQrSession(id: String, expiresAt: Long, png: ByteArray, var push: QqMusicQrPush) :
        QrLoginSession(MusicSourceId.QQ, id, expiresAt, qrPng = png) {
        private var attempts = 0
        var networkRetries = 0
        var exchanged: Session? = null
        var reconnected = false
        override fun onForeground() = push.checkConnection()
        override suspend fun awaitUpdate() = push.awaitUpdate()
        suspend fun reconnect(): QrPollResult {
            if (++attempts > 2) return QrPollResult.Failed("连接中断，请刷新二维码重新扫码。")
            push.close()
            push = QqMusicQrPush(key)
            val connected = withTimeoutOrNull(10_000) { push.awaitReady() } == true
            if (!connected) {
                push.close()
                return QrPollResult.Failed("连接中断，正在重试…", true)
            }
            reconnected = true
            return QrPollResult.Failed("连接已恢复。若已确认但未登录，请刷新二维码重新扫码。", true)
        }
        override fun close() {
            exchanged = null
            push.close()
        }
    }

    override suspend fun search(query: String, limit: Int, purpose: String, offset: Int, page: Int) = sourceCall {
        if (query.isBlank() || limit <= 0) return@sourceCall emptyList()
        val lyrics = purpose == "lyrics"
        if (lyrics && SystemClock.elapsedRealtime() < lyricsCooldownUntil.get()) {
            sourceFailure(SourceErrorCode.RATE_LIMITED, "QQ 音乐歌词搜索暂时限流，请稍后重试")
        }
        val auth = if (lyrics) null else requireSession()
        val params = buildJsonObject {
            put("search_id", System.currentTimeMillis().toString() + (0..999).random())
            put("remoteplace", "search.android.keyboard")
            put("query", query.trim())
            put("search_type", 7)
            put("num_per_page", limit.coerceAtMost(30))
            put("page_num", page.coerceAtLeast(1))
            put("highlight", 0)
            put("nqc_flag", 0)
            put("page_id", 1)
            put("grp", 1)
        }
        val data = musicu(liteIdentity(auth), "music.search.SearchCgiService", "DoSearchForQQMusicLite", params,
            liteHeaders(auth), onRateLimit = {
                if (lyrics) lyricsCooldownUntil.set(SystemClock.elapsedRealtime() + 90_000)
            })
        data.obj("body").rows("item_song").mapNotNull(::track).take(limit)
    }

    override suspend fun userPlaylists() = sourceCall {
        val auth = requireSession()
        playlists(auth).rows("v_playlist").filter { it.number("dirType") == 0.0 }.mapNotNull { row ->
            val tid = row.text("tid").toLongOrNull()?.takeIf { it > 0 }
            val dirId = row.text("dirId").toLongOrNull()?.takeIf { it >= 0 }
            val id = tid?.toString() ?: dirId?.let { "dir:$it" } ?: return@mapNotNull null
            OnlinePlaylist(id, source.id, row.text("dirName", "name", "dissname", "title").ifBlank { "歌单" },
                row.text("picUrl", "bigpicUrl", "cover", "logo").coverUrl(),
                row.number("songNum", "songnum", "song_count").toInt(), dirId = dirId)
        }
    }

    override suspend fun addTrackToPlaylist(playlist: OnlinePlaylist, track: OnlineTrack) = sourceCall {
        val auth = requireSession()
        val dirId = (playlist.dirId ?: if (playlist.id.startsWith("dir:")) {
            playlist.id.removePrefix("dir:").toLongOrNull()
        } else {
            userPlaylists().requireData().firstOrNull { it.id == playlist.id }?.dirId
        })?.takeIf { it >= 0 } ?: sourceFailure(SourceErrorCode.NOT_FOUND, "找不到 QQ 音乐歌单目录")
        val comm = appIdentity(auth)
        val headers = HEADERS + cookieHeaders(auth.header)
        val info = musicu(comm, "music.pf_song_detail_svr", "get_song_detail_yqq", buildJsonObject {
            put("song_mid", songMid(track))
        }, headers).obj("track_info")
        val songId = info.text("id").toLongOrNull()?.takeIf { it > 0 }
            ?: sourceFailure(SourceErrorCode.NOT_FOUND, "找不到 QQ 音乐歌曲编号")
        val songType = info.text("type").toIntOrNull() ?: 0
        musicu(comm, "music.musicasset.PlaylistDetailWrite", "AddSonglist", buildJsonObject {
            put("dirId", dirId)
            put("tid", playlist.id.toLongOrNull()?.takeIf { it > 0 } ?: 0L)
            put("bFmtUtf8", true)
            put("dirName", playlist.name)
            putJsonArray("v_songInfo") {
                addJsonObject {
                    put("songId", songId)
                    put("songType", songType)
                }
            }
        }, headers, checkRetCode = true)
        "已添加到「${playlist.name}」"
    }

    override suspend fun playlistTracks(playlistId: String): SourceResult<List<OnlineTrack>> = sourceCall {
        val auth = session(cookie())
        val directory = playlistId.startsWith("dir:")
        if (directory && auth == null) sourceFailure(SourceErrorCode.UNAUTHENTICATED, "请先登录 QQ 音乐")
        val id = playlistId.substringAfter(':').toLongOrNull()?.takeIf { it > 0 || directory && it == 0L }
            ?: sourceFailure(SourceErrorCode.NOT_FOUND, "QQ 音乐歌单标识无效")
        val tracks = mutableListOf<OnlineTrack>()
        var received = 0
        for (page in 0 until 200) {
            val data = musicu(appIdentity(auth), "music.srfDissInfo.DissInfo", "CgiGetDiss", buildJsonObject {
                put("disstid", if (directory) 0L else id)
                put("dirid", if (directory) id else 0L)
                put("song_begin", page * 100)
                put("song_num", 100)
                put("userinfo", true)
                put("orderlist", true)
            }, HEADERS + cookieHeaders(auth?.header.orEmpty()))
            val rows = data.rows("songlist")
            received += rows.size
            tracks += rows.mapNotNull(::track)
            val total = data.number("total_song_num", "total").toInt()
            if (rows.size < 100 || total in 1..received) break
        }
        tracks
    }

    override suspend fun fetchRecommendations() = sourceCall {
        val auth = session(cookie())
        val feed = sourceCall {
            val data = musicu(appIdentity(auth), "music.recommend.RecommendFeed", "get_recommend_feed", buildJsonObject {
                put("page", 1)
                put("direction", 0)
                put("s_num", 0)
                put("client_time", System.currentTimeMillis() / 1000)
                putJsonArray("v_cache") {}
                put("ext", buildJsonObject {
                    put("has_login", if (auth != null) "1" else "0")
                    put("phone_language", "zh-CN")
                    put("client_time_zone", java.util.TimeZone.getDefault().id)
                })
            }, HEADERS + cookieHeaders(auth?.header.orEmpty()))
            data.rows("v_shelf").flatMap { it.rows("v_niche") }.flatMap { it.rows("v_card") }.filter {
                it.number("type") == 500.0 && it.number("jumptype") == 3003.0 && it.number("subtype") == 513.0
            }
        }.data.orEmpty()
        val public = if (feed.size < 2) sourceCall {
            val url = "https://c.y.qq.com/splcloud/fcgi-bin/fcg_get_diss_by_tag.fcg".withQuery(
                "format" to "json", "categoryId" to 10000000, "sortId" to 5, "sin" to 0, "ein" to 9,
                "inCharset" to "utf8", "outCharset" to "utf-8", "platform" to "yqq",
            )
            http.get(url, HEADERS).parseObject().obj("data").rows("list")
        }.data.orEmpty() else emptyList()
        val playlists = (feed + public).mapNotNull { row ->
            val id = row.text("id", "dissid").takeIf { (it.toLongOrNull() ?: 0) > 0 } ?: return@mapNotNull null
            RecommendationCard("qq:playlist:$id", source.id, RecommendationKind.Playlist,
                Lyrics.decodeHtmlEntities(row.text("title", "dissname").ifBlank { "推荐歌单" }),
                "推荐歌单", row.text("cover", "imgurl").coverUrl(), id)
        }.distinctBy { it.id }.take(5)
        listOf(RecommendationCard("qq:daily", source.id, RecommendationKind.Daily, "每日推荐",
            if (auth != null) "每天更新的专属歌曲" else "登录后查看专属推荐")) + playlists.ifEmpty {
            listOf(RecommendationCard("qq:popular", source.id, RecommendationKind.Popular, "热歌榜", "QQ 音乐热门歌曲"))
        }
    }

    override suspend fun recommendationTracks(card: RecommendationCard): SourceResult<List<OnlineTrack>> {
        if (card.kind == RecommendationKind.Popular) return sourceCall {
            val auth = session(cookie())
            val data = musicu(appIdentity(auth), "musicToplist.ToplistInfoServer", "GetDetail", buildJsonObject {
                put("topid", 26)
                put("offset", 0)
                put("num", 30)
                put("period", "")
            }, HEADERS + cookieHeaders(auth?.header.orEmpty()))
            data.rows("songInfoList").mapNotNull(::track)
        }
        if (card.kind != RecommendationKind.Daily) return super<SourceProvider>.recommendationTracks(card)
        return sourceCall {
            val auth = requireSession()
            val data = musicu(appIdentity(auth), "music.srfDissInfo.aiDissInfo", "uniform_get_Dissinfo", buildJsonObject {
                put("dirid", 202)
                put("optype", 3)
                put("tag", 1)
                put("userinfo", 0)
                put("pic_dpi", 300)
            }, HEADERS + cookieHeaders(auth.header))
            data.rows("songlist").mapNotNull(::track)
        }
    }

    override suspend fun resolveStream(track: OnlineTrack, quality: String) = sourceCall {
        val mid = songMid(track)
        val auth = session(cookie())
        val official = auth?.let { sourceCall { resolveOfficial(mid, quality, it) } }
        official?.data?.let { return@sourceCall it }
        val gateway = gatewayUrl()
        if (gateway != null) {
            val remote = sourceCall {
                val data = http.get((gateway + "/song/url").withQuery(
                    "source" to "qq", "songmid" to mid, "quality" to quality,
                )).parseObject()
                gatewayStream(data)
            }
            if (remote.ok || official == null) return@sourceCall remote.requireData()
        }
        official?.requireData() ?: sourceFailure(SourceErrorCode.UNAUTHENTICATED, "请先登录 QQ 音乐")
    }

    override suspend fun fetchLyrics(track: OnlineTrack) = sourceCall {
        val mid = songMid(track)
        val url = "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg".withQuery(
            "songmid" to mid, "format" to "json", "outCharset" to "utf-8", "nobase64" to 0,
            "g_tk" to 5381, "pcachetime" to System.currentTimeMillis(),
        )
        val data = http.get(url, HEADERS + ("Referer" to "https://y.qq.com/portal/player.html")).parseObject()
        val lrc = decodeLyric(data.text("lyric"))
        if (lrc.isBlank()) sourceFailure(SourceErrorCode.NOT_FOUND, "QQ 音乐暂无带时间轴的歌词")
        val tr = decodeLyric(data.text("trans")).ifBlank {
            sourceCall {
                val translation = musicu(liteIdentity(null), "music.musichallSong.PlayLyricInfo", "GetPlayLyricInfo",
                    buildJsonObject {
                        put("songMID", mid)
                        listOf("songName", "singerName", "albumName").forEach { put(it, "") }
                        listOf("interval", "crypt", "lrc_t", "qrc", "qrc_t", "roma", "roma_t", "trans_t", "type").forEach { put(it, 0) }
                        put("ct", 19)
                        put("cv", 2111)
                        put("trans", 1)
                    }, liteHeaders(null))
                decodeLyric(translation.text("trans"))
            }.data.orEmpty()
        }
        ResolvedLyrics(lrc, tr, matchedSource = "QQ 音乐")
    }

    private suspend fun resolveOfficial(mid: String, quality: String, auth: Session): ResolvedStream {
        val tiers = when (quality.lowercase()) {
            "hires" -> listOf(Tier("RS01", "flac", 1800), Tier("F000", "flac", 900), Tier("M800", "mp3", 320), Tier("M500", "mp3", 128))
            "lossless" -> listOf(Tier("F000", "flac", 900), Tier("M800", "mp3", 320), Tier("M500", "mp3", 128))
            "standard" -> listOf(Tier("M500", "mp3", 128))
            else -> listOf(Tier("M800", "mp3", 320), Tier("M500", "mp3", 128))
        }
        val guid = UUID.randomUUID().toString().replace("-", "")
        for (tier in tiers) {
            for (platform in listOf("20", "yqq.json")) {
                val data = musicu(appIdentity(auth), "music.vkey.GetVkey", "UrlGetVkey", buildJsonObject {
                    putJsonArray("filename") { add("${tier.prefix}$mid$mid.${tier.extension}") }
                    putJsonArray("songmid") { add(mid) }
                    putJsonArray("songtype") { add(0) }
                    put("guid", guid)
                    put("uin", auth.uid)
                    put("loginflag", 1)
                    put("platform", platform)
                }, HEADERS + cookieHeaders(auth.header))
                val info = data.rows("midurlinfo").firstOrNull() ?: continue
                val purl = info.text("purl")
                if (purl.isBlank()) continue
                val path = purl.webUrl()?.let { java.net.URI(it).let { uri ->
                    uri.rawPath.orEmpty() + uri.rawQuery?.let { query -> "?$query" }.orEmpty()
                } } ?: purl
                val url = ("https://sjy6.stream.qqmusic.qq.com/" + path.trimStart('/')).webUrl() ?: continue
                val trial = info.obj("freeTrialInfo").isNotEmpty() || info.obj("trial").isNotEmpty() ||
                    info.flag("freeTrial") || info.flag("trial") || info.flag("tryPlay") || info.number("tryPlayTime") > 0
                val mime = if (tier.extension == "flac") "audio/flac" else "audio/mpeg"
                val label = when {
                    tier.prefix == "RS01" -> "Hi-Res"
                    tier.extension == "flac" -> "无损"
                    else -> "${tier.kbps} kbps"
                }
                return ResolvedStream(url, HEADERS + cookieHeaders(auth.header), mime, tier.kbps, trial, label)
            }
        }
        sourceFailure(SourceErrorCode.UNPLAYABLE, "当前账号无法播放这首 QQ 音乐歌曲")
    }

    private suspend fun playlists(auth: Session): JsonObject = musicu(
        appIdentity(auth), "music.musicasset.PlaylistBaseRead", "GetPlaylistByUin",
        buildJsonObject { put("uin", auth.uid) }, HEADERS + cookieHeaders(auth.header),
    )

    private suspend fun musicu(
        comm: JsonObject, module: String, method: String, params: JsonObject, headers: Map<String, String>,
        checkRetCode: Boolean = false,
        onRateLimit: () -> Unit = {},
    ): JsonObject {
        val body = buildJsonObject {
            put("comm", comm)
            put("req_0", buildJsonObject {
                put("module", module)
                put("method", method)
                put("param", params)
            })
        }
        val response = http.postJson(MUSICU, body, headers).parseObject()
        val result = response.obj("req_0")
        val code = result.number("code").toInt().takeIf { it != 0 } ?: response.number("code").toInt()
        when (code) {
            0 -> {
                val data = result.obj("data").takeIf { "data" in result }
                    ?: sourceFailure(SourceErrorCode.NETWORK, "QQ 音乐响应缺少数据")
                if (checkRetCode) {
                    val codes = listOfNotNull(result["code"], response["code"])
                    if (result["data"] !is JsonObject || codes.isEmpty() || codes.any {
                            (it as? JsonPrimitive)?.contentOrNull?.toIntOrNull() != 0
                        }
                    ) {
                        sourceFailure(SourceErrorCode.NETWORK, "QQ 音乐歌单写入响应无效")
                    }
                    if (listOf(result, data).any {
                        "retCode" in it && it.text("retCode").toLongOrNull() != 0L
                    }) {
                        sourceFailure(SourceErrorCode.UNPLAYABLE, "QQ 音乐拒绝将这首歌曲添加到歌单")
                    }
                }
                return data
            }
            1000, 10006, 104400 -> sourceFailure(SourceErrorCode.EXPIRED, "QQ 音乐登录已失效")
            2001 -> {
                onRateLimit()
                sourceFailure(SourceErrorCode.RATE_LIMITED, "QQ 音乐暂时限流，请 90 秒后重试")
            }
            104003 -> sourceFailure(SourceErrorCode.UNPLAYABLE, "当前账号无法播放这首 QQ 音乐歌曲")
            else -> sourceFailure(SourceErrorCode.NETWORK, "QQ 音乐接口暂不可用")
        }
    }

    private fun loginIdentity(auth: Session? = null, loginType: Int? = null) = buildJsonObject {
        put("ct", 11)
        put("cv", 14090008)
        put("v", 14090008)
        put("chid", "10003505")
        put("tmeAppID", "qqmusic")
        if (loginType != null) put("tmeLoginType", loginType)
        if (auth != null) {
            put("qq", auth.uid)
            put("authst", auth.key)
        }
    }

    private fun appIdentity(auth: Session?) = buildJsonObject {
        put("ct", 11)
        put("cv", 14090008)
        put("v", 14090008)
        put("chid", "10003505")
        put("tmeAppID", "qqmusic")
        put("tmeLoginType", auth?.loginType ?: -1)
        put("qq", auth?.uid ?: "0")
        put("authst", auth?.key.orEmpty())
    }

    private fun liteIdentity(auth: Session?) = buildJsonObject {
        put("ct", 11)
        put("cv", "1003006")
        put("v", "1003006")
        put("tmeAppID", "qqmusiclight")
        put("nettype", "NETWORK_WIFI")
        put("udid", "0")
        put("uid", auth?.uid ?: "0")
        put("tmeLoginType", auth?.loginType ?: -1)
    }

    private fun liteHeaders(auth: Session?) =
        mapOf("User-Agent" to "okhttp/3.14.9", "Cookie" to (auth?.header ?: "tmeLoginType=-1"))

    internal fun track(row: JsonObject): OnlineTrack? {
        val song = row.obj("songInfo").ifEmpty { row }
        val mid = song.text("mid", "songmid").takeIf(MID::matches) ?: return null
        val album = song.obj("album")
        // 歌单旧格式把专辑字段平铺，推荐接口还可能包一层 songInfo。
        val albumMid = listOf(song, row).firstNotNullOfOrNull { item ->
            val info = item.obj("album")
            listOf(info.text("mid"), item.text("albummid"), item.text("albumMid"),
                info.text("pmid"), item.text("albumpmid"), item.text("albumPMid"))
                .firstOrNull(MID::matches)
        }
        val artist = song.rows("singer").map { it.text("name") }.filter(String::isNotBlank).joinToString("/")
            .ifBlank { song.text("singername") }
        return OnlineTrack("qq:$mid", source.id, Lyrics.decodeHtmlEntities(song.text("title", "name", "songname")),
            artist, album.text("name", "title").ifBlank { song.text("albumname", "albumName") }, song.number("interval", "duration"),
            albumMid?.let(::qqAlbumCover),
            performers = song.rows("singer").mapNotNull { singer ->
                singer.text("name").trim().takeIf { it.isNotEmpty() }?.let {
                    ArtistIdentity(it, mid = singer.text("mid").takeIf(MID::matches).orEmpty())
                }
            }, albumId = albumMid, vip = song.obj("pay").flag("pay_play"))
    }

    private fun songMid(track: OnlineTrack) = track.id.removePrefix("qq:").takeIf(MID::matches)
        ?: sourceFailure(SourceErrorCode.NOT_FOUND, "QQ 音乐曲目标识无效")

    private fun decodeLyric(raw: String): String {
        if (raw.isBlank()) return ""
        val decoded = if (raw.startsWith("[")) raw else try {
            Base64.decode(raw, Base64.DEFAULT).toString(Charsets.UTF_8)
        } catch (_: IllegalArgumentException) {
            return ""
        }
        val text = if (decoded.startsWith("%5B", ignoreCase = true)) {
            java.net.URLDecoder.decode(decoded, Charsets.UTF_8.name())
        } else decoded
        return Lyrics.decodeHtmlEntities(text).takeIf { Lyrics.parseLRC(it).isNotEmpty() }.orEmpty()
    }

    private suspend fun requireSession(): Session = session(cookie())
        ?: sourceFailure(SourceErrorCode.UNAUTHENTICATED, "请先登录 QQ 音乐")

    private fun session(credential: String): Session? {
        val fields = credential.cookieFields()
        val key = fields["qm_keyst"] ?: fields["qqmusic_key"] ?: return null
        val uid = (fields["uin"] ?: fields["qqmusic_uin"] ?: fields["wxuin"]).orEmpty().removePrefix("o").trimStart('0')
        if (uid.isEmpty() || !uid.all { it in '0'..'9' }) return null
        val loginType = fields["tmeLoginType"]?.toIntOrNull()?.takeIf { it in setOf(2, 6) } ?: 2
        return Session(uid, key, loginType, "uin=$uid; qqmusic_uin=$uid; qm_keyst=$key; qqmusic_key=$key")
    }

    private data class Session(val uid: String, val key: String, val loginType: Int, val header: String)
    private data class Tier(val prefix: String, val extension: String, val kbps: Int)

    private companion object {
        val APP_LOGIN_HEADERS = mapOf("User-Agent" to "QQMusic 14090008(android 14)")
        const val MUSICU = "https://u.y.qq.com/cgi-bin/musicu.fcg"
        val HEADERS = mapOf("User-Agent" to "QQMusic 14090008(android 12)", "Referer" to "https://y.qq.com/")
        val MID = Regex("[0-9A-Za-z]{8,24}")
    }
}



internal fun qqAlbumCover(mid: String): String =
    "https://y.gtimg.cn/music/photo_new/T002R300x300M000$mid.jpg"
