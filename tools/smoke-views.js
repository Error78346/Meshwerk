// Inventory, the three views, and picking up / throwing in overhead, with real input. Off-screen.
const { app } = require('electron'); const fs = require('fs'); const path = require('path');
const outDir = path.resolve(process.argv[process.argv.length - 1]);
process.env.MESHWERK_TEST = '1'; process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata'); process.env.MESHWERK_SKIN_HOME = path.join(outDir, 'nohome');
require('../main.js');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log('[error] ' + e.message); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const st = () => js('(() => { const s = window.__forge.physicsState(); return s && [s.view, "bodies " + s.bodies, s.inventory.join(), "grabbed " + s.grabbed].join("; "); })()');
    const names = () => js(`window.__forge.state.objects.map((m) => m.name + ' ' + m.position.toArray().map((x) => x.toFixed(0)).join(',')).join(' | ')`);
    const at = (x, y, z) => js(`(() => { const F = window.__forge; const p = new F.THREE.Vector3(${x}, ${y}, ${z}).project(F.cam()); const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + (p.x + 1) / 2 * r.width), Math.round(r.top + (1 - p.y) / 2 * r.height)]; })()`);
    const ev = async (type, x, y, button = 'left') => { win.webContents.sendInputEvent({ type, x, y, button, clickCount: 1, modifiers: type === 'mouseMove' ? [button + 'ButtonDown'] : [] }); await wait(50); };
    const key = async (code) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: code }); await wait(80); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: code }); await wait(350); };
    const shot = async (n) => { await wait(300); fs.writeFileSync(path.join(outDir, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
    try {
      await wait(1000);
      await js(`window.__forge.insertShape('cube'); window.__forge.setUiMode('physics'); 0`); await wait(3000);
      log('start: ' + await st());
      await key('E'); await shot('inventory');
      await js(`document.querySelector('#phInv [data-kind=cylinder]').click(); 0`); await wait(200);
      log('took a cylinder: ' + await st());
      await key('F5'); log('F5: ' + await st()); await key('F5'); log('F5: ' + await st()); await shot('overhead');
      // overhead: dragging empty space turns the view; right-click places; holding an object carries it
      const cam = () => js('window.__forge.cam().position.toArray().map((v) => v.toFixed(0)).join()');
      const c0 = await cam();
      await ev('mouseDown', 250, 250); for (let i = 1; i <= 6; i++) await ev('mouseMove', 250 + i * 20, 250); await ev('mouseUp', 370, 250); await wait(200);
      log('drag on empty floor turns the view: ' + c0 + ' -> ' + await cam());
      const [px, py] = await at(40, 0, 0);
      await ev('mouseDown', px, py, 'right'); await ev('mouseUp', px, py, 'right'); await wait(1200);
      log('right-click placed: ' + await st()); await shot('placed');
      const [cx, cy] = await at(0, 0, 20);
      await ev('mouseDown', cx, cy); log('holding the cube: ' + await st());
      for (let i = 1; i <= 10; i++) await ev('mouseMove', cx - i * 6, cy - i * 4); await wait(600); await shot('carried');
      for (let i = 1; i <= 5; i++) await ev('mouseMove', cx - 60 - i * 45, cy - 40);
      await ev('mouseUp', cx - 285, cy - 40); await wait(2500);
      log('released: ' + await st());
      await js(`document.querySelector('#phKeep').click(); 0`); await wait(600);
      log('where things ended up: ' + await names() + '   (the cube started at 0,0,10)');
      await js(`window.__forge.setUiMode('physics'); 0`); await wait(2500);
      log('view remembered: ' + await st());
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
