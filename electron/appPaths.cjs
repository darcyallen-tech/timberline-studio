'use strict';
/**
 * External tool paths for a public install.
 * Nothing here names a person or a private drive. A saved config value wins,
 * then an environment variable, then a folder that actually exists.
 * A missing tool stays blank, with a message for Settings.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bundledTreeExporter, bundledRockExporter } = require('./bundledResources.cjs');

const PATH_KEYS = Object.freeze([
  'libraryRoot',
  'contentPackDir',
  'blenderPath',
  'exportScriptPath',
  'treeExporterRoot',
  'comfyInstallDir',
  'comfyModelsDir',
  'tf3GameDir',
  'tf3ModDir',
  'pythonPath',
  'modelsDir',
]);

const EMPTY_MESSAGES = Object.freeze({
  libraryRoot: 'Choose where projects are stored. A new install uses Documents/Timberline Studio. Nothing is created until you save a library.',
  contentPackDir: 'Optional. Leave this empty for the public defaults (prefix tl_, no regional textures). A folder with pack.json can add textures you already have.',
  blenderPath: 'Blender was not found. Export needs blender.exe (or the blender binary). Install Blender, or browse to it. No install path is assumed.',
  exportScriptPath: 'The rock exporter (export_rock.py) was not found in the app resources. Set the folder if you keep your own copy. A saved folder is used as-is.',
  treeExporterRoot: 'The tree exporter (export_tree.py) was not found in the app resources. Set the folder if you keep your own copy. A saved folder is used as-is.',
  comfyInstallDir: 'ComfyUI was not found. Texture models that reuse a ComfyUI install need this folder. Leave it empty if you do not use ComfyUI.',
  comfyModelsDir: 'No ComfyUI models folder was found. MOSS weights download here when you choose a folder. Nothing is downloaded until you start it.',
  tf3GameDir: 'Transport Fever 3 was not found in Steam. Set the game folder if you want pack checks against the install. The app runs without it.',
  tf3ModDir: 'No TF3 mod folder is set. Point this at a mods or staging folder you own. The app will not write into the game files.',
  pythonPath: 'The texture Python environment was not found. Use Set up Python environment (Python 3.12, a venv in app data, pinned packages) or choose Use existing Python. A saved python.exe is used as-is.',
  modelsDir: 'Choose where downloaded weights are stored. The suggested folder is created only when a download starts. Weights are not included with the app.',
});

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
    readText(p) {
      try {
        return fs.readFileSync(p, 'utf8');
      } catch {
        return '';
      }
    },
  };
}

function exists(io, p) {
  if (!p) return false;
  try {
    return io.exists(p);
  } catch {
    return false;
  }
}

function isDir(io, p) {
  if (!p || typeof io.isDir !== 'function') return false;
  try {
    return io.isDir(p);
  } catch {
    return false;
  }
}

function trim(value) {
  return value == null ? '' : String(value).trim();
}

function pick(io, { configValue, envValue, detected, suggested }) {
  const configured = trim(configValue);
  if (configured) return { value: configured, source: 'config', exists: exists(io, configured) };
  const fromEnv = trim(envValue);
  if (fromEnv) return { value: fromEnv, source: 'env', exists: exists(io, fromEnv) };
  if (detected) return { value: detected, source: 'detected', exists: true };
  if (suggested) return { value: suggested, source: 'suggested', exists: exists(io, suggested) };
  return { value: '', source: 'empty', exists: false };
}

function detectBlender({ io = defaultIo(), platform = process.platform, env = process.env } = {}) {
  for (const key of ['TIMBERLINE_BLENDER', 'BLENDER', 'BLENDER_EXE']) {
    const candidate = trim(env[key]);
    if (candidate && exists(io, candidate)) return candidate;
  }
  if (platform !== 'win32') return '';
  const base = 'C:\\Program Files\\Blender Foundation';
  if (!isDir(io, base)) return '';
  const names = (io.listDir(base) || [])
    .filter((name) => /^Blender /i.test(name))
    .sort()
    .reverse();
  for (const name of names) {
    const exe = `${base}\\${name}\\blender.exe`;
    if (exists(io, exe)) return exe;
  }
  return '';
}

function driveRoots(_platform, drives) {
  // Callers pass drives that are already mounted. Probing every letter from
  // inside this module can stall on an empty card reader.
  return Array.isArray(drives) ? drives : [];
}

function windowsDrives() {
  if (process.platform !== 'win32') return [];
  try {
    const { execFileSync } = require('node:child_process');
    const out = execFileSync('fsutil', ['fsinfo', 'drives'], {
      timeout: 1500,
      windowsHide: true,
      encoding: 'utf8',
    });
    return [...String(out).matchAll(/[A-Z]:\\/gi)].map((match) => match[0]);
  } catch {
    return [];
  }
}

function detectComfyModels({ io = defaultIo(), platform = process.platform, home = os.homedir(), env = process.env, drives } = {}) {
  for (const key of ['TIMBERLINE_COMFY_MODELS', 'TIMBERLINE_MOSS_ROOT']) {
    const candidate = trim(env[key]);
    if (candidate && isDir(io, candidate)) return candidate;
  }
  const homeCandidates = [
    path.join(home, 'ComfyUI', 'models'),
    path.join(home, 'Documents', 'ComfyUI', 'models'),
  ];
  for (const candidate of homeCandidates) {
    if (isDir(io, candidate)) return candidate;
  }
  for (const root of driveRoots(platform, drives)) {
    const candidate = path.win32.join(root, 'ComfyUI', 'models');
    if (isDir(io, candidate)) return candidate;
  }
  return '';
}

function detectComfyInstall({ io = defaultIo(), home = os.homedir(), modelsDir = '', env = process.env } = {}) {
  const fromEnv = trim(env.TIMBERLINE_COMFY_INSTALL);
  if (fromEnv && isDir(io, fromEnv)) return fromEnv;
  if (modelsDir && path.basename(modelsDir).toLowerCase() === 'models') {
    const parent = path.dirname(modelsDir);
    if (isDir(io, parent)) return parent;
  }
  const homeInstall = path.join(home, 'ComfyUI');
  if (isDir(io, homeInstall)) return homeInstall;
  return '';
}

function detectTf3Game({ io = defaultIo(), platform = process.platform, env = process.env } = {}) {
  const fromEnv = trim(env.TIMBERLINE_TF3_GAME);
  if (fromEnv && isDir(io, fromEnv)) return fromEnv;
  if (platform !== 'win32') return '';
  const steam = 'C:\\Program Files (x86)\\Steam';
  const direct = path.win32.join(steam, 'steamapps', 'common', 'Transport Fever 3');
  if (isDir(io, direct)) return direct;
  const vdf = path.win32.join(steam, 'steamapps', 'libraryfolders.vdf');
  if (!exists(io, vdf)) return '';
  const text = io.readText ? io.readText(vdf) : '';
  const libs = [];
  for (const match of String(text).matchAll(/"path"\s+"([^"]+)"/g)) {
    libs.push(match[1].replace(/\\\\/g, '\\'));
  }
  for (const lib of libs) {
    const game = path.win32.join(lib, 'steamapps', 'common', 'Transport Fever 3');
    if (isDir(io, game)) return game;
  }
  return '';
}

function detectTf3Mods({ io = defaultIo(), gameDir = '', env = process.env } = {}) {
  const fromEnv = trim(env.TIMBERLINE_TF3_MODS);
  if (fromEnv && isDir(io, fromEnv)) return fromEnv;
  if (!gameDir) return '';
  const mods = path.join(gameDir, 'mods');
  return isDir(io, mods) ? mods : '';
}

function detectPython({ io = defaultIo(), appRoot = '', userData = '', env = process.env } = {}) {
  const fromEnv = trim(env.TIMBERLINE_PYTHON);
  if (fromEnv && exists(io, fromEnv)) return fromEnv;
  const candidates = [];
  if (userData) {
    candidates.push(path.join(userData, 'texgen-venv', 'Scripts', 'python.exe'));
    candidates.push(path.join(userData, 'texgen-venv', 'bin', 'python'));
  }
  if (appRoot) {
    candidates.push(path.join(appRoot, 'texgen', '.venv', 'Scripts', 'python.exe'));
    candidates.push(path.join(appRoot, 'texgen', '.venv', 'bin', 'python'));
  }
  for (const candidate of candidates) {
    if (exists(io, candidate)) return candidate;
  }
  return '';
}

function detectTreeExporter({ io = defaultIo(), appRoot = '', resourcesPath = '', env = process.env } = {}) {
  const fromEnv = trim(env.TIMBERLINE_TREE_EXPORTER);
  if (fromEnv && exists(io, path.join(fromEnv, 'export_tree.py'))) return fromEnv;
  const bundled = bundledTreeExporter({
    resourcesPath,
    appRoot,
    ioExists: (file) => exists(io, file),
  });
  return bundled || '';
}

function detectRockExporter({ io = defaultIo(), appRoot = '', resourcesPath = '', env = process.env } = {}) {
  const fromEnv = trim(env.TIMBERLINE_ROCK_EXPORT);
  if (fromEnv && exists(io, path.join(fromEnv, 'export_rock.py'))) return fromEnv;
  const bundled = bundledRockExporter({
    resourcesPath,
    appRoot,
    ioExists: (file) => exists(io, file),
  });
  return bundled || '';
}

function suggestModelsDir({ userData, home }) {
  const base = userData || home || '';
  return base ? path.join(base, 'models') : '';
}

/**
 * Resolve every external path. `config` is the user config object.
 * Detected values are returned for display; they are not written back.
 */
function resolveAppPaths({
  config = {},
  env = process.env,
  io = defaultIo(),
  platform = process.platform,
  home = os.homedir(),
  appRoot = '',
  resourcesPath = '',
  userData = '',
  documentsDir = '',
  drives,
} = {}) {
  const cfg = config && typeof config === 'object' ? config : {};
  const blenderDetected = detectBlender({ io, platform, env });
  const comfyModelsDetected = detectComfyModels({ io, platform, home, env, drives });
  const comfyInstallDetected = detectComfyInstall({ io, home, modelsDir: comfyModelsDetected, env });
  const tf3GameDetected = detectTf3Game({ io, platform, env });
  const tf3ModsDetected = detectTf3Mods({ io, gameDir: trim(cfg.tf3GameDir) || tf3GameDetected, env });
  const pythonDetected = detectPython({ io, appRoot, userData, env });
  const treeDetected = detectTreeExporter({ io, appRoot, resourcesPath, env });
  const rockDetected = detectRockExporter({ io, appRoot, resourcesPath, env });
  const modelsSuggested = suggestModelsDir({ userData, home });
  const librarySuggested = documentsDir ? path.join(documentsDir, 'Timberline Studio') : '';

  const specs = [
    ['libraryRoot', { configValue: cfg.libraryRoot, envValue: env.TIMBERLINE_LIBRARY_ROOT, suggested: librarySuggested }],
    ['contentPackDir', { configValue: cfg.contentPackDir, envValue: env.TIMBERLINE_CONTENT_PACK }],
    ['blenderPath', { configValue: cfg.blenderPath, envValue: env.TIMBERLINE_BLENDER || env.BLENDER, detected: blenderDetected }],
    ['exportScriptPath', { configValue: cfg.exportScriptPath, envValue: env.TIMBERLINE_ROCK_EXPORT, detected: rockDetected }],
    ['treeExporterRoot', { configValue: cfg.treeExporterRoot, envValue: env.TIMBERLINE_TREE_EXPORTER, detected: treeDetected }],
    ['comfyInstallDir', { configValue: cfg.comfyInstallDir, envValue: env.TIMBERLINE_COMFY_INSTALL, detected: comfyInstallDetected }],
    ['comfyModelsDir', { configValue: cfg.comfyModelsDir, envValue: env.TIMBERLINE_COMFY_MODELS || env.TIMBERLINE_MOSS_ROOT, detected: comfyModelsDetected }],
    ['tf3GameDir', { configValue: cfg.tf3GameDir, envValue: env.TIMBERLINE_TF3_GAME, detected: tf3GameDetected }],
    ['tf3ModDir', { configValue: cfg.tf3ModDir, envValue: env.TIMBERLINE_TF3_MODS, detected: tf3ModsDetected }],
    ['pythonPath', { configValue: cfg.pythonPath, envValue: env.TIMBERLINE_PYTHON, detected: pythonDetected }],
    ['modelsDir', {
      configValue: cfg.modelsDir,
      envValue: env.TIMBERLINE_MODELS_DIR,
      detected: trim(cfg.modelsDir) || trim(env.TIMBERLINE_MODELS_DIR) ? '' : comfyModelsDetected,
      suggested: modelsSuggested,
    }],
  ];

  return specs.map(([key, choice]) => {
    const resolved = pick(io, choice);
    return {
      key,
      label: labelFor(key),
      value: resolved.value,
      source: resolved.source,
      exists: resolved.exists,
      emptyMessage: EMPTY_MESSAGES[key] || '',
    };
  });
}

function labelFor(key) {
  return {
    libraryRoot: 'Projects library',
    contentPackDir: 'Content pack',
    blenderPath: 'Blender',
    exportScriptPath: 'Rock export scripts',
    treeExporterRoot: 'Tree exporter',
    comfyInstallDir: 'ComfyUI install',
    comfyModelsDir: 'ComfyUI models',
    tf3GameDir: 'Transport Fever 3',
    tf3ModDir: 'TF3 mod folder',
    pythonPath: 'Python',
    modelsDir: 'Downloaded weights',
  }[key] || key;
}

function pathByKey(resolved, key) {
  return (resolved || []).find((row) => row.key === key) || { key, value: '', source: 'empty', exists: false, emptyMessage: EMPTY_MESSAGES[key] || '' };
}

/** True when a write would land inside a configured game/mod folder or a TF3 staging_area. */
function isProtectedWrite(target, roots) {
  if (!target) return false;
  const resolved = path.resolve(String(target));
  for (const root of roots || []) {
    if (!root) continue;
    let parent;
    try {
      parent = path.resolve(String(root));
    } catch {
      continue;
    }
    const rel = path.relative(parent, resolved);
    if (rel === '' || (rel && !rel.startsWith('..') && !path.isAbsolute(rel))) return true;
  }
  return /[\\/]staging_area([\\/]|$)/i.test(resolved);
}

module.exports = {
  PATH_KEYS,
  EMPTY_MESSAGES,
  defaultIo,
  windowsDrives,
  detectBlender,
  detectComfyModels,
  detectComfyInstall,
  detectTf3Game,
  detectTf3Mods,
  detectPython,
  detectTreeExporter,
  detectRockExporter,
  suggestModelsDir,
  resolveAppPaths,
  pathByKey,
  isProtectedWrite,
};
