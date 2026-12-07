// Generates electron/tf3LodFarEnds.json (LOD far-end distance per species/age) from published TF3 packs. Read-only on the packs.
//   node scripts/gen-lod-far-table.cjs <staging_area> [out.json]
// Per species/age: the far end (last visibleTo) of the lowest-numbered published model, floored to 100 m -- the rule the
// Nov 16 lodgepole hand fix used (mature_01 2011.27 -> 2000, oldgrowth_01 -> 2700). Fallback for an age not in the table:
// the median of that age over all species (ageFallback). Species without an age class: no table cap (preset only).
'use strict';
const fs = require('node:fs'), path = require('node:path');
const PACKS = ['pnw_conifers_interior', 'pnw_conifers_coastal', 'pnw_broadleaf_shrubs', 'pnw_ground_assets'];
const parse = (f) => { f = f.toLowerCase(); const m = /^(.*?)_(\d+)$/.exec(f); const stem = m ? m[1] : f; const a = /^(.*)_(young|mature|oldgrowth)$/.exec(stem); return a ? { species: a[1], age: a[2], n: m ? +m[2] : null } : { species: stem, age: null, n: m ? +m[2] : null }; };
const floor100 = (v) => Math.floor(v / 100) * 100;
const root = process.argv[2];
const rows = [];
for (const p of PACKS) {
  const content = path.join(root, p, 'content');
  if (!fs.existsSync(content)) continue;
  for (const d of fs.readdirSync(content, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const mdl = fs.readdirSync(path.join(content, d.name)).find((x) => /\.mdl$/i.test(x));
    if (!mdl) continue;
    const t = fs.readFileSync(path.join(content, d.name, mdl), 'utf8');
    const to = [...t.matchAll(/visibleTo = ([-\d.e+]+),/g)].map((m) => Number(m[1]));
    const q = parse(d.name);
    if (!q.age || q.n == null || to.length !== 3) continue;
    rows.push({ pack: p, folder: d.name, far: to[2], ...q });
  }
}
const farEnds = {};
const spread = [];
for (const sp of [...new Set(rows.map((r) => r.species))].sort()) {
  for (const age of ['young', 'mature', 'oldgrowth']) {
    const rs = rows.filter((r) => r.species === sp && r.age === age).sort((a, b) => a.n - b.n || (a.folder < b.folder ? -1 : 1));
    if (!rs.length) continue;
    (farEnds[sp] = farEnds[sp] || {})[age] = floor100(rs[0].far);
    const fl = [...new Set(rs.map((r) => floor100(r.far)))];
    if (fl.length > 1) spread.push({ species: sp, age, table: floor100(rs[0].far), published: rs.map((r) => `${r.folder}=${r.far}`) });
  }
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const ageFallback = {};
for (const age of ['young', 'mature', 'oldgrowth']) ageFallback[age] = median(Object.values(farEnds).map((x) => x[age]).filter((v) => v != null));
const out = { generated: new Date().toISOString().slice(0, 10), source: 'published staging_area packs ' + PACKS.join(', '), rule: 'floor100(far end of the lowest-numbered published model per species/age); ageFallback = median per age', models: rows.length, farEnds, ageFallback, spread };
fs.writeFileSync(process.argv[3] || path.join(__dirname, 'pnw-pack-tables', 'tf3LodFarEnds.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`species ${Object.keys(farEnds).length}, models ${rows.length}, ageFallback ${JSON.stringify(ageFallback)}, species/ages whose published far ends differ ${spread.length}, lodgepole ${JSON.stringify(farEnds.lodgepolepine)}`);
