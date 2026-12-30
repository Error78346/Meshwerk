// Start screen, project names, recovery after a real force-kill. Off-screen.
//   electron tools/smoke-recover.js <1|2> <outDir>
const { app, dialog } = require('electron'); const fs = require('fs'); const path = require('path');
const outDir = path.resolve(process.argv[process.argv.length - 1]); const phase = process.argv[process.argv.length - 2];
process.env.MESHWERK_TEST = '1'; process.env.MESHWERK_WELCOME = '1'; process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
let saveAsked = null;
dialog.showSaveDialog = async (_w, o) => { saveAsked = path.basename(o.defaultPath); return { canceled: false, filePath: path.join(outDir, saveAsked) }; };
require('../main.js');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
const rec = () => { try { return fs.readdirSync(path.join(outDir, 'userdata', 'recovery')).length; } catch { return 0; } };
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log('[error] ' + e.message); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const click = (sel) => js(`document.querySelector('${sel}').click(); 0`);
    const state = () => js(`(() => { const F = window.__forge; return 'name ' + F.state.projectName + ' | title ' + F.state.docName + ' | objects ' + F.state.objects.length + ' | unsaved ' + F.state.dirty + ' | start screen ' + !document.querySelector('#welcome').classList.contains('hidden'); })()`);
    const modal = () => js(`(() => { const m = document.querySelector('#modal'); return m.classList.contains('hidden') ? 'none' : m.querySelector('h2').textContent + ' [' + [...m.querySelectorAll('button')].map((b) => b.textContent).join(', ') + ']'; })()`);
    const shot = async (n) => { await wait(300); fs.writeFileSync(path.join(outDir, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
    try {
      await wait(2000);
      if (phase === '1') {
        log('1 start: ' + await state()); await shot('welcome-empty');
        await click('#welcome [data-a=new]'); await wait(400);
        log('1 new project asks: ' + await modal()); await shot('name');
        await js(`document.querySelector('#pName').value = 'Desk: tidy'; 0`); await click('#modal [data-a=ok]'); await wait(300);
        await js(`window.__forge.insertShape('cube'); window.__forge.insertShape('sphere'); 0`); await wait(3500);
        log('1 after edits: ' + await state() + ' | recovery files ' + rec());
        log('1 force-killing'); process.kill(process.pid, 'SIGKILL'); return;
      }
      log('2 start: ' + await modal()); await shot('offer');
      await click('#modal button'); await wait(3000);
      log('2 loaded: ' + await state() + ' | recovery files ' + rec());
      await js(`window.__forge.save()`); await wait(1500);
      log('2 saved as ' + saveAsked + ': ' + await state() + ' | recovery files ' + rec());
      log('2 saved file exists: ' + fs.existsSync(path.join(outDir, saveAsked)));
      await js(`window.__forge.newProject(); 0`); await wait(500);
      await click('#modal [data-a=skip]'); await wait(300);
      await js(`window.__forge.insertShape('cylinder'); 0`); await wait(300);
      log('2 unnamed: ' + await state());
      await js(`window.__forge.save(); 0`); await wait(600);
      log('2 save asks: ' + await modal());
      await js(`document.querySelector('#pName').value = 'Peg'; 0`); await click('#modal [data-a=ok]'); await wait(1500);
      log('2 saved as ' + saveAsked + ': ' + await state());
      await js(`window.__forge.showWelcome()`); await wait(500); await shot('welcome-recent');
      log('2 recents: ' + await js(`[...document.querySelectorAll('#welcome .tile-name')].map((e) => e.textContent + (e.parentElement.querySelector('img') ? ' (picture)' : '')).join(', ')`));
      await js(`[...document.querySelectorAll('#welcome .tile')].find((t) => t.title.includes('Desk')).click(); 0`); await wait(2500);
      log('2 reopened: ' + await state());
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
