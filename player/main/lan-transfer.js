'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const { isIPv4 } = require('node:net');
const os = require('node:os');
const qrcode = require('qrcode-generator');
const { decodeBackup, backupSummary } = require('../core/playlist-codec');
const { decodeThemeFile, decodeThemePackage } = require('../core/theme');

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const DEFAULT_TTL_MS = 180_000;
const MAX_ERRORS = 10;
const MAX_FIELD_LENGTH = 8192;
const LOOPBACK = '127.0.0.1';
const KIND_LABELS = { backup: '数据备份', theme: '主题' };
const THEME_PRESET_LABELS = { default: '默认', oled: 'OLED 纯黑', 'warm-paper': '暖纸', mist: '灰雾', custom: '自定义' };

function isPrivateIPv4(address) {
  if (!isIPv4(address)) return false;
  const [first, second] = address.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

function isLanAddress(address) {
  if (typeof address !== 'string') return false;
  const ipv4 = address.replace(/^::ffff:/i, '');
  return address === '::1' || isPrivateIPv4(ipv4) || (isIPv4(ipv4) && ipv4.startsWith('127.'));
}

function listLanInterfaces(interfaces = os.networkInterfaces()) {
  const result = new Map();
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const { address, family, internal } of entries || []) {
      if (!internal && (family === 'IPv4' || family === 4) && isPrivateIPv4(address) && !result.has(address)) {
        result.set(address, { name, address });
      }
    }
  }
  return [...result.values()];
}

function tokenMatches(value, expected) {
  if (typeof value !== 'string' || value.length !== expected.length) return false;
  const candidate = Buffer.from(value);
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function respond(res, status, body, headers) {
  const isText = typeof body === 'string';
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Connection': 'close',
    ...headers
  });
  res.end(isText ? body : JSON.stringify(body));
}

const themeSummary = ({ preset, accentMode, rhythm }) => ({ preset, accentMode, rhythmEnabled: rhythm.enabled });

function decodeUpload(raw, kind, backupOptions) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  if (kind === 'theme') {
    const decoded = decodeThemePackage(text);
    const { bgImage, fontFile, ...payload } = decoded.theme;
    return { payload, glassStyle: decoded.glassStyle, summary: themeSummary(payload) };
  }
  // 备份白名单允许忽略未知字段。先限制单个字段，防止大字符串被截断或忽略后仍通过校验。
  JSON.parse(text, (key, value) => {
    if (key.length > MAX_FIELD_LENGTH || (typeof value === 'string' && value.length > MAX_FIELD_LENGTH)) {
      throw new Error('备份字段过长');
    }
    return value;
  });
  const payload = decodeBackup(text, backupOptions);
  if (payload.appVersion.length > 64) throw new Error('备份版本字段过长');
  return { payload, summary: backupSummary(payload) };
}

function htmlPage({ token, kind, mode }, summary) {
  const kindLabel = KIND_LABELS[kind];
  const title = mode === 'send' ? '下载' + kindLabel : '上传' + kindLabel;
  const query = '?token=' + token;
  const sendForm = () => {
    const description = kind === 'backup'
      ? `红心 ${summary.favorites} 首 · 历史 ${summary.history} 首 · 自建歌单 ${summary.playlists} 个 · 设置 ${summary.settingsKeys} 项`
        + (summary.statsEvents ? ` · 听歌统计 ${summary.statsEvents} 条` : '')
      : `主题预设 ${THEME_PRESET_LABELS[summary.preset]} · 律动${summary.rhythmEnabled ? '已开启' : '已关闭'}`;
    return `<p>${description}</p><a href="/api/payload${query}" download>下载文件</a>`;
  };
  const uploadForm = `<p>选择 .nckik-${kind}.json 文件，或粘贴 JSON 文本。文件大小上限为 4 MiB。</p>
<form><label for="file">选择文件</label><input id="file" type="file" accept=".nckik-${kind}.json,.json,application/json">
<label for="text">或粘贴 JSON 文本</label><textarea id="text" rows="5" spellcheck="false"></textarea>
<button type="submit">上传</button><p id="status" role="status"></p></form>
<script>
const form = document.querySelector('form');
const file = document.querySelector('#file');
const text = document.querySelector('#text');
const button = form.querySelector('button');
const status = document.querySelector('#status');
form.onsubmit = async event => {
  event.preventDefault();
  const body = file.files[0] || text.value.trim();
  if (!body) { status.textContent = '请选择文件或粘贴 JSON 文本'; return; }
  if ((typeof body === 'string' ? new Blob([body]).size : body.size) > ${MAX_BODY_BYTES}) {
    status.textContent = '数据超过 4 MiB'; return;
  }
  button.disabled = true;
  status.textContent = '正在上传…';
  try {
    const response = await fetch('/api/upload${query}', {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body
    });
    const result = await response.json();
    if (response.ok && result.ok) {
      form.reset();
      file.disabled = text.disabled = true;
      status.textContent = '上传成功，请在接收设备上确认。';
      return;
    }
    status.textContent = result.error || '上传失败';
  } catch {
    status.textContent = '连接已断开，请检查接收设备上的会话。';
  }
  button.disabled = false;
};
</script>`;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
:root { color-scheme: light dark; font: 100%/1.6 system-ui, sans-serif; }
body { margin: 0 auto; max-width: 36rem; padding: 1.25rem; overflow-wrap: anywhere; }
label, input, textarea { display: block; margin-bottom: .5rem; max-width: 100%; }
textarea { box-sizing: border-box; width: 100%; font: inherit; }
button, a { display: inline-block; padding: .4rem .8rem; font: inherit; }
</style><main><h1>${title}</h1>${mode === 'send' ? sendForm() : uploadForm}</main></html>`;
}

function createLanTransfer({
  appVersion, backupOptions, exportBackup, exportThemeJson, applyBackupPayload, applyThemePayload,
  notify = () => {}, networkInterfaces = os.networkInterfaces
}) {
  let active = null;
  let pending = null;
  let disposed = false;
  const sockets = new Set();

  const interfaces = () => listLanInterfaces(networkInterfaces());
  const status = () => ({ ok: true, session: active?.details ?? null, pending: pending?.details ?? null });

  function closeSession(session, ev, details = {}, response) {
    if (session !== active) return;
    active = null;
    clearTimeout(session.timer);
    const socket = response?.req.socket;
    if (response?.writableFinished) socket.destroySoon();
    else if (socket) response.once('finish', () => socket.destroySoon());
    session.server?.close();
    for (const connection of session.sockets) {
      if (connection !== socket) connection.destroy();
    }
    if (session.details) notify({ ev, sessionId: session.id, mode: session.mode, kind: session.kind, ...details });
  }

  function reject(session, req, res, code, error) {
    req.pause();
    if (++session.errors >= MAX_ERRORS) closeSession(session, 'stopped', { reason: 'locked' }, res);
    else {
      const socket = req.socket;
      res.once('finish', () => socket.destroySoon());
    }
    respond(res, code, { ok: false, error });
  }

  async function receive(session, req, res, expectContinue) {
    const tooLarge = () => reject(session, req, res, 413, '数据超过 4 MiB');
    if (Number(req.headers['content-length']) > MAX_BODY_BYTES) return tooLarge();
    if (expectContinue) res.writeContinue();
    session.transferring = true;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) return tooLarge();
        chunks.push(chunk);
      }
      if (active !== session || res.destroyed) return;
      const { payload, glassStyle, summary } = decodeUpload(Buffer.concat(chunks, size), session.kind, backupOptions);
      if (Date.now() >= session.details.expiresAt) return closeSession(session, 'expired');
      const details = { sessionId: session.id, kind: session.kind, summary };
      pending = { details, payload, glassStyle, applying: false };
      closeSession(session, 'received', { summary }, res);
      respond(res, 200, { ok: true, kind: session.kind, summary });
    } catch {
      if (active === session && !res.destroyed) reject(session, req, res, 400, 'JSON 格式、字段或文件类型无效');
    } finally {
      session.transferring = false;
    }
  }

  function request(session, req, res, expectContinue = false) {
    if (active !== session || !session.details) {
      req.socket.destroy();
      return;
    }
    if (Date.now() >= session.details.expiresAt) {
      closeSession(session, 'expired');
      return;
    }
    const url = new URL('http://localhost' + (req.url.startsWith('/') ? req.url : '/'));
    if (!isLanAddress(req.socket.remoteAddress)
        || !(tokenMatches(url.searchParams.get('token'), session.secret)
          || tokenMatches(req.headers['x-nckik-token'], session.secret))) {
      return reject(session, req, res, 403, '访问被拒绝');
    }
    if (session.transferring) return respond(res, 409, { ok: false, error: '传输正在进行' });

    const wantsJson = req.headers.accept?.split(',').some(type => type.split(';')[0].trim() === 'application/json');
    if (req.method === 'GET' && (url.pathname === '/api/info' || (url.pathname === '/t' && wantsJson))) {
      session.errors = 0;
      return respond(res, 200, session.info, { Vary: 'Accept' });
    }
    if (req.method === 'GET' && url.pathname === '/t') {
      session.errors = 0;
      return respond(res, 200, session.page, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        Vary: 'Accept'
      });
    }
    if (session.mode === 'send' && req.method === 'GET' && url.pathname === '/api/payload') {
      session.transferring = true;
      res.once('close', () => { session.transferring = false; });
      res.once('finish', () => closeSession(session, 'completed', { summary: session.summary }, res));
      return respond(res, 200, session.body, {
        'Content-Length': session.size,
        'Content-Disposition': `attachment; filename="nckik-${session.kind}.nckik-${session.kind}.json"`
      });
    }
    if (session.mode === 'receive' && req.method === 'POST' && url.pathname === '/api/upload') {
      return receive(session, req, res, expectContinue);
    }
    return respond(res, 404, { ok: false, error: '端点不存在' });
  }

  async function start({ mode, kind, host, ttlMs = DEFAULT_TTL_MS } = {}) {
    if (disposed) throw new Error('局域网传输已关闭');
    if (pending) throw new Error('请先确认或丢弃已收到的数据');
    if (!['send', 'receive'].includes(mode) || !['backup', 'theme'].includes(kind)) throw new Error('传输模式或类型无效');
    if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > DEFAULT_TTL_MS) throw new Error('会话有效期无效');
    const available = interfaces();
    host ??= available[0]?.address;
    if (!host) throw new Error('未检测到私有 IPv4 网卡，请连接局域网后重试');
    if (host !== LOOPBACK && !available.some(entry => entry.address === host)) throw new Error('请选择本机私有 IPv4 网卡');
    if (active) closeSession(active, 'stopped', { reason: 'replaced' });

    const token = crypto.randomBytes(24).toString('base64url');
    const session = { id: crypto.randomUUID(), mode, kind, secret: Buffer.from(token), errors: 0, sockets: new Set() };
    active = session;
    const checkActive = () => { if (active !== session) throw new Error('会话已取消'); };
    try {
      if (mode === 'send') {
        if (kind === 'backup') {
          const data = await exportBackup();
          session.body = JSON.stringify(data, null, 2);
          session.summary = backupSummary(data);
        } else {
          session.body = await exportThemeJson();
          session.summary = themeSummary(decodeThemeFile(session.body));
        }
        session.size = Buffer.byteLength(session.body);
      }
      checkActive();
      const server = session.server = http.createServer({
        headersTimeout: 10_000, requestTimeout: 30_000, connectionsCheckingInterval: 1000
      }, (req, res) => request(session, req, res));
      server.maxConnections = 16;
      server.setTimeout(10_000, socket => socket.destroy());
      server.on('checkContinue', (req, res) => request(session, req, res, true));
      server.on('connection', socket => {
        sockets.add(socket);
        session.sockets.add(socket);
        socket.once('close', () => { session.sockets.delete(socket); sockets.delete(socket); });
      });
      await new Promise((resolve, rejectListen) => {
        server.once('listening', resolve);
        server.once('close', () => rejectListen(new Error('会话已取消')));
        server.on('error', error => {
          rejectListen(error);
          closeSession(session, 'stopped', { reason: 'error' });
        });
        server.listen({ host, port: 0 });
      });
      checkActive();
      const port = server.address().port;
      const base = `http://${host}:${port}`;
      const query = '?token=' + token;
      const url = base + '/t' + query;
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      const qrSvg = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
      session.page = htmlPage({ token, kind, mode }, session.summary);
      const expiresAt = Date.now() + ttlMs;
      const apiUrl = base + (mode === 'send' ? '/api/payload' : '/api/upload') + query;
      session.info = { schema: 'nckik-lan-transfer', version: 1, mode, kind, appVersion, expiresAt, apiUrl };
      session.details = { ok: true, sessionId: session.id, mode, kind, host, port, url, token, qrSvg, expiresAt, interfaces: available };
      session.timer = setTimeout(() => closeSession(session, 'expired'), ttlMs);
      notify({ ev: 'started', sessionId: session.id, mode, kind, session: session.details });
      return session.details;
    } catch (error) {
      closeSession(session, 'stopped', { reason: 'error' });
      throw error;
    }
  }

  function stop() {
    if (active) closeSession(active, 'stopped', { reason: 'manual' });
    return { ok: true };
  }

  async function applyReceived({ mode = 'merge' } = {}) {
    const received = pending;
    if (!received || received.applying) throw new Error('没有可应用的待确认数据');
    received.applying = true;
    try {
      const { details, payload, glassStyle } = received;
      const result = details.kind === 'backup' ? await applyBackupPayload({ payload, mode }) : await applyThemePayload({ payload, glassStyle });
      if (result.ok) pending = null;
      return result;
    } finally {
      received.applying = false;
    }
  }

  function discardReceived() {
    if (pending?.applying) throw new Error('正在应用收到的数据');
    pending = null;
    return { ok: true };
  }

  function dispose() {
    disposed = true;
    stop();
    pending = null;
    for (const socket of sockets) socket.destroy();
  }

  return { interfaces, start, stop, status, applyReceived, discardReceived, dispose };
}

function registerLanTransferIpc(ctx, ipcMain, backupTheme) {
  const lan = createLanTransfer({
    ...backupTheme, appVersion: ctx.appVersion,
    notify: event => ctx.windowShell.send('lan:event', event)
  });
  for (const [channel, handler] of Object.entries({
    interfaces: lan.interfaces, start: lan.start, stop: lan.stop, status: lan.status,
    applyReceived: lan.applyReceived, discardReceived: lan.discardReceived
  })) {
    ipcMain.handle('lan:' + channel, async (_event, options) => {
      try { return await handler(options); }
      catch (error) { return { ok: false, error: error.message }; }
    });
  }
  return lan;
}

module.exports = { createLanTransfer, registerLanTransferIpc, isLanAddress, listLanInterfaces };
