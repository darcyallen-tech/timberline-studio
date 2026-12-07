// Foliage category strings follow the active export prefix.
// Default tl_ -> tl_fl_ / tl_flora. PNW pack pnw_ -> the published pnw_fl_ / pnw_flora strings, unchanged.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { rewriteFoliageRecord } = require('../electron/assetPrefix.cjs');
const BE = require('../electron/bushExport.cjs');

const read = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tree_exporter', 'presets', 'foliage', name), 'utf8'));
const yarrow = read('yarrow.json');
const fern = read('swordfern.json');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

const pub = rewriteFoliageRecord(yarrow, 'tl_');
ok(pub.tf3.tf3_category === 'tl_fl_yarrow', 'default prefix rewrites tf3_category');
ok(pub.tf3.metadata_categories.includes('tl_flora') && pub.tf3.metadata_categories.includes('tl_fl_yarrow'), 'default prefix rewrites flora and fl_ categories');
ok(!pub.tf3.metadata_categories.some((c) => String(c).startsWith('pnw_')), 'default prefix leaves no pnw_ category');
ok(pub.tf3.rules.naming.includes('tl_flora'), 'prose that names the flora category is rewritten');

const darcy = rewriteFoliageRecord(yarrow, 'pnw_');
ok(darcy.tf3.tf3_category === 'pnw_fl_yarrow', 'PNW pack keeps pnw_fl_');
ok(JSON.stringify(darcy.tf3.metadata_categories) === JSON.stringify(yarrow.tf3.metadata_categories), 'PNW pack metadata categories are identical to the file');
ok(darcy.tf3.rules.naming === yarrow.tf3.rules.naming, 'PNW pack naming sentence is identical');

const pubFern = rewriteFoliageRecord(fern, 'tl_');
const darcyFern = rewriteFoliageRecord(fern, 'pnw_');
ok(pubFern.tf3.tf3_category === 'tl_fl_swordfern' && pubFern.tf3.pnw_flora.status === fern.tf3.pnw_flora.status, 'status block stays; category becomes tl_fl_');
ok(darcyFern.tf3.tf3_category === 'pnw_fl_swordfern' && darcyFern.tf3.pnw_flora.status === 'replaces_existing', 'PNW pack sword fern category is the published id');

const handlers = {};
BE.register({ handle: (k, f) => { handlers[k] = f; } });
(async () => {
  BE.setFoliagePrefix('tl_');
  const shown = await handlers['bush:presets'](null, {});
  const chip = shown.catalog.find((c) => c.id === 'yarrow');
  ok(chip && chip.tf3.tf3_category === 'tl_fl_yarrow' && shown.exportPrefix === 'tl_', 'bush:presets serves tl_ categories by default');
  BE.setFoliagePrefix('pnw_');
  const packed = await handlers['bush:presets'](null, {});
  const packedChip = packed.catalog.find((c) => c.id === 'yarrow');
  ok(packedChip && packedChip.tf3.tf3_category === 'pnw_fl_yarrow' && packedChip.tf3.metadata_categories.includes('pnw_flora'), 'bush:presets serves published pnw_ categories when the pack prefix is on');
  console.log(`test-foliage-prefix: OK (${n} checks)`);
})().catch((e) => { console.error(e); process.exit(1); });
