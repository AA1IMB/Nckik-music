'use strict';

// 在 player 目录运行：node_modules\electron\dist\electron.exe --no-sandbox demo/probe-v25.js
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NCKIK_SKIP_MIGRATION = '1';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nckik-probe-v25-'));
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
  check(name, false, { url: win?.webContents.getURL(), loading: win?.webContents.isLoading(), errors });
}

async function run() {
  const files = ['甲', '乙'].map(title => {
    const file = path.join(root, title + '.wav');
    fs.copyFileSync(path.join(__dirname, 'demo.wav'), file);
    return { title, path: file, album: title, artist: '探针', codec: 'WAV', duration: 42 };
  });
  fs.writeFileSync(path.join(root, 'library.json'), JSON.stringify(files));
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
    autoCheckUpdate: false, globalKeys: false, volume: 0.64, muted: true, playMode: 'seq',
    playlist: files.map(t => ({ ...t, id: t.path })), peq: { devicePresets: { legacy: 'flat' } }
  }));
  app.on('browser-window-created', (_, w) => {
    win ||= w;
    w.webContents.on('did-finish-load', () => console.log('页面加载完成'));
    w.webContents.on('console-message', (_, level, message) => { if (level >= 3) errors.push(message); });
    w.webContents.on('did-fail-load', (_, code, msg) => errors.push(code + ' ' + msg));
  });
  require('../main');
  await wait('曲库与设置初始化', "typeof S !== 'undefined' && S.q.length === 2 && window.P2 && $('#sleepSet').onclick");
  win.setContentSize(860, 560);
  win.showInactive();
  await click('#btnSet');
  await click('#setNav [data-sec="secPlay"]');
  await sleep(350);
  check('主舞台按钮与设置五分类保持原样', await js(`
    $$('.bar button,.stage button,.ctrl button').map(b=>b.id).join(' ') ===
    'btnLib btnIdn btnSet btnMini wFs wMin wMax wClose btnLyrEmptyMatch btnLyrMinus btnLyrReset btnLyrPlus btnLyrMatch btnPl btnMode btnPrev btnPlay btnNext btnVol btnFmt btnDev' &&
    $$('#setNav button').map(b=>b.dataset.sec).join() === 'secTheme,secAcc,secPlay,secCache,secAbout'
  `));
  check('最小窗口完整显示播放设置且无横向溢出', await js(`(() => {
    const pane = $('#pane-secPlay');
    return pane.offsetWidth > 0 && pane.scrollWidth <= pane.clientWidth + 1 &&
      'rgTargetLufs scanMissing scanAll scanCancel scanProgress scanText crossfadeSec crossfadeSameAlbumGapless fadeOnPause deviceProfilesEnabled deviceSafeVolumeCap deviceSafeVolumeMax rememberDevice deviceProfiles sleepMinutes sleepSet sleepExtend'.split(' ').every(id => pane.querySelector('#' + id)) &&
      $$('#fadeSettings,#deviceScenes,.scene-minutes').every(e => e.scrollWidth <= e.clientWidth + 1);
  })()`));
  check('响度目标切换与淡变滑条', await js(`(() => {
    const target = $('#rgTargetLufs'), range = $('#crossfadeSec');
    if (target.value !== '-18' || range.value !== '0' || !$('#fadeOnPause').checked) return false;
    target.value = '-14'; target.onchange();
    range.value = '2'; range.oninput();
    return S.settings.rgTargetLufs === -14 && S.settings.crossfadeSec === 2 && $('#crossfadeSecVal').value === '2 秒';
  })()`));
  check('位完美信号链旁路提示', await js(`(() => {
    const before = S.excl;
    S.excl = { ...before, active: true, info: { bitPerfect: true } };
    try { return audioPathText(S.tracks[0]).includes('位完美直通已旁路淡变'); }
    finally { S.excl = before; }
  })()`));
  check('迁移与记忆当前输出配置', await js(`(() => {
    if (S.settings.deviceProfiles.legacy?.peqPresetId !== 'flat') return false;
    S.settings.volume = .64; S.settings.replayGain = 'track';
    $('#rememberDevice').click();
    return Object.values(S.settings.deviceProfiles).some(p => p.volume === .64 && p.replayGain === 'track');
  })()`));
  check('模拟 USB 安全限幅与已知设备恢复', await js(`(() => {
    S.settings.volume = .85; S.settings.replayGain = 'off';
    restoreDeviceScene('新 USB DAC', true);
    if (S.settings.volume !== .45) return false;
    restoreDeviceScene(peqDeviceName(false));
    return S.settings.volume === .64 && S.settings.replayGain === 'track';
  })()`));
  await click('#deviceProfiles button');
  check('删除设备时同步移除 PEQ 绑定', await js("Object.keys(S.settings.deviceProfiles).length === 1 && !S.settings.peq.devicePresets[peqCore.deviceName(peqDeviceName(false))]"));
  await click('#scanAll');
  await wait('实测扫描进度与写回同步', "S.tracks.every(t=>Number.isFinite(t.rg?.tg)) && $('#scanCancel').hidden");
  check('主进程曲库缓存同步', await js("window.api.getLibrary().then(l=>l.every(t=>Number.isFinite(t.rg?.ag)))"));
  await js("playAt(0); void 0");
  await wait('混音播放开始', '!audio.paused && audio.duration > 5');
  await js('pbSeek(audio.duration - 1.8)');
  await wait('曲末双音频交叉播放', 'overlap?.ready && overlap.media.volume > 0 && !audio.paused');
  await wait('交接播放头连续', 'S.i === 1 && !audio.paused && audio.currentTime > .5 && !overlap');
  await js("$('#sleepMinutes').value = 3; $('#sleepSet').click(); void 0");
  check('自定义定时 3 分钟', await js("Math.abs(P2.sleepEndAt-Date.now()-180000)<2000 && !$('#sleepExtend').hidden"));
  await click('#sleepExtend');
  check('延长 10 分钟', await js('Math.abs(P2.sleepEndAt-Date.now()-780000)<3000'));
  await js('window.before25 = audio.volume; P2.state.sleepEndAt = Date.now() + 7500; void 0');
  await sleep(300);
  check('剩余 7.5 秒时按 15 秒曲线淡出', await js('before25 > 0 && Math.abs(audio.volume/before25-NckikCore.playbackFade.sleepFadeGain((P2.sleepEndAt-Date.now())/1000,15))<.025'));
  await js('P2.setSleep("track")');
  check('改为播完当前曲立即恢复音量', await js('audio.volume === before25'));
  await js('P2.setSleep(1); P2.state.sleepEndAt = Date.now() + 2500; void 0');
  await sleep(250);
  await js('P2.state.sleepEndAt = Date.now() - 1; void 0');
  await sleep(300);
  check('到期暂停并恢复原音量', await js('audio.paused && audio.volume === before25 && P2.sleepMode === "off"'));
  check('渲染层无错误', errors.length === 0, errors);
  console.log('probe-v25 全部通过 · ' + passed + ' 项');
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
}).finally(() => {
  try { win?.destroy(); } catch {}
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  app.exit(process.exitCode || 0);
});
