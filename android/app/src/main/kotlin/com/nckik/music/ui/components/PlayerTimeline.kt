package com.nckik.music.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.runtime.collectAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.unit.dp
import com.nckik.music.audio.PlaybackUiState
import com.nckik.music.audio.RhythmFrame
import com.nckik.music.data.LocalTrack
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikMotion
import com.nckik.music.ui.theme.NckikSpacing
import kotlin.math.abs
import kotlin.math.roundToLong
import kotlinx.coroutines.delay

@Composable
fun PlayerTimeline(
    playback: PlaybackUiState,
    track: LocalTrack,
    ink: Color,
    rhythmFrame: () -> RhythmFrame,
    lowMotion: Boolean,
    onSeek: (Long) -> Unit,
    onInteraction: () -> Unit,
) {
    val config = LocalNckikTheme.current.customTheme.rhythm
    val showSpectrum = config.enabled && config.effects.bars && !lowMotion
    val loop by com.nckik.music.audio.PlaybackService.practice.collectAsState()
    val duration = playback.durationSec.takeIf { it.isFinite() && it > 0.0 } ?: 0.0
    val position = playback.positionSec.takeIf { it.isFinite() }?.coerceIn(0.0, duration) ?: 0.0
    val played = if (duration > 0.0) (position / duration).toFloat() else 0f
    var scrub by remember(track.id, duration) { mutableStateOf<Float?>(null) }
    // 等待播放器确认新位置，避免松手后短暂显示跳转前的进度。
    var pending by remember(track.id, duration) { mutableStateOf<Float?>(null) }
    LaunchedEffect(pending) {
        if (pending != null) {
            delay(1000)
            pending = null
        }
    }
    val confirmed = pending?.let { abs(played - it) * duration < .6 } == true
    LaunchedEffect(confirmed) { if (confirmed) pending = null }
    var showRemaining by rememberSaveable { mutableStateOf(true) }
    val haptic by rememberUpdatedState(LocalHapticFeedback.current)
    val interact by rememberUpdatedState(onInteraction)
    val seekTo by rememberUpdatedState<(Float) -> Unit> { fraction ->
        pending = fraction.coerceIn(0f, 1f)
        onSeek((fraction.coerceIn(0f, 1f) * duration * 1000).roundToLong())
    }
    val preview = scrub ?: pending
    val smoothPlayed = key(track.id) {
        animateFloatAsState(
            preview ?: played,
            if (lowMotion || preview != null || !playback.isPlaying) snap()
            else tween(NckikMotion.PressDurationMs, easing = LinearEasing),
            label = "播放进度",
        )
    }
    val touch by animateFloatAsState(
        if (scrub == null) 0f else 1f,
        animationSpec = when {
            lowMotion -> snap()
            scrub != null -> tween(NckikMotion.PressDurationMs)
            else -> NckikMotion.ReboundSpring
        }, label = "拖动进度",
    )
    val emphasis = touch.coerceIn(0f, 1f)
    val scrubModifier = if (duration > 0.0) {
        Modifier
            .semantics {
                contentDescription = "播放进度"
                progressBarRangeInfo = ProgressBarRangeInfo(preview ?: played, 0f..1f)
                setProgress { fraction ->
                    seekTo(fraction)
                    true
                }
            }
            .onKeyEvent { event ->
                val direction = when (event.key) {
                    Key.DirectionLeft -> -1
                    Key.DirectionRight -> 1
                    else -> 0
                }
                if (event.type != KeyEventType.KeyDown || direction == 0) false
                else {
                    seekTo(played + (direction * 5.0 / duration).toFloat())
                    true
                }
            }
            .focusable()
            .pointerInput(track.id, duration) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    down.consume()
                    fun fractionAt(x: Float) = (x / size.width.coerceAtLeast(1)).coerceIn(0f, 1f)
                    try {
                        scrub = fractionAt(down.position.x)
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        interact()
                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            if (change.isConsumed && !change.pressed) break
                            change.consume()
                            val fraction = fractionAt(change.position.x)
                            if (!change.pressed) {
                                seekTo(fraction)
                                break
                            }
                            scrub = fraction
                        }
                    } finally {
                        scrub = null
                    }
                }
            }
    } else Modifier

    Column(Modifier.fillMaxWidth().padding(top = NckikSpacing.xxs)) {
        Column(Modifier.fillMaxWidth().then(scrubModifier)) {
            if (showSpectrum) {
                ProgressBarSpectrum(rhythmFrame, config, playback.isPlaying, lowMotion, ink)
            }
            Canvas(Modifier.fillMaxWidth().height(if (showSpectrum) 24.dp else 48.dp)) {
                val fraction = preview ?: smoothPlayed.value
                val centerY = if (showSpectrum) 6.dp.toPx() else size.height / 2 + 2.dp.toPx()
                val height = (4f + 5f * emphasis).dp.toPx()
                val top = centerY - height / 2
                val radius = CornerRadius(height / 2)
                val filledWidth = size.width * fraction
                drawRoundRect(ink.copy(alpha = .24f), Offset(0f, top), Size(size.width, height), radius)
                if (filledWidth > 0f) {
                    drawRoundRect(ink.copy(alpha = .84f + .16f * emphasis), Offset(0f, top), Size(filledWidth, height), radius)
                }
                if (duration > 0) listOfNotNull(loop.a, loop.b).forEach {
                    val x = size.width * (it / (duration * 1000)).toFloat()
                    drawLine(ink, Offset(x, top - 4.dp.toPx()), Offset(x, top + height + 4.dp.toPx()), 2.dp.toPx())
                }
                val thumbRadius = ((2f + 5f * emphasis).dp.toPx()).coerceAtMost(size.width / 2)
                val thumbX = filledWidth.coerceIn(thumbRadius, size.width - thumbRadius)
                drawCircle(ink, thumbRadius, Offset(thumbX, centerY))
            }
        }
        val shownPosition = preview?.let { it * duration } ?: position
        val timeStyle = MaterialTheme.typography.labelMedium.copy( fontFeatureSettings = "tnum")
        val timeInk = ink.copy(alpha = .68f + .32f * emphasis)
        // 保留进度条的触摸高度，让时间贴近轨道下缘。
        Row(Modifier.fillMaxWidth().offset(y = if (showSpectrum) (-17).dp else (-21).dp),
            verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                Text(timeLabel(shownPosition), style = timeStyle, color = timeInk, maxLines = 1)
            }
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                Text(
                    if (showRemaining) "-${timeLabel(duration - shownPosition)}" else timeLabel(duration),
                    modifier = Modifier.widthIn(min = 48.dp).clickable(
                        role = Role.Button,
                        onClickLabel = if (showRemaining) "显示总时长" else "显示剩余时间",
                    ) {
                        onInteraction()
                        showRemaining = !showRemaining
                    }.padding(vertical = NckikSpacing.xxs),
                    textAlign = TextAlign.End,
                    color = timeInk,
                    style = timeStyle,
                    maxLines = 1,
                )
            }
        }
    }
}

private fun timeLabel(seconds: Double): String {
    val total = seconds.toLong().coerceAtLeast(0L)
    val minutes = total / 60
    val remainder = (total % 60).toString().padStart(2, '0')
    return if (minutes < 60) "$minutes:$remainder"
    else "${minutes / 60}:${(minutes % 60).toString().padStart(2, '0')}:$remainder"
}
