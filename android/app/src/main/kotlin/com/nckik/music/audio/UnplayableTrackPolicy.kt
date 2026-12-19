package com.nckik.music.audio

import com.nckik.music.core.Queue

enum class UnplayableTrackAction(val id: String, val label: String) {
    Fallback("fallback", "切换其他音源播放"),
    Skip("skip", "直接跳过下一首");

    companion object {
        fun fromSetting(rawAction: String?, legacyAutoFallback: Boolean = true): UnplayableTrackAction =
            entries.firstOrNull { it.id == rawAction } ?: if (legacyAutoFallback) Fallback else Skip
    }
}

internal sealed interface SkipDecision {
    data class SkipTo(val index: Int) : SkipDecision
    data class Stop(val reason: String) : SkipDecision
}

internal class UnplayableSkipGuard {
    // 同一首歌可在队列中出现多次。缺少曲目 ID 时，仍按位置记住本轮失败。
    private val failedTracks = mutableMapOf<Int, String?>()

    /** 成功起播、队列变更或用户主动播放、切歌时，结束本轮连续失败。 */
    fun reset() = failedTracks.clear()

    fun onUnplayable(
        queueSize: Int,
        currentIndex: Int,
        currentTrackId: String?,
        playMode: String,
        nextShuffledIndex: Int = -1,
        trackIdAt: (Int) -> String?,
    ): SkipDecision {
        if (queueSize <= 1 || currentIndex !in 0 until queueSize) {
            return SkipDecision.Stop("当前曲目无法播放")
        }
        if (playMode == "one") return SkipDecision.Stop("单曲循环曲目无法播放，已停止")

        // 记录和查找优先使用同一份队列的 ID，避免播放器的旧 ID 让失败位置反复入选。
        failedTracks[currentIndex] = trackIdAt(currentIndex) ?: currentTrackId
        fun canTry(index: Int): Boolean {
            if (index !in 0 until queueSize || index == currentIndex) return false
            if (index !in failedTracks) return true
            val failedId = failedTracks[index] ?: return false
            val id = trackIdAt(index) ?: return false
            return id != failedId
        }

        if (playMode == "shuffle" && canTry(nextShuffledIndex)) {
            return SkipDecision.SkipTo(nextShuffledIndex)
        }

        // 随机候选无效或已失败时，按列表循环顺序至多检查其余每个位置一次。
        val wrap = playMode == "loop" || playMode == "shuffle"
        val stepMode = if (wrap) "loop" else "seq"
        var next = currentIndex
        for (step in 1 until queueSize) {
            next = Queue.computeNextIndex(queueSize, next, stepMode)
            if (next < 0) break
            if (canTry(next)) return SkipDecision.SkipTo(next)
        }
        return SkipDecision.Stop(if (wrap) "当前队列曲目均无法播放，已停止" else "队列后续曲目均无法播放")
    }
}

internal fun buildSkippedTrackNotice(trackTitle: String): String = "已跳过不可播放曲目：《${trackTitle}》"
