'use strict';
// 帧级确定性 Apple Keynote 宣传片导演引擎（1920x1080 @ 60fps，共 3600 帧）

(function () {
  const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const invLerp = (a, b, v) => clamp((v - a) / (b - a));
  const smooth = t => {
    const x = clamp(t);
    return x * x * (3 - 2 * x);
  };
  const smoother = t => {
    const x = clamp(t);
    return x * x * x * (x * (x * 6 - 15) + 10);
  };
  const easeOutExpo = t => {
    const x = clamp(t);
    return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
  };
  const easeOutQuint = t => {
    const x = clamp(t);
    return 1 - Math.pow(1 - x, 5);
  };
  const easeInOutCubic = t => {
    const x = clamp(t);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  };
  // 临界欠阻尼微回弹弹簧（Apple Keynote 卡片弹入质感）
  const springPop = t => {
    const x = clamp(t);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    return 1 - Math.exp(-7.2 * x) * Math.cos(x * Math.PI * 2.1);
  };
  const lerpVec3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  // 分段入场-停留-淡出窗口
  const windowAlpha = (t, in0, in1, out0, out1) => smooth(invLerp(in0, in1, t)) * (1 - smooth(invLerp(out0, out1, t)));

  const VERSES = [
    ['慢一点，等一等风', 'Slow down and wait for the breeze'],
    ['沿着海岸向西走', 'Walk west along the shore'],
    ['把黄昏装进口袋', 'Slip the evening into my pocket'],
    ['让海浪替我们倒数', 'Let the waves count down for us'],
    ['当落日沉入海面', 'As the sun slips into the sea'],
    ['每一朵浪都有回声', 'Every wave echoes back'],
    ['你把耳机分我一半', 'You share an earbud with me'],
    ['整座城市慢了下来', 'And the whole city slows down'],
    ['直到月光漫过肩膀', 'Until moonlight spills over our shoulders'],
    ['我们还在听那首歌', 'We are still listening to that song'],
  ];

  // 各幕演播室极光调色板（线性近似 RGB）
  const PALETTES = [
    { t: 0.0,  a: [0.95, 0.30, 0.18], b: [0.32, 0.34, 0.92], c: [0.16, 0.72, 0.96] }, // Cold Open
    { t: 6.0,  a: [0.96, 0.34, 0.20], b: [0.36, 0.28, 0.88], c: [0.18, 0.58, 0.95] }, // Dual Hero
    { t: 11.0, a: [0.94, 0.30, 0.16], b: [0.52, 0.24, 0.84], c: [0.95, 0.54, 0.26] }, // Windows Craft
    { t: 19.0, a: [0.96, 0.38, 0.22], b: [0.18, 0.62, 0.98], c: [0.42, 0.32, 0.92] }, // WASAPI Engine
    { t: 25.0, a: [0.22, 0.72, 1.00], b: [0.48, 0.34, 0.96], c: [0.96, 0.42, 0.26] }, // Android 2.5MB
    { t: 33.0, a: [0.18, 0.80, 1.00], b: [0.56, 0.38, 0.98], c: [0.98, 0.46, 0.36] }, // Liquid Glass
    { t: 42.0, a: [0.35, 0.66, 0.98], b: [0.95, 0.46, 0.36], c: [0.48, 0.44, 0.96] }, // Light LAN Sync
    { t: 47.0, a: [0.95, 0.34, 0.22], b: [0.24, 0.72, 1.00], c: [0.52, 0.34, 0.96] }, // Bento Climax
    { t: 54.0, a: [0.90, 0.28, 0.18], b: [0.26, 0.32, 0.78], c: [0.16, 0.52, 0.86] }, // Finale
  ];

  function samplePalette(t) {
    for (let i = 0; i < PALETTES.length - 1; i++) {
      const p0 = PALETTES[i], p1 = PALETTES[i + 1];
      if (t >= p0.t && t <= p1.t) {
        const u = smoother(invLerp(p0.t, p1.t, t));
        return {
          a: lerpVec3(p0.a, p1.a, u),
          b: lerpVec3(p0.b, p1.b, u),
          c: lerpVec3(p0.c, p1.c, u),
        };
      }
    }
    const last = PALETTES[PALETTES.length - 1];
    return { a: last.a, b: last.b, c: last.c };
  }

  const $ = id => document.getElementById(id);

  let shader = null;
  let fxCtx = null;
  let winCtx = null;
  let phoneMainCtx = null;
  let phoneLeftCtx = null;
  let phoneRightCtx = null;
  let loupeCtx = null;

  let syncData = null;
  let winGeom = null;
  let assetsBaseUrl = '';
  let framesBaseUrl = '';

  // 帧图片轻量 LRU 缓存，避免重复创建 Image 与内存暴涨
  const imgCache = new Map();
  const MAX_CACHE = 40;

  async function loadFrameImage(prefix, idx, maxCount) {
    const clamped = Math.max(1, Math.min(maxCount, Math.round(idx)));
    const key = prefix + '_' + String(clamped).padStart(4, '0');
    if (imgCache.has(key)) return imgCache.get(key);
    const img = new Image();
    img.src = framesBaseUrl + key + '.jpg';
    await img.decode();
    imgCache.set(key, img);
    if (imgCache.size > MAX_CACHE) {
      const firstKey = imgCache.keys().next().value;
      imgCache.delete(firstKey);
    }
    return img;
  }

  function loadStaticImage(el, url) {
    return new Promise((resolve, reject) => {
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
  }

  function drawQR(canvas, matrix) {
    const ctx = canvas.getContext('2d');
    const n = matrix.length;
    const pad = 16;
    const size = canvas.width;
    const cell = (size - pad * 2) / n;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#111116';
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (matrix[y][x]) {
          ctx.fillRect(pad + x * cell, pad + y * cell, Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
  }

  // 在 Windows 真实界面画布上叠加：动态逐字双语歌词 + 32 段音频律动频谱 + 播放进度条 + 3D 封面微光
  function drawWinOverlay(t, audio, lightMode, tiltPhase) {
    const ctx = winCtx;
    ctx.clearRect(0, 0, 1280, 760);
    if (!winGeom) return;
    const [lyrRect, trackRect, coverRect] = winGeom;

    // 1. 底部通栏极简音频律动频谱（位于歌词下方，不遮挡控件）
    const bars = audio.s;
    const specLeft = lyrRect[0] + 4;
    const specW = lyrRect[2] - 28;
    const specBaseY = trackRect[1] - 28;
    const barCount = bars.length;
    const step = specW / barCount;
    for (let i = 0; i < barCount; i++) {
      const u = (i + 0.5) / barCount;
      const bell = 0.45 + 0.55 * Math.sin(Math.PI * u);
      const h = 4 + bars[i] * 58 * bell;
      const x = specLeft + i * step + step * 0.22;
      const w = Math.max(3, step * 0.52);
      const grad = ctx.createLinearGradient(x, specBaseY - h, x, specBaseY);
      if (lightMode) {
        grad.addColorStop(0, 'rgba(122, 86, 224, 0.72)');
        grad.addColorStop(1, 'rgba(122, 86, 224, 0.14)');
      } else {
        grad.addColorStop(0, 'rgba(255, 118, 78, 0.85)');
        grad.addColorStop(0.6, 'rgba(255, 78, 58, 0.42)');
        grad.addColorStop(1, 'rgba(255, 78, 58, 0.06)');
      }
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(x, specBaseY - h, w, h, w * 0.5);
      ctx.fill();
    }

    // 2. 逐字高亮 YRC + 双语翻译滚动歌词
    ctx.save();
    ctx.beginPath();
    ctx.rect(lyrRect[0] - 8, lyrRect[1] + 6, lyrRect[2] + 16, lyrRect[3] - 64);
    ctx.clip();

    const posRaw = 3.2 + t * 0.36;
    const pos = posRaw % VERSES.length;
    const curIdx = Math.floor(pos);
    const frac = pos - curIdx;
    const shift = smoother(invLerp(0.80, 1.0, frac));
    const centerY = lyrRect[1] + (lyrRect[3] - 58) * 0.48;
    const stride = 96;

    for (let k = -3; k <= 3; k++) {
      const i = ((curIdx + k) % VERSES.length + VERSES.length) % VERSES.length;
      const delta = k - shift;
      const focus = clamp(1 - Math.abs(delta));
      const y = centerY + delta * stride;
      const edgeFade = clamp((lyrRect[3] * 0.48 - Math.abs(y - centerY)) / 86);
      const alpha = edgeFade * (0.28 + 0.72 * focus);
      if (alpha <= 0.01) continue;

      const [zhLine, enLine] = VERSES[i];
      const fontSize = Math.round(27 + 11 * focus);
      ctx.font = `${focus > 0.6 ? 760 : 560} ${fontSize}px "AppleKeynoteSC", "Microsoft YaHei UI", sans-serif`;
      ctx.textBaseline = 'middle';

      const x = lyrRect[0] + 6;
      if (focus > 0.65 && k === 0) {
        // 逐字扫过高亮（左亮右柔和）
        const textW = ctx.measureText(zhLine).width;
        const sweep = clamp(frac / 0.86);
        // 底层未扫过字
        ctx.fillStyle = lightMode ? `rgba(28,28,36,${alpha * 0.35})` : `rgba(255,255,255,${alpha * 0.38})`;
        ctx.fillText(zhLine, x, y - 10);
        // 裁剪扫过区域呈现高亮主色渐变
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - 4, y - fontSize, textW * sweep + 8, fontSize * 2);
        ctx.clip();
        const tGrad = ctx.createLinearGradient(x, y - 20, x + textW, y + 10);
        if (lightMode) {
          tGrad.addColorStop(0, '#5a3ec8');
          tGrad.addColorStop(1, '#1d1d24');
        } else {
          tGrad.addColorStop(0, '#ffffff');
          tGrad.addColorStop(0.75, '#ffe0d4');
          tGrad.addColorStop(1, '#ff8e70');
        }
        ctx.fillStyle = tGrad;
        ctx.fillText(zhLine, x, y - 10);
        ctx.restore();
      } else {
        ctx.fillStyle = lightMode ? `rgba(28,28,36,${alpha * 0.65})` : `rgba(245,245,247,${alpha * 0.68})`;
        ctx.fillText(zhLine, x, y - 10);
      }

      // 英文双语翻译行
      ctx.font = `450 ${Math.round(16 + 3 * focus)}px "Segoe UI", sans-serif`;
      ctx.fillStyle = lightMode ? `rgba(60,60,72,${alpha * 0.62})` : `rgba(225,228,238,${alpha * 0.56})`;
      ctx.fillText(enLine, x + 1, y + 23);
    }
    ctx.restore();

    // 3. 播放进度条实时推进 + 时间码
    const prog = clamp(0.32 + t * 0.0046, 0, 0.95);
    const tx = trackRect[0], ty = trackRect[1] + trackRect[3] * 0.5, tw = trackRect[2];
    const pGrad = ctx.createLinearGradient(tx, ty, tx + tw * prog, ty);
    if (lightMode) {
      pGrad.addColorStop(0, '#6d4ce0');
      pGrad.addColorStop(1, '#9c7dff');
    } else {
      pGrad.addColorStop(0, '#ff4d36');
      pGrad.addColorStop(1, '#ff9966');
    }
    ctx.fillStyle = pGrad;
    ctx.beginPath();
    ctx.roundRect(tx, ty - 2.2, tw * prog, 4.4, 2.2);
    ctx.fill();
    // 发光进度圆点
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(tx + tw * prog, ty, 5.2 + audio.p * 1.4, 0, Math.PI * 2);
    ctx.fill();

    // 4. 专辑封面 3D 悬停动态高光扫过 + 微光环呼吸
    const [cx, cy, cw, ch] = coverRect;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(cx, cy, cw, ch, 18);
    ctx.clip();
    const sheenX = cx + cw * (0.1 + 0.8 * (0.5 + 0.5 * Math.sin(tiltPhase)));
    const sGrad = ctx.createLinearGradient(sheenX - 180, cy, sheenX + 180, cy + ch);
    sGrad.addColorStop(0, 'rgba(255,255,255,0)');
    sGrad.addColorStop(0.5, `rgba(255,255,255,${lightMode ? 0.16 : 0.22})`);
    sGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sGrad;
    ctx.fillRect(cx, cy, cw, ch);
    ctx.restore();

    // 封面外周音频微光环
    ctx.save();
    ctx.strokeStyle = lightMode
      ? `rgba(122,86,224,${0.18 + audio.b * 0.32})`
      : `rgba(255,112,76,${0.16 + audio.b * 0.42})`;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.roundRect(cx - 2, cy - 2, cw + 4, ch + 4, 20);
    ctx.stroke();
    ctx.restore();
  }

  // 在 fxCanvas 上绘制每幕专属高精度动效（示波器、光学放大镜连线、局域网光束、粒子）
  function drawFxLayer(t, audio) {
    const ctx = fxCtx;
    ctx.clearRect(0, 0, 1920, 1080);

    // Act 4 (19.0..25.0s): WASAPI 激光信号脉冲 + 实时 24-bit 双声道无损示波器
    const a4 = windowAlpha(t, 19.2, 20.0, 24.4, 25.0);
    if (a4 > 0.01) {
      ctx.save();
      ctx.globalAlpha = a4;

      // 管道节点间的脉冲光点
      const arrowXs = [348, 630, 912];
      for (let i = 0; i < arrowXs.length; i++) {
        const u = ((t * 1.45 - i * 0.24) % 1 + 1) % 1;
        const px = arrowXs[i] + u * 44;
        const py = 492;
        const g = ctx.createRadialGradient(px, py, 0, px, py, 20);
        g.addColorStop(0, 'rgba(255, 190, 150, 0.95)');
        g.addColorStop(0.4, 'rgba(255, 96, 64, 0.55)');
        g.addColorStop(1, 'rgba(255, 96, 64, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, 20, 0, Math.PI * 2);
        ctx.fill();
      }

      // 底部精密双声道无损示波器框（深邃黑曜石玻璃质感）
      const ox = 112, oy = 808, ow = 1080, oh = 154;
      ctx.fillStyle = 'rgba(13, 15, 23, 0.84)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.13)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(ox, oy, ow, oh, 22);
      ctx.fill();
      ctx.stroke();

      // 细格基准线
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.beginPath();
      ctx.moveTo(ox + 24, oy + oh * 0.5);
      ctx.lineTo(ox + ow - 24, oy + oh * 0.5);
      ctx.stroke();

      // 绘制左右声道高精度波形曲线（融合真实音频频段能量）
      const drawWave = (color, phaseShift, ampScale, yOff) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        const pts = 220;
        for (let i = 0; i <= pts; i++) {
          const u = i / pts;
          const x = ox + 26 + u * (ow - 52);
          const env = Math.sin(Math.PI * u);
          const band = audio.s[Math.min(31, Math.floor(u * 32))];
          const w1 = Math.sin(u * 26 + t * 8.5 + phaseShift);
          const w2 = Math.sin(u * 54 - t * 13.0 + phaseShift * 1.7) * 0.45;
          const w3 = Math.cos(u * 13 + t * 4.2) * 0.35;
          const y = oy + oh * 0.5 + yOff + (w1 + w2 + w3) * (10 + 34 * (0.35 + band * 0.65)) * env * ampScale;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      };
      drawWave('rgba(255, 126, 98, 0.92)', 0.0, 1.0, -4);
      drawWave('rgba(84, 210, 255, 0.85)', 1.65, 0.82, 4);

      ctx.font = '600 13px "KeynoteMono", monospace';
      ctx.fillStyle = 'rgba(255,255,255,0.52)';
      ctx.fillText('WASAPI EXCLUSIVE STREAM · L/R PCM TELEMETRY · ZERO-ALLOCATION 16-BAND ANALYZER', ox + 26, oy + 26);
      ctx.restore();
    }

    // Act 5 (25.0..33.0s): Android 主机后方的柔和光环呼吸
    const a5 = windowAlpha(t, 25.2, 26.0, 32.3, 33.0);
    if (a5 > 0.01) {
      ctx.save();
      ctx.globalAlpha = a5 * (0.28 + audio.b * 0.22);
      const r = 240 + audio.p * 26;
      const g = ctx.createRadialGradient(1332, 528, r * 0.5, 1332, 528, r * 1.45);
      g.addColorStop(0, 'rgba(84, 210, 255, 0.35)');
      g.addColorStop(0.55, 'rgba(130, 110, 255, 0.16)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(1332, 528, r * 1.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Act 6B (36.8..41.8s): 光学放大镜指向右侧液态玻璃胶囊的精密指示线
    const a6Loupe = windowAlpha(t, 36.8, 37.5, 41.2, 41.8);
    if (a6Loupe > 0.01) {
      ctx.save();
      ctx.globalAlpha = a6Loupe;
      // 目标点精准落在右机底部悬浮液态玻璃胶囊边缘
      const sx = 1084, sy = 594;
      const tx = 1248, ty = 786;
      const grad = ctx.createLinearGradient(sx, sy, tx, ty);
      grad.addColorStop(0, 'rgba(123, 224, 255, 0.92)');
      grad.addColorStop(1, 'rgba(255, 150, 118, 0.92)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.setLineDash([]);

      // 焦点高光圆环
      ctx.strokeStyle = 'rgba(123, 224, 255, 0.95)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(tx, ty, 12 + audio.p * 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(tx, ty, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Act 7 (42.0..47.0s): Apple 白底演播室 — Windows 与 Android 之间的局域网光学传输光束与脱敏卡片
    const a7 = windowAlpha(t, 42.3, 43.0, 46.4, 47.0);
    if (a7 > 0.01) {
      ctx.save();
      ctx.globalAlpha = a7;
      const x0 = 985, y0 = 565;
      const x1 = 1388, y1 = 565;

      // 三条柔滑贝塞尔光纤束
      for (let k = -1; k <= 1; k++) {
        const cy = y0 + k * 42;
        const g = ctx.createLinearGradient(x0, cy, x1, cy);
        g.addColorStop(0, 'rgba(255, 92, 58, 0.12)');
        g.addColorStop(0.5, k === 0 ? 'rgba(0, 122, 255, 0.72)' : 'rgba(120, 92, 240, 0.42)');
        g.addColorStop(1, 'rgba(0, 180, 255, 0.14)');
        ctx.strokeStyle = g;
        ctx.lineWidth = k === 0 ? 3.2 : 1.8;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.bezierCurveTo(x0 + 130, cy, x1 - 130, cy, x1, y1);
        ctx.stroke();

        // 沿光束飞行的加密数据包微粒
        for (let p = 0; p < 2; p++) {
          const u = ((t * 0.72 + p * 0.5 + (k + 1) * 0.17) % 1 + 1) % 1;
          const bx = lerp(x0, x1, u);
          const by = lerp(y0, cy, Math.sin(Math.PI * u));
          const pg = ctx.createRadialGradient(bx, by, 0, bx, by, 14);
          pg.addColorStop(0, '#007aff');
          pg.addColorStop(0.45, 'rgba(0, 122, 255, 0.42)');
          pg.addColorStop(1, 'rgba(0, 122, 255, 0)');
          ctx.fillStyle = pg;
          ctx.beginPath();
          ctx.arc(bx, by, 14, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 中央优雅悬浮脱敏备份徽章
      const bx = 1046, by = 456, bw = 282, bh = 218;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.08)';
      ctx.lineWidth = 1.2;
      ctx.shadowColor = 'rgba(15, 23, 42, 0.10)';
      ctx.shadowBlur = 32;
      ctx.shadowOffsetY = 12;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 26);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.stroke();

      ctx.fillStyle = '#0071e3';
      ctx.font = '700 13px "KeynoteMono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('LAN QR DIRECT SYNC', bx + bw / 2, by + 38);

      ctx.fillStyle = '#1d1d1f';
      ctx.font = '760 25px "AppleKeynoteSC", "Microsoft YaHei UI", sans-serif';
      ctx.fillText('局域网扫码互传', bx + bw / 2, by + 78);

      ctx.fillStyle = '#515154';
      ctx.font = '500 15px "KeynoteMono", "AppleKeynoteSC", sans-serif';
      ctx.fillText('.nckik-backup.json', bx + bw / 2, by + 114);
      ctx.fillText('.nckik-theme.json', bx + bw / 2, by + 138);

      ctx.fillStyle = '#0f8a5f';
      ctx.font = '600 14px "AppleKeynoteSC", sans-serif';
      ctx.fillText('自动脱敏凭据 · 零云端中转', bx + bw / 2, by + 184);
      ctx.textAlign = 'left';
      ctx.restore();
    }
  }

  function setCenterCopy(visible, opts = {}) {
    const el = $('copyCenterTop');
    if (!visible || opts.opacity <= 0.005) {
      el.style.opacity = '0';
      return;
    }
    el.style.opacity = String(opts.opacity);
    el.style.top = (opts.top ?? 58) + 'px';
    el.style.transform = `translate3d(0, ${(opts.dy ?? 0).toFixed(2)}px, 0) scale(${(opts.scale ?? 1).toFixed(4)})`;
    el.style.filter = opts.blur > 0.1 ? `blur(${opts.blur.toFixed(2)}px)` : 'none';

    const kEl = $('ctKicker'), tEl = $('ctTitle'), sEl = $('ctSub'), pEl = $('ctPill');
    kEl.className = 'kicker ' + (opts.kickerClass || '');
    kEl.textContent = opts.kicker || '';
    tEl.className = 'section-title ' + (opts.dark ? 'dark' : '');
    tEl.innerHTML = opts.title || '';
    sEl.className = 'section-sub ' + (opts.dark ? 'dark' : '');
    sEl.innerHTML = opts.sub || '';
    if (opts.pill) {
      pEl.style.display = 'inline-flex';
      pEl.className = 'mono-pill ' + (opts.dark ? 'light' : '');
      pEl.innerHTML = opts.pill;
    } else {
      pEl.style.display = 'none';
    }
  }

  function setSideCopy(visible, opts = {}) {
    const el = $('copySide');
    if (!visible || opts.opacity <= 0.005) {
      el.style.opacity = '0';
      return;
    }
    el.style.opacity = String(opts.opacity);
    el.style.left = (opts.left ?? 112) + 'px';
    el.style.top = (opts.top ?? 120) + 'px';
    el.style.width = (opts.width ?? 640) + 'px';
    el.style.transform = `translate3d(0, ${(opts.dy ?? 0).toFixed(2)}px, 0)`;
    el.style.filter = opts.blur > 0.1 ? `blur(${opts.blur.toFixed(2)}px)` : 'none';

    $('csKicker').className = 'kicker ' + (opts.kickerClass || '');
    $('csKicker').textContent = opts.kicker || '';
    $('csTitle').className = 'section-title ' + (opts.dark ? 'dark' : '');
    $('csTitle').innerHTML = opts.title || '';
    $('csSub').className = 'section-sub ' + (opts.dark ? 'dark' : '');
    $('csSub').innerHTML = opts.sub || '';
    const pillsWrap = $('csPills');
    if (opts.pills && opts.pills.length) {
      pillsWrap.innerHTML = opts.pills.map(p => `<div class="mono-pill">${p}</div>`).join('');
    } else {
      pillsWrap.innerHTML = '';
    }
  }

  // 初始化全部静态资产与渲染上下文
  window.initStage = async function (config) {
    assetsBaseUrl = config.assetsBaseUrl;
    framesBaseUrl = config.framesBaseUrl;

    shader = new window.StageShaderEngine($('glBg'));
    fxCtx = $('fxCanvas').getContext('2d');
    winCtx = $('winOverlay').getContext('2d');
    phoneMainCtx = $('phoneMainCanvas').getContext('2d');
    phoneLeftCtx = $('phoneLeftCanvas').getContext('2d');
    phoneRightCtx = $('phoneRightCanvas').getContext('2d');
    loupeCtx = $('loupeCanvas').getContext('2d');

    const [syncResp, geomResp, qrResp] = await Promise.all([
      fetch(config.syncUrl).then(r => r.json()),
      fetch(assetsBaseUrl + 'win_geometry.json').then(r => r.json()),
      fetch(assetsBaseUrl + 'qr.json').then(r => r.json()),
    ]);
    syncData = syncResp;
    winGeom = geomResp;
    drawQR($('finaleQrCanvas'), qrResp);

    await Promise.all([
      loadStaticImage($('winImgDark'), assetsBaseUrl + 'win_dark.png'),
      loadStaticImage($('winImgLight'), assetsBaseUrl + 'win_light.png'),
      loadStaticImage($('winImgOrbit'), assetsBaseUrl + 'win_orbit.png'),
      loadStaticImage($('imgQueue'), assetsBaseUrl + 'win_queue.png'),
      loadStaticImage($('imgSettings'), assetsBaseUrl + 'win_settings.png'),
      loadStaticImage($('imgQuality'), assetsBaseUrl + 'win_quality.png'),
    ]);

    await document.fonts.ready;
    return { ok: true, webgl2: Boolean(shader.gl), frames: syncData.frames.length };
  };

  // 核心：根据绝对帧号（0..3599）渲染完整一帧（先异步预载所有所需帧图，再单帧原子同步更新全部 DOM/WebGL/Canvas，杜绝半帧撕裂）
  window.renderFrame = async function (frameIdx) {
    const fi = Math.max(0, Math.min(syncData.frames.length - 1, frameIdx));
    const t = fi / 60.0;
    const audio = syncData.frames[fi];

    // 0. 预先异步解码本帧所需的全部 Android 实录图（绝不在 DOM 更新中途 await）
    let imgHeroStage = null;
    let imgAct5Stage = null;
    let imgAct6ASwitch = null;
    let imgAct6BLeft = null;
    let imgAct6BRight = null;
    let imgAct7Stage = null;

    const loads = [];
    if (t >= 5.8 && t < 11.2) {
      loads.push(loadFrameImage('stage', 1080 + (t - 6.0) * 24, 1200).then(im => { imgHeroStage = im; }));
    }
    if (t >= 24.9 && t < 33.1) {
      loads.push(loadFrameImage('stage', 1 + (t - 25.0) * 60.0, 480).then(im => { imgAct5Stage = im; }));
    }
    if (t >= 32.9 && t < 36.2) {
      loads.push(loadFrameImage('glass', 1 + (t - 33.0) * 68.0, 235).then(im => { imgAct6ASwitch = im; }));
    }
    if (t >= 36.2 && t < 42.1) {
      const localSec = t - 36.2;
      const cycle = localSec <= 3.9 ? localSec : Math.max(0, 7.8 - localSec);
      const offsetF = Math.round(cycle * 60);
      loads.push(loadFrameImage('glass', 241 + offsetF, 480).then(im => { imgAct6BLeft = im; }));
      loads.push(loadFrameImage('glass', 481 + offsetF, 720).then(im => { imgAct6BRight = im; }));
    }
    if (t >= 41.9 && t < 47.1) {
      loads.push(loadFrameImage('stage', 481 + (t - 42.0) * 60.0, 960).then(im => { imgAct7Stage = im; }));
    }
    if (loads.length) await Promise.all(loads);

    // 1. 更新 WebGL2 演播室光影、液态玻璃棱镜与白底演播室转场
    const pal = samplePalette(t);
    const lightMode = windowAlpha(t, 41.7, 42.35, 46.65, 47.2);
    const prismShow = windowAlpha(t, 0.15, 1.0, 2.55, 3.45);
    const floorShow = (1 - lightMode) * (
      windowAlpha(t, 5.8, 6.8, 18.8, 19.4) * 0.95
      + windowAlpha(t, 24.8, 25.6, 41.6, 42.1) * 0.85
    );
    const auroraGain = (t >= 58.4)
      ? 1.05 * (1 - smoother(invLerp(58.4, 59.8, t)))
      : (t < 0.8 ? 0.35 + 0.65 * smooth(t / 0.8) : 1.05);

    shader.render({
      time: t,
      colA: pal.a,
      colB: pal.b,
      colC: pal.c,
      lightMode,
      floor: clamp(floorShow),
      aurora: auroraGain,
      prism: prismShow,
      prismSpin: -0.7 + t * 1.05,
      bass: audio.b,
      beat: audio.p,
      rms: audio.r,
    });

    // 重置所有可动元素为默认隐藏
    const winRig = $('winRig');
    const cardQueue = $('cardQueue');
    const cardSettings = $('cardSettings');
    const cardQuality = $('cardQuality');
    const phoneMain = $('phoneMain');
    const phoneLeft = $('phoneLeft');
    const phoneRight = $('phoneRight');
    const glassLoupe = $('glassLoupe');
    const wasapiStage = $('wasapiStage');
    const bentoStage = $('bentoStage');
    const finaleStage = $('finaleStage');
    const act1 = $('act1');

    winRig.style.opacity = '0';
    winRig.classList.remove('light-shadow');
    cardQueue.style.opacity = '0';
    cardSettings.style.opacity = '0';
    cardQuality.style.opacity = '0';
    phoneMain.style.opacity = '0';
    phoneMain.classList.remove('light-shadow');
    phoneLeft.style.opacity = '0';
    phoneRight.style.opacity = '0';
    glassLoupe.style.opacity = '0';
    wasapiStage.style.opacity = '0';
    bentoStage.style.opacity = '0';
    finaleStage.style.opacity = '0';
    act1.style.opacity = '0';
    $('tagLeft').style.opacity = '0';
    $('tagRight').style.opacity = '0';
    setCenterCopy(false);
    setSideCopy(false);

    // =========================================================================
    // ACT 1 (0.0s – 6.0s): Cold Open — WebGL2 液态玻璃折射棱镜 + 品牌登场
    // =========================================================================
    if (t < 6.2) {
      act1.style.opacity = '1';
      const logoIn = easeOutQuint(invLerp(0.45, 1.45, t));
      const logoOut = 1 - smoother(invLerp(2.45, 3.25, t));
      const logoAlpha = logoIn * logoOut;
      const logoEl = $('prismLogo');
      logoEl.style.opacity = String(logoAlpha);
      logoEl.style.transform = `translate(-50%, -50%) scale(${lerp(0.76, 1.04, logoIn) * lerp(1.0, 1.18, 1 - logoOut)})`;

      const textIn = easeOutExpo(invLerp(2.85, 3.95, t));
      const textOut = 1 - smoother(invLerp(5.35, 6.0, t));
      const textEl = $('act1Text');
      textEl.style.opacity = String(textIn * textOut);
      const blurPx = (1 - textIn) * 14 + (1 - textOut) * 10;
      textEl.style.filter = blurPx > 0.1 ? `blur(${blurPx.toFixed(2)}px)` : 'none';
      textEl.style.transform = `translateY(calc(-50% + ${((1 - textIn) * 34 - (1 - textOut) * 18).toFixed(1)}px)) scale(${lerp(0.92, 1.02, smoother(invLerp(2.85, 6.0, t)))})`;
    }

    // =========================================================================
    // ACT 2 (6.0s – 11.0s): 双端英雄剪影同台升起
    // =========================================================================
    if (t >= 5.8 && t < 11.2) {
      const a = windowAlpha(t, 6.0, 6.9, 10.45, 11.05);
      const u = smoother(invLerp(6.0, 11.0, t));
      const enter = easeOutExpo(invLerp(6.0, 7.2, t));

      setCenterCopy(true, {
        opacity: a,
        top: 46,
        dy: (1 - enter) * 28,
        blur: (1 - enter) * 8,
        kicker: 'WINDOWS  +  ANDROID',
        kickerClass: 'accent-red',
        title: '双端原生，默契如一。',
        sub: '',
        pill: '<span class="dot-live"></span><span>Windows v1.7.5  ·  Android v1.9.0-beta.5</span>',
      });

      // Windows 桌面端（独立透视，避免与手机 3D 平面相交裁切）
      $('winImgDark').style.opacity = '1';
      $('winImgLight').style.opacity = '0';
      $('winImgOrbit').style.opacity = '0';
      drawWinOverlay(t, audio, false, t * 0.9);
      winRig.style.opacity = String(a);
      winRig.style.left = '178px';
      winRig.style.top = '282px';
      winRig.style.transform = `perspective(2200px) translate3d(${lerp(-36, 12, u)}px, ${(1 - enter) * 70}px, 0) scale(${lerp(0.89, 0.93, u)}) rotateY(${lerp(10, 4.5, u)}deg) rotateX(${lerp(4.5, 1.8, u)}deg)`;

      // Android 旗舰机（同播《落日回声》播放舞台帧，独立层级稳居前景右侧）
      if (imgHeroStage) phoneMainCtx.drawImage(imgHeroStage, 0, 0, 540, 1200);
      phoneMain.style.opacity = String(a);
      phoneMain.style.left = '1334px';
      phoneMain.style.top = '252px';
      phoneMain.style.transform = `perspective(2200px) translate3d(${lerp(52, -8, u)}px, ${(1 - enter) * 88}px, 0) scale(${lerp(0.88, 0.93, u)}) rotateY(${lerp(-13, -5.5, u)}deg) rotateX(${lerp(3.5, 1.2, u)}deg)`;
    }

    // =========================================================================
    // ACT 3 (11.0s – 19.0s): Windows 桌面端工艺（律动歌词 -> 统一队列 -> 二级设置）
    // =========================================================================
    if (t >= 10.9 && t < 19.2) {
      const aAct = windowAlpha(t, 11.0, 11.6, 18.55, 19.05);
      const qIn = easeOutExpo(invLerp(14.5, 15.25, t));
      const qOut = 1 - smoother(invLerp(16.5, 17.0, t));
      const sIn = easeOutExpo(invLerp(16.75, 17.45, t));

      // 主 Windows 显示器持续优雅推进
      $('winImgDark').style.opacity = '1';
      $('winImgLight').style.opacity = '0';
      $('winImgOrbit').style.opacity = '0';
      drawWinOverlay(t, audio, false, t * 1.35);

      const u3 = smoother(invLerp(11.0, 19.0, t));
      const winDim = lerp(1.0, 0.42, sIn);
      winRig.style.opacity = String(aAct * winDim);
      winRig.style.left = '674px';
      winRig.style.top = '206px';
      winRig.style.transform = `perspective(2200px) translate3d(${lerp(44, -22, u3) - sIn * 45}px, ${lerp(18, -6, u3)}px, 0) scale(${lerp(0.98, 1.03, u3) * lerp(1, 0.90, sIn)}) rotateY(${lerp(-11, -3.5, u3)}deg) rotateX(2.5deg)`;

      // 3B: 真实统一播放队列浮窗（本地 FLAC + 网易云 + QQ 音乐 + 哔哩哔哩）
      const qAlpha = aAct * qIn * qOut;
      if (qAlpha > 0.01) {
        cardQueue.style.opacity = String(qAlpha);
        cardQueue.style.left = '1264px';
        cardQueue.style.top = '468px';
        cardQueue.style.transform = `perspective(2200px) translate3d(${(1 - qIn) * 70}px, ${(1 - qIn) * 32}px, 0) scale(${lerp(0.92, 1.18, qIn)}) rotateY(-6deg)`;
      }

      // 3C: 真实二级分栏外观设置面板
      const sAlpha = aAct * sIn;
      if (sAlpha > 0.01) {
        cardSettings.style.opacity = String(sAlpha);
        cardSettings.style.left = '862px';
        cardSettings.style.top = '206px';
        cardSettings.style.transform = `perspective(2200px) translate3d(${(1 - sIn) * 90}px, ${(1 - sIn) * 24}px, 0) scale(${lerp(0.92, 1.06, sIn)}) rotateY(-5deg)`;
      }

      // 左侧分阶段 Apple 文案切换（无重叠）
      if (t < 14.55) {
        const cA = windowAlpha(t, 11.0, 11.65, 14.1, 14.55);
        const cIn = easeOutExpo(invLerp(11.0, 11.8, t));
        setSideCopy(true, {
          opacity: cA,
          left: 92,
          top: 256,
          width: 530,
          dy: (1 - cIn) * 28,
          blur: (1 - cIn) * 8,
          kicker: 'WINDOWS DESKTOP · v1.7.5',
          kickerClass: 'accent-red',
          title: '极简桌面，<br>全链路律动。',
          sub: '封面实时取色、3D 悬停光影、逐字双语歌词与 32 段音频频谱自由叠加。',
          pills: ['Electron 33 原生质感', '3D 封面光影', '桌面悬浮歌词'],
        });
      } else if (t < 16.75) {
        const cA = windowAlpha(t, 14.55, 15.05, 16.35, 16.75);
        const cIn = easeOutExpo(invLerp(14.55, 15.2, t));
        setSideCopy(true, {
          opacity: cA,
          left: 92,
          top: 266,
          width: 530,
          dy: (1 - cIn) * 26,
          blur: (1 - cIn) * 7,
          kicker: 'UNIFIED LIBRARY',
          kickerClass: 'accent-violet',
          title: '本地与四大音源，<br>一列尽收。',
          sub: '本地无损与网易云、QQ 音乐、哔哩哔哩、酷狗混排进同一播放队列，账号歌单直写。',
          pills: ['FLAC / CUE 分轨', '跨源自动换源'],
        });
      } else {
        const cA = windowAlpha(t, 16.75, 17.25, 18.55, 19.05);
        const cIn = easeOutExpo(invLerp(16.75, 17.4, t));
        setSideCopy(true, {
          opacity: cA,
          left: 92,
          top: 266,
          width: 580,
          dy: (1 - cIn) * 26,
          blur: (1 - cIn) * 7,
          kicker: 'CUSTOM THEME ENGINE',
          kickerClass: 'accent-red',
          title: '二级分栏外观，<br>随心雕琢。',
          sub: '5 档内置主题预设、本机导入字体、圆角光晕模糊精细调控与三特效音乐律动。',
          pills: ['.nckik-theme.json 分享', '双边对比度护栏'],
        });
      }
    }

    // =========================================================================
    // ACT 4 (19.0s – 25.0s): Windows C++20 WASAPI 独占音频引擎
    // =========================================================================
    if (t >= 18.95 && t < 25.15) {
      const a = windowAlpha(t, 19.0, 19.65, 24.45, 25.05);
      const enter = easeOutExpo(invLerp(19.0, 20.0, t));

      setSideCopy(true, {
        opacity: a,
        left: 112,
        top: 88,
        width: 1100,
        dy: (1 - enter) * 24,
        blur: (1 - enter) * 7,
        kicker: 'C++20 NATIVE AUDIO ENGINE · nckik-audio.exe',
        kickerClass: 'accent-red',
        title: 'WASAPI 独占直通，点滴无损。',
        sub: '原生双缓冲 Gapless 零间隙衔接，100% 音量自动旁路直通 USB DAC，兼得只读零分配频谱遥测。',
      });

      wasapiStage.style.opacity = String(a);
      // 4 个管线节点依次微弹入场
      for (let i = 0; i < 4; i++) {
        const pIn = springPop(invLerp(19.25 + i * 0.16, 19.95 + i * 0.16, t));
        const node = $('pn' + i);
        node.style.opacity = String(clamp(pIn * 1.4));
        node.style.transform = `translate3d(0, ${(1 - pIn) * 26}px, 0) scale(${lerp(0.94, 1.0, pIn)})`;
      }

      // 右侧真实 Hi-Res / WASAPI 硬件实测卡片
      const qIn = easeOutExpo(invLerp(19.35, 20.3, t));
      cardQuality.style.opacity = String(a * qIn);
      cardQuality.style.left = '1414px';
      cardQuality.style.top = '218px';
      cardQuality.style.transform = `perspective(2200px) translate3d(${(1 - qIn) * 60}px, ${Math.sin(t * 1.2) * 5}px, 0) scale(${lerp(0.94, 1.06, qIn)}) rotateY(${lerp(-14, -7, smoother(invLerp(19.0, 25.0, t)))}deg)`;
    }

    // =========================================================================
    // ACT 5 (25.0s – 33.0s): Android 原生端 2.5 MB + 真实 60fps 舞台与歌词手势
    // =========================================================================
    if (t >= 24.9 && t < 33.1) {
      const a = windowAlpha(t, 25.0, 25.7, 32.4, 33.0);
      const enter = easeOutExpo(invLerp(25.0, 26.0, t));
      const u5 = smoother(invLerp(25.0, 33.0, t));

      // 精确映射 android-stage.mp4 前 8 秒（1..480 帧）：首页双悬浮胶囊 -> 上滑播放页 -> 左滑滚动歌词
      if (imgAct5Stage) phoneMainCtx.drawImage(imgAct5Stage, 0, 0, 540, 1200);

      phoneMain.style.opacity = String(a);
      phoneMain.style.left = '1164px';
      phoneMain.style.top = '166px';
      phoneMain.style.transform = `perspective(2200px) translate3d(${(1 - enter) * 110}px, ${lerp(18, -10, u5)}px, 0) scale(${lerp(0.95, 1.05, enter)}) rotateY(${lerp(-16, -5, u5)}deg) rotateX(2deg)`;

      // 25..29s 展示 2.5 MB 轻盈与连续形变；29..33s 展示沉浸滚动歌词与配词记忆
      if (t < 29.0) {
        const cA = windowAlpha(t, 25.0, 25.65, 28.55, 29.0);
        const cIn = easeOutExpo(invLerp(25.0, 25.85, t));
        setSideCopy(true, {
          opacity: cA,
          left: 128,
          top: 248,
          width: 780,
          dy: (1 - cIn) * 28,
          blur: (1 - cIn) * 8,
          kicker: 'ANDROID NATIVE · v1.9.0-BETA.5',
          kickerClass: 'accent-cyan',
          title: '轻至 2.5 MB，<br>流畅如丝。',
          sub: '基于 Kotlin + Jetpack Compose + Media3 原生打造。双悬浮玻璃胶囊随封面呼吸，上滑一镜到底步入播放舞台。',
          pills: ['arm64-v8a 正式签名 2.50 MB', '双悬浮玻璃胶囊', '防误触跟手手势'],
        });
      } else {
        const cA = windowAlpha(t, 29.0, 29.55, 32.4, 33.0);
        const cIn = easeOutExpo(invLerp(29.0, 29.75, t));
        setSideCopy(true, {
          opacity: cA,
          left: 128,
          top: 256,
          width: 780,
          dy: (1 - cIn) * 28,
          blur: (1 - cIn) * 8,
          kicker: 'IMMERSIVE LYRICS STAGE',
          kickerClass: 'accent-cyan',
          title: '左滑即见歌词，<br>过渡自然无痕。',
          sub: '单通道 AGSL 渐进式高斯边缘模糊，彻底告别边缘染色。全来源在线配词与永久配词记忆。',
          pills: ['单通道 AGSL 边缘模糊', '双源配词持久化记忆', '无操作自动隐栏'],
        });
      }
    }

    // =========================================================================
    // ACT 6 (33.0s – 42.0s): 双材质玻璃引擎（6A 实时切换 -> 6B 同屏对照 + 2.4x 放大镜）
    // =========================================================================
    if (t >= 32.9 && t < 42.1) {
      if (t < 36.2) {
        // 6A: 设置页实时从毛玻璃切至液态玻璃（glass_0001..0192）
        const a = windowAlpha(t, 33.0, 33.55, 35.75, 36.2);
        const enter = easeOutExpo(invLerp(33.0, 33.85, t));
        const u = smoother(invLerp(33.0, 36.2, t));
        if (imgAct6ASwitch) phoneMainCtx.drawImage(imgAct6ASwitch, 0, 0, 540, 1200);

        phoneMain.style.opacity = String(a);
        phoneMain.style.left = '1156px';
        phoneMain.style.top = '166px';
        phoneMain.style.transform = `perspective(2200px) translate3d(${(1 - enter) * 80}px, 0, 0) scale(${lerp(0.96, 1.04, enter)}) rotateY(${lerp(-13, -6, u)}deg)`;

        setSideCopy(true, {
          opacity: a,
          left: 128,
          top: 266,
          width: 780,
          dy: (1 - enter) * 26,
          blur: (1 - enter) * 7,
          kicker: 'DUAL MATERIAL GLASS',
          kickerClass: 'accent-cyan',
          title: '两种玻璃材质，<br>一键实时切换。',
          sub: '内置实时预览卡片，在柔和磨砂与 Android 13+ AGSL 液态玻璃之间自由定义你的界面质感。',
          pills: ['实时 AURA 预览卡', '400ms 平滑材质过渡'],
        });
      } else {
        // 6B: 双机同屏实测（左毛玻璃 glass 241..480 vs 右液态玻璃 glass 481..720）+ 中央 2.4x 光学放大镜
        const a = windowAlpha(t, 36.2, 36.8, 41.45, 42.0);
        const enter = easeOutExpo(invLerp(36.2, 37.1, t));
        const u = smoother(invLerp(36.2, 42.0, t));

        setCenterCopy(true, {
          opacity: a,
          top: 34,
          dy: (1 - enter) * 22,
          blur: (1 - enter) * 6,
          kicker: 'ANDROID 13+ AGSL OPTICAL REFRACTION',
          kickerClass: 'accent-cyan',
          title: '毛玻璃与液态玻璃，同屏实测。',
          sub: '',
        });

        // 同步推进双机滚动片段（第 4–8 秒 vs 第 8–12 秒，往返衔接保证全程灵动）
        const imgL = imgAct6BLeft;
        const imgR = imgAct6BRight;
        if (imgL) phoneLeftCtx.drawImage(imgL, 0, 0, 540, 1200);
        if (imgR) phoneRightCtx.drawImage(imgR, 0, 0, 540, 1200);

        // 左机（毛玻璃）
        phoneLeft.style.opacity = String(a);
        phoneLeft.style.left = '386px';
        phoneLeft.style.top = '178px';
        phoneLeft.style.transform = `perspective(2200px) translate3d(${-(1 - enter) * 90}px, 0, 0) scale(${lerp(0.92, 0.96, u)}) rotateY(${lerp(12, 6, u)}deg)`;

        // 右机（液态玻璃）
        phoneRight.style.opacity = String(a);
        phoneRight.style.left = '1190px';
        phoneRight.style.top = '178px';
        phoneRight.style.transform = `perspective(2200px) translate3d(${(1 - enter) * 90}px, 0, 0) scale(${lerp(0.92, 0.96, u)}) rotateY(${lerp(-12, -6, u)}deg)`;

        // 底部双材质标注
        $('tagLeft').style.opacity = String(a);
        $('tagLeft').style.transform = `translateY(${(1 - enter) * 18}px)`;
        $('tagRight').style.opacity = String(a);
        $('tagRight').style.transform = `translateY(${(1 - enter) * 18}px)`;

        // 2.4x 光学放大镜：精确裁切右机底部悬浮迷你播放器胶囊区域（实时展现 AGSL 曲面折射封面）
        const lIn = springPop(invLerp(36.75, 37.5, t));
        const lOut = 1 - smoother(invLerp(41.2, 41.8, t));
        const lAlpha = clamp(lIn) * lOut;
        if (lAlpha > 0.01) {
          loupeCtx.clearRect(0, 0, 240, 240);
          // 源区域：右机画面 540x1200 中左下悬浮胶囊边缘（x:14..254, y:932..1172 -> 240px 区域映射 2.4x 清晰特写）
          loupeCtx.drawImage(imgR, 12, 922, 236, 236, 0, 0, 240, 240);
          // 叠加真实光学镜片高光反射
          const lg = loupeCtx.createLinearGradient(0, 0, 240, 240);
          lg.addColorStop(0, 'rgba(255,255,255,0.22)');
          lg.addColorStop(0.35, 'rgba(255,255,255,0)');
          lg.addColorStop(1, 'rgba(84,210,255,0.12)');
          loupeCtx.fillStyle = lg;
          loupeCtx.fillRect(0, 0, 240, 240);

          glassLoupe.style.opacity = String(lAlpha);
          glassLoupe.style.left = '836px';
          glassLoupe.style.top = '468px';
          glassLoupe.style.transform = `scale(${lerp(0.72, 1.0, lIn)}) translateY(${Math.sin(t * 2.2) * 5}px)`;
        }
      }
    }

    // =========================================================================
    // ACT 7 (42.0s – 47.0s): Apple 白底演播室 — 跨端同芯 & 局域网二维码互传
    // =========================================================================
    if (t >= 41.9 && t < 47.1) {
      const a = windowAlpha(t, 42.1, 42.65, 46.5, 47.0);
      const enter = easeOutExpo(invLerp(42.1, 43.0, t));
      const u = smoother(invLerp(42.1, 47.0, t));

      setCenterCopy(true, {
        opacity: a,
        top: 48,
        dy: (1 - enter) * 24,
        blur: (1 - enter) * 6,
        dark: true,
        kicker: 'ONE ECOSYSTEM · SHARED CORE',
        kickerClass: 'dark',
        title: '跨端同芯，一扫即达。',
        sub: '7 组语言无关黄金向量保障双端算法一致 · 局域网一次性二维码安全迁移歌单与主题',
      });

      // 左侧 Windows 浅色主题
      $('winImgDark').style.opacity = '0';
      $('winImgLight').style.opacity = '1';
      $('winImgOrbit').style.opacity = '0';
      drawWinOverlay(t, audio, true, t * 1.0);
      winRig.classList.add('light-shadow');
      winRig.style.opacity = String(a);
      winRig.style.left = '42px';
      winRig.style.top = '286px';
      winRig.style.transform = `perspective(2200px) translate3d(${-(1 - enter) * 64}px, 0, 0) scale(${lerp(0.76, 0.79, u)}) rotateY(${lerp(11, 6, u)}deg)`;

      // 右侧 Android 播放 Hi-Res 切换与睡眠定时实录（stage 481..780）
      if (imgAct7Stage) phoneMainCtx.drawImage(imgAct7Stage, 0, 0, 540, 1200);
      phoneMain.classList.add('light-shadow');
      phoneMain.style.opacity = String(a);
      phoneMain.style.left = '1416px';
      phoneMain.style.top = '246px';
      phoneMain.style.transform = `perspective(2200px) translate3d(${(1 - enter) * 64}px, 0, 0) scale(${lerp(0.84, 0.88, u)}) rotateY(${lerp(-11, -6, u)}deg)`;
    }

    // =========================================================================
    // ACT 8 (47.0s – 54.0s): Apple Keynote 7-Tile Bento Grid 高潮总览
    // =========================================================================
    if (t >= 46.95 && t < 54.15) {
      const a = windowAlpha(t, 47.05, 47.5, 53.4, 54.05);
      const hIn = easeOutExpo(invLerp(47.05, 47.7, t));
      bentoStage.style.opacity = String(a);

      const header = $('bentoHeader');
      header.style.opacity = String(hIn);
      header.style.transform = `translate3d(0, ${(1 - hIn) * 24}px, 0)`;

      // 7 张卡片精准卡点于 120 BPM 节拍（47.50, 47.95, 48.40 ...）依次弹入
      for (let i = 0; i < 7; i++) {
        const tStart = 47.42 + i * 0.42;
        const p = springPop(invLerp(tStart, tStart + 0.65, t));
        const tile = $('bt' + i);
        tile.style.opacity = String(clamp(p * 1.45));
        const blur = (1 - clamp(p)) * 10;
        tile.style.filter = blur > 0.1 ? `blur(${blur.toFixed(1)}px)` : 'none';
        const beatBreath = 1 + audio.p * 0.008 * (i === 0 || i === 2 ? 1.5 : 1);
        tile.style.transform = `translate3d(0, ${(1 - p) * 34}px, 0) scale(${(lerp(0.90, 1.0, p) * beatBreath).toFixed(4)})`;
      }
    }

    // =========================================================================
    // ACT 9 (54.0s – 60.0s): 经典苹果收尾锁版与 GitHub Releases 二维码
    // =========================================================================
    if (t >= 53.85) {
      const a = windowAlpha(t, 54.0, 54.9, 58.65, 59.85);
      const enter = easeOutExpo(invLerp(54.0, 55.2, t));
      finaleStage.style.opacity = String(a);
      finaleStage.style.transform = `translate3d(0, ${(1 - enter) * 30}px, 0) scale(${lerp(0.95, 1.02, smoother(invLerp(54.0, 59.8, t)))})`;
      const blur = (1 - enter) * 10;
      finaleStage.style.filter = blur > 0.1 ? `blur(${blur.toFixed(2)}px)` : 'none';
    }

    // 绘制 2D 动效叠加层（示波器 / 放大镜连线 / 局域网光束）
    drawFxLayer(t, audio);

    // 在左上角 (0,0) 写入 2x2 像素帧号同步哨兵（主进程验帧锁死后立即用邻近像素无痕覆写）
    fxCtx.fillStyle = `rgb(${fi & 255}, ${(fi >> 8) & 255}, ${(fi * 73 + 29) & 255})`;
    fxCtx.fillRect(0, 0, 2, 2);

    void document.body.offsetHeight;
    await new Promise(resolve => requestAnimationFrame(resolve));
  };
})();
