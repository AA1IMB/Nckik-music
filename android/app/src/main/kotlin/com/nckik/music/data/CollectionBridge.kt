package com.nckik.music.data

import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*

@Serializable
internal data class CollectionUndo(val before: Records, val after: Records)

@Serializable
internal data class CollectionIntent(
    val ticket: String, val scope: Set<String>, val reset: Boolean, val before: Records, val patch: Records,
)

@Serializable
internal data class CollectionBook(
    val revision: String = "", val base: Records = emptyMap(), val scope: Set<String> = emptySet(),
    val deleted: Set<String> = emptySet(), val at: Long = 0, val undo: CollectionUndo? = null,
    val intent: CollectionIntent? = null,
)

private val ticketId = Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")

// 防止只剩一侧的恢复点把缺失字段解释成删除。范围收窄后，旧基线仍可含暂未勾选的类别。
private fun CollectionBook.verify() {
    fun validScope(values: Set<String>) = values.isNotEmpty() && CollectionDelta.scopes.containsAll(values)
    fun pair(before: Records, after: Records, allowed: Set<String>? = null) {
        require(before.keys == after.keys)
        for ((k, v) in before) {
            require(allowed == null || CollectionDelta.scope(k) in allowed)
            CollectionDelta.validStored(k, v)
            CollectionDelta.validStored(k, after.getValue(k))
        }
    }
    require(at >= 0 && if (revision.isEmpty()) scope.isEmpty() else ticketId.matches(revision) && validScope(scope))
    for ((k, v) in base) {
        require(!v.absent())
        CollectionDelta.validStored(k, v)
    }
    for (k in deleted) CollectionDelta.validStored(k, JsonNull)
    undo?.let { pair(it.before, it.after) }
    intent?.let {
        require(ticketId.matches(it.ticket) && validScope(it.scope) && (it.reset || revision.isNotEmpty()))
        pair(it.before, it.patch, it.scope)
    }
}

// 只存增量所需的可移植字段。曲库检查点与配对密码、设备设置、普通备份相互隔离。
internal class CollectionJournal(private val dir: File) {
    private fun file(pin: String): File {
        require(Regex("[a-f0-9]{64}").matches(pin))
        return File(dir, "collection-$pin.json")
    }
    fun started() = dir.listFiles().orEmpty().any { it.name.startsWith("collection-") && it.extension == "json" }
    fun read(pin: String): CollectionBook {
        val f = file(pin)
        if (!f.exists()) return CollectionBook()
        return try {
            Json.decodeFromString<CollectionBook>(f.readText()).also { it.verify() }
        } catch (_: Exception) {
            throw LanTransferException("无法读取同步记录，请检查手机存储后重试")
        }
    }
    fun save(pin: String, book: CollectionBook) {
        Files.createDirectories(dir.toPath())
        val pending = File.createTempFile("sync-", ".tmp", dir)
        try {
            pending.outputStream().use {
                it.write(Json.encodeToString(book).toByteArray())
                it.fd.sync()
            }
            Files.move(pending.toPath(), file(pin).toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            pending.delete()
        }
    }
}

internal data class CollectionPlan(
    val pin: String, val ticket: String, val scope: Set<String>, val revision: String,
    val first: Boolean, val rows: List<SyncRow>, val excluded: Int, val common: Records,
    val current: CollectionView, val accepted: Set<String>, val localLists: Boolean,
    val restore: Boolean = false, val skipped: List<Pair<Char, String>> = emptyList(),
) {
    val needsReview get() = rows.count { it.pick == "skip" }
    fun selected(choices: Map<String, String>): Records = buildMap {
        if (choices.isNotEmpty()) require(rows.mapTo(mutableSetOf()) { it.key }.containsAll(choices.keys))
        putAll(common)
        for (row in rows) {
            val pick = choices[row.key] ?: row.pick
            require(pick in row.options)
            when (pick) {
                "pc" -> put(row.key, row.pc)
                "phone" -> put(row.key, row.phone)
                "copy" -> {
                    put(row.key, row.pc)
                    val copy = row.phone.jsonObject
                    put(row.copyKey, JsonObject(copy + ("name" to JsonPrimitive(copy.syncText("name").take(55) + "（副本）"))))
                }
            }
        }
    }
}

private fun stale(): Nothing = throw LanTransferException("曲库已变更，请重新预览")
private fun Records.select(keys: Set<String>) = keys.associateWith { this[it] ?: JsonNull }
private fun Records.patch(values: Records) = (this + values).filterValues { !it.absent() }

// 播放电台等操作可能更新未选择的类别，保留这些本机变化，不让无关操作打断预览。
private fun CollectionView.inScope(scope: Set<String>) = CollectionView(
    values.filterKeys { CollectionDelta.scope(it) in scope },
    blocked.filterTo(mutableSetOf()) { CollectionDelta.scope(it) in scope },
    if ("playlists" in scope) listNames else emptyMap(),
    if ("favorites" in scope) unmatched else emptyList(),
)

internal class CollectionBridge(
    private val journal: CollectionJournal,
    private val read: () -> PhoneCollection,
    private val write: suspend (PhoneCollection, PhoneCollection) -> Unit,
    private val exchange: (LanLinkTarget, JsonObject) -> JsonObject = LanLinkClient::collectionDelta,
) {
    private val json = Json { ignoreUnknownKeys = true }

    private fun send(target: LanLinkTarget, op: String, copies: Set<String> = emptySet(),
                     details: JsonObjectBuilder.() -> Unit = {}) = exchange(target, buildJsonObject {
        put("version", 2)
        put("op", op)
        if (copies.isNotEmpty()) put("copies", JsonArray(copies.map(::JsonPrimitive)))
        details()
    })

    // 自动同步只能处理没有争议的记录。首次配对或新增同步范围必须先由用户确认。
    suspend fun preview(target: LanLinkTarget, scope: Set<String>, auto: Boolean = false): CollectionPlan {
        require(scope.isNotEmpty() && CollectionDelta.scopes.containsAll(scope))
        var book = journal.read(target.pin)
        var data = read()
        var hello = send(target, "hello", data.copies.keys)
        val pending = hello.syncText("pending")
        if (pending.isNotEmpty() || book.intent != null) {
            // 丢失确认时只补收据，未能确认的写入由用户手动继续。每次最多恢复一次。
            if (auto && pending.isNotEmpty() && (pending != book.revision || book.intent?.ticket != pending))
                throw LanTransferException("请在设备互联中继续上次同步")
            recover(target, book, pending, hello.syncText("revision"))
            book = journal.read(target.pin)
            data = read()
            hello = send(target, "hello", data.copies.keys)
            if (hello.syncText("pending").isNotEmpty() || book.intent != null)
                throw LanTransferException("上次同步未完成，请重新核对两端记录")
        }
        val revision = hello.syncText("revision").takeIf { it == book.revision }.orEmpty()
        if (auto && (revision.isEmpty() || !book.scope.containsAll(scope))) {
            throw LanTransferException("请先在设备互联中预览并确认同步范围")
        }
        val accepted = hello.getValue("copies").jsonArray.map { it.jsonPrimitive.content }.toSet()
        require(data.copies.keys.containsAll(accepted))
        val localLists = hello.getValue("localLists").jsonPrimitive.boolean
        val view = CollectionDelta.project(data, accepted, localLists)
        val base = if (revision.isEmpty()) emptyMap() else book.base
        val changes = CollectionDelta.diff(base, view.values, scope, view.blocked)
        val result = send(target, "preview", accepted) {
            put("scope", JsonArray(scope.map(::JsonPrimitive)))
            put("revision", revision)
            put("changes", JsonObject(changes))
            put("blocked", JsonArray(view.blocked.filter { CollectionDelta.scope(it) in scope }.map(::JsonPrimitive)))
            put("deleted", JsonArray(book.deleted.filter { CollectionDelta.scope(it) in scope }.map(::JsonPrimitive)))
        }
        // 未匹配的名称只从本机读取，避免把私人曲目或路径发给电脑。
        val excluded = result.getValue("excluded").jsonPrimitive.int
        val skipped = buildList {
            for (entry in result["excludedKeys"]?.jsonArray.orEmpty()) {
                val key = entry.jsonPrimitive.content
                require(CollectionDelta.scope(key) in scope)
                val label = view.listNames[key]?.ifBlank { null } ?: if (key.startsWith("p|")) "电脑歌单" else "离线曲目"
                add(key.first() to label)
            }
            if ("favorites" in scope) for (label in view.unmatched) add('f' to label)
        }
        val plan = CollectionPlan(target.pin, result.syncText("ticket"), scope, revision,
            result.getValue("first").jsonPrimitive.boolean, json.decodeFromJsonElement(result.getValue("rows")),
            excluded + if ("favorites" in scope) view.unmatched.size else 0,
            result.getValue("common").jsonObject, view, accepted, localLists, skipped = skipped)
        validate(plan, base)
        return plan
    }

    private fun validate(plan: CollectionPlan, base: Records) {
        require(ticketId.matches(plan.ticket))
        val seen = hashSetOf<String>()
        fun check(key: String, value: JsonElement) {
            require(key !in plan.current.blocked && CollectionDelta.scope(key) in plan.scope)
            CollectionDelta.valid(key, value, plan.accepted, plan.localLists)
        }
        for ((key, value) in plan.common) {
            check(key, value)
            require(seen.add(key) && CollectionDelta.same(key, plan.current.values[key], value))
        }
        for (row in plan.rows) {
            val k = row.key
            check(k, row.pc)
            check(k, row.phone)
            require(seen.add(k) && CollectionDelta.same(k, plan.current.values[k], row.phone))
            require(row.kind in setOf("add", "edit", "remove", "conflict"))
            require(!CollectionDelta.same(k, row.pc, row.phone))
            require(row.pick in setOf("pc", "phone", "skip") && row.pick in row.options)
            if (row.kind == "conflict") {
                require(row.pick == "skip" && row.suggested == "skip")
            } else {
                // 独立核对建议方向和风险。禁止把删除、清除配词或减少重复项伪装为普通修改。
                require(row.suggested in setOf("pc", "phone"))
                val from = if (row.suggested == "pc") row.pc else row.phone
                val to = if (row.suggested == "pc") row.phone else row.pc
                require(CollectionDelta.same(k, base[k], to))
                val loss = from.absent() || (k[0] == 'p' && !to.absent() && CollectionDelta.removes(to, from)) ||
                    (k[0] == 'b' && from.jsonObject["disabled"] == JsonPrimitive(true))
                require(row.kind == when { loss -> "remove"; to.absent() -> "add"; else -> "edit" })
                require(row.pick == "skip" || (!loss && row.pick == row.suggested))
            }
            if (row.copyKey.isNotBlank()) {
                require(row.kind == "conflict" && k.startsWith("p|") && !row.pc.absent() && !row.phone.absent())
                require(row.copyKey.startsWith("p|") && row.copyKey !in plan.current.values && seen.add(row.copyKey))
                check(row.copyKey, row.phone)
            }
        }
    }

    fun decisions(target: LanLinkTarget, plan: CollectionPlan): Map<String, String>? {
        if (target.pin != plan.pin) stale()
        val answer = send(target, "decisions") { put("ticket", plan.ticket) }["choices"]
        return if (answer.absent()) null else answer!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
            .also { plan.selected(it) }
    }

    suspend fun commit(target: LanLinkTarget, plan: CollectionPlan, choices: Map<String, String>, auto: Boolean = false) {
        if (target.pin != plan.pin || plan.restore) stale()
        require(!auto || (!plan.first && choices.isEmpty()))
        val data = read()
        val phone = CollectionDelta.project(data, plan.accepted, plan.localLists)
        if (phone.inScope(plan.scope) != plan.current.inScope(plan.scope) || !data.copies.keys.containsAll(plan.accepted)) stale()
        val patch = plan.selected(choices)
        val book = journal.read(target.pin)
        if (book.intent != null || plan.revision.isNotEmpty() && book.revision != plan.revision) stale()
        val intent = CollectionIntent(plan.ticket, plan.scope, plan.revision.isEmpty(), phone.values.select(patch.keys), patch)
        // 先检查上限，再发送确认；应用退出后仅允许继续已选中的变更。
        CollectionDelta.apply(data, patch.filter { (k, v) -> !CollectionDelta.same(k, phone.values[k], v) })
        journal.save(target.pin, book.copy(intent = intent))
        val receipt = send(target, "commit", plan.accepted) {
            put("ticket", plan.ticket)
            put("auto", auto)
            put("choices", JsonObject(choices.mapValues { JsonPrimitive(it.value) }))
        }
        finish(target, book, intent, receipt)
    }

    private suspend fun recover(target: LanLinkTarget, book: CollectionBook, pending: String, serverRevision: String) {
        val tx = book.intent
        if (pending.isEmpty()) {
            if (tx != null && serverRevision == tx.ticket) {
                finish(target, book, tx, null)
            } else journal.save(target.pin, book.copy(intent = null))
            return
        }
        if (tx == null || pending != tx.ticket) throw LanTransferException("两端进度不一致，请重新核对变更")
        finish(target, book, tx, send(target, "resume", read().copies.keys) { put("ticket", tx.ticket) })
    }

    fun restart(target: LanLinkTarget) {
        val book = journal.read(target.pin)
        val pending = send(target, "hello").syncText("pending")
        if (pending.isNotEmpty()) send(target, "cancel") { put("ticket", pending) }
        journal.save(target.pin, book.copy(revision = "", scope = emptySet(), intent = null,
            deleted = book.deleted + book.intent?.patch.orEmpty().keys))
    }

    private suspend fun finish(target: LanLinkTarget, book: CollectionBook, tx: CollectionIntent, receipt: JsonObject?) {
        if (receipt != null) {
            require(receipt.syncText("ticket") == tx.ticket && receipt["patch"] == JsonObject(tx.patch))
        }
        if (book.revision == tx.ticket) {
            // 上次已经写入手机。断线后用户可能又改了歌单，绝不能用上次的结果回放覆盖。
            if (receipt != null) acknowledge(target, tx.ticket)
            journal.save(target.pin, book.copy(intent = null))
            return
        }
        val data = read()
        val current = CollectionDelta.project(data, data.copies.keys, true)
        val changes = tx.patch.filter { (k, v) ->
            if (k in current.blocked) stale()
            val stored = current.values[k]
            if (!CollectionDelta.same(k, stored, tx.before[k]) && !CollectionDelta.same(k, stored, v)) stale()
            !CollectionDelta.same(k, stored, v)
        }
        if (changes.isNotEmpty()) write(data, CollectionDelta.apply(data, changes))
        val changed = tx.patch.filter { (k, v) -> !CollectionDelta.same(k, tx.before[k], v) }
        val undo = if (changed.isEmpty()) book.undo else CollectionUndo(tx.before.select(changed.keys), changed)
        val base = if (tx.reset) emptyMap() else book.base
        val next = CollectionBook(tx.ticket, base.patch(tx.patch), tx.scope,
            (book.deleted - tx.patch.keys) + tx.patch.filterValues { it.absent() }.keys, System.currentTimeMillis(), undo)
        // 先持久化待确认状态。若回包丢失，重启时用同一编号核对，不再执行一遍。
        journal.save(target.pin, next.copy(intent = tx))
        if (receipt != null) acknowledge(target, tx.ticket)
        journal.save(target.pin, next)
    }

    private fun acknowledge(target: LanLinkTarget, ticket: String) {
        val ack = send(target, "ack") { put("ticket", ticket) }
        require(ack.syncText("revision") == ticket)
    }

    fun restorePlan(pin: String): CollectionPlan {
        val book = journal.read(pin)
        if (book.intent != null) throw LanTransferException("请先继续上次同步")
        val undo = book.undo ?: throw LanTransferException("暂无可恢复的记录，请先同步曲库")
        val data = read()
        val current = CollectionDelta.project(data, data.copies.keys, true)
        val rows = undo.before.mapNotNull { (k, before) ->
            if (k in current.blocked || !CollectionDelta.same(k, current.values[k], undo.after[k]) ||
                runCatching { CollectionDelta.valid(k, before, data.copies.keys, true) }.isFailure) null
            else SyncRow(k, "restore", before, undo.after.getValue(k), "pc")
        }
        return CollectionPlan(pin, "", book.scope, book.revision, false, rows, undo.before.size - rows.size,
            emptyMap(), current, data.copies.keys, true, restore = true)
    }

    suspend fun restore(plan: CollectionPlan) {
        require(plan.restore && plan.rows.isNotEmpty())
        val data = read()
        val current = restorePlan(plan.pin)
        if (current != plan || current.current != CollectionDelta.project(data, data.copies.keys, true)) stale()
        val book = journal.read(plan.pin)
        write(data, CollectionDelta.apply(data, plan.selected(emptyMap())))
        journal.save(plan.pin, book.copy(undo = null))
    }
}
