package com.nckik.music.ui.components

import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.RenderEffect as ComposeRenderEffect
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikSpacing
import kotlin.math.roundToInt

// 单通道渐进式边缘高斯模糊 + smoothstep 纯透明渐隐着色器：
// 阅读区 100% 原始直通，仅在滚出过渡带内原地由 0px 平滑递增模糊并淡出至透明，不叠画第二层、绝不产生染色条或硬边界。
private const val ProgressiveEdgeBlurShader = """
uniform shader content;
uniform float topStart;
uniform float topEnd;
uniform float bottomStart;
uniform float bottomEnd;
uniform float maxBlurPx;

half4 sampleGaussian(float2 pixel, float radius, float alpha) {
    if (alpha <= 0.001) return half4(0.0);
    if (radius <= 0.35) return content.eval(pixel) * half(alpha);
    float d = radius * 0.70710678;
    half4 c = content.eval(pixel) * 0.24;
    c += content.eval(pixel + float2(radius, 0.0)) * 0.11;
    c += content.eval(pixel - float2(radius, 0.0)) * 0.11;
    c += content.eval(pixel + float2(0.0, radius)) * 0.11;
    c += content.eval(pixel - float2(0.0, radius)) * 0.11;
    c += content.eval(pixel + float2(d, d)) * 0.08;
    c += content.eval(pixel + float2(-d, d)) * 0.08;
    c += content.eval(pixel + float2(d, -d)) * 0.08;
    c += content.eval(pixel + float2(-d, -d)) * 0.08;
    return c * half(alpha);
}

half4 main(float2 pixel) {
    float y = pixel.y;
    if (topEnd > topStart && y < topEnd) {
        if (y <= topStart) return half4(0.0);
        float t = clamp((y - topStart) / (topEnd - topStart), 0.0, 1.0);
        float alpha = t * t * (3.0 - 2.0 * t);
        float radius = (1.0 - t) * (1.0 - t) * maxBlurPx;
        return sampleGaussian(pixel, radius, alpha);
    }
    if (bottomEnd > bottomStart && y > bottomStart) {
        if (y >= bottomEnd) return half4(0.0);
        float t = clamp((bottomEnd - y) / (bottomEnd - bottomStart), 0.0, 1.0);
        float alpha = t * t * (3.0 - 2.0 * t);
        float radius = (1.0 - t) * (1.0 - t) * maxBlurPx;
        return sampleGaussian(pixel, radius, alpha);
    }
    return content.eval(pixel);
}
"""

@RequiresApi(33)
internal class ProgressiveEdgeEffectCache {
    private val shader by lazy { RuntimeShader(ProgressiveEdgeBlurShader) }
    private var lastTopStart = Int.MIN_VALUE
    private var lastTopEnd = Int.MIN_VALUE
    private var lastBottomStart = Int.MIN_VALUE
    private var lastBottomEnd = Int.MIN_VALUE
    private var lastBlurKey = Int.MIN_VALUE
    private var cached: ComposeRenderEffect? = null

    fun effectFor(
        topStartPx: Int,
        topEndPx: Int,
        bottomStartPx: Int,
        bottomEndPx: Int,
        maxBlurPx: Float,
    ): ComposeRenderEffect? {
        if (topEndPx <= topStartPx && bottomEndPx <= bottomStartPx) return null
        val blurKey = (maxBlurPx * 2f).roundToInt().coerceAtLeast(0)
        if (cached != null &&
            topStartPx == lastTopStart && topEndPx == lastTopEnd &&
            bottomStartPx == lastBottomStart && bottomEndPx == lastBottomEnd &&
            blurKey == lastBlurKey
        ) return cached
        val effect = runCatching {
            shader.setFloatUniform("topStart", topStartPx.toFloat())
            shader.setFloatUniform("topEnd", topEndPx.toFloat())
            shader.setFloatUniform("bottomStart", bottomStartPx.toFloat())
            shader.setFloatUniform("bottomEnd", bottomEndPx.toFloat())
            shader.setFloatUniform("maxBlurPx", maxBlurPx)
            RenderEffect.createRuntimeShaderEffect(shader, "content").asComposeRenderEffect()
        }.getOrNull()
        lastTopStart = topStartPx
        lastTopEnd = topEndPx
        lastBottomStart = bottomStartPx
        lastBottomEnd = bottomEndPx
        lastBlurKey = blurKey
        cached = effect
        return effect
    }
}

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
        LazyColumn(Modifier.fillMaxSize(), state = state, contentPadding = PaddingValues(top = NckikSpacing.xxs), content = content)
    }
}

@Composable
internal fun ScrollEdgeBlur(
    state: LazyListState,
    modifier: Modifier,
    backdrop: LiquidBackdrop? = null,
    bottom: @Composable BoxScope.(GraphicsLayer?) -> Unit = {},
    content: @Composable () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val useShader = Build.VERSION.SDK_INT >= 33 && !tokens.lowMotion
    val effectCache = if (useShader) remember { ProgressiveEdgeEffectCache() } else null
    val source = backdrop.takeIf { Build.VERSION.SDK_INT >= 31 && !tokens.lowMotion }
    val density = LocalDensity.current
    val distance = with(density) { NckikSpacing.section.toPx() }
    val maxFadePx = with(density) { 30.dp.toPx() }
    val maxBlurPx = with(density) { 5.5.dp.toPx() }
    // 仅在绘制阶段读取滚动位置，列表无需随每个像素重组。
    fun progress() = scrollEdgeProgress(state.firstVisibleItemIndex, state.firstVisibleItemScrollOffset, distance)

    Box(modifier) {
        val edgeModifier = if (Build.VERSION.SDK_INT >= 33 && effectCache != null) {
            Modifier.graphicsLayer {
                val fadePx = (maxFadePx * progress()).roundToInt()
                renderEffect = if (fadePx > 0) {
                    effectCache.effectFor(0, fadePx, 0, 0, maxBlurPx)
                } else null
            }
        } else {
            // API 26–32 或低动效模式使用纯透明 smoothstep 渐隐，零染色、零额外离屏模糊开销。
            Modifier.graphicsLayer {
                compositingStrategy = if (progress() > 0f) CompositingStrategy.Offscreen else CompositingStrategy.Auto
            }.drawWithCache {
                val mask = Brush.verticalGradient(
                    0f to Color.Transparent,
                    .25f to Color.Black.copy(alpha = .16f),
                    .55f to Color.Black.copy(alpha = .58f),
                    .82f to Color.Black.copy(alpha = .92f),
                    1f to Color.Black,
                    endY = maxFadePx,
                )
                onDrawWithContent {
                    drawContent()
                    val fraction = progress()
                    if (fraction > 0f) {
                        scale(1f, fraction, Offset.Zero) {
                            drawRect(mask, size = Size(size.width, maxFadePx), blendMode = BlendMode.DstIn)
                        }
                    }
                }
            }
        }
        Box(
            Modifier.fillMaxSize()
                .then(edgeModifier)
                .then(if (source == null) Modifier else Modifier.onGloballyPositioned(source::place))
                .drawWithCache {
                    onDrawWithContent {
                        if (source == null || source.readers == 0) {
                            drawContent()
                        } else {
                            // 仅在有悬浮玻璃胶囊订阅背景时录制一次供底部胶囊采样。
                            source.layer.record { this@onDrawWithContent.drawContent() }
                            source.markDirty()
                            drawLayer(source.layer)
                        }
                    }
                },
        ) { content() }
        bottom(source?.layer)
    }
}
