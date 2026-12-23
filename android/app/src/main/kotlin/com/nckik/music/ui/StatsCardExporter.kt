package com.nckik.music.ui

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import com.nckik.music.core.ListeningStats
import java.io.IOException
import java.text.BreakIterator
import java.time.LocalDate
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

enum class StatsCardStyle(val id: String, val label: String) {
    White("white", "白色"),
    Black("black", "黑色"),
}

enum class StatsCardAspect(val id: String, val label: String, val width: Int, val height: Int) {
    Portrait("portrait", "竖版 1080×1920", 1080, 1920),
    Square("square", "方形 1080×1080", 1080, 1080),
}

data class StatsCardOptions(
    val style: StatsCardStyle = StatsCardStyle.White,
    val aspect: StatsCardAspect = StatsCardAspect.Portrait,
    val hideSources: Boolean = false,
    val hideTitles: Boolean = false,
    val typeface: Typeface? = null,
)

internal object StatsSourceVisuals {
    fun label(source: String): String = when (source) {
        "local" -> "本地曲库"
        "netease" -> "网易云"
        "bilibili" -> "哔哩哔哩"
        "qqapp" -> "QQ 音乐"
        "kugou" -> "酷狗"
        "navidrome" -> "Navidrome"
        "webdav" -> "WebDAV"
        "lan" -> "局域网"
        else -> source
    }

    fun colorArgb(source: String): Int = when (source) {
        "local" -> 0xFF69B3FF.toInt()
        "netease" -> 0xFFEF5B5B.toInt()
        "bilibili" -> 0xFFFB7299.toInt()
        "qqapp" -> 0xFF31C27C.toInt()
        "kugou" -> 0xFF3B82F6.toInt()
        "navidrome" -> 0xFFF59E0B.toInt()
        "webdav" -> 0xFFA78BFA.toInt()
        "lan" -> 0xFF2DD4BF.toInt()
        else -> 0xFFE62024.toInt()
    }
}

private data class ReportSolidPalette(
    val bg: Int,
    val surface: Int,
    val chip: Int,
    val fg: Int,
    val muted: Int,
    val subtle: Int,
    val border: Int,
    val rule: Int,
    val accent: Int,
    val chartFill: Int,
)

object StatsCardExporter {
    // 与宣传片（promo/render.py）一致的纯色黑白 + 黑胶红配色体系，无渐变、无玻璃光晕。
    private val WhitePalette = ReportSolidPalette(
        bg = 0xFFF6F4EC.toInt(),
        surface = 0xFFFFFFFF.toInt(),
        chip = 0xFFF3F0E6.toInt(),
        fg = 0xFF111115.toInt(),
        muted = 0xFF5D5D67.toInt(),
        subtle = 0xFF6E6E78.toInt(),
        border = 0xFFE3DFD3.toInt(),
        rule = 0xFF111115.toInt(),
        accent = 0xFFE62024.toInt(),
        chartFill = 0x1AE62024,
    )

    private val BlackPalette = ReportSolidPalette(
        bg = 0xFF111115.toInt(),
        surface = 0xFF19191F.toInt(),
        chip = 0xFF121217.toInt(),
        fg = 0xFFF6F4EC.toInt(),
        muted = 0xFF9C9CA8.toInt(),
        subtle = 0xFF8E8E9A.toInt(),
        border = 0xFF272731.toInt(),
        rule = 0xFF2F2F3C.toInt(),
        accent = 0xFFE62024.toInt(),
        chartFill = 0x24E62024,
    )

    // 与应用图标（ic_launcher_foreground.xml 与 player/tools/make-ico.py）共用的 29 段手写 N 闭合三次贝塞尔轮廓
    private val HandwrittenNCubics = arrayOf(
        floatArrayOf(0.14680f, 0.14017f, 0.15998f, 0.04977f, 0.17157f, -0.04096f, 0.18417f, -0.13146f),
        floatArrayOf(0.18417f, -0.13146f, 0.19307f, -0.19536f, 0.20195f, -0.25926f, 0.21111f, -0.32313f),
        floatArrayOf(0.21111f, -0.32313f, 0.21655f, -0.36101f, 0.21952f, -0.40621f, 0.23245f, -0.44203f),
        floatArrayOf(0.23245f, -0.44203f, 0.23696f, -0.45454f, 0.24324f, -0.46698f, 0.25239f, -0.47677f),
        floatArrayOf(0.25239f, -0.47677f, 0.28527f, -0.51189f, 0.35183f, -0.50898f, 0.38272f, -0.47259f),
        floatArrayOf(0.38272f, -0.47259f, 0.39734f, -0.45536f, 0.40149f, -0.43425f, 0.40050f, -0.41224f),
        floatArrayOf(0.40050f, -0.41224f, 0.39918f, -0.38327f, 0.39239f, -0.35315f, 0.38734f, -0.32456f),
        floatArrayOf(0.38734f, -0.32456f, 0.37893f, -0.27689f, 0.37120f, -0.22916f, 0.36399f, -0.18130f),
        floatArrayOf(0.36399f, -0.18130f, 0.33955f, -0.01915f, 0.32046f, 0.14387f, 0.29557f, 0.30586f),
        floatArrayOf(0.29557f, 0.30586f, 0.28694f, 0.36201f, 0.28415f, 0.42448f, 0.22284f, 0.44774f),
        floatArrayOf(0.22284f, 0.44774f, 0.21271f, 0.45159f, 0.20222f, 0.45362f, 0.19143f, 0.45454f),
        floatArrayOf(0.19143f, 0.45454f, 0.17788f, 0.45570f, 0.16458f, 0.45508f, 0.15153f, 0.45100f),
        floatArrayOf(0.15153f, 0.45100f, 0.10303f, 0.43585f, 0.07493f, 0.37069f, 0.05158f, 0.32937f),
        floatArrayOf(0.05158f, 0.32937f, 0.00156f, 0.24085f, -0.04226f, 0.14739f, -0.08549f, 0.05537f),
        floatArrayOf(-0.08549f, 0.05537f, -0.10716f, 0.00923f, -0.12822f, -0.03752f, -0.15115f, -0.08304f),
        floatArrayOf(-0.15115f, -0.08304f, -0.15379f, -0.08620f, -0.15642f, -0.08937f, -0.15905f, -0.09253f),
        floatArrayOf(-0.15905f, -0.09253f, -0.17381f, -0.00506f, -0.18461f, 0.08305f, -0.19585f, 0.17102f),
        floatArrayOf(-0.19585f, 0.17102f, -0.20370f, 0.23238f, -0.21016f, 0.29384f, -0.21764f, 0.35523f),
        floatArrayOf(-0.21764f, 0.35523f, -0.22192f, 0.39036f, -0.22493f, 0.44275f, -0.24826f, 0.47076f),
        floatArrayOf(-0.24826f, 0.47076f, -0.28045f, 0.50942f, -0.35428f, 0.50760f, -0.38340f, 0.46606f),
        floatArrayOf(-0.38340f, 0.46606f, -0.39895f, 0.44388f, -0.39990f, 0.41431f, -0.39751f, 0.38833f),
        floatArrayOf(-0.39751f, 0.38833f, -0.37722f, 0.16734f, -0.33741f, -0.05493f, -0.30529f, -0.27462f),
        floatArrayOf(-0.30529f, -0.27462f, -0.29730f, -0.32931f, -0.29543f, -0.41366f, -0.23215f, -0.43299f),
        floatArrayOf(-0.23215f, -0.43299f, -0.21918f, -0.43696f, -0.20567f, -0.43743f, -0.19222f, -0.43678f),
        floatArrayOf(-0.19222f, -0.43678f, -0.17639f, -0.43602f, -0.15975f, -0.43301f, -0.14510f, -0.42683f),
        floatArrayOf(-0.14510f, -0.42683f, -0.13238f, -0.42147f, -0.12152f, -0.41425f, -0.11286f, -0.40339f),
        floatArrayOf(-0.11286f, -0.40339f, -0.09035f, -0.37516f, -0.07300f, -0.32909f, -0.05807f, -0.29575f),
        floatArrayOf(-0.05807f, -0.29575f, -0.01304f, -0.19515f, 0.03051f, -0.09400f, 0.07722f, 0.00586f),
        floatArrayOf(0.07722f, 0.00586f, 0.09810f, 0.05051f, 0.11937f, 0.09990f, 0.14680f, 0.14017f),
    )

    internal fun computeMonotoneTangents(ys: FloatArray, dx: Float): FloatArray {
        val n = ys.size
        if (n <= 1 || dx <= 0f) return FloatArray(n)
        val d = FloatArray(n - 1) { i -> (ys[i + 1] - ys[i]) / dx }
        val m = FloatArray(n)
        m[0] = d[0]
        m[n - 1] = d[n - 2]
        for (i in 1 until n - 1) {
            m[i] = if (d[i - 1] * d[i] <= 0f) 0f else (2f * d[i - 1] * d[i]) / (d[i - 1] + d[i])
        }
        return m
    }

    internal fun allocateSourceBarWidths(ratios: List<Double>, totalWidth: Float, minSegmentWidth: Float = 8f): FloatArray {
        val n = ratios.size
        if (n == 0 || totalWidth <= 0f) return FloatArray(0)
        val effMin = min(minSegmentWidth, totalWidth / n)
        val weights = DoubleArray(n) { i -> max(0.0, ratios[i]) }
        val weightSum = weights.sum()
        if (weightSum <= 0.0) {
            for (i in 0 until n) weights[i] = 1.0
        }
        val locked = BooleanArray(n)
        val widths = FloatArray(n)
        var remaining = totalWidth.toDouble()
        while (true) {
            var freeWeight = 0.0
            for (i in 0 until n) if (!locked[i]) freeWeight += weights[i]
            if (freeWeight <= 0.0) {
                val freeCount = locked.count { !it }
                if (freeCount > 0) {
                    val share = (remaining / freeCount).toFloat().coerceAtLeast(0f)
                    for (i in 0 until n) if (!locked[i]) widths[i] = share
                }
                break
            }
            var newlyLocked = false
            for (i in 0 until n) {
                if (!locked[i]) {
                    val share = remaining * (weights[i] / freeWeight)
                    if (share < effMin) {
                        locked[i] = true
                        widths[i] = effMin
                        remaining -= effMin
                        newlyLocked = true
                    }
                }
            }
            if (!newlyLocked) {
                for (i in 0 until n) {
                    if (!locked[i]) widths[i] = (remaining * (weights[i] / freeWeight)).toFloat().coerceAtLeast(0f)
                }
                break
            }
        }
        var sum = 0f
        for (i in 0 until n - 1) sum += widths[i]
        widths[n - 1] = max(0f, totalWidth - sum)
        return widths
    }

    private fun fitText(paint: Paint, text: String, maxWidth: Float): String {
        if (maxWidth <= 0f || text.isEmpty()) return ""
        if (paint.measureText(text) <= maxWidth) return text
        val boundaries = ArrayList<Int>(text.length + 1)
        val iter = BreakIterator.getCharacterInstance()
        iter.setText(text)
        var pos = iter.first()
        while (pos != BreakIterator.DONE) {
            boundaries.add(pos)
            pos = iter.next()
        }
        if (boundaries.size <= 2) return "…"
        var lo = 0
        var hi = boundaries.size - 2
        while (lo < hi) {
            val mid = (lo + hi + 1) ushr 1
            val candidate = text.substring(0, boundaries[mid]) + "…"
            if (paint.measureText(candidate) <= maxWidth) lo = mid else hi = mid - 1
        }
        return if (lo <= 0) "…" else text.substring(0, boundaries[lo]) + "…"
    }

    private fun drawAppIconBadge(canvas: Canvas, x: Float, y: Float, size: Float, pal: ReportSolidPalette, isBlack: Boolean): Float {
        val rect = RectF(x, y, x + size, y + size)
        val radius = size * 0.24f
        canvas.drawRoundRect(rect, radius, radius, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFFFFFFF.toInt() })
        if (!isBlack) {
            canvas.drawRoundRect(
                rect,
                radius,
                radius,
                Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    style = Paint.Style.STROKE
                    strokeWidth = 1.5f
                    color = pal.border
                },
            )
        }
        val cx = x + size / 2f
        val cy = y + size / 2f
        val scale = size * 0.72f
        val path = Path().apply {
            val first = HandwrittenNCubics[0]
            moveTo(cx + first[0] * scale, cy + first[1] * scale)
            for (seg in HandwrittenNCubics) {
                cubicTo(
                    cx + seg[2] * scale, cy + seg[3] * scale,
                    cx + seg[4] * scale, cy + seg[5] * scale,
                    cx + seg[6] * scale, cy + seg[7] * scale,
                )
            }
            close()
        }
        canvas.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFE31E24.toInt() })
        return size
    }

    private fun buildMonotonePath(pts: List<Pair<Float, Float>>, closeToY: Float? = null): Path = Path().apply {
        val n = pts.size
        if (n == 0) return@apply
        moveTo(pts[0].first, pts[0].second)
        if (n > 1) {
            val dx = pts[1].first - pts[0].first
            if (dx <= 0f) {
                for (i in 1 until n) lineTo(pts[i].first, pts[i].second)
            } else {
                val ys = FloatArray(n) { pts[it].second }
                val m = computeMonotoneTangents(ys, dx)
                val step = dx / 3f
                for (i in 0 until n - 1) {
                    cubicTo(
                        pts[i].first + step, pts[i].second + m[i] * step,
                        pts[i + 1].first - step, pts[i + 1].second - m[i + 1] * step,
                        pts[i + 1].first, pts[i + 1].second,
                    )
                }
            }
        }
        if (closeToY != null) {
            lineTo(pts.last().first, closeToY)
            lineTo(pts.first().first, closeToY)
            close()
        }
    }

    private fun drawSolidCard(canvas: Canvas, rect: RectF, radius: Float, pal: ReportSolidPalette) {
        canvas.drawRoundRect(rect, radius, radius, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.surface })
        canvas.drawRoundRect(
            rect,
            radius,
            radius,
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = 1.5f
                color = pal.border
            },
        )
    }

    /** 离屏渲染 1080×1920 或 1080×1080 纯色极简听歌报告位图，零外部依赖，可在后台线程调用。 */
    fun renderBitmap(report: ListeningStats.StatsReport, options: StatsCardOptions): Bitmap {
        val w = options.aspect.width
        val h = options.aspect.height
        val wf = w.toFloat()
        val hf = h.toFloat()
        val square = options.aspect == StatsCardAspect.Square
        val pal = if (options.style == StatsCardStyle.Black) BlackPalette else WhitePalette

        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        val regularTypeface = options.typeface ?: Typeface.SANS_SERIF
        val boldTypeface = Typeface.create(regularTypeface, Typeface.BOLD)

        fun textPaint(size: Float, color: Int, bold: Boolean = false, align: Paint.Align = Paint.Align.LEFT): Paint =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                textSize = size
                this.color = color
                typeface = if (bold) boldTypeface else regularTypeface
                textAlign = align
            }

        // 1. 纯色背景（无渐变、无光晕）
        canvas.drawColor(pal.bg)

        val pad = if (square) 64f else 72f
        val contentW = wf - pad * 2f
        val rangeTitle = when (report.range) {
            "year" -> "${report.year} 听歌报告"
            "month" -> "本月听歌报告"
            "7d" -> "近 7 天简报"
            else -> "听歌档案"
        }

        // 2. 顶部极简宣传片风格品牌头（最新手写 N 应用图标）
        val iconSize = if (square) 36f else 44f
        val iconY = if (square) 52f else 68f
        val markW = drawAppIconBadge(canvas, pad, iconY, iconSize, pal, options.style == StatsCardStyle.Black)
        canvas.drawText("Nckik's music", pad + markW + 14f, iconY + iconSize * 0.73f, textPaint(if (square) 26f else 30f, pal.fg, bold = true))

        val titleY = if (square) 150f else 188f
        canvas.drawText(rangeTitle, pad, titleY, textPaint(if (square) 48f else 60f, pal.fg, bold = true))

        val ruleY = titleY + if (square) 22f else 28f
        canvas.drawRect(pad, ruleY, pad + contentW, ruleY + 2f, Paint().apply { color = pal.rule })

        // 3. Hero 核心数据纯色卡（零冗余小字）
        val heroY = ruleY + if (square) 24f else 34f
        val heroH = if (square) 220f else 300f
        drawSolidCard(canvas, RectF(pad, heroY, pad + contentW, heroY + heroH), 24f, pal)

        val accentBarTop = heroY + if (square) 32f else 42f
        val accentBarH = if (square) 38f else 48f
        canvas.drawRoundRect(
            RectF(pad + 36f, accentBarTop, pad + 42f, accentBarTop + accentBarH),
            3f, 3f,
            Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.accent },
        )

        val personaPaint = textPaint(if (square) 38f else 48f, pal.fg, bold = true)
        canvas.drawText(
            fitText(personaPaint, report.persona, contentW - 96f),
            pad + 58f,
            heroY + if (square) 64f else 82f,
            personaPaint,
        )

        val hoursVal = if (report.totalSec >= 3600L) String.format(java.util.Locale.US, "%.1f", report.totalSec / 3600.0)
        else (report.totalSec / 60L).toString()
        val hoursUnit = if (report.totalSec >= 3600L) "小时" else "分钟"
        val metrics = listOf(
            Triple(hoursVal, hoursUnit, true),
            Triple(report.totalPlays.toString(), "播放", false),
            Triple("${report.longestStreak} 天", "连听", false),
            Triple("${(report.hiResRatio * 100.0).roundToInt()}%", "Hi-Res", false),
        )
        val metricsY = heroY + if (square) 104f else 138f
        val mGap = 16f
        val mW = (contentW - 72f - mGap * 3f) / 4f
        val mH = if (square) 88f else 124f
        val chipPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.chip }
        val borderPaint = Paint().apply { color = pal.border }
        val subPaint = textPaint(if (square) 17f else 20f, pal.muted, bold = true)
        metrics.forEachIndexed { i, (v, label, isAccent) ->
            val mx = pad + 36f + i * (mW + mGap)
            canvas.drawRoundRect(RectF(mx, metricsY, mx + mW, metricsY + mH), 16f, 16f, chipPaint)
            val valPaint = textPaint(if (square) 32f else 42f, if (isAccent) pal.accent else pal.fg, bold = true)
            canvas.drawText(fitText(valPaint, v, mW - 28f), mx + 20f, metricsY + if (square) 46f else 64f, valPaint)
            canvas.drawText(fitText(subPaint, label, mW - 28f), mx + 20f, metricsY + if (square) 74f else 102f, subPaint)
        }

        if (!square) {
            // 4. 竖版：最常聆听 Top 5
            val tracksY = heroY + heroH + 28f
            val tracksH = 456f
            drawSolidCard(canvas, RectF(pad, tracksY, pad + contentW, tracksY + tracksH), 24f, pal)
            canvas.drawText("最常聆听", pad + 36f, tracksY + 48f, textPaint(22f, pal.muted, bold = true))
            if (options.hideTitles) {
                canvas.drawText(
                    "${report.uniqueTracks} 首曲目 · ${report.uniqueArtists} 位歌手",
                    pad + 36f, tracksY + 236f, textPaint(32f, pal.fg, bold = true),
                )
            } else if (report.topTracks.isEmpty()) {
                canvas.drawText("暂无曲目记录", pad + 36f, tracksY + 236f, textPaint(26f, pal.subtle))
            } else {
                val titleP = textPaint(26f, pal.fg, bold = true)
                val artistP = textPaint(19f, pal.muted)
                report.topTracks.take(5).forEachIndexed { idx, tr ->
                    val ry = tracksY + 76f + idx * 72f
                    if (idx > 0) canvas.drawRect(pad + 36f, ry - 4f, pad + contentW - 36f, ry - 3f, borderPaint)
                    val numP = textPaint(26f, if (idx == 0) pal.accent else pal.subtle, bold = true)
                    val countP = textPaint(23f, if (idx == 0) pal.accent else pal.muted, bold = true, align = Paint.Align.RIGHT)
                    val countStr = "${tr.plays} 次"
                    val countW = countP.measureText(countStr)
                    val maxTitleW = max(120f, (wf - pad - 36f) - countW - (pad + 96f) - 18f)
                    canvas.drawText("0${idx + 1}", pad + 36f, ry + 38f, numP)
                    canvas.drawText(fitText(titleP, tr.title, maxTitleW), pad + 96f, ry + 30f, titleP)
                    canvas.drawText(fitText(artistP, tr.artist.ifBlank { "未知艺人" }, maxTitleW), pad + 96f, ry + 56f, artistP)
                    canvas.drawText(countStr, wf - pad - 36f, ry + 40f, countP)
                }
            }

            // 5. 竖版：并排双卡（最爱歌手 + 24h 时段分布）
            val midY = tracksY + tracksH + 28f
            val midH = 344f
            val colGap = 24f
            val halfW = (contentW - colGap) / 2f
            drawSolidCard(canvas, RectF(pad, midY, pad + halfW, midY + midH), 24f, pal)
            val rx = pad + halfW + colGap
            drawSolidCard(canvas, RectF(rx, midY, rx + halfW, midY + midH), 24f, pal)

            canvas.drawText("最爱歌手", pad + 32f, midY + 46f, textPaint(22f, pal.muted, bold = true))
            val artists = report.topArtists.take(4)
            if (options.hideTitles || artists.isEmpty()) {
                canvas.drawText(
                    if (options.hideTitles) "已隐藏" else "暂无记录",
                    pad + 32f, midY + 178f, textPaint(22f, pal.subtle),
                )
            } else {
                val arNameP = textPaint(24f, pal.fg, bold = true)
                val arDurP = textPaint(19f, pal.muted, align = Paint.Align.RIGHT)
                artists.forEachIndexed { idx, ar ->
                    val ay = midY + 86f + idx * 60f
                    val durStr = ListeningStats.formatDurationText(ar.sec)
                    val durW = arDurP.measureText(durStr)
                    val maxNameW = max(80f, (pad + halfW - 30f) - durW - (pad + 74f) - 14f)
                    canvas.drawText("0${idx + 1}", pad + 32f, ay + 24f, textPaint(22f, if (idx == 0) pal.accent else pal.subtle, bold = true))
                    canvas.drawText(fitText(arNameP, ar.artist, maxNameW), pad + 74f, ay + 24f, arNameP)
                    canvas.drawText(durStr, pad + halfW - 30f, ay + 24f, arDurP)
                }
            }

            canvas.drawText("时段分布", rx + 32f, midY + 46f, textPaint(22f, pal.muted, bold = true))
            if (report.peakHour >= 0 && report.totalPlays > 0) {
                canvas.drawText(
                    "${report.peakHour.toString().padStart(2, '0')}:00",
                    rx + halfW - 32f,
                    midY + 46f,
                    textPaint(22f, pal.accent, bold = true, align = Paint.Align.RIGHT),
                )
            }
            val cx = rx + 32f
            val cy = midY + 88f
            val cw = halfW - 64f
            val ch = 188f
            val maxSec = max(1L, report.hourly.maxOfOrNull { it.sec } ?: 1L)
            val pts = report.hourly.mapIndexed { i, b ->
                (cx + cw * i / 23f) to (cy + ch - (b.sec.toFloat() / maxSec) * ch * 0.88f)
            }
            val areaPath = buildMonotonePath(pts, closeToY = cy + ch)
            canvas.drawPath(areaPath, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.chartFill })
            val linePath = buildMonotonePath(pts)
            canvas.drawPath(
                linePath,
                Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    style = Paint.Style.STROKE
                    strokeWidth = 4f
                    color = pal.accent
                    strokeCap = Paint.Cap.ROUND
                    strokeJoin = Paint.Join.ROUND
                },
            )
            if (report.peakHour in 0..23 && report.totalPlays > 0) {
                val pk = pts[report.peakHour]
                canvas.drawCircle(pk.first, pk.second, 9f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.surface })
                canvas.drawCircle(pk.first, pk.second, 6.5f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.accent })
            }
            canvas.drawText("00", cx, cy + ch + 30f, textPaint(18f, pal.subtle, bold = true))
            canvas.drawText("12", cx + cw / 2f, cy + ch + 30f, textPaint(18f, pal.subtle, bold = true, align = Paint.Align.CENTER))
            canvas.drawText("23", cx + cw, cy + ch + 30f, textPaint(18f, pal.subtle, bold = true, align = Paint.Align.RIGHT))

            // 6. 竖版底部：音源与印记
            val botY = midY + midH + 28f
            val botH = 320f
            drawSolidCard(canvas, RectF(pad, botY, pad + contentW, botY + botH), 24f, pal)
            canvas.drawText(
                if (options.hideSources) "听歌印记" else "音源与印记",
                pad + 36f, botY + 46f, textPaint(22f, pal.muted, bold = true),
            )
            var badgeStartY = botY + 84f
            if (!options.hideSources && report.sources.isNotEmpty()) {
                val barX = pad + 36f
                val barY = botY + 76f
                val barW = contentW - 72f
                val barH = 22f
                canvas.save()
                val clip = Path().apply { addRoundRect(RectF(barX, barY, barX + barW, barY + barH), 11f, 11f, Path.Direction.CW) }
                canvas.clipPath(clip)
                val segWidths = allocateSourceBarWidths(report.sources.map { it.ratio }, barW, 8f)
                var curX = barX
                report.sources.forEachIndexed { idx, s ->
                    val segW = segWidths[idx]
                    if (segW > 0f) {
                        canvas.drawRect(curX, barY, curX + segW, barY + barH, Paint(Paint.ANTI_ALIAS_FLAG).apply {
                            color = StatsSourceVisuals.colorArgb(s.source)
                        })
                        curX += segW
                    }
                }
                canvas.restore()

                var legX = barX
                val legP = textPaint(20f, pal.fg, bold = true)
                for (s in report.sources.take(5)) {
                    val txt = "${StatsSourceVisuals.label(s.source)} ${(s.ratio * 100.0).roundToInt()}%"
                    val tw = legP.measureText(txt)
                    if (legX + tw + 28f > barX + barW) break
                    canvas.drawCircle(legX + 7f, barY + 48f, 6f, Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        color = StatsSourceVisuals.colorArgb(s.source)
                    })
                    canvas.drawText(txt, legX + 20f, barY + 55f, legP)
                    legX += tw + 40f
                }
                badgeStartY = botY + 162f
            }

            if (report.badges.isNotEmpty()) {
                val bCols = min(2, report.badges.size)
                val bW = (contentW - 72f - (bCols - 1) * 18f) / bCols
                val bTitleP = textPaint(22f, pal.fg, bold = true)
                report.badges.take(4).forEachIndexed { i, b ->
                    val col = i % 2
                    val row = i / 2
                    val bx = pad + 36f + col * (bW + 18f)
                    val by = badgeStartY + row * 66f
                    if (by + 52f <= botY + botH - 16f) {
                        canvas.drawRoundRect(RectF(bx, by, bx + bW, by + 52f), 14f, 14f, chipPaint)
                        canvas.drawText(fitText(bTitleP, b.title, bW - 36f), bx + 20f, by + 34f, bTitleP)
                    }
                }
            }
        } else {
            // 方形 1080×1080 紧凑双栏排版
            val bodyY = heroY + heroH + 24f
            val bodyH = 516f
            val colGap = 22f
            val leftW = (contentW * 0.57f).roundToInt().toFloat()
            val rightW = contentW - leftW - colGap
            drawSolidCard(canvas, RectF(pad, bodyY, pad + leftW, bodyY + bodyH), 24f, pal)
            val rx = pad + leftW + colGap
            drawSolidCard(canvas, RectF(rx, bodyY, rx + rightW, bodyY + bodyH), 24f, pal)

            canvas.drawText("最常聆听", pad + 32f, bodyY + 46f, textPaint(21f, pal.muted, bold = true))
            if (options.hideTitles) {
                canvas.drawText("${report.uniqueTracks} 首曲目 · ${report.uniqueArtists} 位歌手", pad + 32f, bodyY + 250f, textPaint(28f, pal.fg, bold = true))
            } else if (report.topTracks.isEmpty()) {
                canvas.drawText("暂无曲目记录", pad + 32f, bodyY + 250f, textPaint(24f, pal.subtle))
            } else {
                val titleP = textPaint(24f, pal.fg, bold = true)
                val artistP = textPaint(18f, pal.muted)
                report.topTracks.take(5).forEachIndexed { idx, tr ->
                    val ry = bodyY + 74f + idx * 84f
                    if (idx > 0) canvas.drawRect(pad + 32f, ry - 6f, pad + leftW - 32f, ry - 5f, borderPaint)
                    val countP = textPaint(22f, if (idx == 0) pal.accent else pal.muted, bold = true, align = Paint.Align.RIGHT)
                    val countStr = "${tr.plays} 次"
                    val countW = countP.measureText(countStr)
                    val maxTitleW = max(100f, (pad + leftW - 28f) - countW - (pad + 82f) - 14f)
                    canvas.drawText("0${idx + 1}", pad + 32f, ry + 34f, textPaint(24f, if (idx == 0) pal.accent else pal.subtle, bold = true))
                    canvas.drawText(fitText(titleP, tr.title, maxTitleW), pad + 82f, ry + 28f, titleP)
                    canvas.drawText(fitText(artistP, tr.artist.ifBlank { "未知艺人" }, maxTitleW), pad + 82f, ry + 54f, artistP)
                    canvas.drawText(countStr, pad + leftW - 28f, ry + 36f, countP)
                }
            }

            canvas.drawText("最爱歌手", rx + 30f, bodyY + 46f, textPaint(21f, pal.muted, bold = true))
            if (options.hideTitles || report.topArtists.isEmpty()) {
                canvas.drawText(
                    if (options.hideTitles) "已隐藏" else "暂无记录",
                    rx + 30f,
                    bodyY + 136f,
                    textPaint(21f, pal.subtle),
                )
            } else {
                val arP = textPaint(23f, pal.fg, bold = true)
                report.topArtists.take(3).forEachIndexed { idx, ar ->
                    val ay = bodyY + 84f + idx * 58f
                    canvas.drawText("0${idx + 1}", rx + 30f, ay + 24f, textPaint(21f, if (idx == 0) pal.accent else pal.subtle, bold = true))
                    canvas.drawText(fitText(arP, ar.artist, rightW - 104f), rx + 70f, ay + 24f, arP)
                }
            }
            if (report.badges.isNotEmpty()) {
                val bTitleP = textPaint(21f, pal.fg, bold = true)
                report.badges.take(3).forEachIndexed { idx, b ->
                    val by = bodyY + 292f + idx * 64f
                    if (by + 50f <= bodyY + bodyH - 16f) {
                        canvas.drawRoundRect(RectF(rx + 28f, by, rx + rightW - 28f, by + 50f), 14f, 14f, chipPaint)
                        canvas.drawText(fitText(bTitleP, b.title, rightW - 88f), rx + 46f, by + 33f, bTitleP)
                    }
                }
            }
        }

        // 7. 极简右下角落款（彻底删除左下角隐私声明文字）
        val today = LocalDate.now()
        val stamp = "${today.year}.${today.monthValue.toString().padStart(2, '0')}.${today.dayOfMonth.toString().padStart(2, '0')}"
        canvas.drawText(
            "Nckik's music · $stamp",
            wf - pad,
            hf - if (square) 38f else 54f,
            textPaint(20f, pal.subtle, bold = true, align = Paint.Align.RIGHT),
        )
        return bitmap
    }

    /** 保存高清 PNG 到系统相册（Android 10+ 免权限直接写入 MediaStore Pictures/NckikMusic）。 */
    fun savePngToGallery(context: Context, bitmap: Bitmap, fileName: String): Uri {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/NckikMusic")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
        }
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("无法创建相册图片条目")
        try {
            resolver.openOutputStream(uri)?.use { out ->
                if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) {
                    throw IOException("PNG 编码失败")
                }
            } ?: throw IOException("无法打开相册输出流")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
                resolver.update(uri, done, null, null)
            }
            return uri
        } catch (e: Exception) {
            resolver.delete(uri, null, null)
            throw e
        }
    }

    fun shareImage(context: Context, uri: Uri) {
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "image/png"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(intent, "分享听歌报告").apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(chooser)
    }
}
