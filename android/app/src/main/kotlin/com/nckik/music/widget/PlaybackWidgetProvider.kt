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
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import com.nckik.music.MainActivity
import com.nckik.music.R
import com.nckik.music.audio.PlaybackService

class CoverWidgetProvider : PlaybackWidgetProvider() {
    override val kind = Kind.Cover
}

class WideWidgetProvider : PlaybackWidgetProvider() {
    override val kind = Kind.Wide
}

open class PlaybackWidgetProvider : AppWidgetProvider() {
    protected enum class Kind { Adaptive, Cover, Wide }
    protected open val kind = Kind.Adaptive

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        renderWidgets(context, appWidgetManager, appWidgetIds, latestSnapshot, kind)
        installed = installed + kind
        PlaybackService.onWidgetAdded(kind != Kind.Cover)
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        appWidgetManager.updateAppWidget(appWidgetId, buildRemoteViews(context, latestSnapshot, newOptions, kind))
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
        private val providers = mapOf(
            PlaybackWidgetProvider::class.java to Kind.Adaptive,
            CoverWidgetProvider::class.java to Kind.Cover,
            WideWidgetProvider::class.java to Kind.Wide,
        )

        @Volatile private var latestSnapshot = PlaybackWidgetSnapshot()

        // 复用刷新组件时已查到的类型，避免封面加载时再次跨进程查询。
        private var installed: Set<Kind> = emptySet()
        internal val needsCover get() = installed.isNotEmpty()
        internal val needsBackdrop get() = installed.any { it != Kind.Cover }

        fun updateAll(context: Context, snapshot: PlaybackWidgetSnapshot) {
            val manager = AppWidgetManager.getInstance(context)
            latestSnapshot = snapshot
            val active = mutableSetOf<Kind>()
            for ((provider, kind) in providers) {
                val ids = manager.getAppWidgetIds(ComponentName(context, provider))
                if (ids.isEmpty()) continue
                active += kind
                renderWidgets(context, manager, ids, snapshot, kind)
            }
            installed = active
        }

        private fun renderWidgets(
            context: Context,
            manager: AppWidgetManager,
            ids: IntArray,
            snapshot: PlaybackWidgetSnapshot,
            kind: Kind,
        ) {
            for (id in ids) {
                val options = manager.getAppWidgetOptions(id)
                manager.updateAppWidget(id, buildRemoteViews(context, snapshot, options, kind))
            }
        }

        private fun buildRemoteViews(
            context: Context,
            snapshot: PlaybackWidgetSnapshot,
            options: Bundle,
            kind: Kind,
        ): RemoteViews {
            val square = kind == Kind.Cover
            val openPlayer = PendingIntent.getActivity(context, 100, openPlayerIntent(context), PENDING_FLAGS)
            val previous = commandIntent(context, 101, WidgetCommand.Previous)
            val toggle = commandIntent(context, 102, WidgetCommand.TogglePlayPause)
            val next = commandIntent(context, 103, WidgetCommand.Next)

            fun layout(expanded: Boolean, wideSize: Int = 0): RemoteViews {
                val layoutId = when {
                    kind == Kind.Wide -> R.layout.widget_player_wide
                    square -> R.layout.widget_player_cover
                    expanded -> R.layout.widget_player_expanded
                    else -> R.layout.widget_player_compact
                }
                return RemoteViews(context.packageName, layoutId).apply {
                    if (!square) {
                        setImageViewBitmap(R.id.widget_backdrop, snapshot.backdrop)
                    }
                    if (kind == Kind.Wide) {
                        val density = context.resources.displayMetrics.density
                        fun px(dp: Int) = (dp * density + .5f).toInt()
                        val edge = when (wideSize) { 3 -> 150; 2 -> 120; 1 -> 102; else -> 78 }
                        val inset = when (wideSize) { 3 -> 56; 2 -> 34; 1 -> 18; else -> 12 }
                        setInt(R.id.widget_cover, "setBackgroundResource", if (snapshot.cover == null) R.drawable.widget_cover_bg else 0)
                        val pad = if (snapshot.cover == null) px((edge - 32) / 2) else 0
                        setViewPadding(R.id.widget_cover, pad, pad, pad, pad)
                        setViewPadding(R.id.widget_body, px(inset), px(4), px(inset), px(4))
                        if (Build.VERSION.SDK_INT >= 31 && wideSize > 0) {
                            val dp = TypedValue.COMPLEX_UNIT_DIP
                            setViewLayoutWidth(R.id.widget_cover, edge.toFloat(), dp)
                            setViewLayoutHeight(R.id.widget_cover, edge.toFloat(), dp)
                            val key = when (wideSize) { 3 -> 88f; 2 -> 72f; else -> 56f }
                            if (wideSize >= 2) {
                                val gap = if (wideSize == 3) 16 else 10
                                setViewPadding(R.id.widget_captions, 0, 0, 0, px(gap))
                                setViewPadding(R.id.widget_play_pause, 0, px(4), 0, px(4))
                            }
                            for (id in listOf(R.id.widget_prev, R.id.widget_play_pause, R.id.widget_next)) {
                                setViewLayoutWidth(id, key, dp)
                            }
                            setTextViewTextSize(R.id.widget_title, TypedValue.COMPLEX_UNIT_SP, when (wideSize) { 3 -> 22f; 2 -> 19f; else -> 17f })
                            setTextViewTextSize(R.id.widget_subtitle, TypedValue.COMPLEX_UNIT_SP, if (wideSize == 3) 15f else 13f)
                        }
                    }
                    setTextViewText(R.id.widget_title, snapshot.displayTitle())
                    if (!square) setTextViewText(R.id.widget_subtitle, snapshot.displaySubtitle())
                    if (square) {
                        setViewVisibility(R.id.widget_placeholder, if (snapshot.cover == null) View.VISIBLE else View.GONE)
                        setContentDescription(R.id.widget_cover, context.getString(R.string.widget_open) + " · " + snapshot.displaySubtitle())
                    } else if (expanded) {
                        setTextViewText(R.id.widget_badge, snapshot.displayBadge())
                    } else if (kind == Kind.Adaptive) {
                        // 缩至最窄时优先保证三个控制键都能完整显示。
                        val width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
                        setViewVisibility(R.id.widget_cover, if (width in 1..219) View.GONE else View.VISIBLE)
                    }
                    if (snapshot.cover != null) {
                        setImageViewBitmap(R.id.widget_cover, snapshot.cover)
                    } else {
                        setImageViewResource(R.id.widget_cover, if (square) 0 else R.drawable.ic_widget_note)
                    }
                    setImageViewResource(
                        R.id.widget_play_pause,
                        if (snapshot.isPlaying) R.drawable.ic_widget_pause else R.drawable.ic_widget_play,
                    )
                    setContentDescription(R.id.widget_play_pause, snapshot.playPauseDescription())
                    setOnClickPendingIntent(R.id.widget_root, openPlayer)
                    setOnClickPendingIntent(R.id.widget_cover, openPlayer)
                    // 空队列时引导选歌，不向空服务发送播放请求。
                    val needsTrack = !snapshot.hasTrack
                    if (!square) setOnClickPendingIntent(R.id.widget_prev, if (needsTrack) openPlayer else previous)
                    setOnClickPendingIntent(R.id.widget_play_pause, if (needsTrack) openPlayer else toggle)
                    setOnClickPendingIntent(R.id.widget_next, if (needsTrack) openPlayer else next)
                }
            }

            if (kind == Kind.Wide && Build.VERSION.SDK_INT >= 31) {
                return RemoteViews(mapOf(
                    SizeF(230f, 96f) to layout(false),
                    SizeF(320f, 126f) to layout(false, 1),
                    SizeF(420f, 150f) to layout(false, 2),
                    SizeF(540f, 184f) to layout(false, 3),
                ))
            }
            if (kind != Kind.Adaptive) return layout(expanded = false)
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
            Intent(context, MainActivity::class.java).setAction(OPEN_WIDGET_PLAYER).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        private fun commandIntent(context: Context, requestCode: Int, command: WidgetCommand): PendingIntent =
            PendingIntent.getBroadcast(
                context,
                requestCode,
                Intent(context, PlaybackWidgetProvider::class.java).setAction(command.action),
                PENDING_FLAGS,
            )

        internal fun roundedCover(cover: Bitmap): Bitmap? {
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
