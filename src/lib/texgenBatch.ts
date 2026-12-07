/** Batch generation planning and the session slot gallery. Pure: no React, no generation. */

export const BATCH_COUNTS = [1, 2, 4, 8] as const;
export type BatchCount = (typeof BATCH_COUNTS)[number];

export function normalizeBatchCount(value: unknown): BatchCount {
  const n = Number(value);
  return n === 2 || n === 4 || n === 8 ? n : 1;
}

export function batchProgressLabel(index: number, total: number): string {
  if (total <= 1) return 'Generating\u2026';
  return `Generating ${index} / ${total}...`;
}

/** First seed is the one the user asked for. Later runs get distinct random seeds. */
export function distinctSeeds(count: number, first: number, next: () => number): number[] {
  const total = normalizeBatchCount(count);
  const seeds = [first];
  const seen = new Set<number>([first]);
  let guard = 0;
  while (seeds.length < total && guard < 10000) {
    guard += 1;
    const seed = next();
    if (!Number.isFinite(seed) || seen.has(seed)) continue;
    seen.add(seed);
    seeds.push(seed);
  }
  return seeds;
}

export type BatchRunPlan = {
  index: number;
  total: number;
  seed: number;
  /** Prompt Rewriter (and reference vision) run on this pass. */
  useRewriter: boolean;
  useReference: boolean;
  progressLabel: string;
};

/**
 * When rewrite-first-only is on and the batch is larger than one, run 1 keeps
 * the rewriter and reference photo. Runs 2..N turn both off so they reuse the
 * caption and embeddings cached by run 1.
 * MOSS passes `referenceAttached` only while Prompt Rewriter is on. Klein and
 * SD still use this to limit a look reference to run 1. `mossRunArgs` is the
 * MOSS sample-arg gate: a reference photo cannot turn the rewriter on.
 */
export function planBatchRuns(input: {
  count: number;
  seeds: number[];
  rewriteFirstOnly: boolean;
  rewriterEnabled: boolean;
  referenceAttached: boolean;
}): BatchRunPlan[] {
  const total = Math.min(normalizeBatchCount(input.count), input.seeds.length);
  const skipLater = input.rewriteFirstOnly && total > 1 && (input.rewriterEnabled || input.referenceAttached);
  return input.seeds.slice(0, total).map((seed, i) => {
    const first = i === 0;
    const quiet = skipLater && !first;
    return {
      index: i + 1,
      total,
      seed,
      useRewriter: quiet ? false : input.rewriterEnabled,
      useReference: quiet ? false : input.referenceAttached,
      progressLabel: batchProgressLabel(i + 1, total),
    };
  });
}

/** MOSS sample flags for one batch run. The rewriter checkbox wins over the photo and over first-run-only. */
export function mossRunArgs(plan: { useRewriter: boolean; useReference: boolean }, referencePath: string): { enhancer: boolean; reference: string | null } {
  const path = (referencePath || '').trim();
  if (!plan.useRewriter) return { enhancer: false, reference: null };
  if (!plan.useReference || !path) return { enhancer: true, reference: null };
  return { enhancer: true, reference: path };
}

export function slotGalleryKey(target?: { collectionId?: string; slotId?: string } | null): string {
  if (target?.slotId) return `biome:${target.collectionId || ''}:${target.slotId}`;
  return 'standalone';
}

export function galleryForSlot<T extends { slotKey: string }>(items: readonly T[], slotKey: string): T[] {
  return items.filter((item) => item.slotKey === slotKey);
}

export function latestForSlot<T extends { slotKey: string }>(items: readonly T[], slotKey: string): T | null {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].slotKey === slotKey) return items[i];
  }
  return null;
}

/** Keep the newest `limit` shots for the slot the new shot belongs to. */
export function rememberShot<T extends { slotKey: string }>(items: readonly T[], shot: T, limit = 32): T[] {
  const next = [...items, shot];
  let count = 0;
  for (const item of next) if (item.slotKey === shot.slotKey) count += 1;
  if (count <= limit) return next;
  let dropped = false;
  return next.filter((item) => {
    if (!dropped && item.slotKey === shot.slotKey) {
      dropped = true;
      return false;
    }
    return true;
  });
}
