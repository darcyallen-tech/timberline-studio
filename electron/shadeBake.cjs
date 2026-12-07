'use strict';
/**
 * Tree albedo shade bake (app-owned shading). No Electron imports: plain node (zlib) so it can be tested with `node`.
 * Maths (must match src/lib/treeShade.ts GLSL exactly), per pixel in sRGB 0..1, in this order:
 *   hue (HSV hue + deg/360) -> saturation (S * (1+sat), clamp) -> brightness (V * (1+b), clamp) -> darken (V * (1+value), clamp)
 * Alpha is copied unchanged. Sources are only read; output goes to the cache dir.
 */
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const fract = (x) => x - Math.floor(x);

function isNeutral(s) {
  return !s || (!s.brightness && !s.saturation && !s.hue && !s.value);
}

/** Same formulas as rs_rgb2hsv / rs_hsv2rgb in the viewport shader. */
function shadePixel(r, g, b, s) {
  // rgb -> hsv (branchless form, identical to the GLSL)
  const K = [0, -1 / 3, 2 / 3, -1];
  const step = (edge, x) => (x < edge ? 0 : 1);
  const t1 = step(b, g);
  const p = [b + (g - b) * t1, g + (b - g) * t1, K[3] + (K[0] - K[3]) * t1, K[2] + (K[1] - K[2]) * t1];
  const t2 = step(p[0], r);
  const q = [0, 0, 0, 0];
  // q = mix(vec4(p.xyw, r), vec4(r, p.yzx), t2)
  q[0] = p[0] + (r - p[0]) * t2;
  q[1] = p[1] + (p[1] - p[1]) * t2;
  q[2] = p[3] + (p[2] - p[3]) * t2;
  q[3] = r + (p[0] - r) * t2;
  const d = q[0] - Math.min(q[3], q[1]);
  const e = 1e-10;
  let h = Math.abs(q[2] + (q[3] - q[1]) / (6 * d + e));
  let sat = d / (q[0] + e);
  let v = q[0];
  h = fract(h + s.hue / 360);
  sat = clamp01(sat * (1 + s.saturation));
  v = clamp01(v * (1 + s.brightness));
  v = clamp01(v * (1 + s.value));
  // hsv -> rgb
  const out = [0, 0, 0];
  const KK = [1, 2 / 3, 1 / 3];
  for (let i = 0; i < 3; i++) {
    const pp = Math.abs(fract(h + KK[i]) * 6 - 3);
    out[i] = clamp01(v * (1 + (clamp01(pp - 1) - 1) * sat));
  }
  return out;
}

/* ---- minimal PNG codec (8/16-bit, gray/rgb/palette/gray+a/rgba, non-interlaced) ---- */
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0, plte = null, trns = null;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (interlace) throw new Error('interlaced PNG not supported');
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!ch || ![8, 16].includes(depth) && !(ctype === 3 && depth <= 8) && !(ctype === 0 && depth < 8)) throw new Error(`unsupported PNG ${ctype}/${depth}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = Math.max(1, (ch * depth) >> 3);
  const stride = Math.ceil((w * ch * depth) / 8);
  const px = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = px.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 255;
    }
    prev = cur;
  }
  const rgba = Buffer.alloc(w * h * 4);
  const sample = (row, idx) => {
    if (depth === 16) return row[idx * 2];
    if (depth === 8) return row[idx];
    const per = 8 / depth, byte = row[Math.floor(idx / per)], shift = 8 - depth * ((idx % per) + 1);
    return (byte >> shift) & ((1 << depth) - 1);
  };
  const scale = depth < 8 && ctype === 0 ? 255 / ((1 << depth) - 1) : 1;
  for (let y = 0; y < h; y++) {
    const row = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (ctype === 3) {
        const i = sample(row, x);
        rgba[o] = plte[i * 3]; rgba[o + 1] = plte[i * 3 + 1]; rgba[o + 2] = plte[i * 3 + 2]; rgba[o + 3] = trns && i < trns.length ? trns[i] : 255;
      } else if (ctype === 0 || ctype === 4) {
        const gch = Math.round(sample(row, x * ch) * scale);
        rgba[o] = rgba[o + 1] = rgba[o + 2] = gch; rgba[o + 3] = ctype === 4 ? sample(row, x * ch + 1) : 255;
      } else {
        rgba[o] = sample(row, x * ch); rgba[o + 1] = sample(row, x * ch + 1); rgba[o + 2] = sample(row, x * ch + 2); rgba[o + 3] = ctype === 6 ? sample(row, x * ch + 3) : 255;
      }
    }
  }
  return { w, h, rgba };
}

const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(b) { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng({ w, h, rgba }) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

function shadeImage(img, s) {
  const { rgba } = img;
  const out = Buffer.from(rgba);
  const lut = new Map(); // many texels repeat; cache by rgb
  for (let i = 0; i < rgba.length; i += 4) {
    const key = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
    let v = lut.get(key);
    if (v === undefined) {
      const c = shadePixel(rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255, s);
      v = (Math.round(c[0] * 255) << 16) | (Math.round(c[1] * 255) << 8) | Math.round(c[2] * 255);
      lut.set(key, v);
    }
    out[i] = (v >> 16) & 255; out[i + 1] = (v >> 8) & 255; out[i + 2] = v & 255; // alpha (i+3) untouched
  }
  return { ...img, rgba: out };
}

/**
 * Bake (or reuse) one shaded albedo. Cache key = hash(source path, mtime, shade values); file <base>_<hash>_v<variant>.png.
 * decodeOther(path) -> { w, h, rgba } for non-PNG sources (TGA / JPG).
 */
async function shadedPathFor(src, shade, variant, cacheDir) {
  const st = await fsp.stat(src);
  const sv = { brightness: +shade.brightness || 0, saturation: +shade.saturation || 0, hue: +shade.hue || 0, value: +shade.value || 0 };
  const hash = crypto.createHash('sha1').update(JSON.stringify([path.resolve(src).toLowerCase(), st.mtimeMs, sv, 'shade-v1'])).digest('hex').slice(0, 12);
  const base = path.basename(src).replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '_');
  return { out: path.join(cacheDir, `${base}_${hash}_v${Math.max(0, Math.round(variant || 0))}.png`), sv };
}

async function bakeShaded(src, shade, variant, cacheDir, decodeOther) {
  const { out, sv } = await shadedPathFor(src, shade, variant, cacheDir);
  if (path.resolve(out) === path.resolve(src)) throw new Error('refusing to overwrite source');
  try { await fsp.access(out); return { path: out, cached: true }; } catch { /* bake */ }
  const buf = await fsp.readFile(src);
  let img;
  if (/\.png$/i.test(src)) { try { img = decodePng(buf); } catch (e) { if (!decodeOther) throw e; img = await decodeOther(src); } }
  else if (decodeOther) img = await decodeOther(src);
  else throw new Error(`unsupported source ${src}`);
  await fsp.mkdir(cacheDir, { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, encodePng(shadeImage(img, sv)));
  await fsp.rename(tmp, out);
  return { path: out, cached: false };
}

/**
 * 0.1.71: leaf atlas metadata (twig-spray atlases) for a leaf albedo: <stem>.atlas.json beside it, else a Textures-library
 * set.json "atlas" block whose files.albedo is this file. null when the leaf is a plain single-spray texture.
 */
function leafAtlasFor(src) {
  if (!src) return null;
  try {
    const side = src.replace(/\.[^.\\/]+$/, '') + '.atlas.json';
    if (fs.existsSync(side)) return JSON.parse(fs.readFileSync(side, 'utf8'));
    const sj = path.join(path.dirname(src), 'set.json');
    if (fs.existsSync(sj)) {
      const j = JSON.parse(fs.readFileSync(sj, 'utf8'));
      const alb = j && j.files && j.files.albedo;
      if (j && j.atlas && alb && String(alb).toLowerCase() === path.basename(src).toLowerCase()) return j.atlas;
    }
  } catch { /* unreadable metadata: treat as a plain leaf texture */ }
  return null;
}

/** Replace bark/branch/leaf albedo paths with shaded bakes when the resolved shade is non-neutral. */
async function bakeTreeParams(params, cacheDir, decodeOther, log) {
  // 0.1.71: the shade bake renames the leaf file into the cache, so carry the atlas grid in the params first.
  if (params && params.leaf_texture && !params.leaf_atlas) {
    const a = leafAtlasFor(params.leaf_texture);
    if (a) params = { ...params, leaf_atlas: a };
  }
  const r = params && params.ui && params.ui.shade_resolved;
  if (!r || !r.groups) return params;
  // Keep neutral originals separate from the game-ready, shade-baked albedos.
  // Private CLI metadata is consumed only for viewport sidecars, never for game maps.
  const p = { ...params, _viewport_bark_sources: {
    bark_texture: params.bark_texture ?? null,
    branch_texture: params.branch_texture ?? null,
  } };
  const map = { bark_texture: 'bark', branch_texture: 'branch', leaf_texture: 'leaf' };
  for (const [key, g] of Object.entries(map)) {
    const src = p[key];
    const s = r.groups[g];
    if (!src || isNeutral(s)) continue;
    // 0.1.68: a missing source is skipped, never a "Shade bake failed: ENOENT" (the export preflight blocks it or
    // substitutes a placeholder first; export_tree.py replaces a still-missing path with its procedural default).
    if (!fs.existsSync(src)) {
      if (log) log(`${g} shade skipped: source missing (${src})`);
      continue;
    }
    const b = await bakeShaded(src, s, r.variant, cacheDir, decodeOther);
    if (log) log(`${g} shade ${b.cached ? 'cached' : 'baked'}: ${path.basename(b.path)}`);
    p[key] = b.path;
  }
  return p;
}

const TEX_KEYS = { bark_texture: 'bark', branch_texture: 'branch', leaf_texture: 'leaf' };
/** Cache paths a params object would bake to (no baking; missing sources skipped). */
async function bakedPathsFor(params, cacheDir) {
  const r = params && params.ui && params.ui.shade_resolved;
  const out = [];
  if (!r || !r.groups) return out;
  for (const [key, g] of Object.entries(TEX_KEYS)) {
    const src = params[key];
    if (!src || isNeutral(r.groups[g])) continue;
    try {
      out.push((await shadedPathFor(src, r.groups[g], r.variant, cacheDir)).out);
    } catch {
      /* source gone */
    }
  }
  return out;
}
/** Delete every file directly in cacheDir not in keep (lower-cased resolved paths). */
async function pruneCache(cacheDir, keep) {
  let removed = 0, freed = 0;
  let names = [];
  try { names = await fsp.readdir(cacheDir, { withFileTypes: true }); } catch { return { removed, freed }; }
  for (const d of names) {
    if (!d.isFile()) continue;
    const full = path.resolve(cacheDir, d.name);
    if (keep.has(full.toLowerCase())) continue;
    try { const st = await fsp.stat(full); await fsp.unlink(full); removed++; freed += st.size; } catch { /* in use */ }
  }
  return { removed, freed };
}
async function cacheSize(cacheDir) {
  let bytes = 0, files = 0;
  try {
    for (const d of await fsp.readdir(cacheDir, { withFileTypes: true })) {
      if (!d.isFile()) continue;
      bytes += (await fsp.stat(path.join(cacheDir, d.name))).size;
      files++;
    }
  } catch { /* none yet */ }
  return { bytes, files };
}

module.exports = {
  shadedPathFor,
  bakedPathsFor,
  pruneCache,
  cacheSize, shadePixel, decodePng, encodePng, shadeImage, bakeShaded, bakeTreeParams, isNeutral, leafAtlasFor };
