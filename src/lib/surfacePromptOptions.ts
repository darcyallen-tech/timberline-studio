/** Surface-specific prompt vocabulary; labels describe visible traits rather than relying on place names. */
export type SurfaceChip = { label: string; text: string };
export type SurfaceChipGroup = { label: string; chips: SurfaceChip[] };
const chips = (items: string[]): SurfaceChip[] => items.map((text) => ({ label: text, text }));
const group = (label: string, items: string[]): SurfaceChipGroup => ({ label, chips: chips(items) });
const detail = group('Scale', ['fine texture', 'medium texture', 'coarse texture', 'uniform distribution']);
const mossColours = ['green', 'deep green', 'yellow green', 'olive', 'sage green', 'brown', 'golden brown'];
const lichenColours = ['pale grey', 'silver grey', 'sage green', 'yellow green', 'cream', 'ochre', 'orange', 'charcoal'];
const PROFILES: Record<string, SurfaceChipGroup[]> = {
  tree_moss: [group('Form', ['velvety moss', 'cushion moss', 'compact moss mats', 'soft moss tufts']), group('Colour', mossColours), group('Condition', ['lush', 'damp', 'dry', 'weathered', 'soft', 'compact']), detail],
  tree_lichen: [group('Form', ['crustose lichen', 'foliose lichen', 'powdery lichen', 'small lichen rosettes']), group('Colour', lichenColours), group('Condition', ['dry', 'weathered', 'flaky', 'cracked', 'powdery', 'compact']), detail],
  moss: [group('Form', ['carpet moss', 'cushion moss', 'sphagnum moss', 'compact moss mats']), group('Colour', mossColours), group('Condition', ['wet', 'damp', 'dry', 'lush', 'soft', 'compact']), detail],
  ground: [group('Material', ['forest soil', 'humus', 'needle litter', 'small twigs', 'leaf litter', 'moss', 'silt', 'loam']), group('Colour', ['dark brown', 'brown', 'grey brown', 'black', 'olive']), group('Condition', ['wet', 'damp', 'dry', 'compacted', 'loose', 'crumbly']), detail],
  sand: [group('Material', ['quartz sand', 'shell fragments', 'volcanic sand', 'mineral grains']), group('Colour', ['pale grey', 'cream', 'buff', 'tan', 'warm brown', 'black']), group('Condition', ['wet', 'dry', 'compacted', 'loose', 'smooth', 'wind ripples']), detail],
  cobble: [group('Material', ['granite cobbles', 'basalt cobbles', 'rounded pebbles', 'sand between stones']), group('Colour', ['cool grey', 'warm grey', 'buff', 'tan', 'rust', 'dark grey']), group('Condition', ['wet', 'dry', 'weathered', 'smooth', 'pitted', 'rounded']), detail],
  bark: [group('Material', ['pine bark', 'spruce bark', 'fir bark', 'oak bark', 'maple bark']), group('Colour', ['grey', 'silver grey', 'brown', 'reddish brown', 'dark brown', 'charcoal']), group('Condition', ['dry', 'damp', 'weathered', 'fibrous', 'furrowed', 'flaky', 'cracked']), detail],
  barkmoss: [group('Material', ['fibrous bark', 'corky bark', 'moss patches', 'lichen patches']), group('Colour', ['grey', 'brown', 'reddish brown', 'green', 'olive', 'yellow green']), group('Condition', ['damp', 'dry', 'weathered', 'fibrous', 'furrowed', 'flaky']), detail],
};
const chipOverride: Record<string, SurfaceChipGroup[]> = {};
export function setSurfaceChipOverride(preset: string, groups: SurfaceChipGroup[] | null) {
  if (!preset) return;
  if (!groups) delete chipOverride[preset];
  else chipOverride[preset] = groups;
}
export const surfaceChipGroups = (preset: string): SurfaceChipGroup[] => chipOverride[preset] ?? PROFILES[preset] ?? [];
/** Resolve historical default chip labels without changing the saved prompt format. */
export const surfaceChipText = (label: string) => Object.values(PROFILES).flatMap((groups) => groups.flatMap((g) => g.chips)).find((c) => c.label === label)?.text ?? label;
const LOOK_LABELS = ['Humid coastal', 'Sheltered damp', 'Dry interior', 'Exposed', 'Cool upland'];
export function surfaceLooks(preset: string): SurfaceChip[] {
  const organic = preset === 'tree_moss' || preset === 'tree_lichen' || preset === 'moss';
  const bark = preset === 'bark' || preset === 'barkmoss';
  const traits = organic
    ? ['lush moisture-rich growth', 'soft sheltered growth', 'dry compact growth', 'weathered low-profile growth', 'compact fine-textured growth']
    : bark ? ['damp fibrous surface', 'sheltered lightly weathered surface', 'dry cracked surface', 'weathered rough surface', 'frost-weathered surface']
    : preset === 'sand' ? ['moist compact grains', 'sheltered smooth grains', 'dry loose grains', 'wind-worked grains', 'frost-worked grains']
    : preset === 'ground' ? ['moist organic texture', 'soft decomposed texture', 'dry crumbly texture', 'weathered compact texture', 'frost-broken texture']
    : ['water-weathered surface', 'sheltered lightly weathered surface', 'dry granular surface', 'wind-weathered surface', 'frost-weathered surface'];
  return LOOK_LABELS.map((label, i) => ({ label, text: traits[i] }));
}
