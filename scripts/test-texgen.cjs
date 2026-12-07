/* Ground export test (no Electron): node scripts/test-texgen.cjs
 * Uses texgen/work/test maps from texgen/test_texgen_gpu.py. Exports into %TEMP% only; reads the installed tmat read-only. */
const path = require('node:path'), fs = require('node:fs'), fsp = require('node:fs/promises'), os = require('node:os');
const T = require('../electron/texgen.cjs');
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const W = path.join(__dirname, '..', 'texgen', 'work', 'test');
const maps = { albedo: path.join(W, 'cobble.rgba'), mga_h: path.join(W, 'mga_h.rgba'), normal: path.join(W, 'normal.rgba') };
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'texgen-mod-'));
const INST_ROOT = path.join(tmpRoot, 'staging_area');
const INST = path.join(INST_ROOT, 'materials');
fs.mkdirSync(path.join(INST, 'sample_ground'), { recursive: true });
fs.writeFileSync(path.join(INST, 'sample_ground', 'sample_ground.tmat.lua'), [
  'function data()', 'return {', '\tname = _("sample_ground"),',
  '\tdetailColorTexture = "tex/old_albedo.dds",',
  '\tdetailMetalGlossAoHTexture = "tex/old_mga.dds",',
  '\tdetailNormalTexture = "tex/old_nrml.dds",',
  '\toverlayTexture = "::/terrain/materials/shared/tex/overlay_0.dds",',
  '\tdetailSize = 1 / 8,', '\tcategories = { "grass" },', '}', 'end', '',
].join('\n'));
const stub12 = T.groundLua(null, 'soil_01', {});
ok(/Timberline Studio/.test(stub12) && !/Rock Studio/.test(stub12), 'stub names Timberline Studio');
ok(/detailSize = 1 \/ 12/.test(stub12) && /categories = \{ "dirt" \}/.test(stub12), 'missing tile stays 1/12 and the category is dirt');
const rockTile = T.groundLua(null, 'granite_01', { preset: 'rock', meters: 24 });
ok(/detailSize = 1 \/ 24/.test(rockTile) && /categories = \{ "rock" \}/.test(rockTile), 'a 24 m rock tile writes 1/24 and category rock');
const sandTile = T.groundLua(null, 'dune_01', { preset: 'sand', meters: 1 });
ok(/detailSize = 1 \/ 2/.test(sandTile) && /categories = \{ "sand" \}/.test(sandTile), 'tile metres clamp to 2-64');
const kept = T.groundLua('function data()\nreturn {\n\tdetailColorTexture = "",\n\tdetailMetalGlossAoHTexture = "",\n\tdetailNormalTexture = "",\n\tdetailSize = 1 / 8,\n\tcategories = { "grass" },\n}\nend\n', 'slot_01', { meters: 16, preset: 'rock' });
ok(/detailSize = 1 \/ 16/.test(kept) && /categories = \{ "grass" \}/.test(kept), 'an installed slot keeps its categories and takes the tile size');

(async () => {
  const handlers = {};
  const ipcMain = { handle: (k, f) => { handlers[k] = f; } };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'texgen-test-'));
  const isInside = (c, p) => { const r = path.relative(path.resolve(p), path.resolve(c)); return r === '' || (!!r && !r.startsWith('..') && !path.isAbsolute(r)); };
  T.register(ipcMain, { app: { on() {}, getPath: (k) => path.join(tmp, k) }, PNW_MOD_ROOT: path.join(tmp, 'mod-root'), PNW_INSTALLED_ROOT: INST_ROOT, PNW_INSTALLED_MATERIALS: INST, isInside,
    fixLegacyPath: (p) => p, ensureDir: (p) => fsp.mkdir(p, { recursive: true }), pathExists: async (p) => fs.existsSync(p), writeJson: (f, d) => fsp.writeFile(f, JSON.stringify(d, null, 2)) });
  const ls = await handlers['texgen:listGroundSlots']({}, {});
  ok(ls.count > 0, `ground slots listed read-only: ${ls.count} in ${ls.materialsDir}`);
  const slot = ls.slots[0];
  const tmatBefore = fs.readFileSync(path.join(INST, slot, `${slot}.tmat.lua`), 'utf8');
  const r = await handlers['texgen:exportGround']({}, { collectionDir: tmp, slot, maps, meta: { preset: 'cobble' } });
  ok(r.ok, `slot pack export ${slot}: ${r.error || r.dir}`);
  for (const v of r.verify || []) ok(v.ok, `${v.suffix} ${v.fmt} DXGI=${v.dxgi} ${v.w}x${v.h} mips=${v.mips} (want 1024, 11)`);
  ok(r.luaCheck && r.luaCheck.ok, `tmat check: ${(r.luaCheck?.items || []).map((i) => `${i.key}=${i.path}${i.ok ? '' : ' !' + i.problem}`).join(', ')}`);
  const out = fs.readFileSync(r.lua, 'utf8');
  const strip = (t) => t.split('\n').filter((l) => !/detail(Color|MetalGlossAoH|Normal)Texture|detailSize/.test(l)).join('\n');
  ok(strip(out) === strip(tmatBefore), 'tmat.lua: only the three detail lines + detailSize differ from the installed slot');
  ok(fs.readFileSync(path.join(INST, slot, `${slot}.tmat.lua`), 'utf8') === tmatBefore, 'installed tmat untouched');
  const r2 = await handlers['texgen:exportGround']({}, { collectionDir: tmp, slot, maps });
  ok(!r2.ok && /already exists/.test(r2.error), 're-export without overwrite refused');
  const r3 = await handlers['texgen:exportGround']({}, { collectionDir: tmp, slot, maps, overwrite: true });
  ok(r3.ok && fs.readdirSync(path.join(tmp, 'exports', '.overwritten')).length === 1, 'overwrite moves old pack to .overwritten (not deleted)');
  const r4 = await handlers['texgen:exportGround']({}, { collectionDir: tmp, slot: 'pnw_not_a_slot', maps });
  ok(!r4.ok, 'unknown slot refused (never adds a material)');
  const r5 = await handlers['texgen:exportGround']({}, { collectionDir: INST_ROOT + '\\x', name: 'evil', maps });
  ok(!r5.ok && /Refusing/.test(r5.error), 'write into staging_area refused');
  const r6 = await handlers['texgen:exportGround']({}, { collectionDir: tmp, name: 'cobble_test', maps });
  ok(r6.ok && r6.luaCheck.ok, `named export with stub tmat: ${r6.dir}`);
  console.log(`\nexports in ${tmp}`);
  console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
