export const AUTO_RETRIES = 6;
export const MAX_SEED = 2 ** 31 - 1;
/** Seed field text -> null (empty: random) or a whole seed 0..MAX_SEED. */
export function parseSeedInput(text: string | null | undefined): number | null {
  const t = String(text ?? '').trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return Math.min(MAX_SEED, Math.max(0, Math.floor(n)));
}
/** The seed the field shows after a result: the seed of the card that is now on screen. */
export function seedAfterResult(o: { requested: number; seedUsed?: number | null }): number {
  return o.seedUsed ?? o.requested;
}
/** Try 4 more seeds: sequential seeds after the card's seed, skipping a run of seeds already tried. */
export function moreSeeds(seed: number, tried: Iterable<number> = [], count = 4): number[] {
  const t = new Set(tried);
  let b = Math.min(MAX_SEED, seed + 1);
  while (t.has(b) && b < MAX_SEED) b++;
  return Array.from({ length: count }, (_, i) => Math.min(MAX_SEED, b + i));
}
export function generateSeed(o: { seed: number; seedEmpty?: boolean; seedLock: boolean; seedPicked: boolean; hasResult: boolean; rand: () => number }): { seed: number; retries: number } {
  // Generate Again is deterministic; only Reroll/dice or an explicitly empty field randomises.
  if (o.seedEmpty) return { seed: o.rand(), retries: o.hasResult || o.seedLock ? 0 : AUTO_RETRIES };
  return { seed: o.seed, retries: o.hasResult || o.seedLock ? 0 : AUTO_RETRIES };
}
