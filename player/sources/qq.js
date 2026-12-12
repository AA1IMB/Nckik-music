'use strict';

const library = require('../upstream-library');
const meta = require('../upstream-meta');
const { qqResolveDetails } = require('../stream-resolve');
const { upstreamLyricLrc } = require('../core/lyrics');
const { createDefaultDeps, QUALITY_TO_ACCOUNT } = require('./contract');
const { createProvider, trackOf, playlistOf, requestedQuality, streamOf, authError } = require('./provider');

const CDN_HOSTS = ['sjy6', 'isure', 'dl', 'ws'];

function qqTrial(info) {
  const preview = info.freeTrialInfo || info.trial;
  const freeTrial = (preview && typeof preview === 'object' ? preview.freeTrial !== false : !!preview)
    || info.freeTrial === true || Number(info.tryPlay) === 1 || Number(info.tryPlayTime) > 0;
  const durationMs = Number(preview?.durationMs ?? info.durationMs);
  const seconds = Number(preview?.end) - Number(preview?.start || 0);
  return {
    freeTrial,
    durationMs: durationMs > 0 ? durationMs
      : (seconds > 0 ? seconds : Number(info.tryPlayTime) || (freeTrial ? 30 : 0)) * 1000
  };
}

function createQqSource(overrides = {}) {
  const id = 'qqapp';
  const deps = createDefaultDeps(overrides);
  const credential = () => deps.getCredential(id);
  const requireCredential = (message = 'QQ 音乐还没有登录') => {
    const cred = credential();
    if (!cred) throw authError(message);
    return cred;
  };
  const libraryCredential = () => {
    const cred = requireCredential('还没有登录该音源');
    return { ...cred.extra, cookie: cred.cookie };
  };
  const tracks = rows => rows.map(row => trackOf(id, row));
  const playlistsOf = rows => rows.map(row => playlistOf(id, row));
  let lyricSearchCooldown = null;

  async function getMetadata(songId, { albumMid, needCover = true } = {}) {
    const extra = credential()?.extra || {};
    const result = await meta.qqMeta(songId, { uin: extra.uin, musickey: extra.musickey }, albumMid || '', deps);
    const cover = needCover && result.cover ? await meta.coverDataUrl(result.cover, 'https://y.qq.com/', deps) : result.cover;
    return { ...result, cover };
  }

  return createProvider(id, { recommendations: true }, {
    canSearch: opts => opts?.purpose === 'lyrics' || !!credential(),
    async search(query, { page = 1, purpose } = {}) {
      const lyrics = purpose === 'lyrics';
      if (lyrics && lyricSearchCooldown && deps.now() < lyricSearchCooldown.until) throw lyricSearchCooldown.error;
      const cred = lyrics ? credential() || null : requireCredential();
      try {
        const raw = await library.qqSearch(cred, query, page, deps);
        return { items: tracks(raw), raw };
      } catch (error) {
        if (lyrics && (String(error?.code) === '2001' || /2001/.test(error?.message || String(error)))) {
          lyricSearchCooldown = { until: deps.now() + 90_000, error };
        }
        throw error;
      }
    },
    async getPlaylists(options) {
      const raw = await library.qqPlaylists(libraryCredential(), deps, options);
      return { items: playlistsOf(raw), raw };
    },
    addTrackToPlaylist: (playlist, mid) => library.qqAddTrackToPlaylist(libraryCredential(), playlist, mid, deps),
    async getPlaylistTracks(playlistId, { dirId } = {}) {
      const raw = await library.qqPlaylistTracks(libraryCredential(), playlistId, dirId, deps);
      return { items: tracks(raw), raw };
    },
    async getRecommendations() {
      const cred = requireCredential();
      const flat = { ...cred.extra, cookie: cred.cookie };
      const [daily, playlists] = await Promise.all([
        library.qqDaily(flat, deps).catch(() => []),
        library.qqRecommend(flat, deps).catch(() => [])
      ]);
      return { daily: tracks(daily), playlists: playlistsOf(playlists) };
    },
    async resolveStream(songId, opts = {}) {
      const { extra = {} } = requireCredential(opts.requireCredential ? '还没有登录该音源' : undefined);
      const { raw, info, tried } = await qqResolveDetails(songId, { uin: extra.uin, musickey: extra.musickey },
        requestedQuality(opts), deps);
      const path = raw.url.replace(/^https?:\/\/[^/]+\//, '');
      const urls = CDN_HOSTS.map(host => `https://${host}.stream.qqmusic.qq.com/${path}`);
      const ttlSeconds = Number(info.expi || info.expire);
      const expiresAt = Number(info.expiresAt) || deps.now() + (ttlSeconds > 0 ? ttlSeconds * 1000 : 90_000);
      return streamOf({ ...raw, urls, ...qqTrial(info) }, opts, {
        urls, level: raw.level, bitrate: raw.bitrate, codec: raw.codec, expiresAt,
        tried: [...new Set(tried.map(level => QUALITY_TO_ACCOUNT[level]))]
      });
    },
    getMetadata,
    async getLyric(songId, opts) {
      const raw = await getMetadata(songId, { ...opts, needCover: false });
      return { text: upstreamLyricLrc(raw.lyric), tr: upstreamLyricLrc(raw.trans), source: 'QQ 音乐', raw };
    },
    async getCover(songId, opts) {
      return { dataUrl: (await getMetadata(songId, opts)).cover };
    }
  });
}

module.exports = { createQqSource };
