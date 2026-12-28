package com.nckik.music.audio

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import com.nckik.music.R
import com.nckik.music.data.LocalTrack
import kotlin.math.abs

internal class IslandPresenter(
    private val context: Context,
    private val player: Player,
    private val openActivity: PendingIntent,
    private var enabled: Boolean,
) {
    private val notifications = context.getSystemService(NotificationManager::class.java)
    private val handler = Handler(Looper.getMainLooper())
    private val tick = Runnable { refresh() }
    private val api by lazy { runCatching { LiveUpdateApi() }.getOrNull() }
    private var channelCreated = false
    private var lastUpdate: Update? = null
    private var pausedAt: Long? = null
    private var artworkUri: Uri? = null
    private var artwork: Bitmap? = null

    fun updateArtwork(uri: Uri?, bitmap: Bitmap?) {
        artworkUri = uri
        artwork = bitmap
        refresh()
    }

    fun updateEnabled(enabled: Boolean) {
        this.enabled = enabled
        refresh()
    }

    @SuppressLint("MissingPermission")
    fun refresh() {
        handler.removeCallbacks(tick)
        val item = player.currentMediaItem
        if (!enabled || Build.VERSION.SDK_INT < 36 || item == null ||
            player.playbackState == Player.STATE_IDLE || player.playbackState == Player.STATE_ENDED ||
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            cancel()
            return
        }

        val now = SystemClock.elapsedRealtime()
        val playing = player.isPlaying
        val previous = lastUpdate
        if (playing) pausedAt = null
        else if (previous == null) return
        else if (pausedAt == null) pausedAt = now

        val pauseTimeLeft = pausedAt?.let { PAUSE_TIMEOUT_MS - (now - it) + 1 }
        if (pauseTimeLeft != null && pauseTimeLeft <= 0) {
            cancel()
            return
        }

        val platform = api ?: return
        if (!runCatching { platform.canPromote(notifications) }.getOrDefault(false)) {
            cancel()
            return
        }

        val track = item.localConfiguration?.tag as? LocalTrack
        val position = player.currentPosition.coerceAtLeast(0L)
        val duration = player.duration.takeIf { it > 0L }?.toDouble()
            ?: track?.durationSec?.times(1000)?.takeIf { it.isFinite() && it > 0.0 }
        val percent = if (duration == null) 0 else ((position / duration) * 100).coerceIn(0.0, 100.0).toInt()
        val index = player.currentMediaItemIndex
        val cover = artwork.takeIf { item.mediaMetadata.artworkUri == artworkUri }
        val metadata = player.mediaMetadata
        val title = metadata.title?.takeIf { it.isNotBlank() }?.toString() ?: "未知曲目"
        val detail = metadata.artist?.toString()
        if (previous == null || title != previous.title || detail != previous.detail || cover !== previous.artwork || item != previous.item || index != previous.index || playing != previous.playing ||
            (now - previous.timeMs >= UPDATE_INTERVAL_MS && abs(percent - previous.percent) >= 1)
        ) {
            val posted = runCatching {
                if (!channelCreated) {
                    notifications.createNotificationChannel(
                        NotificationChannel(CHANNEL_ID, "实时播放状态", NotificationManager.IMPORTANCE_LOW).apply {
                            setSound(null, null)
                            enableVibration(false)
                        },
                    )
                    channelCreated = true
                }
                val builder = Notification.Builder(context, CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_stat_music)
                    .setContentTitle(title)
                    .setContentText(detail)
                    .setOnlyAlertOnce(true)
                    .setShowWhen(false)
                    .setOngoing(playing)
                    .setContentIntent(openActivity)
                if (cover != null) builder.setLargeIcon(cover)
                if (pauseTimeLeft != null) builder.setTimeoutAfter(pauseTimeLeft)
                platform.applyStyle(builder, percent, formatTime(position))
                notifications.notify(NOTIFICATION_TAG, NOTIFICATION_ID, builder.build())
            }.isSuccess
            if (!posted) {
                cancel()
                return
            }
            lastUpdate = Update(item, index, playing, percent, now, cover, title, detail)
        }
        handler.postDelayed(tick, minOf(UPDATE_INTERVAL_MS, pauseTimeLeft ?: UPDATE_INTERVAL_MS))
    }

    private fun cancel() {
        handler.removeCallbacks(tick)
        if (lastUpdate != null) runCatching { notifications.cancel(NOTIFICATION_TAG, NOTIFICATION_ID) }
        lastUpdate = null
        pausedAt = null
    }

    private data class Update(
        val item: MediaItem,
        val index: Int,
        val playing: Boolean,
        val percent: Int,
        val timeMs: Long,
        val artwork: Bitmap?,
        val title: String,
        val detail: String?,
    )

    private class LiveUpdateApi {
        private val style = Class.forName("android.app.Notification\$ProgressStyle")
        private val constructor = style.getConstructor()
        private val setProgress = style.getMethod("setProgress", Int::class.javaPrimitiveType)
        private val setStyled = style.getMethod("setStyledByProgress", Boolean::class.javaPrimitiveType)
        private val setShortText = Notification.Builder::class.java.getMethod("setShortCriticalText", String::class.java)
        private val requestPromotion = try {
            Notification.Builder::class.java.getMethod("setRequestPromotedOngoing", Boolean::class.javaPrimitiveType)
        } catch (_: NoSuchMethodException) {
            null
        }
        private val canPostPromoted = NotificationManager::class.java.getMethod("canPostPromotedNotifications")

        fun canPromote(manager: NotificationManager): Boolean = canPostPromoted.invoke(manager) == true

        fun applyStyle(builder: Notification.Builder, percent: Int, time: String) {
            val progress = constructor.newInstance() as Notification.Style
            setProgress.invoke(progress, percent)
            setStyled.invoke(progress, true)
            builder.setStyle(progress)
            setShortText.invoke(builder, time)
            if (requestPromotion != null) {
                requestPromotion.invoke(builder, true)
            } else {
                // 初版 Android 16 可通过公开的通知扩展字段请求提升。
                builder.addExtras(Bundle().apply { putBoolean("android.requestPromotedOngoing", true) })
            }
        }
    }

    private companion object {
        const val CHANNEL_ID = "nckik_live_playback"
        const val NOTIFICATION_TAG = CHANNEL_ID
        const val NOTIFICATION_ID = 19004
        const val UPDATE_INTERVAL_MS = 1000L
        const val PAUSE_TIMEOUT_MS = 15_000L

        fun formatTime(positionMs: Long): String {
            val seconds = positionMs / 1000
            return "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
        }
    }
}
