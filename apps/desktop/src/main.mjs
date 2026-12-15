// hqvm desktop: the main process hosts the hqvm API on 127.0.0.1 and the window is the web app it serves.
// VMs are daemonized QEMU processes, so quitting the app only closes the API; the VMs keep running.
import { app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, nativeImage, session, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
/** The staged root package: resources/cli in an installed app, apps/desktop/cli in development. */
const cliDir = app.isPackaged ? path.join(process.resourcesPath, 'cli') : path.join(here, '..', 'cli');
const iconPath = path.join(here, '..', 'build', 'icon.png');
const SHIM_MARK = '# hqvm-desktop-shim';
const PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'pointerLock', 'keyboardLock']);

app.setName('hqvm');
// Electron would default to ~/.config/hqvm, which is hqvm's own config dir (the key lives there).
// Keep Chromium's profile out of it.
app.setPath('userData', path.join(app.getPath('appData'), 'hqvm-desktop'));
// Apps started from Finder get a bare PATH; Homebrew's QEMU would not be found.
if (process.platform === 'darwin') process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':');

/** @type {{ url: string, key: string, close: () => Promise<void> } | null} */
let local = null;
/** What the window shows: this machine's server, or another one picked in "Connect to another server". */
let target = { url: '', key: '', local: true };
const allowed = new Set(); // origins a window may load; everything else opens in the system browser
/** @type {BrowserWindow | null} */ let mainWin = null;
/** @type {BrowserWindow | null} */ let connectWin = null;
/** @type {Tray | null} */ let tray = null;
let trayTimer = null;
let trayState = '';
let closed = false;
const consoles = new Map(); // "origin vm" -> BrowserWindow

const appUrl = (extra = '') => `${target.url}/#key=${encodeURIComponent(target.key)}${extra}`;
const isAllowed = (u) => { try { return allowed.has(new URL(u).origin); } catch { return false; } };
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

async function rpc(op, args = {}) {
  const res = await fetch(`${target.url}/api/v1/rpc`, { method: 'POST', headers: { authorization: `Bearer ${target.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ op, args }), signal: AbortSignal.timeout(90_000) });
  const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body.result;
}

// ---- windows ---------------------------------------------------------------------------------

const webPreferences = { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true };

function createMain() {
  mainWin = new BrowserWindow({ width: 1280, height: 820, minWidth: 720, minHeight: 480, title: 'hqvm', icon: iconPath, backgroundColor: '#0b0f19', show: false, webPreferences });
  mainWin.once('ready-to-show', () => mainWin?.show());
  mainWin.on('closed', () => { mainWin = null; });
  mainWin.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3) dialog.showErrorBox('hqvm', `Could not load ${url.split('#')[0]}: ${desc}`);
  });
  mainWin.loadURL(appUrl());
  return mainWin;
}
function showMain() {
  if (!mainWin) return createMain();
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
  return mainWin;
}

/** One VM's console in its own window, titled with the VM name. */
function openConsole(vm, url = appUrl(`&console=${encodeURIComponent(vm)}`)) {
  const id = `${new URL(url).origin} ${vm}`;
  const old = consoles.get(id);
  if (old && !old.isDestroyed()) { old.show(); old.focus(); return old; }
  const title = `${vm} - hqvm console`;
  const w = new BrowserWindow({ width: 1040, height: 800, title, icon: iconPath, backgroundColor: '#000000', webPreferences });
  w.on('page-title-updated', (e) => e.preventDefault()); // the web app's <title> must not replace the VM name
  w.on('closed', () => consoles.delete(id));
  w.setMenuBarVisibility(false);
  w.loadURL(url);
  consoles.set(id, w);
  return w;
}

/** hqvm://console/<vm> and hqvm://new, from the web app, the OS or a second launch. */
function handleDeepLink(link) {
  let u; try { u = new URL(link); } catch { return; }
  if (u.protocol !== 'hqvm:') return;
  const vm = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
  if (u.hostname === 'console' && vm) openConsole(vm);
  else if (u.hostname === 'new') newVm();
  else showMain();
}

// Every window, whoever made it: stay on the server's origin, send the rest to the system browser.
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('hqvm:')) { handleDeepLink(url); return { action: 'deny' }; }
    if (isAllowed(url)) {
      const vm = new URLSearchParams(new URL(url).hash.slice(1)).get('console');
      if (vm) { openConsole(vm, url); return { action: 'deny' }; }
      return { action: 'allow', overrideBrowserWindowOptions: { icon: iconPath, webPreferences } };
    }
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  const guard = (e, url) => {
    if (url.startsWith('hqvm:')) { e.preventDefault(); handleDeepLink(url); return; }
    if (isAllowed(url)) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.on('will-attach-webview', (e) => e.preventDefault());
});

// ---- menu actions ----------------------------------------------------------------------------

/** The web app owns the "new VM" screen. It gets a hash and an event; it can listen to either. */
function newVm() {
  const w = showMain();
  const go = () => w.webContents.executeJavaScript(`location.hash = '#new'; window.dispatchEvent(new CustomEvent('hqvm:new-vm'));`).catch(() => {});
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', go); else go();
}

async function openDataFolder() {
  try {
    const h = await rpc('host'); // home is <data>/vms
    const dir = path.dirname(h.home);
    const err = await shell.openPath(fs.existsSync(dir) ? dir : h.home);
    if (err) throw new Error(err);
  } catch (e) { dialog.showErrorBox('hqvm', `Could not open the data folder: ${e.message}`); }
}

function userShim() { return path.join(os.homedir(), '.local', 'bin', 'hqvm'); }
/** The bundled shim that ships in resources/bin (also what the deb links to /usr/bin/hqvm). */
function bundledShim() { return app.isPackaged ? path.join(process.resourcesPath, 'bin', 'hqvm') : path.join(here, '..', 'build', 'hqvm'); }
function installedCli() {
  for (const p of [userShim(), '/usr/bin/hqvm', '/usr/local/bin/hqvm']) if (fs.existsSync(p)) return p;
  return null;
}

/** Where the CLI entry lives: resources/bin/hqvm-cli.cjs (it loads ../cli/dist/cli.js). */
function cliEntry() { return app.isPackaged ? path.join(process.resourcesPath, 'bin', 'hqvm-cli.cjs') : path.join(here, '..', 'build', 'hqvm-cli.cjs'); }

/** `ELECTRON_RUN_AS_NODE=1 exec "<app binary>" "<resources>/bin/hqvm-cli.cjs" "$@"` with this install's paths. */
function shimScript() {
  const head = `#!/bin/sh\n${SHIM_MARK}: the hqvm command line tool, run with the Node inside the hqvm desktop app.\n# Written by "Install hqvm command line tool". Run that again if you move the app.\n`;
  if (process.env.APPIMAGE) {
    // An AppImage mounts at a new path on every run, so nothing inside it has a stable path. A small
    // loader outside the image finds the bundled entry from the running binary. (Not `-e`: commander
    // reads its arguments differently under --eval.)
    // The trailing --no-sandbox is for the AppImage launcher: on systems without user namespaces it
    // would otherwise put that flag before the script, where Node rejects it. The loader drops it.
    const loader = path.join(app.getPath('userData'), 'hqvm-cli-loader.cjs');
    fs.mkdirSync(path.dirname(loader), { recursive: true });
    fs.writeFileSync(loader, `// ${SHIM_MARK.slice(2)}: loads the hqvm CLI from inside the mounted AppImage.\nif (process.argv.at(-1) === '--no-sandbox') process.argv.pop();\nconst path = require('node:path');\nrequire(path.join(path.dirname(process.execPath), 'resources', 'bin', 'hqvm-cli.cjs'));\n`);
    return `${head}ELECTRON_RUN_AS_NODE=1 exec ${shq(process.env.APPIMAGE)} ${shq(loader)} "$@" --no-sandbox\n`;
  }
  return `${head}ELECTRON_RUN_AS_NODE=1 exec ${shq(process.execPath)} ${shq(cliEntry())} "$@"\n`;
}

async function installCli() {
  const dest = userShim();
  try {
    if (fs.existsSync(dest) && !fs.readFileSync(dest, 'utf8').includes(SHIM_MARK)) {
      const { response } = await dialog.showMessageBox({ type: 'question', message: 'Replace the existing hqvm command?', detail: `${dest} exists and was not installed by this app.`, buttons: ['Replace', 'Cancel'], defaultId: 1, cancelId: 1 });
      if (response !== 0) return;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.rmSync(dest, { force: true }); // a dangling or foreign symlink would be written through
    fs.writeFileSync(dest, shimScript(), { mode: 0o755 });
    fs.chmodSync(dest, 0o755);
    const onPath = (process.env.PATH || '').split(':').includes(path.dirname(dest));
    await dialog.showMessageBox({ type: 'info', message: 'hqvm command line tool installed', detail: `${dest}\n\nTry: hqvm ls` + (onPath ? '' : `\n\n${path.dirname(dest)} is not on your PATH yet. Add this to your shell profile:\n  export PATH="$HOME/.local/bin:$PATH"`) });
  } catch (e) {
    const manual = process.env.APPIMAGE ? 'An AppImage has no fixed path to link to. Install the CLI with npm instead:\n  npm install -g @profullstack/hqvm' : `Run it directly, or link it somewhere on your PATH:\n  ${bundledShim()}`;
    await dialog.showMessageBox({ type: 'warning', message: 'Could not install the hqvm command', detail: `${e.message}\n\nThe command line tool is bundled with the app. ${manual}` });
  }
}

function mcpConfig() {
  const server = { command: installedCli() || 'hqvm', args: ['mcp'] };
  if (!target.local) server.env = { HQVM_URL: target.url, HQVM_KEY: target.key };
  return JSON.stringify({ mcpServers: { hqvm: server } }, null, 2);
}
async function copyMcpConfig() {
  clipboard.writeText(mcpConfig());
  if (!installedCli()) await dialog.showMessageBox({ type: 'info', message: 'MCP config copied', detail: 'It runs "hqvm mcp", and the hqvm command is not installed yet. Use "Install hqvm Command Line Tool" in this menu first.' });
}

function connectDialog() {
  if (connectWin) { connectWin.focus(); return; }
  connectWin = new BrowserWindow({ width: 460, height: 380, resizable: false, minimizable: false, maximizable: false, parent: mainWin ?? undefined, modal: !!mainWin, title: 'Connect to another server', icon: iconPath, show: false, webPreferences: { ...webPreferences, preload: path.join(here, 'preload.cjs') } });
  connectWin.setMenuBarVisibility(false);
  connectWin.once('ready-to-show', () => connectWin?.show());
  connectWin.on('closed', () => { connectWin = null; });
  connectWin.loadFile(path.join(here, 'connect.html'));
}
const fromConnect = (e) => !!connectWin && e.sender === connectWin.webContents;
ipcMain.on('connect:cancel', (e) => { if (fromConnect(e)) connectWin.close(); });
ipcMain.handle('connect:submit', async (e, { url, key } = {}) => {
  if (!fromConnect(e)) return { error: 'not allowed' };
  let u;
  try { u = new URL(/^https?:\/\//i.test(url) ? url : `http://${url}`); } catch { return { error: 'That is not a URL. Example: http://192.168.1.20:7780' }; }
  if (!key) return { error: 'Enter the server key (run "hqvm key" on that machine).' };
  try {
    const res = await fetch(`${u.origin}/api/v1/host`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
    if (res.status === 401) return { error: 'The server refused that key.' };
    if (!res.ok) return { error: `The server answered HTTP ${res.status}. Is it an hqvm server?` };
    await res.json();
  } catch (err) { return { error: `Could not reach ${u.origin}: ${err.cause?.code || err.message}` }; }
  useTarget({ url: u.origin, key, local: false });
  connectWin?.close();
  return { ok: true };
});

function useTarget(t) {
  target = t;
  allowed.add(new URL(t.url).origin);
  for (const w of consoles.values()) if (!w.isDestroyed()) w.close();
  showMain().loadURL(appUrl());
  trayState = '';
  buildMenu();
  refreshTray();
}

function buildMenu() {
  const mac = process.platform === 'darwin';
  const hqvm = [
    { label: 'New VM', accelerator: 'CmdOrCtrl+N', click: newVm },
    { type: 'separator' },
    { label: 'Open Data Folder', enabled: target.local, click: openDataFolder },
    { label: 'Copy API Key', click: () => clipboard.writeText(target.key) },
    { label: 'Copy MCP Config', click: copyMcpConfig },
    { label: 'Install hqvm Command Line Tool', click: installCli },
    { type: 'separator' },
    { label: 'Connect to Another Server...', click: connectDialog },
    { label: 'Back to This Machine', visible: !target.local, click: () => useTarget({ url: local.url, key: local.key, local: true }) },
    { type: 'separator' },
    { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: 'hqvm', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, ...hqvm] }] : [{ label: 'hqvm', submenu: hqvm }]),
    { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
  ]));
}

// ---- tray: VMs with start/stop ----------------------------------------------------------------

async function refreshTray() {
  if (!tray) return;
  let vms = [], error = '';
  try { vms = await rpc('list'); } catch (e) { error = e.message; }
  if (!tray || closed) return;
  const state = JSON.stringify([target.url, error, vms.map((v) => [v.name, v.state])]);
  if (state === trayState) return;
  trayState = state;
  const act = (op, name) => async () => {
    try { await rpc(op, { name }); } catch (e) { dialog.showErrorBox('hqvm', e.message); }
    trayState = ''; refreshTray();
  };
  const running = vms.filter((v) => v.state !== 'stopped').length;
  tray.setToolTip(error ? `hqvm: ${error}` : `hqvm: ${running} running of ${vms.length}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: target.local ? 'This machine' : new URL(target.url).host, enabled: false },
    ...(error ? [{ label: error.slice(0, 60), enabled: false }] : vms.length ? vms.map((v) => ({
      label: `${v.name}  (${v.state})`,
      submenu: [
        v.state === 'stopped' ? { label: 'Start', click: act('start', v.name) } : { label: 'Stop', click: act('stop', v.name) },
        { label: 'Open Console', enabled: v.state !== 'stopped', click: () => openConsole(v.name) },
      ],
    })) : [{ label: 'No VMs yet', enabled: false }]),
    { type: 'separator' },
    { label: 'Show hqvm', click: showMain },
    { label: 'New VM', click: newVm },
    { type: 'separator' },
    { label: 'Quit (VMs keep running)', click: () => app.quit() },
  ]));
}
function createTray() {
  try {
    const size = process.platform === 'darwin' ? 18 : 22;
    tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: size, height: size }));
    tray.on('click', showMain);
    refreshTray();
    trayTimer = setInterval(refreshTray, 5000);
  } catch (e) { console.warn(`hqvm desktop: no tray (${e.message})`); tray = null; }
}

// ---- startup ---------------------------------------------------------------------------------

async function warnIfNoQemu() {
  let h; try { h = await rpc('host'); } catch { return; }
  if (h.qemu) return;
  const cmd = process.platform === 'darwin' ? 'brew install qemu' : 'sudo apt install qemu-system-x86 ovmf';
  const { response } = await dialog.showMessageBox({ type: 'warning', message: 'QEMU is not installed', detail: `hqvm runs VMs with QEMU, and qemu-system-x86_64 was not found on this machine. Install it, then start the app again:\n\n  ${cmd}\n\nYou can still connect to another hqvm server from the hqvm menu.`, buttons: ['Copy Command', 'OK'], defaultId: 1, cancelId: 1 });
  if (response === 0) clipboard.writeText(cmd);
}

async function start() {
  let hq;
  try {
    hq = await import(pathToFileURL(path.join(cliDir, 'dist', 'index.js')).href);
    // Port 0: any free port. The key is the machine key, so the CLI and the app share VMs and key.
    local = await hq.serve({ port: 0, host: '127.0.0.1', key: hq.serverKey() });
  } catch (e) {
    console.error(`hqvm desktop: could not start the server: ${e.stack || e}`);
    dialog.showErrorBox('hqvm could not start', `${e.message}\n\n${app.isPackaged ? 'Reinstall the app.' : 'Run "npm run stage" in apps/desktop first.'}`);
    app.exit(1);
    return;
  }
  target = { url: local.url, key: local.key, local: true };
  allowed.add(new URL(local.url).origin);
  console.log(`hqvm desktop ${app.getVersion()} (hqvm ${hq.VERSION}): serving ${local.url}`);

  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(PERMISSIONS.has(permission) && isAllowed(wc.getURL())));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => PERMISSIONS.has(permission) && allowed.has(origin));
  if (app.isPackaged) app.setAsDefaultProtocolClient('hqvm');

  buildMenu();
  createMain();
  createTray();
  warnIfNoQemu();
  const link = process.argv.find((a) => a.startsWith('hqvm://'));
  if (link) handleDeepLink(link);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!local) return;
    const link = argv.find((a) => a.startsWith('hqvm://'));
    if (link) handleDeepLink(link); else showMain();
  });
  app.on('open-url', (e, url) => { e.preventDefault(); if (local) handleDeepLink(url); });
  app.on('activate', () => { if (local) showMain(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  // Close the API, leave the VMs: QEMU is daemonized and does not belong to this process.
  app.on('before-quit', (e) => {
    if (closed || !local) return;
    e.preventDefault();
    closed = true;
    clearInterval(trayTimer);
    Promise.race([local.close(), new Promise((r) => setTimeout(r, 3000))]).finally(() => { console.log('hqvm desktop: server closed, VMs keep running'); app.quit(); });
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.quit());
  app.whenReady().then(start);
}
