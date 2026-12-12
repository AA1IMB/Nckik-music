package com.nckik.music.ui.components

import android.os.Build
import android.view.WindowManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectVerticalDragGestures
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
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikUiTokens
import kotlin.math.abs
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

private val NckikUiTokens.edge: Brush
    get() = Brush.verticalGradient(listOf(glassBorderTop, glassBorderBottom))

private fun NckikUiTokens.surfaceFill(color: Color): Color {
    if (!lowMotion || isLiquidGlass) return color
    val extra = if (color == glassSheet) .12f else .035f
    return color.copy(alpha = (color.alpha + extra).coerceAtMost(1f))
}

@Composable
internal fun Modifier.glassSurface(
    shape: Shape,
    fill: Color,
    borderWidth: Dp = .8.dp,
    elevated: Boolean = false,
    backdrop: LiquidBackdrop? = LocalLiquidBackdrop.current,
    refractionHeight: Dp = 14.dp,
    refractionAmount: Dp = 10.dp,
    chromaticAberration: Float = .65f,
): Modifier {
    val tokens = LocalNckikTheme.current
    if (tokens.isLiquidGlass) {
        return liquidSurface(shape, fill, borderWidth, elevated, backdrop,
            refractionHeight, refractionAmount, chromaticAberration)
    }
    val highlight = tokens.glassBorderTop.copy(alpha = tokens.glassBorderTop.alpha * if (elevated) .23f else .13f)
    return clip(shape)
        .background(tokens.surfaceFill(fill))
        .background(Brush.verticalGradient(0f to highlight, .62f to Color.Transparent))
        .border(borderWidth, tokens.edge, shape)
}

@Composable
internal fun ApplyDialogWindowBlur(blurRadiusPx: Int) {
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window ?: return
    val lowMotion = LocalNckikTheme.current.lowMotion
    if (Build.VERSION.SDK_INT < 31) return
    DisposableEffect(window, lowMotion, blurRadiusPx) {
        fun clearBlur() {
            runCatching {
                window.clearFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
                window.attributes = window.attributes.apply { blurBehindRadius = 0 }
                window.setBackgroundBlurRadius(0)
            }
        }
        if (lowMotion) clearBlur() else {
            runCatching {
                window.addFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
                val attrs = window.attributes
                attrs.blurBehindRadius = blurRadiusPx
                window.attributes = attrs
                window.setBackgroundBlurRadius(minOf(36, blurRadiusPx))
            }.onFailure { clearBlur() }
        }
        onDispose { clearBlur() }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GlassModalSheet(
    onDismissRequest: () -> Unit,
    sheetState: SheetState,
    handleDragOnly: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val shape = RoundedCornerShape(topStart = tokens.sheetRadiusDp, topEnd = tokens.sheetRadiusDp)
    val scope = rememberCoroutineScope()
    val offset = remember { Animatable(0f) }
    var height by remember { mutableIntStateOf(0) }
    var dragging by remember { mutableStateOf(false) }
    var dismissing by remember { mutableStateOf(false) }
    val dismiss by rememberUpdatedState(onDismissRequest)
    val handle = if (!handleDragOnly) Modifier else Modifier.fillMaxWidth().height(48.dp)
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
                            if (distance.getDistance() <= viewConfiguration.touchSlop) continue
                            if (abs(distance.x) > abs(distance.y)) {
                                change.consume()
                                break
                            }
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
                                dismiss()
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
        ApplyDialogWindowBlur(if (tokens.isLiquidGlass) 30 else 52)
        // 让玻璃延伸至导航栏下方，仅对内容应用安全边距。
        Column(
            Modifier.fillMaxWidth().then(
                if (handleDragOnly) Modifier.onSizeChanged { height = it.height }
                    .graphicsLayer { translationY = offset.value } else Modifier,
            ).glassSurface(shape, tokens.glassSheet, elevated = true, backdrop = null)
                .windowInsetsPadding(BottomSheetDefaults.windowInsets),
        ) {
            Box(
                Modifier.align(Alignment.CenterHorizontally).then(handle),
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    Modifier.clickable(enabled = !dragging && !dismissing, onClickLabel = "收起面板") {
                        scope.launch {
                            sheetState.hide()
                            if (!sheetState.isVisible) dismiss()
                        }
                    }.padding(horizontal = if (handleDragOnly) 8.dp else 20.dp, vertical = 14.dp),
                ) {
                    Spacer(Modifier.size(36.dp, 4.dp).graphicsLayer { scaleX = if (dragging) 1.17f else 1f }
                        .background(tokens.fg.copy(alpha = if (dragging) .44f else .26f), CircleShape))
                }
            }
            if (handleDragOnly) {
                // 拦截内容区的剩余嵌套滚动与非滚动区域垂直拖曳，使整页下滑关闭仅在顶部小灰条区域生效。
                Column(
                    Modifier.fillMaxWidth()
                        .nestedScroll(blockSheetScroll)
                        .pointerInput(Unit) { detectVerticalDragGestures { _, _ -> } },
                    content = content,
                )
            } else {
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
    val tokens = LocalNckikTheme.current
    Dialog(onDismissRequest = onDismissRequest, properties = properties) {
        ApplyDialogWindowBlur(if (tokens.isLiquidGlass) 28 else 44)
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        SideEffect { window?.setDimAmount(tokens.glassScrim.alpha) }
        CompositionLocalProvider(LocalContentColor provides tokens.fg, LocalLiquidBackdrop provides null) {
            Column(
                Modifier.fillMaxWidth().glassSurface(
                    RoundedCornerShape(tokens.sheetRadiusDp), tokens.glassSheet, elevated = true,
                ),
                content = content,
            )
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
        Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 22.dp, bottom = 12.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            ProvideTextStyle(MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold), title)
            Box(Modifier.weight(1f, fill = false)) {
                ProvideTextStyle(MaterialTheme.typography.bodyMedium, text)
            }
            GlassDivider()
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End)) {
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
    val tokens = LocalNckikTheme.current
    val shape = RoundedCornerShape(tokens.controlRadiusDp)
    val liquid = tokens.isLiquidGlass
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismissRequest,
        modifier = if (liquid) Modifier.glassSurface(
            shape, tokens.panel.copy(alpha = if (tokens.lowMotion) .94f else .84f), elevated = true, backdrop = null,
        ) else Modifier,
        shape = shape,
        containerColor = if (liquid) Color.Transparent else tokens.panel.copy(alpha = if (tokens.lowMotion) 1f else .96f),
        border = if (liquid) null else BorderStroke(1.dp, tokens.edge),
        shadowElevation = 0.dp,
        tonalElevation = 0.dp,
        content = content,
    )
}

@Composable
internal fun GlassDropdownMenuItem(label: String, onClick: () -> Unit) {
    val tokens = LocalNckikTheme.current
    DropdownMenuItem(
        text = { Text(label) },
        onClick = onClick,
        modifier = Modifier.padding(horizontal = 4.dp).clip(RoundedCornerShape(tokens.thumbRadiusDp)),
        colors = MenuDefaults.itemColors(textColor = tokens.fg),
    )
}

@Composable
internal fun GlassCard(
    modifier: Modifier = Modifier,
    fill: Color = LocalNckikTheme.current.glassCard,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = RoundedCornerShape(LocalNckikTheme.current.cardRadiusDp)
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
                .padding(horizontal = 16.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                if (subtitle != null) Text(subtitle, color = tokens.ctl, style = MaterialTheme.typography.bodySmall)
            }
            if (onToggle != null) {
                Text(if (expanded) "收起" else "展开", color = tokens.acInk, style = MaterialTheme.typography.labelLarge)
            }
        }
        if (expanded) {
            GlassDivider(Modifier.padding(horizontal = 16.dp))
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
        }
    }
}

@Composable
internal fun Modifier.glassOption(selected: Boolean): Modifier {
    val tokens = LocalNckikTheme.current
    val shape = RoundedCornerShape(tokens.controlRadiusDp)
    return if (selected && tokens.isLiquidGlass) {
        glassSurface(shape, tokens.acInk.copy(alpha = .18f), borderWidth = 1.dp)
    } else if (selected) {
        glassSurface(shape, tokens.acInk.copy(alpha = .13f))
            .border(1.dp, tokens.acInk.copy(alpha = .45f), shape)
    } else glassSurface(shape, tokens.glassCard)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun GlassChoiceRow(
    title: String,
    current: String,
    options: List<Pair<String, String>>,
    columns: Int = options.size,
    onSelect: (String) -> Unit,
) {
    val tokens = LocalNckikTheme.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall)
        FlowRow(
            Modifier.fillMaxWidth().selectableGroup(),
            maxItemsInEachRow = columns,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            options.forEach { (value, label) ->
                val selected = current == value
                Box(
                    Modifier.weight(1f).glassOption(selected)
                        .selectable(selected, role = Role.RadioButton, onClick = { onSelect(value) })
                        .heightIn(min = 40.dp).padding(horizontal = 6.dp, vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(label, style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center,
                        color = if (selected) tokens.acInk else tokens.fg,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
                }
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
    shape: Shape = RoundedCornerShape(LocalNckikTheme.current.controlRadiusDp),
) {
    val tokens = LocalNckikTheme.current
    OutlinedTextField(
        value = value, onValueChange = onValueChange, modifier = modifier, enabled = enabled,
        singleLine = singleLine, label = label, placeholder = placeholder, trailingIcon = trailingIcon,
        isError = isError, supportingText = supportingText, keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions, shape = shape,
        colors = OutlinedTextFieldDefaults.colors(
            focusedContainerColor = tokens.surfaceFill(tokens.glassCardStrong),
            unfocusedContainerColor = tokens.surfaceFill(tokens.glassCard),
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
    val shape = RoundedCornerShape(tokens.controlRadiusDp)
    val liquid = tokens.isLiquidGlass
    Button(onClick = onClick, modifier = if (liquid) modifier.glassSurface(
        shape, if (enabled) tokens.acInk.copy(alpha = .88f) else Color.Transparent, elevated = enabled,
    ) else modifier, enabled = enabled, shape = shape,
        elevation = null,
        colors = ButtonDefaults.buttonColors(
            containerColor = if (liquid) Color.Transparent else tokens.surfaceFill(tokens.acInk.copy(alpha = .94f)),
            contentColor = tokens.base), border = if (liquid) null else BorderStroke(.8.dp, tokens.edge), content = content)
}

@Composable
internal fun GlassOutlinedButton(
    onClick: () -> Unit,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val shape = RoundedCornerShape(tokens.controlRadiusDp)
    val liquid = tokens.isLiquidGlass
    OutlinedButton(onClick = onClick, enabled = enabled, shape = shape,
        modifier = if (liquid) Modifier.glassSurface(shape, tokens.glassCard) else Modifier,
        colors = ButtonDefaults.outlinedButtonColors(
            containerColor = if (liquid) Color.Transparent else tokens.surfaceFill(tokens.glassCard)),
        border = if (liquid) null else BorderStroke(.8.dp, tokens.acInk.copy(alpha = .45f)), content = content)
}

@Composable
internal fun GlassTextButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit,
) {
    TextButton(onClick = onClick, modifier = modifier, enabled = enabled,
        shape = RoundedCornerShape(LocalNckikTheme.current.controlRadiusDp), content = content)
}

@Composable
internal fun GlassSwitch(checked: Boolean, onCheckedChange: (Boolean) -> Unit, modifier: Modifier = Modifier) {
    val tokens = LocalNckikTheme.current
    Box(contentAlignment = Alignment.Center) {
        // 保留系统开关的滑动、点击及无障碍语义。
        Spacer(
            Modifier.size(52.dp, 32.dp).glassSurface(
                RoundedCornerShape(tokens.controlRadiusDp),
                if (checked) tokens.acInk else tokens.glassCardStrong,
            ),
        )
        Switch(
            checked = checked, onCheckedChange = onCheckedChange, modifier = modifier,
            thumbContent = if (tokens.isLiquidGlass) {
                { Spacer(Modifier.size(24.dp).glassSurface(CircleShape,
                    if (checked) tokens.base else tokens.ctl, borderWidth = 1.2.dp)) }
            } else null,
            colors = SwitchDefaults.colors(
                checkedTrackColor = Color.Transparent,
                uncheckedTrackColor = Color.Transparent,
                checkedBorderColor = Color.Transparent,
                uncheckedBorderColor = Color.Transparent,
                checkedThumbColor = if (tokens.isLiquidGlass) Color.Transparent else tokens.base,
                uncheckedThumbColor = if (tokens.isLiquidGlass) Color.Transparent else tokens.ctl,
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
    val shape = RoundedCornerShape(tokens.controlRadiusDp)
    val accent = tokens.acInk.copy(alpha = if (enabled) 1f else .38f)
    Slider(
        value = value, onValueChange = onValueChange, modifier = modifier, enabled = enabled,
        onValueChangeFinished = onValueChangeFinished, steps = steps, valueRange = valueRange,
        thumb = {
            val thumb = if (tokens.isLiquidGlass) Modifier.size(20.dp).glassSurface(CircleShape, accent, 1.2.dp, true)
                else Modifier.size(18.dp).glassSurface(shape, accent, elevated = true)
            Spacer(thumb)
        },
        track = { state ->
            val fraction = (state.value - valueRange.start) / (valueRange.endInclusive - valueRange.start)
            Box(Modifier.fillMaxWidth().height(6.dp).clip(shape).background(tokens.fg.copy(alpha = .12f))) {
                Spacer(Modifier.fillMaxWidth(fraction.coerceIn(0f, 1f)).height(6.dp).background(accent, shape))
            }
        },
    )
}
