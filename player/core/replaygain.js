(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.NckikCore = root.NckikCore || {};
    root.NckikCore.replaygain = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  const REPLAYGAIN_FIELDS = {
    replaygain_track_gain: 'tg', replaygain_track_peak: 'tp',
    replaygain_album_gain: 'ag', replaygain_album_peak: 'ap'
  };

  function parseReplayGain(meta) {
    function readValue(value, isPeak) {
      if (value && typeof value === 'object') value = isPeak ? value.ratio : value.dB;
      if (typeof value === 'string') {
        const number = value.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(dB)?$/i);
        value = number && !(isPeak && number[2]) ? Number(number[1]) : null;
      }
      return Number.isFinite(value) && (!isPeak || value > 0) ? value : null;
    }

    const rg = {};
    for (const [tag, key] of Object.entries(REPLAYGAIN_FIELDS)) {
      rg[key] = readValue(meta.common?.[tag], key[1] === 'p');
    }
    if (Object.values(rg).includes(null)) {
      for (const tags of Object.values(meta.native || {})) {
        for (const { id, value } of tags) {
          const tag = String(id).replace(/^TXXX[:/]/i, '').toLowerCase();
          const key = Object.hasOwn(REPLAYGAIN_FIELDS, tag) && REPLAYGAIN_FIELDS[tag];
          if (key && rg[key] === null) rg[key] = readValue(value, key[1] === 'p');
        }
      }
    }
    return Object.values(rg).some(value => value !== null) ? rg : null;
  }

  function computeRgGain(track, settings, { isExclusive, vol, muted }) {
    const mode = settings?.replayGain;
    const rg = track?.rg;
    const trackGain = rg?.trackGainDb ?? rg?.tg;
    const albumGain = rg?.albumGainDb ?? rg?.ag;
    const firstGain = mode === 'album' ? albumGain : trackGain;
    const fallbackGain = mode === 'album' ? trackGain : albumGain;
    const gainDb = Number.isFinite(firstGain) ? firstGain : fallbackGain;
    const enabled = (mode === 'track' || mode === 'album') && Number.isFinite(gainDb);
    const bypassed = !!(enabled && isExclusive && settings.rgBypassBitPerfect && vol >= 0.999 && !muted);
    if (!enabled || bypassed) return { active: false, gain: 1, db: 0, mode: 'off', bypassed };

    const validPeak = value => Number.isFinite(value) && value > 0;
    const trackPeak = rg.trackPeak ?? rg.tp;
    const albumPeak = rg.albumPeak ?? rg.ap;
    const firstPeak = mode === 'album' ? albumPeak : trackPeak;
    const peak = validPeak(firstPeak) ? firstPeak : (mode === 'album' ? trackPeak : albumPeak);
    const preamp = clamp(Number(settings.rgPreamp) || 0, -6, 6);
    const raw = Math.pow(10, (gainDb + preamp) / 20);
    const ceiling = validPeak(peak) ? 1 / peak : Infinity;
    const gain = isExclusive
      ? clamp(Math.min(raw, ceiling), 0.05, 4)
      : clamp(Math.min(raw, ceiling), 0.1, 1);
    return { active: true, gain, db: 20 * Math.log10(gain), mode, bypassed: false };
  }

  return {
    parseReplayGain, computeRgGain
  };
});
