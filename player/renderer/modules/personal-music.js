'use strict';

window.PersonalMusic = (() => {
  const sources = { local: 'local', net: 'netease', bil: 'bilibili', qqapp: 'qqapp', kugou: 'kugou' };
  const allowed = key => Object.hasOwn(sources, key);
  const lastSource = () => allowed(S.settings.lastMusicSource) ? S.settings.lastMusicSource : 'local';
  const source = () => allowed(S.settings.radioSource) ? S.settings.radioSource : lastSource();
  const reducedArtists = new Set();
  const skipped = [], recent = [];
  let saved = null, pending = false, revision = 0, loading = false, attempt = '', bootReady = false;
  let statsReady;
  const automatic = new Set();
  const historyKey = 'radio.played';
  const played = new Set();
  try {
    const ids = JSON.parse(window.localStorage?.getItem(historyKey) || '[]');
    if (Array.isArray(ids)) for (const id of ids) played.add(id);
  } catch { /* 存储不可用时仍在本次运行中去重。 */ }

  function savePlayed() {
    try { window.localStorage?.setItem(historyKey, JSON.stringify([...played])); }
    catch { toast('已播记录保存失败，重启后可能重复播放'); }
  }
  async function syncCollection(payload) {
    if (backupState.importing) throw Error('正在导入备份');
    const codec = NckikCore.playlistCodec;
    const incoming = codec.syncCollection(payload);
    const current = userListsSnapshot();
    const merged = codec.mergeUserLists(current, codec.normalizeUserLists(incoming));
    if (JSON.stringify([current.favorites, current.playlists]) !== JSON.stringify([merged.favorites, merged.playlists])) {
      installUserLists(merged);
      saveUserLists();
      refreshUserLists();
      await persistUserLists();
    }
    const offsets = S.settings.lyricOffsets ||= {};
    let changed = false;
    for (const [id, value] of Object.entries(incoming.offsets)) {
      if (!(id in offsets) && Object.keys(offsets).length < 200) {
        offsets[id] = value;
        changed = true;
      }
    }
    if (changed) saveSettings();
    const size = played.size;
    for (const id of incoming.played) played.add(id);
    if (played.size !== size) savePlayed();
    return codec.syncCollection({ ...userListsSnapshot(), played: [...played], offsets });
  }

  function manualItem(id) { automatic.delete(id); }
  const idOf = t => String(t.path || t.id || '');
  const artistKey = t => (t.artist || '').trim().toLowerCase();
  const titleKey = t => JSON.stringify([t.title, t.artist || '', t.album || '', Math.round(t.durationSec || t.duration || 0)]);
  const statKey = t => sourceOf(idOf(t)) === 'local' ? titleKey(t) : idOf(t);
  const usable = t => t && idOf(t) && !t.isTrial && !t.trial && t.playable !== false && !t.disabled;
  const enabled = () => S.settings.radioEnabled === true;

  function history() {
    const plays = new Map(), artists = new Map(), last = [];
    for (const e of currentStatsStore().events) {
      if (statsUi.hiddenTracks.has(e.trackKey) || statsUi.hiddenSources.has(e.source)) continue;
      const key = e.source === 'local' ? titleKey(e) : e.trackKey;
      const item = plays.get(key) || { plays: 0, seconds: 0 };
      item.plays++;
      item.seconds += e.listenedSec || 0;
      plays.set(key, item);
      const artist = artistKey(e);
      if (artist) artists.set(artist, (artists.get(artist) || 0) + 1);
      last.push([e.playedAt, key]);
    }
    return { plays, artists, last: last.sort((a,b) => a[0] - b[0]).slice(-20).map(pair => pair[1]) };
  }

  function select(tracks, tail, previous) {
    const { plays, artists, last } = history();
    const byId = new Map(), keys = new Map(), songs = [];
    for (const t of tracks) {
      const id = idOf(t);
      if (!usable(t) || byId.has(id) || played.has(id) || tail.has(id)) continue;
      const key = statKey(t), artist = artistKey(t);
      keys.set(key, id);
      byId.set(id, t);
      songs.push({ id, artist, album: (t.album || '').trim().toLowerCase(), favorite: S.favSet.has(favoriteId(id)), ...plays.get(key),
        artistPlays: artists.get(artist), skipped: skipped.includes(id) || reducedArtists.has(artist) });
    }
    return window.NckikCore.radio.pickRadio(songs, [...last.map(k => keys.get(k)), ...recent, ...tail],
      previous, 12, Math.random, {
        mode: S.settings.radioMode, discovery: S.settings.radioDiscovery,
        artist: artistKey(curTrack() || {}), album: (curTrack()?.album || '').trim().toLowerCase()
      }).map(id => plToItem(byId.get(id)));
  }

  async function candidates(mode) {
    if (mode === 'local') return S.tracks.filter(t => isLocalFile(t) && !t.path.startsWith('lan:'));
    const api = window.api;
    if (mode === 'net') {
      const daily = await api.neDaily();
      if (daily?.tracks?.some(usable)) return daily.tracks;
      return (await api.neFm(8))?.tracks || [];
    }
    if (mode === 'bil') {
      const lists = (await api.bilFavs())?.items || [];
      const folder = lists[Math.floor(Math.random() * lists.length)];
      return folder ? (await api.bilFavList(folder.id, 1))?.items || [] : [];
    }
    const daily = mode === 'qqapp' ? (await api.accRecommend(mode))?.daily : null;
    if (daily?.length) return daily.map(t => normalizeUpTrack(mode, t));
    const lists = (await api.accPlaylists(mode))?.items || [];
    const list = lists[Math.floor(Math.random() * lists.length)];
    if (!list) return [];
    return ((await api.accTracks(mode, list.id, list.dirId))?.items || []).map(t => normalizeUpTrack(mode, t));
  }

  function paintFeedback() {
    const artist = saved && artistKey(curTrack() || {});
    const button = $('#radioReduce');
    button.hidden = !artist;
    button.textContent = reducedArtists.has(artist) ? '恢复推荐' : '少听这位歌手';
  }

  function paint() {
    paintFeedback();
    $('#radioEnabled').checked = enabled();
    $('#radioSourceRow').hidden = !enabled();
    $('#radioModeRow').hidden = !enabled();
    $('#radioMode').value = S.settings.radioMode || 'recommend';
    $('#radioDiscoveryRow').hidden = !enabled() || $('#radioMode').value !== 'recommend';
    $('#radioDiscovery').value = String(S.settings.radioDiscovery ?? 30);
    $('#radioHistoryRow').hidden = !enabled();
    $('#radioSource').value = allowed(S.settings.radioSource) ? S.settings.radioSource : 'follow';
    $('#radioQueue').hidden = !enabled();
    $('#radioQueue').textContent = pending ? '取消选曲' : saved ? '返回原队列' : '进入个性电台';
  }

  function cancelStart() {
    bootReady = false;
    if (!pending) return;
    revision++;
    pending = loading = false;
    paint();
  }

  function restore(resume = true) {
    cancelStart();
    revision++;
    loading = false;
    attempt = '';
    if (!saved) return;
    automatic.clear();
    const original = saved;
    const allowResume = S.playing;
    saved = null;
    reducedArtists.clear();
    S.settings.playlist = original.playlist;
    S.settings.playMode = original.playMode;
    S.settings.playPos = original.playPos;
    clearGaplessQueue();
    rebuildQueue();
    S.i = -1;
    syncModeBtn();
    plSave();
    renderPl();
    paint();
    if (!resume) return;
    if (!S.q.length) { stopPlayback(); return; }
    const index = Math.max(0, queueIndexOf(original.playPos?.id));
    void playAt(index, { seekTo: original.playPos?.t || 0, autoplay: original.playing && allowResume });
  }

  async function fill(first) {
    if (loading || !enabled() || first === !!saved) return;
    const token = ++revision, mode = source();
    pending = first;
    loading = true;
    paint();
    let timer;
    try {
      const tracks = await Promise.race([
        candidates(mode),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error('选曲超时')), 18000); })
      ]);
      if (token !== revision || !enabled() || source() !== mode) return;
      const tail = first ? [] : plItems().slice(Math.max(0, S.i));
      const valid = tracks.filter(t => usable(t) && sourceOf(idOf(t)) === sources[mode]);
      const picks = select(valid,
        new Set(first ? [] : plItems().map(t => t.id)), tail.length ? artistKey(tail.at(-1)) : '');
      if (!picks.length) {
        if (valid.length) {
          if (first || tail.length <= 1) toast('电台歌曲已听完。可切换音源，或在播放设置中重置已播记录。');
          return;
        }
        if (!first) toast('没有可播放的歌曲，请检查音源设置');
        if (first) throw Error('没有可播放的歌曲，请检查曲库或音源登录状态');
        return;
      }
      for (const item of picks) automatic.add(item.id);
      if (first) {
        saved = { playlist: plItems().slice(), playMode: S.settings.playMode, playing: S.playing,
          playPos: curTrack() ? { id: curTrack().path, t: pbTime() } : S.settings.playPos };
        S.settings.playMode = 'seq';
        S.settings.playlist = picks;
        pending = false;
        syncModeBtn();
        rebuildQueue();
        plSave();
        renderPl();
        paint();
        await playAt(0);
      } else {
        const prefix = plItems().slice(0, S.i).slice(-20);
        const nextQueue = [...prefix, ...tail, ...picks];
        const live = new Set(nextQueue.map(t => t.id));
        for (const id of automatic) if (!live.has(id)) automatic.delete(id);
        plCommitOrder(nextQueue);
      }
    } catch (error) {
      if (token !== revision) return;
      toast('个性电台 · ' + (error.message || '音源暂不可用'));
      if (first && !saved && S.i < 0) void restorePos();
    } finally {
      clearTimeout(timer);
      if (token === revision) {
        loading = pending = false;
        paint();
        if (first && saved) sync();
      }
    }
  }

  function sync() {
    if (saved) paintFeedback();
    const track = curTrack();
    document.body.classList.toggle('flow-playing', !!track && !!S.playing);
    if (!switchingStream || S.playing) document.body.classList.toggle('cover-paused', !!track && !S.playing);
    if (!saved || !S.playing || !track) return;
    if (!played.has(idOf(track))) {
      played.add(idOf(track));
      savePlayed();
    }
    if (recent.at(-1) !== track.path) {
      recent.push(track.path);
      if (recent.length > 20) recent.shift();
    }
    if (loading || S.q.length - S.i > 3 || S.settings.playMode !== 'seq') return;
    const key = JSON.stringify([source(), S.i, track.path, S.q.length]);
    if (attempt === key) return;
    attempt = key;
    void fill(false);
  }

  function changed() {
    const retry = pending;
    revision++;
    pending = loading = false;
    attempt = '';
    paint();
    if (retry) void fill(true);
    else if (saved) {
      const keep = plItems().filter((item, i) => i <= S.i || !automatic.has(item.id));
      automatic.clear();
      plCommitOrder(keep);
      sync();
    }
  }

  function sourceChanged(mode) {
    if (!allowed(mode) || mode === lastSource()) return;
    S.settings.lastMusicSource = mode;
    saveSettings();
    if (!allowed(S.settings.radioSource)) changed();
  }

  function manual(dir) {
    cancelStart();
    if (saved && dir > 0 && S.playing && curTrack() && pbTime() < 30) {
      skipped.push(curTrack().path);
      if (skipped.length > 20) skipped.shift();
    }
  }

  async function coldStart() {
    if (!bootReady) return;
    if (!enabled()) { bootReady = false; return restorePos(); }
    await statsReady;
    if (!bootReady || S.playing || switchingStream) return;
    bootReady = false;
    return fill(true);
  }

  let artistRevision = 0;
  function names(t) {
    const raw = String(t.artist || '');
    if (sourceOf(idOf(t)) === 'qqapp' && raw.includes('/')) return raw.split('/').map(n => n.trim()).filter(Boolean);
    return [...new Set((sourceOf(idOf(t)) === 'bilibili' ? [raw] : raw.split(/ \/ |、|;|；| feat\. /i))
      .map(s => s.trim()).filter(Boolean))];
  }

  async function searchArtist(provider, name) {
    if (provider === 'netease') return (await window.api.neSearch(name, 60))?.tracks || [];
    if (provider === 'bilibili') return (await window.api.bilSearch(name, 40))?.tracks || [];
    if (provider === 'qqapp' || provider === 'kugou') {
      return ((await window.api.accSearch(provider, name))?.items || []).map(t => normalizeUpTrack(provider, t));
    }
    return [];
  }

  async function showArtist(track, selected) {
    if (!track?.artist) return;
    const provider = sourceOf(idOf(track));
    let people = track.performers;
    const panel = $('#artistPanel'), songs = $('#artistSongs'), play = $('#artistPlay');
    const token = ++artistRevision;
    panel.classList?.remove('album-detail');
    $('#albumActions').hidden = true;
    $('#artistAvatar').style.backgroundImage = '';
    $('#artistName').textContent = track.artist;
    $('#artistAvatar').textContent = '♪';
    $('#artistBack').onclick = () => panel.close();
    play.hidden = true;
    songs.onclick = null;
    songs.textContent = '正在加载…';
    $('#artistCategory').textContent = '';
    if (!panel.open) panel.showModal();
    if (provider === 'netease' && !people?.length && !selected) {
      const info = await window.api.neSongs([Number(idOf(track).slice(3))]).catch(() => null);
      if (!panel.open || token !== artistRevision) return;
      people = info?.tracks?.[0]?.performers;
    }
    if (!people?.length) people = names(track).map(name => ({ name }));
    const person = selected || (people.length === 1 ? people[0] : null);
    const name = person?.name;
    $('#artistName').textContent = name || '选择歌手';
    $('#artistAvatar').textContent = [...(name || '')][0] || '♪';
    $('#artistCategory').textContent = '';
    play.hidden = true;
    songs.scrollTop = 0;
    songs.onclick = null;
    $('#artistBack').onclick = () => selected ? showArtist(track) : panel.close();
    if (!name) {
      songs.innerHTML = people.map((n,i) => '<div class="artist-row"><button class="artist-song" data-person="' +
        i + '">' + esc(n.name) + '</button></div>').join('');
      songs.onclick = e => {
        const btn = e.target.closest('[data-person]');
        if (btn) void showArtist(track, people[Number(btn.dataset.person)]);
      };
      return;
    }
    songs.textContent = '正在加载…';
    const detail = provider === 'netease' && person.id ? await window.api.neArtist(person.id).catch(() => null) : null;
    if (!panel.open || token !== artistRevision) return;
    if (detail?.avatar) window.api.neCover(detail.avatar).then(r => {
      if (r.ok && token === artistRevision && r.dataUrl) {
        $('#artistAvatar').textContent = '';
        $('#artistAvatar').style.backgroundImage = 'url("' + r.dataUrl + '")';
      }
    }).catch(() => {});
    const hot = detail?.tracks?.some(usable);
    const remote = hot ? detail.tracks : await searchArtist(provider, name).catch(() => []);
    if (!panel.open || token !== artistRevision) return;
    const found = new Map();
    for (const t of hot ? remote : [track, ...remote, ...S.tracks, ...plItems()]) {
      if (!usable(t) || provider !== sourceOf(idOf(t)) || found.has(idOf(t))) continue;
      const matches = person.id ? t === track || t.performers?.some(a => a.id === person.id)
        : names(t).some(n => n.toLowerCase() === name.toLowerCase());
      if (hot || matches) found.set(idOf(t), t);
    }
    const rows = [...found.values()];
    const { plays } = history();
    const count = t => plays.get(statKey(t))?.plays || 0;
    if (provider === 'local') rows.sort((a,b) => count(b) - count(a));
    $('#artistCategory').textContent = hot ? '热门歌曲' : provider === 'local' ? (rows.some(count) ? '我常听的' : '本地歌曲')
      : provider === 'bilibili' ? '相关投稿' : '相关歌曲';
    renderSongs(panel, songs, play, rows);
  }

  async function showAlbum(track) {
    if (!track?.album?.trim()) return;
    const panel = $('#artistPanel'), songs = $('#artistSongs'), play = $('#artistPlay');
    const provider = sourceOf(idOf(track)), token = ++artistRevision;
    panel.classList?.add('album-detail');
    $('#artistName').textContent = track.album;
    const avatar = $('#artistAvatar');
    avatar.textContent = '♪';
    avatar.style.backgroundImage = '';
    const cover = $('#coverImg').src;
    if (cover && track === curTrack()) {
      avatar.style.backgroundImage = 'url(' + JSON.stringify(cover) + ')';
      avatar.textContent = '';
    }
    $('#artistCategory').textContent = track.artist || '';
    $('#artistBack').onclick = () => panel.close();
    play.hidden = $('#albumActions').hidden = true;
    songs.textContent = '正在加载…';
    songs.scrollTop = 0;
    songs.onclick = null;
    if (!panel.open) panel.showModal();
    const remote = await searchArtist(provider, track.album).catch(() => []);
    if (!panel.open || token !== artistRevision) return;
    const found = new Map();
    for (const item of [track, ...remote, ...S.tracks, ...plItems()]) {
      const id = idOf(item);
      if (!usable(item) || sourceOf(id) !== provider || found.has(id)) continue;
      const match = track.albumId && item.albumId ? String(track.albumId) === String(item.albumId)
        : item.album?.trim().toLowerCase() === track.album.trim().toLowerCase() &&
          artistKey(track) === artistKey(item) && (!item.year || !track.year || String(item.year) === String(track.year));
      if (match) found.set(id, item);
    }
    const number = t => {
      const n = Number(String(t.trackNumber || t.trackNo || '').split('/')[0]);
      return Number.isInteger(n) && n > 0 ? n : Infinity;
    };
    const rows = [...found.values()].sort((a,b) => number(a) - number(b));
    const seconds = Math.floor(rows.reduce((sum, t) => sum + Number(t.durationSec || t.duration || 0), 0));
    $('#artistCategory').textContent = [track.artist, track.year, rows.length + ' 首',
      seconds > 0 && Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒'].filter(Boolean).join(' · ');
    renderSongs(panel, songs, play, rows, true);
  }

  function renderSongs(panel, songs, play, rows, album = false) {
    if (!rows.length) { songs.textContent = '暂无可播放的歌曲'; return; }
    const start = (index, list = rows) => {
      panel.close();
      closePops();
      restore(false);
      S.settings.playlist = list.map(plToItem);
      plSave();
      rebuildQueue();
      renderPl();
      void playAt(index);
    };
    play.hidden = false;
    play.onclick = () => start(0);
    if (album) {
      $('#albumActions').hidden = false;
      $('#albumShuffle').onclick = () => {
        const list = rows.slice();
        for (let i = list.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [list[i], list[j]] = [list[j], list[i]];
        }
        start(0, list);
      };
      $('#albumEnqueue').onclick = () => {
        const current = plItems(), queued = new Set(current.map(t => t.id));
        const added = rows.map(plToItem).filter(t => t.id && !queued.has(t.id));
        if (!added.length) return toast('歌曲已在播放队列中');
        cancelStart();
        plCommitOrder([...current, ...added]);
        toast('已加入队列，共 ' + added.length + ' 首');
      };
    }
    function draw() {
      songs.innerHTML = rows.map((t,i) => {
        const liked = S.favSet.has(favoriteId(idOf(t)));
        return '<div class="artist-row' + (curTrack()?.path === idOf(t) ? ' current' : '') + '" data-track="' + i + '">' +
          '<button class="artist-song" data-operation="play"><span>' + esc(t.title) + '</span><small>' +
          esc(album ? t.artist || '' : t.album || t.artist) + '</small></button><button class="ghost mini' + (liked ? ' liked' : '') +
          '" aria-label="' + (liked ? '取消红心' : '添加红心') + '" data-operation="like">' + (liked ? '♥' : '♡') + '</button>' +
          '<button class="ghost mini" data-operation="next" title="下一首播放">下一首</button>' +
          '<button class="ghost mini" data-operation="add" title="加入队列" aria-label="加入队列">＋</button></div>';
      }).join('');
    }
    draw();
    songs.onclick = e => {
      const button = e.target.closest('[data-operation]');
      if (!button) return;
      const index = Number(button.closest('[data-track]').dataset.track);
      const t = rows[index];
      switch (button.dataset.operation) {
        case 'play': start(index); break;
        case 'like': toggleFavorite(t); draw(); break;
        case 'next': cancelStart(); plPlayNext(t); break;
        case 'add': cancelStart(); plAppend(t); break;
      }
    };
  }

  function bind() {
    statsReady = loadListeningStats();
    bootReady = S.i < 0 && !switchingStream;
    paint();
    $('#radioEnabled').onchange = e => {
      S.settings.radioEnabled = e.target.checked;
      if (!enabled()) restore();
      paint();
      saveSettings();
    };
    $('#radioSource').onchange = e => {
      S.settings.radioSource = e.target.value;
      changed();
      saveSettings();
    };
    $('#radioMode').onchange = e => {
      S.settings.radioMode = e.target.value;
      paint();
      saveSettings();
    };
    $('#radioDiscovery').onchange = e => {
      S.settings.radioDiscovery = Number(e.target.value);
      saveSettings();
    };
    $('#radioReset').onclick = () => {
      played.clear();
      savePlayed();
      attempt = '';
      sync();
      toast('已重置电台已播记录');
    };
    $('#radioReduce').onclick = e => {
      e.stopPropagation();
      const artist = saved && artistKey(curTrack() || {});
      if (!artist) return;
      if (reducedArtists.delete(artist)) toast('已恢复推荐');
      else {
        reducedArtists.add(artist);
        toast('本次电台将少推荐这位歌手');
      }
      paintFeedback();
    };
    $('#radioQueue').onclick = e => {
      e.stopPropagation();
      if (saved) restore();
      else if (pending) cancelStart();
      else void fill(true);
    };
    $('#artistClose').onclick = () => $('#artistPanel').close();
    $('#artistPanel').onclose = () => { if (!$('#artistPanel').open) artistRevision++; };
    $('#npA').onclick = e => {
      const target = e.target.closest('[data-detail]');
      if (target?.dataset.detail === 'album') void showAlbum(curTrack());
      else if (target) void showArtist(curTrack());
    };
  }

  function accountChanged(provider) {
    artistRevision++;
    if ($('#artistPanel').open) $('#artistPanel').close();
    if (!S.settings || source() === 'local' || (provider && provider !== source())) return;
    skipped.length = recent.length = 0;
    if (saved) restore();
    else cancelStart();
  }

  return { bind, syncCollection, lastSource, sourceChanged, cancelStart, manual, coldStart, sync, showArtist, showAlbum, accountChanged,
    manualItem, replaceQueue: () => restore(false),
    get active() { return !!saved; },
    settings: () => saved ? { ...S.settings, playlist: saved.playlist, playPos: saved.playPos, playMode: saved.playMode } : S.settings };
})();
