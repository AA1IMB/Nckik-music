package com.nckik.music.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import com.nckik.music.MainActivity
import com.nckik.music.R
import com.nckik.music.audio.PlaybackService

class PlaybackWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        renderWidgets(context, appWidgetManager, appWidgetIds, latestSnapshot)
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        appWidgetManager.updateAppWidget(appWidgetId, buildRemoteViews(context, latestSnapshot, newOptions))
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val command = parseWidgetCommand(intent.action) ?: return
        val serviceIntent = Intent(context, PlaybackService::class.java).setAction(command.action)
        runCatching { context.startService(serviceIntent) }.onFailure { error ->
            if (error is IllegalStateException) {
                runCatching { context.startActivity(openPlayerIntent(context)) }
            }
        }
    }

    companion object {
        private const val PENDING_FLAGS = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        private const val MAX_COVER_SIZE = 192

        @Volatile private var latestSnapshot = PlaybackWidgetSnapshot()

        fun updateAll(context: Context, snapshot: PlaybackWidgetSnapshot) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, PlaybackWidgetProvider::class.java))
            if (ids.isEmpty()) {
                // 保留首次添加时需要的文字和播放状态，避免处理或持有原始封面。
                latestSnapshot = snapshot.copy(cover = null)
                return
            }

            val cover = if (snapshot.hasTrack) snapshot.cover?.let(::roundedCover) else null
            val current = snapshot.copy(cover = cover)
            latestSnapshot = current
            renderWidgets(context, manager, ids, current)
        }

        private fun renderWidgets(
            context: Context,
            manager: AppWidgetManager,
            ids: IntArray,
            snapshot: PlaybackWidgetSnapshot,
        ) {
            for (id in ids) {
                val options = manager.getAppWidgetOptions(id)
                manager.updateAppWidget(id, buildRemoteViews(context, snapshot, options))
            }
        }

        private fun buildRemoteViews(
            context: Context,
            snapshot: PlaybackWidgetSnapshot,
            options: Bundle,
        ): RemoteViews {
            val openPlayer = PendingIntent.getActivity(context, 100, openPlayerIntent(context), PENDING_FLAGS)
            val previous = commandIntent(context, 101, WidgetCommand.Previous)
            val toggle = commandIntent(context, 102, WidgetCommand.TogglePlayPause)
            val next = commandIntent(context, 103, WidgetCommand.Next)

            fun layout(expanded: Boolean): RemoteViews {
                val layoutId = if (expanded) R.layout.widget_player_expanded else R.layout.widget_player_compact
                return RemoteViews(context.packageName, layoutId).apply {
                    setTextViewText(R.id.widget_title, snapshot.displayTitle())
                    setTextViewText(R.id.widget_subtitle, snapshot.displaySubtitle())
                    if (expanded) {
                        setTextViewText(R.id.widget_badge, snapshot.displayBadge())
                    } else {
                        // 缩至最窄时优先保证三个控制键都能完整显示。
                        val width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
                        setViewVisibility(R.id.widget_cover, if (width in 1..219) View.GONE else View.VISIBLE)
                    }
                    if (snapshot.cover != null) {
                        setImageViewBitmap(R.id.widget_cover, snapshot.cover)
                    } else {
                        setImageViewResource(R.id.widget_cover, R.drawable.ic_widget_note)
                    }
                    setImageViewResource(
                        R.id.widget_play_pause,
                        if (snapshot.isPlaying) R.drawable.ic_widget_pause else R.drawable.ic_widget_play,
                    )
                    setContentDescription(R.id.widget_play_pause, snapshot.playPauseDescription())
                    setOnClickPendingIntent(R.id.widget_root, openPlayer)
                    setOnClickPendingIntent(R.id.widget_cover, openPlayer)
                    setOnClickPendingIntent(R.id.widget_prev, previous)
                    setOnClickPendingIntent(R.id.widget_play_pause, toggle)
                    setOnClickPendingIntent(R.id.widget_next, next)
                }
            }

            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                RemoteViews(
                    mapOf(
                        SizeF(250f, 56f) to layout(expanded = false),
                        SizeF(250f, 120f) to layout(expanded = true),
                    ),
                )
            } else {
                layout(expanded = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT) >= 108)
            }
        }

        private fun openPlayerIntent(context: Context): Intent =
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        private fun commandIntent(context: Context, requestCode: Int, command: WidgetCommand): PendingIntent =
            PendingIntent.getBroadcast(
                context,
                requestCode,
                Intent(context, PlaybackWidgetProvider::class.java).setAction(command.action),
                PENDING_FLAGS,
            )

        private fun roundedCover(cover: Bitmap): Bitmap? {
            if (cover.isRecycled) return null
            // 软件画布不能直接读取硬件位图。
            val source = if (cover.config == Bitmap.Config.HARDWARE) {
                cover.copy(Bitmap.Config.ARGB_8888, false) ?: return null
            } else {
                cover
            }
            // 一次绘制完成居中裁切、缩放和圆角，两种布局共用同一张缩略图。
            val side = minOf(source.width, source.height, MAX_COVER_SIZE)
            val scale = side.toFloat() / minOf(source.width, source.height)
            val transform = Matrix().apply {
                setScale(scale, scale)
                postTranslate((side - source.width * scale) / 2f, (side - source.height * scale) / 2f)
            }
            val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply {
                shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
                    setLocalMatrix(transform)
                }
            }
            val result = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
            val radius = side * 12f / 64f
            Canvas(result).drawRoundRect(0f, 0f, side.toFloat(), side.toFloat(), radius, radius, paint)
            return result
        }
    }
}
