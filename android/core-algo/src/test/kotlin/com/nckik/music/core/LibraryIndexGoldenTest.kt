package com.nckik.music.core

import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Test

class LibraryIndexGoldenTest {
    private fun track(input: JsonElement): LibraryTrack = input.jsonObject.mapValues { (_, field) ->
        val value = field.jsonPrimitive
        if (value.isString) value.content else value.booleanOrNull ?: value.longOrNull ?: value.doubleOrNull
    }

    private fun json(value: Any?): JsonElement = when (value) {
        null -> JsonNull
        is String -> JsonPrimitive(value)
        is Number -> JsonPrimitive(value)
        is Boolean -> JsonPrimitive(value)
        is List<*> -> JsonArray(value.map(::json))
        is Map<*, *> -> JsonObject(value.entries.associate { it.key as String to json(it.value) })
        is LibraryIndex.Songs -> json(mapOf("tracks" to value.tracks, "sections" to value.sections))
        is LibraryIndex.Section -> with(value) {
            json(mapOf("letter" to letter, "startIndex" to startIndex, "count" to count))
        }
        is LibraryIndex.Album -> with(value) {
            json(mapOf("album" to album, "albumArtist" to albumArtist, "letter" to letter,
                "tracks" to tracks, "trackCount" to trackCount, "totalDuration" to totalDuration,
                "isHiRes" to isHiRes, "coverTrackId" to coverTrackId, "year" to year))
        }
        is LibraryIndex.Artist -> with(value) {
            json(mapOf("artist" to artist, "letter" to letter, "tracks" to tracks, "trackCount" to trackCount,
                "albumCount" to albumCount, "isHiRes" to isHiRes, "coverTrackId" to coverTrackId))
        }
        is LibraryIndex.FolderTree -> json(mapOf("rootPaths" to value.rootPaths, "folders" to value.folders))
        is LibraryIndex.Folder -> with(value) {
            json(mapOf("path" to path, "name" to name, "parentPath" to parentPath, "depth" to depth,
                "directTracks" to directTracks, "totalTrackCount" to totalTrackCount,
                "childPaths" to childPaths, "isHiResCount" to isHiResCount))
        }
        else -> error("未知曲库结果 $value")
    }

    @Test
    fun constants() {
        assertEquals(('A'..'Z').map { it.toString() } + "#", LibraryIndex.INDEX_LETTERS)
        assertEquals(listOf("songs", "albums", "artists", "folders", "hires"), LibraryIndex.VIEW_MODES)
    }

    @Test
    fun libraryFixtures() = verifyFixture("library-index") { operation, args ->
        fun text(i: Int = 0) = args[i].jsonPrimitive.content
        fun tracks() = args[0].jsonArray.map(::track)
        with(LibraryIndex) {
            json(when (operation) {
                "pinyinInitial" -> pinyinInitial(text())
                "pinyinInitials" -> pinyinInitials(text())
                "isHiResTrack" -> isHiResTrack(track(args[0]))
                "isLosslessTrack" -> isLosslessTrack(track(args[0]))
                "normalizeFolderPath" -> normalizeFolderPath(text())
                "groupBySongs" -> groupBySongs(tracks())
                "groupByAlbums" -> groupByAlbums(tracks())
                "groupByArtists" -> groupByArtists(tracks())
                "buildFolderTree" -> buildFolderTree(tracks())
                "filterHiRes" -> filterHiRes(tracks())
                "searchLocalTracks" -> searchLocalTracks(tracks(), text(1))
                "buildExportLrc" -> args[0].jsonObject.let {
                    buildExportLrc(it.getValue("lrc").jsonPrimitive.content, it["tr"]?.jsonPrimitive?.content.orEmpty(),
                        it["offsetSec"]?.jsonPrimitive?.double ?: 0.0, it["includeTranslation"]?.jsonPrimitive?.boolean ?: true)
                }
                else -> error("未知曲库操作 $operation")
            })
        }
    }
}
