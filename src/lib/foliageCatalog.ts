/**
 * Foliage tab > Bush / plant (0.1.19, P1): category + species chip logic over tree_exporter/presets/foliage/*.json
 * (the `catalog` returned by bush:presets). Pure functions only, so it can be unit-tested in Node.
 */
import type { FoliagePresetRecord } from '../types/api';

export type FoliageCat = 'shrubs' | 'dry_interior' | 'groundcover' | 'flowers' | 'ferns_wetland' | 'grass' | 'generic';
export const FOLIAGE_CATS: { id: FoliageCat; label: string }[] = [
  { id: 'shrubs', label: 'Shrubs' },
  { id: 'dry_interior', label: 'Dry Interior' },
  { id: 'groundcover', label: 'Groundcover' },
  { id: 'flowers', label: 'Flowers' },
  { id: 'ferns_wetland', label: 'Ferns & wetland' },
  { id: 'grass', label: 'Grass clumps' },
  { id: 'generic', label: 'Generic' },
];
export const RIG_LABEL: Record<string, string> = {
  cane_mound: 'Cane mound',
  spire_clump: 'Spire clump',
  upright_woody_shrub: 'Upright woody shrub',
  broadleaf_rosette: 'Broad-leaf rosette',
  fern_fountain: 'Fern fountain',
  mat: 'Mat',
  tussock: 'Tussock',
};
export const DEFAULT_CAT: FoliageCat = 'shrubs';
export const DEFAULT_PICK = 'salmonberry';

export type FoliageChip = { id: string; label: string; rigCode: string; rigLabel: string; ready: boolean; title: string; replaces: boolean };

/** Sentence-style title case as Kara's spec ("Oregon grape"): first letter upper, rest as written in the preset. */
export const chipLabel = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** A chip can preview/export only when its record is enabled AND the bush:presets IPC returned exporter params for it. */
export function toChip(r: FoliagePresetRecord, exportable: Set<string>): FoliageChip {
  const ready = !!r.enabled && r.status === 'ready' && exportable.has(r.id);
  const rigLabel = RIG_LABEL[r.rig] ?? r.rig;
  const pf = (r.tf3 as { pnw_flora?: { status?: string } } | undefined)?.pnw_flora;
  const replaces = pf?.status !== 'new';
  const title = `${chipLabel(r.display_name)} · ${r.rig_code} ${rigLabel}${ready ? '' : ' · coming soon (no generator yet)'}${replaces ? '' : ' · new flora asset'}${r.notes ? ` · ${r.notes}` : ''}`;
  return { id: r.id, label: chipLabel(r.display_name), rigCode: r.rig_code, rigLabel, ready, title, replaces };
}

const byLabel = (a: FoliageChip, b: FoliageChip) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' });

/** Species row: only the chosen category, A-Z, generics excluded (they have their own group). */
export function speciesChips(catalog: FoliagePresetRecord[], cat: FoliageCat, exportable: Set<string>): FoliageChip[] {
  if (cat === 'generic') return [];
  return catalog.filter((r) => !r.generic && r.category === cat).map((r) => toChip(r, exportable)).sort(byLabel);
}

/** Generic shapes: own group after a divider, A-Z. */
export function genericChips(catalog: FoliagePresetRecord[], exportable: Set<string>): FoliageChip[] {
  return catalog.filter((r) => r.generic || r.category === 'generic').map((r) => toChip(r, exportable)).sort(byLabel);
}

export function catOf(catalog: FoliagePresetRecord[], id: string): FoliageCat | null {
  const r = catalog.find((x) => x.id === id);
  if (!r) return null;
  return r.generic ? 'generic' : (r.category as FoliageCat);
}

/** Per-category memory of the last-picked species. Only ready picks are remembered (stubs are not clickable). */
export type CatMemory = Partial<Record<FoliageCat, string>>;
export function remember(mem: CatMemory, cat: FoliageCat, id: string): CatMemory {
  return { ...mem, [cat]: id };
}
/** What to select when switching to `cat`: the remembered pick if still ready, else the first ready chip, else null (keep current). */
export function pickForCat(catalog: FoliagePresetRecord[], cat: FoliageCat, mem: CatMemory, exportable: Set<string>): string | null {
  const chips = cat === 'generic' ? genericChips(catalog, exportable) : speciesChips(catalog, cat, exportable);
  const m = mem[cat];
  if (m && chips.some((c) => c.id === m && c.ready)) return m;
  return chips.find((c) => c.ready)?.id ?? null;
}

/** Muted line under the chips, like the Trees tab: "Salmonberry · Cane mound · next name Salmonberry_01". */
export function selectionLine(catalog: FoliagePresetRecord[], id: string, nextName: string): string {
  const r = catalog.find((x) => x.id === id);
  const label = r ? chipLabel(r.display_name) : chipLabel(id);
  const rig = r ? RIG_LABEL[r.rig] ?? r.rig : '';
  return [label, rig, `next name ${nextName}`].filter(Boolean).join(' · ');
}

export function readCatMemory(raw: string | null): CatMemory {
  try {
    const v = JSON.parse(raw || '{}');
    return v && typeof v === 'object' ? (v as CatMemory) : {};
  } catch {
    return {};
  }
}

/* ——— 0.1.27: friendlier chip filtering (search box + category tabs with counts + "Show coming soon" toggle) ——— */
export type ChipFilter = { tab: FoliageCat | 'all'; query: string; showSoon: boolean };
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** Match on name, id, rig name and category label, so "fern", "mat", "tussock" or "dry" all find something. */
export function chipMatches(r: FoliagePresetRecord, q: string): boolean {
  const t = norm(q.trim());
  if (!t) return true;
  const cat = FOLIAGE_CATS.find((c) => c.id === (r.generic ? 'generic' : r.category))?.label ?? '';
  const hay = norm(`${r.display_name} ${r.id} ${RIG_LABEL[r.rig] ?? r.rig} ${cat}`);
  return t.split(/\s+/).every((w) => hay.includes(w));
}
/** Ready-chip count per tab (what the tab label shows), honouring the search text. */
export function tabCounts(catalog: FoliagePresetRecord[], exportable: Set<string>, query: string, showSoon: boolean): Record<FoliageCat | 'all', number> {
  const out = { all: 0 } as Record<FoliageCat | 'all', number>;
  for (const c of FOLIAGE_CATS) out[c.id] = 0;
  for (const r of catalog) {
    if (!chipMatches(r, query)) continue;
    const ch = toChip(r, exportable);
    if (!ch.ready && !showSoon) continue;
    out[r.generic ? 'generic' : (r.category as FoliageCat)] += 1;
    out.all += 1;
  }
  return out;
}
/**
 * Chips to show: species (A-Z) and generic shapes (own group). A search looks across ALL categories (the tab is ignored
 * while typing, so nothing is hidden behind the wrong tab). Coming-soon stubs only when showSoon (then dimmed).
 */
export function filteredChips(catalog: FoliagePresetRecord[], f: ChipFilter, exportable: Set<string>): { species: FoliageChip[]; generic: FoliageChip[] } {
  const searching = f.query.trim().length > 0;
  const keep = (r: FoliagePresetRecord) => chipMatches(r, f.query) && (f.showSoon || toChip(r, exportable).ready);
  const isGen = (r: FoliagePresetRecord) => r.generic || r.category === 'generic';
  const inTab = (r: FoliagePresetRecord) => searching || f.tab === 'all' || (f.tab === 'generic' ? isGen(r) : !isGen(r) && r.category === f.tab);
  const rs = catalog.filter((r) => keep(r) && inTab(r));
  return {
    species: rs.filter((r) => !isGen(r)).map((r) => toChip(r, exportable)).sort(byLabel),
    generic: rs.filter(isGen).map((r) => toChip(r, exportable)).sort(byLabel),
  };
}
