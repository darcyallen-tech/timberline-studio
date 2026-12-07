/**
 * 0.1.23 (P5): Foliage > Bush / plant texture overrides (leaf/card atlas + bark/stem strip), per preset and per project.
 * The exporter side is tree_exporter/tex_override.py (export_bush 1.11.0). No active override = params carry no `textures`
 * key at all, so every default export stays byte-identical.
 */
export type FoliageTexSource = 'default' | 'library' | 'file';
export type FoliageTexSlotId = 'leaf' | 'bark';
export type FoliageTexSlot = {
  source: FoliageTexSource;
  /** Albedo image path (library set albedo, or the user's own PNG/TGA/JPG). Unused for 'default'. */
  path?: string | null;
  /** Library set id (for the picker highlight / label). */
  setId?: string | null;
  /** Hue shift in degrees (-180..180), saturation and value multipliers (0..2). */
  hue: number;
  sat: number;
  val: number;
  /** Leaf only: 'image' = use the image's own alpha (if it has one), 'builtin' = keep the rig's card cut-out. */
  alpha?: 'builtin' | 'image';
};
export type FoliageTextures = Partial<Record<FoliageTexSlotId, FoliageTexSlot>>;

export const TEX_DEFAULT: FoliageTexSlot = { source: 'default', hue: 0, sat: 1, val: 1, alpha: 'builtin' };
export const LEAF_ATLAS = { w: 256, h: 512 };
const LOCAL_KEY = (preset: string) => `rs.bush.tex.${preset}`;

export function isActive(s: FoliageTexSlot | null | undefined): boolean {
  if (!s) return false;
  if (s.source !== 'default' && s.path) return true;
  return s.hue !== 0 || s.sat !== 1 || s.val !== 1;
}

/** Only active slots, normalised; null when nothing is overridden (the params then omit `textures`). */
export function activeTextures(t: FoliageTextures | null | undefined): FoliageTextures | null {
  if (!t) return null;
  const out: FoliageTextures = {};
  for (const k of ['leaf', 'bark'] as const) {
    const s = t[k];
    if (isActive(s) && s) out[k] = { ...s, path: s.source === 'default' ? null : s.path ?? null, alpha: k === 'leaf' ? s.alpha ?? 'builtin' : 'builtin' };
  }
  return Object.keys(out).length ? out : null;
}

export function readLocal(preset: string): FoliageTextures {
  try {
    const v = JSON.parse(localStorage.getItem(LOCAL_KEY(preset)) || 'null');
    return v && typeof v === 'object' ? (v as FoliageTextures) : {};
  } catch {
    return {};
  }
}
export function writeLocal(preset: string, t: FoliageTextures) {
  const a = activeTextures(t);
  if (a) localStorage.setItem(LOCAL_KEY(preset), JSON.stringify(a));
  else localStorage.removeItem(LOCAL_KEY(preset));
}

/** Same maths as tex_override.retint (Python): h += hue/360 (wrap), s *= sat, v *= val, clamped. In-place on RGBA bytes. */
export function retintRgba(px: Uint8ClampedArray, hue: number, sat: number, val: number) {
  if (hue === 0 && sat === 1 && val === 1) return;
  const dh = hue / 360;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d > 1e-9) {
      const rc = (mx - r) / d, gc = (mx - g) / d, bc = (mx - b) / d;
      h = r === mx ? bc - gc : g === mx ? 2 + rc - bc : 4 + gc - rc;
      h = (((h / 6) % 1) + 1) % 1;
    }
    let s = mx > 1e-9 ? d / mx : 0;
    let v = mx;
    h = (((h + dh) % 1) + 1) % 1;
    s = Math.min(1, Math.max(0, s * sat));
    v = Math.min(1, Math.max(0, v * val));
    const k = Math.floor(h * 6) % 6, f = h * 6 - Math.floor(h * 6);
    const p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
    const [rr, gg, bb] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][k];
    px[i] = Math.round(Math.max(0.02, rr) * 255);
    px[i + 1] = Math.round(Math.max(0.02, gg) * 255);
    px[i + 2] = Math.round(Math.max(0.02, bb) * 255);
  }
}

/** Draws `src` (data URL) into a w x h canvas data URL with the retint applied; alphaMask (data URL) optionally replaces alpha. */
export async function retintPreview(src: string, w: number, h: number, hue: number, sat: number, val: number, alphaMask?: string | null): Promise<string> {
  const load = (u: string) => new Promise<HTMLImageElement>((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = u; });
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return src;
  g.imageSmoothingQuality = 'high';
  g.drawImage(await load(src), 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h);
  retintRgba(d.data, hue, sat, val);
  if (alphaMask) {
    const c2 = document.createElement('canvas'); c2.width = w; c2.height = h;
    const g2 = c2.getContext('2d', { willReadFrequently: true });
    if (g2) {
      g2.drawImage(await load(alphaMask), 0, 0, w, h);
      const m = g2.getImageData(0, 0, w, h).data;
      for (let i = 3; i < d.data.length; i += 4) d.data[i] = m[i] > 127 ? 255 : 0;
    }
  }
  g.putImageData(d, 0, 0);
  return c.toDataURL('image/png');
}
