// Generates src/icon.svg: an isometric cube with its triangle mesh drawn on the faces.
// Run: node tools/gen-icon.js  (then `npm run icon` to render the PNG/ICO files)
const fs = require('fs');
const path = require('path');

const N = 4; // grid cells per face edge
const P = {
  T: [128, 22], LT: [34, 76], RT: [222, 76], C: [128, 130],
  LB: [34, 184], RB: [222, 184], B: [128, 238],
};
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
// point on face quad (a,b,c,d in order) at (u,v)
const quad = (a, b, c, d, u, v) => lerp(lerp(a, b, u), lerp(d, c, u), v);
const f = (p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;

function face(a, b, c, d, fill, shade) {
  let out = `<path d="M${f(a)} L${f(b)} L${f(c)} L${f(d)} Z" fill="${fill}"/>`;
  // subtle per-triangle shading so it reads as a mesh
  let tris = '';
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const p00 = quad(a, b, c, d, i / N, j / N), p10 = quad(a, b, c, d, (i + 1) / N, j / N);
    const p01 = quad(a, b, c, d, i / N, (j + 1) / N), p11 = quad(a, b, c, d, (i + 1) / N, (j + 1) / N);
    const o = ((i * 7 + j * 3) % 5) * 0.025;
    tris += `<path d="M${f(p00)} L${f(p10)} L${f(p11)} Z" fill="${shade}" fill-opacity="${(0.04 + o).toFixed(3)}"/>`;
  }
  // grid + diagonals
  let lines = '';
  for (let k = 1; k < N; k++) {
    lines += `M${f(quad(a, b, c, d, k / N, 0))} L${f(quad(a, b, c, d, k / N, 1))} `;
    lines += `M${f(quad(a, b, c, d, 0, k / N))} L${f(quad(a, b, c, d, 1, k / N))} `;
  }
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    lines += `M${f(quad(a, b, c, d, i / N, j / N))} L${f(quad(a, b, c, d, (i + 1) / N, (j + 1) / N))} `;
  }
  // vertices
  let dots = '';
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
    const p = quad(a, b, c, d, i / N, j / N);
    dots += `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3.2"/>`;
  }
  return out + tris + `<path d="${lines.trim()}" fill="none" stroke="#eafff0" stroke-opacity="0.55" stroke-width="2.2" stroke-linecap="round"/>` + `<g fill="#ffffff">${dots}</g>`;
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <defs>
    <linearGradient id="top" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6ee7a0"/><stop offset="1" stop-color="#34c56f"/></linearGradient>
    <linearGradient id="left" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22b058"/><stop offset="1" stop-color="#15803d"/></linearGradient>
    <linearGradient id="right" x1="1" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#178a42"/><stop offset="1" stop-color="#0e5e2c"/></linearGradient>
  </defs>
  ${face(P.LT, P.T, P.RT, P.C, 'url(#top)', '#ffffff')}
  ${face(P.LT, P.C, P.B, P.LB, 'url(#left)', '#000000')}
  ${face(P.C, P.RT, P.RB, P.B, 'url(#right)', '#000000')}
  <path d="M${f(P.T)} L${f(P.RT)} L${f(P.RB)} L${f(P.B)} L${f(P.LB)} L${f(P.LT)} Z M${f(P.LT)} L${f(P.C)} L${f(P.RT)} M${f(P.C)} L${f(P.B)}"
        fill="none" stroke="#06331a" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/>
</svg>
`;
fs.writeFileSync(path.join(__dirname, '..', 'src', 'icon.svg'), svg);
console.log('src/icon.svg written');
