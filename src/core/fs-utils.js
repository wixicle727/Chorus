/**
 * Atomic file-system helpers hardened for Windows (AV / indexer lock contention).
 */

import fs from 'node:fs';
import path from 'node:path';

let tempCounter = 0;

const RETRYABLE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * Write JSON atomically via a unique temp file in the same directory, with a
 * short synchronous retry loop for transient Windows rename locks.
 */
export function writeJsonAtomic(filePath, data, { indent = 2 } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  tempCounter = (tempCounter + 1) % 1_000_000;
  const tmp = `${filePath}.${process.pid}.${tempCounter}.tmp`;
  const payload = `${JSON.stringify(data, null, indent)}\n`;

  try {
    fs.writeFileSync(tmp, payload, 'utf8');
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.renameSync(tmp, filePath);
        return;
      } catch (err) {
        lastErr = err;
        if (!RETRYABLE_CODES.has(err?.code) || attempt === 3) break;
        // Brief busy-wait (5ms * attempt) to let transient Windows handle close.
        const until = Date.now() + 5 * (attempt + 1);
        while (Date.now() < until) { /* wait */ }
      }
    }
    // Final fallback: direct write if rename remained blocked by AV.
    if (lastErr && RETRYABLE_CODES.has(lastErr.code)) {
      fs.writeFileSync(filePath, payload, 'utf8');
      return;
    }
    throw lastErr;
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
    } catch {
      /* best-effort cleanup */
    }
  }
}

/** Validate a 16-hex-char cache hash so it can never traverse directories. */
export function isValidCacheHash(hash) {
  return typeof hash === 'string' && /^[0-9a-f]{16}$/.test(hash);
}
