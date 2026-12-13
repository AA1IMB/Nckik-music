package com.nckik.music.ui.theme

import androidx.compose.animation.core.spring
import androidx.compose.ui.unit.dp

object NckikSpacing {
    val xxs = 4.dp
    val xs = 8.dp
    val sm = 12.dp
    val md = 16.dp
    val page = 20.dp
    val section = 24.dp
    val xl = 32.dp
    val hero = 40.dp
}

object MiniPlayerMetrics {
    val height = 64.dp
    val cover = 46.dp
    val inset = (height - cover) / 2
    val progress = 2.dp
    val sourceHeight = 58.dp
    val safeGap = 10.dp
    val stackHeight = height + NckikSpacing.xs + sourceHeight + safeGap
}

object NckikMotion {
    const val PressDurationMs = 100
    val ReboundSpring = spring<Float>(dampingRatio = .76f, stiffness = 460f)
    const val SelectionDurationMs = 220
    const val MenuDurationMs = 240
    const val SheetDurationMs = 340
    val StageExpandSpring = spring<Float>(dampingRatio = .90f, stiffness = 360f)
    const val ThemeSwitchDurationMs = 400
    const val LyricBrowsePauseMs = 3500L
    const val InterludePulseMs = 2000
    const val BackdropTransitionDurationMs = 750
}
