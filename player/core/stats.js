(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.NckikCore = root.NckikCore || {};
    root.NckikCore.stats = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STATS_VERSION = 1;
  const VALID_PLAY_MIN_SEC = 30;
  const VALID_PLAY_MIN_RATIO = 0.5;
  const SHORT_TRACK_MIN_SEC = 5;
  const MAX_EVENTS = 50000;
  const BACKUP_MAX_EVENTS = 8000;
  const DUPLICATE_WINDOW_MS = 5000;
  const DAY_MS = 86_400_000;

  const SOURCES = Object.freeze(['local', 'netease', 'bilibili', 'qqapp', 'kugou', 'navidrome', 'webdav', 'lan']);
  const SOURCE_SET = new Set(SOURCES);
  const RANGES = Object.freeze(['7d', 'month', 'year', 'all']);
  const DEVICES = new Set(['windows', 'android', 'other']);
  const EVENT_ID_RE = /^[A-Za-z0-9_:-]{1,64}$/;
  const PATH_LIKE_RE = /[\\/]|^(?:[a-z]:|file:|content:)/i;
  const DATA_REF_RE = /^\s*data:|data(?::|%3a)image(?:\/|%2f)/i;
  const CTRL_RE = /[\x00-\x1f\x7f]/;
  const UNKNOWN_ARTIST = new Set(['', '未知艺人', '未知歌手', 'unknown', 'unknown artist']);
  const UNKNOWN_ALBUM = new Set(['', '未知专辑', 'unknown album']);

  const PREFIX_SOURCES = new Map([
    ['ne', 'netease'],
    ['bil', 'bilibili'],
    ['qq', 'qqapp'],
    ['kg', 'kugou'],
    ['nd', 'navidrome'],
    ['wd', 'webdav'],
    ['lan', 'lan'],
    ['local', 'local']
  ]);

  const SOURCE_ALIASES = new Map([
    ['local', 'local'],
    ['ne', 'netease'], ['netease', 'netease'],
    ['bil', 'bilibili'], ['bilibili', 'bilibili'],
    ['qq', 'qqapp'], ['qqapp', 'qqapp'], ['qqmusic', 'qqapp'],
    ['kg', 'kugou'], ['kugou', 'kugou'],
    ['nd', 'navidrome'], ['navidrome', 'navidrome'],
    ['wd', 'webdav'], ['webdav', 'webdav'],
    ['lan', 'lan']
  ]);

  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

  function cleanText(value, limit) {
    if (typeof value !== 'string') return '';
    if (DATA_REF_RE.test(value)) return '';
    return value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, limit);
  }

  function cleanTimestamp(value) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 && n <= 8.64e15 ? Math.trunc(n) : -1;
  }

  function round4(value) {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.round(value * 10000) / 10000;
  }

  // UTF-8 FNV-1a 32-bit 哈希，无环境依赖，与 Kotlin 端逐字节一致。
  function fnv1a32(input) {
    const text = String(input ?? '');
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      let cp = text.charCodeAt(i);
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          cp = ((cp - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
          i++;
        }
      }
      if (cp < 0x80) {
        hash = Math.imul(hash ^ cp, 0x01000193) >>> 0;
      } else if (cp < 0x800) {
        hash = Math.imul(hash ^ (0xc0 | (cp >> 6)), 0x01000193) >>> 0;
        hash = Math.imul(hash ^ (0x80 | (cp & 0x3f)), 0x01000193) >>> 0;
      } else if (cp < 0x10000) {
        hash = Math.imul(hash ^ (0xe0 | (cp >> 12)), 0x01000193) >>> 0;
        hash = Math.imul(hash ^ (0x80 | ((cp >> 6) & 0x3f)), 0x01000193) >>> 0;
        hash = Math.imul(hash ^ (0x80 | (cp & 0x3f)), 0x01000193) >>> 0;
      } else {
        hash = Math.imul(hash ^ (0xf0 | (cp >> 18)), 0x01000193) >>> 0;
        hash = Math.imul(hash ^ (0x80 | ((cp >> 12) & 0x3f)), 0x01000193) >>> 0;
        hash = Math.imul(hash ^ (0x80 | ((cp >> 6) & 0x3f)), 0x01000193) >>> 0;
        hash = Math.imul(hash ^ (0x80 | (cp & 0x3f)), 0x01000193) >>> 0;
      }
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function normalizeSource(source, trackKey = '') {
    const key = typeof trackKey === 'string' ? trackKey.trim() : '';
    const colon = key.indexOf(':');
    if (colon > 0) {
      const fromPrefix = PREFIX_SOURCES.get(key.slice(0, colon).toLowerCase());
      if (fromPrefix) return fromPrefix;
    }
    const alias = typeof source === 'string' ? SOURCE_ALIASES.get(source.trim().toLowerCase()) : undefined;
    return alias || 'local';
  }

  function isValidPlay(listenedSec, durationSec = 0) {
    const listened = Number(listenedSec);
    if (!Number.isFinite(listened) || listened < SHORT_TRACK_MIN_SEC) return false;
    const duration = Number(durationSec);
    if (Number.isFinite(duration) && duration > 0) {
      return listened >= VALID_PLAY_MIN_SEC || (listened / duration) >= VALID_PLAY_MIN_RATIO;
    }
    return listened >= VALID_PLAY_MIN_SEC;
  }

  function sanitizeTrackKey(rawKey, title, artist, album, durationSec, source) {
    const key = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!key || CTRL_RE.test(key) || DATA_REF_RE.test(key)) return '';
    // 禁止本机磁盘路径或带凭据/查询参数的原始私有 URL 写入统计日志。
    if (PATH_LIKE_RE.test(key) || /^https?:\/\//i.test(key)) {
      const prefix = source === 'webdav' ? 'wd' : source === 'navidrome' ? 'nd' : source === 'lan' ? 'lan' : 'local';
      const basis = [title.toLowerCase(), artist.toLowerCase(), album.toLowerCase(), String(durationSec)].join('|');
      return `${prefix}:anon_${fnv1a32(basis)}`;
    }
    if (key.length > 160) {
      const colon = key.indexOf(':');
      const prefix = colon > 0 && colon <= 8 ? key.slice(0, colon).toLowerCase() : source;
      return `${prefix}:h_${fnv1a32(key)}`;
    }
    return key;
  }

  function deterministicEventId(device, playedAt, trackKey) {
    return `${device}:${playedAt}:${fnv1a32(trackKey)}`;
  }

  function normalizeEvent(raw) {
    if (!isRecord(raw)) return null;
    const playedAt = cleanTimestamp(raw.playedAt);
    if (playedAt < 0) return null;
    const rawDur = Number(raw.durationSec);
    const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.min(86400, Math.round(rawDur)) : 0;
    const rawListened = Number(raw.listenedSec);
    if (!Number.isFinite(rawListened) || rawListened <= 0) return null;
    const cap = Math.max(durationSec > 0 ? durationSec * 3 : 86400, 86400);
    const listenedSec = Math.round(Math.min(rawListened, cap));
    if (!isValidPlay(listenedSec, durationSec)) return null;

    const title = cleanText(raw.title, 120) || '未知曲目';
    const artist = cleanText(raw.artist, 80);
    const album = cleanText(raw.album, 120);
    const rawKey = typeof raw.trackKey === 'string' ? raw.trackKey : (typeof raw.trackId === 'string' ? raw.trackId : '');
    const source = normalizeSource(raw.source, rawKey);
    const trackKey = sanitizeTrackKey(rawKey, title, artist, album, durationSec, source);
    if (!trackKey) return null;

    const rawDevice = typeof raw.device === 'string' ? raw.device.trim().toLowerCase() : 'other';
    const device = DEVICES.has(rawDevice) ? rawDevice : 'other';
    const hiRes = Boolean(raw.hiRes);
    const lossless = Boolean(raw.lossless || hiRes);
    const codec = cleanText(raw.codec, 16).toUpperCase();
    const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
    const id = EVENT_ID_RE.test(rawId) ? rawId : deterministicEventId(device, playedAt, trackKey);

    return {
      id,
      trackKey,
      title,
      artist,
      album,
      source,
      playedAt,
      listenedSec,
      durationSec,
      hiRes,
      lossless,
      codec,
      device
    };
  }

  function mergeDuplicatePair(a, b) {
    const earlier = a.playedAt <= b.playedAt ? a : b;
    const later = earlier === a ? b : a;
    const primary = a.listenedSec > b.listenedSec ? a : b.listenedSec > a.listenedSec ? b : earlier;
    return {
      id: earlier.id <= later.id ? earlier.id : later.id,
      trackKey: primary.trackKey,
      title: primary.title !== '未知曲目' ? primary.title : (later.title !== '未知曲目' ? later.title : earlier.title),
      artist: primary.artist || later.artist || earlier.artist,
      album: primary.album || later.album || earlier.album,
      source: primary.source,
      playedAt: earlier.playedAt,
      listenedSec: Math.max(a.listenedSec, b.listenedSec),
      durationSec: Math.max(a.durationSec, b.durationSec),
      hiRes: a.hiRes || b.hiRes,
      lossless: a.lossless || b.lossless,
      codec: primary.codec || later.codec || earlier.codec,
      device: primary.device
    };
  }

  function dedupeEvents(list, maxEvents = MAX_EVENTS) {
    if (!Array.isArray(list) || !list.length) return [];
    const byId = new Map();
    for (const raw of list) {
      const ev = normalizeEvent(raw);
      if (!ev) continue;
      const prev = byId.get(ev.id);
      byId.set(ev.id, prev ? mergeDuplicatePair(prev, ev) : ev);
    }
    // 旧记录沿用平台分组，新记录只合并来自同一安装的重复上报。
    const origins = new Map();
    for (const ev of byId.values()) {
      const prefix = /^(?:and|win)_[0-9a-f]{16}_/.exec(ev.id);
      if (prefix) origins.set(ev.id, prefix[0]);
    }
    const sorted = [...byId.values()].sort((a, b) => {
      if (a.device !== b.device) return a.device < b.device ? -1 : 1;
      const left = origins.get(a.id) || '', right = origins.get(b.id) || '';
      if (left !== right) return left < right ? -1 : 1;
      if (a.trackKey !== b.trackKey) return a.trackKey < b.trackKey ? -1 : 1;
      if (a.playedAt !== b.playedAt) return a.playedAt - b.playedAt;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const merged = [];
    for (const ev of sorted) {
      const last = merged.length ? merged[merged.length - 1] : null;
      if (last && last.device === ev.device && origins.get(last.id) === origins.get(ev.id) && last.trackKey === ev.trackKey
          && (ev.playedAt - last.playedAt) <= DUPLICATE_WINDOW_MS) {
        merged[merged.length - 1] = mergeDuplicatePair(last, ev);
      } else {
        merged.push(ev);
      }
    }
    merged.sort((a, b) => (b.playedAt - a.playedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const limit = Number.isInteger(maxEvents) && maxEvents > 0 ? maxEvents : MAX_EVENTS;
    return merged.slice(0, limit);
  }

  function normalizeStatsStore(raw, { maxEvents = MAX_EVENTS } = {}) {
    const data = isRecord(raw) ? raw : {};
    const events = dedupeEvents(data.events, maxEvents);
    const savedAt = cleanTimestamp(data.updatedAt);
    const latest = events.length ? events[0].playedAt : 0;
    return {
      version: STATS_VERSION,
      updatedAt: Math.max(savedAt > 0 ? savedAt : 0, latest),
      events
    };
  }

  function mergeStats(current, incoming, { maxEvents = MAX_EVENTS } = {}) {
    const left = normalizeStatsStore(current, { maxEvents });
    const right = normalizeStatsStore(incoming, { maxEvents });
    const events = dedupeEvents([...left.events, ...right.events], maxEvents);
    const latest = events.length ? events[0].playedAt : 0;
    return {
      version: STATS_VERSION,
      updatedAt: Math.max(left.updatedAt, right.updatedAt, latest),
      events
    };
  }

  function prepareBackupStats(store, { maxEvents = BACKUP_MAX_EVENTS } = {}) {
    const normalized = normalizeStatsStore(store, { maxEvents });
    return normalized.events.length ? normalized : null;
  }

  /* ---------------- 公历纯整数换算（Howard Hinnant 算法，零时区漂移） ---------------- */
  function daysFromCivil(year, month, day) {
    const y = month <= 2 ? year - 1 : year;
    const era = Math.floor(y / 400);
    const yoe = y - era * 400;
    const m = month > 2 ? month - 3 : month + 9;
    const doy = Math.floor((153 * m + 2) / 5) + day - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
  }

  function civilFromDays(dayIndex) {
    const z = dayIndex + 719468;
    const era = Math.floor(z / 146097);
    const doe = z - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    let year = yoe + era * 400;
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
    const month = mp < 10 ? mp + 3 : mp - 9;
    if (month <= 2) year += 1;
    return { year, month, day };
  }

  function formatDateKey(year, month, day) {
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  function localDateParts(ms, tzOffsetMin = 0) {
    const offset = Number.isFinite(Number(tzOffsetMin)) ? Math.trunc(Number(tzOffsetMin)) : 0;
    const shifted = Math.trunc(Number(ms) || 0) + offset * 60_000;
    const dayIndex = Math.floor(shifted / DAY_MS);
    const rem = shifted - dayIndex * DAY_MS;
    const hour = Math.floor(rem / 3_600_000);
    const weekday = ((dayIndex + 3) % 7 + 7) % 7; // 0 = 周一 .. 6 = 周日
    const { year, month, day } = civilFromDays(dayIndex);
    return { year, month, day, dayIndex, hour, weekday, dateKey: formatDateKey(year, month, day) };
  }

  function filterEvents(events, {
    range = 'all',
    nowMs = 0,
    tzOffsetMin = 0,
    hiddenTracks = [],
    hiddenSources = [],
    year = null
  } = {}) {
    const cleanRange = RANGES.includes(range) ? range : 'all';
    const hideTracks = new Set(Array.isArray(hiddenTracks) ? hiddenTracks : []);
    const hideSources = new Set(
      (Array.isArray(hiddenSources) ? hiddenSources : []).map(s => normalizeSource(s, ''))
    );
    const list = Array.isArray(events) ? events : [];
    const effectiveNow = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0
      ? Math.trunc(Number(nowMs))
      : (list.length ? Math.max(...list.map(e => Number(e.playedAt) || 0)) : 0);
    const nowParts = localDateParts(effectiveNow, tzOffsetMin);
    const targetYear = Number.isInteger(year) && year > 0 ? year : nowParts.year;

    const result = [];
    for (const ev of list) {
      if (!ev || hideTracks.has(ev.trackKey) || hideSources.has(ev.source)) continue;
      if (cleanRange !== 'all') {
        const parts = localDateParts(ev.playedAt, tzOffsetMin);
        if (cleanRange === '7d') {
          if (parts.dayIndex < nowParts.dayIndex - 6 || parts.dayIndex > nowParts.dayIndex) continue;
        } else if (cleanRange === 'month') {
          if (parts.year !== nowParts.year || parts.month !== nowParts.month) continue;
        } else if (cleanRange === 'year') {
          if (parts.year !== targetYear) continue;
        }
      }
      result.push(ev);
    }
    return result;
  }

  function computeStreaks(daySet, todayIndex) {
    if (!daySet.size) return { currentStreak: 0, longestStreak: 0 };
    const days = [...daySet].sort((a, b) => a - b);
    let longest = 1;
    let run = 1;
    for (let i = 1; i < days.length; i++) {
      if (days[i] === days[i - 1] + 1) {
        run++;
        if (run > longest) longest = run;
      } else {
        run = 1;
      }
    }
    let anchor = daySet.has(todayIndex) ? todayIndex : (daySet.has(todayIndex - 1) ? todayIndex - 1 : null);
    let current = 0;
    if (anchor !== null) {
      while (daySet.has(anchor)) {
        current++;
        anchor--;
      }
    }
    return { currentStreak: current, longestStreak: longest };
  }

  function deriveBadgesAndPersona({
    totalPlays, totalSec, hiResPlays, hiResRatio, losslessPlays, losslessRatio,
    hourly, sources, topTracks, longestStreak
  }) {
    if (!totalPlays || !totalSec) {
      return { badges: [], persona: '暂无听歌记录' };
    }
    const nightSec = [22, 23, 0, 1, 2, 3].reduce((acc, h) => acc + hourly[h].sec, 0);
    const morningSec = [6, 7, 8, 9].reduce((acc, h) => acc + hourly[h].sec, 0);
    const nightRatio = nightSec / totalSec;
    const morningRatio = morningSec / totalSec;
    const top1 = topTracks[0] || null;
    const top1Ratio = top1 ? top1.plays / totalPlays : 0;

    const badges = [];
    if (hiResRatio >= 0.3 && hiResPlays >= 3) {
      badges.push({ id: 'hi-res', title: 'Hi-Res 发烧友', subtitle: `母带级占比 ${Math.round(hiResRatio * 100)}%` });
    } else if (losslessRatio >= 0.65 && losslessPlays >= 5) {
      badges.push({ id: 'lossless', title: '无损原教旨', subtitle: `无损占比 ${Math.round(losslessRatio * 100)}%` });
    }
    if (nightRatio >= 0.35 && totalSec >= 600) {
      badges.push({ id: 'night-owl', title: '深夜漫游者', subtitle: `深夜听歌占比 ${Math.round(nightRatio * 100)}%` });
    } else if (morningRatio >= 0.3 && totalSec >= 600) {
      badges.push({ id: 'early-bird', title: '晨光听众', subtitle: `清晨听歌占比 ${Math.round(morningRatio * 100)}%` });
    }
    if (top1 && (top1.plays >= 10 || (totalPlays >= 5 && top1Ratio >= 0.25))) {
      badges.push({ id: 'repeater', title: '单曲循环爱好者', subtitle: `「${top1.title}」播了 ${top1.plays} 次` });
    }
    if (sources.length >= 3) {
      badges.push({ id: 'multi-source', title: '跨源探索者', subtitle: `横跨 ${sources.length} 个音源` });
    }
    if (longestStreak >= 7) {
      badges.push({ id: 'streak', title: '音乐全勤', subtitle: `连续听歌 ${longestStreak} 天` });
    }
    if (totalSec >= 180_000) {
      badges.push({ id: 'marathon', title: '沉浸长听', subtitle: `累计超过 ${Math.floor(totalSec / 3600)} 小时` });
    }

    let persona = '纯粹音乐同行者';
    if (hiResRatio >= 0.3 && nightRatio >= 0.35) persona = '深夜 Hi-Res 鉴赏家';
    else if (hiResRatio >= 0.3) persona = 'Hi-Res 细节捕手';
    else if (nightRatio >= 0.35) persona = '深夜情绪漫游者';
    else if (morningRatio >= 0.3) persona = '晨光旋律唤醒师';
    else if (sources.length >= 3) persona = '跨界音源探索家';
    else if (losslessRatio >= 0.65) persona = '无损声场守望者';
    else if (top1 && totalPlays >= 5 && top1Ratio >= 0.25) persona = '偏爱循环的专情听众';

    return { badges: badges.slice(0, 4), persona };
  }

  function aggregateStats(rawEvents, {
    range = 'all',
    nowMs = 0,
    tzOffsetMin = 0,
    hiddenTracks = [],
    hiddenSources = [],
    year = null,
    topLimit = 10, includeInsights = false
  } = {}) {
    const cleanRange = RANGES.includes(range) ? range : 'all';
    const limit = Number.isInteger(topLimit) && topLimit > 0 ? Math.min(50, topLimit) : 10;
    const allNormalized = dedupeEvents(rawEvents, MAX_EVENTS);
    const effectiveNow = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0
      ? Math.trunc(Number(nowMs))
      : (allNormalized.length ? allNormalized[0].playedAt : 0);
    const nowParts = localDateParts(effectiveNow, tzOffsetMin);
    const targetYear = Number.isInteger(year) && year > 0 ? year : nowParts.year;

    const events = filterEvents(allNormalized, {
      range: cleanRange,
      nowMs: effectiveNow,
      tzOffsetMin,
      hiddenTracks,
      hiddenSources,
      year: targetYear
    });

    const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, plays: 0, sec: 0 }));
    const weekdays = Array.from({ length: 7 }, (_, weekday) => ({ weekday, plays: 0, sec: 0 }));
    const monthly = Array.from({ length: 12 }, (_, idx) => ({ month: idx + 1, plays: 0, sec: 0 }));

    let totalPlays = 0;
    let totalSec = 0;
    let hiResPlays = 0;
    let hiResSec = 0;
    let losslessPlays = 0;
    let losslessSec = 0;
    let firstPlayedAt = 0;
    let lastPlayedAt = 0;

    const dayTotals = new Map();
    const sourceMap = new Map();
    const trackMap = new Map();
    const artistMap = new Map();
    const albumMap = new Map();

    for (const ev of events) {
      totalPlays++;
      totalSec += ev.listenedSec;
      if (ev.hiRes) {
        hiResPlays++;
        hiResSec += ev.listenedSec;
      }
      if (ev.lossless) {
        losslessPlays++;
        losslessSec += ev.listenedSec;
      }
      if (!firstPlayedAt || ev.playedAt < firstPlayedAt) firstPlayedAt = ev.playedAt;
      if (ev.playedAt > lastPlayedAt) lastPlayedAt = ev.playedAt;

      const parts = localDateParts(ev.playedAt, tzOffsetMin);
      hourly[parts.hour].plays++;
      hourly[parts.hour].sec += ev.listenedSec;
      weekdays[parts.weekday].plays++;
      weekdays[parts.weekday].sec += ev.listenedSec;
      monthly[parts.month - 1].plays++;
      monthly[parts.month - 1].sec += ev.listenedSec;

      const dayRow = dayTotals.get(parts.dayIndex) || { plays: 0, sec: 0 };
      dayRow.plays++;
      dayRow.sec += ev.listenedSec;
      dayTotals.set(parts.dayIndex, dayRow);

      const srcRow = sourceMap.get(ev.source) || { source: ev.source, plays: 0, sec: 0 };
      srcRow.plays++;
      srcRow.sec += ev.listenedSec;
      sourceMap.set(ev.source, srcRow);

      let tr = trackMap.get(ev.trackKey);
      if (!tr) {
        tr = {
          trackKey: ev.trackKey,
          title: ev.title,
          artist: ev.artist,
          album: ev.album,
          source: ev.source,
          plays: 0,
          sec: 0,
          hiRes: false,
          lossless: false,
          lastPlayedAt: 0
        };
        trackMap.set(ev.trackKey, tr);
      }
      tr.plays++;
      tr.sec += ev.listenedSec;
      tr.hiRes = tr.hiRes || ev.hiRes;
      tr.lossless = tr.lossless || ev.lossless;
      if (ev.playedAt >= tr.lastPlayedAt) {
        tr.lastPlayedAt = ev.playedAt;
        if (ev.title && ev.title !== '未知曲目') tr.title = ev.title;
        if (ev.artist) tr.artist = ev.artist;
        if (ev.album) tr.album = ev.album;
      }

      const artistNorm = ev.artist.trim().toLowerCase();
      if (!UNKNOWN_ARTIST.has(artistNorm)) {
        let ar = artistMap.get(artistNorm);
        if (!ar) {
          ar = { artist: ev.artist.trim(), plays: 0, sec: 0, tracks: new Set() };
          artistMap.set(artistNorm, ar);
        }
        ar.plays++;
        ar.sec += ev.listenedSec;
        ar.tracks.add(ev.trackKey);
      }

      const albumNorm = ev.album.trim().toLowerCase();
      if (!UNKNOWN_ALBUM.has(albumNorm)) {
        let al = albumMap.get(albumNorm);
        if (!al) {
          al = { album: ev.album.trim(), artistSec: new Map(), plays: 0, sec: 0, tracks: new Set() };
          albumMap.set(albumNorm, al);
        }
        al.plays++;
        al.sec += ev.listenedSec;
        al.tracks.add(ev.trackKey);
        if (!UNKNOWN_ARTIST.has(artistNorm)) {
          const prevArtist = al.artistSec.get(artistNorm) || { name: ev.artist.trim(), sec: 0 };
          prevArtist.sec += ev.listenedSec;
          al.artistSec.set(artistNorm, prevArtist);
        }
      }
    }

    // 复用已去重、已筛选的记录，避免跨设备同步后重复累计。
    let insights;
    if (includeInsights) {
      const devices = {};
      for (const ev of events) devices[ev.device] = (devices[ev.device] || 0) + ev.listenedSec;
      let peak = null, peakSec = 0;
      for (const [day, { sec }] of dayTotals) {
        if (sec > peakSec || (sec === peakSec && day > peak)) { peak = day; peakSec = sec; }
      }
      const date = peak === null ? null : civilFromDays(peak);
      insights = { devices, peakSec, peakDate: date && formatDateKey(date.year, date.month, date.day) };
    }
    const daySet = new Set(dayTotals.keys());
    const { currentStreak, longestStreak } = computeStreaks(daySet, nowParts.dayIndex);

    let peakHour = -1;
    let peakSec = 0;
    let peakPlays = 0;
    for (const row of hourly) {
      if (row.sec > peakSec || (row.sec === peakSec && row.sec > 0 && row.plays > peakPlays)) {
        peakHour = row.hour;
        peakSec = row.sec;
        peakPlays = row.plays;
      }
    }

    const heatEndDay = cleanRange === 'year' && targetYear < nowParts.year
      ? daysFromCivil(targetYear, 12, 31)
      : nowParts.dayIndex;
    const heatRaw = [];
    let maxHeatSec = 0;
    for (let i = 83; i >= 0; i--) {
      const idx = heatEndDay - i;
      const { year: y, month: m, day: d } = civilFromDays(idx);
      const row = dayTotals.get(idx);
      const sec = row ? row.sec : 0;
      const plays = row ? row.plays : 0;
      if (sec > maxHeatSec) maxHeatSec = sec;
      heatRaw.push({ date: formatDateKey(y, m, d), plays, sec });
    }
    const heatmap = heatRaw.map(cell => ({
      date: cell.date,
      plays: cell.plays,
      sec: cell.sec,
      level: cell.sec <= 0 || maxHeatSec <= 0 ? 0 : Math.min(4, Math.ceil((cell.sec / maxHeatSec) * 4))
    }));

    const sources = [...sourceMap.values()]
      .sort((a, b) => (b.sec - a.sec) || (b.plays - a.plays) || (SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source)))
      .map(row => ({
        source: row.source,
        plays: row.plays,
        sec: row.sec,
        ratio: totalSec > 0 ? round4(row.sec / totalSec) : 0
      }));

    const topTracks = [...trackMap.values()]
      .sort((a, b) => (b.plays - a.plays) || (b.sec - a.sec) || (b.lastPlayedAt - a.lastPlayedAt)
        || (a.trackKey < b.trackKey ? -1 : a.trackKey > b.trackKey ? 1 : 0))
      .slice(0, limit);

    const topArtists = [...artistMap.values()]
      .sort((a, b) => (b.sec - a.sec) || (b.plays - a.plays)
        || (a.artist < b.artist ? -1 : a.artist > b.artist ? 1 : 0))
      .slice(0, limit)
      .map(row => ({ artist: row.artist, plays: row.plays, sec: row.sec, trackCount: row.tracks.size }));

    const topAlbums = [...albumMap.values()]
      .sort((a, b) => (b.sec - a.sec) || (b.plays - a.plays)
        || (a.album < b.album ? -1 : a.album > b.album ? 1 : 0))
      .slice(0, limit)
      .map(row => {
        const bestArtist = [...row.artistSec.values()]
          .sort((a, b) => (b.sec - a.sec) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))[0];
        return {
          album: row.album,
          artist: bestArtist ? bestArtist.name : '',
          plays: row.plays,
          sec: row.sec,
          trackCount: row.tracks.size
        };
      });

    const hiResRatio = totalPlays > 0 ? round4(hiResPlays / totalPlays) : 0;
    const losslessRatio = totalPlays > 0 ? round4(losslessPlays / totalPlays) : 0;
    const { badges, persona } = deriveBadgesAndPersona({
      totalPlays, totalSec, hiResPlays, hiResRatio, losslessPlays, losslessRatio,
      hourly, sources, topTracks, longestStreak
    });

    return {
      range: cleanRange,
      year: targetYear,
      totalPlays,
      totalSec,
      ...(includeInsights ? { insights } : {}),
      uniqueTracks: trackMap.size,
      uniqueArtists: artistMap.size,
      uniqueAlbums: albumMap.size,
      activeDays: daySet.size,
      currentStreak,
      longestStreak,
      hiResPlays,
      hiResSec,
      hiResRatio,
      losslessPlays,
      losslessSec,
      losslessRatio,
      peakHour,
      firstPlayedAt,
      lastPlayedAt,
      hourly,
      weekdays,
      monthly,
      heatmap,
      sources,
      topTracks,
      topArtists,
      topAlbums,
      badges,
      persona
    };
  }

  // 对比窗口固定为今天及此前 13 个自然日，不受看板月份影响。
  function dailyReview(events, options) {
    const { nowMs, tzOffsetMin } = options;
    const today = localDateParts(nowMs, tzOffsetMin).dayIndex;
    const days = new Map();
    let recent = 0, previous = 0;
    const visible = filterEvents(dedupeEvents(events), { ...options, range: 'all' });
    for (const ev of filterEvents(visible, options)) {
      const { dateKey } = localDateParts(ev.playedAt, tzOffsetMin);
      if (!days.has(dateKey)) days.set(dateKey, []);
      days.get(dateKey).push(ev);
    }
    for (const ev of visible) {
      const age = today - localDateParts(ev.playedAt, tzOffsetMin).dayIndex;
      if (age >= 0 && age < 7) recent += ev.listenedSec;
      else if (age >= 7 && age < 14) previous += ev.listenedSec;
    }
    return { days, recent, previous };
  }

  function formatDurationText(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (s === 0) return '0 分钟';
    if (s < 60) return '< 1 分钟';
    const totalMinutes = Math.floor(s / 60);
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (hours <= 0) return `${mins} 分钟`;
    return mins > 0 ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`;
  }

  return {
    STATS_VERSION,
    VALID_PLAY_MIN_SEC,
    VALID_PLAY_MIN_RATIO,
    SHORT_TRACK_MIN_SEC,
    MAX_EVENTS,
    BACKUP_MAX_EVENTS,
    DUPLICATE_WINDOW_MS,
    SOURCES,
    RANGES,
    fnv1a32,
    normalizeSource,
    isValidPlay,
    normalizeEvent,
    dedupeEvents,
    normalizeStatsStore,
    mergeStats,
    prepareBackupStats,
    daysFromCivil,
    civilFromDays,
    localDateParts,
    filterEvents, dailyReview,
    aggregateStats,
    formatDurationText
  };
});
