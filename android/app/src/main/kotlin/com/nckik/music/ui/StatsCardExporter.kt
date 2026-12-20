package com.nckik.music.ui

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import com.nckik.music.core.ListeningStats
import java.io.IOException
import java.time.LocalDate
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

enum class StatsCardStyle(val id: String, val label: String) {
    Frosted("frosted", "毛玻璃"),
    Liquid("liquid", "液态玻璃"),
    Dark("dark", "暗夜典藏"),
}

enum class StatsCardAspect(val id: String, val label: String, val width: Int, val height: Int) {
    Portrait("portrait", "竖版 1080×1920", 1080, 1920),
    Square("square", "方形 1080×1080", 1080, 1080),
}

data class StatsCardOptions(
    val style: StatsCardStyle = StatsCardStyle.Frosted,
    val aspect: StatsCardAspect = StatsCardAspect.Portrait,
    val hideSources: Boolean = false,
    val hideTitles: Boolean = false,
    val accentArgb: Int = 0xFF5D9EFF.toInt(),
    val accentInkArgb: Int = 0xFF8EC5FF.toInt(),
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
        else -> 0xFF8EC5FF.toInt()
    }
}

object StatsCardExporter {
    private fun withAlpha(argb: Int, alphaFraction: Float): Int {
        val a = (alphaFraction.coerceIn(0f, 1f) * 255f).roundToInt()
        return (a shl 24) or (argb and 0x00FFFFFF)
    }

    private fun isVibrant(argb: Int): Boolean {
        val r = Color.red(argb)
        val g = Color.green(argb)
        val b = Color.blue(argb)
        val mx = max(r, max(g, b))
        val mn = min(r, min(g, b))
        return (mx - mn) >= 36 && mx >= 96
    }

    private fun fitText(paint: Paint, text: String, maxWidth: Float): String {
        if (paint.measureText(text) <= maxWidth) return text
        var end = text.length
        while (end > 1 && paint.measureText(text.substring(0, end) + "…") > maxWidth) end--
        return text.substring(0, end) + "…"
    }

    private fun drawGlassPanel(
        canvas: Canvas,
        rect: RectF,
        radius: Float,
        style: StatsCardStyle,
        accentInk: Int,
    ) {
        val fill = Paint(Paint.ANTI_ALIAS_FLAG)
        val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.style = Paint.Style.STROKE }
        when (style) {
            StatsCardStyle.Liquid -> {
                fill.shader = LinearGradient(
                    rect.left, rect.top, rect.right, rect.bottom,
                    intArrayOf(0x38FFFFFF, 0x15FFFFFF, withAlpha(accentInk, 0.18f)),
                    floatArrayOf(0f, 0.44f, 1f),
                    Shader.TileMode.CLAMP,
                )
                canvas.drawRoundRect(rect, radius, radius, fill)

                // 液态玻璃折射斜高光带
                canvas.save()
                val clipPath = Path().apply { addRoundRect(rect, radius, radius, Path.Direction.CW) }
                canvas.clipPath(clipPath)
                val sheen = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    shader = LinearGradient(
                        rect.left, rect.top, rect.left + rect.width() * 0.55f, rect.top + rect.height() * 0.72f,
                        intArrayOf(0x52FFFFFF, 0x10FFFFFF, 0x00FFFFFF),
                        floatArrayOf(0f, 0.32f, 1f),
                        Shader.TileMode.CLAMP,
                    )
                }
                canvas.drawRect(rect, sheen)
                canvas.restore()

                stroke.strokeWidth = 2.6f
                stroke.shader = LinearGradient(
                    rect.left, rect.top, rect.right, rect.bottom,
                    intArrayOf(0xAEFFFFFF.toInt(), 0x29FFFFFF, withAlpha(accentInk, 0.58f)),
                    floatArrayOf(0f, 0.48f, 1f),
                    Shader.TileMode.CLAMP,
                )
                canvas.drawRoundRect(rect, radius, radius, stroke)
            }
            StatsCardStyle.Frosted -> {
                fill.color = 0x1AFFFFFF
                canvas.drawRoundRect(rect, radius, radius, fill)
                stroke.strokeWidth = 1.8f
                stroke.color = 0x38FFFFFF
                canvas.drawRoundRect(rect, radius, radius, stroke)
            }
            StatsCardStyle.Dark -> {
                fill.color = 0xD816161C.toInt()
                canvas.drawRoundRect(rect, radius, radius, fill)
                stroke.strokeWidth = 1.5f
                stroke.color = 0x1AFFFFFF
                canvas.drawRoundRect(rect, radius, radius, stroke)
            }
        }
    }

    /** 离屏渲染 1080×1920 或 1080×1080 高清年报位图，零外部依赖，可在后台线程调用。 */
    fun renderBitmap(report: ListeningStats.StatsReport, options: StatsCardOptions): Bitmap {
        val w = options.aspect.width
        val h = options.aspect.height
        val wf = w.toFloat()
        val hf = h.toFloat()
        val square = options.aspect == StatsCardAspect.Square
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        val ac = if (isVibrant(options.accentArgb)) options.accentArgb else 0xFF5D9EFF.toInt()
        val acInk = if (isVibrant(options.accentInkArgb)) options.accentInkArgb else 0xFF8EC5FF.toInt()
        val regularTypeface = options.typeface ?: Typeface.SANS_SERIF
        val boldTypeface = Typeface.create(regularTypeface, Typeface.BOLD)

        fun textPaint(size: Float, color: Int, bold: Boolean = false, align: Paint.Align = Paint.Align.LEFT): Paint =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                textSize = size
                this.color = color
                typeface = if (bold) boldTypeface else regularTypeface
                textAlign = align
            }

        // 1. 渐变背景与极光光晕
        val bgColors = when (options.style) {
            StatsCardStyle.Liquid -> intArrayOf(0xFF090D1A.toInt(), 0xFF111626.toInt(), 0xFF080B14.toInt())
            StatsCardStyle.Frosted -> intArrayOf(0xFF10121C.toInt(), 0xFF171925.toInt(), 0xFF0C0D14.toInt())
            StatsCardStyle.Dark -> intArrayOf(0xFF070709.toInt(), 0xFF0E0E13.toInt())
        }
        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(0f, 0f, wf, hf, bgColors, null, Shader.TileMode.CLAMP)
        }
        canvas.drawRect(0f, 0f, wf, hf, bgPaint)

        fun drawGlow(cx: Float, cy: Float, rad: Float, color: Int, alpha: Float) {
            val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                shader = RadialGradient(cx, cy, rad, withAlpha(color, alpha), withAlpha(color, 0f), Shader.TileMode.CLAMP)
            }
            canvas.drawRect(0f, 0f, wf, hf, p)
        }
        when (options.style) {
            StatsCardStyle.Liquid -> {
                drawGlow(wf * 0.16f, hf * 0.14f, wf * 0.72f, ac, 0.56f)
                drawGlow(wf * 0.88f, hf * 0.34f, wf * 0.65f, acInk, 0.42f)
                drawGlow(wf * 0.32f, hf * 0.82f, wf * 0.78f, 0xFF7C6CFF.toInt(), 0.28f)
                drawGlow(wf * 0.85f, hf * 0.90f, wf * 0.55f, ac, 0.34f)
            }
            StatsCardStyle.Frosted -> {
                drawGlow(wf * 0.22f, hf * 0.16f, wf * 0.75f, ac, 0.42f)
                drawGlow(wf * 0.82f, hf * 0.78f, wf * 0.68f, acInk, 0.30f)
            }
            StatsCardStyle.Dark -> {
                drawGlow(wf * 0.50f, hf * 0.12f, wf * 0.62f, ac, 0.20f)
                drawGlow(wf * 0.85f, hf * 0.86f, wf * 0.48f, acInk, 0.12f)
            }
        }

        val pad = 64f
        val contentW = wf - pad * 2f
        val rangeTitle = when (report.range) {
            "year" -> "${report.year} 年度听歌报告"
            "month" -> "本月听歌报告"
            "7d" -> "近 7 天听歌简报"
            else -> "本地听歌档案"
        }

        // 2. 顶部品牌栏
        canvas.drawText("NCKIK′S MUSIC  ·  LOCAL PRIVACY REPORT", pad, 92f, textPaint(22f, 0x9EFFFFFF.toInt(), bold = true))
        val styleTag = when (options.style) {
            StatsCardStyle.Liquid -> "LIQUID GLASS"
            StatsCardStyle.Frosted -> "FROSTED GLASS"
            StatsCardStyle.Dark -> "OBSIDIAN DARK"
        }
        canvas.drawText(styleTag, wf - pad, 92f, textPaint(20f, withAlpha(acInk, 0.92f), bold = true, align = Paint.Align.RIGHT))
        canvas.drawText(rangeTitle, pad, if (square) 160f else 178f, textPaint(if (square) 52f else 62f, Color.WHITE, bold = true))

        // 3. Hero 核心统计玻璃卡
        val heroY = if (square) 194f else 220f
        val heroH = if (square) 256f else 340f
        drawGlassPanel(canvas, RectF(pad, heroY, pad + contentW, heroY + heroH), 36f, options.style, acInk)
        canvas.drawText("听歌画像", pad + 40f, heroY + 54f, textPaint(24f, withAlpha(acInk, 0.95f), bold = true))
        val personaPaint = textPaint(if (square) 40f else 48f, Color.WHITE, bold = true)
        canvas.drawText(fitText(personaPaint, report.persona, contentW - 80f), pad + 40f, heroY + if (square) 106f else 118f, personaPaint)

        val hoursVal = if (report.totalSec >= 3600L) String.format(java.util.Locale.US, "%.1f", report.totalSec / 3600.0)
        else (report.totalSec / 60L).toString()
        val hoursUnit = if (report.totalSec >= 3600L) "小时累计收听" else "分钟累计收听"
        val metrics = listOf(
            hoursVal to hoursUnit,
            report.totalPlays.toString() to "有效播放次",
            "${report.longestStreak} 天" to "最长连续听歌",
            "${(report.hiResRatio * 100.0).roundToInt()}%" to "Hi-Res 占比",
        )
        val metricsY = heroY + if (square) 140f else 172f
        val mGap = 18f
        val mW = (contentW - 80f - mGap * 3f) / 4f
        val mH = if (square) 88f else 124f
        val chipBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x12FFFFFF }
        val valPaint = textPaint(if (square) 32f else 40f, Color.WHITE, bold = true)
        val subPaint = textPaint(if (square) 17f else 20f, 0xA3FFFFFF.toInt())
        metrics.forEachIndexed { i, (v, label) ->
            val mx = pad + 40f + i * (mW + mGap)
            canvas.drawRoundRect(RectF(mx, metricsY, mx + mW, metricsY + mH), 20f, 20f, chipBg)
            canvas.drawText(fitText(valPaint, v, mW - 24f), mx + 18f, metricsY + if (square) 46f else 62f, valPaint)
            canvas.drawText(fitText(subPaint, label, mW - 24f), mx + 18f, metricsY + if (square) 74f else 100f, subPaint)
        }

        if (!square) {
            // 4. 竖版：循环最多 Top 5
            val tracksY = heroY + heroH + 32f
            val tracksH = 440f
            drawGlassPanel(canvas, RectF(pad, tracksY, pad + contentW, tracksY + tracksH), 32f, options.style, acInk)
            canvas.drawText("循环最多 · TOP TRACKS", pad + 40f, tracksY + 52f, textPaint(24f, 0xADFFFFFF.toInt(), bold = true))
            if (options.hideTitles) {
                canvas.drawText(
                    "共沉浸聆听 ${report.uniqueTracks} 首曲目 · ${report.uniqueArtists} 位歌手",
                    pad + 40f, tracksY + 210f, textPaint(32f, Color.WHITE, bold = true),
                )
                canvas.drawText("已开启隐私模式，隐藏具体曲目名称", pad + 40f, tracksY + 260f, textPaint(22f, 0x94FFFFFF.toInt()))
            } else if (report.topTracks.isEmpty()) {
                canvas.drawText("暂无曲目数据，听几首歌再来生成年报吧", pad + 40f, tracksY + 220f, textPaint(28f, 0x85FFFFFF.toInt()))
            } else {
                val titleP = textPaint(26f, Color.WHITE, bold = true)
                val artistP = textPaint(20f, 0x94FFFFFF.toInt())
                val countP = textPaint(24f, withAlpha(acInk, 0.95f), bold = true, align = Paint.Align.RIGHT)
                report.topTracks.take(5).forEachIndexed { idx, tr ->
                    val ry = tracksY + 86f + idx * 68f
                    val numP = textPaint(28f, if (idx == 0) acInk else 0x73FFFFFF, bold = true)
                    canvas.drawText("0${idx + 1}", pad + 40f, ry + 34f, numP)
                    canvas.drawText(fitText(titleP, tr.title, contentW - 290f), pad + 102f, ry + 26f, titleP)
                    canvas.drawText(fitText(artistP, tr.artist.ifBlank { "未知艺人" }, contentW - 290f), pad + 102f, ry + 54f, artistP)
                    canvas.drawText("${tr.plays} 次", wf - pad - 40f, ry + 36f, countP)
                }
            }

            // 5. 竖版：并排双卡（最爱歌手 + 24h 曲线）
            val midY = tracksY + tracksH + 32f
            val midH = 340f
            val colGap = 28f
            val halfW = (contentW - colGap) / 2f
            drawGlassPanel(canvas, RectF(pad, midY, pad + halfW, midY + midH), 32f, options.style, acInk)
            val rx = pad + halfW + colGap
            drawGlassPanel(canvas, RectF(rx, midY, rx + halfW, midY + midH), 32f, options.style, acInk)

            canvas.drawText("最爱歌手", pad + 34f, midY + 48f, textPaint(22f, 0xADFFFFFF.toInt(), bold = true))
            val artists = report.topArtists.take(4)
            if (options.hideTitles || artists.isEmpty()) {
                canvas.drawText(
                    if (options.hideTitles) "隐私模式已隐藏" else "暂无歌手数据",
                    pad + 34f, midY + 150f, textPaint(22f, 0x85FFFFFF.toInt()),
                )
            } else {
                val arNameP = textPaint(25f, Color.WHITE, bold = true)
                val arDurP = textPaint(20f, 0x9EFFFFFF.toInt(), align = Paint.Align.RIGHT)
                artists.forEachIndexed { idx, ar ->
                    val ay = midY + 86f + idx * 60f
                    canvas.drawText(fitText(arNameP, "${idx + 1}. ${ar.artist}", halfW - 160f), pad + 34f, ay + 24f, arNameP)
                    canvas.drawText(ListeningStats.formatDurationText(ar.sec), pad + halfW - 30f, ay + 24f, arDurP)
                }
            }

            val pkTxt = if (report.peakHour >= 0) "峰值 ${report.peakHour.toString().padStart(2, '0')}:00" else "24h 分布"
            canvas.drawText("24h 节律 · $pkTxt", rx + 34f, midY + 48f, textPaint(22f, 0xADFFFFFF.toInt(), bold = true))
            val cx = rx + 34f
            val cy = midY + 90f
            val cw = halfW - 68f
            val ch = 185f
            val maxSec = max(1L, report.hourly.maxOfOrNull { it.sec } ?: 1L)
            val pts = report.hourly.mapIndexed { i, b ->
                (cx + cw * i / 23f) to (cy + ch - (b.sec.toFloat() / maxSec) * ch * 0.9f)
            }
            val areaPath = Path().apply {
                moveTo(pts[0].first, cy + ch)
                lineTo(pts[0].first, pts[0].second)
                for (i in 0 until 23) {
                    val mx = (pts[i].first + pts[i + 1].first) / 2f
                    val my = (pts[i].second + pts[i + 1].second) / 2f
                    quadTo(pts[i].first, pts[i].second, mx, my)
                }
                lineTo(pts[23].first, pts[23].second)
                lineTo(pts[23].first, cy + ch)
                close()
            }
            canvas.drawPath(
                areaPath,
                Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    shader = LinearGradient(0f, cy, 0f, cy + ch, withAlpha(acInk, 0.52f), withAlpha(acInk, 0.02f), Shader.TileMode.CLAMP)
                },
            )
            val linePath = Path().apply {
                moveTo(pts[0].first, pts[0].second)
                for (i in 0 until 23) {
                    val mx = (pts[i].first + pts[i + 1].first) / 2f
                    val my = (pts[i].second + pts[i + 1].second) / 2f
                    quadTo(pts[i].first, pts[i].second, mx, my)
                }
                lineTo(pts[23].first, pts[23].second)
            }
            canvas.drawPath(
                linePath,
                Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    style = Paint.Style.STROKE
                    strokeWidth = 4f
                    color = acInk
                    strokeCap = Paint.Cap.ROUND
                    strokeJoin = Paint.Join.ROUND
                },
            )
            val axisP = textPaint(18f, 0x7AFFFFFF)
            canvas.drawText("00h", cx, cy + ch + 28f, axisP)
            canvas.drawText("12h", cx + cw / 2f, cy + ch + 28f, textPaint(18f, 0x7AFFFFFF, align = Paint.Align.CENTER))
            canvas.drawText("23h", cx + cw, cy + ch + 28f, textPaint(18f, 0x7AFFFFFF, align = Paint.Align.RIGHT))

            // 6. 竖版底部：音源足迹与徽章
            val botY = midY + midH + 32f
            val botH = 340f
            drawGlassPanel(canvas, RectF(pad, botY, pad + contentW, botY + botH), 32f, options.style, acInk)
            canvas.drawText(
                if (options.hideSources) "听歌印记 · BADGES" else "音源足迹与听歌印记",
                pad + 40f, botY + 48f, textPaint(22f, 0xADFFFFFF.toInt(), bold = true),
            )
            var badgeStartY = botY + 86f
            if (!options.hideSources && report.sources.isNotEmpty()) {
                val barX = pad + 40f
                val barY = botY + 78f
                val barW = contentW - 80f
                val barH = 26f
                canvas.save()
                val clip = Path().apply { addRoundRect(RectF(barX, barY, barX + barW, barY + barH), 13f, 13f, Path.Direction.CW) }
                canvas.clipPath(clip)
                var curX = barX
                report.sources.forEachIndexed { idx, s ->
                    val segW = if (idx == report.sources.lastIndex) (barX + barW - curX) else max(8f, barW * s.ratio.toFloat())
                    canvas.drawRect(curX, barY, curX + segW, barY + barH, Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        color = StatsSourceVisuals.colorArgb(s.source)
                    })
                    curX += segW
                }
                canvas.restore()

                var legX = barX
                val legP = textPaint(20f, 0xC8FFFFFF.toInt())
                for (s in report.sources.take(5)) {
                    val txt = "${StatsSourceVisuals.label(s.source)} ${(s.ratio * 100.0).roundToInt()}%"
                    val tw = legP.measureText(txt)
                    if (legX + tw + 28f > barX + barW) break
                    canvas.drawCircle(legX + 7f, barY + 52f, 6f, Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        color = StatsSourceVisuals.colorArgb(s.source)
                    })
                    canvas.drawText(txt, legX + 20f, barY + 59f, legP)
                    legX += tw + 42f
                }
                badgeStartY = botY + 174f
            }

            val badges = report.badges.ifEmpty { listOf(ListeningStats.Badge("privacy", "本地隐私守护", "数据仅留存在本机")) }
            val bCols = min(2, badges.size)
            val bW = (contentW - 80f - (bCols - 1) * 20f) / bCols
            val bTitleP = textPaint(22f, Color.WHITE, bold = true)
            val bSubP = textPaint(17f, 0x94FFFFFF.toInt())
            badges.take(4).forEachIndexed { i, b ->
                val col = i % 2
                val row = i / 2
                val bx = pad + 40f + col * (bW + 20f)
                val by = badgeStartY + row * 74f
                if (by + 62f <= botY + botH - 16f) {
                    canvas.drawRoundRect(RectF(bx, by, bx + bW, by + 62f), 18f, 18f, chipBg)
                    canvas.drawText(fitText(bTitleP, b.title, bW - 30f), bx + 18f, by + 28f, bTitleP)
                    canvas.drawText(fitText(bSubP, b.subtitle, bW - 30f), bx + 18f, by + 51f, bSubP)
                }
            }
        } else {
            // 方形 1080×1080 紧凑双栏排版
            val bodyY = heroY + heroH + 26f
            val bodyH = 496f
            val colGap = 24f
            val leftW = (contentW * 0.56f).roundToInt().toFloat()
            val rightW = contentW - leftW - colGap
            drawGlassPanel(canvas, RectF(pad, bodyY, pad + leftW, bodyY + bodyH), 30f, options.style, acInk)
            val rx = pad + leftW + colGap
            drawGlassPanel(canvas, RectF(rx, bodyY, rx + rightW, bodyY + bodyH), 30f, options.style, acInk)

            canvas.drawText("TOP TRACKS", pad + 34f, bodyY + 46f, textPaint(22f, 0xADFFFFFF.toInt(), bold = true))
            if (options.hideTitles) {
                canvas.drawText("聆听 ${report.uniqueTracks} 首曲目", pad + 34f, bodyY + 180f, textPaint(26f, Color.WHITE, bold = true))
                canvas.drawText("隐私模式已隐藏曲名", pad + 34f, bodyY + 224f, textPaint(20f, 0x94FFFFFF.toInt()))
            } else if (report.topTracks.isEmpty()) {
                canvas.drawText("暂无曲目数据", pad + 34f, bodyY + 180f, textPaint(24f, 0x85FFFFFF.toInt()))
            } else {
                val titleP = textPaint(23f, Color.WHITE, bold = true)
                val artistP = textPaint(18f, 0x94FFFFFF.toInt())
                val countP = textPaint(22f, withAlpha(acInk, 0.95f), bold = true, align = Paint.Align.RIGHT)
                report.topTracks.take(5).forEachIndexed { idx, tr ->
                    val ry = bodyY + 80f + idx * 78f
                    canvas.drawText("0${idx + 1}", pad + 34f, ry + 28f, textPaint(24f, if (idx == 0) acInk else 0x73FFFFFF, bold = true))
                    canvas.drawText(fitText(titleP, tr.title, leftW - 190f), pad + 84f, ry + 24f, titleP)
                    canvas.drawText(fitText(artistP, tr.artist.ifBlank { "未知艺人" }, leftW - 190f), pad + 84f, ry + 50f, artistP)
                    canvas.drawText("${tr.plays}次", pad + leftW - 28f, ry + 32f, countP)
                }
            }

            canvas.drawText("最爱歌手与徽章", rx + 30f, bodyY + 46f, textPaint(22f, 0xADFFFFFF.toInt(), bold = true))
            if (!options.hideTitles) {
                val arP = textPaint(23f, Color.WHITE, bold = true)
                report.topArtists.take(3).forEachIndexed { idx, ar ->
                    canvas.drawText(fitText(arP, "${idx + 1}. ${ar.artist}", rightW - 60f), rx + 30f, bodyY + 106f + idx * 54f, arP)
                }
            }
            val badges = report.badges.ifEmpty { listOf(ListeningStats.Badge("privacy", "本地隐私守护", "零云端上报")) }
            val bTitleP = textPaint(20f, Color.WHITE, bold = true)
            val bSubP = textPaint(16f, 0x94FFFFFF.toInt())
            badges.take(3).forEachIndexed { idx, b ->
                val by = bodyY + 266f + idx * 70f
                canvas.drawRoundRect(RectF(rx + 28f, by, rx + rightW - 28f, by + 58f), 16f, 16f, chipBg)
                canvas.drawText(fitText(bTitleP, b.title, rightW - 88f), rx + 44f, by + 26f, bTitleP)
                canvas.drawText(fitText(bSubP, b.subtitle, rightW - 88f), rx + 44f, by + 48f, bSubP)
            }
        }

        // 7. 底部隐私声明页脚
        val today = LocalDate.now()
        val stamp = "${today.year}.${today.monthValue.toString().padStart(2, '0')}.${today.dayOfMonth.toString().padStart(2, '0')}"
        canvas.drawText("100% 本地离线生成 · 零云端上报", pad, hf - 48f, textPaint(20f, 0x7AFFFFFF))
        canvas.drawText("Nckik′s music · $stamp", wf - pad, hf - 48f, textPaint(20f, 0x7AFFFFFF, align = Paint.Align.RIGHT))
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
        val chooser = Intent.createChooser(intent, "分享听歌年报").apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(chooser)
    }
}
