'use strict';

const library = require('../upstream-library');
const meta = require('../upstream-meta');
const { kgResolve } = require('../stream-resolve');
const { upstreamLyricLrc } = require('../core/lyrics');
const { createDefaultDeps } = require('./contract');
const { createProvider, trackOf, playlistOf, requestedQuality, streamOf, authError } = require('./provider');

function createKugouSource(overrides = {}) {
  const id = 'kugou';
  const deps = createDefaultDeps(overrides);
  const credential = () => deps.getCredential(id);
  const upstream = () => deps.getUpstreamConfig(id) || {};
  const tracks = rows => rows.map(row => trackOf(id, row));

  /* 歌单和普通搜索优先使用网关的 App 凭证，跨源搜索沿用当前账号凭证。 */
  function libraryCredential() {
    const base = credential();
    const cookie = upstream().cookie;
    if (!cookie) return base;
    const pick = name => new RegExp('(?:^|;\\s*)' + name + '=([^;]*)').exec(cookie)?.[1] || '';
    const token = pick('token');
    const userid = pick('userid');
    if (!token || !userid) return base;
    const extra = {
      ...base?.extra, token, userid,
      mid: pick('KUGOU_API_MID') || pick('mid'), dfid: pick('KUGOU_API_DEV') || pick('dfid')
    };
    const now = deps.now();
    return { cookie, extra, updatedAt: now, verifiedAt: now };
  }

  function flatCredential(cred, message) {
    if (!cred) throw authError(message);
    return { ...cred.extra, cookie: cred.cookie };
  }

  async function getMetadata(songId, { duration, needCover = true } = {}) {
    const result = await meta.kgMeta(songId, duration, deps);
    const cover = needCover && result.cover ? await meta.coverDataUrl(result.cover, 'https://www.kugou.com/', deps) : result.cover;
    return { ...result, cover };
  }

  return createProvider(id, { vip: true }, {
    canSearch: () => !!credential(),
    async search(query, { page = 1, purpose } = {}) {
      const cred = purpose === 'fallback' ? credential() : libraryCredential();
      if (!cred) throw authError('酷狗音乐还没有登录');
      const raw = await library.kgSearch(cred, query, page, deps);
      return { items: tracks(raw), raw };
    },
    async getPlaylists() {
      const cred = flatCredential(libraryCredential(), '还没有登录该音源');
      const raw = await library.kgPlaylists(cred, deps);
      return { items: raw.map(row => playlistOf(id, row)), raw };
    },
    async getPlaylistTracks(playlistId, { legacyCredential = libraryCredential() } = {}) {
      const cred = flatCredential(legacyCredential, '还没有登录该音源');
      const raw = await library.kgPlaylistTracks(cred, playlistId, deps);
      return { items: tracks(raw), raw };
    },
    async getVip() {
      const cred = flatCredential(libraryCredential(), '还没有登录酷狗音乐');
      return library.kgVip(cred, deps);
    },
    async resolveStream(songId, opts = {}) {
      const cred = credential();
      if (opts.requireCredential && !cred) throw authError('还没有登录该音源');
      const { baseUrl, cookie } = upstream();
      const quality = requestedQuality(opts);
      const raw = await kgResolve(songId, quality, cred, baseUrl, cookie, deps);
      const bitrate = raw.lossless ? 0 : (raw.quality === '320k' ? 320000 : 128000);
      return streamOf(raw, opts, {
        bitrate, codec: raw.codec || 'MP3', level: raw.level || (bitrate === 320000 ? 'exhigh' : 'standard'),
        expiresAt: deps.now() + 90_000
      });
    },
    getMetadata,
    async getLyric(songId, opts) {
      const raw = await getMetadata(songId, { ...opts, needCover: false });
      return { text: upstreamLyricLrc(raw.lyric), tr: '', source: '酷狗', raw };
    },
    async getCover(songId, opts) {
      return { dataUrl: (await getMetadata(songId, opts)).cover };
    }
  });
}

module.exports = { createKugouSource };
