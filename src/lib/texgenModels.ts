/**
 * Texture generator model registry (texgen/models.json, served by texgen_service.py `models`).
 * Per-use-case default model is user-level (localStorage); with no choice saved, the registry's suggested model is used.
 * Pure helpers (no React) so the panel and Settings > Models share them.
 */
export type TexgenUseCase = 'surface' | 'foliage';
export type TexgenModelCaps = { t2i: boolean; reference: boolean; referenceVia?: 'ip-adapter' | 'image' | 'prompt-rewriter'; tile: boolean; controlnet: boolean; negativePrompt?: boolean };
export type TexgenDownload = { state: 'starting' | 'downloading' | 'done' | 'error' | 'cancelled' | 'interrupted'; bytes: number; total: number; pct: number; error?: string | null; running?: boolean };
export type TexgenModel = {
  id: string; name: string; runner: string; sizeGB: number; licence: string; vramGB: number; path: string; installDir?: string;
  source?: { type: string; repo: string; allow?: string[] }; capabilities: TexgenModelCaps; suggestedFor: TexgenUseCase[];
  removable?: boolean; notes?: string; defaults?: { steps?: number; guidance?: number; ditMode?: string; schedule?: string; rewriterMode?: string }; externalWeights?: boolean;
  installed: boolean; runnerOk?: boolean; diskBytes?: number; download?: TexgenDownload | null; loaded?: boolean;
  loraInstalled?: boolean; loraPath?: string; loraDownload?: TexgenDownload | null;
  ramCheck?: { level: 'ok' | 'warn' | 'block'; reason: string; totalGB: number; availableGB: number; needTotalGB: number; minTotalGB: number; needFreeGB: number; minFreeGB: number; projectedPct: number };
  memory?: { loadRamGB?: number; ramTotalMinGB?: number; ramTotalGB?: number; ramFreeMinGB?: number; ramFreeGB?: number; ceilingPct?: number; residentFreeGB?: number };
};
export type TexgenModelList = { ok: boolean; error?: string; useCases: Record<TexgenUseCase, { label: string; suggested: string; presetSuggested?: Record<string, string> }>; models: TexgenModel[]; registry?: string };

const KEY = 'rs.texgen.modelDefaults';
export const FALLBACK_MODEL: Record<TexgenUseCase, string> = { surface: 'sd15', foliage: 'flux2-klein-4b' };
const FALLBACK_PRESET: Record<string, string> = { ground: 'flux2-klein-4b' };

export function loadModelDefaults(): Partial<Record<TexgenUseCase, string>> {
  try { const o = JSON.parse(localStorage.getItem(KEY) || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}
export function saveModelDefaults(d: Partial<Record<TexgenUseCase, string>>) {
  try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* ignore */ }
  try { window.dispatchEvent(new Event('rs-texgen-models')); } catch { /* ignore */ }
}
/** Per-preset override first (models.json useCases.<uc>.presetSuggested, e.g. Ground -> Klein), then the mode's suggestion. Badge only; defaultModel keeps the per-mode suggestion. */
export const suggestedModel = (list: TexgenModelList | null, uc: TexgenUseCase, preset?: string) =>
  (preset && (list?.useCases?.[uc]?.presetSuggested?.[preset] ?? FALLBACK_PRESET[preset])) || (list?.useCases?.[uc]?.suggested ?? FALLBACK_MODEL[uc]);
/** Default for a mode: the saved choice if it is still installed, else the suggested model if installed, else SD1.5. */
export function defaultModel(list: TexgenModelList | null, uc: TexgenUseCase): string {
  const saved = loadModelDefaults()[uc];
  const ok = (id?: string) => !!id && (!list || list.models.some((m) => m.id === id && m.installed));
  if (ok(saved)) return saved as string;
  const sug = suggestedModel(list, uc);
  return ok(sug) ? sug : 'sd15';
}
export const fmtGB = (bytes?: number) => `${((bytes ?? 0) / 1e9).toFixed(2)} GB`;
