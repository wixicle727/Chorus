/**
 * LRC / enhanced-LRC parsing and serialization.
 *
 * Internal time unit is MILLISECONDS everywhere in this app.
 */

import { normalizeForMatch } from './utils.js';

// [mm:ss.xxx] or [mm:ss:xx] or [mm:ss] (ASCII or full-width brackets)
const TIME_TAG = /[\[［](\d{1,3}):(\d{1,2})(?:[.:：](\d{1,3}))?[\]］]/g;
// [ar:Artist] and friends
const META_TAG = /^[\[［]([a-zA-Z]{1,10}):(.*)[\]］]$/;
// <mm:ss.xxx> word-level timing inside enhanced LRC
const WORD_TAG = /[<＜]\d{1,3}:\d{1,2}(?:[.:：]\d{1,3})?[>＞]/g;
const WORD_TAG_TEXT = /[<＜](\d{1,3}):(\d{1,2})(?:[.:：](\d{1,3}))?[>＞]([^<＜]*)/g;

/** Unified credit-line matcher covering both Simplified and Traditional Chinese. */
const CREDIT_LINE = /^\s*(?:词|詞|作词|作詞|作曲|编曲|編曲|曲|词曲|詞曲|制作人|製作人|监制|監製|混音|母带|母帶|录音|錄音|录音室|錄音室|配唱|吉他|贝斯|貝斯|鼓|键盘|鍵盤|弦乐|弦樂|和声|和聲|出品|发行|發行|op|sp)\s*[:：]\s*\S/i;

/** Format milliseconds as an LRC timestamp `[mm:ss.xx]` or `<mm:ss.xx>`. */
export function formatLrcTimestamp(ms, { open = '[', close = ']' } = {}) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const m = Math.floor(total / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const cs = Math.floor((total % 1000) / 10);
  return `${open}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}${close}`;
}

/** @returns {{words: Array<{timeMs:number,text:string}>, endsAtMs: number|null}|null} null for plain LRC. */
function parseWordTags(body) {
  WORD_TAG_TEXT.lastIndex = 0;
  const words = [];
  let endsAtMs = null;
  let match;
  while ((match = WORD_TAG_TEXT.exec(body)) !== null) {
    const minutes = Number.parseInt(match[1], 10);
    const seconds = Number.parseInt(match[2], 10);
    const timeMs = minutes * 60000 + seconds * 1000 + fractionToMs(match[3]);
    const text = match[4].replace(/\s+/g, ' ').trim();
    if (text) {
      words.push({ timeMs, text });
      endsAtMs = null;
    } else {
      endsAtMs = timeMs;
    }
  }
  return words.length ? { words, endsAtMs } : null;
}

/** Fractional part: 2 digits = centiseconds, 3 digits = milliseconds, 1 digit = tenths. */
function fractionToMs(fraction) {
  if (!fraction) return 0;
  const digits = String(fraction);
  if (digits.length === 1) return Number(digits) * 100;
  if (digits.length === 2) return Number(digits) * 10;
  return Number(digits.slice(0, 3));
}

/**
 * Parse LRC text into timed lines.
 * @returns {{lines: Array<{timeMs:number,text:string}>, meta: Record<string,string>, offsetMs:number}}
 */
export function parseLrc(text) {
  const result = { lines: [], meta: {}, offsetMs: 0 };
  if (!text || typeof text !== 'string') return result;

  const meta = {};
  let offsetMs = 0;
  const lines = [];

  for (const rawLine of text.split(/\r\n|\n|\r/)) {
    const line = rawLine.trim();
    if (!line) continue;

    // Metadata-only line, e.g. [ar:周杰伦]
    const metaOnly = line.match(META_TAG);
    if (metaOnly && !/^\d/.test(metaOnly[1])) {
      const key = metaOnly[1].toLowerCase();
      const value = metaOnly[2].trim();
      meta[key] = value;
      if (key === 'offset') {
        const parsed = Number.parseInt(value, 10);
        if (Number.isFinite(parsed)) offsetMs = parsed;
      }
      continue;
    }

    // Collect every timestamp on this line and track the exact end of the final time tag.
    // Using TIME_TAG.lastIndex avoids truncating lyric text that contains `]` (e.g. `[echo]`)
    // and properly handles full-width `］` closing brackets.
    TIME_TAG.lastIndex = 0;
    const stamps = [];
    let lastTagEnd = 0;
    let match;
    while ((match = TIME_TAG.exec(line)) !== null) {
      const minutes = Number.parseInt(match[1], 10);
      const seconds = Number.parseInt(match[2], 10);
      stamps.push(minutes * 60000 + seconds * 1000 + fractionToMs(match[3]));
      lastTagEnd = TIME_TAG.lastIndex;
    }
    if (stamps.length === 0) continue;

    const body = line.slice(lastTagEnd);
    const content = body.replace(WORD_TAG, '').replace(/\s+/g, ' ').trim();
    if (!content) continue;

    const syllableTiming = stamps.length === 1 ? parseWordTags(body) : null;

    for (const timeMs of stamps) {
      if (!syllableTiming) {
        lines.push({ timeMs, text: content });
        continue;
      }
      const entry = { timeMs, text: content, words: syllableTiming.words };
      if (Number.isFinite(syllableTiming.endsAtMs)) entry.wordsEndMs = syllableTiming.endsAtMs;
      lines.push(entry);
    }
  }

  lines.sort((a, b) => a.timeMs - b.timeMs);

  result.offsetMs = offsetMs;
  result.meta = meta;
  result.lines = offsetMs
    ? lines.map((l) => ({
        ...l,
        timeMs: Math.max(0, l.timeMs - offsetMs),
        ...(l.words
          ? { words: l.words.map((w) => ({ ...w, timeMs: Math.max(0, w.timeMs - offsetMs) })) }
          : {}),
        ...(Number.isFinite(l.wordsEndMs)
          ? { wordsEndMs: Math.max(0, l.wordsEndMs - offsetMs) }
          : {}),
      }))
    : lines;
  return result;
}

/** Strip leftover metadata rows that some providers leave inside the lyric body. */
function isNoiseLine(text) {
  const t = text.trim();
  if (!t) return true;
  if (CREDIT_LINE.test(t)) return true;
  if (/^(作词|作詞|作曲|编曲|編曲|制作|製作)\s*[:：]?\s*[:\u4e00-\u9fff]/.test(t) && t.length < 30) return true;
  if (/^\s*[\[［].*[\]］]\s*$/.test(t)) return true;
  return false;
}

const INSTRUMENTAL_MARKERS = [
  '纯音乐',
  '此歌曲为没有填词的纯音乐',
  'instrumental',
  'no lyrics',
  '暂无歌词',
];

/** True when a lyric body is a placeholder rather than real lyrics. */
export function isInstrumentalText(text) {
  const t = String(text ?? '').toLowerCase().replace(/[\s\-—–]/g, '');
  if (!t) return true;
  return INSTRUMENTAL_MARKERS.some((m) => t.includes(m.toLowerCase().replace(/[\s\-—–]/g, '')));
}

/**
 * Merge an original LRC and a translation LRC into one line array.
 * @returns {Array<{timeMs:number,text:string,translation:string|null}>}
 */
export function mergeLyrics(originalText, translationText = null) {
  const original = parseLrc(originalText);
  const translation = translationText ? parseLrc(translationText) : { lines: [] };

  const filterNoise = (lines) => lines.filter((l) => !isNoiseLine(l.text));

  const lines = filterNoise(original.lines).map((l) => ({
    timeMs: l.timeMs,
    text: l.text,
    translation: null,
    ...(l.words ? { words: l.words } : {}),
    ...(Number.isFinite(l.wordsEndMs) ? { wordsEndMs: l.wordsEndMs } : {}),
  }));

  const transLines = filterNoise(translation.lines);
  if (transLines.length > 0) {
    const MAX_SHIFT = 1000;
    const used = new Set();
    const pending = [];
    for (const t of transLines) {
      let bestIndex = -1;
      let bestDelta = Number.POSITIVE_INFINITY;
      for (let i = 0; i < lines.length; i += 1) {
        if (used.has(i)) continue;
        const delta = Math.abs(lines[i].timeMs - t.timeMs);
        if (delta < bestDelta) {
          bestDelta = delta;
          bestIndex = i;
        }
      }
      if (bestIndex >= 0 && bestDelta <= MAX_SHIFT) {
        used.add(bestIndex);
        lines[bestIndex].translation = t.text;
      } else {
        pending.push(t);
      }
    }
    for (const t of pending) {
      const existing = lines.find((l) => Math.abs(l.timeMs - t.timeMs) <= 30 && !l.translation);
      if (existing) {
        existing.translation = t.text;
      } else {
        lines.push({ timeMs: t.timeMs, text: t.text, translation: null });
      }
    }
    lines.sort((a, b) => a.timeMs - b.timeMs);
  }

  const deduped = [];
  for (const line of lines) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.text === line.text && line.timeMs - prev.timeMs < 300) {
      if (!prev.translation && line.translation) prev.translation = line.translation;
      continue;
    }
    deduped.push(line);
  }

  return deduped;
}

/** Drop a leading "Title - Artist" line stamped at 00:00 by some providers. */
export function dropTitleHeader(lines, track) {
  if (!Array.isArray(lines) || lines.length < 2 || !track?.title) return lines;
  const [first] = lines;
  if (!first || first.timeMs > 500) return lines;

  const squash = (value) =>
    String(value ?? '')
      .toLowerCase()
      .replace(/[\s\-–—・×*＊,，.。、/／&＆★☆!！?？'"“”()（）[\]]+/g, '');

  const title = squash(track.title);
  const text = squash(first.text);
  if (!title || !text.startsWith(title)) return lines;

  const rest = text.slice(title.length);
  if (!rest) return lines.slice(1);
  const artist = squash(track.artist);
  if (artist && (rest === artist || artist.includes(rest) || rest.includes(artist))) return lines.slice(1);
  return lines;
}

const CREDIT_WINDOW_MS = 20000;

/** Drop writing credits that open a karaoke sheet within the intro window. */
export function dropCreditLines(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return lines;
  return lines.filter((line) => {
    if (!line || line.timeMs > CREDIT_WINDOW_MS) return true;
    return !CREDIT_LINE.test(String(line.text ?? ''));
  });
}

/** Build a lyric document with explicit end times and word end boundaries. */
export function buildLyricDoc(lines, trackDurationMs = 0) {
  const sorted = [...lines].sort((a, b) => a.timeMs - b.timeMs);
  return sorted.map((line, index) => {
    const next = sorted[index + 1];
    let endMs = next ? next.timeMs : line.timeMs + 4000;
    if (!next && trackDurationMs > line.timeMs) endMs = trackDurationMs;
    if (endMs - line.timeMs > 8000) endMs = line.timeMs + 8000;
    if (endMs <= line.timeMs) endMs = line.timeMs + 1000;
    const doc = { timeMs: line.timeMs, endMs, text: line.text, translation: line.translation || null };
    if (line.words && line.words.length) {
      const declaredEnd = Number.isFinite(line.wordsEndMs) ? line.wordsEndMs : endMs;
      doc.words = line.words.map((word, i) => {
        const nextWord = line.words[i + 1];
        const rawEnd = nextWord ? nextWord.timeMs : Math.min(Math.max(declaredEnd, word.timeMs + 1), endMs);
        return { timeMs: word.timeMs, text: word.text, endMs: Math.max(word.timeMs + 1, rawEnd) };
      });
    }
    return doc;
  });
}

/**
 * Index of the active line for a playback position.
 * Returns -1 before the first line. `offsetMs` shifts the whole timeline.
 */
export function activeIndexAt(lines, positionMs, offsetMs = 0) {
  if (!Array.isArray(lines) || lines.length === 0) return -1;
  const t = positionMs + offsetMs;
  if (t < lines[0].timeMs) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let answer = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= t) {
      answer = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return answer;
}

/** Confidence that two lyric line sets describe the same recording. */
export function lyricTextOverlap(aLines, bLines) {
  const bag = new Set(aLines.map((l) => normalizeForMatch(l.text)).filter(Boolean));
  if (bag.size === 0) return 0;
  let hits = 0;
  let total = 0;
  for (const line of bLines) {
    const key = normalizeForMatch(line.text);
    if (!key) continue;
    total += 1;
    if (bag.has(key)) hits += 1;
  }
  return total === 0 ? 0 : hits / total;
}

/** Serialise a lyric document back to plain LRC. */
export function toLrcText(lines, { translation = false } = {}) {
  const out = [];
  for (const line of lines) {
    const stamp = formatLrcTimestamp(line.timeMs);
    out.push(`${stamp}${line.text}`);
    if (translation && line.translation) out.push(`${stamp}${line.translation}`);
  }
  return `${out.join('\n')}\n`;
}
