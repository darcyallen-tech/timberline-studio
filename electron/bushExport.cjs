/**
 * Bush / plant mode (Foliage tab, 0.1.11): salmonberry + fireweed packs via tree_exporter/export_bush.py.
 * Same Blender CLI + pack layout as trees (one FBX per LOD, {id}_bark|PN, {id}_leaf|TN, {id}_impostor|TN, manifest.json),
 * so the Trees viewport loads them unchanged. Tree exports are untouched (export_tree.py is only imported, never edited).
 * Never writes to the PNW mod or a staging_area; nothing is deleted (an overwrite MOVES the old pack to exports/.overwritten).
 * 0.1.23 (P5): optional params.textures (leaf/bark overrides, see tree_exporter/tex_override.py). Only ACTIVE slots are passed;
 * with none the key is removed, so default exports are byte-identical. Per-project choices: <collection>/foliage_textures.json.
 */
const path = require('path');
const os = require('os');
const fsp = require('fs/promises');
const { runTreeCli, DEFAULT_TREE_ROOT, resolveTreeRoot } = require('./treeExport.cjs');
const { rewriteFoliageRecord, sanitizePrefix } = require('./assetPrefix.cjs');

const BUSH_SCRIPT = 'export_bush.py';
const PREVIEW_ROOT = path.join(os.tmpdir(), 'rock-studio-bush-preview');
const fs = require('fs');
// 0.1.18 (P0): presets are data. tree_exporter/presets/foliage/*.json is read by BOTH this file and export_bush.py.
// Built-ins below are only a fallback if the folder is missing (identical values to the JSON files).
const BUILTIN_PRESETS = {
  salmonberry: { preset: 'salmonberry', label: 'Salmonberry', height_m: 1.8, spread_m: 0.4, density: 1.0, leaf_droop: 0.55, seed: 11, berry: 'gold', season: 'berries' },
  fireweed: { preset: 'fireweed', label: 'Fireweed', height_m: 1.6, spread_m: 0.16, density: 1.0, leaf_droop: 0.35, seed: 7, season: 'bloom', flower_shift: 0 },
};
const BUILT_RIGS = ['cane_mound', 'spire_clump', 'upright_woody_shrub', 'mat', 'tussock', 'broadleaf_rosette', 'fern_fountain'];   // 0.1.20: + R3; 0.1.21: + R6 mat, R7 tussock; 0.1.22: + R4 rosette, R5 fern
const UI_DROP = ['pods', 'lod0_budget', 'clumps'];   // 0.1.30: + clumps (exporter picks _1 small / _2 large from the seed)   // exporter-only keys (exporter defaults apply)

const RIG_OF = {};   // 0.1.21: preset id -> rig (R6/R7 ground plants have their own clamps)
const GROUND_RIGS = ['mat', 'tussock', 'broadleaf_rosette', 'fern_fountain'];   // 0.1.22: R4/R5 are ground plants too (same clamps)

let extraFoliageDir = '';
function readPresetDir(dir, catalog) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch { return; }
  for (const f of files) {
    try { const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (r && r.id) catalog[r.id] = r; } catch { /* skip bad file */ }
  }
}
function loadCatalog(scriptRoot) {
  const dir = path.join(scriptRoot || resolveTreeRoot(), 'presets', 'foliage');
  const catalog = {};
  readPresetDir(dir, catalog);
  if (extraFoliageDir) readPresetDir(extraFoliageDir, catalog);
  const presets = {};
  const order = (id) => { const i = ['salmonberry', 'fireweed'].indexOf(id); return i < 0 ? 99 : i; };   // keep 0.1.17 chip order
  for (const [id, r] of Object.entries(catalog).sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0]))) {
    if (!r.enabled || !r.exporter || !BUILT_RIGS.includes(r.rig)) continue;
    const p = { ...r.exporter };
    for (const k of UI_DROP) delete p[k];
    presets[id] = p;
    RIG_OF[id] = r.rig;   // 0.1.21
  }
  return { dir, catalog, presets: Object.keys(presets).length ? presets : { ...BUILTIN_PRESETS } };
}
let PRESETS = loadCatalog().presets;
const FORBIDDEN = [/\\PNW mod(\\|$)/i, /staging_area/i];
const forbidden = (p) => FORBIDDEN.some((re) => re.test(path.resolve(String(p || ''))));

function cleanParams(params, { preview }) {
  const kind = params && PRESETS[params.preset] ? params.preset : 'salmonberry';
  const p = { ...PRESETS[kind], ...(params || {}), preset: kind };
  const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  p.height_m = num(p.height_m, PRESETS[kind].head_shape ? 0.15 : 0.5, 3, PRESETS[kind].height_m);   // 0.1.30: head-shape wildflowers (min 0.15 m)
  const ground = GROUND_RIGS.includes(RIG_OF[kind]);   // 0.1.21: R6 mat / R7 tussock (procedural like R3)
  const r3 = !!PRESETS[kind].crown || ground;   // 0.1.20: R3 upright woody shrub presets carry crown/stems params
  p.spread_m = ground ? num(p.spread_m, 0.1, 3, PRESETS[kind].spread_m) : r3 ? num(p.spread_m, 0.2, 3, PRESETS[kind].spread_m) : num(p.spread_m, 0.05, 1.2, PRESETS[kind].spread_m);
  if (ground) p.height_m = num(params && params.height_m, 0.05, 3, PRESETS[kind].height_m);
  else if (r3) p.height_m = num(params && params.height_m, 0.3, 4, PRESETS[kind].height_m);
  p.density = num(p.density, 0.4, 2, 1);
  if (r3) delete p.leaf_droop; else p.leaf_droop = num(p.leaf_droop, 0, 1, PRESETS[kind].leaf_droop);
  p.seed = Math.max(0, Math.floor(num(p.seed, 0, 1e6, 1)));
  if (r3) {
    delete p.season; delete p.berry; delete p.flower_shift; delete p.card_source;   // R3 cards are procedural until P5
  } else if (kind === 'salmonberry') {
    p.berry = p.berry === 'ruby' ? 'ruby' : 'gold';
    p.season = p.season === 'flowers' ? 'flowers' : 'berries';
    delete p.flower_shift;
  } else {
    p.season = p.season === 'mid' ? 'mid' : 'bloom';
    // Violet-pink shift is preview-only: an export always uses the reference colours.
    p.flower_shift = preview ? num(p.flower_shift, 0, 0.3, 0) : 0;
    delete p.berry;
  }
  if (p.card_source && (typeof p.card_source !== 'string' || forbidden(p.card_source))) delete p.card_source;
  const tex = cleanTextures(params && params.textures);   // 0.1.23 (P5)
  if (tex) p.textures = tex; else delete p.textures;
  return p;
}

const TEX_EXT = /\.(png|tga|jpe?g)$/i;
/** 0.1.23 (P5): keep only active, well-formed leaf/bark overrides (same rule as tex_override.active_slots). */
function cleanTextures(t) {
  if (!t || typeof t !== 'object') return null;
  const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  const out = {};
  for (const k of ['leaf', 'bark']) {
    const s = t[k];
    if (!s || typeof s !== 'object') continue;
    let source = ['default', 'library', 'file'].includes(s.source) ? s.source : 'default';
    let p = source === 'default' ? null : String(s.path || '');
    if (p && (forbidden(p) || !TEX_EXT.test(p) || !fs.existsSync(p))) { source = 'default'; p = null; }
    if (!p) source = 'default';
    const c = { source, hue: num(s.hue, -180, 180, 0), sat: num(s.sat, 0, 2, 1), val: num(s.val, 0, 2, 1), alpha: k === 'leaf' && s.alpha === 'image' ? 'image' : 'builtin' };
    if (p) c.path = p;
    if (source !== 'default' || c.hue !== 0 || c.sat !== 1 || c.val !== 1) out[k] = c;
  }
  return Object.keys(out).length ? out : null;
}

const TEX_FILE = 'foliage_textures.json';
async function readTexFile(collectionDir) {
  try {
    const v = JSON.parse(await fsp.readFile(path.join(collectionDir, TEX_FILE), 'utf8'));
    return v && typeof v === 'object' && v.presets && typeof v.presets === 'object' ? v.presets : {};
  } catch { return {}; }
}

const LOD2_FILE_LIMIT = 262144;

function packChecks(m) {
  const list = Array.isArray(m && m.bush_checks) ? m.bush_checks : [];
  const checks = [{ id: 'ok', label: 'Exporter ok', pass: !!(m && m.ok), na: false, warn: false, detail: m && m.ok ? '' : 'a check failed' }, ...list.map((c) => ({ ...c, na: false }))];
  return { checks, allPass: checks.every((c) => c.pass) };
}

async function runBush({ blenderPath, scriptRoot, params, outRoot, name, paramsPath, onLine, onChild }) {
  const root = scriptRoot || DEFAULT_TREE_ROOT;
  const scriptPath = path.join(root, BUSH_SCRIPT);
  try { await fsp.access(scriptPath); } catch { return { ok: false, exportOk: false, scriptMissing: true, error: `${BUSH_SCRIPT} not found in ${root}` }; }
  try { await fsp.access(blenderPath); } catch { return { ok: false, exportOk: false, error: `Blender not found: ${blenderPath}` }; }
  if (forbidden(outRoot)) return { ok: false, exportOk: false, error: `Refusing to write to ${outRoot}` };
  await fsp.mkdir(outRoot, { recursive: true });
  await fsp.writeFile(paramsPath, JSON.stringify(params, null, 1));
  const r = await runTreeCli({ blenderPath, scriptPath, paramsPath, outDir: outRoot, name, onChild, onLine });
  const packDir = r.packDir || path.join(outRoot, name);
  let manifest = null;
  try { manifest = JSON.parse(await fsp.readFile(path.join(packDir, 'manifest.json'), 'utf8')); } catch { /* none */ }
  const ev = packChecks(manifest);
  // TF3 Model Editor: the LOD2 (Atlas LOD / far sprite) mesh file must be < 262,144 B -> re-stat what was written.
  try {
    const f = `${name}_lod2.fbx`;
    const st = await fsp.stat(path.join(packDir, f));
    const ok = st.size < LOD2_FILE_LIMIT;
    ev.checks.push({ id: 'lod2disk', label: 'LOD2 mesh file < 262,144 B (on disk)', pass: ok, na: false, warn: false, detail: `${f} ${st.size} B` });
    ev.allPass = ev.allPass && ok;
  } catch { /* no pack */ }
  return { ok: !!r.ok && ev.allPass, exportOk: !!r.exportOk && !!manifest, error: r.error, packDir, name, manifest, checks: ev.checks, stderr: r.ok ? undefined : String(r.stderr || '').slice(-2000) };
}

/** 0.1.58: every reference image an exportable preset needs (preset ref + clump refs; legacy salmonberry/fireweed photos),
 * checked where the RUNNING exporter reads them (<tree root>/../texgen/bush_refs). A missing file is reported, never faked:
 * the panel turns Preview/Export off and labels the instant proxy as untextured. */
function missingRefs(cat, refDir) {
  const out = {};
  for (const [id, p] of Object.entries(cat.presets || {})) {
    const rec = (cat.catalog || {})[id] || {};
    const clumps = (rec.exporter && rec.exporter.clumps) || {};
    const names = [p.ref, ...Object.values(clumps).map((c) => c && c.ref)].filter((f) => typeof f === 'string' && f);
    if (!p.generator && !p.crown && rec.rig === 'cane_mound') names.push('salmonberry_canes_grey.jpg', 'salmonberry_dense_grey.jpg');
    if (!p.generator && !p.head_shape && rec.rig === 'spire_clump') names.push('fireweed_spire_grey.jpg');
    const miss = [...new Set(names)].map((f) => path.join(refDir, f)).filter((f) => !fs.existsSync(f));
    if (miss.length) out[id] = miss;
  }
  return out;
}


// 0.1.59: list/reopen legacy exports without mutating them; saved editor state wins.
function textureSourceError(params) {
  for(const slot of Object.values(params?.textures||{})) {
    if(!slot||slot.source==='default'||!['library','file'].includes(slot.source)) continue;
    if(!slot.path||forbidden(slot.path)||!TEX_EXT.test(slot.path)||!fs.existsSync(slot.path)) return 'Texture file is missing or invalid: '+(slot.path||'(none selected)');
  }
  return null;
}
const validName = n => /^[A-Za-z0-9_-]+$/.test(String(n || ''));
async function readExportEntry(collectionDir, name) {
  if (!validName(name)) throw new Error('Invalid export name');
  const dir = path.join(collectionDir, 'exports', name);
  let manifest = null, params = null, error = null;
  try { manifest = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8')); } catch {}
  try { params = JSON.parse(await fsp.readFile(path.join(dir, 'editor-settings.json'), 'utf8')).params; } catch {}
  if (!params) params = manifest && manifest.params;
  if (!params) {
    try { params = JSON.parse(await fsp.readFile(path.join(collectionDir, 'exports', `.${name}.bush_params.json`), 'utf8')); } catch {}
  }
  if (!params || !PRESETS[params.preset]) error = 'No editable foliage settings were saved with this export';
  const hasExport = !!manifest && ['lod0','lod1','lod2'].every(l => fs.existsSync(path.join(dir, `${name}_${l}.fbx`)));
  const preview = manifest && manifest.previews;
  const candidates = ['preview_34_colour.png', ...(preview && typeof preview === 'object' ? Object.values(preview).filter(v=>typeof v==='string'&&v.endsWith('.png')) : [])];
  const thumbPath = candidates.map(f=>path.resolve(dir,f)).find(f=>f.toLowerCase().startsWith(path.resolve(dir).toLowerCase()+path.sep)&&fs.existsSync(f)) || null;
  return { name, packDir: dir, params: error ? null : params, manifest, checks: manifest ? packChecks(manifest).checks : null, hasExport, thumbPath, error };
}
async function validatePack(packDir, name) {
  const m = JSON.parse(await fsp.readFile(path.join(packDir, 'manifest.json'), 'utf8'));
  if (!m.ok || m.name !== name) throw new Error('Staged export manifest failed validation');
  const files = new Set(['manifest.json', ...['lod0','lod1','lod2'].map(l=>`${name}_${l}.fbx`)]);
  const collect = x => { if(typeof x==='string' && /\.(fbx|tga|png)$/i.test(x)) files.add(x); else if(x&&typeof x==='object') Object.values(x).forEach(collect); };
  collect(m.fbx); collect(m.textures); collect(m.previews);
  for(const f of files) {
    const full = path.resolve(packDir,f);
    if(!full.toLowerCase().startsWith(path.resolve(packDir).toLowerCase()+path.sep)) throw new Error('Export file escapes pack');
    const st=await fsp.stat(full);if(!st.isFile()||!st.size) throw new Error('Incomplete export: '+f);
  }
  return m;
}
async function transactionalExport({outRoot,name,overwrite,params,build}) {
  const target=path.join(outRoot,name);
  const present=await fsp.access(target).then(()=>true,()=>false);
  if(present&&!overwrite) return {ok:false,exportOk:false,error:`${name} already exists. Nothing was exported.`};
  await fsp.mkdir(path.join(outRoot,'.pending'),{recursive:true});
  const staging=await fsp.mkdtemp(path.join(outRoot,'.pending',name+'_'));
  let archived=null;
  try {
    const r=await build(staging,path.join(staging,'params.json'));
    if(!r.ok||!r.exportOk) return {...r,exportOk:false,error:r.error||'Export checks failed; previous export kept'};
    const pack=path.join(staging,name);
    const manifest=await validatePack(pack,name);
    await fsp.writeFile(path.join(pack,'editor-settings.json'),JSON.stringify({schema:'timberline.foliage-editor/1',params},null,1));
    const nowPresent=await fsp.access(target).then(()=>true,()=>false);
    if(nowPresent&&!overwrite) throw new Error('Export name was taken while building; existing export kept');
    if(nowPresent) {
      const b=path.join(outRoot,'.overwritten');await fsp.mkdir(b,{recursive:true});
      archived=path.join(b,`${name}_${new Date().toISOString().replace(/[:.]/g,'-')}_${require('crypto').randomUUID()}`);
      await fsp.rename(target,archived);
    }
    try { await fsp.rename(pack,target); }
    catch(err) { if(archived) {await fsp.rename(archived,target);archived=null;} throw err; }
    return {...r,packDir:target,manifest,backupDir:archived};
  } catch(err) {return {ok:false,exportOk:false,error:err.message,packDir:undefined};}
  finally {await fsp.rm(staging,{recursive:true,force:true}).catch(()=>{});}
}

let bushRefOverride = '';
let foliagePrefix = 'tl_';
function setBushRefDir(dir) { bushRefOverride = dir ? String(dir) : ''; }
function setFoliagePrefix(prefix) { foliagePrefix = sanitizePrefix(prefix); }
function setExtraFoliageDir(dir) {
  extraFoliageDir = dir && fs.existsSync(dir) ? String(dir) : '';
  if (extraFoliageDir) process.env.TIMBERLINE_FOLIAGE_PRESETS = extraFoliageDir;
  else delete process.env.TIMBERLINE_FOLIAGE_PRESETS;
  PRESETS = loadCatalog().presets;
}
function presentCatalog(cat) {
  const catalog = {};
  for (const [id, rec] of Object.entries(cat.catalog || {})) catalog[id] = rewriteFoliageRecord(rec, foliagePrefix);
  return { ...cat, catalog };
}
function resolveBushRefDir(scriptRoot) {
  if (bushRefOverride && fs.existsSync(bushRefOverride)) return bushRefOverride;
  const bundled = path.join(scriptRoot || DEFAULT_TREE_ROOT, '..', 'texgen', 'bush_refs');
  const pack = path.join(scriptRoot || DEFAULT_TREE_ROOT, '..', 'packs', 'pnw', 'bush_refs');
  if (fs.existsSync(pack)) return pack;
  return bundled;
}
function register(ipcMain, { safeJoin, fixLegacyPath } = {}) {
  let exportBusy = false;
  let previewBusy = false;
  let child = null;
  ipcMain.handle('bush:presets', async (_e, { scriptRoot } = {}) => {
    const cat = loadCatalog(scriptRoot);
    PRESETS = cat.presets;
    const refDir = resolveBushRefDir(scriptRoot);
    const refs = { salmonberry: path.join(refDir, 'salmonberry_canes_grey.jpg'), salmonberry_dense: path.join(refDir, 'salmonberry_dense_grey.jpg'), fireweed: path.join(refDir, 'fireweed_spire_grey.jpg') };
    const shown = presentCatalog(cat);
    return { presets: PRESETS, refs, catalog: Object.values(shown.catalog), presetsDir: cat.dir, refsDir: refDir, missingRefs: missingRefs(cat, refDir), exportPrefix: foliagePrefix };
  });
  ipcMain.handle('bush:preview', async (e, opts = {}) => {
    if (previewBusy || exportBusy) return { ok: false, error: 'A foliage build is already running' };
    const textureError=textureSourceError(opts.params);if(textureError)return {ok:false,exportOk:false,error:textureError};
    previewBusy=true;
    try {
    const params = cleanParams(opts.params, { preview: true });
    const t0 = Date.now();
    const runDir = path.join(PREVIEW_ROOT, `${new Date().toISOString().replace(/[:.]/g, '-')}_${params.preset}`);  // new folder per run; nothing deleted
    const name = `${params.preset}_s${params.seed}`;
    const send = (line) => { try { e.sender.send('bush:progress', { line, elapsed: (Date.now() - t0) / 1000 }); } catch { /* gone */ } };
    const r = await runBush({ blenderPath: opts.blenderPath, scriptRoot: opts.scriptRoot, params, outRoot: runDir, name, paramsPath: path.join(PREVIEW_ROOT, `${path.basename(runDir)}.json`), onLine: send, onChild: (c) => (child = c) });
    child = null;
    return { ...r, preview: true, elapsed_s: (Date.now() - t0) / 1000 };
    } finally {previewBusy=false;child=null;}
  });
  ipcMain.handle('bush:listExports', async (_e, { collectionDir } = {}) => {
    if (!collectionDir) return [];
    try { return (await fsp.readdir(path.join(fixLegacyPath ? fixLegacyPath(collectionDir) : collectionDir, 'exports'), { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name); } catch { return []; }
  });
  ipcMain.handle('bush:listAssets', async (_e, {collectionDir}={}) => {
    if(!collectionDir) return [];
    const dir=fixLegacyPath?fixLegacyPath(collectionDir):collectionDir;
    const items=await fsp.readdir(path.join(dir,'exports'),{withFileTypes:true}).catch(()=>[]);
    return Promise.all(items.filter(d=>d.isDirectory()&&validName(d.name)).sort((a,b)=>a.name.localeCompare(b.name)).map(d=>readExportEntry(dir,d.name)));
  });
  ipcMain.handle('bush:readExport', async (_e,{collectionDir,name}={})=> {
    try {if(!collectionDir)throw new Error('Pick a collection first');return {ok:true,...await readExportEntry(fixLegacyPath?fixLegacyPath(collectionDir):collectionDir,name)};}
    catch(e){return {ok:false,error:e.message};}
  });
  ipcMain.handle('bush:texLoad' , async (_e, { collectionDir } = {}) => {   // 0.1.23 (P5)
    if (!collectionDir) return {};
    return readTexFile(fixLegacyPath ? fixLegacyPath(collectionDir) : collectionDir);
  });
  ipcMain.handle('bush:texSave', async (_e, { collectionDir, preset, textures } = {}) => {
    if (!collectionDir || !/^[A-Za-z0-9_-]+$/.test(String(preset || ''))) return { ok: false, error: 'collection and preset required' };
    const dir = fixLegacyPath ? fixLegacyPath(collectionDir) : collectionDir;
    if (forbidden(dir)) return { ok: false, error: `Refusing to write to ${dir}` };
    const presets = await readTexFile(dir);
    const t = cleanTextures(textures);
    if (t) presets[preset] = t; else delete presets[preset];   // a key in our own JSON, not a file
    const fp = path.join(dir, TEX_FILE); const tmp = `${fp}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ schema: 'timberline.foliage_textures/1', presets }, null, 1));
    await fsp.rename(tmp, fp);
    return { ok: true, path: fp };
  });
  ipcMain.handle('bush:export', async (_e, opts = {}) => {
    const { blenderPath, scriptRoot, name: requestedName, overwrite = false } = opts;
    let name=requestedName;
    const collectionDir = fixLegacyPath ? fixLegacyPath(opts.collectionDir) : opts.collectionDir;
    if (!collectionDir) return { ok: false, error: 'Pick a collection first' };
    if (!/^[A-Za-z0-9_-]+$/.test(String(name || ''))) return { ok: false, error: `Invalid export name: ${name}` };
    if (forbidden(collectionDir)) return { ok: false, error: `Refusing to write to ${collectionDir}` };
    const params = cleanParams(opts.params, { preview: false });
    const outRoot = path.join(collectionDir, 'exports');
    const names=await fsp.readdir(outRoot,{withFileTypes:true}).catch(()=>[]);
    name=names.find(d=>d.isDirectory()&&d.name.toLowerCase()===name.toLowerCase())?.name||name;
    const target = safeJoin ? safeJoin(outRoot, name) : path.join(outRoot, name);
    if (exportBusy || previewBusy) return {ok:false,exportOk:false,error:'A foliage build is already running'};
    // Do not silently switch missing custom textures back to the defaults.
    const textureError=textureSourceError(opts.params);if(textureError)return {ok:false,exportOk:false,error:textureError};
    exportBusy=true;
    try {
      return await transactionalExport({outRoot,name,overwrite,params:{...params,name,textures:opts.params?.textures||null},build:(staging,paramsPath)=>runBush({blenderPath,scriptRoot,params:{...params,name},outRoot:staging,name,paramsPath})});
    } finally { exportBusy=false; }

  });
}

module.exports = { register, setBushRefDir, setFoliagePrefix, setExtraFoliageDir, resolveBushRefDir, get PRESETS() { return PRESETS; }, loadCatalog, cleanParams, cleanTextures, packChecks, missingRefs, readExportEntry, validatePack, transactionalExport };
