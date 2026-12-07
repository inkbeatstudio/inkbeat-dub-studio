'use strict';
// INKBEAT DUB STUDIO — Windows desktop shell.
// Update policy (product decision D-018): check GitHub Releases on every launch and every 30 min,
// show a notification in the app, download ONLY after the user clicks "Update", install ONLY after
// the user clicks "Restart and install". Never downloads or restarts on its own, so recording or
// processing is never interrupted.
const { app, BrowserWindow, protocol, ipcMain, shell, session, Menu, dialog, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');
const { resolveAppUrl, mimeFor } = require('./paths');

const ORIGIN = 'app://studio';
const RELEASES_URL = 'https://github.com/inkbeatstudio/inkbeat-dub-studio/releases/latest';
// macOS installs updates only for code-signed apps (Apple Developer ID is a paid service, not set up),
// so on macOS "Update" opens the download page instead of installing in place.
const MANUAL_UPDATE = process.platform === 'darwin';
const WEB_ROOT = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'dist');

// A stable, privileged origin: IndexedDB projects survive app updates (same origin every version).
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;
let updater = null;
let updateState = 'idle';

function send(e) { if (win && !win.isDestroyed()) win.webContents.send('inkbeat:update', e); }

function setupUpdater() {
  if (!app.isPackaged) { send({ type: 'none' }); return; }   // dev runs have no app-update.yml
  try { updater = require('electron-updater').autoUpdater; } catch (e) { send({ type: 'error', message: String(e) }); return; }
  updater.autoDownload = false;            // never download without a click
  updater.autoInstallOnAppQuit = false;    // never install on quit without a click
  updater.allowPrerelease = false;
  updater.on('checking-for-update', () => send({ type: 'checking' }));
  updater.on('update-available', (i) => { updateState = 'available'; send({ type: 'available', version: i.version, notes: typeof i.releaseNotes === 'string' ? i.releaseNotes.replace(/<[^>]+>/g, '') : '' }); });
  updater.on('update-not-available', () => send({ type: 'none' }));
  updater.on('download-progress', (p) => send({ type: 'progress', percent: p.percent }));
  updater.on('update-downloaded', () => { updateState = 'ready'; send({ type: 'downloaded' }); });
  updater.on('error', (e) => send({ type: 'error', message: e ? String(e.message || e) : 'update error' }));
}

async function check() {
  if (!updater || updateState === 'downloading' || updateState === 'ready') return;
  try { await updater.checkForUpdates(); } catch (e) { send({ type: 'error', message: String(e.message || e) }); }
}

ipcMain.handle('inkbeat:update-check', () => check());
ipcMain.handle('inkbeat:update-download', async () => {
  if (MANUAL_UPDATE) { shell.openExternal(RELEASES_URL); return; }
  if (!updater || updateState !== 'available') return;
  updateState = 'downloading';
  try { await updater.downloadUpdate(); }
  catch (e) { updateState = 'available'; send({ type: 'error', message: String(e.message || e), fallbackUrl: RELEASES_URL }); }
});
ipcMain.handle('inkbeat:update-install', () => {
  if (!updater || updateState !== 'ready') return;
  setImmediate(() => updater.quitAndInstall(false, true));   // interactive installer, relaunch after
});

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600, backgroundColor: '#101114', show: false,
    title: 'INKBEAT DUB STUDIO', icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false,
      additionalArguments: ['--inkbeat-version=' + app.getVersion(), '--inkbeat-manual-update=' + (MANUAL_UPDATE ? '1' : '0')] },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
  win.webContents.on('did-finish-load', () => setTimeout(check, 1500));
  // Closing the window while the app reports unsaved/ongoing work is guarded inside the web app (beforeunload).
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Залишитись', 'Закрити'], defaultId: 0, cancelId: 0, title: 'INKBEAT DUB STUDIO', message: 'Іде запис або обробка. Закрити застосунок?' });
    if (choice === 1) e.preventDefault();
  });
  win.loadURL(ORIGIN + '/index.html');
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(() => {
  protocol.handle('app', async (req) => {
    const file = resolveAppUrl(WEB_ROOT, req.url);
    if (!file) return new Response('Forbidden', { status: 403 });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, { status: 200, headers: { 'Content-Type': mimeFor(file), 'Cache-Control': 'no-cache' } });
    } catch { return new Response('Not found', { status: 404 }); }
  });
  // Microphone/camera only for our own origin; everything else is denied.
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb((perm === 'media' || perm === 'clipboard-sanitized-write' || perm === 'fullscreen') && String(details.requestingUrl || '').startsWith(ORIGIN)));
  ses.setPermissionCheckHandler((wc, perm, origin) => (perm === 'media' || perm === 'clipboard-sanitized-write') && String(origin).startsWith(ORIGIN));
  if (process.platform === 'darwin') {
    // macOS asks the user for microphone access once; without it recording gets silence.
    systemPreferences.askForMediaAccess('microphone').catch(() => {});
    // Keep standard Edit shortcuts (copy/paste) and Quit on macOS.
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else Menu.setApplicationMenu(null);
  setupUpdater();
  createWindow();
  setInterval(check, 30 * 60 * 1000);
});

app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (app.isReady() && BrowserWindow.getAllWindows().length === 0) createWindow(); });
