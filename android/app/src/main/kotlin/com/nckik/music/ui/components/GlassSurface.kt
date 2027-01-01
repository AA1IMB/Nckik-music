package com.nckik.music.ui.components

import android.os.Build
import android.view.WindowManager
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.SheetState
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikIcons
import com.nckik.music.ui.theme.NckikMotion
import com.nckik.music.ui.theme.NckikSpacing
import com.nckik.music.ui.theme.NckikUiTokens
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

private val LocalGlassPanel = androidx.compose.runtime.staticCompositionLocalOf { false }

private fun NckikUiTokens.fillFor(level: GlassLevel) = when (level) {
    GlassLevel.Subtle -> badgeFill
    GlassLevel.Card -> glassCard
    GlassLevel.Control -> glassCardStrong
    GlassLevel.Floating -> glassFloating
    GlassLevel.Sheet -> glassSheet
    GlassLevel.Elevated -> glassElevated
}

@Composable
internal fun Modifier.glassSurface(
    shape: Shape,
    fill: Color = Color.Unspecified,
    borderWidth: Dp? = null,
    elevated: Boolean = false,
    backdrop: LiquidBackdrop? = LocalLiquidBackdrop.current,
    refractionHeight: Dp? = null,
    refractionAmount: Dp? = null,
    chromaticAberration: Float? = null,
    level: GlassLevel = GlassLevel.Card,
): Modifier {
    val tokens = LocalNckikTheme.current
    // 旧页面以悬浮标记和卡片或面板色调用，保留入口并转到独立的悬浮层。
    val legacyFloating = elevated && level == GlassLevel.Card
    val resolved = if (legacyFloating) GlassLevel.Floating else level
    val color = when {
        fill == Color.Unspecified -> tokens.fillFor(resolved)
        legacyFloating && (fill == tokens.glassSheet || fill == tokens.glassCard) -> tokens.glassFloating
        else -> fill
    }
    // 旧页面的角标同样绕过采样、渐变和高光程序。
    if (shape == tokens.badgeShape && fill == tokens.glassCardStrong) {
        return clip(shape).background(tokens.badgeFill)
    }
    val inset = insetGlass(resolved, tokens.isLiquidGlass, LocalGlassPanel.current)
    val base = inset ?: glassSpec(resolved, tokens.isLiquidGlass)
    val spec = if (tokens.isLiquidGlass && base.amount > 0.dp &&
        (refractionHeight != null || refractionAmount != null || chromaticAberration != null)
    ) base.copy(
        height = refractionHeight ?: base.height,
        amount = refractionAmount ?: base.amount,
        dispersion = chromaticAberration ?: base.dispersion,
    ) else base
    // 保留开关、选中态和自定义按钮的语义颜色。
    val surface = if (inset != null && (color == tokens.glassCard || color == tokens.glassCardStrong)) {
        color.copy(alpha = color.alpha * .35f)
    } else color
    return renderGlass(shape, resolved, surface, borderWidth, if (inset == null) backdrop else null, spec,
        externalShadow = legacyFloating && !tokens.isLiquidGlass)
}

@Composable
internal fun Modifier.interactiveGlass(
    shape: Shape,
    interactionSource: InteractionSource? = null,
    enabled: Boolean = true,
): Modifier {
    if (!enabled) return this
    val lowMotion = LocalNckikTheme.current.lowMotion
    var observed by remember { mutableStateOf(false) }
    // 兼容外接点击和单选修饰符，仅观察触点，取消和滚动均不消费事件。
    val observer = if (interactionSource != null) Modifier else Modifier.pointerInput(Unit) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false)
            observed = true
            try {
                waitForUpOrCancellation()
            } finally {
                observed = false
            }
        }
    }
    val pressed = interactionSource?.collectIsPressedAsState()?.value ?: observed
    val amount = if (lowMotion) null else animateFloatAsState(
        if (pressed) 1f else 0f,
        animationSpec = if (pressed) tween(NckikMotion.PressDurationMs) else NckikMotion.ReboundSpring,
        label = "玻璃按压",
    )
    val scale = if (amount == null) Modifier else Modifier.graphicsLayer {
        scaleX = 1f - .03f * amount.value
        scaleY = scaleX
    }
    return then(observer).then(scale).drawWithCache {
        val outline = shape.createOutline(size, layoutDirection, this)
        val glow = Brush.verticalGradient(listOf(Color.White.copy(alpha = .12f), Color.White.copy(alpha = .035f)))
        onDrawWithContent {
            drawContent()
            val opacity = amount?.value ?: if (pressed) 1f else 0f
            if (opacity > 0f) drawOutline(outline, glow, alpha = opacity.coerceAtMost(1f))
        }
    }
}

@Composable
internal fun GlassBadge(text: String, modifier: Modifier = Modifier, tinted: Boolean = false) {
    val tokens = LocalNckikTheme.current
    Text(
        text, modifier.background(tokens.badgeFill, tokens.badgeShape)
            .padding(horizontal = NckikSpacing.xs, vertical = NckikSpacing.xxs),
        color = if (tinted) tokens.acInk else tokens.ctl,
        style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
    )
}

@Composable
internal fun GlassCircleButton(image: ImageVector, label: String, onClick: () -> Unit, tint: Color, compact: Boolean = false) {
    val source = remember { MutableInteractionSource() }
    IconButton(onClick = onClick, interactionSource = source, modifier = Modifier.size(48.dp)) {
        Box(
            Modifier.size(if (compact) 32.dp else NckikSpacing.hero).interactiveGlass(CircleShape, source)
                .glassSurface(CircleShape, level = GlassLevel.Control),
            contentAlignment = Alignment.Center,
        ) {
            Icon(image, label, Modifier.size(if (compact) 18.dp else 22.dp), tint = tint)
        }
    }
}

@Composable
internal fun GlassSheetHeader(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    onDismiss: (() -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val tokens = LocalNckikTheme.current
    Row(
        Modifier.fillMaxWidth().padding(horizontal = NckikSpacing.sm, vertical = NckikSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
            Icon(NckikIcons.ArrowBack, "返回")
        }
        Column(Modifier.weight(1f).padding(horizontal = NckikSpacing.xs)) {
            Text(title, style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) Text(subtitle, color = tokens.ctl, style = MaterialTheme.typography.bodyMedium,
                maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        trailing?.invoke(this)
        if (onDismiss != null) IconButton(onClick = onDismiss, modifier = Modifier.size(48.dp)) {
            Icon(NckikIcons.Close, "关闭")
        }
    }
}

// 系统省电、旧系统或厂商停用跨窗口模糊时，增加底色遮盖，避免背后文字透出。
internal fun panelFill(fill: Color, blurred: Boolean, dark: Boolean): Color {
    if (blurred) return fill
    val floor = if (dark) .92f else .95f
    return if (fill.alpha >= floor) fill else fill.copy(alpha = floor)
}

@Composable
private fun glassWindowFill(level: GlassLevel): Color {
    val tokens = LocalNckikTheme.current
    val fill = tokens.fillFor(level)
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window
    val radius = glassSpec(level, tokens.isLiquidGlass).windowBlur(Build.VERSION.SDK_INT, tokens.lowMotion)
    if (Build.VERSION.SDK_INT < 31 || window == null || radius <= 0) {
        return panelFill(fill, false, tokens.isDark)
    }
    var blurred by remember(window, radius) { mutableStateOf(false) }
    DisposableEffect(window, radius) {
        val manager = window.windowManager
        var active = true
        fun clearBlur() {
            runCatching {
                window.clearFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
                window.attributes = window.attributes.apply { blurBehindRadius = 0 }
            }
        }
        // 透明窗口只需一次背后模糊，避免再给整块窗口背景叠加第二层。
        val listener = java.util.function.Consumer<Boolean> { enabled ->
            if (active) {
                blurred = enabled && runCatching {
                    window.addFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
                    window.attributes = window.attributes.apply { blurBehindRadius = radius }
                }.isSuccess
                if (!blurred) clearBlur()
            }
        }
        runCatching { manager.addCrossWindowBlurEnabledListener(listener) }
            .onFailure { clearBlur() }
        onDispose {
            active = false
            runCatching { manager.removeCrossWindowBlurEnabledListener(listener) }
            clearBlur()
        }
    }
    return panelFill(fill, blurred, tokens.isDark)
}

// 宽窗口用独立的居中页面，手机横屏仍沿用原来的底部面板。
@Composable
internal fun useTabletPage(): Boolean {
    val window = androidx.compose.ui.platform.LocalConfiguration.current
    return window.smallestScreenWidthDp >= 600 ||
        (window.screenWidthDp >= 840 && window.screenHeightDp >= 520)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GlassModalSheet(
    onDismissRequest: () -> Unit,
    sheetState: SheetState,
    handleDragOnly: Boolean = true,
    onHandleDismiss: (() -> Unit)? = null,
    tabletWidth: Dp = 720.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    val tokens = LocalNckikTheme.current
    if (useTabletPage()) {
        // 长列表在窗口内滚动，避免横屏下的末项被系统导航栏遮挡。
        val maxPageHeight = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp.dp * .88f
        Dialog(
            onDismissRequest = onDismissRequest,
            properties = DialogProperties(usePlatformDefaultWidth = false),
        ) {
            val window = (LocalView.current.parent as? DialogWindowProvider)?.window
            SideEffect { window?.setDimAmount(tokens.glassScrim.alpha) }
            val fill = glassWindowFill(GlassLevel.Elevated)
            CompositionLocalProvider(LocalContentColor provides tokens.fg, LocalGlassPanel provides tokens.isLiquidGlass,
                LocalLiquidBackdrop provides null) {
                Column(
                    Modifier.padding(horizontal = 24.dp, vertical = 16.dp)
                        .widthIn(max = tabletWidth).heightIn(max = maxPageHeight).fillMaxWidth()
                        .glassSurface(tokens.dialogShape, fill, level = GlassLevel.Elevated, backdrop = null)
                        .padding(vertical = NckikSpacing.sm),
                    content = content,
                )
            }
        }
        return
    }
    val shape = tokens.sheetTopShape
    val scope = rememberCoroutineScope()
    val offset = remember { Animatable(0f) }
    var height by remember { mutableIntStateOf(0) }
    var dragging by remember { mutableStateOf(false) }
    var dismissing by remember { mutableStateOf(false) }
    val handleDismiss by rememberUpdatedState(onHandleDismiss ?: onDismissRequest)
    // 仅在顶部居中手柄热区（160dp × 48dp）识别明确向下的拖曳，避开左右角按钮与横向/向上误触。
    val handle = if (!handleDragOnly) Modifier else Modifier.width(160.dp).height(48.dp)
        .pointerInput(tokens.lowMotion) {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                if (dismissing) return@awaitEachGesture
                val tracker = VelocityTracker()
                tracker.addPosition(down.uptimeMillis, Offset.Zero)
                var distance = Offset.Zero
                var position = 0f
                var released = false
                try {
                    while (true) {
                        // 在子节点处理点击前识别拖曳，系统取消或多指操作一律回弹。
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        val change = event.changes.singleOrNull() ?: break
                        if (change.id != down.id || change.isConsumed) break
                        // 手柄随面板移动，累加每帧的位移，避免把局部坐标的变化计入速度。
                        val delta = change.positionChange()
                        distance += delta
                        tracker.addPosition(change.uptimeMillis, distance)
                        if (!change.pressed) {
                            released = true
                            break
                        }
                        if (!dragging) {
                            if (shouldCancelSheetHandleDrag(distance.x, distance.y, viewConfiguration.touchSlop)) {
                                break
                            }
                            if (!shouldStartSheetHandleDrag(distance.x, distance.y, viewConfiguration.touchSlop)) continue
                            dragging = true
                            position = offset.value + distance.y
                        } else position += delta.y
                        change.consume()
                        position = position.coerceIn(0f, height.toFloat())
                        val target = position
                        scope.launch(start = CoroutineStart.UNDISPATCHED) { offset.snapTo(target) }
                    }
                } finally {
                    if (dragging) {
                        dragging = false
                        val velocity = tracker.calculateVelocity().y
                        dismissing = released && shouldDismissSheet(position, velocity, height.toFloat(), density)
                        scope.launch {
                            if (dismissing) {
                                if (!tokens.lowMotion) {
                                    val duration = ((height - position) * 1000 / maxOf(velocity, height * 4f))
                                    offset.animateTo(height.toFloat(), tween(duration.toInt().coerceIn(90, 220)))
                                }
                                handleDismiss()
                                // 若父级拦截关闭（如传输中保护或返回上一级），及时恢复面板位置，避免停留在屏外锁死。
                                kotlinx.coroutines.delay(60)
                                dismissing = false
                                if (tokens.lowMotion) offset.snapTo(0f)
                                else offset.animateTo(0f, spring(dampingRatio = .9f, stiffness = 520f))
                            } else if (tokens.lowMotion) offset.snapTo(0f)
                            else offset.animateTo(0f, spring(dampingRatio = .9f, stiffness = 520f))
                        }
                    }
                }
            }
        }
    val blockSheetScroll = remember {
        object : NestedScrollConnection {
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset =
                Offset(0f, available.y)

            override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity =
                Velocity(0f, available.y)
        }
    }
    // 覆盖整张抽屉（含底部导航栏安全区、滑块/横滑外溢及顶部两侧角落），在超过 touchSlop 后
    // 吸收所有未被子控件消费的拖拽事件，彻底阻断 Material3 ModalBottomSheet 自带的整页下拉误关，
    // 同时不影响小于 touchSlop 的正常点击。
    val blockSheetDrag = if (!handleDragOnly) Modifier else Modifier
        .nestedScroll(blockSheetScroll)
        .pointerInput(Unit) {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Main)
                var dragged = false
                var multiTouch = false
                var activeId = down.id
                var total = Offset.Zero
                val slop = viewConfiguration.touchSlop
                while (true) {
                    val event = awaitPointerEvent(PointerEventPass.Main)
                    if (event.changes.none { it.pressed }) break
                    if (event.changes.size > 1) multiTouch = true
                    val primary = event.changes.firstOrNull { it.id == activeId && it.pressed }
                    if (primary == null) {
                        // 首指抬起后若仍有其他手指停留，锁定为多指接替并阻断后续整页拖曳。
                        multiTouch = true
                        event.changes.firstOrNull { it.pressed }?.let { activeId = it.id }
                    } else if (!dragged) {
                        total += primary.positionChange()
                        if (total.getDistance() > slop) dragged = true
                    }
                    if (dragged || multiTouch) {
                        event.changes.forEach { change ->
                            if (change.pressed && !change.isConsumed && change.positionChange() != Offset.Zero) {
                                change.consume()
                            }
                        }
                    }
                }
            }
        }
    ModalBottomSheet(
        onDismissRequest = onDismissRequest,
        sheetState = sheetState,
        shape = shape,
        containerColor = Color.Transparent,
        contentColor = tokens.fg,
        scrimColor = tokens.glassScrim,
        dragHandle = null,
        contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
    ) {
        val sheetFill = glassWindowFill(GlassLevel.Sheet)
        // 让玻璃延伸至导航栏下方，仅对内容应用安全边距。
        Column(
            Modifier.fillMaxWidth().then(
                if (handleDragOnly) Modifier.onSizeChanged { height = it.height }
                    .graphicsLayer { translationY = offset.value } else Modifier,
            ).then(blockSheetDrag)
                .glassSurface(shape, sheetFill, level = GlassLevel.Sheet, backdrop = null)
                .windowInsetsPadding(BottomSheetDefaults.windowInsets),
        ) {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                Box(
                    Modifier.then(handle),
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        Modifier.height(48.dp).clickable(enabled = !dragging && !dismissing, onClickLabel = "收起面板") {
                            scope.launch {
                                sheetState.hide()
                                if (!sheetState.isVisible) handleDismiss()
                            }
                        }.padding(horizontal = if (handleDragOnly) NckikSpacing.xs else NckikSpacing.page),
                        contentAlignment = Alignment.Center,
                    ) {
                        Spacer(Modifier.size(36.dp, 4.dp).graphicsLayer { scaleX = if (dragging) 1.17f else 1f }
                            .background(tokens.fg.copy(alpha = if (dragging) .44f else .26f), CircleShape))
                    }
                }
            }
            CompositionLocalProvider(LocalGlassPanel provides tokens.isLiquidGlass, LocalLiquidBackdrop provides null) {
                content()
            }
        }
    }
}

@Composable
internal fun GlassDialog(
    onDismissRequest: () -> Unit,
    properties: DialogProperties = DialogProperties(),
    content: @Composable ColumnScope.() -> Unit,
) {
    com.nckik.music.ui.theme.GlassRegion("popup") {
        val tokens = LocalNckikTheme.current
        Dialog(onDismissRequest = onDismissRequest, properties = properties) {
            val dialogFill = glassWindowFill(GlassLevel.Elevated)
            val window = (LocalView.current.parent as? DialogWindowProvider)?.window
            SideEffect { window?.setDimAmount(tokens.glassScrim.alpha) }
            CompositionLocalProvider(LocalContentColor provides tokens.fg, LocalLiquidBackdrop provides null, LocalGlassPanel provides tokens.isLiquidGlass) {
                Column(
                    Modifier.fillMaxWidth().glassSurface(
                        tokens.dialogShape, dialogFill, level = GlassLevel.Elevated,
                    ),
                    content = content,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun GlassDialog(
    onDismissRequest: () -> Unit,
    title: @Composable () -> Unit,
    text: @Composable () -> Unit,
    confirmButton: @Composable () -> Unit,
    dismissButton: (@Composable () -> Unit)? = null,
) {
    GlassDialog(onDismissRequest) {
        Column(Modifier.fillMaxWidth().padding(start = NckikSpacing.page, end = NckikSpacing.page,
            top = NckikSpacing.section, bottom = NckikSpacing.sm),
            verticalArrangement = Arrangement.spacedBy(NckikSpacing.sm)) {
            ProvideTextStyle(MaterialTheme.typography.titleLarge, title)
            Box(Modifier.weight(1f, fill = false)) {
                ProvideTextStyle(MaterialTheme.typography.bodyMedium, text)
            }
            GlassDivider()
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs, Alignment.End)) {
                dismissButton?.invoke()
                confirmButton()
            }
        }
    }
}

@Composable
internal fun GlassDropdownMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    com.nckik.music.ui.theme.GlassRegion("popup") {
        val tokens = LocalNckikTheme.current
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = onDismissRequest,
            modifier = Modifier.glassSurface(
                tokens.controlShape, panelFill(tokens.glassElevated, false, tokens.isDark),
                level = GlassLevel.Elevated, backdrop = null,
            ),
            shape = tokens.controlShape,
            containerColor = Color.Transparent,
            shadowElevation = 0.dp,
            tonalElevation = 0.dp,
            content = content,
        )
    }
}

@Composable
internal fun GlassDropdownMenuItem(label: String, onClick: () -> Unit) {
    val tokens = LocalNckikTheme.current
    DropdownMenuItem(
        text = { Text(label) },
        onClick = onClick,
        modifier = Modifier.padding(horizontal = NckikSpacing.xxs).clip(tokens.concentricShape(tokens.controlRadiusDp, NckikSpacing.xxs)),
        colors = MenuDefaults.itemColors(textColor = tokens.fg),
    )
}

@Composable
internal fun GlassCard(
    modifier: Modifier = Modifier,
    fill: Color = LocalNckikTheme.current.glassCard,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = LocalNckikTheme.current.cardShape
    Column(modifier.fillMaxWidth().glassSurface(shape, fill), content = content)
}

@Composable
internal fun GlassDivider(modifier: Modifier = Modifier) {
    Spacer(modifier.fillMaxWidth().height(.8.dp).background(LocalNckikTheme.current.fg.copy(alpha = .08f)))
}

@Composable
internal fun GlassSection(
    title: String,
    subtitle: String? = null,
    expanded: Boolean = true,
    onToggle: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val tokens = LocalNckikTheme.current
    GlassCard {
        Row(
            Modifier.fillMaxWidth().then(if (onToggle != null) Modifier.clickable(onClick = onToggle) else Modifier)
                .padding(horizontal = NckikSpacing.md, vertical = NckikSpacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(NckikSpacing.xxs)) {
                Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                if (subtitle != null) Text(subtitle, color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
            }
            if (onToggle != null) {
                Text(if (expanded) "收起" else "展开", color = tokens.acInk, style = MaterialTheme.typography.labelLarge)
            }
        }
        if (expanded) {
            GlassDivider(Modifier.padding(horizontal = NckikSpacing.md))
            Column(Modifier.padding(horizontal = NckikSpacing.md, vertical = NckikSpacing.sm),
                verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs), content = content)
        }
    }
}

@Composable
internal fun Modifier.glassOption(selected: Boolean, interactionSource: InteractionSource? = null): Modifier {
    val tokens = LocalNckikTheme.current
    val fill by animateColorAsState(
        if (selected) tokens.acInk.copy(alpha = if (tokens.isDark) .23f else .14f) else tokens.glassCard,
        animationSpec = if (tokens.lowMotion) snap() else tween(NckikMotion.SelectionDurationMs),
        label = "玻璃选项底色",
    )
    return heightIn(min = 48.dp).interactiveGlass(tokens.controlShape, interactionSource)
        .glassSurface(tokens.controlShape, fill, level = GlassLevel.Control)
        .then(if (selected) Modifier.border(.75.dp, tokens.acInk.copy(alpha = .40f), tokens.controlShape) else Modifier)
}

@Composable
internal fun GlassOption(
    label: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val source = remember { MutableInteractionSource() }
    Box(
        modifier.glassOption(selected, source)
            .selectable(selected, source, indication = null, role = Role.RadioButton, onClick = onClick)
            .padding(NckikSpacing.xs),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center,
            color = if (selected) tokens.fg else tokens.ctl,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun <T> GlassChoiceRow(
    title: String,
    current: T,
    options: List<Pair<T, String>>,
    columns: Int = options.size,
    onSelect: (T) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
        Text(title, style = MaterialTheme.typography.titleSmall)
        FlowRow(
            Modifier.fillMaxWidth().selectableGroup(),
            maxItemsInEachRow = columns,
            horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
            verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
        ) {
            options.forEach { (value, label) ->
                GlassOption(label, current == value, Modifier.weight(1f)) { onSelect(value) }
            }
        }
    }
}

@Composable
internal fun GlassTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    singleLine: Boolean = true,
    isError: Boolean = false,
    placeholder: (@Composable () -> Unit)? = null,
    trailingIcon: (@Composable () -> Unit)? = null,
    supportingText: (@Composable () -> Unit)? = null,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    shape: Shape = LocalNckikTheme.current.controlShape,
    visualTransformation: VisualTransformation = VisualTransformation.None,
) {
    val tokens = LocalNckikTheme.current
    OutlinedTextField(
        value = value, onValueChange = onValueChange, modifier = modifier, enabled = enabled,
        singleLine = singleLine, label = label, placeholder = placeholder, trailingIcon = trailingIcon,
        isError = isError, supportingText = supportingText, keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions, shape = shape, visualTransformation = visualTransformation,
        colors = OutlinedTextFieldDefaults.colors(
            focusedContainerColor = tokens.glassCardStrong,
            unfocusedContainerColor = tokens.glassCard,
            focusedBorderColor = tokens.acInk.copy(alpha = .75f),
            unfocusedBorderColor = tokens.fg.copy(alpha = .14f),
            cursorColor = tokens.acInk,
        ),
    )
}

@Composable
internal fun GlassButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val source = remember { MutableInteractionSource() }
    Button(
        onClick = onClick, enabled = enabled, shape = tokens.controlShape, interactionSource = source,
        modifier = modifier.heightIn(min = 48.dp).interactiveGlass(tokens.controlShape, source, enabled)
            .glassSurface(tokens.controlShape, if (enabled) tokens.acInk.copy(alpha = .92f) else Color.Transparent,
                level = GlassLevel.Control),
        elevation = null,
        colors = ButtonDefaults.buttonColors(containerColor = Color.Transparent, contentColor = tokens.base),
        content = content,
    )
}

@Composable
internal fun GlassOutlinedButton(
    onClick: () -> Unit,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val source = remember { MutableInteractionSource() }
    OutlinedButton(
        onClick = onClick, enabled = enabled, shape = tokens.controlShape, interactionSource = source,
        modifier = Modifier.heightIn(min = 48.dp).interactiveGlass(tokens.controlShape, source, enabled)
            .glassSurface(tokens.controlShape, level = GlassLevel.Control),
        colors = ButtonDefaults.outlinedButtonColors(containerColor = Color.Transparent),
        border = BorderStroke(.75.dp, tokens.acInk.copy(alpha = if (enabled) .40f else .16f)),
        content = content,
    )
}

@Composable
internal fun GlassTextButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit,
) {
    TextButton(onClick = onClick, modifier = modifier.heightIn(min = 48.dp), enabled = enabled,
        shape = LocalNckikTheme.current.controlShape, content = content)
}

@Composable
internal fun GlassSwitch(checked: Boolean, onCheckedChange: (Boolean) -> Unit, modifier: Modifier = Modifier) {
    val tokens = LocalNckikTheme.current
    val track by animateColorAsState(
        if (checked) tokens.acInk else tokens.glassCardStrong,
        animationSpec = if (tokens.lowMotion) snap() else tween(NckikMotion.SelectionDurationMs),
        label = "开关轨道",
    )
    Box(contentAlignment = Alignment.Center) {
        Spacer(Modifier.size(52.dp, 32.dp).glassSurface(tokens.capsuleShape, track, level = GlassLevel.Control))
        // 保留系统开关的滑动、点击及无障碍语义。
        Switch(
            checked = checked, onCheckedChange = onCheckedChange, modifier = modifier,
            thumbContent = {
                Spacer(Modifier.size(24.dp).glassSurface(CircleShape, if (checked) tokens.base else tokens.ctl))
            },
            colors = SwitchDefaults.colors(
                checkedTrackColor = Color.Transparent,
                uncheckedTrackColor = Color.Transparent,
                checkedBorderColor = Color.Transparent,
                uncheckedBorderColor = Color.Transparent,
                checkedThumbColor = Color.Transparent,
                uncheckedThumbColor = Color.Transparent,
            ),
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GlassSlider(
    value: Float,
    onValueChange: (Float) -> Unit,
    onValueChangeFinished: () -> Unit,
    valueRange: ClosedFloatingPointRange<Float>,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    steps: Int = 0,
) {
    val tokens = LocalNckikTheme.current
    val source = remember { MutableInteractionSource() }
    val dragging by source.collectIsDraggedAsState()
    val thickness by animateDpAsState(
        if (dragging) 8.dp else 6.dp,
        animationSpec = if (tokens.lowMotion) snap() else tween(NckikMotion.PressDurationMs),
        label = "滑块轨道",
    )
    val accent = tokens.acInk.copy(alpha = if (enabled) 1f else .38f)
    Slider(
        value = value, onValueChange = onValueChange, modifier = modifier.heightIn(min = 48.dp),
        enabled = enabled, interactionSource = source,
        onValueChangeFinished = onValueChangeFinished, steps = steps, valueRange = valueRange,
        thumb = {
            Spacer(Modifier.size(22.dp).glassSurface(CircleShape, accent, level = GlassLevel.Control))
        },
        track = { state ->
            val span = valueRange.endInclusive - valueRange.start
            val fraction = if (span > 0f) ((state.value - valueRange.start) / span).coerceIn(0f, 1f) else 0f
            Box(Modifier.fillMaxWidth().height(thickness).background(tokens.fg.copy(alpha = .14f), tokens.capsuleShape)) {
                Spacer(Modifier.fillMaxWidth(fraction).height(thickness).background(accent, tokens.capsuleShape))
            }
        },
    )
}
