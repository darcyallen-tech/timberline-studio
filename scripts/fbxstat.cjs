// FBX mesh vertex analysis: positions, polygon-vertices, unique corner combos (pos, normal, uv, tangent, binormal).
const fs = require('fs'), zlib = require('zlib');
const f = require(require('path').join(__dirname, '..', 'electron', 'fbxPaths.cjs'));
function arr(p) {
  if (!p.raw) return null;
  const t = String.fromCharCode(p.raw[0]); if (!'fdlib'.includes(t)) return null;
  const n = p.raw.readUInt32LE(1), enc = p.raw.readUInt32LE(5), cl = p.raw.readUInt32LE(9);
  let b = p.raw.subarray(13, 13 + cl); if (enc === 1) b = zlib.inflateSync(b);
  const out = []; const sz = { f: 4, d: 8, l: 8, i: 4, b: 1 }[t];
  for (let i = 0; i < n; i++) out.push(t === 'd' ? b.readDoubleLE(i * 8) : t === 'f' ? b.readFloatLE(i * 4) : t === 'i' ? b.readInt32LE(i * 4) : t === 'l' ? Number(b.readBigInt64LE(i * 8)) : b[i]);
  return out;
}
const str = (p) => p && p.v ? p.v.toString('utf8') : null;
const child = (n, name) => n.children.find((c) => c.name.toString() === name);
function analyze(file, tol = 0) {
  const doc = f.parse(fs.readFileSync(file));
  const objs = doc.top.find((n) => n.name.toString() === 'Objects');
  const geo = objs.children.find((n) => n.name.toString() === 'Geometry');
  const V = arr(child(geo, 'Vertices').props[0]), PVI = arr(child(geo, 'PolygonVertexIndex').props[0]);
  const layer = (nm, dataName, idxName) => {
    const L = child(geo, nm); if (!L) return null;
    return { map: str(child(L, 'MappingInformationType').props[0]), ref: str(child(L, 'ReferenceInformationType').props[0]), data: arr(child(L, dataName).props[0]), idx: idxName && child(L, idxName) ? arr(child(L, idxName).props[0]) : null };
  };
  const N = layer('LayerElementNormal', 'Normals', 'NormalsIndex'), UV = layer('LayerElementUV', 'UV', 'UVIndex'), T = layer('LayerElementTangent', 'Tangents', 'TangentsIndex'), B = layer('LayerElementBinormal', 'Binormals', 'BinormalsIndex');
  const SM = layer('LayerElementSmoothing', 'Smoothing');
  const nPV = PVI.length, tris = PVI.filter((x) => x < 0).length;
  const get = (L, k, i, vi) => { if (!L) return ''; let j = L.map === 'ByVertice' || L.map === 'ByVertex' ? vi : i; if (L.ref === 'IndexToDirect' && L.idx) j = L.idx[j]; const v = L.data.slice(j * k, j * k + k); return v.map((x) => (tol ? Math.round(x / tol) : x)).join(','); };
  const keys = new Set(), keysPN = new Set(), keysPNU = new Set();
  for (let i = 0; i < nPV; i++) { let vi = PVI[i]; if (vi < 0) vi = ~vi; const n = get(N, 3, i, vi), u = get(UV, 2, i, vi), t = get(T, 3, i, vi), b = get(B, 3, i, vi); keysPN.add(vi + '|' + n); keysPNU.add(vi + '|' + n + '|' + u); keys.add(vi + '|' + n + '|' + u + '|' + t + '|' + b); }
  return { file: file.split('/').pop(), positions: V.length / 3, polyVerts: nPV, polys: tris, normals: N && `${N.map}/${N.ref} (${N.data.length / 3})`, uv: UV && `${UV.map}/${UV.ref} (${UV.data.length / 2})`, tangents: T && `${T.map}/${T.ref}`, smoothing: SM && `${SM.map} (${new Set(SM.data).size} values)`, unique_pos_n: keysPN.size, unique_pos_n_uv: keysPNU.size, unique_all: keys.size };
}
module.exports = { analyze, arr, child, str };
if (require.main === module) for (const fl of process.argv.slice(2)) { console.log(JSON.stringify(analyze(fl))); console.log('  tol1e-5', JSON.stringify(analyze(fl, 1e-5)).replace(/.*"unique_pos_n"/, '"unique_pos_n"')); }
