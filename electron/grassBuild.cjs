'use strict';
/**
 * Grass layer builder (pure JS, no native deps). Port of /workspace/foliage/balsamroot_v1 build.py + make_dds.py.
 *
 *  - Default layout 'strip' (TF3 vanilla grass_brown style, 0.1.62): one square sheet (1024 px) that every grass card draws
 *    whole (TF3 has no tile picking). The 9 tuft settings (3 tints x 3 kinds) become 9 overlapping tufts spread across the
 *    full width, all rooted on one ground line, blades filling ~87% of the height. No cells, no grid. 0.1.63: narrow crowns
 *    and near-vertical blade bases leave see-through gaps between tufts down to the roots (root band <= 70% opaque).
 *  - TF3 orientation at export only: every map is flipped vertically (roots on the file's TOP edge, as vanilla) and the
 *    normal map's green channel is inverted. The preview keeps the upright maps.
 *  - Legacy layout 'grid' (512 px 3x3 atlas, rows = tints, columns = kinds) is kept for tests / old comparisons only.
 *    Drawn at 2x supersample, box-downsampled (premultiplied), alpha blurred (sigma 0.7).
 *  - Alpha falloff for TF3's 0.5 alpha test: a' = 1-(1-a)^3.1 (0.2 -> 0.5, 0 stays 0, 1 stays 1).
 *  - Per-cell edge bleed: RGB of every texel with soft alpha < 128 = 5x5-smoothed colour of the nearest
 *    visible texel in the SAME cell (no bleed across cells, no dark fringes at the cut).
 *  - Translucency, normal (OpenGL +Y) and metal/gloss/AO maps as in build.py.
 *  - DDS: DX10 header, full mips 512 -> 1. albedo_opacity BC3, normal BC5, translucency + metal_gloss_ao BC1.
 *    Own BC1/BC4 block encoders (PCA endpoints + one least-squares refine) and decoders for the verify.
 */

const W_DEFAULT = 512; // legacy grid atlas
const STRIP_DEFAULT = 1024; // strip sheet (square, 1024 or 2048)
const STRIP_FILL = 0.87; // vanilla grass_brown: blades fill ~87% of the sheet height
const ROOT_BAND_MAX = 70; // % opaque allowed in the root rows (Tester 0.1.62 report: >90% read as tan rectangles)
const CROWN = 0.6, BASE = 0.4, RISE = 0.55, LEAN = 0.9; // 0.1.63 strip: narrow crowns (x legacy jitter), narrow blade bases (x full width), blades rise near-vertical for RISE of their length then lean out (x LEAN): see-through gaps reach the roots
const DXGI = { BC1: 71, BC3: 77, BC5: 83 };
const JOBS = [['albedo_opacity', 'BC3'], ['normal', 'BC5'], ['translucency', 'BC1'], ['metal_gloss_ao', 'BC1']];
const DRY_DARK = [120, 104, 62];
const DRY_LIGHT = [206, 186, 130];
const ROWS = ['fresh', 'olive', 'straw'];

// ---------- presets ----------
const KIND_DEFAULTS = {
  upright: { kind: 'upright', blades: 70, spread: 0.42, hMin: 0.45, hMax: 1, droop: 0.4, wMin: 3, wMax: 6, seedChance: 0.12, jitter: 6, dry: 0 },
  spreading: { kind: 'spreading', blades: 70, spread: 0.55, hMin: 0.45, hMax: 1, droop: 0.4, wMin: 3, wMax: 6, seedChance: 0.12, jitter: 6, dry: 0 },
  sedge: { kind: 'sedge', blades: 85, spread: 0.75, hMin: 0.22, hMax: 0.5, droop: 0.25, wMin: 2, wMax: 3.5, seedChance: 0, jitter: 9, dry: 0.35 },
};
const COL_KINDS = ['upright', 'spreading', 'sedge'];
function defaultCells() {
  const out = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push({ ...KIND_DEFAULTS[COL_KINDS[c]] });
  return out;
}
// Public defaults. Regional presets (a content pack's grass.json) are merged in by setExtraPresets.
const PRESETS = {
  lush: {
    preset: 'lush', label: 'Lush', name: 'tl_grass_lush', seed: 21,
    tints: {
      fresh: { dark: '#28561f', light: '#70b04c', trans: 0.7 },
      olive: { dark: '#334e24', light: '#82a65a', trans: 0.8 },
      straw: { dark: '#56562e', light: '#b4ae72', trans: 0.9 },
    },
    cells: regionCells({ tall: { blades: 90, hMin: 0.55 }, mid: { blades: 85 }, short: { blades: 95, dry: 0.1, hMax: 0.55 } }),
    layout: 'strip', width: 1.0, height: 1.0, tallTufts: true, density: 10.0, minDensity: 2.0, elevation: 'valley', lodDistance: 200.0,
  },
  wetland: {
    preset: 'wetland', label: 'Wetland', name: 'tl_grass_wetland', seed: 31,
    tints: {
      fresh: { dark: '#3a5a24', light: '#86a44c', trans: 0.7 },
      olive: { dark: '#46502a', light: '#9a9a58', trans: 0.8 },
      straw: { dark: '#6e5e34', light: '#ccb87e', trans: 1.0 },
    },
    cells: regionCells({ tall: { blades: 75 }, mid: { blades: 70 }, short: { blades: 85, dry: 0.3 } }),
    layout: 'strip', width: 1.0, height: 1.0, tallTufts: true, density: 7.5, minDensity: 1.5, elevation: 'valley', lodDistance: 200.0,
  },
  meadow: {
    preset: 'meadow', label: 'Meadow', name: 'tl_grass_meadow', seed: 41,
    tints: {
      fresh: { dark: '#365621', light: '#80a245', trans: 0.7 },
      olive: { dark: '#3e4620', light: '#8c924e', trans: 0.8 },
      straw: { dark: '#705c32', light: '#d6be80', trans: 1.0 },
    },
    cells: regionCells({ tall: { blades: 65 }, mid: { blades: 60 }, short: { blades: 80, dry: 0.35 } }),
    layout: 'strip', width: 0.9, height: 0.9, tallTufts: true, density: 5.5, minDensity: 1.2, elevation: 'valley', lodDistance: 200.0,
  },
  dry: {
    preset: 'dry', label: 'Dry', name: 'tl_grass_dry', seed: 51,
    tints: {
      fresh: { dark: '#46642a', light: '#94b25e', trans: 0.75 },
      olive: { dark: '#6a6a3e', light: '#b8b282', trans: 0.9 },
      straw: { dark: '#8a7448', light: '#e4d4a2', trans: 1.0 },
    },
    cells: regionCells({ tall: { blades: 55, hMin: 0.4, hMax: 0.8, spread: 0.32 }, mid: { blades: 50, hMax: 0.6 }, short: { blades: 70, dry: 0.5, hMax: 0.4 } }),
    layout: 'strip', width: 0.8, height: 0.8, tallTufts: true, density: 3.0, minDensity: 1.4, elevation: 'valley', lodDistance: 200.0,
  },
};
let EXTRA_PRESETS = {};
function setExtraPresets(extra) { EXTRA_PRESETS = extra && typeof extra === 'object' ? extra : {}; }
function allPresets() { return { ...PRESETS, ...EXTRA_PRESETS }; }
function regionCells(o, flowers = {}) {
  const roles = ['tall', 'mid', 'short'];
  return defaultCells().map((c, i) => {
    const role = roles[i % 3];
    return { ...c, ...(o[role] || {}), ...(role === 'tall' ? { tall: true } : {}), ...(flowers[i] ? { flowerChance: flowers[i] } : {}) };
  });
}
/** Density thins with elevation (valley 1.0, mid 0.7, subalpine 0.45), floored at the preset's minDensity (never bare). */
const ELEVATION_MULT = { valley: 1.0, mid: 0.7, subalpine: 0.45 };
function effectiveDensity(P) {
  if (!P.elevation) return P.density;
  const m = ELEVATION_MULT[P.elevation] ?? 1;
  return Math.min(16, Math.max(P.minDensity ?? 1, Math.round(P.density * m * 10) / 10));
}

// ---------- helpers ----------
function hexRgb(h) {
  const s = String(h || '#000000').replace('#', '');
  const n = parseInt(s.length === 3 ? s.split('').map((x) => x + x).join('') : s, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const lerp = (a, b, t) => [0, 1, 2].map((i) => Math.trunc(a[i] + (b[i] - a[i]) * t));
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function makeRng(seed, r, c) {
  const f = mulberry32(((seed | 0) * 73856093) ^ (r * 19349663) ^ (c * 83492791) ^ 0x5bd1e995);
  let spare = null;
  return {
    random: f,
    uniform: (a, b) => a + (b - a) * f(),
    normal: (mu, sd) => {
      if (spare != null) { const s = spare; spare = null; return mu + sd * s; }
      let u = 0; while (u <= 1e-12) u = f();
      const v = f(), m = Math.sqrt(-2 * Math.log(u));
      spare = m * Math.sin(2 * Math.PI * v);
      return mu + sd * m * Math.cos(2 * Math.PI * v);
    },
  };
}

// ---------- canvas (supersampled) ----------
class Canvas {
  constructor(S) {
    this.S = S;
    this.col = new Uint8ClampedArray(S * S * 4);
    this.tr = new Uint8ClampedArray(S * S);
    this.ht = new Uint8ClampedArray(S * S);
    this.clip = null; // [x0, y0, x1, y1] exclusive end; only set for tall tufts (keeps blades inside their cell)
  }
  _cx(x0, y0, x1, y1) {
    const S = this.S, c = this.clip;
    if (!c) return [Math.max(0, x0), Math.max(0, y0), Math.min(S - 1, x1), Math.min(S - 1, y1)];
    return [Math.max(c[0], x0), Math.max(c[1], y0), Math.min(c[2] - 1, x1), Math.min(c[3] - 1, y1)];
  }
  /** Fill a convex polygon (pixel centres inside) on the given layers. */
  poly(pts, rgb, tr, ht) {
    const S = this.S;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    [x0, y0, x1, y1] = this._cx(Math.floor(x0), Math.floor(y0), Math.ceil(x1), Math.ceil(y1));
    const n = pts.length;
    let area = 0;
    for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
    const sg = area >= 0 ? 1 : -1;
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        let inside = true;
        for (let i = 0; i < n; i++) {
          const a = pts[i], b = pts[(i + 1) % n];
          if (sg * ((b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0])) < 0) { inside = false; break; }
        }
        if (inside) this.put(y * S + x, rgb, tr, ht);
      }
    }
  }
  put(i, rgb, tr, ht) {
    const o = i * 4;
    this.col[o] = rgb[0]; this.col[o + 1] = rgb[1]; this.col[o + 2] = rgb[2]; this.col[o + 3] = 255;
    this.tr[i] = tr; this.ht[i] = ht;
  }
  line(a, b, w, rgb, tr, ht) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1e-6;
    const nx = (-dy / L) * w / 2, ny = (dx / L) * w / 2;
    this.poly([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]], rgb, tr, ht);
  }
  ellipse(x0, y0, x1, y1, rgb, tr, ht) {
    const S = this.S, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
    const [ex0, ey0, ex1, ey1] = this._cx(Math.floor(x0), Math.floor(y0), Math.ceil(x1), Math.ceil(y1));
    for (let y = ey0; y <= ey1; y++)
      for (let x = ex0; x <= ex1; x++) {
        const u = (x + 0.5 - cx) / rx, v = (y + 0.5 - cy) / ry;
        if (u * u + v * v <= 1) this.put(y * S + x, rgb, tr, ht);
      }
  }
}

function drawCell(cv, SS, cols, r, c, cell, tint, seed, ground = false) {
  const R = makeRng(seed, r, c);
  const x0 = cols[c] * SS, x1 = cols[c + 1] * SS, y0 = cols[r] * SS, y1 = cols[r + 1] * SS;
  // Ground line: every cell roots its blades at by = cell bottom - 6 px, so tuft bottoms line up across all 9 cells.
  // Tall tufts use the full height above the ground line (2 px headroom) and are clipped to their own cell.
  const cx = (x0 + x1) / 2, by = y1 - 6 * SS, tall = !!cell.tall;
  const H = tall ? (by - y0) - 2 * SS : (y1 - y0) * 0.88;
  // Tall-tuft option (ground = P.tallTufts): nothing is drawn below the ground line and a root collar makes every
  // tuft bottom sit exactly on it, so the 9 bottoms line up. Off = original drawing (default export unchanged).
  cv.clip = ground ? [x0, y0, x1, by] : tall ? [x0, y0, x1, y1] : null;
  const tb = tint.trans;
  let dk = hexRgb(tint.dark), lt = hexRgb(tint.light);
  const dry = Math.max(0, Math.min(1, cell.dry || 0));
  if (dry > 0) { dk = lerp(dk, DRY_DARK, dry); lt = lerp(lt, DRY_LIGHT, Math.min(1, dry * (0.45 / 0.35))); }
  const blade = (bx, bY, ln, ang, w, seedHead) => {
    const pts = [], curve = R.uniform(-0.25, 0.25);
    for (let i = 0; i < 13; i++) { const t = i / 12, a = ang + curve * t * t; pts.push([bx + Math.sin(a) * ln * t, bY - Math.cos(a) * ln * t]); }
    for (let i = 0; i < 12; i++) {
      const t = i / 12, ww = Math.max(1, Math.trunc(w * Math.pow(1 - t, 0.8)));
      const col = lerp(dk, lt, Math.min(1, t * 1.2) * R.uniform(0.8, 1));
      cv.line(pts[i], pts[i + 1], ww, col, Math.trunc(Math.min(255, (40 + 190 * t) * tb)), Math.trunc(60 + 180 * t));
    }
    if (seedHead) {
      const sc = lerp(dk, lt, 0.95), st = Math.trunc(Math.min(255, 240 * tb));
      for (let k = 9; k < 13; k++) { const [x, y] = pts[k]; cv.ellipse(x - 2 * SS, y - 3 * SS, x + 2 * SS, y + 3 * SS, sc, st, 230); }
    }
  };
  if (ground) { const hw = Math.max(4, cell.jitter * 1.2) * SS; cv.ellipse(cx - hw, by - 3 * SS, cx + hw, by + 3 * SS, dk, Math.trunc(40 * tb), 60); }
  const n = Math.max(0, Math.min(300, Math.round(cell.blades)));
  for (let b = 0; b < n; b++) {
    const ang = R.normal(0, cell.spread);
    const ln = H * R.uniform(cell.hMin, Math.max(cell.hMin, cell.hMax)) * Math.max(0.05, 1 - Math.abs(ang) * cell.droop);
    const bx = cx + R.normal(0, cell.jitter * SS);
    const w = R.uniform(cell.wMin, Math.max(cell.wMin, cell.wMax)) * SS;
    blade(bx, by, ln, ang, w, cell.seedChance > 0 && R.random() < cell.seedChance);
  }
  // Balsamroot (Balsamorhiza sagittata) heads: a few yellow flowers on stems, only where flowerChance > 0 (drift cells).
  const fc = Math.max(0, Math.min(0.5, cell.flowerChance || 0));
  if (fc > 0) {
    const nf = Math.max(1, Math.round(n * fc));
    for (let f = 0; f < nf; f++) {
      const ang = R.normal(0, 0.18), ln = H * R.uniform(0.55, 0.9), bx = cx + R.normal(0, (cell.jitter + 4) * SS);
      const tx = bx + Math.sin(ang) * ln, ty = by - Math.cos(ang) * ln;
      cv.line([bx, by], [tx, ty], 2 * SS, lerp(dk, lt, 0.4), Math.trunc(160 * tb), 200);
      const rr = R.uniform(5, 7) * SS;
      cv.ellipse(tx - rr, ty - rr * 0.8, tx + rr, ty + rr * 0.8, [228, 184, 44], Math.trunc(Math.min(255, 230 * tb)), 245);
      cv.ellipse(tx - rr * 0.35, ty - rr * 0.3, tx + rr * 0.35, ty + rr * 0.3, [150, 100, 30], Math.trunc(Math.min(255, 200 * tb)), 250);
    }
  }
  cv.clip = null;
}

/**
 * Strip layout: the 9 tuft settings become 9 tufts across the full sheet width, all rooted on one ground line near the
 * bottom (before the TF3 flip). Units are scaled from the 171 px legacy cell so a tuft keeps its proportions; blades are a
 * little thinner relative to length so a 1 m card reads as grass, not ribbons. Tufts overlap so the strip has no gaps.
 */
function drawStrip(cv, SS, N, P) {
  const S = N * SS, by = S - 2 * SS, Hfull = STRIP_FILL * S - (S - by);
  const k = Hfull / (0.88 * 171 * SS), U = SS * k, Uw = U * 0.34, BLADES = 1.7; // thinner, more blades than a legacy cell
  const order = Array.from({ length: 9 }, (_, i) => i), sh = makeRng(P.seed | 0, 97, 97);
  for (let i = 8; i > 0; i--) { const j = Math.floor(sh.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const m = 0.01 * S, fade = 0.08 * S; // tips stay off the card edge; tufts thin out toward it (no hard vertical wall)
  const keep = (x, R) => R.random() < Math.min(1, Math.min(x, S - x) / fade + 0.15);
  cv.clip = [0, 0, S, by];
  order.forEach((idx, slot) => {
    const r = Math.floor(idx / 3), cell = P.cells[idx], tint = P.tints[ROWS[r]];
    const R = makeRng(P.seed | 0, 10 + r, 10 + (idx % 3));
    const cx = ((slot + 0.5) / 9) * S + R.normal(0, (0.12 * S) / 9);
    const H = cell.tall ? Hfull : Hfull * 0.9;
    const tb = tint.trans;
    let dk = hexRgb(tint.dark), lt = hexRgb(tint.light);
    const dry = Math.max(0, Math.min(1, cell.dry || 0));
    if (dry > 0) { dk = lerp(dk, DRY_DARK, dry); lt = lerp(lt, DRY_LIGHT, Math.min(1, dry * (0.45 / 0.35))); }
    const inX = (x) => (x < m ? Math.min(S / 9, 2 * m - x) : x > S - m ? Math.max(S - S / 9, 2 * (S - m) - x) : x); // reflect, never pile up on the edge
    const fit = (bx, ln, ang) => { const tx = bx + Math.sin(ang) * ln; return tx < m || tx > S - m ? -ang : ang; };
    const blade = (bx, ln, ang, w, seedHead) => {
      const pts = [], curve = R.uniform(-0.25, 0.25);
      // 0.1.63: blades leave the crown near-vertical and lean out above it (tussock), so the root band keeps gaps.
      pts.push([bx, by]);
      for (let i = 1; i < 13; i++) {
        const t = i / 12, t0 = (i - 1) / 12, tm = (t + t0) / 2, a = ang * LEAN * Math.min(1, tm / RISE) + curve * tm * tm, [px, py] = pts[i - 1];
        pts.push([px + Math.sin(a) * ln / 12, py - Math.cos(a) * ln / 12]);
      }
      for (let i = 0; i < 12; i++) {
        const t = i / 12, ww = Math.max(SS, w * Math.pow(1 - t, 0.8) * (BASE + (1 - BASE) * Math.min(1, t / 0.25))); // narrow base
        const col = lerp(dk, lt, Math.min(1, t * 1.2) * R.uniform(0.8, 1));
        cv.line(pts[i], pts[i + 1], ww, col, Math.trunc(Math.min(255, (40 + 190 * t) * tb)), Math.trunc(60 + 180 * t));
      }
      if (seedHead) {
        const sc = lerp(dk, lt, 0.95), st = Math.trunc(Math.min(255, 240 * tb)), e = 0.3 * U;
        for (let q = 8; q < 13; q++) { const [x, y] = pts[q]; cv.ellipse(x - 2 * e, y - 3 * e, x + 2 * e, y + 3 * e, sc, st, 230); }
      }
    };
    // 0.1.63: narrow crown per tuft (blades fan out by angle), so see-through gaps reach the roots between tufts.
    const crown = Math.min(cell.jitter * U * CROWN, 0.11 * S / 9);
    if (P.tallTufts) { const hw = Math.max(2 * SS, crown * 1.1); cv.ellipse(cx - hw, by - 2 * SS, cx + hw, by + 2 * SS, dk, Math.trunc(40 * tb), 60); }
    const n = Math.max(0, Math.min(510, Math.round(cell.blades * BLADES)));
    for (let b = 0; b < n; b++) {
      let ang = R.normal(0, cell.spread);
      const ln = H * R.uniform(cell.hMin, Math.max(cell.hMin, cell.hMax)) * Math.max(0.05, 1 - Math.abs(ang) * cell.droop);
      const bx = inX(cx + R.normal(0, crown));
      if (!keep(bx, R)) continue;
      ang = fit(bx, ln, ang);
      const w = R.uniform(cell.wMin, Math.max(cell.wMin, cell.wMax)) * Uw;
      blade(bx, ln, ang, w, cell.seedChance > 0 && R.random() < cell.seedChance);
    }
    const fc = Math.max(0, Math.min(0.5, cell.flowerChance || 0));
    if (fc > 0) {
      const nf = Math.max(1, Math.round((n / BLADES) * fc));
      for (let f = 0; f < nf; f++) {
        let ang = R.normal(0, 0.18);
        const ln = H * R.uniform(0.55, 0.9), bx = inX(cx + R.normal(0, crown * 1.4));
        ang = fit(bx, ln, ang);
        const tx = bx + Math.sin(ang) * ln, ty = by - Math.cos(ang) * ln;
        cv.line([bx, by], [tx, ty], 2 * Uw, lerp(dk, lt, 0.4), Math.trunc(160 * tb), 200);
        const rr = R.uniform(5, 7) * U * 0.7;
        cv.ellipse(tx - rr, ty - rr * 0.8, tx + rr, ty + rr * 0.8, [228, 184, 44], Math.trunc(Math.min(255, 230 * tb)), 245);
        cv.ellipse(tx - rr * 0.35, ty - rr * 0.3, tx + rr * 0.35, ty + rr * 0.3, [150, 100, 30], Math.trunc(Math.min(255, 200 * tb)), 250);
      }
    }
  });
  cv.clip = null;
}

/** Strip ground line: lowest visible row (alpha >= 128) per vertical band, measured up from the sheet bottom. */
function stripGroundStats(al, N, xcols) {
  const rows = [];
  for (let c = 0; c + 1 < xcols.length; c++) {
    let low = -1;
    for (let y = N - 1; y >= 0 && low < 0; y--) for (let x = xcols[c]; x < xcols[c + 1]; x++) if (al[y * N + x] >= 128) { low = y; break; }
    rows.push(low < 0 ? null : N - 1 - low);
  }
  const v = rows.filter((x) => x != null), spread = v.length ? Math.max(...v) - Math.min(...v) : 0;
  return { ok: v.length === rows.length && Math.max(...v) <= 4, offsets: rows, spread };
}

/** TF3 orientation (export only): flip every map vertically, invert the normal map's green channel. */
function tf3Orient(maps, N) {
  const out = {};
  for (const [name, m] of Object.entries(maps)) {
    const o = new Uint8Array(m.length), row = N * 4;
    for (let y = 0; y < N; y++) o.set(m.subarray((N - 1 - y) * row, (N - y) * row), y * row);
    if (name === 'normal') for (let i = 0; i < N * N; i++) o[i * 4 + 1] = 255 - o[i * 4 + 1];
    out[name] = o;
  }
  return out;
}
/** After tf3Orient: roots must sit on the file's top edge. Top visible row (alpha >= 128) and per-band coverage. */
function tf3RootCheck(albedo, N) {
  let top = -1;
  for (let y = 0; y < N && top < 0; y++) for (let x = 0; x < N; x++) if (albedo[(y * N + x) * 4 + 3] >= 128) { top = y; break; }
  let bottom = -1;
  for (let y = N - 1; y >= 0 && bottom < 0; y--) for (let x = 0; x < N; x++) if (albedo[(y * N + x) * 4 + 3] >= 128) { bottom = y; break; }
  const fill = bottom >= 0 && top >= 0 ? Math.round(((bottom - top + 1) / N) * 1000) / 10 : 0;
  // Root band (0.1.63): most-covered row in the first 3% below the roots. A near-solid band reads as a flat strip in game.
  let band = 0;
  for (let y = Math.max(0, top); top >= 0 && y < Math.min(N, top + Math.max(1, Math.round(N * 0.03))); y++) {
    let c = 0; for (let x = 0; x < N; x++) if (albedo[(y * N + x) * 4 + 3] >= 128) c++;
    band = Math.max(band, c / N);
  }
  return { ok: top >= 0 && top <= 4, rootRowFromTop: top, fillPct: fill, rootBandPct: Math.round(band * 100) };
}

/** Ground line per cell: lowest visible row (alpha >= 128) measured up from the cell bottom. All 9 must agree exactly (0 px spread). */
function groundLineStats(al, N, cols) {
  const rows = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    let low = -1;
    for (let y = cols[r + 1] - 1; y >= cols[r] && low < 0; y--) for (let x = cols[c]; x < cols[c + 1]; x++) if (al[y * N + x] >= 128) { low = y; break; }
    rows.push(low < 0 ? null : cols[r + 1] - 1 - low);
  }
  const v = rows.filter((x) => x != null), spread = v.length ? Math.max(...v) - Math.min(...v) : 0;
  return { ok: v.length === 9 && spread === 0, offsets: rows, spread };
}

// ---------- image ops ----------
function gaussKernel(sigma) {
  const rad = Math.max(1, Math.ceil(sigma * 3)), k = [];
  let s = 0;
  for (let i = -rad; i <= rad; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); s += v; }
  return { rad, k: k.map((v) => v / s) };
}
function blur(src, N, sigma) {
  const { rad, k } = gaussKernel(sigma), tmp = new Float32Array(N * N), out = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let s = 0; for (let i = -rad; i <= rad; i++) s += src[y * N + Math.min(N - 1, Math.max(0, x + i))] * k[i + rad]; tmp[y * N + x] = s;
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let s = 0; for (let i = -rad; i <= rad; i++) s += tmp[Math.min(N - 1, Math.max(0, y + i)) * N + x] * k[i + rad]; out[y * N + x] = s;
  }
  return out;
}

/** Nearest visible texel inside one cell (8-connected multi-source BFS, then exact-distance relax). */
function nearestInCell(vis, N, xs, xe, ys, ye) {
  const w = xe - xs, h = ye - ys, near = new Int32Array(w * h).fill(-1), dist = new Float32Array(w * h).fill(Infinity);
  let q = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (vis[(ys + y) * N + xs + x]) { near[y * w + x] = y * w + x; dist[y * w + x] = 0; q.push(y * w + x); }
  if (!q.length) return null;
  while (q.length) {
    const nq = [];
    for (const i of q) {
      const x = i % w, y = (i / w) | 0, s = near[i], sx = s % w, sy = (s / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if ((!dx && !dy) || X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const j = Y * w + X, d = (X - sx) * (X - sx) + (Y - sy) * (Y - sy);
        if (d < dist[j]) { dist[j] = d; near[j] = s; nq.push(j); }
      }
    }
    q = nq;
  }
  return { near, w, h };
}

// ---------- build ----------
function normParams(p) {
  const base = allPresets()[p && p.preset] || allPresets().meadow;
  const q = { ...base, ...(p || {}) };
  q.tints = { ...base.tints, ...(p && p.tints) };
  q.cells = Array.from({ length: 9 }, (_, i) => ({ ...base.cells[i], ...((p && p.cells && p.cells[i]) || {}) }));
  return q;
}

function buildMaps(params) {
  const P = normParams(params);
  const strip = P.layout !== 'grid';
  const N = strip ? (P.sheetSize === 2048 ? 2048 : STRIP_DEFAULT) : W_DEFAULT, SS = 2, S = N * SS;
  // Region edges (shared by x and y): strip = one region (whole sheet, bleed across it); grid = the legacy 3x3 cells.
  const cols = strip ? [0, N] : [0, 171, 342, 512], G = cols.length - 1;
  const cv = new Canvas(S);
  if (strip) drawStrip(cv, SS, N, P);
  else for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) drawCell(cv, SS, cols, r, c, P.cells[r * 3 + c], P.tints[ROWS[r]], P.seed | 0, !!P.tallTufts);
  // 2x box downsample (premultiplied colour)
  const rgb = new Float32Array(N * N * 3), a0 = new Float32Array(N * N), trS = new Float32Array(N * N), htS = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let r = 0, g = 0, b = 0, a = 0, t = 0, h = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const i = (y * 2 + dy) * S + x * 2 + dx, A = cv.col[i * 4 + 3];
      r += cv.col[i * 4] * A; g += cv.col[i * 4 + 1] * A; b += cv.col[i * 4 + 2] * A; a += A; t += cv.tr[i]; h += cv.ht[i];
    }
    const o = y * N + x;
    // build.py divides the (already unpremultiplied) colour by alpha once more: brightens soft blade edges. Kept for a matching look.
    if (a > 0) { const k = 1 / (a * Math.max(a / 4 / 255, 0.05)); rgb[o * 3] = Math.min(255, r * k); rgb[o * 3 + 1] = Math.min(255, g * k); rgb[o * 3 + 2] = Math.min(255, b * k); }
    a0[o] = a / 4; trS[o] = t / 4; htS[o] = h / 4;
  }
  const alSoft = blur(a0, N, 0.7);
  const al = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) al[i] = Math.round(255 * (1 - Math.pow(1 - Math.min(255, alSoft[i]) / 255, 3.1)));
  // per-cell bleed
  const vis = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) vis[i] = alSoft[i] >= 128 && a0[i] > 8 ? 1 : 0; // colour sources need real coverage
  let bleedTexels = 0, crossCell = 0;
  const cellStats = [];
  for (let r = 0; r < G; r++) for (let c = 0; c < G; c++) {
    const xs = cols[c], xe = cols[c + 1], ys = cols[r], ye = cols[r + 1];
    const nn = nearestInCell(vis, N, xs, xe, ys, ye);
    let visN = 0, soft = 0;
    for (let y = ys; y < ye; y++) for (let x = xs; x < xe; x++) { if (vis[y * N + x]) visN++; if (al[y * N + x] >= 128) soft++; }
    cellStats.push({ r, c, visible: visN, afterCurve: soft, area: (xe - xs) * (ye - ys) });
    if (!nn) continue;
    const { near, w, h } = nn, field = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const s = near[i], sx = xs + (s % w), sy = ys + ((s / w) | 0), si = sy * N + sx;
      if (sx < xs || sx >= xe || sy < ys || sy >= ye) crossCell++;
      field[i * 3] = rgb[si * 3]; field[i * 3 + 1] = rgb[si * 3 + 1]; field[i * 3 + 2] = rgb[si * 3 + 2];
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = (ys + y) * N + xs + x;
      if (vis[o]) continue;
      for (let k = 0; k < 3; k++) {
        let s = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const X = Math.min(w - 1, Math.max(0, x + dx)), Y = Math.min(h - 1, Math.max(0, y + dy));
          s += field[(Y * w + X) * 3 + k];
        }
        rgb[o * 3 + k] = s / 25;
      }
      bleedTexels++;
    }
  }
  const albedo = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    albedo[i * 4] = Math.max(0, Math.min(255, rgb[i * 3])); albedo[i * 4 + 1] = Math.max(0, Math.min(255, rgb[i * 3 + 1]));
    albedo[i * 4 + 2] = Math.max(0, Math.min(255, rgb[i * 3 + 2])); albedo[i * 4 + 3] = al[i];
  }
  const transl = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) { const v = Math.trunc(trS[i] * (Math.min(255, alSoft[i]) / 255)); transl[i * 4] = transl[i * 4 + 1] = transl[i * 4 + 2] = v; transl[i * 4 + 3] = 255; }
  const hb = blur(htS, N, 1.2), h = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) h[i] = (hb[i] / 255) * (Math.min(255, alSoft[i]) / 255);
  const normal = new Uint8Array(N * N * 4), mga = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const gx = (x === 0 ? h[i + 1] - h[i] : x === N - 1 ? h[i] - h[i - 1] : (h[i + 1] - h[i - 1]) / 2) * 6;
    const gy = (y === 0 ? h[i + N] - h[i] : y === N - 1 ? h[i] - h[i - N] : (h[i + N] - h[i - N]) / 2) * 6;
    const L = Math.hypot(gx, gy, 1);
    normal[i * 4] = Math.trunc(((-gx / L) * 0.5 + 0.5) * 255); normal[i * 4 + 1] = Math.trunc(((gy / L) * 0.5 + 0.5) * 255);
    normal[i * 4 + 2] = Math.trunc(((1 / L) * 0.5 + 0.5) * 255); normal[i * 4 + 3] = 255;
    const yy = y / (N - 1), cell = (yy * G) % 1;
    const ao = Math.max(0, Math.min(1, 0.45 + 0.55 * Math.pow(1 - cell, 0.6) + 0.15 * h[i]));
    mga[i * 4] = 0; mga[i * 4 + 1] = Math.trunc((0.18 + 0.05 * h[i]) * 255); mga[i * 4 + 2] = Math.trunc(ao * 255); mga[i * 4 + 3] = 255;
  }
  const bands = Array.from({ length: 10 }, (_, i) => Math.round((i / 9) * N)); // 9 vertical bands for strip checks
  const groundLine = strip ? stripGroundStats(al, N, bands) : groundLineStats(al, N, cols);
  return { params: P, layout: strip ? 'strip' : 'grid', size: N, cols, xcols: strip ? bands : cols, ycols: strip ? [0, N] : cols, groundLine, maps: { albedo_opacity: albedo, translucency: transl, normal, metal_gloss_ao: mga }, bleed: { bleedTexels, crossCell }, cellStats };
}

// ---------- mips ----------
function mipChain(img, N, isNormal) {
  const levels = [{ w: N, h: N, d: Float32Array.from(img) }];
  for (;;) {
    const p = levels[levels.length - 1];
    if (p.w === 1 && p.h === 1) break;
    const w = Math.max(1, p.w >> 1), h = Math.max(1, p.h >> 1), d = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) {
      let s = 0, n = 0;
      for (let dy = 0; dy < Math.min(2, p.h); dy++) for (let dx = 0; dx < Math.min(2, p.w); dx++) { s += p.d[((y * 2 + dy) * p.w + x * 2 + dx) * 4 + k]; n++; }
      d[(y * w + x) * 4 + k] = s / n;
    }
    if (isNormal) for (let i = 0; i < w * h; i++) {
      const v = [0, 1, 2].map((k) => d[i * 4 + k] / 127.5 - 1), L = Math.hypot(v[0], v[1], v[2]) + 1e-8;
      for (let k = 0; k < 3; k++) d[i * 4 + k] = (v[k] / L + 1) * 127.5;
    }
    levels.push({ w, h, d });
  }
  return levels;
}

// ---------- BC encode ----------
const to565 = (c) => ((Math.round(c[0] * 31 / 255) & 31) << 11) | ((Math.round(c[1] * 63 / 255) & 63) << 5) | (Math.round(c[2] * 31 / 255) & 31);
const from565 = (v) => { const r = (v >> 11) & 31, g = (v >> 5) & 63, b = v & 31; return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)]; };
function bc1Palette(c0, c1) {
  const a = from565(c0), b = from565(c1);
  return [a, b, a.map((v, i) => Math.trunc((2 * v + b[i]) / 3)), a.map((v, i) => Math.trunc((v + 2 * b[i]) / 3))];
}
function pickIdx(px, pal) {
  const idx = new Array(16); let err = 0;
  for (let i = 0; i < 16; i++) {
    let best = 0, be = Infinity;
    for (let j = 0; j < 4; j++) { const e = (px[i][0] - pal[j][0]) ** 2 + (px[i][1] - pal[j][1]) ** 2 + (px[i][2] - pal[j][2]) ** 2; if (e < be) { be = e; best = j; } }
    idx[i] = best; err += be;
  }
  return { idx, err };
}
function encBC1(px, out, off) {
  const mean = [0, 0, 0];
  for (const p of px) for (let k = 0; k < 3; k++) mean[k] += p[k] / 16;
  const cov = [0, 0, 0, 0, 0, 0];
  for (const p of px) { const d = [p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]]; cov[0] += d[0] * d[0]; cov[1] += d[0] * d[1]; cov[2] += d[0] * d[2]; cov[3] += d[1] * d[1]; cov[4] += d[1] * d[2]; cov[5] += d[2] * d[2]; }
  let ax = [1, 1, 1];
  for (let it = 0; it < 6; it++) {
    const n = [cov[0] * ax[0] + cov[1] * ax[1] + cov[2] * ax[2], cov[1] * ax[0] + cov[3] * ax[1] + cov[4] * ax[2], cov[2] * ax[0] + cov[4] * ax[1] + cov[5] * ax[2]];
    const L = Math.hypot(n[0], n[1], n[2]); if (L < 1e-9) break; ax = n.map((v) => v / L);
  }
  let tmin = Infinity, tmax = -Infinity;
  for (const p of px) { const t = (p[0] - mean[0]) * ax[0] + (p[1] - mean[1]) * ax[1] + (p[2] - mean[2]) * ax[2]; tmin = Math.min(tmin, t); tmax = Math.max(tmax, t); }
  const inset = (tmax - tmin) / 16;
  const clamp = (v) => v.map((x) => Math.max(0, Math.min(255, x)));
  let e0 = clamp(mean.map((m, k) => m + ax[k] * (tmax - inset))), e1 = clamp(mean.map((m, k) => m + ax[k] * (tmin + inset)));
  let best = null;
  for (let iter = 0; iter < 2; iter++) {
    let c0 = to565(e0), c1 = to565(e1);
    if (c0 < c1) { const t = c0; c0 = c1; c1 = t; }
    const pal = bc1Palette(c0, c1);
    const r = c0 === c1 ? { idx: new Array(16).fill(0), err: px.reduce((s, p) => s + (p[0] - pal[0][0]) ** 2 + (p[1] - pal[0][1]) ** 2 + (p[2] - pal[0][2]) ** 2, 0) } : pickIdx(px, pal);
    if (!best || r.err < best.err) best = { c0, c1, idx: r.idx, err: r.err };
    if (c0 === c1) break;
    // least-squares refine of endpoints from current indices
    const wt = [1, 0, 2 / 3, 1 / 3];
    let aa = 0, bb = 0, ab = 0; const ax2 = [0, 0, 0], bx2 = [0, 0, 0];
    for (let i = 0; i < 16; i++) { const a = wt[r.idx[i]], b = 1 - a; aa += a * a; bb += b * b; ab += a * b; for (let k = 0; k < 3; k++) { ax2[k] += a * px[i][k]; bx2[k] += b * px[i][k]; } }
    const det = aa * bb - ab * ab; if (Math.abs(det) < 1e-6) break;
    e0 = clamp([0, 1, 2].map((k) => (ax2[k] * bb - bx2[k] * ab) / det));
    e1 = clamp([0, 1, 2].map((k) => (bx2[k] * aa - ax2[k] * ab) / det));
  }
  out[off] = best.c0 & 255; out[off + 1] = best.c0 >> 8; out[off + 2] = best.c1 & 255; out[off + 3] = best.c1 >> 8;
  let bits = 0;
  for (let i = 15; i >= 0; i--) bits = (bits * 4) + best.idx[i];
  for (let k = 0; k < 4; k++) out[off + 4 + k] = Math.floor(bits / 2 ** (8 * k)) & 255;
}
function bc4Palette(a0, a1) {
  const p = [a0, a1];
  if (a0 > a1) for (let i = 1; i < 7; i++) p.push(Math.trunc(((7 - i) * a0 + i * a1) / 7));
  else { for (let i = 1; i < 5; i++) p.push(Math.trunc(((5 - i) * a0 + i * a1) / 5)); p.push(0, 255); }
  return p;
}
function encBC4(v, out, off) {
  let mx = 0, mn = 255;
  for (const x of v) { mx = Math.max(mx, x); mn = Math.min(mn, x); }
  out[off] = mx; out[off + 1] = mn;
  const pal = bc4Palette(mx, mn);
  let lo = 0, hi = 0;
  for (let i = 0; i < 16; i++) {
    let best = 0;
    if (mx !== mn) { let be = Infinity; for (let j = 0; j < 8; j++) { const e = Math.abs(v[i] - pal[j]); if (e < be) { be = e; best = j; } } }
    const sh = i * 3;
    if (sh < 24) lo += best * 2 ** sh; else hi += best * 2 ** (sh - 24);
    if (sh === 21) { /* index 7 spans bytes 2-4 */ }
  }
  // 48 bits: pack via BigInt-free arithmetic (indices 0..7 => bits 0..23, 8..15 => 24..47)
  for (let k = 0; k < 3; k++) out[off + 2 + k] = Math.floor(lo / 2 ** (8 * k)) & 255;
  for (let k = 0; k < 3; k++) out[off + 5 + k] = Math.floor(hi / 2 ** (8 * k)) & 255;
}
function compress(fmt, L) {
  const bw = Math.max(1, Math.ceil(L.w / 4)), bh = Math.max(1, Math.ceil(L.h / 4)), bs = fmt === 'BC1' ? 8 : 16;
  const out = new Uint8Array(bw * bh * bs);
  const at = (x, y, k) => Math.max(0, Math.min(255, Math.round(L.d[(Math.min(L.h - 1, y) * L.w + Math.min(L.w - 1, x)) * 4 + k])));
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const px = [], al = [], gr = [];
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const X = bx * 4 + x, Y = by * 4 + y; px.push([at(X, Y, 0), at(X, Y, 1), at(X, Y, 2)]); al.push(at(X, Y, 3)); gr.push(at(X, Y, 1)); }
    const off = (by * bw + bx) * bs;
    if (fmt === 'BC1') encBC1(px, out, off);
    else if (fmt === 'BC3') { encBC4(al, out, off); encBC1(px, out, off + 8); }
    else { encBC4(px.map((p) => p[0]), out, off); encBC4(gr, out, off + 8); }
  }
  return out;
}
// ---------- BC decode (verify) ----------
function decBC1(b, o, px, alpha4) {
  const c0 = b[o] | (b[o + 1] << 8), c1 = b[o + 2] | (b[o + 3] << 8);
  const a = from565(c0), c = from565(c1);
  const pal = (c0 > c1 || alpha4) ? [a, c, a.map((v, i) => Math.trunc((2 * v + c[i]) / 3)), a.map((v, i) => Math.trunc((v + 2 * c[i]) / 3))]
    : [a, c, a.map((v, i) => Math.trunc((v + c[i]) / 2)), [0, 0, 0]];
  for (let i = 0; i < 16; i++) { const j = (b[o + 4 + (i >> 2)] >> ((i & 3) * 2)) & 3; px[i] = pal[j]; }
}
function decBC4(b, o, out) {
  const pal = bc4Palette(b[o], b[o + 1]);
  let lo = b[o + 2] + b[o + 3] * 256 + b[o + 4] * 65536, hi = b[o + 5] + b[o + 6] * 256 + b[o + 7] * 65536;
  for (let i = 0; i < 16; i++) { const v = i < 8 ? lo : hi, s = (i & 7) * 3; out[i] = pal[Math.floor(v / 2 ** s) & 7]; }
}
function decompress(fmt, data, off, w, h) {
  const bw = Math.max(1, Math.ceil(w / 4)), bh = Math.max(1, Math.ceil(h / 4)), bs = fmt === 'BC1' ? 8 : 16;
  const img = new Uint8Array(w * h * 4), px = new Array(16), a = new Array(16), g = new Array(16);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const o = off + (by * bw + bx) * bs;
    if (fmt === 'BC1') { decBC1(data, o, px, false); a.fill(255); }
    else if (fmt === 'BC3') { decBC4(data, o, a); decBC1(data, o + 8, px, true); }
    else { decBC4(data, o, a); decBC4(data, o + 8, g); for (let i = 0; i < 16; i++) px[i] = [a[i], g[i], 0]; a.fill(255); }
    for (let i = 0; i < 16; i++) {
      const X = bx * 4 + (i & 3), Y = by * 4 + (i >> 2); if (X >= w || Y >= h) continue;
      const q = (Y * w + X) * 4; img[q] = px[i][0]; img[q + 1] = px[i][1]; img[q + 2] = px[i][2]; img[q + 3] = a[i];
    }
  }
  return { img, size: bw * bh * bs };
}
function ddsHeader(w, h, mips, fmt, size0) {
  const b = Buffer.alloc(148);
  b.write('DDS ', 0, 'ascii'); b.writeUInt32LE(124, 4); b.writeUInt32LE(0x1 | 0x2 | 0x4 | 0x1000 | 0x20000 | 0x80000, 8);
  b.writeUInt32LE(h, 12); b.writeUInt32LE(w, 16); b.writeUInt32LE(size0, 20); b.writeUInt32LE(0, 24); b.writeUInt32LE(mips, 28);
  b.writeUInt32LE(32, 76); b.writeUInt32LE(0x4, 80); b.write('DX10', 84, 'ascii');
  b.writeUInt32LE(0x1000 | 0x400000 | 0x8, 108);
  b.writeUInt32LE(DXGI[fmt], 128); b.writeUInt32LE(3, 132); b.writeUInt32LE(0, 136); b.writeUInt32LE(1, 140); b.writeUInt32LE(0, 144);
  return b;
}
function encodeDds(img, N, fmt, isNormal) {
  let src = img;
  if (fmt === 'BC5') { /* B and A unused by BC5 */ }
  const levels = mipChain(src, N, isNormal);
  const blobs = levels.map((L) => compress(fmt, L));
  const buf = Buffer.concat([ddsHeader(N, N, levels.length, fmt, blobs[0].length), ...blobs.map((x) => Buffer.from(x))]);
  return { buf, levels };
}
/** Parse a DX10 BCn DDS and decode every mip. levels (optional) = float source levels for error stats. */
function verifyDds(name, fmt, d, levels) {
  const h = d.readUInt32LE(12), w = d.readUInt32LE(16), mips = d.readUInt32LE(28), dx = d.readUInt32LE(128);
  let off = 148; const errs = [], decoded = [];
  const ch = { BC1: [0, 1, 2], BC3: [0, 1, 2, 3], BC5: [0, 1] }[fmt];
  for (let i = 0; i < mips; i++) {
    const lw = Math.max(1, w >> i), lh = Math.max(1, h >> i);
    if (off >= d.length) { errs.push([999, 999]); break; }
    const { img, size } = decompress(fmt, d, off, lw, lh); off += size; decoded.push({ w: lw, h: lh, img });
    if (levels && levels[i]) {
      let mx = 0, sum = 0, n = 0;
      for (let p = 0; p < lw * lh; p++) {
        const refA = Math.round(levels[i].d[p * 4 + 3]);
        const useRgb = !(fmt === 'BC3' && i === 0 && refA < 128);
        for (const k of ch) {
          if (k < 3 && !useRgb) continue;
          const e = Math.abs(img[p * 4 + k] - Math.max(0, Math.min(255, Math.round(levels[i].d[p * 4 + k])))); mx = Math.max(mx, e); sum += e; n++;
        }
      }
      errs.push([mx, n ? Math.round((sum / n) * 100) / 100 : 0]);
    }
  }
  const res = { name, fmt, dxgi: dx, w, h, mips, bytes: d.length, endOk: off === d.length, fullChain: mips === Math.floor(Math.log2(Math.max(w, h))) + 1, errs, decoded };
  if (fmt === 'BC3' && levels) {
    let am = 0; for (let p = 0; p < w * h; p++) am = Math.max(am, Math.abs(decoded[0].img[p * 4 + 3] - Math.round(levels[0].d[p * 4 + 3]))); res.alphaMaxErr = am;
  }
  return res;
}
function verifyLine(v) {
  const e0 = v.errs[0] || [0, 0];
  return `${v.name}.dds ${v.fmt} DXGI=${v.dxgi} ${v.w}x${v.h} mips=${v.mips} bytes=${v.bytes} end_ok=${v.endOk ? 'True' : 'False'} | L0 max/mean err=(${e0[0]}, ${e0[1]}) | worst mip max=${Math.max(...v.errs.map((e) => e[0]))}${v.alphaMaxErr != null ? ` | L0 alpha max err=${v.alphaMaxErr}` : ''}`;
}

/** Alpha-cut stats on decoded BC3 albedo: per cell coverage at the 0.5 cut, dark fringe texels, mip coverage retention. */
function alphaCutStats(albedoV, cols, ycols = cols) {
  const L0 = albedoV.decoded[0], N = L0.w, cells = [];
  let darkFringe = 0;
  for (let r = 0; r + 1 < ycols.length; r++) for (let c = 0; c + 1 < cols.length; c++) {
    let pass = 0, lumSum = 0;
    const xs = cols[c], xe = cols[c + 1], ys = ycols[r], ye = ycols[r + 1];
    const lum = (q) => 0.2126 * L0.img[q] + 0.7152 * L0.img[q + 1] + 0.0722 * L0.img[q + 2];
    for (let y = ys; y < ye; y++) for (let x = xs; x < xe; x++) { const q = (y * N + x) * 4; if (L0.img[q + 3] >= 128) { pass++; lumSum += lum(q); } }
    const mean = pass ? lumSum / pass : 0;
    for (let y = ys; y < ye; y++) for (let x = xs; x < xe; x++) {
      const q = (y * N + x) * 4; if (L0.img[q + 3] < 128) continue;
      // texel at the cut edge (a transparent 4-neighbour) much darker than the cell's visible mean
      const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => { const X = x + dx, Y = y + dy; return X >= 0 && Y >= 0 && X < N && Y < N && L0.img[(Y * N + X) * 4 + 3] < 128; });
      if (edge && lum(q) < 0.4 * mean) darkFringe++;
    }
    cells.push({ r, c, pass, pct: Math.round((pass / ((xe - xs) * (ye - ys))) * 1000) / 10 });
  }
  const cov = albedoV.decoded.slice(0, 6).map((m) => { let p = 0; for (let i = 0; i < m.w * m.h; i++) if (m.img[i * 4 + 3] >= 128) p++; return Math.round((p / (m.w * m.h)) * 1000) / 10; });
  return { cells, cellsPassing: cells.filter((c) => c.pass > 0).length, darkFringe, mipCoverage: cov };
}

function encodeTga(rgba, N, bpp) {
  const ch = bpp / 8, out = Buffer.alloc(18 + N * N * ch);
  out[2] = 2; out.writeUInt16LE(N, 12); out.writeUInt16LE(N, 14); out[16] = bpp; out[17] = (bpp === 32 ? 8 : 0) | 0x20; // top-left origin
  let o = 18;
  for (let i = 0; i < N * N; i++) { out[o++] = rgba[i * 4 + 2]; out[o++] = rgba[i * 4 + 1]; out[o++] = rgba[i * 4]; if (ch === 4) out[o++] = rgba[i * 4 + 3]; }
  return out;
}

function grassLua(P, name, opts = {}) {
  const fmt = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(Math.round(v * 1000) / 1000));
  const head = opts.slot
    ? `-- Grass for ${name} "${P.label}". Replaces the existing slot ${name} (same name, same folder; no new grass type, no cross-folder links).${P.elevation ? ` Elevation ${P.elevation}: density ${fmt(P.density)} -> ${fmt(effectiveDensity(P))}.` : ''}`
    : `-- Grass for ${name} "${P.label}" (grass layer). Standalone test patch, not yet wired into a .tmat.`;
  return `${head}
-- Textures procedurally generated by Timberline Studio (Foliage > Grass layer, seed ${P.seed}). ${P.layout === 'grid' ? `${W_DEFAULT}x${W_DEFAULT} legacy 3x3 atlas` : `${P.sheetSize === 2048 ? 2048 : STRIP_DEFAULT}px square strip sheet: each card draws the whole texture, tufts rooted on the top edge (TF3 orientation), normal green inverted`}.
function data()
return {
\tcolorTexture = "tex/${name}_albedo_opacity.dds",
\tmetalGlossAoTexture = "tex/${name}_metal_gloss_ao.dds",
\tnormalTexture = "tex/${name}_normal.dds",
\ttranslucencyTexture = "tex/${name}_translucency.dds",

\twidth = ${fmt(P.width)},
\theight = ${fmt(P.height)},
\tdensity = ${fmt(effectiveDensity(P))}, -- stems per square metre (0 to 16)
\tlodDistance = ${fmt(P.lodDistance)},

\tassets = { },
}
end
`;
}

/** Full build: maps + DDS + verify. withDds=false for a quick preview build. */
function build(params, { withDds = true } = {}) {
  const t0 = Date.now();
  const B = buildMaps(params);
  const N = B.size;
  // Game files (DDS + TGA) use the TF3 orientation; B.maps stays upright for the preview.
  const gameMaps = tf3Orient(B.maps, N);
  const tf3 = { flipped: true, normalGreenInverted: true, ...tf3RootCheck(gameMaps.albedo_opacity, N) };
  const dds = {}, verify = [];
  if (withDds) {
    for (const [name, fmt] of JOBS) {
      const { buf, levels } = encodeDds(gameMaps[name], N, fmt, name === 'normal');
      dds[name] = buf;
      verify.push(verifyDds(name, fmt, buf, levels));
    }
  }
  const albedoV = verify.find((v) => v.name === 'albedo_opacity');
  const cut = albedoV ? alphaCutStats(albedoV, B.xcols, B.ycols) : null;
  const cellsNeeded = (B.xcols.length - 1) * (B.ycols.length - 1);
  const checks = {
    bleed: { ok: B.bleed.crossCell === 0, texels: B.bleed.bleedTexels, crossCell: B.bleed.crossCell, darkFringe: cut ? cut.darkFringe : null },
    alphaCut: cut ? { ok: cut.cellsPassing === cellsNeeded && cut.darkFringe === 0, cellsPassing: cut.cellsPassing, cellsNeeded, cells: cut.cells, mipCoverage: cut.mipCoverage } : null,
    dds: withDds ? { ok: verify.every((v) => v.endOk && v.fullChain), files: verify.map((v) => ({ name: v.name, fmt: v.fmt, mips: v.mips, fullChain: v.fullChain, bytes: v.bytes, endOk: v.endOk, l0: v.errs[0], worst: Math.max(...v.errs.map((e) => e[0])), alphaMaxErr: v.alphaMaxErr ?? null })), lines: verify.map(verifyLine) } : null,
    groundLine: B.groundLine,
    tf3,
    rootBand: B.layout === 'strip' ? { ok: tf3.rootBandPct <= ROOT_BAND_MAX, pct: tf3.rootBandPct, max: ROOT_BAND_MAX } : null,
    layout: B.layout,
    size: N,
    ms: Date.now() - t0,
  };
  return { ...B, gameMaps, dds, checks };
}

module.exports = { compress, decompress, mipChain, ROOT_BAND_MAX, tf3Orient, tf3RootCheck, STRIP_DEFAULT, STRIP_FILL, encodeDds, ELEVATION_MULT, effectiveDensity, groundLineStats, PRESETS, allPresets, setExtraPresets, KIND_DEFAULTS, ROWS, JOBS, build, buildMaps, encodeTga, grassLua, verifyDds, verifyLine, alphaCutStats, normParams };
