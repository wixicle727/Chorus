/**
 * Single source of truth for application root, version, and runtime data paths.
 *
 * Preference order for runtime data:
 *   1. CHORUS_DATA_DIR                explicit override (tray helper and tests)
 *   2. data/ beside the executable    installed and portable case
 *   3. %LOCALAPPDATA%\Chorus\data     fallback for read-only install locations
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isEmbedded, readEmbedded } from './embedded.js';

/** Where `src/` lives in a source checkout or unpacked executable cache. */
const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The application root.
 * Inside a bundled executable, use the executable's folder so `data/` stays portable.
 */
export const ROOT = isEmbedded() ? path.dirname(process.execPath) : path.resolve(SRC_DIR, '..');

/** Application version, resolved once from embedded or on-disk package.json. */
export const VERSION = (() => {
  const sources = [];
  try {
    const embedded = readEmbedded('package.json', 'utf8');
    if (embedded) sources.push(embedded);
  } catch {
    /* not embedded */
  }
  try {
    sources.push(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  } catch {
    /* no package.json beside executable */
  }
  for (const text of sources) {
    try {
      const parsed = JSON.parse(text);
      if (parsed.version) return parsed.version;
    } catch {
      /* try next source */
    }
  }
  return '0.0.0';
})();

function localAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

/** True when the directory can be created and written to. */
function isWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.chorus-write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveDataDir() {
  const override = process.env.CHORUS_DATA_DIR;
  if (override) return override;

  const beside = path.join(ROOT, 'data');
  if (isWritable(beside)) return beside;

  try {
    const fallback = path.join(localAppData(), 'Chorus', 'data');
    if (isWritable(fallback)) return fallback;
  } catch {
    /* fall through */
  }

  return beside;
}

/** Absolute path to the runtime data folder. */
export const DATA_DIR = resolveDataDir();

export const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const LOG_DIR = path.join(DATA_DIR, 'logs');
export const HISTORY_PATH = path.join(DATA_DIR, 'history.json');
export const OVERRIDES_PATH = path.join(DATA_DIR, 'overrides.json');
export const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
export const PID_FILE = path.join(DATA_DIR, '.chorus.pid');
export const INDEX_PATH = path.join(CACHE_DIR, 'index.json');

/** Create the folders on first use. Never throws: a missing folder is recoverable. */
export function ensureDataDirs() {
  for (const dir of [DATA_DIR, CACHE_DIR, LOG_DIR]) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* the caller degrades gracefully */
    }
  }
}
