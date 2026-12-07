// Generates electron/tf3MenuOrders.json (species base orders) from published TF3 packs. Read-only on the packs.
//   node scripts/gen-menu-order-table.cjs <staging_area> [out.json]
// Base = order - offset (offset per tf3MenuOrder.cjs) taken from the most common value per species; every model whose
// published order doesn't fit the scheme is listed in "mismatches" (left alone by Fix pack: finished models keep theirs).
'use strict';
const fs = require('node:fs'), path = require('node:path');
const PACKS = ['pnw_conifers_interior', 'pnw_conifers_coastal', 'pnw_broadleaf_shrubs', 'pnw_ground_assets'];
const DEFAULT_LAYOUT = ['oldgrowth', 'mature', 'young'], AGE_EXTRA = { mature: 0, oldgrowth: 2, young: 4 };
const LAYOUTS = [DEFAULT_LAYOUT, ['oldgrowth', 'young', 'mature'], ['mature', 'oldgrowth', 'young'], ['mature', 'young', 'oldgrowth'], ['young', 'oldgrowth', 'mature'], ['young', 'mature', 'oldgrowth']];
const off = (age, n, layout = DEFAULT_LAYOUT) => (!age ? n - 1 : n <= 3 ? 3 * layout.indexOf(age) + n - 1 : 9 + 6 * Math.floor((n - 4) / 2) + AGE_EXTRA[age] + ((n - 4) % 2));
const parse = (f) => { f = f.toLowerCase(); const m = /^(.*?)_(\d+)$/.exec(f); const stem = m ? m[1] : f; const a = /^(.*)_(young|mature|oldgrowth)$/.exec(stem); return a ? { species: a[1], age: a[2], n: m ? +m[2] : null } : { species: stem, age: null, n: m ? +m[2] : null }; };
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
    const o = /order = (\d+)/.exec(t);
    const q = parse(d.name);
    if (!o || q.n == null) continue;
    rows.push({ pack: p, folder: d.name, order: +o[1], ...q });
  }
}
// Per species: the age-block layout (default oldgrowth, mature, young) and base that fit the most published models.
const bases = {}, layouts = {};
const species = [...new Set(rows.map((r) => r.species))].sort();
for (const sp of species) {
  const rs = rows.filter((r) => r.species === sp);
  let best = null;
  for (const lay of rs.some((r) => r.age) ? LAYOUTS : [DEFAULT_LAYOUT]) {
    const votes = {};
    for (const r of rs) { const b = r.order - off(r.age, r.n, lay); votes[b] = (votes[b] || 0) + 1; }
    const [b, fit] = Object.entries(votes).sort((a, c) => c[1] - a[1] || a[0] - c[0])[0];
    if (!best || fit > best.fit) best = { base: +b, fit, lay };
  }
  bases[sp] = best.base;
  if (best.lay !== DEFAULT_LAYOUT) layouts[sp] = best.lay;
}
const offOf = (r) => off(r.age, r.n, layouts[r.species] || DEFAULT_LAYOUT);
const mismatches = rows.filter((r) => bases[r.species] + offOf(r) !== r.order).map((r) => ({ pack: r.pack, folder: r.folder, published: r.order, scheme: bases[r.species] + offOf(r) }));
const byOrder = {};
for (const r of rows) (byOrder[`${r.pack}:${r.order}`] = byOrder[`${r.pack}:${r.order}`] || []).push(r.folder);
const duplicates = Object.entries(byOrder).filter(([, v]) => v.length > 1).map(([k, v]) => ({ order: k, models: v }));
const out = { generated: new Date().toISOString().slice(0, 10), source: 'published staging_area packs ' + PACKS.join(', '), models: rows.length, bases, layouts, mismatches, duplicates };
fs.writeFileSync(process.argv[3] || path.join(__dirname, 'pnw-pack-tables', 'tf3MenuOrders.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`species ${Object.keys(bases).length}, models ${rows.length}, mismatches ${mismatches.length}, duplicate orders ${duplicates.length}`);
