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
        clearTimeout(timer);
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
    const mode = ({ne:'net', netease:'net', bilibili:'bil'})[provider] || provider;
    if (mode === 'net' || mode === 'bil') {
      const state = mode === 'net' ? S.ne : S.bil;
      state.seq++;
      state.items = [];
      state.busy = false;
      state.err = '';
      if (state.view === 'search') state.view = mode === 'net' ? 'home' : 'idle';
    } else if (S.up[mode]) S.up[mode].search = null;
    if (enabled || (mode === S.srcMode && query.value.trim())) {
      clearSelection();
      query.value = '';
      query.oninput();
      clearTimeout(timer);
      if (enabled) results.textContent = '账号已变更，请重新搜索';
    }
  }
  function reset() {
    clearSelection();
    clearTimeout(timer);
    results.replaceChildren();
    results.hidden = true;
    if (enabled) query.placeholder = placeholder;
    enabled = false;
    drawer.classList.remove('aggregating');
    toggle.classList.remove('on');
    toggle.setAttribute('aria-checked', 'false');
  }
  function submit() {
    clearTimeout(timer);
    if (!enabled) return false;
    results.replaceChildren();
    const term = query.value.trim();
    const chosen = choices.filter(el => el.checked);
    if (!chosen.length) results.textContent = '请在设置 → 曲库中选择搜索音源';
    else if (!term) results.textContent = '输入关键词搜索歌曲';
    else for (const input of chosen) {
      const group = make('section', '');
      results.append(group);
      void search(group, input.value, input.parentNode.textContent.trim(), term);
    }
    return true;
  }
  function input(composing) {
    clearSelection();
    if (!enabled) return false;
    clearTimeout(timer);
    results.replaceChildren();
    if (!composing) timer = setTimeout(submit, 400);
    return true;
  }
  toggle.onclick = () => {
    if (enabled) {
      reset();
      query.oninput();
    } else {
      enabled = true;
      placeholder = query.placeholder;
      query.placeholder = '搜索歌曲';
      drawer.classList.add('aggregating');
      toggle.classList.add('on');
      toggle.setAttribute('aria-checked', 'true');
      results.hidden = false;
      query.oninput();
      submit();
    }
    query.focus();
  };
  window.aggregateSearch = { input, submit, reset, openAlbum, accountChanged };
  async function search(group, source, name, term) {
    const heading = make('strong', name);
    group.replaceChildren(heading, make('p', '正在搜索…'));
    let timer;
    try {
      const api = window.api;
      const request = source === 'netease' ? api.neSearch(term, 40)
        : source === 'bilibili' ? api.bilSearch(term, 40) : api.accSearch(source, term);
      const result = await Promise.race([request, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('请求超时')), 18000);
      })]);
      if (!group.isConnected || !enabled) return;
      if (!result?.ok) throw Error(result?.error?.message || '搜索失败');
      const rows = result.tracks || result.items || [];
      const tracks = source === 'qqapp' || source === 'kugou' ? rows.map(t => normalizeUpTrack(source, t)) : rows;
      const canPlay = t => (t.path || t.id) && t.playable !== false && !t.unavailable;
      const playable = tracks.filter(canPlay);
      heading.textContent = name + ' · ' + tracks.length + ' 首';
      group.replaceChildren(heading);
      let count = 0, playableIndex = 0;
      function more() {
        for (const track of tracks.slice(count, count + 6)) {
          const row = make('div', '');
          row.className = 'multi-row';
          const index = canPlay(track) ? playableIndex++ : -1;
          const play = button([track.title || track.name, track.artist, track.album].filter(Boolean).join(' · '), () => {
            window.PersonalMusic?.replaceQueue();
            S.settings.playlist = playable.map(t => ({ ...plToItem(t), sourceLocked:true }));
            plSave();
            rebuildQueue('id');
            renderPl();
            void playAt(index, { ignoreFallback: true });
            closeDrawers();
          });
          play.title = play.textContent;
          play.disabled = index < 0;
          row.append(play);
          if (track.album?.trim()) {
            const album = button('专辑', () => openAlbum({ ...track, sourceLocked:true }, album, tracks));
            album.title = '查看专辑 · ' + track.album;
            album.setAttribute('aria-label', album.title);
            row.append(album);
          }
          row.append(index < 0 ? make('small', '不可播放') : button('下一首播', () => plPlayNext(track, true)));
          group.append(row);
          count++;
        }
        if (count < tracks.length) group.append(button('展开更多 · ' + name, e => {
          e.currentTarget.remove();
          more();
        }));
      }
      more();
    } catch (error) {
      if (!enabled || !group.isConnected) return;
      const message = error.message || '搜索失败';
      group.replaceChildren(heading, make('p', message));
      if (/登录|授权|过期/.test(message)) group.append(button('去登录', () => openDrawer($('#dSet'), 'secAcc')));
      group.append(button('重试 ' + name, () => search(group, source, name, term)));
    } finally {
      clearTimeout(timer);
    }
  }
})();
