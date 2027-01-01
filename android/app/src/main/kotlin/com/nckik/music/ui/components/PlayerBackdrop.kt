package com.nckik.music.ui.components

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import android.graphics.Bitmap
import android.os.Build
import androidx.compose.ui.draw.blur
import com.nckik.music.storage.CustomBackdropConfig
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.withFrameNanos
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.requiredSize
import kotlin.math.hypot
import kotlin.math.exp
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nckik.music.audio.RhythmFrame
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikMotion
import kotlin.math.roundToInt

@Composable
fun PlayerBackdrop(
    cover: Bitmap?,
    dark: Boolean,
    rhythmFrame: () -> RhythmFrame,
    isPlaying: Boolean,
    lowMotion: Boolean,
    ambientAccent: Color,
    coverCenterY: Dp,
    modifier: Modifier = Modifier,
    customBackdrop: Bitmap? = null,
    customBackdropConfig: CustomBackdropConfig = CustomBackdropConfig(),
    flowingLight: Boolean = false,
    flowStrength: Int = 34,
    flowBlur: Int = 100,
    flowSpeed: Int = 100,
) {
    val tokens = LocalNckikTheme.current
    val shade = if (dark) Color.Black else Color.White
    val base = remember(tokens.base, dark) { readableBackdropColor(tokens.base, shade, dark) }
    if (customBackdrop != null) {
        val config = customBackdropConfig.normalized()
        val blurDp = config.blurDp
        val image = remember(customBackdrop, blurDp) {
            if (Build.VERSION.SDK_INT < 31 && blurDp > 0f) {
                softenCover(customBackdrop, (960f / blurDp).coerceIn(40f, 320f)).asImageBitmap()
            } else customBackdrop.asImageBitmap()
        }
        val dim = config.dimAlpha.coerceIn(.25f, .85f)
        val edge = (dim + .14f).coerceAtMost(.95f)
        Box(modifier.fillMaxSize().clipToBounds().background(base)) {
            val layer = if (Build.VERSION.SDK_INT >= 31 && blurDp > 0f && !lowMotion) {
                Modifier.blur(blurDp.dp)
            } else Modifier
            Image(image, null, Modifier.fillMaxSize().then(layer), contentScale = ContentScale.Crop)
            Box(Modifier.matchParentSize().background(Brush.verticalGradient(
                0f to shade.copy(alpha = edge),
                .4f to shade.copy(alpha = dim),
                1f to shade.copy(alpha = edge),
            )))
        }
        return
    }
    // 只旋转已模糊的纹理，暂停后从同一角度继续。
    val phase = remember { mutableFloatStateOf(0f) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle, flowingLight, lowMotion, isPlaying, cover != null, flowSpeed) {
        if (!flowingLight || flowSpeed <= 0 || lowMotion || !isPlaying || cover == null) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            // 重新可见时沿用角度，丢弃退到后台期间的时间差。
            var last = withFrameNanos { it }
            while (true) {
                delay(30)
                withFrameNanos { now ->
                    phase.floatValue = nextFlowAngle(phase.floatValue, now - last, flowSpeed)
                    last = now
                }
            }
        }
    }
    val accent by animateColorAsState(
        tokens.ac, if (lowMotion) snap() else tween(NckikMotion.BackdropTransitionDurationMs),
        label = "舞台主题色",
    )
    Box(modifier.fillMaxSize().clipToBounds().background(base)) {
        // 在后台只处理最新封面。准备期间沿用上张小纹理，避免快速切歌时保留多张原图。
        val blurKey = if (flowingLight) flowBlur else 0
        var texture by remember { mutableStateOf<ImageBitmap?>(null) }
        LaunchedEffect(cover, flowingLight, blurKey) {
            val source = cover
            texture = if (source == null) null else withContext(Dispatchers.Default) {
                if (flowingLight) {
                    val edge = minOf(source.width, source.height)
                    val square = Bitmap.createBitmap(source, (source.width - edge) / 2, (source.height - edge) / 2, edge, edge)
                    softenCover(square, 48f, gaussian = true, strength = blurKey).asImageBitmap()
                } else softenCover(source).asImageBitmap()
            }
        }
        Crossfade(texture, animationSpec = if (lowMotion) snap() else tween(if (flowingLight) 1000 else NckikMotion.BackdropTransitionDurationMs), label = "封面背景") { image ->
            if (image != null) {
                val scrim = remember(dark, flowingLight, flowStrength) {
                    val gradient = artworkShade(flowStrength, flowingLight, dark)
                    Brush.verticalGradient(
                        0f to shade.copy(alpha = gradient[0]),
                        .38f to shade.copy(alpha = gradient[1]),
                        1f to shade.copy(alpha = gradient[2]),
                    )
                }
                BoxWithConstraints(Modifier.fillMaxSize()) {
                    val layer = if (flowingLight) {
                        val side = hypot(maxWidth.value, maxHeight.value).dp + 2.dp
                        Modifier.requiredSize(side).graphicsLayer { rotationZ = phase.floatValue }
                    } else Modifier.fillMaxSize().graphicsLayer { scaleX = 1.42f; scaleY = 1.42f }
                    Image(image, null, layer, contentScale = ContentScale.Crop)
                    Box(Modifier.matchParentSize().background(scrim))
                }
            }
        }
        if (!flowingLight || cover == null) Box(Modifier.matchParentSize().drawWithCache {
            val themeLight = readableBackdropColor(accent, shade, dark)
            val coverLight = readableBackdropColor(ambientAccent, shade, dark)
            fun glow(color: Color, opacity: Float, x: Float, y: Float, extent: Float) = Brush.radialGradient(
                listOf(color.copy(alpha = opacity.coerceIn(0f, .46f)), color.copy(alpha = 0f)),
                center = Offset(size.width * x, size.height * y), radius = size.maxDimension * extent,
            )
            val top = glow(coverLight, tokens.acA1 * 1.25f, .23f, .13f, .72f)
            val side = glow(lerp(coverLight, themeLight, .48f), tokens.acA1, .98f, .49f, .65f)
            val bottom = glow(themeLight, tokens.acA2 * 1.4f, .32f, .95f, .63f)
            onDrawBehind {
                drawRect(top)
                drawRect(side)
                drawRect(bottom)
            }
        })
        RhythmBackdrop(
            rhythmFrame, tokens.customTheme.rhythm, isPlaying, lowMotion,
            ambientAccent, coverCenterY, Modifier.matchParentSize(),
        )
    }
}

private fun readableBackdropColor(color: Color, shade: Color, dark: Boolean): Color {
    // 约束最亮和最暗的通道，叠加渐变时仍为七成透明度的文字留出对比度。
    val excursion = if (dark) maxOf(color.red, color.green, color.blue)
    else 1f - minOf(color.red, color.green, color.blue)
    val allowed = if (dark) .28f else .24f
    if (excursion <= allowed) return color
    val weight = allowed / excursion
    return Color(
        shade.red + (color.red - shade.red) * weight,
        shade.green + (color.green - shade.green) * weight,
        shade.blue + (color.blue - shade.blue) * weight,
    )
}

// 播放页和桌面小组件共用明暗曲线，亮部位于画面上方约三分之一处。
internal fun artworkShade(strength: Int, flowing: Boolean, dark: Boolean): FloatArray {
    if (!flowing) return floatArrayOf(.82f, if (dark) .74f else .76f, .84f)
    val adjust = (34 - strength.coerceIn(15, 50)) / 100f
    return floatArrayOf(.71f + adjust, .62f + adjust, .74f + adjust)
}

internal fun softenCover(source: Bitmap, edge: Float = 36f, gaussian: Boolean = false, strength: Int = 100): Bitmap {
    val scale = edge / maxOf(source.width, source.height)
    val width = (source.width * scale).roundToInt().coerceAtLeast(1)
    val height = (source.height * scale).roundToInt().coerceAtLeast(1)
    val scaled = Bitmap.createScaledBitmap(source, width, height, true)
    val readable = if (scaled.config == Bitmap.Config.HARDWARE) {
        scaled.copy(Bitmap.Config.ARGB_8888, false) ?: return scaled
    } else scaled
    val pixels = IntArray(width * height)
    readable.getPixels(pixels, 0, width, 0, 0, width, height)
    if (gaussian) return Bitmap.createBitmap(blurArtwork(pixels, width, strength), width, height, Bitmap.Config.ARGB_8888)
    val blurred = IntArray(pixels.size)
    for (y in 0 until height) {
        for (x in 0 until width) {
            var red = 0
            var green = 0
            var blue = 0
            for (dy in -3..3) {
                val row = (y + dy).coerceIn(0, height - 1) * width
                for (dx in -3..3) {
                    val pixel = pixels[row + (x + dx).coerceIn(0, width - 1)]
                    red += (pixel shr 16) and 0xff
                    green += (pixel shr 8) and 0xff
                    blue += pixel and 0xff
                }
            }
            blurred[y * width + x] = android.graphics.Color.rgb(red / 49, green / 49, blue / 49)
        }
    }
    return Bitmap.createBitmap(blurred, width, height, Bitmap.Config.ARGB_8888)
}

// 分离式高斯卷积。两次横向采样各转置一次，镜像边缘，避免暗框。
internal fun blurArtwork(pixels: IntArray, side: Int, strength: Int = 100): IntArray {
    require(side >= 2 && pixels.size == side * side)
    val sigma = side / 8.0 * (strength.coerceIn(60, 140) / 100.0)
    val radius = (3 * sigma).roundToInt()
    val weights = DoubleArray(2 * radius + 1) {
        val d = (it - radius) / sigma
        exp(-.5 * d * d)
    }
    val total = weights.sum()
    fun pass(input: IntArray): IntArray {
        val output = IntArray(input.size)
        for (y in 0 until side) for (x in 0 until side) {
            var r = 0.0
            var g = 0.0
            var b = 0.0
            for (i in weights.indices) {
                val column = x + i - radius
                val mirrored = when {
                    column < 0 -> -column - 1
                    column >= side -> 2 * side - column - 1
                    else -> column
                }
                val color = input[y * side + mirrored]
                val weight = weights[i]
                r += ((color ushr 16) and 255) * weight
                g += ((color ushr 8) and 255) * weight
                b += (color and 255) * weight
            }
            output[x * side + y] = (255 shl 24) or ((r / total).roundToInt() shl 16) or
                ((g / total).roundToInt() shl 8) or (b / total).roundToInt()
        }
        return output
    }
    return pass(pass(pixels))
}

internal fun nextFlowAngle(previous: Float, elapsedNs: Long, speed: Int): Float =
    (previous + elapsedNs.coerceIn(0L, 100_000_000L) * 4e-9f * (speed.coerceIn(0, 200) / 100f)) % 360f
