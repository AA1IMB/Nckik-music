package com.nckik.music.ui.sheets

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.input.pointer.pointerInput
import android.graphics.Bitmap
import android.graphics.Typeface
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nckik.music.core.ListeningStats
import com.nckik.music.ui.StatsCardAspect
import com.nckik.music.ui.StatsCardExporter
import com.nckik.music.ui.StatsCardOptions
import com.nckik.music.ui.StatsCardStyle
import com.nckik.music.ui.StatsSourceVisuals
import com.nckik.music.ui.components.GlassBadge
import com.nckik.music.ui.components.GlassButton
import com.nckik.music.ui.components.GlassCard
import com.nckik.music.ui.components.GlassChoiceRow
import com.nckik.music.ui.components.GlassModalSheet
import com.nckik.music.ui.components.GlassOutlinedButton
import com.nckik.music.ui.components.GlassSection
import com.nckik.music.ui.components.GlassSheetHeader
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons
import com.nckik.music.ui.theme.NckikSpacing
import java.time.LocalDate
import java.util.TimeZone
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private enum class StatsSheetTab(val label: String) { Dashboard("数据看板"), Card("听歌报告") }
private enum class StatsRankTab(val id: String, val label: String) {
    Tracks("tracks", "曲目"), Artists("artists", "歌手"), Albums("albums", "专辑"),
}

@Composable
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
fun StatsReportSheet(
    statsStore: ListeningStats.StatsStore,
    hiddenTracks: Set<String>,
    hiddenSources: Set<String>,
    onFilters: (Set<String>, Set<String>) -> Unit,
    customTypeface: Typeface?,
    onNotify: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    var tab by rememberSaveable { mutableStateOf(StatsSheetTab.Dashboard) }
    var range by rememberSaveable { mutableStateOf("all") }
    val currentYear = remember { LocalDate.now().year }
    var selectedYear by rememberSaveable { mutableIntStateOf(currentYear) }
    var rankTab by rememberSaveable { mutableStateOf(StatsRankTab.Tracks) }
    var privacyExpanded by rememberSaveable { mutableStateOf(false) }

    var cardStyleId by rememberSaveable {
        mutableStateOf(if (tokens.isDark) StatsCardStyle.Black.id else StatsCardStyle.White.id)
    }
    var cardAspectId by rememberSaveable { mutableStateOf(StatsCardAspect.Portrait.id) }
    var hideSourcesInCard by rememberSaveable { mutableStateOf(false) }
    var hideTitlesInCard by rememberSaveable { mutableStateOf(false) }
    var exporting by remember { mutableStateOf(false) }

    val tzOffsetMin = remember { TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000 }
    val availableYears = remember(statsStore.events, tzOffsetMin, currentYear) {
        buildSet {
            add(currentYear)
            statsStore.events.forEach { ev ->
                val y = ListeningStats.localDateParts(ev.playedAt, tzOffsetMin).year
                if (y > 1970) add(y)
            }
        }.sortedDescending()
    }
    val effectiveYear = if (selectedYear in availableYears) selectedYear else availableYears.first()
    val nowMs = remember(statsStore.updatedAt) { System.currentTimeMillis() }

    var device by rememberSaveable { mutableStateOf("") }
    var selectedDay by rememberSaveable { mutableStateOf<String?>(null) }
    var lastDay by rememberSaveable(range, effectiveYear) { mutableStateOf<String?>(null) }
    val origin = remember(context) { com.nckik.music.data.localStatsPrefix(context) }
    val events = remember(statsStore.events, device, origin) {
        when (device) {
            "" -> statsStore.events
            "here" -> statsStore.events.filter { it.id.startsWith(origin) }
            else -> statsStore.events.filter { it.device == device }
        }
    }
    val review = remember(events, range, effectiveYear, hiddenTracks, hiddenSources, tzOffsetMin, nowMs) {
        ListeningStats.dailyReview(events, ListeningStats.FilterOptions(range = range, year = effectiveYear, nowMs = nowMs, tzOffsetMin = tzOffsetMin,
            hiddenTracks = hiddenTracks, hiddenSources = hiddenSources))
    }
    val (report, insights) = remember(events, range, effectiveYear, hiddenTracks, hiddenSources, tzOffsetMin, nowMs) {
        ListeningStats.dashboard(
            events,
            ListeningStats.FilterOptions(
                range = range,
                nowMs = nowMs,
                tzOffsetMin = tzOffsetMin,
                hiddenTracks = hiddenTracks,
                hiddenSources = hiddenSources,
                year = effectiveYear,
                topLimit = 12,
            ),
        )
    }

    val cardStyle = StatsCardStyle.entries.firstOrNull { it.id == cardStyleId } ?: StatsCardStyle.White
    val cardAspect = StatsCardAspect.entries.firstOrNull { it.id == cardAspectId } ?: StatsCardAspect.Portrait

    var previewBitmap by remember { mutableStateOf<Bitmap?>(null) }
    DisposableEffect(Unit) {
        onDispose { previewBitmap?.recycle() }
    }
    LaunchedEffect(tab, report, cardStyle, cardAspect, hideSourcesInCard, hideTitlesInCard, customTypeface) {
        if (tab != StatsSheetTab.Card) return@LaunchedEffect
        val rendered = withContext(Dispatchers.Default) {
            StatsCardExporter.renderBitmap(
                report,
                StatsCardOptions(
                    style = cardStyle,
                    aspect = cardAspect,
                    hideSources = hideSourcesInCard,
                    hideTitles = hideTitlesInCard,
                    typeface = customTypeface,
                ),
            )
        }
        val old = previewBitmap
        previewBitmap = rendered
        old?.recycle()
    }

    GlassModalSheet(
        handleDragOnly = true,
        onHandleDismiss = onDismiss,
        tabletWidth = 940.dp,
        onDismissRequest = onDismiss,
        sheetState = sheetState,
    ) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(.9f)) {
            GlassSheetHeader(
                title = "听歌统计",
                onDismiss = onDismiss,
                trailing = {
                    val hiddenTotal = hiddenTracks.size + hiddenSources.size
                    GlassTextButton(onClick = { privacyExpanded = !privacyExpanded }) {
                        Text(if (hiddenTotal > 0) "隐私筛选 ($hiddenTotal)" else "隐私筛选", maxLines = 1)
                    }
                },
            )
            Column(
                Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState())
                    .padding(horizontal = NckikSpacing.page)
                    .padding(top = NckikSpacing.xs, bottom = NckikSpacing.page),
                verticalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
            ) {
                // 顶层视图切换：数据看板 / 视觉年报
                GlassChoiceRow(
                    title = "视图模式",
                    current = tab.name,
                    options = StatsSheetTab.entries.map { it.name to it.label },
                    columns = 2,
                ) { picked -> tab = StatsSheetTab.valueOf(picked) }

                GlassChoiceRow("统计设备", device, listOf("" to "全部", "here" to "本机", "windows" to "Windows",
                    "android" to "Android", "other" to "其他"), columns = 3) { device = it }
                if (device == "here") Text("仅含本次安装从 2.9.4 起记录的播放。旧记录可按平台查看。", style = MaterialTheme.typography.bodySmall)
                // 时间范围切换
                GlassChoiceRow(
                    title = "时间范围",
                    current = range,
                    options = listOf("7d" to "近 7 天", "month" to "本月", "year" to "今年", "all" to "全部"),
                    columns = 4,
                ) { range = it }

                if (range == "year" && availableYears.size > 1) {
                    GlassChoiceRow(
                        title = "统计年份",
                        current = effectiveYear,
                        options = availableYears.take(4).map { it to "${it} 年" },
                        columns = minOf(4, availableYears.size),
                    ) { selectedYear = it }
                }

                if (privacyExpanded) {
                    GlassSection("隐私筛选", "临时隐藏敏感音源或曲目，不删除原记录") {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
                            verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
                        ) {
                            ListeningStats.SOURCES.forEach { src ->
                                val hidden = src in hiddenSources
                                val bg = if (hidden) tokens.acInk.copy(alpha = .2f) else tokens.badgeFill
                                Box(
                                    Modifier.clip(tokens.capsuleShape).background(bg)
                                        .clickable {
                                            onFilters(hiddenTracks, if (hidden) hiddenSources - src else hiddenSources + src)
                                        }
                                        .padding(horizontal = 12.dp, vertical = 6.dp),
                                ) {
                                    Text(
                                        (if (hidden) "已隐藏 · " else "") + StatsSourceVisuals.label(src),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = if (hidden) tokens.acInk else tokens.fg,
                                    )
                                }
                            }
                        }
                        if (hiddenTracks.isNotEmpty() || hiddenSources.isNotEmpty()) {
                            GlassTextButton(onClick = {
                                onFilters(emptySet(), emptySet())
                            }) { Text("恢复全部隐藏项（已隐藏 ${hiddenTracks.size} 首曲目）") }
                        }
                    }
                }

                if (tab == StatsSheetTab.Dashboard) {
                    val today = LocalDate.parse(ListeningStats.localDateParts(nowMs, tzOffsetMin).dateKey)
                    val diff = review.recent - review.previous
                    fun elapsed(n: Long) = if (n < 60) "$n 秒" else ListeningStats.formatDurationText(n)
                    fun label(n: Long) = today.minusDays(n).toString().takeLast(5)
                    GlassSection("近 7 天对比", "今天尚未结束") {
                        Text("${label(6)} 至今天 · ${elapsed(review.recent)}")
                        Text("${label(13)} 至 ${label(7)} · ${elapsed(review.previous)}")
                        Text(if (diff == 0L) "与上周持平" else (if (diff > 0) "增加 " else "减少 ") + elapsed(kotlin.math.abs(diff)))
                    }
                    selectedDay?.let { date ->
                        val day = LocalDate.parse(date)
                        val detail = remember(review, date) {
                            ListeningStats.dashboard(review.days[date].orEmpty(), ListeningStats.FilterOptions(nowMs = nowMs, tzOffsetMin = tzOffsetMin))
                        }
                        UtilitySheet(date, { lastDay = date; selectedDay = null }) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                GlassTextButton({ selectedDay = day.minusDays(1).toString() }) { Text("前一天") }
                                GlassTextButton({ selectedDay = day.plusDays(1).toString() }, enabled = day < today) { Text("后一天") }
                            }
                            Text("${elapsed(detail.report.totalSec)} · ${detail.report.totalPlays} 次有效播放")
                            detail.insights.devices.forEach { (id, sec) ->
                                val name = when (id) { "windows" -> "Windows"; "android" -> "Android"; else -> "其他设备" }
                                Text("$name · ${elapsed(sec)}", color = tokens.ctl)
                            }
                            if (detail.report.totalPlays == 0) Text("当天没有听歌记录")
                            detail.report.topTracks.forEach { track ->
                                Text(listOf(track.title, track.artist, "${track.plays} 次").filter { it.isNotBlank() }.joinToString(" · "))
                            }
                        }
                    }
                    DashboardContent(
                        onDay = { selectedDay = it },
                        lastDay = lastDay,
                        insights = insights,
                        report = report,
                        rankTab = rankTab,
                        onRankTab = { rankTab = it },
                        onHideTrack = { key ->
                            onFilters(hiddenTracks + key, hiddenSources)
                            onNotify("已在统计与报告中隐藏该曲目")
                        },
                        onSwitchToCard = { tab = StatsSheetTab.Card },
                    )
                } else {
                    ShareCardContent(
                        report = report,
                        preview = previewBitmap,
                        style = cardStyle,
                        aspect = cardAspect,
                        hideSources = hideSourcesInCard,
                        hideTitles = hideTitlesInCard,
                        exporting = exporting,
                        onStyle = { cardStyleId = it.id },
                        onAspect = { cardAspectId = it.id },
                        onHideSources = { hideSourcesInCard = it },
                        onHideTitles = { hideTitlesInCard = it },
                        onExport = { shareAfter ->
                            if (exporting) return@ShareCardContent
                            exporting = true
                            scope.launch {
                                try {
                                    val uri = withContext(Dispatchers.IO) {
                                        val bmp = StatsCardExporter.renderBitmap(
                                            report,
                                            StatsCardOptions(
                                                style = cardStyle,
                                                aspect = cardAspect,
                                                hideSources = hideSourcesInCard,
                                                hideTitles = hideTitlesInCard,
                                                typeface = customTypeface,
                                            ),
                                        )
                                        try {
                                            val stamp = if (report.range == "year") report.year.toString() else report.range
                                            val name = "nckik_report_${stamp}_${cardStyle.id}_${System.currentTimeMillis() % 10000}.png"
                                            StatsCardExporter.savePngToGallery(context, bmp, name)
                                        } finally {
                                            bmp.recycle()
                                        }
                                    }
                                    if (shareAfter) {
                                        StatsCardExporter.shareImage(context, uri)
                                    } else {
                                        onNotify("高清听歌报告已保存到相册 Pictures/NckikMusic")
                                    }
                                } catch (e: Exception) {
                                    onNotify("导出失败：${e.message ?: "请检查存储空间"}")
                                } finally {
                                    exporting = false
                                }
                            }
                        },
                    )
                }
            }
        }
    }
}

@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun DashboardContent(
    lastDay: String?,
    onDay: (String) -> Unit,
    insights: ListeningStats.Insights,
    report: ListeningStats.StatsReport,
    rankTab: StatsRankTab,
    onRankTab: (StatsRankTab) -> Unit,
    onHideTrack: (String) -> Unit,
    onSwitchToCard: () -> Unit,
) {
    val tokens = LocalNckikTheme.current

    // 听歌画像 Hero 卡片
    GlassCard {
        Column(
            Modifier.fillMaxWidth().padding(NckikSpacing.md),
            verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
        ) {
            Text(report.persona, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = tokens.fg)
            Text(
                if (report.totalPlays > 0) "活跃 ${report.activeDays} 天 · 跨 ${report.sources.size} 个音源 · 听过 ${report.uniqueTracks} 首曲目"
                else "单曲收听满 30 秒或 50% 自动记入本地统计",
                style = MaterialTheme.typography.bodySmall,
                color = tokens.ctl,
            )
            if (report.badges.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
                    verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
                ) {
                    report.badges.forEach { badge ->
                        GlassBadge("${badge.title} · ${badge.subtitle}", tinted = true)
                    }
                }
            }
            GlassButton(onClick = onSwitchToCard, modifier = Modifier.padding(top = 4.dp)) {
                Icon(NckikIcons.Share, null, Modifier.size(16.dp))
                Text("  生成听歌报告图")
            }
        }
    }

    // 2×2 核心指标卡
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
        KpiCard("累计时长", ListeningStats.formatDurationText(report.totalSec),
            "${report.uniqueTracks} 曲 · ${report.uniqueArtists} 歌手", Modifier.weight(1f))
        KpiCard("有效播放", "${report.totalPlays} 次", "活跃 ${report.activeDays} 天", Modifier.weight(1f))
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
        KpiCard("连续听歌", "${report.currentStreak} 天", "最长 ${report.longestStreak} 天", Modifier.weight(1f))
        KpiCard("Hi-Res 占比", "${(report.hiResRatio * 100.0).roundToInt()}%",
            "无损 ${(report.losslessRatio * 100.0).roundToInt()}%", Modifier.weight(1f))
    }

    if (report.totalSec > 0) GlassSection("设备时长") {
        val names = mapOf("windows" to "Windows", "android" to "Android", "other" to "其他设备")
        names.forEach { (id, name) ->
            val seconds = insights.devices[id] ?: return@forEach
            val fraction = seconds.toFloat() / report.totalSec
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(name, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = tokens.fg)
                    Text("${ListeningStats.formatDurationText(seconds)} · ${(fraction * 100).roundToInt()}%",
                        style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
                }
                Box(Modifier.fillMaxWidth().height(6.dp).clip(CircleShape).background(tokens.fg.copy(alpha = .08f))) {
                    Box(Modifier.fillMaxWidth(fraction).height(6.dp).clip(CircleShape).background(tokens.acInk))
                }
            }
        }
        fun average(n: Int) = ListeningStats.formatDurationText((report.totalSec + n / 2) / n)
        Text("活跃日平均 ${average(report.activeDays)} · 单次平均 ${average(report.totalPlays)}",
            style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
        Text("听得最久 ${insights.peakDate}（${ListeningStats.formatDurationText(insights.peakSec)}）",
            style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
    }

    // 24 小时时段分布曲线（Compose 原生 Canvas）
    GlassSection(
        "24 小时听歌节律",
        if (report.peakHour >= 0) "峰值 ${report.peakHour.toString().padStart(2, '0')}:00" else null,
    ) {
        HourlyCurveCanvas(report, Modifier.fillMaxWidth().height(132.dp))
    }

    // 12 周听歌热力图（Compose 原生 Canvas）
    GlassSection("近 12 周活跃热力图") {
        HeatmapGridCanvas(report, Modifier.fillMaxWidth().height(160.dp), onDay)
        GlassTextButton({ onDay(lastDay ?: report.heatmap.last().date) }) { Text("查看每日详情") }
    }

    // 跨音源足迹
    GlassSection("跨音源足迹") {
        if (report.sources.isEmpty()) {
            Text("这段时间没有播放记录", color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
        } else {
            report.sources.forEach { row ->
                val color = Color(StatsSourceVisuals.colorArgb(row.source))
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(color))
                        Text(
                            StatsSourceVisuals.label(row.source),
                            Modifier.weight(1f).padding(start = 6.dp),
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                        )
                        Text(
                            "${row.plays} 次 · ${ListeningStats.formatDurationText(row.sec)} · ${(row.ratio * 100.0).roundToInt()}%",
                            style = MaterialTheme.typography.bodySmall,
                            color = tokens.ctl,
                        )
                    }
                    Box(Modifier.fillMaxWidth().height(6.dp).clip(CircleShape).background(tokens.fg.copy(alpha = .08f))) {
                        Box(Modifier.fillMaxWidth(row.ratio.toFloat().coerceIn(0.03f, 1f)).height(6.dp).clip(CircleShape).background(color))
                    }
                }
            }
        }
    }

    // 热门榜单（曲目 / 歌手 / 专辑）
    GlassSection("热门榜单") {
        GlassChoiceRow(
            title = "榜单分类",
            current = rankTab.id,
            options = StatsRankTab.entries.map { it.id to it.label },
            columns = 3,
        ) { picked -> onRankTab(StatsRankTab.entries.first { it.id == picked }) }

        when (rankTab) {
            StatsRankTab.Tracks -> {
                if (report.topTracks.isEmpty()) Text("暂无曲目榜单", color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
                else report.topTracks.forEachIndexed { i, tr ->
                    Row(
                        Modifier.fillMaxWidth().clip(tokens.controlShape)
                            .background(tokens.fg.copy(alpha = .04f))
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            (i + 1).toString().padStart(2, '0'),
                            Modifier.width(24.dp),
                            color = tokens.acInk,
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                        Column(Modifier.weight(1f)) {
                            Text(tr.title, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium)
                            Text(
                                "${tr.artist.ifBlank { "未知艺人" }} · ${StatsSourceVisuals.label(tr.source)}" +
                                    if (tr.hiRes) " · Hi-Res" else "",
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.bodySmall,
                                color = tokens.ctl,
                            )
                        }
                        Text("${tr.plays}次", style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
                        GlassTextButton(onClick = { onHideTrack(tr.trackKey) }) { Text("隐藏", fontSize = 12.sp) }
                    }
                }
            }
            StatsRankTab.Artists -> {
                if (report.topArtists.isEmpty()) Text("暂无歌手榜单", color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
                else report.topArtists.forEachIndexed { i, ar ->
                    RankSimpleRow(i + 1, ar.artist, "听过 ${ar.trackCount} 首曲目", "${ar.plays} 次 · ${ListeningStats.formatDurationText(ar.sec)}")
                }
            }
            StatsRankTab.Albums -> {
                if (report.topAlbums.isEmpty()) Text("暂无专辑榜单", color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
                else report.topAlbums.forEachIndexed { i, al ->
                    RankSimpleRow(i + 1, al.album, "${al.artist.ifBlank { "群星" }} · ${al.trackCount} 首", "${al.plays} 次 · ${ListeningStats.formatDurationText(al.sec)}")
                }
            }
        }
    }
}

@Composable
private fun KpiCard(title: String, value: String, subtitle: String, modifier: Modifier = Modifier) {
    val tokens = LocalNckikTheme.current
    GlassCard(modifier) {
        Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
            Text(value, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(subtitle, style = MaterialTheme.typography.labelSmall, color = tokens.ctl, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun RankSimpleRow(rank: Int, title: String, sub: String, trailing: String) {
    val tokens = LocalNckikTheme.current
    Row(
        Modifier.fillMaxWidth().clip(tokens.controlShape).background(tokens.fg.copy(alpha = .04f))
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(rank.toString().padStart(2, '0'), Modifier.width(24.dp), color = tokens.acInk, fontWeight = FontWeight.Bold)
        Column(Modifier.weight(1f)) {
            Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium)
            Text(sub, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
        }
        Text(trailing, style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
    }
}

@Composable
private fun HourlyCurveCanvas(report: ListeningStats.StatsReport, modifier: Modifier = Modifier) {
    val tokens = LocalNckikTheme.current
    val gridColor = tokens.fg.copy(alpha = .08f)
    val accent = tokens.acInk
    val panel = tokens.panel
    Column(modifier) {
        Canvas(Modifier.fillMaxWidth().weight(1f)) {
            val padH = 8.dp.toPx()
            val padT = 10.dp.toPx()
            val padB = 6.dp.toPx()
            val cw = size.width - padH * 2f
            val ch = size.height - padT - padB
            if (cw <= 0f || ch <= 0f || report.hourly.size < 2) return@Canvas
            val maxSec = max(1L, report.hourly.maxOfOrNull { it.sec } ?: 1L)

            for (i in 0..3) {
                val y = padT + ch * i / 3f
                drawLine(gridColor, Offset(padH, y), Offset(size.width - padH, y), strokeWidth = 1f)
            }
            val n = report.hourly.size
            val pts = report.hourly.mapIndexed { i, b ->
                Offset(padH + cw * i / (n - 1).toFloat(), padT + ch - (b.sec.toFloat() / maxSec) * ch * 0.9f)
            }
            val dx = pts[1].x - pts[0].x
            val ys = FloatArray(n) { pts[it].y }
            val m = StatsCardExporter.computeMonotoneTangents(ys, dx)
            val step = dx / 3f
            val stroke = Path().apply {
                moveTo(pts[0].x, pts[0].y)
                for (i in 0 until n - 1) {
                    cubicTo(
                        pts[i].x + step, pts[i].y + m[i] * step,
                        pts[i + 1].x - step, pts[i + 1].y - m[i + 1] * step,
                        pts[i + 1].x, pts[i + 1].y,
                    )
                }
            }
            val area = Path().apply {
                addPath(stroke)
                lineTo(pts.last().x, padT + ch)
                lineTo(pts.first().x, padT + ch)
                close()
            }
            drawPath(area, Brush.verticalGradient(listOf(accent.copy(alpha = .42f), accent.copy(alpha = .02f)), padT, padT + ch))
            drawPath(stroke, accent, style = Stroke(width = 2.4.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
            if (report.peakHour in 0..23 && report.totalPlays > 0) {
                val pk = pts[report.peakHour]
                drawCircle(panel, 6.dp.toPx(), pk)
                drawCircle(accent, 4.dp.toPx(), pk)
            }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            listOf("00h", "06h", "12h", "18h", "23h").forEach { label ->
                Text(label, style = MaterialTheme.typography.labelSmall, color = tokens.ctl)
            }
        }
    }
}

@Composable
private fun HeatmapGridCanvas(report: ListeningStats.StatsReport, modifier: Modifier, onDay: (String) -> Unit) {
    val tokens = LocalNckikTheme.current
    val levels = remember(tokens.acInk, tokens.fg) {
        listOf(
            tokens.fg.copy(alpha = .07f),
            tokens.acInk.copy(alpha = .24f),
            tokens.acInk.copy(alpha = .48f),
            tokens.acInk.copy(alpha = .74f),
            tokens.acInk,
        )
    }
    val currentDayAction by androidx.compose.runtime.rememberUpdatedState(onDay)
    val bounds = remember(report) { mutableListOf<androidx.compose.ui.geometry.Rect>() }
    Canvas(modifier.pointerInput(report) {
        detectTapGestures { point ->
            val index = bounds.indexOfFirst { it.contains(point) }
            report.heatmap.getOrNull(index)?.let { currentDayAction(it.date) }
        }
    }) {
        bounds.clear()
        val cols = 12
        val rows = 7
        val gap = 4.dp.toPx()
        val cell = minOf(
            (size.width - gap * (cols - 1)) / cols,
            (size.height - gap * (rows - 1)) / rows,
            16.dp.toPx(),
        ).coerceAtLeast(6f)
        val gridW = cols * cell + (cols - 1) * gap
        val startX = ((size.width - gridW) / 2f).coerceAtLeast(0f)
        val startY = ((size.height - (rows * cell + (rows - 1) * gap)) / 2f).coerceAtLeast(0f)
        val rad = CornerRadius(3.dp.toPx(), 3.dp.toPx())
        report.heatmap.forEachIndexed { idx, item ->
            val col = idx / rows
            val row = idx % rows
            val x = startX + col * (cell + gap)
            val y = startY + row * (cell + gap)
            bounds.add(androidx.compose.ui.geometry.Rect(x, y, x + cell, y + cell).inflate(gap / 2))
            drawRoundRect(
                color = levels[item.level.coerceIn(0, 4)],
                topLeft = Offset(startX + col * (cell + gap), startY + row * (cell + gap)),
                size = Size(cell, cell),
                cornerRadius = rad,
            )
        }
    }
}

@Composable
private fun ShareCardContent(
    report: ListeningStats.StatsReport,
    preview: Bitmap?,
    style: StatsCardStyle,
    aspect: StatsCardAspect,
    hideSources: Boolean,
    hideTitles: Boolean,
    exporting: Boolean,
    onStyle: (StatsCardStyle) -> Unit,
    onAspect: (StatsCardAspect) -> Unit,
    onHideSources: (Boolean) -> Unit,
    onHideTitles: (Boolean) -> Unit,
    onExport: (shareAfter: Boolean) -> Unit,
) {
    val tokens = LocalNckikTheme.current
    GlassSection("风格与画幅") {
        GlassChoiceRow(
            title = "报告风格",
            current = style.id,
            options = StatsCardStyle.entries.map { it.id to it.label },
            columns = 2,
        ) { picked -> onStyle(StatsCardStyle.entries.first { it.id == picked }) }
        GlassChoiceRow(
            title = "画幅尺寸",
            current = aspect.id,
            options = StatsCardAspect.entries.map { it.id to it.label },
            columns = 2,
        ) { picked -> onAspect(StatsCardAspect.entries.first { it.id == picked }) }
        if (aspect == StatsCardAspect.Portrait) {
            SwitchRow("隐藏音源分布", hideSources, onHideSources)
        }
        SwitchRow("隐藏曲名与歌手", hideTitles, onHideTitles)
    }

    Box(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp))
            .background(tokens.base.copy(alpha = .5f))
            .border(1.dp, tokens.fg.copy(alpha = .14f), RoundedCornerShape(20.dp))
            .padding(NckikSpacing.sm),
        contentAlignment = Alignment.Center,
    ) {
        if (preview != null) {
            Image(
                bitmap = preview.asImageBitmap(),
                contentDescription = "听歌报告预览",
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .fillMaxWidth(if (aspect == StatsCardAspect.Portrait) 0.72f else 0.92f)
                    .aspectRatio(aspect.width.toFloat() / aspect.height.toFloat())
                    .clip(RoundedCornerShape(10.dp)),
            )
        } else {
            Box(Modifier.height(260.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.5.dp, color = tokens.acInk)
            }
        }
    }

    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
        GlassButton(
            onClick = { onExport(false) },
            enabled = !exporting,
            modifier = Modifier.weight(1f),
        ) { Text(if (exporting) "正在渲染…" else "保存高清 PNG") }
        GlassOutlinedButton(
            onClick = { onExport(true) },
            enabled = !exporting,
        ) { Text("保存并分享") }
    }
}
