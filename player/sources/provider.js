'use strict';

const {
  SOURCE_LABELS, SOURCE_PREFIXES, QUALITY_TO_ACCOUNT, ACCOUNT_TO_QUALITY,
  normalizeSourceError
} = require('./contract');
const { trialInfo } = require('../core/queue');

const KEY_FORMATS = {
  netease: /^ne:([1-9]\d*)$/,
  bilibili: /^bil:(BV[0-9A-Za-z]{10})(?::(\d+))?$/,
  qqapp: /^qq:([0-9A-Za-z]{8,24})$/,
  kugou: /^kg:([0-9A-Fa-f]{32})$/
};
const QUALITY_RANK = { standard: 0, high: 1, lossless: 2, hires: 3 };

function sourceKey(source, key) {
  const match = KEY_FORMATS[source].exec(String(key || ''));
  if (!match) return null;
  const id = source === 'kugou' ? match[1].toUpperCase() : match[1];
  return { source, key, id, ...(source === 'bilibili' ? { cid: Number(match[2]) || 0 } : {}) };
}

function createProvider(id, capabilities, methods) {
  const provider = {
    id, label: SOURCE_LABELS[id], prefix: SOURCE_PREFIXES[id],
    capabilities: Object.freeze({
      search: true, playlists: true, playlistTracks: true, stream: true,
      quality: true, lyrics: true, cover: true, ...capabilities
    }),
    matchKey: key => !!sourceKey(id, key),
    parseKey: key => sourceKey(id, key)
  };
  for (const [name, method] of Object.entries(methods)) {
    provider[name] = name === 'canSearch' ? method : async (...args) => {
      try { return await method(...args); }
      catch (err) { throw normalizeSourceError(id, err); }
    };
  }
  return provider;
}

function trackOf(source, raw) {
  const prefix = SOURCE_PREFIXES[source];
  const identifier = raw.path || raw.id || raw.netId || '';
  const key = String(identifier).startsWith(prefix) ? String(identifier) : prefix + identifier;
  return {
    ...(sourceKey(source, key) || { source, key, id: key.slice(prefix.length) }),
    title: String(raw.title || ''), artist: String(raw.artist || ''), album: String(raw.album || ''),
    duration: Number(raw.duration) || 0, coverUrl: String(raw.coverUrl || raw.cover || ''),
    ...(raw.albumMid == null ? {} : { albumMid: String(raw.albumMid) }),
    ...(raw.albumId == null ? {} : { albumId: String(raw.albumId) }),
    ...(raw.fee == null ? {} : { fee: raw.fee }),
    ...(raw.vip == null ? {} : { vip: raw.vip }),
    ...(raw.unavailable == null ? {} : { unavailable: raw.unavailable }),
    raw
  };
}

function playlistOf(source, raw) {
  return {
    source, id: String(raw.id), name: raw.name, count: raw.count,
    coverUrl: String(raw.coverUrl || raw.cover || ''),
    ...(raw.dirId == null ? {} : { dirId: raw.dirId }),
    raw
  };
}

function requestedQuality(opts) {
  return opts.legacyQuality || ACCOUNT_TO_QUALITY[opts.quality];
}

function streamOf(raw, opts, fields) {
  const { level, urls = [raw.url], bitrate = 0, tried = [], ...rest } = fields;
  const requested = opts.quality || QUALITY_TO_ACCOUNT[opts.legacyQuality];
  const quality = QUALITY_TO_ACCOUNT[level] || (level === 'hires' ? 'hires' : 'high');
  const trial = trialInfo(raw.trial || raw);
  return {
    raw, url: urls[0] || '', urls, headers: raw.headers, ext: raw.ext,
    quality, bitrate, bitrateKbps: bitrate / 1000, tried,
    lossless: !!raw.lossless, downgraded: !!raw.downgraded || QUALITY_RANK[quality] < QUALITY_RANK[requested],
    duration: trial.durationMs / 1000, trial, ...rest
  };
}

function authError(message) {
  return Object.assign(new Error(message), { code: 'E_AUTH_REQUIRED' });
}

/* 独立实例通过注入读取凭证，桌面传入已有的登录会话实例。 */
function sessionApi(source, overrides, deps, createApi, setCookie) {
  const api = overrides.api || createApi(deps);
  let lastCookie = '';
  return () => {
    if (!overrides.api) {
      const cookie = deps.getCredential(source)?.cookie || '';
      if (lastCookie !== cookie) {
        api[setCookie](cookie);
        lastCookie = cookie;
      }
    }
    return api;
  };
}

module.exports = { createProvider, trackOf, playlistOf, requestedQuality, streamOf, authError, sessionApi };
