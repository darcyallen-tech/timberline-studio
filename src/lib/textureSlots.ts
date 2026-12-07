/**
 * Texture slot registry for the floating Textures panel.
 *
 * Each asset category declares the texture slots it needs. The panel renders whatever the active
 * category declares; the workspace that owns the category binds each slot id to real state
 * (value + onPick). To add a new asset type (Bushes, Logs, Stumps, Snags…): add an entry here,
 * then build `BoundSlot`s for it in that workspace and render <TexturePanel category=… slots=…/>.
 */
export type MapKind = 'alb' | 'nrm' | 'mga';

export type SlotSpec = {
  id: string;
  label: string;
  /** Short help shown on hover. */
  hint?: string;
  /** 'alpha' = albedo must carry alpha (cut-out foliage): PNG/TGA only. 'opaque' also accepts JPG/WEBP. */
  accept: 'opaque' | 'alpha';
  /** Maps the slot takes from a set (albedo required, others optional). */
  maps: MapKind[];
  /** Label of the empty/default choice, e.g. "Procedural (exporter)" or "Use trunk bark". */
  emptyLabel: string;
  /** Extra per-slot tool (e.g. leaf stem pivot). */
  tool?: 'pivot';
};

export type CategorySlots = {
  title?: string;
  slots: SlotSpec[];
  /** The category's panel also hosts its surface controls (rocks: gloss). */
  surface?: boolean;
};

const BARK: SlotSpec = { id: 'bark', label: 'Bark', accept: 'opaque', maps: ['alb', 'nrm', 'mga'], emptyLabel: 'Procedural (exporter)', hint: 'Trunk bark set (albedo + optional normal / MGA).' };
const BRANCH: SlotSpec = { id: 'branch', label: 'Branch', accept: 'opaque', maps: ['alb', 'nrm', 'mga'], emptyLabel: 'Use trunk bark', hint: 'Branch / limb bark. Packed into the right half of the bark atlas. Empty = trunk bark.' };
const LEAF: SlotSpec = { id: 'leaf', label: 'Leaf', accept: 'alpha', maps: ['alb', 'nrm', 'mga'], emptyLabel: 'Procedural (exporter)', tool: 'pivot', hint: 'Foliage card albedo with alpha + stem pivot.' };

export const TEXTURE_SLOT_REGISTRY: Record<string, CategorySlots> = {
  Rocks: {
    surface: true,
    slots: [{ id: 'set', label: 'Set', accept: 'opaque', maps: ['alb', 'nrm', 'mga'], emptyLabel: 'Baked (default)', hint: 'Texture set on the live rock; saved with it on Save to library / Export.' }],
  },
  Trees: { slots: [BARK, BRANCH, LEAF] },
  // Ready for future generators — bind these slot ids in their workspaces.
  Foliage: { slots: [BRANCH, LEAF] },
  Bushes: { slots: [BRANCH, LEAF] }, // legacy folder name
  Logs: { slots: [BARK, { id: 'endgrain', label: 'End grain', accept: 'opaque', maps: ['alb', 'nrm', 'mga'], emptyLabel: 'Procedural (exporter)' }] },
  Stumps: { slots: [BARK, { id: 'endgrain', label: 'End grain', accept: 'opaque', maps: ['alb', 'nrm', 'mga'], emptyLabel: 'Procedural (exporter)' }] },
  Snags: { slots: [BARK, BRANCH] },
};

export function slotsFor(category: string | null | undefined): CategorySlots | null {
  return (category && TEXTURE_SLOT_REGISTRY[category]) || null;
}

const OPAQUE_RE = /\.(png|tga|jpe?g|webp)$/i;
const ALPHA_RE = /\.(png|tga)$/i;
/** Whether a Texture Library set's albedo suits a slot. */
export function setFitsSlot(albPath: string | null | undefined, spec: SlotSpec): boolean {
  if (!albPath) return false;
  return (spec.accept === 'alpha' ? ALPHA_RE : OPAQUE_RE).test(albPath);
}
