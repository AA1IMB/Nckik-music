package com.nckik.music.sources

import android.os.SystemClock
import android.util.Base64
import com.nckik.music.core.Lyrics
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import java.math.BigInteger
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

class NeteaseSourceProvider(
    private val http: SourceHttpClient,
    private val cookie: suspend () -> String,
) : SourceProvider {
    override val source = MusicSourceId.NETEASE

    override suspend fun startQrLogin() = sourceCall {
        val response = qrRequest("unikey")
        val key = response.text.parseObject().text("unikey").ifBlank {
            sourceFailure(SourceErrorCode.NETWORK, "无法获取网易云音乐二维码")
        }
        QrLoginSession(source, key, SystemClock.elapsedRealtime() + 180_000,
            qrUrl = "$BASE/login".withQuery("codekey" to key))
    }

    override suspend fun pollQrLogin(session: QrLoginSession): QrPollResult {
        if (session.source != source || SystemClock.elapsedRealtime() >= session.expiresAt) return QrPollResult.Expired
        val response = sourceCall { qrRequest("client/login", session.key) }.data
            ?: return QrPollResult.Failed("暂时无法查询扫码状态，正在重试", retryable = true)
        val result = sourceCall<QrPollResult> {
            val body = response.text.parseObject()
            when (body.text("code")) {
                "800" -> QrPollResult.Expired
                "801" -> QrPollResult.Waiting
                "802" -> QrPollResult.Scanned
                "803" -> {
                    val fields = body.text("cookie").cookieFields() + response.header("Set-Cookie")
                        .map { it.substringBefore(';') }.joinToString("; ").cookieFields()
                    val credential = fields.filterKeys { it in setOf("MUSIC_U", "__csrf") }
                        .entries.joinToString("; ") { (name, value) -> "$name=$value" }
                    if (fields["MUSIC_U"].isNullOrBlank()) {
                        sourceFailure(SourceErrorCode.UNAUTHENTICATED, "扫码成功，但未取得网易云音乐登录凭据")
                    }
                    var profile = verifyCookie(credential)
                    if (!profile.ok) {
                        delay(650)
                        profile = verifyCookie(credential)
                    }
                    QrPollResult.Authorized(profile.requireData(), credential)
                }
                else -> QrPollResult.Failed("网易云音乐返回了未知扫码状态，请刷新二维码")
            }
        }
        return result.data ?: QrPollResult.Failed(result.message)
    }

    private suspend fun qrRequest(endpoint: String, key: String? = null): SourceHttpResponse {
        val payload = buildJsonObject {
            put("type", 1)
            put("csrf_token", "")
            if (key != null) put("key", key)
        }
        return weapiPost("/weapi/login/qrcode/$endpoint", payload, "os=pc; appver=2.10.13")
    }

    private suspend fun weapiPost(path: String, payload: JsonObject, credential: String): SourceHttpResponse {
        val secret = ByteArray(8).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) }
        val encryptedKey = BigInteger(1, secret.reversed().toByteArray())
            .modPow(BigInteger.valueOf(65537), WEAPI_MODULUS).toString(16).padStart(256, '0')
        val params = encryptWeapiPayload(encryptWeapiPayload(payload.toString(), "0CoJUm6Qyw8W8jud"), secret)
        return http.formResponse(BASE + path, mapOf("params" to params, "encSecKey" to encryptedKey),
            mapOf("User-Agent" to WEB_USER_AGENT, "Referer" to "$BASE/", "Origin" to BASE) + cookieHeaders(credential))
    }

    private fun encryptWeapiPayload(text: String, key: String): String {
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key.toByteArray(), "AES"), IvParameterSpec("0102030405060708".toByteArray()))
        return Base64.encodeToString(cipher.doFinal(text.toByteArray()), Base64.NO_WRAP)
    }

    override suspend fun verifyCookie(cookieHeader: String) = sourceCall {
        if (cookieHeader.cookieFields()["MUSIC_U"].isNullOrBlank()) {
            sourceFailure(SourceErrorCode.UNAUTHENTICATED, "请先登录网易云音乐")
        }
        val profile = get("/api/nuser/account/get", cookieHeader).obj("profile")
        val uid = profile.text("userId").takeIf { (it.toLongOrNull() ?: 0) > 0 }
            ?: sourceFailure(SourceErrorCode.EXPIRED, "网易云音乐登录已失效")
        AccountProfile(source.id, true, uid, profile.text("nickname"), profile.text("avatarUrl").coverUrl().orEmpty())
    }

    override suspend fun search(query: String, limit: Int, purpose: String, offset: Int, page: Int) = sourceCall {
        if (query.isBlank() || limit <= 0) return@sourceCall emptyList()
        val credential = if (purpose == "lyrics") "" else cookie()
        val path = "/api/search/get".withQuery("s" to query.trim(), "type" to 1, "limit" to limit.coerceAtMost(100), "offset" to offset.coerceAtLeast(0))
        val brief = get(path, credential).obj("result").rows("songs").mapNotNull(::track)
        if (purpose == "lyrics" || brief.isEmpty()) return@sourceCall brief
        val full = sourceCall { details(brief.map { it.id.substringAfter(':') }, credential) }.data.orEmpty().associateBy { it.id }
        brief.map { item ->
            full[item.id]?.let { detail ->
                detail.copy(performers = detail.performers.ifEmpty { item.performers }, artist = detail.artist.ifBlank { item.artist }, fee = item.fee ?: detail.fee, vip = item.vip || detail.vip)
            } ?: item
        }
    }

    internal suspend fun searchAlbums(query: String, limit: Int, offset: Int) = directory(query, 10, limit, offset)
    internal suspend fun searchArtists(query: String, limit: Int, offset: Int) = directory(query, 100, limit, offset)

    internal fun directoryPath(query: String, type: Int, limit: Int, offset: Int): String {
        require(type == 10 || type == 100)
        require(query.isNotBlank() && limit in 1..100 && offset >= 0)
        return "/api/search/get".withQuery("s" to query.trim(), "type" to type, "limit" to limit, "offset" to offset)
    }

    private suspend fun directory(query: String, type: Int, limit: Int, offset: Int) = sourceCall {
        parseDirectory(get(directoryPath(query, type, limit, offset), cookie()), type, limit, offset)
    }

    internal fun parseDirectory(response: JsonObject, type: Int, limit: Int, offset: Int): CatalogPage {
        val result = response.obj("result")
        val album = type == 10
        val rows = result.rows(if (album) "albums" else "artists")
        val hits = rows.mapNotNull { row ->
            val id = row.text("id").takeIf { value -> value.all { it in '0'..'9' } }
                ?.toLongOrNull()?.takeIf { it > 0 } ?: return@mapNotNull null
            val name = row.text("name").trim().ifEmpty { return@mapNotNull null }
            val alias = (row["alias"] as? kotlinx.serialization.json.JsonArray)?.mapNotNull {
                (it as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { value -> value.isString }?.content
            }?.joinToString(" / ").orEmpty()
            val published = if (album) row.text("publishTime").toLongOrNull() ?: 0L else 0L
            val year = if (published > 0) java.time.Instant.ofEpochMilli(published)
                .atZone(java.time.ZoneOffset.ofHours(8)).year.toString() else ""
            val artist = if (album) row.rows("artists").map { it.text("name") }.filter { it.isNotBlank() }
                .joinToString(" / ").ifBlank { row.obj("artist").text("name") } else ""
            CatalogHit(id.toString(), name, artist, published, year, alias, if (album) row.text("subType") else "",
                row.text("picUrl", "img1v1Url").coverUrl()?.substringBefore('?')?.substringBefore('#'),
                row.text(if (album) "size" else "musicSize").toIntOrNull()?.takeIf { it >= 0 },
                if (album) null else row.text("albumSize").toIntOrNull()?.takeIf { it >= 0 })
        }
        val total = result.text(if (album) "albumCount" else "artistCount").toIntOrNull()
        val more = when {
            "hasMore" in result -> result.flag("hasMore")
            "hasMore" in response -> response.flag("hasMore")
            total != null -> offset + rows.size < total
            else -> rows.size >= limit
        }
        return CatalogPage(hits, rows.isNotEmpty() && more, rows.size)
    }

    override suspend fun userPlaylists() = sourceCall {
        val credential = cookie()
        val account = verifyCookie(credential).requireData()
        val playlists = mutableListOf<OnlinePlaylist>()
        for (offset in 0 until 2000 step 500) {
            val path = "/api/user/playlist".withQuery("uid" to account.uid, "limit" to 500, "offset" to offset)
            val result = get(path, credential)
            val rows = result.rows("playlist")
            playlists += rows.mapNotNull { row ->
                val id = row.text("id").takeIf(String::isNotBlank) ?: return@mapNotNull null
                val creator = row.obj("creator")
                val owner = row.text("userId").ifEmpty { creator.text("userId") }
                if (owner.isNotEmpty() && owner != account.uid) return@mapNotNull null
                OnlinePlaylist(id, source.id, row.text("name").ifBlank { "歌单" }, row.text("coverImgUrl").coverUrl(),
                    row.number("trackCount").toInt(), creator.text("nickname"))
            }
            if (!result.flag("more") || rows.size < 500) break
        }
        playlists.distinctBy { it.id }
    }

    override suspend fun addTrackToPlaylist(playlist: OnlinePlaylist, track: OnlineTrack) = sourceCall {
        val credential = cookie()
        val fields = credential.cookieFields()
        if (fields["MUSIC_U"].isNullOrBlank()) {
            sourceFailure(SourceErrorCode.UNAUTHENTICATED, "请先登录网易云音乐")
        }
        val csrf = fields["__csrf"].orEmpty()
        val songId = trackId(track)
        val payload = buildJsonObject {
            put("op", "add")
            put("pid", numericId(playlist.id.removePrefix("ne:")))
            put("trackIds", "[$songId]")
            put("imme", "true")
            put("csrf_token", csrf)
        }
        val path = "/weapi/playlist/manipulate/tracks".withQuery("csrf_token" to csrf)
        when (weapiPost(path, payload, credential).text.parseObject().text("code").toIntOrNull()) {
            200 -> "已添加到「${playlist.name}」"
            502 -> "该歌曲已在「${playlist.name}」中"
            301, 401, -462 -> sourceFailure(SourceErrorCode.EXPIRED, "网易云音乐登录已失效，请重新登录")
            400, 403 -> sourceFailure(SourceErrorCode.UNPLAYABLE, "无法将这首歌曲添加到网易云音乐歌单")
            else -> sourceFailure(SourceErrorCode.NETWORK, "网易云音乐歌单写入失败，请稍后重试")
        }
    }

    override suspend fun playlistTracks(playlistId: String) = sourceCall {
        val credential = cookie()
        val id = numericId(playlistId.removePrefix("ne:"))
        val playlist = get("/api/v6/playlist/detail".withQuery("id" to id, "n" to 1000), credential).obj("playlist")
        if (playlist.isEmpty()) sourceFailure(SourceErrorCode.NOT_FOUND, "找不到网易云音乐歌单")
        val tracks = playlist.rows("tracks").mapNotNull(::track)
        val ids = playlist.rows("trackIds").mapNotNull { it.text("id").takeIf(String::isNotBlank) }
        if (ids.size > tracks.size) details(ids, credential) else tracks
    }

    override suspend fun fetchRecommendations() = sourceCall {
        val credential = cookie()
        val loggedIn = !credential.cookieFields()["MUSIC_U"].isNullOrBlank()
        val personalized = sourceCall {
            get("/api/personalized/playlist?limit=6", credential).rows("result")
        }.data.orEmpty()
        val public = if (personalized.size < 2) sourceCall {
            get("/api/playlist/list?order=hot&limit=6", "").rows("playlists")
        }.data.orEmpty().ifEmpty {
            sourceCall { get("/api/toplist", "").rows("list") }.data.orEmpty()
        } else emptyList()
        val playlists = (personalized + public).mapNotNull { row ->
            val id = row.text("id").takeIf { (it.toLongOrNull() ?: 0) > 0 } ?: return@mapNotNull null
            val count = row.number("trackCount").toInt()
            RecommendationCard("ne:playlist:$id", source.id, RecommendationKind.Playlist,
                row.text("name").ifBlank { "推荐歌单" }, if (count > 0) "${count} 首曲目" else "推荐歌单",
                row.text("picUrl", "coverImgUrl").coverUrl(), id)
        }.distinctBy { it.id }.take(4)
        listOf(
            RecommendationCard("ne:daily", source.id, RecommendationKind.Daily, "每日推荐",
                if (loggedIn) "每天更新的专属歌曲" else "登录后查看专属推荐"),
            RecommendationCard("ne:fm", source.id, RecommendationKind.PrivateFm, "私人 FM",
                if (loggedIn) "点击查看并播放私人电台" else "登录后收听私人电台"),
        ) + playlists
    }

    override suspend fun recommendationTracks(card: RecommendationCard): SourceResult<List<OnlineTrack>> {
        if (card.kind !in setOf(RecommendationKind.Daily, RecommendationKind.PrivateFm)) {
            return super<SourceProvider>.recommendationTracks(card)
        }
        return sourceCall {
            val credential = cookie()
            if (credential.cookieFields()["MUSIC_U"].isNullOrBlank()) {
                sourceFailure(SourceErrorCode.UNAUTHENTICATED, "请先登录网易云音乐")
            }
            if (card.kind == RecommendationKind.Daily) {
                recommendationSongs("/api/v3/discovery/recommend/songs", "/api/discovery/recommend/songs", credential) {
                    val data = it.obj("data")
                    data.rows("dailySongs").ifEmpty { it.rows("dailySongs") }
                        .ifEmpty { it.rows("recommend") }.ifEmpty { data.rows("recommend") }
                }
            } else {
                val first = recommendationSongs("/api/v1/radio/get", "/api/radio/get", credential) { it.rows("data") }
                val tracks = first.toMutableList()
                for (attempt in 0 until 3) {
                    if (tracks.distinctBy { it.id }.size >= 4) break
                    val more = sourceCall {
                        recommendationSongs("/api/v1/radio/get", "/api/radio/get", credential) { it.rows("data") }
                    }
                    if (!more.ok || more.data.isNullOrEmpty()) break
                    tracks += more.data
                }
                tracks.distinctBy { it.id }
            }
        }
    }

    private suspend fun recommendationSongs(
        path: String, fallback: String, credential: String, rows: (JsonObject) -> List<JsonObject>,
    ): List<OnlineTrack> {
        val result = sourceCall { rows(get(path, credential)).mapNotNull(::track) }
        if (result.code in setOf(SourceErrorCode.NETWORK, SourceErrorCode.NOT_FOUND) || result.data?.isEmpty() == true) {
            return rows(get(fallback, credential)).mapNotNull(::track)
        }
        return result.requireData()
    }

    override suspend fun resolveStream(track: OnlineTrack, quality: String) = sourceCall {
        val credential = cookie()
        if (credential.cookieFields()["MUSIC_U"].isNullOrBlank()) {
            sourceFailure(SourceErrorCode.UNAUTHENTICATED, "请先登录网易云音乐")
        }
        val id = trackId(track)
        val level = when (quality.lowercase()) {
            "standard", "higher", "lossless", "hires" -> quality.lowercase()
            else -> "exhigh"
        }
        val bitrate = when (level) {
            "standard" -> 128000
            "higher" -> 192000
            "lossless", "hires" -> 999000
            else -> 320000
        }
        val v1Levels = if (level == "hires") listOf("hires", "lossless") else listOf(level)
        var v1: SourceResult<JsonObject?> = SourceResult(false, code = SourceErrorCode.NOT_FOUND)
        for (candidate in v1Levels) {
            v1 = sourceCall {
                get("/api/song/enhance/player/url/v1".withQuery("ids" to "[$id]", "level" to candidate,
                    "encodeType" to if (candidate in setOf("lossless", "hires")) "flac" else "mp3"), credential)
                    .rows("data").firstOrNull()
            }
            if (v1.ok && !v1.data?.text("url").isNullOrBlank()) break
            if (!v1.ok && v1.code !in setOf(SourceErrorCode.NETWORK, SourceErrorCode.NOT_FOUND)) break
        }
        val data = if (v1.code in setOf(SourceErrorCode.NETWORK, SourceErrorCode.NOT_FOUND) ||
            (v1.ok && v1.data?.text("url").isNullOrBlank() && v1.data?.number("code") in setOf(null, 0.0))) {
            get("/api/song/enhance/player/url".withQuery("ids" to "[$id]", "br" to bitrate), credential).rows("data").firstOrNull()
        } else if (v1.ok) v1.data else v1.requireData()
        if (data?.number("code")?.toInt() in setOf(301, 401)) sourceFailure(SourceErrorCode.EXPIRED, "网易云音乐登录已失效")
        val url = data?.text("url")?.webUrl() ?: sourceFailure(SourceErrorCode.UNPLAYABLE, "当前账号无法播放这首歌曲")
        val codec = data.text("type", "encodeType").lowercase()
        val mime = when (codec) {
            "flac" -> "audio/flac"
            "aac", "m4a" -> "audio/mp4"
            else -> "audio/mpeg"
        }
        val kbps = (data.number("br") / 1000).toInt()
        val actualLevel = data.text("level").lowercase()
        val trial = data.obj("freeTrialInfo").isNotEmpty() || data.flag("freeTrial")
        val label = when {
            actualLevel in setOf("hires", "jyeffect", "sky", "jymaster") -> "Hi-Res"
            codec == "flac" -> "无损"
            kbps > 0 -> "${kbps} kbps"
            else -> ""
        }
        ResolvedStream(url, mimeType = mime, bitrateKbps = kbps, isTrial = trial, qualityLabel = label)
    }

    override suspend fun fetchLyrics(track: OnlineTrack) = sourceCall {
        val id = trackId(track)
        val path = "/api/song/lyric/v1".withQuery("id" to id, "lv" to -1, "kv" to -1, "tv" to -1, "yv" to -1)
        val primary = sourceCall { get(path, "") }
        val result = if (primary.code in setOf(SourceErrorCode.NETWORK, SourceErrorCode.NOT_FOUND)) {
            get(path.replace("/lyric/v1?", "/lyric?"), "")
        } else primary.requireData()
        val lrc = result.obj("lrc").text("lyric").takeIf { Lyrics.parseLRC(it).isNotEmpty() }.orEmpty()
        val tr = result.obj("tlyric").text("lyric").takeIf { Lyrics.parseLRC(it).isNotEmpty() }.orEmpty()
        val yrc = result.obj("yrc").text("lyric").takeIf { Lyrics.parseYRC(it).isNotEmpty() }.orEmpty()
        if (lrc.isBlank() && yrc.isBlank()) sourceFailure(SourceErrorCode.NOT_FOUND, "这首歌暂无带时间轴的歌词")
        ResolvedLyrics(lrc, tr, yrc, "网易云", result.obj("romalrc").text("lyric"))
    }

    private suspend fun get(path: String, credential: String): JsonObject {
        val header = listOf("os=pc; appver=2.10.13", credential).filter(String::isNotBlank).joinToString("; ")
        val result = http.get(BASE + path, mapOf("User-Agent" to WEB_USER_AGENT, "Referer" to "$BASE/", "Cookie" to header)).parseObject()
        when (result.number("code").toInt()) {
            0, 200 -> return result
            301, 401, -462 -> sourceFailure(if (credential.isBlank()) SourceErrorCode.UNAUTHENTICATED else SourceErrorCode.EXPIRED, "网易云音乐需要登录")
            404 -> sourceFailure(SourceErrorCode.NOT_FOUND, "网易云音乐找不到此内容")
            403, -110 -> sourceFailure(SourceErrorCode.UNPLAYABLE, "网易云音乐未授权播放此内容")
            429, -509 -> sourceFailure(SourceErrorCode.RATE_LIMITED, "网易云音乐请求过于频繁")
            else -> sourceFailure(SourceErrorCode.NETWORK, "网易云音乐接口暂不可用")
        }
    }

    private suspend fun details(ids: List<String>, credential: String): List<OnlineTrack> = ids.distinct().chunked(200).flatMap { batch ->
        val rows = get("/api/song/detail".withQuery("ids" to batch.joinToString(",", "[", "]")), credential)
            .rows("songs").mapNotNull(::track).associateBy { it.id }
        batch.mapNotNull { rows["ne:$it"] }
    }

    internal suspend fun performers(songId: String) = sourceCall {
        val id = numericId(songId.removePrefix("ne:"))
        val row = get("/api/song/detail".withQuery("ids" to "[$id]"), cookie())
            .rows("songs").firstOrNull { it.text("id") == id.toString() }
        row?.rows("artists").orEmpty().ifEmpty { row?.rows("ar").orEmpty() }.mapNotNull {
            val name = it.text("name").trim()
            val artistId = it.text("id").toLongOrNull() ?: return@mapNotNull null
            if (artistId <= 0 || name.isEmpty()) null else ArtistIdentity(name, artistId)
        }
    }

    internal suspend fun albumDetails(song: OnlineTrack) = sourceCall {
        val credential = cookie()
        val id = song.albumId?.toLongOrNull()?.takeIf { it > 0 }
            ?: details(listOf(trackId(song)), credential).firstOrNull()?.albumId?.toLongOrNull()?.takeIf { it > 0 }
            ?: sourceFailure(SourceErrorCode.NOT_FOUND, "未找到专辑编号")
        parseAlbum(id, get("/api/v1/album/$id", credential))
    }

    internal fun parseAlbum(id: Long, response: JsonObject): AlbumDetails {
        val album = response.obj("album")
        if (album.text("id").toLongOrNull() != id) sourceFailure(SourceErrorCode.NOT_FOUND, "专辑信息不匹配")
        val songs = response.rows("songs")
        val rows = songs.mapNotNull { row ->
            val item = track(row) ?: return@mapNotNull null
            if (item.albumId != null && item.albumId != id.toString()) return@mapNotNull null
            val disc = Regex("""[0-9]+""").find(row.text("cd", "disc"))?.value?.toIntOrNull() ?: 0
            AlbumEntry(item.copy(albumId = id.toString(), album = item.album.ifBlank { album.text("name") },
                coverUrl = item.coverUrl ?: album.text("picUrl").coverUrl(),
                playable = row.number("st", "status") >= 0 && row.obj("privilege").number("st") >= 0),
                disc, row.text("no").toIntOrNull()?.takeIf { it > 0 } ?: 0)
        }
        if (rows.isEmpty()) sourceFailure(SourceErrorCode.NOT_FOUND, "未取得专辑曲目")
        val total = album.text("size").toIntOrNull()?.takeIf { it >= songs.size && it > 0 }
        return AlbumDetails(rows, total,
            album.obj("artist").text("name"), album.number("publishTime").toLong())
    }

    internal suspend fun artistDetails(id: Long) = sourceCall {
        require(id > 0)
        val response = get("/api/artist/$id", cookie())
        val artist = response.obj("artist")
        if (artist.text("id").toLongOrNull() != id) sourceFailure(SourceErrorCode.NOT_FOUND, "歌手信息不匹配")
        ArtistDetails(artist.text("picUrl", "img1v1Url").coverUrl(), response.rows("hotSongs").mapNotNull(::track))
    }

    private fun track(row: JsonObject): OnlineTrack? {
        val id = row.text("id").takeIf { (it.toLongOrNull() ?: 0) > 0 } ?: return null
        val album = row.obj("al").ifEmpty { row.obj("album") }
        val artists = row.rows("ar").ifEmpty { row.rows("artists") }
        val fee = row.text("fee").toIntOrNull()
        return OnlineTrack("ne:$id", source.id, row.text("name"), artists.map { it.text("name") }
            .filter(String::isNotBlank).joinToString("/"), album.text("name"),
            row.number("dt", "duration") / 1000, album.text("picUrl").coverUrl(),
            performers = artists.mapNotNull { artist ->
                artist.text("name").trim().takeIf { it.isNotEmpty() }?.let {
                    ArtistIdentity(it, artist.text("id").toLongOrNull()?.takeIf { number -> number > 0 })
                }
            }, albumId = album.text("id").ifBlank { null }, fee = fee, vip = fee == 1 || fee == 4)
    }

    private fun trackId(track: OnlineTrack): String = numericId(track.id.removePrefix("ne:"))
    private fun numericId(id: String): String = id.takeIf { (it.toLongOrNull() ?: 0) > 0 }
        ?: sourceFailure(SourceErrorCode.NOT_FOUND, "网易云音乐标识无效")

    private companion object {
        const val BASE = "https://music.163.com"
        val WEAPI_MODULUS = BigInteger(
            "e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152" +
                "b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6" +
                "c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7",
            16,
        )
    }
}

