'use strict';
/**
 * Optional path remap and legacy library discovery.
 *
 * No Electron imports, so main.cjs and a plain `node` test can both use this.
 *
 * A remap runs only when config.pathRemap (or TIMBERLINE_PATH_REMAP_FROM / _TO
 * and TIMBERLINE_PATH_REMAP_FOLDERS) names a from-root, a to-root, and the
 * folder names to move. A path is rewritten only when it sits under one of
 * those folders, the destination exists, and the old path is missing or is a
 * stub directory. With no remap configured, every path is left as saved.
 *
 * Library root: when config.json has no libraryRoot, an existing library at
 * <home>/Rock Projects is kept and written back. A library.json that lists
 * no projects, and a folder with no project directories, is not a library.
 * A fresh install then uses Documents/Timberline Studio. Extra candidates
 * come from config.legacyLibraryCandidates or TIMBERLINE_LEGACY_LIBRARIES.
 * A machine with none of those gets Documents/Timberline Studio, and that
 * default is not written until the user picks a library.
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

let activeRemap = { fromRoot: '', toRoot: '', folders: [] };

function configurePathRemap(spec) {
  if (!spec || !String(spec.from || '').trim() || !String(spec.to || '').trim()) {
    activeRemap = { fromRoot: '', toRoot: '', folders: [] };
    return currentPathRemap();
  }
  const folders = (Array.isArray(spec.folders) ? spec.folders : [])
    .map((folder) => String(folder || '').trim())
    .filter(Boolean);
  activeRemap = {
    fromRoot: String(spec.from).trim().replace(/\//g, '\\').replace(/\\+$/, ''),
    toRoot: String(spec.to).trim().replace(/\//g, '\\').replace(/\\+$/, ''),
    folders,
  };
  return currentPathRemap();
}

function currentPathRemap() {
  return {
    from: activeRemap.fromRoot,
    to: activeRemap.toRoot,
    folders: activeRemap.folders.slice(),
  };
}

/** Build a remap spec from config and the environment. Null when it is not opted in. */
function remapFromSources(cfg, env = process.env) {
  const block = cfg && cfg.pathRemap && typeof cfg.pathRemap === 'object' ? cfg.pathRemap : {};
  const from = String(block.from || env.TIMBERLINE_PATH_REMAP_FROM || '').trim();
  const to = String(block.to || env.TIMBERLINE_PATH_REMAP_TO || '').trim();
  let folders = Array.isArray(block.folders) ? block.folders : [];
  if (!folders.length && env.TIMBERLINE_PATH_REMAP_FOLDERS) {
    folders = String(env.TIMBERLINE_PATH_REMAP_FOLDERS).split('|');
  }
  folders = folders.map((folder) => String(folder || '').trim()).filter(Boolean);
  if (!from || !to || !folders.length) return null;
  return { from, to, folders };
}

function defaultIo() {
  return {
    exists(p) {
      try {
        fs.accessSync(p);
        return true;
      } catch {
        return false;
      }
    },
    isDir(p) {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    listDir(p) {
      try {
        return fs.readdirSync(p);
      } catch {
        return [];
      }
    },
    readFile(p) {
      return fs.readFileSync(p, 'utf8');
    },
  };
}

function normalizeSlashes(p) {
  return String(p).replace(/\//g, '\\');
}

/** Return { folder, tail } if p is under the configured from-root and a listed folder. */
function matchMoved(p) {
  const fromRoot = activeRemap.fromRoot;
  if (!fromRoot || !activeRemap.toRoot || !activeRemap.folders.length) return null;
  const norm = normalizeSlashes(p);
  const prefix = fromRoot + '\\';
  if (norm.length < prefix.length) return null;
  if (norm.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) return null;
  const rel = norm.slice(prefix.length);
  for (const folder of activeRemap.folders) {
    if (rel.toLowerCase() === folder.toLowerCase()) return { folder, tail: '' };
    const folderPrefix = folder + '\\';
    if (
      rel.length > folderPrefix.length &&
      rel.slice(0, folderPrefix.length).toLowerCase() === folderPrefix.toLowerCase()
    ) {
      return { folder, tail: rel.slice(folder.length) };
    }
  }
  return null;
}

function proposedNewPath(p) {
  const m = matchMoved(p);
  if (!m) return null;
  return activeRemap.toRoot + '\\' + m.folder + m.tail;
}

const IGNORE_STUB_NAMES = new Set(['library.json', 'desktop.ini', 'thumbs.db', 'textures']);

function topLevelDirs(dir, io) {
  if (!io.isDir(dir)) return [];
  const names = [];
  for (const name of io.listDir(dir)) {
    if (IGNORE_STUB_NAMES.has(name.toLowerCase())) continue;
    const full = path.join(dir, name);
    if (io.isDir(full)) names.push(name.toLowerCase());
  }
  return names;
}

/**
 * True when oldDir is a post-move stub of newDir: the destination has
 * real project folders and the source has none (ignoring Textures).
 * A leftover library that still has any project folder is left alone.
 */
function isMovedFolderStub(oldDir, newDir, io) {
  if (!io.isDir(oldDir) || !io.isDir(newDir)) return false;
  const oldDirs = topLevelDirs(oldDir, io);
  const newDirs = topLevelDirs(newDir, io);
  return oldDirs.length === 0 && newDirs.length > 0;
}

function remapMovedDevPath(p, io = defaultIo()) {
  if (typeof p !== 'string') return p;
  const trimmed = p.trim();
  if (!trimmed) return p;
  const proposed = proposedNewPath(trimmed);
  if (!proposed) return p;
  if (!io.exists(proposed)) return p;
  if (!io.exists(trimmed)) return proposed;
  if (isMovedFolderStub(trimmed, proposed, io)) return proposed;
  return p;
}

function remapDeep(value, io = defaultIo(), changes = null) {
  if (typeof value === 'string') {
    const next = remapMovedDevPath(value, io);
    if (changes && next !== value) changes.push({ from: value, to: next });
    return next;
  }
  if (Array.isArray(value)) {
    return value.map((v) => remapDeep(v, io, changes));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      out[key] = remapDeep(value[key], io, changes);
    }
    return out;
  }
  return value;
}

function safeBackupName(filePath) {
  return String(filePath)
    .replace(/^[A-Za-z]:\\/, '')
    .replace(/[\\/]+/g, '__');
}

async function migrateJsonFile(filePath, { io = defaultIo(), backupDir } = {}) {
  if (!io.exists(filePath)) return null;
  let raw;
  try {
    raw = await fsp.readFile(filePath, 'utf8');
  } catch (err) {
    return { filePath, ok: false, error: err.message };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    return { filePath, ok: false, error: 'invalid json: ' + err.message };
  }
  const changes = [];
  const next = remapDeep(data, io, changes);
  if (changes.length === 0) return { filePath, ok: true, changed: false, changes };
  if (backupDir) {
    await fsp.mkdir(backupDir, { recursive: true });
    const dest = path.join(backupDir, safeBackupName(filePath));
    await fsp.writeFile(dest, raw, 'utf8');
  }
  const text = JSON.stringify(next, null, 2);
  await fsp.writeFile(filePath, text, 'utf8');
  return { filePath, ok: true, changed: true, changes };
}

async function migrateSavedDevPaths({
  userData,
  defaultLibraryRoot = '',
  io = defaultIo(),
  backupDir,
} = {}) {
  const filesChanged = [];
  const reports = [];

  const configPath = userData ? path.join(userData, 'config.json') : null;
  if (configPath) {
    const r = await migrateJsonFile(configPath, { io, backupDir });
    if (r) {
      reports.push(r);
      if (r.changed) filesChanged.push(r.filePath);
    }
  }

  let libraryRoot = defaultLibraryRoot;
  if (configPath && io.exists(configPath)) {
    try {
      const cfg = JSON.parse(await fsp.readFile(configPath, 'utf8'));
      if (cfg && cfg.libraryRoot && String(cfg.libraryRoot).trim()) {
        libraryRoot = String(cfg.libraryRoot).trim();
      }
    } catch {
      /* keep default */
    }
  }
  libraryRoot = remapMovedDevPath(libraryRoot, io);

  const libraryCandidates = [];
  if (defaultLibraryRoot) libraryCandidates.push(path.join(defaultLibraryRoot, 'library.json'));
  if (libraryRoot) libraryCandidates.push(path.join(libraryRoot, 'library.json'));
  const seen = new Set();
  for (const libPath of libraryCandidates) {
    const key = path.resolve(libPath).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const r = await migrateJsonFile(libPath, { io, backupDir });
    if (r) {
      reports.push(r);
      if (r.changed) filesChanged.push(r.filePath);
    }
  }

  if (libraryRoot && io.isDir(libraryRoot)) {
    for (const name of io.listDir(libraryRoot)) {
      const projectPath = path.join(libraryRoot, name, 'project.json');
      if (!io.exists(projectPath)) continue;
      const r = await migrateJsonFile(projectPath, { io, backupDir });
      if (r) {
        reports.push(r);
        if (r.changed) filesChanged.push(r.filePath);
      }
    }
  }

  // Library params.json texture paths that still use a configured from-root.
  try {
    const lib = await migrateLibraryParams({ libraryRoot, io, backupDir: backupDir && path.join(backupDir, 'library-params') });
    for (const c of lib.changed) filesChanged.push(c.filePath);
    reports.push({ libraryParams: { scanned: lib.scanned, changed: lib.changed.length, unresolved: lib.unresolved, differs: lib.differs, errors: lib.errors } });
  } catch (err) {
    reports.push({ libraryParams: { error: err.message } });
  }

  return { libraryRoot, filesChanged, reports };
}

/** Join a child onto dir, keeping Windows separators when dir is a Windows path (tests run on either OS). */
function joinUnder(dir, name) {
  const s = String(dir);
  if (s.includes('\\')) return s.replace(/[\\/]+$/, '') + '\\' + name;
  return path.join(s, name);
}

/**
 * Implicit library locations from before config.libraryRoot was required.
 * The built-in candidate is <home>/Rock Projects. Extra folders come from
 * the caller, config.legacyLibraryCandidates, or TIMBERLINE_LEGACY_LIBRARIES
 * (separated by |). Nothing here names a particular machine.
 */
function legacyLibraryCandidates({ home, extra } = {}) {
  const homeDir = home || os.homedir();
  const fromEnv = String(process.env.TIMBERLINE_LEGACY_LIBRARIES || '')
    .split('|')
    .map((item) => item.trim())
    .filter(Boolean);
  const list = [joinUnder(homeDir, 'Rock Projects'), ...(extra || []), ...fromEnv];
  const seen = new Set();
  const out = [];
  for (const candidate of list) {
    const key = String(candidate).replace(/\//g, '\\').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
  }
  return out;
}

function readLibraryText(dir, io) {
  const file = joinUnder(dir, 'library.json');
  if (!io.exists(file)) return '';
  const read = typeof io.readFile === 'function' ? io.readFile.bind(io) : (p) => fs.readFileSync(p, 'utf8');
  try {
    return String(read(file) ?? '');
  } catch {
    return '';
  }
}

function namedProject(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    const id = value.id || value.name || value.projectId;
    return id ? String(id).trim() : '';
  }
  return '';
}

/** True when library.json names at least one project. An empty list is not a library. */
function libraryJsonHasProjects(dir, io) {
  const text = readLibraryText(dir, io);
  if (!text.trim()) return false;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return false;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const ids = [];
  const projects = data.projects;
  if (Array.isArray(projects)) {
    for (const item of projects) {
      const name = namedProject(item);
      if (name) ids.push(name);
    }
  } else if (projects && typeof projects === 'object') {
    for (const key of Object.keys(projects)) {
      if (String(key).trim()) ids.push(String(key).trim());
    }
  }
  if (Array.isArray(data.recentProjectIds)) {
    for (const item of data.recentProjectIds) {
      const name = namedProject(item);
      if (name) ids.push(name);
    }
  }
  return ids.length > 0;
}

function hasProjectFolder(dir, io) {
  if (!dir || !io.isDir(dir)) return false;
  let names = [];
  try {
    names = io.listDir(dir) || [];
  } catch {
    names = [];
  }
  for (const name of names) {
    if (!name || name === '.' || name === '..') continue;
    if (io.exists(joinUnder(joinUnder(dir, name), 'project.json'))) return true;
  }
  return false;
}

/**
 * A real library, not an empty directory left behind by ensureDir.
 * An empty library.json is not a library unless a child folder contains
 * project.json. A library.json that names a project is a library even
 * when that folder is missing. Otherwise a fresh profile stays on
 * Documents/Timberline Studio.
 */
function isExistingLibrary(dir, io = defaultIo()) {
  if (!dir || !io.isDir(dir)) return false;
  if (hasProjectFolder(dir, io)) return true;
  return libraryJsonHasProjects(dir, io);
}

function freshLibraryRoot(documentsDir) {
  if (!documentsDir) return 'Timberline Studio';
  return joinUnder(documentsDir, 'Timberline Studio');
}

/**
 * Pick the library root for this machine.
 * A saved libraryRoot is returned as-is (after the dev-path remap) and is not replaced.
 * An unset root adopts the first legacy library that already exists.
 * Otherwise the public default is Documents/Timberline Studio, and nothing is written.
 */
function resolveLibraryRootChoice({
  saved,
  documentsDir,
  home,
  io = defaultIo(),
  legacyCandidates,
} = {}) {
  const trimmed = saved && String(saved).trim();
  if (trimmed) {
    return { root: remapMovedDevPath(trimmed, io), source: 'saved', persist: false };
  }
  const candidates = legacyCandidates || legacyLibraryCandidates({ home });
  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const remapped = remapMovedDevPath(String(candidate), io);
    const options = remapped && remapped !== candidate ? [remapped, String(candidate)] : [String(candidate)];
    for (const dir of options) {
      const key = dir.replace(/\//g, '\\').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (isExistingLibrary(dir, io)) return { root: dir, source: 'legacy', persist: true };
    }
  }
  return { root: freshLibraryRoot(documentsDir), source: 'fresh', persist: false };
}

async function readConfigObject(configPath) {
  try {
    const parsed = JSON.parse(await fsp.readFile(configPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    /* missing or invalid config stays empty */
  }
  return null;
}

/**
 * Run the saved-path migration against the library this install should open,
 * and record a discovered legacy root on config.libraryRoot.
 * A saved libraryRoot is not replaced. A fresh install is not given one.
 */
async function adoptLibraryRoot({
  userData,
  documentsDir,
  home,
  io = defaultIo(),
  backupDir,
  legacyCandidates,
  pathRemap,
  extraLibraries,
} = {}) {
  const configPath = userData ? path.join(userData, 'config.json') : null;
  let cfg = {};
  if (configPath && io.exists(configPath)) {
    cfg = (await readConfigObject(configPath)) || {};
  }
  const spec = pathRemap || remapFromSources(cfg);
  configurePathRemap(spec);
  const saved = cfg.libraryRoot && String(cfg.libraryRoot).trim();
  const extras = [
    ...(Array.isArray(extraLibraries) ? extraLibraries : []),
    ...(Array.isArray(cfg.legacyLibraryCandidates) ? cfg.legacyLibraryCandidates.map(String) : []),
  ];
  const choice = resolveLibraryRootChoice({
    saved,
    documentsDir,
    home,
    io,
    legacyCandidates: legacyCandidates || legacyLibraryCandidates({ home, extra: extras }),
  });
  const report = await migrateSavedDevPaths({
    userData,
    defaultLibraryRoot: choice.root,
    io,
    backupDir,
  });

  let libraryRoot = report.libraryRoot || choice.root;
  let persisted = false;
  if (choice.persist && configPath) {
    const next = (io.exists(configPath) && (await readConfigObject(configPath))) || {};
    const already = next.libraryRoot && String(next.libraryRoot).trim();
    if (!already) {
      next.libraryRoot = libraryRoot;
      await fsp.mkdir(path.dirname(configPath), { recursive: true });
      await fsp.writeFile(configPath, JSON.stringify(next, null, 2), 'utf8');
      persisted = true;
    } else {
      libraryRoot = already;
    }
  } else if (configPath && io.exists(configPath)) {
    const next = await readConfigObject(configPath);
    const already = next && next.libraryRoot && String(next.libraryRoot).trim();
    if (already) libraryRoot = already;
  }

  return {
    libraryRoot,
    persisted,
    source: choice.source,
    filesChanged: report.filesChanged,
    reports: report.reports,
  };
}

/** Path-valued keys in a tree/bush library params.json (any role: albedo, normal, MGA, moss overlay folder ...). */
const LIBRARY_PATH_KEY = /(_texture(_nrm|_mga)?|_tex|_path|_file|_dir)$/i;

function sha256File(p) {
  const h = require('node:crypto').createHash('sha256');
  h.update(fs.readFileSync(p));
  return h.digest('hex');
}

/** Real-disk helpers used by the "same files" check (kept separate so memIo tests can stub them). */
function defaultContentIo() {
  const memo = new Map();
  return {
    isFile(p) {
      try {
        return fs.statSync(p).isFile();
      } catch {
        return false;
      }
    },
    isDir(p) {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    listDir(p) {
      try {
        return fs.readdirSync(p);
      } catch {
        return [];
      }
    },
    hash(p) {
      const k = path.resolve(p).toLowerCase();
      if (memo.has(k)) return memo.get(k);
      let h = null;
      try {
        h = sha256File(p);
      } catch {
        h = null;
      }
      memo.set(k, h);
      return h;
    },
  };
}

/**
 * True when every file under oldPath also exists under newPath with the same SHA-256 (newPath may have more).
 * Used when the old copy still exists: the path is only remapped if the destination has the same files.
 */
function sameContent(oldPath, newPath, cio = defaultContentIo()) {
  if (cio.isFile(oldPath)) return cio.isFile(newPath) && cio.hash(oldPath) !== null && cio.hash(oldPath) === cio.hash(newPath);
  if (!cio.isDir(oldPath) || !cio.isDir(newPath)) return false;
  for (const n of cio.listDir(oldPath)) {
    if (!sameContent(path.join(oldPath, n), path.join(newPath, n), cio)) return false;
  }
  return true;
}

/** Every library/<asset>/params.json under a library root (<root>/<project>/<category>/<collection>/library/<asset>). */
function listLibraryParams(libraryRoot, io = defaultIo()) {
  const out = [];
  if (!libraryRoot || !io.isDir(libraryRoot)) return out;
  for (const proj of io.listDir(libraryRoot)) {
    const pDir = path.join(libraryRoot, proj);
    if (!io.isDir(pDir)) continue;
    for (const cat of io.listDir(pDir)) {
      const cDir = path.join(pDir, cat);
      if (!io.isDir(cDir)) continue;
      for (const col of io.listDir(cDir)) {
        const lib = path.join(cDir, col, 'library');
        if (!io.isDir(lib)) continue;
        for (const asset of io.listDir(lib)) {
          const f = path.join(lib, asset, 'params.json');
          if (io.exists(f)) out.push(f);
        }
      }
    }
  }
  return out;
}

/**
 * Remap one path value. Returns { to, why } (to === v when kept) or { unresolved } / { differs }.
 *  - old missing, destination exists            -> remap ('moved')
 *  - old exists, destination has the same files -> remap ('same files at destination')
 *  - old exists, destination differs           -> kept, reported
 *  - neither exists                             -> kept, reported unresolved
 */
function remapLibraryPath(v, io, cio) {
  const t = v.trim();
  if (!matchMoved(t)) return { to: v };
  const proposed = proposedNewPath(t);
  const oldOk = io.exists(t);
  const newOk = io.exists(proposed);
  if (!newOk) return oldOk ? { to: v } : { to: v, unresolved: proposed };
  if (!oldOk) return { to: proposed, why: 'moved' };
  if (isMovedFolderStub(t, proposed, io)) return { to: proposed, why: 'stub' };
  if (sameContent(t, proposed, cio)) return { to: proposed, why: 'same files at destination' };
  return { to: v, differs: proposed };
}

/**
 * Remap library params.json paths that still point at a configured from-root.
 * Walks nested blocks too (bark_moss.texture_dir, ui.bark_moss.texture_dir).
 * Each changed file is copied to backupDir first. Paths that don't resolve, or
 * whose old copy still exists with different files, are reported and left alone.
 * dryRun: report only. No remap is configured until configurePathRemap runs.
 */
async function migrateLibraryParams({ libraryRoot, io = defaultIo(), contentIo = defaultContentIo(), backupDir, dryRun = false } = {}) {
  const files = listLibraryParams(libraryRoot, io);
  const changed = [];
  const unresolved = [];
  const differs = [];
  const errors = [];
  for (const filePath of files) {
    let raw;
    let data;
    try {
      raw = await fsp.readFile(filePath, 'utf8');
      data = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch (err) {
      errors.push({ filePath, error: err.message });
      continue;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    const changes = [];
    const walk = (obj, trail) => {
      if (Array.isArray(obj)) return obj.map((x, i) => walk(x, `${trail}[${i}]`));
      if (!obj || typeof obj !== 'object') return obj;
      const out = {};
      for (const [k, v] of Object.entries(obj)) {
        const key = trail ? `${trail}.${k}` : k;
        if (typeof v === 'string' && LIBRARY_PATH_KEY.test(k)) {
          const r = remapLibraryPath(v, io, contentIo);
          if (r.unresolved) unresolved.push({ filePath, key, path: v, tried: r.unresolved });
          if (r.differs) differs.push({ filePath, key, path: v, other: r.differs });
          if (r.to !== v) changes.push({ key, from: v, to: r.to, why: r.why });
          out[k] = r.to;
        } else out[k] = v && typeof v === 'object' ? walk(v, key) : v;
      }
      return out;
    };
    const next = walk(data, '');
    if (!changes.length) continue;
    changed.push({ filePath, changes });
    if (dryRun) continue;
    if (backupDir) {
      const dest = path.join(backupDir, safeBackupName(filePath));
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.writeFile(dest, raw, 'utf8');
    }
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    let text = JSON.stringify(next, null, 2);
    if (eol === '\r\n') text = text.replace(/\n/g, '\r\n');
    if (/\r?\n$/.test(raw)) text += eol;
    await fsp.writeFile(filePath, text, 'utf8');
  }
  return { libraryRoot, scanned: files.length, changed, unresolved, differs, errors, dryRun };
}

module.exports = {
  configurePathRemap,
  currentPathRemap,
  remapFromSources,
  matchMoved,
  proposedNewPath,
  isMovedFolderStub,
  remapMovedDevPath,
  remapDeep,
  migrateJsonFile,
  migrateSavedDevPaths,
  legacyLibraryCandidates,
  isExistingLibrary,
  resolveLibraryRootChoice,
  adoptLibraryRoot,
  listLibraryParams,
  migrateLibraryParams,
  sameContent,
  remapLibraryPath,
};