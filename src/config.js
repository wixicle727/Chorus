/**
 * Application configuration, platform definitions, and safe config merging.
 */

import fs from 'node:fs';

import { ROOT, VERSION, CONFIG_PATH } from './core/paths.js';
import { writeJsonAtomic } from './core/fs-utils.js';

export { ROOT, VERSION };

/** Music platforms we can recognise from a Windows SMTC app id (AUMID). */
export const PLATFORMS = [
  {
    id: 'spotify',
    name: 'Spotify',
    match: ['spotify'],
    prefer: ['lrclib', 'netease', 'qq', 'kugou'],
  },
  {
    id: 'apple-music',
    name: 'Apple Music / iTunes',
    match: ['applemusic', 'itunes', 'music.ui', 'appleinc.applemusic'],
    prefer: ['lrclib', 'qq', 'netease', 'kugou'],
  },
  {
    id: 'deezer',
    name: 'Deezer',
    match: ['deezer'],
    prefer: ['lrclib', 'netease', 'qq', 'kugou'],
  },
  {
    id: 'youtube-music',
    name: 'YouTube Music',
    match: ['youtube music', 'youtubemusic', 'youtube-music'],
    prefer: ['lrclib', 'qq', 'netease', 'kugou'],
  },
  {
    id: 'youtube',
    name: 'YouTube (browser)',
    match: ['youtube'],
    prefer: ['lrclib', 'qq', 'netease', 'kugou'],
  },
  {
    id: 'netease',
    name: 'NetEase Cloud Music (网易云音乐)',
    match: ['cloudmusic', 'netease', 'orpheus'],
    prefer: ['netease', 'qq', 'kugou', 'lrclib'],
  },
  {
    id: 'qqmusic',
    name: 'QQ Music (QQ音乐)',
    match: ['qqmusic', 'tencent.qqmusic', 'qqmusic.exe'],
    prefer: ['qq', 'netease', 'kugou', 'lrclib'],
  },
  {
    id: 'kugou',
    name: 'Kugou (酷狗音乐)',
    match: ['kugou', 'kugoumusic'],
    prefer: ['kugou', 'qq', 'netease', 'lrclib'],
  },
  {
    id: 'kuwo',
    name: 'Kuwo (酷我音乐)',
    match: ['kuwo'],
    prefer: ['kugou', 'qq', 'netease', 'lrclib'],
  },
  {
    id: 'foobar',
    name: 'foobar2000',
    match: ['foobar'],
    prefer: ['lrclib', 'netease', 'qq', 'kugou'],
  },
  {
    id: 'aimp',
    name: 'AIMP',
    match: ['aimp'],
    prefer: ['lrclib', 'netease', 'qq', 'kugou'],
  },
  {
    id: 'vlc',
    name: 'VLC',
    match: ['vlc'],
    prefer: ['lrclib', 'netease', 'qq', 'kugou'],
  },
  {
    id: 'musicbee',
    name: 'MusicBee',
    match: ['musicbee'],
    prefer: ['lrclib', 'netease', 'qq', 'kugou'],
  },
  {
    id: 'mpv',
    name: 'mpv',
    match: ['mpv'],
    prefer: ['lrclib', 'netease', 'qq', 'kugou'],
  },
  {
    id: 'browser',
    name: 'Web browser (Chrome / Edge / Firefox)',
    match: ['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'zen'],
    prefer: ['lrclib', 'qq', 'netease', 'kugou'],
  },
  {
    id: 'other',
    name: 'Anything else (generic)',
    match: [],
    prefer: ['lrclib', 'netease', 'qq', 'kugou'],
  },
];

export const PLATFORM_IDS = PLATFORMS.map((p) => p.id);

export const PROVIDER_IDS = ['lrclib', 'netease', 'qq', 'kugou', 'qishui'];

export const PROVIDER_LABELS = {
  lrclib: 'LRCLIB',
  netease: 'NetEase Cloud Music',
  qq: 'QQ Music',
  kugou: 'Kugou',
  qishui: 'Qishui Music',
};

/** Accepted values for `lyrics.sortBy`; anything else falls back to `title`. */
export const LYRICS_SORT_MODES = ['title', 'artist', 'score'];

/** Interface languages the panel and both overlays ship. */
export const LANGUAGES = [
  { id: 'en', label: 'English' },
  { id: 'zh-Hans', label: '简体中文' },
  { id: 'zh-Hant', label: '繁體中文' },
];

export const LANGUAGE_IDS = LANGUAGES.map((language) => language.id);

/**
 * Map whatever a config file (or a person) wrote to one of `LANGUAGE_IDS`.
 * Mirrors `normaliseLanguage` in web/js/i18n.js.
 */
export function normaliseLanguage(value) {
  const raw = String(value ?? '').trim().toLowerCase().replace(/_/g, '-');
  if (!raw) return 'en';
  if (raw === 'en' || raw.startsWith('en-')) return 'en';
  if (raw.includes('hant') || raw.endsWith('-tw') || raw.endsWith('-hk') || raw.endsWith('-mo')) return 'zh-Hant';
  if (raw === 'zh' || raw.includes('hans') || raw.startsWith('zh-')) return 'zh-Hans';
  return 'en';
}

export const DEFAULTS = {
  server: {
    port: 6727,
  },
  app: {
    autostart: false,
    openControlOnStart: false,
    language: 'en',
    themeColor: '#7cc8ff',
    setupCompleted: false,
  },
  smtc: {
    url: 'http://127.0.0.1:5000',
    pollIntervalMs: 2000,
    bridge: {
      managed: true,
      port: 5000,
    },
  },
  source: {
    primaryPlatform: 'spotify',
    strategy: 'auto',
    maxTrackSeconds: 3600,
  },
  lyrics: {
    enabled: PROVIDER_IDS.slice(),
    providerOrder: PROVIDER_IDS.slice(),
    preferredProvider: 'lrclib',
    acceptScore: 75,
    sortBy: 'title',
    minScore: 40,
    durationToleranceMs: 8000,
    searchTimeoutMs: 6000,
    collectAlternatives: true,
    fallback: {
      enabled: false,
      minScore: 85,
    },
  },
  cache: {
    durationToleranceMs: 3000,
    maxEntries: 500,
    ttlDays: 60,
  },
  overlay: {
    visibleLines: 3,
    lineHeightPx: 100,
    fontFamily: '"Segoe UI", "Microsoft YaHei UI", "Meiryo", system-ui, sans-serif',
    lineScale: 1,
    activeMainScale: 1.9,
    inactiveMainScale: 0.95,
    activeSubScale: 1.25,
    inactiveSubScale: 0.64,
    alignment: 'center',
    showTranslation: true,
    translationAsMain: false,
    hideTranslationOnInstrumental: true,
    colorMain: '#ffffff',
    colorSub: '#e0e0e0',
    colorActive: '#ffffff',
    karaoke: false,
    karaokeColor: '#4cc2ff',
    karaokeColorMode: 'custom',
    surface: 'glass',
    glassBlurPx: 26,
    glassOpacity: 0.58,
    glassTextOpacity: 0.78,
    glassRadiusPx: 26,
    glassInsetPx: 10,
    shadow: 3,
    uppercase: false,
    idleOpacity: 0.55,
    leadInText: '',
    hideOnPause: false,
    hideWhenNoLyrics: false,
    showPlaceholder: true,
  },
  nowPlaying: {
    showTitle: true,
    showArtist: true,
    showProgress: true,
    showCover: true,
    showTimes: true,
    showPausedState: true,
    hideOnPause: false,
    hideWhenIdle: true,
    plateStyle: 'cover',
    surface: 'glass',
    widthPx: 500,
    fontSizePx: 18,
    textAlign: 'left',
    borderRadiusPx: 20,
    colorTitle: '#ffffff',
    colorArtist: '#e0e0e0',
    colorProgress: '#ffffff',
    colorAccent: '#4cc2ff',
    blurBackground: true,
  },
  window: {
    offsetMs: 0,
  },
};

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Prototype-pollution-safe deep merge. */
export function deepMerge(base, override) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  if (!isPlainObject(override)) return out;
  for (const [key, value] of Object.entries(override)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (isPlainObject(value) && isPlainObject(base?.[key])) {
      out[key] = deepMerge(base[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/** Clamp and validate all sensitive configuration fields in one place. */
function normalizeConfig(merged) {
  merged.server.port = Math.round(clamp(merged.server.port, 1, 65535, DEFAULTS.server.port));
  merged.smtc.pollIntervalMs = Math.round(clamp(merged.smtc.pollIntervalMs, 100, 5000, DEFAULTS.smtc.pollIntervalMs));
  if (merged.smtc.bridge) {
    merged.smtc.bridge.port = Math.round(clamp(merged.smtc.bridge.port, 1, 65535, DEFAULTS.smtc.bridge.port));
  }

  merged.lyrics.enabled = (Array.isArray(merged.lyrics.enabled) ? merged.lyrics.enabled : PROVIDER_IDS)
    .filter((id) => PROVIDER_IDS.includes(id));
  if (merged.lyrics.enabled.length === 0) merged.lyrics.enabled = ['lrclib'];

  if (Array.isArray(merged.lyrics.providerOrder)) {
    const valid = merged.lyrics.providerOrder.filter((id) => PROVIDER_IDS.includes(id));
    for (const id of PROVIDER_IDS) {
      if (!valid.includes(id)) valid.push(id);
    }
    merged.lyrics.providerOrder = valid;
  } else {
    merged.lyrics.providerOrder = PROVIDER_IDS.slice();
  }

  if (!LYRICS_SORT_MODES.includes(merged.lyrics.sortBy)) merged.lyrics.sortBy = 'title';
  merged.lyrics.acceptScore = clamp(merged.lyrics.acceptScore, 0, 100, DEFAULTS.lyrics.acceptScore);
  merged.lyrics.minScore = clamp(merged.lyrics.minScore, 0, 100, DEFAULTS.lyrics.minScore);
  merged.lyrics.searchTimeoutMs = Math.round(clamp(merged.lyrics.searchTimeoutMs, 1000, 30000, DEFAULTS.lyrics.searchTimeoutMs));
  merged.lyrics.durationToleranceMs = Math.round(clamp(merged.lyrics.durationToleranceMs, 0, 60000, DEFAULTS.lyrics.durationToleranceMs));
  if (merged.lyrics.fallback) {
    merged.lyrics.fallback.minScore = clamp(merged.lyrics.fallback.minScore, 0, 100, DEFAULTS.lyrics.fallback.minScore);
  }

  merged.overlay.karaokeColorMode = merged.overlay.karaokeColorMode === 'cover' ? 'cover' : 'custom';
  merged.overlay.surface = ['solid', 'glass', 'white-glass'].includes(merged.overlay.surface)
    ? merged.overlay.surface
    : 'glass';
  merged.overlay.glassBlurPx = Math.round(clamp(merged.overlay.glassBlurPx, 0, 64, DEFAULTS.overlay.glassBlurPx));
  merged.overlay.glassOpacity = clamp(merged.overlay.glassOpacity, 0, 0.95, DEFAULTS.overlay.glassOpacity);
  merged.overlay.glassTextOpacity = clamp(merged.overlay.glassTextOpacity, 0.2, 1, DEFAULTS.overlay.glassTextOpacity);
  merged.overlay.glassRadiusPx = Math.round(clamp(merged.overlay.glassRadiusPx, 0, 64, DEFAULTS.overlay.glassRadiusPx));
  merged.overlay.glassInsetPx = Math.round(clamp(merged.overlay.glassInsetPx, 0, 48, DEFAULTS.overlay.glassInsetPx));
  merged.nowPlaying.surface = merged.nowPlaying.surface === 'solid' ? 'solid' : 'glass';

  merged.app.language = normaliseLanguage(merged.app.language);
  merged.app.setupCompleted = Boolean(merged.app.setupCompleted);
  if (!/^#[0-9a-f]{6}$/i.test(String(merged.app.themeColor ?? ''))) {
    merged.app.themeColor = DEFAULTS.app.themeColor;
  }
  return merged;
}

export function configPath() {
  return CONFIG_PATH;
}

export function loadConfig() {
  let stored = {};
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      stored = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    }
  } catch (err) {
    console.warn('[config] ignoring unreadable data/config.json:', err.message);
    stored = {};
  }
  return normalizeConfig(deepMerge(DEFAULTS, stored));
}

export function saveConfig(cfg) {
  writeJsonAtomic(CONFIG_PATH, cfg);
}

/** Merge a partial patch into a config object, clamping and normalising as loadConfig does. */
export function applyPatch(cfg, patch) {
  return normalizeConfig(deepMerge(cfg, patch));
}

export function platformById(id) {
  return PLATFORMS.find((p) => p.id === id) ?? null;
}

/**
 * Pre-flattened and pre-sorted (needle, platform) list, longest needle first,
 * so specific substrings (e.g. `youtube music`) always beat shorter ones (`youtube`)
 * without re-sorting on every SMTC poll.
 */
const PLATFORM_MATCHERS = PLATFORMS
  .flatMap((platform) => platform.match.filter(Boolean).map((needle) => ({ needle: needle.toLowerCase(), platform })))
  .sort((a, b) => b.needle.length - a.needle.length);

/** Resolve a Windows SMTC app id to one of our platform descriptors. */
export function platformForAppId(appId) {
  if (!appId) return null;
  const lower = String(appId).toLowerCase();
  for (const { needle, platform } of PLATFORM_MATCHERS) {
    if (lower.includes(needle)) return platform;
  }
  return null;
}

export function platformLabel(appId) {
  const platform = platformForAppId(appId);
  return platform ? platform.name : 'Unknown source';
}
