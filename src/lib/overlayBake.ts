/**
 * In-app overlay bake: composite the per-asset overlay stack + Look into the
 * export pack's {id}_alb/nrm/mga.tga. Clean Blender maps are kept in
 * library/{asset}/_clean_maps/ (main process, outside the pack) so overlays can be turned off again.
 *
 * Masks are evaluated per texel in the same world space as the viewport
 * (LOD0 FBX parsed with FBXLoader, ground at y = 0), using the JS mirror
 * of the shader maths in overlays.ts.
 */
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { outcropDir } from './proxyRock';
import { decodeImage, type Rgba } from './textureSetTools';
import {
  OVERLAY_EFFECT,
  lookApplyJs,
  ovMask,
  stackIsNeutral,
  glossRange,
  type OverlayLayer,
  type OverlayStack,
} from './overlays';
import { normalizeMapping } from './triplanar';

type Api = NonNullable<typeof window.rockStudio>;

const s2l = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const l2s = (c: number) => {
  c = Math.min(1, Math.max(0, c));
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
};
const LUT = new Float32Array(256).map((_, i) => s2l(i / 255));

/** Bilinear repeat sample of a top-down image at GL uv (v=0 = bottom). Returns 0..255 RGB. */
function sampleUv(img: Rgba, u: number, v: number, out: number[]) {
  const W = img.width, H = img.height;
  const x = (u - Math.floor(u)) * W - 0.5;
  const y = (1 - (v - Math.floor(v))) * H - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const xa = ((x0 % W) + W) % W, xb = (xa + 1) % W;
  const ya = ((y0 % H) + H) % H, yb = (ya + 1) % H;
  const d = img.data;
  for (let c = 0; c < 3; c++) {
    const a = d[(ya * W + xa) * 4 + c], b = d[(ya * W + xb) * 4 + c];
    const e = d[(yb * W + xa) * 4 + c], f = d[(yb * W + xb) * 4 + c];
    out[c] = (a + (b - a) * fx) * (1 - fy) + (e + (f - e) * fx) * fy;
  }
}

/** Triplanar sample (same projections as triplanar.ts). Returns linear RGB. */
function sampleTri(
  img: Rgba,
  p: number[],
  n: number[],
  scale: number,
  rot: number,
  blend: number,
  out: number[],
) {
  let wx = Math.pow(Math.abs(n[0]), blend), wy = Math.pow(Math.abs(n[1]), blend), wz = Math.pow(Math.abs(n[2]), blend);
  const sum = Math.max(wx + wy + wz, 1e-5);
  wx /= sum; wy /= sum; wz /= sum;
  const c = Math.cos(rot), s = Math.sin(rot);
  const tmp = [0, 0, 0];
  out[0] = out[1] = out[2] = 0;
  const proj: [number, number, number][] = [
    [p[2] * scale, p[1] * scale, wx],
    [p[0] * scale, p[2] * scale, wy],
    [p[0] * scale, p[1] * scale, wz],
  ];
  for (const [a, b, w] of proj) {
    if (w < 1e-4) continue;
    sampleUv(img, c * a + s * b, -s * a + c * b, tmp);
    for (let k = 0; k < 3; k++) out[k] += LUT[Math.round(tmp[k])] * w;
  }
}

/** Triplanar sample of data (non-colour) maps, same projections; returns raw 0..255. */
function sampleTriRaw(img: Rgba, p: number[], n: number[], scale: number, rot: number, blend: number, out: number[]) {
  let wx = Math.pow(Math.abs(n[0]), blend), wy = Math.pow(Math.abs(n[1]), blend), wz = Math.pow(Math.abs(n[2]), blend);
  const sum = Math.max(wx + wy + wz, 1e-5);
  wx /= sum; wy /= sum; wz /= sum;
  const c = Math.cos(rot), s = Math.sin(rot);
  const tmp = [0, 0, 0];
  out[0] = out[1] = out[2] = 0;
  const proj: [number, number, number][] = [
    [p[2] * scale, p[1] * scale, wx],
    [p[0] * scale, p[2] * scale, wy],
    [p[0] * scale, p[1] * scale, wz],
  ];
  for (const [a, b, w] of proj) {
    if (w < 1e-4) continue;
    sampleUv(img, c * a + s * b, -s * a + c * b, tmp);
    for (let k = 0; k < 3; k++) out[k] += tmp[k] * w;
  }
}

/** Whiteout-blended triplanar normal in world space (CPU copy of the viewport shader in triplanar.ts). */
function sampleTriNormal(img: Rgba, p: number[], n: number[], scale: number, rot: number, blend: number, out: number[]) {
  let wx = Math.pow(Math.abs(n[0]), blend), wy = Math.pow(Math.abs(n[1]), blend), wz = Math.pow(Math.abs(n[2]), blend);
  const sum = Math.max(wx + wy + wz, 1e-5);
  wx /= sum; wy /= sum; wz /= sum;
  const c = Math.cos(rot), s = Math.sin(rot);
  const t = [0, 0, 0];
  const samp = (a: number, b: number) => {
    sampleUv(img, c * a + s * b, -s * a + c * b, t);
    const x = t[0] / 127.5 - 1, y = t[1] / 127.5 - 1, z = t[2] / 127.5 - 1;
    return [c * x - s * y, s * x + c * y, z]; // undo UV rotation (ir)
  };
  const X = samp(p[2] * scale, p[1] * scale);
  const Y = samp(p[0] * scale, p[2] * scale);
  const Z = samp(p[0] * scale, p[1] * scale);
  const tx = [X[0] + n[2], X[1] + n[1], Math.abs(X[2]) * n[0]];
  const ty = [Y[0] + n[0], Y[1] + n[2], Math.abs(Y[2]) * n[1]];
  const tz = [Z[0] + n[0], Z[1] + n[1], Math.abs(Z[2]) * n[2]];
  // tx.zyx * wx + ty.xzy * wy + tz.xyz * wz
  out[0] = tx[2] * wx + ty[0] * wy + tz[0] * wz;
  out[1] = tx[1] * wx + ty[2] * wy + tz[1] * wz;
  out[2] = tx[0] * wx + ty[1] * wy + tz[2] * wz;
  const l = Math.hypot(out[0], out[1], out[2]) || 1;
  out[0] /= l; out[1] /= l; out[2] /= l;
}

function linColor(hex: string): [number, number, number] {
  const c = new THREE.Color(hex); // sRGB hex → linear working space
  return [c.r, c.g, c.b];
}

export function encodeTga(img: Rgba, bpp: 24 | 32): Uint8Array {
  const W = img.width, H = img.height, ch = bpp / 8;
  const out = new Uint8Array(18 + W * H * ch);
  out[2] = 2;
  out[12] = W & 255; out[13] = W >> 8;
  out[14] = H & 255; out[15] = H >> 8;
  out[16] = bpp;
  out[17] = bpp === 32 ? 8 : 0; // bottom-left origin
  // Bake buffers are top-down UV space (row 0 = v 1, same as rasterize()). The header
  // says bottom-left origin, so rows MUST be written bottom-up (TF3 / Blender / PIL
  // read it that way). The old 'identity with decodeImage' write stored rows top-down
  // and V-flipped every exported map against the LOD0 UVs — so write rows in the same order to make
  // decode → encode an identity (verified against a Blender pack).
  let o = 18;
  for (let y = H - 1; y >= 0; y--) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      out[o++] = img.data[i + 2];
      out[o++] = img.data[i + 1];
      out[o++] = img.data[i];
      if (ch === 4) out[o++] = img.data[i + 3];
    }
  }
  return out;
}

async function tgaBpp(api: Api, p: string): Promise<24 | 32> {
  const raw = await api.readBinary(p);
  const u8 = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
  return u8[16] === 32 ? 32 : 24;
}

type Raster = { W: number; H: number; pos: Float32Array; nrm: Float32Array; tan: Float32Array; bit: Float32Array; filled: Uint8Array };

/** Edge padding (px) baked into UV gutters around every island. */
export const BAKE_PAD_PX = 8;

export function rasterize(group: THREE.Object3D, W: number, H: number, pad = BAKE_PAD_PX): Raster {
  const pos = new Float32Array(W * H * 3);
  const nrm = new Float32Array(W * H * 3);
  // World-space tangent (dP/du) and bitangent (dP/dv, GL v up) of the LOD0 UVs, per triangle.
  const tan = new Float32Array(W * H * 3);
  const bit = new Float32Array(W * H * 3);
  const T = new THREE.Vector3(), Bt = new THREE.Vector3();
  const filled = new Uint8Array(W * H);
  group.updateMatrixWorld(true);
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const nn = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry as THREE.BufferGeometry;
    const P = g.getAttribute('position');
    const N = g.getAttribute('normal');
    const U = g.getAttribute('uv');
    if (!P || !U) return;
    const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    const idx = g.index;
    const triCount = (idx ? idx.count : P.count) / 3;
    for (let t = 0; t < triCount; t++) {
      const ia = [0, 1, 2].map((k) => (idx ? idx.getX(t * 3 + k) : t * 3 + k));
      const px: number[] = [], py: number[] = [];
      for (let k = 0; k < 3; k++) {
        v[k].fromBufferAttribute(P, ia[k]).applyMatrix4(mesh.matrixWorld);
        if (N) nn[k].fromBufferAttribute(N, ia[k]).applyMatrix3(nm).normalize();
        px.push(U.getX(ia[k]) * W - 0.5);
        py.push((1 - U.getY(ia[k])) * H - 0.5);
      }
      if (!N) {
        const fn = new THREE.Vector3().subVectors(v[1], v[0]).cross(new THREE.Vector3().subVectors(v[2], v[0])).normalize();
        nn[0].copy(fn); nn[1].copy(fn); nn[2].copy(fn);
      }
      {
        const e1 = new THREE.Vector3().subVectors(v[1], v[0]), e2 = new THREE.Vector3().subVectors(v[2], v[0]);
        const du1 = U.getX(ia[1]) - U.getX(ia[0]), dv1 = U.getY(ia[1]) - U.getY(ia[0]);
        const du2 = U.getX(ia[2]) - U.getX(ia[0]), dv2 = U.getY(ia[2]) - U.getY(ia[0]);
        const r = du1 * dv2 - du2 * dv1;
        const ir = Math.abs(r) < 1e-12 ? 0 : 1 / r;
        T.copy(e1).multiplyScalar(dv2).addScaledVector(e2, -dv1).multiplyScalar(ir);
        Bt.copy(e2).multiplyScalar(du1).addScaledVector(e1, -du2).multiplyScalar(ir);
      }
      const area = (px[1] - px[0]) * (py[2] - py[0]) - (px[2] - px[0]) * (py[1] - py[0]);
      if (Math.abs(area) < 1e-9) continue;
      const x0 = Math.max(0, Math.floor(Math.min(...px))), x1 = Math.min(W - 1, Math.ceil(Math.max(...px)));
      const y0 = Math.max(0, Math.floor(Math.min(...py))), y1 = Math.min(H - 1, Math.ceil(Math.max(...py)));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const w0 = ((px[1] - x) * (py[2] - y) - (px[2] - x) * (py[1] - y)) / area;
          const w1 = ((px[2] - x) * (py[0] - y) - (px[0] - x) * (py[2] - y)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
          const i = y * W + x;
          for (let c = 0; c < 3; c++) {
            const ax = c === 0 ? 'x' : c === 1 ? 'y' : 'z';
            pos[i * 3 + c] = v[0][ax] * w0 + v[1][ax] * w1 + v[2][ax] * w2;
            nrm[i * 3 + c] = nn[0][ax] * w0 + nn[1][ax] * w1 + nn[2][ax] * w2;
            tan[i * 3 + c] = T[ax];
            bit[i * 3 + c] = Bt[ax];
          }
          filled[i] = 2;
        }
      }
    }
  });
  // Dilate `pad` px (>= 8) into UV gutters so mips/seams never pick up unbaked texels.
  for (let pass = 0; pass < Math.max(8, pad); pass++) {
    const snap = filled.slice();
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (snap[i]) continue;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const j = yy * W + xx;
          if (!snap[j]) continue;
          pos.copyWithin(i * 3, j * 3, j * 3 + 3);
          nrm.copyWithin(i * 3, j * 3, j * 3 + 3);
          tan.copyWithin(i * 3, j * 3, j * 3 + 3);
          bit.copyWithin(i * 3, j * 3, j * 3 + 3);
          filled[i] = 1;
          break;
        }
      }
  }
  return { W, H, pos, nrm, tan, bit, filled };
}

export type BakeResult = { ok: boolean; message: string; written: string[] };

/**
 * Fill every texel outside the baked area (keep[i] = 0) with the RGB of its nearest baked texel
 * (multi-source BFS). Stops the UV gutters beyond BAKE_PAD_PX staying black from the clean
 * Blender map once a custom set / overlays replaced the island colours (black-gutter seams in mips).
 */
export function bleedGutters(img: Rgba, keep: Uint8Array) {
  const W = img.width, H = img.height, n = W * H, d = img.data;
  const q = new Int32Array(n), src = new Int32Array(n).fill(-1);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) if (keep[i]) { src[i] = i; q[tail++] = i; }
  if (!tail) return;
  while (head < tail) {
    const i = q[head++], x = i % W, y = (i - x) / W;
    const nb = [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1];
    for (const j of nb) {
      if (j < 0 || src[j] >= 0) continue;
      const s = (src[j] = src[i]) * 4;
      d[j * 4] = d[s]; d[j * 4 + 1] = d[s + 1]; d[j * 4 + 2] = d[s + 2];
      q[tail++] = j;
    }
  }
}

/** Near-black albedo texel (any channel < 16/255 counts as lit). */
const NEAR_BLACK = 16;
/** Max fraction of in-island (LOD0 export UV) texels allowed to be near-black. */
export const MAX_ISLAND_BLACK = 0.03;

export function flipRowsInPlace(img: Rgba) {
  const row = img.width * 4, tmp = new Uint8Array(row);
  for (let y = 0; y < img.height >> 1; y++) {
    const a = y * row, b = (img.height - 1 - y) * row;
    tmp.set(img.data.subarray(a, a + row));
    img.data.copyWithin(a, b, b + row);
    img.data.set(tmp, b);
  }
}

/**
 * Fraction of texels inside the LOD0 UV islands (filled === 2, no gutter) that are near-black.
 * Black outside the islands is normal and ignored. `flipV` tests the image upside down.
 */
export function islandBlackFraction(img: Rgba, filled: Uint8Array, flipV = false): number {
  const W = img.width, H = img.height, d = img.data;
  let n = 0, b = 0;
  for (let y = 0; y < H; y++) {
    const sy = flipV ? H - 1 - y : y;
    for (let x = 0; x < W; x++) {
      if (filled[y * W + x] !== 2) continue;
      n++;
      const i = (sy * W + x) * 4;
      if (d[i] < NEAR_BLACK && d[i + 1] < NEAR_BLACK && d[i + 2] < NEAR_BLACK) b++;
    }
  }
  return n ? b / n : 1;
}

/** Post-bake guard: throws (export fails, nothing written) if the albedo would render black on the mesh. */
export function checkBakedAlbedo(out: Rgba, clean: Rgba | null, filled: Uint8Array, label = 'albedo') {
  const W = out.width, H = out.height;
  let n = 0, newBlack = 0;
  for (let i = 0; i < W * H; i++) {
    if (filled[i] !== 2) continue;
    n++;
    const o = i * 4;
    const ob = out.data[o] < NEAR_BLACK && out.data[o + 1] < NEAR_BLACK && out.data[o + 2] < NEAR_BLACK;
    const cb = clean ? clean.data[o] < NEAR_BLACK && clean.data[o + 1] < NEAR_BLACK && clean.data[o + 2] < NEAR_BLACK : false;
    if (ob && !cb) newBlack++;
  }
  const frac = islandBlackFraction(out, filled);
  const fresh = n ? newBlack / n : 1;
  if (frac > MAX_ISLAND_BLACK || fresh > MAX_ISLAND_BLACK)
    throw new Error(
      `Export blocked: baked ${label} is ${(frac * 100).toFixed(1)}% near-black inside the LOD0 UV islands ` +
        `(${(fresh * 100).toFixed(1)}% black where the clean map is not; limit ${MAX_ISLAND_BLACK * 100}%). ` +
        'The texture does not line up with the exported FBX UVs - pack maps left unchanged.',
    );
  return { islandBlack: frac, newBlack: fresh, islandTexels: n };
}

export type MgaStats = {
  metal_mean: number;
  gloss_mean: number;
  gloss_max: number;
  /** max over the whole map, incl. texels outside the UV islands */
  gloss_max_all: number;
  gloss_min_target: number;
  gloss_max_target: number;
  ao_mean: number;
  rough_mean: number;
  mga_check: string;
};

/** Pack MGA stats over rock texels (UV-covered, not gutters). */
export function mgaStats(mga: Rgba, filled: Uint8Array, gloss: { min: number; max: number }): MgaStats {
  let n = 0, r = 0, g = 0, b = 0, gm = 0;
  for (let i = 0; i < filled.length; i++) {
    if (filled[i] !== 2) continue;
    n++;
    r += mga.data[i * 4];
    const gv = mga.data[i * 4 + 1];
    g += gv;
    if (gv > gm) gm = gv;
    b += mga.data[i * 4 + 2];
  }
  let ga = 0;
  for (let q = 1; q < mga.data.length; q += 4) if (mga.data[q] > ga) ga = mga.data[q];
  const k = n ? 1 / (n * 255) : 0;
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  return {
    metal_mean: r4(r * k),
    gloss_mean: r4(g * k),
    gloss_max: r4(gm / 255),
    gloss_max_all: r4(ga / 255),
    gloss_min_target: r4(gloss.min),
    gloss_max_target: r4(gloss.max),
    ao_mean: r4(b * k),
    rough_mean: r4(1 - g * k),
    mga_check: `gloss remapped ${gloss.max <= 0.2 ? 'dry-rock' : gloss.max <= 0.45 ? 'damp' : 'wet'} (${r4(gloss.min)}..${r4(gloss.max)})`,
  };
}

export async function bakeOverlaysIntoPack(opts: {
  api: Api;
  collectionDir: string;
  assetName: string;
  stack: OverlayStack;
  seed: number;
  /** setId → albedo path */
  texPaths: Record<string, string>;
  onProgress?: (msg: string) => void;
}): Promise<BakeResult> {
  const { api, collectionDir, assetName, stack, seed, texPaths, onProgress } = opts;
  const overlaysOn = Boolean(stack.bake) && !stackIsNeutral(stack);
  // No early-out: the MGA gloss remap (dry rock by default) must run on every export,
  // even with no overlays / look / custom maps. Clean maps stay in library/_clean_maps.
  const gloss = glossRange(stack.look);
  onProgress?.('Overlay bake: loading LOD0…');
  const info = await api.prepareOverlayBake({ collectionDir, assetName });
  const raw = await api.readBinary(info.lod0);
  const u8 = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
  const group = new FBXLoader().parse(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer, '');
  const box = new THREE.Box3().setFromObject(group);
  const d = outcropDir(seed);
  const ctx = { minY: box.min.y, maxY: box.max.y, uphill: [-d.x, -d.y] as [number, number] };

  const alb = info.originals.alb ? await decodeImage(api, info.originals.alb) : null;
  if (!alb) throw new Error('Pack albedo TGA missing — Export first');
  const nrm = info.originals.nrm ? await decodeImage(api, info.originals.nrm) : null;
  const mga = info.originals.mga ? await decodeImage(api, info.originals.mga) : null;
  const W = alb.width, H = alb.height;
  const custom = info.overrides.alb ? await decodeImage(api, info.overrides.alb) : null;
  const customNrm = info.overrides.nrm ? await decodeImage(api, info.overrides.nrm) : null;
  const customMga = info.overrides.mga ? await decodeImage(api, info.overrides.mga) : null;
  const mapping = normalizeMapping(info.mapping);

  const layers: { L: OverlayLayer; img: Rgba | null; tint: [number, number, number]; fx: { rough: number; flat: number } }[] = [];
  for (const L of overlaysOn ? stack.layers.filter((l) => l.enabled).slice(0, 4) : []) {
    const p = L.setId ? texPaths[L.setId] : undefined;
    const img = p ? await decodeImage(api, p) : null;
    layers.push({ L, img, tint: linColor(L.tint), fx: OVERLAY_EFFECT[L.type] });
  }
  const lookTint = linColor(stack.look.tint);

  onProgress?.(`Overlay bake: rasterizing ${W}×${H} UVs…`);
  const R = rasterize(group, W, H);
  group.traverse((o) => (o as THREE.Mesh).geometry?.dispose?.());

  // Put the clean Blender maps into the raster's UV space. Rock_GN_Proof's tga_io writes
  // rows V-flipped relative to the FBX UVs; pick the orientation whose albedo covers the
  // LOD0 islands, and refuse to bake if neither does (wrong mesh / UV set).
  const bAs = islandBlackFraction(alb, R.filled), bFlip = islandBlackFraction(alb, R.filled, true);
  const flipClean = bFlip < bAs;
  if (flipClean) for (const im of [alb, nrm, mga]) if (im) flipRowsInPlace(im);
  const cleanIslandBlack = Math.min(bAs, bFlip);
  if (cleanIslandBlack > MAX_ISLAND_BLACK)
    throw new Error(
      `Export blocked: clean albedo does not match the LOD0 FBX UV islands (${(cleanIslandBlack * 100).toFixed(1)}% ` +
        'of island texels black in either orientation) - re-export from Blender.',
    );
  const cleanAlb: Rgba = { width: W, height: H, data: new Uint8Array(alb.data) };
  // Nothing to bake into albedo/normal: copy the clean maps through (only the MGA gloss remap applies).
  const passThrough = !overlaysOn && !custom && !customNrm && !customMga;

  const scaleMga = mga && (mga.width !== W || mga.height !== H) ? null : mga;
  const scaleNrm = nrm && (nrm.width !== W || nrm.height !== H) ? null : nrm;
  const col = [0, 0, 0], oc = [0, 0, 0], p = [0, 0, 0], n = [0, 0, 0], wn = [0, 0, 0], mg = [0, 0, 0];
  const triOn = mapping.mode === 'triplanar';
  const rotR = (mapping.rotation * Math.PI) / 180;
  for (let y = 0; y < H; y++) {
    if (y % 64 === 0) {
      onProgress?.(`Overlay bake: ${Math.round((y / H) * 100)}%`);
      await new Promise((r) => setTimeout(r, 0));
    }
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!R.filled[i]) continue;
      p[0] = R.pos[i * 3]; p[1] = R.pos[i * 3 + 1]; p[2] = R.pos[i * 3 + 2];
      n[0] = R.nrm[i * 3]; n[1] = R.nrm[i * 3 + 1]; n[2] = R.nrm[i * 3 + 2];
      const nl = Math.hypot(n[0], n[1], n[2]) || 1;
      n[0] /= nl; n[1] /= nl; n[2] /= nl;
      // Base albedo: custom set (as the viewport shows it) or the Blender bake
      if (custom && mapping.mode === 'triplanar') {
        sampleTri(custom, p, n, mapping.scale, (mapping.rotation * Math.PI) / 180, mapping.blend, col);
      } else if (custom) {
        sampleUv(custom, (x + 0.5) / W, 1 - (y + 0.5) / H, oc);
        for (let k = 0; k < 3; k++) col[k] = LUT[Math.round(oc[k])];
      } else {
        for (let k = 0; k < 3; k++) col[k] = LUT[alb.data[i * 4 + k]];
      }
      // Custom normal → tangent space of the LOD0 UVs (OpenGL Y+, as Blender bakes)
      if (customNrm && scaleNrm) {
        if (triOn) {
          sampleTriNormal(customNrm, p, n, mapping.scale, rotR, mapping.blend, wn);
          const T = [R.tan[i * 3], R.tan[i * 3 + 1], R.tan[i * 3 + 2]];
          const Bv = [R.bit[i * 3], R.bit[i * 3 + 1], R.bit[i * 3 + 2]];
          const tn = T[0] * n[0] + T[1] * n[1] + T[2] * n[2];
          for (let k = 0; k < 3; k++) T[k] -= n[k] * tn;
          const tl = Math.hypot(T[0], T[1], T[2]);
          let tx = 0, ty = 0, tz = 1;
          if (tl > 1e-8) {
            for (let k = 0; k < 3; k++) T[k] /= tl;
            const C = [n[1] * T[2] - n[2] * T[1], n[2] * T[0] - n[0] * T[2], n[0] * T[1] - n[1] * T[0]];
            const sg = C[0] * Bv[0] + C[1] * Bv[1] + C[2] * Bv[2] < 0 ? -1 : 1;
            tx = wn[0] * T[0] + wn[1] * T[1] + wn[2] * T[2];
            ty = sg * (wn[0] * C[0] + wn[1] * C[1] + wn[2] * C[2]);
            tz = Math.max(0, wn[0] * n[0] + wn[1] * n[1] + wn[2] * n[2]);
          }
          const l = Math.hypot(tx, ty, tz) || 1;
          scaleNrm.data[i * 4] = Math.round((tx / l + 1) * 127.5);
          scaleNrm.data[i * 4 + 1] = Math.round((ty / l + 1) * 127.5);
          scaleNrm.data[i * 4 + 2] = Math.round((tz / l + 1) * 127.5);
        } else {
          sampleUv(customNrm, (x + 0.5) / W, 1 - (y + 0.5) / H, oc);
          for (let k = 0; k < 3; k++) scaleNrm.data[i * 4 + k] = Math.round(oc[k]);
        }
      }
      // Custom MGA: R metal + G gloss (1-roughness) from the set; B keeps Blender's AO
      if (customMga && scaleMga) {
        if (triOn) sampleTriRaw(customMga, p, n, mapping.scale, rotR, mapping.blend, mg);
        else sampleUv(customMga, (x + 0.5) / W, 1 - (y + 0.5) / H, mg);
        scaleMga.data[i * 4] = 0; // TF3 rocks: metal is always 0 (guards a set with a metal/patina map)
        scaleMga.data[i * 4 + 1] = Math.round(mg[1]);
      }
      // Gloss remap from the clean gloss (= 1 - roughness): dry rock ≈ 0.04..0.18
      if (scaleMga) {
        const gIn = scaleMga.data[i * 4 + 1] / 255;
        scaleMga.data[i * 4 + 1] = Math.round((gloss.min + (gloss.max - gloss.min) * gIn) * 255);
      }
      if (overlaysOn) lookApplyJs(col, stack.look, lookTint);
      let rA = 1, rB = 0, flat = 0;
      for (const ly of layers) {
        const m = ovMask(ly.L, p, n, ctx);
        if (m <= 0) continue;
        if (ly.img) sampleTri(ly.img, [p[0] * ly.L.texScale, p[1] * ly.L.texScale, p[2] * ly.L.texScale], n, 1, 0, 4, oc);
        else oc[0] = oc[1] = oc[2] = 1;
        for (let k = 0; k < 3; k++) oc[k] *= ly.tint[k];
        if (ly.L.type === 'wet') {
          for (let k = 0; k < 3; k++) col[k] *= 1 + (0.55 + (oc[k] * 0.9 - 0.55) * 0.3 - 1) * m;
        } else {
          for (let k = 0; k < 3; k++) col[k] += (oc[k] - col[k]) * m;
        }
        rA *= 1 - m;
        rB = rB * (1 - m) + ly.fx.rough * m;
        flat = Math.max(flat, m * ly.fx.flat);
      }
      if (!passThrough) for (let k = 0; k < 3; k++) alb.data[i * 4 + k] = Math.round(l2s(col[k]) * 255);
      if (scaleMga && (rA < 1 || rB > 0)) {
        const rough = 1 - scaleMga.data[i * 4 + 1] / 255;
        scaleMga.data[i * 4 + 1] = Math.round((1 - Math.min(1, Math.max(0, rough * rA + rB))) * 255);
      }
      if (scaleNrm && flat > 0) {
        let tx = scaleNrm.data[i * 4] / 127.5 - 1, ty = scaleNrm.data[i * 4 + 1] / 127.5 - 1, tz = scaleNrm.data[i * 4 + 2] / 127.5 - 1;
        tx *= 1 - flat; ty *= 1 - flat; tz = tz + (1 - tz) * flat;
        const l = Math.hypot(tx, ty, tz) || 1;
        scaleNrm.data[i * 4] = Math.round((tx / l + 1) * 127.5);
        scaleNrm.data[i * 4 + 1] = Math.round((ty / l + 1) * 127.5);
        scaleNrm.data[i * 4 + 2] = Math.round((tz / l + 1) * 127.5);
      }
    }
  }
  // TF3 rocks are dielectric: force metal (R) = 0 in the pack MGA.
  // Texels outside the UV islands (+gutter) also get the gloss remap so no 1.0 gloss is left for mips to bleed.
  if (scaleMga)
    for (let q = 0, t = 0; q < scaleMga.data.length; q += 4, t++) {
      scaleMga.data[q] = 0;
      if (!R.filled[t]) scaleMga.data[q + 1] = Math.round((gloss.min + (gloss.max - gloss.min) * (scaleMga.data[q + 1] / 255)) * 255);
    }
  // Gutters beyond the bake pad still hold the clean Blender map (black there). When the albedo / normal
  // came from a custom set or overlays, bleed the baked edge colour outward so no island sits on black.
  // (Pass-through exports keep Blender's maps byte-for-byte, as before.)
  if (!passThrough) bleedGutters(alb, R.filled);
  if (customNrm && scaleNrm) bleedGutters(scaleNrm, R.filled);
  const chk = checkBakedAlbedo(alb, cleanAlb, R.filled);
  onProgress?.('Overlay bake: writing TGAs…');
  const written: string[] = [];
  const write = async (slot: 'alb' | 'nrm' | 'mga', img: Rgba, src: string) => {
    const bytes = encodeTga(img, await tgaBpp(api, src));
    const r = await api.writeOverlayPack({
      collectionDir,
      assetName,
      slot,
      bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    });
    written.push(r.path);
  };
  await write('alb', alb, info.originals.alb!);
  let stats: MgaStats | null = null;
  if (scaleMga && info.originals.mga) {
    await write('mga', scaleMga, info.originals.mga);
    stats = mgaStats(scaleMga, R.filled, gloss);
    await api.writeMgaStats?.({ collectionDir, assetName, stats });
  }
  // Always rewrite the normal so it is stored in the same (correct) row order as alb/mga.
  if (scaleNrm && info.originals.nrm) await write('nrm', scaleNrm, info.originals.nrm);
  return {
    ok: true,
    message:
      `${passThrough ? 'Clean maps passed through' : 'Baked'} ${written.length} pack map(s) (clean maps kept in library/_clean_maps)` +
      ` · island black ${(chk.islandBlack * 100).toFixed(2)}%` + (flipClean ? ' · clean maps V-corrected' : '') +
      (stats ? ` · gloss mean ${stats.gloss_mean.toFixed(3)} max ${stats.gloss_max.toFixed(3)}` : ''),
    written,
  };
}
