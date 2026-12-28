package com.nckik.music.ui.components

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import com.nckik.music.audio.desktopLyricArgb

internal fun lyricFillColor(choice: String, cover: String?, ink: Color): Color {
    val raw = if (choice == "cover") cover.orEmpty() else choice
    val tint = desktopLyricArgb(raw)?.let { Color(it) } ?: return ink
    // 播放页以黑白前景标识背景明暗，只在颜色过于接近底色时修正。
    val dark = ink.luminance() > .5f
    for (step in 0..10) {
        val color = lerp(tint, ink, step / 10f)
        if (if (dark) color.luminance() >= .32f else color.luminance() <= .17f) return color
    }
    return ink
}
