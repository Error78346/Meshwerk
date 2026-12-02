// Meshwerk update checker: looks at the latest GitHub release and installs it with the Inno Setup installer.
const { app, dialog, net, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const pkg = require('./package.json');
const REPO = pkg.meshwerk && pkg.meshwerk.repo;

function cmp(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

async function latestRelease() {
  const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { 'User-Agent': 'Meshwerk-Updater', Accept: 'application/vnd.github+json' },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return res.json();
}

async function download(url, dest, onProgress) {
  const res = await net.fetch(url, { headers: { 'User-Agent': 'Meshwerk-Updater', Accept: 'application/octet-stream' } });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(dest);
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
    if (total) onProgress(got / total);
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  if (total && got !== total) throw new Error('Download was incomplete');
}

/**
 * @param {BrowserWindow} win
 * @param {{silent:boolean, settings:object, saveSettings:Function}} opts
 */
async function checkForUpdates(win, { silent, settings, saveSettings, ask }) {
  const send = (label, p) => { if (win && !win.isDestroyed()) win.webContents.send('update:progress', label, p); };
  // Meshwerk's own pop-up (main.js askInWindow); Windows' box only if that isn't available
  const say = async (o) => (ask ? ask(win, o) : (await dialog.showMessageBox(win, { type: 'info', title: 'Meshwerk', message: o.title, detail: [o.message, o.detail].filter(Boolean).join('\n\n'), buttons: o.buttons || ['OK'], defaultId: o.defaultId || 0, cancelId: o.cancelId })).response);
  if (!REPO) { if (!silent) say({ title: 'Updates', message: 'No update source is configured.' }); return; }
  try {
    const rel = await latestRelease();
    const current = app.getVersion();
    if (!rel || cmp(rel.tag_name, current) <= 0) {
      if (!silent) say({ title: 'You\'re up to date', message: `Meshwerk ${current} is the latest version.`, buttons: ['OK'] });
      return;
    }
    const version = rel.tag_name.replace(/^v/i, '');
    if (silent && settings.skipVersion === version) return;
    const assets = rel.assets || [];
    const asset = process.platform === 'win32' ? assets.find((a) => /setup.*\.exe$/i.test(a.name)) : null;
    // macOS / Linux: no in-place installer, so hand over the right download for this machine
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const download_ = process.platform === 'darwin'
      ? assets.find((a) => a.name.endsWith('.dmg') && a.name.includes(arch)) || assets.find((a) => a.name.endsWith('.dmg'))
      : process.platform === 'linux'
        ? (process.env.APPIMAGE ? assets.find((a) => /\.AppImage$/i.test(a.name)) : null) || assets.find((a) => /\.deb$/i.test(a.name))
        : null;
    const notes = (rel.body || '').trim().slice(0, 600);
    const choice = await say({
      title: `Meshwerk ${version} is available`,
      message: `You have ${current}.`,
      detail: notes,
      buttons: asset ? ['Install and restart', 'Later', 'Skip this version'] : [download_ ? 'Download' : 'Open release page', 'Later', 'Skip this version'],
      defaultId: 0, cancelId: 1,
    });
    if (choice === 2) { settings.skipVersion = version; saveSettings(); return; }
    if (choice !== 0) return;
    if (!asset) { shell.openExternal(download_ ? download_.browser_download_url : rel.html_url); return; }

    const dest = path.join(app.getPath('temp'), asset.name);
    send(`Downloading Meshwerk ${version}`, 0);
    await download(asset.browser_download_url, dest, (p) => send(`Downloading Meshwerk ${version}`, p));
    send('Starting installer', 1);
    // Ask the renderer whether there is unsaved work first
    const ok = await new Promise((resolve) => {
      if (!win || win.isDestroyed()) return resolve(true);
      const { ipcMain } = require('electron');
      ipcMain.once('update:ready-to-quit', (_e, v) => resolve(v));
      win.webContents.send('update:before-quit');
    });
    if (!ok) { send(null, null); return; }
    // update the same kind of install we are: all users (Program Files, asks for admin) or just this user
    const pf = [process.env.ProgramFiles, process.env.ProgramW6432, process.env['ProgramFiles(x86)']].filter(Boolean).map((p) => p.toLowerCase());
    const allUsers = pf.some((p) => process.execPath.toLowerCase().startsWith(p));
    spawn(dest, ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS', allUsers ? '/ALLUSERS' : '/CURRENTUSER'], { detached: true, stdio: 'ignore' }).unref();
    app.exit(0);
  } catch (err) {
    send(null, null);
    if (!silent) say({ title: 'Couldn\'t check for updates', message: String(err.message || err), buttons: ['OK'] });
  }
}

module.exports = { checkForUpdates, cmp };
