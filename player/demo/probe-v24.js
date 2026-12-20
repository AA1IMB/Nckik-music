'use strict';

// 在 player 目录运行：node_modules\electron\dist\electron.exe --no-sandbox demo/probe-v24.js
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NCKIK_SKIP_MIGRATION = '1';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nckik-probe-v24-'));
app.setPath('userData', root);
app.setPath('sessionData', root);
app.commandLine.appendSwitch('disable-background-networking');

const errors = [];
let win = null;
let passed = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const js = code => win.webContents.executeJavaScript(code, true);
const click = sel => js(`document.querySelector(${JSON.stringify(sel)}).click(); void 0`);

function check(name, ok, detail) {
  if (!ok) throw new Error(name + (detail !== undefined ? ' · ' + JSON.stringify(detail) : '') + (errors.length ? ' · ' + errors.join(' / ') : ''));
  console.log('通过', ++passed, name);
}

async function wait(name, expr) {
  for (let i = 0; i < 160; i++) {
    if (win && !win.webContents.isLoading() && win.webContents.getURL() && await js(`Boolean(${expr})`)) {
      check(name, true);
      return;
    }
    await sleep(75);
  }
  check(name, false);
}

async function capture(name) {
  const dir = process.env.SHOT_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(dir, name), img.toPNG());
}

async function run() {
  const now = Date.now();
  const DAY = 86_400_000;
  const seedEvents = [
    { id: 'w1', trackKey: 'local:aaa111', title: '落日回声', artist: 'Nckik', album: 'Afterglow', source: 'local', playedAt: now - 3600_000, listenedSec: 218, durationSec: 218, hiRes: true, lossless: true, codec: 'FLAC', device: 'windows' },
    { id: 'w2', trackKey: 'local:aaa111', title: '落日回声', artist: 'Nckik', album: 'Afterglow', source: 'local', playedAt: now - DAY, listenedSec: 218, durationSec: 218, hiRes: true, lossless: true, codec: 'FLAC', device: 'windows' },
    { id: 'w3', trackKey: 'ne:186016', title: '晴天', artist: '周杰伦', album: '叶惠美', source: 'netease', playedAt: now - DAY * 2, listenedSec: 269, durationSec: 269, hiRes: false, lossless: true, codec: 'FLAC', device: 'windows' },
    { id: 'a1', trackKey: 'bil:BV1xx411c7mD:1', title: '夜航星', artist: '不才', album: '', source: 'bilibili', playedAt: now - DAY * 3, listenedSec: 210, durationSec: 250, hiRes: false, lossless: false, codec: 'AAC', device: 'android' },
    { id: 'a2', trackKey: 'qq:001abc', title: '富士山下', artist: '陈奕迅', album: 'What Going On', source: 'qqapp', playedAt: now - DAY * 4, listenedSec: 259, durationSec: 259, hiRes: false, lossless: true, codec: 'FLAC', device: 'android' },
    { id: 'w4', trackKey: 'nd:song_42', title: '安和桥', artist: '宋冬野', album: '安和桥北', source: 'navidrome', playedAt: now - DAY * 5, listenedSec: 250, durationSec: 250, hiRes: true, lossless: true, codec: 'FLAC', device: 'windows' },
    { id: 'w5', trackKey: 'wd:track_99', title: '稻香', artist: '周杰伦', album: '魔杰座', source: 'webdav', playedAt: now - DAY * 6, listenedSec: 223, durationSec: 223, hiRes: true, lossless: true, codec: 'FLAC', device: 'windows' }
  ];
  fs.writeFileSync(path.join(root, 'listening-stats.json'), JSON.stringify({
    version: 1, updatedAt: now, events: seedEvents
  }));
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
    theme: 'dark', glassStyle: 'liquid', muted: true, volume: 0, autoCheckUpdate: false, globalKeys: false
  }));

  app.on('browser-window-created', (_, w) => {
    win ||= w;
    w.webContents.on('console-message', (_, level, message) => { if (level >= 3) errors.push(message); });
  });

  require('../main');
  await wait('应用与听歌统计初始化完成', "typeof S !== 'undefined' && S.stats?.events?.length === 7");
  win.setContentSize(1160, 740);
  win.showInactive();
  await sleep(250);

  // 1. 核对主舞台极简契约与设置 5 分类
  check('主舞台无新增常驻按钮且设置保持 5 分类', await js(`
    $$('#setNav button[data-sec]').length === 5 &&
    !document.querySelector('.stage #btnOpenStats, .ctrl #btnOpenStats, .bar #btnOpenStats')
  `));

  // 2. 通过曲库快捷入口打开听歌统计看板
  await click('#btnLib');
  await wait('曲库抽屉含听歌统计按钮', "$('#dLib').classList.contains('show') && !!$('#btnOpenStats')");
  await click('#btnOpenStats');
  await wait('听歌统计看板打开并渲染 7 条跨源记录', `
    $('#statsModal').open &&
    $('#stTotalPlays').textContent.includes('7') &&
    $('#stStreak').textContent.includes('7') &&
    $('#statsModal').scrollWidth <= $('#statsModal').clientWidth + 1
  `);
  await sleep(250);
  await capture('win-v24-dashboard.png');

  // 3. 验证时间范围切换、榜单切换与隐私筛选隐藏
  await click('#statsRangeSeg [data-range="7d"]');
  check('近 7 天统计正常渲染', await js("$('#stTotalPlays').textContent.includes('7')"));
  await click('#statsRankSeg [data-rank="artists"]');
  check('歌手榜单渲染正常', await js("$('#statsRankList').textContent.includes('周杰伦')"));
  await click('#statsRankSeg [data-rank="tracks"]');
  await click('#btnStatsPrivacy');
  await click('#statsPrivacySources [data-hide-src="bilibili"]');
  check('隐私隐藏哔哩哔哩后播放次数降为 6', await js("$('#stTotalPlays').textContent.includes('6') && !$('#statsSourcesList').textContent.includes('哔哩哔哩')"));
  await click('#btnStatsPrivacyReset');
  check('一键恢复全部隐私筛选', await js("$('#stTotalPlays').textContent.includes('7')"));
  await click('#btnStatsPrivacy');

  // 4. 切换视觉年报（液态玻璃 1080x1920 + 方形 1080x1080 + 导出高清 PNG）
  await click('#statsModeSeg [data-mode="card"]');
  await click('#statsCardStyleSeg [data-style="liquid"]');
  await click('#statsCardAspectSeg [data-aspect="portrait"]');
  await sleep(200);
  check('竖版液态玻璃年报离屏画布分辨率 1080×1920', await js("$('#statsShareCanvas').width === 1080 && $('#statsShareCanvas').height === 1920"));
  await capture('win-v24-card-liquid.png');

  const pngOut = path.join(root, 'annual-report.png');
  const saveRes = await js(`window.api.saveStatsImage({ dataUrl: $('#statsShareCanvas').toDataURL('image/png'), filePath: ${JSON.stringify(pngOut)} })`);
  check('高清 PNG 年报导出成功且非空', saveRes?.ok === true && fs.existsSync(pngOut) && fs.statSync(pngOut).size > 20000, saveRes);

  await click('#statsCardAspectSeg [data-aspect="square"]');
  await click('#statsCardStyleSeg [data-style="frosted"]');
  await sleep(150);
  check('方形毛玻璃年报离屏画布分辨率 1080×1080', await js("$('#statsShareCanvas').width === 1080 && $('#statsShareCanvas').height === 1080"));
  await capture('win-v24-card-square.png');

  await click('#btnStatsClose');
  await wait('统计窗口已关闭', "!$('#statsModal').open");

  // 5. 校验备份导出包含听歌统计且合并幂等，以及设置存储页清空流程
  const backupFile = path.join(root, 'export.nckik-backup.json');
  const expRes = await js(`window.api.exportBackup({ filePath: ${JSON.stringify(backupFile)}, includeStats: true })`);
  check('脱敏备份包含 7 条听歌统计', expRes?.ok === true && expRes?.summary?.statsEvents === 7, expRes);

  await click('#btnSet');
  await js("showSettingsPane('secCache')");
  await wait('设置存储页显示统计摘要', "$('#statsStorageSummary').textContent.includes('7 次有效播放')");
  await click('#btnStatsClear');
  await click('#btnStatsClearYes');
  await wait('清空统计生效', "S.stats.events.length === 0 && $('#statsStorageSummary').textContent.includes('尚无有效播放记录')");

  const impRes = await js(`window.api.importBackup({ filePath: ${JSON.stringify(backupFile)}, mode: 'merge' })`);
  check('合并导入恢复 7 条统计记录', impRes?.ok === true && impRes?.stats?.events?.length === 7, impRes);
  const impAgain = await js(`window.api.importBackup({ filePath: ${JSON.stringify(backupFile)}, mode: 'merge' })`);
  check('重复合并导入严格幂等（仍为 7 条）', impAgain?.ok === true && impAgain?.stats?.events?.length === 7, impAgain);

  check('全程无渲染层控制台报错', errors.length === 0, errors);
  console.log(`probe-v24 全部通过 · ${passed} 项`);
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
}).finally(() => {
  try { win?.destroy(); } catch {}
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  app.exit(process.exitCode || 0);
});
