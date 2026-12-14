'use strict';
// 仅加载本地渲染模板和组件，所有演示状态均保存在离屏窗口内。
const {app, BrowserWindow, session} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const qr = require('../../player/node_modules/qrcode-generator');

const root = path.resolve(__dirname, '../..');
const renderer = path.join(root, 'player/renderer');
const work = path.join(root, '.tmp/apple-promo');
const assets = path.join(work, 'assets');
const profile = path.join(work, 'electron-profile');
fs.mkdirSync(profile, {recursive: true});
fs.mkdirSync(assets, {recursive: true});
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '2');
app.commandLine.appendSwitch('disable-background-networking');

function saveJson(name, data) {
  fs.writeFileSync(path.join(assets, name + '.json'), JSON.stringify(data));
}

function makeQR() {
  const code = qr(0, 'M');
  code.addData('https://github.com/AA1IMB/Nckik-music/releases');
  code.make();
  const indices = Array.from({length: code.getModuleCount()}, (_, i) => i);
  saveJson('qr', indices.map(y => indices.map(x => Number(code.isDark(y, x)))));
}

// 下列函数在播放器页面中执行，使用页面本身的状态、取色和组件函数。
function setup(urls) {
  const songs = [
    ['/demo.flac', '落日回声', 'Nckik', 'Afterglow', 218, '本地 FLAC', '236,53,32'],
    ['ne:2', '暮色之间', 'Luma', 'Violet Hour', 241, '网易云', '137,94,236'],
    ['qq:3', '环形轨道', 'NOVA', 'Orbit', 196, 'QQ 音乐', '40,157,255'],
    ['bil:4', '夏日来信', '林屿', 'Verdant', 253, '哔哩哔哩']
  ];
  const playlist = songs.map(([id, title, artist, album, duration, source], i) =>
    ({id, title, artist, album, duration, source, url: urls[i]}));
  S.settings = {
    playlist, quality: 'hires', usbExclusive: true, volume: 1,
    customTheme: normalizeCustomTheme({
      cover3d: true, rhythm: {enabled: true, effects: {ambient: true, bars: true}}
    })
  };
  S.q = playlist.map(item => ({id: item.id, item, t: {...item, path: item.id}}));
  S.favSet.add(playlist[0].id);
  S.favSet.add(playlist[2].id);
  trackArt = item => ({kind: 'url', key: item.url});
  $('#lyrEmpty').hidden = true;
  $('#lyrEmpty').style.display = 'none';
  $('#icPlay').style.display = 'none';
  $('#icPause').style.display = '';
  $('#cover').className = 'cover has-art';
  $('#plNum').textContent = playlist.length;
  $('#plCount').textContent = playlist.length + ' 首';
  $('#idnAva').textContent = 'N';

  // 隐藏滚动区中与本镜头无关的分组，让预设、质感和律动在一屏内展示。
  const style = document.createElement('style');
  style.textContent = [
    '*,*::before,*::after{transition:none!important;animation:none!important}',
    '.stime{visibility:hidden}',
    '#pane-secTheme > :not(#themeCustomMount),',
    '#themeCustomMount > :has(#btnThemeBgPick), #themeCustomMount > :has(#btnThemeExport),',
    '#themeCustomMount > .lbl:has(+ .group #btnThemeBgPick),',
    '#themeCustomMount > .lbl:has(+ .group #btnThemeExport),',
    '#themeCustomMount .line:has(#selThemeFont,#btnThemeFontPick),',
    '#lblRhythmStyle + .group > .line:nth-child(n+3){display:none}',
    '#lblThemePreset{margin-top:0} #themeCustomMount .lbl:not(:first-child){margin-top:11px}',
    '#dSet .line{padding-block:6px} #popPl{width:398px}'
  ].join('\n');
  document.head.append(style);

  window.song = async i => {
    S.i = i;
    const item = playlist[i];
    const mode = i === 1 ? 'light' : 'dark';
    const rgb = songs[i][6];
    const hex = '#' + rgb.split(',').map(x => Number(x).toString(16).padStart(2, '0')).join('');
    document.body.dataset.theme = mode;
    const tokens = resolveThemeTokens(S.settings.customTheme, {resolvedMode: mode, coverAccent: hex});
    applyAccentTokens(tokens);
    document.body.style.setProperty('--acRgb', rgb);
    $('#npT').textContent = item.title;
    $('#npA').textContent = item.artist + ' · ' + item.album;
    $('#npF').textContent = 'FLAC · 24 bit · 96 kHz · ' + fmt(item.duration);
    $('#coverImg').src = item.url;
    await $('#coverImg').decode();
    await document.fonts.ready;
    const measure = selector => {
      const {x, y, width, height} = $(selector).getBoundingClientRect();
      return [x, y, width, height];
    };
    return [measure('.lyrcol'), measure('.track'), measure('#cover'), innerWidth, innerHeight];
  };
}

async function panel(id) {
  for (const el of $$('.pop.show,.drawer.show')) el.classList.remove('show');
  const el = $('#' + id);
  el.classList.add('show');
  if (id === 'popPl') {
    renderPlRows();
    $$('.pl-a', el).forEach((row, i) => row.textContent += ' · ' + S.settings.playlist[i].source);
    await Promise.all($$('.th img', el).map(async img => {
      img.loading = 'eager';
      await img.decode();
      img.parentElement.classList.add('art');
    }));
  } else if (id === 'dSet') {
    bindThemeSettings();
    syncThemeControls(resolveThemeTokens(S.settings.customTheme, {resolvedMode: 'dark'}));
  } else if (id === 'popFmt') {
    // 离线填充播放器原生音质面板所需的文件和输出链路字段。
    Object.assign(curTrack(), {codec: 'FLAC', sampleRate: 96000, bitDepth: 24, bitrate: 2876000});
    S.lyricSrc = '内嵌歌词';
    S.excl.active = true;
    S.excl.info = {hwRate: 96000, hwBits: 24, bitPerfect: true, driverMode: 'event'};
    renderFmtPopover();
  }
  await document.fonts.ready;
  if (el.classList.contains('pop')) {
    el.style.left = '740px';
    el.style.top = Math.floor((innerHeight - el.offsetHeight) / 2) + 'px';
  }
  const {x, y, width, height} = el.getBoundingClientRect();
  const body = id === 'dSet' ? $('#setBody') : el;
  if (body.scrollHeight > body.clientHeight + 1 || x < 0 || y < 0 ||
      x + width > innerWidth || y + height > innerHeight) {
    throw new Error(id + ' 面板未完整显示，内容高度 ' + body.scrollHeight + '/' + body.clientHeight);
  }
  return {x: Math.floor(x), y: Math.floor(y), width: Math.ceil(width), height: Math.ceil(height)};
}

async function capture() {
  console.log('Electron', process.versions.electron);
  session.defaultSession.webRequest.onBeforeRequest(
    {urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*']},
    (_, done) => done({cancel: true}));
  const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8')
    .replace('<head>', '<head><base href="' + pathToFileURL(renderer + path.sep).href + '">')
    .replace(/<script\s+src="(?:app|p2)\.js"><\/script>/g, '');
  const stage = path.join(work, 'stage.html');
  fs.writeFileSync(stage, html);
  const win = new BrowserWindow({
    width: 1280, height: 760, frame: false, show: false, enableLargerThanScreen: true,
    webPreferences: {offscreen: true, backgroundThrottling: false, nodeIntegration: false,
      contextIsolation: true, sandbox: !app.commandLine.hasSwitch('single-process')}
  });
  const wc = win.webContents;
  console.log('已建立离屏窗口');
  wc.on('did-fail-load', (_, code, reason) => console.error(code, reason));
  wc.on('console-message', (_, level, message) => { if (level >= 2) console.warn(message); });
  await win.loadFile(stage);
  console.log('已载入离线模板');
  const run = (fn, arg) => wc.executeJavaScript('(' + fn.toString() + ')(' + JSON.stringify(arg) + ')');
  const urls = [0, 1, 2, 3].map(i => pathToFileURL(path.join(assets, 'art' + i + '.png')).href);
  await run(setup, urls);

  async function shot(name, box) {
    // 离屏窗口在部分显示驱动上会暂停动画帧回调，留出合成与绘制时间。
    await new Promise(resolve => setTimeout(resolve, 320));
    const frame = box ? await wc.capturePage(box) : await wc.capturePage();
    const png = frame.toPNG({scaleFactor: 2});
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    if (w !== 2 * (box?.width || 1280) || h !== 2 * (box?.height || 760)) {
      throw new Error(name + ' 截图缩放异常 ' + w + '×' + h);
    }
    fs.writeFileSync(path.join(assets, 'win_' + name + '.png'), png);
    console.log(name, w, h, png.length);
  }

  let geometry;
  for (const [i, name] of ['dark', 'light', 'orbit'].entries()) {
    const rects = await run(i => window.song(i), i);
    if (i && JSON.stringify(rects) !== JSON.stringify(geometry)) throw new Error('主界面布局不一致');
    geometry = rects;
    await shot(name);
  }
  // 沿用旧版渲染器的顺序和逻辑像素单位，映射到截图时各坐标乘二。
  saveJson('win_geometry', geometry);
  await run(i => window.song(i), 0);
  for (const [id, name] of [['popPl', 'queue'], ['dSet', 'settings'], ['popFmt', 'quality']]) {
    await shot(name, await run(panel, id));
  }
  makeQR();
  win.destroy();
}

setTimeout(() => { console.error('离屏捕获超时'); app.exit(1); }, 30000).unref();
app.whenReady().then(capture).then(() => app.exit(0)).catch(err => {
  console.error(err);
  app.exit(1);
});
