/**
 * NetEase Cloud Music (网易云音乐) provider — supports LRC, translations, YRC karaoke, and album covers.
 */

import { getJson, withQuery } from '../core/utils.js';
import { buildArtistFirstQueries, hasArtistMatch, yrcToLrc } from './karaoke.js';

export const netease = {
  id: 'netease',
  label: 'NetEase Cloud Music',
  syllables: true,
  headers: { Referer: 'https://music.163.com/' },

  async search(track, settings) {
    const budgetMs = Number(settings?.searchTimeoutMs) || 4500;
    const deadline = Date.now() + budgetMs;
    const queries = buildArtistFirstQueries(track, { limit: 3 });

    const seen = new Set();
    const results = [];
    for (const query of queries.slice(0, 3)) {
      const remaining = deadline - Date.now();
      if (remaining < 400) break;
      let payload;
      try {
        payload = await getJson(
          withQuery('https://music.163.com/api/search/get', {
            type: 1,
            s: query,
            limit: 12,
            offset: 0,
          }),
          { headers: this.headers, timeoutMs: remaining },
        );
      } catch {
        break;
      }
      const songs = payload?.result?.songs;
      if (!Array.isArray(songs)) continue;
      for (const song of songs) {
        const key = String(song.id ?? '');
        if (!key || seen.has(key)) continue;
        seen.add(key);
        results.push({
          key,
          title: String(song.name ?? ''),
          artist: Array.isArray(song.artists) ? song.artists.map((a) => a?.name).filter(Boolean).join(' / ') : '',
          album: String(song.album?.name ?? ''),
          durationMs: Number(song.duration) || 0,
        });
      }
      if (hasArtistMatch(results, track)) break;
    }
    return results;
  },

  async fetchLyrics(candidate, _track, settings = {}) {
    const timeoutMs = settings?.searchTimeoutMs;
    const payload = await getJson(
      withQuery('https://music.163.com/api/song/lyric', {
        id: candidate.key,
        lv: 1,
        kv: 1,
        tv: -1,
        yv: 1,
      }),
      { headers: this.headers, timeoutMs },
    );
    const rawTranslation = String(payload?.tlyric?.lyric ?? '');
    const yrcText = String(payload?.yrc?.lyric ?? '');
    if (yrcText.trim()) {
      const karaoke = yrcToLrc(yrcText);
      if (karaoke) {
        return {
          rawLyric: karaoke,
          rawTranslation: rawTranslation || null,
          format: 'yrc',
          syllable: true,
          pureMusic: Boolean(payload?.pureMusic),
        };
      }
    }
    const rawLyric = String(payload?.lrc?.lyric ?? '');
    return {
      rawLyric,
      rawTranslation: rawTranslation || null,
      format: 'lrc',
      pureMusic: Boolean(payload?.pureMusic),
    };
  },

  async fetchCover(candidate) {
    const payload = await getJson(
      `https://music.163.com/api/song/detail?ids=%5B${encodeURIComponent(candidate.key)}%5D`,
      { headers: this.headers, timeoutMs: 6000 },
    );
    return payload?.songs?.[0]?.album?.picUrl ?? null;
  },
};
