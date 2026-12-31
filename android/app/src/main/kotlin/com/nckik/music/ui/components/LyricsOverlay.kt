package com.nckik.music.ui.components

import android.os.Build
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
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
import androidx.compose.animation.core.AnimationState
import androidx.compose.animation.core.animateTo
import androidx.compose.animation.core.spring
import androidx.compose.runtime.mutableFloatStateOf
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
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nckik.music.audio.normalizeLyricOffsetSec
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

// 连续短句沿用同向速度，倒退或接近目标时避免冲过阅读位。
internal fun lyricFollowVelocity(previous: Float, delta: Float): Float =
    if (delta * previous <= 0f) 0f else previous.coerceIn(-abs(delta) * 12f, abs(delta) * 12f)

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

internal fun lyricSeekPositionMs(lineSec: Double, clipStartSec: Double, offsetSec: Double): Long =
    ((lineSec - clipStartSec - normalizeLyricOffsetSec(offsetSec)) * 1000).roundToLong().coerceAtLeast(0)

private const val HighlightThreshold = .001f

internal fun lyricUnsungAlpha(highlight: Float, rowOpacity: Float): Float {
    val h = highlight.coerceIn(0f, 1f)
    if (h == 0f) return 1f
    // 已唱与未唱的屏幕亮度差为 0.44 * h。直接跟随实际行透明度，距离变化时无需重算退场终点。
    return 1f - .44f * h / maxOf(h, rowOpacity)
}

internal fun lyricRowBlurDp(
    selected: Boolean,
    browsing: Boolean,
    lowMotion: Boolean,
    distance: Int,
    blurScale: Float,
): Float {
    if (selected || browsing || lowMotion || blurScale <= 0f || distance <= 0) return 0f
    // 与设置页预览及桌面端非激活行景深一致：紧邻句清晰柔和虚化，远处渐进加深。
    return ((0.85f + (distance - 1).coerceAtLeast(0) * 0.55f) * blurScale).coerceIn(0f, 4.5f)
}

// 按 0.25px 步进复用 BlurEffect，在 graphicsLayer 绘制阶段按需取用，避免动画期间触发重组或反复分配。
private class RowBlurEffectCache {
    private val cache = HashMap<Int, BlurEffect>(32)

    fun effectFor(radiusPx: Float): BlurEffect? {
        if (Build.VERSION.SDK_INT < 31) return null
        val quarterPx = (radiusPx * 4f).roundToInt()
        if (quarterPx < 2) return null
        return cache.getOrPut(quarterPx) {
            val px = quarterPx / 4f
            BlurEffect(px, px, TileMode.Decal)
        }
    }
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
    trackId: String? = null,
    seekRevision: Long = 0L,
    topBlockedHeight: Dp = 0.dp,
    bottomBlockedHeight: Dp = 0.dp,
    lyricOffsetSec: Double = 0.0,
    showTranslation: Boolean = true,
    showRoma: Boolean = false,
    lyricScale: Float = 1f,
    lyricSpacing: Float = 1f,
    lyricSpeed: Int = 100,
    wholeLineLrc: Boolean = true,
    fill: Color = ink,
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
    val timeline = remember(lines, clipStartSec) { LyricTimeline(lines, clipStartSec) }
    val practice by com.nckik.music.audio.PlaybackService.practice.collectAsState()
    val slots = timeline.slots
    val clock = rememberLyricClock(timeline, trackId, seekRevision, positionSec, playing, lowMotion, readPositionSec, lyricOffsetSec)
    // 组合只观察行号。帧时间仅在正在显示的歌词或间奏绘制时读取。
    val activeSlot = clock.activeSlot
    val target = if (activeSlot >= 0) activeSlot else timeline.firstLineSlot
    val focusLine = slots[target].lineIndex
    val lyricStyle = MaterialTheme.typography.headlineSmall.copy(
        fontSize = 28.sp * tokens.fontScale * lyricScale,
        lineHeight = 37.sp * tokens.fontScale * lyricScale,
        fontWeight = FontWeight.Bold,
        textAlign = TextAlign.Start,
    )
    val translationStyle = MaterialTheme.typography.bodyMedium.copy(
        fontSize = 16.sp * tokens.fontScale * lyricScale,
        lineHeight = 23.sp * tokens.fontScale * lyricScale,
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
        val followVelocity = remember(lines, seekRevision) { mutableFloatStateOf(0f) }
        LaunchedEffect(targetItem, lines, seekRevision, lyricSpeed, practice.rate, anchorPx, maxWidth, gapHeightPx, lowMotion, browsing, showTranslation, showRoma, lyricSpacing, tokens.fontFamily) {
            if (browsing) {
                followVelocity.floatValue = 0f
                return@LaunchedEffect
            }
            // 远距离跳转直接把目标放到阅读位附近，避免先滚到顶端再反向居中。
            val distant = listState.layoutInfo.visibleItemsInfo.none { it.index == targetItem }
            if (distant) {
                followVelocity.floatValue = 0f
                listState.scrollToItem(targetItem, (gapHeightPx / 2f - anchorPx).roundToInt())
            }
            val info = listState.layoutInfo
            val item = info.visibleItemsInfo.firstOrNull { it.index == targetItem } ?: return@LaunchedEffect
            val delta = computeLyricScrollDelta(
                item, info.visibleItemsInfo, info.viewportStartOffset + anchorPx, gapHeightPx,
            ) { index -> slots.getOrNull(index - 1)?.gap != null }
            if (lowMotion || distant || abs(delta) < 1f) {
                followVelocity.floatValue = 0f
                listState.scrollBy(delta)
                return@LaunchedEffect
            }
            // 低速时限制初速度，避免超过临界阻尼允许的速度后反向回弹。
            val inherited = lyricFollowVelocity(followVelocity.floatValue, delta)
            val fast = abs(delta) > info.viewportSize.height * .35f || inherited != 0f
            val interval = if (focusLine in 0 until lines.lastIndex) lines[focusLine + 1].t - lines[focusLine].t else 0.0
            val stiffness = followStiffness(lyricSpeed, practice.rate, interval, fast)
            val initial = boundedFollowVelocity(inherited, delta, stiffness)
            listState.scroll {
                var last = 0f
                AnimationState(initialValue = 0f, initialVelocity = initial).animateTo(
                    delta, spring(dampingRatio = 1f, stiffness = stiffness, visibilityThreshold = .5f),
                ) {
                    val step = value - last
                    val consumed = scrollBy(step)
                    last = value
                    followVelocity.floatValue = velocity
                    if (abs(step - consumed) > 1f) cancelAnimation()
                }
            }
            followVelocity.floatValue = 0f
        }
        val useEdgeShader = Build.VERSION.SDK_INT >= 33 && !lowMotion
        val edgeCache = if (useEdgeShader) remember { ProgressiveEdgeEffectCache() } else null
        val rowBlurCache = if (Build.VERSION.SDK_INT >= 31 && !lowMotion) remember { RowBlurEffectCache() } else null
        val density = LocalDensity.current
        val edgeFadePx = with(density) { 40.dp.toPx() }
        val edgeBlurPx = with(density) { 5.dp.toPx() } * tokens.blurScale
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
                    val gapActive = slot == activeSlot
                    AnimatedVisibility(
                        visible = gapActive,
                        enter = if (lowMotion) EnterTransition.None else interludeEnter,
                        exit = if (lowMotion) ExitTransition.None else interludeExit,
                    ) {
                        Box(Modifier.fillMaxWidth().height(gapHeight), contentAlignment = Alignment.CenterStart) {
                            LyricInterlude(gap, slot, gapActive, clock, playing, lowMotion, ink, lyricStyle)
                        }
                    }
                    return@items
                }
                val index = row.lineIndex
                val line = lines[index]
                val selected = slot == activeSlot
                val distance = abs(index - focusLine).coerceAtMost(4)
                val inactiveAlpha = if (browsing) .78f else .64f - (distance - 1).coerceAtLeast(0) * .075f
                val targetAlpha = if (selected) 1f else inactiveAlpha
                val targetScale = if (selected || lowMotion) 1f else .96f
                val scale = if (lowMotion) null else animateFloatAsState(
                    targetScale, NckikMotion.ReboundSpring, label = "歌词缩放",
                )
                val opacity = if (lowMotion) rememberUpdatedState(targetAlpha) else animateFloatAsState(
                    targetAlpha, tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing), label = "歌词透明度",
                )
                val targetHighlight = if (selected) 1f else 0f
                val highlight = if (lowMotion) rememberUpdatedState(targetHighlight) else animateFloatAsState(
                    targetHighlight, tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing), label = "逐字高亮透明度",
                )
                val targetBlurDp = lyricRowBlurDp(selected, browsing, lowMotion, distance, tokens.blurScale)
                val blurDp = if (lowMotion) rememberUpdatedState(0f) else animateFloatAsState(
                    targetBlurDp, tween(NckikMotion.SheetDurationMs, easing = FastOutSlowInEasing), label = "歌词行模糊",
                )
                val nextTime = lines.getOrNull(index + 1)?.t ?: (clipStartSec + durationSec)
                val rowLayout = remember { LyricCoordinates() }
                val repeatLine by rememberUpdatedState {
                    val start = lyricSeekPositionMs(line.t, clipStartSec, lyricOffsetSec)
                    val durationMs = (durationSec * 1000).toLong()
                    val end = if (index == lines.lastIndex) durationMs else
                        minOf(lyricSeekPositionMs(nextTime, clipStartSec, lyricOffsetSec), durationMs)
                    com.nckik.music.audio.PlaybackService.setLoop(start, end)
                }
                val seekToLine by rememberUpdatedState {
                    // 点击具体歌词行后立即恢复自动跟随，让目标句顺滑居中。
                    browsing = false
                    onSeek(lyricSeekPositionMs(line.t, clipStartSec, lyricOffsetSec))
                }
                Column(
                    Modifier.fillMaxWidth()
                        .onGloballyPositioned { rowLayout.coordinates = it }
                        .pointerInput(Unit) {
                            detectTapGestures(onLongPress = { repeatLine() }, onTap = { localOffset ->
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
                        .graphicsLayer {
                            transformOrigin = TransformOrigin(0f, .5f)
                            val factor = scale?.value ?: 1f
                            scaleX = factor
                            scaleY = factor
                            alpha = opacity.value
                            val h = highlight.value
                            translationY = if (lowMotion) 0f else (-2).dp.toPx() * h
                            clip = false
                            // 绘制阶段读取并复用量化的 BlurEffect，零重组同时保留逐字遮罩行图层连续性。
                            val rowBlur = rowBlurCache?.effectFor(blurDp.value.dp.toPx())
                            renderEffect = rowBlur
                            compositingStrategy = if (!lowMotion && (selected || h > HighlightThreshold)) {
                                CompositingStrategy.Offscreen
                            } else CompositingStrategy.ModulateAlpha
                        }
                        // 将垂直留白留在模糊图层内部，避免离屏 BlurEffect 裁剪大字号或译文上下边缘。
                        .padding(vertical = NckikSpacing.sm * lyricSpacing),
                    verticalArrangement = Arrangement.spacedBy(NckikSpacing.xxs),
                ) {
                    LyricText(line, slot, selected, clock, nextTime, lowMotion, ink, fill, lyricStyle, highlight, opacity, wholeLineLrc)
                    line.roma?.takeIf { showRoma && it.isNotBlank() && (!showTranslation || it != line.tr) }?.let {
                        Text(it, color = ink.copy(alpha = .72f), style = translationStyle)
                    }
                    line.tr?.takeIf { showTranslation && it.isNotBlank() }?.let { translation ->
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

private class InterludeFrame {
    var progress = Lyrics.GapProgress(0.0, 0.0)
    var breath: Float? = null
}

@Composable
private fun LyricInterlude(
    gap: Lyrics.Gap,
    slot: Int,
    active: Boolean,
    clock: LyricClock,
    playing: Boolean,
    lowMotion: Boolean,
    ink: Color,
    style: TextStyle,
) {
    val frame = remember(gap) { InterludeFrame() }
    val breath = if (active && playing && !lowMotion) {
        val transition = rememberInfiniteTransition(label = "间奏呼吸")
        transition.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = tween(NckikMotion.InterludePulseMs, easing = CubicBezierEasing(.37f, 0f, .63f, 1f)),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "间奏呼吸相位",
        )
    } else null
    Text(
        "…", color = ink, style = style,
        modifier = Modifier.graphicsLayer {
            compositingStrategy = CompositingStrategy.Offscreen
            transformOrigin = TransformOrigin(0f, .5f)
            if (active) frame.breath = breath?.value
            alpha = frame.breath?.let { .35f + .65f * it } ?: 1f
            val scale = frame.breath?.let { .88f + .26f * it } ?: 1f
            scaleX = scale
            scaleY = scale
        }.drawWithContent {
            drawContent()
            if (active) clock.positionFor(slot)?.let {
                frame.progress = Lyrics.computeGapProgress(it, gap.from, gap.to)
            }
            val fill = (frame.progress.percent / 100).toFloat()
            val opacity = frame.progress.opacity.toFloat()
            drawLyricGradient(
                0f, size.height, lyricMaskEdge(0f, size.width, fill, rtl = false),
                rtl = false, sungAlpha = opacity, unsungAlpha = opacity * .32f,
            )
        },
    )
}

@Composable
private fun LyricText(
    line: LyricLine,
    slot: Int,
    selected: Boolean,
    clock: LyricClock,
    nextTime: Double,
    lowMotion: Boolean,
    ink: Color,
    fill: Color,
    style: TextStyle,
    highlight: State<Float>,
    rowOpacity: State<Float>,
    wholeLineLrc: Boolean,
) {
    val wipe = remember(line, wholeLineLrc) { LyricWipe(line, wholeLineLrc) }
    // 整句填色直接绘制文字，避免在省电模式未分配离屏图层时把背景一起染色。
    if (lowMotion || wipe.wholeLine) {
        Text(line.text, color = if (selected) fill else ink, style = style, textAlign = TextAlign.Start)
        return
    }
    var layout by remember(line.text) { mutableStateOf<LyricMaskLayout?>(null) }
    Text(
        line.text,
        color = ink,
        style = style,
        textAlign = TextAlign.Start,
        onTextLayout = { layout = LyricMaskLayout(it) },
        modifier = Modifier.drawWithContent {
            drawContent()
            if (line.text.isEmpty()) return@drawWithContent
            val h = highlight.value
            if (!selected && h <= HighlightThreshold) return@drawWithContent
            val progress = wipe.drawProgress(if (selected) clock.positionFor(slot) else null, nextTime)
            val unsungAlpha = lyricUnsungAlpha(h, rowOpacity.value)
            if (progress >= line.text.length) {
                if (selected && fill != ink) drawRect(fill, blendMode = BlendMode.SrcAtop)
                return@drawWithContent
            }
            if (unsungAlpha == 1f && fill == ink) return@drawWithContent
            if (progress <= 0f) {
                drawRect(Color.Black.copy(alpha = unsungAlpha), blendMode = BlendMode.DstIn)
                return@drawWithContent
            }
            val band = layout?.lineAt(progress)
            // 首帧排版结果尚不可用时，按整句比例过渡。已经唱完的折行不重复绘制。
            val top = band?.top?.coerceIn(0f, size.height) ?: 0f
            val bottom = band?.bottom?.coerceIn(top, size.height) ?: size.height
            val edge = band?.edgeAt(progress) ?: lyricMaskEdge(0f, size.width, progress / line.text.length, rtl = false)
            if (selected && fill != ink) {
                // 在现有文字蒙版内着色，保留未唱部分和译文的原色。
                if (top > 0f) drawRect(fill, size = Size(size.width, top), blendMode = BlendMode.SrcAtop)
                val clear = fill.copy(alpha = 0f)
                drawRect(
                    Brush.horizontalGradient(
                        if (band?.rtl == true) listOf(clear, fill) else listOf(fill, clear),
                        startX = edge - LyricFeatherPx, endX = edge + LyricFeatherPx,
                    ),
                    topLeft = Offset(0f, top), size = Size(size.width, bottom - top),
                    blendMode = BlendMode.SrcAtop,
                )
            }
            drawLyricGradient(top, bottom, edge, band?.rtl == true, 1f, unsungAlpha)
            if (bottom < size.height) {
                drawRect(
                    Color.Black.copy(alpha = unsungAlpha),
                    topLeft = Offset(0f, bottom),
                    size = Size(size.width, size.height - bottom),
                    blendMode = BlendMode.DstIn,
                )
            }
        },
    )
}

private fun DrawScope.drawLyricGradient(
    top: Float,
    bottom: Float,
    edge: Float,
    rtl: Boolean,
    sungAlpha: Float,
    unsungAlpha: Float,
) {
    if (bottom <= top) return
    val sung = Color.Black.copy(alpha = sungAlpha)
    val unsung = Color.Black.copy(alpha = unsungAlpha)
    val brush = Brush.horizontalGradient(
        colors = if (rtl) listOf(unsung, sung) else listOf(sung, unsung),
        startX = edge - LyricFeatherPx,
        endX = edge + LyricFeatherPx,
    )
    drawRect(brush, Offset(0f, top), Size(size.width, bottom - top), blendMode = BlendMode.DstIn)
}

// 临界阻尼的响应时间与刚度平方根成反比，短句要在下一行前完成大部分位移。
internal fun boundedFollowVelocity(inherited: Float, delta: Float, stiffness: Float): Float {
    val limit = abs(delta) * kotlin.math.sqrt(stiffness)
    return inherited.coerceIn(-limit, limit)
}

internal fun followStiffness(speed: Int, rate: Float, interval: Double, fast: Boolean): Float {
    val pace = speed.coerceIn(50, 150) / 100f
    val playback = rate.coerceIn(.5f, 2f)
    val base = (if (fast) 460f else 245f) * pace * pace * playback
    val catchUp = if (interval > 0) (7.0 * playback / interval).toFloat() else 0f
    return maxOf(base, catchUp * catchUp).coerceIn(60f, 2200f)
}
