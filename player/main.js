'use strict';
const { app, BrowserWindow, ipcMain, dialog, protocol, globalShortcut, shell, net, safeStorage, nativeImage, nativeTheme, session, Tray, Menu, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { randomUUID, createHash } = require('node:crypto');
const { fileURLToPath } = require('node:url');
const { execFile } = require('node:child_process');
const { Readable } = require('node:stream');
const ne = require('./netease');
const bil = require('./bilibili');
const { createQrLogin } = require('./bilibili-qr');
const upstream = require('./upstream-library');
const streams = require('./stream-resolve');
const upmeta = require('./upstream-meta');
const { createUpdater } = require('./updater');
const { readJSON, writeJSON, writeJSONAsync, waitForJSONWrites, writeJSONBatch, calcDirStats, cleanDirContents } = require('./storage');
const { createThumbar } = require('./thumbar');
const { createAppTray } = require('./tray');
const { createDesktopLyric } = require('./desktop-lyric');
const { DEFAULT_KEY_MAP, DEFAULT_DLYR_STYLE, normalizeKeyMap, normalizeDlyrStyle } = require('./renderer/settings-m7');
const { createAudioExclusive } = require('./audio-exclusive');
const { createExclusiveStreamProxy } = require('./exclusive-proxy');

const ASSOCIATED_AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus']);
const AUDIO_EXT = new Set([...ASSOCIATED_AUDIO_EXT, '.wma', '.aiff', '.aif']);
const IMG_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MIME = {
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff', '.aif': 'audio/aiff'
};
const IMG_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const SIDECAR_NAMES = ['cover.jpg', 'cover.png', 'folder.jpg', 'folder.png', 'front.jpg', 'albumart.jpg'];

const localPathKey = p => process.platform === 'win32' ? p.toLowerCase() : p;
const isLocalAudioPath = p => typeof p === 'string' && path.isAbsolute(p)
  && AUDIO_EXT.has(path.extname(p).toLowerCase());

function extractAudioArgs(argv, cwd = process.cwd()) {
  const files = new Map();
  const appPaths = new Set([process.execPath, __filename].map(file => localPathKey(path.resolve(file))));
  for (const arg of argv) {
    if (typeof arg !== 'string' || arg.startsWith('--') || !ASSOCIATED_AUDIO_EXT.has(path.extname(arg).toLowerCase())) continue;
    const file = path.resolve(cwd, arg);
    const key = localPathKey(file);
    if (appPaths.has(key) || files.has(key)) continue;
    try { if (fs.statSync(file).isFile()) files.set(key, file); } catch {}
  }
  return [...files.values()];
}

let pendingOpenFiles = extractAudioArgs(process.argv.slice(1));
let openFilesReady = false;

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
const playPosPath = path.join(userDir, 'playpos.json');
const cacheConfigPath = path.join(userDir, 'cache-config.json');
const defaultCacheDir = path.join(userDir, 'Cache');

/* ---------------- 自定义软件缓存目录 ----------------
 * 启动前同步读取 cache-config.json：Chromium 磁盘缓存目录必须在 app.whenReady()
 * 之前通过 app.setPath('cache') 与 --disk-cache-dir 生效；更新包下载目录则通过
 * getConfiguredCacheDir() 动态解析，切换位置后即刻生效无需重启。 */
let configuredCacheDir = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(cacheConfigPath, 'utf8'));
    const dir = raw && typeof raw.cacheDir === 'string' ? raw.cacheDir.trim() : '';
    if (dir) return path.resolve(dir);
  } catch {}
  return '';
})();
const getConfiguredCacheDir = () => configuredCacheDir || defaultCacheDir;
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

/* media 是本地文件；neaudio 是网易云音频，bilaudio 是哔哩哔哩音频（都由主进程代理，
 * 带 Range 透传）。远程地址会过期，且 http/https 混杂，交给自建协议统一处理：
 * 渲染层始终只看到 neaudio://s/<id> / bilaudio://s/<bvid>:<cid>，音频源换了服务器也不用改前端。 */
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } },
  { scheme: 'neaudio', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } },
  { scheme: 'bilaudio', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } },
  { scheme: 'upaudio', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } }
]);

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

let win = null;
let preFull = null;        // 进入全屏前的窗口状态，退出时原样还原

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
    if (!pendingOpenFiles.length) dialog.showErrorBox('Nckik′s music', '已经有一个窗口在运行了，请到任务栏看看。\n\n如果找不到，说明上一个实例卡住了：在任务管理器里结束 electron.exe 再启动。');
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

/* ---------------- 本地媒体协议：带 Range 支持，保证拖动进度条可 seek ---------------- */
function registerMediaProtocol() {
  protocol.handle('media', async (request) => {
    let filePath;
    try {
      // searchParams.get 已经做过百分号解码，这里绝不能再 decode 一次：
      // 路径里只要有一个裸 '%'（如 "100% Pure.mp3"），二次解码就会抛 URIError → 400。
      filePath = new URL(request.url).searchParams.get('p') || '';
    } catch { return new Response('bad url', { status: 400 }); }
    if (!filePath) return new Response('bad url', { status: 400 });
    if (!AUDIO_EXT.has(path.extname(filePath).toLowerCase())) return new Response('unsupported', { status: 415 });

    let stat;
    try { stat = await fsp.stat(filePath); } catch { return new Response('not found', { status: 404 }); }
    if (!stat.isFile()) return new Response('not found', { status: 404 });

    const total = stat.size;
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    const range = request.headers.get('range');

    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      let start = 0;
      let end = total - 1;
      if (m) {
        if (!m[1] && m[2]) {
          // `bytes=-N` 是「最后 N 字节」，不是「0 到 N」。按 0..N 解会让播放器
          // 以为文件只有 N 字节，尾部请求也都拿到错误区间。
          const tail = parseInt(m[2], 10);
          start = Math.max(0, total - (Number.isFinite(tail) ? tail : 0));
        } else {
          if (m[1]) start = parseInt(m[1], 10);
          if (m[2]) end = parseInt(m[2], 10);
        }
      }
      if (Number.isNaN(start) || start < 0) start = 0;
      if (Number.isNaN(end) || end >= total) end = total - 1;
      if (start > end || total === 0) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
      const stream = fs.createReadStream(filePath, { start, end });
      return new Response(Readable.toWeb(stream), {
        status: 206,
        headers: {
          'Content-Type': type,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes'
        }
      });
    }

    return new Response(Readable.toWeb(fs.createReadStream(filePath)), {
      status: 200,
      headers: { 'Content-Type': type, 'Content-Length': String(total), 'Accept-Ranges': 'bytes' }
    });
  });
}

/* ---------------- 网易云音频协议 ----------------
 * 渲染层拿到的地址是 neaudio://s/<id>，真正的 CDN 地址在这里解析并代理。
 * 必须做的点：
 *   1. 透传 Range —— 不转发 Range，audio 元素就无法 seek，进度条拖拽会退化成从头加载；
 *   2. 地址过期换一次 —— 网易云返回的直链 20 分钟失效，命中 401/403 时
 *      丢掉缓存重新解析一次，而不是让播放直接失败；
 *   3. 上游必须有超时，而且必须能被取消 —— 见下面的 NE_HEAD_TIMEOUT 与
 *      proxyBody 的注释：少这两条，切歌时会卡在「加载中」不动。
 */
const PASSTHROUGH_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];

/* 等上游响应头的上限：CDN 偶尔会接受连接却迟迟不吐响应（实测有 20~35 秒的），
 * 没有上限时 audio 元素既拿不到数据也不会报 error，界面就永远停在「正在加载封面…」。 */
const NE_HEAD_TIMEOUT = 15000;

/* 诊断开关：NCKIK_TRACE_NE=1 时打印协议层每级耗时（songUrl / fetch 头 / 换链 / 取消），
 * 用来定位「请求被挂住」卡在哪一级。正常运行完全静默，没有开销。 */
const NE_TRACE = !!process.env.NCKIK_TRACE_NE;
let neTraceN = 0;
function neTrace(...a) {
  if (!NE_TRACE) return;
  console.log('[neaudio]', String(Date.now() % 100000), '#' + (++neTraceN), ...a);
}

/* 把上游响应体接到协议响应上，并把「媒体元素中止」翻译成「取消上游」。
 *
 * 不能直接把 res.body 交出去：ProtocolRequest 上根本没有 signal，主进程无从得知
 * 渲染层已经放弃了这次加载（切歌 / 换源 / 关窗都会发生）。变成孤儿响应体之后，
 * 上游还会继续把整首（十几 MB）下完而没人消费；实测连着切歌十几次之后，
 * 新的请求要 20~35 秒才拿到响应头，媒体元素就一直卡在 loading。
 * 包一层流：Electron 取消响应体时会调到 cancel()，这里 abort 上游连接即刻释放。 */
function proxyBody(res, ctrl, id) {
  if (!res.body) { ctrl.abort(); return new ReadableStream({ start: c => c.close() }); }
  const reader = res.body.getReader();
  const abort = () => { try { ctrl.abort(); } catch {} };
  return new ReadableStream({
    async pull(stream) {
      try {
        const { done, value } = await reader.read();
        if (done) { stream.close(); return; }
        stream.enqueue(value);
      } catch (e) {
        abort();
        try { stream.error(e); } catch {}
      }
    },
    cancel(reason) {
      neTrace('body cancel', 'id=' + id, String(reason || 'aborted'));
      abort();
      reader.cancel().catch(() => {});
    }
  });
}

function registerNeProtocol() {
  protocol.handle('neaudio', async (request) => {
    let id = 0;
    let wantQuality = '';
    try {
      const u = new URL(request.url);
      id = Number((u.pathname || '').replace(/^\/+/, '')) || Number(u.searchParams.get('id')) || 0;
      wantQuality = String(u.searchParams.get('q') || '').trim();
    } catch {}
    if (!id) return new Response('bad id', { status: 400 });

    const range = request.headers.get('range');
    let lastStatus = 0;
    const tIn = Date.now();
    neTrace('in', 'id=' + id, 'range=' + range);

    for (let attempt = 0; attempt < 2; attempt++) {
      let info;
      try {
        const t0 = Date.now();
        info = await ne.songUrl(id, wantQuality || undefined);
        neTrace('songUrl ok', 'id=' + id, (Date.now() - t0) + 'ms', 'attempt=' + attempt);
      } catch (e) {
        // 需要会员 / 无版权：返回 404，渲染层按 mediaErr 走「跳过并提示」
        neTrace('songUrl fail', 'id=' + id, (e && e.code) || '', (e && e.message) || e);
        return new Response(String((e && e.message) || e), {
          status: 404,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'x-ne-reason': (e && e.code) || 'NE_ERROR' }
        });
      }

      const headers = {};
      if (range) headers.Range = range;

      /* 每次响应一个独立的 controller：既用来给「等响应头」设上限，
       * 也用来在媒体元素放弃这次加载时掐掉上游下载（见 proxyBody）。 */
      const ctrl = new AbortController();
      const headTimer = setTimeout(() => ctrl.abort(new Error('NE_HEAD_TIMEOUT')), NE_HEAD_TIMEOUT);
      let res;
      try {
        const tf = Date.now();
        res = await net.fetch(info.url, { headers, signal: ctrl.signal });
        neTrace('fetch ok', 'id=' + id, (Date.now() - tf) + 'ms', 'status=' + res.status);
      } catch (e) {
        /* 超时 / 连接失败：必须回一个真正的 HTTP 错误码。
         * 之前这里只有「不超时、不取消」，上游一慢，媒体元素就永远停在 loading：
         * 既没有数据也不派发 error，play() 的 Promise 不 settle，界面卡在加载态。
         * 回了 5xx，媒体元素才会走 error → 渲染层「跳过并提示」的既有路径。 */
        const timedOut = String((e && e.message) || e).includes('NE_HEAD_TIMEOUT');
        neTrace('fetch fail', 'id=' + id, timedOut ? 'TIMEOUT' : ((e && e.message) || e));
        return new Response(timedOut ? 'upstream timeout' : 'upstream failed', {
          status: timedOut ? 504 : 502,
          headers: { 'x-ne-reason': timedOut ? 'NE_UPSTREAM_TIMEOUT' : 'NE_UPSTREAM_FAIL' }
        });
      } finally {
        clearTimeout(headTimer);
      }
      lastStatus = res.status;

      if ((res.status === 401 || res.status === 403) && attempt === 0) {
        neTrace('expired', 'id=' + id, 'status=' + res.status, '换链重试');
        ctrl.abort();               // 这一份响应体不要了，别留着占连接
        ne.invalidateUrl(id);       // 直链过期，换一条再来
        continue;
      }

      const h = new Headers();
      for (const k of PASSTHROUGH_HEADERS) {
        const v = res.headers.get(k);
        if (v) h.set(k, v);
      }
      if (!h.has('accept-ranges')) h.set('accept-ranges', 'bytes');
      h.set('cache-control', 'no-store');
      neTrace('return', 'id=' + id, (Date.now() - tIn) + 'ms 总计', 'ct=' + h.get('content-type'));
      return new Response(proxyBody(res, ctrl, id), { status: res.status, headers: h });
    }
    neTrace('give up', 'id=' + id, 'lastStatus=' + lastStatus, (Date.now() - tIn) + 'ms');
    return new Response('upstream ' + lastStatus, { status: 410 });
  });
}

/* ---------------- 哔哩哔哩音频代理 ----------------
 * 与 neaudio 同一套骨架，差异只有三处：
 *   1. 一次取流会拿到多条 CDN 地址（主地址 + 备份），主地址常是 mcdn（P2P 节点，
 *      部分网络直接超时），所以这里按顺序逐个试，而不是只试一次；
 *   2. 上游把 m4s 的 content-type 报成 application/octet-stream，直接透传会让
 *      媒体元素不认，统一改写成 audio/mp4；
 *   3. 401/403/404 都当成「这条链失效」换下一条，全部失败才回 5xx/404。
 */
const BIL_HEAD_TIMEOUT = 15000;

function parseBilId(url) {
  try {
    const u = new URL(url);
    const rest = decodeURIComponent((u.pathname || '').replace(/^\/+/, ''));
    const id = /^BV/.test(rest) ? rest : '';
    const [bvid, cid] = id.split(':');
    return { bvid: bvid || '', cid: Number(cid) || 0 };
  } catch { return { bvid: '', cid: 0 }; }
}

/* ---------------- 上游音源协议（kugou / qqapp） ----------------
 * 与 bilaudio 同一套做法：解析直链 → 带 Referer/UA 代理 → 透传 Range。
 * 直链有时效（酷狗约几分钟、QQ 的 vkey 更长），所以每次请求都重新解析，
 * 但同一 track 在 90 秒内复用结果，避免 Range 请求把接口打爆。
 */
const UP_HEAD_TIMEOUT = 15000;
const UP_CACHE_TTL = 90_000;
const UP_CACHE_MAX = 200;
const upCache = new Map();
let upRevision = 0;
const VALID_QUALITIES = new Set(['standard', 'higher', 'exhigh', 'lossless']);
let currentQuality = 'exhigh';
function normalizeQuality(q) {
  const s = String(q || '').toLowerCase();
  return VALID_QUALITIES.has(s) ? s : 'exhigh';
}
function invalidateUpstreamAudio() {
  upRevision++;
  upCache.clear();
  exclusiveProxy.invalidateHeadCache();
}

function setGlobalQuality(q) {
  const next = normalizeQuality(q);
  if (next !== currentQuality) {
    currentQuality = next;
    invalidateUpstreamAudio();
  }
  ne.setQuality(next);
  return next;
}

function parseUpId(url) {
  const raw = String(url || '');
  const qIdx = raw.indexOf('?');
  const base = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
  const m = /^upaudio:\/\/s\/([a-z]+)\/(.+)$/.exec(base);
  if (!m) return { provider: '', id: '', quality: '' };
  let quality = '';
  if (qIdx >= 0) {
    try { quality = String(new URL(raw).searchParams.get('q') || '').trim(); } catch {}
  }
  return { provider: m[1], id: decodeURIComponent(m[2]), quality };
}

/* 合规上游地址：优先用设置里的（可随时改），其次环境变量。
 * 配了就走上游取流，VIP 曲由上游那个合法身份决定；没配就走本地免费链路。 */
function upstreamCookieOf(provider) {
  try {
    const { upstream } = playbackSettings();
    return String(upstream?.[provider + 'Cookie'] || '').trim();
  } catch { return ''; }
}

function upstreamOf(provider) {
  const env = process.env['NCKK_' + String(provider).toUpperCase() + '_UPSTREAM'] || '';
  const { upstream } = playbackSettings();
  const saved = upstream?.[provider];
  return String(saved || env || '').trim();
}

async function upResolve(provider, id, qualityOverride) {
  const q = normalizeQuality(qualityOverride || currentQuality);
  const key = provider + ':' + id + ':' + q;
  const now = Date.now();
  const hit = upCache.get(key);
  if (hit && now - hit.at < UP_CACHE_TTL) return hit.info;

  const revision = upRevision;
  const cred = credOf(provider);
  if (!cred) throw Object.assign(new Error('还没有登录该音源'), { code: 'E_AUTH_REQUIRED' });
  const extra = cred.extra || {};
  const info = provider === 'kugou'
    ? await streams.kgResolve(id, q === 'standard' ? 'standard' : 'high', cred, upstreamOf('kugou'), upstreamCookieOf('kugou'))
    : await streams.qqResolve(id, { uin: extra.uin, musickey: extra.musickey }, q);
  /* QQ 的 purl 只在部分 CDN 主机上有效：dl 常常 404，isure/ws 才是真正给播放器的。
   * 这里一次解析出候选主机列表，代理层按顺序试。 */
  if (provider === 'qqapp' && info.url) {
    const path = info.url.replace(/^https?:\/\/[^/]+\//, '');
    info.urls = [
      'https://sjy6.stream.qqmusic.qq.com/' + path,
      'https://isure.stream.qqmusic.qq.com/' + path,
      'https://dl.stream.qqmusic.qq.com/' + path,
      'https://ws.stream.qqmusic.qq.com/' + path
    ];
  }
  if (revision === upRevision) {
    const writtenAt = Date.now();
    for (const [oldKey, entry] of upCache) {
      if (writtenAt - entry.at >= UP_CACHE_TTL) upCache.delete(oldKey);
    }
    upCache.delete(key);
    upCache.set(key, { at: now, info });
    while (upCache.size > UP_CACHE_MAX) upCache.delete(upCache.keys().next().value);
  }
  return info;
}

/* ---------------- 统一多音源音质注册表（预留扩展接口） ----------------
 * 后续新增任意在线音源，只需调用 registerQualityProvider(...) 注册匹配与解析逻辑，
 * 渲染层左下角音质切换按键、降级提示、独占直通与共享回退全部自动复用。 */
const QUALITY_PROVIDERS = [];
function registerQualityProvider(def) {
  if (!def || !def.id || typeof def.match !== 'function' || typeof def.resolve !== 'function') return;
  const idx = QUALITY_PROVIDERS.findIndex(p => p.id === def.id);
  if (idx >= 0) QUALITY_PROVIDERS[idx] = def;
  else QUALITY_PROVIDERS.push(def);
}

registerQualityProvider({
  id: 'netease',
  name: '网易云',
  match: (key) => isNeKey(key),
  resolve: async (key, quality) => {
    const r = await ne.songUrl(Number(String(key).slice(3)), quality);
    return {
      ok: true,
      source: 'netease',
      sourceName: '网易云',
      codec: r.codec || 'MP3',
      bitrate: r.br || r.bitrate || 0,
      lossless: !!r.lossless,
      level: r.level || quality,
      requested: r.requested || quality,
      downgraded: !!r.downgraded,
      ...trialInfo(r)
    };
  }
});

registerQualityProvider({
  id: 'qqapp',
  name: 'QQ 音乐',
  match: (key) => /^qq:[0-9A-Za-z]{8,24}$/.test(String(key || '')),
  resolve: async (key, quality) => {
    const mid = String(key).slice(3);
    const info = await upResolve('qqapp', mid, quality);
    return {
      ok: true,
      source: 'qqapp',
      sourceName: 'QQ 音乐',
      codec: info.codec || (info.lossless ? 'FLAC' : 'MP3'),
      bitrate: info.bitrate || (info.lossless ? 900000 : (info.quality === '320k' ? 320000 : 128000)),
      lossless: !!info.lossless,
      level: info.level || (info.lossless ? 'lossless' : (info.quality === '320k' ? 'exhigh' : 'standard')),
      requested: info.requested || quality,
      downgraded: !!info.downgraded,
      ...trialInfo(info)
    };
  }
});

registerQualityProvider({
  id: 'kugou',
  name: '酷狗',
  match: (key) => /^kg:[0-9A-Fa-f]{32}$/.test(String(key || '')),
  resolve: async (key, quality) => {
    const hash = String(key).slice(3).toUpperCase();
    const info = await upResolve('kugou', hash, quality);
    const br = info.bitrate || (info.quality === '320k' ? 320000 : 128000);
    const lvl = br >= 300000 ? 'exhigh' : 'standard';
    return {
      ok: true,
      source: 'kugou',
      sourceName: '酷狗',
      codec: info.codec || 'MP3',
      bitrate: br,
      lossless: !!info.lossless,
      level: lvl,
      requested: quality,
      downgraded: quality === 'lossless' || ((quality === 'exhigh' || quality === 'higher') && lvl === 'standard'),
      ...trialInfo(info)
    };
  }
});

function registerUpProtocol() {
  protocol.handle('upaudio', async (request) => {
    const { provider, id, quality } = parseUpId(request.url);
    if (!/^(kugou|qqapp)$/.test(provider) || !id) {
      return new Response('bad id', { status: 400, headers: { 'x-up-reason': 'UP_BAD_ID' } });
    }
    let info;
    try {
      info = await upResolve(provider, id, quality || undefined);
    } catch (e) {
      return new Response(String((e && e.message) || e), {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'x-up-reason': (e && e.code) || 'UP_ERROR' }
      });
    }

    const range = request.headers.get('range');
    const targets = info.urls && info.urls.length ? info.urls : [info.url];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('UP_HEAD_TIMEOUT')), UP_HEAD_TIMEOUT);
    let res = null;
    for (const target of targets) {
      try {
        const r0 = await net.fetch(target, {
          headers: { ...(info.headers || {}), ...(range ? { Range: range } : {}) },
          signal: ctrl.signal
        });
        if (r0.status === 401 || r0.status === 403 || r0.status === 404 || r0.status === 410) { try { r0.body?.cancel(); } catch {} continue; }
        res = r0; break;
      } catch (e) { /* 换下一条 */ }
    }
    if (!res) { clearTimeout(timer); return new Response('upstream expired', { status: 502, headers: { 'x-up-reason': 'UP_EXPIRED' } }); }
    clearTimeout(timer);
    console.log('[up]', provider, res.status, String(res.headers.get('content-type') || ''), info.url.slice(0, 70));
    if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
      try { ctrl.abort(); } catch {}
      const prefix = provider + ':' + id + ':';
      for (const ck of upCache.keys()) { if (ck.startsWith(prefix)) upCache.delete(ck); }
      return new Response('upstream ' + res.status, { status: 502, headers: { 'x-up-reason': 'UP_EXPIRED' } });
    }

    const h = new Headers();
    for (const k of PASSTHROUGH_HEADERS) {
      const v = res.headers.get(k);
      if (v) h.set(k, v);
    }
    if (!h.has('accept-ranges')) h.set('accept-ranges', 'bytes');
    h.set('cache-control', 'no-store');
    const ct = String(h.get('content-type') || '').toLowerCase();
    if (!/^audio\//i.test(ct) && !/^video\//i.test(ct)) {
      const isFlac = info.lossless || info.ext === '.flac' || /\.flac(?:$|\?)/i.test(String(info.url || ''));
      h.set('content-type', isFlac ? 'audio/flac' : 'audio/mpeg');
    } else if (ct.startsWith('audio/x-flac')) {
      h.set('content-type', 'audio/flac');
    }
    return new Response(proxyBody(res, ctrl, provider + ':' + id), { status: res.status, headers: h });
  });
}

function registerBilProtocol() {
  protocol.handle('bilaudio', async (request) => {
    const { bvid, cid } = parseBilId(request.url);
    if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) {
      return new Response('bad id', { status: 400, headers: { 'x-bil-reason': 'BIL_BAD_ID' } });
    }

    let info;
    try {
      info = await bil.playUrl(bvid, cid);
    } catch (e) {
      // 需要会员 / 无音轨：回 404 + 原因，渲染层按 mediaErr 走「跳过并提示」
      return new Response(String((e && e.message) || e), {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'x-bil-reason': (e && e.code) || 'BIL_ERROR' }
      });
    }

    const range = request.headers.get('range');
    let last = 0;

    for (const target of info.urls) {
      const ctrl = new AbortController();
      const headTimer = setTimeout(() => ctrl.abort(new Error('BIL_HEAD_TIMEOUT')), BIL_HEAD_TIMEOUT);
      let res;
      try {
        res = await net.fetch(target, {
          headers: {
            // CDN 校验 Referer 与 UA，缺了直接 403 —— 这是 B 站取流最常见的坑
            Referer: 'https://www.bilibili.com/',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Origin: 'https://www.bilibili.com',
            ...(range ? { Range: range } : {})
          },
          signal: ctrl.signal
        });
      } catch (e) {
        clearTimeout(headTimer);
        last = 0;
        continue;                        // 这条链连不上，换下一条
      }
      clearTimeout(headTimer);
      last = res.status;

      if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
        try { ctrl.abort(); } catch {}
        continue;                        // 地址过期 / 权限不足，试下一条
      }
      if (res.status >= 500) {
        try { ctrl.abort(); } catch {}
        continue;
      }

      const h = new Headers();
      for (const k of PASSTHROUGH_HEADERS) {
        const v = res.headers.get(k);
        if (v) h.set(k, v);
      }
      if (!h.has('accept-ranges')) h.set('accept-ranges', 'bytes');
      const ct = String(h.get('content-type') || '');
      if (!/^audio\//i.test(ct) && !/^video\//i.test(ct)) {
        h.set('content-type', info.fallback ? 'video/mp4' : 'audio/mp4');
      }
      return new Response(proxyBody(res, ctrl, 'bil:' + bvid + ':' + cid), { status: res.status, headers: h });
    }

    return new Response('upstream ' + last, {
      status: last ? 502 : 504,
      headers: { 'x-bil-reason': last ? 'BIL_UPSTREAM_FAIL' : 'BIL_UPSTREAM_TIMEOUT' }
    });
  });
}

/* ---------------- 网易云凭证 ----------------
 * 只存扫码登录换来的会话串（MUSIC_U / __csrf 等），不接收也不保存账号密码。
 * 用系统密钥库（Windows DPAPI / macOS Keychain）加密后落盘，settings.json 里不出现明文。
 */
const neAuthPath = path.join(userDir, 'ne-auth.bin');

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

function readNeCookie() {
  try {
    if (!fs.existsSync(neAuthPath)) return '';
    if (!safeStorage.isEncryptionAvailable()) return '';
    return safeStorage.decryptString(fs.readFileSync(neAuthPath));
  } catch { return ''; }
}

function writeNeCookie(cookie) {
  const v = String(cookie || '').trim();
  if (!v) {
    try { fs.unlinkSync(neAuthPath); } catch {}
    return false;
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('系统密钥库不可用，无法安全保存凭证');
  }
  fs.writeFileSync(neAuthPath, safeStorage.encryptString(v));
  return true;
}

/* ---------------- 哔哩哔哩凭证 ----------------
 * 与网易云同一套做法：只存会话串（SESSDATA / bili_jct / DedeUserID），
 * 用系统密钥库加密后落盘；settings.json 与日志里都不出现明文。
 * 单独一个文件是为了「删掉一个音源的登录」不会波及另一个。 */
/* 扫码走「官方登录页 + 隐藏窗口」：见 bilibili-qr.js 顶部注释 */
const bilQr = createQrLogin({ BrowserWindow, app });

const bilAuthPath = path.join(userDir, 'bil-auth.bin');

/* 只把 Cookie 的键名拿出来记日志，值一律不落盘 */
function parseBilCookieKeys(raw) {
  return String(raw || '')
    .replace(/^cookie:\s*/i, '')
    .split(/[;\n\r]+/)
    .map(x => x.trim().split('=')[0].toLowerCase())
    .filter(Boolean);
}

function readBilCookie() {
  try {
    if (!fs.existsSync(bilAuthPath)) return '';
    if (!safeStorage.isEncryptionAvailable()) return '';
    return safeStorage.decryptString(fs.readFileSync(bilAuthPath));
  } catch { return ''; }
}

function writeBilCookie(cookie) {
  const v = String(cookie || '').trim();
  if (!v) {
    try { fs.unlinkSync(bilAuthPath); } catch {}
    return false;
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('系统密钥库不可用，无法安全保存凭证');
  }
  fs.writeFileSync(bilAuthPath, safeStorage.encryptString(v));
  return true;
}

/* ---------------- 持久化（实现见 storage.js） ---------------- */
function readPlayPosFile() {
  try {
    const raw = JSON.parse(fs.readFileSync(playPosPath, 'utf8'));
    if (raw && typeof raw === 'object' && typeof raw.id === 'string' && raw.id) return raw;
  } catch {}
  return null;
}

const DEFAULT_SETTINGS = {
  theme: 'auto', volume: 0.78, shuffle: false, repeat: 'off', sinkId: '', muted: false,
  lat: 31.2304, lon: 121.4737, city: '上海', globalKeys: true,
  quality: 'exhigh',           // 网易云音质档位：standard / higher / exhigh / lossless
  lyricTrans: true,            // 歌词翻译默认显示；没有译文的歌不受影响
  lyricOffsets: {},            // 每首歌独立歌词时间偏移（秒），按 track.path 键存
  closeAction: 'exit',         // 点击关闭按钮行为：exit 直接退出 / tray 最小化到系统托盘
  taskbarProgress: true,       // 任务栏图标播放进度条
  lowMotion: false,            // 省电 / 低动效模式（关闭非激活歌词模糊与大半径玻璃滤镜）
  dlyrLocked: false,           // 桌面悬浮歌词鼠标穿透锁定
  dlyrBounds: null,            // 桌面悬浮歌词上次位置与尺寸
  dlyrStyle: DEFAULT_DLYR_STYLE,
  keyMap: DEFAULT_KEY_MAP,
  usbExclusive: false,         // WASAPI USB 独占输出开关（Phase 1+2：本地与在线直通）
  exclusiveDeviceId: '',       // WASAPI 独占输出目标端点 ID（空串=默认输出端点）
  gapless: false,              // Phase 3：原生双解码缓冲无缝播放开关（同采样率零间隙衔接）
  replayGain: 'off', rgPreamp: 0, rgBypassBitPerfect: true,
  watchDirs: [], autoSyncDirs: true,
  autoSourceFallback: false
};

const BACKUP_SETTINGS_ALLOWLIST = [
  'theme', 'volume', 'shuffle', 'repeat', 'muted', 'lat', 'lon', 'city', 'globalKeys',
  'quality', 'lyricTrans', 'lyricOffsets', 'closeAction', 'taskbarProgress', 'lowMotion',
  'dlyrLocked', 'dlyrStyle', 'keyMap', 'usbExclusive', 'gapless', 'replayGain', 'rgPreamp',
  'rgBypassBitPerfect', 'autoSyncDirs', 'autoSourceFallback'
];

let isQuitting = false;
let isMini = false;
let preMini = null;
let cachedCloseAction = 'exit';
let cachedPlaybackSettings = null;
function playbackSettings() {
  return cachedPlaybackSettings || readJSON(settingsPath, {}) || {};
}
function refreshPlaybackSettings(s) {
  cachedPlaybackSettings = {
    upstream: s?.upstream || {},
    dlyrBounds: s?.dlyrBounds || null
  };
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

/* ---------------- 元数据 ---------------- */
let mmPromise = null;
const getMM = () => (mmPromise ||= import('music-metadata'));

function guessFromName(file) {
  const base = path.basename(file, path.extname(file));
  const m = /^(.*?)\s+-\s+(.*)$/.exec(base);
  if (m) return { title: m[2].trim(), artist: m[1].trim(), album: '' };
  return { title: base, artist: '未知艺人', album: '' };
}

/* 同目录的通用封面只读一次：一张 cover.jpg 被整张专辑共享，没必要每首读一遍 */
const dirCoverCache = new Map();
const DIR_COVER_MAX_BYTES = 32 * 1024 * 1024;
let dirCoverBytes = 0;
let dirCoverRevision = 0;

function clearDirCoverCache() {
  dirCoverRevision++;
  dirCoverCache.clear();
  dirCoverBytes = 0;
}

async function readImage(dir, name) {
  const ext = path.extname(name).toLowerCase();
  if (!IMG_EXT.has(ext)) return null;
  try {
    const buf = await fsp.readFile(path.join(dir, name));
    if (buf.length > 12 * 1024 * 1024) return null;
    return `data:${IMG_MIME[ext]};base64,${buf.toString('base64')}`;
  } catch { return null; }
}

async function sidecarCover(file) {
  const revision = dirCoverRevision;
  const dir = path.dirname(file);
  let files;
  try { files = await fsp.readdir(dir); } catch { return null; }
  const lower = new Map();
  for (const name of files) lower.set(name.toLowerCase(), name);
  const base = path.basename(file, path.extname(file)).toLowerCase();

  // 1) 与曲目同名的封面：每首不同，不缓存
  for (const ext of IMG_EXT) {
    const real = lower.get(base + ext);
    if (real) { const data = await readImage(dir, real); if (data) return data; }
  }
  // 2) 目录通用封面：整目录共享，按目录缓存，避免 N 首重复读同一张图
  const cached = dirCoverCache.get(dir);
  if (cached) {
    dirCoverCache.delete(dir);
    dirCoverCache.set(dir, cached);
    return cached;
  }
  let found = null;
  for (const n of SIDECAR_NAMES) {
    const real = lower.get(n);
    if (real) { found = await readImage(dir, real); if (found) break; }
  }
  // 只缓存「读到了」的结果：之前这里把 null 也按目录写死，只要第一次读的时候封面还没就位
  // （正在拷文件、刚改完名），整个会话里这一整个目录都不会再有封面。
  // data URL 仅含 ASCII，按字符串长度估算缓存占用。
  if (found && revision === dirCoverRevision && found.length <= DIR_COVER_MAX_BYTES) {
    dirCoverBytes -= dirCoverCache.get(dir)?.length || 0;
    dirCoverCache.delete(dir);
    dirCoverCache.set(dir, found);
    dirCoverBytes += found.length;
    while (dirCoverBytes > DIR_COVER_MAX_BYTES) {
      const oldest = dirCoverCache.keys().next().value;
      dirCoverBytes -= dirCoverCache.get(oldest).length;
      dirCoverCache.delete(oldest);
    }
  }
  return found;
}

/* 内嵌歌词与封面互不影响：歌词无论 withCover 与否都要取，否则"内嵌兜底"永远为空 */
function pickLyrics(common, withTranslation = false) {
  const list = (common && common.lyrics) || [];
  let text = '', tr = '';
  for (const entry of list) {
    const value = typeof entry === 'string' ? entry : entry && entry.text;
    if (!value) continue;
    if (text) {
      // 只检查第二份非空歌词，即使第三份有时间轴也不替代它。
      if (/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(value)) tr = value;
      break;
    }
    text = value;
    if (!withTranslation) break;
  }
  return { text, tr };
}

const REPLAYGAIN_FIELDS = {
  replaygain_track_gain: 'tg', replaygain_track_peak: 'tp',
  replaygain_album_gain: 'ag', replaygain_album_peak: 'ap'
};

function parseReplayGain(meta) {
  function readValue(value, isPeak) {
    if (value && typeof value === 'object') value = isPeak ? value.ratio : value.dB;
    if (typeof value === 'string') {
      const number = value.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(dB)?$/i);
      value = number && !(isPeak && number[2]) ? Number(number[1]) : null;
    }
    return Number.isFinite(value) && (!isPeak || value > 0) ? value : null;
  }

  const rg = {};
  for (const [tag, key] of Object.entries(REPLAYGAIN_FIELDS)) {
    rg[key] = readValue(meta.common?.[tag], key[1] === 'p');
  }
  if (Object.values(rg).includes(null)) {
    for (const tags of Object.values(meta.native || {})) {
      for (const { id, value } of tags) {
        const tag = String(id).replace(/^TXXX[:/]/i, '').toLowerCase();
        const key = Object.hasOwn(REPLAYGAIN_FIELDS, tag) && REPLAYGAIN_FIELDS[tag];
        if (key && rg[key] === null) rg[key] = readValue(value, key[1] === 'p');
      }
    }
  }
  return Object.values(rg).some(value => value !== null) ? rg : null;
}

async function readTrack(file, withCover = false, stat = null) {
  const g = guessFromName(file);
  const out = {
    path: file, title: g.title, artist: g.artist, album: g.album,
    duration: 0, codec: '', sampleRate: 0, bitDepth: 0, bitrate: 0, lossless: false, cover: null
  };
  try {
    const st = stat || await fsp.stat(file);
    out.mtimeMs = Math.round(st.mtimeMs);
    out.size = st.size;
    const mm = await getMM();
    const meta = await mm.parseFile(file, { duration: true, skipCovers: !withCover });
    const c = meta.common || {};
    if (c.title) out.title = c.title;
    if (c.artist) out.artist = c.artist;
    if (c.album) out.album = c.album;
    out.duration = Math.round(meta.format?.duration || 0);
    out.codec = (meta.format?.codec || path.extname(file).slice(1)).toUpperCase();
    out.sampleRate = meta.format?.sampleRate || 0;
    out.bitDepth = meta.format?.bitsPerSample || 0;
    out.bitrate = meta.format?.bitrate || 0;
    out.lossless = !!meta.format?.lossless;
    const rg = parseReplayGain(meta);
    if (rg) out.rg = rg;

    const { text } = pickLyrics(c);
    if (text) out.embeddedLyrics = text;

    if (withCover) {
      const pic = (c.picture || [])[0];
      out.cover = pic
        ? `data:${pic.format || 'image/jpeg'};base64,${Buffer.from(pic.data).toString('base64')}`
        : await sidecarCover(file);
    }
  } catch (e) {
    out.error = String((e && e.message) || e);
  }
  return out;
}

const TR_SIDECAR = ['.zh.lrc', '.zh-CN.lrc', '.trans.lrc', '.tlyric.lrc'];
async function findLyricSidecars(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file));
  let names = [];
  try { names = await fsp.readdir(dir); } catch {}
  const lower = new Map();
  const mainKey = base.toLowerCase() + '.lrc';
  let mainName;
  for (const name of names) {
    const key = name.toLowerCase();
    if (!mainName && key === mainKey) mainName = name;
    lower.set(key, name);
  }
  // 原词优先目录中首个同名文件，目录枚举失败时仍尝试精确文件名。
  let side = null, trSide = null;
  const candidates = [base + '.lrc'];
  if (mainName) candidates.unshift(path.join(dir, mainName));
  for (const candidate of candidates) {
    const p = path.isAbsolute(candidate) ? candidate : path.join(dir, candidate);
    try { if ((await fsp.stat(p)).isFile()) { side = p; break; } } catch {}
  }
  for (const suf of TR_SIDECAR) {
    const hit = lower.get((base + suf).toLowerCase());
    if (!hit) continue;
    const p = path.join(dir, hit);
    try { if ((await fsp.stat(p)).isFile()) { trSide = p; break; } } catch {}
  }
  return { side, trSide };
}

async function scanFolder(dir, acc = [], onError = null) {
  let list = [];
  try { list = await fsp.readdir(dir, { withFileTypes: true }); }
  catch { onError?.(dir); return acc; }
  for (const d of list) {
    if (d.name.startsWith('.')) continue;
    const full = path.join(dir, d.name);
    if (d.isDirectory()) await scanFolder(full, acc, onError);
    else if (AUDIO_EXT.has(path.extname(d.name).toLowerCase())) acc.push(full);
  }
  return acc;
}

/* 有限并发：串行解析大目录会把主进程 CPU 打满，1000 首要等很久且全程无反馈 */
async function mapLimit(items, limit, fn) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) || 1 }, async () => {
    while (idx < items.length) {
      const i = idx++;
      await fn(items[i]);
    }
  });
  await Promise.all(workers);
}

function normalizeWatchDirs(dirs) {
  const unique = new Map();
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) continue;
    const full = path.resolve(dir);
    const key = localPathKey(full);
    if (!unique.has(key)) unique.set(key, full);
  }
  return [...unique.values()];
}

function isInsideDir(file, dir) {
  const relative = path.relative(dir, file);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function missingLocalFile(file) {
  try { return !(await fsp.stat(file)).isFile(); }
  catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR'; }
}

async function syncWatchDirs(dirs, known) {
  const roots = normalizeWatchDirs(dirs);
  const previous = new Map();
  for (const [file, info] of Object.entries(known || {})) {
    if (isLocalAudioPath(file)) previous.set(localPathKey(path.resolve(file)), { file, info });
  }
  const found = new Map();
  const unreadable = new Set();
  for (const root of roots) {
    const files = await scanFolder(root, [], dir => unreadable.add(dir));
    for (const file of files) found.set(localPathKey(file), file);
  }

  const added = [], updated = [], removedPaths = [];
  let skipped = 0;
  await mapLimit([...found], 6, async ([key, file]) => {
    const st = await fsp.stat(file).catch(() => null);
    if (!st?.isFile()) return;
    const old = previous.get(key);
    if (old?.info?.mtimeMs === Math.round(st.mtimeMs) && old.info.size === st.size) {
      skipped++;
      return;
    }
    const track = await readTrack(file, false, st);
    if (old) track.path = old.file;
    (old ? updated : added).push(track);
  });

  const available = roots.filter(dir => !unreadable.has(dir));
  const candidates = [];
  await mapLimit([...previous], 6, async ([key, { file }]) => {
    if (found.has(key) || !available.some(dir => isInsideDir(key, localPathKey(dir)))) return;
    for (const dir of unreadable) if (isInsideDir(key, localPathKey(dir))) return;
    if (await missingLocalFile(file)) candidates.push({ key, file });
  });
  if (candidates.length) {
    // 删除前重新确认根目录仍可读，防止磁盘在扫描期间卸载。
    for (const dir of available) {
      try { await fsp.readdir(dir); } catch { unreadable.add(dir); }
    }
    for (const { key, file } of candidates) {
      if (available.some(dir => !unreadable.has(dir) && isInsideDir(key, localPathKey(dir)))) removedPaths.push(file);
    }
  }
  return { ok: true, added, updated, removedPaths, skipped, missingDirs: roots.filter(dir => unreadable.has(dir)) };
}

const scanState = { busy: false, abort: false };
const send = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); };

/* ---------------- 任务栏缩略图 / 系统托盘 / 桌面悬浮歌词（模块化拆分） ---------------- */
const thumbar = createThumbar({
  appName: APP_NAME,
  baseDir: __dirname,
  userDir,
  nativeImage,
  nativeTheme,
  getWin: () => win,
  send,
  logCrash
});

function showMainWindow() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

const desktopLyric = createDesktopLyric({
  BrowserWindow,
  screen,
  baseDir: __dirname,
  onStateChange: (st) => {
    syncMainBackgroundThrottling();
    appTray.updateState({ dlyr: !!st.open });
    send('dlyr:state', st);
  },
  logCrash
});

function syncMainBackgroundThrottling() {
  if (!win || win.isDestroyed()) return;
  try { win.webContents.setBackgroundThrottling(!desktopLyric.isOpen()); }
  catch (e) { logCrash('main-background-throttling', e); }
}

const appTray = createAppTray({
  appName: APP_NAME,
  baseDir: __dirname,
  Tray,
  Menu,
  nativeImage,
  getWin: () => win,
  send,
  onShowMain: showMainWindow,
  onToggleMini: () => setMiniMode(!isMini),
  onToggleDlyr: () => {
    desktopLyric.toggle({ bounds: playbackSettings().dlyrBounds || null });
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
  if (!win || win.isDestroyed()) return false;
  const want = !!on;
  if (want === isMini) return isMini;
  if (want) {
    if (win.isFullScreen()) setFullscreen(false);
    preMini = { maximized: win.isMaximized(), bounds: win.getNormalBounds() };
    if (win.isMaximized()) win.unmaximize();
    isMini = true;
    win.setMinimumSize(340, 102);
    win.setMaximumSize(560, 160);
    const wa = screen.getPrimaryDisplay().workArea;
    const w = 384, h = 116;
    const x = Math.round(wa.x + wa.width - w - 24);
    const y = Math.round(wa.y + wa.height - h - 24);
    win.setBounds({ x, y, width: w, height: h }, false);
    try { win.setAlwaysOnTop(true, 'floating'); } catch {}
    appTray.updateState({ mini: true });
    send('win:state', { mini: true, maximized: false, fullscreen: false });
    return true;
  }
  isMini = false;
  try { win.setAlwaysOnTop(false); } catch {}
  win.setMaximumSize(0, 0);
  win.setMinimumSize(860, 560);
  const s = preMini;
  preMini = null;
  if (s && s.bounds) {
    const bw = Math.max(860, s.bounds.width || 1100);
    const bh = Math.max(560, s.bounds.height || 700);
    win.setBounds({ x: s.bounds.x, y: s.bounds.y, width: bw, height: bh }, false);
    if (s.maximized) win.maximize();
  } else {
    win.setSize(1100, 700);
  }
  appTray.updateState({ mini: false });
  send('win:state', { mini: false, maximized: win.isMaximized() });
  return false;
}

/* ---------------- 窗口 ---------------- */
function syncMainWindowVisibility(state = {}) {
  if (!win || win.isDestroyed()) return;
  send('win:state', { ...state, minimized: win.isMinimized(), hidden: !win.isVisible() });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 700, minWidth: 860, minHeight: 560,
    frame: false, backgroundColor: '#0b0b0e', show: false,
    title: APP_NAME,
    /* 窗口/任务栏图标：打包后 exe 自带图标，但开发态与部分系统仍读这里 */
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  syncMainBackgroundThrottling();
  win.on('close', (e) => {
    if (!isQuitting && cachedCloseAction === 'tray' && appTray.isReady()) {
      e.preventDefault();
      win.hide();
      return;
    }
    desktopLyric.close();
  });
  win.on('closed', () => { audioExclusive.dispose(); thumbar.onWindowClosed(); isMini = false; preMini = null; win = null; openFilesReady = false; });
  thumbar.hookMessages(win);
  win.webContents.on('did-start-navigation', (details, _url, isInPlace, isMainFrame) => {
    if ((details.isMainFrame ?? isMainFrame) && !(details.isSameDocument ?? isInPlace)) openFilesReady = false;
  });
  // 渲染进程崩溃时留证并给一次自动恢复，总比留个白窗口强
  win.webContents.on('render-process-gone', (_e, details) => {
    logCrash('render-process-gone', JSON.stringify(details));
    if (!win || win.isDestroyed()) return;
    if (details && details.reason === 'clean-exit') return;
    try { win.webContents.reload(); } catch {}
  });
  win.webContents.on('preload-error', (_e, p, err) => logCrash('preload-error ' + p, err));

  const q = (process.env.SHOT_T || process.env.SHOT_OPEN)
    ? { query: { t: process.env.SHOT_T || '', open: process.env.SHOT_OPEN || '' } }
    : undefined;
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), q);
  win.once('ready-to-show', () => {
    win.show();
    if (!thumbar.apply('ready-to-show')) thumbar.scheduleRetry();
  });
  win.on('show', () => {
    syncMainWindowVisibility();
    if (!thumbar.apply('show')) thumbar.scheduleRetry();
  });
  win.on('hide', () => syncMainWindowVisibility());
  win.on('focus', () => { if (!thumbar.state.applied) thumbar.apply('focus'); });
  win.on('blur', () => { if (!thumbar.state.applied) thumbar.apply('blur'); });
  win.on('minimize', () => {
    syncMainWindowVisibility();
    thumbar.apply('minimize');
  });
  win.on('restore', () => {
    syncMainWindowVisibility();
    thumbar.apply('restore');
  });
  win.on('maximize', () => send('win:state', { maximized: true }));
  win.on('unmaximize', () => send('win:state', { maximized: false }));
  win.on('enter-full-screen', () => syncMainWindowVisibility({ fullscreen: true, maximized: false }));
  win.on('leave-full-screen', () => {
    const wasMax = !!(preFull && preFull.maximized);
    restoreFromFull();
    // maximize() 在 Windows 上异步生效，此刻 isMaximized 可能仍是 false；
    // 按即将还原的目标状态回报，随后的 maximize 事件会再校正一次。
    send('win:state', { fullscreen: false, maximized: wasMax ? true : win.isMaximized() });
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (process.env.SHOT) {
    win.webContents.once('did-finish-load', () => {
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
      await win.webContents.executeJavaScript(
        `(() => { const el = document.querySelector('.ln.on'); if (el) el.style.setProperty('--p', ${JSON.stringify(process.env.SHOT_P)}); return true; })()`
      );
      await new Promise(r => setTimeout(r, 120));
    }
    const rect = process.env.SHOT_RECT
      ? (([x, y, width, height]) => ({ x, y, width, height }))(process.env.SHOT_RECT.split(',').map(Number))
      : undefined;
    const img = await win.webContents.capturePage(rect);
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
  if (!win || win.isDestroyed()) return false;
  if (on) {
    if (win.isFullScreen()) return true;
    // getNormalBounds 拿的是「还原态」尺寸，最大化时也能拿到正确值
    preFull = { maximized: win.isMaximized(), bounds: win.getNormalBounds() };
    win.setFullScreen(true);
    return true;
  }
  if (!win.isFullScreen()) return false;
  win.setFullScreen(false);
  return false;
}

function restoreFromFull() {
  const s = preFull;
  preFull = null;
  if (!s || !win || win.isDestroyed()) return;
  if (s.maximized) { win.maximize(); return; }
  if (win.isMaximized()) win.unmaximize();
  win.setBounds(s.bounds);
}

/* ---------------- IPC ---------------- */
ipcMain.handle('dialog:files', async () => {
  if (!win || win.isDestroyed()) return [];
  const r = await dialog.showOpenDialog(win, {
    title: '选择音乐文件', properties: ['openFile', 'multiSelections'],
    filters: [{ name: '音频', extensions: [...AUDIO_EXT].map(e => e.slice(1)) }]
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('dialog:folder', async () => {
  if (!win || win.isDestroyed()) return [];
  const r = await dialog.showOpenDialog(win, { title: '选择音乐文件夹', properties: ['openDirectory'] });
  return r.canceled ? [] : r.filePaths;
});

/* ---------------- 歌单文件 ---------------- */
const PLAYLIST_JSON_EXT = '.nckik-pl.json';
const PLAYLIST_FILTERS = [
  { name: 'Nckik 跨源歌单', extensions: ['nckik-pl.json'] },
  { name: 'M3U8 播放列表', extensions: ['m3u8'] }
];
const PLAYLIST_ONLINE_ID = /^(?:ne:\d+|bil:BV[0-9A-Za-z]{10}(?::\d+)?|qq:[0-9A-Za-z]{8,24}|kg:[0-9A-Fa-f]{32})$/;
const textField = value => typeof value === 'string' ? value : '';
const durationSeconds = value => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const ipcResultError = (e, code) => ({
  ok: false, error: { code: e?.code || code, message: e?.message || String(e) }
});

function normalizePlaylistFileItems(list) {
  const seen = new Set();
  const items = [];
  for (const row of list) {
    const id = textField(row?.id);
    if (!id || /[\0\r\n]/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const item = {
      id, title: textField(row.title) || '未知曲目', artist: textField(row.artist),
      album: textField(row.album), albumMid: textField(row.albumMid), duration: durationSeconds(row.duration)
    };
    if (/^(?:https?:)?\/\//i.test(textField(row.coverUrl))) item.coverUrl = row.coverUrl;
    items.push(item);
  }
  return items;
}

function encodePlaylist(items, format) {
  if (format === 'json') {
    return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), items }, null, 2) + '\n';
  }
  const oneLine = value => value.replace(/[\r\n]+/g, ' ');
  const lines = ['#EXTM3U'];
  for (const { id, title, artist, duration } of items) {
    lines.push('#EXTINF:' + duration + ',' + oneLine(artist) + ' - ' + oneLine(title), id);
  }
  return lines.join('\n') + '\n';
}

function decodePlaylist(text, format, filePath) {
  const body = text.replace(/^\uFEFF/, '');
  if (format === 'json') {
    const document = JSON.parse(body);
    if (document?.version !== 1 || !Array.isArray(document.items)) throw new Error('无效的 Nckik 歌单');
    return normalizePlaylistFileItems(document.items);
  }
  const rows = [];
  let info = null;
  for (const raw of body.split(/\r\n|[\r\n]/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const match = /^#EXTINF\s*:\s*(-?\d+(?:\.\d+)?)\s*,(.*)$/i.exec(line);
      if (match) {
        const label = match[2];
        const cut = label.indexOf(' - ');
        info = {
          title: (cut < 0 ? label : label.slice(cut + 3)).trim(),
          artist: cut < 0 ? '' : label.slice(0, cut).trim(),
          duration: durationSeconds(match[1])
        };
      }
      continue;
    }
    const meta = info;
    info = null;
    if (line.includes('\0')) continue;
    let id = line;
    if (!PLAYLIST_ONLINE_ID.test(id)) {
      try {
        if (/^file:\/\//i.test(id)) id = fileURLToPath(id);
        else if (/^[a-z][a-z\d+.-]*:\/\//i.test(id) && !/^[a-z]:/i.test(id)) continue;
        else if (!/^(?:[a-z]:[\\/]|\\\\)/i.test(id)) id = path.resolve(path.dirname(filePath), id);
      } catch { continue; }
    }
    rows.push({
      ...meta, id,
      title: meta?.title || (PLAYLIST_ONLINE_ID.test(id) ? id : path.win32.parse(path.basename(id)).name)
    });
  }
  return normalizePlaylistFileItems(rows);
}

/* 先写完所有临时文件，再用同目录重命名发布，读取方始终只看到完整的文件。 */
async function writeTextFiles(files) {
  const pending = [];
  const published = [];
  try {
    for (const [filePath, text] of files) {
      const tmp = path.join(path.dirname(filePath), '.nckik-' + randomUUID() + '.tmp');
      const file = await fsp.open(tmp, 'wx');
      pending.push([tmp, filePath]);
      try { await file.writeFile(text, 'utf8'); }
      finally { await file.close(); }
    }
    for (const [tmp, filePath] of pending.slice(0, -1)) {
      const old = await fsp.readFile(filePath).catch(e => {
        if (e.code !== 'ENOENT') throw e;
        return null;
      });
      await fsp.rename(tmp, filePath);
      published.push([filePath, old]);
    }
    await fsp.rename(...pending.at(-1));
  } catch (e) {
    // 原词发布失败时还原先发布的译文，保留重试前的两份歌词。
    for (const [filePath, old] of published.reverse()) {
      if (old === null) await fsp.unlink(filePath);
      else await writeTextFiles([[filePath, old]]);
    }
    throw e;
  } finally {
    await Promise.all(pending.map(([tmp]) => fsp.unlink(tmp).catch(() => {})));
  }
}

ipcMain.handle('playlist:export', async (_e, arg) => {
  if (!win || win.isDestroyed()) return { ok: true, canceled: true };
  try {
    if (!Array.isArray(arg?.items)) throw new Error('歌单曲目格式无效');
    const items = normalizePlaylistFileItems(arg.items);
    const r = await dialog.showSaveDialog(win, {
      title: '导出播放列表', defaultPath: '播放列表', filters: PLAYLIST_FILTERS
    });
    if (r.canceled || !r.filePath) return { ok: true, canceled: true };
    let filePath = r.filePath;
    const format = /\.m3u8$/i.test(filePath) ? 'm3u8' : 'json';
    if (format === 'json' && !filePath.toLowerCase().endsWith(PLAYLIST_JSON_EXT)) filePath += PLAYLIST_JSON_EXT;
    await writeTextFiles([[filePath, encodePlaylist(items, format)]]);
    return { ok: true, filePath, count: items.length, format };
  } catch (e) { return ipcResultError(e, 'E_PLAYLIST_EXPORT'); }
});

ipcMain.handle('playlist:import', async () => {
  if (!win || win.isDestroyed()) return { ok: true, canceled: true };
  try {
    const r = await dialog.showOpenDialog(win, {
      title: '导入播放列表', properties: ['openFile'],
      filters: [PLAYLIST_FILTERS[0], { name: 'M3U 播放列表', extensions: ['m3u8', 'm3u'] }]
    });
    if (r.canceled || !r.filePaths?.length) return { ok: true, canceled: true };
    const [filePath] = r.filePaths;
    const format = filePath.toLowerCase().endsWith(PLAYLIST_JSON_EXT) ? 'json' : 'm3u8';
    if (format === 'm3u8' && !/\.m3u8?$/i.test(filePath)) throw new Error('不支持这种歌单格式');
    const items = decodePlaylist(await fsp.readFile(filePath, 'utf8'), format, filePath);
    return { ok: true, items, format, filePath };
  } catch (e) { return ipcResultError(e, 'E_PLAYLIST_IMPORT'); }
});

ipcMain.handle('scan:cancel', () => { scanState.abort = true; return true; });

ipcMain.handle('lib:scan', async (_e, { files = [], dirs = [] } = {}) => {
  if (scanState.busy) return [];
  scanState.busy = true;
  scanState.abort = false;
  const out = [];
  try {
    const all = new Map();
    // 拖进来的路径可能是文件也可能是目录，两种都收。
    for (const f of files) {
      if (scanState.abort) return out;
      try {
        const st = await fsp.stat(f);
        if (st.isDirectory()) {
          for (const file of await scanFolder(f)) if (!all.has(file)) all.set(file, null);
        } else if (st.isFile() && AUDIO_EXT.has(path.extname(f).toLowerCase())) all.set(f, st);
      } catch {}
    }
    for (const d of dirs) {
      if (scanState.abort) return out;
      for (const file of await scanFolder(d)) if (!all.has(file)) all.set(file, null);
    }
    const list = [...all];
    let done = 0;
    send('scan:progress', { done: 0, total: list.length });
    await mapLimit(list, 6, async ([f, st]) => {
      if (scanState.abort) return;
      const t = await readTrack(f, false, st);
      if (scanState.abort) return;
      out.push(t);
      done++;
      if (done % 8 === 0 || done === list.length) send('scan:progress', { done, total: list.length });
    });
  } finally {
    scanState.busy = false;
  }
  return out;
});

ipcMain.handle('lib:syncDirs', (_e, { dirs, known } = {}) => {
  if (!known || typeof known !== 'object' || Array.isArray(known)) {
    const library = readJSON(libraryPath, []);
    known = Object.fromEntries((Array.isArray(library) ? library : [])
      .filter(t => isLocalAudioPath(t?.path))
      .map(t => [t.path, { mtimeMs: t.mtimeMs, size: t.size }]));
  }
  return syncWatchDirs(dirs, known);
});

ipcMain.handle('lib:pruneMissing', async (_e, paths) => {
  const local = [...new Set((Array.isArray(paths) ? paths : []).filter(isLocalAudioPath))];
  const missing = [];
  await mapLimit(local, 6, async file => {
    if (await missingLocalFile(file)) missing.push(file);
  });
  return { ok: true, missing, checked: local.length };
});

const isNeKey = p => typeof p === 'string' && p.startsWith('ne:');
/* 哔哩哔哩的键形如 bil:<bvid>:<cid>；cid 可能是 0（搜索阶段还没有），
 * 取流前由 bil:url 补齐 —— 所以这里只校验前缀与 bvid。 */
const isBilKey = p => typeof p === 'string' && p.startsWith('bil:') && /^bil:BV[0-9A-Za-z]{10}(:\d+)?$/.test(p);
const bilParts = p => {
  const [, bvid = '', cid = '0'] = String(p).split(':');
  return { bvid, cid: Number(cid) || 0 };
};

ipcMain.handle('track:detail', async (_e, file) => {
  // 远程音源的封面/时长在搜索与详情阶段已经拿到，没有本地文件可解析
  if (isNeKey(file)) return { source: 'netease' };
  if (isBilKey(file) || (typeof file === 'string' && file.startsWith('bil:'))) return { source: 'bilibili' };
  return readTrack(file, true);
});

/* 上游曲目为什么播不了：给渲染层一个「人话」的理由（VIP/版权/超时），
 * 别让 <audio> 只能报「格式不支持」。解析结果在主进程有 90s 缓存，问了不亏。 */
ipcMain.handle('quality:resolve', async (_e, arg) => {
  const key = String((arg && arg.key) || '').trim();
  const q = setGlobalQuality((arg && arg.quality) || currentQuality);
  const prov = QUALITY_PROVIDERS.find(p => p.match(key));
  if (!prov) return { ok: true, supported: false, requested: q };
  try {
    const res = await prov.resolve(key, q);
    return { ...res, ok: true, supported: true };
  } catch (e) {
    return {
      ok: false,
      supported: true,
      source: prov.id,
      sourceName: prov.name,
      error: { code: String((e && e.code) || 'E_QUALITY'), message: String((e && e.message) || '音质解析失败') }
    };
  }
});

ipcMain.handle('up:check', async (_e, key) => {
  const s = String(key || '');
  const m = /^(kg|qq):(.+)$/.exec(s);
  if (!m) return { ok: false, code: 'E_BAD_KEY', message: '未知的上游曲目' };
  const provider = m[1] === 'kg' ? 'kugou' : 'qqapp';
  try {
    await upResolve(provider, m[2]);
    return { ok: true };
  } catch (e) {
    return { ok: false, code: String((e && e.code) || 'E_UPSTREAM'), message: String((e && e.message) || '上游取流失败') };
  }
});

function upstreamLyricLrc(lines) {
  return (lines || []).map(l => {
    const ticks = Math.round(l.t * 100);
    const minute = String(Math.floor(ticks / 6000)).padStart(2, '0');
    const second = String(Math.floor(ticks / 100) % 60).padStart(2, '0');
    const fraction = String(ticks % 100).padStart(2, '0');
    return `[${minute}:${second}.${fraction}]${l.text}`;
  }).join('\n');
}

ipcMain.handle('track:lyric', async (_e, file) => {
  /* 上游曲目（kg:<hash> / qq:<mid>）的歌词同样在这里返回，
   * 渲染层不用为「歌词从哪来」分叉。 */
  if (typeof file === 'string' && /^(kg|qq):/.test(file)) {
    try {
      const meta = await upstreamMetaOf(file, '', { needCover: false });
      const text = upstreamLyricLrc(meta.lyric);
      /* 译文与原文同形（都是 LRC 文本），渲染层用既有的 mergeTranslation 按时间轴对齐 */
      const tr = upstreamLyricLrc(meta.trans);
      return { text, tr, source: file.slice(0, 2) === 'kg' ? '酷狗' : 'QQ 音乐', note: text ? '' : '这首歌上游没有提供歌词' };
    } catch (e) {
      return { text: '', source: '', note: String((e && e.message) || e) };
    }
  }
  if (isNeKey(file)) {
    try { return await ne.lyric(Number(file.slice(3))); }
    catch (e) { return { text: '', source: '', note: String((e && e.message) || e) }; }
  }
  if (typeof file === 'string' && file.startsWith('bil:')) {
    // 视频没有歌词接口：明确说「没有」，别让界面一直转圈等一个不会来的结果
    return { text: '', source: '', note: '哔哩哔哩视频没有歌词' };
  }
  const { side, trSide } = await findLyricSidecars(file);
  const readTr = async () => {
    if (!trSide) return '';
    try { return await fsp.readFile(trSide, 'utf8'); } catch { return ''; }
  };
  if (side) {
    try {
      return { text: await fsp.readFile(side, 'utf8'), tr: await readTr(), source: path.basename(side) };
    } catch {}
  }
  // 只取歌词：不解析封面、不读时长，比整条 readTrack 轻得多
  try {
    const mm = await getMM();
    const meta = await mm.parseFile(file, { duration: false, skipCovers: true });
    const { text, tr } = pickLyrics(meta.common, true);
    return { text, tr, source: text ? '内嵌' : '' };
  } catch { return { text: '', source: '' }; }
});

function normalizeSettings(s) {
  const st = { ...DEFAULT_SETTINGS, ...s };
  st.watchDirs = normalizeWatchDirs(st.watchDirs);
  st.keyMap = normalizeKeyMap(st.keyMap);
  st.dlyrStyle = normalizeDlyrStyle(st.dlyrStyle);
  st.autoSourceFallback = Boolean(st.autoSourceFallback);
  return st;
}

ipcMain.handle('settings:get', () => {
  const st = normalizeSettings(readJSON(settingsPath, {}));
  const sep = readPlayPosFile();
  if (sep) {
    const curAt = (st.playPos && Number(st.playPos.at)) || 0;
    const sepAt = Number(sep.at) || 0;
    if (!st.playPos || sepAt >= curAt) st.playPos = sep;
  }
  return st;
});
function applySavedSettings(s) {
  refreshPlaybackSettings(s);
  // 音质档位不只是界面开关：neaudio / upaudio / 回环微代理在解析地址时共用主进程这一份。
  if (s && s.quality) setGlobalQuality(s.quality);
  if (s && (s.closeAction === 'tray' || s.closeAction === 'exit')) cachedCloseAction = s.closeAction;
}
ipcMain.handle('settings:set', async (_e, s) => {
  applySavedSettings(s);
  await writeJSONAsync(settingsPath, normalizeSettings(s), true);
  return true;
});

ipcMain.on('playpos:set', (_e, pos) => {
  const clean = (pos && typeof pos === 'object' && typeof pos.id === 'string' && pos.id)
    ? { id: pos.id, t: Number(pos.t) || 0, at: Number(pos.at) || Date.now() }
    : null;
  writeJSONAsync(playPosPath, clean, false);
});

ipcMain.handle('library:get', () => readJSON(libraryPath, []));
ipcMain.handle('library:set', async (_e, list) => {
  if (!Array.isArray(list)) return false;
  await writeJSONAsync(libraryPath, list.map(({ cover, ...rest }) => rest), false);
  return true;
});

/* 关窗前等待主进程提交最后的快照，覆盖 200ms 防抖窗口内的改动。 */
ipcMain.on('settings:set-sync', (e, s) => {
  if (s && typeof s === 'object') {
    writeJSON(settingsPath, normalizeSettings(s), true);
    if (s.playPos && typeof s.playPos === 'object' && s.playPos.id) {
      writeJSON(playPosPath, { id: s.playPos.id, t: Number(s.playPos.t) || 0, at: Number(s.playPos.at) || Date.now() }, false);
    } else if (s.playPos === null) {
      writeJSON(playPosPath, null, false);
    }
    applySavedSettings(s);
  }
  e.returnValue = true;
});
ipcMain.on('library:set-sync', (e, list) => {
  if (Array.isArray(list)) writeJSON(libraryPath, list.map(({ cover, ...rest }) => rest), false);
  e.returnValue = true;
});

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanNumber = value => Number.isFinite(value) && value >= 0 ? value : 0;
const trialInfo = info => ({ freeTrial: info.freeTrial === true, durationMs: cleanNumber(Number(info.durationMs)) });
const dataImageRef = /data(?::|%3a)image(?:\/|%2f)/i;
const cleanText = (value, limit) => typeof value === 'string' && !/^\s*data:/i.test(value) && !dataImageRef.test(value)
  ? value.slice(0, limit) : '';
const validListId = id => typeof id === 'string' && !!id.trim() && !/[\x00-\x1f]|^\s*data:/i.test(id);
const listSources = new Map([['ne', 'netease'], ['bil', 'bilibili'], ['qq', 'qqapp'], ['kg', 'kugou']]);

function cleanTrackRef(row, id) {
  const prefix = id.includes(':') ? id.split(':', 1)[0] : '';
  const item = {
    id,
    title: cleanText(row.title, 120) || '未知曲目',
    artist: cleanText(row.artist, 80),
    duration: cleanNumber(row.duration),
    source: listSources.get(prefix) || (['netease', 'bilibili', 'qqapp', 'kugou'].includes(row.source) ? row.source : 'local')
  };
  for (const [field, max] of [['album', 120], ['albumMid', 40]]) {
    const value = cleanText(row[field], max);
    if (value) item[field] = value;
  }
  if (typeof row.coverUrl === 'string' && /^(?:https?:)?\/\//i.test(row.coverUrl) && !dataImageRef.test(row.coverUrl)) {
    try {
      const url = new URL(row.coverUrl.startsWith('//') ? 'https:' + row.coverUrl : row.coverUrl);
      if (!url.username && !url.password && url.href.length <= 2048) item.coverUrl = url.href;
    } catch {}
  }
  return item;
}

const fallbackTrackId = /^(?:ne:[1-9]\d*|bil:BV[0-9A-Za-z]{10}(?::\d+)?|qq:[0-9A-Za-z]{8,24}|kg:[0-9A-Fa-f]{32})$/;
const normalizeMatchText = value => String(value || '').normalize('NFKC').toLowerCase().trim();
const matchTitle = value => normalizeMatchText(value)
  .replace(/(?:\s*(?:\([^()]*\)|\[[^\[\]]*\]|【[^【】]*】|（[^（）]*）))+$/, '')
  .replace(/\s+/g, '');
const matchArtists = value => normalizeMatchText(value).split(/[\/、,;&]/)
  .map(name => name.replace(/\s+/g, '')).filter(name => name && name !== '未知艺人');

function rankFallbackCandidates(candidates, orig) {
  const title = matchTitle(orig.title);
  const artists = matchArtists(orig.artist);
  const duration = Number(orig.duration) || 0;
  const ranked = new Map();
  for (const row of candidates) {
    const id = row?.targetId || row?.path || row?.id;
    if (typeof id !== 'string' || !fallbackTrackId.test(id) || id === orig.id) continue;
    const { id: targetId, ...item } = cleanTrackRef(row, id);
    const name = matchTitle(item.title);
    const names = matchArtists(item.artist);
    const sameTitle = !!title && name === title;
    let score = sameTitle ? 38 : (title && name && (name.includes(title) || title.includes(name)) ? 12 : 0);
    if (artists.length && names.length) score += names.some(artist => artists.includes(artist)) ? 24 : -16;
    if (duration > 0 && item.duration > 0) {
      const diff = Math.abs(item.duration - duration);
      score += diff <= 3 ? 18 : diff <= 10 ? 10 : diff > 45 ? -25 : 0;
    }
    const paidNe = item.source === 'netease' && (row.fee === 1 || row.fee === 4);
    if (paidNe) score -= 18;
    // 标题只部分命中的结果可供手选，分数保持在自动换源阈值以下。
    if (!sameTitle) score = Math.min(score, 34);
    const previous = ranked.get(targetId);
    if (!previous || score > previous.score) {
      ranked.set(targetId, { targetId, ...item, score, ...(paidNe || row.vip === true ? { vip: true } : {}) });
    }
  }
  return [...ranked.values()].sort((a, b) => b.score - a.score).slice(0, 8);
}

async function searchFallbackSource(search) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('跨源搜索超时')), 12_000);
  });
  try { return await Promise.race([search(), timeout]); }
  finally { clearTimeout(timer); }
}

ipcMain.handle('track:findFallback', async (_e, arg) => {
  const orig = isRecord(arg) ? arg : {};
  const query = typeof orig.query === 'string' ? orig.query.trim() : '';
  const title = typeof orig.title === 'string' ? orig.title.trim() : '';
  const artist = typeof orig.artist === 'string' ? orig.artist.trim() : '';
  const q = (query || [title, artist === '未知艺人' ? '' : artist].filter(Boolean).join(' ')).slice(0, 240);
  if (!q) return { ok: true, items: [] };

  const excluded = new Set(Array.isArray(orig.excludeSources) ? orig.excludeSources : []);
  excluded.add(orig.source);
  excluded.add(listSources.get(String(orig.id || '').split(':', 1)[0]));
  const searches = [];
  if (!excluded.has('netease') && !excluded.has('ne')) searches.push(() => ne.searchSongs(q, 6));
  if (!excluded.has('bilibili') && !excluded.has('bil')) searches.push(async () => {
    const { items } = await bil.searchVideos(q, { page: 1 });
    return items.slice(0, 6).filter(row => row.duration > 15 && row.duration < 900);
  });
  for (const [source, prefix, search] of [['qqapp', 'qq', upstream.qqSearch], ['kugou', 'kg', upstream.kgSearch]]) {
    if (excluded.has(source) || excluded.has(prefix)) continue;
    const cred = credOf(source);
    if (cred) searches.push(() => search(cred, q, 1));
  }
  const results = await Promise.allSettled(searches.map(searchFallbackSource));
  const available = results.filter(result => result.status === 'fulfilled');
  if (!available.length && searches.length) {
    return { ok: false, items: [], error: { message: '可用音源搜索失败，请稍后重试' } };
  }
  return { ok: true, items: rankFallbackCandidates(available.flatMap(result => result.value), orig) };
});

function cleanList(list, timestamp, limit) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const items = [];
  for (const row of list) {
    if (!isRecord(row) || !validListId(row.id) || seen.has(row.id)) continue;
    seen.add(row.id);
    const item = cleanTrackRef(row, row.id);
    if (Number.isFinite(row[timestamp]) && row[timestamp] >= 0) item[timestamp] = row[timestamp];
    items.push(item);
    if (items.length >= limit) break;
  }
  return items;
}

function cleanPlaylists(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const playlists = [];
  for (const row of list) {
    if (!isRecord(row) || !validListId(row.id)) continue;
    const id = row.id.trim();
    const name = typeof row.name === 'string' ? cleanText(row.name.trim(), 60).trimEnd() : '';
    if (!name || seen.has(id)) continue;
    seen.add(id);
    playlists.push({
      id, name, createdAt: cleanNumber(row.createdAt), updatedAt: cleanNumber(row.updatedAt),
      tracks: cleanList(row.tracks, 'addedAt', 2000)
    });
    if (playlists.length >= 100) break;
  }
  return playlists;
}

function cleanSourceFallbacks(value) {
  const mappings = new Map();
  for (const [id, row] of Object.entries(isRecord(value) ? value : {})) {
    if (!validListId(id) || !isRecord(row) || !validListId(row.targetId)) continue;
    const { id: targetId, ...track } = cleanTrackRef(row, row.targetId.trim());
    mappings.set(id.trim(), { targetId, ...track, updatedAt: cleanNumber(row.updatedAt) });
    if (mappings.size >= 500) break;
  }
  return Object.fromEntries(mappings);
}

function normalizeUserLists(raw) {
  const data = isRecord(raw) ? raw : {};
  return {
    version: 2,
    updatedAt: cleanNumber(data.updatedAt),
    favorites: cleanList(data.favorites, 'addedAt', Infinity),
    history: cleanList(data.history, 'playedAt', 200),
    playlists: cleanPlaylists(data.playlists),
    sourceFallbacks: cleanSourceFallbacks(data.sourceFallbacks)
  };
}

ipcMain.handle('lists:get', () => {
  const raw = readJSON(userListsPath, null);
  const lists = normalizeUserLists(raw);
  if (raw?.version === 1) writeJSON(userListsPath, lists, false);
  return lists;
});
ipcMain.handle('lists:set', async (_e, data) => {
  await writeJSONAsync(userListsPath, normalizeUserLists(data), false);
  return true;
});
ipcMain.on('lists:set-sync', (e, data) => {
  writeJSON(userListsPath, normalizeUserLists(data), false);
  e.returnValue = true;
});

/* ---------------- 脱敏备份与跨设备迁移 ---------------- */
const backupFilters = [{ name: 'Nckik 备份', extensions: ['nckik-backup.json'] }, { name: 'JSON', extensions: ['json'] }];
const onlineTrackId = /^(?:ne|bil|qq|kg):[a-z0-9_-]+(?::[a-z0-9_-]+)*$/i;
const pathLikeId = /[\\/]|^(?:[a-z]:|file:)/i;
const portableLocalId = /^local:[a-f0-9]{64}$/;
const backupSettingEnums = {
  theme: ['auto', 'dark', 'light'], repeat: ['off', 'one', 'all'],
  quality: ['standard', 'higher', 'exhigh', 'lossless'], closeAction: ['exit', 'tray'],
  replayGain: ['off', 'track', 'album']
};
const backupSettingRanges = { volume: [0, 1], lat: [-89.9, 89.9], lon: [-180, 180], rgPreamp: [-6, 6] };
const shortcutModifiers = /^(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|AltGr|Shift|Super|Meta)$/i;
const shortcutKey = /^(?:[!-~]|F(?:[1-9]|1\d|2[0-4])|Left|Right|Up|Down|Space|Plus|Backspace|Delete|Insert|Enter|Return|Tab|Escape|Esc|Home|End|PageUp|PageDown|Capslock|Numlock|Scrolllock|PrintScreen|Pause|VolumeUp|VolumeDown|VolumeMute|MediaPlayPause|MediaStop|MediaNextTrack|MediaPreviousTrack|num(?:\d|dec|add|sub|mult|div))$/i;

function isBackupAccelerator(value) {
  if (typeof value !== 'string' || value.length > 80) return false;
  const text = value.trim();
  if (!text) return true;
  const parts = text.split('+');
  return shortcutKey.test(parts.pop()) && parts.every(part => shortcutModifiers.test(part));
}

function backupSettings(raw) {
  const settings = {};
  for (const key of BACKUP_SETTINGS_ALLOWLIST) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = raw[key];
    if (Object.hasOwn(backupSettingEnums, key)) {
      if (backupSettingEnums[key].includes(value)) settings[key] = value;
    } else if (Object.hasOwn(backupSettingRanges, key)) {
      const [min, max] = backupSettingRanges[key];
      if (Number.isFinite(value)) settings[key] = Math.max(min, Math.min(max, value));
    } else if (key === 'city') {
      if (typeof value === 'string' && /^[\p{L}\p{M}\p{N} .,'’·()\-]*$/u.test(value)) settings.city = value.slice(0, 80);
    } else if (key === 'lyricOffsets' && isRecord(value)) {
      settings.lyricOffsets = Object.fromEntries(Object.entries(value)
        .filter(([id, offset]) => onlineTrackId.test(id) && Number.isFinite(offset))
        .map(([id, offset]) => [id, Math.max(-15, Math.min(15, offset))]));
    } else if (key === 'dlyrStyle' && isRecord(value)) {
      settings.dlyrStyle = normalizeDlyrStyle(value);
    } else if (key === 'keyMap' && isRecord(value)) {
      settings.keyMap = normalizeKeyMap(Object.fromEntries(Object.entries(value).filter(([, accel]) => isBackupAccelerator(accel))));
    } else if (typeof DEFAULT_SETTINGS[key] === 'boolean' && typeof value === 'boolean') {
      settings[key] = value;
    }
  }
  return settings;
}

/* 备份保留本地曲目的元数据和顺序。目标设备有唯一匹配时，才换回实际文件路径。 */
function localBackupId(track) {
  const { title, artist, album, duration } = cleanTrackRef(track, 'local:');
  const fields = [title, artist, album || ''].map(text => text.trim().normalize('NFC').toLowerCase());
  return 'local:' + createHash('sha256').update(JSON.stringify([...fields, Math.round(duration)])).digest('hex');
}

function portableUserLists(raw, library = []) {
  const lists = normalizeUserLists(raw);
  const localIds = new Map();
  for (const track of Array.isArray(library) ? library : []) {
    if (isRecord(track) && pathLikeId.test(track.path || '')) localIds.set(track.path, localBackupId(track));
  }
  const portableTrack = track => {
    const item = { ...track };
    if (pathLikeId.test(item.id)) {
      item.id = localIds.get(item.id) || localBackupId(item);
      item.source = 'local';
      localIds.set(track.id, item.id);
    }
    // 封面地址中的查询参数可能携带签名或凭据。
    if (item.coverUrl) item.coverUrl = item.coverUrl.split(/[?#]/, 1)[0];
    if (item.albumMid && pathLikeId.test(item.albumMid)) delete item.albumMid;
    return item;
  };
  lists.favorites = lists.favorites.map(portableTrack);
  lists.history = lists.history.map(portableTrack);
  lists.playlists = lists.playlists.map(row => ({
    ...row, id: pathLikeId.test(row.id) ? 'pl_' + createHash('sha256').update(row.id).digest('hex') : row.id,
    tracks: row.tracks.map(portableTrack)
  }));
  const mappings = new Map();
  for (const [id, row] of Object.entries(lists.sourceFallbacks)) {
    const origId = pathLikeId.test(id) ? localIds.get(id) : id;
    if (!origId) continue;
    const { id: targetId, ...track } = portableTrack({ ...row, id: row.targetId });
    mappings.set(origId, { ...track, targetId });
  }
  lists.sourceFallbacks = Object.fromEntries(mappings);
  return normalizeUserLists(lists);
}

function bindBackupLocalTracks(lists, library) {
  if (!Array.isArray(library)) return lists;
  const known = new Map();
  for (const track of library) {
    if (!isRecord(track) || !pathLikeId.test(track.path || '')) continue;
    const id = localBackupId(track);
    if (!known.has(id)) known.set(id, track.path);
    else if (known.get(id) !== track.path) known.set(id, '');
  }
  const resolve = id => portableLocalId.test(id) ? known.get(id) || id : id;
  const bindTrack = row => ({ ...row, id: resolve(row.id) });
  return normalizeUserLists({
    ...lists,
    favorites: lists.favorites.map(bindTrack),
    history: lists.history.map(bindTrack),
    playlists: lists.playlists.map(row => ({ ...row, tracks: row.tracks.map(bindTrack) })),
    sourceFallbacks: Object.fromEntries(Object.entries(lists.sourceFallbacks)
      .map(([id, row]) => [resolve(id), { ...row, targetId: resolve(row.targetId) }]))
  });
}

function backupSummary(data) {
  const { appVersion, exportedAt, settings, userLists: lists } = data;
  return {
    appVersion, exportedAt, favorites: lists.favorites.length, history: lists.history.length,
    playlists: lists.playlists.length, playlistTracks: lists.playlists.reduce((n, row) => n + row.tracks.length, 0),
    fallbacks: Object.keys(lists.sourceFallbacks).length, settingsKeys: Object.keys(settings).length
  };
}

async function readBackup(filePath) {
  const data = JSON.parse((await fsp.readFile(filePath, 'utf8')).replace(/^\uFEFF/, ''));
  if (!isRecord(data) || data.schema !== 'nckik-backup' || data.version !== 1) {
    throw new Error('备份格式或版本不受支持');
  }
  const { appVersion, exportedAt, settings, userLists: lists } = data;
  const validTime = (row, key) => !Object.hasOwn(row, key) || (Number.isFinite(row[key]) && row[key] >= 0);
  const trackList = (list, timestamp) => Array.isArray(list)
    && list.every(row => isRecord(row) && validListId(row.id) && validTime(row, timestamp));
  if (typeof appVersion !== 'string' || !appVersion.trim() || !Number.isFinite(exportedAt)
    || exportedAt < 0 || exportedAt > 8.64e15
    || !isRecord(settings) || !isRecord(lists) || lists.version !== 2
    || !validTime(lists, 'updatedAt') || !trackList(lists.favorites, 'addedAt')
    || !trackList(lists.history, 'playedAt') || !Array.isArray(lists.playlists)
    || !lists.playlists.every(row => isRecord(row) && validListId(row.id) && typeof row.name === 'string'
      && row.name.trim() && validTime(row, 'createdAt') && validTime(row, 'updatedAt') && trackList(row.tracks, 'addedAt'))
    || !isRecord(lists.sourceFallbacks) || !Object.entries(lists.sourceFallbacks)
      .every(([id, row]) => validListId(id) && isRecord(row) && validListId(row.targetId) && validTime(row, 'updatedAt'))) {
    throw new Error('备份数据结构不完整或无效');
  }
  const safeSettings = backupSettings(settings);
  if (BACKUP_SETTINGS_ALLOWLIST.some(key => Object.hasOwn(settings, key) && !Object.hasOwn(safeSettings, key))) {
    throw new Error('备份中的设置值无效');
  }
  return { appVersion, exportedAt, settings: safeSettings, userLists: portableUserLists(lists) };
}

function mergeUserLists(current, incoming) {
  const mergeTracks = (local, imported, timestamp, limit = Infinity) => {
    const byId = new Map(local.map(row => [row.id, row]));
    for (const row of imported) {
      const old = byId.get(row.id);
      if (!old || (row[timestamp] || 0) > (old[timestamp] || 0)) byId.set(row.id, row);
    }
    return [...byId.values()].sort((a, b) => (b[timestamp] || 0) - (a[timestamp] || 0)).slice(0, limit);
  };
  const playlists = current.playlists.slice();
  const ids = new Map(playlists.map((row, i) => [row.id, i]));
  const names = new Map();
  playlists.forEach((row, i) => { if (!names.has(row.name)) names.set(row.name, i); });
  for (const row of incoming.playlists) {
    const index = ids.get(row.id) ?? names.get(row.name);
    if (index === undefined) {
      if (playlists.length >= 100) continue;
      ids.set(row.id, playlists.push(row) - 1);
      continue;
    }
    const old = playlists[index];
    const known = new Set(old.tracks.map(track => track.id));
    const tracks = [...old.tracks, ...row.tracks.filter(track => !known.has(track.id))].slice(0, 2000);
    playlists[index] = {
      ...old, name: old.id === row.id && row.updatedAt > old.updatedAt ? row.name : old.name,
      tracks, updatedAt: Math.max(old.updatedAt, row.updatedAt, tracks.length > old.tracks.length ? Date.now() : 0)
    };
  }
  const fallbacks = new Map(Object.entries(current.sourceFallbacks));
  for (const [id, row] of Object.entries(incoming.sourceFallbacks)) {
    if (!fallbacks.has(id) || row.updatedAt > fallbacks.get(id).updatedAt) fallbacks.set(id, row);
  }
  return normalizeUserLists({
    updatedAt: Math.max(Date.now(), current.updatedAt, incoming.updatedAt),
    favorites: mergeTracks(current.favorites, incoming.favorites, 'addedAt'),
    history: mergeTracks(current.history, incoming.history, 'playedAt', 200),
    playlists, sourceFallbacks: Object.fromEntries(fallbacks)
  });
}

function readBackupProfile(filePath, fallback) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

function readBackupLibrary() {
  try { return readBackupProfile(libraryPath, []); }
  catch { return []; }
}

const backupError = error => ({ ok: false, error: error instanceof SyntaxError ? 'JSON 格式无效' : error.message });
const backupProfilePaths = [settingsPath, userListsPath];
const explicitBackupPath = opts => typeof opts?.filePath === 'string' && path.isAbsolute(opts.filePath) ? opts.filePath : '';

ipcMain.handle('backup:export', async (_e, opts) => {
  try {
    let filePath = explicitBackupPath(opts);
    if (!filePath) {
      const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
      const result = await dialog.showSaveDialog(win, {
        title: '导出备份', defaultPath: 'nckik-backup-' + stamp + '.nckik-backup.json', filters: backupFilters
      });
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };
      filePath = result.filePath;
    }
    if ([...backupProfilePaths, libraryPath, playPosPath, cacheConfigPath]
      .some(file => localPathKey(file) === localPathKey(path.resolve(filePath)))) {
      throw new Error('请选择其他备份文件位置');
    }
    await waitForJSONWrites(backupProfilePaths);
    const current = normalizeSettings(readBackupProfile(settingsPath, {}));
    if (['seq', 'one', 'shuffle'].includes(current.playMode)) {
      current.shuffle = current.playMode === 'shuffle';
      current.repeat = current.playMode === 'one' ? 'one' : 'off';
    }
    const data = {
      schema: 'nckik-backup', version: 1, appVersion: APP_VERSION, exportedAt: Date.now(),
      settings: backupSettings(current),
      userLists: portableUserLists(readBackupProfile(userListsPath, null), readBackupLibrary())
    };
    writeJSONBatch([{ path: filePath, value: data, pretty: true }]);
    return { ok: true, filePath, summary: backupSummary(data) };
  } catch (error) { return backupError(error); }
});

ipcMain.handle('backup:inspect', async (_e, opts) => {
  try {
    let filePath = explicitBackupPath(opts);
    if (!filePath) {
      const result = await dialog.showOpenDialog(win, { title: '导入备份', properties: ['openFile'], filters: backupFilters });
      if (result.canceled || !result.filePaths?.length) return { ok: false, canceled: true };
      [filePath] = result.filePaths;
    }
    const data = await readBackup(filePath);
    return { ok: true, filePath, summary: backupSummary(data) };
  } catch (error) { return backupError(error); }
});

ipcMain.handle('backup:import', async (_e, opts) => {
  try {
    const filePath = explicitBackupPath(opts);
    const mode = opts?.mode ?? 'merge';
    if (!filePath || !['merge', 'overwrite'].includes(mode)) throw new Error('备份文件路径或导入模式无效');
    const data = await readBackup(filePath);
    await waitForJSONWrites(backupProfilePaths);
    const current = normalizeSettings(readBackupProfile(settingsPath, {}));
    const lists = normalizeUserLists(readBackupProfile(userListsPath, null));
    const settings = { ...current };
    if (mode === 'overwrite') {
      for (const key of BACKUP_SETTINGS_ALLOWLIST) settings[key] = DEFAULT_SETTINGS[key];
    }
    Object.assign(settings, data.settings);
    if (mode === 'merge' && Object.hasOwn(data.settings, 'lyricOffsets')) {
      settings.lyricOffsets = { ...current.lyricOffsets, ...data.settings.lyricOffsets };
    }
    if (mode === 'overwrite' || Object.hasOwn(data.settings, 'shuffle') || Object.hasOwn(data.settings, 'repeat')) {
      const shuffle = data.settings.shuffle ?? (mode === 'merge' && current.playMode
        ? current.playMode === 'shuffle' : settings.shuffle);
      const repeat = data.settings.repeat ?? (mode === 'merge' && current.playMode
        ? (current.playMode === 'one' ? 'one' : 'off') : settings.repeat);
      settings.playMode = shuffle ? 'shuffle' : repeat === 'one' ? 'one' : 'seq';
      Object.assign(settings, { shuffle, repeat });
    }
    const playPos = readPlayPosFile();
    if (playPos && (playPos.at || 0) >= (settings.playPos?.at || 0)) settings.playPos = playPos;
    const nextSettings = normalizeSettings(settings);
    const imported = bindBackupLocalTracks(data.userLists, readBackupLibrary());
    const nextLists = mode === 'merge' ? mergeUserLists(lists, imported) : imported;
    writeJSONBatch([
      { path: settingsPath, value: nextSettings, pretty: true },
      { path: userListsPath, value: nextLists }
    ]);
    applySavedSettings(nextSettings);
    if (current.dlyrLocked !== nextSettings.dlyrLocked) desktopLyric.applyLock(nextSettings.dlyrLocked);
    const keysChanged = current.globalKeys !== nextSettings.globalKeys
      || Object.keys(DEFAULT_KEY_MAP).some(id => current.keyMap[id] !== nextSettings.keyMap[id]);
    const keyRegistration = keysChanged ? registerKeys(nextSettings.globalKeys
      ? Object.entries(nextSettings.keyMap).filter(([, accel]) => accel).map(([id, accel]) => ({ id, accel })) : [], true) : null;
    const result = { ok: true, mode, settings: nextSettings, userLists: nextLists, summary: backupSummary(data) };
    send('backup:imported', { ...result, keyRegistration });
    return result;
  } catch (error) { return backupError(error); }
});

ipcMain.handle('media:url', (_e, file) => {
  const s = String(file || '');
  const qSuffix = '?q=' + encodeURIComponent(currentQuality);
  if (isNeKey(s)) return 'neaudio://s/' + s.slice(3) + qSuffix;
  if (isBilKey(s)) {
    const { bvid, cid } = bilParts(s);
    return 'bilaudio://s/' + bvid + ':' + cid;
  }
  /* 上游音源（酷狗 / QQ 音乐）的曲目在列表里用前缀 id 存：
   * 播放时映射到 upaudio 协议，由主进程解析直链并带 Referer 代理。 */
  if (/^kg:[0-9A-Fa-f]{32}$/.test(s)) return 'upaudio://s/kugou/' + s.slice(3).toUpperCase() + qSuffix;
  if (/^qq:[0-9A-Za-z]{8,24}$/.test(s)) return 'upaudio://s/qqapp/' + s.slice(3) + qSuffix;
  return `media://f/?p=${encodeURIComponent(s)}`;
});

/* ---------------- 网易云 IPC ----------------
 * 统一返回 { ok, ... } / { ok:false, error:{code,message} }：
 * Error 对象过 IPC 会丢掉自定义字段，形如「需要会员」这种可判断的原因必须显式带出来。
 */
const neCall = async fn => {
  try { return { ok: true, ...(await fn()) }; }
  catch (e) {
    return { ok: false, error: { code: (e && e.code) || 'NE_ERROR', message: String((e && e.message) || e) } };
  }
};

ipcMain.handle('ne:search', (_e, { q, limit } = {}) =>
  neCall(async () => ({ tracks: await ne.searchSongs(q, limit) })));

ipcMain.handle('ne:songs', (_e, ids) =>
  neCall(async () => ({ tracks: await ne.songDetail(Array.isArray(ids) ? ids : [ids]) })));

ipcMain.handle('ne:playlist', (_e, id) => neCall(() => ne.playlistDetail(id)));
ipcMain.handle('ne:album', (_e, id) => neCall(() => ne.albumDetail(id)));
ipcMain.handle('ne:link', (_e, v) => neCall(async () => ({ link: await ne.resolveLink(v) })));

ipcMain.handle('ne:cover', (_e, url, size) =>
  neCall(async () => {
    const c = await ne.coverData(url, Number(size) || 500);
    return { dataUrl: c.dataUrl, bytes: c.bytes };
  }));

/* 播放前先问一次：既能拿到真实码率填「音质·实测」，
 * 也能在地址拿不到时给出可读原因，而不是等 audio 报一个 mediaErr 4。
 * 档位由渲染层传入（设置项），这里同步给音源层以保证地址缓存与档位一致。 */
ipcMain.handle('ne:url', (_e, id, quality) =>
  neCall(async () => {
    if (quality) setGlobalQuality(quality);
    const i = await ne.songUrl(Number(id), quality);
    const type = String(i.type || '');
    return {
      codec: type ? type.toUpperCase() : '',
      bitrate: i.br,
      lossless: /flac|alac|ape|wav/i.test(type),
      level: i.level,
      requested: i.requested,
      downgraded: !!i.downgraded,
      size: i.size,
      ...trialInfo(i)
    };
  }));

/* ---------------- 列表缩略封面 ----------------
 * 曲库列表一屏十几行，每行都要封面：这里只返回「小图」，不把几 MB 的内嵌原图
 * 塞进 IPC。主进程按路径缓存缩略结果，来回滚动不会反复解析文件。
 */
const THUMB_MAX = 240;
const THUMB_MISS_TTL = 5000;      // 「没封面」只记 5 秒：文件可能正被占用 / 刚拷进来，不该永久留白
const thumbCache = new Map();     // path -> { v: dataURL, at }

function thumbFrom(buf, fmt) {
  try {
    const img = nativeImage.createFromBuffer(buf);
    if (!img.isEmpty()) {
      const small = img.resize({ width: 96, height: 96, quality: 'good' });
      return small.toDataURL();     // PNG data URL，通常十几 KB
    }
  } catch {}
  return 'data:' + (fmt || 'image/jpeg') + ';base64,' + buf.toString('base64');
}

async function readThumb(file) {
  const hit = thumbCache.get(file);
  // 命中的是「有图」就永远有效；命中「没图」只在 TTL 内有效 —— 过期的空结果继续往下重新解析
  if (hit && (hit.v || Date.now() - hit.at < THUMB_MISS_TTL)) {
    thumbCache.delete(file);          // 命中即刷新 LRU 位置
    thumbCache.set(file, hit);
    return hit.v;
  }
  let out = '';
  try {
    const mm = await getMM();
    const meta = await mm.parseFile(file, { duration: false, skipCovers: false });
    const pic = ((meta.common && meta.common.picture) || [])[0];
    if (pic) out = thumbFrom(Buffer.from(pic.data), pic.format);
    else {
      const side = await sidecarCover(file);          // 同目录 cover.jpg 等
      if (side) out = thumbFrom(Buffer.from(side.slice(side.indexOf(',') + 1), 'base64'));
    }
  } catch { out = ''; }
  thumbCache.set(file, { v: out, at: Date.now() });
  while (thumbCache.size > THUMB_MAX) thumbCache.delete(thumbCache.keys().next().value);
  return out;
}

ipcMain.handle('track:cover', async (_e, file) => {
  if (isNeKey(file)) return { ok: false, error: { code: 'NE_NO_COVER', message: '网易云曲目请用 ne:cover' } };
  if (typeof file === 'string' && file.startsWith('bil:')) {
    return { ok: false, error: { code: 'BIL_NO_COVER', message: '哔哩哔哩曲目请用 bil:cover' } };
  }
  const url = await readThumb(String(file || ''));
  return url ? { ok: true, dataUrl: url } : { ok: false, error: { code: 'NO_COVER', message: '没有内嵌封面' } };
});

/* ---------------- 网易云账号：扫码登录 ----------------
 * 音源权限跟着账号走，所以登录入口是「扫码」，不是让用户去浏览器里翻 Cookie。
 *   - 二维码 SVG 由主进程本地生成并内联返回：不用联网取图，CSP 也不用给图片域名开口子；
 *   - 会话串只在 803 那一刻在主进程内部取出，加密落盘后不再回传渲染层，页面里不出现第二份凭证；
 *   - 密钥库不可用不算登录失败：本次会话照常可用，只是没法长期保存，需要明确告诉用户。
 */
const neErr = e => ({ code: (e && e.code) || 'NE_ERROR', message: String((e && e.message) || e) });

ipcMain.handle('app:version', () => APP_VERSION);

ipcMain.handle('ne:status', async () => {
  if (!ne.hasCookie()) return { hasCookie: false, loggedIn: false, uid: 0 };
  try {
    const a = await ne.account();
    return {
      hasCookie: true,
      loggedIn: !!a.loggedIn,
      uid: a.userId || 0,
      nickname: a.nickname || '',
      avatarUrl: a.avatarUrl || '',
      vipType: a.vipType || 0
    };
  } catch (e) {
    // 网络/风控异常不代表凭证失效：如实说「没验证成功」，不要误报已过期骗用户白扫一次
    return { hasCookie: true, loggedIn: true, unknown: true, uid: 0, nickname: '', error: neErr(e).message };
  }
});

/* 抽屉「网易云」首页：当前账号自己创建的歌单 + 推荐歌单。
 * 两段各自成败（推荐接口是公开的，登录态挂了也不该让整页空白）。 */
ipcMain.handle('ne:home', () => neCall(() => ne.home()));

/* 每日推荐 / 私人FM：都要求登录，失败码统一 NE_LOGIN_REQUIRED，界面据此提示重新扫码 */
ipcMain.handle('ne:daily', () => neCall(() => ne.dailySongs()));
ipcMain.handle('ne:fm', (_e, n) => neCall(() => ne.personalFm(n)));

ipcMain.handle('ne:qr', async () => {
  try {
    const q = await ne.qrCreate();
    return { ok: true, svg: ne.qrSvg(q.url, { margin: 3 }), url: q.url, ttl: q.ttl };
  } catch (e) {
    return { ok: false, error: neErr(e) };
  }
});

ipcMain.handle('ne:qrPoll', async () => {
  try {
    const r = await ne.qrPoll();
    if (r.code !== 803) return { ok: true, code: r.code, message: r.message, loggedIn: false };
    exclusiveProxy.invalidateHeadCache();

    let saved = false, saveErr = '';
    try { saved = writeNeCookie(r.cookie); } catch (e) { saveErr = e.message; }
    return {
      ok: true, code: 803, loggedIn: true, saved,
      nickname: r.nickname || '', avatarUrl: r.avatarUrl || '',
      warning: saved ? '' : (saveErr || '登录成功，但凭证没能落盘，重启后需要重新扫码')
    };
  } catch (e) {
    return { ok: false, code: 0, error: neErr(e) };
  }
});

ipcMain.handle('ne:logout', () => {
  try { writeNeCookie(''); } catch {}
  ne.setCookie('');
  exclusiveProxy.invalidateHeadCache();
  return { hasCookie: false, loggedIn: false };
});

/* ---------------- 哔哩哔哩 IPC ----------------
 * 与 neCall 同形：Error 过 IPC 会丢字段，可判断的原因必须显式带 code。
 * 所有入口都返回 { ok }，渲染层据此给提示，不做「静默失败」。
 */
const bilCall = async fn => {
  try { return { ok: true, ...(await fn()) }; }
  catch (e) {
    return { ok: false, error: { code: (e && e.code) || 'BIL_ERROR', message: String((e && e.message) || e) } };
  }
};

ipcMain.handle('bil:search', (_e, { q, limit } = {}) =>
  bilCall(async () => {
    const r = await bil.searchVideos(q, { page: 1 });
    const max = Number(limit) > 0 ? Number(limit) : 40;
    return { tracks: r.items.slice(0, max), total: r.total };
  }));

ipcMain.handle('bil:view', (_e, bvid) => bilCall(() => bil.viewInfo(bvid)));

/* 播放前预检：顺便把 cid 补齐（搜索结果里没有 cid）。
 * 返回里带 cid，渲染层要把它写回曲目的 path，否则 media:url 拿不到正确地址。 */
ipcMain.handle('bil:url', (_e, bvid, cid) =>
  bilCall(async () => {
    let useCid = Number(cid) || 0;
    if (!useCid) {
      const v = await bil.viewInfo(bvid);
      useCid = (v.pages[0] && v.pages[0].cid) || 0;
      if (!useCid) throw new bil.BilError('这个视频没有可用分 P', 'BIL_NO_PAGE');
    }
    const info = await bil.playUrl(bvid, useCid);
    return {
      cid: useCid,
      codec: 'AAC',
      bitrate: info.br,
      trackId: info.trackId,
      duration: info.duration,
      ...trialInfo({ durationMs: Number(info.duration) * 1000 }),
      lossless: false
    };
  }));

/* 收藏夹：两个都要登录态，未登录由 BilError(BIL_NOT_LOGIN) 转成界面引导。 */
/* 收藏夹相关的调用写一行诊断日志：只记结果码与身份摘要，不落 Cookie 值。
 * 收藏夹依赖账号态，出问题时「界面只说失败」没法排障，日志能把环节钉死。 */
const bilFavLogPath = path.join(userDir, 'bil-fav.log');
function bilFavLog(what, extra) {
  try {
    const info = bil.authInfo();
    const line = JSON.stringify({
      at: new Date().toISOString(), what,
      loggedIn: info.loggedIn, verified: info.verified, expired: info.expired,
      userId: info.userId, sessdata: info.sessdataMasked,
      ...extra
    });
    fs.appendFileSync(bilFavLogPath, line + '\n');
    if (fs.statSync(bilFavLogPath).size > 256 * 1024) fs.writeFileSync(bilFavLogPath, '');
  } catch { /* 日志失败不影响功能 */ }
}

ipcMain.handle('bil:favs', () => bilCall(async () => {
  try {
    const r = await bil.favFolders();
    bilFavLog('favFolders', { ok: true, folders: r.items.length, userId: r.userId });
    return r;
  } catch (e) {
    /* 失败时再补一次 nav 的诊断：navCode / isLogin / 有没有携带设备指纹，
     * 这三个值能区分「凭证过期」「设备指纹不匹配」「上游风控」。 */
    let check = null;
    try { check = await bil.verify(); } catch (err) { check = { err: String((err && err.message) || err) }; }
    bilFavLog('favFolders', {
      ok: false, code: e && e.code, message: String((e && e.message) || e),
      navCode: check && check.navCode, isLogin: check && check.isLogin, hasBuvid3: check && check.hasBuvid3
    });
    throw e;
  }
}));

ipcMain.handle('bil:favList', (_e, mediaId, page) =>
  bilCall(async () => {
    try {
      const r = await bil.favList(mediaId, { page: Number(page) || 1 });
      bilFavLog('favList', { ok: true, mediaId: String(mediaId), page: r.page, items: r.items.length, total: r.total });
      return r;
    } catch (e) {
      bilFavLog('favList', { ok: false, mediaId: String(mediaId), code: e && e.code, message: String((e && e.message) || e) });
      throw e;
    }
  }));

ipcMain.handle('bil:cover', (_e, url, size) =>
  bilCall(async () => ({ dataUrl: await bil.coverData(url, Number(size) || 300) })));

ipcMain.handle('bil:status', () =>
  bilCall(async () => {
    /* 启动时只恢复了 Cookie、还没验过：面板一打开就补验一次。
     * 否则重启后明明凭证有效，界面仍按 nickname 空值显示「未登录」。 */
    if (bil.loggedIn() && !bil.authInfo().verified) await bil.verify().catch(() => null);
    return { status: bil.status() };
  }));

ipcMain.handle('bil:qr', () =>
  bilCall(async () => {
    const qr = await bilQr.start();
    bilFavLog('qrStart', { key: qr.key, imgLen: String(qr.img || '').length });
    return { qr };
  }));

/* 轮询：窗口里出现了 SESSDATA 才算登录成功（与浏览器里扫码一模一样） */
ipcMain.handle('bil:qrPoll', () =>
  bilCall(async () => {
    const r = await bilQr.poll();
    if (r.state !== 'confirmed') {
      return { loggedIn: false, state: r.state, img: r.img || '', code: r.state === 'expired' ? 86038 : 86101 };
    }
    bil.applyAuth(r.cookie);
    exclusiveProxy.invalidateHeadCache();
    let saved = false, warn = '';
    try { saved = writeBilCookie(r.cookie); }
    catch (e) { warn = String(e.message || e); }
    const v = await bil.verify().catch(() => ({ ok: false }));
    bilFavLog('qrLogin', {
      ok: !!(v && v.ok), navCode: v && v.navCode, isLogin: v && v.isLogin,
      hasBuvid3: v && v.hasBuvid3, saved, cookieLen: r.cookie.length
    });
    return {
      loggedIn: !!(v && v.ok), saved, code: 0, state: 'confirmed',
      nickname: (v && v.nickname) || bil.authInfo().nickname || '',
      warning: (v && v.ok) ? '' : (saved
        ? '登录成功，但这个会话没通过校验（' + ((v && v.navCode) || '网络') + '），请重试或改用导入 Cookie'
        : (warn || '登录成功，但凭证没能落盘，重启后需要重新扫码'))
    };
  }));

ipcMain.handle('bil:qrCancel', () => { bilQr.stop(); return { ok: true }; });

/* 手工导入 Cookie：与扫码走同一条保存路径，只是没有「取码」这一段。 */
ipcMain.handle('bil:login', (_e, cookie) =>
  bilCall(async () => {
    const raw = String(cookie || '').trim();
    if (!raw) throw new bil.BilError('没有填写 Cookie', 'BIL_AUTH_EMPTY');
    bil.applyAuth(raw);
    exclusiveProxy.invalidateHeadCache();
    if (!bil.loggedIn()) throw new bil.BilError('这份 Cookie 里没有 SESSDATA，可能复制的是未登录页面', 'BIL_AUTH_NO_IDENTITY');
    writeBilCookie(raw);
    const v = await bil.verify();
    return { status: bil.status(), check: v };
  }));

ipcMain.handle('bil:logout', () => {
  try { writeBilCookie(''); } catch {}
  bil.logout();
  exclusiveProxy.invalidateHeadCache();
  return { ok: true, status: bil.status() };
});

/* ---------------- 主界面「当前账号」 ----------------
 * 四个音源各有自己的登录态，界面要能回答一句「我现在用的是谁的歌单」，
 * 所以单独存一份身份文件：当前音源 + 每个音源选中的账号。
 * 这里只存主键和展示用的昵称/头像，凭证仍在各自的安全存储里
 * （ne-auth.bin / bil-auth.bin / accounts.bin），不在这里出现明文。
 */
const identityPath = path.join(userDir, 'identity.json');
const IDN_LIST = [
  { id: 'ne', label: '网易云音乐' },
  { id: 'qqapp', label: 'QQ 音乐' },
  { id: 'kugou', label: '酷狗音乐' },
  { id: 'bil', label: '哔哩哔哩' }
];

function readIdentity() {
  const raw = readJSON(identityPath, null);
  const out = { current: '', active: {} };
  if (!raw || typeof raw !== 'object') return out;
  if (IDN_LIST.some(x => x.id === raw.current)) out.current = raw.current;
  if (raw.active && typeof raw.active === 'object') {
    for (const [k, v] of Object.entries(raw.active)) {
      if (typeof v === 'string' && v) out.active[k] = v;
    }
  }
  return out;
}

function writeIdentity(idn) {
  writeJSON(identityPath, { version: 1, current: idn.current || '', active: idn.active || {} });
}

/* 把四个音源归一成 { id, label, activeId, accounts[] }：
 * 渲染层只认这一种形状，不必知道网易云只有一份登录态、QQ/酷狗有多账号。 */
async function identitySnapshot() {
  const idn = readIdentity();
  const out = { ok: true, current: idn.current, providers: [] };

  const neRow = { id: 'ne', label: '网易云音乐', activeId: '', accounts: [] };
  try {
    const a = ne.hasCookie() ? await ne.account() : null;
    if (a && a.loggedIn) {
      const id = 'ne:' + (a.userId || 0);
      neRow.accounts.push({
        id, name: a.nickname || ('uid ' + a.userId), sub: '网易云',
        avatarUrl: a.avatarUrl || '', current: true
      });
      neRow.activeId = id;
    }
  } catch (e) { neRow.error = String((e && e.message) || e); }
  out.providers.push(neRow);

  for (const id of ['qqapp', 'kugou']) {
    const row = { id, label: id === 'qqapp' ? 'QQ 音乐' : '酷狗音乐', activeId: '', accounts: [] };
    try {
      if (accAccounts && accAccounts.manager) {
        const cur = accAccounts.manager.current(id);
        row.activeId = (cur && cur.id) || '';
        for (const a of accAccounts.manager.list(id)) {
          row.accounts.push({
            id: a.id, name: a.name || a.id,
            sub: row.label, avatarUrl: a.avatarUrl || '',
            current: a.id === row.activeId
          });
        }
      }
    } catch (e) { row.error = String((e && e.message) || e); }
    out.providers.push(row);
  }

  const bilRow = { id: 'bil', label: '哔哩哔哩', activeId: '', accounts: [] };
  try {
    /* 重启后只恢复了凭证、还没验过：这里补一次，否则下拉里只能显示 uid */
    if (bil.loggedIn() && !bil.authInfo().verified) await bil.verify().catch(() => null);
    const st = bil.status();
    if (st && st.loggedIn) {
      const id = 'bil:' + (st.userId || 0);
      bilRow.accounts.push({
        id, name: st.nickname || ('uid ' + st.userId), sub: '哔哩哔哩',
        avatarUrl: st.avatarUrl || '', current: true
      });
      bilRow.activeId = id;
    }
  } catch (e) { bilRow.error = String((e && e.message) || e); }
  out.providers.push(bilRow);

  /* 当前账号如果已经退出登录，别把界面卡在一个不存在的人身上：
   * 顺手回落到「第一个有账号的音源」，并把回落结果落盘。 */
  const curRow = out.providers.find(x => x.id === out.current);
  if (!curRow || !curRow.accounts.length) {
    const fallback = out.providers.find(x => x.accounts.length);
    if (fallback) {
      out.current = fallback.id;
      out.fallback = true;
      const next = readIdentity();
      next.current = fallback.id;
      if (fallback.activeId) next.active[fallback.id] = fallback.activeId;
      writeIdentity(next);
    } else {
      out.current = '';
    }
  }
  return out;
}

/* ---------------- 上游歌单（QQ 音乐 / 酷狗） ----------------
 * 只读自己的歌单：列表 + 歌单内的曲目。凭证从账号层取（已经在 safeStorage 里），
 * 这里不碰 cookie 的保存，失败一律回 { ok:false, error:{code,message} }。 */
function credOf(provider) {
  try {
    if (!accAccounts || !accAccounts.manager) return null;
    const c = accAccounts.manager.credentialOf(provider);
    return c || null;
  } catch { return null; }
}

/* 上游曲目的封面/歌词统一入口；fail-safe：任何异常都回空，不影响播放。 */
async function upstreamMetaOf(key, albumMid, { needCover = true } = {}) {
  const s = String(key || '');
  let m, referer;
  if (s.startsWith('kg:')) {
    m = await upmeta.kgMeta(s.slice(3));
    referer = 'https://www.kugou.com/';
  } else if (s.startsWith('qq:')) {
    const cred = credOf('qqapp') || {};
    const extra = cred.extra || {};
    /* albumMid 由渲染层带下来；没有也没关系 —— qqMeta 会按 songmid 自己反查专辑。 */
    m = await upmeta.qqMeta(s.slice(3), { uin: extra.uin, musickey: extra.musickey }, albumMid || '');
    referer = 'https://y.qq.com/';
  }
  if (!m) return { cover: '', lyric: [] };
  // 酷狗原始封面可能是 HTTP，渲染层需要 HTTPS 或 data URL。
  const cover = needCover && m.cover ? await upmeta.coverDataUrl(m.cover, referer) : m.cover;
  return { ...m, cover };
}

/* ---------------- 本地曲目的在线配词 ---------------- */
const QQ_LYRIC_KEY = /^qq:[0-9A-Za-z]{8,24}$/;
const NE_LYRIC_KEY = /^ne:[1-9]\d*$/;
const lyricMatchKey = value => textField(value).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

function lyricCandidateScore(item, title, artist, duration) {
  const candidateTitle = lyricMatchKey(item.title);
  const candidateArtist = lyricMatchKey(item.artist);
  const similarity = (a, b) => {
    if (!a || !b) return 0;
    if (a === b) return 3;
    return a.includes(b) || b.includes(a) ? 2 : 0;
  };
  const titleScore = similarity(title, candidateTitle) * 4;
  const queryScore = title && (candidateTitle + candidateArtist).includes(title) ? 6 : 0;
  const gap = duration && item.duration ? Math.abs(duration - item.duration) : Infinity;
  return Math.max(titleScore, queryScore) + similarity(artist, candidateArtist) * 2 + (gap <= 5 ? 6 - gap : 0);
}

function rankLyricCandidates(neTracks, qqTracks, { title, artist, duration }) {
  const candidates = [];
  const seen = new Set();
  const normTitle = lyricMatchKey(title);
  const normArtist = lyricMatchKey(artist);
  const seconds = durationSeconds(duration);
  for (const [tracks, source, sourceLabel] of [[neTracks, 'netease', '网易云'], [qqTracks, 'qqapp', 'QQ 音乐']]) {
    for (const t of tracks) {
      const key = source === 'netease' ? (t?.path || 'ne:' + (t?.netId || t?.id || '')) : t?.id;
      if (!(source === 'netease' ? NE_LYRIC_KEY : QQ_LYRIC_KEY).test(key) || seen.has(key)) continue;
      seen.add(key);
      const item = {
        source, sourceLabel, key, title: textField(t.title), artist: textField(t.artist),
        album: textField(t.album), duration: durationSeconds(t.duration)
      };
      candidates.push({ item, score: lyricCandidateScore(item, normTitle, normArtist, seconds) });
    }
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 6).map(x => x.item);
}

ipcMain.handle('lyric:search', async (_e, arg) => {
  const title = textField(arg?.title).trim();
  const artist = textField(arg?.artist).trim().replace(/^未知艺人$/, '');
  const q = [title, artist].filter(Boolean).join(' ');
  if (!q) return { ok: true, items: [] };
  const cred = credOf('qqapp');
  const [nr, qr] = await Promise.allSettled([
    ne.searchSongs(q, 6), cred ? upstream.qqSearch(cred, q, 1) : []
  ]);
  const items = rankLyricCandidates(nr.value || [], qr.value || [], { title, artist, duration: arg?.duration });
  if (!items.length && nr.status === 'rejected') return ipcResultError(nr.reason, 'E_LYRIC_SEARCH');
  return { ok: true, items };
});

function yrcToLrc(yrc) {
  const lines = [];
  for (const raw of textField(yrc).split(/\r?\n/)) {
    const line = /^\[(\d+),\d+\](.*)$/.exec(raw.trim());
    if (!line) continue;
    const text = line[2].replace(/\(\d+,\d+,-?\d+\)/g, '').trim();
    if (text) lines.push({ t: Number(line[1]) / 1000, text });
  }
  return upstreamLyricLrc(lines);
}

ipcMain.handle('lyric:fetchCandidate', async (_e, arg) => {
  const key = textField(arg?.key);
  try {
    if (NE_LYRIC_KEY.test(key)) {
      const { text, yrc, tr, source } = await ne.lyric(Number(key.slice(3)));
      return { ok: true, text: text || yrcToLrc(yrc), tr: tr || '', source: source || '网易云' };
    }
    if (QQ_LYRIC_KEY.test(key)) {
      const meta = await upstreamMetaOf(key, '', { needCover: false });
      return { ok: true, text: upstreamLyricLrc(meta.lyric), tr: upstreamLyricLrc(meta.trans), source: 'QQ 音乐' };
    }
    return { ok: false, error: { code: 'E_LYRIC_KEY', message: '无效的歌词候选' } };
  } catch (e) { return ipcResultError(e, 'E_LYRIC_FETCH'); }
});

const sidecarWrites = new Map();
async function saveLyricSidecar(arg) {
  const audioPath = textField(arg?.audioPath);
  const text = textField(arg?.text);
  const driveRelative = process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(audioPath);
  if (driveRelative || !path.isAbsolute(audioPath) || !AUDIO_EXT.has(path.extname(audioPath).toLowerCase())) {
    throw new Error('请选择已存在的本地音频文件');
  }
  if (!text.trim()) throw new Error('歌词为空');
  const file = path.resolve(audioPath);
  const { dir, name, root } = path.parse(file);
  if (process.platform === 'win32' && file.slice(root.length).includes(':')) {
    throw new Error('无效的音频文件路径');
  }
  const lrcPath = path.join(dir, name + '.lrc');
  const tr = textField(arg?.tr);
  const trPath = arg?.saveTr === true && tr.trim() ? path.join(dir, name + '.zh.lrc') : '';
  // 同一目录的旁挂文件可能重名，串行保存以避免两次写入交错。
  const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
  const previous = sidecarWrites.get(key) || Promise.resolve();
  const writing = previous.catch(() => {}).then(async () => {
    if (!(await fsp.lstat(file)).isFile()) throw new Error('请选择已存在的本地音频文件');
    const files = trPath ? [[trPath, tr], [lrcPath, text]] : [[lrcPath, text]];
    for (const [target] of files) {
      const stat = await fsp.lstat(target).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (stat && !stat.isFile()) throw new Error('同名歌词路径已被占用：' + path.basename(target));
    }
    await writeTextFiles(files);
  });
  sidecarWrites.set(key, writing);
  try { await writing; }
  finally { if (sidecarWrites.get(key) === writing) sidecarWrites.delete(key); }
  return { ok: true, lrcPath, trPath };
}

ipcMain.handle('lyric:saveSidecar', async (_e, arg) => {
  try { return await saveLyricSidecar(arg); }
  catch (e) { return ipcResultError(e, 'E_LYRIC_SIDECAR'); }
});

ipcMain.handle('acc:meta', async (_e, key, albumMid) => {
  try { return { ok: true, ...(await upstreamMetaOf(key, albumMid)) }; }
  catch (e) { return { ok: false, error: { code: 'E_META', message: String((e && e.message) || e) } }; }
});

ipcMain.handle('acc:playlists', async (_e, arg) => {
  const provider = (arg && arg.provider) || '';
  /* 酷狗歌单接口只认 App 体系 token：配了上游网关就用网关那份（见 kugouCred） */
  const cred = provider === 'kugou' ? kugouCred() : credOf(provider);
  if (!cred) return { ok: false, error: { code: 'E_AUTH_REQUIRED', message: '还没有登录该音源' } };
  try {
    let items;
    if (provider === 'qqapp') items = await upstream.qqPlaylists({ ...cred.extra, cookie: cred.cookie });
    else if (provider === 'kugou') items = await upstream.kgPlaylists({ ...cred.extra, cookie: cred.cookie });
    else return { ok: false, error: { code: 'E_UPSTREAM_UNSUPPORTED', message: '这个音源没有歌单接口' } };
    return { ok: true, items };
  } catch (e) {
    return { ok: false, error: { code: (e && e.code) || 'E_UPSTREAM', message: String((e && e.message) || e) } };
  }
});

/* 账号权限：酷狗 VIP 不看 cookie 里有没有 vip 字段，而是拿一首「需要权限」的歌
 * 真去取一次链，能取到才算有会员（见 upstream-library.kgVip）。 */
ipcMain.handle('acc:vip', async () => {
  try {
    const cred = kugouCred();
    if (!cred) return { ok: false, error: { code: 'E_AUTH_REQUIRED', message: '还没有登录酷狗音乐' } };
    /* 账号字段在 extra 里（userid/dfid），cookie 是单独一段 —— 和 acc:playlists 同一套拼法 */
    const v = await upstream.kgVip({ ...cred.extra, cookie: cred.cookie });
    return { ok: true, ...v };
  } catch (e) {
    return { ok: false, error: { code: (e && e.code) || 'E_UPSTREAM', message: String((e && e.message) || e) } };
  }
});

/* 酷狗的歌单/搜索接口只认 App 客户端体系的 token；我们自己的扫码登录发的是
 * h5 体系的 token，cloudlist 会回 20017。若配置了本地上游网关（它自己登录过），
 * 就用网关那套 cookie 里的 token/mid/dfid —— 那份是 App 体系的，实测可用。 */
function kugouCred() {
  const base = credOf('kugou');
  const jar = upstreamCookieOf('kugou');
  if (!jar) return base;
  const pick = name => {
    const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]*)').exec(jar);
    return m ? m[1] : '';
  };
  const token = pick('token');
  const userid = pick('userid');
  if (!token || !userid) return base;
  const extra = Object.assign({}, (base && base.extra) || {}, {
    token, userid, mid: pick('KUGOU_API_MID') || pick('mid'), dfid: pick('KUGOU_API_DEV') || pick('dfid')
  });
  /* KUGOU_API_DEV 是设备号（10 位），网关 cookie 里没有就直接不带 */
  return { cookie: jar, extra, updatedAt: Date.now(), verifiedAt: Date.now() };
}

/* 上游搜索：酷狗走 mobilecdn（免签），QQ 走 musicu Lite */
ipcMain.handle('acc:recommend', async (_e, arg) => {
  const provider = String((arg && arg.provider) || '');
  try {
    if (provider === 'qqapp') {
      const cred = credOf('qqapp');
      if (!cred) throw Object.assign(new Error('QQ 音乐还没有登录'), { code: 'E_AUTH_REQUIRED' });
      const c = { ...cred.extra, cookie: cred.cookie };
      const [daily, playlists] = await Promise.all([
        upstream.qqDaily(c).catch(() => []),
        upstream.qqRecommend(c).catch(() => [])
      ]);
      return { ok: true, daily, playlists };
    }
    return { ok: false, error: { code: 'E_UPSTREAM_UNSUPPORTED', message: '这个音源没有推荐接口' } };
  } catch (e) {
    return { ok: false, error: { code: (e && e.code) || 'E_UPSTREAM', message: String((e && e.message) || e) } };
  }
});

ipcMain.handle('acc:search', async (_e, arg) => {
  const provider = String((arg && arg.provider) || '');
  const keyword = String((arg && arg.keyword) || '').trim();
  const page = Number((arg && arg.page) || 1) || 1;
  if (!keyword) return { ok: true, items: [] };
  try {
    if (provider === 'kugou') {
      const cred = kugouCred();
      if (!cred) throw Object.assign(new Error('酷狗音乐还没有登录'), { code: 'E_AUTH_REQUIRED' });
      return { ok: true, items: await upstream.kgSearch(cred, keyword, page) };
    }
    if (provider === 'qqapp') {
      const cred = credOf('qqapp');
      if (!cred) throw Object.assign(new Error('QQ 音乐还没有登录'), { code: 'E_AUTH_REQUIRED' });
      return { ok: true, items: await upstream.qqSearch(cred, keyword, page) };
    }
    return { ok: false, error: { code: 'E_BAD_ARGS', message: '未知音源' } };
  } catch (e) {
    const code = (e && e.code) || 'E_UPSTREAM';
    return { ok: false, error: { code, message: (e && e.message) || '搜索失败' } };
  }
});

ipcMain.handle('acc:tracks', async (_e, arg) => {
  const provider = (arg && arg.provider) || '';
  const id = (arg && arg.id) || '';
  const dirId = (arg && arg.dirId) || 0;
  /* 酷狗的音源接口只认 App 体系 token：配了上游网关就用网关那份（见 kugouCred） */
  const cred = provider === 'kugou' ? kugouCred() : credOf(provider);
  if (!cred) return { ok: false, error: { code: 'E_AUTH_REQUIRED', message: '还没有登录该音源' } };
  try {
    const items = provider === 'qqapp'
      ? await upstream.qqPlaylistTracks({ ...cred.extra, cookie: cred.cookie }, id, dirId)
      : await upstream.kgPlaylistTracks({ ...cred.extra, cookie: cred.cookie }, id);
    return { ok: true, items };
  } catch (e) {
    return { ok: false, error: { code: (e && e.code) || 'E_UPSTREAM', message: String((e && e.message) || e) } };
  }
});

ipcMain.handle('idn:get', async () => {
  try { return await identitySnapshot(); }
  catch (e) {
    return { ok: false, error: { code: 'IDN_ERROR', message: String((e && e.message) || e) } };
  }
});

ipcMain.handle('idn:set', async (_e, arg) => {
  const provider = arg && arg.provider;
  const accountId = (arg && arg.accountId) || '';
  if (!IDN_LIST.some(x => x.id === provider)) {
    return { ok: false, error: { code: 'IDN_BAD_PROVIDER', message: '未知的音源' } };
  }
  const idn = readIdentity();
  idn.current = provider;
  if (accountId) idn.active[provider] = String(accountId);
  writeIdentity(idn);

  /* QQ 音乐 / 酷狗是多账号：选中的那条要真的切过去，
   * 否则界面显示 A、取流用的是 B。切换会触发 acc:event（带 revision）。 */
  if ((provider === 'qqapp' || provider === 'kugou') && accountId && accAccounts && accAccounts.manager) {
    try { accAccounts.manager.switchTo(provider, String(accountId)); }
    catch (e) {
      return {
        ok: false,
        error: { code: (e && e.code) || 'IDN_SWITCH_FAILED', message: String((e && e.message) || e) }
      };
    }
  }
  const snapshot = await identitySnapshot().catch(() => null);
  if (win && !win.isDestroyed()) win.webContents.send('idn:changed', snapshot);
  return { ok: true, snapshot };
});

ipcMain.handle('win:min', () => { if (win && !win.isDestroyed()) win.minimize(); });
ipcMain.handle('win:max', () => {
  if (!win || win.isDestroyed()) return false;
  if (win.isFullScreen() || isMini) return false;          // 全屏或迷你模式下最大化没有意义，忽略
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
  return win.isMaximized();
});
ipcMain.handle('win:close', () => { if (win && !win.isDestroyed()) win.close(); });
ipcMain.handle('win:fullscreen', (_e, on) => setFullscreen(!!on));
ipcMain.handle('win:fullscreen:get', () => !!win && !win.isDestroyed() && win.isFullScreen());
ipcMain.handle('win:mini', (_e, on) => setMiniMode(!!on));
ipcMain.handle('win:mini:get', () => isMini);
ipcMain.on('win:state:request', e => {
  if (win && !win.isDestroyed() && e.sender === win.webContents) syncMainWindowVisibility();
});
ipcMain.on('win:progress', (_e, p) => {
  if (!p || typeof p !== 'object') { thumbar.setProgress(-1, 'none'); return; }
  thumbar.setProgress(p.progress, p.mode || 'normal');
});
ipcMain.handle('sys:elevation', () => checkElevated());
ipcMain.handle('tray:info', () => ({ ready: appTray.isReady(), closeAction: cachedCloseAction }));

/* ---------------- 桌面悬浮歌词 IPC ---------------- */
ipcMain.handle('dlyr:open', (_e, opts) => desktopLyric.open(opts || {}));
ipcMain.handle('dlyr:close', () => desktopLyric.close());
ipcMain.handle('dlyr:toggle', (_e, opts) => desktopLyric.toggle(opts || {}));
ipcMain.handle('dlyr:lock', (_e, on) => desktopLyric.applyLock(!!on));
ipcMain.handle('dlyr:get', () => desktopLyric.getState());
ipcMain.on('dlyr:push', (_e, payload) => { desktopLyric.push(payload); });
ipcMain.on('dlyr:cmd', (_e, cmd) => {
  if (cmd === 'prev' || cmd === 'toggle' || cmd === 'next') send('player:cmd', cmd);
  else if (cmd === 'font-up' || cmd === 'font-down') send('player:cmd', 'dlyr:' + cmd);
});

ipcMain.on('player:state', (_e, st) => {
  thumbar.updatePlayState(st);
  appTray.updateState({
    playing: !!(st && st.playing),
    title: (st && typeof st.title === 'string') ? st.title.trim() : '',
    artist: (st && typeof st.artist === 'string') ? st.artist.trim() : ''
  });
});

/* ---------------- WASAPI USB 独占音频后端（nckik-audio.exe 懒启动） ---------------- */
const audioExclusive = createAudioExclusive({
  app,
  baseDir: __dirname,
  userDir,
  send,
  logCrash
});
const exclusiveProxy = createExclusiveStreamProxy({
  net,
  ne,
  bil,
  upResolve,
  upCache,
  log: (...a) => console.log('[excl-proxy]', ...a)
});
ipcMain.handle('excl:status', () => ({ ...audioExclusive.status(), proxy: exclusiveProxy.status() }));
ipcMain.handle('excl:devices', () => audioExclusive.listDevices());
ipcMain.handle('excl:stream-url', (_e, arg) => exclusiveProxy.createStreamUrl(arg && arg.key, arg && arg.codec));
ipcMain.handle('excl:load', (_e, arg) => audioExclusive.load(arg || {}));
ipcMain.handle('excl:play', () => audioExclusive.play());
ipcMain.handle('excl:pause', () => audioExclusive.pause());
ipcMain.handle('excl:stop', () => audioExclusive.stop());
ipcMain.handle('excl:seek', (_e, time) => audioExclusive.seek(time));
ipcMain.handle('excl:volume', (_e, arg = {}) => audioExclusive.setVolume(arg?.volume, arg?.muted, arg?.rgGain, arg?.next));
ipcMain.handle('excl:queue-next', (_e, arg) => audioExclusive.queueNext(arg || {}));
ipcMain.handle('excl:clear-next', () => audioExclusive.clearNext());

/* ---------------- 检查更新与播放器内更新（GitHub Releases） ---------------- */
const updater = createUpdater({
  app,
  net,
  shell,
  userDir,
  getUpdatesDir: () => path.join(getConfiguredCacheDir(), 'updates'),
  sendProgress: (p) => send('upd:progress', p),
  logError: (where, err) => logCrash(where, err)
});
ipcMain.handle('upd:check', () => updater.check());
ipcMain.handle('upd:download', (_e, arg) => updater.download(arg || {}));
ipcMain.handle('upd:cancel', () => updater.cancel());
ipcMain.handle('upd:install', (_e, arg) => updater.install(arg || {}));
ipcMain.handle('upd:open', (_e, url) => updater.openRelease(url));
ipcMain.handle('upd:reveal', (_e, filePath) => updater.reveal(filePath));

/* ---------------- 软件缓存目录管理（自定义位置 / 体积统计 / 清理） ---------------- */
async function buildCacheInfo() {
  const dir = getConfiguredCacheDir();
  const isCustom = !!configuredCacheDir && path.resolve(configuredCacheDir) !== path.resolve(defaultCacheDir);
  const pendingRestart = path.resolve(dir) !== path.resolve(startupCacheDir);
  const stCur = await calcDirStats(dir);
  const stActive = pendingRestart ? await calcDirStats(startupCacheDir) : { bytes: 0, files: 0 };
  return {
    ok: true,
    dir,
    activeDir: startupCacheDir,
    defaultDir: defaultCacheDir,
    isCustom,
    pendingRestart,
    bytes: stCur.bytes + stActive.bytes,
    files: stCur.files + stActive.files
  };
}

async function applyCacheDir(rawDir) {
  const input = String(rawDir || '').trim();
  if (!input) {
    return { ok: false, error: { code: 'CACHE_BAD_DIR', message: '请选择有效的文件夹路径' } };
  }
  const resolved = path.resolve(input);
  try {
    await fsp.mkdir(resolved, { recursive: true });
    const probe = path.join(resolved, `.nckik-write-${process.pid}-${Date.now()}.tmp`);
    await fsp.writeFile(probe, 'ok');
    await fsp.unlink(probe);
    await fsp.mkdir(path.join(resolved, 'http'), { recursive: true });
    await fsp.mkdir(path.join(resolved, 'updates'), { recursive: true });
  } catch (e) {
    return { ok: false, error: { code: 'CACHE_NOT_WRITABLE', message: '该目录不可写入：' + ((e && e.message) || e) } };
  }
  const sameDefault = resolved.toLowerCase() === path.resolve(defaultCacheDir).toLowerCase();
  configuredCacheDir = sameDefault ? '' : resolved;
  await writeJSONAsync(cacheConfigPath, { cacheDir: configuredCacheDir }, true);
  return buildCacheInfo();
}

ipcMain.handle('cache:info', () => buildCacheInfo());
ipcMain.handle('cache:set', (_e, dir) => applyCacheDir(dir));
ipcMain.handle('cache:pick', async () => {
  if (!win || win.isDestroyed()) return { ok: false, error: { code: 'CACHE_NO_WIN', message: '窗口不可用' } };
  const r = await dialog.showOpenDialog(win, {
    title: '选择缓存保存位置',
    defaultPath: getConfiguredCacheDir(),
    properties: ['openDirectory', 'createDirectory']
  });
  if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: true, canceled: true };
  return applyCacheDir(r.filePaths[0]);
});
ipcMain.handle('cache:reset', async () => {
  configuredCacheDir = '';
  await writeJSONAsync(cacheConfigPath, { cacheDir: '' }, true);
  return buildCacheInfo();
});
ipcMain.handle('cache:open', async () => {
  const dir = getConfiguredCacheDir();
  try { await fsp.mkdir(dir, { recursive: true }); } catch {}
  const err = await shell.openPath(dir);
  return err ? { ok: false, error: { code: 'CACHE_OPEN_FAILED', message: err } } : { ok: true, dir };
});
ipcMain.handle('cache:clear', async () => {
  const before = await buildCacheInfo();
  try { await session.defaultSession.clearCache(); } catch {}
  try { thumbCache.clear(); } catch {}
  clearDirCoverCache();
  upmeta.clearCache();
  ne.clearCoverCache();
  bil.clearCoverCache();
  invalidateUpstreamAudio();
  const dirs = new Set([path.resolve(getConfiguredCacheDir()), path.resolve(startupCacheDir)]);
  for (const d of dirs) {
    await cleanDirContents(path.join(d, 'updates'));
    await cleanDirContents(path.join(d, 'http'));
  }
  const after = await buildCacheInfo();
  return { ...after, clearedBytes: Math.max(0, before.bytes - after.bytes) };
});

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
ipcMain.handle('keys:register', (_e, list, report = false) => registerKeys(list, report));
ipcMain.handle('keys:clear', () => { globalShortcut.unregisterAll(); keyTable = []; return true; });

/* ---------------- 生命周期 ---------------- */
ipcMain.handle('app:consume-open-files', e => {
  if (!win || e.sender !== win.webContents) return [];
  openFilesReady = true;
  const files = pendingOpenFiles;
  pendingOpenFiles = [];
  return files;
});

app.on('second-instance', (_e, argv, cwd) => {
  if (win && !win.isDestroyed()) showMainWindow();
  const files = extractAudioArgs(argv, cwd);
  if (!files.length) return;
  if (openFilesReady && win && !win.isDestroyed()) send('app:open-files', files);
  else {
    const known = new Set(pendingOpenFiles.map(localPathKey));
    pendingOpenFiles.push(...files.filter(file => !known.has(localPathKey(file))));
  }
});

/* ---------------- QQ / 酷狗 账号层 ----------------
 * 代码在 player/accounts（TypeScript），这里只做接线；判定逻辑一律在主进程模块里。
 * dist 未编译时注册一组兜底 handler：界面会收到「需要先编译」的明确原因，
 * 而不是点了按钮没有任何反应。
 */
let accAccounts = null;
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
    accAccounts = acc.createAccountsModule({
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
      module: accAccounts,
      sendEvent: (ch, p) => { if (win && !win.isDestroyed()) win.webContents.send(ch, p); },
      /* 账号切换/登录/退出后刷新该平台的数据。
       * QQ 音乐与酷狗的歌单/收藏接口还没接（要合规上游），所以这一版做的是「清干净」：
       * 作废封面缓存与取流缓存，并把实际情况如实回报，避免界面假装刷新成功。 */
      refreshLibrary: async (provider) => {
        invalidateUpstreamAudio();
        thumbCache.clear();
        clearDirCoverCache();
        try { accAccounts.manager.invalidateStreams(provider); } catch (e) { /* 忽略 */ }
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
  registerMediaProtocol();
  registerNeProtocol();
  registerBilProtocol();
  registerUpProtocol();
  ne.setCookie(readNeCookie());     // 上次扫过的凭证在开窗前就位，首屏点歌即可用
  const savedBil = readBilCookie();
  bil.applyAuth(savedBil);          // 哔哩哔哩同理由，两个音源的凭证互不影响
  /* 记一行「凭证到底读到没有」：收藏夹出问题时，这一步是最容易出错又最难看出来的 */
  bilFavLog('startup', {
    cookieLen: savedBil.length,
    keys: parseBilCookieKeys(savedBil),
    sessdata: bil.sessdataShape()
  });
  const initSt = readJSON(settingsPath, {}) || {};
  refreshPlaybackSettings(initSt);
  desktopLyric.applyLock(!!initSt.dlyrLocked);
  setGlobalQuality(initSt.quality); // 上次选的音质同步给全部在线音源（网易云/QQ/酷狗等）
  cachedCloseAction = initSt.closeAction === 'tray' ? 'tray' : 'exit';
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
  isQuitting = true;
  exclusiveProxy.dispose();
  audioExclusive.dispose();
  desktopLyric.close();
  appTray.destroy();
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
