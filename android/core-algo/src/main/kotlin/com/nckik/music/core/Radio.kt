package com.nckik.music.core

/** 只在本机计算，随机数可注入以复现跨端选曲结果。 */
object Radio {
    data class Song(val id: String, val artist: String, val favorite: Boolean = false,
        val plays: Int = 0, val seconds: Int = 0, val artistPlays: Int = 0, val skipped: Boolean = false) {
        val weight = (1 + (if (favorite) 8 else 0) + plays.coerceIn(0, 6) * 2 +
            seconds.coerceIn(0, 1800) / 300 + artistPlays.coerceIn(0, 5)) * (if (skipped) .1 else 1.0)
    }

    fun pick(songs: List<Song>, recent: List<String>, previous: String, count: Int,
             random: () -> Double = { kotlin.random.Random.nextDouble() }): List<String> {
        val pool = songs.filter { it.id.isNotBlank() }.distinctBy { it.id }.toMutableList()
        val seen = recent.takeLast(20).toSet()
        var artist = previous
        return List(count.coerceIn(0, pool.size)) {
            val fresh = pool.filter { it.id !in seen }.ifEmpty { pool }
            val varied = fresh.filter { artist.isBlank() || it.artist != artist }.ifEmpty { fresh }
            val familiar = random() < .7
            val options = varied.filter { (it.weight > 1) == familiar && !it.skipped }.ifEmpty {
                varied.filterNot { it.skipped }.ifEmpty { varied }
            }
            var value = random() * options.sumOf { it.weight }
            val song = options.firstOrNull { value -= it.weight; value < 0 } ?: options.last()
            pool.remove(song)
            artist = song.artist
            song.id
        }
    }
}
