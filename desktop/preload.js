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
  install: (silent) => ipcRenderer.invoke('inkbeat:update-install', !!silent),
  /** Optional AI models are stored in <install folder>/models (fallback: app data). */
  modelsInfo: () => ipcRenderer.invoke('inkbeat:models-info'),
  openModels: () => ipcRenderer.invoke('inkbeat:models-open'),
  /** Actor script: renders the given self-contained HTML to an A4 PDF and returns its bytes. */
  printPdf: (html) => ipcRenderer.invoke('inkbeat:print-pdf', String(html)),
  /** Model files are fetched through this host so they land in the models folder. */
  modelHost: 'app://studio/__hf/',
});
