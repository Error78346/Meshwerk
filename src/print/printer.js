// Talking to a Bambu Lab printer on the local network (P1S): discovery, live status, upload, start.
// Uses the printer's LAN interface: MQTT over TLS (8883) and FTPS (990), user "bblp", password = the
// access code shown on the printer's screen. Newer firmware needs LAN Only mode + Developer mode for this.
const dgram = require('dgram');
const path = require('path');
const mqtt = require('mqtt');
const ftp = require('basic-ftp');

// ---------- discovery: printers announce themselves over SSDP on UDP 2021 ----------
function discover(ms = 6000) {
  return new Promise((resolve) => {
    const found = new Map();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const done = () => { try { sock.close(); } catch {} resolve([...found.values()]); };
    sock.on('message', (buf, rinfo) => {
      const t = buf.toString();
      if (!/bambulab/i.test(t)) return;
      const h = (k) => (t.match(new RegExp(`^${k}:\\s*(.+)$`, 'mi')) || [])[1]?.trim();
      const serial = h('USN');
      if (!serial) return;
      found.set(serial, {
        serial, ip: h('Location') || rinfo.address, name: h('DevName.bambu.com') || serial,
        model: h('DevModel.bambu.com') || '', connect: h('DevConnect.bambu.com') || '', bind: h('DevBind.bambu.com') || '',
      });
    });
    sock.on('error', done);
    sock.bind(2021, () => {
      try { sock.setBroadcast(true); } catch {}
      // also ask: printers answer an M-SEARCH on 1990
      const q = Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1990\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:bambulab-com:device:3dprinter:1\r\n\r\n');
      try { sock.send(q, 1990, '255.255.255.255'); } catch {}
    });
    setTimeout(done, ms);
  });
}

// ---------- live connection ----------
class Printer {
  constructor({ ip, serial, accessCode }, onState) {
    this.cfg = { ip, serial, accessCode };
    this.onState = onState;
    this.state = { connected: false, error: null, print: {} };
    this.seq = 1;
  }

  connect() {
    const { ip, serial, accessCode } = this.cfg;
    this.client = mqtt.connect(`mqtts://${ip}:8883`, {
      username: 'bblp', password: accessCode, rejectUnauthorized: false,
      reconnectPeriod: 5000, connectTimeout: 8000, keepalive: 30, clientId: 'meshwerk_' + Math.random().toString(16).slice(2, 10),
    });
    this.client.on('connect', () => {
      this.state.connected = true; this.state.error = null;
      this.client.subscribe(`device/${serial}/report`);
      this.pushAll();
      this.emit();
    });
    this.client.on('message', (_t, msg) => {
      try {
        const data = JSON.parse(msg.toString());
        if (data.print) { this.state.print = deepMerge(this.state.print, data.print); this.emit(); }
      } catch {}
    });
    this.client.on('error', (e) => {
      this.state.error = /auth|not authorized|bad user/i.test(String(e.message)) ? 'The access code was not accepted.' : String(e.message || e);
      this.emit();
    });
    this.client.on('close', () => { if (this.state.connected) { this.state.connected = false; this.emit(); } });
    // P1 printers only send changes; ask for the full picture now and then
    this.full = setInterval(() => this.pushAll(), 5 * 60 * 1000);
  }

  emit() { if (this.onState) this.onState(summary(this.state)); }
  publish(obj) {
    if (!this.client || !this.state.connected) throw new Error('Not connected to the printer.');
    this.client.publish(`device/${this.cfg.serial}/request`, JSON.stringify(obj));
  }
  pushAll() { try { this.publish({ pushing: { sequence_id: String(this.seq++), command: 'pushall' } }); } catch {} }

  async upload(localPath, remoteName, onProgress) {
    const c = new ftp.Client(30000);
    try {
      await c.access({ host: this.cfg.ip, port: 990, user: 'bblp', password: this.cfg.accessCode, secure: 'implicit', secureOptions: { rejectUnauthorized: false } });
      const size = require('fs').statSync(localPath).size;
      if (onProgress) c.trackProgress((info) => onProgress(Math.min(1, info.bytes / size)));
      await c.uploadFrom(localPath, remoteName);
    } finally { c.close(); }
  }

  // start a sliced .gcode.3mf that is already on the printer's SD card
  start(remoteName, { useAms = true, amsMapping = [0, 1, 2, 3], bedLeveling = true, flowCali = false, timelapse = false } = {}) {
    this.publish({
      print: {
        sequence_id: String(this.seq++), command: 'project_file', param: 'Metadata/plate_1.gcode',
        url: `ftp://${remoteName}`, subtask_name: path.basename(remoteName, '.gcode.3mf'),
        project_id: '0', profile_id: '0', task_id: '0', subtask_id: '0',
        use_ams: useAms, ams_mapping: amsMapping, bed_type: 'auto',
        bed_levelling: bedLeveling, bed_leveling: bedLeveling, flow_cali: flowCali, vibration_cali: false, timelapse, layer_inspect: false,
      },
    });
  }
  control(cmd) { this.publish({ print: { sequence_id: String(this.seq++), command: cmd } }); } // pause / resume / stop
  light(on) { this.publish({ system: { sequence_id: String(this.seq++), command: 'ledctrl', led_node: 'chamber_light', led_mode: on ? 'on' : 'off', led_on_time: 500, led_off_time: 500, loop_times: 0, interval_time: 0 } }); }

  close() { clearInterval(this.full); if (this.client) this.client.end(true); }
}

function deepMerge(a, b) {
  if (Array.isArray(b) || typeof b !== 'object' || b === null) return b;
  const out = { ...(a && typeof a === 'object' && !Array.isArray(a) ? a : {}) };
  for (const [k, v] of Object.entries(b)) out[k] = deepMerge(out[k], v);
  return out;
}

// fan speeds come as 0-15 steps
const fanPct = (v) => (v === undefined || v === null || v === '' ? null : Math.round((Number(v) / 15) * 100));
const HUMIDITY = { 5: 'Dry', 4: 'Low', 3: 'Medium', 2: 'High', 1: 'Wet' }; // AMS reports 5 (dry) … 1 (wet)
const SPEED = { 1: 'Silent', 2: 'Standard', 3: 'Sport', 4: 'Ludicrous' };

// the bits the UI shows
function summary(s) {
  const p = s.print || {};
  const unit = ((p.ams || {}).ams || [])[0] || {};
  const ams = unit.tray || [];
  const light = ((p.lights_report || []).find((l) => l.node === 'chamber_light') || {}).mode;
  return {
    connected: s.connected, error: s.error,
    state: p.gcode_state || (s.connected ? 'IDLE' : 'OFFLINE'),
    percent: p.mc_percent ?? null, minutesLeft: p.mc_remaining_time ?? null,
    layer: p.layer_num ?? null, layers: p.total_layer_num ?? null, file: p.subtask_name || '',
    nozzle: p.nozzle_temper ?? null, nozzleTarget: p.nozzle_target_temper ?? null,
    bed: p.bed_temper ?? null, bedTarget: p.bed_target_temper ?? null, chamber: p.chamber_temper ?? null,
    fans: { part: fanPct(p.cooling_fan_speed), aux: fanPct(p.big_fan1_speed), chamber: fanPct(p.big_fan2_speed), hotend: fanPct(p.heatbreak_fan_speed) },
    speed: SPEED[p.spd_lvl] || null, light: light || null, wifi: p.wifi_signal || null,
    errorCode: p.print_error || 0, hms: (p.hms || []).length,
    ams: unit.id !== undefined ? { humidity: HUMIDITY[unit.humidity] || null, temp: unit.temp ? Number(unit.temp) : null } : null,
    trays: [0, 1, 2, 3].map((i) => {
      const t = ams.find((x) => String(x.id) === String(i)) || {};
      const remain = Number(t.remain);
      return { slot: i, type: t.tray_type || '', name: t.tray_sub_brands || '', color: t.tray_color ? '#' + String(t.tray_color).slice(0, 6) : '',
        remain: Number.isFinite(remain) && remain >= 0 ? remain : null,
        nozzleMin: t.nozzle_temp_min ? Number(t.nozzle_temp_min) : null, nozzleMax: t.nozzle_temp_max ? Number(t.nozzle_temp_max) : null };
    }),
    activeTray: p.ams && p.ams.tray_now !== undefined ? Number(p.ams.tray_now) : null, // 255 = none
  };
}

module.exports = { discover, Printer };
