'use strict';
/*
 * Generates build/icon.ico from scratch — a royal-blue rounded square with a
 * white checkmark (quality / validation). Pure JS (zlib only), no image deps.
 * Run: node scripts/make-icon.js   (regenerate whenever the mark changes.)
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ACCENT = [0x3b, 0x74, 0xf0];
const SIZES = [256, 128, 64, 48, 32, 16];
const MASTER = 1024; // supersample source for clean anti-aliasing at every size

// ---- draw the mark at MASTER resolution (RGBA, straight alpha) ----------
function renderMaster() {
  const s = MASTER, buf = Buffer.alloc(s * s * 4);
  const r = s * 0.205;                          // corner radius
  const A = [s * 0.28, s * 0.52], B = [s * 0.43, s * 0.68], C = [s * 0.75, s * 0.32];
  const halfStroke = s * 0.085;
  const distSeg = (px, py, [x1, y1], [x2, y2]) => {
    const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  };
  const insideRounded = (x, y) => {
    const cx = Math.min(x, s - x), cy = Math.min(y, s - y);
    if (cx >= r || cy >= r) return true;
    const dx = r - cx, dy = r - cy;
    return dx * dx + dy * dy <= r * r;
  };
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const i = (y * s + x) * 4;
      const px = x + 0.5, py = y + 0.5;
      if (!insideRounded(px, py)) continue;
      let rr = ACCENT[0], gg = ACCENT[1], bb = ACCENT[2];
      const d = Math.min(distSeg(px, py, A, B), distSeg(px, py, B, C));
      if (d <= halfStroke) { rr = gg = bb = 255; }
      buf[i] = rr; buf[i + 1] = gg; buf[i + 2] = bb; buf[i + 3] = 255;
    }
  }
  return buf;
}

// ---- box-downsample the master to `size` (premultiplied for clean edges) --
function downscale(master, size) {
  const s = MASTER, n = s / size, out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let dy = 0; dy < n; dy++) {
        for (let dx = 0; dx < n; dx++) {
          const sx = Math.floor(x * n + dx), sy = Math.floor(y * n + dy);
          const i = (sy * s + sx) * 4, al = master[i + 3] / 255;
          r += master[i] * al; g += master[i + 1] * al; b += master[i + 2] * al; a += master[i + 3];
          count++;
        }
      }
      const o = (y * size + x) * 4, alpha = a / count;
      const wsum = (a / 255) || 1; // weight by covered alpha to un-premultiply
      out[o] = Math.round(r / wsum); out[o + 1] = Math.round(g / wsum);
      out[o + 2] = Math.round(b / wsum); out[o + 3] = Math.round(alpha);
    }
  }
  return out;
}

// ---- PNG encode --------------------------------------------------------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePng(rgba, size) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit, RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---- assemble ICO (PNG-compressed entries) -----------------------------
function buildIco(pngs) {
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach((p, idx) => {
    const e = idx * 16;
    dir[e] = p.size >= 256 ? 0 : p.size;      // 0 means 256
    dir[e + 1] = p.size >= 256 ? 0 : p.size;
    dir[e + 2] = 0; dir[e + 3] = 0;
    dir.writeUInt16LE(1, e + 4);              // planes
    dir.writeUInt16LE(32, e + 6);             // bit depth
    dir.writeUInt32LE(p.data.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += p.data.length;
  });
  return Buffer.concat([head, dir, ...pngs.map((p) => p.data)]);
}

const master = renderMaster();
const pngs = SIZES.map((size) => ({ size, data: encodePng(size === MASTER ? master : downscale(master, size), size) }));
const outDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'icon.ico');
fs.writeFileSync(outFile, buildIco(pngs));
console.log(`wrote ${outFile} (${SIZES.join(', ')} px)`);
