import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);

function preload(ipcRenderer) {
  let api;
  const contextBridge = { exposeInMainWorld: (_, methods) => { api = methods; } };
  const script = fs.readFileSync(new URL('../preload.js', import.meta.url), 'utf8');
  runInContext(script, createContext({ require: () => ({ ipcRenderer, contextBridge }), process }));
  return api;
}

test('私有源 IPC、持久化、混音协议和独占回环代理', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nckik-stage2a-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const handlers = new Map(), protocols = new Map(), records = new Map();
  let available = false;
  // 只模拟系统密钥库的存取契约，文件中使用不透明句柄。
  const electron = {
    safeStorage: {
      isEncryptionAvailable: () => available,
      encryptString(text) {
        const id = randomUUID();
        records.set(id, text);
        return Buffer.from(id);
      },
      decryptString: bytes => records.get(bytes.toString())
    },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    protocol: { handle: (name, fn) => protocols.set(name, fn) }
  };
  const Module = require('node:module');
  const load = Module._load;
  let createPrivateSources, createProtocols;
  try {
    Module._load = (name, ...args) => name === 'electron' ? electron : load.call(Module, name, ...args);
    ({ createPrivateSources } = require('../main/private-sources'));
    ({ createProtocols } = require('../main/protocols'));
  } finally { Module._load = load; }
  const ctx = { paths: { userDir: dir }, win: { webContents: {} } };
  const invoke = async (name, arg) => handlers.get(name)({ sender: ctx.win.webContents }, arg);
  const api = preload({ invoke });
  ctx.privateSources = createPrivateSources(ctx);
  const protocolsApi = createProtocols(ctx);
  protocolsApi.registerPrivateProtocol();
  protocolsApi.registerMediaUrlIpc();
  const wav = Buffer.from('0123456789');
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/rest/') && !req.url.startsWith('/rest/stream')) {
      return res.end(JSON.stringify({ 'subsonic-response': { status: 'ok', version: '1.16',
        searchResult3: { song: [{ id: 'abc', title: '测试', suffix: 'wav' }] } } }));
    }
    if (!req.url.startsWith('/rest/') && req.headers.authorization !== 'Bearer test-secret-token') {
      res.writeHead(401);
      return res.end();
    }
    if (req.method === 'PROPFIND') {
      res.writeHead(207);
      return res.end('<multistatus><response><href>/song.wav</href></response><response><href>/song.lrc</href></response></multistatus>');
    }
    if (req.url.endsWith('.lrc')) return res.end('[00:00.00]测试歌词');
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = Number(range?.[1] || 0), end = Number(range?.[2] || wav.length - 1);
    res.writeHead(range ? 206 : 200, { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1, ...(range ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + wav.length } : {}) });
    res.end(wav.subarray(start, end + 1));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const serverUrl = 'http://127.0.0.1:' + server.address().port;
  const input = { serverUrl, username: 'mock', password: 'test-secret-password' };
  await assert.rejects(invoke('priv:saveNavidrome', input), /系统加密不可用/);
  assert.deepEqual(fs.readdirSync(dir), []);
  available = true;
  await invoke('priv:saveNavidrome', input);
  const status = await invoke('priv:saveWebDav', { serverUrl, authType: 'bearer', token: 'test-secret-token' });
  assert(!JSON.stringify(status).includes('test-secret'));
  const [nd] = await api.privNavidromeSearch('测试');
  const [wd] = (await api.privWebDavScan()).tracks;
  assert.equal(wd.id, wd.path);
  ctx.privateSources = createPrivateSources(ctx);
  assert.deepEqual(await api.privWebDavTracks(), [wd]);
  assert.deepEqual((await api.privWebDavScan()).tracks, [wd]);
  assert.equal((await api.privLyrics(wd)).text, '[00:00.00]测试歌词');
  const proxy = require('../exclusive-proxy').createExclusiveStreamProxy({
    resolvePrivateStream: ctx.privateSources.resolvePrivateStream, getQuality: protocolsApi.getQuality
  });
  t.after(() => proxy.dispose());
  const headers = { Range: 'bytes=2-7' };
  for (const track of [wd, nd]) {
    const url = await api.mediaUrl(track.id);
    assert.match(url, /^privaudio:\/\/(nd\/abc\?q=exhigh|wd\/[a-f0-9]{24})$/);
    const exclusive = await proxy.createStreamUrl(track.id, 'wav');
    assert(!exclusive.url.includes('test-secret'));
    for (const response of [await protocols.get('privaudio')(new Request(url, { headers })),
      await fetch(exclusive.url, { headers })]) {
      assert.equal(response.status, 206);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('content-range'), 'bytes 2-7/10');
      assert.equal(await response.text(), '234567');
    }
  }
  for (const name of fs.readdirSync(dir)) assert(!fs.readFileSync(path.join(dir, name)).includes('test-secret'));
  await invoke('priv:clearWebDav');
  assert(!fs.existsSync(path.join(dir, 'webdav-index.json')));
  assert.equal((await api.privNavidromeSearch('测试')).length, 1);
  await invoke('priv:clearNavidrome');
  assert(!fs.existsSync(path.join(dir, 'private-sources.bin')));
});

test('私有曲目进入统一队列，局域网遥控和接力仅分享可传输曲目', async () => {
  for (const name of ['lyrics', 'queue', 'solar', 'cue', 'palette', 'theme', 'replaygain']) require('../core/' + name);
  const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
  assert.deepEqual([...html.matchAll(/src="modules\/(.+?)\.js"/g)].map(m => m[1]), [
    'state', 'theme-rhythm', 'lyrics-stage', 'library-view', 'playlists', 'online-sources',
    'playback-engine', 'stats-view', 'settings-shell', 'settings-tools', 'practice', 'health', 'personal-music'
  ]);
  assert.deepEqual([...html.matchAll(/data-sec="(\w+)"/g)].map(m => m[1]),
    ['secTheme', 'secPlay', 'secAudio', 'secLyrics', 'secLibrary', 'secAcc', 'secLink', 'secCache', 'secAbout']);
  assert.deepEqual([...html.matchAll(/data-s="(\w+)"/g)].map(m => m[1]), ['local', 'net', 'bil', 'qqapp', 'kugou']);
  const noop = () => {};
  const targets = [];
  const ctx = createContext({
    window: { NckikCore: globalThis.NckikCore, api: { exclLoad: noop } },
    Audio: class { currentTime = 7; }, noop, targets,
    document: { querySelector: () => null, querySelectorAll: () => [] }
  });
  const run = code => runInContext(code, ctx);
  for (const name of ['state', 'lyrics-stage', 'library-view', 'playlists', 'playback-engine']) {
    run(fs.readFileSync(new URL('../renderer/modules/' + name + '.js', import.meta.url), 'utf8'));
  }
  const state = run('S');
  state.settings = { usbExclusive: true, playlist: [], playMode: 'seq' };
  state.tracks = [{ path: 'D:/本地.wav', title: '本地' }, { path: 'D:/新歌.wav', title: '新歌' }];
  run('plSave = renderPl = syncTaskbarState = toast = noop; playAt = (i, opts) => { S.i = i; targets.push(opts); }; rebuildLibIndex()');
  assert.equal(run('plSources()[0].name'), '本地曲库');
  run('plInsertAfterCurrent({path:"nd:abc",title:"私有"}); plInsertAfterCurrent({path:"wd:abc",title:"网盘"})');
  assert.equal(run('shouldUseExclusive(qTrack(0)) && !isLocalFile(qTrack(1))'), true);
  assert.equal(run('qTrack(0).source'), 'navidrome');
  assert.equal(run('qTrack(1).source'), 'webdav');
  assert.equal(run('lanRequest("library").length'), 2);
  state.playlists = [{ id: 'one', name: '本地', tracks: [{ id: state.tracks[1].path }, { id: state.tracks[0].path }] }];
  assert.deepEqual(Array.from(run('lanRequest("offlinePlaylists")[0].tracks')), ['D:/新歌.wav', 'D:/本地.wav']);
  run('lanCommand({command:"playTrackId",trackId:"D:/本地.wav"}); lanCommand({command:"insertNext",trackId:"D:/新歌.wav"})');
  assert.equal(run('qTrack(S.i+1).title'), '新歌');
  const handoff = run('lanRequest("export")');
  assert.equal(handoff.items.length, 2);
  assert.equal(handoff.currentIndex, 0);
  assert.equal(handoff.positionSec, 7);
  run('lanRequest("apply", { items: ["D:/本地.wav",{id:"ne:123"}], currentIndex:1,positionSec:6,playing:true })');
  assert.equal(run('curTrack().path'), 'ne:123');
  assert.equal(targets.at(-1).seekTo, 6);
  assert.equal(targets.at(-1).autoplay, true);
});

test('局域网预加载桥接、旁挂歌词、遥控、配对码轮换和停止', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nckik-stream-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sample.wav');
  fs.writeFileSync(file, '0123456789');
  fs.writeFileSync(path.join(dir, 'sample.lrc'), '[00:01]旁挂歌词');
  fs.writeFileSync(path.join(dir, 'sample.zh.lrc'), '[00:01]独立译文');
  const handlers = new Map();
  const listen = (name, fn) => handlers.set(name, fn);
  const sender = { isDestroyed: () => false, send: (name, arg) => handlers.get(name)({}, arg) };
  const invoke = (name, arg) => handlers.get(name)({ sender }, arg);
  const api = preload({ on: listen, invoke, send: invoke });
  const Module = require('node:module');
  const { createLanStreamServer } = require('../main/lan-stream');
  const load = Module._load;
  let registerLanStreamIpc, createStatsIpc;
  try {
    Module._load = (name, ...args) => {
      if (name === 'electron') return { ipcMain: { on: listen, handle: listen } };
      if (name === './lan-stream') return {
        createLanStreamServer: opts => createLanStreamServer({ ...opts, allowLoopback: true })
      };
      return load.call(Module, name, ...args);
    };
    ({ registerLanStreamIpc } = require('../main/lan-stream-ipc'));
    ({ createStatsIpc } = require('../main/stats-ipc'));
  } finally { Module._load = load; }
  const stats = createStatsIpc({ paths: { statsPath: path.join(dir, 'stats.json') } });
  const bridge = registerLanStreamIpc({ stats, appVersion: '2.2.0', win: { webContents: sender } });
  t.after(bridge.stop);
  let playing = false;
  api.onLanStreamCommand((action, payload) => {
    if (action === 'collection') return { ...payload, secret: 'private', history: [{ id: file }] };
    if (action === 'library') return [{ path: file, title: '曲目' }, { path: 'nd:test' }];
    if (action === 'offlinePlaylists') return [{ name: '测试', id: 'name', tracks: ['nd:test', file] }];
    if (action === 'command') playing = payload.command === 'playTrackId' && payload.trackId === file;
    if (action === 'state') return { playing, track: { id: file } };
  });
  const status = await api.lanStreamStart({ host: '127.0.0.1' });
  assert.equal(status.trackCount, 1);
  assert.equal((await api.lanStreamSetOffline(true)).allowOffline, true);
  assert.equal((await api.lanStreamSetOffline(false)).allowOffline, false);
  const address = new URL(status.pairUrl);
  const headers = { Authorization: 'Bearer ' + address.searchParams.get('token') };
  const get = (route, options) => fetch(address.origin + '/api/' + route, { headers, ...options });
  const { items } = await (await get('library')).json();
  const lyrics = await (await get('lyrics/' + items[0].id)).json();
  assert.equal(lyrics.lrc, '[00:01]旁挂歌词');
  assert.equal(lyrics.tr, '[00:01]独立译文');
  assert.equal((await get('offline-playlists')).status, 403);
  await api.lanStreamSetOffline(true);
  const options = await api.lanStreamSetTransfer({ rateMiB: 4, sharePlaylists: true });
  assert.equal(options.rateMiB, 4);
  const { playlists } = await (await get('offline-playlists')).json();
  assert.equal(playlists[0].count, 1);
  const list = await (await get('offline-playlists/' + playlists[0].id)).json();
  assert.equal(list.items[0].id, items[0].id);
  await api.lanStreamSetOffline(false);
  assert.equal((await get('offline-playlists/' + playlists[0].id)).status, 403);
  const command = await get('remote/command', { method: 'POST',
    body: JSON.stringify({ command: 'playTrackId', trackId: items[0].id }) });
  assert.equal((await command.json()).state.playing, true);
  assert.equal((await get('collection/sync', { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await get('stats/sync', { method: 'POST', body: '{}' })).status, 404);
  assert.notEqual((await api.lanStreamRegenerate()).pairUrl, status.pairUrl);
  assert.equal((await get('library')).status, 403);
  await api.lanStreamStop();
  assert.equal((await api.lanStreamStatus()).running, false);
  const sync = await api.lanStreamStart({ host: '127.0.0.1', allowStats: true, allowCollection: true });
  const paired = new URL(sync.pairUrl);
  const exchange = value => fetch(paired.origin + '/api/collection/sync', {
    method: 'POST', headers: { Authorization: 'Bearer ' + paired.searchParams.get('token') }, body: JSON.stringify(value)
  });
  assert.equal((await exchange({})).status, 400);
  const packet = { version: 1, favorites: [{ id: file }, { id: 'ne:123', title: '测试', coverUrl: 'https://example.org/private' }],
    playlists: [], played: ['ne:123', file, 'ne:123'], offsets: { [file]: 1, 'ne:123': -2, 'ne:124': 500 } };
  const result = (await (await exchange(packet)).json()).collection;
  assert.deepEqual(result.played, ['ne:123']);
  assert.deepEqual(result.offsets, { 'ne:123': -2 });
  assert.equal(result.favorites.length, 1);
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.deepEqual((await (await exchange(result)).json()).collection, result);
  const event = { id: 'win1', trackKey: 'ne:11', title: '测试', playedAt: 1734700800000,
    source: 'netease', device: 'windows', listenedSec: 61, durationSec: 90 };
  await stats.recordEvent(event);
  const incoming = { ...event, id: 'and1', device: 'android', trackKey: 'ne:12', listenedSec: 40 };
  const send = payload => fetch(paired.origin + '/api/stats/sync', {
    method: 'POST', headers: { Authorization: 'Bearer ' + paired.searchParams.get('token') },
    body: JSON.stringify(payload)
  });
  assert.equal((await send({ version: 2, events: [] })).status, 400);
  for (let i = 0; i < 2; i++) {
    const reply = await (await send({ version: 1, events: [incoming] })).json();
    assert.equal(reply.stats.events.reduce((n, e) => n + e.listenedSec, 0), 101);
    assert.deepEqual(reply.stats, stats.readStatsStore());
  }
});

// 只注入合成元数据，不依赖账号和外部站点。
function radioContext(extra = {}, localStorage) {
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { style: {}, showModal() { this.open = true; }, close() { this.open = false; } });
    return elements.get(id);
  };
  const noop = () => {};
  const original = [{ id: '原队列' }];
  const S = { settings: { playlist: original, radioEnabled: true, radioSource: 'net', playMode: 'shuffle',
    playPos: { id: original[0].id, t: 17 } }, tracks: [], q: [], i: -1, favSet: new Set() };
  const calls = [];
  const window = { api: extra, localStorage, NckikCore: { radio: require('../core/radio') } };
  const context = createContext({
    resolvePlaybackInfo: extra.resolvePlaybackInfo || (async () => ({ ok: true })),
    isTrialPlayback: require('../core/queue').isTrialPlayback,
    window, $, S, setTimeout, clearTimeout, switchingStream: false, document: { body: { classList: { toggle: noop } } },
    sourceOf: id => id.startsWith('ne:') ? 'netease' : 'local', loadListeningStats: async () => {},
    statsUi: { hiddenSources: new Set(), hiddenTracks: new Set() }, currentStatsStore: () => ({ events: [] }),
    favoriteId: id => id, esc: s => s, plItems: () => S.settings.playlist,
    curTrack: () => S.q[S.i], queueIndexOf: id => S.q.findIndex(t => t.id === id),
    plCommitOrder: items => { S.settings.playlist = items; },
    plToItem: t => ({ ...t, id: t.path || t.id }), syncModeBtn: noop, plSave: noop, renderPl: noop,
    clearGaplessQueue: noop, restorePos: () => calls.push('恢复'), saveSettings: noop,
    rebuildQueue: () => { S.q = S.settings.playlist; },
    playAt: (i, opts) => { S.i = i; calls.push([S.q[i].id, opts?.seekTo]); }, toast: noop
  });
  runInContext(fs.readFileSync(new URL('../renderer/modules/personal-music.js', import.meta.url), 'utf8'), context);
  const app = window.PersonalMusic;
  app.bind();
  return { app, S, $, calls };
}

test('专辑区分同名版本，按音轨排序，整张入队可重复点击', async () => {
  const { app, S, $ } = radioContext();
  const seed = { path: 'b', title: '第二首', artist: '甲', album: '海', trackNumber: '2/10', year: 2024, duration: 60 };
  S.tracks = [seed, { ...seed, path: 'a', trackNumber: '1', title: '第一首' },
    { ...seed, path: 'c', artist: '乙' }, { ...seed, path: 'd', year: 2010 }, { ...seed, path: 'e', isTrial: true }];
  await app.showAlbum(seed);
  assert.equal($('#artistCategory').textContent, '甲 · 2024 · 2 首 · 2 分 0 秒');
  $('#albumEnqueue').onclick();
  $('#albumEnqueue').onclick();
  assert.deepEqual(Array.from(S.settings.playlist, t => t.id), ['原队列', 'a', 'b']);
});

test('电台偏好切换保留探索比例，当前歌手的反馈可撤销', async () => {
  const { app, S, $ } = radioContext({ neDaily: async () => ({ tracks: [{ path: 'ne:13', artist: '甲' }] }) });
  $('#radioDiscovery').onchange({ target: { value: '80' } });
  $('#radioMode').onchange({ target: { value: 'artist' } });
  assert.equal($('#radioDiscoveryRow').hidden, true);
  $('#radioMode').onchange({ target: { value: 'recommend' } });
  assert.equal($('#radioDiscoveryRow').hidden, false);
  assert.equal(S.settings.radioDiscovery, 80);
  await app.coldStart();
  app.sync();
  assert.equal($('#radioReduce').hidden, false);
  $('#radioReduce').onclick({ stopPropagation() {} });
  assert.equal($('#radioReduce').textContent, '恢复推荐');
  $('#radioReduce').onclick({ stopPropagation() {} });
  assert.equal($('#radioReduce').textContent, '少推荐这位歌手');
  app.replaceQueue();
  assert.equal($('#radioReduce').hidden, true);
});

test('电台重启后排除全部已播曲目，候选耗尽时停止，手动重置后可重听', async () => {
  let ids = JSON.stringify(Array.from({ length: 25 }, (_, i) => 'ne:' + i));
  const storage = { getItem: () => ids, setItem: (_, value) => { ids = value; } };
  const api = { neDaily: async () => ({ tracks: [{ path: 'ne:0' }, { path: 'ne:25' }] }) };
  const first = radioContext(api, storage);
  await first.app.coldStart();
  assert.equal(first.S.q.length, 1);
  assert.equal(first.S.q[0].id, 'ne:25');
  first.S.playing = true;
  first.app.sync();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(first.S.q.length, 1);
  const second = radioContext(api, storage);
  await second.app.coldStart();
  assert.equal(second.calls.length, 0);
  second.$('#radioReset').onclick();
  const third = radioContext(api, storage);
  await third.app.coldStart();
  assert.equal(third.S.q.length, 2);
});

test('电台过滤跨源、试听与重复候选，退出恢复原队列、模式和位置', async () => {
  const { app, S, $, calls } = radioContext({ neDaily: async () => ({ tracks: [
    { path: '本地' }, { path: 'ne:1', isTrial: true }, { path: 'ne:2' }, { path: 'ne:2' }
  ] }) });
  await app.coldStart();
  await app.coldStart();
  assert.equal(S.q.length, 1);
  assert.equal(app.settings().playlist[0].id, '原队列');
  assert.equal(S.settings.playMode, 'seq');
  $('#radioQueue').onclick({ stopPropagation() {} });
  assert.equal(S.settings.playMode, 'shuffle');
  assert.deepEqual(calls, [['ne:2', undefined], ['原队列', 17]]);
});

test('网易云每日推荐全部已播时用私人 FM 补歌，跳过试听和权限不足的首曲', async () => {
  const seen = [];
  const { app, S } = radioContext({
    neDaily: async () => ({ tracks: [{ path: 'ne:1' }] }),
    neFm: async () => ({ tracks: [1, 2, 3, 4].map(i => ({ path: 'ne:' + i })) }),
    resolvePlaybackInfo: async t => {
      seen.push(t.path);
      if (seen.length === 1) return { ok: true, freeTrial: true };
      if (seen.length === 2) return { ok: false, error: { code: 'NE_UNAVAILABLE', message: '当前账号没有播放权限' } };
      return { ok: true };
    }
  }, { getItem: () => '["ne:1"]' });
  await app.coldStart();
  assert.equal(new Set(seen).size, 3);
  assert.ok(!seen.includes('ne:1'));
  assert.deepEqual(Array.from(S.q, t => t.id), [seen[2]]);
});

test('网易云启动先播仅剩的推荐，后台从同源歌单补齐，排除队列和已播记录', async () => {
  const { app, S } = radioContext({
    neDaily: async () => ({ tracks: [1,2].map(i => ({ path: 'ne:' + i })) }),
    neFm: async () => ({ tracks: [{ path: 'ne:2' }] }),
    neHome: async () => ({ mine: { list: [{ id: 8 }], subscribed: 3 }, picked: { list: [{ id: 9 }] } }),
    nePlaylist: async id => ({ tracks: Array.from({ length: 10 }, (_, i) => ({ path: 'ne:' + (10 * (id - 8) + i + 1) })) })
  }, { getItem: () => '["ne:1"]', setItem() {} });
  await app.coldStart();
  assert.equal(S.q[0].id, 'ne:2');
  S.playing = true;
  app.sync();
  await new Promise(resolve => setImmediate(resolve));
  const ids = S.settings.playlist.map(t => t.id);
  assert.equal(ids.length, 19);
  assert.equal(new Set(ids).size, 19);
  assert.ok(!ids.includes('ne:1'));
});

test('整批日推受限仍能转入私人 FM，不把试听或受限歌曲记为已播', async () => {
  const { app, S } = radioContext({
    neDaily: async () => ({ tracks: Array.from({ length: 18 }, (_, i) => ({ path: 'ne:' + (i + 1) })) }),
    neFm: async () => ({ tracks: [{ path: 'ne:100' }] }),
    resolvePlaybackInfo: async t => t.path === 'ne:100' ? { ok: true } : { ok: false, error: { code: 'NE_UNAVAILABLE' } }
  });
  await app.coldStart();
  assert.equal(S.q[0].id, 'ne:100');
  assert.equal(S.q.length, 1);
});

test('电台后续自动曲目受限时移出队列，手动插入、网络错误不会误删', async () => {
  const { app, S } = radioContext({
    neDaily: async () => ({ tracks: [1,2,3,4].map(i => ({ path: 'ne:' + i })) })
  });
  await app.coldStart();
  const track = S.q[1];
  assert.equal(app.skipRestricted(1, track, { error: { code: 'PLAY_TIMEOUT' } }), false);
  assert.equal(app.skipRestricted(1, track, { error: { code: 'NE_UNAVAILABLE' } }), true);
  assert.ok(!S.settings.playlist.some(t => t.id === track.id));
  const manual = S.settings.playlist[1];
  app.manualItem(manual.id);
  assert.equal(app.skipRestricted(1, manual, { ok: false, error: { code: 'NE_UNAVAILABLE' } }), false);
});

test('网易云首曲预检时取消，不替换原队列也不发起补歌', async () => {
  const started = Promise.withResolvers(), result = Promise.withResolvers();
  let refill = false;
  const { app, S, calls } = radioContext({
    neDaily: async () => ({ tracks: [{ path: 'ne:3' }] }),
    neFm: async () => { refill = true; },
    resolvePlaybackInfo: () => { started.resolve(); return result.promise; }
  });
  const boot = app.coldStart();
  await started.promise;
  app.cancelStart();
  result.resolve({ ok: true });
  await boot;
  assert.equal(refill, false);
  assert.equal(S.settings.playlist[0].id, '原队列');
  assert.deepEqual(calls, []);
});

test('选曲完成前暂停、切歌、退出账号或关闭开关均使结果失效', async () => {
  for (const action of ['暂停','下一首','退出账号','关闭']) {
    let resolve;
    const result = new Promise(done => { resolve = done; });
    const { app, $, calls } = radioContext({ neDaily: () => result });
    const job = app.coldStart();
    await Promise.resolve();
    await Promise.resolve();
    if (action === '关闭') $('#radioEnabled').onchange({ target: { checked: false } });
    else if (action === '退出账号') app.accountChanged();
    else if (action === '下一首') app.manual(1);
    else app.cancelStart();
    resolve({ tracks: [{ path: 'ne:5' }] });
    await job;
    assert.equal(app.active, false);
    assert.deepEqual(calls, []);
  }
});

test('旧歌手请求迟到不覆盖新歌手，热门歌曲沿用音源顺序', async () => {
  let finish;
  const old = new Promise(done => { finish = done; });
  const { app, $, calls } = radioContext({ neArtist: id => id === 1 ? old : Promise.resolve({
    tracks: [{ path: 'ne:9', title: '乙曲' }, { path: 'ne:8', title: '甲曲' }]
  }) });
  const open = id => app.showArtist({ path: 'ne:' + id, artist: '同名', performers: [{ id, name: '同名' }] });
  const first = open(1);
  await open(2);
  finish({ tracks: [{ path: 'ne:1', title: '旧曲' }] });
  await first;
  assert.equal($('#artistCategory').textContent, '热门歌曲');
  assert.match($('#artistSongs').innerHTML, /乙曲.*甲曲/);
  assert.doesNotMatch($('#artistSongs').innerHTML, /旧曲/);
  assert.deepEqual(calls, []);
});

test('电台合并不同编号的同一首歌，保留现场版，网络超时只重试一次',async () => {
  let attempts = 0;
  const {app,S} = radioContext({
    neDaily:async () => ({tracks:[
      {path:'ne:1',artist:'甲',title:'曲目'},
      {path:'ne:2',artist:' 甲 ',title:'曲目'},
      {path:'ne:3',artist:'甲',title:'曲目 (Live)'}
    ]}),
    resolvePlaybackInfo:async () => ++attempts === 1 ? {ok:false,error:{code:'PLAY_TIMEOUT'}} : {ok:true}
  });
  await app.coldStart();
  assert.equal(attempts,2);
  assert.equal(S.q.length,2);
  assert.equal(new Set(S.q.map(t=>t.title)).size,2);
});

test('日推为空时只从选定音源补入收藏，手动加入的歌曲保留用户的换源选择',async () => {
  const {app,S} = radioContext({neDaily: async () => ({tracks:[]})});
  S.favorites = [{id:'ne:31',artist:'甲',title:'收藏'}, {id:'local:2',artist:'乙',title:'其他音源'}];
  await app.coldStart();
  assert.equal(S.q.length,1);
  assert.equal(S.q[0].id,'ne:31');
  assert.equal(app.automatic('ne:31'),true);
  assert.equal(app.automatic('local:2'),false);
  app.manualItem('ne:31');
  assert.equal(app.automatic('ne:31'),false);
});

test('取消电台选曲后不再发送超时重试请求', async () => {
  let attempts = 0;
  const started = Promise.withResolvers();
  const { app, calls } = radioContext({
    neDaily: async () => ({ tracks: [{ path: 'ne:7' }] }),
    resolvePlaybackInfo: async () => {
      attempts++;
      started.resolve();
      return { ok:false, error:{code:'PLAY_TIMEOUT'} };
    }
  });
  const boot = app.coldStart();
  await started.promise;
  await new Promise(resolve => setImmediate(resolve));
  app.cancelStart();
  await boot;
  assert.equal(attempts, 1);
  assert.deepEqual(calls, []);
});
