'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { apply, check, diff, equal, group, local, preview, project, record, resolve, sanitize,
  scopes, supported, updated, validKey } = require('./collection-delta');

const limit = 8 * 1024 * 1024;
const keys = Object.keys;
const select = (values, patch) => Object.fromEntries(keys(patch).map(k => [k, values[k] ?? null]));
const fresh = () => ({ base: {}, revision: '', scope: [], at: 0 });
const validScope = s => Array.isArray(s) && s.length > 0 && s.length <= scopes.length &&
  s.every(v => scopes.includes(v)) && new Set(s).size === s.length;

// 基线可能含已断开的离线副本。这里仅检查结构，真正写入时再核对该设备的文件授权。
const ticketId = s => typeof s === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
const keyList = list => Array.isArray(list) && list.every(validKey);
function verifyRecords(entries, nullable, scope) {
  check(record(entries), 'storage');
  for (const [key, value] of Object.entries(entries)) {
    check(validKey(key) && (nullable || value !== null) && (!scope || scope.includes(group(key))), 'storage');
    sanitize(key, value);
  }
}
function verifyPair(before, after, scope) {
  verifyRecords(before, true, scope);
  verifyRecords(after, true, scope);
  check(keys(before).length === keys(after).length && keys(before).every(k => Object.hasOwn(after, k)), 'storage');
}
function verifyJournal(data) {
  check(data?.version === 2 && record(data.peers) && keyList(data.deleted)
    && (data.retired === undefined || keyList(data.retired))
    && (data.migrated === undefined || typeof data.migrated === 'boolean'), 'storage');
  for (const peer of Object.values(data.peers)) {
    check(record(peer) && Number.isSafeInteger(peer.at) && peer.at >= 0
      && (peer.deferred === undefined || keyList(peer.deferred)), 'storage');
    verifyRecords(peer.base, false);
    if (peer.revision === '') {
      check(Array.isArray(peer.scope) && !peer.scope.length && !keys(peer.base).length, 'storage');
    } else check(ticketId(peer.revision) && validScope(peer.scope), 'storage');
    if (peer.undo != null) verifyPair(peer.undo.before, peer.undo.after);
    const tx = peer.pending;
    if (tx != null) {
      check(ticketId(tx.ticket) && tx.ticket !== peer.revision && validScope(tx.scope)
        && typeof tx.reset === 'boolean' && (tx.reset || peer.revision)
        && (tx.written === undefined || typeof tx.written === 'boolean')
        && (tx.deferred === undefined || keyList(tx.deferred)), 'storage');
      verifyPair(tx.before, tx.patch, tx.scope);
    }
  }
}

// 未勾选的类别可能正随播放变化。只核对本次预览范围，实际写入仍在最新整份曲库上打补丁。
function scopedView(view, scope) {
  return {
    values: Object.fromEntries(Object.entries(view.values).filter(([k]) => scope.includes(group(k)))),
    blocked: new Set([...view.blocked].filter(k => scope.includes(group(k)))),
    listNames: scope.includes('playlists') ? view.listNames : null,
    unmatched: scope.includes('favorites') ? view.unmatched : null
  };
}

async function save(file, value) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true });
    await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

// 只持久化允许同步的字段。设备身份来自已验证的连接，不采信请求里的名称或设备号。
function createCollectionSession({ directory, read, write }) {
  const file = path.join(directory, 'collection-v2.json');
  let db, tail = Promise.resolve();
  const previews = new Map();
  const requests = new Set();
  async function load() {
    if (db) return db;
    try {
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      verifyJournal(data);
      db = data;
    } catch (e) {
      check(e.code === 'ENOENT', 'storage');
      db = { version: 2, peers: {}, deleted: [] };
    }
    return db;
  }
  async function put(id, peer, deleted = db.deleted) {
    const peers = { ...db.peers };
    if (peer) peers[id] = peer;
    else delete peers[id];
    // 解除配对不应让旧版合并重新生效。只保留失去共同版本的条目标识，不保留设备资料和歌曲内容。
    const retired = new Set(db.retired);
    const previous = db.peers[id];
    if (previous) {
      for (const k of keys(previous.base)) if (!peer || !Object.hasOwn(peer.base, k)) retired.add(k);
    }
    if (peer) for (const k of keys(peer.base)) retired.delete(k);
    const migrated = !!(db.migrated || previous || peer || deleted.length);
    const next = { ...db, peers, deleted, migrated, retired: [...retired] };
    await save(file, next);
    db = next;
  }
  function serial(fn) {
    const work = tail.then(async () => { await load(); return fn(); });
    tail = work.catch(() => {});
    return work;
  }
  function active(id) {
    const item = previews.get(id);
    if (item && item.expires > Date.now()) return item;
    previews.delete(id);
  }
  function status(id) {
    const p = db?.peers[id], item = active(id);
    return { at: p?.at || 0, undo: !!p?.undo, pending: !!p?.pending, requested: requests.has(id),
      ticket: item?.ticket || '', count: item?.plan.rows.length || 0, sent: !!item?.decisions };
  }
  function reset(id) {
    if (id) { previews.delete(id); requests.delete(id); }
    else { previews.clear(); requests.clear(); }
  }
  function protect(pc) {
    const deleted = new Set(db.deleted);
    // 另一台长期离线或新配对的手机也不能静默带回电脑已经移除的记录。
    for (const key of db.retired || []) if (!Object.hasOwn(pc, key)) deleted.add(key);
    for (const other of Object.values(db.peers)) {
      for (const key of keys(other.base)) if (!Object.hasOwn(pc, key)) deleted.add(key);
    }
    return deleted;
  }
  function planFor(id, peer, data, body, paths, lists) {
    const { scope, revision, changes, blocked, deleted } = body;
    check(validScope(scope) && record(changes) && Array.isArray(blocked) && Array.isArray(deleted));
    check(revision === peer.revision || revision === '', 'stale');
    const base = revision ? peer.base : {};
    const first = !revision || scope.some(s => !peer.scope.includes(s));
    const pc = project(data, paths, lists);
    const tombstones = protect(pc.values);
    const ids = new Set(paths.values());
    // 设备端排除的键不写入电脑快照，否则确认时同一份曲库也会被误判为已变化。
    const excluded = new Set(pc.blocked);
    for (const k of blocked) { check(validKey(k) && scope.includes(group(k))); excluded.add(k); }
    for (const k of deleted) { check(validKey(k) && scope.includes(group(k))); tombstones.add(k); }
    const phone = { ...base };
    for (const [k, v] of Object.entries(changes)) {
      check(validKey(k) && scope.includes(group(k)) && (v !== null || Object.hasOwn(base, k)));
      if (v === null) delete phone[k];
      else phone[k] = sanitize(k, v);
    }
    const plan = preview({ base, scope, pc: pc.values, phone, blocked: excluded, deleted: tombstones, ids, lists });
    // 手动跳过后，即使下次自动同步时已无冲突，也必须等用户重新选择。
    const deferred = new Set(peer.deferred);
    for (const row of plan.rows) if (deferred.has(row.key)) row.pick = 'skip';
    const ticket = randomUUID();
    // 只向对端发送已允许交换的标识。未授权曲目名称只在所属设备上展示。
    const result = { ticket, first, rows: plan.rows, excluded: plan.excluded, excludedKeys: plan.excludedKeys, common: plan.common };
    check(Buffer.byteLength(JSON.stringify(result)) < limit - 128, 'limit');
    previews.set(id, { ticket, plan, first, phone, pc, tombstones, scope, paths, lists, revision, expires: Date.now() + 10 * 60000 });
    requests.delete(id);
    return result;
  }
  async function applyPending(id, peer, context) {
    const { valid, paths, lists } = context;
    const tx = peer.pending;
    check(tx, 'stale');
    check(valid(), 'denied');
    const ids = new Set(paths.values());
    for (const [k, v] of Object.entries(tx.patch)) {
      check(supported(k, v, ids, lists) && supported(k, tx.before[k], ids, lists), 'stale');
    }
    if (!tx.written) {
      const data = await read();
      const pc = project(data, paths, lists);
      for (const [k, v] of Object.entries(tx.patch)) {
        check(!pc.blocked.has(k) &&
          (equal(k, pc.values[k], tx.before[k]) || equal(k, pc.values[k], v)), 'stale');
      }
      const changes = diff(pc.values, tx.patch);
      check(valid(), 'denied');
      if (keys(changes).length) await write(data, apply(data, changes, paths), valid);
      await put(id, { ...peer, pending: { ...tx, written: true } });
    }
    check(valid(), 'denied');
    return { ticket: tx.ticket, patch: tx.patch };
  }
  async function handle(id, body, context) {
    const { paths, lists, valid } = context;
    check(valid(), 'denied');
    const peer = db.peers[id] || fresh();
    check(body?.version === 2);
    switch (body.op) {
      case 'hello':
        return { revision: peer.revision, at: peer.at, scope: peer.scope, requested: requests.has(id),
          pending: peer.pending?.ticket || '', localLists: lists, copies: [...paths.values()] };
      case 'preview': {
        check(!peer.pending, 'pending');
        const data = await read();
        check(valid(), 'denied');
        return planFor(id, peer, data, body, paths, lists);
      }
      case 'decisions': {
        const item = active(id);
        check(item && item.ticket === body.ticket, 'stale');
        return { choices: item.decisions ?? null };
      }
      case 'commit': {
        const item = active(id);
        check(!peer.pending && item && item.ticket === body.ticket, 'stale');
        const data = await read();
        check(valid() && active(id) === item, 'denied');
        const now = project(data, paths, lists);
        check(item.lists === lists && isDeepStrictEqual(item.paths, paths) &&
          isDeepStrictEqual(scopedView(item.pc, item.scope), scopedView(now, item.scope)), 'stale');
        const protectedNow = protect(now.values);
        check(item.plan.rows.every(row => !protectedNow.has(row.key) || item.tombstones.has(row.key)), 'stale');
        if (body.auto) check(!item.first && record(body.choices) && !keys(body.choices).length, 'invalid');
        const patch = resolve(item.plan, body.choices);
        const before = select(now.values, patch);
        // 写入任何一端前先保存恢复所需的信息。确认丢失时用同一个编号重发结果。
        const deferred = new Set(peer.deferred);
        for (const key of keys(patch)) deferred.delete(key);
        for (const [key, choice] of Object.entries(body.choices)) if (choice === 'skip') deferred.add(key);
        const pending = { ticket: item.ticket, patch, before, scope: item.scope, reset: !item.revision, deferred: [...deferred] };
        check(Buffer.byteLength(JSON.stringify(patch)) < limit - 128, 'limit');
        const changes = diff(now.values, patch);
        if (keys(changes).length) apply(data, changes, paths);
        check(valid(), 'denied');
        await put(id, { ...peer, pending });
        previews.delete(id);
        return applyPending(id, db.peers[id], context);
      }
      case 'resume':
        check(peer.pending?.ticket && peer.pending.ticket === body.ticket, 'stale');
        return applyPending(id, peer, context);
      case 'ack': {
        if (peer.revision && peer.revision === body.ticket) return { revision: peer.revision };
        const tx = peer.pending;
        check(tx?.written && tx.ticket === body.ticket, 'stale');
        const base = updated(tx.reset ? {} : peer.base, tx.patch);
        const after = diff(tx.before, tx.patch);
        const undo = keys(after).length ? { before: select(tx.before, after), after } : peer.undo;
        const deleted = new Set(db.deleted);
        for (const [k, v] of Object.entries(tx.patch)) {
          if (v === null) deleted.add(k);
          else deleted.delete(k);
        }
        await put(id, { base, scope: tx.scope, revision: tx.ticket, at: Date.now(), undo,
          deferred: tx.deferred ?? peer.deferred ?? [] }, [...deleted]);
        return { revision: tx.ticket };
      }
      case 'cancel': {
        check(peer.pending && peer.pending.ticket === body.ticket, 'stale');
        const tx = peer.pending;
        const after = diff(tx.before, tx.patch);
        const deleted = new Set([...db.deleted, ...keys(tx.patch)]);
        await put(id, { ...fresh(), deferred: peer.deferred ?? [],
          undo: keys(after).length ? { before: select(tx.before, after), after } : peer.undo }, [...deleted]);
        reset(id);
        return {};
      }
      default: check(false);
    }
  }
  function review(id, action, ticket, choices, valid = () => true) {
    check(valid(), 'denied');
    if (action === 'request') {
      requests.add(id);
      return {};
    }
    const item = active(id);
    check(item && item.ticket === ticket, 'stale');
    if (action === 'send') {
      resolve(item.plan, choices);
      item.decisions = choices;
      return {};
    }
    const skipped = item.plan.excludedKeys.map(key => ({
      type: key[0], label: item.pc.listNames.get(key) || (key[0] === 'p' ? '手机歌单' : '离线曲目')
    }));
    if (item.scope.includes('favorites')) {
      for (const label of item.pc.unmatched) skipped.push({ type: 'f', label });
    }
    return { rows: item.plan.rows, excluded: skipped.length, skipped, choices: item.decisions };
  }
  async function restore(id, paths, lists, commit, valid = () => true) {
    check(valid(), 'denied');
    const peer = db.peers[id];
    check(peer?.undo && !peer.pending, 'stale');
    const data = await read(), pc = project(data, paths, lists);
    check(valid(), 'denied');
    const { before, after } = peer.undo;
    const ids = new Set(paths.values());
    const rows = keys(before).filter(k => !pc.blocked.has(k) && equal(k, pc.values[k], after[k])
        && supported(k, before[k], ids, lists) && supported(k, after[k], ids, lists))
      .map(key => ({ key, pc: after[key], phone: before[key], kind: 'restore' }));
    if (commit) {
      check(rows.length && isDeepStrictEqual(rows, commit), 'stale');
      await write(data, apply(data, Object.fromEntries(rows.map(row => [row.key, row.phone])), paths), valid);
      await put(id, { ...peer, undo: null });
      reset(id);
    }
    return { rows, excluded: keys(before).length - rows.length };
  }
  return {
    status, reset, load: () => serial(() => true),
    exchange: (id, body, context) => serial(() => handle(id, body, context)),
    review: (...args) => serial(() => review(...args)),
    restore: (...args) => serial(() => restore(...args)),
    legacy: fn => serial(() => {
      check(!db.migrated && !keys(db.peers).length && !db.deleted.length, 'legacy');
      return fn();
    }),
    forget: id => {
      reset(id);
      return serial(() => {
        const tx = db.peers[id]?.pending;
        return put(id, null, tx ? [...new Set([...db.deleted, ...keys(tx.patch)])] : db.deleted);
      });
    }
  };
}

module.exports = { createCollectionSession };
