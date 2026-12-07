import type { BiomeGenerationTarget } from '../lib/biomeWorkflow';
import { ROCK_DEFAULT, buildRock, normalizeRockState, type RockState } from '../lib/rockSurfacePrompt';
export { ROCK_TYPES, ROCK_COLOURS, ROCK_CONDITIONS, ROCK_ROUGH, ROCK_GRAIN, ROCK_DEFAULT, buildRock, rockDropped } from '../lib/rockSurfacePrompt';
export type { RockState } from '../lib/rockSurfacePrompt';
import { setSurfaceChipOverride, surfaceChipText, type SurfaceChipGroup } from '../lib/surfacePromptOptions';
import { compileTreePrompt, treeFamily, type TreeCompileResult } from '../lib/treePromptAssistant';
import { AGES, BIOMES, CASCADE_DEFAULT, cascadeForBiomeTarget, compileCascade, detailsFor, familiesFor, FOLIAGE_TYPES, formsFor, materialsFor, patchCascade, primaryOptions, REGIONS, resetCascade, secondaryOptions, setPackUnderstory, speciesFor, surfacesFor, TREE_GROUPS as ASSIST_GROUPS, variantsFor, type CascadeState } from '../lib/promptCascade';
import { TREE_LAYER_SURFACES } from '../lib/treeLayerSurfacePresets';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { isTypingTarget } from './Controls';
import CollapsibleSection from './CollapsibleSection';
import FineSlider from './FineSlider';
import PlantPicker, { framingFor, hasFraming, useFoliageTree, type CleanupParams, type PickerSets, type PickerState, type ShapeGuideParams } from './PlantPicker';
import { normalizeTexgenSettings, type TexgenSettings } from '../lib/texgenSettings';
import type { SettingsSection } from './SettingsModal';
import type { TexgenModelStatus, TextureSetInfo } from '../types/api';
import { TREE_GROUPS } from '../lib/treeGroups';
import { assignSpeciesTexture } from '../lib/speciesTextureAssignments';
import { rememberAssetTextureTarget, type AssetTextureKind } from '../lib/assetTextureTargets';
import { speciesToEditor } from '../lib/shapeParams';
import { fitCheck, refreshSysStats, setSelectedModel, useSysStats } from '../lib/sysStats';
const KEEP_LOADED_KEY = 'rs.texgen.keepLoaded';
import { defaultModel, suggestedModel, type TexgenModelList, type TexgenUseCase } from '../lib/texgenModels';
import type { AlphaChecks, GroundExportResult, GroundSlotInfo, SeamResult, TexgenImage, TexgenMaps, TexgenStatus } from '../lib/texgenTypes';
import { generateSeed, parseSeedInput, seedAfterResult, moreSeeds } from '../lib/seedPolicy';
import { foldMaterialExtra, materialAfterRewrite, verbatimRewrittenPrompt } from '../lib/mossRewriteHandoff';
import { MOSS_REWRITER_KEY, normalizeRewriterMode, type RewriterMode } from '../lib/mossModes';
import { NEG_GROUND, defaultMossNegative, mossNegativeKind } from '../lib/mossNegatives';
import { BATCH_COUNTS, distinctSeeds, galleryForSlot, latestForSlot, mossRunArgs, normalizeBatchCount, planBatchRuns, rememberShot, slotGalleryKey, type BatchCount } from '../lib/texgenBatch';
import { clampPreviewPan } from '../lib/previewPan';
export { MOSS_NEG_BARK, MOSS_NEG_FOLIAGE, MOSS_NEG_GROUND, defaultMossNegative } from '../lib/mossNegatives';

/**
 * Texture generator (docs/TEXTURE_GEN_PLAN.md): SD1.5 fp16 with circular padding, seam check + Make tileable,
 * derived maps with height (MGA_H), ground slot-pack export, alpha cleanup for grass/foliage cards.
 * Prompts follow SD15-Texture-Foliage-Prompting-Guide (tag style, subject first, < 75 CLIP tokens, NEG-T).
 */
// Night Steel tokens only
const T = {
  navy: 'var(--accent)', mist: 'var(--accent)', well: 'var(--bg-well)', panel: 'var(--bg-panel)', hairline: 'var(--border)', hairlineStrong: 'var(--border-strong)',
  coolMist: 'var(--text)', ash: 'var(--text-muted)', sap: 'var(--moss)', sapLight: 'var(--moss)', oxide: 'var(--danger-fill)', oxideLight: 'var(--danger)', brass: 'var(--warn)',
};
/** Ground, rock, sand and other top-down surfaces. Bark uses BARK_CAMERA. */
export const CAMERA = 'seamless tileable texture, top-down orthographic view, flat even lighting, no shadows, high detail, sharp focus, photographic texture';
/** Straight-on bark only. Ground and rock keep CAMERA so their top-down tests stay valid. */
export const BARK_CAMERA = 'straight-on flat orthographic view, diffuse overcast light, matte, sharp photographic detail';
export const NEG_T = 'perspective, horizon, sky, vanishing point, depth of field, blur, shadows, harsh light, specular highlights, vignette, border, frame, text, watermark, logo, signature, people, objects, centered composition, seam, lowres, jpeg artifacts, curved trunk, cylinder, illustration, painting';
/** pressed plant, grid and collage do not fit once the base is inside 75 tokens. */
export const NEG_F = 'light background, grey background, gradient background, ground, soil, close-up, filling the frame, cropped, cut off, pattern, shadow, overlapping, blurry, text, signature, watermark, writing, label, palm, neon, oversaturated, pink, lowres, deformed, illustration, watercolor, botanical drawing';
// Forced plain dark background (keyable): the matte keys on the border colour, but a flat dark field keys cleanly.
export const cameraFor = (bg: string) => `isolated on solid ${bg} background, whole specimen centered with ${bg} margin, flat diffuse light, crisp sharp edges`;
const BARK_PRESETS = new Set(['bark', 'barkmoss']);
/** Fallback list; the real list comes from texgen/silhouettes/manifest.json (PNG + JSON, Modder/Kara). ControlNet scribble guides the shape. Off by default. */
const SILHOUETTES: [string, string][] = [['short_tuft', 'Short tuft (short grass)'], ['tall_tuft', 'Tall tuft (bunchgrass)'], ['low_bush', 'Low bush (broadleaf shrub)'],
  ['fern_rosette', 'Fern rosette'], ['arching_canes', 'Arching canes'], ['drooping_spray', 'Drooping spray'], ['upright_stalk', 'Upright stalk']];
/** Plant picker shape guide -> SD 1.5 silhouette. */
const TREE_SIL: Record<string, string> = { arching_canes: 'arching_canes', canes: 'arching_canes', low_bush: 'low_bush', fern: 'fern_rosette', flat_spray: 'drooping_spray', upright_stalk: 'upright_stalk', tall_tuft: 'tall_tuft', short_tuft: 'short_tuft' };
const SIL_SUGGEST: Record<string, string> = { fern: 'fern_rosette', cedar: 'drooping_spray', fir: 'drooping_spray', salal: 'low_bush', lowbush: 'low_bush', grass: 'tall_tuft' };
type Preset = {
  label: string; subject: string; negExtra: string; scale: number; tint: string; tintAmount: number; roughness: number; variation: number;
  /** Chips pre-selected by the preset (appended to the subject). */
  chips?: string[];
  aoStrength?: number;
  /** Foliage card: plain background (no tiling), Alpha cleanup, grass slot export. */
  foliage?: { bg: 'black' | 'white' | 'green'; cropExempt?: 'bottom' | 'one'; canvas?: 'tall' };
  /** Default seed for the preset (the approved look). */
  seed?: number;
  /** Klein-only overrides (distilled, guidance 1.0: ignores negatives, so colour comes from positive wording + tint). SD1.5 is unchanged. */
  /** Klein override: full = complete prose prompt (FLUX.2 Klein guide), sent verbatim without camera tags or chips. */
  klein?: { subject?: string; tint?: string; full?: boolean };
};
/** Skin-tone limit per preset (% of the subject); red-tinted species (oregon grape, red stems) get a higher limit. Default 2. */
const SKIN_MAX: Record<string, number> = {};
const PRESETS: Record<string, Preset> = {
  ground: { label: 'Ground', subject: 'soil surface', negExtra: '', scale: 1, tint: '#6a5a44', tintAmount: 0, roughness: 0.85, variation: 0.6, chips: [], aoStrength: 1.3, klein: { subject: 'Seamless tileable soil surface, viewed straight down from directly overhead, perfectly flat orthographic view. Uniform evenly lit surface with flat diffuse overcast light, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.', full: true } },
  sand: { label: 'Beach sand', subject: 'sand grains surface', negExtra: 'water, footprints, dunes, deep ripples', scale: 1, tint: '#b5ab98', tintAmount: 0.15, roughness: 0.8, variation: 0.25, chips: [], aoStrength: 1 },
  cobble: { label: 'Cobble', subject: 'cobblestone surface', negExtra: '', scale: 1, tint: '#808080', tintAmount: 0, roughness: 0.7, variation: 0.5, chips: [], aoStrength: 1.8, klein: { subject: 'Seamless tileable cobblestone surface, viewed straight down from directly overhead, perfectly flat orthographic view. Uniform evenly lit surface with flat diffuse overcast light, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.', full: true } },
  bark: { label: 'Bark', subject: 'conifer bark, deep vertical furrows, thick corky ridges, grey-brown', negExtra: 'tree trunk, branch, leaves', scale: 1, tint: '#6b4a34', tintAmount: 0, roughness: 0.9, variation: 0.5, aoStrength: 1.5, klein: { subject: 'Seamless tileable tree bark texture, viewed straight on, perfectly flat orthographic view. Irregular deep furrows, ridges of uneven width, broken and interlocking, weathered conifer bark, uniform dark grey-brown and mid brown, matte. Uniform evenly lit surface with flat diffuse overcast light, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.', full: true } },
  barkmoss: { label: 'Bark + moss', subject: 'tree bark, fibrous vertical strips, patches of green moss, grey-brown, mossy, temperate North American forest, damp dark green and grey', negExtra: 'tree trunk, branch, leaves', scale: 1, tint: '#6b5040', tintAmount: 0, roughness: 0.9, variation: 0.5, chips: [], aoStrength: 1.5, klein: { subject: 'Seamless tileable tree bark texture, viewed straight on, perfectly flat orthographic view. Fibrous stringy bark peeling in long vertical strips, warm brown and silver-grey, with patches of green moss. Uniform evenly lit surface with flat diffuse overcast light, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.', full: true } },
  rock: { label: 'Rock / ground', subject: 'granite bedrock surface', negExtra: '', scale: 1, tint: '#7a7a7a', tintAmount: 0, roughness: 0.75, variation: 0.6, chips: [], aoStrength: 1.4, klein: { subject: 'Seamless tileable granite bedrock surface, viewed straight down. Uniform evenly lit surface with flat diffuse overcast light, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.', full: true } },
  ...TREE_LAYER_SURFACES,
  moss: { label: 'Ground moss', subject: 'thick sphagnum moss, cushion moss, damp forest floor', negExtra: 'flowers', scale: 1, tint: '#4a6a30', tintAmount: 0, roughness: 0.9, variation: 0.6, chips: ['wet'], aoStrength: 1.3 },
  fern: { label: 'Fern frond', subject: 'single fern frond, entire frond within frame, pinnate leaflets, dark green, glossy, shaded forest understory', negExtra: 'yellow, lime, autumn', scale: 1, tint: '#3E5A2E', tintAmount: 0.3, roughness: 0.8, variation: 1, klein: { subject: 'A wood fern, a full rosette of long arching fronds with many paired, finely toothed leaflets, deep glossy green with darker midribs, living and lush. A single isolated fern centred on a plain solid black background, base touching the bottom edge, fronds arching up and outward, every frond tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', full: true }, foliage: { bg: 'black', canvas: 'tall' } },
  cedar: { label: 'Cedar spray', subject: 'cedar, flat fan-shaped scale-leaf spray, drooping lacy tips, no needles, deep yellow-green, paler underside, evergreen, whole branch in frame', negExtra: 'autumn, orange, fern, needles, brown, lime', scale: 1, tint: '#3F5A2C', tintAmount: 0.3, roughness: 0.8, variation: 1, klein: { subject: 'A cedar, an asymmetric flat branching spray, one main stem curving out from the left with uneven alternating side branchlets of different lengths, lopsided and irregular, drooping tips, scale-like fronds, deep green, living tree. A single isolated hanging spray on a plain solid black background, the cut stem entering from the left edge, the spray longer on one side than the other, every tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', tint: '#3A5A2E', full: true }, foliage: { bg: 'black', cropExempt: 'one' } },
  twig: { label: 'Twig spray (broadleaf)', subject: 'maple twig spray, short woody twig with 6 to 10 opposite five-lobed palmate leaves on long stalks, leaves at true size with gaps between them, deep olive green, whole twig in frame', negExtra: 'autumn, orange, yellow, lime, pile of leaves, single leaf', scale: 1, tint: '#3F5A2C', tintAmount: 0.3, roughness: 0.7, variation: 1, klein: { subject: 'A living maple twig, one short woody grey-brown twig with 6 to 10 large five-lobed palmate leaves in opposite pairs on long reddish stalks, the leaves spread flat with clear gaps between them, deep olive green with paler veins. A single isolated twig on a plain solid black background, the cut stem entering from the bottom edge, every leaf tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', tint: '#3A5A2E', full: true }, foliage: { bg: 'black', cropExempt: 'bottom' } },
  fir: { label: 'Fir needles', subject: 'fir sprig, short flat needles in two rows along the twig, dark yellow-green, paler underside, evergreen, whole branch in frame', negExtra: 'autumn, orange, fern, brown, lime', scale: 1, tint: '#3F5A2C', tintAmount: 0.3, roughness: 0.8, variation: 1, seed: 1314979605, klein: { subject: 'A living fir branch tip, short flat blunt needles about 2 cm long, soft and bottlebrush-dense, packed all around the twigs, deep forest green with brighter yellow-green new tips, dense needles hiding the stem. A single isolated hanging spray on a plain solid black background, the cut stem entering from the left edge and the branch fanning out to the right, every needle tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', tint: '#34502A', full: true }, foliage: { bg: 'black', cropExempt: 'one', canvas: 'tall' } },
  lowbush: { label: 'Low bush', subject: 'low wide spreading evergreen mound, twice as wide as tall, sprawling sideways close to the ground, dense small oval leaves, short woody stems, dark green, whole shrub in frame', negExtra: 'tree, trunk, flowers, lime, single leaf', scale: 1, tint: '#34502a', tintAmount: 0.3, roughness: 0.7, variation: 1, klein: { subject: 'A low mounded evergreen shrub, a low, wide, spreading mound about twice as wide as it is tall, sprawling sideways close to the ground, a dense clump of many small oval leaves on short woody stems, dark glossy green with lighter new leaves at the tips, living. A single isolated shrub centred on a plain solid black background, base touching the bottom edge, spreading sideways in a low dome, every leaf fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', full: true }, foliage: { bg: 'black', cropExempt: 'one' } },
  grass: { label: 'Grass blades', subject: 'clump of tall wild grass blades, upright, narrow blades, muted sage green, front view', negExtra: 'iris, broad leaves, pampas, ornamental, plume', scale: 1, tint: '#6a7a3a', tintAmount: 0.2, roughness: 0.8, variation: 1, klein: { subject: 'A tight clump of wild meadow grass, dozens of thin upright blades with a few curling tips and seed heads, fresh green with pale yellow-green tips, living. A single isolated grass clump centred on a plain solid black background, base touching the bottom edge, growing straight up, every tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', full: true }, foliage: { bg: 'black', cropExempt: 'bottom', canvas: 'tall' } },
};
/** Grass colour chips. Lushest first. A content pack can add more grass presets to the lua list. */
const GRASS_REGION: Record<string, { text: string; tint: string; amount: number; klein?: string }> = {
  Lush: { text: 'lush deep green', tint: '#4a6a2c', amount: 0.3, klein: 'lush deep green grass with fresh growth' },
  Wetland: { text: 'lush green wetland grass', tint: '#557232', amount: 0.3, klein: 'lush green wetland grass' },
  Meadow: { text: 'mid green meadow grass', tint: '#66783a', amount: 0.25 },
  Dry: { text: 'sparse dry straw with a little green at the base', tint: '#a39860', amount: 0.35, klein: 'dry golden bunchgrass' },
};
/** Foliage card size in TF3 (metres) for the grass slot .lua; grass uses its region grass preset. Base preset 'coast' (only width/height/density are taken). */
const CARD_SIZE: Record<string, { width: number; height: number; density: number; note: string }> = {
  fern: { width: 1.0, height: 0.9, density: 2.0, note: 'fern, knee to waist' },
  cedar: { width: 0.7, height: 0.6, density: 1.5, note: 'cedar spray / seedling' },
  fir: { width: 0.7, height: 0.6, density: 1.5, note: 'fir / hemlock sprig / seedling' },
  salal: { width: 1.1, height: 0.8, density: 3.0, note: 'salal shrub, knee to waist' },
  lowbush: { width: 1.2, height: 0.6, density: 2.5, note: 'low mounded shrub, knee high' },
};
/** Chip rows: label column + wrapping chip area (a long row wraps under the chips, not under the label). */
const CHIP_ROW = { display: 'grid', gridTemplateColumns: '62px 1fr', columnGap: 6, alignItems: 'start', marginTop: 4 } as const;
const CHIP_WRAP = { display: 'flex', flexWrap: 'wrap', gap: 4 } as const;
/** Foliage prompt chips (every foliage preset); one term each, placement-safe like the rock / region chips. */
const FOLIAGE_CHIPS: { label: string; chips: { label: string; text: string; only?: string[] }[] }[] = [
  { label: 'Age', chips: ['young', 'mature', 'old'].map((t) => ({ label: t, text: t === 'old' ? 'old growth' : `${t} plant` })) },
  { label: 'Health', chips: ['lush', 'healthy', 'drought-stressed', 'dry'].map((t) => ({ label: t, text: t })) },
  { label: 'Season', chips: [{ label: 'spring flush', text: 'fresh spring flush' }, { label: 'summer', text: 'full summer growth' }, { label: 'autumn', text: 'autumn colours' }, { label: 'winter-dormant', text: 'winter-dormant' }] },
  { label: 'Density', chips: [{ label: 'sparse', text: 'sparse foliage' }, { label: 'medium', text: 'medium foliage density' }, { label: 'dense', text: 'dense foliage' }] },
  { label: 'Extras', chips: [{ label: 'dew', text: 'morning dew drops' }, { label: 'seed heads', text: 'ripe seed heads', only: ['grass'] }, { label: 'sori', text: 'brown sori on the leaflet undersides', only: ['fern'] }, { label: 'cones', text: 'small cones', only: ['fir', 'cedar'] }] },
];
const REGION_LUA: Record<string, string> = { Lush: 'lush', Wetland: 'wetland', Meadow: 'meadow', Dry: 'dry' };
const NEG_CHIPS = ['water', 'footprints', 'snow', 'moss', 'leaves', 'flowers', 'path', 'large rocks', 'soil', 'paint', 'dunes', 'pebbles'];
const chipText = surfaceChipText;
const escRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = (t: string, lead: string) => new RegExp(`${lead}${escRe(t)}(?=\\s*(,|\\.(\\s|$)|$))`, 'i');
/** Where a chip term sat when it was turned off (the item before it), so turning it back on puts it back in the same place. */
const TERM_POS = new Map<string, string>();
/** TERM_POS key: per preset and per field (scope e.g. 'subject:cobble', 'neg:cobble'), so positions never leak between them. */
const posKey = (scope: string, t: string) => `${scope}|${t.toLowerCase()}`;
/** Prose prompts: chips go at the end of the material description (2nd sentence after 'Seamless tileable …', else the 1st), never after 'for a 3D game.' */
const FRAMING = /^(a single isolated|botanical cutout|uniform evenly lit|albedo map|seamless tileable|the cut stem|flat, even, diffuse|orthographic )|\b(solid black background|pitch-black background|game foliage texture|for a 3d game|pbr albedo)\b/i;
/** Prose sentences as [start, fullStopIndex]. */
const sentences = (x: string) => { const out: [number, number][] = []; const re = /\.(\s+|$)/g; let st = 0; let m: RegExpExecArray | null; while ((m = re.exec(x))) { out.push([st, m.index]); st = m.index + m[0].length; } if (st < x.length) out.push([st, x.length]); return out; };
/** Chips go before the full stop of the last material-description sentence (the run before the framing / lighting / 'game foliage texture.' sentences); index of the earliest framing sentence bounds restores. */
const proseSlot = (x: string) => { const ss = sentences(x); let slot = -1; for (const [a, b] of ss) { const t = x.slice(a, b); if (FRAMING.test(t)) { if (slot >= 0) break; continue; } slot = b; } return slot >= 0 ? slot : (ss[0]?.[1] ?? x.length); };
/** A remembered position is used only inside the material description (never in the framing sentences after it). */
const framingStart = (x: string, _at: number) => proseSlot(x) + 1;
/** Exact single-term chips: on = the term is a whole comma item; add inserts once; remove takes out exactly that item. Off then on (or on then off) restores the text. */
export const hasTerm = (s: string, t: string) => !!t && termRe(t, '(^|,\\s*)').test(s.trim());
export const addTerm = (s: string, t: string, scope = '') => {
  const x = s.trim(); if (!t || hasTerm(x, t)) return s; if (!x) return t;
  const after = TERM_POS.get(posKey(scope, t));
  if (after === '') return `${t}, ${x}`;
  if (after) { const m = new RegExp(`(^|,\\s*|\\.\\s+)${escRe(after)}(?=\\s*(,|\\.|$))`, 'i').exec(x); if (m) { const at = m.index + m[0].length; if (!/\.(\s|$)/.test(x) || at < framingStart(x, at)) return `${x.slice(0, at)}, ${t}${x.slice(at)}`; } }
  if (/\.(\s|$)/.test(x)) { const at = proseSlot(x); return `${x.slice(0, at)}, ${t}${x.slice(at)}`; }
  return `${x}, ${t}`;
};
export const removeTerm = (s: string, t: string, scope = '') => {
  if (!hasTerm(s, t)) return s; const x = s.trim();
  const m = termRe(t, ',\\s*').exec(x);
  if (m) { const pre = x.slice(0, m.index); TERM_POS.set(posKey(scope, t), (pre.split(/,|\.\s+/).pop() ?? '').trim()); return x.slice(0, m.index) + x.slice(m.index + m[0].length); }
  TERM_POS.set(posKey(scope, t), '');
  if (x.toLowerCase() === t.toLowerCase()) return '';
  return x.replace(new RegExp(`^${escRe(t)}\\s*,\\s*`, 'i'), '');
};
export const toggleTerm = (s: string, t: string, scope = '') => (hasTerm(s, t) ? removeTerm(s, t, scope) : addTerm(s, t, scope));
/** Preset base text (no chips): a chip term that is already part of it (e.g. Klein Cobble '..., dry.') is not shown as on unless picked. */
export const presetBase = (p: Preset, klein: boolean) => (klein && p.klein?.subject) || p.subject;
/** SD 1.5 negative: NEG-T/NEG-F stays whole; extras are added by priority (the preset's own terms first, then the rest in order),
 *  skipping any that would push it past 75 tokens. Returns the text sent and the extras left out. */
export function fitNegative(base: string, extra: string, presetNeg = '', limit = 75): { text: string; dropped: string[] } {
  const items = extra.split(',').map((x) => x.trim()).filter(Boolean);
  const pre = new Set(presetNeg.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
  const order = [...items.filter((x) => pre.has(x.toLowerCase())), ...items.filter((x) => !pre.has(x.toLowerCase()))];
  const keep = new Set<string>();
  for (const x of order) { const trial = [base, ...items.filter((y) => keep.has(y) || y === x)].join(', '); if (approxTokens(trial) <= limit) keep.add(x); }
  return { text: [base, ...items.filter((y) => keep.has(y))].join(', '), dropped: items.filter((y) => !keep.has(y)) };
}
/** Hook for the parameterised shape-guide generator (Kara, next). Plug a component in here: it gets the preset key and
 *  calls onShape(path) with a generated PNG, which becomes the custom shape guide. null = placeholder only. */
export type ShapeGuideEditorProps = { presetKey: string; onShape: (pngPath: string) => void; familyHint?: string | null; /** per-plant guide variant: growth form + Lua size, so different plants never share a guide file */ formHint?: { form: string; widthM?: number; heightM?: number } | null; /** per-species values from the tree (sets.shapeGuideParams): override the family defaults */ speciesParams?: ShapeGuideParams | null };
export const SHAPE_GUIDE_EDITOR: React.ComponentType<ShapeGuideEditorProps> | null = ShapeGuideEditor;
/** Rough CLIP BPE count (exact count comes back from the service after Generate). */
export const approxTokens = (t: string) => (t.toLowerCase().match(/[a-z0-9]+|[^\sa-z0-9]/g) ?? []).reduce((n, w) => n + (/^[a-z0-9]+$/.test(w) ? Math.max(1, Math.ceil(w.length / 7)) : 1), 0);
/** Klein text encoder limit (Flux2KleinPipeline max_sequence_length default). SD1.5 CLIP reads 75. */
const KLEIN_MAX_TOKENS = 512;
const presetSubject = (p: Preset, klein = false) => (klein && p.klein?.full && p.klein.subject) ? p.klein.subject : [(klein && p.klein?.subject) || p.subject, ...(p.chips ?? []).map(chipText)].join(', ');
const presetTint = (p: Preset, klein = false) => (klein && p.klein?.tint) || p.tint;
type Result = { foliage?: boolean; gen?: string; seed: number; tiled?: boolean; albedo: TexgenImage; seam: SeamResult; maps?: TexgenMaps; urls: Record<string, string>; info: string; rewrittenPrompt?: string };
type SessionShot = { id: string; slotKey: string; seed: number; result: Result };
type CleanedCard = { before: string; after: string; checks: AlphaChecks; png: string; rgba?: string; sourceResult: Result | null; sourcePng: string; maps: TexgenMaps };
const MAP_KEYS = ['albedo', 'normal', 'roughness', 'ao', 'height', 'mga_h'] as const;
const MAP_LABEL: Record<string, string> = { albedo: 'Albedo', normal: 'Normal', roughness: 'Roughness', ao: 'AO', height: 'Height', mga_h: 'MGA+H' };
const newSeed = () => Math.floor(Math.random() * 2 ** 31);
const SLOT_KEY = 'rs.texgen.slot';
/** Open a CollapsibleSection (its state lives in localStorage 'rs.sections.v1'); remount with a new key to apply. */
const openSection = (id: string) => { try { const k = 'rs.sections.v1'; localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k) || '{}') || {}), [id]: true })); } catch { /* ignore */ } };
/** Decode a data: URL without fetch(); the CSP (connect-src) blocks fetching data: URLs. */
function dataUrlToArrayBuffer(url: string): ArrayBuffer {
  const comma = url.indexOf(',');
  if (!url.startsWith('data:') || comma < 0) throw new Error('MGA map is not a data: URL');
  const meta = url.slice(5, comma);
  const body = url.slice(comma + 1);
  if (!/;base64$/i.test(meta)) return new TextEncoder().encode(decodeURIComponent(body)).buffer as ArrayBuffer;
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) out[k] = bin.charCodeAt(k);
  return out.buffer;
}
const INPUT = { width: '100%', font: 'inherit', background: T.well, color: T.coolMist, border: `1px solid ${T.hairlineStrong}`, borderRadius: 3, padding: '3px 6px' } as const;
const PLACEHOLDER_CSS = `.texgen-page input::placeholder, .texgen-page textarea::placeholder { color: ${T.ash}; opacity: 0.55; }`;
export { flattenTree };

type SavedSet = { id: string; name: string; folder?: string };
type Props = {
  collectionDir: string | null;
  /** Library folder (relative to Textures/) to save into; the Save to library picker defaults to it. */
  folder?: string;
  /** Settings to restore (Regen on a generated library card). `initialKey` changes re-apply them. */
  initial?: TexgenSettings | null;
  initialName?: string;
  initialKey?: number;
  onSaved?: (set: SavedSet) => void;
  biomeTarget?: BiomeGenerationTarget | null;
  onSaveAndAssign?: (set: SavedSet) => Promise<void>;
  /** Opens Settings on a section. Hints such as "Settings > Models" use `models`. */
  onOpenSettings?: (section: SettingsSection) => void;
  /** Configured projects library. Ground export without a collection writes under its texgen/exports folder. */
  libraryRoot?: string | null;
  /** Rock live-set hook. Log and stump listen for the asset-target event themselves. */
  onAssignAsset?: (kind: AssetTextureKind, set: TextureSetInfo) => void | Promise<void>;
  /** When false the panel stays mounted but does not paint the status-bar fit chip. */
  shown?: boolean;
};

type SaveTargetKind = 'library' | 'tree' | 'rock' | 'deadwood';

function treeSpeciesLabel(key: string): string {
  for (const g of TREE_GROUPS) {
    const s = g.species.find((x) => x.key === key);
    if (!s) continue;
    return s.chip.toLowerCase().endsWith(g.label.toLowerCase()) ? s.chip : `${s.chip} ${g.label}`;
  }
  return key;
}

/** Flatten the textures:tree result into folder paths ('' = Textures root). */
function flattenTree(node: unknown, out: string[] = []): string[] {
  const n = node as { path?: string; rel?: string; children?: unknown[] } | null;
  if (!n) return out;
  const p = typeof n.path === 'string' ? n.path : typeof n.rel === 'string' ? n.rel : '';
  if (!out.includes(p)) out.push(p);
  for (const c of n.children ?? []) flattenTree(c, out);
  return out;
}

export function mergePackPresets(base: Record<string, Preset>, overlay: Record<string, Partial<Preset>> | null | undefined): Record<string, Preset> {
  if (!overlay) return base;
  const out: Record<string, Preset> = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    if (value && typeof value === 'object') out[key] = { ...(out[key] || {} as Preset), ...value };
  }
  return out;
}

const OPENING_PROMPT = compileCascade(CASCADE_DEFAULT, 'sd15');
const OPENING_PRESET = PRESETS[OPENING_PROMPT.card] ?? PRESETS.ground;

function assistSelect(label: string, value: string, options: { id: string; label: string }[], onChange: (id: string) => void) {
  return (
    <label key={label} style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11 }}>
      {label}
      <select aria-label={label} value={value} style={INPUT} onChange={(e) => onChange(e.target.value)}>
        {options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>
  );
}

/** Inline full-page texture generator (Textures tab > Generator). */
export default function TextureGenPanel({ collectionDir, folder = '', initial, initialName, initialKey, onSaved, biomeTarget, onSaveAndAssign, onAssignAsset, onOpenSettings, libraryRoot = null, shown = true }: Props) {
  const open = true;
  const api = window.rockStudio;
  const [status, setStatus] = useState<TexgenStatus | null>(null);
  const [packPresetOverlay, setPackPresetOverlay] = useState<Record<string, Partial<Preset>>>({});
  const presets = mergePackPresets(PRESETS, packPresetOverlay);
  useEffect(() => {
    const load = window.rockStudio?.getContentPack;
    if (!load) return;
    void load().then((pack) => {
      const prompts = (pack as { prompts?: { presets?: Record<string, Partial<Preset>>; understory?: Parameters<typeof setPackUnderstory>[0]; surfaceChips?: Record<string, SurfaceChipGroup[]> } } | undefined)?.prompts;
      if (prompts?.presets) setPackPresetOverlay(prompts.presets);
      setPackUnderstory(prompts?.understory || []);
      for (const [key, groups] of Object.entries(prompts?.surfaceChips || {})) setSurfaceChipOverride(key, groups);
    }).catch(() => undefined);
  }, []);
  const [presetKey, setPresetKey] = useState(OPENING_PROMPT.card);
  const [subject, setSubject] = useState(OPENING_PROMPT.text);
  const [negExtra, setNegExtra] = useState(OPENING_PRESET.negExtra);
  const [scale, setScale] = useState(OPENING_PRESET.scale);
  const [tint, setTint] = useState(OPENING_PRESET.tint);
  const [tintAmount, setTintAmount] = useState(OPENING_PRESET.tintAmount);
  const [roughness, setRoughness] = useState(OPENING_PRESET.roughness);
  const [variation, setVariation] = useState(OPENING_PRESET.variation);
  const [steps, setSteps] = useState(25);
  const [cfg, setCfg] = useState(6.5);
  const [size, setSize] = useState(512);
  const [fast, setFast] = useState(false);
  const [normalStrength, setNormalStrength] = useState(3);
  const [heightContrast, setHeightContrast] = useState(1.2);
  const [fixMode, setFixMode] = useState<'inpaint' | 'blend'>('inpaint');
  const [seed, setSeed] = useState(1);
  const [seedLock, setSeedLock] = useState(false);
  /** The lock was set by opening a saved texture (not by the user): a new plant unlocks it. */
  const autoLock = useRef(false);
  /** The user typed a seed or rolled the dice since the last generate: Generate uses it even with the lock off. */
  const seedPicked = useRef(false);
  /** Seed field is empty (cleared / whitespace / not a number): Generate uses a random seed; placeholder 'Random'. */
  const [seedEmpty, setSeedEmpty] = useState(false);
  /** The service's card check failed on the current card (cropped, tips...), even if the app alpha check passed. */
  const [cardFailed, setCardFailed] = useState(false);
  const [aoStrength, setAoStrength] = useState(PRESETS.cobble.aoStrength ?? 1);
  const [alphaOpen, setAlphaOpen] = useState(0);
  const [grassSlots, setGrassSlots] = useState<string[]>([]);
  const [grassSlot, setGrassSlot] = useState('');
  const [grassPreset, setGrassPreset] = useState('');
  const [grassPresets, setGrassPresets] = useState<string[]>([]);
  // Kara's plant picker tree (Foliage mode): its Lua size / shape guide are suggestions the user can override.
  const foliageTree = useFoliageTree(api);
  const [treeSets, setTreeSets] = useState<PickerSets | null>(null);
  /** Picker breadcrumb: saved with the texture (generator.picker) and restored on double-click. */
  const pickerState = useRef<PickerState | null>(null);
  const [pickerRestore, setPickerRestore] = useState<{ state: PickerState | null; key: number } | null>(null);
  const treeSil = treeSets?.shapeGuide ? TREE_SIL[treeSets.shapeGuide] ?? null : null;
  /** Chip terms picked explicitly that are also in the preset's base text (key 'preset|term'). */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const baseHas = (t: string) => { const p = presets[presetKey]; return !!p && hasTerm(presetBase(p, isKlein), t) && !(p.chips ?? []).map(chipText).includes(t); };
  const chipOn = (t: string) => (baseHas(t) ? picked.has(`${presetKey}|${t}`) : hasTerm(subject, t));
  const chipClick = (t: string) => {
    if (!baseHas(t)) { setSubject(toggleTerm(subject, t, scope)); return; }
    const k = `${presetKey}|${t}`; const on = !picked.has(k);
    setPicked((v) => { const n = new Set(v); if (on) n.add(k); else n.delete(k); return n; });
    if (on && !hasTerm(subject, t)) setSubject(addTerm(subject, t, scope));
  };
  /** Grass: the region chip that is on picks the Lua params by default; a manual pick that differs shows a warning. */
  const grassRegion = presetKey === 'grass' ? Object.entries(GRASS_REGION).find(([, r]) => hasTerm(subject, r.text) || (!!r.klein && hasTerm(subject, r.klein)))?.[0] ?? '' : '';
  const regionLua = grassRegion ? REGION_LUA[grassRegion] : '';
  useEffect(() => { if (regionLua && grassPresets.includes(regionLua)) setGrassPreset(regionLua); }, [regionLua, grassPresets]);
  const [cardExp, setCardExp] = useState<{ ok: boolean; text: string } | null>(null);
  const activeRequest = useRef(initialKey); activeRequest.current = initialKey;
  const [cur, setCurState] = useState<Result | null>(null);
  // Late results from a previous destination cannot become the current biome's texture.
  const setCur = (value: Result | null | ((prev: Result | null) => Result | null)) => {
    if (activeRequest.current !== initialKey) return;
    setCurState(value);
  };
  const [pins, setPins] = useState<Result[]>([]);
  const triedSeeds = useRef<Set<number>>(new Set()); // seeds generated in this session (Try 4 more seeds skips them)
  const [groundView, setGroundView] = useState(false);
  const [showSeams, setShowSeams] = useState(true);
  const [mapView, setMapView] = useState<(typeof MAP_KEYS)[number]>('albedo');
  const [working, setWorking] = useState<string | null>(null);
  /** "Keep model loaded between generations" (on by default, persisted). Off: the service unloads the pipeline after each generate. */
  const [keepLoaded, setKeepLoaded] = useState<boolean>(() => localStorage.getItem(KEEP_LOADED_KEY) !== '0');
  useEffect(() => { localStorage.setItem(KEEP_LOADED_KEY, keepLoaded ? '1' : '0'); }, [keepLoaded]);
  const [modelSt, setModelSt] = useState<TexgenModelStatus | null>(null);
  const [unloading, setUnloading] = useState(false);
  useEffect(() => { if (!open || !api || working) return; void api.texgenRun('modelStatus', {}).then(setModelSt).catch(() => undefined); }, [open, api, working]);
  async function unloadModel() {
    if (working || unloading) return; // the service is serial anyway; never queue an unload behind a running generate
    setUnloading(true);
    try { const r = await api.texgenRun('modelUnload', {}); if (!r.ok) throw new Error(r.error); setModelSt(r); setErr(null); refreshSysStats(); } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setUnloading(false); }
  }  const [err, setErr] = useState<string | null>(null);
  const [slots, setSlots] = useState<GroundSlotInfo | null>(null);
  const [slot, setSlot] = useState<string>(() => localStorage.getItem(SLOT_KEY) ?? '');
  const [exportName, setExportName] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [exp, setExp] = useState<GroundExportResult | null>(null);
  // alpha cleanup (grass / foliage cards only)
  const [alphaBg, setAlphaBg] = useState(0.5);
  const [alphaNoise, setAlphaNoise] = useState(0.5);
  const [alphaSoft, setAlphaSoft] = useState(0.5);
  /** Card cleanup sliders: foliage defaults (Darcy, Oct 29: Background 0.25, Denoise 0.25, Edge softness 0.235), overridden per species by
   *  the tree's sets.cleanupParams; surfaces keep 0.5 / 0.5 / 0.5. */
  const applyCleanup = (isFoliage: boolean, cp?: CleanupParams | null) => {
    const d = isFoliage ? FOLIAGE_CLEANUP : SURFACE_CLEANUP;
    setAlphaBg(cp?.background ?? d.background); setAlphaNoise(cp?.denoise ?? d.denoise); setAlphaSoft(cp?.edgeSoftness ?? d.edgeSoftness);
  };
  const [alphaMatte, setAlphaMatte] = useState<'key' | 'ml'>('key');
  const [silhouette, setSilhouette] = useState('');
  const [cnStrength, setCnStrength] = useState(0.4);
  const [silList, setSilList] = useState<{ key: string; label: string; presets?: string[]; strength?: number }[]>(SILHOUETTES.map(([key, label]) => ({ key, label, presets: Object.keys(SIL_SUGGEST).filter((p) => SIL_SUGGEST[p] === key) })));
  useEffect(() => { void api.texgenRun('silhouettes', {}).then((r) => { if (r?.ok && Array.isArray(r.silhouettes) && r.silhouettes.length) setSilList(r.silhouettes); }).catch(() => undefined); }, [api]);
  const [models, setModels] = useState<TexgenModelList | null>(null);
  const [ditMode, setDitMode] = useState<'auto' | 'resident' | 'block'>(() => {
    try { const v = localStorage.getItem('rs.texgen.mossDitMode'); return v === 'resident' || v === 'block' ? v : 'auto'; } catch { return 'auto'; }
  });
  const [mossSchedule, setMossSchedule] = useState<'standard' | 'fast'>(() => {
    try { return localStorage.getItem('rs.texgen.mossSchedule') === 'fast' ? 'fast' : 'standard'; } catch { return 'standard'; }
  });
  const [mossSize, setMossSize] = useState<512 | 1024>(512);
  const [mossEnhancer, setMossEnhancer] = useState<boolean>(() => {
    try { return localStorage.getItem('rs.texgen.mossEnhancer') === '1'; } catch { return false; }
  });
  const [mossRewriterMode, setMossRewriterMode] = useState<RewriterMode>(() => {
    try { return normalizeRewriterMode(localStorage.getItem(MOSS_REWRITER_KEY)); } catch { return 'auto'; }
  });
  const [mossRef, setMossRef] = useState('');
  /** Full MOSS negative while the user is editing. Null means the mode default. */
  const [mossNegOverride, setMossNegOverride] = useState<string | null>(null);
  const [batchCount, setBatchCount] = useState<BatchCount>(1);
  const [rewriteFirstOnly, setRewriteFirstOnly] = useState(true);
  /** Caption last written into Material. The next generate sends it verbatim while the box still matches. */
  const rewriteCaption = useRef<string | null>(null);
  const [batchNote, setBatchNote] = useState<string | null>(null);
  const batchStop = useRef(false);
  const [sessionShots, setSessionShots] = useState<SessionShot[]>([]);
  const sessionShotsRef = useRef<SessionShot[]>([]);
  const chooseDit = (v: 'auto' | 'resident' | 'block') => { setDitMode(v); try { localStorage.setItem('rs.texgen.mossDitMode', v); } catch { /* ignore */ } };
  const chooseSchedule = (v: 'standard' | 'fast') => { setMossSchedule(v); try { localStorage.setItem('rs.texgen.mossSchedule', v); } catch { /* ignore */ } };
  const chooseEnhancer = (on: boolean) => { setMossEnhancer(on); try { localStorage.setItem('rs.texgen.mossEnhancer', on ? '1' : '0'); } catch { /* ignore */ } };
  const chooseRewriter = (v: string) => {
    const next = normalizeRewriterMode(v);
    setMossRewriterMode(next);
    try { localStorage.setItem(MOSS_REWRITER_KEY, next); } catch { /* ignore */ }
    try { window.dispatchEvent(new Event('rs-texgen-rewriter')); } catch { /* ignore */ }
  };
  /** A reference photo is read by the Prompt Rewriter, so attaching one turns the rewriter on. */
  const attachMossReference = (path: string) => {
    const next = (path || '').trim();
    setMossRef(next);
    if (next) chooseEnhancer(true);
  };
  const [modelChoice, setModelChoice] = useState<Partial<Record<TexgenUseCase, string>>>({});
  const [refImage, setRefImage] = useState('');
  const [referenceThumb, setReferenceThumb] = useState('');
  const [resultRef, setResultRef] = useState<{ path: string; seed: number } | null>(null);
  const [rock, setRock] = useState<RockState>(ROCK_DEFAULT);
  const [rockExtra, setRockExtra] = useState('');
  /** Klein reference / shape guide per generation: default (preset), custom file, or none. */
  type RefSel = { mode: 'default' | 'custom' | 'none'; path?: string };
  const [refSel, setRefSel] = useState<RefSel>({ mode: 'default' });
  const [shapeSel, setShapeSel] = useState<RefSel>({ mode: 'default' });
  const [kleinDefs, setKleinDefs] = useState<Record<string, { reference?: { path: string; label: string }; shapes?: { path: string; label: string }[] }>>({});
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  useEffect(() => { void api?.texgenRun('kleinDefaults', {}).then((r) => { if (r?.ok && r.presets) setKleinDefs(r.presets); }).catch(() => undefined); }, [api]);
  const thumb = (f?: string) => { if (!f || thumbs[f] !== undefined) return; setThumbs((t) => ({ ...t, [f]: '' })); void api.texgenRun('refPreview', { path: f, sub: 'refthumbs' }).then(async (r) => { const d = r?.ok && r.png ? (await api.texgenReadPng(r.png)) ?? '' : ''; setThumbs((t) => ({ ...t, [f]: d })); }).catch(() => undefined); };
  const [tab, setTab] = useState<'surface' | 'foliage'>('surface');
  useEffect(() => { const d = kleinDefs[presetKey] ?? {}; thumb(refSel.mode === 'custom' ? refSel.path : refSel.mode === 'default' ? d.reference?.path : undefined); thumb(shapeSel.mode === 'custom' ? shapeSel.path : shapeSel.mode === 'default' ? d.shapes?.[0]?.path : undefined); }, [presetKey, refSel, shapeSel, kleinDefs]); // eslint-disable-line react-hooks/exhaustive-deps
  const [ipaScale, setIpaScale] = useState(0.6);
  const [silCut, setSilCut] = useState(false);
  const [silCard, setSilCard] = useState('');
  const [alpha, setAlpha] = useState<CleanedCard | null>(null);
  const currentAlpha = alpha && cur && alpha.sourceResult === cur && alpha.sourcePng === cur.albedo.png ? alpha : null;
  const [split, setSplit] = useState(0.5);
  const [cardOnGround, setCardOnGround] = useState(false);

  const foliage = presets[presetKey]?.foliage;
  const useCase: TexgenUseCase = foliage ? 'foliage' : 'surface';
  const model = modelChoice[useCase] ?? defaultModel(models, useCase);
  const modelInfo = models?.models.find((m) => m.id === model);
  // Same fit rule as the status-bar meter and the service (_fit_stop): red = this model genuinely won't fit right now.
  const { stats: sys } = useSysStats();
  useEffect(() => {
    setSelectedModel(shown && open && modelInfo ? { id: modelInfo.id, name: modelInfo.name, runner: modelInfo.runner, sizeGB: modelInfo.sizeGB, vramGB: modelInfo.vramGB, diskBytes: modelInfo.diskBytes } : null);
  }, [shown, open, modelInfo]);
  useEffect(() => () => setSelectedModel(null), []);
  const fit = fitCheck(sys, modelInfo ? { id: modelInfo.id, name: modelInfo.name, runner: modelInfo.runner, sizeGB: modelInfo.sizeGB, vramGB: modelInfo.vramGB, diskBytes: modelInfo.diskBytes } : null);
  const residentLoaded = !!(modelSt?.loaded || sys?.texgen?.loaded);  // Refresh the resident-model line when the panel opens and whenever a job finishes (generate, retries, tileable...).
  const isKlein = modelInfo ? modelInfo.runner === 'klein' : model.startsWith('flux2-klein');
  const isMoss = modelInfo ? modelInfo.runner === 'moss' : model === 'moss';
  const isProse = isKlein || isMoss;
  /** TERM_POS scope for subject chips: per preset and per model family (SD tag list vs Klein/MOSS prose). */
  const scope = `subject:${presetKey}:${isProse ? (isMoss ? "moss" : "klein") : "sd"}`;
  const loadModels = () => { void api?.texgenRun('models', {}).then((r) => { if (r?.ok) setModels(r); }).catch(() => undefined); };
  useEffect(() => { loadModels(); const on = () => { setModelChoice({}); loadModels(); }; window.addEventListener('rs-texgen-models', on); return () => window.removeEventListener('rs-texgen-models', on); }, [api]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Switch model for this mode; swaps the preset's Klein subject/tint in or out only if the user hasn't edited them. */
  const chooseModel = (id: string) => {
    const p = presets[presetKey]; const nextRunner = models?.models.find((m) => m.id === id)?.runner;
    const nextProse = nextRunner === 'klein' || nextRunner === 'moss';
    if (resultRef) {
      if (nextRunner === 'klein') setRefSel({ mode: 'custom', path: resultRef.path });
      else if (nextRunner === 'moss') attachMossReference(resultRef.path);
      else setRefImage(resultRef.path);
    }
    if (cascadeText && subject === cascadeText) {
      const compiled = compileCascade(cascade, treeFamily(id));
      setCascade(compiled.state); setCascadeText(compiled.text); setSubject(compiled.text); setCascadeNote({ badge: compiled.badge, status: compiled.status });
      if (compiled.tree) setAssistNote(compiled.tree);
      if (compiled.negative && nextRunner !== 'klein') { setNegExtra(compiled.negative); setMossNegOverride(null); }
    } else if (p && subject === defaultSubject(presetKey, isProse, rock)) setSubject(defaultSubject(presetKey, nextProse, rock));
    if (p && tint === presetTint(p, isProse)) setTint(presetTint(p, nextProse));
    setModelChoice((c) => ({ ...c, [useCase]: id }));
  };
  /** Klein and MOSS presets are full prose (background, framing, light already in the text): send verbatim. */
  const kleinFull = isProse && !!presets[presetKey]?.klein?.full;
  const looksProse = (s: string) => /seamless tileable|albedo map|pbr albedo|game foliage texture|botanical cutout|solid black background|pitch-black background|orthographic (straight-on|flat-lay)/i.test(s);
  /** Rock 'Extra details' always go last, untouched by chips. */
  const subjectFull = useMemo(() => foldMaterialExtra(subject, rockExtra, presetKey), [subject, rockExtra, presetKey]);
  const sdCamera = foliage ? cameraFor(foliage.bg) : BARK_PRESETS.has(presetKey) ? BARK_CAMERA : CAMERA;
  const prompt = useMemo(() => {
    const verbatim = verbatimRewrittenPrompt({ subject, extra: rockExtra, presetKey, caption: rewriteCaption.current });
    if (verbatim) return verbatim;
    return (kleinFull || (isProse && looksProse(subjectFull))) ? subjectFull : `${subjectFull}, ${sdCamera}`;
  }, [subject, rockExtra, presetKey, subjectFull, sdCamera, kleinFull, isProse]);
  const mossKind = mossNegativeKind(presetKey, !!foliage);
  const negBase = mossKind === 'foliage' ? NEG_F : mossKind === 'bark' ? NEG_T : NEG_GROUND;
  const mossNegDefault = useMemo(() => defaultMossNegative(mossKind, negExtra), [mossKind, negExtra]);
  const mossNegative = mossNegOverride ?? mossNegDefault;
  const negFit = useMemo(() => fitNegative(negBase, negExtra, presets[presetKey]?.negExtra ?? ''), [negExtra, negBase, presetKey]);
  const negative = negFit.text;
  const negDropped = negFit.dropped.map((x) => x.toLowerCase());
  const treeCat = treeSets?.category ?? null;
  const [restored, setRestored] = useState<TexgenSettings | null>(null);
  /** The restore line names the picked plant (picker breadcrumb), not the base preset the card was built on (blackberry said "preset fern"). */
  const restoredPlant = (() => {
    const sp = restored?.picker?.picks?.species;
    if (!sp) return '';
    if (sp.custom) return sp.custom;
    return (foliage && treeSets?.name) || (sp.id ? sp.id.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '');
  })();  /** Set name default: the picked species, else the last pick, else the preset label. */
  const defaultSetName = (restored && initialName) || (foliage && treeSets?.name) || presets[presetKey]?.label || presetKey;
  // Klein: exact count with its own text-encoder tokenizer (main process, local tokenizer.json); else approx x1.1 (Tester: approx undercounts Qwen3 by up to ~10%).
  const [kleinTok, setKleinTok] = useState<{ text: string; n: number } | null>(null);
  useEffect(() => { if (!isKlein || !api?.texgenCountTokens) return; let dead = false; const t = setTimeout(() => { void api.texgenCountTokens!(prompt).then((r) => { if (!dead && r?.ok && typeof r.tokens === 'number') setKleinTok({ text: prompt, n: r.tokens }); }).catch(() => undefined); }, 150); return () => { dead = true; clearTimeout(t); }; }, [prompt, isKlein]); // eslint-disable-line react-hooks/exhaustive-deps
  const tokExact = isKlein && kleinTok?.text === prompt;
  const promptTok = tokExact ? kleinTok!.n : isProse ? Math.ceil(approxTokens(prompt) * 1.1) : approxTokens(prompt);
  /** Klein foliage always ends with the plain-black-background framing the presets use (Material edits included). */
  const rewrittenVerbatim = verbatimRewrittenPrompt({ subject, extra: rockExtra, presetKey, caption: rewriteCaption.current });
  const promptOut = rewrittenVerbatim ? rewrittenVerbatim : (foliage && isProse && !hasFraming(prompt) ? `${prompt.replace(/[\s.,;]+$/, '')}. ${framingFor(treeCat)}` : prompt);
  const tokLimit = isProse ? KLEIN_MAX_TOKENS : 75;
  const negTok = approxTokens(negative);

  useEffect(() => {
    if (!open || !api) return;
    void api.texgenStatus().then(setStatus);
    void api.texgenListGroundSlots().then(setSlots);
    void api.grassListSlots().then((g) => setGrassSlots(g.slots ?? [])).catch(() => setGrassSlots([]));
    void api.grassPresets().then((g) => { const k = Object.keys(g.presets ?? {}); setGrassPresets(k); setGrassPreset((v) => v || k.find((x) => x === 'meadow') || k[0] || ''); }).catch(() => undefined);
  }, [open, api]);
  useEffect(() => { if (slot) localStorage.setItem(SLOT_KEY, slot); }, [slot]);
  const [saveFolder, setSaveFolder] = useState(folder);
  const [folders, setFolders] = useState<string[]>([]);
  const [saveName, setSaveName] = useState('');
  const [saveTargetKind, setSaveTargetKind] = useState<SaveTargetKind>('library');
  const [saveSpecies, setSaveSpecies] = useState('');
  const [saveTreeSlot, setSaveTreeSlot] = useState<'bark' | 'leaf'>('bark');
  const [deadwoodMode, setDeadwoodMode] = useState<'log' | 'stump'>('log');
  /** Preset chip shown selected; cleared when a plant is picked in the tree (the preset stays the card's base settings). */
  const [presetChip, setPresetChip] = useState(true);
  const [saved, setSaved] = useState<{ ok: boolean; text: string } | null>(null);
  const [madeTileable, setMadeTileable] = useState(false);
  const lastBiomeSave = useRef<{ result: Result; cleanup: CleanedCard | null; name: string; folder: string; set: SavedSet } | null>(null);
  const [confirmBiomeAssign,setConfirmBiomeAssign] = useState(false);
  useEffect(() => {
    if (!biomeTarget) return;
    const latest = latestForSlot(sessionShotsRef.current, slotGalleryKey(biomeTarget));
    setCur(latest?.result ?? null);
    if (latest) { setSeed(latest.result.seed); setSeedEmpty(false); }
    setSaved(null); setErr(null); lastBiomeSave.current = null; setConfirmBiomeAssign(false);
    if (initialName) setSaveName(initialName);
    // A new destination shows that slot's latest session texture, or nothing when this slot has no runs yet.
  }, [biomeTarget?.requestKey]);
  useEffect(() => { setSaveFolder(folder); }, [folder]);
  useEffect(() => {
    if (!api) return;
    void api.textureTree().then((t) => {
      const list = flattenTree(t.tree);
      setFolders(list.includes('') ? list : ['', ...list]);
    }).catch(() => setFolders(['']));
  }, [api, saved]);
  useEffect(() => {
    if (!initial) return;
    const g = normalizeTexgenSettings(initial);
    setResultRef(g.resultReference ?? null); setRefImage(g.resultReference?.path ?? ''); setRefSel(g.resultReference ? { mode: 'custom', path: g.resultReference.path } : { mode: 'default' });
    setRock(normalizeRockState(g.rockBuilder)); setRockExtra(g.rockExtra ?? ''); setTab(presets[g.preset]?.foliage ? 'foliage' : 'surface');
    setPresetKey(g.preset); setSubject(g.subject); setNegExtra(g.negExtra); setSeed(g.seed); setSeedEmpty(false); setScale(g.scale); setTint(g.tint);
    setTintAmount(g.tintAmount); setRoughness(g.roughness); setVariation(g.variation); setSteps(g.steps); setCfg(g.cfg); setSize(g.size);
    setFast(g.fast); setNormalStrength(g.normalStrength); setHeightContrast(g.heightContrast); setFixMode(g.fixMode); setMadeTileable(g.madeTileable);
    if (g.model) { const k = presets[g.preset]?.foliage ? 'foliage' : 'surface'; setModelChoice((c) => ({ ...c, [k]: g.model })); }
    if (g.model === 'moss' && g.resultReference?.path) attachMossReference(g.resultReference.path);
    setMossNegOverride(g.model === 'moss' && typeof g.negative === 'string' ? g.negative : null);
    setRestored(g);
    const sessionShot = latestForSlot(sessionShotsRef.current, slotGalleryKey(biomeTarget));
    setCur(sessionShot?.result ?? null);
    if (sessionShot) { setSeed(sessionShot.result.seed); setSeedEmpty(false); }
    setSaved(null); setAoStrength(g.aoStrength); setSeedLock(true); autoLock.current = true;
    if (initialName) setSaveName(initialName);
    setPresetChip(!initialName && !(g.picker && Object.keys((g.picker as PickerState).picks ?? {}).length)); // opened from the library: no preset chip is pressed
    setPickerRestore({ state: (g.picker as PickerState | undefined) ?? null, key: initialKey ?? Date.now() }); // older sets: no picker, nothing restored
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialKey]);

  const modelReady = modelInfo ? modelInfo.installed : model === 'sd15' ? !!status?.models?.sd15 : !!status?.registry?.[model];
  const ready = !!status?.ok && modelReady && !!status.gpu;

  const defaultSubject = (k: string, kl: boolean, r: RockState = ROCK_DEFAULT) => (k === 'rock' ? buildRock(r, kl) : presetSubject(presets[k], kl));
  /** Built rock prompt edited by hand: chips stop overwriting it until 'Rebuild from chips'. */
  const rockEdited = presetKey === 'rock' && subject.trim() !== buildRock(rock, isKlein);
  const setRockAnd = (r: RockState) => { if (rockEdited) return; const next = normalizeRockState(r); setRock(next); setSubject(buildRock(next, isKlein)); };
  /** What the current card was generated from; a change (e.g. the Grass region chip) marks the card out of date. */
  const norm = (x: string) => x.trim().replace(/\s+/g, ' ');
  const genSig = JSON.stringify([presetKey, norm(subject), norm(rockExtra), norm(negExtra), tint.toLowerCase(), Math.round(tintAmount * 1000), model, isMoss ? mossEnhancer : false, isMoss ? mossRef : (isKlein ? refSel : refImage)]);
  const applyPreset = (k: string) => {
    setPicked((v) => new Set([...v].filter((x) => !x.startsWith(`${k}|`))));
    const p = presets[k]; setTab(p.foliage ? 'foliage' : 'surface'); setRock(ROCK_DEFAULT); setRockExtra(''); setResultRef(null); setRefImage(''); setMossRef(''); setRefSel({ mode: 'default' }); setShapeSel({ mode: 'default' }); setCascadeText(null); setCascadeNote(null);
    const presetRunner = models?.models.find((m) => m.id === (modelChoice[p.foliage ? 'foliage' : 'surface'] ?? defaultModel(models, p.foliage ? 'foliage' : 'surface')))?.runner;
    const kl = presetRunner === 'klein' || presetRunner === 'moss';
    setPresetKey(k); setPresetChip(true); setSubject(defaultSubject(k, !!kl)); setNegExtra(p.negExtra); setMossNegOverride(null); setAoStrength(p.aoStrength ?? 1); setAlpha(null); setCardExp(null); setScale(p.scale); setTint(presetTint(p, kl)); setTintAmount(p.tintAmount);
    applyCleanup(!!p.foliage);
    setRoughness(p.roughness); setVariation(p.variation); // the seed is never changed by a preset (a typed seed stays)
    setGrassPreset((v) => (k === 'grass' ? (v.startsWith('card:') || !v ? grassPresets.find((x) => x === 'meadow') ?? grassPresets[0] ?? '' : v) : `card:${k}`));
  };
  const png = async (f: string) => (await api.texgenReadPng(f)) ?? '';

  async function derive(albedo: TexgenImage, sub: string) {
    const d = await api.texgenRun('derive', { path: albedo.png, sub, strength: normalStrength, heightContrast, roughLevel: roughness, aoStrength });
    if (!d.ok) throw new Error(d.error);
    const urls: Record<string, string> = { albedo: await png(albedo.png) };
    for (const k of MAP_KEYS.slice(1)) urls[k] = await png(d.maps[k as keyof TexgenMaps].png);
    return { maps: d.maps as TexgenMaps, urls };
  }

  /** Model-specific generate args. Later batch runs can turn the rewriter and reference photo off. */
  const modelArgsFor = (plan: { useRewriter: boolean; useReference: boolean }) => {
    const mossFlags = mossRunArgs(plan, mossRef);
    return { keepLoaded, ...(isKlein
    ? { model, negative: undefined, kleinPreset: presetKey, ...(plan.useReference ? (refSel.mode === 'custom' && refSel.path ? { reference: refSel.path } : refSel.mode === 'none' ? { refOff: true } : {}) : { refOff: true }), ...(shapeSel.mode === 'custom' && shapeSel.path ? { extraReferences: [shapeSel.path] } : shapeSel.mode === 'none' ? { shapeOff: true } : {}), ...(SKIN_MAX[presetKey] ? { skinMax: SKIN_MAX[presetKey] } : {}) }
    : isMoss ? { model, negative: mossSchedule === 'standard' ? mossNegative : undefined, enhancer: mossFlags.enhancer, rewriterMode: mossRewriterMode, ditMode, mossSchedule, ...(mossFlags.reference ? { reference: mossFlags.reference } : {}), ...(foliage ? {} : { mossSize }), ...(SKIN_MAX[presetKey] ? { skinMax: SKIN_MAX[presetKey] } : {}) }
    : { model, ...(SKIN_MAX[presetKey] ? { skinMax: SKIN_MAX[presetKey] } : {}) }) };
  };
  const modelArgs = () => modelArgsFor({ useRewriter: isMoss && mossEnhancer, useReference: isMoss ? !!mossRef : !!(refImage || (isKlein && refSel.mode !== 'none')) });
  const referenceCapable = isKlein || isMoss || !!foliage;
  const activeResultRef = referenceCapable && resultRef && (isMoss ? mossRef === resultRef.path : isKlein ? refSel.mode === 'custom' && refSel.path === resultRef.path : refImage === resultRef.path);
  useEffect(() => {
    let cancelled = false;
    setReferenceThumb('');
    if (activeResultRef) void api.texgenReadPng(resultRef.path).then(url => { if (!cancelled) setReferenceThumb(url ?? ''); });
    return () => { cancelled = true; };
  }, [activeResultRef ? resultRef.path : '']);
  async function useCurrentAsReference() {
    if (!cur || working || !referenceCapable) return;
    setErr(null); setWorking('Preparing reference...');
    try {
      const r = await api.texgenRun('useAsReference', { path: cur.albedo.png });
      if (!r.ok || !r.path) throw new Error(r.error || 'Could not prepare reference');
      const next = { path: r.path as string, seed: cur.seed };
      setReferenceThumb(cur.urls.albedo ?? ''); setResultRef(next);
      if (isMoss) attachMossReference(next.path);
      else { setRefSel({ mode: 'custom', path: next.path }); setRefImage(next.path); }
      // No model switch, generation, prompt edit or seed change: the next Generate uses this stable snapshot.
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }
  /** Signature of the card after Material (and a cleared Extra details field) change. */
  const materialGen = (nextSubject: string, nextExtra: string) => JSON.stringify([presetKey, norm(nextSubject), norm(nextExtra), norm(negExtra), tint.toLowerCase(), Math.round(tintAmount * 1000), model, isMoss ? mossEnhancer : false, isMoss ? mossRef : (isKlein ? refSel : refImage)]);
  /** Write a rewriter caption into Material. Does not touch the Prompt Rewriter checkbox. */
  const applyRewrittenPrompt = (caption: string) => {
    const next = materialAfterRewrite({ rewrittenPrompt: caption, subject, extra: rockExtra, presetKey });
    if (!next) return null;
    rewriteCaption.current = next.subject.trim();
    setSubject(next.subject);
    if (next.clearedExtra) setRockExtra(next.extra);
    return next;
  };
  const assemblePrompt = (subjectText: string, extraText: string) => {
    const verbatim = verbatimRewrittenPrompt({ subject: subjectText, extra: extraText, presetKey, caption: rewriteCaption.current });
    if (verbatim) return verbatim;
    const full = foldMaterialExtra(subjectText, extraText, presetKey);
    const prose = (isProse && !!presets[presetKey]?.klein?.full) || (isProse && looksProse(full));
    const base = prose ? full : `${full}, ${sdCamera}`;
    return foliage && isProse && !hasFraming(base) ? `${base.replace(/[\s.,;]+$/, '')}. ${framingFor(treeCat)}` : base;
  };
  async function generate(s: number, retries = 6) {
    if (working) return;
    if (fit.known && !fit.ok) {
      setErr(fit.reason || 'Not enough free memory for this model.');
      return;
    }
    seedPicked.current = false; setSeedEmpty(false); setCardFailed(false);
    setAlpha(null); setSaved(null); setErr(null); setExp(null); setBatchNote(null); setRestored(null); // the 'Regenerate this seed' line belongs to the opened set only
    batchStop.current = false;
    const photoAttached = isMoss ? !!mossRef : !!(refImage || (isKlein && refSel.mode !== 'none'));
    const plans = planBatchRuns({
      count: batchCount,
      seeds: distinctSeeds(batchCount, s, newSeed),
      rewriteFirstOnly: isMoss && !mossEnhancer ? false : rewriteFirstOnly,
      rewriterEnabled: isMoss && mossEnhancer,
      referenceAttached: isMoss ? mossEnhancer && photoAttached : photoAttached,
    });
    const galleryKey = slotGalleryKey(biomeTarget);
    let liveSubject = subject;
    let liveExtra = rockExtra;
    let livePrompt = promptOut;
    let finished = 0;
    try {
      for (const plan of plans) {
        if (batchStop.current) {
          setBatchNote(`Stopped after ${finished} / ${plans.length}.`);
          break;
        }
        setWorking(plan.progressLabel);
        setSeed(plan.seed);
        const sub = activeResultRef && plan.useReference ? `v${plan.seed}_ref_${Date.now()}` : `v${plan.seed}`;
        const g = await api.texgenRun('generate', { sub, name: 'albedo', seed: plan.seed, prompt: livePrompt, negative, steps: fast ? 6 : steps, cfg: fast ? 1.5 : cfg, lcm: fast, size, scale, variation, tint, tintAmount, outSize: 1024, tile: !foliage, ...(foliage ? { foliage: true, retries: seedLock ? 0 : retries, alphaBg, alphaNoise, alphaSoft, matte: alphaMatte, backdrop: foliage.bg, cropExempt: foliage.cropExempt ?? '', canvas: foliage.canvas ?? '', ...(silhouette && !isKlein && !isMoss ? { silhouette, cnStrength, silCut } : {}), ...(plan.useReference && refImage && !isKlein && !isMoss ? { reference: refImage, ipaScale } : {}) } : {}), ...modelArgsFor(plan) });
        if (!g.ok) throw new Error(g.error);
        const used: number = g.seedUsed ?? plan.seed;
        setCardFailed(!!foliage && !!g.cardChecks && !g.cardChecks.ok);
        for (const t of g.seedTries ?? [{ seed: used }]) triedSeeds.current.add(t.seed);
        setSeed(seedAfterResult({ requested: plan.seed, seedUsed: g.seedUsed })); // the field shows the seed of the card on screen (retries too)
        const retried = g.seedTries && g.seedTries.length > 1 ? ` | auto-retry: ${g.seedTries.map((t: { seed: number; ok: boolean; fail: string[] }) => `${t.seed} ${t.ok ? 'ok' : t.fail.join('/')}`).join(', ')}` : '';
        const rewrittenPrompt = isMoss && plan.useRewriter && typeof g.rewrittenPrompt === 'string' && g.rewrittenPrompt.trim() ? g.rewrittenPrompt.trim() : '';
        const handed = rewrittenPrompt ? materialAfterRewrite({ rewrittenPrompt, subject: liveSubject, extra: liveExtra, presetKey }) : null;
        if (handed) {
          rewriteCaption.current = handed.subject.trim();
          liveSubject = handed.subject;
          liveExtra = handed.extra;
          livePrompt = assemblePrompt(liveSubject, liveExtra);
          setSubject(handed.subject);
          if (handed.clearedExtra) setRockExtra(handed.extra);
        }
        setWorking(plans.length > 1 ? `Deriving maps ${plan.index} / ${plans.length}...` : 'Deriving maps\u2026');
        const d = await derive(g.albedo, sub);
        const warn = !isKlein && g.truncated ? ` | prompt over ${tokLimit} tokens (${g.promptTokens}/${g.negativeTokens}), tail ignored` : '';
        setSilCard(g.silhouetteCard?.png ?? '');
        const sc = g.surfaceChecks ? ` | Make tileable (auto): seam ${sc0(g.surfaceChecks.seamBefore)} \u2192 ${sc0(g.surfaceChecks.seamAfter)}, lighting gradient ${g.surfaceChecks.gradientRawPct}% \u2192 ${g.surfaceChecks.gradientPct}%${g.surfaceChecks.ok ? '' : ` | check failed: ${g.surfaceChecks.fail.join(', ')}`}` : '';
        const memoryNote = g.recycle ? ` | Model unloaded after generation: ${g.recycleInfo?.reason || 'memory safeguard'}` : '';
        const mossNote = isMoss ? ` | ${g.offload === 'resident' ? 'Resident DiT' : 'block offload'}${g.schedule === 'fast' ? ' | Fast 8-step' : ''}${g.scheduleFallback ? ` | ${g.scheduleFallback}` : ''}${g.enhancer ? ' | prompt rewritten' : ''}${g.embedCache === 'hit' ? ' | embed cache' : ''}` : '';
        const mtag = g.modelName ? `${g.modelName}${g.reference ? ' + reference' : ''} | ` : '';
        const resultGen = handed ? materialGen(handed.subject, handed.extra) : genSig;
        const result: Result = { foliage: !!foliage, gen: resultGen, seed: used, tiled: !!g.madeTileable, albedo: g.albedo, seam: g.seam, ...d, ...(rewrittenPrompt ? { rewrittenPrompt } : {}), info: `${mtag}seed ${used}${retried}${sc}${memoryNote}${mossNote}${g.silhouetteName ? ` | silhouette ${g.silhouetteName}${g.cardChecks?.silIoU != null ? ` IoU ${g.cardChecks.silIoU}` : ''}` : ''}${g.canvas ? ` | canvas ${g.canvas[0]}x${g.canvas[1]} fitted with margin` : ''} | ${g.steps} steps CFG ${g.cfg} ${g.size}px (Lanczos to 1024) | ${g.ms} ms | peak VRAM ${g.peakReservedMB} MB ${isKlein ? '' : ` | tokens ${g.promptTokens}/75${warn}`}` };
        const shot: SessionShot = { id: `${galleryKey}:${used}:${Date.now()}:${plan.index}`, slotKey: galleryKey, seed: used, result };
        const nextShots = rememberShot(sessionShotsRef.current, shot);
        sessionShotsRef.current = nextShots;
        setSessionShots(nextShots);
        setSaved(null); setCur(result);
        finished += 1;
        const gx = g as { error?: string; ramStop?: string; warning?: string };
        if (gx.ramStop) setErr(gx.ramStop); // Kara's wording from the service; the numbers are in texgen.log
        else if (gx.error) setErr(`Auto-retry stopped: ${gx.error}${g.cardChecks && !g.cardChecks.ok ? ` The card shown failed (${(g.cardChecks.fail ?? []).join(', ')}).` : ''}`);
        else if (foliage && seedLock && g.cardChecks && !g.cardChecks.ok) setErr(`Seed ${plan.seed} is locked, so it was not auto-retried: the card failed (${(g.cardChecks.fail ?? []).join(', ')}). Edit the prompt and Generate again, or unlock the seed to let it try other seeds.`);
        else if (foliage && g.cardChecks && !g.cardChecks.ok) setErr(gx.warning || `The card failed its checks (${(g.cardChecks.fail ?? []).join(', ')}) on every seed tried. Edit the prompt, or Try 4 more seeds.`);
        if (gx.ramStop || gx.error) break;
        if (foliage) { setWorking('Alpha cleanup\u2026'); await cleanAlpha(g.albedo.png, result); openSection('texgen.alpha'); setAlphaOpen((n) => n + 1); }
      }
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }

  /** Failed card: generate 4 more seeds (service auto-retry off) and pin every one whose card passes the alpha checks. */
  async function tryMoreSeeds() {
    if (!foliage) return;
    if (fit.known && !fit.ok) {
      setErr(fit.reason || 'Not enough free memory for this model.');
      return;
    }
    setErr(null);
    // One job through the service's retry path (pre-check, recycle and continue like auto-retries), sequential seeds.
    const seeds = moreSeeds(cur?.seed ?? seed, triedSeeds.current, 4);
    const s0 = seeds[0];
    let passed = 0;
    try {
      {
        setWorking(`Trying seeds ${s0}\u2013${seeds[3]}\u2026`);
        const sub = `v${s0}`;
        const g = await api.texgenRun('generate', { sub, name: 'albedo', seed: s0, prompt: promptOut, negative, steps: fast ? 6 : steps, cfg: fast ? 1.5 : cfg, lcm: fast, size, scale, variation, tint, tintAmount, outSize: 1024, tile: false, foliage: true, retries: seeds.length - 1, collectAll: true, alphaBg, alphaNoise, alphaSoft, matte: alphaMatte, backdrop: foliage.bg, cropExempt: foliage.cropExempt ?? '', canvas: foliage.canvas ?? '', ...(silhouette && !isKlein && !isMoss ? { silhouette, cnStrength, silCut } : {}), ...(refImage && !isKlein && !isMoss ? { reference: refImage, ipaScale } : {}), ...modelArgs() });
        if (!g.ok) throw new Error(g.error);
        const tries: { seed: number }[] = g.seedTries ?? [];
        for (const t of tries) triedSeeds.current.add(t.seed);
        for (const pc of ((g as { passed?: unknown[] }).passed ?? []) as { seed: number; albedo: TexgenImage; seam: Result['seam']; ms: number }[]) {
          const d = await derive(pc.albedo, `v${pc.seed}`);
          const r: Result = { foliage: true, seed: pc.seed, tiled: false, albedo: pc.albedo, seam: pc.seam, ...d, info: `seed ${pc.seed} | card passed (Try 4 more seeds) | ${pc.ms} ms` };
          passed++;
          setPins((p) => [...p.filter((x) => x.albedo.png !== r.albedo.png), r].slice(-6));
        }
        const stop = (g as { ramStop?: string }).ramStop;
        setTryMsg(`${passed} of ${tries.length} seeds (${tries.map((t) => t.seed).join(', ')}) passed and were pinned${passed ? '; click one to show it' : ''}`);
        if (stop) throw new Error(stop);
      }
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }
  const [tryMsg, setTryMsg] = useState<string | null>(null);
  const sc0 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

  async function makeTileable() {
    if (!cur) return;
    setErr(null); setWorking('Making tileable\u2026');
    try {
      const sub = `v${cur.seed}_t${Date.now() % 100000}`;
      const t = await api.texgenRun('tileable', { sub, path: cur.albedo.png, mode: fixMode, seed: cur.seed });
      if (!t.ok) throw new Error(t.error);
      const d = await derive(t.albedo, sub);
      setCur({ foliage: cur.foliage, gen: cur.gen, seed: cur.seed, tiled: true, albedo: t.albedo, seam: t.seam, ...d, ...(cur.rewrittenPrompt ? { rewrittenPrompt: cur.rewrittenPrompt } : {}), info: `${cur.info} | Make tileable (${fixMode}): ratio ${t.before.ratio} \u2192 ${t.seam.ratio}` });
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }

  /** Regen: same seed and settings, then Make tileable again if the saved set had it. */
  async function rebuild() {
    const s = seed;
    await generate(s);
    if (madeTileable) setPendingTile(s);
  }
  const [pendingTile, setPendingTile] = useState<number | null>(null);
  useEffect(() => {
    if (pendingTile != null && cur && cur.seed === pendingTile && !cur.tiled && !working) { setPendingTile(null); void makeTileable(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingTile, cur, working]);

  function currentSettings(seedValue: number, tiled: boolean): TexgenSettings {
    return { version: 1, preset: presetKey, subject, negExtra, seed: seedValue, scale, tint, tintAmount, roughness, variation, steps, cfg, size, fast,
      normalStrength, heightContrast, aoStrength, fixMode, madeTileable: tiled, prompt, negative: isKlein ? '' : (isMoss ? mossNegative : negative), model,
      ...(presetKey === 'rock' ? { rockBuilder: rock, rockExtra } : {}),
      ...(resultRef && (isKlein ? refSel.mode === 'custom' && refSel.path === resultRef.path : refImage === resultRef.path) ? { resultReference: resultRef } : {}),
      ...(foliage && pickerState.current && Object.keys(pickerState.current.picks).length ? { picker: pickerState.current } : {}) };
  }

  async function applyDirectAssign(set: TextureSetInfo): Promise<string> {
    if (saveTargetKind === 'tree') {
      if (!saveSpecies) throw new Error('Choose a tree species to assign.');
      assignSpeciesTexture(saveSpecies, saveTreeSlot, set);
      const noun = saveTreeSlot === 'leaf' ? 'foliage' : 'bark';
      return `Saved "${set.name}" and assigned it to ${treeSpeciesLabel(saveSpecies)} ${noun}. The library file is reused; nothing was copied again.`;
    }
    if (saveTargetKind !== 'rock' && saveTargetKind !== 'deadwood') throw new Error('Choose a save target.');
    const kind: AssetTextureKind = saveTargetKind === 'deadwood' ? deadwoodMode : 'rock';
    rememberAssetTextureTarget(kind, { setId: set.id, name: set.name });
    await onAssignAsset?.(kind, set);
    const label = kind === 'rock' ? 'Rock' : kind === 'log' ? 'Log' : 'Stump';
    return `Saved "${set.name}" and assigned it to ${label}. The library file is reused; nothing was copied again.`;
  }

  async function saveToLibrary(assign = false, universalConfirmed = false) {
    if (!cur?.maps || working || saveInFlight.current) return;
    if (assign && (!biomeTarget || !onSaveAndAssign)) return;
    if (assign && biomeTarget?.scope === 'all' && !universalConfirmed) { setConfirmBiomeAssign(true); return; }
    const direct = !assign && saveTargetKind !== 'library';
    saveInFlight.current = true;
    setConfirmBiomeAssign(false); setErr(null); setSaved(null); setWorking(assign || direct ? 'Saving and assigning...' : 'Saving to library...');
    let persisted: SavedSet | null = null;
    try {
      const name = (saveName.trim() || defaultSetName).slice(0,80);
      const resultFoliage = cur.foliage ?? !!foliage;
      if (resultFoliage && !currentAlpha) throw new Error('Run Re-clean this card before saving: background cleanup is missing or belongs to another result. The original image was not saved.');
      const cleanup = resultFoliage ? currentAlpha : null;
      const saveAlbedo = cleanup?.png ?? cur.albedo.png;
      const saveMaps = cleanup?.maps ?? cur.maps;
      const previous = lastBiomeSave.current;
      let full: TextureSetInfo | null = null;
      if (assign && previous?.result === cur && previous.cleanup === cleanup && previous.name === name && previous.folder === saveFolder) {
        persisted = previous.set;
      } else {
        const mgaUrl = !cleanup && cur.urls.mga || (await png(saveMaps.mga.png));
        const mgaPng = dataUrlToArrayBuffer(mgaUrl);
        const r = await api.saveTextureSet({ name, folder:saveFolder||undefined, mgaPng,
          files:{albedo:saveAlbedo,normal:saveMaps.normal.png,roughness:saveMaps.roughness.png,ao:saveMaps.ao.png,height:saveMaps.height.png},
          generator:currentSettings(cur.seed,!!cur.tiled) });
        full = r;
        persisted={id:r.id,name:r.name,folder:r.folder};
        lastBiomeSave.current={result:cur,cleanup,name,folder:saveFolder,set:persisted};
        onSaved?.(persisted);
      }
      if (assign) {
        await onSaveAndAssign!(persisted);
        setSaved({ok:true,text:`Saved and assigned to ${biomeTarget!.collectionName} / ${biomeTarget!.slotLabel}`});
      } else if (direct) {
        if (!full) throw new Error('Saved texture was not found in the library.');
        setSaved({ ok: true, text: await applyDirectAssign(full) });
      } else setSaved({ok:true,text:`Saved "${persisted.name}" to the texture library. Nothing assigned automatically.`});
    } catch(e) {
      const message=String((e as Error).message??e);
      setErr(message);
      if (assign && persisted) setSaved({ok:false,text:`Saved "${persisted.name}". Assignment could not be confirmed; retry safely or check Biomes. The saved texture is retained.`});
      else if (direct && persisted) setSaved({ok:false,text:`Saved "${persisted.name}". Assignment could not be confirmed; the saved texture is retained.`});
    } finally { saveInFlight.current = false; setWorking(null); }
  }

  async function exportGround() {
    if (!cur?.maps) return;
    setErr(null); setWorking('Exporting\u2026');
    try {
      const name = exportName.trim() || `rs_ground_${presetKey}`;
      const r = await api.texgenExportGround({ collectionDir, slot: slot || undefined, name: slot ? undefined : name, overwrite,
        maps: { albedo: cur.albedo.rgba, mga_h: cur.maps.mga_h.rgba, normal: cur.maps.normal.rgba }, meta: { preset: presetKey, role: biomeTarget?.slotRole, slotRole: biomeTarget?.slotRole, tileSizeMeters: biomeTarget?.tileSizeMeters, model, seed: cur.seed, prompt, negative, scale, tint, tintAmount, roughness, variation, seam: cur.seam } });
      setExp(r);
      if (!r.ok) setErr(r.error ?? 'Export failed');
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }

  async function runAlpha() {
    const f = await api.selectFile({ title: 'Grass / foliage card (PNG)', ...(cur?.albedo.png ? { defaultPath: cur.albedo.png.replace(/[\\/][^\\/]*$/, '') } : {}), filters: [{ name: 'Images', extensions: ['png', 'tga', 'jpg'] }] });
    const file = typeof f === 'string' ? f : (f as { path?: string } | null)?.path;
    if (!file) return;
    setErr(null); setWorking('Cleaning alpha\u2026');
    try { await cleanAlpha(file); } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }
  /** Alpha cleanup to a 512x512 grass card (raw RGBA kept for the slot export). */
  async function cleanAlpha(file: string, sourceResult: Result | null = cur?.albedo.png === file ? cur : null) {
    setAlpha(null); setSaved(null);
    const r = await api.texgenRun('alpha', { sub: 'alpha', path: file, ...(isKlein ? { repair: true } : {}), name: `card_${Date.now() % 100000}`, bg: alphaBg, noise: alphaNoise, softness: alphaSoft, matte: alphaMatte, outSize: 512, backdrop: foliage?.bg, cropExempt: foliage?.cropExempt ?? '', ...(isKlein && shapeSel.mode === 'custom' && shapeSel.path ? { extraReferences: [shapeSel.path] } : {}), ...(silCut && silCard ? { silCut: true, silMask: silCard } : {}) });
    if (!r.ok) throw new Error(r.error);
    // Derive the other maps from the exact resized/fitted transparent card, never the opaque source.
    const d = await derive(r.image, `alpha/maps_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    setAlpha({ before: await png(r.before.png), after: await png(r.image.png), checks: r.checks, png: r.image.png, rgba: r.image.rgba, sourcePng: file, sourceResult, maps: d.maps });
  }
  /** Foliage card -> existing grass slot only (512, BC3 albedo+alpha / BC5 normal / BC1), same guards as Grass slot export. */
  async function exportCard() {
    if (!alpha?.rgba || !grassSlot) return;
    setErr(null); setCardExp(null); setWorking('Exporting grass card\u2026');
    try {
      const r = await api.grassExportSlot({ collectionDir: collectionDir ?? '', slot: grassSlot, overwrite, params: (grassPreset === 'tree' && treeSets?.lua ? { preset: 'coast', width: treeSets.lua.widthM, height: treeSets.lua.heightM, density: treeSets.lua.density } : grassPreset.startsWith('card:') && CARD_SIZE[grassPreset.slice(5)] ? { preset: 'coast', width: CARD_SIZE[grassPreset.slice(5)].width, height: CARD_SIZE[grassPreset.slice(5)].height, density: CARD_SIZE[grassPreset.slice(5)].density } : { preset: grassPreset }) as never, card: { rgba: alpha.rgba, normalStrength } });
      setCardExp({ ok: r.ok, text: r.ok ? `Replaced slot ${grassSlot}: ${r.dir}` : String(r.error ?? 'Export failed') });
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }

  const url = cur?.urls[mapView] ?? '';
  const seamColor = (bad: boolean) => (bad ? T.oxideLight : T.sapLight);
  const tile = 240;
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewPan, setPreviewPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const panDrag = useRef<{ id: number; x: number; y: number; px: number; py: number } | null>(null);
  const zoomRef = useRef<HTMLDivElement>(null);
  const saveInFlight = useRef(false);
  const resetPreviewView = () => { setPreviewZoom(1); setPreviewPan({ x: 0, y: 0 }); setPanning(false); panDrag.current = null; };
  const panPointer = (contentW = 0, contentH = 0) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (previewZoom <= 1 || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      panDrag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, px: previewPan.x, py: previewPan.y };
      setPanning(true);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const drag = panDrag.current;
      if (!drag || drag.id !== e.pointerId) return;
      const view = e.currentTarget.getBoundingClientRect();
      setPreviewPan(clampPreviewPan({ x: drag.px + (e.clientX - drag.x), y: drag.py + (e.clientY - drag.y) }, previewZoom, view.width, view.height, contentW, contentH));
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      if (panDrag.current?.id !== e.pointerId) return;
      panDrag.current = null;
      setPanning(false);
    },
    onPointerCancel: () => { panDrag.current = null; setPanning(false); },
  });
  useEffect(() => {
    const el = zoomRef.current; if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault(); e.stopPropagation();
      setPreviewZoom((z) => {
        const next = Math.max(0.5, Math.min(6, z * Math.exp(-e.deltaY * 0.0015)));
        if (next <= 1) setPreviewPan({ x: 0, y: 0 });
        return next;
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [tab]);
  const galleryKey = slotGalleryKey(biomeTarget);
  const slotGallery = galleryForSlot(sessionShots, galleryKey);
  const showShot = (shot: SessionShot) => {
    setAlpha(null); setSaved(null); setCur(shot.result); setSeed(shot.result.seed); setSeedEmpty(false);
  };
  // preview content colour (not UI chrome): average TF3 PNW forest-floor albedo, to judge the card as it sits in game
  const GROUND_PREVIEW = '#4a4535';
  const alphaControls = (
    <>
              <div style={{ display: 'grid', gridTemplateColumns: foliage ? '1fr' : 'repeat(3, 1fr)', gap: 8 }}>
                {([['Background', alphaBg, setAlphaBg, 'How aggressively the border background colour is keyed'], ['Denoise', alphaNoise, setAlphaNoise, 'Drop specks and fill pinholes'], ['Edge softness', alphaSoft, setAlphaSoft, 'Blur before the TF3 0.5 cut falloff']] as const).map(([label, v, set, title]) => (
                  <div className="field" key={label} title={title}><div className="label-row"><span>{label}</span></div>
                    <FineSlider min={0} max={1} step={0.05} value={v} ariaLabel={label} onChange={(e) => (set as (n: number) => void)(Number(e.target.value))} /></div>
                ))}
              </div>
              <div className="field" title="Colour key: keys the plain backdrop. ML: IS-Net matte on the CPU (models\\isnet), refined by the same cleanup">
                <div className="label-row"><span>Matte</span></div>
                <select value={alphaMatte} onChange={(e) => setAlphaMatte(e.target.value as 'key' | 'ml')} style={{ width: '100%' }}>
                  <option value="key">Colour key (backdrop)</option>
                  <option value="ml">ML matte (IS-Net, CPU)</option>
                </select>
              </div>
    </>
  );
  const checker = `repeating-conic-gradient(${T.hairlineStrong} 0% 25%, ${T.well} 0% 50%) 0 0 / 16px 16px`;

  // Ctrl+S = Save to library, only when there is an unsaved result; never while typing.
  const pageRef = useRef<HTMLDivElement>(null);
  const ctrlSRef = useRef<() => void>(() => {});
  // One filled accent: Save to library while a result is unsaved, otherwise Generate.
  const hasResult = !!cur?.maps;
  const unsavedResult = hasResult && !saved?.ok;
  ctrlSRef.current = () => { if (unsavedResult && !working) void saveToLibrary(); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.repeat || e.key.toLowerCase() !== 's') return;
      if (isTypingTarget(e)) return;
      if (!pageRef.current || pageRef.current.offsetParent === null) return;
      e.preventDefault();
      ctrlSRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const [assistQuery, setAssistQuery] = useState('');
  const [assistNote, setAssistNote] = useState<TreeCompileResult | null>(null);
  const [cascade, setCascade] = useState<CascadeState>(CASCADE_DEFAULT);
  const [cascadeText, setCascadeText] = useState<string | null>(OPENING_PROMPT.text);
  const [cascadeNote, setCascadeNote] = useState<{ badge: string; status: string } | null>({ badge: OPENING_PROMPT.badge, status: OPENING_PROMPT.status });
  const applyOwned = (next: CascadeState, family = isMoss ? 'moss' : isKlein ? 'flux2-klein-4b' : 'sd15') => {
    const compiled = compileCascade(next, family);
    const card = compiled.card;
    const preset = presets[card];
    if (!preset) return;
    if (card !== presetKey) {
      setPresetKey(card);
      setAoStrength(preset.aoStrength ?? 1);
      setScale(preset.scale);
      setTint(presetTint(preset, isProse));
      setTintAmount(preset.tintAmount);
      setRoughness(preset.roughness);
      setVariation(preset.variation);
      applyCleanup(!!preset.foliage);
      setGrassPreset((v) => (card === 'grass' ? (v.startsWith('card:') || !v ? grassPresets.find((x) => x === 'meadow') ?? grassPresets[0] ?? '' : v) : `card:${card}`));
      if (compiled.negative == null) setNegExtra(preset.negExtra);
    }
    setTab(preset.foliage ? 'foliage' : 'surface');
    setMossNegOverride(null);
    if (compiled.negative != null && !isKlein) setNegExtra(compiled.negative);
    setSubject(compiled.text);
    setCascade(compiled.state);
    setCascadeText(compiled.text);
    setCascadeNote({ badge: compiled.badge, status: compiled.status });
    setAssistNote(compiled.tree);
  };
  const biomeCascadeKey = biomeTarget?.requestKey;
  const biomeModel = biomeTarget && initialKey === biomeTarget.requestKey && typeof initial?.model === 'string' ? initial.model : '';
  useEffect(() => {
    if (!biomeTarget || biomeCascadeKey == null) return;
    const family = biomeModel || (isMoss ? 'moss' : isKlein ? 'flux2-klein-4b' : 'sd15');
    setRockExtra('');
    applyOwned(cascadeForBiomeTarget(biomeTarget, cascade), family);
    // A new Generate New destination fills Ground Surface once. Dropdown and Material edits do not retrigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [biomeCascadeKey]);
  const applyTreePrompt = (q?: string) => {
    const query = (q ?? assistQuery).trim();
    if (!query) return;
    const family = isMoss ? 'moss' : isKlein ? 'flux2-klein-4b' : 'sd15';
    const compiled = compileTreePrompt(query, family);
    const card = compiled.target === 'foliage' ? (compiled.card === 'fir' || compiled.card === 'cedar' || compiled.card === 'twig' ? compiled.card : 'twig') : 'bark';
    if (presetKey !== card) applyPreset(card);
    setSubject(compiled.text);
    if (!isKlein) { setNegExtra(compiled.negative); setMossNegOverride(null); }
    setAssistQuery(query);
    setAssistNote(compiled);
  };
  return (
    <div ref={pageRef} className="texgen-page" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: T.panel, color: T.coolMist }}>
        <style>{PLACEHOLDER_CSS}</style>
        <header style={{ display: 'flex', alignItems: 'center', padding: '8px 16px', borderBottom: `1px solid ${T.hairline}` }}>
          <span className="section-title" style={{ margin: 0 }}>Texture generator</span>
          <span className="hint tg-gpu-line" style={{ marginLeft: 'auto', textAlign: 'right' }}>
            {status == null ? 'Starting the texture service…' : ready ? `${modelInfo?.name ?? 'Model'} is ready` : !status.ok ? 'Texture service is not ready. Download a model in Settings if this stays up.' : <>{modelInfo?.name ?? 'Model'} is not installed. <button type="button" className="settings-jump" onClick={() => onOpenSettings?.('models')}>Settings &gt; Models</button></>}
          </span>
        </header>
        {restored && (
          <div className="hint" style={{ padding: '6px 16px', color: T.mist, borderBottom: `1px solid ${T.hairline}` }}>
            Restored generator settings{initialName ? ` from "${initialName}"` : ''}: seed {restored.seed}, {restoredPlant ? <>plant {restoredPlant}</> : <>preset {presets[restored.preset]?.label ?? restored.preset}</>}{restored.madeTileable ? ', Make tileable' : ''}.
            <button type="button" className="outline" style={{ marginLeft: 8 }} disabled={!ready || !!working} onClick={() => void rebuild()}>Regenerate this seed</button>
          </div>
        )}
        <div className="body" style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(240px, 320px) minmax(0, 1fr)', gap: 16, overflow: 'hidden', padding: 16 }}>
          <div className="tg-col" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
          <div className="tg-controls-scroll" style={{overflowY:'auto', flex: '1 1 auto', minHeight:0, paddingRight:8}}>
            <div className="btn-row tight" role="tablist" aria-label="Texture mode" style={{ marginBottom: 6 }}>
              {(['surface', 'foliage'] as const).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'ghost tg-select selected' : 'ghost tg-select'} onClick={() => applyOwned(patchCascade(cascade, { mode: t }))}>{t === 'surface' ? 'Surface' : 'Foliage'}</button>
              ))}
            </div>
            <div className="field">
              <div className="label-row"><span>Material</span><button type="button" className="ghost" style={{ marginLeft: 'auto', padding: '0 8px' }} title="Restore the assistant defaults for this prompt" onClick={() => applyOwned(resetCascade(cascade))}>Reset</button></div>
              <textarea rows={4} value={subject} aria-label="Material prompt" onChange={(e) => setSubject(e.target.value)} spellCheck={false} style={{ ...INPUT, resize: 'vertical' }} title="Subject first, tag style. Camera/lighting terms and the NEG-T negative are added automatically." />
              {presetKey === 'rock' && (
                <>
                  <div className="label-row" style={{ marginTop: 4 }}><span>Extra details</span></div>
                  <input value={rockExtra} spellCheck={false} onChange={(e) => setRockExtra(e.target.value)} style={INPUT} placeholder="e.g. thin quartz veins, a few fossil imprints" aria-label="Extra details" title="Added at the very end of the prompt" />
                </>
              )}
              <div className="hint" style={{ color: promptTok > tokLimit ? T.oxideLight : !isProse && promptTok > 65 ? T.brass : T.ash }}>{tokExact ? '' : '\u2248'}{promptTok}/{tokLimit} tokens{isKlein ? (tokExact ? ' (Klein tokenizer)' : ' (approx)') : isMoss ? ' (MOSS prose)' : ' incl. camera terms'}{promptOut !== prompt ? ' + black-background framing added on Generate' : ''}{promptTok > tokLimit ? ' \u2014 tail is ignored, shorten the prompt' : ''}</div>
            </div>
            <div className="field" title="Model for this generation. The default per mode is set in Settings > Models; models.json adds more.">
              <div className="label-row"><span>Model</span>{model === suggestedModel(models, useCase, presetKey) && <span style={{ fontSize: 10, color: T.mist, border: `1px solid ${T.navy}`, background: 'var(--accent-wash)', borderRadius: 3, padding: '0 5px' }}>Suggested</span>}<button type="button" className="settings-jump" style={{ marginLeft: 'auto' }} onClick={() => onOpenSettings?.('models')}>Settings &gt; Models</button></div>
              <select value={model} onChange={(e) => chooseModel(e.target.value)} style={INPUT} aria-label="Model">
                {((models?.models ?? [{ id: 'sd15', name: 'Stable Diffusion 1.5', installed: !!status?.models?.sd15 }]) as { id: string; name: string; installed: boolean }[]).map((m) => (
                  <option key={m.id} value={m.id} disabled={!m.installed}>{m.name}{m.id === suggestedModel(models, useCase, presetKey) ? ' (suggested)' : ''}{m.installed ? '' : ' (not installed)'}</option>
                ))}
              </select>
            </div>
            <details className="tg-model-setup">
              <summary>Model setup</summary>
              {(presetKey === 'tree_moss' || presetKey === 'tree_lichen') && <div className="hint">Material only for tree layers. Bark and coverage are added separately in Trees.</div>}
              {isKlein && <div className="hint">{foliage ? 'Klein: 4 steps, no negative prompt; a reference photo is used directly. Fir/cedar: stem at the left edge; cedar uses a flat-spray shape guide.' : 'Klein surfaces: Make tileable, the seam check and the lighting-gradient check always run.'}</div>}
              {isMoss && <div className="hint">MOSS-Image: the compiled prompt goes in directly. Prompt Rewriter stays off until you check it. Attaching a reference photo checks that box; unchecking it leaves the photo unused. Qwen rewrites the positive prompt only while the box is on, then the text encoder, LM head, and vision tower are dropped before diffusion. Auto keeps the DiT on the GPU at 512 and 512x768, and uses block offload at 1024.</div>}
            {isMoss && (
              <div className="field">
                <div className="label-row"><span>DiT mode</span></div>
                <select value={ditMode} aria-label="DiT mode" style={INPUT} onChange={(e) => chooseDit(e.target.value as 'auto' | 'resident' | 'block')}>
                  <option value="auto">Auto</option>
                  <option value="resident">Resident DiT</option>
                  <option value="block">Low-VRAM block offload</option>
                </select>
                <div className="hint">Auto uses Resident DiT for 512 and 512x768 on a 16 GB GPU with about 12 GB free, and block offload otherwise.</div>
                <div className="label-row" style={{ marginTop: 6 }}><span>Sampler</span></div>
                <select value={mossSchedule} aria-label="MOSS sampler" style={INPUT} onChange={(e) => chooseSchedule(e.target.value as 'standard' | 'fast')}>
                  <option value="standard">Standard, 20 steps, CFG 3</option>
                  <option value="fast">Fast, 8-step DMD LoRA, CFG 1</option>
                </select>
                <div className="hint">{modelInfo?.loraInstalled ? 'The 8-step LoRA is installed. Fast mode uses it at strength 1.' : <>Fast mode needs the 8-step DMD LoRA from <button type="button" className="settings-jump" onClick={() => onOpenSettings?.('models')}>Settings &gt; Models</button>. Until then it uses the standard 20-step sampler.</>}</div>
                <div className="label-row" style={{ marginTop: 6 }}><span>Prompt Rewriter</span></div>
                <select value={mossRewriterMode} aria-label="Prompt Rewriter mode" style={INPUT} onChange={(e) => chooseRewriter(e.target.value)}>
                  <option value="auto">Auto</option>
                  <option value="gpu">Fast (GPU)</option>
                  <option value="stream">Low VRAM (Layer stream)</option>
                </select>
                <div className="hint">Auto uses the fast GPU rewriter when about 9 GB of VRAM is free after the DiT is offloaded, and streams one layer at a time otherwise. Fast keeps Qwen on the GPU and caches attention. Low VRAM is the layer-by-layer path.</div>
                <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                  <input type="checkbox" aria-label="Prompt Rewriter" checked={mossEnhancer} onChange={(e) => chooseEnhancer(e.target.checked)} />
                  Prompt Rewriter
                  <span role="status">{mossEnhancer ? 'enhancer on' : 'enhancer off'}</span>
                </label>
                <div className="hint">Off unless checked. When on, Qwen rewrites the positive prompt, writes that caption into Material, and caches it. Unchecking it stops the rewriter and the vision tower on every run, including run 1 of a batch. Reroll of that caption hits the cache. Reset restores the assistant prompt.</div>
                <div className="label-row" style={{ marginTop: 6 }}><span>Reference photo</span></div>
                <div className="btn-row tight">
                  <button type="button" aria-label="MOSS reference photo" onClick={async () => { const f = await api.selectFile({ title: 'Reference photo for the Prompt Rewriter', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] }); if (f) attachMossReference(f); }}>Add reference…</button>
                  {mossRef && <><span className="hint" title={mossRef}>{mossRef.split(/[\\/]/).pop()}</span><button type="button" aria-label="Clear MOSS reference" onClick={() => setMossRef('')}>Clear reference</button></>}
                </div>
                <div className="hint">MOSS reads this photo through the Prompt Rewriter when that box is on: colour palette, surface structure, grain, wear, lichen, moss, and leaf shape. Your texture constraints stay in place, including a seamless tileable top-down surface or an isolated foliage cutout, with no scene, sky, horizon, or text. Attaching a photo checks Prompt Rewriter. The vision tower loads only for that rewrite and is freed before the DiT. Clearing the photo and rerolling the caption still uses the cache.</div>
                {mossRef && !mossEnhancer && <div className="hint">Reference photo is only used when Prompt Rewriter is on.</div>}
                {!foliage && (
                  <>
                    <div className="label-row" style={{ marginTop: 6 }}><span>Surface size</span></div>
                    <select value={mossSize} aria-label="MOSS surface size" style={INPUT} onChange={(e) => setMossSize(Number(e.target.value) >= 1024 ? 1024 : 512)}>
                      <option value={512}>512 (can stay resident)</option>
                      <option value={1024}>1024 (block offload)</option>
                    </select>
                  </>
                )}
              </div>
            )}
            </details>
            {fit.warn && <div className="hint" style={{ color: T.brass }}>{fit.warn}</div>}
            <div className="field" aria-label="Prompt Assistant">
              <div className="label-row"><span>Prompt Assistant</span></div>
              {cascade.mode === 'surface' && (
                <div role="group" aria-label="Surface category" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 6 }}>
                  {([['ground', 'Ground Surface'], ['bark', 'Bark Surface']] as const).map(([id, label]) => (
                    <button key={id} type="button" aria-pressed={cascade.surfaceCategory === id} className={cascade.surfaceCategory === id ? 'ghost tg-select selected' : 'ghost tg-select'} onClick={() => applyOwned(patchCascade(cascade, { surfaceCategory: id }))}>{label}</button>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {cascade.mode === 'surface' && cascade.surfaceCategory === 'ground' && (<>
                  {assistSelect('Biome', cascade.ground.biome, BIOMES, (biome) => applyOwned(patchCascade(cascade, { ground: { biome } })))}
                  {assistSelect('Surface Type', cascade.ground.surface, surfacesFor(cascade.ground.biome), (surface) => applyOwned(patchCascade(cascade, { ground: { surface } })))}
                  {assistSelect('Material', cascade.ground.material, materialsFor(cascade.ground.biome, cascade.ground.surface), (material) => applyOwned(patchCascade(cascade, { ground: { material } })))}
                  {assistSelect('Primary Colour', cascade.ground.primary, primaryOptions('ground'), (primary) => applyOwned(patchCascade(cascade, { ground: { primary } })))}
                  {assistSelect('Secondary Colour', cascade.ground.secondary, secondaryOptions(cascade.ground.primary), (secondary) => applyOwned(patchCascade(cascade, { ground: { secondary } })))}
                  {assistSelect('Form / Scale', cascade.ground.form, formsFor(cascade.ground.surface), (form) => applyOwned(patchCascade(cascade, { ground: { form } })))}
                </>)}
                {((cascade.mode === 'surface' && cascade.surfaceCategory === 'bark') || (cascade.mode === 'foliage' && cascade.foliage.type === 'tree')) && (() => {
                  const branch = cascade.mode === 'foliage' ? cascade.foliage : cascade.bark;
                  const setTree = (patch: Partial<typeof branch>) => applyOwned(patchCascade(cascade, cascade.mode === 'foliage' ? { foliage: patch } : { bark: patch }));
                  return <>
                    {cascade.mode === 'foliage' && assistSelect('Foliage Type', cascade.foliage.type, FOLIAGE_TYPES, (type) => applyOwned(patchCascade(cascade, { foliage: { type: type as CascadeState['foliage']['type'] } })))}
                    {assistSelect('Region', branch.region, REGIONS, (region) => setTree({ region }))}
                    {assistSelect('Tree Group', branch.group, ASSIST_GROUPS, (group) => setTree({ group: group as CascadeState['bark']['group'] }))}
                    {assistSelect('Family', branch.family, familiesFor(branch.region, branch.group), (family) => setTree({ family }))}
                    {assistSelect('Species', branch.species, speciesFor(branch.region, branch.group, branch.family), (species) => setTree({ species }))}
                    {assistSelect('Age', branch.age, AGES, (age) => setTree({ age: age as CascadeState['bark']['age'] }))}
                    {assistSelect('Primary Colour', branch.primary, primaryOptions('tree'), (primary) => setTree({ primary }))}
                    {assistSelect('Secondary Colour', branch.secondary, secondaryOptions(branch.primary), (secondary) => setTree({ secondary }))}
                  </>;
                })()}
                {cascade.mode === 'foliage' && cascade.foliage.type !== 'tree' && (<>
                  {assistSelect('Foliage Type', cascade.foliage.type, FOLIAGE_TYPES, (type) => applyOwned(patchCascade(cascade, { foliage: { type: type as CascadeState['foliage']['type'] } })))}
                  {assistSelect('Biome / Region', cascade.foliage.biome, BIOMES, (biome) => applyOwned(patchCascade(cascade, { foliage: { biome } })))}
                  {assistSelect('Species / Variant', cascade.foliage.variant, variantsFor(cascade.foliage.type, cascade.foliage.biome), (variant) => applyOwned(patchCascade(cascade, { foliage: { variant } })))}
                  {assistSelect('Primary Colour', cascade.foliage.primary, primaryOptions('tree'), (primary) => applyOwned(patchCascade(cascade, { foliage: { primary } })))}
                  {assistSelect('Secondary Colour', cascade.foliage.secondary, secondaryOptions(cascade.foliage.primary), (secondary) => applyOwned(patchCascade(cascade, { foliage: { secondary } })))}
                </>)}
                <div>
                  <span className="hint">Opt-in details</span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px', marginTop: 4 }}>
                    {detailsFor(cascade).map((detail) => {
                      const selected = cascade.mode === 'foliage' ? cascade.foliage.details : cascade.surfaceCategory === 'bark' ? cascade.bark.details : cascade.ground.details;
                      const on = selected.includes(detail.id);
                      const next = on ? selected.filter((id) => id !== detail.id) : [...selected, detail.id];
                      return (
                        <label key={detail.id} style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 11 }}>
                          <input type="checkbox" aria-label={`Opt-in detail ${detail.label}`} checked={on} onChange={() => applyOwned(patchCascade(cascade, cascade.mode === 'foliage' ? { foliage: { details: next } } : cascade.surfaceCategory === 'bark' ? { bark: { details: next } } : { ground: { details: next } }))} />
                          {detail.label}
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
              {cascadeNote && <div className="hint" style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}><span style={{ fontSize: 10, color: T.mist, border: `1px solid ${T.navy}`, borderRadius: 3, padding: '0 5px', whiteSpace: 'nowrap' }}>{cascadeNote.badge}</span><span>{cascadeNote.status}</span></div>}
              <div className="hint">Each choice filters the next. Optional details stay out until checked. It writes Material for the selected model and does not generate.</div>
            </div>
            <div className="field">
              <div className="label-row"><span>Negative prompt</span><button type="button" className="ghost" style={{ marginLeft: 'auto', padding: '0 8px' }} aria-label="Reset negative prompt" title="Restore this mode's default negative prompt" onClick={() => { setMossNegOverride(null); if (!isMoss) setNegExtra(presets[presetKey]?.negExtra ?? ''); }}>Reset</button></div>
              {isMoss ? (
                <textarea rows={3} value={mossNegative} aria-label="Negative prompt" spellCheck={false} onChange={(e) => setMossNegOverride(e.target.value)} style={{ ...INPUT, resize: 'vertical' }} />
              ) : (
                <input value={negExtra} aria-label="Negative prompt" spellCheck={false} onChange={(e) => setNegExtra(e.target.value)} style={INPUT} />
              )}
              {(isKlein || (isMoss && mossSchedule === 'fast')) && (
                <div className="hint" style={{ color: T.brass }}>{isKlein ? '[Negative prompt is not used with FLUX.2 Klein]' : '[Negative prompt is not used in MOSS Fast 8-step (CFG 1) mode]'}</div>
              )}
              {!isMoss && !isKlein && (
                <>
                  <div className="btn-row tight" style={{ flexWrap: 'wrap', marginTop: 4 }}>
                    {NEG_CHIPS.map((c) => <Chip key={c} on={hasTerm(negExtra, c)} dim={hasTerm(negExtra, c) && negDropped.includes(c)} title={hasTerm(negExtra, c) && negDropped.includes(c) ? "doesn't fit in SD 1.5's 75 tokens" : c} onClick={() => setNegExtra(toggleTerm(negExtra, c, `neg:${presetKey}`))}>{c}</Chip>)}
                  </div>
                  <div className="hint" style={{ color: negTok > tokLimit ? T.brass : T.ash }}>Negative {'\u2248'}{negTok}/{tokLimit} tokens ({foliage ? 'NEG-F' : 'NEG-T'} + extras){negFit.dropped.length > 0 && <span style={{ color: T.brass }}> | left out to stay within 75: {negFit.dropped.join(', ')}</span>}</div>
                </>
              )}
              {isMoss && mossSchedule === 'standard' && <div className="hint">Standard 20-step (CFG 3) sends this text as written. Reset restores the {mossKind === 'bark' ? 'bark' : mossKind === 'foliage' ? 'foliage' : 'ground'} default.</div>}
              {foliage && <PlantPicker tree={foliageTree.tree} resetKey={presetKey} restore={pickerRestore} onState={(st) => { pickerState.current = st; }} onPlant={() => { setSaveName(''); setPresetChip(false); setSaved(null); const wasAuto = autoLock.current; if (wasAuto) { autoLock.current = false; setSeedLock(false); } if (!seedLock || wasAuto) { setSeed(newSeed()); setSeedEmpty(false); } }} saveEntry={foliageTree.canSave ? foliageTree.saveEntry : undefined} onPrompt={(t) => setSubject(t)} onSets={(st) => { setTreeSets(st); if (st.lua) setGrassPreset('tree'); if (JSON.stringify(st.cleanupParams ?? null) !== JSON.stringify(treeSets?.cleanupParams ?? null)) applyCleanup(true, st.cleanupParams); }} onClear={() => { setSubject(defaultSubject(presetKey, isKlein)); if (treeSets?.cleanupParams) applyCleanup(true); setTreeSets(null); setSaveName(''); setGrassPreset((v) => (v === 'tree' ? (presetKey === 'grass' ? grassPresets.find((x) => x === 'meadow') ?? grassPresets[0] ?? '' : `card:${presetKey}`) : v)); }} />}
            </div>
            {([['Scale', scale, setScale, 0.25, 1, 0.25, 'Feature size: 1 = one generated tile per texture, 0.5 = 2x2 repeats (smaller stones)'],
              ['Tint amount', tintAmount, setTintAmount, 0, 1, 0.05, foliage ? 'Tint green foliage only; preserve white blooms, wood and other non-green colours' : 'Blend toward the tint colour, keeping luminance detail'],
              ['Roughness', roughness, setRoughness, 0.2, 1, 0.01, 'Base roughness (gloss = 1 - roughness in MGA+H green)'],
              ['Variation', variation, setVariation, 0, 1, 0.05, '0 flattens large-scale brightness/colour drift (fewer visible repeats at 12 m), 1 keeps it']] as const).map(([label, v, set, min, max, step, title]) => (
              <div className="field" key={label} title={title}>
                <div className="label-row"><span>{label}</span></div>
                <FineSlider min={min} max={max} step={step} value={v} ariaLabel={label} onChange={(e) => (set as (n: number) => void)(Number(e.target.value))} />
              </div>
            ))}
            <div className="field"><div className="label-row"><span>Tint</span></div><input type="color" className="tint-picker" value={tint} onChange={(e) => setTint(e.target.value)} /></div>
            <CollapsibleSection id="texgen.advanced" title="Advanced">
              {isKlein && (() => {
                const d = kleinDefs[presetKey] ?? {};
                const pick = async (title: string) => (await api.selectFile({ title, filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })) || '';
                const card = (kind: 'Reference photo' | 'Shape guide', def: { path: string; label: string } | undefined, sel: RefSel, set: (v: RefSel) => void, defName: string) => {
                  const path = sel.mode === 'custom' ? sel.path : sel.mode === 'default' ? def?.path : undefined;
                  const label = sel.mode === 'custom' ? `${kind}: ${path?.split(/[\\/]/).pop()} (yours)` : sel.mode === 'default' && def ? `${def.label} (default)` : `No ${kind.toLowerCase()}`;
                  const upload = async () => { const f = await pick(kind === 'Shape guide' ? 'Shape guide (dark shape on light, or a silhouette)' : 'Reference photo (look only)'); if (f) set({ mode: 'custom', path: f }); };
                  return (
                    <div key={kind} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, padding: 6, border: `1px solid ${sel.mode === 'none' || !path ? T.ash : T.navy}`, borderRadius: 4 }}>
                      <div style={{ width: 48, height: 48, flex: 'none', background: '#0000', border: `1px solid ${T.ash}`, borderRadius: 3, overflow: 'hidden', display: 'grid', placeItems: 'center' }}>
                        {path && thumbs[path] ? <img src={thumbs[path]} alt={label} style={{ width: '100%', height: '100%', objectFit: 'contain', transform:`scale(${previewZoom})` }} /> : <span className="hint">{path ? '\u2026' : '\u2014'}</span>}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="hint" style={{ color: T.mist }} title={path}>{label}</div>
                        {def || sel.mode === 'custom' ? (
                          <select value={sel.mode} aria-label={kind} style={INPUT} onChange={(e) => { const m = e.target.value; if (m === 'custom') void upload(); else set({ mode: m as RefSel['mode'] }); }}>
                            {def && <option value="default">{defName}</option>}
                            <option value="custom">Upload your own{'\u2026'}</option>
                            <option value="none">None</option>
                          </select>
                        ) : <button type="button" onClick={() => void upload()}>{kind === 'Shape guide' ? 'Add shape guide\u2026' : 'Add reference\u2026'}</button>}
                      </div>
                    </div>
                  );
                };
                return (
                  <div className="field" title="Images Klein sees for this generation. Your choice overrides the preset default.">
                    <div className="label-row"><span>Reference and shape guide</span></div>
                    {card('Reference photo', d.reference, refSel, setRefSel, 'Default')}
                    {foliage && card('Shape guide', d.shapes?.[0], shapeSel, setShapeSel, 'Default (Kara)')}
                    {foliage && (() => { const Editor = SHAPE_GUIDE_EDITOR as React.ComponentType<ShapeGuideEditorProps> | null; return Editor
                      ? <Editor presetKey={presetKey} familyHint={TREE_SHAPE_FAMILY[treeSets?.shapeGuide ?? ''] ?? null} formHint={caneForm(treeSets)} speciesParams={treeSets?.shapeGuideParams ?? null} onShape={(f) => setShapeSel({ mode: 'custom', path: f })} />
                      : <div data-slot="shape-guide-editor" className="hint" style={{ marginTop: 4, padding: 4, border: `1px dashed ${T.ash}`, borderRadius: 3 }}>Shape guide editor unavailable</div>; })()}
                    <div className="hint">Klein takes these directly (colour, texture, light / outline); no strength slider.</div>
                  </div>
                );
              })()}
              {foliage && !isKlein && !isMoss && (
                <div className="field" title="Optional. Shape from a silhouette (ControlNet scribble), look from a reference photo (IP-Adapter). Both off = unchanged output.">
                  <div className="label-row"><span>Shape and reference (optional)</span></div>
                  {!isKlein && foliage && <select value={silhouette} onChange={(e) => { const k = e.target.value; setSilhouette(k); setCnStrength(silList.find((x) => x.key === k)?.strength ?? 0.4); }} style={INPUT} aria-label="Silhouette">
                    <option value="">No silhouette</option>
                    {silList.map((x) => <option key={x.key} value={x.key}>{x.label}{(treeSil ? x.key === treeSil : x.presets?.includes(presetKey)) ? ' (suggested)' : ''}</option>)}
                  </select>}
                  {silhouette && !isKlein && foliage && (<><div className="label-row"><span>Silhouette strength {cnStrength.toFixed(2)}</span></div>
                    <FineSlider min={0} max={1} step={0.05} value={cnStrength} ariaLabel="Silhouette strength" onChange={(e) => setCnStrength(Number(e.target.value))} />
                    <label className="hint" title="Multiply the matte by the placed silhouette grown 3%; cards whose foliage is cut along the shape border fail and retry"><input type="checkbox" checked={silCut} onChange={(e) => setSilCut(e.target.checked)} /> Cut to shape</label></>)}
                  <div className="btn-row tight" style={{ marginTop: 4 }}>
                    <button type="button" onClick={async () => { const f = await api.selectFile({ title: 'Reference photo (look only)', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] }); if (f) setRefImage(f); }}>Reference photo…</button>
                    {refImage && <><span className="hint" title={refImage}>{refImage.split(/[\\/]/).pop()}</span><button type="button" onClick={() => setRefImage('')}>Clear</button></>}
                  </div>
                  {refImage && !isKlein && (<><div className="label-row"><span>Reference strength {ipaScale.toFixed(2)}</span></div>
                    <FineSlider min={0} max={1} step={0.05} value={ipaScale} ariaLabel="Reference strength" onChange={(e) => setIpaScale(Number(e.target.value))} /></>)}
                </div>
              )}
              {!isKlein && !isMoss && (<>
              <div className="field"><div className="label-row"><span>Steps (DPM++ 2M Karras)</span></div><FineSlider min={20} max={30} step={1} fixedStep value={steps} onChange={(e) => setSteps(Number(e.target.value))} /></div>
              <div className="field"><div className="label-row"><span>CFG</span></div><FineSlider min={5} max={8} step={0.5} fixedStep value={cfg} onChange={(e) => setCfg(Number(e.target.value))} /></div>
              <div className="field"><div className="label-row"><span>Generate size</span></div>
                <select value={size} onChange={(e) => setSize(Number(e.target.value))}><option value={512}>512 (SD1.5 native)</option><option value={768}>768 (slower, more detail)</option></select>
                <div className="hint">Generated at {size}, Lanczos-upscaled to 1024 for export (foliage cards: 512).</div></div>
              <label className="hint" title="LCM-LoRA, 6 steps CFG 1.5: about 2 s per variation, lower detail"><input type="checkbox" checked={fast} disabled={!status?.models?.lcm} onChange={(e) => setFast(e.target.checked)} /> Fast preview (LCM)</label>
              </>)}
              <div className="field"><div className="label-row"><span>Normal strength</span></div><FineSlider min={0.5} max={8} step={0.1} value={normalStrength} onChange={(e) => setNormalStrength(Number(e.target.value))} /></div>
              <div className="field"><div className="label-row"><span>Height contrast</span></div><FineSlider min={0.2} max={3} step={0.05} value={heightContrast} onChange={(e) => setHeightContrast(Number(e.target.value))} /></div>
              <div className="field" title="Darkens cavities (cobble joints). 1 = previous AO; cobble default 1.8"><div className="label-row"><span>AO strength</span></div><FineSlider min={0.5} max={4} step={0.1} value={aoStrength} onChange={(e) => setAoStrength(Number(e.target.value))} /></div>
              <div className="field"><div className="label-row"><span>Make tileable mode</span></div>
                <select value={fixMode} onChange={(e) => setFixMode(e.target.value as 'inpaint' | 'blend')}><option value="inpaint">Blend + inpaint seams (GPU)</option><option value="blend">Blend only (CPU)</option></select></div>
              <div className="hint" style={{ wordBreak: 'break-word' }}>Prompt: {prompt}</div>
            </CollapsibleSection>
            {pins.length > 0 && (
              <div className="btn-row tight" style={{ marginTop: 6, flexWrap: 'wrap' }}>
                {pins.map((p) => (
                  <div key={p.albedo.png} style={{ position: 'relative' }}>
                    <img src={p.urls.albedo} width={44} height={44} onClick={() => { setAlpha(null); setSaved(null); setCur(p); setSeed(p.seed); setSeedEmpty(false); seedPicked.current = false; }} title={`seed ${p.seed} | ${p.info}`} style={{ border: `1px solid ${cur?.albedo.png === p.albedo.png ? T.mist : T.hairline}`, cursor: 'pointer', display: 'block' }} />
                    <button type="button" className="ghost" style={{ position: 'absolute', top: -6, right: -6, padding: '0 4px' }} onClick={() => setPins((x) => x.filter((y) => y !== p))} title="Unpin">{'\u00d7'}</button>
                  </div>
                ))}
              </div>
            )}
            {!foliage && (<>
            <div className="section-title" style={{ marginTop: 12 }}>Export ground</div>
            <div className="field">
              <div className="label-row"><span>Replace slot</span></div>
              <select value={slot} onChange={(e) => setSlot(e.target.value)} style={{ width: '100%' }} title={slots?.materialsDir}>
                <option value="">New name (stub .tmat.lua)</option>
                {(slots?.slots ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              {!slot && <input value={exportName} spellCheck={false} placeholder={`rs_ground_${presetKey}`} onChange={(e) => setExportName(e.target.value.replace(/[^A-Za-z0-9_]/g, '_'))} style={{ ...INPUT, marginTop: 4 }} />}
              <div className="hint">{slots ? `${slots.count ?? slots.slots?.length ?? 0} ground slots (read only) | ` : ''}{collectionDir ? 'to collection exports/' : libraryRoot ? `to ${libraryRoot.replace(/[\\/]$/, '')}${libraryRoot.includes('\\') ? '\\' : '/'}texgen${libraryRoot.includes('\\') ? '\\' : '/'}exports` : 'to the library texgen/exports folder'} | 1024 BC1 / BC3 (height in A) / BC5, 11 mips, detailSize 1 / {biomeTarget?.tileSizeMeters && biomeTarget.tileSizeMeters >= 2 && biomeTarget.tileSizeMeters <= 64 ? Math.round(biomeTarget.tileSizeMeters) : 12}</div>
              <label className="hint"><input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> Replace an existing export (old one is moved to .overwritten)</label>
              <button type="button" className="outline" style={{ marginTop: 6 }} disabled={!cur?.maps || !!working} onClick={() => void exportGround()}>Export</button>
              {cur && !cur.seam.ok && <div className="hint" style={{ color: T.brass }}>Seam check fails: Make tileable before exporting.</div>}
            </div>
            {exp && (
              <div className="hint" style={{ color: exp.ok ? T.sapLight : T.oxideLight, wordBreak: 'break-all' }}>
                {exp.ok ? `Exported ${slot || exp.dir?.split(/[\\/]/).pop() || ''} to ${exp.dir}` : exp.error}
                {(exp.verify ?? []).map((v) => <div key={v.suffix} style={{ color: v.ok ? T.sapLight : T.oxideLight }}>{v.suffix} {v.fmt} {v.w}x{v.h} mips {v.mips}</div>)}
                {exp.luaCheck && !exp.luaCheck.ok && exp.luaCheck.items.filter((i) => !i.ok).map((i) => <div key={i.key}>{i.key}: {i.problem}</div>)}
              </div>
            )}
            </>)}
            <div className="field">
              <select value={saveFolder} onChange={(e) => setSaveFolder(e.target.value)} style={{ width: '100%' }}>
                {(folders.length ? folders : [saveFolder]).concat(folders.includes(saveFolder) || !folders.length ? [] : [saveFolder]).map((f) => <option key={f || '(root)'} value={f}>{f ? `Textures/${f}` : 'Textures (root)'}</option>)}
              </select>
              <input value={saveName} spellCheck={false} placeholder={cur || (restored && initialName) ? defaultSetName : 'Set name'} onChange={(e) => setSaveName(e.target.value)} style={{ ...INPUT, marginTop: 4 }} aria-label="Set name" title="Albedo, normal, roughness, AO, height + MGA; tagged generated, settings kept for Regen" />
              <label className="field" style={{ marginTop: 8, marginBottom: 0 }}>
                <div className="label-row"><span>Save to</span></div>
                <select aria-label="Save to" value={saveTargetKind} onChange={(e) => setSaveTargetKind(e.target.value as SaveTargetKind)} style={{ width: '100%' }}>
                  <option value="library">Library only</option>
                  <option value="tree">Tree</option>
                  <option value="rock">Rock</option>
                  <option value="deadwood">Log / Stump</option>
                </select>
              </label>
              {saveTargetKind === 'tree' && (
                <div className="btn-row tight" style={{ marginTop: 4 }}>
                  <select aria-label="Assign species" value={saveSpecies} onChange={(e) => setSaveSpecies(e.target.value)} style={{ flex: 1 }}>
                    <option value="">Species…</option>
                    {TREE_GROUPS.flatMap((g) => g.species.map((s) => (
                      <option key={s.key} value={s.key}>{treeSpeciesLabel(s.key)}</option>
                    )))}
                  </select>
                  <select aria-label="Assign slot" value={saveTreeSlot} onChange={(e) => setSaveTreeSlot(e.target.value as 'bark' | 'leaf')}>
                    <option value="bark">Bark</option>
                    <option value="leaf">Foliage</option>
                  </select>
                </div>
              )}
              {saveTargetKind === 'deadwood' && (
                <select aria-label="Log or stump" value={deadwoodMode} onChange={(e) => setDeadwoodMode(e.target.value as 'log' | 'stump')} style={{ width: '100%', marginTop: 4 }}>
                  <option value="log">Log</option>
                  <option value="stump">Stump</option>
                </select>
              )}
              <button type="button" className={unsavedResult ? 'primary' : 'outline'} style={{ marginTop: 6, width: '100%' }} disabled={!cur?.maps || !!working || (saveTargetKind === 'tree' && !saveSpecies)} onClick={() => void saveToLibrary()} title={saveTargetKind === 'library' ? 'Save the current maps; foliage saves the cleaned transparent card shown in the preview. Shortcut: Ctrl+S' : 'Save to the library, then assign that same set. Files are not copied again. Shortcut: Ctrl+S'}>
                {saveTargetKind === 'library' ? <>Save to library <kbd className="kbd-hint">Ctrl+S</kbd></> : saveTargetKind === 'tree' ? `Save & assign to ${saveSpecies ? treeSpeciesLabel(saveSpecies) : 'tree'} ${saveTreeSlot === 'leaf' ? 'foliage' : 'bark'}` : saveTargetKind === 'rock' ? 'Save & assign to Rock' : `Save & assign to ${deadwoodMode === 'log' ? 'Log' : 'Stump'}`}
              </button>
              {biomeTarget && onSaveAndAssign && <button type="button" className="primary" style={{marginTop:8,width:'100%',whiteSpace:'normal'}} disabled={!cur?.maps||!!working} onClick={()=>void saveToLibrary(true)} title="Save the current texture, explicitly assign the remembered biome slot, and return to its checklist. This never exports or installs a mod texture.">Save &amp; Assign to {biomeTarget.collectionName} / {biomeTarget.slotLabel}</button>}
              {confirmBiomeAssign && biomeTarget && <div className="modal-backdrop" style={{zIndex:10001}}><section className="modal" role="dialog" aria-modal="true" aria-label="Confirm all-biome assignment"><h3>Assign this General texture to every biome?</h3><p>Affected: {biomeTarget.affectedBiomeNames.join(', ')||'All future biome collections'}.</p><p>This replaces the candidate reference only. No mod files are installed.</p><button type="button" onClick={()=>setConfirmBiomeAssign(false)}>Cancel</button><button type="button" onClick={()=>void saveToLibrary(true,true)}>Save &amp; Assign for All Biomes</button></section></div>}
              {saved && <div className="hint" style={{ color: saved.ok ? T.sapLight : T.oxideLight, wordBreak: 'break-all' }}>{saved.text}</div>}
            </div>
          </div>
            <div className="tg-action-footer">
            <div className="btn-row tight" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <button type="button" className={unsavedResult ? 'outline' : 'primary'} disabled={!ready || !!working || (fit.known && !fit.ok)}
                onClick={() => { const g = generateSeed({ seed, seedEmpty, seedLock, seedPicked: seedPicked.current, hasResult, rand: newSeed }); void generate(g.seed, g.retries); }}
                title={(fit.known && !fit.ok ? fit.reason + '\n' : '') + (hasResult ? 'Generate again with the seed in the field and current prompt; no automatic seed retries. Reroll chooses a new seed.' : 'Generate with the seed in the field')}>
                {hasResult ? 'Generate Again (same seed)' : 'Generate'}
              </button>
              <button type="button" disabled={!ready || !!working || seedLock || (fit.known && !fit.ok)} onClick={() => void generate(newSeed())} title={fit.known && !fit.ok ? fit.reason : seedLock ? 'Seed is locked' : 'New seed, same settings'}>Reroll</button>
              <span role="group" aria-label="Batch count" style={{ display: 'inline-flex', gap: 4 }}>
                {BATCH_COUNTS.map((n) => (
                  <button key={n} type="button" className={batchCount === n ? 'ghost tg-select selected' : 'ghost'} aria-pressed={batchCount === n} disabled={!!working} onClick={() => setBatchCount(normalizeBatchCount(n))}>x{n}</button>
                ))}
              </span>
              {!!working && batchCount > 1 && <button type="button" onClick={() => { batchStop.current = true; setBatchNote('Stopping after this texture…'); }}>Stop</button>}
              <button type="button" disabled={!cur || !!working || !referenceCapable} onClick={() => void useCurrentAsReference()} title={referenceCapable ? (isMoss ? 'Keep a stable copy of this result as the Prompt Rewriter reference photo. It does not generate or change the seed.' : 'Keep a stable copy of this result as the look reference for the next generation; does not generate or change the seed') : 'Surface reference guidance requires FLUX Klein or MOSS-Image; the SD tiled-surface runner does not support references'}>Use as reference</button>
              <button type="button" disabled={!cur || pins.length >= 6} onClick={() => cur && setPins((p) => [...p.filter((x) => x.albedo.png !== cur.albedo.png), cur])} title="Keep this variation and its seed (up to 6)">Pin</button>
            </div>
            {batchCount > 1 && ((isMoss && (mossEnhancer || !!mossRef)) || !!(refImage || (isKlein && refSel.mode !== 'none'))) && (
              <label className="hint" title={isMoss && !mossEnhancer ? 'Prompt Rewriter is off, so this does not run the rewriter or read the reference photo.' : 'Run 1 rewrites the prompt and reads a reference photo. Later runs in this batch reuse that caption.'} style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, opacity: isMoss && !mossEnhancer ? 0.45 : 1 }}>
                <input type="checkbox" aria-label="Rewrite / ref on first run only" checked={rewriteFirstOnly} disabled={isMoss && !mossEnhancer} onChange={(e) => setRewriteFirstOnly(e.target.checked)} />
                Rewrite / ref on first run only
              </label>
            )}
            {batchNote && <div className="hint">{batchNote}</div>}
            {!referenceCapable && cur && <div className="hint">Use as reference needs FLUX Klein or MOSS-Image for surface textures; SD supports it for foliage cards only.</div>}
            {activeResultRef && <div className="hint" style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 8 }}>{referenceThumb && <img src={referenceThumb} alt="Active look reference" style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 4 }} />}{isMoss ? `Using result seed ${resultRef.seed} as the Prompt Rewriter reference. Generate reads the photo for material detail and writes the caption into Material.` : `Using result seed ${resultRef.seed} as the look reference. Adjust the prompt, then Generate; matching is guidance, not a guaranteed identical edit.`} <button type="button" className="ghost" onClick={() => { setResultRef(null); setRefSel({ mode: 'none' }); setRefImage(''); setMossRef(''); }}>Clear reference</button></div>}
            <div className="btn-row tight" style={{ marginTop: 4, alignItems: 'center', gap: 8 }}>
              <label className="hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }} title="Off: the model is unloaded after every generate so RAM returns to baseline (next generate reloads it)">
                <input type="checkbox" checked={keepLoaded} onChange={(e) => setKeepLoaded(e.target.checked)} />Keep model loaded between generations
              </label>
              <span style={{ color: T.ash, fontSize: 11, marginLeft: 'auto' }}>{modelSt?.loaded ? `${modelSt.modelName ?? modelSt.modelId} loaded${modelSt.rssBytes ? ` \u00b7 ${Math.round(modelSt.rssBytes / 2 ** 30)} GB` : ''}` : 'Model not loaded'}</span>
              {residentLoaded && <button type="button" className="ghost" style={{ padding: '0 6px', fontSize: 11 }} disabled={!!working || unloading} onClick={() => void unloadModel()} title={working ? 'Wait for the generate to finish' : 'Free the loaded model now (RAM and VRAM)'}>{unloading ? 'Unloading\u2026' : 'Unload'}</button>}
            </div>
            {fit.known && !fit.ok && !working && (
              <div className="hint" role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, color: T.oxideLight }}>
                <span>{fit.reason}</span>
                {residentLoaded && <button type="button" className="ghost" style={{ padding: '0 6px', fontSize: 11 }} disabled={!!working || unloading} onClick={() => void unloadModel()} title={working ? 'Wait for the generate to finish' : 'Free the loaded model now (RAM and VRAM)'}>{unloading ? 'Unloading\u2026' : 'Unload'}</button>}
              </div>
            )}
            <div className="btn-row tight" style={{ marginTop: 4, alignItems: 'center' }}>
              <span className="hint">Seed</span>
              <input type="number" value={seedEmpty ? '' : seed} placeholder="Random" spellCheck={false} disabled={seedLock} onChange={(e) => { const v = parseSeedInput(e.target.value); if (v == null) { setSeedEmpty(true); seedPicked.current = false; } else { setSeedEmpty(false); seedPicked.current = true; setSeed(v); } }} style={{ ...INPUT, width: 120 }} aria-label="Seed" />
              <button type="button" className={seedLock ? 'ghost seed-lock locked' : 'ghost seed-lock'} aria-pressed={seedLock} onClick={() => { autoLock.current = false; setSeedLock((v) => !v); }} title={seedLock ? 'Locked: Generate keeps this seed, Reroll and dice are off' : 'Lock the seed'} aria-label={seedLock ? 'Unlock seed' : 'Lock seed'}><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" /><path d={seedLock ? 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2' : 'M5.5 7V5a2.5 2.5 0 0 1 4.9-.7'} /></svg></button>
              <button type="button" className="ghost" disabled={seedLock} onClick={() => { seedPicked.current = true; setSeedEmpty(false); setSeed(newSeed()); }} title="Random seed (no generate)">{'\u{1F3B2}'}</button>
              <button type="button" className="ghost" onClick={() => void navigator.clipboard?.writeText(String(seed))} title="Copy seed">Copy</button>
            </div>
            </div>
          </div>

          <div className="tg-preview-column" style={{display:'flex',flexDirection:'column',minHeight:0,minWidth:0,overflow:'hidden'}}>
          <div className="tg-preview-stage" style={{display:'flex',flex:'1 1 1080px',minHeight:180,minWidth:0,gap:8,overflow:'hidden'}}>
          <div className="tg-fixed-preview" style={{display:'flex',flexDirection:'column',flex:'1 1 auto',minWidth:0,minHeight:0,overflow:'hidden'}}>
            <div className="btn-row tight" style={{flexWrap:'wrap',flexShrink:0}}>
              <button type="button" onClick={resetPreviewView} title="Mouse wheel zooms. Drag to pan when zoomed in. Double-click the preview to reset zoom and pan.">Reset zoom ({Math.round(previewZoom*100)}%)</button>
              {foliage ? (
                <label className="hint" title="Show the card on the average in-game forest-floor colour instead of the checkerboard"><input type="checkbox" checked={cardOnGround} onChange={(e) => setCardOnGround(e.target.checked)} /> On in-game ground</label>
              ) : (<>
              <label className="hint"><input type="checkbox" checked={groundView} onChange={(e) => setGroundView(e.target.checked)} /> Ground patch</label>
              <label className="hint"><input type="checkbox" checked={showSeams} onChange={(e) => setShowSeams(e.target.checked)} /> Seam overlay</label>
              <button type="button" disabled={!cur || !!working} onClick={() => void makeTileable()} title="Blend + inpaint across the wrap edges, then re-check">Make tileable</button>
              </>)}
              {cur && !foliage && (
                <span className="hint" style={{ color: cur.seam.ok ? T.sapLight : T.oxideLight }} title={`ratio ${cur.seam.ratio} | drift dE ${cur.seam.detail.vertical.dE} / ${cur.seam.detail.horizontal.dE}`}>
                  {cur.seam.ok ? '\u2713 Tiles cleanly' : '\u26a0 Visible seam'}
                </span>
              )}
              {foliage && <span className="hint" style={{ color: T.ash }}>Foliage card: one 512 px cut-out card, shown once (no tiling, no seams).</span>}
              {working && <span className="hint" style={{ color: T.brass }}>{working}</span>}
            </div>
            {foliage ? (
              <div style={{ display: 'flex', flex:1, minHeight:0, gap: 12, alignItems: 'stretch', margin: '8px 0', overflow:'hidden' }}>
                <div style={{flex:1,minWidth:0,minHeight:0,display:'flex',flexDirection:'column'}}>
                  <div ref={zoomRef} onDoubleClick={resetPreviewView} {...panPointer()} style={{ position: 'relative', flex:1, minHeight:0, overflow:'hidden', background: cardOnGround ? GROUND_PREVIEW : checker, border: `1px solid ${T.hairline}`, display: 'grid', placeItems: 'center', cursor: previewZoom > 1 ? (panning ? 'grabbing' : 'grab') : undefined, touchAction: previewZoom > 1 ? 'none' : undefined }}>
                    {currentAlpha ? (<>
                      <img src={currentAlpha.after} draggable={false} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', transform:`translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewZoom})` }} />
                      <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', clipPath:`inset(0 ${(1-split)*100}% 0 0)` }}>
                        <img src={currentAlpha.before} draggable={false} style={{ width: '100%', height: '100%', objectFit: 'contain', transform:`translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewZoom})` }} />
                      </div>
                      <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${split * 100}%`, width: 2, background: T.mist }} />
                    </>) : cur ? (
                      <img src={url} draggable={false} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', transform:`translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewZoom})` }} />
                    ) : (
                      <span className="tg-preview-empty">{ready ? 'Generate to preview here' : 'Waiting for the texgen service.'}</span>
                    )}
                  </div>
                  {currentAlpha && <input type="range" min={0} max={1} step={0.01} value={split} onChange={(e) => setSplit(Number(e.target.value))} style={{ width: '100%' }} aria-label="Before / after" title="Left: generated | right: cleaned card" />}
                </div>
                <div style={{ width: 200, flex: '0 0 auto' }}>
                  {alphaControls}
                  <button type="button" disabled={!cur || !!working} onClick={() => cur && void (async () => { setWorking('Alpha cleanup\u2026'); try { await cleanAlpha(cur.albedo.png); } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); } })()} title="Run Alpha cleanup again on the card just generated, with these settings">Re-clean this card</button>
                </div>
              </div>
            ) : (
            <div ref={!foliage ? zoomRef : undefined} onDoubleClick={resetPreviewView} {...(!foliage ? panPointer(tile * 3, tile * 3) : {})} className="tg-preview-well" style={{flex:1,minHeight:0, perspective: groundView ? 700 : undefined, margin: '8px 0', background: T.well, border: `1px solid ${T.hairline}`, height: 'auto', overflow: 'hidden', display: 'grid', placeItems: 'center', cursor: !foliage && previewZoom > 1 ? (panning ? 'grabbing' : 'grab') : undefined, touchAction: !foliage && previewZoom > 1 ? 'none' : undefined }}>
              {cur ? (
                <div style={{ position: 'relative', width: tile * 3, height: tile * 3, backgroundImage: `url(${url})`, backgroundSize: groundView ? `${tile / 2}px ${tile / 2}px` : `${tile}px ${tile}px`, imageRendering: 'auto',
                  transform: `${previewZoom > 1 ? `translate(${previewPan.x}px, ${previewPan.y}px) ` : ''}${groundView ? `rotateX(58deg) scale(${1.6*previewZoom})` : `scale(${previewZoom})`}`, transformOrigin: '50% 70%' }}>
                  {showSeams && !groundView && [1, 2].flatMap((i) => [0, 1, 2].flatMap((r) => [
                    ...cur.seam.segments.vertical.map((bad, j, a) => (
                      <div key={`v${i}${r}${j}`} style={{ position: 'absolute', left: tile * i - 1, top: tile * r + (tile / a.length) * j, width: 2, height: tile / a.length, background: seamColor(bad), opacity: 0.7 }} />
                    )),
                    ...cur.seam.segments.horizontal.map((bad, j, a) => (
                      <div key={`h${i}${r}${j}`} style={{ position: 'absolute', top: tile * i - 1, left: tile * r + (tile / a.length) * j, height: 2, width: tile / a.length, background: seamColor(bad), opacity: 0.7 }} />
                    )),
                  ]))}
                </div>
              ) : (
                <span className="tg-preview-empty">{ready ? 'Generate to preview here' : 'Waiting for the texgen service.'}</span>
              )}
            </div>
            )}
          </div>
          <aside className="tg-slot-gallery" aria-label="Slot gallery">
            <div className="tg-slot-gallery-title">{biomeTarget ? `${biomeTarget.collectionName} / ${biomeTarget.slotLabel}` : 'This session'}</div>
            <div className="hint">{slotGallery.length ? `${slotGallery.length} in this slot` : 'No textures yet for this slot.'}</div>
            <div className="tg-slot-gallery-list">
              {[...slotGallery].reverse().map((shot) => (
                <button key={shot.id} type="button" aria-pressed={cur === shot.result} aria-label={`Show seed ${shot.seed}`} onClick={() => showShot(shot)}>
                  {shot.result.urls.albedo ? <img src={shot.result.urls.albedo} alt="" /> : <span className="hint">No preview</span>}
                  <span>{shot.seed}</span>
                </button>
              ))}
            </div>
          </aside>
          </div>
          <div className="tg-preview-details" style={{overflowY:'auto',flex:'0 1 210px',minHeight:60}}>
            {cur && cur.gen && cur.gen !== genSig && <div className="hint" style={{ display: 'flex', gap: 6, alignItems: 'center' }}><span style={{ fontSize: 10, color: T.brass, border: `1px solid ${T.brass}`, borderRadius: 3, padding: '0 5px' }}>Settings changed, regenerate</span>This card was made with the earlier prompt / colour.</div>}
            {cur && <div className="hint">{cur.info}</div>}
            {cur?.rewrittenPrompt && <div className="hint" aria-label="Rewritten prompt" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}><span style={{ color: T.mist }}>Prompt Rewriter: </span>{cur.rewrittenPrompt}<span> Written into Material. The checkbox is unchanged.</span></div>}
            {cur && <div className="btn-row tight" style={{ marginTop: 6 }}>
              {MAP_KEYS.map((k) => (
                <div key={k} style={{ textAlign: 'center', cursor: cur ? 'pointer' : 'default' }} onClick={() => cur && setMapView(k)}>
                  <div style={{ width: 84, height: 84, background: cur?.urls[k] ? `url(${cur.urls[k]}) center / cover` : T.well, border: `1px solid ${mapView === k ? T.mist : T.hairline}` }} />
                  <div className="hint">{MAP_LABEL[k]}</div>
                </div>
              ))}
            </div>}

            {foliage && <CollapsibleSection key={`alpha${alphaOpen}`} id="texgen.alpha" title="Alpha cleanup (grass / foliage cards only)">
              <button type="button" disabled={!ready || !!working} onClick={() => void runAlpha()}>Clean an existing card{'\u2026'}</button>
              <div className="hint">Loads a PNG card from disk (starts in the folder of the card just generated).</div>
              {alpha && (
                <>
                  <div className="hint" style={{ color: alpha.checks.ok ? T.sapLight : T.oxideLight }}>
                    {!alpha.checks.ok && <strong>{'\u26a0'} Edges need work ({(alpha.checks.fail ?? []).join(', ')}). </strong>}Before | after. Specks {alpha.checks.specks} (removed {alpha.checks.specksRemoved}) | dark edges {alpha.checks.haloPct ?? alpha.checks.halo}% | colour bleed {alpha.checks.bleedOk ? 'OK' : 'check'} | coverage {alpha.checks.coverage}%{alpha.checks.coverage < 1 ? ' ⚠ empty card, Reroll' : ''}{(alpha.checks.fail ?? []).includes('background not plain') ? ' | ⚠ background not plain, Reroll' : ''}{(alpha.checks.fail ?? []).includes('cropped') ? ` | ⚠ cropped (${alpha.checks.cropPct}% of an edge)` : ''}{(alpha.checks.fail ?? []).includes('hard cut') ? ' | ⚠ hard cut / stacked strips' : ''} | {alpha.png}
                  </div>
                  {(!alpha.checks.ok || cardFailed) && foliage && ( /* any failed check (app alpha or service card check, locked or not) */
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
                      <button type="button" disabled={!!working || (fit.known && !fit.ok)} onClick={() => void tryMoreSeeds()} title={fit.known && !fit.ok ? fit.reason : 'Generate 4 more seeds and pin the ones whose card passes'}>Try 4 more seeds</button>{cardFailed && <span className="hint" style={{ color: 'var(--warn)' }}>Every seed tried failed the card checks; the card shown is the last failed try, not a pass.</span>}
                      {tryMsg && <span className="hint">{tryMsg}</span>}
                    </div>
                  )}
                </>
              )}
              {alpha?.rgba && (
                <div className="field" style={{ marginTop: 8 }}>
                  <div className="label-row"><span>Export card to grass slot (replace only)</span></div>
                  <select value={grassSlot} onChange={(e) => setGrassSlot(e.target.value)} style={{ width: '100%' }}>
                    <option value="">Pick one of the {grassSlots.length} existing grass slots{'\u2026'}</option>
                    {grassSlots.map((g) => <option key={g} value={g}>{g}</option>)}
                  </select>
                  <select value={grassPreset} onChange={(e) => setGrassPreset(e.target.value)} style={{ width: '100%', marginTop: 4 }} title="Grass .lua parameters (density, size) from this grass preset">
                    {treeSets?.lua && <option value="tree">Lua size: plant picker {treeSets.lua.widthM} x {treeSets.lua.heightM} m, density {treeSets.lua.density} ({treeSets.lua.category})</option>}
                    {CARD_SIZE[presetKey] && <option value={`card:${presetKey}`}>Lua size: {presets[presetKey]?.label} {CARD_SIZE[presetKey].width} x {CARD_SIZE[presetKey].height} m, density {CARD_SIZE[presetKey].density} ({CARD_SIZE[presetKey].note})</option>}
                    {grassPresets.map((g) => <option key={g} value={g}>Lua params: {g}{g === regionLua ? ' (matches region chip)' : ''}</option>)}
                  </select>
                  {regionLua && grassPreset !== regionLua && !grassPreset.startsWith('card:') && grassPreset !== 'tree' && <div className="hint" style={{ color: T.brass }}>Lua params {grassPreset} differ from the selected region chip ({grassRegion} = {regionLua}).</div>}
                  <div className="hint">512x512 | BC3 albedo + alpha, BC5 normal, BC1 translucency / MGA | same slot guards as Grass export; never adds a grass type.</div>
                  <button type="button" className="outline" style={{ marginTop: 6 }} disabled={!grassSlot || !collectionDir || !!working} onClick={() => void exportCard()}>Export grass card</button>
                  {!collectionDir && <div className="hint" style={{ color: T.brass }}>Open a collection first (grass slot packs go to its exports/).</div>}
                  {cardExp && <div className="hint" style={{ color: cardExp.ok ? T.sapLight : T.oxideLight, wordBreak: 'break-all' }}>{cardExp.text}</div>}
                </div>
              )}
            </CollapsibleSection>}
            {err && <div className="hint" style={{ color: T.oxideLight, wordBreak: 'break-word' }}>{err}</div>}
          </div>
          </div>
        </div>
    </div>
  );
}

function Chip({ on, onClick, title, children, disabled, dim }: { on: boolean; onClick: () => void; title?: string; children: React.ReactNode; disabled?: boolean; dim?: boolean }) {
  return (
    <button type="button" onClick={disabled ? undefined : onClick} disabled={disabled} title={title} aria-pressed={on}
      style={{ opacity: disabled ? 0.45 : dim ? 0.5 : 1, textDecoration: dim ? 'line-through' : undefined, padding: '1px 7px', fontSize: 11, borderRadius: 10, cursor: disabled ? 'not-allowed' : 'pointer', background: on ? 'var(--accent-wash)' : T.well, color: on ? T.coolMist : T.ash, border: `1px solid ${on ? '#4FA894' : T.hairlineStrong}` }}>
      {children}
    </button>
  );
}

/** Kara's shapegen (texgen/shapegen.py): family + sliders (defaults from its FAMILIES dict), debounced preview, then feed Klein. */
/** Plant picker sets.shapeGuide -> shapegen family. */
/** arching_canes guide variant from the picked growth form + the species' Lua size (trailing = flat low sprawl, arching = tall arches, tips free). */
function caneForm(st: PickerSets | null): ShapeGuideEditorProps['formHint'] {
  if (!st || TREE_SHAPE_FAMILY[st.shapeGuide ?? ''] !== 'arching_canes') return null;
  const f = st.form ?? ''; const form = /trailing/.test(f) ? 'trailing' : /arching/.test(f) ? 'arching' : 'cane';
  return { form, widthM: st.lua?.widthM, heightM: st.lua?.heightM };
}
const FOLIAGE_CLEANUP = { background: 0.25, denoise: 0.25, edgeSoftness: 0.235 };
const SURFACE_CLEANUP = { background: 0.5, denoise: 0.5, edgeSoftness: 0.5 };
const TREE_SHAPE_FAMILY: Record<string, string> = { canes: 'arching_canes', arching_canes: 'arching_canes', low_bush: 'low_bush', fern: 'fern', flat_spray: 'flat_spray', upright_stalk: 'upright_stalk', tall_tuft: 'tall_tuft', short_tuft: 'short_tuft' };
const SHAPE_FAMILY_FOR: Record<string, string> = { cedar: 'flat_spray', fir: 'flat_spray', salal: 'low_bush', lowbush: 'low_bush', fern: 'fern', grass: 'tall_tuft' };
type ShapeParams = Record<string, number | string | null>;
const SHAPE_SLIDERS: [key: string, label: string][] = [['count', 'Count'], ['height', 'Height'], ['width', 'Width'], ['curl', 'Curl'], ['lean', 'Lean'], ['density', 'Density'], ['jitter', 'Randomness'], ['seed', 'Seed'], ['margin', 'Margin']];
/** Mirrors SHAPEGEN_MIN / SHAPEGEN_MAX in texgen_service.py (the service clamps too): Kara's floors so every family fills >= ~5%. flat_spray count = branch depth (3^n lines). */
const SHAPE_MIN: Record<string, Record<string, number>> = {
  short_tuft: { count: 12, width: 0.08 }, tall_tuft: { count: 12, width: 0.08 }, low_bush: { density: 60, count: 6, width: 0.3, height: 0.3 }, fern: { count: 6, height: 0.5, width: 0.3, density: 0.3 },
  arching_canes: { count: 3, width: 0.3, height: 0.5, density: 0.3, curl: 0.4 }, upright_stalk: { count: 3, height: 0.6, density: 6 }, flat_spray: { count: 5, height: 0.22, width: 0.4, density: 0.45 },
};
const SHAPE_MAX: Record<string, Record<string, number>> = { flat_spray: { count: 8 }, arching_canes: { count: 5 } };
/** Every family (Tester): margin max 0.15, randomness max 0.6. */
const SHAPE_MAX_ALL: Record<string, number> = { margin: 0.15, jitter: 0.6 };
const shapeRange = (k: string, def: number, fam = ''): [number, number, number] => {
  const [lo, hi, st] = shapeRangeBase(k, def); return [Math.max(lo, SHAPE_MIN[fam]?.[k] ?? lo), Math.min(hi, SHAPE_MAX[fam]?.[k] ?? SHAPE_MAX_ALL[k] ?? hi), st];
};
const shapeRangeBase = (k: string, def: number): [number, number, number] => {
  if (k === 'count') return [1, Math.max(60, def * 2), 1];
  if (k === 'seed') return [1, 999, 1];
  if (k === 'lean') return [-1, 1, 0.05];
  if (k === 'margin') return [0, 0.3, 0.01];
  if (def > 1) return [0, Math.round(def * 2), 1]; // leaf counts (low_bush 140, upright_stalk 10)
  return [0, 1, 0.01];
};
function ShapeGuideEditor({ presetKey, onShape, familyHint, formHint, speciesParams }: ShapeGuideEditorProps) {
  const api = window.rockStudio;
  const [open, setOpen] = useState(false);
  const [families, setFamilies] = useState<Record<string, ShapeParams>>({});
  const [params, setParams] = useState<ShapeParams>({});
  const [preview, setPreview] = useState<{ png: string; url: string; coverage: number; sparse?: boolean } | null>(null);
  const [err, setErr] = useState('');
  const autoApply = useRef<string | null>(null);
  const reset = (fam: string, fams = families) => { const d = fams[fam]; if (d) setParams({ ...d, family: fam, seed: 1, margin: 0.08, ...(fam === 'arching_canes' && formHint ? { form: formHint.form, widthM: formHint.widthM ?? null, heightM: formHint.heightM ?? null } : {}), ...(fam === familyHint && speciesParams ? speciesToEditor(speciesParams) : {}) }); };
  useEffect(() => { if (!open || Object.keys(families).length) return; void api.texgenRun('shapegen', { op: 'defaults' }).then((r) => { if (r?.ok && r.families) { setFamilies(r.families); const f = (familyHint && r.families[familyHint] ? familyHint : SHAPE_FAMILY_FOR[presetKey]) ?? Object.keys(r.families)[0]; reset(r.families[f] ? f : Object.keys(r.families)[0], r.families); } else setErr(r?.error ?? 'shapegen unavailable'); }).catch((e) => setErr(String(e))); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open || !params.family) return;
    let dead = false;
    const t = setTimeout(() => { void api.texgenRun('shapegen', { params, sub: 'shapegen' }).then(async (r) => { if (dead) return; if (!r?.ok || !r.png) { setErr(r?.error ?? 'failed'); return; } const png = r.png; setErr(''); const url = (await api.texgenReadPng(png)) ?? ''; if (!dead) setPreview({ png, url, coverage: r.coverage ?? 0, sparse: !!r.sparse }); }).catch((e) => setErr(String(e))); }, 250);
    return () => { dead = true; clearTimeout(t); };
  }, [params, open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!Object.keys(families).length) return; const f = SHAPE_FAMILY_FOR[presetKey]; reset(f && families[f] ? f : Object.keys(families)[0]); }, [presetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The plant picker's shape guide picks the family; the user can still change it below.
  useEffect(() => { if (!familyHint) return; autoApply.current = familyHint; setOpen(true); if (families[familyHint]) reset(familyHint); }, [familyHint, JSON.stringify(formHint ?? null), JSON.stringify(speciesParams ?? null)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (autoApply.current && preview && !preview.sparse && params.family === autoApply.current) { autoApply.current = null; onShape(preview.png); } }, [preview]); // eslint-disable-line react-hooks/exhaustive-deps
  const fam = String(params.family ?? '');
  const def = families[fam] ?? {};
  return (
    <div data-slot="shape-guide-editor" style={{ marginTop: 4, padding: 6, border: `1px solid ${T.hairlineStrong}`, borderRadius: 4, background: T.well }}>
      <button type="button" className="ghost" style={{ padding: '0 6px' }} aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? '\u25be' : '\u25b8'} Shape guide editor</button>
      {open && (
        <div style={{ display: 'grid', gridTemplateColumns: '96px 1fr', gap: 8, marginTop: 6 }}>
          <div>
            <div style={{ width: 96, height: 96, border: `1px solid ${T.ash}`, borderRadius: 3, background: '#000', overflow: 'hidden' }}>{preview?.url && <img src={preview.url} alt="Shape guide preview" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />}</div>
            <div className="hint" style={preview?.sparse ? { color: T.brass } : undefined}>{preview ? (preview.sparse ? `Guide too sparse (${Math.round(preview.coverage * 100)}%)` : `${Math.round(preview.coverage * 100)}% filled`) : '\u2026'}</div>
            <button type="button" className="outline" style={{ marginTop: 4, width: '100%' }} disabled={!preview || preview.sparse} onClick={() => preview && !preview.sparse && onShape(preview.png)}>Use as shape guide</button>
            <button type="button" className="ghost" style={{ marginTop: 4, width: '100%' }} onClick={() => reset(fam)}>Defaults</button>
          </div>
          <div>
            <select value={fam} aria-label="Shape family" style={INPUT} onChange={(e) => reset(e.target.value)}>
              {Object.keys(families).map((f) => <option key={f} value={f}>{f.replace(/_/g, ' ')}</option>)}
            </select>
            {SHAPE_SLIDERS.map(([k, label]) => {
              const d = k === 'seed' ? 1 : k === 'margin' ? 0.08 : Number(def[k] ?? 0);
              const [min, max, step] = shapeRange(k, d, fam);
              const v = Math.min(max, Math.max(min, Number(params[k] ?? d)));
              return (
                <div key={k} style={{ display: 'grid', gridTemplateColumns: '64px 1fr 36px', alignItems: 'center', gap: 4 }} title={`${label} (default ${d})`}>
                  <span className="hint">{label}</span>
                  <FineSlider min={min} max={max} step={step} value={v} ariaLabel={label} onChange={(e) => setParams((p) => ({ ...p, [k]: Number(e.target.value) }))} />
                  <span className="hint" style={{ textAlign: 'right', color: T.mist }}>{step >= 1 ? v.toFixed(0) : v.toFixed(2)}</span>
                </div>
              );
            })}
            <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginTop: 2 }}>
              <span className="hint" style={{ width: 64 }}>Anchor</span>
              {(['bottom', 'left'] as const).map((a) => <Chip key={a} on={(params.anchor ?? def.anchor) === a} onClick={() => setParams((p) => ({ ...p, anchor: a }))}>{a}</Chip>)}
            </div>
            {err && <div className="hint" style={{ color: T.oxideLight }}>{err}</div>}
          </div>
        </div>
      )}
    </div>
  );
}
