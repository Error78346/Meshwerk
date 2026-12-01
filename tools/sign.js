// Code signing with the local "Meshwerk (Error78346)" certificate (trusted on the developer's PC only).
// If the certificate or signtool isn't on this machine, signing is skipped and the build carries on.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const SUBJECT = 'CN=Meshwerk (Error78346)';
const TIMESTAMP = 'http://timestamp.digicert.com';

function thumbprint() {
  if (process.platform !== 'win32') return null;
  try {
    // Windows PowerShell with its own module path (a PowerShell 7 parent breaks the Cert: drive)
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const env = { ...process.env }; delete env.PSModulePath;
    const out = execFileSync(ps, ['-NoProfile', '-Command',
      `(Get-ChildItem Cert:\\CurrentUser\\My | Where-Object { $_.Subject -eq '${SUBJECT}' -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } | Sort-Object NotAfter -Descending | Select-Object -First 1).Thumbprint`],
    { encoding: 'utf8', windowsHide: true, env }).trim();
    return /^[0-9A-F]{40}$/i.test(out) ? out : null;
  } catch { return null; }
}

function signtool() {
  const root = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
  if (!fs.existsSync(root)) return null;
  const versions = fs.readdirSync(root).filter((d) => /^10\./.test(d)).sort().reverse();
  for (const v of versions) {
    const p = path.join(root, v, 'x64', 'signtool.exe');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function setup() {
  const thumb = thumbprint();
  const tool = signtool();
  if (!thumb || !tool) return null;
  return { thumb, tool };
}

function signFile(file, s = setup()) {
  if (!s) { console.log('Signing skipped (no Meshwerk certificate or signtool on this machine).'); return false; }
  const base = [s.tool, 'sign', '/sha1', s.thumb, '/fd', 'SHA256'];
  try {
    execFileSync(base[0], [...base.slice(1), '/td', 'SHA256', '/tr', TIMESTAMP, file], { stdio: 'pipe', windowsHide: true });
  } catch {
    // offline? sign without a timestamp rather than not at all
    execFileSync(base[0], [...base.slice(1), file], { stdio: 'pipe', windowsHide: true });
  }
  console.log('Signed', path.basename(file));
  return true;
}

// the /S option for Inno Setup's ISCC ($q = quote, $f = file to sign)
function innoSignTool(s = setup()) {
  if (!s) return null;
  return `/Smeshwerk=$q${s.tool}$q sign /sha1 ${s.thumb} /fd SHA256 /td SHA256 /tr ${TIMESTAMP} $f`;
}

module.exports = { signFile, innoSignTool, setup };
