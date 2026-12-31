package com.nckik.music.ui.sheets

import kotlin.math.abs

internal data class QrSize(val width: Int, val height: Int) {
    val shortSide get() = minOf(width, height)
    val longSide get() = maxOf(width, height)
}

internal data class QrStreams(val preview: QrSize, val analysis: QrSize)

// 同尺寸的预览与解码流可共用中央正方形视野。优先选择预览级分辨率，避免双流占用过大。
internal fun qrStreams(previews: List<QrSize>, frames: List<QrSize>): QrStreams {
    fun List<QrSize>.bounded() = filter { it.longSide <= 1280 && it.shortSide <= 720 }.ifEmpty { this }
    val textures = previews.bounded()
    val images = frames.bounded()
    val shared = textures.intersect(images.toSet()).filter { it.shortSide >= 480 }
    val frame = shared.ifEmpty { images }.minBy {
        abs(it.shortSide - 720) + abs(it.longSide - 960)
    }
    val preview = textures.minWith(compareBy<QrSize>(
        { abs(it.width.toDouble() / it.height - frame.width.toDouble() / frame.height) },
        { abs(it.width - frame.width) + abs(it.height - frame.height) },
    ))
    return QrStreams(preview, frame)
}

internal data class QrTransform(val scaleX: Float, val scaleY: Float, val rotation: Int)

internal fun qrTransform(buffer: QrSize, view: QrSize, sensorDegrees: Int, displayDegrees: Int): QrTransform {
    // TextureView 已按传感器方向转正，并将画面拉伸到控件大小。先还原比例，再补偿屏幕旋转。
    val sensorSwaps = sensorDegrees % 180 != 0
    val width = if (sensorSwaps) buffer.height else buffer.width
    val height = if (sensorSwaps) buffer.width else buffer.height
    val displaySwaps = displayDegrees % 180 != 0
    val fill = maxOf(
        view.width.toFloat() / (if (displaySwaps) height else width),
        view.height.toFloat() / (if (displaySwaps) width else height),
    )
    return QrTransform(width * fill / view.width, height * fill / view.height, -displayDegrees)
}
