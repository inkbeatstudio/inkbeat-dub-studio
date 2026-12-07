'use strict';
// Minimal, explicit bridge. The web app only gets update controls, the app version and whether updates are manual (macOS).
const { contextBridge, ipcRenderer } = require('electron');

// Sandboxed preloads cannot read files; main passes the version as an argument.
let version = '0.0.0';
const arg = process.argv.find(a => a.startsWith('--inkbeat-version='));
if (arg) version = arg.split('=')[1];
const manualUpdate = process.argv.includes('--inkbeat-manual-update=1');

contextBridge.exposeInMainWorld('inkbeatDesktop', {
  version,
  manualUpdate,
  onUpdate: (cb) => { ipcRenderer.on('inkbeat:update', (_e, data) => cb(data)); },
  check: () => ipcRenderer.invoke('inkbeat:update-check'),
  download: () => ipcRenderer.invoke('inkbeat:update-download'),
  install: () => ipcRenderer.invoke('inkbeat:update-install'),
});
