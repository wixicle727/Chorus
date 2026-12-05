// ChorusDesktop — the Electron shell around the existing Chorus engine.
//
// The engine is untouched: this process only decides where it runs, waits for it
// to answer, and puts a real window around the control panel. Nothing in here is
// required for the OBS overlay, which keeps pointing at the same URLs.

const { app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, nativeImage, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const ROOT = __dirname;
const ENGINE = path.join(ROOT, 'src', 'index.js');
const ICON = path.join(ROOT, 'web', 'assets', 'chorus-256.png');
const TRAY_ICON = path.join(ROOT, 'web', 'assets', 'chorus-32.png');

/** Screenshot mode lets the build verify the UI without a human at the keyboard. */
const SHOT_FLAG = process.argv.find((arg) => arg.startsWith('--screenshot='));
const SHOT_PATH = SHOT_FLAG ? SHOT_FLAG.slice('--screenshot='.length) : '';

let mainWindow = null;
let tray = null;
let engine = null;
let enginePort = 0;
let adoptingExternalServer = false;
let quitting = false;
let restartAttempts = 0;
let restartTimer = null;

/* ----------------------------------------------------------------- plumbing -- */

function dataDir() {
  // Packaged builds keep their data beside the app's user data, matching the
  // portable exe's "everything in one folder" rule. Running from source uses the
  // repo's own data/ folder so dev and the CLI behave identically.
  return app.isPackaged ? app.getPath('userData') : path.join(ROOT, 'data');
}

function log(...args) {
  if (!app.isPackaged) console.log('[chorus-desktop]', ...args);
}

/** GET /api/health, short timeout, no keep-alive: used only as a liveness probe. */
function probeHealth(port) {
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 700 }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(null);
        }
      });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(null));
  });
}

/** True when something that is not Chorus is holding the port. */
function portIsBusy(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(600);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => resolve(false));
  });
}

async function pickPort() {
  for (let port = 6727; port < 6740; port += 1) {
    const health = await probeHealth(port);
    if (health && health.name === 'chorus') {
      // The user already has Chorus running (the tray launcher, or the CLI). Adopt
      // it instead of starting a second copy, and leave it running on quit.
      adoptingExternalServer = true;
      return port;
    }
    if (!(await portIsBusy(port))) return port;
  }
  throw new Error('no free port between 6727 and 6739');
}

async function waitForEngine(port, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const health = await probeHealth(port);
    if (health && health.name === 'chorus') return health;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`the engine did not answer on port ${port}`);
}

/* ------------------------------------------------------------------- engine -- */

function startEngine(port) {
  // ELECTRON_RUN_AS_NODE turns this same binary into a plain Node runtime, so the
  // app never depends on a separately installed Node.js.
  const child = spawn(process.execPath, [ENGINE, '--no-open', '--port', String(port), '--quiet'], {
    cwd: ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      CHORUS_DATA_DIR: dataDir(),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  child.stdout?.on('data', (chunk) => log(String(chunk).trim()));
  child.stderr?.on('data', (chunk) => log('stderr:', String(chunk).trim()));

  child.on('exit', (code, signal) => {
    if (engine === child) engine = null;
    if (quitting) return;
    log(`engine exited (code ${code}, signal ${signal}); supervising`);
    scheduleRestart();
  });

  return child;
}

function scheduleRestart() {
  if (quitting || adoptingExternalServer || restartTimer) return;
  restartAttempts += 1;
  // Back off so a crash loop cannot spin the machine, but always come back.
  const delay = Math.min(1000 * 2 ** Math.min(restartAttempts, 4), 15000);
  log(`restarting the engine in ${delay} ms (attempt ${restartAttempts})`);
  restartTimer = setTimeout(async () => {
    restartTimer = null;
    if (quitting) return;
    try {
      enginePort = await pickPort();
      engine = startEngine(enginePort);
      await waitForEngine(enginePort);
      restartAttempts = 0;
      loadPanel(true);
    } catch (error) {
      log('restart failed:', error.message);
      scheduleRestart();
    }
  }, delay);
}

function stopEngine() {
  if (!engine) return;
  const child = engine;
  engine = null;
  try {
    child.kill();
  } catch {
    /* already gone */
  }
}

/* ------------------------------------------------------------------ window --- */

function panelUrl(flagRestart = false) {
  const query = new URLSearchParams({ desktop: '1' });
  if (flagRestart) query.set('restarted', '1');
  return `http://127.0.0.1:${enginePort}/control?${query.toString()}`;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 840,
    minWidth: 900,
    minHeight: 620,
    show: false,
    frame: false,
    backgroundColor: '#101410',
    title: 'Chorus',
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(ROOT, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  ipcMain.removeAllListeners('window:minimize');
  ipcMain.removeAllListeners('window:maximize');
  ipcMain.removeAllListeners('window:close');
  ipcMain.on('window:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
  });
  ipcMain.on('window:maximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  });

  mainWindow.once('ready-to-show', () => {
    if (!SHOT_PATH) mainWindow.show();
  });

  // Closing the window hides it: the overlay keeps serving OBS in the background.
  mainWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    mainWindow.hide();
  });

  // Links open in the real browser, never inside the app window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, description) => {
    log('panel failed to load:', code, description);
  });

  if (SHOT_PATH) {
    mainWindow.webContents.once('did-finish-load', async () => {
      // Give the panel a moment to paint its first real state snapshot.
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const image = await mainWindow.webContents.capturePage();
      fs.writeFileSync(SHOT_PATH, image.toPNG());
      log('screenshot written to', SHOT_PATH);
      quitting = true;
      stopEngine();
      app.quit();
    });
  }

  return mainWindow;
}

function loadPanel(restart = false) {
  if (!mainWindow) return;
  mainWindow.loadURL(panelUrl(restart));
}

function showPanel() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/* -------------------------------------------------------------------- tray --- */

function buildTray() {
  const icon = nativeImage.createFromPath(TRAY_ICON);
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip('Chorus');
  refreshTrayMenu();

  tray.on('click', showPanel);
  tray.on('double-click', showPanel);
}

function refreshTrayMenu() {
  if (!tray) return;
  const overlayUrl = `http://127.0.0.1:${enginePort}/overlay`;
  const nowPlayingUrl = `http://127.0.0.1:${enginePort}/nowplaying`;
  const menu = Menu.buildFromTemplate([
    { label: 'Open control panel', click: showPanel },
    { type: 'separator' },
    {
      label: 'Copy OBS browser-source URL',
      click: () => clipboard.writeText(overlayUrl),
    },
    {
      label: 'Copy now-playing URL',
      click: () => clipboard.writeText(nowPlayingUrl),
    },
    { label: 'Open overlay in browser', click: () => shell.openExternal(overlayUrl) },
    { type: 'separator' },
    {
      label: 'Restart engine',
      enabled: !adoptingExternalServer,
      click: async () => {
        stopEngine();
        try {
          enginePort = await pickPort();
          engine = startEngine(enginePort);
          await waitForEngine(enginePort);
          refreshTrayMenu();
          loadPanel(true);
        } catch (error) {
          log('restart failed:', error.message);
        }
      },
    },
    { label: 'Open data folder', click: () => shell.openPath(dataDir()) },
    { type: 'separator' },
    {
      label: 'Quit Chorus',
      click: () => {
        quitting = true;
        stopEngine();
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

/* -------------------------------------------------------------------- boot --- */

// Two copies of the wrapper would fight over the same port and tray icon.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showPanel);

  app.whenReady().then(async () => {
    try {
      enginePort = await pickPort();
      if (!adoptingExternalServer) {
        engine = startEngine(enginePort);
        await waitForEngine(enginePort);
      }
      fs.mkdirSync(dataDir(), { recursive: true });
      createWindow();
      loadPanel();
      buildTray();
    } catch (error) {
      dialog.showErrorBox('Chorus could not start', String(error && error.message ? error.message : error));
      quitting = true;
      stopEngine();
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    // The tray keeps the app alive; only Quit ends it.
  });

  app.on('before-quit', () => {
    quitting = true;
    stopEngine();
  });

  app.on('will-quit', () => {
    if (tray) tray.destroy();
  });
}
