/**
 * Verification tests for Chorus security hardening,
 * bug fixes, and architectural redesign.
 *
 *   node test/remake.js
 */

import { strict as assert } from 'node:assert';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSafePath, isLoopbackOrigin, isAllowedLocalRequest, isSafeHttpUrl } from '../src/core/security.js';
import { isValidCacheHash } from '../src/core/fs-utils.js';
import { deepMerge, applyPatch, DEFAULTS, platformForAppId } from '../src/config.js';
import { parseLrc } from '../src/core/lrc.js';
import { krcToLrc } from '../src/providers/index.js';
import { createRegistry, resolveLyrics } from '../src/core/match.js';
import { selectSession, PlaybackStatus, PlaybackType } from '../src/core/bridge.js';
import { Engine } from '../src/core/engine.js';
import { Store } from '../src/core/store.js';
import { createServer } from '../src/core/server.js';
import { collectMessages } from './helpers/ws-client.js';

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  \u001b[32m\u2713\u001b[0m ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  \u001b[31m\u2717\u001b[0m ${name} — ${err.message}`);
  }
}

function section(title) {
  console.log(`\n\u001b[1m${title}\u001b[0m`);
}

section('Security hardening');

await check('resolveSafePath blocks sibling-directory prefix bypass', () => {
  const base = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
  assert.equal(resolveSafePath(base, '../web-secret/file.txt'), null);
  assert.equal(resolveSafePath(base, '../../package.json'), null);
  assert.ok(resolveSafePath(base, 'js/shared.js')?.endsWith(path.join('web', 'js', 'shared.js')));
});

await check('isValidCacheHash rejects traversal strings and accepts 16-hex hashes', () => {
  assert.equal(isValidCacheHash('0123456789abcdef'), true);
  assert.equal(isValidCacheHash('..\\config'), false);
  assert.equal(isValidCacheHash('../config'), false);
  assert.equal(isValidCacheHash('ABCDEF0123456789'), false);
  assert.equal(isValidCacheHash('short'), false);
});

await check('isAllowedLocalRequest blocks cross-origin and cross-site requests', () => {
  assert.equal(isLoopbackOrigin('http://127.0.0.1:6727'), true);
  assert.equal(isLoopbackOrigin('http://localhost:6727'), true);
  assert.equal(isLoopbackOrigin('https://evil.example'), false);
  assert.equal(isAllowedLocalRequest({ headers: {} }), true);
  assert.equal(isAllowedLocalRequest({ headers: { origin: 'http://127.0.0.1:6727' } }), true);
  assert.equal(isAllowedLocalRequest({ headers: { origin: 'https://evil.example' } }), false);
  assert.equal(isAllowedLocalRequest({ headers: { 'sec-fetch-site': 'cross-site' } }), false);
  assert.equal(isAllowedLocalRequest({ headers: { 'sec-fetch-site': 'same-origin' } }), true);
  assert.equal(isSafeHttpUrl('https://github.com/wixicle727/Chorus'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
});

await check('deepMerge / applyPatch blocks prototype pollution', () => {
  const malicious = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}}}');
  const merged = deepMerge({ a: 1 }, malicious);
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).polluted2, undefined);
  assert.equal(merged.a, 1);
  const patched = applyPatch(DEFAULTS, malicious);
  assert.equal(({}).polluted, undefined);
  assert.equal(patched.server.port, DEFAULTS.server.port);
});

section('LRC, KRC & platform matching fixes');

await check('parseLrc preserves lyric text containing ] and full-width brackets', () => {
  const doc = parseLrc('[00:10.00]Hello [echo]\n［00:15.50］World ［live］');
  assert.equal(doc.lines.length, 2);
  assert.equal(doc.lines[0].text, 'Hello [echo]');
  assert.equal(doc.lines[1].text, 'World ［live］');
});

await check('krcToLrc handles both relative and absolute syllable offsets', () => {
  const rel = krcToLrc('[15278,3319]<0,403,0>雨<560,403,0>下');
  assert.equal(rel, '[00:15.27]<00:15.27>雨<00:15.83>下<00:18.59>\n');
  const abs = krcToLrc('[15278,3319]<15278,403,0>雨<15838,403,0>下');
  assert.equal(abs, '[00:15.27]<00:15.27>雨<00:15.83>下<00:18.59>\n');
});

await check('platformForAppId matches most specific needle first', () => {
  assert.equal(platformForAppId('YouTube Music')?.id, 'youtube-music');
  assert.equal(platformForAppId('YouTube')?.id, 'youtube');
  assert.equal(platformForAppId('Spotify.exe')?.id, 'spotify');
});

section('Matcher & session selection fixes');

await check('resolveLyrics deduplicates winner from alternatives and stops redundant Pass 1 fetches', async () => {
  let fetches = 0;
  const provider = {
    id: 'lrclib',
    label: 'LRCLIB',
    async search() {
      return [
        { key: 'a1', title: 'Song', artist: 'Artist', album: '', durationMs: 200000 },
        { key: 'a2', title: 'Song', artist: 'Artist', album: '', durationMs: 201000 },
      ];
    },
    async fetchLyrics(c) {
      fetches += 1;
      return { rawLyric: `[00:01.00]Lyrics for ${c.key}`, rawTranslation: null };
    },
  };
  const registry = createRegistry([provider]);
  const res = await resolveLyrics(
    registry,
    { title: 'Song', artist: 'Artist', durationMs: 200000 },
    { enabled: ['lrclib'], providerOrder: ['lrclib'], preferredProvider: 'lrclib', minScore: 40, acceptScore: 75 },
  );
  assert.equal(res.status, 'matched');
  assert.equal(fetches, 1, `expected 1 fetch, got ${fetches}`);
  assert.equal(res.alternatives.some((c) => c.key === res.candidate.key), false);
});

await check('selectSession honours strategy="current" with explicit currentSessionId', () => {
  const sessions = [
    {
      appId: 'Spotify.exe',
      platformId: 'spotify',
      title: 'Spotify Track',
      artist: 'A',
      durationMs: 180000,
      playbackStatus: PlaybackStatus.PAUSED,
      playbackType: PlaybackType.MUSIC,
      lastUpdatedAt: 1000,
    },
    {
      appId: 'AppleMusic.exe',
      platformId: 'apple-music',
      title: 'Apple Track',
      artist: 'B',
      durationMs: 180000,
      playbackStatus: PlaybackStatus.PLAYING,
      playbackType: PlaybackType.MUSIC,
      lastUpdatedAt: 2000,
    },
  ];
  const autoPick = selectSession(sessions, { source: { primaryPlatform: 'spotify', strategy: 'auto' } }, 'AppleMusic.exe');
  assert.equal(autoPick.appId, 'Spotify.exe');
  const currentPick = selectSession(sessions, { source: { primaryPlatform: 'spotify', strategy: 'current' } }, 'AppleMusic.exe');
  assert.equal(currentPick.appId, 'AppleMusic.exe');
});

section('Engine & HTTP/WS server hardening');

await check('Engine does not poison coverCache with null during track-searching', () => {
  const cfg = applyPatch(DEFAULTS, {});
  const store = new Store(cfg);
  const engine = new Engine(cfg, store);
  engine.state.track = { appId: 'app', title: 'Test', artist: 'Artist', durationMs: 180000 };
  engine.currentTrackId = '0123456789abcdef';
  engine.snapshot({ full: true });
  assert.equal(engine.coverCache.has('0123456789abcdef'), false);
});

await check('HTTP server blocks CSRF mutations and traversal cache deletions, and scopes now-playing WS', async () => {
  let cfg = applyPatch(DEFAULTS, {});
  const store = new Store(cfg);
  const engine = new Engine(cfg, store);
  engine.state.lines = [{ timeMs: 0, endMs: 4000, text: 'Secret lyric line', translation: null }];
  const api = createServer({
    engine,
    store,
    getConfig: () => cfg,
    setConfig: (next) => { cfg = next; },
  });
  const addr = await api.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // CSRF blocked
    const csrfRes = await fetch(`${base}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ window: { offsetMs: 500 } }),
    });
    assert.equal(csrfRes.status, 403);

    // Invalid cache hash blocked
    const badHashRes = await fetch(`${base}/api/cache/..%5Cconfig`, { method: 'DELETE' });
    assert.equal(badHashRes.status, 400);

    // Scoped now-playing WS omits lyric lines
    const { messages } = await collectMessages(`ws://127.0.0.1:${addr.port}/ws?role=overlay&scope=now-playing`, { waitMs: 250 });
    const stateMsg = messages.find((m) => m.type === 'state');
    assert.ok(stateMsg, 'expected initial state message');
    assert.equal(stateMsg.lyrics?.lines, undefined, 'now-playing scope must not receive lyrics.lines');
  } finally {
    await api.close();
  }
});

console.log(`\n${failed === 0 ? `\u001b[32mAll ${passed} checks passed\u001b[0m` : `\u001b[31m${failed} failed\u001b[0m, ${passed} passed`}`);
process.exit(failed === 0 ? 0 : 1);
