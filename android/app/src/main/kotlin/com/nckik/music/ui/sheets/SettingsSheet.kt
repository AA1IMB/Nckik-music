package com.nckik.music.ui.sheets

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
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nckik.music.BuildConfig
import com.nckik.music.audio.PlaybackService
import com.nckik.music.core.CORE_ALGO_VERSION
import com.nckik.music.core.CustomTheme
import com.nckik.music.core.RhythmConfig
import com.nckik.music.data.AppSettingsState
import com.nckik.music.data.AppUpdater
import com.nckik.music.storage.AccountsDisplayState
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.storage.isValidGatewayUrl
import com.nckik.music.ui.AppUpdateUiState
import com.nckik.music.ui.streamQualityOptions
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons
import java.util.Locale
import kotlinx.coroutines.launch

class SettingsActions(
    val onScan: () -> Unit,
    val onAddFolder: () -> Unit,
    val onRemoveFolder: (Uri) -> Unit,
    val onImportTheme: () -> Unit,
    val onExportTheme: () -> Unit,
    val onImportBackup: () -> Unit,
    val onExportBackup: () -> Unit,
)

class AppUpdateActions(
    val onCheck: () -> Unit,
    val onDownload: () -> Unit,
    val onCancelDownload: () -> Unit,
    val onInstall: () -> Unit,
    val onRetry: () -> Unit,
    val onOpenUrl: (String) -> Unit,
)

private enum class Category(val label: String, val description: String) {
    Appearance("外观", "主题、歌词与音乐律动"),
    Account("账号", "平台账号与兼容网关"),
    Playback("播放", "响度补偿、前级与无缝播放"),
    Storage("存储", "本地目录与跨端迁移"),
    Updates("更新", "版本与开源组件"),
}

@Composable
@OptIn(ExperimentalMaterial3Api::class)
fun SettingsSheet(
    settings: AppSettingsState,
    accounts: AccountsDisplayState,
    initialAccountCategory: Boolean,
    scanning: Boolean,
    onUpdate: ((AppSettingsState) -> AppSettingsState) -> Unit,
    onGatewayEnabled: (Boolean) -> Unit,
    onGatewayUrl: (String) -> Unit,
    onLogin: (MusicSourceId) -> Unit,
    onLogout: (MusicSourceId) -> Unit,
    actions: SettingsActions,
    appUpdateState: AppUpdateUiState,
    appUpdateActions: AppUpdateActions,
    onOpenLanTransfer: () -> Unit,
    onDismiss: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    var category by rememberSaveable(initialAccountCategory) {
        mutableStateOf<Category?>(if (initialAccountCategory) Category.Account else null)
    }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    ModalBottomSheet(
        onDismissRequest = {
            if (category == null) {
                onDismiss()
            } else {
                category = null
                scope.launch { sheetState.show() }
            }
        },
        sheetState = sheetState,
        shape = RoundedCornerShape(topStart = tokens.radiusDp, topEnd = tokens.radiusDp),
        containerColor = tokens.panel,
        contentColor = tokens.fg,
    ) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(.86f).padding(horizontal = 18.dp)) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 52.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (category != null) {
                    IconButton(onClick = { category = null }) {
                        Icon(NckikIcons.ArrowBack, contentDescription = "返回设置分类")
                    }
                }
                Text(
                    category?.label ?: "设置",
                    style = MaterialTheme.typography.titleLarge,
                    modifier = Modifier.weight(1f).padding(start = if (category == null) 8.dp else 0.dp),
                )
                IconButton(onClick = onDismiss) { Icon(NckikIcons.Close, contentDescription = "关闭设置") }
            }
            key(category) {
                Column(
                    Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState())
                        .padding(horizontal = 8.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    when (category) {
                        null -> Category.entries.forEach { item ->
                            Row(
                                Modifier.fillMaxWidth().clickable { category = item }
                                    .heightIn(min = 60.dp).padding(vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Text(item.label, style = MaterialTheme.typography.titleMedium)
                                    Text(item.description, color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
                                }
                                Icon(NckikIcons.ChevronRight, contentDescription = null, tint = tokens.ctl)
                            }
                            HorizontalDivider()
                        }
                        Category.Appearance -> AppearanceSettings(settings, onUpdate, actions)
                Category.Account -> AccountSettings(accounts, onGatewayEnabled, onGatewayUrl, onLogin, onLogout)
                        Category.Playback -> PlaybackSettings(settings, onUpdate)
                        Category.Storage -> StorageSettings(settings.safFolderUris, scanning, actions, onOpenLanTransfer)
                        Category.Updates -> UpdateSettings(appUpdateState, appUpdateActions)
                    }
                }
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

    Choices("主题模式", settings.themeMode, listOf("dark" to "夜间", "light" to "日间", "auto" to "自动")) { mode ->
        onUpdate { it.copy(themeMode = mode) }
    }
    Choices("预设", theme.preset, listOf("default" to "默认", "oled" to "OLED 纯黑", "warm-paper" to "暖纸", "mist" to "极简灰雾")) { preset ->
        changeTheme { it.copy(preset = preset) }
    }
    Choices("主色", theme.accentMode, listOf("cover" to "封面取色", "mono" to "纯灰阶", "fixed" to "固定色")) { mode ->
        changeTheme { it.copy(accentMode = mode) }
    }
    if (theme.accentMode == "fixed") {
        AccentField(theme.accentColor) { color -> changeTheme { it.copy(accentColor = color) } }
    }
    SettingSlider("圆角", theme.radius, 6f..22f, "%.0f dp", steps = 15) { radius ->
        changeTheme { it.copy(radius = radius) }
    }
    SettingSlider("歌词模糊", theme.lyricBlur, 0f..1.5f, "%.2f×") { blur ->
        changeTheme { it.copy(lyricBlur = blur) }
    }
    SettingSlider("字号缩放", theme.fontScale, .85f..1.25f, "%.2f×") { scale ->
        changeTheme { it.copy(fontScale = scale) }
    }

    HorizontalDivider()
    Text("音乐律动", style = MaterialTheme.typography.titleMedium)
    SwitchRow("总开关", theme.rhythm.enabled) { value -> changeRhythm { it.copy(enabled = value) } }
    SwitchRow("氛围呼吸", theme.rhythm.effects.ambient) { value ->
        changeRhythm { it.copy(effects = it.effects.copy(ambient = value)) }
    }
    SwitchRow("极简频谱", theme.rhythm.effects.bars) { value ->
        changeRhythm { it.copy(effects = it.effects.copy(bars = value)) }
    }
    SwitchRow("封面微光环", theme.rhythm.effects.ring) { value ->
        changeRhythm { it.copy(effects = it.effects.copy(ring = value)) }
    }
    SettingSlider("响应强度", theme.rhythm.intensity, .2f..1.5f, "%.2f") { intensity ->
        changeRhythm { it.copy(intensity = intensity) }
    }
    SettingSlider("平滑阻尼", theme.rhythm.smoothing, 0.4f..0.92f, "%.2f") { smoothing ->
        changeRhythm { it.copy(smoothing = smoothing) }
    }
    SettingSlider("高度倍率", theme.rhythm.barScale, .5f..2f, "%.2f") { scale ->
        changeRhythm { it.copy(barScale = scale) }
    }
    SettingSlider("不透明度", theme.rhythm.barOpacity, .1f..1f, "%.2f") { opacity ->
        changeRhythm { it.copy(barOpacity = opacity) }
    }
    SwitchRow("省电低动效", settings.lowMotion) { value -> onUpdate { it.copy(lowMotion = value) } }

    HorizontalDivider()
    ActionRow("导入主题", NckikIcons.ImportDoc, actions.onImportTheme)
    ActionRow("导出主题", NckikIcons.ExportDoc, actions.onExportTheme)
}

@Composable
private fun AccentField(color: String, onApply: (String) -> Unit) {
    var input by rememberSaveable(color) { mutableStateOf(color) }
    val valid = Regex("#[0-9a-fA-F]{6}").matches(input)
    OutlinedTextField(
        value = input,
        onValueChange = { if (it.length <= 7) input = it },
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
        label = { Text("固定色值") },
        placeholder = { Text("#8ab4ff") },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { if (valid) onApply(input.lowercase()) }),
        trailingIcon = { TextButton(onClick = { onApply(input.lowercase()) }, enabled = valid && input != color) { Text("应用") } },
        shape = RoundedCornerShape(LocalNckikTheme.current.radiusDp),
    )
}

@Composable
private fun AccountSettings(
    accounts: AccountsDisplayState,
    onGatewayEnabled: (Boolean) -> Unit,
    onGatewayUrl: (String) -> Unit,
    onLogin: (MusicSourceId) -> Unit,
    onLogout: (MusicSourceId) -> Unit,
) {
    val tokens = LocalNckikTheme.current
    MusicSourceId.entries.filterNot { it == MusicSourceId.LOCAL }.forEach { source ->
        AccountStatusRow(source, accounts.profiles[source.id], onLogin = onLogin, onLogout = onLogout)
    }
    HorizontalDivider()
    var expanded by rememberSaveable { mutableStateOf(accounts.customGatewayEnabled) }
    val title = "自定义兼容上游网关（高级，默认关闭）"
    Row(
        Modifier.fillMaxWidth().clickable { expanded = !expanded }.heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
        Text(if (expanded) "收起" else "展开", color = tokens.ctl, style = MaterialTheme.typography.labelMedium)
    }
    if (expanded) {
        SwitchRow("启用自定义网关", accounts.customGatewayEnabled, onGatewayEnabled)
        var input by rememberSaveable(accounts.customGatewayUrl) { mutableStateOf(accounts.customGatewayUrl) }
        val value = input.trim()
        val valid = value.isEmpty() || isValidGatewayUrl(value)
        val canSave = valid && value != accounts.customGatewayUrl
        OutlinedTextField(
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
            trailingIcon = { TextButton(onClick = { onGatewayUrl(value) }, enabled = canSave) { Text("保存") } },
            shape = RoundedCornerShape(tokens.radiusDp),
        )
    }
}

@Composable
private fun PlaybackSettings(settings: AppSettingsState, onUpdate: ((AppSettingsState) -> AppSettingsState) -> Unit) {
    Choices("ReplayGain", settings.replayGain, listOf("off" to "关闭", "track" to "曲目", "album" to "专辑")) { gain ->
        onUpdate { it.copy(replayGain = gain) }
    }
    SettingSlider("前级增益", settings.rgPreamp, -6f..6f, "%+.1f dB") { preamp ->
        onUpdate { it.copy(rgPreamp = preamp) }
    }
    SwitchRow("无缝播放", settings.gapless) { value -> onUpdate { it.copy(gapless = value) } }
    SwitchRow("实验性低延迟输出（AAudio 优先）", settings.lowLatencyAudio) { value ->
        onUpdate { it.copy(lowLatencyAudio = value) }
    }
    Text(
        "缩短音频缓冲并请求低延迟路径；受 Android 音频混音器限制，不等同于 Windows WASAPI 真位完美独占",
        style = MaterialTheme.typography.bodySmall,
        color = LocalNckikTheme.current.ctl,
    )
    SwitchRow("Android 16+ 实时状态通知（Live Updates）", settings.liveUpdatesEnabled) { value ->
        onUpdate { it.copy(liveUpdatesEnabled = value) }
    }
    Text(
        "在 Android 16 及以上以实时进度样式显示播放状态（节流刷新，不影响标准媒体通知）",
        style = MaterialTheme.typography.bodySmall,
        color = LocalNckikTheme.current.ctl,
    )
    if (Build.VERSION.SDK_INT >= 36 && settings.liveUpdatesEnabled) {
        LiveUpdatesPermissionButton()
    }
    HorizontalDivider()
    SwitchRow("灰歌/试听自动跨源换源 (S2)", settings.autoFallback) { value ->
        onUpdate { it.copy(autoFallback = value) }
    }
    Text("关闭后保留可播放的试听音频，原音源无法播放时仍会尝试换源。",
        style = MaterialTheme.typography.bodySmall, color = LocalNckikTheme.current.ctl)
    SwitchRow("B 站自动在线配词", settings.bilAutoLyric) { value ->
        onUpdate { it.copy(bilAutoLyric = value) }
    }
    Choices("在线音质", settings.streamQuality, streamQualityOptions) { quality ->
        onUpdate { it.copy(streamQuality = quality) }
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
        TextButton(onClick = {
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
private fun StorageSettings(
    folders: List<String>,
    scanning: Boolean,
    actions: SettingsActions,
    onOpenLanTransfer: () -> Unit,
) {
    ActionRow(if (scanning) "正在扫描" else "重新扫描本机音乐", NckikIcons.Refresh, actions.onScan, enabled = !scanning)
    HorizontalDivider()
    Text("曲库目录", style = MaterialTheme.typography.titleMedium)
    val tokens = LocalNckikTheme.current
    if (folders.isEmpty()) Text("尚未添加目录", color = tokens.ctl)
    folders.forEach { rawUri ->
        val uri = remember(rawUri) { Uri.parse(rawUri) }
        val label = remember(uri) {
            if (DocumentsContract.isTreeUri(uri)) DocumentsContract.getTreeDocumentId(uri) else rawUri
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis, color = tokens.ctl)
            TextButton(onClick = { actions.onRemoveFolder(uri) }) { Text("移除") }
        }
    }
    ActionRow("添加目录", NckikIcons.Folder, actions.onAddFolder)
    HorizontalDivider()
    ActionRow("导入备份", NckikIcons.ImportDoc, actions.onImportBackup)
    ActionRow("导出备份", NckikIcons.ExportDoc, actions.onExportBackup)
    ActionRow("局域网二维码接收", NckikIcons.QrCode, onOpenLanTransfer)
}

@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun UpdateSettings(update: AppUpdateUiState, actions: AppUpdateActions) {
    val tokens = LocalNckikTheme.current
    Text("Nckik's music ${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.titleMedium)
    Text("共享核心 $CORE_ALGO_VERSION", color = tokens.ctl)
    Text(
        "7 组跨端对齐测试向量",
        Modifier.background(tokens.fg.copy(alpha = .08f), RoundedCornerShape(tokens.radiusDp)).padding(10.dp),
        style = MaterialTheme.typography.labelMedium,
    )
    HorizontalDivider()
    Text("软件更新", style = MaterialTheme.typography.titleMedium)
    val openReleases = { actions.onOpenUrl(AppUpdater.RELEASES_URL) }
    when (update) {
        AppUpdateUiState.Idle, AppUpdateUiState.UpToDate -> {
            if (update == AppUpdateUiState.UpToDate) Text("已是最新版本", color = tokens.ctl)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = actions.onCheck) { Text("检查 GitHub 更新") }
                TextButton(onClick = openReleases) { Text("打开发布页") }
            }
        }
        AppUpdateUiState.Checking -> {
            Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                Text("正在检查更新…")
            }
        }
        is AppUpdateUiState.Available -> {
            val release = update.release
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(tokens.radiusDp),
                colors = CardDefaults.cardColors(containerColor = tokens.fg.copy(alpha = .06f), contentColor = tokens.fg),
            ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val isPrerelease = release.prerelease || release.version.prerelease.isNotEmpty()
                    val label = release.version.toString() + if (isPrerelease) "（预发布）" else ""
                    Text("发现新版本 $label", style = MaterialTheme.typography.titleMedium)
                    val size = release.apk.sizeBytes.takeIf { it > 0 }?.let(::updateFileSize) ?: "未知"
                    Text("APK 大小 $size", color = tokens.ctl)
                    if (release.notes.isNotBlank()) {
                        Text(release.notes, maxLines = 6, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall)
                    }
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = actions.onDownload) { Text("下载并安装") }
                        TextButton(onClick = { actions.onOpenUrl(release.apk.url) }) { Text("浏览器下载") }
                    }
                }
            }
        }
        is AppUpdateUiState.Downloading -> {
            val downloaded = updateFileSize(update.downloadedBytes)
            if (update.totalBytes > 0) {
                val progress = (update.downloadedBytes.toFloat() / update.totalBytes).coerceIn(0f, 1f)
                LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
                val total = updateFileSize(update.totalBytes)
                val percent = (progress * 100).toInt()
                Text("已下载 $downloaded / $total（$percent%）", color = tokens.ctl)
            } else {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                Text("已下载 $downloaded，文件总大小未知", color = tokens.ctl)
            }
            TextButton(onClick = actions.onCancelDownload) { Text("取消下载") }
        }
        is AppUpdateUiState.ReadyToInstall -> {
            val verification = if (update.download.sha256Verified) "SHA-256 校验通过" else "未提供该安装包的 SHA-256 校验值"
            Text("安装包已就绪（$verification）")
            if (update.needsPermission) {
                Text("请在系统设置中允许此应用安装未知来源的应用，返回后再次点击「立即安装」。", color = tokens.ctl)
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = actions.onInstall) { Text("立即安装") }
                TextButton(onClick = actions.onCheck) { Text("重新检查") }
            }
        }
        is AppUpdateUiState.Error -> {
            Text(update.message, color = MaterialTheme.colorScheme.error)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = actions.onRetry) { Text("重试") }
                TextButton(onClick = openReleases) { Text("前往 GitHub Releases") }
            }
        }
    }
    HorizontalDivider()
    Text("开源组件", style = MaterialTheme.typography.titleMedium)
    Text("界面与音频播放使用 Jetpack Compose、Material 3 和 AndroidX Media3，数据处理使用 Kotlin 协程与序列化库。这些组件采用 Apache 2.0 许可证。", color = tokens.ctl)
}

private fun updateFileSize(bytes: Long): String = when {
    bytes >= 1024L * 1024 -> String.format(Locale.getDefault(), "%.1f MiB", bytes / (1024.0 * 1024))
    bytes >= 1024 -> String.format(Locale.getDefault(), "%.1f KiB", bytes / 1024.0)
    else -> "$bytes B"
}

@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun Choices(title: String, current: String, options: List<Pair<String, String>>, onSelect: (String) -> Unit) {
    Column {
        Text(title, style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            options.forEach { (value, label) ->
                FilterChip(selected = current == value, onClick = { onSelect(value) }, label = { Text(label) })
            }
        }
    }
}

@Composable
private fun SettingSlider(
    label: String,
    value: Double,
    range: ClosedFloatingPointRange<Float>,
    format: String,
    steps: Int = 0,
    onChange: (Double) -> Unit,
) {
    var position by remember(value) { mutableFloatStateOf(value.toFloat().coerceIn(range)) }
    Column {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(label, style = MaterialTheme.typography.titleSmall)
            Text(String.format(Locale.ROOT, format, position), color = LocalNckikTheme.current.ctl)
        }
        Slider(
            value = position,
            onValueChange = { position = it },
            onValueChangeFinished = { onChange(position.toDouble()) },
            valueRange = range,
            steps = steps,
            modifier = Modifier.semantics { contentDescription = label },
        )
    }
}

@Composable
private fun SwitchRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, modifier = Modifier.weight(1f))
        Switch(checked, onChange, modifier = Modifier.semantics { contentDescription = label })
    }
}

@Composable
private fun ActionRow(label: String, icon: ImageVector, onClick: () -> Unit, enabled: Boolean = true) {
    TextButton(onClick = onClick, enabled = enabled, shape = RoundedCornerShape(LocalNckikTheme.current.radiusDp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = null)
            Text(label)
        }
    }
}
