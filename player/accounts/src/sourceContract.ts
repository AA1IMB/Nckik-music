import type { AccountErrorPayload, AudioResult, Credential, QualityId } from './types';

export type SourceId = 'netease' | 'bilibili' | 'qqapp' | 'kugou';
export type SourceQuality = 'standard' | 'higher' | 'exhigh' | 'lossless';

export interface SourceCapabilities {
  search: boolean;
  playlists: boolean;
  playlistTracks: boolean;
  stream: boolean;
  quality: boolean;
  lyrics: boolean;
  cover: boolean;
  recommendations?: boolean;
  vip?: boolean;
}

export interface SourceUpstreamConfig {
  baseUrl?: string;
  cookie?: string;
}

export interface SourceDeps {
  fetch: typeof fetch;
  md5(text: string): string;
  sha256(text: string): string;
  now(): number;
  getCredential(source: SourceId): Credential | null;
  getUpstreamConfig(source: SourceId): SourceUpstreamConfig | null;
}

export interface SourceKey {
  source: SourceId;
  key: string;
  id: string;
  cid?: number;
}

export interface SourceTrack extends SourceKey {
  title: string;
  artist: string;
  album: string;
  /** 单位为秒。 */
  duration: number;
  coverUrl: string;
  albumMid?: string;
  albumId?: string;
  fee?: number;
  vip?: boolean;
  unavailable?: string;
  /** 用于保留既有 IPC 响应里的平台字段。 */
  raw?: unknown;
}

export interface SourcePlaylist {
  source: SourceId;
  id: string;
  name: string;
  count: number;
  coverUrl: string;
  dirId?: number;
  raw?: unknown;
}

export interface SourcePage<T> {
  items: T[];
  total?: number;
  page?: number;
  hasMore?: boolean;
  raw?: unknown;
}

export interface SourceSearchOptions {
  page?: number;
  limit?: number;
  purpose?: 'fallback' | 'lyrics';
}

export interface SourcePlaylistOptions {
  picker?: boolean;
  page?: number;
  size?: number;
  limit?: number;
  dirId?: number;
  recommended?: boolean;
}

export interface SourceStreamOptions {
  quality?: QualityId;
  legacyQuality?: SourceQuality;
  cid?: number;
  requireCredential?: boolean;
}

export interface SourceStreamResult extends AudioResult {
  urls: string[];
  headers?: Record<string, string>;
  codec: string;
  /** 单位为比特每秒。 */
  bitrate: number;
  lossless: boolean;
  downgraded: boolean;
  duration: number;
  trial: { freeTrial: boolean; durationMs: number };
  cid?: number;
  ext?: string;
  raw?: unknown;
}

export interface SourceMetaOptions {
  albumMid?: string;
  duration?: number;
  coverUrl?: string;
  size?: number;
}

export interface SourceLyricResult {
  text: string;
  tr: string;
  yrc?: string;
  source: string;
  note?: string;
  raw?: unknown;
}

export interface SourceCoverResult {
  dataUrl: string;
  bytes?: number;
}

export interface SourceErrorPayload extends AccountErrorPayload {
  source: SourceId;
  legacyCode?: string | number;
}

export interface SourceProvider {
  id: SourceId;
  label: string;
  prefix: string;
  capabilities: SourceCapabilities;
  matchKey(key: string): boolean;
  parseKey(key: string): SourceKey | null;
  canSearch?(options?: SourceSearchOptions): boolean;
  search(query: string, options?: SourceSearchOptions): Promise<SourcePage<SourceTrack>>;
  getPlaylists(options?: SourcePlaylistOptions): Promise<SourcePage<SourcePlaylist>>;
  addTrackToPlaylist?(playlist: SourcePlaylist, id: string): Promise<{ message: string; duplicate?: boolean }>;
  getPlaylistTracks(id: string, options?: SourcePlaylistOptions): Promise<SourcePage<SourceTrack>>;
  resolveStream(id: string, options?: SourceStreamOptions): Promise<SourceStreamResult>;
  getLyric?(id: string, options?: SourceMetaOptions): Promise<SourceLyricResult>;
  getCover?(id: string, options?: SourceMetaOptions): Promise<SourceCoverResult>;
  getMetadata?(id: string, options?: SourceMetaOptions & { needCover?: boolean }): Promise<{
    cover: string;
    lyric: Array<{ t: number; text: string }>;
    trans?: Array<{ t: number; text: string }>;
  }>;
  getRecommendations?(): Promise<{ daily: SourceTrack[]; playlists: SourcePlaylist[] }>;
  getVip?(): Promise<{ vip: boolean | null; reason: string; message?: string }>;
}
