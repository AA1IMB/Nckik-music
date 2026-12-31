'use strict';

// 同步单位是单个收藏、整张有序歌单、单首歌的配词或偏移。比较共同版本，设备时钟仅用于展示。
const { normalizeUserLists, normalizeLyricBinding } = require('../core/playlist-codec');
const { randomUUID } = require('node:crypto');
const online = /^(?:ne:\d{1,32}|bil:BV[a-zA-Z0-9]{10}(?::\d{1,32})?|qq:[a-zA-Z0-9]{8,24}|kg:[a-fA-F0-9]{32})$/;
const local = /^lan:[a-f0-9]{24}$/;
const listId = /^[A-Za-z0-9_-]{1,100}$/;
const groups = { f: 'favorites', p: 'playlists', b: 'lyrics', o: 'lyrics', r: 'radio', d: 'radio' };
const scopes = [...new Set(Object.values(groups))];
const record = x => x && typeof x === 'object' && !Array.isArray(x);
const song = id => typeof id === 'string' && (online.test(id) || local.test(id));
const validKey = k => typeof k === 'string' && k[1] === '|' && Object.hasOwn(groups, k[0])
  && (k[0] === 'p' ? listId.test(k.slice(2)) : group(k) === 'radio' ? online.test(k.slice(2)) : song(k.slice(2)));
const group = key => groups[key[0]];
const clean = (s, n) => typeof s === 'string' && !/(?:[a-z]:[\\/]|\\|file:|content:|https?:|^\/|[\x00-\x1f])/i.test(s)
  ? s.trim().slice(0, n) : '';
const time = v => Number.isSafeInteger(v) && v >= 0 ? v : 0;
function check(ok, code = 'invalid') {
  if (!ok) throw Object.assign(Error(code), { syncCode: code });
}
function track(t) {
  check(record(t) && song(t.id));
  return { id: t.id, title: clean(t.title, 120) || '未知曲目', artist: clean(t.artist, 80),
    album: clean(t.album, 120), duration: Number.isFinite(t.duration) && t.duration >= 0 ? t.duration : 0,
    addedAt: time(t.addedAt) };
}
function sanitize(key, value) {
  check(validKey(key));
  if (value === null) return null;
  switch (key[0]) {
    case 'f':
      check(value?.id === key.slice(2));
      return track(value);
    case 'p': {
      const name = clean(value?.name, 60);
      check(name && Array.isArray(value.tracks) && value.tracks.length <= 2000);
      return { name, tracks: value.tracks.map(track) };
    }
    case 'o':
      check(Number.isFinite(value) && Math.abs(value) <= 15 && value !== 0 && Math.round(value * 10) / 10 === value);
      return value;
    case 'b': {
      const row = normalizeLyricBinding(value);
      check(row);
      if (row.disabled) return { disabled: true };
      return { key: row.key, saveTr: row.saveTr, title: clean(row.title, 120),
        artist: clean(row.artist, 80), sourceLabel: clean(row.sourceLabel, 40) };
    }
    default:
      check(value === true && online.test(key.slice(2)));
      return true;
  }
}

// 兼容旧曲库缺少歌单的情况。清洗时若丢失记录，不允许把缩水的结果发往其他设备。
function listsIntact(raw) {
  if (!record(raw) || !Array.isArray(raw.favorites)) return false;
  const clean = normalizeUserLists(raw);
  if (raw.favorites.length !== clean.favorites.length) return false;
  if (raw.version === 1 && raw.playlists === undefined) return true;
  return Array.isArray(raw.playlists) && raw.playlists.length === clean.playlists.length &&
    raw.playlists.every((p, i) => Array.isArray(p?.tracks) && p.tracks.length === clean.playlists[i].tracks.length);
}

function settingsIntact(raw) {
  if (!record(raw)) return false;
  const { normalizeLyricBindings, normalizeBilLyricBindings } = require('../core/playlist-codec');
  const { lyricOffsets: offsets = {}, lyricBindings: all = {}, bilLyricBindings: bil = {} } = raw;
  return record(offsets) && Object.values(offsets).every(Number.isFinite) && record(all) && record(bil)
    && Object.keys(all).length === Object.keys(normalizeLyricBindings(all, { allowLocalPath: true })).length
    && Object.keys(bil).length === Object.keys(normalizeBilLyricBindings(bil)).length;
}

// 两端封面、加入时间或艺人别名可能不同，不因显示字段不同覆盖用户的本地资料。
function identity(key, value) {
  if (value == null) return null;
  if (key[0] === 'f') return value.id;
  if (key[0] === 'p') return JSON.stringify([value.name, ...value.tracks.map(t => t.id)]);
  if (key[0] === 'b') return value.disabled ? 'clear' : value.key + ':' + value.saveTr;
  return value;
}
const equal = (key, a, b) => identity(key, a) === identity(key, b);
function supported(key, value, ids, lists) {
  if (key[0] === 'p') return !value || value.tracks.every(t => online.test(t.id) || (lists && ids.has(t.id)));
  return !local.test(key.slice(2)) || ids.has(key.slice(2));
}

// 未映射的离线条目所在歌单整体跳过，不能把局部投影当成移除了其他歌曲。
function project(data, paths = new Map(), lists = false) {
  const values = {}, blocked = new Set(), listNames = new Map(), unmatched = [];
  const id = raw => online.test(raw) ? raw : paths.get(raw);
  for (const row of data.favorites) {
    const key = id(row.id);
    if (key) values['f|' + key] = track({ ...row, id: key });
    else unmatched.push(clean(row.title, 120) || '本机曲目');
  }
  for (const p of data.playlists) {
    if (!listId.test(p.id)) continue;
    const key = 'p|' + p.id;
    listNames.set(key, clean(p.name, 60));
    if (!clean(p.name, 60) || !p.tracks.every(t => online.test(t.id) || (lists && paths.has(t.id)))) {
      blocked.add(key);
      continue;
    }
    values[key] = sanitize(key, { name: p.name, tracks: p.tracks.map(t => ({ ...t, id: id(t.id) })) });
  }
  for (const [k, v] of Object.entries(data.offsets)) {
    if (id(k) && v !== 0 && Number.isFinite(v) && Math.abs(v) <= 15) values['o|' + id(k)] = Math.round(v * 10) / 10;
  }
  for (const [k, v] of Object.entries(data.bindings)) {
    if (id(k) && normalizeLyricBinding(v)) values['b|' + id(k)] = sanitize('b|' + id(k), v);
  }
  for (const k of data.played) if (online.test(k)) values['r|' + k] = true;
  for (const k of data.disliked) if (online.test(k)) values['d|' + k] = true;
  return { values, blocked, listNames, unmatched };
}

function removesTracks(a, b) {
  const counts = new Map();
  for (const t of b.tracks) counts.set(t.id, (counts.get(t.id) || 0) + 1);
  for (const t of a.tracks) {
    if (!counts.get(t.id)) return true;
    counts.set(t.id, counts.get(t.id) - 1);
  }
  return false;
}

function preview({ base, pc, phone, scope, blocked = new Set(), deleted = new Set(), ids = new Set(), lists = false }) {
  const rows = [], common = {}, excluded = new Set();
  const keys = new Set([...Object.keys(base), ...Object.keys(pc), ...Object.keys(phone), ...blocked]);
  for (const key of keys) {
    if (!scope.includes(group(key))) continue;
    const a = pc[key] ?? null, b = phone[key] ?? null, old = base[key] ?? null;
    if (blocked.has(key) || [a, b, old].some(v => !supported(key, v, ids, lists))) {
      excluded.add(key);
      continue;
    }
    if (equal(key, a, b)) {
      if (!equal(key, a, old)) common[key] = a;
      continue;
    }
    const pcEdited = !equal(key, a, old), phoneEdited = !equal(key, b, old);
    const conflict = (pcEdited && phoneEdited) || (!old && deleted.has(key));
    const pick = pcEdited ? 'pc' : 'phone';
    const from = pcEdited ? a : b, to = pcEdited ? b : a;
    const loss = from === null || (key[0] === 'p' && to && removesTracks(to, from))
      || (key[0] === 'b' && from.disabled && !to?.disabled);
    const kind = conflict ? 'conflict' : loss ? 'remove' : to == null ? 'add' : 'edit';
    rows.push({ key, kind, pc: a, phone: b, pick: conflict || loss ? 'skip' : pick, suggested: conflict ? 'skip' : pick,
      ...(conflict && key[0] === 'p' && a && b ? { copyKey: 'p|' + randomUUID() } : {}) });
  }
  return { rows, common, excluded: excluded.size, excludedKeys: [...excluded] };
}

function resolve(plan, choices) {
  check(record(choices));
  const offered = new Set(plan.rows.map(row => row.key));
  check(Object.keys(choices).every(k => offered.has(k) && typeof choices[k] === 'string'));
  const patch = { ...plan.common }, copies = {};
  for (const row of plan.rows) {
    const { key, pc, phone, kind } = row;
    const pick = choices[key] ?? row.pick;
    if (pick === 'skip') continue;
    check(['pc', 'phone', 'copy'].includes(pick) && (kind === 'conflict' || pick === row.suggested));
    if (pick === 'copy') {
      check(kind === 'conflict' && key[0] === 'p' && pc && phone && row.copyKey);
      patch[key] = pc;
      copies[row.copyKey] = { ...phone, name: phone.name.slice(0, 55) + '（副本）' };
    } else patch[key] = row[pick];
  }
  return { ...patch, ...copies };
}

function diff(values, patch) {
  return Object.fromEntries(Object.entries(patch).filter(([k, v]) => !equal(k, values[k], v)));
}
function updated(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

function apply(data, changes, paths) {
  const reverse = new Map([...paths].map(([file, id]) => [id, file]));
  function id(k) {
    check(online.test(k) || reverse.has(k), 'stale');
    return reverse.get(k) ?? k;
  }
  const now = Date.now();
  const favorites = new Map(data.favorites.map(t => [t.id, t]));
  const playlists = new Map(data.playlists.map(p => [p.id, p]));
  const offsets = { ...data.offsets }, bindings = { ...data.bindings };
  const played = new Set(data.played), disliked = new Set(data.disliked);
  const native = t => ({ ...t, id: id(t.id), addedAt: t.addedAt || now });
  for (const [key, raw] of Object.entries(changes)) {
    const v = sanitize(key, raw), item = key.slice(2);
    const target = key[0] === 'p' ? item : id(item);
    switch (key[0]) {
      case 'p': {
        if (!v) { playlists.delete(item); break; }
        const old = playlists.get(item);
        const tracks = new Map(old?.tracks.map(t => [t.id, t]));
        playlists.set(item, { id: item, name: v.name, createdAt: old?.createdAt ?? now, updatedAt: now,
          allowRepeats: true, tracks: v.tracks.map(t => tracks.get(id(t.id)) || native(t)) });
        break;
      }
      case 'f': if (v) favorites.set(target, native(v)); else favorites.delete(target); break;
      case 'o': if (v === null) delete offsets[target]; else offsets[target] = v; break;
      case 'b': if (v === null) delete bindings[target]; else bindings[target] = { ...v, updatedAt: now }; break;
      case 'r': if (v) played.add(target); else played.delete(target); break;
      case 'd': if (v) disliked.add(target); else disliked.delete(target); break;
    }
  }
  check(playlists.size <= 100 && Object.keys(offsets).length <= 200 && Object.keys(bindings).length <= 500, 'limit');
  const cleanLists = normalizeUserLists({ favorites: [...favorites.values()], playlists: [...playlists.values()] });
  check(cleanLists.playlists.length === playlists.size && cleanLists.favorites.length === favorites.size, 'limit');
  return { favorites: cleanLists.favorites, playlists: cleanLists.playlists, offsets, bindings,
    played: [...played], disliked: [...disliked] };
}

module.exports = { listsIntact, settingsIntact, apply, check, diff, equal, group, local, preview, project, record, resolve, sanitize,
  scopes, supported, updated, validKey };
