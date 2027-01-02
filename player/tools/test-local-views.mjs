import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
for (const name of ['lyrics', 'queue', 'solar', 'cue', 'palette', 'theme', 'replaygain', 'peq', 'library-index', 'favorite-albums']) require('../core/' + name);

function element() {
  return {
    addEventListener() {}, children: [], dataset: {}, classList: { add() { }, toggle() { }, remove() { }, contains: () => false },
    get firstChild() { return this.children[0]; },
    set innerHTML(html) {
      this.html = html;
      if (html.includes('aria-haspopup="menu"')) {
        this.append(element());
        const pop = element();
        pop.append(element());
        this.append(pop);
      }
    },
    get innerHTML() { return this.html; },
    append(el) { this.children.push(el); this.lastChild = el; },
    replaceChildren() { this.children = []; },
    setAttribute() { }, removeAttribute() { }, style: { setProperty(key, v) { this[key] = v; } }
  };
}
const elements = new Map();
const get = key => {
  if (!elements.has(key)) elements.set(key, element());
  return elements.get(key);
};
const document = { querySelector: get, querySelectorAll: () => [], createElement: element, body: element() };
const ctx = createContext({
  window: { addEventListener() {}, api:{ getFavoriteAlbums:async () => ({}), unavailableAlbumFiles:async () => [] }, NckikCore: globalThis.NckikCore }, NckikCore: globalThis.NckikCore,
  Audio: class { }, ResizeObserver: class { observe() { } }, devicePixelRatio: 2, innerWidth: 1100, document, navigator: {}
});
const run = code => runInContext(code, ctx);
for (const name of ['state', 'theme-rhythm', 'lyrics-stage', 'library-view', 'favorite-albums', 'playlists', 'playback-engine']) {
  run(readFileSync(new URL('../renderer/modules/' + name + '.js', import.meta.url), 'utf8'));
}
const state = run('S');
state.settings = { customTheme: { rhythm: { barsMode: 'compact', barOpacity: .75 } } };
state.tracks = [
  { title: '海边', artist: '周杰伦', album: '回声', path: 'D:/音乐/海边.wav', trackNumber: 2, codec: 'PCM', bitsPerSample: 24 },
  { title: '晴天', artist: '周杰伦', album: '回声', path: 'D:/音乐/晴天.mp3', trackNumber: 1, codec: 'MP3' },
  { title: 'A', artist: 'B', album: 'C', path: 'D:/下载/music.mp3', codec: 'MP3' }
];
state.srcMode = 'local';
run('fillThumbs=()=>{}; trackArt=()=>null;');
test('本地五视图、曲目顺序、目录与搜索过滤', () => {
  const view = run('localView');
  const rows = (mode, q = '') => {
    view.mode = mode;
    return run('localRows(' + JSON.stringify(q) + ')');
  };
  assert.equal(rows('songs', 'zjl').length, 2);
  assert.equal(rows('songs', 'music.mp3')[0].i, 2);
  assert.equal(rows('songs')[0].t.title, 'A');
  assert.equal(rows('artists'), null);
  assert.match(get('#libList').innerHTML, /周杰伦/);
  assert.equal(rows('albums'), null);
  assert.match(get('#libList').innerHTML, /Hi-Res/);
  view.detail = JSON.stringify(['回声', '周杰伦']);
  assert.equal(rows('albums')[0].i, 1);
  assert.equal(rows('albums', '不存在的关键字').length, 0);
  rows('songs', '');
  view.detail = 'D:/音乐';
  assert.equal(rows('folders').length, 2);
  assert.ok(get('#localDetail').children.some(el => el.textContent.includes('播放文件夹')));
  assert.equal(rows('hires').length, 1);
});
test('本地快速分组与收藏分组的曲序、重复项、版本和年份一致', () => {
  const original = state.tracks;
  const seed = { title:'乙', artist:'甲', album:'海', path:'D:/b', trackNumber:2 };
  try {
    for (const extra of [{}, { version:'现场' }, { isPcCopy:true }, { albumId:'123' }, { path:'ne:123' }]) {
      state.tracks = [seed, { ...seed, path:'D:/a', title:'甲' }, seed,
        { ...seed, trackNumber:'1/4' }, { ...seed, discNumber:2, trackNumber:1 },
        { ...seed, album:'云', year:2020 }, { ...seed, album:'云', year:2021 },
        { ...seed, album:'云', year:2021, trackNumber:3 }, { ...seed, ...extra }];
      const hits = state.tracks.slice().reverse();
      const expected = ctx.window.FavoriteAlbums.groups(hits);
      const actual = run('localAlbumGroups')(hits, new Map(state.tracks.map((t,i) => [t,i])));
      assert.deepEqual(Array.from(actual), Array.from(expected));
    }
  } finally { state.tracks = original; }
});

test('专辑墙往返复用分组，标签写回重绘、曲库增删和查询变化重新分组', () => {
  const original = state.tracks, view = run('localView'), saved = { ...view };
  const { renderLibrary, localAlbumGroups, localRows } = ctx;
  const open = () => get('#libList').onclick({ target:{ closest:() => ({ dataset:{ group:'0' } }) } });
  const back = () => get('#localDetail').children[0].onclick();
  let count = 0, query = '';
  try {
    state.tracks = [{ ...original[0] }];
    Object.assign(view, { mode:'albums', detail:'', query });
    ctx.localAlbumGroups = (...args) => { count++; return localAlbumGroups(...args); };
    ctx.renderLibrary = navigation => localRows(query, navigation);
    ctx.renderLibrary();
    open();
    back();
    assert.equal(count, 1);
    state.tracks[0].album = '海风';
    ctx.renderLibrary();
    assert.match(get('#libList').innerHTML, /海风/);
    assert.equal(count, 2);
    state.tracks.push(original[2]);
    open();
    assert.equal(count, 3);
    state.tracks.pop();
    back();
    assert.equal(count, 4);
    query = '海风';
    open();
    assert.equal(count, 5);
    assert.equal(view.detail, '');
  } finally {
    state.tracks = original;
    Object.assign(view, saved);
    Object.assign(ctx, { renderLibrary, localAlbumGroups });
  }
});

test('同一专辑艺人的不同年份分别展示，缺失年份不混入已知版本', () => {
  const rows = [2020, 2024, null].map((year, id) => ({ id, album: '海', artist: '甲', year }));
  const groups = run('NckikCore.libraryIndex.groupByAlbums(' + JSON.stringify(rows) + ')');
  assert.equal(groups.length, 3);
  assert.ok(groups.every(g => g.trackCount === 1));
});

test('高分屏波形对称、间隔、透明度及歌词显隐定位', () => {
  const canvas = get('#rhyCanvas'), rects = [];
  const pen = {
    canvas, clearRect() { rects.length = 0; }, fill() { }, beginPath() { },
    createLinearGradient() { return { addColorStop() { } }; }, roundRect(...args) { rects.push(args); }
  };
  canvas.getContext = () => pen;
  canvas.getBoundingClientRect = () => ({ width: 340, height: 54 });
  get('.covercol').getBoundingClientRect = () => ({ right: 320 });
  document.body.classList.contains = k => k === 'rhy-bars';
  get('.lyrcol').getBoundingClientRect = () => ({ left: 380, right: 1040, width: 660 });
  get('#lnInner').getBoundingClientRect = () => ({ left: 392 });
  for (const energy of [0, .15, .8]) {
    run('rhythm.bands.fill(' + energy + '); sizeRhythmCanvas()');
    assert.equal(canvas.style['--wave-left'], '392px');
    assert.equal(rects[0][0], 0);
    assert.equal(canvas.style['--wave-shift'], '0%');
    assert.equal(canvas.width, 680);
    assert.equal(pen.globalAlpha, .75);
    assert.equal(rects.length, Math.round(340 / 7));
    let edge = -1;
    for (const [x, y, w, h, r] of rects) {
      assert.ok(x > edge && w >= 4.4 && w <= 6.4 && h >= w && r === w / 2);
      assert.ok(Math.abs(y * 2 + h - canvas.height) < 1e-6);
      edge = x + w;
    }
  }
  get('.lyrcol').getBoundingClientRect = () => ({ left: 0, width: 0 });
  run('sizeRhythmCanvas()');
  assert.equal(canvas.style['--wave-left'], '50%');
  assert.equal(canvas.style['--wave-shift'], '-50%');
  document.body.classList.contains = k => ['rhy-bars','library-docked'].includes(k);
  get('.app').getBoundingClientRect = () => ({ left: 440, width: 860 });
  run('sizeRhythmCanvas()');
  assert.equal(canvas.style['--wave-left'], '870px');
  document.body.classList.contains = k => k === 'rhy-bars';
  run("paintRhythmBars({barsMode:'backdrop',barOpacity:.5})");
  assert.equal(rects.length, 32);
  assert.ok(rects.every(([, y, , h]) => y + h === canvas.height));
});
test('播放中先释放文件，写回成功或失败均从原进度恢复', async () => {
  const events = [];
  ctx.window.api = {
    writeTrackTags: async (path, patch) => {
      events.push('写入');
      return patch.title ? { ok: true, track: { path, ...patch } } : { ok: false, error: '占用' };
    }
  };
  const audio = run('audio');
  Object.assign(audio, {
    currentTime: 7.25, paused: false, pause: () => events.push('暂停'),
    removeAttribute: () => events.push('移除'), load: () => events.push('释放')
  });
  state.q = [{ id: state.tracks[0].path, t: state.tracks[0] }];
  state.i = 0;
  ctx.resume = (index, opts) => events.push([index, opts.seekTo, opts.autoplay]);
  run('playAt=resume');
  await run("updateLocalTags(S.tracks[0],{title:'新歌名'})");
  assert.equal(state.tracks[0].title, '新歌名');
  assert.deepEqual(events, ['暂停', '移除', '释放', '写入', [0, 7.25, true]]);
  events.length = 0;
  await assert.rejects(run('updateLocalTags(S.tracks[0],{})'), /占用/);
  assert.deepEqual(events, ['暂停', '移除', '释放', '写入', [0, 7.25, true]]);
});

test('律动按时间平滑，跨刷新率一致且回落慢于起振', () => {
  const follow = run('followEnergy');
  const values = [60, 120, 144].map(hz => {
    const attack = Math.exp(-1000 / hz / 60);
    const release = Math.exp(-1000 / hz / 300);
    let y = 0;
    for (let i = 0; i < hz / 2; i++) y = follow(y, .85, 1, attack, release);
    const peak = y;
    for (let i = 0; i < hz / 2; i++) y = follow(y, 0, 1, attack, release);
    assert.ok(peak > .7 && peak < 1 && y > .1 && y < .2);
    return y;
  });
  assert.ok(Math.max(...values) - Math.min(...values) < 1e-6);
});

test('音译和译文独立保留', () => {
  const [line] = require('../core/lyrics.js').buildLyrics({ text: '[00:01]甲', tr: '[00:01]译文', roma: '[00:01]jia' });
  assert.equal(line.tr, '译文');
  assert.equal(line.roma, 'jia');
});

test('智能歌单按本地记录、标签和新增日期分组，尊重隐私筛选', () => {
  const { smartTracks } = require('../core/library-index');
  const now = Date.UTC(2025, 0, 1);
  const a = { path: 'a', title: 'ABC', artist: '歌手', album: '专辑', duration: 120 };
  const b = { ...a, path: 'b', title: 'B', album: '', libraryAddedAt: now };
  const tracks = [a, b, { ...b, path: 'ne:1' }];
  const e = { ...a, title: 'abc', trackKey: 'local:a', playedAt: now - 31 * 86400000, source: 'local' };
  const group = (mode, options) => smartTracks(tracks, [e], mode, { now, ...options });
  for (const id of ['top', 'rediscover']) assert.deepEqual(group(id), [a]);
  for (const id of ['added', 'unplayed', 'tags']) assert.deepEqual(group(id), [b]);
  const copy = { ...a, path: 'c' };
  assert.deepEqual(smartTracks([...tracks, copy], [], 'duplicates'), [a, copy]);
  assert.deepEqual(group('top', { hiddenTracks: [e.trackKey] }), []);
  assert.deepEqual(group('unplayed', { hiddenSources: ['local'] }), []);
  const all = Array.from({ length: 55 }, (_, i) => ({ ...a, title: String(i) }));
  assert.equal(smartTracks(all, all.map(t => ({ ...e, title: t.title })), 'top', { now }).length, 50);
});

test('按设备汇总只统计筛选后的唯一记录，最长听歌日按本地时间计算', () => {
  const { aggregateStats } = require('../core/stats');
  const nowMs = Date.UTC(2025, 0, 1);
  const a = { id: 'event1234', title: 'abc', trackKey: 'local:a', playedAt: nowMs - 31 * 86400000,
    source: 'local', device: 'android', listenedSec: 60, durationSec: 120 };
  const b = { ...a, id: 'event5678', trackKey: 'local:b', device: 'windows', playedAt: nowMs - 60000, listenedSec: 90 };
  const report = options => aggregateStats([a, b, b], { nowMs, tzOffsetMin: 480, includeInsights: true, ...options });
  assert.equal(report().totalSec, 150);
  assert.deepEqual(report().insights, { devices: { windows: 90, android: 60 }, peakDate: '2025-01-01', peakSec: 90 });
  assert.deepEqual(report({ hiddenTracks: [b.trackKey] }).insights.devices, { android: 60 });
  assert.equal(report({ hiddenSources: ['local'] }).insights.peakDate, null);
});
