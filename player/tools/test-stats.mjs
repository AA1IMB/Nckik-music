import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const statsCore = require('../core/stats.js');
const { localBackupId } = require('../core/playlist-codec.js');
const { createHash } = require('node:crypto');

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failed++;
    console.error('  ✗ ' + name + '\n' + (err.stack || err));
  }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nckik-stats-test-'));
const statsPath = path.join(tmpDir, 'listening-stats.json');

// 模拟 electron 模块（仅测试 stats-ipc.js，不触发 Electron 运行时）
const handlers = new Map();
const syncHandlers = new Map();
const Module = require('node:module');
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      ipcMain: {
        handle: (ch, fn) => handlers.set(ch, fn),
        on: (ch, fn) => syncHandlers.set(ch, fn)
      },
      dialog: {
        showSaveDialog: async () => ({ canceled: true })
      }
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

const { createStatsIpc } = require('../main/stats-ipc.js');
const statsIpc = createStatsIpc({ paths: { statsPath }, win: null });
statsIpc.registerStatsIpc();

try {
  await check('IPC 全部通道注册完整', () => {
    for (const ch of ['stats:get', 'stats:record', 'stats:clear', 'stats:saveImage']) {
      assert.equal(typeof handlers.get(ch), 'function', '缺少 ' + ch);
    }
    assert.equal(typeof syncHandlers.get('stats:record-sync'), 'function');
  });

  await check('本地绝对路径自动转换为可移植 local:<sha256> 指纹且不落盘原始路径', async () => {
    const localPath = 'D:\\SecretUser\\Music\\晴天.flac';
    const expectedKey = localBackupId(
      { path: localPath, title: '晴天', artist: '周杰伦', album: '叶惠美', duration: 269 },
      text => createHash('sha256').update(text).digest('hex')
    );
    const res = await handlers.get('stats:record')(null, {
      id: 'win_test_1',
      trackKey: localPath,
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      source: 'local',
      playedAt: 1734700000000,
      listenedSec: 120,
      durationSec: 269,
      hiRes: true,
      codec: 'FLAC'
    });
    assert.equal(res.ok, true);
    assert.equal(res.recorded, true);
    assert.equal(res.event.trackKey, expectedKey);
    const rawDisk = fs.readFileSync(statsPath, 'utf8');
    assert.equal(rawDisk.includes('SecretUser'), false, '磁盘文件中绝对不能出现本地路径');
    assert.equal(rawDisk.includes(expectedKey), true);
  });

  await check('同 eventId 续报更长听歌时长时幂等更新而不重复计次', async () => {
    const res = await handlers.get('stats:record')(null, {
      id: 'win_test_1',
      trackKey: 'D:\\SecretUser\\Music\\晴天.flac',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      source: 'local',
      playedAt: 1734700000000,
      listenedSec: 269,
      durationSec: 269,
      hiRes: true,
      codec: 'FLAC'
    });
    assert.equal(res.ok, true);
    assert.equal(res.totalEvents, 1);
    const store = await handlers.get('stats:get')();
    assert.equal(store.events.length, 1);
    assert.equal(store.events[0].listenedSec, 269);
  });

  await check('无效短播放被自动忽略', async () => {
    const res = await handlers.get('stats:record')(null, {
      trackKey: 'ne:999',
      title: '跳过试听',
      playedAt: 1734700500000,
      listenedSec: 8,
      durationSec: 240
    });
    assert.equal(res.ok, true);
    assert.equal(res.recorded, false);
    const store = await handlers.get('stats:get')();
    assert.equal(store.events.length, 1);
  });

  await check('跨端合并保持幂等并保留双端事件', async () => {
    const incoming = {
      version: 1,
      updatedAt: 1734700900000,
      events: [
        {
          id: 'and_test_1', trackKey: 'ne:186016', title: '夜曲', artist: '周杰伦', album: '十一月的萧邦',
          source: 'netease', playedAt: 1734700800000, listenedSec: 226, durationSec: 226,
          hiRes: false, lossless: true, codec: 'FLAC', device: 'android'
        }
      ]
    };
    const merged1 = await statsIpc.mergeIncomingStats(incoming, 'merge');
    assert.equal(merged1.events.length, 2);
    const merged2 = await statsIpc.mergeIncomingStats(incoming, 'merge');
    assert.equal(merged2.events.length, 2);
    assert.deepEqual(merged2.events, merged1.events);
  });

  await check('saveImage 校验 PNG 文件头并成功落盘，拒绝伪造载荷', async () => {
    const fake = await handlers.get('stats:saveImage')(null, {
      dataUrl: 'data:image/png;base64,' + Buffer.from('not-a-png-header-at-all-000000000000').toString('base64'),
      filePath: path.join(tmpDir, 'bad.png')
    });
    assert.equal(fake.ok, false);

    // 合法最小 1x1 PNG
    const validPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex'
    );
    const outFile = path.join(tmpDir, 'report.png');
    const ok = await handlers.get('stats:saveImage')(null, {
      dataUrl: 'data:image/png;base64,' + validPng.toString('base64'),
      filePath: outFile
    });
    assert.equal(ok.ok, true);
    assert.equal(fs.existsSync(outFile), true);
    assert.equal(fs.statSync(outFile).size, validPng.length);
  });

  await check('清空统计返回空记录并写盘', async () => {
    const res = await handlers.get('stats:clear')();
    assert.equal(res.ok, true);
    assert.equal(res.store.events.length, 0);
    const store = await handlers.get('stats:get')();
    assert.equal(store.events.length, 0);
  });

  await check('sync 写盘通道正常生效', () => {
    const ev = { returnValue: null };
    syncHandlers.get('stats:record-sync')(ev, {
      id: 'sync_1', trackKey: 'bil:BV1xx411c7mD:1', title: '同步落盘测试', artist: 'UP',
      playedAt: Date.now() + 1, listenedSec: 60, durationSec: 120
    });
    assert.equal(ev.returnValue, true);
    assert.equal(statsIpc.readStatsStore().events.length, 1);
    assert.equal(statsCore.normalizeSource('', statsIpc.readStatsStore().events[0].trackKey), 'bilibili');
  });
  await check('清空后重启、补报和重复同步均不回流，只有确认才能导入', async () => {
    const old = { ...require('../core/fixtures/daily-294.json').events[0], playedAt: Date.now() - 60000 };
    const { store: empty } = await handlers.get('stats:clear')();
    const fresh = { ...old, id: 'new_record295', playedAt: empty.updatedAt + 1000 };
    const remote = { events: [old, fresh] };
    const reboot = createStatsIpc({ paths: { statsPath } });
    reboot.registerStatsIpc();
    assert.equal((await reboot.recordEvent(old)).recorded, false);
    const sync = () => reboot.mergeIncomingStats(remote);
    const get = handlers.get('stats:get');
    const review = handlers.get('stats:review');
    assert.deepEqual((await sync()).events.map(e => e.id), [fresh.id]);
    assert.equal('clearedAt' in reboot.readStatsStore(), false);
    const first = (await get()).review;
    assert.equal(first.count, 1);
    await sync();
    assert.equal(await review(null, first.token, true), false);
    assert.equal(await review(null, (await get()).review.token, false), true);
    assert.equal((await get()).events.length, 1);
    await sync();
    assert.equal(await review(null, (await get()).review.token, true), true);
    assert.equal((await sync()).events.length, 2);
    assert.equal((await get()).review, null);
    await reboot.clearStats();
    await reboot.mergeIncomingStats({ events: [old, { ...fresh, playedAt: Date.now() + 3600000 }] });
    const stale = (await get()).review;
    assert.equal(stale.count, 2);
    await reboot.clearStats();
    assert.equal(await review(null, stale.token, true), false);
    assert.equal((await get()).events.length, 0);
  });
} finally {
  Module._load = origLoad;
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

await check('只隐藏音源也应显示筛选数量', () => {
  const hint = {};
  const script = fs.readFileSync(new URL('../renderer/modules/stats-view.js', import.meta.url), 'utf8');
  runInNewContext(script + "\nstatsUi.hiddenSources.add('local'); renderPrivacyPanel();", {
    window: { NckikCore: { stats: statsCore } },
    $: id => id === '#statsPrivacyHint' ? hint : null
  });
  assert.match(hint.textContent, /0 首曲目、1 个音源/);
});

console.log(`听歌统计与主进程 IPC · ${passed} 通过 / ${failed} 失败`);
if (failed) process.exitCode = 1;
