/**
 * Qishui Music (汽水音乐) provider — per-syllable karaoke lyrics and translations.
 */

import { getJson, withQuery } from '../core/utils.js';
import { buildArtistFirstQueries, hasArtistMatch, qishuiRichToLrc } from './karaoke.js';

function qishuiTranslation(translations) {
  if (!translations || typeof translations !== 'object') return null;
  for (const key of ['cn', 'zh', 'translation']) {
    const value = translations[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  for (const value of Object.values(translations)) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

export const qishui = {
  id: 'qishui',
  label: 'Qishui Music',
  syllables: true,
  headers: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
  },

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
          withQuery('https://api.qishui.com/luna/search/track', {
            q: query,
            device_platform: 'web',
            cursor: 0,
            count: 12,
          }),
          { headers: this.headers, timeoutMs: remaining },
        );
      } catch {
        break;
      }
      const group = Array.isArray(payload?.result_groups)
        ? payload.result_groups.find((g) => g?.id === 'tracks')
        : null;
      const items = Array.isArray(group?.data) ? group.data : [];
      for (const item of items) {
        const song = item?.entity?.track_wrapper?.track ?? item?.entity?.track ?? null;
        if (!song?.id) continue;
        const key = String(song.id);
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          key,
          title: String(song.name ?? ''),
          artist: Array.isArray(song.artists)
            ? song.artists.map((a) => a?.name).filter(Boolean).join(' / ')
            : '',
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
      withQuery('https://api.qishui.com/luna/h5/seo_track', {
        track_id: candidate.key,
        device_platform: 'web',
      }),
      { headers: this.headers, timeoutMs },
    );
    const lyric = payload?.lyric ?? {};
    const rawLyric = qishuiRichToLrc(lyric.content ?? '');
    return {
      rawLyric,
      rawTranslation: qishuiTranslation(lyric.translations),
      format: 'lrc',
      pureMusic: !rawLyric && Boolean(lyric.hide_request_lyrics),
    };
  },
};
