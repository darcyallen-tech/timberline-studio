// 0.1.58: every exportable foliage preset resolves its reference images where the RUNNING exporter reads them
// (<DEFAULT_TREE_ROOT>/../texgen/bush_refs), the five former "Coming soon" entries + reworked prickly pear are exportable,
// and the bush:presets IPC reports missing references (so the panel can refuse to masquerade an untextured proxy as success).
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert/strict');
const { DEFAULT_TREE_ROOT } = require('../electron/treeExport.cjs');
const BE = require('../electron/bushExport.cjs');
let n = 0; const ok = (v, m) => { assert(v, m); n++; console.log('ok', n, m); };
const cat = BE.loadCatalog();
const refDir = path.join(DEFAULT_TREE_ROOT, '..', 'texgen', 'bush_refs');
ok(path.normalize(refDir).toLowerCase().endsWith(path.join('texgen', 'bush_refs').toLowerCase()), `reference folder ${refDir}`);
const miss = BE.missingRefs(cat, refDir);
const refsPresent = fs.existsSync(path.join(refDir, 'salmonberry_canes_grey.jpg'));
if (refsPresent) ok(Object.keys(miss).length === 0, 'no exportable preset is missing a reference image: ' + JSON.stringify(miss));
else ok(!fs.existsSync(refDir), 'public tree does not ship texgen/bush_refs');
const FOURTEEN = ['arcticlupine', 'browneyedsusan', 'tigerlily', 'foxglove', 'indianpaintbrush', 'kinggentian', 'leafybractaster', 'meadowarnica', 'scoulershawkweed', 'shootingstar', 'sitkavalerian', 'sulphurbuckwheat', 'westernpasqueflower', 'yarrow'];
const byName = Object.fromEntries(Object.values(cat.catalog).map((r) => [r.display_name.toLowerCase(), r.id]));
let refsChecked = 0;
for (const id of Object.keys(cat.presets)) {
  const rec = cat.catalog[id]; if (!rec || !refsPresent) continue; const ex = rec.exporter || {};
  for (const f of [ex.ref, ...Object.values(ex.clumps || {}).map((c) => c && c.ref)].filter(Boolean)) {
    const fp = path.join(refDir, f); if (!refsPresent) continue; assert(fs.statSync(fp).size > 1000, `${id}: ${fp}`); refsChecked++;
  }
}
if (refsPresent) ok(refsChecked >= 15, `${refsChecked} preset/clump references resolve (incl. tigerlily alt)`);
else ok(true, 'reference photos are not in the public tree');
ok(cat.catalog.tigerlily.exporter.clumps.large.ref === 'tigerlily_alt_imagine.png' && (!refsPresent || fs.existsSync(path.join(refDir, 'tigerlily_alt_imagine.png'))), 'tigerlily large clump names its alt reference');
for (const name of ['arctic lupine', 'brown-eyed susan', 'columbia tiger lily', 'foxglove', 'indian paintbrush', 'king gentian', 'leafybract aster', 'meadow arnica', "scouler's hawkweed", 'shooting star', 'sitka valerian', 'sulphur buckwheat', 'western pasqueflower', 'yarrow']) {
  const id = byName[name]; assert(id, 'catalog has ' + name); assert(cat.presets[id], name + ' exportable');
}
ok(true, '14 wildflower species are exportable and found by display name');
// a missing file is reported (temp copy of the catalog pointing at an empty folder)
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-refs-'));
const m2 = BE.missingRefs(cat, empty);
ok(FOURTEEN.every((id) => cat.presets[id]) && FOURTEEN.every((id) => m2[id] && m2[id].length), 'with an empty reference folder every wildflower reports its missing file');
ok(m2.salmonberry && m2.fireweed && !m2.himalayanblackberry && !m2.rabbitbrush && !m2.pricklypear, 'legacy photo presets report, procedural ones do not');
fs.rmdirSync(empty);
for (const id of ['himalayanblackberry', 'rabbitbrush', 'showymilkweed', 'genericberrybush', 'genericforbspike', 'pricklypear']) {
  const r = cat.catalog[id]; assert(r.enabled && r.status === 'ready' && cat.presets[id], id + ' enabled'); 
}
ok(true, 'five former Coming-soon entries + prickly pear are enabled and exportable');
ok(cat.catalog.pricklypear.exporter.mode === 'opuntia', 'prickly pear uses the opuntia pad generator');
ok(cat.catalog.himalayanblackberry.exporter.generator === 'r3' && cat.catalog.genericberrybush.exporter.generator === 'r3', 'cane-mound berry presets route to the procedural R3 generator');
const p = BE.cleanParams({ preset: 'himalayanblackberry' }, { preview: true });
ok(p.preset === 'himalayanblackberry' && p.height_m === 1.5 && p.leaf_droop === undefined, 'cleanParams treats the blackberry as an R3 (crown) preset');
// packaged app: bush:presets returns missingRefs + refsDir
const handlers = {}; BE.register({ handle: (k, f) => (handlers[k] = f) }, {});
(async () => {
  const r = await handlers['bush:presets'](null, {});
  ok(r.refsDir && r.missingRefs && (!refsPresent || Object.keys(r.missingRefs).length === 0), 'bush:presets reports refsDir and missingRefs');
  const panel = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'BushPanel.tsx'), 'utf8');
  ok(panel.includes('Untextured proxy only · reference image missing') && panel.includes('Untextured proxy only · last Preview/Export failed') && panel.includes('!!refMissing?.length'), 'panel labels untextured proxy and blocks builds without references');
  console.log(`test-foliage-refs: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
