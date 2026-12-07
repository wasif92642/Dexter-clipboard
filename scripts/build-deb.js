// Packs dist/linux-unpacked into a .deb. Pure Node, so it works on Windows too
// (electron-builder's own deb target needs Linux/macOS tools).
// Run via: npm run dist:linux
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const APP_DIR = path.join(root, 'dist', 'linux-unpacked');
const NAME = 'dexter-clipboard';
const INSTALL = `opt/${NAME}`;
const OUT = path.join(root, 'dist', `${NAME}_${pkg.version}_amd64.deb`);

if (!fs.existsSync(path.join(APP_DIR, NAME))) {
  throw new Error(`Linux app not found at ${APP_DIR}/${NAME}. Run "npm run dist:linux".`);
}

// ---------------------------------------------------------------- tar writer (GNU format)
const now = Math.floor(Date.now() / 1000);
function header(name, size, mode, type, link = '') {
  const h = Buffer.alloc(512);
  const str = (v, off, len) => h.write(v, off, len, 'utf8');
  const oct = (v, off, len) => str(v.toString(8).padStart(len - 1, '0') + '\0', off, len);
  str(name, 0, 100); oct(mode, 100, 8); oct(0, 108, 8); oct(0, 116, 8);
  oct(size, 124, 12); oct(now, 136, 12);
  str('        ', 148, 8); str(type, 156, 1); str(link, 157, 100);
  str('ustar  \0', 257, 8); str('root', 265, 32); str('root', 297, 32);
  const sum = h.reduce((a, b) => a + b, 0);
  str(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}
const padded = (buf) => Buffer.concat([buf, Buffer.alloc((512 - (buf.length % 512)) % 512)]);

function tar(entries) {
  const parts = [];
  for (const e of entries) {
    const name = './' + e.name + (e.dir ? '/' : '');
    if (Buffer.byteLength(name) > 100) { // GNU long-name record
      const long = Buffer.from(name + '\0');
      parts.push(header('././@LongLink', long.length, 0o644, 'L'), padded(long));
    }
    const data = e.data || Buffer.alloc(0);
    parts.push(header(name, data.length, e.mode, e.dir ? '5' : '0'), padded(data));
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts), { level: 9 });
}

// ---------------------------------------------------------------- data files
const files = new Map(); // path -> {data, mode}
const add = (name, data, mode = 0o644) => files.set(name, { data: Buffer.from(data), mode });

const isExecutable = (rel, data) =>
  rel === NAME || rel === 'chrome_crashpad_handler' || rel === 'chrome-sandbox' ||
  (data.length > 4 && data.readUInt32BE(0) === 0x7f454c46); // ELF

(function walk(dir) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, d.name);
    if (d.isDirectory()) { walk(abs); continue; }
    const rel = path.relative(APP_DIR, abs).split(path.sep).join('/');
    const data = fs.readFileSync(abs);
    add(`${INSTALL}/${rel}`, data, isExecutable(rel, data) ? 0o755 : 0o644);
  }
})(APP_DIR);

// X11/XWayland mode is required for global shortcuts and window positioning
add(`usr/bin/${NAME}`, `#!/bin/sh\nexec /${INSTALL}/${NAME} --ozone-platform=x11 "$@"\n`, 0o755);

add(`usr/share/applications/${NAME}.desktop`, [
  '[Desktop Entry]', 'Type=Application', 'Name=Dexter Clipboard',
  'Comment=Clipboard history, sticky notes and daily backup',
  `Exec=/usr/bin/${NAME} --show=all`, `Icon=${NAME}`, 'Terminal=false',
  'Categories=Utility;', `StartupWMClass=${NAME}`,
  'Actions=new-note;pinned;',
  '', '[Desktop Action new-note]', 'Name=New sticky note', `Exec=/usr/bin/${NAME} --new-note`,
  '', '[Desktop Action pinned]', 'Name=Show pinned items', `Exec=/usr/bin/${NAME} --show=pinned`, '',
].join('\n'));

add(`usr/share/icons/hicolor/256x256/apps/${NAME}.png`, fs.readFileSync(path.join(root, 'build', 'icon.png')));

// ---------------------------------------------------------------- control files
const installedKb = Math.ceil([...files.values()].reduce((a, f) => a + f.data.length, 0) / 1024);
const control = [
  `Package: ${NAME}`,
  `Version: ${pkg.version}`,
  'Section: utils',
  'Priority: optional',
  'Architecture: amd64',
  `Installed-Size: ${installedKb}`,
  'Maintainer: Dextor Technologies <noreply@dextor.invalid>',
  'Depends: libgtk-3-0t64 | libgtk-3-0, libnotify4, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0t64 | libatspi2.0-0, libuuid1, libsecret-1-0, libgbm1, libdrm2, libasound2t64 | libasound2, xdotool, x11-utils, libglib2.0-bin',
  'Recommends: libayatana-appindicator3-1',
  `Description: ${pkg.description.replace(/ for Windows/i, '')}`,
  ' Tray app that keeps your copy history, pinned snippets and sticky notes.',
  '',
].join('\n');

const APPARMOR = `/etc/apparmor.d/${NAME}`;
// If ufw is on, let PCs on private networks reach a hub (discovery and sync). Never the internet.
const ufwRules = (command) => `if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do
    ufw ${command} from "$net" to any port 41878 proto tcp >/dev/null 2>&1 || true
    ufw ${command} from "$net" to any port 41877 proto udp >/dev/null 2>&1 || true
  done
fi`;
const postinst = `#!/bin/sh
set -e
# Chromium sandbox helper must be setuid root
chown root:root /${INSTALL}/chrome-sandbox
chmod 4755 /${INSTALL}/chrome-sandbox

# Ubuntu 24.04+ restricts user namespaces; allow them for this app only
if command -v apparmor_parser >/dev/null 2>&1; then
  cat > ${APPARMOR} <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>
profile ${NAME} /${INSTALL}/${NAME} flags=(unconfined) {
  userns,
  include if exists <local/${NAME}>
}
PROFILE
  if apparmor_parser --skip-kernel-load --debug ${APPARMOR} >/dev/null 2>&1; then
    apparmor_parser --replace --write-cache ${APPARMOR} >/dev/null 2>&1 || true
  else
    rm -f ${APPARMOR}   # older AppArmor doesn't need or understand this profile
  fi
fi

${ufwRules('allow')}

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -f /usr/share/icons/hicolor || true
exit 0
`;
const postrm = `#!/bin/sh
set -e
if [ "$1" = "remove" ] || [ "$1" = "purge" ]; then
  if [ -f ${APPARMOR} ]; then
    command -v apparmor_parser >/dev/null 2>&1 && apparmor_parser --remove ${APPARMOR} >/dev/null 2>&1 || true
    rm -f ${APPARMOR}
  fi
  ${ufwRules('delete allow')}
fi
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true
exit 0
`;
const md5sums = [...files].map(([n, f]) => `${crypto.createHash('md5').update(f.data).digest('hex')}  ${n}`).join('\n') + '\n';

const controlTar = tar([
  { name: 'control', data: Buffer.from(control), mode: 0o644 },
  { name: 'md5sums', data: Buffer.from(md5sums), mode: 0o644 },
  { name: 'postinst', data: Buffer.from(postinst), mode: 0o755 },
  { name: 'postrm', data: Buffer.from(postrm), mode: 0o755 },
]);

// parent directories must be listed before their files
const dirs = new Set();
for (const name of files.keys()) {
  const p = name.split('/');
  for (let i = 1; i < p.length; i++) dirs.add(p.slice(0, i).join('/'));
}
const dataTar = tar([
  ...[...dirs].sort().map((name) => ({ name, dir: true, mode: 0o755 })),
  ...[...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, f]) => ({ name, ...f })),
]);

// ---------------------------------------------------------------- ar container
function arMember(name, data) {
  const h = name.padEnd(16) + String(now).padEnd(12) + '0'.padEnd(6) + '0'.padEnd(6) +
    '100644'.padEnd(8) + String(data.length).padEnd(10) + '`\n';
  return Buffer.concat([Buffer.from(h), data, Buffer.from(data.length % 2 ? '\n' : '')]);
}
fs.writeFileSync(OUT, Buffer.concat([
  Buffer.from('!<arch>\n'),
  arMember('debian-binary', Buffer.from('2.0\n')),
  arMember('control.tar.gz', controlTar),
  arMember('data.tar.gz', dataTar),
]));
console.log(`built ${OUT} (${(fs.statSync(OUT).size / 1048576).toFixed(1)} MB, ${files.size} files)`);
