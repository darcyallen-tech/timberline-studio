/** Tree shapeGuideParams name it 'randomness'; the guide editor slider and shapegen.py call it 'jitter'.
 *  Before this map the species value never reached the slider, so the family default (low_bush 0.5) showed instead of
 *  blackberry's 0.455. Exact value, no rounding. Pure, so node can test it. */
export function speciesToEditor<P extends { randomness?: number }>(p: P): Record<string, unknown> {
  const { randomness, ...rest } = p;
  return randomness != null ? { ...rest, jitter: randomness } : { ...rest };
}