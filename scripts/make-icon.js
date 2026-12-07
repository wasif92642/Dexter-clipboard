// Draws the app logo with no dependencies, so no design tool is needed:
//   build/icon.png       256px, used by electron-builder (.exe, installer, .deb)
//   src/assets/icon.png  256px, window and taskbar icon
//   src/assets/tray.png   32px, system tray
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const NAVY = [24, 38, 62];
const PAPER = [250, 251, 253];
const BLUE = [79, 139, 222];
const INK = [132, 146, 168];

// shapes on a 256 x 256 grid: [x0, y0, x1, y1, corner radius, colour]
const FULL = [
  [8, 8, 248, 248, 52, NAVY],
  [62, 56, 194, 212, 18, PAPER],
  [96, 38, 160, 76, 12, BLUE],
  [86, 108, 170, 121, 6, INK],
  [86, 138, 170, 151, 6, INK],
  [86, 168, 138, 181, 6, BLUE],
];
// at tray size, fewer and thicker details stay readable
const SMALL = [
  [0, 0, 256, 256, 48, NAVY],
  [52, 48, 204, 224, 20, PAPER],
  [88, 24, 168, 80, 16, BLUE],
  [80, 112, 176, 136, 8, NAVY],
  [80, 160, 176, 184, 8, NAVY],
];

function inside(x, y, [x0, y0, x1, y1, r]) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.max(x0 + r, Math.min(x, x1 - r));
  const cy = Math.max(y0 + r, Math.min(y, y1 - r));
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

// 4x4 samples per pixel gives smooth edges
function draw(size, shapes) {
  const px = Buffer.alloc(size * size * 4);
  const N = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0; let g = 0; let b = 0; let hits = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const gx = ((x + (sx + 0.5) / N) / size) * 256;
          const gy = ((y + (sy + 0.5) / N) / size) * 256;
          for (let i = shapes.length - 1; i >= 0; i--) {
            if (!inside(gx, gy, shapes[i])) continue;
            const c = shapes[i][5];
            r += c[0]; g += c[1]; b += c[2]; hits++;
            break;
          }
        }
      }
      if (hits) px.set([r / hits, g / hits, b / hits, (hits / (N * N)) * 255].map(Math.round), (y * size + x) * 4);
    }
  }
  return px;
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
function png(size, px) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const [file, size, shapes] of [['build/icon.png', 256, FULL], ['src/assets/icon.png', 256, FULL], ['src/assets/tray.png', 32, SMALL]]) {
  const out = path.join(__dirname, '..', file);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, png(size, draw(size, shapes)));
  console.log('wrote', file);
}
