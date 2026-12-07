// Weeping willow hanging-card UV vs leaf pivot (exporter v2.9.6).
// Built-in procedural strand atlas (young / mature / old_growth, seed 1): card UVs stay stem-at-bottom,
// vflip_check and leaf_pivot_on_mesh stay green.
// Custom 1x1 hanging card: leaf_pivot [0.52, 0.85] (stem at the top of the image) flips the card UVs so the
// high v is at the high-Z end; leaf_pivot [0.52, 0.15] keeps the stem at the low v. The atlas pivot in the
// params is the opposite end, so a regression that ignores leaf_pivot fails.
// If weepingwillow_leaf 4 is on disk, the same top-pivot export is run against that photo (read only).
// Writes only under the OS temp dir. Does not build the portable exe or touch the mod / Steam.
//   node scripts/test-willow-pivot.cjs [blender.exe]
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('zlib');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const blender = process.argv[2] || process.env.BLENDER || 'C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe';
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tl_willow_pivot_'));
const jobsN = Math.max(1, Number(process.env.WILLOW_JOBS || 2));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const rows = [];

function crcChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(zlib.crc32(body) >>> 0, 0);
  return Buffer.concat([len, body, c]);
}

function writePng(file, w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    crcChunk('IHDR', ihdr),
    crcChunk('IDAT', zlib.deflateSync(raw)),
    crcChunk('IEND', Buffer.alloc(0)),
  ]));
}

// stemV is Blender UV v (0 at the bottom of the image). Leaves extend away from the stem.
// Opaque texels stay just inside the card's UV span, so the v-flipped image falls off the island.
function paintCard(stemV, leavesGoDown) {
  const n = 64;
  const rgba = Buffer.alloc(n * n * 4);
  for (let y = 0; y < n; y++) {
    const v = 1 - (y + 0.5) / n;
    const inside = leavesGoDown ? (v <= stemV + 0.008 && v >= 0.06) : (v >= stemV - 0.008 && v <= 0.94);
    const stem = inside && Math.abs(v - stemV) <= 0.045;
    const tip = inside && (leavesGoDown ? v < stemV - 0.03 : v > stemV + 0.03);
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n;
      const on = stem || (tip && Math.abs(u - 0.52) < 0.22);
      if (!on) continue;
      const i = (y * n + x) * 4;
      rgba[i] = stem ? 92 : 36;
      rgba[i + 1] = stem ? 64 : 118;
      rgba[i + 2] = stem ? 36 : 28;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

function runBlender(args) {
  return new Promise((resolve) => {
    const p = spawn(blender, ['-b', '--factory-startup', '-P', 'export_tree.py', '--', ...args], {
      cwd: path.join(root, 'tree_exporter'),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    let outTxt = '';
    p.stdout.on('data', (d) => { outTxt = (outTxt + d).slice(-4000); });
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('close', (code) => resolve({ code, err, outTxt }));
  });
}

function leafAlb(m) {
  return Object.entries(m.checks.vflip_check).find(([k]) => k.endsWith('leaf_alb.tga'));
}
function clumpAlb(m) {
  return Object.entries(m.checks.vflip_check).find(([k]) => k.endsWith('clump_alb.tga'));
}

function assertGreen(name, m) {
  const leaf = leafAlb(m);
  const clump = clumpAlb(m);
  const pv = m.checks.leaf_pivot_on_mesh;
  ok(m.ok === true && m.failed_checks.length === 0, `${name}: ok (failed ${m.failed_checks})`);
  ok(m.checks.vflip_all_pass === true && leaf && leaf[1].status !== 'fail', `${name}: leaf vflip ${leaf && leaf[1].status} ${leaf && leaf[1].as_written}/${leaf && leaf[1].if_vflipped}`);
  ok(clump && clump[1].status !== 'fail', `${name}: clump vflip ${clump && clump[1].status} ${clump && clump[1].as_written}/${clump && clump[1].if_vflipped}`);
  ok(pv && pv.status === 'pass', `${name}: leaf_pivot_on_mesh ${pv && pv.status} gap ${pv && pv.gap} (${pv && pv.reason})`);
  ok(m.checks.willow_v290 && m.checks.willow_v290.status === 'pass', `${name}: willow_v290`);
  return { leaf, clump, pv };
}

function assertHang(name, m, high, tipBelow) {
  for (const lod of ['lod0', 'lod1']) {
    const h = m.willow.hang_uv && m.willow.hang_uv[lod];
    ok(h && h.tris > 0, `${name}: ${lod} hang_uv ${JSON.stringify(h)}`);
    ok(Math.abs(h.z_high_v - high) < 0.03, `${name}: ${lod} high-Z v ${h.z_high_v} (stem ${high})`);
    if (tipBelow) ok(h.z_low_v > h.z_high_v + 0.2, `${name}: ${lod} leaf tip is the high v, hanging down (${h.z_high_v} -> ${h.z_low_v})`);
    else ok(h.z_high_v > h.z_low_v + 0.2, `${name}: ${lod} leaf tip is the low v, hanging down (${h.z_high_v} -> ${h.z_low_v})`);
  }
}

const cardDir = path.join(out, 'cards');
fs.mkdirSync(cardDir, { recursive: true });
const topPng = path.join(cardDir, 'hang_top.png');
const botPng = path.join(cardDir, 'hang_bot.png');
writePng(topPng, 64, 64, paintCard(0.85, true));
writePng(botPng, 64, 64, paintCard(0.15, false));
const atlas = (pivotV) => ({ kind: 'willow_strand', grid: [1, 1], tiles: 1, pivot: [0.5, pivotV] });
fs.writeFileSync(path.join(cardDir, 'top.json'), JSON.stringify({
  species: 'weeping_willow', age_class: 'mature', seed: 1, texture_res: 512, leaf_fullness: 0.5, branch_density: 0.5,
  leaf_texture: topPng, leaf_pivot: [0.52, 0.85], leaf_atlas: atlas(0.02),
}));
fs.writeFileSync(path.join(cardDir, 'bot.json'), JSON.stringify({
  species: 'weeping_willow', age_class: 'mature', seed: 1, texture_res: 512, leaf_fullness: 0.5, branch_density: 0.5,
  leaf_texture: botPng, leaf_pivot: [0.52, 0.15], leaf_atlas: atlas(0.9),
}));

const queue = [
  ['young', ['--age-class', 'young', '--seed', '1', '--name', 'ww_young']],
  ['mature', ['--age-class', 'mature', '--seed', '1', '--name', 'ww_mature']],
  ['old', ['--age-class', 'old_growth', '--seed', '1', '--name', 'ww_old']],
  ['top', ['--name', 'ww_top', '--params', path.join(cardDir, 'top.json'), '--texture-res', '512']],
  ['bot', ['--name', 'ww_bot', '--params', path.join(cardDir, 'bot.json'), '--texture-res', '512']],
];
const photo = process.env.WILLOW_LEAF4 || '';
let photoHash = null;
if (photo !== '0' && fs.existsSync(photo)) {
  photoHash = crypto.createHash('sha256').update(fs.readFileSync(photo)).digest('hex');
  const pj = path.join(cardDir, 'leaf4.json');
  fs.writeFileSync(pj, JSON.stringify({
    species: 'weeping_willow', age_class: 'mature', seed: 1, texture_res: 512, leaf_fullness: 0.5, branch_density: 0.5,
    leaf_texture: photo, leaf_pivot: [0.52, 0.848],
  }));
  queue.push(['leaf4', ['--name', 'ww_leaf4', '--params', pj, '--texture-res', '512']]);
} else rows.push(`leaf4: skipped (${photo === '0' ? 'WILLOW_LEAF4=0' : 'photo not found'})`);

(async () => {
  let i = 0;
  const got = {};
  const worker = async () => {
    while (i < queue.length) {
      const [key, args] = queue[i++];
      const r = await runBlender(['--species', 'weeping_willow', '--seed', '1', '--out', out, '--no-previews', ...args]);
      const name = args[args.indexOf('--name') + 1];
      assert.equal(r.code, 0, `${name}: blender exit ${r.code}\n${r.outTxt.slice(-1500)}\n${r.err.slice(-1500)}`);
      got[key] = JSON.parse(fs.readFileSync(path.join(out, name, 'manifest.json'), 'utf8'));
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobsN, queue.length) }, worker));

  for (const [key, age] of [['young', 'young'], ['mature', 'mature'], ['old', 'old_growth']]) {
    const m = got[key];
    const g = assertGreen(`ww_${age}`, m);
    assertHang(`ww_${age}`, m, m.willow.stem_v.tile_v, true);
    ok(m.exporter === 'tree_exporter v2.9.6', `ww_${age}: exporter ${m.exporter}`);
    ok(m.willow.leaf_source && m.willow.leaf_source.kind === 'procedural', `ww_${age}: built-in atlas (${m.willow.leaf_source && m.willow.leaf_source.kind})`);
    ok(m.willow.stem_v && m.willow.stem_v.from_leaf_pivot === false && m.willow.stem_v.end === 'bottom', `ww_${age}: stem_v ${JSON.stringify(m.willow.stem_v)}`);
    ok(m.willow.lod1_curtain_texture.grid[0] === 4, `ww_${age}: LOD1 curtain stays 4-wide`);
    rows.push(`ww_${age}: hang L0 ${m.willow.hang_uv.lod0.z_high_v}->${m.willow.hang_uv.lod0.z_low_v} L1 ${m.willow.hang_uv.lod1.z_high_v}->${m.willow.hang_uv.lod1.z_low_v}; pivot ${g.pv.status} gap ${g.pv.gap}; leaf vflip ${g.leaf[1].status} ${g.leaf[1].as_written}/${g.leaf[1].if_vflipped}; tris ${m.tris.lod0}/${m.tris.lod1}`);
  }

  {
    const m = got.top;
    const g = assertGreen('ww_top', m);
    assertHang('ww_top', m, 0.85, false);
    ok(m.willow.stem_v && m.willow.stem_v.from_leaf_pivot === true && m.willow.stem_v.end === 'top', `ww_top: stem_v ${JSON.stringify(m.willow.stem_v)}`);
    ok(Math.abs(m.willow.stem_v.tile_v - 0.85) < 1e-6, `ww_top: tile v ${m.willow.stem_v.tile_v}`);
    ok(Math.abs(m.willow.hang_uv.lod0.z_high_v - 0.85) < 0.02, `ww_top: high-Z v ${m.willow.hang_uv.lod0.z_high_v} is the pivot, not the atlas pivot 0.02`);
    ok(m.willow.lod1_curtain_texture.grid[0] === 1, `ww_top: LOD1 curtain is the one card`);
    const uv = m.checks.leaf_pivot_on_mesh.attach_uv_mean_vup;
    ok(uv && uv[1] > 0.7, `ww_top: attach v ${uv && uv[1]} is the top of the texture`);
    rows.push(`ww_top: hang L0 ${m.willow.hang_uv.lod0.z_high_v}->${m.willow.hang_uv.lod0.z_low_v} L1 ${m.willow.hang_uv.lod1.z_high_v}->${m.willow.hang_uv.lod1.z_low_v}; pivot ${g.pv.status} gap ${g.pv.gap}; leaf vflip ${g.leaf[1].status}; attach v ${uv && uv[1]}`);
  }
  {
    const m = got.bot;
    const g = assertGreen('ww_bot', m);
    assertHang('ww_bot', m, 0.15, true);
    ok(m.willow.stem_v && m.willow.stem_v.from_leaf_pivot === true && m.willow.stem_v.end === 'bottom', `ww_bot: stem_v ${JSON.stringify(m.willow.stem_v)}`);
    ok(Math.abs(m.willow.hang_uv.lod0.z_high_v - 0.15) < 0.02, `ww_bot: high-Z v ${m.willow.hang_uv.lod0.z_high_v} is the pivot 0.15, not the atlas pivot 0.9`);
    ok(m.willow.hang_uv.lod0.z_high_v < m.willow.hang_uv.lod0.z_low_v, 'ww_bot: card runs from the stem upward through the tile');
    const uv = m.checks.leaf_pivot_on_mesh.attach_uv_mean_vup;
    ok(uv && uv[1] < 0.25, `ww_bot: attach v ${uv && uv[1]} is the bottom of the texture`);
    rows.push(`ww_bot: hang L0 ${m.willow.hang_uv.lod0.z_high_v}->${m.willow.hang_uv.lod0.z_low_v} L1 ${m.willow.hang_uv.lod1.z_high_v}->${m.willow.hang_uv.lod1.z_low_v}; pivot ${g.pv.status} gap ${g.pv.gap}; leaf vflip ${g.leaf[1].status}; attach v ${uv && uv[1]}`);
  }
  if (got.leaf4) {
    const m = got.leaf4;
    const g = assertGreen('ww_leaf4', m);
    assertHang('ww_leaf4', m, 0.848, false);
    ok(m.willow.leaf_source && m.willow.leaf_source.kind === 'file' && m.willow.leaf_source.atlas_src === 'leaf_pivot', `ww_leaf4: kept as one tile (${JSON.stringify(m.willow.leaf_source)})`);
    ok(Math.abs(m.willow.hang_uv.lod0.z_high_v - 0.848) < 0.02, `ww_leaf4: high-Z v ${m.willow.hang_uv.lod0.z_high_v}`);
    ok(crypto.createHash('sha256').update(fs.readFileSync(photo)).digest('hex') === photoHash, 'ww_leaf4: source photo unchanged');
    rows.push(`ww_leaf4: hang L0 ${m.willow.hang_uv.lod0.z_high_v}->${m.willow.hang_uv.lod0.z_low_v} L1 ${m.willow.hang_uv.lod1.z_high_v}->${m.willow.hang_uv.lod1.z_low_v}; pivot ${g.pv.status} gap ${g.pv.gap}; leaf vflip ${g.leaf[1].status} ${g.leaf[1].as_written}/${g.leaf[1].if_vflipped}; clump ${g.clump[1].status}`);
  }

  console.log(rows.join('\n'));
  if (process.env.KEEP_PACKS === '1') console.log(`test-willow-pivot: OK (${n} checks; packs kept in ${out})`);
  else {
    fs.rmSync(out, { recursive: true, force: true });
    console.log(`test-willow-pivot: OK (${n} checks; temp packs removed)`);
  }
})().catch((e) => {
  console.error(e);
  console.error(`test-willow-pivot: FAILED (packs kept in ${out})`);
  process.exit(1);
});
