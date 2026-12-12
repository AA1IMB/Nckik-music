package com.nckik.music.ui.components

internal fun shouldDismissSheet(offsetPx: Float, velocityY: Float, heightPx: Float, density: Float): Boolean {
    if (heightPx <= 0f || density <= 0f) return false
    return offsetPx > minOf(heightPx * .22f, 130f * density) ||
        (offsetPx >= 28f * density && velocityY >= 900f * density)
}
