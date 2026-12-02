// Import with appearance: CitySlice 3MFs (textured + color parts, units), GLB, OBJ+MTL, PLY colors.
// electron tools/smoke-look.js <outDir>
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const outDir = process.argv[process.argv.length - 1];
fs.mkdirSync(outDir, { recursive: true });
process.env.MESHWERK_TEST = '1';
process.env.MESHWERK_USERDATA = path.join(outDir, 'userdata');
require('../main.js');
const log = (s) => fs.appendFileSync(path.join(outDir, 'live.txt'), s + '\n');

// a tiny 2x2 PNG (red, green / blue, white) for texture tests
function png2x2() {
  const raw = Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255, 255]);
  const crc = (b) => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let x = 0xffffffff; for (const v of b) x = t[(x ^ v) & 0xff] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255, 255]))), chunk('IEND', Buffer.alloc(0))]);
}
// OBJ + MTL + texture on disk (Y up, mm, like CitySlice)
const objDir = path.join(outDir, 'objtest'); fs.mkdirSync(path.join(objDir, 'cube_textures'), { recursive: true });
fs.writeFileSync(path.join(objDir, 'cube_textures', 'tex.png'), png2x2());
fs.writeFileSync(path.join(objDir, 'cube.mtl'), 'newmtl skin\nKd 1 1 1\nmap_Kd cube_textures/tex.png\n');
fs.writeFileSync(path.join(objDir, 'cube.obj'), '# test, Y up, mm\nmtllib cube.mtl\nv 0 0 0\nv 30 0 0\nv 30 30 0\nv 0 30 0\nv 0 0 10\nv 30 0 10\nv 30 30 10\nv 0 30 10\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nusemtl skin\nf 1/1 2/2 3/3 4/4\nf 5/1 8/4 7/3 6/2\nf 1/1 5/2 6/3 2/4\nf 2/1 6/2 7/3 3/4\nf 3/1 7/2 8/3 4/4\nf 4/1 8/2 5/3 1/4\n');
// PLY with vertex colors
fs.writeFileSync(path.join(outDir, 'tri.ply'), 'ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0 255 0 0\n20 0 0 0 255 0\n0 20 0 0 0 255\n3 0 1 2\n');

// glTF: square in the XZ plane (Y up), 0.02 m, uv + embedded PNG texture
{
  const pos = new Float32Array([0, 0, 0, 0.02, 0, 0, 0.02, 0, -0.02, 0, 0, -0.02]);
  const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(uv.buffer), Buffer.from(idx.buffer)]);
  const gltf = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, doubleSided: true }],
    textures: [{ source: 0 }], images: [{ uri: 'data:image/png;base64,' + png2x2().toString('base64') }],
    buffers: [{ byteLength: bin.length, uri: 'data:application/octet-stream;base64,' + bin.toString('base64') }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 48 }, { buffer: 0, byteOffset: 48, byteLength: 32 }, { buffer: 0, byteOffset: 80, byteLength: 12 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, -0.02], max: [0.02, 0, 0] },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
  };
  fs.writeFileSync(path.join(outDir, 'square.gltf'), JSON.stringify(gltf));
}

const SAMPLES = [
  'C:\\Users\\henry\\Documents\\EarthRip\\area_40.32515_-111.75551.3mf',
  'C:\\stuff\\renderbetter\\out\\meshwerk_samples\\vineyard_colorparts_mm.3mf',
];

let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log(`[error] ${e.message}`); });
  if (started) return; started = true;
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const report = `(F) => { const T = F.THREE; return F.state.objects.map((m) => { const b = new T.Box3().setFromObject(m); const s = new T.Vector3(); b.getSize(s);
      const mats = [].concat(m.material); return { name: m.name, size_mm: s.toArray().map((v) => Math.round(v)), tris: Math.round((m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3),
        appearance: F.hasAppearance(m), materials: mats.length, textured: mats.filter((x) => x.map && x.map.image).length, vertexColors: !!m.geometry.attributes.color, uv: !!m.geometry.attributes.uv, color: m.userData.color }; }); }`;
    try {
      await wait(1000);
      for (const p of SAMPLES) {
        if (!fs.existsSync(p)) { log('missing sample ' + p); continue; }
        const t0 = Date.now();
        const r = await js(`(async () => { const F = window.__forge; const f = await F.api.readFile(${JSON.stringify(p)}); await F.openLoaded(f); return JSON.stringify((${report})(F).slice(0, 10)); })()`);
        log(`${path.basename(p)} (${((Date.now() - t0) / 1000).toFixed(1)} s): ${r}`);
        await wait(5000); // textures finish decoding in the background
        log('  textures loaded after 5 s: ' + await js(`(() => { const F = window.__forge; let n = 0, all = 0; for (const m of F.state.objects) for (const x of [].concat(m.material)) { if (x.map) { all++; if (x.map.image && x.map.image.width) n++; } } return n + ' / ' + all; })()`));
        fs.writeFileSync(path.join(outDir, `l-${path.basename(p)}.png`), (await win.capturePage()).toPNG());
      }
      // OBJ + MTL + texture
      log('obj+mtl: ' + await js(`(async () => { const F = window.__forge; F.state.objects.slice().forEach(() => {}); const f = await F.api.readFile(${JSON.stringify(path.join(objDir, 'cube.obj'))}); await F.openLoaded(f); await new Promise((r) => setTimeout(r, 800)); return JSON.stringify((${report})(F)); })()`));
      // PLY colors
      log('ply: ' + await js(`(async () => { const F = window.__forge; const f = await F.api.readFile(${JSON.stringify(path.join(outDir, 'tri.ply'))}); await F.openLoaded(f); return JSON.stringify((${report})(F)); })()`));
      // glTF (metres, Y up): a 20 mm x 20 mm textured square, should become 20 x 20 mm lying flat (Z up)
      log('gltf: ' + await js(`(async () => { const F = window.__forge; const f = await F.api.readFile(${JSON.stringify(path.join(outDir, 'square.gltf'))}); await F.openLoaded(f); await new Promise((r) => setTimeout(r, 800)); return JSON.stringify((${report})(F)); })()`));
    } catch (e) { log('ERROR ' + (e.stack || e)); }
    log('done');
    app.exit(0);
  });
});
