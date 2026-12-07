import { buildSpeciesEntry, defaultTreeUi, isLocked, labelFor, normKey, type TreeSpecies, type TreeUi } from './treeParams';

/**
 * Two-level species picker: group buttons -> species chips.
 * FAMILY is Modder's planned exporter family per group (keys not published yet) - edit here when they land.
 */
export const TREE_FAMILY: Record<string, string> = {
  // Modder's final family keys (2026-10-24).
  fir: 'fir',
  spruce: 'spruce',
  pine: 'pine',
  hemlock: 'hemlock',
  cedar: 'cedar',
  larch: 'larch',
  maple: 'spreading_broadleaf',
  oak: 'spreading_broadleaf',
  madrone: 'spreading_broadleaf',
  alder: 'clump_broadleaf',
  aspen: 'clump_broadleaf',
  cottonwood: 'tall_broadleaf',
  dogwood: 'clump_broadleaf', // v2.8.7 pacific_dogwood
  birch: 'clump_broadleaf', // confirmed by Modder (paper_birch, stem_count 1..4)
  willow: 'spreading_broadleaf', // 0.1.84 weeping_willow (exporter v2.9.0)
  palm: 'palm',
};
/** Per-species family overrides (e.g. vinemaple: 'clump_broadleaf' if Modder puts it there). */
export const SPECIES_FAMILY_OVERRIDE: Record<string, string> = {
  vinemaple: 'clump_broadleaf',
};

/** key = app/ui key (old saved trees use it); exporter = Modder's species key. */
export type TreeChip = { key: string; chip: string; exporter: string; note?: string };
/** defaultSpecies = chip key the plain group button picks; none = generic tree of that type. */
export type TreeGroup = { id: string; label: string; species: TreeChip[]; defaultSpecies?: string };
export const TREE_GROUPS: TreeGroup[] = [
  { id: 'fir', label: 'Fir', species: [{ key: 'grandfir', exporter: 'grand_fir', chip: 'Grand' }, { key: 'subalpinefir', exporter: 'subalpine_fir', chip: 'Subalpine' }, { key: 'pacificsilverfir', exporter: 'pacific_silver_fir', chip: 'Pacific silver' }, { key: 'douglasfir', exporter: 'douglas_fir', chip: 'Douglas-fir', note: 'Douglas-fir (Pseudotsuga) is not a true fir; listed under Fir as a label only' }] },
  { id: 'spruce', label: 'Spruce', species: [{ key: 'engelmannspruce', exporter: 'engelmann_spruce', chip: 'Engelmann' }, { key: 'sitkaspruce', exporter: 'sitka_spruce', chip: 'Sitka' }] },
  { id: 'pine', label: 'Pine', defaultSpecies: 'lodgepolepine', species: [{ key: 'ponderosapine', exporter: 'ponderosa_pine', chip: 'Ponderosa' }, { key: 'shorepine', exporter: 'shore_pine', chip: 'Shore' }, { key: 'lodgepolepine', exporter: 'lodgepole_pine', chip: 'Lodgepole' }] },
  { id: 'hemlock', label: 'Hemlock', species: [{ key: 'westernhemlock', exporter: 'western_hemlock', chip: 'Western' }] },
  { id: 'cedar', label: 'Cedar', species: [{ key: 'westernredcedar', exporter: 'western_redcedar', chip: 'Western redcedar' }] },
  { id: 'larch', label: 'Larch', species: [{ key: 'westernlarch', exporter: 'western_larch', chip: 'Western' }, { key: 'alpinelarch', exporter: 'alpine_larch', chip: 'Alpine' }] },
  { id: 'maple', label: 'Maple', species: [{ key: 'bigleafmaple', exporter: 'bigleaf_maple', chip: 'Bigleaf' }, { key: 'vinemaple', exporter: 'vine_maple', chip: 'Vine' }] },
  { id: 'oak', label: 'Oak', species: [{ key: 'garryoak', exporter: 'garry_oak', chip: 'Garry' }] },
  { id: 'madrone', label: 'Madrone', species: [{ key: 'pacificmadrone', exporter: 'pacific_madrone', chip: 'Pacific' }] },
  { id: 'alder', label: 'Alder', species: [{ key: 'redalder', exporter: 'red_alder', chip: 'Red' }] },
  { id: 'aspen', label: 'Aspen', species: [{ key: 'tremblingaspen', exporter: 'trembling_aspen', chip: 'Trembling' }] },
  // Birch: paper_birch confirmed (clump_broadleaf; stem_count 1..4, 1 = single trunk).
  { id: 'birch', label: 'Birch', species: [{ key: 'paperbirch', exporter: 'paper_birch', chip: 'Paper' }] },
  { id: 'dogwood', label: 'Dogwood', species: [{ key: 'pacificdogwood', exporter: 'pacific_dogwood', chip: 'Pacific', note: 'Understory tree 6-15 m; slim, often multi-stem trunk' }] },
  { id: 'cottonwood', label: 'Cottonwood', species: [{ key: 'blackcottonwood', exporter: 'black_cottonwood', chip: 'Black' }] },
  // 0.1.84: planted ornamental (not PNW native); long hanging strand curtains (exporter v2.9.0).
  { id: 'willow', label: 'Willow', species: [{ key: 'weepingwillow', exporter: 'weeping_willow', chip: 'Weeping', note: 'Planted ornamental 3-17 m (not PNW native); strand curtains nearly to the ground' }] },
  { id: 'palm', label: 'Palm', species: [{ key: 'fanpalm', exporter: 'fan_palm', chip: 'Fan', note: 'North American fan palm (Washingtonia / Sabal). Slender trunk, palmate crown, optional dead-frond skirt' }] },
];

/** paper_birch stem_count (exporter clump setting). */
export const STEM_COUNT = { min: 1, max: 6, def: 1 };
export const isPaperBirch = (sp: { key: string; scriptSpecies: string | null }) => normKey(sp.scriptSpecies ?? sp.key) === 'paperbirch';

/** Exporter keys accepted as a distinct generic for a group (edit when Modder publishes v2.6). */
export const genericExporterKeys = (groupId: string) => [`generic_${groupId}`, `${groupId}_generic`];
export const GENERIC_SOON = 'Needs exporter v2.6+ (family-only export; generic trees get their own shape)';
/** export_tree.py v2.6.1 FAMILIES[f].defaults.height_m (generic default height). */
const FAMILY_HEIGHT: Record<string, number> = { fir: 40, spruce: 40, pine: 25, hemlock: 40, cedar: 35, larch: 18, spreading_broadleaf: 22, clump_broadleaf: 18, tall_broadleaf: 35, palm: 12 };

/** Collection <-> species: names compared without spaces/underscores/case ("Shore_Pine" = shore pine). */
export function collectionMatches(name: string, sp: { key: string; label: string; scriptSpecies: string | null }): boolean {
  const n = normKey(name);
  const g = isGeneric(sp.key) ? groupOf(sp.key) : null;
  // Generics only match their own Generic<Group> collection, never a species' folder.
  const cands = (g ? [`Generic${g.label}`] : [sp.label, sp.scriptSpecies ?? '', sp.key.split('_')[0]]).map(normKey).filter(Boolean);
  return cands.includes(n);
}
/** New collection name for a species: 'Subalpine fir' -> 'Subalpine Fir'. */
export function collectionNameFor(sp: { label: string }): string {
  return sp.label.replace(/\(.*?\)/g, '').trim().split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

export const GENERIC = 'generic_';
export const genericKey = (g: string) => `${GENERIC}${g}`;
export const isGeneric = (k: string) => k.startsWith(GENERIC);
/** What the plain group button picks: the group's default species, else the generic tree. */
export const groupPick = (g: TreeGroup) => g.defaultSpecies ?? genericKey(g.id);
/** Base species of a key ('shorepine_windswept' -> 'shorepine'; old dropdown variants). */
const baseOf = (k: string) => normKey(k.split('_')[0]);

export function groupOf(key: string): TreeGroup | null {
  if (isGeneric(key)) return TREE_GROUPS.find((g) => g.id === key.slice(GENERIC.length)) ?? null;
  const b = baseOf(key);
  return TREE_GROUPS.find((g) => g.species.some((s) => s.key === b)) ?? null;
}
/**
 * Texture fallback when a species has no own folder in PNW "Tree Textures Organized" (or it lacks bark1/leaf1).
 * Order: species' own folder -> TEX_FALLBACK_BY_GROUP[group] (generic trees, unknown species of a group)
 * -> TEX_FALLBACK_BY_FAMILY[family] -> TEX_FALLBACK_LAST (conifer default). Folder names must exist under PNW.
 */
export const TEX_FALLBACK_BY_GROUP: Record<string, string> = {
  fir: 'GrandFir', spruce: 'EngelmannSpruce', pine: 'LodgepolePine', hemlock: 'WesternHemlock', cedar: 'WesternRedcedar', larch: 'WesternLarch',
  maple: 'BigleafMaple', oak: 'GarryOak', madrone: 'PacificMadrone', alder: 'RedAlder', aspen: 'TremblingAspen', birch: 'PaperBirch', cottonwood: 'BlackCottonwood', dogwood: 'PaperBirch',
  willow: 'BlackCottonwood', // 0.1.84 stand-in: no willow folder in an external texture pack (grey furrowed cottonwood bark)
};
export const TEX_FALLBACK_BY_FAMILY: Record<string, string> = {
  fir: 'GrandFir', spruce: 'EngelmannSpruce', pine: 'LodgepolePine', hemlock: 'WesternHemlock', cedar: 'WesternRedcedar', larch: 'WesternLarch',
  spreading_broadleaf: 'BigleafMaple', clump_broadleaf: 'PaperBirch', tall_broadleaf: 'BlackCottonwood',
};
export const TEX_FALLBACK_LAST = 'DouglasFir';
/** Ordered PNW folder candidates for a species (own names first, then the explicit fallbacks). */
export function texFolderCandidates(key: string, names: string[]): { folders: string[]; own: string[] } {
  const own = names.filter(Boolean);
  const g = groupOf(key);
  if (g?.id === 'palm') return { folders: own, own };
  const fam = familyOf(key);
  const fb = [g ? TEX_FALLBACK_BY_GROUP[g.id] : undefined, fam ? TEX_FALLBACK_BY_FAMILY[fam] : undefined, TEX_FALLBACK_LAST].filter((x): x is string => Boolean(x));
  return { folders: [...own, ...fb], own };
}
export function familyOf(key: string): string | null {
  if (!isGeneric(key) && SPECIES_FAMILY_OVERRIDE[baseOf(key)]) return SPECIES_FAMILY_OVERRIDE[baseOf(key)];
  const g = groupOf(key);
  return g ? TREE_FAMILY[g.id] ?? null : null;
}

/** Species for a ui.species key: list entry (old saved keys incl. variants), generic group, or an unsupported placeholder. */
export function speciesFor(list: TreeSpecies[], key: string, supported: string[] = []): TreeSpecies {
  const hit = list.find((s) => s.key === key) ?? (isGeneric(key) ? null : list.find((s) => normKey(s.key) === normKey(key)));
  // Exporter supports a species (via the chip's exporter key) -> it lights up even if the presets file lacks it.
  const chip = isGeneric(key) ? null : TREE_GROUPS.flatMap((g) => g.species).find((c) => c.key === baseOf(key));
  if (hit) return !hit.scriptSpecies && chip && !key.includes('_') && supported.includes(chip.exporter) ? { ...hit, scriptSpecies: chip.exporter } : hit;
  if (chip && supported.includes(chip.exporter)) return buildSpeciesEntry(key, {}, chip.exporter);
  if (isGeneric(key)) {
    const g = groupOf(key);
    const label = `Generic ${(g?.label ?? key.slice(GENERIC.length)).toLowerCase()}`;
    // v2.6+: family-only export (supported carries 'family:<key>' from the schema's family enum).
    const fam = g ? TREE_FAMILY[g.id] ?? null : null;
    if (fam && supported.includes(`family:${fam}`)) {
      const h = FAMILY_HEIGHT[fam] ?? 20;
      return { ...buildSpeciesEntry(key, { height_m: [Math.round(h * 0.75), Math.round(h * 1.25)] }, fam), label, familyOnly: fam };
    }
    const gk = g ? genericExporterKeys(g.id).find((k) => supported.includes(k)) ?? null : null;
    return { ...buildSpeciesEntry(key, {}, gk), label };
  }
  return buildSpeciesEntry(key, {}, null);
}

/** Fields a species preset fills. Only ones still equal to the old species' default (not hand-edited) are replaced. */
export const PRESET_FIELDS = ['height_m', 'crown_width', 'crown_base', 'fork_chance', 'fork_height', 'snag_top_chance', 'flare_radius_m', 'design_slope_deg', 'leaf_fullness'] as const;
const same = (a: unknown, b: unknown) => Math.abs(Number(a) - Number(b)) < 1e-6;
/** 0.1.85: is this preset field still untouched? Height: a seed-picked height ('range') always is; a hand-set one never
 *  is; a stored / legacy height is untouched only while it equals the legacy (pre-0.1.85) age default. Height-derived
 *  fields (crown width, flare) count as untouched if they match either the seeded or the legacy default. */
function untouched(u: TreeUi, f: (typeof PRESET_FIELDS)[number], o: TreeUi, ol: TreeUi): boolean {
  if (f === 'height_m') return u.height_src === 'range' ? true : u.height_src === 'manual' ? false : same(u.height_m, ol.height_m) || (u.height_src === undefined && same(u.height_m, o.height_m));
  return same(u[f], o[f]) || same(u[f], ol[f]);
}
function withHeightSrc(out: TreeUi, n: TreeUi): TreeUi {
  if (n.height_src) out.height_src = n.height_src;
  else delete out.height_src;
  return out;
}
export function applySpeciesPreset(u: TreeUi, oldSp: TreeSpecies, newSp: TreeSpecies, force = false): TreeUi {
  const o = defaultTreeUi(oldSp, u.age_class, u.seed);
  const ol = defaultTreeUi(oldSp, u.age_class, u.seed, true);
  const n = defaultTreeUi(newSp, u.age_class, u.seed);
  const out: TreeUi = { ...u, species: newSp.key };
  for (const f of PRESET_FIELDS) if (force || untouched(u, f, o, ol)) {
    (out as Record<string, unknown>)[f] = n[f];
    if (f === 'height_m') withHeightSrc(out, n);
  }
  if (force) Object.assign(out, { lockAll: true, unlocked: {}, flareAuto: true, v26: {}, stem_count: undefined });
  return out;
}
/** Age class change: every preset field (Height first) still at the old age's default moves to the new age's default;
 *  hand-edited fields are left alone. 0.1.85: the new height is the seed's pick inside the new age's range. */
export function applyAgePreset(u: TreeUi, sp: TreeSpecies, age: TreeUi['age_class']): TreeUi {
  const o = defaultTreeUi(sp, u.age_class, u.seed);
  const ol = defaultTreeUi(sp, u.age_class, u.seed, true);
  const n = defaultTreeUi(sp, age, u.seed);
  const out: TreeUi = { ...u, age_class: age };
  for (const f of PRESET_FIELDS) if (untouched(u, f, o, ol)) {
    (out as Record<string, unknown>)[f] = n[f];
    if (f === 'height_m') withHeightSrc(out, n);
  }
  // Locked width / crown base always show the new age's preset (the exporter applies it), so the age rework is visible.
  if (isLocked(u, 'crown_width')) out.crown_width = n.crown_width;
  if (isLocked(u, 'crown_base')) out.crown_base = n.crown_base;
  return out;
}
/** 0.1.85 seed change: a seed-picked height ('range') re-picks inside the same age range (and the height-derived preset
 *  fields still at their default follow). Hand-set and stored (saved before 0.1.85) heights are never recomputed. */
export function applySeedPreset(u: TreeUi, sp: TreeSpecies, seed: number): TreeUi {
  const out: TreeUi = { ...u, seed };
  if (u.height_src !== 'range') return out;
  const o = defaultTreeUi(sp, u.age_class, u.seed);
  const n = defaultTreeUi(sp, u.age_class, seed);
  for (const f of PRESET_FIELDS) if (f === 'height_m' || same(u[f], o[f])) (out as Record<string, unknown>)[f] = n[f];
  return withHeightSrc(out, n);
}
/** 0.1.85 Height slider: hand-set unless it lands exactly on the seed's pick (e.g. double-click reset). */
export function applyHeightEdit(u: TreeUi, sp: TreeSpecies, h: number): TreeUi {
  const n = defaultTreeUi(sp, u.age_class, u.seed);
  return { ...u, height_m: h, height_src: n.height_src === 'range' && same(h, n.height_m) ? 'range' : 'manual' };
}
/** 0.1.85 library load: a saved tree's height is kept exactly. Saves from 0.1.85+ carry height_src; older saves with a
 *  height load as 'stored' (no re-pick, exporter jitter unchanged); a very old save without any height takes the default. */
export function heightSrcOnLoad(saved: Partial<TreeUi>, d0: TreeUi): Partial<TreeUi> {
  if (saved.height_src === 'range' || saved.height_src === 'manual' || saved.height_src === 'stored') return { height_src: saved.height_src };
  if (typeof saved.height_m === 'number') return { height_src: 'stored' };
  return d0.height_src ? { height_src: d0.height_src } : {};
}
export function presetDirty(u: TreeUi, sp: TreeSpecies): boolean {
  const n = defaultTreeUi(sp, u.age_class, u.seed);
  return PRESET_FIELDS.some((f) => Math.abs(Number(u[f]) - Number(n[f])) > 1e-6) || !u.lockAll || Object.values(u.unlocked ?? {}).some(Boolean) || Object.keys(u.v26 ?? {}).length > 0;
}
/** Export-name prefix from the species label: 'Western redcedar' -> 'WesternRedcedar', 'Generic fir' -> 'GenericFir'. */
export function speciesPrefix(sp: TreeSpecies): string {
  return (sp.label || labelFor(sp.key))
    .replace(/\(.*?\)/g, ' ')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join('');
}
/** Age chip -> pack stage tag (Old growth -> oldgrowth, no underscore). */
export function ageStageTag(age?: string | null): string {
  const a = (age && String(age).trim()) || 'mature';
  return a === 'old_growth' ? 'oldgrowth' : a;
}
/** Default pack prefix: species + age chip, e.g. GrandFir_young / GrandFir_oldgrowth. */
export function exportNamePrefix(sp: TreeSpecies, age?: string | null): string {
  return `${speciesPrefix(sp)}_${ageStageTag(age)}`;
}
/**
 * If prefix ends with an age stage (_young / _mature / _oldgrowth / legacy _old_growth),
 * swap that stage for the chip; otherwise leave the text alone.
 */
export function withAgeStage(prefix: string, age?: string | null): string {
  const stage = ageStageTag(age);
  const cleaned = String(prefix || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!cleaned) return cleaned;
  const m = cleaned.match(/^(.*)_((?:young|mature|oldgrowth|old_growth))$/i);
  if (!m) return cleaned;
  return `${m[1]}_${stage}`;
}
