package com.nckik.music.core

import java.text.Normalizer
import kotlinx.serialization.Serializable
import kotlin.math.abs
import kotlin.math.floor
import kotlin.random.Random

object Queue {
    val MODES: List<String> = listOf("seq", "one", "shuffle")

    @Serializable
    data class Track(
        val id: String = "",
        val title: String = "",
        val artist: String = "",
        val duration: Double = 0.0,
        val source: String? = null,
        val album: String? = null,
        val albumMid: String? = null,
        val coverUrl: String? = null,
    )

    @Serializable
    data class TrialResponse(val ok: Boolean = false, val freeTrial: Boolean = false, val durationMs: Double = 0.0)

    @Serializable
    data class TrialInfo(val freeTrial: Boolean, val durationMs: Double)

    @Serializable
    data class Candidate(val track: Track, val fee: Int? = null, val vip: Boolean = false)

    @Serializable
    data class RankedCandidate(val track: Track, val score: Int, val vip: Boolean) {
        val targetId: String get() = track.id
    }

    @Serializable
    data class StepOptions(val automatic: Boolean = false, val shuffleIndex: Int = -1)

    @Serializable
    data class SavedPlayMode(val playMode: String? = null, val shuffle: Boolean? = null, val repeat: String? = null)

    private val fallbackTrackId = Regex("""(?:ne:[1-9]\d*|bil:BV[0-9A-Za-z]{10}(?::\d+)?|qq:[0-9A-Za-z]{8,24}|kg:[0-9A-Fa-f]{32})""")
    private val space = Regex("""[\s\p{Z}\uFEFF]+""")
    private val edgeSpace = Regex("""^[\s\p{Z}\uFEFF]+|[\s\p{Z}\uFEFF]+\z""")
    private val titleSuffix = Regex("""(?:[\s\p{Z}\uFEFF]*(?:\([^()]*\)|\[[^\[\]]*\]|【[^【】]*】|（[^（）]*）))+\z""")
    private val artistSeparator = Regex("[/、,;&]")

    fun isTrialPlayback(track: Track?, info: TrialResponse?): Boolean {
        if (info?.ok != true) return false
        val seconds = info.durationMs / 1000
        val duration = track?.duration ?: 0.0
        return info.freeTrial || (seconds > 0 && duration >= 60 && seconds <= 45 && seconds < duration * 0.55)
    }

    fun trialInfo(info: TrialResponse): TrialInfo =
        TrialInfo(info.freeTrial, info.durationMs.takeIf { it.isFinite() && it >= 0 } ?: 0.0)

    fun rankFallbackCandidates(candidates: Iterable<Candidate>, orig: Track): List<RankedCandidate> {
        val title = matchTitle(orig.title)
        val artists = matchArtists(orig.artist)
        val ranked = linkedMapOf<String, RankedCandidate>()
        for ((item, fee, vip) in candidates) {
            if (!fallbackTrackId.matches(item.id) || item.id == orig.id) continue
            val name = matchTitle(item.title)
            val names = matchArtists(item.artist)
            val sameTitle = title.isNotEmpty() && name == title
            var score = when {
                sameTitle -> 38
                title.isNotEmpty() && name.isNotEmpty() && (name.contains(title) || title.contains(name)) -> 12
                else -> 0
            }
            if (artists.isNotEmpty() && names.isNotEmpty()) score += if (names.any { it in artists }) 24 else -16
            if (orig.duration > 0 && item.duration > 0) {
                val diff = abs(item.duration - orig.duration)
                score += when {
                    diff <= 3 -> 18
                    diff <= 10 -> 10
                    diff > 45 -> -25
                    else -> 0
                }
            }
            val paidNetease = item.source == "netease" && (fee == 1 || fee == 4)
            if (paidNetease) score -= 18
            // 部分命中的标题仍可手选，分数保持在自动换源阈值以下。
            if (!sameTitle) score = minOf(score, 34)
            val previous = ranked[item.id]
            if (previous == null || score > previous.score) {
                ranked[item.id] = RankedCandidate(item, score, vip || paidNetease)
            }
        }
        return ranked.values.sortedByDescending { it.score }.take(8)
    }

    fun buildShufflePool(ids: Iterable<String>, done: Set<String>, currentId: String?): Set<String> =
        ids.filterTo(linkedSetOf()) { it != currentId && it !in done }

    fun pickShuffleId(
        pool: Set<String>,
        failures: Map<String, Int>,
        isPlayable: (String) -> Boolean,
        random: () -> Double = Random.Default::nextDouble,
    ): String? {
        if (pool.isEmpty()) return null
        val live = pool.filter { (failures[it] ?: 0) < 2 && isPlayable(it) }
        val ids = live.ifEmpty { pool.toList() }
        val index = floor(random() * ids.size)
        return if (index >= 0 && index < ids.size) ids[index.toInt()] else null
    }

    fun findShuffleHistoryPosition(history: List<Int>, length: Int): Int =
        history.indexOfLast { it in 0 until length }

    fun computeStepIndex(length: Int, from: Int, dir: Int, mode: String, options: StepOptions = StepOptions()): Int {
        if (length == 0) return -1
        if (mode == "shuffle") return options.shuffleIndex
        if (from < 0) return if (dir > 0) 0 else length - 1
        if (options.automatic && (mode == "one" || mode == "single")) return from
        val index = from.toLong() + dir
        if (mode == "loop") return (((index % length) + length) % length).toInt()
        return if (index >= 0 && index < length) index.toInt() else -1
    }

    fun computeNextIndex(length: Int, from: Int, mode: String, options: StepOptions = StepOptions()): Int =
        computeStepIndex(length, from, 1, mode, options)

    fun computePrevIndex(length: Int, from: Int, mode: String, options: StepOptions = StepOptions()): Int =
        computeStepIndex(length, from, -1, mode, options)

    fun migratePlayMode(saved: SavedPlayMode): String {
        val mode = saved.playMode
        return when {
            mode != null && mode in MODES -> mode
            saved.shuffle == true -> "shuffle"
            saved.repeat == "one" -> "one"
            else -> "seq"
        }
    }

    private fun normalize(text: String): String =
        Normalizer.normalize(text, Normalizer.Form.NFKC).lowercase().replace(edgeSpace, "")

    private fun matchTitle(text: String): String = normalize(text).replace(titleSuffix, "").replace(space, "")

    private fun matchArtists(text: String): List<String> =
        normalize(text).split(artistSeparator).map { it.replace(space, "") }.filter { it.isNotEmpty() && it != "未知艺人" }
}
