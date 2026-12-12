package com.nckik.music.ui.components

import android.os.Build
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.ResolvedTextDirection
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nckik.music.core.Lyrics
import com.nckik.music.data.LyricLine
import com.nckik.music.ui.theme.LocalNckikTheme
import kotlin.math.abs
import kotlin.math.roundToLong

private data class LyricSlot(val lineIndex: Int, val gap: Lyrics.Gap? = null)

// 只在点击时读取坐标，滚动时更新引用无需触发重组。
private class LyricCoordinates {
    var coordinates: LayoutCoordinates? = null
}

internal fun isLyricTapAllowed(
    tapYInStreamPx: Float,
    streamHeightPx: Float,
    topBlockedPx: Float,
    bottomBlockedPx: Float,
): Boolean {
    if (streamHeightPx <= 0f) return false
    val safeTop = topBlockedPx.coerceAtLeast(0f)
    val safeBottom = (streamHeightPx - bottomBlockedPx.coerceAtLeast(0f)).coerceAtLeast(0f)
    return safeTop < safeBottom && tapYInStreamPx >= safeTop && tapYInStreamPx <= safeBottom
}

internal fun computeLyricScrollDelta(
    item: LazyListItemInfo,
    visibleItems: List<LazyListItemInfo>,
    anchorOffset: Float,
    gapHeightPx: Int,
    isGap: (Int) -> Boolean,
): Float {
    // 活跃间奏一定是目标，因此目标上方的间奏都会收起。
    val collapsingHeight = visibleItems.sumOf {
        if (it.index < item.index && isGap(it.index)) it.size else 0
    }
    val targetHeight = if (isGap(item.index)) gapHeightPx else item.size
    return item.offset - collapsingHeight + targetHeight / 2f - anchorOffset
}

private val interludeEnter = expandVertically(
    animationSpec = tween(340, easing = FastOutSlowInEasing),
    expandFrom = Alignment.CenterVertically,
) + fadeIn(tween(260, easing = FastOutSlowInEasing)) + scaleIn(
    animationSpec = tween(320, easing = FastOutSlowInEasing),
    initialScale = .88f,
    transformOrigin = TransformOrigin(0f, .5f),
)

private val interludeExit = shrinkVertically(
    animationSpec = tween(320, easing = FastOutSlowInEasing),
    shrinkTowards = Alignment.CenterVertically,
) + fadeOut(tween(220, easing = FastOutSlowInEasing)) + scaleOut(
    animationSpec = tween(260, easing = FastOutSlowInEasing),
    targetScale = .88f,
    transformOrigin = TransformOrigin(0f, .5f),
)

@Composable
fun LyricsStream(
    lines: List<LyricLine>,
    positionSec: Double,
    clipStartSec: Double,
    durationSec: Double,
    ink: Color,
    lowMotion: Boolean,
    onSeek: (Long) -> Unit,
    headerClearance: Dp,
    dockClearance: Dp,
    topFeather: Dp,
    bottomFeather: Dp,
    modifier: Modifier = Modifier,
    onMatchOnlineLyrics: (() -> Unit)? = null,
    playing: Boolean = false,
    readPositionSec: (() -> Double?)? = null,
    topBlockedHeight: Dp = 0.dp,
    bottomBlockedHeight: Dp = 0.dp,
) {
    if (lines.isEmpty()) {
        Box(
            modifier.padding(horizontal = 24.dp).padding(top = headerClearance, bottom = dockClearance),
            contentAlignment = Alignment.Center,
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("暂无歌词", color = ink.copy(alpha = .78f))
                if (onMatchOnlineLyrics != null) {
                    GlassOutlinedButton(onClick = onMatchOnlineLyrics) {
                        Text("在线配词", color = ink)
                    }
                }
            }
        }
        return
    }

    val tokens = LocalNckikTheme.current
    val active = remember(lines, positionSec) { Lyrics.findActiveLyricIndex(lines, positionSec) }
    val slots = remember(lines, clipStartSec) {
        buildList {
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
    }
    val lineSlots = remember(slots) { slots.indices.filter { slots[it].gap == null } }
    val gapSlots = remember(slots) { slots.indices.filter { slots[it].gap != null } }
    // 直接用空档的实际边界判定，保留核心算法给普通歌词的 40 毫秒提前量。
    val activeGap = gapSlots.lastOrNull { slot ->
        val gap = checkNotNull(slots[slot].gap)
        positionSec >= gap.from && positionSec < gap.to
    }
    val target = activeGap ?: lineSlots[active.coerceAtLeast(0)]
    val focusLine = slots[target].lineIndex
    val lyricStyle = MaterialTheme.typography.headlineSmall.copy(
        fontSize = 28.sp * tokens.fontScale,
        lineHeight = 32.sp * tokens.fontScale,
        fontWeight = FontWeight.Bold,
        textAlign = TextAlign.Start,
    )
    val translationStyle = MaterialTheme.typography.bodyMedium.copy(
        fontSize = 16.sp * tokens.fontScale,
        lineHeight = 21.sp * tokens.fontScale,
    )

    val stream = remember { LyricCoordinates() }
    val topBlockedPx by rememberUpdatedState(with(LocalDensity.current) { topBlockedHeight.toPx() })
    val bottomBlockedPx by rememberUpdatedState(with(LocalDensity.current) { bottomBlockedHeight.toPx() })
    BoxWithConstraints(modifier.onGloballyPositioned { stream.coordinates = it }) {
        val gapHeight = with(LocalDensity.current) { lyricStyle.lineHeight.toDp() }
        val gapHeightPx = with(LocalDensity.current) { gapHeight.roundToPx() }
        // 首尾歌词也能滚到阅读位置，控制栏淡出时保持阅读位置不动。
        val readingHeight = (maxHeight - headerClearance - dockClearance).coerceAtLeast(0.dp)
        val anchor = (headerClearance + readingHeight * .42f).coerceAtMost(maxHeight)
        val topPadding = maxOf(headerClearance, anchor - gapHeight / 2)
        val bottomPadding = maxOf(dockClearance, maxHeight - anchor)
        val anchorPx = with(LocalDensity.current) { anchor.toPx() }
        // 顶部留白作为独立项，避免列表把正在收起的间奏下方歌词当成首个可见项锁住。
        val targetItem = target + 1
        val initialItem = if (target == 0) 0 else targetItem
        val listState = rememberLazyListState(initialFirstVisibleItemIndex = initialItem)
        LaunchedEffect(targetItem, lines, anchorPx, gapHeightPx, lowMotion) {
            if (listState.layoutInfo.visibleItemsInfo.none { it.index == targetItem }) {
                val jumpTo = if (target == 0) 0 else targetItem
                if (lowMotion) listState.scrollToItem(jumpTo)
                else listState.animateScrollToItem(jumpTo)
            }
            val info = listState.layoutInfo
            val item = info.visibleItemsInfo.firstOrNull { it.index == targetItem } ?: return@LaunchedEffect
            val delta = computeLyricScrollDelta(
                item, info.visibleItemsInfo, info.viewportStartOffset + anchorPx, gapHeightPx,
            ) { index -> slots.getOrNull(index - 1)?.gap != null }
            if (lowMotion) listState.scrollBy(delta)
            else listState.animateScrollBy(delta, tween(360, easing = FastOutSlowInEasing))
        }
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize()
                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                .drawWithContent {
                    drawContent()
                    if (size.height <= 0f) return@drawWithContent
                    val top = (topFeather.toPx() / size.height).coerceIn(0f, .45f)
                    val bottom = (bottomFeather.toPx() / size.height).coerceIn(0f, .95f - top)
                    val verticalAlphaMask = Brush.verticalGradient(
                        0f to Color.Transparent,
                        top * .25f to Color.Black.copy(alpha = .05f),
                        top * .65f to Color.Black.copy(alpha = .62f),
                        top to Color.Black,
                        (1f - bottom) to Color.Black,
                        (1f - bottom * .65f) to Color.Black.copy(alpha = .62f),
                        (1f - bottom * .25f) to Color.Black.copy(alpha = .05f),
                        1f to Color.Transparent,
                    )
                    drawRect(verticalAlphaMask, blendMode = BlendMode.DstIn)
                },
            contentPadding = PaddingValues(start = 24.dp, end = 24.dp, bottom = bottomPadding),
            horizontalAlignment = Alignment.Start,
        ) {
            item(key = "topPadding") { Spacer(Modifier.height(topPadding)) }
            items(slots.size, key = { slot ->
                val row = slots[slot]
                if (row.gap == null) "line:${row.lineIndex}" else "gap:${row.lineIndex}"
            }) { slot ->
                val row = slots[slot]
                val gap = row.gap
                if (gap != null) {
                    val gapActive = slot == activeGap
                    AnimatedVisibility(
                        visible = gapActive,
                        enter = if (lowMotion) EnterTransition.None else interludeEnter,
                        exit = if (lowMotion) ExitTransition.None else interludeExit,
                    ) {
                        Box(Modifier.fillMaxWidth().height(gapHeight), contentAlignment = Alignment.CenterStart) {
                            LyricInterlude(gap, gapActive, positionSec, playing, readPositionSec, lowMotion, ink, lyricStyle)
                        }
                    }
                    return@items
                }
                val index = row.lineIndex
                val line = lines[index]
                val selected = activeGap == null && index == active
                val distance = abs(index - focusLine).coerceAtMost(4)
                val inactiveAlpha = .42f - (distance - 1).coerceAtLeast(0) * .06f
                val targetAlpha = if (selected) 1f else inactiveAlpha
                val targetScale = if (selected) 1f else .90f
                val scale = if (lowMotion) targetScale else animateFloatAsState(
                    targetScale, spring(dampingRatio = .86f, stiffness = Spring.StiffnessMediumLow), label = "歌词缩放",
                ).value
                val opacity = if (lowMotion) targetAlpha else animateFloatAsState(
                    targetAlpha, tween(340, easing = FastOutSlowInEasing), label = "歌词透明度",
                ).value
                val lift = if (lowMotion) 0.dp else animateDpAsState(
                    if (selected) (-2).dp else 0.dp, tween(360, easing = FastOutSlowInEasing), label = "歌词位移",
                ).value
                val targetHighlight = if (selected) 1f else 0f
                val highlight = if (lowMotion) targetHighlight else animateFloatAsState(
                    targetHighlight, tween(340, easing = FastOutSlowInEasing), label = "逐字高亮透明度",
                ).value
                val blur = if (Build.VERSION.SDK_INT >= 31 && tokens.blurScale > 0f) {
                    val targetBlur = if (selected) 0.dp else
                        (.55f + (distance - 1).coerceAtLeast(0) * .65f).dp * tokens.blurScale
                    val radius = if (lowMotion) targetBlur else animateDpAsState(
                        targetBlur, tween(360, easing = FastOutSlowInEasing), label = "歌词模糊",
                    ).value
                    Modifier.blur(radius, BlurredEdgeTreatment.Unbounded)
                } else Modifier
                val nextTime = lines.getOrNull(index + 1)?.t ?: (clipStartSec + durationSec)
                val rowLayout = remember { LyricCoordinates() }
                val seekToLine by rememberUpdatedState {
                    onSeek(((line.t - clipStartSec) * 1000).roundToLong().coerceAtLeast(0))
                }
                Column(
                    Modifier.fillMaxWidth()
                        .onGloballyPositioned { rowLayout.coordinates = it }
                        .pointerInput(Unit) {
                            detectTapGestures(onTap = { localOffset ->
                                val streamCoords = stream.coordinates ?: return@detectTapGestures
                                val rowCoords = rowLayout.coordinates ?: return@detectTapGestures
                                if (!streamCoords.isAttached || !rowCoords.isAttached) return@detectTapGestures
                                val tapY = streamCoords.localPositionOf(rowCoords, localOffset).y
                                val streamHeightPx = streamCoords.size.height.toFloat()
                                if (isLyricTapAllowed(tapY, streamHeightPx, topBlockedPx, bottomBlockedPx)) {
                                    seekToLine()
                                }
                            })
                        }
                        .semantics(mergeDescendants = true) {
                            onClick(label = "跳到此句") {
                                seekToLine()
                                true
                            }
                        }
                        .padding(vertical = 13.dp)
                        .graphicsLayer {
                            transformOrigin = TransformOrigin(0f, .5f)
                            scaleX = scale
                            scaleY = scale
                            alpha = opacity
                            translationY = lift.toPx()
                        }
                        .then(blur),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (selected || highlight > .001f) {
                        ActiveLyric(line, positionSec, nextTime, lowMotion, ink, lyricStyle, highlight)
                    } else {
                        Text(line.text, color = ink.copy(alpha = .76f), style = lyricStyle)
                    }
                    line.tr?.takeIf(String::isNotBlank)?.let { translation ->
                        Text(
                            translation,
                            color = ink.copy(alpha = .78f),
                            style = translationStyle,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LyricInterlude(
    gap: Lyrics.Gap,
    active: Boolean,
    positionSec: Double,
    playing: Boolean,
    readPositionSec: (() -> Double?)?,
    lowMotion: Boolean,
    ink: Color,
    style: TextStyle,
) {
    var lastPosition by remember(gap) { mutableDoubleStateOf(gap.from) }
    var lastBreath by remember(gap) { mutableStateOf<Float?>(null) }
    val position = if (active && playing && readPositionSec != null) {
        var framePosition by remember(gap, readPositionSec) { mutableStateOf<Double?>(null) }
        LaunchedEffect(gap, readPositionSec) {
            while (true) withFrameNanos {
                // 跳转时逐帧时钟可能先于界面状态越界，保留上一帧进度。
                val time = readPositionSec()
                if (time == null || (time >= gap.from && time < gap.to)) framePosition = time
            }
        }
        framePosition ?: positionSec
    } else if (active) positionSec else lastPosition
    val progress = Lyrics.computeGapProgress(position, gap.from, gap.to)
    val fill = (progress.percent / 100).toFloat()
    val breath = if (!active) lastBreath else if (playing && !lowMotion) {
        val transition = rememberInfiniteTransition(label = "间奏呼吸")
        transition.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = tween(2000, easing = CubicBezierEasing(.37f, 0f, .63f, 1f)),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "间奏呼吸相位",
        ).value
    } else null
    if (active) SideEffect {
        // 退场时冻结最后显示的进度和呼吸相位，仅由外层过渡控制淡出与收起。
        lastPosition = position
        lastBreath = breath
    }
    Box(Modifier.graphicsLayer { alpha = progress.opacity.toFloat() }) {
        Box(Modifier.graphicsLayer {
            transformOrigin = TransformOrigin(0f, .5f)
            alpha = breath?.let { .35f + .65f * it } ?: 1f
            val scale = breath?.let { .88f + .26f * it } ?: 1f
            scaleX = scale
            scaleY = scale
        }) {
            Text(
                "…", color = ink.copy(alpha = .32f), style = style,
                modifier = Modifier.drawWithContent {
                    clipRect(left = size.width * fill) { this@drawWithContent.drawContent() }
                },
            )
            Text(
                "…", color = ink, style = style,
                modifier = Modifier.clearAndSetSemantics { }.drawWithContent {
                    clipRect(right = size.width * fill) {
                        this@drawWithContent.drawContent()
                    }
                },
            )
        }
    }
}

@Composable
private fun ActiveLyric(
    line: LyricLine,
    position: Double,
    nextTime: Double,
    lowMotion: Boolean,
    ink: Color,
    style: TextStyle,
    highlight: Float,
) {
    val chars = line.chars
    val charOffsets = remember(line) {
        if (chars != null && chars.joinToString("") { it.c } == line.text) {
            chars.runningFold(0) { offset, char -> offset + char.c.length }
        } else emptyList()
    }
    val progress = when {
        lowMotion -> line.text.length.toFloat()
        chars.isNullOrEmpty() -> {
            val span = (nextTime - line.t).coerceAtLeast(.1)
            (((position - line.t) / span).coerceIn(0.0, 1.0) * line.text.length).toFloat()
        }
        charOffsets.isEmpty() -> (Lyrics.computeLineProgress(chars, position) * line.text.length / 100).toFloat()
        else -> {
            val active = Lyrics.findActiveLyricChar(chars, position)
            val index = active.chIdx.coerceIn(0, chars.size)
            val start = charOffsets[index]
            val end = charOffsets.getOrElse(index + 1) { start }
            (start + (end - start) * active.frac).toFloat()
        }
    }
    val wipe by animateFloatAsState(progress, tween(if (lowMotion) 0 else 85, easing = LinearEasing), label = "歌词进度")
    var layout by remember(line.text) { mutableStateOf<TextLayoutResult?>(null) }
    Box {
        Text(line.text, color = ink.copy(alpha = .76f), style = style, textAlign = TextAlign.Start)
        Text(
            line.text,
            color = ink,
            style = style,
            textAlign = TextAlign.Start,
            onTextLayout = { layout = it },
            modifier = Modifier.clearAndSetSemantics { }.graphicsLayer { alpha = highlight }.drawWithContent {
                val result = layout ?: return@drawWithContent
                val offset = wipe.toInt().coerceIn(0, line.text.length)
                if (offset >= line.text.length) {
                    drawContent()
                    return@drawWithContent
                }
                if (offset > 0) clipPath(result.getPathForRange(0, offset)) { this@drawWithContent.drawContent() }
                val fraction = (wipe - offset).coerceIn(0f, 1f)
                if (fraction > 0f) {
                    val bounds = result.getBoundingBox(offset)
                    val distance = bounds.width * fraction
                    val rtl = result.getBidiRunDirection(offset) == ResolvedTextDirection.Rtl
                    val left = if (rtl) bounds.right - distance else bounds.left
                    val right = if (rtl) bounds.right else bounds.left + distance
                    clipRect(left, bounds.top, right, bounds.bottom) { this@drawWithContent.drawContent() }
                }
            },
        )
    }
}
