package com.nckik.music.ui.components

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import com.nckik.music.audio.normalizeLyricOffsetSec
import com.nckik.music.audio.stablePlaybackPositionSec
import com.nckik.music.core.Lyrics
import com.nckik.music.data.LyricLine

internal data class LyricSlot(val lineIndex: Int, val gap: Lyrics.Gap? = null)

internal class LyricTimeline(private val lines: List<LyricLine>, clipStartSec: Double) {
    val slots = buildList {
        val first = lines.first().t
        if (first - clipStartSec > 3.0) {
            add(LyricSlot(-1, Lyrics.Gap(-1, clipStartSec, first, 0)))
        }
        lines.forEachIndexed { index, line ->
            add(LyricSlot(index))
            val end = line.chars?.lastOrNull()?.t1 ?: return@forEachIndexed
            Lyrics.findLyricGap(lines, index, end)?.takeIf { it.index == index }?.let {
                add(LyricSlot(index, it))
            }
        }
    }
    private val lineSlots = slots.indices.filter { slots[it].gap == null }
    private val gapSlots = slots.indices.filter { slots[it].gap != null }
    val firstLineSlot = lineSlots.first()

    fun slotAt(positionSec: Double): Int {
        // 间奏严格按实际起止时间切换，普通歌词保留核心算法的 40 毫秒提前量。
        val gapSlot = gapSlots.lastOrNull { slot ->
            val gap = checkNotNull(slots[slot].gap)
            positionSec >= gap.from && positionSec < gap.to
        }
        return gapSlot ?: lineSlots.getOrNull(Lyrics.findActiveLyricIndex(lines, positionSec)) ?: -1
    }
}

@Stable
internal class LyricClock(private val timeline: LyricTimeline, initialSec: Double, lyricOffsetSec: Double = 0.0) {
    // 先在原始播放位置上消除抖动，再叠加偏移，允许首句延后到零秒之后。
    private val offsetSec = normalizeLyricOffsetSec(lyricOffsetSec)
    private var positionSec by mutableDoubleStateOf(initialSec)
    var activeSlot by mutableIntStateOf(timeline.slotAt(initialSec + offsetSec))
        private set

    fun update(sampleSec: Double, playing: Boolean) {
        val next = stablePlaybackPositionSec(positionSec, sampleSec, playing)
        if (next == positionSec) return
        positionSec = next
        activeSlot = timeline.slotAt(next + offsetSec)
    }

    // 切行和绘制可能相隔一帧。旧行在重组前也不能拿新行的时间推进或倒退。
    fun positionFor(slot: Int): Double? = if (slot == activeSlot) positionSec + offsetSec else null
}

@Composable
internal fun rememberLyricClock(
    timeline: LyricTimeline,
    trackId: String?,
    seekRevision: Long,
    positionSec: Double,
    playing: Boolean,
    lowMotion: Boolean,
    readPositionSec: (() -> Double?)?,
    lyricOffsetSec: Double = 0.0,
): LyricClock {
    // 微调即使小于防抖阈值也要立即生效，暂停时也从新位置绘制。
    val clock = remember(timeline, trackId, seekRevision, lyricOffsetSec) {
        LyricClock(timeline, positionSec, lyricOffsetSec)
    }
    if (playing && !lowMotion && readPositionSec != null) {
        val fallback by rememberUpdatedState(positionSec)
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        val readCurrent by rememberUpdatedState(readPositionSec)
        LaunchedEffect(clock, lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                // 恢复时立即读取播放器位置，避免短暂显示离开前的歌词。
                clock.update(readCurrent() ?: fallback, playing = false)
                while (true) withFrameNanos {
                    clock.update(readCurrent() ?: fallback, playing = true)
                }
            }
        }
    } else {
        LaunchedEffect(clock, positionSec, playing) { clock.update(positionSec, playing) }
    }
    return clock
}
