package com.nckik.music.widget

import android.graphics.Bitmap

internal const val OPEN_WIDGET_PLAYER = "com.nckik.music.widget.OPEN_PLAYER"

data class PlaybackWidgetSnapshot(
    val title: String = "",
    val artist: String = "",
    val album: String = "",
    val sourceLabel: String = "",
    val isPlaying: Boolean = false,
    val hasTrack: Boolean = false,
    val cover: Bitmap? = null,
    val backdrop: Bitmap? = null,
)

fun PlaybackWidgetSnapshot.displayTitle(): String = title.trim().ifBlank { "Nckik's music" }

fun PlaybackWidgetSnapshot.displaySubtitle(): String {
    val fallback = "点击打开播放音乐"
    if (!hasTrack) return fallback
    return listOf(artist.trim(), album.trim())
        .filter { it.isNotBlank() }
        .joinToString(" · ")
        .ifBlank { fallback }
}

fun PlaybackWidgetSnapshot.displayBadge(): String =
    sourceLabel.ifBlank { if (hasTrack) "正在播放" else "待播放" }

fun PlaybackWidgetSnapshot.playPauseDescription(): String = if (isPlaying) "暂停" else "播放"

enum class WidgetCommand(val action: String) {
    Previous("com.nckik.music.widget.ACTION_PREV"),
    TogglePlayPause("com.nckik.music.widget.ACTION_PLAY_PAUSE"),
    Next("com.nckik.music.widget.ACTION_NEXT"),
}

fun parseWidgetCommand(action: String?): WidgetCommand? =
    WidgetCommand.entries.firstOrNull { it.action == action }
