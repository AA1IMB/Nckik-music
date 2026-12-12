package com.nckik.music.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nckik.music.audio.RhythmFrame
import com.nckik.music.core.RhythmConfig
import com.nckik.music.ui.theme.LocalNckikTheme

@Composable
fun RhythmBackdrop(
    frame: () -> RhythmFrame,
    config: RhythmConfig,
    isPlaying: Boolean,
    lowMotion: Boolean,
    accent: Color,
    coverCenterY: Dp,
    modifier: Modifier = Modifier,
) {
    if (!config.enabled || lowMotion || !isPlaying || !config.effects.ambient) return
    val levels = remember(config) { SmoothedPulse(config) }
    Canvas(modifier) {
        levels.update(frame())
        val pulse = levels.pulse
        if (pulse > 0f && size.minDimension > 0f) {
            val origin = Offset(center.x, coverCenterY.toPx())
            val radius = size.minDimension * (0.52f + pulse * 0.34f)
            drawCircle(
                Brush.radialGradient(
                    0f to accent.copy(alpha = pulse * 0.38f),
                    .55f to accent.copy(alpha = pulse * .11f),
                    1f to accent.copy(alpha = 0f),
                    center = origin,
                    radius = radius,
                ),
                radius = radius,
                center = origin,
            )
        }
    }
}

@Composable
fun RhythmCoverHalo(
    frame: () -> RhythmFrame,
    config: RhythmConfig,
    isPlaying: Boolean,
    lowMotion: Boolean,
    coverSize: Dp,
    ambientAccent: Color,
    dark: Boolean,
    modifier: Modifier = Modifier,
) {
    if (!config.enabled || lowMotion || !isPlaying || (!config.effects.ring && !config.effects.ambient)) return
    val tokens = LocalNckikTheme.current
    val levels = remember(config) { SmoothedPulse(config) }
    Canvas(modifier) {
        levels.update(frame())
        val pulse = levels.pulse
        val edge = coverSize.toPx()
        val topLeft = center - Offset(edge / 2, edge / 2)
        if (config.effects.ambient && pulse > 0f) {
            val innerRadius = edge * (0.68f + pulse * 0.24f)
            val outerRadius = edge * (0.92f + pulse * 0.48f)
            val alpha = if (dark) 0.22f + pulse * 0.52f else 0.18f + pulse * 0.42f
            val clear = ambientAccent.copy(alpha = 0f)
            drawCircle(
                Brush.radialGradient(
                    0f to ambientAccent.copy(alpha = alpha * .56f),
                    .48f to ambientAccent.copy(alpha = alpha * .40f),
                    .76f to ambientAccent.copy(alpha = alpha * .12f),
                    1f to clear,
                    center = center,
                    radius = outerRadius,
                ),
                radius = outerRadius,
            )
            drawCircle(
                Brush.radialGradient(
                    .42f to ambientAccent.copy(alpha = alpha),
                    .72f to ambientAccent.copy(alpha = alpha * .66f),
                    1f to clear,
                    center = center,
                    radius = innerRadius,
                ),
                radius = innerRadius,
            )
        }
        if (config.effects.ring && pulse > 0f) {
            val inset = (3f + pulse * 6f).dp.toPx()
            val radius = CornerRadius(tokens.coverRadiusDp.toPx() + inset)
            val outlineSize = Size(edge + inset * 2, edge + inset * 2)
            val outlineStart = topLeft - Offset(inset, inset)
            drawRoundRect(
                tokens.ac.copy(alpha = pulse * .52f),
                topLeft = outlineStart,
                size = outlineSize,
                cornerRadius = radius,
                style = Stroke((1.25f + pulse).dp.toPx()),
            )
        }
    }
}

@Composable
fun ProgressBarSpectrum(
    frame: () -> RhythmFrame,
    config: RhythmConfig,
    isPlaying: Boolean,
    lowMotion: Boolean,
    tint: Color,
) {
    if (!config.enabled || !config.effects.bars || lowMotion) return
    val bands = remember { FloatArray(RhythmFrame.BAND_COUNT) }
    val decay = (1f - config.smoothing.toFloat()).coerceIn(.12f, .55f)
    val pauseScale by animateFloatAsState(
        if (isPlaying) 1f else 0f,
        tween(if (isPlaying) 80 else (150 / decay).toInt().coerceAtMost(600)),
        label = "频谱收起",
    )
    val lastFrame = remember(config) { arrayOfNulls<RhythmFrame>(1) }
    Canvas(Modifier.fillMaxWidth().height(32.dp)) {
        val current = frame()
        if (isPlaying && lastFrame[0] !== current) {
            lastFrame[0] = current
            for (index in bands.indices) {
                val target = current.bandAt(index)
                val response = if (target > bands[index]) .65f else decay
                bands[index] += (target - bands[index]) * response
            }
        }
        if (pauseScale <= 0f) {
            bands.fill(0f)
            lastFrame[0] = null
        }
        val step = size.width / bands.size
        val barWidth = (step * .45f).coerceAtMost(3.dp.toPx())
        val gain = config.barScale.toFloat() * config.intensity.toFloat()
        val ink = tint.copy(alpha = config.barOpacity.toFloat())
        for (index in bands.indices) {
            val height = (28.dp.toPx() * bands[index] * gain).coerceAtMost(size.height) * pauseScale
            if (height < 1f) continue
            drawRoundRect(
                ink,
                topLeft = Offset(step * (index + .5f) - barWidth / 2, size.height - height),
                size = Size(barWidth, height),
                cornerRadius = CornerRadius(barWidth / 2),
            )
        }
    }
}

private class SmoothedPulse(private val config: RhythmConfig) {
    private var lastFrame: RhythmFrame? = null
    private var slowAvg = 0f
    var pulse = 0f
        private set

    fun update(frame: RhythmFrame) {
        if (frame === lastFrame) return
        lastFrame = frame
        val energy = (frame.rms * .36f + frame.bass * .64f).coerceIn(0f, 1f)
        val boost = (energy - slowAvg).coerceAtLeast(0f) * 2.2f
        slowAvg += (energy - slowAvg) * .08f
        val envelope = (energy + boost).coerceIn(0f, 1f)
        val target = (envelope * config.intensity.toFloat()).coerceIn(0f, 1f)
        val response = if (target > pulse) .65f else (1f - config.smoothing.toFloat()).coerceIn(.12f, .55f)
        pulse += (target - pulse) * response
    }
}
