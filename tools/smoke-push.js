// Physics: walking into an object pushes it, clicking shoves it, a group stays together. Off-screen.
const { app } = require('electron'); const fs = require('fs'); const path = require('path');
const outDir = path.resolve(process.argv[process.argv.length - 1]);
process.env.MESHWERK_TEST = '1'; process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
require('../main.js');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log('[error] ' + e.message); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const where = () => js(`window.__forge.state.objects.map((m) => m.name + ' ' + m.position.toArray().map((x) => x.toFixed(0)).join(',')).join(' | ')`);
    const key = async (code, ms) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: code }); await wait(ms); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: code }); await wait(100); };
    const clear = () => js(`(() => { const F = window.__forge; F.setSelection(F.state.objects.slice()); if (F.state.objects.length) document.querySelector('#delBtn').click(); return 0; })()`);
    const enter = async () => { await js(`window.__forge.setUiMode('physics'); 0`); await wait(2500); };
    try {
      await wait(1000);
      await js(`(() => { const F = window.__forge; F.insertShape('cube'); return 0; })()`);
      await enter(); log('start ' + await where()); await key('W', 2500); log('after walking into it ' + await where());
      fs.writeFileSync(path.join(outDir, 'push.png'), (await win.webContents.capturePage()).toPNG());
      await js(`window.__forge.setUiMode('edit'); 0`); await wait(400); await enter();
      const c = await js(`(() => { const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height * 0.6)]; })()`);
      for (const t of ['mouseDown', 'mouseUp']) { win.webContents.sendInputEvent({ type: t, x: c[0], y: c[1], button: 'left', clickCount: 1 }); await wait(100); }
      await wait(1500); log('after a click ' + await where());
      await js(`window.__forge.setUiMode('edit'); 0`); await wait(400);
      // two cubes apart but grouped: pushing one carries the other
      await js(`(() => { const F = window.__forge; F.insertShape('cube'); const [a, b] = F.state.objects; a.position.set(0, 0, 10); b.position.set(45, 0, 10); a.updateMatrixWorld(true); b.updateMatrixWorld(true); F.setSelection([a, b]); F.groupSel(); F.setSelection([]); a.name = 'A'; b.name = 'B'; return 0; })()`);
      await enter(); log('grouped, start ' + await where());
      // turn a little towards the left cube, then walk
      await js(`0`); await key('A', 350); await key('W', 2500); log('grouped, after walking ' + await where());
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
