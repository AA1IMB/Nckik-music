'use strict';
/**
 * P2 形态扩展与桌面生态模块（渲染层）
 * - 紧凑迷你模式（Mini Player）
 * - 桌面悬浮歌词联动（逐字进度推送 + 穿透锁定）
 * - 任务栏播放进度条（低频节流同步）
 * - 睡眠定时（定时停播 / 播完当前曲停止）
 * - 省电 / 低动效模式、关闭到托盘选项、Windows 提权提醒
 */
(function initP2Module() {
  const P2 = {
    mini: false,
    dlyrOpen: false,
    dlyrLocked: false,
    minimized: false,
    hiddenWin: false,
    winBg: document.hidden,
    bgDlyrTimer: 0,
    sleepMode: 'off',       // 'off' | 'track' | 'minutes'
    sleepEndAt: 0,
    sleepTimer: 0,
    lastTbAt: 0,
    lastTbMode: '',
    lastDlyrAt: 0,
    lastDlyrKey: ''
  };

  function el(s) { return document.querySelector(s); }

  const miniT = el('#miniT'), miniS = el('#miniS');
  const miniCov = el('#miniCov'), miniImg = el('#miniImg'), miniPh = el('#miniPh');
  const miniIcPlay = el('#miniIcPlay'), miniIcPause = el('#miniIcPause'), miniFill = el('#miniFill');
  let lastMiniCoverPath, lastMiniCoverArt, lastMiniPlaying, lastMiniPh;

  /* ---------------- 省电 / 低动效模式 ---------------- */
  function applyLowMotion() {
    const on = !!(S.settings && S.settings.lowMotion);
    document.body.classList.toggle('low-motion', on);
    const sw = el('#swLowMotion');
    if (sw) sw.classList.toggle('on', on);
    syncThemeMotion();
  }

  /* ---------------- 关闭行为（退出 / 最小化到托盘） ---------------- */
  function syncCloseActionUI() {
    const act = (S.settings && S.settings.closeAction === 'tray') ? 'tray' : 'exit';
    document.querySelectorAll('#segClose b').forEach(b => b.classList.toggle('on', b.dataset.c === act));
  }

  /* ---------------- 任务栏播放进度条 ---------------- */
  function syncTaskbarProgress(t, force = false) {
    if (!window.api || !window.api.setTaskbarProgress) return;
    const enabled = !S.settings || S.settings.taskbarProgress !== false;
    const dur = typeof pbDuration === 'function' ? pbDuration() : (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0);
    const hasTrack = !!curTrack() && dur > 0;
    if (!enabled || !hasTrack) {
      if (P2.lastTbMode !== 'none' || force) {
        P2.lastTbMode = 'none';
        window.api.setTaskbarProgress({ progress: -1, mode: 'none' });
      }
      return;
    }
    const mode = S.playing ? 'normal' : 'paused';
    const now = Date.now();
    if (!force && mode === P2.lastTbMode && (now - P2.lastTbAt) < 1200) return;
    P2.lastTbAt = now;
    P2.lastTbMode = mode;
    const cur = t != null ? Number(t) : (typeof pbTime === 'function' ? pbTime() : (audio.currentTime || 0));
    window.api.setTaskbarProgress({ progress: clamp(cur / dur, 0, 1), mode });
  }

  /* ---------------- 紧凑迷你模式 ---------------- */
  const miniSeek = el('#miniSeek'), miniPreview = el('#miniPreview');
  let miniPress = null;
  let previewSequence = -1;
  function miniTarget(x, width) {
    const duration = pbDuration();
    if (!P2.mini || switchingStream || !Number.isFinite(duration) || duration <= 0 || !(width > 0)) return null;
    const target = clamp(x / width, 0, 1) * duration;
    if (S.excl?.active) return window.api?.exclSeek ? target : null;
    // 分轨显示相对时间，浏览器的可定位范围使用原文件时间。
    if (!audio.readyState || audio.error || heldPosition()) return null;
    const absolute = (sharedCue?.start || 0) + target;
    for (let i = 0; i < audio.seekable.length; i++) {
      if (absolute >= audio.seekable.start(i) && absolute <= audio.seekable.end(i)) return target;
    }
    return null;
  }

  function clearMiniPreview() {
    miniPress = null;
    miniSeek.classList.remove('ready');
    miniPreview.hidden = true;
  }

  function bindMiniSeek() {
    if (!miniSeek || !miniPreview) return;
    let edge = 0;
    function preview(e) {
      const rect = miniSeek.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const target = miniTarget(x, rect.width);
      if (target == null) { clearMiniPreview(); return null; }
      previewSequence = loadSeq;
      const time = fmt(target);
      if (miniPreview.hidden || miniPreview.textContent !== time) {
        miniSeek.classList.add('ready');
        miniPreview.textContent = time;
        miniPreview.hidden = false;
        edge = miniPreview.offsetWidth / 2 + 4;
      }
      miniPreview.style.left = clamp(x, edge, rect.width - edge) + 'px';
      return target;
    }
    miniSeek.onpointermove = e => {
      if (miniPress && Math.hypot(e.clientX - miniPress.x, e.clientY - miniPress.y) > 4) miniPress = null;
      preview(e);
    };
    miniSeek.onpointerdown = e => {
      if (e.button === 0 && preview(e) != null) {
        miniPress = { x: e.clientX, y: e.clientY, id: e.pointerId, seq: loadSeq };
      }
    };
    miniSeek.onpointerup = e => {
      const down = miniPress;
      miniPress = null;
      if (!down || down.id !== e.pointerId || down.seq !== loadSeq || e.button !== 0 ||
          Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      const target = preview(e);
      if (target != null) pbSeek(target);
    };
    miniSeek.onpointerleave = miniSeek.onpointercancel = clearMiniPreview;
    window.addEventListener('blur', clearMiniPreview);
  }

  function applyMiniState(on) {
    if (miniSeek && miniPreview) clearMiniPreview();
    P2.mini = !!on;
    document.body.classList.toggle('mini', P2.mini);
    if (typeof resetFullscreenIdle === 'function') resetFullscreenIdle();
    syncThemeMotion();
    const btn = el('#btnMini');
    if (btn) btn.title = P2.mini ? '还原主窗口 (M)' : '迷你模式 (M)';
    if (P2.mini) {
      closeDrawers();
      closePops();
      // 暂停进入迷你窗口时可能没有下一帧，立即同步播放头。
      syncMiniProgress(pbTime());
      syncMiniUI();
    } else {
      measureScrub();
      if (S.lastLy >= 0) setTimeout(() => centerLine(S.lastLy), 60);
    }
  }

  async function setMini(on) {
    if (!window.api || !window.api.winMini) return false;
    try {
      const state = await window.api.winMini(!!on);
      applyMiniState(state);
      return state;
    } catch { return P2.mini; }
  }

  function toggleMini() { return setMini(!P2.mini); }

  function syncMiniUI(showLyric = false) {
    if (miniPreview && !miniPreview.hidden && (previewSequence !== loadSeq || switchingStream)) clearMiniPreview();
    const k = curTrack();
    const title = k ? (k.title || '未知曲目') : '未播放';
    if (miniT && miniT.textContent !== title) miniT.textContent = title;
    if (miniS) {
      const sub = showLyric && S.lyrics.length
        ? (S.lyrics[Math.max(0, S.lastLy)]?.text || (k ? title : 'Nckik′s music'))
        : (k ? ([k.artist, k.album].filter(Boolean).join(' · ') || '未知艺人') : 'Nckik′s music');
      if (miniS.textContent !== sub) miniS.textContent = sub;
    }
    if (miniCov && miniImg) {
      const path = k ? k.path : '';
      const art = k ? playbackCover(k) : null;
      if (path !== lastMiniCoverPath || art !== lastMiniCoverArt) {
        lastMiniCoverPath = path;
        lastMiniCoverArt = art;
        miniCov.classList.toggle('art', !!art);
        if (art) miniImg.src = art;
        else miniImg.removeAttribute('src');
      }
      if (!art && miniPh) {
        const ph = (k?.title || '♪').slice(0, 1);
        if (ph !== lastMiniPh) miniPh.textContent = lastMiniPh = ph;
      }
    }
    const playing = !!S.playing;
    if (playing !== lastMiniPlaying) {
      lastMiniPlaying = playing;
      if (miniIcPlay) miniIcPlay.style.display = playing ? 'none' : 'block';
      if (miniIcPause) miniIcPause.style.display = playing ? 'block' : 'none';
    }
  }

  /* ---------------- 桌面悬浮歌词 ---------------- */
  function syncDlyrControls() {
    const sw = el('#swDlyr');
    const swLock = el('#swDlyrLock');
    if (sw) sw.classList.toggle('on', P2.dlyrOpen);
    if (swLock) swLock.classList.toggle('on', P2.dlyrLocked);
  }

  function getDlyrStyle() {
    return M7Settings.normalizeDlyrStyle(S.settings?.dlyrStyle);
  }

  function syncDlyrStyleControls(style) {
    el('#rngDlyrSize').value = style.fontSize;
    el('#valDlyrSize').value = `${style.fontSize} px`;
    const opacity = Math.round(style.opacity * 100);
    el('#rngDlyrOp').value = opacity;
    el('#valDlyrOp').value = `${opacity}%`;
    const dual = el('#swDlyrDual');
    dual.classList.toggle('on', style.dualLine);
    dual.setAttribute('aria-checked', String(style.dualLine));
    for (const button of document.querySelectorAll('#segDlyrColor [data-mode]')) {
      const active = button.dataset.mode === style.colorMode;
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
    }
    const color = el('#inpDlyrColor');
    color.value = style.customColor;
    color.disabled = style.colorMode !== 'custom';
  }

  function applyDlyrStyle(patch) {
    const style = M7Settings.normalizeDlyrStyle({ ...getDlyrStyle(), ...patch });
    S.settings.dlyrStyle = style;
    syncDlyrStyleControls(style);
    saveSettings();
    pushDlyr(pbTime(), true);
    return style;
  }

  async function toggleDlyr(want) {
    if (!window.api || !window.api.dlyrOpen) return null;
    const opts = {
      locked: !!(S.settings && S.settings.dlyrLocked),
      bounds: (S.settings && S.settings.dlyrBounds) || null
    };
    const r = typeof want === 'boolean'
      ? (want ? await window.api.dlyrOpen(opts) : await window.api.dlyrClose())
      : await window.api.dlyrToggle(opts);
    if (r && r.ok) {
      P2.dlyrOpen = !!r.open;
      P2.dlyrLocked = !!r.locked;
      syncDlyrControls();
      syncDlyr();
    }
    return r;
  }

  async function setDlyrLock(on) {
    const locked = !!on;
    P2.dlyrLocked = locked;
    if (S.settings) {
      S.settings.dlyrLocked = locked;
      saveSettings();
    }
    syncDlyrControls();
    if (window.api && window.api.dlyrLock) {
      try { await window.api.dlyrLock(locked); } catch {}
    }
  }

  const toggleDlyrLock = () => setDlyrLock(!P2.dlyrLocked);

  function calcLineSnapshot(t) {
    const k = curTrack();
    const title = k ? (k.title || '未知曲目') : 'Nckik′s music';
    const artist = k ? (k.artist || '') : '';
    if (!S.lyrics.length) {
      return { text: title, tr: artist, nextText: '', progress: 0, lineIndex: -1 };
    }
    const curT = t != null ? Number(t) : (typeof pbTime === 'function' ? pbTime() : (audio.currentTime || 0));
    const lt = curT + curLyricOffset();
    const idx = Math.max(0, typeof currentLineIndex === 'function' ? currentLineIndex(lt) : S.lastLy);
    const line = S.lyrics[idx];
    if (!line) return { text: title, tr: artist, nextText: '', progress: 0, lineIndex: -1 };
    const tr = (S.settings && S.settings.lyricTrans === false) ? '' : String(line.tr || '').trim();
    const nextText = String(S.lyrics[idx + 1]?.text || '').trim();
    const pct = window.NckikCore.lyrics.computeLineProgress(line.chars, lt);
    return { text: line.text || title, tr, nextText, progress: pct, lineIndex: idx };
  }

  function pushDlyr(t, force = false) {
    if (!P2.dlyrOpen || !window.api || !window.api.dlyrPush) return;
    const now = Date.now();
    if (!force && (now - P2.lastDlyrAt) < 70) return;
    const snap = calcLineSnapshot(t);
    const k = curTrack();
    const accent = S.accentInk || S.accent || '#8ab4ff';
    const style = getDlyrStyle();
    const trackPath = k?.path || '';
    const lowMotion = S.settings?.lowMotion === true;
    const key = JSON.stringify([trackPath, snap.lineIndex, snap.text, snap.tr, snap.nextText,
      Math.round(snap.progress), S.playing, accent, style, lowMotion]);
    if (!force && key === P2.lastDlyrKey) return;
    P2.lastDlyrAt = now;
    P2.lastDlyrKey = key;
    window.api.dlyrPush({
      ...snap,
      trackPath,
      title: k ? (k.title || '') : '',
      artist: k ? (k.artist || '') : '',
      playing: !!S.playing,
      lowMotion,
      accent,
      style,
      locked: P2.dlyrLocked
    });
  }

  function syncBgDlyrLoop() {
    if (!P2.dlyrOpen || !P2.winBg || pbPaused()) {
      if (P2.bgDlyrTimer) clearInterval(P2.bgDlyrTimer);
      P2.bgDlyrTimer = 0;
      return;
    }
    if (P2.bgDlyrTimer) return;
    P2.bgDlyrTimer = setInterval(() => {
      const t = typeof clockNow === 'function' ? clockNow(performance.now()) : pbTime();
      pushDlyr(t, false);
      syncTaskbarProgress(t, false);
    }, 75);
  }

  function syncDlyr(t) {
    syncBgDlyrLoop();
    pushDlyr(t, true);
  }

  function syncWinVisibility() {
    const wasBg = P2.winBg;
    P2.winBg = document.hidden || P2.minimized || P2.hiddenWin;
    syncBgDlyrLoop();
    const changed = wasBg !== P2.winBg;
    if (changed) pushDlyr(undefined, true);
    return changed;
  }

  /* ---------------- 睡眠定时 ---------------- */
  function fmtRemain(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function syncSleepUI() {
    const setVal = el('#setSleep');
    let label = '已关闭';
    let activeKey = 'off';
    if (P2.sleepMode === 'track') {
      label = '播完当前曲停止';
      activeKey = 'track';
    } else if (P2.sleepMode === 'minutes' && P2.sleepEndAt > Date.now()) {
      label = '剩余 ' + fmtRemain(P2.sleepEndAt - Date.now());
      activeKey = String(P2.sleepMins || '');
    }
    el('#sleepExtend').hidden = P2.sleepMode !== 'minutes';
    if (setVal) setVal.textContent = label;
    document.querySelectorAll('#sleepChips .sleep-chip').forEach(b => {
      b.classList.toggle('on', b.dataset.sleep === activeKey);
    });
  }

  function clearSleepTimer() {
    setSleepLevel(1);
    clearInterval(P2.sleepTimer);
    P2.sleepTimer = 0;
    P2.sleepMode = 'off';
    P2.sleepEndAt = 0;
    P2.sleepMins = 0;
    syncSleepUI();
  }

  function triggerSleepStop(msg) {
    cancelCrossfade();
    cancelAudioFade();
    if (S.excl.active) {
      S.excl.playing = S.playing = false;
      syncPlayIcon();
      stopFrame();
      renderFrameOnce();
      window.api.exclPause().catch(() => {});
    } else audio.pause();
    clearSleepTimer();
    toast(msg || '睡眠定时已到，已暂停播放', 3200);
  }

  function setSleep(val) {
    if (val && val !== 'off' && val !== 'track' && (!Number.isInteger(+val) || +val < 1 || +val > 240)) {
      toast('请输入 1–240 之间的整数分钟');
      return;
    }
    setSleepLevel(1);
    clearInterval(P2.sleepTimer);
    P2.sleepTimer = 0;
    if (!val || val === 'off') {
      clearSleepTimer();
      toast('已关闭睡眠定时');
      return;
    }
    if (val === 'track') {
      cancelCrossfade();
      P2.sleepMode = 'track';
      P2.sleepEndAt = 0;
      P2.sleepMins = 0;
      if (typeof clearGaplessQueue === 'function') clearGaplessQueue();
      syncSleepUI();
      toast('将在当前曲目播完后停止播放');
      return;
    }
    const mins = Number(val);
    if (!Number.isFinite(mins) || mins <= 0) return;
    P2.sleepMode = 'minutes';
    P2.sleepMins = mins;
    P2.sleepEndAt = Date.now() + mins * 60 * 1000;
    syncSleepUI();
    toast(`睡眠定时：${mins} 分钟后停止播放`);
    P2.sleepTimer = setInterval(() => {
      if (P2.sleepMode !== 'minutes') { clearInterval(P2.sleepTimer); P2.sleepTimer = 0; return; }
      const remaining = (P2.sleepEndAt - Date.now()) / 1000;
      setSleepLevel(window.NckikCore.playbackFade.sleepFadeGain(remaining, 15));
      if (remaining <= 0) {
        triggerSleepStop('睡眠定时已到，已暂停播放');
        return;
      }
      syncSleepUI();
    }, 100);
  }

  /* ---------------- 生命周期与事件接线 ---------------- */
  function syncMiniProgress(t) {
    const dur = pbDuration();
    if (miniFill) miniFill.style.transform = 'scaleX(' + (dur ? clamp((t || 0) / dur, 0, 1).toFixed(4) : '0') + ')';
  }

  function onFrame(t) {
    if (P2.mini) {
      syncMiniProgress(t);
      syncMiniUI(true);
    }
    if (P2.dlyrOpen) pushDlyr(t, false);
    syncTaskbarProgress(t, false);
  }

  function onTrackEnded() {
    if (P2.sleepMode === 'track') {
      clearSleepTimer();
      if (S.excl && S.excl.active) {
        S.excl.playing = false;
        if (window.api && window.api.exclPause) window.api.exclPause().catch(() => {});
      } else if (!audio.paused) { try { audio.pause(); } catch {} }
      S.playing = false;
      syncPlayIcon();
      stopFrame();
      renderFrameOnce();
      persistPos(true);
      toast('当前曲目已播完，睡眠定时已停止播放', 3200);
      return true;
    }
    return false;
  }

  function onWinState(s) {
    if (!s) return false;
    if (typeof s.mini === 'boolean') applyMiniState(s.mini);
    if (typeof s.minimized === 'boolean') P2.minimized = s.minimized;
    if (typeof s.hidden === 'boolean') P2.hiddenWin = s.hidden;
    return syncWinVisibility();
  }

  function bindUI() {
    bindMiniSeek();
    const btnMini = el('#btnMini');
    if (btnMini) btnMini.onclick = () => toggleMini();
    if (miniCov) miniCov.onclick = () => setMini(false);
    const miniExp = el('#miniExpand');
    if (miniExp) miniExp.onclick = () => setMini(false);
    const miniCls = el('#miniClose');
    if (miniCls) miniCls.onclick = () => window.api.winClose();
    const miniPrev = el('#miniPrev');
    if (miniPrev) miniPrev.onclick = () => prev();
    const miniPlay = el('#miniPlay');
    if (miniPlay) miniPlay.onclick = () => togglePlay();
    const miniNext = el('#miniNext');
    if (miniNext) miniNext.onclick = () => next();

    const swDlyr = el('#swDlyr');
    if (swDlyr) swDlyr.onclick = () => toggleDlyr(!P2.dlyrOpen);
    const swDlyrLock = el('#swDlyrLock');
    if (swDlyrLock) swDlyrLock.onclick = toggleDlyrLock;
    el('#rngDlyrSize').oninput = e => applyDlyrStyle({ fontSize: e.target.valueAsNumber });
    el('#rngDlyrOp').oninput = e => applyDlyrStyle({ opacity: e.target.valueAsNumber / 100 });
    el('#swDlyrDual').onclick = () => applyDlyrStyle({ dualLine: !getDlyrStyle().dualLine });
    for (const button of document.querySelectorAll('#segDlyrColor [data-mode]')) {
      button.onclick = () => applyDlyrStyle({ colorMode: button.dataset.mode });
    }
    el('#inpDlyrColor').oninput = e => applyDlyrStyle({ customColor: e.target.value });
    window.api?.onPlayerCmd?.(cmd => {
      if (cmd === 'dlyr:font-up' || cmd === 'dlyr:font-down') {
        const step = cmd === 'dlyr:font-up' ? 2 : -2;
        applyDlyrStyle({ fontSize: getDlyrStyle().fontSize + step });
      }
    });

    el('#sleepSet').onclick = () => setSleep(el('#sleepMinutes').value || ' ');
    el('#sleepExtend').onclick = () => {
      if (P2.sleepMode !== 'minutes') return;
      P2.sleepEndAt += 600000;
      P2.sleepMins += 10;
      setSleepLevel(1);
      syncSleepUI();
    };
    const sleepChips = el('#sleepChips');
    if (sleepChips) {
      sleepChips.onclick = (e) => {
        const b = e.target.closest('.sleep-chip');
        if (!b) return;
        setSleep(b.dataset.sleep);
      };
    }

    const swLow = el('#swLowMotion');
    if (swLow) {
      swLow.onclick = () => {
        S.settings.lowMotion = !S.settings.lowMotion;
        applyLowMotion();
        saveSettings();
        syncDlyr();
      };
    }

    const swTb = el('#swTaskbarProg');
    if (swTb) {
      swTb.onclick = () => {
        S.settings.taskbarProgress = !(S.settings.taskbarProgress !== false);
        swTb.classList.toggle('on', S.settings.taskbarProgress);
        saveSettings();
        syncTaskbarProgress(audio.currentTime || 0, true);
      };
    }

    document.querySelectorAll('#segClose b').forEach(b => {
      b.onclick = () => {
        const v = b.dataset.c === 'tray' ? 'tray' : 'exit';
        S.settings.closeAction = v;
        syncCloseActionUI();
        // 关闭行为须立即通知主进程，避免用户切完立刻点 × 落在 200ms 防抖窗口内
        if (window.api && window.api.setSettings) window.api.setSettings(S.settings).catch(() => {});
        else saveSettings();
        toast(v === 'tray' ? '点击关闭按钮将最小化到系统托盘' : '点击关闭按钮将直接退出播放器');
      };
    });

    if (window.api && window.api.onDlyrState) {
      window.api.onDlyrState(st => {
        if (!st || typeof st !== 'object') return;
        P2.dlyrOpen = !!st.open;
        if (typeof st.locked === 'boolean') {
          P2.dlyrLocked = st.locked;
          if (S.settings.dlyrLocked !== st.locked) {
            S.settings.dlyrLocked = st.locked;
            saveSettings();
          }
        }
        if (st.bounds && S.settings) {
          S.settings.dlyrBounds = st.bounds;
          saveSettings();
        }
        syncDlyrControls();
        syncDlyr();
      });
    }
  }

  let initialized = false;
  function syncSettings() {
    P2.dlyrLocked = !!S.settings.dlyrLocked;
    applyLowMotion();
    syncCloseActionUI();
    const swTb = el('#swTaskbarProg');
    if (swTb) swTb.classList.toggle('on', S.settings.taskbarProgress !== false);
    syncDlyrControls();
    syncDlyrStyleControls(getDlyrStyle());
    syncDlyr();
  }

  function init() {
    if (initialized || !S.settings) return;
    initialized = true;
    if (S.settings.closeAction !== 'tray' && S.settings.closeAction !== 'exit') S.settings.closeAction = 'exit';
    if (typeof S.settings.taskbarProgress !== 'boolean') S.settings.taskbarProgress = true;
    if (typeof S.settings.lowMotion !== 'boolean') S.settings.lowMotion = false;
    if (typeof S.settings.dlyrLocked !== 'boolean') S.settings.dlyrLocked = false;
    S.settings.dlyrStyle = getDlyrStyle();

    syncSettings();
    syncSleepUI();
    bindUI();

    if (window.api && window.api.isMini) {
      window.api.isMini().then(m => applyMiniState(m)).catch(() => {});
    }
    if (window.api && window.api.dlyrGet) {
      window.api.dlyrGet().then(st => {
        if (st) {
          P2.dlyrOpen = !!st.open;
          P2.dlyrLocked = typeof st.locked === 'boolean' ? st.locked : P2.dlyrLocked;
          syncDlyrControls();
          syncDlyr();
        }
      }).catch(() => {});
    }
    if (window.api && window.api.sysElevation) {
      window.api.sysElevation().then(r => {
        const row = el('#elevRow');
        if (row && r && r.elevated) row.hidden = false;
      }).catch(() => {});
    }
  }

  window.P2 = {
    state: P2,
    init,
    syncSettings,
    onFrame,
    onTrackEnded,
    onWinState,
    syncWinVisibility,
    syncBgLoop: syncBgDlyrLoop,
    syncDlyr,
    syncMeta: () => {
      if (P2.mini) syncMiniUI();
      syncDlyr();
    },
    syncPlay: () => {
      if (P2.mini) syncMiniUI();
      const t = pbTime();
      syncDlyr(t);
      syncTaskbarProgress(t, true);
    },
    setMini,
    toggleMini,
    toggleDlyr,
    setDlyrLock,
    toggleDlyrLock,
    applyDlyrStyle,
    getDlyrState: () => ({ open: P2.dlyrOpen, locked: P2.dlyrLocked, style: getDlyrStyle() }),
    get sleepMode() { return P2.sleepMode; },
    get sleepEndAt() { return P2.sleepEndAt; },
    setSleep,
    clearSleepTimer,
    applyLowMotion,
    syncTaskbarProgress
  };

  // 若 app.js 的异步初始化在 p2.js 加载前已拿到 S.settings，则立刻自启动
  if (typeof S !== 'undefined' && S.settings) init();
})();
