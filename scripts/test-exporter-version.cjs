// Exporter chip self-test (Timberline 0.1.70): the checks-bar "old exporter" chip must not fire on the current exporter.
//   node scripts/test-exporter-version.cjs
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), eb = require('esbuild');
const root = path.join(__dirname, '..');
const out = eb.buildSync({ entryPoints: [path.join(root, 'src/lib/exporterVersion.ts')], bundle: true, format: 'cjs', platform: 'node', write: false });
const m = { exports: {} };
new Function('module', 'exports', out.outputFiles[0].text)(m, m.exports);
const { compareVersions, exporterChip } = m.exports;

// what vite.config.ts reads at build time: the same regexes, applied to the real exporter files
const vite = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
const reFor = (key) => { const r = new RegExp(`${key}: exporterVersion\\('([^']+)', /(.+)/m\\)`).exec(vite); return r && { file: r[1], re: new RegExp(r[2], 'm') }; };
const current = {};
for (const key of ['tree_exporter', 'export_bush']) {
  const r = reFor(key);
  assert.ok(r, `vite.config.ts reads ${key}`);
  const v = r.re.exec(fs.readFileSync(path.join(root, 'tree_exporter', r.file), 'utf8'))?.[1] ?? '';
  assert.ok(v, `${key}: build-time version found in tree_exporter/${r.file} (0.1.69 read "" for tree_exporter)`);
  current[key] = v;
}
const treeLine = /^VERSION\s*=\s*"(tree_exporter v[^"]+)"/m.exec(fs.readFileSync(path.join(root, 'tree_exporter', 'export_tree.py'), 'utf8'))[1];

assert.ok(compareVersions('2.8.8f', '2.8.8f') === 0 && compareVersions('2.8.8b', '2.8.8f') < 0 && compareVersions('2.8.8', '2.8.8a') < 0, 'suffix order');
assert.ok(compareVersions('2.8.10', '2.8.9z') > 0 && compareVersions('2.9', '2.8.8f') > 0 && compareVersions('2.7.9', '2.8') < 0, 'numeric before suffix');
const cur = exporterChip(treeLine, current);
assert.ok(!cur.old && cur.title.startsWith('Current tree_exporter'), `current exporter (${treeLine}) is not "old" (current ${current.tree_exporter})`);
assert.ok(exporterChip('tree_exporter v2.8.8b', current).old, 'v2.8.8b manifest is old against 2.8.8f');
assert.ok(exporterChip('tree_exporter v2.6.9', current).old, 'v2.6.9 is old');
assert.ok(exporterChip('', current).old && exporterChip('', current).label === 'unknown exporter', 'no exporter -> unknown, old');
assert.ok(!exporterChip(`export_bush v${current.export_bush}`, current).old, 'current bush exporter is not old');
assert.ok(exporterChip('tree_exporter v2.8.8f', { tree_exporter: '' }).old, 'build without a current version stays cautious');
console.log(`test-exporter-version: OK (current tree_exporter ${current.tree_exporter}, export_bush ${current.export_bush}; suffix-aware compare; current manifest not "old", older ones are)`);
