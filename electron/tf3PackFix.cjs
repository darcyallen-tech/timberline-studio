'use strict';
/**
 * Fix pack: re-applies the hand fixes from the Nov 16 2026 PNW optimisation (Step 1 + Step 3) to models
 * that came out of a fresh Model Editor import, so a rebuild from Timberline exports does not undo them.
 *
 *  1. names      lowercase folder / file names, Model Editor ".001" dots in mesh names -> "_001",
 *                and every .mdl / .mtl reference rewritten to match   (step3_fix_lodgepoles.ps1)
 *  2. twosided   two_sided block + cutout = true on foliage materials  (apply_twosided.py, Nov 16 12:23)
 *                conifer leaf + clump: flipNormal = false; broadleaf tree leaf + clump: flipNormal = true;
 *                shrubs and bushes: left alone (that is how the published packs are)
 *  3. categories empty "metadata = { }" filled from a sibling model of the same species and age
 *                (name and menu order updated)                          (step3_fix_lodgepoles.ps1)
 *                0.1.67: order = species block max + 1 (else pack max + 1), skipping any order already used
 *                in the pack, so it works without every sibling present
 *  4. lod        Preset A distances, never increased                      (step1 s2_lod.py)
 *                0.1.74 (LOD fix A): tree floors 80 m (LOD0 end) / 300 m (LOD1 end), was 40 / 150; giants unchanged
 *                (160 / 500 / 5000). A fresh tree whose Model Editor distance sits under a floor is raised to it.
 *                visibleFrom clamp: any model (finished too) with visibleFrom >= visibleTo on a LOD gets
 *                visibleFrom = the previous LOD's visibleTo (0 on LOD0), so a LOD can never be invisible.
 *                lodFloor (opt-in): finished conifer / broadleaf trees under 80 / 300 m are raised to the floors.
 *                0.1.66: rounded like the Nov 16 hand fix (0.1 m; far end = the finished sibling's, floored
 *                to 100 m), and ONLY on fresh Model Editor imports (metadata = { }). Finished / published models
 *                keep their distances, so a second run plans nothing.
 *  5. revision   optional +1 in mod.json
 *  6. mips       0.1.72: alpha-coverage mips on broadleaf-tree leaf / clump albedo DDS (coverageMips.cjs). Model
 *                Editor box-filters the mips, so a cut-out leaf atlas thins out at distance (patchy crowns). Only
 *                on fresh imports, only when a mip that matters (1-5) keeps < 90% of the full-size cut-out
 *                coverage; level 0 and the header are left byte-identical, so a second run plans nothing.
 *
 * Fresh vs finished: a model whose .mdl still has the empty "metadata = { }" Model Editor writes is a fresh
 * import. Finished models only get the fixes that are plainly wrong (uppercase names, missing two-sided);
 * cosmetic ".001" mesh renames, menu order and LOD distances are left alone on them.
 *
 * apply() needs opts.confirm === true and refuses to run unless the process list can be read AND shows no
 * Transport Fever / Model Editor (fails closed when the list can't be read). The CLI needs --apply --confirm.
 *
 * plan() is read-only. apply() refuses to run without a backup folder, copies every model folder it will
 * touch (plus mod.json) there first and verifies the copies by SHA-256 before changing anything.
 * No Electron imports, so main.cjs and a plain node test can use it.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { detectPacks } = require('./scanPack.cjs');
const menuOrder = require('./tf3MenuOrder.cjs');
const coverageMips = require('./coverageMips.cjs');
const speciesCategory = require('./speciesCategory.cjs');

const CONIFER_PREFIXES = ['douglasfir', 'westernredcedar', 'westernhemlock', 'mountainhemlock', 'sitkaspruce', 'engelmannspruce', 'whitespruce', 'blackspruce',
  'lodgepolepine', 'ponderosapine', 'shorepine', 'westernwhitepine', 'whitebarkpine', 'grandfir', 'subalpinefir', 'pacificsilverfir', 'noblefir',
  'westernlarch', 'alpinelarch', 'yellowcedar', 'pacificyew', 'rockymountainjuniper', 'westernjuniper', 'pnw_snag'];
/** Same list as step1 s2_lod.py TREE_BROADLEAF (broadleaf trees; everything else in the broadleaf pack is a shrub). */
const BROADLEAF_TREE_PREFIXES = ['bigleafmaple_', 'blackcottonwood_', 'pacificdogwood_', 'pacificmadrone_', 'paperbirch_', 'redalder_',
  'tremblingaspen_', 'garryoak_', 'vinemaple_mature', 'vinemaple_oldgrowth', 'vinemaple_young'];

const { execFileSync } = require('node:child_process');

/** { ok, running, error }. ok:false when the process list can't be read: callers must treat that as "blocked". */
function gameGuard() {
  try {
    const out = process.platform === 'win32'
      ? execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', timeout: 20000 })
      : execFileSync('ps', ['-A', '-o', 'comm='], { encoding: 'utf8', timeout: 20000 });
    if (!out || out.trim().split(/\r?\n/).length < 3) return { ok: false, running: null, error: 'process list came back empty' };
    const hit = /TransportFever|ModelEditor|model_editor/i.exec(out);
    return { ok: true, running: hit ? hit[0] : null };
  } catch (err) {
    return { ok: false, running: null, error: `could not read the process list (${String((err && err.message) || err).split('\n')[0]})` };
  }
}
function guardError() {
  const g = (module.exports.gameGuard || gameGuard)();
  if (!g.ok) return `Blocked: ${g.error}. Fix pack only writes when it can confirm Transport Fever 3 and the Model Editor are closed.`;
  if (g.running) return `Blocked: ${g.running} is running. Close Transport Fever 3 and the Model Editor and try again.`;
  return null;
}

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const fmtn = (v) => String(Number(v.toFixed(3)));
/** Nov 16 hand fix rounding: LOD distances to 0.1 m (74.325 -> 74.3), far end floored to 100 m (2011.27 -> 2000). */
const r1 = (v) => Math.round(v * 10) / 10;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function listDir(d) {
  try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; }
}
function walkFiles(root, out = []) {
  for (const e of listDir(root)) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) walkFiles(p, out); else if (e.isFile()) out.push(p);
  }
  return out;
}
const eol = (t) => (t.includes('\r\n') ? '\r\n' : '\n');
const toPosix = (p) => p.split(path.sep).join('/');

function classifyByPrefix(packName, folderLower) {
  const pk = String(packName || '').toLowerCase();
  const folder = String(folderLower || '').toLowerCase();
  if (pk.includes('conifer')) return 'conifer';
  if (BROADLEAF_TREE_PREFIXES.some((p) => folder.startsWith(p))) return 'broadleaf_tree';
  if (pk.includes('broadleaf') || pk.includes('shrub')) return 'shrub';
  if (CONIFER_PREFIXES.some((p) => folder.startsWith(p))) return 'conifer';
  return 'ground';
}

function speciesPrefixHit(folderLower) {
  const folder = String(folderLower || '').toLowerCase();
  return BROADLEAF_TREE_PREFIXES.some((p) => folder.startsWith(p)) || CONIFER_PREFIXES.some((p) => folder.startsWith(p));
}

function tablesAreEmpty() {
  const meta = metaTable();
  const bases = (menuOrder.TABLE && menuOrder.TABLE.bases) || {};
  return Object.keys(meta).length === 0 && Object.keys(bases).length === 0;
}

function speciesListed(key) {
  if (!key) return false;
  const meta = metaTable();
  const bases = (menuOrder.TABLE && menuOrder.TABLE.bases) || {};
  return !!(meta[key] || bases[key]);
}

/**
 * 'conifer' | 'broadleaf_tree' | 'palm' | 'shrub' | 'ground'.
 * Prefix lists and a mod name still win when they match a published table entry.
 * Empty public tables, and folders those tables do not name, use the built-in species map
 * (fan palm and every built-in tree and shrub). A palm is not ground.
 */
function classifyModel(packName, folderLower) {
  const folder = String(folderLower || '').toLowerCase();
  const legacy = classifyByPrefix(packName, folder);
  const key = speciesCategory.speciesKey(folder);
  const builtin = speciesCategory.categoryForSpecies(folder);
  if (!builtin) return legacy;
  if (!tablesAreEmpty() && speciesListed(key)) return legacy;
  if (speciesPrefixHit(folder) && legacy !== 'ground') return legacy;
  return builtin;
}

function newName(name, isMesh) {
  let n = name.toLowerCase();
  if (isMesh) {
    const m = /^(.*)\.msh(\.blob)?$/.exec(n);
    if (m) n = m[1].replace(/\./g, '_') + '.msh' + (m[2] || '');
  }
  return n;
}

/** Two-sided block in the exact layout Model Editor / apply_twosided.py use. */
function twoSidedBlock(flip, nl) {
  return ['\t\t\ttwo_sided = { ', '\t\t\t\tfragmentProperties = {', '\t\t\t\t\t{ ', `\t\t\t\t\t\tflipNormal = ${flip ? 'true' : 'false'},`,
    '\t\t\t\t\t\ttwoSided = true,', '\t\t\t\t\t},', '\t\t\t\t},', '\t\t\t},', ''].join(nl);
}

function fixMaterialText(t, flip) {
  const changes = [];
  let out = t;
  if (/cutout = false/.test(out)) { out = out.replace(/cutout = false/g, 'cutout = true'); changes.push('cutout = true'); }
  if (!/two_sided/.test(out)) {
    const nl = eol(out);
    const re = /(\t\t\},\r?\n\t\ttype = "PHYS_TRANSPARENT_NRML_MAP",)/;
    if (re.test(out)) { out = out.replace(re, twoSidedBlock(flip, nl) + '$1'); changes.push(`two_sided (flipNormal = ${flip})`); }
    else changes.push('!two_sided anchor not found (not PHYS_TRANSPARENT_NRML_MAP?)');
  }
  return { text: out, changes };
}

/** Lua-ish parse of the 3 lods' visibleFrom/visibleTo and bbMax z. */
function readLods(t) {
  const from = [...t.matchAll(/visibleFrom = ([-\d.e+]+),/g)].map((m) => Number(m[1]));
  const to = [...t.matchAll(/visibleTo = ([-\d.e+]+),/g)].map((m) => Number(m[1]));
  const bb = /bbMax = \{\s*([-\d.e+]+),\s*([-\d.e+]+),\s*([-\d.e+]+)/.exec(t);
  return { from, to, h: bb ? Number(bb[3]) : null };
}

/** Preset A (step1 s2_lod.py). Returns new [to0,to1,to2] or null when not applicable. */
const TREE_FLOOR = [80, 300];   // 0.1.74 LOD fix A (was 40 / 150); caps stay 160 / 500 / 5000 (giants unchanged)
function isTreeCls(cls, folderLower) { return cls === 'conifer' || cls === 'broadleaf_tree' || cls === 'palm' || String(folderLower || '').startsWith('pnw_snag'); }
function presetA(cls, folderLower, to, h, halveGround = false) {
  if (to.length !== 3 || h == null) return null;
  let n;
  const tree = isTreeCls(cls, folderLower);
  if (tree) n = [Math.min(to[0], clamp(2.5 * h, TREE_FLOOR[0], 160)), Math.min(to[1], clamp(8 * h, TREE_FLOOR[1], 500)), Math.min(to[2], 5000)];
  else if (cls === 'shrub') n = [to[0], to[1], Math.min(to[2], 400)];
  else {
    const big = /massive|big|large/.test(folderLower) || /^beaver(dam|lodge)/.test(folderLower);
    // Ground assets: the last-LOD cap is safe to repeat. Halving LOD0/LOD1 is not (it can't tell whether a model
    // was already halved), so it only runs when asked for, on a fresh Model Editor import.
    n = [halveGround ? to[0] / 2 : to[0], halveGround ? to[1] / 2 : to[1], Math.min(to[2], big ? 800 : 400)];
  }
  // Unchanged values stay byte-for-byte; changed ones are rounded to 0.1 m like the Nov 16 hand fix (never up past the old value).
  n = n.map((v, i) => (Math.abs(v - to[i]) < 1e-9 ? to[i] : Math.min(to[i], r1(v))));
  if (tree) n = [Math.max(n[0], TREE_FLOOR[0]), Math.max(n[1], TREE_FLOOR[1]), n[2]];   // 0.1.74: floors win over "never increased"
  if (!(n[0] < n[1] && n[1] < n[2])) return null;
  return n;
}

/** 0.1.74 opt-in: a finished tree's LOD0/LOD1 ends raised to the floors (never lowered; far end kept). null = nothing to do. */
function lodFloor(cls, folderLower, to) {
  if (!isTreeCls(cls, folderLower) || to.length !== 3) return null;
  const n = [Math.max(to[0], TREE_FLOOR[0]), Math.max(to[1], TREE_FLOOR[1]), to[2]];
  if (n.every((v, i) => v === to[i]) || !(n[0] < n[1] && n[1] < n[2])) return null;
  return n;
}

/** 0.1.74 visibleFrom clamp: [from0..2] with every visibleFrom < its visibleTo, or null when already valid. */
function clampFrom(from, to) {
  if (from.length !== 3 || to.length !== 3) return null;
  if (from.every((f, i) => f < to[i])) return null;
  return from.map((f, i) => (f < to[i] ? f : (i === 0 ? 0 : Math.min(to[i - 1], r1(to[i] * 0.9)))));
}

function applyLods(t, to, n, frmOverride = null) {
  const frm = frmOverride || [0, n[0], n[1]];
  let i = 0, j = 0;
  let out = t.replace(/visibleFrom = [-\d.e+]+,/g, (m) => (i < 3 ? `visibleFrom = ${fmtn(frm[i++])},` : m));
  out = out.replace(/visibleTo = [-\d.e+]+,/g, (m) => (j < 3 ? `visibleTo = ${fmtn(n[j++])},` : m));
  return out;
}

function trailingNumber(s) {
  const m = /_(\d+)$/.exec(s);
  return m ? Number(m[1]) : null;
}

/** Find metadata to copy for an uncategorised model: a sibling with the same "<species>_<age>_" stem. */
function findMetadataSource(models, folderLower) {
  const stem = folderLower.replace(/_\d+$/, '_');
  const sibs = models.filter((m) => m.lower !== folderLower && m.lower.startsWith(stem) && m.hasCategories);
  sibs.sort((a, b) => (trailingNumber(a.lower) || 0) - (trailingNumber(b.lower) || 0));
  return sibs[0] || null;
}

/** Size category Model Editor/PNW uses per age class (Nov 16 packs: oldgrowth large, mature medium, young small). */
const AGE_SIZE = { young: 'small', mature: 'medium', oldgrowth: 'large' };

/**
 * 0.1.68 fallback when no same-age sibling exists: a finished model of the same species, any age (name and size
 * category are adjusted to the new model's age when they follow the usual pattern). Deterministic: oldgrowth,
 * mature, young, then lowest number.
 */
function findSpeciesSource(models, folderLower) {
  const me = menuOrder.parseModel(folderLower);
  if (!me.age) return null;
  const rank = { oldgrowth: 0, mature: 1, young: 2 };
  const sibs = models
    .filter((m) => m.lower !== folderLower && m.hasCategories)
    .map((m) => ({ m, p: menuOrder.parseModel(m.lower) }))
    .filter((x) => x.p.species === me.species && x.p.age);
  sibs.sort((a, b) => rank[a.p.age] - rank[b.p.age] || (a.p.n || 0) - (b.p.n || 0));
  return sibs[0] ? Object.assign(Object.create(null), sibs[0].m, { srcAge: sibs[0].p.age, newAge: me.age }) : null;
}

/**
 * 0.1.70 fallback when the pack holds no finished model of the species at all: the published metadata block for the
 * species from tf3MetadataTemplates.json (scripts/gen-metadata-table.cjs; oldgrowth, mature, young, lowest number),
 * adjusted to the new model's number/age like an in-pack source. Deterministic; a second Fix pack plans 0 changes.
 */
let META_TABLE = null;
function loadMetadataTable(file) {
  const src = file || path.join(__dirname, 'tf3MetadataTemplates.json');
  try { META_TABLE = JSON.parse(fs.readFileSync(src, 'utf8')).species || {}; } catch { META_TABLE = {}; }
  return META_TABLE;
}
function metaTable() {
  if (!META_TABLE) loadMetadataTable();
  return META_TABLE;
}
function findTableSource(folderLower) {
  const me = menuOrder.parseModel(folderLower);
  const row = metaTable()[me.species];
  if (!row || !row.metadata) return null;
  return { folder: `published ${row.folder}`, text: row.metadata + 'version = 2', table: true,
    srcAge: row.age || null, newAge: me.age || null };
}

function metadataBlock(t) {
  const i = t.indexOf('metadata = {');
  if (i < 0) return null;
  const j = t.indexOf('version = 2', i);
  return j < 0 ? null : t.slice(i, j);
}

/**
 * Read-only plan for one pack. Returns { pack, models:[{folder, actions:[...], ...}], packActions, warnings }.
 */
function planPack(pack, opts = {}) {
  const fixes = { names: true, twosided: true, categories: true, lod: true, lodGroundHalve: false, lodFloor: false, revision: false, mips: true, ...(opts.fixes || {}) };
  const content = pack.content;
  const models = [];
  for (const e of listDir(content)) {
    if (!e.isDirectory()) continue;
    const dir = path.join(content, e.name);
    const mdls = listDir(dir).filter((x) => x.isFile() && /\.mdl$/i.test(x.name));
    if (!mdls.length) continue;
    const mdlPath = path.join(dir, mdls[0].name);
    const text = fs.readFileSync(mdlPath, 'utf8');
    const meta = metadataBlock(text);
    const hasCategories = !!meta && /categoryList\s*=\s*\{\s*categories\s*=\s*\{[^}]*"/.test(meta);
    const order = meta ? Number((/order = (\d+)/.exec(meta) || [])[1]) : NaN;
    models.push({ folder: e.name, lower: e.name.toLowerCase(), dir, mdlPath, text, hasCategories, emptyMeta: /metadata\s*=\s*\{\s*\},?/.test(text), order: Number.isFinite(order) ? order : null });
  }
  models.sort((a, b) => (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0));   // deterministic order of planning
  let maxOrder = Math.max(0, ...models.map((m) => m.order || 0));
  /** Menu orders already taken in this pack -> folder (a new order never collides with another model's). */
  const usedOrders = new Map();
  for (const m of models) if (m.order != null && !usedOrders.has(m.order)) usedOrders.set(m.order, m.lower);
  /**
   * 0.1.68 deterministic menu order: the folder's fixed slot (tf3MenuOrder.cjs: species base + age/variant offset), which
   * doesn't depend on which siblings are present. On a collision with another model the slot is probed upward by 1
   * (same pack content -> same result) and a warning names both. Folders without a trailing number: pack max + 1.
   */
  const orderFor = (m) => {
    const slot = menuOrder.slotFor(m.lower);
    let ord = slot ? slot.order : maxOrder + 1;
    if (slot && !slot.known) warnings.push(`${m.folder}: species "${slot.species}" is not in tf3MenuOrders.json; menu order ${ord} from the fallback range (add the species to the table to place it)`);
    const first = ord;
    while (usedOrders.has(ord) && usedOrders.get(ord) !== m.lower) ord++;
    if (ord !== first) warnings.push(`${m.folder}: menu order ${first} is taken by ${usedOrders.get(first)}; using ${ord}`);
    usedOrders.set(ord, m.lower);
    if (ord > maxOrder) maxOrder = ord;
    return ord;
  };
  let finishedLodSkipped = 0;
  const out = [];
  const warnings = [];
  for (const m of models) {
    const actions = [];
    const cls = classifyModel(pack.name, m.lower);
    // 1 names
    const renames = [];
    const fresh = m.emptyMeta;   // fresh Model Editor import (see header)
    if (fixes.names) {
      if (m.folder !== m.lower) renames.push([m.dir, path.join(path.dirname(m.dir), m.lower)]);
      for (const f of walkFiles(m.dir)) {
        const base = path.basename(f);
        const nb = fresh ? newName(base, /\.msh(\.blob)?$/i.test(base)) : base.toLowerCase();
        if (nb !== base) renames.push([f, path.join(path.dirname(f), nb)]);
      }
      for (const e of listDir(m.dir)) if (e.isDirectory()) for (const d of [path.join(m.dir, e.name), ...listDir(path.join(m.dir, e.name)).filter((x) => x.isDirectory()).map((x) => path.join(m.dir, e.name, x.name))]) {
        const b = path.basename(d);
        if (b !== b.toLowerCase()) renames.push([d, path.join(path.dirname(d), b.toLowerCase())]);
      }
      if (renames.length) actions.push({ fix: 'names', what: `${renames.length} rename(s) to lowercase / no dots`, detail: renames.slice(0, 6).map(([a, b]) => `${path.basename(a)} -> ${path.basename(b)}`) });
    }
    // 2 two-sided foliage materials
    const mtlEdits = [];
    if (fixes.twosided && (cls === 'conifer' || cls === 'broadleaf_tree' || cls === 'palm')) {
      for (const f of walkFiles(m.dir).filter((x) => /_(leaf|clump)\.mtl$/i.test(x))) {
        const t = fs.readFileSync(f, 'utf8');
        const r = fixMaterialText(t, cls === 'broadleaf_tree' || cls === 'palm');
        if (r.changes.length) {
          if (r.changes.some((c) => c.startsWith('!'))) warnings.push(`${m.folder}/${path.basename(f)}: ${r.changes.join(', ')}`);
          else { mtlEdits.push(f); actions.push({ fix: 'twosided', what: `${path.basename(f)}: ${r.changes.join(', ')}` }); }
        }
      }
    }
    // 3 categories / empty menu entry
    let metaFrom = null;
    if (fixes.categories && (m.emptyMeta || !m.hasCategories)) {
      if (!m.emptyMeta) warnings.push(`${m.folder}: no categories but metadata is not empty, edit by hand`);
      else {
        // An empty "metadata = { }" is always a fix item (0.1.68), even when nothing can be copied automatically.
        const same = findMetadataSource(models, m.lower);
        const src = same || findSpeciesSource(models, m.lower) || findTableSource(m.lower);
        const ord = orderFor(m);
        if (!src) {
          actions.push({ fix: 'categories', manual: true, order: ord, what: `empty menu entry (metadata = { }) and no finished model of this species in the pack or in the published table (tf3MetadataTemplates.json): fill it in by hand (menu order ${ord})` });
        } else {
          metaFrom = src;
          const ageNote = !same && src.srcAge && src.newAge && src.srcAge !== src.newAge ? ` (other age: ${src.srcAge} -> ${src.newAge}, name and size adjusted)` : '';
          actions.push({ fix: 'categories', order: ord, what: `copy categories from ${src.folder}${src.table ? ' (no finished sibling in this pack; published table)' : ''}${ageNote}, menu order ${ord}` });
        }
      }
    }
    // 4 LOD
    let lodNew = null; let fromNew = null;
    if (fixes.lod && !fresh) {
      const l = readLods(m.text);
      const fl = fixes.lodFloor ? lodFloor(cls, m.lower, l.to) : null;
      if (fl) { lodNew = fl; actions.push({ fix: 'lod', what: `LOD floors: ${l.to.map(fmtn).join(' / ')} -> ${fl.map(fmtn).join(' / ')} m (finished ${cls}, raised to ${TREE_FLOOR.join(' / ')} m)` }); }
      else {
        fromNew = clampFrom(l.from, l.to);
        if (fromNew) actions.push({ fix: 'lod', what: `visibleFrom clamp: ${l.from.map(fmtn).join(' / ')} -> ${fromNew.map(fmtn).join(' / ')} (visibleTo ${l.to.map(fmtn).join(' / ')})` });
        else finishedLodSkipped++;
      }
    }
    if (fixes.lod && fresh) {
      const l = readLods(m.text);
      lodNew = presetA(cls, m.lower, l.to, l.h, fixes.lodGroundHalve);
      // Far-view (impostor) end (0.1.69): from the fixed per-species/age table built from the published packs
      // (tf3LodFarEnds.json: floor100 of the lowest-numbered published model, the Nov 16 hand-fix rule -> lodgepole
      // 2000 m mature, 2700 m old growth), else the per-age fallback. Never depends on which siblings are present.
      let farNote = '';
      if (lodNew && (cls === 'conifer' || cls === 'broadleaf_tree' || cls === 'palm')) {
        const fe = menuOrder.farEndFor(m.lower);
        if (fe && fe.far > lodNew[1] && fe.far < lodNew[2]) {
          lodNew[2] = fe.far;
          farNote = fe.source === 'table' ? `, far end ${fe.far} m from the ${fe.species} ${fe.age} table` : `, far end ${fe.far} m (${fe.age} fallback; ${fe.species} not in the table)`;
        }
      }
      if (lodNew && lodNew.some((v, i) => Math.abs(v - l.to[i]) > 1e-6)) actions.push({ fix: 'lod', what: `LOD to ${l.to.map(fmtn).join(' / ')} -> ${lodNew.map(fmtn).join(' / ')} m (height ${fmtn(l.h)} m, ${cls}${farNote})` });
      else lodNew = null;
    }
    // 6 mips (0.1.72): coverage-preserving alpha mips on foliage albedo, fresh broadleaf-tree imports only
    const mipFiles = [];
    if (fixes.mips && fresh && (cls === 'broadleaf_tree' || cls === 'palm')) {
      for (const f of walkFiles(m.dir).filter((x) => /_(leaf|clump)_alb\.dds$/i.test(x))) {
        let an = null;
        try { an = coverageMips.analyze(fs.readFileSync(f)); } catch { an = null; }
        if (!an || !an.ok || !coverageMips.needsFix(an)) continue;
        mipFiles.push(f);
        actions.push({ fix: 'mips', what: `${path.basename(f)}: alpha-coverage mips (mips 1-5 keep ${an.kept.slice(1, 6).map((k) => Math.round(k * 100)).join('/')}% of the full-size cut-out coverage, fixed to ~100%)` });
      }
    }
    if (actions.length) out.push({ folder: m.folder, cls, actions, _m: m, _renames: renames, _mtl: mtlEdits, _metaFrom: metaFrom, _lod: lodNew, _from: fromNew, _mips: mipFiles });
  }
  const packActions = [];
  if (fixes.revision && !pack.loose) packActions.push({ fix: 'revision', what: 'mod.json revision +1' });
  return { pack: pack.name, dir: pack.dir, loose: pack.loose, models: out, packActions, warnings, finishedLodSkipped };
}

function plan(folder, opts = {}) {
  const packs = detectPacks(folder, opts.packs);
  const plans = packs.map((p) => planPack(p, opts));
  const strip = (pl) => ({ ...pl, models: pl.models.map(({ folder: f, cls, actions }) => ({ folder: f, cls, actions })) });
  return { ok: true, folder, plans: plans.map(strip), total: plans.reduce((a, p) => a + p.models.length + p.packActions.length, 0), _plans: plans };
}

/** Rewrite every quoted reference in a .mdl/.mtl whose target was renamed. */
function rewriteRefs(text, fileDirOld, fileDirNew, content, renameMap) {
  return text.replace(/"([^"\n]+\.(?:mtl|msh|dds|tga|png))"/gi, (whole, ref) => {
    if (ref.includes('::/')) return whole;
    const abs = ref.startsWith('/') ? path.join(content, ...ref.slice(1).split('/')) : path.join(fileDirOld, ...ref.split('/'));
    const target = renameMap.get(path.resolve(abs).toLowerCase());
    if (!target) return whole;
    const nr = ref.startsWith('/') ? '/' + toPosix(path.relative(content, target)) : toPosix(path.relative(fileDirNew, target));
    return `"${nr}"`;
  });
}

function apply(folder, opts = {}) {
  const { backupDir } = opts;
  if (opts.confirm !== true) return { ok: false, error: 'Not confirmed (apply needs confirm: true / --confirm)' };
  const ge = guardError();
  if (ge) return { ok: false, error: ge };
  if (!backupDir) return { ok: false, error: 'A backup folder is required' };
  const p = plan(folder, opts);
  const log = [];
  for (const pl of p._plans) {
    if (!pl.models.length && !pl.packActions.length) continue;
    const content = pl.models[0] ? path.dirname(pl.models[0]._m.dir) : pl.dir;
    const bk = path.join(backupDir, pl.pack);
    // backup + verify
    const man = [];
    const toCopy = pl.models.map((m) => m._m.dir);
    for (const d of toCopy) {
      for (const f of walkFiles(d)) {
        const rel = path.relative(pl.dir, f);
        const dst = path.join(bk, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(f, dst);
        const h = sha(f);
        if (sha(dst) !== h) return { ok: false, error: `Backup verify failed: ${rel}` };
        man.push(`${h}  ${rel}`);
      }
    }
    const modJson = path.join(pl.dir, 'mod.json');
    if (!pl.loose && fs.existsSync(modJson)) { fs.mkdirSync(bk, { recursive: true }); fs.copyFileSync(modJson, path.join(bk, 'mod.json')); man.push(`${sha(modJson)}  mod.json`); }
    fs.mkdirSync(bk, { recursive: true });
    fs.writeFileSync(path.join(bk, 'SHA256SUMS.txt'), man.join('\n') + '\n', 'utf8');
    log.push(`backup ${bk} (${man.length} files verified)`);

    for (const m of pl.models) {
      const mm = m._m;
      // map old abs -> new abs (files only, computed with the folder rename applied)
      const newDir = path.join(path.dirname(mm.dir), mm.lower);
      const renameMap = new Map();
      for (const f of walkFiles(mm.dir)) {
        const rel = path.relative(mm.dir, f).split(path.sep);
        const nrel = rel.map((seg, i) => (i === rel.length - 1 ? newName(seg, /\.msh(\.blob)?$/i.test(seg)) : seg.toLowerCase()));
        renameMap.set(path.resolve(f).toLowerCase(), path.join(newDir, ...nrel));
      }
      // text edits first (in place, old names), then renames
      const texts = walkFiles(mm.dir).filter((f) => /\.(mdl|mtl)$/i.test(f));
      for (const f of texts) {
        let t = fs.readFileSync(f, 'utf8');
        const before = t;
        const isMdl = /\.mdl$/i.test(f);
        const dirNew = path.dirname(renameMap.get(path.resolve(f).toLowerCase()) || f);
        if (m._renames.length) t = rewriteRefs(t, path.dirname(f), dirNew, content, renameMap);
        if (!isMdl && m._mtl.some((x) => path.resolve(x) === path.resolve(f))) t = fixMaterialText(t, m.cls === 'broadleaf_tree').text;
        if (isMdl && m._metaFrom) {
          let meta = metadataBlock(m._metaFrom.text); if (/\r\n/.test(t) && !/\r\n/.test(meta)) meta = meta.replace(/\n/g, '\r\n');   // 0.1.70: table blocks are LF
          const num = trailingNumber(mm.lower);
          if (num != null) meta = meta.replace(/name = _\("([^"]*?)\s*\d+"\)/, (x, base) => `name = _("${base} ${num}")`);
          if (m._metaFrom.srcAge && m._metaFrom.newAge && m._metaFrom.srcAge !== m._metaFrom.newAge) {
            const { srcAge, newAge } = m._metaFrom;
            meta = meta.replace(/name = _\("([^"]*?)\b(young|mature|oldgrowth)\b(\s+\d+)"\)/, (x, pre, age, n) => (age === srcAge ? `name = _("${pre}${newAge}${n}")` : x));
            meta = meta.replace(new RegExp(`"${AGE_SIZE[srcAge]}"`), `"${AGE_SIZE[newAge]}"`);
          }
          const ord = m.actions.find((a) => a.fix === 'categories').order;
          meta = meta.replace(/order = \d+/, `order = ${ord}`);
          t = t.replace(/metadata\s*=\s*\{\s*\},\s*/, meta);
        }
        if (isMdl && m._lod) t = applyLods(t, readLods(t).to, m._lod);
        else if (isMdl && m._from) { const l = readLods(t); t = applyLods(t, l.to, l.to, m._from); }
        if (t !== before) { fs.writeFileSync(f, t, 'utf8'); log.push(`edit ${path.relative(pl.dir, f)}`); }
      }
      // mips (0.1.72): rewrite mip levels 1+ in place (old names, before renames; level 0 + header unchanged)
      for (const f of m._mips || []) {
        const r = coverageMips.fixDds(fs.readFileSync(f));
        if (!r.changed) continue;
        fs.writeFileSync(f, r.buf);
        log.push(`mips ${path.relative(pl.dir, f)}: cut-out coverage by mip ${r.after.coverage.slice(0, 6).join('/')}% (was ${r.before.coverage.slice(0, 6).join('/')}%)`);
      }
      // renames: files deepest first, then dirs, via temp names (Windows is case-insensitive)
      const fileRen = m._renames.filter(([a]) => fs.existsSync(a) && fs.statSync(a).isFile());
      for (const [a, b] of fileRen) { const tmp = a + '.tl_rn'; fs.renameSync(a, tmp); fs.renameSync(tmp, b); }
      const dirRen = m._renames.filter(([a]) => fs.existsSync(a) && fs.statSync(a).isDirectory()).sort((x, y) => y[0].length - x[0].length);
      for (const [a, b] of dirRen) { const tmp = a + '.tl_rn'; fs.renameSync(a, tmp); fs.renameSync(tmp, b); }
      if (fileRen.length || dirRen.length) log.push(`renamed ${fileRen.length} file(s), ${dirRen.length} folder(s) in ${mm.lower}`);
    }
    if (pl.packActions.some((a) => a.fix === 'revision')) {
      const raw = fs.readFileSync(modJson);
      const bom = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
      let t = raw.toString('utf8').replace(/^\uFEFF/, '');
      let nv = null;
      t = t.replace(/("revision"\s*:\s*)(\d+)/, (x, a, n) => { nv = Number(n) + 1; return a + nv; });
      fs.writeFileSync(modJson, (bom ? '\uFEFF' : '') + t, 'utf8');
      log.push(`mod.json revision -> ${nv}`);
    }
  }
  return { ok: true, log, plans: p.plans };
}

module.exports = { plan, apply, classifyModel, presetA, lodFloor, clampFrom, TREE_FLOOR, fixMaterialText, newName, gameGuard, guardError, BROADLEAF_TREE_PREFIXES, CONIFER_PREFIXES, loadMetadataTable };

if (require.main === module) {
  const a = process.argv.slice(2);
  const folder = a.find((x) => !x.startsWith('--'));
  const opts = { fixes: { revision: a.includes('--revision'), lodGroundHalve: a.includes('--halve-ground'), lodFloor: a.includes('--lod-floor') } };
  if (a.includes('--apply')) {
    const bi = a.indexOf('--backup');
    if (!a.includes('--confirm')) { console.error('Refusing: --apply needs --confirm (and --backup DIR). Run without --apply first to see the plan.'); process.exit(2); }
    const r = apply(folder, { ...opts, confirm: true, backupDir: bi >= 0 ? a[bi + 1] : null });
    console.log(JSON.stringify(r.ok ? r.log : r, null, 1));
    process.exit(r.ok ? 0 : 1);
  }
  const r = plan(folder, opts);
  for (const pl of r.plans) {
    console.log(`\n== ${pl.pack}${pl.loose ? ' (loose)' : ''}: ${pl.models.length} model(s) to fix`);
    for (const m of pl.models.slice(0, Number(process.env.FIX_SHOW || 12))) { console.log(`  ${m.folder} [${m.cls}]`); for (const x of m.actions) console.log(`     ${x.fix}${x.manual ? " (manual)" : ""}: ${x.what}`); }
    for (const w of pl.warnings.slice(0, 10)) console.log(`  WARN ${w}`);
    const c = {}; for (const m of pl.models) for (const x of m.actions) c[x.fix] = (c[x.fix] || 0) + 1;
    console.log('  totals', JSON.stringify(c), pl.finishedLodSkipped ? `(LOD left alone on ${pl.finishedLodSkipped} finished model(s))` : '');
  }
}
