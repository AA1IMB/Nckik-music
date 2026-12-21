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

  // 4. 切换听歌报告（深色启动首次打开默认黑色，仅保留白色与黑色两种纯色风格）
  await click('#statsModeSeg [data-mode="card"]');
  check('深色主题启动后首次打开报告默认选中黑色', await js(`
    $('#statsCardStyleSeg [data-style="black"]').classList.contains('on')
  `));
  check('报告风格仅保留白色与黑色两种选项', await js(`
    [...$$('#statsCardStyleSeg button')].map(b => b.dataset.style).join(',') === 'white,black'
  `));
  check('极端音源比例 [0.998, 0.001, 0.001] 分布条无负宽且总宽精确', await js(`(() => {
    const w = window.__statsApi.allocateSourceBarWidths([0.998, 0.001, 0.001], 864, 8);
    const sum = w.reduce((a, b) => a + b, 0);
    return w.length === 3 && w.every(x => x >= 7.99) && Math.abs(sum - 864) < 0.05;
  })()`));
  await click('#statsCardStyleSeg [data-style="white"]');
  await click('#statsCardAspectSeg [data-aspect="portrait"]');
  await sleep(200);
  check('竖版白色纯色报告分辨率 1080×1920 且四角底色为纯色 #f6f4ec', await js(`(() => {
    const c = $('#statsShareCanvas');
    if (c.width !== 1080 || c.height !== 1920) return false;
    const ctx = c.getContext('2d');
    const corners = [[4,4],[1075,4],[4,1915],[1075,1915]].map(([x,y]) => [...ctx.getImageData(x,y,1,1).data].slice(0,3).join(','));
    return corners.every(px => px === '246,244,236');
  })()`));
  await capture('win-v24-card-white.png');

  const pngOut = path.join(root, 'annual-report.png');
  const saveRes = await js(`window.api.saveStatsImage({ dataUrl: $('#statsShareCanvas').toDataURL('image/png'), filePath: ${JSON.stringify(pngOut)} })`);
  check('高清 PNG 报告导出成功且非空', saveRes?.ok === true && fs.existsSync(pngOut) && fs.statSync(pngOut).size > 20000, saveRes);

  await click('#statsCardAspectSeg [data-aspect="square"]');
  await click('#statsCardStyleSeg [data-style="black"]');
  await sleep(150);
  check('方形报告自动隐藏无效的音源分布开关', await js("$('#lblCardHideSources').hidden === true && getComputedStyle($('#lblCardHideSources')).display === 'none'"));
  check('方形黑色纯色报告分辨率 1080×1080 且四角底色为纯色 #111115', await js(`(() => {
    const c = $('#statsShareCanvas');
    if (c.width !== 1080 || c.height !== 1080) return false;
    const ctx = c.getContext('2d');
    const corners = [[4,4],[1075,4],[4,1075],[1075,1075]].map(([x,y]) => [...ctx.getImageData(x,y,1,1).data].slice(0,3).join(','));
    return corners.every(px => px === '17,17,21');
  })()`));
  await capture('win-v24-card-black-square.png');

  await click('#statsModeSeg [data-mode="dashboard"]');
  await js("S.settings.theme = 'light'; applyTheme();");
  await sleep(220);
  check('浅色主题下听歌统计弹层背景清晰不透明且无冗余隐私角标', await js(`(() => {
    const bg = getComputedStyle($('#statsModal')).backgroundColor;
    const probe = document.createElement('canvas');
    probe.width = 1; probe.height = 1;
    const pctx = probe.getContext('2d');
    pctx.fillStyle = bg;
    pctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pctx.getImageData(0, 0, 1, 1).data;
    return r > 220 && g > 220 && b > 220 && a >= 215 && !document.querySelector('.stats-privacy-pill');
  })()`));
  await capture('win-v24-dashboard-light.png');

  await click('#btnStatsClose');
  await wait('统计窗口已关闭', "!$('#statsModal').open");

  // 4b. 验证浅色模式下 PEQ 开关按钮无多余边框且几何准确
  await click('#btnSet');
  await js("showSettingsPane('secPlay')");
  await sleep(420);
  const swPeqInfo = await js(`(() => {
    const sw = $('#swPeq');
    const cs = getComputedStyle(sw);
    const r = sw.getBoundingClientRect();
    return { borderTop: cs.borderTopWidth, paddingLeft: cs.paddingLeft, w: Math.round(r.width), h: Math.round(r.height) };
  })()`);
  check('PEQ 开关按钮无默认浏览器边框且尺寸精确',
    swPeqInfo.borderTop === '0px' && swPeqInfo.paddingLeft === '0px' && swPeqInfo.w === 40 && swPeqInfo.h === 23,
    swPeqInfo);
  await js("$('#swPeq').scrollIntoView({ block: 'center' })");
  await sleep(120);
  await capture('win-v24-peq-switch-light.png');
  await js("closeDrawers(); S.settings.theme = 'dark'; applyTheme();");
  await sleep(150);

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
