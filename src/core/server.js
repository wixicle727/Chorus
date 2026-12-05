/**
 * HTTP + WebSocket server.
 *
 * Serves the control panel and OBS overlays from the same origin, exposes the
 * local JSON API with loopback CSRF protection, and broadcasts pre-encoded
 * WebSocket frames scoped per client role/scope.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { ROOT, VERSION, saveConfig, applyPatch, PLATFORMS, PROVIDER_LABELS } from '../config.js';
import { WebSocketServer, encodeFrame, OPCODE } from './websocket.js';
import { webAssets } from './embedded.js';
import { LOG_DIR } from './paths.js';
import { checkForUpdate } from './update.js';
import { stageUpdate, applyStagedUpdate, updateProgress } from './updater.js';
import { buildLyricDoc, mergeLyrics, toLrcText } from './lrc.js';
import { getAutostartStatus, enableAutostart, disableAutostart } from './autostart.js';
import { createRegistry, resolveLyrics } from './match.js';
import { PROVIDERS } from '../providers/index.js';
import { isValidCacheHash } from './fs-utils.js';
import { isAllowedLocalRequest, isSafeHttpUrl, resolveSafePath } from './security.js';

const WEB_DIR = path.join(ROOT, 'web');
const FRESH_CHECK_MS = 60 * 1000;
const webAssetMap = webAssets();
const probeRegistry = createRegistry(PROVIDERS);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

async function readBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch (err) {
        reject(new Error(`invalid JSON body: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Serve a file from web/, refusing anything that escapes the directory.
 */
function serveStatic(res, relativePath, { download = null } = {}) {
  const normalised = String(relativePath).replace(/\\/g, '/').replace(/^\/+/, '');

  const respond = (data, extension) => {
    const headers = {
      'Content-Type': MIME[extension] ?? 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    };
    if (download) headers['Content-Disposition'] = `attachment; filename="${download}"`;
    res.writeHead(200, headers);
    res.end(data);
  };

  const embedded = webAssetMap?.get(normalised);
  if (embedded) {
    respond(embedded, path.extname(normalised).toLowerCase());
    return;
  }

  const target = resolveSafePath(WEB_DIR, normalised);
  if (!target) {
    sendText(res, 403, 'forbidden');
    return;
  }
  fs.readFile(target, (err, data) => {
    if (err) {
      sendText(res, 404, `not found: /${normalised}`);
      return;
    }
    respond(data, path.extname(target).toLowerCase());
  });
}

/** Trim lyric document fields for clients that only care about now-playing metadata. */
function payloadForScope(payload, { role, scope }) {
  if (scope === 'now-playing') {
    const { lyrics, ...rest } = payload;
    return {
      ...rest,
      lyrics: lyrics
        ? { status: lyrics.status, offsetMs: lyrics.offsetMs, lineCount: lyrics.lineCount }
        : undefined,
    };
  }
  if (role === 'overlay' && !payload.full) {
    const { lyrics, ...rest } = payload;
    return { ...rest, lyrics: lyrics ? { ...lyrics, lines: undefined } : undefined };
  }
  return payload;
}

export function createServer({ engine, store, getConfig, setConfig, onShutdown = null }) {
  const ws = new WebSocketServer({ path: '/ws' });
  const clientMeta = new WeakMap();

  ws.onConnection = (connection) => {
    const role = connection.query?.get('role') === 'overlay' ? 'overlay' : 'control';
    const scope = connection.query?.get('scope') === 'now-playing' ? 'now-playing' : 'full';
    const meta = { role, scope };
    clientMeta.set(connection, meta);
    connection.send({ type: 'hello', role, scope, serverTime: Date.now() });
    const initial = engine.snapshot({ full: scope !== 'now-playing' });
    connection.send(payloadForScope({ ...initial, full: true }, meta));
    connection.on('message', (text) => {
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      handleWsCommand(message, connection).catch((err) => {
        connection.send({ type: 'error', message: err.message });
      });
    });
  };

  async function handleWsCommand(message, connection) {
    switch (message?.type) {
      case 'ping':
        connection.send({ type: 'pong', serverTime: Date.now() });
        break;
      case 'refresh':
        await engine.refresh();
        break;
      default:
        break;
    }
  }

  /** Pre-encode each distinct client-scope payload once per broadcast tick. */
  const onEngineState = (_event, payload) => {
    if (ws.size === 0) return;
    const frameCache = new Map();
    for (const client of ws.clients) {
      if (client.closed) continue;
      const meta = clientMeta.get(client) ?? { role: 'control', scope: 'full' };
      const bucket = meta.scope === 'now-playing'
        ? 'now-playing'
        : meta.role === 'overlay' && !payload.full
          ? 'overlay-delta'
          : 'full';
      let frame = frameCache.get(bucket);
      if (!frame) {
        const shaped = payloadForScope(payload, meta);
        frame = encodeFrame(JSON.stringify(shaped), OPCODE.TEXT);
        frameCache.set(bucket, frame);
      }
      client.sendRawFrame(frame);
    }
  };
  engine.subscribe(onEngineState);

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host ?? '127.0.0.1'}`);
    } catch {
      sendText(res, 400, 'bad request');
      return;
    }
    const { pathname } = url;
    const method = req.method ?? 'GET';

    // Guard all state-mutating API endpoints against cross-site browser requests (CSRF).
    if (MUTATING_METHODS.has(method) && !isAllowedLocalRequest(req)) {
      sendJson(res, 403, { ok: false, error: 'cross-origin request blocked' });
      return;
    }

    try {
      // ------------------------------- pages -------------------------------
      if (method === 'GET' && (pathname === '/' || pathname === '/control' || pathname === '/control/')) {
        serveStatic(res, 'control.html');
        return;
      }
      if (method === 'GET' && (pathname === '/overlay' || pathname === '/overlay/')) {
        serveStatic(res, 'overlay.html');
        return;
      }
      if (
        method === 'GET'
        && (pathname === '/nowplaying' || pathname === '/nowplaying/'
          || pathname === '/now-playing' || pathname === '/now-playing/')
      ) {
        serveStatic(res, 'nowplaying.html');
        return;
      }

      // -------------------------------- api --------------------------------
      if (pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          name: 'chorus',
          version: VERSION,
          node: process.version,
          uptimeSeconds: Math.round(process.uptime()),
          wsClients: ws.size,
          dataDir: store.stats().dataDir,
        });
        return;
      }

      if (pathname === '/api/providers') {
        sendJson(res, 200, {
          providers: Object.entries(PROVIDER_LABELS).map(([id, label]) => ({ id, label })),
          platforms: PLATFORMS.map((p) => ({ id: p.id, name: p.name })),
        });
        return;
      }

      if (pathname === '/api/log' && method === 'GET') {
        const logPath = path.join(LOG_DIR, 'chorus.log');
        const requestedLines = Number(url.searchParams.get('lines') ?? 200);
        const maxLines = Math.min(Math.max(requestedLines || 200, 10), 2000);
        try {
          const text = await fsp.readFile(logPath, 'utf8');
          const all = text.split(/\r?\n/);
          sendJson(res, 200, {
            ok: true,
            path: logPath,
            exists: true,
            bytes: Buffer.byteLength(text),
            lines: all.slice(Math.max(0, all.length - maxLines)),
          });
        } catch (err) {
          if (err.code === 'ENOENT') {
            sendJson(res, 200, { ok: true, path: logPath, exists: false, lines: [] });
          } else {
            sendJson(res, 500, { ok: false, error: `could not read the log: ${err.message}` });
          }
        }
        return;
      }

      if (pathname === '/api/update' && method === 'GET') {
        const force = url.searchParams.get('force') === '1';
        const fresh = url.searchParams.get('fresh') === '1';
        const result = await checkForUpdate(fresh && !force ? { maxAgeMs: FRESH_CHECK_MS } : { force });
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/update/progress' && method === 'GET') {
        sendJson(res, 200, { ok: true, ...updateProgress() });
        return;
      }

      if (pathname === '/api/update/apply' && method === 'POST') {
        const staged = await stageUpdate({ pid: process.pid });
        if (!staged.ok) {
          sendJson(res, 400, staged);
          return;
        }
        sendJson(res, 200, staged);
        setTimeout(() => {
          applyStagedUpdate(staged);
          setTimeout(() => {
            if (typeof onShutdown === 'function') onShutdown();
            else process.exit(0);
          }, 400);
        }, 300);
        return;
      }

      if (pathname === '/api/autostart') {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, ...(await getAutostartStatus()) });
          return;
        }
        if (method === 'POST' || method === 'PUT') {
          const body = await readBody(req);
          const result = body?.enabled ? await enableAutostart() : await disableAutostart();
          sendJson(res, result.ok ? 200 : 500, result);
          return;
        }
      }

      if (pathname === '/api/open-external' && method === 'POST') {
        const body = await readBody(req);
        const targetUrl = String(body?.url ?? '').trim();
        if (!isSafeHttpUrl(targetUrl)) {
          sendJson(res, 400, { ok: false, error: 'only http(s) URLs are allowed' });
          return;
        }
        if (process.platform === 'win32') {
          // rundll32 url.dll,FileProtocolHandler opens the OS default browser directly
          // without cmd.exe shell parsing (preserving '&' in query strings safely).
          spawn('rundll32.exe', ['url.dll,FileProtocolHandler', targetUrl], {
            detached: true,
            stdio: 'ignore',
          }).unref();
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/shutdown' && method === 'POST') {
        sendJson(res, 200, { ok: true, message: 'Chorus is shutting down' });
        if (typeof onShutdown === 'function') setTimeout(() => onShutdown(), 120);
        else setTimeout(() => process.exit(0), 120);
        return;
      }

      if (pathname === '/api/config') {
        if (method === 'GET') {
          sendJson(res, 200, getConfig());
          return;
        }
        if (method === 'PUT' || method === 'POST') {
          const patch = await readBody(req);
          const next = applyPatch(getConfig(), patch);
          setConfig(next);
          saveConfig(next);
          engine.updateConfig(next);
          engine.emitState({ reason: 'config', full: true });
          sendJson(res, 200, { ok: true, config: next });
          return;
        }
      }

      if (pathname === '/api/state' && method === 'GET') {
        sendJson(res, 200, engine.snapshot({ full: true }));
        return;
      }

      if (pathname === '/api/sessions' && method === 'GET') {
        try {
          const snapshot = await engine.bridge.getSessions();
          sendJson(res, 200, {
            ok: true,
            currentSessionId: snapshot.currentSessionId,
            os: snapshot.os,
            appVersion: snapshot.appVersion,
            sessions: snapshot.sessions,
          });
        } catch (err) {
          sendJson(res, 200, { ok: false, error: err.message, sessions: [] });
        }
        return;
      }

      if (pathname === '/api/cache' && method === 'GET') {
        const page = Number(url.searchParams.get('page') ?? 0);
        const pageSize = Math.min(Number(url.searchParams.get('pageSize') ?? 50), 200);
        const query = url.searchParams.get('query') ?? '';
        sendJson(res, 200, { ok: true, ...store.listCache({ page, pageSize, query }), stats: store.stats() });
        return;
      }

      if (pathname === '/api/cache' && method === 'DELETE') {
        store.clearCache();
        sendJson(res, 200, { ok: true, stats: store.stats() });
        return;
      }

      if (pathname.startsWith('/api/cache/') && method === 'DELETE') {
        const hash = decodeURIComponent(pathname.slice('/api/cache/'.length));
        if (!isValidCacheHash(hash)) {
          sendJson(res, 400, { ok: false, error: 'invalid cache hash' });
          return;
        }
        store.remove(hash);
        sendJson(res, 200, { ok: true, stats: store.stats() });
        return;
      }

      if (pathname === '/api/history') {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, tracks: store.history.tracks.slice(0, 100) });
          return;
        }
        if (method === 'DELETE') {
          store.clearHistory();
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      if (pathname === '/api/refresh' && method === 'POST') {
        const body = await readBody(req);
        const result = await engine.refresh(body?.settings ?? null);
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/resync' && method === 'POST') {
        const result = await engine.resync();
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/probe' && method === 'POST') {
        const body = await readBody(req);
        if (!body?.title) {
          sendJson(res, 400, { ok: false, error: 'title is required' });
          return;
        }
        const track = {
          title: String(body.title),
          artist: String(body.artist ?? ''),
          album: String(body.album ?? ''),
          durationMs: Number(body.durationMs) || 0,
        };
        const settings = { ...getConfig().lyrics, ...(body.settings ?? {}) };
        const candidates = [];
        const result = await resolveLyrics(probeRegistry, track, settings, {
          onCandidate: (c) => candidates.push(c),
        });
        const lines = result.candidate
          ? buildLyricDoc(mergeLyrics(result.candidate.rawLyric, result.candidate.rawTranslation), track.durationMs)
          : [];
        sendJson(res, 200, {
          ok: true,
          status: result.status,
          errors: result.errors,
          winner: result.candidate
            ? {
                provider: result.candidate.provider,
                providerLabel: result.candidate.providerLabel,
                title: result.candidate.title,
                artist: result.candidate.artist,
                album: result.candidate.album,
                durationMs: result.candidate.durationMs,
                score: result.candidate.score,
              }
            : null,
          lineCount: lines.length,
          translatedLines: lines.filter((l) => l.translation).length,
          preview: lines.slice(0, 6),
          allCandidates: candidates.sort((a, b) => b.score - a.score),
        });
        return;
      }

      if (pathname === '/api/candidate' && method === 'POST') {
        const body = await readBody(req);
        if (!body?.provider || !body?.key) {
          sendJson(res, 400, { ok: false, error: 'provider and key are required' });
          return;
        }
        const result = await engine.applyCandidate(
          {
            provider: body.provider,
            providerLabel: PROVIDER_LABELS[body.provider] ?? body.provider,
            key: body.key,
            title: body.title ?? '',
            artist: body.artist ?? '',
            album: body.album ?? '',
            durationMs: body.durationMs ?? 0,
          },
          { remember: body.remember !== false },
        );
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/manual' && method === 'POST') {
        const body = await readBody(req);
        if (!body?.lrc) {
          sendJson(res, 400, { ok: false, error: 'lrc is required' });
          return;
        }
        const result = engine.setManualLyrics(body.lrc, {
          translation: body.translation ?? null,
          remember: body.remember !== false,
        });
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/offset' && method === 'POST') {
        const body = await readBody(req);
        const delta = Number(body?.deltaMs);
        if (!Number.isFinite(delta)) {
          sendJson(res, 400, { ok: false, error: 'deltaMs must be a number' });
          return;
        }
        const config = getConfig();
        const next = applyPatch(config, {
          window: { offsetMs: Math.round((Number(config.window.offsetMs) || 0) + delta) },
        });
        setConfig(next);
        saveConfig(next);
        engine.updateConfig(next);
        engine.bumpTimeline();
        sendJson(res, 200, { ok: true, offsetMs: next.window.offsetMs });
        return;
      }

      if (pathname === '/api/offset' && method === 'PUT') {
        const body = await readBody(req);
        const value = Number(body?.offsetMs);
        if (!Number.isFinite(value)) {
          sendJson(res, 400, { ok: false, error: 'offsetMs must be a number' });
          return;
        }
        const next = applyPatch(getConfig(), { window: { offsetMs: Math.round(value) } });
        setConfig(next);
        saveConfig(next);
        engine.updateConfig(next);
        engine.bumpTimeline();
        sendJson(res, 200, { ok: true, offsetMs: next.window.offsetMs });
        return;
      }

      if (pathname === '/api/override/clear' && method === 'POST') {
        sendJson(res, 200, engine.clearOverride());
        return;
      }

      if (pathname === '/api/overrides' && method === 'DELETE') {
        const removed = store.clearOverrides();
        engine.emitState({ reason: 'overrides-cleared', full: false });
        sendJson(res, 200, { ok: true, removed, stats: store.stats() });
        return;
      }

      if (pathname === '/api/lrc' && method === 'GET') {
        const lines = engine.state.lines ?? [];
        if (lines.length === 0) {
          sendText(res, 404, 'no lyrics loaded');
          return;
        }
        const includeTranslation = url.searchParams.get('translation') !== '0';
        const track = engine.state.track ?? {};
        const safeName = `${track.artist ?? 'unknown'} - ${track.title ?? 'track'}`.replace(/[<>:"/\\|?*]/g, '_');
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${encodeURIComponent(safeName)}.lrc"`,
          'Cache-Control': 'no-store',
        });
        res.end(toLrcText(lines, { translation: includeTranslation }));
        return;
      }

      // ------------------------------- static ------------------------------
      if (method === 'GET') {
        const relative = pathname.replace(/^\/+/, '');
        if (relative.startsWith('api/')) {
          sendJson(res, 404, { ok: false, error: `unknown endpoint /${relative}` });
          return;
        }
        serveStatic(res, relative || 'control.html');
        return;
      }

      sendJson(res, 405, { ok: false, error: `${method} not allowed on ${pathname}` });
    } catch (err) {
      console.error(`[http] ${method} ${pathname} failed:`, err.message);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: err.message });
      else res.end();
    } finally {
      const ms = Date.now() - started;
      if (ms > 1500) console.warn(`[http] slow request ${method} ${pathname} took ${ms}ms`);
    }
  });

  server.on('upgrade', (req, socket) => {
    if (!ws.handleUpgrade(req, socket)) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
    }
  });

  return {
    server,
    ws,
    listen(port, host) {
      return new Promise((resolve, reject) => {
        const onStartError = (err) => {
          if (err.code === 'EADDRINUSE') {
            err.message = `Port ${port} is already in use. Close whatever is using it, or change server.port in data/config.json.`;
          }
          reject(err);
        };
        server.once('error', onStartError);
        server.listen(port, host, () => {
          server.removeListener('error', onStartError);
          server.on('error', (err) => {
            console.error('[http] server error:', err.message);
          });
          ws.startHeartbeat();
          resolve(server.address());
        });
      });
    },
    close() {
      ws.stopHeartbeat();
      for (const client of ws.clients) client.close(1001, 'server shutting down');
      engine.unsubscribe(onEngineState);
      store.flush();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
