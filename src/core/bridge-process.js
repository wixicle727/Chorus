/**
 * The built-in SMTC bridge, managed by Chorus.
 *
 * Chorus ships its own SMTC bridge at `tools/smtc-bridge/` (PowerShell). This
 * module starts it as a child process and stops it again on shutdown, so the two
 * have a single lifecycle: start Chorus and the bridge is there; quit Chorus and it
 * goes away. There is no separate auto-start entry to keep in sync.
 *
 * Why a child process rather than reading SMTC in-process: Node cannot bind WinRT.
 * PowerShell can, so it is what reads the session and serves the same REST API that
 * smtc-bridge does.
 *
 * The bridge is started with `stdio: 'ignore'` and is deliberately NOT detached.
 * Measured on Windows: a detached, unref'd child runs and then exits immediately,
 * whereas a non-detached one with ignored stdio stays up for the life of the
 * parent. Detaching would also be wrong here, since Chorus owns the lifecycle.
 *
 * Supervision
 * -----------
 * The bridge depends on the Windows SMTC broker (NPSMSvc), which on current Windows
 * 11 builds can wedge. When that happens the bridge process can die outright, and a
 * dead bridge used to mean "no track" until Chorus was restarted by hand. So:
 *
 *   - a child exit is restarted with capped exponential backoff (1s .. 30s);
 *   - a watchdog polls /health and restarts a bridge whose loop has stopped
 *     advancing AND is not reporting a known error. A bridge that reports
 *     consecutiveErrors > 0 is not stuck, it is backing off from a broker that is
 *     refusing to answer, and killing it would only add process churn;
 *   - a bridge that stops answering /health at all (blocked accept loop, hung
 *     PowerShell) is restarted after a few failed probes.
 *
 * None of this can affect Chorus itself: every failure degrades to "no track found".
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';
import { ensureEmbeddedBridge, isEmbedded } from './embedded.js';

/** Where the bundled bridge lives when running from source. */
export const BRIDGE_DIR = path.join(ROOT, 'tools', 'smtc-bridge');
export const BRIDGE_SCRIPT = path.join(BRIDGE_DIR, 'server.ps1');

/** How long a freshly spawned bridge may take to answer /health. */
const START_TIMEOUT_MS = 20000;

/** Restart backoff: 1s, 2s, 4s ... capped, so a broken bridge cannot spin. */
const RESTART_BASE_MS = 1000;
const RESTART_MAX_MS = 30000;

/** Watchdog cadence, and how long polls may stand still before a restart. */
const WATCHDOG_INTERVAL_MS = 5000;
const STALL_MS = 15000;

/** Consecutive failed /health probes that mean "the bridge is gone, replace it". */
const UNREACHABLE_RESTARTS = 3;

/**
 * Where the bridge's scripts actually are.
 *
 * In a bundled executable they are written out of the binary into a per-user cache
 * directory first, because PowerShell can only run a script that exists on disk.
 * From a source checkout this is simply `tools/smtc-bridge`.
 */
function resolveBridge(version) {
  if (isEmbedded()) {
    const extracted = ensureEmbeddedBridge(version);
    if (extracted) return extracted;
  }
  return { dir: BRIDGE_DIR, script: BRIDGE_SCRIPT, launcher: path.join(BRIDGE_DIR, 'bridge-hidden.vbs') };
}

function powershellPath() {
  const candidate = path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  return fs.existsSync(candidate) ? candidate : 'powershell.exe';
}

/** Query a bridge's /health. Resolves to null when nothing usable answers. */
async function probe(baseUrl, timeoutMs = 1500) {
  try {
    const res = await fetch(baseUrl + '/health', { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.ok ? body : null;
  } catch {
    return null;
  }
}

/**
 * Owns the lifecycle of one bridge process.
 *
 * Nothing here throws: a bridge that cannot start must degrade Chorus to "no track
 * found" rather than stopping the server from starting at all.
 */
export class BridgeProcess {
  constructor({ port = 5000, host = '127.0.0.1', pollMs = 2000, log = console, version = '0.0.0' } = {}) {
    this.port = Number(port);
    this.host = host;
    this.pollMs = Number(pollMs);
    this.log = log;
    this.child = null;
    /** True only when this instance started the process, so we never kill a foreign one. */
    this.owns = false;
    /** 'external' | 'managed' | 'starting' | 'failed' | 'disabled' | 'stopped' */
    this.state = 'disabled';
    this.detail = null;
    /** Resolved lazily: extraction only happens if we actually need to start it. */
    this.resolved = null;
    this.version = version;

    /** Set by stop(); every timer callback checks it before acting. */
    this.stopping = false;
    /** Consecutive restarts, driving the backoff and shown in the panel. */
    this.restarts = 0;
    this.restartTimer = null;
    this.watchdogTimer = null;
    this.spawnInFlight = false;
    this.watchdogInFlight = false;
    /** Last poll count seen by the watchdog, and when it last moved. */
    this.lastPolls = null;
    this.lastAdvanceAt = 0;
    this.healthFailures = 0;
    this.spawnedAt = 0;
  }

  get scriptPath() {
    if (!this.resolved) this.resolved = resolveBridge(this.version);
    return this.resolved.script;
  }

  get url() {
    return 'http://' + this.host + ':' + this.port;
  }

  snapshot() {
    return {
      state: this.state,
      detail: this.detail,
      port: this.port,
      url: this.url,
      managed: this.owns,
      pid: this.child?.pid ?? null,
      available: fs.existsSync(this.scriptPath),
      embedded: isEmbedded(),
      restarts: this.restarts,
    };
  }

  /**
   * Bring a bridge up.
   *
   * If something already answers on the port it is adopted rather than fought over —
   * that is also how a user who prefers the stock smtc-bridge keeps using it.
   */
  async start() {
    if (this.stopping) return this.snapshot();

    if (await probe(this.url)) {
      this.state = 'external';
      this.owns = false;
      this.detail = 'a bridge was already running on this port; Chorus is using it';
      return this.snapshot();
    }

    return this.spawn();
  }

  /**
   * Start a fresh bridge process and wait for it to answer.
   *
   * Separate from start() because a restart must not adopt anything: the point of a
   * restart is to replace our own process, not to attach to whatever holds the port.
   */
  async spawn() {
    if (this.stopping || this.spawnInFlight) return this.snapshot();
    this.spawnInFlight = true;
    try {
      return await this._spawnInner();
    } finally {
      this.spawnInFlight = false;
    }
  }

  async _spawnInner() {
    if (this.stopping) return this.snapshot();

    const script = this.scriptPath;
    if (!fs.existsSync(script)) {
      // Permanent: the bridge simply is not there. Restarting cannot fix that.
      this.state = 'failed';
      this.detail = 'the bundled bridge is missing at ' + script;
      this.log?.warn?.('  Built-in bridge unavailable: ' + this.detail);
      return this.snapshot();
    }

    this.state = 'starting';
    try {
      const child = spawn(
        powershellPath(),
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-File',
          script,
          '-Port',
          String(this.port),
          '-HostName',
          this.host,
          '-PollMs',
          String(this.pollMs),
          '-Quiet',
        ],
        {
          // No pipes, and NOT detached: see the note at the top of this file.
          stdio: 'ignore',
          windowsHide: true,
          detached: false,
        },
      );
      this.child = child;
      this.owns = true;
      this.spawnedAt = Date.now();

      child.on('error', (err) => {
        this.state = 'failed';
        this.detail = err.message;
        this.log?.warn?.('  Built-in bridge failed to start: ' + err.message);
        this.scheduleRestart('could not start: ' + err.message);
      });

      child.on('exit', (code) => {
        // An exit after we started it means it died: PowerShell missing, the port
        // taken between probe and bind, WinRT unavailable, or the broker wedged it
        // hard enough that it gave up. Used to be logged only, which left Chorus
        // showing "no track" for the rest of the session.
        if (this.child === child) this.child = null;
        if (this.stopping) return;
        if (!this.owns) return;
        this.state = 'failed';
        this.detail = 'the bridge exited with code ' + code;
        this.log?.warn?.('  Built-in bridge exited (code ' + code + ').');
        this.scheduleRestart('exited with code ' + code);
      });

      // PowerShell plus a WinRT request is not instant; wait for it to answer.
      const deadline = Date.now() + START_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (await probe(this.url, 2000)) {
          this.state = 'managed';
          this.detail = 'started by Chorus (pid ' + child.pid + ')';
          this.healthFailures = 0;
          this.lastPolls = null;
          this.lastAdvanceAt = Date.now();
          this.startWatchdog();
          return this.snapshot();
        }
        if (this.stopping) return this.snapshot();
        if (this.state === 'failed') return this.snapshot();
        await new Promise((resolve) => setTimeout(resolve, 400));
      }

      this.state = 'failed';
      this.detail = 'the bridge did not answer within ' + START_TIMEOUT_MS / 1000 + 's';
      this.log?.warn?.('  Built-in bridge did not answer on ' + this.url + ' within ' + START_TIMEOUT_MS / 1000 + 's.');
      // It may still be starting; either way it holds the port, so clear it before
      // the retry.
      try { child.kill(); } catch { /* already gone */ }
      this.scheduleRestart('did not answer in time');
      return this.snapshot();
    } catch (err) {
      this.state = 'failed';
      this.detail = err.message;
      this.log?.warn?.('  Could not start the built-in bridge: ' + err.message);
      this.scheduleRestart('could not spawn: ' + err.message);
      return this.snapshot();
    }
  }

  /**
   * Replace a bridge that is not working.
   *
   * Called by the watchdog; the kill is immediate because Windows has no graceful
   * stop for this child, and the exit handler would otherwise try to schedule a
   * restart of its own (guarded by restartTimer).
   */
  restart(reason) {
    if (this.stopping) return;
    if (this.restartTimer) return;
    this.state = 'failed';
    this.detail = 'restarting: ' + reason;
    const child = this.child;
    this.child = null;
    if (child) {
      try { child.kill(); } catch { /* already gone */ }
    }
    this.scheduleRestart(reason);
  }

  /** Queue a restart with capped exponential backoff. Idempotent while one is queued. */
  scheduleRestart(reason) {
    if (this.stopping) return;
    if (this.restartTimer) return;

    const delay = Math.min(RESTART_MAX_MS, RESTART_BASE_MS * 2 ** Math.min(this.restarts, 5));
    this.restarts += 1;
    this.state = 'starting';
    this.detail = 'restarting in ' + delay + 'ms (' + reason + ')';
    this.log?.warn?.('  Built-in bridge restarting in ' + delay + 'ms (' + reason + ').');

    const timer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopping) return;
      this.spawn().catch((err) => this.log?.warn?.('  Built-in bridge restart failed: ' + err.message));
    }, delay);
    // Do not keep the process alive just to retry a bridge nobody may need.
    timer.unref?.();
    this.restartTimer = timer;
  }

  startWatchdog() {
    if (this.watchdogTimer) return;
    const timer = setInterval(() => {
      this.watchdog().catch(() => { /* never let a probe failure escape */ });
    }, WATCHDOG_INTERVAL_MS);
    timer.unref?.();
    this.watchdogTimer = timer;
  }

  /**
   * Decide whether the running bridge is still doing its job.
   *
   * Only two conditions justify a restart, and they are deliberately narrow:
   *   1. /health stops answering at all - the accept loop is blocked or gone;
   *   2. polls stop advancing while the bridge reports no consecutive errors -
   *      a live loop that has stopped polling is genuinely stuck.
   *
   * A bridge in deliberate backoff (consecutiveErrors > 0) is left alone on
   * purpose: it is already handling the wedged broker, and restarting it would
   * throw away the backoff and hit the broker again.
   */
  async watchdog() {
    if (this.stopping || !this.owns || this.watchdogInFlight) return;
    if (this.restartTimer) return;
    this.watchdogInFlight = true;
    try {
      await this._watchdogInner();
    } finally {
      this.watchdogInFlight = false;
    }
  }

  async _watchdogInner() {

    const health = await probe(this.url, 2500);
    if (!health) {
      this.healthFailures += 1;
      if (this.healthFailures >= UNREACHABLE_RESTARTS) {
        this.restart('the bridge stopped answering on ' + this.url);
      }
      return;
    }
    this.healthFailures = 0;

    const stats = health.stats ?? {};
    const polls = Number(stats.polls ?? 0);

    if (this.lastPolls === null) {
      this.lastPolls = polls;
      this.lastAdvanceAt = Date.now();
      return;
    }

    if (polls !== this.lastPolls) {
      this.lastPolls = polls;
      this.lastAdvanceAt = Date.now();
      // A bridge that has held steady for a minute is healthy again; drop the
      // backoff so the next unlucky crash restarts promptly.
      if (this.restarts > 0 && Date.now() - this.spawnedAt > 60000) this.restarts = 0;
      return;
    }

    const stalledMs = Date.now() - this.lastAdvanceAt;
    const backingOff = Number(stats.consecutiveErrors ?? 0) > 0;
    if (stalledMs >= STALL_MS && !backingOff) {
      this.restart('polls stalled for ' + Math.round(stalledMs / 1000) + 's');
    }
  }

  /** Stop the bridge, but only if this process started it. */
  stop() {
    this.stopping = true;
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    if (!this.owns || !this.child) {
      this.state = this.state === 'external' ? 'external' : 'disabled';
      return;
    }

    const child = this.child;
    this.child = null;
    this.owns = false;
    this.state = 'stopped';
    try {
      child.kill();
    } catch {
      /* already gone */
    }
  }
}

/** Probe a base URL's bridge without starting anything. Used by the panel. */
export async function probeBridge(baseUrl) {
  return probe(String(baseUrl).replace(/\/+$/, ''), 2500);
}
