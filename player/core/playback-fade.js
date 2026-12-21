(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.NckikCore = root.NckikCore || {};
  root.NckikCore.playbackFade = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const clamp = (v, max) => Math.min(max, Math.max(0, v));
  function normalizeFadeSettings(raw) {
    return {
      crossfadeSec: Number.isFinite(raw?.crossfadeSec) ? Math.round(clamp(raw.crossfadeSec, 12) * 10) / 10 : 0,
      fadeOnPause: raw?.fadeOnPause !== false,
      crossfadeSameAlbumGapless: raw?.crossfadeSameAlbumGapless !== false
    };
  }

  function resolveTransitionPlan({ currentTrack, nextTrack, settings, isBitPerfect, gaplessEnabled,
    isManualSkip, maxCrossfadeSec = 12 }) {
    const s = normalizeFadeSettings(settings);
    const plan = (mode, reason, fadeOutMs = 0, fadeInMs = 0, crossfadeMs = 0) =>
      ({ mode, reason, fadeOutMs, fadeInMs, crossfadeMs });
    if (isBitPerfect) return plan('bypass', 'bit-perfect');
    const album = t => typeof t?.album === 'string' ? t.album.trim() : '';
    if (!isManualSkip && gaplessEnabled && s.crossfadeSameAlbumGapless &&
        album(currentTrack) && album(currentTrack) === album(nextTrack)) return plan('gapless', 'same-album');
    if (isManualSkip && s.fadeOnPause) return plan('micro-fade', 'manual-skip', 110, 90);
    const ms = Math.round(clamp(maxCrossfadeSec, s.crossfadeSec) * 1000);
    if (!isManualSkip && ms > 0) return plan('crossfade', 'natural', ms, ms, ms);
    return plan('none', 'disabled');
  }

  function equalPowerGains(progress) {
    const angle = clamp(progress, 1) * Math.PI / 2;
    return { outGain: Math.cos(angle), inGain: Math.sin(angle) };
  }

  function sleepFadeGain(remainingSec, fadeWindowSec = 15) {
    if (remainingSec <= 0) return 0;
    if (remainingSec >= fadeWindowSec) return 1;
    return Math.sin(remainingSec / fadeWindowSec * Math.PI / 2);
  }

  return { normalizeFadeSettings, resolveTransitionPlan, equalPowerGains, sleepFadeGain };
});
