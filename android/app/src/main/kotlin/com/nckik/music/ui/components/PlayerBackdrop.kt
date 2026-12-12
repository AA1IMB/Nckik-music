package com.nckik.music.ui.components

import android.graphics.Bitmap
import android.os.Build
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nckik.music.audio.RhythmFrame
import com.nckik.music.ui.theme.LocalNckikTheme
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
) {
    val tokens = LocalNckikTheme.current
    val shade = if (dark) Color.Black else Color.White
    val base = remember(tokens.base, dark) { readableBackdropColor(tokens.base, shade, dark) }
    val accent = remember(tokens.ac, dark) { readableBackdropColor(tokens.ac, shade, dark) }
    Box(modifier.fillMaxSize().clipToBounds().background(base)) {
        Crossfade(cover, animationSpec = tween(if (lowMotion) 0 else 270), label = "封面背景") { artwork ->
            if (artwork != null) {
                val image = remember(artwork) {
                    (if (Build.VERSION.SDK_INT >= 31) artwork else softenCover(artwork)).asImageBitmap()
                }
                val blur = if (Build.VERSION.SDK_INT >= 31) Modifier.blur(72.dp, BlurredEdgeTreatment.Unbounded) else Modifier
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
                        }.then(blur),
                        contentScale = ContentScale.Crop,
                    )
                    Box(Modifier.matchParentSize().background(scrim))
                }
            }
        }
        Box(Modifier.matchParentSize().drawWithCache {
            val strength = if (cover == null || Build.VERSION.SDK_INT < 31) 1f else .55f
            val top = Brush.radialGradient(
                listOf(accent.copy(alpha = tokens.acA1 * strength), Color.Transparent),
                center = Offset(size.width * .34f, size.height * .12f),
                radius = size.maxDimension * .63f,
            )
            val bottom = Brush.radialGradient(
                listOf(accent.copy(alpha = tokens.acA2 * strength), Color.Transparent),
                center = Offset(size.width * .83f, size.height * .89f),
                radius = size.maxDimension * .57f,
            )
            onDrawBehind {
                drawRect(top)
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

private fun softenCover(source: Bitmap): Bitmap {
    val scale = 36f / maxOf(source.width, source.height)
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
