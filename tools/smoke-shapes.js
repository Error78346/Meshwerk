// Shape settings test: electron tools/smoke-shapes.js <outDir>
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const outDir = process.argv[process.argv.length - 1];
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', path.join(outDir, 'userdata'));
process.env.MESHWERK_TEST = '1'; // windows stay off-screen, no taskbar, no focus
require('../main.js');

const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log(`[error] ${e.message}`); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const helpers = `
      const F = window.__forge; const T = F.THREE;
      const size = (m) => { const b = new T.Box3().setFromObject(m, true); const s = new T.Vector3(); b.getSize(s); return { s: s.toArray().map((v) => +v.toFixed(2)), minZ: +b.min.z.toFixed(2) }; };
      const set = (key, v) => { const el = document.querySelector('input[data-k="' + key + '"]'); el.value = v; el.dispatchEvent(new Event('change')); };
      const val = (key) => +document.querySelector('input[data-k="' + key + '"]').value;`;
    try {
      await wait(800);
      log('window: ' + JSON.stringify(win.getBounds()) + ' focused=' + win.isFocused() + ' taskbar-skipped');
      log('tube: ' + await js(`(async () => { ${helpers}
        F.insertShape('tube'); const m = F.state.objects.at(-1); F.setSelection([m]); F.openShapeSettings();
        set('wall', 1); const a = { inner: val('inner'), ...size(m) };
        set('outer', 30); const b = { inner: val('inner'), wall: val('wall'), ...size(m) };
        set('inner', 20); const c = { wall: val('wall'), ...size(m) };
        F.undo(); const u = size(F.state.objects.at(-1));
        return JSON.stringify({ wall1: a, outer30: b, inner20: c, afterUndo: u, want: 'wall1 inner 18 size 20; outer30 inner 28 wall 1 size 30; inner20 wall 5; undo back to 20x20x20' });
      })()`));
      F_ = null;
      log('torus: ' + await js(`(async () => { ${helpers}
        F.insertShape('torus'); const m = F.state.objects.at(-1); F.setSelection([m]); F.openShapeSettings();
        set('inner', 20); const a = { outer: val('outer'), ...size(m) };
        set('thickness', 4); const b = { inner: val('inner'), outer: val('outer'), ...size(m) };
        return JSON.stringify({ inner20: a, thick4: b, want: 'inner20 outer 34 size 34x34x7; thick4 inner 26 outer 34 size 34x34x4, minZ 0' });
      })()`));
      log('scaled cylinder: ' + await js(`(async () => { ${helpers}
        F.insertShape('cylinder'); const m = F.state.objects.at(-1); m.scale.set(2, 2, 2); m.updateMatrixWorld(true);
        F.setSelection([m]); F.openShapeSettings(); const shown = val('diameter');
        set('height', 10); const a = size(m);
        return JSON.stringify({ shownDiameter: shown, scale: m.scale.toArray(), ...a, want: 'shown 40, scale 1,1,1, size 40x40x10' });
      })()`));
      log('cube radius + pyramid sides: ' + await js(`(async () => { ${helpers}
        F.insertShape('cube'); let m = F.state.objects.at(-1); F.setSelection([m]); F.openShapeSettings(); set('radius', 3); const a = size(m);
        F.insertShape('pyramid'); m = F.state.objects.at(-1); F.setSelection([m]); F.openShapeSettings(); set('sides', 6); const b = size(m);
        F.insertShape('star'); m = F.state.objects.at(-1); F.setSelection([m]); F.openShapeSettings(); set('points', 8); const c = size(m);
        F.insertShape('cone'); m = F.state.objects.at(-1); F.setSelection([m]); F.openShapeSettings(); set('top', 10); const d = size(m);
        return JSON.stringify({ roundedCube: a, hexPyramid: b, star8: c, frustum: d });
      })()`));
      log('dup keeps params: ' + await js(`(async () => { ${helpers}
        const m = F.state.objects.at(-1); F.setSelection([m]); F.duplicate(); const c = F.state.objects.at(-1);
        return F.hasParams(c) + ' (want true)';
      })()`));
      await js(`(async () => { const F = window.__forge; F.insertShape('tube'); const m = F.state.objects.at(-1); F.setSelection([m]); F.openShapeSettings(); })()`);
      await wait(400);
      fs.writeFileSync(path.join(outDir, 's1-panel.png'), (await win.capturePage()).toPNG());
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done');
    app.exit(0);
  });
});
