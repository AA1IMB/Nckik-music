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

test('迷你进度条校验分轨偏移、不可定位区间、换曲及拖动手势', () => {
  const source = fs.readFileSync(new URL('../renderer/p2.js', import.meta.url), 'utf8');
  const bar = { classList: { add() {}, remove() {} }, getBoundingClientRect: () => ({ left: 0, width: 200 }) };
  const tip = { style: {}, offsetWidth: 50 };
  const seeks = [];
  const ctx = createContext({
    el: id => id === '#miniSeek' ? bar : tip, P2: { mini: true }, loadSeq: 1,
    S: {}, window: { addEventListener() {}, api: {} }, switchingStream: false,
    audio: { readyState: 2, seekable: { length: 1, start: () => 100, end: () => 150 } },
    sharedCue: { start: 100 }, heldPosition: () => null,
    pbDuration: () => 100, pbSeek: value => seeks.push(value), fmt: String,
    clamp: (n, lo, hi) => Math.min(hi, Math.max(lo, n)),
  });
  runInContext(source.slice(source.indexOf('  const miniSeek ='), source.indexOf('  function applyMiniState(')), ctx);
  ctx.bindMiniSeek();
  const e = { button: 0, pointerId: 1, clientX: 60, clientY: 2 };
  bar.onpointermove(e);
  assert.equal(tip.textContent, '30');
  bar.onpointerdown(e);
  bar.onpointermove({ ...e, clientX: 85 });
  bar.onpointerup(e);
  bar.onpointerdown(e);
  ctx.loadSeq++;
  bar.onpointerup(e);
  assert.deepEqual(seeks, []);
  bar.onpointerdown(e);
  bar.onpointerup(e);
  assert.deepEqual(seeks, [30]);
  assert.equal(ctx.miniTarget(150, 200), null);
  ctx.S.excl = { active: true };
  assert.equal(ctx.miniTarget(150, 200), null);
  ctx.window.api.exclSeek = () => {};
  assert.equal(ctx.miniTarget(150, 200), 75);
  ctx.pbDuration = () => Infinity;
  assert.equal(ctx.miniTarget(150, 200), null);
});

test('全屏闲置时按实际控件高度居中，拖动、菜单、暂停和退出均恢复', () => {
  const code = fs.readFileSync(new URL('../renderer/modules/settings-shell.js', import.meta.url), 'utf8');
  let tick, blocked = false, offset, now = 0, timers = 0;
  const classes = new Set();
  const ctx = createContext({
    S: { playing: true, seekDrag: false },
    performance: { now: () => now },
    setTimeout(fn, ms) { timers++; tick = () => { now += ms; fn(); }; return 1; },
    clearTimeout() { tick = null; },
    document: {
      querySelector: () => blocked,
      body: {
        classList: { contains: name => classes.has(name), add: name => classes.add(name), remove: name => classes.delete(name) },
        style: { setProperty: (_, value) => { offset = value; } },
      },
    },
    $: () => ({ getBoundingClientRect: () => ({ height: 157 }) }),
  });
  runInContext(code.slice(code.indexOf('let isFs ='), code.indexOf('function applyFs(')), ctx);
  runInContext('isFs = true; resetFullscreenIdle()', ctx);
  const first = tick;
  for (now = 1; now <= 500; now++) ctx.resetFullscreenIdle();
  assert.equal(timers, 1);
  now = 0;
  first();
  assert.equal(classes.size, 0);
  assert.equal(timers, 2);
  ctx.S.seekDrag = true;
  tick();
  assert.equal(classes.size, 0);
  assert.equal(now, 10500);
  ctx.S.seekDrag = false;
  blocked = true;
  tick();
  assert.equal(classes.size, 0);
  blocked = false;
  tick();
  assert.ok(classes.has('fs-idle'));
  assert.equal(offset, '78.5px');
  ctx.S.playing = false;
  ctx.resetFullscreenIdle();
  assert.equal(classes.size, 0);
  assert.equal(tick, null);
  runInContext('S.playing = true; isFs = false; resetFullscreenIdle()', ctx);
  assert.equal(tick, null);
});

test('冷启动等待加载时系统暂停会取消待播放请求，空曲库不覆盖断点', () => {
  const code = fs.readFileSync(new URL('../renderer/modules/playback-engine.js', import.meta.url), 'utf8');
  const env = createContext({
    S: { q: [], settings: { playPos: { id: 'local', t: 83 } }, playing: false },
    window: {}, loadSeq: 7, switchingStream: true, startupResume: { seq: 7, autoplay: true },
    clearPendingQueue() {}, audio: { pause() {} }
  });
  runInContext(code.slice(code.indexOf('function pausePlayback()'), code.indexOf('function togglePlay()')) +
    code.slice(code.indexOf('function persistPos('), code.indexOf('function seek(delta)')), env);
  runInContext('pausePlayback()', env);
  assert.equal(env.startupResume.autoplay, false);
  assert.equal(env.loadSeq, 8);
  assert.equal(env.switchingStream, false);
  runInContext('startupResume = null; restorePos(true); persistPos(true)', env);
  assert.equal(env.S.settings.playPos.t, 83);
});

test('同步预览只有一张长歌单时也能搜索，两列分别定位，筛选时不发送选择', async () => {
  const element = tag => ({
    tag, children: [], dataset: {}, scrollTop: 0, value: '',
    append(...nodes) {
      for (const el of nodes) {
        el.parentElement = this;
        el.offsetTop = this.children.length * 20;
        this.children.push(el);
      }
    },
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
    after(el) { this.parentElement.append(el); },
    setAttribute() {}, scrollIntoView() {}, focus() {},
    querySelectorAll(selector) {
      return this.children.flatMap(el => [
        ...(selector === el.tag || selector === '.' + el.className ? [el] : []),
        ...el.querySelectorAll(selector)
      ]);
    }
  });
  const tracks = Array.from({ length: 2000 }, (_, i) => ({ id: 'ne:' + i, title: '曲目' + i }));
  const rows = [{ key: 'p|mix', kind: 'conflict', pick: 'skip',
    pc: { name: '通勤', tracks }, phone: { name: '通勤', tracks: [...tracks].reverse() } }];
  const panel = element('section'), bar = element('div'), requests = [];
  const ctx = createContext({ $: () => panel, document: { createElement: element } });
  runInContext(fs.readFileSync(new URL('../renderer/modules/collection-review.js', import.meta.url), 'utf8'), ctx);
  const review = ctx.createCollectionReview({ lanStreamReview: async ({ action }) => {
    requests.push(action);
    return { rows };
  } });
  review.actions({ id: 'test', collection: true, sync: { ticket: 'one', count: 1 } }, bar);
  await bar.children.find(el => el.textContent.startsWith('查看变更')).onclick();
  const [input] = panel.querySelectorAll('input');
  input.value = '曲目1899';
  input.oninput();
  const [item] = panel.querySelectorAll('details');
  item.open = true;
  item.ontoggle();
  assert.deepEqual(panel.querySelectorAll('ol').map(n => n.scrollTop), [1899 * 20, 100 * 20]);
  await panel.querySelectorAll('button').find(b => b.textContent === '返回全部变更').onclick();
  assert.equal(input.value, '');
  assert.deepEqual(requests, ['view']);
});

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

test('多屏缩放和拔屏后保留原位置，越界时收拢主窗、迷你窗并释放监听', async () => {
  const { fitToWorkArea, watchWindow } = require('../main/window-recovery');
  const { EventEmitter } = require('node:events');
  const wa = { x: -1600, y: -80, width: 1600, height: 860 };
  const normal = { x: -1400, y: -24, width: 1000, height: 660 };
  assert.deepEqual(fitToWorkArea(normal, wa), normal);
  assert.deepEqual(fitToWorkArea({ x: 2800, y: 1200, width: 1700, height: 1000 }, wa), wa);
  const mini = { x: 100, y: 900, width: 384, height: 116 };
  const adjusted = { x: -384, y: 664, width: 384, height: 116 };
  assert.deepEqual(fitToWorkArea(mini, wa, true), adjusted);
  const events = [], moves = [];
  const screen = Object.assign(new EventEmitter(), { getDisplayMatching: () => ({ workArea: wa }) });
  const powerMonitor = new EventEmitter();
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, isMinimized: () => false,
    isMaximized: () => false, isFullScreen: () => false, getBounds: () => mini, setBounds: next => moves.push(next) });
  watchWindow({ win, screen, powerMonitor, mini: () => true, send: (_, data) => events.push(data.power) });
  powerMonitor.emit('suspend');
  powerMonitor.emit('resume');
  screen.emit('display-metrics-changed');
  screen.emit('display-removed');
  await new Promise(resolve => setTimeout(resolve, 210));
  assert.deepEqual(events, ['suspend', 'resume']);
  assert.deepEqual(moves, [adjusted]);
  win.emit('closed');
  assert.equal(screen.listenerCount('display-removed') + powerMonitor.listenerCount('resume'), 0);
});

test('独占唤醒只用原端点，忽略重复唤醒、换歌、拖动和等待期间的设备切换', async () => {
  for (const name of ['lyrics', 'queue', 'solar', 'cue', 'palette', 'theme', 'replaygain']) require('../core/' + name);
  let devices, polls = 0, change = () => {};
  const actions = [], notices = [];
  const ctx = createContext({
    window: { NckikCore: globalThis.NckikCore, api: { exclStop: async () => {}, exclDevices: async () => {
      polls++;
      change();
      return { ok: true, devices };
    } } },
    Audio: class { paused = true; currentTime = 0; }, setTimeout: fn => fn(),
    noop: () => {}, notify: text => notices.push(text), actions, performance,
    document: { querySelector: () => null, querySelectorAll: () => [] }
  });
  const run = code => runInContext(code, ctx);
  for (const name of ['state', 'playback-engine']) {
    run(fs.readFileSync(new URL('../renderer/modules/' + name + '.js', import.meta.url), 'utf8'));
  }
  run(`toast = notify; syncClock = syncPlayIcon = stopFrame = renderFrameOnce = persistPos = sampleCurrentPlaybackHistory = noop;
    playAt = (index, options) => actions.push([index, options.seekTo, options.resumeOutput.id]);`);
  async function suspend(playing = true) {
    polls = 0;
    change = () => {};
    run(`S.q = [{id:'one'}, {id:'two'}]; S.i = 0; S.settings = {usbExclusive: true, exclusiveDeviceId: 'a'};
      Object.assign(S.excl, {active:true, playing: ${playing}, info:{deviceId:'a'}, pos:45, dur:250});
      S.playing = ${playing};`);
    await run('handleExclusivePower("suspend")');
    assert.equal(run('pbTime()'), 45);
    assert.equal(run('pbDuration()'), 250);
    assert.equal(run('S.playing || S.excl.active'), false);
  }
  const resume = () => run('handleExclusivePower("resume")');
  devices = [{ id: 'b', isDefault: true }];
  await suspend();
  await resume();
  assert.equal(polls, 4);
  assert.equal(notices.length, 1);
  await suspend(false);
  devices = [{ id: 'a' }];
  await resume();
  assert.equal(polls, 0);
  await suspend();
  change = () => run('S.i = 1');
  await resume();
  await suspend();
  change = () => run('S.settings.exclusiveDeviceId = "b"');
  await resume();
  await suspend();
  run('pbSeek(80)');
  await resume();
  assert.equal(run('pbTime()'), 80);
  assert.equal(actions.length, 0);
  await suspend();
  devices = [];
  change = () => { if (polls === 2) devices = [{ id: 'a' }]; };
  await Promise.all([resume(), resume()]);
  assert.deepEqual(actions.map(row => Array.from(row)), [[0, 45, 'a']]);
});

test('私有曲目进入统一队列，局域网遥控和接力仅分享可传输曲目', async () => {
  for (const name of ['lyrics', 'queue', 'solar', 'cue', 'palette', 'theme', 'replaygain']) require('../core/' + name);
  const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
  assert.deepEqual([...html.matchAll(/src="modules\/(.+?)\.js"/g)].map(m => m[1]), [
    'state', 'theme-rhythm', 'lyrics-stage', 'library-view', 'playlists', 'online-sources',
    'playback-engine', 'stats-view', 'settings-shell', 'collection-review', 'settings-tools', 'practice', 'health', 'favorite-albums', 'personal-music', 'multi-search'
  ]);
  assert.deepEqual([...html.matchAll(/data-sec="(\w+)"/g)].map(m => m[1]),
    ['secTheme', 'secPlay', 'secAudio', 'secLyrics', 'secLibrary', 'secAcc', 'secLink', 'secCache', 'secAbout']);
  assert.deepEqual([...html.matchAll(/data-s="(\w+)"/g)].map(m => m[1]), ['local', 'net', 'bil', 'qqapp', 'kugou']);
  const noop = () => {};
  const targets = [];
  const ctx = createContext({
    window: { NckikCore: globalThis.NckikCore, api: { exclLoad: noop } },
    Audio: class { currentTime = 7; }, noop, targets, performance,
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
  let registerLanStreamIpc, createStatsIpc, syncSession;
  try {
    Module._load = (name, ...args) => {
      if (name === 'electron') return { ipcMain: { on: listen, handle: listen } };
      if (name === './lan-stream') return {
        createLanStreamServer: opts => {
          syncSession = opts.collectionSession;
          return createLanStreamServer({ ...opts, allowLoopback: true });
        }
      };
      return load.call(Module, name, ...args);
    };
    ({ registerLanStreamIpc } = require('../main/lan-stream-ipc'));
    ({ createStatsIpc } = require('../main/stats-ipc'));
  } finally { Module._load = load; }
  const stats = createStatsIpc({ paths: { statsPath: path.join(dir, 'stats.json') } });
  const system = { commitCollection: ({ next }) => { localCollection = next; writes++; } };
  const listsPath = path.join(dir, 'lists.json');
  const bridge = registerLanStreamIpc({ paths: { userDir: dir, userListsPath: listsPath }, system, stats, appVersion: '2.2.0', win: { webContents: sender } });
  t.after(bridge.stop);
  let playing = false;
  let localCollection = { favorites: [], playlists: [], offsets: {}, bindings: {}, played: [], disliked: [] };
  let allowed = true, revokeAtWrite = true, writes = 0;
  function tryWrite(payload, source = sender) {
    const replies = [];
    const event = { sender: source, set returnValue(value) { replies.push(value); } };
    handlers.get('lists:commit-collection')(event, payload);
    assert.equal(replies.length, 1);
    return replies[0];
  }
  api.onLanStreamCommand((action, payload) => {
    if (action === 'collectionRead') return localCollection;
    if (action === 'collectionWrite') {
      assert.equal(tryWrite(payload, {}), 'denied');
      if (revokeAtWrite) allowed = false;
      const result = tryWrite(payload);
      assert.equal(tryWrite(payload), 'denied');
      return result === true ? 'ok' : result;
    }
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
  // 旧客户端继续发送完整历史，清空端仅接收新记录，不将本机保护信息发给对方。
  const cleared = await stats.clearStats();
  const fresh = { ...incoming, id: 'android_after_clear', playedAt: cleared.updatedAt + 1000 };
  for (let i = 0; i < 2; i++) {
    const reply = await (await send({ version: 1, events: [incoming, event, fresh] })).json();
    assert.deepEqual(reply.stats.events.map(row => row.id), [fresh.id]);
    assert.equal('clearedAt' in reply.stats || 'review' in reply.stats, false);
    assert.deepEqual(reply.stats, stats.readStatsStore());
  }
  // 在已通过校验的请求到达渲染进程后撤销授权，最后一次同步写盘仍必须拒绝。
  const request = (op, extra) => syncSession.exchange('device', { version: 2, op, ...extra },
    { valid: () => allowed, paths: new Map(), lists: false });
  const start = { changes: { 'o|ne:1': 1.5 }, scope: ['lyrics'], revision: '', blocked: [], deleted: [] };
  const { ticket } = await request('preview', start);
  await assert.rejects(request('commit', { ticket, choices: {} }), e => e.syncCode === 'denied');
  assert.equal(writes, 0);
  allowed = true;
  revokeAtWrite = false;
  await request('resume', { ticket });
  assert.equal(writes, 1);
  assert.equal(localCollection.offsets['ne:1'], 1.5);
  await request('ack', { ticket });
  const storage = require('../storage');
  fs.writeFileSync(listsPath, '{}');
  storage.readJSON(listsPath, null, require('../main/collection-delta').listsIntact);
  await assert.rejects(request('preview', start), e => e.syncCode === 'damaged');
  assert.equal(writes, 1);
  storage.markRestored([listsPath]);
  assert.equal((await request('preview', { ...start, revision: ticket, changes: {} })).rows.length, 0);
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
  const window = { api: extra, localStorage, NckikCore: { radio: require('../core/radio'), playlistCodec: require('../core/playlist-codec') } };
  const context = createContext({
    resolvePlaybackInfo: extra.resolvePlaybackInfo || (async () => ({ ok: true })),
    isTrialPlayback: require('../core/queue').isTrialPlayback,
    window, $, S, setTimeout, clearTimeout, switchingStream: false, document: { body: { classList: { toggle: noop } } },
    NckikCore: window.NckikCore, backupState: {}, userListsSnapshot: () => ({}), pbTime: () => 31,
    installUserLists: noop, refreshUserLists: noop, syncFavoriteButtons: noop,
    sourceOf: id => id.startsWith('ne:') ? 'netease' : 'local', loadListeningStats: async () => {},
    statsUi: { hiddenSources: new Set(), hiddenTracks: new Set() }, currentStatsStore: () => ({ events: [] }),
    favoriteId: id => id, esc: s => s, plItems: () => S.settings.playlist,
    curTrack: () => S.q[S.i], queueIndexOf: id => S.q.findIndex(t => t.id === id),
    plCommitOrder: items => { S.settings.playlist = S.q = items; },
    plToItem: t => ({ ...t, id: t.path || t.id }), syncModeBtn: noop, plSave: noop, renderPl: noop,
    clearGaplessQueue: noop, restorePos: autoplay => calls.push(autoplay ? '续听' : '恢复'), saveSettings: noop,
    rebuildQueue: () => { S.q = S.settings.playlist; },
    playAt: (i, opts) => { S.i = i; calls.push([S.q[i].id, opts?.seekTo]); }, toast: noop
  });
  runInContext(fs.readFileSync(new URL('../renderer/modules/personal-music.js', import.meta.url), 'utf8'), context);
  const app = window.PersonalMusic;
  app.bind();
  return { app, S, $, calls, window };
}

test('本地专辑先显示列表，核查后才可入队，旧核查不能覆盖新专辑', async () => {
  const { app, S, $, window } = radioContext();
  const first = { path:'a', title:'甲', album:'海', artist:'云' }, second = { ...first, path:'b', title:'乙' };
  S.tracks = [first, second];
  $('#albumMenu').replaceChildren = () => {};
  let finish, menus = 0;
  window.FavoriteAlbums = {
    menu() { menus++; },
    checkFiles: () => new Promise(resolve => { finish = resolve; })
  };
  await app.showAlbum(first);
  assert.match($('#artistSongs').innerHTML, /甲.*乙/);
  assert.equal(menus, 1);
  $('#albumEnqueue').onclick();
  assert.equal(S.settings.playlist.length, 1);
  finish([{ ...first, disabled:true, missing:true }, second]);
  await new Promise(setImmediate);
  assert.match($('#albumStatus').textContent, /可播放 1 首（跳过 1 首不可播）/);
  assert.match($('#artistSongs').innerHTML, /不可播放/);
  assert.equal(menus, 1);
  $('#albumEnqueue').onclick();
  assert.deepEqual(Array.from(S.settings.playlist, t => t.id), ['原队列', 'b']);
  await app.showAlbum(first);
  const stale = finish;
  await app.showAlbum(second);
  finish(S.tracks);
  await new Promise(setImmediate);
  stale([{ ...first, missing:true }]);
  await new Promise(setImmediate);
  assert.equal($('#artistPlay').inert, false);
  assert.match($('#albumStatus').textContent, /可播放 2 首/);
  window.FavoriteAlbums.checkFiles = async () => { throw Error('读取失败'); };
  await app.showAlbum(first);
  await new Promise(setImmediate);
  assert.equal($('#artistPlay').hidden, true);
  assert.match($('#albumStatus').textContent, /2 首不可播放/);
});

test('独立启动开关默认续听，关闭时静默恢复且手动电台仍可用', async () => {
  for (const enabled of [false, true]) {
    const { app, S, $, calls } = radioContext();
    S.settings.radioEnabled = false;
    $('#startupAutoplay').onchange({ target: { checked: enabled } });
    assert.equal($('#startupTarget').value, 'resume');
    assert.equal($('#startupTargetRow').hidden, !enabled);
    assert.equal($('#radioQueue').hidden, false);
    assert.deepEqual(calls, []);
    const h = radioContext();
    h.S.settings.radioEnabled = false;
    h.S.settings.startupAutoplay = enabled;
    await h.app.coldStart();
    await h.app.coldStart();
    assert.deepEqual(h.calls, [enabled ? '续听' : '恢复']);
  }
  const old = radioContext();
  assert.equal(old.$('#startupAutoplay').checked, true);
  assert.equal(old.$('#startupTarget').value, 'radio');
  old.S.settings.startupAutoplay = false;
  await old.app.coldStart();
  assert.deepEqual(old.calls, ['恢复']);
});

test('专辑区分同名版本，按音轨排序，整张入队可重复点击', async () => {
  const { app, S, $ } = radioContext();
  const seed = { path: 'b', title: '第二首', artist: '甲', album: '海', trackNumber: '2/10', year: 2024, duration: 60 };
  S.tracks = [seed, { ...seed, path: 'a', trackNumber: '1', title: '第一首' },
    { ...seed, path: 'c', artist: '乙' }, { ...seed, path: 'd', year: 2010 }, { ...seed, path: 'e', isTrial: true }];
  await app.showAlbum(seed);
  assert.equal($('#artistCategory').textContent, '甲 · 2024 · 已找到 3 首 · 2分0秒');
  assert.match($('#albumStatus').textContent, /1 首不可播放/);
  assert.equal($('#artistPlay').textContent, '播放 2 首');
  $('#albumEnqueue').onclick();
  $('#albumEnqueue').onclick();
  assert.deepEqual(Array.from(S.settings.playlist, t => t.id), ['原队列', 'a', 'b']);
});

test('按专辑编号取双碟曲序，重试不丢失已载入项，重复位置独立入队', async () => {
  const fixture = JSON.parse(fs.readFileSync(new URL('../core/fixtures/album-294.json', import.meta.url)));
  const ne = require('../netease').createNeteaseApi({ fetch: async url => {
    assert.equal(new URL(url).pathname, '/api/v1/album/27');
    return Response.json(fixture);
  } });
  let attempt = 0;
  const { app, $, S, calls } = radioContext({
    neSongs: async () => ({ tracks: [{ path: 'ne:11', albumId: 27 }] }),
    neAlbum: async id => {
      if (++attempt === 2) throw new Error('断线');
      return { ok: true, ...await ne.albumDetail(id) };
    }
  });
  await app.showAlbum({ path: 'ne:11', artist: '甲', album: '海' });
  assert.equal($('#artistCategory').textContent, '群星 · 2024-01-01 · 已载入 5 / 6 首 · 4分0秒');
  assert.match($('#albumStatus').textContent, /1 首不可播放/);
  const html = $('#artistSongs').innerHTML;
  assert.match(html, /第 1 碟.*序曲.*暂缺.*第 2 碟.*潮汐.*再会.*未编号/);
  assert.doesNotMatch(html, /其他版本/);
  await $('#albumRetry').onclick();
  assert.equal($('#artistSongs').innerHTML, html);
  assert.match($('#albumStatus').textContent, /保留/);
  fixture.songs[5].al.id = 27;
  await $('#albumRetry').onclick();
  assert.equal($('#albumRetry').hidden, true);
  $('#albumEnqueue').onclick();
  $('#albumEnqueue').onclick();
  assert.deepEqual(Array.from(S.settings.playlist, t => t.id), ['原队列','ne:11','ne:15','ne:14','ne:11','ne:13']);
  assert.deepEqual(calls, []);
  delete fixture.album.size;
  await app.showAlbum({ path: 'ne:11', albumId: 27, album: '海' });
  assert.match($('#artistCategory').textContent, /已找到 6 首/);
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
  assert.deepEqual(second.calls, ['恢复']);
  assert.equal(second.app.active, false);
  assert.equal(second.S.settings.playPos.t, 17);
  second.$('#radioReset').onclick();
  assert.equal(second.$('#radioResetAsk').hidden, false);
  second.$('#radioResetCancel').onclick();
  assert.ok(JSON.parse(ids).includes('ne:25'));
  second.$('#radioReset').onclick();
  second.$('#radioResetConfirm').onclick();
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
    if (action === '关闭') $('#startupAutoplay').onchange({ target: { checked: false } });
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

function queueHarness(mode = 'seq') {
  for (const name of ['lyrics', 'queue', 'solar', 'cue', 'palette', 'theme', 'replaygain']) require('../core/' + name);
  const controls = new Map(), notices = [], positions = [], saves = [], loads = [];
  const element = id => {
    if (!controls.has(id)) controls.set(id, { classList: { toggle() {} } });
    return controls.get(id);
  };
  const ctx = createContext({
    Audio: class { paused = true; currentTime = 37; },
    document: { querySelector: element, querySelectorAll: () => [] },
    window: { NckikCore: globalThis.NckikCore, api: { setPlayPos: pos => positions.push(pos) } },
    noop: () => {}, performance, notify: s => notices.push(s),
    saveSettings: () => saves.push(structuredClone(state.settings)), loads
  });
  const run = code => runInContext(code, ctx);
  for (const name of ['state', 'playlists', 'playback-engine']) {
    run(fs.readFileSync(new URL('../renderer/modules/' + name + '.js', import.meta.url), 'utf8'));
  }
  const state = run('S');
  state.tracks = ['甲', '乙', '丙', '丁'].map(title => ({ path: 'D:/' + title + '.wav', title }));
  state.settings = { playMode: mode, playlist: [0, 1, 0, 2, 0, 3].map((j, i) => ({
    id: state.tracks[j].path, title: state.tracks[j].title, artist: '歌手' + i
  })) };
  run(`toast = notify; syncTaskbarState = syncModeBtn = noop; renderPl = plUpdateTools;
    playAt = (i, opts) => loads.push([i, opts?.seekTo, opts?.autoplay]);
    rebuildLibIndex(); rebuildQueue(); S.i = 2; plBindTools(); plUpdateTools();`);
  const order = () => Array.from(state.q, row => row.item.artist.slice(-1)).join('');
  const click = id => element('#' + id).onclick();
  return { state, run, click, element, order, positions, notices, saves, loads };
}

test('续听优先补齐队列封面，旧队列按同源编号回查历史', () => {
  const { state, run, loads } = queueHarness();
  state.tracks = [{ path:'ne:123', title:'重复标题' }];
  state.settings.playlist = [{ id:'ne:123', coverUrl:'https://example.org/new.jpg' }];
  state.settings.playPos = { id:'ne:123', index:0, t:83 };
  state.history = [{ id:'qq:123', coverUrl:'https://example.org/wrong.jpg' },
    { id:'ne:123', coverUrl:'https://example.org/old.jpg' }];
  run('rebuildLibIndex(); rebuildQueue(); restorePos(false)');
  assert.equal(run('qTrack(0).coverUrl'), 'https://example.org/new.jpg');
  delete state.tracks[0].coverUrl;
  delete state.settings.playlist[0].coverUrl;
  run('rebuildQueue(); restorePos(true)');
  assert.equal(run('qTrack(0).coverUrl'), 'https://example.org/old.jpg');
  assert.deepEqual(Array.from(loads.at(-1)), [0,83,true]);
});

test('多源选定的音源限制在队列重读时保留，普通曲目和非法标志不受影响', () => {
  const { run } = queueHarness();
  const flags = run(`plNormalize([{id:'ne:1',sourceLocked:true},{id:'ne:1'},{id:'qq:2',sourceLocked:'false'}])
    .map(item => item.sourceLocked === true)`);
  assert.deepEqual(Array.from(flags), [true, false, false]);
});

test('队列按行多选和批量排序，重复项、暂停进度、重启定位与撤销均保留', () => {
  const { state, run, click, order, positions, saves, loads } = queueHarness();
  const current = state.q[2].item;
  click('plEdit');
  run('plToggleSelection(plItems()[0], true, false); plToggleSelection(plItems()[1], true, true); plToggleSelection(plItems()[4], true, false)');
  click('plBatchNext');
  assert.equal(order(), '201435');
  assert.equal(state.q[state.i].item, current);
  assert.equal(saves.length, 1);
  assert.equal(positions.at(-1).index, 0);
  assert.equal(positions.at(-1).t, 37);
  assert.equal(loads.length, 0);
  click('plUndo');
  assert.equal(order(), '012345');
  assert.equal(state.q[state.i].item, current);
  assert.equal(positions.at(-1).index, 2);
  run('plReorder(2, 4)');
  assert.equal(order(), '013425');
  assert.equal(state.q[state.i].item, current);
  assert.equal(saves.at(-1).playPos.index, 4);
  run('S.settings.playlist = plNormalize(plItems()); S.i = -1; rebuildQueue(); restorePos()');
  assert.deepEqual(Array.from(loads.at(-1)), [4, 37, false]);
});

test('筛选队列时仅操作可见项，去重优先保留当前行，清空和撤销不重启播放', () => {
  const { state, run, click, element, order, loads } = queueHarness();
  const current = state.q[2].item;
  click('plEdit');
  element('#plSearch').oninput({ target: { value: '甲' } });
  click('plAll');
  assert.equal(element('#plRemoveSelected').textContent, '移除 2 首');
  click('plRemoveSelected');
  assert.equal(order(), '1235');
  assert.equal(state.q[state.i].item, current);
  click('plUndo');
  assert.equal(order(), '012345');
  element('#plSearch').oninput({ target: { value: '' } });
  click('plDedup');
  assert.equal(order(), '1235');
  assert.equal(state.q[state.i].item, current);
  click('plUndo');
  run('plClearAsk(); PL.ask.run()');
  assert.equal(order(), '2');
  click('plUndo');
  assert.equal(order(), '012345');
  assert.equal(state.i, 2);
  assert.equal(loads.length, 0);
});

test('切换顺序播放前先确认，确认过期、用户另改模式和队列变化时不覆盖', () => {
  for (const mode of ['shuffle', 'one']) {
    const { state, run, click, order, notices, element } = queueHarness(mode);
    click('plEdit');
    run('plToggleSelection(plItems()[5], true, false)');
    click('plBatchNext');
    assert.equal(order(), '012345');
    assert.equal(state.settings.playMode, mode);
    run('plToggleSelection(plItems()[4], true, false); PL.ask.run()');
    assert.match(notices.at(-1), /重新选择/);
    assert.equal(order(), '012345');
    click('plBatchNext');
    run('PL.ask.run()');
    assert.equal(order(), '012453');
    assert.equal(state.settings.playMode, 'seq');
    if (mode === 'one') state.settings.playMode = 'shuffle';
    click('plUndo');
    assert.equal(state.settings.playMode, mode === 'one' ? 'shuffle' : mode);
    assert.equal(order(), '012345');
    run('plClearAsk(); S.i = 3; PL.ask.run()');
    assert.match(notices.at(-1), /重新确认/);
    assert.equal(order(), '012345');
    run('plBatchRemove(true); plReorder(1, 2)');
    assert.equal(element('#plUndo').hidden, true);
    click('plUndo');
    assert.match(notices.at(-1), /无法撤销/);
  }
});

test('电台排队后收到手机反馈，仅跳过尚未播放的自动推荐，保留手动指定项和当前曲目', async () => {
  const { app, S } = radioContext({
    neDaily: async () => ({ tracks: Array.from({ length: 6 }, (_, i) => ({
      path: 'ne:' + (i + 1), title: '测试' + i, artist: '测试歌手'
    })) }),
    commitCollection: () => true
  }, { getItem: () => null, setItem() {} });
  S.favorites = []; S.playlists = [];
  await app.coldStart();
  assert.ok(S.q.length >= 4);
  const [current, heard, blocked, manual, ...tail] = S.q;
  app.manualItem(manual.id);
  const expected = app.collectionRead();
  const next = { ...expected, played: [current.id, heard.id, manual.id], disliked: [blocked.id] };
  assert.equal(app.collectionWrite({ expected, next }), 'ok');
  assert.deepEqual(Array.from(S.q, t => t.id), [current.id, manual.id, ...tail.map(t => t.id)]);
  assert.equal(S.i, 0);
  assert.equal(app.automatic(heard.id), false);
  assert.equal(app.automatic(manual.id), false);
  assert.equal(app.collectionWrite({ expected, next }), 'stale');
});

test('手机在首批选曲期间已播过的歌不会进入电脑电台，退出后回到重复曲目的原位置', async () => {
  let app, sent = false;
  const h = radioContext({
    neDaily: async () => ({ tracks: [{ path: 'ne:80' }, { path: 'ne:81' }] }),
    resolvePlaybackInfo: async () => {
      if (!sent) {
        const expected = app.collectionRead();
        sent = true;
        assert.equal(app.collectionWrite({ expected, next: { ...expected, played: ['ne:80'] } }), 'ok');
      }
      return { ok: true };
    }, commitCollection: () => true
  }, { getItem: () => null, setItem() {} });
  app = h.app;
  h.S.favorites = []; h.S.playlists = [];
  h.S.q = h.S.settings.playlist = [{ id: '重复' }, { id: '中间' }, { id: '重复' }];
  h.S.i = 2;
  await app.coldStart();
  assert.equal(sent, true);
  assert.deepEqual(Array.from(h.S.q, t => t.id), ['ne:81']);
  h.$('#radioQueue').onclick({ stopPropagation() {} });
  assert.equal(h.S.i, 2);
  assert.deepEqual(h.calls.at(-1), ['重复', 31]);
});

test('同步歌单在搜索后只移除所选的重复行，过期菜单不会改到另一张歌单', () => {
  const { run, state, element, notices } = queueHarness();
  const same = { id: 'ne:1', title: '相同歌曲' };
  const playlist = { id: 'pl', name: '有重复项', allowRepeats: true,
    tracks: [same, { id: 'ne:2', title: '间奏' }, same, { id: 'ne:3', title: '结尾' }] };
  state.srcMode = 'custom';
  state.playlists = [playlist];
  state.activePlaylistId = 'pl';
  element('#q').value = '相同';
  run(`var esc = String, thumbHTML = noop, trackArt = noop, durationText = noop, itemActions = noop, fillThumbs = noop,
    markCurrent = noop, markedEl = null; saveUserLists = refreshUserLists = bindCustomPlaylistActions = noop;
    renderUserList()`);
  const remove = () => element('#libList').onclick({ target: { closest: selector =>
    selector === '[data-qitem]' ? { dataset: { qitem: 1 } } : selector === '[data-pl-remove]' } });
  remove();
  assert.deepEqual(Array.from(playlist.tracks, t => t.id), ['ne:1', 'ne:2', 'ne:3']);
  remove();
  assert.match(notices.at(-1), /重新选择/);
  assert.equal(playlist.tracks.length, 3);
});

test('独占恢复从枚举到开始播放均可取消，原端点不符、再次休眠或超时不会转为外放', async () => {
  for (const name of ['lyrics', 'queue', 'solar', 'cue', 'palette', 'theme', 'replaygain']) require('../core/' + name);
  const notices = [], loads = [], devices = [], plays = [];
  let pauses = 0, stops = 0, shared = 0;
  const api = {
    exclDevices: () => new Promise(done => devices.push(() => done({ ok: true, devices: [{ id: 'dac' }] }))),
    exclStop: async () => { stops++; return { ok: true }; },
    exclLoad: options => new Promise(done => loads.push({ options, done })),
    exclPlay: () => new Promise(done => plays.push(done)),
    exclPause: async () => { pauses++; return { ok: true }; },
    mediaUrl: async () => { shared++; return ''; }
  };
  const noop = () => {};
  const ctx = createContext({
    window: { NckikCore: globalThis.NckikCore, api }, Audio: class { paused = true; pause() {} removeAttribute() {} },
    performance, noop, notify: msg => notices.push(msg), document: { querySelector: noop, querySelectorAll: () => [] },
    setTimeout: fn => fn(), finishLyricMatch: noop, qualitySourceOf: noop, favoriteId: id => id,
    stopRhythm: noop, paintMeta: noop, markCurrent: noop, renderLyrics: noop, setLyrHint: noop,
    clock: {}, prevPct: 0, prevSec: 0, prevDurSec: 0,
    applyTheme: noop, startFrame: noop, cancelAnimationFrame: noop
  });
  const run = code => runInContext(code, ctx);
  for (const name of ['state', 'playback-engine']) {
    run(fs.readFileSync(new URL('../renderer/modules/' + name + '.js', import.meta.url), 'utf8'));
  }
  run(`toast = notify; syncClock = syncPlayIcon = stopFrame = renderFrameOnce = persistPos = sampleCurrentPlaybackHistory = noop;
    syncPeq = noop; playbackRg = () => ({gain:1}); effectivePeq = nativePeqConfig = noop;
    S.q = [{id:'A.wav', item:{id:'A.wav'}, t:{path:'A.wav', duration:180}}]; S.i = 0;
    S.settings = {volume:0.3, usbExclusive:true, exclusiveDeviceId:'dac', replayGain:'off'};
    S.sourceFallbacks = {};`);
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const suspend = () => run('handleExclusivePower("suspend")');
  const resume = () => run('handleExclusivePower("resume")');
  const start = async () => {
    run(`Object.assign(S.excl, {active:true, playing:true, info:{deviceId:'dac'}, pos:54, dur:180}); S.playing=true;`);
    await suspend();
  };
  const pause = () => run('lanCommand({command:"pause"})');
  const loaded = { ok: true, deviceId: 'dac', pos: 54, duration: 180 };
  await start();
  const first = resume();
  pause();
  devices.shift()();
  await first;
  assert.equal(loads.length, 0);
  await start();
  const prior = resume();
  await suspend();
  const latest = resume();
  devices.shift()();
  await prior;
  assert.equal(loads.length, 0);
  devices.shift()();
  await turn();
  assert.equal(loads.length, 1, notices.join(' '));
  const old = loads.shift();
  assert.equal(old.options.autoplay, false);
  assert.equal(old.options.seekTo, 54);
  assert.equal(old.options.deviceId, 'dac');
  run('pbSeek(73)');
  old.done(loaded);
  await latest;
  assert.equal(run('pbTime()'), 73);
  assert.equal(plays.length, 0);
  await start();
  const wrong = resume();
  devices.shift()();
  await turn();
  loads.shift().done({ ...loaded, deviceId: 'speakers' });
  await wrong;
  assert.equal(plays.length, 0);
  assert.equal(run('S.excl.active || S.playing'), false);
  assert.equal(run('pbTime()'), 54);
  await start();
  const delayed = resume();
  devices.shift()();
  await turn();
  loads.shift().done(loaded);
  await turn();
  assert.equal(plays.length, 1, notices.join(' '));
  pause();
  assert.equal(run('ignoreExclusiveState(true)'), true);
  plays.shift()({ ok: true });
  await delayed;
  assert.equal(pauses, 1);
  assert.equal(run('S.playing'), false);
  const before = stops;
  const failed = run('requestExclusivePlay()');
  plays.shift()({ ok: false, message: '设备未响应' });
  await failed;
  assert.equal(stops, before + 1);
  assert.equal(run('S.excl.active || S.playing'), false);
  assert.equal(run('pbTime()'), 54);
  assert.equal(shared, 0);
  assert.deepEqual(notices, ['无法恢复原输出，请检查设备或重新选择输出', '设备未响应']);
});
