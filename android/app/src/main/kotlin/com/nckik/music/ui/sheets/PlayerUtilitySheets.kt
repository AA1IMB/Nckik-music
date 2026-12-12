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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.content.ContextCompat
import com.nckik.music.audio.AudioOutputDevice
import com.nckik.music.audio.AudioOutputHelper
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.AccountsDisplayState
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.SleepTimerState
import com.nckik.music.ui.librarySources
import com.nckik.music.ui.streamQualityOptions
import com.nckik.music.ui.components.AccountAvatar
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons
import java.util.Locale
import kotlin.math.roundToInt

@Composable
internal fun OutputDeviceSheet(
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
        MediaVolumeControls(context)
        HorizontalDivider()
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically) {
            Text("在线音质", style = MaterialTheme.typography.titleSmall)
            val qualityLabel = when {
                isOnline == false -> "本地原文件"
                isOnline == true && activeQualityLabel.isNotBlank() -> "当前 $activeQualityLabel"
                else -> ""
            }
            if (qualityLabel.isNotEmpty()) {
                Text(qualityLabel, color = tokens.ctl, style = MaterialTheme.typography.labelMedium)
            }
        }
        Row(Modifier.fillMaxWidth().selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            streamQualityOptions.forEach { (quality, label) ->
                val selected = quality == streamQuality
                Box(
                    Modifier.weight(1f).heightIn(min = 44.dp).clip(CircleShape)
                        .background(if (selected) tokens.ac.copy(alpha = .16f) else tokens.fg.copy(alpha = .06f))
                        .selectable(selected, role = Role.RadioButton, onClick = { onQualityChange(quality) }),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(label, color = if (selected) tokens.acInk else tokens.fg, maxLines = 1,
                        style = MaterialTheme.typography.labelLarge)
                }
            }
        }
        HorizontalDivider()
        Text("输出设备", style = MaterialTheme.typography.titleSmall)
        if (devices.isEmpty()) Text("未检测到音频输出设备", color = tokens.ctl)
        devices.forEach { device ->
            Row(
                Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(NckikIcons.OutputDevice, null, tint = if (device.active) tokens.ac else tokens.ctl)
                Text(device.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                if (device.active) {
                    Text("当前输出", color = tokens.ac, style = MaterialTheme.typography.labelMedium)
                }
            }
        }
        Button(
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
        val action = "android.media.VOLUME_CHANGED_ACTION"
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action == action) refreshVolume()
            }
        }
        ContextCompat.registerReceiver(context, receiver, IntentFilter(action), ContextCompat.RECEIVER_EXPORTED)
        val previousStream = window?.volumeControlStream
        window?.volumeControlStream = AudioManager.STREAM_MUSIC
        refreshVolume()
        onDispose {
            context.unregisterReceiver(receiver)
            if (previousStream != null) window.volumeControlStream = previousStream
        }
    }
    val enabled = volume.max > volume.min
    val muted = volume.current <= volume.min
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically) {
        Text("媒体音量", style = MaterialTheme.typography.titleSmall)
        Text("${volume.percent}%", style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"))
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        TextButton(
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
        Slider(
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
        Column(Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val active = accounts.selectedSource()
            MusicSourceId.entries.forEach { source ->
                val selected = source == active
                val tokens = LocalNckikTheme.current
                AccountStatusRow(
                    source = source,
                    profile = accounts.profiles[source.id],
                    modifier = Modifier.clip(RoundedCornerShape(tokens.radiusDp))
                        .selectable(selected, enabled = source in librarySources,
                            role = Role.RadioButton, onClick = { onSelect(source) }),
                    selected = selected,
                    onLogin = onLogin,
                    onLogout = onLogout,
                )
            }
        }
        Button(onClick = onOpenAccountSettings, modifier = Modifier.fillMaxWidth()) { Text("前往设置 → 账号") }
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
        source == MusicSourceId.KUGOU -> "敬请期待"
        account?.loggedIn == true -> "已登录"
        else -> "未登录"
    }
    val details = if (account?.loggedIn == true) {
        listOf(status, account.nickname, account.vipLabel).filter { it.isNotBlank() }.joinToString(" · ")
    } else status
    Row(
        modifier.fillMaxWidth().background(
            if (selected) tokens.ac.copy(alpha = .10f) else tokens.fg.copy(alpha = .05f),
            RoundedCornerShape(tokens.radiusDp),
        ).heightIn(min = 56.dp).padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AccountAvatar(source, account, tokens.fg)
        Column(Modifier.weight(1f)) {
            Text(source.label, style = MaterialTheme.typography.titleSmall)
            Text(details, style = MaterialTheme.typography.bodySmall, color = tokens.ctl, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (selected) Icon(NckikIcons.Check, contentDescription = "当前音源", tint = tokens.ac)
        if (source != MusicSourceId.LOCAL && account?.loggedIn == true) {
            TextButton(onClick = { onLogout(source) }) { Text("退出登录") }
        } else if (source in setOf(MusicSourceId.NETEASE, MusicSourceId.QQ, MusicSourceId.BILIBILI)) {
            TextButton(onClick = { onLogin(source) }) { Text("扫码登录") }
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
    onStopAfterTrack: () -> Unit,
    onDismiss: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    UtilitySheet("睡眠定时", onDismiss) {
        if (timer.active && !timer.stopAfterCurrentTrack) {
            Text(
                "剩余 ${timer.countdownLabel()}",
                color = tokens.ac,
                style = MaterialTheme.typography.titleSmall.copy(fontFeatureSettings = "tnum"),
            )
        }
        Column(Modifier.selectableGroup()) {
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

@Composable
private fun TimerOption(label: String, selected: Boolean, onClick: () -> Unit, enabled: Boolean = true) {
    val tokens = LocalNckikTheme.current
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(tokens.radiusDp))
            .background(if (selected) tokens.ac.copy(alpha = .10f) else Color.Transparent)
            .selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .heightIn(min = 48.dp).padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = if (enabled) tokens.fg else tokens.ctl)
        if (selected) {
            Box(Modifier.size(24.dp).background(tokens.ac.copy(alpha = .16f), CircleShape), contentAlignment = Alignment.Center) {
                Icon(NckikIcons.Check, null, Modifier.size(16.dp), tint = tokens.ac)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun UtilitySheet(title: String, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val tokens = LocalNckikTheme.current
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        shape = RoundedCornerShape(topStart = tokens.radiusDp, topEnd = tokens.radiusDp),
        containerColor = tokens.panel,
        contentColor = tokens.fg,
    ) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(title, style = MaterialTheme.typography.titleLarge)
            content()
        }
    }
}
