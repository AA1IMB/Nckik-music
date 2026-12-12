package com.nckik.music.ui.sheets

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color as AndroidColor
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import com.nckik.music.sources.QrLoginSession
import com.nckik.music.sources.QrPollResult
import com.nckik.music.storage.MusicSourceId
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.components.GlassDialog
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.theme.LocalNckikTheme
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun QrLoginDialog(
    source: MusicSourceId,
    viewModel: MainViewModel,
    onDismiss: () -> Unit,
    onWebLogin: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val dismiss by rememberUpdatedState(onDismiss)
    val waiting = when (source) {
        MusicSourceId.QQ -> "请使用 QQ 音乐 App 扫码登录"
        MusicSourceId.BILIBILI -> "请使用哔哩哔哩 App 扫码登录"
        else -> "请使用网易云音乐 App 扫码登录"
    }
    var revision by remember(source) { mutableIntStateOf(0) }
    var bitmap by remember(source, revision) { mutableStateOf<Bitmap?>(null) }
    var status by remember(source, revision) { mutableStateOf("正在获取二维码…") }
    var galleryStatus by remember(source, revision) { mutableStateOf("") }
    var loading by remember(source, revision) { mutableStateOf(true) }
    var saving by remember(source) { mutableStateOf(false) }
    var expired by remember(source, revision) { mutableStateOf(false) }

    val save: () -> Unit = {
        bitmap?.let { image ->
            saving = true
            scope.launch {
                val saved = withContext(Dispatchers.IO) { saveQrToGallery(context, image, source) }
                galleryStatus = if (saved) "已保存，可在扫码界面从相册选择" else "保存失败，请重试"
                saving = false
            }
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) save() else galleryStatus = "请允许访问相册后重试"
    }

    LaunchedEffect(source, revision) {
        val result = viewModel.sourceRegistry.startQrLogin(source)
        val session = result.data
        try {
            val image = session?.let { withContext(Dispatchers.Default) { renderQr(it) } }
            loading = false
            if (session == null || image == null) {
                status = result.message.ifBlank { "无法读取二维码，请刷新" }
                return@LaunchedEffect
            }
            bitmap = image
            status = waiting
            while (true) {
                delay(1_800)
                when (val polled = viewModel.pollSourceQrLogin(session)) {
                    QrPollResult.Waiting -> status = waiting
                    QrPollResult.Scanned -> status = "已扫码，请在手机端确认"
                    QrPollResult.Expired -> {
                        expired = true
                        status = "二维码已过期，点击刷新"
                        break
                    }
                    is QrPollResult.Authorized -> {
                        dismiss()
                        break
                    }
                    is QrPollResult.Failed -> {
                        status = polled.message
                        if (!polled.retryable) {
                            expired = true
                            break
                        }
                    }
                }
            }
        } finally {
            session?.close()
        }
    }

    GlassDialog(
        onDismissRequest = onDismiss,
        title = { Text("${source.label}扫码登录") },
        text = {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(
                    Modifier.size(220.dp).background(Color.White, RoundedCornerShape(LocalNckikTheme.current.cardRadiusDp)),
                    contentAlignment = Alignment.Center,
                ) {
                    val image = bitmap
                    if (image != null) {
                        Image(
                            bitmap = remember(image) { image.asImageBitmap() },
                            contentDescription = "${source.label}登录二维码",
                            modifier = Modifier.matchParentSize().padding(10.dp),
                            filterQuality = FilterQuality.None,
                        )
                    } else if (loading) CircularProgressIndicator()
                }
                Text(status, textAlign = TextAlign.Center)
                if (galleryStatus.isNotBlank()) Text(galleryStatus, textAlign = TextAlign.Center)
                GlassTextButton(
                    onClick = {
                        if (Build.VERSION.SDK_INT <= 28 &&
                            context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED
                        ) permission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        else save()
                    },
                    enabled = bitmap != null && !expired && !saving,
                ) { Text(if (saving) "正在保存…" else "保存到相册") }
                if (onWebLogin != null) GlassTextButton(onClick = onWebLogin) { Text("改用网页登录") }
            }
        },
        confirmButton = {
            GlassTextButton(onClick = { revision++ }, enabled = !loading && !saving) { Text("刷新二维码") }
        },
        dismissButton = { GlassTextButton(onClick = onDismiss) { Text("关闭") } },
    )
}

private fun renderQr(session: QrLoginSession): Bitmap? = runCatching {
    session.qrPng?.let { return BitmapFactory.decodeByteArray(it, 0, it.size) }
    val url = session.qrUrl ?: return null
    val matrix = QRCodeWriter().encode(url, BarcodeFormat.QR_CODE, 660, 660)
    val pixels = IntArray(matrix.width * matrix.height) { index ->
        if (matrix[index % matrix.width, index / matrix.width]) AndroidColor.BLACK else AndroidColor.WHITE
    }
    Bitmap.createBitmap(pixels, matrix.width, matrix.height, Bitmap.Config.ARGB_8888)
}.getOrNull()

private fun saveQrToGallery(context: Context, bitmap: Bitmap, source: MusicSourceId): Boolean {
    val resolver = context.contentResolver
    val modern = Build.VERSION.SDK_INT >= 29
    val values = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, "${source.id}-qr-${System.currentTimeMillis()}.png")
        put(MediaStore.Images.Media.MIME_TYPE, "image/png")
        if (modern) {
            put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/NckiksMusic")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
    }
    return runCatching {
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("无法创建相册图片")
        try {
            val written = resolver.openOutputStream(uri)?.use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            if (written != true) throw IOException("无法写入相册图片")
            if (modern) {
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                if (resolver.update(uri, values, null, null) != 1) throw IOException("无法发布相册图片")
            }
        } catch (error: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            throw error
        }
    }.isSuccess
}
