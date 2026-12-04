import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import transfer from '../main/lan-transfer.js';
import playlist from '../core/playlist-codec.js';
import themeCore from '../core/theme.js';
import settingsTools from '../renderer/settings-m7.js';

const { createLanTransfer, registerLanTransferIpc, isLanAddress, listLanInterfaces } = transfer;
const MAX_BYTES = 4 * 1024 * 1024;
const HOST = '127.0.0.1';
const APP_VERSION = '1.6.1';
const background = 'C:\\私有\\background.png';
const font = 'C:\\私有\\font.woff2';
const customTheme = { preset: 'mist', bgImage: background, fontFile: font, cssText: 'body{color:red}' };
const backupOptions = {
  defaultSettings: { muted: false },
  normalizeDlyrStyle: settingsTools.normalizeDlyrStyle,
  normalizeKeyMap: settingsTools.normalizeKeyMap,
  hashFn: value => createHash('sha256').update(value).digest('hex')
};
const backupData = () => playlist.createBackup({
  appVersion: APP_VERSION, exportedAt: 1700000000000,
  settings: { customTheme, muted: true, cookie: 'secret-cookie', qqCredentials: 'secret-credentials' },
  userLists: { favorites: [{ id: 'ne:42', title: '中文曲目', cookie: 'secret-cookie' }] }
}, backupOptions);
const themeData = () => themeCore.encodeThemeFile(customTheme, APP_VERSION);

function fixture(t, overrides = {}) {
  const events = new EventEmitter();
  const applied = [];
  const lan = createLanTransfer({
    appVersion: APP_VERSION, backupOptions, exportBackup: backupData, exportThemeJson: themeData,
    applyBackupPayload: async data => { applied.push({ kind: 'backup', ...data }); return { ok: true }; },
    applyThemePayload: async data => { applied.push({ kind: 'theme', ...data }); return { ok: true }; },
    notify: event => events.emit(event.ev, event), networkInterfaces: () => ({}), ...overrides
  });
  t.after(() => lan.dispose());
  return { lan, events, applied };
}

function endpoint(session, pathname, token = session.token) {
  const url = new URL(pathname, session.url);
  if (token !== null) url.searchParams.set('token', token);
  return url;
}

function fetchLocal(url, options) {
  assert.equal(url.hostname, HOST);
  return fetch(url, { signal: AbortSignal.timeout(3000), ...options });
}

function post(session, text, token) {
  return fetchLocal(endpoint(session, '/api/upload', token), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text
  });
}

function postOversize(session, headers, chunks = []) {
  return new Promise((resolve, reject) => {
    const req = http.request(endpoint(session, '/api/upload'), { method: 'POST', headers }, res => {
      res.on('error', reject);
      res.on('end', () => resolve(res.statusCode));
      res.resume();
    });
    req.setTimeout(3000, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test('仅识别私有 IPv4 与回环，枚举过滤公网、回环与重复地址', () => {
  for (const addr of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.2', '::ffff:192.168.1.2', HOST, '::1']) {
    assert.equal(isLanAddress(addr), true, addr);
  }
  for (const addr of ['8.8.8.8', '::ffff:8.8.8.8', '172.15.0.1', '172.32.0.1', '169.254.1.2', '0.0.0.0', '10.0.0.1.net']) {
    assert.equal(isLanAddress(addr), false, addr);
  }
  assert.deepEqual(listLanInterfaces({
    回环: [{ address: HOST, family: 'IPv4', internal: true }],
    网卡一: [{ address: '8.8.8.8', family: 'IPv4' }, { address: '192.168.0.5', family: 'IPv4' }],
    网卡二: [{ address: '192.168.0.5', family: 'IPv4' }, { address: '10.5.1.2', family: 4 }, { address: 'fd00::1', family: 'IPv6' }]
  }), [{ name: '网卡一', address: '192.168.0.5' }, { name: '网卡二', address: '10.5.1.2' }]);
});

test('无私有网卡时提示并拒绝通配、公网和非本机地址', async t => {
  const { lan } = fixture(t, { networkInterfaces: () => ({ 公网: [{ address: '8.8.8.8', family: 'IPv4' }] }) });
  const opts = { mode: 'receive', kind: 'backup' };
  await assert.rejects(lan.start(opts), /未检测到私有 IPv4 网卡/);
  for (const host of ['0.0.0.0', '8.8.8.8', '192.168.1.2', '::', '127.0.0.2']) {
    await assert.rejects(lan.start({ ...opts, host }), /本机私有 IPv4/);
  }
  await assert.rejects(lan.start({ ...opts, host: HOST, ttlMs: 180001 }), /有效期/);
  assert.equal(lan.status().session, null);
});

for (const kind of ['backup', 'theme']) {
  test(`发送 ${kind} 的二维码、浏览器页面和 JSON 协议，下载一次后关闭`, async t => {
    const { lan, events } = fixture(t);
    const started = once(events, 'started');
    const session = await lan.start({ mode: 'send', kind, host: HOST });
    assert.equal((await started)[0].sessionId, session.sessionId);
    assert.equal(session.host, HOST);
    assert.ok(session.port > 0);
    assert.match(session.token, /^[a-zA-Z0-9_-]{32}$/);
    assert.equal(Buffer.from(session.token, 'base64url').length, 24);
    assert.match(session.qrSvg, /^<svg /);
    assert.doesNotMatch(session.qrSvg, /<script|onload=|href=/i);
    assert.equal(session.url, `http://${HOST}:${session.port}/t?token=${session.token}`);

    for (const token of [null, '无'.repeat(32), 'a'.repeat(32)]) {
      const denied = await fetchLocal(endpoint(session, '/api/payload', token));
      assert.equal(denied.status, 403);
      assert.deepEqual(await denied.json(), { ok: false, error: '访问被拒绝' });
    }
    const page = await fetchLocal(new URL(session.url));
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'/);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    const html = await page.text();
    assert.match(html, /下载文件/);
    assert.match(html, /\/api\/payload\?token=/);

    const headers = { 'X-Nckik-Token': session.token };
    const info = await fetchLocal(endpoint(session, '/api/info', null), { headers });
    const protocol = {
      schema: 'nckik-lan-transfer', version: 1, mode: 'send', kind, appVersion: APP_VERSION,
      expiresAt: session.expiresAt, apiUrl: endpoint(session, '/api/payload').href
    };
    assert.deepEqual(await info.json(), protocol);
    const qrInfo = await fetchLocal(new URL(session.url), { headers: { Accept: 'application/json' } });
    assert.deepEqual(await qrInfo.json(), protocol);

    const completed = once(events, 'completed');
    const payloadUrl = endpoint(session, '/api/payload', null);
    const results = await Promise.allSettled([fetchLocal(payloadUrl, { headers }), fetchLocal(payloadUrl, { headers })]);
    const downloads = results.flatMap(result => result.status === 'fulfilled' && result.value.ok ? [result.value] : []);
    assert.equal(downloads.length, 1);
    const [response] = downloads;
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('content-disposition'), new RegExp(`^attachment; filename=".+\\.nckik-${kind}\\.json"$`));
    const raw = await response.text();
    assert.doesNotMatch(raw, /bgImage|fontFile|cssText|cookie|credentials|background\.png|font\.woff2/i);
    assert.equal(JSON.parse(raw).schema, `nckik-${kind}`);
    assert.equal((await completed)[0].sessionId, session.sessionId);
    assert.equal(lan.status().session, null);
    await assert.rejects(fetchLocal(endpoint(session, '/api/payload')));
  });

  test(`接收 ${kind} 时校验、允许修正后重试、等待桌面确认`, async t => {
    const { lan, events, applied } = fixture(t);
    const session = await lan.start({ mode: 'receive', kind, host: HOST });
    const page = await fetchLocal(new URL(session.url));
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.match(await page.text(), /选择文件[\s\S]+粘贴 JSON 文本[\s\S]+\/api\/upload\?token=/);
    const protocol = await (await fetchLocal(endpoint(session, '/api/info'))).json();
    assert.equal(protocol.mode, 'receive');
    assert.equal(protocol.apiUrl, endpoint(session, '/api/upload').href);
    assert.equal((await post(session, '{}', '错误')).status, 403);
    for (const body of ['{', '{"schema":"错误"}', Buffer.from([0xff])]) {
      assert.equal((await post(session, body)).status, 400);
      assert.equal(lan.status().session.sessionId, session.sessionId);
      assert.equal(lan.status().pending, null);
    }

    const data = kind === 'backup' ? backupData() : JSON.parse(themeData());
    if (kind === 'backup') {
      assert.equal((await post(session, JSON.stringify({ ...data, unknown: 'x'.repeat(16_384) }))).status, 400);
      data.unknown = '任意扩展';
      data.settings.cookie = 'secret-cookie';
      Object.assign(data.settings.customTheme, customTheme);
    } else {
      for (const field of ['bgImage', 'fontFile', 'cssText', 'unknown']) {
        const unsafe = { ...data, theme: { ...data.theme, [field]: customTheme[field] || '任意扩展' } };
        assert.equal((await post(session, JSON.stringify(unsafe))).status, 400);
      }
    }
    const received = once(events, 'received');
    const response = await post(session, JSON.stringify(data));
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.ok, true);
    assert.equal(result.kind, kind);
    if (kind === 'backup') assert.equal(result.summary.favorites, 1);
    else assert.equal(result.summary.preset, 'mist');
    assert.deepEqual((await received)[0].summary, result.summary);
    assert.deepEqual(lan.status(), { ok: true, session: null, pending: { sessionId: session.sessionId, kind, summary: result.summary } });
    assert.equal(applied.length, 0);
    await assert.rejects(post(session, JSON.stringify(data)));

    assert.equal((await lan.applyReceived({ mode: 'overwrite' })).ok, true);
    assert.equal(applied.length, 1);
    assert.equal(applied[0].kind, kind);
    assert.doesNotMatch(JSON.stringify(applied[0].payload), /bgImage|fontFile|cssText|cookie|unknown/i);
    if (kind === 'backup') assert.equal(applied[0].mode, 'overwrite');
    assert.equal(lan.status().pending, null);
    await assert.rejects(lan.applyReceived(), /没有可应用/);
  });
}

test('请求体检查 Content-Length 和流式累计字节，支持恰好 4 MiB', async t => {
  const { lan } = fixture(t);
  const session = await lan.start({ mode: 'receive', kind: 'theme', host: HOST });
  assert.equal(await postOversize(session, { 'Content-Length': MAX_BYTES + 1, Expect: '100-continue' }), 413);
  assert.equal(await postOversize(session, { 'Transfer-Encoding': 'chunked' }, [Buffer.alloc(MAX_BYTES, 32), ' ']), 413);
  assert.equal(lan.status().session.sessionId, session.sessionId);
  const json = themeData();
  const padded = json.padEnd(MAX_BYTES, ' ');
  assert.equal(Buffer.byteLength(padded), MAX_BYTES);
  assert.equal((await post(session, padded)).status, 200);
  assert.equal(lan.status().pending.kind, 'theme');
  assert.equal(lan.discardReceived().ok, true);
  assert.equal(lan.status().pending, null);
});

test('连续错误达到上限后锁定，正确请求可重置计数', async t => {
  const { lan, events } = fixture(t);
  const session = await lan.start({ mode: 'receive', kind: 'backup', host: HOST });
  const stopped = once(events, 'stopped');
  for (let i = 0; i < 9; i++) assert.equal((await post(session, '{')).status, 400);
  assert.equal((await fetchLocal(endpoint(session, '/api/info'))).status, 200);
  for (let i = 0; i < 9; i++) assert.equal((await post(session, '{}', '错误')).status, 403);
  assert.equal(lan.status().session.sessionId, session.sessionId);
  assert.equal((await post(session, '{')).status, 400);
  assert.equal((await stopped)[0].reason, 'locked');
  assert.equal(lan.status().session, null);
  await assert.rejects(fetchLocal(endpoint(session, '/api/info')));
});

test('替换会话、120ms 到期、手动停止和退出清理', async t => {
  const { lan, events } = fixture(t);
  const opts = { mode: 'receive', kind: 'theme', host: HOST };
  const old = await lan.start(opts);
  const replaced = once(events, 'stopped');
  const expired = once(events, 'expired');
  const short = await lan.start({ ...opts, ttlMs: 120 });
  assert.deepEqual((await replaced).map(({ sessionId, reason }) => [sessionId, reason]), [[old.sessionId, 'replaced']]);
  assert.notEqual(short.token, old.token);
  assert.equal((await expired)[0].sessionId, short.sessionId);
  assert.equal(lan.status().session, null);
  await assert.rejects(fetchLocal(endpoint(short, '/api/info')));

  const session = await lan.start(opts);
  const stopped = once(events, 'stopped');
  lan.stop();
  assert.equal((await stopped)[0].reason, 'manual');
  await assert.rejects(fetchLocal(endpoint(session, '/api/info')));
  const last = await lan.start(opts);
  lan.dispose();
  await assert.rejects(fetchLocal(endpoint(last, '/api/info')));
  await assert.rejects(lan.start(opts), /传输已关闭/);
});

test('并发启动时只保留最新会话，应用失败时保留待确认数据', async t => {
  let finishExport;
  let finishApply;
  const { lan } = fixture(t, {
    exportBackup: () => new Promise(resolve => { finishExport = resolve; }),
    applyThemePayload: () => new Promise((_resolve, reject) => { finishApply = reject; })
  });
  const canceled = assert.rejects(lan.start({ mode: 'send', kind: 'backup', host: HOST }), /已取消/);
  const canceledListen = assert.rejects(lan.start({ mode: 'receive', kind: 'backup', host: HOST }), /已取消/);
  const session = await lan.start({ mode: 'receive', kind: 'theme', host: HOST });
  finishExport(backupData());
  await Promise.all([canceled, canceledListen]);
  assert.equal(lan.status().session.sessionId, session.sessionId);
  assert.equal((await post(session, themeData())).status, 200);
  const failed = assert.rejects(lan.applyReceived(), /写入失败/);
  await assert.rejects(lan.applyReceived(), /没有可应用/);
  assert.throws(() => lan.discardReceived(), /正在应用/);
  finishApply(new Error('写入失败'));
  await failed;
  assert.equal(lan.status().pending.sessionId, session.sessionId);
  lan.discardReceived();
  assert.equal(lan.status().pending, null);
});

test('真实 IPC 接线共享文件备份逻辑，确认后才落盘并刷新设置', async t => {
  const handlers = new Map();
  const events = [];
  const dir = await mkdtemp(join(tmpdir(), 'nckik-lan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
  const ctx = {
    appVersion: APP_VERSION,
    paths: {
      settingsPath: join(dir, 'settings.json'), userListsPath: join(dir, 'user-lists.json'),
      libraryPath: join(dir, 'library.json'), playPosPath: join(dir, 'playpos.json'), cacheConfigPath: join(dir, 'cache-config.json')
    },
    system: { readPlayPosFile: () => null, applySavedSettings: settings => events.push(['设置', settings]) },
    windowShell: {
      send: (...event) => events.push(event),
      desktopLyric: { applyLock: value => events.push(['歌词锁定', value]) },
      registerKeys: keys => { events.push(['快捷键', keys]); return { failed: [], total: keys.length }; }
    }
  };
  const require = createRequire(import.meta.url);
  const load = Module._load;
  let backupTheme;
  try {
    Module._load = (name, ...args) => name === 'electron' ? { ipcMain } : load.call(Module, name, ...args);
    backupTheme = require('../main/backup-theme.js').registerBackupThemeIpc(ctx);
  } finally {
    Module._load = load;
  }
  const lan = registerLanTransferIpc(ctx, ipcMain, backupTheme);
  t.after(() => lan.dispose());
  assert.deepEqual([...handlers.keys()].filter(name => name.startsWith('lan:')),
    ['lan:interfaces', 'lan:start', 'lan:stop', 'lan:status', 'lan:applyReceived', 'lan:discardReceived']);
  const call = (channel, opts) => handlers.get(channel)(null, opts);
  const read = async filePath => JSON.parse(await readFile(filePath, 'utf8'));
  const { settingsPath, userListsPath } = ctx.paths;
  await writeFile(settingsPath, JSON.stringify({ customTheme: { bgImage: background, fontFile: font }, cookie: 'secret-cookie' }));

  const exported = join(dir, '分享.nckik-backup.json');
  assert.equal((await call('backup:export', { filePath: exported })).ok, true);
  const sender = await call('lan:start', { mode: 'send', kind: 'backup', host: HOST });
  const sent = await (await fetchLocal(endpoint(sender, '/api/payload'))).json();
  const file = await read(exported);
  assert.deepEqual({ ...sent, exportedAt: file.exportedAt }, file);
  assert.doesNotMatch(JSON.stringify(sent), /secret-cookie|bgImage|fontFile/);

  const theme = await call('lan:start', { mode: 'receive', kind: 'theme', host: HOST });
  assert.equal((await post(theme, themeData())).status, 200);
  assert.equal((await call('lan:status')).pending.kind, 'theme');
  assert.equal((await read(settingsPath)).customTheme.preset, undefined);
  assert.equal((await call('lan:applyReceived')).theme.preset, 'mist');
  assert.equal((await read(settingsPath)).customTheme.bgImage, background);
  assert.equal((await read(settingsPath)).customTheme.fontFile, font);

  const backup = backupData();
  Object.assign(backup.settings, { globalKeys: false, dlyrLocked: true });
  for (const mode of ['merge', 'overwrite']) {
    const session = await call('lan:start', { mode: 'receive', kind: 'backup', host: HOST });
    assert.equal((await post(session, JSON.stringify(backup))).status, 200);
    assert.equal((await call('lan:applyReceived', { mode })).ok, true);
    const saved = await read(settingsPath);
    assert.equal(saved.customTheme.bgImage, mode === 'merge' ? background : '');
    assert.equal(saved.customTheme.fontFile, mode === 'merge' ? font : '');
    assert.equal((await read(userListsPath)).favorites[0].id, 'ne:42');
  }
  assert.deepEqual(events.filter(([channel]) => channel === 'backup:imported').map(([, result]) => result.mode), ['merge', 'overwrite']);
  assert.deepEqual(events.find(([channel]) => channel === '快捷键')[1], []);
  assert.deepEqual(events.find(([channel]) => channel === '歌词锁定')[1], true);
  assert.equal(events.filter(([channel]) => channel === '设置').length, 2);
});
