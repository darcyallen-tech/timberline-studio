import { useEffect, useMemo, useRef, useState } from 'react';
import TREE_JSON from '../data/foliage-tree.json';
import { firstClash } from '../lib/conflicts';
import { styleSuffix } from '../lib/styleSuffix';

/** Kara's foliage prompt tree (src/data/foliage-tree.json, built by build.py). Step-by-step picker for Foliage mode. */
export type TreeNode = {
  id: string; level: string; label: string; prompt: string; allowCustom?: boolean; next?: string[]; sets?: { lua?: LuaSize; shapeGuide?: string; shapeGuideParams?: ShapeGuideParams; cleanupParams?: CleanupParams; framing?: string };
  implies?: Record<string, string>; aliases?: string[]; user?: boolean;
  /** State nodes: only offered after these picks (e.g. no ripeness after flowers). */ requires?: { reproductive?: string[] };
  /** Modifier options: only offered for these categories (no sori on a blackberry). */ categories?: string[];
  /** Replace the fragment of earlier levels while this node is picked, e.g. cane growth forms: { category: 'a bramble' }. */ promptOverrides?: Record<string, string>;
  /** Modifiers: the phrase is dropped when this word is already in the prompt (lush, mature, autumn...). */ keyword?: string;
  /** Node / modifier ids this one cannot go with: the chip greys out while any of them is picked. */ conflicts?: string[];
};
/** Per-species shape-guide values from the tree (sets.shapeGuideParams); override the guide family's defaults. */
export type ShapeGuideParams = { count?: number; height?: number; width?: number; curl?: number; lean?: number; density?: number; randomness?: number; seed?: number; margin?: number; anchor?: string };
/** Per-species card cleanup values from the tree (sets.cleanupParams); override the foliage cleanup defaults. */
export type CleanupParams = { background?: number; denoise?: number; edgeSoftness?: number };
export type LuaSize = { widthM?: number; heightM?: number; density?: number; category?: string; densityScale?: number };
type Category = TreeNode & { levels: Record<string, TreeNode[]> };
type ModGroup = { id: string; label: string; exclusive?: boolean; options: TreeNode[] };
type Framing = { default: string; spray: string; byCategory: Record<string, [string, string]> };
type Tree = { levels: string[]; assembly: { order: string[]; joiner: string; style_prefix: string; style_suffix: string; framing?: Framing }; modifiers: { groups: ModGroup[] }; categories: Category[] };
/** User copy in userData (foliage-tree.user.json): custom entries per category and level. */
export type UserTree = { version: 1; entries: { category: string; level: string; label: string; prompt: string }[] };
/** more: picked from the More… list (off the suggested chain); its own `next` still filters the following rows. */
type Pick = { id?: string; custom?: string; more?: boolean };
/** What a saved texture stores so double-click can restore the breadcrumb (TexgenSettings.picker). */
export type PickerState = { picks: Record<string, Pick>; mods: Record<string, string[]>; modCustom: Record<string, string> };
/** name = picked species, else the last pick (set-name default). */
export type PickerSets = { lua: LuaSize | null; shapeGuide: string | null; shapeGuideParams?: ShapeGuideParams | null; cleanupParams?: CleanupParams | null; source: string; name: string | null; category: string | null; /** growth form id (shape guide variant) */ form?: string | null };

const BASE = TREE_JSON as unknown as Tree;
const LEVELS = BASE.levels; // category growthForm sizeDensity structure leaf reproductive species state
const PATH_LEVELS = ['growthForm', 'sizeDensity', 'structure', 'leaf', 'reproductive'];
const LEVEL_LABEL: Record<string, string> = { category: 'Category', growthForm: 'Growth form', sizeDensity: 'Size / density', structure: 'Structure', leaf: 'Leaf', reproductive: 'Fruit / flower', species: 'Species', state: 'State' };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
/** Search key: case, accents and punctuation ignored; every non-letter becomes a space ("devil s club" = "Devil's club"). */
export const normName = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** Same key with every non-letter removed ("devils club", "devil s club", "devilsclub" all = "devilsclub"). */
export const squashName = (s: string) => normName(s).replace(/ /g, '');
/** Apostrophes and spaces are equivalent: match with non-letters removed, or turned into spaces. */
export const nameMatches = (name: string, q: string) => { const qs = normName(q), qq = squashName(q); return (!!qs && normName(name).includes(qs)) || (!!qq && squashName(name).includes(qq)); };

const FALLBACK_FRAMING = 'A single isolated {noun} centred on a plain solid black background, base touching the bottom edge, every tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.';
/** Plain-black-background framing the preset prompts end with (Klein keys on it). */
export function framingFor(catId?: string | null, tree: Tree = BASE, variant?: string | null): string {
  const f = tree.assembly.framing as (Framing & { canes?: string }) | undefined;
  const [kind, noun] = (catId && f?.byCategory?.[catId]) || ['default', 'plant'];
  // cane plants (variant 'canes'): no 'base touching the bottom edge' (it pulled in a strip of soil)
  const canes = variant === 'canes' && kind !== 'spray' ? (f?.canes ?? (f?.default ?? FALLBACK_FRAMING).replace(/,\s*base touching the bottom edge/i, '')) : null;
  const t = canes ?? (kind === 'spray' ? f?.spray : f?.default) ?? FALLBACK_FRAMING;
  return t.replace('{noun}', noun || 'plant').replace(/\s{2,}/g, ' ');
}
export const hasFraming = (t: string) => /solid\s+\w+\s+background|pitch-black background/i.test(t);

type PackFoliage = { insert?: { category: string; level: string; node: TreeNode }[]; nextLinks?: { id: string; add: string[] }[] };

/** Base tree, optional content-pack species, then the user's saved custom entries. */
function mergeTree(user: UserTree | null, pack?: PackFoliage | null): Tree {
  const cats = BASE.categories.map((c) => ({ ...c, levels: Object.fromEntries(Object.entries(c.levels).map(([k, v]) => [k, [...(v || [])]])) }));
  for (const item of pack?.insert || []) {
    const c = cats.find((x) => x.id === item.category);
    const node = item.node;
    if (!c || !node?.id || !item.level) continue;
    const arr = c.levels[item.level] ?? [];
    if (!arr.some((n) => n.id === node.id)) c.levels[item.level] = [...arr, node];
  }
  for (const link of pack?.nextLinks || []) {
    for (const c of cats) {
      for (const [level, arr] of Object.entries(c.levels)) {
        c.levels[level] = (arr || []).map((n) => n.id === link.id ? { ...n, next: [...new Set([...(n.next || []), ...(link.add || [])])] } : n);
      }
    }
  }
  const tree = { ...BASE, categories: cats };
  if (!user?.entries?.length) return tree;
  for (const e of user.entries) {
    if (e.level === 'category') continue;
    const c = cats.find((x) => x.id === e.category);
    if (!c) continue;
    const id = `user_${c.id}_${e.level}_${slug(e.label)}`;
    const arr = c.levels[e.level] ?? [];
    if (!arr.some((n) => n.id === id)) c.levels[e.level] = [...arr, { id, level: e.level, label: e.label, prompt: e.prompt, allowCustom: true, user: true }];
  }
  return { ...tree, categories: cats };
}

const phraseKey = (t: string) => t.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** Joined prompt with repeats removed: only a whole comma-separated phrase that already appeared earlier is dropped.
 *  Single words are never removed (Kara's tree is written so a path never repeats a word; check_repeats.py). */
export function dedupe(frags: string[], joiner: string, protect: number[] = []): string {
  // protected fragments (species name, custom text) are kept whole and claim their phrases first
  const seen = new Set<string>();
  frags.forEach((x, i) => { if (protect.includes(i)) for (const part of x.split(/\s*,\s*/)) { const k = phraseKey(part); if (k) seen.add(k); } });
  const out: string[] = [];
  frags.forEach((x, i) => {
    const f = x.trim(); if (!f) return;
    if (protect.includes(i)) { out.push(f); return; }
    const parts = f.split(/\s*,\s*/).filter((part) => { const k = phraseKey(part); if (!k || seen.has(k)) return false; seen.add(k); return true; });
    if (parts.length) out.push(parts.join(', '));
  });
  return out.join(joiner);
}

export function useFoliageTree(api: { foliageTreeUserLoad?: () => Promise<UserTree | null>; foliageTreeUserSave?: (t: UserTree) => Promise<{ ok: boolean }>; getContentPack?: () => Promise<unknown> } | undefined) {
  const [user, setUser] = useState<UserTree | null>(null);
  const [pack, setPack] = useState<PackFoliage | null>(null);
  useEffect(() => { void api?.foliageTreeUserLoad?.().then((u) => setUser(u ?? null)).catch(() => undefined); }, [api]);
  useEffect(() => {
    void api?.getContentPack?.().then((p) => {
      const tree = p && typeof p === 'object' && 'foliageTree' in p ? (p as { foliageTree?: PackFoliage | null }).foliageTree : null;
      setPack(tree || null);
    }).catch(() => undefined);
  }, [api]);
  const tree = useMemo(() => mergeTree(user, pack), [user, pack]);
  const saveEntry = async (e: UserTree['entries'][number]) => {
    const next: UserTree = { version: 1, entries: [...(user?.entries ?? []).filter((x) => !(x.category === e.category && x.level === e.level && x.label.toLowerCase() === e.label.toLowerCase())), e] };
    setUser(next);
    await api?.foliageTreeUserSave?.(next);
  };
  return { tree, saveEntry, canSave: !!api?.foliageTreeUserSave };
}

type Props = {
  tree: Tree;
  onPrompt: (text: string) => void;
  onSets: (s: PickerSets) => void;
  /** Clear: the panel puts the preset's default Material text back. */
  onClear?: () => void;
  saveEntry?: (e: UserTree['entries'][number]) => Promise<void>;
  /** Reset the picker (e.g. a preset chip was clicked). Bumps clear all picks without touching the prompt. */
  resetKey?: string;
  /** A new plant was picked by the user (root category or species changed): the panel resets name, seed and preset chip. */
  onPlant?: (name: string | null) => void;
  /** Restore a saved breadcrumb (double-click on a texture card); key changes re-apply it. */
  restore?: { state: PickerState | null; key: number | string } | null;
  /** Current picks, for saving with the texture. */
  onState?: (s: PickerState) => void;
};

export default function PlantPicker({ tree, onPrompt, onSets, onClear, saveEntry, resetKey, restore, onState, onPlant }: Props) {
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [mods, setMods] = useState<Record<string, string[]>>({});
  const [modCustom, setModCustom] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [customFor, setCustomFor] = useState<string | null>(null);
  const [customText, setCustomText] = useState('');
  const [query, setQuery] = useState('');
  /** Species defaults that conflict with the user's earlier picks: shown as suggestions, never applied silently. */
  const [suggest, setSuggest] = useState<Record<string, string>>({});
  const [skipSp, setSkipSp] = useState(false);
  const [showAll, setShowAll] = useState<string | null>(null);
  const touched = useRef(false);
  const resetAll = () => { setPicks({}); setMods({}); setModCustom({}); setEditing(null); setSuggest({}); setSkipSp(false); setShowAll(null); };
  /** Restored picks: the Lua size / shape guide follow them, the Material text (restored separately) is not rewritten. */
  const setsOn = useRef(false);
  useEffect(() => { resetAll(); touched.current = false; setsOn.current = false; }, [resetKey]);
  useEffect(() => {
    const st = restore?.state;
    if (!st || typeof st !== 'object' || !st.picks || typeof st.picks !== 'object') { if (restore) { resetAll(); touched.current = false; setsOn.current = false; } return; } // older textures: no saved path
    const c = tree.categories.find((x) => x.id === st.picks.category?.id) ?? null;
    const p: Record<string, Pick> = {};
    for (const lv of LEVELS) {
      const pk = st.picks[lv]; if (!pk || typeof pk !== 'object') continue;
      if (typeof pk.custom === 'string' && pk.custom) { p[lv] = { custom: pk.custom }; continue; }
      if (typeof pk.id !== 'string') continue;
      const ok = lv === 'category' ? !!c : !!c?.levels[lv]?.some((n) => n.id === pk.id);
      if (ok) p[lv] = { id: pk.id, ...(pk.more ? { more: true } : {}) }; // ids no longer in the tree are dropped
    }
    resetAll(); touched.current = false; setsOn.current = true;
    setPicks(p);
    setMods(st.mods && typeof st.mods === 'object' ? st.mods : {});
    setModCustom(st.modCustom && typeof st.modCustom === 'object' ? st.modCustom : {});
  }, [restore?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onState?.({ picks, mods, modCustom }); }, [picks, mods, modCustom]); // eslint-disable-line react-hooks/exhaustive-deps

  const catOf = (p: Record<string, Pick>) => tree.categories.find((c) => c.id === p.category?.id) ?? null;
  const cat = catOf(picks);
  const nodeOf = (lv: string, id?: string, c: Category | null = cat): TreeNode | null => {
    if (!id) return null;
    if (lv === 'category') return tree.categories.find((x) => x.id === id) ?? null;
    return c?.levels[lv]?.find((n) => n.id === id) ?? null;
  };
  /** Species whose path agrees with every earlier (tree, non-custom) pick before level index i. */
  const anyMore = (p: Record<string, Pick>, i: number) => LEVELS.slice(0, i).some((lv) => p[lv]?.more);
  /** More… picks are off the species chains, so they are ignored here (otherwise no species fits and the Species step vanishes). */
  const fitting = (c: Category, p: Record<string, Pick>, i: number) => {
    const all = c.levels.species ?? [];
    const fit = all.filter((sp) => !sp.implies || PATH_LEVELS.every((lv) => {
      if (LEVELS.indexOf(lv) >= i) return true;
      const pk = p[lv]; if (!pk || pk.custom || pk.more) return true;
      const n = nodeOf(lv, pk.id, c); if (!n || n.user) return true;
      return sp.implies![lv] === pk.id;
    }));
    return fit.length || !anyMore(p, i) ? fit : all;
  };
  /** Species agreeing with every earlier tree pick, More… picks included (used after a More… pick). */
  const fittingStrict = (c: Category, p: Record<string, Pick>, i: number) => (c.levels.species ?? []).filter((sp) => PATH_LEVELS.every((lv) => {
    if (LEVELS.indexOf(lv) >= i) return true;
    const pk = p[lv]; if (!pk || pk.custom) return true;
    const n = nodeOf(lv, pk.id, c); if (!n || n.user) return true;
    return sp.implies?.[lv] === pk.id; // a species without a path fits only while nothing is picked on that level
  }));
  /** Previous picked node's `next` before level index i (fallback filter when no species fits the path). */
  const prevNext = (c: Category, i: number, p: Record<string, Pick>): string[] | null => {
    for (let k = i - 1; k >= 0; k--) {
      const pk = p[LEVELS[k]];
      if (!pk) { if (LEVELS[k] === 'species') continue; return null; }
      if (pk.custom) return null;
      const n = nodeOf(LEVELS[k], pk.id, c);
      if (!n || n.user) return null;
      return n.next ?? null;
    }
    return null;
  };
  const stateFits = (n: TreeNode, p: Record<string, Pick>, c: Category) => {
    const rp = p.reproductive; const req = n.requires?.reproductive;
    if (req && rp?.id && !rp.custom && !nodeOf('reproductive', rp.id, c)?.user && !req.includes(rp.id)) return false;
    return true;
  };
  /** Options for a level, filtered by every earlier pick. full=true: the unfiltered pool (More...). */
  const optionsFor = (lv: string, p: Record<string, Pick> = picks, full = false): TreeNode[] => {
    const i = LEVELS.indexOf(lv);
    if (lv === 'category') return tree.categories;
    const c = catOf(p);
    if (!c) return [];
    const pool = c.levels[lv] ?? [];
    const nx = prevNext(c, i, p);
    if (lv === 'species') {
      if (nx?.includes('@skipToState') && !p.species) return [];
      // A species is offered only when EVERY tree pick before it (More… picks included) is on its own path; no loose fallback.
      return fittingStrict(c, p, i);
    }
    if (lv === 'state') {
      const sp = p.species?.id && !p.species.custom ? nodeOf('species', p.species.id, c) : null;
      const byReq = pool.filter((n) => n.user || stateFits(n, p, c));
      if (full) return pool;
      const bySp = sp?.next ? byReq.filter((n) => n.user || sp.next!.includes(n.id)) : byReq;
      return bySp.length ? bySp : byReq.length ? byReq : pool;
    }
    if (full) return pool;
    const fit = fitting(c, p, i);
    const allowed = new Set(fit.map((sp) => sp.implies?.[lv]).filter(Boolean) as string[]);
    if (anyMore(p, i) && nx) { // after a More… pick: that node's own `next` (narrowed by fitting species when they agree)
      const byNext = pool.filter((n) => n.user || nx.includes(n.id));
      const both = byNext.filter((n) => n.user || allowed.has(n.id));
      if (both.length) return both;
      if (byNext.length) return byNext;
    }
    if (fit.length && allowed.size) { const f = pool.filter((n) => n.user || allowed.has(n.id)); if (f.length) return f; }
    if (!nx) return pool;
    const f = pool.filter((n) => n.user || nx.includes(n.id));
    return f.length ? f : pool;
  };
  /** Re-validate later picks after a change at level i (keep those that still fit). */
  const revalidate = (p: Record<string, Pick>, from: number) => {
    const out = { ...p };
    for (let j = from + 1; j < LEVELS.length; j++) {
      const lv = LEVELS[j];
      const pk = out[lv];
      if (!pk || pk.custom) continue;
      if (lv === 'species') { if (!optionsFor('species', out).some((n) => n.id === pk.id)) delete out[lv]; }
      else if (!optionsFor(lv, out, true).some((n) => n.id === pk.id)) delete out[lv];
      else if (lv === 'state') { const c = catOf(out); const n = c && nodeOf('state', pk.id, c); if (c && n && !stateFits(n, out, c)) delete out[lv]; }
    }
    return out;
  };
  const frontier = LEVELS.find((lv) => !picks[lv] && !(lv === 'species' && (skipSp || optionsFor('species').length === 0))) ?? null;
  const step = editing ?? frontier;

  const choose = (lv: string, pk: Pick | null) => {
    touched.current = true;
    const i = LEVELS.indexOf(lv);
    let p: Record<string, Pick> = { ...picks };
    if (pk) p[lv] = pk; else delete p[lv];
    if (lv === 'category') { p = pk ? { category: pk } : {}; setSuggest({}); setSkipSp(false); }
    else p = revalidate(p, i);
    if (!p.species) setSuggest({}); else setSuggest((s) => { const n = { ...s }; delete n[lv]; return n; });
    if (lv === 'species') setSuggest({});
    if ((lv === 'category' || lv === 'species') && (pk?.id ?? pk?.custom) !== (picks[lv]?.id ?? picks[lv]?.custom)) onPlant?.(lv === 'species' ? (pk?.custom ?? nodeOf('species', pk?.id, catOf(p))?.label ?? null) : null);
    setPicks(p);
    setEditing(null);
    setCustomFor(null);
    setShowAll(null);
  };
  /** Species: fill the levels the user has not picked; earlier picks that differ are kept and the species default is offered. */
  const applySpecies = (sp: TreeNode, catId: string) => {
    touched.current = true;
    // search pick = the species' own full path, exactly as after Clear (earlier picks are never kept)
    const p: Record<string, Pick> = { category: { id: catId } };
    const sug: Record<string, string> = {};
    for (const [lv, id] of Object.entries(sp.implies ?? {})) if (lv !== 'category') p[lv] = { id };
    p.species = { id: sp.id };
    const c = tree.categories.find((x) => x.id === catId);
    if (c && p.state && !p.state.custom) { const n = nodeOf('state', p.state.id, c); if (!n || !stateFits(n, p, c) || (sp.next && !sp.next.includes(n.id))) delete p.state; }
    if (picks.species?.id !== sp.id) onPlant?.(sp.label);
    setPicks(p); setSuggest(sug); setSkipSp(false); setEditing(null); setQuery(''); setShowAll(null);
  };
  const takeSuggestion = (lv: string) => {
    touched.current = true;
    setPicks((p) => ({ ...p, [lv]: { id: suggest[lv] } }));
    setSuggest((s) => { const n = { ...s }; delete n[lv]; return n; });
  };
  const search = useMemo(() => {
    const q = normName(query);
    if (q.length < 2) return [];
    const hits: { sp: TreeNode; cat: Category }[] = [];
    for (const c of tree.categories) for (const sp of c.levels.species ?? []) {
      if ([sp.label, ...(sp.aliases ?? [])].some((a) => nameMatches(a, query))) hits.push({ sp, cat: c });
    }
    return hits.slice(0, 8);
  }, [query, tree]);

  const modFits = (o: TreeNode) => !o.categories || !picks.category?.id || !!picks.category.custom || o.categories.includes(picks.category.id);
  /** Ids currently in force: every tree pick (category ... state) and every selected modifier. */
  const activeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const pk of Object.values(picks)) if (pk?.id && !pk.custom) ids.add(pk.id);
    for (const l of Object.values(mods)) for (const id of l ?? []) ids.add(id);
    return ids;
  }, [picks, mods]);
  const allMods = useMemo(() => new Map(tree.modifiers.groups.flatMap((g) => g.options.map((o) => [o.id, { o, g }] as const))), [tree]);
  /** Why a modifier clashes with the current picks ('' = fine). Both directions: its own conflicts, or a picked node / mod listing it.
   *  Members of the same exclusive group just replace each other, so they never grey each other out. */
  /** Active nodes (tree picks + selected modifiers), resolved once, for the symmetric clash check (src/lib/conflicts.ts). */
  const activeNodes = (skipLevel?: string): TreeNode[] => [
    ...LEVELS.filter((lv) => lv !== skipLevel).map((lv) => (picks[lv]?.id && !picks[lv]?.custom ? nodeOf(lv, picks[lv]!.id) : null)).filter((n): n is TreeNode => !!n),
    ...Object.values(mods).flatMap((l) => (l ?? []).map((id) => allMods.get(id)?.o)).filter((n): n is TreeNode => !!n),
  ];
  const conflictOf = (o: TreeNode, gid: string): string => {
    const g = tree.modifiers.groups.find((x) => x.id === gid);
    const same = (id: string) => !!g?.exclusive && allMods.get(id)?.g.id === gid;
    return firstClash(o, activeNodes(), same)?.label ?? '';
  };
  /** Tree chips (e.g. State): grey out when a selected modifier or another level's pick clashes (same rows, both ways). */
  const stepConflictOf = (lv: string, n: TreeNode): string => firstClash(n, activeNodes(lv))?.label ?? '';
  // Assembled prompt + sets, written into the Material box when the user has picked something.
  const assembled = useMemo(() => {
    const a = tree.assembly;
    // promptOverrides: any picked tree node may replace the fragment of the levels it names (later picks win); custom text is never overridden
    const over: Record<string, string> = {};
    for (const lv of LEVELS) { const pk = picks[lv]; const n = pk?.id && !pk.custom ? nodeOf(lv, pk.id) : null; if (n?.promptOverrides) Object.assign(over, n.promptOverrides); }
    const slot = (lv: string) => { const pk = picks[lv]; if (!pk) return ''; if (pk.custom) return pk.custom; return lv in over ? over[lv] : nodeOf(lv, pk.id)?.prompt ?? ''; };
    const base = a.order.filter((k) => !k.startsWith('modifiers.') && !k.startsWith('style_')).map(slot).join(' ');
    const baseWords = new Set(normName(base).split(' ').filter(Boolean));
    // keyword already in the plant's own prompt (lush, mature, autumn...) -> phrase dropped; conflicting modifiers never reach the prompt
    const kwIn = (o: TreeNode) => { const kw = normName(o.keyword ?? ''); return !!kw && kw.split(' ').every((w) => baseWords.has(w) || baseWords.has(`${w}s`) || (w.endsWith('s') && baseWords.has(w.slice(0, -1)))); };
    const modText = (gid: string) => [...(mods[gid] ?? []).map((id) => { const o = tree.modifiers.groups.find((g) => g.id === gid)?.options.find((x) => x.id === id && modFits(x)); return o && !kwIn(o) && !conflictOf(o, gid) ? o.prompt : ''; }), modCustom[gid] ?? ''].filter(Boolean).join(a.joiner);
    const frags = a.order.map((k) => k === 'style_prefix' ? a.style_prefix : k === 'style_suffix' ? styleSuffix(a.style_suffix) : k.startsWith('modifiers.') ? modText(`mod_${k.slice(10)}`) : slot(k));
    const protect = a.order.map((k, i) => (k === 'species' || (!k.startsWith('modifiers.') && !k.startsWith('style_') && picks[k]?.custom) || (k.startsWith('modifiers.') && modCustom[`mod_${k.slice(10)}`]) ? i : -1)).filter((i) => i >= 0);
    const fnode = (lv: string) => (picks[lv]?.id && !picks[lv]?.custom ? nodeOf(lv, picks[lv]!.id) : null);
    const fsp = fnode('species'), fgf = fnode('growthForm');
    const variant = fsp?.sets?.framing ?? fgf?.sets?.framing ?? ([fsp?.sets?.shapeGuide, fgf?.sets?.shapeGuide].includes('arching_canes') ? 'canes' : null);
    return `${dedupe(frags, a.joiner, protect)}. ${framingFor(picks.category?.custom ? null : picks.category?.id, tree, variant)}`;
  }, [picks, mods, modCustom, tree]); // eslint-disable-line react-hooks/exhaustive-deps
  const label = (lv: string) => { const pk = picks[lv]; return pk?.custom ? `${pk.custom} (custom)` : nodeOf(lv, pk?.id)?.label ?? ''; };
  const sets = useMemo((): PickerSets => {
    let lua: LuaSize | null = null; let shape: string | null = null; let source = '';
    for (const lv of ['category', 'sizeDensity', 'species']) {
      const n = nodeOf(lv, picks[lv]?.id);
      if (n?.sets?.lua) { lua = { ...n.sets.lua }; source = n.label; }
      if (n?.sets?.shapeGuide) shape = n.sets.shapeGuide;
    }
    const gf = nodeOf('growthForm', picks.growthForm?.id);
    if (!picks.species?.id && gf?.sets?.shapeGuide) shape = gf.sets.shapeGuide;
    const ds = (mods.mod_density ?? []).map((id) => tree.modifiers.groups.find((g) => g.id === 'mod_density')?.options.find((o) => o.id === id)?.sets?.lua?.densityScale).find((x) => x != null);
    if (lua && ds != null && lua.density != null) lua.density = Math.round(lua.density * ds * 10) / 10;
    const pk = picks.species?.custom ?? nodeOf('species', picks.species?.id)?.label;
    const last = [...LEVELS].reverse().find((lv) => picks[lv]);
    const name = (pk || (last ? (picks[last].custom ?? nodeOf(last, picks[last].id)?.label) : '') || '').trim() || null;
    const spn = nodeOf('species', picks.species?.id);
    const shapeGuideParams = spn?.sets?.shapeGuideParams && spn.sets.shapeGuide === shape ? { ...spn.sets.shapeGuideParams } : null;
    const cleanupParams = spn?.sets?.cleanupParams ? { ...spn.sets.cleanupParams } : null;
    return { lua, shapeGuide: shape, shapeGuideParams, cleanupParams, source, name, category: picks.category?.custom ? null : picks.category?.id ?? null, form: picks.growthForm?.custom ? null : picks.growthForm?.id ?? null };
  }, [picks, mods, tree]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (touched.current && Object.keys(picks).length) onPrompt(assembled); }, [assembled]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (touched.current || setsOn.current) onSets(sets); }, [JSON.stringify(sets)]); // eslint-disable-line react-hooks/exhaustive-deps

  const customRow = (key: string, onDone: (t: string) => void, canSave: boolean, onSave?: (t: string) => void) => (
    customFor === key ? (
      <span className="pp-custom">
        <input autoFocus value={customText} spellCheck={false} maxLength={300} placeholder="Describe it (positive words)" aria-label="Custom text"
          onChange={(e) => setCustomText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && customText.trim()) onDone(customText.trim()); if (e.key === 'Escape') setCustomFor(null); }} />
        <button type="button" className="ghost" disabled={!customText.trim()} onClick={() => onDone(customText.trim())}>Use</button>
        {canSave && onSave && <button type="button" className="ghost" disabled={!customText.trim()} title="Save to your copy of the tree (userData)" onClick={() => { onSave(customText.trim()); onDone(customText.trim()); }}>Save</button>}
      </span>
    ) : <button type="button" className="ghost tg-select pp-custom-chip" onClick={() => { setCustomFor(key); setCustomText(''); }}>Custom{'\u2026'}</button>
  );
  const stepIdx = step ? LEVELS.indexOf(step) : -1;
  const filtered = step ? optionsFor(step) : [];
  const fullPool = step && step !== 'category' && step !== 'species' ? optionsFor(step, picks, true) : filtered;
  const opts = step && showAll === step ? fullPool : filtered;
  const clearAll = () => { resetAll(); touched.current = false; onClear?.(); };

  // 'No species match' (typed search or picks): the species' leaf/fruit suggestions no longer apply, so they are hidden
  const noQueryMatch = normName(query).length >= 2 && !search.length;
  const noPicksMatch = !!cat && !picks.species && !skipSp && PATH_LEVELS.some((lv) => picks[lv]) && optionsFor('species').length === 0 && !prevNext(cat, LEVELS.indexOf('species'), picks)?.includes('@skipToState');
  return (
    <div className="plant-picker">
      <div className="pp-search">
        <input value={query} spellCheck={false} placeholder={'Type a plant\u2026 (e.g. oak, fern)'} aria-label="Type a plant" onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && search.length) { e.preventDefault(); applySpecies(search[0].sp, search[0].cat.id); } if (e.key === 'Escape') setQuery(''); }} />
        {search.length > 0 && (
          <div className="pp-hits" role="listbox">
            {search.map(({ sp, cat: c }, i) => <button key={sp.id} type="button" role="option" aria-selected={i === 0} className={i === 0 ? 'ghost pp-hit-first' : 'ghost'} title={i === 0 ? 'Enter picks this one' : undefined} onClick={() => applySpecies(sp, c.id)}>{sp.label} <span className="pp-muted">{c.label}</span></button>)}
          </div>
        )}
        {noQueryMatch && <div className="hint">No species match. Use Custom{'\u2026'} or pick the steps below.</div>}
      </div>
      {noPicksMatch && (
        <div className="hint pp-muted" role="status">No species match these picks.</div>
      )}
      <nav className="pp-crumbs" aria-label="Plant picks">
        {LEVELS.filter((lv) => picks[lv]).map((lv) => (
          <button key={lv} type="button" className={`pp-crumb${editing === lv ? ' active' : ''}`} title={`${LEVEL_LABEL[lv]}: click to change (later picks that still fit are kept)`} onClick={() => setEditing(editing === lv ? null : lv)}>{label(lv)}</button>
        ))}
        {Object.keys(picks).length > 0 && <button type="button" className="ghost pp-clear" onClick={clearAll} title="Clear all picks and put the preset's Material text back">Clear</button>}
      </nav>
      {Object.keys(suggest).length > 0 && !noQueryMatch && !noPicksMatch && (
        <div className="pp-suggest hint">
          <span>{label('species')} usually has:</span>
          {Object.entries(suggest).map(([lv, id]) => (
            <button key={lv} type="button" className="ghost tg-select" title={`Your pick "${label(lv)}" is kept. Click to use the species default for ${LEVEL_LABEL[lv]}.`} onClick={() => takeSuggestion(lv)}>{LEVEL_LABEL[lv]}: {nodeOf(lv, id)?.label ?? id}</button>
          ))}
        </div>
      )}
      {step && (
        <div className="pp-step">
          <span className="hint pp-step-label">{LEVEL_LABEL[step]}{step === 'species' ? ' (optional)' : ''}</span>
          <div className="pp-chips">
            {opts.map((n) => { const cf = stepConflictOf(step, n); const on = picks[step]?.id === n.id; return (
              <button key={n.id} type="button" aria-pressed={on} disabled={!!cf && !on} style={cf ? { opacity: 0.4 } : undefined} className={on ? 'ghost tg-select selected' : 'ghost tg-select'} title={cf ? `${n.prompt} (doesn't go with ${cf})` : n.prompt} onClick={() => step === 'species' && n.implies ? applySpecies(n, picks.category?.id ?? n.implies.category) : choose(step, { id: n.id, ...(showAll === step && !filtered.some((x) => x.id === n.id) ? { more: true } : {}) })}>{n.label}{n.user ? ' \u2605' : ''}</button>
            ); })}
            {showAll !== step && fullPool.length > filtered.length && <button type="button" className="ghost tg-select" title="Show options that don't match your earlier picks" onClick={() => setShowAll(step)}>More{'\u2026'}</button>}
            {step === 'species' && <button type="button" className="ghost tg-select" onClick={() => { setSkipSp(true); setEditing(null); }} title="No species: describe it by the steps only">Skip</button>}
            {customRow(`lvl:${step}`, (t) => choose(step, { custom: t }), !!saveEntry && step !== 'category' && !!picks.category?.id, (t) => void saveEntry?.({ category: picks.category!.id!, level: step, label: t, prompt: t }))}
            {editing && picks[step] && <button type="button" className="ghost tg-select" onClick={() => choose(step, null)} title="Remove this pick">Remove</button>}
          </div>
        </div>
      )}
      {!step && stepIdx < 0 && Object.keys(picks).length > 0 && <div className="hint">All steps picked. Click a step above to change it.</div>}
      <div className="pp-mods" aria-label="Modifiers">
        {tree.modifiers.groups.map((g) => (
          <div key={g.id} className="pp-mod-row">
            <span className="hint pp-step-label">{g.label}</span>
            <div className="pp-chips">
              {g.options.filter(modFits).map((o) => { const on = (mods[g.id] ?? []).includes(o.id); const cf = conflictOf(o, g.id); return (
                <button key={o.id} type="button" aria-pressed={on} disabled={!!cf && !on} style={cf ? { opacity: 0.4 } : undefined} className={on ? 'ghost tg-select selected' : 'ghost tg-select'} title={cf ? `${o.prompt} (doesn't go with ${cf}${on ? '; left out of the prompt, click to remove' : ''})` : o.prompt} onClick={() => { touched.current = true; setMods((m) => { const cur = m[g.id] ?? []; const nx = on ? cur.filter((x) => x !== o.id) : g.exclusive ? [o.id] : [...cur, o.id]; return { ...m, [g.id]: nx }; }); }}>{o.label}</button>
              ); })}
              {modCustom[g.id] ? <button type="button" className="ghost tg-select selected" title="Click to remove" onClick={() => setModCustom((m) => { const n = { ...m }; delete n[g.id]; return n; })}>{modCustom[g.id]} {'\u00d7'}</button>
                : customRow(`mod:${g.id}`, (t) => { touched.current = true; setModCustom((m) => ({ ...m, [g.id]: t })); if (g.exclusive) setMods((m) => ({ ...m, [g.id]: [] })); setCustomFor(null); }, false)}
            </div>
          </div>
        ))}
      </div>
      {(sets.lua || sets.shapeGuide) && <div className="hint pp-muted">{sets.lua ? `Lua size ${sets.lua.widthM} x ${sets.lua.heightM} m, density ${sets.lua.density} (${sets.lua.category}, from ${sets.source})` : ''}{sets.shapeGuide ? `${sets.lua ? ' | ' : ''}shape guide ${sets.shapeGuide.replace(/_/g, ' ')}` : ''}</div>}
    </div>
  );
}
