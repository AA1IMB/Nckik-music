package com.nckik.music.sources

import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import kotlinx.serialization.Serializable

internal data class AlbumEntry(val song: OnlineTrack, val disc: Int, val number: Int)
internal data class AlbumDetails(val entries: List<AlbumEntry>, val total: Int?, val artist: String, val published: Long)
data class ArtistIdentity(val name: String, val id: Long? = null, val mid: String = "")

internal data class CatalogHit(
    val id: String, val name: String, val artist: String, val published: Long, val year: String,
    val alias: String, val version: String, val cover: String?, val songs: Int?, val albums: Int?,
)
internal data class CatalogPage(val hits: List<CatalogHit>, val hasMore: Boolean, val consumed: Int)

internal data class ArtistDetails(val avatar: String?, val hotSongs: List<OnlineTrack>)

enum class SourceErrorCode { OK, UNAUTHENTICATED, EXPIRED, RATE_LIMITED, NOT_FOUND, UNPLAYABLE, NETWORK, UNSUPPORTED }

@Serializable
data class OnlineTrack(
    val id: String,
    val sourceId: String,
    val title: String,
    val artist: String = "",
    val album: String = "",
    val durationSec: Double = 0.0,
    val coverUrl: String? = null,
    val playable: Boolean = true,
    val isTrial: Boolean = false,
    val bvid: String? = null,
    val cid: Long? = null,
    val pageCount: Int = 0,
    val albumId: String? = null,
    val hash: String? = null,
    val fee: Int? = null,
    val vip: Boolean = false,
    @kotlinx.serialization.Transient val performers: List<ArtistIdentity> = emptyList(),
)

@Serializable
data class OnlinePlaylist(
    val id: String,
    val sourceId: String,
    val name: String,
    val coverUrl: String? = null,
    val trackCount: Int = 0,
    val creator: String = "",
    val dirId: Long? = null,
)

data class RecommendationCard(
    val id: String,
    val sourceId: String,
    val kind: String,
    val title: String,
    val subtitle: String,
    val coverUrl: String? = null,
    val playlistId: String? = null,
)

internal fun RecommendationCard.coverKey(accountRevision: Long?) =
    Triple(sourceId, playlistId?.let { "playlist:$it" } ?: id, accountRevision)

internal object RecommendationKind {
    const val Daily = "daily"
    const val PrivateFm = "private_fm"
    const val Playlist = "playlist"
    const val Popular = "popular"
    const val Highlights = "highlights"
    const val Favorites = "favorites"
    const val History = "history"
    const val LocalTracks = "local_tracks"
    const val Scan = "scan"
}

internal fun localRecommendationCards(favorites: Int, history: Int, tracks: Int) = listOf(
    RecommendationCard("local:favorites", "local", RecommendationKind.Favorites, "红心收藏", "${favorites} 首曲目"),
    RecommendationCard("local:history", "local", RecommendationKind.History, "最近播放", "${history} 条记录"),
    RecommendationCard("local:tracks", "local", RecommendationKind.LocalTracks, "全部本地音乐", "${tracks} 首曲目"),
    RecommendationCard("local:scan", "local", RecommendationKind.Scan, "扫描本地目录", "发现设备上的新音乐"),
)

data class ResolvedStream(
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val mimeType: String = "",
    val bitrateKbps: Int = 0,
    val isTrial: Boolean = false,
    val qualityLabel: String = "",
    val lanPin: String = "",
)

@Serializable
data class ResolvedLyrics(val lrc: String = "", val tr: String = "", val yrc: String = "", val matchedSource: String = "", val roma: String = "")
data class SourceResult<T>(val ok: Boolean, val data: T? = null, val code: SourceErrorCode = SourceErrorCode.OK, val message: String = "")

open class QrLoginSession internal constructor(
    internal val source: MusicSourceId,
    internal val key: String,
    internal val expiresAt: Long,
    val qrUrl: String? = null,
    val qrPng: ByteArray? = null,
) {
    internal open fun close() = Unit
    internal open fun onForeground() = Unit
    internal open suspend fun awaitUpdate() = kotlinx.coroutines.delay(1_800)
}

sealed interface QrPollResult {
    data object Waiting : QrPollResult
    data object Scanned : QrPollResult
    data object Expired : QrPollResult
    class Authorized internal constructor(val profile: AccountProfile, internal val cookie: String = "") : QrPollResult
    data class Failed(val message: String, val retryable: Boolean = false) : QrPollResult
}

interface SourceProvider {
    suspend fun startQrLogin(): SourceResult<QrLoginSession> =
        SourceResult(false, code = SourceErrorCode.UNSUPPORTED, message = "此音源暂不支持扫码登录")
    suspend fun pollQrLogin(session: QrLoginSession): QrPollResult = QrPollResult.Expired

    val source: MusicSourceId
    suspend fun verifyCookie(cookieHeader: String): SourceResult<AccountProfile>
    suspend fun search(query: String, limit: Int = 20, purpose: String = "play", offset: Int = 0, page: Int = 1): SourceResult<List<OnlineTrack>>
    suspend fun userPlaylists(): SourceResult<List<OnlinePlaylist>>
    suspend fun addTrackToPlaylist(playlist: OnlinePlaylist, track: OnlineTrack): SourceResult<String> =
        SourceResult(false, code = SourceErrorCode.UNSUPPORTED, message = "该音源暂不支持添加到账号歌单")
    suspend fun fetchRecommendations(): SourceResult<List<RecommendationCard>> =
        SourceResult(false, code = SourceErrorCode.UNSUPPORTED, message = "该音源暂不支持推荐")
    suspend fun recommendationTracks(card: RecommendationCard): SourceResult<List<OnlineTrack>> =
        card.playlistId?.let { playlistTracks(it) }
            ?: SourceResult(false, code = SourceErrorCode.UNSUPPORTED, message = "该推荐暂无曲目")
    suspend fun playlistTracks(playlistId: String): SourceResult<List<OnlineTrack>>
    suspend fun resolveStream(track: OnlineTrack, quality: String = "high"): SourceResult<ResolvedStream>
    suspend fun fetchLyrics(track: OnlineTrack): SourceResult<ResolvedLyrics>
}

