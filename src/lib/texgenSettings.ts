import type { RockState } from './rockSurfacePrompt';
/**
 * Texture generator settings: what a generated library set stores in set.json (`generator`) so Regen can reopen the
 * generator with the exact same seed, prompt, preset and sliders. Pure (no imports) so node can test it directly.
 */
export type TexgenSettings = {
  version: 1;
  /** Optional chip breadcrumb. Old manual prompts remain unchanged. */
  rockBuilder?: RockState;
  rockExtra?: string;
  resultReference?: { path: string; seed: number };
  preset: string;
  subject: string;
  negExtra: string;
  seed: number;
  scale: number;
  tint: string;
  tintAmount: number;
  roughness: number;
  variation: number;
  steps: number;
  cfg: number;
  size: number;
  fast: boolean;
  normalStrength: number;
  heightContrast: number;
  /** AO cavity strength (1 = original derive). */
  aoStrength: number;
  fixMode: 'inpaint' | 'blend';
  /** Make tileable was applied after generating (Regen re-applies it). */
  madeTileable: boolean;
  /** Registry model id (texgen/models.json). Missing in older sets = SD1.5. */
  model?: string;
  /** Full prompt / negative actually sent (for reference; rebuilt from subject/negExtra). */
  prompt?: string;
  negative?: string;
  /** Foliage plant-picker breadcrumb (PlantPicker PickerState). Missing in older sets: double-click opens without it. */
  picker?: { picks: Record<string, { id?: string; custom?: string; more?: boolean }>; mods: Record<string, string[]>; modCustom: Record<string, string> };
};

export const DEFAULT_TEXGEN_SETTINGS: TexgenSettings = {
  version: 1, preset: 'cobble', subject: 'rounded granite cobblestones, grey and brown, tight joints', negExtra: '', seed: 1,
  scale: 1, tint: '#808080', tintAmount: 0, roughness: 0.7, variation: 0.5, steps: 25, cfg: 6.5, size: 512, fast: false,
  normalStrength: 3, heightContrast: 1.2, aoStrength: 1, fixMode: 'inpaint', madeTileable: false,
};

const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d);

/** Validate settings read back from set.json; unknown/missing fields fall back to defaults, valid values are kept exactly. */
export function normalizeTexgenSettings(x: unknown): TexgenSettings {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const D = DEFAULT_TEXGEN_SETTINGS;
  return {
    version: 1,
    ...(o.rockBuilder && typeof o.rockBuilder === 'object' && !Array.isArray(o.rockBuilder) ? { rockBuilder: o.rockBuilder as RockState } : {}),
    ...(o.resultReference && typeof o.resultReference === 'object' && typeof (o.resultReference as { path?: unknown }).path === 'string' && Number.isInteger((o.resultReference as { seed?: unknown }).seed) ? { resultReference: o.resultReference as { path: string; seed: number } } : {}),
    ...(typeof o.rockExtra === 'string' ? { rockExtra: o.rockExtra } : {}),
    preset: str(o.preset, D.preset),
    subject: str(o.subject, D.subject),
    negExtra: str(o.negExtra, D.negExtra),
    seed: Number.isInteger(o.seed) ? (o.seed as number) : D.seed,
    scale: num(o.scale, D.scale, 0.25, 1),
    tint: typeof o.tint === 'string' && /^#[0-9a-fA-F]{6}$/.test(o.tint) ? o.tint : D.tint,
    tintAmount: num(o.tintAmount, D.tintAmount, 0, 1),
    roughness: num(o.roughness, D.roughness, 0, 1),
    variation: num(o.variation, D.variation, 0, 1),
    steps: Math.round(num(o.steps, D.steps, 1, 50)),
    cfg: num(o.cfg, D.cfg, 1, 12),
    size: o.size === 768 ? 768 : 512,
    fast: o.fast === true,
    normalStrength: num(o.normalStrength, D.normalStrength, 0.1, 10),
    heightContrast: num(o.heightContrast, D.heightContrast, 0.1, 5),
    aoStrength: num(o.aoStrength, D.aoStrength, 0.5, 4),
    fixMode: o.fixMode === 'blend' ? 'blend' : 'inpaint',
    madeTileable: o.madeTileable === true,
    ...(typeof o.model === 'string' && /^[\w.-]+$/.test(o.model) ? { model: o.model } : {}),
    ...(typeof o.prompt === 'string' ? { prompt: o.prompt } : {}),
    ...(typeof o.negative === 'string' ? { negative: o.negative } : {}),
    ...(o.picker && typeof o.picker === 'object' && (o.picker as { picks?: unknown }).picks && typeof (o.picker as { picks?: unknown }).picks === 'object'
      ? { picker: { picks: (o.picker as { picks: never }).picks, mods: ((o.picker as { mods?: unknown }).mods ?? {}) as Record<string, string[]>, modCustom: ((o.picker as { modCustom?: unknown }).modCustom ?? {}) as Record<string, string> } } : {}),
  };
}
