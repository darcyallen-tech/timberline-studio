import type { TextureSetInfo } from '../types/api';
import { compatibleSpeciesTexture, type SpeciesTextureSlot } from './speciesTextureAssignments';

/** Letters only, so "Weeping Willow", weeping_willow and WeepingWillow compare equal. */
export function normSpecies(v: string): string {
  return v.toLowerCase().replace(/[^a-z]/g, '');
}

const LEAF_HINT = /leaf|foliage|twig|needle|frond|catkin/;
const BARK_HINT = /bark|trunk/;

export type PickerSlot = 'bark' | 'leaf' | 'branch';

/**
 * Library sets have no slot field. A name/id/folder that is clearly foliage must not
 * appear in a bark picker (weepingwillow_leaf), and a bark name must not appear as foliage.
 * Names that mention neither stay available for either slot.
 */
export function librarySlotHint(set: { id?: string; name?: string | null; folder?: string | null }): 'bark' | 'leaf' | 'any' {
  const n = normSpecies(`${set.name ?? ''} ${set.id ?? ''} ${set.folder ?? ''}`);
  const leaf = LEAF_HINT.test(n);
  const bark = BARK_HINT.test(n);
  if (leaf && !bark) return 'leaf';
  if (bark && !leaf) return 'bark';
  return 'any';
}

function declaredSlot(set: TextureSetInfo): string | null {
  if (!set.id.startsWith('pnw:')) return null;
  const slot = (set as { slot?: unknown }).slot;
  return typeof slot === 'string' ? slot : null;
}

/** Slot-type gate for both the species tab and the All tab. */
export function slotCompatible(set: TextureSetInfo, slot: PickerSlot): boolean {
  const declared = declaredSlot(set);
  if (declared) return declared === slot;
  const hint = librarySlotHint(set);
  if (slot === 'leaf') return hint !== 'bark';
  return hint !== 'leaf';
}

/**
 * Species tab: this species only, and only the requested slot.
 * Own names are the species label/key/exporter key. Fallback folders (cottonwood, maple, fir)
 * are for the default texture when a species has no art of its own; they are not membership.
 * Assigned variants stay even when the file name does not mention the species.
 */
export function speciesMembershipTest(opts: {
  slot: PickerSlot;
  ownNames: string[];
  assignedIds?: string[];
  otherSlotIds?: string[];
}): (set: TextureSetInfo) => boolean {
  const own = opts.ownNames.filter(Boolean);
  const assigned = new Set(opts.assignedIds ?? []);
  const other = new Set(opts.otherSlotIds ?? []);
  return (set) => {
    if (!slotCompatible(set, opts.slot)) return false;
    if (other.has(set.id)) return false;
    if (assigned.has(set.id)) return true;
    if (set.id.startsWith('pnw:')) {
      const species = (set as { species?: string }).species ?? '';
      return own.some((n) => normSpecies(n) === normSpecies(species));
    }
    return own.some((n) => normSpecies(n).length > 3 && normSpecies(set.name).startsWith(normSpecies(n)));
  };
}

/** Library sets that can be stored on a species slot without copying the files. PNW packs are not library sets. */
export function canAssignToSpeciesSlot(set: TextureSetInfo, slot: SpeciesTextureSlot): boolean {
  if (set.id.startsWith('pnw:') || set.id.startsWith('__bake__')) return false;
  return compatibleSpeciesTexture(set, slot) && slotCompatible(set, slot);
}
