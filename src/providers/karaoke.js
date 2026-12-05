/**
 * Shared lyric-provider helpers: query building, plain-LRC estimation, and
 * syllable-level karaoke format converters (YRC, KRC, Qishui) -> enhanced LRC.
 */

import zlib from 'node:zlib';
import { formatLrcTimestamp } from '../core/lrc.js';
import { artistSimilarity, diceSimilarity, splitArtists } from '../core/utils.js';

const TRANSLATION_SUFFIX = /\s*[（(][^（）()]*[\u4e00-\u9fff][^（）()]*[）)]\s*$/;
const VERSION_SUFFIX = /现场|現場|伴奏|翻唱|混音|重制|重製|倍速|live|remix|cover|acoustic|instrumental|ver|version|中文版|日文版|韩文版|英文版/i;

/**
 * Strip trailing parenthetical CJK translation aliases (e.g. "Shangri-La (桃源境)")
 * while preserving real version markers like "(Live)" or "(Chinese Ver.)".
 */
export function stripTranslationSuffix(value) {
  const text = String(value ?? '').trim();
  const match = text.match(TRANSLATION_SUFFIX);
  if (match && !VERSION_SUFFIX.test(match[0])) {
    return text.slice(0, match.index).trim();
  }
  return text;
}

/**
 * True when `results` already contains at least one candidate whose title AND
 * artist both plausibly match `track` (inspired by AF-Media-Bar's score-gated
 * search loop). Prevents stopping early on either a wrong-artist hit ("Shangri La
 * — LMNT") or a wrong-title hit by the right artist ("Fantasy — VIXX").
 */
export function hasArtistMatch(results, track) {
  if (!Array.isArray(results) || results.length === 0) return false;
  const wanted = splitArtists(track?.artist);
  const wantedTitle = String(track?.title ?? '').trim();
  return results.some((item) => {
    if (!item?.title) return false;
    const titleOk = !wantedTitle || diceSimilarity(item.title, wantedTitle) >= 0.45;
    if (!titleOk) return false;
    if (wanted.length === 0) return true;
    return Boolean(item.artist && artistSimilarity(item.artist, wanted) >= 0.5);
  });
}

/** Search queries for a track, most specific / distinctive first. */
export function buildSearchQueries(track, { limit = 4, includeArtistOnly = false } = {}) {
  const title = String(track?.title ?? '').trim();
  const artist = String(track?.artist ?? '').trim();
  const queries = [];

  const push = (value) => {
    const text = String(value ?? '').trim();
    if (text && !queries.includes(text)) queries.push(text);
  };

  if (title) push(title);
  if (title && artist) push(`${title} ${artist}`);

  const parts = splitArtists(artist).sort((a, b) => b.length - a.length);
  for (const part of parts) {
    if (title) push(`${title} ${part}`);
  }
  if (includeArtistOnly && artist) push(artist);

  return queries.slice(0, limit);
}

/**
 * Provider-facing query order: puts `title + primaryArtist` FIRST when an artist
 * is known (so common titles like "Shangri-La" or "Deja Vu" hit the right artist
 * on Query #1 without burning a rate-limit slot on title-only), then falls back
 * to plain `title` (for long/unusual credits like anime ensemble tracks).
 */
export function buildArtistFirstQueries(track, { limit = 3 } = {}) {
  const rawTitle = String(track?.title ?? '').trim();
  const rawArtist = String(track?.artist ?? '').trim();
  const title = stripTranslationSuffix(rawTitle).normalize('NFKC');
  const artist = stripTranslationSuffix(rawArtist).normalize('NFKC');
  const queries = [];

  const push = (value) => {
    const text = String(value ?? '').trim();
    if (text && !queries.includes(text)) queries.push(text);
  };

  const parts = splitArtists(artist).map((p) => stripTranslationSuffix(p));
  if (title && parts.length > 0 && parts[0]) {
    push(`${title} ${parts[0]}`);
  }
  if (title) push(title);
  if (rawTitle && rawArtist) push(`${rawTitle} ${rawArtist}`);

  return queries.slice(0, limit);
}

/** Convert untimed plain lyrics into an estimated timed LRC document. */
export function plainToEstimatedLrc(plain, durationMs) {
  const lines = String(plain ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';

  const startMs = Math.max(1500, Math.round(durationMs * 0.06)) || 1500;
  const endMs = durationMs > 0
    ? Math.max(startMs + 1000, Math.round(durationMs * 0.96))
    : startMs + lines.length * 4000;
  const span = Math.max(1000, endMs - startMs);
  const step = span / lines.length;

  return `${lines.map((line, index) => `${formatLrcTimestamp(startMs + index * step)}${line}`).join('\n')}\n`;
}

function lrcWordStamp(ms) {
  return formatLrcTimestamp(ms, { open: '<', close: '>' });
}

function syllableLineToLrc(lineStart, lineEnd, words) {
  if (!words.length) return null;
  const tagged = words.map((word) => `${lrcWordStamp(word.at)}${word.text}`).join('');
  return `${formatLrcTimestamp(lineStart)}${tagged}${lrcWordStamp(lineEnd)}`;
}

function stripTimingTokens(text, pattern) {
  return String(text ?? '').replace(pattern, '').replace(/\s+/g, ' ').trim();
}

/**
 * Unified converter for `[lineStart,lineDuration]` syllable-timed formats.
 * @param {string} text
 * @param {{ tokenRegex: RegExp, stripRegex: RegExp, offsetMode: 'absolute' | 'relative' | 'auto' }} options
 */
function convertSyllableLines(text, { tokenRegex, stripRegex, offsetMode }) {
  const out = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const match = rawLine.trim().match(/^\[(\d+),(\d+)\](.*)$/);
    if (!match) continue;

    const lineStart = Number(match[1]);
    const lineEnd = lineStart + Number(match[2]);
    const rawTokens = [];
    for (const token of match[3].matchAll(tokenRegex)) {
      if (!token[3].trim()) continue;
      rawTokens.push({ offset: Number(token[1]), text: token[3] });
    }

    const isRelative =
      offsetMode === 'relative'
      || (offsetMode === 'auto' && rawTokens.length > 0 && lineStart > 0 && rawTokens[0].offset < lineStart);

    const words = rawTokens.map((t) => ({
      at: isRelative ? lineStart + t.offset : t.offset,
      text: t.text,
    }));

    const built = syllableLineToLrc(lineStart, lineEnd, words);
    if (built) {
      out.push(built);
    } else {
      const plain = stripTimingTokens(match[3], stripRegex);
      if (plain) out.push(`${formatLrcTimestamp(lineStart)}${plain}`);
    }
  }
  return out.length ? `${out.join('\n')}\n` : '';
}

/** Convert NetEase YRC into enhanced LRC (absolute syllable timestamps). */
export function yrcToLrc(text) {
  return convertSyllableLines(text, {
    tokenRegex: /\((\d+),(\d+),\d+\)([^()]*)/g,
    stripRegex: /\([^)]*\)/g,
    offsetMode: 'absolute',
  });
}

/**
 * Convert Kugou KRC into enhanced LRC.
 * Auto-detects relative (`<0,403,0>`) vs absolute (`<15278,403,0>`) syllable offsets.
 */
export function krcToLrc(text) {
  return convertSyllableLines(text, {
    tokenRegex: /<(\d+),(\d+),\d+>([^<]*)/g,
    stripRegex: /<[^>]*>/g,
    offsetMode: 'auto',
  });
}

/** Convert Qishui rich karaoke format into enhanced LRC (line-relative offsets). */
export function qishuiRichToLrc(content) {
  return convertSyllableLines(content, {
    tokenRegex: /<(\d+),(\d+),\d+>([^<]*)/g,
    stripRegex: /<[^>]*>/g,
    offsetMode: 'relative',
  });
}

const KRC_KEY = Buffer.from([
  0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69,
]);

/** Decrypt a base64 KRC payload. */
export function decodeKrcBase64(base64) {
  let buffer;
  try {
    buffer = Buffer.from(String(base64 ?? ''), 'base64');
  } catch {
    return '';
  }
  if (buffer.length <= 4) return '';
  const data = Buffer.from(buffer.subarray(4));
  for (let i = 0; i < data.length; i += 1) data[i] ^= KRC_KEY[i % KRC_KEY.length];
  for (const attempt of [zlib.inflateSync, zlib.inflateRawSync, zlib.unzipSync]) {
    try {
      return attempt(data).toString('utf8');
    } catch {
      /* try next framing */
    }
  }
  return '';
}
