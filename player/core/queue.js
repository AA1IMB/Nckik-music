(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.NckikCore = root.NckikCore || {};
    root.NckikCore.queue = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function isTrialPlayback(track, info) {
    if (!info?.ok) return false;
    const seconds = Number(info.durationMs) / 1000;
    const duration = Number(track?.duration);
    return info.freeTrial === true || (seconds > 0 && duration >= 60 && seconds <= 45 && seconds < duration * 0.55);
  }

  function trialInfo(info) {
    const durationMs = Number(info.durationMs);
    return { freeTrial: info.freeTrial === true, durationMs: Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0 };
  }

  const fallbackTrackId = /^(?:ne:[1-9]\d*|bil:BV[0-9A-Za-z]{10}(?::\d+)?|qq:[0-9A-Za-z]{8,24}|kg:[0-9A-Fa-f]{32})$/;
  const normalizeMatchText = value => String(value || '').normalize('NFKC').toLowerCase().trim();
  const matchTitle = value => normalizeMatchText(value)
    .replace(/(?:\s*(?:\([^()]*\)|\[[^\[\]]*\]|【[^【】]*】|（[^（）]*）))+$/, '')
    .replace(/\s+/g, '');
  const matchArtists = value => normalizeMatchText(value).split(/[\/、,;&]/)
    .map(name => name.replace(/\s+/g, '')).filter(name => name && name !== '未知艺人');

  function rankFallbackCandidates(candidates, orig) {
    const title = matchTitle(orig.title);
    const artists = matchArtists(orig.artist);
    const duration = Number(orig.duration) || 0;
    const ranked = new Map();
    // 候选项沿用歌单的曲目引用结构，并额外携带付费标记。
    for (const { id: targetId, fee, vip, ...item } of candidates) {
      if (!fallbackTrackId.test(targetId) || targetId === orig.id) continue;
      const name = matchTitle(item.title);
      const names = matchArtists(item.artist);
      const sameTitle = !!title && name === title;
      let score = sameTitle ? 38 : (title && name && (name.includes(title) || title.includes(name)) ? 12 : 0);
      if (artists.length && names.length) score += names.some(artist => artists.includes(artist)) ? 24 : -16;
      if (duration > 0 && item.duration > 0) {
        const diff = Math.abs(item.duration - duration);
        score += diff <= 3 ? 18 : diff <= 10 ? 10 : diff > 45 ? -25 : 0;
      }
      const paidNe = item.source === 'netease' && (fee === 1 || fee === 4);
      if (paidNe) score -= 18;
      // 标题只部分命中的结果可供手选，分数保持在自动换源阈值以下。
      if (!sameTitle) score = Math.min(score, 34);
      const previous = ranked.get(targetId);
      if (!previous || score > previous.score) {
        ranked.set(targetId, { targetId, ...item, score, ...(paidNe || vip === true ? { vip: true } : {}) });
      }
    }
    return [...ranked.values()].sort((a, b) => b.score - a.score).slice(0, 8);
  }

  /* 按队列顺序构造本轮候选，软重建时保留已播记录。 */
  function buildShufflePool(ids, done, currentId) {
    const pool = new Set();
    for (const id of ids) {
      if (id !== currentId && !done.has(id)) pool.add(id);
    }
    return pool;
  }

  /* 优先抽可播且失败次数少的曲目，原候选池用于兜底。 */
  function pickShuffleId(pool, failures, isPlayable, random = Math.random) {
    if (!pool.size) return undefined;
    const live = [];
    for (const id of pool) {
      if ((failures.get(id) || 0) < 2 && isPlayable(id)) live.push(id);
    }
    const ids = live.length ? live : [...pool];
    return ids[Math.floor(random() * ids.length)];
  }

  function findShuffleHistoryPosition(history, length) {
    return history.findLastIndex(index => index >= 0 && index < length);
  }

  function computeStepIndex(length, from, dir, mode, { automatic = false, shuffleIndex = -1 } = {}) {
    if (!length) return -1;
    if (mode === 'shuffle') return shuffleIndex;
    if (from < 0) return dir > 0 ? 0 : length - 1;
    if (automatic && (mode === 'one' || mode === 'single')) return from;
    const index = from + dir;
    if (mode === 'loop') return ((index % length) + length) % length;
    return index >= 0 && index < length ? index : -1;
  }

  function computeNextIndex(length, from, mode, options) {
    return computeStepIndex(length, from, 1, mode, options);
  }

  function computePrevIndex(length, from, mode, options) {
    return computeStepIndex(length, from, -1, mode, options);
  }

  const MODES = ['seq', 'one', 'shuffle'];

  /* 旧配置只有 shuffle + repeat 两个开关，换成单一 playMode。
   * 优先级：显式 playMode > 开着随机 > 单曲循环 > 顺序。
   * repeat:'all'（列表循环）落到 seq —— 新模型里顺序播到末尾就停，这是有意的行为变化。 */
  function migratePlayMode(saved) {
    const has = key => Object.prototype.hasOwnProperty.call(saved, key);
    if (saved.playMode && MODES.includes(saved.playMode)) return saved.playMode;
    if (has('shuffle') && saved.shuffle === true) return 'shuffle';
    if (has('repeat') && saved.repeat === 'one') return 'one';
    return 'seq';
  }

  return {
    isTrialPlayback, trialInfo, rankFallbackCandidates, buildShufflePool, pickShuffleId,
    findShuffleHistoryPosition, computeStepIndex, computeNextIndex, computePrevIndex, MODES, migratePlayMode
  };
});
