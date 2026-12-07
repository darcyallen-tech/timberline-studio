/** Optional style line from a content pack. Empty means the foliage tree's own suffix. */
let extra = '';
export function setStyleSuffix(s: string | null | undefined) {
  extra = String(s || '').trim();
}
export function styleSuffix(fallback: string) {
  return extra || fallback;
}
