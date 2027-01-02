package com.nckik.music.audio

import android.app.Notification
import android.os.Bundle
import androidx.media3.common.Player
import androidx.media3.session.SessionCommand
import com.nckik.music.R
import org.junit.Assert.*
import org.junit.Test

class PlaybackNotificationTest {
    @Test fun activePlaybackAndGapSurviveDismissalAndTaskRemoval() {
        for (state in listOf(Player.STATE_READY, Player.STATE_BUFFERING)) {
            assertTrue(keepPlayback(true, state, false))
            assertTrue(keepPlayback(false, state, true))
            assertFalse(keepPlayback(false, state, false))
        }
        assertEquals(Dismissal.Refresh, dismissal(NOTIFICATION_DISMISSED, true, false))
        assertEquals(Dismissal.Ignore, dismissal(NOTIFICATION_DISMISSED, true, true))
    }

    @Test fun failureOverridesStalePlayIntent() {
        assertFalse(notificationActive(false, true, Player.STATE_IDLE, true, true))
        assertTrue(notificationActive(true, false, Player.STATE_READY, false, false))
        assertFalse(notificationActive(false, false, Player.STATE_READY, false, false))
    }

    @Test fun pausedEndedAndStoppedNotificationsAreRemovable() {
        assertFalse(keepPlayback(true, Player.STATE_IDLE, false))
        assertFalse(keepPlayback(true, Player.STATE_ENDED, false))
        assertEquals(Dismissal.Stop, dismissal(NOTIFICATION_DISMISSED, false, true))
        val base = Notification.FLAG_ONLY_ALERT_ONCE
        val active = notificationFlags(base, true)
        assertEquals(base or Notification.FLAG_NO_CLEAR or Notification.FLAG_ONGOING_EVENT, active)
        assertEquals(base, notificationFlags(active, false))
    }

    @Test fun mediaButtonsAndControllerCommandsPassThrough() {
        assertTrue(cancelsPlaybackGap(Player.COMMAND_STOP))
        assertTrue(cancelsPlaybackGap(Player.COMMAND_PLAY_PAUSE))
        assertFalse(cancelsPlaybackGap(Player.COMMAND_SEEK_FORWARD))
        for (action in listOf(null, "android.intent.action.MEDIA_BUTTON", "android.media.session.action.STOP")) {
            assertEquals(Dismissal.PassThrough, dismissal(action, true, false))
            assertEquals(Dismissal.PassThrough, dismissal(action, false, false))
        }
    }

    @Test fun buttonBindings() {
        val heart = SessionCommand("com.nckik.music.HEART", Bundle())
        val overlay = SessionCommand("com.nckik.music.OVERLAY", Bundle())
        for (liked in listOf(false, true)) for (enabled in listOf(false, true)) {
            val (like, lyrics) = notificationButtons(liked, enabled, heart, overlay)
            assertSame(heart, like.sessionCommand)
            assertSame(overlay, lyrics.sessionCommand)
            assertEquals(if (liked) "取消喜欢" else "喜欢", like.displayName)
            assertEquals(if (enabled) "关闭桌面歌词" else "开启桌面歌词", lyrics.displayName)
            assertEquals(if (liked) R.drawable.ic_notify_liked else R.drawable.ic_notify_like, like.iconResId)
            assertEquals(if (enabled) R.drawable.ic_notify_lyrics_off else R.drawable.ic_notify_lyrics, lyrics.iconResId)
        }
    }
}
