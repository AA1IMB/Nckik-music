package com.nckik.music.core

/** 只在本机计算，随机数可注入以复现跨端选曲结果。 */
object Radio {
    data class Song(val id: String, val artist: String, val favorite: Boolean = false,
        val plays: Int = 0, val seconds: Int = 0, val artistPlays: Int = 0, val skipped: Boolean = false,
        val album: String = "") {
        val weight = (1 + (if (favorite) 8 else 0) + plays.coerceIn(0, 6) * 2 +
            seconds.coerceIn(0, 1800) / 300 + artistPlays.coerceIn(0, 5)) * (if (skipped) .1 else 1.0)
    }

    fun pick(songs: List<Song>, recent: List<String>, previous: String, count: Int,
             mode: String = "recommend", discovery: Int = 30, artistSeed: String = "", albumSeed: String = "",
             random: () -> Double = { kotlin.random.Random.nextDouble() }): List<String> {
        val pool = songs.filter { it.id.isNotBlank() }.distinctBy { it.id }.toMutableList()
        val seen = recent.takeLast(20).toSet()
        var artist = previous
        var lastAlbum = ""
        val ratio = when (mode) {
            "explore" -> 85
            "revisit" -> 5
            else -> discovery.coerceIn(0, 100)
        }
        return List(count.coerceIn(0, pool.size)) {
            var options: List<Song> = pool
            fun prefer(predicate: (Song) -> Boolean) {
                options = options.filter(predicate).ifEmpty { options }
            }
            prefer { !it.skipped }
            if (mode == "artist" && artistSeed.isNotBlank()) prefer { it.artist == artistSeed }
            if (mode == "similar") prefer {
                (albumSeed.isNotBlank() && it.album == albumSeed) || (artistSeed.isNotBlank() && it.artist == artistSeed)
            }
            prefer { it.id !in seen }
            prefer { artist.isBlank() || it.artist != artist }
            prefer { lastAlbum.isBlank() || it.album != lastAlbum }
            val familiar = random() < (100 - ratio) / 100.0
            prefer { (it.favorite || it.plays > 0) == familiar }
            var value = random() * options.sumOf { it.weight }
            val song = options.firstOrNull { value -= it.weight; value < 0 } ?: options.last()
            pool.remove(song)
            artist = song.artist
            lastAlbum = song.album
            song.id
        }
    }
}
