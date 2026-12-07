/** Geology determines composition, not optional decoration. Pure and CPU-testable. */
import { ROCK_CLIP_COSTS } from './rockClipCosts';
export type RockClass = 'Igneous' | 'Metamorphic' | 'Sedimentary';
type RockInfo = { minerals: string; sd: string; colours: string };
/** Rock builder: class -> type; each type has its own minerals (Klein) and a short SD 1.5 variant. */
export const ROCK_TYPES: Record<RockClass, Record<string, RockInfo>> = {
  Igneous: {
    granite: { minerals: 'quartz feldspar mica', sd: 'quartz feldspar mica', colours: 'grey, white and pink' },
    granodiorite: { minerals: 'plagioclase feldspar quartz hornblende biotite', sd: 'plagioclase feldspar quartz hornblende biotite', colours: 'mid grey' },
    diorite: { minerals: 'plagioclase feldspar hornblende', sd: 'plagioclase feldspar hornblende', colours: 'black and white' },
    basalt: { minerals: 'dense volcanic minerals', sd: 'dense volcanic minerals', colours: 'dark grey to black' },
    pumice: { minerals: 'volcanic glass', sd: 'volcanic glass', colours: 'pale grey and cream' },
    obsidian: { minerals: 'volcanic glass', sd: 'volcanic glass', colours: 'jet black' },
  },
  Metamorphic: {
    gneiss: { minerals: 'quartz feldspar biotite hornblende', sd: 'quartz feldspar biotite hornblende', colours: 'grey' },
    marble: { minerals: 'recrystallised calcite', sd: 'recrystallised calcite', colours: 'white and pale grey' },
    schist: { minerals: 'mica quartz', sd: 'mica quartz', colours: 'silvery grey' },
    greenschist: { minerals: 'chlorite epidote actinolite', sd: 'chlorite epidote actinolite', colours: 'dull green and green-grey' },
    slate: { minerals: 'clay minerals', sd: 'clay minerals', colours: 'dark blue-grey' },
    quartzite: { minerals: 'fused quartz', sd: 'fused quartz', colours: 'off-white and pale pink' },
  },
  Sedimentary: {
    sandstone: { minerals: 'cemented sand grains', sd: 'cemented sand grains', colours: 'tan, buff and warm orange' },
    limestone: { minerals: 'calcite', sd: 'calcite', colours: 'pale cream and light grey' },
    dolomite: { minerals: 'calcium magnesium carbonate', sd: 'calcium magnesium carbonate', colours: 'light grey and cream' },
    shale: { minerals: 'clay minerals', sd: 'clay minerals', colours: 'dark grey and charcoal' },
    mudstone: { minerals: 'clay silt', sd: 'clay silt', colours: 'brown-grey and muted olive' },
    conglomerate: { minerals: 'rock clasts in cement matrix', sd: 'rock clasts in cement matrix', colours: 'mixed grey, brown and tan' },
  },
};
export const ROCK_COLOURS = ['grey', 'light grey', 'dark grey', 'charcoal', 'black', 'white', 'cream', 'buff', 'tan', 'ochre', 'rust', 'red-brown', 'brick red', 'pink', 'salmon', 'brown', 'olive', 'green-grey', 'blue-grey', 'purple-grey', 'silver'];
export const ROCK_CONDITIONS = ['weathered', 'fresh broken', 'cracked', 'lichen-spotted', 'mossy', 'wet', 'dry', 'polished', 'iron-stained', 'sun-bleached'];
export const ROCK_ROUGH = ['smooth', 'medium rough', 'rough'];
export const ROCK_GRAIN = ['fine', 'medium', 'coarse'];
export const ROCK_FORMS = ['bedrock', 'fractured rock', 'scree', 'gravel', 'cobbles', 'sand', 'rocky soil'] as const;
export type RockForm = typeof ROCK_FORMS[number];
export const FRAGMENT_SIZES = ['fine', 'small', 'medium', 'large', 'mixed'];
export const FRAGMENT_SHAPES = ['angular', 'subangular', 'subrounded', 'rounded'];
export const STONE_COVERAGE = ['sparse', 'moderate', 'dense'];
export const SOIL_AMOUNTS = ['none', 'trace', 'moderate', 'abundant'];
export const ROCK_DETAILS = ['fossils', 'pitting', 'mineral veins', 'layering', 'mineral flecks', 'gas vesicles', 'garnet inclusions', 'cross-bedding', 'conchoidal fractures'];
const DETAIL_TEXT: Record<string, string> = { fossils: 'fossil fragments', pitting: 'pitted surface' };
export type RockState = { cls: RockClass; type: string; c1: string; c2: string; cond: string[]; rough: string; grain: string; region: string[]; form: RockForm; details: string[]; fragmentSize: string; angularity: string; coverage: string; soil: string };
export const ROCK_DEFAULT: RockState = { cls: 'Igneous', type: 'granite', c1: '', c2: '', cond: [], rough: 'rough', grain: 'fine', region: [], form: 'bedrock', details: [], fragmentSize: '', angularity: '', coverage: '', soil: '' };
export const looseRockForm = (f: RockForm) => f !== 'bedrock' && f !== 'fractured rock';
export function changeRockForm(r: RockState, form: RockForm): RockState {
  return { ...r, form, ...(!looseRockForm(form) ? { fragmentSize: '', angularity: '', coverage: '', soil: '' } : form === 'rocky soil' && r.soil === 'none' ? { soil: '' } : {}) };
}
export function normalizeRockState(input: unknown): RockState {
  const x = (input && typeof input === 'object' ? input : {}) as Partial<RockState>;
  const pick = (v: unknown, xs: readonly string[], fallback = '') => typeof v === 'string' && xs.includes(v) ? v : fallback;
  const list = (v: unknown, xs?: string[]) => Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === 'string' && (!xs || xs.includes(s))))] : [];
  const cls = pick(x.cls, Object.keys(ROCK_TYPES), ROCK_DEFAULT.cls) as RockClass;
  const type = pick(x.type, Object.keys(ROCK_TYPES[cls]), Object.keys(ROCK_TYPES[cls])[0]);
  const details = list(x.details, ROCK_DETAILS);
  if (Array.isArray(x.cond) && x.cond.includes('pitted') && !details.includes('pitting')) details.push('pitting');
  const c1 = pick(x.c1, ROCK_COLOURS), c2 = pick(x.c2, ROCK_COLOURS);
  const r: RockState = { cls, type, c1, c2: c2 === c1 ? '' : c2, cond: list(x.cond, ROCK_CONDITIONS), rough: pick(x.rough, ROCK_ROUGH, ROCK_DEFAULT.rough), grain: pick(x.grain, ROCK_GRAIN, ROCK_DEFAULT.grain), region: list(x.region), form: pick(x.form, ROCK_FORMS, 'bedrock') as RockForm, details, fragmentSize: pick(x.fragmentSize, FRAGMENT_SIZES), angularity: pick(x.angularity, FRAGMENT_SHAPES), coverage: pick(x.coverage, STONE_COVERAGE), soil: pick(x.soil, SOIL_AMOUNTS) };
  return changeRockForm(r, r.form);
}
/** Exact fixed-vocabulary English CLIP content-token costs; unknown words use a conservative byte bound. */
export function rockClipTokens(text: string): number {
  return (text.toLowerCase().match(/[a-z]+|[0-9]|[^\sa-z0-9]/g) ?? []).reduce((n, word) => n + (ROCK_CLIP_COSTS[word] ?? new TextEncoder().encode(word).length), 0);
}
export const ROCK_CAMERA = 'seamless tileable texture, top-down orthographic view, flat even lighting, no shadows, high detail, sharp focus, photographic texture';
const FORM_TEXT: Record<RockForm, string> = { bedrock: 'bedrock surface', 'fractured rock': 'fractured bedrock surface', scree: 'scree of loose rock fragments', gravel: 'loose gravel surface', cobbles: 'cobblestone surface', sand: 'sand grains surface', 'rocky soil': 'rock fragments in soil' };
type Part = { text: string; key?: string; priority: number };
function rockParts(r: RockState, klein: boolean): Part[] {
  const info = ROCK_TYPES[r.cls][r.type];
  const parts: Part[] = [{ text: `${r.type} ${FORM_TEXT[r.form]}`, priority: 0 }];
  if (r.c1) parts.push({ text: `${r.c1} base`, key: r.c1, priority: 1 });
  if (r.c2) parts.push({ text: `${r.c2} accents`, key: r.c2, priority: 2 });
  if (looseRockForm(r.form)) {
    if (r.fragmentSize) parts.push({ text: `${r.fragmentSize} fragments`, key: `fragment:${r.fragmentSize}`, priority: 3 });
    if (r.angularity) parts.push({ text: `${r.angularity} fragments`, key: `shape:${r.angularity}`, priority: 4 });
    if (r.coverage) parts.push({ text: `${r.coverage} stone coverage`, key: `coverage:${r.coverage}`, priority: 5 });
    if (r.soil) parts.push({ text: r.soil === 'none' ? 'clean soil-free stones' : `${r.soil} soil between stones`, key: `soil:${r.soil}`, priority: 6 });
  }
  for (const x of r.details) parts.push({ text: DETAIL_TEXT[x] ?? x, key: x, priority: 7 });
  for (const x of r.cond) parts.push({ text: x, key: x, priority: 8 });
  if (r.rough) parts.push({ text: `${r.rough} texture`, key: r.rough, priority: 9 });
  if (r.grain) parts.push({ text: `${r.grain} mineral grain`, key: r.grain, priority: 10 });
  parts.push({ text: klein ? info.minerals : info.sd, priority: 11 });
  if (!r.c1 && !r.c2) parts.push({ text: `natural ${info.colours} tones`, priority: 12 });
  for (const x of r.region) parts.push({ text: x, key: x, priority: 13 });
  return parts;
}
export function compileRock(input: RockState, klein: boolean): { text: string; dropped: string[] } {
  const r = normalizeRockState(input), parts = rockParts(r, klein), kept = new Set<Part>();
  if (klein) {
    // Lighting/framing unchanged: this is not a lighting experiment.
    return { text: `Seamless tileable texture, macro shot of ${parts.map((p) => p.text).join(', ')} viewed straight down. Uniform evenly lit surface in soft diffuse natural daylight, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.`, dropped: [] };
  }
  for (const p of [...parts].sort((a, b) => a.priority - b.priority)) {
    const trial = parts.filter((q) => kept.has(q) || q === p).map((q) => q.text).join(', ');
    if (rockClipTokens(`${trial}, ${ROCK_CAMERA}`) <= 75) kept.add(p);
  }
  return { text: parts.filter((p) => kept.has(p)).map((p) => p.text).join(', '), dropped: parts.filter((p) => !kept.has(p) && p.key).map((p) => p.key!) };
}
export const buildRock = (r: RockState, klein: boolean) => compileRock(r, klein).text;
export const rockDropped = (r: RockState) => compileRock(r, false).dropped;
