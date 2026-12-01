// P1/A1 series camera over the LAN: TLS on port 6000, an 80-byte login (user "bblp" + access code),
// then a stream of JPEG frames, each after a 16-byte header whose first 4 bytes are the size.
// The printer must allow LAN live view (Settings › LAN Only Liveview / "Liveview" on the printer).
const tls = require('tls');

class Camera {
  constructor({ ip, accessCode }, onFrame, onStatus) {
    this.ip = ip; this.code = accessCode; this.onFrame = onFrame; this.onStatus = onStatus || (() => {});
    this.stopped = false; this.buf = Buffer.alloc(0); this.lastSent = 0;
  }
  start() {
    this.stopped = false;
    this.onStatus('connecting');
    const sock = tls.connect({ host: this.ip, port: 6000, rejectUnauthorized: false, timeout: 10000 }, () => {
      const auth = Buffer.alloc(80);
      auth.writeUInt32LE(0x40, 0); auth.writeUInt32LE(0x3000, 4);
      auth.write('bblp', 16, 'ascii');
      auth.write(String(this.code), 48, 'ascii');
      sock.write(auth);
      this.onStatus('waiting');
    });
    this.sock = sock;
    sock.on('data', (d) => this.read(d));
    sock.on('timeout', () => { this.onStatus('No picture from the camera. Turn on LAN live view on the printer.'); sock.destroy(); });
    sock.on('error', (e) => this.onStatus(`Camera: ${e.code === 'ECONNREFUSED' ? 'the printer refused the connection' : e.message}`));
    sock.on('close', () => { if (!this.stopped) setTimeout(() => { if (!this.stopped) this.start(); }, 4000); });
  }
  read(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      if (this.buf.length < 16) return;
      const size = this.buf.readUInt32LE(0);
      if (size <= 0 || size > 8 * 1024 * 1024) { this.buf = Buffer.alloc(0); return; } // out of sync: drop
      if (this.buf.length < 16 + size) return;
      const jpg = this.buf.subarray(16, 16 + size);
      this.buf = this.buf.subarray(16 + size);
      if (jpg[0] === 0xff && jpg[1] === 0xd8) {
        this.onStatus('live');
        const now = Date.now();
        if (now - this.lastSent > 400) { this.lastSent = now; this.onFrame(Buffer.from(jpg)); } // ~2 fps is plenty
      }
    }
  }
  stop() { this.stopped = true; if (this.sock) this.sock.destroy(); this.onStatus('off'); }
}

module.exports = { Camera };
