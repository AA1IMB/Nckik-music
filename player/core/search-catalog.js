'use strict';
(() => {
  const clean = value => String(value ?? '').trim();
  const norm = value => clean(value).toLowerCase();
  const id = value => clean(value) === '0' ? '' : clean(value);
  const position = (value, fallback) => {
    const n = Number(clean(value).match(/^[0-9]+/)?.[0]);
    return n > 0 && n <= 2147483647 ? n : fallback;
  };
  const canonical = source => source === 'qq' ? 'qqapp' : source;
  const versions = /\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】|\b(?:live|remaster(?:ed)?|deluxe|acoustic|instrumental|demo|remix)\b|现场|重制|伴奏|原版/gi;
  function people(t, source) {
    if (t.performers?.length) return t.performers;
    const raw = clean(t.artist);
    const parts = source === 'bilibili' ? [raw] : raw.split(source === 'qqapp' ? /\/|、|;|；| feat\. /i : / \/ |、|;|；| feat\. /i);
    return parts.map(name => ({ name, id: parts.length === 1 && (t.singerMid || t.artistId) || '' }));
  }

  // 下标引用原始候选，保留曲目重复位置，不在索引里复制音频信息。
  function catalog(source, kind, tracks, derived = true) {
    source = canonical(source);
    const albums = kind === 'albums', groups = new Map();
    tracks.forEach((t, i) => {
      if (t.source && canonical(t.source) !== source) return;
      if (albums && source === 'bilibili') return;
      const entries = albums ? [{ name: t.album, id: id(t.albumMid) || t.albumId }] : people(t, source);
      for (const entry of entries) {
        const name = clean(entry.name), stableId = id(entry.mid) || id(entry.id);
        if (!name || /^(未知专辑|未知歌手|未知艺人|unknown)$/i.test(name)) continue;
        const artist = albums ? clean(t.albumArtist) || clean(t.artist) : '';
        const year = albums ? clean(t.year) : '';
        const version = albums ? [clean(t.version), ...(clean(t.title).match(versions) || [])].filter(Boolean).join(' ') : '';
        const alias = clean(entry.alias);
        const key = JSON.stringify(stableId ? [source, stableId] :
          [source, norm(name), norm(artist), year, norm(version), norm(alias), albums && !artist ? i : null]);
        if (!groups.has(key)) groups.set(key, { source, stableId, name, artist, year, version, alias,
          derived, derivedFromTracks: derived, indices: [] });
        const list = groups.get(key).indices;
        if (list.at(-1) !== i) list.push(i);
      }
    });
    if (albums) for (const { indices } of groups.values()) indices.sort((a,b) =>
      position(tracks[a].discNumber, 1) - position(tracks[b].discNumber, 1) ||
      position(tracks[a].trackNumber, 2147483647) - position(tracks[b].trackNumber, 2147483647));
    return [...groups.values()];
  }

  // 每个来源和分类各有独立游标。切词或账号变更时整体作废。
  function session() {
    const pages = new Map(), stack = [];
    let epoch = 0, sources = [], term = '', kind = 'songs';
    function reset(q = '', chosen = []) {
      term = q.trim();
      sources = [...chosen];
      kind = 'songs';
      epoch++;
      pages.clear();
      stack.length = 0;
    }
    function page(source, category = kind) {
      return pages.get(source + '/' + category);
    }
    function begin(source, category = kind, action = 'load') {
      const old = page(source, category);
      if (!term || !sources.includes(source) || old?.busy || (old && action === 'load') ||
          (action === 'more' && !old?.more) || (action === 'retry' && !old?.error)) return;
      const request = { epoch, source, category, offset: old?.offset || 0, page: old?.page || 1,
        rows: old?.rows || [], busy: true };
      pages.set(source + '/' + category, request);
      return request;
    }
    function finish(request, rows = [], more = false, error = '', consumed = rows.length) {
      if (!request || epoch !== request.epoch || page(request.source, request.category) !== request || !request.busy) return false;
      request.busy = false;
      request.error = error;
      if (!error) {
        request.rows = request.rows.concat(rows);
        request.more = more;
        request.offset += consumed;
        request.page++;
      }
      return true;
    }
    return { reset, begin, finish, page, select(value) { kind = value; },
      get kind() { return kind; }, get term() { return term; }, get sources() { return [...sources]; },
      push(position) { stack.push({ term, kind, sources, ...position }); }, back() { return stack.pop(); } };
  }
  const api = { catalog, session };
  (globalThis.NckikCore ||= {}).searchCatalog = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
