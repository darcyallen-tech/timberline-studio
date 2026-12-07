/** Foliage > Grass layer params (shape mirrors electron/grassBuild.cjs; presets come from main via grassPresets()). */
export type GrassKind = 'upright' | 'spreading' | 'sedge';
export type GrassRow = 'fresh' | 'olive' | 'straw';
export type GrassCell = {
  kind: GrassKind;
  blades: number;
  spread: number;
  hMin: number;
  hMax: number;
  droop: number;
  wMin: number;
  wMax: number;
  seedChance: number;
  jitter: number;
  dry: number;
  /** Tall tuft: full cell height above the ground line, clipped to its cell. */
  tall?: boolean;
  /** Balsamroot flower heads per blade (0-0.5). Region presets use it in one cell only (drifts). */
  flowerChance?: number;
};
export type GrassTint = { dark: string; light: string; trans: number };
export type GrassParams = {
  preset: string;
  label: string;
  name: string;
  seed: number;
  tints: Record<GrassRow, GrassTint>;
  cells: GrassCell[];
  width: number;
  height: number;
  density: number;
  lodDistance: number;
  region?: string;
  /** Tall-tuft option: no drawing below the ground line + root collar, so all 9 tuft bottoms line up. */
  tallTufts?: boolean;
  /** Density thins with elevation (valley 1.0 / mid 0.7 / subalpine 0.45), floored at minDensity. */
  elevation?: GrassElevation;
  minDensity?: number;
  /** 'strip' (default since 0.1.62, TF3 vanilla style: every card draws the whole square sheet) or legacy 'grid' 3x3 atlas. */
  layout?: 'strip' | 'grid';
  /** Strip sheet size in px (square). Default 1024. */
  sheetSize?: 1024 | 2048;
};
export type GrassElevation = 'valley' | 'mid' | 'subalpine';
export const ELEVATION_MULT: Record<GrassElevation, number> = { valley: 1, mid: 0.7, subalpine: 0.45 };
export const effectiveDensity = (p: GrassParams) => (p.elevation ? Math.min(16, Math.max(p.minDensity ?? 1, Math.round(p.density * ELEVATION_MULT[p.elevation] * 10) / 10)) : p.density);
export type GrassSlotInfo = { ok: boolean; error?: string; modRoot: string; materialsDir?: string; slots: string[]; count: number; cap: number; overCap: boolean; candidates: string[] };
export type GrassLuaCheck = { ok: boolean; items: { key: string; path: string | null; ok: boolean; problem: string | null }[] };
export type GrassDdsFile = { name: string; fmt: string; mips: number; fullChain?: boolean; bytes: number; endOk: boolean; l0: [number, number]; worst: number; alphaMaxErr: number | null };
export type GrassChecks = {
  bleed: { ok: boolean; texels: number; crossCell: number; darkFringe: number | null };
  alphaCut: { ok: boolean; cellsPassing: number; cellsNeeded?: number; cells: { r: number; c: number; pass: number; pct: number }[]; mipCoverage: number[] } | null;
  dds: { ok: boolean; files: GrassDdsFile[]; lines: string[] } | null;
  groundLine?: { ok: boolean; offsets: (number | null)[]; spread: number };
  /** Game files only: flipped vertically (roots on the top edge) + normal green inverted. */
  tf3?: { ok: boolean; flipped: boolean; normalGreenInverted: boolean; rootRowFromTop: number; fillPct: number; rootBandPct?: number };
  rootBand?: { ok: boolean; pct: number; max: number } | null;
  layout?: 'strip' | 'grid';
  size?: number;
  ms: number;
};
export type GrassBuildResult = { ok: boolean; stale?: boolean; error?: string; albedo?: Uint8Array; translucency?: Uint8Array; size?: number; checks?: GrassChecks };
export type GrassExportResult = { ok: boolean; error?: string; dir?: string; lua?: string; files?: string[]; checks?: GrassChecks; luaCheck?: GrassLuaCheck };
export const GRASS_ROWS: GrassRow[] = ['fresh', 'olive', 'straw'];
export const GRASS_KIND_LABEL: Record<GrassKind, string> = { upright: 'Upright bunchgrass', spreading: 'Spreading + seed heads', sedge: 'Short dry sedge tuft' };
/** Atlas cell bounds in px (512 atlas, 3x3). */
export const GRASS_COLS = [0, 171, 342, 512];
