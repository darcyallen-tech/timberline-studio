// 0.1.72: coverage-preserving foliage mips (electron/coverageMips.cjs). Synthetic cut-out atlas, no files written.
const assert = require('node:assert/strict');
const G = require('../electron/grassBuild.cjs');
const cm = require('../electron/coverageMips.cjs');

const N = 512, img = new Uint8Array(N * N * 4);
let s = 12345; const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
for (let i = 0; i < 700; i++) {             // thin soft-edged "leaves": ellipses ~3-9 px wide
  const cx = rnd() * N, cy = rnd() * N, rx = 1.2 + rnd() * 1.5, ry = 6 + rnd() * 10, a = rnd() * Math.PI;
  const ca = Math.cos(a), sa = Math.sin(a);
  for (let y = Math.max(0, cy - ry - 2 | 0); y < Math.min(N, cy + ry + 2); y++) for (let x = Math.max(0, cx - ry - 2 | 0); x < Math.min(N, cx + ry + 2); x++) {
    const dx = x - cx, dy = y - cy, u = (dx * ca + dy * sa) / rx, v = (-dx * sa + dy * ca) / ry, r = Math.sqrt(u * u + v * v);
    const al = Math.max(0, Math.min(1, (1.25 - r) * 3)) * 255, o = (y * N + x) * 4;
    if (al > img[o + 3]) { img[o] = 60; img[o + 1] = 110 + (rnd() * 40 | 0); img[o + 2] = 40; img[o + 3] = al; }
  }
}
// Model Editor style: legacy DXT5 header + plain box-filtered mips
const ref = cm.encodeDxt5(img, N, N);
const box = G.mipChain(Float32Array.from(img), N, false);
const boxDds = Buffer.concat([ref.subarray(0, 128), ...box.map((L) => Buffer.from(G.compress('BC3', L)))]);
assert.equal(ref.length, 349680, 'encodeDxt5 512 size = Model Editor DXT5 size');
assert.equal(boxDds.length, 349680);

const a0 = cm.analyze(boxDds);
assert.ok(a0.ok && a0.mips === 10, 'parsed 10 mips');
console.log('box mips coverage %', a0.coverage.join(' / '));
assert.ok(cm.needsFix(a0), 'box-filtered cut-out atlas loses coverage at distance');

const r = cm.fixDds(boxDds);
assert.ok(r.changed);
assert.equal(r.buf.length, boxDds.length, 'same size');
assert.ok(r.buf.subarray(0, 128 + 512 * 512).equals(boxDds.subarray(0, 128 + 512 * 512)), 'header + level 0 byte-identical');
console.log('fixed mips coverage %', r.after.coverage.join(' / '));
for (let i = 1; i <= 5; i++) assert.ok(r.after.kept[i] >= 0.9, `mip ${i} keeps >= 90% (${r.after.kept[i]})`);
assert.ok(!cm.needsFix(r.after), 'fixed file needs no fix: a second Fix pack run plans nothing');

const a1 = cm.analyze(ref);
assert.ok(!cm.needsFix(a1), 'encodeDxt5 output already coverage-preserving');
const notBc3 = Buffer.from(boxDds); notBc3.write('DXT1', 84, 'ascii');
assert.equal(cm.analyze(notBc3).ok, false, 'non-BC3 is reported, not touched');
assert.equal(cm.needsFix(cm.analyze(notBc3)), false);
console.log('test-coverage-mips: ok');
