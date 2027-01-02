'use strict';

/* ---------------- 数据备份与迁移 ---------------- */
const backupState = { busy: false, importing: false, settingsDeferred: false, selected: null };

async function flushBackupChanges() {
  const pending = [];
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
    pending.push(window.api.setSettings(window.PersonalMusic?.settings() ?? S.settings));
  }
  if (S.listsDirty) {
    clearTimeout(listsSaveTimer);
    pending.push(persistUserLists());
  }
  // 本地曲目迁移会用到刚导入的曲库，等待已有异步写盘即可。
  if (S.libDirty) {
    await window.api.setLibrary(S.tracks.map(stripHeavy));
  }
  await Promise.all(pending);
}

async function applyAfterBackupFlush(action) {
  backupState.settingsDeferred = false;
  backupState.importing = true;
  let result;
  try {
    await flushBackupChanges();
    result = await action();
    return result;
  } finally {
    backupState.importing = false;
    if (!result?.ok) {
      if (backupState.settingsDeferred) saveSettings();
      if (S.listsDirty) saveUserLists();
    }
  }
}

function formatBackupSummary(info) {
  return '版本 ' + info.appVersion + ' · ' + new Date(info.exportedAt).toLocaleString()
    + ' · 红心 ' + info.favorites + ' 首 · 自建歌单 ' + info.playlists + ' 个 · 设置 ' + info.settingsKeys + ' 项'
    + (info.statsEvents ? ' · 听歌统计 ' + info.statsEvents + ' 条（确认导入将包含清空前的记录）' : '');
}

function applyImportedBackup(result) {
  backupState.importing = false;
  clearTimeout(saveTimer);
  saveTimer = null;
  const old = S.settings;
  const track = curTrack();
  const previousBinding = lyricBindingOf(track);
  S.settings = { ...old, ...result.settings, playlist: old.playlist };
  clearLyricPrefetch();
  if (track && (old.bilAutoLyric !== S.settings.bilAutoLyric
      || JSON.stringify(previousBinding) !== JSON.stringify(lyricBindingOf(track)))) {
    void readPlaybackLyrics(track, loadSeq, true).catch(() => {});
  }
  if (result.mode === 'overwrite' || (themeFont.filePath && !themeFont.face)) resetThemeFont();
  if ((old.playPos?.at || 0) > (S.settings.playPos?.at || 0)) S.settings.playPos = old.playPos;
  S.settings.playMode = migratePlayMode(S.settings);
  installUserLists(result.userLists);
  if (result.stats && typeof applyMergedStatsFromBackup === 'function') applyMergedStatsFromBackup(result.stats);
  const chkStats = $('#chkBackupStats');
  if (chkStats) chkStats.checked = S.settings.backupIncludeStats !== false;
  closePlaylistPicker();
  if (S.srcMode === 'custom' && !activePlaylist()) setSource('local');
  else renderLibrary();
  paintLibQuick();
  paintCustomPlaylists();
  reconcileUserListIds();
  plRendered = null;
  renderPl();
  syncFavoriteButtons();

  $('#volRange').value = Math.round(S.settings.volume * 100);
  $('#muteMark').classList.toggle('on', !!S.settings.muted);
  $('#inGeo').value = S.settings.lat + ', ' + S.settings.lon;
  $('#swKeys').classList.toggle('on', !!S.settings.globalKeys);
  renderKeySettings();
  const keys = result.keyRegistration;
  if (keys) {
    if (!S.settings.globalKeys) setKeyStatus('已关闭');
    else if (keys.failed.length) setKeyStatus(keys.failed.length + ' 个键位注册失败', true);
    else setKeyStatus(keys.total ? '已注册' : '未设置');
  }
  peqCompare = false;
  applyPlaybackGain();
  if (!peqUsesExclusive()) syncPeq();
  applyTheme();
  syncToggles();
  renderReplayGainSettings();
  renderWatchDirs();
  renderFmtPopover();
  applyTransVisibility();
  paintLyricTools();
  renderFrameOnce();
  if (window.P2) window.P2.syncSettings();
  syncTaskbarState(true);
  if (old.playMode !== S.settings.playMode) resetShufPool();
  if (old.usbExclusive !== S.settings.usbExclusive) {
    void loadDevices();
    if (curTrack() && isExclEligible(curTrack())) void playAt(S.i, { autoplay: !pbPaused(), seekTo: pbTime() });
  } else if (old.gapless !== S.settings.gapless || old.playMode !== S.settings.playMode || old.quality !== S.settings.quality
      || old.autoSourceFallback !== S.settings.autoSourceFallback
      || savedFallback(favoriteId(qTrack(S.excl.queuedIndex)?.path))) {
    clearGaplessQueue();
    maybeQueueGaplessNext(false);
  }
}

function bindBackup() {
  const box = $('#backupImportBox');
  const status = $('#backupStatus');
  const buttons = $$('.backup-actions button');
  window.api.onBackupImported(applyImportedBackup);
  const clearSelection = () => { backupState.selected = null; box.hidden = true; };
  const run = async action => {
    if (backupState.busy) return;
    backupState.busy = true;
    for (const button of buttons) button.disabled = true;
    status.textContent = '';
    try { await action(); }
    catch (error) { status.textContent = error.message || '备份操作失败'; }
    finally {
      backupState.busy = false;
      for (const button of buttons) button.disabled = false;
    }
  };
  $('#btnBackupExport').onclick = () => run(async () => {
    await flushBackupChanges();
    const includeStats = $('#chkBackupStats') ? !!$('#chkBackupStats').checked : S.settings.backupIncludeStats !== false;
    const result = await window.api.exportBackup({ includeStats });
    if (result.canceled) return;
    if (!result.ok) throw new Error('导出失败：' + result.error);
    status.textContent = '已导出 ' + result.filePath.split(/[\\/]/).pop();
    toast('备份已导出');
  });
  $('#btnBackupImport').onclick = () => run(async () => {
    clearSelection();
    const result = await window.api.inspectBackup();
    if (result.canceled) return;
    if (!result.ok) throw new Error('无法读取备份：' + result.error);
    $('#backupSummary').textContent = formatBackupSummary(result.summary);
    backupState.selected = result;
    box.hidden = false;
  });
  const importSelected = mode => run(async () => {
    if (!backupState.selected) return;
    const filePath = backupState.selected.filePath;
    const result = await applyAfterBackupFlush(() => window.api.importBackup({ filePath, mode }));
    if (!result.ok) throw new Error('导入失败：' + result.error);
    clearSelection();
    const message = mode === 'merge' ? '备份已合并' : '备份已覆盖导入';
    status.textContent = message + ' · 当前有 ' + result.userLists.favorites.length + ' 首红心、'
      + result.userLists.playlists.length + ' 个自建歌单';
    toast(message);
  });
  $('#btnBackupMerge').onclick = () => importSelected('merge');
  $('#btnBackupOverwrite').onclick = () => importSelected('overwrite');
  $('#btnBackupCancel').onclick = () => { clearSelection(); status.textContent = ''; };
}

function bindLanTransfer() {
  const api = window.api;
  const kinds = $$('#segLanKind button');
  const send = $('#btnLanSend'), receive = $('#btnLanReceive'), stop = $('#btnLanStop');
  const merge = $('#btnLanMerge'), overwrite = $('#btnLanOverwrite');
  const apply = $('#btnLanApplyTheme'), discard = $('#btnLanDiscard');
  const hosts = $('#selLanHost'), countdown = $('#lanCountdown');
  const qrBox = $('#lanQrBox'), qr = $('#lanQrShot'), url = $('#lanUrl');
  const recvBox = $('#lanRecvBox'), summary = $('#lanRecvSummary'), status = $('#lanStatus');
  const presets = { default: '默认', oled: 'OLED 纯黑', 'warm-paper': '暖纸', mist: '灰雾', custom: '自定义' };
  let kind = 'backup', session = null, pending = null, busy = false, timer = null, revision = 0;

  function tick() {
    const seconds = Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000));
    const left = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    const action = session.mode === 'send' ? '下载' : '上传';
    const label = session.kind === 'backup' ? '数据备份' : '主题';
    countdown.textContent = `同一局域网内扫码${action}${label} · ${left}`;
  }

  function setSession(next) {
    session = next;
    clearInterval(timer);
    timer = null;
    if (session) {
      kind = session.kind;
      url.textContent = session.url;
      qr.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(session.qrSvg);
      hosts.replaceChildren(...session.interfaces.map(({ name, address }) => new Option(`${name} · ${address}`, address)));
      hosts.value = session.host;
      hosts.hidden = session.interfaces.length < 2;
      tick();
      timer = setInterval(tick, 500);
    } else {
      qr.removeAttribute('src');
      url.textContent = '';
      countdown.textContent = '';
    }
  }

  function render() {
    for (const button of kinds) {
      const selected = button.dataset.kind === kind;
      button.classList.toggle('on', selected);
      button.setAttribute('aria-pressed', selected);
      button.disabled = busy || !!pending;
    }
    send.disabled = receive.disabled = busy || !!pending;
    stop.disabled = hosts.disabled = busy;
    qrBox.hidden = stop.hidden = !session;
    recvBox.hidden = !pending;
    merge.hidden = overwrite.hidden = pending?.kind !== 'backup';
    apply.hidden = pending?.kind !== 'theme';
    merge.disabled = overwrite.disabled = apply.disabled = discard.disabled = busy;
    if (!pending) summary.textContent = '';
    else if (pending.kind === 'backup') summary.textContent = formatBackupSummary(pending.summary);
    else summary.textContent = `主题预设 ${presets[pending.summary.preset]} · 律动${pending.summary.rhythmEnabled ? '已开启' : '已关闭'}`;
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    status.textContent = '';
    render();
    try { await action(); }
    catch (error) { status.textContent = error.message || '局域网传输失败'; }
    finally { busy = false; render(); }
  }

  function start(mode, type = kind, host) {
    return run(async () => {
      if (mode === 'send') await flushBackupChanges();
      const result = await api.lanStart({ mode, kind: type, host });
      if (!result.ok) throw new Error(result.error);
    });
  }

  function confirm(mode) {
    return run(async () => {
      if (!pending) return;
      if (backupState.busy) throw new Error('请等待文件备份操作完成');
      const receivedKind = pending.kind;
      backupState.busy = true;
      try {
        const result = await applyAfterBackupFlush(() => api.lanApplyReceived({ mode }));
        if (!result.ok) throw new Error(result.error);
        pending = null;
        if (receivedKind === 'theme') {
          S.settings.customTheme = result.theme;
          if (result.glassStyle) S.settings.glassStyle = NckikCore.theme.normalizeGlassStyle(result.glassStyle);
          applyTheme();
          saveSettings();
          if (S.listsDirty) saveUserLists();
        }
        const message = receivedKind === 'theme' ? '主题已应用' : mode === 'merge' ? '备份已合并' : '备份已覆盖导入';
        status.textContent = message;
        toast(message);
      } finally {
        backupState.busy = false;
      }
    });
  }

  for (const button of kinds) button.onclick = () => { kind = button.dataset.kind; render(); };
  send.onclick = () => start('send');
  receive.onclick = () => start('receive');
  hosts.onchange = () => { if (session) start(session.mode, session.kind, hosts.value); };
  stop.onclick = () => run(async () => {
    const result = await api.lanStop();
    if (!result.ok) throw new Error(result.error);
  });
  merge.onclick = () => confirm('merge');
  overwrite.onclick = () => confirm('overwrite');
  apply.onclick = () => confirm();
  discard.onclick = () => run(async () => {
    const result = await api.lanDiscardReceived();
    if (!result.ok) throw new Error(result.error);
    pending = null;
    status.textContent = '已丢弃收到的数据';
  });

  api.onLanEvent(event => {
    revision++;
    if (event.ev === 'started') {
      setSession(event.session);
      status.textContent = '';
    } else if (!session || session.sessionId === event.sessionId) {
      setSession(null);
      if (event.ev === 'received') {
        pending = { sessionId: event.sessionId, kind: event.kind, summary: event.summary };
        status.textContent = '已收到数据，请确认。';
      } else if (event.ev === 'completed') status.textContent = '已发送，链接已关闭';
      else if (event.ev === 'expired') status.textContent = '二维码已过期，可重新开启传输';
      else if (event.reason === 'locked') status.textContent = '请求连续失败，传输已关闭';
      else if (event.reason === 'error') status.textContent = '局域网连接出错，传输已关闭';
      else if (event.reason !== 'replaced') status.textContent = '已停止传输';
    }
    render();
  });
  render();
  api.lanStatus().then(result => {
    if (!result.ok || revision) return;
    setSession(result.session);
    pending = result.pending;
    render();
  }).catch(() => {});
}

/* ---------------- 存储与缓存目录（设置页） ---------------- */
const cacheState = { busy: false, info: null };

function cacheRender(info) {
  if (info && info.ok) cacheState.info = info;
  const st = cacheState.info;
  const pathEl = $('#cachePath');
  const sizeEl = $('#cacheSize');
  const noteEl = $('#cacheNote');
  const btnPick = $('#btnCachePick');
  const btnOpen = $('#btnCacheOpen');
  const btnClear = $('#btnCacheClear');
  const btnReset = $('#btnCacheReset');
  if (pathEl) {
    pathEl.textContent = st ? st.dir : '无法读取';
    pathEl.title = st ? st.dir : '';
  }
  if (sizeEl) {
    sizeEl.textContent = cacheState.busy ? '处理中…' : (st ? fmtBytes(st.bytes) : '—');
  }
  if (noteEl && st) {
    if (st.pendingRestart) {
      noteEl.textContent = '新位置已保存：更新包已立即生效，网络缓存将在重启后切换至此目录';
    } else if (st.isCustom) {
      noteEl.textContent = '当前使用自定义缓存目录（含网络缓存与更新安装包）';
    } else {
      noteEl.textContent = '默认位置，存放音频网络缓存与更新安装包，可自由更改目录';
    }
  }
  if (btnPick) btnPick.disabled = cacheState.busy;
  if (btnOpen) btnOpen.disabled = cacheState.busy;
  if (btnClear) btnClear.disabled = cacheState.busy;
  if (btnReset) btnReset.disabled = cacheState.busy || !(st && st.isCustom);
}

async function cacheRefresh() {
  if (!window.api || !window.api.cacheInfo) return null;
  try {
    const r = await window.api.cacheInfo();
    if (r && r.ok) cacheRender(r);
    return r;
  } catch { return null; }
}

function cacheBind() {
  const btnPick = $('#btnCachePick');
  const btnOpen = $('#btnCacheOpen');
  const btnClear = $('#btnCacheClear');
  const btnReset = $('#btnCacheReset');

  if (btnPick) {
    btnPick.onclick = async () => {
      if (cacheState.busy || !window.api || !window.api.cachePick) return;
      cacheState.busy = true;
      cacheRender();
      try {
        const r = await window.api.cachePick();
        if (r && r.canceled) return;
        if (!r || !r.ok) { toast((r && r.error && r.error.message) || '更改缓存位置失败'); return; }
        clearLyricPrefetch();
        cacheRender(r);
        toast(r.pendingRestart ? '缓存位置已更改，重启后网络缓存完全生效' : '缓存位置已更新', 3200);
      } catch (e) {
        toast('更改缓存位置失败：' + ((e && e.message) || e));
      } finally {
        cacheState.busy = false;
        cacheRender();
      }
    };
  }
  if (btnOpen) {
    btnOpen.onclick = async () => {
      if (!window.api || !window.api.cacheOpen) return;
      const r = await window.api.cacheOpen();
      if (!r || !r.ok) toast((r && r.error && r.error.message) || '无法打开缓存目录');
    };
  }
  if (btnClear) {
    btnClear.onclick = async () => {
      if (cacheState.busy || !window.api || !window.api.cacheClear) return;
      cacheState.busy = true;
      cacheRender();
      try {
        const r = await window.api.cacheClear();
        thumbUrl.clear();
        clearLyricPrefetch();
        detailPrefetch.clear();
        if (r && r.ok) {
          cacheRender(r);
          toast(r.clearedBytes > 0 ? `已清理 ${fmtBytes(r.clearedBytes)} 缓存` : '缓存已清理');
        } else {
          toast('清理缓存失败');
        }
      } catch (e) {
        toast('清理缓存失败：' + ((e && e.message) || e));
      } finally {
        cacheState.busy = false;
        cacheRender();
      }
    };
  }
  if (btnReset) {
    btnReset.onclick = async () => {
      if (cacheState.busy || !window.api || !window.api.cacheReset) return;
      cacheState.busy = true;
      cacheRender();
      try {
        const r = await window.api.cacheReset();
        if (r && r.ok) {
          clearLyricPrefetch();
          cacheRender(r);
          toast(r.pendingRestart ? '已恢复默认缓存位置，重启后完全生效' : '已恢复默认缓存位置', 3000);
        }
      } catch (e) {
        toast('恢复默认失败：' + ((e && e.message) || e));
      } finally {
        cacheState.busy = false;
        cacheRender();
      }
    };
  }
  cacheRefresh().catch(() => {});
}

/* ---------------- 软件更新（GitHub Releases） ---------------- */
const upd = {
  status: 'idle',    // idle | checking | latest | available | downloading | downloaded | error
  info: null,
  downloaded: 0,
  total: 0,
  percent: 0,
  filePath: '',
  err: ''
};

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

function updRender() {
  const stEl = $('#updState');
  const subEl = $('#updSub');
  const notesEl = $('#updNotes');
  const progEl = $('#updProg');
  const barEl = $('#updProgBar');
  const ptxtEl = $('#updProgTxt');
  const btnCheck = $('#btnUpdCheck');
  const btnAct = $('#btnUpdAction');
  const btnCancel = $('#btnUpdCancel');
  const btnSet = $('#btnSet');
  if (!stEl || !subEl) return;

  const info = upd.info;
  const hasNew = !!(info && info.hasUpdate);
  if (btnSet) btnSet.classList.toggle('has-upd', hasNew && (upd.status === 'available' || upd.status === 'downloaded'));

  stEl.className = 'v';
  if (upd.status === 'idle') {
    stEl.textContent = '未检查';
    stEl.classList.add('dim');
    subEl.textContent = '';
  } else if (upd.status === 'checking') {
    stEl.textContent = '正在检查…';
    subEl.textContent = '';
  } else if (upd.status === 'latest') {
    stEl.textContent = '已是最新版本';
    stEl.classList.add('ok');
    subEl.textContent = info ? `当前版本 v${info.currentVersion}` : '';
  } else if (upd.status === 'available') {
    stEl.textContent = info ? `发现新版本 v${info.latestVersion}` : '发现新版本';
    stEl.classList.add('new');
    if (info && info.asset) {
      const sz = info.asset.size ? ` · ${fmtBytes(info.asset.size)}` : '';
      subEl.textContent = `当前 v${info.currentVersion} → v${info.latestVersion}（${info.asset.name}${sz}）`;
    } else if (info) {
      subEl.textContent = `当前 v${info.currentVersion} → v${info.latestVersion}（暂未提供安装包）`;
    }
  } else if (upd.status === 'downloading') {
    stEl.textContent = `${upd.percent}%`;
    stEl.classList.add('new');
    subEl.textContent = info && info.asset ? `正在下载 ${info.asset.name}…` : '正在下载更新包…';
  } else if (upd.status === 'downloaded') {
    stEl.textContent = '已就绪';
    stEl.classList.add('ok');
    subEl.textContent = info
      ? `v${info.latestVersion} 安装包已下载`
      : '更新包已下载';
  } else if (upd.status === 'error') {
    stEl.textContent = hasNew ? '更新失败' : '检查失败';
    stEl.classList.add('err');
    subEl.textContent = upd.err || '检查更新时出现错误';
  }

  if (notesEl) {
    const showNotes = !!(info && info.hasUpdate && info.notes);
    notesEl.hidden = !showNotes;
    if (showNotes && notesEl.textContent !== info.notes) {
      notesEl.textContent = info.notes;
      notesEl.scrollTop = 0;
    }
  }

  if (progEl && barEl && ptxtEl) {
    const showProg = upd.status === 'downloading' || upd.status === 'downloaded';
    progEl.hidden = !showProg;
    if (showProg) {
      barEl.style.width = `${clamp(upd.percent, 0, 100)}%`;
      ptxtEl.textContent = upd.total > 0
        ? `${upd.percent}% · ${fmtBytes(upd.downloaded)} / ${fmtBytes(upd.total)}`
        : (upd.downloaded > 0 ? `${fmtBytes(upd.downloaded)}` : `${upd.percent}%`);
    }
  }

  if (btnCheck) {
    btnCheck.disabled = upd.status === 'checking' || upd.status === 'downloading';
    btnCheck.textContent = '检查更新';
  }
  if (btnAct) {
    if (upd.status === 'available') {
      btnAct.hidden = false;
      btnAct.disabled = false;
      btnAct.textContent = (info && info.asset) ? '下载更新' : '前往下载';
    } else if (upd.status === 'downloaded') {
      btnAct.hidden = false;
      btnAct.disabled = false;
      btnAct.textContent = '立即安装';
    } else {
      btnAct.hidden = true;
    }
  }
  if (btnCancel) {
    btnCancel.hidden = upd.status !== 'downloading';
  }
}

async function updCheck({ silent = false } = {}) {
  if (!window.api || !window.api.updCheck) return null;
  if (silent && upd.status !== 'idle') return null;
  if (upd.status === 'checking' || upd.status === 'downloading') return null;
  const ready = upd.status === 'downloaded' && upd.filePath ? upd.info : null;
  upd.info = null;
  upd.status = 'checking';
  upd.err = '';
  updRender();
  try {
    const res = await window.api.updCheck();
    if (!res || !res.ok) {
      const msg = (res && res.error && res.error.message) || '检查更新失败';
      if (silent) {
        upd.status = 'idle';
        updRender();
      } else {
        upd.status = 'error';
        upd.err = msg;
        updRender();
        toast(msg);
      }
      return res;
    }
    upd.info = res;
    if (res.hasUpdate) {
      if (ready?.asset?.url && ready.latestVersion === res.latestVersion
          && ready.asset.url === res.asset?.url && ready.asset.size === res.asset.size
          && ready.asset.name === res.asset.name && ready.asset.digest === res.asset.digest) {
        upd.status = 'downloaded';
      } else {
        upd.status = 'available';
        upd.filePath = '';
      }
      updRender();
      toast(`发现新版本 v${res.latestVersion} · 可在设置中直接更新`, 4200);
    } else {
      upd.status = 'latest';
      upd.filePath = '';
      updRender();
      if (!silent) toast(`当前 v${res.currentVersion} 已是最新版本`);
    }
    return res;
  } catch (e) {
    const msg = String((e && e.message) || e || '检查更新失败');
    if (silent) {
      upd.status = 'idle';
      updRender();
    } else {
      upd.status = 'error';
      upd.err = msg;
      updRender();
      toast(msg);
    }
    return null;
  }
}

async function updAction() {
  if (!window.api) return;
  const info = upd.info;
  if (upd.status === 'downloaded' && upd.filePath) {
    const r = await window.api.updInstall({ filePath: upd.filePath });
    if (!r || !r.ok) {
      const msg = (r && r.error && r.error.message) || '启动安装程序失败';
      upd.status = 'error';
      upd.err = msg;
      updRender();
      toast(msg);
      return;
    }
    toast('正在启动新版安装程序，播放器即将退出…', 4000);
    return;
  }
  if (!info || !info.asset) {
    window.api.updOpen(info && info.htmlUrl);
    return;
  }
  upd.status = 'downloading';
  upd.downloaded = 0;
  upd.total = info.asset.size || 0;
  upd.percent = 0;
  upd.err = '';
  updRender();
  const r = await window.api.updDownload({
    url: info.asset.url,
    name: info.asset.name,
    expectedSize: info.asset.size || 0
  });
  if (!r || !r.ok) {
    const cancelled = r && r.error && r.error.code === 'UPD_CANCELLED';
    if (cancelled) {
      upd.status = 'available';
      updRender();
      toast('已取消下载更新');
    } else {
      upd.status = 'error';
      upd.err = (r && r.error && r.error.message) || '下载更新失败';
      updRender();
      toast(upd.err);
    }
    return;
  }
  upd.status = 'downloaded';
  upd.filePath = r.filePath;
  upd.percent = 100;
  upd.downloaded = r.size || upd.downloaded;
  upd.total = r.size || upd.total;
  updRender();
  toast(`v${info.latestVersion} 已下载，可在设置中安装`, 4500);
}

function updBind() {
  const btnCheck = $('#btnUpdCheck');
  const btnAct = $('#btnUpdAction');
  const btnCancel = $('#btnUpdCancel');
  const btnPage = $('#btnUpdPage');
  if (btnCheck) btnCheck.onclick = () => updCheck({ silent: false });
  if (btnAct) btnAct.onclick = () => updAction();
  if (btnCancel) btnCancel.onclick = () => { if (window.api && window.api.updCancel) window.api.updCancel(); };
  if (btnPage) btnPage.onclick = () => {
    if (window.api && window.api.updOpen) window.api.updOpen(upd.info && upd.info.htmlUrl);
  };
  if (window.api && window.api.onUpdProgress) {
    window.api.onUpdProgress(p => {
      if (!p || typeof p !== 'object') return;
      if (p.state === 'downloading') {
        upd.status = 'downloading';
        upd.downloaded = Number(p.downloaded) || 0;
        upd.total = Number(p.total) || 0;
        upd.percent = Number(p.percent) || 0;
        updRender();
      } else if (p.state === 'downloaded') {
        upd.status = 'downloaded';
        upd.percent = 100;
        if (p.filePath) upd.filePath = p.filePath;
        updRender();
      }
    });
  }
  updRender();
}

/* ------------------------------------------------------------------ 当前账号 */
/* 标题栏右上角的头像就是「现在用谁在听歌」：
 *   - 右键（或点击）展开下拉，四个音源各自的登录账号一览；
 *   - 点一条 → 主进程写 identity.json 并（QQ/酷狗）真正 switchTo；
 *   - 切完刷新歌单来源：网易云重拉首页、哔哩哔哩重置收藏夹、QQ/酷狗清缓存；
 *   - 播放列表的「选择歌单」按 S.idn.current 过滤，见 plSources()。
 * 身份只存 id 与昵称，凭证仍在主进程各自的安全存储里。
 */
const IDN = { open: false };

function idnRow(id) {
  return (S.idn.providers || []).find(x => x.id === id) || null;
}

function idnActiveAccount() {
  const row = idnRow(S.idn.current);
  if (!row) return null;
  const list = row.accounts || [];
  return list.find(a => a.id === (row.activeId || '')) || list[0] || null;
}

function idnPaint() {
  const btn = $('#btnIdn');
  const box = $('#idnAva');
  const now = $('#idnNow');
  if (!btn || !box) return;
  const row = idnRow(S.idn.current);
  const a = idnActiveAccount();
  const label = row ? row.label : '';
  btn.title = '当前账号：' + (a ? a.name + '（' + label + '）' : '未登录')
    + '\n右键切换音源账号';
  btn.classList.toggle('on', !!a);
  const ch = a ? String(a.name || '?').trim().charAt(0) : '';
  if (a && a.avatarUrl) {
    box.innerHTML = '<img alt="" src="' + esc(a.avatarUrl) + '">';
    /* 头像 URL 可能是别人的 CDN，过期/防盗链都正常发生：
     * 加载失败就回落到首字母，别留一个破图标。 */
    const im = box.querySelector('img');
    if (im) im.onerror = () => { box.textContent = ch || '·'; };
  } else {
    box.textContent = ch || '·';
  }
  if (now) now.textContent = a ? (a.name + ' · ' + label) : '未登录，请前往「设置 → 账号」登录';
}

function idnRenderList() {
  const box = $('#idnList');
  if (!box) return;
  const rows = [];
  for (const p of (S.idn.providers || [])) {
    const accs = p.accounts || [];
    const cur = p.id === S.idn.current;
    rows.push('<div class="idn-sec' + (cur ? ' on' : '') + '">' + esc(p.label)
      + '<small>' + (accs.length ? accs.length + ' 个账号' : (p.error ? '读取失败' : '未登录')) + '</small></div>');
    if (!accs.length) {
      rows.push('<div class="idn-empty">在「设置 → 账号」里扫码登录</div>');
      continue;
    }
    for (const a of accs) {
      const on = cur && (a.id === (p.activeId || '') || (!p.activeId && accs[0] === a));
      rows.push('<button class="idn-item' + (on ? ' on' : '') + '" data-p="' + esc(p.id)
        + '" data-a="' + esc(a.id) + '">'
        + '<span class="idn-ico" data-ch="' + esc(String(a.name || '?').trim().charAt(0) || '·') + '">'
        + (a.avatarUrl ? '<img alt="" src="' + esc(a.avatarUrl) + '">'
          : esc(String(a.name || '?').trim().charAt(0) || '·')) + '</span>'
        + '<span class="idn-meta"><b>' + esc(a.name) + '</b><small>' + esc(a.sub || '') + '</small></span>'
        + (on ? '<span class="idn-tick">当前</span>' : '') + '</button>');
    }
  }
  box.innerHTML = rows.join('') || '<div class="idn-empty">还没有任何账号</div>';
  box.querySelectorAll('.idn-ico img').forEach(im => {
    im.onerror = () => { im.parentNode.textContent = im.parentNode.dataset.ch || '·'; };
  });
  box.querySelectorAll('.idn-item').forEach(b => {
    b.onclick = () => idnSwitch(b.dataset.p, b.dataset.a);
  });
}

function idnPlace() {
  const pop = $('#idnPop');
  const btn = $('#btnIdn');
  if (!pop || !btn) return;
  const r = btn.getBoundingClientRect();
  pop.style.top = Math.round(r.bottom + 6) + 'px';
  pop.style.right = Math.max(8, Math.round(window.innerWidth - r.right)) + 'px';
}

function idnOpen(on) {
  const pop = $('#idnPop');
  if (!pop) return;
  IDN.open = !!on;
  pop.hidden = !IDN.open;
  if (IDN.open) { idnPlace(); idnLoad(true); }
}

function idnHide() { if (IDN.open) idnOpen(false); }

let identityRevision = 0;
async function idnLoad(force) {
  const revision = ++identityRevision;
  try {
    const r = await window.api.idnGet();
    if (identityRevision !== revision) return;
    if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '读取失败');
    S.idn.current = r.current || '';
    S.idn.providers = r.providers || [];
  } catch (e) {
    if (force) toast('账号信息读取失败：' + ((e && e.message) || e));
    S.idn.providers = S.idn.providers || [];
  }
  window.FavoriteAlbums?.sync();
  idnPaint();
  if (IDN.open) idnRenderList();
}

/* 切过去之后，各音源要做的事不一样：
 *   网易云 → 重拉「我创建的歌单」，否则列表还是上一个人的；
 *   哔哩哔哩 → 清掉收藏夹缓存，下一次读会按新账号拉；
 *   QQ / 酷狗 → 清封面与取流缓存（歌单接口待接上游，如实提示）。 */
async function idnSwitch(provider, accountId) {
  idnHide();
  const row = idnRow(provider);
  const label = row ? row.label : provider;
  let r;
  try { r = await window.api.idnSet(provider, accountId); }
  catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } }; }
  if (!r || !r.ok) {
    toast('切换失败：' + ((r && r.error && r.error.message) || '未知原因'), 3200);
    return;
  }
  if (r.snapshot) { identityRevision++; S.idn.current = r.snapshot.current || provider; S.idn.providers = r.snapshot.providers || []; }
  idnPaint();
  thumbUrl.clear();
  window.PersonalMusic?.accountChanged(provider === 'ne' ? 'net' : provider);
  try { await window.api.accInvalidate(provider); } catch {}

  if (provider === 'ne') {
    S.ne.home = { status: 'idle', err: '', data: null };
    S.ne.coll = null;
    neEnsureHome();
  } else if (provider === 'bil') {
    /* 先把登录态取回来再拉收藏夹：S.bil.status 还没就绪时
     * bilEnsureFavs 会直接按「未登录」返回，收藏夹就永远空着。 */
    await updateBilNote();
    bilFavsReset();
    bilEnsureFavs(true);
  }
  else if (provider === 'qqapp' || provider === 'kugou') {
    upEnsure(provider, true);
  }
  if (PL.view === 'pick') renderPl(); else if ($('#dLib').classList.contains('show')) renderLibrary();
  toast('已切换到 ' + label + (accountId ? '' : '（未登录）'), 2400);
}

function idnInit() {
  const btn = $('#btnIdn');
  if (!btn || !window.api.idnGet) return;
  btn.onclick = (e) => { e.stopPropagation(); idnOpen(!IDN.open); };
  btn.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); idnOpen(true); };
  document.addEventListener('click', (e) => {
    if (!IDN.open) return;
    if (e.target.closest('#idnPop') || e.target.closest('#btnIdn')) return;
    idnHide();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') idnHide(); });
  window.addEventListener('resize', () => { if (IDN.open) idnPlace(); });
  window.api.onIdnChanged ? window.api.onIdnChanged((snap) => {
    if (!snap) return;
    identityRevision++;
    S.idn.current = snap.current || '';
    S.idn.providers = snap.providers || [];
    window.FavoriteAlbums?.sync();
    idnPaint();
    if (IDN.open) idnRenderList();
  }) : null;
  idnLoad(false);
  /* 当前账号是 QQ 音乐 / 酷狗时先预取歌单：等用户打开「选择歌单」再请求，
   * 那一下会看到空列表。失败也不打断启动（面板里会显示原因）。 */
  setTimeout(() => {
    const cur = S.idn.current;
    if (cur === 'qqapp' || cur === 'kugou') upEnsure(cur, false);
  }, 1200);
}

/* ---------------- 参数均衡与设备预设 ---------------- */
let peqView;

function drawPeqCurve() {
  const canvas = $('#peqCurveCanvas');
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!peqView || !w || !h) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const style = getComputedStyle(canvas);
  const width = w - 52;
  const x = hz => 30 + width * Math.log10(hz / 20) / 3;
  const y = db => 10 + (12 - db) * (h - 32) / 24;
  ctx.font = '10px system-ui';
  ctx.fillStyle = style.getPropertyValue('--fg2');
  ctx.strokeStyle = style.getPropertyValue('--border-ctrl');
  ctx.lineWidth = 1 / dpr;
  ctx.textAlign = 'right';
  ctx.beginPath();
  for (const db of [12, 6, 0, -6, -12]) {
    ctx.fillText((db > 0 ? '+' : '') + db, 24, y(db) + 3);
    ctx.moveTo(30, y(db));
    ctx.lineTo(w - 22, y(db));
  }
  ctx.textAlign = 'center';
  for (const hz of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    ctx.fillText(hz >= 1000 ? hz / 1000 + 'k' : hz, x(hz), h - 6);
    ctx.moveTo(x(hz), y(12));
    ctx.lineTo(x(hz), y(-12));
  }
  ctx.stroke();
  const freqs = Array.from({ length: width + 1 }, (_, i) => 20 * 1000 ** (i / width));
  const response = peqCore.sampleFrequencyResponse(peqView.preset, peqView.rate, freqs);
  canvas.onpointermove = event => {
    const i = clamp(Math.round(event.offsetX - 30), 0, width);
    canvas.title = Math.round(freqs[i]) + ' Hz · ' + response[i].toFixed(2) + ' dB';
  };
  ctx.strokeStyle = style.getPropertyValue('--ac');
  ctx.lineWidth = 2;
  ctx.beginPath();
  response.forEach((db, i) => ctx.lineTo(30 + i, y(clamp(db, -12, 12))));
  ctx.stroke();
}

function renderPeqSettings(effective) {
  const cfg = S.settings.peq;
  const { preset, device, fromDeviceMemory } = effective;
  const rate = (S.excl.active ? S.excl.info?.hwRate : rhythm.context?.sampleRate) || 48000;
  const analysis = peqCore.computeHeadroomAnalysis(preset, rate);
  const previous = peqView;
  peqView = { ...effective, analysis, rate };
  $('#swPeq').classList.toggle('on', cfg.enabled);
  $('#swPeq').setAttribute('aria-checked', String(cfg.enabled));
  $('#chkPeqBypassBp').checked = cfg.bypassBitPerfect;
  $('#btnPeqAb').setAttribute('aria-pressed', String(peqCompare));
  $('#btnPeqAb').textContent = peqCompare ? 'A/B 恢复' : 'A/B 旁路';
  $('#btnPeqAb').disabled = !cfg.enabled;
  const builtin = Object.hasOwn(peqCore.BUILTIN_PRESETS, preset.id);
  const select = $('#selPeqPreset');
  const presets = [...Object.values(peqCore.BUILTIN_PRESETS), ...cfg.presets];
  const optionsKey = JSON.stringify(presets.map(p => [p.id, p.name]));
  if (select.dataset.key !== optionsKey) {
    select.replaceChildren(...presets.map(p => new Option(p.name, p.id)));
    select.dataset.key = optionsKey;
  }
  select.value = preset.id;
  $('#btnPeqDelete').disabled = builtin;
  $('#peqName').hidden = builtin;
  if (document.activeElement !== $('#peqName')) $('#peqName').value = preset.name;
  $('#peqDevName').title = device;
  $('#peqDevName').textContent = (fromDeviceMemory ? '已绑定 · ' : '') + device;
  $('#btnPeqUnbindDev').disabled = !fromDeviceMemory;
  $('#btnPeqBindDev').disabled = fromDeviceMemory;
  $('#rngPeqPreamp').value = preset.preamp;
  $('#peqPreampVal').textContent = preset.preamp.toFixed(1) + ' dB';
  $('#peqHeadroom').textContent = analysis.hasClippingRisk
    ? '削波风险 · 超出 ' + analysis.clippingRiskDb.toFixed(1) + ' dB'
    : '预计峰值 ' + (analysis.maxBoostDb + preset.preamp).toFixed(1) + ' dB';
  $('#btnPeqAutoPreamp').hidden = !analysis.hasClippingRisk;
  $('#btnPeqAdd').disabled = preset.bands.length >= 20;
  $('#peqStatus').textContent = !cfg.enabled ? 'PEQ 已关闭' : peqCompare ? 'A/B · 暂时旁路 PEQ'
    : effective.bypassed ? '位完美直通已旁路 PEQ' : 'PEQ 已启用 · ' + effective.activeBands.length + ' 个有效频段';
  if (previous?.preset.bands.length !== preset.bands.length) {
    const header = '<div class="peq-band"><span>开</span><span>类型</span><span>频率 Hz</span><span>增益 dB</span><span>Q</span></div>';
    $('#peqBandList').innerHTML = preset.bands.length ? header + preset.bands.map((b, i) => {
      const number = (key, label, min, max, step) =>
        `<input class="vin" type="number" data-field="${key}" aria-label="${label}" min="${min}" max="${max}" step="${step}" value="${b[key]}">`;
      return `<div class="peq-band" data-band="${i}" role="group" aria-label="频段 ${i + 1}">
        <input type="checkbox" data-field="enabled" aria-label="启用" ${b.enabled ? 'checked' : ''}>
        <select class="vin" data-field="type" aria-label="类型">${['PK', 'LSQ', 'HSQ'].map(t =>
          `<option ${t === b.type ? 'selected' : ''}>${t}</option>`).join('')}</select>
        ${number('freq', '频率', 20, 20000, 1)}
        ${number('gain', '增益', -24, 24, 0.1)}
        ${number('q', '品质因数', 0.1, 20, 0.01)}
        <button class="keychip" aria-label="删除频段">×</button></div>`;
    }).join('') : '';
  } else {
    // 保留输入焦点，避免连续调参时重建整个频段列表。
    for (const row of $$('#peqBandList [data-band]')) {
      const band = preset.bands[row.dataset.band];
      for (const el of row.querySelectorAll('[data-field]')) {
        const value = band[el.dataset.field];
        if (el.type === 'checkbox') el.checked = value;
        else if (el !== document.activeElement) el.value = value;
      }
    }
  }
  drawPeqCurve();
}

function bindPeqSettings() {
  const config = () => S.settings.peq;
  const key = () => peqCore.deviceName(peqView.device);
  function commit() {
    S.settings.peq = peqCore.normalizePeqConfig(config());
    if (typeof syncScenePresets === 'function') syncScenePresets();
    saveSettings();
    syncPeq();
  }
  function choose(id) {
    if (peqView.fromDeviceMemory) config().devicePresets[key()] = id;
    else config().activePresetId = id;
  }
  function addPreset(source) {
    if (config().presets.length >= 24) {
      peqView = null;
      renderPeqSettings(effectivePeq(peqUsesExclusive()));
      $('#peqStatus').textContent = '最多保存 24 个自定义预设，请先删除一个';
      return null;
    }
    const preset = peqCore.normalizePeqPreset({ ...source, id: crypto.randomUUID() });
    config().presets.push(preset);
    choose(preset.id);
    return preset;
  }
  function editPreset(change) {
    const current = peqView.preset;
    const preset = config().presets.find(p => p.id === current.id)
      || addPreset({ ...current, name: current.name + ' 副本' });
    if (!preset) return;
    change(preset);
    commit();
  }
  $('#swPeq').onclick = () => {
    peqCompare = false;
    config().enabled = !config().enabled;
    commit();
  };
  $('#chkPeqBypassBp').onchange = e => { config().bypassBitPerfect = e.target.checked; commit(); };
  $('#btnPeqAb').onclick = () => { peqCompare = !peqCompare; syncPeq(); };
  $('#selPeqPreset').onchange = e => { choose(e.target.value); commit(); };
  $('#btnPeqNew').onclick = () => {
    if (!addPreset({ name: '自定义 ' + (config().presets.length + 1) })) return;
    commit();
    $('#peqName').select();
  };
  $('#peqName').onchange = e => editPreset(p => { p.name = e.target.value; });
  $('#btnPeqDelete').onclick = () => {
    config().presets = config().presets.filter(p => p.id !== peqView.preset.id);
    commit();
  };
  $('#btnPeqBindDev').onclick = () => {
    const map = config().devicePresets;
    if (Object.keys(map).length >= 64) {
      $('#peqStatus').textContent = '最多绑定 64 个设备';
      return;
    }
    config().devicePresets = { ...map, [key()]: peqView.preset.id };
    commit();
  };
  $('#btnPeqUnbindDev').onclick = () => { delete config().devicePresets[key()]; commit(); };
  $('#rngPeqPreamp').oninput = e => editPreset(p => { p.preamp = Number(e.target.value); });
  $('#btnPeqAutoPreamp').onclick = () => editPreset(p => { p.preamp = peqView.analysis.recommendedPreampDb; });
  $('#btnPeqAdd').onclick = () => editPreset(p => {
    p.bands.push({ enabled: true, type: 'PK', freq: 1000, gain: 0, q: 1 });
  });
  $('#peqBandList').onclick = e => {
    if (e.target.matches('button')) editPreset(p => p.bands.splice(+e.target.parentElement.dataset.band, 1));
  };
  $('#peqBandList').oninput = e => {
    const el = e.target;
    if (el.type !== 'number' || !Number.isFinite(el.valueAsNumber) || el.validity.rangeOverflow || el.validity.rangeUnderflow) return;
    editPreset(p => { p.bands[el.parentElement.dataset.band][el.dataset.field] = el.valueAsNumber; });
  };
  $('#peqBandList').onchange = e => {
    const el = e.target, field = el.dataset.field, i = +el.parentElement.dataset.band;
    if (el.type === 'number') {
      el.value = Number.isFinite(el.valueAsNumber) ? clamp(el.valueAsNumber, +el.min, +el.max) : peqView.preset.bands[i][field];
    }
    const value = field === 'enabled' ? el.checked : field === 'type' ? el.value : el.valueAsNumber;
    if (value !== peqView.preset.bands[i][field]) editPreset(p => { p.bands[i][field] = value; });
  };
  $('#btnPeqImport').onclick = async () => {
    try {
      const file = await window.api.importPeqFile();
      if (file.canceled) return;
      if (!file.ok) throw new Error(file.error);
      const parsed = peqCore.parseAutoEqText(file.text, file.name);
      if (!parsed.ok) throw new Error(parsed.error);
      if (!addPreset(parsed.preset)) return;
      commit();
      $('#peqStatus').textContent = ['已导入 ' + parsed.preset.name, ...parsed.warnings.slice(0, 3)].join(' · ');
    } catch (error) { $('#peqStatus').textContent = '导入失败 · ' + error.message; }
  };
  $('#btnPeqExport').onclick = async () => {
    try {
      const result = await window.api.exportPeqFile(peqView.preset);
      if (!result.canceled) $('#peqStatus').textContent = result.ok ? '已导出 AutoEQ' : result.error;
    } catch (error) { $('#peqStatus').textContent = '导出失败 · ' + error.message; }
  };
  renderPeqSettings(effectivePeq(S.settings.usbExclusive));
  let curveFrame = 0;
  new ResizeObserver(() => {
    if (curveFrame) return;
    curveFrame = requestAnimationFrame(() => { curveFrame = 0; drawPeqCurve(); });
  }).observe($('#peqCurveCanvas'));
}

function bindPrivateSources() {
  const api = window.api;
  if (!api.privStatus) return;
  const auth = $('#wdAuthType');
  function authFields() {
    $('#wdUsername').hidden = auth.value !== 'basic';
    $('#wdPassword').hidden = auth.value === 'anonymous';
    $('#wdPassword').placeholder = auth.value === 'bearer' ? '访问令牌' : '密码';
    $('#wdPassword').value = '';
  }
  auth.onchange = authFields;
  function paint(status, scope = '') {
    privateStatus = status;
    window.FavoriteAlbums?.sync();
    const { navidrome: n, webdav: w } = status;
    const chip = $('[data-qsrc="private"]');
    chip.hidden = !n.configured && !w.configured;
    if (scope !== 'wd') {
      $('#ndServerUrl').value = n.serverUrl;
      $('#ndUsername').value = n.username;
      $('#ndPassword').value = '';
      $('#ndStatus').textContent = n.enabled ? '已保存 · ' + n.serverVersion : n.configured ? '系统加密不可用' : '未连接';
    }
    if (scope !== 'nd') {
      $('#wdServerUrl').value = w.serverUrl;
      $('#wdRootPath').value = w.rootPath;
      $('#wdUsername').value = w.username;
      auth.value = w.authType;
      authFields();
      $('#wdStatus').textContent = w.enabled ? '已保存 · ' + w.trackCount + ' 首' : w.configured ? '系统加密不可用' : '未连接';
    }
    if (scope !== 'wd') $('#btnNdClear').disabled = !n.configured;
    if (scope !== 'nd') {
      $('#btnWdClear').disabled = !w.configured;
      $('#btnWdScan').disabled = !w.enabled;
    }
    if (S.srcMode === 'private') setSource(chip.hidden ? 'local' : 'private');
  }
  function bind(id, scope, action) {
    $(id).onclick = async () => {
      const buttons = $$('#' + scope + 'Card button');
      const status = $('#' + scope + 'Status');
      const before = buttons.map(button => button.disabled);
      buttons.forEach(button => { button.disabled = true; });
      status.textContent = id === '#btnWdScan' ? '正在扫描…' : '正在处理…';
      try {
        const result = await action();
        buttons.forEach(button => { button.disabled = false; });
        paint(result, scope);
      } catch (err) {
        buttons.forEach((button, i) => { button.disabled = before[i]; });
        status.textContent = err.message.split('Error: ').pop();
      } finally {
        $('#' + scope + 'Password').value = '';
      }
    };
  }
  bind('#btnNdSave', 'nd', () => api.privSaveNavidrome({
    serverUrl: $('#ndServerUrl').value.trim(), username: $('#ndUsername').value.trim(), password: $('#ndPassword').value
  }));
  bind('#btnNdClear', 'nd', () => api.privClearNavidrome());
  bind('#btnWdSave', 'wd', () => api.privSaveWebDav({
    serverUrl: $('#wdServerUrl').value.trim(), rootPath: $('#wdRootPath').value.trim() || '/',
    authType: auth.value, username: auth.value === 'basic' ? $('#wdUsername').value.trim() : '',
    password: auth.value === 'basic' ? $('#wdPassword').value : '',
    token: auth.value === 'bearer' ? $('#wdPassword').value : ''
  }));
  bind('#btnWdClear', 'wd', () => api.privClearWebDav());
  bind('#btnWdScan', 'wd', async () => {
    await api.privWebDavScan();
    return api.privStatus();
  });
  api.privStatus().then(status => paint(status)).catch(() => toast('读取私有曲库配置失败'));
}

let refreshLanStream;
function bindLanStream() {
  const api = window.api;
  if (!api.onLanStreamCommand) return;
  api.onLanStreamCommand(lanRequest);
  const hosts = $('#selLanStreamHost'), state = $('#lanStreamState');
  const toggle = $('#btnLanStreamToggle'), rotate = $('#btnLanStreamRotate');
  const offline = $('#lanOfflineAllowed');
  const rate = $('#selLanRate'), share = $('#lanSharePlaylists');
  const transferOptions = () => ({ rateMiB: Number(rate.value), sharePlaylists: offline.checked && share.checked });
  function renderTransfer(status) {
    const task = status.transfer;
    $('#lanSaveTask').hidden = !task;
    if (!task) return;
    const progress = $('#lanSaveProgress');
    progress.max = task.size;
    progress.value = task.done;
    $('#lanSaveTitle').textContent = task.device + ' · ' + task.title;
    const phase = task.phase === 'verify' ? '正在校验' : '正在发送';
    const limit = task.phase === 'send' && task.rateMiB ? ' · 限速 ' + task.rateMiB + ' MiB/s' : '';
    $('#lanSaveDetail').textContent = phase + ' · ' + (task.done / 1048576).toFixed(1)
      + ' / ' + (task.size / 1048576).toFixed(1) + ' MiB' + limit;
  }
  const secure = $('#lanSecure');
  const devices = $('#lanTrustedDevices');
  const review = createCollectionReview(api);
  let deviceSnapshot = '';
  let undoColors;
  const colorFields = ['preset', 'accentMode', 'customBase', 'customPanel', 'accentColor'];
  const colorPrefs = () => Object.fromEntries(colorFields.map(k => [k, S.settings.customTheme[k]]));
  const currentColors = () => resolveThemeTokens(S.settings.customTheme, {
    resolvedMode: document.body.dataset.theme, coverAccent: S.coverAccent
  });
  function commitColors(fields) {
    S.settings.customTheme = normalizeCustomTheme({ ...S.settings.customTheme, ...fields });
    applyTheme();
    saveSettings();
  }
  function colorButton(text, action) {
    const b = document.createElement('button');
    b.className = 'ghost';
    b.textContent = text;
    b.onclick = action;
    return b;
  }
  function previewColors({ id, colors }) {
    const modal = document.createElement('dialog');
    modal.className = 'share-dialog';
    modal.setAttribute('aria-label', '比较配色');
    const cards = document.createElement('div');
    cards.className = 'shared-colors';
    const prefs = { preset:'custom', accentMode:'fixed', customBase:colors.base,
      customPanel:colors.panel, accentColor:colors.accent };
    for (const [name, theme] of [['当前', currentColors()], ['收到的配色', resolveThemeTokens(prefs)]]) {
      const card = document.createElement('div');
      card.textContent = name;
      card.style.background = theme.base;
      card.style.color = theme.fg;
      const sample = document.createElement('span');
      sample.textContent = '正在播放';
      sample.style.background = theme.panel;
      sample.style.borderLeft = '6px solid ' + theme.accent;
      card.append(sample);
      cards.append(card);
    }
    const finish = apply => refresh(async () => {
      const next = await api.lanStreamTheme({ id, action:'consume', ticket:colors.ticket });
      if (apply && modal.open) {
        undoColors = colorPrefs();
        commitColors(prefs);
      }
      modal.close();
      return next;
    });
    modal.append(cards, colorButton('拒绝', () => finish(false)), colorButton('应用配色', () => finish(true)));
    modal.onclose = () => modal.remove();
    document.body.append(modal);
    modal.showModal();
  }
  function renderDevices(status) {
    const snapshot = JSON.stringify([status.secure, status.trustedDevices, status.pairUrl, status.expired, status.allowOffline]);
    if (snapshot === deviceSnapshot) return;
    deviceSnapshot = snapshot;
    devices.replaceChildren();
    review.reconcile(status);
    if (undoColors) devices.append(colorButton('撤销应用配色', e => {
      commitColors(undoColors);
      undoColors = null;
      e.currentTarget.remove();
    }));
    $('#lanStreamQr').hidden = !status.qrSvg;
    $('#lanStreamQr').innerHTML = status.qrSvg;
    const manual = $('#lanPairManual');
    if ($('#lanStreamUrl').textContent !== status.pairUrl) manual.open = false;
    manual.hidden = !status.pairUrl;
    $('#lanStreamUrl').textContent = status.pairUrl || '';
    $('#lanPairHint').textContent = status.expired ? '配对码已过期，请刷新。'
      : status.pairUrl ? (status.secure ? '用手机扫码配对，配对码 2 分钟内有效。' : '用手机扫码临时连接。')
      : status.secure ? '已配对。添加其他手机请刷新配对码。' : '';
    for (const device of status.trustedDevices || []) {
      const row = document.createElement('div');
      row.className = 'trusted-device';
      const meta = document.createElement('div');
      meta.className = 'device-info';
      const label = document.createElement('strong');
      label.textContent = device.name;
      const pairedAt = document.createElement('small');
      pairedAt.textContent = '配对时间 ' + new Date(device.savedAt).toLocaleString();
      meta.append(label, pairedAt);
      const actions = document.createElement('div');
      actions.className = 'device-actions';
      actions.setAttribute('role', 'group');
      actions.setAttribute('aria-label', device.name + '的权限和同步');
      const button = document.createElement('button');
      button.className = 'ghost';
      button.textContent = '撤销授权';
      button.onclick = () => {
        const warning = document.createElement('small');
        warning.textContent = '撤销后需要重新配对。手机上已保存的音乐会保留。';
        const cancel = document.createElement('button');
        cancel.className = 'ghost';
        cancel.textContent = '取消';
        const confirm = document.createElement('button');
        confirm.className = 'ghost';
        confirm.textContent = '确认撤销';
        confirm.onclick = () => refresh(() => api.lanStreamRevoke(device.id));
        const previous = [...actions.children];
        cancel.onclick = () => { actions.replaceChildren(...previous); button.focus(); };
        actions.replaceChildren(warning, cancel, confirm);
        cancel.focus();
      };
      const permission = document.createElement('button');
      permission.className = 'ghost';
      permission.disabled = !status.allowOffline;
      permission.textContent = !status.allowOffline ? '保存已关闭' : device.offline ? '禁止保存' : '允许保存';
      permission.onclick = () => refresh(() => api.lanStreamAllowDevice({ id: device.id, enabled: !device.offline }));
      actions.append(permission);
      if (status.allowCollection) review.actions(device, actions, meta);
      actions.append(colorButton('发送配色', () => refresh(async () => {
        const { base, panel, accent } = currentColors();
        const next = await api.lanStreamTheme({ id:device.id, action:'send', base, panel, accent });
        toast('请在手机上于 5 分钟内接收配色（需 v2.9.4 或更高版本）');
        return next;
      })));
      if (device.colors) actions.append(colorButton('预览配色', () => previewColors(device)));
      actions.append(button);
      row.append(meta, actions);
      devices.append(row);
    }
  }
  let running = false, busy = false;
  async function refresh(action) {
    if (busy) return;
    busy = true;
    rate.disabled = share.disabled = offline.disabled = toggle.disabled = rotate.disabled = true;
    try {
      const status = await (action ? action() : api.lanStreamStatus());
      running = status.running;
      if (running || offline.dataset.running === 'true') offline.checked = running && !!status.allowOffline;
      offline.dataset.running = String(running);
      $('#lanSaveOptions').hidden = !offline.checked;
      if (running) rate.value = String(status.rateMiB || 0);
      if (running || !offline.checked) share.checked = !!status.sharePlaylists;
      renderTransfer(status);
      $('#lanCollectionAllowed').disabled = running;
      if (running) $('#lanCollectionAllowed').checked = !!status.allowCollection;
      $('#lanStatsAllowed').disabled = running;
      if (running) $('#lanStatsAllowed').checked = !!status.allowStats;
      $('#lanStatsAllowed').closest('label').title = running ? '停止服务后可修改' : '';
      toggle.textContent = running ? '停止服务' : '开启服务';
      $('#lanStreamPair').hidden = !running;
      secure.disabled = running;
      if (running) secure.checked = !!status.secure;
      renderDevices(status);
      const preferred = status.host || hosts.value;
      const interfaces = await api.lanStreamInterfaces();
      hosts.replaceChildren(...interfaces.map(i => new Option(i.name + ' · ' + i.address, i.address)));
      if (interfaces.some(i => i.address === preferred)) hosts.value = preferred;
      hosts.disabled = running || !interfaces.length;
      state.textContent = running ? '运行中 · ' + status.trackCount + ' 首' : interfaces.length ? '已停止' : '未检测到局域网网卡';
    } catch (err) {
      state.textContent = err.message.split('Error: ').pop();
    } finally {
      busy = false;
      toggle.disabled = !running && !hosts.value;
      rotate.disabled = !running;
      rate.disabled = share.disabled = offline.disabled = false;
    }
  }
  offline.onchange = () => {
    if (!running) {
      $('#lanSaveOptions').hidden = !offline.checked;
      if (!offline.checked) share.checked = false;
      return;
    }
    const wanted = offline.checked;
    refresh(async () => {
      try { return await api.lanStreamSetOffline(wanted); }
      catch (err) { offline.checked = !wanted; throw err; }
    });
  };
  rate.onchange = share.onchange = () => {
    if (running) refresh(() => api.lanStreamSetTransfer(transferOptions()));
  };
  toggle.onclick = () => refresh(() => running ? api.lanStreamStop() : api.lanStreamStart({ host: hosts.value, secure: secure.checked, allowOffline: offline.checked, ...transferOptions(), allowStats: $('#lanStatsAllowed').checked, allowCollection: $('#lanCollectionAllowed').checked }));
  rotate.onclick = () => refresh(() => api.lanStreamRegenerate());
  setInterval(async () => {
    if (!running || busy || document.hidden || !state.getClientRects().length) return;
    const previous = deviceSnapshot;
    const status = await api.lanStreamStatus().catch(() => null);
    if (status?.running && !busy && previous === deviceSnapshot) {
      renderDevices(status);
      renderTransfer(status);
    }
  }, 1000);
  refreshLanStream = () => refresh();
  refreshLanStream();
}
