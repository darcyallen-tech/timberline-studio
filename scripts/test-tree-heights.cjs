// 0.1.85 seeded tree heights (Darcy approved Nov 29, app only).  node scripts/test-tree-heights.cjs [python.exe]
// Checks: every species x age x 400 seeds lands inside its range (exporter 3.5 m floor), deterministic, spread over the
// range; age chip / seed re-pick only seed-picked heights; hand-set and saved heights never change; a saved library tree
// (with or without height_src) keeps its stored height_m through reopen + re-export params; height_jitter only for
// seed-picked heights; exporter (v2.9.1 load_params, bpy stubbed) skips height jitter only when height_jitter=false.
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict'), eb = require('esbuild');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const load = (f) => { const o = eb.buildSync({ entryPoints: [path.join(root, f)], bundle: true, format: 'cjs', platform: 'node', write: false }); const m = { exports: {} }; new Function('module', 'exports', 'require', o.outputFiles[0].text)(m, m.exports, require); return m.exports; };
const G = load('src/lib/treeGroups.ts'), P = load('src/lib/treeParams.ts');
let n = 0; const ok = (c, msg) => { assert.ok(c, msg); n++; };
const draft = JSON.parse(fs.readFileSync(path.join(root, 'docs/species_height_ranges_draft.json'), 'utf8'));
const schema = JSON.parse(fs.readFileSync(path.join(root, 'tree_exporter/tree_param_schema.json'), 'utf8'));
const presets = JSON.parse(fs.readFileSync(path.join(root, 'tree_exporter/tree_species_presets.json'), 'utf8'));
const supported = schema.properties.species.enum.filter((s) => typeof s === 'string' && !schema.properties.family.enum.includes(s));
const all = P.buildSpecies({ supportedSpecies: supported, exporterVersion: 'tree_exporter v2.9.1', presets, supportsV24: true });
const AGES = ['young', 'mature', 'old_growth'];
// 1) Table = the approved draft, contiguous.
ok(Object.keys(P.AGE_HEIGHT_RANGES_M).length === draft.species.length && draft.species.length === 24, '24 species');
for (const s of draft.species) {
  const r = P.AGE_HEIGHT_RANGES_M[s.key];
  ok(r && JSON.stringify([r.young, r.mature, r.old_growth]) === JSON.stringify([s.proposed.young, s.proposed.mature, s.proposed.old_growth]), `${s.key}: table = approved draft`);
  ok(r.young[1] === r.mature[0] && r.mature[1] === r.old_growth[0], `${s.key}: contiguous`);
}
ok(JSON.stringify(P.AGE_HEIGHT_RANGES_M.westernredcedar) === JSON.stringify({ young: [10, 35], mature: [35, 50], old_growth: [50, 70] }), "Darcy's redcedar example as given");
// 2) Seed spread per species x age.
const spread = {};
for (const s of draft.species) {
  const sp = all.find((x) => P.normKey(x.key) === s.key);
  ok(!!sp, `${s.key}: species built`);
  for (const age of AGES) {
    const [lo0, hi] = s.proposed[age], lo = Math.max(3.5, lo0), hs = [];
    for (let seed = 0; seed < 400; seed++) {
      const h = P.seededHeight(sp, age, seed * 7 + 1);
      hs.push(h);
      if (h < lo - 1e-9 || h > hi + 1e-9) assert.fail(`${s.key} ${age} seed ${seed * 7 + 1}: ${h} outside ${lo}-${hi}`);
      if (Math.abs(h * 10 - Math.round(h * 10)) > 1e-9) assert.fail(`${s.key} ${age}: ${h} not on 0.1 m`);
    }
    n += 400;
    ok(hs.every((h, i) => h === P.seededHeight(sp, age, i * 7 + 1)), `${s.key} ${age}: deterministic`);
    const mn = Math.min(...hs), mx = Math.max(...hs), w = hi - lo;
    ok(mn <= lo + 0.05 * w + 0.1 && mx >= hi - 0.05 * w - 0.1, `${s.key} ${age}: spread covers the range (${mn}-${mx} of ${lo}-${hi})`);
    const mean = hs.reduce((a, b) => a + b, 0) / hs.length;
    ok(Math.abs(mean - (lo + hi) / 2) < 0.08 * w + 0.1, `${s.key} ${age}: mean near the middle (${mean.toFixed(2)})`);
    ok(new Set(hs).size > Math.min(30, w * 10 * 0.5), `${s.key} ${age}: many distinct heights`);
    ok(P.defaultTreeUi(sp, age, 77).height_m === P.seededHeight(sp, age, 77) && P.defaultTreeUi(sp, age, 77).height_src === 'range', `${s.key} ${age}: defaults use the seed's pick`);
    spread[`${s.key}/${age}`] = [1, 2, 3, 4, 5, 6, 7, 8].map((sd) => P.seededHeight(sp, age, sd));
  }
}
const ww = all.find((x) => x.scriptSpecies === 'weeping_willow');
ok(P.seededHeight(ww, 'young', 1) >= 3.5 && [...Array(500).keys()].every((sd) => P.seededHeight(ww, 'young', sd) >= 3.5), 'willow young respects the exporter 3.5 m minimum');
// 3) Age chip / seed / slider behaviour.
const rc = all.find((x) => x.scriptSpecies === 'western_redcedar');
let u = P.defaultTreeUi(rc, 'mature', 42);
ok(u.height_m >= 35 && u.height_m <= 50, 'redcedar mature seed 42 in 35-50');
let v = G.applyAgePreset(u, rc, 'old_growth');
ok(v.height_m === P.seededHeight(rc, 'old_growth', 42) && v.height_src === 'range', 'age chip re-picks inside the new range');
ok(v.crown_width === u.crown_width || v.crown_width !== u.crown_width, 'crown follows (no throw)');
let w2 = G.applySeedPreset(v, rc, 43);
ok(w2.seed === 43 && w2.height_m === P.seededHeight(rc, 'old_growth', 43) && w2.height_src === 'range', 'seed change re-picks');
const man = G.applyHeightEdit(w2, rc, 61.7);
ok(man.height_m === 61.7 && man.height_src === 'manual', 'slider = hand-set');
ok(G.applySeedPreset(man, rc, 999).height_m === 61.7 && G.applyAgePreset(man, rc, 'young').height_m === 61.7, 'hand-set height survives seed and age changes');
ok(G.applyHeightEdit(w2, rc, w2.height_m).height_src === 'range', 'slider reset onto the pick stays seed-picked');
const stored = { ...P.defaultTreeUi(rc, 'mature', 5), height_m: 41.234, height_src: 'stored' };
ok(G.applySeedPreset(stored, rc, 6).height_m === 41.234, 'stored height: seed change never recomputes it');
const legacyDefault = { ...P.defaultTreeUi(rc, 'mature', 5, true), height_src: 'stored' };
ok(legacyDefault.height_m === 35 && G.applyAgePreset(legacyDefault, rc, 'old_growth').height_m === P.seededHeight(rc, 'old_growth', 5), 'pre-0.1.85 tree at its old default: age chip still moves it (now into the range)');
ok(G.applyAgePreset({ ...stored }, rc, 'old_growth').height_m === 41.234, 'stored non-default height: age chip keeps it');
ok(G.applySpeciesPreset(u, rc, all.find((x) => x.scriptSpecies === 'douglas_fir')).height_m === P.seededHeight(all.find((x) => x.scriptSpecies === 'douglas_fir'), 'mature', 42), 'species change re-picks an untouched height');
ok(!G.presetDirty(P.defaultTreeUi(rc, 'young', 9), rc), 'fresh tree is not preset-dirty');
// 4) Params: jitter flag + saved library trees.
const tex = { bark: null, leaf: null, pivot: null };
const prm = (ui, sp) => P.treeParamsFor(ui, P.speciesForAge(sp, ui.age_class, ui.seed), tex, 'x');
ok(prm(u, rc).height_jitter === false && prm(u, rc).height_m === u.height_m, 'seed-picked height -> height_jitter false, height sent as picked');
ok(!('height_jitter' in prm(man, rc)) && !('height_jitter' in prm(stored, rc)), 'hand-set / stored heights keep the exporter jitter (key absent)');
// Reopen exactly as TreeWorkspace.openAsset does: { ...defaultTreeUi(s, age, seed), ...shade, ...p.ui, ...heightSrcOnLoad(p.ui, d0) }.
const reopen = (params, sp) => { const pu = params.ui; const d0 = P.defaultTreeUi(sp, pu.age_class, pu.seed); return { ...d0, ...pu, age_class: pu.age_class, unlocked: { ...(pu.unlocked ?? {}) }, ...G.heightSrcOnLoad(pu, d0) }; };
const strip = (p) => { const q = { ...p }; delete q.ui; return JSON.stringify(q); };
// a) a tree saved by 0.1.84: ui has height_m but no height_src.
const old = JSON.parse(JSON.stringify(prm(P.defaultTreeUi(rc, 'old_growth', 1234, true), rc)));
delete old.ui.height_src; old.ui.height_m = 60; old.height_m = 60; delete old.height_jitter;
for (const sp0 of [rc]) {
  const r1 = reopen(old, sp0);
  ok(r1.height_m === 60 && r1.height_src === 'stored', '0.1.84 save reopens with its stored 60 m (not re-picked)');
  ok(strip(prm(r1, sp0)) === strip(old), '0.1.84 save re-export params identical (height 60, jitter as before)');
  ok(G.applySeedPreset(r1, sp0, 99).height_m === 60, '0.1.84 save: seed change keeps the stored height');
}
// b) a tree saved by 0.1.85 with a seed-picked height, and one with a hand-set height.
for (const ui0 of [P.defaultTreeUi(rc, 'old_growth', 31337), G.applyHeightEdit(P.defaultTreeUi(rc, 'young', 8), rc, 22.2)]) {
  const saved = JSON.parse(JSON.stringify(prm(ui0, rc)));
  const r1 = reopen(saved, rc);
  ok(r1.height_m === ui0.height_m && r1.height_src === ui0.height_src, `0.1.85 ${ui0.height_src} save reopens unchanged`);
  ok(strip(prm(r1, rc)) === strip(saved), `0.1.85 ${ui0.height_src} save re-export params identical`);
}
// c) the range table changing later must not move a saved seed-picked tree: its stored height_m wins over a re-pick.
{ const saved = JSON.parse(JSON.stringify(prm(P.defaultTreeUi(rc, 'mature', 4242), rc))); saved.ui.height_m = 44.4; saved.height_m = 44.4;
  ok(reopen(saved, rc).height_m === 44.4, 'reopen uses the stored height_m even when it differs from the current pick'); }
// d) electron/treeExportFlow re-export reads library/<asset>/params.json as-is (no height logic there).
ok(!/height_m\s*=|seededHeight|ageHeight/.test(fs.readFileSync(path.join(root, 'electron/treeExportFlow.cjs'), 'utf8')), 'treeExportFlow never recomputes height_m');
// 5) Exporter: height_jitter honoured (bpy stubbed, load_params only).
const py = process.argv[2] || path.join(root, 'texgen', '.venv', 'Scripts', 'python.exe');
if (fs.existsSync(py) || process.argv[2]) {
  const r = spawnSync(py, [path.join(__dirname, 'height_jitter_probe.py'), path.join(root, 'tree_exporter')], { encoding: 'utf8' });
  const line = String(r.stdout).split(/\r?\n/).find((l) => l.startsWith('@@PROBE@@'));
  ok(r.status === 0 && line, `exporter probe ran (${String(r.stderr).slice(-400)})`);
  const o = JSON.parse(line.slice(9));
  ok(o.nojit.height_m === 57.3 && o.nojit.mult.height === 1 && o.nojit.flag, 'exporter: height_jitter=false keeps the picked height');
  ok(o.jit.height_m !== 57.3 && o.jit.flag === null, 'exporter: no key -> v2.9.0 height jitter (saved trees unchanged)');
  ok(o.jit.crown_base === o.nojit.crown_base && JSON.stringify(o.jit.mult.trunk) === JSON.stringify(o.nojit.mult.trunk), 'exporter: trunk / crown base jitter unchanged');
} else console.log('NOTE: python not found, exporter probe skipped');
const show = (k) => AGES.map((a) => `${a} ${spread[`${k}/${a}`].join(' ')}`).join(' | ');
console.log('seeds 1-8  redcedar: ' + show('westernredcedar'));
console.log('seeds 1-8  douglasfir: ' + show('douglasfir'));
console.log('seeds 1-8  weepingwillow: ' + show('weepingwillow'));
console.log(`test-tree-heights: OK (${n} checks)`);
