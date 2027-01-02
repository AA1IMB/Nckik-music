// 复用曲库输入框，切换模式时撤销旧的定时任务和结果。
(() => {
  const drawer = document.querySelector('#dLib');
  const toggle = document.querySelector('#openMulti');
  const query = document.querySelector('#q');
  const results = document.querySelector('#multiResults');
  const choices = [...document.querySelectorAll('#searchSources input')];
  const key = 'library.searchSources';
  let selected = ['netease', 'bilibili'];
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) selected = saved;
  } catch {}
  let enabled = false, timer, placeholder;
  for (const box of choices) {
    box.checked = selected.includes(box.value);
    box.onchange = () => {
      const values = choices.filter(el => el.checked).map(el => el.value);
      try { localStorage.setItem(key, JSON.stringify(values)); } catch { toast('未能保存音源选择'); }
      if (enabled) {
        discard();
        results.textContent = '音源已更改，按回车重新搜索';
      }
    };
  }
  const make = (tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };
  function button(text, action) {
    const node = make('button', text);
    node.className = 'ghost';
    node.onclick = action;
    return node;
  }
  let anchor;
  function clearSelection() {
    anchor = null;
    drawer.querySelector('.search-selected')?.classList.remove('search-selected');
  }
  function openAlbum(track, control, groupTracks) {
    clearSelection();
    const row = control.closest('.multi-row,.item');
    const body = drawer.querySelector('.dr-body');
    row.classList.add('search-selected');
    // 本地长列表可能回收原节点，保留行号以便重新定位。
    const key = ['data-i', 'data-ups', 'data-result-index'].find(key => row.hasAttribute(key));
    anchor = { control, term: query.value, mode: S.srcMode,
      fallback: key && '[' + key + '="' + row.getAttribute(key) + '"] [data-search-album]',
      offset: row.getBoundingClientRect().top - body.getBoundingClientRect().top };
    const rows = groupTracks || (S.srcMode === 'net' ? S.ne.items : S.srcMode === 'bil' ? S.bil.items
      : S.up[S.srcMode]?.search?.items);
    void window.PersonalMusic.showAlbum(track, undefined, rows);
  }
  document.querySelector('#artistPanel').addEventListener('close', () => {
    const saved = anchor;
    if (!saved) return;
    requestAnimationFrame(() => {
      if (saved !== anchor || saved.term !== query.value || saved.mode !== S.srcMode ||
          document.querySelector('#artistPanel').open || !drawer.classList.contains('show')) return;
      anchor = null;
      const target = saved.control.isConnected ? saved.control : saved.fallback && drawer.querySelector(saved.fallback);
      if (!target) return;
      const row = target.closest('.multi-row,.item');
      row.classList.add('search-selected');
      const body = drawer.querySelector('.dr-body');
      // 高分屏的滚动坐标会取整，给缩小后的视口留出焦点描边空间。
      const top = Math.max(4, Math.min(saved.offset, body.clientHeight - row.offsetHeight - 4));
      body.scrollTop += row.getBoundingClientRect().top - body.getBoundingClientRect().top - top;
      target.focus({ preventScroll: true });
    });
  });
  function accountChanged(provider) {
    const mode = ({qq:'qqapp', ne:'net', netease:'net', bilibili:'bil'})[provider] || provider;
    if (mode === 'net' || mode === 'bil') {
      const state = mode === 'net' ? S.ne : S.bil;
      state.seq++;
      state.items = [];
      state.busy = false;
      state.err = '';
      if (state.view === 'search') state.view = mode === 'net' ? 'home' : 'idle';
    } else if (S.up[mode]) S.up[mode].search = null;
    if (enabled || !provider || (mode === S.srcMode && query.value.trim())) {
      clearSelection();
      query.value = '';
      query.oninput();
      clearTimeout(timer);
      if (enabled) results.textContent = '账号已变更，请重新搜索';
    }
  }

  const core = window.NckikCore.searchCatalog;
  const state = core.session();
  const labels = { navidrome:'Navidrome', webdav:'WebDAV', local:'本地', netease:'网易云音乐', bilibili:'哔哩哔哩', qqapp:'QQ 音乐', kugou:'酷狗音乐' };
  const categories = { songs:'单曲', albums:'专辑', artists:'歌手' };
  const body = drawer.querySelector('.dr-body');
  const panel = document.querySelector('#artistPanel');
  const groups = new Map();
  const positions = new Map();
  const direct = source => source === 'local' || source === 'netease';
  const modeSource = () => ({ net:'netease', bil:'bilibili' })[S.srcMode] || S.srcMode;
  const choice = () => enabled ? choices.filter(el => el.checked).map(el => el.value) :
    S.srcMode === 'private' ? ['navidrome', 'webdav'].filter(source => privateStatus?.[source]?.enabled) : [modeSource()];
  const accepts = () => enabled || (!!query.value.trim() && (!!labels[modeSource()] || S.srcMode === 'private' && choice().length > 0) &&
    !(S.srcMode === 'bil' && /BV[0-9A-Za-z]{10}/.test(query.value)));

  function discard() {
    clearTimeout(timer);
    clearSelection();
    state.reset();
    groups.clear();
    positions.clear();
    results.replaceChildren();
    results.hidden = !accepts();
    drawer.classList.toggle('aggregating', !results.hidden);
  }
  function reset() {
    if (enabled) query.placeholder = placeholder;
    enabled = false;
    discard();
    results.hidden = true;
    drawer.classList.remove('aggregating');
    toggle.classList.remove('on');
    toggle.setAttribute('aria-checked', 'false');
  }
  function submit() {
    clearTimeout(timer);
    if (!accepts()) return false;
    const term = query.value.trim(), sources = choice();
    if (term && term === state.term && sources.join() === state.sources.join()) return true;
    discard();
    if (!sources.length) results.textContent = '请在设置 → 曲库中选择搜索音源';
    else if (!term) results.textContent = '输入关键词搜索单曲、专辑或歌手';
    else {
      state.reset(term, sources);
      const tabs = make('div', '');
      tabs.className = 'catalog-tabs';
      tabs.setAttribute('role', 'tablist');
      tabs.setAttribute('aria-label', '搜索分类');
      for (const [kind, label] of Object.entries(categories)) {
        if (kind === 'albums' && sources.every(s => s === 'bilibili')) continue;
        const tab = button(label, () => select(kind));
        tab.dataset.kind = kind;
        tab.id = 'catalog-' + kind;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', 'catalog-results');
        tabs.append(tab);
      }
      const list = make('div', '');
      list.id = 'catalog-results';
      list.setAttribute('role', 'tabpanel');
      results.append(tabs, list);
      function select(kind) {
        positions.set(state.kind, body.scrollTop);
        state.select(kind);
        for (const tab of tabs.children) {
          tab.tabIndex = tab.dataset.kind === kind ? 0 : -1;
          tab.setAttribute('aria-selected', String(tab.tabIndex === 0));
        }
        list.setAttribute('aria-labelledby', 'catalog-' + kind);
        list.replaceChildren();
        groups.clear();
        for (const source of sources) {
          if (kind === 'albums' && source === 'bilibili') continue;
          const section = make('section', '');
          groups.set(source, section);
          list.append(section);
          void load(source, direct(source) ? kind : 'songs');
        }
        body.scrollTop = positions.get(kind) || 0;
      }
      select('songs');
    }
    return true;
  }
  function input(composing) {
    discard();
    if (!accepts()) return false;
    if (S.srcMode === 'bil') S.bil.seq++;
    if (!composing) timer = setTimeout(submit, S.srcMode === 'local' && !enabled ? 120 : 400);
    return true;
  }
  toggle.onclick = () => {
    if (enabled) reset();
    else {
      enabled = true;
      placeholder = query.placeholder;
      query.placeholder = '搜索单曲 / 专辑 / 歌手';
      toggle.classList.add('on');
      toggle.setAttribute('aria-checked', 'true');
    }
    query.oninput();
    if (enabled) submit();
    query.focus();
  };

  results.onkeydown = event => {
    const tab = event.target.dataset.kind;
    const key = event.key;
    if (key === 'Escape') {
      if (!libraryDocked) return;
      event.stopPropagation();
      query.focus();
      return;
    }
    if (!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp','Home','End'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    const controls = [...results.querySelectorAll('button:not(:disabled)')].filter(el =>
      tab && !['ArrowDown','ArrowUp'].includes(key) ? el.dataset.kind : el.tabIndex >= 0);
    const step = ['ArrowLeft','ArrowUp'].includes(key) ? -1 : 1;
    const index = key === 'Home' ? 0 : key === 'End' ? controls.length - 1 :
      (controls.indexOf(event.target) + step + controls.length) % controls.length;
    controls[index]?.focus();
    if (tab && controls[index]?.dataset.kind) controls[index].click();
  };

  function localPage(request, term) {
    const { category, offset } = request;
    const library = window.NckikCore.libraryIndex;
    if (!request.index) {
      const tracks = S.tracks.filter(t => sourceOf(t.path || t.id) === 'local');
      if (category === 'songs') request.index = library.searchLocalTracks(tracks, term);
      else {
        const entries = core.catalog('local', category, tracks, false);
        request.index = library.searchLocalTracks(entries.map(entry => ({
          title: entry.name, artist: entry.artist, album: [entry.year, entry.alias, entry.version].join(' '), entry
        })), term).map(({ entry }) => ({ ...entry, tracks: entry.indices.map(i => tracks[i]) }));
      }
    }
    return { ok:true, items: request.index.slice(offset, offset + 40), more: offset + 40 < request.index.length };
  }

  async function privatePage(request, term) {
    request.index ??= request.source === 'navidrome' ? await window.api.privNavidromeSearch(term) :
      (await window.api.privWebDavTracks()).filter(t => trackSearchKey(t).includes(term.toLowerCase()));
    const end = request.offset + 40;
    return { ok:true, items:request.index.slice(request.offset, end), more:end < request.index.length };
  }

  async function load(source, category, action = 'load') {
    const old = state.page(source, category);
    const req = state.begin(source, category, action);
    if (!req) return draw(source);
    req.index = old?.index;
    draw(source);
    const term = state.term, api = window.api;
    let deadline;
    try {
      const method = { songs:'neSearch', albums:'neSearchAlbums', artists:'neSearchArtists' }[category];
      const task = source === 'navidrome' || source === 'webdav' ? privatePage(req, term) :
        source === 'local' ? localPage(req, term) : source === 'netease' ? api[method](term, 40, req.offset)
        : source === 'bilibili' ? api.bilSearch(term, 40, req.page) : api.accSearch(source, term, req.page);
      const result = await Promise.race([task, new Promise((_, reject) => {
        deadline = setTimeout(() => reject(Error('请求超时')), 18000);
      })]);
      if (!result?.ok) {
        const error = result?.error;
        throw Error(/AUTH|LOGIN|301|401|登录|授权|过期/.test([error?.code, error?.message].join(' ')) ?
          '请登录或重新授权' : '搜索失败');
      }
      const raw = result.tracks || result.items || [];
      const seen = new Set(req.rows.map(row => row.stableId || row.path || row.id));
      const rows = (source === 'qqapp' || source === 'kugou' ? raw.map(t => normalizeUpTrack(source, t)) : raw)
        .filter(t => {
          if (source === 'local') return true;
          const key = t.stableId || t.path || t.id;
          if (!key || seen.has(key) || (category === 'songs' && sourceOf(key) !== source)) return false;
          seen.add(key);
          return true;
        });
      const more = result.more ?? (source === 'bilibili' ? rows.length && result.total > req.offset + raw.length :
        raw.length >= (source === 'netease' ? 40 : 30));
      if (!state.finish(req, rows, !!more, '', result.consumed ?? raw.length)) return;
    } catch (error) {
      const message = /登录|授权|过期|重新连接|认证|401/.test(error.message) ? '请登录或重新授权' :
        error.message === '请求超时' ? error.message : '搜索失败';
      if (!state.finish(req, [], false, message)) return;
    } finally { clearTimeout(deadline); }
    if (category === state.kind || !direct(source)) draw(source, action !== 'load');
  }

  function describe(entry) {
    const count = entry.trackCount || entry.indices?.length;
    return [entry.name, entry.artist, entry.year, entry.version, entry.alias,
      count && count + ' 首', entry.albumCount && entry.albumCount + ' 张专辑',
      entry.stableId && '编号 ' + entry.stableId, entry.derived && '来自当前结果'].filter(Boolean).join(' · ');
  }
  function openEntry(source, kind, entry, control) {
    const tracks = entry.tracks || [];
    const track = { ...tracks[0], sourceLocked:true, catalogSource:source, version:entry.version };
    const row = control.closest('.multi-row');
    clearSelection();
    row.classList.add('search-selected');
    // 加载下一页时仍能进入已显示的条目，异步重绘后按原行和按钮还原。
    const section = groups.get(source);
    state.push({ control, section, rowIndex:[...section.children].indexOf(row), buttonIndex:[...row.children].indexOf(control),
      top:body.scrollTop, offset:row.getBoundingClientRect().top - body.getBoundingClientRect().top });
    if (kind === 'albums') {
      track.album = entry.name;
      track.albumArtist = entry.artist;
      track.albumId = entry.stableId;
      track.year = entry.year;
      void window.PersonalMusic.showAlbum(track, tracks);
    } else {
      track.artist = entry.name;
      void window.PersonalMusic.showArtist(track, { name:entry.name, id:entry.stableId }, tracks);
    }
  }
  panel.addEventListener('close', () => {
    const saved = state.back();
    if (!saved) return;
    requestAnimationFrame(() => {
      if (panel.open || !saved.section.isConnected || saved.term !== state.term) return;
      const control = saved.control.isConnected ? saved.control : saved.section.children[saved.rowIndex]?.children[saved.buttonIndex];
      if (!control) return;
      const row = control.closest('.multi-row');
      row.classList.add('search-selected');
      body.scrollTop = saved.top;
      body.scrollTop += row.getBoundingClientRect().top - body.getBoundingClientRect().top - saved.offset;
      control.focus({ preventScroll:true });
    });
  });
  function draw(source, refocus = false) {
    const section = groups.get(source);
    if (!section) return;
    const kind = state.kind, category = direct(source) ? kind : 'songs';
    const page = state.page(source, category);
    const derived = category !== kind;
    const entries = derived ? core.catalog(source, kind, page.rows).map(entry =>
      ({ ...entry, tracks:entry.indices.map(i => page.rows[i]) })) : page.rows;
    if (kind === 'artists' && source !== 'netease') for (const entry of entries) {
      entry.albumCount ??= core.catalog(source, 'albums', entry.tracks).length;
    }
    const name = labels[source];
    const heading = make('strong', [name, source === 'bilibili' && kind === 'artists' ? 'UP 主' : categories[kind],
      entries.length + ' 项', derived && '来自当前结果'].filter(Boolean).join(' · '));
    section.replaceChildren(heading);
    if (kind === 'songs') drawSongs(section, source, entries);
    else for (const entry of entries) {
      const row = make('div', '');
      row.className = 'multi-row';
      const control = button(describe(entry), () => openEntry(source, kind, entry, control));
      control.classList.add('catalog-entry');
      row.append(control);
      section.append(row);
    }
    if (page.busy) section.append(make('p', '正在搜索…'));
    else if (page.error) {
      section.append(make('p', page.error));
      if (/登录|授权|过期/.test(page.error)) section.append(button('去登录', () => openDrawer($('#dSet'), 'secAcc')));
      section.append(button('重试 ' + name, () => load(source, category, 'retry')));
    } else if (page.more) section.append(button('加载更多 · ' + name, () => load(source, category, 'more')));
    else if (!entries.length) section.append(make('p', derived ? '当前结果中暂无可确认的条目' : '暂无结果'));
    if (refocus && !panel.open && document.activeElement === document.body) {
      const buttons = section.querySelectorAll('button:not(:disabled)');
      buttons[buttons.length - 1]?.focus();
    }
  }

  function drawSongs(section, source, tracks) {
    const playable = tracks.filter(t => (t.path || t.id) && t.playable !== false && !t.unavailable);
    function play(list, index) {
      if (!enabled) {
        const t = list[index];
        if (source === 'local') return playIndex(S.tracks.indexOf(t));
        if (source === 'netease') return playNet(t, true);
        if (source === 'bilibili') return playBil(t, true);
        if (isPrivateTrack(t)) return playAt(plInsertAfterCurrent(t), { ignoreFallback:true });
      }
      window.PersonalMusic?.replaceQueue();
      S.settings.playlist = list.map(t => ({ ...plToItem(t), sourceLocked:true }));
      plSave();
      rebuildQueue('id');
      renderPl();
      void playAt(index, { ignoreFallback:true });
      closeDrawers();
    }
    const playableIndex = new Map(playable.map((t, i) => [t, i]));
    for (const track of tracks) {
      const row = make('div', '');
      row.className = 'multi-row';
      const index = playableIndex.get(track) ?? -1;
      const title = button([track.title || track.name, track.artist, track.album].filter(Boolean).join(' · '), async () => {
        if (source === 'bilibili' && track.bilBvid && !track.bilPage) {
          if (row.querySelector('.catalog-pages')) return row.querySelector('.catalog-pages').remove();
          const info = await window.api.bilView(track.bilBvid).catch(() => null);
          if (!row.isConnected) return;
          if (info?.pages?.length > 1) {
            const pages = make('div', '');
            pages.className = 'catalog-pages';
            const list = info.pages.map(p => ({ ...track, path:'bil:' + track.bilBvid + ':' + p.cid,
              bilCid:p.cid, bilPage:p.page, title:'P' + p.page + ' · ' + (p.part || track.title), duration:p.duration }));
            list.forEach((t, i) => pages.append(button(t.title, () => play(list, i))));
            row.append(pages);
            pages.firstChild.focus();
            return;
          }
        }
        play(playable, index);
      });
      title.disabled = index < 0;
      title.title = title.textContent;
      row.append(title);
      if (source !== 'bilibili' && track.album?.trim() && track.album.trim() !== '未知专辑') {
        const album = button('专辑', () => {
          const pool = source === 'local' ? S.tracks : tracks;
          const i = pool.indexOf(track);
          const entry = core.catalog(source, 'albums', pool, !direct(source)).find(e => e.indices.includes(i));
          if (entry) openEntry(source, 'albums', { ...entry, tracks:entry.indices.map(j => pool[j]) }, album);
        });
        album.setAttribute('aria-label', '查看专辑 · ' + track.album);
        row.append(album);
      }
      if (source === 'local') {
        const menu = button('•••', () => localMenu(track, menu));
        menu.setAttribute('aria-label', '曲目操作');
        row.append(menu);
      }
      if (index < 0) row.append(make('small', '不可播放'));
      else {
        const actions = make('div', '');
        actions.innerHTML = itemActions(track.path || track.id);
        actions.onclick = event => clickItemAction(event, { ...track, sourceLocked:true });
        row.append(actions);
      }
      section.append(row);
    }
  }
  window.aggregateSearch = { input, submit, reset, openAlbum, accountChanged, get active() { return !results.hidden; } };
})();
