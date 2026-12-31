'use strict';
const { app, BrowserWindow, protocol, ipcMain, shell, session, Menu, dialog, systemPreferences, net, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { resolveAppUrl, mimeFor } = require('./paths');
const { modelsDir, serveModel, dirSize } = require('./models');
const { NativeAsr, findEngine } = require('./native-asr');

const ORIGIN = 'app://studio';
const RELEASES_URL = 'https://github.com/inkbeatstudio/inkbeat-dub-studio/releases/latest';
const MANUAL_UPDATE = process.platform === 'darwin';
const WEB_ROOT = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'dist');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;
let updater = null;
let updateState = 'idle';

function send(e) { if (win && !win.isDestroyed()) win.webContents.send('inkbeat:update', e); }

function setupUpdater() {
  if (!app.isPackaged) { send({ type: 'none' }); return; }
  try { updater = require('electron-updater').autoUpdater; } catch (e) { send({ type: 'error', message: String(e) }); return; }
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.on('checking-for-update', () => send({ type: 'checking' }));
  updater.on('update-available', (i) => {
    updateState = 'available';
    send({ type: 'available', version: i.version, notes: typeof i.releaseNotes === 'string' ? i.releaseNotes.replace(/<[^>]+>/g, '') : '' });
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
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Залишитись', 'Закрити'], defaultId: 0, cancelId: 0, title: 'INKBEAT DUB STUDIO', message: 'Іде запис або обробка. Закрити застосунок?' });
    if (choice === 1) e.preventDefault();
  });
  win.loadURL(ORIGIN + '/index.html' + (SELFTEST ? '?selftest=1' : ''));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

let MODELS = null;
const BUNDLED_MODELS = app.isPackaged ? path.join(process.resourcesPath, 'models-bundled') : path.join(__dirname, 'bundled-models');
const SELFTEST = ['start', 'ml'].includes(process.env.INKBEAT_SELFTEST || '');
ipcMain.handle('inkbeat:models-info', () => MODELS && { dir: MODELS.dir, nextToApp: MODELS.nextToApp, bytes: dirSize(MODELS.dir), bundledBytes: dirSize(BUNDLED_MODELS) });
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
let nativeAsr = null;
function getNativeAsr() {
  if (nativeAsr === null) {
    const tag = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform] + '-' + process.arch;
    const res = app.isPackaged ? process.resourcesPath : path.join(__dirname, 'native-bin', tag);
    const engine = findEngine(res, [BUNDLED_MODELS, MODELS?.dir].filter(Boolean));
    nativeAsr = new NativeAsr(engine);
  }
  return nativeAsr;
}
ipcMain.handle('inkbeat:asr-native-info', () => getNativeAsr().info());
ipcMain.handle('inkbeat:asr-native', async (_e, modelId, pcm, language) => {
  if (!(pcm instanceof Float32Array) || pcm.length > 16000 * 600) throw new Error('bad audio');
  return getNativeAsr().transcribe(String(modelId), pcm, String(language || ''));
});
app.on('will-quit', () => { try { nativeAsr?.stop(); } catch { } });
ipcMain.handle('inkbeat:models-open', () => MODELS && shell.openPath(MODELS.dir));

app.whenReady().then(async () => {
  const st = process.env.INKBEAT_SELFTEST_PDF;
  if (st) {
    const [inp, out] = st.split('::');
    const pdf = await renderPdf(fs.readFileSync(inp, 'utf8'));
    if (pdf) fs.writeFileSync(out, Buffer.from(pdf));
    app.exit(pdf ? 0 : 1); return;
  }
  MODELS = modelsDir(app.getPath('exe'), app.getPath('userData'));
  const ISOLATION = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' };
  const isolate = (r) => { try { for (const [k, v] of Object.entries(ISOLATION)) r.headers.set(k, v); return r; } catch { return new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), ...ISOLATION } }); } };
  protocol.handle('app', async (req) => {
    if (SELFTEST && process.env.INKBEAT_SELFTEST_BENCH && new URL(req.url).pathname === '/__bench_film.mp4') return new Response(await fs.promises.readFile(process.env.INKBEAT_SELFTEST_BENCH), { status: 200, headers: { 'Content-Type': 'video/mp4', ...ISOLATION } });
    if (new URL(req.url).pathname.startsWith('/__hf/')) return isolate(await serveModel(req, [BUNDLED_MODELS, MODELS.dir], (u, init) => net.fetch(u, init), process.env.INKBEAT_OFFLINE === '1'));
    const file = resolveAppUrl(WEB_ROOT, req.url);
    if (!file) return new Response('Forbidden', { status: 403 });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, { status: 200, headers: { 'Content-Type': mimeFor(file), 'Cache-Control': 'no-cache', ...ISOLATION } });
    } catch { return new Response('Not found', { status: 404 }); }
  });
  const ses = session.defaultSession;
  if (process.env.INKBEAT_OFFLINE === '1') ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => { console.log('selftest: blocked network request', d.url.slice(0, 120)); cb({ cancel: true }); });
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb((perm === 'media' || perm === 'clipboard-sanitized-write' || perm === 'fullscreen') && String(details.requestingUrl || '').startsWith(ORIGIN)));
  ses.setPermissionCheckHandler((wc, perm, origin) => (perm === 'media' || perm === 'clipboard-sanitized-write') && String(origin).startsWith(ORIGIN));
  if (process.platform === 'darwin') {
    systemPreferences.askForMediaAccess('microphone').catch(() => {});
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else Menu.setApplicationMenu(null);
  if (SELFTEST) {
    const ML = process.env.INKBEAT_SELFTEST === 'ml';
    setTimeout(() => { console.error('selftest: timed out'); app.exit(3); }, ML ? (process.env.INKBEAT_SELFTEST_BENCH ? 90 : 15) * 60000 : 60000);
    createWindow();
    win.webContents.on('did-fail-load', (_e, code, desc) => { console.error('selftest: load failed', code, desc); app.exit(2); });
    win.webContents.on('did-finish-load', async () => {
      for (let i = 0; i < 100; i++) {
        const ok = await win.webContents.executeJavaScript("!!document.querySelector('#app *')").catch(() => false);
        if (ok && ML) {
          try {
            if (process.env.INKBEAT_SELFTEST_NATIVE) {
              const m = await win.webContents.executeJavaScript(`window.__inkbeatNativeSelftest(${JSON.stringify(process.env.INKBEAT_SELFTEST_NATIVE)})`);
              console.log('selftest native:', JSON.stringify(m));
              app.exit(m.recall >= 0.6 ? 0 : 7); return;
            }
            if (process.env.INKBEAT_SELFTEST_BENCH) {
              const m = await win.webContents.executeJavaScript(`window.__inkbeatPipelineBench('__bench_film.mp4', true)`);
              const out = JSON.stringify(m);
              console.log('selftest bench:', out.slice(0, 2000));
              if (process.env.INKBEAT_SELFTEST_BENCH_OUT) fs.writeFileSync(process.env.INKBEAT_SELFTEST_BENCH_OUT, out);
              app.exit(m.cues > 0 ? 0 : 8); return;
            }
            if (process.env.INKBEAT_SELFTEST_MODULES === '1') {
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
