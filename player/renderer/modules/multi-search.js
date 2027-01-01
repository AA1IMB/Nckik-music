// 只有用户显式提交后，才向勾选的来源发出请求。
(() => {
  const dialog = document.querySelector('#multiSearch');
  const form = dialog.querySelector('form');
  const query = form.querySelector('input');
  const results = dialog.querySelector('.source-results');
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
  function invalidate() {
    results.textContent = '选择至少两个音源，按回车或点击搜索后发送关键词。';
  }
  document.querySelector('#openMulti').onclick = () => {
    query.value = document.querySelector('#q').value;
    invalidate();
    dialog.showModal();
  };
  dialog.oninput = invalidate;
  dialog.onclose = invalidate;
  form.querySelector('[type=button]').onclick = () => dialog.close();
  form.onsubmit = event => {
    event.preventDefault();
    invalidate();
    const chosen = [...dialog.querySelectorAll(':checked')];
    const term = query.value.trim();
    if (!term || chosen.length < 2) return;
    results.replaceChildren();
    for (const input of chosen) {
      const group = make('section', '');
      results.append(group);
      void search(group, input.value, input.parentNode.textContent, term);
    }
  };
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
      if (!group.isConnected || !dialog.open) return;
      if (!result?.ok) throw Error(result?.error?.message || '搜索失败');
      const tracks = result.tracks || (result.items || []).map(t => normalizeUpTrack(source, t));
      const playable = tracks.filter(t => (t.path || t.id) && t.playable !== false && !t.unavailable);
      heading.textContent = name + ' · ' + tracks.length + ' 首';
      group.replaceChildren(heading);
      let count = 0;
      function more() {
        for (const track of tracks.slice(count, count + 6)) {
          const row = make('div', '');
          row.className = 'multi-row';
          const index = playable.indexOf(track);
          const play = button([track.title || track.name, track.artist, track.album].filter(Boolean).join(' · '), () => {
            window.PersonalMusic?.replaceQueue();
            S.settings.playlist = playable.map(t => ({ ...plToItem(t), sourceLocked:true }));
            plSave();
            rebuildQueue('id');
            renderPl();
            void playAt(index, { ignoreFallback: true });
            dialog.close();
          });
          play.title = play.textContent;
          play.disabled = index < 0;
          row.append(play, index < 0 ? make('small', '不可播放') : button('下一首播', () => plPlayNext(track, true)));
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
      group.replaceChildren(heading, make('p', error.message || '搜索失败'), button('重试 ' + name, () => search(group, source, name, term)));
    } finally {
      clearTimeout(timer);
    }
  }
})();
