// In-window questions: Save changes? on close + updater result. electron tools/smoke-ask.js <outDir>
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const outDir = process.argv[process.argv.length - 1];
fs.mkdirSync(outDir, { recursive: true });
process.env.MESHWERK_TEST = '1';
process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
require('../main.js');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log(`[error] ${e.message}`); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const modal = () => js(`(() => { const m = document.querySelector('#modal'); if (m.classList.contains('hidden')) return null; return { title: m.querySelector('h2').textContent, buttons: [...m.querySelectorAll('.row .btn')].map((b) => b.textContent) }; })()`);
    const click = (label) => js(`[...document.querySelectorAll('#modal .row .btn')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
    try {
      await wait(1000);
      // updater: dev version == latest release, so this must say "up to date" (only an OK button)
      js(`window.forge.checkUpdates()`);
      let m = null; for (let i = 0; i < 40 && !(m = await modal()); i++) await wait(250);
      log('update check: ' + JSON.stringify(m));
      if (m) await click(m.buttons[0]);
      await wait(300);
      // close with unsaved changes
      await js(`window.__forge.insertShape('cube')`);
      await wait(200);
      win.close();
      m = null; for (let i = 0; i < 20 && !(m = await modal()); i++) await wait(150);
      log('close prompt: ' + JSON.stringify(m));
      fs.writeFileSync(path.join(outDir, 'a1-save-prompt.png'), (await win.capturePage()).toPNG());
      await click('Cancel'); await wait(400);
      log('after Cancel, window still open: ' + !win.isDestroyed());
      win.close(); for (let i = 0; i < 20 && !(await modal()); i++) await wait(150);
      const closed = new Promise((r) => win.once('closed', () => r(true)));
      await click("Don't save");
      log("after Don't save, window closed: " + await Promise.race([closed, wait(3000).then(() => false)]));
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done');
    setTimeout(() => app.exit(0), 300);
  });
});
