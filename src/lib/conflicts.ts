/**
 * Plant-picker conflicts (Kara's data, modconflicts.py): a row lists the ids it excludes, one way (e.g. mod_season_winter
 * lists the ripe and seed states). The check is symmetric by reading the SAME row from either side: A clashes with B when
 * A.conflicts has B or B.conflicts has A. Nothing else (no keyword or label matching). Pure, so node can test it.
 */
export type ConflictNode = { id: string; conflicts?: string[] };

export function clashes(a: ConflictNode | null | undefined, b: ConflictNode | null | undefined): boolean {
  if (!a || !b || a.id === b.id) return false;
  return !!a.conflicts?.includes(b.id) || !!b.conflicts?.includes(a.id);
}

/** First active node that clashes with `o` (skip: ids that never grey `o` out, e.g. its own exclusive group). */
export function firstClash<T extends ConflictNode>(o: ConflictNode, active: Iterable<T | null | undefined>, skip: (id: string) => boolean = () => false): T | null {
  for (const n of active) if (n && n.id !== o.id && !skip(n.id) && clashes(o, n)) return n;
  return null;
}