(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.NckikCore = root.NckikCore || {};
  root.NckikCore.deviceProfiles = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const record = v => v && typeof v === 'object' && !Array.isArray(v);
  const clean = s => typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim()
    .slice(0, 120).replace(/[\ud800-\udbff]$/, '').trim() : '';
  const normalizeDeviceKey = k => clean(typeof k === 'string' ? k.toLowerCase().replace(/\s+/g, ' ') : '');
  const volume = n => Math.max(0, Math.min(1, n));
  const entries = raw => record(raw) ? Object.entries(raw) : [];

  function collect(sources, legacy) {
    const result = new Map();
    for (const source of sources) for (const [key, p] of entries(source)) {
      const k = normalizeDeviceKey(key);
      if (!k || !record(p)) continue;
      const updatedAt = Number.isFinite(p.updatedAt) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(p.updatedAt))) : 0;
      if (result.get(k)?.updatedAt > updatedAt) continue;
      const profile = { updatedAt };
      if (Number.isFinite(p.volume)) profile.volume = volume(p.volume);
      if (clean(p.peqPresetId)) profile.peqPresetId = clean(p.peqPresetId);
      if (['inherit', 'off', 'track', 'album'].includes(p.replayGain)) profile.replayGain = p.replayGain;
      if (['inherit', 'on', 'off'].includes(p.exclusive)) profile.exclusive = p.exclusive;
      result.set(k, profile);
    }
    for (const [key, value] of entries(legacy)) {
      const k = normalizeDeviceKey(key), preset = clean(value);
      if (!k || !preset) continue;
      const profile = result.get(k) || { updatedAt: 0 };
      if (!profile.peqPresetId) profile.peqPresetId = preset;
      result.set(k, profile);
    }
    return Object.fromEntries([...result].sort(([a, x], [b, y]) =>
      y.updatedAt - x.updatedAt || (a < b ? -1 : a > b ? 1 : 0)).slice(0, 48));
  }

  const normalizeDeviceProfiles = (raw, legacyPeqDevicePresets) => collect([raw], legacyPeqDevicePresets);
  const mergeDeviceProfiles = (base, incoming) => collect([base, incoming]);

  function resolveDeviceVolume({ profile, currentVolume, deviceKind, safeCapEnabled, safeCapMax }) {
    if (Number.isFinite(profile?.volume)) return volume(profile.volume);
    const current = Number.isFinite(currentVolume) ? volume(currentVolume) : 0;
    if (safeCapEnabled === true && ['usb', 'wired', 'bluetooth'].includes(deviceKind))
      return Math.min(current, Number.isFinite(safeCapMax) ? volume(safeCapMax) : 0.45);
    return current;
  }

  return { normalizeDeviceKey, normalizeDeviceProfiles, mergeDeviceProfiles, resolveDeviceVolume };
});
