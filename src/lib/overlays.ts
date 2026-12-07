/**
 * Per-asset procedural overlay stack (moss, lichen, droppings, wet streaks,
 * dirt) + "Look" (shade / saturation / tint).
 *
 * The SAME mask maths exists twice: GLSL (live viewport, injected by
 * triplanar.ts) and JS (export bake, overlayBake.ts). Keep them in sync —
 * the JS noise mimics float32 with Math.fround so bake ≈ viewport.
 *
 * World space: Three Y-up metres, ground at y = 0 (bury already applied).
 */

export type OverlayType = 'moss' | 'lichen' | 'droppings' | 'wet' | 'dirt';

export type OverlayLayer = {
  id: string;
  type: OverlayType;
  enabled: boolean;
  /** Texture Library set id (its albedo is the overlay colour), or null = flat tint. */
  setId: string | null;
  /** Multiplies the overlay texture (or is the colour when no texture). */
  tint: string;
  amount: number; // 0..1 coverage
  softness: number; // 0.02..1 mask edge width
  scale: number; // noise frequency (1/m)
  seed: number;
  texScale: number; // overlay texture tiling (repeats per metre)
  /** Type-specific params, see OVERLAY_TYPES[type].params. */
  p: [number, number, number, number];
};

export type Look = {
  shade: number; // -1..1 → albedo × 2^shade
  saturation: number; // -1..1
  tint: string;
  tintAmount: number; // 0..1
  /** Surface gloss ceiling (TF3 MGA G after remap). Dry rock 0.18, damp 0.35, wet/river 0.6. */
  gloss: number;
};

export type OverlayStack = {
  version: 1;
  layers: OverlayLayer[];
  look: Look;
  /** Bake overlays + look into the pack TGAs after Export. */
  bake: boolean;
};

export const MAX_OVERLAY_LAYERS = 4;
export const OVERLAY_TYPE_INDEX: Record<OverlayType, number> = {
  moss: 0,
  lichen: 1,
  droppings: 2,
  wet: 3,
  dirt: 4,
};

type ParamDef = { label: string; min: number; max: number; step: number; def: number; hint?: string };

export const OVERLAY_TYPES: Record<
  OverlayType,
  { label: string; tint: string; defaultSet: string; amount: number; scale: number; params: ParamDef[] }
> = {
  moss: {
    label: 'Moss',
    tint: '#ffffff',
    defaultSet: 'Overlays/Moss',
    amount: 0.45,
    scale: 1.2,
    params: [
      { label: 'Up-facing angle °', min: 5, max: 90, step: 1, def: 50, hint: 'Faces tilted less than this from up get moss' },
      { label: 'Height min', min: 0, max: 1, step: 0.01, def: 0 },
      { label: 'Height max', min: 0, max: 1, step: 0.01, def: 1 },
      { label: 'Uphill / shade bias', min: -1, max: 1, step: 0.05, def: 0.3, hint: '+ favours the uphill (back) side' },
    ],
  },
  lichen: {
    label: 'Lichen',
    tint: '#ffffff',
    defaultSet: 'Overlays/Lichen',
    amount: 0.3,
    scale: 2.5,
    params: [
      { label: 'Patchiness', min: 0, max: 1, step: 0.05, def: 0.6 },
      { label: 'Speckle', min: 0, max: 1, step: 0.05, def: 0.7 },
      { label: '—', min: 0, max: 1, step: 1, def: 0 },
      { label: '—', min: 0, max: 1, step: 1, def: 0 },
    ],
  },
  droppings: {
    label: 'Droppings',
    tint: '#ffffff',
    defaultSet: 'Overlays/Splat',
    amount: 1,
    scale: 1,
    params: [
      { label: 'Count (density)', min: 0, max: 1, step: 0.02, def: 0.25 },
      { label: 'Splat size (m)', min: 0.03, max: 0.6, step: 0.01, def: 0.15 },
      { label: 'Drips down side', min: 0, max: 1, step: 0.05, def: 0.4 },
      { label: '—', min: 0, max: 1, step: 1, def: 0 },
    ],
  },
  wet: {
    label: 'Wet streaks',
    tint: '#ffffff',
    defaultSet: 'Overlays/Wet',
    amount: 0.4,
    scale: 1.5,
    params: [
      { label: 'Run length', min: 0, max: 1, step: 0.05, def: 0.6 },
      { label: 'Fade toward bottom', min: 0, max: 1, step: 0.05, def: 0.3 },
      { label: '—', min: 0, max: 1, step: 1, def: 0 },
      { label: '—', min: 0, max: 1, step: 1, def: 0 },
    ],
  },
  dirt: {
    label: 'Dirt / base',
    tint: '#ffffff',
    defaultSet: 'Overlays/Dirt',
    amount: 0.6,
    scale: 2,
    params: [
      { label: 'Fade height (m)', min: 0.02, max: 2, step: 0.01, def: 0.35 },
      { label: 'Noise breakup', min: 0, max: 1, step: 0.05, def: 0.5 },
      { label: '—', min: 0, max: 1, step: 1, def: 0 },
      { label: '—', min: 0, max: 1, step: 1, def: 0 },
    ],
  },
};

export const GLOSS_DRY = 0.18;
export const GLOSS_PRESETS: { label: string; value: number }[] = [
  { label: 'Dry', value: 0.18 },
  { label: 'Damp', value: 0.35 },
  { label: 'Wet/river', value: 0.6 },
];
export const DEFAULT_LOOK: Look = { shade: 0, saturation: 0, tint: '#ffffff', tintAmount: 0, gloss: GLOSS_DRY };

/** Gloss remap range for a Look: min stays ~0.04 at the dry default and scales with max. */
export function glossRange(look: Pick<Look, 'gloss'>): { min: number; max: number } {
  const max = Math.min(1, Math.max(0, Number.isFinite(look.gloss) ? look.gloss : GLOSS_DRY));
  return { min: Math.min(max, (0.04 * max) / GLOSS_DRY), max };
}

export function defaultStack(): OverlayStack {
  return { version: 1, layers: [], look: { ...DEFAULT_LOOK }, bake: true };
}

export function newLayer(type: OverlayType): OverlayLayer {
  const t = OVERLAY_TYPES[type];
  return {
    id: `${type}-${Math.random().toString(36).slice(2, 8)}`,
    type,
    enabled: true,
    setId: t.defaultSet,
    tint: t.tint,
    amount: t.amount,
    softness: 0.25,
    scale: t.scale,
    seed: Math.floor(Math.random() * 100),
    texScale: 1,
    p: t.params.map((d) => d.def) as OverlayLayer['p'],
  };
}

const cl = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const hex = (v: unknown, d: string) =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d;

export function normalizeStack(raw: unknown): OverlayStack {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<OverlayStack>;
  const lk = (r.look ?? {}) as Partial<Look>;
  const layers = (Array.isArray(r.layers) ? r.layers : [])
    .filter((l) => l && OVERLAY_TYPES[(l as OverlayLayer).type])
    .slice(0, MAX_OVERLAY_LAYERS)
    .map((l0) => {
      const l = l0 as OverlayLayer;
      const t = OVERLAY_TYPES[l.type];
      const p = t.params.map((d, i) => cl(l.p?.[i], d.min, d.max, d.def)) as OverlayLayer['p'];
      return {
        id: String(l.id || `${l.type}-${Math.random().toString(36).slice(2, 8)}`),
        type: l.type,
        enabled: l.enabled !== false,
        setId: typeof l.setId === 'string' && l.setId ? l.setId : null,
        tint: hex(l.tint, t.tint),
        amount: cl(l.amount, 0, 1, t.amount),
        softness: cl(l.softness, 0.02, 1, 0.25),
        scale: cl(l.scale, 0.1, 10, t.scale),
        seed: Math.round(cl(l.seed, 0, 999, 0)),
        texScale: cl(l.texScale, 0.1, 8, 1),
        p,
      };
    });
  return {
    version: 1,
    layers,
    look: {
      shade: cl(lk.shade, -1, 1, 0),
      saturation: cl(lk.saturation, -1, 1, 0),
      tint: hex(lk.tint, '#ffffff'),
      tintAmount: cl(lk.tintAmount, 0, 1, 0),
      gloss: cl(lk.gloss, 0, 1, GLOSS_DRY),
    },
    bake: r.bake !== false,
  };
}

export function stackIsNeutral(s: OverlayStack): boolean {
  const l = s.look;
  return (
    !s.layers.some((x) => x.enabled && x.amount > 0) &&
    l.shade === 0 &&
    l.saturation === 0 &&
    l.tintAmount === 0
  );
}

export function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Per-layer effect on roughness / normal flattening (shared by shader + bake). */
export const OVERLAY_EFFECT: Record<OverlayType, { rough: number; flat: number }> = {
  moss: { rough: 0.95, flat: 0.6 },
  lichen: { rough: 0.85, flat: 0.1 },
  droppings: { rough: 0.6, flat: 0.3 },
  wet: { rough: 0.12, flat: 0 },
  dirt: { rough: 0.95, flat: 0.4 },
};

// ———————————————————— GLSL ————————————————————

export const OVERLAY_GLSL = /* glsl */ `
uniform float uOvCount;
uniform float uOvType[4];
uniform float uOvAmt[4];
uniform float uOvSoft[4];
uniform float uOvScale[4];
uniform float uOvSeed[4];
uniform float uOvTexScale[4];
uniform float uOvHasTex[4];
uniform vec4 uOvP[4];
uniform vec3 uOvTint[4];
uniform sampler2D uOvTex0;
uniform sampler2D uOvTex1;
uniform sampler2D uOvTex2;
uniform sampler2D uOvTex3;
uniform vec2 uOvY;      // minY, maxY of the rock (world)
uniform vec2 uOvUphill; // XZ direction toward the slope (back side)
uniform vec4 uLook;     // shade, saturation, tintAmount, glossMax (0 = no remap)
uniform vec3 uLookTint;

float ovHash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float ovNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(ovHash(i), ovHash(i + vec3(1,0,0)), u.x);
  float b = mix(ovHash(i + vec3(0,1,0)), ovHash(i + vec3(1,1,0)), u.x);
  float c = mix(ovHash(i + vec3(0,0,1)), ovHash(i + vec3(1,0,1)), u.x);
  float d = mix(ovHash(i + vec3(0,1,1)), ovHash(i + vec3(1,1,1)), u.x);
  return mix(mix(a, b, u.y), mix(c, d, u.y), u.z);
}
float ovFbm(vec3 p) {
  return (ovNoise(p) * 0.5 + ovNoise(p * 2.03 + 1.7) * 0.25 + ovNoise(p * 4.01 + 3.1) * 0.125) / 0.875;
}
float ovMask(float t, float amt, float soft, float sc, float sd, vec4 P, vec3 p, vec3 n) {
  vec3 so = vec3(sd * 17.0, sd * 31.0, sd * 7.0);
  vec3 q = p * sc + so;
  float h = clamp((p.y - uOvY.x) / max(uOvY.y - uOvY.x, 1e-4), 0.0, 1.0);
  float th = 1.0 - amt;
  float s = max(soft, 0.02) * 0.5;
  float res = 0.0;
  if (t < 0.5) { // moss
    float c = cos(radians(P.x));
    float up = smoothstep(c - 0.15, c + 0.15, n.y);
    float band = smoothstep(P.y - 0.1, P.y, h) * (1.0 - smoothstep(P.z, P.z + 0.1, h));
    float bias = clamp(1.0 + P.w * dot(n.xz, uOvUphill), 0.0, 2.0);
    float f = clamp(up * band * bias, 0.0, 1.0) * ovFbm(q) * 1.6;
    res = smoothstep(th - s, th + s, f);
  } else if (t < 1.5) { // lichen
    float f = mix(1.0, ovFbm(q * 0.35), P.x) * mix(1.0, ovNoise(q * 6.0), P.y) * 1.3;
    res = smoothstep(th - s, th + s, f);
  } else if (t < 2.5) { // droppings
    float sz = max(P.y, 0.01);
    vec2 g = p.xz / sz + sd;
    vec2 c = floor(g);
    float present = step(ovHash(vec3(c, sd + 0.5)), P.x);
    vec2 jit = vec2(ovHash(vec3(c, sd + 1.5)), ovHash(vec3(c, sd + 2.5))) - 0.5;
    vec2 ctr = c + 0.5 + jit * 0.6;
    float rad = 0.45 * (0.5 + ovHash(vec3(c, sd + 3.5)));
    float d = length(g - ctr) / rad;
    float n0 = ovFbm(q * 3.0);
    float top = smoothstep(0.1, 0.5, n.y);
    float splat = present * (1.0 - smoothstep(0.6, 1.0, d + (n0 - 0.5) * 0.6)) * top;
    float span = max(uOvY.y - uOvY.x, 1e-3);
    float len = max(P.z * span * 0.6 * (0.4 + ovHash(vec3(c, sd + 4.5))), 1e-3);
    float dx = length(g - ctr) / (rad * 0.3);
    float drip = present * (1.0 - smoothstep(0.5, 1.0, dx + (n0 - 0.5) * 0.4))
      * smoothstep(0.0, 1.0, (p.y - (uOvY.y - len)) / len) * (1.0 - top) * step(0.001, P.z);
    res = clamp(max(splat, drip * 0.9), 0.0, 1.0) * min(1.0, amt * 2.0);
  } else if (t < 3.5) { // wet streaks
    float yf = 0.35 / (0.2 + P.x);
    float st = ovNoise(vec3(p.x * sc * 6.0, p.y * sc * yf, p.z * sc * 6.0) + so);
    float vert = 1.0 - abs(n.y) * 0.7;
    float fade = mix(1.0, h, P.y);
    float f = st * vert * fade * 1.4;
    res = smoothstep(th - s, th + s, f);
  } else { // dirt / base
    float g = 1.0 - smoothstep(0.0, max(P.x, 0.01), p.y);
    float f = g * mix(1.0, ovFbm(q) * 1.5, P.y);
    res = smoothstep(th - s, th + s, f);
  }
  return res;
}
vec3 ovTri(sampler2D t, vec3 p, vec3 w) {
  return texture2D(t, p.zy).rgb * w.x + texture2D(t, p.xz).rgb * w.y + texture2D(t, p.xy).rgb * w.z;
}
vec3 lookApply(vec3 c) {
  c *= exp2(uLook.x);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, 1.0 + uLook.y), 0.0);
  return c * mix(vec3(1.0), uLookTint, uLook.z);
}
`;

/** Fragment code after map_fragment: look + overlays on diffuseColor; sets ovRA/ovRB/ovFlat. */
export function overlayFragment(): string {
  const rough = Object.values(OVERLAY_EFFECT).map((e) => e.rough.toFixed(3));
  const flat = Object.values(OVERLAY_EFFECT).map((e) => e.flat.toFixed(3));
  const pick = (arr: string[], v: string) =>
    `(${v} < 0.5 ? ${arr[0]} : ${v} < 1.5 ? ${arr[1]} : ${v} < 2.5 ? ${arr[2]} : ${v} < 3.5 ? ${arr[3]} : ${arr[4]})`;
  let code = `
  diffuseColor.rgb = lookApply(diffuseColor.rgb);
  float ovRA = 1.0; float ovRB = 0.0; float ovFlat = 0.0;
  {
    vec3 ovN = normalize(vTriNrm);
    vec3 ovW = pow(abs(ovN), vec3(4.0)); ovW /= max(ovW.x + ovW.y + ovW.z, 1e-5);
`;
  for (let i = 0; i < MAX_OVERLAY_LAYERS; i++) {
    code += `
    if (uOvCount > ${i}.5) {
      float t = uOvType[${i}];
      float m = ovMask(t, uOvAmt[${i}], uOvSoft[${i}], uOvScale[${i}], uOvSeed[${i}], uOvP[${i}], vTriPos, ovN);
      vec3 oc = uOvTint[${i}];
      if (uOvHasTex[${i}] > 0.5) oc *= ovTri(uOvTex${i}, vTriPos * uOvTexScale[${i}], ovW);
      if (t > 2.5 && t < 3.5) diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.55), oc * 0.9, 0.3), m);
      else diffuseColor.rgb = mix(diffuseColor.rgb, oc, m);
      float rt = ${pick(rough, 't')};
      ovRA *= (1.0 - m); ovRB = ovRB * (1.0 - m) + rt * m;
      ovFlat = max(ovFlat, m * ${pick(flat, 't')});
    }`;
  }
  code += `
  }
`;
  return code;
}

// ———————————————————— JS mirror (bake) ————————————————————

const f = Math.fround;
const fract = (x: number) => f(x - Math.floor(x));

export function ovHash(x: number, y: number, z: number): number {
  let px = fract(f(x * 0.1031));
  let py = fract(f(y * 0.1031));
  let pz = fract(f(z * 0.1031));
  const d = f(f(px * f(pz + 31.32)) + f(py * f(py + 31.32)) + f(pz * f(px + 31.32)));
  px = f(px + d);
  py = f(py + d);
  pz = f(pz + d);
  return fract(f(f(px + py) * pz));
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function ovNoise(x: number, y: number, z: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const a = mix(ovHash(ix, iy, iz), ovHash(ix + 1, iy, iz), ux);
  const b = mix(ovHash(ix, iy + 1, iz), ovHash(ix + 1, iy + 1, iz), ux);
  const c = mix(ovHash(ix, iy, iz + 1), ovHash(ix + 1, iy, iz + 1), ux);
  const d = mix(ovHash(ix, iy + 1, iz + 1), ovHash(ix + 1, iy + 1, iz + 1), ux);
  return mix(mix(a, b, uy), mix(c, d, uy), uz);
}

export function ovFbm(x: number, y: number, z: number): number {
  return (
    (ovNoise(x, y, z) * 0.5 +
      ovNoise(x * 2.03 + 1.7, y * 2.03 + 1.7, z * 2.03 + 1.7) * 0.25 +
      ovNoise(x * 4.01 + 3.1, y * 4.01 + 3.1, z * 4.01 + 3.1) * 0.125) /
    0.875
  );
}

export type MaskCtx = { minY: number; maxY: number; uphill: [number, number] };

/** JS mirror of ovMask(). p, n world space (n normalized). */
export function ovMask(L: OverlayLayer, p: number[], n: number[], ctx: MaskCtx): number {
  const t = OVERLAY_TYPE_INDEX[L.type];
  const P = L.p;
  const sd = L.seed;
  const sc = L.scale;
  const amt = L.amount;
  const qx = p[0] * sc + sd * 17, qy = p[1] * sc + sd * 31, qz = p[2] * sc + sd * 7;
  const h = Math.min(1, Math.max(0, (p[1] - ctx.minY) / Math.max(ctx.maxY - ctx.minY, 1e-4)));
  const th = 1 - amt;
  const s = Math.max(L.softness, 0.02) * 0.5;
  if (t === 0) {
    const c = Math.cos((P[0] * Math.PI) / 180);
    const up = smooth(c - 0.15, c + 0.15, n[1]);
    const band = smooth(P[1] - 0.1, P[1], h) * (1 - smooth(P[2], P[2] + 0.1, h));
    const bias = Math.min(2, Math.max(0, 1 + P[3] * (n[0] * ctx.uphill[0] + n[2] * ctx.uphill[1])));
    const fv = Math.min(1, Math.max(0, up * band * bias)) * ovFbm(qx, qy, qz) * 1.6;
    return smooth(th - s, th + s, fv);
  }
  if (t === 1) {
    const fv =
      mix(1, ovFbm(qx * 0.35, qy * 0.35, qz * 0.35), P[0]) *
      mix(1, ovNoise(qx * 6, qy * 6, qz * 6), P[1]) *
      1.3;
    return smooth(th - s, th + s, fv);
  }
  if (t === 2) {
    const sz = Math.max(P[1], 0.01);
    const gx = p[0] / sz + sd, gy = p[2] / sz + sd;
    const cx = Math.floor(gx), cy = Math.floor(gy);
    const present = ovHash(cx, cy, sd + 0.5) <= P[0] ? 1 : 0;
    const jx = ovHash(cx, cy, sd + 1.5) - 0.5, jy = ovHash(cx, cy, sd + 2.5) - 0.5;
    const ctrx = cx + 0.5 + jx * 0.6, ctry = cy + 0.5 + jy * 0.6;
    const rad = 0.45 * (0.5 + ovHash(cx, cy, sd + 3.5));
    const dist = Math.hypot(gx - ctrx, gy - ctry);
    const d = dist / rad;
    const n0 = ovFbm(qx * 3, qy * 3, qz * 3);
    const top = smooth(0.1, 0.5, n[1]);
    const splat = present * (1 - smooth(0.6, 1, d + (n0 - 0.5) * 0.6)) * top;
    const span = Math.max(ctx.maxY - ctx.minY, 1e-3);
    const len = Math.max(P[2] * span * 0.6 * (0.4 + ovHash(cx, cy, sd + 4.5)), 1e-3);
    const dx = dist / (rad * 0.3);
    const drip =
      present *
      (1 - smooth(0.5, 1, dx + (n0 - 0.5) * 0.4)) *
      smooth(0, 1, (p[1] - (ctx.maxY - len)) / len) *
      (1 - top) *
      (P[2] >= 0.001 ? 1 : 0);
    return Math.min(1, Math.max(0, Math.max(splat, drip * 0.9))) * Math.min(1, amt * 2);
  }
  if (t === 3) {
    const yf = 0.35 / (0.2 + P[0]);
    const st = ovNoise(p[0] * sc * 6 + sd * 17, p[1] * sc * yf + sd * 31, p[2] * sc * 6 + sd * 7);
    const vert = 1 - Math.abs(n[1]) * 0.7;
    const fade = mix(1, h, P[1]);
    return smooth(th - s, th + s, st * vert * fade * 1.4);
  }
  const g = 1 - smooth(0, Math.max(P[0], 0.01), p[1]);
  const fv = g * mix(1, ovFbm(qx, qy, qz) * 1.5, P[1]);
  return smooth(th - s, th + s, fv);
}

/** JS mirror of lookApply (linear 0..1 colour, in place). */
export function lookApplyJs(c: number[], look: Look, tint: [number, number, number]): void {
  const e = Math.pow(2, look.shade);
  let r = c[0] * e, g = c[1] * e, b = c[2] * e;
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const k = 1 + look.saturation;
  r = Math.max(0, mix(l, r, k));
  g = Math.max(0, mix(l, g, k));
  b = Math.max(0, mix(l, b, k));
  c[0] = r * mix(1, tint[0], look.tintAmount);
  c[1] = g * mix(1, tint[1], look.tintAmount);
  c[2] = b * mix(1, tint[2], look.tintAmount);
}
