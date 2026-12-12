/*
 * 圆角距离场、折射、七段色散与方向高光参考并改写自 Kyant0/AndroidLiquidGlass (Backdrop)。
 * Copyright 2025 Kyant，按 Apache License 2.0 授权，见 assets/licenses/AndroidLiquidGlass.txt。
 * 本实现针对双材质主题调整了曲率、色散权重、边界采样和亮暗边缘的混合方式。
 */
package com.nckik.music.ui.components

import android.graphics.ColorMatrixColorFilter
import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.foundation.shape.AbsoluteRoundedCornerShape
import androidx.compose.foundation.shape.CornerBasedShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.findRootCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.nckik.music.ui.theme.LocalGlassBlend
import com.nckik.music.ui.theme.LocalNckikTheme
import kotlin.math.ceil

internal enum class LiquidMode { Static, Blur, Lens }

internal fun liquidMode(sdk: Int, lowMotion: Boolean) = when {
    lowMotion || sdk < 31 -> LiquidMode.Static
    sdk < 33 -> LiquidMode.Blur
    else -> LiquidMode.Lens
}

private fun Float.nonNegative() = if (isFinite()) coerceAtLeast(0f) else 0f

internal fun liquidRadii(
    width: Float, height: Float, topStart: Float, topEnd: Float, bottomEnd: Float, bottomStart: Float,
    rtl: Boolean,
): FloatArray {
    val limit = minOf(width.nonNegative(), height.nonNegative()) * .5f
    val corners = if (rtl) floatArrayOf(topEnd, topStart, bottomStart, bottomEnd)
        else floatArrayOf(topStart, topEnd, bottomEnd, bottomStart)
    for (i in corners.indices) corners[i] = corners[i].nonNegative().coerceAtMost(limit)
    return corners
}

private fun CornerBasedShape.radii(size: Size, density: Density, direction: LayoutDirection) = liquidRadii(
    size.width, size.height, topStart.toPx(size, density), topEnd.toPx(size, density),
    bottomEnd.toPx(size, density), bottomStart.toPx(size, density),
    direction == LayoutDirection.Rtl && this !is AbsoluteRoundedCornerShape,
)

internal data class LiquidLens(val height: Float, val amount: Float, val dispersion: Float)

internal fun liquidLens(minDimension: Float, height: Float, amount: Float, dispersion: Float): LiquidLens {
    val h = height.nonNegative().coerceAtMost(minDimension.nonNegative() * .5f)
    return LiquidLens(h, amount.nonNegative().coerceAtMost(h), dispersion.nonNegative().coerceAtMost(1f))
}

internal fun vibrancyMatrix(saturation: Float = 1.44f, brightness: Float = .012f): FloatArray {
    val r = .213f * (1f - saturation)
    val g = .715f * (1f - saturation)
    val b = .072f * (1f - saturation)
    val offset = brightness * 255f
    return floatArrayOf(
        r + saturation, g, b, 0f, offset,
        r, g + saturation, b, 0f, offset,
        r, g, b + saturation, 0f, offset,
        0f, 0f, 0f, 1f, 0f,
    )
}

// 坐标对象在重新布局时可能原地更新，另存原点，让位置变化只触发绘制。
private data class Placement(val coordinates: LayoutCoordinates, val origin: Offset)

internal class LiquidBackdrop(val layer: GraphicsLayer) {
    private var source by mutableStateOf<Placement?>(null)

    fun place(coordinates: LayoutCoordinates) {
        source = Placement(coordinates, coordinates.positionInRoot())
    }

    fun offsetTo(target: LayoutCoordinates): Offset? {
        val from = source?.coordinates ?: return null
        if (!from.isAttached || !target.isAttached || from.findRootCoordinates() !== target.findRootCoordinates()) {
            return null
        }
        return from.localPositionOf(target, Offset.Zero)
    }
}

internal val LocalLiquidBackdrop = staticCompositionLocalOf<LiquidBackdrop?> { null }

@Composable
internal fun rememberLiquidBackdrop(): LiquidBackdrop? {
    val tokens = LocalNckikTheme.current
    if (!tokens.isLiquidGlass || liquidMode(Build.VERSION.SDK_INT, tokens.lowMotion) == LiquidMode.Static) return null
    val layer = rememberGraphicsLayer()
    return remember(layer) { LiquidBackdrop(layer) }
}

// 此修饰符仅用于背景兄弟节点，列表已有自己的录制入口。
internal fun Modifier.liquidBackdropSource(backdrop: LiquidBackdrop?): Modifier {
    if (backdrop == null) return this
    return onGloballyPositioned(backdrop::place).drawWithContent {
        backdrop.layer.record { this@drawWithContent.drawContent() }
        drawLayer(backdrop.layer)
    }
}

private const val RoundedRectSdf = """
uniform float2 extent;
uniform float4 radii;

float radiusAt(float2 p) {
    return p.y < 0.0 ? (p.x < 0.0 ? radii.x : radii.y)
                     : (p.x < 0.0 ? radii.w : radii.z);
}

float sdRoundedRect(float2 p, float r) {
    float2 q = abs(p) - extent + float2(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float2 gradSdRoundedRect(float2 p, float r) {
    float2 q = abs(p) - extent + float2(r);
    float2 corner = max(q, 0.0);
    float len = length(corner);
    if (len > 0.0001) return sign(p) * (corner / len);
    return sign(p) * (q.x > q.y ? float2(1.0, 0.0) : float2(0.0, 1.0));
}
"""

private const val LensBody = """
$RoundedRectSdf
uniform shader content;
uniform float padding;
uniform float heightPx;
uniform float amountPx;
uniform float dispersion;

float circleMap(float x) {
    return 1.0 - sqrt(max(0.0, 1.0 - x * x));
}

half4 main(float2 pixel) {
    float2 p = pixel - float2(padding) - extent;
    float radius = radiusAt(p);
    float sd = sdRoundedRect(p, radius);
    if (sd <= -heightPx || sd > 1.0) return content.eval(pixel);
    float curvature = circleMap(clamp(1.0 + sd / heightPx, 0.0, 1.0));
    float2 shift = -gradSdRoundedRect(p, radius) * (curvature * amountPx);
    float2 uv = pixel + shift;
"""

private const val Refraction = LensBody + """
    return content.eval(uv);
}
"""

private const val RefractionWithDispersion = LensBody + """
    float2 spread = shift * dispersion * (0.12 + 0.48 * abs(p.x * p.y / (extent.x * extent.y)));
    half4 red = content.eval(uv + spread);
    half4 orange = content.eval(uv + spread * 0.666667);
    half4 yellow = content.eval(uv + spread * 0.333333);
    half4 green = content.eval(uv);
    half4 cyan = content.eval(uv - spread * 0.333333);
    half4 blue = content.eval(uv - spread * 0.666667);
    half4 purple = content.eval(uv - spread);
    half3 rgb = half3(
        (red.r + orange.r + yellow.r + 0.5 * purple.r) / 3.5,
        (0.5 * orange.g + yellow.g + green.g + cyan.g) / 3.5,
        (cyan.b + blue.b + purple.b) / 3.0
    );
    half a = (red.a + orange.a + yellow.a + green.a + cyan.a + blue.a + purple.a) / 7.0;
    return half4(min(rgb, a), a);
}
"""

private const val HighlightBody = """
$RoundedRectSdf
uniform float falloff;

half4 main(float2 pixel) {
    float2 p = pixel - extent;
    float2 grad = gradSdRoundedRect(p, radiusAt(p));
    float2 normal = float2(0.70710678, 0.70710678);
    float d = dot(grad, normal);
    half intensity = half(pow(abs(d), falloff));
"""

private const val DefaultHighlight = HighlightBody + """
    return half4(intensity);
}
"""

private const val AmbientHighlight = HighlightBody + """
    return half4(half3(d >= 0.0 ? 1.0 : 0.0), 1.0) * intensity;
}
"""

// 每个表面独立缓存，避免不同尺寸的控件互相覆盖可变的着色器参数。
@RequiresApi(33)
private class LiquidShaders {
    private val programs = mutableMapOf<String, RuntimeShader>()

    private fun program(name: String, source: String, size: Size, radii: FloatArray): RuntimeShader =
        programs.getOrPut(name) { RuntimeShader(source) }.apply {
            setFloatUniform("extent", size.width * .5f, size.height * .5f)
            setFloatUniform("radii", radii)
        }

    fun highlight(size: Size, radii: FloatArray, ambient: Boolean): Brush {
        val shader = if (ambient) program("AmbientHighlight", AmbientHighlight, size, radii)
            else program("DefaultHighlight", DefaultHighlight, size, radii)
        shader.setFloatUniform("falloff", if (ambient) 1.5f else 2.4f)
        return ShaderBrush(shader)
    }

    fun refract(size: Size, radii: FloatArray, lens: LiquidLens, padding: Float): RenderEffect {
        val shader = if (lens.dispersion > 0f) {
            program("RefractionWithDispersion", RefractionWithDispersion, size, radii).apply {
                setFloatUniform("dispersion", lens.dispersion)
            }
        } else program("Refraction", Refraction, size, radii)
        shader.setFloatUniform("padding", padding)
        shader.setFloatUniform("heightPx", lens.height)
        shader.setFloatUniform("amountPx", lens.amount)
        return RenderEffect.createRuntimeShaderEffect(shader, "content")
    }
}

@RequiresApi(31)
private fun vibrantBlur(blurPx: Float): RenderEffect {
    val vibrant = RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(vibrancyMatrix()))
    return RenderEffect.createBlurEffect(blurPx, blurPx, vibrant, Shader.TileMode.CLAMP)
}

@Composable
internal fun Modifier.liquidSurface(
    shape: Shape,
    fill: Color,
    borderWidth: Dp,
    elevated: Boolean,
    backdrop: LiquidBackdrop?,
    refractionHeight: Dp,
    refractionAmount: Dp,
    chromaticAberration: Float,
): Modifier {
    val tokens = LocalNckikTheme.current
    val blend = LocalGlassBlend.current
    val mode = liquidMode(Build.VERSION.SDK_INT, tokens.lowMotion)
    val shaders = if (Build.VERSION.SDK_INT >= 33 && mode == LiquidMode.Lens) remember { LiquidShaders() } else null
    val source = backdrop.takeUnless { mode == LiquidMode.Static }
    val sample = if (source != null) rememberGraphicsLayer() else null
    var placement by remember(source) { mutableStateOf<Placement?>(null) }
    val position = if (source == null) Modifier else Modifier.onGloballyPositioned {
        placement = Placement(it, it.positionInRoot())
    }
    val depth = if (elevated) Modifier.shadow(
        6.dp, shape, clip = false, ambientColor = Color.Black.copy(alpha = .22f),
        spotColor = Color.Black.copy(alpha = .34f),
    ) else Modifier
    return then(depth).clip(shape).then(position).drawWithCache {
        val outline = shape.createOutline(size, layoutDirection, this)
        val radii = (shape as? CornerBasedShape)?.radii(size, this, layoutDirection)
        val rim = borderWidth.toPx().coerceAtLeast(1f)
        val stroke = Stroke(rim * 2f)
        val ambientStroke = Stroke(rim * 3.6f)
        val frostedFill = when (fill) {
            tokens.glassSheet -> blend?.frosted?.glassSheet
            tokens.glassCard -> blend?.frosted?.glassCard
            tokens.glassCardStrong -> blend?.frosted?.glassCardStrong
            else -> null
        }
        val frostedEdge = blend?.frosted?.let { Brush.verticalGradient(listOf(it.glassBorderTop, it.glassBorderBottom)) }
        val white = tokens.glassBorderTop
        val diagonal = Brush.linearGradient(
            0f to white, .24f to white.copy(alpha = .32f), .48f to white.copy(alpha = .08f),
            .72f to white.copy(alpha = .24f), 1f to white,
            end = Offset(size.width, size.height),
        )
        val gleam = Brush.verticalGradient(
            0f to white.copy(alpha = if (elevated) .16f else .105f),
            .32f to white.copy(alpha = .032f), 1f to Color.Transparent,
            endY = minOf(size.height * .72f, 64.dp.toPx()).coerceAtLeast(1f),
        )
        val arc = Brush.radialGradient(
            listOf(white.copy(alpha = .12f), Color.Transparent),
            center = Offset(size.width * .27f, -size.width * .38f),
            radius = (size.width * .38f + minOf(size.height * .46f, 40.dp.toPx())).coerceAtLeast(1f),
        )
        val specular = if (Build.VERSION.SDK_INT >= 33 && shaders != null && radii != null) {
            runCatching { shaders.highlight(size, radii, ambient = false) }.getOrNull()
        } else null
        val ambient = if (Build.VERSION.SDK_INT >= 33 && !tokens.isDark && shaders != null && radii != null) {
            runCatching { shaders.highlight(size, radii, ambient = true) }.getOrNull()
        } else null

        // 只给悬浮控件分配局部采样层。扩展模糊核的覆盖区，最后由外层圆角裁掉。
        val blur = 5.dp.toPx()
        val pad = ceil(blur * 3f).toInt()
        val padded = IntSize(size.width.toInt() + pad * 2, size.height.toInt() + pad * 2)
        if (Build.VERSION.SDK_INT >= 31 && sample != null) {
            val base = vibrantBlur(blur)
            val lens = liquidLens(size.minDimension, refractionHeight.toPx(), refractionAmount.toPx(), chromaticAberration)
            val effect = if (Build.VERSION.SDK_INT >= 33 && shaders != null && radii != null && lens.amount > 0f) {
                runCatching {
                    RenderEffect.createChainEffect(shaders.refract(size, radii, lens, pad.toFloat()), base)
                }.getOrDefault(base)
            } else base
            sample.renderEffect = effect.asComposeRenderEffect()
        }

        onDrawWithContent {
            val strength = blend?.progress?.value ?: 1f
            val hardware = drawContext.canvas.nativeCanvas.isHardwareAccelerated
            if (hardware && sample != null && source != null) {
                val offset = placement?.let { source.offsetTo(it.coordinates) }
                if (offset != null && source.layer.size != IntSize.Zero) {
                    // 这里只引用已提交的兄弟图层，不调用其内容绘制，保持列表与镜头同步。
                    sample.alpha = strength
                    sample.record(padded) {
                        drawRect(tokens.base)
                        translate(pad - offset.x, pad - offset.y) { drawLayer(source.layer) }
                    }
                    translate(-pad.toFloat(), -pad.toFloat()) { drawLayer(sample) }
                }
            }
            drawRect(if (frostedFill == null) fill else lerp(frostedFill, fill, strength))
            drawRect(gleam, alpha = strength)
            drawRect(arc, alpha = strength)
            drawContent()
            if (frostedEdge != null) drawOutline(outline, frostedEdge, alpha = 1f - strength, style = stroke)
            if (!tokens.isDark) {
                drawOutline(outline, tokens.glassBorderBottom, alpha = strength, style = ambientStroke)
                if (hardware && ambient != null) drawOutline(outline, ambient, alpha = .18f * strength, style = ambientStroke)
            }
            val light = if (hardware && specular != null) specular else diagonal
            val shine = strength * if (elevated) .92f else .74f
            drawOutline(outline, light, alpha = shine, style = stroke, blendMode = BlendMode.Plus)
        }
    }
}
