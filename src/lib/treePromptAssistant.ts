/**
 * Deterministic tree texture prompt compiler. Zero VRAM.
 * The cheat sheet holds botanical fields and per-model templates; this module only retrieves and fills them.
 */
import sheet from '../data/tree_cheat_sheet.json';

export type TreeFamily = 'sd15' | 'flux2-klein-4b' | 'moss';
export type TreeTarget = 'bark' | 'foliage';
export type TreeModifier = 'mossy' | 'wet' | 'old' | 'young' | 'weathered' | 'dry';

type Anchor = 'bottom' | 'top' | 'left';
type Part = { colour: string; structure: string; negatives?: string };
type FoliageOver = Partial<Part> & { frame?: string; anchor?: Anchor };
type Species = {
  id: string;
  scientific: string;
  common: string;
  aliases: string[];
  bark?: Partial<Part>;
  foliage?: FoliageOver;
  card?: string;
};
type Group = {
  id: string;
  genus: string;
  label: string;
  common: string;
  form: string;
  card: string;
  aliases: string[];
  bark: Part;
  foliage: Part & { noun: string; frame: string; anchor?: Anchor };
  templates: Record<string, string>;
  sources: { title: string; url: string }[];
  species?: Species[];
};
type ModifierPhrase = { bark: string; foliage: string };

const GROUPS = sheet.groups as Group[];
const MODIFIERS = sheet.modifiers as Record<TreeModifier, ModifierPhrase>;
const FALLBACK = sheet.fallback as { templates: Record<string, string>; negatives: { bark: string; foliage: string } };
const ANCHORS = new Set<string>(['bottom', 'top', 'left']);
const FRAMES = sheet.frames as Record<Anchor, string>;
/** Generic descriptors for an unknown name. Condition phrases stay opt-in. */
const GENERIC = {
  bark_structure: 'natural furrowed bark texture',
  bark_colour: 'brown and grey',
  foliage_noun: 'twig',
  foliage_structure: 'green leaves on a short woody stem',
  foliage_colour: 'green',
};
const MODIFIER_WORDS: Record<string, TreeModifier> = {
  mossy: 'mossy', moss: 'mossy', wet: 'wet', damp: 'wet', old: 'old', young: 'young',
  weathered: 'weathered', dry: 'dry',
};
const TARGET_WORDS: Record<string, TreeTarget> = {
  bark: 'bark', trunk: 'bark', foliage: 'foliage', leaves: 'foliage', leaf: 'foliage',
  needles: 'foliage', needle: 'foliage', spray: 'foliage', twigs: 'foliage', twig: 'foliage',
  frond: 'foliage', fronds: 'foliage',
};

export type TreeCompileResult = {
  text: string;
  negative: string;
  status: string;
  badge: string;
  matched: boolean;
  fallback: boolean;
  groupId: string;
  speciesId: string;
  common: string;
  scientific: string;
  target: TreeTarget;
  family: TreeFamily;
  card: string;
  modifiers: TreeModifier[];
};

const norm = (s: string) => s.toLowerCase().replace(/[_/]+/g, ' ').replace(/-/g, ' ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const tokensOf = (s: string) => norm(s).split(' ').filter(Boolean);

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = i - 1;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + cost);
      prev = cur;
    }
  }
  return row[b.length];
}

/** A token matches exactly, or with a one-character slip once it is long enough to be a real name. */
function tokenClose(query: string, alias: string): number | null {
  if (query === alias) return 0;
  if (alias.length < 5 || query.length < 4) return null;
  const limit = alias.length >= 10 ? 2 : 1;
  if (Math.abs(query.length - alias.length) > limit) return null;
  const d = editDistance(query, alias);
  return d <= limit ? d : null;
}

function aliasScore(query: string[], alias: string[]): { tokens: number; distance: number } | null {
  if (!alias.length) return null;
  let qi = 0;
  let distance = 0;
  for (const want of alias) {
    let found = -1;
    let best = 99;
    for (let i = qi; i < query.length; i++) {
      const d = tokenClose(query[i], want);
      if (d != null && d < best) { best = d; found = i; if (d === 0) break; }
    }
    if (found < 0) return null;
    distance += best;
    qi = found + 1;
  }
  return { tokens: alias.length, distance };
}

type Hit = { group: Group; species?: Species; tokens: number; distance: number };

function bestHit(queryTokens: string[]): Hit | null {
  let best: Hit | null = null;
  const consider = (group: Group, species: Species | undefined, aliases: string[]) => {
    for (const alias of aliases) {
      const score = aliasScore(queryTokens, tokensOf(alias));
      if (!score) continue;
      const hit: Hit = { group, species, tokens: score.tokens, distance: score.distance };
      if (!best || hit.tokens > best.tokens || (hit.tokens === best.tokens && hit.distance < best.distance) || (hit.tokens === best.tokens && hit.distance === best.distance && !!hit.species && !best.species)) best = hit;
    }
  };
  for (const group of GROUPS) {
    consider(group, undefined, group.aliases);
    for (const species of group.species ?? []) consider(group, species, species.aliases.concat([species.common, species.scientific]));
  }
  return best;
}

export function treeFamily(model: string): TreeFamily {
  const id = (model || 'sd15').toLowerCase();
  if (id === 'moss' || id.includes('moss')) return 'moss';
  if (id.includes('klein') || id.includes('flux')) return 'flux2-klein-4b';
  return 'sd15';
}

const templateKey = (family: TreeFamily, target: TreeTarget) => `${family === 'flux2-klein-4b' ? 'klein' : family}_${target}`;

function fill(template: string, fields: Record<string, string>): string {
  let text = template.replace(/\{([a-z_]+)\}/g, (_, key: string) => fields[key] ?? '');
  text = text.replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ').replace(/\s+([.,])/g, '$1').trim();
  return text;
}

function condition(target: TreeTarget, modifiers: TreeModifier[]): string {
  return modifiers.map((m) => MODIFIERS[m]?.[target] ?? '').filter(Boolean).join('');
}

function mergePart(base: Part, over?: Partial<Part>): Part {
  return { colour: over?.colour || base.colour, structure: over?.structure || base.structure, negatives: over?.negatives || base.negatives || '' };
}

function asAnchor(v: unknown): Anchor | '' {
  return typeof v === 'string' && ANCHORS.has(v) ? v as Anchor : '';
}

function inferAnchor(frame: string): Anchor {
  if (/top center/i.test(frame)) return 'top';
  if (/left center|from the left/i.test(frame)) return 'left';
  return 'bottom';
}

/** Species may set foliage.anchor (bottom | top | left) or a full foliage.frame sentence. Upright broadleaves stay bottom, conifers left, weeping stems top. */
function resolveFrame(group: Group, species?: Species): string {
  const spec = species?.foliage;
  if (spec?.frame && !ANCHORS.has(spec.frame)) return spec.frame;
  const anchor = asAnchor(spec?.anchor) || asAnchor(spec?.frame) || asAnchor(group.foliage.anchor) || inferAnchor(group.foliage.frame);
  return FRAMES[anchor] || group.foliage.frame;
}

/** Compile a short query into the active model's bark or foliage prompt. Unknown names fall back without inventing a species. */
export function compileTreePrompt(query: string, model: string = 'sd15'): TreeCompileResult {
  const family = treeFamily(model);
  const raw = tokensOf(query);
  const modifiers: TreeModifier[] = [];
  let target: TreeTarget | '' = '';
  const nameTokens: string[] = [];
  for (const token of raw) {
    if (MODIFIER_WORDS[token]) { if (!modifiers.includes(MODIFIER_WORDS[token])) modifiers.push(MODIFIER_WORDS[token]); continue; }
    if (TARGET_WORDS[token]) { target = TARGET_WORDS[token]; continue; }
    nameTokens.push(token);
  }
  const targetResolved: TreeTarget = target || 'bark';
  const hit = bestHit(nameTokens.length ? nameTokens : raw);
  const key = templateKey(family, targetResolved);
  const asked = nameTokens.join(' ') || norm(query) || 'tree';
  if (!hit) {
    const text = fill(FALLBACK.templates[key] || FALLBACK.templates.sd15_bark, {
      query: asked, ...GENERIC, foliage_frame: FRAMES.bottom, condition: condition(targetResolved, modifiers),
    });
    const status = `No cheat-sheet match for "${asked}". Generic ${targetResolved} prompt; edit it before generating.`;
    return {
      text, negative: FALLBACK.negatives[targetResolved], status, badge: `No match · ${targetResolved}`,
      matched: false, fallback: true, groupId: '', speciesId: '', common: asked, scientific: '',
      target: targetResolved, family, card: targetResolved === 'foliage' ? 'twig' : 'bark', modifiers,
    };
  }
  const bark = mergePart(hit.group.bark, hit.species?.bark);
  const foliage = mergePart(hit.group.foliage, hit.species?.foliage);
  const common = hit.species?.common || hit.group.common;
  const scientific = hit.species?.scientific || hit.group.genus;
  const fields: Record<string, string> = {
    common, scientific, genus: hit.group.genus,
    bark_colour: bark.colour, bark_structure: bark.structure,
    foliage_colour: foliage.colour, foliage_structure: foliage.structure,
    foliage_noun: hit.group.foliage.noun, foliage_frame: resolveFrame(hit.group, hit.species),
    condition: condition(targetResolved, modifiers),
  };
  const template = hit.group.templates[key] || FALLBACK.templates[key];
  const text = fill(template, fields);
  const negative = (targetResolved === 'bark' ? bark.negatives : foliage.negatives) || FALLBACK.negatives[targetResolved];
  const speciesNote = hit.species ? `${common} (${scientific})` : `${hit.group.label}`;
  const genusOnly = hit.species ? '' : ' Name a species for a tighter override.';
  const targetNote = target ? '' : ' No bark or foliage word; compiled bark.';
  const modNote = modifiers.length ? ` Modifiers: ${modifiers.join(', ')}.` : '';
  const status = `Matched ${speciesNote} · ${targetResolved}.${genusOnly}${targetNote}${modNote}`;
  return {
    text, negative, status, badge: `${common} · ${targetResolved}`,
    matched: true, fallback: false, groupId: hit.group.id, speciesId: hit.species?.id || '',
    common, scientific, target: targetResolved, family, card: hit.species?.card || hit.group.card, modifiers,
  };
}

export const treeGroups = () => GROUPS.map((g) => ({ id: g.id, genus: g.genus, label: g.label, species: (g.species ?? []).map((s) => s.scientific) }));

/** Same rough CLIP count the texture panel uses, so SD subjects can be checked without loading CLIP. */
export const treeTokenEstimate = (t: string) => (t.toLowerCase().match(/[a-z0-9]+|[^\sa-z0-9]/g) ?? []).reduce((n, w) => n + (/^[a-z0-9]+$/.test(w) ? Math.max(1, Math.ceil(w.length / 7)) : 1), 0);
