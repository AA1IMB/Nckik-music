package com.nckik.music.data

import com.nckik.music.audio.PlaybackUiState
import kotlinx.serialization.Serializable

private const val WINDOW = 500
private val pcId = Regex("""lan:[a-f0-9]{24}""")
private val publicId = Regex("""(?:ne|bil|qq|kg):[a-zA-Z0-9_:-]{1,120}""")
private val privateText = Regex("""(?:[a-z]:[\\/]|\\|file:|content:|https?:|^/|[\x00-\x1f])""", RegexOption.IGNORE_CASE)
private fun safeLabel(value: String) = if (privateText.containsMatchIn(value)) "" else value.trim().take(120)

// 队列版本只在发起接力的手机内比较，设备间不传本地路径、私有音源或运行期条目标识。
internal data class HandoffMark(
    val entries: List<Pair<String, Long>>, val current: Int, val playing: Boolean, val seek: Long,
)

internal fun PlaybackUiState.handoffMark() = HandoffMark(
    queue.map { it.id to it.queueEntryId }, currentIndex, isPlaying, seekRevision,
)

@Serializable
internal data class HandoffSkip(val index: Int, val reason: String, val title: String = "")

@Serializable
internal data class HandoffReview(
    val payload: LanHandoffPayload, val total: Int, val offset: Int, val sourceIndex: Int,
    val revision: String = "", val skipped: List<HandoffSkip> = emptyList(),
) {
    val omitted get() = total - payload.items.size - skipped.size
    val allowed get() = payload.currentIndex in payload.items.indices
    val current get() = payload.items.getOrNull(payload.currentIndex)

    fun validated(): HandoffReview {
        require(total > 0 && offset >= 0 && sourceIndex in 0 until total)
        val count = minOf(WINDOW, total)
        require(offset <= total - count && sourceIndex - offset in 0 until count)
        require(payload.schema == "nckik-handoff" && payload.version == 1)
        require(payload.items.size + skipped.size == count && payload.positionSec.isFinite() && payload.positionSec >= 0)
        require(skipped.map { it.index }.toSet().size == skipped.size)
        require(skipped.all { it.index - offset in 0 until count && it.index >= 0 && it.reason in setOf("missing", "private", "local") })
        val index = if (skipped.any { it.index == sourceIndex }) -1
            else sourceIndex - offset - skipped.count { it.index < sourceIndex }
        require(payload.currentIndex == index)
        for (item in payload.items) {
            require((pcId.matches(item.id) || publicId.matches(item.id)) && item.duration.isFinite() && item.duration >= 0)
            require(item.startSec == null || (item.startSec.isFinite() && item.startSec >= 0))
            require(item.endSec == null || (item.endSec.isFinite() && item.endSec > (item.startSec ?: 0.0)))
        }
        return this
    }

    fun sameQueue(other: HandoffReview) = total == other.total && offset == other.offset &&
        sourceIndex == other.sourceIndex && revision == other.revision &&
        payload.playing == other.payload.playing && payload.currentIndex == other.payload.currentIndex &&
        payload.items.map { it.id } == other.payload.items.map { it.id } && skipped == other.skipped
}

internal data class HandoffPlan(val toPc: Boolean, val pc: LanLinkTarget, val mark: HandoffMark, val review: HandoffReview)
internal data class HandoffCheck(val revision: String = "", val missing: Set<String> = emptySet())

internal fun PlaybackUiState.phoneReview(pin: String, check: HandoffCheck = HandoffCheck()): HandoffReview {
    if (currentIndex !in queue.indices) throw LanTransferException("手机没有播放队列，请先选择一首歌")
    val offset = currentIndex.coerceAtMost((queue.size - WINDOW).coerceAtLeast(0))
    val window = queue.subList(offset, minOf(queue.size, offset + WINDOW))
    val copies = CollectionDelta.copies(window.distinctBy { it.id }, pin).entries.associate { it.value to it.key }
    val accepted = mutableListOf<LanHandoffItem>()
    val skipped = mutableListOf<HandoffSkip>()
    var selected = -1
    window.forEachIndexed { n, track ->
        val index = offset + n
        val id = copies[track.id] ?: track.id
        val reason = when {
            track.sourceId in setOf("navidrome", "webdav") || id.startsWith("nd:") || id.startsWith("wd:") -> "private"
            !publicId.matches(id) && !pcId.matches(id) -> "local"
            id in check.missing -> "missing"
            else -> ""
        }
        if (reason.isNotEmpty()) skipped += HandoffSkip(index, reason, safeLabel(track.title))
        else {
            if (index == currentIndex) selected = accepted.size
            accepted += LanHandoffItem(id, safeLabel(track.title), safeLabel(track.artist), safeLabel(track.album),
                track.durationSec.takeIf { it.isFinite() && it > 0 } ?: 0.0, id.trackSourceId(), track.startSec, track.endSec)
        }
    }
    return HandoffReview(LanHandoffPayload(exportedAt = System.currentTimeMillis(), playing = isPlaying,
        positionSec = positionSec, currentIndex = selected, items = accepted),
        queue.size, offset, currentIndex, check.revision, skipped).validated()
}
