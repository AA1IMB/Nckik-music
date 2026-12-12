'use strict';

const { SOURCE_LABELS, QUALITY_TO_ACCOUNT, assertProviderContract, legacyErrorCode } = require('./contract');
const { textField, durationSeconds, isRecord, normalizeFallbackCandidates, excludedFallbackSources } = require('../core/playlist-codec');
const { rankFallbackCandidates, trialInfo } = require('../core/queue');
const {
  cleanBilibiliLyricQuery, isBilibiliDurationAutoEligible, scoreBilibiliLyricCandidate, parseLRC, parseYRC
} = require('../core/lyrics');

const LEGACY_QUALITIES = new Set(['standard', 'higher', 'exhigh', 'lossless', 'hires']);
const LYRIC_MATCH_LABELS = { netease: '网易云', qqapp: 'QQ 音乐', kugou: '酷狗' };
const BIL_LYRIC_SOURCES = ['netease', 'qqapp'];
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
  const lossless = !!(stream.lossless || raw.lossless);
  const bitrate = stream.bitrate ?? raw.br ?? raw.bitrate ?? (source === 'netease' ? 0
    : lossless ? (source === 'qqapp' ? 900000 : 0) : (raw.quality === '320k' ? 320000 : 128000));
  const level = stream.level || raw.level || (source === 'netease' ? quality
    : lossless ? 'lossless' : (bitrate >= 300000 ? 'exhigh' : 'standard'));
  const requested = raw.requested || quality;
  const downgraded = !!(stream.downgraded || raw.downgraded)
    || (requested === 'hires' && QUALITY_TO_ACCOUNT[level] !== 'hires')
    || (source === 'kugou' && ((requested === 'lossless' && !lossless)
      || ((requested === 'exhigh' || requested === 'higher') && level === 'standard')));
  return {
    codec: stream.codec || raw.codec || (lossless ? 'FLAC' : 'MP3'),
    bitrate, lossless, level, requested, downgraded, ...trial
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

  async function addTrackToAccountPlaylist(sourceId, playlist, track, isCurrent = () => true) {
    const provider = byId.get(sourceId);
    const failure = (code, message) => ({ ok: false, error: { code, message } });
    if (!provider?.addTrackToPlaylist || !isRecord(playlist) || (playlist.source && playlist.source !== sourceId)
        || !isRecord(track)) return failure('E_BAD_ARGS', '歌单或音源无效');
    const id = textField(track.path || track.id);
    if (!id.trim() || id.length > 32768 || /[\x00-\x1f]/.test(id)) return failure('E_BAD_ARGS', '曲目标识无效');
    let target = provider.parseKey(id);
    const match = !target;
    try {
      if (match) {
        if (id.startsWith(provider.prefix)) return failure('E_BAD_ARGS', '曲目标识无效');
        const title = textField(track.title).trim().slice(0, 120);
        const artist = textField(track.artist).trim().slice(0, 80);
        const query = [title, artist === '未知艺人' ? '' : artist].filter(Boolean).join(' ');
        const miss = () => failure('E_NO_MATCH', `在${provider.label}未找到匹配曲目，可改添加到本地歌单`);
        if (!title || title === '未知曲目') return miss();
        const { items } = await withTimeout(
          () => provider.search(query, { page: 1, limit: 6, purpose: 'fallback' }), defaultTimeoutMs);
        const candidates = items.filter(row => provider.matchKey(row.key))
          .map(row => ({ ...row, id: row.key, path: row.key }));
        const [best] = rankFallbackCandidates(normalizeFallbackCandidates(candidates),
          { id, title, artist, duration: durationSeconds(track.duration) });
        if (!best || best.score < 45) return miss();
        target = provider.parseKey(best.targetId);
      }
      if (!isCurrent()) return failure('E_ACCOUNT_CHANGED', '账号已切换，请重新选择歌单');
      const result = await provider.addTrackToPlaylist(playlist, target.id);
      const message = match && !result.duplicate ? `已自动匹配并添加到「${playlist.name}」` : result.message;
      return { ok: true, message };
    } catch (err) {
      return failure(err.code || 'E_UPSTREAM', err.message || '添加失败，请稍后重试');
    }
  }

  async function searchLyrics(arg, { sources } = {}) {
    const title = textField(arg?.title).trim();
    const artist = textField(arg?.artist).trim().replace(/^未知艺人$/, '');
    const cleanQuery = typeof arg?.cleanQuery === 'string' ? arg.cleanQuery.trim() : null;
    const parsed = arg?.source === 'bilibili' && cleanQuery === null ? cleanBilibiliLyricQuery(title, artist) : null;
    const query = cleanQuery ?? parsed?.query ?? [title, artist].filter(Boolean).join(' ');
    if (!query) return { ok: true, items: [] };
    const options = { page: 1, limit: 6, purpose: 'lyrics' };
    const selected = list().filter(provider => (!sources || sources.includes(provider.id))
      && (arg?.source !== 'bilibili' || BIL_LYRIC_SOURCES.includes(provider.id))
      && provider.capabilities.lyrics && provider.capabilities.search && provider.canSearch?.(options) !== false);
    const results = await Promise.allSettled(selected.map(provider => withTimeout(
      () => provider.search(query, options), defaultTimeoutMs
    )));
    const candidates = [];
    const seen = new Set();
    const normTitle = lyricMatchKey(title);
    const normArtist = lyricMatchKey(artist);
    const seconds = durationSeconds(arg?.duration);
    for (const [index, result] of results.entries()) {
      if (result.status !== 'fulfilled') continue;
      const provider = selected[index];
      for (const track of Array.isArray(result.value?.items) ? result.value.items : []) {
        const key = track?.key;
        if (!provider.matchKey(key) || seen.has(key)) continue;
        seen.add(key);
        const item = {
          source: provider.id, sourceLabel: LYRIC_MATCH_LABELS[provider.id] || provider.label, key,
          title: textField(track.title), artist: textField(track.artist), album: textField(track.album),
          duration: durationSeconds(track.duration)
        };
        const score = parsed ? scoreBilibiliLyricCandidate(item, parsed, seconds).score
          : lyricScore(item, normTitle, normArtist, seconds);
        candidates.push({ item, score });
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
      const { text, yrc, tr, source } = await provider.getLyric(provider.parseKey(key).id);
      return { ok: true, text, yrc: yrc || '', tr, source };
    } catch (err) {
      return { ok: false, error: { code: legacyErrorCode(err, 'E_LYRIC_FETCH'), message: err?.message || String(err) } };
    }
  }

  async function matchBilibiliLyric(arg, { sources = BIL_LYRIC_SOURCES, timeoutMs = 8000 } = {}) {
    const rawDuration = arg?.duration;
    const duration = durationSeconds(typeof rawDuration === 'number' ? rawDuration : textField(rawDuration));
    const parsed = cleanBilibiliLyricQuery(textField(arg?.title), textField(arg?.artist));
    if (!isBilibiliDurationAutoEligible(duration) || !parsed.query) {
      return { ok: true, matched: false, reason: 'skip' };
    }
    const options = { page: 1, limit: 8, purpose: 'lyrics' };
    for (const id of BIL_LYRIC_SOURCES) {
      if (!sources.includes(id)) continue;
      const provider = get(id);
      try {
        if (!provider?.capabilities.search || !provider.capabilities.lyrics || provider.canSearch?.(options) === false) continue;
        const { items } = await withTimeout(() => provider.search(parsed.query, options), timeoutMs);
        const candidates = items.filter(item => provider.matchKey(item.key))
          .map(item => ({ item, ...scoreBilibiliLyricCandidate(item, parsed, duration) }))
          .filter(candidate => candidate.confident).sort((a, b) => b.score - a.score);
        const keys = new Set();
        for (const { item: { key, title, artist, duration } } of candidates) {
          if (keys.has(key)) continue;
          if (keys.size >= 2) break;
          keys.add(key);
          try {
            const res = await withTimeout(() => fetchLyricCandidate(key, { sources: [id] }), timeoutMs);
            if (!res.ok) continue;
            const text = textField(res.text);
            const yrc = id === 'netease' ? textField(res.yrc) : '';
            if (!parseLRC(text).length && !parseYRC(yrc).length) continue;
            const providerLabel = LYRIC_MATCH_LABELS[id];
            return { ok: true, matched: true, key, text, yrc, tr: textField(res.tr),
              source: providerLabel + ' · 自动匹配', providerLabel, title, artist, duration };
          } catch { /* 候选超时或解析失败时继续尝试。 */ }
        }
      } catch { /* 单个音源不可用时继续尝试。 */ }
    }
    return { ok: true, matched: false, reason: 'no-match' };
  }

  providers.forEach(register);
  return { register, get, list, matchKey, registerQualityProvider, resolveQuality, resolveStream, searchFallback,
    addTrackToAccountPlaylist, searchLyrics, fetchLyricCandidate, matchBilibiliLyric };
}

module.exports = { createSourceRegistry };
