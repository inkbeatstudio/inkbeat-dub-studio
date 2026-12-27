'use strict';
// INKBEAT DUB STUDIO — desktop shell (Windows, macOS, Linux).
// Update policy (D-022, replaces D-018): at launch, when nothing is being worked on yet, an available
// update is downloaded and installed right away (the web app shows a full-screen progress and can
// postpone it). While the app is running, a newer release only shows a notification (in the app and,
// if the window is in the background, a system notification); it installs after the user clicks, never
// in the middle of recording or processing.
const { app, BrowserWindow, protocol, ipcMain, shell, session, Menu, dialog, systemPreferences, net, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { resolveAppUrl, mimeFor } = require('./paths');
const { modelsDir, serveModel, dirSize } = require('./models');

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
  updater.on('update-available', (i) => {
    updateState = 'available';
    send({ type: 'available', version: i.version, notes: typeof i.releaseNotes === 'string' ? i.releaseNotes.replace(/<[^>]+>/g, '') : '' });
    // In the background: tell the user with a system notification (clicking it brings the window up).
    if (win && !win.isDestroyed() && !win.isFocused() && Notification.isSupported()) {
      const n = new Notification({ title: 'INKBEAT DUB STUDIO', body: `Доступна нова версія ${i.version}. Відкрийте програму, щоб оновити.` });
      n.on('click', () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); });
      n.show();
    }
  });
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
ipcMain.handle('inkbeat:update-install', (_e, silent) => {
  if (!updater || updateState !== 'ready') return;
  // Launch-time automatic update: silent installer into the same folder; otherwise the usual installer
  // window. The app starts again afterwards either way.
  setImmediate(() => updater.quitAndInstall(!!silent, true));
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
  if (!SELFTEST) win.webContents.on('did-finish-load', () => setTimeout(check, 1500));
  // Closing the window while the app reports unsaved/ongoing work is guarded inside the web app (beforeunload).
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Залишитись', 'Закрити'], defaultId: 0, cancelId: 0, title: 'INKBEAT DUB STUDIO', message: 'Іде запис або обробка. Закрити застосунок?' });
    if (choice === 1) e.preventDefault();
  });
  win.loadURL(ORIGIN + '/index.html' + (SELFTEST ? '?selftest=1' : ''));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

let MODELS = null;
// Models shipped with the installer (read-only): <resources>/models-bundled/hf/<repo>/resolve/main/<file>.
const BUNDLED_MODELS = app.isPackaged ? path.join(process.resourcesPath, 'models-bundled') : path.join(__dirname, 'bundled-models');
const SELFTEST = ['start', 'ml'].includes(process.env.INKBEAT_SELFTEST || '');
ipcMain.handle('inkbeat:models-info', () => MODELS && { dir: MODELS.dir, nextToApp: MODELS.nextToApp, bytes: dirSize(MODELS.dir), bundledBytes: dirSize(BUNDLED_MODELS) });
// Actor script PDF: an offscreen, sandboxed window without scripts or network renders the HTML the app built.
async function renderPdf(html) {
  if (typeof html !== 'string' || html.length > 20e6) return null;
  const w = new BrowserWindow({ show: false, webPreferences: { partition: 'inkbeat-print', javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    w.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_d, cb) => cb({ cancel: true }));
    await w.loadURL('data:text/html;charset=utf-8;base64,' + Buffer.from(html, 'utf8').toString('base64'));
    const pdf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true });
    return new Uint8Array(pdf);
  } catch { return null; } finally { w.destroy(); }
}
ipcMain.handle('inkbeat:print-pdf', (_e, html) => renderPdf(html));
ipcMain.handle('inkbeat:models-open', () => MODELS && shell.openPath(MODELS.dir));

app.whenReady().then(async () => {
  // CI self-test: INKBEAT_SELFTEST_PDF=<in.html>:<out.pdf> renders through the same code path as the app and quits.
  const st = process.env.INKBEAT_SELFTEST_PDF;
  if (st) {
    const [inp, out] = st.split('::');
    const pdf = await renderPdf(fs.readFileSync(inp, 'utf8'));
    if (pdf) fs.writeFileSync(out, Buffer.from(pdf));
    app.exit(pdf ? 0 : 1); return;
  }
  MODELS = modelsDir(app.getPath('exe'), app.getPath('userData'));
  // Cross-origin isolation (COOP/COEP) on every response of our origin: enables SharedArrayBuffer, so speech
  // recognition and translation run multithreaded. Everything the page loads comes from app:// itself.
  const ISOLATION = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' };
  const isolate = (r) => { try { for (const [k, v] of Object.entries(ISOLATION)) r.headers.set(k, v); return r; } catch { return new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), ...ISOLATION } }); } };
  protocol.handle('app', async (req) => {
    if (new URL(req.url).pathname.startsWith('/__hf/')) return isolate(await serveModel(req, [BUNDLED_MODELS, MODELS.dir], (u, init) => net.fetch(u, init), process.env.INKBEAT_OFFLINE === '1'));
    const file = resolveAppUrl(WEB_ROOT, req.url);
    if (!file) return new Response('Forbidden', { status: 403 });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, { status: 200, headers: { 'Content-Type': mimeFor(file), 'Cache-Control': 'no-cache', ...ISOLATION } });
    } catch { return new Response('Not found', { status: 404 }); }
  });
  // Microphone/camera only for our own origin; everything else is denied.
  const ses = session.defaultSession;
  // CI offline check: no network at all (proves that recognition needs nothing from the internet).
  if (process.env.INKBEAT_OFFLINE === '1') ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => { console.log('selftest: blocked network request', d.url.slice(0, 120)); cb({ cancel: true }); });
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb((perm === 'media' || perm === 'clipboard-sanitized-write' || perm === 'fullscreen') && String(details.requestingUrl || '').startsWith(ORIGIN)));
  ses.setPermissionCheckHandler((wc, perm, origin) => (perm === 'media' || perm === 'clipboard-sanitized-write') && String(origin).startsWith(ORIGIN));
  if (process.platform === 'darwin') {
    // macOS asks the user for microphone access once; without it recording gets silence.
    systemPreferences.askForMediaAccess('microphone').catch(() => {});
    // Keep standard Edit shortcuts (copy/paste) and Quit on macOS.
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else Menu.setApplicationMenu(null);
  if (SELFTEST) {
    // CI self-test of the installed app: the normal start-up, no updater; quits once the studio UI has rendered.
    const ML = process.env.INKBEAT_SELFTEST === 'ml';
    setTimeout(() => { console.error('selftest: timed out'); app.exit(3); }, ML ? 15 * 60000 : 60000);
    createWindow();
    win.webContents.on('did-fail-load', (_e, code, desc) => { console.error('selftest: load failed', code, desc); app.exit(2); });
    win.webContents.on('did-finish-load', async () => {
      for (let i = 0; i < 100; i++) {
        const ok = await win.webContents.executeJavaScript("!!document.querySelector('#app *')").catch(() => false);
        if (ok && ML) {
          // Speech recognition + translation through app://studio/__hf/ (models stored in MODELS.dir).
          try {
            if (process.env.INKBEAT_SELFTEST_MODULES === '1') {
              // Automatic installation of the modules that are not in the installer, then the voice model works.
              const m = await win.webContents.executeJavaScript('window.__inkbeatModulesSelftest()');
              console.log('selftest modules:', JSON.stringify(m), 'downloaded bytes', dirSize(MODELS.dir));
              const allReady = Object.values(m.modules).every(v => v === 'ready');
              app.exit(allReady && m.speaker > 0 ? 0 : 6); return;
            }
            const ids = JSON.stringify((process.env.INKBEAT_SELFTEST_ASR || 'whisper-tiny').split(','));
            const r = await win.webContents.executeJavaScript(`window.__inkbeatMlSelftest(${ids})`);
            const stored = dirSize(MODELS.dir);
            console.log('selftest ml:', JSON.stringify(r), 'stored bytes', stored);
            app.exit(/[а-яіїєґ]/i.test(r.translation) ? 0 : 4);
          } catch (e) { console.error('selftest ml failed:', e && e.message || e); app.exit(5); }
          return;
        }
        if (ok) { console.log('selftest ok: UI rendered; models folder', MODELS.dir); app.exit(0); return; }
        await new Promise(r => setTimeout(r, 300));
      }
    });
    return;
  }
  setupUpdater();
  createWindow();
  setInterval(check, 30 * 60 * 1000);
});

app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (app.isReady() && BrowserWindow.getAllWindows().length === 0) createWindow(); });
