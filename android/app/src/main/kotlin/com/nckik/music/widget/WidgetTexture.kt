package com.nckik.music.widget

import android.graphics.Bitmap
import android.os.Build
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import com.nckik.music.ui.components.artworkShade
import com.nckik.music.ui.components.softenCover
import kotlin.math.roundToInt

// 桌面只绘制流光纹理的静态帧，切歌或调整参数后更新，暂停不重复计算。
internal fun widgetTexture(cover: Bitmap, blur: Int, strength: Int, flowing: Boolean): Bitmap? {
    if (cover.isRecycled) return null
    // 播放服务已将通知封面裁为正方形，直接缩采样生成流光底图。
    val texture = softenCover(cover, 48f, gaussian = true, strength = blur)
    if (texture.config == Bitmap.Config.HARDWARE) return null
    val background = Bitmap.createBitmap(256, 112, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(background)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    val scale = 256f / texture.width
    paint.shader = BitmapShader(texture, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
        setLocalMatrix(Matrix().apply {
            setScale(scale, scale)
            postTranslate(0f, -72f)
        })
    }
    val radius = if (Build.VERSION.SDK_INT >= 31) 0f else 17f
    canvas.drawRoundRect(0f, 0f, 256f, 112f, radius, radius, paint)
    val colors = artworkShade(strength, flowing, dark = true).map {
        // 白色前景在浅色封面上也需要足够对比度。
        Color.argb((it.coerceAtLeast(.60f) * 255).roundToInt(), 0, 0, 0)
    }.toIntArray()
    paint.shader = LinearGradient(0f, 0f, 0f, 112f, colors, floatArrayOf(0f, .38f, 1f), Shader.TileMode.CLAMP)
    canvas.drawRoundRect(0f, 0f, 256f, 112f, radius, radius, paint)
    return background
}
