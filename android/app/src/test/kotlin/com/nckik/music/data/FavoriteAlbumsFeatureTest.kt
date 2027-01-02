package com.nckik.music.data

import com.nckik.music.core.FavoriteAlbums
import com.nckik.music.sources.WebDavServerConfig
import com.nckik.music.storage.AccountProfile
import com.nckik.music.storage.AccountsDisplayState
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FavoriteAlbumsFeatureTest {
    @get:Rule val temp = TemporaryFolder()
    private val track = LocalTrack("1", "file:///a", "远行", "乐队", "海岸", 72.0, year = "2020")
    private val record = track.favoriteAlbumEntry() + ("tracks" to listOf(track.favoriteAlbumEntry()))

    @Test fun independentAtomicStoreSurvivesUpgrade() {
        val prefs = AppPreferencesStore(temp.root)
        prefs.createCustomPlaylist("歌单", track)
        prefs.recordHistory(track)
        prefs.toggleFavorite(track.toTrackReference(), false)
        val lists = temp.root.resolve("user_lists.json").readBytes()
        assertEquals(FavoriteAlbums.Store(), prefs.loadFavoriteAlbums())
        val first = FavoriteAlbums.upsert(FavoriteAlbums.Store(), record, 12)
        prefs.saveFavoriteAlbums(first)
        val second = FavoriteAlbums.upsert(first, record, 20)
        prefs.saveFavoriteAlbums(second)
        assertEquals(second, AppPreferencesStore(temp.root).loadFavoriteAlbums())
        assertArrayEquals(lists, temp.root.resolve("user_lists.json").readBytes())
        assertFalse(temp.root.listFiles()!!.any { it.extension == "tmp" })
        temp.root.resolve("favorite_albums.json").writeText("{")
        assertEquals(FavoriteAlbums.Store(), prefs.loadFavoriteAlbums())
    }

    @Test fun mediaStoreReferencesDoNotExposeUris() {
        val local = track.copy(id = "content://media/external/audio/media/123")
        val entry = local.favoriteAlbumEntry()
        val clean = FavoriteAlbums.sanitizeRecord(entry + ("tracks" to listOf(entry)))!!
        assertFalse(clean.toString().contains("content://"))
        assertEquals(local.favoriteAlbumEntry()["id"], clean.albumRefs().single()["id"])
    }

    @Test fun credentialsAreRejectedInBothDirections() {
        val prefs = AppPreferencesStore(temp.root)
        val raw = record + mapOf("coverUrl" to "https://images.example.org/a.jpg?sig=secret",
            "alias" to "cookie=secret", "streamUrl" to "https://test/secret", "password" to "secret",
            "tracks" to listOf(mapOf("id" to "https://test/?token=secret"), mapOf("id" to "1", "cookie" to "secret")))
        prefs.saveFavoriteAlbums(FavoriteAlbums.Store(items = listOf(raw)))
        val file = temp.root.resolve("favorite_albums.json")
        assertFalse(file.readText().contains("secret"))
        assertEquals(1, prefs.loadFavoriteAlbums().items.single().albumRefs().size)
        file.writeText("""{"items":[{"album":"海岸","alias":"token=secret","streamUrl":"secret"}]}""")
        assertFalse(prefs.loadFavoriteAlbums().toString().contains("secret"))
    }

    @Test fun versionsAndUndoKeepOriginalReferenceAndTime() {
        val first = FavoriteAlbums.upsert(FavoriteAlbums.Store(), record, 10)
        val again = FavoriteAlbums.upsert(first, record, 20)
        assertEquals(10L, again.items.single()["favoritedAt"])
        val both = FavoriteAlbums.upsert(again, record + ("year" to "2025"), 30)
        assertEquals(2, both.items.size)
        val old = both.items.first()
        val removed = both.withoutAlbum(old.albumText("key"), 40)
        assertEquals("2025", removed.items.single()["year"])
        val restored = removed.restoreAlbum(old, 50)
        assertEquals(old, restored.items.last())
        assertEquals("1", restored.items.last().albumRefs().single()["id"])
    }

    @Test fun logoutAndAccountSwitch() {
        fun scopes(uid: String) = activeFavoriteAlbumScopes(AccountsDisplayState(profiles =
            mapOf("qq" to AccountProfile("qq", uid.isNotBlank(), uid))))
        val a = scopes("qq:A")
        val b = scopes("B")
        val out = scopes("")
        assertEquals("qqapp:A", a["qqapp"])
        val first = FavoriteAlbums.upsert(FavoriteAlbums.Store().withAlbumScopes(a),
            record + mapOf("source" to "qq", "accountScope" to a["qqapp"]), 1)
        assertEquals(true, FavoriteAlbums.visibleForScopes(first.withAlbumScopes(out), out).single()["loggedOut"])
        val switched = first.withAlbumScopes(b)
        assertTrue(FavoriteAlbums.visibleForScopes(switched, b).isEmpty())
        assertTrue(FavoriteAlbums.visibleForScopes(switched.withAlbumScopes(out), out).isEmpty())
        assertEquals(false, FavoriteAlbums.visibleForScopes(switched.withAlbumScopes(a), a).single()["loggedOut"])
    }

    @Test fun privateScopesHideServerAndUsername() {
        fun scope(user: String) = activeFavoriteAlbumScopes(AccountsDisplayState(), AppSettingsState(
            webdav = WebDavServerConfig(true, "https://example.org", username = user))).getValue("webdav")
        assertNotEquals(scope("甲"), scope("乙"))
        assertTrue(scope("甲").matches(Regex("webdav:[a-f0-9]{64}")))
    }

    @Test fun missingEditionRequiresExplicitRebind() {
        val albums = FavoriteAlbums.upsert(FavoriteAlbums.Store(), record, 4)
        val old = albums.items.single()
        val match = FavoriteAlbums.resolveLocalAlbum(old, listOf(track.copy(id = "2", year = "2025").favoriteAlbumEntry()))
        assertEquals(0, match.foundCount)
        assertEquals("2020", old["year"])
        val next = FavoriteAlbums.rebindRecord(albums, old.albumText("key"), match.candidates.single(), 9)
        assertEquals("2025", next.items.single()["year"])
        assertEquals(4L, next.items.single()["favoritedAt"])
        assertEquals("2", next.items.single().albumRefs().single()["id"])
    }

    @Test fun orderedDiscsKeepRepeatedPositionsAndSkipUnavailable() {
        val a = track.copy(discNumber = 2, trackNumber = "1")
        val b = track.copy(id = "2", discNumber = 1, trackNumber = "2/3")
        val c = track.copy(id = "3", discNumber = 1, trackNumber = "1")
        val rows = listOf(a, b, c, b, a.copy(playable = false), b.copy(isTrial = true))
        val plan = FavoriteAlbums.buildAlbumPlaybackPlan(rows.map { it.favoriteAlbumEntry() })
        assertEquals(listOf(c, b, b, a), plan.playable.map { it["track"] })
        assertEquals(4, plan.playableCount)
        assertEquals(2, plan.skippedCount)
    }
}
