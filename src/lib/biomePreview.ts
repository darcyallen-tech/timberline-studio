import type { BiomeSlot } from './biomes';
import type { TextureSetInfo } from '../types/api';

export type PreviewLayerId = 'plains' | 'forest' | 'shore' | 'talus' | 'cliff' | 'alpine';
export type TerrainPresetId = 'diorama' | 'hills' | 'canyon' | 'coast';

export type PreviewLayerDef = {
  id: PreviewLayerId;
  label: string;
  hint: string;
  /** Default matte RGB fallback (0..255) when no slot/texture is mapped. */
  fallbackRgb: [number, number, number];
  /** Priority-ordered tokens matched against slot role, label, and target. */
  matchTokens: string[];
};

export const PREVIEW_LAYERS: readonly PreviewLayerDef[] = [
  {
    id: 'plains',
    label: 'Plains / Grass',
    hint: 'Flat lowlands & valleys',
    fallbackRgb: [112, 134, 84],
    matchTokens: ['grass', 'ground', 'steppe', 'dry_grass', 'meadow', 'wetland', 'marsh', 'plains', 'pasture', 'soil'],
  },
  {
    id: 'forest',
    label: 'Forest / Moss',
    hint: 'Wooded hills & duff patches',
    fallbackRgb: [78, 96, 62],
    matchTokens: ['forest', 'moss', 'duff', 'needle', 'pine', 'fern', 'marsh', 'wetland', 'meadow'],
  },
  {
    id: 'shore',
    label: 'Shore / Bed',
    hint: 'Riverbank, beach & shallow bed',
    fallbackRgb: [164, 150, 122],
    matchTokens: ['beach', 'cobble_beach', 'bank', 'riverbed', 'underwater_sand', 'underwater_cobbles', 'silt', 'tidal', 'dunes', 'desert_sand', 'sand', 'shore', 'mud'],
  },
  {
    id: 'talus',
    label: 'Talus / Gravel',
    hint: 'Mid slopes & rocky foothills',
    fallbackRgb: [130, 124, 114],
    matchTokens: ['talus', 'scree', 'gravel', 'fellfield', 'rubble', 'cobble', 'slope', 'dirt'],
  },
  {
    id: 'cliff',
    label: 'Cliff / Bedrock',
    hint: 'Steep mountain faces (>36°)',
    fallbackRgb: [104, 106, 112],
    matchTokens: ['bedrock', 'weathered', 'cliff', 'rock', 'granite', 'basalt', 'stone'],
  },
  {
    id: 'alpine',
    label: 'Alpine / Snow',
    hint: 'High ridges & summit ledges',
    fallbackRgb: [218, 224, 232],
    matchTokens: ['snow', 'snow_breakup', 'ice', 'glacier', 'alpine', 'fellfield'],
  },
] as const;

export const TERRAIN_PRESETS: readonly { id: TerrainPresetId; label: string }[] = [
  { id: 'diorama', label: 'Mountains, Hills & Plains' },
  { id: 'hills', label: 'Rolling Hills & Valley' },
  { id: 'canyon', label: 'Steep Canyon & Cliffs' },
  { id: 'coast', label: 'Coastal Cove & Ridge' },
] as const;

export type LayerAssignment = {
  layerId: PreviewLayerId;
  slotId: string | null;
  slotLabel: string | null;
  texturePath: string | null;
  sourceKind: 'candidate' | 'source' | 'placeholder';
  fallbackRgb: [number, number, number];
};

export type LayerWeights = Record<PreviewLayerId, number>;

export type BlendOptions = {
  snowlineM: number; // 12..28 m (default 19)
  softness: number;  // 0.15..1.0 (default 0.5)
  hasWater: boolean;
  hasAlpine: boolean;
};

function hash2(ix: number, iz: number, seed: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7 + seed * 19.19) * 43758.5453123;
  return n - Math.floor(n);
}

function noise2(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function fbm2(x: number, z: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(x * freq, z * freq, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

function ridge2(x: number, z: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.62;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise2(x * freq, z * freq, seed + i * 47) * 2 - 1);
    // Gentle power and a faster octave fade: ridges stay broad instead of needle-like.
    const shaped = Math.pow(Math.max(0, n), 1.28);
    sum += amp * shaped;
    norm += amp;
    amp *= 0.38;
    freq *= 1.72;
  }
  return norm > 0 ? sum / norm : 0;
}

function smoothstep(a: number, b: number, x: number): number {
  if (Math.abs(b - a) < 1e-6) return x >= b ? 1 : 0;
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Unsmoothed height. sampleTerrainHeight averages this with its neighbours. */
function sampleTerrainHeightRaw(
  nx: number,
  nz: number,
  preset: TerrainPresetId,
  seed: number,
): number {
  const macro = fbm2(nx * 1.7 + 3.1, nz * 1.7 - 1.7, seed, 4);
  const detail = fbm2(nx * 3.6 - 4.2, nz * 3.6 + 2.8, seed + 9, 2) - 0.5;
  const crag = ridge2(nx * 1.45 + 1.4, nz * 1.45 - 2.3, seed + 5, 3);

  if (preset === 'hills') {
    const riverX = 0.22 * Math.sin(nz * 2.4 + 0.4) - 0.15;
    const riverDist = Math.abs(nx - riverX);
    const riverCut = (1 - smoothstep(0.1, 0.42, riverDist)) * 4.6;
    const hills = 3.2 + macro * 10.4 + Math.max(0, nx + 0.2) * 3.6 + detail * 0.45;
    return hills - riverCut;
  }

  if (preset === 'canyon') {
    const gorgeX = 0.18 * Math.sin(nz * 2.2);
    const d = Math.abs(nx - gorgeX);
    const wall = smoothstep(0.16, 0.62, d);
    const plateau = 13.2 + crag * 4.4 + detail * 0.35;
    const floor = -1.6 + macro * 1.1;
    return floor + (plateau - floor) * wall;
  }

  if (preset === 'coast') {
    // Cove in front-left (-x, +z), coastal ridge in back-right (+x, -z)
    const shoreLine = 0.25 * Math.sin(nx * 2.3) - 0.05;
    const inland = smoothstep(-0.35, 0.62, -nz + shoreLine + nx * 0.28);
    const coveDepth = -3.2 * (1 - inland);
    const ridge = inland * (4.8 + macro * 7.4 + crag * 5.6 * smoothstep(0.22, 1.05, inland));
    return coveDepth + ridge + detail * 0.32;
  }

  // Default 'diorama': Mountains (back-left), Hills (mid), Plains + winding stream (front-right)
  const mtnDist = Math.hypot((nx + 0.42) * 0.92, (nz + 0.42) * 0.92);
  const mtnMask = 1 - smoothstep(0.08, 1.05, mtnDist);
  const mountain = mtnMask * mtnMask * (15.5 + crag * 6.2);

  const hillDist = Math.hypot((nx - 0.34) * 0.95, (nz + 0.18) * 0.95);
  const hillMask = 1 - smoothstep(0.12, 1.05, hillDist);
  const hills = hillMask * (5.8 + macro * 5.2);

  const plains = 2.6 + macro * 2.1 + detail * 0.35;

  // Winding river/cove in front-right (+x, +z)
  const riverCenter = 0.36 + 0.16 * Math.sin(nx * 2.4 - 0.5);
  const riverDist = Math.abs(nz - riverCenter);
  const riverMask = (1 - smoothstep(0.1, 0.42, riverDist)) * smoothstep(-0.65, 0.15, nx + 0.35);
  const riverCut = riverMask * 4.8;

  return plains + hills + mountain - riverCut;
}

/**
 * Deterministic miniature terrain height in metres over normalized coords nx, nz in [-1, 1].
 * A short average pass rounds ridgelines so cliffs, talus, grass, and snow read as landforms.
 * Water level is y = 0.
 */
export function sampleTerrainHeight(
  nx: number,
  nz: number,
  preset: TerrainPresetId = 'diorama',
  seed = 17,
): number {
  const span = 0.07;
  const center = sampleTerrainHeightRaw(nx, nz, preset, seed);
  const blur = (
    sampleTerrainHeightRaw(nx + span, nz, preset, seed) +
    sampleTerrainHeightRaw(nx - span, nz, preset, seed) +
    sampleTerrainHeightRaw(nx, nz + span, preset, seed) +
    sampleTerrainHeightRaw(nx, nz - span, preset, seed)
  ) * 0.25;
  return center * 0.58 + blur * 0.42;
}

/**
 * Compute normalized 6-layer weights for a terrain vertex.
 * Guarantees finite non-negative weights summing to 1.0.
 */
export function computeLayerWeights(
  heightM: number,
  slopeDeg: number,
  nx: number,
  nz: number,
  opts: BlendOptions,
  seed = 17,
): LayerWeights {
  const soft = Math.min(1, Math.max(0.15, opts.softness));
  const patch = fbm2(nx * 3.4 + 5.1, nz * 3.4 - 3.7, seed + 101, 3);
  const breakup = (patch - 0.5) * 4.0 * soft;

  // 1. Shore / bed (water basin + shoreline fringe)
  let wShore = opts.hasWater
    ? 1 - smoothstep(0.2 - 0.6 * soft, 2.3 + 1.6 * soft, heightM + breakup * 0.35)
    : 1 - smoothstep(-1.5, 0.8 + soft, heightM + breakup * 0.35);

  // 2. Cliff / bedrock on steep slopes (> 34 deg)
  const wCliff = smoothstep(32 - 8 * soft, 46 + 6 * soft, slopeDeg + breakup * 2.0);

  // 3. Talus / gravel on moderate slopes (20-38 deg) or high rocky foothills
  const slopeTalus =
    smoothstep(16 - 5 * soft, 27 + 4 * soft, slopeDeg + breakup * 1.5) * (1 - wCliff * 0.85);
  const highTalus = smoothstep(opts.snowlineM - 7.5, opts.snowlineM - 1.5, heightM + breakup) * 0.45;
  const wTalus = Math.min(1, Math.max(slopeTalus, highTalus)) * (1 - wShore * 0.7);

  // 4. Alpine / snow at high elevation, shed off steep cliffs
  const wAlpine = opts.hasAlpine
    ? smoothstep(opts.snowlineM - 2.2 * soft, opts.snowlineM + 3.2 * soft, heightM + breakup) *
      (1 - smoothstep(36, 52, slopeDeg))
    : 0;

  // 5. Remaining lowland/midland split between plains and forest/moss patches
  const remain = Math.max(0.001, 1 - Math.min(0.999, wShore * 0.9 + wCliff * 0.95 + wAlpine * 0.92 + wTalus * 0.7));
  const forestElev = smoothstep(2.0, 6.5, heightM) * (1 - smoothstep(14.5, 19.5, heightM));
  const forestPatch = smoothstep(0.38 - 0.14 * soft, 0.62 + 0.14 * soft, patch + forestElev * 0.18);
  const wForest = remain * forestPatch;
  const wPlains = remain * (1 - forestPatch);

  // Suppress shore on steep cliffs
  wShore *= 1 - wCliff * 0.7;

  const raw: LayerWeights = {
    plains: Math.max(0, wPlains),
    forest: Math.max(0, wForest),
    shore: Math.max(0, wShore),
    talus: Math.max(0, wTalus),
    cliff: Math.max(0, wCliff),
    alpine: Math.max(0, wAlpine),
  };
  const sum = raw.plains + raw.forest + raw.shore + raw.talus + raw.cliff + raw.alpine;
  if (sum <= 1e-6) {
    return { plains: 1, forest: 0, shore: 0, talus: 0, cliff: 0, alpine: 0 };
  }
  return {
    plains: raw.plains / sum,
    forest: raw.forest / sum,
    shore: raw.shore / sum,
    talus: raw.talus / sum,
    cliff: raw.cliff / sum,
    alpine: raw.alpine / sum,
  };
}

function slotTexture(
  slot: BiomeSlot,
  setById: Map<string, TextureSetInfo>,
  useSourceFallback: boolean,
): { path: string | null; kind: 'candidate' | 'source' | 'placeholder' } {
  const cand = slot.candidateSetId ? setById.get(slot.candidateSetId) : undefined;
  const candPath = cand?.albPath || cand?.previewPath || null;
  if (candPath) return { path: candPath, kind: 'candidate' };
  if (useSourceFallback && slot.source?.previewPath) {
    return { path: slot.source.previewPath, kind: 'source' };
  }
  return { path: null, kind: 'placeholder' };
}

function scoreSlotForLayer(slot: BiomeSlot, def: PreviewLayerDef, hasCandidate: boolean, hasSource: boolean): number {
  const role = (slot.role || '').toLowerCase();
  const label = (slot.label || '').toLowerCase();
  const target = (slot.target || '').toLowerCase();
  let best = -1;
  for (let i = 0; i < def.matchTokens.length; i++) {
    const tok = def.matchTokens[i];
    const prio = (def.matchTokens.length - i) * 10;
    if (role === tok) best = Math.max(best, prio + 60);
    else if (role.includes(tok)) best = Math.max(best, prio + 40);
    else if (label.includes(tok)) best = Math.max(best, prio + 25);
    else if (target.includes(tok)) best = Math.max(best, prio + 15);
  }
  if (best < 0) return -1;
  // Prefer slots that actually have a candidate texture assigned, then source snapshot
  if (hasCandidate) best += 60;
  else if (hasSource) best += 40;
  return best;
}

/**
 * Map a biome collection's slots to the 6 miniature preview layers.
 * Priority: manual override > best matching slot with candidate > best matching slot with source > placeholder.
 */
export function mapBiomeSlotsToLayers(
  slots: BiomeSlot[],
  setById: Map<string, TextureSetInfo>,
  opts: {
    useSourceFallback?: boolean;
    overrides?: Partial<Record<PreviewLayerId, string | null>>;
  } = {},
): Record<PreviewLayerId, LayerAssignment> {
  const useSource = opts.useSourceFallback !== false;
  const overrides = opts.overrides ?? {};
  const slotById = new Map(slots.map((s) => [s.id, s]));
  const result = {} as Record<PreviewLayerId, LayerAssignment>;
  const usedSlotIds = new Set<string>();

  for (const def of PREVIEW_LAYERS) {
    const ov = overrides[def.id];
    if (ov === null) {
      result[def.id] = {
        layerId: def.id,
        slotId: null,
        slotLabel: null,
        texturePath: null,
        sourceKind: 'placeholder',
        fallbackRgb: def.fallbackRgb,
      };
      continue;
    }
    if (typeof ov === 'string' && slotById.has(ov)) {
      const s = slotById.get(ov)!;
      const tex = slotTexture(s, setById, useSource);
      result[def.id] = {
        layerId: def.id,
        slotId: s.id,
        slotLabel: s.label,
        texturePath: tex.path,
        sourceKind: tex.kind,
        fallbackRgb: def.fallbackRgb,
      };
      usedSlotIds.add(s.id);
      continue;
    }

    let bestSlot: BiomeSlot | null = null;
    let bestScore = -1;
    for (const s of slots) {
      const tex = slotTexture(s, setById, useSource);
      let sc = scoreSlotForLayer(s, def, tex.kind === 'candidate', tex.kind === 'source');
      if (sc < 0) continue;
      if (usedSlotIds.has(s.id)) sc -= 400; // reuse a slot only when no other slot matches this layer
      if (sc > bestScore) {
        bestScore = sc;
        bestSlot = s;
      }
    }

    if (bestSlot) {
      const tex = slotTexture(bestSlot, setById, useSource);
      usedSlotIds.add(bestSlot.id);
      result[def.id] = {
        layerId: def.id,
        slotId: bestSlot.id,
        slotLabel: bestSlot.label,
        texturePath: tex.path,
        sourceKind: tex.kind,
        fallbackRgb: def.fallbackRgb,
      };
    } else {
      result[def.id] = {
        layerId: def.id,
        slotId: null,
        slotLabel: null,
        texturePath: null,
        sourceKind: 'placeholder',
        fallbackRgb: def.fallbackRgb,
      };
    }
  }

  return result;
}
