(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.NckikCore = root.NckikCore || {};
  root.NckikCore.loudness = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const absolute = 10 ** ((-70 + 0.691) / 10);
  const normalizeTargetLufs = v => Number.isFinite(v) ? Math.max(-24, Math.min(-10, v)) : -18;

  function designKWeightingFilters(sampleRate) {
    if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 384000) throw RangeError('采样率无效');
    function stage(f, q, shelf) {
      const k = Math.tan(Math.PI * f / sampleRate), k2 = k * k, d = 1 + k / q + k2;
      const h = 10 ** (3.999843853973347 / 20), m = h ** 0.4996667741545416;
      return {
        b0: shelf ? (h + m * k / q + k2) / d : 1,
        b1: shelf ? 2 * (k2 - h) / d : -2,
        b2: shelf ? (h - m * k / q + k2) / d : 1,
        a1: 2 * (k2 - 1) / d, a2: (1 - k / q + k2) / d
      };
    }
    return [stage(1681.974450955533, 0.7071752369554196, true), stage(38.13547087602444, 0.5003270373238773, false)];
  }

  function biquad({ b0, b1, b2, a1, a2 }) {
    let s1 = 0, s2 = 0;
    return x => {
      const y = b0 * x + s1;
      s1 = b1 * x - a1 * y + s2;
      s2 = b2 * x - a2 * y;
      return y;
    };
  }

  // 汉明窗截断的 sinc，每相直流增益归一。第零相直接取原样本，第三相镜像第一相。
  const quarter = [
    -0.004943543324663, 0.013803063034349, -0.033324330054876, 0.071811327227205,
    -0.163362581116304, 0.899060898146966, 0.290335879851395, -0.105738568255454,
    0.049236887150793, -0.021901340288485, 0.008316270725821, -0.003293963096746
  ];
  const half = [
    -0.005555892479313, 0.015240669224847, -0.038412939337363, 0.084198597372779,
    -0.184239179733936, 0.628768744952986, 0.628768744952986, -0.184239179733936,
    0.084198597372779, -0.038412939337363, 0.015240669224847, -0.005555892479313
  ];
  function interpolate(history, x) {
    let a = 0, b = 0, c = 0;
    for (let i = 11; i >= 0; i--) {
      const v = history[i] = i ? history[i - 1] : x;
      a += v * quarter[i];
      b += v * half[i];
      c += v * quarter[11 - i];
    }
    return Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
  }

  function integrate(blocks) {
    if (!blocks.length) return null;
    const threshold = blocks.reduce((sum, z) => sum + z, 0) / blocks.length * 0.1;
    let sum = 0, count = 0;
    for (const z of blocks) if (z > threshold) { sum += z; count++; }
    return -0.691 + 10 * Math.log10(sum / count);
  }

  class LoudnessAnalyzer {
    constructor(sampleRate, channels) {
      const filters = designKWeightingFilters(sampleRate);
      if (!Number.isInteger(channels) || channels < 1) throw RangeError('声道数无效');
      this.states = Array.from({ length: channels }, (_, i) => ({
        weight: channels >= 6 && i === 3 ? 0 : i >= (channels === 4 ? 2 : 3) ? 1.41 : 1,
        pre: biquad(filters[0]), high: biquad(filters[1]), history: new Float64Array(12)
      }));
      this.hop = Math.max(1, Math.round(sampleRate * 0.1));
      this.parts = [0, 0, 0, 0];
      this.frames = this.samplePeak = this.truePeak = 0;
      this.blocks = [];
    }

    processInterleaved(samples, frameCount = samples.length / this.states.length) {
      if (!Number.isInteger(frameCount) || frameCount < 0 || frameCount * this.states.length > samples.length)
        throw RangeError('帧数无效');
      let pos = 0;
      for (let f = 0; f < frameCount; f++) {
        let energy = 0;
        for (const state of this.states) {
          const x = samples[pos++], y = state.high(state.pre(x));
          this.samplePeak = Math.max(this.samplePeak, Math.abs(x));
          this.truePeak = Math.max(this.truePeak, interpolate(state.history, x));
          energy += state.weight * y * y;
        }
        const part = Math.floor(this.frames / this.hop) % 4;
        if (this.frames % this.hop === 0) this.parts[part] = 0;
        this.parts[part] += energy;
        if (++this.frames % this.hop === 0 && this.frames >= 4 * this.hop) {
          const z = this.parts.reduce((s, v) => s + v) / (4 * this.hop);
          if (z > absolute) this.blocks.push(z);
        }
      }
    }

    finish(targetLufs = -18) {
      const blockEnergies = this.blocks.slice();
      if (this.frames && this.frames < 4 * this.hop) {
        const z = this.parts.reduce((s, v) => s + v) / this.frames;
        if (z > absolute) blockEnergies.push(z);
      }
      let truePeak = Math.max(this.samplePeak, this.truePeak);
      for (const state of this.states) {
        const tail = state.history.slice();
        for (let i = 0; i < 11; i++) truePeak = Math.max(truePeak, interpolate(tail, 0));
      }
      const integratedLufs = integrate(blockEnergies);
      return { integratedLufs, trackGainDb: integratedLufs === null ? null : normalizeTargetLufs(targetLufs) - integratedLufs,
        samplePeak: this.samplePeak, truePeak, blockEnergies };
    }
  }

  function computeAlbumLoudness(trackBlockLists, trackPeaks, targetLufs = -18) {
    const pool = [];
    for (const list of trackBlockLists) for (const z of list) if (Number.isFinite(z) && z > absolute) pool.push(z);
    const albumLufs = integrate(pool);
    return { albumLufs, albumGainDb: albumLufs === null ? null : normalizeTargetLufs(targetLufs) - albumLufs,
      albumPeak: trackPeaks.reduce((v, p) => Number.isFinite(p) ? Math.max(v, p) : v, 0) };
  }

  function formatReplayGainTags({ trackGainDb, truePeak, samplePeak, albumGainDb, albumPeak }) {
    const tags = {};
    for (const [scope, gain, peak] of [['Track', trackGainDb, truePeak ?? samplePeak], ['Album', albumGainDb, albumPeak]]) {
      if (Number.isFinite(gain)) tags['replaygain' + scope + 'Gain'] = gain.toFixed(2) + ' dB';
      if (Number.isFinite(peak) && peak > 0) {
        const text = peak.toFixed(6);
        if (text !== '0.000000') tags['replaygain' + scope + 'Peak'] = text;
      }
    }
    return tags;
  }

  return { designKWeightingFilters, LoudnessAnalyzer, computeAlbumLoudness, normalizeTargetLufs, formatReplayGainTags };
});
