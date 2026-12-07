'use strict';
/**
 * Alpha-coverage-preserving mips for cut-out foliage textures (0.1.72).
 *
 * Model Editor writes leaf / clump albedo as DXT5 (BC3) DDS with a plain box-filtered mip chain. Box filtering
 * averages the alpha, so at the alpha-test cut (0.5) every smaller mip keeps fewer texels: a twig-spray crown thins
 * out and gets patchy with distance. Here each mip's alpha is rescaled so the share of texels that pass the cut stays
 * the same as on the full-size level (Castano 2010, "alpha to coverage" mip scaling), and the colour of each mip is
 * the alpha-weighted average of its 2x2 parents (no dark fringe from transparent texels).
 *
 * fixDds() keeps the header and the full-size level byte for byte and re-encodes only the smaller levels, so the
 * file size, format and mip count do not change. No Electron imports (Fix pack, CLI and tests share it).
 */
const G = require('./grassBuild.cjs');

const CUT = 128;   // alpha-test threshold (0.5) in 8-bit

function parseDds(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 128 || buf.toString('ascii', 0, 4) !== 'DDS ') throw new Error('not a DDS file');
  const h = buf.readUInt32LE(12), w = buf.readUInt32LE(16), mips = Math.max(1, buf.readUInt32LE(28)), four = buf.toString('ascii', 84, 88);
  let off = 128, fmt = null;
  if (four === 'DXT5') fmt = 'BC3';
  else if (four === 'DX10' && buf.length >= 148) { const dx = buf.readUInt32LE(128); off = 148; if (dx === 77 || dx === 78) fmt = 'BC3'; }
  return { w, h, mips, off, fmt, four };
}

const levelBytes = (w, h) => Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * 16;

/** Decode every mip of a BC3 DDS -> [{ w, h, img: Uint8Array RGBA, off, size }]. */
function decodeLevels(buf, d = parseDds(buf)) {
  if (d.fmt !== 'BC3') throw new Error(`unsupported DDS format ${d.four} (BC3/DXT5 only)`);
  const out = []; let off = d.off;
  for (let i = 0; i < d.mips; i++) {
    const w = Math.max(1, d.w >> i), h = Math.max(1, d.h >> i), size = levelBytes(w, h);
    if (off + size > buf.length) throw new Error(`DDS truncated at mip ${i}`);
    const { img } = G.decompress('BC3', buf, off, w, h);
    out.push({ w, h, img, off, size }); off += size;
  }
  return out;
}

function coverage(a, w, h, cut = CUT, scale = 1) {
  let n = 0; const N = w * h;
  for (let i = 0; i < N; i++) if (Math.min(255, a[i * 4 + 3] * scale) >= cut) n++;
  return n / N;
}

/** 2x2 box step: alpha averaged, colour alpha-weighted (falls back to the plain mean where all four are clear). */
function halve(L) {
  const w = Math.max(1, L.w >> 1), h = Math.max(1, L.h >> 1), d = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sa = 0, n = 0; const sc = [0, 0, 0], pm = [0, 0, 0];
    for (let dy = 0; dy < Math.min(2, L.h); dy++) for (let dx = 0; dx < Math.min(2, L.w); dx++) {
      const q = ((y * 2 + dy) * L.w + x * 2 + dx) * 4, a = L.d[q + 3];
      for (let k = 0; k < 3; k++) { sc[k] += L.d[q + k]; pm[k] += L.d[q + k] * a; }
      sa += a; n++;
    }
    const o = (y * w + x) * 4;
    for (let k = 0; k < 3; k++) d[o + k] = sa > 1e-3 ? pm[k] / sa : sc[k] / n;
    d[o + 3] = sa / n;
  }
  return { w, h, d };
}

/** Alpha scale for level L so its cut coverage matches target (bisection, clamped to 1..8). */
function scaleFor(L, target, cut = CUT) {
  if (target <= 0) return 1;
  if (coverage(L.d, L.w, L.h, cut, 1) >= target) return 1;
  let lo = 1, hi = 8;
  if (coverage(L.d, L.w, L.h, cut, hi) < target) return hi;
  for (let it = 0; it < 18; it++) { const m = 0.5 * (lo + hi); if (coverage(L.d, L.w, L.h, cut, m) >= target) hi = m; else lo = m; }
  return hi;
}

/**
 * Mip chain from a full-size RGBA level (Uint8Array or Float32Array, 0..255) with coverage-preserving alpha.
 * The raw (unscaled) chain is box-filtered from the previous raw level so scaling never compounds.
 */
function coverageMipChain(img0, w, h, nLevels, cut = CUT) {
  const L0 = { w, h, d: Float32Array.from(img0) };
  const c0 = coverage(L0.d, w, h, cut);
  const out = [{ ...L0, scale: 1, cov: c0 }];
  let raw = L0;
  for (let i = 1; i < nLevels; i++) {
    raw = halve(raw);
    const s = raw.w * raw.h >= 16 ? scaleFor(raw, c0, cut) : 1;   // 2x2 / 1x1 tails: leave as filtered
    const d = Float32Array.from(raw.d);
    if (s !== 1) for (let p = 3; p < d.length; p += 4) d[p] = Math.min(255, d[p] * s);
    out.push({ w: raw.w, h: raw.h, d, scale: Math.round(s * 1000) / 1000, cov: coverage(d, raw.w, raw.h, cut) });
  }
  return { levels: out, target: c0 };
}

/** Coverage per mip of an existing DDS and the share kept relative to the full-size level. */
function analyze(buf) {
  const d = parseDds(buf);
  if (d.fmt !== 'BC3') return { ok: false, reason: `format ${d.four} is not BC3/DXT5`, ...d };
  const lv = decodeLevels(buf, d);
  const cov = lv.map((L) => coverage(L.img, L.w, L.h));
  const kept = cov.map((c) => (cov[0] > 0 ? c / cov[0] : 1));
  return { ok: true, w: d.w, h: d.h, mips: d.mips, four: d.four, coverage: cov.map((c) => Math.round(c * 1000) / 10), kept: kept.map((k) => Math.round(k * 1000) / 1000) };
}

/** True when a mip that matters at distance (1..5) keeps less than `tol` of the full-size coverage. */
function needsFix(an, tol = 0.9) {
  if (!an || !an.ok || an.mips < 2 || !(an.coverage[0] > 0)) return false;
  return an.kept.slice(1, 6).some((k, i) => (an.w >> (i + 1)) >= 4 && k < tol);
}

/** Rewrite the smaller mips of a BC3 DDS with coverage-preserving alpha. Header + level 0 unchanged. */
function fixDds(buf, { cut = CUT } = {}) {
  const d = parseDds(buf);
  if (d.fmt !== 'BC3') return { changed: false, reason: `format ${d.four} is not BC3/DXT5`, buf };
  if (d.mips < 2) return { changed: false, reason: 'no mip chain', buf };
  const before = analyze(buf);
  const lv = decodeLevels(buf, d);
  const { levels } = coverageMipChain(lv[0].img, d.w, d.h, d.mips, cut);
  const out = Buffer.from(buf);
  for (let i = 1; i < d.mips; i++) {
    const blob = G.compress('BC3', levels[i]);
    if (blob.length !== lv[i].size) throw new Error(`mip ${i}: size ${blob.length} != ${lv[i].size}`);
    Buffer.from(blob).copy(out, lv[i].off);
  }
  const after = analyze(out);
  return { changed: true, buf: out, before, after, scales: levels.map((L) => L.scale) };
}

/** Encode a full-size RGBA image as a DXT5 DDS (legacy header like Model Editor's) with coverage-preserving mips. */
function encodeDxt5(img, w, h, cut = CUT) {
  const n = Math.floor(Math.log2(Math.max(w, h))) + 1;
  const { levels } = coverageMipChain(img, w, h, n, cut);
  const blobs = levels.map((L) => Buffer.from(G.compress('BC3', L)));
  const hd = Buffer.alloc(128);
  hd.write('DDS ', 0, 'ascii'); hd.writeUInt32LE(124, 4); hd.writeUInt32LE(0x1 | 0x2 | 0x4 | 0x1000 | 0x20000 | 0x80000, 8);
  hd.writeUInt32LE(h, 12); hd.writeUInt32LE(w, 16); hd.writeUInt32LE(blobs[0].length, 20); hd.writeUInt32LE(n, 28);
  hd.writeUInt32LE(32, 76); hd.writeUInt32LE(0x4, 80); hd.write('DXT5', 84, 'ascii'); hd.writeUInt32LE(0x1000 | 0x400000 | 0x8, 108);
  return Buffer.concat([hd, ...blobs]);
}

module.exports = { CUT, parseDds, decodeLevels, coverage, coverageMipChain, analyze, needsFix, fixDds, encodeDxt5 };
