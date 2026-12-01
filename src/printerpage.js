// Print page: live printer status (progress, temperatures, fans, camera, AMS) over the LAN.
// Reading status works with the printer's access code; pause/stop/light need Developer mode.
let ctx = null;
let page = null;
let s = { connected: false, state: 'NOT SET UP', trays: [] };
let camUrl = null, camStatus = 'off', camOn = false;

const STATE = { IDLE: 'Ready', RUNNING: 'Printing', PAUSE: 'Paused', FINISH: 'Finished', FAILED: 'Failed', PREPARE: 'Preparing', SLICING: 'Preparing', OFFLINE: 'Offline', 'NOT SET UP': 'Not set up' };
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const t = (v) => (v === null || v === undefined ? '–' : Math.round(v) + '°');

export function initPrinterPage(context) {
  ctx = context;
  page = document.createElement('div');
  page.id = 'printerpage';
  page.className = 'hidden';
  document.querySelector('#viewport').appendChild(page);
  ctx.api.onPrinterState((st) => { s = st; if (!page.classList.contains('hidden')) render(); });
  ctx.api.onCameraFrame((jpg) => {
    const url = URL.createObjectURL(new Blob([jpg], { type: 'image/jpeg' }));
    const img = page.querySelector('#prCam');
    if (img) img.src = url;
    if (camUrl) URL.revokeObjectURL(camUrl);
    camUrl = url;
  });
  ctx.api.onCameraStatus((st) => { camStatus = st; const el = page.querySelector('#prCamStatus'); if (el) el.textContent = camLabel(); });
}

function camLabel() {
  if (camStatus === 'live') return '';
  if (camStatus === 'connecting' || camStatus === 'waiting') return 'Connecting to the camera…';
  if (camStatus === 'off') return camOn ? '' : 'Camera off';
  return camStatus;
}

export function showPrinterPage(on) {
  page.classList.toggle('hidden', !on);
  if (on) { render(); if (s.connected && !camOn) toggleCamera(true); }
  else if (camOn) toggleCamera(false);
}

export async function toggleCamera(on = !camOn) {
  camOn = on;
  if (on) { const r = await ctx.api.cameraStart(); if (!r.ok) { camOn = false; ctx.toast(r.error, true); } }
  else await ctx.api.cameraStop();
  render(); ctx.refreshRibbon();
}
export const cameraOn = () => camOn;

function bar(pct, cls = '') { return `<div class="pr-bar ${cls}"><i style="width:${Math.max(0, Math.min(100, pct || 0))}%"></i></div>`; }

function render() {
  if (!page) return;
  const name = (ctx.printerInfo() && ctx.printerInfo().name) || 'P1S';
  const setUp = !!(ctx.printerInfo() && ctx.printerInfo().ip);
  if (!setUp) {
    page.innerHTML = `<div class="pr-empty"><h2>Connect your printer</h2>
      <p>Meshwerk can show your P1S's progress, temperatures, fans, camera and AMS here. It needs the printer's IP address, serial number and access code (on the printer: <b>Settings › WLAN</b> / <b>Network</b>).</p>
      <p class="pp-note">Watching works with just the access code. Pausing, stopping and changing AMS settings from here also need Developer mode; without it, use the printer's screen or Bambu Handy for those.</p>
      <button class="btn primary" id="prSetup">Set up printer</button></div>`;
    page.querySelector('#prSetup').onclick = () => ctx.openPrinterSetup();
    return;
  }
  const printing = s.state === 'RUNNING' || s.state === 'PAUSE' || s.state === 'PREPARE';
  const finish = s.minutesLeft ? new Date(Date.now() + s.minutesLeft * 60000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
  const canControl = ctx.printVia() === 'lan';
  const f = s.fans || {};
  page.innerHTML = `
    <div class="pr-grid">
      <div class="pr-cam card">
        <img id="prCam" alt="" ${camUrl ? `src="${camUrl}"` : ''}>
        <div class="pr-cam-status" id="prCamStatus">${esc(camLabel())}</div>
        <button class="btn pr-cam-btn" id="prCamBtn">${camOn ? 'Camera off' : 'Camera on'}</button>
      </div>
      <div class="pr-side">
        <div class="card">
          <div class="pr-head"><span class="pp-dot ${s.connected ? 'on' : ''}"></span><b>${esc(name)}</b><span class="pr-state">${esc(s.error || STATE[s.state] || s.state)}</span></div>
          ${printing || s.state === 'FINISH' ? `
            <div class="pr-file">${esc(s.file || 'Print')}</div>
            ${bar(s.percent, s.state === 'PAUSE' ? 'paused' : '')}
            <div class="pr-prog"><b>${s.percent ?? 0}%</b><span>${s.layer != null ? `Layer ${s.layer} / ${s.layers ?? '?'}` : ''}</span><span>${s.minutesLeft != null ? `${s.minutesLeft} min left${finish ? ` · done ~${finish}` : ''}` : ''}</span></div>`
          : `<div class="pp-note">${s.connected ? 'Not printing right now.' : 'Waiting for the printer…'}</div>`}
          ${s.errorCode ? `<div class="pp-warn">The printer reports an error (code ${esc(s.errorCode)}). Check its screen.</div>` : ''}
          <div class="pr-ctl">
            ${s.state === 'PAUSE' ? '<button class="btn" data-c="resume">Resume</button>' : '<button class="btn" data-c="pause">Pause</button>'}
            <button class="btn" data-c="stop">Stop</button>
            <button class="btn" data-c="light">${s.light === 'on' ? 'Light off' : 'Light on'}</button>
          </div>
          ${canControl ? '' : '<div class="pp-note">Pause, stop and light need Developer mode on the printer; use its screen or Bambu Handy instead.</div>'}
        </div>
        <div class="card">
          <div class="pr-title">Temperatures</div>
          <div class="pr-temps">
            <div><span>Nozzle</span><b>${t(s.nozzle)}</b><small>${s.nozzleTarget ? '→ ' + t(s.nozzleTarget) : ''}</small></div>
            <div><span>Bed</span><b>${t(s.bed)}</b><small>${s.bedTarget ? '→ ' + t(s.bedTarget) : ''}</small></div>
            <div><span>Chamber</span><b>${t(s.chamber)}</b><small></small></div>
          </div>
        </div>
        <div class="card">
          <div class="pr-title">Fans${s.speed ? ` <span class="pr-speed">${esc(s.speed)} speed</span>` : ''}</div>
          ${[['Part cooling', f.part], ['Aux', f.aux], ['Chamber', f.chamber], ['Hotend', f.hotend]].map(([n, v]) => `<div class="pr-fan"><span>${n}</span>${bar(v)}<b>${v == null ? '–' : v + '%'}</b></div>`).join('')}
        </div>
        <div class="card">
          <div class="pr-title">AMS${s.ams ? ` <span class="pr-speed">${s.ams.humidity ? 'Humidity: ' + esc(s.ams.humidity) : ''}${s.ams.temp ? ` · ${Math.round(s.ams.temp)}°` : ''}</span>` : ''}</div>
          <div class="pr-trays">${(s.trays || []).map((tr) => `
            <div class="pr-tray ${s.activeTray === tr.slot ? 'active' : ''}">
              <span class="pr-swatch" style="background:${tr.color || 'transparent'}">${tr.type ? '' : '–'}</span>
              <b>${tr.slot + 1}</b><span>${esc(tr.type || 'Empty')}</span>
              ${tr.remain != null ? bar(tr.remain, 'thin') : ''}
              <small>${tr.remain != null ? tr.remain + '%' : ''}${tr.nozzleMin ? ` · ${tr.nozzleMin}–${tr.nozzleMax}°` : ''}</small>
            </div>`).join('')}</div>
          <div class="pp-note">Changing AMS slot settings from here needs Developer mode; set them on the printer screen or in Bambu Studio.</div>
        </div>
      </div>
    </div>`;
  page.querySelector('#prCamBtn').onclick = () => toggleCamera();
  page.querySelectorAll('.pr-ctl [data-c]').forEach((b) => {
    b.disabled = !canControl || !s.connected || (b.dataset.c !== 'light' && !printing);
    b.onclick = async () => {
      const c = b.dataset.c;
      if (c === 'light') { try { await ctx.api.printerLight(s.light !== 'on'); } catch (e) { ctx.toast(String(e.message || e), true); } return; }
      ctx.printControl(c);
    };
  });
}
