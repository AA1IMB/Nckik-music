package com.nckik.music.ui.components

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
import kotlin.math.sin
import kotlin.math.cos
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.translate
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
    // 低频移动缓存渐变，暂停保留相位，不驱动整页重组。
    val phase = remember { mutableFloatStateOf(0f) }
    LaunchedEffect(flowingLight, lowMotion, isPlaying) {
        if (!flowingLight || lowMotion) phase.floatValue = 0f
        if (!flowingLight || lowMotion || !isPlaying) return@LaunchedEffect
        var last = withFrameNanos { it }
        while (true) {
            delay(45)
            withFrameNanos { now ->
                phase.floatValue = (phase.floatValue + (now - last).coerceIn(0L, 100_000_000L) * 2.2e-10f) % 6.2831855f
                last = now
            }
        }
    }
    val accent by animateColorAsState(
        tokens.ac, if (lowMotion) snap() else tween(NckikMotion.BackdropTransitionDurationMs),
        label = "舞台主题色",
    )
    Box(modifier.fillMaxSize().clipToBounds().background(base)) {
        Crossfade(cover, animationSpec = if (lowMotion) snap() else tween(NckikMotion.BackdropTransitionDurationMs), label = "封面背景") { artwork ->
            if (artwork != null) {
                // 切歌时仅执行一次低分辨率预柔化，避免每帧在全屏放大图像上运行 72dp 高斯模糊。
                val image = remember(artwork) { softenCover(artwork).asImageBitmap() }
                val scrim = remember(dark) {
                    Brush.verticalGradient(
                        0f to shade.copy(alpha = .82f),
                        .38f to shade.copy(alpha = if (dark) .74f else .76f),
                        1f to shade.copy(alpha = .84f),
                    )
                }
                Box(Modifier.fillMaxSize()) {
                    Image(
                        image,
                        contentDescription = null,
                        modifier = Modifier.fillMaxSize().graphicsLayer {
                            scaleX = 1.42f
                            scaleY = 1.42f
                        },
                        contentScale = ContentScale.Crop,
                    )
                    Box(Modifier.matchParentSize().background(scrim))
                }
            }
        }
        Box(Modifier.matchParentSize().drawWithCache {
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
                val t = phase.floatValue
                val shift = Offset(size.width * .13f * sin(t), size.height * .08f * (1f - cos(t)))
                val bleed = Offset(size.width * .14f, size.height * .17f)
                val bounds = androidx.compose.ui.geometry.Size(size.width + 2 * bleed.x, size.height + 2 * bleed.y)
                translate(shift.x, shift.y) { drawRect(top, -bleed, bounds) }
                translate(-shift.x, shift.y * .5f) { drawRect(side, -bleed, bounds) }
                translate(-shift.x, -shift.y) { drawRect(bottom, -bleed, bounds) }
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

private fun softenCover(source: Bitmap, edge: Float = 36f): Bitmap {
    val scale = edge / maxOf(source.width, source.height)
    val width = (source.width * scale).roundToInt().coerceAtLeast(1)
    val height = (source.height * scale).roundToInt().coerceAtLeast(1)
    val scaled = Bitmap.createScaledBitmap(source, width, height, true)
    val readable = if (scaled.config == Bitmap.Config.HARDWARE) {
        scaled.copy(Bitmap.Config.ARGB_8888, false) ?: return scaled
    } else scaled
    val pixels = IntArray(width * height)
    readable.getPixels(pixels, 0, width, 0, 0, width, height)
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
