'use strict';
/* Grass slot names follow the active prefix. node scripts/test-grass-slot.cjs */
const assert = require('node:assert/strict');
const grass = require('../electron/grassSlot.cjs');
let n = 0;
const ok = (v, m) => { assert.equal(Boolean(v), true, m); n++; };

ok(grass.validGrassSlot('tl_grass_lush', 'tl_'), 'tl_ is the public prefix');
ok(grass.validGrassSlot('tl_meadow_01', ''), 'an empty prefix still means tl_');
ok(!grass.validGrassSlot('pnw_grass_lush', 'tl_'), 'pnw_ is refused while the public prefix is active');
ok(grass.validGrassSlot('pnw_grass_lush', 'pnw'), 'a loaded pack prefix accepts pnw_');
ok(grass.validGrassSlot('pnw_grass_lush', 'pnw_'), 'a prefix that already ends with _ is not doubled');
ok(!grass.validGrassSlot('pnw_', 'pnw_'), 'the prefix alone is not a slot name');
ok(!grass.validGrassSlot('../tl_grass', 'tl_'), 'a path is not a slot name');
ok(/tl_/.test(grass.invalidGrassSlotMessage('pnw_x', 'tl_')), 'the error names the active prefix');

console.log('PASS', n, 'grass slot checks');
