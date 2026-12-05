/**
 * LRCLIB provider — public, no key, returns synced LRC or plain lyrics.
 */

import { getJson, withQuery } from '../core/utils.js';
import { plainToEstimatedLrc } from './karaoke.js';

const MAX_BODY_CACHE = 100;
const searchBodyCache = new Map();

function rememberBody(key, item) {
  if (!key || !item) return;
  if (searchBodyCache.has(key)) searchBodyCache.delete(key);
  searchBodyCache.set(key, {
    syncedLyrics: item.syncedLyrics ?? '',
    plainLyrics: item.plainLyrics ?? '',
    duration: item.duration,
    instrumental: Boolean(item.instrumental),
  });
  if (searchBodyCache.size > MAX_BODY_CACHE) {
    searchBodyCache.delete(searchBodyCache.keys().next().value);
  }
}

export const lrclib = {
  id: 'lrclib',
  label: 'LRCLIB',
  maxQueries: 3,

  async search(track, settings) {
    const budgetMs = Number(settings?.searchTimeoutMs) || 4500;
    const deadline = Date.now() + budgetMs;
    const variants = [];
    if (track.title && track.artist) {
      variants.push({ track_name: track.title, artist_name: track.artist });
    }
    if (track.title) variants.push({ track_name: track.title });
    if (track.title) variants.push({ q: track.title });

    const seen = new Set();
    const results = [];
    for (const params of variants.slice(0, this.maxQueries)) {
      const remaining = deadline - Date.now();
      if (remaining < 400) break;
      let list;
      try {
        list = await getJson(withQuery('https://lrclib.net/api/search', params), { timeoutMs: remaining });
      } catch {
        // Don't burn another 3 queries against a timed-out or unreachable host.
        break;
      }
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const durationMs = Math.round((Number(item.duration) || 0) * 1000);
        const dedupeKey = `${item.trackName}|${item.artistName}|${durationMs}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const key = String(item.id);
        rememberBody(key, item);
        results.push({
          key,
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
    const item =
      searchBodyCache.get(String(candidate.key)) ??
      (await getJson(`https://lrclib.net/api/get/${encodeURIComponent(candidate.key)}`, { timeoutMs }));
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
