package com.nckik.music.ui.sheets

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.content.ContextCompat
import com.nckik.music.audio.AudioPathSnapshot
import com.nckik.music.ui.components.GlassBadge
import com.nckik.music.audio.AudioOutputDevice
import com.nckik.music.audio.AudioOutputHelper
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.AccountsDisplayState
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.SleepTimerState
import com.nckik.music.ui.components.AccountAvatar
import com.nckik.music.ui.components.GlassButton
import com.nckik.music.ui.components.GlassCard
import com.nckik.music.ui.components.GlassChoiceRow
import com.nckik.music.ui.components.GlassDivider
import com.nckik.music.ui.components.GlassModalSheet
import com.nckik.music.ui.components.GlassSection
import com.nckik.music.ui.components.GlassSheetHeader
import com.nckik.music.ui.components.GlassSlider
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.librarySources
import com.nckik.music.ui.streamQualityOptions
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons
import com.nckik.music.ui.theme.NckikSpacing
import java.util.Locale
import kotlin.math.roundToInt

@Composable
private fun PathStage(title: String, summary: String, badge: String? = null) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(NckikSpacing.sm)) {
        Text(title, style = MaterialTheme.typography.titleSmall)
        Text(summary, Modifier.weight(1f), color = LocalNckikTheme.current.ctl, style = MaterialTheme.typography.bodyMedium)
        if (badge != null) GlassBadge(badge, tinted = true)
    }
}

@Composable
internal fun OutputDeviceSheet(
    settings: com.nckik.music.data.AppSettingsState,
    onUpdate: ((com.nckik.music.data.AppSettingsState) -> com.nckik.music.data.AppSettingsState) -> Unit,
    onOpenPeq: () -> Unit,
    audioPath: AudioPathSnapshot,
    onDacHardwareVolumeChange: (Int) -> Unit,
    devices: List<AudioOutputDevice>,
    streamQuality: String,
    isOnline: Boolean?,
    activeQualityLabel: String,
    onQualityChange: (String) -> Unit,
    onOpenFailed: () -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val tokens = LocalNckikTheme.current
    UtilitySheet("音频输出", onDismiss) {
        GlassCard {
            Column(Modifier.padding(NckikSpacing.md), verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
                MediaVolumeControls(context)
                GlassDivider()
                GlassChoiceRow("在线音质", streamQuality, streamQualityOptions, onSelect = onQualityChange)
                val qualityLabel = when {
                    isOnline == false -> "本地原文件"
                    isOnline == true && activeQualityLabel.isNotBlank() -> "当前 $activeQualityLabel"
                    else -> ""
                }
                if (qualityLabel.isNotEmpty()) {
                    Text(qualityLabel, color = tokens.ctl, style = MaterialTheme.typography.labelMedium)
                }
            }
        }
        DeviceProfileSettings(settings, onUpdate)
        GlassSection("音频信号链路（Audio Path）") {
            PathStage("音频源", audioPath.sourceSummary().ifBlank { "未在播放" },
                if (audioPath.isHiRes()) "Hi-Res" else null)
            GlassDivider()
            PathStage("处理", audioPath.dspLabel)
            GlassDivider()
            PathStage("输出", audioPath.outputSummary(), when {
                audioPath.bitPerfect -> "位完美"
                audioPath.exclusiveActive -> "USB 独占"
                else -> null
            })
            GlassButton(onClick = onOpenPeq) { Text("PEQ 调音") }
            if (audioPath.statusNote.isNotBlank()) {
                Text(audioPath.statusNote, color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
            }
            audioPath.dacHardwareVolumePercent?.let { percent ->
                var value by remember(percent) { mutableFloatStateOf(percent.toFloat()) }
                val shown = value.roundToInt()
                Text("DAC 硬件音量  ${if (shown <= 0) "静音" else "$shown%"}", style = MaterialTheme.typography.titleSmall)
                GlassSlider(value, { value = it }, { onDacHardwareVolumeChange(value.roundToInt()) },
                    0f..100f, steps = 99)
                Text("0% 彻底静音 · 支持手机音量键同步调节", color = tokens.ctl, style = MaterialTheme.typography.labelSmall)
            }
        }
        GlassSection("输出设备") {
            if (devices.isEmpty()) Text("未检测到音频输出设备", color = tokens.ctl)
            devices.forEach { device ->
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = NckikSpacing.xxs),
                    horizontalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(NckikIcons.OutputDevice, null, tint = if (device.active) tokens.acInk else tokens.ctl)
                    Text(device.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                    if (device.active) {
                        Text("当前输出", color = tokens.acInk, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
        }
        GlassButton(
            onClick = { if (!AudioOutputHelper.openSystemMediaOutputSwitcher(context)) onOpenFailed() },
            modifier = Modifier.fillMaxWidth(),
        ) { Text("打开系统媒体输出切换") }
    }
}

@Composable
private fun MediaVolumeControls(context: Context) {
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window
    var volume by remember(context) { mutableStateOf(AudioOutputHelper.mediaVolumeState(context)) }
    var sliderVolume by remember(context) { mutableFloatStateOf(volume.current.toFloat()) }
    var lastAudibleVolume by rememberSaveable { mutableIntStateOf(volume.current) }
    fun refreshVolume() {
        volume = AudioOutputHelper.mediaVolumeState(context)
        if (sliderVolume.roundToInt() != volume.current) sliderVolume = volume.current.toFloat()
        if (volume.current > volume.min) lastAudibleVolume = volume.current
    }
    DisposableEffect(context, window) {
        val volAction = "android.media.VOLUME_CHANGED_ACTION"
        val muteAction = "android.media.STREAM_MUTE_CHANGED_ACTION"
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action == volAction || intent.action == muteAction) refreshVolume()
            }
        }
        val filter = IntentFilter().apply {
            addAction(volAction)
            addAction(muteAction)
        }
        ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_EXPORTED)
        val previousStream = window?.volumeControlStream
        window?.volumeControlStream = AudioManager.STREAM_MUSIC
        refreshVolume()
        onDispose {
            context.unregisterReceiver(receiver)
            if (previousStream != null) window.volumeControlStream = previousStream
        }
    }
    val enabled = volume.max > volume.min
    val muted = volume.effectivelyMuted
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically) {
        Text("媒体音量", style = MaterialTheme.typography.titleSmall)
        Text(if (muted) "已静音" else "${volume.percent}%", style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"))
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        GlassTextButton(
            enabled = enabled,
            onClick = {
                val target = if (muted) {
                    if (lastAudibleVolume > volume.min) lastAudibleVolume else volume.min + (volume.max - volume.min + 1) / 2
                } else {
                    lastAudibleVolume = volume.current
                    volume.min
                }
                AudioOutputHelper.setMediaVolume(context, target)
                refreshVolume()
            },
        ) { Text(if (muted) "恢复音量" else "静音") }
        GlassSlider(
            value = if (enabled) sliderVolume else 0f,
            onValueChange = { value ->
                sliderVolume = value
                val step = value.roundToInt()
                if (step != volume.current) {
                    AudioOutputHelper.setMediaVolume(context, step)
                    refreshVolume()
                }
            },
            onValueChangeFinished = { sliderVolume = volume.current.toFloat() },
            valueRange = if (enabled) volume.min.toFloat()..volume.max.toFloat() else 0f..1f,
            enabled = enabled,
            modifier = Modifier.weight(1f).semantics { contentDescription = "媒体音量" },
        )
    }
}

@Composable
internal fun SourceAccountSheet(
    accounts: AccountsDisplayState,
    onSelect: (MusicSourceId) -> Unit,
    onLogin: (MusicSourceId) -> Unit,
    onLogout: (MusicSourceId) -> Unit,
    onOpenAccountSettings: () -> Unit,
    onDismiss: () -> Unit,
) {
    UtilitySheet("音源与账号", onDismiss) {
        Column(Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
            val active = accounts.selectedSource()
            MusicSourceId.entries.forEach { source ->
                val selected = source == active
                val tokens = LocalNckikTheme.current
                AccountStatusRow(
                    source = source,
                    profile = accounts.profiles[source.id],
                    modifier = Modifier.clip(tokens.cardShape)
                        .selectable(selected, enabled = source in librarySources,
                            role = Role.RadioButton, onClick = { onSelect(source) }),
                    selected = selected,
                    onLogin = onLogin,
                    onLogout = onLogout,
                )
            }
        }
        GlassButton(onClick = onOpenAccountSettings, modifier = Modifier.fillMaxWidth()) { Text("前往设置 → 账号") }
    }
}

@Composable
internal fun AccountStatusRow(
    source: MusicSourceId,
    profile: AccountProfile?,
    modifier: Modifier = Modifier,
    selected: Boolean = false,
    onLogin: (MusicSourceId) -> Unit,
    onLogout: (MusicSourceId) -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val account = profile.takeUnless { source == MusicSourceId.KUGOU }
    val status = when {
        source == MusicSourceId.LOCAL -> "无需登录"
        source == MusicSourceId.KUGOU -> "暂不支持登录"
        account?.loggedIn == true -> "已登录"
        else -> "未登录"
    }
    val details = if (account?.loggedIn == true) {
        listOf(status, account.nickname, account.vipLabel).filter { it.isNotBlank() }.joinToString(" · ")
    } else status
    Column(modifier.clip(tokens.controlShape)
        .background(if (selected) tokens.acInk.copy(alpha = .12f) else tokens.badgeFill)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = NckikSpacing.sm, vertical = NckikSpacing.xs),
            horizontalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AccountAvatar(source, account, tokens.fg)
            Column(Modifier.weight(1f)) {
                Text(source.label, style = MaterialTheme.typography.titleSmall)
                Text(details, style = MaterialTheme.typography.bodySmall, color = tokens.ctl, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (selected) Icon(NckikIcons.Check, contentDescription = "当前音源", tint = tokens.acInk)
            if (source != MusicSourceId.LOCAL && account?.loggedIn == true) {
                GlassTextButton(onClick = { onLogout(source) }) { Text("退出登录") }
            } else if (source in setOf(MusicSourceId.NETEASE, MusicSourceId.QQ, MusicSourceId.BILIBILI)) {
                GlassTextButton(onClick = { onLogin(source) }) { Text("扫码登录") }
            }
        }
    }
}

internal fun SleepTimerState.countdownLabel(): String =
    if (stopAfterCurrentTrack) "本曲" else String.format(Locale.ROOT, "%d:%02d", remainingSec / 60, remainingSec % 60)

@Composable
internal fun SleepTimerSheet(
    timer: SleepTimerState,
    canStopAfterTrack: Boolean,
    onPreset: (Int) -> Unit,
    onExtend: () -> Unit,
    onStopAfterTrack: () -> Unit,
    onDismiss: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    UtilitySheet("睡眠定时", onDismiss) {
        if (timer.active && !timer.stopAfterCurrentTrack) {
            Text(
                "剩余 ${timer.countdownLabel()}",
                color = tokens.acInk,
                style = MaterialTheme.typography.titleSmall.copy(fontFeatureSettings = "tnum"),
            )
            GlassButton(onClick = onExtend) { Text("+10 分钟") }
        }
        var minutes by remember { mutableStateOf("30") }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            androidx.compose.material3.OutlinedTextField(
                value = minutes, onValueChange = { if (it.length <= 3 && it.all(Char::isDigit)) minutes = it },
                singleLine = true, label = { Text("自定义 1–240 分钟") }, modifier = Modifier.weight(1f),
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                    keyboardType = androidx.compose.ui.text.input.KeyboardType.Number),
            )
            GlassButton(onClick = { onPreset(minutes.toInt()) }, enabled = minutes.toIntOrNull() in 1..240) { Text("开始") }
        }
        GlassCard {
            Column(Modifier.padding(NckikSpacing.xs).selectableGroup()) {
                listOf(0, 15, 30, 45, 60).forEach { minutes ->
                    TimerOption(
                        label = if (minutes == 0) "关闭" else "$minutes 分钟",
                        selected = if (minutes == 0) !timer.active else timer.active && timer.totalMinutes == minutes,
                        onClick = { onPreset(minutes) },
                    )
                }
                TimerOption("播完当前曲目后停止", timer.stopAfterCurrentTrack, onStopAfterTrack, canStopAfterTrack)
            }
        }
    }
}

@Composable
private fun TimerOption(label: String, selected: Boolean, onClick: () -> Unit, enabled: Boolean = true) {
    val tokens = LocalNckikTheme.current
    Row(
        Modifier.fillMaxWidth().trackHighlight(selected)
            .selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .heightIn(min = 48.dp).padding(horizontal = NckikSpacing.sm),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = if (enabled) tokens.fg else tokens.ctl)
        if (selected) {
            Box(Modifier.size(24.dp).background(tokens.ac.copy(alpha = .16f), CircleShape), contentAlignment = Alignment.Center) {
                Icon(NckikIcons.Check, null, Modifier.size(16.dp), tint = tokens.acInk)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun UtilitySheet(title: String, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    GlassModalSheet(
        tabletWidth = 540.dp,
        handleDragOnly = true,
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        GlassSheetHeader(title, onDismiss = onDismiss)
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(horizontal = NckikSpacing.page).padding(bottom = NckikSpacing.page),
            verticalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
        ) {
            content()
        }
    }
}
