package com.nckik.music.ui.sheets

import kotlin.math.roundToInt
import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import com.nckik.music.ui.components.useTabletPage
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nckik.music.BuildConfig
import com.nckik.music.audio.DesktopLyricConfig
import com.nckik.music.audio.PlaybackService
import com.nckik.music.audio.UnplayableTrackAction
import com.nckik.music.audio.desktopLyricArgb
import com.nckik.music.audio.normalizeDesktopLyricHex
import com.nckik.music.audio.sungColorPresets
import com.nckik.music.audio.unsungColorPresets
import com.nckik.music.core.CORE_ALGO_VERSION
import com.nckik.music.core.CustomTheme
import com.nckik.music.core.ListeningStats
import com.nckik.music.core.RhythmConfig
import com.nckik.music.data.AppSettingsState
import com.nckik.music.data.AppUpdater
import com.nckik.music.sources.ND_KEY
import com.nckik.music.sources.NavidromeProvider
import com.nckik.music.sources.NavidromeServerConfig
import com.nckik.music.sources.SourceErrorCode
import com.nckik.music.sources.WD_KEY
import com.nckik.music.sources.WebDavProvider
import com.nckik.music.sources.WebDavServerConfig
import com.nckik.music.sources.normalizePrivateServerUrl
import com.nckik.music.sources.requireData
import com.nckik.music.sources.sourceFailure
import com.nckik.music.storage.AccountsDisplayState
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.storage.isValidGatewayUrl
import com.nckik.music.ui.AppUpdateUiState
import com.nckik.music.ui.MainViewModel
import com.nckik.music.audio.UsbExclusiveMode
import com.nckik.music.storage.StreamCacheLimit
import com.nckik.music.storage.formatStorageBytes
import com.nckik.music.ui.components.GlassBadge
import com.nckik.music.ui.components.GlassButton
import com.nckik.music.ui.components.GlassCard
import com.nckik.music.ui.components.GlassChoiceRow
import com.nckik.music.ui.components.GlassDivider
import com.nckik.music.ui.components.GlassLevel
import com.nckik.music.ui.components.GlassModalSheet
import com.nckik.music.ui.components.GlassSection
import com.nckik.music.ui.components.GlassSheetHeader
import com.nckik.music.ui.components.GlassSlider
import com.nckik.music.ui.components.GlassSwitch
import com.nckik.music.ui.components.GlassDialog
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.components.GlassTextField
import com.nckik.music.ui.components.glassSurface
import com.nckik.music.ui.components.liquidBackdropSource
import com.nckik.music.ui.components.rememberGlassBackdrop
import com.nckik.music.ui.streamQualityOptions
import com.nckik.music.ui.theme.GlassStyle
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.MiniPlayerMetrics
import com.nckik.music.ui.theme.NckikIcons
import com.nckik.music.ui.theme.NckikSpacing
import com.nckik.music.ui.theme.systemTypography
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class SettingsActions(
    val onScan: () -> Unit,
    val onAddFolder: () -> Unit,
    val onRemoveFolder: (Uri) -> Unit,
    val onImportAutoEq: () -> Unit,
    val onExportAutoEq: () -> Unit,
    val onImportTheme: () -> Unit,
    val onExportTheme: () -> Unit,
    val onImportBackup: () -> Unit,
    val onExportBackup: () -> Unit,
    val onImportBackdrop: () -> Unit,
    val onResetBackdrop: () -> Unit,
    val onImportFont: () -> Unit,
    val onResetFont: () -> Unit,
    val onRequestOverlayPermission: () -> Unit,
)

class AppUpdateActions(
    val onCheck: () -> Unit,
    val onDownload: () -> Unit,
    val onCancelDownload: () -> Unit,
    val onInstall: () -> Unit,
    val onRetry: () -> Unit,
    val onOpenUrl: (String) -> Unit,
)

private enum class Category(val label: String, val icon: ImageVector) {
    Appearance("外观", NckikIcons.Sun),
    Playback("播放", NckikIcons.Play),
    Audio("音频", NckikIcons.MusicNote),
    Lyrics("歌词", NckikIcons.Lyrics),
    Library("曲库", NckikIcons.SourceLibrary),
    Account("账号", NckikIcons.Account),
    Link("设备互联", NckikIcons.QrCode),
    Storage("存储与备份", NckikIcons.Folder),
    Updates("关于", NckikIcons.Refresh),
}

@Composable
@OptIn(ExperimentalMaterial3Api::class)
fun SettingsSheet(
    coverAccent: String?,
    onResetRadio: (MusicSourceId) -> Unit,
    progress: com.nckik.music.audio.LoudnessScanProgress,
    scanGain: (Boolean) -> Unit,
    cancelGain: () -> Unit,
    onOpenPeq: () -> Unit,
    peqName: String,
    streamCacheBytes: Long,
    onClearStreamCache: () -> Unit,
    settings: AppSettingsState,
    accounts: AccountsDisplayState,
    initialAccountCategory: Boolean,
    scanning: Boolean,
    onUpdate: ((AppSettingsState) -> AppSettingsState) -> Unit,
    onToggleDesktopLyrics: () -> Unit,
    onUpdateDesktopLyrics: ((DesktopLyricConfig) -> DesktopLyricConfig) -> Unit,
    onGatewayEnabled: (Boolean) -> Unit,
    onGatewayUrl: (String) -> Unit,
    onLogin: (MusicSourceId) -> Unit,
    onLogout: (MusicSourceId) -> Unit,
    actions: SettingsActions,
    appUpdateState: AppUpdateUiState,
    appUpdateActions: AppUpdateActions,
    libraryModel: MainViewModel,
    listeningStats: ListeningStats.StatsStore,
    onOpenStats: () -> Unit,
    onClearStats: () -> Unit,
    onBrowse: (Boolean) -> Unit,
    onOpenLanTransfer: () -> Unit,
    onDismiss: () -> Unit,
) {
    com.nckik.music.ui.theme.GlassRegion("settings") {
        val tokens = LocalNckikTheme.current
        var category by rememberSaveable(initialAccountCategory) {
            mutableStateOf<Category?>(if (initialAccountCategory) Category.Account else null)
        }
        val tablet = useTabletPage()
        val window = androidx.compose.ui.platform.LocalConfiguration.current
        val twoColumns = tablet && window.screenWidthDp >= 760 && window.fontScale <= 1.5f
        val selected = category ?: Category.Appearance.takeIf { twoColumns }
        val homeScroll = rememberScrollState()
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        val scope = rememberCoroutineScope()
        GlassModalSheet(
            handleDragOnly = true,
            onHandleDismiss = onDismiss,
            tabletWidth = if (twoColumns) 960.dp else 680.dp,
            onDismissRequest = {
                if (category == null || twoColumns) {
                    onDismiss()
                } else {
                    category = null
                    if (!tablet) scope.launch { sheetState.show() }
                }
            },
            sheetState = sheetState,
        ) {
            Row(Modifier.fillMaxWidth().fillMaxHeight(if (twoColumns) .94f else .86f)) {
                if (twoColumns) {
                    Column(
                        Modifier.width(204.dp).fillMaxHeight().padding(start = 12.dp)
                            .clip(tokens.cardShape).background(tokens.fg.copy(alpha = .045f))
                            .verticalScroll(homeScroll).selectableGroup().padding(8.dp),
                    ) {
                        Text("设置", Modifier.padding(12.dp), style = MaterialTheme.typography.titleLarge)
                        Category.entries.forEach { item ->
                            val active = selected == item
                            val color = if (active) tokens.acInk else tokens.fg
                            Row(
                                Modifier.fillMaxWidth().clip(tokens.controlShape)
                                    .background(if (active) tokens.acInk.copy(alpha = .14f) else Color.Transparent)
                                    .selectable(active, role = Role.Tab) {
                                        if (item == Category.Link) onOpenLanTransfer() else category = item
                                    }.heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(item.icon, null, Modifier.size(20.dp), tint = color)
                                Text(item.label, color = color, style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                    }
                }
                Column(Modifier.weight(1f).fillMaxHeight()) {
                    GlassSheetHeader(
                        selected?.label ?: "设置",
                        onBack = if (twoColumns) null else category?.let { { category = null } },
                        onDismiss = onDismiss,
                    )
                    key(selected) {
                        Column(
                            Modifier.fillMaxWidth().weight(1f).verticalScroll(if (selected == null) homeScroll else rememberScrollState())
                                .padding(horizontal = NckikSpacing.page).padding(top = NckikSpacing.sm, bottom = NckikSpacing.page),
                            verticalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
                        ) {
                            when (selected) {
                                null -> Category.entries.forEach { item ->
                                    ActionRow(item.label, item.icon, {
                                        if (item == Category.Link) onOpenLanTransfer() else category = item
                                    })
                                }
                                Category.Link -> Unit
                                Category.Library -> {
                                    GlassSection("聚合搜索", "在搜索结果右侧打开开关，按所选音源搜索。") {
                                        com.nckik.music.ui.librarySources.filter { it != MusicSourceId.LOCAL }.forEach { source ->
                                            SwitchRow(source.label, source.id in settings.searchSources) { enabled ->
                                                onUpdate { current -> current.copy(searchSources = if (enabled)
                                                    current.searchSources + source.id else current.searchSources - source.id) }
                                            }
                                        }
                                    }
                                    ActionRow("私有曲库", NckikIcons.Folder,
                                        { onBrowse(settings.webdav.enabled && !settings.navidrome.enabled) })
                                    LibrarySettings(settings.safFolderUris, scanning, actions)
                                }
                                Category.Appearance -> AppearanceSettings(settings, onUpdate, actions)
                                Category.Account -> {
                                    AccountSettings(
                                        accounts, libraryModel, settings, onBrowse,
                                        onGatewayEnabled, onGatewayUrl, onLogin, onLogout,
                                    )
                                }
                                Category.Playback, Category.Audio, Category.Lyrics -> {
                                    PlaybackSettings(coverAccent, requireNotNull(selected), accounts.selectedSource(), onResetRadio, progress, scanGain, cancelGain, settings, onOpenPeq, peqName, onUpdate, onToggleDesktopLyrics, onUpdateDesktopLyrics)
                                }
                                Category.Storage -> {
                                    StatsStorageSection(
                                        stats = listeningStats,
                                        includeInBackup = settings.backupIncludeStats,
                                        onOpenStats = onOpenStats,
                                        onToggleIncludeInBackup = { checked -> onUpdate { it.copy(backupIncludeStats = checked) } },
                                        onClearStats = onClearStats,
                                    )
                                    GlassSection("音频缓存", formatStorageBytes(streamCacheBytes)) {
                                        GlassChoiceRow("缓存上限", settings.streamCacheLimit.mb,
                                            StreamCacheLimit.entries.map { it.mb to it.label }, columns = 2) { mb ->
                                            onUpdate { it.copy(streamCacheLimitMb = mb) }
                                        }
                                        Text("缓存满后自动清理最久未听的歌曲。",
                                            style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
                                        ActionRow("清理在线缓存", NckikIcons.Refresh, onClearStreamCache, enabled = streamCacheBytes > 0)
                                    }
                                    BackupSettings(actions)
                                }
                                Category.Updates -> UpdateSettings(appUpdateState, appUpdateActions)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun GlassMaterialPreviewCard(material: GlassStyle) {
    val tokens = LocalNckikTheme.current
    val backdrop = rememberGlassBackdrop()
    val tint = tokens.ac
    val horizon = if (tokens.isDark) Color(0xFF495079) else Color(0xFFB3C7F7)
    val sun = if (tokens.isDark) Color(0xFFE97862) else Color(0xFFFFB48B)
    val sleeve = remember(tint, horizon, sun) { Brush.linearGradient(listOf(horizon, tint, sun)) }
    Box(
        Modifier.fillMaxWidth().height(148.dp).clip(tokens.cardShape),
        contentAlignment = Alignment.Center,
    ) {
        // 单独录制封面图案，胶囊和前景文字不进入自己的采样层。
        Box(
            Modifier.matchParentSize().liquidBackdropSource(backdrop)
                .background(sleeve).drawWithCache {
                    val light = Brush.radialGradient(
                        listOf(sun, sun.copy(alpha = 0f)), Offset(size.width * .65f, size.height * .23f), size.height,
                    )
                    onDrawBehind {
                        drawRect(light)
                        drawCircle(horizon, size.height * .64f, Offset(size.width * .18f, size.height))
                        drawCircle(tint, size.height * .43f, Offset(size.width * .90f, size.height * .6f))
                        drawRect(tokens.base.copy(alpha = .38f))
                    }
                },
        )
        Row(
            Modifier.padding(horizontal = NckikSpacing.sm).fillMaxWidth().height(MiniPlayerMetrics.height)
                .glassSurface(tokens.miniPlayerShape, level = GlassLevel.Floating, backdrop = backdrop)
                .padding(horizontal = MiniPlayerMetrics.inset),
            horizontalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(MiniPlayerMetrics.cover)
                    .clip(tokens.concentricShape(tokens.miniPlayerRadiusDp, MiniPlayerMetrics.inset)).background(sleeve),
                contentAlignment = Alignment.Center,
            ) {
                Icon(NckikIcons.MusicNote, null, tint = Color.White)
            }
            Column(Modifier.weight(1f)) {
                Text(material.label, style = MaterialTheme.typography.titleSmall, color = tokens.fg, maxLines = 1)
            }
        }
    }
}

@Composable
private fun AppearanceSettings(
    settings: AppSettingsState,
    onUpdate: ((AppSettingsState) -> AppSettingsState) -> Unit,
    actions: SettingsActions,
) {
    val theme = settings.customTheme
    fun changeTheme(transform: (CustomTheme) -> CustomTheme) {
        onUpdate { it.copy(customTheme = transform(it.customTheme)) }
    }
    fun changeRhythm(transform: (RhythmConfig) -> RhythmConfig) {
        changeTheme { it.copy(rhythm = transform(it.rhythm)) }
    }

    // 拖动只更新两处预览，松手后通过既有设置回调持久化，避免每帧写盘和重新配置播放服务。
    val tokens = LocalNckikTheme.current
    var radius by remember(theme.radius) { mutableFloatStateOf(theme.radius.toFloat()) }
    var blur by remember(theme.lyricBlur) { mutableFloatStateOf(theme.lyricBlur.toFloat()) }
    var scale by remember(theme.fontScale) { mutableFloatStateOf(theme.fontScale.toFloat()) }
    var clarity by remember(settings.liquidLevel) { mutableFloatStateOf(settings.liquidLevel.coerceIn(0, 100).toFloat()) }
    val preview = remember(tokens, radius, blur, scale, clarity, settings.glassStyle) {
        tokens.copy(glassStyle = GlassStyle.fromId(settings.glassStyle), liquidLevel = clarity.toInt(), radiusDp = radius.dp, blurScale = blur, fontScale = scale)
    }
    val typography = remember(scale, tokens.fontFamily) { systemTypography(scale, tokens.fontFamily) }
    GlassSection("主题与配色") {
        GlassChoiceRow("主题模式", settings.themeMode, listOf("dark" to "夜间", "light" to "日间", "auto" to "自动")) { mode ->
            onUpdate { it.copy(themeMode = mode) }
        }
        val material = GlassStyle.fromId(settings.glassStyle)
        GlassChoiceRow("玻璃材质", material.id, GlassStyle.entries.map { it.id to it.label }) { id ->
            onUpdate { it.copy(glassStyle = id) }
        }
        CompositionLocalProvider(LocalNckikTheme provides preview) {
            MaterialTheme(typography = typography) {
                GlassMaterialPreviewCard(GlassStyle.fromId(settings.glassStyle))
            }
        }
        if (material == GlassStyle.Liquid) {
            SettingSlider("通透强度", settings.liquidLevel.coerceIn(0, 100).toDouble(), 0f..100f,
                "%.0f%%", steps = 99, onPreview = { clarity = kotlin.math.round(it) }) { value ->
                onUpdate { it.copy(liquidLevel = kotlin.math.round(value).toInt().coerceIn(0, 100)) }
            }
            GlassChoiceRow("应用范围", settings.glassScope,
                listOf("all" to "全部界面", "dock" to "仅悬浮栏", "custom" to "自定义")) { scope ->
                onUpdate { it.copy(glassScope = scope) }
            }
            if (settings.glassScope == "custom") {
                listOf("dock" to "悬浮栏", "player" to "播放页控件", "queue" to "播放队列",
                    "library" to "曲库与歌手页", "settings" to "设置页面", "popup" to "菜单与弹窗")
                    .forEach { (id, label) ->
                        SwitchRow(label, id in settings.glassAreas) { enabled ->
                            onUpdate { it.copy(glassAreas = if (enabled) it.glassAreas + id else it.glassAreas - id) }
                        }
                    }
            }
            GlassChoiceRow("渲染质量", settings.glassQuality,
                listOf("auto" to "自动", "standard" to "标准", "high" to "高画质")) { quality ->
                onUpdate { it.copy(glassQuality = quality) }
            }
        }
        if (material == GlassStyle.Liquid && (Build.VERSION.SDK_INT < 33 || settings.lowMotion)) {
            Text(
                "实时折射需要 Android 13 或更高版本，并关闭省电模式。",
                style = MaterialTheme.typography.bodySmall, color = LocalNckikTheme.current.ctl,
            )
        }
        GlassChoiceRow(
            "预设", theme.preset,
            listOf("default" to "默认", "oled" to "OLED 纯黑", "warm-paper" to "暖纸", "mist" to "极简灰雾"),
            columns = 2,
        ) { preset ->
            changeTheme { it.copy(preset = preset) }
        }
        GlassChoiceRow("主色", theme.accentMode, listOf("cover" to "封面取色", "mono" to "纯灰阶", "fixed" to "固定色")) { mode ->
            changeTheme { it.copy(accentMode = mode) }
        }
        if (theme.accentMode == "fixed") {
            AccentField(theme.accentColor) { color -> changeTheme { it.copy(accentColor = color) } }
        }
    }
    val backdrop = settings.customBackdrop
    GlassSection("自定义背景图", backdrop.displayName.ifBlank { "跟随封面" }) {
        ActionRow("选择背景图片", NckikIcons.ImportDoc, actions.onImportBackdrop)
        if (backdrop.enabled) {
            SettingSlider("模糊", backdrop.blurDp.toDouble(), 0f..24f, "%.0f dp", steps = 23) { blur ->
                onUpdate { it.copy(customBackdrop = it.customBackdrop.copy(blurDp = blur.toFloat())) }
            }
            SettingSlider("遮罩浓度", backdrop.dimAlpha * 100.0, 25f..85f, "%.0f%%", steps = 59) { dim ->
                onUpdate { it.copy(customBackdrop = it.customBackdrop.copy(dimAlpha = dim.toFloat() / 100)) }
            }
            ActionRow("恢复封面背景", NckikIcons.Refresh, actions.onResetBackdrop)
        }
    }
    GlassSection("应用字体", settings.customFontName.ifBlank { "系统默认" }) {
        ActionRow("导入字体", NckikIcons.ImportDoc, actions.onImportFont)
        Text("支持 .ttf / .otf，导入后在应用和桌面歌词中全局生效。",
            style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
        if (settings.customFontFile.isNotBlank()) {
            ActionRow("恢复默认", NckikIcons.Refresh, actions.onResetFont)
        }
    }
    GlassSection("形态与排版") {
        Column(
            Modifier.fillMaxWidth().background(tokens.badgeFill, preview.cardShape).padding(NckikSpacing.md),
            verticalArrangement = Arrangement.spacedBy(NckikSpacing.xxs),
        ) {
            Text("在这一刻听见", style = typography.titleMedium, color = tokens.fg, maxLines = 1)
            val focus = if (Build.VERSION.SDK_INT >= 31 && !tokens.lowMotion) {
                Modifier.blur(blur.dp)
            } else Modifier
            Text("下一段旋律", focus, style = typography.bodyMedium,
                color = tokens.fg.copy(alpha = .8f - .16f * blur), maxLines = 1)
        }
        SettingSlider("圆角", theme.radius, 6f..22f, "%.0f dp", steps = 15, onPreview = { radius = it }) { value ->
            changeTheme { it.copy(radius = value) }
        }
        SettingSlider("歌词模糊", theme.lyricBlur, 0f..1.5f, "%.2f×", onPreview = { blur = it }) { value ->
            changeTheme { it.copy(lyricBlur = value) }
        }
        SettingSlider("字号缩放", theme.fontScale, .85f..1.25f, "%.2f×", onPreview = { scale = it }) { value ->
            changeTheme { it.copy(fontScale = value) }
        }
        SwitchRow("流光背景", settings.flowingLight) { value -> onUpdate { it.copy(flowingLight = value) } }
        if (settings.flowingLight) {
            SettingSlider("流光强度", settings.flowStrength.toDouble(), 15f..50f, "%.0f%%", steps = 34) { value ->
                onUpdate { it.copy(flowStrength = value.roundToInt()) }
            }
            SettingSlider("模糊程度", settings.flowBlur.toDouble(), 60f..140f, "%.0f%%", steps = 15) { value ->
                onUpdate { it.copy(flowBlur = value.roundToInt()) }
            }
            SettingSlider("旋转速度", settings.flowSpeed.toDouble(), 0f..200f, "%.0f%%", steps = 19) { value ->
                onUpdate { it.copy(flowSpeed = value.roundToInt()) }
            }
        }
        SwitchRow("省电模式", settings.lowMotion) { value -> onUpdate { it.copy(lowMotion = value) } }
    }
    GlassSection("音乐律动") {
        SwitchRow("播放时显示", theme.rhythm.enabled) { value -> changeRhythm { it.copy(enabled = value) } }
        if (theme.rhythm.enabled) {
            SwitchRow("氛围呼吸", theme.rhythm.effects.ambient) { value ->
                changeRhythm { it.copy(effects = it.effects.copy(ambient = value)) }
            }
            SwitchRow("极简频谱", theme.rhythm.effects.bars) { value ->
                changeRhythm { it.copy(effects = it.effects.copy(bars = value)) }
            }
            SwitchRow("封面微光环", theme.rhythm.effects.ring) { value ->
                changeRhythm { it.copy(effects = it.effects.copy(ring = value)) }
            }
            SettingSlider("灵敏度", theme.rhythm.intensity, .2f..1.5f, "%.2f") { intensity ->
                changeRhythm { it.copy(intensity = intensity) }
            }
            SettingSlider("平滑度", theme.rhythm.smoothing, 0.4f..0.92f, "%.2f") { smoothing ->
                changeRhythm { it.copy(smoothing = smoothing) }
            }
            if (theme.rhythm.effects.bars) {
                SettingSlider("频谱高度", theme.rhythm.barScale * 100, 50f..200f, "%.0f%%", steps = 29) { scale ->
                    changeRhythm { it.copy(barScale = scale / 100) }
                }
                SettingSlider("不透明度", theme.rhythm.barOpacity * 100, 10f..100f, "%.0f%%", steps = 17) { opacity ->
                    changeRhythm { it.copy(barOpacity = opacity / 100) }
                }
            }
        }
    }
    GlassSection("主题分享") {
        ActionRow("导入主题", NckikIcons.ImportDoc, actions.onImportTheme)
        ActionRow("导出主题", NckikIcons.ExportDoc, actions.onExportTheme)
    }
}

@Composable
private fun AccentField(color: String, onApply: (String) -> Unit) {
    var input by rememberSaveable(color) { mutableStateOf(color) }
    val valid = Regex("#[0-9a-fA-F]{6}").matches(input)
    HexColorField("固定色值", "#8ab4ff", input, { if (it.length <= 7) input = it }, valid && input != color) {
        onApply(input.lowercase())
    }
}

@Composable
private fun HexColorField(
    label: String,
    placeholder: String,
    input: String,
    onInput: (String) -> Unit,
    canApply: Boolean,
    onApply: () -> Unit,
) {
    GlassTextField(
        value = input,
        onValueChange = onInput,
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
        label = { Text(label) },
        placeholder = { Text(placeholder) },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { if (canApply) onApply() }),
        trailingIcon = { GlassTextButton(onClick = onApply, enabled = canApply) { Text("应用") } },
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DesktopLyricColorField(
    title: String,
    color: String,
    presets: List<Pair<String, String>>,
    defaultColor: Color,
    onApply: (String) -> Unit,
) {
    var input by rememberSaveable(color) { mutableStateOf(color) }
    val normalized = normalizeDesktopLyricHex(input)
    val selectedName = presets.firstOrNull { it.first == color }?.second
    fun select(hex: String) {
        input = hex
        if (hex != color) onApply(hex)
    }

    Column(Modifier.fillMaxWidth().selectableGroup()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            LyricSwatch(presets.first().second, defaultColor, color.isEmpty(), showName = true) { select("") }
        }
        FlowRow(Modifier.fillMaxWidth()) {
            val options = if (selectedName == null) presets + (color to "自定义") else presets
            for ((hex, name) in options.drop(1)) {
                val swatch = desktopLyricArgb(hex) ?: continue
                LyricSwatch(name, Color(swatch), color == hex, showName = presets.size <= 3) { select(hex) }
            }
        }
    }
    val label = if (color.isNotEmpty() && selectedName != null && input == color) selectedName else "自定义色值"
    HexColorField(
        label, "#RRGGBB", input, { input = it.trim() },
        canApply = normalized.isNotEmpty() && input != color,
    ) { select(normalized) }
}

@Composable
private fun LyricSwatch(name: String, swatch: Color, selected: Boolean, showName: Boolean, onClick: () -> Unit) {
    val tokens = LocalNckikTheme.current
    Row(
        Modifier.clip(tokens.capsuleShape)
            .selectable(selected, role = Role.RadioButton, onClick = onClick)
            .height(44.dp).padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier.size(32.dp)
                .semantics { if (!showName) contentDescription = name }
                .border(2.dp, if (selected) tokens.acInk else Color.Transparent, CircleShape)
                .padding(4.dp).background(swatch, CircleShape)
                .border(1.dp, tokens.fg.copy(alpha = .22f), CircleShape),
        )
        if (showName) {
            Text(name, Modifier.padding(end = 4.dp), style = MaterialTheme.typography.labelMedium,
                color = if (selected) tokens.acInk else tokens.ctl)
        }
    }
}

@Composable
private fun PrivateAccountSection(model: MainViewModel, settings: AppSettingsState, dav: Boolean, browse: (Boolean) -> Unit) {
    val nd = settings.navidrome
    val wd = settings.webdav
    val enabled = if (dav) wd.enabled else nd.enabled
    val serverUrl = if (dav) wd.serverUrl else nd.serverUrl
    var expanded by rememberSaveable { mutableStateOf(enabled || serverUrl.isNotBlank()) }
    var url by remember { mutableStateOf(serverUrl) }
    var root by remember { mutableStateOf(wd.rootPath) }
    var auth by remember { mutableStateOf(if (dav) wd.authType else "basic") }
    var user by remember { mutableStateOf(if (dav) wd.username else nd.username) }
    var password by remember { mutableStateOf("") }
    var webDavTrackCount by remember { mutableIntStateOf(0) }
    val task = rememberLibraryTask()
    LaunchedEffect(enabled) {
        if (dav && enabled) webDavTrackCount = withContext(Dispatchers.IO) { model.privateLibrary.index().size }
    }
    val status = when {
        !enabled -> "未配置"
        dav -> "已索引 $webDavTrackCount 首"
        else -> "已连接 · ${nd.serverVersion}"
    }
    GlassSection(
        title = if (dav) "WebDAV 私有网盘" else "Navidrome（Subsonic）",
        subtitle = status,
        expanded = expanded,
        onToggle = { expanded = !expanded },
    ) {
        GlassTextField(url, { if (url != it) password = ""; url = it }, { Text("服务器地址") }, Modifier.fillMaxWidth(), enabled = !task.busy)
        if (url.trim().startsWith("http://", true)) Text("HTTP 未加密，请仅在可信网络中使用", style = MaterialTheme.typography.bodySmall)
        if (dav) {
            GlassTextField(root, { root = it }, { Text("根路径") }, Modifier.fillMaxWidth(), enabled = !task.busy)
            GlassChoiceRow("认证方式", auth, listOf("basic" to "Basic", "bearer" to "Bearer", "anonymous" to "匿名")) {
                if (!task.busy) { auth = it; password = "" }
            }
        }
        if (auth == "basic") GlassTextField(user, { user = it }, { Text("用户名") }, Modifier.fillMaxWidth(), enabled = !task.busy)
        if (auth != "anonymous") GlassTextField(
            value = password,
            onValueChange = { password = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text(if (auth == "bearer") "访问令牌" else "密码") }, singleLine = true, enabled = !task.busy,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            visualTransformation = PasswordVisualTransformation(),
        )
        task.Status()
        Row {
            GlassButton(onClick = {
                task.run {
                    val address = normalizePrivateServerUrl(url)
                        ?: sourceFailure(SourceErrorCode.UNSUPPORTED, "请输入有效的 HTTP 或 HTTPS 地址")
                    if (dav) {
                        val config = WebDavServerConfig(true, address, root.trim().ifBlank { "/" }, auth,
                            if (auth == "basic") user.trim() else "")
                        withContext(Dispatchers.IO) { WebDavProvider.testConnection(config, password).requireData() }
                        model.configureLibrary(WD_KEY, password) { it.copy(webdav = config) }
                        webDavTrackCount = 0
                    } else {
                        val config = NavidromeServerConfig(true, address, user.trim())
                        val version = withContext(Dispatchers.IO) { NavidromeProvider.testConnection(config, password).requireData() }
                        model.configureLibrary(ND_KEY, password) { it.copy(navidrome = config.copy(serverVersion = version)) }
                    }
                    password = ""
                    task.message = "连接已保存"
                }
            }, enabled = !task.busy && url.isNotBlank() && (auth != "basic" || user.isNotBlank()) &&
                (auth == "anonymous" || password.isNotEmpty())) { Text("连接并保存") }
            GlassTextButton(onClick = { browse(dav) }, enabled = enabled && !task.busy) { Text("浏览曲库") }
        }
        if (enabled) Row {
            if (dav) GlassTextButton(onClick = {
                task.run { webDavTrackCount = withContext(Dispatchers.IO) { model.privateLibrary.scan(settings).size } }
            }, enabled = !task.busy) { Text("扫描曲库") }
            GlassTextButton(onClick = {
                task.run {
                    model.configureLibrary(if (dav) WD_KEY else ND_KEY, "") {
                        if (dav) it.copy(webdav = WebDavServerConfig()) else it.copy(navidrome = NavidromeServerConfig())
                    }
                }
            }, enabled = !task.busy) { Text("断开清除") }
        }
    }
}

@Composable
private fun AccountSettings(
    accounts: AccountsDisplayState,
    model: MainViewModel,
    settings: AppSettingsState,
    onBrowse: (Boolean) -> Unit,
    onGatewayEnabled: (Boolean) -> Unit,
    onGatewayUrl: (String) -> Unit,
    onLogin: (MusicSourceId) -> Unit,
    onLogout: (MusicSourceId) -> Unit,
) {
    MusicSourceId.entries.filterNot { it == MusicSourceId.LOCAL }.forEach { source ->
        AccountStatusRow(source, accounts.profiles[source.id], onLogin = onLogin, onLogout = onLogout)
    }
    key(settings.navidrome) { PrivateAccountSection(model, settings, false, onBrowse) }
    key(settings.webdav) { PrivateAccountSection(model, settings, true, onBrowse) }
    var expanded by rememberSaveable { mutableStateOf(accounts.customGatewayEnabled) }
    GlassSection(
        title = "自定义兼容上游网关",
        subtitle = "高级设置，默认关闭",
        expanded = expanded,
        onToggle = { expanded = !expanded },
    ) {
        SwitchRow("启用自定义网关", accounts.customGatewayEnabled, onGatewayEnabled)
        var input by rememberSaveable(accounts.customGatewayUrl) { mutableStateOf(accounts.customGatewayUrl) }
        val value = input.trim()
        val valid = value.isEmpty() || isValidGatewayUrl(value)
        val canSave = valid && value != accounts.customGatewayUrl
        GlassTextField(
            value = input,
            onValueChange = { input = it },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            label = { Text("网关 URL") },
            placeholder = { Text("https://gateway.example.com") },
            isError = !valid,
            supportingText = if (valid) null else {
                { Text("请输入 HTTP 或 HTTPS 地址，省略登录信息、查询参数和片段") }
            },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { if (canSave) onGatewayUrl(value) }),
            trailingIcon = { GlassTextButton(onClick = { onGatewayUrl(value) }, enabled = canSave) { Text("保存") } },
        )
    }
}

@Composable
private fun BackgroundPlaybackSettings() {
    val context = LocalContext.current
    fun hint(): String {
        val restricted = Build.VERSION.SDK_INT >= 28 &&
            context.getSystemService(android.app.ActivityManager::class.java)?.isBackgroundRestricted == true
        val exempt = context.getSystemService(android.os.PowerManager::class.java)
            ?.isIgnoringBatteryOptimizations(context.packageName) == true
        return when {
            restricted -> "系统限制了后台运行。请在应用信息中允许后台活动。"
            exempt -> "已关闭系统电池优化。若仍有断音，请检查手机的后台管理设置。"
            else -> "锁屏后断音？可在应用信息的电池设置中允许后台运行，这会增加耗电。"
        }
    }
    var summary by remember { mutableStateOf(hint()) }
    val details = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        summary = hint()
    }
    ActionRow("后台播放设置", NckikIcons.OutputDevice, onClick = {
        try {
            details.launch(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
        } catch (_: android.content.ActivityNotFoundException) {
            summary = "请在系统设置中找到本应用，检查后台运行权限。"
        }
    }, summary = summary)
}

@Composable
internal fun DeviceProfileSettings(settings: AppSettingsState, onUpdate: ((AppSettingsState) -> AppSettingsState) -> Unit) {
    GlassSection("设备音频场景") {
        SwitchRow("按输出设备记忆音频配置", settings.deviceProfilesEnabled) { enabled ->
            onUpdate { it.copy(deviceProfilesEnabled = enabled) }
        }
        SwitchRow("新接入外接设备安全音量保护", settings.deviceSafeVolumeCap) { enabled ->
            onUpdate { it.copy(deviceSafeVolumeCap = enabled) }
        }
        if (settings.deviceSafeVolumeCap) SettingSlider("安全音量上限", settings.deviceSafeVolumeMax * 100,
            15f..100f, "%.0f%%", steps = 84) { value -> onUpdate { it.copy(deviceSafeVolumeMax = value / 100) } }
        GlassButton(onClick = PlaybackService::rememberDevice) { Text("记住当前设备配置") }
        settings.deviceProfiles.keys.forEach { key ->
            GlassTextButton({
                onUpdate { it.copy(deviceProfiles = kotlinx.serialization.json.JsonObject(it.deviceProfiles - key),
                    peq = it.peq.copy(devicePresets = it.peq.devicePresets - key)) }
            }) { Text("清除 · $key") }
        }
    }
}

@Composable
private fun PlaybackSettings(
    coverAccent: String?,
    page: Category,
    activeSource: MusicSourceId,
    onResetRadio: (MusicSourceId) -> Unit,
    progress: com.nckik.music.audio.LoudnessScanProgress,
    scanGain: (Boolean) -> Unit,
    cancelGain: () -> Unit,
    settings: AppSettingsState,
    onOpenPeq: () -> Unit,
    peqName: String,
    onUpdate: ((AppSettingsState) -> AppSettingsState) -> Unit,
    onToggleDesktopLyrics: () -> Unit,
    onUpdateDesktopLyrics: ((DesktopLyricConfig) -> DesktopLyricConfig) -> Unit,
) {
    if (page == Category.Playback) {
        GlassSection("启动播放", "关闭时保留上次进度，启动后保持暂停。") {
            SwitchRow("启动时自动播放", settings.startupAutoplay) { enabled ->
                onUpdate { it.copy(startupAutoplay = enabled) }
            }
            if (settings.startupAutoplay) {
                GlassChoiceRow("启动时播放", if (settings.radioEnabled) "radio" else "resume",
                    listOf("resume" to "上次听的歌", "radio" to "个性电台"), columns = 2) { value ->
                    onUpdate { it.copy(radioEnabled = value == "radio") }
                }
            }
        }
        GlassSection("个性电台", "按听歌记录和红心选歌，自动跳过电台已播歌曲") {
            GlassChoiceRow("电台音源", settings.radioSource,
                listOf("follow" to "跟随当前音源") + MusicSourceId.entries.map { it.id to it.label }, columns = 2
            ) { id -> onUpdate { it.copy(radioSource = id) } }
            GlassChoiceRow("选曲偏好", settings.radioMode, listOf(
                "recommend" to "推荐", "explore" to "探索", "revisit" to "重温",
                "similar" to "相似歌曲", "artist" to "同歌手",
            ), columns = 3) { mode -> onUpdate { it.copy(radioMode = mode) } }
            if (settings.radioMode == "recommend") {
                GlassChoiceRow("新歌比例", settings.radioDiscovery.toString(),
                    listOf("10" to "10%", "30" to "30%", "50" to "50%", "80" to "80%"), columns = 4
                ) { value -> onUpdate { it.copy(radioDiscovery = value.toInt()) } }
            }
            Text("下次选曲时生效。相似歌曲优先选同歌手或同专辑的歌。", style = MaterialTheme.typography.bodySmall,
                color = LocalNckikTheme.current.ctl)
            val source = MusicSourceId.entries.firstOrNull { it.id == settings.radioSource } ?: activeSource
            var confirm by remember(source) { mutableStateOf(false) }
            GlassTextButton({ confirm = true }) { Text("重置${source.label}的已播记录") }
            if (confirm) GlassDialog(onDismissRequest = { confirm = false },
                title = { Text("重置${source.label}的已播记录？") },
                text = { Text("电台可再次推荐这个音源里听过的歌。其他音源、听歌统计和「不感兴趣」记录会保留。") },
                confirmButton = { GlassTextButton(onClick = { confirm = false; onResetRadio(source) }) { Text("重置记录") } },
                dismissButton = { GlassTextButton(onClick = { confirm = false }) { Text("取消") } })
        }
        GlassSection("在线播放") {
            GlassChoiceRow(
                "歌曲无法播放时", settings.trackAction.id, UnplayableTrackAction.entries.map { it.id to it.label },
            ) { value ->
                onUpdate { it.withTrackAction(UnplayableTrackAction.fromSetting(value)) }
            }
            Text(
                when (settings.trackAction) {
                    UnplayableTrackAction.Fallback -> "遇到灰歌或试听片段时，从其他音源查找完整版。找不到时保留可用的试听片段。"
                    UnplayableTrackAction.Skip -> "遇到灰歌、试听片段或取流失败时跳到下一首。单曲循环或没有可播曲目时停止。"
                },
                style = MaterialTheme.typography.bodySmall, color = LocalNckikTheme.current.ctl,
            )
        }
        GlassSection("后台与通知") {
            BackgroundPlaybackSettings()
            SwitchRow("实时播放通知", settings.liveUpdatesEnabled) { value ->
                onUpdate { it.copy(liveUpdatesEnabled = value) }
            }
            Text(
                "Android 16 及以上可在通知中查看播放进度。",
                style = MaterialTheme.typography.bodySmall,
                color = LocalNckikTheme.current.ctl,
            )
            if (Build.VERSION.SDK_INT >= 36 && settings.liveUpdatesEnabled) {
                LiveUpdatesPermissionButton()
            }
        }
    }
    if (page == Category.Audio) {
        DeviceProfileSettings(settings, onUpdate)
        GlassSection("声音与回放") {
            SwitchRow("USB 独占", settings.usbExclusive != UsbExclusiveMode.Off) { enabled ->
                onUpdate { it.withUsbExclusive(enabled) }
            }
            Text("若锁屏或切到后台后断音，请在「播放 → 后台与通知 → 后台播放设置」中允许后台运行，并开启手机的后台保护。",
                style = MaterialTheme.typography.bodySmall, color = LocalNckikTheme.current.ctl)
            ActionRow("均衡器", NckikIcons.MusicNote, onOpenPeq,
                summary = if (settings.peq.enabled) peqName else "已关闭")
            GlassChoiceRow("ReplayGain", settings.replayGain, listOf("off" to "关闭", "track" to "曲目", "album" to "专辑")) { gain ->
                onUpdate { it.copy(replayGain = gain) }
            }
            GlassChoiceRow("目标响度", settings.rgTargetLufs, listOf(-18 to "-18 LUFS", -14 to "-14 LUFS")) { target ->
                onUpdate { it.copy(rgTargetLufs = target) }
            }
            if (progress.running) {
                Text("${progress.done}/${progress.total} · ${progress.currentTitle}", maxLines = 1)
                androidx.compose.material3.LinearProgressIndicator(
                    progress = { progress.done.toFloat() / progress.total.coerceAtLeast(1) }, modifier = Modifier.fillMaxWidth())
                GlassTextButton(cancelGain) { Text("取消") }
            } else {
                Row {
                    GlassTextButton({ scanGain(true) }) { Text("补扫响度") }
                    GlassTextButton({ scanGain(false) }) { Text("重新扫描全部") }
                }
                if (progress.total > 0) Text("写入 ${progress.written} · 跳过 ${progress.skipped} · 失败 ${progress.failed}")
            }
            progress.error?.let { Text(it) }
            SettingSlider("切歌淡入淡出", settings.crossfadeSec.toDouble(), 0f..6f, "%.0f s", steps = 5) { seconds ->
                onUpdate { it.copy(crossfadeSec = kotlin.math.round(seconds).toInt()) }
            }
            SwitchRow("同专辑无间隙优先", settings.crossfadeSameAlbumGapless) { enabled ->
                onUpdate { it.copy(crossfadeSameAlbumGapless = enabled) }
            }
            SwitchRow("暂停与切歌微淡变", settings.fadeOnPause) { enabled -> onUpdate { it.copy(fadeOnPause = enabled) } }
            SettingSlider("前级增益", settings.rgPreamp, -6f..6f, "%+.1f dB") { preamp ->
                onUpdate { it.copy(rgPreamp = preamp) }
            }
            SwitchRow("无缝播放", settings.gapless) { value -> onUpdate { it.copy(gapless = value) } }
            SwitchRow("低延迟输出（实验性）", settings.lowLatencyAudio) { value ->
                onUpdate { it.copy(lowLatencyAudio = value) }
            }
            Text(
                "缩短系统混音的播放延迟。若出现断音，请关闭。USB 独占不受此设置影响。",
                style = MaterialTheme.typography.bodySmall,
                color = LocalNckikTheme.current.ctl,
            )
            GlassChoiceRow("在线音质", settings.streamQuality, streamQualityOptions) { quality ->
                onUpdate { it.copy(streamQuality = quality) }
            }
        }
    }
    if (page == Category.Lyrics) {
        GlassSection("播放页歌词") {
            SwitchRow("显示译文", settings.lyricShowTranslation) { value ->
                onUpdate { it.copy(lyricShowTranslation = value) }
            }
            SwitchRow("显示音译", settings.lyricShowRoma) { value ->
                onUpdate { it.copy(lyricShowRoma = value) }
            }
            SettingSlider("字号", settings.lyricScale.toDouble(), 80f..140f, "%.0f%%", steps = 11) { value ->
                onUpdate { it.copy(lyricScale = value.toInt()) }
            }
            SettingSlider("滚动速度", settings.lyricSpeed.toDouble(), 50f..150f, "%.0f%%", steps = 19) { value ->
                onUpdate { it.copy(lyricSpeed = value.roundToInt()) }
            }
            SettingSlider("行间距", settings.lyricSpacing.toDouble(), 70f..160f, "%.0f%%", steps = 17) { value ->
                onUpdate { it.copy(lyricSpacing = value.toInt()) }
            }
        }
        GlassSection("歌词填充") {
            SwitchRow("无逐字时间时整句点亮", settings.wholeLineLrc) { enabled ->
                onUpdate { it.copy(wholeLineLrc = enabled) }
            }
            val fromCover = settings.lyricFill == "cover"
            var manualFill by rememberSaveable { mutableStateOf("") }
            val ink = LocalNckikTheme.current.fg
            val tint = com.nckik.music.ui.components.lyricFillColor(settings.lyricFill, coverAccent, ink)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                Text("已唱部分", color = tint, style = MaterialTheme.typography.titleMedium)
                Text(" · 未唱部分", color = ink.copy(alpha = .55f), style = MaterialTheme.typography.titleMedium)
            }
            SwitchRow("跟随封面", fromCover) { enabled ->
                if (enabled) manualFill = settings.lyricFill
                val next = if (enabled) "cover" else manualFill
                onUpdate { it.copy(lyricFill = next) }
            }
            if (!fromCover) {
                DesktopLyricColorField("已唱部分", settings.lyricFill,
                    listOf("" to "默认") + sungColorPresets.drop(1), ink) { color ->
                    onUpdate { it.copy(lyricFill = color) }
                }
            }
        }
        GlassSection("通知栏歌词", "锁屏时也可能显示歌词") {
            SwitchRow("在歌名位置显示歌词", settings.notificationLyrics) { enabled ->
                onUpdate { it.copy(notificationLyrics = enabled) }
            }
        }
        GlassSection("歌词匹配") {
            SwitchRow("自动在线配词", settings.bilAutoLyric) { value ->
                onUpdate { it.copy(bilAutoLyric = value) }
            }
            Text("无歌词时，从网易云或 QQ 音乐匹配歌词。",
                style = MaterialTheme.typography.bodySmall, color = LocalNckikTheme.current.ctl)
        }
        val desktop = settings.desktopLyrics
        GlassSection("桌面歌词", "首次开启需允许应用显示在其他应用上层") {
            SwitchRow("显示桌面歌词", desktop.enabled) { onToggleDesktopLyrics() }
            if (desktop.enabled) {
                SwitchRow("锁定防误触", desktop.locked) { locked ->
                    onUpdateDesktopLyrics { it.copy(locked = locked) }
                }
                SwitchRow("双语译文", desktop.showTranslation) { show ->
                    onUpdateDesktopLyrics { it.copy(showTranslation = show) }
                }
                SwitchRow("双行显示", desktop.twoLine) { twoLine ->
                    onUpdateDesktopLyrics { it.copy(twoLine = twoLine) }
                }
                SettingSlider("歌词字号", desktop.fontScale.toDouble(), .8f..1.5f, "%.2f×", steps = 13) { scale ->
                    onUpdateDesktopLyrics { it.copy(fontScale = scale.toFloat()) }
                }
                SettingSlider("背景透明度", desktop.bgAlpha * 100.0, 0f..90f, "%.0f%%", steps = 89) { percent ->
                    onUpdateDesktopLyrics { it.copy(bgAlpha = (percent / 100).toFloat()) }
                }
                GlassDivider()
                DesktopLyricColorField("已唱高亮颜色", desktop.sungColor, sungColorPresets, LocalNckikTheme.current.ac) { color ->
                    onUpdateDesktopLyrics { it.copy(sungColor = color) }
                }
                GlassDivider()
                DesktopLyricColorField("未唱文字颜色", desktop.unsungColor, unsungColorPresets, Color(0xB8FFFFFF)) { color ->
                    onUpdateDesktopLyrics { it.copy(unsungColor = color) }
                }
            }
        }
    }
}

@Composable
private fun LiveUpdatesPermissionButton() {
    val context = LocalContext.current
    val permission = Manifest.permission.POST_NOTIFICATIONS
    var granted by remember(context) {
        mutableStateOf(context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED)
    }
    var denied by rememberSaveable { mutableStateOf(false) }
    val request = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        granted = allowed
        denied = !allowed
        PlaybackService.refreshLiveUpdates()
    }
    val openSettings = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        granted = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
        PlaybackService.refreshLiveUpdates()
    }
    if (!granted) {
        GlassTextButton(onClick = {
            if (!denied) request.launch(permission)
            else openSettings.launch(
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
            )
        }) {
            Text(if (denied) "打开系统通知设置" else "允许通知")
        }
    }
}

@Composable
private fun StatsStorageSection(
    stats: ListeningStats.StatsStore,
    includeInBackup: Boolean,
    onOpenStats: () -> Unit,
    onToggleIncludeInBackup: (Boolean) -> Unit,
    onClearStats: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    var confirmingClear by rememberSaveable { mutableStateOf(false) }
    val totalSec = remember(stats.events) { stats.events.sumOf { it.listenedSec.toLong() } }
    val summary = if (stats.events.isEmpty()) "尚无有效播放记录"
    else "已记录 ${stats.events.size} 次有效播放 · 累计 ${ListeningStats.formatDurationText(totalSec)}"
    GlassSection("听歌统计") {
        Text(summary, style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
        ActionRow("查看听歌统计与报告", NckikIcons.BarChart, onOpenStats)
        SwitchRow("备份和互传时包含听歌记录", includeInBackup, onToggleIncludeInBackup)
        if (confirmingClear) {
            Text("清空本机全部统计（含同步记录）？其他设备不受影响。旧记录需确认后再导入，红心和歌单保留。", style = MaterialTheme.typography.bodySmall, color = tokens.ctl)
            Row(horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                GlassButton(onClick = { confirmingClear = false; onClearStats() }) { Text("清空统计") }
                GlassTextButton(onClick = { confirmingClear = false }) { Text("取消") }
            }
        } else {
            GlassTextButton(onClick = { confirmingClear = true }, enabled = stats.events.isNotEmpty()) {
                Text("清空听歌统计")
            }
        }
    }
}

@Composable
private fun LibrarySettings(
    folders: List<String>,
    scanning: Boolean,
    actions: SettingsActions,
) {
    GlassSection("本机曲库") {
        ActionRow(if (scanning) "正在扫描" else "重新扫描", NckikIcons.Refresh, actions.onScan, enabled = !scanning)
        GlassDivider()
        Text("已添加目录", style = MaterialTheme.typography.titleSmall)
        val tokens = LocalNckikTheme.current
        if (folders.isEmpty()) Text("尚未添加目录", color = tokens.ctl)
        folders.forEach { rawUri ->
            val uri = remember(rawUri) { Uri.parse(rawUri) }
            val label = remember(uri) {
                if (DocumentsContract.isTreeUri(uri)) DocumentsContract.getTreeDocumentId(uri) else rawUri
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(label, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis, color = tokens.ctl)
                GlassTextButton(onClick = { actions.onRemoveFolder(uri) }) { Text("移除") }
            }
        }
        ActionRow("添加目录", NckikIcons.Folder, actions.onAddFolder)
    }
}

@Composable
private fun BackupSettings(actions: SettingsActions) {
    GlassSection("备份") {
        ActionRow("导入备份", NckikIcons.ImportDoc, actions.onImportBackup)
        ActionRow("导出备份", NckikIcons.ExportDoc, actions.onExportBackup)
    }
}

@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun UpdateSettings(update: AppUpdateUiState, actions: AppUpdateActions) {
    val tokens = LocalNckikTheme.current
    GlassSection("关于应用") {
        Text("Nckik's music", style = MaterialTheme.typography.titleMedium)
        GlassBadge(BuildConfig.VERSION_NAME, tinted = true)
        Text("共享核心 $CORE_ALGO_VERSION", color = tokens.ctl)
        GlassBadge("10 组跨端对齐测试向量", tinted = true)
    }
    GlassSection("软件更新") {
        val openReleases = { actions.onOpenUrl(AppUpdater.RELEASES_URL) }
        when (update) {
            AppUpdateUiState.Idle, AppUpdateUiState.UpToDate -> {
                if (update == AppUpdateUiState.UpToDate) Text("已是最新版本", color = tokens.ctl)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                    GlassButton(onClick = actions.onCheck) { Text("检查 GitHub 更新") }
                    GlassTextButton(onClick = openReleases) { Text("打开发布页") }
                }
            }
            AppUpdateUiState.Checking -> {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    Text("正在检查更新…")
                }
            }
            is AppUpdateUiState.Available -> {
                val release = update.release
                Box(Modifier.fillMaxWidth().background(tokens.badgeFill, tokens.controlShape)) {
                    Column(Modifier.padding(NckikSpacing.sm), verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                        val isPrerelease = release.prerelease || release.version.prerelease.isNotEmpty()
                        val label = release.version.toString() + if (isPrerelease) "（预发布）" else ""
                        GlassBadge("发现新版本 $label", tinted = true)
                        val size = release.apk.sizeBytes.takeIf { it > 0 }?.let(::updateFileSize) ?: "未知"
                        Text("安装包大小 $size", color = tokens.ctl)
                        if (release.notes.isNotBlank()) {
                            androidx.compose.runtime.key(label) {
                                val height = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp.dp
                                Text(
                                    release.notes,
                                    modifier = Modifier.fillMaxWidth().heightIn(max = height * .36f)
                                        .verticalScroll(rememberScrollState()),
                                    style = MaterialTheme.typography.bodyMedium,
                                )
                            }
                        }
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                            GlassButton(onClick = actions.onDownload) { Text("下载并安装") }
                            GlassTextButton(onClick = { actions.onOpenUrl(release.apk.url) }) { Text("用浏览器下载") }
                        }
                    }
                }
            }
            is AppUpdateUiState.Downloading -> {
                val downloaded = updateFileSize(update.downloadedBytes)
                val bar = Modifier.fillMaxWidth().clip(tokens.controlShape)
                if (update.totalBytes > 0) {
                    val progress = (update.downloadedBytes.toFloat() / update.totalBytes).coerceIn(0f, 1f)
                    LinearProgressIndicator(progress = { progress }, modifier = bar, color = tokens.acInk)
                    val total = updateFileSize(update.totalBytes)
                    val percent = (progress * 100).toInt()
                    Text("已下载 $downloaded / $total（$percent%）", color = tokens.ctl)
                } else {
                    LinearProgressIndicator(modifier = bar, color = tokens.acInk)
                    Text("已下载 $downloaded，文件总大小未知", color = tokens.ctl)
                }
                GlassTextButton(onClick = actions.onCancelDownload) { Text("取消下载") }
            }
            is AppUpdateUiState.ReadyToInstall -> {
                val verification = if (update.download.sha256Verified) "SHA-256 校验通过" else "未提供该安装包的 SHA-256 校验值"
                Text("安装包已就绪（$verification）")
                if (update.needsPermission) {
                    Text("在系统设置中开启「允许来自此来源的应用」，然后返回安装。", color = tokens.ctl)
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                    GlassButton(onClick = actions.onInstall) { Text("立即安装") }
                    GlassTextButton(onClick = actions.onCheck) { Text("重新检查") }
                }
            }
            is AppUpdateUiState.Error -> {
                Text(update.message, color = MaterialTheme.colorScheme.error)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                    GlassButton(onClick = actions.onRetry) { Text("重试") }
                    GlassTextButton(onClick = openReleases) { Text("前往 GitHub Releases") }
                }
            }
        }
    }
    GlassSection("开源组件") {
        Text("界面与音频播放使用 Jetpack Compose、Material 3 和 AndroidX Media3，数据处理使用 Kotlin 协程与序列化库。这些组件采用 Apache 2.0 许可证。", color = tokens.ctl)
    }
}

private fun updateFileSize(bytes: Long): String = when {
    bytes >= 1024L * 1024 -> String.format(Locale.getDefault(), "%.1f MiB", bytes / (1024.0 * 1024))
    bytes >= 1024 -> String.format(Locale.getDefault(), "%.1f KiB", bytes / 1024.0)
    else -> "$bytes B"
}

@Composable
private fun SettingSlider(
    label: String,
    value: Double,
    range: ClosedFloatingPointRange<Float>,
    format: String,
    steps: Int = 0,
    onPreview: (Float) -> Unit = {},
    onChange: (Double) -> Unit,
) {
    var position by remember(value) { mutableFloatStateOf(value.toFloat().coerceIn(range)) }
    Column {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
            Text(String.format(Locale.ROOT, format, position), color = LocalNckikTheme.current.acInk)
        }
        GlassSlider(
            value = position,
            onValueChange = { position = it; onPreview(it) },
            onValueChangeFinished = { onChange(position.toDouble()) },
            valueRange = range,
            steps = steps,
            modifier = Modifier.semantics { contentDescription = label },
        )
    }
}

@Composable
internal fun SwitchRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
        GlassSwitch(checked, onChange, Modifier.semantics { contentDescription = label })
    }
}

@Composable
private fun ActionRow(label: String, icon: ImageVector, onClick: () -> Unit, enabled: Boolean = true, summary: String? = null) {
    val tokens = LocalNckikTheme.current
    Row(
        Modifier.fillMaxWidth().clip(tokens.controlShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .heightIn(min = 56.dp).padding(horizontal = NckikSpacing.xxs),
        horizontalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(20.dp), tint = if (enabled) tokens.acInk else tokens.ctl)
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyLarge, color = if (enabled) tokens.fg else tokens.ctl)
            if (summary != null) Text(summary, color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
        }
        Icon(NckikIcons.ChevronRight, null, Modifier.size(18.dp), tint = tokens.ctl)
    }
}
