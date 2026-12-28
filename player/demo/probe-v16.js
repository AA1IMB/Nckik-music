'use strict';

/* 使用 player/node_modules/electron/dist/electron.exe player/demo/probe-v16.js 运行。 */
const { app, BrowserWindow, dialog, ipcMain, net, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { isDeepStrictEqual, promisify } = require('node:util');
const { DEFAULT_CUSTOM_THEME } = require('../core/theme');
const pkg = require('../package.json');

const prefix = 'nckik-v16-';
const restartArg = process.argv.indexOf('--probe-font-restart');
const isRestart = restartArg !== -1;
const execFileAsync = promisify(execFile);
// 探针专用合成字体，只含一个三角形测试字形，TTF 与 WOFF2 来自同一份字形数据。
const fontSamples = {
  ttf: [
    'AAEAAAAKAIAAAwAgT1MvMkU5RcUAAAEoAAAAYGNtYXAADACUAAABkAAAADRnbHlmAwE7wwAAAcwAAAAaaGVhZC4K8PgAAACsAAAA',
    'NmhoZWEHIgNiAAAA5AAAACRobXR4BEAAAAAAAYgAAAAGbG9jYQANAAAAAAHEAAAABm1heHAABAAFAAABCAAAACBuYW1lAqLMTwAA',
    'AegAAAEpcG9zdAAoAAAAAAMUAAAAJgABAAAAAQAAnHoVsF8PPPUAAwQAAAAAAOV6VoAAAAAA5XpWgABAAAADwAMAAAAAAwACAAAA',
    'AAAAAAEAAAMg/yAAAAQAAEAAQAPAAAEAAAAAAAAAAAAAAAAAAAABAAEAAAACAAMAAQAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwQA',
    'AZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAPz8/PwAAAEEAQQMg/yAAAAMgAOAA',
    'AAAAAAAAAAAAAAAAAAAgAAAEAAAAAEAAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQAIAAAAAQABAABAAAAQf//AAAAQf///8AAAQAA',
    'AAAAAAAAAA0AAAABAEAAAAPAAwAAAgAAMwEBQAHAAcADAP0AAAAAAAAMAJYAAQAAAAAAAQAFAAAAAQAAAAAAAgAHAAUAAQAAAAAA',
    'AwANAAwAAQAAAAAABAANAAwAAQAAAAAABQALABkAAQAAAAAABgANACQAAwABBAkAAQAKADEAAwABBAkAAgAOADsAAwABBAkAAwAa',
    'AEkAAwABBAkABAAaAEkAAwABBAkABQAWAGMAAwABBAkABgAaAHlQcm9iZVJlZ3VsYXJQcm9iZSBSZWd1bGFyVmVyc2lvbiAxLjBQ',
    'cm9iZS1SZWd1bGFyAFAAcgBvAGIAZQBSAGUAZwB1AGwAYQByAFAAcgBvAGIAZQAgAFIAZQBnAHUAbABhAHIAVgBlAHIAcwBpAG8A',
    'bgAgADEALgAwAFAAcgBvAGIAZQAtAFIAZQBnAHUAbABhAHIAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAA',
    'JAAA'
  ].join(''),
  woff2: [
    'd09GMgABAAAAAAFkAAoAAAAAAzwAAAEbAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAANAocNgE2AiQDBgsGAAQgBYIpByYbmALg',
    'ngU52WkKpzqFJiy2+2VTPJkQzz9/qOf+9zImpZMmSLgbrOIlnVTjmlRr5Ryd+yI4kJU3ztYaVTS2ka4erAr433IHT7+WcHTivxTb',
    'kraAQssjSCB8i7AtoLzXk73YFdurIYiSF1XLl4nmIeDHYxDyzCg4AFQXfgQAXEAYKOxQwQ5zAWkteD6MixMAAzSCwhTQgNTqtda/',
    'XwSC8Hbt/kLy/7wa/D5f7j1B9VNQBgjLz5onei3gmKfhCcZQAgaRuvaNAmKCMdXMREDZWCeyMbFypk9t3KDSC7G0B4atW5RzpmxM',
    'HEsXU+ful2VM8k9UVMHyBdr2vFj0nBWyLEaJnCNX2nVi6AH/BnKLVW00ABKeOBzjBgilZrkBAAA='
  ].join(''),
};
const sections = ['secTheme', 'secPlay', 'secAudio', 'secLyrics', 'secLibrary', 'secAcc', 'secLink', 'secCache', 'secAbout'];
const stageButtons = [
  'btnLib', 'btnIdn', 'btnSet', 'btnMini', 'wFs', 'wMin', 'wMax', 'wClose',
  'npArtist', 'npAlbum', 'btnLyrEmptyMatch', 'btnLyrMinus', 'btnLyrReset', 'btnLyrPlus', 'btnLyrMatch',
  'btnPl', 'btnMode', 'btnPrev', 'btnPlay', 'btnNext', 'btnVol', 'btnFmt', 'btnDev'
];
const errors = [], telemetryCalls = [];
const json = JSON.stringify;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let tmp, profile, win, track, photo, otherPhoto, fonts, openPath, openOptions, savePath, watchdog, finishing;
let passed = 0, lyricFetchCount = 0;
const file = name => path.join(tmp, name);
const read = filePath => JSON.parse(fs.readFileSync(filePath, 'utf8'));
const js = code => win.webContents.executeJavaScript(code, true);
const click = selector => js(`$(${json(selector)}).click(); void 0`);
const segment = (id, value) => click(`#${id} button[data-value="${value}"]`);
const toggleEffect = effect => click(`#segRhythmStyle button[data-effect="${effect}"]`);
const input = (id, value, event = 'input') =>
  js(`(() => { const el = $(${json('#' + id)}); el.value = ${json(String(value))}; el.dispatchEvent(new Event(${json(event)}, { bubbles: true })); })()`);
const css = key => `getComputedStyle(document.body).getPropertyValue(${json('--' + key)}).trim()`;
const active = (id, value) => `$(${json('#' + id + ' .on')})?.dataset.value === ${json(value)}`;
const effectNames = ['ambient', 'bars', 'ring'];
const selectedEffects = selected => `$$('#segRhythmStyle button').every(button => {
  const on = ${json(selected)}.includes(button.dataset.effect);
  return button.getAttribute('aria-pressed') === String(on) && button.classList.contains('on') === on
    && S.settings.customTheme.rhythm.effects[button.dataset.effect] === on;
})`;
const faceCount = "[...document.fonts].filter(face => face.family === 'NckikImportedFont').length";
const systemFont = `(${faceCount}) === 0 && !${css('font-ui')}.includes('NckikImportedFont')
  && $('#aboutFont').textContent.startsWith('系统默认')`;
const importedFont = filePath => `S.settings.customTheme.fontFile === ${json(filePath)}
  && (${faceCount}) === 1 && document.fonts.check('14px NckikImportedFont', 'A')
  && getComputedStyle($('#btnSet')).fontFamily.includes('NckikImportedFont')
  && $('#themeFontName').textContent === ${json(path.basename(filePath))}
  && $('#aboutFont').textContent === ${json('已导入（' + path.basename(filePath) + '）')}`;

class ProbeFailure extends Error {}
function check(name, ok, detail) {
  if (!ok) throw new ProbeFailure(name + (detail === undefined ? '' : ' · ' + json(detail)));
  passed++;
  console.log('  ✓ ' + name);
}

async function until(predicate, timeout = 6500) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await sleep(60);
  }
  return false;
}

async function expect(name, expression, timeout) {
  const ok = await until(() => js('Boolean(' + expression + ')'), timeout);
  const detail = ok ? undefined : await js(`({
    hoverEvents: window.__hoverEvents, hidden: document.hidden, tiltEnabled: coverTiltEnabled(), tiltX: coverTilt.x, tiltY: coverTilt.y,
    pane: $('#setNav .on')?.dataset.sec, src: audio.currentSrc, paused: audio.paused, mediaError: audio.error?.message,
    backend: rhythm.backend, audioContext: rhythm.context?.state, bodyClasses: document.body.className,
    bass: ${css('rhy-bass')}, glow: ${css('rhy-glow')}, theme: S.settings?.customTheme, status: $('#themeStatus').textContent,
    fontReadout: $('#themeFontName').textContent, aboutFont: $('#aboutFont').textContent
  })`).catch(() => undefined);
  check(name, ok, detail);
}

function wave() {
  const rate = 48000, frames = rate * 90;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) {
    const phase = 2 * Math.PI * i / rate;
    wav.writeInt16LE(Math.round(8500 * Math.sin(375 * phase) + 3800 * Math.sin(9000 * phase)), 44 + i * 2);
  }
  return wav;
}

function prepare() {
  process.env.NCKIK_SKIP_MIGRATION = '1';
  for (const key of ['SHOT', 'SHOT_T', 'SHOT_OPEN', 'SHOT_DPR']) delete process.env[key];
  // 避免其他窗口遮挡离线探针时，Chromium 冻结动画。显式隐藏和恢复仍由测试窗口控制。
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  for (const flag of ['disable-backgrounding-occluded-windows', 'disable-background-networking', 'disable-http-cache', 'disable-gpu-shader-disk-cache', 'no-proxy-server']) {
    app.commandLine.appendSwitch(flag);
  }
  const tempRoot = fs.realpathSync(os.tmpdir());
  tmp = isRestart ? fs.realpathSync(process.argv[restartArg + 1]) : fs.mkdtempSync(path.join(tempRoot, prefix));
  if (path.dirname(tmp) !== tempRoot || !path.basename(tmp).startsWith(prefix)) throw new Error('临时目录路径校验失败');
  profile = file(isRestart ? 'restart-data' : 'user-data');
  const chromium = file(isRestart ? 'restart-chromium' : 'chromium');
  fs.mkdirSync(profile);
  fs.mkdirSync(chromium);
  app.setPath('userData', profile);
  app.setPath('sessionData', chromium);
  fonts = { ttf: file('本机字体.ttf'), woff2: file('本机字体.woff2') };
  if (isRestart) {
    for (const name of ['settings.json', 'library.json']) fs.copyFileSync(file(path.join('user-data', name)), path.join(profile, name));
  } else {
    prepareFiles();
  }
  const offline = () => Promise.reject(new Error('离线探针已拦截外网请求'));
  globalThis.fetch = net.fetch = offline;
  app.once('ready', () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_req, respond) => respond({ cancel: true }));
  });
  dialog.showOpenDialog = async (_window, options) => {
    openOptions = options;
    return { canceled: !openPath, filePaths: openPath ? [openPath] : [] };
  };
  dialog.showSaveDialog = async () => ({ canceled: !savePath, filePath: savePath });
}

function prepareFiles() {
  track = { path: file('离线探针.wav'), title: '离线探针', artist: '本机', album: '测试专辑', duration: 90, source: 'local' };
  fs.writeFileSync(track.path, wave());
  fs.writeFileSync(track.path.replace(/\.wav$/, '.lrc'), '[00:00.00]离线测试歌词\n[00:03.00]下一句\n');
  photo = file('本机背景.png');
  otherPhoto = file('另一本机背景.png');
  for (const target of [photo, otherPhoto]) fs.copyFileSync(path.join(__dirname, 'demo.png'), target);
  for (const [format, target] of Object.entries(fonts)) fs.writeFileSync(target, Buffer.from(fontSamples[format], 'base64'));
  fs.writeFileSync(path.join(profile, 'library.json'), json([track]));
  fs.writeFileSync(path.join(profile, 'settings.json'), json({
    theme: 'dark', globalKeys: false, autoCheckUpdate: false, autoSyncDirs: false, volume: .15,
    closeAction: 'exit', playlist: [{ ...track, id: track.path }]
  }));
}

function mockNativePlayback() {
  const result = () => ({ ok: true });
  const handlers = {
    'lyric:search': () => ({ok: true, items: [
      {...track, title:'离线探针 Live', source:'qqapp', key:'qq:test'},
      {...track, source:'netease', key:'ne:1'}
    ]}),
    'health:cover': (_e, key) => key === 'ne:1' ? 'data:image/png;base64,' + fs.readFileSync(photo).toString('base64') : null,
    'lyric:fetchCandidate': () => { lyricFetchCount++; return {ok:true,text:'[00:00]仅原文',tr:''}; },
    'excl:status': () => ({ ok: true, available: true }), 'excl:devices': () => ({ ok: true, devices: [] }),
    'excl:load': (_e, args) => ({ ok: true, pos: args.seekTo, duration: 90, hwRate: 48000, hwBits: 16 }),
    'excl:pause': result, 'excl:play': result, 'excl:stop': result,
    'excl:volume': result, 'excl:clear-next': result,
    'excl:telemetry': (_e, enabled) => { telemetryCalls.push(enabled); return result(); }
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, handler);
  }
}

// 用黑白与高饱和色块验证实际合成结果，不读取用户封面或桌面。
async function probeGlass() {
  const before = await js(`(() => {
    const b = document.body;
    const saved = [S.settings.glassStyle, S.settings.theme, b.classList.contains('low-motion')];
    const field = document.createElement('div');
    field.id = 'probeGlass';
    field.style.cssText = 'position:fixed;inset:0;z-index:99999;background:linear-gradient(90deg,#000 25%,#fff 25% 50%,red 50% 75%,blue 75%)';
    const panel = document.createElement('div');
    panel.className = 'pop';
    panel.style.cssText = 'display:block;position:absolute;inset:5%;animation:none;transition:none;--liquid-tint:30%';
    field.append(panel);
    b.append(field);
    S.settings.glassStyle = 'liquid';
    b.classList.remove('low-motion');
    return saved;
  })()`);
  try {
    for (const tone of ['dark', 'light']) {
      await js(`S.settings.theme = ${json(tone)}; applyTheme(); void 0`);
      await sleep(250);
      const shot = await win.webContents.capturePage();
      const { width, height } = shot.getSize();
      const pixels = shot.toBitmap({ scaleFactor: 1 });
      const sample = n => {
        const i = 4 * (Math.floor(height / 2) * width + Math.floor(width * (2 * n + 1) / 8));
        return [pixels[i + 2], pixels[i + 1], pixels[i]];
      };
      const [black, white, red, blue] = [0, 1, 2, 3].map(sample);
      check('液态玻璃在黑白背景上保留层次并控制明暗 ' + tone,
        white[0] - black[0] > 50 && (tone === 'dark' ? white[0] < 120 : black[0] > 125), { black, white });
      check('液态玻璃保留红蓝背景色相 ' + tone, red[0] > red[2] + 40 && blue[2] > blue[0] + 40, { red, blue });
    }
    // 真实队列和设置面板在彩色背景下的边界、遮罩与滚动布局。
    await js(`(() => {
      const field = $('#probeGlass');
      field.style.zIndex = '20';
      field.style.pointerEvents = 'none';
      field.style.background = 'repeating-linear-gradient(90deg,#000 0 84px,#fff 84px 168px,#f00 168px 252px,#00f 252px 336px)';
      field.firstChild.hidden = true;
      field.firstChild.style.display = 'none';
    })()`);
    for (const [trigger, panel, tone] of [['#btnPl','#popPl','dark'], ['#btnSet','#dSet','light']]) {
      await js(`S.settings.theme = ${json(tone)}; applyTheme(); void 0`);
      await click(trigger);
      await sleep(400);
      const bounds = await js(`(() => {
        const el = $(${json(panel)}), r = el.getBoundingClientRect();
        const first = $('#plBody .pl-row');
        const valid = el.id === 'popPl' ? first && first.getBoundingClientRect().top >= $('#plBody').getBoundingClientRect().top - 1
          && getComputedStyle($('#plBody')).maskImage === 'none'
          : Math.abs(r.left + r.width / 2 - innerWidth / 2) <= 1 && Math.abs(r.top + r.height / 2 - innerHeight / 2) <= 1;
        return valid && r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth + 1
          && r.top >= 0 && r.bottom <= innerHeight + 1 && getComputedStyle(el).backdropFilter.includes('blur(')
          ? { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.floor(r.width), height: Math.floor(r.height) } : null;
      })()`);
      check(panel === '#popPl' ? '彩色背景上队列首行无渐隐遮罩' : '彩色背景上设置面板居中且完整可见', !!bounds);
      if (process.env.NCKIK_GLASS_PROBE === '1') {
        const shot = await win.webContents.capturePage(bounds);
        fs.writeFileSync(path.join(__dirname, '../../.tmp/glass-' + tone + '.png'), shot.toPNG());
      }
      await js('closePops(); closeDrawers(); void 0');
    }
    await js("$('#probeGlass .pop').hidden = false; $('#probeGlass .pop').style.display = 'block'; void 0");
    check('隐藏时停止玻璃采样，重新显示后恢复', await js(`(() => {
      const classes = document.body.classList;
      const filter = () => getComputedStyle($('#probeGlass .pop')).backdropFilter;
      classes.add('flow-hidden');
      const paused = filter() === 'none';
      classes.remove('flow-hidden');
      return paused && filter().includes('blur(');
    })()`));
    check('省电模式关闭面板及体检窗口的背景滤镜', await js(`(() => {
      document.body.classList.add('low-motion');
      return ['#probeGlass .pop', '#health', '#localViews', '#tagMenu', '#tagEditor'].every(s => getComputedStyle($(s)).backdropFilter === 'none')
        && getComputedStyle($('#health'), '::backdrop').backdropFilter === 'none';
    })()`));
  } finally {
    await js(`(() => {
      $('#probeGlass').remove();
      const [glass, tone, low] = ${json(before)};
      const b = document.body;
      S.settings.glassStyle = glass;
      S.settings.theme = tone;
      applyTheme();
      b.classList.toggle('low-motion', low);
    })()`);
  }
}

// 可选性能采样，仅比较同一窗口中的帧回调间隔，不推算设备功耗。
async function probeFlowTiming() {
  const report = await js(`(async () => {
    const body = document.body, canvas = $('#flowArtwork canvas'), panel = $('#popPl');
    const saved = [body.className, body.dataset.glass, canvas.className];
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const result = { width: innerWidth, height: innerHeight, scale: devicePixelRatio, samples: [] };
    try {
      const ctx = canvas.getContext('2d');
      const gradient = ctx.createLinearGradient(0, 0, canvas.width, 0);
      gradient.addColorStop(0, '#da6855');
      gradient.addColorStop(1, '#295bb9');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      canvas.classList.add('current');
      body.dataset.glass = 'liquid';
      body.classList.add('flow-light');
      body.classList.remove('flow-static', 'flow-hidden');
      $('#btnPl').click();
      for (const low of [false, true]) {
        body.classList.toggle('low-motion', low);
        body.classList.add('flow-playing');
        await wait(350);
        const animation = canvas.getAnimations().find(a => a.animationName === 'cover-turn');
        const times = [], start = animation?.currentTime || 0;
        let last = await frame();
        for (let i = 0; i < 120; i++) {
          const now = await frame();
          times.push(now - last);
          last = now;
        }
        times.sort((a,b) => a-b);
        const advance = (animation?.currentTime || 0) - start;
        body.classList.remove('flow-playing');
        await wait(100);
        const idle = animation?.currentTime || 0;
        await wait(400);
        result.samples.push({ low, p50: times[59], p95: times[113],
          slow: times.filter(t => t > times[59] * 1.5).length, advance,
          idleAdvance: (animation?.currentTime || 0) - idle,
          filter: getComputedStyle(panel).backdropFilter });
      }
      return result;
    } finally {
      closePops();
      [body.className, body.dataset.glass, canvas.className] = saved;
      canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    }
  })()`);
  console.log('流光帧间隔', JSON.stringify(report));
  check('暂停后流光时间线停止，省电时关闭旋转和玻璃滤镜',
    report.samples.every(s => s.idleAdvance === 0) && report.samples[1].advance === 0 && report.samples[1].filter === 'none');
}

async function probeLayout() {
  await probeGlass();
  if (process.env.NCKIK_FLOW_TIMING === '1') await probeFlowTiming();
  const buttons = await js(`$$('.bar button, .stage button, .ctrl button').map(el => el.id)`);
  check('主界面按钮清单与本地曲库入口符合基线', isDeepStrictEqual(buttons, stageButtons)
    && await js("plSources()[0].name === '本地曲库'"), buttons);
  check('流光使用实际封面，高斯模糊不留暗边，背景覆盖窗口对角线并随播放启停', await js(`(async () => {
    const image = $('#coverImg'), original = image.getAttribute('src');
    const photo = $('#bgPhotoLayer'), wasHidden = photo.hidden;
    const settings = S.settings.flowingLight, classes = document.body.className;
    try {
      const art = document.createElement('canvas');
      art.width = art.height = 96;
      const ctx = art.getContext('2d');
      ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 48, 96);
      ctx.fillStyle = 'black'; ctx.fillRect(48, 0, 48, 96);
      S.settings.flowingLight = true;
      syncFlowingLight();
      image.src = art.toDataURL();
      await image.decode();
      refreshFlowArtwork();
      const canvas = $('#flowArtwork canvas.current');
      const pixels = canvas.getContext('2d').getImageData(0, 48, 96, 1).data;
      const pixel = x => pixels.subarray(x * 4, x * 4 + 4);
      document.body.classList.remove('flow-hidden', 'low-motion');
      document.body.classList.add('flow-playing');
      const style = getComputedStyle(canvas);
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const playing = reduced ? style.animationName === 'none'
        : style.animationPlayState === 'running' && style.animationDuration === '90s';
      document.body.classList.remove('flow-playing');
      const paused = reduced || style.animationPlayState === 'paused';
      photo.hidden = false;
      ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 96, 96);
      image.src = art.toDataURL();
      await image.decode();
      refreshFlowArtwork();
      const deferred = $('#flowArtwork canvas.current') === canvas;
      photo.hidden = true;
      const minimized = window.P2.onWinState({ minimized: true });
      if (minimized) syncFrameVisibility();
      syncFlowingLight();
      const held = document.body.classList.contains('flow-hidden') && $('#flowArtwork canvas.current') === canvas;
      if (window.P2.onWinState({ minimized: false })) syncFrameVisibility();
      const resumed = $('#flowArtwork canvas.current');
      const rgba = resumed.getContext('2d').getImageData(48, 48, 1, 1).data;
      return deferred && held && !document.body.classList.contains('flow-hidden') && resumed !== canvas && rgba[0] > 245 && rgba[1] < 10
        && pixel(0)[3] === 255 && pixel(47)[0] > 100 && pixel(47)[0] < 165
        && canvas.offsetWidth >= Math.hypot(innerWidth, innerHeight) && playing && paused;
    } finally {
      if (window.P2.onWinState({ minimized: false })) syncFrameVisibility();
      photo.hidden = wasHidden;
      if (original) image.src = original; else image.removeAttribute('src');
      document.body.className = classes;
      S.settings.flowingLight = settings;
      syncFlowingLight();
    }
  })()`));
  await click('#swFlowingLight');
  await input('rngFlowSpeed',0);
  await input('rngFlowStrength',43);
  await input('rngFlowBlur',125);
  await input('rngLyricSpeed',130);
  check('静态流光保留强度和模糊设置',await js("document.body.classList.contains('flow-static') && !$('#rowFlowSpeed').hidden && $('#valFlowBlur').textContent==='125%' && document.body.style.getPropertyValue('--flow-strength')==='0.43'"));
  check('歌词按倍速、短句间隔和滚动速度调整时长',await js("lyricTravelMs(100,1,3)===480 && lyricTravelMs(130,1,3)<480 && lyricTravelMs(100,2,.5)===200 && lyricTravelMs(150,2,.01)===110"));
  check('流光和滚动偏好已保存', await until(() => {
    const prefs = read(path.join(profile,'settings.json'));
    return prefs.flowSpeed===0 && prefs.flowBlur===125 && prefs.flowStrength===43 && prefs.lyricSpeed===130;
  }));
  await input('rngFlowSpeed',150);
  await expect('恢复旋转不重置动画时间线', "matchMedia('(prefers-reduced-motion: reduce)').matches || $('#flowArtwork canvas').getAnimations().some(a => a.animationName==='cover-turn' && a.playbackRate===1.5)");
  await input('rngFlowSpeed',100);
  await input('rngFlowBlur',100);
  await input('rngFlowStrength',34);
  await input('rngLyricSpeed',100);
  await click('#swFlowingLight');
  check('关闭流光后收起调节项',await js("$('#rowFlowSpeed').hidden && $('#rowFlowStrength').hidden && $('#rowFlowBlur').hidden"));
  await click('#btnLib');
  await click('#localViews [data-view="smart"]');
  check('智能歌单包含六个筛选项', await js("$$('#localDetail [aria-pressed]').length === 6"));
  await click('#localDetail button:first-child');
  await expect('智能曲库打开体检页', "$('#health').open");
  await click('#healthScan');
  await expect('离线扫描保留本地歌词，识别缺少封面', "$('#healthStatus').textContent === '已检查 1 首' && $('#healthRows').textContent.includes('缺封面') && !$('#healthRows').textContent.includes('缺歌词')");
  check('匹配要求歌名、歌手和时长一致',await js("Health.score({title:'A',artist:'B',duration:90},{title:'a',artist:'B',duration:92})===90 && Health.score({title:'A',artist:'B',duration:90},{title:'A Live',artist:'B',duration:90})<90"));
  check('未知歌手不参与批量高分匹配', await js("Health.score({title:'歌',artist:'未知艺人',duration:90},{title:'歌',artist:'未知艺人',duration:90}) < 90"));
  check('暂停后取消可重新补齐，不改动检查结果', await js(`(async () => {
    const task = $('#healthBatch').onclick();
    $('#healthPause').click();
    $('#healthCancel').click();
    await task;
    return $('#healthStatus').textContent.includes('已取消') && !$('#healthBatch').disabled
      && $('#healthRows').textContent.includes('缺封面');
  })()`));
  const requestsBefore = lyricFetchCount;
  const beforeScan = fs.readFileSync(track.path);
  await click('#healthBatch');
  await expect('仅补齐高分候选，封面写入应用缓存', "$('#healthStatus').textContent.includes('已更新 1 首') && !$('#healthRows').textContent.includes('缺封面')");
  check('已有本地歌词时批量补封面不请求译文', lyricFetchCount === requestsBefore);
  await click('#healthScan');
  await expect('重新扫描识别缓存封面', "$('#healthStatus').textContent === '已检查 1 首' && !$('#healthRows').textContent.includes('缺封面')");
  check('批量匹配不改写音频和歌词', beforeScan.equals(fs.readFileSync(track.path)) &&
    fs.readFileSync(track.path.replace(/\.wav$/, '.lrc'),'utf8') === '[00:00.00]离线测试歌词\n[00:03.00]下一句\n');
  await click('#healthRows button');
  await expect('可选择版本预览译文', "$('#healthPreview button') !== null");
  await click('#healthPreview button');
  await expect('只有原文的候选不会覆盖已有歌词', "$('#healthPreview').textContent.includes('没有可用') && !$('#healthPreview div button')");
  await js("$('#healthSource').dispatchEvent(new Event('change'))");
  check('修改优先音源后清除旧预览', await js("!$('#healthPreview').textContent"));
  await click('#healthClose');
  await click('#localDetail button:nth-child(4)');
  check('从未听过显示测试曲目', await js("$('#localDetail [aria-pressed=true]').textContent === '从未听过' && $('#libCount').textContent === '1 首'"));
  await click('#localViews [data-view="songs"]');
  await click('#dLib [data-close]');
  await sleep(420);
  check('设备时长按平台显示并在无记录时隐藏', await js(`(() => {
    const previous = S.stats;
    try {
      S.stats = { events: ['android', 'windows'].map((device, i) => ({
        device, title: '测试', trackKey: 'local:' + i, playedAt: Date.now() - 1000,
        source: 'local', listenedSec: 60, durationSec: 120
      })) };
      renderDashboardPane(buildStatsReport({ range: 'all' }));
      const shown = !$('#statsDevices').hidden && $$('#statsDeviceList .stats-src-row').length === 2
        && $('#statsDailySummary').textContent.includes('活跃日平均 2 分钟');
      S.stats = { events: [] };
      renderDashboardPane(buildStatsReport({ range: 'all' }));
      return shown && $('#statsDevices').hidden;
    } finally { S.stats = previous; }
  })()`));
  await click('#npAlbum');
  check('专辑面板显示当前专辑和可用音轨', await js("$('#artistPanel').open && $('#artistName').textContent === '测试专辑' && $('#artistSongs .artist-row') !== null"));
  await click('#artistClose');
  await click('#btnSet');
  check('液态设置面板只在外层取样，内部分组不叠色', await js(`(() => {
    const body = document.body, old = body.dataset.glass, low = body.classList.contains('low-motion');
    try {
      body.dataset.glass = 'liquid';
      body.classList.remove('low-motion');
      const group = getComputedStyle($('#popSet .group'));
      return getComputedStyle($('#dSet')).backdropFilter.includes('blur(')
        && group.backgroundColor === 'rgba(0, 0, 0, 0)' && group.boxShadow === 'none'
        && group.backdropFilter === 'none';
    } finally {
      if (old == null) delete body.dataset.glass; else body.dataset.glass = old;
      body.classList.toggle('low-motion', low);
    }
  })()`));
  check('侧栏九个分区', isDeepStrictEqual(await js("$$('#setNav button[data-sec]').map(el => el.dataset.sec)"), sections));
  for (const id of sections) {
    await click(`#setNav button[data-sec="${id}"]`);
    check('切换到设置分区 ' + id, await js(`$('#setNav [aria-current]').dataset.sec === ${json(id)}
      && $$('.set-pane.active').length === 1 && $('.set-pane.active').dataset.pane === ${json(id)}`));
  }
  check('设置开关支持键盘操作并同步读屏状态', await js(`$$('#popSet button.sw').every(el =>
    el.getAttribute('role') === 'switch' && el.getAttribute('aria-checked') === String(el.classList.contains('on')))`));
  await js("$('#setNav .on').focus(); showSettingsPane('secTheme'); void 0");
  check('脚本切页撤掉旧侧栏按钮焦点', await js("!$('#setNav [data-sec=secAbout]').matches(':focus')"));
  const [width, height] = win.getMinimumSize();
  win.setContentSize(width, height);
  await expect('最小窗口完整容纳设置分栏，外观内容独立滚动', `(() => {
    const panel = $('#dSet').getBoundingClientRect(), nav = $('#setNav').getBoundingClientRect(), body = $('#setBody');
    const area = body.getBoundingClientRect(), last = $('#segThemePreset button:last-child').getBoundingClientRect();
    return Math.abs(innerWidth - ${width}) <= 4 && Math.abs(innerHeight - ${height}) <= 4 && panel.top >= 0 && panel.left >= 0
      && Math.abs(panel.left + panel.right - innerWidth) <= 1 && Math.abs(panel.top + panel.bottom - innerHeight) <= 1
      && panel.right <= innerWidth && panel.bottom <= innerHeight && nav.right <= area.left + 1
      && last.right <= area.right && body.scrollHeight > body.clientHeight && body.scrollWidth <= body.clientWidth;
  })()`);
  await click('#setNav [data-sec=secAudio]');
  const selectTest = await js(`(() => {
    const field = $('#setRgMode'), menu = $('#settingsOptions'), old = field.value;
    const key = key => field.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}));
    field.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}));
    const r = menu.getBoundingClientRect();
    const fits = r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
    key('End'); key('Escape');
    const cancelled = !menu.matches(':popover-open') && field.value === old && $('#dSet').classList.contains('show');
    key(' '); key('End'); key('Enter');
    const changed = field.value === 'album' && S.settings.replayGain === 'album';
    key(' '); menu.children[0].click();
    return {fits, cancelled, changed, restored:field.value === 'off' && S.settings.replayGain === 'off'};
  })()`);
  check('设置下拉菜单避开窗口边缘，支持键盘取消、确认及鼠标选择', Object.values(selectTest).every(Boolean), selectTest);
  await click('#setNav [data-sec=secTheme]');

}

async function probeAccountCards() {
  const account = { id: 'probe-qq', name: '离线探针的长账号名'.repeat(16), userId: '123456789', current: true };
  ipcMain.removeHandler('acc:status');
  ipcMain.handle('acc:status', () => ({ ok: true, data: { account, upstreamReady: false } }));
  ipcMain.removeHandler('acc:list');
  ipcMain.handle('acc:list', () => ({ ok: true, data: [account] }));
  await js("window.AccountPanel.mount($('#accCards')).refreshAll().then(() => undefined)");
  await input('rngFontScale', 125);
  await click('#setNav [data-sec=secAcc]');
  await js("$('.acccard[data-p=qqapp] .qrwrap').classList.add('show'); void 0");
  for (const mode of ['dark', 'light']) {
    await click('#setNav [data-sec=secTheme]');
    await click('#segTheme [data-t=' + mode + ']');
    await click('#setNav [data-sec=secAcc]');
    const layout = await js(String.raw`(() => {
      const body = $('#setBody'), ref = getComputedStyle($('#pane-secAcc .group'));
      const cards = $$('#accCards .acccard').map(card => {
        const style = getComputedStyle(card), label = card.previousElementSibling;
        return {
          provider: card.dataset.p, title: label.textContent,
          matches: label.matches('.lbl') && label.id === card.getAttribute('aria-labelledby')
            && style.backgroundColor === ref.backgroundColor && style.borderRadius === ref.borderRadius
            && style.color === ref.color && card.scrollWidth <= card.clientWidth,
          padded: parseFloat(getComputedStyle($('.line', card)).paddingLeft) >= 14
        };
      });
      return { cards, bodyFits: body.scrollWidth <= body.clientWidth, theme: document.body.dataset.theme,
        hasAccount: !!$('#accCards .acc-row'), statusNoWrap: getComputedStyle($('#accCards .accstate')).whiteSpace === 'nowrap' };
    })()`);
    check('最小窗口的' + (mode === 'dark' ? '深色' : '浅色') + '主题中，平台独立且与网易云共用卡片样式',
      layout.theme === mode && layout.bodyFits && layout.hasAccount && layout.statusNoWrap
        && layout.cards.map(card => card.title).join() === 'QQ 音乐,酷狗音乐'
        && layout.cards.every(card => card.matches && card.padded), layout);
  }
  await js("$('.acccard[data-p=qqapp] .qrwrap').classList.remove('show'); void 0");
  await click('#setNav [data-sec=secTheme]');
  await click('#segTheme [data-t=dark]');
  await input('rngFontScale', 100);
}

async function pickFont(filePath) {
  openPath = filePath;
  await click('#btnThemeFontPick');
  await expect('已挂载本机字体 ' + path.basename(filePath), importedFont(filePath));
}

async function reloadRenderer() {
  const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  win.webContents.reload();
  await loaded;
}

async function probeFonts() {
  const readFonts = await js(`Promise.all(${json(Object.values(fonts))}.map(async filePath => {
    const { ok, name, bytes } = await api.readThemeFont(filePath);
    return { ok, name, binary: bytes instanceof Uint8Array, bytes: bytes && Array.from(bytes) };
  }))`);
  check('字体 IPC 返回中文文件名和原始二进制', Object.keys(fonts).every((format, i) => {
    const result = readFonts[i];
    return result.ok && result.name === path.basename(fonts[format]) && result.binary
      && Buffer.from(result.bytes).equals(Buffer.from(fontSamples[format], 'base64'));
  }), readFonts.map(({ bytes, ...info }) => info));

  const notFont = file('不是字体.txt'), badFont = file('伪装成字体.ttf'), wrongExt = file('扩展名不匹配.woff2');
  const forged = file('伪造签名.woff2'), forgedSfnt = file('伪造字体表.ttf');
  const huge = file('超限字体.ttf'), folder = file('目录.ttf');
  fs.copyFileSync(fonts.ttf, notFont);
  fs.copyFileSync(fonts.ttf, wrongExt);
  fs.writeFileSync(badFont, '<style>body{color:red}</style>');
  fs.writeFileSync(forged, Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(60)]));
  const corrupted = fs.readFileSync(fonts.ttf);
  const head = corrupted.indexOf(Buffer.from('head'));
  corrupted.writeUInt32BE(0, corrupted.readUInt32BE(head + 8) + 12);
  fs.writeFileSync(forgedSfnt, corrupted);
  fs.copyFileSync(fonts.ttf, huge);
  fs.truncateSync(huge, 32 * 1024 * 1024 + 1);
  fs.mkdirSync(folder);
  const invalidPaths = [notFont, badFont, wrongExt, forged, forgedSfnt, huge, folder, '相对路径.ttf', file('缺失.ttf')];
  const results = await js(`Promise.all(${json(invalidPaths)}.map(filePath => api.readThemeFont(filePath)))`);
  check('字体 IPC 拒绝非字体、扩展名不匹配、伪造头部、超限、目录、相对及缺失路径',
    results.every(result => result.ok === false && !Object.hasOwn(result, 'bytes')), results);
  openPath = fonts.ttf;
  check('字体选择对话框仅列出四种支持格式', isDeepStrictEqual(await js('api.pickThemeFont()'), { ok: true, filePath: fonts.ttf })
    && openOptions.filters[0].extensions.join() === 'woff2,woff,ttf,otf');
  await input('selThemeFont', '', 'change');
  await pickFont(fonts.ttf);
  openPath = badFont;
  await click('#btnThemeFontPick');
  await expect('选择无效字体时保留已加载字体', `$('#themeFontName').textContent.includes('无法读取字体')
    && S.settings.customTheme.fontFile === ${json(fonts.ttf)} && (${faceCount}) === 1`);
  await click('#btnThemeFontClear');
  await expect('清除导入字体时卸载并回退到系统字体', `${systemFont} && $('#btnThemeFontClear').disabled
    && $('#themeFontName').textContent === '未导入字体' && S.settings.customTheme.fontFile === ''`);

  await pickFont(fonts.woff2);
  await input('selThemeFont', 'Arial', 'change');
  check('选择白名单字体时卸载导入字体', await js(`(${faceCount}) === 0 && S.settings.customTheme.fontFile === ''
    && $('#aboutFont').textContent === 'Arial' && $('#btnThemeFontClear').disabled`));
  await pickFont(fonts.ttf);
  await input('selThemeFont', '', 'change');
  check('即使原设置使用系统默认，仍可从导入字体直接切回系统字体', await js(`${systemFont} && S.settings.customTheme.fontFile === ''`));
  await input('selThemeFont', 'Arial', 'change');
  await pickFont(fonts.woff2);
}

async function probeTheme() {
  for (const [preset, base] of [['oled', '#000000'], ['warm-paper', '#211a16'], ['mist', '#171f29'], ['custom', '#0b0b0e']]) {
    await segment('segThemePreset', preset);
    check('预设实时生效 ' + preset, await js(`${active('segThemePreset', preset)} && ${css('base')} === ${json(base)}`));
  }
  await segment('segThemePreset', 'warm-paper');
  await click('#segTheme [data-t=light]');
  check('预设跟随日间配色切换', await js(`${css('base')} === '#f3e8d6' && ${css('panel')} === '#fff7e9'`));
  await click('#segTheme [data-t=dark]');
  await segment('segThemePreset', 'custom');
  await input('inpThemeBase', '#161b20');
  await input('inpThemePanel', '#252d36');
  check('自定义底色与面板色同步生效', await js(`!$('#themeCustomColors').hidden
    && ${css('base')} === '#161b20' && ${css('panel')} === '#252d36'`));
  await js("setAccent('#226699', false); void 0");
  check('封面模式使用当前封面主色', await js(`${css('ac')} === '#226699' && $('#themeFixedColor').hidden`));
  await segment('segAccentMode', 'fixed');
  await input('inpThemeAccent', '#c45386');
  await js("setAccent('#204050', false); void 0");
  check('固定主色与衍生色独立于封面变更', await js(`${css('ac')} === '#c45386' && ${css('acRgb')} === '196,83,134'
    && /^#[0-9a-f]{6}$/.test(${css('acDeep')}) && /^#[0-9a-f]{6}$/.test(${css('acInk')}) && !$('#themeFixedColor').hidden`));
  await segment('segAccentMode', 'mono');
  check('纯灰阶生效', await js(`${css('ac')} === '#808080' && $('#themeFixedColor').hidden`));
  await segment('segAccentMode', 'fixed');
  check('八种极端色在日夜模式均通过歌词双边对比度', await js(`['dark','light'].every(mode =>
    ['#000000','#ffffff','#ff0000','#00ff00','#0000ff','#ff00ff','#00ffff','#ffff00'].every(hex => {
      const ink = inkFor(hex, mode === 'dark');
      return contrast(ink, BG[mode]) >= 3 && contrast(ink, FG[mode]) >= 2;
    }))`));

  const initialSize = await js("parseFloat(getComputedStyle($('#npT')).fontSize)");
  for (const [id, value] of Object.entries({ rngGlowStrength: 125, rngThemeRadius: 20, rngLyricBlur: 73, rngFontScale: 120,
    rngBgBlur: 12, rngBgOpacity: 43 })) await input(id, value);
  await input('selThemeFont', 'Arial', 'change');
  check('圆角、光晕、模糊与字号实时应用到 CSS', await js(`${css('r')} === '20px'
    && Math.abs(+${css('acA1')} - .425) < .0001 && Math.abs(+${css('acA2')} - .225) < .0001
    && ${css('lyr-blur-mul')} === '0.73' && ${css('font-scale')} === '1.2'
    && Math.abs(parseFloat(getComputedStyle($('#npT')).fontSize) - ${initialSize} * 1.2) < .05`));
  check('字体白名单应用到界面和关于页', await js("getComputedStyle($('#btnSet')).fontFamily.startsWith('Arial') && $('#aboutFont').textContent === 'Arial'"));
  await probeFonts();
  await input('rngRhythmSize', 180);

  openPath = photo;
  await click('#btnThemeBgPick');
  await expect('本机背景图显示并应用模糊与不透明度', `(() => {
    const img = $('#bgPhotoLayer'), style = getComputedStyle(img);
    return !img.hidden && img.naturalWidth > 0 && style.pointerEvents === 'none' && style.zIndex === '0'
      && style.filter === 'blur(12px)' && style.opacity === '0.43';
  })()`);
  await click('#swLowMotion');
  check('低动效关闭背景滤镜并保留图片', await js("!$('#bgPhotoLayer').hidden && getComputedStyle($('#bgPhotoLayer')).filter === 'none'"));
  await click('#swLowMotion');
  const tooLarge = file('超过限制.png');
  const badImage = file('伪装成图片.png');
  fs.writeFileSync(tooLarge, Buffer.alloc(8 * 1024 * 1024 + 1));
  fs.writeFileSync(badImage, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const results = await js(`Promise.all(${json([tooLarge, badImage, track.path, 'relative.png'])}.map(p => api.readThemeBg(p)))`);
  check('背景 IPC 拒绝超限、伪造格式、非图片扩展名与相对路径', results.every(r => r.ok === false), results);

  const settingsFile = path.join(profile, 'settings.json');
  const persisted = await until(() => {
    const theme = read(settingsFile).customTheme;
    return theme?.bgImage === photo && theme.fontFile === fonts.woff2 && theme.rhythm.barScale === 1.8;
  });
  check('主题、本机素材和频谱倍率已落盘', persisted && isDeepStrictEqual(read(settingsFile).customTheme, await js('S.settings.customTheme')));
  await probeFreshStartup();
  await reloadRenderer();
  await expect('重载后主题、CSS、字体和外观控件恢复', `S.settings?.customTheme.bgImage === ${json(photo)}
    && ${css('r')} === '20px' && ${active('segThemePreset', 'custom')} && $('#selThemeFont').value === 'imported'
    && ${importedFont(fonts.woff2)} && ${css('rhy-bar-scale')} === '1.8' && $('#rngRhythmSize').nextElementSibling.value === '180%'`);
  await click('#btnSet');

  const exportedPath = file('导出.nckik-theme.json');
  savePath = exportedPath;
  await click('#btnThemeExport');
  await expect('设置内导出主题成功', "$('#themeStatus').textContent === '主题已导出'");
  const exported = read(exportedPath);
  check('主题文件保存版本、外观和频谱倍率，去除本机路径与字体内容', exported.schema === 'nckik-theme'
    && exported.appVersion === app.getVersion() && exported.theme.accentColor === '#c45386'
    && exported.theme.rhythm.barScale === 1.8 && hasNoLocalAssets(exportedPath, exported.theme), exported);
  const silentPath = file('静默.nckik-theme.json');
  check('主题导出与导入支持显式绝对路径', (await js(`api.exportTheme({ filePath: ${json(silentPath)} })`)).ok
    && (await js(`api.importTheme({ filePath: ${json(silentPath)} })`)).filePath === silentPath);

  openPath = file('无效.nckik-theme.json');
  fs.writeFileSync(openPath, '{');
  const invalid = await js(`api.importTheme({ filePath: ${json(openPath)} })`);
  check('拒绝无效 JSON', !invalid.ok && /JSON/.test(invalid.error), invalid);
  for (const tampered of [{ fontFamily: 'Arial; color:red' }, { customBase: 'var(--injected)' }, { bgImage: photo },
    { fontFile: fonts.ttf }, { fontFile: 'url(file:///字体.ttf)' }, { cover3d: 1 }, { rhythm: { barScale: 3 } }]) {
    fs.writeFileSync(openPath, json({ ...exported, theme: { ...exported.theme, ...tampered } }));
    const invalid = await js(`api.importTheme({ filePath: ${json(openPath)} })`);
    check('严格拒绝主题字段 ' + Object.keys(tampered)[0], !invalid.ok && !!invalid.error, invalid);
  }
  await probeUnavailableFont();
  openPath = file('旧版.nckik-theme.json');
  fs.writeFileSync(openPath, json({ schema: 'nckik-theme', version: 1, appVersion: '1.6.0', theme: {
    preset: 'warm-paper', radius: 9, fontFamily: 'Segoe UI', rhythm: { enabled: true, style: 'bars', barScale: .77 }
  } }));
  await click('#btnThemeImport');
  await expect('导入旧版 1.6.0 主题并将 style 迁移为独立频谱开关', `$('#themeStatus').textContent === '主题已导入'
    && ${active('segThemePreset', 'warm-paper')} && ${css('r')} === '9px' && $('#bgPhotoLayer').hidden
    && S.settings.customTheme.fontFile === '' && (${faceCount}) === 0 && ${css('rhy-bar-scale')} === '0.77'
    && $('#rngRhythmSize').nextElementSibling.value === '77%' && ${selectedEffects(['bars'])}
    && S.settings.customTheme.rhythm.enabled && !Object.hasOwn(S.settings.customTheme.rhythm, 'style')
    && ${active('segRhythmBarsMode', 'compact')} && $('#rngRhythmOpacity').nextElementSibling.value === '45%'`);
  await pickFont(fonts.ttf);
  await click('#btnThemeReset');
  check('一键恢复默认外观', isDeepStrictEqual(await js('S.settings.customTheme'), DEFAULT_CUSTOM_THEME)
    && await js(`${css('base')} === '#0b0b0e' && ${css('font-scale')} === '1' && $('#selThemeFont').value === ''
      && ${systemFont} && $('#rngRhythmSize').nextElementSibling.value === '100%'`));
}

function hasNoLocalAssets(filePath, theme) {
  const exported = fs.readFileSync(filePath, 'utf8');
  return ['bgImage', 'fontFile', 'fontBytes'].every(key => !Object.hasOwn(theme, key))
    && [photo, otherPhoto, ...Object.values(fonts)].every(local => !exported.includes(path.basename(local)))
    && Object.values(fontSamples).every(sample => !exported.includes(sample));
}

async function probeFreshStartup() {
  const flags = app.commandLine.hasSwitch('no-sandbox') ? ['--no-sandbox'] : [];
  const { stdout, stderr } = await execFileAsync(process.execPath, [...flags, __filename, '--probe-font-restart', tmp],
    { timeout: 22_000, windowsHide: true });
  check('新 Electron 进程从落盘配置恢复导入字体及频谱倍率', stdout.includes('启动恢复确认'), { stdout, stderr });
}

async function probeUnavailableFont() {
  const unavailable = fonts.woff2, original = unavailable + '.origin';
  fs.renameSync(unavailable, original);
  try {
    for (const mode of ['缺失', '损坏']) {
      if (mode === '损坏') fs.writeFileSync(unavailable, 'wOF2');
      await reloadRenderer();
      await expect('重载时字体文件' + mode + '，回退系统字体并支持清除', `${systemFont}
        && S.settings.customTheme.fontFile === ${json(unavailable)} && !$('#btnThemeFontClear').disabled
        && $('#themeFontName').textContent.includes('无法加载字体')`);
    }
  } finally {
    if (fs.existsSync(unavailable)) fs.unlinkSync(unavailable);
    fs.renameSync(original, unavailable);
  }
  await click('#btnSet');
  await pickFont(unavailable);
}

async function probeBackup() {
  openPath = photo;
  await click('#btnThemeBgPick');
  await expect('导出备份前已选本机图片', `S.settings.customTheme.bgImage === ${json(photo)}`);
  await pickFont(fonts.woff2);
  await segment('segThemePreset', 'mist');
  await toggleEffect('bars');
  await toggleEffect('ring');
  await segment('segRhythmBarsMode', 'backdrop');
  await input('rngRhythmOpacity', 65);
  await input('rngRhythmIntensity', 1.32);
  await input('rngRhythmSmooth', .86);
  await input('rngRhythmSize', 165);
  await click('#swRhythm');
  await click('#swCover3d');
  savePath = file('备份.nckik-backup.json');
  await click('#setNav [data-sec=secCache]');
  await click('#btnBackupExport');
  await expect('设置内导出备份成功', "$('#backupStatus').textContent.includes('已导出')");
  const { customTheme } = read(savePath).settings;
  check('备份包含三特效组合、通栏及 3D 封面，剥离本机路径和字体内容', customTheme.preset === 'mist'
    && customTheme.cover3d === true && hasNoLocalAssets(savePath, customTheme) && isDeepStrictEqual(customTheme.rhythm, {
      enabled: true, effects: { ambient: true, bars: true, ring: true }, barsMode: 'backdrop',
      barScale: 1.65, barOpacity: .65, intensity: 1.32, smoothing: .86
    }), customTheme);
  for (const [mode, button] of [['merge', 'Merge'], ['overwrite', 'Overwrite']]) {
    await click('#setNav [data-sec=secTheme]');
    await click('#btnThemeReset');
    openPath = otherPhoto;
    await click('#btnThemeBgPick');
    await expect('设置导入前更换为另一张本机背景', `S.settings.customTheme.bgImage === ${json(otherPhoto)}`);
    await pickFont(fonts.ttf);
    openPath = savePath;
    await click('#setNav [data-sec=secCache]');
    await click('#btnBackupImport');
    await expect('备份进入导入确认', "!$('#backupImportBox').hidden");
    await click('#btnBackup' + button);
    await expect('备份' + (mode === 'merge' ? '合并' : '覆盖') + '后立即更新外观与律动控件', `
      ${active('segThemePreset', 'mist')} && ${css('base')} === '#171f29' && ${selectedEffects(effectNames)}
      && ${active('segRhythmBarsMode', 'backdrop')} && $('#rngRhythmOpacity').nextElementSibling.value === '65%'
      && $('#swCover3d').getAttribute('aria-checked') === 'true'
      && $('#swRhythm').getAttribute('aria-checked') === 'true' && $('#rngRhythmIntensity').value === '1.32'
      && $('#rngRhythmSmooth').value === '0.86' && $('#rngRhythmSize').nextElementSibling.value === '165%'
      && ${css('rhy-bar-scale')} === '1.65' && S.settings.customTheme.bgImage === ${json(mode === 'merge' ? otherPhoto : '')}
      && (${mode === 'merge' ? importedFont(fonts.ttf) : systemFont + " && S.settings.customTheme.fontFile === ''"})`);
    const localTheme = read(path.join(profile, 'settings.json')).customTheme;
    check('备份' + (mode === 'merge' ? '合并保留' : '覆盖清空') + '磁盘中的本机素材', mode === 'merge'
      ? localTheme.fontFile === fonts.ttf && localTheme.bgImage === otherPhoto
      : localTheme.fontFile === '' && localTheme.bgImage === '');
  }
  await click('#setNav [data-sec=secTheme]');
  await click('#btnThemeReset');
}

async function probeCoverTilt() {
  const artBounds = async () => js(`(() => {
    const { left, top, width, height } = $('.cover-art').getBoundingClientRect();
    return { left, top, width, height };
  })()`);
  const tint = (key, element = '#coverTilt') => `parseFloat(getComputedStyle($(${json(element)})).getPropertyValue('--${key}'))`;
  const resting = `!coverTilt.frame && getComputedStyle($('#coverTilt')).transform === 'none'
    && ${tint('tilt-rx')} === 0 && ${tint('tilt-ry')} === 0 && ${tint('tilt-scale')} === 1`;
  const tilted = `getComputedStyle($('#coverTilt')).transform.startsWith('matrix3d') && ${tint('tilt-scale')} > 1.01`;
  const moveMouse = (x, y) => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const hover = async (x, y) => {
    const box = await artBounds();
    await moveMouse(box.left + box.width * x, box.top + box.height * y);
  };
  await js('closeDrawers(); void 0');
  // 等待抽屉退出完成，避免遮罩接收第一次指针事件。
  await expect('关闭设置后不再遮挡封面', "getComputedStyle($('#dSet')).visibility === 'hidden' && getComputedStyle($('#scrim')).pointerEvents === 'none'");
  win.webContents.debugger.attach('1.3');
  try {
    await hover(.24, .24);
    check('3D 封面默认关闭，真实指针悬停无倾斜', await js(`(${resting}) && $('#swCover3d').getAttribute('aria-checked') === 'false'`));
    await moveMouse(4, 70);
    await click('#swCover3d');
    await moveMouse(6, 94);
    check('开启后在封面外移动指针不触发倾斜', await js(`(${resting}) && $('#swCover3d').getAttribute('aria-checked') === 'true'`));
    await hover(.24, .24);
    await expect('左上角倾斜并将高光向右下移动，收敛后停止 rAF', `(${tilted}) && !coverTilt.frame
      && ${tint('tilt-rx')} > 4 && ${tint('tilt-ry')} < -4
      && ${tint('sheen-x', '.coversheen')} > 20 && ${tint('sheen-y', '.coversheen')} > 4`);
    await hover(.76, .76);
    await expect('右下角向相反方向倾斜并将高光向左上移动', `(${tilted}) && !coverTilt.frame
      && ${tint('tilt-rx')} < -4 && ${tint('tilt-ry')} > 4
      && ${tint('sheen-x', '.coversheen')} < 20 && ${tint('sheen-y', '.coversheen')} < 4`);
    await moveMouse(4, 70);
    await expect('指针离开封面后归零并停止 rAF', `(${resting})
      && ${tint('sheen-x', '.coversheen')} === 20 && ${tint('sheen-y', '.coversheen')} === 4`);
    await hover(.24, .24);
    await expect('再次进入封面时恢复倾斜', tilted);
    await click('#swLowMotion');
    check('开启低动效时立即复位并取消待执行 rAF', await js(resting));
    await hover(.76, .76);
    check('低动效阻止后续封面悬停', await js(resting));
    await click('#swLowMotion');
    await hover(.24, .24);
    await expect('关闭低动效后恢复 3D 封面', tilted);
    await js("window.dispatchEvent(new Event('blur')); void 0");
    check('窗口失焦立即复位', await js(resting));
    await moveMouse(4, 70);
    await hover(.76, .76);
    await expect('失焦复位后仍可跟随新的封面指针事件', tilted);
    await js("Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); void 0");
    check('页面隐藏时立即复位', await js(resting));
    await js("delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); void 0");
    await hover(.24, .24);
    await expect('页面恢复后响应新的封面指针事件', tilted);
    const originalSize = await js('[innerWidth, innerHeight]');
    await click('#btnMini');
    await expect('进入迷你模式时复位封面并停止 rAF', `window.P2.state.mini && (${resting})`);
    await moveMouse(4, 70);
    await click('#miniExpand');
    await expect('退出迷你模式后封面保持静止', `!window.P2.state.mini && (${resting}) && innerHeight > 400`);
    await expect('还原窗口后恢复前台渲染', "!isPlayerWindowBackground() && !document.body.classList.contains('flow-hidden')");
    await expect('恢复主窗口原始尺寸后接受首次悬停', `Math.abs(innerWidth - ${originalSize[0]}) <= 1 && Math.abs(innerHeight - ${originalSize[1]}) <= 1`);
    // 窗口还原后，先验证封面没有被隐形图层遮挡，再发送单次鼠标移动。
    await expect('还原后封面可命中', `(() => {
      const art = $('.cover-art'), rect = art.getBoundingClientRect();
      return art.contains(document.elementFromPoint(rect.left + rect.width * .76, rect.top + rect.height * .76));
    })()`);
    await js(`(() => {
      window.__hoverEvents = [];
      const record = e => window.__hoverEvents.push([e.type, e.clientX, e.clientY, e.target.id, e.target.className]);
      for (const event of ['pointermove', 'pointerout', 'blur']) window.addEventListener(event, record, {once: true});
    })()`);
    await hover(.76, .76);
    await expect('退出迷你模式后可以重新悬停', tilted);
    await click('#swCover3d');
    check('关闭 3D 封面立即复位', await js(resting));
  } finally {
    win.webContents.debugger.detach();
  }
}

async function probeRhythm() {
  const effectClasses = selected => `${json(effectNames)}.every(effect =>
    document.body.classList.contains('rhy-' + effect) === ${json(selected)}.includes(effect))`;
  const halo = "getComputedStyle($('.cover-art'), '::before')";
  const glow = css('rhy-glow');
  const ambientHidden = `${glow} === '0' && ${halo}.display === 'none'
    && rhythm.glow === 0 && rhythm.glowBaseline === null`;
  const sleeping = `!rhythm.frame && !rhythm.analysing && !activeRhythmBackend() && (${effectClasses([])})
    && (${ambientHidden}) && +${css('rhy-bass')} === 0`;
  check('频谱滑块标签使用「不透明度」', await js("$('#rngRhythmOpacity').labels[0]?.textContent.trim() === '不透明度'"));
  check('律动关闭时收起关联选项', await js("$('#segRhythmStyle').closest('.line').hidden && $('#rngRhythmSize').closest('.line').hidden"));
  await js('void playAt(0)');
  await expect('默认关闭时真实混音播放，未创建 AudioContext', "audio.currentTime > .1 && !pbPaused() && !rhythm.context && !rhythm.frame");
  await click('#speedSteps button:last-child');
  await expect('倍速保持音调并同步歌词时钟', "audio.playbackRate===2 && audio.preservesPitch && clock.rate===2");
  await click('#markA');
  await click('#markB');
  check('过短区间不启用复读',await js("$('#loopStatus').textContent.includes('0.4')"));
  await sleep(450);
  await click('#markB');
  await expect('复读标记已显示', "!$('#loopRange').hidden && parseFloat($('#loopRange').style.width)>0");
  await sleep(710);
  check('复读会回到起点',await js("audio.currentTime < 2.1"));
  await click('#resetAB');
  await click('#speedSteps button:nth-child(3)');
  await expect('原速并清除复读标记', "audio.playbackRate===1 && $('#loopRange').hidden && !Practice.busy()");
  await toggleEffect('ambient');
  await click('#swRhythm');
  await expect('律动总开关已启用且三项全关，混音未创建 AudioContext', `(${sleeping})
    && S.settings.customTheme.rhythm.enabled && ${selectedEffects([])} && !rhythm.context && !rhythm.pen && !audio.paused`);
  const beforeInactiveExclusive = telemetryCalls.length;
  await js('toggleUsbExclusive(true)');
  await expect('三项全关时独占播放也保持律动休眠', `S.excl.active && !pbPaused() && (${sleeping}) && !rhythm.context`);
  check('三项全关时无独占遥测启用请求', telemetryCalls.slice(beforeInactiveExclusive).every(enabled => enabled === false), telemetryCalls);
  await click('#speedSteps button:nth-child(4)');
  await expect('独占播放调速后切到混音，保留独占偏好', "!S.excl.active && S.settings.usbExclusive && audio.playbackRate===1.25 && !audio.paused");
  await click('#speedSteps button:nth-child(3)');
  await expect('恢复原速后回到独占', "S.excl.active && !pbPaused() && audio.playbackRate===1");
  await js('toggleUsbExclusive(false)');
  await expect('切回混音继续真实播放', '!S.excl.active && !audio.paused');
  await click('#speedSteps button:nth-child(4)');
  check('倍速期间修改独占偏好不重载当前歌曲', await js(`(async () => {
    const before = loadSeq;
    await toggleUsbExclusive(true);
    return before === loadSeq && !S.excl.active && S.settings.usbExclusive && audio.playbackRate === 1.25;
  })()`));
  await click('#speedSteps button:nth-child(3)');
  await expect('恢复原速采用倍速期间新开启的独占偏好', 'S.excl.active && !pbPaused()');
  await click('#speedSteps button:nth-child(4)');
  await expect('再次调速进入混音', '!S.excl.active && !audio.paused');
  check('倍速期间关闭独占，恢复原速继续混音', await js(`(async () => {
    const before = loadSeq;
    await toggleUsbExclusive(false);
    $('#speedSteps button:nth-child(3)').click();
    return before === loadSeq && !S.excl.active && !S.settings.usbExclusive && audio.playbackRate === 1;
  })()`));

  const barAlpha = `(() => {
    if (!rhythm.pen) return 0;
    const { canvas } = rhythm.pen;
    if (!canvas.width || !canvas.height) return 0;
    const scratch = window.__probeRhyScratch ||= document.createElement('canvas');
    scratch.width = canvas.width; scratch.height = canvas.height;
    const ctx = scratch.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0);
    const pixels = ctx.getImageData(0, 0, scratch.width, scratch.height).data;
    let max = 0;
    for (let i = 3; i < pixels.length; i += 4) max = Math.max(max, pixels[i]);
    return max;
  })()`;
  const ring = "getComputedStyle($('#coverTilt > .rhy-ring'))";
  const renderedEffects = selected => `(${effectClasses(selected)}) && (${selectedEffects(selected)})
    && (${selected.includes('ambient') ? `+${glow} > .05 && ${halo}.display === 'block' && +${halo}.opacity > 0` : ambientHidden})
    && +${css('rhy-bass')} ${selected.includes('ring') ? '> .05' : '=== 0'}
    && ${ring}.display === '${selected.includes('ring') ? 'block' : 'none'}'
    && ${barAlpha} ${selected.includes('bars') ? '> 0' : '=== 0'}`;
  const combinations = [
    ['ambient', ['ambient']], ['bars', ['ambient', 'bars']], ['ambient', ['bars']],
    ['ring', ['bars', 'ring']], ['ambient', effectNames], ['bars', ['ambient', 'ring']],
    ['ambient', ['ring']], ['ring', []]
  ];
  for (const [effect, selected] of combinations) {
    await toggleEffect(effect);
    const backend = selected.length ? "rhythm.backend === 'shared' && rhythm.context?.state === 'running' && rhythm.analyser?.fftSize === 2048" : sleeping;
    await expect('真实混音驱动特效组合 ' + (selected.join(' + ') || '全关'), `(${backend}) && (${renderedEffects(selected)})`);
  }

  await toggleEffect('bars');
  const canvasGeometry = `(() => {
    const canvas = $('#rhyCanvas'), rect = canvas.getBoundingClientRect();
    return { aligned: Math.abs(rect.left + compactWaveCache.xs[0] / devicePixelRatio - $('.ln-inner').getBoundingClientRect().left) <= 1, width: rect.width, height: rect.height, innerWidth, pixelsWide: canvas.width, pixelsHigh: canvas.height,
      fullWidth: Math.abs(rect.width - innerWidth) <= 1 && Math.abs(rect.left) <= 1 && Math.abs(rect.bottom - innerHeight) <= 1,
      sharp: canvas.width === Math.round(rect.width * devicePixelRatio) && canvas.height === Math.round(rect.height * devicePixelRatio),
      safe: rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= $('.ctrl').getBoundingClientRect().top + 1 };
  })()`;
  await input('rngRhythmSize', 50);
  const smaller = await js(canvasGeometry);
  check('50% 滑块立即更新倍率、读数和画布像素', smaller.sharp && smaller.safe
    && await js(`${css('rhy-bar-scale')} === '0.5' && $('#rngRhythmSize').nextElementSibling.value === '50%'`), smaller);
  await input('rngRhythmSize', 180);
  const larger = await js(canvasGeometry);
  check('180% 只改变频谱高度，左侧保持对齐', larger.sharp && larger.safe
    && larger.width === smaller.width && larger.aligned && smaller.aligned && Math.abs(larger.height / smaller.height - 3.6) < .05
    && larger.pixelsWide === smaller.pixelsWide && larger.pixelsHigh > smaller.pixelsHigh
    && await js(`${css('rhy-bar-scale')} === '1.8' && $('#rngRhythmSize').nextElementSibling.value === '180%'`), { smaller, larger });
  await expect('放大后的画布仍在绘制频谱', `${barAlpha} > 0`);
  await input('rngRhythmSize', 200);
  check('200% 上限在最小窗口内避开控制栏', (await js(canvasGeometry)).safe);
  await input('rngRhythmSize', 50);
  await segment('segRhythmBarsMode', 'backdrop');
  const lowBackdrop = await js(canvasGeometry);
  await input('rngRhythmSize', 180);
  const tallBackdrop = await js(canvasGeometry);
  check('通栏切换立即对齐窗口下沿与全宽，大小滑块只调节高度', lowBackdrop.fullWidth && lowBackdrop.sharp
    && tallBackdrop.fullWidth && tallBackdrop.sharp && tallBackdrop.height > lowBackdrop.height, { lowBackdrop, tallBackdrop });
  await js('closeDrawers(); void 0');
  await expect('通栏在背景之上和应用之下，底栏命中播放按钮', `(() => {
    const canvas = $('#rhyCanvas'), app = $('.app'), button = $('#btnPlay');
    const bounds = button.getBoundingClientRect(), x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2;
    return canvas.parentElement === document.body && canvas.previousElementSibling.id === 'bgPhotoLayer'
      && canvas.nextElementSibling === app && getComputedStyle(canvas).position === 'fixed'
      && getComputedStyle(canvas).zIndex === '1' && getComputedStyle(canvas).pointerEvents === 'none'
      && getComputedStyle(app).position === 'relative' && getComputedStyle(app).zIndex === '2'
      && getComputedStyle($('#bgPhotoLayer')).zIndex === '0' && getComputedStyle(document.body, '::before').zIndex === '0'
      && y >= canvas.getBoundingClientRect().top && document.elementFromPoint(x, y)?.closest('button') === button;
  })()`);
  await input('rngRhythmOpacity', 10);
  await expect('不透明度调至 10% 时通栏立即变淡', `${barAlpha} > 0 && ${barAlpha} <= 26
    && rhythm.pen.globalAlpha === .1 && $('#rngRhythmOpacity').nextElementSibling.value === '10%'`);
  await input('rngRhythmOpacity', 85);
  await expect('不透明度调至 85% 时通栏立即加深', `${barAlpha} > 26 && rhythm.pen.globalAlpha === .85
    && $('#rngRhythmOpacity').nextElementSibling.value === '85%'`);
  check('通栏模式、高度和不透明度持久化', await until(() => {
    const { barsMode, barScale, barOpacity } = read(path.join(profile, 'settings.json')).customTheme.rhythm;
    return barsMode === 'backdrop' && barScale === 1.8 && barOpacity === .85;
  }));
  const [width, height] = win.getContentSize();
  win.setContentSize(width + 124, height + 88);
  await expect('窗口 resize 后通栏重新对齐并更新 DPR 缓冲区', `(() => {
    const g = ${canvasGeometry}; return g.fullWidth && g.sharp && g.innerWidth > ${tallBackdrop.innerWidth};
  })()`);
  await js('setFullscreen(true)');
  await expect('全屏下通栏全宽并按 DPR 对齐', `isFs && (${canvasGeometry}).fullWidth && (${canvasGeometry}).sharp`);
  await js('setFullscreen(false)');
  win.setContentSize(width, height);
  await expect('退出全屏恢复窗口通栏尺寸', `!isFs && innerWidth === ${tallBackdrop.innerWidth} && (${canvasGeometry}).fullWidth && (${canvasGeometry}).sharp`);
  await segment('segRhythmBarsMode', 'compact');
  await expect('切回居中紧凑后沿用不透明度并避开控制栏', `(${canvasGeometry}).safe && rhythm.pen.globalAlpha === .85 && ${barAlpha} > 0`);
  await js('window.probeRhythmSource = rhythm.source; void 0');
  await click('#swRhythm');
  await expect('关闭律动立即清空画布及 CSS，混音继续播放', `(${sleeping}) && ${barAlpha} === 0 && !audio.paused && !rhythm.analysing`);
  await click('#swRhythm');
  await expect('再次开启复用已连接的媒体源', `rhythm.source === window.probeRhythmSource && rhythm.analysing && (${renderedEffects(['bars'])})`);

  await js('toggleUsbExclusive(true)');
  await expect('切换模拟 WASAPI 独占并退出混音分析', "S.excl.active && rhythm.backend === 'exclusive' && !rhythm.analysing");
  check('独占会话请求启用遥测', await until(() => telemetryCalls.at(-1) === true), telemetryCalls);
  const packet = () => win.webContents.send('excl:event', {
    ev: 'rhythm', bass: .9, level: .7, bands: Array.from({ length: 16 }, (_, i) => (16 - i) / 16)
  });
  await toggleEffect('ambient');
  await toggleEffect('ring');
  packet();
  await expect('模拟独占遥测同时驱动三项特效', renderedEffects(effectNames));

  const { dim, bright } = await js(`(() => {
    const style = document.body.style, previous = style.getPropertyValue('--rhy-glow');
    const measure = value => {
      style.setProperty('--rhy-glow', value);
      const halo = ${halo};
      const scale = new DOMMatrixReadOnly(halo.transform).a;
      const background = getComputedStyle(document.body, '::before').backgroundImage.split(/, (?=(?:radial|linear)-gradient)/);
      return { scale, opacity: Number(halo.opacity), background, shadow: getComputedStyle($('#cover')).boxShadow };
    };
    try { return { dim: measure('.2'), bright: measure('.8') }; }
    finally { style.setProperty('--rhy-glow', previous); }
  })()`);
  check('封面后方呼吸光晕随包络扩张并提亮，外缘辉光同步变化', bright.scale - dim.scale > .15
    && Math.abs(bright.opacity - dim.opacity - .6 * .62) < .01 && bright.shadow !== dim.shadow, { dim, bright });
  check('整屏两团径向光晕均响应包络', dim.background.length === 3 && bright.background.length === 3
    && bright.background[0] !== dim.background[0] && bright.background[1] !== dim.background[1]
    && bright.background[2] === dim.background[2], { dim, bright });

  check('开启低动效立即停止绘制并隐藏呼吸光晕', await js(`$('#swLowMotion').click(); Boolean(${sleeping})`));
  packet();
  await expect('低动效即时归零，忽略后续遥测并关闭歌词模糊', `(${sleeping}) && +${css('lyr-blur-mul')} === 0`);
  check('低动效向主进程关闭遥测', await until(() => telemetryCalls.at(-1) === false), telemetryCalls);
  await click('#swLowMotion');
  await expect('退出低动效后恢复律动', effectClasses(effectNames));
  check('页面转为隐藏时呼吸光晕立即归零', await js(`Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange')); Boolean(${sleeping})`));
  packet();
  await expect('document.hidden 即时停止绘制和遥测', sleeping);
  check('隐藏态向主进程关闭遥测', await until(() => telemetryCalls.at(-1) === false), telemetryCalls);
  await js("delete document.hidden; document.dispatchEvent(new Event('visibilitychange'));");
  await expect('页面重新可见后恢复律动', effectClasses(effectNames));
  win.webContents.setBackgroundThrottling(true);
  win.hide();
  await expect('主窗口隐藏也会休眠', sleeping);
  win.showInactive();
  await expect('主窗口恢复后重新绘制', effectClasses(effectNames));
  check('单独关闭氛围呼吸后立即归零和隐藏，频谱及光环继续运行', await js(`
    $('#segRhythmStyle button[data-effect="ambient"]').click();
    Boolean((${ambientHidden}) && rhythm.frame && (${effectClasses(['bars', 'ring'])}))`));
  await toggleEffect('bars');
  await toggleEffect('ring');
  await expect('独占播放中取消全部特效后清空画布并休眠', `(${sleeping}) && ${selectedEffects([])} && ${barAlpha} === 0 && !pbPaused()`);
  check('独占播放中取消全部特效会关闭遥测', await until(() => telemetryCalls.at(-1) === false), telemetryCalls);
  await toggleEffect('ring');
  await expect('重新启用单项特效时恢复独占后端', "rhythm.backend === 'exclusive'");
  await toggleEffect('ambient');
  packet();
  await expect('暂停前两种封面特效均已点亮', renderedEffects(['ambient', 'ring']));
  win.webContents.send('excl:event', { ev: 'state', playing: false });
  await expect('独占暂停停止绘制和遥测', sleeping);
  check('暂停向主进程关闭遥测', await until(() => telemetryCalls.at(-1) === false), telemetryCalls);
  check('三种律动均为不可交互的辅助装饰', await js(`['#rhyCanvas','#coverTilt > .rhy-ring'].every(s =>
    $(s).getAttribute('aria-hidden') === 'true' && getComputedStyle($(s)).pointerEvents === 'none')
    && ${halo}.pointerEvents === 'none' && ${halo}.zIndex === '-1'
    && ${json(stageButtons)}.join() === $$('.bar button,.stage button,.ctrl button').map(b => b.id).join()`));
}

function finish(code) {
  if (finishing) return;
  finishing = true;
  clearTimeout(watchdog);
  const clean = () => {
    app.releaseSingleInstanceLock();
    try {
      if (tmp && !isRestart) {
        const resolved = fs.realpathSync(tmp);
        if (path.dirname(resolved) !== fs.realpathSync(os.tmpdir()) || !path.basename(resolved).startsWith(prefix)) {
          throw new Error('临时目录路径校验失败');
        }
        try {
          fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
        } catch (error) {
          const sessionDir = path.join(resolved, 'chromium') + path.sep;
          const lockedSession = process.platform === 'win32' && ['EPERM', 'EBUSY'].includes(error.code)
            && typeof error.path === 'string' && path.resolve(error.path).startsWith(sessionDir);
          if (!lockedSession) throw error;
          // Chromium 退出后才释放部分缓存文件，应用配置可先删掉。
          fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
        }
      }
    } catch (error) {
      console.error('临时目录清理失败：' + error.message);
      code = 2;
    }
    console.log(`通过 ${passed} 项，退出码 ${code}`);
    app.exit(code);
  };
  if (!app.isReady()) { clean(); return; }
  const forced = setTimeout(() => {
    code = 2;
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    clean();
  }, 5500);
  app.once('will-quit', event => {
    event.preventDefault();
    clearTimeout(forced);
    setImmediate(clean);
  });
  app.quit();
}

async function run() {
  watchdog = setTimeout(() => { console.error('离线端到端探针超时'); finish(2); }, 90_000);
  prepare();
  app.on('browser-window-created', (_event, window) => {
    win = window;
    window.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 2 && !/Autofill|DevTools|Electron Security/.test(msg)) errors.push(msg);
    });
    window.webContents.on('render-process-gone', (_e, details) => errors.push('渲染进程退出：' + details.reason));
    window.webContents.on('preload-error', (_e, _path, error) => errors.push('预加载失败：' + error.message));
    window.webContents.on('did-fail-load', (_e, code, reason, _url, mainFrame) => {
      if (mainFrame) errors.push('页面加载失败：' + code + ' ' + reason);
    });
  });
  require('../main');
  mockNativePlayback();
  const ready = await until(() =>
    win && !win.webContents.isLoading() && win.webContents.getURL()
    && js(`typeof S !== 'undefined' && S.q.length === 1 && $('#verNum').textContent === ${json('v' + pkg.version)}`), 12_000);
  if (!ready) throw new Error('播放器未能启动：' + json({
    url: win?.webContents.getURL(), loading: win?.webContents.isLoading(), errors
  }));
  if (isRestart) {
    await expect('启动恢复确认', `${importedFont(fonts.woff2)}
      && ${css('rhy-bar-scale')} === '1.8' && $('#rngRhythmSize').nextElementSibling.value === '180%'`);
    check('独立启动无渲染错误', errors.length === 0, errors);
    finish(0);
    return;
  }
  check('播放器以隔离配置启动且版本与产品名正确', app.getPath('userData') === profile
    && pkg.build.productName === "Nckik's music");
  win.showInactive();
  win.webContents.setBackgroundThrottling(false);
  await js(`(() => { const style = document.createElement('style'); style.textContent =
    '*{transition:none!important}*:not(#flowArtwork canvas){animation:none!important}'; document.head.append(style); })()`);
  await probeLayout();
  await probeAccountCards();
  await probeTheme();
  await probeBackup();
  await probeCoverTilt();
  await probeRhythm();
  check('队列滚动后拖动首个可见行，按原下标排序并清除落点', await js(`(async () => {
    closeDrawers();
    closePops();
    S.settings.playlist = Array.from({length:24}, (_, i) => ({ id:'ne:' + (i+10), title:'测试' + i, artist:'测试' }));
    rebuildQueue();
    $('#btnPl').click();
    const body = $('#plBody');
    const wait = () => new Promise(resolve => requestAnimationFrame(resolve));
    await wait();
    body.scrollTop = 4 * PL_ROW_H;
    await wait();
    await wait();
    const row = body.querySelector('[data-i="4"]');
    const top = body.getBoundingClientRect().top;
    if (!row || Math.abs(row.getBoundingClientRect().top - top) > 1) return false;
    const send = (target, type, index) => target.dispatchEvent(new PointerEvent(type, {
      bubbles:true, pointerId:17, button:0, clientY:top + (index + .5) * PL_ROW_H
    }));
    send(row, 'pointerdown', 0);
    send(window, 'pointermove', 2);
    const marked = !!body.querySelector('[data-i="6"].pl-drop-after');
    send(window, 'pointerup', 2);
    const valid = marked && plItems()[6].id === 'ne:14' && !body.classList.contains('dragging')
      && !body.querySelector('.pl-drop-after') && getComputedStyle(body).maskImage === 'none';
    closePops();
    return valid;
  })()`));
  await js(`(() => {
    closeDrawers();
    const items = ['甲', '乙', '丙'].map((title,i) => ({ title, artist: '测试', id: 'ne:' + (i+1) }));
    S.settings.playlist = items;
    rebuildQueue();
    $('#btnPl').click();
    $('#plSearch').value = '丙';
    $('#plSearch').dispatchEvent(new Event('input'));
  })()`);
  check('队列搜索保留原始下标', await js("$('#plBody .pl-row')?.dataset.i === '2'"));
  await click('#plEdit');
  await click('#plAll');
  await click('#plRemoveSelected');
  check('批量移除只作用于选中项', await js("plItems().map(t => t.id).join() === 'ne:1,ne:2'"));
  await click('#plUndo');
  check('撤销恢复原始顺序', await js("plItems().map(t => t.id).join() === 'ne:1,ne:2,ne:3'"));
  check('渲染层无 JavaScript 或资源加载错误', errors.length === 0, errors);
  finish(0);
}

if (!app) {
  console.error('请使用 Electron 运行离线端到端探针');
  process.exitCode = 2;
} else run().catch(error => {
  console.error(error.stack || error);
  finish(error instanceof ProbeFailure ? 1 : 2);
});
