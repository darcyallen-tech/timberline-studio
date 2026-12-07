// Scan pack / pack fixer self-test (Timberline 0.1.65; Fix pack checks 0.1.66). Builds two synthetic TF3 packs in a temp folder,
// scans them read-only and checks every rule. Optional: node scripts/test-scan-pack.cjs <real folder> also
// scans a real folder (read-only) and prints the summary.
'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert');
const { scanPack, meshNormals, mdlCategories } = require('../electron/scanPack.cjs');
const packFix = require('../electron/tf3PackFix.cjs');
const menuOrder = require('../electron/tf3MenuOrder.cjs');
const { fixMaterialText, newName, presetA, classifyModel } = packFix;
// Public app: empty tables start cleanly. The published tables load only from the PNW pack payload.
{
  menuOrder.loadFixTables(path.join(__dirname, '..', 'electron'));
  const emptyMeta = packFix.loadMetadataTable(path.join(__dirname, '..', 'electron', 'tf3MetadataTemplates.json'));
  const slot = menuOrder.slotFor('lodgepolepine_mature_04');
  assert.strictEqual(slot.known, false, 'empty menu table does not know lodgepole');
  assert.ok(slot.order >= 9000, 'empty menu table uses the fallback order range');
  assert.strictEqual(menuOrder.farEndFor('lodgepolepine_mature_01'), null, 'empty far-end table has no published distance');
  assert.strictEqual(Object.keys(emptyMeta).length, 0, 'empty metadata table has no species');
}
const PNW_TABLES = path.join(__dirname, 'pnw-pack-tables');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-scan-'));
const w = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
function msh(file, normals, positions) {
  const n = Buffer.alloc(normals.length * 12), p = Buffer.alloc(positions.length * 12);
  normals.forEach((v, i) => v.forEach((c, k) => n.writeFloatLE(c, i * 12 + k * 4)));
  positions.forEach((v, i) => v.forEach((c, k) => p.writeFloatLE(c, i * 12 + k * 4)));
  w(file, `data = {\n\tvertexAttr = {\n\t\tnormal = {\n\t\t\tcount = ${n.length},\n\t\t\tnumComp = 3,\n\t\t\toffset = 0,\n\t\t},\n\t\tposition = {\n\t\t\tcount = ${p.length},\n\t\t\tnumComp = 3,\n\t\t\toffset = ${n.length},\n\t\t},\n\t},\n}\n`);
  w(file + '.blob', Buffer.concat([n, p]));
}
const cube = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1]];
const meta = 'metadata = {\n\t\tcategoryList = {\n\t\t\tcategories = { "pnw_rocks", },\n\t\t},\n\t\tmenuCategory = {\n\t\t\tcategory = "pnw",\n\t\t},\n\t},';
function mdl(file, mesh, mtl, metadata = meta) {
  w(file, `function data()\nreturn {\n\tlods = {\n\t\t{ node = { materials = { "${mtl}", }, mesh = "${mesh}", }, visibleFrom = 0, visibleTo = 100, },\n\t},\n\t${metadata}\n}\nend\n`);
}
function mtl(file, tex) { w(file, `function data()\nreturn {\n\tparams = {\n\t\tmap_albedo = {\n\t\t\tfileName = "${tex}",\n\t\t},\n\t},\n\ttype = "PHYS_NRML_MAP",\n}\nend\n`); }

// good pack
const good = path.join(root, 'staging', 'pnw_ground_assets');
w(path.join(good, 'mod.json'), JSON.stringify({ modId: 'pnw_ground_assets', revision: 7 }));
w(path.join(good, 'content/rock_01/mat/tex/rock_alb.dds'), 'x');
mtl(path.join(good, 'content/rock_01/mat/rock.mtl'), 'tex/rock_alb.dds');
msh(path.join(good, 'content/rock_01/msh/rock_lod0.msh'), [[0, 0, 1], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 0, 0]], cube);
msh(path.join(good, 'content/rock_01/msh/decal_lod0.msh'), [[0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1]], [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]]);
mdl(path.join(good, 'content/rock_01/rock_01.mdl'), 'msh/rock_lod0.msh', 'mat/rock.mtl');
mdl(path.join(good, 'content/rock_01/decal_01.mdl'), 'msh/decal_lod0.msh', 'mat/rock.mtl');
// bad pack (a Model Editor import that was never fixed)
const bad = path.join(root, 'staging', 'pnw_conifers_coastal');
w(path.join(bad, 'mod.json'), JSON.stringify({ modId: 'pnw_conifers_coastal', revision: 2 }));
mtl(path.join(bad, 'content/fir_01/mat/Fir_leaf.mtl'), '::/placeholders/placeholder_albedo.dds');
mtl(path.join(bad, 'content/fir_01/mat/bark.mtl'), 'tex/missing_bark.dds');
msh(path.join(bad, 'content/fir_01/msh/bark.001_lod0.msh'), [[0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1]], cube);
mdl(path.join(bad, 'content/fir_01/fir_01.mdl'), 'msh/bark.001_lod0.msh', 'mat/bark.mtl', 'metadata = { },');
mdl(path.join(bad, 'content/fir_01/fir_02.mdl'), 'msh/gone.msh', 'mat/Fir_leaf.mtl', 'metadata = { },');

const listAll = () => { const out = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, e.name); if (e.isDirectory()) walk(q); else out.push(q + ':' + fs.statSync(q).mtimeMs); } })(path.join(root, 'staging')); return out.sort().join('\n'); };
const before = listAll();
const r = scanPack(path.join(root, 'staging'), { history: {} });
assert.ok(r.ok !== false, 'scan ran');
const by = Object.fromEntries(r.packs.map((p) => [p.name, Object.fromEntries(p.checks.map((c) => [c.id, c]))]));
const g = by.pnw_ground_assets, b = by.pnw_conifers_coastal;
for (const id of ['names', 'materials', 'refs', 'normals', 'categories', 'size']) assert.strictEqual(g[id].status, id === 'materials' ? 'warn' : 'pass', `good.${id} = ${g[id].status}`);
assert.ok(g.materials.items.some((i) => /Shared by 2 models/.test(i.msg)), 'shared .mtl is warned');
assert.strictEqual(g.revision.status, 'pass', `revision 7 > published 6 is info/pass, got ${g.revision.status}`);
assert.strictEqual(b.names.status, 'fail'); assert.ok(b.names.items.some((i) => /Dot in mesh name/.test(i.msg)), 'dotted mesh name');
assert.strictEqual(b.materials.status, 'fail'); assert.ok(b.materials.items.some((i) => /Placeholder/.test(i.msg)) && b.materials.items.some((i) => /Missing texture/.test(i.msg)));
assert.strictEqual(b.refs.status, 'fail'); assert.strictEqual(b.normals.status, 'fail'); assert.strictEqual(b.categories.status, 'fail');
assert.strictEqual(b.revision.status, 'fail', 'revision 2 < published 3');
assert.deepStrictEqual(meshNormals(path.join(good, 'content/rock_01/msh/decal_lod0.msh')).flat, true, 'flat decal is not stuck');
assert.deepStrictEqual(mdlCategories(meta).categories, ['pnw_rocks']);
// read-only: nothing new inside the scanned folders
assert.strictEqual(listAll(), before, 'scan must not create or touch files');
// fixer helpers
assert.strictEqual(newName('Bark.001_LOD0.msh.blob', true), 'bark_001_lod0.msh.blob');
const leaf = '\t\t},\n\t\ttype = "PHYS_TRANSPARENT_NRML_MAP",\n\t\tcutout = false';
const fx = fixMaterialText(leaf, true);
assert.ok(/flipNormal = true/.test(fx.text) && /twoSided = true/.test(fx.text) && /cutout = true/.test(fx.text), 'two-sided + cutout');
assert.strictEqual(fixMaterialText(fx.text, true).changes.length, 0, 'fixMaterialText is idempotent');
assert.strictEqual(typeof classifyModel('pnw_broadleaf_shrubs', 'bigleafmaple_mature_01'), 'string');
assert.ok(presetA, 'presetA exported');
// 0.1.74 LOD fix A: tree floors 80 / 300, giants unchanged, visibleFrom clamp, opt-in floors on finished trees
{
  const { lodFloor, clampFrom, TREE_FLOOR } = packFix;
  assert.deepStrictEqual(TREE_FLOOR, [80, 300]);
  assert.deepStrictEqual(presetA('broadleaf_tree', 'bigleafmaple_young_01', [500, 1500, 4500], 10), [80, 300, 4500], 'young broadleaf: floors');
  assert.deepStrictEqual(presetA('conifer', 'douglasfir_mature_01', [800, 2400, 7000], 50), [125, 400, 5000], 'conifer between floor and cap');
  assert.deepStrictEqual(presetA('conifer', 'douglasfir_giant_01', [900, 2700, 8000], 90), [160, 500, 5000], 'giants unchanged at 160 / 500 / 5000');
  assert.deepStrictEqual(presetA('broadleaf_tree', 'vinemaple_young_01', [60, 200, 1000], 4), [80, 300, 1000], 'floors win over never-increased');
  const pa = presetA('shrub', 'dwarfwillow_01', [30, 90, 900], 2); assert.deepStrictEqual(pa, [30, 90, 400], 'shrubs: no floors');
  assert.deepStrictEqual(lodFloor('broadleaf_tree', 'bigleafmaple_young_01', [40, 150, 1222.51]), [80, 300, 1222.51], 'finished young raised');
  assert.strictEqual(lodFloor('broadleaf_tree', 'bigleafmaple_oldgrowth_03', [107.981, 345.541, 5000]), null, 'already above the floors');
  assert.strictEqual(lodFloor('shrub', 'dwarfwillow_01', [10, 50, 400]), null, 'shrubs untouched');
  assert.strictEqual(lodFloor('conifer', 'x_young_01', [40, 150, 250]), null, 'would break ordering -> left alone');
  assert.strictEqual(clampFrom([0, 40, 150], [40, 150, 1000]), null, 'valid lods untouched');
  assert.deepStrictEqual(clampFrom([0, 300, 150], [80, 300, 1000]), [0, 80, 150], 'visibleFrom == visibleTo -> previous LOD visibleTo');
  assert.deepStrictEqual(clampFrom([5, 40, 150], [3, 150, 1000]), [0, 40, 150], 'LOD0 from clamps to 0');
}

// 0.1.66 Fix pack: hand-fix rounding, species menu order, idempotent LOD, confirm + fail-closed guard.
// From here the published PNW tables are loaded, which is what Fix pack does when that pack is on.
menuOrder.loadFixTables(PNW_TABLES);
packFix.loadMetadataTable(path.join(PNW_TABLES, 'tf3MetadataTemplates.json'));
assert.strictEqual(menuOrder.slotFor('lodgepolepine_mature_04').order, 6249, 'PNW pack menu table restores the published lodgepole slot');
{

  const fx = path.join(root, 'fixpack', 'pnw_conifers_interior');
  w(path.join(fx, 'mod.json'), JSON.stringify({ modId: 'pnw_conifers_interior', revision: 4 }));
  const tree = (dir, name, to, h, metadata) => {
    const lods = to.map((t, i) => `\t\t{ node = { materials = { "mat/${name}_bark.mtl", }, mesh = "msh/${name}_lod${i}.msh", }, visibleFrom = ${i ? to[i - 1] : 0}, visibleTo = ${t}, },`).join('\n');
    w(path.join(fx, 'content', dir, `${name}.mdl`), `function data()\nreturn {\n\tboundingInfo = {\n\t\tbbMax = { 3, 3, ${h}, },\n\t\tbbMin = { -3, -3, 0, },\n\t},\n\tlods = {\n${lods}\n\t},\n\t${metadata}\n\tversion = 2,\n}\nend\n`);
    mtl(path.join(fx, 'content', dir, 'mat', `${name}_bark.mtl`), `tex/${name}_bark.dds`);
    w(path.join(fx, 'content', dir, 'mat', 'tex', `${name}_bark.dds`), 'x');
    for (let i = 0; i < 3; i++) msh(path.join(fx, 'content', dir, 'msh', `${name}_lod${i}.msh`), [[0, 0, 1], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 0, 0]], cube);
  };
  const catMeta = (order, label) => `metadata = {\n\t\tavailability = { yearFrom = 0, yearTo = 0, },\n\t\tcategoryList = {\n\t\t\tcategories = { "pnw_conifers", },\n\t\t},\n\t\tdescription = {\n\t\t\tname = _("${label}"),\n\t\t\torder = ${order},\n\t\t},\n\t},\n`;
  tree('lodgepolepine_mature_01', 'lodgepolepine_mature_01', [80.2, 256.6, 2011.27], 32.1, catMeta(6240, 'Lodgepole pine mature 1'));
  tree('westernlarch_mature_01', 'westernlarch_mature_01', [90, 300, 2500], 36, catMeta(6421, 'Western larch mature 1'));
  tree('LodgepolePine_mature_04', 'LodgepolePine_mature_04', [395.684, 1187.05, 3561.16], 29.73, 'metadata = { },\n');
  const pl = packFix.plan(path.join(root, 'fixpack'));
  const m4 = pl.plans[0].models.find((m) => /mature_04/i.test(m.folder));
  assert.ok(m4, 'fresh import is planned');
  const lod = m4.actions.find((a) => a.fix === 'lod');
  assert.ok(lod && / -> 80 \/ 300 \/ 2000 m/.test(lod.what), `0.1.74 tree floors (2.5h 74.3 -> 80, 8h 237.8 -> 300; far 2000), got ${lod && lod.what}`);
  const cat = m4.actions.find((a) => a.fix === 'categories');
  assert.strictEqual(cat && cat.order, 6249, 'menu order = fixed slot (lodgepole base 6240 + mature_04 offset 9), as in the hand fix');
  assert.ok(!pl.plans[0].models.some((m) => /_01$/.test(m.folder)), 'finished models are not planned');
  assert.strictEqual(pl.plans[0].finishedLodSkipped, 2, 'finished models keep their LOD');
  assert.strictEqual(r1chk(74.325), 74.3);
  // apply: confirm required, guard fails closed
  const bk = path.join(root, 'fixbak');
  const realGuard = packFix.gameGuard;
  assert.strictEqual(packFix.apply(path.join(root, 'fixpack'), { backupDir: bk }).ok, false, 'apply without confirm is refused');
  packFix.gameGuard = () => ({ ok: false, running: null, error: 'could not read the process list (tasklist failed)' });
  assert.ok(/Blocked/.test(packFix.guardError() || ''), 'guard fails closed when tasklist fails');
  const blocked = packFix.apply(path.join(root, 'fixpack'), { backupDir: bk, confirm: true });
  assert.strictEqual(blocked.ok, false, 'apply blocked when the process list cannot be read');
  assert.ok(!fs.existsSync(bk), 'blocked apply writes nothing');
  packFix.gameGuard = () => ({ ok: true, running: 'TransportFever3.exe' });
  assert.strictEqual(packFix.apply(path.join(root, 'fixpack'), { backupDir: bk, confirm: true }).ok, false, 'apply blocked while TF3 runs');
  packFix.gameGuard = () => ({ ok: true, running: null });
  const done = packFix.apply(path.join(root, 'fixpack'), { backupDir: bk, confirm: true });
  assert.ok(done.ok !== false, `apply ran: ${done.error || ''}`);
  const t4 = fs.readFileSync(path.join(fx, 'content', 'lodgepolepine_mature_04', 'lodgepolepine_mature_04.mdl'), 'utf8');
  assert.ok(/visibleTo = 80,/.test(t4) && /visibleTo = 300,/.test(t4) && /visibleTo = 2000,/.test(t4) && /visibleFrom = 80,/.test(t4) && /visibleFrom = 300,/.test(t4), '0.1.74 floor distances written (80 / 300 / 2000, visibleFrom chained)');
  assert.ok(/visibleFrom = 0,/.test(t4) && /visibleFrom = 80,/.test(t4) && /visibleFrom = 300,/.test(t4), 'visibleFrom chain 0, lod0, lod1');
  assert.ok(/order = 6249,/.test(t4) && /Lodgepole pine mature 4/.test(t4), 'order + name');
  assert.strictEqual(packFix.plan(path.join(root, 'fixpack')).total, 0, 'second run plans nothing');
  packFix.gameGuard = realGuard;
  // 0.1.68 deterministic menu order: the same model gets the same order whatever siblings are present.
  {
    const mk = (packDir, name, metadata, to = [395.684, 1187.05, 3561.16], h = 29.73) => {
      const lods = to.map((t, i) => `\t\t{ node = { materials = { "mat/${name}_bark.mtl", }, mesh = "msh/${name}_lod${i}.msh", }, visibleFrom = ${i ? to[i - 1] : 0}, visibleTo = ${t}, },`).join('\n');
      w(path.join(packDir, 'content', name, `${name}.mdl`), `function data()\nreturn {\n\tboundingInfo = {\n\t\tbbMax = { 3, 3, ${h}, },\n\t\tbbMin = { -3, -3, 0, },\n\t},\n\tlods = {\n${lods}\n\t},\n\t${metadata}\n\tversion = 2,\n}\nend\n`);
    };
    const sizeMeta = (order, label, size) => `metadata = {\n\t\tcategoryList = {\n\t\t\tcategories = { "pnw_flora", "pnw_sp_lodgepole", "${size}", },\n\t\t},\n\t\tdescription = {\n\t\t\tname = _("${label}"),\n\t\t},\n\t\tmenuCategory = { categories = { { category = "landscaping_vegetation", order = ${order}, }, }, },\n\t},\n`;
    const SIBS = {
      lodgepolepine_oldgrowth_01: [6240, 'Lodgepole pine oldgrowth 1', 'large'], lodgepolepine_oldgrowth_02: [6241, 'Lodgepole pine oldgrowth 2', 'large'], lodgepolepine_oldgrowth_03: [6242, 'Lodgepole pine oldgrowth 3', 'large'],
      lodgepolepine_mature_01: [6243, 'Lodgepole pine mature 1', 'medium'], lodgepolepine_mature_02: [6244, 'Lodgepole pine mature 2', 'medium'], lodgepolepine_mature_03: [6245, 'Lodgepole pine mature 3', 'medium'],
      lodgepolepine_young_01: [6246, 'Lodgepole pine young 1', 'small'], lodgepolepine_young_02: [6247, 'Lodgepole pine young 2', 'small'], lodgepolepine_young_03: [6248, 'Lodgepole pine young 3', 'small'],
    };
    const FRESH = ['LodgepolePine_mature_04', 'LodgepolePine_mature_05', 'LodgepolePine_oldgrowth_04', 'LodgepolePine_oldgrowth_05'];
    const subsets = [Object.keys(SIBS), ['lodgepolepine_mature_01', 'lodgepolepine_oldgrowth_01'], ['lodgepolepine_mature_02', 'lodgepolepine_oldgrowth_03', 'lodgepolepine_young_01'], ['lodgepolepine_young_02'], []];
    subsets.forEach((sub, k) => {
      const pd = path.join(root, `fixsub${k}`, 'pnw_conifers_interior');
      w(path.join(pd, 'mod.json'), JSON.stringify({ modId: 'pnw_conifers_interior', revision: 4 }));
      for (const sname of sub) mk(pd, sname, sizeMeta(...SIBS[sname]), [80, 256, 2011.27], 32);
      for (const f of FRESH) mk(pd, f, 'metadata = { },\n');
      const plk = packFix.plan(path.dirname(pd));
      const ords = FRESH.map((f) => (plk.plans[0].models.find((m) => m.folder === f).actions.find((a) => a.fix === 'categories') || {}).order);
      assert.deepStrictEqual(ords, [6249, 6250, 6251, 6252], `subset ${k} (${sub.length} siblings): orders ${ords}`);
      // 0.1.69 far ends from the fixed table: same for every sibling subset (hand fix: 2000 mature, 2700 old growth)
      const fars = FRESH.map((f) => { const a = plk.plans[0].models.find((m) => m.folder === f).actions.find((x) => x.fix === 'lod'); return a ? Number(/\/ ([\d.]+) m \(/.exec(a.what)[1]) : null; });
      assert.deepStrictEqual(fars, [2000, 2000, 2700, 2700], `subset ${k}: far ends ${fars}`);
      if (!sub.length) {
        // 0.1.70: no finished sibling in the pack -> categories from the published table (tf3MetadataTemplates.json)
        assert.ok(plk.plans[0].models.every((m) => m.actions.some((a) => a.fix === 'categories' && !a.manual && /published lodgepolepine_oldgrowth_01/.test(a.what))), 'no siblings: categories from the published table');
        packFix.gameGuard = () => ({ ok: true, running: null });
        packFix.apply(path.dirname(pd), { backupDir: path.join(root, `fixsub${k}_bak`), confirm: true });
        packFix.gameGuard = realGuard;
        const tm = fs.readFileSync(path.join(pd, 'content', 'lodgepolepine_mature_04', 'lodgepolepine_mature_04.mdl'), 'utf8');
        assert.ok(/name = _\("Lodgepole pine mature 4"\)/.test(tm) && /"pnw_sp_lodgepole", "medium"/.test(tm) && !/"large"/.test(tm) && /order = 6249,/.test(tm), 'table copy: name, size and order adjusted');
        const to5 = fs.readFileSync(path.join(pd, 'content', 'lodgepolepine_oldgrowth_05', 'lodgepolepine_oldgrowth_05.mdl'), 'utf8');
        assert.ok(/name = _\("Lodgepole pine oldgrowth 5"\)/.test(to5) && /"large"/.test(to5) && /order = 6252,/.test(to5), 'table copy (same age): name and order');
        assert.strictEqual(packFix.plan(path.dirname(pd)).total, 0, 'second run with no siblings plans nothing');
      }
      if (k === 3) {
        // only a young sibling: categories copied from another age, size + name adjusted
        packFix.gameGuard = () => ({ ok: true, running: null });
        packFix.apply(path.dirname(pd), { backupDir: path.join(root, `fixsub${k}_bak`), confirm: true });
        packFix.gameGuard = realGuard;
        const t = fs.readFileSync(path.join(pd, 'content', 'lodgepolepine_oldgrowth_05', 'lodgepolepine_oldgrowth_05.mdl'), 'utf8');
        assert.ok(/name = _\("Lodgepole pine oldgrowth 5"\)/.test(t) && /"large"/.test(t) && !/"small"/.test(t) && /order = 6252,/.test(t), 'other-age copy: name, size and order adjusted');
        assert.strictEqual(packFix.plan(path.dirname(pd)).total, 0, 'other-age copy: second run plans nothing');
      }
    });
    // species in neither the pack nor the published table: still a manual item
    {
      const pu = path.join(root, 'fixunk', 'pnw_conifers_interior');
      w(path.join(pu, 'mod.json'), JSON.stringify({ modId: 'pnw_conifers_interior', revision: 4 }));
      mk(pu, 'unknownconifer_mature_01', 'metadata = { },\n');
      const pl = packFix.plan(path.dirname(pu));
      assert.ok(pl.plans[0].models[0].actions.some((a) => a.fix === 'categories' && a.manual), 'unknown species: manual categories item');
    }
    // far-end fallback: an age class not in the table uses the per-age median (fixed), a species without age none
    {
      const pf = path.join(root, 'fixfar', 'pnw_conifers_interior');
      w(path.join(pf, 'mod.json'), JSON.stringify({ modId: 'pnw_conifers_interior', revision: 4 }));
      mk(pf, 'newpine_mature_01', 'metadata = { },\n');
      const pl = packFix.plan(path.dirname(pf));
      const a = pl.plans[0].models[0].actions.find((x) => x.fix === 'lod');
      const fb = require('../electron/tf3MenuOrder.cjs').FAR.ageFallback.mature;
      assert.ok(a && a.what.includes(`/ ${fb} m (`) && /mature fallback/.test(a.what), `fallback far end ${fb}: ${a && a.what}`);
    }
    // collision: another species already sits on 6249 -> deterministic probe, warned, same result every run
    const pc = path.join(root, 'fixcol', 'pnw_conifers_interior');
    w(path.join(pc, 'mod.json'), JSON.stringify({ modId: 'pnw_conifers_interior', revision: 4 }));
    mk(pc, 'lodgepolepine_mature_01', sizeMeta(...SIBS.lodgepolepine_mature_01), [80, 256, 2011.27], 32);
    mk(pc, 'someshrub_01', sizeMeta(6249, 'Some shrub 01', 'small'), [10, 50, 400], 2);
    mk(pc, 'LodgepolePine_mature_04', 'metadata = { },\n');
    const c1 = packFix.plan(path.dirname(pc)), c2 = packFix.plan(path.dirname(pc));
    const o1 = c1.plans[0].models.find((m) => /mature_04/i.test(m.folder)).actions.find((a) => a.fix === 'categories').order;
    const o2 = c2.plans[0].models.find((m) => /mature_04/i.test(m.folder)).actions.find((a) => a.fix === 'categories').order;
    assert.ok(o1 === 6250 && o1 === o2 && c1.plans[0].warnings.some((x) => /6249 is taken by someshrub_01/.test(x)), `collision probe deterministic and warned (${o1}/${o2})`);
  }
  // CLI: --apply without --confirm exits 2 and writes nothing
  const cp = require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'electron', 'tf3PackFix.cjs'), path.join(root, 'fixpack'), '--apply', '--backup', path.join(root, 'clibak')], { encoding: 'utf8' });
  assert.strictEqual(cp.status, 2, `CLI --apply without --confirm exits 2 (got ${cp.status})`);
  assert.ok(!fs.existsSync(path.join(root, 'clibak')), 'CLI refusal writes nothing');
}
function r1chk(v) { return Math.round(v * 10) / 10; }

fs.rmSync(root, { recursive: true, force: true });
console.log('test-scan-pack: OK (good pack passes, bad pack fails names/materials/refs/normals/categories/revision, scan is read-only, fixer helpers OK; 0.1.66 fix pack: hand-fix rounding, species order, idempotent LOD, confirm + fail-closed guard, CLI confirm; 0.1.68 deterministic menu order (any sibling subset, collisions, other-age copy); 0.1.69 table far ends (every subset 2000/2700, per-age fallback); 0.1.70 no-sibling categories from the published table, second run 0, unknown species manual)');
if (process.argv[2]) {
  const real = scanPack(process.argv[2], {});
  for (const p of real.packs) console.log(`${p.name}: ${p.status} ` + p.checks.map((c) => `${c.id}=${c.status}`).join(' '));
}
