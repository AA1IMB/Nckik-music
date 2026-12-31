package com.nckik.music.ui.sheets

import org.junit.Assert.*
import org.junit.Test

class QrPreviewGeometryTest {
    private val square = QrSize(480, 480)
    private val standard = QrSize(640, 480)

    @Test fun portraitDoesNotRotateAnAlreadyUprightPreview() {
        for (sensor in listOf(90, 270)) {
            val transform = qrTransform(standard, square, sensor, 0)
            assertEquals(0, transform.rotation)
            assertEquals(1f, transform.scaleX, 0.0001f)
            assertEquals(4f / 3f, transform.scaleY, 0.0001f)
        }
    }

    @Test fun allRotationsKeepPixelsSquareAndFillTheViewWithoutLetterboxing() {
        val rightAngles = listOf(0, 90, 180, 270)
        for (buffer in listOf(standard, QrSize(1280, 720), QrSize(480, 640))) {
            for (view in listOf(square, QrSize(360, 640), QrSize(640, 360))) {
                for (sensor in rightAngles) for (rotation in rightAngles) {
                    val result = qrTransform(buffer, view, sensor, rotation)
                    assertEquals(-rotation, result.rotation)
                    val scaledWidth = view.width * result.scaleX
                    val scaledHeight = view.height * result.scaleY
                    val width = if (rotation % 180 == 0) scaledWidth else scaledHeight
                    val height = if (rotation % 180 == 0) scaledHeight else scaledWidth
                    val aspect = if ((sensor - rotation) % 180 == 0) buffer.width.toFloat() / buffer.height
                        else buffer.height.toFloat() / buffer.width
                    assertEquals(aspect, width / height, .0001f)
                    assertEquals(1f, minOf(width / view.width, height / view.height), .0001f)
                }
            }
        }
    }

    @Test fun preferSharedPreviewSizeOverSeparateHigherResolutions() {
        val large = QrSize(3840, 2160)
        val pair = qrStreams(listOf(large, standard, QrSize(1280, 720)), listOf(large, standard, QrSize(960, 720)))
        assertEquals(QrStreams(standard, standard), pair)
    }

    @Test fun preferMatchingAspectWhenExactSizeIsMissing() {
        val larger = QrSize(960, 720)
        assertEquals(QrStreams(larger, standard), qrStreams(listOf(QrSize(640, 360), larger), listOf(standard)))
    }
}
