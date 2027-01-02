'use strict';

/* ------------------------------------------------------------------ 输出设备 */
let deviceRequest = 0;
async function loadDevices() {
  const request = ++deviceRequest;
  // 独占失败时可能回退混音，保留共享端点名称供设备预设匹配。
  let outputs = [];
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    outputs = all.filter(d => d.kind === 'audiooutput');
  } catch {}
  if (request !== deviceRequest) return;
  S.devices = outputs;
  if (S.settings && S.settings.usbExclusive && window.api && window.api.exclDevices) {
    let res = null;
    try { res = await window.api.exclDevices(); } catch { res = null; }
    if (request !== deviceRequest) return;
    const devs = (res && res.ok && Array.isArray(res.devices)) ? res.devices : [];
    S.excl.devices = devs;
    const list = $('#devList');
    let curId = S.settings.exclusiveDeviceId || '';
    if (!curId && devs.length) {
      const def = devs.find(d => d.isUsb) || devs.find(d => d.isDefault) || devs[0];
      curId = def ? def.id : '';
    }
    if (!devs.length) {
      list.innerHTML = '<div class="pop-row"><span>未发现 WASAPI 输出设备</span></div>';
    } else {
      list.innerHTML = devs.map((d) => {
        const badges = (d.isUsb ? '<span class="dev-tag">USB</span>' : '')
          + (d.isDefault ? '<span class="dev-tag">默认</span>' : '');
        const on = d.id === curId;
        return `<div class="pop-row" data-id="${esc(d.id)}" data-name="${esc(d.name)}"><span>${esc(d.name)}${badges}</span><span>${on ? '✓' : ''}</span></div>`;
      }).join('');
      $$('#devList .pop-row').forEach(el => {
        el.onclick = async () => {
          const id = el.dataset.id || '';
          const name = el.dataset.name || '系统默认';
          cancelOutputRecovery();
          S.settings.exclusiveDeviceId = id;
          S.excl.deviceName = name;
          saveSettings();
          $('#setDev').textContent = name;
          toast('独占输出目标：' + name);
          await loadDevices();
          closePops();
          const cur = curTrack();
          if (cur && S.i >= 0 && isExclEligible(cur)) {
            const wasPlaying = !pbPaused();
            const at = pbTime();
            await playAt(S.i, { autoplay: wasPlaying, seekTo: at });
          }
        };
      });
    }
    const devNote = $('#devNote');
    devNote.textContent = devs.length
      ? 'USB 独占模式直接枚举 Windows WASAPI 硬件端点，按曲目原生采样率直通；独占期间其他应用无法通过该设备发声。'
      : '未发现可用的 WASAPI 音频端点。';
    devNote.hidden = !devNote.textContent;
    const curDev = devs.find(d => d.id === curId) || devs.find(d => d.isDefault);
    S.excl.deviceName = curDev ? curDev.name : '默认音频端点';
    $('#setDev').textContent = S.excl.deviceName;
    restoreDeviceScene(S.excl.deviceName, curDev?.isUsb);
    syncPeq();
    return;
  }

  const list = $('#devList');
  if (!S.devices.length) {
    list.innerHTML = '<div class="pop-row"><span>未发现输出设备</span></div>';
  } else {
    list.innerHTML = S.devices.map((d, i) =>
      `<div class="pop-row" data-id="${esc(d.deviceId)}"><span>${esc(d.label || '输出设备 ' + (i + 1))}</span><span>${d.deviceId === (S.settings.sinkId || '') ? '✓' : ''}</span></div>`
    ).join('');
    $$('#devList .pop-row').forEach(el => {
      el.onclick = async () => {
        const id = el.dataset.id;
        try {
          cancelCrossfade();
          const output = S.devices.find(d => d.deviceId === id);
          protectNewOutput(output?.label);
          if (rhythm.context) await rhythm.context.setSinkId(id || '');
          else await audio.setSinkId(id || '');
          S.settings.sinkId = id;
          syncPeq();
          saveSettings();
          $('#setDev').textContent = el.firstChild.textContent;
          toast('已切换到 ' + el.firstChild.textContent);
          loadDevices();
          closePops();
        } catch (e) { toast('切换失败：' + e.message); }
      };
    });
  }
  const devNote = $('#devNote');
  devNote.textContent = S.devices.length ? '' : '系统未暴露输出设备。';
  devNote.hidden = !devNote.textContent;
  const cur = S.devices.find(d => d.deviceId === S.settings.sinkId);
  if (!cur && S.settings.sinkId && outputs.length) {
    S.settings.sinkId = '';
    await (rhythm.context || audio).setSinkId('').catch(() => {});
    saveSettings();
  }
  $('#setDev').textContent = cur ? cur.label : '系统默认';
  restoreDeviceScene(peqDeviceName(false));
  syncPeq();
}

async function toggleUsbExclusive(want) {
  cancelOutputRecovery();
  const on = !!want;
  if (on && window.api && window.api.exclStatus) {
    const st = await window.api.exclStatus().catch(() => null);
    if (!st || !st.available) {
      toast('未找到 WASAPI 独占音频引擎，无法开启 USB 独占');
      S.settings.usbExclusive = false;
      syncToggles();
      return;
    }
    if (!S.settings.exclusiveDeviceId && window.api.exclDevices) {
      const dr = await window.api.exclDevices().catch(() => null);
      const devs = (dr && dr.ok && Array.isArray(dr.devices)) ? dr.devices : [];
      const pick = devs.find(d => d.isUsb) || devs.find(d => d.isDefault) || devs[0];
      if (pick) S.settings.exclusiveDeviceId = pick.id;
    }
  }
  S.settings.usbExclusive = on;
  syncToggles();
  saveSettings();
  await loadDevices();

  // 倍速下保持当前混音播放，避免修改偏好时重载曲目、打断复读。
  if (window.Practice?.altered()) {
    renderFmtPopover();
    toast(on ? '恢复原速后将尝试使用 USB 独占' : '已关闭 USB 独占');
    return;
  }
  const cur = curTrack();
  if (cur && S.i >= 0 && isExclEligible(cur)) {
    const wasPlaying = !pbPaused();
    const at = pbTime();
    await playAt(S.i, { autoplay: wasPlaying, seekTo: at });
  } else if (!on) {
    deactivateExclusive(true);
  }
  renderFmtPopover();
  toast(on ? '已开启 USB 独占（本地与在线音源直通）' : '已关闭 USB 独占，恢复系统混音');
}

/* ------------------------------------------------------------------ 弹层 */
function closePops() {
  finishLyricMatch();
  closePlaylistPicker();
  closeFmtFallback();
  $$('.pop').forEach(p => {
    p.classList.remove('show');
    if (popRO) popRO.unobserve(p);
  });
  // 播放列表入口的高亮与内部页签跟着一起复位：下次打开总是从列表页开始
  const btn = $('#btnPl');
  if (btn) btn.classList.remove('open');
  PL.view = 'list';
  PL.ask = null;
}

/* 弹层尺寸不是常量：字体加载完成后文字会变宽，内容超高又多出一条滚动条。
 * 只在打开那一刻算一次位置，就会出现「右边贴着窗口」或者「底部出屏」。
 * 所以用 ResizeObserver 盯住面板本身，尺寸一变就重新贴边。 */
let popRO = null;

function placePop(pop) {
  const anchor = pop._anchor;
  if (!anchor || !pop.classList.contains('show')) return;
  if (typeof pop._place === 'function') { pop._place(pop, anchor); return; }   // 自定义贴边（播放列表）
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  /* 用 clientWidth/Height 而不是 innerWidth/Height：后者含页面纵向滚动条的宽度，
   * 面板会正好压在滚动条下面（最右边 12px 被吃掉，看着像被窗口切掉了）。 */
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  const left = clamp(r.left + r.width / 2 - w / 2, 12, Math.max(12, vw - w - 12));

  let top = r.top - h - 10;
  if (top < 70) top = r.bottom + 10;          // 上面放不下就翻到下方
  // 面板比窗口还高时，上面两步都会把 top 推到屏幕外；这里再夹一次，
  // 配合 .pop 的 max-height + overflow，窗口再小也能完整看到面板内容。
  top = clamp(top, 12, Math.max(12, vh - h - 12));

  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
}

/* 播放列表的贴边规则和其它弹层不同：左对齐到入口按钮，底边压在整个控制栏之上，
 * 这样面板再长也不会盖住播放键与进度条（歌词区是临时被盖一下，点条目就关）。 */
function placePl(pop, anchor) {
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  const ctrl = $('.ctrl');
  const footTop = (ctrl ? ctrl.getBoundingClientRect().top : r.top) - 12;
  pop.style.left = clamp(r.left, 12, Math.max(12, vw - w - 12)) + 'px';
  pop.style.top = clamp(footTop - h, 12, Math.max(12, vh - h - 12)) + 'px';
}

function openPop(pop, anchor) {
  const wasOpen = pop.classList.contains('show');
  closePops();
  if (wasOpen) return;
  pop.classList.add('show');
  pop._anchor = anchor;
  placePop(pop);                              // 先摆一次，再交给 ResizeObserver 兜后续尺寸变化
  if (!popRO) {
    /* 回调里直接改 left/top 会触发下一轮布局，Chromium 会报
     * 「ResizeObserver loop completed with undelivered notifications」——
     * 挪到下一帧改就绕开了这个自反馈。 */
    popRO = new ResizeObserver(list => {
      for (const e of list) {
        const p = e.target;
        if (p._raf) continue;
        p._raf = requestAnimationFrame(() => { p._raf = 0; placePop(p); });
      }
    });
  }
  popRO.observe(pop);
}
// 固定偏好与实际布局分开。左侧 424 像素加 16 像素边距，右侧至少保留 860 像素。
let libraryPinned = false, libraryDocked = false;
function updateLibraryDock() {
  const lib = $('#dLib'), pin = $('#pinLibrary');
  const wide = window.innerWidth >= 1300;
  const dock = libraryPinned && wide && !isFs;
  pin.setAttribute('aria-pressed', String(libraryPinned));
  pin.querySelector('span').textContent = libraryPinned ? '取消固定' : '固定曲库';
  pin.title = wide ? pin.textContent.trim() : '窗口宽度达到 1300 像素时并排显示';
  if (dock === libraryDocked) return;
  libraryDocked = dock;
  document.body.classList.toggle('library-docked', dock);
  const settingsOpen = $('#dSet').classList.contains('show');
  // 从专辑返回或正在键盘操作时保持抽屉可见，避免焦点落在隐藏行上。
  const keepOpen = dock || (!settingsOpen && (lib.contains(document.activeElement) ||
    $('#artistPanel').open || !!$('#q').value.trim()));
  lib.classList.toggle('show', keepOpen);
  $('#scrim').classList.toggle('show', settingsOpen || (!dock && keepOpen));
  const close = lib.querySelector('[data-close]');
  close.title = dock ? '收起并取消固定' : '关闭曲库';
  close.setAttribute('aria-label', close.title);
  requestAnimationFrame(() => {
    measureScrub();
    sizeRhythmCanvas();
    lockLyricMotion();
    if (libVirt.active) renderLibVirtRows();
  });
}
function setLibraryPin(value) {
  libraryPinned = value;
  try { localStorage.setItem('library.pinned', String(value)); }
  catch { toast('本次固定偏好未能保存'); }
  updateLibraryDock();
  if (value && !libraryDocked) toast('已记住固定偏好，窗口加宽后自动并排');
}
function closeDrawers() {
  cancelKeyRecording();
  closePlaylistPicker();
  const restoreSettingsFocus = $('#dSet').contains(document.activeElement);
  $$('.drawer').forEach(d => {
    if (!libraryDocked || d.id !== 'dLib') d.classList.remove('show');
  });
  $('#scrim').classList.remove('show');
  qrStop();                       // 抽屉一关就不再轮询，别让请求在后台空转
  if (restoreSettingsFocus) $('#btnSet').focus();
}
function showSettingsPane(secId) {
  const panes = $$('#popSet .set-pane');
  const target = panes.find(pane => pane.dataset.pane === secId);
  if (!target) return false;
  if (secId === 'secLink' && typeof refreshLanStream === 'function') refreshLanStream();
  if (secId === 'secCache') {
    if (typeof refreshStatsStorageSummary === 'function') refreshStatsStorageSummary();
  }
  if (secId !== 'secPlay') cancelKeyRecording();
  const focusedNav = $('#setNav button:focus');
  if (focusedNav && focusedNav.dataset.sec !== secId) focusedNav.blur();
  for (const pane of panes) pane.classList.toggle('active', pane === target);
  for (const button of $$('#setNav button[data-sec]')) {
    const active = button.dataset.sec === secId;
    button.classList.toggle('on', active);
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  $('#setBody').scrollTop = 0;
  return true;
}
function openDrawer(el, settingsPane) {
  closeDrawers();
  if (libraryDocked && el.id === 'dLib') {
    $('#q').focus({ preventScroll:true });
    return;
  }
  el.classList.add('show');
  $('#scrim').classList.add('show');
  if (el.id === 'dLib') {
    renderLibrary();
    if (S.srcMode === 'net') neEnsureHome();     // 抽屉一开就先把歌单准备好，别等看到空白再加载
    setTimeout(() => $('#q').focus(), 120);
  }
  // 设置重新打开时，如果二维码面板还开着就换一张新码：旧 key 很可能已经过期
  else if (el.id === 'dSet') {
    if (settingsPane) showSettingsPane(settingsPane);
    if (!$('#popSet .set-pane.active')) showSettingsPane('secTheme');
    $('#setNav .on').focus();
    if (qrShown()) setTimeout(qrStart, 60);
    /* 重启后是「先恢复凭证、后补验」：这一段回来时设置面板往往已经画过了，
     * 所以打开面板就再取一次状态，否则会一直显示上一次的「未登录」。 */
    updateBilNote();
    if (S.srcMode === 'bil') bilEnsureFavs();
    /* 播放账号（QQ 音乐 App / 酷狗）：面板是懒挂载的，第一次打开设置才建卡片 */
    if (window.AccountPanel) window.AccountPanel.mount($('#accCards'));
    cacheRefresh().catch(() => {});
  }
}

/* ------------------------------------------------------------------ 设置 */
/* 读不到设置（磁盘只读 / IPC 异常）时的兜底：界面必须能开，不能因为一份配置白屏 */
const FALLBACK_SETTINGS = {
  rgTargetLufs: -18, crossfadeSec: 0, fadeOnPause: true, crossfadeSameAlbumGapless: true,
  deviceProfilesEnabled: true, deviceSafeVolumeCap: true, deviceSafeVolumeMax: 0.45, deviceProfiles: {},
  theme: 'auto', glassStyle: 'frosted', volume: 0.78, sinkId: '', muted: false,
  lat: 31.2304, lon: 121.4737, city: '上海', globalKeys: true, quality: 'exhigh',
  lyricTrans: true, autoCheckUpdate: true, playlist: [], playMode: 'seq', playPos: null,
  bilAutoLyric: true, bilLyricBindings: {}, lyricBindings: {},
  usbExclusive: false, exclusiveDeviceId: '', gapless: false,
  peq: peqCore?.DEFAULT_PEQ_CONFIG,
  replayGain: 'off', rgPreamp: 0, rgBypassBitPerfect: true, watchDirs: [], autoSyncDirs: true, autoSourceFallback: false, backupIncludeStats: true
};

let saveTimer = null;
function saveSettings() {
  if (backupState.importing) { backupState.settingsDeferred = true; return; }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    window.api.setSettings(window.PersonalMusic?.settings() ?? S.settings);
  }, 200);
}
/* 关窗口时把防抖窗口里还没落盘的那一笔补上 */
function flushSettings() {
  clearTimeout(saveTimer);
  sampleCurrentPlaybackHistory();
  if (typeof finishStatsSession === 'function') finishStatsSession(true);
  clearTimeout(listsSaveTimer);
  if (S.listsDirty && !backupState.importing) {
    try { if (window.api.setUserListsSync(userListsSnapshot())) S.listsDirty = false; } catch {}
  }
  if (!backupState.importing) {
    try { window.api.setSettingsSync(window.PersonalMusic?.settings() ?? S.settings); } catch {}
  }
  if (S.libDirty) {
    S.libDirty = false;
    try { window.api.setLibrarySync(S.tracks.map(stripHeavy)); } catch {}
  }
}

const keyNames = {
  control: 'Ctrl', left: '←', right: '→', up: '↑', down: '↓', space: '空格'
};
const acceleratorKeys = {
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
  ' ': 'Space', '+': 'Plus', AudioVolumeUp: 'VolumeUp', AudioVolumeDown: 'VolumeDown',
  AudioVolumeMute: 'VolumeMute', MediaPlayPause: 'MediaPlayPause', MediaStop: 'MediaStop',
  MediaTrackNext: 'MediaNextTrack', MediaTrackPrevious: 'MediaPreviousTrack',
  MediaNextTrack: 'MediaNextTrack', MediaPreviousTrack: 'MediaPreviousTrack'
};
const modifierKeys = new Set(['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS', 'Super']);
const formatKey = accel => accel
  ? accel.split('+').map(part => keyNames[part.toLowerCase()] || part).join(' + ') : '未设置';
let recordingKey = '';
let capturedKey = '';
let registeringKeys = false;

function renderKeySettings() {
  for (const chip of $$('.keychip[data-key-id]')) {
    const id = chip.dataset.keyId;
    const recording = id === recordingKey;
    chip.classList.toggle('recording', recording);
    chip.setAttribute('aria-pressed', String(recording));
    chip.textContent = recording ? '按下快捷键 · Esc 取消' : formatKey(S.settings.keyMap[id]);
  }
}

function setKeyStatus(text, error = false) {
  const status = $('#keyState');
  status.textContent = text;
  status.classList.toggle('err', error);
}

async function requestKeyRegistration(keyMap) {
  if (!S.settings.globalKeys) {
    await window.api.clearKeys();
    return { total: 0, failed: [] };
  }
  const list = Object.entries(keyMap).filter(([, accel]) => accel).map(([id, accel]) => ({ id, accel }));
  return window.api.registerKeys(list, true);
}

async function registerGlobalKeys(keyMap = S.settings.keyMap, changedId = '') {
  if (registeringKeys) return;
  const oldMap = S.settings.keyMap;
  const oldGlobal = S.settings.globalKeys;
  registeringKeys = true;
  setKeyStatus('正在注册');
  try {
    let result = await requestKeyRegistration(keyMap);
    if (S.settings.globalKeys !== oldGlobal
        || Object.keys(oldMap).some(id => S.settings.keyMap[id] !== oldMap[id])) return;
    const rejected = result.failed.find(item => item.id === changedId);
    if (rejected) {
      result = await requestKeyRegistration(oldMap);
      toast(`无法注册 ${formatKey(rejected.accel)}，可能已被系统或其他软件占用`);
    } else if (keyMap !== oldMap) {
      S.settings.keyMap = keyMap;
      saveSettings();
    }
    const failed = result.failed;
    if (!S.settings.globalKeys) setKeyStatus('已关闭');
    else if (!result.total) setKeyStatus('未设置');
    else if (!failed.length) setKeyStatus('已注册');
    else {
      setKeyStatus(`${failed.length} 个键位注册失败`, true);
      if (!rejected) toast('快捷键不可用：' + failed.map(item => formatKey(item.accel)).join('、') + '。请在播放设置中更换。');
    }
  } catch {
    if (keyMap !== oldMap) {
      try { await requestKeyRegistration(oldMap); } catch {}
    }
    setKeyStatus('注册失败', true);
    toast('暂时无法注册快捷键');
  } finally {
    registeringKeys = false;
    renderKeySettings();
  }
}

function cancelKeyRecording() {
  if (!recordingKey) return;
  recordingKey = '';
  renderKeySettings();
  void registerGlobalKeys();
}

function keyEventAccelerator(e, modifiers) {
  const key = e.key;
  const main = (Object.hasOwn(acceleratorKeys, key) ? acceleratorKeys[key] : '')
    || (/^[a-z\d]$/i.test(key) ? key.toUpperCase() : '')
    || (/^Digit\d$/.test(e.code) ? e.code.slice(-1) : '')
    || (/^(F(?:[1-9]|1[0-2])|Backspace|Delete|Enter|Tab|Home|End|PageUp|PageDown|Insert|[\x21-\x7e])$/.test(key) ? key : '')
    || (/^Key[A-Z]$/.test(e.code) ? e.code.slice(-1) : '');
  return main ? [...modifiers, main].join('+') : '';
}

function bindKeySettings() {
  renderKeySettings();
  const master = $('#swKeys');
  master.classList.toggle('on', !!S.settings.globalKeys);
  master.onclick = () => {
    if (registeringKeys) return;
    recordingKey = '';
    S.settings.globalKeys = !S.settings.globalKeys;
    master.classList.toggle('on', S.settings.globalKeys);
    renderKeySettings();
    void registerGlobalKeys();
    saveSettings();
  };
  $('#btnKeysReset').onclick = () => {
    if (registeringKeys) return;
    recordingKey = '';
    renderKeySettings();
    void registerGlobalKeys({ ...M7Settings.DEFAULT_KEY_MAP });
  };
  for (const chip of $$('.keychip[data-key-id]')) {
    chip.onclick = () => {
      if (registeringKeys) return;
      const id = chip.dataset.keyId;
      if (recordingKey === id) { cancelKeyRecording(); return; }
      if (!recordingKey && S.settings.globalKeys) {
        // 释放本应用当前的组合键，让按键能到达录制控件。
        window.api.clearKeys().catch(cancelKeyRecording);
      }
      recordingKey = id;
      renderKeySettings();
      setKeyStatus('录制中');
    };
  }
  window.addEventListener('blur', () => {
    capturedKey = '';
    cancelKeyRecording();
  });
  window.addEventListener('keyup', e => {
    if (!capturedKey || capturedKey !== (e.code || e.key)) return;
    capturedKey = '';
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  window.addEventListener('keydown', e => {
    const physicalKey = e.code || e.key;
    if (!recordingKey && (!capturedKey || capturedKey !== physicalKey)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!recordingKey || e.repeat || e.isComposing) return;
    capturedKey = physicalKey;
    if (e.key === 'Escape') { cancelKeyRecording(); return; }
    if (modifierKeys.has(e.key)) return;
    const modifiers = [];
    if (e.ctrlKey) modifiers.push('Control');
    if (e.altKey) modifiers.push('Alt');
    if (e.shiftKey) modifiers.push('Shift');
    if (e.metaKey) modifiers.push('Super');
    const disable = !modifiers.length && (e.key === 'Backspace' || e.key === 'Delete');
    const accel = modifiers.length ? keyEventAccelerator(e, modifiers) : '';
    if (!disable && !accel) { toast('请按下修饰键与一个可用主键'); return; }
    const id = recordingKey;
    const conflict = accel && Object.keys(S.settings.keyMap).find(other =>
      other !== id && S.settings.keyMap[other].toLowerCase() === accel.toLowerCase());
    if (conflict) {
      const chip = $(`.keychip[data-key-id="${conflict}"]`);
      const label = document.getElementById(chip.getAttribute('aria-labelledby')).textContent;
      toast(`与“${label}”冲突`);
      return;
    }
    recordingKey = '';
    renderKeySettings();
    void registerGlobalKeys({ ...S.settings.keyMap, [id]: accel }, id);
  }, true);
}

/* ------------------------------------------------------------------ 导入 */
const stripHeavy = t => {
  // 写入曲库时保留 CUE 路径、分轨边界和两份文件的修改时间。
  const { cover, coverError, unavailable, _searchKey, trial, trialDuration, ...rest } = t;
  return rest;
};
function persistLibrary() {
  S.libDirty = true; // 异步写盘尚未提交时，关窗仍能补交当前曲库。
  return window.api.setLibrary(S.tracks.map(stripHeavy));
}

/**
 * 合并到曲库。
 * opt.sort=false 用于歌单/专辑：导入顺序本身就是信息，按标题重排会把
 * 「第 1 首」变成随机位置。本地文件导入保持原有的按标题排序。
 */
function mergeTracks(scanned, opt = {}) {
  const sort = opt.sort !== false;
  const known = new Set(S.tracks.map(t => t.path));
  let added = 0;
  for (const t of scanned) {
    if (!t || !t.path || known.has(t.path)) continue;
    known.add(t.path);
    delete t.cover;                 // 扫描结果不带封面，这里再兜一次底
    t.libraryAddedAt = Date.now();
    S.tracks.push(t);
    added++;
  }
  // 曲库变了：重建 path→track 表，并把队列里还没解析出来的行补上。
  // 注意 S.i 是队列下标、不是曲库下标，排序前后都不用动它。
  if (added) {
    if (sort) S.tracks.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-CN'));
    rebuildLibIndex();
    for (const row of S.q) if (!row.t) row.t = S.libIndex.get(row.id) || null;
  }
  renderLibrary();
  persistLibrary();
  if (!opt.silent) toast(added ? `已导入 ${added} 首` : '没有新的音频文件');
  if (opt.autoplay !== false && S.i < 0 && S.tracks.length) playIndex(0);
  return added;
}

/* 扫描期间的进度气泡（终态文案由调用方覆盖） */
let scanTick = { done: 0, total: 0 };
let scanToastActive = false;
let activeScan = null;             // 同时只允许一个完整扫描
function scanToastShow() {
  const el = $('#toast');
  clearTimeout(toast._t);
  scanToastActive = true;
  el.classList.add('show', 'act');
  el.textContent = scanTick.total
    ? `正在读取 ${scanTick.done}/${scanTick.total} · 点此停止`
    : '正在扫描曲库…';
}
function scanToastHide() {
  scanToastActive = false;
  $('#toast').classList.remove('act');
}

async function scanPaths(files, dirs) {
  // 主进程同一时间只跑一个扫描：并发调用会直接返回空数组，
  // 上层就会把「正在扫描」误报成「没有新文件」。这里先拦住。
  if (activeScan) { toast('正在扫描，请稍候'); return null; }
  scanTick = { done: 0, total: 0 };
  scanToastShow();
  let list = null;
  try {
    activeScan = window.api.scan(files, dirs);
    list = await activeScan;
  } catch { list = null; }
  finally { activeScan = null; scanToastHide(); }
  if (list === null) { toast('扫描失败，请重试'); return null; }
  return list || [];
}

async function addPaths(paths) {
  paths = (paths || []).filter(Boolean);
  if (!paths.length) { toast('没有可导入的音频文件'); return; }
  const list = await scanPaths(paths, []);
  if (!list) return;                    // 正在扫描 / 扫描失败：提示已经给过，不要再叠一句「没有新文件」
  importLocalTracks(list);
}

const localFileSnapshot = ({ mtimeMs, size, cueMtimeMs, cueSize, audioFile }) =>
  ({ mtimeMs, size, cueMtimeMs, cueSize, audioFile });
const sameLocalSnapshot = (a, b) => ['mtimeMs', 'size', 'cueMtimeMs', 'cueSize', 'audioFile']
  .every(key => a?.[key] === b?.[key]);

function mergeLocalScan(tracks) {
  const covered = new Set(tracks.filter(track => track.audioFile).map(track => localPathKey(track.audioFile)));
  return applyLocalLibraryChanges(tracks.filter(track => !covered.has(localPathKey(track.path))), [...covered]);
}

function importLocalTracks(tracks) {
  const { added, updated } = mergeLocalScan(tracks);
  toast(added || updated ? `已导入 ${added} 首 · 更新 ${updated} 首` : '没有新的音频文件');
  if (S.i < 0 && S.tracks.length) playIndex(0);
}

function applyLocalLibraryChanges(tracks, removedPaths = [], baseline = null) {
  const local = new Map(S.tracks.filter(isLocalFile).map(track => [localPathKey(track.path), track]));
  // 手动导入可以与目录同步并行。保留扫描期间已写入的新文件快照。
  const matchesBaseline = key => {
    if (!baseline) return true;
    const previous = baseline.get(key);
    const current = local.get(key);
    return !!previous === !!current && sameLocalSnapshot(previous, current);
  };
  const removed = new Set(removedPaths.map(localPathKey).filter(key => local.has(key) && matchesBaseline(key)));
  const cur = curTrack();
  const changed = new Map();
  let added = 0;
  let updated = 0;
  let removedCount = 0;
  for (const incoming of tracks) {
    const key = localPathKey(incoming.path);
    if (!matchesBaseline(key)) continue;
    const existing = local.get(key);
    if (!existing) {
      const track = stripHeavy(incoming);
      track.libraryAddedAt = Date.now();
      S.tracks.push(track);
      local.set(key, track);
      changed.set(key, track);
      added++;
    } else if (!sameLocalSnapshot(incoming, existing) || existing.bitsPerSample === undefined && incoming.bitsPerSample !== undefined) {
      const { path, ...fields } = stripHeavy(incoming);
      delete existing._searchKey;
      delete existing.error;
      delete existing.embeddedLyrics;
      delete existing.rg;
      Object.assign(existing, fields);
      detailPrefetch.delete(path);
      detailPrefetch.delete(existing.path);
      lyricPrefetch.delete(existing.path);
      changed.set(key, existing);
      updated++;
    }
  }
  if (removed.size) {
    if (cur && isLocalFile(cur) && removed.has(localPathKey(cur.path))) stopPlayback();
    S.tracks = S.tracks.filter(track => {
      if (!isLocalFile(track) || !removed.has(localPathKey(track.path))) return true;
      detailPrefetch.delete(track.path);
      lyricPrefetch.delete(track.path);
      removedCount++;
      return false;
    });
    if (S.settings.playPos?.id && removed.has(localPathKey(S.settings.playPos.id))) {
      S.settings.playPos = null;
      window.api.setPlayPos?.(null);
      saveSettings();
    }
  }
  if (changed.size || removedCount) {
    const list = plItems();
    const items = list.filter(item => !removed.has(localPathKey(item.id)));
    let queueChanged = items.length !== list.length;
    for (const item of items) {
      const track = changed.get(localPathKey(item.id));
      if (!track || track.path !== item.id) continue;
      Object.assign(item, plToItem(track));
      queueChanged = true;
    }
    if (queueChanged) {
      S.settings.playlist = items;
      plSave();
    }
    if (changed.size) S.tracks.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-CN'));
    rebuildLibIndex();
    rebuildQueue('id');
    const nextTrack = qTrack(S.excl.queuedIndex);
    if (nextTrack && changed.has(localPathKey(nextTrack.path))) {
      clearGaplessQueue();
      void maybeQueueGaplessNext();
    } else plRefreshNext();
    if (cur && curTrack() === cur && changed.has(localPathKey(cur.path))) {
      applyPlaybackGain();
      paintMeta();
    }
    renderLibrary();
    renderPl();
    persistLibrary().catch(() => {});
  }
  return { local, added, updated, removed: removedCount };
}

async function openExternalFiles(files) {
  if (!files?.length) return false;
  while (activeScan) await activeScan.catch(() => {});
  const scanned = await scanPaths(files, []);
  if (!scanned?.length) return false;
  const { local } = mergeLocalScan(scanned);
  const imported = new Set(scanned.map(track => localPathKey(track.path)));
  const requested = new Set(files.map(localPathKey));
  const batch = scanned.filter(track => requested.has(localPathKey(track.cueFile || track.path)))
    .map(track => local.get(localPathKey(track.path))).filter(Boolean);
  if (!batch.length) return false;
  window.PersonalMusic?.replaceQueue();

  const list = plItems();
  const oldIndex = list.findIndex(item => localPathKey(item.id) === localPathKey(batch[0].path));
  const anchor = oldIndex >= 0 ? oldIndex : Math.max(0, S.i + 1);
  const before = list.slice(0, anchor).filter(item => !imported.has(localPathKey(item.id)));
  const after = list.slice(anchor).filter(item => !imported.has(localPathKey(item.id)));
  S.settings.playlist = [...before, ...batch.map(plToItem), ...after];
  plSave();
  rebuildQueue('id');
  plRefreshNext();
  renderPl();
  void playAt(before.length);
  return true;
}

let externalFileJobs = Promise.resolve();
function enqueueOpenFiles(files, restore = false) {
  if (!restore) window.PersonalMusic?.cancelStart();
  externalFileJobs = externalFileJobs.then(async () => {
    if (!(await openExternalFiles(await files)) && restore) window.PersonalMusic.coldStart();
  }).catch(() => { toast('打开音频文件失败'); });
}

const watchState = { busy: false, resync: false, status: '尚未同步' };
function renderWatchDirs() {
  const dirs = S.settings.watchDirs;
  const list = $('#watchDirs');
  list.replaceChildren(...dirs.map((dir, index) => {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.className = 'cache-path';
    label.textContent = label.title = dir;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'ghost mini';
    remove.textContent = '移除';
    remove.setAttribute('aria-label', '移除监控目录 ' + dir);
    remove.dataset.watchIndex = index;
    remove.disabled = watchState.busy;
    row.append(label, remove);
    return row;
  }));
  $('#watchStatus').textContent = watchState.status;
  $('#setAutoSyncDirs').checked = S.settings.autoSyncDirs;
  $('#btnWatchAdd').disabled = watchState.busy;
  $('#btnWatchSync').disabled = watchState.busy || !dirs.length;
  $('#btnWatchPrune').disabled = watchState.busy;
}

async function syncLocalLibrary({ prune = false, silent = false } = {}) {
  if (watchState.busy || (!prune && !S.settings.watchDirs.length)) return;
  const known = Object.fromEntries(S.tracks.filter(isLocalFile)
    .map(track => [track.path, localFileSnapshot(track)]));
  const baseline = new Map(Object.entries(known).map(([file, info]) => [localPathKey(file), info]));
  watchState.busy = true;
  watchState.status = prune ? '正在检查本地曲目…' : '正在同步监控目录…';
  renderWatchDirs();
  let notify = !silent;
  try {
    if (prune) {
      const result = await window.api.pruneMissing(Object.keys(known));
      if (!result?.ok) throw new Error('检查失败');
      const { removed } = applyLocalLibraryChanges([], result.missing, baseline);
      watchState.status = `已检查 ${result.checked} 首 · 清理 ${removed} 首`;
    } else {
      for (const track of S.tracks) {
        if (known[track.path] && track.bitsPerSample === undefined) known[track.path] = { ...known[track.path], mtimeMs: -1 };
      }
      const result = await window.api.syncWatchDirs(S.settings.watchDirs, known);
      if (!result?.ok) throw new Error('同步失败');
      const { added, updated, removed } = applyLocalLibraryChanges([...result.added, ...result.updated], result.removedPaths, baseline);
      watchState.status = `新增 ${added} · 更新 ${updated} · 跳过 ${result.skipped} · 清理 ${removed}`;
      if (result.missingDirs.length) watchState.status += ` · ${result.missingDirs.length} 个目录不可用`;
      notify ||= !!(added || updated || removed);
    }
  } catch {
    watchState.status = prune ? '检查失效曲目失败' : '同步监控目录失败';
  } finally {
    watchState.busy = false;
    renderWatchDirs();
    if (notify) toast(watchState.status);
    if (watchState.resync) {
      watchState.resync = false;
      void syncLocalLibrary();
    }
  }
}

/* ------------------------------------------------------- 播放时钟与逐帧渲染 */
/*
 * audio.currentTime 的更新粒度很粗（约 4Hz），用它直接驱动进度条和歌词，
 * 一秒只跳 4 次，看起来就是卡顿。这里用 performance.now 在两次锚点之间插值，
 * 偏离真实播放时间超过 0.3s 再由真实值拉回，既顺滑又不会累积漂移。
 */
const clock = { base: 0, wall: 0, rate: 1, stalled: false };
function syncClock(pos) {
  clock.base = pos != null ? (Number(pos) || 0) : pbTime();
  clock.wall = performance.now();
  clock.rate = S.excl.active ? 1 : (audio.playbackRate || 1);
}
function clockNow(now) {
  if (pbPaused() || (!S.excl.active && audio.seeking) || clock.stalled) return pbTime();
  const guess = clock.base + ((now - clock.wall) / 1000) * (clock.rate || 1);
  if (S.excl && S.excl.active) {
    // 独占模式：tick 为离散快照，绝不在 rAF 中拿旧快照硬拉回退，避免每 80ms 锯齿回跳闪烁；
    // 仅由 tick 到达时刻通过软锁相微调 rate 平滑收敛（严格单调递增）。
    const dur = pbDuration();
    const clamped = dur > 0 ? Math.min(guess, dur) : guess;
    return Math.max(0, clamped);
  }
  const real = pbTime();
  if (Math.abs(guess - real) > 0.3) { clock.base = real; clock.wall = now; clock.rate = S.excl.active ? 1 : (audio.playbackRate || 1); return real; }
  return sharedCue ? clamp(guess, 0, sharedCue.dur) : guess;
}

/* 进度条与旋钮都只写 transform：width/left 每帧都会触发布局，
 * 而且原来 .fill 上那条 .12s 过渡会让填充永远比歌词慢约 120ms。
 * rAF 按播放态启停并缓存常用节点，暂停/空队列/页面隐藏时不再 60fps 空转。 */
let rafId = 0, prevPct = -1, prevSec = -1, prevDurSec = -1, trackW = 0;
let _elFill = null, _elKnob = null, _elBub = null, _elTCur = null, _elTDur = null;
const elFill = () => (_elFill ||= $('#fill'));
const elKnob = () => (_elKnob ||= $('#knob'));
const elBub = () => (_elBub ||= $('#bub'));
const elTCur = () => (_elTCur ||= $('#tCur'));
const elTDur = () => (_elTDur ||= $('#tDur'));
function measureScrub() { const el = $('#scrub'); trackW = el ? el.clientWidth : 0; }

function resetProgressUI() {
  prevPct = -1;
  prevSec = -1;
  prevDurSec = -1;
  const fill = elFill(), knob = elKnob(), bub = elBub(), tc = elTCur(), td = elTDur();
  if (fill) fill.style.transform = 'scaleX(0)';
  if (knob) knob.style.transform = 'translate3d(-5.0px,0,0)';
  if (bub && !S.seekDrag) bub.textContent = '0:00';
  if (tc) tc.textContent = '0:00';
  if (td) td.textContent = '0:00';
}

function renderFrameAt(t) {
  const d = pbDuration();
  if (d) {
    const p = clamp(t / d, 0, 1);
    if (prevPct < 0 || Math.abs(p - prevPct) >= 0.0004) {   // 0.04% ≈ 半像素，够细但不浪费
      prevPct = p;
      if (!trackW) measureScrub();
      elFill().style.transform = 'scaleX(' + p.toFixed(4) + ')';
      elKnob().style.transform = 'translate3d(' + (p * trackW - 5).toFixed(1) + 'px,0,0)';
    }
    const dSec = Math.floor(d);
    if (dSec !== prevDurSec) {
      prevDurSec = dSec;
      const td = elTDur();
      if (td) td.textContent = fmt(d);
    }
  } else if (prevDurSec !== 0) {
    const k = playbackTrackOf(curTrack());
    const fallbackDur = k && Number(k.duration) > 0 ? Number(k.duration) : 0;
    prevDurSec = Math.floor(fallbackDur);
    const td = elTDur();
    if (td) td.textContent = fallbackDur ? fmt(fallbackDur) : '0:00';
  }
  const sec = Math.max(0, Math.floor(t || 0));
  if (sec !== prevSec) {
    prevSec = sec;
    const txt = fmt(t || 0);
    if (!S.seekDrag && elBub()) elBub().textContent = txt;
    const tc = elTCur();
    if (tc) tc.textContent = txt;
  }
  updateLyric(t);
  if (window.P2) window.P2.onFrame(t);
}

function renderFrameOnce() {
  const t = pbTime();
  window.P2?.syncDlyr(t);
  if (!isPlayerWindowBackground()) renderFrameAt(t);
}

function isPlayerWindowBackground() {
  return document.hidden || window.P2?.state.winBg === true;
}

function syncFrameVisibility() {
  // 系统最小化和托盘隐藏可能早于页面可见性事件，所有动效统一使用窗口状态。
  const background = isPlayerWindowBackground();
  document.body.classList.toggle('flow-hidden', background);
  syncRhythm();
  if (background) {
    resetCoverTilt();
    stopLyricAnimations();
    stopFrame();
    finishAudioFade?.();
    return;
  }
  refreshFlowArtwork();
  if (!pbPaused()) {
    if (!S.excl.active) syncClock();
    startFrame();
  } else {
    renderFrameOnce();
  }
}

function startFrame() {
  if (rafId || isPlayerWindowBackground()) return;
  rafId = requestAnimationFrame(frame);
}

function stopFrame() {
  if (!rafId) return;
  cancelAnimationFrame(rafId);
  rafId = 0;
}

let cueEndTimer = 0;
const sharedCueThreshold = cue => cue.end - Math.min(0.04, cue.dur / 2);

function onSharedTrackEnded() {
  if (sharedCue) {
    const { seq } = sharedCue;
    if (cueEndedSeq === seq) return;
    cueEndedSeq = seq;
    audio.pause();
  }
  if (switchingStream) return;
  stopRhythm();
  finishHistoryPlayback(false, pbTime(), pbDuration());
  if (window.P2 && window.P2.onTrackEnded()) return;
  if (finishCrossfade()) return;
  if (S.settings.playMode === 'one') {
    pbSeek(0);
    audio.play().catch(() => {});
    return;
  }
  const ni = stepIndex(1);
  if (ni >= 0) { void playAt(ni); return; }
  S.playing = false;
  syncPlayIcon();
  stopFrame();
  renderFrameOnce();
  persistPos(true);
}

function checkSharedCueEnd() {
  if (!sharedCue || S.excl.active || audio.paused || audio.seeking || audio.ended || cueEndedSeq === sharedCue.seq
    || audio.currentTime < sharedCueThreshold(sharedCue)) return false;
  onSharedTrackEnded();
  return true;
}

function scheduleSharedCueEnd() {
  clearTimeout(cueEndTimer);
  if (!sharedCue || S.excl.active || audio.paused || audio.seeking || audio.ended || clock.stalled) return;
  if (checkSharedCueEnd()) return;
  // 窗口隐藏后仍按播放头检查分轨末尾，避免只等低频的 timeupdate。
  const remaining = (sharedCueThreshold(sharedCue) - audio.currentTime) / audio.playbackRate;
  cueEndTimer = setTimeout(scheduleSharedCueEnd, Math.max(15, remaining * 1000));
}

function frame(now) {
  rafId = 0;
  if (isPlayerWindowBackground() || checkSharedCueEnd() || (pbPaused() && !S.seekDrag)) return;
  rafId = requestAnimationFrame(frame);
  renderFrameAt(clockNow(now));
}

/* ------------------------------------------------------------------ 全屏 */
let isFs = false, fsTimer = 0;
let fsIdleTimer = 0, fsPointerHeld = false, fsWasPlaying = false;

// 高频指针移动只延后截止时间，已有定时器到点后再补足剩余时间。
let fsIdleAt = 0, fsHintAt = 0;
function resetFullscreenIdle() {
  fsWasPlaying = S.playing;
  const enabled = isFs && S.playing && !fsPointerHeld && !document.body.classList.contains('mini');
  if (enabled) {
    fsIdleAt = performance.now() + 10000;
    if (fsIdleTimer) return;
  }
  document.body.classList.remove('fs-idle');
  clearTimeout(fsIdleTimer);
  fsIdleTimer = enabled ? setTimeout(checkFullscreenIdle, 10000) : 0;
}

function checkFullscreenIdle() {
  fsIdleTimer = 0;
  if (!isFs || !S.playing || fsPointerHeld) return;
  const left = fsIdleAt - performance.now();
  if (left > 0) {
    fsIdleTimer = setTimeout(checkFullscreenIdle, Math.ceil(left));
    return;
  }
  if (S.seekDrag || document.querySelector('body.mini, .drawer.show, .pop.show, .scrim.show, .ctrl :focus-visible, dialog[open]')) {
    resetFullscreenIdle();
    return;
  }
  // 控件保留网格占位，封面与曲名只需下移控件高度的一半。
  const height = $('.app .ctrl').getBoundingClientRect().height;
  document.body.style.setProperty('--fs-rest-offset', height / 2 + 'px');
  document.body.classList.add('fs-idle');
}

function applyFs(on) {
  isFs = !!on;
  // 暂时收起固定曲库，退出全屏后按原偏好恢复。
  updateLibraryDock();
  if (isFs) closeDrawers();
  document.body.classList.toggle('fs', isFs);
  $('.app').classList.toggle('fs', isFs);
  fsPointerHeld = false;
  resetFullscreenIdle();
  $('#wFs').title = isFs ? '退出全屏 (F11)' : '全屏 (F11)';
  measureScrub();
  if (isFs) pokeFsHint();
  else { $('#fsExit').classList.remove('show'); clearTimeout(fsTimer); fsTimer = 0; }
  sizeRhythmCanvas();
  // 封面与字号都随视口变了：先把歌词的过渡锁住并逐帧居中，等窗口尺寸稳定
  // 再交还过渡。锁得比尺寸变化久一点（520ms），避免最后一帧 resize 落在解锁之后。
  // 第二个参数 true：这次是「换版」而不是拖动窗口，允许一次短促的推近 + 淡入。
  lockLyricMotion(520, true);
}

function pokeFsHint() {
  const el = $('#fsExit');
  if (!el) return;
  fsHintAt = performance.now() + 2200;
  if (fsTimer) return;
  el.classList.add('show');
  fsTimer = setTimeout(function hideHint() {
    const left = fsHintAt - performance.now();
    if (left > 0) {
      fsTimer = setTimeout(hideHint, Math.ceil(left));
      return;
    }
    fsTimer = 0;
    el.classList.remove('show');
  }, 2200);
}

async function setFullscreen(on) {
  try {
    const state = await window.api.winFullscreen(on);
    applyFs(state);        // 以主进程回报的状态为准，连点也不会错位
  } catch { /* 窗口已销毁时忽略 */ }
}
function toggleFullscreen() { setFullscreen(!isFs); }

/* ------------------------------------------------------------------ 事件 */
function bind() {
  $('#lnInner').addEventListener('click', e => {
    const node = e.target.closest('.ln');
    const line = node && S.lyrics[Number(node.dataset.i)];
    if (!line || (!audio.src && !(S.excl && S.excl.active) && !curTrack())) return;
    const target = Math.max(0, line.t - curLyricOffset());
    const dur = pbDuration() || target;
    pbSeek(clamp(target, 0, Math.max(dur, target)));
    syncClock();
    renderFrameOnce();
  });

  // 窗口
  $('#wMin').onclick = () => window.api.winMin();
  $('#wMax').onclick = () => window.api.winMax();
  $('#wClose').onclick = () => window.api.winClose();
  $('#drag').ondblclick = () => window.api.winMax();
  $('#wFs').onclick = () => toggleFullscreen();
  $('#fsExit').onclick = () => setFullscreen(false);
  // 鼠标一动就浮出「退出全屏」，静置 2.2 秒后自动淡出，不长期占画面
  function wakeFullscreen(e) {
    if (!isFs) return;
    if (e.type === 'pointerdown') fsPointerHeld = true;
    if (['pointerup', 'pointercancel', 'blur'].includes(e.type)) fsPointerHeld = false;
    if (e.type === 'pointermove') fsPointerHeld = !!e.buttons;
    if (e.type === 'pointermove' || e.type === 'pointerdown') pokeFsHint();
    if (e.type === 'pointermove' && (!S.playing || fsPointerHeld) && !fsIdleTimer) return;
    resetFullscreenIdle();
  }
  for (const type of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'keydown', 'wheel', 'resize', 'blur']) {
    window.addEventListener(type, wakeFullscreen, { capture: true, passive: true });
  }

  // 抽屉
  $('#btnLib').onclick = () => openDrawer($('#dLib'));
  $('#btnSet').onclick = () => openDrawer($('#dSet'));
  $$('[data-close]').forEach(b => b.onclick = closeDrawers);
  $('#scrim').onclick = closeDrawers;
  try { libraryPinned = localStorage.getItem('library.pinned') === 'true'; } catch {}
  $('#pinLibrary').onclick = () => setLibraryPin(!libraryPinned);
  $('#dLib [data-close]').onclick = () => {
    if (libraryDocked) setLibraryPin(false);
    closeDrawers();
    $('#btnLib').focus();
  };
  updateLibraryDock();
  window.addEventListener('resize', updateLibraryDock);

  $('#btnAddFiles').onclick = async () => {
    const f = await window.api.pickFiles();
    closeDrawers();
    addPaths(f);
  };
  $('#btnAddFolder').onclick = async () => {
    const d = await window.api.pickFolder();
    closeDrawers();
    if (!d.length) return;
    const list = await scanPaths([], d);
    if (list) importLocalTracks(list);
  };
  /* 每敲一个字符就重绘整个列表，在几千首时输入法会掉字；这里加一层防抖。
   * 网易云走网络，防抖拉长到 380ms，避免每个字符都打一次接口。 */
  let qTimer = 0;
  $('#q').oninput = event => {
    clearTimeout(qTimer);
    if (window.aggregateSearch?.input(event?.isComposing)) return;
    if (S.srcMode === 'net') {
      const v = ($('#q').value || '').trim();
      // 一有输入就切到搜索结果，清空则回歌单首页：两种状态互斥，不会叠在一起
      S.ne.view = v ? 'search' : 'home';
      if (!v) {
        S.ne.seq++;
        S.ne.items = [];
        S.ne.busy = false;
        S.ne.err = '';
        renderNet();
        return;
      }
      qTimer = setTimeout(neSearch, 380);
    } else if (S.srcMode === 'bil') {
      const v = ($('#q').value || '').trim();
      S.bil.seq++;
      S.bil.pages = null;
      if (!v) {
        S.bil.items = [];
        S.bil.busy = false;
        S.bil.err = '';
        S.bil.view = 'idle';
        renderBil();
        return;
      }
      if (!S.bil.busy) {
        S.bil.busy = true;
        S.bil.view = 'search';
        renderBil();
      }
      qTimer = setTimeout(bilSearch, 380);   // B 站接口有频控，比本地列表等得更久
    } else if (S.srcMode === 'qqapp' || S.srcMode === 'kugou') {
      const provider = S.srcMode;
      const v = ($('#q').value || '').trim();
      if (!v) {
        upSearch(provider, '');
        return;
      }
      qTimer = setTimeout(() => upSearch(provider, v), 380);
    } else if (isUserListMode(S.srcMode)) {
      renderUserList();
    } else {
      qTimer = setTimeout(renderLibrary, 120);
    }
  };
  const libBody = $('#dLib .dr-body');
  if (libBody) {
    libBody.addEventListener('scroll', () => {
      if (!libVirt.active || S.srcMode !== 'local') return;
      if (libVirt.raf) return;
      libVirt.raf = requestAnimationFrame(() => {
        libVirt.raf = 0;
        renderLibVirtRows();
      });
    }, { passive: true });
  }
  $('#q').onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    clearTimeout(qTimer);
    if (window.aggregateSearch?.submit()) return;
    if (S.srcMode === 'net') neSearch();
    else if (S.srcMode === 'bil') bilSearch();
    else if (S.srcMode === 'qqapp' || S.srcMode === 'kugou') upSearch(S.srcMode, ($('#q').value || '').trim());
    else renderLibrary();
  };

  // 抽屉里所有 data-act（扫码登录 / 刷新 / 进歌单 / 返回）统一委托到抽屉根节点
  $('#dLib').onclick = onNeAction;

  // 音源切换 / 链接导入
  bindCustomPlaylists(() => clearTimeout(qTimer));
  $$('#libQuick [data-qsrc]').forEach(b => {
    b.onclick = () => { clearTimeout(qTimer); setSource(b.dataset.qsrc); };
  });
  $$('#segSrc b').forEach(b => {
    b.tabIndex = 0;
    b.setAttribute('role', 'button');
    b.onkeydown = event => {
      if (!['Enter',' ','ArrowLeft','ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'ArrowLeft') (b.previousElementSibling || b.parentNode.lastElementChild).focus();
      else if (event.key === 'ArrowRight') (b.nextElementSibling || b.parentNode.firstElementChild).focus();
      else b.click();
    };
    b.onclick = () => { clearTimeout(qTimer); setSource(b.dataset.s); };
  });
  $('#btnNeOpen').onclick = openNeLink;
  $('#neLink').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); openNeLink(); } };

  // 扫描进度 / 点击气泡取消
  if (window.api.onScanProgress) window.api.onScanProgress(p => { scanTick = p || scanTick; if (scanToastActive) scanToastShow(); });
  $('#toast').onclick = () => {
    if (!scanToastActive) return;
    window.api.cancelScan();
    $('#toast').textContent = '正在停止…';
  };

  // 播放控制
  $('#btnPlay').onclick = togglePlay;
  $('#btnNext').onclick = next;
  $('#btnPrev').onclick = prev;

  $('#btnMode').onclick = cycleMode;

  // 弹层
  $('#btnVol').onclick = e => { e.stopPropagation(); openPop($('#popVol'), $('#btnVol')); };
  $('#btnFmt').onclick = e => {
    e.stopPropagation();
    renderFmtPopover();                       // 每次打开都按当前曲目重画，避免旧数据
    openPop($('#popFmt'), $('#btnFmt'));
  };
  bindFmtFallback();
  // 档位整行可点：切换要真的换流（见 setQuality），不是只改一行字
  $('#qualList').onclick = e => {
    const b = e.target.closest('.qopt');
    if (!b) return;
    e.stopPropagation();                      // 别让弹层的手势监听把面板关掉
    setQuality(b.dataset.q);
  };
  $('#btnDev').onclick = e => { e.stopPropagation(); loadDevices(); openPop($('#popDev'), $('#btnDev')); };
  document.addEventListener('click', e => {
    if (lyricMatch && e.target.closest('#lnInner')) return;
    if (!e.target.closest('.pop')) closePops();
  });

  $('#volRange').oninput = e => {
    S.settings.volume = Number(e.target.value) / 100;
    S.settings.muted = false;
    $('#muteMark').classList.remove('on');
    saveSettings();
    applyPlaybackGain();
  };
  $('#muteRow').onclick = () => {
    S.settings.muted = !S.settings.muted;
    $('#muteMark').classList.toggle('on', S.settings.muted);
    saveSettings();
    applyPlaybackGain();
  };

  // 进度条
  const scrub = $('#scrub');
  let bubW = 0;
  const seekTo = e => {
    const r = scrub.getBoundingClientRect();
    const p = clamp((e.clientX - r.left) / r.width, 0, 1);
    const dur = pbDuration();
    if (dur) pbSeek(p * dur);
  };
  const moveBub = e => {
    const r = scrub.getBoundingClientRect();
    const p = clamp((e.clientX - r.left) / r.width, 0, 1);
    const half = (bubW || 0) / 2;
    const x = clamp(p * r.width, half + 2, r.width - half - 2);
    $('#bub').style.left = x + 'px';
    $('#bub').textContent = fmt(pbDuration() * p);
  };
  /* 拖拽态用 .scrubbing 而不是 .drag——.drag 是标题栏拖拽区的样式
     （flex:1 / height:100% / -webkit-app-region:drag），一旦撞上就会
     把进度条从 18px 撑成弹性高度，整个页脚下移。 */
  const endDrag = () => {
    if (!S.seekDrag && !scrub.classList.contains('scrubbing')) return;
    S.seekDrag = false;
    scrub.classList.remove('scrubbing');
  };
  scrub.onpointerdown = e => {
    if (!pbDuration()) return;
    S.seekDrag = true;
    bubW = $('#bub').offsetWidth;
    scrub.classList.add('scrubbing');
    try { scrub.setPointerCapture(e.pointerId); } catch {}
    moveBub(e);
    seekTo(e);
  };
  scrub.onpointermove = e => {
    moveBub(e);
    if (S.seekDrag) seekTo(e);
  };
  scrub.onpointerup = endDrag;
  scrub.onpointercancel = endDrag;          // 拖拽被系统打断（Alt+Tab / UAC）时也要复位
  scrub.onlostpointercapture = endDrag;
  /* 指针移到进度条外松开、或窗口失焦时，scrub 上收不到 pointerup，
     拖拽态会一直卡着（时间气泡不再跟随）。补一层全局兜底。 */
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  window.addEventListener('blur', endDrag);

  // 音频事件：只作为平滑时钟的锚点，不再逐事件驱动界面刷新。
  // 注意不要把 timeupdate 也塞进来——它只有 4Hz，每来一次就把锚点重置到
  // 它那一步的值，插值刚追上又被拽回去，反而会产生周期性的回跳。
  ['loadedmetadata', 'play', 'pause', 'seeking', 'seeked', 'ratechange', 'ended']
    .forEach(ev => onTransport(ev, () => { syncClock(); renderFrameOnce(); }));
  onTransport('play', () => {
    if (historyPlayback?.position === null && !audio.seeking) setHistoryPosition(false, pbTime());
    S.playing = true; syncPlayIcon(); startFrame();
  });
  onTransport('pause', () => {
    if (!audio.seeking && !S.excl.active) samplePlaybackHistory(false, pbTime(), pbDuration());
    setHistoryPosition(false, null);
    S.playing = false; syncPlayIcon(); stopFrame(); renderFrameOnce();
  });
  onTransport('seeking', () => setHistoryPosition(false, null));
  onTransport('loadedmetadata', () => {
    if (startupResume?.seq === loadSeq && !startupResume.autoplay && !S.settings.playPos?.t) startupResume = null;
  });
  onTransport('seeked', () => {
    setHistoryPosition(false, pbTime());
    if (!switchingStream && !S.excl.active) {
      startupResume = null;
      persistPos(true, false);
    }
  });
  onTransport('waiting', () => { clock.stalled = true; });
  onTransport('playing', () => {
    startupResume = null;
    clock.stalled = false;
    errStreak = 0;
    S.playing = true;
    syncPlayIcon();
    const k = curTrack();
    if (k) S.shufFail.delete(k.path);      // 这轮放出来了，把失败记录清掉
    syncClock();
    startFrame();
  });
  ['playing', 'pause', 'waiting', 'seeking', 'seeked', 'ratechange']
    .forEach(event => onTransport(event, scheduleSharedCueEnd));
  document.addEventListener('visibilitychange', () => {
    const changed = window.P2?.syncWinVisibility();
    if (!window.P2 || changed || document.body.classList.contains('flow-hidden') !== isPlayerWindowBackground()) {
      syncFrameVisibility();
    }
  });
  window.addEventListener('resize', sizeRhythmCanvas);
  if (window.api && window.api.onExclEvent) {
    window.api.onExclEvent(ev => {
      if (!ev || typeof ev !== 'object') return;
      if (ev.ev === 'rhythm') {
        readRhythmPacket(ev);
      } else if (ev.ev === 'tick') {
        if (!S.excl.active) return;
        // 独占定位还未确认时，旧时钟不能覆盖用户刚拖到的位置。
        if (pendingExclusiveSeek || !Number.isFinite(Number(ev.pos))) return;
        const nextPos = Math.max(0, Number(ev.pos));
        S.excl.pos = nextPos;
        if (Number(ev.dur) > 0) S.excl.dur = Number(ev.dur);
        // 主窗在后台时，桌面歌词定时器也依赖这个时钟的校准。
        if (!S.seekDrag && !pbPaused()) {
          samplePlaybackHistory(true, nextPos, S.excl.dur);
          const now = performance.now();
          const cur = clock.base + ((now - clock.wall) / 1000) * (clock.rate || 1);
          const err = nextPos - cur;
          if (Math.abs(err) >= 0.35) {
            // 仅在大偏差（如跳转/硬件锁频）时硬对齐
            clock.base = nextPos;
            clock.wall = now;
            clock.rate = 1;
          } else {
            // 软锁相（PLL）：锚定当前已渲染位置绝不回退，以 ±6% 无感速率差平滑追平误差
            clock.base = Math.max(0, cur);
            clock.wall = now;
            clock.rate = Math.abs(err) < 0.012 ? 1 : clamp(1 + err * 0.65, 0.94, 1.06);
          }
        }
        persistPos(false);
        prefetchNext(false);
        maybeQueueGaplessNext(false);
      } else if (ev.ev === 'gapless_advanced') {
        handleGaplessAdvanced(ev);
      } else if (ev.ev === 'state') {
        if (!S.excl.active || ignoreExclusiveState(ev.playing)) return;
        S.excl.playing = !!ev.playing;
        S.playing = !!ev.playing;
        syncPlayIcon();
        syncClock();
        if (S.playing) {
          if (historyPlayback?.position === null) setHistoryPosition(true, S.excl.pos);
          startFrame();
        }
        else { stopFrame(); renderFrameOnce(); }
      } else if (ev.ev === 'ended') {
        if (!S.excl.active || switchingStream) return;
        S.excl.playing = false;
        stopRhythm();
        S.excl.pos = S.excl.dur || S.excl.pos;
        window.P2?.syncBgLoop();
        finishHistoryPlayback(true, S.excl.pos, S.excl.dur);
        if (window.P2 && window.P2.onTrackEnded()) return;
        if (S.settings.playMode === 'one') {
          pbSeek(0);
          requestExclusivePlay();
          return;
        }
        const ni = stepIndex(1);
        if (ni >= 0) { playAt(ni); return; }
        S.playing = false;
        syncPlayIcon();
        stopFrame();
        renderFrameOnce();
        persistPos(true);
      } else if (ev.ev === 'device_lost' || ev.ev === 'error') {
        if (!S.excl.active || switchingStream) return;
        holdExclusiveOutput(false, ev.pos);
        toast('独占输出已中断，播放已暂停。请重新连接设备或选择其他输出', 4500);
      } else if (ev.ev === 'devices_changed') {
        if (S.settings?.usbExclusive) {
          loadDevices();
        }
      } else if (ev.ev === 'crashed') {
        if (S.excl.active) {
          holdExclusiveOutput(false);
          toast('独占音频引擎已退出。请检查设备，再点播放重试', 3500);
        }
      }
    });
  }
  /* 播完自动续：睡眠定时「播完当前曲」优先停止；单曲循环重播当前；其余交给 stepIndex */
  // 媒体自然结束和分轨到点共用续播与睡眠定时逻辑。
  onTransport('ended', () => {
    if (!S.excl.active) onSharedTrackEnded();
  });
  onTransport('timeupdate', () => {
    void tryCrossfade();
    if (checkSharedCueEnd()) return;
    if (!S.excl.active) sampleCurrentPlaybackHistory();
    persistPos(false);
    prefetchNext();
  });
  onTransport('pause', () => persistPos(true));
  /* 坏文件不能把整条播放链掐断：跳过去继续放，连续失败 3 次才停 */
  onTransport('error', () => {
    if (!audio.src || switchingStream || S.excl.active) return;
    stopRhythm();
    if (startupResume) {
      S.playing = false;
      syncPlayIcon();
      toast('无法续听上次的歌曲，已保留进度，请重试');
      return;
    }
    const k = curTrack();
    if (recoverFallbackStream(k)) return;
    const name = (k && k.title) || '该曲目';
    if (isNet(k)) k.unavailable = '加载失败';
    if (k && S.settings.playMode === 'shuffle') markShufFail(k.path);   // 连着坏两次就先别抽它
    /* 上游曲目先问一句「为什么播不了」：VIP/版权/超时 都该说人话，
     * 否则 <audio> 只会给一个「格式不支持」的假象。 */
    if (k && /^(kg|qq):/.test(String(k.path || ''))) {
      window.api.upCheck(k.path).then(r => {
        if (r && !r.ok && r.message) toast(`跳过：${name}（${r.message}）`);
      }).catch(() => {});
    }
    if (S.q.length > 1 && errStreak < 3) {
      errStreak++;
      toast(isNet(k) ? `跳过：${name}（网易云加载失败）` : `跳过无法播放的曲目：${name}`);
      const ni = stepIndex(1);
      if (ni >= 0) void playAt(ni);
      else { S.playing = false; syncPlayIcon(); stopFrame(); }
    } else {
      errStreak = 0;
      S.playing = false; syncPlayIcon(); stopFrame();
      toast(isNet(k)
        ? `无法播放：${name}（网易云加载失败）`
        : `无法播放：${name}（${(k && k.codec) || '未知格式'}）`);
    }
    if (k && S.i >= 0) paintMeta();
  });

  // 键盘
  document.addEventListener('keydown', e => {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && playlistPicker.item) { e.preventDefault(); closePlaylistPicker(true); return; }
    if (e.key === 'Escape' && lyricMatch) { e.preventDefault(); finishLyricMatch(); return; }
    if (e.key === 'Escape' && e.target.closest?.('#dLib') && !e.isComposing) {
      e.preventDefault();
      if (libraryDocked) $('#btnLib').focus();
      else $('#dLib [data-close]').click();
      return;
    }
    const tag = e.target && e.target.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
      || (e.target && e.target.isContentEditable);
    if (typing) {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    // 长按空格会变成高频播放/暂停抖动；方向键保留连按快进
    if (e.repeat && e.code !== 'ArrowRight' && e.code !== 'ArrowLeft') return;
    if (e.key === 'F11') { e.preventDefault(); toggleFullscreen(); return; }
    if (e.key === 'Escape') {
      if (isFs) { setFullscreen(false); return; }   // 全屏下 Esc 先退全屏，再谈关抽屉
      closeDrawers(); closePops(); return;
    }
    if ((e.code === 'KeyF' || e.key?.toLowerCase() === 'f') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing) {
      e.preventDefault();
      toggleFavorite(curTrack());
      return;
    }
    if (e.code === 'Space' && e.target.closest?.(
      '#pinLibrary, #dLib [data-close], #multiResults button, #openMulti, [data-search-album], [data-fav], [data-next], [data-addpl], [data-qsrc], #popPlPicker button, #libCustomBar button, .lib-action, #plImport, #plExport, #btnLyrMatch, #btnLyrEmptyMatch, #popLyrMatch button, #dSet button'
    )) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowRight') seek(5);
    else if (e.code === 'ArrowLeft') seek(-5);
    else if (e.code === 'KeyL') $('.app').classList.toggle('no-lyr');
    else if (e.code === 'KeyM' && window.P2) window.P2.toggleMini();
    else if (e.code === 'KeyR') cycleMode();
    else if (e.ctrlKey && e.code === 'KeyO') { e.preventDefault(); $('#btnAddFiles').click(); }
  });

  // 拖放
  const hint = document.createElement('div');
  hint.className = 'drop-hint';
  hint.textContent = '松手导入音频文件 / 文件夹';
  document.body.appendChild(hint);
  let dragDepth = 0;
  const resetDrag = () => { dragDepth = 0; hint.classList.remove('show'); };
  window.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; hint.classList.add('show'); });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('dragleave', e => {
    // relatedTarget 为空 = 直接离开了窗口（拖到桌面上松手），必须整体复位
    if (!e.relatedTarget) { resetDrag(); return; }
    if (--dragDepth <= 0) resetDrag();
  });
  window.addEventListener('dragend', resetDrag);
  window.addEventListener('blur', resetDrag);
  window.addEventListener('drop', e => {
    e.preventDefault();
    resetDrag();
    const paths = [...(e.dataTransfer ? e.dataTransfer.files : [])].map(f => window.api.pathOf(f)).filter(Boolean);
    addPaths(paths);
  });

  // 设置项
  $$('#segTheme b').forEach(b => b.onclick = () => {
    S.settings.theme = b.dataset.t;
    applyTheme(); saveSettings();
  });
  const geo = $('#inGeo');
  geo.onchange = commitGeo;
  geo.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); geo.blur(); } };
  bindKeySettings();
  /* 歌词翻译：即时生效 —— 只切 body 上的一个类，不动音频、不重发歌词请求。
   * 行高会跟着变，所以顺手把当前句重新居中一次。 */
  for (const key of ['Scale', 'Spacing', 'Speed']) {
    $('#rngLyric' + key).oninput = e => {
      S.settings['lyric' + key] = Number(e.target.value);
      applyLyricLayout();
      saveSettings();
    };
  }
  $('#coverImg').addEventListener('load', refreshFlowArtwork);
  $('#coverImg').addEventListener('error', refreshFlowArtwork);
  for (const key of ['Strength', 'Blur', 'Speed']) {
    $('#rngFlow' + key).oninput = e => {
      S.settings['flow' + key] = Number(e.target.value);
      syncFlowingLight();
      saveSettings();
    };
  }
  $('#swFlowingLight').onclick = () => {
    S.settings.flowingLight = !S.settings.flowingLight;
    syncFlowingLight();
    saveSettings();
  };
  $('#swWholeLineLrc').onclick = () => {
    S.settings.wholeLineLrc = S.settings.wholeLineLrc === false;
    $('#swWholeLineLrc').classList.toggle('on', S.settings.wholeLineLrc);
    updateLyric();
    saveSettings();
  };
  $('#swRoma').onclick = () => {
    S.settings.lyricRoma = !S.settings.lyricRoma;
    applyLyricLayout();
    saveSettings();
  };
  $('#swTr').onclick = () => {
    S.settings.lyricTrans = !S.settings.lyricTrans;
    $('#swTr').classList.toggle('on', S.settings.lyricTrans);
    applyTransVisibility(); saveSettings();
  };
  $('#swBilLyric').onclick = () => {
    S.settings.bilAutoLyric = S.settings.bilAutoLyric === false;
    syncBilLyricToggle();
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!backupState.importing) window.api.setSettings(window.PersonalMusic?.settings() ?? S.settings);
    clearLyricPrefetch();
    const track = curTrack();
    if (track && !lyricBindingOf(track)) void readPlaybackLyrics(track, loadSeq, true).catch(() => {});
  };
  const swAutoUpd = $('#swAutoUpd');
  if (swAutoUpd) {
    swAutoUpd.onclick = () => {
      S.settings.autoCheckUpdate = !(S.settings.autoCheckUpdate !== false);
      swAutoUpd.classList.toggle('on', S.settings.autoCheckUpdate);
      saveSettings();
    };
  }
  $('#swAutoFallback').onclick = () => {
    S.settings.autoSourceFallback = !S.settings.autoSourceFallback;
    syncAutoFallbackToggle();
    saveSettings();
    if (S.excl.active) {
      clearGaplessQueue();
      void maybeQueueGaplessNext(false);
    }
  };
  const swUsbExcl = $('#swUsbExcl');
  if (swUsbExcl) {
    swUsbExcl.onclick = () => toggleUsbExclusive(!S.settings.usbExclusive);
  }
  const swGapless = $('#swGapless');
  if (swGapless) {
    swGapless.onclick = () => toggleGapless(!S.settings.gapless);
  }
  bindPeqSettings();
  bindAudioSettings();
  navigator.mediaDevices?.addEventListener('devicechange', loadDevices);
  function updateReplayGain() {
    renderReplayGainSettings();
    saveSettings();
    applyPlaybackGain();
  }
  $('#setRgMode').onchange = e => {
    S.settings.replayGain = e.target.value;
    updateReplayGain();
  };
  $('#setRgPreamp').oninput = e => {
    S.settings.rgPreamp = Number(e.target.value);
    updateReplayGain();
  };
  $('#setRgBypass').onchange = e => {
    S.settings.rgBypassBitPerfect = e.target.checked;
    updateReplayGain();
  };
  $('#setAutoSyncDirs').onchange = e => {
    S.settings.autoSyncDirs = e.target.checked;
    saveSettings();
  };
  $('#btnWatchAdd').onclick = async () => {
    const dirs = await window.api.pickFolder().catch(() => []);
    if (!dirs.length) return;
    const known = new Set(S.settings.watchDirs.map(localPathKey));
    const added = dirs.filter(dir => !known.has(localPathKey(dir)));
    if (!added.length) { toast('监控目录已添加'); return; }
    S.settings.watchDirs.push(...added);
    saveSettings();
    renderWatchDirs();
    if (watchState.busy) watchState.resync = true;
    else void syncLocalLibrary();
  };
  $('#watchDirs').onclick = e => {
    const remove = e.target.closest('button[data-watch-index]');
    if (!remove || watchState.busy) return;
    S.settings.watchDirs.splice(Number(remove.dataset.watchIndex), 1);
    saveSettings();
    renderWatchDirs();
  };
  $('#btnWatchSync').onclick = () => syncLocalLibrary();
  $('#btnWatchPrune').onclick = () => syncLocalLibrary({ prune: true });
  const btnLyrMinus = $('#btnLyrMinus');
  const btnLyrPlus = $('#btnLyrPlus');
  const btnLyrReset = $('#btnLyrReset');
  if (btnLyrMinus) btnLyrMinus.onclick = () => setLyricOffset(curLyricOffset() - 0.5);
  if (btnLyrPlus) btnLyrPlus.onclick = () => setLyricOffset(curLyricOffset() + 0.5);
  if (btnLyrReset) btnLyrReset.onclick = () => setLyricOffset(0);
  bindLyricMatch();
  bindSettingsSelects();
  // 旧设置通过类名更新开关，同步键盘和读屏状态。
  const syncSwitch = button => button.setAttribute('aria-checked', String(button.classList.contains('on')));
  const observer = new MutationObserver(records => records.forEach(record => syncSwitch(record.target)));
  for (const button of $$('#popSet [data-sync-switch]')) {
    syncSwitch(button);
    observer.observe(button, { attributes: true, attributeFilter: ['class'] });
  }

  for (const button of $$('#setNav button[data-sec]')) {
    button.onclick = () => showSettingsPane(button.dataset.sec);
  }
  cacheBind();
  bindBackup();
  bindLanTransfer();
  bindPrivateSources();
  bindLanStream();
  bindThemeSettings();
  bindCoverTilt();
  updBind();

  // 网易云：扫码登录。二维码由主进程生成，这里只管开关与状态文案
  $('#btnNeQr').onclick = () => {
    if (qrShown()) qrHide(); else qrStart();
  };
  $('#btnQrRefresh').onclick = () => qrStart();
  $('#qrShot').onclick = () => { if ($('#qrWrap').querySelector('.qrbox.dead')) qrStart(); };
  $('#btnNeLogout').onclick = async () => {
    qrHide();
    window.PersonalMusic?.accountChanged('net');
    try { await window.api.neLogout(); } catch {}
    // 退出必须把上一个账号留下的东西全部丢掉：歌单、头像、打开着的列表
    S.ne.loggedIn = false;
    S.ne.hasCookie = false;
    S.ne.nick = '';
    S.ne.uid = 0;
    S.ne.items = [];
    S.ne.view = 'home';
    S.ne.coll = null;
    S.ne.collSeq++;
    S.ne.home = { status: 'idle', err: '', data: null };
    await updateNeNote();
    neEnsureHome(true);      // 重新拿一次：未登录时仍要显示公开的推荐歌单
    toast('已退出网易云');
  };
  // 列表上方的未登录提示直接跳到扫码，少一步「先找到设置」
  $('#neNote').onclick = () => {
    if (!S.ne.loggedIn) neGotoLogin();
  };

  // 哔哩哔哩：扫码 / 导入 Cookie / 退出
  $('#btnBilQr').onclick = () => {
    const w = $('#bilQrWrap');
    if (w && w.classList.contains('show')) { bilQrStop(true); return; }
    bilQrStart();
  };
  $('#btnBilQrRetry').onclick = () => bilQrStart();
  $('#btnBilQrCookie').onclick = e => {
    e.stopPropagation();                    // 别让全局「点弹层外面就关」把刚开的面板关掉
    bilQrStop(true);
    openPop($('#popBilAuth'), $('#btnBilCookie'));
  };
  $('#btnBilCookie').onclick = e => {
    e.stopPropagation();
    openPop($('#popBilAuth'), e.currentTarget);
  };
  $('#btnBilLogout').onclick = () => { bilQrStop(true); bilLogout(); };
  $('#bilAuthSave').onclick = () => bilSaveAuth();
  $('#bilAuthCancel').onclick = () => closePops();
  $('#bilCookie').onkeydown = e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); bilSaveAuth(); }
  };
  // 收藏夹面板：文件夹行 / 重试 / 登录引导，都是事件委托
  const bilHome = $('#bilHome');
  if (bilHome) {
    bilHome.onclick = e => {
      if (e.target.closest('[data-bil-login]')) { $('#bilNote').onclick(); return; }
      if (e.target.closest('[data-bil-favretry]')) { bilEnsureFavs(true); return; }
      const row = e.target.closest('[data-bil-fav]');
      if (row) bilOpenFav(row.dataset.bilFav, row.dataset.bilFavname);
    };
  }

  // 曲库里那句「点这里扫码登录」也走同一条路：先开设置抽屉，再开扫码面板
  $('#bilNote').onclick = () => {
    const st = S.bil.status;
    if (st && st.loggedIn) return;
    openDrawer($('#dSet'), 'secAcc');
    setTimeout(() => {
      const w = $('#bilQrWrap');
      if (!$('#dSet.show [data-pane="secAcc"].active')) return;
      if (!w.classList.contains('show')) bilQrStart();
      w.scrollIntoView({ block: 'nearest' });
    }, 80);
  };

  window.addEventListener('resize', () => {
    measureScrub();
    // 尺寸每变一次就重新锁一轮（逐帧居中、关掉字号与位移过渡）：
    // 连续 resize（拖动窗口边、系统全屏动画）也不会让歌词在中间态里抖
    lockLyricMotion();
  });
  window.addEventListener('beforeunload', flushSettings);
  if (typeof bindStatsUi === 'function') bindStatsUi();

  window.api.onGlobalKey(id => {
    if (recordingKey || registeringKeys) return;
    if (id === 'toggle') togglePlay();
    else if (id === 'prev') prev();
    else if (id === 'next') next();
    else if (id === 'volUp') stepVolume(0.02);
    else if (id === 'volDown') stepVolume(-0.02);
    else if (id === 'dlyrLock') window.P2?.toggleDlyrLock();
  });
  if (window.api.onPlayerCmd) {
    window.api.onPlayerCmd(cmd => {
      if (cmd === 'toggle') togglePlay();
      else if (cmd === 'prev') prev();
      else if (cmd === 'next') next();
    });
  }
  window.api.onWinState(s => {
    if (s.power) void handleExclusivePower(s.power);
    if (typeof s.fullscreen === 'boolean') applyFs(s.fullscreen);
    if (typeof s.maximized === 'boolean') $('#wMax').title = s.maximized ? '还原' : '最大化';
    if (window.P2?.onWinState(s)) syncFrameVisibility();
  });

  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    ms.setActionHandler('play', () => { if (!S.playing && !exclusivePlayPending()) togglePlay(); });
    ms.setActionHandler('pause', pausePlayback);
    ms.setActionHandler('nexttrack', next);
    ms.setActionHandler('previoustrack', prev);
    ms.setActionHandler('seekto', d => {
      const dur = pbDuration();
      if (typeof d.seekTime === 'number' && Number.isFinite(dur) && dur > 0) {
        pbSeek(clamp(d.seekTime, 0, dur));
      }
    });
    ms.setActionHandler('seekbackward', d => seek(-(d.seekOffset || 10)));
    ms.setActionHandler('seekforward', d => seek(d.seekOffset || 10));
  }
}

function stepVolume(delta) {
  S.settings.volume = clamp(S.settings.volume + delta, 0, 1);
  $('#volRange').value = Math.round(S.settings.volume * 100);
  saveSettings();
  applyPlaybackGain();
}

function renderReplayGainSettings() {
  renderAudioSettings();
  const preamp = S.settings.rgPreamp;
  $('#setRgMode').value = S.settings.replayGain;
  $('#setRgPreamp').value = preamp;
  $('#setRgPreampVal').value = `${preamp > 0 ? '+' : ''}${preamp} dB`;
  $('#setRgBypass').checked = S.settings.rgBypassBitPerfect;
}

function syncAutoFallbackToggle() {
  const sw = $('#swAutoFallback');
  const enabled = S.settings.autoSourceFallback === true;
  sw.classList.toggle('on', enabled);
  sw.setAttribute('aria-checked', String(enabled));
}

function syncBilLyricToggle() {
  const sw = $('#swBilLyric');
  const enabled = S.settings.bilAutoLyric !== false;
  sw.classList.toggle('on', enabled);
  sw.setAttribute('aria-checked', String(enabled));
}

function applyLyricLayout() {
  for (const key of ['Scale', 'Spacing', 'Speed']) {
    const slider = $('#rngLyric' + key);
    slider.value = S.settings['lyric' + key] ?? 100;
    $('#valLyric' + key).textContent = slider.value + '%';
    document.body.style.setProperty('--lyric-' + key.toLowerCase(), Number(slider.value) / 100);
  }
  $('#swWholeLineLrc').classList.toggle('on', S.settings.wholeLineLrc !== false);
  $('#swRoma').classList.toggle('on', !!S.settings.lyricRoma);
  applyTransVisibility();
}

function syncFlowingLight() {
  const enabled = !!S.settings.flowingLight;
  $('#swFlowingLight').classList.toggle('on', enabled);
  for (const key of ['Strength', 'Blur', 'Speed']) {
    const slider = $('#rngFlow' + key);
    const value = S.settings['flow' + key];
    slider.value = Number.isFinite(value) ? value : slider.defaultValue;
    $('#valFlow' + key).textContent = slider.value + '%';
    $('#rowFlow' + key).hidden = !enabled;
  }
  const rate = Number($('#rngFlowSpeed').value) / 100;
  document.body.style.setProperty('--flow-strength', Number($('#rngFlowStrength').value) / 100);
  document.body.classList.toggle('flow-static', rate === 0);
  document.body.classList.toggle('flow-light', enabled);
  // 只调整转速，避免修改动画时长造成封面角度跳变。
  if (enabled) for (const layer of $$('#flowArtwork canvas')) {
    for (const animation of layer.getAnimations()) {
      if (animation.animationName === 'cover-turn') animation.updatePlaybackRate(rate || 1);
    }
  }
  refreshFlowArtwork();
  document.body.classList.toggle('flow-hidden', isPlayerWindowBackground());
}

function syncToggles() {
  syncFlowingLight();
  applyLyricLayout();
  syncModeBtn();
  syncAutoFallbackToggle();
  syncBilLyricToggle();
  $('#swTr').classList.toggle('on', S.settings.lyricTrans !== false);
  const swAutoUpd = $('#swAutoUpd');
  if (swAutoUpd) swAutoUpd.classList.toggle('on', S.settings.autoCheckUpdate !== false);
  const swUsbExcl = $('#swUsbExcl');
  if (swUsbExcl) swUsbExcl.classList.toggle('on', !!S.settings.usbExclusive);
  const usbSub = $('#usbExclSub');
  if (usbSub) {
    usbSub.textContent = S.settings.usbExclusive
      ? '优先使用 WASAPI 独占。设备不可用时可能切回系统混音。'
      : '使用 WASAPI 独占输出，其他应用可能暂时无法发声';
  }
  const swGapless = $('#swGapless');
  if (swGapless) swGapless.classList.toggle('on', !!S.settings.gapless);
  const gapSub = $('#gaplessSub');
  if (gapSub) {
    gapSub.textContent = !S.settings.gapless
      ? '使用 USB 独占时，连续播放同采样率的歌曲'
      : (S.settings.usbExclusive
          ? '同采样率的歌曲可无缝衔接'
          : '开启「USB 独占」后生效');
  }
}

/* 播放设置、设备场景与响度扫描 */
const scenes = window.NckikCore.deviceProfiles;
let lastScene = '', sceneSwitching = false;
const sceneFlags = ['fadeOnPause', 'crossfadeSameAlbumGapless', 'deviceProfilesEnabled', 'deviceSafeVolumeCap'];

function renderAudioSettings() {
  const s = S.settings;
  $('#rgTargetLufs').value = s.rgTargetLufs;
  for (const key of sceneFlags) $('#' + key).checked = s[key];
  $('#crossfadeSec').value = s.crossfadeSec;
  $('#crossfadeSecVal').value = s.crossfadeSec ? s.crossfadeSec + ' 秒' : '关闭';
  $('#deviceSafeVolumeMax').value = Math.round(s.deviceSafeVolumeMax * 100);
  $('#deviceSafeVolumeMaxVal').value = $('#deviceSafeVolumeMax').value + '%';
  const list = $('#deviceProfiles');
  list.replaceChildren();
  for (const [name, p] of Object.entries(s.deviceProfiles)) {
    const row = document.createElement('div'), label = document.createElement('span');
    const volume = Number.isFinite(p.volume) ? Math.round(p.volume * 100) + '%' : '沿用音量';
    const rg = { track: '单曲', album: '专辑', off: '关闭' }[p.replayGain] || '沿用';
    const exclusive = { on: '开', off: '关' }[p.exclusive] || '沿用';
    label.textContent = [name, volume, 'PEQ ' + (p.peqPresetId || '沿用'), 'ReplayGain ' + rg, '独占 ' + exclusive].join(' · ');
    const remove = document.createElement('button');
    remove.className = 'keychip';
    remove.textContent = '删除';
    remove.onclick = () => {
      delete s.deviceProfiles[name];
      delete s.peq.devicePresets[peqCore.deviceName(name)];
      saveSettings();
      syncPeq();
      renderAudioSettings();
    };
    row.append(label, remove);
    list.append(row);
  }
}

function syncScenePresets() {
  const s = S.settings;
  for (const [name, p] of Object.entries(s.deviceProfiles)) {
    const id = s.peq.devicePresets[peqCore.deviceName(name)];
    if (id === p.peqPresetId) continue;
    if (id) p.peqPresetId = id;
    else delete p.peqPresetId;
    if (Object.keys(p).length === 1) delete s.deviceProfiles[name];
    else p.updatedAt = Date.now();
  }
  s.deviceProfiles = scenes.normalizeDeviceProfiles(s.deviceProfiles, s.peq.devicePresets);
  renderAudioSettings();
}

function rememberDeviceScene(name = peqDeviceName(peqUsesExclusive())) {
  const s = S.settings, key = scenes.normalizeDeviceKey(name);
  const peqPresetId = effectivePeq(peqUsesExclusive()).preset.id;
  s.deviceProfiles = scenes.mergeDeviceProfiles(s.deviceProfiles, { [key]: {
    volume: s.volume, peqPresetId, replayGain: s.replayGain,
    exclusive: s.usbExclusive ? 'on' : 'off', updatedAt: Date.now()
  } });
  s.peq.devicePresets[peqCore.deviceName(name)] = peqPresetId;
  saveSettings();
  syncPeq();
  renderAudioSettings();
  toast('已记住 ' + name);
}

const physicalName = name => scenes.normalizeDeviceKey(name).replace(/^(默认|default|communications|通信)\s*[-–—]\s*/, '');

function sceneProfile(key) {
  const s = S.settings;
  if (!s.deviceProfilesEnabled) return null;
  if (Object.hasOwn(s.deviceProfiles, key)) return s.deviceProfiles[key];
  return Object.entries(s.deviceProfiles).find(([name]) => physicalName(name) === physicalName(key))?.[1];
}

function sceneVolume(key, profile, usb) {
  const s = S.settings;
  const deviceKind = usb || /usb|dac|解码器/.test(key) ? 'usb'
    : /bluetooth|蓝牙|airpods|buds/.test(key) ? 'bluetooth'
    : /head(phone|set)|耳机|耳麦|wired|有线/.test(key) ? 'wired' : 'other';
  return scenes.resolveDeviceVolume({ profile, currentVolume: s.volume, deviceKind,
    safeCapEnabled: s.deviceSafeVolumeCap, safeCapMax: s.deviceSafeVolumeMax });
}

// 主动切换前先下降到安全电平，避免新端点先以旧音量出声。
function protectNewOutput(name) {
  const key = scenes.normalizeDeviceKey(name), s = S.settings;
  if (!key || key === lastScene) return;
  const profile = sceneProfile(key);
  const level = sceneVolume(key, profile, false);
  if (level >= s.volume) return;
  s.volume = level;
  $('#volRange').value = Math.round(level * 100);
  applyPlaybackGain();
  if (!Number.isFinite(profile?.volume)) toast('安全音量上限 ' + Math.round(level * 100) + '%');
}

function restoreDeviceScene(name, usb = false) {
  const s = S.settings, key = scenes.normalizeDeviceKey(name);
  if (!key || key === lastScene || sceneSwitching) return;
  const initial = !lastScene;
  lastScene = key;
  const profile = sceneProfile(key);
  if (initial && !profile && !usb) return;
  const volume = sceneVolume(key, profile, usb);
  if (!profile && volume === s.volume) return;
  if (!Number.isFinite(profile?.volume) && volume < s.volume) toast('已将新设备音量限制为 ' + Math.round(volume * 100) + '%');
  s.volume = volume;
  $('#volRange').value = Math.round(volume * 100);
  if (profile?.peqPresetId) s.peq.devicePresets[peqCore.deviceName(name)] = profile.peqPresetId;
  if (profile?.replayGain && profile.replayGain !== 'inherit') s.replayGain = profile.replayGain;
  applyPlaybackGain();
  renderReplayGainSettings();
  saveSettings();
  if (['on','off'].includes(profile?.exclusive) && (profile.exclusive === 'on') !== s.usbExclusive) {
    sceneSwitching = true;
    const on = profile.exclusive === 'on';
    switchSceneBackend(on, key).catch(e => toast('恢复输出设备失败 · ' + e.message))
      .finally(() => { sceneSwitching = false; });
  }
}

async function switchSceneBackend(on, key) {
  const s = S.settings;
  const matches = name => physicalName(name) === physicalName(key);
  if (on) {
    const endpoints = await window.api.exclDevices();
    const endpoint = endpoints.devices?.find(d => matches(d.name));
    if (!endpoint) throw Error('未找到匹配的独占端点');
    s.exclusiveDeviceId = endpoint.id;
  } else {
    const output = S.devices.find(d => matches(d.label));
    if (!output) throw Error('未找到匹配的混音设备');
    await (rhythm.context || audio).setSinkId(output.deviceId);
    s.sinkId = output.deviceId;
  }
  await toggleUsbExclusive(on);
}

const decoding = new Set();
async function decodeLoudness({ id, bytes, rate, startSec = 0, endSec = Infinity }) {
  decoding.add(id);
  let result = null;
  try {
    const ctx = new OfflineAudioContext(2, 1, rate >= 8000 && rate <= 96000 ? rate : 48000);
    const buffer = await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const channels = buffer.numberOfChannels;
    const data = Array.from({ length: channels }, (_, i) => buffer.getChannelData(i));
    const analyzer = new window.NckikCore.loudness.LoudnessAnalyzer(buffer.sampleRate, channels);
    const chunk = new Float32Array(channels * 16384);
    const end = Math.min(buffer.length, Math.round(endSec * buffer.sampleRate));
    for (let i = Math.round(startSec * buffer.sampleRate); i < end; i += 16384) {
      if (!decoding.has(id)) return;
      const frames = Math.min(16384, end - i);
      for (let j = 0; j < frames; j++) for (let c = 0; c < channels; c++) chunk[j * channels + c] = data[c][i + j];
      analyzer.processInterleaved(chunk, frames);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    result = analyzer.finish();
  } catch {} finally {
    if (decoding.delete(id)) window.api.loudnessDecoded(id, result);
  }
}

async function startLoudnessScan(mode, tracks = []) {
  try {
    await persistLibrary();
    await window.api.scanLoudness({ mode, paths: tracks.map(t => t.path), target: S.settings.rgTargetLufs });
  } catch (e) { toast('扫描失败 · ' + e.message); }
}

function bindAudioSettings() {
  renderAudioSettings();
  $('#rememberDevice').onclick = () => rememberDeviceScene();
  for (const key of [...sceneFlags, 'crossfadeSec', 'deviceSafeVolumeMax', 'rgTargetLufs']) {
    const input = $('#' + key);
    input[input.type === 'range' ? 'oninput' : 'onchange'] = () => {
      S.settings[key] = input.type === 'checkbox' ? input.checked : Number(input.value) / (key === 'deviceSafeVolumeMax' ? 100 : 1);
      if (key === 'fadeOnPause') applyPlaybackGain();
      if (key === 'crossfadeSec' || key === 'crossfadeSameAlbumGapless') cancelCrossfade();
      if (key === 'deviceProfilesEnabled' && input.checked) { lastScene = ''; loadDevices(); }
      renderAudioSettings();
      saveSettings();
    };
  }
  $('#scanMissing').onclick = () => startLoudnessScan('missing');
  $('#scanAll').onclick = () => startLoudnessScan('all');
  window.api.onLoudnessDecode(decodeLoudness);
  window.api.onLoudnessAbort(id => decoding.delete(id));
  window.api.onLoudnessRetry(async ({ id, file, tags }) => {
    let ok = false;
    try {
      const track = resolveTrack(file);
      if (!track || isCueTrackPath(file) || track.cueFile) return;
      if (curTrack()?.path !== file && qTrack(S.excl.queuedIndex)?.path !== file) return;
      cancelCrossfade();
      await updateLocalTags(track, tags);
      ok = true;
    } catch {} finally { window.api.loudnessRetried(id, ok); }
  });
  window.api.onLoudnessUpdate(patch => {
    const local = S.libIndex.get(patch.path) || S.tracks.find(t => t.path === patch.path);
    const playing = playbackTrackOf(curTrack());
    for (const t of [local, S.q[queueIndexOf(patch.path)]?.t, playing]) {
      if (t?.path === patch.path) Object.assign(t, patch);
    }
    detailPrefetch.delete(patch.path);
    S.libDirty = true;
    if (playing?.path === patch.path || S.excl.queuedKey === patch.path) applyPlaybackGain();
  });
  window.api.onLoudnessProgress(({ jobId, status, done, total, currentTitle, written, skipped, failed }) => {
    const running = status === 'running';
    $('#scanStatus').hidden = false;
    $('#scanAll').disabled = $('#scanMissing').disabled = running;
    $('#scanCancel').hidden = !running;
    $('#scanCancel').onclick = () => window.api.cancelLoudness(jobId);
    $('#scanProgress').max = total || 1;
    $('#scanProgress').value = done;
    const label = running ? '扫描中 ' + currentTitle : status === 'cancelled' ? '已取消' : '扫描完成';
    $('#scanText').textContent = label + ' · ' + done + '/' + total + ' · 写入 ' + written + ' · 跳过 ' + skipped + ' · 失败 ' + failed;
    if (!running) toast($('#scanText').textContent);
  });
}

// 保留原生选择框作为唯一数据源。顶层列表避开滚动容器裁剪，也适用于动态生成的均衡器频段。
function bindSettingsSelects() {
  const root = $('#popSet');
  if (!HTMLElement.prototype.showPopover) return;
  const menu = document.createElement('div');
  menu.id = 'settingsOptions';
  menu.popover = 'manual';
  menu.setAttribute('role', 'listbox');
  $('#dSet').append(menu);
  let field = null, active = -1, prefix = '', typedAt = 0;
  const enabled = option => !option.matches(':disabled, [hidden]') && !option.closest('optgroup[hidden]');
  const watch = new MutationObserver(() => {
    if (field && (!$('#dSet').classList.contains('show') || !field.isConnected || !field.getClientRects().length || field.disabled)) close();
  });
  function close() {
    if (!field) return;
    watch.disconnect();
    field.removeAttribute('aria-activedescendant');
    field.removeAttribute('aria-controls');
    field.setAttribute('aria-expanded', 'false');
    field = null;
    prefix = '';
    menu.hidePopover();
    menu.replaceChildren();
  }
  function highlight(index) {
    const item = menu.children[index];
    if (index === active || !item || item.getAttribute('aria-disabled') === 'true') return;
    menu.children[active]?.classList.remove('active');
    active = index;
    item.classList.add('active');
    field.setAttribute('aria-activedescendant', item.id);
    item.scrollIntoView({ block: 'nearest' });
  }
  function commit() {
    const target = field, option = menu.children[active]?.option;
    close();
    if (!option || !enabled(option) || !target.contains(option) || target.disabled || option.selected) return;
    target.selectedIndex = option.index;
    for (const type of ['input', 'change']) target.dispatchEvent(new Event(type, { bubbles: true }));
  }
  function open(select) {
    close();
    if (!select || select.disabled || select.multiple || select.size > 1) return;
    select.focus({ preventScroll: true });
    const choices = Array.from(select.options).filter(o => !o.hidden && !o.closest('optgroup[hidden]'));
    if (!choices.some(enabled)) return;
    field = select;
    active = -1;
    menu.setAttribute('aria-label', select.getAttribute('aria-label') || select.labels?.[0]?.querySelector('.k')?.textContent || '选项');
    choices.forEach((option, index) => {
      const row = document.createElement('div');
      row.option = option;
      row.id = 'settingsChoice' + index;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(option.selected));
      row.setAttribute('aria-disabled', String(!enabled(option)));
      row.textContent = option.label;
      row.onpointermove = () => highlight(index);
      row.onclick = () => { if (enabled(option)) { highlight(index); commit(); } };
      menu.append(row);
    });
    select.setAttribute('aria-controls', menu.id);
    select.setAttribute('aria-expanded', 'true');
    const r = select.getBoundingClientRect();
    menu.style.minWidth = Math.min(innerWidth - 24, Math.max(132, r.width)) + 'px';
    menu.style.maxHeight = 'min(320px, calc(100vh - 24px))';
    menu.showPopover();
    const above = r.top - 16, below = innerHeight - r.bottom - 16;
    const flip = menu.offsetHeight > below && above > below;
    menu.style.maxHeight = Math.min(320, flip ? above : below) + 'px';
    menu.style.left = Math.max(12, Math.min(r.right - menu.offsetWidth, innerWidth - 12 - menu.offsetWidth)) + 'px';
    menu.style.top = (flip ? r.top - menu.offsetHeight - 5 : r.bottom + 5) + 'px';
    const selected = choices.findIndex(o => o.selected && enabled(o));
    highlight(selected < 0 ? choices.findIndex(enabled) : selected);
    watch.observe($('#dSet'), { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'disabled', 'class'] });
  }
  root.addEventListener('mousedown', event => {
    if (event.button || !event.target.matches('select:not([multiple])') || event.target.size > 1) return;
    event.preventDefault();
    if (event.target === field) close();
    else open(event.target);
  });
  menu.addEventListener('mousedown', event => event.preventDefault());
  document.addEventListener('pointerdown', event => {
    if (field && field !== event.target && !menu.contains(event.target)) close();
  }, true);
  root.addEventListener('focusout', event => { if (event.target === field) close(); });
  $('#setBody').addEventListener('scroll', close, true);
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);
  root.addEventListener('keydown', event => {
    if (!event.target.matches('select') || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (!field) {
      if (!['Enter', ' ', 'F4', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      open(event.target);
      return;
    }
    if (event.key === 'Tab') { close(); return; }
    event.preventDefault();
    event.stopPropagation();
    if (['Escape', 'F4'].includes(event.key)) return close();
    if (['Enter', ' '].includes(event.key)) return commit();
    const rows = Array.from(menu.children);
    const valid = rows.filter(row => enabled(row.option));
    if (!valid.length) return close();
    const pos = valid.indexOf(rows[active]);
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -valid.length, End: valid.length, PageDown: 7, PageUp: -7 }[event.key];
    if (step) return highlight(rows.indexOf(valid[clamp(pos + step, 0, valid.length - 1)]));
    if (event.key.length !== 1) return;
    const now = performance.now();
    prefix = (now - typedAt < 700 ? prefix : '') + event.key.toLowerCase();
    typedAt = now;
    const match = valid.find(row => row.textContent.toLowerCase().startsWith(prefix));
    if (match) highlight(rows.indexOf(match));
  });
}
