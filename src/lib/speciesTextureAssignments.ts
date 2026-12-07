import { TREE_GROUPS } from './treeGroups';
import type { TextureSetInfo } from '../types/api';

// Keep the existing storage key so 0.1.54 assignments are found and migrated without loss.
export const SPECIES_TEXTURE_KEY = 'timberline.tree-textures.v1';
export const SPECIES_TEXTURE_EVENT = 'timberline:species-textures';
export type SpeciesTextureSlot = 'bark' | 'leaf';
export type AssignedTexture = { setId: string; name: string };
export type SpeciesTextureCollection = { variants: AssignedTexture[]; defaultSetId: string };
export type SpeciesTextureAssignments = Record<string, Partial<Record<SpeciesTextureSlot, SpeciesTextureCollection>>>;
type Store = Pick<Storage, 'getItem' | 'setItem'>;
const validSpecies = (key: string) => TREE_GROUPS.some(g => g.species.some(s => s.key === key));
const validSlot = (slot: string): slot is SpeciesTextureSlot => slot === 'bark' || slot === 'leaf';
const fail = () => { throw new Error('Invalid saved species texture assignment. No assignments were changed.'); };
export function compatibleSpeciesTexture(set: TextureSetInfo, slot: SpeciesTextureSlot): boolean {
  if (set.kind !== 'library' || !set.albPath) return false;
  if (slot === 'leaf') return /\.(png|tga)$/i.test(set.albPath);
  return /\.(png|tga|jpe?g)$/i.test(set.albPath) && !/^overlays(\/|$)/i.test(set.id) && !/^overlays(\/|$)/i.test(set.folder ?? '');
}
export function readSpeciesTextureAssignments(store: Store = window.localStorage): SpeciesTextureAssignments {
  const raw = store.getItem(SPECIES_TEXTURE_KEY);
  if (!raw) return {};
  const data = JSON.parse(raw);
  if (![1, 2].includes(data?.schema) || !data.species || typeof data.species !== 'object' || Array.isArray(data.species)) return fail();
  const result: SpeciesTextureAssignments = {};
  const texture = (v: AssignedTexture): AssignedTexture => {
    if (typeof v?.setId !== 'string' || !v.setId || typeof v.name !== 'string') return fail();
    return { setId: v.setId, name: v.name };
  };
  for (const [species, slots] of Object.entries(data.species)) {
    if (!validSpecies(species) || !slots || typeof slots !== 'object' || Array.isArray(slots)) return fail();
    const target: Partial<Record<SpeciesTextureSlot, SpeciesTextureCollection>> = {};
    for (const [slot, value] of Object.entries(slots)) {
      if (!validSlot(slot)) return fail();
      if (data.schema === 1) {
        const v = texture(value as AssignedTexture);
        target[slot] = { variants: [v], defaultSetId: v.setId };
      } else {
        const v = value as SpeciesTextureCollection;
        if (!Array.isArray(v?.variants) || !v.variants.length || typeof v.defaultSetId !== 'string') return fail();
        const variants = v.variants.map(texture);
        if (new Set(variants.map(x => x.setId)).size !== variants.length || !variants.some(x => x.setId === v.defaultSetId)) return fail();
        target[slot] = { variants, defaultSetId: v.defaultSetId };
      }
    }
    result[species] = target;
  }
  return result;
}
function save(data: SpeciesTextureAssignments, store: Store) {
  const previous = store.getItem(SPECIES_TEXTURE_KEY);
  // Migration is read-only until a deliberate change; preserve the original single-slot data first.
  if (previous && JSON.parse(previous).schema === 1 && !store.getItem(SPECIES_TEXTURE_KEY + '.pre-variants')) store.setItem(SPECIES_TEXTURE_KEY + '.pre-variants', previous);
  store.setItem(SPECIES_TEXTURE_KEY, JSON.stringify({ schema: 2, species: data }));
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SPECIES_TEXTURE_EVENT));
}
function validated(species: string, slot: SpeciesTextureSlot) {
  if (!validSpecies(species) || !validSlot(slot)) throw new Error('Choose a valid tree species and texture slot.');
}
/** Add a variant; never replace existing variants or change an existing default. null clears a slot explicitly. */
export function assignSpeciesTexture(species: string, slot: SpeciesTextureSlot, set: TextureSetInfo | null, store: Store = window.localStorage) {
  validated(species, slot);
  if (set && !compatibleSpeciesTexture(set, slot)) throw new Error(slot === 'leaf' ? 'Foliage needs a PNG or TGA library set.' : 'Bark needs a surface texture library set.');
  const data = readSpeciesTextureAssignments(store);
  const next = { ...data[species] };
  if (set) {
    const current = next[slot];
    const variants = current ? [...current.variants] : [];
    if (!variants.some(v => v.setId === set.id)) variants.push({ setId: set.id, name: set.name });
    next[slot] = { variants, defaultSetId: current?.defaultSetId ?? set.id };
  } else delete next[slot];
  if (Object.keys(next).length) data[species] = next; else delete data[species];
  save(data, store);
}
export function setSpeciesTextureDefault(species: string, slot: SpeciesTextureSlot, setId: string, store: Store = window.localStorage) {
  validated(species, slot);
  const data = readSpeciesTextureAssignments(store), bucket = data[species]?.[slot];
  if (!bucket?.variants.some(v => v.setId === setId)) throw new Error('Choose an assigned variant first.');
  bucket.defaultSetId = setId;
  save(data, store);
}
export function removeSpeciesTextureVariant(species: string, slot: SpeciesTextureSlot, setId: string, store: Store = window.localStorage) {
  validated(species, slot);
  const data = readSpeciesTextureAssignments(store), bucket = data[species]?.[slot];
  if (!bucket?.variants.some(v => v.setId === setId)) throw new Error('That variant is not assigned.');
  bucket.variants = bucket.variants.filter(v => v.setId !== setId);
  if (!bucket.variants.length) {
    delete data[species][slot];
    if (!Object.keys(data[species]).length) delete data[species];
  } else if (bucket.defaultSetId === setId) bucket.defaultSetId = bucket.variants[0].setId;
  save(data, store);
  return data;
}
/** Library renames/moves preserve all variants and defaults, including nested folders. */
export function remapSpeciesTextures(from: string, to: string, name?: string, store: Store = window.localStorage) {
  const data = readSpeciesTextureAssignments(store);
  let changed = false;
  const remap = (id: string) => id === from || id.startsWith(from + '/') ? to + id.slice(from.length) : id;
  for (const slots of Object.values(data)) for (const bucket of Object.values(slots)) {
    if (!bucket) continue;
    bucket.defaultSetId = remap(bucket.defaultSetId);
    for (const v of bucket.variants) {
      const id = remap(v.setId);
      if (id !== v.setId) {
        if (v.setId === from && name) v.name = name;
        v.setId = id; changed = true;
      }
    }
  }
  if (changed) save(data, store);
}
export function applySpeciesTextureDefaults<T extends { barkSetId?: string | null; leafSetId?: string | null; barkMgaSetId?: string | null }>(
  ui: T, assignments: SpeciesTextureAssignments, species: string,
  defaults: { barkSetId: string | null; leafSetId: string | null }, openedAsset: boolean,
): T {
  if (openedAsset) return ui;
  const slots = assignments[species];
  const barkSetId = slots?.bark?.defaultSetId ?? defaults.barkSetId;
  const leafSetId = slots?.leaf?.defaultSetId ?? defaults.leafSetId;
  return { ...ui, barkSetId, leafSetId, barkMgaSetId: barkSetId !== ui.barkSetId ? null : ui.barkMgaSetId };
}
