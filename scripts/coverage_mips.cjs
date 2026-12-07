#!/usr/bin/env node
/**
 * Timberline 0.1.72: alpha-coverage mips for cut-out foliage DDS (BC3/DXT5).
 *   node scripts/coverage_mips.cjs <file.dds|folder> [...]            analyze (read-only): cut-out coverage per mip
 *   node scripts/coverage_mips.cjs --fix <in.dds> --out <out.dds>     write a fixed copy (never overwrites the input)
 * The Fix pack (electron/tf3PackFix.cjs, step "mips") applies the same fix in place, with a verified backup.
 */
const fs = require('node:fs');
const path = require('node:path');
const cm = require('../electron/coverageMips.cjs');

const args = process.argv.slice(2);
const ddsIn = (p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p, { recursive: true }).map((f) => path.join(p, String(f))).filter((f) => /\.dds$/i.test(f)) : [p]);

if (args[0] === '--fix') {
  const src = args[1], oi = args.indexOf('--out'), dst = oi > 0 ? args[oi + 1] : null;
  if (!src || !dst) { console.error('usage: --fix <in.dds> --out <out.dds>'); process.exit(2); }
  if (path.resolve(src).toLowerCase() === path.resolve(dst).toLowerCase()) { console.error('refusing to overwrite the input; pick another --out'); process.exit(2); }
  if (fs.existsSync(dst)) { console.error(`exists: ${dst}`); process.exit(2); }
  const r = cm.fixDds(fs.readFileSync(src));
  if (!r.changed) { console.error(`not changed: ${r.reason}`); process.exit(1); }
  fs.writeFileSync(dst, r.buf);
  console.log(JSON.stringify({ src, dst, before: r.before.coverage, after: r.after.coverage, scales: r.scales }));
} else {
  if (!args.length) { console.error('usage: coverage_mips.cjs <file.dds|folder> ... | --fix <in> --out <out>'); process.exit(2); }
  for (const a of args) for (const f of ddsIn(a)) {
    try {
      const an = cm.analyze(fs.readFileSync(f));
      if (!an.ok) { console.log(`${f}: ${an.reason}`); continue; }
      console.log(`${f}: ${an.w}x${an.h} ${an.four} ${an.mips} mips, cut-out coverage % by mip ${an.coverage.slice(0, 8).join(' / ')}${cm.needsFix(an) ? '  -> NEEDS FIX' : '  ok'}`);
    } catch (e) { console.log(`${f}: ${e.message}`); }
  }
}
