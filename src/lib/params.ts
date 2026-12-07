import { applyRockSize, resolveRockSizing } from './rockSizing';
import type { RockParams, RockShape } from '../types/api';

export const PRESETS: RockParams['preset'][] = [
  'river_round_granite',
  'volcanic',
  'shale_slab',
  'cliff_overhang',
  'lumpy_boulder',
  'faceted_chunk',
];

export const PRESET_LABELS: Record<RockParams['preset'], string> = {
  river_round_granite: 'River Round Granite',
  volcanic: 'Volcanic',
  shale_slab: 'Shale Slab',
  cliff_overhang: 'Cliff Overhang',
  lumpy_boulder: 'Lumpy Boulder',
  faceted_chunk: 'Faceted Chunk',
};

export const SHAPES: RockShape[] = [
  'boulder',
  'slab',
  'columnar_basalt',
  'talus',
  'tor',
  'split_boulder',
  'cliff_chunk',
  'spire',
  'stepped_block',
  'stacked_ledge',
  'pebble_pile',
  'boulder_cluster',
  'rubble_scatter',
];

export const SHAPE_LABELS: Record<RockShape, string> = {
  boulder: 'Boulder',
  slab: 'Slab (layers)',
  columnar_basalt: 'Columnar Basalt',
  talus: 'Talus',
  tor: 'Tor (stacked blocks)',
  split_boulder: 'Split Boulder',
  cliff_chunk: 'Cliff Chunk',
  spire: 'Spire',
  stepped_block: 'Stepped Block',
  stacked_ledge: 'Stacked Ledge',
  pebble_pile: 'Pebble Pile',
  boulder_cluster: 'Boulder Cluster',
  rubble_scatter: 'Rubble Scatter',
};

/** Shape menu groups (by what each form is): one rock, a loose pile, or a built/jointed stack. */
export const SHAPE_GROUPS: { label: string; shapes: RockShape[] }[] = [
  { label: 'Single rock', shapes: ['boulder', 'split_boulder', 'cliff_chunk', 'spire'] },
  { label: 'Pile', shapes: ['talus', 'pebble_pile', 'boulder_cluster', 'rubble_scatter'] },
  { label: 'Built stack', shapes: ['slab', 'columnar_basalt', 'tor', 'stepped_block', 'stacked_ledge'] },
];

/** Human name for a library slug. A copy suffix is dropped only when the library recorded it as dedupe
 *  (name.json dedupeBase); otherwise nothing is stripped, so 'Ledge_2_3' stays "Ledge 2 3". */
export function prettyRockName(slug: string | null | undefined, dedupeBase?: string | null): string {
  if (!slug) return '';
  let s = String(dedupeBase || slug).replace(/\s*\(unsaved\)$/, '');
  s = s.replace(/^rock_/i, '');
  // Auto names end in the seed ('rock_boulder_s42'): drop only a trailing _s<digits>, nothing else.
  s = s.replace(/_s\d+$/i, '');
  const words = s.split(/[_\s-]+/).filter(Boolean);
  if (!words.length) return String(slug);
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** Thin shapes become slivers at high overhang (Modder, 2026-10-23): cap the slider. */
export const OVERHANG_CAP: Partial<Record<RockShape, number>> = { slab: 0.4, talus: 0.4 };

export function overhangMax(shape: RockShape | undefined): number {
  return OVERHANG_CAP[shape ?? 'boulder'] ?? 1;
}

/** Bury depth range (metres). Matches rock_exporter/param_schema.json / export_rock.py. */
export const BURY_DEPTH_MIN = -20.0;
export const BURY_DEPTH_MAX = 2.0;

export function defaultParams(): RockParams {
  return applyRockSize({
    seed: 42,
    preset: 'river_round_granite',
    size_x: 1.0,
    size_y: 1.0,
    size_z: 1.0,
    smooth_jagged: 0.45,
    rock_style: 'jagged',
    jagged_slabs: 'auto',
    sharp_angle: 30,
    overhang: 0.0,
    cracks: 0.25,
    face_budget: 5000,
    bury_depth: 0,
    slope_deg: 0,
    shape: 'boulder',
    piece_count: 0,
    split_angle: 12,
    cluster_spread: 0.5,
    texture_res: 1024,
    bake_samples: 24,
  }, 'medium');
}

/** Ensure loaded params always have bury_depth (legacy assets may omit it). */
export function normalizeParams(
  raw: Partial<RockParams> | null | undefined,
): RockParams {
  const base = defaultParams();
  if (!raw) return base;
  const merged: RockParams = { ...base, ...raw };
  // legacy rocks (saved before 0.1.65) have no rock_style: keep them classic so re-exports are unchanged
  merged.rock_style = raw.rock_style === 'jagged' || raw.rock_style === 'classic' ? raw.rock_style : 'classic';
  merged.jagged_slabs = raw.jagged_slabs === 'on' || raw.jagged_slabs === 'off' ? raw.jagged_slabs : 'auto';
  const sa = Number(raw.sharp_angle);
  merged.sharp_angle = Number.isFinite(sa) ? Math.max(10, Math.min(60, sa)) : 30;
  if (!raw.size_base) {
    delete merged.size_base; delete merged.size_variation; delete merged.size_defaults;
    if (!raw.size_category) delete merged.size_category;
    merged.auto_sink = raw.auto_sink ?? false;
    merged.size_x = raw.size_x ?? 1; merged.size_y = raw.size_y ?? 1; merged.size_z = raw.size_z ?? 1;
    merged.bury_depth = raw.bury_depth ?? 0;
  }
  if (typeof merged.bury_depth !== 'number' || Number.isNaN(merged.bury_depth)) {
    merged.bury_depth = 0;
  } else {
    merged.bury_depth = Math.min(
      BURY_DEPTH_MAX,
      Math.max(BURY_DEPTH_MIN, merged.bury_depth),
    );
  }
  if (!SHAPES.includes(merged.shape as RockShape)) merged.shape = 'boulder';
  merged.piece_count = Math.max(0, Math.min(16, Math.round(Number(merged.piece_count) || 0)));
  const gap = Number(merged.split_gap);
  if (merged.split_gap == null || !Number.isFinite(gap)) delete merged.split_gap; // auto
  else merged.split_gap = Math.max(0, Math.min(0.3, gap));
  const ang = Number(merged.split_angle);
  merged.split_angle = Number.isFinite(ang) ? Math.max(0, Math.min(30, ang)) : 12;
  const cs = Number(merged.cluster_spread);
  merged.cluster_spread = Number.isFinite(cs) ? Math.max(0, Math.min(1, cs)) : 0.5;
  merged.overhang = Math.min(overhangMax(merged.shape), Math.max(0, merged.overhang));
  return resolveRockSizing(merged);
}

export function assetNameFromParams(p: RockParams): string {
  const base = p.name?.trim() || `rock_${p.preset}_s${p.seed}`;
  return base.replace(/[<>:"/\\|?*\s]+/g, '_');
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 1_000_001);
}
