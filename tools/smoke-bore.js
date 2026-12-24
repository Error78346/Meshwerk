// Modify › Bore hole with real mouse input, off-screen.   electron tools/smoke-bore.js <outDir>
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
    const info = () => js(`(() => { const F = window.__forge, T = F.THREE, m = F.state.objects[0]; const g = m.geometry, pos = g.attributes.position, idx = g.index; const n = idx ? idx.count : pos.count; let vol = 0; const v = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
      for (let i = 0; i < n; i += 3) { for (let j = 0; j < 3; j++) v[j].fromBufferAttribute(pos, idx ? idx.getX(i + j) : i + j).applyMatrix4(m.matrixWorld); vol += v[0].dot(v[1].clone().cross(v[2])) / 6; }
      const s = new T.Box3().setFromObject(m).getSize(new T.Vector3()); return { vol: Math.round(vol), size: s.toArray().map((x) => +x.toFixed(2)).join('x'), name: m.name, n: F.state.objects.length, tool: F.state.tool }; })()`);
    const screen = (x, y, z) => js(`(() => { const F = window.__forge, T = F.THREE; const p = new T.Vector3(${x}, ${y}, ${z}).project(F.cam()); const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + (p.x + 1) / 2 * r.width), Math.round(r.top + (1 - p.y) / 2 * r.height)]; })()`);
    const hover = async ([x, y]) => { send({ type: 'mouseMove', x: x - 3, y }); await wait(40); send({ type: 'mouseMove', x, y }); await wait(200); };
    const click = async ([x, y]) => { await hover([x, y]); send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); send({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); await wait(1200); };
    const fresh = async (kind) => {
      await js(`(() => { const F = window.__forge; F.setSelection(F.state.objects.slice()); document.querySelector('#delBtn').click(); F.insertShape('${kind}'); const m = F.state.objects[0]; m.position.x = 0; m.position.y = 0; m.updateMatrixWorld(true); F.setSelection([]); return 0; })()`);
      await wait(200);
    };
    const bore = async (o) => {
      await js(`(() => { const F = window.__forge; if (F.state.tool !== 'bore') F.openBore(); const set = (s, v) => { const el = document.querySelector(s); el.value = v; el.dispatchEvent(new Event('change')); };
        set('#brD', ${o.d ?? 6}); set('#brDepth', '${o.depth || 'wall'}'); set('#brC', ${o.c ?? 5}); set('#brH', '${o.h ?? ''}'); return 0; })()`);
      await wait(150);
    };
    const hole = (len, d = 6) => Math.round(Math.PI * d * d / 4 * len);
    try {
      await wait(1000);
      await fresh('cube'); await bore({});
      let at = await screen(0.7, -10, 10.5);   // near the middle of the front face
      await hover(at);
      log('preview: ' + await js(`document.querySelector('#brAt').textContent`) + '   (want height 10.0, centred, 20.0 deep)');
      for (let k = 0; k < 3; k++) await js(`document.querySelector('#viewctl [data-view=in]').click(); 0`); await wait(400);
      at = await screen(0.5, -10, 10.3); await hover(at); fs.writeFileSync(path.join(outDir, 'preview.png'), (await win.capturePage()).toPNG());
      await click(at); let i = await info();
      log(`solid cube, one wall:  removed ${8000 - i.vol} (want about ${hole(20)}), size ${i.size}, objects ${i.n}, tool still ${i.tool}`);
      fs.writeFileSync(path.join(outDir, 'drilled.png'), (await win.capturePage()).toPNG());
      await js(`window.__forge.undo(); 0`); await wait(300); log('after undo:            vol ' + (await info()).vol + ' (want 8000)');
      await fresh('cube'); await bore({ depth: 'custom', c: 5, d: 8 }); await click(await screen(0, -10, 10));
      log(`cube, 8 mm, 5 deep:    removed ${8000 - (await info()).vol} (want about ${hole(5, 8)})`);
      await fresh('cube'); await bore({ h: 5 }); await click(await screen(0, -10, 14));
      log('height 5 typed:        preview ' + await js(`document.querySelector('#brAt').textContent`) + ', removed ' + (8000 - (await info()).vol));
      await fresh('box'); await bore({}); let v0 = (await info()).vol; await click(await screen(0, -15, 10));
      i = await info(); log(`box, one wall:         removed ${v0 - i.vol} (want about ${hole(2)}: just the near wall)`);
      await fresh('box'); await bore({ depth: 'all' }); v0 = (await info()).vol; await click(await screen(0, -15, 10));
      i = await info(); log(`box, all the way:      removed ${v0 - i.vol} (want about ${hole(4)}: both walls)`);
      await fresh('roundbox'); await bore({}); v0 = (await info()).vol; await click(await screen(0, -20, 12.5));
      i = await info(); log(`round box, one wall:   removed ${v0 - i.vol} (want about ${hole(2)})`);
      // dragging orbits, it must not drill
      await fresh('cube'); await bore({}); v0 = (await info()).vol; const [x, y] = await screen(0, -10, 10);
      send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); for (let k = 1; k <= 8; k++) { await wait(16); send({ type: 'mouseMove', x: x + k * 10, y, button: 'left', modifiers: ['leftButtonDown'] }); } send({ type: 'mouseUp', x: x + 80, y, button: 'left', clickCount: 1 }); await wait(800);
      log('drag on a face:        removed ' + (v0 - (await info()).vol) + ' (want 0)');
      await js(`document.querySelector('#brDone').click(); 0`); log('after Done:            tool ' + (await info()).tool);

      // ---- holes keep their diameter when the object is resized ----
      // volume of the plain shape minus the object = what the holes remove = area (6 mm) x wall depth
      const size = async (axis, v) => { await js(`(() => { const F = window.__forge; if (!F.state.selection.length) F.setSelection([F.state.objects[0]]); F.setMode('scale'); if (F.state.lockRatio) document.querySelector('#lockBtn').click(); const el = document.querySelector('#size${axis}'); el.focus(); el.value = '${v}'; el.dispatchEvent(new Event('change')); el.blur(); return 0; })()`); await wait(900); };
      const drillCube = async () => { await fresh('cube'); await bore({}); await click(await screen(0, -10, 10)); await js(`document.querySelector('#brDone').click(); 0`); await wait(200); };
      const check = async (label, plain, depth) => { const i = await info(); log(`${label.padEnd(34)} size ${i.size}, removed ${plain - i.vol} (want ${hole(depth)})`); };
      await drillCube(); await size('X', 40); await check('wider (X 40):', 16000, 20);
      await size('Y', 50); await check('deeper (Y 50, along the hole):', 40000, 50);
      await size('Z', 8); await check('lower than... (Z 8):', 16000, 50);
      await js('window.__forge.undo(); 0'); await wait(400); await check('one undo (Z back to 20):', 40000, 50);
      // scale handle drag, uniform
      await drillCube(); await js(`(() => { const F = window.__forge; F.setSelection([F.state.objects[0]]); F.setMode('scale'); if (!F.state.lockRatio) document.querySelector('#lockBtn').click(); if (F.state.snapObjects) document.querySelector('#snapBtn').click(); return 0; })()`); await wait(300);
      const [hx, hy] = await js(`(() => { const F = window.__forge, T = F.THREE, g = F.transform._gizmo, cam = F.cam(); g.updateMatrixWorld(true); let best = null; g.picker.scale.traverse((o) => { if (o.name !== 'X' || !o.geometry) return; o.geometry.computeBoundingBox(); const c = o.geometry.boundingBox.getCenter(new T.Vector3()).applyMatrix4(o.matrixWorld); if (!best || c.x > best.x) best = c; }); const p = best.project(cam); const r = document.querySelector('#viewport > canvas').getBoundingClientRect(); return [Math.round(r.left + (p.x + 1) / 2 * r.width), Math.round(r.top + (1 - p.y) / 2 * r.height)]; })()`);
      send({ type: 'mouseMove', x: hx, y: hy }); await wait(80); send({ type: 'mouseDown', x: hx, y: hy, button: 'left', clickCount: 1 }); for (let k = 1; k <= 10; k++) { await wait(20); send({ type: 'mouseMove', x: hx + k * 5, y: hy, button: 'left', modifiers: ['leftButtonDown'] }); } send({ type: 'mouseUp', x: hx + 50, y: hy, button: 'left', clickCount: 1 }); await wait(900);
      { const i = await info(); const [w, d, h] = i.size.split('x').map(Number); await check('handle drag, locked:', Math.round(w * d * h), d); }
      // turned 45 degrees, then stretched along world X (a shear): still a 6 mm hole
      await drillCube(); await js(`(() => { const F = window.__forge, m = F.state.objects[0]; m.rotation.z = Math.PI / 4; m.updateMatrixWorld(true); F.setSelection([m]); return 0; })()`); await size('X', 45);
      { const i = await info(); log('turned 45 + stretched:             size ' + i.size + ', volume ' + i.vol + ' (plain would be ' + Math.round(8000 * 45 / 28.284) + ', holes about ' + hole(20) + ' to ' + hole(32) + ')'); }
      // shape settings and a linked lid: the box keeps its hole
      await fresh('boxlid'); await bore({}); await click(await screen(0, -15, 10)); await js(`document.querySelector('#brDone').click(); 0`); await wait(200);
      const panelSet = async (idx, k, v) => { await js(`(() => { const F = window.__forge; F.setSelection([F.state.objects.find((o) => o.name === '${idx}')]); F.openShapeSettings(); const el = document.querySelector('#toolpanel [data-k=${k}]'); el.value = '${v}'; el.dispatchEvent(new Event('change')); return 0; })()`); await wait(900); };
      const boxInfo = () => js(`(() => { const F = window.__forge, T = F.THREE, m = F.state.objects.find((o) => o.name === 'Box'), pos = m.geometry.attributes.position, idx = m.geometry.index; let vol = 0; const v = [new T.Vector3(), new T.Vector3(), new T.Vector3()]; const n = idx ? idx.count : pos.count; for (let i = 0; i < n; i += 3) { for (let j = 0; j < 3; j++) v[j].fromBufferAttribute(pos, idx ? idx.getX(i + j) : i + j).applyMatrix4(m.matrixWorld); vol += v[0].dot(v[1].clone().cross(v[2])) / 6; } return { vol: Math.round(vol), w: +new T.Box3().setFromObject(m).getSize(new T.Vector3()).x.toFixed(2), has: !!m.geometry.userData.params }; })()`);
      const plainBox = (w, d, h, t, f) => w * d * h - (w - 2 * t) * (d - 2 * t) * (h - f);
      await panelSet('Box', 'width', 60); let bi = await boxInfo(); log(`box settings, width 60:            w ${bi.w}, removed ${plainBox(60, 30, 20, 2, 2) - bi.vol} (want ${hole(2)}), settings kept ${bi.has}`);
      await panelSet('Box', 'wall', 4); bi = await boxInfo(); log(`box settings, wall 4:              removed ${plainBox(60, 30, 20, 4, 2) - bi.vol} (want ${hole(4)})`);
      await panelSet('Lid', 'depth', 50); bi = await boxInfo(); log(`changed from the lid, depth 50:    removed ${plainBox(60, 50, 20, 4, 2) - bi.vol} (want ${hole(4)})`);
      await size('X', 80); await js(`window.__forge.setSelection([window.__forge.state.objects.find((o) => o.name === 'Box')]); 0`); await size('X', 80); bi = await boxInfo(); log(`box stretched to 80:               w ${bi.w}, removed ${plainBox(80, 50, 20, 4, 2) - bi.vol} (want ${hole(4)})`);
      await js(`for (let k = 0; k < 3; k++) document.querySelector('#viewctl [data-view=in]').click(); 0`); await wait(400); fs.writeFileSync(path.join(outDir, 'resized.png'), (await win.capturePage()).toPNG());
      // duplicate keeps the holes too
      await drillCube(); await js(`(() => { const F = window.__forge; F.setSelection([F.state.objects[0]]); F.duplicate(); F.setSelection([F.state.objects[1]]); return 0; })()`); await size('X', 30);
      log('duplicate resized:                 ' + await js(`window.__forge.state.objects.length`) + ' objects, copy triangles ' + await js(`window.__forge.state.objects[1].geometry.index.count / 3`) + ' (a drilled mesh has hundreds)');
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done'); app.exit(0);
  });
});
