// Several build plates, laid out the way Bambu Studio does it: a grid with a fifth of a plate
// between them, filled left to right, then downwards. Plate 1 stays centred on 0,0.
export const columns = (n) => Math.ceil(Math.sqrt(n));
export function origin(i, n, size) {
  const c = columns(n);
  return { x: (i % c) * size.w * 1.2, y: -Math.floor(i / c) * size.d * 1.2 };
}
// the plate a point belongs to (between plates: the nearest one)
export function indexAt(x, y, n, size) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < n; i++) {
    const o = origin(i, n, size);
    const d = Math.hypot((x - o.x) / size.w, (y - o.y) / size.d);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
// shelf-packs sizes [{ w, d }] onto plates: returns [{ plate, x, y }] (centres, relative to the plate's centre)
export function pack(sizes, size, gap = 6) {
  const order = sizes.map((s, i) => ({ ...s, i })).sort((a, b) => b.d - a.d);
  const plates = [];
  for (const it of order) {
    let spot = null;
    for (let p = 0; p < plates.length && !spot; p++) {
      for (const row of plates[p].rows) if (row.w + gap + it.w <= size.w && it.d <= row.d) { spot = { p, row, x: row.w + gap }; break; }
      if (!spot && plates[p].h + gap + it.d <= size.d && it.w <= size.w) {
        const row = { y: plates[p].h + gap, w: 0, d: it.d, items: [] };
        plates[p].rows.push(row); plates[p].h += gap + it.d; spot = { p, row, x: 0 };
      }
    }
    if (!spot) { // a new plate (something bigger than a plate gets one to itself)
      const row = { y: 0, w: 0, d: it.d, items: [] };
      plates.push({ rows: [row], h: it.d }); spot = { p: plates.length - 1, row, x: 0 };
    }
    spot.row.w = spot.x + it.w;
    spot.row.items.push({ ...it, x: spot.x });
  }
  const out = [];
  plates.forEach((plate, p) => {
    const W = Math.max(...plate.rows.map((r) => r.w));
    for (const row of plate.rows) for (const it of row.items) out[it.i] = { plate: p, x: it.x + it.w / 2 - W / 2, y: plate.h / 2 - row.y - it.d / 2 };
  });
  return out;
}
