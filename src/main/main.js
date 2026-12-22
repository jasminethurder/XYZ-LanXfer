'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const {
  app, BrowserWindow, ipcMain, Menu, Tray, Notification, shell, dialog, nativeImage, nativeTheme, protocol, net, screen,
} = require('electron');
const { Config } = require('./config');
const { History } = require('./history');
const { Engine } = require('./engine');
const { Relay } = require('./relay');
const { Updater } = require('./updater');
const { spawn } = require('child_process');
const clip = require('./clipboard');
const U = require('./util');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const DEV = process.argv.includes('--dev') || !app.isPackaged;
const ROOT = path.join(__dirname, '..', '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const ASSETS = path.join(ROOT, 'assets');

// A second profile lets two copies run on one computer (for testing): LANXFER_PROFILE=b LANXFER_PORT=17800
const PROFILE = process.env.LANXFER_PROFILE || '';
const VERSION = (PROFILE && process.env.LANXFER_FAKE_VERSION) || app.getVersion(); // only with a test profile
app.setName('XYZ LanXfer');
app.setPath('userData', path.join(app.getPath('appData'), 'LanXfer-desktop' + (PROFILE ? '-' + PROFILE : '')));

protocol.registerSchemesAsPrivileged([
  { scheme: 'lxf', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// A small log next to the settings, for figuring out problems on someone else's computer.
let logFile = null;
function log(...args) {
  const line = `${new Date().toISOString()} ${args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
  if (DEV) process.stdout.write(line);
  try {
    if (!logFile) logFile = path.join(app.getPath('userData'), 'lanxfer.log');
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1 << 20) fs.renameSync(logFile, logFile + '.1');
    fs.appendFileSync(logFile, line);
  } catch (_) {}
}
process.on('uncaughtException', (e) => log('uncaught', e));
process.on('unhandledRejection', (e) => log('unhandled', e));

let win = null;
let tray = null;
let engine = null;
let config = null;
let quitting = false;
let rendererReady = false;
let view = { peerId: null, visible: false };
const pending = [];               // paths handed to XYZ LanXfer from outside, waiting for "send to whom"
const liveNotifications = new Set();
const thumbCache = new Map();

// ---------- paths handed to us (Dock, Finder "Open With", Windows "Send to", command line) ----------
function argvPaths(argv) {
  return argv.slice(1).filter((a) => a && !a.startsWith('-') && path.isAbsolute(a) && a !== process.execPath && !a.endsWith('.asar') && path.resolve(a) !== ROOT && U.exists(a));
}

function handOver(paths) {
  const list = paths.filter(U.exists);
  if (!list.length) return;
  pending.push(...list);
  showWindow();
  flushPending();
}

function flushPending() {
  if (!rendererReady || !win || !pending.length) return;
  win.webContents.send('pending', pending.splice(0));
}

app.on('open-file', (e, p) => {
  e.preventDefault();
  if (app.isReady()) handOver([p]);
  else pending.push(p);
});

app.on('second-instance', (_e, argv) => {
  const paths = argvPaths(argv);
  if (paths.length) handOver(paths);
  else showWindow();
});

// ---------- window ----------
function iconPath(name) {
  return path.join(ASSETS, name);
}

function windowBounds() {
  const saved = config.get('window');
  const def = { width: 1120, height: 750 };
  if (!saved) return def;
  const area = screen.getDisplayMatching(saved).workArea;
  const fits = saved.x >= area.x - 50 && saved.y >= area.y - 50 && saved.x + 200 < area.x + area.width && saved.y + 100 < area.y + area.height;
  return fits ? saved : { width: saved.width || def.width, height: saved.height || def.height };
}

function overlayColors() {
  const dark = nativeTheme.shouldUseDarkColors;
  return { color: '#00000000', symbolColor: dark ? '#e8e8ea' : '#1d1d1f', height: 46 };
}

function createWindow() {
  const b = windowBounds();
  win = new BrowserWindow({
    ...b,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: 'XYZ LanXfer',
    titleBarStyle: IS_MAC ? 'hiddenInset' : 'hidden',
    trafficLightPosition: { x: 18, y: 19 },
    titleBarOverlay: IS_MAC ? undefined : overlayColors(),
    vibrancy: IS_MAC ? 'sidebar' : undefined,
    visualEffectState: 'followWindow',
    backgroundColor: IS_MAC ? '#00000000' : nativeTheme.shouldUseDarkColors ? '#202020' : '#f3f3f3',
    icon: IS_MAC ? undefined : iconPath('icon.png'),
    webPreferences: {
      preload: path.join(ROOT, 'src', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      spellcheck: false,
      devTools: DEV,
    },
  });
  if (b.maximized) win.maximize();
  win.loadURL('lxf://app/index.html');
  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  win.webContents.on('will-navigate', (e, url) => { if (!String(url).startsWith('lxf://app/')) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  const saveBounds = U.debounce(() => {
    if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    config.set('window', { ...win.getNormalBounds(), maximized: win.isMaximized() });
  }, 500);
  win.on('resize', saveBounds);
  win.on('move', saveBounds);
  win.on('focus', () => sendView());
  win.on('close', (e) => {
    if (quitting) return;
    const background = IS_MAC || config.get('prefs').runInBackground;
    if (!background) return; // closing quits
    e.preventDefault();
    win.hide();
    if (!IS_MAC && !config.get('backgroundTipShown')) {
      config.set('backgroundTipShown', true);
      showNotification({ title: 'XYZ LanXfer 还在后台运行', body: '别的设备仍然可以发文件过来。在任务栏右下角的图标里可以打开或退出。' });
    }
  });
  win.on('closed', () => { win = null; rendererReady = false; });
  win.webContents.on('did-start-loading', () => { rendererReady = false; });
}

let startHidden = false;

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
  if (IS_MAC) app.focus({ steal: true });
}

function sendView() {
  if (win && rendererReady) win.webContents.send('focus');
}

const toRenderer = (channel, data) => { if (win && rendererReady && !win.isDestroyed()) win.webContents.send(channel, data); };

// ---------- state for the window ----------
function meta() {
  const r = config.get('relay');
  return {
    self: engine.selfInfo(),
    prefs: config.get('prefs'),
    peers: engine.peerList(),
    relay: {
      config: r,
      status: engine.relay.status,
      setup: engine.relay.setupCommand(),
      shell: IS_WIN ? 'PowerShell' : '终端',
    },
    lastRead: config.get('lastRead'),
    lastTarget: config.get('lastTarget'),
    welcomed: config.get('welcomed'),
    update: engine.updater.publicStatus(),
    lanBlocked: engine.lanBlocked,
  };
}

function fullState() {
  return { ...meta(), items: engine.history.list(), platform: process.platform, dev: DEV, profile: PROFILE };
}

// ---------- protocol: the app's own pages, thumbnails and pictures ----------
const VENDOR = {
  'preact.js': ['preact', 'dist', 'preact.module.js'],
  'hooks.js': ['preact', 'hooks', 'dist', 'hooks.module.js'],
  'htm.js': ['htm', 'dist', 'htm.module.js'],
};
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

function itemFile(key) {
  const it = engine.history.get(key);
  if (!it || !it.paths || !it.paths.length) return null;
  const p = it.paths[0];
  return U.exists(p) ? p : null;
}

const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

// thumbnail: pictures are decoded directly (fast, works everywhere); other files ask the system, briefly.
async function thumbnail(p, size) {
  const k = p + '|' + size;
  if (thumbCache.has(k)) return thumbCache.get(k);
  let img = null;
  if (U.IMAGE_EXT.test(p)) {
    try {
      const full = nativeImage.createFromPath(p);
      if (!full.isEmpty()) {
        const { width, height } = full.getSize();
        const scale = Math.min(1, size / Math.max(width, height));
        img = scale < 1 ? full.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'good' }) : full;
      }
    } catch (_) {}
  }
  if ((!img || img.isEmpty()) && (IS_MAC || IS_WIN)) {
    try { img = await withTimeout(nativeImage.createThumbnailFromPath(p, { width: size, height: size }), 4000); } catch (_) { img = null; }
  }
  if (!img || img.isEmpty()) { thumbCache.set(k, null); return null; }
  const png = img.toPNG();
  thumbCache.set(k, png);
  if (thumbCache.size > 300) thumbCache.delete(thumbCache.keys().next().value);
  return png;
}

function registerProtocol() {
  protocol.handle('lxf', async (req) => {
    const u = new URL(req.url);
    try {
      if (u.host === 'app') {
        let rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
        let file;
        if (rel.startsWith('vendor/')) {
          const v = VENDOR[rel.slice(7)];
          if (!v) return new Response('not found', { status: 404 });
          file = path.join(ROOT, 'node_modules', ...v);
        } else if (rel.startsWith('assets/')) {
          file = path.join(ASSETS, path.normalize(rel.slice(7)));
          if (!file.startsWith(ASSETS)) return new Response('no', { status: 403 });
        } else {
          file = path.join(RENDERER, path.normalize(rel));
          if (!file.startsWith(RENDERER)) return new Response('no', { status: 403 });
        }
        let body = await fs.promises.readFile(file);
        // Preact's hooks import "preact" by bare name; point it at the same copy the app loads.
        if (rel === 'vendor/hooks.js') body = body.toString('utf8').replace(/from\s*["']preact["']/g, 'from"./preact.js"');
        return new Response(body, { headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' } });
      }
      if (u.host === 'thumb') {
        const p = itemFile(decodeURIComponent(u.pathname.slice(1)));
        if (!p) return new Response('', { status: 404 });
        const png = await thumbnail(p, Math.min(1200, Number(u.searchParams.get('s')) || 480));
        if (!png) return new Response('', { status: 404 });
        return new Response(png, { headers: { 'content-type': 'image/png', 'cache-control': 'max-age=3600' } });
      }
      if (u.host === 'file') {
        const p = itemFile(decodeURIComponent(u.pathname.slice(1)));
        if (!p || !U.IMAGE_EXT.test(p)) return new Response('', { status: 404 });
        if (/\.(heic|heif|tiff?)$/i.test(p)) {
          const png = await thumbnail(p, 2400);
          return png ? new Response(png, { headers: { 'content-type': 'image/png' } }) : new Response('', { status: 404 });
        }
        return net.fetch(pathToFileURL(p).toString());
      }
    } catch (e) {
      return new Response(String(e.message || e), { status: 500 });
    }
    return new Response('not found', { status: 404 });
  });
}

// ---------- notifications ----------
function showNotification({ id, group, title, body, onClick, actions, onAction }) {
  if (!Notification.isSupported()) { attention(); return; }
  const prefs = config.get('prefs');
  const n = new Notification({
    id, groupId: group, title, body, silent: !prefs.sound,
    icon: IS_MAC ? undefined : iconPath('icon.png'),
    actions: IS_MAC && actions ? actions.map((text) => ({ type: 'button', text })) : undefined,
  });
  n.on('click', () => { liveNotifications.delete(n); if (onClick) onClick(); else showWindow(); });
  n.on('action', (_e, index) => { liveNotifications.delete(n); if (onAction) onAction(index); });
  n.on('close', () => liveNotifications.delete(n));
  n.on('failed', (_e, err) => { log('notification failed:', err); liveNotifications.delete(n); attention(); });
  liveNotifications.add(n);
  n.show();
}

// attention bounces the Dock icon / flashes the taskbar when a notification cannot be shown.
function attention() {
  if (IS_MAC && app.dock) app.dock.bounce('informational');
  else if (win) win.flashFrame(true);
}

function goTo(item) {
  showWindow();
  const go = () => toRenderer('navigate', { peerId: item.peerId, key: item.key });
  if (rendererReady) go(); else setTimeout(go, 800);
}

function lookingAt(peerId) {
  return win && win.isVisible() && win.isFocused() && !win.isMinimized() && (view.peerId === peerId || view.peerId === 'all');
}

function announce(item) {
  const prefs = config.get('prefs');
  updateBadge();
  updateTrayMenu();
  if (prefs.revealOnDone && item.type === 'batch' && item.paths && item.paths[0]) shell.showItemInFolder(item.paths[0]);
  if (!prefs.notify || lookingAt(item.peerId)) return;
  if (prefs.privateNotifications) {
    showNotification({ title: 'XYZ LanXfer', body: item.state === 'error' ? '有一项传输未完成' :
      item.type === 'text' ? '收到一条文字' : '收到新的文件', onClick: () => goTo(item) });
    return;
  }
  const who = item.peerName || '对方';
  if (item.type === 'text') {
    const t = item.text.replace(/\s+/g, ' ').trim();
    showNotification({
      id: item.key, group: item.peerId,
      title: who,
      body: (t.length > 140 ? t.slice(0, 140) + '…' : t) + (item.copied ? '\n已复制到剪贴板' : ''),
      onClick: () => goTo(item),
      actions: item.copied ? undefined : ['复制'],
      onAction: () => clip.writeText(item.text),
    });
    return;
  }
  const size = U.fmtSize(item.bytes);
  const what = item.kind === 'folder' ? `文件夹「${item.name}」· ${item.fileCount} 个文件 · ${size}`
    : item.kind === 'files' ? `${item.fileCount} 个文件 · ${size}` : `${item.name} · ${size}`;
  const partial = item.state === 'error';
  showNotification({
    id: item.key, group: item.peerId,
    title: partial ? `${who} 发来的文件没有收全` : `${who} 发来了${item.kind === 'folder' ? '文件夹' : item.fileCount > 1 ? ` ${item.fileCount} 个文件` : '文件'}`,
    body: what + (item.copied ? '\n已复制到剪贴板' : ''),
    onClick: () => goTo(item),
    actions: ['打开'],
    onAction: () => openItem(item.key),
  });
}

// ---------- badge & tray ----------
let badgeImg = null;
function updateBadge() {
  const n = engine.unreadCount();
  if (IS_MAC) app.dock && app.dock.setBadge(n ? String(n > 99 ? '99+' : n) : '');
  else if (process.platform === 'linux') app.setBadgeCount(n);
  if (IS_WIN && win) {
    if (!badgeImg) badgeImg = nativeImage.createFromPath(iconPath('badge.png'));
    win.setOverlayIcon(n ? badgeImg : null, n ? `${n} 条未读` : '');
  }
  if (tray) {
    tray.setImage(trayImage(n > 0));
    tray.setToolTip(n ? `XYZ LanXfer · ${n} 条新消息` : 'XYZ LanXfer');
  }
}

function trayImage(unread) {
  if (IS_MAC) {
    const img = nativeImage.createFromPath(iconPath(unread ? 'trayUnreadTemplate.png' : 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(iconPath(unread ? 'tray-unread.png' : 'tray.png'));
}

function createTray() {
  if (!config.get('prefs').showTray) return;
  tray = new Tray(trayImage(false));
  tray.setToolTip('XYZ LanXfer');
  if (!IS_MAC) tray.on('click', () => { if (win && win.isVisible() && win.isFocused()) win.hide(); else showWindow(); });
  tray.on('drop-files', (_e, files) => handOver(files));
  updateTrayMenu();
}

const updateTrayMenu = U.debounce(() => {
  if (!tray) return;
  const recent = engine.history.list()
    .filter((x) => x.dir === 'in' && x.type === 'batch' && (x.state === 'done' || x.state === 'error') && x.paths && x.paths.length)
    .sort((a, b) => b.time - a.time).slice(0, 6);
  const online = engine.peerList().filter((p) => p.route);
  const running = engine.history.list().filter((x) => x.state === 'running').length;
  const template = [
    { label: `${config.get('name')}${online.length ? ` · ${online.length} 台设备在线` : ''}`, enabled: false },
    ...(running ? [{ label: `${running} 个传输进行中`, enabled: false }] : []),
    { type: 'separator' },
    { label: '检查更新…', click: checkUpdates },
    ...(engine.updater.bestOffer() ? [{ label: `更新到 ${engine.updater.bestOffer().version}…`, click: () => { showWindow(); toRenderer('open-settings', 'about'); } }] : []),
    { label: '打开 XYZ LanXfer', click: showWindow },
    { label: '发送文件…', click: () => pickAndHandOver() },
    { label: '打开接收文件夹', click: openSaveDir },
    { type: 'separator' },
    {
      label: '最近收到',
      enabled: recent.length > 0,
      submenu: recent.map((x) => ({
        label: `${x.name.length > 36 ? x.name.slice(0, 34) + '…' : x.name}  —  ${x.peerName}`,
        click: () => (x.kind === 'files' ? shell.showItemInFolder(x.paths[0]) : shell.openPath(x.paths[0])),
      })),
    },
    { type: 'separator' },
    { label: '设置…', click: () => { showWindow(); toRenderer('open-settings'); } },
    { label: '退出 XYZ LanXfer', click: quit },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}, 500);

async function pickAndHandOver() {
  const r = await dialog.showOpenDialog(win && win.isVisible() ? win : undefined, {
    title: '选择要发送的文件',
    properties: IS_MAC ? ['openFile', 'openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
  });
  if (!r.canceled && r.filePaths.length) handOver(r.filePaths);
}

function openSaveDir() {
  const d = config.get('saveDir');
  fs.mkdirSync(d, { recursive: true });
  shell.openPath(d);
}

// ---------- menu ----------
function buildMenu() {
  if (!IS_MAC) { Menu.setApplicationMenu(null); return; }
  const send = (ch) => () => { showWindow(); toRenderer(ch); };
  const template = [
    {
      label: 'XYZ LanXfer',
      submenu: [
        { role: 'about', label: '关于 XYZ LanXfer' },
        { label: '检查更新…', click: checkUpdates },
        { type: 'separator' },
        { label: '设置…', accelerator: 'Cmd+,', click: send('open-settings') },
        { type: 'separator' },
        { role: 'services', label: '服务' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 XYZ LanXfer' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { label: '退出 XYZ LanXfer', accelerator: 'Cmd+Q', click: quit },
      ],
    },
    {
      label: '文件',
      submenu: [
        { label: '发送文件…', accelerator: 'Cmd+O', click: send('pick-files') },
        { label: '发送剪贴板内容', accelerator: 'Cmd+Shift+V', click: send('paste-send') },
        { type: 'separator' },
        { label: '添加设备…', accelerator: 'Cmd+N', click: send('add-device') },
        { label: '打开接收文件夹', accelerator: 'Cmd+Shift+R', click: openSaveDir },
        { type: 'separator' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' },
        { role: 'cut', label: '剪切' }, { role: 'copy', label: '拷贝' }, { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }, { type: 'separator' },
        { label: '搜索记录', accelerator: 'Cmd+F', click: send('focus-search') },
      ],
    },
    {
      label: '显示',
      submenu: [
        { label: '传输中心', accelerator: 'Cmd+0', click: send('home') },
        { role: 'resetZoom', label: '实际大小', accelerator: 'Cmd+Alt+0' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '进入全屏' },
        ...(DEV ? [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] : []),
      ],
    },
    { role: 'windowMenu', label: '窗口' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- item actions ----------
function openItem(key) {
  const it = engine.history.get(key);
  const p = itemFile(key);
  if (!it || !p) return '文件已经不在原来的位置了';
  if (it.kind === 'files') shell.showItemInFolder(p);
  else shell.openPath(p).then((err) => { if (err) shell.showItemInFolder(p); });
  return null;
}

function revealItem(key) {
  const p = itemFile(key);
  if (!p) return '文件已经不在原来的位置了';
  shell.showItemInFolder(p);
  return null;
}

// ---------- updating XYZ LanXfer itself ----------
// installUpdate swaps in the new version once this one has quit, then starts it.
async function installUpdate(platform, file) {
  if (engine.history.list().some(it => ['running', 'waiting'].includes(it.state))) {
    throw new Error('下载期间开始了新传输，请稍后再更新');
  }
  if (!app.isPackaged) throw new Error('开发版不能自动更新，安装包已经下载好了：' + file);
  if (IS_MAC) {
    const bundle = path.resolve(app.getPath('exe'), '..', '..', '..');
    if (!bundle.endsWith('.app')) throw new Error('找不到 XYZ LanXfer.app');
    try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); } catch (_) {
      shell.openPath(file);
      throw new Error('没有权限替换旧版本。已经打开安装包，请把 XYZ LanXfer 拖进「应用程序」');
    }
    const script = path.join(app.getPath('userData'), 'install-update.sh');
    fs.writeFileSync(script, fs.readFileSync(path.join(__dirname, 'install-mac.sh')), { mode: 0o700 });
    const child = spawn('/bin/sh', [script, String(process.pid), file, bundle, path.join(app.getPath('userData'), 'lanxfer.log')], { detached: true, stdio: 'ignore' });
    await require('node:events').once(child, 'spawn');
    child.unref();
    log('installing update', file);
    setTimeout(quit, 300);
    return;
  }
  if (IS_WIN) {
    if (process.env.PORTABLE_EXECUTABLE_FILE) {
      shell.showItemInFolder(file);
      throw new Error('免安装版不能自动更新。新版本的安装包已经下载好了，双击它安装即可');
    }
    // the NSIS installer: silent, then start the new version
    const child = spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true });
    await require('node:events').once(child, 'spawn');
    child.unref();
    log('installing update', file);
    setTimeout(quit, 600);
    return;
  }
  shell.showItemInFolder(file);
  throw new Error('这个系统上请手动安装新版本');
}

function checkUpdates() {
  showWindow();
  toRenderer('open-settings', 'about');
  engine.updater.check();
}

function checkIfDue() {
  if (config.get('prefs').autoUpdate && Date.now() - engine.updater.checkedAt >= 86400e3) engine.updater.check();
}

function onUpdateStatus(st) {
  toRenderer('update', st);
  if (st.checking || !st.offer || !config.get('prefs').notify) return;
  if (config.get('notifiedUpdate') === st.offer.version || st.state !== 'idle') return;
  config.set('notifiedUpdate', st.offer.version);
  showNotification({
    id: 'update-' + st.offer.version,
    title: `XYZ LanXfer ${st.offer.version} 可以更新了`,
    body: `${st.offer.from} 上有新版本，点一下就能更新，XYZ LanXfer 会自动重启。`,
    onClick: () => { showWindow(); toRenderer('open-settings', 'about'); },
  });
}

// ---------- IPC ----------
function ipc() {
  const h = (ch, fn) => ipcMain.handle(ch, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (e) { return { ok: false, error: e.message || String(e) }; }
  });

  h('state', () => {
    rendererReady = true;
    setTimeout(flushPending, 50);
    const last = config.get('lastVersion');
    if (last !== app.getVersion()) {
      config.set('lastVersion', app.getVersion());
      if (last) setTimeout(() => toRenderer('toast', `已经更新到 XYZ LanXfer ${app.getVersion()}`), 600);
    }
    return fullState();
  });
  h('view', (v) => {
    view = { ...view, ...v };
    if (v.peerId && win && win.isFocused()) { engine.markRead(v.peerId); updateBadge(); }
  });
  h('markRead', (peerId) => { engine.markRead(peerId); updateBadge(); toRenderer('meta', meta()); });

  h('send:paths', ({ peerIds, paths, clip: c }) => engine.sendPaths(peerIds, paths, { clip: !!c }));
  h('send:text', ({ peerIds, text }) => engine.sendText(peerIds, text));
  h('clipboard:read', () => clip.readForSend());
  h('send:clipboard', async ({ peerIds, allowText }) => {
    const got = await clip.readForSend();
    if (got.kind === 'files' || got.kind === 'image') {
      await engine.sendPaths(peerIds, got.paths, { clip: true });
      return { kind: got.kind, count: got.paths.length, name: path.basename(got.paths[0]) };
    }
    if (got.kind === 'text' && allowText) {
      engine.sendText(peerIds, got.text);
      return { kind: 'text' };
    }
    return got;
  });
  h('pick', async ({ peerIds, mode }) => {
    const props = mode === 'folder' ? ['openDirectory', 'multiSelections']
      : IS_MAC ? ['openFile', 'openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'];
    const r = await dialog.showOpenDialog(win, { title: mode === 'folder' ? '选择要发送的文件夹' : '选择要发送的文件', properties: props });
    if (r.canceled || !r.filePaths.length) return 0;
    if (!peerIds) return r.filePaths;
    await engine.sendPaths(peerIds, r.filePaths);
    return r.filePaths.length;
  });

  h('item:cancel', (key) => engine.cancel(key));
  h('item:retry', (key) => engine.retry(key));
  h('item:remove', (key) => engine.removeItem(key));
  h('item:open', (key) => { const err = openItem(key); if (err) throw new Error(err); });
  h('item:reveal', (key) => { const err = revealItem(key); if (err) throw new Error(err); });
  h('item:copy', (key) => {
    const it = engine.history.get(key);
    const paths = (it && it.paths || []).filter(U.exists);
    if (!paths.length) throw new Error('文件已经不在原来的位置了');
    clip.writeFiles(it.kind === 'folder' ? [paths[0]] : paths);
    return paths.length;
  });
  h('item:quicklook', (key) => {
    const p = itemFile(key);
    if (!p) throw new Error('文件已经不在原来的位置了');
    if (IS_MAC && win) win.previewFile(p);
    else shell.openPath(p);
  });
  h('item:paths', (key) => ((engine.history.get(key) || {}).paths || []).filter(U.exists));
  ipcMain.on('item:drag', (e, key) => {
    const it = engine.history.get(key);
    const files = ((it && it.paths) || []).filter(U.exists);
    if (!files.length) return;
    let icon = U.IMAGE_EXT.test(files[0]) && files.length === 1 ? nativeImage.createFromPath(files[0]) : nativeImage.createFromPath(iconPath('drag.png'));
    if (!icon.isEmpty() && Math.max(icon.getSize().width, icon.getSize().height) > 96) icon = icon.resize({ width: 96 });
    if (icon.isEmpty()) icon = nativeImage.createFromPath(iconPath('icon.png')).resize({ width: 48 });
    e.sender.startDrag({ file: files[0], files, icon });
  });

  h('peer:add', (addr) => engine.addPeer(addr));
  h('peer:alias', ({ id, alias }) => engine.setAlias(id, alias));
  h('peer:forget', (id) => engine.forgetPeer(id));
  h('history:clear', (peerId) => engine.clearHistory(peerId || null));

  h('settings:name', (name) => {
    const n = String(name || '').trim().slice(0, 40);
    if (!n) throw new Error('名字不能为空');
    config.set('name', n);
    engine.discovery && engine.discovery.burst();
    engine.emitMeta();
    updateTrayMenu();
    return n;
  });
  h('settings:chooseDir', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择接收文件夹', defaultPath: config.get('saveDir'), properties: ['openDirectory', 'createDirectory'], buttonLabel: '用这个文件夹',
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return setSaveDir(r.filePaths[0]);
  });
  h('settings:saveDir', (p) => setSaveDir(p));
  h('settings:prefs', (patch) => {
    const prefs = { ...config.get('prefs'), ...patch };
    config.set('prefs', prefs);
    applyPrefs(patch);
    engine.emitMeta();
    return prefs;
  });
  h('settings:relay', (cfg) => {
    const cur = config.get('relay');
    const next = {
      enabled: !!cfg.enabled,
      target: String(cfg.target ?? cur.target).trim(),
      port: Number(cfg.port ?? cur.port) || 22,
      dir: String(cfg.dir ?? cur.dir).trim(),
      mode: ['auto', 'lan', 'relay'].includes(cfg.mode) ? cfg.mode : cur.mode,
    };
    if (next.enabled && !U.validRelay(next)) throw new Error('请输入服务器地址和有效端口，例如 user@relay.example.com');
    config.set('relay', next);
    engine.relay.configChanged();
    engine.discovery && engine.discovery.burst();
    return next;
  });
  h('relay:sync', () => engine.relay.sync());
  h('relay:setup', (password) => engine.relay.setupKey(String(password || '')));
  h('folder:open', () => openSaveDir());
  h('copyText', (t) => clip.writeText(t));
  h('openExternal', (url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); });
  h('welcomed', () => config.set('welcomed', true));
  h('menu', (items) => new Promise((resolve) => {
    let picked = null;
    const build = (list) => list.map((it) => (it.type === 'separator' ? { type: 'separator' } : {
      label: it.label, enabled: it.enabled !== false, type: it.checked !== undefined ? 'checkbox' : 'normal', checked: it.checked,
      submenu: it.submenu ? build(it.submenu) : undefined,
      click: it.submenu ? undefined : () => { picked = it.id; resolve(it.id); },
    }));
    Menu.buildFromTemplate(build(items)).popup({ window: win, callback: () => setTimeout(() => resolve(picked), 30) });
  }));
  h('confirm', async ({ message, detail, ok, danger }) => {
    const r = await dialog.showMessageBox(win, {
      type: danger ? 'warning' : 'question', message, detail, buttons: [ok || '好', '取消'], defaultId: 0, cancelId: 1,
    });
    return r.response === 0;
  });
  h('app:quit', () => quit());
  h('update:check', () => engine.updater.check());
  h('update:install', async () => {
    if (engine.history.list().some(it => ['running', 'waiting'].includes(it.state))) {
      throw new Error('有未完成的传输，请先完成或取消后再更新');
    }
    await engine.updater.update();
    return true;
  });
  h('notify:test', () => new Promise((resolve) => {
    if (!Notification.isSupported()) return resolve({ ok: false, error: '这台电脑不支持系统通知' });
    const n = new Notification({ title: 'XYZ LanXfer 通知正常', body: '收到文件和消息时，会像这样提醒你。', silent: !config.get('prefs').sound });
    const done = (r) => { clearTimeout(t); resolve(r); };
    const t = setTimeout(() => done({ ok: false, error: '系统没有显示通知' }), 5000);
    n.on('show', () => done({ ok: true }));
    n.on('failed', (_e, err) => { log('test notification failed:', err); done({ ok: false, error: String(err) }); });
    n.on('click', () => { liveNotifications.delete(n); showWindow(); });
    liveNotifications.add(n);
    n.show();
  }));
  h('open:localNetwork', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork'));
  h('notify:settings', () => shell.openExternal(IS_MAC ? 'x-apple.systempreferences:com.apple.Notifications-Settings.extension' : 'ms-settings:notifications'));
}

function setSaveDir(p) {
  const dir = path.resolve(String(p || '').trim().replace(/^~(?=$|[\\/])/, require('os').homedir()));
  if (!dir || !path.isAbsolute(dir)) throw new Error('要写完整路径');
  fs.mkdirSync(dir, { recursive: true });
  fs.accessSync(dir, fs.constants.W_OK);
  config.set('saveDir', dir);
  engine.emitMeta();
  return dir;
}

function applyPrefs(patch = config.get('prefs')) {
  const prefs = config.get('prefs');
  if ('confirmReceive' in patch || 'lanPaused' in patch) {
    if (prefs.lanPaused && engine.prompting?.route === 'lan') engine.prompting.controller.abort();
    engine.discovery?.burst();
  }
  if ('theme' in patch) {
    nativeTheme.themeSource = prefs.theme === 'light' || prefs.theme === 'dark' ? prefs.theme : 'system';
  }
  if ('openAtLogin' in patch && app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: !!prefs.openAtLogin, args: ['--hidden'] });
  }
  if ('showTray' in patch) {
    if (prefs.showTray && !tray) createTray();
    if (!prefs.showTray && tray) { tray.destroy(); tray = null; }
  }
}

function quit() {
  quitting = true;
  app.quit();
}

// ---------- start ----------
app.whenReady().then(async () => {
  if (IS_WIN) app.setAppUserModelId('app.lanxfer.desktop');
  config = new Config({
    dataDir: app.getPath('userData'),
    appData: PROFILE ? null : app.getPath('appData'),
    downloads: app.getPath('downloads'),
    port: Number(process.env.LANXFER_PORT) || undefined,
  });
  const history = new History(app.getPath('userData'));
  engine = new Engine({ config, history, version: VERSION, clipboard: clip });
  engine.confirmReceive = async ({ type, body, remote, signal }) => {
    if (signal.aborted || quitting) return false;
    const label = value => String(value || '').replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 100);
    const what = type === 'text' ? '一条文字' :
      label(body.name || '文件') + ' · ' + (body.files?.length ?? Number(body.fileCount)) + ' 个文件 · ' +
      U.fmtSize(body.files?.reduce((sum, f) => sum + f.size, 0) ?? Number(body.bytes));
    showWindow();
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', message: '接收来自「' + label(body.from.name || '未知设备') + '」的内容？',
      detail: remote + '\n' + what + '\n\n请核对发送方。45 秒内没有确认将自动拒绝。',
      buttons: ['拒绝', '接收'], defaultId: 0, cancelId: 0, signal,
    });
    return response === 1;
  };
  engine.relay = new Relay(engine, { askpassDir: app.getPath('userData') });
  engine.updater = new Updater({
    engine, dir: path.join(app.getPath('userData'), 'updates'), version: VERSION,
    publicKey: require('./update-key'), install: installUpdate,
    request: require('./releases').githubClient(require('electron').session),
  });
  engine.updater.on('status', (st) => { onUpdateStatus(st); updateTrayMenu(); });

  const login = app.getLoginItemSettings();
  startHidden = process.argv.includes('--hidden') || !!login.wasOpenedAtLogin;

  registerProtocol();
  ipc();
  buildMenu();
  applyPrefs({ theme: true });
  nativeTheme.on('updated', () => {
    if (win && !IS_MAC) {
      win.setTitleBarOverlay(overlayColors());
      win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#202020' : '#f3f3f3');
    }
  });

  if (IS_WIN && Notification.handleActivation) {
    // A notification clicked from the Action Center after its object is gone.
    Notification.handleActivation((d) => {
      const m = /(?:in|out):[0-9a-f]+/i.exec((d && d.arguments) || '');
      const it = m && engine.history.get(m[0]);
      if (it) goTo(it); else showWindow();
    });
  }

  log('start', app.getVersion(), process.platform, process.arch, PROFILE || '');
  try {
    await engine.start();
    log('listening on', engine.port);
  } catch (e) {
    log('start failed', e);
    dialog.showErrorBox('XYZ LanXfer 启动失败', `不能开始监听网络端口：${e.message}`);
    quitting = true;
    app.quit();
    return;
  }

  engine.on('items', (list) => {
    toRenderer('items', list);
    if (list.some((x) => x.state !== 'running')) updateTrayMenu();
  });
  engine.on('removed', (keys) => { toRenderer('removed', keys); updateBadge(); });
  engine.on('meta', () => {
    const m = meta();
    toRenderer('meta', m);
    updateTrayMenu();
    onUpdateStatus(m.update);
  });
  engine.on('received', announce);
  engine.on('delivered', (item) => {
    if (config.get('prefs').notify && !lookingAt(item.peerId)) {
      showNotification({ title: 'XYZ LanXfer', body: config.get('prefs').privateNotifications ? '对方已取走中转内容' : item.peerName + ' 已取走 ' + (item.name || '文字'), onClick: () => goTo(item) });
    }
  });
  engine.on('log', (m) => log(m));


  createWindow();
  createTray();
  if (app.isPackaged && !PROFILE) {
    setTimeout(checkIfDue, 3000);
    setInterval(checkIfDue, 3600e3).unref();
  }
  updateBadge();
  const fromArgv = argvPaths(process.argv);
  if (fromArgv.length) pending.push(...fromArgv);
  if (pending.length) showWindow();

  app.on('activate', () => showWindow());
});

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { quitting = true; app.quit(); });

app.on('before-quit', () => {
  quitting = true;
  if (engine) engine.stop();
});

app.on('window-all-closed', () => {
  if (!IS_MAC && !(config && config.get('prefs').runInBackground)) app.quit();
});
