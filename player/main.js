'use strict';

const { app, BrowserWindow, ipcMain, dialog, globalShortcut, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const ne = require('./netease');
const bil = require('./bilibili');
const { readJSON } = require('./storage');
const { extractAudioArgs, localPathKey, clearDirCoverCache } = require('./main/local-library');
const { registerPrivilegedSchemes, createProtocols } = require('./main/protocols');
const { createSourcesIpc } = require('./main/sources-ipc');
const { createSourceRegistry } = require('./sources/registry');
const { createNeteaseSource } = require('./sources/netease');
const { createBilibiliSource } = require('./sources/bilibili');
const { createQqSource } = require('./sources/qq');
const { createKugouSource } = require('./sources/kugou');
const { createSystemIpc } = require('./main/system-ipc');
const { createWindowShell } = require('./main/window-shell');
const { registerBackupThemeIpc } = require('./main/backup-theme');
const { registerLanTransferIpc } = require('./main/lan-transfer');
const { createStatsIpc } = require('./main/stats-ipc');

const openFiles = {
  pending: extractAudioArgs(process.argv.slice(1), undefined, __filename),
  ready: false
};

/* ---------------- 应用身份 ----------------
 * 显示名带一个撇号（U+2032），用在窗口标题、关于页、安装包与快捷方式上。
 * 数据目录另起一个纯 ASCII 的名字：路径里出现 ′ 这类字符，备份/同步/命令行
 * 工具很容易转义出错，而用户根本不需要看到这个目录名。
 * 注意顺序：必须先把 userData 指过去，再取 userDir，否则下面拿到的还是旧路径。
 */
const APP_NAME = 'Nckik′s music';
const APP_DATA_DIR = 'NckiksMusic';
app.setName(APP_NAME);
/* 只在 userData 还等于「按应用名推出来的默认值」时才改道：
 * 用户显式传了 --user-data-dir（多配置 / 调试）、或测试先 setPath 过临时目录，
 * 都必须尊重 —— 无条件覆盖会把外部指定整个吃掉（审计时靠探针抓出来的）。 */
const nameDefaultDir = path.join(app.getPath('appData'), app.getName());
if (app.getPath('userData') === nameDefaultDir) {
  app.setPath('userData', path.join(app.getPath('appData'), APP_DATA_DIR));
}

const userDir = app.getPath('userData');
const settingsPath = path.join(userDir, 'settings.json');
const libraryPath = path.join(userDir, 'library.json');
const userListsPath = path.join(userDir, 'user-lists.json');
const favoriteAlbumsPath = path.join(userDir, 'favorite-albums.json');
const statsPath = path.join(userDir, 'listening-stats.json');
const playPosPath = path.join(userDir, 'playpos.json');
const cacheConfigPath = path.join(userDir, 'cache-config.json');
const defaultCacheDir = path.join(userDir, 'Cache');

/* ---------------- 自定义软件缓存目录 ----------------
 * 启动前同步读取 cache-config.json：Chromium 磁盘缓存目录必须在 app.whenReady()
 * 之前通过 app.setPath('cache') 与 --disk-cache-dir 生效；更新包下载目录则通过
 * getConfiguredCacheDir() 动态解析，切换位置后即刻生效无需重启。 */
const configuredCacheDir = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(cacheConfigPath, 'utf8'));
    const dir = raw && typeof raw.cacheDir === 'string' ? raw.cacheDir.trim() : '';
    if (dir) return path.resolve(dir);
  } catch {}
  return '';
})();
const cache = { configuredDir: configuredCacheDir };
const getConfiguredCacheDir = () => cache.configuredDir || defaultCacheDir;
const startupCacheDir = (() => {
  const want = getConfiguredCacheDir();
  try {
    fs.mkdirSync(path.join(want, 'http'), { recursive: true });
    return want;
  } catch {
    try { fs.mkdirSync(path.join(defaultCacheDir, 'http'), { recursive: true }); } catch {}
    return defaultCacheDir;
  }
})();
try {
  app.setPath('cache', startupCacheDir);
  app.commandLine.appendSwitch('disk-cache-dir', path.join(startupCacheDir, 'http'));
} catch {}

/* 应用版本号：打包态读 exe 元数据，开发态/探针脚本直跑时读 package.json，
 * 避免脚本启动时 app.getVersion() 回落成 Electron 运行时版本号（如 33.4.11）。 */
const APP_VERSION = (() => {
  if (app.isPackaged) return String(app.getVersion() || '0.0.0');
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    if (pkg && pkg.version) return String(pkg.version);
  } catch {}
  return String(app.getVersion() || '0.0.0');
})();

registerPrivilegedSchemes();

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.env.SHOT_DPR) app.commandLine.appendSwitch('force-device-scale-factor', process.env.SHOT_DPR);
// Windows 任务栏分组与通知身份：不设的话打包后会显示成 electron.app.Electron
if (process.platform === 'win32') app.setAppUserModelId('com.nckik.music');

/* 兜底日志：主进程里任何没接住的异常都别静默消失。
 * 只写文件、不弹窗、不中断，避免把「某个 IPC 里的编程错误」升级成闪退。 */
const crashLogPath = path.join(app.getPath('userData'), 'crash.log');
function logCrash(where, err) {
  try {
    // 目录可能还不存在（首次运行 / userData 被清掉）：appendFileSync 不会自动建目录，
    // 少了这一步，真正启动失败时反而什么都留不下来。
    fs.mkdirSync(path.dirname(crashLogPath), { recursive: true });
    const line = `[${new Date().toISOString()}] ${where} :: ${(err && err.stack) || err}\n`;
    if (fs.existsSync(crashLogPath) && fs.statSync(crashLogPath).size > 512 * 1024) fs.unlinkSync(crashLogPath);
    fs.appendFileSync(crashLogPath, line);
  } catch {}
}
process.on('uncaughtException', e => logCrash('uncaughtException', e));
process.on('unhandledRejection', e => logCrash('unhandledRejection', e));

/* 单实例：两个实例会抢音频设备，也会互相覆盖全局快捷键注册。
 *
 * 不能只信 requestSingleInstanceLock()。它在 Windows 上要靠 Chromium 的
 * ProcessSingleton 在 userData 里建锁文件（SingletonLock），一旦这个建不出来
 * —— 权限收紧、杀软拦截、受限令牌、残留的同名文件 —— 它就返回 false，
 * 而这里的 app.quit() 会让应用「一闪而过」，用户完全看不到原因（连 crash.log
 * 都不会有，因为根本没走到写日志的地方）。
 *
 * 所以再叠一层纯 Node 的 pid 锁，只有当「两个判定都说另有实例」时才退出。 */
const PID_LOCK = path.join(userDir, 'instance.pid');
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }  // EPERM = 进程在，只是不归我们管
}
function claimPidLock() {
  let held = 0;
  try { held = Number(String(fs.readFileSync(PID_LOCK, 'utf8')).trim()) || 0; } catch {}
  if (pidAlive(held)) return 'held';           // 真有实例在跑
  try { fs.unlinkSync(PID_LOCK); } catch {}    // 残留（上次崩溃没清），进程已经没了
  try {
    fs.writeFileSync(PID_LOCK, String(process.pid), { flag: 'wx' });
    return 'claimed';
  } catch (e) {
    return e && e.code === 'EEXIST' ? 'held' : 'error';
  }
}
const gotLock = app.requestSingleInstanceLock();
const pidState = claimPidLock();
if (!gotLock && pidState === 'held') {
  // 关联文件交给主实例；普通的重复启动仍显示原有提示。
  try {
    if (!openFiles.pending.length) dialog.showErrorBox('Nckik′s music', '已经有一个窗口在运行了，请到任务栏看看。\n\n如果找不到，说明上一个实例卡住了：在任务管理器里结束 electron.exe 再启动。');
  } catch {}
  app.quit();
} else if (!gotLock) {
  // Chromium 的锁用不了，但 pid 锁说没有实例：照常启动，别让用户对着闪退发呆
  console.warn('[single-instance] Chromium 锁不可用，已回退到 pid 锁继续启动');
  logCrash('single-instance', new Error('Chromium 单实例锁不可用，已回退到 pid 锁（pid=' + pidState + '）'));
} else if (pidState !== 'claimed') {
  // Chromium 说我们是唯一实例 → 旧 pid 文件是残留（pid 被别的进程复用），直接覆盖
  try { fs.writeFileSync(PID_LOCK, String(process.pid)); } catch {}
}
if (pidState === 'claimed') {
  app.on('quit', () => { try { fs.unlinkSync(PID_LOCK); } catch {} });
}

/* 改名（云音乐 → Nckik′s music）会换掉数据目录。老用户升级上来不该丢曲库：
 * 新目录里还没有 library.json/settings.json 时，从旧目录把三份文件搬过来。
 * 只搬这三个文件，别的（缓存、日志）不带；拷贝失败不影响启动。
 * 测试/调试环境可设 NCKIK_SKIP_MIGRATION=1 跳过（空配置是刻意的，不要搬旧数据）。 */
function migrateOldUserData() {
  if (process.env.NCKIK_SKIP_MIGRATION === '1') return;
  try {
    if (fs.existsSync(libraryPath) || fs.existsSync(settingsPath)) return;   // 已有数据，绝不覆盖
    const appData = app.getPath('appData');
    const names = ['云音乐', 'yun-music-player'];
    for (const name of names) {
      const dir = path.join(appData, name);
      if (dir === userDir || !fs.existsSync(dir)) continue;
      const files = ['library.json', 'settings.json', 'ne-auth.bin'].filter(f => {
        try { return fs.statSync(path.join(dir, f)).isFile(); } catch { return false; }
      });
      if (!files.length) continue;
      fs.mkdirSync(userDir, { recursive: true });
      for (const f of files) {
        try { fs.copyFileSync(path.join(dir, f), path.join(userDir, f)); } catch {}
      }
      console.log('migrated from', dir, files.join(','));
      return;                                   // 只迁一次，取第一个有数据的旧目录
    }
  } catch {}
}

/* 各模块共用持久化路径与随应用生命周期更新的状态。 */
const ctx = {
  appName: APP_NAME,
  appVersion: APP_VERSION,
  baseDir: __dirname,
  paths: {
    userDir, settingsPath, libraryPath, userListsPath, favoriteAlbumsPath, statsPath, playPosPath, cacheConfigPath,
    neAuthPath: path.join(userDir, 'ne-auth.bin'),
    bilAuthPath: path.join(userDir, 'bil-auth.bin'),
    bilFavLogPath: path.join(userDir, 'bil-fav.log'),
    identityPath: path.join(userDir, 'identity.json')
  },
  cache,
  defaultCacheDir,
  startupCacheDir,
  getConfiguredCacheDir,
  openFiles,
  logCrash,
  win: null,
  closeAction: 'exit',
  accAccounts: null
};
const sourceDeps = {
  getCredential: id => ctx.sources.credOf(id),
  getUpstreamConfig: id => ctx.protocols.getUpstreamConfig(id)
};
ctx.sourceRegistry = createSourceRegistry({
  providers: [
    createNeteaseSource({ api: ne }),
    createBilibiliSource({ api: bil }),
    createQqSource(sourceDeps),
    createKugouSource(sourceDeps)
  ]
});
ctx.privateSources = require('./main/private-sources').createPrivateSources(ctx);
ctx.protocols = createProtocols(ctx);
ctx.sources = createSourcesIpc(ctx);
ctx.system = createSystemIpc(ctx);
ctx.stats = createStatsIpc(ctx);
ctx.windowShell = createWindowShell(ctx);

const { protocols, sources, system, windowShell } = ctx;
const { send, showMainWindow, createWindow, thumbar, desktopLyric, appTray } = windowShell;

/* 保留拆分前各组 IPC 的注册顺序。 */
system.registerLibraryIpc();
protocols.registerQualityIpc();
system.registerSettingsIpc();
sources.registerFallbackIpc();
system.registerListsIpc();
ctx.stats.registerStatsIpc();
const backupTheme = registerBackupThemeIpc(ctx);
const lanStream = require('./main/lan-stream-ipc').registerLanStreamIpc(ctx);
const lanTransfer = registerLanTransferIpc(ctx, ipcMain, backupTheme);
protocols.registerMediaUrlIpc();
sources.registerNeteaseIpc();
system.registerAppVersionIpc();
sources.registerSourceAccountsIpc();
system.registerWindowAndSystemIpc();

app.on('second-instance', (_e, argv, cwd) => {
  if (ctx.win && !ctx.win.isDestroyed()) showMainWindow();
  const files = extractAudioArgs(argv, cwd, __filename);
  if (!files.length) return;
  if (openFiles.ready && ctx.win && !ctx.win.isDestroyed()) send('app:open-files', files);
  else {
    const known = new Set(openFiles.pending.map(localPathKey));
    openFiles.pending.push(...files.filter(file => !known.has(localPathKey(file))));
  }
});

/* ---------------- QQ / 酷狗 账号层 ----------------
 * 代码在 player/accounts（TypeScript），这里只做接线；判定逻辑一律在主进程模块里。
 * dist 未编译时注册一组兜底 handler：界面会收到「需要先编译」的明确原因，
 * 而不是点了按钮没有任何反应。
 */
function setupAccounts() {
  const channels = ['acc:begin', 'acc:poll', 'acc:refresh', 'acc:cancel', 'acc:status',
    'acc:list', 'acc:current', 'acc:switch', 'acc:logout', 'acc:audio', 'acc:invalidate'];
  const fallback = () => ({
    ok: false,
    error: {
      code: 'E_NOT_IMPLEMENTED',
      message: '账号模块未编译：请先执行 cd player && npx tsc -p tsconfig.accounts.json'
    }
  });
  try {
    const acc = require('./accounts/dist/src');
    const host = require('./accounts/dist/src/electronHost');
    ctx.accAccounts = acc.createAccountsModule({
      dataDir: app.getPath('userData'),
      cipher: host.safeStorageCipher(),
      host: host.createElectronHost(),
      transport: host.netTransport(),
      logger: {
        info: (m, d) => console.log('[acc]', m, d || ''),
        warn: (m, d) => console.warn('[acc]', m, d || '')
      },
      // 合规上游：没配就只做登录，取流会明确报 E_NOT_IMPLEMENTED
      upstream: { qq: process.env.NCKK_QQ_UPSTREAM || '', kugou: process.env.NCKK_KUGOU_UPSTREAM || '',
      qqapp: process.env.NCKK_QQAPP_UPSTREAM || '' }
    });
    acc.registerAccountsIpc({
      ipcMain,
      module: ctx.accAccounts,
      sendEvent: (ch, p) => { if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send(ch, p); },
      /* 账号切换/登录/退出后刷新该平台的数据。
       * QQ 音乐与酷狗的歌单/收藏接口还没接（要合规上游），所以这一版做的是「清干净」：
       * 作废封面缓存与取流缓存，并把实际情况如实回报，避免界面假装刷新成功。 */
      refreshLibrary: async (provider) => {
        protocols.invalidateUpstreamAudio();
        sources.clearThumbCache();
        clearDirCoverCache();
        try { ctx.accAccounts.manager.invalidateStreams(provider); } catch (e) { /* 忽略 */ }
        const name = provider === 'kugou' ? '酷狗音乐' : 'QQ 音乐';
        return {
          refreshed: false,
          message: `${name}：已切换到该账号并清空封面/取流缓存；歌单与收藏接口待接上游`
        };
      }
    });
    console.log('[acc] accounts ready');
  } catch (e) {
    console.warn('[acc] 账号模块未启用：', (e && e.message) || e);
    for (const ch of channels) ipcMain.handle(ch, fallback);
  }
}

app.whenReady().then(() => {
  /* 只有「pid 锁也说有实例」才该退出；Chromium 锁拿不到（权限/杀软占用）时
   * 上面已经回退到 pid 锁，这里必须继续启动，否则表现为「双击没反应」。 */
  if (!gotLock && pidState === 'held') return;
  migrateOldUserData();             // 改名后第一次启动：把老目录里的曲库/设置/凭证接过来
  protocols.registerPrivateProtocol();
  protocols.registerMediaProtocol();
  protocols.registerNeProtocol();
  protocols.registerBilProtocol();
  protocols.registerUpProtocol();
  ne.setCookie(sources.readNeCookie());     // 上次扫过的凭证在开窗前就位，首屏点歌即可用
  const savedBil = sources.readBilCookie();
  bil.applyAuth(savedBil);          // 哔哩哔哩同理由，两个音源的凭证互不影响
  /* 记一行「凭证到底读到没有」：收藏夹出问题时，这一步是最容易出错又最难看出来的 */
  sources.bilFavLog('startup', {
    cookieLen: savedBil.length,
    keys: sources.parseBilCookieKeys(savedBil),
    sessdata: bil.sessdataShape()
  });
  const initSt = readJSON(settingsPath, {}) || {};
  system.refreshPlaybackSettings(initSt);
  desktopLyric.applyLock(!!initSt.dlyrLocked);
  protocols.setGlobalQuality(initSt.quality); // 上次选的音质同步给全部在线音源（网易云/QQ/酷狗等）
  ctx.closeAction = initSt.closeAction === 'tray' ? 'tray' : 'exit';
  setupAccounts();
  thumbar.detectDark();
  nativeTheme.on('updated', () => {
    thumbar.detectDark();
    thumbar.apply();
  });
  appTray.init();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch(e => logCrash('whenReady', e));

app.on('before-quit', () => {
  lanStream.stop();
  windowShell.markQuitting();
  ctx.exclusiveProxy.dispose();
  ctx.audioExclusive.dispose();
  desktopLyric.close();
  appTray.destroy();
});
app.on('will-quit', () => {
  lanTransfer.dispose();
  globalShortcut.unregisterAll();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
