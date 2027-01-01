'use strict';

/* ------------------------------------------------------------------ 主题 */
function applyAccentTokens(tokens) {
  const body = document.body.style;
  S.accent = tokens.accent;
  S.accentInk = tokens.acInk;
  body.setProperty('--ac', tokens.accent);
  body.setProperty('--acDeep', tokens.acDeep);
  body.setProperty('--acRgb', tokens.acRgb);
  body.setProperty('--acInk', tokens.acInk);
  $('#acTxt').textContent = tokens.accent.toUpperCase();
  if ($('#peqCurveCanvas').clientWidth) drawPeqCurve();
}

// 仅在封面变化时生成小尺寸高斯模糊图。镜像补边，避免模糊卷入透明像素。
let flowSource = '', flowBlur = 100, flowTile, flowThumb;
function refreshFlowArtwork() {
  if (!S.settings?.flowingLight && !flowSource) return;
  const image = $('#coverImg');
  const layer = $('#flowArtwork');
  const current = layer.querySelector('.current');
  const source = image.getAttribute('src');
  if (!source || !S.settings?.flowingLight || (image.complete && !image.naturalWidth)) {
    current?.classList.remove('current');
    flowSource = '';
    flowTile = flowThumb = null;
    return;
  }
  // 遮挡期间不重复生成模糊图。回到前台或移除自定义背景时只处理最新封面。
  if (isPlayerWindowBackground() || !$('#bgPhotoLayer').hidden) return;
  const blur = Number($('#rngFlowBlur').value);
  if ((source === flowSource && blur === flowBlur) || !image.complete || image.currentSrc !== image.src) return;
  const next = current && source === flowSource ? current : layer.querySelector('canvas:not(.current)');
  const n = next.width;
  // 复用镜像画布。只缩放一次原图，其余八格从中心小图复制。
  const tile = flowTile ??= document.createElement('canvas');
  if (tile.width !== 3 * n) tile.width = tile.height = 3 * n;
  const ctx = tile.getContext('2d');
  ctx.resetTransform();
  ctx.clearRect(0, 0, tile.width, tile.height);
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  const thumb = flowThumb ??= document.createElement('canvas');
  if (thumb.width !== n) thumb.width = thumb.height = n;
  const small = thumb.getContext('2d');
  small.clearRect(0, 0, n, n);
  small.drawImage(image, (image.naturalWidth-side)/2, (image.naturalHeight-side)/2, side, side, 0, 0, n, n);
  for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) {
    ctx.setTransform(x === 1 ? 1 : -1, 0, 0, y === 1 ? 1 : -1, x === 2 ? 3*n : n, y === 2 ? 3*n : n);
    ctx.drawImage(thumb, 0, 0);
  }
  const out = next.getContext('2d');
  out.clearRect(0, 0, n, n);
  out.filter = 'blur(' + 12 * blur / 100 + 'px)';
  out.drawImage(tile, -n, -n);
  current?.classList.remove('current');
  next.classList.add('current');
  flowSource = source;
  flowBlur = blur;
}

let themeBgPath, themeBgRevision = 0;
function applyThemeBackground(filePath) {
  if (filePath === themeBgPath) return;
  themeBgPath = filePath;
  const revision = ++themeBgRevision;
  const photo = $('#bgPhotoLayer');
  photo.hidden = true;
  photo.onerror = null;
  photo.removeAttribute('src');
  if (!filePath) {
    refreshFlowArtwork();
    return;
  }
  window.api.readThemeBg(filePath).catch(() => ({ ok: false })).then(result => {
    if (revision !== themeBgRevision) return;
    if (!result?.ok) {
      refreshFlowArtwork();
      $('#themeStatus').textContent = '图片无法读取，请选择 8 MB 以内的本机图片';
      return;
    }
    photo.onerror = () => {
      if (revision !== themeBgRevision) return;
      photo.hidden = true;
      refreshFlowArtwork();
      $('#themeStatus').textContent = '图片无法显示，请重新选择';
    };
    photo.src = result.dataUrl;
    photo.hidden = false;
  });
}

const themeFont = { filePath: '', revision: 0, face: null, name: '', readout: '未导入字体' };
const importedFontFamily = 'NckikImportedFont';

async function loadThemeFont(filePath) {
  const result = await window.api.readThemeFont(filePath);
  if (!result?.ok) throw new Error('无法读取字体，请选择 32 MB 以内的本机字体');
  try {
    const face = new FontFace(importedFontFamily, result.bytes);
    return { face: await face.load(), name: result.name };
  } catch {
    throw new Error('字体损坏或格式不受支持，请重新选择');
  }
}

function setThemeFont(filePath, imported = null) {
  if (themeFont.face) document.fonts.delete(themeFont.face);
  if (imported) document.fonts.add(imported.face);
  themeFont.filePath = filePath;
  themeFont.face = imported?.face ?? null;
  themeFont.name = imported?.name ?? '';
  themeFont.readout = imported?.name ?? (filePath ? '正在加载字体…' : '未导入字体');
}

function resetThemeFont() {
  themeFont.revision++;
  setThemeFont('');
}

function syncThemeFont(filePath) {
  if (filePath === themeFont.filePath) return;
  const revision = ++themeFont.revision;
  setThemeFont(filePath);
  if (!filePath) return;
  loadThemeFont(filePath).then(imported => {
    if (revision !== themeFont.revision) return;
    setThemeFont(filePath, imported);
    applyThemeTypography(S.settings.customTheme);
  }, () => {
    if (revision !== themeFont.revision) return;
    themeFont.readout = '无法加载字体，已使用系统默认';
    applyThemeTypography(S.settings.customTheme);
  });
}

function applyThemeTypography({ fontFile, fontFamily, fontScale }) {
  const root = document.documentElement.style;
  const body = document.body.style;
  const family = fontFile ? (themeFont.face ? importedFontFamily : '') : fontFamily;
  const typography = ['system-ui', 'sans-serif', 'serif', 'monospace'].includes(family)
    ? family : family ? '"' + family + '", var(--font-sys)' : 'var(--font-sys)';
  const changed = root.getPropertyValue('--font-scale') !== String(fontScale)
    || body.getPropertyValue('--font-ui') !== typography;
  root.setProperty('--font-scale', fontScale);
  body.setProperty('--font-ui', typography);
  $('#aboutFont').textContent = themeFont.face
    ? '已导入（' + themeFont.name + '）' : family || '系统默认（Microsoft YaHei UI）';
  const readout = $('#themeFontName');
  if (readout.textContent !== themeFont.readout) readout.textContent = themeFont.readout;
  if (changed && S.lastLy >= 0) lockLyricMotion();
}

function applyTheme() {
  const st = S.settings;
  const now = new Date();
  const { rise, set } = sunTimes(st.lat, st.lon, now);
  const mode = st.theme === 'auto' ? resolveAutoThemeMode(st.lat, st.lon, now) : st.theme;
  const tokens = resolveThemeTokens(st.customTheme, { resolvedMode: mode, coverAccent: S.coverAccent });
  const body = document.body;
  const tone = contrast(tokens.fg, '#000000') > contrast(tokens.fg, '#ffffff') ? 'dark' : 'light';
  body.dataset.theme = mode;
  body.dataset.tone = tone;
  body.dataset.glass = NckikCore.theme.normalizeGlassStyle(st.glassStyle);
  for (const [key, value] of Object.entries({
    '--base': tokens.base, '--panel': tokens.panel, '--fg': tokens.fg, '--r': tokens.radius + 'px',
    '--acA1': (tone === 'dark' ? .34 : .26) * tokens.glowStrength,
    '--acA2': (tone === 'dark' ? .18 : .14) * tokens.glowStrength,
    '--bg-blur': tokens.bgBlur + 'px', '--bg-opacity': tokens.bgOpacity, '--rhy-bar-scale': tokens.rhythm.barScale
  })) body.style.setProperty(key, value);
  syncThemeFont(tokens.fontFile);
  applyThemeTypography(tokens);
  applyAccentTokens(tokens);
  applyThemeBackground(tokens.bgImage);
  syncThemeMotion(true);
  syncThemeControls(tokens);
  $$('#segTheme b').forEach(b => b.classList.toggle('on', b.dataset.t === st.theme));
  $('#sunTxt').textContent = rise === null || set === null
    ? '极昼 / 极夜'
    : formatSunHour(rise) + ' · ' + formatSunHour(set);
  if (typeof renderStatsModal === 'function' && $('#statsModal')?.open) renderStatsModal();
}

const themeSegments = { segThemePreset: 'preset', segAccentMode: 'accentMode', segRhythmBarsMode: 'barsMode' };
const themeColors = { inpThemeBase: 'customBase', inpThemePanel: 'customPanel', inpThemeAccent: 'accentColor' };
const themeRanges = {
  rngGlowStrength: ['glowStrength', 100, '%'], rngThemeRadius: ['radius', 1, ' px'],
  rngLyricBlur: ['lyricBlur', 100, '%'], rngFontScale: ['fontScale', 100, '%'],
  rngBgBlur: ['bgBlur', 1, ' px'], rngBgOpacity: ['bgOpacity', 100, '%'],
  rngRhythmIntensity: ['intensity', 1, ''], rngRhythmSmooth: ['smoothing', 1, ''],
  rngRhythmSize: ['barScale', 100, '%'], rngRhythmOpacity: ['barOpacity', 100, '%']
};
const isRhythmField = key => ['enabled', 'effects', 'barsMode', 'barScale', 'barOpacity', 'intensity', 'smoothing'].includes(key);

function syncThemeButton(button, active, attribute) {
  button.classList.toggle('on', active);
  button.setAttribute(attribute, String(active));
}

function applyLiquidLevel() {
  const level = Number.isFinite(S.settings.liquidLevel) ? Math.max(0, Math.min(100, S.settings.liquidLevel)) : 65;
  document.body.style.setProperty('--liquid-tint', (74 - level * .44) + '%');
  document.body.style.setProperty('--liquid-blur', (24 - level * .13) + 'px');
  $('#liquidLevel').value = level;
  $('#liquidValue').value = level + '%';
}

function syncThemeControls(tokens) {
  $('#liquidLevelRow').hidden = S.settings.glassStyle !== 'liquid';
  applyLiquidLevel();
  const theme = S.settings.customTheme;
  const glassStyle = NckikCore.theme.normalizeGlassStyle(S.settings.glassStyle);
  for (const button of $$('#segGlassStyle button')) {
    syncThemeButton(button, button.dataset.value === glassStyle, 'aria-pressed');
  }
  for (const [id, key] of Object.entries(themeSegments)) {
    const value = (isRhythmField(key) ? theme.rhythm : theme)[key];
    for (const button of $$('#' + id + ' button')) {
      syncThemeButton(button, button.dataset.value === value, 'aria-pressed');
    }
  }
  $('#themeCustomColors').hidden = theme.preset !== 'custom';
  $('#themeFixedColor').hidden = theme.accentMode !== 'fixed';
  $('#inpThemeBase').value = theme.customBase || tokens.base;
  $('#inpThemePanel').value = theme.customPanel || THEME_PRESETS.default[tokens.mode].panel;
  $('#inpThemeAccent').value = theme.accentColor;
  const fontSelect = $('#selThemeFont');
  fontSelect.options[0].hidden = !theme.fontFile;
  fontSelect.value = theme.fontFile ? 'imported' : theme.fontFamily;
  $('#btnThemeFontClear').disabled = !theme.fontFile;
  $('#btnThemeBgClear').disabled = !theme.bgImage;
  syncThemeButton($('#swRhythm'), theme.rhythm.enabled, 'aria-checked');
  for (const id of ['segRhythmStyle', 'rngRhythmIntensity', 'rngRhythmSmooth', 'resetRhythm']) {
    $('#' + id).closest('.line').hidden = !theme.rhythm.enabled;
  }
  for (const id of ['segRhythmBarsMode', 'rngRhythmSize', 'rngRhythmOpacity']) {
    $('#' + id).closest('.line').hidden = !theme.rhythm.enabled || !theme.rhythm.effects.bars;
  }
  syncThemeButton($('#swCover3d'), theme.cover3d, 'aria-checked');
  for (const button of $$('#segRhythmStyle button')) {
    syncThemeButton(button, theme.rhythm.effects[button.dataset.effect], 'aria-pressed');
  }
  for (const [id, [key, scale, suffix]] of Object.entries(themeRanges)) {
    const input = $('#' + id);
    const value = (isRhythmField(key) ? theme.rhythm : theme)[key];
    const exact = String(Number((value * scale).toFixed(2)));
    input.value = exact;
    const label = (key === 'barScale' || key === 'barOpacity' ? exact : input.value) + suffix;
    input.nextElementSibling.value = label;
    if (suffix) input.setAttribute('aria-valuetext', label);
  }
}

function bindThemeSettings() {
  const fontSelect = $('#selThemeFont');
  const importedOption = new Option('已导入字体', 'imported');
  importedOption.disabled = true;
  fontSelect.add(importedOption);
  for (const font of FONT_FAMILIES) fontSelect.add(new Option(font || '系统默认', font));
  const status = $('#themeStatus');
  function commit(value) {
    S.settings.customTheme = normalizeCustomTheme(value);
    applyTheme();
    saveSettings();
  }
  function change(key, value) {
    const theme = S.settings.customTheme;
    commit(isRhythmField(key) ? { ...theme, rhythm: { ...theme.rhythm, [key]: value } } : { ...theme, [key]: value });
  }
  for (const [id, key] of Object.entries(themeSegments)) {
    for (const button of $$('#' + id + ' button')) button.onclick = () => change(key, button.dataset.value);
  }
  $('#liquidLevel').oninput = event => {
    S.settings.liquidLevel = event.target.valueAsNumber;
    applyLiquidLevel();
    saveSettings();
  };
  for (const button of $$('#segGlassStyle button')) {
    button.onclick = () => {
      S.settings.glassStyle = NckikCore.theme.normalizeGlassStyle(button.dataset.value);
      applyTheme();
      saveSettings();
    };
  }
  for (const [id, key] of Object.entries(themeColors)) {
    $('#' + id).oninput = event => change(key, event.target.value);
  }
  for (const [id, [key, scale]] of Object.entries(themeRanges)) {
    $('#' + id).oninput = event => change(key, event.target.valueAsNumber / scale);
  }
  fontSelect.onchange = () => {
    resetThemeFont();
    commit({ ...S.settings.customTheme, fontFamily: fontSelect.value, fontFile: '' });
  };
  $('#resetRhythm').onclick = () => {
    const theme = S.settings.customTheme;
    commit({ ...theme, rhythm: { ...normalizeCustomTheme({}).rhythm, enabled: theme.rhythm.enabled } });
  };
  $('#swRhythm').onclick = () => change('enabled', !S.settings.customTheme.rhythm.enabled);
  $('#swCover3d').onclick = () => change('cover3d', !S.settings.customTheme.cover3d);
  for (const button of $$('#segRhythmStyle button')) {
    button.onclick = () => {
      const effects = S.settings.customTheme.rhythm.effects;
      const effect = button.dataset.effect;
      change('effects', { ...effects, [effect]: !effects[effect] });
    };
  }

  const actions = $$('.theme-actions button');
  function run(action) {
    return async () => {
      for (const button of actions) button.disabled = true;
      status.textContent = '';
      try { await action(); }
      catch (error) { status.textContent = error.message || '主题操作失败'; }
      finally {
        for (const button of actions) button.disabled = false;
        $('#btnThemeBgClear').disabled = !S.settings.customTheme.bgImage;
        $('#btnThemeFontClear').disabled = !S.settings.customTheme.fontFile;
      }
    };
  }
  $('#btnThemeFontPick').onclick = run(async () => {
    const revision = themeFont.revision;
    let picked, imported;
    try {
      picked = await window.api.pickThemeFont();
      if (revision !== themeFont.revision) return;
      if (picked.error) throw new Error(picked.error);
      if (!picked.ok) return;
      imported = await loadThemeFont(picked.filePath);
    } catch (error) {
      if (revision !== themeFont.revision) return;
      // 在字体有效之前保留当前外观，错误紧邻导入控件展示。
      themeFont.readout = [error.message, themeFont.name].filter(Boolean).join(' · ');
      applyThemeTypography(S.settings.customTheme);
      return;
    }
    if (revision !== themeFont.revision) return;
    themeFont.revision++;
    setThemeFont(picked.filePath, imported);
    change('fontFile', picked.filePath);
  });
  $('#btnThemeFontClear').onclick = run(() => change('fontFile', ''));
  $('#btnThemeBgPick').onclick = run(async () => {
    const filePath = await window.api.pickThemeBg();
    if (filePath) {
      themeBgPath = undefined;
      change('bgImage', filePath);
    }
  });
  $('#btnThemeBgClear').onclick = run(() => change('bgImage', ''));
  $('#btnThemeExport').onclick = run(async () => {
    const result = await window.api.exportTheme({
      customTheme: S.settings.customTheme,
      glassStyle: NckikCore.theme.normalizeGlassStyle(S.settings.glassStyle)
    });
    if (!result.canceled) status.textContent = result.ok ? '主题已导出' : result.error;
  });
  $('#btnThemeImport').onclick = run(async () => {
    const result = await window.api.importTheme();
    if (result.canceled) return;
    if (result.ok) {
      resetThemeFont();
      if (result.glassStyle) S.settings.glassStyle = NckikCore.theme.normalizeGlassStyle(result.glassStyle);
      commit(result.theme);
    }
    status.textContent = result.ok ? '主题已导入' : result.error;
  });
  $('#btnThemeReset').onclick = run(() => {
    resetThemeFont();
    S.settings.glassStyle = 'frosted';
    S.settings.liquidLevel = 65;
    commit(undefined);
    status.textContent = '已恢复默认外观';
  });
}

function syncThemeMotion(resizeBars = false) {
  document.body.style.setProperty('--lyr-blur-mul', S.settings.lowMotion ? 0 : S.settings.customTheme.lyricBlur);
  if (!coverTiltEnabled()) resetCoverTilt();
  syncRhythm(resizeBars);
}

function commitGeo() {
  const el = $('#inGeo');
  const m = /(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)/.exec(el.value || '');
  if (!m) {
    el.value = `${S.settings.lat}, ${S.settings.lon}`;
    toast('坐标格式：纬度, 经度');
    return;
  }
  S.settings.lat = clamp(parseFloat(m[1]), -89.9, 89.9);
  S.settings.lon = clamp(parseFloat(m[2]), -180, 180);
  el.value = `${S.settings.lat}, ${S.settings.lon}`;
  applyTheme();
  saveSettings();
  toast('已按新坐标计算日出日落');
}

/* ------------------------------------------------------------------ 取色 */
/**
 * Palette：从「真实封面」取唯一主色。
 *
 * 数据源可能是本地内嵌图、同目录 cover.jpg，或网易云返回的封面（已在主进程转成
 * data URL）。三条来源最终都落成同一个 src，所以取色只有这一份实现。
 *
 * 返回 null 表示「没取到」（解码失败 / 图是坏的），由调用方降级为中性色；
 * 返回中性灰表示「取到了但封面是黑白的」—— 两者原因不同，日志与文案要能分开。
 */
async function accentFrom(src) {
  if (!src) return null;
  let img;
  try {
    img = new Image();
    img.src = src;
    await img.decode();
  } catch { return null; }

  try {
    const c = document.createElement('canvas');
    c.width = c.height = 28;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0, 28, 28);
    return extractAccentFromRgba(x.getImageData(0, 0, 28, 28).data);
  } catch { return null; }   // canvas 被污染 / 显存不足
}

let acTween = 0;
function applyAccentVars(hex) {
  S.coverAccent = hex;
  if (S.settings.customTheme.accentMode === 'cover') {
    applyAccentTokens(resolveThemeTokens(S.settings.customTheme, {
      resolvedMode: document.body.dataset.theme, coverAccent: hex
    }));
  }
}
/* 主色做一次短补间：渐变 background 无法被 CSS transition 平滑插值，
 * 直接换变量会"跳一下"，所以在 JS 里插值 --ac。 */
function setAccent(hex, animate = true) {
  cancelAnimationFrame(acTween);
  const from = S.coverAccent;
  if (!animate || from === hex || S.settings.lowMotion || S.settings.customTheme.accentMode !== 'cover') {
    applyAccentVars(hex);
    return;
  }
  const t0 = performance.now(), dur = 380;
  const step = now => {
    const k = Math.min(1, (now - t0) / dur);
    applyAccentVars(mix(from, hex, 1 - Math.pow(1 - k, 3)));
    if (k < 1) acTween = requestAnimationFrame(step);
  };
  acTween = requestAnimationFrame(step);
}

/* ------------------------------------------------------------------ 音乐律动 */
const rhythm = {
  backend: '', frame: 0, lastFrame: 0, lastPacket: 0, targetBass: 0, bass: 0,
  targetLevel: 0, glowBaseline: null, glow: 0, samples: null,
  target: new Float32Array(16), bands: new Float32Array(16),
  context: null, contextPlaying: null, source: null, analyser: null, frequency: null, analysing: false,
  peqNodes: [], peqKey: '', pen: null
};

function activeRhythmBackend() {
  const settings = S.settings?.customTheme?.rhythm;
  if (!settings?.enabled || !(settings.effects.ambient || settings.effects.bars || settings.effects.ring)
      || S.settings.lowMotion || window.P2?.state.mini
      || isPlayerWindowBackground() || !S.playing || pbPaused()) return '';
  return S.excl.active ? 'exclusive' : 'shared';
}

function ensureSharedSource() {
  if (!rhythm.source) {
    if (!window.AudioContext) return;
    try {
      rhythm.context = new AudioContext({ sinkId: audio.sinkId || '' });
      rhythm.analyser = rhythm.context.createAnalyser();
      rhythm.analyser.fftSize = 2048;
      rhythm.analyser.smoothingTimeConstant = 0;
      rhythm.analyser.minDecibels = -90;
      rhythm.analyser.maxDecibels = -20;
      rhythm.frequency = new Uint8Array(rhythm.analyser.frequencyBinCount);
      rhythm.source = rhythm.context.createMediaElementSource(audio);
      // 保留媒体元素的直出链路，休眠只断开并行的分析器。
      rhythm.source.connect(rhythm.context.destination);
    } catch {
      if (!rhythm.source) {
        rhythm.context?.close().catch(() => {});
        rhythm.context = null;
      }
      return;
    }
  }
}

function setSharedAnalysis(enabled) {
  if (enabled) ensureSharedSource();
  if (rhythm.source && enabled !== rhythm.analysing) {
    if (enabled) rhythm.source.connect(rhythm.analyser);
    else rhythm.source.disconnect(rhythm.analyser);
    rhythm.analysing = enabled;
  }
}

function routeSharedPeq(effective) {
  const active = !S.excl.active && effective.active;
  if (active) ensureSharedSource();
  const { context, source, peqNodes } = rhythm;
  if (!source) return !active;
  const key = active ? JSON.stringify(effective.activeBands) : '';
  if (key !== rhythm.peqKey) {
    const nodes = [];
    if (active) {
      const preamp = context.createGain();
      preamp.gain.value = effective.preampLinear;
      nodes.push(preamp);
      for (const band of effective.activeBands) {
        if (band.freq >= context.sampleRate * 0.495) continue;
        const node = context.createBiquadFilter();
        node.type = { PK: 'peaking', LSQ: 'lowshelf', HSQ: 'highshelf' }[band.type];
        node.frequency.value = band.freq;
        node.gain.value = band.gain;
        node.Q.value = band.q;
        nodes[nodes.length - 1].connect(node);
        nodes.push(node);
      }
      nodes[nodes.length - 1].connect(context.destination);
    }
    // 只替换输出支路，保留正在采样的律动分析器。
    source.connect(nodes[0] || context.destination);
    source.disconnect(peqNodes[0] || context.destination);
    peqNodes.forEach(node => node.disconnect());
    rhythm.peqNodes = nodes;
    rhythm.peqKey = key;
  } else if (active) {
    peqNodes[0].gain.setTargetAtTime(effective.preampLinear, context.currentTime, 0.006);
  }
  syncSharedAudioContext();
  return true;
}

let peqRevision = 0;
let nativePeqSent = false;
function syncPeq() {
  const revision = ++peqRevision;
  const exclusive = peqUsesExclusive();
  const effective = effectivePeq(exclusive);
  const routed = routeSharedPeq(exclusive ? { active: false } : effective);
  renderPeqSettings(effective);
  if (!routed) $('#peqStatus').textContent = '无法初始化共享音频，PEQ 未生效';
  const refresh = () => {
    if ($('#popFmt').classList.contains('show')) renderFmtPopover();
  };
  refresh();
  if ((!exclusive && !nativePeqSent) || !window.api.exclPeq) return;
  nativePeqSent = exclusive;
  const info = S.excl.info;
  window.api.exclPeq(nativePeqConfig(exclusive ? effective : { active: false })).then(result => {
    if (revision !== peqRevision) return;
    if (!result?.ok) throw new Error();
    if (info && S.excl.info === info && typeof result.bitPerfect === 'boolean') {
      info.bitPerfect = result.bitPerfect;
      info.peqActive = result.peqActive;
      refresh();
    }
  }).catch(() => {
    if (revision === peqRevision) $('#peqStatus').textContent = '独占引擎未能应用 PEQ';
  });
}

function syncSharedAudioContext() {
  if (!rhythm.source) return;
  const playing = !S.excl.active && !audio.paused && !audio.ended;
  if (rhythm.contextPlaying === playing) return;
  rhythm.contextPlaying = playing;
  const result = playing ? rhythm.context.resume() : rhythm.context.suspend();
  result.catch(() => { if (rhythm.contextPlaying === playing) rhythm.contextPlaying = null; });
}

function clearRhythmCanvas() {
  if (!rhythm.pen) return;
  const { canvas } = rhythm.pen;
  rhythm.pen.clearRect(0, 0, canvas.width, canvas.height);
}

function resetRhythmGlow() {
  rhythm.targetLevel = rhythm.glow = 0;
  rhythm.glowBaseline = null;
  document.body.style.setProperty('--rhy-glow', '0');
}

function stopRhythm() {
  if (!rhythm.backend) return;
  if (!isPlayerWindowBackground() && !S.settings.lowMotion && !window.P2?.state.mini &&
      S.settings.customTheme.rhythm.enabled && pbPaused() && rhythm.pen && document.body.classList.contains('rhy-bars')) {
    // 暂停时只缩放静态快照，立即释放音频分析器。
    const canvas = rhythm.pen.canvas;
    const tail = canvas.cloneNode(false);
    tail.removeAttribute('id');
    tail.classList.add('wave-tail');
    const rect = canvas.getBoundingClientRect();
    Object.assign(tail.style, { display: 'block', left: rect.left + 'px', top: rect.top + 'px',
      width: rect.width + 'px', height: rect.height + 'px', transform: 'none',
      transformOrigin: document.body.classList.contains('rhy-bars-backdrop') ? 'bottom' : 'center' });
    tail.getContext('2d').drawImage(canvas, 0, 0);
    canvas.after(tail);
    tail.animate([{ transform: 'scaleY(1)', opacity: 1 }, { transform: 'scaleY(.05)', opacity: 0 }],
      { duration: 340, easing: 'ease-out' }).finished.then(() => tail.remove(), () => tail.remove());
  }
  const wasExclusive = rhythm.backend === 'exclusive';
  rhythm.backend = '';
  cancelAnimationFrame(rhythm.frame);
  rhythm.frame = rhythm.lastFrame = rhythm.lastPacket = 0;
  rhythm.bass = rhythm.targetBass = 0;
  rhythm.bands.fill(0);
  rhythm.target.fill(0);
  document.body.classList.remove('rhy-ambient', 'rhy-bars', 'rhy-ring', 'rhy-bars-backdrop');
  resetRhythmGlow();
  document.body.style.setProperty('--rhy-bass', '0');
  clearRhythmCanvas();
  setSharedAnalysis(false);
  if (wasExclusive) window.api.exclTelemetry(false).catch(() => {});
}

function sizeRhythmCanvas() {
  if (!document.body.classList.contains('rhy-bars')) return;
  const canvas = $('#rhyCanvas');
  const column = $('.lyrcol').getBoundingClientRect();
  const dual = !$('.app').classList.contains('no-lyr') && column.width > 0 &&
    column.left >= $('.covercol').getBoundingClientRect().right - 1;
  // 歌词与紧凑频谱共用左边界。没有歌词列时，沿用单栏居中布局。
  const anchor = dual ? $('#lnInner').getBoundingClientRect().left : 0;
  const player = !dual && document.body.classList.contains('library-docked') && $('.app').getBoundingClientRect();
  const widthLimit = dual ? Math.min(column.right - anchor, 580) : Math.min((player ? player.width : innerWidth) * .46, 460);
  canvas.style.setProperty('--wave-left', dual ? anchor + 'px' : player ? (player.left + player.width / 2) + 'px' : '50%');
  canvas.style.setProperty('--wave-shift', dual ? '0%' : '-50%');
  canvas.style.setProperty('--wave-base', Math.max(1, widthLimit) + 'px');
  const { width, height } = canvas.getBoundingClientRect();
  const pixelsWide = Math.round(width * devicePixelRatio), pixelsHigh = Math.round(height * devicePixelRatio);
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
  rhythm.pen ||= canvas.getContext('2d');
  paintRhythmBars(S.settings.customTheme.rhythm);
}

// 将布局写入放到下一帧，避免画布尺寸反过来触发同一轮观察回调。
let waveLayoutFrame = 0, recenterLyrics = false;
const waveObserver = new ResizeObserver(entries => {
  recenterLyrics ||= entries.some(entry => entry.target === $('.lyrcol') && entry.contentRect.width);
  if (waveLayoutFrame) return;
  waveLayoutFrame = requestAnimationFrame(() => {
    waveLayoutFrame = 0;
    sizeRhythmCanvas();
    if (recenterLyrics && S.lastLy >= 0) centerLine(S.lastLy);
    recenterLyrics = false;
  });
});
waveObserver.observe($('.lyrcol'));
waveObserver.observe($('#rhyCanvas'));

function syncRhythm(resizeBars = false) {
  const backend = activeRhythmBackend();
  if (backend !== rhythm.backend) {
    stopRhythm();
    if (backend) document.querySelector('.wave-tail')?.remove();
    rhythm.backend = backend;
    if (backend === 'exclusive') window.api.exclTelemetry(true).catch(() => {});
    else if (backend === 'shared') setSharedAnalysis(true);
  }
  syncSharedAudioContext();
  const { effects, barsMode } = S.settings.customTheme.rhythm;
  const body = document.body;
  const barsWereVisible = body.classList.contains('rhy-bars');
  const wasBackdrop = body.classList.contains('rhy-bars-backdrop');
  const ambient = body.classList.toggle('rhy-ambient', Boolean(backend && effects.ambient));
  const bars = body.classList.toggle('rhy-bars', Boolean(backend && effects.bars));
  const ring = body.classList.toggle('rhy-ring', Boolean(backend && effects.ring));
  const backdrop = body.classList.toggle('rhy-bars-backdrop', bars && barsMode === 'backdrop');
  if (!ambient) resetRhythmGlow();
  if (!ring) body.style.setProperty('--rhy-bass', '0');
  if (bars && (resizeBars || !barsWereVisible || backdrop !== wasBackdrop)) sizeRhythmCanvas();
  if (!bars && barsWereVisible) clearRhythmCanvas();
  if (backend && !rhythm.frame) rhythm.frame = requestAnimationFrame(drawRhythm);
}

function readRhythmPacket(event) {
  if (rhythm.backend !== 'exclusive' || activeRhythmBackend() !== 'exclusive'
      || !Array.isArray(event.bands) || event.bands.length !== 16) return;
  const unit = value => Number.isFinite(value) ? clamp(value, 0, 1) : 0;
  rhythm.targetBass = unit(event.bass);
  if (S.settings.customTheme.rhythm.effects.ambient) rhythm.targetLevel = unit(event.level);
  for (let i = 0; i < 16; i++) rhythm.target[i] = unit(event.bands[i]);
  rhythm.lastPacket = performance.now();
}

function readSharedRhythm(ambient) {
  if (!rhythm.analysing || rhythm.context.state !== 'running') return;
  const { analyser, frequency, target } = rhythm;
  analyser.getByteFrequencyData(frequency);
  const binHz = rhythm.context.sampleRate / analyser.fftSize;
  let bass = 0;
  for (let i = 1; i <= Math.ceil(160 / binHz); i++) bass = Math.max(bass, frequency[i]);
  // 低频较少的人声与弦乐也保留轻微起伏，避免微光环完全消失。
  for (let i = Math.ceil(160 / binHz) + 1; i <= Math.ceil(450 / binHz); i++) {
    bass = Math.max(bass, frequency[i] * .32);
  }
  rhythm.targetBass = bass / 255;
  if (ambient) {
    const samples = rhythm.samples ||= new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    let power = 0;
    for (const sample of samples) power += sample * sample;
    rhythm.targetLevel = Math.min(1, Math.sqrt(power / samples.length));
  }
  // 对数频带按实际采样率划分，低频保留足够分辨率。
  let start = 1;
  const ratio = (Math.min(18000, rhythm.context.sampleRate / 2) / 40) ** (1 / 16);
  for (let band = 0; band < 16; band++) {
    const end = Math.min(frequency.length, Math.max(start + 1, Math.round(40 * ratio ** (band + 1) / binHz)));
    let peak = 0;
    for (let bin = start; bin < end; bin++) peak = Math.max(peak, frequency[bin]);
    start = end;
    target[band] = peak / 255;
  }
}

function smoothRhythmBand(bands, index) {
  const last = bands.length - 1;
  return bands[Math.max(0, index - 1)] * .1 + bands[index] * .8 + bands[Math.min(last, index + 1)] * .1;
}

let compactWaveCache = null;

function paintRhythmBars(settings) {
  const pen = rhythm.pen;
  if (!pen) return;
  const { width, height } = pen.canvas;
  const backdrop = settings.barsMode === 'backdrop';
  const { bands } = rhythm;
  if (!backdrop) {
    const dpr = devicePixelRatio;
    const count = clamp(Math.round(width / dpr / 7), 16, 96);
    const pitch = width / count;
    const w = Math.min(pitch * .64, clamp(pitch * .48, 2.2 * dpr, 3.2 * dpr));
    pen.clearRect(0, 0, width, height);
    if (!w || !height) return;
    const ink = S.accentInk || S.accent;
    // 缓存固定几何包络与垂直渐变，避免 60/120fps 每帧重复三角函数与渐变对象分配。
    if (!compactWaveCache || compactWaveCache.width !== width || compactWaveCache.height !== height
        || compactWaveCache.count !== count || compactWaveCache.ink !== ink || compactWaveCache.pen !== pen) {
      const gloss = pen.createLinearGradient(0, 0, 0, height);
      gloss.addColorStop(0, ink + '92');
      gloss.addColorStop(.5, ink);
      gloss.addColorStop(1, ink + '92');
      const envelopes = new Float64Array(count);
      const leftIdx = new Uint8Array(count);
      const rightIdx = new Uint8Array(count);
      const weights = new Float64Array(count);
      const xs = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        const x = i / (count - 1), band = x * (bands.length - 1);
        const j = Math.floor(band);
        leftIdx[i] = j;
        rightIdx[i] = Math.min(j + 1, bands.length - 1);
        weights[i] = .5 - .5 * Math.cos(Math.PI * (band - j));
        envelopes[i] = (.24 + .76 * Math.sin(Math.PI * x) ** .68)
          * (.94 + .06 * Math.cos(i * .48));
        xs[i] = i * (width - w) / (count - 1);
      }
      compactWaveCache = { width, height, count, ink, pen, gloss, envelopes, leftIdx, rightIdx, weights, xs };
    }
    const { gloss, envelopes, leftIdx, rightIdx, weights, xs } = compactWaveCache;
    pen.fillStyle = gloss;
    pen.globalAlpha = settings.barOpacity;
    pen.beginPath();
    const minH = w * 1.35, radius = w / 2;
    for (let i = 0; i < count; i++) {
      const mix = weights[i];
      const energy = smoothRhythmBand(bands, leftIdx[i]) * (1 - mix) + smoothRhythmBand(bands, rightIdx[i]) * mix;
      const barH = Math.min(height, minH + height * envelopes[i] * Math.sqrt(Math.max(0, energy)));
      pen.roundRect(xs[i], (height - barH) / 2, w, barH, radius);
    }
    pen.fill();
    return;
  }
  const count = clamp(Math.round(width / devicePixelRatio / 28), 32, 48);
  const pitch = width / count;
  const barWidth = Math.min(pitch * .42, 8 * devicePixelRatio);
  if (!barWidth) return;
  const minHeight = Math.max(1, height * .04);
  const radius = barWidth * .5;
  const ink = S.accentInk || S.accent;
  pen.clearRect(0, 0, width, height);
  pen.globalAlpha = settings.barOpacity;
  for (let i = 0; i < count; i++) {
    const band = i * (bands.length - 1) / (count - 1);
    const left = Math.floor(band), right = Math.min(left + 1, bands.length - 1);
    const mix = band - left;
    const energy = smoothRhythmBand(bands, left) * (1 - mix) + smoothRhythmBand(bands, right) * mix;
    const h = energy * height * (.18 + .82 * Math.sin(Math.PI * (i + .5) / count));
    if (h < height * .016) continue;
    const barHeight = Math.max(h, minHeight);
    const top = height - barHeight;
    const gradient = pen.createLinearGradient(0, height, 0, top);
    gradient.addColorStop(0, ink + '20');
    gradient.addColorStop(1, ink);
    pen.fillStyle = gradient;
    pen.beginPath();
    pen.roundRect((i + .5) * pitch - radius, top, barWidth, barHeight, Math.min(radius, barHeight / 2));
    pen.fill();
  }
}

// 软压缩峰值，强拍比弱拍更快起振，回落由实际帧间隔决定。
function followEnergy(previous, input, gain, attack, release) {
  const value = Math.tanh(Math.max(0, input) * gain * 1.25);
  return value + (previous - value) * (value > previous ? attack : release);
}

function drawRhythm(now) {
  rhythm.frame = 0;
  if (activeRhythmBackend() !== rhythm.backend) { syncRhythm(); return; }
  if (!rhythm.backend) return;
  const settings = S.settings.customTheme.rhythm;
  const { effects } = settings;
  if (rhythm.backend === 'shared') readSharedRhythm(effects.ambient);
  else if (now - rhythm.lastPacket > 150) {
    rhythm.targetBass = rhythm.targetLevel = 0;
    rhythm.target.fill(0);
  }
  const intensity = clamp(settings.intensity, .2, 1.5);
  const smoothing = clamp(settings.smoothing, .4, .92);
  const frameSpan = rhythm.lastFrame ? (now - rhythm.lastFrame) / 16.7 : 1;
  rhythm.lastFrame = now;
  const attack = Math.exp(-frameSpan * 16.7 / (20 + smoothing * 60));
  const release = Math.exp(-frameSpan * 16.7 / (100 + smoothing * 300));
  rhythm.bass = followEnergy(rhythm.bass, rhythm.targetBass, intensity, attack, release);
  for (let i = 0; i < 16; i++) {
    rhythm.bands[i] = followEnergy(rhythm.bands[i], rhythm.target[i], intensity, attack, release);
  }
  if (effects.ring) document.body.style.setProperty('--rhy-bass', rhythm.bass.toFixed(3));
  if (effects.ambient) {
    // 响度在低频测量饱和时仍能保留起伏，慢速基线拉开重拍与句间的落差。
    const energy = rhythm.targetBass * .55 + Math.sqrt(rhythm.targetLevel) * .45;
    const baseline = rhythm.glowBaseline ?? energy;
    rhythm.glowBaseline = energy + (baseline - energy) * Math.pow(.98, frameSpan);
    const target = clamp((Math.pow(energy, 1.25) * .52 + (energy - baseline) * 2.4) * intensity, 0, 1);
    // 起拍快速展开，回落按平滑阻尼收拢。按帧间隔计算，保持不同刷新率下的节奏。
    const glowKeep = Math.pow(target > rhythm.glow ? .68 : .82 + smoothing * .14, frameSpan);
    rhythm.glow = target + (rhythm.glow - target) * glowKeep;
    document.body.style.setProperty('--rhy-glow', rhythm.glow < .0005 ? '0' : rhythm.glow.toFixed(3));
  }
  if (effects.bars) paintRhythmBars(settings);
  rhythm.frame = requestAnimationFrame(drawRhythm);
}

/* ------------------------------------------------------------------ 封面悬停动效 */
const coverTilt = {
  el: $('#coverTilt'), frame: 0, lastFrame: 0,
  x: 0, y: 0, scale: 1, targetX: 0, targetY: 0, targetScale: 1
};

function coverTiltEnabled() {
  return S.settings.customTheme.cover3d && !S.settings.lowMotion && !window.P2?.state.mini && !isPlayerWindowBackground();
}

function resetCoverTilt() {
  if (!coverTilt.frame && !coverTilt.el.classList.contains('tilting')) return;
  if (coverTilt.frame) cancelAnimationFrame(coverTilt.frame);
  Object.assign(coverTilt, { frame: 0, lastFrame: 0, x: 0, y: 0, scale: 1, targetX: 0, targetY: 0, targetScale: 1 });
  coverTilt.el.classList.remove('tilting');
  for (const prop of ['--tilt-rx', '--tilt-ry', '--tilt-scale', '--sheen-x', '--sheen-y']) {
    coverTilt.el.style.removeProperty(prop);
  }
}

function drawCoverTilt(now) {
  coverTilt.frame = 0;
  if (!coverTiltEnabled()) { resetCoverTilt(); return; }
  const { el, lastFrame, targetX, targetY, targetScale } = coverTilt;
  const keep = Math.pow(.74, (lastFrame ? now - lastFrame : 16.7) / 16.7);
  coverTilt.x = targetX + (coverTilt.x - targetX) * keep;
  coverTilt.y = targetY + (coverTilt.y - targetY) * keep;
  coverTilt.scale = targetScale + (coverTilt.scale - targetScale) * keep;
  const settled = Math.abs(coverTilt.x - targetX) < .001 && Math.abs(coverTilt.y - targetY) < .001
    && Math.abs(coverTilt.scale - targetScale) < .0001;
  if (settled && targetScale === 1) { resetCoverTilt(); return; }
  if (settled) Object.assign(coverTilt, { x: targetX, y: targetY, scale: targetScale });
  const { x, y, scale } = coverTilt;
  el.style.setProperty('--tilt-rx', (-y * 10) + 'deg');
  el.style.setProperty('--tilt-ry', (x * 10) + 'deg');
  el.style.setProperty('--tilt-scale', scale);
  el.style.setProperty('--sheen-x', (20 - x * 24) + '%');
  el.style.setProperty('--sheen-y', (4 - y * 18) + '%');
  coverTilt.lastFrame = settled ? 0 : now;
  if (!settled) coverTilt.frame = requestAnimationFrame(drawCoverTilt);
}

function bindCoverTilt() {
  const art = coverTilt.el.parentElement;
  function leave() {
    if (coverTilt.targetScale === 1) return;
    Object.assign(coverTilt, { targetX: 0, targetY: 0, targetScale: 1 });
    if (!coverTilt.frame) coverTilt.frame = requestAnimationFrame(drawCoverTilt);
  }
  function move(event) {
    if (event.pointerType !== 'mouse' || !coverTiltEnabled()) return;
    const { left, top, right, bottom, width, height } = art.getBoundingClientRect();
    const { clientX, clientY } = event;
    if (!width || !height || clientX < left || clientX > right || clientY < top || clientY > bottom) {
      leave();
      return;
    }
    const x = clamp((clientX - left) * 2 / width - 1, -1, 1);
    const y = clamp((clientY - top) * 2 / height - 1, -1, 1);
    if (coverTilt.el.classList.contains('tilting') && coverTilt.targetX === x && coverTilt.targetY === y && coverTilt.targetScale === 1.018) return;
    Object.assign(coverTilt, { targetX: x, targetY: y, targetScale: 1.018 });
    coverTilt.el.classList.add('tilting');
    if (!coverTilt.frame) coverTilt.frame = requestAnimationFrame(drawCoverTilt);
  }
  art.addEventListener('pointerenter', move);
  art.addEventListener('pointermove', move);
  art.addEventListener('pointerleave', leave);
  window.addEventListener('blur', resetCoverTilt);
}
