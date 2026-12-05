/**
 * Security helpers for the local HTTP + WebSocket server:
 *   - Safe static file path resolution (blocks sibling-prefix bypasses and traversal)
 *   - Loopback Origin / Sec-Fetch-Site validation (blocks CSRF & CSWSH)
 *   - Safe URL scheme validation
 */

import path from 'node:path';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * Resolve `relativePath` inside `baseDir` and return the resolved absolute path,
 * or `null` if the path escapes `baseDir` (including sibling-prefix tricks like
 * `../web-secret`).
 */
export function resolveSafePath(baseDir, relativePath) {
  const normalizedBase = path.resolve(baseDir);
  const candidate = path.resolve(normalizedBase, relativePath);
  const rel = path.relative(normalizedBase, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return candidate;
}

/** True when `origin` parses as an http(s) loopback origin (127.0.0.1 / localhost / ::1). */
export function isLoopbackOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Guard state-mutating HTTP requests and WebSocket upgrades against cross-site
 * browser requests (CSRF / CSWSH).
 *
 * Non-browser clients (Node tests, curl, `--quit`, OBS) omit `Origin` and
 * `Sec-Fetch-Site` and are allowed. Browser requests from non-loopback origins
 * or with `Sec-Fetch-Site: cross-site` are rejected.
 */
export function isAllowedLocalRequest(req) {
  const origin = req.headers?.origin;
  if (origin && !isLoopbackOrigin(origin)) {
    return false;
  }
  const fetchSite = String(req.headers?.['sec-fetch-site'] ?? '').toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'same-site' && fetchSite !== 'none') {
    return false;
  }
  return true;
}

/** True when `url` uses an allowed web URL scheme (`http:` or `https:`). */
export function isSafeHttpUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
