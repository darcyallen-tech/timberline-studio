'use strict';
/**
 * Grass layer tests (no Electron, no Blender): node scripts/test-grass.cjs [path/to/original/grassBuild.cjs]
 *  1. Legacy grid layout draws byte-identical maps to the original builder when one is given (pre-0.1.62 file).
 *  2. Every preset (strip, 1024): bleed 0 cross-region texels, all 9 width bands pass the alpha cut, DDS BC3/BC5/BC1/BC1
 *     with a full mip chain (11 at 1024), end_ok.
 *  3. Ground line: every width band roots on the sheet bottom (<= 4 px) before the TF3 flip.
 *  6. TF3 orientation (0.1.62): game maps are the upright maps flipped vertically, normal green inverted, roots on the
 *     file's top edge, tall regions fill ~87% of the height, square vanilla-like cards, no tile/grid wording in the lua.
 *  4. Region density order Haida Gwaii > Cariboo > Kootenay > Okanagan > 0, thins with elevation, never bare.
 *  5. Slot lua: all four texture paths are relative tex/<slot>_*.dds in the slot's own folder.
 */
const path = require('node:path');
const crypto = require('node:crypto');
const g = require(path.join(__dirname, '..', 'electron', 'grassBuild.cjs'));
let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };
const h = (b) => crypto.createHash('md5').update(b).digest('hex').slice(0, 12);

const orig = process.argv[2];
if (orig) {
  const O = require(path.resolve(orig));
  for (const id of ['balsamroot', 'cariboo']) {
    const o = O.build(O.PRESETS[id]), grid = g.buildMaps({ ...O.PRESETS[id], layout: 'grid' });
    for (const [k, fmt] of g.JOBS) ok(h(o.dds[k]) === h(g.encodeDds(grid.maps[k], grid.size, fmt, k === 'normal').buf), `${id} legacy grid ${k} identical to original`);
  }
}
for (const [id, P] of Object.entries(g.PRESETS)) {
  const b = g.build(P), c = b.checks;
  ok(c.bleed.ok && c.bleed.darkFringe === 0, `${id}: edge bleed ${c.bleed.texels} texels, cross-cell ${c.bleed.crossCell}, fringe ${c.bleed.darkFringe}`);
  ok(c.alphaCut.ok && c.alphaCut.cellsPassing === 9 && c.alphaCut.cellsNeeded === 9, `${id}: alpha cut 0.5 ${c.alphaCut.cellsPassing}/${c.alphaCut.cellsNeeded} width bands`);
  ok(b.layout === 'strip' && b.size === 1024 && c.dds.files.every((f) => f.mips === 11 && f.fullChain), `${id}: strip ${b.size}px, mips ${c.dds.files.map((f) => f.mips).join('/')}`);
  ok(c.groundLine.ok, `${id}: ground line offsets ${c.groundLine.offsets.join(',')} px`);
  const N = b.size, row = N * 4;
  let flipOk = true, greenOk = true;
  for (const [k] of g.JOBS) for (const y of [0, 1, N >> 1, N - 1]) {
    const up = b.maps[k].subarray((N - 1 - y) * row, (N - y) * row), gm = b.gameMaps[k].subarray(y * row, (y + 1) * row);
    for (let i = 0; i < row; i++) { const want = k === 'normal' && i % 4 === 1 ? 255 - up[i] : up[i]; if (gm[i] !== want) { if (k === 'normal' && i % 4 === 1) greenOk = false; else flipOk = false; } }
  }
  ok(flipOk && greenOk, `${id}: game maps = upright flipped vertically, normal G inverted`);
  const e = g.encodeDds(b.gameMaps.albedo_opacity, N, 'BC3', false), dec = g.verifyDds('albedo_opacity', 'BC3', e.buf, e.levels).decoded[0];
  ok(h(e.buf) === h(b.dds.albedo_opacity), `${id}: exported albedo DDS encodes the TF3-oriented map`);
  let topVis = -1; for (let y = 0; y < N && topVis < 0; y++) for (let x = 0; x < N; x++) if (dec.img[(y * N + x) * 4 + 3] >= 128) { topVis = y; break; }
  ok(c.tf3.ok && topVis >= 0 && topVis <= 4, `${id}: roots on the DDS top edge (decoded row ${topVis}), blades fill ${c.tf3.fillPct}%`);
  if (P.cells.some((x) => x.tall) && P.cells.every((x) => (x.hMax ?? 1) >= 0.5 || !x.tall) && id !== 'dry') ok(c.tf3.fillPct >= 80 && c.tf3.fillPct <= 88, `${id}: tall fill ${c.tf3.fillPct}% (vanilla ~87%)`);
  ok(c.rootBand && c.rootBand.ok, `${id}: root band ${c.rootBand && c.rootBand.pct}% opaque (max ${g.ROOT_BAND_MAX}%)`);
  { let worst = 0; const lv = g.verifyDds('albedo_opacity', 'BC3', e.buf, e.levels).decoded;
    for (const L of lv.slice(0, 6)) { const r = g.tf3RootCheck(L.img, L.w); if (r.rootRowFromTop >= 0) worst = Math.max(worst, r.rootBandPct); }
    ok(worst <= g.ROOT_BAND_MAX, `${id}: decoded mips 0-5 keep root gaps (worst ${worst}%)`); }
  ok(P.width === P.height && P.width >= 0.8 && P.width <= 1.0 && P.lodDistance === 200, `${id}: card ${P.width}x${P.height} m, lod ${P.lodDistance} (vanilla 1.0x1.0 / 200)`);
  const lua = g.grassLua(b.params, 'x', { slot: true });
  ok(!/3x3|atlas/.test(lua) && /whole texture/.test(lua) && /width = /.test(lua), `${id}: lua says whole-sheet strip`);
  ok(c.dds.ok && c.dds.files.map((f) => f.fmt).join('/') === 'BC3/BC5/BC1/BC1', `${id}: DDS ${c.dds.files.map((f) => `${f.fmt}x${f.mips}`).join(' ')}`);
  if (P.region) {
    const tall = P.cells.filter((x) => x.tall).length, short = P.cells.filter((x) => !x.tall).length;
    ok(tall > 0 && short > 0, `${id}: mixes ${tall} tall + ${short} short tufts`);
    const fl = P.cells.filter((x) => x.flowerChance > 0).length;
    ok(fl <= 1, `${id}: flowers in ${fl} cell(s) (drifts only)`);
  }
}
// tall toggle on the default preset keeps the ground line
const tallAll = { ...g.PRESETS.meadow, tallTufts: true, cells: g.PRESETS.meadow.cells.map((c) => ({ ...c, tall: true, hMax: 1 })) };
const tb = g.build(tallAll, { withDds: false });
ok(tb.groundLine.ok, `all-tall meadow: ground line offsets ${tb.groundLine.offsets.join(',')}`);
const lg = g.build({ ...g.PRESETS.wetland, layout: 'grid' });
ok(lg.size === 512 && lg.checks.alphaCut.cellsPassing === 9 && lg.checks.groundLine.ok && lg.checks.dds.ok && lg.checks.tf3.flipped, `legacy grid still builds: ${lg.size}px, 9 cells, ground line, flipped (roots ${lg.checks.tf3.rootRowFromTop}px)`);
// old saved params (no layout field) get the strip default
ok(g.normParams({ preset: 'meadow', width: 0.75, height: 0.6 }).layout === 'strip', 'saved params without layout -> strip');
// determinism
ok(h(g.build(g.PRESETS.meadow).dds.albedo_opacity) === h(g.build(g.PRESETS.meadow).dds.albedo_opacity), 'same seed -> identical albedo DDS');
const d = (id, e) => g.effectiveDensity({ ...g.PRESETS[id], elevation: e });
const order = ['lush', 'wetland', 'meadow', 'dry'].map((id) => d(id, 'valley'));
ok(order.every((v, i) => i === 0 || order[i - 1] > v) && order[3] > 0, `density order valley ${order.join(' > ')}`);
for (const id of ['lush', 'wetland', 'meadow', 'dry']) {
  const v = ['valley', 'mid', 'subalpine'].map((e) => d(id, e));
  ok(v[0] >= v[1] && v[1] >= v[2] && v[2] > 0, `${id}: elevation thinning ${v.join(' / ')}`);
}
const lua = g.grassLua(g.PRESETS.dry, 'tl_grass_dry', { slot: true });
const paths = [...lua.matchAll(/(\w+Texture)\s*=\s*"([^"]+)"/g)].map((m) => m[2]);
ok(paths.length === 4 && paths.every((p) => /^tex\/tl_grass_dry_[a-z_]+\.dds$/.test(p)), `slot lua paths: ${paths.join(', ')}`);
console.log(fail ? `\n${fail} FAILED` : '\nALL PASS');
process.exit(fail ? 1 : 0);
