'use strict';
const { contextBridge, ipcRenderer } = require('electron');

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
  modelsInfo: () => ipcRenderer.invoke('inkbeat:models-info'),
  openModels: () => ipcRenderer.invoke('inkbeat:models-open'),
  printPdf: (html) => ipcRenderer.invoke('inkbeat:print-pdf', String(html)),
  nativeAsr: {
    info: () => ipcRenderer.invoke('inkbeat:asr-native-info'),
    transcribe: (modelId, pcm, language) => ipcRenderer.invoke('inkbeat:asr-native', modelId, pcm, language),
  },
  modelHost: 'app://studio/__hf/',
});
