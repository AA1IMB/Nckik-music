(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.NckikCore = root.NckikCore || {};
    root.NckikCore.peq = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v)) || 0;
  const string = v => typeof v === 'string' ? v.trim() : '';
  const clean = (v, limit) => string(v).replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim()
    .slice(0, limit).replace(/[\ud800-\udbff]$/, '').trim();
  const deviceName = v => clean(string(v).toLowerCase().replace(/\s+/g, ' '), 80);
  const record = v => v && typeof v === 'object' && !Array.isArray(v);
  const list = v => Array.isArray(v) ? v : [];
  const types = { PK: 'PK', LS: 'LSQ', LSC: 'LSQ', LSQ: 'LSQ', HS: 'HSQ', HSC: 'HSQ', HSQ: 'HSQ' };

  function normalizePeqBand(raw) {
    const type = types[string(raw?.type).toUpperCase()];
    if (!type || !Number.isFinite(raw.freq) || !Number.isFinite(raw.gain)) return null;
    return {
      enabled: raw.enabled !== false, type, freq: clamp(raw.freq, 20, 20000),
      gain: clamp(raw.gain, -24, 24),
      q: Number.isFinite(raw.q) ? clamp(raw.q, 0.1, 20) : type === 'PK' ? 1.414 : 0.7071
    };
  }

  function normalizePeqPreset(raw) {
    const name = clean(raw?.name, 60) || '自定义';
    const id = string(raw?.id);
    const slug = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
    const bands = [];
    for (const item of list(raw?.bands)) {
      const band = normalizePeqBand(item);
      if (band) bands.push(band);
      if (bands.length === 20) break;
    }
    return {
      id: /^[a-zA-Z0-9_-]{1,48}$/.test(id) ? id : slug || 'custom', name,
      preamp: Number.isFinite(raw?.preamp) ? clamp(raw.preamp, -24, 12) : 0, bands
    };
  }

  function builtin(id, name, preamp, bands) {
    const preset = normalizePeqPreset({ id, name, preamp, bands });
    preset.bands.forEach(Object.freeze);
    Object.freeze(preset.bands);
    return Object.freeze(preset);
  }
  const BUILTIN_PRESETS = Object.freeze({
    flat: builtin('flat', '平直（Flat）', 0, []),
    harman_bass: builtin('harman_bass', '低频微暖（Harman +2 dB）', -2.2, [
      { type: 'LSQ', freq: 105, gain: 2.2, q: 0.71 }, { type: 'PK', freq: 3200, gain: 0.8, q: 1.2 }
    ]),
    vocal_clear: builtin('vocal_clear', '人声明亮', -2, [
      { type: 'PK', freq: 250, gain: -1.2, q: 1 }, { type: 'PK', freq: 2800, gain: 2, q: 1.4 }
    ])
  });

  function normalizePeqConfig(raw) {
    const presets = [];
    const ids = new Set(Object.keys(BUILTIN_PRESETS));
    for (const item of list(raw?.presets)) {
      if (!record(item)) continue;
      const preset = normalizePeqPreset(item);
      if (ids.has(preset.id)) continue;
      ids.add(preset.id);
      presets.push(preset);
      if (presets.length === 24) break;
    }
    const devices = new Map();
    if (record(raw?.devicePresets)) {
      for (const [key, value] of Object.entries(raw.devicePresets)) {
        const name = deviceName(key);
        if (name && ids.has(string(value))) devices.set(name, string(value));
        if (devices.size === 64) break;
      }
    }
    const id = string(raw?.activePresetId);
    return {
      enabled: raw?.enabled === true, bypassBitPerfect: raw?.bypassBitPerfect !== false,
      activePresetId: ids.has(id) ? id : 'flat', presets, devicePresets: Object.fromEntries(devices)
    };
  }

  const DEFAULT_PEQ_CONFIG = Object.freeze({
    ...normalizePeqConfig(), presets: Object.freeze([]), devicePresets: Object.freeze({})
  });

  const number = String.raw`([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)`;
  const preampLine = new RegExp('^Preamp\\s*:\\s*' + number + '\\s*dB$', 'i');
  const filterLine = new RegExp('^Filter\\s*\\d+\\s*:\\s*(ON|OFF)\\s+(\\w+)\\s+Fc\\s+' +
    number + '\\s*Hz\\s+Gain\\s+' + number + '\\s*dB(?:\\s+Q\\s*' + number + ')?$', 'i');

  function parseAutoEqText(text, fallbackName = 'AutoEQ') {
    const warnings = [], bands = [];
    let preamp, truncated = false, id, name = fallbackName;
    for (const [i, raw] of (typeof text === 'string' ? text : '').split(/\r?\n/).entries()) {
      const line = raw.split('#', 1)[0].trim();
      if (!line) {
        const meta = raw.match(/^# Nckik PEQ ([a-zA-Z0-9_-]{1,48}) (.+)$/);
        if (meta) [, id, name] = meta;
        continue;
      }
      const pre = preampLine.exec(line);
      if (pre && Number.isFinite(+pre[1])) {
        preamp = clamp(+pre[1], -24, 12);
        if (preamp !== +pre[1]) warnings.push('第 ' + (i + 1) + ' 行前级增益已限幅');
        continue;
      }
      const m = filterLine.exec(line);
      const band = m && (!m[5] || Number.isFinite(+m[5])) && normalizePeqBand({
        enabled: m[1].toUpperCase() === 'ON', type: m[2], freq: +m[3], gain: +m[4], q: +m[5]
      });
      if (!band) warnings.push('第 ' + (i + 1) + ' 行不支持或格式错误，已忽略');
      else if (bands.length === 20) truncated = true;
      else {
        if (band.gain !== +m[4]) warnings.push('第 ' + (i + 1) + ' 行滤波增益已限幅');
        bands.push(band);
      }
    }
    if (truncated) warnings.push('仅保留前 20 个有效滤波器');
    if (!bands.length && preamp === undefined) {
      return { ok: false, preset: null, warnings, error: '未识别到有效的 AutoEQ / EqualizerAPO 滤波参数' };
    }
    const preset = normalizePeqPreset({ id, name, preamp, bands });
    if (computeHeadroomAnalysis(preset).hasClippingRisk) warnings.push('存在削波风险，建议降低前级增益');
    return { ok: true, preset, warnings, error: null };
  }

  function exportAutoEqText(raw) {
    const { id, name, preamp, bands } = normalizePeqPreset(raw);
    const lines = ['Preamp: ' + preamp + ' dB'];
    bands.forEach((b, i) => lines.push('Filter ' + (i + 1) + ': ' + (b.enabled ? 'ON ' : 'OFF ') +
      b.type + ' Fc ' + b.freq + ' Hz Gain ' + b.gain + ' dB Q ' + b.q));
    // 标准播放器忽略此注释，重新导入时保留原标识和名称。
    lines.push('# Nckik PEQ ' + id + ' ' + name);
    return lines.join('\n');
  }

  const identity = Object.freeze({ b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 });
  function computeBiquadCoeffs(raw, sampleRate) {
    const band = normalizePeqBand(raw);
    if (!band?.enabled || Math.abs(band.gain) < 1e-6 || !Number.isFinite(sampleRate) ||
        sampleRate <= 0 || raw.freq <= 0 || raw.freq >= sampleRate * 0.495 ||
        band.freq >= sampleRate * 0.495) return identity;
    const A = 10 ** (band.gain / 40);
    const w = 2 * Math.PI * band.freq / sampleRate;
    const c = Math.cos(w), alpha = Math.sin(w) / (2 * band.q);
    let b0, b1, b2, a0, a1, a2;
    if (band.type === 'PK') {
      b0 = 1 + alpha * A;
      b1 = a1 = -2 * c;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a2 = 1 - alpha / A;
    } else {
      const t = 2 * Math.sqrt(A) * alpha;
      const low = band.type === 'LSQ';
      const p = A + 1, m = A - 1;
      const x = p - m * c, y = p + m * c;
      b0 = A * ((low ? x : y) + t);
      b1 = low ? 2 * A * (m - p * c) : -2 * A * (m + p * c);
      b2 = A * ((low ? x : y) - t);
      a0 = (low ? y : x) + t;
      a1 = low ? -2 * (m + p * c) : 2 * (m - p * c);
      a2 = (low ? y : x) - t;
    }
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }

  function biquadMagnitudeDb({ b0, b1, b2, a1, a2 }, freqHz, sampleRate) {
    if (!(sampleRate > 0) || !Number.isFinite(freqHz)) return 0;
    const phi = Math.sin(Math.PI * freqHz / sampleRate) ** 2;
    const power = (x, y, z) => Math.max(1e-24, (x + y + z) ** 2 -
      4 * (x * y + 4 * x * z + y * z) * phi + 16 * x * z * phi * phi);
    return 10 * Math.log10(power(b0, b1, b2) / power(1, a1, a2));
  }

  const DEFAULT_RESPONSE_FREQS = Object.freeze(Array.from({ length: 61 }, (_, i) => 20 * 1000 ** (i / 60)));
  function sampleFrequencyResponse(preset, sampleRate = 48000, freqs = DEFAULT_RESPONSE_FREQS) {
    const coeffs = preset.bands.map(b => computeBiquadCoeffs(b, sampleRate));
    return freqs.map(f => coeffs.reduce((db, c) => db + biquadMagnitudeDb(c, f, sampleRate), preset.preamp ?? 0));
  }

  function computeHeadroomAnalysis(preset, sampleRate = 48000) {
    const maxBoostDb = Math.max(0, ...sampleFrequencyResponse({ ...preset, preamp: 0 }, sampleRate));
    const recommendedPreampDb = clamp(Math.round(-maxBoostDb * 10) / 10, -24, 0);
    const clippingRiskDb = Math.max(0, maxBoostDb + (preset.preamp ?? 0));
    return { maxBoostDb, recommendedPreampDb, clippingRiskDb, hasClippingRisk: clippingRiskDb > 0.2 };
  }

  function resolveEffectivePeq(config, activeDeviceName, isExclusive = false, isBitPerfect = false) {
    const settings = normalizePeqConfig(config);
    const key = deviceName(activeDeviceName);
    const fromDeviceMemory = Object.hasOwn(settings.devicePresets, key);
    const resolvedPresetId = fromDeviceMemory ? settings.devicePresets[key] : settings.activePresetId;
    const preset = settings.presets.find(p => p.id === resolvedPresetId) || BUILTIN_PRESETS[resolvedPresetId];
    const bypassed = settings.enabled && settings.bypassBitPerfect && (isExclusive || isBitPerfect);
    const active = settings.enabled && !bypassed;
    return {
      active, bypassed, preset, resolvedPresetId, fromDeviceMemory,
      preampLinear: active ? 10 ** (preset.preamp / 20) : 1,
      activeBands: active ? preset.bands.filter(b => b.enabled) : []
    };
  }

  return {
    BUILTIN_PRESETS, DEFAULT_PEQ_CONFIG, deviceName, DEFAULT_RESPONSE_FREQS, normalizePeqBand, normalizePeqPreset, normalizePeqConfig,
    parseAutoEqText, exportAutoEqText, computeBiquadCoeffs, biquadMagnitudeDb,
    sampleFrequencyResponse, computeHeadroomAnalysis, resolveEffectivePeq
  };
});
