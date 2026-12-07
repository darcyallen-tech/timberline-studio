/**
 * Per-slot biome tile size in metres. Transport Fever 3 terrain materials
 * set `detailSize = 1 / metres` in `.tmat.lua`.
 *
 * The range stays every integer from 2 m to 64 m. The ground-material
 * template and TEXTURE_GEN_PLAN use `1 / 12`. Role defaults are 12, 16
 * and 24, and the PNW alpine fellfield example is `1 / 16`. Nothing in
 * the repo lists a closed set of legal sizes, and saved plans already
 * store other integers inside this span (18 m, 30 m). Snapping to a
 * shorter list would reject those. Integer metres keep the manifest
 * formula as `1 / n`, from `1 / 2` down to `1 / 64`.
 */

export const TILE_SIZE_MIN = 2;
export const TILE_SIZE_MAX = 64;
export const TILE_SIZE_STEP = 1;

const TILE_24 = new Set(['rock', 'cliff', 'bedrock', 'weathered', 'granite', 'basalt', 'stone']);
const TILE_12 = new Set(['scree', 'sand', 'shore', 'beach', 'dune', 'dunes', 'cobble', 'gravel', 'talus', 'pebble', 'pebbles']);

export function roleTokens(role: string): string[] {
  return (role || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** Role-appropriate default: rock/cliff 24 m, scree/sand 12 m, ground/forest/dirt 16 m. */
export function defaultTileSizeMeters(role: string): number {
  const tokens = roleTokens(role);
  if (tokens.some((token) => TILE_24.has(token))) return 24;
  if (tokens.some((token) => TILE_12.has(token))) return 12;
  return 16;
}

export function clampTileSizeMeters(value: unknown, role = ''): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return defaultTileSizeMeters(role);
  return Math.min(TILE_SIZE_MAX, Math.max(TILE_SIZE_MIN, Math.round(n)));
}

export function slotTileSizeMeters(slot: { role?: string; tileSizeMeters?: number | null }): number {
  const custom = slot.tileSizeMeters;
  if (typeof custom === 'number' && Number.isFinite(custom)) return clampTileSizeMeters(custom, slot.role || '');
  return defaultTileSizeMeters(slot.role || '');
}

/**
 * Metres the 3D preview should tile with. A live slider value wins for
 * that slot; an unmapped layer uses the All control; both are clamped.
 */
export function previewTileMeters(
  slot: { role?: string; tileSizeMeters?: number | null } | null | undefined,
  liveMeters: number | null | undefined,
  placeholderMeters: number,
): number {
  if (slot) {
    if (typeof liveMeters === 'number' && Number.isFinite(liveMeters)) return clampTileSizeMeters(liveMeters, slot.role || '');
    return slotTileSizeMeters(slot);
  }
  return clampTileSizeMeters(placeholderMeters);
}

/** TF3 detailSize: Number((1 / tileSizeMeters).toFixed(6)), plus the formula string. */
export function detailSizeForMeters(meters: number): { value: number; formula: string } {
  const m = clampTileSizeMeters(meters);
  return { value: Number((1 / m).toFixed(6)), formula: `1 / ${m}` };
}
