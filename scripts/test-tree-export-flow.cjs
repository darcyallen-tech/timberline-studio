'use strict';
/**
 * 0.1.68: tree:export flow (electron/treeExportFlow.cjs) + Export anyway placeholders (electron/texturePlaceholders.cjs)
 * + shade bake skipping missing sources. No Electron / Blender: exportTree is a stub that writes a tiny pack.
 * Old-pack safety: blocked / failed / cancelled / check-failed runs leave exports/<name> untouched; a successful
 * overwrite moves it to .overwritten only afterwards; a failed final move is rolled back.
 */
const assert = require('node:assert');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runTreeExport } = require('../electron/treeExportFlow.cjs');
const { substitutePlaceholders, PLACEHOLDER_BARK } = require('../electron/texturePlaceholders.cjs');
const treeExport = require('../electron/treeExport.cjs');
const shadeBake = require('../electron/shadeBake.cjs');
const fbxPaths = require('../electron/fbxPaths.cjs');
const failedRuns = require('../electron/failedRuns.cjs');
const FIXTURE_ROOT = 'X:\\Fix\\_fixture\\pc68\\col_bark\\exports\\.staging\\garryoak_01_2026-11-18T20-46-15-294Z';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-flow-'));
const png = (p, rgb = [120, 100, 80]) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const w = 4, h = 4, rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([...rgb, 255], i * 4);
  fs.writeFileSync(p, shadeBake.encodePng({ w, h, rgba }));
};
const shade = { brightness: 0.1, saturation: 0.2, hue: 0.05, value: 0 };
const texDir = path.join(root, 'tex');
png(path.join(texDir, 'bark.png'));
png(path.join(texDir, 'branch.png'));
png(path.join(texDir, 'leaf.png'), [60, 120, 40]);

function mkCollection(name, params) {
  const col = path.join(root, name);
  fs.mkdirSync(path.join(col, 'library', 'garryoak_s1'), { recursive: true });
  fs.writeFileSync(path.join(col, 'library', 'garryoak_s1', 'params.json'), JSON.stringify(params));
  return col;
}
function oldPack(col, name = 'garryoak_01') {
  const d = path.join(col, 'exports', name);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'OLD_MARKER.txt'), 'old pack');
  return d;
}
const baseParams = (over = {}) => ({
  species: 'garry_oak',
  bark_texture: path.join(texDir, 'bark.png'),
  branch_texture: path.join(texDir, 'branch.png'),
  leaf_texture: path.join(texDir, 'leaf.png'),
  leaf_pivot: [0.5, 0.02],
  ui: { shade_resolved: { variant: 1, groups: { bark: shade, branch: shade, leaf: shade } } },
  ...over,
});

function deps(mode, extra = {}) {
  const seen = {};
  const d = {
    readJson: async (p) => JSON.parse(await fsp.readFile(p, 'utf8')),
    safeJoin: (...a) => path.join(...a),
    planExportName: async () => ({ name: 'garryoak_01', isNew: false }),
    toPascal: (s) => s,
    missingTextures: treeExport.missingTextures,
    substitutePlaceholders,
    placeholderDir: path.join(root, 'placeholders'),
    withShadeBakes: (p) => shadeBake.bakeTreeParams(p, path.join(root, 'shadecache'), null, (l) => (seen.bakeLog = [...(seen.bakeLog || []), l])),
    treeRoot: (x) => x,
    assignExportName: async (c, a, n) => (seen.assigned = n),
    pruneShadeCache: async () => undefined,
    clearPreviewRoot: async () => (seen.cleared = true),
    exportTree: async (o) => {
      seen.exportOpts = o;
      const packDir = path.join(o.outRoot, o.name);
      if (mode === 'throw') throw new Error('spawn failed');
      if (mode !== 'cancel-early') {
        await fsp.mkdir(packDir, { recursive: true });
        await fsp.writeFile(path.join(packDir, 'NEW_MARKER.txt'), 'new pack');
        await fsp.writeFile(path.join(packDir, 'manifest.json'), JSON.stringify({ pack_dir: packDir, fbx: [path.join(packDir, 'a_lod0.fbx')], params: { out_dir: o.outRoot } }, null, 2));
      }
      if (mode === 'ok' || mode === 'fbx') {
        // a Blender FBX whose absolute texture paths point into this run's output folder (as the real exporter writes)
        const doc = fbxPaths.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'fbx_staging_lod2.fbx')));
        fbxPaths.rewriteStrings(doc, [[FIXTURE_ROOT, o.outRoot]]);
        await fsp.writeFile(path.join(packDir, `${o.name}_lod2.fbx`), fbxPaths.serialize(doc));
        // run log as treeExport.writeRunLog leaves it: Blender's stdout names the staging output folder
        await fsp.writeFile(path.join(packDir, 'export_log.txt'), `=== export ${o.name} ===\n--- stdout ---\nout_dir ${o.outRoot}\npack ${packDir}\n{"pack_dir": ${JSON.stringify(packDir)}}\nfwd ${packDir.replace(/\\/g, '/')}\n--- exit code: 0 ---\n`);
      }
      if (mode === 'ok' || mode === 'fbx') return { ok: true, exportOk: true, name: o.name, packDir, manifest: { pack_dir: packDir }, textureWarnings: o.placeholders };
      if (mode === 'ok-failedchecks') return { ok: true, exportOk: true, name: o.name, packDir, failedChecks: ['leaf_pivot_on_mesh'] };
      if (mode === 'ok-error') return { ok: true, exportOk: true, name: o.name, packDir, error: 'Manifest checks failed: x' };
      if (mode === 'checks') return { ok: false, exportOk: true, name: o.name, packDir, error: 'Manifest checks failed: x' };
      if (mode === 'cancel' || mode === 'cancel-early') return { ok: false, exportOk: false, cancelled: true, name: o.name, packDir, error: 'cancelled' };
      await fsp.writeFile(path.join(packDir, 'export_log.txt'), 'log');
      return { ok: false, exportOk: false, name: o.name, packDir, logPath: path.join(packDir, 'export_log.txt'), error: `Blender exited with code 1 (log: ${path.join(packDir, 'export_log.txt')})` };
    },
    ...extra,
  };
  return { d, seen };
}
const req = (col, over = {}) => ({ blenderPath: 'b', collectionDir: col, assetName: 'garryoak_s1', exportName: 'garryoak_01', overwrite: true, ...over });
const oldIntact = (col, name = 'garryoak_01') => fs.existsSync(path.join(col, 'exports', name, 'OLD_MARKER.txt')) && !fs.existsSync(path.join(col, 'exports', name, 'NEW_MARKER.txt'));
const noOverwritten = (col) => !fs.existsSync(path.join(col, 'exports', '.overwritten')) || fs.readdirSync(path.join(col, 'exports', '.overwritten')).length === 0;

(async () => {
  // shade bake: a missing source is skipped, not "ENOENT"
  {
    const p = await shadeBake.bakeTreeParams(baseParams({ bark_texture: path.join(texDir, 'gone.png') }), path.join(root, 'sc0'), null, () => undefined);
    assert.strictEqual(p.bark_texture, path.join(texDir, 'gone.png'), 'missing bark source left for the exporter, no throw');
    assert.ok(p.branch_texture.includes('sc0'), 'present sources still baked');
  }
  // a) placeholders: missing bark albedo, leaf albedo, branch texture -> Export anyway always finishes
  for (const [key, label] of [['bark_texture', 'bark albedo'], ['leaf_texture', 'leaf albedo'], ['branch_texture', 'branch albedo']]) {
    const col = mkCollection(`ph_${key}`, baseParams({ [key]: path.join(root, 'nowhere', `${key}.png`) }));
    const { d: d0, seen: s0 } = deps('ok');
    const blocked = await runTreeExport(req(col, { overwrite: false, exportName: null }), d0);
    assert.strictEqual(blocked.blocked, 'textures', `${label}: blocked by default`);
    assert.ok(!s0.exportOpts, `${label}: blocked before Blender`);
    const { d, seen } = deps('ok');
    const r = await runTreeExport(req(col, { overwrite: false, exportName: null, allowMissingTextures: true }), d);
    assert.ok(r.ok, `${label}: Export anyway finishes (${r.error || ''})`);
    const sent = seen.exportOpts.params;
    const ph = seen.exportOpts.placeholders;
    assert.ok(ph.length === 1 && ph[0].key === key && ph[0].substitute, `${label}: placeholder recorded for the log`);
    assert.ok(/placeholder/.test(treeExport.describeMissing(ph[0])), `${label}: log line names the placeholder`);
    if (key === 'leaf_texture') {
      assert.strictEqual(sent.leaf_texture, null, 'leaf: procedural leaves');
      assert.ok(!('leaf_pivot' in sent), 'leaf: pivot of the missing image dropped');
    } else {
      assert.ok(fs.existsSync(sent[key]) && /shadecache/.test(sent[key]), `${label}: neutral placeholder PNG, shade-baked (${sent[key]})`);
      assert.ok(fs.existsSync(path.join(root, 'placeholders', PLACEHOLDER_BARK)), 'placeholder PNG written once');
    }
    assert.strictEqual(seen.assigned, 'garryoak_01');
  }
  // placeholder PNG decodes and is neutral grey-brown
  {
    const img = shadeBake.decodePng(fs.readFileSync(path.join(root, 'placeholders', PLACEHOLDER_BARK)));
    assert.ok(img.w === 256 && img.h === 256, 'placeholder 256x256');
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < img.w * img.h; i++) { r += img.rgba[i * 4]; g += img.rgba[i * 4 + 1]; b += img.rgba[i * 4 + 2]; }
    const n = img.w * img.h;
    assert.ok(Math.abs(r / n - 92) < 4 && Math.abs(g / n - 79) < 4 && Math.abs(b / n - 66) < 4, `placeholder mean colour ${[r / n, g / n, b / n].map(Math.round)}`);
  }
  // nrm / mga / moss substitutes
  {
    const { params, placeholders } = await substitutePlaceholders(
      { bark_texture_nrm: 'x', branch_texture_mga: 'y', bark_moss: { enabled: true, texture_dir: '/nope' } },
      [{ key: 'bark_texture_nrm', role: 'bark normal', path: 'x' }, { key: 'branch_texture_mga', role: 'branch MGA', path: 'y' }, { key: 'bark_moss.texture_dir', role: 'moss overlay folder', path: '/nope' }],
      path.join(root, 'placeholders'),
    );
    assert.ok(params.bark_texture_nrm === null && params.branch_texture_mga === null && params.bark_moss.texture_dir === '' && placeholders.length === 3, 'nrm/mga derived, moss placeholder');
  }
  // b) blocked / failed / cancelled / check-failed leave the old pack in place
  const missingBark = baseParams({ bark_texture: path.join(root, 'nowhere', 'bark.png') });
  {
    const col = mkCollection('blocked', missingBark);
    oldPack(col);
    const { d, seen } = deps('ok');
    const r = await runTreeExport(req(col), d);
    assert.ok(r.blocked === 'textures' && !seen.exportOpts, 'blocked before anything');
    assert.ok(oldIntact(col) && noOverwritten(col) && !fs.existsSync(path.join(col, 'exports', '.staging')), 'blocked: old pack in place, nothing moved');
    assert.deepStrictEqual(r.oldPackKept, [path.join(col, 'exports', 'garryoak_01')]);
  }
  {
    const col = mkCollection('existsNoOverwrite', baseParams());
    oldPack(col);
    const { d, seen } = deps('ok');
    const r = await runTreeExport(req(col, { overwrite: false }), d);
    assert.ok(!r.ok && /already exists/.test(r.error) && !seen.exportOpts && oldIntact(col), 'overwrite refused: nothing moved');
  }
  for (const mode of ['fail', 'throw', 'cancel', 'cancel-early', 'checks', 'ok-failedchecks', 'ok-error']) {
    const col = mkCollection(`m_${mode}`, missingBark);
    oldPack(col);
    const { d, seen } = deps(mode);
    const r = await runTreeExport(req(col, { allowMissingTextures: true }), d);
    assert.strictEqual(r.ok, false, `${mode}: not ok`);
    assert.ok(oldIntact(col) && noOverwritten(col), `${mode}: old pack left in place`);
    assert.ok(/\.staging/.test(seen.exportOpts ? seen.exportOpts.outRoot : '.staging'), `${mode}: Blender wrote into staging`);
    if (['checks', 'ok-failedchecks', 'ok-error'].includes(mode)) assert.ok(r.stagedPackDir && fs.existsSync(path.join(r.stagedPackDir, 'NEW_MARKER.txt')), 'check-failed run kept in staging for inspection');
    else assert.ok(!fs.existsSync(path.join(col, 'exports', '.staging')), `${mode}: staging cleaned up`);
    if (mode.startsWith('cancel')) assert.ok(r.cancelled && r.error === 'Export cancelled', 'cancel reported');
    assert.ok(!seen.assigned, `${mode}: name not reassigned`);
    if (mode === 'fail') assert.ok(r.logPath === path.join(col, 'exports', 'garryoak_01_log.txt') && fs.existsSync(r.logPath) && r.error.includes(r.logPath), 'failed run log kept next to the old pack');
  }
  {
    // cancelled via the main-process flag (tree:cancelExport)
    const col = mkCollection('m_cancelflag', baseParams());
    oldPack(col);
    const { d } = deps('fail', { isCancelled: () => true });
    const r = await runTreeExport(req(col), d);
    assert.ok(r.cancelled && oldIntact(col) && noOverwritten(col), 'cancel flag: old pack left in place');
  }
  // success: old pack moved aside afterwards, new pack in place, JSON repointed
  {
    const col = mkCollection('ok', baseParams());
    const old = oldPack(col);
    const { d, seen } = deps('ok');
    const r = await runTreeExport(req(col), d);
    assert.ok(r.ok, r.error);
    assert.ok(fs.existsSync(path.join(old, 'NEW_MARKER.txt')) && !fs.existsSync(path.join(old, 'OLD_MARKER.txt')), 'new pack in place');
    const ow = fs.readdirSync(path.join(col, 'exports', '.overwritten'));
    assert.ok(ow.length === 1 && fs.existsSync(path.join(col, 'exports', '.overwritten', ow[0], 'OLD_MARKER.txt')), 'old pack in .overwritten');
    assert.strictEqual(r.packDir, old, 'packDir points at the final folder');
    const mf = JSON.parse(fs.readFileSync(path.join(old, 'manifest.json'), 'utf8'));
    assert.ok(mf.pack_dir === old && !JSON.stringify(mf).includes('.staging'), 'manifest repointed');
    assert.ok(!fs.existsSync(path.join(col, 'exports', '.staging')), 'staging removed');
    assert.ok(seen.assigned === 'garryoak_01' && seen.cleared);
  }
  // final move fails -> old pack rolled back
  {
    const col = mkCollection('rollback', baseParams());
    oldPack(col);
    let n = 0;
    const { d } = deps('ok', { rename: async (a, b) => { n++; if (n === 2) throw new Error('EPERM (locked)'); return fsp.rename(a, b); } });
    const r = await runTreeExport(req(col), d);
    assert.ok(!r.ok && /moved back/.test(r.error), `rollback reported: ${r.error}`);
    assert.ok(oldIntact(col), 'rollback: old pack back in place');
    assert.ok(r.stagedPackDir && fs.existsSync(path.join(r.stagedPackDir, 'NEW_MARKER.txt')), 'rollback: new run kept in staging');
  }
  // legacy "Lowercase on export": the mixed-case pack is only moved after success
  {
    const col = mkCollection('legacyfail', baseParams());
    oldPack(col, 'GarryOak_01');
    const { d } = deps('fail', { planExportName: async () => ({ name: 'GarryOak_01', isNew: false }) });
    const r = await runTreeExport(req(col, { exportName: null, overwrite: false, lowercaseLegacy: true }), d);
    assert.ok(!r.ok && oldIntact(col, 'GarryOak_01') && noOverwritten(col), 'legacy lowercase: failed run keeps the old pack');
    const { d: d2 } = deps('ok', { planExportName: async () => ({ name: 'GarryOak_01', isNew: false }) });
    const r2 = await runTreeExport(req(col, { exportName: null, overwrite: false, lowercaseLegacy: true }), d2);
    assert.ok(r2.ok && r2.legacyName.renamed && fs.existsSync(path.join(col, 'exports', 'garryoak_01', 'NEW_MARKER.txt')), 'legacy lowercase: renamed after success');
    assert.ok(fs.readdirSync(path.join(col, 'exports', '.overwritten')).some((x) => x.startsWith('GarryOak_01_')), 'legacy pack in .overwritten');
  }
  // FBX: absolute texture paths repointed from .staging to the final pack folder (normal exports hold absolute paths there)
  {
    const col = mkCollection('fbx', baseParams());
    const old = oldPack(col);
    const { d } = deps('fbx');
    const r = await runTreeExport(req(col), d);
    assert.ok(r.ok, r.error);
    const abs = fbxPaths.absolutePaths(fs.readFileSync(path.join(old, 'garryoak_01_lod2.fbx'))).filter((x) => /\.tga$/i.test(x));
    assert.ok(abs.length === 7 && abs.every((x) => x.replace(/\\/g, '/').startsWith(old.replace(/\\/g, '/') + '/')), `FBX paths point at the final folder: ${abs[0]}`);
    assert.ok(!abs.some((x) => /\.staging/.test(x)) && r.fbxRepointed.strings === 7 && r.fbxRepointed.files === 1, 'no .staging left in the FBX');
    // 0.1.70: export_log.txt names the final pack folder, not .staging
    const lg = fs.readFileSync(path.join(old, 'export_log.txt'), 'utf8');
    assert.ok(!/\.staging/.test(lg), `export_log.txt has no .staging path: ${lg}`);
    assert.ok(lg.includes(`pack ${old}`) && lg.includes(JSON.stringify(old)) && lg.includes(`fwd ${old.replace(/\\/g, '/')}`) && lg.trim().endsWith(`--- pack folder: ${old} ---`), 'export_log.txt points at the final pack folder');
  }
  // FBX rewriter: an unchanged tree re-serialises byte-for-byte
  {
    const b = fs.readFileSync(path.join(__dirname, 'fixtures', 'fbx_staging_lod2.fbx'));
    assert.strictEqual(Buffer.compare(fbxPaths.serialize(fbxPaths.parse(b)), b), 0, 'FBX round trip is byte-identical');
  }
  // locked old pack: "not moved", no empty .overwritten, run kept in staging
  {
    const col = mkCollection('locked', baseParams());
    oldPack(col);
    const { d } = deps('ok', { rename: async () => { const e = new Error('EPERM: operation not permitted'); throw e; } });
    const r = await runTreeExport(req(col), d);
    assert.ok(!r.ok && /old pack was not moved/.test(r.error) && !/moved back/.test(r.error), `locked message: ${r.error}`);
    assert.ok(!fs.existsSync(path.join(col, 'exports', '.overwritten')), 'no empty .overwritten left');
    assert.ok(oldIntact(col) && r.stagedPackDir && fs.existsSync(path.join(path.dirname(r.stagedPackDir), failedRuns.MARKER)), 'old pack in place, run kept (marked)');
  }
  // auto-prune: newest N marked runs in .staging, unmarked folders never touched, 0 = never
  {
    const col = mkCollection('prune', baseParams());
    oldPack(col);
    const st = path.join(col, 'exports', '.staging');
    fs.mkdirSync(path.join(st, 'not_ours'), { recursive: true });
    let t = Date.parse('2026-11-18T10:00:00Z');
    for (let i = 0; i < 5; i++) {
      const { d } = deps('checks', { now: () => new Date((t += 60000)), failedRunsKeep: () => 3 });
      await runTreeExport(req(col), d);
      await new Promise((res) => setTimeout(res, 5));
    }
    const runs = await failedRuns.listRuns(st);
    assert.strictEqual(runs.length, 3, `kept the newest 3 marked runs (${runs.length})`);
    assert.ok(fs.existsSync(path.join(st, 'not_ours')), 'unmarked folder untouched');
    const { d: d0 } = deps('checks', { now: () => new Date((t += 60000)), failedRunsKeep: () => 0 });
    await runTreeExport(req(col), d0);
    assert.strictEqual((await failedRuns.listRuns(st)).length, 4, 'keep 0 = never auto-prune');
    const cleared = await failedRuns.clearRuns([st]);
    assert.ok(cleared.length === 4 && (await failedRuns.listRuns(st)).length === 0 && fs.existsSync(path.join(st, 'not_ours')), 'Clear failed runs removes marked runs only');
    assert.ok(oldIntact(col), 'old pack untouched by pruning');
  }
  console.log('test-tree-export-flow: OK (placeholders for missing bark/leaf/branch + nrm/mga/moss, shade bake skips missing sources, blocked/failed/thrown/cancelled/check-failed keep the old pack, success moves it after, rollback, legacy lowercase; 0.1.69: success needs no failed checks, FBX paths repointed + byte-identical round trip, locked pack not moved, marked auto-prune/clear)');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
