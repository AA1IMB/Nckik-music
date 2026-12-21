import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { createScanner } from '../main/loudness-scanner.js';
import { readTrack } from '../main/local-library.js';
import cue from '../core/cue.js';

function tone(level) {
  const b = Buffer.alloc(44 + 96000);
  b.write('RIFF');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(48000, 24);
  b.writeUInt32LE(96000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(96000, 40);
  for (let i = 0; i < 48000; ++i) b.writeInt16LE(Math.round(level * Math.sin(i * Math.PI / 24)), 44 + i * 2);
  return b;
}

async function fixture(t) {
  const dir = await fs.mkdtemp(path.resolve('tools/.响度-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return Promise.all([8192, 16384].map(async (level, i) => {
    const file = path.join(dir, '测试 ' + i + '.wav');
    await fs.writeFile(file, tone(level));
    return { path: file, title: String(i), album: '测试' };
  }));
}

test('单曲原子写回、复读、缺失扫描与目标响度', async t => {
  const [track] = await fixture(t);
  const states = [];
  const scanner = createScanner({ progress: s => states.push(s) });
  const result = await scanner.scan([track], { mode: 'tracks', paths: [track.path] });
  assert.equal(result.written, 1);
  assert.equal(states.at(-1).status, 'completed');
  assert.deepEqual((await readTrack(track.path)).rg, track.rg);
  const previous = track.rg;
  assert.equal(previous.tp, 0.250053);
  assert.equal((await scanner.scan([track])).written, 0);
  await scanner.scan([track], { mode: 'all', target: -14 });
  assert.ok(Math.abs(track.rg.tg - previous.tg - 4) < 1e-6);
  assert.deepEqual((await readTrack(track.path)).rg, track.rg);
});

test('专辑按所有有效块池化并共享真峰值', async t => {
  const tracks = await fixture(t);
  const scanner = createScanner();
  const other = { path: tracks[0].path + '.wav', album: '另一个专辑' };
  const r = await scanner.scan([...tracks, other], { mode: 'album', paths: tracks.map(t => t.path) });
  assert.equal(r.total, 2);
  assert.equal(r.failed, 0);
  assert.equal(r.written, 2);
  const [a,b] = tracks.map(t => t.rg);
  assert.equal(a.ag, b.ag);
  assert.equal(a.ap, 0.500106);
  assert.equal(a.ap, b.ap);
  assert.ok(a.tg > a.ag && a.ag > b.tg);
  const expected = -10 * Math.log10((10 ** (-a.tg / 10) + 10 ** (-b.tg / 10)) / 2);
  assert.ok(Math.abs(expected - a.ag) < 0.011);
  for (const track of tracks) assert.deepEqual((await readTrack(track.path)).rg, track.rg);
});

test('取消后停止调度并保留原文件', async t => {
  const tracks = await fixture(t);
  const scanner = createScanner({ progress: s => { if (s.currentTitle) scanner.cancel(s.jobId); } });
  const result = await scanner.scan(tracks);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.written, 0);
  assert.deepEqual(await fs.readFile(tracks[0].path), tone(8192));
});

test('CUE 只测量指定区间，原文件与分轨表不写盘', async t => {
  const [track] = await fixture(t);
  const cueFile = track.path + '.cue';
  await fs.writeFile(cueFile, 'REM 测试');
  const virtual = { path: cue.cueTrackPath(cueFile, 1), audioFile: track.path, cueFile, startSec: 0.5, endSec: 1 };
  const result = await createScanner().scan([virtual]);
  assert.equal(result.skipped, 1);
  assert.equal(result.written, 0);
  assert.equal(virtual.rg.tp, 0.250053);
  assert.deepEqual(await fs.readFile(track.path), tone(8192));
  assert.equal(await fs.readFile(cueFile, 'utf8'), 'REM 测试');
});

test('回落解码并发上限与超时', async t => {
  const [track] = await fixture(t);
  let current = 0, peak = 0;
  const scanner = createScanner({ timeout: 60, fallback: async (_, signal) => {
    peak = Math.max(++current, peak);
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 500);
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); });
    });
    current--;
    signal.throwIfAborted();
  } });
  const r = await scanner.scan([1,2,3].map(i => ({ path: track.path + i + '.opus' })));
  assert.equal(peak, 2);
  assert.equal(r.failed, 3);
});

test('扫描 IPC、设置迁移、进度与索引同步', async t => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url), Module = require('node:module');
  const tracks = await fixture(t);
  const dir = path.dirname(tracks[0].path), libraryPath = path.join(dir, 'library.json');
  await fs.writeFile(libraryPath, JSON.stringify(tracks));
  const handlers = new Map(), events = new Map();
  const register = (key, fn) => handlers.set(key, fn);
  let api;
  const electron = {
    app: { isPackaged: false }, ipcMain: { handle: register, on: register },
    ipcRenderer: { invoke: (key, ...args) => handlers.get(key)({}, ...args),
      on: (key, fn) => events.set(key, fn) },
    contextBridge: { exposeInMainWorld: (_, v) => { api = v; } }
  };
  const original = Module._load;
  const mock = t.mock.method(Module, '_load', function(name, ...args) {
    return name === 'electron' ? electron : original.call(this, name, ...args);
  });
  require('../preload');
  const { normalizeSettings, createSystemIpc } = require('../main/system-ipc');
  createSystemIpc({ baseDir: dir, paths: { userDir: dir, libraryPath },
    windowShell: { send: (key, data) => events.get(key)?.({}, data) } }).registerSettingsIpc();
  mock.mock.restore();
  const st = normalizeSettings({ deviceSafeVolumeMax: 0, rgTargetLufs: -9, crossfadeSec: 15,
    peq: { devicePresets: { USB: 'flat' } } });
  assert.equal(st.deviceProfiles.usb.peqPresetId, 'flat');
  assert.equal(st.deviceSafeVolumeMax, .15);
  assert.equal(st.rgTargetLufs, -18);
  assert.equal(st.crossfadeSec, 12);
  const updates = [], states = [];
  api.onLoudnessUpdate(p => updates.push(p));
  api.onLoudnessProgress(p => states.push(p));
  const r = await api.scanLoudness({ mode: 'all', target: -14 });
  assert.equal(r.written, 2);
  assert.equal(updates.length, 2);
  assert.equal(states.at(-1).status, 'completed');
  const saved = await api.getLibrary();
  for (const row of saved) assert.deepEqual(row.rg, (await readTrack(row.path)).rg);
});
