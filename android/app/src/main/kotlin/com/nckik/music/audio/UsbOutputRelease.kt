package com.nckik.music.audio

// 空闲和播放结束时也可能保留着上次的 USB 接口，此时只交还，不重新发起播放。
internal inline fun switchUsbOutput(
    prepared: Boolean,
    releaseUsb: Boolean,
    stop: () -> Unit,
    enqueueRelease: () -> Unit,
    prepare: () -> Unit,
) {
    if (prepared) stop()
    if (releaseUsb) enqueueRelease()
    if (prepared) prepare()
}

// Android 释放控制接口时会尝试恢复系统驱动。此时流接口必须已经空闲。
internal inline fun returnUsbToSystem(
    stopTransfers: () -> Unit,
    idle: () -> Unit,
    restoreControls: () -> Unit,
    releaseStream: () -> Boolean,
    releaseControl: () -> Boolean,
    checkDriver: () -> Unit,
    closeConnection: () -> Unit,
) {
    try {
        runCatching(stopTransfers)
        runCatching(idle)
        runCatching(restoreControls)
        if (!runCatching(releaseStream).getOrDefault(false)) runCatching(releaseStream)
        if (!runCatching(releaseControl).getOrDefault(false)) runCatching(releaseControl)
        runCatching(checkDriver)
    } finally {
        runCatching(closeConnection)
    }
}

// 按声道保存设备上的原始控制值，不能用显示用的百分比反推，左右声道也可能不同。
internal class UsbControlSnapshot {
    private val original = linkedMapOf<Pair<Int, Int>, ByteArray>()

    fun remember(index: Int, selector: Int, bytes: ByteArray) {
        original.putIfAbsent(index to selector, bytes.copyOf())
    }

    fun restore(write: (Int, Int, ByteArray) -> Unit) {
        for ((key, bytes) in original) runCatching { write(key.first, key.second, bytes) }
        original.clear()
    }
}
