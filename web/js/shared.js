/**
 * Shared browser-side security and formatting helpers used by the control panel
 * and both OBS overlays.
 */

/** Return `url` only if it is a safe image source (`https:`, `http:`, or `data:image/`). */
export function safeImageUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[a-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    /* invalid URL */
  }
  return '';
}

/** Return `url` only if it uses `http:` or `https:` (safe for `<a href>`). */
export function safeExternalUrl(url) {
  if (typeof url !== 'string') return '';
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    /* invalid URL */
  }
  return '';
}

/** Escape a validated image URL for safe interpolation inside CSS `url("...")`. */
export function escapeCssUrl(url) {
  const safe = safeImageUrl(url);
  if (!safe) return '';
  return safe.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r|\n/g, '');
}
