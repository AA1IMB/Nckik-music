package com.nckik.music

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import com.nckik.music.widget.OPEN_WIDGET_PLAYER
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.structuralEqualityPolicy
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.nckik.music.audio.RhythmFrame
import com.nckik.music.storage.CustomBackdropStore
import com.nckik.music.storage.CustomFontStore
import com.nckik.music.ui.MainViewModel
import com.nckik.music.ui.PlayerStageScreen
import com.nckik.music.ui.audioPermission
import com.nckik.music.ui.components.GlassDialog
import com.nckik.music.ui.components.GlassTextButton
import com.nckik.music.ui.sheets.SettingsActions
import com.nckik.music.ui.theme.NckikTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    private val viewModel: MainViewModel by viewModels()

    private val audioPermissionRequest = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            viewModel.scanLibrary()
        } else {
            viewModel.notify("未获得音频权限，仍可添加目录")
        }
    }

    private val pickFolder = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            try {
                contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                try {
                    contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                } catch (_: SecurityException) {
                    // 只读目录仍能扫描，匹配的歌词保存到应用目录。
                }
                viewModel.addSafFolder(uri)
            } catch (_: SecurityException) {
                viewModel.notify("无法保留此目录的读取权限")
            }
        }
    }

    private val openAutoEq = registerForActivityResult(ActivityResultContracts.OpenDocument()) {
        readDocument(it, viewModel::importAutoEq)
    }
    private val saveAutoEq = registerForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) {
        writeDocument(it, viewModel::exportAutoEq)
    }

    private val openTheme = registerForActivityResult(ActivityResultContracts.OpenDocument()) {
        readDocument(it, viewModel::importThemeJson)
    }

    private val openBackdrop = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let(viewModel::importCustomBackdrop)
    }

    private val openFont = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let(viewModel::importCustomFont)
    }

    private fun requestOverlayPermission() {
        try {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        } catch (_: ActivityNotFoundException) {
            viewModel.onOverlayPermissionRequestFailed()
        } catch (_: SecurityException) {
            viewModel.onOverlayPermissionRequestFailed()
        }
    }

    private val openBackup = registerForActivityResult(ActivityResultContracts.OpenDocument()) {
        readDocument(it, viewModel::importBackupJson)
    }

    private val saveTheme = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) {
        writeDocument(it, viewModel::exportThemeJson)
    }

    private val saveBackup = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) {
        writeDocument(it, viewModel::exportBackupJson)
    }

    private val widgetRequest = mutableStateOf(false)

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == OPEN_WIDGET_PLAYER) widgetRequest.value = true
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        widgetRequest.value = savedInstanceState == null && intent.action == OPEN_WIDGET_PLAYER
        lifecycleScope.launch {
            repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) { viewModel.autoSync() }
        }
        if (savedInstanceState == null && intent.action == Intent.ACTION_MAIN &&
            intent.hasCategory(Intent.CATEGORY_LAUNCHER)) viewModel.onLauncherStart()
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false

        val actions = SettingsActions(
            onScan = {
                if (viewModel.hasAudioPermission()) viewModel.scanLibrary()
                else audioPermissionRequest.launch(audioPermission)
            },
            onAddFolder = { pickFolder.launch(null) },
            onRemoveFolder = { viewModel.removeSafFolder(it) },
            onImportAutoEq = { openAutoEq.launch(arrayOf("text/plain", "*/*")) },
            onExportAutoEq = { saveAutoEq.launch("Nckik-AutoEQ.txt") },
            onImportTheme = { openTheme.launch(jsonMimeTypes) },
            onExportTheme = { saveTheme.launch("nckik.nckik-theme.json") },
            onImportBackup = { openBackup.launch(jsonMimeTypes) },
            onExportBackup = { saveBackup.launch("nckik.nckik-backup.json") },
            onImportBackdrop = {
                try {
                    openBackdrop.launch(CustomBackdropStore.imagePickerMimeTypes())
                } catch (_: ActivityNotFoundException) {
                    viewModel.notify("无法打开图片选择器，请检查系统文件管理器")
                }
            },
            onResetBackdrop = viewModel::resetCustomBackdrop,
            onImportFont = {
                try {
                    openFont.launch(CustomFontStore.fontPickerMimeTypes())
                } catch (_: ActivityNotFoundException) {
                    viewModel.notify("无法打开文件选择器，请检查系统文件管理器")
                }
            },
            onResetFont = viewModel::resetCustomFont,
            onRequestOverlayPermission = ::requestOverlayPermission,
        )

        setContent {
            val collected = viewModel.uiState.collectAsState()
            // 律动帧仅在绘制阶段读取，采样更新不会触发整个舞台重组。
            val state by remember {
                derivedStateOf(structuralEqualityPolicy()) { collected.value.copy(rhythmFrame = RhythmFrame.SILENT) }
            }
            val rhythmFrame = remember { { collected.value.rhythmFrame } }
            val customFontFamily by viewModel.customFontFamily.collectAsState()
            val preview by viewModel.colorPreview.collectAsState()
            val display = preview?.let { state.settings.copy(customTheme = it.applyTo(state.settings.customTheme)) } ?: state.settings
            NckikTheme(display, state.playback.coverAccent, customFontFamily = customFontFamily) {
                PlayerStageScreen(state, rhythmFrame, viewModel, actions, widgetRequest.value) { widgetRequest.value = false }
                state.importPreview?.let { message ->
                    GlassDialog(
                        onDismissRequest = viewModel::dismissImport,
                        title = { Text("确认导入") },
                        text = { Text(message, Modifier.verticalScroll(rememberScrollState())) },
                        confirmButton = { GlassTextButton(onClick = viewModel::confirmImport) { Text("导入") } },
                        dismissButton = { GlassTextButton(onClick = viewModel::dismissImport) { Text("取消") } },
                    )
                }
            }
            LaunchedEffect(state.toast) {
                state.toast?.let {
                    Toast.makeText(this@MainActivity, it, Toast.LENGTH_SHORT).show()
                    viewModel.consumeToast()
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        viewModel.setUiVisible(true)
    }

    override fun onResume() {
        super.onResume()
        viewModel.onOverlayPermissionMaybeChanged()
    }

    override fun onStop() {
        com.nckik.music.audio.PlaybackService.checkpointNow()
        viewModel.setUiVisible(false)
        super.onStop()
    }

    private fun readDocument(uri: Uri?, onRead: (String) -> Unit) {
        if (uri == null) return
        lifecycleScope.launch {
            try {
                val text = withContext(Dispatchers.IO) {
                    requireNotNull(contentResolver.openInputStream(uri)).bufferedReader(Charsets.UTF_8).use { it.readText() }
                }
                onRead(text)
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                viewModel.notify("无法读取导入文件")
            }
        }
    }

    private fun writeDocument(uri: Uri?, encode: suspend () -> String) {
        if (uri == null) return
        lifecycleScope.launch {
            try {
                val text = encode()
                withContext(Dispatchers.IO) {
                    requireNotNull(contentResolver.openOutputStream(uri, "wt")).use { output ->
                        output.write(text.toByteArray(Charsets.UTF_8))
                    }
                }
                viewModel.notify("文件已导出")
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                viewModel.notify("无法写入导出文件")
            }
        }
    }

    private companion object {
        val jsonMimeTypes = arrayOf("application/json", "text/plain", "application/octet-stream")
    }
}
