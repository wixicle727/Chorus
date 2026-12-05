// Minimal bridge. The panel talks to the engine over HTTP/WebSocket already, so
// the shell only exposes platform facts and frameless window controls.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chorusDesktop', {
  desktop: true,
  frameless: true,
  platform: process.platform,
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
});
