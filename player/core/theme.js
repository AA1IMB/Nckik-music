(function (root, factory) {
  const commonJS = typeof module === 'object' && module.exports;
  const api = factory(commonJS ? require('./palette.js') : root.NckikCore.palette);
  if (commonJS) module.exports = api;
  root.NckikCore = root.NckikCore || {};
  root.NckikCore.theme = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (palette) {
  'use strict';

  const { clamp, contrast, FG, inkFor, hex2rgb, mixHex, INK_MIN_BG, INK_MIN_FG } = palette;
  const THEME_SCHEMA = 'nckik-theme';
  const THEME_VERSION = 1;
  const TEXT_MIN_BG = 4.5;
  const NEUTRAL_COVER = '#5b5b66';
  const MONO_ACCENT = '#808080';
  const DARK = '#000000';
  const LIGHT = '#ffffff';

  const preset = (darkBase, darkPanel, lightBase, lightPanel) => Object.freeze({
    dark: Object.freeze({ base: darkBase, panel: darkPanel }),
    light: Object.freeze({ base: lightBase, panel: lightPanel })
  });
  const THEME_PRESETS = Object.freeze({
    default: preset('#0b0b0e', '#121216', '#f2f2f6', '#fafafc'),
    oled: preset('#000000', '#101014', '#f4f4f6', '#ffffff'),
    'warm-paper': preset('#211a16', '#2a211b', '#f3e8d6', '#fff7e9'),
    mist: preset('#171f29', '#222d39', '#e6edf1', '#f4f8fa')
  });
  const DEFAULT_CUSTOM_THEME = Object.freeze({
    preset: 'default', accentMode: 'cover', accentColor: '#8ab4ff',
    customBase: '', customPanel: '', glowStrength: 1, radius: 14,
    lyricBlur: 1, fontScale: 1, fontFamily: '', fontFile: '', bgImage: '', bgBlur: 18, bgOpacity: 0.24,
    cover3d: false,
    rhythm: Object.freeze({
      enabled: false,
      effects: Object.freeze({ ambient: true, bars: false, ring: false }),
      barsMode: 'compact', barScale: 1, barOpacity: 0.45, intensity: 0.85, smoothing: 0.72
    })
  });

  const FONT_FAMILIES = Object.freeze([
    '', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Segoe UI', 'SimSun', 'SimHei', 'DengXian',
    'Noto Sans CJK SC', 'Noto Sans SC', 'Source Han Sans SC', 'PingFang SC',
    'Arial', 'Helvetica Neue', 'Verdana', 'Tahoma', 'system-ui', 'sans-serif', 'serif', 'monospace'
  ]);
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const choice = values => value => values.includes(value) ? value : undefined;
  const range = (min, max) => (value, strict) => {
    if (!Number.isFinite(value) || (strict && (value < min || value > max))) return undefined;
    return clamp(value, min, max);
  };
  const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;
  const optionalHex = value => value === '' ? value : hex(value);
  const fontFamily = value => {
    if (typeof value !== 'string' || value.length > 64 || /[;{}()<>\\/"']/.test(value)) return undefined;
    const name = value.trim().toLowerCase();
    return FONT_FAMILIES.find(font => font.toLowerCase() === name);
  };
  const localFile = (value, strict) => {
    if (value === '') return value;
    if (strict || typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) return undefined;
    // 只保存本机绝对路径。主题文件不携带本机路径或网络地址。
    if (/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+|\/(?!\/))/i.test(value)) return value;
  };

  const boolean = value => typeof value === 'boolean' ? value : undefined;
  const effectFields = { ambient: boolean, bars: boolean, ring: boolean };
  const rhythmFields = {
    enabled: boolean,
    style: choice(['off', 'ambient', 'bars', 'ring']),
    effects: normalizeRhythmEffects,
    barsMode: choice(['compact', 'backdrop']),
    barScale: range(0.5, 2),
    barOpacity: range(0.1, 1),
    intensity: range(0, 1.5),
    smoothing: range(0, 1)
  };
  const themeFields = {
    preset: choice([...Object.keys(THEME_PRESETS), 'custom']),
    accentMode: choice(['cover', 'fixed', 'mono']),
    accentColor: hex,
    customBase: optionalHex,
    customPanel: optionalHex,
    glowStrength: range(0, 1.5),
    radius: range(6, 22),
    lyricBlur: range(0, 1.5),
    fontScale: range(0.85, 1.25),
    fontFamily,
    fontFile: localFile,
    bgImage: localFile,
    bgBlur: range(0, 40),
    bgOpacity: range(0.05, 0.65),
    cover3d: boolean,
    rhythm: normalizeRhythm
  };

  function normalizeFields(input, fields, defaults, strict) {
    if (!isRecord(input)) {
      if (strict) throw new Error('主题字段必须为对象');
      input = {};
    }
    if (strict && Object.keys(input).some(key => !Object.hasOwn(fields, key))) {
      throw new Error('主题文件含有未知字段');
    }
    const normalized = {};
    for (const [key, parse] of Object.entries(fields)) {
      const present = Object.hasOwn(input, key);
      const value = parse(present ? input[key] : defaults[key], strict);
      if (strict && value === undefined) throw new Error('主题字段值无效：' + key);
      normalized[key] = value === undefined ? defaults[key] : value;
    }
    return normalized;
  }

  function normalizeRhythmEffects(value, strict) {
    if (strict && (!isRecord(value) || Object.keys(effectFields).some(key => !Object.hasOwn(value, key)))) {
      throw new Error('主题字段 effects 必须包含三个布尔开关');
    }
    return normalizeFields(value, effectFields, DEFAULT_CUSTOM_THEME.rhythm.effects, strict);
  }

  function normalizeRhythm(value, strict) {
    const defaults = { ...DEFAULT_CUSTOM_THEME.rhythm, style: 'ambient' };
    const { style, ...rhythm } = normalizeFields(value, rhythmFields, defaults, strict);
    if (style !== defaults.style && !Object.hasOwn(value, 'effects')) {
      rhythm.effects = { ambient: false, bars: style === 'bars', ring: style === 'ring' };
    }
    return rhythm;
  }

  function normalizeCustomTheme(raw, { stripLocal = false } = {}) {
    const theme = normalizeFields(raw, themeFields, DEFAULT_CUSTOM_THEME, false);
    if (stripLocal) theme.fontFile = theme.bgImage = '';
    return theme;
  }

  function readablePanel(panel, base, fg) {
    if (contrast(panel, fg) >= TEXT_MIN_BG) return panel;
    // 底色与面板跨越明暗时，保留底色，将面板调到同一字色可读的最小混合量。
    let low = 0, high = 1;
    let readable = base;
    for (let step = 0; step < 10; step++) {
      const amount = (low + high) / 2;
      const candidate = mixHex(panel, base, amount);
      if (contrast(candidate, fg) >= TEXT_MIN_BG) {
        readable = candidate;
        high = amount;
      } else {
        low = amount;
      }
    }
    return readable;
  }

  function resolveThemeTokens(customTheme, { resolvedMode, coverAccent } = {}) {
    const theme = normalizeCustomTheme(customTheme);
    const mode = resolvedMode === 'light' ? 'light' : 'dark';
    const dark = mode === 'dark';
    const colors = (THEME_PRESETS[theme.preset] || THEME_PRESETS.default)[mode];
    const custom = theme.preset === 'custom';
    const base = (custom && theme.customBase) || colors.base;
    const panel = (custom && theme.customPanel) || colors.panel;
    const foregrounds = [FG[mode], FG[dark ? 'light' : 'dark'], dark ? LIGHT : DARK, dark ? DARK : LIGHT];
    // 非黑白的字色留出双边对比度的乘积和灰阶舍入余量，确保有可用的歌词擦除色。
    const readable = foregrounds.filter((fg, index) => contrast(fg, base) >= (
      index < 2 ? INK_MIN_BG * INK_MIN_FG + 0.4 : TEXT_MIN_BG
    ));
    const fg = readable.find(color => contrast(color, panel) >= TEXT_MIN_BG) || readable[0];
    const accent = {
      cover: hex(coverAccent) || NEUTRAL_COVER, fixed: theme.accentColor, mono: MONO_ACCENT
    }[theme.accentMode];
    return {
      mode, base, panel: readablePanel(panel, base, fg), fg, accent,
      acInk: inkFor(accent, dark, base, fg),
      acDeep: mixHex(accent, DARK, 0.52), acRgb: hex2rgb(accent).join(','),
      glowStrength: theme.glowStrength, radius: theme.radius, lyricBlur: theme.lyricBlur,
      fontScale: theme.fontScale, fontFamily: theme.fontFamily, fontFile: theme.fontFile,
      bgImage: theme.bgImage, bgBlur: theme.bgBlur, bgOpacity: theme.bgOpacity, rhythm: theme.rhythm
    };
  }

  const validAppVersion = value => typeof value === 'string'
    && (value === '' || /^[0-9a-z][0-9a-z.+-]{0,63}$/i.test(value));
  const GLASS_STYLES = Object.freeze(['frosted', 'liquid']);
  const normalizeGlassStyle = value => GLASS_STYLES.includes(value) ? value : 'frosted';

  function encodeThemeFile(customTheme, appVersion = '', glassStyle) {
    const theme = normalizeCustomTheme(customTheme, { stripLocal: true });
    delete theme.bgImage;
    delete theme.fontFile;
    const payload = {
      schema: THEME_SCHEMA, version: THEME_VERSION,
      appVersion: validAppVersion(appVersion) ? appVersion : '', theme
    };
    if (glassStyle === 'liquid') payload.glassStyle = 'liquid';
    return JSON.stringify(payload, null, 2);
  }

  function decodeThemePackage(text) {
    if (typeof text !== 'string') throw new Error('主题文件必须为 JSON 文本');
    let file;
    try {
      file = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('主题文件 JSON 无效');
    }
    if (!isRecord(file) || file.schema !== THEME_SCHEMA) throw new Error('主题文件类型无效');
    if (file.version !== THEME_VERSION) throw new Error('主题文件版本不受支持');
    if (Object.keys(file).some(key => !['schema', 'version', 'appVersion', 'theme', 'glassStyle'].includes(key))) {
      throw new Error('主题文件含有未知字段');
    }
    if (Object.hasOwn(file, 'appVersion') && !validAppVersion(file.appVersion)) {
      throw new Error('主题文件的应用版本无效');
    }
    if (Object.hasOwn(file, 'glassStyle') && !GLASS_STYLES.includes(file.glassStyle)) {
      throw new Error('主题字段值无效：glassStyle');
    }
    return {
      theme: normalizeFields(file.theme, themeFields, DEFAULT_CUSTOM_THEME, true),
      glassStyle: Object.hasOwn(file, 'glassStyle') ? file.glassStyle : null
    };
  }

  function decodeThemeFile(text) {
    return decodeThemePackage(text).theme;
  }

  return {
    THEME_SCHEMA, THEME_VERSION, THEME_PRESETS, DEFAULT_CUSTOM_THEME, FONT_FAMILIES, GLASS_STYLES,
    normalizeGlassStyle, normalizeCustomTheme, resolveThemeTokens, encodeThemeFile, decodeThemeFile, decodeThemePackage
  };
});
