import * as THREE from 'three';

/** Per-group albedo shade: live viewport tint here, baked to PNG at Preview/Export by electron/shadeBake.cjs (same maths). */
export type Shade = { brightness: number; saturation: number; hue: number; value: number };
export type ShadeGroup = 'bark' | 'branch' | 'leaf';
export const SHADE_GROUPS: ShadeGroup[] = ['bark', 'branch', 'leaf'];
export const DEFAULT_SHADE: Shade = { brightness: 0, saturation: 0, hue: 0, value: 0 };
export const DEFAULT_VARIETY = 0.3;
export const DEFAULT_VARIANTS = 3;
/** Slider ranges: brightness/saturation/value are fractions (+-), hue in degrees. */
export const SHADE_RANGE: Record<keyof Shade, { min: number; max: number; step: number; label: string }> = {
  brightness: { min: -0.5, max: 0.5, step: 0.005, label: 'Brightness' },
  saturation: { min: -0.5, max: 0.5, step: 0.005, label: 'Saturation' },
  hue: { min: -15, max: 15, step: 0.1, label: 'Hue shift' },
  value: { min: -0.5, max: 0, step: 0.005, label: 'Darken' },
};
/** Full-variety offsets: hue +-4 deg, saturation +-10 %, brightness +-8 %. */
const VAR_MAX = { hue: 4, saturation: 0.1, brightness: 0.08 };
/** Per-species scale on the variant hue offset (others 1). Garry oak / black cottonwood showed a two-green crown split
 *  with the exporter's neutral tint, so their hue spread is reduced; saturation/brightness spread unchanged. */
export const VARIANT_HUE_SCALE: Record<string, number> = { garryoak: 0.35, blackcottonwood: 0.35 };
const hueScaleFor = (species?: string) => VARIANT_HUE_SCALE[String(species ?? '').toLowerCase().replace(/[^a-z]/g, '')] ?? 1;

export type ShadeSettings = { shade?: Partial<Record<ShadeGroup, Partial<Shade>>>; shadeVariety?: number; shadeVariants?: number };
export type ResolvedShade = { variant: number; variants: number; variety: number; offsets: Shade; groups: Record<ShadeGroup, Shade> };

function hash01(n: number, salt: number) {
  let h = (Math.imul(n + 1, 0x9e3779b1) ^ Math.imul(salt + 7, 0x85ebca77)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967295;
}
const r4 = (v: number) => Math.round(v * 10000) / 10000;

/**
 * 0.1.77: per-species shade defaults, used when a tree has no saved shade and by "Reset shade to species" / "Reset to species".
 * Only the groups listed are replaced on reset (others keep the user's values). Garry oak leaf: the twig-spray atlas
 * (mean ~57,72,40, L ~68, S 0.44) -> exported opaque leaf mean ~58,85,43, luminance ~80, saturation ~0.50; hue +9.79 as tuned.
 */
export const SPECIES_SHADE_DEFAULTS: Record<string, Partial<Record<ShadeGroup, Shade>>> = {
  garryoak: { leaf: { brightness: 0.19, saturation: 0.14, hue: 9.79, value: 0 } },
};
const speciesShadeKey = (treeKey?: string) => String(treeKey ?? '').toLowerCase().split('_')[0].replace(/[^a-z]/g, '');
/** The species' default shade groups ({} when it has none). */
export function speciesShadeDefaults(treeKey?: string): Partial<Record<ShadeGroup, Shade>> {
  const d = SPECIES_SHADE_DEFAULTS[speciesShadeKey(treeKey)];
  return d ? Object.fromEntries(Object.entries(d).map(([g, v]) => [g, { ...v }])) : {};
}
/** Shade with the species defaults applied: listed groups replaced; a species without defaults resets every group to neutral. */
export function resetShadeToSpecies(s: ShadeSettings, treeKey?: string): Partial<Record<ShadeGroup, Partial<Shade>>> {
  const d = speciesShadeDefaults(treeKey);
  return Object.keys(d).length ? { ...(s.shade ?? {}), ...d } : {};
}
/** True when any species-default group differs from the current shade. */
export function shadeDiffersFromSpecies(s: ShadeSettings, treeKey?: string): boolean {
  const d = speciesShadeDefaults(treeKey);
  return (Object.keys(d) as ShadeGroup[]).some((g) => (Object.keys(d[g]!) as (keyof Shade)[]).some((k) => Math.abs(shadeOf(s, g)[k] - d[g]![k]) > 1e-6));
}

export function shadeOf(s: ShadeSettings, g: ShadeGroup): Shade {
  return { ...DEFAULT_SHADE, ...(s.shade?.[g] ?? {}) };
}

/** Variant = seed mod N; offsets are deterministic per variant index (shared by every seed in that variant). */
export function resolveShade(s: ShadeSettings & { species?: string }, seed: number): ResolvedShade {
  const variants = Math.min(4, Math.max(1, Math.round(s.shadeVariants ?? DEFAULT_VARIANTS)));
  const variety = Math.min(1, Math.max(0, s.shadeVariety ?? DEFAULT_VARIETY));
  const variant = Math.max(0, Math.round(seed)) % variants;
  const sym = (salt: number) => (variants === 1 ? 0 : hash01(variant, salt) * 2 - 1);
  const offsets: Shade = {
    hue: r4(sym(1) * VAR_MAX.hue * hueScaleFor(s.species) * variety),
    saturation: r4(sym(2) * VAR_MAX.saturation * variety),
    brightness: r4(sym(3) * VAR_MAX.brightness * variety),
    value: 0,
  };
  const groups = {} as Record<ShadeGroup, Shade>;
  for (const g of SHADE_GROUPS) {
    const b = shadeOf(s, g);
    groups[g] = { brightness: r4(b.brightness + offsets.brightness), saturation: r4(b.saturation + offsets.saturation), hue: r4(b.hue + offsets.hue), value: r4(b.value) };
  }
  return { variant, variants, variety, offsets, groups };
}

/* ---- live viewport: HSV-ish adjust injected into MeshStandardMaterial after the albedo sample ---- */
const GLSL = `
vec3 rs_rgb2hsv(vec3 c){vec4 K=vec4(0.,-1./3.,2./3.,-1.);vec4 p=mix(vec4(c.bg,K.wz),vec4(c.gb,K.xy),step(c.b,c.g));vec4 q=mix(vec4(p.xyw,c.r),vec4(c.r,p.yzx),step(p.x,c.r));float d=q.x-min(q.w,q.y);float e=1.0e-10;return vec3(abs(q.z+(q.w-q.y)/(6.*d+e)),d/(q.x+e),q.x);}
vec3 rs_hsv2rgb(vec3 c){vec4 K=vec4(1.,2./3.,1./3.,3.);vec3 p=abs(fract(c.xxx+K.xyz)*6.-K.www);return c.z*mix(K.xxx,clamp(p-K.xxx,0.,1.),c.y);}
// Order (locked, identical to electron/shadeBake.cjs): hue -> saturation -> brightness -> darken, all in sRGB.
vec3 rs_shade(vec3 c, vec4 s){vec3 h=rs_rgb2hsv(clamp(c,0.,1.));h.x=fract(h.x+s.z/360.);h.y=clamp(h.y*(1.+s.y),0.,1.);h.z=clamp(h.z*(1.+s.x),0.,1.);h.z=clamp(h.z*(1.+s.w),0.,1.);return clamp(rs_hsv2rgb(h),0.,1.);}
vec3 rs_lin2srgb(vec3 c){c=clamp(c,0.,1.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-0.055,step(vec3(0.0031308),c));}
vec3 rs_srgb2lin(vec3 c){return mix(c/12.92,pow((c+0.055)/1.055,vec3(2.4)),step(vec3(0.04045),c));}
uniform vec4 rsShadeA; uniform vec4 rsShadeB; uniform float rsSplit;
`;
const vec = (s: Shade) => new THREE.Vector4(s.brightness, s.saturation, s.hue, s.value);

/** Foliage cards (exporter |TN materials, proxy cards/crown): keep the authored vertex normal on BOTH faces instead of
 *  three.js' DoubleSide flip. The exporter writes card normals pointing up/out of the crown (game-style foliage lighting)
 *  with the opposite winding, so the stock flip turned every card seen from outside into a downward-facing normal:
 *  dark crown tops, "lit from below". Chains with any existing onBeforeCompile (shade). */
export function keepFoliageNormals(mat: THREE.Material) {
  const m = mat as THREE.Material & { userData: { rsNoFlip?: boolean } };
  if (m.userData.rsNoFlip) return;
  m.userData.rsNoFlip = true;
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey.bind(m);
  const chunk = THREE.ShaderChunk.normal_fragment_begin.replace('float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;', 'float faceDirection = 1.0;');
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', chunk);
  };
  m.customProgramCacheKey = () => `rsNoFlip|${prevKey()}`;
  m.needsUpdate = true;
}

/** Install (once) and update the shade on a material. `b` = shade for uv.x >= 0.5 (branch half of the bark atlas). */
export function applyShade(mat: THREE.Material, a: Shade, b?: Shade | null) {
  const m = mat as THREE.MeshStandardMaterial & { userData: { rsShade?: { A: { value: THREE.Vector4 }; B: { value: THREE.Vector4 }; S: { value: number } } } };
  if (!m.userData.rsShade) {
    const u = { A: { value: vec(a) }, B: { value: vec(b ?? a) }, S: { value: b ? 1 : 0 } };
    m.userData.rsShade = u;
    const hasUv = Boolean(m.map);
    const prev = m.onBeforeCompile;
    const prevKey = m.customProgramCacheKey.bind(m);
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r);
      sh.uniforms.rsShadeA = u.A;
      sh.uniforms.rsShadeB = u.B;
      sh.uniforms.rsSplit = u.S;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\n${GLSL}`)
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>\n{ vec4 rsS = rsShadeA; ${hasUv ? 'if (rsSplit > 0.5 && vMapUv.x >= 0.5) rsS = rsShadeB;' : ''} diffuseColor.rgb = rs_srgb2lin(rs_shade(rs_lin2srgb(diffuseColor.rgb), rsS)); }`,
        );
    };
    m.customProgramCacheKey = () => `rsShade${hasUv ? 1 : 0}|${prevKey()}`;
    m.needsUpdate = true;
  }
  const u = m.userData.rsShade;
  u.A.value.copy(vec(a));
  u.B.value.copy(vec(b ?? a));
  u.S.value = b ? 1 : 0;
}

/** Per-tree (species = its collection) shade store in localStorage, so shade never carries over when switching trees. */
const SHADE_STORE = 'rs.treeShade.v1';
type ShadeStore = Record<string, ShadeSettings>;
function readStore(): ShadeStore {
  try {
    const raw = localStorage.getItem(SHADE_STORE);
    const s: ShadeStore = raw ? JSON.parse(raw) : {};
    // One-time seed: Darcy's Sitka spruce values (from the 2026-10-24 screenshots; Darken is stored negative).
    if (!raw && !s.sitkaspruce) {
      s.sitkaspruce = {
        shade: {
          leaf: { brightness: -0.125, saturation: 0.49, hue: 6.56, value: -0.255 },
          bark: { brightness: 0, saturation: 0.03, hue: -2.19, value: -0.05 },
        },
      };
      localStorage.setItem(SHADE_STORE, JSON.stringify(s));
    }
    return s;
  } catch {
    return {};
  }
}
/** Saved shade for a tree, else the species defaults (0.1.77), else neutral (all 0, default variety/variants). */
export function loadTreeShade(treeKey: string): Required<ShadeSettings> {
  const v = readStore()[treeKey] ?? {};
  return { shade: v.shade ?? speciesShadeDefaults(treeKey), shadeVariety: v.shadeVariety ?? DEFAULT_VARIETY, shadeVariants: v.shadeVariants ?? DEFAULT_VARIANTS };
}
export function saveTreeShade(treeKey: string, s: ShadeSettings) {
  try {
    const st = readStore();
    st[treeKey] = { shade: s.shade ?? {}, shadeVariety: s.shadeVariety ?? DEFAULT_VARIETY, shadeVariants: s.shadeVariants ?? DEFAULT_VARIANTS };
    localStorage.setItem(SHADE_STORE, JSON.stringify(st));
  } catch {
    /* storage unavailable: shade stays in memory only */
  }
}


/** Moss source RGB is sRGB; its alpha stores the baked coverage, not transparency.
 *  Recompose in sRGB just like moss_shade/_moss_bake. No inverse of a clipped baked tint. */
export function applyMossShade(mat: THREE.MeshStandardMaterial, a: Shade, barkShade: Shade = DEFAULT_SHADE) {
  const d = mat.userData;
  if (!d.rsMossSources) return;
  if (!d.rsMossUniforms) {
    const u = { shade: { value: vec(a) }, barkShade: { value: vec(barkShade) }, bark: { value: d.rsMossSources.bark }, moss: { value: d.rsMossSources.moss } };
    d.rsMossUniforms = u;
    const prev = mat.onBeforeCompile;
    const prevKey = mat.customProgramCacheKey.bind(mat);
    mat.onBeforeCompile = (sh, r) => {
      prev.call(mat, sh, r);
      sh.uniforms.rsMossShade = u.shade;
      sh.uniforms.rsMossBarkShade = u.barkShade;
      sh.uniforms.rsMossBark = u.bark;
      sh.uniforms.rsMossSource = u.moss;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\n${GLSL}\nuniform vec4 rsMossShade; uniform vec4 rsMossBarkShade; uniform sampler2D rsMossBark; uniform sampler2D rsMossSource;`)
        .replace('#include <map_fragment>', `#include <map_fragment>
#ifdef USE_MAP
        { vec4 moss = texture2D(rsMossSource, vMapUv);
          // Apply the same live bark adjustment as the exposed upper trunk, BEFORE blending moss.
          vec3 bark = rs_shade(texture2D(rsMossBark, vMapUv).rgb, rsMossBarkShade);
          vec3 rgb = max(mix(bark, rs_shade(moss.rgb, rsMossShade), moss.a), vec3(0.03));
          diffuseColor.rgb = diffuse * rs_srgb2lin(rgb); }
#endif
`);
    };
    mat.customProgramCacheKey = () => `rsMossLive2|${prevKey()}`;
    mat.needsUpdate = true;
  }
  d.rsMossUniforms.shade.value.copy(vec(a));
  d.rsMossUniforms.barkShade.value.copy(vec(barkShade));
}
