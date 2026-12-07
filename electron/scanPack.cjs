'use strict';
/**
 * Scan pack: read-only pre-upload check of a TF3 mod folder (or a staging_area with several mods,
 * or a loose content folder such as a backup). Never writes inside the scanned folder.
 *
 * The material / reference / lowercase / stuck-normal logic is ported from Modder's
 * the Nov 16 2026 post-save material check, plus:
 * shared .mtl detection, model categories, dotted mesh names, pack size limit and the revision bump.
 *
 * No Electron imports, so main.cjs (through scanPackWorker.cjs) and a plain `node` test can use it.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SIZE_LIMIT_BYTES = 500 * 1000 * 1000; // mod.io: 500 MB per mod (decimal, the stricter reading)
const SIZE_WARN_BYTES = 450 * 1000 * 1000;
const MAX_ITEMS_PER_CHECK = 400;

/** Revisions recorded as published (from the Nov 16 2026 upload). Used only when the app has no record yet. */
const SEED_REVISIONS = Object.freeze({
  darcy_pnw_climate: 74,
  pnw_broadleaf_shrubs: 3,
  pnw_conifers_interior: 4,
  pnw_conifers_coastal: 3,
  pnw_ground_assets: 6,
});

const CHECKS = Object.freeze([
  ['names', 'Lowercase file names'],
  ['materials', 'Materials (.mtl placeholders, missing and shared)'],
  ['refs', 'Model and texture paths resolve'],
  ['normals', 'Mesh normals (stuck single normal)'],
  ['categories', 'Model categories'],
  ['size', 'Size under 500 MB'],
  ['revision', 'Revision bumped'],
]);

function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function walk(root, onFile, onDir) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) {
      if (onDir) onDir(p, e.name);
      walk(p, onFile, onDir);
    } else if (e.isFile()) onFile(p, e.name);
  }
}

/** mod.json "revision" (TF3 staging_area mods). null when it can't be read. */
function readRevision(packDir) {
  const t = readText(path.join(packDir, 'mod.json'));
  if (t == null) return { revision: null, modId: null, error: 'no mod.json' };
  const clean = t.replace(/^\uFEFF/, '');
  try {
    const j = JSON.parse(clean);
    const r = Number(j.revision);
    return { revision: Number.isFinite(r) ? r : null, modId: j.modId || null, error: Number.isFinite(r) ? null : 'mod.json has no numeric revision' };
  } catch {
    const m = /"revision"\s*:\s*(\d+)/.exec(clean);
    const id = /"modId"\s*:\s*"([^"]+)"/.exec(clean);
    return { revision: m ? Number(m[1]) : null, modId: id ? id[1] : null, error: m ? null : 'mod.json could not be parsed' };
  }
}

/**
 * Work out what was picked:
 *  - a mod folder (has mod.json)                  -> one pack, content root = <dir>\content (or <dir>)
 *  - a staging_area (subfolders with mod.json)    -> each of them
 *  - anything else (backup / loose content)       -> one loose pack, content root = <dir>, no revision
 */
function detectPacks(dir, only) {
  const want = Array.isArray(only) && only.length ? new Set(only.map((s) => String(s).toLowerCase())) : null;
  if (isFile(path.join(dir, 'mod.json'))) {
    return [{ name: path.basename(dir), dir, content: isDir(path.join(dir, 'content')) ? path.join(dir, 'content') : dir, loose: false }];
  }
  const subs = [];
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const d = path.join(dir, e.name);
      if (!isFile(path.join(d, 'mod.json'))) continue;
      if (want && !want.has(e.name.toLowerCase())) continue;
      subs.push({ name: e.name, dir: d, content: isDir(path.join(d, 'content')) ? path.join(d, 'content') : d, loose: false });
    }
  } catch {
    /* ignore */
  }
  if (subs.length) return subs;
  return [{ name: path.basename(dir), dir, content: isDir(path.join(dir, 'content')) ? path.join(dir, 'content') : dir, loose: true }];
}

/** Same rules as pnw_postsave_check.resolve: '::/' and 'dep::/' are base game / dependency refs. */
function resolveRef(pack, ref, here) {
  if (ref.startsWith('::/') || /^[a-z0-9_]+::\//i.test(ref)) return null;
  if (ref.startsWith('/')) return path.join(pack.content, ...ref.slice(1).split('/'));
  return path.join(here, ...ref.split('/'));
}

/** Unique normals in a .msh/.msh.blob pair. Returns { unique, count } or null when there is no normal attr. */
function meshNormals(msh) {
  const t = readText(msh);
  if (t == null) return null;
  const i = t.indexOf('vertexAttr');
  const tail = i >= 0 ? t.slice(i) : '';
  const m = /\bnormal = \{\s*count = (\d+),\s*numComp = (\d+),\s*offset = (\d+)/.exec(tail);
  if (!m) return null;
  const byteCount = Number(m[1]);
  const offset = Number(m[3]);
  let fd;
  try {
    fd = fs.openSync(msh + '.blob', 'r');
    const buf = Buffer.alloc(byteCount);
    const got = fs.readSync(fd, buf, 0, byteCount, offset);
    const n = Math.floor(got / 12);
    const seen = new Set();
    for (let k = 0; k < n; k++) {
      const o = k * 12;
      const key = `${buf.readFloatLE(o).toFixed(4)},${buf.readFloatLE(o + 4).toFixed(4)},${buf.readFloatLE(o + 8).toFixed(4)}`;
      seen.add(key);
      if (seen.size > 1) return { unique: seen.size, count: n, early: true };
    }
    // One normal for every vertex. That is right for a genuinely flat mesh (a decal or card),
    // so look at the positions: flat = every vertex on one plane facing that normal.
    let flat = null;
    const pm = /\bposition = \{\s*count = (\d+),\s*numComp = (\d+),\s*offset = (\d+)/.exec(tail);
    if (n && pm && Number(pm[2]) === 3) {
      const pb = Buffer.alloc(Number(pm[1]));
      const pg = fs.readSync(fd, pb, 0, pb.length, Number(pm[3]));
      const nx = buf.readFloatLE(0), ny = buf.readFloatLE(4), nz = buf.readFloatLE(8);
      let dmin = Infinity, dmax = -Infinity, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k + 12 <= pg; k += 12) {
        const x = pb.readFloatLE(k), y = pb.readFloatLE(k + 4), z = pb.readFloatLE(k + 8);
        const d = x * nx + y * ny + z * nz;
        if (d < dmin) dmin = d; if (d > dmax) dmax = d;
        lo = [Math.min(lo[0], x), Math.min(lo[1], y), Math.min(lo[2], z)];
        hi = [Math.max(hi[0], x), Math.max(hi[1], y), Math.max(hi[2], z)];
      }
      const ext = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-6);
      flat = (dmax - dmin) <= ext * 0.002;
    }
    return { unique: seen.size, count: n, flat };
  } catch {
    return null;
  } finally {
    if (fd != null) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

/** Parse the metadata.categoryList.categories of a .mdl. */
function mdlCategories(text) {
  if (/metadata\s*=\s*\{\s*\}/.test(text)) return { hasMetadata: false, categories: [] };
  const mi = text.indexOf('metadata');
  if (mi < 0) return { hasMetadata: false, categories: [] };
  const meta = text.slice(mi);
  const cl = /categoryList\s*=\s*\{\s*categories\s*=\s*\{([^}]*)\}/.exec(meta);
  const cats = cl ? [...cl[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]).filter(Boolean) : [];
  const menu = /menuCategory\s*=\s*\{[\s\S]*?category\s*=\s*"([^"]+)"/.exec(meta);
  return { hasMetadata: true, categories: cats, menuCategory: menu ? menu[1] : null };
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Scan one pack. history = { [modId|name]: { revision, fingerprint, at, source } } (read-only here).
 */
function scanOne(pack, { history = {}, checkNormals = true } = {}) {
  const items = Object.fromEntries(CHECKS.map(([k]) => [k, []]));
  const counts = { files: 0, bytes: 0, mdl: 0, mtl: 0, msh: 0, meshesChecked: 0, textures: 0 };
  const add = (check, level, msg, file) => {
    const list = items[check];
    if (list.length < MAX_ITEMS_PER_CHECK) list.push({ level, msg, file: file ? path.relative(pack.dir, file) : undefined });
    else if (list.length === MAX_ITEMS_PER_CHECK) list.push({ level: 'info', msg: '(more items not listed)' });
    if (!list.counts) list.counts = { fail: 0, warn: 0, info: 0 };
    list.counts[level] = (list.counts[level] || 0) + 1;
  };
  const fp = crypto.createHash('sha256');
  const mtlUsers = new Map(); // abs mtl path -> Set(mdl rel)
  const meshDone = new Set();
  const mdls = [];
  const mtls = [];
  const fileList = [];

  walk(
    pack.dir,
    (p, name) => {
      counts.files++;
      let st;
      try { st = fs.statSync(p); } catch { return; }
      counts.bytes += st.size;
      fileList.push([path.relative(pack.dir, p).replace(/\\/g, '/'), st.size]);
      const inContent = p.toLowerCase().startsWith(pack.content.toLowerCase() + path.sep) || pack.content === pack.dir;
      if (inContent && name !== name.toLowerCase()) add('names', 'fail', `Uppercase in file name: ${name}`, p);
      const lower = name.toLowerCase();
      if (lower.endsWith('.msh')) {
        counts.msh++;
        const base = name.slice(0, -4);
        if (base.includes('.')) add('names', 'warn', `Dot in mesh name (Model Editor ".001" suffix): ${name}`, p);
      }
      if (lower.endsWith('.mdl')) mdls.push(p);
      else if (lower.endsWith('.mtl')) mtls.push(p);
      else if (/\.(dds|tga|png)$/.test(lower)) counts.textures++;
    },
    (d, name) => {
      const inContent = d.toLowerCase().startsWith(pack.content.toLowerCase() + path.sep);
      if (inContent && name !== name.toLowerCase()) add('names', 'fail', `Uppercase in folder name: ${name}`, d);
    },
  );
  fileList.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const [r, s] of fileList) fp.update(`${r}\t${s}\n`);

  // .mtl files: placeholders, texture refs
  for (const p of mtls) {
    counts.mtl++;
    let raw;
    try { raw = fs.readFileSync(p); } catch { continue; }
    fp.update(sha256(raw));
    const t = raw.toString('utf8');
    const refs = [...t.matchAll(/fileName\s*=\s*"([^"]*)"/g)].map((m) => m[1]);
    for (const ref of refs) {
      if (ref.includes('::/placeholders') || /placeholder/i.test(path.basename(ref))) add('materials', 'fail', `Placeholder texture: ${ref}`, p);
      if (ref !== ref.toLowerCase()) add('names', 'fail', `Uppercase texture path in material: ${ref}`, p);
      const r = resolveRef(pack, ref, path.dirname(p));
      if (r && !isFile(r)) add('materials', 'fail', `Missing texture: ${ref}`, p);
    }
  }

  // .mdl files: material / mesh refs, normals, categories
  for (const p of mdls) {
    counts.mdl++;
    const t = readText(p);
    if (t == null) continue;
    fp.update(sha256(Buffer.from(t)));
    const here = path.dirname(p);
    const mats = new Set();
    for (const blk of t.matchAll(/materials\s*=\s*\{([^}]*)\}/g)) for (const m of blk[1].matchAll(/"([^"]+)"/g)) mats.add(m[1]);
    const meshes = new Set([...t.matchAll(/\bmesh\s*=\s*"([^"]+)"/g)].map((m) => m[1]));
    for (const ref of [...mats, ...meshes]) {
      if (ref !== ref.toLowerCase()) add('names', 'fail', `Uppercase path in model: ${ref}`, p);
      const r = resolveRef(pack, ref, here);
      if (r && !isFile(r)) add('refs', 'fail', `Missing ${meshes.has(ref) ? 'mesh' : 'material'}: ${ref}`, p);
    }
    for (const ref of mats) {
      const r = resolveRef(pack, ref, here);
      if (!r || !isFile(r)) continue;
      const key = path.resolve(r).toLowerCase();
      if (!mtlUsers.has(key)) mtlUsers.set(key, { file: r, users: new Set() });
      mtlUsers.get(key).users.add(path.relative(pack.dir, p));
    }
    if (checkNormals) {
      for (const ref of meshes) {
        const r = resolveRef(pack, ref, here);
        if (!r || !isFile(r) || !isFile(r + '.blob')) continue;
        const key = path.resolve(r).toLowerCase();
        if (meshDone.has(key)) continue;
        meshDone.add(key);
        counts.meshesChecked++;
        const n = meshNormals(r);
        if (n && n.unique <= 1 && n.count > 3) {
          if (n.flat) add('normals', 'info', `Flat mesh with one normal (${n.count} vertices), which is expected`, r);
          else add('normals', 'fail', `Stuck normals: ${n.count} vertices share one normal but the mesh is not flat (Model Editor FBX import bug)`, r);
        }
      }
    }
    // Categories: only model .mdl files that carry metadata (sub-meshes without a metadata block are skipped)
    const c = mdlCategories(t);
    if (!c.hasMetadata) add('categories', 'fail', 'No metadata: the model has no categories and will not show in the menus', p);
    else if (!c.categories.length) add('categories', 'fail', 'metadata has no categoryList categories', p);
    else if (!c.menuCategory) add('categories', 'warn', `No menuCategory (categories: ${c.categories.join(', ')})`, p);
  }

  // Shared materials: Model Editor saves rewrite shared .mtl files (the Nov 16 placeholder bug)
  let shared = 0;
  for (const { file, users } of mtlUsers.values()) {
    if (users.size > 1) {
      shared++;
      const list = [...users].slice(0, 4).map((u) => path.basename(u, '.mdl')).join(', ');
      add('materials', 'warn', `Shared by ${users.size} models (${list}${users.size > 4 ? ', ...' : ''}). A Model Editor save of any of them can rewrite it.`, file);
    }
  }

  // Size
  const mb = (b) => `${(b / 1e6).toFixed(1)} MB (${(b / 1048576).toFixed(1)} MiB)`;
  if (counts.bytes > SIZE_LIMIT_BYTES) add('size', 'fail', `Pack is ${mb(counts.bytes)}, over the 500 MB mod.io limit`);
  else if (counts.bytes > SIZE_WARN_BYTES) add('size', 'warn', `Pack is ${mb(counts.bytes)}, within 50 MB of the 500 MB limit`);
  else add('size', 'info', `Pack is ${mb(counts.bytes)}`);

  // Revision
  const fingerprint = fp.digest('hex');
  const rev = pack.loose ? { revision: null, modId: null, error: 'not a mod folder (no mod.json)' } : readRevision(pack.dir);
  const key = rev.modId || pack.name;
  const rec = history[key] || null;
  const seed = SEED_REVISIONS[key] != null ? { revision: SEED_REVISIONS[key], fingerprint: null, source: 'published Nov 16 2026' } : null;
  const ref = rec || seed;
  let revisionInfo = { current: rev.revision, recorded: ref ? ref.revision : null, recordedSource: ref ? ref.source || 'last scan' : null, modId: key };
  if (rev.revision == null) add('revision', 'warn', `Can't read the revision: ${rev.error}`);
  else if (!ref) add('revision', 'warn', `No earlier revision on record for ${key}; current revision is ${rev.revision}. Use "Mark as uploaded" after uploading.`);
  else if (rev.revision < ref.revision) add('revision', 'fail', `Revision ${rev.revision} is lower than the recorded ${ref.revision} (${revisionInfo.recordedSource}). This looks like an old copy.`);
  else if (rev.revision > ref.revision) add('revision', 'info', `Revision ${rev.revision} is newer than the recorded ${ref.revision} (${revisionInfo.recordedSource})`);
  else if (ref.fingerprint && ref.fingerprint !== fingerprint) add('revision', 'fail', `Files changed since revision ${ref.revision} was recorded, but mod.json is still at ${rev.revision}. Bump the revision before uploading.`);
  else if (ref.fingerprint) add('revision', 'warn', `Revision ${rev.revision} is not newer than the recorded ${ref.revision}, and nothing changed since. Bump it only if you are uploading.`);
  else add('revision', 'warn', `Revision ${rev.revision} is not newer than the recorded ${ref.revision} (${revisionInfo.recordedSource}). Bump it before uploading a change.`);

  const checks = CHECKS.map(([k, label]) => {
    const list = items[k];
    const c = list.counts || { fail: 0, warn: 0, info: 0 };
    const status = c.fail ? 'fail' : c.warn ? 'warn' : 'pass';
    return { id: k, label, status, fail: c.fail || 0, warn: c.warn || 0, items: list.filter((x) => x.level !== 'info' || k === 'size' || k === 'revision' || x.msg.startsWith('(more')) };
  });
  const status = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass';
  return { name: pack.name, dir: pack.dir, loose: pack.loose, status, checks, counts, sharedMaterials: shared, fingerprint, revision: revisionInfo };
}

function scanPack(dir, opts = {}) {
  const started = Date.now();
  if (!dir || !isDir(dir)) return { ok: false, error: `Not a folder: ${dir}` };
  const packs = detectPacks(dir, opts.packs).map((p) => scanOne(p, opts));
  const status = packs.some((p) => p.status === 'fail') ? 'fail' : packs.some((p) => p.status === 'warn') ? 'warn' : 'pass';
  return { ok: true, readOnly: true, folder: dir, status, packs, ms: Date.now() - started, scannedAt: new Date().toISOString() };
}

module.exports = { scanPack, scanOne, detectPacks, readRevision, meshNormals, mdlCategories, SEED_REVISIONS, SIZE_LIMIT_BYTES, CHECKS };

if (require.main === module) {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith('--'));
  const hist = args.includes('--history') ? JSON.parse(fs.readFileSync(args[args.indexOf('--history') + 1], 'utf8')) : {};
  const r = scanPack(dir, { history: hist });
  if (args.includes('--json')) { process.stdout.write(JSON.stringify(r, null, 1)); process.exit(r.status === 'fail' ? 1 : 0); }
  if (!r.ok) { console.error(r.error); process.exit(2); }
  for (const p of r.packs) {
    console.log(`\n${p.status.toUpperCase().padEnd(5)} ${p.name}${p.loose ? ' (loose folder)' : ''}  files=${p.counts.files} mdl=${p.counts.mdl} mtl=${p.counts.mtl} meshes=${p.counts.meshesChecked}`);
    for (const c of p.checks) {
      console.log(`  ${c.status.toUpperCase().padEnd(5)} ${c.label}  (fail ${c.fail}, warn ${c.warn})`);
      for (const it of c.items.slice(0, Number(process.env.SCAN_SHOW || 4))) console.log(`        ${it.level}: ${it.msg}${it.file ? '  [' + it.file + ']' : ''}`);
    }
  }
  console.log(`\nRESULT ${r.status.toUpperCase()} in ${r.ms} ms`);
  process.exit(r.status === 'fail' ? 1 : 0);
}
