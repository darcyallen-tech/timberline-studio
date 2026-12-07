'use strict';
/**
 * Tree export (Modder's Tree_Exporter/export_tree.py, v1) — no Electron imports so the
 * same code can be driven from main.cjs and from a plain `node` test.
 * CLI: blender -b -P export_tree.py -- --params params.json --out <root> --name <id>
 */
const path = require('node:path');
const fsp = require('node:fs/promises');
const failedRuns = require('./failedRuns.cjs');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { bundledTreeExporter } = require('./bundledResources.cjs');

function bundledTreeRoot() {
  return bundledTreeExporter({
    resourcesPath: process.resourcesPath || '',
    appRoot: path.join(__dirname, '..'),
  }) || path.join(__dirname, '..', 'tree_exporter');
}
const BUNDLED_TREE_ROOT = bundledTreeRoot();
const DEFAULT_TREE_ROOT = BUNDLED_TREE_ROOT;
/** Tree exporter shipped with the app (extraResources when packaged). A Settings or env path overrides it when that folder has export_tree.py. */
function resolveTreeRoot(root) {
  const fsSync = require('node:fs');
  const bundled = bundledTreeRoot();
  const envRoot = process.env.TIMBERLINE_TREE_EXPORTER && String(process.env.TIMBERLINE_TREE_EXPORTER).trim();
  const asked = root && String(root).trim() ? String(root).trim() : (envRoot || bundled);
  if (fsSync.existsSync(path.join(asked, 'export_tree.py'))) return asked;
  if (asked !== bundled && fsSync.existsSync(path.join(bundled, 'export_tree.py'))) return bundled;
  return asked;
}
const DEFAULT_SPECIES_PRESETS = path.join(bundledTreeRoot(), 'tree_species_presets.json');
const TREE_SCRIPT = 'export_tree.py';
const LOD2_LIMIT = 256 * 1024;
/** v2.6 geometry keys: sent only when the installed schema lists them and the user set them (null = preset). */
const V26_KEYS = ['stem_count', 'stem_splay', 'limb_crook', 'leader_droop', 'trunk_fork_height', 'bark_tile'];
async function readSchema(root) {
  try {
    return JSON.parse(await fsp.readFile(path.join(root, 'tree_param_schema.json'), 'utf8'));
  } catch {
    return null;
  }
}
const V24_KEYS = ['branch_density', 'leaf_fullness', 'growth_form', 'trunk_lean', 'wind_sweep', 'wind_dir'];

/** Bark moss (params.json "bark_moss" block) needs export_tree.py >= this. Single source of truth (UI reads info.mossMinExporter). */
const MOSS_MIN_EXPORTER = '2.7.0';
const MOSS_MIN = MOSS_MIN_EXPORTER.split('.').map(Number);

/** Parse VERSION = "tree_exporter vX.Y" from export_tree.py. */
async function scriptVersion(scriptPath) {
  try {
    const src = await fsp.readFile(scriptPath, 'utf8');
    const m = /^VERSION\s*=\s*["']([^"']*)["']/m.exec(src);
    const label = m ? m[1] : null;
    const v = label ? /v(\d+)(?:\.(\d+))?/.exec(label) : null;
    const major = v ? Number(v[1]) : 0;
    const minor = v && v[2] ? Number(v[2]) : 0;
    const pv = label ? /v(\d+)\.(\d+)\.(\d+)/.exec(label) : null;
    const patch = pv ? Number(pv[3]) : 0;
    const atLeast = (M, m) => major > M || (major === M && minor >= m);
    const atLeast3 = (M, m, p) => major > M || (major === M && (minor > m || (minor === m && patch >= p)));
    return { label, major, minor, patch, trunkKink: atLeast(2, 3), v24: atLeast(2, 4), v2612: atLeast3(2, 6, 12), barkMoss: atLeast3(MOSS_MIN[0], MOSS_MIN[1], MOSS_MIN[2]) };
  } catch {
    return { label: null, major: 0, minor: 0, patch: 0, trunkKink: false, v24: false, v2612: false, barkMoss: false };
  }
}

async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

function parseJsonLine(stdout) {
  const lines = String(stdout).split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const idx = lines[i].indexOf('@@JSON@@');
    if (idx !== -1) {
      try {
        return JSON.parse(lines[i].slice(idx + 8).trim());
      } catch (err) {
        return { ok: false, error: `Failed to parse @@JSON@@: ${err.message}` };
      }
    }
  }
  return { ok: false, error: 'No @@JSON@@ result line from Blender' };
}

function missingScriptMessage(scriptPath) {
  return (
    `Tree exporter not found: ${scriptPath}. The Trees tab needs Modder's export_tree.py ` +
    `(plus tga_io.py) in the Tree_Exporter folder — see TREE_CLI.md.`
  );
}

/** Script presence, the species the script supports (parsed from its SPECIES dict) and the preset file. */
async function treeInfo(root = resolveTreeRoot(), presetsPath = DEFAULT_SPECIES_PRESETS) {
  root = resolveTreeRoot(root);
  if (!require('node:fs').existsSync(presetsPath)) presetsPath = path.join(root, 'tree_species_presets.json');
  const scriptPath = path.join(root, TREE_SCRIPT);
  const info = {
    root,
    scriptPath,
    scriptExists: await exists(scriptPath),
    tgaIoExists: await exists(path.join(root, 'tga_io.py')),
    supportedSpecies: [],
    presetsPath,
    presets: null,
    error: null,
  };
  if (info.scriptExists) {
    const sv = await scriptVersion(scriptPath);
    info.exporterVersion = sv.label;
    info.supportsTrunkKink = sv.trunkKink;
    info.supportsV24 = sv.v24;
    info.supportsBarkMoss = sv.barkMoss;
    info.mossMinExporter = MOSS_MIN_EXPORTER;
    info.foliageArchetypes = {};
    try {
      const src = await fsp.readFile(scriptPath, 'utf8');
      const start = src.indexOf('SPECIES = {');
      const end = src.indexOf('\nDEFAULTS', start);
      if (start !== -1) {
        const block = src.slice(start, end === -1 ? undefined : end);
        const re = /^ {4}"([A-Za-z0-9_]+)"\s*:\s*\{/gm;
        let m;
        const starts = [];
        while ((m = re.exec(block))) {
          info.supportedSpecies.push(m[1]);
          starts.push([m[1], m.index]);
        }
        // v2.4: per-species foliage_archetype (read-only label in the UI).
        starts.forEach(([k, at], i) => {
          const body = block.slice(at, i + 1 < starts.length ? starts[i + 1][1] : undefined);
          const fa = /["']foliage_archetype["']\s*:\s*["']([^"']+)["']/.exec(body);
          if (fa) info.foliageArchetypes[k] = fa[1];
        });
      }
    } catch (err) {
      info.error = `Could not read ${scriptPath}: ${err.message}`;
    }
  } else {
    info.error = missingScriptMessage(scriptPath);
  }
  // v2.6+: the schema is authoritative. species enum = chips; family enum = family-only (generic) export.
  const schema = info.scriptExists ? await readSchema(root) : null;
  const props = (schema && schema.properties) || {};
  const enumOf = (k) => (props[k] && Array.isArray(props[k].enum) ? props[k].enum.filter((x) => typeof x === 'string') : []);
  info.families = enumOf('family');
  info.supportsFamily = info.families.length > 0;
  const famSet = new Set(info.families);
  const schemaSpecies = enumOf('species');
  info.supportedSpecies = [...new Set([...schemaSpecies, ...info.supportedSpecies.filter((s) => !famSet.has(s))])];
  info.v26Params = {};
  for (const k of V26_KEYS) {
    const d = props[k];
    if (!d) continue;
    const types = [].concat(d.type || []);
    info.v26Params[k] = { min: Number(d.minimum ?? 0), max: Number(d.maximum ?? 1), integer: types.includes('integer'), description: String(d.description || '') };
  }
  // v2.6.4: x-species-bark-tile-default.species[sp][age] = { height_m, bark_tile_m } (scales linearly with height_m).
  const btd = schema && schema['x-species-bark-tile-default'];
  info.barkTileDefaults = btd && btd.species && typeof btd.species === 'object' ? btd.species : null;
  if (!info.supportedSpecies.length) info.supportedSpecies = ['western_redcedar'];
  try {
    info.presets = JSON.parse(await fsp.readFile(presetsPath, 'utf8'));
  } catch (err) {
    info.presets = null;
    if (!info.error) info.error = `Species presets not readable (${presetsPath}): ${err.message}`;
  }
  return info;
}

/** Last meaningful stderr line: prefer "export_tree FAILED: ..." / Error / Exception lines, else the last non-empty line. */
function lastErrorLine(stderr) {
  const ls = String(stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = ls.length - 1; i >= 0; i--) if (/FAILED|Error|Exception/.test(ls[i]) && !/Warning/.test(ls[i])) return ls[i].slice(0, 300);
  return ls.length ? ls[ls.length - 1].slice(0, 300) : '';
}

/** Full Blender stdout+stderr + exit code -> <pack>/<kind>_log.txt, or <outRoot>/<name>_log.txt if the pack folder was never created. */
async function writeRunLog({ packDir, outRoot, name, logKind, r }) {
  const kind = logKind === 'preview' ? 'preview' : 'export';
  const body =
    `=== ${kind} ${name} ${new Date().toISOString()} ===\n--- stdout ---\n${r.stdout || ''}\n--- stderr ---\n${r.stderr || ''}\n` +
    (r.error ? `--- error ---\n${r.error}\n` : '') +
    `--- exit code: ${r.exitCode === undefined || r.exitCode === null ? 'none (spawn failed or killed)' : r.exitCode} ---\n`;
  const target = (await exists(packDir)) ? path.join(packDir, `${kind}_log.txt`) : path.join(outRoot, `${name}_log.txt`);
  try {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, body, 'utf8');
    return target;
  } catch {
    return null;
  }
}

/** Failed runs are copied here (outside out/, never touched by preview cleanup). 0.1.69: each gets a marker file and only
 * marked folders are auto-pruned to the newest failedRunsKeep (setting; 0 = never auto-prune). */
const LAST_FAILED_ROOT = path.join(os.tmpdir(), 'rock-studio-tree-preview', 'last_failed');
let failedRunsKeep = failedRuns.DEFAULT_KEEP;
function setFailedRunsKeep(n) {
  failedRunsKeep = failedRuns.normKeep(n);
  return failedRunsKeep;
}
function getFailedRunsKeep() {
  return failedRunsKeep;
}
function stamp(d = new Date()) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}
/** Copy a failed run's pack folder (+ root <name>_log.txt and the params file sent to Blender) to last_failed/<Name>_<stamp>/. Returns the path or null. */
async function keepFailedRun({ packDir, outRoot, name, paramsPath }) {
  try {
    let dest = path.join(LAST_FAILED_ROOT, `${name}_${stamp()}`);
    for (let i = 2; await exists(dest); i++) dest = path.join(LAST_FAILED_ROOT, `${name}_${stamp()}_${i}`);
    await fsp.mkdir(dest, { recursive: true });
    await failedRuns.writeMarker(dest, { kind: 'last_failed', name });
    if (await exists(packDir)) await fsp.cp(packDir, dest, { recursive: true, force: true });
    const rootLog = path.join(outRoot, `${name}_log.txt`);
    if (await exists(rootLog)) await fsp.copyFile(rootLog, path.join(dest, path.basename(rootLog)));
    if (paramsPath && (await exists(paramsPath))) {
      const pp = path.join(dest, 'params.json');
      await fsp.copyFile(paramsPath, (await exists(pp)) ? path.join(dest, 'params_sent.json') : pp);
    }
    await pruneLastFailed();
    return dest;
  } catch (err) {
    console.warn('[treeExport] keepFailedRun failed', err?.message ?? err);
    return null;
  }
}
async function pruneLastFailed() {
  return failedRuns.pruneRuns(LAST_FAILED_ROOT, failedRunsKeep);
}

function runTreeCli({ blenderPath, scriptPath, paramsPath, outDir, name, onChild, onLine, extraArgs = [] }) {
  return new Promise((resolve) => {
    const args = ['-b', '-P', scriptPath, '--', '--params', paramsPath, '--out', outDir];
    if (name) args.push('--name', String(name));
    args.push(...extraArgs);
    let stdout = '';
    let stderr = '';
    const child = spawn(blenderPath, args, { windowsHide: true, cwd: path.dirname(scriptPath), env: process.env });
    if (onChild) onChild(child);
    child.stdout.on('data', (c) => {
      const t = c.toString();
      stdout += t;
      if (onLine) {
        const ls = t.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('@@JSON@@'));
        if (ls.length) onLine(ls[ls.length - 1].slice(0, 160));
      }
    });
    child.stderr.on('data', (c) => (stderr += c.toString()));
    child.on('error', (err) => resolve({ ok: false, error: `Failed to spawn Blender: ${err.message}`, stdout, stderr }));
    child.on('close', (code) => {
      const r = parseJsonLine(stdout);
      if (!r.ok && !r.error) r.error = `Blender exited with code ${code}`;
      if (r.ok === undefined) r.ok = code === 0;
      resolve({ ...r, exitCode: code, stdout, stderr });
    });
  });
}

/** Manifest checks → pass/fail badges. Any failure = Export FAILED. */
function evaluateTreeChecks(m, name) {
  const out = [];
  // warn = passes (not a failure) but shown amber with its reason.
  const add = (id, label, pass, detail, na, warn) => out.push({ id, label, pass: na ? true : Boolean(pass), na: Boolean(na), warn: Boolean(warn) && Boolean(pass), detail: detail || '' });
  if (!m || typeof m !== 'object') {
    add('manifest', 'manifest.json', false, 'missing or unreadable');
    return { checks: out, allPass: false };
  }
  const c = m.checks || {};
  const lods = m.lods || {};
  add('ok', 'Exporter ok', m.ok === true, m.ok === true ? '' : String(m.error || 'ok=false'));

  // v2.0: entries {status: pass|fail|n/a, reason?}; v1: {pass: bool}. n/a is not a failure.
  const vf = c.vflip_check && typeof c.vflip_check === 'object' ? c.vflip_check : {};
  const vfEntries = Object.entries(vf);
  const stat = (v) => {
    if (!v || typeof v !== 'object') return 'fail';
    if (typeof v.status === 'string') { const t = v.status.toLowerCase(); return t === 'pass' ? 'pass' : t === 'warn' || t === 'warning' ? 'warn' : t === 'n/a' || t === 'na' || t === 'not_applicable' ? 'n/a' : 'fail'; }
    return v.pass === true ? 'pass' : 'fail';
  };
  const vfFail = vfEntries.filter(([, v]) => stat(v) === 'fail').map(([k]) => k);
  const vfNa = vfEntries.filter(([, v]) => stat(v) === 'n/a');
  const vfWarn = vfEntries.filter(([, v]) => stat(v) === 'warn');
  const vfPass = vfEntries.length - vfFail.length - vfNa.length - vfWarn.length;
  // v2.5: checks.vflip_status (pass|warn|fail) + checks.vflip_warnings {file: {status, reason}}; older keys are the fallback.
  // vflip_all_pass stays true on a warn.
  const vw = c.vflip_warnings && typeof c.vflip_warnings === 'object' ? Object.entries(c.vflip_warnings) : [];
  for (const [k, v] of vw) {
    const st = v && typeof v === 'object' && typeof v.status === 'string' ? v.status.toLowerCase() : 'warn';
    if ((st === 'warn' || st === 'warning') && !vfWarn.some(([kk]) => kk === k)) vfWarn.push([k, v && typeof v === 'object' ? v : { reason: String(v) }]);
  }
  const vs = typeof c.vflip_status === 'string' ? c.vflip_status.toLowerCase() : null;
  const why = (v) => (v && (v.reason || v.message)) || '';
  add('vflip', 'vflip_check', vs ? vs !== 'fail' && vfFail.length === 0 : vfFail.length === 0 && (vfEntries.length > 0 || c.vflip_all_pass === true),
    [vfFail.length ? `fail: ${vfFail.join(', ')}` : `${vfPass} pass, ${vfWarn.length} warn, ${vfNa.length} n/a`,
      ...vfWarn.map(([k, v]) => `warn ${k}: ${why(v) || 'warning'}`)].join('\n'), false, vfWarn.length > 0 || vs === 'warn');
  if (vfNa.length) add('vflip_na', `vflip n/a ×${vfNa.length}`, true, vfNa.map(([k, v]) => `${k}: ${v.reason || 'n/a'}`).join('\n'), true);

  const black = c.black_in_uv_pct || {};
  const bVals = Object.entries(black);
  const bBad = bVals.filter(([, v]) => !(Number(v) < 3));
  add('black', 'No black inside UVs', c.black_in_uv_ok === true && bVals.length > 0 && bBad.length === 0,
    bVals.map(([k, v]) => `${k} ${Number(v).toFixed(2)}%`).join(' · '));

  const l2 = lods.lod2 || {};
  const l2ok = c.lod2_under_256kb === true && Number(l2.mesh_bytes_est) < LOD2_LIMIT && Number(l2.fbx_bytes) < LOD2_LIMIT;
  add('lod2', 'LOD2 < 256 KB', l2ok, `mesh ${(Number(l2.mesh_bytes_est) / 1024).toFixed(1)} KB · fbx ${(Number(l2.fbx_bytes) / 1024).toFixed(1)} KB`);

  const sink = Number(m.sink_m);
  const zBad = ['lod0', 'lod1', 'lod2'].filter((k) => !lods[k] || Math.abs(Number(lods[k].z_min) + sink) > 0.002);
  const originOk = Math.abs(Number(m.lowest_root_lobe_z ?? NaN)) < 1e-4;
  add('sink', 'Same sink + origin all LODs', c.same_sink_all_lods === true && zBad.length === 0 && originOk,
    `sink ${sink.toFixed(3)} m${zBad.length ? ` · z_min off: ${zBad.join(', ')}` : ''}${originOk ? '' : ' · root lobe not at z=0'}`);

  const mats = m.materials || {};
  const id = name || m.name;
  const bark = `${id}_bark|PN`;
  const leaf = `${id}_leaf|TN`;
  const clump = `${id}_clump|TN`;
  const imp = `${id}_impostor|TN`;
  const same = (a, b) => Array.isArray(a) && a.length === b.length && b.every((x) => a.includes(x));
  const v2mats = 'clump' in mats;
  // v2.7.0 bark moss: extra band material on LOD0/LOD1 only when the manifest says moss was enabled.
  const bm = m.bark_moss && typeof m.bark_moss === 'object' ? m.bark_moss : null;
  const mossOn = Boolean(bm && ((bm.resolved && bm.resolved.enabled === true) || bm.enabled === true));
  const moss0 = `${id}_barkmoss|PN`;
  const moss1 = `${id}_barkmoss_lod1|PN`;
  const lod0Want = mossOn ? [bark, leaf, moss0] : [bark, leaf];
  const lod1Want = (v2mats ? [bark, clump] : [bark, leaf]).concat(mossOn ? [moss1] : []);
  const keysOk = !v2mats || (mats.bark === bark && mats.leaf === leaf && mats.clump === clump && mats.impostor === imp);
  const matOk = keysOk && same(mats.lod0, lod0Want) && same(mats.lod1, lod1Want) && same(mats.lod2, [imp]);
  add('mats', v2mats ? 'Materials |PN |TN clump|TN impostor|TN' : 'Materials |PN |TN impostor|TN', matOk,
    matOk ? `LOD0 ${lod0Want.join('+')} · LOD1 ${lod1Want.join('+')} · LOD2 ${imp}` : `got ${JSON.stringify({ bark: mats.bark, leaf: mats.leaf, clump: mats.clump, impostor: mats.impostor, lod0: mats.lod0, lod1: mats.lod1, lod2: mats.lod2 })}`);

  // v2.0 checks
  const cw = c.crown_width_match;
  if (cw && typeof cw === 'object') {
    const req = Number(cw.crown_width_requested_m), built = Number(cw.crown_width_built_m), err = Number(cw.err_pct);
    add('crown', 'Crown width match', cw.ok === true, `built ${built.toFixed(2)} m vs requested ${req.toFixed(2)} m (${err >= 0 ? '+' : ''}${err.toFixed(2)}%)`);
  }
  const lp = c.leaf_pivot_on_mesh;
  if (lp && typeof lp === 'object') {
    // v2.5.1: status pass|warn|fail (+ gap, reason); older: ok / at_stem_end.
    const lst = typeof lp.status === 'string' ? lp.status.toLowerCase() : null;
    const ok = lst ? lst !== 'fail' : typeof lp.ok === 'boolean' ? lp.ok : lp.at_stem_end === true;
    add('pivot', 'Leaf pivot on mesh', ok, `${lp.at_stem_end ? 'at stem end' : 'NOT at stem end'} · ${lp.cards_checked ?? '?'} cards · attach v ${Number(lp.attach_growth_coord ?? NaN).toFixed(3)}`);
  }
  // v2.5.2: foliage_attached {status, max_gap_m, floating_count, tol_m}. Absent on older exporters -> no badge.
  const fa = c.foliage_attached;
  if (fa && typeof fa === 'object') {
    const fst = typeof fa.status === 'string' ? fa.status.toLowerCase() : 'fail';
    const len = (m) => { const v = Number(m); if (!Number.isFinite(v)) return '?'; const a = Math.abs(v); return a < 0.01 ? `${+(v * 1000).toFixed(1)} mm` : a < 1 ? `${+(v * 100).toFixed(1)} cm` : `${+v.toFixed(2)} m`; };
    const n = Number(fa.floating_count);
    const det = `${Number.isFinite(n) ? n : '?'} floating card${n === 1 ? '' : 's'}, worst gap ${len(fa.max_gap_m)} (limit ${len(fa.tol_m)})${fa.reason ? ` - ${fa.reason}` : ''}`;
    add('foliage', 'Foliage attached', fst === 'pass' || fst === 'warn' || fst === 'warning', det, false, fst === 'warn' || fst === 'warning');
  }
  const lh = c.lod_height_match;
  if (lh && typeof lh === 'object') {
    const e = lh.err_pct_vs_lod0 || {};
    add('lodh', 'LOD heights match', lh.ok === true, `LOD0 top ${Number(lh.lod0_top_m).toFixed(2)} m · LOD1 ${Number(e.lod1 ?? NaN).toFixed(2)}% · LOD2 ${Number(e.lod2 ?? NaN).toFixed(2)}% (tol ${lh.tol_pct ?? 2}%)`);
  }

  // Pass 2 (optional until Modder's exporter emits it): UV-mask flip check. not_applicable → N/A, not a fail.
  const uvKey = Object.keys(c).find((k) => /uv.?mask/i.test(k) && !/pass$/i.test(k));
  if (uvKey) {
    const v = c[uvKey];
    const isNA = (x) => x === 'not_applicable' || (x && typeof x === 'object' && (x.status === 'not_applicable' || x.not_applicable === true));
    const entries = v && typeof v === 'object' && !('pass' in v) && !('status' in v) ? Object.entries(v) : [[uvKey, v]];
    const live = entries.filter(([, x]) => !isNA(x));
    const passOf = (x) => x === true || x === 'pass' || (x && typeof x === 'object' && (x.pass === true || x.status === 'pass'));
    const bad = live.filter(([, x]) => !passOf(x)).map(([k]) => k);
    if (!live.length) add('uvmask', 'UV-mask flip', true, 'not_applicable (full-coverage maps)', true);
    else add('uvmask', 'UV-mask flip', bad.length === 0, bad.length ? `fail: ${bad.join(', ')}` : `${live.length} pass${entries.length > live.length ? `, ${entries.length - live.length} N/A` : ''}`);
  }

  // Pass 2: crown bounds within 5% of crown_width_m.
  const want = Number(m.crown_width_m ?? (m.params && m.params.crown_width_m));
  const wantM = want;
  // crown_width_m is metres. Prefer explicit crown bounds; else use the overall XY bounds (crown dominates).
  const cb = m.crown_bounds || c.crown_bounds || (m.bounds && m.bounds.crown) || (m.bounds && Array.isArray(m.bounds.min) ? m.bounds : null);
  if (cb != null && !(cw && typeof cw === 'object')) {
    let got = NaN;
    if (typeof cb === 'number') got = cb;
    else if (typeof cb === 'object') {
      if (cb.width_m != null) got = Number(cb.width_m);
      else if (cb.width != null) got = Number(cb.width);
      else if (Array.isArray(cb.min) && Array.isArray(cb.max)) got = Math.max(cb.max[0] - cb.min[0], cb.max[1] - cb.min[1]);
      else if (cb.x != null && cb.y != null) got = Math.max(Number(cb.x), Number(cb.y));
    }
    const explicit = cb && typeof cb === 'object' && typeof cb.pass === 'boolean' ? cb.pass : null;
    const rel = Number.isFinite(got) && wantM > 0 ? Math.abs(got - wantM) / wantM : NaN;
    const pass = explicit != null && !Number.isFinite(rel) ? explicit : rel <= 0.05;
    add('crown', 'Crown within 5% of width', pass,
      Number.isFinite(rel) ? `${got.toFixed(2)} m vs ${wantM.toFixed(2)} m (${(rel * 100).toFixed(1)}%)` : 'crown bounds unreadable');
  }
  // v2.5.1 general warnings: checks.warnings {check_key: {status, reason}} and any checks.<key>.status === 'warn'.
  // Amber badge + reason in tooltip; independent of vflip_status. status 'fail' on a check stays red.
  const KEY_TO_ID = { leaf_pivot_on_mesh: 'pivot', foliage_attached: 'foliage', crown_width_match: 'crown', lod_height_match: 'lodh', lod2_under_256kb: 'lod2', same_sink_all_lods: 'sink', black_in_uv_ok: 'black', black_in_uv_pct: 'black', vflip_check: 'vflip' };
  const low = (x) => (typeof x === 'string' ? x.toLowerCase() : '');
  // v2.6.5: warn-only entries; a 'fail' status there is shown amber, never red.
  const WARN_ONLY_LABEL = { bark_texture_alpha: 'Bark texture alpha' };
  const reasonOf = (v) => (v && typeof v === 'object' ? String(v.reason || v.message || '') + (v.gap != null ? `${v.reason || v.message ? ' ' : ''}(gap ${v.gap})` : '') : v != null ? String(v) : '');
  const flag = (key, v, kind) => {
    const id = KEY_TO_ID[key] || key;
    let chk = out.find((x) => x.id === id);
    if (!chk) {
      chk = { id, label: WARN_ONLY_LABEL[key] || key, pass: true, na: false, warn: false, detail: '' };
      out.push(chk);
    }
    const r = reasonOf(v);
    if (kind === 'fail') chk.pass = false;
    else if (chk.pass && !chk.na) chk.warn = true;
    const line = `${kind}: ${r || kind}`;
    if (!chk.detail.includes(line)) chk.detail = chk.detail ? `${chk.detail}\n${line}` : line;
  };
  if (c.warnings && typeof c.warnings === 'object' && !Array.isArray(c.warnings)) {
    for (const [k, v] of Object.entries(c.warnings)) {
      if (WARN_ONLY_LABEL[k]) { if (low(v && v.status) !== 'pass') flag(k, v, 'warn'); }
      else if (low(v && v.status) === 'fail') flag(k, v, 'fail');
      else if (k !== 'vflip_check') flag(k, v, 'warn');
      else flag(k, v, 'warn');
    }
  }
  for (const [k, v] of Object.entries(c)) {
    if (k === 'warnings' || k === 'vflip_check' || k === 'foliage_attached' || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    const st = low(v.status);
    if (WARN_ONLY_LABEL[k]) { if (st === 'warn' || st === 'warning' || st === 'fail') flag(k, v, 'warn'); continue; }
    if (st === 'warn' || st === 'warning') flag(k, v, 'warn');
    else if (st === 'fail' && KEY_TO_ID[k]) flag(k, v, 'fail');
  }
  // Unknown extra manifest fields are ignored on purpose.

  return { checks: out, allPass: out.every((x) => x.pass) };
}

/** Build the export_tree.py params file content (library params minus UI-only state). */
function cliParamsFrom(params, name, outRoot) {
  const p = { ...(params || {}) };
  delete p.ui;
  delete p.kind;
  p.name = name;
  p.out_dir = outRoot;
  return p;
}

/** Texture keys export_tree.py reads, with the role shown in the app. A missing file there silently becomes a procedural map. */
const TEXTURE_ROLES = {
  bark_texture: 'bark albedo',
  bark_texture_nrm: 'bark normal',
  bark_texture_mga: 'bark MGA',
  branch_texture: 'branch albedo',
  branch_texture_nrm: 'branch normal',
  branch_texture_mga: 'branch MGA',
  leaf_texture: 'leaf albedo',
};
const TEXTURE_KEYS = Object.keys(TEXTURE_ROLES);

/**
 * Moss overlay folder as export_tree.py make_moss_tex() resolves it: set.json (files.albedo/normal/height + mga) or a
 * file-name scan. Returns [{ key, role, path, reason }] for everything the exporter would replace with a placeholder.
 */
async function missingMossTextures(bm) {
  if (!bm || typeof bm !== 'object' || bm.enabled !== true) return [];
  const d = typeof bm.texture_dir === 'string' ? bm.texture_dir.trim() : '';
  if (!d) return [{ key: 'bark_moss.texture_dir', role: 'moss overlay', path: '', reason: 'no moss texture set picked' }];
  let st = null;
  try {
    st = await fsp.stat(d);
  } catch {
    st = null;
  }
  if (!st || !st.isDirectory()) return [{ key: 'bark_moss.texture_dir', role: 'moss overlay folder', path: d, reason: 'folder not found' }];
  const out = [];
  let names = [];
  try {
    names = await fsp.readdir(d);
  } catch {
    names = [];
  }
  let alb = null;
  const sj = path.join(d, 'set.json');
  if (await exists(sj)) {
    try {
      const js = JSON.parse(await fsp.readFile(sj, 'utf8'));
      const files = (js && js.files) || {};
      const roles = [['albedo', files.albedo, 'moss albedo'], ['normal', files.normal, 'moss normal'], ['height', files.height, 'moss height'], ['mga', js && js.mga, 'moss MGA']];
      for (const [k, v, role] of roles) {
        if (!v) continue;
        const f = path.join(d, String(v));
        if (await exists(f)) {
          if (k === 'albedo') alb = f;
        } else out.push({ key: `bark_moss.${k}`, role, path: f, reason: 'listed in set.json but not found' });
      }
    } catch (err) {
      out.push({ key: 'bark_moss.set_json', role: 'moss set.json', path: sj, reason: `unreadable (${err.message})` });
    }
  }
  if (!alb) {
    // exporter falls back to a file-name scan for the albedo
    alb = names.find((n) => /\.(tga|png)$/i.test(n) && /(alb|albedo|color|colour|diff|base)/i.test(n)) || null;
  }
  if (!alb) out.push({ key: 'bark_moss.albedo', role: 'moss albedo', path: d, reason: 'no moss albedo in the folder (placeholder moss would be used)' });
  return out;
}

/**
 * Pre-export resolve check (0.1.66 warn, 0.1.67 blocks by default): every texture of every role that is set but not on disk,
 * plus the bark moss overlay. Returns [{ key, role, path, reason }].
 */
async function missingTextures(params) {
  const out = [];
  for (const k of TEXTURE_KEYS) {
    const v = params && params[k];
    if (typeof v !== 'string' || !v.trim()) continue;
    if (!(await exists(v.trim()))) out.push({ key: k, role: TEXTURE_ROLES[k], path: v, reason: 'file not found' });
  }
  out.push(...(await missingMossTextures(params && params.bark_moss)));
  return out;
}

function describeMissing(m) {
  return `${m.role} (${m.key}): ${m.reason}${m.path ? ` - ${m.path}` : ''}${m.substitute ? ` -> placeholder: ${m.substitute}` : ''}`;
}

function textureCheck(missing, allowed) {
  if (!missing.length) return { id: 'texture_paths', label: 'Texture files found', pass: true, na: false, warn: false, detail: 'all texture paths resolve' };
  return {
    id: 'texture_paths',
    label: 'Texture files found',
    pass: true,
    na: false,
    warn: true,
    detail: (allowed ? 'Exported anyway with placeholders (user chose "Export anyway"):\n' : '') + missing.map(describeMissing).join('\n'),
  };
}

/**
 * One export into {outRoot}/{name}/ and its manifest checks.
 * Returns { ok (export ok AND every check passes), exportOk, name, packDir, manifest, checks, allPass, error }.
 */
async function exportTree({ blenderPath, scriptRoot = DEFAULT_TREE_ROOT, params, paramsPath, outRoot, name, onChild, onLine, logKind = 'export', isCancelled = () => false, allowMissingTextures = false, placeholders = [] }) {
  const scriptPath = path.join(scriptRoot, TREE_SCRIPT);
  if (!(await exists(scriptPath))) return { ok: false, exportOk: false, scriptMissing: true, error: missingScriptMessage(scriptPath) };
  if (!(await exists(path.join(scriptRoot, 'tga_io.py')))) {
    return { ok: false, exportOk: false, scriptMissing: true, error: `tga_io.py is missing next to ${scriptPath}` };
  }
  if (!blenderPath || !(await exists(blenderPath))) return { ok: false, exportOk: false, error: `Blender not found: ${blenderPath}` };
  if (!/^[A-Za-z0-9_-]+$/.test(String(name || ''))) return { ok: false, exportOk: false, error: `Bad export name: ${name}` };
  await fsp.mkdir(outRoot, { recursive: true });
  // Blender reads exactly this file: library params with name/out_dir forced.
  await fsp.mkdir(path.dirname(paramsPath), { recursive: true });
  // v2.3 trunk_kink: only sent (JSON key + --trunk-kink) when the installed exporter supports it.
  const sv = await scriptVersion(scriptPath);
  const cli = cliParamsFrom(params, name, outRoot);
  const extraArgs = [];
  if (!sv.trunkKink) delete cli.trunk_kink;
  else if (typeof cli.trunk_kink === 'number') extraArgs.push('--trunk-kink', String(cli.trunk_kink));
  // v2.4 keys: only sent to export_tree.py >= 2.4; CLI flags only for non-null values (null = preset / seeded wind_dir).
  if (!sv.v24) for (const k of V24_KEYS) delete cli[k];
  else {
    const flags = { trunk_lean: '--trunk-lean', wind_sweep: '--wind-sweep', wind_dir: '--wind-dir', growth_form: '--growth-form' };
    for (const [k, flag] of Object.entries(flags)) if (cli[k] !== null && cli[k] !== undefined) extraArgs.push(flag, String(cli[k]));
  }
  // v2.6.12 trunk_thickness / seed_variance: JSON keys + --trunk-thickness / --seed-variance only for exporter >= 2.6.12.
  if (!sv.v2612) {
    delete cli.trunk_thickness;
    delete cli.seed_variance;
  } else {
    if (typeof cli.trunk_thickness === 'number') extraArgs.push('--trunk-thickness', String(cli.trunk_thickness));
    if (typeof cli.seed_variance === 'number') extraArgs.push('--seed-variance', String(cli.seed_variance));
  }
  // Bark moss: JSON block only (no CLI flags). Stripped entirely below MOSS_MIN_EXPORTER or when disabled,
  // so moss-off params.json is byte-identical to pre-moss output.
  if (!sv.barkMoss || !cli.bark_moss || cli.bark_moss.enabled !== true) delete cli.bark_moss;
  // v2.6: family / geometry keys only when the installed schema lists them; unset (null) keys are not sent.
  const sprops = ((await readSchema(scriptRoot)) || {}).properties || {};
  for (const k of V26_KEYS) {
    const d = sprops[k];
    if (!d || cli[k] === null || cli[k] === undefined || !Number.isFinite(Number(cli[k]))) delete cli[k];
    else {
      let v = Math.min(Number(d.maximum ?? Infinity), Math.max(Number(d.minimum ?? -Infinity), Number(cli[k])));
      if ([].concat(d.type || []).includes('integer')) v = Math.round(v);
      cli[k] = v;
    }
  }
  // v2.6.3 bark_tile also goes on the command line (--bark-tile) when set.
  if (typeof cli.bark_tile === 'number') extraArgs.push('--bark-tile', String(cli.bark_tile));
  if (!sprops.family || cli.family === null || cli.family === undefined) delete cli.family;
  if (cli.species === null && !sprops.family) delete cli.species;
  // 0.1.68: placeholders = textures the caller already replaced (texturePlaceholders.cjs) before the shade bake;
  // they are reported together with anything still missing after the bake.
  const phList = Array.isArray(placeholders) ? placeholders : [];
  const phKeys = new Set(phList.map((m) => m.key));
  const texMissing = [...phList, ...(await missingTextures(cli)).filter((m) => !phKeys.has(m.key))];
  // 0.1.67: a missing texture of any role blocks the export unless the user chose "Export anyway (use placeholder)".
  if (texMissing.length && allowMissingTextures !== true) {
    return {
      ok: false,
      exportOk: false,
      blocked: 'textures',
      name,
      missingTextures: texMissing,
      error: `Export blocked: ${texMissing.length} texture file(s) missing. ${texMissing.map(describeMissing).join('; ')}`,
    };
  }
  await fsp.writeFile(paramsPath, JSON.stringify(cli, null, 2), 'utf8');
  if (texMissing.length && typeof onLine === 'function') {
    for (const m of texMissing) {
      try {
        onLine(`WARNING (Export anyway): ${describeMissing(m)}${m.substitute ? '' : ' - placeholder used'}`);
      } catch {
        /* progress sink gone */
      }
    }
  }
  const r = await runTreeCli({ blenderPath, scriptPath, paramsPath, outDir: outRoot, name, onChild, onLine, extraArgs });
  const packDir = path.join(outRoot, name);
  const logPath = await writeRunLog({ packDir, outRoot, name, logKind, r });
  if (texMissing.length && logPath) {
    // "Export anyway" is logged in the run log next to the pack.
    const note = `--- Export anyway (use placeholder), ${new Date().toISOString()} ---\n` + texMissing.map((m) => `MISSING ${describeMissing(m)}`).join('\n') + '\n';
    await fsp.appendFile(logPath, note, 'utf8').catch(() => undefined);
  }
  const withLog = (msg) => (msg && logPath ? `${msg} (log: ${logPath})` : msg);
  let manifest = null;
  if (r.ok) {
    try {
      manifest = JSON.parse(await fsp.readFile(path.join(packDir, 'manifest.json'), 'utf8'));
    } catch {
      manifest = r;
    }
  } else if (!r.cancelled) {
    // Non-zero exit but the pack was written (e.g. exporter < v2.6.10 exits 1 on failed checks): still load the mesh.
    try {
      manifest = JSON.parse(await fsp.readFile(path.join(packDir, 'manifest.json'), 'utf8'));
    } catch {
      manifest = null;
    }
  }
  const lastErr = lastErrorLine(r.stderr);
  if (!r.ok && !manifest) {
    const tail = String(r.stderr || '').trim().split(/\r?\n/).slice(-3).join(' | ');
    const generic = !r.error || /^Blender exited with code|^No @@JSON@@/.test(r.error);
    const kept = isCancelled() ? null : await keepFailedRun({ packDir, outRoot, name, paramsPath });
    const msg = withLog((generic && lastErr) || r.error || 'export failed');
    return { ok: false, exportOk: false, name, packDir, error: kept ? `${msg} (kept: ${kept})` : msg, logPath, keptPath: kept, trace: r.trace || tail, exitCode: r.exitCode, textureWarnings: texMissing, missingTextures: texMissing };
  }
  const ev = evaluateTreeChecks(manifest, name);
  ev.checks.push(textureCheck(texMissing, true));
  const failedLabels = ev.checks.filter((c) => !c.pass).map((c) => c.label);
  const mf = Array.isArray(manifest && manifest.failed_checks) ? manifest.failed_checks.map((x) => (typeof x === 'string' ? x : (x && (x.name || x.check)) || JSON.stringify(x))) : [];
  const failed = [...new Set([...mf, ...failedLabels])];
  let error;
  if (!r.ok) {
    error = `Blender exited with code ${r.exitCode}; mesh loaded from manifest.` + (failed.length ? ` Failed checks: ${failed.join(', ')}.` : '') + (lastErr ? ` Last error: ${lastErr}` : '');
  } else if (!ev.allPass) {
    error = `Manifest checks failed: ${failed.join(', ')}`;
  }
  const runFailed = !r.ok || failed.length > 0 || !!error;
  const kept = runFailed && !isCancelled() ? await keepFailedRun({ packDir, outRoot, name, paramsPath }) : null;
  if (kept && !error) error = 'Run failed';
  const status = withLog(error);
  return {
    ok: r.ok && ev.allPass,
    exportOk: true,
    name,
    packDir,
    manifest,
    checks: ev.checks,
    allPass: ev.allPass,
    failedChecks: failed,
    error: kept ? `${status} (kept: ${kept})` : status,
    logPath,
    keptPath: kept,
    exitCode: r.exitCode,
    textureWarnings: texMissing,
    missingTextures: texMissing,
  };
}

function exporterVersion(m) {
  const s = String((m && m.exporter) || '');
  const mm = /v(\d+)(?:\.(\d+))?/.exec(s);
  const major = mm ? Number(mm[1]) : 0;
  const minor = mm && mm[2] ? Number(mm[2]) : 0;
  return { label: s || 'unknown exporter', major, minor, old: !mm || major < 2 || (major === 2 && minor < 2) };
}

module.exports = {
  setFailedRunsKeep,
  getFailedRunsKeep,
  pruneLastFailed,
  LAST_FAILED_ROOT,
  MOSS_MIN_EXPORTER,
  exporterVersion,
  DEFAULT_TREE_ROOT,
  resolveTreeRoot,
  DEFAULT_SPECIES_PRESETS,
  TREE_SCRIPT,
  treeInfo,
  scriptVersion,
  runTreeCli,
  exportTree,
  evaluateTreeChecks,
  cliParamsFrom,
  missingScriptMessage,
  missingTextures,
  missingMossTextures,
  describeMissing,
  TEXTURE_KEYS,
  TEXTURE_ROLES,
  LAST_FAILED_ROOT,
};
