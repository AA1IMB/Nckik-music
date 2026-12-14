'use strict';
// Electron 33 + WebGL2 + FFmpeg 管道无损帧渲染器（支持 --preview 关键帧审片与全片 1080p60 导出）

const {app, BrowserWindow} = require('electron');
const {spawn, execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

const ROOT = path.resolve(__dirname, '../..');
const PROMO_DIR = path.join(ROOT, 'promo');
const WORK = path.join(ROOT, '.tmp/apple-promo');
const ASSETS = path.join(WORK, 'assets');
const FRAMES = path.join(WORK, 'frames');
const PREVIEW_DIR = path.join(WORK, 'preview');
const PROFILE = path.join(WORK, 'render-profile');

const IS_PREVIEW = process.argv.includes('--preview');
const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 60;
const TOTAL_FRAMES = 3600;

fs.mkdirSync(PROFILE, {recursive: true});
fs.mkdirSync(PREVIEW_DIR, {recursive: true});
app.setPath('userData', PROFILE);
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// 确保 WebGL2 在无头离屏环境下稳定可用（硬件优先，必要时自动回落 SwiftShader）
app.commandLine.appendSwitch('enable-webgl');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

function resolveFfmpeg() {
  const out = execFileSync('python', [
    '-c',
    'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())',
  ], {encoding: 'utf8'}).trim();
  if (!out || !fs.existsSync(out)) {
    throw new Error('未能定位 ffmpeg 可执行文件: ' + out);
  }
  return out;
}

// 预览关键帧清单（覆盖全片 9 幕核心视觉高峰 + 宣传片封面帧）
const PREVIEW_SHOTS = [
  ['01_prism',    Math.round(1.6 * FPS)],
  ['02_brand',    Math.round(4.4 * FPS)],
  ['03_hero',     Math.round(8.2 * FPS)],
  ['04_win_main', Math.round(12.6 * FPS)],
  ['05_win_q',    Math.round(15.6 * FPS)],
  ['06_win_set',  Math.round(17.9 * FPS)],
  ['07_wasapi',   Math.round(22.0 * FPS)],
  ['08_android',  Math.round(27.2 * FPS)],
  ['09_glass_sw', Math.round(34.6 * FPS)],
  ['10_glass_vs', Math.round(38.8 * FPS)],
  ['11_lan_sync', Math.round(44.5 * FPS)],
  ['12_bento',    Math.round(51.8 * FPS)],
  ['13_finale',   Math.round(56.4 * FPS)],
];

async function writeChunk(stream, buf) {
  if (!stream.write(buf)) {
    await new Promise(resolve => stream.once('drain', resolve));
  }
}

async function run() {
  const tStart = Date.now();
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    useContentSize: true,
    frame: false,
    show: false,
    enableLargerThanScreen: true,
    backgroundColor: '#000000',
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      nodeIntegration: false,
      contextIsolation: false,
      webSecurity: false,
    },
  });

  const wc = win.webContents;
  wc.setFrameRate(60);
  wc.on('console-message', (_, level, msg) => {
    if (level >= 2) console.error('[Stage]', msg);
  });

  // 像素级帧号哨兵验帧：严格等待 (0,0) 像素精确匹配目标帧号 fi，彻底杜绝滞后帧、重复帧与半帧撕裂
  let targetSentinel = null;
  let pendingPaint = null;

  function matchesSentinel(buf, fi) {
    // BGRA 字节序：buf[0]=B, buf[1]=G, buf[2]=R
    const expR = fi & 255;
    const expG = (fi >> 8) & 255;
    const expB = (fi * 73 + 29) & 255;
    return Math.abs(buf[2] - expR) <= 2 && Math.abs(buf[1] - expG) <= 2 && Math.abs(buf[0] - expB) <= 2;
  }

  function healSentinel(buf) {
    // 用 (2,0) 邻近像素无痕覆写 (0,0)..(1,1) 2x2 哨兵区
    const src0 = 2 * 4;
    const row = WIDTH * 4;
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 2; x++) {
        const dst = y * row + x * 4;
        buf[dst] = buf[src0];
        buf[dst + 1] = buf[src0 + 1];
        buf[dst + 2] = buf[src0 + 2];
        buf[dst + 3] = 255;
      }
    }
    return buf;
  }

  wc.on('paint', (_event, _dirty, image) => {
    if (!pendingPaint || targetSentinel === null) return;
    const raw = image.toBitmap();
    if (raw.length === WIDTH * HEIGHT * 4 && matchesSentinel(raw, targetSentinel)) {
      const done = pendingPaint;
      pendingPaint = null;
      targetSentinel = null;
      done(healSentinel(raw));
    }
  });

  async function renderAndGrabRaw(fi) {
    const waitPaint = new Promise((resolve, reject) => {
      targetSentinel = fi;
      const timer = setTimeout(() => {
        if (pendingPaint) {
          pendingPaint = null;
          targetSentinel = null;
          reject(new Error(`第 ${fi} 帧像素同步超时`));
        }
      }, 4000);
      pendingPaint = buf => {
        clearTimeout(timer);
        resolve(buf);
      };
    });
    await wc.executeJavaScript(`window.renderFrame(${fi})`);
    wc.invalidate();
    return await waitPaint;
  }

  await win.loadFile(path.join(__dirname, 'stage.html'));

  const initConfig = {
    assetsBaseUrl: pathToFileURL(ASSETS + path.sep).href,
    framesBaseUrl: pathToFileURL(FRAMES + path.sep).href,
    syncUrl: pathToFileURL(path.join(WORK, 'audio_sync.json')).href,
  };
  const initRes = await wc.executeJavaScript(`window.initStage(${JSON.stringify(initConfig)})`);
  console.log('舞台初始化完成:', JSON.stringify(initRes));

  if (IS_PREVIEW) {
    const {nativeImage} = require('electron');
    for (const [name, fi] of PREVIEW_SHOTS) {
      const raw = await renderAndGrabRaw(fi);
      const img = nativeImage.createFromBuffer(raw, {width: WIDTH, height: HEIGHT});
      const outPath = path.join(PREVIEW_DIR, `${name}.png`);
      fs.writeFileSync(outPath, img.toPNG());
      console.log(`预览帧 ${name} (f=${fi}) -> ${outPath}`);
    }
    win.destroy();
    console.log(`全部 ${PREVIEW_SHOTS.length} 张关键帧生成完毕，耗时 ${((Date.now() - tStart) / 1000).toFixed(1)}s`);
    return;
  }

  // 全片 1080p60 管道直写 FFmpeg（零中间 PNG 落盘，高速高画质）
  const {nativeImage} = require('electron');
  const ffmpeg = resolveFfmpeg();
  const wavPath = path.join(WORK, 'score_apple.wav');
  const outMp4 = path.join(PROMO_DIR, 'NckiksMusic-Apple.mp4');
  const outCover = path.join(PROMO_DIR, 'NckiksMusic-Apple-cover.jpg');

  const ffArgs = [
    '-nostdin', '-hide_banner', '-loglevel', 'warning', '-y',
    '-f', 'rawvideo',
    '-pixel_format', 'bgra',
    '-video_size', `${WIDTH}x${HEIGHT}`,
    '-framerate', String(FPS),
    '-i', 'pipe:0',
    '-i', wavPath,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '16',
    '-profile:v', 'high',
    '-level:v', '4.2',
    '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709',
    '-color_trc', 'bt709',
    '-colorspace', 'bt709',
    '-c:a', 'aac',
    '-b:a', '256k',
    '-ar', '48000',
    '-ac', '2',
    '-movflags', '+faststart',
    '-shortest',
    outMp4,
  ];

  console.log('启动 FFmpeg 编码管道:', outMp4);
  const ff = spawn(ffmpeg, ffArgs, {stdio: ['pipe', 'inherit', 'inherit']});
  let ffError = null;
  ff.on('error', err => { ffError = err; });
  const ffClosed = new Promise((resolve, reject) => {
    ff.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error('FFmpeg 退出码异常: ' + code));
    });
  });

  const coverFrameIdx = Math.round(8.4 * FPS); // 双端英雄同台最佳构图作为封面

  for (let fi = 0; fi < TOTAL_FRAMES; fi++) {
    if (ffError) throw ffError;
    const raw = await renderAndGrabRaw(fi);
    await writeChunk(ff.stdin, raw);

    if (fi === coverFrameIdx) {
      const covImg = nativeImage.createFromBuffer(raw, {width: WIDTH, height: HEIGHT});
      fs.writeFileSync(outCover, covImg.toJPEG(95));
    }

    if ((fi + 1) % 300 === 0 || fi === TOTAL_FRAMES - 1) {
      const elapsed = (Date.now() - tStart) / 1000;
      const fpsNow = (fi + 1) / Math.max(elapsed, 0.1);
      const eta = (TOTAL_FRAMES - fi - 1) / Math.max(fpsNow, 0.1);
      console.log(`进度: ${fi + 1}/${TOTAL_FRAMES} (${(((fi + 1) / TOTAL_FRAMES) * 100).toFixed(1)}%) | ${fpsNow.toFixed(1)} fps | 预计剩余 ${eta.toFixed(0)}s`);
    }
  }

  ff.stdin.end();
  await ffClosed;
  win.destroy();

  const sizeMB = (fs.statSync(outMp4).size / (1024 * 1024)).toFixed(2);
  console.log(`全片渲染完成: ${outMp4} (${sizeMB} MB), 封面: ${outCover}, 总耗时 ${((Date.now() - tStart) / 1000).toFixed(1)}s`);
}

app.whenReady().then(run).then(() => app.exit(0)).catch(err => {
  console.error(err);
  app.exit(1);
});
