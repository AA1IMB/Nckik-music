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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import androidx.annotation.RequiresApi
import androidx.compose.foundation.shape.AbsoluteRoundedCornerShape
import androidx.compose.foundation.shape.CornerBasedShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableIntStateOf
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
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

internal enum class GlassLevel { Subtle, Card, Control, Floating, Sheet, Elevated }

internal data class GlassSpec(
    val border: Dp,
    val highlight: Float,
    val diffuse: Float,
    val shadowAlpha: Float = 0f,
    val blur: Dp = 0.dp,
    val height: Dp = 0.dp,
    val amount: Dp = 0.dp,
    val dispersion: Float = 0f,
    val windowBlurPx: Int = 0,
)

// 固定参数按层级复用。只有指定背景的悬浮层和液态控件才申请局部采样层。
private val frostedSpecs = mapOf(
    GlassLevel.Subtle to GlassSpec(.5.dp, .45f, .015f),
    GlassLevel.Card to GlassSpec(.5.dp, .65f, .035f),
    GlassLevel.Control to GlassSpec(.75.dp, .82f, .05f),
    GlassLevel.Floating to GlassSpec(.75.dp, 1f, .075f, .08f, blur = 26.dp),
    GlassLevel.Sheet to GlassSpec(.75.dp, .90f, .06f, windowBlurPx = 52),
    GlassLevel.Elevated to GlassSpec(1.dp, 1f, .07f, .10f, windowBlurPx = 48),
)
private val liquidSpecs = mapOf(
    GlassLevel.Subtle to GlassSpec(.5.dp, .18f, .015f),
    GlassLevel.Card to GlassSpec(.5.dp, .32f, .035f),
    GlassLevel.Control to GlassSpec(.75.dp, .62f, .065f, blur = 3.dp, height = 8.dp, amount = 4.dp),
    GlassLevel.Floating to GlassSpec(1.dp, .96f, .065f, .105f, 4.dp, 16.dp, 10.dp, .28f),
    GlassLevel.Sheet to GlassSpec(.75.dp, .72f, .05f, windowBlurPx = 36),
    GlassLevel.Elevated to GlassSpec(1.dp, .88f, .06f, .10f, windowBlurPx = 36),
)

// 抽屉和弹窗已有独立材质，内部卡片和控件只保留轻描边。
private val insetCard = GlassSpec(.5.dp, .16f, 0f)
private val insetControl = GlassSpec(.75.dp, .26f, 0f)

internal fun insetGlass(level: GlassLevel, liquid: Boolean, insidePanel: Boolean): GlassSpec? {
    if (!liquid || !insidePanel) return null
    return when (level) {
        GlassLevel.Card -> insetCard
        GlassLevel.Control -> insetControl
        else -> null
    }
}

internal fun glassSpec(level: GlassLevel, liquid: Boolean): GlassSpec =
    (if (liquid) liquidSpecs else frostedSpecs).getValue(level)

internal fun GlassSpec.sampleMode(sdk: Int, lowMotion: Boolean, hasBackdrop: Boolean): LiquidMode {
    if (!hasBackdrop || blur <= 0.dp) return LiquidMode.Static
    val mode = liquidMode(sdk, lowMotion)
    return if (mode == LiquidMode.Lens && amount == 0.dp) LiquidMode.Blur else mode
}

internal fun GlassSpec.windowBlur(sdk: Int, lowMotion: Boolean): Int =
    if (sdk >= 31 && !lowMotion) windowBlurPx else 0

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
    var readers by mutableIntStateOf(0)
    // 仅在背景内容实际重新录制时递增，供悬浮玻璃跳过无变化帧的离屏重录。
    var revision: Int = 0
        private set

    fun markDirty() {
        revision++
    }

    fun place(coordinates: LayoutCoordinates) {
        val origin = coordinates.positionInRoot()
        val current = source
        if (current == null || current.coordinates !== coordinates || current.origin != origin) {
            source = Placement(coordinates, origin)
        }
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
internal fun rememberLiquidBackdrop(): LiquidBackdrop? = rememberGlassBackdrop()

@Composable
internal fun rememberGlassBackdrop(): LiquidBackdrop? {
    val tokens = LocalNckikTheme.current
    if (liquidMode(Build.VERSION.SDK_INT, tokens.lowMotion) == LiquidMode.Static) return null
    // 窗口不可见时释放采样层，返回前台后按当前列表位置重建。
    val state by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    if (!state.isAtLeast(Lifecycle.State.STARTED)) return null
    val layer = rememberGraphicsLayer()
    return remember(layer) { LiquidBackdrop(layer) }
}

// 此修饰符仅用于背景兄弟节点，列表已有自己的录制入口。
internal fun Modifier.liquidBackdropSource(backdrop: LiquidBackdrop?): Modifier {
    if (backdrop == null) return this
    return onGloballyPositioned(backdrop::place).drawWithContent {
        if (backdrop.readers == 0) {
            drawContent()
        } else {
            backdrop.layer.record { this@drawWithContent.drawContent() }
            backdrop.markDirty()
            drawLayer(backdrop.layer)
        }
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
uniform float darkSurface;

// 依据已模糊的局部亮度平滑保护文字对比度，避免整块玻璃随单个亮点闪动。
half4 adaptTone(half4 c) {
    float y = dot(float3(c.rgb), float3(0.2126, 0.7152, 0.0722));
    float glare = mix(float(c.a) - y, y, darkSurface);
    float weight = smoothstep(0.20, 0.46, glare) * 0.11;
    return half4(mix(c.rgb, half3((1.0 - darkSurface) * c.a), half(weight)), c.a);
}

// 有限斜率的圆弧近似，边缘不再因开方精度丢失产生突跳。
float circleMap(float x) {
    return (1.0 - sqrt(max(0.04, 1.0 - 0.96 * x * x))) * 1.25;
}

half4 main(float2 pixel) {
    float2 p = pixel - float2(padding) - extent;
    float radius = radiusAt(p);
    float sd = sdRoundedRect(p, radius);
    if (sd > 0.0) return half4(0.0);
    if (sd <= -heightPx) return adaptTone(content.eval(pixel));
    float curvature = circleMap(smoothstep(-heightPx, 0.0, sd));
    float2 shift = -gradSdRoundedRect(p, radius) * (curvature * amountPx);
    float2 uv = pixel + shift;
"""

private const val Refraction = LensBody + """
    return adaptTone(content.eval(uv));
}
"""

// 采用三通道 RGB 光学色散替代七次全纹理采样，兼顾边缘棱镜质感与高帧率。
private const val RefractionWithDispersion = LensBody + """
    float2 spread = shift * dispersion * (0.055 + 0.16 * abs(p.x * p.y / max(extent.x * extent.y, 1.0)));
    half4 red = content.eval(uv + spread);
    half4 green = content.eval(uv);
    half4 blue = content.eval(uv - spread);
    half a = (red.a + green.a + blue.a) * 0.333333;
    return adaptTone(half4(min(half3(red.r, green.g, blue.b), half3(a)), a));
}
"""

private const val DirectionalHighlight = """
$RoundedRectSdf
half4 main(float2 pixel) {
    float2 p = pixel - extent;
    float2 grad = gradSdRoundedRect(p, radiusAt(p));
    float d = dot(grad, float2(-0.68, -0.73));
    float intensity = (0.035 + 0.965 * pow(abs(d), 2.8)) * (d >= 0.0 ? 1.0 : 0.35);
    return half4(intensity);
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

    fun highlight(size: Size, radii: FloatArray): Brush =
        ShaderBrush(program("光泽", DirectionalHighlight, size, radii))

    fun refract(size: Size, radii: FloatArray, lens: LiquidLens, padding: Float, dark: Boolean): RenderEffect {
        val shader = if (lens.dispersion > 0f) {
            program("RefractionWithDispersion", RefractionWithDispersion, size, radii).apply {
                setFloatUniform("dispersion", lens.dispersion)
            }
        } else program("Refraction", Refraction, size, radii)
        shader.setFloatUniform("darkSurface", if (dark) 1f else 0f)
        shader.setFloatUniform("padding", padding)
        shader.setFloatUniform("heightPx", lens.height)
        shader.setFloatUniform("amountPx", lens.amount)
        return RenderEffect.createRuntimeShaderEffect(shader, "content")
    }
}

// 在模糊后的每个位置压缩亮度。深色界面压低亮部，浅色界面抬高暗部。
// 保留色差与透明度，不读回像素，也不依赖亮度阈值切换主题。
internal fun glassContrastMatrix(dark: Boolean): FloatArray {
    val gain = if (dark) .46f else .48f
    val offset = if (dark) 0f else 1f - gain
    return vibrancyMatrix(saturation = 1.08f, brightness = 0f).apply {
        for (row in 0..2) {
            for (col in 0..2) this[row * 5 + col] *= gain
            this[row * 5 + 4] = offset * 255f
        }
    }
}

@RequiresApi(31)
private fun vibrantBlur(blurPx: Float, dark: Boolean): RenderEffect {
    val blurred = RenderEffect.createBlurEffect(blurPx, blurPx, Shader.TileMode.CLAMP)
    return RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(glassContrastMatrix(dark)), blurred)
}

private class SampleCache {
    var revision: Int = -1
    var offset: Offset = Offset.Unspecified
    var padded: IntSize = IntSize.Zero
    var background: Color = Color.Unspecified
}

@Composable
private fun Modifier.sampleBackdrop(
    shape: Shape,
    source: LiquidBackdrop,
    spec: GlassSpec,
    liquid: Boolean,
    opacity: State<Float>?,
): Modifier {
    val tokens = LocalNckikTheme.current
    val mode = spec.sampleMode(Build.VERSION.SDK_INT, tokens.lowMotion, hasBackdrop = true)
    if (Build.VERSION.SDK_INT < 31 || mode == LiquidMode.Static) return this
    DisposableEffect(source) {
        source.readers++
        onDispose { source.readers-- }
    }
    val sample = rememberGraphicsLayer()
    val shaders = if (Build.VERSION.SDK_INT >= 33 && mode == LiquidMode.Lens) remember { LiquidShaders() } else null
    var placement by remember(source) { mutableStateOf<Placement?>(null) }
    // 播放进度等前景更新不应导致重新构建背景滤镜。
    val background = tokens.base
    val dark = tokens.isDark
    // 毛玻璃高半径模糊采用 0.25 倍降采样，液态玻璃背景折射采用 0.5 倍降采样，前景文字始终保持原生分辨率。
    val sampleScale = when {
        !liquid || tokens.glassQuality == "standard" -> .25f
        tokens.glassQuality == "high" -> .75f
        Build.VERSION.SDK_INT < 33 || Runtime.getRuntime().availableProcessors() <= 4 -> .33f
        else -> .5f
    }
    // 新背景源可能拥有相同的修订号和尺寸，不可沿用上一页的采样。
    val cache = remember(sample, source, sampleScale, spec) { SampleCache() }
    return then(remember(sample, cache, shape, source, spec, liquid, opacity, background, dark, sampleScale) {
        Modifier.onGloballyPositioned {
            val origin = it.positionInRoot()
            val current = placement
            if (current == null || current.coordinates !== it || current.origin != origin) {
                placement = Placement(it, origin)
            }
        }.drawWithCache {
            val validSize = size.width >= 1f && size.height >= 1f
            val scaledSize = Size(size.width * sampleScale, size.height * sampleScale)
            val blur = (spec.blur.toPx() * sampleScale).coerceAtLeast(.5f)
            val pad = ceil(blur * 2f).toInt().coerceAtLeast(2)
            val padded = if (validSize) {
                IntSize(
                    (ceil(scaledSize.width).toInt() + pad * 2).coerceAtLeast(1),
                    (ceil(scaledSize.height).toInt() + pad * 2).coerceAtLeast(1),
                )
            } else IntSize.Zero
            if (validSize) {
                val base = if (liquid) vibrantBlur(blur, dark)
                    else RenderEffect.createBlurEffect(blur, blur, Shader.TileMode.CLAMP)
                val lens = liquidLens(
                    scaledSize.minDimension,
                    spec.height.toPx() * sampleScale,
                    spec.amount.toPx() * sampleScale,
                    spec.dispersion,
                )
                val effect = if (Build.VERSION.SDK_INT >= 33 && shaders != null && lens.amount > 0f && shape is CornerBasedShape) {
                    val fullRadii = shape.radii(size, this, layoutDirection)
                    val scaledRadii = FloatArray(fullRadii.size) { fullRadii[it] * sampleScale }
                    runCatching {
                        RenderEffect.createChainEffect(shaders.refract(scaledSize, scaledRadii, lens, pad.toFloat(), dark), base)
                    }.getOrDefault(base)
                } else base
                sample.renderEffect = effect.asComposeRenderEffect()
            }
            onDrawWithContent {
                val offset = placement?.let { source.offsetTo(it.coordinates) }
                val alpha = opacity?.value ?: 1f
                if (validSize && alpha > 0f && offset != null && source.layer.size != IntSize.Zero &&
                    drawContext.canvas.nativeCanvas.isHardwareAccelerated
                ) {
                    sample.alpha = alpha
                    val rev = source.revision
                    if (cache.revision != rev || cache.offset != offset || cache.padded != padded || cache.background != background) {
                        // 仅当背景层发生重录或控件位置变化时更新降采样缓存，避免进度刷新反复触发着色器。
                        sample.record(padded) {
                            drawRect(background)
                            translate(pad.toFloat(), pad.toFloat()) {
                                scale(sampleScale, sampleScale, Offset.Zero) {
                                    translate(-offset.x, -offset.y) { drawLayer(source.layer) }
                                }
                            }
                        }
                        cache.revision = rev
                        cache.offset = offset
                        cache.padded = padded
                        cache.background = background
                    }
                    val inv = 1f / sampleScale
                    scale(inv, inv, Offset.Zero) {
                        translate(-pad.toFloat(), -pad.toFloat()) { drawLayer(sample) }
                    }
                }
                drawContent()
            }
        }
    })
}

@Composable
internal fun Modifier.renderGlass(
    shape: Shape,
    level: GlassLevel,
    fill: Color,
    borderWidth: Dp?,
    backdrop: LiquidBackdrop?,
    spec: GlassSpec,
    externalShadow: Boolean,
): Modifier {
    val tokens = LocalNckikTheme.current
    val blend = LocalGlassBlend.current
    val liquid = tokens.isLiquidGlass
    // 省电模式只绘制底色和单次描边，不创建渐变、阴影或着色器。
    if (liquid && tokens.lowMotion) {
        val edge = tokens.fg.copy(alpha = .08f + .10f * spec.highlight)
        return clip(shape).drawWithCache {
            val outline = shape.createOutline(size, layoutDirection, this)
            val stroke = Stroke((borderWidth ?: spec.border).toPx().coerceAtLeast(.5f) * 2f)
            onDrawWithContent {
                drawRect(fill)
                drawContent()
                drawOutline(outline, edge, style = stroke)
            }
        }
    }
    val frost = glassSpec(level, false)
    val strong = level == GlassLevel.Floating || level == GlassLevel.Sheet || level == GlassLevel.Elevated
    val shaders = if (Build.VERSION.SDK_INT >= 33 && liquid && !tokens.lowMotion &&
        (strong || (level == GlassLevel.Control && backdrop != null && spec.amount > 0.dp))
    ) {
        remember { LiquidShaders() }
    } else null
    val shade = Color.Black.copy(alpha = spec.shadowAlpha)
    // 低版本和没有背景源的悬浮控件需要更稳定的底色，避免后方文字直接穿透。
    val staticFloat = level == GlassLevel.Floating && !tokens.lowMotion &&
        (Build.VERSION.SDK_INT < 31 || backdrop == null)
    val surfaceFill = if (staticFloat && fill == tokens.glassFloating) {
        fill.copy(alpha = maxOf(fill.alpha, if (tokens.isDark) .88f else .90f))
    } else fill
    val depth = if (!externalShadow && spec.shadowAlpha > 0f && !tokens.lowMotion) {
        Modifier.shadow(8.dp, shape, clip = false, ambientColor = shade, spotColor = shade)
    } else Modifier
    // 过渡期间用同一份背景交叉淡化两种固定滤镜，避免逐帧重建模糊和折射程序。
    val surface = then(depth).clip(shape)
    val frosted = if (backdrop != null && (!liquid || blend != null)) {
        surface.sampleBackdrop(shape, backdrop, frost, false, null)
    } else surface
    val sampled = if (backdrop != null && liquid) {
        frosted.sampleBackdrop(shape, backdrop, spec, true, blend?.progress)
    } else frosted
    return sampled.drawWithCache {
        val outline = shape.createOutline(size, layoutDirection, this)
        fun stroke(width: Dp) = Stroke((borderWidth ?: width).toPx().coerceAtLeast(.5f) * 2f)
        val frostStroke = stroke(frost.border)
        val liquidStroke = stroke(spec.border)
        val frostTokens = blend?.frosted ?: tokens
        val frostFill = when (fill) {
            tokens.glassSheet -> frostTokens.glassSheet
            tokens.glassElevated -> frostTokens.glassElevated
            tokens.glassFloating -> if (staticFloat) frostTokens.glassFloating.copy(alpha = surfaceFill.alpha)
                else frostTokens.glassFloating
            tokens.glassCard -> frostTokens.glassCard
            tokens.glassCardStrong -> frostTokens.glassCardStrong
            else -> fill
        }
        val frostEdge = if (!liquid || blend != null) Brush.verticalGradient(
            listOf(frostTokens.glassBorderTop, frostTokens.glassBorderBottom),
        ) else null
        val gleam = if (spec.diffuse > 0f || blend != null) Brush.verticalGradient(
            0f to Color.White, .36f to Color.White.copy(alpha = .32f), 1f to Color.Transparent,
            endY = minOf(size.height * .55f, 56.dp.toPx()).coerceAtLeast(1f),
        ) else null
        val diagonal = if (liquid) Brush.linearGradient(
            0f to Color.White, .32f to Color.White.copy(alpha = .38f), .60f to Color.White.copy(alpha = .08f),
            1f to Color.White.copy(alpha = .35f), end = Offset(size.width, size.height),
        ) else null
        val arc = if (liquid && strong && !tokens.lowMotion) Brush.radialGradient(
            listOf(Color.White.copy(alpha = .085f), Color.Transparent),
            center = Offset(size.width * .23f, -size.width * .18f),
            radius = (size.width * .18f + minOf(size.height * .62f, 76.dp.toPx())).coerceAtLeast(1f),
        ) else null
        val specular = if (Build.VERSION.SDK_INT >= 33 && shaders != null && shape is CornerBasedShape &&
            size.width >= 1f && size.height >= 1f
        ) {
            val radii = shape.radii(size, this, layoutDirection)
            runCatching { shaders.highlight(size, radii) }.getOrNull()
        } else null
        val inner = if (liquid && (strong || spec.amount > 0.dp)) Brush.verticalGradient(
            listOf(Color.Transparent, Color.Black.copy(alpha = if (tokens.isDark) .10f else .07f)),
        ) else null
        val innerStroke = Stroke(liquidStroke.width + 3.dp.toPx())
        onDrawWithContent {
            val strength = blend?.progress?.value ?: if (liquid) 1f else 0f
            drawRect(if (blend == null) surfaceFill else lerp(frostFill, surfaceFill, strength))
            if (gleam != null) drawRect(gleam, alpha = frost.diffuse + (spec.diffuse - frost.diffuse) * strength)
            if (arc != null) drawOutline(outline, arc, alpha = strength, style = innerStroke)
            if (inner != null) drawOutline(outline, inner, alpha = strength, style = innerStroke)
            drawContent()
            if (frostEdge != null) {
                drawOutline(outline, frostEdge, alpha = (1f - strength) * frost.highlight, style = frostStroke)
            }
            if (diagonal != null) {
                val light = if (specular != null && drawContext.canvas.nativeCanvas.isHardwareAccelerated) specular else diagonal
                drawOutline(outline, light, alpha = strength * tokens.glassBorderTop.alpha * spec.highlight, style = liquidStroke)
            }
        }
    }
}
