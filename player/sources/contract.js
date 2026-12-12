'use strict';

const { createHash } = require('node:crypto');

const SOURCE_IDS = Object.freeze(['netease', 'bilibili', 'qqapp', 'kugou']);
const SOURCE_LABELS = Object.freeze({ netease: '网易云', bilibili: '哔哩哔哩', qqapp: 'QQ 音乐', kugou: '酷狗' });
const SOURCE_PREFIXES = Object.freeze({ netease: 'ne:', bilibili: 'bil:', qqapp: 'qq:', kugou: 'kg:' });

const QUALITY_TO_ACCOUNT = Object.freeze({
  standard: 'standard', higher: 'high', exhigh: 'high', lossless: 'lossless',
  hires: 'hires', jyeffect: 'hires', sky: 'hires', jymaster: 'hires'
});
const ACCOUNT_TO_QUALITY = Object.freeze({ standard: 'standard', high: 'exhigh', lossless: 'lossless', hires: 'hires' });

const ACCOUNT_CODES = new Set([
  'E_AUTH_REQUIRED', 'E_LOGIN_TIMEOUT', 'E_QR_EXPIRED', 'E_LOGIN_DENIED', 'E_RISK_CONTROL',
  'E_RATE_LIMITED', 'E_ACCOUNT_LIMIT', 'E_NO_COPYRIGHT', 'E_QUALITY_UNAVAILABLE',
  'E_UPSTREAM_UNAVAILABLE', 'E_CIPHER_UNAVAILABLE', 'E_STORAGE_FAILED', 'E_CANCELLED', 'E_NOT_IMPLEMENTED'
]);
const LEGACY_CODES = {
  NE_LOGIN_REQUIRED: 'E_AUTH_REQUIRED', 'NE_API_301': 'E_AUTH_REQUIRED', 'NE_API_-462': 'E_AUTH_REQUIRED',
  NE_QR_EXPIRED: 'E_QR_EXPIRED', NE_QR_GONE: 'E_QR_EXPIRED', NE_429: 'E_RATE_LIMITED',
  'NE_API_-460': 'E_RISK_CONTROL', BIL_403: 'E_RISK_CONTROL', BIL_NOT_LOGIN: 'E_AUTH_REQUIRED',
  BIL_NO_MID: 'E_AUTH_REQUIRED', BIL_AUTH_NO_IDENTITY: 'E_AUTH_REQUIRED',
  BIL_NO_AUDIO: 'E_NO_COPYRIGHT', BIL_NO_PAGE: 'E_QUALITY_UNAVAILABLE'
};

class SourceError extends Error {
  constructor(source, code, message, { legacyCode, hint, retryAfterMs, cause } = {}) {
    super(message, { cause });
    this.name = 'SourceError';
    this.source = source;
    this.code = code;
    this.legacyCode = legacyCode;
    this.hint = hint;
    this.retryAfterMs = retryAfterMs;
  }

  toPayload() {
    const { source, code, message, legacyCode, hint, retryAfterMs } = this;
    return {
      source, code, message,
      ...(legacyCode == null ? {} : { legacyCode }),
      ...(hint ? { hint } : {}),
      ...(retryAfterMs == null ? {} : { retryAfterMs })
    };
  }
}

function normalizeSourceError(source, err) {
  if (err instanceof SourceError) return err;
  const legacyCode = err?.code;
  const message = String(err?.message || err || '请求失败，请稍后重试');
  const status = Number(err?.httpStatus ?? err?.status ?? err?.response?.status ?? legacyCode);
  const upstreamCode = Number(err?.upstreamCode ?? err?.code2);
  const httpMessage = legacyCode === 'E_UPSTREAM_HTTP' || /_COVER_HTTP$/.test(legacyCode);
  const hasStatus = value => status === value || upstreamCode === value
    || (httpMessage && new RegExp('\\b' + value + '\\b').test(message));
  let code;
  if (ACCOUNT_CODES.has(legacyCode)) code = legacyCode;
  else if (Object.hasOwn(LEGACY_CODES, legacyCode)) code = LEGACY_CODES[legacyCode];
  else if (hasStatus(429) || /限流|频繁|too many requests|rate.?limit/i.test(message)) code = 'E_RATE_LIMITED';
  else if (hasStatus(412) || upstreamCode === -352 || /风控|安全验证|验证码|captcha|risk.?control/i.test(message)) code = 'E_RISK_CONTROL';
  else if (hasStatus(401) || hasStatus(403) || upstreamCode === -101 || /未登录|登录已?失效|登录已?过期|(?:需要|要求|请|后才能).{0,4}登录|登录后|unauthori[sz]ed|login required/i.test(message)) code = 'E_AUTH_REQUIRED';
  else if ((status >= 500 && status <= 599) || /timeout|timed out|超时/i.test(message)) code = 'E_UPSTREAM_UNAVAILABLE';
  else if (err?.copyrightDenied || legacyCode === 'NE_UNAVAILABLE' || /版权|已下架|付费|会员|\bvip\b/i.test(message)) code = 'E_NO_COPYRIGHT';
  else if (legacyCode === 'E_NO_STREAM' || /档位|quality unavailable/i.test(message)) code = 'E_QUALITY_UNAVAILABLE';
  else code = 'E_UPSTREAM_UNAVAILABLE';
  return new SourceError(source, code, message, {
    legacyCode, hint: err?.hint, retryAfterMs: err?.retryAfterMs, cause: err
  });
}

function legacyErrorCode(err, fallback) {
  return (err instanceof SourceError ? err.legacyCode : err?.code) || fallback;
}

function createDefaultDeps(overrides = {}) {
  const hash = algorithm => input => createHash(algorithm).update(String(input), 'utf8').digest('hex');
  return {
    fetch: (...args) => globalThis.fetch(...args),
    md5: hash('md5'),
    sha256: hash('sha256'),
    now: () => Date.now(),
    getCredential: () => null,
    getUpstreamConfig: () => null,
    ...overrides
  };
}

const CAPABILITY_METHODS = {
  search: 'search', playlists: 'getPlaylists', playlistTracks: 'getPlaylistTracks',
  stream: 'resolveStream', quality: 'resolveStream', lyrics: 'getLyric', cover: 'getCover',
  recommendations: 'getRecommendations', vip: 'getVip'
};

function assertProviderContract(provider) {
  if (!SOURCE_IDS.includes(provider?.id) || provider.prefix !== SOURCE_PREFIXES[provider.id]
      || typeof provider.label !== 'string' || !provider.label.trim()) {
    throw new TypeError('音源标识、名称或前缀不符合契约');
  }
  for (const method of ['matchKey', 'parseKey', 'search', 'getPlaylists', 'getPlaylistTracks', 'resolveStream']) {
    if (typeof provider[method] !== 'function') throw new TypeError(`音源 ${provider.id} 缺少 ${method}`);
  }
  for (const [capability, method] of Object.entries(CAPABILITY_METHODS)) {
    const enabled = provider.capabilities?.[capability];
    if (enabled === undefined && (capability === 'recommendations' || capability === 'vip')) continue;
    if (typeof enabled !== 'boolean' || (enabled && typeof provider[method] !== 'function')) {
      throw new TypeError(`音源 ${provider.id} 的 ${capability} 能力不符合契约`);
    }
  }
  return provider;
}

module.exports = {
  SOURCE_IDS, SOURCE_LABELS, SOURCE_PREFIXES, QUALITY_TO_ACCOUNT, ACCOUNT_TO_QUALITY,
  SourceError, normalizeSourceError, legacyErrorCode, createDefaultDeps, assertProviderContract
};
