'use strict';

const { app, BrowserWindow, ipcMain, safeStorage, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const ne = require('../netease');
const bil = require('../bilibili');
const { createQrLogin } = require('../bilibili-qr');
const { legacyErrorCode } = require('../sources/contract');
const { readJSON, writeJSON } = require('../storage');
const { textField } = require('../core/playlist-codec.js');
const { trialInfo } = require('../core/queue.js');
const { isCueTrackPath } = require('../core/cue.js');
const { isLocalAudioPath, getMM, sidecarCover, resolveCueTrackInfo, cueLyricNames, missingLocalFile } = require('./local-library');
const { isNeKey } = require('./protocols');
const { ipcResultError, writeTextFiles } = require('./system-ipc');

function createSourcesIpc(ctx) {
  const { sourceRegistry } = ctx;
  const lyricSources = ['netease', 'qqapp'];
  const { neAuthPath, bilAuthPath, bilFavLogPath, identityPath } = ctx.paths;

  /* ---------------- 网易云凭证 ----------------
   * 只存扫码登录换来的会话串（MUSIC_U / __csrf 等），不接收也不保存账号密码。
   * 用系统密钥库（Windows DPAPI / macOS Keychain）加密后落盘，settings.json 里不出现明文。
   */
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

  function clearThumbCache() {
    thumbCache.clear();
  }

  /* ---------------- 网易云 IPC ----------------
   * 统一返回 { ok, ... } / { ok:false, error:{code,message} }：
   * Error 对象过 IPC 会丢掉自定义字段，形如「需要会员」这种可判断的原因必须显式带出来。
   */
  const neCall = async fn => {
    try { return { ok: true, ...(await fn()) }; }
    catch (e) {
      return { ok: false, error: { code: legacyErrorCode(e, 'NE_ERROR'), message: String((e && e.message) || e) } };
    }
  };

  /* ---------------- 网易云账号：扫码登录 ----------------
   * 音源权限跟着账号走，所以登录入口是「扫码」，不是让用户去浏览器里翻 Cookie。
   *   - 二维码 SVG 由主进程本地生成并内联返回：不用联网取图，CSP 也不用给图片域名开口子；
   *   - 会话串只在 803 那一刻在主进程内部取出，加密落盘后不再回传渲染层，页面里不出现第二份凭证；
   *   - 密钥库不可用不算登录失败：本次会话照常可用，只是没法长期保存，需要明确告诉用户。
   */
  const neErr = e => ({ code: legacyErrorCode(e, 'NE_ERROR'), message: String((e && e.message) || e) });

  /* ---------------- 哔哩哔哩 IPC ----------------
   * 与 neCall 同形：Error 过 IPC 会丢字段，可判断的原因必须显式带 code。
   * 所有入口都返回 { ok }，渲染层据此给提示，不做「静默失败」。
   */
  const bilCall = async fn => {
    try { return { ok: true, ...(await fn()) }; }
    catch (e) {
      return { ok: false, error: { code: legacyErrorCode(e, 'BIL_ERROR'), message: String((e && e.message) || e) } };
    }
  };

  /* 收藏夹相关的调用写一行诊断日志：只记结果码与身份摘要，不落 Cookie 值。
   * 收藏夹依赖账号态，出问题时「界面只说失败」没法排障，日志能把环节钉死。 */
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

  /* ---------------- 主界面「当前账号」 ----------------
   * 四个音源各有自己的登录态，界面要能回答一句「我现在用的是谁的歌单」，
   * 所以单独存一份身份文件：当前音源 + 每个音源选中的账号。
   * 这里只存主键和展示用的昵称/头像，凭证仍在各自的安全存储里
   * （ne-auth.bin / bil-auth.bin / accounts.bin），不在这里出现明文。
   */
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
        if (ctx.accAccounts && ctx.accAccounts.manager) {
          const cur = ctx.accAccounts.manager.current(id);
          row.activeId = (cur && cur.id) || '';
          for (const a of ctx.accAccounts.manager.list(id)) {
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
   * 凭证从账号层取（已经在 safeStorage 里），
   * 这里不碰 cookie 的保存，失败一律回 { ok:false, error:{code,message} }。 */
  function credOf(provider) {
    try {
      if (!ctx.accAccounts || !ctx.accAccounts.manager) return null;
      const c = ctx.accAccounts.manager.credentialOf(provider);
      return c || null;
    } catch { return null; }
  }

  /* 上游曲目的封面/歌词统一入口；fail-safe：任何异常都回空，不影响播放。 */
  async function upstreamMetaOf(key, albumMid, { needCover = true } = {}) {
    const s = String(key || '');
    const provider = /^(kg|qq):/.test(s) ? sourceRegistry.get(s.slice(0, 3)) : null;
    if (!provider) return { cover: '', lyric: [] };
    return provider.getMetadata(s.slice(3), { albumMid, needCover });
  }

  /* ---------------- 本地曲目的在线配词 ---------------- */
  const sidecarWrites = new Map();
  async function saveLyricSidecar(arg) {
    const audioPath = textField(arg?.audioPath);
    const text = textField(arg?.text);
    const driveRelative = process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(audioPath);
    if (driveRelative || !isLocalAudioPath(audioPath)) {
      throw new Error('请选择已存在的本地音频文件');
    }
    if (!text.trim()) throw new Error('歌词为空');
    const cue = isCueTrackPath(audioPath) ? await resolveCueTrackInfo(audioPath) : null;
    if (!cue && isCueTrackPath(audioPath)) throw new Error('CUE 分轨或关联音频不可用');
    const file = path.resolve(cue?.cueFile || audioPath);
    const { dir, name: base, root } = path.parse(file);
    const name = cue ? cueLyricNames(cue)[0] : base;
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
      if (cue && await missingLocalFile(audioPath)) throw new Error('CUE 分轨或关联音频不可用');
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

  function registerFallbackIpc() {
    ipcMain.handle('track:findFallback', (_e, arg) => sourceRegistry.searchFallback(arg));
  }

  function registerNeteaseIpc() {
    ipcMain.handle('ne:search', (_e, { q, limit, offset } = {}) =>
      neCall(async () => ({ tracks: (await sourceRegistry.get('netease').search(q, { limit, offset })).raw })));
    ipcMain.handle('ne:searchAlbums', (_e, { q, limit, offset } = {}) => neCall(() => ne.searchAlbums(q, limit, offset)));
    ipcMain.handle('ne:searchArtists', (_e, { q, limit, offset } = {}) => neCall(() => ne.searchArtists(q, limit, offset)));

    ipcMain.handle('ne:artist', (_e, id) => neCall(() => ne.artistDetails(id)));
    ipcMain.handle('ne:songs', (_e, ids) =>
      neCall(async () => ({ tracks: await ne.songDetail(Array.isArray(ids) ? ids : [ids]) })));

    ipcMain.handle('ne:playlist', (_e, id) =>
      neCall(async () => (await sourceRegistry.get('netease').getPlaylistTracks(id)).raw));
    ipcMain.handle('ne:album', (_e, id) => neCall(() => ne.albumDetail(id)));
    ipcMain.handle('ne:link', (_e, v) => neCall(async () => ({ link: await ne.resolveLink(v) })));

    ipcMain.handle('ne:cover', (_e, url, size) =>
      neCall(async () => {
        const c = await sourceRegistry.get('netease').getCover('', { coverUrl: url, size: Number(size) || 500 });
        return { dataUrl: c.dataUrl, bytes: c.bytes };
      }));

    /* 播放前先问一次：既能拿到真实码率填「音质·实测」，
     * 也能在地址拿不到时给出可读原因，而不是等 audio 报一个 mediaErr 4。
     * 档位由渲染层传入（设置项），这里同步给音源层以保证地址缓存与档位一致。 */
    ipcMain.handle('ne:url', (_e, id, quality) =>
      neCall(async () => {
        if (quality) ctx.protocols.setGlobalQuality(quality);
        const { raw: i } = await sourceRegistry.resolveStream('netease', id, { legacyQuality: quality });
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

    ipcMain.handle('track:cover', async (_e, file) => {
      if (isNeKey(file)) return { ok: false, error: { code: 'NE_NO_COVER', message: '网易云曲目请用 ne:cover' } };
      if (typeof file === 'string' && file.startsWith('bil:')) {
        return { ok: false, error: { code: 'BIL_NO_COVER', message: '哔哩哔哩曲目请用 bil:cover' } };
      }
      const cue = isCueTrackPath(file) ? await resolveCueTrackInfo(file).catch(() => null) : null;
      const audioFile = cue?.audioFile || (isCueTrackPath(file) ? '' : String(file || ''));
      const url = audioFile && await readThumb(audioFile);
      return url ? { ok: true, dataUrl: url } : { ok: false, error: { code: 'NO_COVER', message: '没有内嵌封面' } };
    });
  }

  function registerPlaylistPickerIpc() {
    // 只接受主窗口刚列出的自建歌单，目录编号、名称和账号归属均由主进程确定。
    const sessions = new Map();
    let revision = 0;
    const allowed = (event, source) => ['netease', 'qqapp', 'bilibili'].includes(source)
      && !!ctx.win && event.sender === ctx.win.webContents && event.senderFrame === event.sender.mainFrame;
    const sessionOf = source => {
      if (source === 'netease') return ne.sessionRevision();
      if (source === 'bilibili') return bil.sessionRevision();
      const extra = credOf('qqapp')?.extra;
      return extra?.uin || extra?.musicid || '';
    };
    const invalid = () => ipcResultError(new Error('歌单选择已失效，请重新打开'), 'E_BAD_ARGS');
    ipcMain.handle('acc:playlistsForPicker', async (event, source) => {
      if (!allowed(event, source)) return invalid();
      const session = { revision: ++revision, account: sessionOf(source), items: new Map() };
      sessions.set(source, session);
      try {
        const { items, raw } = await sourceRegistry.get(source).getPlaylists({ picker: true });
        if (sessions.get(source) !== session || session.account !== sessionOf(source)) return invalid();
        const nickname = source === 'netease' ? raw.nickname : source === 'bilibili' ? bil.status().nickname
          : ctx.accAccounts?.manager.current('qqapp')?.name;
        for (const item of items) {
          if (/^[1-9]\d*$/.test(item.id) || (source === 'qqapp' && /^dir:\d+$/.test(item.id))) {
            session.items.set(item.id, item);
          }
        }
        return { ok: true, revision: session.revision, nickname: nickname || '',
          items: [...session.items.values()].map(({ id, name, count }) => ({ id, name, count })) };
      } catch (e) { return ipcResultError(e, 'E_UPSTREAM'); }
    });
    const writing = new Set();
    ipcMain.handle('acc:addToPlaylist', async (event, arg) => {
      const source = arg?.source;
      if (!allowed(event, source)) return invalid();
      const session = sessions.get(source);
      const playlist = session?.items.get(arg.playlistId);
      const current = () => session.account === sessionOf(source);
      if (!playlist || session.revision !== arg.revision || !current()) return invalid();
      if (writing.has(source)) return ipcResultError(new Error('正在添加，请稍候'), 'E_BUSY');
      writing.add(source);
      try {
        const result = await sourceRegistry.addTrackToAccountPlaylist(source, playlist, arg.track, current);
        if (result.ok && sessions.get(source) === session) sessions.delete(source);
        return result;
      } catch (e) { return ipcResultError(e, 'E_UPSTREAM'); }
      finally { writing.delete(source); }
    });
  }

  function registerSourceAccountsIpc() {
    registerPlaylistPickerIpc();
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
        ctx.exclusiveProxy.invalidateHeadCache();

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
      ctx.exclusiveProxy.invalidateHeadCache();
      return { hasCookie: false, loggedIn: false };
    });

    ipcMain.handle('bil:search', (_e, { q, limit, page = 1 } = {}) =>
      bilCall(async () => {
        const max = Number(limit) > 0 ? Number(limit) : 40;
        const r = await sourceRegistry.get('bilibili').search(q, { page, limit: max });
        return { tracks: r.items.map(track => track.raw), total: r.total };
      }));

    ipcMain.handle('bil:view', (_e, bvid) => bilCall(() => bil.viewInfo(bvid)));

    /* 播放前预检：顺便把 cid 补齐（搜索结果里没有 cid）。
     * 返回里带 cid，渲染层要把它写回曲目的 path，否则 media:url 拿不到正确地址。 */
    ipcMain.handle('bil:url', (_e, bvid, cid, quality) =>
      bilCall(async () => {
        const q = quality ? ctx.protocols.setGlobalQuality(quality) : undefined;
        const { cid: useCid, codec, bitrate, duration, trial, lossless, raw } =
          await sourceRegistry.resolveStream('bilibili', bvid, { cid, legacyQuality: q });
        return {
          cid: useCid,
          codec, level: raw.level || 'exhigh', bitrate, duration, lossless,
          trackId: raw.trackId,
          ...trial
        };
      }));

    /* 收藏夹：两个都要登录态，未登录由 BilError(BIL_NOT_LOGIN) 转成界面引导。 */
    ipcMain.handle('bil:favs', () => bilCall(async () => {
      try {
        const { raw: r } = await sourceRegistry.get('bilibili').getPlaylists();
        bilFavLog('favFolders', { ok: true, folders: r.items.length, userId: r.userId });
        return r;
      } catch (e) {
        /* 失败时再补一次 nav 的诊断：navCode / isLogin / 有没有携带设备指纹，
         * 这三个值能区分「凭证过期」「设备指纹不匹配」「上游风控」。 */
        let check = null;
        try { check = await bil.verify(); } catch (err) { check = { err: String((err && err.message) || err) }; }
        bilFavLog('favFolders', {
          ok: false, code: legacyErrorCode(e), message: String((e && e.message) || e),
          navCode: check && check.navCode, isLogin: check && check.isLogin, hasBuvid3: check && check.hasBuvid3
        });
        throw e;
      }
    }));

    ipcMain.handle('bil:favList', (_e, mediaId, page) =>
      bilCall(async () => {
        try {
          const { raw: r } = await sourceRegistry.get('bilibili').getPlaylistTracks(mediaId, { page: Number(page) || 1 });
          bilFavLog('favList', { ok: true, mediaId: String(mediaId), page: r.page, items: r.items.length, total: r.total });
          return r;
        } catch (e) {
          bilFavLog('favList', { ok: false, mediaId: String(mediaId), code: legacyErrorCode(e), message: String((e && e.message) || e) });
          throw e;
        }
      }));

    ipcMain.handle('bil:cover', (_e, url, size) =>
      bilCall(() => sourceRegistry.get('bilibili').getCover('', { coverUrl: url, size: Number(size) || 300 })));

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
        ctx.exclusiveProxy.invalidateHeadCache();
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
        ctx.exclusiveProxy.invalidateHeadCache();
        if (!bil.loggedIn()) throw new bil.BilError('这份 Cookie 里没有 SESSDATA，可能复制的是未登录页面', 'BIL_AUTH_NO_IDENTITY');
        writeBilCookie(raw);
        const v = await bil.verify();
        return { status: bil.status(), check: v };
      }));

    ipcMain.handle('bil:logout', () => {
      try { writeBilCookie(''); } catch {}
      bil.logout();
      ctx.exclusiveProxy.invalidateHeadCache();
      return { ok: true, status: bil.status() };
    });

    ipcMain.handle('lyric:search', (_e, arg) => sourceRegistry.searchLyrics(arg, { sources: lyricSources }));
    ipcMain.handle('health:cover', async (_e, key) => {
      if (typeof key !== 'string' || key.length > 128) return null;
      for (const id of lyricSources) {
        const provider = sourceRegistry.get(id);
        if (!provider.matchKey(key)) continue;
        const result = await provider.getCover(provider.parseKey(key).id, { size: 640 });
        return /^data:image\//.test(result?.dataUrl) ? result.dataUrl : null;
      }
      return null;
    });
    ipcMain.handle('lyric:fetchCandidate', (_e, arg) => sourceRegistry.fetchLyricCandidate(arg?.key, { sources: lyricSources }));

    ipcMain.handle('lyric:saveSidecar', async (_e, arg) => {
      try { return await saveLyricSidecar(arg); }
      catch (e) { return ipcResultError(e, 'E_LYRIC_SIDECAR'); }
    });

    ipcMain.handle('acc:meta', async (_e, key, albumMid) => {
      try { return { ok: true, ...(await upstreamMetaOf(key, albumMid)) }; }
      catch (e) { return { ok: false, error: { code: 'E_META', message: String((e && e.message) || e) } }; }
    });

    const upstreamError = e => ({
      ok: false, error: { code: legacyErrorCode(e, 'E_UPSTREAM'), message: String((e && e.message) || e) }
    });
    const sourceNotLoggedIn = () => ({
      ok: false, error: { code: 'E_AUTH_REQUIRED', message: '还没有登录该音源' }
    });

    ipcMain.handle('acc:playlists', async (_e, arg) => {
      const provider = (arg && arg.provider) || '';
      if (provider !== 'qqapp' && provider !== 'kugou') {
        if (!credOf(provider)) return sourceNotLoggedIn();
        return { ok: false, error: { code: 'E_UPSTREAM_UNSUPPORTED', message: '这个音源没有歌单接口' } };
      }
      try {
        const { raw: items } = await sourceRegistry.get(provider).getPlaylists();
        return { ok: true, items };
      } catch (e) { return upstreamError(e); }
    });

    ipcMain.handle('acc:vip', async () => {
      try { return { ok: true, ...(await sourceRegistry.get('kugou').getVip()) }; }
      catch (e) { return upstreamError(e); }
    });

    ipcMain.handle('acc:recommend', async (_e, arg) => {
      const provider = String((arg && arg.provider) || '');
      if (provider !== 'qqapp') return { ok: false, error: { code: 'E_UPSTREAM_UNSUPPORTED', message: '这个音源没有推荐接口' } };
      try {
        const { daily, playlists } = await sourceRegistry.get(provider).getRecommendations();
        return { ok: true, daily: daily.map(track => track.raw), playlists: playlists.map(playlist => playlist.raw) };
      } catch (e) { return upstreamError(e); }
    });

    ipcMain.handle('acc:search', async (_e, arg) => {
      const provider = String((arg && arg.provider) || '');
      const keyword = String((arg && arg.keyword) || '').trim();
      const page = Number((arg && arg.page) || 1) || 1;
      if (!keyword) return { ok: true, items: [] };
      if (provider !== 'kugou' && provider !== 'qqapp') {
        return { ok: false, error: { code: 'E_BAD_ARGS', message: '未知音源' } };
      }
      try {
        const { raw: items } = await sourceRegistry.get(provider).search(keyword, { page });
        return { ok: true, items };
      } catch (e) {
        return { ok: false, error: { code: legacyErrorCode(e, 'E_UPSTREAM'), message: (e && e.message) || '搜索失败' } };
      }
    });

    ipcMain.handle('acc:tracks', async (_e, arg) => {
      const provider = (arg && arg.provider) || '';
      const id = (arg && arg.id) || '';
      const dirId = (arg && arg.dirId) || 0;
      try {
        if (provider === 'qqapp' || provider === 'kugou') {
          const { raw: items } = await sourceRegistry.get(provider).getPlaylistTracks(id, { dirId });
          return { ok: true, items };
        }
        // 旧账号仍可能以 qq 为标识，保留原通道对这类请求的处理。
        const legacyCredential = credOf(provider);
        if (!legacyCredential) return sourceNotLoggedIn();
        const { raw: items } = await sourceRegistry.get('kugou').getPlaylistTracks(id, { legacyCredential });
        return { ok: true, items };
      } catch (e) { return upstreamError(e); }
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
      if ((provider === 'qqapp' || provider === 'kugou') && accountId && ctx.accAccounts && ctx.accAccounts.manager) {
        try { ctx.accAccounts.manager.switchTo(provider, String(accountId)); }
        catch (e) {
          return {
            ok: false,
            error: { code: (e && e.code) || 'IDN_SWITCH_FAILED', message: String((e && e.message) || e) }
          };
        }
      }
      const snapshot = await identitySnapshot().catch(() => null);
      if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send('idn:changed', snapshot);
      return { ok: true, snapshot };
    });
  }

  return {
    readNeCookie,
    readBilCookie,
    parseBilCookieKeys,
    bilFavLog,
    credOf,
    upstreamMetaOf,
    clearThumbCache,
    registerFallbackIpc,
    registerNeteaseIpc,
    registerSourceAccountsIpc
  };
}

module.exports = { createSourcesIpc };
