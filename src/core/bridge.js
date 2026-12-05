/**
 * Client for nuttylmao/smtc-bridge and session-selection logic.
 */

import { fetchWithTimeout } from './utils.js';
import { platformForAppId, platformLabel } from '../config.js';

/** PlaybackStatus enum from SMTC. */
export const PlaybackStatus = {
  CLOSED: 0,
  OPENED: 1,
  CHANGING: 2,
  STOPPED: 3,
  PLAYING: 4,
  PAUSED: 5,
};

/** PlaybackType enum from SMTC. */
export const PlaybackType = {
  UNKNOWN: 0,
  MUSIC: 1,
  VIDEO: 2,
  IMAGE: 3,
};

export class BridgeClient {
  constructor(config) {
    this.baseUrl = String(config.smtc?.url ?? 'http://127.0.0.1:5000').replace(/\/+$/, '');
    this.timeoutMs = 4000;
  }

  setBaseUrl(url) {
    this.baseUrl = String(url ?? '').replace(/\/+$/, '');
  }

  /** Fetch the raw /now-playing payload. Throws with a friendly message on failure. */
  async fetchNowPlaying() {
    let res;
    try {
      res = await fetchWithTimeout(
        `${this.baseUrl}/now-playing`,
        { headers: { Accept: 'application/json' } },
        this.timeoutMs,
      );
    } catch (err) {
      const e = new Error(
        `smtc-bridge not reachable at ${this.baseUrl} (${err.name === 'TimeoutError' ? 'timed out' : err.message})`,
      );
      e.code = 'BRIDGE_UNREACHABLE';
      throw e;
    }
    if (!res.ok) {
      const e = new Error(`smtc-bridge returned HTTP ${res.status} for /now-playing`);
      e.code = 'BRIDGE_BAD_STATUS';
      throw e;
    }
    return res.json();
  }

  /** Normalise one SMTC session into the shape the rest of the app uses. */
  static normalizeSession(raw) {
    const media = raw?.media_properties ?? {};
    const playback = raw?.playback_info ?? {};
    const timeline = raw?.timeline_properties ?? {};
    const appId = String(raw?.source_app_id ?? '');
    const platform = platformForAppId(appId);

    const positionMs = Number(timeline.Position) || 0;
    const endMs = Number(timeline.EndTime) || 0;
    const startMs = Number(timeline.StartTime) || 0;
    const lastUpdatedRaw = timeline.LastUpdatedTime ?? null;
    const lastUpdatedAt = lastUpdatedRaw ? Date.parse(lastUpdatedRaw) : Number.NaN;

    return {
      appId,
      platformId: platform?.id ?? null,
      platformName: platform ? platform.name : 'Unknown source',
      title: String(media.Title ?? '').trim(),
      artist: String(media.Artist ?? '').trim(),
      album: String(media.AlbumTitle ?? '').trim(),
      albumArtist: String(media.AlbumArtist ?? '').trim(),
      subtitle: String(media.Subtitle ?? '').trim(),
      genres: Array.isArray(media.Genres) ? media.Genres : [],
      thumbnail: typeof media.Thumbnail === 'string' ? media.Thumbnail : null,
      playbackStatus: Number(playback.PlaybackStatus) || 0,
      playbackType: Number(playback.PlaybackType) || 0,
      playbackRate: Number(playback.PlaybackRate) || 1,
      isShuffleActive: Boolean(playback.IsShuffleActive),
      autoRepeatMode: Number(playback.AutoRepeatMode) || 0,
      positionMs,
      startMs,
      endMs,
      durationMs: endMs > startMs ? endMs - startMs : 0,
      lastUpdatedAt: Number.isFinite(lastUpdatedAt) ? lastUpdatedAt : null,
      lastUpdatedRaw,
    };
  }

  /** All sessions, normalised, in the order Windows reported them. */
  async getSessions() {
    const payload = await this.fetchNowPlaying();
    const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
    return {
      payload,
      currentSessionId: payload?.current_session_id ?? null,
      appVersion: payload?.app_version ?? null,
      os: payload?.os ?? null,
      sessions: sessions.map((s) => BridgeClient.normalizeSession(s)),
    };
  }
}

/** True when Windows considers this session to be actively producing sound. */
export function isPlaying(session) {
  return session?.playbackStatus === PlaybackStatus.PLAYING;
}

/** Does this title look like a live stream, video page or browser tab rather than a track? */
export function looksLikeStreamTitle(title) {
  const text = String(title ?? '');
  if (!text.trim()) return true;

  if (/https?:\/\/|www\./i.test(text)) return true;

  const commandTokens = text.match(/[!！][a-z0-9_]{2,}/gi) ?? [];
  if (commandTokens.length >= 2) return true;
  if (commandTokens.length === 1 && /[!！][a-z0-9_]{2,}\s*$/i.test(text)) return true;

  const STREAM_WORDS = /\b(live\s*(now|stream)|streaming|twitch|youtube\s*live|watch\s*live|just\s*chatting|subathon|!?(?:drops?\s*enabled)|new\s*follower|donation|sub\s*goal|raid)\b/i;
  if (STREAM_WORDS.test(text)) return true;

  if ((text.match(/[🍤🔴🎮🎉✨⭐]/gu) ?? []).length >= 2) return true;

  return false;
}

function isPlausibleTrack(session, maxTrackSeconds) {
  if (!session || !session.title) return false;
  if (/^unknown$/i.test(session.title)) return false;
  if (session.playbackType === PlaybackType.IMAGE) return false;
  if (maxTrackSeconds > 0 && session.durationMs > maxTrackSeconds * 1000) return false;
  if (session.durationMs <= 0 && isPlaying(session)) return false;
  if (looksLikeStreamTitle(session.title)) return false;
  return true;
}

/**
 * Pick the session to display lyrics for.
 *
 * Strategy 'auto' (default):
 *   1. configured primary platform (playing or paused)
 *   2. Windows current_session_id (when playing)
 *   3. newest playing plausible session
 *   4. newest music-typed plausible session
 *
 * Strategy 'current':
 *   1. Windows current_session_id (when playing)
 *   2. configured primary platform
 *   3. newest playing / music-typed plausible session
 */
export function selectSession(sessions, config, explicitCurrentSessionId = undefined) {
  const maxTrackSeconds = Number(config?.source?.maxTrackSeconds ?? 3600);
  const primaryId = config?.source?.primaryPlatform ?? 'spotify';
  const strategy = config?.source?.strategy ?? 'auto';
  const currentSessionId = explicitCurrentSessionId !== undefined
    ? explicitCurrentSessionId
    : (config?.__currentSessionId ?? null);

  const plausible = sessions.filter((s) => isPlausibleTrack(s, maxTrackSeconds));
  if (plausible.length === 0) return null;

  const newest = (list) =>
    [...list].sort((a, b) => (b.lastUpdatedAt ?? 0) - (a.lastUpdatedAt ?? 0))[0] ?? null;

  const pickCurrent = () => {
    if (!currentSessionId) return null;
    return plausible.find((s) => s.appId === currentSessionId && isPlaying(s)) ?? null;
  };

  const pickPrimary = () => {
    if (!primaryId || primaryId === 'other') return null;
    const primaryMatches = plausible.filter((s) => s.platformId === primaryId);
    if (primaryMatches.length === 0) return null;
    const playingPrimary = primaryMatches.filter(isPlaying);
    return newest(playingPrimary.length > 0 ? playingPrimary : primaryMatches);
  };

  if (strategy === 'current') {
    const current = pickCurrent();
    if (current) return current;
    const primary = pickPrimary();
    if (primary) return primary;
  } else {
    const primary = pickPrimary();
    if (primary) return primary;
    const current = pickCurrent();
    if (current) return current;
  }

  const playing = plausible.filter(isPlaying);
  if (playing.length > 0) return newest(playing);

  const musicTyped = plausible.filter((s) => s.playbackType === PlaybackType.MUSIC);
  return newest(musicTyped.length > 0 ? musicTyped : plausible);
}

export { platformLabel };
