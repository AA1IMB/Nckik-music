package com.nckik.music.audio

import android.app.Notification
import android.app.PendingIntent
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaNotification
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import com.google.common.collect.ImmutableList
import com.nckik.music.R

internal const val NOTIFICATION_DISMISSED = "com.nckik.music.action.NOTIFICATION_DISMISSED"

internal fun keepPlayback(ready: Boolean, state: Int, gap: Boolean): Boolean =
    gap || (ready && (state == Player.STATE_READY || state == Player.STATE_BUFFERING))

internal fun notificationActive(playing: Boolean, ready: Boolean, state: Int, gap: Boolean, error: Boolean) =
    !error && (playing || keepPlayback(ready, state, gap))

internal fun cancelsPlaybackGap(command: Int) =
    command == Player.COMMAND_PLAY_PAUSE || command == Player.COMMAND_STOP ||
        command == Player.COMMAND_CHANGE_MEDIA_ITEMS || command == Player.COMMAND_SET_MEDIA_ITEM

internal enum class Dismissal { PassThrough, Refresh, Ignore, Stop }

internal fun dismissal(action: String?, active: Boolean, recentlyRefreshed: Boolean): Dismissal = when {
    action != NOTIFICATION_DISMISSED -> Dismissal.PassThrough
    !active -> Dismissal.Stop
    recentlyRefreshed -> Dismissal.Ignore
    else -> Dismissal.Refresh
}

internal fun notificationFlags(flags: Int, active: Boolean): Int {
    val retained = Notification.FLAG_ONGOING_EVENT or Notification.FLAG_NO_CLEAR
    return if (active) flags or retained else flags and retained.inv()
}

@androidx.annotation.OptIn(UnstableApi::class)
internal class PlaybackNotificationProvider(
    private val delegate: MediaNotification.Provider,
    private val dismissed: PendingIntent,
    private val active: () -> Boolean,
) : MediaNotification.Provider by delegate {
    override fun createNotification(
        mediaSession: MediaSession,
        mediaButtonPreferences: ImmutableList<CommandButton>,
        actionFactory: MediaNotification.ActionFactory,
        onNotificationChangedCallback: MediaNotification.Provider.Callback,
    ): MediaNotification {
        // 默认实现异步补图时会重新构建通知，两条路径都必须替换删除指令。
        return decorate(delegate.createNotification(mediaSession, mediaButtonPreferences, actionFactory) {
            onNotificationChangedCallback.onNotificationChanged(decorate(it))
        })
    }

    private fun decorate(media: MediaNotification): MediaNotification {
        media.notification.apply {
            deleteIntent = dismissed
            flags = notificationFlags(flags, active())
        }
        return media
    }
}

@androidx.annotation.OptIn(UnstableApi::class)
internal fun notificationButtons(liked: Boolean, enabled: Boolean, heart: SessionCommand, overlay: SessionCommand) =
    listOf(
        CommandButton.Builder(if (liked) CommandButton.ICON_HEART_FILLED else CommandButton.ICON_HEART_UNFILLED)
            .setCustomIconResId(if (liked) R.drawable.ic_notify_liked else R.drawable.ic_notify_like)
            .setDisplayName(if (liked) "取消喜欢" else "喜欢").setSessionCommand(heart).build(),
        CommandButton.Builder(if (enabled) CommandButton.ICON_SUBTITLES_OFF else CommandButton.ICON_SUBTITLES)
            .setCustomIconResId(if (enabled) R.drawable.ic_notify_lyrics_off else R.drawable.ic_notify_lyrics)
            .setDisplayName(if (enabled) "关闭桌面歌词" else "开启桌面歌词").setSessionCommand(overlay).build(),
    )
