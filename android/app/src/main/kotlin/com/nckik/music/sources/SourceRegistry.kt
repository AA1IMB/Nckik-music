package com.nckik.music.sources

import android.os.SystemClock
import com.nckik.music.data.isPrivateTrack
import com.nckik.music.data.toPlayableTrack
import com.nckik.music.audio.UnplayableTrackAction
import com.nckik.music.core.Lyrics
import com.nckik.music.core.Queue
import com.nckik.music.data.AppPreferencesStore
import com.nckik.music.data.LocalTrack
import com.nckik.music.data.LyricLine
import com.nckik.music.data.toOnlineTrack
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.storage.SecureCredentialStore
import com.nckik.music.storage.isValidGatewayUrl
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal data class StreamSelection(val stream: ResolvedStream, val fallbackSource: MusicSourceId? = null)

internal class StreamResolver(
    private val resolveStream: suspend (OnlineTrack, String) -> SourceResult<ResolvedStream>,
    private val findS2Fallback: suspend (OnlineTrack) -> SourceResult<List<OnlineTrack>>,
    private val sourceFor: (OnlineTrack) -> MusicSourceId?,
) {
    suspend fun resolveStreamWithFallback(
        track: LocalTrack, quality: String, autoFallback: Boolean,
    ): SourceResult<StreamSelection> =
        resolveStreamWithAction(track, quality, UnplayableTrackAction.fromSetting(null, autoFallback))

    suspend fun resolveStreamWithAction(
        track: LocalTrack, quality: String, action: UnplayableTrackAction,
    ): SourceResult<StreamSelection> {
        val original = track.toOnlineTrack()
        val primary = withTimeoutOrNull(17_000) { resolveStream(original, quality) }
            ?: SourceResult(false, code = SourceErrorCode.NETWORK, message = "在线取流超时，请重试")
        val stream = primary.httpsStream()?.takeIf { original.playable }
            ?.let { it.copy(isTrial = it.isTrial || original.isTrial) }
        if (stream != null && !stream.isTrial) return SourceResult(true, StreamSelection(stream))

        // 多源结果已由用户选定版本，即使全局允许换源也只请求所选来源。
        if (track.sourceLocked && stream != null) return SourceResult(true, StreamSelection(stream))
        if (!track.sourceLocked && action == UnplayableTrackAction.Fallback) {
            val fallback = withTimeoutOrNull(24_000) {
                for (candidate in findS2Fallback(original).data.orEmpty()) {
                    if (!candidate.playable || candidate.isTrial) continue
                    val resolved = resolveStream(candidate, quality).httpsStream() ?: continue
                    if (!resolved.isTrial) return@withTimeoutOrNull StreamSelection(resolved, sourceFor(candidate))
                }
                null
            }
            if (fallback != null) return SourceResult(true, fallback)
            // 换源未找到完整版时，保留原音源的试听能力。
            if (stream != null) return SourceResult(true, StreamSelection(stream))
        }
        // 电台需要区分网络中断与无播放权限，避免网络波动时连续跳歌。
        if (track.radioItem && !primary.ok && primary.code == SourceErrorCode.NETWORK) {
            return SourceResult(false, code = SourceErrorCode.NETWORK, message = primary.message)
        }
        val message = if (stream != null) "当前曲目仅支持试听" else primary.message.ifBlank { "当前曲目没有可用的在线音频" }
        return SourceResult(false, code = SourceErrorCode.UNPLAYABLE, message = message)
    }

    private fun SourceResult<ResolvedStream>.httpsStream(): ResolvedStream? {
        val stream = data?.takeIf { ok } ?: return null
        val url = stream.url.webUrl()?.replaceFirst("http://", "https://") ?: return null
        return stream.copy(url = url)
    }
}

internal fun defaultLyricMatchQuery(title: String, artist: String, isBilibili: Boolean): String {
    val name = title.trim()
    val singer = artist.trim().takeUnless { it == "未知艺人" }.orEmpty()
    val query = if (isBilibili) {
        Lyrics.cleanBilibiliLyricQuery(name, singer).query.ifBlank { name }
    } else {
        listOf(name, singer).filter(String::isNotBlank).joinToString(" ")
    }
    return query.take(240).trimEnd()
}

data class LyricSearchCandidate(
    val track: OnlineTrack,
    val sourceLabel: String,
    val score: Double,
    val confident: Boolean,
)

internal fun ResolvedLyrics.toLyricLines(offset: Double = 0.0): List<LyricLine> {
    val lines = Lyrics.buildLyrics(Lyrics.Source(text = lrc, tr = tr, yrc = yrc, roma = roma))
    if (offset == 0.0) return lines
    // 分轨播放使用整张专辑的时间轴，逐字定位和行间停顿也要一起平移。
    return lines.map { line ->
        line.copy(
            t = line.t + offset,
            words = line.words?.map { it.copy(t = it.t + offset) },
            chars = line.chars?.map { it.copy(t0 = it.t0 + offset, t1 = it.t1 + offset) },
            nextT = line.nextT?.plus(offset),
        )
    }
}

private fun OnlineTrack.lyricScore(parsed: Lyrics.BilibiliLyricQuery, duration: Double) =
    Lyrics.scoreBilibiliLyricCandidate(Lyrics.BilibiliLyricCandidate(title, artist, durationSec), parsed, duration)

class SourceRegistry(
    private val credentials: SecureCredentialStore,
    private val preferences: AppPreferencesStore,
    http: SourceHttpClient = SourceHttpClient(),
) {
    internal val privateLibrary = PrivateLibrary(credentials, preferences)
    private val accountWrites = Mutex()
    private val recommendationLock = Mutex()
    private val coverPrefetch = Semaphore(2)
    private data class TrackRequest(val startedAt: Long, val result: Deferred<SourceResult<List<OnlineTrack>>?>)
    private val recommendationRequests = LinkedHashMap<Triple<String, String, Long?>, TrackRequest>(16, .75f, true)
    private val netease = NeteaseSourceProvider(http) { credential(MusicSourceId.NETEASE) }
    private val bilibili = BilibiliSourceProvider(http) { credential(MusicSourceId.BILIBILI) }
    private val qq = QqMusicSourceProvider(http, { credential(MusicSourceId.QQ) }, ::enabledGateway)
    private val kugou = KugouSourceProvider(http, { credential(MusicSourceId.KUGOU) }, ::enabledGateway)
    private val providers = listOf(netease, bilibili, qq, kugou).associateBy { it.source }

    operator fun get(source: MusicSourceId): SourceProvider? = providers[source]
    operator fun get(trackId: String): SourceProvider? = when (trackId.substringBefore(':', "")) {
        "ne" -> netease
        "bil" -> bilibili
        "qq" -> qq
        "kg" -> kugou
        else -> null
    }

    internal suspend fun neteasePerformers(songId: String) = netease.performers(songId)
    internal suspend fun neteaseAlbum(song: OnlineTrack) = netease.albumDetails(song)
    internal suspend fun neteaseArtist(id: Long) = netease.artistDetails(id)

    suspend fun search(source: MusicSourceId, query: String, limit: Int = 20, purpose: String = "play", offset: Int = 0, page: Int = 1): SourceResult<List<OnlineTrack>> =
        get(source)?.search(query, limit, purpose, offset, page) ?: unsupported()

    internal suspend fun searchAlbums(query: String, limit: Int, offset: Int) = netease.searchAlbums(query, limit, offset)
    internal suspend fun searchArtists(query: String, limit: Int, offset: Int) = netease.searchArtists(query, limit, offset)

    suspend fun userPlaylists(source: MusicSourceId): SourceResult<List<OnlinePlaylist>> =
        get(source)?.userPlaylists() ?: unsupported()

    suspend fun addTrackToAccountPlaylist(
        source: MusicSourceId, playlist: OnlinePlaylist, track: LocalTrack,
    ): SourceResult<String> {
        if (playlist.sourceId != source.id) {
            return SourceResult(false, code = SourceErrorCode.NOT_FOUND, message = "歌单不属于当前音源")
        }
        val provider = get(source) ?: return unsupported()
        val original = track.toOnlineTrack()
        val needsMatch = !track.isOnline || original.sourceId != source.id
        return accountWrites.withLock {
            val target = if (needsMatch) {
                val search = provider.search(original.fallbackQuery(), 6, "fallback")
                if (!search.ok && search.code != SourceErrorCode.NOT_FOUND) {
                    return@withLock SourceResult(false, code = search.code, message = search.message)
                }
                val candidates = search.data.orEmpty().filter { it.sourceId == source.id }
                val match = Queue.rankFallbackCandidates(
                    candidates.map { Queue.Candidate(it.queueTrack(), it.fee, it.vip) }, original.queueTrack(),
                ).firstOrNull()?.takeIf { it.score >= 45 }
                candidates.firstOrNull { it.id == match?.targetId } ?: return@withLock SourceResult(
                    false, code = SourceErrorCode.NOT_FOUND,
                    message = "在${source.label}未找到匹配曲目，可改添加到本地歌单",
                )
            } else original
            val result = provider.addTrackToPlaylist(playlist, target)
            if (!result.ok) return@withLock result
            withContext(NonCancellable) {
                recommendationLock.withLock {
                    recommendationRequests.keys.removeAll { (sourceId, key, _) ->
                        sourceId == source.id && key == "playlist:${playlist.id}"
                    }
                }
            }
            if (needsMatch) {
                result.copy(data = "已自动匹配。${result.data ?: "已添加到「${playlist.name}」"}")
            } else result
        }
    }

    suspend fun fetchRecommendations(source: MusicSourceId): SourceResult<List<RecommendationCard>> =
        if (source == MusicSourceId.LOCAL) sourceCall {
            withContext(Dispatchers.IO) {
                val lists = preferences.loadUserLists()
                localRecommendationCards(lists.rows("favorites").size, lists.rows("history").size,
                    preferences.loadLibraryCache().size)
            }
        } else get(source)?.fetchRecommendations() ?: unsupported()

    suspend fun recommendationTracks(card: RecommendationCard): SourceResult<List<OnlineTrack>> =
        providers.values.firstOrNull { it.source.id == card.sourceId }?.recommendationTracks(card) ?: unsupported()

    internal suspend fun cachedRecommendationTracks(
        card: RecommendationCard,
        accountRevision: Long?,
        scope: CoroutineScope,
        refresh: Boolean,
        background: Boolean,
    ): SourceResult<List<OnlineTrack>>? {
        val key = card.coverKey(accountRevision)
        val request = recommendationLock.withLock {
            val now = SystemClock.elapsedRealtime()
            val cached = recommendationRequests[key]
            if (cached != null && (!cached.result.isCompleted || !refresh && now - cached.startedAt < 300_000)) {
                return@withLock cached
            }
            TrackRequest(now, scope.async {
                withTimeoutOrNull(30_000) {
                    if (background) coverPrefetch.withPermit { recommendationTracks(card) }
                    else recommendationTracks(card)
                }
            }).also {
                recommendationRequests[key] = it
                if (recommendationRequests.size > 128) {
                    recommendationRequests.entries.firstOrNull { entry -> entry.value.result.isCompleted }
                        ?.let { entry -> recommendationRequests.remove(entry.key) }
                }
            }
        }
        return request.result.await()
    }

    suspend fun playlistTracks(source: MusicSourceId, playlistId: String): SourceResult<List<OnlineTrack>> =
        get(source)?.playlistTracks(playlistId) ?: unsupported()

    suspend fun resolveStream(track: OnlineTrack, quality: String = "high"): SourceResult<ResolvedStream> =
        if (track.id.isPrivateTrack) privateLibrary.stream(track.toPlayableTrack()) else providerFor(track)?.resolveStream(track, quality) ?: unsupported()

    private fun providerFor(track: OnlineTrack): SourceProvider? =
        get(track.id) ?: providers.values.firstOrNull { it.source.id == track.sourceId }

    private val streamResolver = StreamResolver(::resolveStream, ::findS2Fallback) { providerFor(it)?.source }

    internal suspend fun resolveStreamWithFallback(
        track: LocalTrack, quality: String, autoFallback: Boolean,
    ): SourceResult<StreamSelection> = if (track.id.isPrivateTrack) privateLibrary.selection(track)
        else streamResolver.resolveStreamWithFallback(track, quality, autoFallback)

    internal suspend fun resolveStreamWithAction(
        track: LocalTrack, quality: String, action: UnplayableTrackAction,
    ): SourceResult<StreamSelection> = if (track.id.isPrivateTrack) privateLibrary.selection(track)
        else streamResolver.resolveStreamWithAction(track, quality, action)

    suspend fun fetchLyrics(track: OnlineTrack): SourceResult<ResolvedLyrics> = if (track.id.isPrivateTrack) privateLibrary.lyrics(track)
    else when (val provider = providerFor(track)) {
        bilibili -> matchBilibiliLyric(track.title, track.artist, track.durationSec)
        null -> unsupported()
        else -> provider.fetchLyrics(track)
    }

    suspend fun resolveMultiPages(bvid: String): SourceResult<List<OnlineTrack>> = bilibili.resolveMultiPages(bvid)

    suspend fun startQrLogin(source: MusicSourceId): SourceResult<QrLoginSession> =
        providers[source]?.startQrLogin() ?: unsupported()

    suspend fun pollQrLogin(session: QrLoginSession): QrPollResult {
        val result = providers[session.source]?.pollQrLogin(session) ?: return QrPollResult.Expired
        if (result !is QrPollResult.Authorized) return result
        val saved = accountWrites.withLock { saveVerifiedCookie(session.source, result.cookie, result.profile) }
        val profile = saved.data ?: return QrPollResult.Failed(saved.message)
        return QrPollResult.Authorized(profile)
    }

    suspend fun verifyAndSaveCookie(source: MusicSourceId, cookieHeader: String): SourceResult<AccountProfile> {
        val provider = providers[source] ?: return unsupported()
        val cookie = cookieHeader.trim()
        if (!validCookie(cookie)) {
            return SourceResult(false, code = SourceErrorCode.UNAUTHENTICATED, message = "登录凭据格式无效")
        }
        return accountWrites.withLock {
            val profile = provider.verifyCookie(cookie)
            if (!profile.ok || profile.data?.loggedIn != true) return@withLock profile
            saveVerifiedCookie(source, cookie, profile.data)
        }
    }

    private fun validCookie(cookie: String): Boolean =
        cookie.isNotBlank() && cookie.length <= 32_768 && cookie.none { it < ' ' || it == '\u007f' }

    private suspend fun saveVerifiedCookie(source: MusicSourceId, cookie: String, profile: AccountProfile) = sourceCall {
        if (!validCookie(cookie) || !profile.loggedIn) {
            sourceFailure(SourceErrorCode.UNAUTHENTICATED, "登录凭据格式无效")
        }
        val verified = profile.copy(updatedAtMs = System.currentTimeMillis())
        withContext(Dispatchers.IO + NonCancellable) {
            val previous = credentials.loadCredential(source.id)
            val payload = buildJsonObject { put("cookie", cookie) }.toString()
            credentials.saveCredential(source.id, payload).getOrThrow()
            try {
                preferences.updateAccountsDisplayState {
                    it.copy(activeSource = source.id, profiles = it.profiles + (source.id to verified))
                }
            } catch (error: Exception) {
                if (previous == null) credentials.clearCredential(source.id)
                else credentials.saveCredential(source.id, previous).getOrThrow()
                throw error
            }
            verified
        }
    }

    suspend fun signOut(source: MusicSourceId): SourceResult<Unit> = accountWrites.withLock {
        sourceCall {
            withContext(Dispatchers.IO + NonCancellable) {
                val previous = credentials.loadCredential(source.id)
                credentials.clearCredential(source.id)
                try {
                    preferences.updateAccountsDisplayState {
                        it.copy(profiles = it.profiles + (source.id to AccountProfile(source.id)))
                    }
                } catch (error: Exception) {
                    if (previous != null) credentials.saveCredential(source.id, previous).getOrThrow()
                    throw error
                }
                Unit
            }
        }
    }

    suspend fun searchLyricCandidates(
        query: String, durationSec: Double, isBilibili: Boolean = false,
    ): SourceResult<List<LyricSearchCandidate>> = coroutineScope {
        val text = query.trim().take(240)
        if (text.isBlank()) return@coroutineScope SourceResult(true, emptyList())
        val parsed = if (isBilibili) Lyrics.cleanBilibiliLyricQuery(text).takeIf { it.query.isNotBlank() } else null
        val request = parsed ?: Lyrics.BilibiliLyricQuery(text, text)
        val results = listOf(netease to "网易云", qq to "QQ 音乐").map { (provider, label) ->
            async {
                val result = withTimeoutOrNull(8_000) { provider.search(request.query, 12, "lyrics") }
                    ?: SourceResult(false, code = SourceErrorCode.NETWORK, message = "搜索超时，请稍后重试")
                label to result
            }
        }.awaitAll()
        val candidates = results.flatMap { (label, result) ->
            result.data.orEmpty().map { track ->
                val score = track.lyricScore(request, durationSec)
                LyricSearchCandidate(track, label, score.score, score.confident)
            }
        }.sortedByDescending { it.score }.distinctBy { it.track.id }.take(12)
        val failure = results.firstOrNull { !it.second.ok && it.second.code != SourceErrorCode.NOT_FOUND }?.second
        if (candidates.isEmpty() && failure != null) {
            SourceResult(false, code = failure.code, message = failure.message.ifBlank { "搜索暂时不可用，请稍后重试" })
        } else SourceResult(true, candidates)
    }

    suspend fun fetchCandidateLyrics(track: OnlineTrack): SourceResult<ResolvedLyrics> =
        withTimeoutOrNull(12_000) { providerFor(track)?.fetchLyrics(track) ?: unsupported<ResolvedLyrics>() }
            ?: SourceResult(false, code = SourceErrorCode.NETWORK, message = "歌词加载超时，请重试")

    internal suspend fun autoMatchLyrics(track: LocalTrack): SourceResult<ResolvedLyrics> =
        if (track.toOnlineTrack().sourceId == "bilibili") {
            matchBilibiliLyric(track.title, track.artist, track.durationSec)
        } else matchTrackLyric(track)

    suspend fun matchBilibiliLyric(title: String, artist: String, durationSec: Double): SourceResult<ResolvedLyrics> {
        val parsed = Lyrics.cleanBilibiliLyricQuery(title, artist)
        if (parsed.query.isBlank() || !Lyrics.isBilibiliDurationAutoEligible(durationSec)) {
            return SourceResult(false, code = SourceErrorCode.NOT_FOUND, message = "没有适合自动匹配的歌词")
        }
        return matchLyrics(parsed, durationSec)
    }

    suspend fun matchTrackLyric(track: LocalTrack): SourceResult<ResolvedLyrics> {
        val title = track.title.trim()
        val artist = track.artist.trim().takeUnless { it == "未知艺人" }.orEmpty()
        val query = defaultLyricMatchQuery(title, artist, isBilibili = false)
        if (title.isBlank()) return SourceResult(false, code = SourceErrorCode.NOT_FOUND, message = "缺少曲名")
        return matchLyrics(Lyrics.BilibiliLyricQuery(query, title, artist), track.durationSec, preferYrc = true)
    }

    private suspend fun matchLyrics(
        parsed: Lyrics.BilibiliLyricQuery, durationSec: Double, preferYrc: Boolean = false,
    ): SourceResult<ResolvedLyrics> {
        var rateLimited: SourceResult<ResolvedLyrics>? = null
        for (provider in listOf(netease, qq)) {
            val search = withTimeoutOrNull(8_000) { provider.search(parsed.query, 8, "lyrics") } ?: continue
            if (search.code == SourceErrorCode.RATE_LIMITED) {
                rateLimited = SourceResult(false, code = search.code, message = search.message)
            }
            val candidates = search.data.orEmpty().map { track ->
                track to track.lyricScore(parsed, durationSec)
            }.filter { it.second.confident }.sortedByDescending { it.second.score }.distinctBy { it.first.id }.take(2)
            var lineLyrics: ResolvedLyrics? = null
            for ((track, _) in candidates) {
                val result = withTimeoutOrNull(8_000) { provider.fetchLyrics(track) } ?: continue
                val lyrics = result.data ?: continue
                val hasYrc = Lyrics.parseYRC(lyrics.yrc).isNotEmpty()
                val hasLrc = Lyrics.parseLRC(lyrics.lrc).isNotEmpty()
                if (hasYrc || (hasLrc && (!preferYrc || provider != netease))) {
                    return SourceResult(true, lyrics.copy(matchedSource = lyrics.matchedSource + " · 自动匹配"))
                }
                if (hasLrc && lineLyrics == null) lineLyrics = lyrics
            }
            lineLyrics?.let { return SourceResult(true, it.copy(matchedSource = it.matchedSource + " · 自动匹配")) }
        }
        return rateLimited ?: SourceResult(false, code = SourceErrorCode.NOT_FOUND, message = "未找到可信的匹配歌词")
    }

    suspend fun findS2Fallback(track: OnlineTrack): SourceResult<List<OnlineTrack>> = coroutineScope {
        val query = track.fallbackQuery()
        if (query.isBlank()) return@coroutineScope SourceResult(true, emptyList())
        val origin = providerFor(track)?.source
        val results = providers.values.filter { it.source != origin }.map { provider ->
            async { withTimeoutOrNull(12_000) { provider.search(query, 6, "fallback") } }
        }.awaitAll()
        val candidates = results.flatMap { it?.data.orEmpty() }.filter { it.playable }
        if (candidates.isEmpty() && results.none { it?.ok == true }) {
            val failure = results.filterNotNull().firstOrNull { it.code != SourceErrorCode.UNAUTHENTICATED }
            return@coroutineScope SourceResult(false, code = failure?.code ?: SourceErrorCode.NETWORK,
                message = failure?.message ?: "可用音源搜索失败，请稍后重试")
        }
        val ranked = Queue.rankFallbackCandidates(candidates.map { Queue.Candidate(it.queueTrack(), it.fee, it.vip) }, track.queueTrack())
        val tracks = candidates.associateBy { it.id }
        SourceResult(true, ranked.filter { it.score >= 35 }.take(2).mapNotNull { tracks[it.targetId] })
    }

    private fun OnlineTrack.fallbackQuery(): String {
        val knownArtist = artist.trim().takeUnless { it == "未知艺人" }.orEmpty()
        return listOf(title.trim(), knownArtist).filter(String::isNotBlank).joinToString(" ").take(240)
    }

    private fun OnlineTrack.queueTrack() = Queue.Track(id, title, artist, durationSec, sourceId, album, albumId, coverUrl)
    private suspend fun credential(source: MusicSourceId): String = withContext(Dispatchers.IO) {
        val stored = credentials.loadCredential(source.id).orEmpty()
        if (stored.startsWith("{")) runCatching { stored.parseObject().text("cookie") }.getOrDefault("") else stored
    }

    private suspend fun enabledGateway(): String? = withContext(Dispatchers.IO) {
        val state = preferences.loadAccountsDisplayState()
        val url = state.customGatewayUrl.trim()
        url.takeIf { state.customGatewayEnabled && it.isNotBlank() && isValidGatewayUrl(it) }?.trimEnd('/')
    }

    private fun <T> unsupported(): SourceResult<T> =
        SourceResult(false, code = SourceErrorCode.UNSUPPORTED, message = "该音源不支持此操作")
}

