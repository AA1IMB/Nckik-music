package com.nckik.music.core

import kotlinx.serialization.Serializable

object OfflineAlbumDiff {
    private val lan = Regex("lan:[a-f0-9]{24}")
    private val copyId = Regex("pcfile:([a-f0-9]{64}):([a-f0-9]{24})")

    @Serializable
    data class PcItem(
        val id: String, val size: Long, val sha256: String, val ext: String, val etag: String = "",
        val title: String = "", val artist: String = "", val album: String = "",
        val discNumber: Int = 0, val trackNumber: Int = 0
    )

    @Serializable
    data class PhoneCopy(
        val id: String, val fileSize: Long, val ext: String, val fileExists: Boolean,
        val pcTrackId: String = "", val sha256: String = "",
        val title: String = "", val artist: String = "", val album: String = "",
        val discNumber: Int = 0, val trackNumber: Int = 0
    )

    data class Entry(val pcTrackId: String, val pc: PcItem?, val phone: PhoneCopy?)
    data class Diff(
        val missing: List<Entry>, val added: List<Entry>, val changed: List<Entry>,
        val phoneOnly: List<Entry>, val unchanged: List<Entry>
    ) {
        val addedBytes = added.sumOf { it.pc!!.size }
        val changedBytes = changed.sumOf { it.pc!!.size }
        val missingBytes = missing.sumOf { it.pc!!.size }
        val totalDiffCount = missing.size + added.size + changed.size + phoneOnly.size
        val hasChanges = totalDiffCount > 0
        val hasTransferableChanges = totalDiffCount > phoneOnly.size
        val defaultSelectedIds = defaultSelection(this)
    }

    @Serializable
    data class Selection(
        val selectedIds: List<String>, val missingIds: List<String>, val addedIds: List<String>,
        val changedIds: List<String>, val estimatedBytes: Long, val needsOverwriteConfirm: Boolean
    )

    private fun disc(n: Int) = if (n > 0) n else 1
    private fun track(n: Int) = if (n > 0) n else Int.MAX_VALUE
    private fun ext(s: String) = s.trim().lowercase().removePrefix(".")

    // 完全一致的有效副本优先，其次选摘要一致的有效副本。
    private fun rank(pc: PcItem, phone: PhoneCopy) = when {
        !phone.fileExists -> 0
        phone.sha256 != pc.sha256 -> 1
        phone.fileSize != pc.size || ext(phone.ext) != ext(pc.ext) -> 2
        else -> 3
    }

    fun classifyOfflineAlbumDiff(pcItems: List<PcItem>, phoneCopies: List<PhoneCopy>): Diff {
        val copies = phoneCopies.sortedWith(compareBy({ disc(it.discNumber) }, { track(it.trackNumber) }))
            .mapNotNull { row ->
                val (hash, suffix) = copyId.matchEntire(row.id)?.destructured ?: return@mapNotNull null
                val key = "lan:$suffix"
                if (row.pcTrackId.isNotEmpty() && row.pcTrackId != key) return@mapNotNull null
                row.copy(pcTrackId = key, sha256 = row.sha256.ifEmpty { hash })
            }.groupBy { it.pcTrackId }.toMutableMap()
        val missing = mutableListOf<Entry>()
        val changed = mutableListOf<Entry>()
        val added = mutableListOf<Entry>()
        val unchanged = mutableListOf<Entry>()
        pcItems.sortedWith(compareBy({ disc(it.discNumber) }, { track(it.trackNumber) }))
            .filter { lan.matches(it.id) }.distinctBy { it.id }.forEach { pc ->
                val phone = copies.remove(pc.id)?.maxByOrNull { rank(pc, it) }
                val group = when {
                    phone == null -> added
                    !phone.fileExists -> missing
                    rank(pc, phone) == 3 -> unchanged
                    else -> changed
                }
                group.add(Entry(pc.id, pc, phone))
            }
        val phoneOnly = copies.map { (key, rows) ->
            Entry(key, null, rows.firstOrNull { it.fileExists } ?: rows.first())
        }
        return Diff(missing, added, changed, phoneOnly, unchanged)
    }

    fun defaultSelection(diff: Diff) = diff.missing.map { it.pcTrackId }

    fun summarizeSelection(diff: Diff, selectedIds: Collection<String>): Selection {
        val wanted = selectedIds.toSet()
        fun select(rows: List<Entry>) = rows.filter { it.pcTrackId in wanted }
        val missing = select(diff.missing)
        val added = select(diff.added)
        val changed = select(diff.changed)
        val all = missing + added + changed
        return Selection(all.map { it.pcTrackId }, missing.map { it.pcTrackId }, added.map { it.pcTrackId },
            changed.map { it.pcTrackId }, all.sumOf { it.pc!!.size }, changed.isNotEmpty())
    }

    @Serializable
    data class Check(val ok: Boolean, val code: String? = null, val message: String? = null)

    fun checkDiffPreconditions(
        albumId: String, phoneOwners: Collection<String?>, connectedOwner: String?, pcSupported: Boolean, pcOnline: Boolean
    ): Check = when {
        !lan.matches(albumId) || connectedOwner.isNullOrBlank() || phoneOwners.isEmpty() ||
            phoneOwners.any { it != connectedOwner } ->
            Check(false, "UNKNOWN_SOURCE", "来源不明或非当前已配对电脑，暂时无法核对")
        !pcOnline -> Check(false, "PC_OFFLINE", "电脑离线或暂不可连接，暂时无法核对")
        !pcSupported -> Check(false, "LEGACY_PC", "当前电脑版本暂不支持差异检查，请使用原有保存入口")
        else -> Check(true)
    }
}
