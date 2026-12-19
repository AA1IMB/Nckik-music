package com.nckik.music.sources

import java.util.Locale
import java.util.UUID
import kotlinx.serialization.json.JsonObject

/** 阻塞式 Subsonic 请求，请在后台线程调用。 */
object NavidromeProvider {
    private const val SOURCE = "navidrome"

    private class Session(val config: NavidromeServerConfig, val password: String) {
        private val base = privateServer(config.serverUrl)

        fun url(method: String, vararg fields: Pair<String, Any>): String {
            val salt = UUID.randomUUID().toString().replace("-", "")
            return "$base/rest/$method.view".withQuery(
                "u" to config.username, "s" to salt, "t" to (password + salt).digestHex("MD5"),
                "v" to "1.16.1", "c" to "NckiksMusic", "f" to "json", *fields,
            )
        }

        fun get(method: String, vararg fields: Pair<String, Any>): JsonObject {
            val response = privateGet(url(method, *fields)).parseObject().obj("subsonic-response")
            if (response.text("status") != "ok") {
                val code = when (response.obj("error").text("code")) {
                    "40", "41", "50" -> SourceErrorCode.UNAUTHENTICATED
                    "70" -> SourceErrorCode.NOT_FOUND
                    "10", "20", "30" -> SourceErrorCode.UNSUPPORTED
                    else -> SourceErrorCode.NETWORK
                }
                sourceFailure(code, "Navidrome 请求失败，请检查账号或接口版本")
            }
            return response
        }

        private fun cover(row: JsonObject) = row.text("coverArt").takeIf { it.isNotBlank() }?.let {
            url("getCoverArt", "id" to it, "size" to 500)
        }

        fun tracks(rows: List<JsonObject>) = rows.filter { it.text("id").isNotEmpty() }.map {
            OnlineTrack(
                id = "nd:" + it.text("id"), sourceId = SOURCE, title = it.text("title", "name"),
                artist = it.text("artist"), album = it.text("album"), durationSec = it.number("duration"),
                coverUrl = cover(it), albumId = it.text("albumId").ifBlank { null },
            )
        }

        fun playlists(rows: List<JsonObject>) = rows.filter { it.text("id").isNotEmpty() }.map {
            OnlinePlaylist(
                id = it.text("id"), sourceId = SOURCE, name = it.text("name", "title"),
                coverUrl = cover(it), trackCount = it.number("songCount").toInt(), creator = it.text("owner", "artist"),
            )
        }
    }

    fun testConnection(config: NavidromeServerConfig, password: String): SourceResult<String> = privateSourceCall {
        Session(config, password).get("ping").text("serverVersion", "version")
    }

    fun search(
        config: NavidromeServerConfig, password: String, query: String, limit: Int = 30,
    ): SourceResult<List<OnlineTrack>> = privateSourceCall {
        val session = Session(config, password)
        val response = session.get("search3", "query" to query, "songCount" to limit, "artistCount" to 0, "albumCount" to 0)
        session.tracks(response.obj("searchResult3").rows("song"))
    }

    fun userPlaylists(config: NavidromeServerConfig, password: String): SourceResult<List<OnlinePlaylist>> =
        privateSourceCall {
            val session = Session(config, password)
            session.playlists(session.get("getPlaylists").obj("playlists").rows("playlist"))
        }

    fun playlistTracks(
        config: NavidromeServerConfig, password: String, playlistId: String,
    ): SourceResult<List<OnlineTrack>> = privateSourceCall {
        val session = Session(config, password)
        session.tracks(session.get("getPlaylist", "id" to playlistId).obj("playlist").rows("entry"))
    }

    fun albums(
        config: NavidromeServerConfig, password: String, type: String = "newest", size: Int = 30,
    ): SourceResult<List<OnlinePlaylist>> = privateSourceCall {
        val session = Session(config, password)
        session.playlists(session.get("getAlbumList2", "type" to type, "size" to size).obj("albumList2").rows("album"))
    }

    fun albumTracks(
        config: NavidromeServerConfig, password: String, albumId: String,
    ): SourceResult<List<OnlineTrack>> = privateSourceCall {
        val session = Session(config, password)
        session.tracks(session.get("getAlbum", "id" to albumId).obj("album").rows("song"))
    }

    fun resolveStream(
        config: NavidromeServerConfig, password: String, trackId: String, quality: String = "lossless",
    ): SourceResult<ResolvedStream> = privateSourceCall {
        val bitrate = when (quality.lowercase()) {
            "lossless", "hires" -> 0
            "high", "higher", "exhigh", "hq", "320" -> 320
            else -> 128
        }
        val format = if (bitrate == 0) "format" to "raw" else "maxBitRate" to bitrate
        val id = trackId.removePrefix("nd:")
        if (id.isBlank()) sourceFailure(SourceErrorCode.NOT_FOUND, "缺少曲目标识")
        ResolvedStream(Session(config, password).url("stream", "id" to id, format),
            bitrateKbps = bitrate, qualityLabel = quality)
    }

    fun coverUrl(config: NavidromeServerConfig, password: String, coverArtId: String, size: Int = 500): String? {
        if (coverArtId.isBlank() || normalizePrivateServerUrl(config.serverUrl) == null) return null
        return Session(config, password).url("getCoverArt", "id" to coverArtId, "size" to size)
    }

    fun fetchLyrics(
        config: NavidromeServerConfig, password: String, songId: String, artist: String, title: String,
    ): SourceResult<ResolvedLyrics> = privateSourceCall {
        val session = Session(config, password)
        val structured = try {
            session.get("getLyricsBySongId", "id" to songId.removePrefix("nd:"))
                .obj("lyricsList").rows("structuredLyrics")
        } catch (error: SourceFailure) {
            if (error.code == SourceErrorCode.UNAUTHENTICATED || error.code == SourceErrorCode.RATE_LIMITED) throw error
            emptyList()
        }
        val lyrics = structured.sortedByDescending { it.flag("synced") }.firstNotNullOfOrNull { group ->
            group.rows("line").mapNotNull { line ->
                val value = line.text("value").ifEmpty { return@mapNotNull null }
                val ms = line.text("start").toLongOrNull()
                if (group.flag("synced") && ms != null && ms >= 0) {
                    String.format(Locale.ROOT, "[%02d:%02d.%03d]%s", ms / 60000, ms / 1000 % 60, ms % 1000, value)
                } else value
            }.joinToString("\n").ifBlank { null }
        } ?: session.get("getLyrics", "artist" to artist, "title" to title).obj("lyrics").text("value")
        if (lyrics.isBlank()) sourceFailure(SourceErrorCode.NOT_FOUND, "未找到歌词")
        ResolvedLyrics(lrc = lyrics, matchedSource = SOURCE)
    }
}
