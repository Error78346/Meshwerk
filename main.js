// Meshwerk - Electron main process (one process, many windows)
const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFileSync } = require('child_process');
// updater is required lazily (after the first window is up) to keep startup lean
const checkForUpdates = (win, opts) => require('./updater').checkForUpdates(win, { ...opts, ask: askInWindow });

app.setAppUserModelId('com.meshwerk.app');

// Performance: let the GPU do the work, skip things we don't need.
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('force_high_performance_gpu'); // use the dedicated GPU on laptops / hybrid systems
app.commandLine.appendSwitch('enable-gpu-rasterization');
// (no zero-copy / occlusion tweaks: on some drivers they leave windows blank after sleep)
// test runs can use their own profile so they never touch the user's running Meshwerk
if (process.env.MESHWERK_TEST === '1' && process.env.MESHWERK_USERDATA) app.setPath('userData', process.env.MESHWERK_USERDATA);

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = {};
function loadSettings() {
  // first run after the rename: bring settings over from the old Forge3D profile
  const old = path.join(app.getPath('appData'), 'Forge3D', 'settings.json');
  if (!fs.existsSync(settingsFile()) && fs.existsSync(old)) {
    try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.copyFileSync(old, settingsFile()); } catch {}
  }
  try { settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { settings = {}; }
}
function saveSettings() {
  try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch {}
}

// per-window state, keyed by BrowserWindow
const winState = new Map(); // win -> { dirty, forceClose, pendingOpen }
let updateChecked = false;

const MODEL_EXT = ['msh', '3mf', 'stl', 'obj', 'ply', 'glb', 'gltf'];

function filesFromArgv(argv) {
  return argv.slice(1).filter((a) => {
    const ext = path.extname(a).slice(1).toLowerCase();
    return MODEL_EXT.includes(ext) && fs.existsSync(a);
  });
}

function iconPath() {
  const ico = path.join(__dirname, 'build', 'icon.ico');
  const png = path.join(__dirname, 'build', 'icon.png');
  if (fs.existsSync(ico)) return ico;
  if (fs.existsSync(png)) return png;
  return undefined;
}

function winOf(e) { return BrowserWindow.fromWebContents(e.sender); }

// Ask a question in Meshwerk's own pop-up inside the window (not Windows' plain message box).
// Falls back to the Windows box only if the page doesn't respond (e.g. it has frozen).
// Resolves to the index of the clicked button.
let askSeq = 0;
const askWaiting = new Map();
ipcMain.on('app:ask-reply', (_e, id, index) => { const r = askWaiting.get(id); if (r) { askWaiting.delete(id); r(index); } });
async function askInWindow(win, { title = 'Meshwerk', message = '', detail = '', buttons = ['OK'], defaultId = 0, cancelId = buttons.length - 1, type = 'info' } = {}) {
  const native = async () => (await dialog.showMessageBox(win, { type, title: 'Meshwerk', message: title === 'Meshwerk' ? message : title, detail: [title === 'Meshwerk' ? '' : message, detail].filter(Boolean).join('\n\n'), buttons, defaultId, cancelId })).response;
  if (!win || win.isDestroyed()) return cancelId;
  const alive = await Promise.race([win.webContents.executeJavaScript('!!window.__meshwerkAsk').catch(() => false), new Promise((r) => setTimeout(() => r(false), 1500))]);
  if (!alive) return native();
  if (win.isMinimized()) win.restore();
  win.focus();
  const id = ++askSeq;
  return new Promise((resolve) => {
    askWaiting.set(id, resolve);
    win.once('closed', () => { if (askWaiting.has(id)) { askWaiting.delete(id); resolve(cancelId); } });
    win.webContents.send('app:ask', { id, title, message, detail, buttons, defaultId, cancelId });
  });
}

// default save location, like 3D Builder: C:\Users\<you>\3D Objects (Documents/3D Objects on macOS/Linux)
function objectsDir() {
  const dir = (process.env.MESHWERK_TEST === '1' && process.env.MESHWERK_OBJECTS_DIR)
    || (process.platform === 'win32' ? path.join(app.getPath('home'), '3D Objects') : path.join(app.getPath('documents'), '3D Objects'));
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}

// projects are saved in 3D Objects\Meshwerk, and the copies made for Bambu Studio in its bambu folder
function inObjects(...parts) {
  const dir = path.join(objectsDir(), ...parts);
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}
const projectsDir = () => inObjects('Meshwerk');
const bambuDir = () => inObjects('Meshwerk', 'bambu');

// automated tests (MESHWERK_TEST=1): windows live off-screen, with no taskbar button and no focus
// steal, so they never interrupt the user. Hiding/minimizing instead would throttle rendering.
const TEST = process.env.MESHWERK_TEST === '1';

// Started as admin (e.g. "Run as administrator")? The page sandbox can't start in an elevated process
// on Windows (blank window). We never turn the sandbox off; instead Meshwerk reopens itself as the
// normal user (via explorer.exe, which starts programs unelevated) and this copy quits.
// (checked in parallel with Electron starting up, so it costs no launch time)
let ELEVATED = false;
const elevatedCheck = process.platform !== 'win32' ? Promise.resolve(false)
  : new Promise((res) => require('child_process').execFile('fltmc', { windowsHide: true }, (err) => res(!err))).then((v) => (ELEVATED = v));

// ---------- recovery files ----------
// Each window keeps a copy of unsaved work here while you edit. A normal close removes it, so anything
// left behind means Meshwerk was force-closed, crashed or lost power.
const recoveryDir = () => path.join(app.getPath('userData'), 'recovery');
const recoveryFile = (rid, ext) => path.join(recoveryDir(), `${rid}.${ext}`);
const goodRid = (rid) => /^[\w-]+$/.test(String(rid));
function dropRecovery(rid) {
  if (!goodRid(rid)) return;
  for (const ext of ['msh', 'json']) { try { fs.unlinkSync(recoveryFile(rid, ext)); } catch {} }
}
// left-over files that no open window is looking after, newest first
function orphans() {
  const taken = new Set([...winState.values()].map((s) => s.rid));
  let names = [];
  try { names = fs.readdirSync(recoveryDir()); } catch {}
  return names.filter((n) => n.endsWith('.json')).map((n) => {
    try {
      const rid = n.slice(0, -5);
      if (taken.has(rid) || !fs.existsSync(recoveryFile(rid, 'msh'))) return null;
      return { ...JSON.parse(fs.readFileSync(recoveryFile(rid, 'json'), 'utf8')), rid };
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.time - a.time);
}
let recoveryOffered = false;
const newRid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function createWindow(openPath = null, recover = null) {
  // cascade new windows from the focused one, keeping them on screen
  const opts = TEST ? { x: -20000, y: -20000, width: 1400, height: 900, skipTaskbar: true, enableLargerThanScreen: true } : { width: 1400, height: 900 };
  const from = TEST ? null : BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows().at(-1);
  if (from && !from.isMaximized() && !from.isFullScreen()) {
    const b = from.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    let x = b.x + 32, y = b.y + 32;
    if (x + b.width > area.x + area.width || y + b.height > area.y + area.height) { x = area.x + 20; y = area.y + 20; }
    Object.assign(opts, { x, y, width: b.width, height: b.height });
  }

  const win = new BrowserWindow({
    ...opts,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#1e1e1e',
    title: 'Meshwerk',
    icon: iconPath(),
    // Windows/Linux: our own dark title bar with native buttons drawn over it; macOS: inset traffic lights
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#1b1b1b', symbolColor: '#e8e8e8', height: 40 } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: !TEST,
      v8CacheOptions: 'bypassHeatCheck', // cache compiled JS from the first run on
    },
  });
  winState.set(win, { dirty: false, forceClose: false, pendingOpen: openPath, rid: recover || newRid(), recover });

  // never stay invisible: show even if the first paint is slow
  const reveal = () => { if (TEST) { win.setPosition(-20000, -20000); win.showInactive(); } else win.show(); };
  const showTimer = setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) reveal(); }, 2500);
  win.once('show', () => clearTimeout(showTimer));
  win.removeMenu();
  // never leave a blank window: reload if the page crashes or fails to load
  win.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit' || win.isDestroyed()) return;
    const st = winState.get(win);
    if (st) { st.dirty = false; st.recover = st.rid; } // the reloaded page picks its work back up
    setTimeout(() => win.reload(), 300);
  });
  win.webContents.on('did-fail-load', (_e, code, _desc, _url, isMain) => { if (isMain && code !== -3 && !win.isDestroyed()) setTimeout(() => win.reload(), 500); });
  win.loadFile(path.join(__dirname, 'dist', 'index.html'));
  win.once('ready-to-show', () => {
    reveal();
    // quiet update check once per run, a few seconds after start (installed builds only)
    if (!updateChecked && app.isPackaged && settings.autoUpdate !== false) {
      updateChecked = true;
      setTimeout(() => { if (!win.isDestroyed()) checkForUpdates(win, { silent: true, settings, saveSettings }); }, 4000);
    }
  });

  win.on('close', async (e) => {
    const st = winState.get(win);
    if (!st || st.forceClose || !st.dirty) return;
    e.preventDefault();
    if (st.asking) return; // already asking (X clicked twice)
    st.asking = true;
    try {
      const r = await askInWindow(win, {
        title: 'Save changes?', message: 'Do you want to save changes to your scene before closing?',
        buttons: ['Save', "Don't save", 'Cancel'], defaultId: 0, cancelId: 2,
      });
      if (r === 0) win.webContents.send('app:save-and-close');
      else if (r === 1) { st.forceClose = true; win.close(); }
    } finally { st.asking = false; }
  });
  win.on('closed', () => {
    const st = winState.get(win);
    if (st && (st.forceClose || !st.dirty) && !st.recover) dropRecovery(st.rid);
    winState.delete(win);
  });
  return win;
}

if (!app.requestSingleInstanceLock()) {
  // another Meshwerk is running: it opens a new window for us (see second-instance)
  app.quit();
} else {
  // every launch (shortcut, "Open with", double-click) gets its own window
  app.on('second-instance', (_e, argv) => {
    const files = filesFromArgv(argv);
    if (!files.length) { createWindow(); return; }
    for (const f of files) createWindow(f);
  });

  app.whenReady().then(async () => {
    loadSettings();
    if (await elevatedCheck) {
      // reopen unelevated (keeps the sandbox), then quit this admin copy
      app.releaseSingleInstanceLock();
      // guard against a loop when everything runs as admin (UAC switched off): only retry once a minute
      const marker = path.join(app.getPath('temp'), 'meshwerk-unelevate');
      let recent = false;
      try { recent = Date.now() - fs.statSync(marker).mtimeMs < 60000; } catch {}
      if (!recent) {
        try { fs.writeFileSync(marker, String(Date.now())); spawn('explorer.exe', [process.execPath], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); }
        catch { recent = true; }
      }
      if (recent) dialog.showErrorBox('Meshwerk', 'Meshwerk can\'t run as administrator. Please open it normally (not with "Run as administrator").');
      app.exit(0);
      return;
    }
    const files = filesFromArgv(process.argv);
    if (!files.length) createWindow();
    for (const f of files) createWindow(f);
  });
  app.on('window-all-closed', () => app.quit());
  // macOS delivers double-clicked / dropped-on-dock files through this event instead of argv
  app.on('open-file', (e, p) => {
    e.preventDefault();
    if (app.isReady()) createWindow(p); else app.whenReady().then(() => setTimeout(() => createWindow(p), 0));
  });
}

// ---------- IPC ----------
function readModel(p) {
  const buf = fs.readFileSync(p);
  return { path: p, name: path.basename(p), data: buf };
}

ipcMain.handle('app:startup-file', (e) => {
  const st = winState.get(winOf(e));
  const f = st && st.pendingOpen;
  if (st) st.pendingOpen = null;
  if (!f) return null;
  try { return readModel(f); } catch { return null; }
});

ipcMain.handle('app:new-window', (_e, rid) => { createWindow(null, rid && goodRid(rid) ? rid : null); });

ipcMain.handle('app:startup-info', (e) => {
  const st = winState.get(winOf(e));
  const info = { welcome: !TEST || process.env.MESHWERK_WELCOME === '1', recover: (st && st.recover) || null, orphans: [] };
  if (!recoveryOffered && !info.recover) { recoveryOffered = true; info.orphans = orphans(); }
  return info;
});
ipcMain.handle('recovery:write', (e, data, meta) => {
  const st = winState.get(winOf(e)); if (!st) return false;
  fs.mkdirSync(recoveryDir(), { recursive: true });
  // write beside, then swap in: a force-close mid-write must not spoil the last good copy
  const tmp = recoveryFile(st.rid, 'tmp');
  fs.writeFileSync(tmp, Buffer.from(data));
  fs.renameSync(tmp, recoveryFile(st.rid, 'msh'));
  fs.writeFileSync(recoveryFile(st.rid, 'json'), JSON.stringify({ ...meta, time: Date.now() }));
  return true;
});
ipcMain.handle('recovery:clear', (e) => { const st = winState.get(winOf(e)); if (st && !st.recover) dropRecovery(st.rid); });
ipcMain.handle('recovery:discard', (_e, rid) => dropRecovery(rid));
ipcMain.handle('recovery:read', (_e, rid) => {
  if (!goodRid(rid)) return null;
  try { return { data: fs.readFileSync(recoveryFile(rid, 'msh')), meta: JSON.parse(fs.readFileSync(recoveryFile(rid, 'json'), 'utf8')) }; } catch { return null; }
});
// this window now looks after that file
ipcMain.handle('recovery:claim', (e, rid) => { const st = winState.get(winOf(e)); if (st && goodRid(rid)) { st.rid = rid; st.recover = null; } });

ipcMain.handle('dialog:open', async (e, opts = {}) => {
  const r = await dialog.showOpenDialog(winOf(e), {
    title: opts.title || 'Open',
    properties: opts.multi ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: opts.kind === 'image'
      ? [{ name: 'Icons and images', extensions: ['svg', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'ico'] }, { name: 'All files', extensions: ['*'] }]
      : opts.kind === '3mf' ? [{ name: '3MF files', extensions: ['3mf'] }]
      : [{ name: '3D models', extensions: MODEL_EXT }, { name: 'All files', extensions: ['*'] }],
    // models always start in 3D Objects; pictures remember where you last picked one
    defaultPath: opts.kind === 'image' ? settings.lastDir || objectsDir() : objectsDir(),
  });
  if (r.canceled || !r.filePaths.length) return [];
  settings.lastDir = path.dirname(r.filePaths[0]); saveSettings();
  return r.filePaths.map(readModel);
});

ipcMain.handle('file:read', (_e, p) => readModel(p));

// Files a model refers to (OBJ .mtl + textures, glTF .bin + textures), read relative to the model.
// Only images / material / buffer files, and only from the model's folder or the one above it.
ipcMain.handle('file:read-near', (_e, modelPath, rel) => {
  if (!modelPath || !rel || /^[a-z]+:/i.test(rel)) return null;
  let r = rel; try { r = decodeURIComponent(rel); } catch {}
  const base = path.dirname(modelPath);
  const p = path.resolve(base, r.replace(/\\/g, '/'));
  const allowedRoot = path.dirname(base);
  if (!(p + path.sep).startsWith(allowedRoot + path.sep) && p !== allowedRoot) return null;
  if (!/\.(png|jpe?g|webp|bmp|gif|tga|ktx2|mtl|bin)$/i.test(p)) return null;
  try { return fs.readFileSync(p); } catch { return null; }
});

ipcMain.handle('dialog:save', async (e, { defaultName, ext }) => {
  const r = await dialog.showSaveDialog(winOf(e), {
    title: 'Save as',
    defaultPath: path.join(ext === 'msh' ? projectsDir() : objectsDir(), defaultName),
    // saving a scene: our own .msh first, 3MF if you want it
    filters: ext === 'msh'
      ? [{ name: 'Meshwerk project', extensions: ['msh'] }, { name: '3MF file', extensions: ['3mf'] }]
      : [{ name: ext.toUpperCase() + ' file', extensions: [ext] }],
  });
  if (r.canceled || !r.filePath) return null;
  return r.filePath;
});

// ---------- your Minecraft skin, for the Physics walk ----------
// Only the skin picture is taken, and it never leaves this computer. Prism keeps it in the same file as
// its sign-ins: that file is read for the skin field alone, and nothing else is kept or passed on.
function findSkin() {
  const home = app.getPath('home');
  const test = process.env.MESHWERK_TEST && process.env.MESHWERK_SKIN_HOME;
  const data = test || app.getPath('appData');
  const mc = test ? path.join(data, '.minecraft') : process.platform === 'darwin' ? path.join(data, 'minecraft') : process.platform === 'win32' ? path.join(data, '.minecraft') : path.join(home, '.minecraft');
  const prism = test || process.platform !== 'linux' ? path.join(data, 'PrismLauncher') : path.join(home, '.local', 'share', 'PrismLauncher');
  const found = [];
  const png = (buf) => buf.length > 24 && buf.length < 200000 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(16) === 64 && [32, 64].includes(buf.readUInt32BE(20));
  const add = (buf, slim, from, time) => { if (png(buf)) found.push({ data: buf.toString('base64'), slim: !!slim, from, time }); };
  const attempt = (fn) => { try { fn(); } catch {} };
  attempt(() => {
    const file = path.join(prism, 'accounts.json');
    const accounts = JSON.parse(fs.readFileSync(file, 'utf8')).accounts || [];
    const skin = (accounts.find((a) => a.active) || accounts[0]).profile.skin;
    add(Buffer.from(skin.data, 'base64'), /slim/i.test(skin.variant || ''), 'Prism Launcher', fs.statSync(file).mtimeMs);
  });
  attempt(() => {
    const json = JSON.parse(fs.readFileSync(path.join(mc, 'launcher_skins.json'), 'utf8'));
    const list = Object.values(json.customSkins || json).filter((e) => e && typeof e.skinImage === 'string');
    const when = (e) => Date.parse(e.updated || e.created || 0) || 0;
    const e = list.sort((a, b) => when(b) - when(a))[0];
    add(Buffer.from(e.skinImage.replace(/^data:image\/png;base64,/, ''), 'base64'), e.slim, 'Minecraft Launcher', when(e));
  });
  // skins the game has downloaded, if neither launcher had one saved
  if (!found.length) attempt(() => {
    const dir = path.join(mc, 'assets', 'skins');
    const files = fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => fs.statSync(f).isFile())
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(0, 20);
    for (const f of files) { const buf = fs.readFileSync(f); if (png(buf) && buf.readUInt32BE(20) === 64) { add(buf, false, 'Minecraft', 0); break; } }
  });
  return found.sort((a, b) => b.time - a.time)[0] || null;
}
ipcMain.handle('skin:get', () => findSkin());

// lets the renderer notice that something else (Bambu Studio) saved over the open file
ipcMain.handle('file:stamp', (_e, p) => {
  try { const s = fs.statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return null; }
});

ipcMain.handle('file:write', (_e, p, data) => {
  fs.writeFileSync(p, Buffer.from(data));
  return true;
});

ipcMain.handle('file:copy', (_e, src, dst) => {
  fs.copyFileSync(src, dst);
  return true;
});

ipcMain.handle('path:bambu-copy', (_e, p) => {
  const base = path.basename(p, path.extname(p));
  return path.join(bambuDir(), base + '_bambu.3mf');
});

// a new project file that doesn't overwrite one you already have
ipcMain.handle('path:new-project', (_e, name) => {
  const base = path.basename(String(name)) || 'Project';
  let p = path.join(projectsDir(), base + '.msh');
  for (let n = 2; fs.existsSync(p); n++) p = path.join(projectsDir(), `${base} (${n}).msh`);
  return p;
});

// bold system font for 3D text, per platform
// ---------- installed fonts (for 3D text / bottom inlays) ----------
// TrueType/OpenType outline fonts only (.ttc collections and bitmap .fon can't be turned into shapes)
let fontList = null;
function listFonts() {
  if (fontList) return fontList;
  const out = new Map(); // name -> file
  const ok = (f) => /\.(ttf|otf)$/i.test(f) && fs.existsSync(f);
  if (process.platform === 'win32') {
    const winFonts = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
    for (const hive of ['HKLM', 'HKCU']) {
      try {
        const txt = execFileSync('reg', ['query', `${hive}\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts`], { encoding: 'utf8', windowsHide: true });
        for (const line of txt.split(/\r?\n/)) {
          const m = line.match(/^\s{4}(.+?)\s{4}REG_(?:EXPAND_)?SZ\s{4}(.+)$/);
          if (!m) continue;
          const name = m[1].replace(/\s*\((TrueType|OpenType)\)\s*$/i, '').trim();
          const file = path.isAbsolute(m[2]) ? m[2] : path.join(winFonts, m[2]);
          if (ok(file) && !name.includes(' & ')) out.set(name, file);
        }
      } catch {}
    }
  } else {
    const dirs = process.platform === 'darwin'
      ? ['/System/Library/Fonts', '/Library/Fonts', path.join(app.getPath('home'), 'Library', 'Fonts')]
      : ['/usr/share/fonts', '/usr/local/share/fonts', path.join(app.getPath('home'), '.fonts'), path.join(app.getPath('home'), '.local', 'share', 'fonts')];
    const walk = (d, depth) => {
      if (depth > 5) return;
      let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else if (ok(p)) out.set(e.name.replace(/\.(ttf|otf)$/i, '').replace(/[-_]+/g, ' '), p);
      }
    };
    for (const d of dirs) walk(d, 0);
  }
  fontList = [...out.entries()].map(([name, file]) => ({ name, file })).sort((a, b) => a.name.localeCompare(b.name));
  return fontList;
}
ipcMain.handle('fonts:list', () => listFonts().map((f) => ({ name: f.name, file: f.file })));
// name of the font used when none is picked (shown as "Default (…)")
ipcMain.handle('fonts:default-name', () => (process.platform === 'win32' && fs.existsSync(path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'AGENCYB.TTF')) ? 'Agency FB Bold' : 'bold'));

ipcMain.handle('font:load', (_e, file) => {
  // a font the user picked: only files from the installed-font list are read
  if (file) {
    const f = listFonts().find((x) => x.file === file);
    if (f) { try { return fs.readFileSync(f.file); } catch {} }
  }
  const winFonts = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  const cands = {
    // default 3D-text font: Agency FB Bold (ships with Microsoft Office), else Segoe UI Bold / Arial Bold
    win32: ['AGENCYB.TTF', 'segoeuib.ttf', 'arialbd.ttf', 'arial.ttf', 'segoeui.ttf'].map((f) => path.join(winFonts, f)),
    darwin: ['/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/Library/Fonts/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Verdana Bold.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf'],
    linux: ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
      '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf', '/usr/share/fonts/liberation-sans/LiberationSans-Bold.ttf', '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
      '/usr/share/fonts/noto/NotoSans-Bold.ttf', '/usr/share/fonts/google-noto/NotoSans-Bold.ttf'],
  }[process.platform] || [];
  for (const p of cands) if (fs.existsSync(p)) return fs.readFileSync(p);
  return null;
});

ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (_e, patch) => { Object.assign(settings, patch); saveSettings(); return settings; });

ipcMain.on('app:dirty', (e, d) => { const st = winState.get(winOf(e)); if (st) st.dirty = !!d; });
ipcMain.on('app:title', (e, t) => { const w = winOf(e); if (w) w.setTitle(t); });
ipcMain.on('app:close-now', (e) => {
  const w = winOf(e); if (!w) return;
  const st = winState.get(w); if (st) st.forceClose = true;
  w.close();
});
ipcMain.handle('shell:reveal', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('update:check', (e) => checkForUpdates(winOf(e), { silent: false, settings, saveSettings }));

// ---------- Bambu Studio (Windows / macOS / Linux) ----------
const IS_WIN = process.platform === 'win32', IS_MAC = process.platform === 'darwin';

function onPath(cmd) {
  try {
    const out = execFileSync(IS_WIN ? 'where' : 'which', [cmd], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0].trim();
    return out && fs.existsSync(out) ? out : null;
  } catch { return null; }
}

function findBambu() {
  if (process.env.MESHWERK_TEST && process.env.MESHWERK_NO_BAMBU) return null; // tests: a PC without it
  if (settings.bambuPath && fs.existsSync(settings.bambuPath)) return settings.bambuPath;
  const home = app.getPath('home');
  let cands = [];
  if (IS_WIN) {
    const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432, 'C:\\Program Files'];
    for (const root of pf) if (root) cands.push(path.join(root, 'Bambu Studio', 'bambu-studio.exe'));
    if (process.env.LOCALAPPDATA) cands.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Bambu Studio', 'bambu-studio.exe'));
  } else if (IS_MAC) {
    cands = ['/Applications/BambuStudio.app', '/Applications/Bambu Studio.app', path.join(home, 'Applications', 'BambuStudio.app')];
  } else {
    cands = ['/usr/bin/bambu-studio', '/usr/local/bin/bambu-studio', '/opt/bambu-studio/bambu-studio', path.join(home, '.local', 'bin', 'bambu-studio')];
    // AppImages people keep in their home folder
    for (const dir of [path.join(home, 'Applications'), path.join(home, 'Downloads'), home]) {
      try { for (const f of fs.readdirSync(dir)) if (/^bambu.*studio.*\.appimage$/i.test(f)) cands.push(path.join(dir, f)); } catch {}
    }
  }
  for (const c of cands) if (c && fs.existsSync(c)) return c;
  if (!IS_MAC) { const p = onPath('bambu-studio'); if (p) return p; }
  if (process.platform === 'linux') {
    // Flatpak install
    try { execFileSync('flatpak', ['info', 'com.bambulab.BambuStudio'], { stdio: 'ignore' }); return 'flatpak:com.bambulab.BambuStudio'; } catch {}
  }
  if (IS_WIN) {
    for (const hive of ['HKLM', 'HKCU']) {
      try {
        const out = execFileSync('reg', ['query', `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall`, '/s', '/f', 'Bambu Studio', '/d'], { encoding: 'utf8', windowsHide: true });
        const m = out.match(/InstallLocation\s+REG_SZ\s+(.+)/i);
        if (m) {
          const exe = path.join(m[1].trim().replace(/"/g, ''), 'bambu-studio.exe');
          if (fs.existsSync(exe)) return exe;
        }
      } catch {}
    }
  }
  return null;
}

async function pickBambu(win) {
  const r = await dialog.showOpenDialog(win, {
    title: 'Locate Bambu Studio',
    defaultPath: IS_MAC ? '/Applications' : undefined,
    properties: IS_MAC ? ['openFile', 'treatPackageAsDirectory'] : ['openFile'],
    filters: IS_WIN ? [{ name: 'Bambu Studio', extensions: ['exe'] }] : IS_MAC ? [{ name: 'Applications', extensions: ['app'] }] : [],
  });
  if (r.canceled || !r.filePaths.length) return null;
  settings.bambuPath = r.filePaths[0]; saveSettings();
  return settings.bambuPath;
}

function launchBambu(exe, file) {
  let cmd, args, cwd;
  if (exe.startsWith('flatpak:')) { cmd = 'flatpak'; args = ['run', exe.slice(8), file]; }
  else if (IS_MAC && exe.endsWith('.app')) { cmd = 'open'; args = ['-a', exe, file]; }
  else { cmd = exe; args = [file]; cwd = path.dirname(exe); }
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', cwd, windowsHide: false });
  child.unref();
}

ipcMain.handle('bambu:open', async (e, filePath) => {
  const exe = findBambu() || await pickBambu(winOf(e));
  if (!exe) return { ok: false, error: 'Bambu Studio was not found.' };
  try {
    launchBambu(exe, filePath);
    return { ok: true, exe };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('bambu:locate', async (e) => (await pickBambu(winOf(e))) || settings.bambuPath || findBambu());
ipcMain.handle('bambu:path', () => findBambu());

// ---------- Print: slicing with Bambu Studio's CLI + sending to the printer over the LAN ----------
// (loaded on first use; code lives in src/print, bundled to dist/print.js)
const { safeStorage } = require('electron');
let printLib = null;
const print = () => (printLib ||= require('./dist/print.js'));
const lastSlice = new Map(); // window -> { path, name }
let printer = null;

function printerConfig() {
  const c = settings.printer || {};
  let accessCode = '';
  try { if (c.code) accessCode = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(c.code, 'base64')) : Buffer.from(c.code, 'base64').toString(); } catch {}
  return { ip: c.ip || '', serial: c.serial || '', name: c.name || '', accessCode };
}
function broadcast(channel, data) { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, data); }
function connectPrinter() {
  if (printer) { printer.close(); printer = null; }
  const c = printerConfig();
  if (!c.ip || !c.serial || !c.accessCode) { broadcast('printer:state', { connected: false, state: 'NOT SET UP' }); return; }
  printer = new (print().Printer)(c, (s) => broadcast('printer:state', s));
  printer.connect();
}

ipcMain.handle('print:info', () => {
  const p = print();
  const c = printerConfig();
  let filamentDefaults = {};
  try { filamentDefaults = p.filamentDefaults(findBambu()); } catch {}
  return { defaults: p.DEFAULTS, filamentTypes: p.FILAMENT_TYPES, layers: p.PROCESS_BY_LAYER.map((x) => x[0]), bambu: !!findBambu(), filamentDefaults,
    printer: { ip: c.ip, serial: c.serial, name: c.name, hasCode: !!c.accessCode } };
});
// Metadata/project_settings.config for a multi-plate export
ipcMain.handle('print:project-config', (_e, opts) => print().projectConfig({ ...opts, bambuExe: findBambu() }));
ipcMain.handle('print:slice', async (e, { bytes, project, settings: s, filaments, name }) => {
  const w = winOf(e);
  const prev = lastSlice.get(w);
  if (prev) { try { fs.rmSync(prev.dir, { recursive: true, force: true }); } catch {} }
  const r = await print().slice({ bambuExe: findBambu(), input: bytes, project, settings: s, filaments });
  lastSlice.set(w, { path: r.path, dir: r.dir, name: (name || 'Meshwerk').replace(/[^\w\- .]+/g, '_').slice(0, 60) });
  w.once('closed', () => { try { fs.rmSync(r.dir, { recursive: true, force: true }); } catch {} });
  return { seconds: r.seconds, grams: r.grams, filaments: r.filaments, supportUsed: r.supportUsed, outside: r.outside, thumbnail: r.thumbnail };
});
ipcMain.handle('print:save-gcode', async (e) => {
  const s = lastSlice.get(winOf(e));
  if (!s) return null;
  const r = await dialog.showSaveDialog(winOf(e), { defaultPath: path.join(objectsDir(), s.name + '.gcode.3mf'), filters: [{ name: 'Sliced 3MF', extensions: ['3mf'] }] });
  if (r.canceled || !r.filePath) return null;
  fs.copyFileSync(s.path, r.filePath);
  return r.filePath;
});
ipcMain.handle('printer:discover', () => print().discover(6000));
ipcMain.handle('printer:save', (_e, { ip, serial, name, accessCode }) => {
  const c = { ...(settings.printer || {}), ip: (ip || '').trim(), serial: (serial || '').trim(), name: name || '' };
  if (accessCode) c.code = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(accessCode.trim()).toString('base64') : Buffer.from(accessCode.trim()).toString('base64');
  settings.printer = c; saveSettings();
  connectPrinter();
  return true;
});
ipcMain.handle('printer:connect', () => { connectPrinter(); return true; });

// "Import from Bambu Studio": the printer Bambu Studio already knows (serial + LAN access code from its
// own config), done only when the user clicks the button. The access code goes straight into Meshwerk's
// encrypted settings here in the main process; it is never sent to the window.
function studioConfPath() {
  if (TEST && process.env.MESHWERK_STUDIO_CONF) return process.env.MESHWERK_STUDIO_CONF;
  return path.join(app.getPath('appData'), 'BambuStudio', 'BambuStudio.conf');
}
ipcMain.handle('printer:import-studio', async () => {
  let text;
  try { text = fs.readFileSync(studioConfPath(), 'utf8'); }
  catch { return { ok: false, reason: 'Bambu Studio\'s settings were not found on this computer.' }; }
  // Bambu Studio appends "# MD5 checksum …" after the JSON, so take just the JSON object
  let conf = null;
  const cleaned = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  for (const candidate of [cleaned, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]) {
    try { conf = JSON.parse(candidate); break; } catch {}
  }
  if (!conf) return { ok: false, reason: 'Bambu Studio\'s settings file could not be read. Type the printer details here instead.' };
  const codes = { ...(conf.access_code || {}), ...(conf.user_access_code || {}) };
  const serials = Object.keys(codes).filter((k) => typeof codes[k] === 'string' && codes[k].trim());
  if (!serials.length) return { ok: false, reason: 'Bambu Studio has no saved access code for a printer. Connect to the printer once in Bambu Studio (Device tab), or type the details here.' };
  const serial = serials.includes(conf.user_last_selected_machine) ? conf.user_last_selected_machine : serials[0];
  // Bambu Studio doesn't store the IP: find the printer on the network by its serial
  let found = null;
  try { found = (await print().discover(6000)).find((p) => p.serial === serial) || null; } catch {}
  const prev = settings.printer || {};
  const code = codes[serial].trim();
  settings.printer = {
    ...prev, serial, ip: found ? found.ip : (prev.serial === serial ? prev.ip || '' : ''),
    name: found && found.name ? found.name : prev.name || 'P1S',
    code: safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(code).toString('base64') : Buffer.from(code).toString('base64'),
  };
  saveSettings();
  if (settings.printer.ip) connectPrinter();
  return { ok: true, serial, ip: settings.printer.ip, name: settings.printer.name, foundIp: !!found, printers: serials.length };
});
ipcMain.handle('print:send', async (e, opts) => {
  const w = winOf(e);
  const s = lastSlice.get(w);
  if (!s) throw new Error('Slice first.');
  if (!printer || !printer.state.connected) throw new Error('The printer is not connected.');
  const remote = `${s.name}.gcode.3mf`;
  await printer.upload(s.path, remote, (p) => { if (!w.isDestroyed()) w.webContents.send('print:upload', p); });
  printer.start(remote, opts || {});
  return remote;
});
// hand the sliced file to Bambu's own apps (no Developer mode needed):
//  connect: Bambu Connect, Bambu's official sender for third-party slicers (bambu-connect:// link)
//  studio:  open the sliced file in Bambu Studio, which shows it ready to print
const bambuConnectInstalled = () => { try { return !!app.getApplicationNameForProtocol('bambu-connect://'); } catch { return false; } };
ipcMain.handle('print:handoff-info', () => ({ connect: bambuConnectInstalled(), studio: !!findBambu() }));
ipcMain.handle('print:handoff', async (e, via) => {
  const s = lastSlice.get(winOf(e));
  if (!s) throw new Error('Slice first.');
  const dir = path.join(app.getPath('temp'), 'Meshwerk prints');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${s.name}.gcode.3mf`);
  fs.copyFileSync(s.path, file);
  if (via === 'connect') {
    if (!bambuConnectInstalled()) return { ok: false, missing: 'connect' };
    await shell.openExternal(`bambu-connect://import-file?path=${encodeURIComponent(file)}&name=${encodeURIComponent(s.name)}&version=1.0.0`);
    return { ok: true, file };
  }
  const exe = findBambu();
  if (!exe) return { ok: false, missing: 'studio' };
  launchBambu(exe, file);
  return { ok: true, file };
});
// printer camera (P1S over the LAN), frames go to the window that asked
const cameras = new Map(); // window -> Camera
ipcMain.handle('camera:start', (e) => {
  const w = winOf(e);
  const c = printerConfig();
  if (!c.ip || !c.accessCode) return { ok: false, error: 'Set up the printer first.' };
  if (cameras.has(w)) cameras.get(w).stop();
  const cam = new (print().Camera)(c, (jpg) => { if (!w.isDestroyed()) w.webContents.send('camera:frame', jpg); }, (st) => { if (!w.isDestroyed()) w.webContents.send('camera:status', st); });
  cameras.set(w, cam);
  w.once('closed', () => { cam.stop(); cameras.delete(w); });
  cam.start();
  return { ok: true };
});
ipcMain.handle('camera:stop', (e) => { const w = winOf(e); const cam = cameras.get(w); if (cam) { cam.stop(); cameras.delete(w); } return true; });
ipcMain.handle('printer:light', (_e, on) => { if (!printer) throw new Error('The printer is not connected.'); printer.light(on); return true; });
ipcMain.handle('open:bambu-connect-page', () => shell.openExternal('https://bambulab.com/en/software/bambu-connect'));
ipcMain.handle('print:control', (_e, cmd) => { if (!printer) throw new Error('The printer is not connected.'); printer.control(cmd); return true; });
app.whenReady().then(() => { if ((settings.printer || {}).ip) setTimeout(connectPrinter, 1500); });

// ---------- recovering after sleep / graphics resets ----------
function repaintAll() {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    w.webContents.invalidate();
    // a page that no longer answers gets reloaded
    let answered = false;
    w.webContents.executeJavaScript('1').then(() => { answered = true; }).catch(() => {});
    setTimeout(() => { if (!answered && !w.isDestroyed()) w.reload(); }, 3000);
  }
}
app.whenReady().then(() => {
  const { powerMonitor } = require('electron');
  powerMonitor.on('resume', () => setTimeout(repaintAll, 1500));
  powerMonitor.on('unlock-screen', () => setTimeout(repaintAll, 800));
});
app.on('child-process-gone', (_e, d) => { if (d.type === 'GPU') setTimeout(repaintAll, 1000); });
app.on('before-quit', () => { if (printer) printer.close(); });
