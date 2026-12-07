// TF3 .msh (+ .msh.blob) stats: per-attribute value counts and unique index tuples (what the GPU vertex count would be).
const fs = require('fs');
function stat(msh) {
  const t = fs.readFileSync(msh, 'utf8').replace(/\s+/g, ' ');
  const blob = fs.readFileSync(msh + '.blob');
  const va = {};
  const vm = /vertexAttr = \{(.*)\}, \} end/.exec(t)[1];
  for (const m of vm.matchAll(/(\w+) = \{ count = (\d+), numComp = (\d+), offset = (\d+), \}/g)) va[m[1]] = { bytes: +m[2], comp: +m[3], n: +m[2] / (4 * +m[3]) };
  const subs = [...t.split('vertexAttr')[0].matchAll(/indices = \{ (.*?) \}, \}/g)].map((s) => { const o = {}; for (const m of s[1].matchAll(/(\w+) = \{ count = (\d+), offset = (\d+), \}/g)) o[m[1]] = { count: +m[2], offset: +m[3] }; return o; });
  let idx = 0; const tuples = new Set(); const corners = [];
  for (const s of subs) {
    const names = Object.keys(s).sort();
    const n = s.position.count / 4;
    idx += n;
    for (let i = 0; i < n; i++) tuples.add(names.map((k) => blob.readUInt32LE(s[k].offset + 4 * i)).join(','));
  }
  return { file: msh.split(/[\\/]/).slice(-3).join('/'), tris: idx / 3, corners: idx, positions: va.position.n, normals: va.normal && va.normal.n, uv0: va.uv0 && va.uv0.n, tangents: va.tangent && va.tangent.n, uniqueTuples: tuples.size };
}
for (const f of process.argv.slice(2)) console.log(JSON.stringify(stat(f)));
