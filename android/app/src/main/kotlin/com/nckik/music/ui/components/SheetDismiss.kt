package com.nckik.music.ui.components

import kotlin.math.abs

internal fun shouldDismissSheet(offsetPx: Float, velocityY: Float, heightPx: Float, density: Float): Boolean {
    if (heightPx <= 0f || density <= 0f) return false
    return offsetPx > minOf(heightPx * .22f, 130f * density) ||
        (offsetPx >= 28f * density && velocityY >= 900f * density)
}

internal fun shouldStartSheetHandleDrag(dx: Float, dy: Float, touchSlop: Float): Boolean =
    dy > touchSlop && dy > abs(dx) * 1.25f

internal fun shouldCancelSheetHandleDrag(dx: Float, dy: Float, touchSlop: Float): Boolean =
    (abs(dx) > touchSlop || dy < -touchSlop) && !shouldStartSheetHandleDrag(dx, dy, touchSlop)

internal fun shouldCollapsePlayerStage(dx: Float, dy: Float, velocityY: Float, density: Float): Boolean {
    if (density <= 0f || dy <= 0f) return false
    if (dy <= abs(dx) * 1.25f) return false
    return dy >= 88f * density || (dy >= 36f * density && velocityY >= 900f * density)
}

internal fun shouldExpandMiniPlayer(dx: Float, dy: Float, velocityY: Float, density: Float): Boolean {
    if (density <= 0f || dy >= 0f) return false
    val upward = -dy
    if (upward <= abs(dx) * 1.25f) return false
    return upward >= 36f * density || (upward >= 12f * density && velocityY <= -680f * density)
}
