'use strict';

/* ------------------------------------------------------------------ 播放列表
 * 结构：S.settings.playlist = [{ id, title, artist, duration }]
 *
 * id 复用全局唯一键（本地是绝对路径，网易云是 `ne:<id>`），和曲库去重、封面缓存
 * 用的是同一套键。同曲可以在队列中出现多次，每个位置都有独立的条目对象。
 *
 * 列表只描述「播哪些、按什么顺序播」，不复制曲目对象：播放时按 id 回曲库定位下标；
 * 不在曲库里的网易云曲目按 id 重建一条，交给 playNet（它本来就会「加入曲库并播放」）。
 * 任何修改都立刻写回 settings.json，刷新后原样恢复。
 */
const PL_ROW_H = 46;      // 列表行固定高度，虚拟滚动按这个数算窗口
const PL_BUF = 6;         // 上下各多画几行，滚动时不至于出现白条

/* 面板自己的小状态：list 列表页 / pick 选歌单页 / add 挑歌页；
 * ask 是覆盖前的确认条（不弹 window.confirm，免得打断播放界面的手感）。 */
const PL = { view: 'list', ask: null, busy: false, sources: [], cands: [] };

const plItems = () => (Array.isArray(S.settings.playlist) ? S.settings.playlist : []);
const plIdIndex = new Map();
let plVersion = 0;
let plIndexed = null;
let plRendered = null;
let plScrollRaf = null;
const plBatchState = { edit: false, query: '', selected: new Set(), undo: null, filtered: null };
function plVisible() {
  const list = plItems(), state = plBatchState;
  if (!state.query) return list;
  const cached = state.filtered;
  if (cached && cached.version === plVersion && cached.query === state.query && cached.list === list) return cached.rows;
  const rows = [], index = new Map();
  list.forEach((t, i) => {
    if ([t.title, t.artist, t.album].some(s => s?.toLowerCase().includes(state.query))) {
      rows.push(t);
      index.set(t, i);
    }
  });
  state.filtered = { version: plVersion, query: state.query, list, rows, index };
  return rows;
}

function plUpdateTools() {
  const state = plBatchState, list = plItems();
  if (state.version !== plVersion || state.list !== list) {
    state.version = plVersion;
    state.list = list;
    state.selected.clear();
    state.anchor = null;
    state.filtered = null;
  }
  if (state.undo && (state.undo.version !== plVersion || state.undo.list !== list)) state.undo = null;
  $('#plManage').hidden = PL.view !== 'list';
  $('#plBatch').hidden = PL.view !== 'list' || !state.edit;
  $('#plUndo').hidden = !state.undo;
  $('#plEdit').textContent = state.edit ? '完成' : '多选';
  if (state.edit) $('#plCount').textContent = '已选 ' + state.selected.size + ' 首';
  const movable = state.selected.size - Number(state.selected.has(S.q[S.i]?.item));
  $('#plRemoveSelected').textContent = movable ? '移除 ' + movable + ' 首' : '移除';
  $('#plRemoveSelected').disabled = !movable;
  $('#plSaveList').disabled = !state.selected.size;
  $('#plDedup').disabled = state.edit || !!state.query;
  $('#plBatchNext').disabled = !S.q[S.i] || !movable;
  const visible = plVisible();
  $('#plAll').disabled = !visible.length;
  $('#plAll').textContent = visible.length && visible.every(t => state.selected.has(t)) ? '取消全选' : '全选';
}

function plBatchRemove(duplicates) {
  const state = plBatchState, current = S.q[S.i]?.item;
  const before = plItems(), seen = new Set(current ? [current.id] : []);
  const after = before.filter(item => {
    if (item === current) return true;
    if (!duplicates) return !state.selected.has(item);
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  if (after.length === before.length) return toast(duplicates ? '没有重复歌曲' : '已保留正在播放的歌曲');
  plCommitBatch(before, after);
  toast('已移除 ' + (before.length - after.length) + ' 首，可撤销');
}

function plCommitBatch(before, after, previousMode = null) {
  const state = plBatchState;
  state.selected.clear();
  state.edit = false;
  state.anchor = null;
  plCommitOrder(after);
  if (!after.length) stopPlayback();
  state.undo = { before, list: after, version: plVersion, previousMode };
  plUpdateTools();
}

function plBatchNext() {
  const state = plBatchState, current = S.q[S.i]?.item;
  const before = plItems();
  if (!current || !before.includes(current)) return toast('请先播放一首歌');
  const moving = before.filter(item => item !== current && state.selected.has(item));
  if (!moving.length) return toast('请选择正在播放以外的歌曲');
  const rest = before.filter(item => item === current || !state.selected.has(item));
  const at = rest.indexOf(current) + 1;
  const version = plVersion, mode = S.settings.playMode;
  const switchMode = mode === 'one' || mode === 'shuffle';
  const commit = () => {
    const selected = before.filter(item => item !== current && state.selected.has(item));
    if (plVersion !== version || before !== plItems() || S.q[S.i]?.item !== current || S.settings.playMode !== mode ||
        moving.length !== selected.length || moving.some((item, i) => item !== selected[i])) {
      return toast('队列已变化，请重新选择');
    }
    if (switchMode) { S.settings.playMode = 'seq'; syncModeBtn(); }
    for (const t of moving) window.PersonalMusic?.manualItem?.(t.id);
    plCommitBatch(before, [...rest.slice(0, at), ...moving, ...rest.slice(at)], switchMode ? mode : null);
    toast('已将 ' + moving.length + ' 首移到当前歌曲之后');
  };
  if (switchMode) {
    PL.ask = { text: '切换到顺序播放？当前歌曲结束后，按队列顺序播放选中的 ' + moving.length + ' 首。',
      ok: '切换并排序', run: commit };
    renderPl();
  } else commit();
}

// 用队列条目本身记录选择。同一首歌出现多次时，每个位置都能独立操作。
function plToggleSelection(item, checked, range) {
  const state = plBatchState;
  const rows = plVisible();
  const start = range && state.anchor ? rows.indexOf(state.anchor) : -1;
  const end = rows.indexOf(item);
  if (end < 0) return;
  const chosen = start < 0 ? [item] : rows.slice(Math.min(start, end), Math.max(start, end) + 1);
  for (const row of chosen) checked ? state.selected.add(row) : state.selected.delete(row);
  state.anchor = item;
}

function plBindTools() {
  const state = plBatchState;
  $('#plSearch').oninput = e => {
    state.query = e.target.value.trim().toLowerCase();
    $('#plBody').scrollTop = 0;
    renderPl();
  };
  $('#plLocate').onclick = () => {
    $('#plSearch').value = state.query = '';
    renderPl();
    scrollCurIntoView();
    renderPlRows();
  };
  $('#plEdit').onclick = () => {
    state.edit = !state.edit;
    state.anchor = null;
    state.selected.clear();
    renderPl();
  };
  $('#plAll').onclick = () => {
    const rows = plVisible();
    const remove = rows.every(t => state.selected.has(t));
    for (const t of rows) remove ? state.selected.delete(t) : state.selected.add(t);
    renderPl();
  };
  $('#plRemoveSelected').onclick = () => plBatchRemove(false);
  $('#plBatchNext').onclick = plBatchNext;
  $('#plDedup').onclick = () => plBatchRemove(true);
  $('#plUndo').onclick = () => {
    const undo = state.undo;
    if (!undo || undo.version !== plVersion || undo.list !== plItems()) return toast('队列已变化，无法撤销');
    state.undo = null;
    if (undo.previousMode && S.settings.playMode === 'seq') {
      S.settings.playMode = undo.previousMode;
      syncModeBtn();
    }
    plCommitOrder(undo.before);
    toast('已恢复原队列');
  };
  $('#plSaveList').onclick = () => {
    const rows = plItems().filter(t => state.selected.has(t));
    if (!rows.length || rows.length > MAX_CUSTOM_TRACKS) return toast('请选择 1 至 2000 首歌曲');
    const name = '播放队列 ' + new Date().toLocaleString();
    const id = createCustomPlaylist(name);
    if (!id) return;
    const list = S.playlists.find(p => p.id === id);
    list.allowRepeats = true;
    list.tracks = rows.map(userListItem).filter(Boolean).map(t => ({ ...t, addedAt: list.createdAt }));
    saveUserLists();
    refreshUserLists('custom');
    toast('已保存到「' + name + '」');
  };
}

function plIndexOf(id, items = plItems()) {
  if (!plIndexed || plIndexed.items !== items || plIndexed.length !== items.length || plIndexed.version !== plVersion) {
    plIdIndex.clear();
    items.forEach((item, i) => {
      if (!plIdIndex.has(item.id)) plIdIndex.set(item.id, i);
    });
    plIndexed = { items, length: items.length, version: plVersion };
  }
  return plIdIndex.get(id) ?? -1;
}

function plToItem(t) {
  const it = {
    id: String((t && (t.path || t.id)) || ''),
    title: String((t && t.title) || '未知曲目').slice(0, 120),
    artist: String((t && t.artist) || '').slice(0, 80),
    duration: Number(t && t.duration) || 0
  };
  /* 上游曲目要带 albumMid：QQ 的封面地址是按「专辑 mid」拼的，丢了就只剩占位图 */
  if (isPrivateTrack(t)) it.codec = String(t.codec || '').slice(0, 16);
  if (t?.albumId) it.albumId = String(t.albumId).slice(0, 80);
  if (t && t.albumMid) it.albumMid = String(t.albumMid);
  if (t && t.album) it.album = String(t.album).slice(0, 120);
  if (typeof t?.coverUrl === 'string' && /^(?:https?:|privaudio:)?\/\//i.test(t.coverUrl)) {
    it.coverUrl = t.coverUrl.slice(0, 2048);
  }
  return it;
}

/* 队列可以包含重复曲目，导入和重启均为每一行建立独立对象。 */
function plNormalize(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const id = String(x.id == null ? '' : x.id);
    if (!id) continue;
    const it = {
      id,
      title: String(x.title || '未知曲目').slice(0, 120),
      artist: String(x.artist || '').slice(0, 80),
      duration: Number(x.duration) || 0
    };
    /* 落盘的播放列表要能复原上游封面：albumMid 是 QQ 拼封面图的关键字段 */
    if (/^(nd|wd):/.test(id)) it.codec = String(x.codec || '').slice(0, 16);
    // 多源搜索选定的版本在冷启动和队列重排后仍应保持原音源。
    if (x.sourceLocked === true) it.sourceLocked = true;
    if (x?.albumId) it.albumId = String(x.albumId).slice(0, 80);
    if (x.albumMid) it.albumMid = String(x.albumMid).slice(0, 40);
    if (x.album) it.album = String(x.album).slice(0, 120);
    if (typeof x.coverUrl === 'string' && /^(?:https?:|privaudio:)?\/\//i.test(x.coverUrl)) {
      it.coverUrl = x.coverUrl.slice(0, 2048);
    }
    out.push(it);
  }
  return out;
}

function plSave() {
  plVersion++;
  saveSettings();
  plSyncBadge();
}

/* 入口按钮上的角标 + 「当前曲目在列表里」的高亮 */
function plSyncBadge() {
  const items = plItems();
  const n = items.length;
  const num = $('#plNum');
  if (num) num.textContent = n > 99 ? '99+' : String(n);
  const btn = $('#btnPl');
  if (btn) {
    const cur = curTrack();
    btn.classList.toggle('live', !!cur && plIndexOf(cur.path, items) >= 0);
  }
}

function renderPl() {
  plSyncBadge();
  const pop = $('#popPl');
  if (!pop.classList.contains('show')) return;

  const items = plItems();
  $('#plCount').textContent = items.length ? items.length + ' 首' : '空';
  if ($('#plManage')) plUpdateTools();
  $('#plClear').disabled = !items.length;

  const body = $('#plBody');
  /* 换视图前先把上一个视图留在 DOM 上的东西清掉，否则会串到新视图上：
   * - `onscroll` 只有列表视图用（它重画的是播放列表那套歌曲行）。留在选择/插入
   *   视图上，只要面板能滚动，滚一下就会把内容换回歌曲行——用户看到的就是
   *   「点了选择歌单、一滚又跳回播放列表，再点一下就开始放歌」。
   * - `#plAsk` 的确认条同理：从列表切到选择面板时不该还挂着上一步的确认。 */
  body.onscroll = null;
  if (plScrollRaf !== null) cancelAnimationFrame(plScrollRaf);
  plScrollRaf = null;
  plRendered = null;
  if (PL.view === 'pick') { $('#plAsk').innerHTML = ''; return renderPlPick(body); }
  if (PL.view === 'add') { $('#plAsk').innerHTML = ''; return renderPlAdd(body); }

  $('#plAsk').innerHTML = PL.ask
    ? '<div class="pl-ask"><div>' + esc(PL.ask.text) + '</div><div class="row2">'
      + '<button class="ghost mini" data-pl="no">取消</button>'
      + (PL.ask.append ? '<button class="ghost mini" data-pl="append">加到末尾</button>' : '')
      + '<button class="ghost mini" data-pl="yes">' + esc(PL.ask.ok) + '</button></div></div>'
    : '';

  renderPlRows();
  if (items.length) {
    body.onscroll = () => {
      if (plScrollRaf !== null) return;
      plScrollRaf = requestAnimationFrame(() => {
        plScrollRaf = null;
        if (pop.classList.contains('show') && PL.view === 'list') renderPlRows();
      });
    };
    if (!plBatchState.edit && !plBatchState.query) scrollCurIntoView();
  }
}

const PL_IC_UP = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.2 9.8L8 6l3.8 3.8"/></svg>';
const PL_IC_DOWN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.2 6.2L8 10l3.8-3.8"/></svg>';
const PL_IC_CLOSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"/></svg>';
const PL_IC_CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.2 3.6L10.6 8l-4.4 4.4"/></svg>';
const PL_IC_PLUS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.4v9.2M3.4 8h9.2"/></svg>';

/* 虚拟滚动：列表不设上限，几千上万首也只画可视窗口那几十行。
 * 行高固定 PL_ROW_H，上下用两个 spacer 撑出总高度，滚动条比例才正确。 */
function renderPlRows() {
  const body = $('#plBody');
  if (!body) return;
  const items = plVisible();
  if (!items.length) {
    if (plRendered?.length === 0) return;
    body.innerHTML = '<div class="pl-empty">' + (plBatchState.query ? '未找到匹配歌曲' : '播放列表为空') + '</div>';
    fillThumbs(body, body);
    plRendered = { length: 0 };
    return;
  }
  const cur = curTrack();
  const curId = cur ? S.i + '|' + cur.path : '';
  const viewH = body.clientHeight || 300;
  const scrollTop = Math.min(body.scrollTop, Math.max(0, items.length * PL_ROW_H - viewH));
  const first = Math.max(0, Math.floor(scrollTop / PL_ROW_H) - PL_BUF);
  const last = Math.min(items.length, first + Math.ceil(viewH / PL_ROW_H) + PL_BUF * 2);
  if (plRendered && plRendered.first === first && plRendered.last === last && plRendered.curId === curId
      && plRendered.items === items && plRendered.length === items.length && plRendered.version === plVersion) return;

  const parts = ['<div class="pl-pad" style="height:' + (first * PL_ROW_H) + 'px"></div>'];
  const lookup = batchTrackLookup();
  for (let i = first; i < last; i++) {
    const x = items[i];
    const index = plBatchState.query ? plBatchState.filtered.index.get(x) : i;
    const on = index === S.i && cur?.path === x.id;
    if (plBatchState.edit) {
      const checked = plBatchState.selected.has(x);
      parts.push('<label class="pl-row' + (checked ? ' selected' : '') + '"><input type="checkbox" data-select="' +
        index + '"' + (checked ? ' checked' : '') + '><div class="pl-main"><div class="pl-t">' + esc(x.title) +
        '</div><div class="pl-a">' + esc(x.artist || '未知艺人') + '</div></div>' +
        (on ? '<small class="pl-current">当前歌曲</small>' : '') + '</label>');
      continue;
    }
    parts.push('<div class="pl-row' + (on ? ' on' : '') + '" data-i="' + index + '" title="播放">'
      + thumbHTML(x.title, trackArt(x, lookup) || trackArt(qTrack(index, lookup)))
      + '<div class="pl-main"><div class="pl-t">' + esc(x.title) + '</div>'
      + '<div class="pl-a" data-artist-row title="查看歌手">' + esc(x.artist || '未知艺人') + '</div></div>'
      + '<span class="pl-dur">' + (x.duration ? fmt(x.duration) : '—') + '</span>'
      + favoriteButton(x.id)
      + addPlaylistButton(x.id)
      + '<button class="pl-mv" data-mv="-1" title="上移" aria-label="上移">' + PL_IC_UP + '</button>'
      + '<button class="pl-mv" data-mv="1" title="下移" aria-label="下移">' + PL_IC_DOWN + '</button>'
      + '<button class="pl-x" data-del="' + esc(x.id) + '" title="从播放列表移除" aria-label="从播放列表移除">' + PL_IC_CLOSE + '</button></div>');
  }
  parts.push('<div class="pl-pad" style="height:' + Math.max(0, (items.length - last) * PL_ROW_H) + 'px"></div>');
  body.innerHTML = parts.join('');
  fillThumbs(body, body);
  plRendered = { first, last, curId, items, length: items.length, version: plVersion };
}

function scrollCurIntoView() {
  const body = $('#plBody');
  const cur = curTrack();
  if (!body || !cur) return;
  const at = plItems()[S.i]?.id === cur.path ? S.i : plIndexOf(cur.path);
  if (at < 0) return;
  const top = at * PL_ROW_H;
  if (top < body.scrollTop || top + PL_ROW_H > body.scrollTop + body.clientHeight) {
    body.scrollTop = Math.max(0, top - Math.floor(body.clientHeight / 2) + PL_ROW_H / 2);
  }
}

/* ---- 可选歌单：本地曲库 / 跨源歌单 / 当前账号的歌单 ---- */
function plSources() {
  /* 列什么取决于「当前账号」（标题栏右上角头像）：
   * 切到酷狗/QQ 音乐时，把网易云歌单塞进来只会让人点进去报错，
   * 所以这里按 S.idn.current 过滤；本地曲库任何账号下都在。 */
  const cur = (S.idn && S.idn.current) || '';
  const lookup = batchTrackLookup();
  function firstArt(tracks) {
    for (const t of tracks) {
      const art = trackArt(t, lookup);
      if (art) return art;
    }
    return null;
  }
  const local = S.tracks.filter(t => !isNet(t));
  const out = [{ key: 'local', name: '本地曲库', sub: local.length + ' 首 · 本机文件', tracks: local, art: firstArt(local) }];
  for (const mode of ['fav', 'recent']) {
    const tracks = userListEntries(mode);
    if (tracks.length) {
      out.push({ key: mode, name: USER_LIST_NAMES[mode], sub: tracks.length + ' 首 · 跨源歌单', tracks, art: firstArt(tracks) });
    }
  }
  for (const playlist of S.playlists) {
    out.push({ key: 'custom', id: playlist.id, name: playlist.name,
      sub: playlist.tracks.length + ' 首 · 自建歌单', tracks: playlist.tracks, art: firstArt(playlist.tracks) });
  }
  if (!cur || cur === 'ne') {
    const coll = S.ne.coll;
    if (coll && coll.status === 'ready' && coll.tracks && coll.tracks.length) {
      const cover = coll.coverUrl || coll.tracks.find(t => t.coverUrl)?.coverUrl;
      out.push({
        key: 'coll', name: coll.name || '当前歌单',
        art: cover ? { kind: 'ne', key: cover } : firstArt(coll.tracks),
        sub: coll.tracks.length + ' 首 · 网易云', tracks: coll.tracks
      });
    }
    const d = S.ne.home.data;
    const mine = d && d.mine && d.mine.list;
    if (Array.isArray(mine)) {
      for (const p of mine) {
        if (!p || !p.id) continue;
        out.push({
          key: 'ne', id: p.id, name: p.name || '网易云歌单',
          art: { kind: 'ne', key: p.coverUrl },
          sub: (p.count || 0) + ' 首 · 网易云（打开时读取）'
        });
      }
    }
  }
  /* QQ 音乐 / 酷狗：上游歌单（upEnsure 预取），按当前账号所属平台列 */
  if ((cur === 'qqapp' || cur === 'kugou') && S.up[cur]) {
    const st = S.up[cur];
    const label = cur === 'qqapp' ? 'QQ 音乐' : '酷狗音乐';
    if (st.status === 'ready') {
      for (const p of st.items) {
        out.push({
          key: cur, kind: 'up', provider: cur, id: p.id, dirId: p.dirId || 0,
          art: upArt(p.cover),
          name: p.name, sub: (p.count ? p.count + ' 首 · ' : '') + label + '（打开时读取）'
        });
      }
    } else if (st.status === 'error') {
      out.push({ key: cur, name: label + '：歌单读取失败', sub: st.err || '稍后重试', disabled: true });
    }
  }
  /* 哔哩哔哩收藏夹只读已有结果：不为一个下拉框去发网络请求，
   * 列表本身在曲库抽屉里刷新（bilEnsureFavs）。 */
  if (cur === 'bil') {
    const f = S.bil.favs;
    if (f && f.status === 'ready' && Array.isArray(f.items)) {
      for (const it of f.items) {
        if (!it || !it.id) continue;
        /* 收藏夹条目的字段是 name / sub（不是 title/count），与曲库抽屉里的行同源 */
        out.push({
          key: 'bil', kind: 'bil', id: it.id, name: it.name || '收藏夹',
          art: { kind: 'bil', key: it.coverUrl },
          sub: (it.sub ? it.sub + ' · ' : '') + '哔哩哔哩（打开时读取）'
        });
      }
    }
  }
  return out;
}
function renderPlPick(body) {
  const src = plSources();
  PL.sources = src;
  const n = plItems().length;
  const back = '<div class="pl-back" data-view="list">‹ 返回列表</div>';
  const head = back + '<div class="pl-sec">选择歌单替换当前列表（' + n + ' 首）</div>';
  if (PL.busy) {
    body.innerHTML = back + '<div class="pl-sec">正在读取歌单…</div>';
    return;
  }
  body.innerHTML = head + src.map((s, i) =>
    '<div class="pl-row" data-src="' + i + '">' + thumbHTML(s.name, s.art) + '<div class="pl-main">'
    + '<div class="pl-t">' + esc(s.name) + '</div>'
    + '<div class="pl-a">' + esc(s.sub) + '</div></div><span class="pl-plus">' + PL_IC_CHEVRON + '</span></div>'
  ).join('');
  fillThumbs(body, body);
}

/* ---- 挑歌：当前歌单 / 本地曲库 / 当前搜索结果 ---- */
function plCandidates() {
  const groups = [];
  const coll = S.ne.coll;
  if (coll && coll.status === 'ready' && coll.tracks && coll.tracks.length) {
    groups.push({ title: '当前歌单 · ' + (coll.name || '网易云'), tracks: coll.tracks.slice(0, 60) });
  }
  const local = S.tracks.filter(t => !isNet(t));
  if (local.length) {
    groups.push({ title: '本地曲库 · ' + local.length + ' 首', tracks: local.slice(0, 60) });
  }
  const q = ($('#q').value || '').trim().toLowerCase();
  const found = S.ne.view === 'search' ? S.ne.items : [];
  const hits = q
    ? found.filter(t => [t.title, t.artist, t.album].filter(Boolean).join(' ').toLowerCase().includes(q))
    : found;
  if (hits.length) {
    groups.push({ title: (q ? '搜索结果' : '网易云搜索') + ' · ' + hits.length + ' 首', tracks: hits.slice(0, 60) });
  }
  return groups;
}

function renderPlAdd(body) {
  const groups = plCandidates();
  PL.cands = [];
  const back = '<div class="pl-back" data-view="list">‹ 返回列表</div>';
  if (!groups.length) {
    body.innerHTML = back + '<div class="pl-empty">没有可添加的歌曲<small>请先导入本地音乐或搜索网易云歌曲</small></div>';
    return;
  }
  const curIds = new Set(plItems().map(x => x.id));
  const lookup = batchTrackLookup();
  const parts = [back];
  for (const g of groups) {
    parts.push('<div class="pl-sec">' + esc(g.title) + '</div>');
    for (const t of g.tracks) {
      const item = plToItem(t);
      const dup = curIds.has(item.id);
      const idx = PL.cands.push(t) - 1;
      parts.push('<div class="pl-row" data-add="' + idx + '">'
        + thumbHTML(item.title, trackArt(t, lookup)) + '<div class="pl-main">'
        + '<div class="pl-t">' + esc(item.title) + '</div>'
        + '<div class="pl-a">' + esc(item.artist || '未知艺人') + (dup ? ' · 已在列表' : '') + '</div></div>'
        + favoriteButton(item.id)
        + addPlaylistButton(item.id)
        + '<span class="pl-plus">' + PL_IC_PLUS + '</span></div>');
    }
  }
  body.innerHTML = parts.join('');
  fillThumbs(body, body);
}

/* ---- 选择：整单覆盖（先确认） ---- */
async function plSelectSource(src) {
  if (!src || PL.busy) return;
  let tracks = src.tracks;
  if (!tracks) {
    PL.busy = true;
    renderPl();
    try {
      /* 哔哩哔哩走收藏夹接口，网易云走歌单接口：两者的返回都是 { ok, tracks }，
       * 只有入口不同，所以在这里分一次叉，下面的覆盖逻辑完全复用。 */
      let r;
      if (src.kind === 'bil') r = await window.api.bilFavList(src.id, 1);
      else if (src.kind === 'up') r = await window.api.accTracks(src.provider, src.id, src.dirId);
      else r = await window.api.nePlaylist(src.id);
      if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '读取失败');
      tracks = src.kind === 'up'
        ? (r.items || []).map(t => normalizeUpTrack(src.provider, t))
        : (r.tracks || []);
    } catch (e) {
      PL.busy = false;
      renderPl();
      toast('读取歌单失败：' + ((e && e.message) || e));
      return;
    }
    PL.busy = false;
  }
  const items = plNormalize((tracks || []).map(plToItem));
  if (!items.length) { toast('这个歌单里没有可用的曲目'); return; }
  const old = plItems().length;
  PL.ask = {
    text: '用「' + src.name + '」的 ' + items.length + ' 首歌' + (old ? '替换当前 ' + old + ' 首歌？' : '创建播放列表？'),
    ok: old ? '替换列表' : '添加歌曲',
    run: () => plReplace(items, src.name)
  };
  PL.view = 'list';
  renderPl();
}

function plReplace(items, name, playFirst = false) {
  window.PersonalMusic?.replaceQueue();
  const wasPlaying = !pbPaused();
  S.settings.playlist = items;
  const kept = rebuildQueue('id');
  if (kept && !playFirst) persistPos(true, false);
  plSave();
  renderPl();
  if (!S.q.length) { stopPlayback(); toast('这个歌单没有可用曲目'); return; }
  if (playFirst || !kept) {
    void playAt(0, { autoplay: playFirst || wasPlaying });
  } else if (S.settings.playMode === 'shuffle' && curTrack()) {
    // 保留当前曲时，随机池仍要把它算作本轮已播。
    S.shufDone.add(curTrack().path);
    S.shufPool.delete(curTrack().path);
  }
  if (kept && !playFirst) plRefreshNext();
  toast('已载入 ' + items.length + ' 首 · ' + name);
}

/* ---- 插入：追加到末尾，按 id 去重 ---- */
function plAppend(t, sourceLocked = false) {
  const item = plToItem(t);
  if (sourceLocked === true) item.sourceLocked = true;
  if (!item.id) return;
  const list = plItems();
  if (list.some(x => x.id === item.id)) { toast('已在播放列表中：' + item.title); return; }
  list.push(item);                        // 追加到末尾；列表不设上限
  S.settings.playlist = list;
  plSave();
  rebuildQueue('id');
  plRefreshNext();
  renderPl();
  toast('已加入播放列表 · ' + item.title);
}

/* ---- 删除：只动本列表；删的正好是当前曲目就按顺序切下一首 ---- */
async function plRemove(id, index) {
  const list = plItems();
  const at = index ?? list.findIndex(x => x.id === id);
  if (!Number.isInteger(at) || list[at]?.id !== id) return;
  const wasCurrent = at === S.i;
  list.splice(at, 1);                     // 只从列表里摘掉，曲库与源歌单都不动
  S.settings.playlist = list;
  const kept = rebuildQueue('id');
  if (!wasCurrent && kept) persistPos(true, false);
  plSave();
  if (!list.length) {
    stopPlayback();
    renderPl();
    toast('播放列表已清空');
    return;
  }
  renderPl();
  if (!wasCurrent) { plRefreshNext(); return; }
  /* 删的是正在放的那首：按顺序顶上来的下一首接着放；
   * 删的是最后一首时回退到新的末尾，不要突然跳回开头。 */
  const qi = Math.min(at, S.q.length - 1);
  await plPlay(qi);
}

/* 从队列下标播放；曲目不在曲库里时按 id 重建（网易云）或提示（本地文件） */
async function plPlay(qi) {
  const row = S.q[qi];
  if (!row) return;
  if (qTrack(qi)) { closePops(); return playAt(qi); }
  if (String(row.id).startsWith(NET_PREFIX)) {
    closePops();
    await playNet({
      source: 'netease', path: row.id,
      netId: Number(String(row.id).slice(NET_PREFIX.length)),
      title: row.item.title, artist: row.item.artist, duration: row.item.duration
    });
    return;
  }
  // 本地文件已经不在曲库（删了 / 挪走了）：先说一声，再按队列顺序往下继续。
  // 不能只 toast 就 return —— 点了没反应会让人以为界面卡死；这里的策略与
  // playAt 遇到失效行时一致（skipDead 往下找第一首能放的）。
  toast('这首不在曲库里了，已跳过：' + row.item.title);
  return playAt(qi);
}

function plRefreshNext() {
  S.prefetchedFor = '';
  if (!S.excl.queuedKey) return;
  const mode = S.settings.playMode;
  const ni = mode === 'one' ? S.i : S.i + 1;
  if (S.excl.queuedKey === ni + '|' + S.q[ni]?.id) return;
  clearGaplessQueue();
  void maybeQueueGaplessNext();
}

function plCommitOrder(list) {
  S.settings.playlist = list;
  const kept = rebuildQueue('id');
  // 即使暂停后立即退出，也要把重复曲目的新下标与播放进度一起保存。
  if (kept) persistPos(true, false);
  plSave();
  plRefreshNext();
  renderPl();
}

/* 拖拽和上移、下移共用排序，按队列条目保留同曲的实际播放位置。 */
function plReorder(fromIdx, toIdx) {
  const list = plItems();
  if (![fromIdx, toIdx].every(i => Number.isInteger(i) && i >= 0 && i < list.length) || fromIdx === toIdx) return;
  const [item] = list.splice(fromIdx, 1);
  list.splice(toIdx, 0, item);
  plCommitOrder(list);
}

function plMove(i, dir) {
  plReorder(i, i + dir);
}

function plPlayNext(track, sourceLocked = false) {
  window.PersonalMusic?.manualItem(track.path || track.id);
  const item = plToItem(track);
  if (!item.id) return;
  item.id = favoriteId(item.id);
  const list = plItems();
  const current = S.q[S.i]?.id;
  if (current && favoriteId(current) === item.id) { toast('正在播放这首歌'); return; }
  let from = plIndexOf(item.id, list);
  if (from < 0 && item.id.startsWith(BIL_PREFIX)) from = list.findIndex(x => favoriteId(x.id) === item.id);
  // 前方的条目移除后，当前曲目的下标也向前移一位。
  const to = current ? S.i + 1 - Number(from >= 0 && from < S.i) : 0;
  const queued = from < 0 ? item : list.splice(from, 1)[0];
  if (sourceLocked) queued.sourceLocked = true;
  list.splice(to, 0, queued);
  plCommitOrder(list);
  toast('已设为下一首播放');
}

async function plApplyImport(items, name, append) {
  PL.busy = true;
  try {
    const lookup = batchTrackLookup();
    const files = items.map(item => item.id).filter(id => /^(?:[a-z]:)?[\\/]/i.test(id) && !lookup(id));
    if (files.length) {
      const tracks = await scanPaths(files, []);
      if (!tracks) return;
      if (tracks.length) mergeLocalScan(tracks);
    }
    if (!append) { plReplace(items, name); return; }
    const list = plItems();
    const known = new Set(list.map(item => item.id));
    const additions = items.filter(item => !known.has(item.id));
    if (additions.length) plCommitOrder([...list, ...additions]);
    toast('已追加 ' + additions.length + ' 首 · ' + name);
  } catch (e) {
    toast('导入失败：' + e.message);
  } finally { PL.busy = false; }
}

async function plFileAction(action) {
  if (PL.busy) return;
  PL.busy = true;
  try {
    const r = action === 'export' ? await window.api.exportPlaylist(plItems()) : await window.api.importPlaylist();
    if (!r?.ok) throw new Error(r?.error?.message || '无法读取或写入歌单');
    if (r.canceled) return;
    if (action === 'export') { toast('已导出 ' + r.count + ' 首'); return; }
    const items = plNormalize(r.items);
    if (!items.length) { toast('歌单里没有可用曲目'); return; }
    if (!$('#popPl').classList.contains('show')) return;
    const name = r.filePath.split(/[\\/]/).pop();
    PL.view = 'list';
    PL.ask = {
      text: '导入「' + name + '」的 ' + items.length + ' 首歌，替换当前列表还是加到末尾？',
      ok: '替换列表',
      run: () => plApplyImport(items, name, false),
      append: () => plApplyImport(items, name, true)
    };
    renderPl();
  } catch (e) {
    toast((action === 'export' ? '导出失败：' : '导入失败：') + e.message);
  } finally { PL.busy = false; }
}

function plClearAsk() {
  const rows = plItems(), version = plVersion;
  const current = S.q[S.i]?.item;
  const keep = rows.includes(current) ? [current] : [];
  const n = rows.length - keep.length;
  if (!n) return toast('已保留正在播放的歌曲');
  PL.view = 'list';
  PL.ask = {
    text: keep.length ? '清空其余 ' + n + ' 首？保留当前歌曲，原歌单不变。'
      : '清空播放列表里的 ' + n + ' 首？原歌单和曲库会保留。',
    ok: '清空',
    run: () => {
      if (version !== plVersion || rows !== plItems() || current !== S.q[S.i]?.item)
        return toast('队列已变化，请重新确认');
      plCommitBatch(rows, keep);
      toast('已清空 ' + n + ' 首，可撤销');
    }
  };
  renderPl();
}

function plBindDrag(pop, body) {
  let drag = null;
  let frame = 0;
  let suppressClick = false;
  const valid = () => drag.version === plVersion && PL.view === 'list' && pop.classList.contains('show');
  const clearMarker = () => drag.marker?.classList.remove('pl-drop-before', 'pl-drop-after');

  function updateTarget(scroll) {
    const rect = body.getBoundingClientRect();
    const height = body.clientHeight;
    const y = clamp(drag.y - rect.top, 0, height - 1);
    const edge = Math.min(30, height / 3);
    if (scroll && edge > 0) {
      const down = y - (height - edge);
      if (y < edge) body.scrollTop -= Math.ceil(6 * (edge - y) / edge);
      else if (down > 0) body.scrollTop += Math.ceil(6 * down / edge);
    }
    const to = Math.min(plItems().length - 1, Math.floor((y + body.scrollTop) / PL_ROW_H));
    if (to === drag.to && drag.marker?.isConnected) return;
    clearMarker();
    drag.to = to;
    drag.marker = to === drag.from ? null : $(`.pl-row[data-i="${to}"]`, body);
    drag.marker?.classList.add(to < drag.from ? 'pl-drop-before' : 'pl-drop-after');
  }

  function finish(drop) {
    if (!drag) return;
    const { id, from, to, active } = drag;
    const commit = drop && active && valid();
    clearMarker();
    drag = null;
    cancelAnimationFrame(frame);
    body.classList.remove('dragging');
    if (body.hasPointerCapture(id)) body.releasePointerCapture(id);
    if (active) suppressClick = true;
    if (commit) plReorder(from, to);
  }

  function tick() {
    if (!valid()) { finish(false); return; }
    updateTarget(true);
    frame = requestAnimationFrame(tick);
  }

  window.addEventListener('pointerdown', () => { suppressClick = false; }, true);
  window.addEventListener('click', e => {
    if (!suppressClick || !e.detail) return;
    suppressClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  body.addEventListener('pointerdown', e => {
    if (drag || plBatchState.query || plBatchState.edit || e.button !== 0 || PL.view !== 'list' || e.target.closest('button')) return;
    const row = e.target.closest('.pl-row[data-i]');
    if (!row) return;
    const from = Number(row.dataset.i);
    drag = { id: e.pointerId, from, to: from, startY: e.clientY, y: e.clientY, version: plVersion, active: false, marker: null };
  });
  window.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!valid()) { finish(false); return; }
    if (!drag.active) {
      if (Math.abs(e.clientY - drag.startY) <= 6) return;
      drag.active = true;
      body.classList.add('dragging');
      try { body.setPointerCapture(e.pointerId); } catch {}
      frame = requestAnimationFrame(tick);
    }
    e.preventDefault();
    drag.y = e.clientY;
    updateTarget(false);
  });
  window.addEventListener('pointerup', e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.active && valid()) {
      drag.y = e.clientY;
      updateTarget(false);
    }
    finish(true);
  });
  const cancel = e => { if (drag?.id === e.pointerId) finish(false); };
  window.addEventListener('pointercancel', cancel);
  body.addEventListener('lostpointercapture', cancel);
  window.addEventListener('blur', () => finish(false));
}

function plBind() {
  const btn = $('#btnPl');
  const pop = $('#popPl');
  plBindDrag(pop, $('#plBody'));
  plBindTools();
  $('#plBody').addEventListener('click', event => {
    const row = event.target.closest('[data-i], label.pl-row');
    if (!row || PL.view !== 'list' || !(event.ctrlKey || event.metaKey || event.shiftKey)) return;
    if (event.target.closest('button')) return;
    const index = Number(row.dataset.i ?? row.querySelector('[data-select]')?.dataset.select);
    const item = plItems()[index];
    if (!item) return;
    event.preventDefault();
    event.stopPropagation();
    plBatchState.edit = true;
    plToggleSelection(item, !plBatchState.selected.has(item), event.shiftKey);
    renderPl();
  });
  $('#plBody').addEventListener('change', event => {
    const box = event.target.closest('[data-select]');
    if (!box) return;
    const item = plItems()[Number(box.dataset.select)];
    if (!item) return;
    plToggleSelection(item, box.checked, false);
    box.closest('label').classList.toggle('selected', box.checked);
    plUpdateTools();
  });
  btn.onclick = e => {
    e.stopPropagation();
    if (pop.classList.contains('show')) { closePops(); return; }
    PL.view = 'list';
    PL.ask = null;
    plBatchState.edit = false;
    plBatchState.selected.clear();
    $('#plSearch').value = plBatchState.query = '';
    pop._place = placePl;
    openPop(pop, btn);
    btn.classList.add('open');
    renderPl();
  };
  $('#plSelect').onclick = e => { e.stopPropagation(); PL.view = 'pick'; PL.ask = null; renderPl(); };
  $('#plInsert').onclick = e => { e.stopPropagation(); PL.view = 'add'; PL.ask = null; renderPl(); };
  $('#plClear').onclick = e => { e.stopPropagation(); plClearAsk(); };
  $('#plImport').onclick = () => plFileAction('import');
  $('#plExport').onclick = () => plFileAction('export');

  // 面板内统一委托：删除 / 确认条 / 选歌单 / 加歌 / 播放
  pop.addEventListener('click', e => {
    const t = e.target;
    const action = t.closest('[data-fav], [data-addpl]');
    if (action) {
      const row = action.closest('.pl-row');
      const i = Number(row.dataset.i);
      const track = PL.view === 'add' ? PL.cands[Number(row.dataset.add)] : qTrack(i) || plItems()[i];
      clickItemAction(e, track);
      return;
    }
    const artist = t.closest('[data-artist-row]');
    if (artist) {
      const i = Number(artist.closest('[data-i]').dataset.i);
      const track = qTrack(i) || plItems()[i];
      if (track?.artist) { e.stopPropagation(); return window.PersonalMusic.showArtist(track); }
    }
    const del = t.closest('[data-del]');
    if (del) { e.stopPropagation(); plRemove(del.dataset.del, Number(del.closest('[data-i]').dataset.i)); return; }
    const mv = t.closest('[data-mv]');
    if (mv) {
      e.stopPropagation();
      const row = mv.closest('.pl-row[data-i]');
      if (row) plMove(Number(row.dataset.i), Number(mv.dataset.mv));
      return;
    }
    const ans = t.closest('[data-pl]');
    if (ans) {
      e.stopPropagation();
      const ask = PL.ask;
      PL.ask = null;
      if (ans.dataset.pl === 'yes') ask?.run();
      if (ans.dataset.pl === 'append') ask?.append?.();
      renderPl();
      return;
    }
    const back = t.closest('[data-view]');
    if (back) { e.stopPropagation(); PL.view = back.dataset.view; PL.ask = null; renderPl(); return; }
    const sel = t.closest('[data-src]');
    if (sel) { e.stopPropagation(); plSelectSource(PL.sources[Number(sel.dataset.src)]); return; }
    const add = t.closest('[data-add]');
    if (add) { e.stopPropagation(); plAppend(PL.cands[Number(add.dataset.add)]); return; }
    const row = t.closest('.pl-row[data-i]');
    if (row && PL.view === 'list') plPlay(Number(row.dataset.i));
  });
}

/* ------------------------------------------------------------------ 红心、最近播放与自建歌单 */
const USER_LIST_NAMES = { fav: '红心收藏', recent: '最近播放' };
const USER_LIST_SOURCES = { local: '本地', netease: '网易云', bilibili: 'B站', qqapp: 'QQ', kugou: '酷狗', navidrome: 'Navidrome', webdav: 'WebDAV' };
const HISTORY_LIMIT = 200;
const MAX_CUSTOM_PLAYLISTS = 100;
const MAX_CUSTOM_TRACKS = 2000;
const isUserListMode = mode => mode === 'fav' || mode === 'recent' || mode === 'custom';
const activePlaylist = () => S.playlists.find(playlist => playlist.id === S.activePlaylistId);
const userListEntries = mode => mode === 'fav' ? S.favorites : mode === 'recent' ? S.history : activePlaylist()?.tracks || [];

function paintCustomPlaylists() {
  const list = $('#libCustomList');
  const focusedId = list.contains(document.activeElement) ? document.activeElement.dataset.plId : '';
  const scrollLeft = list.scrollLeft;
  list.innerHTML = S.playlists.map(playlist => {
    const on = S.srcMode === 'custom' && playlist.id === S.activePlaylistId;
    return '<button type="button" class="sleep-chip' + (on ? ' on' : '') + '" data-pl-id="' + esc(playlist.id)
      + '" title="' + esc(playlist.name) + '" aria-pressed="' + on + '"><span>' + esc(playlist.name)
      + '</span><span class="lib-quick-count">' + playlist.tracks.length + '</span></button>';
  }).join('');
  list.scrollLeft = scrollLeft;
  if (focusedId) list.querySelector('[data-pl-id="' + CSS.escape(focusedId) + '"]')?.focus({ preventScroll: true });
}

function playlistName(value) {
  const name = value.trim().slice(0, 60).trimEnd();
  if (!name || /^data:/i.test(name)) { toast('请输入有效的歌单名称'); return ''; }
  return name;
}

function createCustomPlaylist(value, item) {
  const name = playlistName(value);
  if (!name) return null;
  if (S.playlists.length >= MAX_CUSTOM_PLAYLISTS) { toast('最多可创建 100 个歌单'); return null; }
  const now = Date.now();
  const id = 'pl_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  S.playlists.push({ id, name, createdAt: now, updatedAt: now, tracks: item ? [{ ...item, addedAt: now }] : [] });
  saveUserLists();
  refreshUserLists('custom');
  return id;
}

const PICKER_SOURCES = { net: 'netease', ne: 'netease', bil: 'bilibili', qqapp: 'qqapp' };
const PICKER_LABELS = { netease: '网易云', qqapp: 'QQ 音乐', bilibili: '哔哩哔哩' };
const playlistPicker = { item: null, owner: null, account: null, recent: '' };

function defaultPickerSource() {
  const selected = PICKER_SOURCES[S.srcMode];
  if (selected) return selected;
  const current = PICKER_SOURCES[S.idn.current];
  const loggedIn = S.idn.providers.filter(p => p.activeId).map(p => PICKER_SOURCES[p.id]);
  if (S.ne.loggedIn) loggedIn.push('netease');
  if (S.bil.status?.loggedIn && !S.bil.status.expired) loggedIn.push('bilibili');
  return [playlistPicker.recent, current, ...loggedIn].find(id => id && loggedIn.includes(id))
    || playlistPicker.recent || current || 'netease';
}

function pickerAccountMessage(message, action = '') {
  $('#plAccountList').innerHTML = '<div class="pl-picker-message">' + esc(message)
    + (action ? '<button type="button" class="ghost lib-action" data-picker-action="' + action + '">'
      + (action === 'login' ? '去登录' : '重试') + '</button>' : '') + '</div>';
}

async function loadPickerAccount(source) {
  const item = playlistPicker.item;
  // 每次换平台、关闭或重开都换掉对象，迟到的响应不能覆盖另一个账号的列表。
  const account = playlistPicker.account = { source, busy: false };
  const select = $('#plPickerSource');
  select.disabled = false;
  select.value = source || defaultPickerSource();
  for (const option of select.options) option.textContent = PICKER_LABELS[option.value];
  $('#plPickerHint').hidden = true;
  pickerAccountMessage('正在读取歌单…');
  placePop($('#popPlPicker'));
  if (!source && !PICKER_SOURCES[S.srcMode]) {
    await idnLoad(false);
    if (playlistPicker.account !== account) return;
  }
  source ||= defaultPickerSource();
  account.source = select.value = source;
  const label = PICKER_LABELS[source];
  let result;
  try { result = await window.api.accPlaylistsForPicker(source); }
  catch { result = null; }
  if (playlistPicker.account !== account) return;
  if (result?.error?.code === 'E_AUTH_REQUIRED') {
    pickerAccountMessage('登录' + label + '后可添加到账号歌单', 'login');
  } else if (!result?.ok) {
    pickerAccountMessage(result?.error?.message || '歌单读取失败', 'retry');
  } else {
    account.revision = result.revision;
    if (result.nickname) select.selectedOptions[0].textContent = label + ' · ' + result.nickname;
    const list = $('#plAccountList');
    $('#plPickerHint').hidden = !result.items.length || sourceOf(item.id) === source;
    if (!result.items.length) pickerAccountMessage(source === 'bilibili' ? '暂无收藏夹' : '暂无自建歌单');
    else list.innerHTML = result.items.map(p =>
      `<button type="button" class="pl-picker-option" data-account-pl="${esc(p.id)}" title="加入「${esc(p.name)}」">
        <span>${esc(p.name)}</span><small>${Number(p.count) || 0} ${source === 'bilibili' ? '个视频' : '首'}</small>
      </button>`).join('');
    list.scrollTop = 0;
  }
  placePop($('#popPlPicker'));
}

function openPickerLogin(source) {
  closePops();
  if (source === 'netease') return neGotoLogin();
  openDrawer($('#dSet'), 'secAcc');
  if (source === 'bilibili') {
    if (!$('#bilQrWrap').classList.contains('show')) void bilQrStart();
    $('#bilQrWrap').scrollIntoView({ block: 'nearest' });
  } else {
    const card = $('.acccard[data-p="qqapp"]');
    card?.querySelector('.authrow button')?.click();
    card?.scrollIntoView({ block: 'nearest' });
  }
}

function refreshAccountPlaylist(source, id) {
  if (source === 'netease') {
    const coll = S.ne.coll;
    if (coll?.kind === 'playlist' && String(coll.id) === id) {
      if (S.ne.view === 'coll') void neOpenColl('playlist', id, coll.name, 'mine');
      else { S.ne.collSeq++; S.ne.coll = null; }
    }
    void neEnsureHome(true);
  } else if (source === 'qqapp') {
    const st = S.up.qqapp;
    if (st.view === 'tracks' && String(st.id) === id) void upOpen(source, st.id, st.name, true);
    void upEnsure(source, true);
  } else {
    const fav = S.bil.fav;
    if (fav.id === id) {
      S.bil.fav = { ...fav, page: 0, items: [], hasMore: false };
      void bilFavPage(1);
    }
    void bilEnsureFavs(true);
  }
}

async function writePickerAccount(button) {
  const { account, item } = playlistPicker;
  if (!item || !account?.revision || account.busy) return;
  account.busy = true;
  const { source, revision } = account;
  const id = button.dataset.accountPl;
  const count = button.querySelector('small');
  const before = count.textContent;
  count.textContent = '添加中…';
  $('#plPickerSource').disabled = true;
  for (const row of $$('#plAccountList button')) row.disabled = true;
  let result;
  try {
    const { id: trackId, title, artist, duration } = item;
    result = await window.api.addToAccountPlaylist(source, revision, id, { id: trackId, title, artist, duration });
  } catch { result = null; }
  if (playlistPicker.account === account) {
    account.busy = false;
    $('#plPickerSource').disabled = false;
    for (const row of $$('#plAccountList button')) row.disabled = false;
    count.textContent = before;
    if (result?.ok) closePlaylistPicker(true);
    else if (result?.error?.code === 'E_AUTH_REQUIRED') pickerAccountMessage('登录已失效，请重新登录', 'login');
    else if (['E_ACCOUNT_CHANGED', 'E_BAD_ARGS'].includes(result?.error?.code)) void loadPickerAccount(source);
  }
  toast(result?.message || result?.error?.message || '添加失败，请稍后重试');
  if (result?.ok) refreshAccountPlaylist(source, id);
}

function closePlaylistPicker(restoreFocus = false) {
  const pop = $('#popPlPicker');
  if (pop._anchor) {
    pop._anchor.setAttribute('aria-expanded', 'false');
    if (restoreFocus) pop._anchor.focus({ preventScroll: true });
  }
  pop._anchor = null;
  pop.classList.remove('show');
  playlistPicker.item = null;
  playlistPicker.owner = null;
  playlistPicker.account = null;
}

function renderPlaylistPicker(focusedId = '') {
  const { item, owner } = playlistPicker;
  if (!item) return;
  const pop = $('#popPlPicker');
  item.id = favoriteId(item.id);
  $('#plPickerTrack').textContent = [item.title, item.artist].filter(Boolean).join(' · ');
  const list = $('#plPickerList');
  const top = list.scrollTop;
  list.innerHTML = S.playlists.map(playlist => {
    const checked = playlist.tracks.some(track => track.id === item.id);
    return '<label class="pl-picker-option" title="' + esc(playlist.name) + '">'
      + '<input type="checkbox" data-pl-pick="' + esc(playlist.id) + '"' + (checked ? ' checked' : '')
      + '><span>' + esc(playlist.name) + '</span><small>' + playlist.tracks.length + '</small></label>';
  }).join('');
  list.scrollTop = top;
  if (focusedId) list.querySelector('[data-pl-pick="' + CSS.escape(focusedId) + '"]')?.focus({ preventScroll: true });
  if (owner && !pop._anchor?.isConnected) {
    pop._anchor = [...owner.querySelectorAll('[data-addpl]')].find(button => favoriteId(button.dataset.addpl) === item.id) || null;
  }
  pop._anchor?.setAttribute('aria-expanded', 'true');
  placePop(pop);
}

function openPlaylistPicker(anchor, track) {
  const pop = $('#popPlPicker');
  const same = pop.classList.contains('show') && pop._anchor === anchor;
  closePlaylistPicker();
  if (same) return;
  const item = userListItem(track);
  if (!item) return;
  playlistPicker.item = item;
  playlistPicker.owner = anchor.closest('#popPl, #libList');
  pop._anchor = anchor;
  $('#plPickerForm').reset();
  pop.classList.add('show');
  renderPlaylistPicker();
  void loadPickerAccount();
  $('#plPickerSource').focus({ preventScroll: true });
}

function updateCustomPlaylistTracks(playlist, tracks) {
  playlist.tracks = tracks;
  playlist.updatedAt = Date.now();
  saveUserLists();
  refreshUserLists('custom');
}

function bindCustomPlaylists(cancelSearch) {
  $('#plPickerSource').onchange = e => {
    playlistPicker.recent = e.target.value;
    void loadPickerAccount(e.target.value);
  };
  $('#plAccountList').onclick = e => {
    const button = e.target.closest('button');
    const account = playlistPicker.account;
    if (!button || !account || account.busy) return;
    if (button.dataset.pickerAction === 'login') openPickerLogin(account.source);
    else if (button.dataset.pickerAction === 'retry') void loadPickerAccount(account.source);
    else if (button.dataset.accountPl) void writePickerAccount(button);
  };
  const form = $('#plCreateForm');
  const toggleCreate = show => {
    form.hidden = !show;
    $('#btnNewPl').setAttribute('aria-expanded', String(show));
    if (show) $('#plCreateName').focus();
    else form.reset();
  };
  $('#btnNewPl').onclick = () => toggleCreate(form.hidden);
  $('#btnCancelNewPl').onclick = () => { toggleCreate(false); $('#btnNewPl').focus(); };
  form.onsubmit = e => {
    e.preventDefault();
    const id = createCustomPlaylist($('#plCreateName').value);
    if (!id) return;
    toggleCreate(false);
    cancelSearch();
    setSource('custom', id);
    $('#libCustomList [aria-pressed="true"]')?.focus();
  };
  $('#libCustomList').onclick = e => {
    const button = e.target.closest('[data-pl-id]');
    if (!button) return;
    toggleCreate(false);
    cancelSearch();
    setSource('custom', button.dataset.plId);
    $('#libCustomList [aria-pressed="true"]')?.focus({ preventScroll: true });
  };
  $('#plPickerList').onchange = e => {
    const input = e.target.closest('[data-pl-pick]');
    if (!input || !playlistPicker.item) return;
    const playlist = S.playlists.find(row => row.id === input.dataset.plPick);
    if (!playlist) return;
    const item = playlistPicker.item;
    if (input.checked && playlist.tracks.length >= MAX_CUSTOM_TRACKS) {
      input.checked = false;
      toast('这个歌单最多收录 2000 首');
      return;
    }
    const tracks = playlist.tracks.filter(track => track.id !== item.id);
    if (input.checked) tracks.push({ ...item, addedAt: Date.now() });
    updateCustomPlaylistTracks(playlist, tracks);
    renderPlaylistPicker(playlist.id);
  };
  $('#plPickerForm').onsubmit = e => {
    e.preventDefault();
    if (!playlistPicker.item) return;
    const id = createCustomPlaylist($('#plPickerName').value, playlistPicker.item);
    if (!id) return;
    e.target.reset();
    renderPlaylistPicker(id);
  };
  document.addEventListener('click', e => {
    if (playlistPicker.item && !e.target.closest('#popPlPicker, [data-addpl]')) closePlaylistPicker();
  }, true);
  window.addEventListener('resize', () => placePop($('#popPlPicker')));
  document.addEventListener('scroll', e => {
    const pop = $('#popPlPicker');
    if (pop._anchor?.isConnected && !pop.contains(e.target)) placePop(pop);
  }, true);
}

function userListItem(track) {
  const item = plToItem(track);
  if (!item.id) return null;
  item.id = favoriteId(item.id);
  item.source = sourceOf(item.id);
  return item;
}

function paintLibQuick() {
  $$('#libQuick [data-qsrc]').forEach(button => {
    const mode = button.dataset.qsrc;
    const on = S.srcMode === mode;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
    if (mode === 'private') return;
    $('.lib-quick-count', button).textContent = String(userListEntries(mode).length);
  });
}

function syncFavoriteButtons() {
  for (const button of $$('[data-fav]')) {
    const id = favoriteId(button.dataset.fav);
    const on = S.favSet.has(id);
    button.dataset.fav = id;
    button.setAttribute('aria-pressed', String(on));
    button.title = favoriteTitle(on);
  }
}

function refreshUserLists(mode) {
  paintLibQuick();
  if (!mode || mode === 'custom') paintCustomPlaylists();
  if (isUserListMode(S.srcMode) && (!mode || S.srcMode === mode)) renderUserList();
  if (PL.view === 'pick' && $('#popPl').classList.contains('show')) renderPl();
}

let listsSaveTimer = null;
let listsSaveRevision = 0;
const userListsSnapshot = () => ({
  version: 2, updatedAt: S.listsUpdatedAt, favorites: S.favorites, history: S.history,
  playlists: S.playlists, sourceFallbacks: S.sourceFallbacks
});

function installUserLists(lists) {
  clearTimeout(listsSaveTimer);
  listsSaveRevision++;
  S.favorites = lists.favorites;
  S.favSet = new Set(lists.favorites.map(item => item.id));
  S.history = lists.history;
  S.playlists = lists.playlists || [];
  S.sourceFallbacks = lists.sourceFallbacks || {};
  S.listsUpdatedAt = lists.updatedAt;
  S.listsDirty = false;
}

function saveUserLists() {
  S.listsDirty = true;
  S.listsUpdatedAt = Date.now();
  const revision = ++listsSaveRevision;
  clearTimeout(listsSaveTimer);
  if (!backupState.importing) listsSaveTimer = setTimeout(() => persistUserLists(revision).catch(() => {}), 200);
}

async function persistUserLists(revision = listsSaveRevision) {
  const saved = await window.api.setUserLists(userListsSnapshot());
  if (saved && revision === listsSaveRevision) S.listsDirty = false;
}

function toggleFavorite(trackOrItem) {
  const item = userListItem(trackOrItem);
  if (!item) return;
  const on = S.favSet.has(item.id);
  if (on) {
    S.favSet.delete(item.id);
    S.favorites = S.favorites.filter(x => x.id !== item.id);
  } else {
    S.favSet.add(item.id);
    S.favorites.unshift({ ...item, addedAt: Date.now() });
  }
  saveUserLists();
  refreshUserLists('fav');
  syncFavoriteButtons();
  toast(on ? '已取消收藏' : '已加入红心收藏');
}

/* BV 的普通视频行可在 CID 未知时收藏，识别出 P1 后沿用该收藏与播放记录。 */
function reconcileUserListIds() {
  const remap = (list, allowRepeats = false) => {
    if (!list.some(item => favoriteId(item.id) !== item.id)) return list;
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const id = favoriteId(item.id);
      if (!allowRepeats && seen.has(id)) continue;
      seen.add(id);
      out.push(id === item.id ? item : { ...item, id });
    }
    return out;
  };
  const favorites = remap(S.favorites);
  const history = remap(S.history);
  let playlistChanged = false;
  for (const playlist of S.playlists) {
    const tracks = remap(playlist.tracks, playlist.allowRepeats);
    if (tracks === playlist.tracks) continue;
    playlist.tracks = tracks;
    playlist.updatedAt = Date.now();
    playlistChanged = true;
  }
  if (favorites === S.favorites && history === S.history && !playlistChanged) return;
  S.favorites = favorites;
  S.favSet = new Set(favorites.map(item => item.id));
  S.history = history;
  saveUserLists();
  refreshUserLists();
  renderPlaylistPicker();
}

function rememberBilFirstPage(bvid, cid) {
  const id = bilDefaultId(bvid);
  const path = BIL_PREFIX + bvid + ':' + cid;
  if (S.bil.firstPages.get(id) === path) return;
  S.bil.firstPages.set(id, path);
  const bare = BIL_PREFIX + bvid;
  for (const key of [id, bare]) {
    const old = savedFallback(key);
    if (!old) continue;
    const current = savedFallback(path);
    if (!current || old.updatedAt > current.updatedAt) S.sourceFallbacks[path] = old;
    delete S.sourceFallbacks[key];
    saveUserLists();
  }
  const matches = item => item.id === id || item.id === bare;
  if (S.favSet.has(id) || S.favSet.has(bare) || S.history.some(matches)
      || S.playlists.some(playlist => playlist.tracks.some(matches))) reconcileUserListIds();
  syncFavoriteButtons();
}

function renderUserList() {
  const mode = S.srcMode;
  const playlist = mode === 'custom' ? activePlaylist() : null;
  const items = userListEntries(mode);
  const name = playlist?.name || USER_LIST_NAMES[mode];
  const q = ($('#q').value || '').trim().toLowerCase();
  const positions = [];
  const rows = q ? items.filter((item, index) => {
    const match = [item.title, item.artist, item.album].join(' ').toLowerCase().includes(q);
    if (match) positions.push(index);
    return match;
  }) : items;
  const lookup = batchTrackLookup();
  const list = $('#libList');
  const disabled = items.length ? '' : ' disabled';
  $('#libCount').textContent = (q ? rows.length + ' / ' : '') + items.length + ' 首';
  list.innerHTML = (playlist ? '<h4 class="lib-pl-name">' + esc(name) + '</h4>' : '')
    + '<div class="lib-list-actions">'
    + '<button type="button" class="ghost lib-action" data-act="userlistsload" title="替换播放列表"' + disabled + '>全部载入播放列表</button>'
    + (playlist ? '<button type="button" class="ghost lib-action" id="btnRenamePl" aria-controls="plRenameForm" aria-expanded="false">重命名</button>'
      + '<button type="button" class="ghost lib-action" id="btnDeletePl" aria-controls="plDeleteBox" aria-expanded="false">删除歌单</button>' : '')
    + (mode === 'recent'
      ? '<button type="button" class="ghost lib-action" data-act="userlistsclear"' + disabled + '>清空最近播放</button>'
      : '')
    + '</div>'
    + (playlist ? '<form class="pl-name-form" id="plRenameForm" hidden>'
      + '<input class="lin" id="plRenameName" aria-label="歌单名称" maxlength="60" required autocomplete="off" value="' + esc(name) + '">'
      + '<button type="submit" class="ghost lib-action">保存</button>'
      + '<button type="button" class="ghost lib-action" id="btnCancelRenamePl">取消</button></form>'
      + '<div class="lib-pl-confirm" id="plDeleteBox" hidden>删除「' + esc(name) + '」？'
      + '<button type="button" class="ghost lib-action" id="btnConfirmDeletePl">确认删除</button>'
      + '<button type="button" class="ghost lib-action" id="btnCancelDeletePl">取消</button></div>' : '')
    + (rows.length ? rows.map((item, i) => `<div class="item" data-qitem="${i}" data-user-id="${esc(item.id)}">
        ${thumbHTML(item.title, trackArt(item, lookup))}
        <div class="ii"><div class="n">${esc(item.title)}<span class="tag">${USER_LIST_SOURCES[item.source] || '本地'}</span></div>
        <div class="d">${esc(item.artist || '未知艺人')}</div></div>
        <div class="r">${esc(durationText(item))}</div>${itemActions(item.id, !!playlist)}
      </div>`).join('') : emptyRow(q ? '没有匹配的曲目' : (mode === 'fav'
      ? '点曲目旁的红心，收藏的歌曲会出现在这里。'
      : playlist ? '点曲目旁的「加入歌单」收录歌曲。' : '播放过的曲目会出现在这里。')));
  fillThumbs(list);
  if (playlist) bindCustomPlaylistActions(playlist);
  list.onclick = e => {
    if (e.target.closest('[data-act="userlistsload"]')) {
      if (items.length) plReplace(plNormalize(items.map(plToItem)), name);
      return;
    }
    if (mode === 'recent' && e.target.closest('[data-act="userlistsclear"]')) {
      S.history = [];
      saveUserLists();
      refreshUserLists('recent');
      toast('已清空最近播放');
      return;
    }
    const row = e.target.closest('[data-qitem]');
    if (!row) return;
    const index = Number(row.dataset.qitem);
    const item = rows[index];
    if (!item) return;
    if (playlist && e.target.closest('[data-pl-remove]')) {
      const at = q ? positions[index] : index;
      if (activePlaylist() !== playlist || playlist.tracks[at] !== item) return toast('歌单已变化，请重新选择');
      updateCustomPlaylistTracks(playlist, items.filter((_, i) => i !== at));
      return;
    }
    if (clickItemAction(e, item)) return;
    const track = resolveTrack(item.id);
    if (!track && item.source === 'local') { toast('这首不在曲库里了：' + item.title); return; }
    const qi = plInsertAfterCurrent(track || item);
    if (qi >= 0) void playAt(qi);
  };
  markedEl = null;
  markCurrent();
}

function bindCustomPlaylistActions(playlist) {
  const rename = $('#plRenameForm');
  const deletion = $('#plDeleteBox');
  const show = (renameOpen, deleteOpen) => {
    rename.hidden = !renameOpen;
    deletion.hidden = !deleteOpen;
    $('#btnRenamePl').setAttribute('aria-expanded', String(renameOpen));
    $('#btnDeletePl').setAttribute('aria-expanded', String(deleteOpen));
  };
  $('#btnRenamePl').onclick = () => {
    show(true, false);
    $('#plRenameName').focus();
    $('#plRenameName').select();
  };
  $('#btnCancelRenamePl').onclick = () => { show(false, false); rename.reset(); $('#btnRenamePl').focus(); };
  rename.onsubmit = e => {
    e.preventDefault();
    const name = playlistName($('#plRenameName').value);
    if (!name) return;
    playlist.name = name;
    playlist.updatedAt = Date.now();
    saveUserLists();
    refreshUserLists('custom');
    $('#btnRenamePl').focus();
  };
  $('#btnDeletePl').onclick = () => { show(false, true); $('#btnConfirmDeletePl').focus(); };
  $('#btnCancelDeletePl').onclick = () => { show(false, false); $('#btnDeletePl').focus(); };
  $('#btnConfirmDeletePl').onclick = () => {
    S.playlists = S.playlists.filter(row => row.id !== playlist.id);
    saveUserLists();
    setSource('local');
    refreshUserLists('custom');
    $('#btnNewPl').focus();
    toast('已删除歌单');
  };
}
