'use strict';
/**
 * Export-time texture downscaler (pure JS, no native deps).
 *
 * Only ever rewrites files inside an export pack folder (the exported copies). Library sources,
 * custom maps and _clean_maps are never touched. Called only when "Downscale textures" is on, so
 * default exports stay byte-identical.
 *
 *  - Area (box) filter, separable, fractional coverage: proper averaging at any ratio.
 *  - Colour maps with alpha: colour is averaged alpha-weighted (premultiplied), alpha separately,
 *    then colour is bled outward into fully transparent texels (no dark/white fringes).
 *  - Normal maps: vectors decoded to [-1,1], averaged, then renormalized (blue up).
 *  - Data maps (MGA etc.): plain per-channel average.
 * TGA: decoded/encoded here (uncompressed out, same bpp, bottom-left origin).
 * PNG: decoded/encoded with Electron nativeImage (already in the app).
 */
const fsp = require('node:fs/promises');
const path = require('node:path');

function decodeTga(buf) {
  const idLen = buf[0], cmapType = buf[1], type = buf[2];
  const cmapLen = buf.readUInt16LE(5), cmapDepth = buf[7];
  const w = buf.readUInt16LE(12), h = buf.readUInt16LE(14), bpp = buf[16], desc = buf[17];
  if (![2, 3, 10, 11].includes(type) || !w || !h) throw new Error(`unsupported TGA type ${type}`);
  const gray = type === 3 || type === 11, rle = type >= 9, px = bpp >> 3;
  let p = 18 + idLen + (cmapType ? cmapLen * Math.ceil(cmapDepth / 8) : 0);
  const n = w * h, raw = Buffer.alloc(n * px);
  if (!rle) buf.copy(raw, 0, p, p + n * px);
  else {
    let o = 0;
    while (o < raw.length && p < buf.length) {
      const hdr = buf[p++], cnt = (hdr & 0x7f) + 1;
      if (hdr & 0x80) { for (let i = 0; i < cnt; i++) buf.copy(raw, o + i * px, p, p + px); p += px; }
      else { buf.copy(raw, o, p, p + cnt * px); p += cnt * px; }
      o += cnt * px;
    }
  }
  const topDown = (desc & 0x20) !== 0;
  const rgba = new Uint8Array(n * 4);
  for (let y = 0; y < h; y++) {
    const sy = topDown ? y : h - 1 - y;
    for (let x = 0; x < w; x++) {
      const s = (sy * w + x) * px, d = (y * w + x) * 4;
      if (gray) { rgba[d] = rgba[d + 1] = rgba[d + 2] = raw[s]; rgba[d + 3] = px > 1 ? raw[s + 1] : 255; }
      else { rgba[d] = raw[s + 2]; rgba[d + 1] = raw[s + 1]; rgba[d + 2] = raw[s]; rgba[d + 3] = px === 4 ? raw[s + 3] : 255; }
    }
  }
  return { w, h, rgba, bpp: gray ? (px > 1 ? 32 : 24) : bpp === 32 ? 32 : 24 };
}

function encodeTga(img, bpp) {
  const { w, h, rgba } = img, ch = bpp / 8;
  const out = Buffer.alloc(18 + w * h * ch);
  out[2] = 2; out.writeUInt16LE(w, 12); out.writeUInt16LE(h, 14);
  out[16] = bpp; out[17] = bpp === 32 ? 8 : 0; // bottom-left origin
  let o = 18;
  for (let y = h - 1; y >= 0; y--)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      out[o++] = rgba[i + 2]; out[o++] = rgba[i + 1]; out[o++] = rgba[i];
      if (ch === 4) out[o++] = rgba[i + 3];
    }
  return out;
}

function decodePng(buf) {
  const { nativeImage } = require('electron');
  const im = nativeImage.createFromBuffer(buf);
  const { width: w, height: h } = im.getSize();
  if (!w || !h) throw new Error('PNG decode failed');
  const bgra = im.toBitmap();
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) { rgba[i] = bgra[i + 2]; rgba[i + 1] = bgra[i + 1]; rgba[i + 2] = bgra[i]; rgba[i + 3] = bgra[i + 3]; }
  return { w, h, rgba };
}

function encodePng(img) {
  const { nativeImage } = require('electron');
  const { w, h, rgba } = img;
  const bgra = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) { bgra[i] = rgba[i + 2]; bgra[i + 1] = rgba[i + 1]; bgra[i + 2] = rgba[i]; bgra[i + 3] = rgba[i + 3]; }
  return nativeImage.createFromBitmap(bgra, { width: w, height: h }).toPNG();
}

/** 1-D area-filter weights: for each dest index, list of [srcIndex, weight] summing to 1. */
function areaWeights(src, dst) {
  const r = src / dst, out = [];
  for (let i = 0; i < dst; i++) {
    const a = i * r, b = (i + 1) * r, list = [];
    for (let s = Math.floor(a); s < Math.min(src, Math.ceil(b)); s++) {
      const wgt = Math.min(b, s + 1) - Math.max(a, s);
      if (wgt > 1e-9) list.push([s, wgt / r]);
    }
    out.push(list);
  }
  return out;
}

/** Separable area resample of `ch` float channels (planar Float32Array[ch]). */
function resamplePlanes(planes, w, h, W, H) {
  const wx = areaWeights(w, W), wy = areaWeights(h, H);
  return planes.map((src) => {
    const tmp = new Float32Array(W * h);
    for (let y = 0; y < h; y++)
      for (let X = 0; X < W; X++) {
        let acc = 0;
        for (const [s, k] of wx[X]) acc += src[y * w + s] * k;
        tmp[y * W + X] = acc;
      }
    const dst = new Float32Array(W * H);
    for (let Y = 0; Y < H; Y++)
      for (const [s, k] of wy[Y]) for (let X = 0; X < W; X++) dst[Y * W + X] += tmp[s * W + X] * k;
    return dst;
  });
}

/** Multi-source BFS: every texel with keep[i]=0 copies RGB from its nearest kept texel. */
function bleedRgb(rgba, w, h, keep) {
  const n = w * h, q = new Int32Array(n), src = new Int32Array(n).fill(-1);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) if (keep[i]) { src[i] = i; q[tail++] = i; }
  if (!tail) return;
  while (head < tail) {
    const i = q[head++], x = i % w, y = (i - x) / w;
    const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
    for (const j of nb) {
      if (j < 0 || src[j] >= 0) continue;
      src[j] = src[i];
      rgba[j * 4] = rgba[src[i] * 4]; rgba[j * 4 + 1] = rgba[src[i] * 4 + 1]; rgba[j * 4 + 2] = rgba[src[i] * 4 + 2];
      q[tail++] = j;
    }
  }
}

function classify(file) {
  const b = path.basename(file).toLowerCase();
  if (/(_nrm|_normal|_nor|normal)/.test(b)) return 'normal';
  if (/(_mga|_rough|_ao|_gloss|_metal|_mask)/.test(b)) return 'data';
  return 'colour';
}

function downscaleImage(img, target, kind) {
  const { w, h, rgba } = img;
  const s = target / Math.max(w, h);
  if (s >= 1) return null; // never upscale
  const W = Math.max(1, Math.round(w * s)), H = Math.max(1, Math.round(h * s));
  const n = w * h;
  const out = new Uint8Array(W * H * 4);
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  if (kind === 'normal') {
    const pl = [0, 1, 2].map(() => new Float32Array(n));
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) pl[c][i] = rgba[i * 4 + c] / 127.5 - 1;
      a[i] = rgba[i * 4 + 3];
    }
    const [X, Y, Z, A] = resamplePlanes([...pl, a], w, h, W, H);
    for (let i = 0; i < W * H; i++) {
      let x = X[i], y = Y[i], z = Z[i];
      const l = Math.hypot(x, y, z);
      if (l < 1e-6) { x = 0; y = 0; z = 1; } else { x /= l; y /= l; z /= l; }
      out[i * 4] = clamp((x + 1) * 127.5); out[i * 4 + 1] = clamp((y + 1) * 127.5); out[i * 4 + 2] = clamp((z + 1) * 127.5);
      out[i * 4 + 3] = clamp(A[i]);
    }
    return { w: W, h: H, rgba: out };
  }
  let hasAlpha = false;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { hasAlpha = true; break; }
  if (kind === 'colour' && hasAlpha) {
    // Premultiplied colour + separate alpha, then un-premultiply and bleed into alpha-0 texels.
    const pl = [0, 1, 2, 3].map(() => new Float32Array(n));
    for (let i = 0; i < n; i++) {
      const al = rgba[i * 4 + 3] / 255;
      for (let c = 0; c < 3; c++) pl[c][i] = rgba[i * 4 + c] * al;
      pl[3][i] = al;
    }
    const [R, G, B, A] = resamplePlanes(pl, w, h, W, H);
    const keep = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
      const al = A[i];
      if (al > 1e-4) {
        out[i * 4] = clamp(R[i] / al); out[i * 4 + 1] = clamp(G[i] / al); out[i * 4 + 2] = clamp(B[i] / al);
        keep[i] = 1;
      }
      out[i * 4 + 3] = clamp(al * 255);
    }
    bleedRgb(out, W, H, keep);
    return { w: W, h: H, rgba: out };
  }
  const pl = [0, 1, 2, 3].map(() => new Float32Array(n));
  for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) pl[c][i] = rgba[i * 4 + c];
  const res = resamplePlanes(pl, w, h, W, H);
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 4; c++) out[i * 4 + c] = clamp(res[c][i]);
  return { w: W, h: H, rgba: out };
}

/** Downscale every TGA/PNG directly inside packDir (not subfolders, not preview_*.png) to `target` px. */
async function downscalePack(packDir, target) {
  const size = Number(target);
  if (![512, 1024, 2048].includes(size)) throw new Error(`bad downscale size ${target}`);
  const results = [];
  for (const f of await fsp.readdir(packDir)) {
    if (!/\.(tga|png)$/i.test(f) || /^preview/i.test(f)) continue;
    const p = path.join(packDir, f);
    if (!(await fsp.stat(p)).isFile()) continue;
    const buf = await fsp.readFile(p);
    const isTga = /\.tga$/i.test(f);
    const img = isTga ? decodeTga(buf) : decodePng(buf);
    const kind = classify(f);
    const small = downscaleImage(img, size, kind);
    if (!small) { results.push({ file: f, from: `${img.w}x${img.h}`, skipped: true }); continue; }
    await fsp.writeFile(p, isTga ? encodeTga(small, img.bpp) : encodePng(small));
    results.push({ file: f, kind, from: `${img.w}x${img.h}`, to: `${small.w}x${small.h}` });
  }
  return results;
}

module.exports = { downscalePack, downscaleImage, decodeTga, encodeTga, bleedRgb };