package com.nckik.music.ui.theme

import android.app.Activity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import com.nckik.music.core.CustomTheme
import com.nckik.music.core.Solar
import com.nckik.music.core.Theme
import com.nckik.music.data.AppSettingsState
import kotlinx.coroutines.delay

data class NckikUiTokens(
    val base: Color,
    val fg: Color,
    val ctl: Color,
    val panel: Color,
    val veilA: Color,
    val veilB: Color,
    val ac: Color,
    val acInk: Color,
    val acA1: Float,
    val acA2: Float,
    val isDark: Boolean,
    val radiusDp: Dp,
    val coverRadiusDp: Dp,
    val blurScale: Float,
    val fontScale: Float,
    val customTheme: CustomTheme,
    val lowMotion: Boolean = false,
) {
    val sheetRadiusDp = (radiusDp + 10.dp).coerceIn(18.dp, 30.dp)
    val cardRadiusDp = (radiusDp + 2.dp).coerceIn(10.dp, 24.dp)
    val controlRadiusDp = radiusDp.coerceIn(8.dp, 20.dp)
    val thumbRadiusDp = (radiusDp * .65f).coerceIn(6.dp, 14.dp)
    val badgeRadiusDp = (radiusDp * .4f).coerceIn(4.dp, 8.dp)

    val glassSheet = panel.copy(alpha = if (isDark) .78f else .84f)
    val glassCard = if (isDark) fg.copy(alpha = .075f) else Color.White.copy(alpha = .58f)
    val glassCardStrong = if (isDark) fg.copy(alpha = .12f) else Color.White.copy(alpha = .76f)
    val glassBorderTop = Color.White.copy(alpha = if (isDark) .18f else .82f)
    val glassBorderBottom = if (isDark) Color.White.copy(alpha = .05f) else fg.copy(alpha = .10f)
    val glassScrim = Color.Black.copy(alpha = if (isDark) .42f else .24f)
}

val LocalNckikTheme = staticCompositionLocalOf<NckikUiTokens> { error("需要在 NckikTheme 内使用主题") }

@Composable
fun NckikTheme(
    settings: AppSettingsState,
    coverAccentHex: String?,
    content: @Composable () -> Unit,
) {
    val resolvedMode = when (settings.themeMode) {
        "light" -> "light"
        "auto" -> {
            val mode by produceState(
                Solar.resolveAutoThemeMode(settings.autoLat, settings.autoLon),
                settings.autoLat, settings.autoLon,
            ) {
                while (true) {
                    value = Solar.resolveAutoThemeMode(settings.autoLat, settings.autoLon)
                    delay(30_000)
                }
            }
            mode
        }
        else -> "dark"
    }
    val tokens = remember(settings.customTheme, settings.lowMotion, resolvedMode, coverAccentHex) {
        val resolved = Theme.resolveThemeTokens(settings.customTheme, resolvedMode, coverAccentHex)
        val dark = resolved.mode == "dark"
        fun color(hex: String) = Color(android.graphics.Color.parseColor(hex))
        val base = color(resolved.base)
        val fg = color(resolved.fg)
        NckikUiTokens(
            base = base,
            fg = fg,
            ctl = fg.copy(alpha = if (dark) .76f else .72f),
            panel = color(resolved.panel),
            veilA = base.copy(alpha = if (dark) .34f else .42f),
            veilB = base.copy(alpha = if (dark) .74f else .88f),
            ac = color(resolved.accent),
            acInk = color(resolved.acInk),
            acA1 = (if (dark) .34f else .26f) * resolved.glowStrength.toFloat(),
            acA2 = (if (dark) .18f else .14f) * resolved.glowStrength.toFloat(),
            isDark = dark,
            lowMotion = settings.lowMotion,
            radiusDp = resolved.radius.dp,
            coverRadiusDp = (resolved.radius * 1.25).dp,
            blurScale = resolved.lyricBlur.toFloat(),
            fontScale = resolved.fontScale.toFloat(),
            customTheme = settings.customTheme.copy(rhythm = resolved.rhythm),
        )
    }
    val scheme = remember(tokens) {
        val palette = if (tokens.isDark) darkColorScheme() else lightColorScheme()
        palette.copy(
            primary = tokens.acInk,
            onPrimary = tokens.base,
            primaryContainer = tokens.acInk,
            onPrimaryContainer = tokens.base,
            secondary = tokens.acInk,
            onSecondary = tokens.base,
            secondaryContainer = tokens.fg.copy(alpha = .12f),
            onSecondaryContainer = tokens.fg,
            surface = tokens.panel,
            surfaceContainer = tokens.panel,
            surfaceContainerHigh = tokens.panel,
            surfaceVariant = tokens.panel,
            onSurface = tokens.fg,
            onSurfaceVariant = tokens.ctl,
            background = tokens.base,
            onBackground = tokens.fg,
            outline = tokens.fg.copy(alpha = .42f),
            outlineVariant = tokens.fg.copy(alpha = .16f),
            surfaceTint = Color.Transparent,
        )
    }
    val typography = remember(tokens.fontScale) { systemTypography(tokens.fontScale) }
    val view = LocalView.current
    SideEffect {
        val window = (view.context as? Activity)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).apply {
            val lightBackground = tokens.base.luminance() > .179f
            isAppearanceLightStatusBars = lightBackground
            isAppearanceLightNavigationBars = lightBackground
        }
    }
    CompositionLocalProvider(LocalNckikTheme provides tokens) {
        MaterialTheme(colorScheme = scheme, typography = typography, content = content)
    }
}

private fun systemTypography(scale: Float): Typography {
    val defaults = Typography()
    fun TextStyle.scaled() = copy(
        fontFamily = FontFamily.SansSerif,
        fontSize = fontSize * scale,
        lineHeight = lineHeight * scale,
    )
    return Typography(
        displayLarge = defaults.displayLarge.scaled(),
        displayMedium = defaults.displayMedium.scaled(),
        displaySmall = defaults.displaySmall.scaled(),
        headlineLarge = defaults.headlineLarge.scaled(),
        headlineMedium = defaults.headlineMedium.scaled(),
        headlineSmall = defaults.headlineSmall.scaled(),
        titleLarge = defaults.titleLarge.scaled(),
        titleMedium = defaults.titleMedium.scaled(),
        titleSmall = defaults.titleSmall.scaled(),
        bodyLarge = defaults.bodyLarge.scaled(),
        bodyMedium = defaults.bodyMedium.scaled(),
        bodySmall = defaults.bodySmall.scaled(),
        labelLarge = defaults.labelLarge.scaled(),
        labelMedium = defaults.labelMedium.scaled(),
        labelSmall = defaults.labelSmall.scaled(),
    )
}
