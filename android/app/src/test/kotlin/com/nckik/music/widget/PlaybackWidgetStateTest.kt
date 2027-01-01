package com.nckik.music.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlaybackWidgetStateTest {
    @Test
    fun coverGradientMatchesPlayerStrength() {
        val normal = com.nckik.music.ui.components.artworkShade(34, true, true)
        org.junit.Assert.assertArrayEquals(floatArrayOf(.71f, .62f, .74f), normal, .001f)
        val bright = com.nckik.music.ui.components.artworkShade(50, true, true)
        val dim = com.nckik.music.ui.components.artworkShade(15, true, true)
        for (i in normal.indices) {
            org.junit.Assert.assertTrue(bright[i] < normal[i] && normal[i] < dim[i])
        }
    }

    @Test
    fun titleTrimsWhitespaceAndFallsBackToAppName() {
        assertEquals("夜曲", PlaybackWidgetSnapshot(title = "  夜曲\n").displayTitle())
        assertEquals("Nckik's music", PlaybackWidgetSnapshot(title = " \t").displayTitle())
        assertEquals("Nckik's music", PlaybackWidgetSnapshot().displayTitle())
    }

    @Test
    fun subtitleJoinsOnlyAvailableTrackMetadata() {
        val track = PlaybackWidgetSnapshot(hasTrack = true, artist = " 歌手 ", album = " 专辑 ")
        assertEquals("歌手 · 专辑", track.displaySubtitle())
        assertEquals("歌手", track.copy(album = " ").displaySubtitle())
        assertEquals("专辑", track.copy(artist = "").displaySubtitle())
        assertEquals("点击打开播放音乐", track.copy(artist = "", album = " \n").displaySubtitle())
        assertEquals("点击打开播放音乐", track.copy(hasTrack = false).displaySubtitle())
    }

    @Test
    fun badgePrefersSourceAndOtherwiseUsesTrackPresence() {
        val empty = PlaybackWidgetSnapshot()
        assertEquals("待播放", empty.displayBadge())
        assertEquals("正在播放", empty.copy(hasTrack = true, sourceLabel = " ").displayBadge())
        assertEquals("本地", empty.copy(hasTrack = true, sourceLabel = "本地").displayBadge())
        assertEquals("在线", empty.copy(sourceLabel = "在线").displayBadge())
    }

    @Test
    fun playPauseDescriptionNamesTheNextAction() {
        assertEquals("播放", PlaybackWidgetSnapshot().playPauseDescription())
        assertEquals("暂停", PlaybackWidgetSnapshot(isPlaying = true).playPauseDescription())
    }

    @Test
    fun commandsMatchExactBroadcastActions() {
        assertEquals(WidgetCommand.Previous, parseWidgetCommand("com.nckik.music.widget.ACTION_PREV"))
        assertEquals(WidgetCommand.TogglePlayPause, parseWidgetCommand("com.nckik.music.widget.ACTION_PLAY_PAUSE"))
        assertEquals(WidgetCommand.Next, parseWidgetCommand("com.nckik.music.widget.ACTION_NEXT"))
    }

    @Test
    fun unrelatedOrMissingActionsAreIgnored() {
        assertNull(parseWidgetCommand(OPEN_WIDGET_PLAYER))
        assertNull(parseWidgetCommand("android.appwidget.action.APPWIDGET_UPDATE_OPTIONS"))
        assertNull(parseWidgetCommand(null))
        assertNull(parseWidgetCommand(""))
        assertNull(parseWidgetCommand("android.appwidget.action.APPWIDGET_UPDATE"))
        assertNull(parseWidgetCommand("ACTION_NEXT"))
    }
}
