package com.nckik.music.audio

import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Shader
import android.graphics.Typeface
import android.hardware.display.DisplayManager
import android.hardware.input.InputManager
import android.os.Build
import android.provider.Settings
import android.text.TextPaint
import android.text.TextUtils
import android.view.Choreographer
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.view.WindowManager.LayoutParams as WindowParams
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import androidx.annotation.MainThread
import com.nckik.music.data.LyricLine
import kotlin.math.abs
import kotlin.math.roundToInt

/** 由播放服务在主线程持有。两种位置输入都使用原音频秒数，不预加歌词偏移。 */
@MainThread
internal class DesktopLyricOverlay(
    private val context: Context,
    private val readPositionSec: () -> Double?,
    private val onYFractionChanged: (Float) -> Unit,
    private val onRequestLockToggle: (Boolean) -> Unit,
    private val onRequestClose: () -> Unit,
) {
    companion object {
        fun canDrawOverlays(context: Context): Boolean = Settings.canDrawOverlays(context)

        private const val PAUSE_DIM_MS = 6_000L
        private const val FEATHER_PX = 4f
    }

    private var config = DesktopLyricConfig()
    private var lines = emptyList<LyricLine>()
    private var clipStartSec = 0.0
    private var durationSec = 0.0
    private var offsetSec = 0.0
    private var fallbackTitle = ""
    private var positionSec = 0.0
    private var newTimeline = false
    private var playing = false
    private var accentColor = 0xff88e5ff.toInt()
    private var typeface: Typeface? = null
    private var destroyed = false
    private var window: LyricView? = null

    // 服务本身没有窗口，按需创建与悬浮窗类型、显示屏匹配的上下文。
    private val windowContext by lazy(LazyThreadSafetyMode.NONE) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val display = context.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
            context.createDisplayContext(display).createWindowContext(WindowParams.TYPE_APPLICATION_OVERLAY, null)
        } else context
    }

    fun updateConfig(config: DesktopLyricConfig) {
        if (destroyed) return
        val normalized = config.normalized()
        if (this.config == normalized && window != null && hasPermission()) return
        this.config = normalized
        refreshWindow()
    }

    fun updateTrack(
        lines: List<LyricLine>,
        clipStartSec: Double,
        durationSec: Double,
        offsetSec: Double,
        fallbackTitle: String,
    ) {
        if (destroyed) return
        val offset = normalizeLyricOffsetSec(offsetSec)
        val changed = this.lines !== lines || this.clipStartSec != clipStartSec
        val reset = changed || this.offsetSec != offset
        if (!reset && this.durationSec == durationSec && this.fallbackTitle == fallbackTitle && window != null) return
        if (changed) newTimeline = true
        this.lines = lines
        this.clipStartSec = clipStartSec
        this.durationSec = durationSec
        this.offsetSec = offset
        this.fallbackTitle = fallbackTitle
        refreshWindow(reset)
    }

    fun updatePlayback(playing: Boolean, positionSec: Double) {
        if (destroyed) return
        val changed = this.playing != playing
        this.playing = playing
        sample(positionSec, continuous = playing && !changed)
        if (changed) {
            if (window == null) refreshWindow() else window?.syncPlayback()
        }
    }

    fun updateAppearance(accentColor: Int, typeface: Typeface?) {
        if (destroyed || this.accentColor == accentColor && this.typeface == typeface) return
        this.accentColor = accentColor
        this.typeface = typeface
        refreshWindow()
    }

    fun destroy() {
        destroyed = true
        removeWindow()
        lines = emptyList()
        typeface = null
    }

    private fun sample(seconds: Double, continuous: Boolean) {
        if (!seconds.isFinite()) return
        val previous = positionSec
        positionSec = stablePlaybackPositionSec(previous, seconds, continuous && !newTimeline)
        newTimeline = false
        if (positionSec != previous && lines.isNotEmpty()) window?.render(reset = positionSec < previous)
    }

    private fun hasPermission() = runCatching { canDrawOverlays(context) }.getOrDefault(false)

    private fun refreshWindow(reset: Boolean = false) {
        if (destroyed || !config.enabled || (lines.isEmpty() && fallbackTitle.isBlank()) || !hasPermission()) {
            removeWindow()
            return
        }
        // 从检查权限到实际提交窗口之间，权限、显示屏和窗口令牌都可能失效。
        runCatching {
            val adding = window == null
            val view = window ?: LyricView(windowContext).also { window = it }
            view.configure()
            view.render(reset, remeasure = true)
            if (adding) view.manager.addView(view, view.params)
            else view.manager.updateViewLayout(view, view.params)
            view.syncPlayback()
        }.onFailure { removeWindow() }
    }

    private fun removeWindow() {
        val view = window ?: return
        window = null
        view.stopCallbacks()
        runCatching { view.manager.removeViewImmediate(view) }
    }

    private inner class LyricView(context: Context) : FrameLayout(context), Choreographer.FrameCallback {
        val manager = context.getSystemService(WindowManager::class.java)
        val params = WindowParams(
            WindowParams.MATCH_PARENT, WindowParams.WRAP_CONTENT, WindowParams.TYPE_APPLICATION_OVERLAY,
            WindowParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL }
        private val choreographer = Choreographer.getInstance()
        private var framePosted = false
        private var visible = false
        private val dim = Runnable { if (!playing) alpha = 0.55f }
        private var snapshot: DesktopLyricSnapshot? = null
        private var screenHeight = 0
        private var density = resources.displayMetrics.density
        private val panel = Paint(Paint.ANTI_ALIAS_FLAG)
        private val controls = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xA60E1118.toInt() }
        private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0x38ffffff
            style = Paint.Style.STROKE
            strokeWidth = 1f
        }
        private val primary = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
        private var unsungPaint: Paint? = null
        private val secondary = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
        private val shaderMatrix = Matrix()
        private var primaryWidth = 0f
        private var secondaryWidth = 0f
        private var charEdges: FloatArray? = null
        private var title = ""
        private val lock = button("锁定桌面歌词", android.R.drawable.ic_lock_lock) { onRequestLockToggle(true) }
        private val close = button("关闭桌面歌词", android.R.drawable.ic_menu_close_clear_cancel, onRequestClose)
        private lateinit var geometry: DesktopLyricLayout
        private var downRawY = 0f
        private var downY = 0
        private var dragging = false
        private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop

        init {
            setWillNotDraw(false)
        }

        private fun button(label: String, icon: Int, click: () -> Unit) =
            ImageButton(context, null, android.R.attr.borderlessButtonStyle).apply {
                contentDescription = label
                setImageResource(icon)
                setColorFilter(Color.WHITE)
                scaleType = ImageView.ScaleType.FIT_CENTER
                setOnClickListener { if (!config.locked) click() }
                addView(this)
            }

        fun configure() {
            val metrics = resources.displayMetrics
            density = metrics.density
            var screenWidth = metrics.widthPixels
            screenHeight = metrics.heightPixels
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val bounds = manager.currentWindowMetrics
                val bars = bounds.windowInsets.getInsetsIgnoringVisibility(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout(),
                )
                screenWidth = bounds.bounds.width() - bars.left - bars.right
                screenHeight = bounds.bounds.height() - bars.top - bars.bottom
            }
            params.flags = WindowParams.FLAG_NOT_FOCUSABLE or WindowParams.FLAG_HARDWARE_ACCELERATED or
                (if (config.locked) WindowParams.FLAG_NOT_TOUCHABLE else 0)
            // Android 12 起，系统也会按整个窗口的不透明度决定能否把触摸交给下层应用。
            params.alpha = if (config.locked && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                context.getSystemService(InputManager::class.java).maximumObscuringOpacityForTouch
            } else 1f
            if (config.locked) dragging = false
            panel.color = Color.argb((255 * config.bgAlpha).roundToInt(), 14, 17, 24)
            val scale = density * config.fontScale
            val colors = config.resolveDesktopLyricColors { brightAccent(accentColor) }
            val sungShadow = desktopLyricShadow(colors.sung)
            val unsungShadow = desktopLyricShadow(colors.unsung)
            primary.textSize = 21f * scale
            primary.typeface = typeface ?: Typeface.DEFAULT_BOLD
            primary.setShadowLayer(2.5f * density, 0f, density, sungShadow)
            primary.shader = LinearGradient(
                -FEATHER_PX, 0f, FEATHER_PX, 0f, colors.sung, colors.unsung, Shader.TileMode.CLAMP,
            )
            unsungPaint = if (sungShadow == unsungShadow) null else Paint(primary).apply {
                setShadowLayer(2.5f * density, 0f, density, unsungShadow)
            }
            secondary.textSize = 15f * scale
            secondary.typeface = typeface
            secondary.color = colors.secondary
            secondary.setShadowLayer(2f * density, 0f, density, unsungShadow)

            // 同一首歌固定窗口高度，缺译文或唱到最后一行时只改变基线，不重排窗口。
            val twoRows = lines.isNotEmpty() && (config.twoLine || config.showTranslation && lines.any { !it.tr.isNullOrBlank() })
            params.width = minOf(screenWidth - (16 * density).roundToInt(), (760 * density).roundToInt()).coerceAtLeast(1)
            geometry = DesktopLyricLayout(
                params.width, density, primary.fontSpacing, if (twoRows) secondary.fontSpacing else null, config.locked,
            )
            params.height = geometry.windowHeight
            if (!dragging) params.y = fractionToYPx(config.yFraction, screenHeight, geometry.positioningHeight)
            val inset = (6 * density).roundToInt()
            for (button in listOf(lock, close)) {
                button.visibility = if (config.locked) GONE else VISIBLE
                button.setPadding(inset, inset, inset, inset)
                button.layoutParams = LayoutParams(geometry.buttonWidth, geometry.buttonHeight, Gravity.TOP or Gravity.START).apply {
                    topMargin = geometry.buttonTop
                    marginStart = if (button === lock) geometry.lockLeft else geometry.closeLeft
                }
            }
            invalidate()
        }

        override fun onConfigurationChanged(newConfig: Configuration) {
            super.onConfigurationChanged(newConfig)
            if (window === this) refreshWindow()
        }

        override fun onVisibilityAggregated(isVisible: Boolean) {
            super.onVisibilityAggregated(isVisible)
            visible = isVisible
            if (isVisible) syncPlayback() else stopCallbacks()
        }

        override fun onDetachedFromWindow() {
            stopCallbacks()
            if (window === this) window = null
            super.onDetachedFromWindow()
        }

        fun syncPlayback() {
            stopCallbacks()
            if (!visible || !isAttachedToWindow || window !== this) return
            if (playing) {
                alpha = 1f
                postFrame()
            } else {
                postDelayed(dim, PAUSE_DIM_MS)
            }
        }

        fun stopCallbacks() {
            removeCallbacks(dim)
            if (framePosted) choreographer.removeFrameCallback(this)
            framePosted = false
        }

        private fun shouldAnimate() =
            playing && visible && window === this && isAttachedToWindow && lines.isNotEmpty()

        private fun postFrame() {
            if (!framePosted && shouldAnimate()) {
                framePosted = true
                choreographer.postFrameCallback(this)
            }
        }

        override fun doFrame(frameTimeNanos: Long) {
            framePosted = false
            if (!shouldAnimate()) return
            readPositionSec()?.let { sample(it, continuous = true) }
            postFrame()
        }

        fun render(reset: Boolean, remeasure: Boolean = false) {
            val next = resolveDesktopLyricSnapshot(
                lines, positionSec, clipStartSec, durationSec, offsetSec,
                config.showTranslation, config.twoLine, fallbackTitle,
            ) ?: return
            val old = snapshot
            val current = if (reset) next else next.keepLineProgress(old)
            if (!remeasure && current == old) return
            if (remeasure || old == null || old.activeLineIndex != current.activeLineIndex ||
                old.isInterlude != current.isInterlude || old.primaryText != current.primaryText ||
                old.secondaryText != current.secondaryText
            ) measureText(current)
            snapshot = current
            invalidate()
        }

        private fun measureText(frame: DesktopLyricSnapshot) {
            title = if (lines.isEmpty()) {
                TextUtils.ellipsize(frame.primaryText, primary, geometry.textWidth, TextUtils.TruncateAt.END).toString()
            } else frame.primaryText
            primaryWidth = primary.measureText(title)
            secondaryWidth = frame.secondaryText?.let(secondary::measureText) ?: 0f
            // 核心进度按字数计算，混排时用实际字宽映射到像素。仅在换句或字体改变时测量。
            val chars = lines.getOrNull(frame.activeLineIndex)?.chars
            charEdges = null
            if (frame.isInterlude || chars.isNullOrEmpty()) return
            val widths = FloatArray(title.length)
            primary.getTextWidths(title, widths)
            val edges = FloatArray(chars.size + 1)
            var offset = 0
            var x = 0f
            for ((index, char) in chars.withIndex()) {
                if (!title.startsWith(char.c, offset)) return
                repeat(char.c.length) { x += widths[offset++] }
                edges[index + 1] = x
            }
            if (offset == title.length && x > 0) charEdges = edges
        }

        private fun sungWidth(progress: Float): Float {
            val edges = charEdges ?: return progress * primaryWidth
            val at = progress * edges.lastIndex
            val i = at.toInt()
            if (i >= edges.lastIndex) return primaryWidth
            return (edges[i] + (edges[i + 1] - edges[i]) * (at - i)) * primaryWidth / edges.last()
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val frame = snapshot ?: return
            val lyricHeight = geometry.lyricHeight.toFloat()
            val center = lyricHeight * 0.5f
            if (config.bgAlpha > 0.01f) {
                canvas.drawRoundRect(0.5f, 0.5f, width - 0.5f, lyricHeight - 0.5f, center, center, panel)
                canvas.drawRoundRect(0.5f, 0.5f, width - 0.5f, lyricHeight - 0.5f, center, center, rim)
            }
            if (!config.locked) {
                val radius = geometry.buttonHeight * 0.5f
                canvas.drawRoundRect(
                    geometry.lockLeft.toFloat(), geometry.buttonTop.toFloat(),
                    (geometry.closeLeft + geometry.buttonWidth).toFloat(), geometry.windowHeight.toFloat(),
                    radius, radius, controls,
                )
            }
            val left = geometry.textLeft
            val available = geometry.textWidth
            val progress = frame.primaryProgress
            val caret = sungWidth(progress)
            val x = if (primaryWidth <= available) geometry.centeredTextX(primaryWidth)
                else left - (caret - 0.52f * available).coerceIn(0f, primaryWidth - available)
            val spacing = (primary.fontSpacing + secondary.fontSpacing) * 0.5f + 2 * density
            val lineCenter = if (frame.secondaryText == null) center else center - secondary.fontSpacing * 0.5f - density
            canvas.save()
            canvas.clipRect(left, 0f, left + available, lyricHeight)
            val boundary = x + caret + (2f * progress - 1f) * FEATHER_PX
            shaderMatrix.setTranslate(boundary, 0f)
            primary.shader.setLocalMatrix(shaderMatrix)
            val baseline = lineCenter - (primary.ascent() + primary.descent()) * 0.5f
            val remaining = unsungPaint
            // 明暗混搭时共用渐变，只按进度分开绘制两种阴影，避免半透明文字叠色。
            if (remaining == null || progress >= 1f) {
                canvas.drawText(title, x, baseline, primary)
            } else if (progress <= 0f) {
                canvas.drawText(title, x, baseline, remaining)
            } else {
                canvas.save()
                canvas.clipRect(left, 0f, boundary, lyricHeight)
                canvas.drawText(title, x, baseline, primary)
                canvas.restore()
                canvas.save()
                canvas.clipRect(boundary, 0f, left + available, lyricHeight)
                canvas.drawText(title, x, baseline, remaining)
                canvas.restore()
            }
            frame.secondaryText?.let { text ->
                val scroll = ((progress - 0.1f) / 0.8f).coerceIn(0f, 1f)
                val secondaryX = if (secondaryWidth <= available) geometry.centeredTextX(secondaryWidth)
                    else left + (available - secondaryWidth) * scroll
                canvas.drawText(text, secondaryX, lineCenter + spacing - (secondary.ascent() + secondary.descent()) * 0.5f, secondary)
            }
            canvas.restore()
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            if (config.locked) return false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawY = event.rawY
                    downY = params.y
                    dragging = false
                }
                MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP -> {
                    val delta = event.rawY - downRawY
                    if (abs(delta) > touchSlop) dragging = true
                    if (dragging) {
                        val y = yPxToFraction(downY + delta.roundToInt(), screenHeight, geometry.positioningHeight).normalizedLyricY()
                        moveTo(fractionToYPx(y, screenHeight, geometry.positioningHeight))
                        if (event.actionMasked == MotionEvent.ACTION_UP && window === this) {
                            dragging = false
                            config = config.copy(yFraction = y)
                            onYFractionChanged(y)
                        }
                    } else if (event.actionMasked == MotionEvent.ACTION_UP) performClick()
                }
                MotionEvent.ACTION_CANCEL -> {
                    if (dragging) moveTo(downY)
                    dragging = false
                }
            }
            return true
        }

        override fun performClick(): Boolean {
            super.performClick()
            return true
        }

        private fun moveTo(y: Int) {
            if (params.y == y || window !== this) return
            params.y = y
            runCatching { manager.updateViewLayout(this, params) }.onFailure { removeWindow() }
        }
    }
}

// 深色主题强调色混入适量白色，避免已唱字与深色底板融在一起。
private fun brightAccent(color: Int): Int {
    val light = Color.luminance(color)
    val mix = ((0.55f - light) / 0.75f).coerceIn(0f, 0.75f)
    fun lift(channel: Int) = (channel + (255 - channel) * mix).roundToInt()
    return Color.rgb(lift(Color.red(color)), lift(Color.green(color)), lift(Color.blue(color)))
}
