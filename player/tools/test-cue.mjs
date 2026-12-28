import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createContext, runInContext } from 'node:vm';

const require = createRequire(import.meta.url);
const {
  decodeCueBuffer, extractAudioArgs, isLocalAudioPath, resolveCueAudioFile, readCueTracks, resolveCueTrackInfo,
  cueLyricNames, findLyricSidecars, scanFolder, scanLocalTracks, syncWatchDirs, missingLocalFile
} = require('../main/local-library');
const { cueTrackPath } = require('../core/cue');
const { computeRgGain } = require('../core/replaygain');
const { encodePlaylist, decodePlaylist, createBackup, bindBackupLocalTracks } = require('../core/playlist-codec');

function pcmWav(seconds) {
  const sampleRate = 15000;
  const frames = Math.round(seconds * sampleRate);
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let frame = 0; frame < frames; frame++) wav.writeInt16LE(frame < sampleRate * 5 ? 1000 : -2000, 44 + frame * 2);
  return wav;
}

async function verifyPlaybackClock(track) {
  for (const name of ['lyrics', 'queue', 'solar']) require(`../core/${name}.js`);
  const seeks = [];
  const ctx = createContext({
    assert, track, performance,
    window: { NckikCore: globalThis.NckikCore, api: { exclSeek: async sec => { seeks.push(sec); return { ok: true, pos: sec }; } } },
    stopRhythm() {},
    Audio: class {
      readyState = 1;
      currentTime = 0;
      duration = 30;
      paused = false;
      pause() { this.paused = true; }
      async play() { this.paused = false; }
    }
  });
  for (const name of ['state', 'playback-engine', 'settings-shell']) {
    const filename = `../renderer/modules/${name}.js`;
    runInContext(await readFile(new URL(filename, import.meta.url), 'utf8'), ctx, { filename });
  }
  await runInContext(`(async () => {
    renderFrameOnce = () => {};
    S.settings = { playMode: 'one' };
    const bounds = cueBoundsOf(track);
    assert.ok(isLocalFile(track) && isExclEligible(track));
    sharedCue = { ...bounds, seq: loadSeq };
    audio.currentTime = bounds.start + 2;
    assert.ok(Math.abs(pbTime() - 2) < 1e-9);
    assert.equal(pbDuration(), bounds.dur);
    pbSeek(1.5);
    assert.equal(audio.currentTime, bounds.start + 1.5);
    audio.currentTime = bounds.end - 0.03;
    assert.equal(checkSharedCueEnd(), true);
    assert.equal(audio.currentTime, bounds.start);
    assert.equal(checkSharedCueEnd(), false);
    assert.equal(audio.paused, false);
    S.excl.active = true;
    S.excl.pos = 0.5;
    S.excl.dur = bounds.dur;
    assert.equal(pbTime(), 0.5);
    assert.equal(pbDuration(), bounds.dur);
    pbSeek(2.25);
    assert.equal(pbTime(), 2.25);
    assert.equal(audio.currentTime, bounds.start);
    const pending = [];
    window.api.exclSeek = () => new Promise(resolve => pending.push(resolve));
    pbSeek(1);
    pbSeek(2);
    pending[1]({ok:true, pos:2.01});
    await Promise.resolve();
    pending[0]({ok:true, pos:1});
    await Promise.resolve();
    assert.equal(pbTime(), 2.01);
    pbSeek(1);
    loadSeq++;
    S.excl.pos = 0;
    pending[2]({ok:true, pos:1});
    await Promise.resolve();
    assert.equal(pbTime(), 0);
    let finish;
    window.api.exclPlay = () => new Promise(resolve => { finish = resolve; });
    S.playing = false;
    const late = requestExclusivePlay();
    loadSeq++;
    finish({ok:true});
    await late;
    assert.equal(S.playing, false);
    const paused = requestExclusivePlay();
    ++exclusiveIntent;
    finish({ok:true});
    await paused;
    assert.equal(S.playing, false);
    // 模拟连续 100 次换曲，所有旧独占请求按倒序完成。
    const callbacks = [];
    window.api.exclPlay = () => new Promise(resolve => callbacks.push(resolve));
    const stale = Array.from({length: 100}, () => {
      const promise = requestExclusivePlay();
      loadSeq++;
      return promise;
    });
    callbacks.reverse().forEach(resolve => resolve({ok:true}));
    await Promise.all(stale);
    assert.equal(S.playing, false);
    for (let n = 0; n < 20; n++) {
      S.excl.active = true;
      const detached = requestExclusivePlay();
      deactivateExclusive(false);
      S.excl.active = true;
      callbacks.at(-1)({ok:true});
      await detached;
      assert.equal(S.playing, false);
    }
  })()`, ctx);
  assert.deepEqual(seeks, [2.25]);
}

// 用可控时钟覆盖实时时钟难以精确命中的 400 毫秒边界。
async function verifyPracticeRange() {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, { style: {}, append() {}, addEventListener() {} });
    return elements.get(id);
  }
  let time = 1;
  const seek = [];
  const context = createContext({
    window: {}, $: element, document: { createElement: () => ({ setAttribute() {} }) },
    pbDuration: () => 3, pbTime: () => time, pbSeek: value => seek.push(value),
    cancelCrossfade() {}, clearGaplessQueue() {}, onTransport() {}, clearInterval() {}, setInterval() {}
  });
  runInContext(await readFile(new URL('../renderer/modules/practice.js', import.meta.url), 'utf8'), context);
  element('#markA').onclick();
  time = 1.399;
  element('#markB').onclick();
  assert.deepEqual(seek, []);
  time = 1.4;
  element('#markB').onclick();
  assert.deepEqual(seek, [1]);
  context.window.Practice.reset();
  time = 2.601;
  element('#markA').onclick();
  assert.equal(context.window.Practice.busy(), false);
  time = 2.6;
  element('#markA').onclick();
  assert.equal(context.window.Practice.busy(), true);
}

await verifyPracticeRange();

const dir = await mkdtemp(join(tmpdir(), 'nckik-cue-'));
try {
  const chinese = '中文';
  const utf8 = Buffer.from(chinese);
  const utf16 = Buffer.from(chinese, 'utf16le');
  assert.equal(decodeCueBuffer(utf8), chinese);
  assert.equal(decodeCueBuffer(Buffer.concat([Buffer.from('efbbbf', 'hex'), utf8])), chinese);
  assert.equal(decodeCueBuffer(Buffer.concat([Buffer.from('fffe', 'hex'), utf16])), chinese);
  assert.equal(decodeCueBuffer(Buffer.concat([Buffer.from('feff', 'hex'), Buffer.from(utf16).swap16()])), chinese);
  assert.equal(decodeCueBuffer(Buffer.from('d6d0cec4', 'hex')), chinese);
  const gbText = Buffer.concat([
    Buffer.from('TITLE "'), Buffer.from('d6d0cec4', 'hex'), Buffer.from('"\nFILE missing.flac WAVE\nTRACK 01 AUDIO\nINDEX 01 00:00:00\n')
  ]);

  const audioFile = join(dir, '整轨 #100%.WAV');
  const cueFile = join(dir, '分轨.cue');
  const gbCue = join(dir, '旧版.cue');
  const gbAudio = join(dir, '旧版.WAV');
  const brokenCue = join(dir, '保留.cue');
  const bare = join(dir, '保留.wav');
  const first = cueTrackPath(cueFile, 1);
  const second = cueTrackPath(cueFile, 2);
  const gbTrack = cueTrackPath(gbCue, 1);
  const cueText = name => [
    'TITLE "演出"', 'PERFORMER "艺人"', 'REM DATE 2026', 'REM GENRE Jazz', 'REM REPLAYGAIN_ALBUM_GAIN -4 dB',
    'FILE "整轨 #100%.wav" WAVE', 'TRACK 01 AUDIO', `TITLE "${name}"`, 'INDEX 01 00:00:00',
    'TRACK 02 AUDIO', 'TITLE "../终/曲:*"', 'INDEX 00 00:05:00', 'INDEX 01 00:05:01',
    'REM REPLAYGAIN_TRACK_GAIN -2 dB', 'REM REPLAYGAIN_TRACK_PEAK 0.9'
  ].join('\r\n');
  await Promise.all([
    writeFile(audioFile, pcmWav(12.24)), writeFile(cueFile, '\uFEFF' + cueText('序曲')),
    writeFile(gbCue, gbText), writeFile(gbAudio, pcmWav(1)),
    writeFile(brokenCue, 'FILE "保留.wav" WAVE\nTRACK 01 MODE1/2352\n'), writeFile(bare, pcmWav(2))
  ]);

  assert.deepEqual(extractAudioArgs([cueFile, gbCue, dir], dir), [cueFile, gbCue]);
  assert.ok(isLocalAudioPath(first) && isLocalAudioPath(audioFile));
  assert.equal(isLocalAudioPath(cueFile), false);
  assert.equal(await resolveCueAudioFile(cueFile, '整轨 #100%.wav'), audioFile);
  assert.equal(await resolveCueAudioFile(gbCue, 'missing.flac'), gbAudio);
  const tracks = await readCueTracks(cueFile);
  assert.deepEqual(tracks.map(track => track.path), [first, second]);
  assert.deepEqual(tracks.map(track => track.duration), [5, 7]);
  assert.equal(tracks[0].endSec, 5 + 1 / 75);
  assert.equal(tracks[1].startSec, tracks[0].endSec);
  assert.equal(tracks[1].endSec, 12.24);
  assert.deepEqual([tracks[1].artist, tracks[1].album, tracks[1].date, tracks[1].genre], ['艺人', '演出', '2026', 'Jazz']);
  assert.deepEqual([tracks[1].sampleRate, tracks[1].bitDepth, tracks[1].lossless], [15000, 16, true]);
  assert.ok(tracks[1].codec && tracks[1].bitrate > 0);
  assert.deepEqual(tracks[1].rg, { trackGainDb: -2, trackPeak: 0.9, albumGainDb: -4, albumPeak: null });
  assert.equal(computeRgGain(tracks[1], { replayGain: 'track' }, { isExclusive: true }).gain, 10 ** (-2 / 20));
  assert.equal((await readCueTracks(gbCue))[0].album, chinese);
  assert.deepEqual(await readCueTracks(brokenCue), []);
  assert.deepEqual(await resolveCueTrackInfo(second), tracks[1]);
  await verifyPlaybackClock(tracks[1]);

  const cover = Buffer.from('ffd8ffe0', 'hex');
  await writeFile(join(dir, 'cover.jpg'), cover);
  assert.equal((await readCueTracks(cueFile, true))[1].cover, 'data:image/jpeg;base64,' + cover.toString('base64'));
  const cueLrc = join(dir, '分轨.lrc');
  const trackLrc = join(dir, cueLyricNames(tracks[1])[0] + '.lrc');
  await writeFile(cueLrc, '[00:01.00]专辑歌词');
  assert.equal((await findLyricSidecars(cueFile, tracks[1])).side, cueLrc);
  await writeFile(trackLrc, '[00:01.00]分轨歌词');
  assert.equal((await findLyricSidecars(cueFile, tracks[1])).side, trackLrc);
  assert.equal(basename(trackLrc), '02 - .._终_曲__.lrc');
  assert.match(await readFile(trackLrc, 'utf8'), /分轨歌词/);

  const entries = (await scanFolder(dir, [], null, true)).map(file => [file, null]);
  const scanned = await scanLocalTracks(entries);
  assert.deepEqual(new Set(scanned.map(track => track.path)), new Set([first, second, gbTrack, bare]));
  assert.deepEqual((await scanLocalTracks([[second, null]])).map(track => track.path), [second]);
  assert.equal(await missingLocalFile(second), false);
  assert.equal(await missingLocalFile(cueTrackPath(cueFile, 99)), true);

  const knownTracks = rows => Object.fromEntries(rows.map(track => [track.path, track]));
  let known = knownTracks(scanned);
  assert.equal((await syncWatchDirs([dir], known)).skipped, 4);
  const rawInfo = await stat(audioFile);
  const withBare = { ...known, [audioFile]: { mtimeMs: Math.round(rawInfo.mtimeMs), size: rawInfo.size } };
  assert.deepEqual((await syncWatchDirs([dir], withBare)).removedPaths, [audioFile]);
  await writeFile(cueFile, cueText('前奏'));
  await utimes(cueFile, 1700000000, 1700000000);
  const cueEdit = await syncWatchDirs([dir], known);
  assert.deepEqual(cueEdit.updated.map(track => track.title), ['前奏', '../终/曲:*']);
  assert.equal(cueEdit.updated[0].mtimeMs, known[first].mtimeMs);
  assert.notEqual(cueEdit.updated[0].cueMtimeMs, known[first].cueMtimeMs);
  known = { ...known, ...knownTracks(cueEdit.updated) };
  await writeFile(audioFile, pcmWav(11.75));
  const audioEdit = await syncWatchDirs([dir], known);
  assert.deepEqual(audioEdit.updated.map(track => track.path), [first, second]);
  assert.equal(audioEdit.updated[1].endSec, 11.75);
  known = { ...known, ...knownTracks(audioEdit.updated) };

  await unlink(audioFile);
  assert.equal(await missingLocalFile(first), true);
  const audioRemoved = await syncWatchDirs([dir], known);
  assert.deepEqual(new Set(audioRemoved.removedPaths), new Set([first, second]));
  await writeFile(audioFile, pcmWav(11.75));
  assert.equal(await missingLocalFile(first), false);
  await writeFile(cueFile, '损坏的 CUE');
  const cueBroken = await syncWatchDirs([dir], known);
  assert.deepEqual(cueBroken.added.map(track => track.path), [audioFile]);
  assert.deepEqual(new Set(cueBroken.removedPaths), new Set([first, second]));
  await unlink(cueFile);
  assert.equal(await missingLocalFile(first), true);
  assert.equal(await missingLocalFile(audioFile), false);

  const sameTags = { title: '同名曲', artist: '艺人', album: '演出', duration: 7 };
  const items = [first, second].map(id => ({ id, ...sameTags }));
  for (const format of ['json', 'm3u8']) {
    assert.deepEqual(decodePlaylist(encodePlaylist(items, format), format, join(dir, '歌单.m3u8')).map(row => row.id), [first, second]);
  }
  assert.equal(decodePlaylist(pathToFileURL(cueFile).href + '#t01', 'm3u8', join(dir, '歌单.m3u8'))[0].id, first);
  const hashFn = value => createHash('sha256').update(value).digest('hex');
  const library = [first, second].map(path => ({ path, ...sameTags }));
  const backup = createBackup({ settings: {}, userLists: { favorites: items }, library }, { hashFn, defaultSettings: {} });
  assert.equal(backup.userLists.favorites.length, 2);
  assert.ok(backup.userLists.favorites.every(item => /^local:[a-f0-9]{64}$/.test(item.id)));
  assert.deepEqual(bindBackupLocalTracks(backup.userLists, library, hashFn).favorites.map(row => row.id), [first, second]);

  console.log('CUE 编码、精确分轨、混音与独占计时、封面歌词、去重、目录同步、失效清理与歌单备份通过');
} finally {
  await rm(dir, { recursive: true, force: true });
}
