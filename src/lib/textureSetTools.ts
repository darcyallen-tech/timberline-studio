import * as THREE from 'three';
import { loadTextureFile, readRgba } from './loadPbrMaps';
import type { SetMapSlot } from '../types/api';

type Api = NonNullable<typeof window.rockStudio>;

export const SET_SLOTS: { slot: SetMapSlot; label: string; optional?: boolean }[] = [
  { slot: 'albedo', label: 'Color (albedo)' },
  { slot: 'normal', label: 'Normal' },
  { slot: 'roughness', label: 'Roughness' },
  { slot: 'ao', label: 'AO', optional: true },
  { slot: 'metal', label: 'Metal', optional: true },
  { slot: 'height', label: 'Height', optional: true },
];

export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'tga', 'webp'];

export type Rgba = { data: Uint8Array; width: number; height: number };

export function baseName(p: string): string {
  return p.split(/[/\\]/).pop() ?? p;
}

/** Filename hints first. Returns null when the name says nothing. */
export function slotFromName(fileName: string): SetMapSlot | null {
  const stem = baseName(fileName).toLowerCase().replace(/\.[^.]+$/, '');
  const has = (re: RegExp) => re.test(stem);
  if (has(/normal|(^|[_\-. ])(nrm|nor|nml|norm)($|[_\-. ])/)) return 'normal';
  if (has(/rough|(^|[_\-. ])rgh($|[_\-. ])/)) return 'roughness';
  if (has(/ambient|occlusion|(^|[_\-. ])ao($|[_\-. ])/)) return 'ao';
  if (has(/metal|(^|[_\-. ])mtl($|[_\-. ])/)) return 'metal';
  if (has(/height|disp|bump|(^|[_\-. ])hgt($|[_\-. ])/)) return 'height';
  if (has(/albedo|base_?colou?r|diffuse|colou?r|(^|[_\-. ])(alb|col|diff|bc)($|[_\-. ])/))
    return 'albedo';
  return null;
}

/** Decode any supported image (TGA included) to RGBA. */
export async function decodeImage(api: Api, filePath: string): Promise<Rgba | null> {
  const tex = await loadTextureFile(api, filePath, THREE.NoColorSpace);
  if (!tex) return null;
  try {
    const rgba = await readRgba(tex);
    if (!rgba) return null;
    // TGA DataTextures are stored bottom-up when flipY is true; flip for 2D use.
    if (tex instanceof THREE.DataTexture && tex.flipY) flipRows(rgba);
    return rgba;
  } finally {
    tex.dispose();
  }
}

function flipRows(img: Rgba) {
  const row = img.width * 4;
  const tmp = new Uint8Array(row);
  for (let y = 0; y < img.height >> 1; y++) {
    const a = y * row;
    const b = (img.height - 1 - y) * row;
    tmp.set(img.data.subarray(a, a + row));
    img.data.copyWithin(a, b, b + row);
    img.data.set(tmp, b);
  }
}

export function rgbaToCanvas(img: Rgba, size?: number): HTMLCanvasElement {
  const src = document.createElement('canvas');
  src.width = img.width;
  src.height = img.height;
  const ctx = src.getContext('2d')!;
  const id = ctx.createImageData(img.width, img.height);
  id.data.set(img.data);
  ctx.putImageData(id, 0, 0);
  if (!size) return src;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const cx = c.getContext('2d')!;
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(src, 0, 0, size, size);
  return c;
}

export function thumbDataUrl(img: Rgba, size = 96): string {
  return rgbaToCanvas(img, size).toDataURL('image/png');
}

function resample(img: Rgba, size: number): Rgba {
  if (img.width === size && img.height === size) return img;
  const c = rgbaToCanvas(img, size);
  const d = c.getContext('2d')!.getImageData(0, 0, size, size);
  return { data: new Uint8Array(d.data.buffer), width: size, height: size };
}

export type ImageStats = {
  meanR: number;
  meanG: number;
  meanB: number;
  /** Mean per-pixel (max − min) channel spread. */
  chroma: number;
  /** Luminance std-dev. */
  std: number;
  median: number;
  /** Mean neighbour gradient / std (high = sharp detail, low = smooth). */
  gradRatio: number;
};

export function imageStats(full: Rgba): ImageStats {
  const img = resample(full, 128);
  const n = img.width * img.height;
  let r = 0, g = 0, b = 0, ch = 0;
  const lum = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const R = img.data[p] / 255, G = img.data[p + 1] / 255, B = img.data[p + 2] / 255;
    r += R; g += G; b += B;
    ch += Math.max(R, G, B) - Math.min(R, G, B);
    lum[i] = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  }
  let mean = 0;
  for (let i = 0; i < n; i++) mean += lum[i];
  mean /= n;
  let v = 0;
  for (let i = 0; i < n; i++) v += (lum[i] - mean) ** 2;
  const std = Math.sqrt(v / n);
  let grad = 0, gc = 0;
  const w = img.width;
  for (let y = 0; y < img.height - 1; y++)
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      grad += Math.abs(lum[i + 1] - lum[i]) + Math.abs(lum[i + w] - lum[i]);
      gc += 2;
    }
  const sorted = Array.from(lum).sort((a, c) => a - c);
  return {
    meanR: r / n,
    meanG: g / n,
    meanB: b / n,
    chroma: ch / n,
    std,
    median: sorted[n >> 1],
    gradRatio: std > 1e-4 ? grad / gc / std : 0,
  };
}

export type DetectResult = {
  assigned: Partial<Record<SetMapSlot, string>>;
  unused: string[];
  /** Human-readable reason per file path. */
  why: Record<string, string>;
};

/**
 * Guess which file is which: filename hints first, then image analysis.
 * Normal = bluish (B high, R/G ≈ 0.5). Colour = real chroma (lowest-contrast
 * one wins when several, i.e. the de-lit albedo over a shaded source photo).
 * Greyscale: constant dark → metal; bright/mostly-white → AO; the smoothest
 * of the rest → height; remaining → roughness.
 */
export async function autoDetect(api: Api, paths: string[]): Promise<DetectResult> {
  const assigned: Partial<Record<SetMapSlot, string>> = {};
  const why: Record<string, string> = {};
  const rest: string[] = [];
  for (const p of paths) {
    const s = slotFromName(p);
    if (s && !assigned[s]) {
      assigned[s] = p;
      why[p] = `name → ${s}`;
    } else rest.push(p);
  }
  const stats: { p: string; s: ImageStats }[] = [];
  for (const p of rest) {
    const img = await decodeImage(api, p);
    if (img) stats.push({ p, s: imageStats(img) });
  }
  const take = (p: string, slot: SetMapSlot, reason: string) => {
    assigned[slot] = p;
    why[p] = reason;
  };
  const left = new Set(stats.map((x) => x.p));
  const fmt = (n: number) => n.toFixed(2);

  // Normal
  const normals = stats
    .filter(({ s }) => s.meanB > 0.65 && Math.abs(s.meanR - 0.5) < 0.15 && Math.abs(s.meanG - 0.5) < 0.15)
    .sort((a, b) => b.s.meanB - a.s.meanB);
  if (!assigned.normal && normals[0]) {
    const { p, s } = normals[0];
    take(p, 'normal', `bluish (B ${fmt(s.meanB)}, R ${fmt(s.meanR)}, G ${fmt(s.meanG)}) → normal`);
    left.delete(p);
  }
  // Colour
  const colours = stats
    .filter(({ p, s }) => left.has(p) && s.chroma > 0.03)
    .sort((a, b) => a.s.std - b.s.std);
  if (!assigned.albedo && colours[0]) {
    const { p, s } = colours[0];
    take(p, 'albedo', `colour (chroma ${fmt(s.chroma)}, lowest contrast ${fmt(s.std)}) → albedo`);
    left.delete(p);
  }
  colours.forEach(({ p, s }) => {
    if (left.has(p)) {
      why[p] = `second colour image (contrast ${fmt(s.std)}, likely shaded source) → unused`;
    }
  });
  // Greyscale
  const greys = stats.filter(({ p, s }) => left.has(p) && s.chroma <= 0.03);
  for (const { p, s } of greys) {
    if (s.std < 0.01) {
      const slot: SetMapSlot = s.median < 0.5 ? 'metal' : 'ao';
      if (!assigned[slot]) {
        take(p, slot, `flat ${fmt(s.median)} → ${slot}`);
        left.delete(p);
      }
    }
  }
  const varied = greys.filter(({ p }) => left.has(p));
  for (const { p, s } of varied) {
    if (!assigned.ao && s.median > 0.85 && varied.length > 2) {
      take(p, 'ao', `mostly white (median ${fmt(s.median)}) → AO`);
      left.delete(p);
    }
  }
  const v2 = varied.filter(({ p }) => left.has(p)).sort((a, b) => a.s.gradRatio - b.s.gradRatio);
  if (v2.length >= 2 && !assigned.height) {
    take(v2[0].p, 'height', `smoothest greyscale (detail ${fmt(v2[0].s.gradRatio)}) → height`);
    left.delete(v2[0].p);
    v2.shift();
  }
  if (v2.length && !assigned.roughness) {
    const x = v2[v2.length - 1];
    take(x.p, 'roughness', `greyscale with sharp detail (${fmt(x.s.gradRatio)}) → roughness`);
    left.delete(x.p);
  }
  for (const p of left) if (!why[p]) why[p] = 'unassigned';
  const unused = paths.filter((p) => !Object.values(assigned).includes(p));
  return { assigned, unused, why };
}

export type Generated = Partial<Record<SetMapSlot, Rgba>>;

/** A picked file wins over a generated map for the same slot. */
async function getImg(
  api: Api,
  files: Partial<Record<SetMapSlot, string>>,
  gen: Generated,
  slot: SetMapSlot,
): Promise<Rgba | null> {
  if (files[slot]) return decodeImage(api, files[slot]!);
  return gen[slot] ?? null;
}

export async function rgbaToPng(img: Rgba): Promise<ArrayBuffer> {
  return canvasPng(rgbaToCanvas(img));
}

export type DeriveOptions = {
  /** Height pre-blur radius in px (0–8). */
  blur: number;
  /** Height contrast (0.5–3). */
  heightContrast: number;
  /** Normal strength (0.5–10). */
  strength: number;
  /** Flip green for DirectX (default OpenGL +Y). */
  invertG: boolean;
  /** Base roughness level (0–1, ~0.8 stone). */
  roughLevel: number;
  /** Roughness contrast (0–2). */
  roughContrast: number;
  /** Also derive an AO map from height cavities. */
  ao: boolean;
};

export const DEFAULT_DERIVE: DeriveOptions = {
  blur: 1,
  heightContrast: 1.2,
  strength: 3,
  invertG: false,
  roughLevel: 0.8,
  roughContrast: 0.6,
  ao: false,
};

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return src;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const d = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    const row = y * w;
    for (let k = -r; k <= r; k++) acc += src[row + ((k + w) % w)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / d;
      acc += src[row + ((x + r + 1) % w)] - src[row + ((x - r + w) % w)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += tmp[((k + h) % h) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / d;
      acc += tmp[((y + r + 1) % h) * w + x] - tmp[((y - r + h) % h) * w + x];
    }
  }
  return out;
}

function grey(v: Float32Array, w: number, h: number): Rgba {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0, p = 0; i < v.length; i++, p += 4) {
    const c = Math.round(Math.min(1, Math.max(0, v[i])) * 255);
    data[p] = data[p + 1] = data[p + 2] = c;
    data[p + 3] = 255;
  }
  return { data, width: w, height: h };
}

/**
 * Derive height / normal / roughness (/ AO) from one albedo, locally.
 * Height = luminance (blur + contrast); normal = Sobel of height (tiling-aware,
 * OpenGL +Y unless invertG); roughness = remapped inverted luminance;
 * AO = cavities (height below its blurred neighbourhood). ~0.3 s at 2K.
 */
export function deriveFromAlbedo(alb: Rgba, o: DeriveOptions): Generated {
  const { width: w, height: h, data } = alb;
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    lum[i] = (0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255;
  }
  let mean = 0;
  for (let i = 0; i < n; i++) mean += lum[i];
  mean /= n;
  const hb = boxBlur(lum, w, h, Math.round(o.blur));
  const height = new Float32Array(n);
  for (let i = 0; i < n; i++) height[i] = (hb[i] - mean) * o.heightContrast + 0.5;

  // Normal via Sobel (wraps so tiles stay seamless)
  const nrm = new Uint8Array(n * 4);
  const H = (x: number, y: number) => height[((y + h) % h) * w + ((x + w) % w)];
  const k = o.strength * (Math.max(w, h) / 1024);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const tl = H(x - 1, y - 1), t = H(x, y - 1), tr = H(x + 1, y - 1);
      const l = H(x - 1, y), r = H(x + 1, y);
      const bl = H(x - 1, y + 1), b = H(x, y + 1), br = H(x + 1, y + 1);
      const dx = tr + 2 * r + br - (tl + 2 * l + bl);
      const dy = bl + 2 * b + br - (tl + 2 * t + tr);
      let nx = -dx * k, ny = dy * k; // image y is down → OpenGL +Y up
      if (o.invertG) ny = -ny;
      const nz = 1;
      const len = Math.hypot(nx, ny, nz);
      const p = (y * w + x) * 4;
      nrm[p] = Math.round((nx / len * 0.5 + 0.5) * 255);
      nrm[p + 1] = Math.round((ny / len * 0.5 + 0.5) * 255);
      nrm[p + 2] = Math.round((nz / len * 0.5 + 0.5) * 255);
      nrm[p + 3] = 255;
    }

  // Roughness: bright = smoother, dark crevices = rougher, around roughLevel
  const rough = new Float32Array(n);
  for (let i = 0; i < n; i++) rough[i] = o.roughLevel + (mean - lum[i]) * o.roughContrast;

  const out: Generated = {
    height: grey(height, w, h),
    normal: { data: nrm, width: w, height: h },
    roughness: grey(rough, w, h),
  };
  if (o.ao) {
    const wide = boxBlur(height, w, h, Math.max(2, Math.round(Math.max(w, h) / 128)));
    const ao = new Float32Array(n);
    for (let i = 0; i < n; i++) ao[i] = 1 - Math.max(0, wide[i] - height[i]) * 3;
    out.ao = grey(ao, w, h);
  }
  return out;
}

async function canvasPng(c: HTMLCanvasElement): Promise<ArrayBuffer> {
  const blob: Blob = await new Promise((res, rej) =>
    c.toBlob((b) => (b ? res(b) : rej(new Error('toBlob failed'))), 'image/png'),
  );
  return blob.arrayBuffer();
}

/**
 * Pack TF3 MGA: R = metal, G = gloss (1 − roughness), B = AO.
 * Roughness is stored as-is in the set; this is the only place it is inverted.
 */
export async function buildMgaPng(
  api: Api,
  files: Partial<Record<SetMapSlot, string>>,
  gen: Generated = {},
): Promise<ArrayBuffer | null> {
  const [rough, ao, metal] = await Promise.all([
    getImg(api, files, gen, 'roughness'),
    getImg(api, files, gen, 'ao'),
    getImg(api, files, gen, 'metal'),
  ]);
  if (!rough && !ao && !metal) return null;
  const ref = rough ?? ao ?? metal;
  if (!ref) return null;
  const size = Math.min(2048, Math.max(ref.width, ref.height));
  const R = rough ? resample(rough, size) : null;
  const A = ao ? resample(ao, size) : null;
  const M = metal ? resample(metal, size) : null;
  const out: Rgba = { data: new Uint8Array(size * size * 4), width: size, height: size };
  for (let p = 0; p < out.data.length; p += 4) {
    out.data[p] = M ? M.data[p] : 0;
    out.data[p + 1] = R ? 255 - R.data[p + 1] : 255 - 216;
    out.data[p + 2] = A ? A.data[p] : 255;
    out.data[p + 3] = 255;
  }
  return canvasPng(rgbaToCanvas(out));
}

function dataTex(img: Rgba, srgb: boolean): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(img.data), img.width, img.height, THREE.RGBAFormat);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.flipY = false;
  t.needsUpdate = true;
  return t;
}

/** 256 px lit-sphere preview; falls back to a flat albedo crop if WebGL fails. */
export async function renderSetThumb(
  api: Api,
  files: Partial<Record<SetMapSlot, string>>,
  gen: Generated = {},
): Promise<ArrayBuffer | null> {
  const [alb, nrm, rough] = await Promise.all([
    getImg(api, files, gen, 'albedo'),
    getImg(api, files, gen, 'normal'),
    getImg(api, files, gen, 'roughness'),
  ]);
  if (!alb && !nrm) return null;
  const size = 256;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
    renderer.setSize(size, size, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x15161a);
    const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 10);
    cam.position.set(0, 0, 3.6);
    scene.add(new THREE.HemisphereLight(0xdfe6ff, 0x2a2622, 0.9));
    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(-2, 2.5, 3);
    scene.add(key);
    const texs: THREE.Texture[] = [];
    const mat = new THREE.MeshStandardMaterial({ color: alb ? 0xffffff : 0x8a8a90, roughness: rough ? 1 : 0.85, metalness: 0 });
    if (alb) texs.push((mat.map = dataTex(resample(alb, 512), true)));
    if (nrm) texs.push((mat.normalMap = dataTex(resample(nrm, 512), false)));
    if (rough) texs.push((mat.roughnessMap = dataTex(resample(rough, 512), false)));
    texs.forEach((t) => t.repeat.set(2, 1));
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), mat);
    sphere.rotation.y = 0.6;
    scene.add(sphere);
    renderer.render(scene, cam);
    const png = await canvasPng(canvas);
    sphere.geometry.dispose();
    mat.dispose();
    texs.forEach((t) => t.dispose());
    renderer.dispose();
    renderer.forceContextLoss();
    return png;
  } catch (err) {
    console.warn('[thumb] sphere render failed, using flat albedo', err);
    const src = alb ?? nrm!;
    return canvasPng(rgbaToCanvas(src, size));
  }
}
