import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);
for (const name of ['lyrics', 'queue', 'solar', 'cue', 'palette', 'theme', 'replaygain']) require('../core/' + name);
const scripts = await Promise.all(['state', 'playback-engine', 'settings-shell'].map(name =>
  readFile(new URL('../renderer/modules/' + name + '.js', import.meta.url), 'utf8')));

function player(mode, index, count = 4) {
  const calls = [], messages = [];
  const api = {
    neUrl(id) {
      const request = Promise.withResolvers();
      calls.push({ id, ...request });
      return request.promise;
    },
    mediaUrl: async id => id
  };
  const noop = () => {};
  const ctx = createContext({
    window: { api, NckikCore: { ...globalThis.NckikCore, queue: {
      ...globalThis.NckikCore.queue,
      pickShuffleId: (...args) => globalThis.NckikCore.queue.pickShuffleId(...args, () => 0)
    } } }, performance, setTimeout, clearTimeout,
    Audio: class { currentTime = 44; paused = true; load() {} async play() {} },
    curQuality: () => 'high', favoriteId: id => id, plItems: () => state.settings.playlist,
    notify: msg => messages.push(msg), noop, stopRhythm: noop, finishLyricMatch: noop,
    renderLyrics: noop, setLyrHint: noop, paintMeta: noop, markCurrent: noop, applyTheme: noop,
    loadArt: async () => null, playbackCover: () => '', setAccent: noop, navigator: {}
  });
  for (const script of scripts) runInContext(script, ctx);
  const run = code => runInContext(code, ctx);
  const state = run('toast = notify; renderFrameOnce = noop; readPlaybackLyrics = noop; S');
  state.settings = { playMode: mode, volume: 1, playlist: Array.from({ length: count },
    (_, i) => ({ id: 'ne:' + (i + 1), title: '曲目' + (i + 1) })) };
  state.i = index;
  run('rebuildQueue()');
  return { state, run, api, calls, messages };
}

test('超过三秒直接切上一首，播放头不归零', async () => {
  const { run, state, calls } = player('seq', 2);
  const p = run('prev()');
  assert.equal(run('pbTime()'), 44);
  assert.equal(calls[0].id, 2);
  calls[0].resolve({ ok: true });
  await p;
  assert.equal(state.i, 1);
});

test('连点、逆向切换和乱序返回只提交最新目标，旧曲结束不抢占', async () => {
  const { run, state, calls, messages } = player('seq', 0);
  const first = run('errStreak = 3; next()');
  const second = run('next()');
  calls[0].reject(new Error('过期'));
  await first;
  run('onSharedTrackEnded()');
  assert.equal(run('errStreak'), 0);
  assert.equal(state.i, 0);
  const third = run('next()');
  const last = run('prev()');
  assert.deepEqual(calls.map(c => c.id), [2, 3, 4, 3]);
  for (const call of calls) call.resolve({ ok: true });
  await Promise.all([second, third, last]);
  assert.equal(state.i, 2);
  assert.equal(run('pendingQueueIndex'), -1);
  assert.deepEqual(messages, []);
});

test('单曲手动循环、随机空历史和单首重播', async () => {
  for (const [mode, at, count, cmd, target] of [
    ['one', 3, 4, 'next()', 0], ['one', 0, 4, 'prev()', 3],
    ['shuffle', 0, 4, 'prev()', 3], ['shuffle', 0, 1, 'next()', 0]
  ]) {
    const { run, state, calls } = player(mode, at, count);
    const p = run(cmd);
    assert.equal(calls[0].id, target + 1);
    calls[0].resolve({ ok: true });
    await p;
    assert.equal(state.i, target);
  }
});

test('空队列和顺序边界提示', () => {
  const { run, messages } = player('seq', 0, 1);
  run('prev(); next(); S.q = []; prev(); next()');
  assert.deepEqual(messages, ['已经是第一首', '已经是最后一首', '播放列表为空，请先添加歌曲', '播放列表为空，请先添加歌曲']);
});

test('随机排除失效池项，历史记录待播下标，重排按歌曲定位', async () => {
  const { run, state, calls } = player('shuffle', 0);
  run("S.shufPool = new Set(['无效', 'ne:2', 'ne:3']); S.shufFail.set('ne:2', 2); S.shufFail.set('ne:3', 2)");
  const a = run('next()'), b = run('next()');
  assert.deepEqual([...state.hist], [0, 1]);
  const c = run('prev()');
  assert.equal(run("S.settings.playlist.reverse(); rebuildQueue('id'); pendingQueueIndex"), 2);
  for (const call of calls) call.resolve({ ok: true });
  await Promise.all([a, b, c]);
  assert.equal(state.i, 2);
});

test('预检失败跳过，媒体地址异常有提示，随后仍可切歌', async () => {
  const { run, calls, api, messages } = player('seq', 0);
  api.mediaUrl = async () => { throw new Error('地址失效'); };
  const p = run('next()');
  calls[0].resolve({ ok: false, error: { code: 'NE_UNAVAILABLE', message: '该曲目暂无版权或已下架' } });
  await p;
  assert.equal(calls[1].id, 3);
  calls[1].resolve({ ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(messages[0], /无版权/);
  assert.match(messages[1], /地址失效/);
  assert.equal(run('pendingQueueIndex'), -1);
  const last = run('next()');
  calls[2].reject(new Error('网络超时'));
  await last;
  assert.equal(run('pendingQueueIndex'), -1);
});

test('无响应的预检超时释放游标，迟到的成功结果不能写回', async () => {
  const { run, calls, state, messages } = player('seq', 2);
  await run('setTimeout = fn => { fn(); return 0; }; next()');
  assert.match(messages[0], /网络超时/);
  assert.equal(run('pendingQueueIndex'), -1);
  calls[0].resolve({ ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.i, 2);
});

test('删除待播曲目后从原播放头重新步进', async () => {
  const { run, state, calls } = player('seq', 0);
  const stale = run('next()');
  run("S.settings.playlist.splice(1, 1); rebuildQueue('id')");
  assert.equal(run('pendingQueueIndex'), -1);
  const live = run('next()');
  assert.deepEqual(calls.map(call => call.id), [2, 3]);
  for (const call of calls) call.resolve({ ok: true });
  await Promise.all([stale, live]);
  assert.equal(state.i, 1);
});

test('上一首无版权时继续向前找，不重播原曲', async () => {
  const { run, state, calls } = player('seq', 3);
  const request = run('prev()');
  calls[0].resolve({ ok: false, error: { code: 'NE_UNAVAILABLE' } });
  await request;
  assert.deepEqual(calls.map(call => call.id), [3, 2]);
  calls[1].resolve({ ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.i, 1);
});

test('删除已预排的下一首后清除独占预载，保留当前播放位置', async () => {
  const { run, state } = player('seq', 0);
  run(await readFile(new URL('../renderer/modules/playlists.js', import.meta.url), 'utf8'));
  run("plSave = renderPl = noop; S.excl.queuedKey = '1|ne:2'");
  await run("plRemove('ne:2')");
  assert.equal(state.i, 0);
  assert.equal(state.q[1].id, 'ne:3');
  assert.equal(state.excl.queuedKey, '');
});

test('没有播放权限时保留音源返回的具体原因，不误报无版权', async () => {
  const { run, calls, messages } = player('seq', -1, 1);
  const job = run('playAt(0)');
  calls[0].resolve({ ok: false, error: { code: 'NE_UNAVAILABLE', message: '当前账号没有这首的播放权限（可能需要会员）' } });
  await job;
  assert.match(messages[0], /播放权限/);
  assert.doesNotMatch(messages[0], /无版权/);
});
