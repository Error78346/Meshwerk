// Mining, placing, inventory, Keep positions and the skin, with real input. Off-screen; the launcher
// folder is a made-up one, so no real accounts are read.   electron tools/smoke-mine.js <outDir>
const { app } = require('electron'); const fs = require('fs'); const path = require('path'); const zlib = require('zlib');
const outDir = path.resolve(process.argv[process.argv.length - 1]);
const home = path.join(outDir, 'fakehome');
process.env.MESHWERK_TEST = '1'; process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata'); process.env.MESHWERK_SKIN_HOME = home;
// a 64×64 test skin: magenta all over, so it is easy to spot
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]); let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); const out = Buffer.alloc(8 + data.length + 4); out.writeUInt32BE(data.length, 0); b.copy(out, 4); out.writeUInt32BE((c ^ 0xffffffff) >>> 0, 8 + data.length); return out; };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 6;
const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: 64 }, () => Buffer.from([255, 0, 200, 255])))]);
const skin = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(64).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
fs.mkdirSync(path.join(home, 'PrismLauncher'), { recursive: true });
fs.writeFileSync(path.join(home, 'PrismLauncher', 'accounts.json'), JSON.stringify({ accounts: [{ active: true, ygg: { token: 'FAKE' }, profile: { name: 'Tester', skin: { variant: 'SLIM', data: skin.toString('base64') } } }] }));
require('../main.js');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log('[error] ' + e.message); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const state = () => js('JSON.stringify(window.__forge.physicsState())');
    const names = () => js(`window.__forge.state.objects.map((m) => m.name + ' ' + m.position.toArray().map((x) => x.toFixed(0)).join(',')).join(' | ')`);
    const mid = () => js(`(() => { const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
    const press = async (button, ms) => { const [x, y] = await mid(); win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: 1 }); await wait(ms); win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: 1 }); await wait(600); };
    const key = async (code, ms) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: code }); await wait(ms); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: code }); await wait(150); };
    const shot = async (n) => { await wait(300); fs.writeFileSync(path.join(outDir, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
    try {
      await wait(1000);
      log('skin handler: ' + await js(`window.__forge.api.skin().then((s) => s && s.from + ' slim ' + s.slim + ' keys ' + Object.keys(s).join())`));
      await js(`window.__forge.insertShape('cube'); window.__forge.setUiMode('physics'); 0`); await wait(3000);
      log('start: ' + await state());
      await press('left', 1200); log('after holding on the cube: ' + await state()); await shot('mined');
      await key('2', 50); await press('right', 100); await wait(800); log('after placing it back: ' + await state()); await shot('placed');
      await key('1', 50); await press('right', 100); log('after placing a block: ' + await state());
      await key('V', 50); await wait(500); await shot('third'); log('third person: ' + await state());
      await js(`document.querySelector('#phKeep').click(); 0`); await wait(600);
      log('kept design: ' + await names());
      await js(`window.__forge.undo(); 0`); await wait(400); log('after undo: ' + await names() + '   (want just Cube 0,0,10)');
      await js(`window.__forge.setUiMode('physics'); 0`); await wait(2500);
      await press('left', 1200); await key('Escape', 50); await wait(500);
      log('mined then left without keeping: ' + await names() + '   (want Cube 0,0,10)');
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
