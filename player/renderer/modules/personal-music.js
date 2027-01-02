'use strict';

window.PersonalMusic = (() => {
  const sources = { local: 'local', net: 'netease', bil: 'bilibili', qqapp: 'qqapp', kugou: 'kugou' };
  const allowed = key => Object.hasOwn(sources, key);
  const lastSource = () => allowed(S.settings.lastMusicSource) ? S.settings.lastMusicSource : 'local';
  const source = () => allowed(S.settings.radioSource) ? S.settings.radioSource : lastSource();
  const reducedArtists = new Set();
  const boosted = new Set(), skippedArtists = [], dislikes = new Set();
  let undo;
  try {
    const data = JSON.parse(window.localStorage?.getItem('radio.disliked') || '[]');
    if (Array.isArray(data)) data.forEach(id => dislikes.add(id));
  } catch {}
  const songKey = t => t.title?.trim() && t.artist?.trim() && t.artist.trim() !== '未知艺人'
    ? 'song|' + [t.title,t.artist].map(s => s.trim().toLowerCase().replace(/\s+/g,' ')).join('|') : idOf(t);
  const radioNames = { net: '网易云音乐', local: '本地曲库', bil: '哔哩哔哩', qqapp: 'QQ 音乐', kugou: '酷狗音乐' };
  // 歌名别名只在本机保存。重置时保留其他音源仍在使用的同曲关联。
  function recordKeys(t) {
    const id = idOf(t), alias = songKey(t);
    return alias === id ? [id] : [id, alias, 'alias|' + id + '|' + alias];
  }
  function cleanRecords(values) {
    const records = new Set(values), remaining = new Set(), stale = new Set();
    let any = false;
    for (const key of records) {
      if (!key.startsWith('alias|')) {
        if (!key.startsWith('song|')) any = true;
        continue;
      }
      const cut = key.indexOf('|song|', 6);
      if (cut < 0) continue;
      const alias = key.slice(cut + 1);
      if (records.has(key.slice(6, cut))) remaining.add(alias);
      else { records.delete(key); stale.add(alias); }
    }
    for (const key of stale) if (!remaining.has(key)) records.delete(key);
    if (!any) for (const key of records) if (key.startsWith('song|')) records.delete(key);
    return [...records];
  }
  function feedback(set, key, message) {
    const had = set.has(key);
    undo = () => { if (had) set.add(key); else set.delete(key); undo = null; };
    set.add(key);
    paintFeedback();
    toast(message);
  }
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
  function collectionRead() {
    if (backupState.importing) throw Error('正在导入备份');
    return { favorites: S.favorites, playlists: S.playlists, offsets: S.settings.lyricOffsets || {},
      bindings: { ...S.settings.bilLyricBindings, ...S.settings.lyricBindings },
      played: [...played], disliked: [...dislikes] };
  }

  function collectionWrite({ expected, next, requestId }) {
    if (JSON.stringify(collectionRead()) !== JSON.stringify(expected)) return 'stale';
    const lists = { ...userListsSnapshot(), updatedAt: Date.now(), favorites: next.favorites, playlists: next.playlists };
    const changes = { lyricOffsets: next.offsets, lyricBindings: next.bindings,
      bilLyricBindings: NckikCore.playlistCodec.normalizeBilLyricBindings(next.bindings) };
    next = { ...next, played: cleanRecords(next.played), disliked: cleanRecords(next.disliked) };
    const radioChanged = JSON.stringify([expected.played, expected.disliked]) !== JSON.stringify([next.played, next.disliked]);
    function storeRadio(data) {
      window.localStorage.setItem(historyKey, JSON.stringify(data.played));
      window.localStorage.setItem('radio.disliked', JSON.stringify(data.disliked));
    }
    try {
      if (radioChanged) storeRadio(next);
      const ok = window.api.commitCollection({ requestId, lists, settings: { ...window.PersonalMusic.settings(), ...changes } });
      if (ok !== true) throw Error(ok === 'denied' ? 'denied' : 'storage');
    } catch (error) {
      if (radioChanged) try { storeRadio(expected); } catch {}
      return error.message === 'denied' ? 'denied' : 'storage';
    }
    installUserLists(lists);
    Object.assign(S.settings, changes);
    if (radioChanged) {
      played.clear();
      dislikes.clear();
      for (const key of next.played) played.add(key);
      for (const key of next.disliked) dislikes.add(key);
      undo = null;
    }
    refreshUserLists();
    syncFavoriteButtons();
    if (radioChanged) pruneSyncedRadio();
    return 'ok';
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
    if (played.size !== size) { savePlayed(); pruneSyncedRadio(); }
    return codec.syncCollection({ ...userListsSnapshot(), played: [...played], offsets });
  }

  function manualItem(id) { automatic.delete(id); }

  function blockedByRadio(t) {
    const id = idOf(t), alias = songKey(t);
    return played.has(id) || played.has(alias) || dislikes.has(id) || dislikes.has(alias);
  }

  // 另一端可能刚刚播完或屏蔽了已排队的推荐。保留当前歌曲、已播部分和手动插歌。
  function pruneSyncedRadio() {
    if (!saved) return;
    const list = plItems();
    const keep = list.filter((item, i) => {
      if (i <= S.i || !automatic.has(item.id) || !blockedByRadio(item)) return true;
      automatic.delete(item.id);
      return false;
    });
    if (keep.length === list.length) return;
    attempt = '';
    plCommitOrder(keep);
    sync();
  }
  const idOf = t => String(t.path || t.id || '');
  const artistKey = t => (t.artist || '').trim().toLowerCase();
  const titleKey = t => JSON.stringify([t.title, t.artist || '', t.album || '', Math.round(t.durationSec || t.duration || 0)]);
  const statKey = t => sourceOf(idOf(t)) === 'local' ? titleKey(t) : idOf(t);
  const usable = t => t && idOf(t) && !t.isTrial && !t.trial && t.playable !== false && !t.disabled && !t.missing && t.available !== false;
  // 旧版只有电台自启开关。新总开关未写入时沿用原选择。
  const autoplay = () => (S.settings.startupAutoplay ?? S.settings.radioEnabled) === true;

  function history() {
    const plays = new Map(), artists = new Map(), last = [];
    for (const e of currentStatsStore().events) {
      if (statsUi.hiddenTracks.has(e.trackKey) || statsUi.hiddenSources.has(e.source)) continue;
      const key = e.source === 'local' ? titleKey(e) : e.trackKey;
      const item = plays.get(key) || { plays: 0, seconds: 0 };
      item.plays += e.durationSec > 0 && e.listenedSec >= .9 * e.durationSec ? 2 : 1;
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
    const seen = new Set(saved ? plItems().map(songKey) : []);
    const byId = new Map(), keys = new Map(), songs = [];
    for (const t of tracks) {
      const id = idOf(t);
      if (!usable(t) || byId.has(id) || played.has(id) || tail.has(id)) continue;
      const identity = songKey(t);
      if (seen.has(identity) || played.has(identity) || dislikes.has(identity) || dislikes.has(id)) continue;
      seen.add(identity);
      const key = statKey(t), artist = artistKey(t);
      keys.set(key, id);
      byId.set(id, t);
      songs.push({ id, artist, album: (t.album || '').trim().toLowerCase(), favorite: boosted.has(artist) || S.favSet.has(favoriteId(id)), ...plays.get(key),
        artistPlays: artists.get(artist), skipped: skipped.includes(id) || reducedArtists.has(artist) || (!!artist && skippedArtists.filter(a => a === artist).length >= 2) });
    }
    return window.NckikCore.radio.pickRadio(songs, [...last.map(k => keys.get(k)), ...recent, ...tail],
      previous, batchSize, Math.random, {
        mode: S.settings.radioMode, discovery: S.settings.radioDiscovery,
        artist: artistKey(curTrack() || {}), album: (curTrack()?.album || '').trim().toLowerCase()
      }).map(id => plToItem(byId.get(id)));
  }

  // 仅本次会话避开已确认不可播的曲目，不写入永久已播记录。
  const unavailable = new Set();
  const batchSize = 20;
  let startupRefill = false;

  const retryable = info => ['PLAY_TIMEOUT','NE_TIMEOUT','BIL_TIMEOUT','NETWORK','E_NETWORK','NE_NETWORK','ETIMEDOUT'].includes(info?.error?.code);
  async function preflight(track, current = () => true) {
    const result = await resolvePlaybackInfo(track);
    if (!retryable(result) || !current()) return result;
    await new Promise(resolve => setTimeout(resolve,350));
    return current() ? resolvePlaybackInfo(track) : result;
  }
  function skipRestricted(index, track, info) {
    if (!saved || !automatic.has(track.path) || index <= S.i) return false;
    if (!track.trial && !isTrialPlayback(track, info) &&
        !['NE_UNAVAILABLE','BIL_NO_AUDIO','BIL_403','UNPLAYABLE','NOT_FOUND'].includes(info?.error?.code)) return false;
    if (/登录/.test(info?.error?.message || '')) return false;
    unavailable.add(track.path);
    const list = plItems();
    if (index + 1 >= list.length || list[index]?.id !== track.path) return false;
    automatic.delete(track.path);
    plCommitOrder(list.filter((_, i) => i !== index));
    return true;
  }

  async function netBatch(first, current) {
    const api = window.api;
    const pool = new Map();
    let lastError = '', checks = 0;
    async function request(fetch, limit) {
      let timeout;
      try {
        const result = await Promise.race([
          fetch(),
          new Promise(resolve => { timeout = setTimeout(() => resolve(null), limit); })
        ]);
        if (result?.error?.code === 'NE_LOGIN_REQUIRED') {
          lastError = result.error.message || '请重新登录网易云音乐';
          return result;
        }
        if (!result || result.ok === false) {
          lastError = result?.error?.message || '网易云音乐请求超时';
          return null;
        }
        return result;
      } catch {
        lastError = '暂时无法连接网易云音乐';
        return null;
      } finally { clearTimeout(timeout); }
    }
    function add(result) {
      const queued = new Set(first ? [] : plItems().map(item => item.id));
      for (const t of result?.tracks || []) {
        if (!usable(t) || played.has(songKey(t)) || dislikes.has(songKey(t)) || dislikes.has(idOf(t))) continue;
        const id = idOf(t);
        if (sourceOf(id) === 'netease' && !queued.has(id) && !played.has(id) && !unavailable.has(id)) pool.set(id, t);
      }
    }
    // 只预检启动首曲，实际播放复用音源层的地址缓存。失败时不替换原队列。
    async function ready(limit = batchSize) {
      if (!current() || !pool.size) return null;
      const items = select([...pool.values()], new Set(), '');
      while (current() && items.length && checks < limit) {
        const track = pool.get(items[0].id);
        checks++;
        const info = await preflight(track, current);
        if (!current()) return null;
        if (info?.ok && !isTrialPlayback(track, info)) return items;
        if (!info?.ok && info?.error?.code !== 'NE_UNAVAILABLE') {
          throw Error(info?.error?.message || '暂时无法获取播放地址');
        }
        lastError = info?.error?.message || '当前歌曲仅提供试听';
        if (/登录/.test(lastError)) throw Error(lastError);
        unavailable.add(items.shift().id);
        pool.delete(idOf(track));
      }
      return null;
    }
    const daily = await request(() => api.neDaily(), 6000);
    if (!current()) return [];
    if (daily?.error?.code === 'NE_LOGIN_REQUIRED') throw Error(daily.error.message || '请重新登录网易云音乐');
    add(daily);
    // 给不同来源的候选各留出预检机会，避免整批受限的日推耗尽预算。
    const reserve = [];
    async function tryGroup(limit) {
      const items = await ready(limit);
      if (!items) {
        reserve.push(...pool.values());
        pool.clear();
      }
      return items;
    }
    if (first && pool.size) {
      const items = await tryGroup(4);
      if (items) return items;
    }
    if (current() && pool.size < batchSize && api.neFm) {
      add(await request(() => api.neFm(Math.min(8, batchSize - pool.size)), 4500));
    }
    if (first && current() && pool.size) {
      const items = await tryGroup(8);
      if (items) return items;
    }
    if (current() && pool.size < batchSize) add({tracks: favoritesFor('net')});
    if (current() && pool.size < batchSize && api.neHome && api.nePlaylist) {
      const home = await request(() => api.neHome(), 3000);
      const mine = home?.mine?.list || [];
      const picked = home?.picked?.list || [];
      const one = list => list[Math.floor(Math.random() * list.length)]?.id;
      const ids = new Set([one(mine), one(picked)].filter(Boolean));
      if (current()) {
        const results = await Promise.all([...ids].map(id => request(() => api.nePlaylist(id), 3500)));
        results.forEach(add);
      }
    }
    if (current() && pool.size < batchSize && api.neSearch) {
      const name = seedArtist('net');
      if (name) add(await request(async () => ({tracks:await searchArtist('netease',name)}),2200));
    }
    if (!current()) return [];
    if (first) {
      const items = await ready();
      if (items) return items;
      add({ tracks: reserve });
      const retry = await ready();
      if (retry) return retry;
      if (lastError) throw Error(lastError);
      return [];
    }
    if (!pool.size && lastError && S.q.length - S.i <= 1) throw Error(lastError);
    const queue = plItems();
    return select([...pool.values()].filter(t => !played.has(idOf(t)) && !unavailable.has(idOf(t))),
      new Set(queue.map(t => t.id)), queue.length ? artistKey(queue.at(-1)) : '');
  }

  function favoritesFor(mode) {
    return (S.favorites || []).filter(t => t && sourceOf(idOf(t)) === sources[mode])
      .map(t => ({ ...t, path:idOf(t) }));
  }
  function seedArtist(mode) {
    const current = curTrack();
    const seed = [...boosted][0] || (current && sourceOf(idOf(current)) === sources[mode] && current.artist) || favoritesFor(mode)[0]?.artist;
    return seed && !reducedArtists.has(seed.trim().toLowerCase()) ? seed : '';
  }
  async function startCandidates(mode, current) {
    const tracks = await candidates(mode);
    if (!current() || mode === 'local') return tracks;
    const valid = tracks.filter(t => usable(t) && sourceOf(idOf(t)) === sources[mode]);
    const ranked = select(valid,new Set(),'');
    for (const [index,item] of ranked.entries()) {
      if (!current()) return [];
      const track = valid.find(t => idOf(t) === item.id);
      const info = await preflight({...track,path:item.id}, current);
      if (info?.ok && !isTrialPlayback(track,info)) return ranked.slice(index);
      if (retryable(info) || info?.error?.code === 'E_AUTH_REQUIRED') {
        throw Error(info.error.message || '请检查网络和音源登录状态');
      }
    }
    return [];
  }
  async function candidates(mode) {
    if (mode === 'local') return sourceCandidates(mode);
    const rows = favoritesFor(mode);
    let error;
    try { rows.push(...await sourceCandidates(mode)); } catch (e) { error = e; }
    const name = seedArtist(mode);
    if (rows.length < batchSize && name) rows.push(...await searchArtist(sources[mode],name).catch(()=>[]));
    if (!rows.length && error) throw error;
    return rows;
  }
  async function sourceCandidates(mode) {
    if (mode === 'local') return S.tracks.filter(t => isLocalFile(t) && !t.path.startsWith('lan:'));
    const api = window.api;
    if (mode === 'bil') {
      const lists = (await api.bilFavs())?.items || [];
      const folder = lists[Math.floor(Math.random() * lists.length)];
      return folder ? (await api.bilFavList(folder.id, 1))?.items || [] : [];
    }
    const daily = mode === 'qqapp' ? (await api.accRecommend(mode))?.daily : null;
    const tracks = (daily || []).map(t => normalizeUpTrack(mode,t));
    if (tracks.filter(t => usable(t) && !played.has(idOf(t)) && !played.has(songKey(t))).length >= batchSize) return tracks;
    try {
      const lists = (await api.accPlaylists(mode))?.items || [];
      const list = lists[Math.floor(Math.random() * lists.length)];
      if (list) tracks.push(...((await api.accTracks(mode, list.id, list.dirId))?.items || []).map(t => normalizeUpTrack(mode,t)));
    } catch (error) { if (!tracks.length) throw error; }
    return tracks;
  }

  function paintFeedback() {
    const artist = saved && artistKey(curTrack() || {});
    const button = $('#radioReduce');
    $('#radioFeedback').hidden = !saved;
    $('#radioUndo').disabled = !undo;
    $('#radioSimilar').hidden = !artist;
    button.hidden = !artist;
    button.textContent = reducedArtists.has(artist) ? '恢复推荐' : '少推荐这位歌手';
  }

  function paint() {
    paintFeedback();
    $('#startupAutoplay').checked = autoplay();
    $('#startupTargetRow').hidden = !autoplay();
    $('#startupTarget').value = S.settings.radioEnabled ? 'radio' : 'resume';
    $('#radioSourceRow').hidden = false;
    $('#radioModeRow').hidden = false;
    $('#radioMode').value = S.settings.radioMode || 'recommend';
    $('#radioDiscoveryRow').hidden = $('#radioMode').value !== 'recommend';
    $('#radioDiscovery').value = String(S.settings.radioDiscovery ?? 30);
    $('#radioHistoryRow').hidden = false;
    $('#radioResetScope').textContent = '重置后，电台可再次推荐' + radioNames[source()] + '里听过的歌。';
    if (resetSource !== source()) cancelReset();
    $('#radioSource').value = allowed(S.settings.radioSource) ? S.settings.radioSource : 'follow';
    $('#radioQueue').hidden = false;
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
    startupRefill = false;
    const original = saved;
    const allowResume = S.playing;
    saved = null;
    reducedArtists.clear(); boosted.clear(); skippedArtists.length = 0; undo = null;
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
    const pos = original.playPos;
    const index = Number.isInteger(pos?.index) && S.q[pos.index]?.id === pos.id
      ? pos.index : Math.max(0, queueIndexOf(pos?.id));
    void playAt(index, { seekTo: original.playPos?.t || 0, autoplay: original.playing && allowResume });
  }

  async function fill(first) {
    if (loading || first === !!saved) return;
    // 不可播只在本次电台生效，重新进入后允许重新检查播放权限。
    if (first) unavailable.clear();
    const token = ++revision, mode = source();
    pending = first;
    loading = true;
    paint();
    let timer;
    try {
      const current = () => token === revision && loading && source() === mode;
      const tracks = await Promise.race([
        mode === 'net' ? netBatch(first, current) : first ? startCandidates(mode,current) : candidates(mode),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error('选曲超时')), 18000); })
      ]);
      if (token !== revision || source() !== mode) return;
      const tail = first ? [] : plItems().slice(Math.max(0, S.i));
      const valid = mode === 'net' ? tracks : tracks.filter(t => usable(t) && sourceOf(idOf(t)) === sources[mode]);
      const queued = first ? [] : plItems();
      const ids = new Set(queued.map(t => t.id)), names = new Set(queued.map(songKey));
      const selected = mode === 'net' || (first && mode !== 'local') ? tracks : select(valid,
        ids, tail.length ? artistKey(tail.at(-1)) : '');
      // 取流检查期间可能收到同步、反馈或插歌，提交前按最新状态再过滤一次。
      const picks = selected.filter(item => {
        const key = songKey(item);
        if (ids.has(item.id) || names.has(key) || blockedByRadio(item)) return false;
        ids.add(item.id);
        names.add(key);
        return true;
      });
      if (!picks.length) {
        if (mode === 'net') {
          if (first || tail.length <= 1) toast('网易云音乐暂无新歌。可切换音源，或在播放设置中重置已播记录。');
          return;
        }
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
          playPos: curTrack() ? { id: idOf(curTrack()), index: S.i, t: pbTime() } : S.settings.playPos };
        S.settings.playMode = 'seq';
        startupRefill = mode === 'net' && picks.length < batchSize;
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
    } finally {
      clearTimeout(timer);
      if (token === revision) {
        loading = pending = false;
        paint();
        if (first && saved) sync();
        // 没有新歌、全部受限和请求失败时都保留原断点，用户主动取消则不接管播放。
        else if (first && S.i < 0 && !S.playing && !switchingStream && S.settings.playPos?.id) {
          void restorePos(false);
        }
      }
    }
  }

  function sync() {
    if (saved) paintFeedback();
    const track = curTrack();
    document.body.classList.toggle('flow-playing', !!track && !!S.playing);
    if (!switchingStream || S.playing) document.body.classList.toggle('cover-paused', !!track && !S.playing);
    if (!saved || !S.playing || !track) return;
    if (!played.has(idOf(track)) || !played.has(songKey(track))) {
      for (const key of recordKeys(track)) played.add(key);
      savePlayed();
    }
    if (recent.at(-1) !== track.path) {
      recent.push(track.path);
      if (recent.length > 20) recent.shift();
    }
    const threshold = startupRefill ? batchSize - 1 : 9;
    if (loading || S.q.length - S.i > threshold || S.settings.playMode !== 'seq') return;
    const key = JSON.stringify([source(), S.i, track.path, S.q.length]);
    if (attempt === key) return;
    attempt = key;
    startupRefill = false;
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
    if (saved && dir > 0 && S.playing && curTrack() && pbTime() < 15) {
      skippedArtists.push(artistKey(curTrack()));
      if (skippedArtists.length > 20) skippedArtists.shift();
      skipped.push(curTrack().path);
      if (skipped.length > 20) skipped.shift();
    }
  }

  async function coldStart() {
    if (!bootReady) return;
    if (!autoplay() || !S.settings.radioEnabled) {
      bootReady = false;
      if (S.playing || switchingStream || S.i >= 0) return;
      return restorePos(autoplay());
    }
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


  // 搜索详情只消费当前来源的候选或已核对编号的热门歌曲。
  async function showCatalogArtist(track, person, candidates) {
    const panel = $('#artistPanel'), songs = $('#artistSongs'), play = $('#artistPlay');
    const provider = track.catalogSource, token = ++artistRevision;
    const avatar = $('#artistAvatar'), back = $('#artistBack');
    function header() {
      panel.classList.remove('album-detail');
      panel.oncancel = null;
      back.onclick = () => panel.close();
      $('#albumActions').hidden = $('#albumNotice').hidden = play.hidden = true;
      $('#artistName').textContent = person.name;
      $('#artistCategory').textContent = '';
      avatar.style.backgroundImage = '';
      avatar.textContent = [...person.name][0] || '♪';
      play.textContent = '播放全部';
      songs.onclick = null;
    }
    header();
    songs.textContent = '正在加载…';
    if (!panel.open) panel.showModal();
    let rows = candidates;
    if (provider === 'netease') {
      let deadline;
      const detail = await Promise.race([window.api.neArtist(Number(person.id)),
        new Promise(resolve => { deadline = setTimeout(() => resolve(null), 12000); })
      ]).catch(() => null).finally(() => clearTimeout(deadline));
      if (!panel.open || token !== artistRevision) return;
      if (!detail?.ok) {
        songs.textContent = '歌手详情加载失败';
        $('#albumNotice').hidden = $('#albumRetry').hidden = false;
        $('#albumStatus').textContent = '未能取得热门歌曲';
        $('#albumRetry').onclick = () => showCatalogArtist(track, person, candidates);
        return;
      }
      rows = detail.tracks || [];
    }
    rows = rows.filter(t => sourceOf(idOf(t)) === provider);
    const albums = window.NckikCore.searchCatalog.catalog(provider, 'albums', rows, provider !== 'local');
    function restoreArtist() {
      header();
      $('#artistCategory').textContent = provider === 'netease' ? '热门歌曲 · 专辑来自当前结果' :
        provider === 'local' ? '本地歌曲' : '来自当前结果';
      renderSongs(panel, songs, play, rows.filter(usable), false, true, albums, index => {
        const entry = albums[index], top = songs.scrollTop;
        const tracks = entry.indices.map(i => rows[i]);
        function backToArtist() {
          artistRevision++;
          restoreArtist();
          songs.scrollTop = top;
          songs.querySelector('[data-album-index="' + index + '"]').focus({ preventScroll:true });
        }
        void showAlbum({ ...tracks[0], sourceLocked:true, catalogSource:provider, version:entry.version }, tracks);
        back.onclick = backToArtist;
        panel.oncancel = event => { event.preventDefault(); backToArtist(); };
        back.focus({ preventScroll:true });
      });
    }
    restoreArtist();
    songs.scrollTop = 0;
  }

  async function showArtist(track, selected, candidates) {
    if (track?.catalogSource) return showCatalogArtist(track, selected, candidates);
    if (!track?.artist) return;
    const provider = sourceOf(idOf(track));
    let people = track.performers;
    const panel = $('#artistPanel'), songs = $('#artistSongs'), play = $('#artistPlay');
    const token = ++artistRevision;
    panel.classList?.remove('album-detail');
    $('#albumActions').hidden = $('#albumNotice').hidden = true;
    play.textContent = '播放全部';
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

  const discOf = t => Math.max(1, parseInt(t.discNumber, 10) || 1);
  function albumNumber(t) {
    const n = Number(String(t.trackNumber || t.trackNo || '').trim().match(/^\d+/)?.[0]);
    return Number.isInteger(n) && n > 0 ? n : Infinity;
  }
  function albumOrder(a, b) {
    return discOf(a) - discOf(b) || albumNumber(a) - albumNumber(b);
  }

  function albumCandidates(track, provider, results) {
    if (provider === 'local' && window.NckikCore?.favoriteAlbums) {
      const rows = S.tracks.filter(t => sourceOf(idOf(t)) === 'local');
      if (track.path && !rows.some(t => t.path === track.path)) rows.push(track);
      return window.NckikCore.favoriteAlbums.resolveLocalAlbum({ ...track, source:'local', trackRefs:[track] }, rows).tracks;
    }
    const key = t => String(t.albumMid || t.albumId || '').trim();
    const artist = t => String(t.albumArtist || t.artist || '').trim().toLowerCase();
    const found = new Map();
    const pool = [...results, ...S.tracks, ...plItems()];
    if (provider !== 'local' && track.sourceLocked) pool.unshift(track);
    if (!pool.some(t => idOf(t) === idOf(track) && (provider !== 'local' || t.path))) pool.unshift(track);
    for (const item of pool) {
      const id = idOf(item);
      if (!id || sourceOf(id) !== provider || found.has(id)) continue;
      // 本地队列里的简略记录可能已经失效，实际曲库优先。
      if (provider === 'local' && !item.path && item !== track) continue;
      const match = key(track) || key(item) ? key(track) === key(item)
        : artist(track) && artist(track) === artist(item) &&
          item.album?.trim().toLowerCase() === track.album.trim().toLowerCase() &&
          String(item.year || '').trim() === String(track.year || '').trim();
      if (match || id === idOf(track)) found.set(id, item);
    }
    return [...found.values()].sort(albumOrder);
  }

  async function readAlbum(track, provider, groupTracks) {
    if (provider === 'netease') {
      let id = Number(track.albumId);
      if (!(id > 0)) {
        const info = await window.api.neSongs([Number(idOf(track).slice(3))]);
        id = Number(info?.tracks?.find(t => idOf(t) === idOf(track))?.albumId);
      }
      if (!(id > 0)) return null;
      const result = await window.api.neAlbum(id);
      if (!result?.ok || result.id !== id || !result.tracks?.length) return null;
      // 只对搜索结果去重，专辑接口中的重复位置要保留。
      return { rows: result.tracks.slice().sort(albumOrder), albumId:id, total: result.total,
        artist: result.artist, date: result.published > 0 && result.published < 8640000000000000
          ? new Date(result.published + 28800000).toISOString().slice(0, 10) : '' };
    }
    const remote = await searchArtist(provider, track.album);
    return remote.length ? { rows: albumCandidates(track, provider, [...remote, ...groupTracks]) } : null;
  }

  async function showAlbum(track, libraryRows, groupTracks = [], favorite = null) {
    if (!track?.album?.trim()) return;
    const panel = $('#artistPanel'), songs = $('#artistSongs'), play = $('#artistPlay');
    const provider = track.catalogSource || sourceOf(idOf(track)), token = ++artistRevision;
    panel.classList?.add('album-detail');
    const favorites = window.FavoriteAlbums;
    if (favorites) $('#albumMenu').replaceChildren();
    $('#artistName').textContent = [track.album, track.version].filter(Boolean).join(' · ');
    const avatar = $('#artistAvatar');
    avatar.textContent = '♪';
    avatar.style.backgroundImage = '';
    const cover = $('#coverImg').src;
    if (cover && track === curTrack()) {
      avatar.style.backgroundImage = 'url(' + JSON.stringify(cover) + ')';
      avatar.textContent = '';
    }
    if (libraryRows && provider === 'local' && track.path) {
      void fetchThumb('file', track.path).then(url => {
        if (!url || token !== artistRevision || !panel.open) return;
        avatar.style.backgroundImage = 'url(' + JSON.stringify(url) + ')';
        avatar.textContent = '';
      });
    }
    $('#artistCategory').textContent = track.albumArtist || track.artist || '';
    $('#artistBack').onclick = () => panel.close();
    play.hidden = $('#albumActions').hidden = true;
    songs.textContent = '正在加载…';
    songs.scrollTop = 0;
    songs.onclick = null;
    if (!panel.open) panel.showModal();
    const retry = $('#albumRetry'), notice = $('#albumNotice');
    const online = !favorite && (track.catalogSource ? provider === 'netease' && !!Number(track.albumId) :
      ['netease', 'qqapp', 'kugou', 'bilibili'].includes(provider));
    let page = { rows: libraryRows && (!online || track.catalogSource) ? libraryRows.slice() : albumCandidates(track, provider, groupTracks) };
    async function refresh() {
      retry.hidden = true;
      retry.textContent = '重试';
      notice.hidden = !online && !favorite;
      $('#albumStatus').textContent = '正在核对专辑曲目…';
      play.hidden = $('#albumActions').hidden = true;
      let failed = false;
      if (favorites) await favorites.ready;
      if (favorite) {
        let timer;
        try {
          page = await Promise.race([favorites.load(favorite), new Promise((_,reject) => {
            timer = setTimeout(() => reject(Error('连接超时')),12000);
          })]);
        } catch {
          page = { retry:true, message:provider === 'local' ? '目录权限失效或本地文件不可用' : '来源暂时离线或无法连接，已保留本机记录' };
        } finally { clearTimeout(timer); }
        if (!page.rows?.length) page.rows = favorite.trackRefs.map(t => ({ ...t, disabled:true }));
      } else if (online) {
        let timeout;
        try {
          const next = await Promise.race([readAlbum(track, provider, groupTracks),
            new Promise(resolve => { timeout = setTimeout(() => resolve(null), 12000); })]);
          if (!next || (page.total && (!next.total || next.rows.length < page.rows.length))) failed = true;
          else page = next;
        } catch { failed = true; }
        finally { clearTimeout(timeout); }
      }
      if (!panel.open || token !== artistRevision) return;
      const checking = !favorite && provider === 'local' && !!favorites;
      const rows = drawAlbum(failed, checking);
      const album = page.albumId ? { ...track, albumId:page.albumId, year:track.year || page.date?.slice(0,4) } : track;
      favorites?.menu($('#albumMenu'),album,rows,provider,favorite);
      if (checking) void verifyFiles();
    }
    async function verifyFiles() {
      let checked;
      try { checked = await favorites.checkFiles(page.rows); }
      catch { checked = page.rows.map(t => ({ ...t, disabled:true, missing:true })); }
      if (!panel.open || token !== artistRevision) return;
      if (checked.some(t => t.missing)) {
        page.rows = checked;
        drawAlbum(false, false);
      } else {
        play.inert = songs.inert = $('#albumActions').inert = false;
      }
    }
    function drawAlbum(failed, checking) {
      const { total } = page;
      const plan = window.NckikCore?.favoriteAlbums?.buildAlbumPlaybackPlan(page.rows,usable);
      const rows = plan?.ordered || page.rows.slice().sort(albumOrder);
      const available = plan?.playable || rows.filter(usable);
      const missing = total > rows.length;
      const partial = !total || missing || available.length < rows.length;
      const seconds = Math.floor(available.reduce((sum, t) => sum + Number(t.durationSec || t.duration || 0), 0));
      $('#artistCategory').textContent = [page.artist || track.albumArtist || track.artist, page.date || track.year,
        favorite && !available.length ? '已保存 ' + favorite.trackRefs.length + ' 首引用' : total ? '已载入 ' + rows.length + ' / ' + total + ' 首' : '已找到 ' + rows.length + ' 首',
        seconds > 0 && Math.floor(seconds / 60) + '分' + seconds % 60 + '秒'].filter(Boolean).join(' · ');
      const skipped = rows.length - available.length;
      const hint = '可播放 ' + available.length + ' 首（跳过 ' + skipped + ' 首不可播）';
      const notes = [page.message, !favorite && track.catalogSource && !online && provider !== 'local' && '来自当前结果',
        failed ? (rows.length ? '未能更新专辑，已保留现有曲目' : '未能加载专辑') : missing && '部分曲目尚未载入',
        skipped && (favorites && available.length ? hint : skipped + ' 首不可播放'),
        partial && !skipped && available.length && '可播放 ' + available.length + ' 首'].filter(Boolean);
      notice.hidden = !notes.length;
      $('#albumStatus').textContent = notes.join(' · ');
      retry.hidden = !failed && !missing && !page.retry && !page.login;
      if (page.login) {
        retry.textContent = '去登录';
        retry.onclick = () => {
          panel.close();
          if (provider === 'netease') neGotoLogin();
          else openDrawer($('#dSet'), 'secAcc');
        };
      }
      play.textContent = skipped && favorites ? hint : partial ? '播放 ' + available.length + ' 首' : '播放全部';
      $('#albumEnqueue').textContent = partial ? '加入队列（' + available.length + ' 首）' : '加入队列';
      renderSongs(panel, songs, play, rows, true, track.sourceLocked === true);
      // 先展示列表和收藏菜单，文件核查完成前禁止播放和入队。
      if (checking) play.inert = songs.inert = $('#albumActions').inert = true;
      if (favorite) favorites.candidates(songs,favorite,page.candidates);
      return rows;
    }
    retry.onclick = refresh;
    await refresh();
  }

  function renderSongs(panel, songs, play, entries, album = false, locked = false, albums = [], openAlbum) {
    play.inert = songs.inert = $('#albumActions').inert = false;
    const queueItem = t => locked ? { ...plToItem(t), sourceLocked:true } : plToItem(t);
    if (!entries.length && !albums.length) { songs.textContent = '暂无可播放的歌曲'; return; }
    const rows = album ? entries.filter(usable) : entries;
    const multiDisc = album && entries.some(t => discOf(t) > 1);
    const start = (index, list = rows) => {
      panel.close();
      closePops();
      restore(false);
      S.settings.playlist = list.map(queueItem);
      plSave();
      rebuildQueue();
      renderPl();
      void playAt(index, { ignoreFallback: locked });
    };
    play.hidden = !rows.length;
    play.onclick = () => { if (!play.inert) start(0); };
    if (album) {
      $('#albumActions').hidden = !rows.length;
      $('#albumShuffle').onclick = () => {
        if (play.inert) return;
        const list = rows.slice();
        for (let i = list.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [list[i], list[j]] = [list[j], list[i]];
        }
        start(0, list);
      };
      $('#albumEnqueue').onclick = () => {
        if (play.inert) return;
        const current = plItems(), queued = new Map();
        for (const t of current) queued.set(t.id, (queued.get(t.id) || 0) + 1);
        const added = rows.map(queueItem).filter(t => {
          if (!queued.get(t.id)) return true;
          queued.set(t.id, queued.get(t.id) - 1);
          return false;
        });
        if (!added.length) return toast('歌曲已在播放队列中');
        cancelStart();
        plCommitOrder([...current, ...added]);
        toast('已加入队列，共 ' + added.length + ' 首');
      };
    }
    function draw() {
      let position = 0;
      const links = albums.map((entry, i) => '<button class="ghost artist-album" data-album-index="' + i + '">' +
        esc(['专辑', entry.name, entry.artist, entry.year, entry.version, entry.stableId && '编号 ' + entry.stableId]
          .filter(Boolean).join(' · ')) + '</button>').join('');
      songs.innerHTML = links + entries.map((t,index) => {
        const disc = discOf(t);
        const heading = multiDisc && (!index || disc !== discOf(entries[index - 1]))
          ? '<h3 class="album-disc">第 ' + disc + ' 碟</h3>' : '';
        const number = album ? '<span class="album-index">' + (Number.isFinite(albumNumber(t)) ? albumNumber(t) : '–') + '</span>' : '';
        const seconds = Math.floor(t.durationSec || t.duration || 0);
        const time = album && seconds > 0 ? '<span class="album-time">' + Math.floor(seconds / 60) + ':' +
          String(seconds % 60).padStart(2, '0') + '</span>' : '';
        if (album && !usable(t)) return heading + '<div class="artist-row">' + number +
          '<button class="artist-song" disabled><span>' + esc(t.title) + '</span><small>' +
          esc(t.artist || '') + '</small></button>' + time + '<small>不可播放</small></div>';
        const i = position++;
        const liked = S.favSet.has(favoriteId(idOf(t)));
        return heading + '<div class="artist-row' + (curTrack()?.path === idOf(t) ? ' current' : '') + '" data-track="' + i + '">' + number +
          '<button class="artist-song" data-operation="play"><span>' + esc(t.title) + '</span><small>' +
          esc(album ? t.artist || '' : t.album || t.artist) + '</small></button>' + time + '<button class="ghost mini' + (liked ? ' liked' : '') +
          '" aria-label="' + (liked ? '取消红心' : '添加红心') + '" data-operation="like">' + (liked ? '♥' : '♡') + '</button>' +
          '<button class="ghost mini" data-operation="next" title="下一首播放">下一首</button>' +
          '<button class="ghost mini" data-operation="add" title="加入队列" aria-label="加入队列">＋</button></div>';
      }).join('');
    }
    draw();
    songs.onclick = e => {
      if (songs.inert) return;
      const link = openAlbum && e.target.closest('[data-album-index]');
      if (link) return openAlbum(Number(link.dataset.albumIndex));
      const button = e.target.closest('[data-operation]');
      if (!button) return;
      const index = Number(button.closest('[data-track]').dataset.track);
      const t = rows[index];
      switch (button.dataset.operation) {
        case 'play': start(index); break;
        case 'like': toggleFavorite(t); draw(); break;
        case 'next': cancelStart(); plPlayNext(t, locked); break;
        case 'add': cancelStart(); plAppend(t, locked); break;
      }
    };
  }

  let resetSource;
  function cancelReset() {
    resetSource = null;
    $('#radioResetAsk').hidden = true;
    $('#radioReset').setAttribute?.('aria-expanded', 'false');
  }
  function bind() {
    statsReady = loadListeningStats();
    bootReady = S.i < 0 && !switchingStream;
    paint();
    $('#startupAutoplay').onchange = e => {
      cancelStart();
      S.settings.startupAutoplay = e.target.checked;
      paint();
      saveSettings();
    };
    $('#startupTarget').onchange = e => {
      cancelStart();
      S.settings.startupAutoplay = autoplay();
      S.settings.radioEnabled = e.target.value === 'radio';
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
      resetSource = source();
      $('#radioResetTitle').textContent = '重置' + radioNames[resetSource] + '的已播记录？';
      $('#radioResetAsk').hidden = false;
      $('#radioReset').setAttribute?.('aria-expanded', 'true');
      $('#radioResetCancel').focus?.();
    };
    $('#radioResetCancel').onclick = () => { cancelReset(); $('#radioReset').focus?.(); };
    $('#radioResetConfirm').onclick = () => {
      if (!resetSource || source() !== resetSource) return cancelReset();
      const mode = resetSource;
      const target = sources[mode];
      const keep = cleanRecords([...played].filter(key => /^(song|alias)\|/.test(key) || sourceOf(key) !== target));
      played.clear();
      for (const key of keep) played.add(key);
      for (const id of unavailable) if (sourceOf(id) === target) unavailable.delete(id);
      cancelReset();
      attempt = '';
      savePlayed();
      sync();
      toast('已重置' + radioNames[mode] + '的电台已播记录');
    };
    $('#radioDislike').onclick = () => {
      if (!saved || !curTrack()) return;
      const track = curTrack();
      const added = recordKeys(track).filter(key => !dislikes.has(key));
      for (const key of added) dislikes.add(key);
      const save = () => {
        try { window.localStorage?.setItem('radio.disliked', JSON.stringify([...dislikes])); }
        catch { toast('反馈仅在本次使用中有效'); }
      };
      undo = () => { for (const key of added) dislikes.delete(key); save(); undo = null; };
      save();
      paintFeedback();
      toast('已设为不感兴趣，可在播放列表中撤销');
      void next();
    };
    $('#radioSimilar').onclick = () => {
      if (saved && curTrack()) feedback(boosted, artistKey(curTrack()), '本次电台将多推荐这位歌手的歌曲');
    };
    $('#radioUndo').onclick = () => { undo?.(); paintFeedback(); };
    $('#radioReduce').onclick = e => {
      e.stopPropagation();
      const artist = saved && artistKey(curTrack() || {});
      if (!artist) return;
      if (reducedArtists.delete(artist)) {
        undo = () => { reducedArtists.add(artist); undo = null; };
        toast('已恢复推荐');
      }
      else {
        feedback(reducedArtists, artist, '本次电台将少推荐这位歌手');
      }
      paintFeedback();
    };
    $('#radioQueue').onclick = e => {
      e.stopPropagation();
      if (saved) restore();
      else if (pending) cancelStart();
      else { bootReady = false; void fill(true); }
    };
    $('#artistClose').onclick = () => $('#artistPanel').close();
    $('#artistPanel').onclose = () => {
      if (!$('#artistPanel').open) {
        $('#artistPanel').oncancel = null;
        artistRevision++;
      }
    };
    $('#artistPanel').onkeydown = event => {
      if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      const buttons = [...$('#artistPanel').querySelectorAll('button:not(:disabled)')].filter(el => el.offsetWidth);
      const step = event.key === 'ArrowUp' ? -1 : 1;
      event.preventDefault();
      buttons[(buttons.indexOf(event.target) + step + buttons.length) % buttons.length]?.focus();
    };
    $('#npA').onclick = e => {
      const target = e.target.closest('[data-detail]');
      if (target?.dataset.detail === 'album') void showAlbum(curTrack());
      else if (target) void showArtist(curTrack());
    };
  }

  function accountChanged(provider) {
    window.FavoriteAlbums?.sync();
    window.aggregateSearch?.accountChanged?.(provider);
    if (!provider || provider === 'net') unavailable.clear();
    artistRevision++;
    if ($('#artistPanel').open) $('#artistPanel').close();
    if (!S.settings || source() === 'local' || (provider && provider !== source())) return;
    skipped.length = recent.length = 0;
    if (saved) restore();
    else cancelStart();
  }

  return { bind, automatic: id => !!saved && automatic.has(id), preflight, skipRestricted, syncCollection, collectionRead, collectionWrite, lastSource, sourceChanged, cancelStart, manual, coldStart, sync, showArtist, showAlbum, accountChanged,
    manualItem, replaceQueue: () => restore(false),
    get active() { return !!saved; },
    get startsRadio() { return autoplay() && S.settings.radioEnabled === true; },
    settings: () => saved ? { ...S.settings, playlist: saved.playlist, playPos: saved.playPos, playMode: saved.playMode } : S.settings };
})();
