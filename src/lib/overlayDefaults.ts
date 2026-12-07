/**
 * Bundled overlay textures, generated procedurally (no downloads) into
 * Textures/Overlays/{Moss,Lichen,Splat,Dirt,Wet} on first use so they show
 * up in the Texture Library like any other set. Tileable (periodic noise).
 */
import { rgbaToPng, type Rgba } from './textureSetTools';

type Api = NonNullable<typeof window.rockStudio>;

const SIZE = 512;

function hash(x: number, y: number, s: number): number {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Tileable value noise with integer period. */
function pnoise(x: number, y: number, period: number, s: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const w = (v: number) => ((v % period) + period) % period;
  const a = hash(w(ix), w(iy), s), b = hash(w(ix + 1), w(iy), s);
  const c = hash(w(ix), w(iy + 1), s), d = hash(w(ix + 1), w(iy + 1), s);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}

function fbm(u: number, v: number, base: number, oct: number, s: number): number {
  let sum = 0, amp = 0.5, tot = 0, per = base;
  for (let o = 0; o < oct; o++) {
    sum += pnoise(u * per, v * per, per, s + o) * amp;
    tot += amp;
    amp *= 0.5;
    per *= 2;
  }
  return sum / tot;
}

const hex = (h: string) => {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

function paint(fn: (u: number, v: number) => [number, number, number]): Rgba {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const [r, g, b] = fn(x / SIZE, y / SIZE);
      const i = (y * SIZE + x) * 4;
      data[i] = Math.max(0, Math.min(255, r));
      data[i + 1] = Math.max(0, Math.min(255, g));
      data[i + 2] = Math.max(0, Math.min(255, b));
      data[i + 3] = 255;
    }
  return { data, width: SIZE, height: SIZE };
}

const lerp3 = (a: number[], b: number[], t: number): [number, number, number] => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

export const OVERLAY_DEFAULTS: { name: string; make: () => Rgba }[] = [
  {
    name: 'Moss',
    make: () => {
      const dark = hex('#3d5420'), light = hex('#8fa83f'), tip = hex('#b4c25a');
      return paint((u, v) => {
        const f = fbm(u, v, 8, 5, 11);
        const fine = fbm(u, v, 64, 2, 12);
        const c = lerp3(dark, light, Math.min(1, f * 1.3));
        return lerp3(c, tip, Math.max(0, fine - 0.62) * 2.5);
      });
    },
  },
  {
    name: 'Lichen',
    make: () => {
      const base = hex('#a9b293'), pale = hex('#d3d6bf'), orange = hex('#c99a3c');
      return paint((u, v) => {
        const f = fbm(u, v, 16, 4, 21);
        const spot = fbm(u, v, 6, 3, 22);
        const c = lerp3(base, pale, f);
        return lerp3(c, orange, Math.max(0, spot - 0.6) * 3);
      });
    },
  },
  {
    name: 'Splat',
    make: () => {
      const white = hex('#ecebe2'), grey = hex('#b7b2a4'), dark = hex('#6d675c');
      return paint((u, v) => {
        const f = fbm(u, v, 12, 4, 31);
        const c = lerp3(grey, white, Math.min(1, f * 1.4));
        return lerp3(c, dark, Math.max(0, fbm(u, v, 40, 2, 32) - 0.7) * 3);
      });
    },
  },
  {
    name: 'Dirt',
    make: () => {
      const a = hex('#4a3a2a'), b = hex('#7a6448'), grit = hex('#2c241b');
      return paint((u, v) => {
        const c = lerp3(a, b, fbm(u, v, 8, 5, 41));
        return lerp3(c, grit, Math.max(0, fbm(u, v, 64, 2, 42) - 0.6) * 2);
      });
    },
  },
  {
    name: 'Wet',
    make: () => {
      const a = hex('#2e3033'), b = hex('#55585c');
      return paint((u, v) => lerp3(a, b, fbm(u, v * 0.25 + u * 0.0, 8, 4, 51)));
    },
  },
];

/** Create any missing default overlay sets. Returns names created. */
let running: Promise<string[]> | null = null;
export function ensureOverlayDefaults(api: Api): Promise<string[]> {
  // Single-flight: App effects can fire twice on startup.
  if (!running) running = doEnsure(api).finally(() => (running = null));
  return running;
}

async function doEnsure(api: Api): Promise<string[]> {
  const { sets } = await api.textureTree();
  const have = new Set(sets.map((s) => s.id));
  const made: string[] = [];
  for (const d of OVERLAY_DEFAULTS) {
    if (have.has(`Overlays/${d.name}`)) continue;
    const img = d.make();
    const png = await rgbaToPng(img);
    await api.saveTextureSet({
      name: d.name,
      folder: 'Overlays',
      files: {},
      generated: { albedo: png },
    });
    made.push(d.name);
  }
  return made;
}
