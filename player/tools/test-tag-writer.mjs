import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import { sample } from './tag-samples.mjs';
import replaygain from '../core/replaygain.js';
import writer from '../main/tag-writer.js';

const cover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const tags = { title: '落日回声', artist: '周杰伦', album: '海边', year: 2026, trackNumber: 8, lyrics: '[00:01.00]等风', cover };
const payload = { lrc: tags.lyrics, tr: '[00:01.00]Wind', offsetSec: 0.25, includeTranslation: true };
const dir = await fs.mkdtemp(path.resolve('tools/.tag-'));
test.after(() => fs.rm(dir, { recursive: true, force: true }));

function audio(buf, ext) {
  if (ext === 'wav' || ext === 'm4a') {
    const wav = ext === 'wav', i = buf.indexOf(wav ? 'data' : 'mdat');
    const data = wav ? buf.subarray(i + 8, i + 8 + buf.readUInt32LE(i + 4)) : buf.subarray(i + 4, i - 4 + buf.readUInt32BE(i - 4));
    if (!wav) assert.equal(buf.readUInt32BE(buf.indexOf('stco') + 12), i + 4);
    return data;
  }
  if (ext === 'mp3') return buf.subarray(10 + buf.subarray(6, 10).reduce((n, v) => n * 128 + v, 0));
  if (ext === 'flac') {
    let i = 4;
    while (true) {
      const last = buf[i] & 128;
      i += 4 + buf.readUIntBE(i + 1, 3);
      if (last) return buf.subarray(i);
    }
  }
  const pages = [];
  let packet = 0;
  for (let i = 0; i < buf.length;) {
    const begin = i + 27 + buf[i + 26];
    let pos = begin;
    for (const n of buf.subarray(i + 27, begin)) {
      if (packet >= 2) pages.push(buf.subarray(pos, pos + n));
      pos += n;
      if (n < 255) packet++;
    }
    i = pos;
  }
  return Buffer.concat(pages);
}

for (const ext of ['wav', 'flac', 'mp3', 'm4a', 'ogg', 'opus']) test(ext + ' 全字段与音频完整性', async () => {
  const file = path.join(dir, 'song.' + ext), raw = sample(ext);
  await fs.writeFile(file, raw);
  const before = await parseFile(file);
  await writer.writeTrackTags(file, tags);
  const { common: c } = await parseFile(file);
  for (const key of ['title', 'artist', 'album', 'year']) assert.equal(c[key], tags[key]);
  assert.equal(c.track.no, 8);
  if (c.lyrics[0].syncText?.length) assert.deepEqual(c.lyrics[0].syncText, [{ timestamp: 1000, text: '等风' }]);
  else assert.equal(c.lyrics[0].text ?? c.lyrics[0], tags.lyrics);
  assert.deepEqual(Buffer.from(c.picture[0].data), cover);
  assert.deepEqual(audio(await fs.readFile(file), ext), audio(raw, ext));
  assert.ok(before.common.comment || before.common.replaygain_track_gain);
  assert.deepEqual(c.comment, before.common.comment);
  assert.deepEqual(c.replaygain_track_gain, before.common.replaygain_track_gain);
  const gain = { replaygainTrackGain: '-6.42 dB', replaygainTrackPeak: '0.984123',
    replaygainAlbumGain: '+1.23 dB', replaygainAlbumPeak: '1.102345' };
  await assert.rejects(writer.writeTrackTags(file, { replaygainTrackPeak: '-1' }), /ReplayGain/);
  const clear = Object.fromEntries(Object.keys(gain).map(k => [k, '']));
  for (const patch of [gain, { title: '新标题' }, clear, { title: tags.title }]) {
    await writer.writeTrackTags(file, patch);
    const meta = await parseFile(file);
    assert.deepEqual(replaygain.parseReplayGain(meta), patch === clear || patch.title === tags.title ? null :
      { tg: -6.42, tp: 0.984123, ag: 1.23, ap: 1.102345 });
    assert.equal(meta.common.title, patch === gain || patch.title === tags.title ? tags.title : '新标题');
    assert.deepEqual(meta.common.lyrics, c.lyrics);
    assert.deepEqual(meta.common.comment, c.comment);
    assert.deepEqual(Buffer.from(meta.common.picture[0].data), cover);
    assert.deepEqual(audio(await fs.readFile(file), ext), audio(raw, ext));
  }
  if (['ogg', 'opus'].includes(ext)) await writer.writeTrackTags(file, { lyrics: '声'.repeat(50000) });
  await writer.writeTrackTags(file, { title: undefined, removeCover: true, lyrics: '新歌词' });
  const after = await parseFile(file);
  assert.equal(after.common.title, tags.title);
  assert.ok(!after.common.picture);
  assert.equal(after.common.lyrics[0].text ?? after.common.lyrics[0], '新歌词');
  assert.ok(audio(raw, ext).length);
  assert.deepEqual(audio(await fs.readFile(file), ext), audio(raw, ext));
  const out = await writer.exportLrcFile(file, payload);
  assert.equal(out.path, path.join(dir, 'song.lrc'));
  assert.equal(await fs.readFile(out.path, 'utf8'), '[00:01.25]等风\n[00:01.25]Wind');
});
test('保留无关自定义标签并仅替换指定的增益字段', async () => {
  for (const ext of ['mp3', 'wav', 'm4a']) {
    const file = path.join(dir, 'custom.' + ext);
    await fs.writeFile(file, sample(ext));
    await writer.writeTrackTags(file, { replaygainTrackGain: '-2.00 dB', replaygainTrackPeak: '0.922222' });
    const data = await fs.readFile(file);
    const index = data.indexOf('replaygain_track_gain');
    assert.ok(index > 0);
    const custom = 'custom_key_unchanged_';
    assert.equal(custom.length, 'replaygain_track_gain'.length);
    data.write(custom, index);
    await fs.writeFile(file, data);
    await writer.writeTrackTags(file, { replaygainTrackGain: '-1.25 dB', replaygainTrackPeak: undefined });
    assert.deepEqual(replaygain.parseReplayGain(await parseFile(file)), { tg: -1.25, tp: 0.922222, ag: null, ap: null });
    await writer.writeTrackTags(file, { replaygainTrackGain: '' });
    assert.deepEqual(replaygain.parseReplayGain(await parseFile(file)), { tg: null, tp: 0.922222, ag: null, ap: null });
    const updated = await fs.readFile(file);
    assert.ok(updated.includes(custom) && updated.includes('-2.00 dB'));
    assert.deepEqual(audio(updated, ext), audio(data, ext));
  }
});

test('CUE 分轨', async () => {
  const file = path.join(dir, 'album.cue');
  await fs.writeFile(file, 'FILE "song.wav" WAVE\n TRACK 01 AUDIO\n TITLE "海:边"\n INDEX 01 00:00:00\n');
  await assert.rejects(writer.writeTrackTags(file + '#t01', tags), /CUE 整轨分轨/);
  const out = await writer.exportLrcFile(file + '#t01', payload);
  assert.equal(out.path, path.join(dir, '海_边.lrc'));
  assert.match(await fs.readFile(out.path, 'utf8'), /Wind/);
});
test('拦截非法路径和损坏文件', async () => {
  for (const ext of ['wav', 'flac', 'mp3', 'm4a', 'ogg', 'opus']) {
    const file = path.join(dir, 'bad.' + ext), bad = sample(ext).subarray(0, 32);
    await fs.writeFile(file, bad);
    await assert.rejects(writer.writeTrackTags(file, tags));
    assert.deepEqual(await fs.readFile(file), bad);
  }
  for (const file of ['song.wav', dir + '/../song.mp3', dir + '/a\0.wav']) await assert.rejects(writer.writeTrackTags(file, tags));
  assert.ok(!(await fs.readdir(dir)).some(x => x.includes('.tmp')));
});

test('前置 moov 的 co64 表与后置 moov 的 stco 表', async () => {
  for (const wide of [true, false]) {
    let raw = sample('m4a');
    const file = path.join(dir, wide ? 'wide.mp4' : 'tail.m4a');
    const pos = raw.indexOf('stco'), media = raw.indexOf('mdat') + 4;
    if (wide) {
      for (const name of ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stco']) {
        const i = raw.indexOf(name) - 4;
        raw.writeUInt32BE(raw.readUInt32BE(i) + 4, i);
      }
      raw.write('co64', pos);
      raw = Buffer.concat([raw.subarray(0, pos + 12), Buffer.alloc(4), raw.subarray(pos + 12)]);
      raw.writeBigUInt64BE(BigInt(media + 4), pos + 12);
    } else {
      const start = raw.indexOf('moov') - 4, len = raw.readUInt32BE(start);
      raw.writeUInt32BE(media - len, pos + 12);
      raw = Buffer.concat([raw.subarray(0, start), raw.subarray(start + len), raw.subarray(start, start + len)]);
    }
    await fs.writeFile(file, raw);
    await writer.writeTrackTags(file, tags);
    const updated = await fs.readFile(file);
    const offset = wide ? Number(updated.readBigUInt64BE(updated.indexOf('co64') + 12)) : updated.readUInt32BE(updated.indexOf('stco') + 12);
    assert.equal(offset, updated.indexOf('mdat') + 4);
    assert.equal((await parseFile(file)).common.title, tags.title);
  }
});

test('模拟校验失败及文件占用，清理临时文件并保留原内容', async t => {
  const file = path.join(dir, 'locked.wav'), raw = sample('wav');
  await fs.writeFile(file, raw);
  const open = fs.open;
  const broken = t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args);
    if (args[1] === 'wx') handle.writeFile = () => handle.write(Buffer.from('bad'));
    return handle;
  });
  await assert.rejects(writer.writeTrackTags(file, tags));
  broken.mock.restore();
  assert.deepEqual(await fs.readFile(file), raw);
  const locked = t.mock.method(fs, 'rename', async () => { throw Error('文件占用'); });
  await assert.rejects(writer.writeTrackTags(file, tags), /文件占用/);
  locked.mock.restore();
  await assert.rejects(writer.writeTrackTags(file, { cover: Buffer.alloc(4194305) }), /4 MB/);
  assert.deepEqual(await fs.readFile(file), raw);
  assert.ok(!(await fs.readdir(dir)).some(x => x.includes('.tmp')));
});

test('跨页 Ogg 封面与原有歌词完整保留', async () => {
  const large = Buffer.concat([cover, Buffer.alloc(155000)]);
  for (const ext of ['opus', 'ogg']) {
    const file = path.join(dir, 'large.' + ext);
    await fs.writeFile(file, sample(ext));
    await writer.writeTrackTags(file, { ...tags, cover: 'data:image/png;base64,' + large.toString('base64') });
    await writer.writeTrackTags(file, { artist: '歌手' });
    const c = (await parseFile(file)).common;
    assert.equal(c.artist, '歌手');
    assert.equal(c.lyrics[0].syncText[0].timestamp, 1000);
    assert.deepEqual(Buffer.from(c.picture[0].data), large);
  }
});

test('预加载白名单与主进程曲库刷新', async t => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url), Module = require('node:module');
  const handlers = new Map();
  let api;
  const electron = {
    ipcMain: { handle: (key, fn) => handlers.set(key, fn) },
    ipcRenderer: { invoke: (key, ...args) => handlers.get(key)({}, ...args) },
    contextBridge: { exposeInMainWorld: (_, v) => { api = v; } }
  };
  const original = Module._load;
  const mock = t.mock.method(Module, '_load', function(name, ...args) {
    return name === 'electron' ? electron : original.call(this, name, ...args);
  });
  const file = path.join(dir, 'ipc.flac'), libraryPath = path.join(dir, 'library.json');
  await fs.writeFile(file, sample('flac'));
  await fs.writeFile(libraryPath, JSON.stringify([{ path: file, title: '旧曲目', custom: true }]));
  require('../preload');
  require('../main/system-ipc').createSystemIpc({ paths: { userDir: dir, libraryPath }, windowShell: {} }).registerLibraryIpc();
  mock.mock.restore();
  assert.equal(typeof api.pickTagCover, 'function');
  const result = await api.writeTrackTags(file, { ...tags, cover: undefined });
  assert.equal(result.ok, true, result.error);
  const info = await api.readTrackTags(file);
  assert.ok(info.writable);
  assert.match(info.lyrics, /\[00:01\.000\]等风/);
  const [row] = JSON.parse(await fs.readFile(libraryPath));
  assert.ok(row.custom && row.bitsPerSample && row.sampleRate && row.codec);
  assert.equal(row.title, tags.title);
  assert.equal(row.trackNumber, 8);
  assert.equal(row.year, 2026);
  assert.ok((await api.exportTrackLrc(file, payload)).ok);
});
