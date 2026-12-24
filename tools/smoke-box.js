// Box shapes (square / round, with / without a separate lid, handle styles), box <-> lid linking,
// Ctrl = stretch both sides, and config panels closing on deselect. Off-screen.
//   electron tools/smoke-box.js <outDir>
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
    const send = (e) => win.webContents.sendInputEvent(e);
    // per object: open = edges not used exactly once each way (0 = watertight), volume, size
    const info = () => js(`(() => { const F = window.__forge, T = F.THREE; return F.state.objects.map((m) => { const pos = m.geometry.attributes.position, edges = new Map(); let vol = 0; const v = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
      for (let i = 0; i < pos.count; i += 3) { const k = []; for (let j = 0; j < 3; j++) { v[j].fromBufferAttribute(pos, i + j).applyMatrix4(m.matrixWorld); k.push(v[j].toArray().map((x) => (Math.round(x * 1000) || 0)).join()); }
        vol += v[0].dot(v[1].clone().cross(v[2])) / 6; for (let j = 0; j < 3; j++) { const a = k[j], b = k[(j + 1) % 3]; if (a !== b) edges.set(a + '|' + b, (edges.get(a + '|' + b) || 0) + 1); } }
      let open = 0; for (const [e, c] of edges) { const [a, b] = e.split('|'); if (c !== 1 || edges.get(b + '|' + a) !== 1) open++; }
      const bx = new T.Box3().setFromObject(m); const s = bx.getSize(new T.Vector3()); const q = m.geometry.userData.params || {};
      return { name: m.name, open, vol: Math.round(vol), w: +s.x.toFixed(2), d: +s.y.toFixed(2), h: +s.z.toFixed(2), x0: +bx.min.x.toFixed(2), x1: +bx.max.x.toFixed(2), z0: +bx.min.z.toFixed(2), wall: q.wall, pw: q.width }; }); })()`);
    const show = (l) => l.map((o) => `${o.name} ${o.w}x${o.d}x${o.h} open ${o.open} vol ${o.vol}`).join(' | ');
    const clear = () => js(`(() => { const F = window.__forge; F.setSelection(F.state.objects.slice()); document.querySelector('#delBtn').click(); return 0; })()`);
    const insert = async (kind) => { await clear(); await js(`window.__forge.insertShape('${kind}'); 0`); await wait(200); };
    const pickObj = async (i) => { await js(`(() => { const F = window.__forge; F.setSelection([F.state.objects[${i}]]); F.openShapeSettings(); return 0; })()`); await wait(150); };
    const set = async (k, v) => { await js(`(() => { const el = document.querySelector('#toolpanel [data-k="${k}"]'); el.value = '${v}'; el.dispatchEvent(new Event('change')); return 0; })()`); await wait(150); };
    const handleX = () => js(`(() => { const F = window.__forge, T = F.THREE, g = F.transform._gizmo, cam = F.cam(); g.updateMatrixWorld(true); let best = null;
      g.picker.scale.traverse((o) => { if (o.name !== 'X' || !o.geometry) return; o.geometry.computeBoundingBox(); const c = o.geometry.boundingBox.getCenter(new T.Vector3()).applyMatrix4(o.matrixWorld); const s = c.x - F.pivot.position.x; if (s > 0 && (!best || s > best.s)) best = { c, s }; });
      const p = best.c.clone().project(cam); const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + (p.x + 1) / 2 * r.width), Math.round(r.top + (1 - p.y) / 2 * r.height)]; })()`);
    const drag = async ([x, y], dx, mods = [], mid) => {
      send({ type: 'mouseMove', x, y, modifiers: mods }); await wait(60);
      send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1, modifiers: mods });
      for (let k = 1; k <= 12; k++) { await wait(16); send({ type: 'mouseMove', x: x + Math.round(dx * k / 12), y, button: 'left', modifiers: [...mods, 'leftButtonDown'] }); }
      await wait(120);
      if (mid) await mid();
      send({ type: 'mouseUp', x: x + dx, y, button: 'left', clickCount: 1, modifiers: mods }); await wait(250);
    };
    const open = () => js(`!document.querySelector('#toolpanel').classList.contains('hidden')`);
    const click = async ([x, y]) => { send({ type: 'mouseMove', x, y }); send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); send({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); await wait(300); };
    const emptySpot = () => js(`(() => { const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + r.width * 0.45), Math.round(r.top + 40)]; })()`);
    const shot = async (name) => fs.writeFileSync(path.join(outDir, name), (await win.capturePage()).toPNG());
    try {
      await wait(1000);
      for (const kind of ['box', 'roundbox', 'boxlid', 'roundlid']) { await insert(kind); log(`${kind.padEnd(9)} ${show(await info())}`); }
      for (const kind of ['boxlid', 'roundlid']) {
        await insert(kind); await pickObj(1);
        for (const h of ['none', 'ball', 'bar', 'square', 'round']) { await set('handle', h); const l = await info(); log(`${kind} handle ${h.padEnd(6)} ${show([l[1]])}  on plate ${l[1].z0 === 0}`); }
        await set('handleSize', 100); await set('handleHeight', 3); await set('handle', 'bar'); log(`${kind} huge low bar  ${show([(await info())[1]])}`);
      }
      // linked settings, both directions
      await insert('boxlid'); await pickObj(0);
      await set('width', 60); let l = await info(); log(`box width 60:     box ${l[0].w}, lid ${l[1].w}   (want 60, 60)`);
      await pickObj(1); await set('depth', 45); await set('wall', 3); l = await info(); log(`lid depth 45 w 3: box ${l[0].d} wall ${l[0].wall}, lid ${l[1].d} wall ${l[1].wall}   (want 45 3, 45 3)`);
      await js(`window.__forge.undo(); 0`); await wait(200); l = await info(); log(`one undo:         box ${l[0].d} wall ${l[0].wall}, lid ${l[1].d} wall ${l[1].wall}   (undoes the lid edits in one step: want 30 2, 30 2)`);
      // stretching with the scale handles
      for (const [kind, i] of [['boxlid', 0], ['boxlid', 1], ['roundlid', 0]]) {
        await insert(kind);
        await js(`(() => { const F = window.__forge; F.setSelection([F.state.objects[${i}]]); F.setMode('scale'); if (F.state.lockRatio) document.querySelector('#lockBtn').click(); if (F.state.snapObjects) document.querySelector('#snapBtn').click(); return 0; })()`); await wait(200);
        const b = await info(); let mid;
        await drag(await handleX(), 60, [], async () => { mid = await info(); });
        l = await info();
        log(`${kind} stretch ${i ? 'lid' : 'box'}: while dragging other = ${mid[1 - i].w}; after: box ${l[0].w}x${l[0].d} wall ${l[0].wall}, lid ${l[1].w}x${l[1].d}; open ${l[0].open}/${l[1].open}; kept side moved ${(l[i].x0 - b[i].x0).toFixed(2)}   (want equal widths > 40, wall 2, moved 0)`);
      }
      await insert('box');
      await js(`(() => { const F = window.__forge; F.setMode('scale'); return 0; })()`); await wait(200);
      let b0 = (await info())[0]; await drag(await handleX(), 60); let b1 = (await info())[0];
      log(`plain drag:  x ${b0.x0}..${b0.x1} -> ${b1.x0}..${b1.x1}   (want only the right side)`);
      await insert('box'); await js(`window.__forge.setMode('scale'); 0`); await wait(200);
      b0 = (await info())[0]; await drag(await handleX(), 60, ['control']); b1 = (await info())[0];
      log(`Ctrl drag:   x ${b0.x0}..${b0.x1} -> ${b1.x0}..${b1.x1}   (want both sides)`);
      await insert('box'); await js(`window.__forge.setMode('scale'); 0`); await wait(200);
      b0 = (await info())[0]; await drag(await handleX(), 60, ['shift']); b1 = (await info())[0];
      log(`Shift drag:  x ${b0.x0}..${b0.x1} -> ${b1.x0}..${b1.x1}   (want only the right side)`);
      // duplicated pair is linked to itself, not to the original
      await insert('boxlid');
      await js(`(() => { const F = window.__forge; F.setSelection(F.state.objects.slice()); F.duplicate(); return 0; })()`); await wait(200);
      await pickObj(2); await set('width', 70); l = await info(); log(`duplicate then resize copy: ${l.map((o) => o.pw).join(', ')}   (want 40, 40, 70, 70)`);
      // panel closing
      await click(await emptySpot()); log('click away closes panel: ' + !(await open()));
      await insert('roundlid'); await pickObj(1); await set('handle', 'bar');
      for (let k = 0; k < 3; k++) await js(`document.querySelector('#viewctl [data-view=in]').click(); 0`); await wait(400); await shot('panel.png');
      // one picture with every handle
      await clear();
      await js(`window.__forge.setSelection([]); 0`);
      for (const [n, h] of ['ball', 'bar', 'square', 'round'].entries()) {
        await js(`window.__forge.insertShape('${n % 2 ? 'roundlid' : 'boxlid'}'); 0`); await wait(100);
        await pickObj(n * 2 + 1); await set('handle', h);
      }
      await js(`(() => { const F = window.__forge; F.setSelection([]); F.state.objects.forEach((m, i) => { m.position.x = (Math.floor(i / 2) - 1.5) * 52; m.position.y = i % 2 ? -28 : 28; m.updateMatrixWorld(true); }); return 0; })()`);
      await js(`document.querySelector('#viewctl [data-view=home]').click(); 0`); await wait(300);
      for (let k = 0; k < 2; k++) await js(`document.querySelector('#viewctl [data-view=in]').click(); 0`); await wait(500); await shot('handles.png');
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
