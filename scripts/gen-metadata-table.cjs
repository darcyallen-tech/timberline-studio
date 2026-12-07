// Generates electron/tf3MetadataTemplates.json: one published "metadata = { ... }" block per species, used by Fix pack
// (0.1.70) when a fresh Model Editor import has no finished sibling of its species in the pack. Read-only on the packs.
//   node scripts/gen-metadata-table.cjs <staging_area> [out.json]
// Source per species: the same order Fix pack uses for in-pack siblings (oldgrowth, mature, young, then lowest number).
// Ground assets (rocks) are not scanned; they keep the manual "fill it in by hand" item when no sibling exists.
'use strict';
const fs = require('node:fs'), path = require('node:path');
const PACKS = ['pnw_conifers_interior', 'pnw_conifers_coastal', 'pnw_broadleaf_shrubs'];
const parse = (f) => { f = f.toLowerCase(); const m = /^(.*?)_(\d+)$/.exec(f); const stem = m ? m[1] : f; const a = /^(.*)_(young|mature|oldgrowth)$/.exec(stem); return a ? { species: a[1], age: a[2], n: m ? +m[2] : null } : { species: stem, age: null, n: m ? +m[2] : null }; };
const metadataBlock = (t) => { const i = t.indexOf('metadata = {'); if (i < 0) return null; const j = t.indexOf('version = 2', i); return j < 0 ? null : t.slice(i, j); };
const root = process.argv[2];
if (!root) { console.error('usage: node scripts/gen-metadata-table.cjs <staging_area> [out.json]'); process.exit(2); }
const rank = { oldgrowth: 0, mature: 1, young: 2 };
const rows = [];
for (const p of PACKS) {
  const content = path.join(root, p, 'content');
  if (!fs.existsSync(content)) continue;
  for (const d of fs.readdirSync(content, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const mdl = fs.readdirSync(path.join(content, d.name)).find((x) => /\.mdl$/i.test(x));
    if (!mdl) continue;
    const meta = metadataBlock(fs.readFileSync(path.join(content, d.name, mdl), 'utf8'));
    if (!meta || !/categoryList\s*=\s*\{\s*categories\s*=\s*\{[^}]*"/.test(meta)) continue;
    const q = parse(d.name);
    if (q.n == null) continue;
    rows.push({ pack: p, folder: d.name.toLowerCase(), meta, ...q });
  }
}
const species = {};
for (const sp of [...new Set(rows.map((r) => r.species))].sort()) {
  const rs = rows.filter((r) => r.species === sp).sort((a, b) => (rank[a.age] ?? 3) - (rank[b.age] ?? 3) || a.n - b.n || (a.folder < b.folder ? -1 : 1));
  const r = rs[0];
  species[sp] = { folder: r.folder, pack: r.pack, age: r.age, metadata: r.meta.replace(/\r\n/g, '\n') };
}
const out = { generated: new Date().toISOString().slice(0, 10), source: 'published staging_area packs ' + PACKS.join(', '), rule: 'per species: oldgrowth, mature, young, then lowest number (same as the in-pack sibling fallback)', models: rows.length, species };
fs.writeFileSync(process.argv[3] || path.join(__dirname, 'pnw-pack-tables', 'tf3MetadataTemplates.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`species ${Object.keys(species).length} from ${rows.length} finished models`);
