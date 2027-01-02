// 专辑收藏仅保存展示信息和曲目引用，独立于单曲红心、歌单和队列。
window.FavoriteAlbums = (() => {
  'use strict';
  const core = NckikCore.favoriteAlbums;
  let store, active = {}, sortBy = 'favoritedAt', sourceFilter = 'all', undo, timer;
  let neteaseStatus;
  const panel = $('#artistPanel');
  function scopes() {
    const result = {};
    for (const source of ['netease','qqapp','kugou','navidrome','webdav']) {
      const row = S.idn.providers.find(p => p.id === (source === 'netease' ? 'ne' : source) || p.id === source);
      const privateRow = privateStatus?.[source];
      const id = source === 'netease' && neteaseStatus && neteaseStatus.row === row ? neteaseStatus.id :
        row ? row.activeId : source === 'netease' ? S.ne.loggedIn && S.ne.uid :
        privateRow ? privateRow.enabled && privateRow.accountId : S.up[source]?.activeId;
      const value = id && String(id).replace(/^(ne|netease|qqapp|qq|kugou):/, '');
      if (value && value !== '0' && /^[\w.-]{1,128}$/.test(value)) result[source] = source + ':' + value;
    }
    return result;
  }
  function redraw() {
    if (S.srcMode === 'local' && localView.mode === 'albums') renderLibrary();
  }
  function save(next) {
    store = core.normalizeStore({ ...next, lastScopes:{ ...next.lastScopes, ...active }, updatedAt:Date.now() });
    window.api.setFavoriteAlbums(store).catch(() => toast('专辑收藏保存失败'));
    redraw();
  }
  function neteaseChanged() {
    // 扫码、凭据过期和退出可能没有身份切换事件，直接采用最新校验结果。
    const row = S.idn.providers.find(p => p.id === 'ne');
    neteaseStatus = { row, id:S.ne.loggedIn && S.ne.uid };
    sync();
  }
  function sync() {
    const next = scopes();
    const changed = JSON.stringify(next) !== JSON.stringify(active);
    active = next;
    if (!store) return;
    if (changed) {
      clearUndo();
      if (panel.open && panel.classList.contains('album-detail')) panel.close();
      sourceFilter = 'all';
    }
    if (Object.keys(active).some(k => active[k] !== store.lastScopes[k])) save(store);
    else if (changed) redraw();
  }
  const ready = window.api.getFavoriteAlbums().then(data => {
    store = core.normalizeStore(data);
    sync();
    redraw();
  }).catch(() => toast('无法读取专辑收藏'));
  window.addEventListener('beforeunload', () => { if (store) window.api.setFavoriteAlbumsSync(store); });

  function clearUndo() {
    clearTimeout(timer);
    undo?.remove();
    undo = null;
  }
  function offerUndo(old, refresh) {
    clearUndo();
    undo = document.createElement('div');
    undo.className = 'album-undo';
    undo.setAttribute('role','status');
    undo.innerHTML = '已取消收藏专辑 <button class="ghost mini">撤销</button>';
    (panel.open ? panel : document.body).append(undo);
    undo.querySelector('button').onclick = () => {
      clearUndo();
      save({ ...store, items:[...store.items.filter(r => r.key !== old.key), old] });
      refresh();
    };
    timer = setTimeout(clearUndo, 12000);
    undo.onfocusin = () => clearTimeout(timer);
  }
  panel.addEventListener('close', () => { if (undo && !panel.open) document.body.append(undo); });
  function menu(host, track, rows, source, saved) {
    host.replaceChildren();
    const record = saved || core.sanitizeRecord({ ...track, source, accountScope:active[source] || source + ':guest',
      trackRefs:rows, trackCountHint:rows.length, coverTrackId:track.path || track.id || rows[0]?.path,
      coverUrl:track.coverUrl || rows[0]?.coverUrl });
    if (!store || !record) return;
    const wrap = document.createElement('span');
    wrap.className = 'album-menu';
    wrap.innerHTML = '<button class="ghost mini" aria-haspopup="menu" aria-expanded="false">专辑操作 ▾</button>' +
      '<span role="menu" hidden><button class="ghost mini" role="menuitem"></button></span>';
    host.append(wrap);
    const trigger = wrap.firstChild, pop = wrap.lastChild, item = pop.firstChild;
    const current = () => store.items.find(r => r.key === record.key);
    const refresh = () => { item.textContent = current() ? '取消收藏专辑' : '收藏专辑'; };
    refresh();
    const toggle = open => {
      pop.hidden = !open;
      trigger.setAttribute('aria-expanded', String(open));
      if (open) { refresh(); item.focus(); }
    };
    trigger.onclick = () => toggle(pop.hidden);
    wrap.onfocusout = e => { if (!wrap.contains(e.relatedTarget)) toggle(false); };
    wrap.onkeydown = e => {
      if (e.key === 'Escape' && !pop.hidden) {
        e.stopPropagation();
        e.preventDefault();
        toggle(false);
        trigger.focus();
      }
    };
    item.onclick = () => {
      toggle(false);
      trigger.focus();
      const old = current();
      if (old) {
        save({ ...store, items:store.items.filter(r => r !== old) });
        offerUndo(old, refresh);
      } else {
        clearUndo();
        save(core.upsert(store, record));
      }
      refresh();
      if (!panel.open) $('#localDetail .album-menu button')?.focus();
    };
  }

  // 同一分组内按原始输入顺序打破碟号、曲号平局，避免标题排序改变曲序。
  function groups(hits) {
    const buckets = new Map();
    for (const t of hits) {
      const source = sourceOf(t.path || t.id);
      const key = JSON.stringify([source,t.albumId || t.albumMid || '',!!t.isPcCopy,t.version || '']);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(t);
    }
    const index = NckikCore.libraryIndex;
    const order = new Map(S.tracks.map((t,i) => [t,i]));
    return [...buckets.values()].flatMap(bucket => index.groupByAlbums(bucket)).map(g => {
      g.tracks.sort((a,b) => order.get(a) - order.get(b));
      g.tracks = core.buildAlbumPlaybackPlan(g.tracks).ordered;
      g.version = g.tracks[0].version;
      return g;
    }).sort((a,b) => index.INDEX_LETTERS.indexOf(a.letter) - index.INDEX_LETTERS.indexOf(b.letter) ||
      index.natural(a.album,b.album) || index.natural(a.albumArtist,b.albumArtist));
  }
  const localTracks = () => S.tracks.filter(t => sourceOf(t.path || t.id) === 'local');
  function summary(r, rows) {
    if (r.loggedOut) return '账号已退出';
    if (r.source !== 'local') return r.trackRefs.length ? '已保存 ' + r.trackRefs.length + ' 首引用' : '打开核对曲目';
    if (!rows?.length) return '未找到原版';
    return '已找到 ' + rows.length + ' 首 · 本机可播 ' + rows.filter(core.playable).length + ' 首';
  }
  function wall(list, query, localCount) {
    const result = core.queryFavorites(store, active, { sortBy });
    if (!result.items.length) return false;
    if (!result.sources.includes(sourceFilter)) sourceFilter = 'all';
    const hits = NckikCore.libraryIndex.searchLocalTracks(result.items.map(r => ({
      ...r, artist:r.albumArtist, title:[r.version,r.alias,r.year,core.labels[r.source]].join(' ')
    })),query);
    if (!hits.length) return false;
    const keys = new Set(hits.map(r => r.key));
    const matches = result.items.filter(r => keys.has(r.key));
    const sources = result.sources.filter(s => matches.some(r => r.source === s));
    const filter = sources.includes(sourceFilter) ? sourceFilter : 'all';
    const items = matches.filter(r => filter === 'all' || r.source === filter);
    const byKey = new Map();
    if (items.some(r => r.source === 'local')) for (const t of localTracks()) {
      const key = core.albumKey(t);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(t);
    }
    const chip = (kind,value,name,on) => '<button class="ghost mini" data-' + kind + '="' + value +
      '" aria-pressed="' + on + '">' + name + '</button>';
    const controls = '<div class="fav-album-head"><b>已收藏的专辑</b><small>本机保存 · 按当前账号隔离</small>' +
      '<div>' + chip('sort','favoritedAt','收藏时间',sortBy === 'favoritedAt') + chip('sort','name','名称',sortBy === 'name') +
      '</div><div>' + ['all',...sources].map(s => chip('filter',s,core.labels[s] || '全部',s === filter)).join('') + '</div></div>';
    const cards = items.map((r,i) => {
      const rows = byKey.get(r.key);
      const art = rows ? trackArt(rows[0]) : r.coverUrl && !r.loggedOut ? trackArt({ path:r.coverTrackId, coverUrl:r.coverUrl }) : null;
      return '<button class="group-tile" data-fav-album="' + i + '">' + thumbHTML(r.album,art) + '<span><b>' +
        esc([r.album,r.version].filter(Boolean).join(' · ')) + '</b><small><em>' + core.labels[r.source] +
        '</em> ' + esc([r.albumArtist,r.year].filter(Boolean).join(' · ')) + '</small><small>' + (rows ? '已找到 ' + rows.length + ' 首' : summary(r,rows)) + '</small></span></button>';
    }).join('');
    list.insertAdjacentHTML('afterbegin', controls + cards + (localCount ? '<b class="fav-album-head">本地专辑</b>' : ''));
    for (const b of list.querySelectorAll('[data-fav-album]')) b.onclick = () => open(items[+b.dataset.favAlbum]);
    for (const b of list.querySelectorAll('.fav-album-head button')) b.onclick = () => {
      if (b.dataset.sort) sortBy = b.dataset.sort;
      else sourceFilter = b.dataset.filter;
      redraw();
      list.querySelector(b.dataset.sort ? '[data-sort="' + sortBy + '"]' : '[data-filter="' + sourceFilter + '"]')?.focus();
    };
    return true;
  }
  $('#libList').addEventListener('keydown', e => {
    if (!e.currentTarget.classList.contains('album-wall') || !/^Arrow(Up|Left|Down|Right)$/.test(e.key)) return;
    const buttons = [...e.currentTarget.querySelectorAll('button')];
    const step = /Up|Left/.test(e.key) ? -1 : 1;
    e.preventDefault();
    e.stopPropagation();
    buttons[(buttons.indexOf(e.target) + step + buttons.length) % buttons.length]?.focus();
  });
  function open(r) {
    const current = core.visibleForScopes(store,active).find(x => x.key === r.key);
    if (current) return window.PersonalMusic.showAlbum({ ...current, catalogSource:current.source, sourceLocked:true }, [], [], current);
  }
  async function checkFiles(rows) {
    const missing = new Set(await window.api.unavailableAlbumFiles(rows.map(t => t.path || t.id)));
    return rows.map(t => missing.has(t.path || t.id) ? { ...t, disabled:true, missing:true } : t);
  }
  async function load(r) {
    if (r.source === 'local') {
      const result = core.resolveLocalAlbum(r, localTracks());
      const rows = await checkFiles(result.tracks);
      if (rows.length && rows.every(t => t.missing)) {
        result.candidates = core.findRebindCandidates(r, localTracks());
      }
      return { rows, candidates:result.candidates, message:result.candidates.length ? '未找到原版专辑' :
        rows.some(core.playable) ? summary(r,rows) : '目录权限失效或本地文件不可用', retry:!rows.some(core.playable) };
    }
    if (r.loggedOut) return { message:'账号已退出，请登录后更新或播放', login:true };
    const api = window.api;
    let tracks;
    if (r.source === 'netease' && Number(r.albumId) > 0) {
      const page = await api.neAlbum(Number(r.albumId));
      if (!page?.ok && !['NE_NO_ALBUM','NE_BAD_ID'].includes(page?.error?.code)) throw Error('无法读取专辑');
      const year = page.published > 0 ? String(new Date(page.published + 28800000).getUTCFullYear()) : '';
      if (String(page.id) === r.albumId && (!year || !r.year || year === r.year) && page.tracks?.length &&
          page.tracks.every(t => !t.albumId || String(t.albumId) === r.albumId)) return { rows:page.tracks, total:page.total };
      // 原编号已下架时只把目录结果当作候选，绝不直接播放同名单曲。
      const directory = await api.neSearchAlbums(r.album, 40, 0);
      if (!directory?.ok) throw Error('无法读取专辑目录');
      const pool = directory.items.map(t => ({ source:r.source, accountScope:r.accountScope,
        album:t.name, albumArtist:t.artist, albumId:t.stableId, year:t.year, version:t.version, trackCountHint:t.trackCount }));
      const candidates = core.findRebindCandidates(r,pool).map(g => ({ ...g, tracks:[],
        trackCount:g.tracks[0].trackCountHint, trackCountHint:g.tracks[0].trackCountHint }));
      return { candidates, message:'未找到原版专辑', retry:true };
    }
    if (r.source === 'netease') tracks = (await api.neSearch(r.album,60))?.tracks;
    else if (r.source === 'navidrome') tracks = await api.privNavidromeSearch(r.album);
    else if (r.source === 'webdav') tracks = await api.privWebDavTracks();
    else tracks = (await api.accSearch(r.source,r.album))?.items?.map(t => normalizeUpTrack(r.source,t));
    if (!tracks) throw Error('无法读取来源');
    const pool = tracks.filter(t => sourceOf(t.path || t.id) === r.source).map(t => ({
      ...t, source:r.source, accountScope:r.accountScope
    }));
    // 目录可能从曲名提取版本标签，核对时沿用搜索阶段的相同规则。
    for (const group of NckikCore.searchCatalog.catalog(r.source,'albums',pool)) {
      if (group.version === r.version) for (const i of group.indices) pool[i].version = group.version;
    }
    const rows = pool.filter(t => core.albumKey(t) === r.key);
    if (rows.length) return { rows, message:'来自当前结果' };
    return { candidates:core.findRebindCandidates(r,pool), message:'未找到原版专辑', retry:true };
  }
  function candidates(host, r, groups) {
    for (const group of groups || []) {
      const button = document.createElement('button');
      button.className = 'ghost artist-album';
      button.textContent = [group.album,group.albumArtist,group.year,group.version,group.albumId && '编号 ' + group.albumId,group.trackCount && group.trackCount + ' 首','确认关联此版本'].filter(Boolean).join(' · ');
      button.onclick = () => {
        if (!store.items.some(x => x.key === r.key)) return toast('请先恢复专辑收藏');
        save(core.rebindRecord(store,r.key,group));
        open(group);
      };
      host.append(button);
    }
  }
  return { ready, sync, neteaseChanged, menu, groups, wall, load, candidates, checkFiles };
})();
