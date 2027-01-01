import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const stats = require('../core/stats.js');
const { events, nowMs } = require('../core/fixtures/daily-294.json');
test('每日统计按本地午夜划分，去重并排除隐藏和过短播放', () => {
  const opts = { nowMs, tzOffsetMin:480, hiddenTracks:['ne:3'], range:'7d' };
  const { days, recent, previous } = stats.dailyReview(events, opts);
  assert.deepEqual([recent, previous, days.size], [280,110,2]);
  assert.equal(days.has('2026-12-29'), false);
  const day = stats.aggregateStats(days.get('2026-12-31'), { ...opts, includeInsights:true });
  assert.deepEqual([day.totalSec, day.totalPlays, day.topTracks[0].trackKey, day.insights.devices.other], [190,2,'ne:2',70]);
  assert.equal(stats.dailyReview(events.filter(e => e.device === 'android'), opts).recent, 120);
});

test('两台同平台设备同时播放同曲依旧分开，同一设备的补报只计一次', () => {
  const play = (id, offset, listenedSec) => ({ ...events[0], id, playedAt:nowMs + offset, listenedSec });
  const rows = stats.dedupeEvents([
    play('win_aaaaaaaaaaaaaaaa_1', 0, 40), play('win_bbbbbbbbbbbbbbbb_1', 1000, 60),
    play('win_aaaaaaaaaaaaaaaa_2', 2000, 80)
  ]);
  assert.deepEqual(rows.map(row => row.listenedSec), [60,80]);
  assert.equal(stats.dedupeEvents(rows).length, 2);
});
