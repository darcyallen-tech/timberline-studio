'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { spawn } = require('node:child_process');

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
const DEFAULT_EXPORT_ROOT = '';
const appPaths = require('./appPaths.cjs');
const modelDownload = require('./modelDownload.cjs');
const contentPackLib = require('./contentPack.cjs');
const grassSlot = require('./grassSlot.cjs');
const pythonSetup = require('./pythonSetup.cjs');
const tf3ModScaffold = require('./tf3ModScaffold.cjs');
let _contentPack = { ...contentPackLib.GENERIC, grassPresets: {} };

const migrateDevPaths = require('./migrateDevPaths.cjs');

// Display name changed to 'Timberline Studio' (2026-10-29); keep the original Rock Studio
// userData dir so saved settings (config.json) are not lost.
// An explicit --user-data-dir switch wins (Electron applies it itself); otherwise pin to Rock Studio.
if (!app.commandLine || !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', path.join(app.getPath('appData'), 'Rock Studio'));
}

/** Built-in category folders. Only Rocks is generative for now. */
const BUILTIN_CATEGORIES = ['Rocks', 'Trees', 'Foliage', 'Logs'];
/**
 * 'Bushes' -> 'Foliage' category migration (run on library scan / project open / category list).
 * Only Bushes on disk: fs.rename (a move, never copy+delete) and project.json categories Bushes -> Foliage.
 * Both on disk: nothing moves; Bushes stays as a legacy category that is still read. Never merges or deletes.
 * A failed rename (folder open in Explorer etc.) is logged and retried next scan.
 */
async function migrateBushesToFoliage(projectDir) {
  const bushes = path.join(projectDir, 'Bushes'), foliage = path.join(projectDir, 'Foliage');
  const hasB = await pathExists(bushes), hasF = await pathExists(foliage);
  let moved = false;
  if (hasB && !hasF) {
    try {
      await fsp.rename(bushes, foliage);
      moved = true;
    } catch (err) {
      console.warn('[foliage-migrate] rename failed, will retry next scan:', bushes, err?.message ?? err);
      return { moved: false, legacy: true };
    }
  }
  const pj = path.join(projectDir, 'project.json');
  if (await pathExists(pj)) {
    try {
      const project = await readJson(pj);
      if (Array.isArray(project.categories) && project.categories.includes('Bushes')) {
        const bothNow = !moved && hasB && hasF;
        let cats = project.categories;
        if (bothNow) { if (!cats.includes('Foliage')) cats = cats.flatMap((c) => (c === 'Bushes' ? ['Foliage', 'Bushes'] : [c])); }
        else if (!hasB || moved) cats = cats.includes('Foliage') ? cats.filter((c) => c !== 'Bushes') : cats.map((c) => (c === 'Bushes' ? 'Foliage' : c));
        if (cats.join('|') !== project.categories.join('|')) { project.categories = cats; await writeJson(pj, project); }
      }
    } catch (err) {
      console.warn('[foliage-migrate] project.json not updated:', err?.message ?? err);
    }
  }
  return { moved, legacy: hasB && hasF };
}
/** A stored path into <project>\Bushes\... that no longer exists resolves to <project>\Foliage\... after the move. */
function fixLegacyPath(p) {
  if (typeof p !== 'string' || !/[\\/]Bushes([\\/]|$)/.test(p)) return p;
  try {
    if (fs.existsSync(p)) return p;
    const alt = p.replace(/([\\/])Bushes([\\/]|$)/, '$1Foliage$2');
    return fs.existsSync(alt) ? alt : p;
  } catch {
    return p;
  }
}
const GENERATIVE_CATEGORIES = new Set(['Logs', 'Snags', 'Rocks', 'Trees']);

/** @type {Electron.BrowserWindow | null} */
let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#121A24',
    title: 'Timberline Studio',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (isDev) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  try {
    const report = await migrateDevPaths.adoptLibraryRoot({
      userData: app.getPath('userData'),
      documentsDir: app.getPath('documents'),
      backupDir: path.join(app.getPath('userData'), 'backups', 'devpath-migrate'),
    });
    if (report && report.filesChanged && report.filesChanged.length) {
      console.log('[dev-path-migrate] updated', report.filesChanged);
    }
  } catch (err) {
    console.warn('[dev-path-migrate] skipped:', err && err.message ? err.message : err);
  }
  try {
    modelDownload.loadHashCache(path.join(app.getPath('userData'), 'model-checksum-cache.json'));
  } catch (err) {
    console.warn('[models] checksum cache not loaded:', err && err.message ? err.message : err);
  }
  try {
    await refreshToolPaths();
  } catch (err) {
    console.warn('[paths] defaults not resolved:', err && err.message ? err.message : err);
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

function safeJoin(root, ...parts) {
  const resolved = path.resolve(root, ...parts);
  const rootResolved = path.resolve(root);
  if (
    resolved !== rootResolved &&
    !resolved.startsWith(rootResolved + path.sep)
  ) {
    throw new Error(`Path escapes project root: ${resolved}`);
  }
  return resolved;
}

async function pathExists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

async function ensureDir(p) {
  await fsp.mkdir(p, { recursive: true });
}

async function readJson(filePath) {
  const raw = await fsp.readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

async function writeJson(filePath, data) {
  await ensureDir(path.dirname(filePath));
  await fsp.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
}

/** Sanitize display name â†’ slug: spacesâ†’_, keep [a-zA-Z0-9_-]. */
function slugify(name) {
  return String(name)
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '') || 'untitled';
}

let cachedPaths = [];
function cachedPath(key) {
  const row = cachedPaths.find((item) => item.key === key);
  return row && row.value ? row.value : '';
}
function defaultProjectJson(name) {
  return {
    name,
    created: new Date().toISOString(),
    blenderPath: cachedPath('blenderPath'),
    exportScriptPath: cachedPath('exportScriptPath') || DEFAULT_EXPORT_ROOT,
    categories: [...BUILTIN_CATEGORIES],
    version: 2,
  };
}

function userConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

async function readUserConfig() {
  const p = userConfigPath();
  if (!(await pathExists(p))) return {};
  try {
    return await readJson(p);
  } catch {
    return {};
  }
}

async function writeUserConfig(partial) {
  const cur = await readUserConfig();
  const next = { ...cur, ...partial };
  await writeJson(userConfigPath(), next);
  await refreshToolPaths(next);
  return next;
}

const APP_PATH_KEYS = [
  'blenderPath',
  'exportScriptPath',
  'treeExporterRoot',
  'comfyInstallDir',
  'comfyModelsDir',
  'tf3GameDir',
  'tf3ModDir',
  'pythonPath',
  'modelsDir',
];

function installRoot() {
  return app.isPackaged ? (process.resourcesPath || path.join(__dirname, '..')) : path.join(__dirname, '..');
}

function applyResolvedEnv(key, envName) {
  const row = appPaths.pathByKey(cachedPaths, key);
  if (row.source === 'config' && row.value) process.env[envName] = row.value;
  else if (!process.env[envName] && row.value && row.source !== 'suggested' && row.source !== 'empty') process.env[envName] = row.value;
}

async function refreshToolPaths(cfg) {
  const config = cfg || (await readUserConfig());
  cachedPaths = appPaths.resolveAppPaths({
    config,
    appRoot: installRoot(),
    resourcesPath: app.isPackaged ? (process.resourcesPath || '') : '',
    userData: app.getPath('userData'),
    documentsDir: app.getPath('documents'),
    drives: appPaths.windowsDrives(),
  });
  const comfy = cachedPath('comfyModelsDir');
  if (comfy && !process.env.TIMBERLINE_COMFY_MODELS) process.env.TIMBERLINE_COMFY_MODELS = comfy;
  if (comfy && !process.env.TIMBERLINE_MOSS_ROOT) process.env.TIMBERLINE_MOSS_ROOT = comfy;
  applyResolvedEnv('pythonPath', 'TIMBERLINE_PYTHON');
  applyResolvedEnv('treeExporterRoot', 'TIMBERLINE_TREE_EXPORTER');
  applyResolvedEnv('exportScriptPath', 'TIMBERLINE_ROCK_EXPORT');
  return cachedPaths;
}

function rockScriptMessage(scriptRoot) {
  if (!scriptRoot) return 'Rock mesh export is off. export_rock.py was not found in the app resources. Set the Rock script folder in Settings if you keep your own copy.';
  return `Rock mesh export is off. export_rock.py was not found in ${scriptRoot}. Set the Rock script folder in Settings.`;
}

function guardRoots() {
  const pack = _contentPack || {};
  return [pack.modRoot, pack.installedRoot, pack.installedMaterials, cachedPath('tf3GameDir'), cachedPath('tf3ModDir'), cachedPath('contentPackDir')].filter(Boolean);
}

/** Loaded content pack, or the generic public defaults. Does not rewrite saved projects. */
async function packNow() {
  const cfg = await readUserConfig();
  _contentPack = contentPackLib.loadFromDir(cfg.contentPackDir || '');
  try {
    if (typeof grassBuild !== 'undefined' && grassBuild.setExtraPresets) grassBuild.setExtraPresets(_contentPack.grassPresets || {});
  } catch { /* grass builder loads later in this file */ }
  try {
    const menu = require('./tf3MenuOrder.cjs');
    const fix = require('./tf3PackFix.cjs');
    const tables = _contentPack.tablesDir;
    const packed = tables && fs.existsSync(path.join(tables, 'tf3MenuOrders.json'));
    menu.loadFixTables(packed ? tables : __dirname);
    fix.loadMetadataTable(packed ? path.join(tables, 'tf3MetadataTemplates.json') : path.join(__dirname, 'tf3MetadataTemplates.json'));
  } catch { /* fix-pack tables stay empty */ }
  try {
    const bush = require('./bushExport.cjs');
    bush.setFoliagePrefix(_contentPack.exportPrefix || 'tl_');
    if (bush.setExtraFoliageDir) bush.setExtraFoliageDir(_contentPack.foliageDir || '');
    if (_contentPack.bushRefs && fs.existsSync(_contentPack.bushRefs)) bush.setBushRefDir(_contentPack.bushRefs);
    else bush.setBushRefDir('');
  } catch { /* bush exporter optional */ }
  return _contentPack;
}

let cachedLibraryRoot = '';
async function resolveLibraryRoot() {
  const cfg = await readUserConfig();
  const saved = cfg.libraryRoot && String(cfg.libraryRoot).trim();
  // A saved libraryRoot always wins. An unset root keeps a legacy library when one
  // exists (and records it) so an existing install does not open an empty library.
  // A library.json with no projects and no project folders is not a legacy library.
  // Only a machine with no legacy library gets Documents/Timberline Studio.
  const choice = migrateDevPaths.resolveLibraryRootChoice({
    saved,
    documentsDir: app.getPath('documents'),
  });
  if (choice.persist) await writeUserConfig({ libraryRoot: choice.root });
  await ensureDir(choice.root);
  cachedLibraryRoot = choice.root;
  return choice.root;
}

async function readLibraryJson(libraryRoot) {
  const p = path.join(libraryRoot, 'library.json');
  if (!(await pathExists(p))) {
    const data = {
      libraryRoot,
      recentProjectIds: [],
      version: 1,
    };
    await writeJson(p, data);
    return data;
  }
  try {
    const data = await readJson(p);
    return {
      libraryRoot: data.libraryRoot || libraryRoot,
      recentProjectIds: Array.isArray(data.recentProjectIds)
        ? data.recentProjectIds
        : [],
      version: data.version || 1,
    };
  } catch {
    return { libraryRoot, recentProjectIds: [], version: 1 };
  }
}

async function writeLibraryJson(libraryRoot, data) {
  const payload = {
    libraryRoot,
    recentProjectIds: data.recentProjectIds || [],
    version: data.version || 1,
  };
  await writeJson(path.join(libraryRoot, 'library.json'), payload);
  return payload;
}

async function touchRecent(libraryRoot, projectId) {
  const lib = await readLibraryJson(libraryRoot);
  const next = [
    projectId,
    ...lib.recentProjectIds.filter((id) => id !== projectId),
  ].slice(0, 20);
  await writeLibraryJson(libraryRoot, { ...lib, recentProjectIds: next });
}

const PLACEHOLDER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAGElEQVQYV2NkYGD4z0ABYBw1gGE0DBgAAD4AAfQbQmYAAAAASUVORK5CYII=',
  'base64',
);

async function writePlaceholderThumb(dest) {
  await ensureDir(path.dirname(dest));
  await fsp.writeFile(dest, PLACEHOLDER_PNG);
}

function parseBlenderJsonLine(stdout) {
  const lines = String(stdout).split(/\r?\n/);
  for (const line of lines) {
    const idx = line.indexOf('@@JSON@@');
    if (idx !== -1) {
      const payload = line.slice(idx + '@@JSON@@'.length).trim();
      try {
        return JSON.parse(payload);
      } catch (err) {
        return { ok: false, error: `Failed to parse @@JSON@@: ${err.message}` };
      }
    }
  }
  return { ok: false, error: 'No @@JSON@@ result line from Blender' };
}

/** Shape flags for export_rock.py (--shape / --piece-count / --split-gap), read from params.json. */
async function readShapeFlags(paramsPath) {
  const flags = [];
  try {
    const d = await readJson(paramsPath);
    if (d && typeof d.shape === 'string' && /^[a-z_]+$/.test(d.shape)) flags.push('--shape', d.shape);
    if (d && Number.isFinite(Number(d.piece_count))) {
      flags.push('--piece-count', String(Math.max(0, Math.min(16, Math.round(Number(d.piece_count))))));
    }
    if (d && d.shape === 'split_boulder') {
      const a = Number.isFinite(Number(d.split_angle)) ? Number(d.split_angle) : 12;
      flags.push('--split-angle', String(Math.max(0, Math.min(30, a))));
    }
    // split_gap only when it is set explicitly; otherwise the exporter picks 0 / 0.16 from the angle
    if (d && d.split_gap != null && Number.isFinite(Number(d.split_gap))) {
      flags.push('--split-gap', String(Math.max(0, Math.min(0.3, Number(d.split_gap)))));
    }
    if (d && d.shape === 'boulder_cluster') {
      const cs = Number.isFinite(Number(d.cluster_spread)) ? Number(d.cluster_spread) : 0.5;
      flags.push('--cluster-spread', String(Math.max(0, Math.min(1, cs))));
    }
  } catch {
    /* ignore */
  }
  return flags;
}

async function readBuryDepth(paramsPath) {
  try {
    const data = await readJson(paramsPath);
    if (data && typeof data.bury_depth === 'number') return data.bury_depth;
  } catch {
    /* ignore */
  }
  return 0;
}

function runBlenderExport({
  blenderPath,
  exportScriptPath,
  paramsPath,
  outDir,
  buryDepth,
  extraFlags = [],
  exportName = null,
  onChild = null,
  onLine = null,
}) {
  return new Promise((resolve) => {
    const script = path.join(exportScriptPath, 'export_rock.py');
    const args = [
      '--background',
      '--python',
      script,
      '--',
      '--params',
      paramsPath,
      '--out',
      outDir,
    ];
    if (buryDepth != null && Number.isFinite(Number(buryDepth))) {
      args.push('--bury-depth', String(buryDepth));
    }
    if (exportName) args.push('--name', String(exportName));
    args.push(...extraFlags);

    let stdout = '';
    let stderr = '';
    const child = spawn(blenderPath, args, {
      windowsHide: true,
      env: process.env,
    });

    if (onChild) onChild(child);
    child.stdout.on('data', (chunk) => {
      const t = chunk.toString();
      stdout += t;
      if (onLine) {
        const lines = t.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('{'));
        if (lines.length) onLine(lines[lines.length - 1].slice(0, 160));
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      resolve({
        ok: false,
        error: `Failed to spawn Blender: ${err.message}`,
        stdout,
        stderr,
      });
    });
    child.on('close', (code) => {
      const result = parseBlenderJsonLine(stdout);
      if (!result.ok && code !== 0 && !result.error) {
        result.error = `Blender exited with code ${code}`;
      }
      resolve({ ...result, exitCode: code, stdout, stderr });
    });
  });
}

async function ensureCollectionTree(projectDir, category, collectionSlug, displayName) {
  const catDir = safeJoin(projectDir, category);
  await ensureDir(catDir);
  const collectionDir = path.join(catDir, collectionSlug);
  await ensureDir(path.join(collectionDir, 'library'));
  await ensureDir(path.join(collectionDir, 'exports'));
  const cj = path.join(collectionDir, 'collection.json');
  if (!(await pathExists(cj))) {
    await writeJson(cj, {
      name: displayName || collectionSlug.replace(/_/g, ' '),
      category,
      created: new Date().toISOString(),
    });
  }
  return collectionDir;
}

/**
 * Migrate Slice-3 flat projectDir/library â†’ Rocks/General/library.
 * Also moves any library/{asset}/out packs into exports/ when present.
 */
async function migrateFlatLibraryIfNeeded(projectDir) {
  const oldLib = path.join(projectDir, 'library');
  if (!(await pathExists(oldLib))) return false;
  const st = await fsp.stat(oldLib);
  if (!st.isDirectory()) return false;

  // Already hierarchical? If Rocks exists and old library is gone after prior migrate â€” skip.
  // If both exist, still migrate remaining flat library.
  const entries = await fsp.readdir(oldLib, { withFileTypes: true });
  const assetDirs = entries.filter((e) => e.isDirectory());
  // Empty library folder alone â€” remove and proceed
  const collectionDir = await ensureCollectionTree(
    projectDir,
    'Rocks',
    'General',
    'General',
  );
  const destLib = path.join(collectionDir, 'library');
  const destExports = path.join(collectionDir, 'exports');

  for (const ent of assetDirs) {
    const src = path.join(oldLib, ent.name);
    const dest = path.join(destLib, ent.name);
    if (!(await pathExists(dest))) {
      await fsp.rename(src, dest);
    } else {
      // Merge: leave dest, try to remove src if empty-ish
      try {
        await fsp.rm(src, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    // Move legacy out/ pack â†’ exports/{id}/
    const legacyOut = path.join(dest, 'out', ent.name);
    const legacyOutParent = path.join(dest, 'out');
    const exportPack = path.join(destExports, ent.name);
    if ((await pathExists(legacyOut)) && !(await pathExists(exportPack))) {
      await ensureDir(destExports);
      await fsp.rename(legacyOut, exportPack);
      try {
        await fsp.rm(legacyOutParent, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  // Remove empty old library folder
  try {
    const left = await fsp.readdir(oldLib);
    if (left.length === 0) {
      await fsp.rmdir(oldLib);
    } else {
      // Force-remove leftover files
      await fsp.rm(oldLib, { recursive: true, force: true });
    }
  } catch {
    /* ignore */
  }
  return true;
}

async function ensureProjectScaffold(projectDir, project) {
  const cats = Array.isArray(project.categories) && project.categories.length
    ? project.categories
    : [...BUILTIN_CATEGORIES];
  for (const cat of cats) {
    await ensureDir(safeJoin(projectDir, cat));
  }
  // Default Rocks/General when Rocks has no collections yet
  const rocksDir = path.join(projectDir, 'Rocks');
  if (await pathExists(rocksDir)) {
    const kids = await fsp.readdir(rocksDir, { withFileTypes: true });
    const hasCollection = kids.some((k) => k.isDirectory());
    if (!hasCollection) {
      await ensureCollectionTree(projectDir, 'Rocks', 'General', 'General');
    }
  }
  if (!project.categories || !project.categories.length) {
    project.categories = cats;
  }
  return project;
}

async function countCollections(projectDir, category) {
  const catDir = path.join(projectDir, category);
  if (!(await pathExists(catDir))) return 0;
  const ents = await fsp.readdir(catDir, { withFileTypes: true });
  let n = 0;
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const cj = path.join(catDir, e.name, 'collection.json');
    const lib = path.join(catDir, e.name, 'library');
    if ((await pathExists(cj)) || (await pathExists(lib))) n += 1;
  }
  return n;
}

async function countAssetsInCollection(collectionDir) {
  const lib = path.join(collectionDir, 'library');
  if (!(await pathExists(lib))) return 0;
  const ents = await fsp.readdir(lib, { withFileTypes: true });
  return ents.filter((e) => e.isDirectory()).length;
}

/** Project card summary: asset counts per category + newest real rock thumb (library thumb.png only; never game files). */
async function projectCardExtras(projectDir, cats) {
  const assetCounts = {};
  let best = null;
  for (const c of cats) {
    const catDir = path.join(projectDir, c);
    let n = 0;
    let ents = [];
    try { ents = await fsp.readdir(catDir, { withFileTypes: true }); } catch { /* none */ }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const colDir = path.join(catDir, e.name);
      n += await countAssetsInCollection(colDir);
      if (c !== 'Rocks') continue;
      let assets = [];
      try { assets = await fsp.readdir(path.join(colDir, 'library'), { withFileTypes: true }); } catch { /* none */ }
      for (const a of assets) {
        if (!a.isDirectory()) continue;
        const t = path.join(colDir, 'library', a.name, 'thumb.png');
        try {
          const st = await fsp.stat(t);
          // Skip tiny placeholder thumbs
          if (st.size > 2048 && (!best || st.mtimeMs > best.m)) best = { p: t, m: st.mtimeMs };
        } catch { /* none */ }
      }
    }
    assetCounts[c] = n;
  }
  return { assetCounts, thumbPath: best ? best.p : null };
}

/** Viewport texture mapping (triplanar default). Mirrors src/lib/triplanar.ts. */
function normalizeMapping(raw) {
  const m = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  return {
    mode: m.mode === 'uv' ? 'uv' : 'triplanar',
    scale: num(m.scale, 1, 0.1, 4),
    rotation: num(m.rotation, 0, 0, 360),
    blend: num(m.blend, 4, 1, 16),
  };
}

async function readTextureOverrides(assetDir) {
  const p = path.join(assetDir, 'textures.json');
  if (!(await pathExists(p))) return {};
  try {
    const data = await readJson(p);
    if (!data || typeof data !== 'object') return {};
    return {
      alb: typeof data.alb === 'string' ? data.alb : null,
      nrm: typeof data.nrm === 'string' ? data.nrm : null,
      mga: typeof data.mga === 'string' ? data.mga : null,
      setId: typeof data.setId === 'string' ? data.setId : null,
      setName: typeof data.setName === 'string' ? data.setName : null,
      mapping: normalizeMapping(data.mapping),
    };
  } catch {
    return {};
  }
}

async function writeTextureOverrides(assetDir, overrides) {
  const p = path.join(assetDir, 'textures.json');
  const clean = {
    alb: overrides.alb || null,
    nrm: overrides.nrm || null,
    mga: overrides.mga || null,
    setId: overrides.setId || null,
    setName: overrides.setName || null,
    mapping: normalizeMapping(overrides.mapping),
  };
  await writeJson(p, clean);
  return clean;
}

const CLEAN_MAPS_DIR = '_clean_maps';

/**
 * A new asset made by Export inherits its source's look: custom texture maps (textures/),
 * textures.json (set + triplanar mapping) and overlays.json. Never overwrites existing files
 * except textures.json mapping, which takes the latest UI value when given.
 */
async function inheritAssetLook(srcDir, destDir, mapping) {
  if (!(await pathExists(srcDir))) return;
  const srcTex = path.join(srcDir, 'textures');
  if (await pathExists(srcTex)) await fsp.cp(srcTex, path.join(destDir, 'textures'), { recursive: true, force: false, errorOnExist: false });
  const ov = await readTextureOverrides(srcDir);
  const hasTex = await pathExists(path.join(srcDir, 'textures.json'));
  if (hasTex || mapping) {
    await writeTextureOverrides(destDir, { ...ov, mapping: mapping ?? ov.mapping });
  }
  const srcOv = path.join(srcDir, 'overlays.json');
  const dstOv = path.join(destDir, 'overlays.json');
  if ((await pathExists(srcOv)) && !(await pathExists(dstOv))) await fsp.copyFile(srcOv, dstOv);
}

/** Move a legacy exports/{asset}/_original/ (overlay bake backup) to library/{asset}/_clean_maps/. */
// â€”â€”â€” Export naming: {Prefix}_{NN}, per collection, never overwrite â€”â€”â€”
const EXPORT_META = 'export.json'; // library/{asset}/export.json â†’ { exportName }
const EXPORT_SETTINGS = 'export_settings.json'; // {collection}/export_settings.json â†’ { prefix }

function toPascal(name) {
  const p = String(name || '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');
  return p || 'Rock';
}
function sanitizePrefix(p) {
  return String(p || '').replace(/[^A-Za-z0-9_-]/g, '');
}
async function defaultPrefix(collectionDir) {
  let name = path.basename(collectionDir);
  try {
    const cj = await readJson(path.join(collectionDir, 'collection.json'));
    if (cj && cj.name) name = cj.name;
  } catch {
    /* basename */
  }
  return toPascal(name);
}
async function readExportPrefix(collectionDir) {
  const def = await defaultPrefix(collectionDir);
  let custom = '';
  try {
    custom = sanitizePrefix((await readJson(path.join(collectionDir, EXPORT_SETTINGS))).prefix);
  } catch {
    /* none */
  }
  return { prefix: custom || def, defaultPrefix: def, custom };
}
async function readAssetExportName(collectionDir, assetName) {
  try {
    const m = await readJson(path.join(safeJoin(collectionDir, 'library', String(assetName)), EXPORT_META));
    if (m && typeof m.exportName === 'string' && /^[A-Za-z0-9_-]+$/.test(m.exportName)) return m.exportName;
  } catch {
    /* none */
  }
  return null;
}
/** Name of the asset's export pack: assigned name, else legacy id (= library folder name). */
async function packNameFor(collectionDir, assetName) {
  return (await readAssetExportName(collectionDir, assetName)) || String(assetName);
}
function escRe(x) {
  return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
async function nextExportName(collectionDir, prefix, reserved = new Set()) {
  const re = new RegExp(`^${escRe(prefix)}_(\\d+)$`, 'i');
  let max = 0;
  const bump = (n) => {
    const m = re.exec(n);
    if (m) max = Math.max(max, Number(m[1]));
  };
  const collections = new Set([collectionDir]);
  // Habitat-free rock prefixes must not collide across collections in this category.
  if (/_rock_/i.test(prefix)) {
    try {
      const parent = path.dirname(collectionDir);
      for (const e of await fsp.readdir(parent, { withFileTypes: true })) {
        if (e.isDirectory()) collections.add(path.join(parent, e.name));
      }
    } catch { /* legacy collection without accessible siblings */ }
  }
  for (const dir of collections) {
    try {
      for (const e of await fsp.readdir(path.join(dir, 'exports'))) bump(e);
    } catch { /* no exports yet */ }
    // Assigned names remain reserved even if their export pack was deleted.
    try {
      for (const e of await fsp.readdir(path.join(dir, 'library'), { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const n = await readAssetExportName(dir, e.name);
        if (n) bump(n);
      }
    } catch { /* no library */ }
  }
  for (const n of reserved) bump(n);
  const num = max + 1;
  return `${prefix}_${String(num).padStart(2, '0')}`;
}
/** Name this export will use. Keeps the asset's assigned name unless saveAsNew. */
/** Trees: species-based prefix (e.g. WesternRedcedar) unless the collection has a custom prefix. */
function speciesPrefixFrom(p) {
  const s = sanitizePrefix(p);
  return s || '';
}
async function planExportName(collectionDir, assetName, saveAsNew, reserved, speciesPrefix) {
  const existing = await readAssetExportName(collectionDir, assetName);
  if (existing && !saveAsNew) return { name: existing, isNew: false };
  const ep = await readExportPrefix(collectionDir);
  const prefix = ep.custom || speciesPrefixFrom(speciesPrefix) || ep.prefix;
  return { name: await nextExportName(collectionDir, prefix, reserved), isNew: true };
}
async function assignExportName(collectionDir, assetName, exportName) {
  const f = path.join(safeJoin(collectionDir, 'library', String(assetName)), EXPORT_META);
  let m = {};
  try {
    m = (await readJson(f)) || {};
  } catch {
    /* new */
  }
  const history = Array.isArray(m.history) ? m.history : [];
  if (m.exportName && m.exportName !== exportName) history.push(m.exportName);
  await writeJson(f, { ...m, exportName, history, updated: new Date().toISOString() });
}

async function migrateLegacyOriginals(assetDir, packDir) {
  const legacy = path.join(packDir, '_original');
  if (!(await pathExists(legacy))) return;
  const dest = path.join(assetDir, CLEAN_MAPS_DIR);
  await ensureDir(dest);
  for (const f of await fsp.readdir(legacy)) {
    const to = path.join(dest, f);
    if (!(await pathExists(to))) await fsp.copyFile(path.join(legacy, f), to);
  }
  await fsp.rm(legacy, { recursive: true, force: true });
}

async function resolveMapPath(assetDir, packDir, id, slot, overrides) {
  const rel = overrides && overrides[slot];
  if (rel && typeof rel === 'string') {
    const abs = path.isAbsolute(rel) ? rel : path.join(assetDir, rel);
    if (await pathExists(abs)) {
      return { path: abs, source: 'custom' };
    }
  }
  if (packDir) {
    // Overlay bake keeps the clean Blender maps in library/{asset}/_clean_maps/; the viewport shows
    // those plus live overlays (so overlays are not applied twice).
    const orig = path.join(assetDir, CLEAN_MAPS_DIR, `${id}_${slot}.tga`);
    if (await pathExists(orig)) return { path: orig, source: 'bake' };
    const bake = path.join(packDir, `${id}_${slot}.tga`);
    if (await pathExists(bake)) {
      return { path: bake, source: 'bake' };
    }
  }
  return { path: null, source: 'none' };
}

async function listAssetsInCollection(collectionDir) {
  const lib = safeJoin(collectionDir, 'library');
  if (!(await pathExists(lib))) return [];
  const exportsRoot = path.join(collectionDir, 'exports');
  const entries = await fsp.readdir(lib, { withFileTypes: true });
  const assets = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const assetDir = path.join(lib, ent.name);
    const paramsPath = path.join(assetDir, 'params.json');
    const thumbPath = path.join(assetDir, 'thumb.png');
    let params = null;
    if (await pathExists(paramsPath)) {
      try {
        params = await readJson(paramsPath);
      } catch {
        params = null;
      }
    }
    // New layout: exports/{exportName}/ ; fallback legacy library/{id}/out/{id}/
    const packName = await packNameFor(collectionDir, ent.name);
    let packDir = path.join(exportsRoot, packName);
    if (!(await pathExists(packDir))) {
      const legacy = path.join(assetDir, 'out', ent.name);
      if (await pathExists(legacy)) packDir = legacy;
      else packDir = null;
    }
    if (packDir) await migrateLegacyOriginals(assetDir, packDir);
    const lod0Path = packDir
      ? path.join(packDir, `${packName}_lod0.fbx`)
      : null;
    const hasLod0 = lod0Path ? await pathExists(lod0Path) : false;
    const overrides = await readTextureOverrides(assetDir);
    const alb = await resolveMapPath(
      assetDir,
      packDir,
      packName,
      'alb',
      overrides,
    );
    const nrm = await resolveMapPath(
      assetDir,
      packDir,
      packName,
      'nrm',
      overrides,
    );
    const mga = await resolveMapPath(
      assetDir,
      packDir,
      packName,
      'mga',
      overrides,
    );
    let activeSetLabel = 'None';
    if (overrides.setName) {
      activeSetLabel = overrides.setName;
    } else if (overrides.alb || overrides.nrm || overrides.mga) {
      activeSetLabel = 'Custom';
    } else if (
      alb.source === 'bake' ||
      nrm.source === 'bake' ||
      mga.source === 'bake'
    ) {
      activeSetLabel = 'Bake';
    }
    const nameMeta = await readJson(path.join(assetDir, 'name.json')).catch(() => null);
        assets.push({
      dedupeBase: (nameMeta && typeof nameMeta.dedupeBase === 'string' && nameMeta.dedupeBase) || null,
      name: ent.name,
      params,
      thumbPath: (await pathExists(thumbPath)) ? thumbPath : null,
      hasExport: hasLod0,
      lod0Path: hasLod0 ? lod0Path : null,
      albPath: alb.path,
      nrmPath: nrm.path,
      mgaPath: mga.path,
      albSource: alb.source,
      nrmSource: nrm.source,
      mgaSource: mga.source,
      textureOverrides: overrides,
      assetDir,
      exportDir: packDir,
      exportName: (await readAssetExportName(collectionDir, ent.name)) || null,
      activeSetLabel,
    });
  }
  assets.sort((a, b) => a.name.localeCompare(b.name));
  return assets;
}

const TEXTURE_SLOTS = new Set(['alb', 'nrm', 'mga']);
const TEXTURE_EXTS = new Set(['png', 'jpg', 'jpeg', 'tga', 'webp']);

// â€”â€”â€” IPC â€”â€”â€”

ipcMain.handle('app:getDefaults', async () => {
  const libraryRoot = await resolveLibraryRoot();
  const pack = await packNow();
  await refreshToolPaths();
  return {
    blenderPath: cachedPath('blenderPath'),
    exportScriptPath: pack.rockProof || cachedPath('exportScriptPath') || DEFAULT_EXPORT_ROOT,
    libraryRoot,
    productName: 'Timberline Studio',
    exportPrefix: pack.exportPrefix,
    projectName: pack.projectName,
    collectionName: pack.collectionName,
    styleSuffix: pack.styleSuffix,
    contentPackDir: pack.dir || '',
    contentPackName: pack.name || '',
    contentPackError: pack.error || '',
  };
});
ipcMain.handle('paths:get', async () => {
  const paths = await refreshToolPaths();
  return { ok: true, paths };
});
ipcMain.handle('paths:set', async (_e, partial) => {
  const next = {};
  const body = partial && typeof partial === 'object' ? partial : {};
  for (const key of APP_PATH_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) next[key] = String(body[key] ?? '').trim();
  }
  await writeUserConfig(next);
  return { ok: true, paths: cachedPaths };
});

function runCaptured(cmd, args) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true });
    } catch (err) {
      resolve({ code: 1, stdout: '', stderr: String(err && err.message || err) });
      return;
    }
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => resolve({ code: 1, stdout, stderr: stderr || String(err.message || err) }));
    child.on('close', (code) => resolve({ code: code == null ? 1 : code, stdout, stderr }));
  });
}

ipcMain.handle('python:setup', async (event) => {
  await refreshToolPaths();
  const cfg = await readUserConfig();
  const texgen = require('./texgen.cjs');
  const requirements = path.join(texgen.texgenDir(app), 'requirements.txt');
  if (!fs.existsSync(requirements)) {
    return { ok: false, error: 'texgen/requirements.txt was not found next to the texture scripts.' };
  }
  const result = await pythonSetup.setupPython({
    userData: app.getPath('userData'),
    requirements,
    configPython: cfg.pythonPath || '',
    run: runCaptured,
    onProgress: (progress) => {
      try { event.sender.send('python:progress', progress); } catch { /* window closed */ }
    },
  });
  if (result.ok && result.wroteConfig) await writeUserConfig({ pythonPath: result.python });
  else if (result.ok) await refreshToolPaths();
  return result;
});

ipcMain.handle('mod:create', async (_e, body = {}) => {
  const parentDir = String(body.parentDir || '').trim();
  const plan = tf3ModScaffold.planScaffold({
    parentDir,
    name: body.name,
    author: body.author,
    prefix: body.prefix,
    exists: (dir) => fs.existsSync(dir),
    protectedPath: (dir) => appPaths.isProtectedWrite(dir, guardRoots()),
  });
  if (!plan.ok) return plan;
  await ensureDir(plan.dir);
  for (const rel of Object.keys(plan.files)) {
    await fsp.writeFile(path.join(plan.dir, rel), plan.files[rel], 'utf8');
  }
  for (const dir of plan.dirs) await ensureDir(dir);
  return { ok: true, dir: plan.dir, modId: plan.modId, exportPrefix: plan.exportPrefix };
});
const downloadJobs = new Map();
function modelsFolder() {
  return cachedPath('modelsDir') || cachedPath('comfyModelsDir');
}
function readModelManifest() {
  return modelDownload.loadManifest(fs.readFileSync(path.join(__dirname, '..', 'shared', 'model-manifest.json'), 'utf8'));
}
ipcMain.handle('models:manifest', async () => {
  await refreshToolPaths();
  return modelDownload.status(readModelManifest(), modelsFolder());
});
ipcMain.handle('models:download', async (_e, id) => {
  await refreshToolPaths();
  const entry = readModelManifest().models.find((item) => item.id === id);
  if (!entry) return { ok: false, error: 'Unknown model id' };
  if (entry.kind !== modelDownload.FILE_ENTRY) {
    return { ok: false, error: `${entry.id} is a multi-file snapshot. Use the model card to download it.` };
  }
  const folder = modelsFolder();
  if (!folder) {
    return { ok: false, state: 'needs-folder', error: 'Choose a models folder in Settings first' };
  }
  const current = downloadJobs.get(id);
  if (current && !current.done) return { ok: true, running: true, progress: current.progress };
  const controller = new AbortController();
  const job = { done: false, controller, progress: { id, state: 'starting', bytes: 0, total: entry.bytes || 0, pct: 0, error: null } };
  downloadJobs.set(id, job);
  modelDownload.downloadFile(entry, folder, {
    signal: controller.signal,
    onProgress: (progress) => { job.progress = progress; },
  }).then((result) => {
    job.done = true;
    job.result = result;
    job.progress = {
      ...job.progress,
      state: result.cancelled ? 'cancelled' : (result.ok ? (result.state || 'installed') : 'error'),
      error: result.error || null,
      bytes: result.bytes || job.progress.bytes || 0,
    };
  }).catch((err) => {
    job.done = true;
    job.progress = { ...job.progress, state: 'error', error: err.message || String(err) };
  });
  return { ok: true, running: true, progress: job.progress };
});
ipcMain.handle('models:downloadStatus', async (_e, id) => {
  await refreshToolPaths();
  if (id && downloadJobs.has(id)) {
    const job = downloadJobs.get(id);
    return { ok: true, progress: job.progress, done: job.done };
  }
  return modelDownload.status(readModelManifest(), modelsFolder());
});
ipcMain.handle('models:downloadCancel', async (_e, id) => {
  const job = downloadJobs.get(id);
  if (job?.controller) job.controller.abort();
  return { ok: true };
});
ipcMain.handle('contentPack:get', async () => packNow());
ipcMain.handle('contentPack:set', async (_e, dir) => {
  await writeUserConfig({ contentPackDir: String(dir || '').trim() });
  return packNow();
});

ipcMain.handle('library:get', async () => {
  const libraryRoot = await resolveLibraryRoot();
  return readLibraryJson(libraryRoot);
});

ipcMain.handle('library:setRoot', async (_e, root) => {
  if (!root || !String(root).trim()) throw new Error('libraryRoot required');
  const libraryRoot = migrateDevPaths.remapMovedDevPath(path.resolve(String(root).trim()));
  await ensureDir(libraryRoot);
  await writeUserConfig({ libraryRoot });
  const lib = await readLibraryJson(libraryRoot);
  // Keep library.json libraryRoot field in sync
  return writeLibraryJson(libraryRoot, {
    ...lib,
    libraryRoot,
  });
});

ipcMain.handle('library:listProjects', async () => {
  const libraryRoot = await resolveLibraryRoot();
  const lib = await readLibraryJson(libraryRoot);
  const cards = [];
  let ents = [];
  try {
    ents = await fsp.readdir(libraryRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const ent of ents) {
    if (!ent.isDirectory()) continue;
    const projectDir = path.join(libraryRoot, ent.name);
    const pj = path.join(projectDir, 'project.json');
    if (!(await pathExists(pj))) continue;
    await migrateBushesToFoliage(projectDir);
    let project;
    try {
      project = await readJson(pj);
    } catch {
      continue;
    }
    const cats =
      Array.isArray(project.categories) && project.categories.length
        ? project.categories
        : BUILTIN_CATEGORIES;
    const categoryCounts = {};
    for (const c of cats) {
      categoryCounts[c] = await countCollections(projectDir, c);
    }
    cards.push({
      id: ent.name,
      name: project.name || ent.name,
      projectDir,
      created: project.created,
      lastOpened: project.lastOpened,
      categoryCounts,
      ...(await projectCardExtras(projectDir, cats)),
    });
  }
  // Sort: recent first, then name
  const recentIndex = new Map(
    lib.recentProjectIds.map((id, i) => [id, i]),
  );
  cards.sort((a, b) => {
    const ra = recentIndex.has(a.id) ? recentIndex.get(a.id) : 999;
    const rb = recentIndex.has(b.id) ? recentIndex.get(b.id) : 999;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });
  return cards;
});

ipcMain.handle('dialog:selectFolder', async (_e, opts = {}) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: opts.title || 'Select folder',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: opts.defaultPath,
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

ipcMain.handle('dialog:selectFile', async (_e, opts = {}) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: opts.title || 'Select file',
    properties: ['openFile'],
    filters: opts.filters || [{ name: 'All', extensions: ['*'] }],
    defaultPath: opts.defaultPath,
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

ipcMain.handle('project:create', async (_e, { name }) => {
  if (!name) throw new Error('name required');
  const displayName = String(name).trim();
  const safeName = slugify(displayName);
  if (!safeName) throw new Error('Invalid project name');
  const libraryRoot = await resolveLibraryRoot();
  const projectDir = path.join(libraryRoot, safeName);
  if (await pathExists(projectDir)) {
    throw new Error(`Folder already exists: ${projectDir}`);
  }
  await ensureDir(projectDir);
  const project = defaultProjectJson(displayName);
  for (const cat of project.categories) {
    await ensureDir(path.join(projectDir, cat));
  }
  await ensureCollectionTree(projectDir, 'Rocks', 'General', 'General');
  await writeJson(path.join(projectDir, 'project.json'), project);
  await require('./biomeStore.cjs').ensureProjectBiomes({
    projectDir,
    projectName: displayName,
    globalFile: path.join(libraryRoot, 'Textures', 'biome_collections.json'),
  });
  await touchRecent(libraryRoot, safeName);
  return { projectDir, project };
});

ipcMain.handle('project:open', async (_e, projectDir) => {
  if (!projectDir) throw new Error('projectDir required');
  const projectPath = path.join(projectDir, 'project.json');
  if (!(await pathExists(projectPath))) {
    throw new Error(`No project.json in ${projectDir}`);
  }
  await migrateBushesToFoliage(projectDir);
  let project = migrateDevPaths.remapDeep(await readJson(projectPath));
  const migrated = await migrateFlatLibraryIfNeeded(projectDir);
  project = await ensureProjectScaffold(projectDir, project);
  project.lastOpened = new Date().toISOString();
  if (!project.version || project.version < 2) project.version = 2;
  await writeJson(projectPath, project);

  const libraryRoot = await resolveLibraryRoot();
  const id = path.basename(projectDir);
  // If project lives under library root, mark recent
  if (
    path.resolve(path.dirname(projectDir)) === path.resolve(libraryRoot)
  ) {
    await touchRecent(libraryRoot, id);
  }
  return { projectDir, project, migrated };
});

ipcMain.handle('project:save', async (_e, { projectDir, project }) => {
  if (!projectDir || !project) throw new Error('projectDir and project required');
  await writeJson(path.join(projectDir, 'project.json'), migrateDevPaths.remapDeep(project));
  return { ok: true };
});

ipcMain.handle('project:listCategories', async (_e, projectDir) => {
  if (!projectDir) throw new Error('projectDir required');
  await migrateBushesToFoliage(projectDir);
  const projectPath = path.join(projectDir, 'project.json');
  let cats = [...BUILTIN_CATEGORIES];
  if (await pathExists(projectPath)) {
    try {
      const project = await readJson(projectPath);
      if (Array.isArray(project.categories) && project.categories.length) {
        cats = project.categories;
      }
    } catch {
      /* use builtin */
    }
  }
  // Also discover any category folders on disk
  try {
    const ents = await fsp.readdir(projectDir, { withFileTypes: true });
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      if (e.name === 'library') continue; // legacy
      if (!cats.includes(e.name)) cats.push(e.name);
    }
  } catch {
    /* ignore */
  }
  const result = [];
  for (const id of cats) {
    result.push({
      id,
      name: id,
      generative: GENERATIVE_CATEGORIES.has(id),
      collectionCount: await countCollections(projectDir, id),
    });
  }
  return result;
});

ipcMain.handle('project:ensureCategory', async (_e, { projectDir, category }) => {
  if (!projectDir || !category) throw new Error('projectDir and category required');
  const id = String(category).trim();
  if (!id) throw new Error('Invalid category');
  await ensureDir(safeJoin(projectDir, id));
  const projectPath = path.join(projectDir, 'project.json');
  if (await pathExists(projectPath)) {
    const project = await readJson(projectPath);
    const cats = Array.isArray(project.categories) ? project.categories : [];
    if (!cats.includes(id)) {
      cats.push(id);
      project.categories = cats;
      await writeJson(projectPath, project);
    }
  }
  return {
    id,
    name: id,
    generative: GENERATIVE_CATEGORIES.has(id),
    collectionCount: await countCollections(projectDir, id),
  };
});

ipcMain.handle(
  'project:listCollections',
  async (_e, { projectDir, category }) => {
    if (!projectDir || !category) throw new Error('projectDir and category required');
    const catDir = safeJoin(projectDir, category);
    if (!(await pathExists(catDir))) return [];
    const ents = await fsp.readdir(catDir, { withFileTypes: true });
    const list = [];
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const collectionDir = path.join(catDir, e.name);
      let collection = null;
      const cj = path.join(collectionDir, 'collection.json');
      if (await pathExists(cj)) {
        try {
          collection = await readJson(cj);
        } catch {
          collection = null;
        }
      }
      list.push({
        id: e.name,
        name: (collection && collection.name) || e.name.replace(/_/g, ' '),
        category,
        collectionDir,
        assetCount: await countAssetsInCollection(collectionDir),
        created: collection && collection.created,
      });
    }
    list.sort((a, b) => a.name.localeCompare(b.name));
    return list;
  },
);

ipcMain.handle(
  'project:createCollection',
  async (_e, { projectDir, category, name }) => {
    if (!projectDir || !category || !name) {
      throw new Error('projectDir, category, and name required');
    }
    const displayName = String(name).trim();
    const slug = slugify(displayName);
    if (!slug) throw new Error('Invalid collection name');
    await ensureDir(safeJoin(projectDir, category));
    const collectionDir = path.join(projectDir, category, slug);
    if (await pathExists(collectionDir)) {
      throw new Error(`Collection already exists: ${slug}`);
    }
    await ensureCollectionTree(projectDir, category, slug, displayName);
    const collection = await readJson(
      path.join(collectionDir, 'collection.json'),
    );
    return { collectionDir, collection };
  },
);

ipcMain.handle('project:listAssets', async (_e, collectionDir) => {
  if (!collectionDir) return [];
  return listAssetsInCollection(fixLegacyPath(collectionDir));
});

ipcMain.handle(
  'project:writeAsset',
  async (_e, { collectionDir, name, params, unique, inheritFrom, mapping }) => {
    if (!collectionDir) throw new Error('collectionDir required');
    let assetName = slugify(String(name));
    let dedupeBase = null;
    // unique: a new library asset per generator Export (never overwrite another asset)
    if (unique) {
      // Dedupe: only a name this code produced (recorded in name.json) is reduced back to its base, so
      // 'Ledge_2_3' typed by the user stays intact while copies of a copy never stack (_4_2_2). Folders are never renamed.
      let base = assetName;
      const prior = await readJson(path.join(collectionDir, 'library', assetName, 'name.json')).catch(() => null);
      if (prior && typeof prior.dedupeBase === 'string' && prior.dedupeBase) base = slugify(prior.dedupeBase);
      assetName = base;
      for (let i = 2; await pathExists(path.join(collectionDir, 'library', assetName)); i++) assetName = `${base}_${i}`;
      if (assetName !== base) dedupeBase = base;
      if (params && typeof params === 'object') params = { ...params, name: assetName };
    }
    const assetDir = safeJoin(collectionDir, 'library', assetName);
    await ensureDir(assetDir);
    const paramsPath = path.join(assetDir, 'params.json');
    const thumbPath = path.join(assetDir, 'thumb.png');
    const exportDir = path.join(collectionDir, 'exports', await packNameFor(collectionDir, assetName));
    await writeJson(paramsPath, params);
    if (dedupeBase) await writeJson(path.join(assetDir, 'name.json'), { dedupeBase });
    if (inheritFrom && slugify(String(inheritFrom)) !== assetName) {
      await inheritAssetLook(safeJoin(collectionDir, 'library', slugify(String(inheritFrom))), assetDir, mapping);
    }
    if (!(await pathExists(thumbPath))) {
      await writePlaceholderThumb(thumbPath);
    }
    await ensureDir(path.join(collectionDir, 'exports'));
    return {
      assetDir,
      name: assetName,
      dedupeBase,
      paramsPath,
      thumbPath,
      exportDir,
    };
  },
);

ipcMain.handle(
  'project:setTextureOverride',
  async (_e, { collectionDir, assetName, slot, sourcePath }) => {
    if (!collectionDir || !assetName || !slot || !sourcePath) {
      return {
        ok: false,
        slot,
        error: 'collectionDir, assetName, slot, sourcePath required',
      };
    }
    if (!TEXTURE_SLOTS.has(slot)) {
      return { ok: false, slot, error: `Invalid slot: ${slot}` };
    }
    if (!(await pathExists(sourcePath))) {
      return { ok: false, slot, error: `File not found: ${sourcePath}` };
    }
    const ext = path.extname(sourcePath).slice(1).toLowerCase();
    if (!TEXTURE_EXTS.has(ext)) {
      return {
        ok: false,
        slot,
        error: `Unsupported extension .${ext} (use png/jpg/tga/webp)`,
      };
    }
    const assetDir = safeJoin(collectionDir, 'library', String(assetName));
    if (!(await pathExists(assetDir))) {
      return { ok: false, slot, error: `Asset not found: ${assetName}` };
    }
    const texDir = path.join(assetDir, 'textures');
    await ensureDir(texDir);
    try {
      const existing = await fsp.readdir(texDir);
      for (const f of existing) {
        if (f.startsWith(`custom_${slot}.`)) {
          await fsp.unlink(path.join(texDir, f)).catch(() => undefined);
        }
      }
    } catch {
      /* ignore */
    }
    const relPath = path.join('textures', `custom_${slot}.${ext}`);
    const destAbs = path.join(assetDir, relPath);
    await fsp.copyFile(sourcePath, destAbs);

    const overrides = await readTextureOverrides(assetDir);
    overrides[slot] = relPath.replace(/\\/g, '/');
    overrides.setId = null;
    overrides.setName = null;
    await writeTextureOverrides(assetDir, overrides);

    const packName = await packNameFor(collectionDir, assetName);
    const packDir = path.join(collectionDir, 'exports', packName);
    if (await pathExists(packDir)) {
      const packDest = path.join(packDir, `${packName}_${slot}.${ext}`);
      try {
        await fsp.copyFile(destAbs, packDest);
      } catch {
        /* non-fatal */
      }
    }

    return { ok: true, slot, relPath: overrides[slot], absPath: destAbs };
  },
);

ipcMain.handle(
  'project:clearTextureOverride',
  async (_e, { collectionDir, assetName, slot }) => {
    if (!collectionDir || !assetName || !slot) {
      return {
        ok: false,
        slot,
        error: 'collectionDir, assetName, slot required',
      };
    }
    if (!TEXTURE_SLOTS.has(slot)) {
      return { ok: false, slot, error: `Invalid slot: ${slot}` };
    }
    const assetDir = safeJoin(collectionDir, 'library', String(assetName));
    if (!(await pathExists(assetDir))) {
      return { ok: false, slot, error: `Asset not found: ${assetName}` };
    }
    const overrides = await readTextureOverrides(assetDir);
    const rel = overrides[slot];
    if (rel) {
      const abs = path.isAbsolute(rel) ? rel : path.join(assetDir, rel);
      await fsp.unlink(abs).catch(() => undefined);
    }
    const texDir = path.join(assetDir, 'textures');
    if (await pathExists(texDir)) {
      try {
        const existing = await fsp.readdir(texDir);
        for (const f of existing) {
          if (f.startsWith(`custom_${slot}.`)) {
            await fsp.unlink(path.join(texDir, f)).catch(() => undefined);
          }
        }
      } catch {
        /* ignore */
      }
    }
    overrides[slot] = null;
    overrides.setId = null;
    overrides.setName = null;
    await writeTextureOverrides(assetDir, overrides);
    return { ok: true, slot };
  },
);

ipcMain.handle('fs:readText', async (_e, filePath) => {
  return fsp.readFile(fixLegacyPath(filePath), 'utf8');
});

ipcMain.handle('fs:readJson', async (_e, filePath) => {
  return readJson(fixLegacyPath(filePath));
});

ipcMain.handle('fs:readBinary', async (_e, filePath) => {
  const buf = await fsp.readFile(fixLegacyPath(filePath));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

ipcMain.handle('fs:pathExists', async (_e, filePath) => pathExists(fixLegacyPath(filePath)));


// â€”â€”â€” TGA â†’ PNG thumbnails (browsers can't decode TGA in <img>) â€”â€”â€”
const tgaThumbCache = new Map();
function decodeTgaBGRA(buf) {
  const idLen = buf[0];
  const cmapType = buf[1];
  const type = buf[2];
  const cmapLen = buf.readUInt16LE(5);
  const cmapDepth = buf[7];
  const w = buf.readUInt16LE(12);
  const h = buf.readUInt16LE(14);
  const bpp = buf[16];
  const desc = buf[17];
  if (![2, 3, 10, 11].includes(type) || !w || !h) throw new Error(`unsupported TGA type ${type}`);
  const gray = type === 3 || type === 11;
  const rle = type >= 9;
  const px = bpp >> 3;
  let p = 18 + idLen + (cmapType ? cmapLen * Math.ceil(cmapDepth / 8) : 0);
  const n = w * h;
  const raw = Buffer.alloc(n * px);
  if (!rle) buf.copy(raw, 0, p, p + n * px);
  else {
    let o = 0;
    while (o < raw.length && p < buf.length) {
      const hdr = buf[p++];
      const cnt = (hdr & 0x7f) + 1;
      if (hdr & 0x80) {
        for (let i = 0; i < cnt; i++) buf.copy(raw, o + i * px, p, p + px);
        p += px;
      } else {
        buf.copy(raw, o, p, p + cnt * px);
        p += cnt * px;
      }
      o += cnt * px;
    }
  }
  const topDown = (desc & 0x20) !== 0;
  const out = Buffer.alloc(n * 4);
  for (let y = 0; y < h; y++) {
    const sy = topDown ? y : h - 1 - y;
    for (let x = 0; x < w; x++) {
      const s = (sy * w + x) * px;
      const d = (y * w + x) * 4;
      if (gray) {
        out[d] = out[d + 1] = out[d + 2] = raw[s];
        out[d + 3] = px > 1 ? raw[s + 1] : 255;
      } else {
        out[d] = raw[s];
        out[d + 1] = raw[s + 1];
        out[d + 2] = raw[s + 2];
        out[d + 3] = px === 4 ? raw[s + 3] : 255;
      }
    }
  }
  return { w, h, bgra: out };
}
async function tgaThumbDataUrl(filePath, size = 128) {
  const st = await fsp.stat(filePath);
  const key = `${filePath}|${st.mtimeMs}|${size}`;
  if (tgaThumbCache.has(key)) return tgaThumbCache.get(key);
  const { w, h, bgra } = decodeTgaBGRA(await fsp.readFile(filePath));
  const { nativeImage } = require('electron');
  let img = nativeImage.createFromBitmap(bgra, { width: w, height: h });
  const s = Math.min(1, size / Math.max(w, h));
  if (s < 1) img = img.resize({ width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)), quality: 'good' });
  const url = `data:image/png;base64,${img.toPNG().toString('base64')}`;
  if (tgaThumbCache.size > 400) tgaThumbCache.clear();
  tgaThumbCache.set(key, url);
  return url;
}

// â€”â€”â€” PNW tree textures (Darcy's read-only folder; never written to) â€”â€”â€”
// <root>/<Species>/<species>_<slot><n>_<map>.png (bark/branch), <species>_leaf<n>.png (alpha). _height is ignored.
const PNW_TREE_TEX_ROOT = '';
const PNW_MGA_CACHE = () => path.join(app.getPath('userData'), 'tree-texture-mga');
/** Build an MGA from a roughness map per TREE_EXPORT_CONTRACT: R=metal 0, G=gloss 0.04+0.14*(1-roughness), B=AO 1. Cached by source mtime. */
async function buildMgaFromRoughness(roughPath, outPath) {
  const st = await fsp.stat(roughPath);
  try {
    const o = await fsp.stat(outPath);
    if (o.mtimeMs >= st.mtimeMs) return outPath;
  } catch {
    /* build */
  }
  const { nativeImage } = require('electron');
  const img = nativeImage.createFromPath(roughPath);
  if (img.isEmpty()) throw new Error(`cannot read ${roughPath}`);
  const { width, height } = img.getSize();
  const src = img.toBitmap(); // BGRA
  const out = Buffer.alloc(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const rough = src[i + 2] / 255; // R channel (greyscale)
    out[i] = 255; // B = AO
    out[i + 1] = Math.round((0.04 + 0.14 * (1 - rough)) * 255); // G = gloss
    out[i + 2] = 0; // R = metal
    out[i + 3] = 255;
  }
  await fsp.mkdir(path.dirname(outPath), { recursive: true });
  await fsp.writeFile(outPath, nativeImage.createFromBitmap(out, { width, height }).toPNG());
  return outPath;
}
ipcMain.handle('treeTex:scan', async () => {
  const pack = await packNow();
  const root = pack.treeTextures || PNW_TREE_TEX_ROOT;
  const idPrefix = pack.textureIdPrefix || 'pack';
  const folderLabel = pack.name || 'Pack';
  if (!root || !(await pathExists(root))) return { root: root || '', sets: [] };
  const sets = [];
  for (const d of await fsp.readdir(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    const groups = new Map();
    for (const f of await fsp.readdir(dir)) {
      const m = /^(.+?)_(bark|branch|leaf)(\d+)(?:_(basecolor|albedo|diffuse|color|normal|roughness|height))?\.(png|tga|jpe?g)$/i.exec(f);
      if (!m) continue;
      const slot = m[2].toLowerCase();
      const n = Number(m[3]);
      const kind = (m[4] || (slot === 'leaf' ? 'basecolor' : '')).toLowerCase();
      if (!kind || kind === 'height') continue;
      const key = `${slot}${n}`;
      const g = groups.get(key) ?? { slot, n, files: {} };
      g.files[kind === 'normal' || kind === 'roughness' ? kind : 'basecolor'] = path.join(dir, f);
      groups.set(key, g);
    }
    for (const g of [...groups.values()].sort((a, b) => a.slot.localeCompare(b.slot) || a.n - b.n)) {
      if (!g.files.basecolor) continue;
      sets.push({
        id: `${idPrefix}:${d.name}/${g.slot}${g.n}`,
        name: `${d.name} ${g.slot} ${g.n}`,
        kind: 'library',
        dir,
        folder: `${folderLabel}/${d.name}`,
        species: d.name,
        slot: g.slot,
        albPath: g.files.basecolor,
        nrmPath: g.files.normal ?? null,
        roughPath: g.files.roughness ?? null,
        mgaPath: g.files.roughness ? path.join(PNW_MGA_CACHE(), d.name, `${d.name}_${g.slot}${g.n}_mga.png`) : null,
        previewPath: g.files.basecolor,
      });
    }
  }
  return { root, sets };
});
/** Generate (or reuse) the MGA for a PNW set's roughness map; returns the cached MGA path. */
/**
 * 0.1.71: procedural twig-spray leaf atlas (tree_exporter/twig_spray.py, run headless in Blender's Python) written as a
 * new Textures-library set <Species>_TwigSpray_Leaf[_n] with set.json "atlas" (grid, pivot) the exporter reads.
 * Never overwrites: a taken folder name gets a suffix. Returns { ok, setId, dir } or { ok:false, error }.
 */
ipcMain.handle('treeTex:makeTwigSpray', async (_e, opts = {}) => {
  const species = String(opts.species || 'bigleaf_maple');
  if (!/^[a-z_]+$/.test(species)) return { ok: false, error: `bad species ${species}` };
  const blenderPath = opts.blenderPath || cachedPath('blenderPath');
  if (!(await pathExists(blenderPath))) return { ok: false, error: `Blender not found: ${blenderPath}` };
  const script = path.join(treeRoot(''), 'twig_spray.py');
  if (!(await pathExists(script))) return { ok: false, error: `twig_spray.py not found: ${script}` };
  const root = await texturesRoot();
  const label = species.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  const dir = await uniqueDir(root, species === 'weeping_willow' ? `${label}_Strand_Leaf` : `${label}_TwigSpray_Leaf`); // 0.1.84: willow strand atlas (twig_spray 1.4.0, 8 x 1 tiles)
  const seed = Number.isFinite(+opts.seed) ? Math.max(1, Math.round(+opts.seed)) : 1;
  const args = ['-b', '--factory-startup', '-P', script, '--', '--species', species, '--seed', String(seed), '--set-dir', dir];
  const r = await new Promise((resolve) => {
    let out = '';
    const child = spawn(blenderPath, args, { windowsHide: true, cwd: path.dirname(script) });
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (err) => resolve({ ok: false, error: err.message }));
    child.on('close', (code) => {
      const line = out.split(/\r?\n/).reverse().find((l) => l.startsWith('@@JSON@@'));
      if (!line) return resolve({ ok: false, error: `twig_spray.py: no result (exit ${code})` });
      try { resolve(JSON.parse(line.slice(8))); } catch (e) { resolve({ ok: false, error: String(e) }); }
    });
  });
  if (!r.ok) return { ok: false, error: r.error || 'twig spray failed' };
  return { ok: true, setId: relId(root, dir), dir, tiles: r.tiles, coverage: r.coverage_mean };
});

ipcMain.handle('treeTex:ensureMga', async (_e, { roughPath, mgaPath }) => {
  const cache = PNW_MGA_CACHE();
  if (!roughPath || !mgaPath || !path.resolve(mgaPath).startsWith(path.resolve(cache))) throw new Error('invalid MGA target');
  return buildMgaFromRoughness(roughPath, mgaPath);
});

ipcMain.handle('thumb:asDataUrl', async (_e, filePath) => {
  if (!(await pathExists(filePath))) return null;
  const ext = path.extname(filePath).slice(1).toLowerCase();
  // Browsers won't decode TGA in <img>: decode here and return a PNG thumbnail.
  if (ext === 'tga') {
    try {
      return await tgaThumbDataUrl(filePath, 256);
    } catch (err) {
      console.warn('[thumb] TGA decode failed', filePath, err?.message ?? err);
      return null;
    }
  }
  // Large PNG/JPG (e.g. 2K/4K tree textures): send a 512px PNG instead of megabytes of base64.
  try {
    const st = await fsp.stat(filePath);
    if (st.size > 2 * 1024 * 1024 && ext !== 'webp') {
      const { nativeImage } = require('electron');
      const img = nativeImage.createFromPath(filePath);
      if (!img.isEmpty()) {
        const { width, height } = img.getSize();
        const k = Math.min(1, 512 / Math.max(width, height));
        const out = k < 1 ? img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'good' }) : img;
        return `data:image/png;base64,${out.toPNG().toString('base64')}`;
      }
    }
  } catch {
    /* fall through to raw file */
  }
  const mime =
    ext === 'jpg' || ext === 'jpeg'
      ? 'image/jpeg'
      : ext === 'webp'
        ? 'image/webp'
        : 'image/png';
  const buf = await fsp.readFile(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
});

ipcMain.handle('export:run', async (_e, opts) => {
  const {
    blenderPath,
    exportScriptPath,
    paramsPath,
    outDir,
    collectionDir,
    assetName,
    saveAsNew = false,
    reusePreview = false,
    expectParams = null,
    exportName: wantName = null,
    overwrite = false,
  } = opts;

  // Guard: the params file Blender will read must equal the UI params at click time.
  if (expectParams && typeof expectParams === 'object') {
    let onDisk = null;
    try {
      onDisk = await readJson(paramsPath);
    } catch {
      /* missing â†’ mismatch */
    }
    const pick = (o) => {
      const r = {};
      for (const k of Object.keys(o || {})) if (!['name', 'out_dir'].includes(k)) r[k] = o[k];
      return stableKey(r);
    };
    if (!onDisk || pick(onDisk) !== pick(expectParams)) {
      return {
        ok: false,
        error: `Export aborted: params file does not match the current UI params (${paramsPath}). Nothing was exported.`,
      };
    }
  }

  if (!(await pathExists(blenderPath))) {
    return { ok: false, error: `Blender not found: ${blenderPath}` };
  }
  const script = path.join(exportScriptPath || '', 'export_rock.py');
  if (!exportScriptPath || !(await pathExists(script))) {
    return { ok: false, error: rockScriptMessage(exportScriptPath) };
  }
  if (!(await pathExists(paramsPath))) {
    return { ok: false, error: `params.json not found: ${paramsPath}` };
  }

  // Prefer collection exports/ as out parent
  let effectiveOut = outDir;
  if (collectionDir) {
    effectiveOut = path.join(collectionDir, 'exports');
  }
  await ensureDir(effectiveOut);
  const buryDepth = await readBuryDepth(paramsPath);
  // Blender rewrites the pack maps â†’ any previous overlay originals are stale.
  if (collectionDir && assetName) {
    await fsp
      .rm(path.join(collectionDir, 'library', String(assetName), CLEAN_MAPS_DIR), { recursive: true, force: true })
      .catch(() => undefined);
  }
  let plan = collectionDir && assetName ? await planExportName(collectionDir, assetName, !!saveAsNew) : null;
  // Explicit name from the Export dialog. Never silently replace a pack: overwrite must be confirmed,
  // and the old folder is MOVED to exports/.overwritten/<name>_<ts> so no stale LOD/TGA files linger.
  if (plan && wantName != null) {
    if (!/^[A-Za-z0-9_-]+$/.test(String(wantName))) return { ok: false, error: `Invalid export name: ${wantName}` };
    plan = { name: String(wantName), isNew: !overwrite };
    const target = path.join(effectiveOut, plan.name);
    if (await pathExists(target)) {
      if (!overwrite) return { ok: false, error: `${plan.name} already exists in exports. Nothing was exported.` };
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const bakDir = path.join(effectiveOut, '.overwritten');
      await ensureDir(bakDir);
      await fsp.rename(target, path.join(bakDir, `${plan.name}_${ts}`));
    }
  }
  // Reuse a current full-quality preview when it was built under exactly this name + params.
  if (plan && reusePreview) {
    const reused = await tryReusePreview(paramsPath, plan.name, effectiveOut);
    if (reused) {
      await assignExportName(collectionDir, assetName, plan.name);
      await clearPreviews();
      return { ok: true, name: plan.name, pack_dir: reused, reused_preview: true };
    }
  }
  const result = await runBlenderExport({
    blenderPath,
    exportScriptPath,
    paramsPath,
    outDir: effectiveOut,
    buryDepth,
    extraFlags: await readShapeFlags(paramsPath),
    exportName: plan ? plan.name : null,
  });
  if (plan && result.ok) await assignExportName(collectionDir, assetName, plan.name);
  if (result.ok) await clearPreviews();

  // Pack lands at {exports}/{id}/ â€” no copy into library/.../out
  if (result.ok && collectionDir && assetName) {
    const packName = (plan && plan.name) || result.name || assetName;
    const produced = path.join(effectiveOut, packName);
    if (await pathExists(produced)) {
      result.pack_dir = produced;
    }
  }

  return result;
});

// â€”â€”â€” Preview export (temp folder, never exports/, never numbered) â€”â€”â€”
const os = require('node:os');
const PREVIEW_ROOT = path.join(os.tmpdir(), 'rock-studio-preview');
let previewChild = null;
let previewCancelled = false;

function stableKey(params) {
  const o = {};
  for (const k of Object.keys(params || {}).sort()) if (k !== 'name') o[k] = params[k];
  return JSON.stringify(o);
}
async function clearPreviews() {
  await fsp.rm(PREVIEW_ROOT, { recursive: true, force: true }).catch(() => undefined);
}
async function currentPreview() {
  try {
    const meta = await readJson(path.join(PREVIEW_ROOT, 'preview.json'));
    if (meta && meta.packDir && (await pathExists(meta.packDir))) return meta;
  } catch {
    /* none */
  }
  return null;
}
async function tryReusePreview(paramsPath, name, exportsRoot) {
  const meta = await currentPreview();
  if (!meta || meta.quality !== 'full' || meta.name !== name) return null;
  let cur;
  try {
    cur = await readJson(paramsPath);
  } catch {
    return null;
  }
  if (stableKey(cur) !== meta.key) return null;
  const dest = path.join(exportsRoot, name);
  if (await pathExists(dest)) return null; // never overwrite via reuse
  await fsp.cp(meta.packDir, dest, { recursive: true });
  return dest;
}

ipcMain.handle('preview:run', async (e, opts) => {
  const { blenderPath, exportScriptPath, params, name, quality = 'fast' } = opts || {};
  if (previewChild) return { ok: false, error: 'A preview is already running' };
  if (!(await pathExists(blenderPath))) return { ok: false, error: `Blender not found: ${blenderPath}` };
  if (!exportScriptPath || !(await pathExists(path.join(exportScriptPath, 'export_rock.py')))) {
    return { ok: false, error: rockScriptMessage(exportScriptPath) };
  }
  const safeName = /^[A-Za-z0-9_-]+$/.test(String(name || '')) ? String(name) : 'RockPreview';
  await clearPreviews(); // only one preview kept
  const outRoot = path.join(PREVIEW_ROOT, 'out');
  await ensureDir(outRoot);
  const p = { ...(params || {}) };
  const key = stableKey(p); // key of the params as they would be exported (full quality)
  if (quality !== 'full') {
    p.texture_res = 512;
    p.bake_samples = Math.min(Number(p.bake_samples) || 8, 8);
  }
  const paramsPath = path.join(PREVIEW_ROOT, 'params.json');
  await writeJson(paramsPath, { ...p, name: safeName });
  previewCancelled = false;
  const t0 = Date.now();
  const send = (line) => {
    try {
      e.sender.send('preview:progress', { line, elapsed: (Date.now() - t0) / 1000 });
    } catch {
      /* window gone */
    }
  };
  send('Starting Blenderâ€¦');
  const result = await runBlenderExport({
    blenderPath,
    exportScriptPath,
    paramsPath,
    outDir: outRoot,
    buryDepth: await readBuryDepth(paramsPath),
    extraFlags: await readShapeFlags(paramsPath),
    exportName: safeName,
    onChild: (c) => (previewChild = c),
    onLine: send,
  });
  previewChild = null;
  // Persistent log (temp preview folder is wiped on quit / next run).
  const logDir = path.join(app.getPath('userData'), 'logs');
  const logPath = path.join(logDir, 'preview-last.log');
  try {
    await ensureDir(logDir);
    await fsp.writeFile(logPath, `params: ${paramsPath}\nquality: ${quality}\nelapsed_s: ${(Date.now() - t0) / 1000}\nexitCode: ${result.exitCode}\nresult: ${JSON.stringify({ ok: result.ok, error: result.error })}\n\n--- params.json ---\n${JSON.stringify({ ...p, name: safeName }, null, 2)}\n\n--- stdout ---\n${result.stdout || ''}\n\n--- stderr ---\n${result.stderr || ''}\n`);
  } catch {
    /* logging is best-effort */
  }
  if (previewCancelled) {
    await clearPreviews();
    return { ok: false, cancelled: true, error: 'Preview cancelled' };
  }
  if (!result.ok) return { ok: false, error: result.error || 'Preview export failed', logPath };
  const packDir = path.join(outRoot, safeName);
  if (!(await pathExists(path.join(packDir, `${safeName}_lod0.fbx`)))) {
    return { ok: false, error: `Blender produced no LOD0 (exit ${result.exitCode})`, logPath };
  }
  const meta = { name: safeName, quality: quality === 'full' ? 'full' : 'fast', key, packDir, created: new Date().toISOString() };
  await writeJson(path.join(PREVIEW_ROOT, 'preview.json'), meta);
  const f = (slot) => path.join(packDir, `${safeName}_${slot}.tga`);
  return {
    ok: true,
    ...meta,
    lod0Path: path.join(packDir, `${safeName}_lod0.fbx`),
    albPath: (await pathExists(f('alb'))) ? f('alb') : null,
    nrmPath: (await pathExists(f('nrm'))) ? f('nrm') : null,
    mgaPath: (await pathExists(f('mga'))) ? f('mga') : null,
    elapsed_s: (Date.now() - t0) / 1000,
  };
});
ipcMain.handle('preview:cancel', async () => {
  if (!previewChild) return { ok: false };
  previewCancelled = true;
  try {
    previewChild.kill();
  } catch {
    /* gone */
  }
  return { ok: true };
});
ipcMain.handle('preview:clear', async () => {
  await clearPreviews();
  return { ok: true };
});
app.on('will-quit', () => {
  try {
    fs.rmSync(PREVIEW_ROOT, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

/** Save a viewport capture as library/{asset}/thumb.png. */
ipcMain.handle('thumb:save', async (_e, { collectionDir, assetName, bytes }) => {
  if (!collectionDir || !assetName || !bytes) return { ok: false };
  const dest = path.join(safeJoin(collectionDir, 'library', String(assetName)), 'thumb.png');
  if (!(await pathExists(path.dirname(dest)))) return { ok: false };
  await fsp.writeFile(dest, Buffer.from(bytes));
  return { ok: true, path: dest };
});

ipcMain.handle('export:getPrefix', async (_e, collectionDir) => {
  if (!collectionDir) return null;
  return readExportPrefix(collectionDir);
});
ipcMain.handle('export:setPrefix', async (_e, { collectionDir, prefix }) => {
  if (!collectionDir) throw new Error('collectionDir required');
  const f = path.join(collectionDir, EXPORT_SETTINGS);
  let cur = {};
  try {
    cur = (await readJson(f)) || {};
  } catch {
    /* new */
  }
  await writeJson(f, { ...cur, prefix: sanitizePrefix(prefix) });
  return readExportPrefix(collectionDir);
});
/** Preview the name the next export of this asset would get. */
ipcMain.handle('export:previewName', async (_e, { collectionDir, assetName, saveAsNew, speciesPrefix, lowercase = false }) => {
  if (!collectionDir) return null;
  // lowercase: Trees (0.1.65) export new packs in lowercase, so the preview shows the exact name.
  const lc = (r) => (r && lowercase && r.isNew ? { ...r, name: r.name.toLowerCase() } : r);
  if (!assetName) {
    const ep = await readExportPrefix(collectionDir);
    const prefix = ep.custom || speciesPrefixFrom(speciesPrefix) || ep.prefix;
    return lc({ name: await nextExportName(collectionDir, prefix), isNew: true });
  }
  return lc(await planExportName(collectionDir, assetName, !!saveAsNew, undefined, speciesPrefix));
});

ipcMain.handle('export:batch', async (_e, opts) => {
  const { blenderPath, exportScriptPath, collectionDir, assetNames, saveAsNew = false } = opts;
  if (!collectionDir) throw new Error('collectionDir required');
  const results = [];
  const reserved = new Set();
  const exportsRoot = path.join(collectionDir, 'exports');
  await ensureDir(exportsRoot);
  for (const assetName of assetNames) {
    const assetDir = safeJoin(collectionDir, 'library', assetName);
    const paramsPath = path.join(assetDir, 'params.json');
    if (!(await pathExists(paramsPath))) {
      results.push({ name: assetName, ok: false, error: 'missing params.json' });
      continue;
    }
    const buryDepth = await readBuryDepth(paramsPath);
    const plan = await planExportName(collectionDir, assetName, !!saveAsNew, reserved);
    reserved.add(plan.name);
    await fsp
      .rm(path.join(assetDir, CLEAN_MAPS_DIR), { recursive: true, force: true })
      .catch(() => undefined);
    const result = await runBlenderExport({
      blenderPath,
      exportScriptPath,
      paramsPath,
      outDir: exportsRoot,
      buryDepth,
      extraFlags: await readShapeFlags(paramsPath),
      exportName: plan.name,
    });
    if (result.ok) await assignExportName(collectionDir, assetName, plan.name);
    else reserved.delete(plan.name);
    results.push({ name: assetName, ...result, exportName: plan.name });
  }
  return results;
});

ipcMain.handle('shell:showItem', async (_e, targetPath) => {
  if (await pathExists(targetPath)) {
    shell.showItemInFolder(targetPath);
    return true;
  }
  return false;
});

ipcMain.handle('schema:load', async (_e, exportScriptPath) => {
  const candidates = [
    path.join(exportScriptPath || DEFAULT_EXPORT_ROOT, 'param_schema.json'),
    path.join(__dirname, '..', 'shared', 'param_schema.json'),
  ];
  for (const c of candidates) {
    if (await pathExists(c)) {
      return readJson(c);
    }
  }
  throw new Error('param_schema.json not found');
});

// â€”â€”â€” Shared Textures Library ({libraryRoot}/Textures/{SetSlug}/) â€”â€”â€”

const MAP_EXTS = ['.png', '.jpg', '.jpeg', '.tga', '.webp'];

async function texturesRoot() {
  const libraryRoot = await resolveLibraryRoot();
  const root = path.join(libraryRoot, 'Textures');
  await ensureDir(root);
  return root;
}

function classifyMapFilename(fileName) {
  const base = String(fileName).toLowerCase();
  const stem = base.replace(/\.[^.]+$/, '');
  if (/(^|[_\-. ])alb(edo)?($|[_\-. ])|_alb$|^alb$|diffuse|color|colour|basecolor|base_color/.test(stem) || stem === 'alb' || stem.endsWith('_alb')) {
    return 'alb';
  }
  if (/(^|[_\-. ])nrm($|[_\-. ])|normal|_nrm$|^nrm$/.test(stem) || stem === 'nrm' || stem.endsWith('_nrm')) {
    return 'nrm';
  }
  if (/(^|[_\-. ])mga($|[_\-. ])|_mga$|^mga$|orm|roughness|metal/.test(stem) || stem === 'mga' || stem.endsWith('_mga')) {
    return 'mga';
  }
  // Exact slot names: alb.png etc.
  if (['alb', 'albedo', 'diffuse'].includes(stem)) return 'alb';
  if (['nrm', 'normal', 'nor'].includes(stem)) return 'nrm';
  if (['mga', 'orm'].includes(stem)) return 'mga';
  return null;
}

async function findSlotFile(dir, slot) {
  if (!(await pathExists(dir))) return null;
  // Prefer exact alb.ext / nrm.ext / mga.ext
  for (const ext of MAP_EXTS) {
    const exact = path.join(dir, `${slot}${ext}`);
    if (await pathExists(exact)) return exact;
  }
  try {
    const files = await fsp.readdir(dir);
    for (const f of files) {
      const ext = path.extname(f).toLowerCase();
      if (!MAP_EXTS.includes(ext)) continue;
      if (classifyMapFilename(f) === slot) return path.join(dir, f);
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function describeTextureSet(id, name, kind, dir) {
  const albPath = await findSlotFile(dir, 'alb');
  const nrmPath = await findSlotFile(dir, 'nrm');
  const mgaPath = await findSlotFile(dir, 'mga');
  let previewPath = null;
  const previewCandidates = [
    path.join(dir, 'preview.png'),
    path.join(dir, 'preview.jpg'),
    albPath,
  ];
  for (const c of previewCandidates) {
    if (c && (await pathExists(c))) {
      previewPath = c;
      break;
    }
  }
  // For bake packs, maps are {id}_{slot}.tga
  if (kind === 'bake') {
    const packId = path.basename(dir);
    for (const slot of ['alb', 'nrm', 'mga']) {
      const bake = path.join(dir, `${packId}_${slot}.tga`);
      if (await pathExists(bake)) {
        if (slot === 'alb') {
          /* set below */
        }
      }
    }
  }
  return {
    id,
    name,
    kind,
    dir,
    albPath,
    nrmPath,
    mgaPath,
    previewPath,
  };
}

async function describeBakeSet(collectionDir, assetName) {
  const pn = await packNameFor(collectionDir, assetName);
  const packDir = path.join(collectionDir, 'exports', pn);
  const legacy = path.join(collectionDir, 'library', assetName, 'out', assetName);
  let dir = null;
  let fileId = assetName;
  if (await pathExists(packDir)) {
    dir = packDir;
    fileId = pn;
  } else if (await pathExists(legacy)) dir = legacy;
  if (!dir) return null;

  const albPath = path.join(dir, `${fileId}_alb.tga`);
  const nrmPath = path.join(dir, `${fileId}_nrm.tga`);
  const mgaPath = path.join(dir, `${fileId}_mga.tga`);
  const hasAny =
    (await pathExists(albPath)) ||
    (await pathExists(nrmPath)) ||
    (await pathExists(mgaPath));
  if (!hasAny) return null;
  return {
    id: `__bake__:${assetName}`,
    name: `Bake \u2014 ${assetName}`,
    kind: 'bake',
    dir,
    albPath: (await pathExists(albPath)) ? albPath : null,
    nrmPath: (await pathExists(nrmPath)) ? nrmPath : null,
    mgaPath: (await pathExists(mgaPath)) ? mgaPath : null,
    previewPath: (await pathExists(albPath)) ? albPath : null,
  };
}

function relId(root, dir) {
  return path.relative(root, dir).split(path.sep).join('/');
}

async function describeLibrarySet(setDir) {
  const root = await texturesRoot();
  const id = relId(root, setDir);
  const folder = id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '';
  let name = path.basename(setDir).replace(/_/g, ' ');
  const metaPath = path.join(setDir, 'set.json');
  let meta = null;
  if (await pathExists(metaPath)) {
    try {
      meta = await readJson(metaPath);
      if (meta && typeof meta.name === 'string') name = meta.name;
    } catch {
      /* ignore */
    }
  }
  // New-style sets list their files explicitly in set.json.
  const files = {};
  if (meta && meta.files && typeof meta.files === 'object') {
    for (const [slot, rel] of Object.entries(meta.files)) {
      if (typeof rel !== 'string') continue;
      const abs = path.join(setDir, rel);
      if (await pathExists(abs)) files[slot] = abs;
    }
  }
  const metaMga =
    meta && typeof meta.mga === 'string' && (await pathExists(path.join(setDir, meta.mga)))
      ? path.join(setDir, meta.mga)
      : null;
  const albPath = files.albedo || (await findSlotFile(setDir, 'alb'));
  const nrmPath = files.normal || (await findSlotFile(setDir, 'nrm'));
  const mgaPath = metaMga || (meta && meta.files ? null : await findSlotFile(setDir, 'mga'));
  let previewPath = null;
  for (const c of [
    path.join(setDir, 'thumb.png'),
    path.join(setDir, 'preview.png'),
    path.join(setDir, 'preview.jpg'),
    albPath,
  ]) {
    if (c && (await pathExists(c))) {
      previewPath = c;
      break;
    }
  }
  return {
    id,
    name,
    kind: 'library',
    dir: setDir,
    albPath,
    nrmPath,
    mgaPath,
    previewPath,
    files,
    folder,
    derived: meta && Array.isArray(meta.derived) ? meta.derived : [],
    deriveOptions: (meta && meta.deriveOptions) || null,
    // Texture generator settings (seed, prompt, preset, sliders) for sets saved from the generator; Regen reopens it.
    generator: (meta && meta.generator) || null,
  };
}

/** A set folder has set.json or a recognisable albedo map; anything else is a plain folder. */
async function isSetDir(dir) {
  if (await pathExists(path.join(dir, 'set.json'))) return true;
  return Boolean(await findSlotFile(dir, 'alb'));
}

/** Walk Textures/ â†’ { folders: tree, sets: flat list (each with .folder). */
async function scanTextures(root) {
  const sets = [];
  const walk = async (dir, depth) => {
    const node = { path: relId(root, dir), name: depth ? path.basename(dir) : 'All textures', children: [], setCount: 0 };
    let ents = [];
    try {
      ents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return node;
    }
    for (const ent of ents) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const child = path.join(dir, ent.name);
      if (await isSetDir(child)) {
        sets.push(await describeLibrarySet(child));
        node.setCount += 1;
      } else if (depth < 12) {
        node.children.push(await walk(child, depth + 1));
      }
    }
    node.children.sort((a, b) => a.name.localeCompare(b.name));
    return node;
  };
  const tree = await walk(root, 0);
  sets.sort((a, b) => a.name.localeCompare(b.name));
  return { tree, sets };
}

function folderDir(root, folder) {
  const rel = String(folder || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return rel ? safeJoin(root, ...rel.split('/')) : root;
}

function setDirFromId(root, setId) {
  return safeJoin(root, ...String(setId).split('/'));
}

async function uniqueDir(parent, slug) {
  let dest = path.join(parent, slug);
  if (await pathExists(dest)) dest = path.join(parent, `${slug}_${Date.now().toString(36).slice(-4)}`);
  return dest;
}

ipcMain.handle('textures:listSets', async (_e, opts = {}) => {
  const root = await texturesRoot();
  const { sets } = await scanTextures(root);

  if (opts.collectionDir && opts.assetName) {
    const bake = await describeBakeSet(opts.collectionDir, opts.assetName);
    if (bake) sets.unshift(bake);
  }
  return sets;
});

ipcMain.handle('textures:importSet', async (_e, opts = {}) => {
  const root = await texturesRoot();
  let displayName =
    (opts.name && String(opts.name).trim()) ||
    (opts.sourceDir ? path.basename(opts.sourceDir) : 'Texture Set');
  const parentDir = folderDir(root, opts.folder);
  const finalSlug = slugify(displayName);
  const dest = await uniqueDir(parentDir, finalSlug);
  await ensureDir(dest);

  /** @type {Record<string, string>} */
  const found = {};

  if (opts.sourceDir) {
    const files = await fsp.readdir(opts.sourceDir);
    for (const f of files) {
      const abs = path.join(opts.sourceDir, f);
      const st = await fsp.stat(abs);
      if (!st.isFile()) continue;
      const slot = classifyMapFilename(f);
      if (!slot) continue;
      const ext = path.extname(f).toLowerCase();
      if (!MAP_EXTS.includes(ext)) continue;
      const destFile = path.join(dest, `${slot}${ext}`);
      await fsp.copyFile(abs, destFile);
      found[slot] = destFile;
    }
  }

  if (Array.isArray(opts.sourceFiles)) {
    for (const fp of opts.sourceFiles) {
      if (!(await pathExists(fp))) continue;
      const slot = classifyMapFilename(path.basename(fp));
      if (!slot) continue;
      const ext = path.extname(fp).toLowerCase();
      if (!MAP_EXTS.includes(ext)) continue;
      const destFile = path.join(dest, `${slot}${ext}`);
      await fsp.copyFile(fp, destFile);
      found[slot] = destFile;
    }
  }

  if (!found.alb && !found.nrm && !found.mga) {
    try {
      await fsp.rm(dest, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    throw new Error(
      'No alb/nrm/mga maps found. Name files like alb.png, nrm.png, mga.png (or *_alb.*).',
    );
  }

  await writeJson(path.join(dest, 'set.json'), {
    name: displayName.replace(/_/g, ' ').trim() || finalSlug,
    created: new Date().toISOString(),
  });

  return describeLibrarySet(dest);
});

ipcMain.handle(
  'textures:applySet',
  async (_e, { collectionDir, assetName, setId }) => {
    if (!collectionDir || !assetName || !setId) {
      return {
        ok: false,
        error: 'collectionDir, assetName, setId required',
      };
    }
    const assetDir = safeJoin(collectionDir, 'library', String(assetName));
    if (!(await pathExists(assetDir))) {
      return { ok: false, error: `Asset not found: ${assetName}` };
    }

    // Virtual bake â†’ clear overrides so viewport uses bake
    if (String(setId).startsWith('__bake__:')) {
      const overrides = await readTextureOverrides(assetDir);
      for (const slot of ['alb', 'nrm', 'mga']) {
        const rel = overrides[slot];
        if (rel) {
          const abs = path.isAbsolute(rel) ? rel : path.join(assetDir, rel);
          await fsp.unlink(abs).catch(() => undefined);
        }
        overrides[slot] = null;
      }
      const texDir = path.join(assetDir, 'textures');
      if (await pathExists(texDir)) {
        try {
          const existing = await fsp.readdir(texDir);
          for (const f of existing) {
            if (f.startsWith('custom_')) {
              await fsp.unlink(path.join(texDir, f)).catch(() => undefined);
            }
          }
        } catch {
          /* ignore */
        }
      }
      overrides.setId = setId;
      overrides.setName = `Bake \u2014 ${assetName}`;
      await writeTextureOverrides(assetDir, overrides);
      return { ok: true, setId, setName: overrides.setName };
    }

    const root = await texturesRoot();
    const setDir = setDirFromId(root, setId);
    if (!(await pathExists(setDir))) {
      return { ok: false, error: `Texture set not found: ${setId}` };
    }
    const setInfo = await describeLibrarySet(setDir);
    const texDir = path.join(assetDir, 'textures');
    await ensureDir(texDir);

    // Sweep old custom_*
    try {
      const existing = await fsp.readdir(texDir);
      for (const f of existing) {
        if (f.startsWith('custom_')) {
          await fsp.unlink(path.join(texDir, f)).catch(() => undefined);
        }
      }
    } catch {
      /* ignore */
    }

    const prevOverrides = await readTextureOverrides(assetDir);
    const overrides = {
      alb: null,
      nrm: null,
      mga: null,
      setId: setInfo.id,
      setName: setInfo.name,
      mapping: prevOverrides.mapping,
    };

    for (const slot of ['alb', 'nrm', 'mga']) {
      const src = setInfo[`${slot}Path`];
      if (!src || !(await pathExists(src))) continue;
      const ext = path.extname(src).slice(1).toLowerCase() || 'png';
      const relPath = path.join('textures', `custom_${slot}.${ext}`);
      const destAbs = path.join(assetDir, relPath);
      await fsp.copyFile(src, destAbs);
      overrides[slot] = relPath.replace(/\\/g, '/');

      // Mirror into export pack if present
      const packName = await packNameFor(collectionDir, assetName);
      const packDir = path.join(collectionDir, 'exports', packName);
      if (await pathExists(packDir)) {
        try {
          await fsp.copyFile(
            destAbs,
            path.join(packDir, `${packName}_${slot}.${ext}`),
          );
        } catch {
          /* non-fatal */
        }
      }
    }

    await writeTextureOverrides(assetDir, overrides);
    return { ok: true, setId: setInfo.id, setName: setInfo.name };
  },
);

ipcMain.handle(
  'textures:clearSet',
  async (_e, { collectionDir, assetName }) => {
    if (!collectionDir || !assetName) {
      return { ok: false, error: 'collectionDir and assetName required' };
    }
    const assetDir = safeJoin(collectionDir, 'library', String(assetName));
    if (!(await pathExists(assetDir))) {
      return { ok: false, error: `Asset not found: ${assetName}` };
    }
    const overrides = await readTextureOverrides(assetDir);
    for (const slot of ['alb', 'nrm', 'mga']) {
      const rel = overrides[slot];
      if (rel) {
        const abs = path.isAbsolute(rel) ? rel : path.join(assetDir, rel);
        await fsp.unlink(abs).catch(() => undefined);
      }
      overrides[slot] = null;
    }
    const texDir = path.join(assetDir, 'textures');
    if (await pathExists(texDir)) {
      try {
        const existing = await fsp.readdir(texDir);
        for (const f of existing) {
          if (f.startsWith('custom_')) {
            await fsp.unlink(path.join(texDir, f)).catch(() => undefined);
          }
        }
      } catch {
        /* ignore */
      }
    }
    overrides.setId = null;
    overrides.setName = null;
    await writeTextureOverrides(assetDir, overrides);
    return { ok: true };
  },
);

const SET_SLOTS = ['albedo', 'normal', 'roughness', 'ao', 'metal', 'height'];

ipcMain.handle('textures:saveSet', async (_e, args = {}) => {
  const root = await texturesRoot();
  // Same-name saves become 'Cobble 2', 'Cobble 3'... (display name and folder both); never overwrite.
  const parentDir = folderDir(root, args.folder);
  const baseName = String(args.name || '').trim() || 'Texture Set';
  const taken = new Set();
  for (const ent of await fsp.readdir(parentDir, { withFileTypes: true }).catch(() => [])) {
    if (!ent.isDirectory()) continue;
    taken.add(ent.name.toLowerCase());
    const sj = await readJson(path.join(parentDir, ent.name, 'set.json')).catch(() => null);
    if (sj && typeof sj.name === 'string') taken.add(sj.name.trim().toLowerCase());
  }
  let displayName = baseName;
  for (let n = 2; taken.has(displayName.toLowerCase()) || taken.has(slugify(displayName).toLowerCase()); n++) displayName = `${baseName} ${n}`;
  const dest = await uniqueDir(parentDir, slugify(displayName));
  const slug = path.basename(dest);
  const prefix = slug.toLowerCase();
  const srcFiles = args.files && typeof args.files === 'object' ? args.files : {};
  const files = {};
  for (const slot of SET_SLOTS) {
    const src = srcFiles[slot];
    if (!src || typeof src !== 'string') continue;
    if (!(await pathExists(src))) throw new Error(`Missing file for ${slot}: ${src}`);
    const ext = path.extname(src).toLowerCase();
    if (!MAP_EXTS.includes(ext)) throw new Error(`Unsupported format for ${slot}: ${ext}`);
    files[slot] = `${prefix}_${slot}${ext}`;
  }
  const gen = args.generated && typeof args.generated === 'object' ? args.generated : {};
  const genSlots = SET_SLOTS.filter((sl) => !files[sl] && gen[sl] && gen[sl].byteLength);
  if (!files.albedo && !genSlots.includes('albedo')) throw new Error('A Color (albedo) map is required');
  await ensureDir(dest);
  for (const [slot, rel] of Object.entries(files)) {
    await fsp.copyFile(srcFiles[slot], path.join(dest, rel));
  }
  const derived = [];
  for (const slot of genSlots) {
    files[slot] = `${prefix}_${slot}.png`;
    await fsp.writeFile(path.join(dest, files[slot]), Buffer.from(gen[slot]));
    derived.push(slot);
  }
  let mga = null;
  if (args.mgaPng && args.mgaPng.byteLength) {
    mga = `${prefix}_mga.png`;
    await fsp.writeFile(path.join(dest, mga), Buffer.from(args.mgaPng));
  }
  let thumb = null;
  if (args.thumbPng && args.thumbPng.byteLength) {
    await fsp.writeFile(path.join(dest, 'thumb.png'), Buffer.from(args.thumbPng));
    thumb = 'thumb.png';
  } else if (files.albedo && (await writeAlbedoThumb(dest, path.join(dest, files.albedo)))) {
    thumb = 'thumb.png';
  }
  await writeJson(path.join(dest, 'set.json'), {
    name: displayName,
    created: new Date().toISOString(),
    version: 2,
    files,
    // Packed TF3 MGA (R metal, G gloss = 1 âˆ’ roughness, B AO); roughness is stored as-is in files.roughness.
    mga,
    thumb,
    sources: srcFiles,
    derived,
    derivedFrom: derived.length ? srcFiles.albedo : null,
    deriveOptions: derived.length ? args.deriveOptions || null : null,
    generator: args.generator && typeof args.generator === 'object' ? args.generator : null,
  });
  return describeLibrarySet(dest);
});

ipcMain.handle('textures:deleteSet', async (_e, setId) => {
  if (!setId || String(setId).startsWith('__bake__:')) {
    return { ok: false, error: 'Bake sets cannot be deleted here' };
  }
  const root = await texturesRoot();
  const dir = setDirFromId(root, setId);
  if (path.resolve(dir) === path.resolve(root) || !(await pathExists(dir))) {
    return { ok: false, error: `Texture set not found: ${setId}` };
  }
  await fsp.rm(dir, { recursive: true, force: true });
  return { ok: true };
});

ipcMain.handle('textures:renameSet', async (_e, { setId, name }) => {
  const root = await texturesRoot();
  const dir = setDirFromId(root, setId);
  if (!(await pathExists(dir))) throw new Error(`Texture set not found: ${setId}`);
  const metaPath = path.join(dir, 'set.json');
  let meta = {};
  if (await pathExists(metaPath)) {
    try {
      meta = (await readJson(metaPath)) || {};
    } catch {
      meta = {};
    }
  }
  // Folder slug stays (assets reference setId); only the display name changes.
  meta.name = String(name || '').trim() || meta.name || setId;
  await writeJson(metaPath, meta);
  return describeLibrarySet(dir);
});

ipcMain.handle('fs:listImageFiles', async (_e, dir) => {
  const out = [];
  const ents = await fsp.readdir(dir, { withFileTypes: true });
  for (const ent of ents) {
    if (!ent.isFile()) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (!MAP_EXTS.includes(ext)) continue;
    const abs = path.join(dir, ent.name);
    const st = await fsp.stat(abs);
    out.push({ path: abs, size: st.size });
  }
  return out;
});

ipcMain.handle(
  'project:setTextureMapping',
  async (_e, { collectionDir, assetName, mapping }) => {
    if (!collectionDir || !assetName) {
      return { ok: false, error: 'collectionDir and assetName required' };
    }
    const assetDir = safeJoin(collectionDir, 'library', String(assetName));
    if (!(await pathExists(assetDir))) {
      return { ok: false, error: `Asset not found: ${assetName}` };
    }
    const overrides = await readTextureOverrides(assetDir);
    overrides.mapping = normalizeMapping(mapping);
    await writeTextureOverrides(assetDir, overrides);
    return { ok: true };
  },
);

ipcMain.handle(
  'textures:addBakeToLibrary',
  async (_e, { collectionDir, assetName, name }) => {
    if (!collectionDir || !assetName) {
      throw new Error('collectionDir and assetName required');
    }
    const bake = await describeBakeSet(collectionDir, assetName);
    if (!bake) throw new Error('No bake maps found for this asset â€” Export first');
    const root = await texturesRoot();
    const displayName =
      (name && String(name).trim()) || `${assetName}_bake`;
    const dest = await uniqueDir(root, slugify(displayName));
    await ensureDir(dest);
    for (const slot of ['alb', 'nrm', 'mga']) {
      const src = bake[`${slot}Path`];
      if (!src || !(await pathExists(src))) continue;
      const ext = path.extname(src).toLowerCase() || '.tga';
      await fsp.copyFile(src, path.join(dest, `${slot}${ext}`));
    }
    await writeJson(path.join(dest, 'set.json'), {
      name: displayName.replace(/_/g, ' '),
      created: new Date().toISOString(),
      sourceAsset: assetName,
    });
    return describeLibrarySet(dest);
  },
);

// â€”â€”â€” Texture Library folders (nested) â€”â€”â€”

ipcMain.handle('textures:tree', async () => {
  const root = await texturesRoot();
  const { tree, sets } = await scanTextures(root);
  return { root, tree, sets };
});

ipcMain.handle('textures:createFolder', async (_e, { parent, name }) => {
  const root = await texturesRoot();
  const dest = path.join(folderDir(root, parent), slugify(name || 'New folder'));
  if (await pathExists(dest)) throw new Error('A folder or set with that name already exists');
  await ensureDir(dest);
  return { path: relId(root, dest) };
});

ipcMain.handle('textures:renameFolder', async (_e, { folder, name }) => {
  const root = await texturesRoot();
  const dir = folderDir(root, folder);
  if (dir === root) throw new Error('Cannot rename the root');
  const dest = path.join(path.dirname(dir), slugify(name));
  if (dest === dir) return { path: relId(root, dir) };
  if (await pathExists(dest)) throw new Error('A folder with that name already exists');
  await fsp.rename(dir, dest);
  return { path: relId(root, dest) };
});

ipcMain.handle('textures:deleteFolder', async (_e, { folder, force }) => {
  const root = await texturesRoot();
  const dir = folderDir(root, folder);
  if (dir === root) return { ok: false, error: 'Cannot delete the root' };
  const ents = await fsp.readdir(dir);
  if (ents.length && !force) return { ok: false, notEmpty: true, count: ents.length };
  await fsp.rm(dir, { recursive: true, force: true });
  return { ok: true };
});

/** Move a set (or a folder) into another folder. Returns the new id/path. */
ipcMain.handle('textures:move', async (_e, { from, toFolder }) => {
  const root = await texturesRoot();
  const src = setDirFromId(root, from);
  if (src === root) throw new Error('Cannot move the root');
  const parent = folderDir(root, toFolder);
  if (parent === src || parent.startsWith(src + path.sep)) throw new Error('Cannot move a folder into itself');
  if (path.dirname(src) === parent) return { id: relId(root, src) };
  const dest = await uniqueDir(parent, path.basename(src));
  try {
    await fsp.rename(src, dest);
  } catch {
    await fsp.cp(src, dest, { recursive: true });
    await fsp.rm(src, { recursive: true, force: true });
  }
  return { id: relId(root, dest) };
});

/** Overwrite generated maps / MGA / thumb of an existing set (Re-generate). */
/** thumb.png (about 256 px) from the set's albedo when the renderer sent none. Returns true when written. */
async function writeAlbedoThumb(dir, albedoAbs) {
  try {
    if (!albedoAbs || !(await pathExists(albedoAbs))) return false;
    const { nativeImage } = require('electron');
    let img = /\.tga$/i.test(albedoAbs) ? nativeImage.createFromDataURL(await tgaThumbDataUrl(albedoAbs, 256)) : nativeImage.createFromPath(albedoAbs);
    if (img.isEmpty()) return false;
    const sz = img.getSize();
    const r = 256 / Math.max(sz.width, sz.height);
    if (r < 1) img = img.resize({ width: Math.max(1, Math.round(sz.width * r)), height: Math.max(1, Math.round(sz.height * r)), quality: 'good' });
    await fsp.writeFile(path.join(dir, 'thumb.png'), img.toPNG());
    return true;
  } catch (err) {
    console.warn('[textures] albedo thumb failed', err?.message ?? err);
    return false;
  }
}

ipcMain.handle('textures:updateSetMaps', async (_e, args = {}) => {
  const root = await texturesRoot();
  const dir = setDirFromId(root, args.setId);
  if (!(await pathExists(dir))) throw new Error(`Texture set not found: ${args.setId}`);
  const metaPath = path.join(dir, 'set.json');
  let meta = {};
  if (await pathExists(metaPath)) {
    try { meta = (await readJson(metaPath)) || {}; } catch { meta = {}; }
  }
  const prefix = path.basename(dir).toLowerCase();
  meta.files = meta.files && typeof meta.files === 'object' ? meta.files : {};
  if (!meta.files.albedo) {
    const alb = await findSlotFile(dir, 'alb');
    if (alb) meta.files.albedo = path.basename(alb);
  }
  const derived = new Set(Array.isArray(meta.derived) ? meta.derived : []);
  const gen = args.generated && typeof args.generated === 'object' ? args.generated : {};
  for (const slot of SET_SLOTS) {
    if (!gen[slot] || !gen[slot].byteLength) continue;
    const rel = `${prefix}_${slot}.png`;
    await fsp.writeFile(path.join(dir, rel), Buffer.from(gen[slot]));
    meta.files[slot] = rel;
    derived.add(slot);
  }
  if (args.mgaPng && args.mgaPng.byteLength) {
    meta.mga = `${prefix}_mga.png`;
    await fsp.writeFile(path.join(dir, meta.mga), Buffer.from(args.mgaPng));
  }
  if (args.thumbPng && args.thumbPng.byteLength) {
    await fsp.writeFile(path.join(dir, 'thumb.png'), Buffer.from(args.thumbPng));
    meta.thumb = 'thumb.png';
  } else if (meta.files.albedo && (await writeAlbedoThumb(dir, path.join(dir, meta.files.albedo)))) {
    meta.thumb = 'thumb.png';
  }
  meta.version = 2;
  meta.name = meta.name || path.basename(dir).replace(/_/g, ' ');
  meta.derived = [...derived];
  meta.deriveOptions = args.deriveOptions || meta.deriveOptions || null;
  meta.regenerated = new Date().toISOString();
  await writeJson(metaPath, meta);
  return describeLibrarySet(dir);
});

/** Classify a dropped path: images directly inside + subfolders. */
ipcMain.handle('fs:inspectPath', async (_e, p) => {
  const st = await fsp.stat(p);
  if (!st.isDirectory()) {
    return { kind: 'file', path: p, images: MAP_EXTS.includes(path.extname(p).toLowerCase()) ? [p] : [], dirs: [] };
  }
  const ents = await fsp.readdir(p, { withFileTypes: true });
  const images = [];
  const dirs = [];
  for (const ent of ents) {
    const abs = path.join(p, ent.name);
    if (ent.isDirectory()) dirs.push(abs);
    else if (MAP_EXTS.includes(path.extname(ent.name).toLowerCase())) images.push(abs);
  }
  return { kind: 'dir', path: p, images, dirs };
});

// â€”â€”â€” Per-asset overlay stack + in-app overlay bake â€”â€”â€”

async function overlayPaths(collectionDir, assetName) {
  const assetDir = safeJoin(collectionDir, 'library', String(assetName));
  const packName = await packNameFor(collectionDir, assetName);
  const packDir = safeJoin(collectionDir, 'exports', packName);
  return { assetDir, packDir, packName, file: path.join(assetDir, 'overlays.json') };
}

ipcMain.handle('overlays:get', async (_e, { collectionDir, assetName }) => {
  if (!collectionDir || !assetName) return null;
  const { file } = await overlayPaths(collectionDir, assetName);
  if (!(await pathExists(file))) return null;
  try {
    return await readJson(file);
  } catch {
    return null;
  }
});

ipcMain.handle('overlays:set', async (_e, { collectionDir, assetName, stack }) => {
  if (!collectionDir || !assetName) return { ok: false, error: 'collectionDir and assetName required' };
  const { assetDir, file } = await overlayPaths(collectionDir, assetName);
  if (!(await pathExists(assetDir))) return { ok: false, error: `Asset not found: ${assetName}` };
  await writeJson(file, stack && typeof stack === 'object' ? stack : {});
  return { ok: true };
});

/** Ensure clean pack maps are saved in library/{asset}/_clean_maps/ and return paths for the bake. */
ipcMain.handle('overlays:prepareBake', async (_e, { collectionDir, assetName }) => {
  const { assetDir, packDir, packName } = await overlayPaths(collectionDir, assetName);
  const id = packName;
  if (!(await pathExists(packDir))) throw new Error('No export pack â€” Export first');
  const origDir = path.join(assetDir, CLEAN_MAPS_DIR);
  await ensureDir(origDir);
  const out = { packDir, lod0: path.join(packDir, `${id}_lod0.fbx`), originals: {}, overrides: {} };
  for (const slot of ['alb', 'nrm', 'mga']) {
    const cur = path.join(packDir, `${id}_${slot}.tga`);
    const orig = path.join(origDir, `${id}_${slot}.tga`);
    if (!(await pathExists(orig)) && (await pathExists(cur))) await fsp.copyFile(cur, orig);
    out.originals[slot] = (await pathExists(orig)) ? orig : null;
  }
  if (!(await pathExists(out.lod0))) throw new Error('LOD0 FBX missing in pack');
  const ov = await readTextureOverrides(assetDir);
  for (const slot of ['alb', 'nrm', 'mga']) {
    const rel = ov[slot];
    const abs = rel ? (path.isAbsolute(rel) ? rel : path.join(assetDir, rel)) : null;
    out.overrides[slot] = abs && (await pathExists(abs)) ? abs : null;
  }
  out.mapping = normalizeMapping(ov.mapping);
  return out;
});

ipcMain.handle('overlays:hasCustomAlbedo', async (_e, { collectionDir, assetName }) => {
  const { assetDir } = await overlayPaths(collectionDir, assetName);
  // any custom map (alb / nrm / mga) means the pack must be re-baked from it
  const ov = await readTextureOverrides(assetDir);
  for (const slot of ['alb', 'nrm', 'mga']) {
    const rel = ov[slot];
    if (rel && (await pathExists(path.isAbsolute(rel) ? rel : path.join(assetDir, rel)))) return true;
  }
  return false;
});

ipcMain.handle('overlays:writePack', async (_e, { collectionDir, assetName, slot, bytes }) => {
  if (!['alb', 'nrm', 'mga'].includes(slot)) throw new Error('bad slot');
  const { packDir, packName } = await overlayPaths(collectionDir, assetName);
  const dest = path.join(packDir, `${packName}_${slot}.tga`);
  await fsp.writeFile(dest, Buffer.from(bytes));
  return { ok: true, path: dest };
});

/** Merge in-app MGA stats (after the gloss remap) into the pack manifest.json. */
ipcMain.handle('overlays:writeMgaStats', async (_e, { collectionDir, assetName, stats }) => {
  const { packDir } = await overlayPaths(collectionDir, assetName);
  const f = path.join(packDir, 'manifest.json');
  if (!(await pathExists(f))) return { ok: false };
  let m = {};
  try { m = await readJson(f); } catch { m = {}; }
  const s = stats && typeof stats === 'object' ? stats : {};
  m.mga_check = { ...(m.mga_check || {}), ...s, blender_gloss_mean: m.mga_check?.blender_gloss_mean ?? m.mga_check?.gloss_mean ?? null };
  m.mga_check.note = s.mga_check || 'gloss remapped dry-rock';
  delete m.mga_check.mga_check;
  m.gloss_mean = s.gloss_mean;
  m.gloss_max = s.gloss_max;
  m.mga_check_note = m.mga_check.note;
  await writeJson(f, m);
  return { ok: true, path: f };
});

// --- Export-time texture downscale (exported pack copies only; sources never touched) ---
const texDownscale = require('./texDownscale.cjs');
const EXPORT_OPTIONS = 'export_options.json'; // library/{asset}/export_options.json -> { downscale: { enabled, size } }
ipcMain.handle('asset:getExportOptions', async (_e, { collectionDir, assetName }) => {
  const f = path.join(safeJoin(collectionDir, 'library', String(assetName)), EXPORT_OPTIONS);
  if (!(await pathExists(f))) return null;
  try { return await readJson(f); } catch { return null; }
});
ipcMain.handle('asset:setExportOptions', async (_e, { collectionDir, assetName, options }) => {
  const dir = safeJoin(collectionDir, 'library', String(assetName));
  if (!(await pathExists(dir))) return { ok: false, error: 'asset not found' };
  const ds = options && options.downscale ? options.downscale : {};
  const size = [512, 1024, 2048].includes(Number(ds.size)) ? Number(ds.size) : 1024;
  await writeJson(path.join(dir, EXPORT_OPTIONS), { downscale: { enabled: Boolean(ds.enabled), size } });
  return { ok: true };
});
/** Resize the TGA/PNG maps inside an export pack. Pack = {collectionDir}/exports/{name} (rocks) or an explicit packDir under an exports/ folder (trees). */
ipcMain.handle('export:downscalePack', async (_e, { collectionDir, assetName, packDir, size }) => {
  let dir = packDir;
  if (!dir && collectionDir && assetName) dir = (await overlayPaths(collectionDir, assetName)).packDir;
  if (!dir || !(await pathExists(dir))) return { ok: false, error: 'export pack not found' };
  const norm = path.resolve(dir);
  if (!/[\\/]exports[\\/][^\\/]+$/i.test(norm) || /PNW mod/i.test(norm)) return { ok: false, error: `refusing to resize outside an exports pack: ${norm}` };
  try {
    const files = await texDownscale.downscalePack(norm, size);
    return { ok: true, files };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** Put the clean Blender maps back (overlays off in export). */
ipcMain.handle('overlays:restore', async (_e, { collectionDir, assetName }) => {
  const { packDir, assetDir } = await overlayPaths(collectionDir, assetName);
  const origDir = path.join(assetDir, CLEAN_MAPS_DIR);
  if (!(await pathExists(origDir))) return { ok: true, restored: 0 };
  let n = 0;
  for (const f of await fsp.readdir(origDir)) {
    await fsp.copyFile(path.join(origDir, f), path.join(packDir, f));
    n += 1;
  }
  await fsp.rm(origDir, { recursive: true, force: true });
  return { ok: true, restored: n };
});

// â€”â€”â€” Trees: Modder's Tree_Exporter/export_tree.py (see electron/treeExport.cjs) â€”â€”â€”
const treeExport = require('./treeExport.cjs');
const shadeBake = require('./shadeBake.cjs');
const TREE_SHADE_CACHE = () => path.join(app.getPath('userData'), 'tree-shade-cache');
/** Non-PNG albedo sources for the shade bake (TGA via the existing decoder, JPG via nativeImage) -> RGBA. */
async function decodeForShade(p) {
  let w, h, bgra;
  if (/\.tga$/i.test(p)) ({ w, h, bgra } = decodeTgaBGRA(await fsp.readFile(p)));
  else {
    const { nativeImage } = require('electron');
    const img = nativeImage.createFromPath(p);
    if (img.isEmpty()) throw new Error(`cannot read ${p}`);
    ({ width: w, height: h } = img.getSize());
    bgra = img.toBitmap();
  }
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = bgra[i + 2];
    rgba[i + 1] = bgra[i + 1];
    rgba[i + 2] = bgra[i];
    rgba[i + 3] = bgra[i + 3];
  }
  return { w, h, rgba };
}
/** Swap bark/branch/leaf albedos for shaded bakes (cached); originals are never written. */
let lastPreviewBaked = null;
/** Keep only the latest Preview's bakes + those referenced by exported library trees (library/<asset>/export.json). */
async function pruneShadeCache(collectionDir) {
  const cache = TREE_SHADE_CACHE();
  const keep = new Set();
  const add = (p) => p && keep.add(path.resolve(String(p)).toLowerCase());
  if (lastPreviewBaked) for (const k of ['bark_texture', 'branch_texture', 'leaf_texture']) add(lastPreviewBaked[k]);
  if (collectionDir) {
    const lib = path.join(collectionDir, 'library');
    let dirs = [];
    try { dirs = await fsp.readdir(lib, { withFileTypes: true }); } catch { /* no library */ }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      if (!(await pathExists(path.join(lib, d.name, 'export.json')))) continue;
      try {
        for (const p of await shadeBake.bakedPathsFor(await readJson(path.join(lib, d.name, 'params.json')), cache)) add(p);
      } catch { /* not a tree / unreadable */ }
    }
  }
  return shadeBake.pruneCache(cache, keep);
}
ipcMain.handle('treeShade:cacheInfo', async () => shadeBake.cacheSize(TREE_SHADE_CACHE()));
ipcMain.handle('treeShade:clear', async () => {
  lastPreviewBaked = null;
  await shadeBake.pruneCache(TREE_SHADE_CACHE(), new Set());
  return shadeBake.cacheSize(TREE_SHADE_CACHE());
});
async function withShadeBakes(params, log) {
  return shadeBake.bakeTreeParams(params, TREE_SHADE_CACHE(), decodeForShade, log);
}
const TREE_PREVIEW_ROOT = path.join(os.tmpdir(), 'rock-studio-tree-preview');
/** Clear the preview temp folder but never last_failed/ (kept failed runs). */
async function clearPreviewRoot() {
  const ents = await fsp.readdir(TREE_PREVIEW_ROOT).catch(() => []);
  for (const n of ents) if (n !== 'last_failed') await fsp.rm(path.join(TREE_PREVIEW_ROOT, n), { recursive: true, force: true }).catch(() => undefined);
}
let treePreviewChild = null;
let treePreviewCancelled = false;
function treeRoot(p) {
  const asked = (p && String(p).trim()) || cachedPath('treeExporterRoot');
  return treeExport.resolveTreeRoot(migrateDevPaths.remapMovedDevPath(asked));
}

ipcMain.handle('tree:info', async (_e, opts = {}) => treeExport.treeInfo(treeRoot(opts && opts.scriptRoot)));

/** Export library/{asset}/params.json â†’ exports/{Prefix}_{NN} (or the asset's existing name when updating). */
const treeExportFlow = require('./treeExportFlow.cjs');
const texturePlaceholders = require('./texturePlaceholders.cjs');
const TREE_PLACEHOLDER_DIR = () => path.join(app.getPath('userData'), 'texture-placeholders');
const failedRuns = require('./failedRuns.cjs');
/** 0.1.69: failed-run retention (config.failedRunsKeep, default 3, 0 = never auto-prune). */
async function syncFailedRunsKeep() {
  const cfg = await readUserConfig();
  return treeExport.setFailedRunsKeep(cfg.failedRunsKeep === undefined ? failedRuns.DEFAULT_KEEP : cfg.failedRunsKeep);
}
async function noteStagingRoot(root) {
  const cfg = await readUserConfig();
  const list = Array.isArray(cfg.stagingRoots) ? cfg.stagingRoots : [];
  if (list.some((r) => String(r).toLowerCase() === root.toLowerCase())) return;
  await writeUserConfig({ stagingRoots: [...list, root].slice(-100) });
}
async function failedRunRoots() {
  const cfg = await readUserConfig();
  return [treeExport.LAST_FAILED_ROOT, ...(Array.isArray(cfg.stagingRoots) ? cfg.stagingRoots : [])];
}
ipcMain.handle('failedRuns:get', async () => {
  const keep = await syncFailedRunsKeep();
  const roots = await failedRunRoots();
  const folders = [];
  for (const r of roots) {
    const runs = await failedRuns.listRuns(r);
    if (runs.length) folders.push({ root: r, count: runs.length });
  }
  return { ok: true, keep, total: folders.reduce((a, f) => a + f.count, 0), folders };
});
ipcMain.handle('failedRuns:setKeep', async (_e, n) => {
  const keep = failedRuns.normKeep(n);
  await writeUserConfig({ failedRunsKeep: keep });
  treeExport.setFailedRunsKeep(keep);
  return { ok: true, keep };
});
ipcMain.handle('failedRuns:clear', async () => {
  const roots = await failedRunRoots();
  const removed = await failedRuns.clearRuns(roots);
  // forget staging roots that no longer exist
  const cfg = await readUserConfig();
  const still = [];
  for (const r of Array.isArray(cfg.stagingRoots) ? cfg.stagingRoots : []) if (await pathExists(r)) still.push(r);
  await writeUserConfig({ stagingRoots: still });
  return { ok: true, removed: removed.length };
});
let treeExportChild = null;
let treeExportCancelled = false;
/** 0.1.68: flow in treeExportFlow.cjs (preflight before any move; old pack moved aside only after success). */
ipcMain.handle('tree:export', async (_e, opts = {}) => {
  if (treeExportChild) return { ok: false, error: 'A tree export is already running' };
  treeExportCancelled = false;
  await syncFailedRunsKeep().catch(() => undefined);
  try {
    return await treeExportFlow.runTreeExport(opts, {
      failedRunsKeep: () => treeExport.getFailedRunsKeep(),
      noteStagingRoot,
      readJson,
      safeJoin,
      planExportName,
      toPascal,
      missingTextures: treeExport.missingTextures,
      substitutePlaceholders: texturePlaceholders.substitutePlaceholders,
      placeholderDir: TREE_PLACEHOLDER_DIR(),
      withShadeBakes: (p) => withShadeBakes(p),
      exportTree: treeExport.exportTree,
      treeRoot,
      assignExportName,
      pruneShadeCache,
      clearPreviewRoot,
      onChild: (c) => (treeExportChild = c),
      isCancelled: () => treeExportCancelled,
    });
  } finally {
    treeExportChild = null;
  }
});
ipcMain.handle('tree:cancelExport', async () => {
  if (!treeExportChild) return { ok: false };
  treeExportCancelled = true;
  try {
    treeExportChild.kill();
  } catch {
    /* gone */
  }
  return { ok: true };
});

/** 0.1.67 pre-export texture resolve check (every role + bark moss). Read-only. */
ipcMain.handle('tree:checkTextures', async (_e, opts = {}) => {
  try {
    return { ok: true, missing: await treeExport.missingTextures((opts && opts.params) || {}) };
  } catch (err) {
    return { ok: false, missing: [], error: String((err && err.message) || err) };
  }
});

/** Preview: real export into a temp folder; never numbered, exports/ untouched. */
ipcMain.handle('tree:preview', async (e, opts = {}) => {
  const { blenderPath, scriptRoot, params, name, collectionDir, allowMissingTextures = false } = opts;
  if (treePreviewChild) return { ok: false, error: 'A tree preview is already running' };
  const safeName = /^[A-Za-z0-9_-]+$/.test(String(name || '')) ? String(name) : 'TreePreview';
  await clearPreviewRoot();
  await syncFailedRunsKeep().catch(() => undefined);
  treePreviewCancelled = false;
  const t0 = Date.now();
  const send = (line) => {
    try {
      e.sender.send('tree:progress', { line, elapsed: (Date.now() - t0) / 1000 });
    } catch {
      /* window gone */
    }
  };
  let bakedParams;
  // 0.1.68: "Export anyway" substitutes placeholders before the shade bake (no more "Shade bake failed: ENOENT").
  let placeholders = [];
  let srcParams = params;
  if (allowMissingTextures === true) {
    const missing = await treeExport.missingTextures(params || {});
    if (missing.length) ({ params: srcParams, placeholders } = await texturePlaceholders.substitutePlaceholders(params, missing, TREE_PLACEHOLDER_DIR()));
  }
  try {
    bakedParams = await withShadeBakes(srcParams, send);
  } catch (err) {
    return { ok: false, exportOk: false, error: `Shade bake failed: ${err?.message ?? err}` };
  }
  send('Starting Blenderâ€¦');
  const r = await treeExport.exportTree({
    blenderPath,
    scriptRoot: treeRoot(scriptRoot),
    params: bakedParams,
    paramsPath: path.join(TREE_PREVIEW_ROOT, 'params.json'),
    outRoot: path.join(TREE_PREVIEW_ROOT, 'out'),
    name: safeName,
    onChild: (c) => (treePreviewChild = c),
    onLine: send,
    logKind: 'preview',
    isCancelled: () => treePreviewCancelled,
    allowMissingTextures: allowMissingTextures === true,
    placeholders,
  });
  treePreviewChild = null;
  lastPreviewBaked = bakedParams;
  await pruneShadeCache(collectionDir).catch(() => undefined);
  if (treePreviewCancelled) {
    await clearPreviewRoot();
    return { ok: false, cancelled: true, error: 'Preview cancelled' };
  }
  return { ...r, elapsed_s: (Date.now() - t0) / 1000 };
});
ipcMain.handle('tree:cancelPreview', async () => {
  if (!treePreviewChild) return { ok: false };
  treePreviewCancelled = true;
  try {
    treePreviewChild.kill();
  } catch {
    /* gone */
  }
  return { ok: true };
});
ipcMain.handle('tree:readManifest', async (_e, packDir) => {
  try {
    const m = await readJson(path.join(packDir, 'manifest.json'));
    const ev = treeExport.evaluateTreeChecks(m, m && m.name);
    return { ok: true, manifest: m, checks: ev.checks, allPass: ev.allPass };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

/** Leaf stem pivots per texture: {Textures}/leaf_pivots.json â†’ { [setId]: [x, y] } (UV 0â€“1, y down). */
async function leafPivotsFile() {
  return path.join(await texturesRoot(), 'leaf_pivots.json');
}
ipcMain.handle('tree:getLeafPivots', async () => {
  try {
    return (await readJson(await leafPivotsFile())) || {};
  } catch {
    return {};
  }
});
ipcMain.handle('tree:setLeafPivot', async (_e, { key, pivot }) => {
  const f = await leafPivotsFile();
  let m = {};
  try {
    m = (await readJson(f)) || {};
  } catch {
    /* new */
  }
  if (!key) return m;
  if (Array.isArray(pivot) && pivot.length === 2) {
    m[String(key)] = pivot.map((v) => Math.max(0, Math.min(1, Number(v) || 0)));
  } else delete m[String(key)];
  await writeJson(f, m);
  return m;
});
app.on('will-quit', () => {
  try {
    for (const n of fs.readdirSync(TREE_PREVIEW_ROOT)) if (n !== 'last_failed') fs.rmSync(path.join(TREE_PREVIEW_ROOT, n), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

// ---------------------------------------------------------------------------
// Foliage > Grass layer (electron/grassBuild.cjs, pure JS port of balsamroot_v1 build.py + make_dds.py)
// ---------------------------------------------------------------------------
const grassBuild = require('./grassBuild.cjs');
let grassWorker = null;
let grassSeq = 0;
const grassPending = new Map();
function grassRun(params) {
  // Off-thread when worker_threads can load the module; inline fallback otherwise (blocks ~1 s).
  if (grassWorker === false) return Promise.resolve(grassInline(params));
  if (!grassWorker) {
    try {
      const { Worker } = require('node:worker_threads');
      grassWorker = new Worker(path.join(__dirname, 'grassWorker.cjs'));
      grassWorker.on('message', (m) => { const p = grassPending.get(m.id); if (p) { grassPending.delete(m.id); p(m); } });
      grassWorker.on('error', () => { grassWorker = false; for (const [id, p] of grassPending) { grassPending.delete(id); p(null); } });
    } catch {
      grassWorker = false;
      return Promise.resolve(grassInline(params));
    }
  }
  const id = ++grassSeq;
  return new Promise((resolve) => {
    grassPending.set(id, (m) => resolve(m || grassInline(params)));
    grassWorker.postMessage({ id, params });
  });
}
function grassInline(params) {
  try {
    const b = grassBuild.build(params);
    return { ok: true, albedo: b.maps.albedo_opacity, translucency: b.maps.translucency, size: b.size, checks: b.checks };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}
let grassLatest = 0;
// Plant picker: the user's copy of the foliage tree (custom entries only) in userData.
const FOLIAGE_TREE_USER = () => path.join(app.getPath('userData'), 'foliage-tree.user.json');
ipcMain.handle('foliageTree:userLoad', async () => {
  if (!(await pathExists(FOLIAGE_TREE_USER()))) return null;
  try { const j = await readJson(FOLIAGE_TREE_USER()); return j && Array.isArray(j.entries) ? j : null; } catch { return null; }
});
ipcMain.handle('foliageTree:userSave', async (_e, t) => {
  const entries = (Array.isArray(t?.entries) ? t.entries : []).slice(0, 500)
    .map((x) => ({ category: String(x?.category || '').slice(0, 40), level: String(x?.level || '').slice(0, 40), label: String(x?.label || '').trim().slice(0, 80), prompt: String(x?.prompt || '').trim().slice(0, 300) }))
    .filter((x) => x.category && x.level && x.label);
  await writeJson(FOLIAGE_TREE_USER(), { version: 1, entries });
  return { ok: true };
});
ipcMain.handle('grass:presets', async () => { const pack = await packNow(); grassBuild.setExtraPresets(pack.grassPresets || {}); return { presets: grassBuild.allPresets(), kinds: grassBuild.KIND_DEFAULTS }; });
/** Preview build: atlas RGBA (for the viewport) + checks. Superseded requests resolve { stale: true }. */
ipcMain.handle('grass:build', async (_e, params) => {
  const mine = ++grassLatest;
  const r = await grassRun(params);
  if (mine !== grassLatest) return { ok: false, stale: true };
  return r;
});
async function grassExportNames(collectionDir) {
  const ents = await fsp.readdir(path.join(collectionDir, 'exports'), { withFileTypes: true }).catch(() => []);
  return ents.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
}
// ---- Slot overwrite (read-only on the PNW mod; the pack is written under the collection's exports/) ----
const GRASS_SLOT_CAP = 27;
// Mod roots come from the loaded content pack and Settings. Empty until one is set.
// A TF3 staging_area path stays read-only even before a pack is loaded.
const PNW_MOD_ROOT = '';
const PNW_INSTALLED_MATERIALS = '';
const PNW_INSTALLED_ROOT = '';
const isInside = (child, parent) => { if (!parent) return false; const r = path.relative(path.resolve(parent), path.resolve(child)); return r === '' || (!!r && !r.startsWith('..') && !path.isAbsolute(r)); };
/** Find content/terrain/materials dirs (depth-limited, readdir/stat only) and pick the newest one holding *.grass.lua. */
async function findGrassSlots(modRoot) {
  const pack = await packNow();
  modRoot = modRoot || pack.installedMaterials || pack.modRoot || PNW_INSTALLED_MATERIALS;
  const found = [];
  if (!modRoot) return { ok: false, modRoot: '', error: 'No mod materials folder. Point Settings at a content pack to read existing grass slots.', slots: [], count: 0, cap: GRASS_SLOT_CAP, overCap: false, candidates: [] };
  if (path.basename(modRoot).toLowerCase() === 'materials') {
    // A materials dir given directly (the installed mod): list it, no walk.
    const slots = [];
    for (const m of await fsp.readdir(modRoot, { withFileTypes: true }).catch(() => [])) {
      if (m.isDirectory() && (await pathExists(path.join(modRoot, m.name, `${m.name}.grass.lua`)))) slots.push(m.name);
    }
    if (slots.length) return { ok: true, modRoot, materialsDir: modRoot, slots: slots.sort(), count: slots.length, cap: GRASS_SLOT_CAP, overCap: slots.length > GRASS_SLOT_CAP, candidates: [modRoot] };
    return { ok: false, modRoot, error: `No *.grass.lua slots in ${modRoot}`, slots: [], count: 0, cap: GRASS_SLOT_CAP, overCap: false, candidates: [] };
  }
  async function walk(dir, depth) {
    if (depth > 7) return;
    const ents = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith('.') || /^(backups?|originals.*|node_modules|3D models)$/i.test(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.name.toLowerCase() === 'materials' && path.basename(dir).toLowerCase() === 'terrain' && path.basename(path.dirname(dir)).toLowerCase() === 'content') {
        const slots = [];
        let newest = 0;
        for (const m of await fsp.readdir(p, { withFileTypes: true }).catch(() => [])) {
          if (!m.isDirectory()) continue;
          const lua = path.join(p, m.name, `${m.name}.grass.lua`);
          const st = await fsp.stat(lua).catch(() => null);
          if (st) { slots.push(m.name); newest = Math.max(newest, st.mtimeMs); }
        }
        const dst = await fsp.stat(p).catch(() => null);
        if (slots.length) found.push({ dir: p, slots: slots.sort(), mtime: Math.max(newest, dst ? dst.mtimeMs : 0) });
      } else await walk(p, depth + 1);
    }
  }
  await walk(modRoot, 0);
  found.sort((a, b) => b.mtime - a.mtime);
  const best = found[0];
  return best
    ? { ok: true, modRoot, materialsDir: best.dir, slots: best.slots, count: best.slots.length, cap: GRASS_SLOT_CAP, overCap: best.slots.length > GRASS_SLOT_CAP, candidates: found.map((f) => f.dir) }
    : { ok: false, modRoot, error: `No content/terrain/materials with *.grass.lua under ${modRoot}`, slots: [], count: 0, cap: GRASS_SLOT_CAP, overCap: false, candidates: [] };
}
/** All four texture paths in a .grass.lua must be relative, inside the slot folder, and point to files that exist. */
async function validateGrassLua(luaPath) {
  const text = await fsp.readFile(luaPath, 'utf8');
  const dir = path.dirname(luaPath), keys = ['colorTexture', 'metalGlossAoTexture', 'normalTexture', 'translucencyTexture'];
  const items = [];
  for (const k of keys) {
    const m = text.match(new RegExp(`\\b${k}\\s*=\\s*"([^"]*)"`));
    const rel = m ? m[1] : null;
    let problem = null;
    if (!rel) problem = 'missing';
    else if (rel.startsWith('::') || path.isAbsolute(rel) || /(^|[\\/])\.\.([\\/]|$)/.test(rel)) problem = 'cross-folder link';
    else if (!isInside(path.join(dir, rel), dir)) problem = 'outside the slot folder';
    else if (!(await pathExists(path.join(dir, rel)))) problem = 'file not in pack';
    items.push({ key: k, path: rel, ok: !problem, problem });
  }
  return { ok: items.every((i) => i.ok), items };
}
ipcMain.handle('grass:listSlots', async (_e, opts = {}) => findGrassSlots(opts.modRoot || ''));
/**
 * Export a replacement for ONE existing slot as an install pack:
 *   exports/<slot>_pack/content/terrain/materials/<slot>/<slot>.grass.lua + tex/<slot>_*.{dds,tga} + INSTALL.txt
 * The slot must already exist in the mod (never a new grass type; 27-slot cap respected). Nothing is written inside the
 * PNW mod. A re-export moves the previous pack to exports/.overwritten/ first (never deleted).
 */
/**
 * Generated foliage card (texture generator, after Alpha cleanup) -> the same 4 grass maps the procedural build makes,
 * at 512x512: albedo_opacity BC3 (alpha), normal BC5, translucency + metal_gloss_ao BC1. Lua comes from the grass params.
 */
async function buildCardMaps(card, params) {
  const N = 512;
  const raw = await fsp.readFile(String(card.rgba || ''));
  if (raw.length !== N * N * 4) throw new Error(`Foliage card must be ${N}x${N} RGBA (got ${raw.length} bytes)`);
  const albedo = new Uint8Array(raw);
  const P = grassBuild.normParams(params || {});
  const h = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) h[i] = ((albedo[i * 4] * 0.2126 + albedo[i * 4 + 1] * 0.7152 + albedo[i * 4 + 2] * 0.0722) / 255) * (albedo[i * 4 + 3] / 255);
  const k = Number(card.normalStrength) > 0 ? Number(card.normalStrength) : 3;
  const normal = new Uint8Array(N * N * 4), transl = new Uint8Array(N * N * 4), mga = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const gx = (h[y * N + Math.min(N - 1, x + 1)] - h[y * N + Math.max(0, x - 1)]) * k;
    const gy = (h[Math.min(N - 1, y + 1) * N + x] - h[Math.max(0, y - 1) * N + x]) * k;
    const L = Math.hypot(gx, gy, 1);
    normal[i * 4] = Math.trunc(((-gx / L) * 0.5 + 0.5) * 255); normal[i * 4 + 1] = Math.trunc(((gy / L) * 0.5 + 0.5) * 255);
    normal[i * 4 + 2] = Math.trunc(((1 / L) * 0.5 + 0.5) * 255); normal[i * 4 + 3] = 255;
    const a = albedo[i * 4 + 3] / 255;
    const t = Math.trunc(Math.min(255, (albedo[i * 4 + 1] * 0.8 + 40) * a));
    transl[i * 4] = transl[i * 4 + 1] = transl[i * 4 + 2] = t; transl[i * 4 + 3] = 255;
    mga[i * 4] = 0; mga[i * 4 + 1] = Math.trunc((0.18 + 0.05 * h[i]) * 255); mga[i * 4 + 2] = Math.trunc((0.55 + 0.45 * h[i]) * 255); mga[i * 4 + 3] = 255;
  }
  const maps = { albedo_opacity: albedo, translucency: transl, normal, metal_gloss_ao: mga };
  // TF3 orientation for the game files (roots on the file's top edge, normal green inverted), same as the procedural build.
  const gameMaps = grassBuild.tf3Orient(maps, N);
  const dds = {}, verify = [];
  for (const [name, fmt] of grassBuild.JOBS) {
    const { buf, levels } = grassBuild.encodeDds(gameMaps[name], N, fmt, name === 'normal');
    dds[name] = buf;
    verify.push(grassBuild.verifyDds(name, fmt, buf, levels));
  }
  const checks = { source: 'texgen card', tf3: { flipped: true, normalGreenInverted: true, ...grassBuild.tf3RootCheck(gameMaps.albedo_opacity, N) }, dds: { ok: verify.every((v) => v.endOk && v.fullChain && v.mips === 10), files: verify.map((v) => ({ name: v.name, fmt: v.fmt, mips: v.mips, fullChain: v.fullChain, bytes: v.bytes, endOk: v.endOk })), lines: verify.map(grassBuild.verifyLine) } };
  return { params: P, size: N, maps, gameMaps, dds, checks };
}
ipcMain.handle('grass:exportSlot', async (_e, { collectionDir: rawDir, slot, overwrite = false, params, card } = {}) => {
  const collectionDir = fixLegacyPath(rawDir);
  try {
    if (!collectionDir) return { ok: false, error: 'Pick a collection first' };
    await packNow();
    const slotPrefix = (_contentPack && _contentPack.exportPrefix) || 'tl_';
    if (!grassSlot.validGrassSlot(slot, slotPrefix)) return { ok: false, error: grassSlot.invalidGrassSlotMessage(slot, slotPrefix) };
    const info = await findGrassSlots();
    if (!info.slots.includes(slot)) return { ok: false, error: `${slot} is not an existing grass slot in ${info.materialsDir ?? PNW_MOD_ROOT}. Slot export never adds a grass type.` };
    if (card) {
      // validate the generated card before an overwrite moves the old pack aside
      const st = await fsp.stat(String(card.rgba || '')).catch(() => null);
      if (!st || st.size !== 512 * 512 * 4) return { ok: false, error: `Foliage card must be 512x512 RGBA: ${card.rgba}` };
    }
    const outRoot = path.join(collectionDir, 'exports');
    const packName = `${slot}_pack`;
    const pack = path.join(outRoot, packName);
    if (appPaths.isProtectedWrite(pack, [PNW_MOD_ROOT, PNW_INSTALLED_ROOT, ...guardRoots()])) return { ok: false, error: `Refusing to write inside the game or a configured mod folder: ${pack}` };
    if (await pathExists(pack)) {
      if (!overwrite) return { ok: false, error: `${packName} already exists in exports. Nothing was exported.` };
      const bakDir = path.join(outRoot, '.overwritten');
      await ensureDir(bakDir);
      await fsp.rename(pack, path.join(bakDir, `${packName}_${new Date().toISOString().replace(/[:.]/g, '-')}`));
    }
    const target = path.join(pack, 'content', 'terrain', 'materials', slot);
    // card: a generated foliage card (texture generator); default (no card) is the unchanged procedural build
    const b = card ? await buildCardMaps(card, params) : grassBuild.build(params);
    const texDir = path.join(target, 'tex');
    await ensureDir(texDir);
    const files = [];
    for (const [k] of grassBuild.JOBS) {
      const base = path.join(texDir, `${slot}_${k}`);
      await fsp.writeFile(base + '.dds', b.dds[k]);
      await fsp.writeFile(base + '.tga', grassBuild.encodeTga((b.gameMaps || b.maps)[k], b.size, k === 'albedo_opacity' ? 32 : 24)); // TGA matches the DDS (TF3 orientation)
      files.push(base + '.dds', base + '.tga');
    }
    const lua = path.join(target, `${slot}.grass.lua`);
    await fsp.writeFile(lua, grassBuild.grassLua(b.params, slot, { slot: true }));
    files.push(lua);
    await fsp.writeFile(path.join(pack, 'dds_verify.txt'), b.checks.dds.lines.join('\n') + '\n');
    await writeJson(path.join(pack, 'grass_params.json'), { slot, ...b.params, effectiveDensity: grassBuild.effectiveDensity(b.params) });
    const luaCheck = await validateGrassLua(lua);
    await fsp.writeFile(
      path.join(pack, 'INSTALL.txt'),
      [
        `Grass slot replacement: ${slot} (${b.params.label})`,
        `Copy content/terrain/materials/${slot}/ over the same folder in the mod (back up the old one first).`,
        `Replaces an existing slot only: no new grass type, no .tmat or cross-folder edits. Slots in mod: ${info.count}/${info.cap}.`,
        `Source materials dir (read only): ${info.materialsDir}`,
        `Lua texture check: ${luaCheck.ok ? 'all 4 paths exist in this pack' : luaCheck.items.filter((i) => !i.ok).map((i) => `${i.key}: ${i.problem}`).join('; ')}`,
        '',
      ].join('\n'),
    );
    if (!luaCheck.ok) return { ok: false, error: `Lua texture check failed: ${luaCheck.items.filter((i) => !i.ok).map((i) => `${i.key} ${i.problem}`).join(', ')}`, dir: pack, lua, files, checks: b.checks, luaCheck };
    return { ok: true, dir: pack, lua, files, checks: b.checks, luaCheck };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
});
// Biome collections store references only; no game or texture files are changed.
require('./biomes.cjs').register(ipcMain, { texturesRoot, scanTextures, isInside, PNW_MOD_ROOT, PNW_INSTALLED_ROOT, dialog });

// Texture generator (electron/texgen.cjs; Python sidecar in texgen/). Writes only to the collection exports or Documents.
require('./texgen.cjs').register(ipcMain, { app, PNW_MOD_ROOT, PNW_INSTALLED_ROOT, PNW_INSTALLED_MATERIALS, isInside, fixLegacyPath, ensureDir, pathExists, writeJson, guardRoots, libraryRoot: () => cachedLibraryRoot });
// Foliage > Bush / plant (0.1.11): salmonberry + fireweed via tree_exporter/export_bush.py (export_tree.py untouched).
require('./deadwood.cjs').register(ipcMain);
// Scan pack (0.1.65): read-only pre-upload check of a TF3 mod folder. Writes only userData\scan-pack-history.json.
require('./scanPackIpc.cjs').register(ipcMain, { app });
require('./bushExport.cjs').register(ipcMain, { safeJoin, fixLegacyPath });
ipcMain.handle('grass:listExports', async (_e, { collectionDir }) => (collectionDir ? grassExportNames(fixLegacyPath(collectionDir)) : []));
/**
 * Export exports/<name>/: <name>.grass.lua + tex/<name>_{albedo_opacity,normal,translucency,metal_gloss_ao}.{dds,tga}
 * + grass_params.json. Same layout as content/terrain/materials/<name>/ in the mod. A confirmed overwrite MOVES the
 * old folder to exports/.overwritten/<name>_<ts> first (same rule as Rocks/Trees).
 */
ipcMain.handle('grass:export', async (_e, { collectionDir: rawDir, name, overwrite = false, params } = {}) => {
  const collectionDir = fixLegacyPath(rawDir);
  try {
    if (!collectionDir) return { ok: false, error: 'Pick a collection first' };
    if (!/^[A-Za-z0-9_-]+$/.test(String(name || ''))) return { ok: false, error: `Invalid export name: ${name}` };
    const outRoot = path.join(collectionDir, 'exports');
    const target = path.join(outRoot, name);
    if (await pathExists(target)) {
      if (!overwrite) return { ok: false, error: `${name} already exists in exports. Nothing was exported.` };
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const bakDir = path.join(outRoot, '.overwritten');
      await ensureDir(bakDir);
      await fsp.rename(target, path.join(bakDir, `${name}_${ts}`));
    }
    const b = grassBuild.build(params);
    const texDir = path.join(target, 'tex');
    await ensureDir(texDir);
    const files = [];
    for (const [slot] of grassBuild.JOBS) {
      const base = path.join(texDir, `${name}_${slot}`);
      await fsp.writeFile(base + '.dds', b.dds[slot]);
      await fsp.writeFile(base + '.tga', grassBuild.encodeTga((b.gameMaps || b.maps)[slot], b.size, slot === 'albedo_opacity' ? 32 : 24)); // TGA matches the DDS (TF3 orientation)
      files.push(base + '.dds', base + '.tga');
    }
    const lua = path.join(target, `${name}.grass.lua`);
    await fsp.writeFile(lua, grassBuild.grassLua(b.params, name));
    files.push(lua);
    await fsp.writeFile(path.join(target, 'dds_verify.txt'), b.checks.dds.lines.join('\n') + '\n');
    await writeJson(path.join(target, 'grass_params.json'), b.params);
    return { ok: true, dir: target, lua, files, checks: b.checks };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
});
