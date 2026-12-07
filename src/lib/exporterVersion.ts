/**
 * Exporter version helpers for the checks-bar chip (0.1.70). Versions may carry a letter suffix ("2.8.8f"): the numeric
 * parts compare first, then the suffix ("" < "a" < ... < "f"). The 0.1.69 chip dropped the suffix on both sides, so the
 * build-time current version was "" and every tree_exporter manifest showed "old exporter".
 */
export type ParsedVersion = { nums: number[]; suffix: string };

/** Version from an exporter source line / manifest value, e.g. 'VERSION = "tree_exporter v2.8.8f"' -> "2.8.8f". */
export const VERSION_RE = /^(\d+(?:\.\d+)*)([a-z]*)$/i;
/** Manifest "exporter" value: name + version, e.g. "tree_exporter v2.8.8f" -> ["tree_exporter", "2.8.8f"]. */
export const MANIFEST_EXPORTER_RE = /^(\S+)\s+v(\d+(?:\.\d+)*[a-z]*)\b/i;

export function parseVersion(v: string): ParsedVersion | null {
  const m = VERSION_RE.exec(String(v ?? '').trim());
  return m ? { nums: m[1].split('.').map(Number), suffix: m[2].toLowerCase() } : null;
}

/** <0 when a is older than b, 0 equal, >0 newer. Unparseable versions compare as equal to nothing (NaN-free). */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d;
  }
  return x.suffix === y.suffix ? 0 : x.suffix < y.suffix ? -1 : 1;
}

export type ExporterChip = { label: string; name: string | null; version: string | null; current: string; old: boolean; title: string };

/** Chip for a manifest's exporter string against the current versions read from the exporters at build time. */
export function exporterChip(exporter: unknown, current: Record<string, string>): ExporterChip {
  const ex = String(exporter ?? '').trim();
  const mm = MANIFEST_EXPORTER_RE.exec(ex);
  const name = mm ? mm[1] : null;
  const version = mm ? mm[2] : null;
  const cur = name ? current[name] ?? '' : '';
  const old = !mm || !cur || compareVersions(version as string, cur) < 0;
  const title = old
    ? cur
      ? `Manifest is from an exporter older than the current ${name} v${cur}; some checks or bark normal/MGA may be missing.`
      : `Current version of ${name ?? 'this exporter'} unknown to this build; cannot confirm the manifest is current.`
    : `Current ${name} v${cur}`;
  return { label: ex || 'unknown exporter', name, version, current: cur, old, title };
}
