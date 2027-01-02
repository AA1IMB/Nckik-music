package com.nckik.music.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

object NckikIcons {
    private val heart = "M12 20.4 4.7 13.3C-0.2 8.4 6.8 2.1 12 7.1c5.2-5 12.2 1.3 7.3 6.2Z"
    private val repeat = "M16.8 4.7 19.6 7.5 16.8 10.3M4.4 11.5v-1a3 3 0 0 1 3-3h12.2" +
        "M7.2 19.3 4.4 16.5 7.2 13.7M19.6 12.5v1a3 3 0 0 1-3 3H4.4"

    val SourceCloud = icon("SourceCloud", "M7 18.5a4.5 4.5 0 0 1-.9-8.9 6 6 0 0 1 11.7.3 4.35 4.35 0 0 1-.3 8.6Z")
    val SourceMusic = icon("SourceMusic", "M13 16.5V4l6 3v4l-6-3M13 16.5a4 3.2 0 1 1-8 0 4 3.2 0 1 1 8 0Z")
    val SourceVideo = icon("SourceVideo", "M8 3l3 3m5-3-3 3M6 6h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3ZM9 12v2m6-2v2")
    val SourceLibrary = icon("SourceLibrary", "M3 6.5a2 2 0 0 1 2-2h4l2.5 2.5H19a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM8 14v1m4-4v5m4-3v2")

    val Play = icon("Play", "M8.2 5.95c0-1.08 1.18-1.74 2.1-1.18l9.1 5.55c.88.54.88 1.82 0 2.36l-9.1 5.55c-.92.56-2.1-.1-2.1-1.18Z", filled = true)
    val Pause = icon("Pause", "M8.1 5h.6a1.6 1.6 0 0 1 1.6 1.6v10.8A1.6 1.6 0 0 1 8.7 19h-.6a1.6 1.6 0 0 1-1.6-1.6V6.6A1.6 1.6 0 0 1 8.1 5Z" +
        "M15.3 5h.6a1.6 1.6 0 0 1 1.6 1.6v10.8a1.6 1.6 0 0 1-1.6 1.6h-.6a1.6 1.6 0 0 1-1.6-1.6V6.6A1.6 1.6 0 0 1 15.3 5Z", filled = true)
    val SkipPrev = icon("SkipPrev", "M11.5 6a1 1 0 0 0-1.56-.83L2.2 11.16a1.06 1.06 0 0 0 0 1.68l7.74 5.99A1 1 0 0 0 11.5 18V6Z" +
        "M21.5 6a1 1 0 0 0-1.56-.83l-7.74 5.99a1.06 1.06 0 0 0 0 1.68l7.74 5.99A1 1 0 0 0 21.5 18V6Z", filled = true)
    val SkipNext = icon("SkipNext", "M2.5 6a1 1 0 0 1 1.56-.83l7.74 5.99a1.06 1.06 0 0 1 0 1.68l-7.74 5.99A1 1 0 0 1 2.5 18V6Z" +
        "M12.5 6a1 1 0 0 1 1.56-.83l7.74 5.99a1.06 1.06 0 0 1 0 1.68l-7.74 5.99A1 1 0 0 1 12.5 18V6Z", filled = true)
    val MoreVert = icon("MoreVert", "M10.5 5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z" +
        "M10.5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z" +
        "M10.5 19a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z", filled = true)
    val More = icon("More", "M5 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3Z" +
        "M12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3Z" +
        "M19 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3Z", filled = true)
    val HeartOutline = icon("HeartOutline", heart)
    val HeartFilled = icon("HeartFilled", heart, filled = true)
    val Queue = icon("Queue", "M4 6h16M4 11.5h16M4 17h9m3-2v5l4-2.5Z")
    val Sun = icon("Sun", "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5")
    val Account = icon("Account", "M15.8 7.5a3.8 3.8 0 1 1-7.6 0 3.8 3.8 0 1 1 7.6 0ZM4.5 20a7.5 6 0 0 1 15 0")
    val Settings = icon("Settings", "M14.85 12a2.85 2.85 0 1 0-5.7 0 2.85 2.85 0 1 0 5.7 0Z" +
        "M9.05 5.87Q9.7 5.49 9.85 4.8L10.06 3.87Q10.21 3.18 11.28 3.18H12.72Q13.79 3.18 13.94 3.87L14.15 4.8Q14.3 5.49 14.95 5.87L15.83 6.37Q16.48 6.75 17.16 6.54L18.06 6.25Q18.74 6.04 19.28 6.97L19.99 8.21Q20.53 9.14 20.01 9.62L19.3 10.26Q18.78 10.74 18.78 11.5V12.5Q18.78 13.26 19.3 13.74L20.01 14.38Q20.53 14.86 19.99 15.79L19.28 17.03Q18.74 17.96 18.06 17.75L17.16 17.46Q16.48 17.25 15.83 17.63L14.95 18.13Q14.3 18.51 14.15 19.2L13.94 20.13Q13.79 20.82 12.72 20.82H11.28Q10.21 20.82 10.06 20.13L9.85 19.2Q9.7 18.51 9.05 18.13L8.17 17.63Q7.52 17.25 6.84 17.46L5.94 17.75Q5.26 17.96 4.72 17.03L4.01 15.79Q3.47 14.86 3.99 14.38L4.7 13.74Q5.22 13.26 5.22 12.5V11.5Q5.22 10.74 4.7 10.26L3.99 9.62Q3.47 9.14 4.01 8.21L4.72 6.97Q5.26 6.04 5.94 6.25L6.84 6.54Q7.52 6.75 8.17 6.37Z")
    val Lyrics = icon("Lyrics", "M4 5.5h16v10H9l-5 3.5ZM8 9h8m-8 3.5h5")
    val OutputDevice = icon("OutputDevice", "M3 9h3.5L11 5v14l-4.5-4H3ZM14.5 9a4.2 4.2 0 0 1 0 6m3-9a8.4 8.4 0 0 1 0 12")
    val SleepTimer = icon("SleepTimer", "M9 2.8h6m-3 0v3M18 7l1.6-1.6M19.7 13a7.7 7.7 0 1 1-15.4 0 7.7 7.7 0 0 1 15.4 0ZM12 9.2v4l2.6 1.6")
    val Check = icon("Check", "M5 12l4.5 4.5L19 7")
    val ModeSeq = icon("ModeSeq", "M4.5 7h15M4.5 12h15M4.5 17h8M17.5 14.5v5.5M15 17.5l2.5 2.5 2.5-2.5")
    val ModeLoop = icon("ModeLoop", repeat)
    val ModeOne = icon("ModeOne", repeat + "M11.1 10.6l1.2-.8v4.5")
    val ModeShuffle = icon("ModeShuffle", "M4 7h2.5c1.5 0 2.6.8 3.5 2.1l3.8 5.8c.9 1.3 2 2.1 3.5 2.1H20" +
        "M4 17h2.5c1.5 0 2.6-.8 3.5-2.1l.7-1.1M13.3 10.2l.7-1.1c.9-1.3 2-2.1 3.5-2.1H20M17.3 4.5 20 7l-2.7 2.5m0 5L20 17l-2.7 2.5")
    val Folder = icon("Folder", "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z")
    val ArrowBack = icon("ArrowBack", "M19 12H5m6-6-6 6 6 6")
    val Close = icon("Close", "m6 6 12 12M18 6 6 18")
    val Search = icon("Search", "M15.8 15.8 20 20M10.8 17.6a6.8 6.8 0 1 0 0-13.6 6.8 6.8 0 0 0 0 13.6Z")
    val QrCode = icon("QrCode", "M4 4h6v6H4Zm10 0h6v6h-6ZM4 14h6v6H4Zm10 0v3h3v3h3v-6m-6 6h.01")
    val ImportDoc = icon("ImportDoc", "M12 3v11m-4-4 4 4 4-4M5 14v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5")
    val ExportDoc = icon("ExportDoc", "M12 15V4m-4 4 4-4 4 4M5 14v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5")
    val Refresh = icon("Refresh", "M20 11a8 8 0 1 0-1.6 6M20 5v6h-6")
    val Fullscreen = icon("Fullscreen", "M4 9V5a1 1 0 0 1 1-1h4m6 0h4a1 1 0 0 1 1 1v4m0 6v4a1 1 0 0 1-1 1h-4m-6 0H5a1 1 0 0 1-1-1v-4")
    val ChevronRight = icon("ChevronRight", "m9 6 6 6-6 6")
    val MusicNote = icon("MusicNote", "M10 17V5l10-2v12m-10 2c0 1.4-1.6 2.6-3.5 2.6S3 18.4 3 17s1.6-2.6 3.5-2.6S10 15.6 10 17Zm10-2c0 1.4-1.6 2.6-3.5 2.6S13 16.4 13 15s1.6-2.6 3.5-2.6S20 13.6 20 15Z")
    val BarChart = icon("BarChart", "M5 19V11M12 19V5M19 19V8.5")
    val Share = icon("Share", "M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13")

    private fun icon(name: String, path: String, filled: Boolean = false): ImageVector {
        val ink = SolidColor(Color.Black)
        return ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).addPath(
            pathData = addPathNodes(path),
            fill = ink.takeIf { filled },
            stroke = ink.takeUnless { filled },
            strokeLineWidth = 1.75f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
        ).build()
    }
}
