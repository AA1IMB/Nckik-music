package com.nckik.music.ui.theme

import android.app.Activity
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.updateTransition
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import com.nckik.music.core.CustomTheme
import com.nckik.music.core.Solar
import com.nckik.music.core.Theme
import com.nckik.music.data.AppSettingsState
import kotlinx.coroutines.delay

enum class GlassStyle(val id: String, val label: String) {
    Frosted("frosted", "毛玻璃"),
    Liquid("liquid", "液态玻璃");

    companion object {
        fun fromId(raw: String?): GlassStyle = entries.firstOrNull { it.id == raw } ?: Frosted
    }
}

// 跨端强调色也用于歌词，叠在半透明控件上时单独补足文字对比度。
internal fun glassInk(ink: Color, foreground: Color, panel: Color): Color {
    val background = panel.luminance() + .05f
    for (step in 0..10) {
        val candidate = lerp(ink, foreground, step / 10f)
        val light = candidate.luminance() + .05f
        if (maxOf(light, background) >= 8f * minOf(light, background)) return candidate
    }
    return foreground
}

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
    val blurScale: Float,
    val fontScale: Float,
    val customTheme: CustomTheme,
    val lowMotion: Boolean = false,
    val glassStyle: GlassStyle = GlassStyle.Frosted,
    val liquidLevel: Int = 65,
    val glassQuality: String = "auto",
    val fontFamily: FontFamily = FontFamily.SansSerif,
) {
    val isLiquidGlass: Boolean get() = glassStyle == GlassStyle.Liquid
    // 以用户默认值为分界分别缩放两侧，避免直接截断让滑块在两端失去响应。
    private fun radius(min: Int, standard: Int, max: Int): Dp {
        val delta = (radiusDp.value.coerceIn(6f, 22f) - 14f) / 8f
        return (standard + delta * if (delta < 0f) standard - min else max - standard).dp
    }

    val badgeRadiusDp = radius(4, 6, 9)
    val thumbRadiusDp = radius(6, 10, 15)
    val controlRadiusDp = radius(8, 16, 22)
    val searchRadiusDp = radius(12, 20, 28)
    val cardRadiusDp = radius(10, 20, 26)
    val coverRadiusDp = radius(12, 24, 30)
    val miniPlayerRadiusDp = radius(16, 28, 34)
    val dialogRadiusDp = radius(18, 28, 34)
    val sheetRadiusDp = radius(20, 32, 38)

    val badgeShape = RoundedCornerShape(badgeRadiusDp)
    val thumbShape = RoundedCornerShape(thumbRadiusDp)
    val controlShape = RoundedCornerShape(controlRadiusDp)
    val searchShape = RoundedCornerShape(searchRadiusDp)
    val cardShape = RoundedCornerShape(cardRadiusDp)
    val coverShape = RoundedCornerShape(coverRadiusDp)
    val miniPlayerShape = RoundedCornerShape(miniPlayerRadiusDp)
    val dialogShape = RoundedCornerShape(dialogRadiusDp)
    val sheetTopShape = RoundedCornerShape(topStart = sheetRadiusDp, topEnd = sheetRadiusDp)
    val capsuleShape = CircleShape

    fun concentricRadius(outer: Dp, inset: Dp): Dp {
        val limit = outer.coerceAtLeast(0.dp)
        return (limit - inset).coerceIn(minOf(badgeRadiusDp, limit), limit)
    }

    fun concentricShape(outer: Dp, inset: Dp) = RoundedCornerShape(concentricRadius(outer, inset))

    // 底色与正文沿用主题配色，玻璃吸收少量封面色，亮度由所在层级决定。
    private val tint = lerp(panel, ac, if (isLiquidGlass) .065f else .045f)
    private val diffuse = lerp(tint, fg, if (isDark) .20f else .035f)
    private fun Color.density(dark: Float, light: Float, extra: Float = 0f): Color =
        copy(alpha = ((if (isDark) dark else light) + if (lowMotion) extra else 0f).coerceAtMost(1f))

    // 面板保留阅读底色，卡片与悬浮控件允许更多背景透过。
    private fun Color.liquidFill(dark: Float, light: Float, range: Float): Color {
        val delta = (.65f - liquidLevel.coerceIn(0, 100) / 100f) * range
        val extra = if (lowMotion) .12f else 0f
        return copy(alpha = ((if (isDark) dark else light) + delta + extra).coerceIn(.045f, .97f))
    }

    val glassCard = if (isLiquidGlass) diffuse.liquidFill(.10f, .20f, .15f) else diffuse.density(.35f, .42f, .08f)
    val glassCardStrong = if (isLiquidGlass) diffuse.liquidFill(.16f, .30f, .15f) else diffuse.density(.48f, .54f, .10f)
    // 关闭模糊后，后方列表文字仍有清晰笔画，悬浮层和面板需要更高的遮盖率。
    val glassFloating = when {
        lowMotion -> tint.copy(alpha = if (isDark) .88f else .90f)
        isLiquidGlass -> tint.liquidFill(.20f, .36f, .22f)
        else -> tint.density(.56f, .64f)
    }
    val glassSheet = when {
        lowMotion -> tint.copy(alpha = if (isDark) .94f else .96f)
        isLiquidGlass -> tint.liquidFill(.58f, .64f, .38f)
        else -> tint.density(.80f, .86f)
    }
    val glassElevated = when {
        lowMotion -> tint.copy(alpha = if (isDark) .98f else .99f)
        isLiquidGlass -> tint.liquidFill(.76f, .80f, .26f)
        else -> tint.density(.92f, .94f)
    }
    val badgeFill = fg.density(.10f, .07f, .035f)
    val glassBorderTop = Color.White.copy(alpha = if (isLiquidGlass) .78f else if (isDark) .18f else .52f)
    val glassBorderBottom = fg.copy(alpha = if (isLiquidGlass) .12f else .08f)
    val glassScrim = Color.Black.copy(alpha = if (isDark) .42f else .24f)
}

val LocalNckikTheme = staticCompositionLocalOf<NckikUiTokens> { error("需要在 NckikTheme 内使用主题") }

internal class GlassBlend(val frosted: NckikUiTokens, val progress: State<Float>)
internal val LocalGlassBlend = staticCompositionLocalOf<GlassBlend?> { null }

@Composable
fun NckikTheme(
    settings: AppSettingsState,
    coverAccentHex: String?,
    content: @Composable () -> Unit,
) = NckikTheme(settings, coverAccentHex, customFontFamily = null, content = content)

@Composable
fun NckikTheme(
    settings: AppSettingsState,
    coverAccentHex: String?,
    customFontFamily: FontFamily? = null,
    content: @Composable () -> Unit,
) {
    val resolvedMode = when (settings.themeMode) {
        "light" -> "light"
        "auto" -> {
            var mode by remember(settings.autoLat, settings.autoLon) {
                mutableStateOf(Solar.resolveAutoThemeMode(settings.autoLat, settings.autoLon))
            }
            LaunchedEffect(settings.autoLat, settings.autoLon) {
                while (true) {
                    delay(30_000)
                    mode = Solar.resolveAutoThemeMode(settings.autoLat, settings.autoLon)
                }
            }
            mode
        }
        else -> "dark"
    }
    // 整个应用共用一个过渡时钟。只在绘制时读取进度，不重建页面和弹窗。
    val requested = GlassStyle.fromId(settings.glassStyle)
    val transition = updateTransition(requested, label = "玻璃材质")
    val progress = transition.animateFloat(
        transitionSpec = { if (settings.lowMotion) snap() else tween(NckikMotion.ThemeSwitchDurationMs) }, label = "液态玻璃强度",
    ) { if (it == GlassStyle.Liquid) 1f else 0f }
    val blending = !settings.lowMotion && (transition.currentState != requested || transition.isRunning)
    val material = if (blending) GlassStyle.Liquid else requested
    val tokens = remember(settings.customTheme, settings.lowMotion, settings.liquidLevel, settings.glassQuality, material, resolvedMode, coverAccentHex, customFontFamily) {
        val resolved = Theme.resolveThemeTokens(settings.customTheme, resolvedMode, coverAccentHex)
        val dark = resolved.mode == "dark"
        fun color(hex: String) = Color(android.graphics.Color.parseColor(hex))
        val base = color(resolved.base)
        val fg = color(resolved.fg)
        val panel = color(resolved.panel)
        NckikUiTokens(
            base = base,
            fg = fg,
            ctl = fg.copy(alpha = if (dark) .76f else .72f),
            panel = panel,
            veilA = base.copy(alpha = if (dark) .34f else .42f),
            veilB = base.copy(alpha = if (dark) .74f else .88f),
            ac = color(resolved.accent),
            acInk = glassInk(color(resolved.acInk), fg, panel),
            acA1 = (if (dark) .34f else .26f) * resolved.glowStrength.toFloat(),
            acA2 = (if (dark) .18f else .14f) * resolved.glowStrength.toFloat(),
            isDark = dark,
            lowMotion = settings.lowMotion,
            glassStyle = material,
            glassQuality = settings.glassQuality,
            liquidLevel = settings.liquidLevel.coerceIn(0, 100),
            radiusDp = resolved.radius.dp,
            blurScale = resolved.lyricBlur.toFloat(),
            fontScale = resolved.fontScale.toFloat(),
            fontFamily = customFontFamily ?: FontFamily.SansSerif,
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
    val typography = remember(tokens.fontScale, customFontFamily) {
        systemTypography(tokens.fontScale, customFontFamily ?: FontFamily.SansSerif)
    }
    val view = LocalView.current
    SideEffect {
        val window = (view.context as? Activity)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).apply {
            val lightBackground = tokens.base.luminance() > .179f
            isAppearanceLightStatusBars = lightBackground
            isAppearanceLightNavigationBars = lightBackground
        }
    }
    val blend = if (blending) remember(tokens, progress) {
        GlassBlend(tokens.copy(glassStyle = GlassStyle.Frosted), progress)
    } else null
    val areas = remember(settings.glassScope, settings.glassAreas) {
        listOf("player", "dock", "library", "queue", "settings", "popup").filter { settings.liquidIn(it) }.toSet()
    }
    CompositionLocalProvider(LocalGlassRoot provides GlassRoot(tokens, blend, areas)) {
        GlassRegion("player") {
            MaterialTheme(colorScheme = scheme, typography = typography, content = content)
        }
    }
}

internal fun systemTypography(scale: Float, fontFamily: FontFamily = FontFamily.SansSerif): Typography {
    val defaults = Typography()
    fun scaled(style: TextStyle) = style.copy(
        fontFamily = fontFamily,
        fontSize = style.fontSize * scale,
        lineHeight = style.lineHeight * scale,
    )
    fun style(size: Int, height: Int, weight: FontWeight) = TextStyle(
        fontFamily = fontFamily,
        fontWeight = weight,
        fontSize = size.sp * scale,
        lineHeight = height.sp * scale,
    )
    return Typography(
        displayLarge = scaled(defaults.displayLarge),
        displayMedium = scaled(defaults.displayMedium),
        displaySmall = scaled(defaults.displaySmall),
        headlineLarge = style(32, 38, FontWeight.Bold),
        headlineMedium = scaled(defaults.headlineMedium),
        headlineSmall = style(22, 28, FontWeight.SemiBold),
        titleLarge = style(22, 28, FontWeight.Bold),
        titleMedium = style(16, 22, FontWeight.SemiBold),
        titleSmall = style(15, 20, FontWeight.Medium),
        bodyLarge = scaled(defaults.bodyLarge),
        bodyMedium = style(14, 20, FontWeight.Normal),
        bodySmall = style(13, 18, FontWeight.Normal),
        labelLarge = style(14, 18, FontWeight.Medium),
        labelMedium = style(12, 16, FontWeight.Medium),
        labelSmall = style(11, 14, FontWeight.Medium),
    )
}

private data class GlassRoot(val tokens: NckikUiTokens, val blend: GlassBlend?, val areas: Set<String>)
private val LocalGlassRoot = staticCompositionLocalOf<GlassRoot?> { null }

// 嵌套弹窗从根主题解析，避免父级的磨砂设置覆盖独立分区。
@Composable
internal fun GlassRegion(area: String, content: @Composable () -> Unit) {
    val root = LocalGlassRoot.current
    if (root == null) { content(); return }
    val active = area in root.areas
    val tokens = remember(root.tokens, active) {
        if (active) root.tokens else root.tokens.copy(glassStyle = GlassStyle.Frosted)
    }
    CompositionLocalProvider(LocalNckikTheme provides tokens,
        LocalGlassBlend provides if (active) root.blend else null, content = content)
}
