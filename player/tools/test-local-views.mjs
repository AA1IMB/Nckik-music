import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
for (const name of ['lyrics', 'queue', 'solar', 'cue', 'palette', 'theme', 'replaygain', 'peq', 'library-index']) require('../core/' + name);

function element() {
  return {
    children: [], dataset: {}, classList: { add() { }, toggle() { }, remove() { }, contains: () => false },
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
  window: { NckikCore: globalThis.NckikCore }, NckikCore: globalThis.NckikCore,
  Audio: class { }, ResizeObserver: class { observe() { } }, devicePixelRatio: 2, innerWidth: 1100, document, navigator: {}
});
const run = code => runInContext(code, ctx);
for (const name of ['state', 'theme-rhythm', 'lyrics-stage', 'library-view', 'playlists', 'playback-engine']) {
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
