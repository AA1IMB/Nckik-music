package com.nckik.music.audio

import com.nckik.music.data.LocalTrack

// 每次移动一个连续区间，避免逐首重建播放源。目标坐标按 Media3 移除区间后的列表计算。
internal object QueueEdits {
    data class Move(val start: Int, val endExclusive: Int, val destination: Int)

    fun inverse(moves: List<Move>) = moves.asReversed().map {
        Move(it.destination, it.destination + it.endExclusive - it.start, it.start)
    }

    fun <T> ordered(original: List<T>, current: Int, selected: Set<Int>): List<T> {
        require(current in original.indices)
        val moving = original.filterIndexed { i, _ -> i != current && i in selected }
        return buildList(original.size) {
            original.forEachIndexed { i, item ->
                if (i == current || i !in selected) add(item)
                if (i == current) addAll(moving)
            }
        }
    }

    // 电台同步只调整当前歌曲之后的自动推荐，保留用户手动插入和指定下一首的曲目。
    fun pendingRadio(queue: List<LocalTrack>, current: Int, keep: Set<String>,
                     remove: (LocalTrack) -> Boolean): Set<Int> =
        queue.indices.filterTo(mutableSetOf()) { i ->
            val item = queue[i]
            i > current && item.radioItem && item.id !in keep && remove(item)
        }

    fun ranges(selected: Set<Int>): List<IntRange> {
        val groups = mutableListOf<IntRange>()
        for (index in selected.sorted()) {
            val last = groups.lastOrNull()
            if (last != null && last.last + 1 == index) groups[groups.lastIndex] = last.first..index
            else groups += index..index
        }
        return groups
    }

    fun next(count: Int, current: Int, selected: Set<Int>): List<Move> {
        require(current in 0 until count && selected.all { it in 0 until count })
        var before = 0
        var after = 0
        return buildList {
            for (range in ranges(selected - current)) {
                val length = range.last - range.first + 1
                val start: Int
                val destination: Int
                if (range.last < current) {
                    start = range.first - before
                    destination = current + 1 - length
                    before += length
                } else {
                    start = range.first
                    destination = current + 1 + after
                    after += length
                }
                if (start != destination) add(Move(start, start + length, destination))
            }
        }
    }
}
