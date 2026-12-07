'use strict';
/* New TF3 mod folder. node scripts/test-tf3-mod.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mod = require('../electron/tf3ModScaffold.cjs');
let n = 0;
const ok = (v, m) => { assert.equal(Boolean(v), true, m); n++; };

const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-mod-'));
const refused = mod.planScaffold({
  parentDir: path.join(parent, 'staging_area'),
  name: 'Coast',
  author: 'Ada',
  prefix: 'tl',
  exists: () => false,
  protectedPath: (dir) => /staging_area/.test(dir),
});
ok(!refused.ok && /game or staging/.test(refused.error), 'a staging folder is refused');

const plan = mod.planScaffold({
  parentDir: parent,
  name: 'Coast Timber',
  author: 'Ada Lovelace',
  prefix: 'ct',
  exists: (dir) => fs.existsSync(dir),
  protectedPath: () => false,
});
ok(plan.ok && plan.modId === 'coast_timber' && plan.exportPrefix === 'ct_', 'name, id, and prefix are normalized');
fs.mkdirSync(plan.dir, { recursive: true });
for (const [rel, text] of Object.entries(plan.files)) fs.writeFileSync(path.join(plan.dir, rel), text);
for (const dir of plan.dirs) fs.mkdirSync(dir, { recursive: true });
const lua = fs.readFileSync(path.join(plan.dir, 'mod.lua'), 'utf8');
const strings = fs.readFileSync(path.join(plan.dir, 'strings.lua'), 'utf8');
const meta = JSON.parse(fs.readFileSync(path.join(plan.dir, 'mod.json'), 'utf8'));
ok(/function data\(\)/.test(lua) && /name = _\("Coast Timber"\)/.test(lua) && /Ada Lovelace/.test(lua), 'mod.lua has a name and an author');
ok(/function data\(\)/.test(strings) && /\["Coast Timber"\]/.test(strings), 'strings.lua names the mod');
ok(meta.modId === 'coast_timber' && meta.revision === 1, 'mod.json has an id and revision 1');
ok(fs.existsSync(path.join(plan.dir, 'content', 'terrain', 'materials')), 'terrain materials folder exists');
ok(fs.existsSync(path.join(plan.dir, 'content', 'assets', 'vegetation')), 'vegetation folder exists');
const again = mod.planScaffold({ parentDir: parent, name: 'Coast Timber', author: 'Ada', prefix: 'ct', exists: (dir) => fs.existsSync(dir), protectedPath: () => false });
ok(!again.ok && /already/.test(again.error), 'an existing folder is not overwritten');
ok(!mod.planScaffold({ parentDir: '', name: 'A', author: 'B' }).ok, 'a missing folder is refused');

console.log('PASS', n, 'tf3 mod checks');
