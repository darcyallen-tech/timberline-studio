'use strict';
/**
 * Deterministic TF3 menu order for a model folder (Timberline 0.1.68).
 *
 *   folder  = <species>[_<age>]_<NN>     age in young | mature | oldgrowth
 *   slot    = species base (fixed table, tf3MenuOrders.json, generated from the Nov 16 2026 published packs)
 *             + age/variant offset:
 *               NN 1..3   oldgrowth 0-2, mature 3-5, young 6-8              (the published layout; westernlarch,
 *                         pacificsilverfir and pacificdogwood were published mature/oldgrowth/young: table "layouts")
 *               NN >= 4   pairs after the block: 9 + 6*g + {mature 0, oldgrowth 2, young 4} + w,
 *                         g = floor((NN-4)/2), w = (NN-4) % 2               (Nov 16 hand fix: lodgepole
 *                         mature_04 6249, mature_05 6250, oldgrowth_04 6251, oldgrowth_05 6252)
 *             species without an age (shrubs, ground assets): base + NN - 1
 *   unknown species: base = 9000 + 20 * (crc32(species) % 400), flagged so the user can add it to the table.
 *
 * The slot depends only on the folder name, never on which siblings are present. Collisions with an order another
 * model in the pack already uses are resolved by orderFor() in tf3PackFix.cjs (deterministic probe, warned).
 */
const path = require('node:path');
const fs = require('node:fs');

const EMPTY_TABLE = { bases: {}, layouts: {} };
const EMPTY_FAR = { farEnds: {}, ageFallback: {} };
const TABLE = { bases: {}, layouts: {} };
const FAR = { farEnds: {}, ageFallback: {} };

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** Load menu orders and LOD far ends. dir defaults to this folder (the public empty tables). */
function loadFixTables(dir) {
  const base = dir || __dirname;
  const menu = readJson(path.join(base, 'tf3MenuOrders.json'), EMPTY_TABLE);
  TABLE.bases = menu.bases && typeof menu.bases === 'object' ? menu.bases : {};
  TABLE.layouts = menu.layouts && typeof menu.layouts === 'object' ? menu.layouts : {};
  TABLE.generated = menu.generated;
  TABLE.source = menu.source;
  TABLE.models = menu.models || 0;
  const far = readJson(path.join(base, 'tf3LodFarEnds.json'), EMPTY_FAR);
  FAR.farEnds = far.farEnds && typeof far.farEnds === 'object' ? far.farEnds : {};
  FAR.ageFallback = far.ageFallback && typeof far.ageFallback === 'object' ? far.ageFallback : {};
  FAR.generated = far.generated;
  FAR.source = far.source;
  FAR.models = far.models || 0;
  FAR.rule = far.rule;
  return { TABLE, FAR };
}
loadFixTables(__dirname);
const DEFAULT_LAYOUT = ['oldgrowth', 'mature', 'young'];
const AGE_EXTRA = { mature: 0, oldgrowth: 2, young: 4 };

function crc32(s) {
  let c = -1;
  for (const b of Buffer.from(String(s), 'utf8')) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ -1) >>> 0;
}

/** Split a model folder into { species, age, n } (lowercase). n null when the folder has no trailing number. */
function parseModel(folder) {
  const f = String(folder).toLowerCase();
  const m = /^(.*?)_(\d+)$/.exec(f);
  const stem = m ? m[1] : f;
  const n = m ? Number(m[2]) : null;
  const a = /^(.*)_(young|mature|oldgrowth)$/.exec(stem);
  return a ? { species: a[1], age: a[2], n } : { species: stem, age: null, n };
}

function offsetFor(age, n, species = null) {
  if (!age) return n - 1;
  const layout = (species && TABLE.layouts && TABLE.layouts[species]) || DEFAULT_LAYOUT;
  if (n <= 3) return 3 * layout.indexOf(age) + n - 1;
  const g = Math.floor((n - 4) / 2), w = (n - 4) % 2;
  return 9 + 6 * g + AGE_EXTRA[age] + w;
}

/** { order, species, age, n, known } or null when the folder has no trailing number. */
function slotFor(folder) {
  const p = parseModel(folder);
  if (p.n == null || p.n < 1) return null;
  const known = Object.prototype.hasOwnProperty.call(TABLE.bases, p.species);
  const base = known ? TABLE.bases[p.species] : 9000 + 20 * (crc32(p.species) % 400);
  return { order: base + offsetFor(p.age, p.n, p.species), ...p, known };
}

/**
 * 0.1.69 LOD far-end table (tf3LodFarEnds.json, generated from the published packs by scripts/gen-lod-far-table.cjs):
 * species+age in the table -> that value (source 'table'); age known but not in the table -> ageFallback[age]
 * (median per age, source 'age fallback'); no age class -> null (preset caps only). Independent of siblings.
 * The public app starts with an empty table. loadFixTables() merges a content pack's copy.
 */
function farEndFor(folder) {
  const p = parseModel(folder);
  if (!p.age) return null;
  const t = FAR.farEnds && FAR.farEnds[p.species] && FAR.farEnds[p.species][p.age];
  if (Number.isFinite(t)) return { far: t, source: 'table', ...p };
  const f = FAR.ageFallback && FAR.ageFallback[p.age];
  return Number.isFinite(f) ? { far: f, source: 'age fallback', ...p } : null;
}

module.exports = { slotFor, parseModel, offsetFor, crc32, TABLE, farEndFor, FAR, loadFixTables };
