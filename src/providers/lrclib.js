/**
 * LRCLIB provider — public, no key, returns synced LRC or plain lyrics.
 */

import { getJson, withQuery } from '../core/utils.js';
import { plainToEstimatedLrc } from './karaoke.js';

export const lrclib = {
  id: 'lrclib',
  label: 'LRCLIB',
  maxQueries: 3,

  async search(track, settings) {
    const timeoutMs = settings?.searchTimeoutMs;
    const variants = [];
    if (track.title && track.artist) {
      variants.push({ track_name: track.title, artist_name: track.artist });
    }
    if (track.title) variants.push({ track_name: track.title });
    if (track.title) variants.push({ q: track.title });

    const seen = new Set();
    const results = [];
    for (const params of variants.slice(0, this.maxQueries)) {
      let list;
      try {
        list = await getJson(withQuery('https://lrclib.net/api/search', params), { timeoutMs });
      } catch {
        continue;
      }
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const durationMs = Math.round((Number(item.duration) || 0) * 1000);
        const dedupeKey = `${item.trackName}|${item.artistName}|${durationMs}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        results.push({
          key: String(item.id),
          title: String(item.trackName ?? item.name ?? ''),
          artist: String(item.artistName ?? ''),
          album: String(item.albumName ?? ''),
          durationMs,
          hasSynced: Boolean(item.syncedLyrics),
          instrumental: Boolean(item.instrumental),
        });
      }
      if (results.some((r) => r.hasSynced)) break;
    }
    return results;
  },

  async fetchLyrics(candidate, _track, settings = {}) {
    const timeoutMs = settings?.searchTimeoutMs;
    const item = await getJson(`https://lrclib.net/api/get/${encodeURIComponent(candidate.key)}`, { timeoutMs });
    const synced = item?.syncedLyrics ?? '';
    if (synced) {
      return { rawLyric: synced, rawTranslation: null, format: 'lrc', hasSync: true };
    }

    const plain = item?.plainLyrics ?? '';
    const durationMs = Math.round((Number(item?.duration) || 0) * 1000) || candidate.durationMs || 0;
    return {
      rawLyric: plain ? plainToEstimatedLrc(plain, durationMs) : '',
      rawTranslation: null,
      format: plain ? 'plain-estimated' : 'plain',
      hasSync: false,
      estimated: Boolean(plain),
      instrumental: Boolean(item?.instrumental),
    };
  },
};
