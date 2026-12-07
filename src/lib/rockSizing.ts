import type { RockParams, RockShape } from '../types/api';
import { withExportPrefix } from './exportPrefix';

export type RockSize = NonNullable<RockParams['size_category']>;
export const ROCK_SIZES: RockSize[] = ['small', 'medium', 'large', 'massive'];
export const ROCK_SIZE_METRES: Record<RockSize, number> = { small: 0.6, medium: 2, large: 5, massive: 12 };
const SINK: Record<RockSize, number> = { small: 0.08, medium: 0.12, large: 0.16, massive: 0.20 };
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round = (n: number) => Math.round(n * 1000) / 1000;
export function inferredRockSize(p: RockParams): RockSize {
  const n = Math.max(p.size_x, p.size_y, p.size_z);
  return n < 1 ? 'small' : n < 3.5 ? 'medium' : n < 8 ? 'large' : 'massive';
}
/** Independent deterministic draws; never touch the geometry generator's random stream. */
export function rockSizeFactors(seed: number, variation = 0.15): [number, number, number] {
  let state = (Math.trunc(seed) ^ 0x6c8e9cf5) >>> 0;
  const v = clamp(Number.isFinite(variation) ? variation : 0, 0, 0.35);
  const draw = () => { state = (state + 0x6D2B79F5) >>> 0; let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return 1 + ((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1) * v; };
  return [draw(), draw(), draw()];
}
function proportions(shape: RockShape | undefined): [number, number, number] {
  switch (shape) {
    case 'slab': return [1, 0.8, 0.3];
    case 'columnar_basalt': case 'spire': return [0.45, 0.45, 1];
    case 'cliff_chunk': return [1, 0.55, 0.85];
    case 'stacked_ledge': return [1, 0.7, 0.6];
    case 'pebble_pile': case 'rubble_scatter': case 'talus': return [1, 0.85, 0.35];
    default: return [1, 0.85, 0.75];
  }
}
export function resolveRockSizing(p: RockParams): RockParams {
  const q = { ...p };
  if (q.size_base?.length === 3 && q.size_base.every(n => Number.isFinite(n) && n > 0)) {
    const f = rockSizeFactors(q.seed, q.size_variation ?? 0);
    [q.size_x, q.size_y, q.size_z] = q.size_base.map((n, i) => round(clamp(n * f[i], 0.05, 50)));
    // Keep preset-generated dimensions in their selected class even at maximum variation.
    if (q.size_defaults && q.size_category && ROCK_SIZES.includes(q.size_category)) {
      const bounds: Record<RockSize, [number, number]> = { small: [0.05, 0.999], medium: [1, 3.499], large: [3.5, 7.999], massive: [8, 50] };
      const [lo, hi] = bounds[q.size_category]; const longest = Math.max(q.size_x, q.size_y, q.size_z);
      const scale = clamp(longest, lo, hi) / longest;
      [q.size_x, q.size_y, q.size_z] = [q.size_x, q.size_y, q.size_z].map(n => round(clamp(n * scale, 0.05, 50)));
    }
  }
  if (q.auto_sink) {
    const category = ROCK_SIZES.includes(q.size_category as RockSize) ? q.size_category! : inferredRockSize(q);
    // Scale by vertical size and cap at 35%: low slabs must not disappear underground.
    q.bury_depth = -round(clamp(q.size_z * SINK[category], 0, Math.min(20, q.size_z * 0.35)));
  }
  return q;
}
export function applyRockSize(p: RockParams, size: RockSize): RockParams {
  return resolveRockSizing({ ...p, size_category: size,
    size_base: proportions(p.shape).map(n => round(n * ROCK_SIZE_METRES[size])) as [number, number, number],
    size_variation: p.size_variation ?? 0.15, size_defaults: true, auto_sink: true });
}
export function updateRockSizing<K extends keyof RockParams>(p: RockParams, key: K, value: RockParams[K]): RockParams {
  let q = { ...p, [key]: value };
  if (key === 'bury_depth') q.auto_sink = false;
  if (key === 'size_variation' && !q.size_base) {
    q.size_base = [p.size_x, p.size_y, p.size_z]; q.size_defaults = false;
    q.size_category = q.size_category ?? inferredRockSize(q);
  }
  const axis = ['size_x', 'size_y', 'size_z'].indexOf(key as string);
  if (axis >= 0 && q.size_base) {
    q.size_base = [...q.size_base];
    q.size_base[axis] = Number(value) / rockSizeFactors(q.seed, q.size_variation ?? 0)[axis];
    q.size_defaults = false;
  }
  if (key === 'shape' && q.size_defaults && q.size_category) q = { ...applyRockSize(q, q.size_category), auto_sink: p.auto_sink, bury_depth: p.bury_depth };
  return resolveRockSizing(q);
}
/** Character is not always geology: do not call every Volcanic rock basalt. */
export function rockExportPrefix(p: RockParams): string {
  const type = p.preset === 'river_round_granite' ? 'granite' : p.preset === 'shale_slab' ? 'shale' : p.preset;
  return withExportPrefix(`rock_${type}_${p.shape ?? 'boulder'}_${p.size_category ?? inferredRockSize(p)}`);
}
