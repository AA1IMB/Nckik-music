package com.nckik.music.ui.components

import android.os.Build
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.nckik.music.ui.theme.LocalNckikTheme

internal fun scrollEdgeProgress(index: Int, offset: Int, distance: Float): Float {
    if (index > 0) return 1f
    val fraction = (offset / distance).coerceIn(0f, 1f)
    return fraction * fraction * (3f - 2f * fraction)
}

@Composable
internal fun SheetLazyColumn(
    modifier: Modifier,
    state: LazyListState = rememberLazyListState(),
    content: LazyListScope.() -> Unit,
) {
    ScrollEdgeBlur(state, modifier) {
        LazyColumn(Modifier.fillMaxSize(), state = state, contentPadding = PaddingValues(top = 4.dp), content = content)
    }
}

@Composable
internal fun ScrollEdgeBlur(
    state: LazyListState,
    modifier: Modifier,
    veil: Color? = null,
    backdrop: LiquidBackdrop? = null,
    bottom: @Composable BoxScope.(GraphicsLayer?) -> Unit = {},
    content: @Composable () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val layer = backdrop?.layer ?: if (Build.VERSION.SDK_INT >= 31 && !tokens.lowMotion) rememberGraphicsLayer() else null
    val distance = with(LocalDensity.current) { 24.dp.toPx() }
    // 仅在绘制时读取滚动位置，列表无需随每个像素重组。
    fun progress() = scrollEdgeProgress(state.firstVisibleItemIndex, state.firstVisibleItemScrollOffset, distance)

    Box(modifier) {
        // 只录制一次原始内容，上下两端的模糊均在录制区域之外绘制。
        Box(Modifier.fillMaxSize().graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
            .then(if (backdrop == null) Modifier else Modifier.onGloballyPositioned(backdrop::place))
            .drawWithCache {
                val fade = 22.dp.toPx() * progress()
                val mask = if (fade > 0f) Brush.verticalGradient(listOf(Color.Transparent, Color.Black), endY = fade) else null
                onDrawWithContent {
                    if (layer == null) drawContent() else {
                        layer.record { this@onDrawWithContent.drawContent() }
                        drawLayer(layer)
                    }
                    if (mask != null) drawRect(mask, blendMode = BlendMode.DstIn)
                }
            }) { content() }
        if (layer != null || veil != null) {
            Box(Modifier.fillMaxWidth().height(34.dp)
                .graphicsLayer {
                    alpha = progress()
                    compositingStrategy = CompositingStrategy.Offscreen
                }.drawWithCache {
                    val mask = Brush.verticalGradient(
                        0f to Color.Transparent, .28f to Color.Black, .55f to Color.Black.copy(alpha = .65f),
                        1f to Color.Transparent,
                    )
                    onDrawWithContent {
                        drawContent()
                        drawRect(mask, blendMode = BlendMode.DstIn)
                    }
                }) {
                if (layer != null) {
                    Canvas(Modifier.fillMaxSize().blur(16.dp)) { drawLayer(layer) }
                }
                if (veil != null) {
                    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(
                        listOf(veil.copy(alpha = .48f), veil.copy(alpha = 0f)),
                    )))
                }
            }
        }
        bottom(layer)
    }
}
