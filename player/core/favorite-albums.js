(function (root, factory) {
  const common = typeof module === 'object' && module.exports;
  const api = factory(common ? require('./library-index') : root.NckikCore.libraryIndex);
  if (common) module.exports = api;
  (root.NckikCore ||= {}).favoriteAlbums = api;
})(globalThis, function (index) {
  'use strict';
  const labels = { local:'本地', netease:'网易云', qqapp:'QQ 音乐', kugou:'酷狗', navidrome:'Navidrome', webdav:'WebDAV' };
  const list = x => Array.isArray(x) ? x : [];
  const number = x => typeof x === 'number' || typeof x === 'string' ? Number(x) : 0;
  const count = x => Number.isSafeInteger(number(x)) && number(x) > 0 ? number(x) : 0;
  const unsafe = /\/\/|https?:|data:|privaudio:|streamurl|playurl|bearer\s|cookie|(?:token|sig(?:nature)?|auth|key|password|session|secret)\s*[=:]|[^\s:]+:[^\s@]+@|%[0-9a-f]{2}/i;
  function clean(value) {
    const s = typeof value === 'string' || Number.isFinite(value) ? String(value).trim() : '';
    return unsafe.test(s) || s.length > 1024 || /[\x00-\x1f]/.test(s) ? '' : s;
  }
  const norm = value => clean(value).toLowerCase().replace(/\s+/g, ' ');
  const sourceOf = value => value === 'qq' ? 'qqapp' : typeof value === 'string' && Object.hasOwn(labels, value) ? value : '';
  function scope(source, value) {
    if (source === 'local') return 'local';
    const s = clean(value).replace(/^qq:/, 'qqapp:');
    return s.startsWith(source + ':') && /^[\w.-]{1,128}$/.test(s.slice(source.length + 1)) ? s : '';
  }
  // 只允许静态图片路径，查询串、片段及任何带凭据的地址都不落盘。
  function cover(value) {
    if (typeof value !== 'string' || value.length > 2048 || unsafe.test(value.replace(/^https?:\/\//i, ''))) return '';
    return /^https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}\/[\w./~-]+\.(?:png|jpe?g|webp|avif|gif)$/i.test(value) ? value : '';
  }
  function fields(x) {
    const source = sourceOf(x?.source ?? 'local');
    const accountScope = scope(source, x?.accountScope || source + ':' + (clean(x?.accountId) || 'guest'));
    const album = clean(x?.album);
    if (!source || !accountScope || !album) return null;
    const albumId = [x.albumId, x.albumMid].map(clean).find(id => id && id !== '0') || '';
    const albumArtist = clean(x.albumArtist) || clean(x.artist);
    const year = clean(x.year), version = clean(x.version), isPcCopy = x.isPcCopy === true;
    // 同一编号也可能重发。年份和电脑副本标记并入版本段，保留稳定键的五段结构。
    const edition = norm(version).replaceAll('@','@@') + (year ? '@year=' + year.replaceAll('@','@@') : '') + (isPcCopy ? '@pc' : '');
    const parts = albumId ? ['stable', source, accountScope, albumId, edition] :
      ['meta', source, accountScope, isPcCopy ? 'pc' : 'local', norm(album), norm(albumArtist), year, norm(version)];
    const key = parts.map(p => p.replaceAll('%','%25').replaceAll('|','%7C')).join('|');
    return { key, source, accountScope, albumId, album, albumArtist, year, version, isPcCopy };
  }
  const albumKey = x => fields(x)?.key || '';
  function sanitizeRecord(x) {
    const base = fields(x);
    if (!base) return null;
    const trackRefs = [];
    for (const t of list(x.trackRefs ?? x.tracks)) {
      const id = clean(t?.id || t?.path);
      if (!id) continue;
      const duration = number(t.durationSec ?? t.duration);
      trackRefs.push({ id, title:clean(t.title), artist:clean(t.artist), discNumber:clean(t.discNumber),
        trackNumber:clean(t.trackNumber ?? t.trackNo), durationSec:Number.isFinite(duration) && duration > 0 ? duration : 0 });
      if (trackRefs.length === 300) break;
    }
    return { ...base, alias:clean(x.alias), coverUrl:cover(x.coverUrl), coverTrackId:clean(x.coverTrackId),
      trackCountHint:count(x.trackCountHint) || trackRefs.length, favoritedAt:count(x.favoritedAt),
      updatedAt:count(x.updatedAt), trackRefs };
  }
  function normalizeStore(raw) {
    const lastScopes = {}, items = new Map();
    for (const source of Object.keys(labels)) {
      const s = scope(source, raw?.lastScopes?.[source]);
      if (source !== 'local' && s && s !== source + ':guest') lastScopes[source] = s;
    }
    for (const x of list(raw?.items)) {
      const r = sanitizeRecord(x);
      if (!r) continue;
      const old = items.get(r.key);
      if (old) {
        r.favoritedAt = old.favoritedAt;
        for (const k of Object.keys(r)) if (r[k] === '' || r[k] === 0) r[k] = old[k];
        if (!r.trackRefs.length) r.trackRefs = old.trackRefs;
      }
      items.set(r.key, r);
    }
    return { version:1, updatedAt:count(raw?.updatedAt), lastScopes, items:[...items.values()] };
  }
  function upsert(store, x, now = Date.now()) {
    return normalizeStore({ ...store, updatedAt:now, items:[...list(store?.items),
      { ...x, favoritedAt:count(x?.favoritedAt) || now, updatedAt:now }] });
  }
  function rebindRecord(store, key, target, now = Date.now()) {
    const s = normalizeStore(store), old = s.items.find(r => r.key === key);
    if (!old) return s;
    const next = sanitizeRecord({ source:old.source, ...target, accountScope:old.accountScope, favoritedAt:old.favoritedAt });
    if (!next || next.source !== old.source) return s;
    s.items = s.items.filter(r => r.key !== key && r.key !== next.key);
    return upsert(s, next, now);
  }
  function visibleForScopes(store, active = {}) {
    const s = normalizeStore(store);
    return s.items.flatMap(r => {
      const current = scope(r.source, active?.[r.source]);
      if (r.accountScope !== (current || s.lastScopes[r.source]) && r.accountScope !== r.source + ':guest') return [];
      return [{ ...r, loggedOut:!current, status:current ? 'ready' : 'loggedOut' }];
    });
  }
  function queryFavorites(store, active, { sortBy, sourceFilter = 'all' } = {}) {
    const all = visibleForScopes(store, active);
    const sources = [...new Set(all.map(r => r.source))];
    const letter = r => index.INDEX_LETTERS.indexOf(index.pinyinInitial(r.album));
    const items = all.filter(r => sourceFilter === 'all' || r.source === sourceOf(sourceFilter));
    items.sort((a,b) => (sortBy === 'name' ? 0 : b.favoritedAt - a.favoritedAt) || letter(a) - letter(b) ||
      index.natural(a.album,b.album) || index.natural(a.albumArtist,b.albumArtist) ||
      index.natural(a.year,b.year) || index.natural(a.version,b.version));
    return { items, sources };
  }
  const playable = t => !!(t?.id || t?.path) && !t.disabled && !t.isTrial && !t.trial && !t.missing && t.playable !== false && t.available !== false;
  const position = (v, fallback) => count(/^\s*(\d+)/.exec(clean(v))?.[1]) || fallback;
  function buildAlbumPlaybackPlan(tracks, canPlay = playable) {
    const ordered = list(tracks).slice().sort((a,b) => position(a?.discNumber,1) - position(b?.discNumber,1) ||
      position(a?.trackNumber ?? a?.trackNo,Infinity) - position(b?.trackNumber ?? b?.trackNo,Infinity));
    const ready = ordered.filter(canPlay);
    return { ordered, playable:ready, playableCount:ready.length, skippedCount:ordered.length-ready.length, totalCount:ordered.length };
  }
  function findRebindCandidates(record, tracks) {
    const r = fields(record), groups = new Map();
    if (!r) return [];
    for (const t of list(tracks)) {
      const f = fields(t);
      if (!f || f.source !== r.source || f.accountScope !== r.accountScope || f.key === r.key) continue;
      const a = norm(r.album), b = norm(f.album);
      if (a !== b && !(r.albumArtist && norm(r.albumArtist) === norm(f.albumArtist) && (a.includes(b) || b.includes(a)))) continue;
      if (!groups.has(f.key)) groups.set(f.key, { ...f, tracks:[], trackCount:0 });
      const g = groups.get(f.key);
      g.tracks.push(t);
      g.trackCount++;
    }
    return [...groups.values()];
  }
  function resolveLocalAlbum(record, tracks) {
    const r = sanitizeRecord(record);
    const ids = new Set(r?.trackRefs.map(t => t.id));
    const rows = list(tracks).filter(t => {
      // 文件重扫后标签可能暂缺，只有原始引用可以补证，明确的版本冲突仍须拒绝。
      const referenced = ids.has(clean(t?.id || t?.path));
      const f = fields(t) || (referenced && fields({ ...t, album:r.album }));
      if (!f || r?.source !== 'local' || f.source !== 'local' || f.isPcCopy !== r.isPcCopy) return false;
      if (r.albumId && f.albumId && r.albumId !== f.albumId) return false;
      if (['year','version'].some(k => r[k] && f[k] && norm(r[k]) !== norm(f[k]))) return false;
      return f.key === r.key || referenced || (norm(r.album) === norm(f.album) &&
        norm(r.albumArtist) === norm(f.albumArtist) && r.year === f.year && norm(r.version) === norm(f.version));
    });
    const plan = buildAlbumPlaybackPlan(rows);
    return { state:rows.length ? 'ready' : 'missing_original', tracks:plan.ordered, foundCount:rows.length,
      playableCount:plan.playableCount, unplayableCount:plan.skippedCount, candidates:rows.length ? [] : findRebindCandidates(r, tracks) };
  }
  return { labels, albumKey, sanitizeRecord, normalizeStore, upsert, rebindRecord, visibleForScopes,
    queryFavorites, findRebindCandidates, resolveLocalAlbum, buildAlbumPlaybackPlan, playable };
});
