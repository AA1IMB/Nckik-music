package com.nckik.music.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.IntrinsicMeasurable
import androidx.compose.ui.layout.IntrinsicMeasureScope
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasurePolicy
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

internal data class MarqueeMetrics(
    val contentWidthPx: Int = 0,
    val viewportWidthPx: Int = 0,
    val gapPx: Int = 0,
    val shouldScroll: Boolean = false,
) {
    val cycleDistancePx: Int
        get() = computeMarqueeCycleDistancePx(contentWidthPx, gapPx)

    companion object {
        val Empty = MarqueeMetrics()
    }
}

internal fun computeEffectiveMarqueeGapPx(preferredGapPx: Int, viewportWidthPx: Int): Int {
    if (viewportWidthPx <= 0 || preferredGapPx <= 0) return 0
    return minOf(preferredGapPx, (viewportWidthPx / 2).coerceAtLeast(1))
}

internal fun computeMarqueeCycleDistancePx(contentWidthPx: Int, gapPx: Int): Int {
    if (contentWidthPx <= 0) return 0
    return contentWidthPx + gapPx.coerceAtLeast(0)
}

internal fun computeMarqueeDurationMs(cycleDistancePx: Int, velocityPxPerSec: Float): Int {
    if (cycleDistancePx <= 0 || !velocityPxPerSec.isFinite() || velocityPxPerSec <= 0f) return 0
    return ((cycleDistancePx / velocityPxPerSec) * 1000f).roundToInt().coerceAtLeast(1)
}

internal fun computeStartEdgeFadeFraction(
    offsetPx: Float,
    cycleDistancePx: Float,
    fadeWidthPx: Float,
): Float {
    if (!offsetPx.isFinite() || !cycleDistancePx.isFinite() || !fadeWidthPx.isFinite()) return 0f
    if (fadeWidthPx <= 0f || cycleDistancePx <= 0f) return 0f
    val clamped = offsetPx.coerceIn(0f, cycleDistancePx)
    val rampIn = (clamped / fadeWidthPx).coerceIn(0f, 1f)
    val rampOut = ((cycleDistancePx - clamped) / fadeWidthPx).coerceIn(0f, 1f)
    return minOf(rampIn, rampOut)
}

/**
 * 依据 Unicode 首个强方向字符（UAX #9 P2/P3）确定超长单行文本的阅读与滚动方向，
 * 无强方向字符时回退至界面 [layoutRtl]。
 */
internal fun resolveMarqueeScrollRtl(text: String, layoutRtl: Boolean): Boolean {
    var i = 0
    while (i < text.length) {
        val cp = Character.codePointAt(text, i)
        when (Character.getDirectionality(cp)) {
            Character.DIRECTIONALITY_LEFT_TO_RIGHT -> return false
            Character.DIRECTIONALITY_RIGHT_TO_LEFT,
            Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC -> return true
        }
        i += Character.charCount(cp)
    }
    return layoutRtl
}

/**
 * 单行跑马灯文本：
 * - 未超出容器宽度时零开销静态绘制，起始边缘无任何渐变遮罩，确保与专辑封面严格对齐。
 * - 超出容器宽度且 [enabled] 为 true 时：
 *   - [running] 为 true 时先在起始位置停顿 [initialDelayMillis]，再以 [velocity] 平滑无缝循环滚动；
 *   - [running] 临时变为 false（如轻拖歌词页、打开弹窗）时保留当前偏移并暂停协程，恢复后平滑续播无跳变；
 *   - [resetToStart] 为 true（如舞台完全收起离屏）或切换 [resetKey] / 文本时归零复位。
 * - [enabled] 为 false（如减弱动效模式）时直接回退为标准省略号文本。
 */
@Composable
internal fun MarqueeText(
    text: String,
    color: Color,
    fontSize: TextUnit,
    lineHeight: TextUnit,
    modifier: Modifier = Modifier,
    fontWeight: FontWeight? = null,
    enabled: Boolean = true,
    running: Boolean = true,
    resetToStart: Boolean = false,
    resetKey: Any? = null,
    velocity: Dp = 36.dp,
    initialDelayMillis: Long = 1600L,
    repeatDelayMillis: Long = 2200L,
    gap: Dp = 48.dp,
    edgeFadeWidth: Dp = 18.dp,
    centered: Boolean = false,
) {
    val singleLine = remember(text) { text.replace('\r', ' ').replace('\n', ' ') }
    if (!enabled) {
        Text(
            text = singleLine,
            textAlign = if (centered) androidx.compose.ui.text.style.TextAlign.Center else null,
            modifier = modifier,
            color = color,
            fontSize = fontSize,
            lineHeight = lineHeight,
            fontWeight = fontWeight,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        return
    }

    val density = LocalDensity.current
    val layoutRtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val scrollRtl = remember(singleLine, layoutRtl) { resolveMarqueeScrollRtl(singleLine, layoutRtl) }
    val preferredGapPx = with(density) { gap.roundToPx().coerceAtLeast(0) }
    val velocityPxPerSec = with(density) { velocity.toPx() }
    val edgeFadeWidthPx = with(density) { edgeFadeWidth.toPx().coerceAtLeast(0f) }

    var metrics by remember { mutableStateOf(MarqueeMetrics.Empty) }
    val offsetPx = remember(resetKey, singleLine) { Animatable(0f) }

    LaunchedEffect(
        resetKey,
        singleLine,
        metrics,
        running,
        resetToStart,
        velocityPxPerSec,
        initialDelayMillis,
        repeatDelayMillis,
    ) {
        if (resetToStart || !metrics.shouldScroll) {
            offsetPx.snapTo(0f)
            return@LaunchedEffect
        }
        val distance = metrics.cycleDistancePx
        val fullDurationMs = computeMarqueeDurationMs(distance, velocityPxPerSec)
        if (distance <= 0 || fullDurationMs <= 0) {
            offsetPx.snapTo(0f)
            return@LaunchedEffect
        }
        val distanceFloat = distance.toFloat()
        if (!running) {
            if (offsetPx.value > distanceFloat) offsetPx.snapTo(distanceFloat)
            return@LaunchedEffect
        }
        val current = offsetPx.value.coerceIn(0f, distanceFloat)
        if (current <= .5f) {
            offsetPx.snapTo(0f)
            delay(initialDelayMillis.coerceAtLeast(0L))
        } else {
            // 临时暂停恢复后按恒定速度续播完当前剩余周期，避免重新等待或瞬间回跳。
            val remaining = (distanceFloat - current).coerceAtLeast(0f)
            val remainingMs = computeMarqueeDurationMs(remaining.roundToInt(), velocityPxPerSec)
            if (remainingMs > 0) {
                offsetPx.animateTo(
                    targetValue = distanceFloat,
                    animationSpec = tween(durationMillis = remainingMs, easing = LinearEasing),
                )
            }
            offsetPx.snapTo(0f)
            delay(repeatDelayMillis.coerceAtLeast(0L))
        }
        while (true) {
            offsetPx.animateTo(
                targetValue = distanceFloat,
                animationSpec = tween(durationMillis = fullDurationMs, easing = LinearEasing),
            )
            offsetPx.snapTo(0f)
            delay(repeatDelayMillis.coerceAtLeast(0L))
        }
    }

    val measurePolicy = remember(preferredGapPx, scrollRtl, offsetPx, centered) {
        object : MeasurePolicy {
            override fun MeasureScope.measure(
                measurables: List<Measurable>,
                constraints: Constraints,
            ): MeasureResult {
                val unconstrained = Constraints(
                    minWidth = 0,
                    maxWidth = Constraints.Infinity,
                    minHeight = 0,
                    maxHeight = constraints.maxHeight,
                )
                val primary = measurables[0].measure(unconstrained)
                val viewportWidth = if (constraints.hasBoundedWidth) constraints.maxWidth else primary.width
                val contentWidth = primary.width
                val shouldScroll = viewportWidth > 0 && contentWidth > viewportWidth
                val effectiveGapPx = if (shouldScroll) {
                    computeEffectiveMarqueeGapPx(preferredGapPx, viewportWidth)
                } else {
                    0
                }
                val next = MarqueeMetrics(
                    contentWidthPx = contentWidth,
                    viewportWidthPx = viewportWidth,
                    gapPx = effectiveGapPx,
                    shouldScroll = shouldScroll,
                )
                if (Snapshot.withoutReadObservation { metrics } != next) {
                    metrics = next
                }
                val copy = if (shouldScroll) measurables[1].measure(unconstrained) else null
                val layoutWidth = viewportWidth.coerceIn(constraints.minWidth, constraints.maxWidth)
                val layoutHeight = primary.height.coerceIn(constraints.minHeight, constraints.maxHeight)
                val cycleDistance = next.cycleDistancePx.toFloat()
                return layout(layoutWidth, layoutHeight) {
                    if (!shouldScroll) {
                        primary.placeRelative(if (centered) (layoutWidth - contentWidth) / 2 else 0, 0)
                    } else if (!scrollRtl) {
                        primary.placeWithLayer(0, 0) {
                            translationX = -offsetPx.value.coerceIn(0f, cycleDistance)
                        }
                        copy?.placeWithLayer(0, 0) {
                            translationX = cycleDistance - offsetPx.value.coerceIn(0f, cycleDistance)
                        }
                    } else {
                        val rightAlignedX = layoutWidth - contentWidth
                        primary.placeWithLayer(rightAlignedX, 0) {
                            translationX = offsetPx.value.coerceIn(0f, cycleDistance)
                        }
                        copy?.placeWithLayer(rightAlignedX, 0) {
                            translationX = -(cycleDistance - offsetPx.value.coerceIn(0f, cycleDistance))
                        }
                    }
                }
            }

            override fun IntrinsicMeasureScope.minIntrinsicWidth(
                measurables: List<IntrinsicMeasurable>,
                height: Int,
            ): Int = 0

            override fun IntrinsicMeasureScope.maxIntrinsicWidth(
                measurables: List<IntrinsicMeasurable>,
                height: Int,
            ): Int = measurables[0].maxIntrinsicWidth(height)

            override fun IntrinsicMeasureScope.minIntrinsicHeight(
                measurables: List<IntrinsicMeasurable>,
                width: Int,
            ): Int = measurables[0].minIntrinsicHeight(Constraints.Infinity)

            override fun IntrinsicMeasureScope.maxIntrinsicHeight(
                measurables: List<IntrinsicMeasurable>,
                width: Int,
            ): Int = measurables[0].maxIntrinsicHeight(Constraints.Infinity)
        }
    }

    Layout(
        content = {
            Text(
                text = singleLine,
                color = color,
                fontSize = fontSize,
                lineHeight = lineHeight,
                fontWeight = fontWeight,
                maxLines = 1,
                softWrap = false,
            )
            Text(
                text = singleLine,
                modifier = Modifier.clearAndSetSemantics {},
                color = color,
                fontSize = fontSize,
                lineHeight = lineHeight,
                fontWeight = fontWeight,
                maxLines = 1,
                softWrap = false,
            )
        },
        modifier = modifier
            .clipToBounds()
            .graphicsLayer {
                compositingStrategy = if (metrics.shouldScroll) {
                    CompositingStrategy.Offscreen
                } else {
                    CompositingStrategy.Auto
                }
            }
            .drawWithContent {
                drawContent()
                if (!metrics.shouldScroll) return@drawWithContent
                val cycle = metrics.cycleDistancePx.toFloat()
                if (cycle <= 0f) return@drawWithContent
                val fadePx = edgeFadeWidthPx.coerceAtMost(size.width * .25f)
                if (fadePx <= 0f) return@drawWithContent
                val startFade = computeStartEdgeFadeFraction(
                    offsetPx = offsetPx.value.coerceIn(0f, cycle),
                    cycleDistancePx = cycle,
                    fadeWidthPx = fadePx,
                )
                val endFade = 1f
                val leftFade = if (scrollRtl) endFade else startFade
                val rightFade = if (scrollRtl) startFade else endFade
                if (leftFade > .001f) {
                    drawRect(
                        brush = Brush.horizontalGradient(
                            0f to Color.Black.copy(alpha = 1f - leftFade),
                            1f to Color.Black,
                            startX = 0f,
                            endX = fadePx,
                        ),
                        topLeft = Offset.Zero,
                        size = Size(fadePx, size.height),
                        blendMode = BlendMode.DstIn,
                    )
                }
                if (rightFade > .001f) {
                    drawRect(
                        brush = Brush.horizontalGradient(
                            0f to Color.Black,
                            1f to Color.Black.copy(alpha = 1f - rightFade),
                            startX = size.width - fadePx,
                            endX = size.width,
                        ),
                        topLeft = Offset(size.width - fadePx, 0f),
                        size = Size(fadePx, size.height),
                        blendMode = BlendMode.DstIn,
                    )
                }
            },
        measurePolicy = measurePolicy,
    )
}
