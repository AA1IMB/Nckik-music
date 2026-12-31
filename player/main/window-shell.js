'use strict';

const { app, BrowserWindow, globalShortcut, shell, nativeImage, nativeTheme, Tray, Menu, screen, powerMonitor } = require('electron');
const { fitToWorkArea, watchWindow } = require('./window-recovery');
const path = require('node:path');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const { createThumbar } = require('../thumbar');
const { createAppTray } = require('../tray');
const { createDesktopLyric } = require('../desktop-lyric');

function createWindowShell(ctx) {
  const { appName: APP_NAME, baseDir, logCrash } = ctx;
  const { userDir } = ctx.paths;
  let isQuitting = false;
  let isMini = false;
  let preMini = null;
  let preFull = null;        // 进入全屏前的窗口状态，退出时原样还原

  function markQuitting() {
    isQuitting = true;
  }

  let elevatedPromise = null;
  function checkElevated() {
    if (elevatedPromise) return elevatedPromise;
    if (process.platform !== 'win32') {
      elevatedPromise = Promise.resolve({ elevated: false });
      return elevatedPromise;
    }
    elevatedPromise = new Promise(resolve => {
      try {
        execFile('net', ['session'], { windowsHide: true, timeout: 1200 }, err => {
          resolve({ elevated: !err });
        });
      } catch { resolve({ elevated: false }); }
    });
    return elevatedPromise;
  }

  const send = (ch, payload) => { if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send(ch, payload); };

  /* ---------------- 任务栏缩略图 / 系统托盘 / 桌面悬浮歌词（模块化拆分） ---------------- */
  const thumbar = createThumbar({
    appName: APP_NAME,
    baseDir,
    userDir,
    nativeImage,
    nativeTheme,
    getWin: () => ctx.win,
    send,
    logCrash
  });

  function showMainWindow() {
    if (!ctx.win || ctx.win.isDestroyed()) { createWindow(); return; }
    if (ctx.win.isMinimized()) ctx.win.restore();
    ctx.win.show();
    ctx.win.focus();
  }

  const desktopLyric = createDesktopLyric({
    BrowserWindow,
    screen,
    baseDir,
    onStateChange: (st) => {
      syncMainBackgroundThrottling();
      appTray.updateState({ dlyr: !!st.open });
      send('dlyr:state', st);
    },
    logCrash
  });

  function syncMainBackgroundThrottling() {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    try { ctx.win.webContents.setBackgroundThrottling(!desktopLyric.isOpen()); }
    catch (e) { logCrash('main-background-throttling', e); }
  }

  const appTray = createAppTray({
    appName: APP_NAME,
    baseDir,
    Tray,
    Menu,
    nativeImage,
    getWin: () => ctx.win,
    send,
    onShowMain: showMainWindow,
    onToggleMini: () => setMiniMode(!isMini),
    onToggleDlyr: () => {
      desktopLyric.toggle({ bounds: ctx.system.playbackSettings().dlyrBounds || null });
    },
    onQuit: () => {
      isQuitting = true;
      desktopLyric.close();
      appTray.destroy();
      app.quit();
    },
    logCrash
  });

  /* ---------------- 紧凑迷你模式（380×116 精简置顶浮窗） ---------------- */
  function setMiniMode(on) {
    if (!ctx.win || ctx.win.isDestroyed()) return false;
    const want = !!on;
    if (want === isMini) return isMini;
    if (want) {
      if (ctx.win.isFullScreen()) setFullscreen(false);
      preMini = { maximized: ctx.win.isMaximized(), bounds: ctx.win.getNormalBounds() };
      if (ctx.win.isMaximized()) ctx.win.unmaximize();
      isMini = true;
      ctx.win.setMinimumSize(340, 102);
      ctx.win.setMaximumSize(560, 160);
      const wa = screen.getDisplayMatching(preMini.bounds).workArea;
      const w = 384, h = 116;
      const x = Math.round(wa.x + wa.width - w - 24);
      const y = Math.round(wa.y + wa.height - h - 24);
      ctx.win.setBounds({ x, y, width: w, height: h }, false);
      try { ctx.win.setAlwaysOnTop(true, 'floating'); } catch {}
      appTray.updateState({ mini: true });
      syncMainWindowVisibility({ mini: true, maximized: false, fullscreen: false });
      return true;
    }
    isMini = false;
    try { ctx.win.setAlwaysOnTop(false); } catch {}
    ctx.win.setMaximumSize(0, 0);
    // 先还原实际尺寸，避免系统先把迷你窗口拉到最小尺寸，导致首次悬停命中旧布局。
    const s = preMini;
    preMini = null;
    if (s && s.bounds) {
      const bw = Math.max(860, s.bounds.width || 1100);
      const bh = Math.max(560, s.bounds.height || 700);
      const wa = screen.getDisplayMatching(s.bounds).workArea;
      ctx.win.setBounds(fitToWorkArea({ ...s.bounds, width: bw, height: bh }, wa), false);
      if (s.maximized) ctx.win.maximize();
    } else {
      ctx.win.setSize(1100, 700);
    }
    ctx.win.setMinimumSize(860, 560);
    appTray.updateState({ mini: false });
    syncMainWindowVisibility({ mini: false, maximized: ctx.win.isMaximized() });
    return false;
  }

  /* ---------------- 窗口 ---------------- */
  function syncMainWindowVisibility(state = {}) {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    const minimized = ctx.win.isMinimized();
    const hidden = !ctx.win.isVisible();
    if (hidden || minimized) void ctx.audioExclusive.setTelemetry(false);
    send('win:state', { ...state, minimized, hidden });
  }

  function createWindow() {
    ctx.win = new BrowserWindow({
      width: 1100, height: 700, minWidth: 860, minHeight: 560,
      frame: false, backgroundColor: '#0b0b0e', show: false,
      title: APP_NAME,
      /* 窗口/任务栏图标：打包后 exe 自带图标，但开发态与部分系统仍读这里 */
      icon: path.join(baseDir, 'build', 'icon.png'),
      webPreferences: {
        preload: path.join(baseDir, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    syncMainBackgroundThrottling();
    ctx.win.on('close', (e) => {
      if (!isQuitting && ctx.closeAction === 'tray' && appTray.isReady()) {
        e.preventDefault();
        ctx.win.hide();
        return;
      }
      desktopLyric.close();
    });
    ctx.win.on('closed', () => {
      ctx.audioExclusive.dispose();
      thumbar.onWindowClosed();
      isMini = false;
      preMini = null;
      ctx.win = null;
      ctx.openFiles.ready = false;
    });
    watchWindow({ win: ctx.win, screen, powerMonitor, mini: () => isMini, send });
    thumbar.hookMessages(ctx.win);
    ctx.win.webContents.on('did-start-navigation', (details, _url, isInPlace, isMainFrame) => {
      if ((details.isMainFrame ?? isMainFrame) && !(details.isSameDocument ?? isInPlace)) ctx.openFiles.ready = false;
    });
    // 渲染进程崩溃时留证并给一次自动恢复，总比留个白窗口强
    ctx.win.webContents.on('render-process-gone', (_e, details) => {
      logCrash('render-process-gone', JSON.stringify(details));
      if (!ctx.win || ctx.win.isDestroyed()) return;
      if (details && details.reason === 'clean-exit') return;
      try { ctx.win.webContents.reload(); } catch {}
    });
    ctx.win.webContents.on('preload-error', (_e, p, err) => logCrash('preload-error ' + p, err));

    const q = (process.env.SHOT_T || process.env.SHOT_OPEN)
      ? { query: { t: process.env.SHOT_T || '', open: process.env.SHOT_OPEN || '' } }
      : undefined;
    ctx.win.loadFile(path.join(baseDir, 'renderer', 'index.html'), q);
    ctx.win.once('ready-to-show', () => {
      ctx.win.show();
      if (!thumbar.apply('ready-to-show')) thumbar.scheduleRetry();
    });
    ctx.win.on('show', () => {
      syncMainWindowVisibility();
      if (!thumbar.apply('show')) thumbar.scheduleRetry();
    });
    ctx.win.on('hide', () => syncMainWindowVisibility());
    ctx.win.on('focus', () => { if (!thumbar.state.applied) thumbar.apply('focus'); });
    ctx.win.on('blur', () => { if (!thumbar.state.applied) thumbar.apply('blur'); });
    ctx.win.on('minimize', () => {
      syncMainWindowVisibility();
      thumbar.apply('minimize');
    });
    ctx.win.on('restore', () => {
      syncMainWindowVisibility();
      thumbar.apply('restore');
    });
    ctx.win.on('maximize', () => send('win:state', { maximized: true }));
    ctx.win.on('unmaximize', () => send('win:state', { maximized: false }));
    ctx.win.on('enter-full-screen', () => syncMainWindowVisibility({ fullscreen: true, maximized: false }));
    ctx.win.on('leave-full-screen', () => {
      const wasMax = !!(preFull && preFull.maximized);
      restoreFromFull();
      // maximize() 在 Windows 上异步生效，此刻 isMaximized 可能仍是 false；
      // 按即将还原的目标状态回报，随后的 maximize 事件会再校正一次。
      send('win:state', { fullscreen: false, maximized: wasMax ? true : ctx.win.isMaximized() });
    });
    ctx.win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });

    if (process.env.SHOT) {
      ctx.win.webContents.once('did-finish-load', () => {
        if (process.env.SHOT_FS) {
          setTimeout(() => { setFullscreen(true); setTimeout(capture, 1200); }, 700);
        } else {
          setTimeout(capture, 2600);
        }
      });
    }
  }

  async function capture() {
    try {
      if (process.env.SHOT_P) {
        await ctx.win.webContents.executeJavaScript(
          `(() => { const el = document.querySelector('.ln.on'); if (el) el.style.setProperty('--p', ${JSON.stringify(process.env.SHOT_P)}); return true; })()`
        );
        await new Promise(r => setTimeout(r, 120));
      }
      const rect = process.env.SHOT_RECT
        ? (([x, y, width, height]) => ({ x, y, width, height }))(process.env.SHOT_RECT.split(',').map(Number))
        : undefined;
      const img = await ctx.win.webContents.capturePage(rect);
      const out = process.env.SHOT;
      fs.writeFileSync(out, img.toPNG());
      console.log('SHOT saved', out);
    } catch (e) { console.error('SHOT failed', e); }
    setTimeout(() => app.quit(), 300);
  }

  /* ---------------- 全屏 ---------------- */
  /*
   * 用原生 setFullScreen 而不是「放大到屏幕尺寸 + 置顶」：
   * 后者盖不住任务栏（任务栏在 Z 序上更靠前），要盖住就得 alwaysOnTop，
   * 而 alwaysOnTop 会让窗口压在其他程序之上，不像全屏。
   */
  function setFullscreen(on) {
    if (!ctx.win || ctx.win.isDestroyed()) return false;
    if (on) {
      if (ctx.win.isFullScreen()) return true;
      // getNormalBounds 拿的是「还原态」尺寸，最大化时也能拿到正确值
      preFull = { maximized: ctx.win.isMaximized(), bounds: ctx.win.getNormalBounds() };
      ctx.win.setFullScreen(true);
      return true;
    }
    if (!ctx.win.isFullScreen()) return false;
    ctx.win.setFullScreen(false);
    return false;
  }

  function restoreFromFull() {
    const s = preFull;
    preFull = null;
    if (!s || !ctx.win || ctx.win.isDestroyed()) return;
    if (s.maximized) { ctx.win.maximize(); return; }
    if (ctx.win.isMaximized()) ctx.win.unmaximize();
    ctx.win.setBounds(fitToWorkArea(s.bounds, screen.getDisplayMatching(s.bounds).workArea));
  }

  let keyTable = [];
  function registerKeys(list, report = false) {
    const prev = keyTable;
    globalShortcut.unregisterAll();
    const res = [];
    const next = [];
    for (const entry of Array.isArray(list) ? list : []) {
      const { accel, id } = entry || {};
      if (typeof accel !== 'string' || !accel.trim() || typeof id !== 'string') continue;
      let ok = false;
      try { ok = globalShortcut.register(accel, () => send('key:global', id)); }
      catch { ok = false; }
      if (ok) next.push({ accel, id });
      res.push({ accel, id, ok });
    }
    const failed = res.filter(r => !r.ok).map(({ id, accel }) => ({ id, accel }));
    let restored = false;
    // 一个都没注册上（几乎都不该发生）：把上一次可用的表恢复回去，
    // 别因为一次失败把原本能用的快捷键全丢掉。
    if (!next.length && res.length && prev.length) {
      for (const { accel, id } of prev) {
        try {
          if (globalShortcut.register(accel, () => send('key:global', id))) next.push({ accel, id });
        } catch {}
      }
      restored = next.length > 0;
    }
    keyTable = next;
    if (report) {
      return { ok: failed.length === 0, count: res.length - failed.length, total: res.length, failed, results: res, restored };
    }
    return restored ? next.map(p => ({ ...p, ok: true, restored: true })) : res;
  }

  function clearKeys() {
    globalShortcut.unregisterAll();
    keyTable = [];
    return true;
  }

  return {
    send,
    showMainWindow,
    createWindow,
    syncMainWindowVisibility,
    setFullscreen,
    setMiniMode,
    get isMini() { return isMini; },
    markQuitting,
    checkElevated,
    registerKeys,
    clearKeys,
    thumbar,
    desktopLyric,
    appTray
  };
}

module.exports = { createWindowShell };
