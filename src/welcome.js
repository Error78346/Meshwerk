// The start screen (new project, open, recent projects) and the "name your project" box.
let ctx = null;
let screen = null;
const MAX_RECENT = 12;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// a project name turned into something a file can be called
export const fileNameFor = (name) => String(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/[. ]+$/, '').trim() || 'Untitled';

export function initWelcome(context) {
  ctx = context;
  screen = document.createElement('div');
  screen.id = 'welcome';
  screen.className = 'hidden';
  document.body.appendChild(screen);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !screen.classList.contains('hidden') && document.querySelector('#modal').classList.contains('hidden')) { e.stopPropagation(); hideWelcome(); }
  }, true);
}
export function hideWelcome() { if (screen) screen.classList.add('hidden'); }

// ---------- recent projects ----------
async function recents() { const s = await ctx.api.getSettings(); return Array.isArray(s.recentProjects) ? s.recentProjects : []; }
export async function rememberProject(path, name, thumbnail) {
  let thumb = null;
  if (thumbnail) thumb = 'data:image/png;base64,' + btoa(Array.from(thumbnail, (b) => String.fromCharCode(b)).join(''));
  const list = await recents();
  const before = list.find((r) => r.path === path);
  const rest = list.filter((r) => r.path !== path);
  rest.unshift({ path, name, thumb: thumb || (before && before.thumb) || null, time: Date.now() });
  await ctx.api.setSettings({ recentProjects: rest.slice(0, MAX_RECENT) });
}
async function forget(path) { await ctx.api.setSettings({ recentProjects: (await recents()).filter((r) => r.path !== path) }); }

const CUBE = '<svg viewBox="0 0 24 24"><path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M3 7l9 5 9-5M12 12v10"/></svg>';

export async function showWelcome() {
  const list = await recents();
  screen.innerHTML = `
    <div class="wl-side">
      <h1>Meshwerk</h1>
      <button class="wl-big" data-a="new"><svg viewBox="0 0 24 24"><path d="M6 2h9l5 5v15H6zM14 2v6h6M13 11v7M9.5 14.5h7"/></svg><b>New project</b></button>
      <button class="wl-big" data-a="open"><svg viewBox="0 0 24 24"><path d="M3 6h6l2 2h10v11H3z"/></svg><b>Open…</b></button>
      <button class="wl-big" data-a="import"><svg viewBox="0 0 24 24"><path d="M6 2h9l5 5v15H6zM14 2v6h6M13 10v7M10 14l3 3 3-3"/></svg><b>Import 3MF</b></button>
      <button class="wl-skip" data-a="skip">Close this screen</button>
    </div>
    <div class="wl-main">
      <h2>Recent projects</h2>
      <div class="wl-grid">${list.length ? list.map((r, i) => `
        <div class="tile" data-i="${i}" title="${esc(r.path)}">
          <div class="tile-img">${r.thumb ? `<img src="${r.thumb}" alt="">` : CUBE}</div>
          <div class="tile-name">${esc(r.name)}</div>
          <div class="wl-date">${new Date(r.time).toLocaleDateString()}</div>
          <button class="tile-x" title="Remove from this list (the file stays)">×</button>
        </div>`).join('') : '<div class="empty">Projects you save or open show up here.</div>'}
      </div>
    </div>`;
  screen.classList.remove('hidden');
  screen.querySelector('[data-a=new]').onclick = () => ctx.newProject();
  screen.querySelector('[data-a=open]').onclick = () => ctx.openFile();
  screen.querySelector('[data-a=import]').onclick = () => ctx.importProject();
  screen.querySelector('[data-a=skip]').onclick = hideWelcome;
  screen.querySelectorAll('.tile').forEach((el) => {
    const r = list[+el.dataset.i];
    el.querySelector('.tile-x').onclick = async (e) => { e.stopPropagation(); await forget(r.path); showWelcome(); };
    el.onclick = async () => {
      let f;
      try { f = await ctx.api.readFile(r.path); } catch { ctx.toast(`${r.name}: the file is gone`, true); await forget(r.path); showWelcome(); return; }
      await ctx.open(f);
    };
  });
}

// Resolves to the typed name, '' for "I don't know yet" (only when allowed), or null for Cancel.
export function askName({ value = '', ok = 'Create', skip = false } = {}) {
  return new Promise((resolve) => {
    const modal = document.querySelector('#modal'); const card = modal.querySelector('.modal-card');
    card.innerHTML = `<h2>Name your project</h2><p><input id="pName" maxlength="80" placeholder="e.g. Desk organiser" style="width:100%;height:32px;background:#151515;color:#fff;border:1px solid #555;border-radius:3px;padding:0 8px"></p>
      <div class="row"><button class="btn primary" data-a="ok">${ok}</button>${skip ? '<button class="btn" data-a="skip">I don’t know yet</button>' : ''}<button class="btn" data-a="cancel">Cancel</button></div>`;
    const input = card.querySelector('#pName'); input.value = value;
    const done = (v) => { modal.classList.add('hidden'); resolve(v); };
    const accept = () => { const v = input.value.trim(); if (v) done(v); else input.focus(); };
    card.querySelector('[data-a=ok]').onclick = accept;
    if (skip) card.querySelector('[data-a=skip]').onclick = () => done('');
    card.querySelector('[data-a=cancel]').onclick = () => done(null);
    input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') accept(); if (e.key === 'Escape') done(null); };
    modal.classList.remove('hidden');
    input.focus(); input.select();
  });
}
