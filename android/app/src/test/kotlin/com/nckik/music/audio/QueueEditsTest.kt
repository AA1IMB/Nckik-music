package com.nckik.music.audio

import org.junit.Assert.*
import org.junit.Test

class QueueEditsTest {
    @Test fun allSelectionsKeepCurrentAndRelativeOrder() {
        for (size in 1..9) for (current in 0 until size) for (bits in 0 until (1 shl size)) {
            val original = (0 until size).toList()
            val selected = original.filter { bits and (1 shl it) != 0 }.toSet()
            val queued = original.toMutableList()
            for ((start, end, dest) in QueueEdits.next(size, current, selected)) {
                val block = queued.subList(start, end)
                val copy = block.toList()
                assertFalse(current in copy)
                block.clear()
                queued.addAll(dest, copy)
            }
            val expected = original.filterNot { it != current && it in selected }.toMutableList()
            expected.addAll(expected.indexOf(current) + 1, selected.filterNot { it == current })
            assertEquals(expected, queued)
            assertEquals(expected, QueueEdits.ordered(original, current, selected))
            for ((start, end, dest) in QueueEdits.inverse(QueueEdits.next(size, current, selected))) {
                val block = queued.subList(start, end)
                val copy = block.toList()
                assertFalse(current in copy)
                block.clear()
                queued.addAll(dest, copy)
            }
            assertEquals(original, queued)
            val removed = original.toMutableList()
            val ranges = QueueEdits.ranges(selected - current)
            for (range in ranges.asReversed()) removed.subList(range.first, range.last + 1).clear()
            assertTrue(current in removed)
            for (range in ranges) removed.addAll(range.first, original.slice(range))
            assertEquals(original, removed)
        }
    }

    @Test fun groupsLongRunsAndRejectsStaleIndices() {
        val moves = QueueEdits.next(2000, 500, (600..1999).toSet())
        assertEquals(listOf(QueueEdits.Move(600, 2000, 501)), moves)
        assertThrows(IllegalArgumentException::class.java) { QueueEdits.next(3, 2, setOf(3)) }
    }
}
