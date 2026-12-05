/**
 * QQ Music (QQ音乐) provider — supports h5 + musicu search, LRC + translations, and QRC karaoke.
 */

import { getText, postJson, safeJsonParse, withQuery } from '../core/utils.js';
import { buildSearchQueries } from './karaoke.js';
import { decryptQrc, qrcToLrc } from './qrc.js';

/** Extract the real song key from either QQ search shape, rejecting synthetic `"0"`. */
export function qqSongKey(song) {
  for (const value of [song?.songmid, song?.mid, song?.songMid]) {
    const text = String(value ?? '').trim();
    if (text && text !== '0') return text;
  }
  return '';
}

export const qq = {
  id: 'qq',
  label: 'QQ Music',
  syllables: true,
  headers: { Referer: 'https://y.qq.com/' },

  async search(track, settings) {
    const budgetMs = Number(settings?.searchTimeoutMs) || 4500;
    const deadline = Date.now() + budgetMs;
    const queries = buildSearchQueries(track, { limit: 4 });

    const seen = new Set();
    const results = [];
    for (const query of queries.slice(0, 2)) {
      const remaining = deadline - Date.now();
      if (remaining < 400) break;
      let list = [];
      let musicuFailed = false;
      try {
        list = await this.searchMusicu(query, remaining);
      } catch {
        musicuFailed = true;
      }
      if (list.length === 0 || list.every((song) => !qqSongKey(song))) {
        const left = Math.min(deadline - Date.now(), 2000);
        if (left >= 400) {
          try {
            const sb = await this.searchSmartbox(query, left);
            if (sb.some((song) => qqSongKey(song))) list = sb;
          } catch {
            if (musicuFailed) break;
          }
        } else if (musicuFailed) {
          break;
        }
      }
      for (const song of list) {
        const key = qqSongKey(song);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const singers = Array.isArray(song.singer)
          ? song.singer
          : song.singer
            ? [String(song.singer)]
            : [];
        results.push({
          key,
          title: String(song.songname ?? song.name ?? song.title ?? ''),
          artist: singers
            .map((s) => (typeof s === 'string' ? s : s?.name))
            .filter(Boolean)
            .join(' / '),
          album: String(song.albumname ?? song.album?.name ?? ''),
          durationMs: (Number(song.interval) || 0) * 1000,
          songId: Number(song.songid ?? song.id) || 0,
        });
      }
      if (results.length > 0) break;
    }
    return results;
  },

  async searchSmartbox(query, timeoutMs) {
    const text = await getText(
      withQuery('https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg', {
        key: query,
        format: 'json',
      }),
      { headers: this.headers, timeoutMs },
    );
    const payload = safeJsonParse(text, null);
    const list = payload?.data?.song?.itemlist;
    return Array.isArray(list) ? list : [];
  },

  async searchH5(query, timeoutMs) {
    const text = await getText(
      withQuery('https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp', {
        format: 'json',
        inCharset: 'utf-8',
        outCharset: 'utf-8',
        platform: 'h5',
        needNewCode: 1,
        w: query,
        p: 1,
        n: 12,
      }),
      { headers: this.headers, timeoutMs },
    );
    const payload = safeJsonParse(text, null);
    const list = payload?.data?.song?.list;
    return Array.isArray(list) ? list : [];
  },

  async searchMusicu(query, timeoutMs) {
    const payload = await postJson(
      'https://u6.y.qq.com/cgi-bin/musicu.fcg',
      {
        comm: { ct: 19, cv: 1859 },
        req: {
          module: 'music.search.SearchCgiService',
          method: 'DoSearchForQQMusicDesktop',
          param: { query, num_per_page: 12, page_num: 1, search_type: 0 },
        },
      },
      { headers: this.headers, timeoutMs },
    );
    const list = payload?.req?.data?.body?.song?.list;
    return Array.isArray(list) ? list : [];
  },

  async fetchLyrics(candidate, _track, settings = {}) {
    const timeoutMs = settings?.searchTimeoutMs;
    const qrc = await this.fetchQrc(candidate, timeoutMs);
    if (qrc) return qrc;
    const text = await getText(
      withQuery('https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg', {
        songmid: candidate.key,
        format: 'json',
        nobase64: 1,
        g_tk: 5381,
        inCharset: 'utf-8',
        outCharset: 'utf-8',
        platform: 'yqq.json',
        hostUin: 0,
        needNewCode: 0,
      }),
      { headers: this.headers, timeoutMs },
    );
    const payload = safeJsonParse(text, null);
    const rawLyric = String(payload?.lyric ?? '');
    const rawTranslation = String(payload?.trans ?? '');
    const noLyrics = rawLyric.includes('此歌曲为没有填词的纯音乐');
    return {
      rawLyric: noLyrics ? '' : rawLyric,
      rawTranslation: rawTranslation || null,
      format: 'lrc',
      pureMusic: noLyrics,
    };
  },

  async fetchQrc(candidate, timeoutMs = 8000) {
    const songId = Number(candidate?.songId) || 0;
    if (!songId) return null;

    let xml = '';
    try {
      const response = await fetch('https://c.y.qq.com/qqmusic/fcgi-bin/lyric_download.fcg', {
        method: 'POST',
        headers: {
          ...this.headers,
          'content-type': 'application/x-www-form-urlencoded',
          Referer: 'https://y.qq.com/portal/player.html',
        },
        body: new URLSearchParams({
          version: '15',
          miniversion: '82',
          lrctype: '4',
          musicid: String(songId),
        }).toString(),
        signal: AbortSignal.timeout(timeoutMs || 8000),
      });
      const text = await response.text();
      const node = text.match(/<content[^>]*>([\s\S]*?)<\/content>/);
      const payload = node ? node[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : '';
      if (payload) xml = decryptQrc(payload);
    } catch {
      return null;
    }

    const rawLyric = xml ? qrcToLrc(xml) : '';
    if (!rawLyric) return null;
    return { rawLyric, rawTranslation: null, format: 'qrc', syllable: true };
  },
};
