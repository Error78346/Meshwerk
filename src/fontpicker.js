// Font picker: searchable list of installed fonts + a preview drawn from the real glyph outlines.
// Used by Bottom inlay and Insert › Text. The last font used is remembered.
import { getFont, drawFontPreview } from './shapes.js';

let listCache = null;
async function fonts(api) { return listCache || (listCache = await api.listFonts().catch(() => [])); }

export async function lastFont(api) {
  const s = await api.getSettings().catch(() => ({}));
  return s.textFont || '';
}

// container: element to fill. Returns { file(), setText(t) }.
export function fontPicker(container, api, { initial = '', text = 'Aa', onChange } = {}) {
  let file = initial, sample = text;
  let defaultLabel = 'Default';
  container.innerHTML = `
    <label>Font</label>
    <input type="text" class="fp-search" placeholder="Search fonts…" spellcheck="false">
    <select class="fp-list" size="6"><option value="">Default (bold)</option></select>
    <canvas class="fp-prev" width="520" height="80"></canvas>`;
  const search = container.querySelector('.fp-search');
  const list = container.querySelector('.fp-list');
  const prev = container.querySelector('.fp-prev');
  let all = [];
  const fill = () => {
    const q = search.value.trim().toLowerCase();
    const shown = all.filter((f) => !q || f.name.toLowerCase().includes(q)).slice(0, 400);
    list.innerHTML = `<option value="">${defaultLabel}</option>` + shown.map((f) => `<option value="${f.file.replace(/"/g, '&quot;')}">${f.name.replace(/</g, '&lt;')}</option>`).join('');
    list.value = file;
    if (list.value !== file && file) { // keep the chosen font visible even when filtered out
      const cur = all.find((f) => f.file === file);
      if (cur) { list.insertAdjacentHTML('afterbegin', `<option value="${cur.file.replace(/"/g, '&quot;')}">${cur.name.replace(/</g, '&lt;')}</option>`); list.value = file; }
    }
  };
  const draw = async () => {
    try { drawFontPreview(prev, await getFont(api, file), sample || 'Aa'); }
    catch { const g = prev.getContext('2d'); g.clearRect(0, 0, prev.width, prev.height); g.fillStyle = '#f5c26b'; g.font = '14px sans-serif'; g.fillText('This font can\'t be used for 3D text', 8, 30); }
  };
  fonts(api).then((f) => { all = f; fill(); });
  api.defaultFontName().then((n) => { defaultLabel = `Default (${n})`; fill(); }).catch(() => {});
  search.addEventListener('input', fill);
  [search, list].forEach((el) => el.addEventListener('keydown', (e) => e.stopPropagation()));
  list.addEventListener('change', async () => {
    file = list.value;
    api.setSettings({ textFont: file });
    await draw();
    if (onChange) onChange(file);
  });
  draw();
  return { file: () => file, setText: (t) => { sample = t; draw(); } };
}
