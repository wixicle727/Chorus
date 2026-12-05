/**
 * Shared lyric-provider helpers: query building, plain-LRC estimation, and
 * syllable-level karaoke format converters (YRC, KRC, Qishui) -> enhanced LRC.
 */

import zlib from 'node:zlib';
import { formatLrcTimestamp } from '../core/lrc.js';
import { splitArtists } from '../core/utils.js';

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
