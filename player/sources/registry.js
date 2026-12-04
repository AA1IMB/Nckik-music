'use strict';

const { SOURCE_LABELS, assertProviderContract, legacyErrorCode } = require('./contract');
const { textField, durationSeconds, isRecord, normalizeFallbackCandidates, excludedFallbackSources } = require('../core/playlist-codec');
const { rankFallbackCandidates, trialInfo } = require('../core/queue');

const LEGACY_QUALITIES = new Set(['standard', 'higher', 'exhigh', 'lossless']);
const LYRIC_MATCH_LABELS = { netease: '网易云', qqapp: 'QQ 音乐', kugou: '酷狗' };
const qualityOf = quality => {
  const value = String(quality || '').toLowerCase();
  return LEGACY_QUALITIES.has(value) ? value : 'exhigh';
};
const lyricMatchKey = value => textField(value).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 3;
  return a.includes(b) || b.includes(a) ? 2 : 0;
}

function lyricScore(item, title, artist, duration) {
  const candidateTitle = lyricMatchKey(item.title);
  const candidateArtist = lyricMatchKey(item.artist);
  const titleScore = similarity(title, candidateTitle) * 4;
  const queryScore = title && (candidateTitle + candidateArtist).includes(title) ? 6 : 0;
  const gap = duration && item.duration ? Math.abs(duration - item.duration) : Infinity;
  return Math.max(titleScore, queryScore) + similarity(artist, candidateArtist) * 2 + (gap <= 5 ? 6 - gap : 0);
}

function withTimeout(search, delay) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('跨源搜索超时')), delay);
  });
  return Promise.race([Promise.resolve().then(search), timeout]).finally(() => clearTimeout(timer));
}

function legacyQualityResult(source, quality, stream) {
  const raw = stream.raw || stream;
  const trial = stream.trial || trialInfo(raw);
  const lossless = !!raw.lossless;
  if (source === 'netease') {
    return {
      codec: raw.codec || 'MP3', bitrate: raw.br || raw.bitrate || 0, lossless,
      level: raw.level || quality, requested: raw.requested || quality, downgraded: !!raw.downgraded, ...trial
    };
  }
  const bitrate = raw.bitrate || (lossless && source === 'qqapp' ? 900000 : (raw.quality === '320k' ? 320000 : 128000));
  if (source === 'qqapp') {
    return {
      codec: raw.codec || (lossless ? 'FLAC' : 'MP3'), bitrate, lossless,
      level: raw.level || (lossless ? 'lossless' : (raw.quality === '320k' ? 'exhigh' : 'standard')),
      requested: raw.requested || quality, downgraded: !!raw.downgraded, ...trial
    };
  }
  const level = bitrate >= 300000 ? 'exhigh' : 'standard';
  return {
    codec: raw.codec || 'MP3', bitrate, lossless, level, requested: quality,
    downgraded: quality === 'lossless' || ((quality === 'exhigh' || quality === 'higher') && level === 'standard'), ...trial
  };
}

function createSourceRegistry({ providers = [], defaultTimeoutMs = 12_000 } = {}) {
  const byId = new Map();
  const qualityProviders = new Map();
  const get = idOrAlias => {
    const alias = String(idOrAlias || '').replace(/:$/, '').toLowerCase();
    return byId.get(alias) || [...byId.values()].find(provider => provider.prefix === alias + ':');
  };
  const list = () => [...byId.values()];
  const matchKey = key => list().find(provider => provider.matchKey(key));

  function register(provider) {
    assertProviderContract(provider);
    byId.set(provider.id, provider);
    return provider;
  }

  function registerQualityProvider(def) {
    if (!def?.id || typeof def.match !== 'function' || typeof def.resolve !== 'function') return;
    qualityProviders.set(def.id, {
      id: def.id, name: def.name, match: key => def.match(key),
      resolve: (key, quality) => def.resolve(key, quality)
    });
  }

  async function resolveStream(keyOrSource, id, opts) {
    const provider = matchKey(keyOrSource);
    if (provider) {
      const parsed = provider.parseKey(keyOrSource);
      const options = opts || id;
      return provider.resolveStream(parsed.id, { ...options, cid: options?.cid ?? parsed.cid });
    }
    const source = get(keyOrSource);
    if (!source) throw Object.assign(new Error('未知的音源曲目'), { code: 'E_BAD_KEY' });
    return source.resolveStream(id, opts);
  }

  /* 桌面传入缓存入口，纯 Node 调用可直接解析。 */
  async function resolveQuality(key, quality, { resolve = resolveStream } = {}) {
    const input = String(key || '').trim();
    const requested = qualityOf(quality);
    const def = [...qualityProviders.values()].find(entry => entry.match(input));
    if (!def) return { ok: true, supported: false, requested };
    try {
      const result = await def.resolve(input, requested, resolve);
      return { ...result, ok: true, supported: true };
    } catch (err) {
      return {
        ok: false, supported: true, source: def.id, sourceName: def.name,
        error: {
          code: String(legacyErrorCode(err, 'E_QUALITY')),
          message: String(err?.message || '音质解析失败')
        }
      };
    }
  }

  for (const id of ['netease', 'qqapp', 'kugou']) {
    const name = SOURCE_LABELS[id];
    const match = key => {
      const provider = get(id);
      return provider?.capabilities.quality
        && (id === 'netease' ? key.startsWith(provider.prefix) : provider.matchKey(key));
    };
    qualityProviders.set(id, {
      id, name, match,
      async resolve(key, quality, resolve) {
        const provider = get(id);
        const songId = provider.parseKey(key)?.id ?? key.slice(provider.prefix.length);
        const stream = await resolve(id, songId, { legacyQuality: quality, requireCredential: true });
        return { ok: true, source: id, sourceName: name, ...legacyQualityResult(id, quality, stream) };
      }
    });
  }

  async function searchFallback(arg, opts = {}) {
    const orig = isRecord(arg) ? arg : {};
    const query = typeof orig.query === 'string' ? orig.query.trim() : '';
    const title = typeof orig.title === 'string' ? orig.title.trim() : '';
    const artist = typeof orig.artist === 'string' ? orig.artist.trim() : '';
    const q = (query || [title, artist === '未知艺人' ? '' : artist].filter(Boolean).join(' ')).slice(0, 240);
    if (!q) return { ok: true, items: [] };

    const excluded = excludedFallbackSources(orig);
    const options = { page: 1, limit: 6, purpose: 'fallback' };
    const searches = list().filter(provider => provider.capabilities.search
      && !excluded.has(provider.id) && !excluded.has(provider.prefix.slice(0, -1))
      && provider.canSearch?.(options) !== false);
    const results = await Promise.allSettled(searches.map(provider => withTimeout(
      () => provider.search(q, options), opts.timeoutBySource?.[provider.id] ?? opts.timeoutMs ?? defaultTimeoutMs
    )));
    const available = results.filter(result => result.status === 'fulfilled');
    if (!available.length && searches.length) {
      return { ok: false, items: [], error: { message: '可用音源搜索失败，请稍后重试' } };
    }
    const rows = available.flatMap(result => result.value.items.map(({ raw, key, ...track }) => ({ ...track, path: key, ...raw })));
    return { ok: true, items: rankFallbackCandidates(normalizeFallbackCandidates(rows), orig) };
  }

  async function searchLyrics(arg, { sources } = {}) {
    const title = textField(arg?.title).trim();
    const artist = textField(arg?.artist).trim().replace(/^未知艺人$/, '');
    const query = [title, artist].filter(Boolean).join(' ');
    if (!query) return { ok: true, items: [] };
    const options = { page: 1, limit: 6, purpose: 'lyrics' };
    const selected = list().filter(provider => (!sources || sources.includes(provider.id))
      && provider.capabilities.lyrics && provider.capabilities.search && provider.canSearch?.(options) !== false);
    const results = await Promise.allSettled(selected.map(async provider => provider.search(query, options)));
    const candidates = [];
    const seen = new Set();
    const normTitle = lyricMatchKey(title);
    const normArtist = lyricMatchKey(artist);
    const seconds = durationSeconds(arg?.duration);
    for (const [index, result] of results.entries()) {
      if (result.status !== 'fulfilled') continue;
      const provider = selected[index];
      for (const track of result.value.items) {
        const { key } = track;
        if (!provider.matchKey(key) || seen.has(key)) continue;
        seen.add(key);
        const item = {
          source: provider.id, sourceLabel: LYRIC_MATCH_LABELS[provider.id] || provider.label, key,
          title: textField(track.title), artist: textField(track.artist), album: textField(track.album),
          duration: durationSeconds(track.duration)
        };
        candidates.push({ item, score: lyricScore(item, normTitle, normArtist, seconds) });
      }
    }
    const items = candidates.sort((a, b) => b.score - a.score).slice(0, 6).map(candidate => candidate.item);
    const primary = results[selected.findIndex(provider => provider.id === 'netease')];
    const failed = primary?.status === 'rejected' ? primary : results.every(r => r.status === 'rejected') && results[0];
    if (!items.length && failed) {
      return {
        ok: false,
        error: { code: legacyErrorCode(failed.reason, 'E_LYRIC_SEARCH'), message: failed.reason?.message || String(failed.reason) }
      };
    }
    return { ok: true, items };
  }

  async function fetchLyricCandidate(value, { sources } = {}) {
    const key = textField(value);
    const provider = matchKey(key);
    if (!provider?.capabilities.lyrics || (sources && !sources.includes(provider.id))) {
      return { ok: false, error: { code: 'E_LYRIC_KEY', message: '无效的歌词候选' } };
    }
    try {
      const { text, tr, source } = await provider.getLyric(provider.parseKey(key).id);
      return { ok: true, text, tr, source };
    } catch (err) {
      return { ok: false, error: { code: legacyErrorCode(err, 'E_LYRIC_FETCH'), message: err?.message || String(err) } };
    }
  }

  providers.forEach(register);
  return { register, get, list, matchKey, registerQualityProvider, resolveQuality, resolveStream, searchFallback, searchLyrics, fetchLyricCandidate };
}

module.exports = { createSourceRegistry };
