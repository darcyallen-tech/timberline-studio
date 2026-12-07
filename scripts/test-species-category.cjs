'use strict';
/* Fix-pack class when the public tables are empty. node scripts/test-species-category.cjs */
const assert = require('node:assert/strict');
const path = require('node:path');
const fix = require('../electron/tf3PackFix.cjs');
const menu = require('../electron/tf3MenuOrder.cjs');
let n = 0;
const ok = (v, m) => { assert.equal(v, true, m); n++; };

menu.loadFixTables(path.join(__dirname, '..', 'electron'));
fix.loadMetadataTable(path.join(__dirname, '..', 'electron', 'tf3MetadataTemplates.json'));

assert.equal(fix.classifyModel('MyMod', 'fanpalm_mature_01'), 'palm', 'fan palm is a palm, not ground');
assert.equal(fix.classifyModel('MyMod', 'tl_fanpalm_01'), 'palm', 'a tl_ prefix does not hide fan palm');
assert.equal(fix.classifyModel('MyMod', 'tl_grandfir_mature_01'), 'conifer', 'a prefixed conifer uses the built-in map');
assert.equal(fix.classifyModel('MyMod', 'tl_bigleafmaple_young_02'), 'broadleaf_tree', 'a prefixed broadleaf uses the built-in map');
assert.equal(fix.classifyModel('MyMod', 'salmonberry_01'), 'shrub', 'a built-in shrub is not ground');
assert.equal(fix.classifyModel('MyMod', 'boulder_01'), 'ground', 'an unknown folder stays ground');
assert.equal(fix.classifyModel('pnw_conifer_pack', 'douglasfir_mature_01'), 'conifer', 'a prefix-list conifer stays a conifer');
ok(fix.presetA('palm', 'fanpalm_mature_01', [10, 40, 800], 12)[0] >= 80, 'a palm gets the tree LOD floor');

menu.loadFixTables(path.join(__dirname, '..', 'scripts', 'pnw-pack-tables'));
fix.loadMetadataTable(path.join(__dirname, '..', 'scripts', 'pnw-pack-tables', 'tf3MetadataTemplates.json'));
assert.equal(fix.classifyModel('pnw_flora', 'grandfir_mature_01'), 'conifer', 'a species in the pack tables keeps the prefix class');
assert.equal(fix.classifyModel('pnw_flora', 'fanpalm_mature_01'), 'palm', 'a species missing from the pack tables uses the built-in map');

menu.loadFixTables(path.join(__dirname, '..', 'electron'));
fix.loadMetadataTable(path.join(__dirname, '..', 'electron', 'tf3MetadataTemplates.json'));
console.log('PASS', n + 9, 'species category checks');
