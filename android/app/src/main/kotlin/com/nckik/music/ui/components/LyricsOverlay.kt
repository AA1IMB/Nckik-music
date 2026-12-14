package com.nckik.music.ui.components

import android.os.Build
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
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
import androidx.compose.foundation.interaction.DragInteraction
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
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.TileMode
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
import com.nckik.music.ui.theme.NckikMotion
import com.nckik.music.ui.theme.NckikSpacing
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first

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

internal fun lyricUnsungAlpha(
    highlight: Float,
    rowOpacity: Float = 1f,
    inactiveAlpha: Float = 0.64f,
): Float {
    val h = highlight.coerceIn(0f, 1f)
    // 让最终屏幕亮度（unsungAlpha * rowOpacity）沿 [0.56 -> inactiveAlpha] 精确线性单调过渡，消除任意距离行下的回升或下探。
    val desiredScreenBrightness = inactiveAlpha + (0.56f - inactiveAlpha) * h
    return (desiredScreenBrightness / rowOpacity.coerceAtLeast(0.01f)).coerceIn(0f, 1f)
}

internal fun computeLyricWipeTarget(
    selected: Boolean,
    textLength: Int,
    activeProgress: Float,
    frozenProgress: Float,
): Float {
    val maxLen = textLength.coerceAtLeast(0).toFloat()
    // 离开激活态时冻结在退场瞬间的实际进度，不再强行补满整句导致未唱区域骤亮闪白。
    return if (selected) activeProgress.coerceIn(0f, maxLen) else frozenProgress.coerceIn(0f, maxLen)
}

private val interludeEnter = expandVertically(
    animationSpec = tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing),
    expandFrom = Alignment.CenterVertically,
) + fadeIn(tween(NckikMotion.MenuDurationMs, easing = FastOutSlowInEasing)) + scaleIn(
    animationSpec = tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing),
    initialScale = .88f,
    transformOrigin = TransformOrigin(0f, .5f),
)

private val interludeExit = shrinkVertically(
    animationSpec = tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing),
    shrinkTowards = Alignment.CenterVertically,
) + fadeOut(tween(NckikMotion.SelectionDurationMs, easing = FastOutSlowInEasing)) + scaleOut(
    animationSpec = tween(NckikMotion.MenuDurationMs, easing = FastOutSlowInEasing),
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
            modifier.padding(horizontal = NckikSpacing.section).padding(top = headerClearance, bottom = dockClearance),
            contentAlignment = Alignment.Center,
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(NckikSpacing.sm)) {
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
        lineHeight = 37.sp * tokens.fontScale,
        fontWeight = FontWeight.Bold,
        textAlign = TextAlign.Start,
    )
    val translationStyle = MaterialTheme.typography.bodyMedium.copy(
        fontSize = 16.sp * tokens.fontScale,
        lineHeight = 23.sp * tokens.fontScale,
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
        var browsing by remember(lines) { mutableStateOf(false) }
        // 只观察手动拖曳。自动定位也会触发滚动状态，不能仅凭该状态判定用户在浏览。
        LaunchedEffect(listState, lines) {
            listState.interactionSource.interactions.collectLatest { event ->
                when (event) {
                    is DragInteraction.Start -> browsing = true
                    is DragInteraction.Stop, is DragInteraction.Cancel -> {
                        snapshotFlow { listState.isScrollInProgress }.first { !it }
                        delay(NckikMotion.LyricBrowsePauseMs)
                        browsing = false
                    }
                }
            }
        }
        LaunchedEffect(targetItem, lines, anchorPx, gapHeightPx, lowMotion, browsing) {
            if (browsing) return@LaunchedEffect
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
            else listState.animateScrollBy(delta, tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing))
        }
        val useEdgeShader = Build.VERSION.SDK_INT >= 33 && !lowMotion
        val edgeCache = if (useEdgeShader) remember { ProgressiveEdgeEffectCache() } else null
        val density = LocalDensity.current
        val edgeFadePx = with(density) { 40.dp.toPx() }
        val edgeBlurPx = with(density) { 5.dp.toPx() }
        val lyricsEdgeModifier = if (Build.VERSION.SDK_INT >= 33 && edgeCache != null) {
            // 单通道原位渐进模糊 + 渐隐，避免双层叠画或底色遮罩造成上下染色条。
            Modifier.graphicsLayer {
                val height = size.height
                if (height > 1f) {
                    val topEnd = topFeather.toPx().coerceIn(0f, height * .45f)
                    val bottomSpan = bottomFeather.toPx().coerceIn(0f, height * .95f - topEnd)
                    val topStart = (topEnd - edgeFadePx).coerceAtLeast(0f)
                    val bottomStart = height - bottomSpan
                    val bottomEnd = (bottomStart + edgeFadePx).coerceAtMost(height)
                    renderEffect = edgeCache.effectFor(
                        topStart.roundToInt(), topEnd.roundToInt(),
                        bottomStart.roundToInt(), bottomEnd.roundToInt(),
                        edgeBlurPx,
                    )
                }
            }
        } else {
            Modifier.graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                .drawWithCache {
                    val height = size.height.coerceAtLeast(1f)
                    val top = (topFeather.toPx() / height).coerceIn(0f, .45f)
                    val bottom = (bottomFeather.toPx() / height).coerceIn(0f, .95f - top)
                    val fade = edgeFadePx / height
                    val topStop = (top - fade).coerceAtLeast(0f)
                    val bottomStop = (1f - bottom + fade).coerceAtMost(1f)
                    val verticalAlphaMask = Brush.verticalGradient(
                        topStop to Color.Transparent,
                        (topStop + (top - topStop) * .38f) to Color.Black.copy(alpha = .24f),
                        top to Color.Black,
                        (1f - bottom) to Color.Black,
                        (1f - bottom + (bottomStop - (1f - bottom)) * .62f) to Color.Black.copy(alpha = .24f),
                        bottomStop to Color.Transparent,
                    )
                    onDrawWithContent {
                        drawContent()
                        drawRect(verticalAlphaMask, blendMode = BlendMode.DstIn)
                    }
                }
        }
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize().then(lyricsEdgeModifier),
            contentPadding = PaddingValues(start = NckikSpacing.section, end = NckikSpacing.section, bottom = bottomPadding),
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
                val inactiveAlpha = if (browsing) .78f else .64f - (distance - 1).coerceAtLeast(0) * .075f
                val targetAlpha = if (selected) 1f else inactiveAlpha
                val targetScale = if (selected || lowMotion) 1f else .96f
                val scale = if (lowMotion) targetScale else animateFloatAsState(
                    targetScale, NckikMotion.ReboundSpring, label = "歌词缩放",
                ).value
                val opacity = if (lowMotion) targetAlpha else animateFloatAsState(
                    targetAlpha, tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing), label = "歌词透明度",
                ).value
                val lift = if (lowMotion) 0.dp else animateDpAsState(
                    if (selected) (-2).dp else 0.dp, tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing), label = "歌词位移",
                ).value
                val targetHighlight = if (selected) 1f else 0f
                val highlight = if (lowMotion) targetHighlight else animateFloatAsState(
                    targetHighlight, tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing), label = "逐字高亮透明度",
                ).value
                val blurRadius = if (Build.VERSION.SDK_INT >= 31 && tokens.blurScale > 0f) {
                    val targetBlur = if (selected || browsing || lowMotion) 0.dp else
                        (.35f + (distance - 1).coerceAtLeast(0) * .48f).dp * tokens.blurScale
                    if (lowMotion) targetBlur else animateDpAsState(
                        targetBlur, tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing), label = "歌词模糊",
                    ).value
                } else 0.dp
                // 量化模糊半径并缓存 RenderEffect，避免动态插拔 Modifier.blur 触发 RenderNode 重建闪烁。
                val blurQuarterPx = if (Build.VERSION.SDK_INT >= 31) {
                    (with(density) { blurRadius.toPx() } * 4f).roundToInt().coerceAtLeast(0)
                } else 0
                val rowBlurEffect = remember(blurQuarterPx) {
                    if (Build.VERSION.SDK_INT >= 31 && blurQuarterPx >= 2) {
                        val px = blurQuarterPx / 4f
                        BlurEffect(px, px, TileMode.Decal)
                    } else null
                }
                val nextTime = lines.getOrNull(index + 1)?.t ?: (clipStartSec + durationSec)
                val rowLayout = remember { LyricCoordinates() }
                val seekToLine by rememberUpdatedState {
                    // 点击具体歌词行后立即恢复自动跟随，让目标句顺滑居中。
                    browsing = false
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
                        .padding(vertical = NckikSpacing.sm)
                        .graphicsLayer {
                            transformOrigin = TransformOrigin(0f, .5f)
                            scaleX = scale
                            scaleY = scale
                            alpha = opacity
                            translationY = lift.toPx()
                            clip = false
                            renderEffect = rowBlurEffect
                        },
                    verticalArrangement = Arrangement.spacedBy(NckikSpacing.xxs),
                ) {
                    if (selected || highlight > .001f) {
                        ActiveLyric(line, selected, positionSec, nextTime, lowMotion, ink, lyricStyle, highlight, opacity, inactiveAlpha)
                    } else {
                        // 与活跃态保持完全一致的 Bold 字重与满透明度 ink，切出活跃态时零字重跳变、零亮度闪烁。
                        Text(line.text, color = ink, style = lyricStyle, textAlign = TextAlign.Start)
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
                animation = tween(NckikMotion.InterludePulseMs, easing = CubicBezierEasing(.37f, 0f, .63f, 1f)),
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
    selected: Boolean,
    position: Double,
    nextTime: Double,
    lowMotion: Boolean,
    ink: Color,
    style: TextStyle,
    highlight: Float,
    rowOpacity: Float,
    inactiveAlpha: Float,
) {
    val chars = line.chars
    val charOffsets = remember(line) {
        if (chars != null && chars.joinToString("") { it.c } == line.text) {
            chars.runningFold(0) { offset, char -> offset + char.c.length }
        } else emptyList()
    }
    val rawProgress = when {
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
    var frozenWipe by remember(line.t, line.text) { mutableFloatStateOf(0f) }
    val targetProgress = computeLyricWipeTarget(selected, line.text.length, rawProgress, frozenWipe)
    val wipe by animateFloatAsState(
        targetProgress,
        tween(if (lowMotion || !selected) 0 else NckikMotion.PressDurationMs, easing = LinearEasing),
        label = "歌词进度",
    )
    SideEffect {
        if (selected) frozenWipe = wipe
    }
    var layout by remember(line.text) { mutableStateOf<TextLayoutResult?>(null) }
    val unsungColor = ink.copy(alpha = lyricUnsungAlpha(highlight, rowOpacity, inactiveAlpha))
    val sungPath = remember { Path() }
    Box {
        // 底层仅绘制尚未唱到的区域（用 ClipOp.Difference 裁去已唱部分），避免两层文字重叠造成抗锯齿边缘加粗与卸载闪烁。
        Text(
            line.text,
            color = unsungColor,
            style = style,
            textAlign = TextAlign.Start,
            onTextLayout = { layout = it },
            modifier = Modifier.drawWithContent {
                val result = layout
                if (result == null) {
                    drawContent()
                    return@drawWithContent
                }
                val offset = wipe.toInt().coerceIn(0, line.text.length)
                if (offset >= line.text.length) return@drawWithContent
                val fraction = (wipe - offset).coerceIn(0f, 1f)
                if (offset == 0 && fraction <= 0f) {
                    drawContent()
                    return@drawWithContent
                }
                sungPath.reset()
                if (offset > 0) sungPath.addPath(result.getPathForRange(0, offset))
                if (fraction > 0f) {
                    val bounds = result.getBoundingBox(offset)
                    val distance = bounds.width * fraction
                    val rtl = result.getBidiRunDirection(offset) == ResolvedTextDirection.Rtl
                    val left = if (rtl) bounds.right - distance else bounds.left
                    val right = if (rtl) bounds.right else bounds.left + distance
                    sungPath.addRect(androidx.compose.ui.geometry.Rect(left, bounds.top, right, bounds.bottom))
                }
                clipPath(sungPath, clipOp = ClipOp.Difference) { this@drawWithContent.drawContent() }
            },
        )
        // 上层以满透明度 ink 精确绘制已唱区域；播完整句后仅此层绘制一次，与非活跃态单层 Text 像素完全一致。
        Text(
            line.text,
            color = ink,
            style = style,
            textAlign = TextAlign.Start,
            modifier = Modifier.clearAndSetSemantics { }.drawWithContent {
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
