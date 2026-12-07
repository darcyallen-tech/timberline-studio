/** Export-time texture downscale setting (per asset; library/{asset}/export_options.json). */
export type DownscaleSize = 512 | 1024 | 2048;
export type TexDownscale = { enabled: boolean; size: DownscaleSize };
export const DOWNSCALE_SIZES: DownscaleSize[] = [512, 1024, 2048];

/** Suggested size per category: Rocks 1024, Trees 2048, Foliage / Bushes / Grass 512. */
export function suggestedDownscaleSize(category: string | null | undefined): DownscaleSize {
  const c = String(category ?? '').toLowerCase();
  if (c === 'trees' || c === 'snags') return 2048;
  if (/(foliage|bush|grass|shrub|fern)/.test(c)) return 512;
  return 1024;
}

/** Default is OFF: unchecked keeps the original resolution (byte-identical exports). */
export function defaultDownscale(category: string | null | undefined): TexDownscale {
  return { enabled: false, size: suggestedDownscaleSize(category) };
}

export function normalizeDownscale(raw: unknown, category: string | null | undefined): TexDownscale {
  const d = defaultDownscale(category);
  const r = raw && typeof raw === 'object' ? (raw as { enabled?: unknown; size?: unknown }) : {};
  const size = DOWNSCALE_SIZES.includes(Number(r.size) as DownscaleSize) ? (Number(r.size) as DownscaleSize) : d.size;
  return { enabled: r.enabled === true, size };
}