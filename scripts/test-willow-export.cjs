// Weeping willow headless export QA (exporter v2.9.5; 0.1.85 adds the LOD1 crown-width check and temp cleanup; 0.1.86 multi-strand
// cards, overdraw guard, LOD1 coverage match and the plain-card leaf composite). Needs Blender 5.2.  node scripts/test-willow-export.cjs [blender.exe]
// young / mature / old_growth x seeds 1-2 into a temp folder (never the mod or game folders). Per pack: manifest ok,
// willow_v290 pass (LOD0 <= budget, LOD1 <= budget x lod_ratios[1], LOD1 inside LOD0 radius +3% / top +-2%, strands above
// ground), branch_base_attached + foliage_attached pass (no floating limbs / strands), LOD2 = 8-tri impostor, crown width
// within 6%. 0.1.86: mature / old growth use multi-strand cards (strands > cards), LOD0 side card layers <= 18, LOD1 est. opaque
// fraction within 0.05 of LOD0 (mature / old growth; young saplings keep the 0.1.85 single-strand build), no see-through strand triangles; a plain twig card as leaf_texture is composited (file_composite).
// 0.1.86b / v2.9.3 (Tester: old growth seed 3 had 1 inward LOD0 limb face): bark_normals_outward must pass on every LOD, and a
// seed sweep (WILLOW_SWEEP, default 1-20; seeds 1-2 come from the main loop) exports every age in parallel (WILLOW_JOBS, default 3)
// and requires ok / no failed checks / bark normals / willow_v290 / LOD1 crown width on each pack. WILLOW_SWEEP=0 runs only old growth seed 3.
// v2.9.4 (Tester: twig-image strands cut flat at the free end): manifest willow.atlas.free_end_edge_opaque = max over the 8
// strand tiles of the opaque share (alpha > 0.5) in the outermost 4 rows at the free end. Composited packs (the plain card,
// and Darcy's twig image if present: WILLOW_TWIG overrides the path, WILLOW_TWIG=0 skips) must be <= 0.04 with the source
// file unchanged; procedural packs are reported only (the built-in atlas measures ~0.11 on this 4-row metric).
// v2.9.5: tall young strand cards (ground crops the free end) must not hard-fail vflip when the flipped score is worse,
// and a mature LOD1 crown that clears the axis extremes must still sit inside the LOD0 trunk-axis radius.
// Determinism: mature seed 1 exported twice -> identical manifest (minus paths/time) and identical textures.
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const { spawnSync, spawn } = require('node:child_process');
const root = path.join(__dirname, '..');
const blender = process.argv[2] || process.env.BLENDER || 'C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe';
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tl_willow_test_'));
const run = (age, seed, name, extra = []) => {
  const r = spawnSync(blender, ['-b', '--factory-startup', '-P', 'export_tree.py', '--', '--species', 'weeping_willow', '--age-class', age, '--seed', String(seed), '--name', name, '--out', out, '--no-previews', ...extra],
    { cwd: path.join(root, 'tree_exporter'), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  assert.equal(r.status, 0, `${name}: blender exit ${r.status}\n${String(r.stdout).slice(-2000)}${String(r.stderr).slice(-1000)}`);
  return JSON.parse(fs.readFileSync(path.join(out, name, 'manifest.json'), 'utf8'));
};
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const h = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const rows = [];
for (const age of ['young', 'mature', 'old_growth']) for (const seed of [1, 2]) {
  const name = `ww_${age}_${seed}`, m = run(age, seed, name), w = m.willow, c = m.checks;
  ok(m.ok === true && m.failed_checks.length === 0, `${name}: ok (failed ${m.failed_checks})`);
  ok(c.willow_v290.status === 'pass' && c.willow_v290.budgets.ok && c.willow_v290.bounds.ok && c.willow_v290.strands_above_ground.ok, `${name}: willow_v290 budgets/bounds/ground`);
  ok(c.branch_base_attached.status === 'pass' && c.foliage_attached.status === 'pass', `${name}: no floating limbs or strands`);
  ok(c.bark_normals_outward && c.bark_normals_outward.ok === true, `${name}: bark faces outward (${JSON.stringify(c.bark_normals_outward && c.bark_normals_outward.lod0)})`);
  ok(m.tris.lod0 <= m.tri_budget && m.tris.lod2 === 8 && m.tris.lod1 < m.tris.lod0, `${name}: LOD chain ${JSON.stringify(m.tris)}`);
  ok(Math.abs(m.crown_width_built_m / m.crown_width_requested_m - 1) < 0.06, `${name}: crown width ${m.crown_width_built_m} vs ${m.crown_width_requested_m}`);
  ok(w.lod0.strand_chains > 0 && w.lod1.panel_cards > 0, `${name}: strands present`);
  const cw = c.willow_v290.crown_width;   // 0.1.85 (Tester): LOD1 curtain-panel crown was 6-15% narrower than LOD0
  ok(cw && cw.lod1_over_lod0.every((r) => Math.abs(r - 1) <= 0.03), `${name}: LOD1 crown width within 3% of LOD0 (X/Y ${cw && cw.lod0_xy_m} -> ${cw && cw.lod1_xy_m})`);
  const od0 = w.lod0.overdraw.summary, od1 = w.lod1.overdraw.summary;   // 0.1.86 (Darcy: fuller curtain at the same tris)
  if (age !== 'young') ok(w.multi_strand && w.multi_strand.on && w.lod0.strands > w.lod0.strand_cards, `${name}: multi-strand cards (${w.lod0.strands} strands on ${w.lod0.strand_cards} cards)`);
  ok(od0.side_mean_layers <= 18, `${name}: LOD0 overdraw ${od0.side_mean_layers} side layers (guard ${w.multi_strand && w.multi_strand.od_max_side_layers})`);
  if (age !== 'young') ok(Math.abs(od1.side_est_opaque_frac - od0.side_est_opaque_frac) <= 0.05, `${name}: LOD1 coverage ${od1.side_est_opaque_frac} vs LOD0 ${od0.side_est_opaque_frac}`);
  ok(w.lod0.tri_alpha && w.lod0.tri_alpha.see_through_tris === 0, `${name}: no see-through strand triangles (${JSON.stringify(w.lod0.tri_alpha)})`);
  ok(typeof w.atlas.free_end_edge_opaque === 'number', `${name}: free-end edge alpha reported`);
  rows.push(`${name}: LOD0 ${m.tris.lod0} (${w.lod0.strand_chains} strands/${w.lod0.strand_cards} cards) LOD1 ${m.tris.lod1} (${w.lod1.panel_cards} panels) LOD2 ${m.tris.lod2}; crown X/Y LOD0 ${cw.lod0_xy_m.join('/')} m, LOD1 ${cw.lod1_xy_m.join('/')} m (${cw.lod1_over_lod0.join('/')}); strands ${w.lod0.strands} k-level ${w.multi_strand.k_level}; side layers L0 ${od0.side_mean_layers} est. opaque L0/L1 ${od0.side_est_opaque_frac}/${od1.side_est_opaque_frac}; free-end edge ${w.atlas.free_end_edge_opaque} (procedural, info)`);
}
{ // 0.1.86: plain twig card (no willow_strand meta) -> strand atlas composited from it, not the procedural stand-in
  const card = path.join(out, 'card', 'plain_twig.png');
  const g = spawnSync(blender, ['-b', '--factory-startup', '--python', 'twig_spray.py', '--', '--out', card, '--species', 'red_alder', '--grid', '1', '1', '--res', '512'],
    { cwd: path.join(root, 'tree_exporter'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  assert.equal(g.status, 0, `twig card: ${String(g.stdout).slice(-1500)}`);
  const pj = path.join(out, 'card', 'params.json');
  fs.writeFileSync(pj, JSON.stringify({ species: 'weeping_willow', age_class: 'old_growth', leaf_fullness: 0.71, leaf_texture: card }));
  const before = h(card);
  const m = run('old_growth', 1, 'ww_card', ['--params', pj]), w = m.willow;
  ok(m.ok === true && m.checks.willow_v290.status === 'pass', `ww_card: ok (failed ${m.failed_checks})`);
  ok(w.leaf_source && w.leaf_source.kind === 'file_composite' && w.leaf_source.stand_in === false, `ww_card: leaf composited from the card (${JSON.stringify(w.leaf_source)})`);
  ok(h(card) === before, 'ww_card: source card unchanged');
  ok(w.atlas.free_end_edge_opaque <= 0.04, `ww_card: free-end edge alpha ${w.atlas.free_end_edge_opaque} <= 0.04 (v2.9.4)`);
  rows.push(`ww_card: LOD0 ${m.tris.lod0} LOD1 ${m.tris.lod1}; leaf ${w.leaf_source.kind} (${w.leaf_source.generator}); est. opaque L0 ${w.lod0.overdraw.summary.side_est_opaque_frac}; free-end edge ${w.atlas.free_end_edge_opaque}`);
}
{ // v2.9.4: Darcy's own twig image (read only) composited into strands -> no leaf cut flat at the free end
  const twig = process.env.WILLOW_TWIG || '';
  if (twig !== '0' && fs.existsSync(twig)) {
    const pj = path.join(out, 'twig_params.json');
    fs.writeFileSync(pj, JSON.stringify({ species: 'weeping_willow', age_class: 'old_growth', leaf_fullness: 0.71, leaf_texture: twig }));
    const before = h(twig);
    const m = run('old_growth', 1, 'ww_twig', ['--params', pj]), w = m.willow;
    ok(m.ok === true && m.failed_checks.length === 0, `ww_twig: ok (failed ${m.failed_checks})`);
    ok(w.leaf_source && w.leaf_source.kind === 'file_composite', `ww_twig: leaf composited from the twig image (${w.leaf_source && w.leaf_source.kind})`);
    ok(w.atlas.free_end_edge_opaque <= 0.04, `ww_twig: free-end edge alpha ${w.atlas.free_end_edge_opaque} <= 0.04`);
    ok(h(twig) === before, 'ww_twig: twig image unchanged');
    rows.push(`ww_twig: LOD0 ${m.tris.lod0} LOD1 ${m.tris.lod1}; leaf ${w.leaf_source.kind}; coverage ${w.atlas.tile_alpha_coverage}; free-end edge ${w.atlas.free_end_edge_opaque}`);
  } else rows.push(`ww_twig: skipped (${twig === '0' ? 'WILLOW_TWIG=0' : 'twig image not found'})`);
}
{ // v2.9.5: the three packs that hard-failed on 2026-11-30 (twig image, read only)
  const twig = process.env.WILLOW_TWIG || '';
  if (twig !== '0' && fs.existsSync(twig)) {
    const before = h(twig);
    const cases = [
      ['young', 268209, 6.9, 4.0931904],
      ['young', 743993, 6.2, 4.203414],
      ['mature', 657448, 12.2, 11.50704],
    ];
    for (const [age, seed, height, crown] of cases) {
      const name = `v295_${age}_${seed}`;
      const pj = path.join(out, `${name}.json`);
      fs.writeFileSync(pj, JSON.stringify({ species: 'weeping_willow', age_class: age, seed, height_m: height, crown_width_m: crown, leaf_texture: twig, seed_variance: 0.05, height_jitter: false, leaf_fullness: 0.5, branch_density: 0.5 }));
      const m = run(age, seed, name, ['--params', pj, '--height-m', String(height), '--crown-width-m', String(crown)]);
      const leaf = Object.entries(m.checks.vflip_check).find(([k]) => k.endsWith('leaf_alb.tga'));
      ok(m.ok === true && m.failed_checks.length === 0, `${name}: ok (failed ${m.failed_checks})`);
      ok(m.checks.vflip_all_pass === true && leaf && leaf[1].status !== 'fail', `${name}: leaf albedo ${leaf && leaf[1].status} as ${leaf && leaf[1].as_written} flipped ${leaf && leaf[1].if_vflipped}`);
      if (leaf && leaf[1].as_written != null && leaf[1].as_written < 0.9) ok(leaf[1].if_vflipped <= leaf[1].as_written, `${name}: weak score is upright`);
      ok(m.checks.willow_v290.bounds.ok === true, `${name}: LOD1 radius ${m.checks.willow_v290.bounds.lod1_r_max_m} vs LOD0 ${m.checks.willow_v290.bounds.lod0_r_max_m}`);
      ok(m.checks.willow_v290.crown_width.lod1_over_lod0.every((r) => Math.abs(r - 1) <= 0.03), `${name}: LOD1 crown width ${m.checks.willow_v290.crown_width.lod1_over_lod0}`);
      rows.push(`${name}: vflip ${m.checks.vflip_status} leaf ${leaf && leaf[1].status} ${leaf && leaf[1].as_written}/${leaf && leaf[1].if_vflipped}; r ${m.checks.willow_v290.bounds.lod0_r_max_m}/${m.checks.willow_v290.bounds.lod1_r_max_m}; tris ${m.tris.lod0}/${m.tris.lod1}/${m.tris.lod2}`);
    }
    ok(h(twig) === before, 'v2.9.5: twig image unchanged');
  } else rows.push('v295 known seeds: skipped (twig image not found)');
}
const a = run('mature', 1, 'det_a'), b = run('mature', 1, 'det_b');
const sweepSpec = process.env.WILLOW_SWEEP ?? '1-20';
const sweepDone = (async () => {   // v2.9.3: seed sweep, all ages (old growth seed 3 = the 0.1.86 inward-face regression)
  const [s0, s1] = sweepSpec === '0' ? [3, 3] : sweepSpec.split('-').map(Number);
  const jobs = [];
  if (sweepSpec !== '0') for (const age of ['young', 'mature', 'old_growth']) for (let s = s0; s <= (s1 || s0); s++) if (s > 2) jobs.push([age, s]);
  if (!jobs.some(([a_, s_]) => a_ === 'old_growth' && s_ === 3)) jobs.push(['old_growth', 3]);   // the 0.1.86 regression seed, always
  const runAsync = (age, seed, name) => new Promise((res) => {
    const p = spawn(blender, ['-b', '--factory-startup', '-P', 'export_tree.py', '--', '--species', 'weeping_willow', '--age-class', age, '--seed', String(seed), '--name', name, '--out', out, '--no-previews'],
      { cwd: path.join(root, 'tree_exporter'), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    p.on('close', (code) => res({ code, err }));
  });
  const res = {}; let i = 0, refined = 0;
  const worker = async () => {
    while (i < jobs.length) {
      const [age, seed] = jobs[i++]; const name = `sw_${age}_${seed}`;
      const r = await runAsync(age, seed, name);
      assert.equal(r.code, 0, `${name}: blender exit ${r.code}\n${r.err}`);
      const m = JSON.parse(fs.readFileSync(path.join(out, name, 'manifest.json'), 'utf8')), c = m.checks;
      ok(m.ok === true && m.failed_checks.length === 0, `${name}: ok (failed ${m.failed_checks})`);
      ok(c.bark_normals_outward && c.bark_normals_outward.ok === true, `${name}: bark faces outward (${JSON.stringify(c.bark_normals_outward && c.bark_normals_outward.lod0)})`);
      ok(c.willow_v290.status === 'pass' && c.willow_v290.crown_width.lod1_over_lod0.every((x) => Math.abs(x - 1) <= 0.03), `${name}: willow_v290 + LOD1 crown width`);
      ok(m.tris.lod0 <= m.tri_budget && m.tris.lod2 === 8, `${name}: tris ${JSON.stringify(m.tris)}`);
      ok(typeof m.willow.atlas.free_end_edge_opaque === 'number', `${name}: free-end edge alpha reported`);
      refined += (m.willow.lod0.wood_fold_refined || []).length;
      res[age] = (res[age] || 0) + 1;
      fs.rmSync(path.join(out, name), { recursive: true, force: true });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Number(process.env.WILLOW_JOBS || 3)) }, worker));
  return `sweep ${sweepSpec === '0' ? 'old growth seed 3 only' : `seeds ${s0}-${s1 || s0} (1-2 above)`}: ${Object.entries(res).map(([k, v]) => `${k} ${v + 2}`).join(', ')} packs pass; limb tubes refined at a tight arch: ${refined}`;
})();
const norm = (m) => JSON.stringify({ ...m, name: 0, pack_dir: 0, params: 0, elapsed_s: 0, files: 0, fbx: 0, previews: 0, textures: 0, materials: 0 }).replace(/det_[ab]/g, 'det');
ok(norm(a) === norm(b), 'determinism: same seed -> same manifest');
for (const f of fs.readdirSync(path.join(out, 'det_a')).filter((x) => x.endsWith('.tga')))
  ok(h(path.join(out, 'det_a', f)) === h(path.join(out, 'det_b', f.replace('det_a', 'det_b'))), `determinism: ${f}`);
sweepDone.then((msg) => {
  console.log(rows.join('\n'));
  console.log(msg);
  // 0.1.85: passing runs remove their temp packs (KEEP_PACKS=1 keeps them); a failing run keeps them for inspection.
  if (process.env.KEEP_PACKS === '1') console.log(`test-willow-export: OK (${n} checks; packs kept in ${out})`);
  else { fs.rmSync(out, { recursive: true, force: true }); console.log(`test-willow-export: OK (${n} checks; temp packs removed)`); }
}, (e) => { console.error(e); console.error(`test-willow-export: FAILED (packs kept in ${out})`); process.exit(1); });
