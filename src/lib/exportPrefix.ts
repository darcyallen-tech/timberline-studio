/** Public export prefix. A loaded content pack can replace it (the PNW pack uses pnw_). */
export const DEFAULT_EXPORT_PREFIX = 'tl_';
export const DEFAULT_PROJECT_NAME = 'Terrain';
export const DEFAULT_COLLECTION_NAME = 'Main';

let active = DEFAULT_EXPORT_PREFIX;

export function sanitizeExportPrefix(p: string | null | undefined): string {
  const s = String(p ?? '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!s) return DEFAULT_EXPORT_PREFIX;
  return s.endsWith('_') ? s : `${s}_`;
}

export function setActiveExportPrefix(p: string | null | undefined) {
  active = sanitizeExportPrefix(p);
}

export function activeExportPrefix() {
  return active;
}

/** Prefix a new asset name. A stored pnw_ or tl_ token is rewritten to the active prefix. */
export function withExportPrefix(rest: string) {
  const body = String(rest || '').replace(/^(?:pnw_|tl_)/, '');
  return `${activeExportPrefix()}${body}`;
}
