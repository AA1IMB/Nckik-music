package com.nckik.music.ui

import com.nckik.music.data.LocalTrack
import com.nckik.music.data.toPlayableTrack
import com.nckik.music.data.trackSourceId
import com.nckik.music.sources.OnlineTrack
import com.nckik.music.sources.ResolvedStream
import com.nckik.music.sources.SourceErrorCode
import com.nckik.music.sources.SourceResult
import com.nckik.music.sources.webUrl
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal const val RADIO_BATCH_SIZE = 20

internal class RadioLoadFailure(val hint: String) : Exception(hint)

/** 先排除已播、队列内和受限曲目，候选不足时继续读取同一音源的下一组。 */
internal class RadioBatch(
    private val source: String,
    private val initial: Boolean,
    private val excluded: Set<String>,
    private val unavailable: MutableSet<String>,
    private val rank: suspend (List<LocalTrack>) -> List<LocalTrack>,
    private val resolve: suspend (LocalTrack) -> SourceResult<ResolvedStream>,
) {
    private val pool = linkedMapOf<String, LocalTrack>()
    private var attempts = 0
    private var failure: String? = null

    suspend fun offer(result: SourceResult<List<OnlineTrack>>): List<LocalTrack>? {
        currentCoroutineContext().ensureActive()
        if (!result.ok) {
            if (result.code == SourceErrorCode.EXPIRED || result.code == SourceErrorCode.UNAUTHENTICATED) {
                if (source == "netease") throw RadioLoadFailure(result.message.ifBlank { "请重新登录网易云音乐" })
            }
            if (result.code != SourceErrorCode.UNSUPPORTED) failure = result.message.takeIf { it.isNotBlank() }
            return null
        }
        val fresh = result.data.orEmpty().filter {
            it.sourceId == source && it.id.trackSourceId() == source && it.playable && !it.isTrial &&
                it.id !in excluded && it.id !in unavailable && it.id !in pool
        }.distinctBy { it.id }.map { it.toPlayableTrack() }
        if (fresh.isEmpty()) return null
        fresh.forEach { pool[it.id] = it }
        if (!initial) return if (pool.size >= RADIO_BATCH_SIZE) rank(pool.values.toList()).takeIf { it.size >= RADIO_BATCH_SIZE } else null
        // 给后续推荐组保留预检次数，避免整批受限时反复请求同一类歌曲。
        return checkFirst(fresh, 4)
    }

    private suspend fun checkFirst(candidates: List<LocalTrack>, limit: Int): List<LocalTrack>? {
        if (candidates.isEmpty() || attempts >= RADIO_BATCH_SIZE) return null
        val ranked = rank(candidates)
        for ((index, track) in ranked.take(limit).withIndex()) {
            currentCoroutineContext().ensureActive()
            if (attempts >= RADIO_BATCH_SIZE) break
            attempts++
            val result = resolve(track)
            currentCoroutineContext().ensureActive()
            val stream = result.data
            if (result.ok && stream != null && !stream.isTrial && stream.url.webUrl() != null) {
                return ranked.drop(index)
            }
            if (!result.ok && result.code !in setOf(SourceErrorCode.UNPLAYABLE, SourceErrorCode.NOT_FOUND)) {
                throw RadioLoadFailure(result.message.ifBlank { "暂时无法获取播放地址，请稍后重试" })
            }
            unavailable.add(track.id)
            pool.remove(track.id)
            failure = "暂时没有可完整播放的歌曲，请稍后再试或切换音源"
        }
        return null
    }

    suspend fun finish(): List<LocalTrack> {
        val remaining = pool.values.toList()
        if (initial) checkFirst(remaining, RADIO_BATCH_SIZE)?.let { return it }
        else if (remaining.isNotEmpty()) return rank(remaining)
        failure?.let { throw RadioLoadFailure(it) }
        return emptyList()
    }
}
