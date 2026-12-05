/**
 * Kugou (酷狗音乐) provider — supports KRC karaoke and plain LRC downloads.
 */

import { base64ToUtf8, getJson, withQuery } from '../core/utils.js';
import { buildArtistFirstQueries, decodeKrcBase64, hasArtistMatch, krcToLrc } from './karaoke.js';

export const kugou = {
  id: 'kugou',
  label: 'Kugou',
  syllables: true,

  async search(track, settings) {
    const budgetMs = Number(settings?.searchTimeoutMs) || 4500;
    const deadline = Date.now() + budgetMs;
    const queries = buildArtistFirstQueries(track, { limit: 3 });

    const seen = new Set();
    const results = [];
    for (const keyword of queries.slice(0, 3)) {
      const remaining = deadline - Date.now();
      if (remaining < 400) break;
      let payload;
      try {
        payload = await getJson(
          withQuery('https://lyrics.kugou.com/search', {
            ver: 1,
            man: 'yes',
            client: 'pc',
            keyword,
            duration: track.durationMs ? Math.round(track.durationMs) : '',
            hash: '',
          }),
          { timeoutMs: remaining },
        );
      } catch {
        break;
      }
      const candidates = payload?.candidates;
      if (!Array.isArray(candidates)) continue;
      for (const item of candidates) {
        const key = `${item.id}:${item.accesskey}`;
        if (!item.id || !item.accesskey || seen.has(key)) continue;
        seen.add(key);
        results.push({
          key,
          title: String(item.song ?? ''),
          artist: String(item.singer ?? ''),
          album: '',
          durationMs: Number(item.duration) || 0,
          kugouScore: Number(item.score) || 0,
          origin: String(item.product_from ?? ''),
        });
      }
      if (hasArtistMatch(results, track)) break;
    }
    return results;
  },

  async fetchLyrics(candidate, _track, settings = {}) {
    const timeoutMs = settings?.searchTimeoutMs;
    const [id, accesskey] = String(candidate.key).split(':');
    try {
      const krcPayload = await getJson(
        withQuery('https://lyrics.kugou.com/download', {
          ver: 1,
          client: 'pc',
          id,
          accesskey,
          fmt: 'krc',
          charset: 'utf8',
        }),
        { timeoutMs },
      );
      if (krcPayload?.content) {
        const karaoke = krcToLrc(decodeKrcBase64(krcPayload.content));
        if (karaoke) {
          return { rawLyric: karaoke, rawTranslation: null, format: 'krc', syllable: true };
        }
      }
    } catch {
      /* fall through to plain LRC */
    }
    const payload = await getJson(
      withQuery('https://lyrics.kugou.com/download', {
        ver: 1,
        client: 'pc',
        id,
        accesskey,
        fmt: 'lrc',
        charset: 'utf8',
      }),
      { timeoutMs },
    );
    const rawLyric = payload?.content ? base64ToUtf8(payload.content) : '';
    return { rawLyric, rawTranslation: null, format: 'lrc' };
  },
};
