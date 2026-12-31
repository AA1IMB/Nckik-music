package com.nckik.music.ui.sheets

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.Image
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewOutlineProvider
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BinaryBitmap
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import com.nckik.music.data.LanTransferClient
import com.nckik.music.ui.LanPreview
import com.nckik.music.ui.LanTransferUiState
import com.nckik.music.ui.components.GlassButton
import com.nckik.music.ui.components.GlassModalSheet
import com.nckik.music.ui.components.GlassSheetHeader
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.components.GlassTextField
import com.nckik.music.ui.theme.LocalNckikTheme
import com.nckik.music.ui.theme.NckikSpacing
import java.util.concurrent.atomic.AtomicBoolean

@Composable
@OptIn(ExperimentalMaterial3Api::class)
fun LanTransferSheet(
    model: com.nckik.music.ui.MainViewModel,
    settings: com.nckik.music.data.AppSettingsState,
    state: LanTransferUiState,
    onConnect: (String) -> Unit,
    onImport: () -> Unit,
    onUpload: () -> Unit,
    onDismiss: () -> Unit,
) {
    val tokens = LocalNckikTheme.current
    val canDismiss = !state.committing
    val preview = state.preview
    val dismissAllowed by rememberUpdatedState(canDismiss)
    val sheetState = rememberModalBottomSheetState(
        skipPartiallyExpanded = true,
        confirmValueChange = { it != SheetValue.Hidden || dismissAllowed },
    )
    GlassModalSheet(
        handleDragOnly = true,
        onDismissRequest = { if (canDismiss) onDismiss() },
        sheetState = sheetState,
    ) {
        val title = when {
            state.result != null -> "传输完成"
            preview != null -> "预览确认"
            else -> "设备互联"
        }
        GlassSheetHeader(title, onDismiss = onDismiss.takeIf { canDismiss })
        var viewportHeight by remember { mutableIntStateOf(0) }
        Column(
            Modifier.fillMaxWidth().onSizeChanged { viewportHeight = it.height }.verticalScroll(rememberScrollState())
                .padding(horizontal = NckikSpacing.page).padding(bottom = NckikSpacing.section),
            verticalArrangement = Arrangement.spacedBy(NckikSpacing.sm),
        ) {
            when {
                state.result != null -> {
                    Text(state.result)
                    GlassButton(onClick = onDismiss) { Text("完成") }
                }
                preview != null -> {
                    val enabled = state.busyMessage == null
                    when (preview) {
                        is LanPreview.Download -> {
                            Text("电脑端发送的${preview.kind.label}", style = MaterialTheme.typography.titleMedium)
                            Text(preview.summary)
                            GlassButton(onClick = onImport, enabled = enabled) { Text("确认导入") }
                        }
                        is LanPreview.Upload -> {
                            Text("电脑端正在等待接收${preview.kind.label}。发送后请在电脑端确认导入。")
                            GlassButton(onClick = onUpload, enabled = enabled) {
                                Text("发送本机${preview.kind.label}到电脑")
                            }
                        }
                    }
                }
                else -> LanLinkPanel(model, settings, state.busyMessage == null) {
                    LanScannerInput(state.busyMessage == null, viewportHeight, onConnect)
                }
            }
            state.busyMessage?.let {
                LinearProgressIndicator(Modifier.fillMaxWidth().clip(tokens.controlShape))
                Text(it, color = tokens.ctl)
            }
            state.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (state.result == null) {
                GlassTextButton(onClick = onDismiss, enabled = canDismiss, modifier = Modifier.align(Alignment.End)) {
                    Text("取消")
                }
            }
        }
    }
}

@Composable
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
private fun LanScannerInput(enabled: Boolean, viewportHeight: Int, onConnect: (String) -> Unit) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val tokens = LocalNckikTheme.current
    val focus = LocalFocusManager.current
    val hasCamera = remember(context) { context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA) }
    fun hasPermission() = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
        PackageManager.PERMISSION_GRANTED

    var granted by remember(context) { mutableStateOf(hasPermission()) }
    var asked by rememberSaveable { mutableStateOf(false) }
    var resumed by remember(lifecycle) { mutableStateOf(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    var cameraError by remember { mutableStateOf<String?>(null) }
    var scanPaused by remember { mutableStateOf(false) }
    // 链接含单次传输令牌，只保留在当前面板的内存中。
    var link by remember { mutableStateOf("") }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it }
    DisposableEffect(lifecycle, context) {
        val observer = LifecycleEventObserver { _, _ ->
            resumed = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            if (resumed) granted = hasPermission()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(hasCamera, granted, asked, resumed) {
        if (hasCamera && resumed && !granted && !asked) {
            asked = true
            permission.launch(Manifest.permission.CAMERA)
        }
    }

    var pending by remember { mutableStateOf<String?>(null) }
    pending?.let { raw ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { pending = null },
            title = { Text("记住这台电脑？") },
            text = { Text("请确认这是你电脑上的配对码。以后打开应用时，手机会在同一局域网内自动连接这台电脑。") },
            confirmButton = { GlassTextButton(onClick = { pending = null; onConnect(raw) }) { Text("配对并记住") } },
            dismissButton = { GlassTextButton(onClick = { pending = null }) { Text("取消") } },
        )
    }

    fun connect(rawUrl: String) {
        focus.clearFocus()
        link = ""
        if (rawUrl.trim().startsWith("https://")) pending = rawUrl else onConnect(rawUrl)
    }

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(NckikSpacing.xs)) {
        if (hasCamera && granted) {
            if (enabled) {
                val finder = remember { BringIntoViewRequester() }
                val side = with(LocalDensity.current) {
                    if (viewportHeight > 0) minOf(240.dp, viewportHeight.toDp()) else 240.dp
                }
                Box(
                    Modifier.align(Alignment.CenterHorizontally).widthIn(max = side)
                        .bringIntoViewRequester(finder)
                        .fillMaxWidth().aspectRatio(1f).clip(tokens.cardShape).background(Color.Black),
                    contentAlignment = Alignment.Center,
                ) {
                    if (resumed && cameraError == null && !scanPaused) {
                        // 只在开始扫码或可见高度变化时滚动，保留用户随后手动滚动的位置。
                        LaunchedEffect(viewportHeight) {
                            if (viewportHeight > 0) finder.bringIntoView()
                        }
                        QrCameraPreview(
                            onScan = {
                                scanPaused = true
                                connect(it)
                            },
                            onError = { cameraError = it },
                            modifier = Modifier.fillMaxSize(),
                        )
                        ViewfinderGuides(Modifier.fillMaxSize())
                    }
                    if (cameraError != null || scanPaused) {
                        GlassTextButton(onClick = {
                            cameraError = null
                            scanPaused = false
                        }) { Text("重新扫码", color = Color.White) }
                    }
                }
                Text(
                    cameraError ?: if (scanPaused) "可重新扫码或粘贴链接重试。" else "对准电脑上的二维码",
                    color = tokens.ctl,
                )
            }
        } else {
            Text(
                if (hasCamera) "扫码需要相机权限，也可以粘贴电脑上的链接。"
                else "此设备没有后置相机，可粘贴电脑端的链接。",
                color = tokens.ctl,
            )
            if (hasCamera && enabled) {
                GlassTextButton(onClick = { permission.launch(Manifest.permission.CAMERA) }) { Text("允许使用相机") }
            }
        }
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(NckikSpacing.xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            GlassTextField(
                value = link,
                onValueChange = { link = it },
                label = { Text("或粘贴局域网链接") },
                enabled = enabled,
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { if (enabled && link.isNotBlank()) connect(link) }),
                modifier = Modifier.weight(1f),
            )
            GlassButton(onClick = { connect(link) }, enabled = enabled && link.isNotBlank()) { Text("连接") }
        }
    }
}

@Composable
private fun ViewfinderGuides(modifier: Modifier) {
    Canvas(modifier) {
        val inset = 22.dp.toPx()
        val length = 18.dp.toPx()
        val stroke = 2.dp.toPx()
        for (xDirection in listOf(1, -1)) {
            for (yDirection in listOf(1, -1)) {
                val x = if (xDirection == 1) inset else size.width - inset
                val y = if (yDirection == 1) inset else size.height - inset
                val corner = Offset(x, y)
                val color = Color.White.copy(alpha = .8f)
                drawLine(color, corner, Offset(x + xDirection * length, y), stroke, StrokeCap.Round)
                drawLine(color, corner, Offset(x, y + yDirection * length), stroke, StrokeCap.Round)
            }
        }
    }
}

@Composable
private fun QrCameraPreview(onScan: (String) -> Unit, onError: (String) -> Unit, modifier: Modifier) {
    val context = LocalContext.current
    val scan by rememberUpdatedState(onScan)
    val error by rememberUpdatedState(onError)
    val tokens = LocalNckikTheme.current
    val radius = with(LocalDensity.current) { tokens.cardRadiusDp.toPx() }
    val preview = remember(context) { TextureView(context).apply { clipToOutline = true } }
    val outlineProvider = remember(radius) {
        object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
                outline.setRoundRect(0, 0, view.width, view.height, radius)
            }
        }
    }
    AndroidView(factory = { preview }, modifier = modifier, update = { it.outlineProvider = outlineProvider })
    DisposableEffect(preview) {
        var camera: QrCamera? = null
        fun start(texture: SurfaceTexture) {
            if (camera != null) return
            camera = QrCamera(preview, texture, { scan(it) }, { error(it) }).also { it.open() }
        }
        fun stop() {
            camera?.close()
            camera = null
        }
        preview.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) = start(surface)
            override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
                camera?.updateTransform()
            }
            override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
                stop()
                return true
            }
            override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {
                camera?.updateTransform()
            }
        }
        if (preview.isAvailable) preview.surfaceTexture?.let(::start)
        onDispose {
            preview.surfaceTextureListener = null
            stop()
        }
    }
}

/** 相机对象、帧缓冲区与解码器均在同一个后台线程访问。 */
private class QrCamera(
    private val view: TextureView,
    private val texture: SurfaceTexture,
    private val onScan: (String) -> Unit,
    private val onError: (String) -> Unit,
) {
    private val manager = view.context.getSystemService(CameraManager::class.java)
    private val thread = HandlerThread("局域网扫码").apply { start() }
    private val handler = Handler(thread.looper)
    private val closed = AtomicBoolean()
    private var opening = false
    private var device: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var reader: ImageReader? = null
    private var surface: Surface? = null
    private val decoder = QRCodeReader()
    private var lastFrame = -200L
    private var luminance = ByteArray(0)

    // 预览尺寸和变换只在主线程更新。
    private var previewSize: QrSize? = null
    private var sensorOrientation = 0
    private var lastRotation = -1
    private var lastWidth = 0
    private var lastHeight = 0
    private var deliverResult = true

    @SuppressLint("MissingPermission")
    fun open() {
        handler.post {
            if (closed.get()) return@post
            try {
                val cameraId = manager.cameraIdList.firstOrNull { id ->
                    manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) ==
                        CameraCharacteristics.LENS_FACING_BACK
                }
                if (cameraId == null) {
                    finish { onError("未检测到后置相机，可粘贴链接连接。") }
                    return@post
                }
                val characteristics = manager.getCameraCharacteristics(cameraId)
                val formats = checkNotNull(characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP))
                val (textureSize, frameSize) = qrStreams(
                    formats.getOutputSizes(SurfaceTexture::class.java).map { QrSize(it.width, it.height) },
                    formats.getOutputSizes(ImageFormat.YUV_420_888).map { QrSize(it.width, it.height) },
                )
                val orientation = characteristics.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 0
                texture.setDefaultBufferSize(textureSize.width, textureSize.height)
                surface = Surface(texture)
                reader = ImageReader.newInstance(frameSize.width, frameSize.height, ImageFormat.YUV_420_888, 2)
                    .apply { setOnImageAvailableListener(::readFrame, handler) }
                view.post {
                    if (!closed.get()) {
                        previewSize = textureSize
                        sensorOrientation = orientation
                        updateTransform()
                    }
                }
                opening = true
                manager.openCamera(cameraId, deviceCallback(characteristics), handler)
            } catch (_: Exception) {
                opening = false
                fail()
            }
        }
    }

    private fun deviceCallback(characteristics: CameraCharacteristics) = object : CameraDevice.StateCallback() {
        override fun onOpened(camera: CameraDevice) {
            opening = false
            if (closed.get()) {
                camera.close()
                release()
                return
            }
            device = camera
            try {
                val outputs = listOf(checkNotNull(surface), checkNotNull(reader).surface)
                val callback = sessionCallback(camera, characteristics, outputs)
                @Suppress("DEPRECATION")
                camera.createCaptureSession(outputs, callback, handler)
            } catch (_: Exception) {
                fail()
            }
        }

        override fun onDisconnected(camera: CameraDevice) = unavailable(camera)

        override fun onError(camera: CameraDevice, error: Int) = unavailable(camera)

        private fun unavailable(camera: CameraDevice) {
            opening = false
            camera.close()
            if (closed.get()) release() else fail()
        }
    }

    private fun sessionCallback(camera: CameraDevice, characteristics: CameraCharacteristics, outputs: List<Surface>) =
        object : CameraCaptureSession.StateCallback() {
            override fun onConfigured(configured: CameraCaptureSession) {
                if (closed.get()) {
                    configured.close()
                    return
                }
                session = configured
                try {
                    val request = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                        outputs.forEach { addTarget(it) }
                        val autofocus = characteristics.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES)
                        listOf(
                            CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE,
                            CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO,
                        ).firstOrNull { autofocus?.contains(it) == true }?.let {
                            set(CaptureRequest.CONTROL_AF_MODE, it)
                        }
                    }
                    configured.setRepeatingRequest(request.build(), null, handler)
                } catch (_: Exception) {
                    fail()
                }
            }

            override fun onConfigureFailed(configured: CameraCaptureSession) {
                configured.close()
                fail()
            }
        }

    private fun readFrame(source: ImageReader) {
        if (closed.get()) return
        val text = try {
            source.acquireLatestImage()?.use { image ->
                val now = SystemClock.elapsedRealtime()
                if (now - lastFrame < 200L) return
                lastFrame = now
                decode(image)
            }
        } catch (_: ReaderException) {
            null
        } catch (_: IllegalStateException) {
            fail()
            null
        } ?: return
        try {
            if (runCatching { java.net.URI(text).rawPath }.getOrNull() == "/pair")
                com.nckik.music.data.LanLinkClient.parseAndValidatePairUrl(text)
            else LanTransferClient.parseAndValidateLanUrl(text)
        } catch (_: IllegalArgumentException) {
            return
        }
        finish { onScan(text) }
    }

    private fun decode(image: Image): String {
        val plane = image.planes[0]
        val side = minOf(image.width, image.height)
        val left = (image.width - side) / 2
        val top = (image.height - side) / 2
        if (luminance.size != side * side) luminance = ByteArray(side * side)
        val buffer = plane.buffer
        val start = buffer.position() + top * plane.rowStride + left * plane.pixelStride
        for (row in 0 until side) {
            val offset = start + row * plane.rowStride
            if (plane.pixelStride == 1) {
                buffer.position(offset)
                buffer.get(luminance, row * side, side)
            } else {
                for (column in 0 until side) {
                    luminance[row * side + column] = buffer.get(offset + column * plane.pixelStride)
                }
            }
        }
        val source = PlanarYUVLuminanceSource(luminance, side, side, 0, 0, side, side, false)
        return decoder.decode(BinaryBitmap(HybridBinarizer(source))).text
    }

    fun updateTransform() {
        val size = previewSize ?: return
        val width = view.width
        val height = view.height
        if (width == 0 || height == 0) return
        val rotation = when (view.display?.rotation) {
            Surface.ROTATION_90 -> 90
            Surface.ROTATION_180 -> 180
            Surface.ROTATION_270 -> 270
            else -> 0
        }
        if (width == lastWidth && height == lastHeight && rotation == lastRotation) return
        lastWidth = width
        lastHeight = height
        lastRotation = rotation
        val transform = qrTransform(size, QrSize(width, height), sensorOrientation, rotation)
        view.setTransform(Matrix().apply {
            setScale(transform.scaleX, transform.scaleY, width / 2f, height / 2f)
            postRotate(transform.rotation.toFloat(), width / 2f, height / 2f)
        })
    }

    fun close() {
        deliverResult = false
        if (closed.compareAndSet(false, true)) handler.post(::release)
    }

    private fun fail() = finish { onError("相机无法启动或已断开，可粘贴链接连接。") }

    private fun finish(result: () -> Unit) {
        if (!closed.compareAndSet(false, true)) return
        release()
        view.post { if (deliverResult) result() }
    }

    private fun release() {
        session?.close()
        device?.close()
        reader?.close()
        surface?.release()
        session = null
        device = null
        reader = null
        surface = null
        // 等待打开回调以关闭可能刚打开的设备。
        if (!opening) thread.quitSafely()
    }
}
