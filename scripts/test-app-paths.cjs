'use strict';
/* Path config: no personal roots, detection only when a folder exists.
   node scripts/test-app-paths.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const appPaths = require('../electron/appPaths.cjs');

let n = 0;
const ok = (v, m) => { assert.equal(Boolean(v), true, m); n++; };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-paths-'));
const blender = path.join(root, 'Blender Foundation', 'Blender 5.2', 'blender.exe');
const comfy = path.join(root, 'ComfyUI', 'models');
const game = path.join(root, 'Steam', 'steamapps', 'common', 'Transport Fever 3');
const py = path.join(root, 'texgen', '.venv', 'bin', 'python');
fs.mkdirSync(path.dirname(blender), { recursive: true });
fs.writeFileSync(blender, '');
fs.mkdirSync(comfy, { recursive: true });
fs.mkdirSync(path.join(game, 'mods'), { recursive: true });
fs.mkdirSync(path.dirname(py), { recursive: true });
fs.writeFileSync(py, '');
fs.writeFileSync(path.join(root, 'Steam', 'steamapps', 'libraryfolders.vdf'), `"path" "${root.replace(/\\/g, '\\\\')}\\Steam"\n`);

const empty = appPaths.resolveAppPaths({
  config: {},
  env: {},
  home: path.join(root, 'home'),
  appRoot: path.join(root, 'missing-app'),
  userData: path.join(root, 'user'),
  documentsDir: path.join(root, 'docs'),
  platform: 'linux',
  drives: [],
});
const by = (rows, key) => rows.find((row) => row.key === key);
ok(by(empty, 'blenderPath').value === '' && by(empty, 'blenderPath').source === 'empty', 'missing Blender stays empty');
ok(by(empty, 'comfyModelsDir').value === '', 'missing ComfyUI stays empty');
ok(by(empty, 'tf3GameDir').value === '', 'missing TF3 stays empty');
ok(by(empty, 'pythonPath').value === '', 'missing Python stays empty');
ok(by(empty, 'modelsDir').source === 'suggested' && by(empty, 'modelsDir').value.endsWith(`${path.sep}models`), 'weights folder is only a suggestion');
ok(by(empty, 'modelsDir').exists === false, 'the suggested weights folder is not created');
ok(!fs.existsSync(by(empty, 'modelsDir').value), 'resolving paths does not create the weights folder');
ok(by(empty, 'libraryRoot').source === 'suggested' && by(empty, 'libraryRoot').value.endsWith(`${path.sep}Timberline Studio`), 'fresh library suggestion is Documents/Timberline Studio');

const found = appPaths.resolveAppPaths({
  config: {},
  env: { TIMBERLINE_BLENDER: blender, TIMBERLINE_PYTHON: py, TIMBERLINE_TF3_GAME: game },
  home: path.join(root, 'home'),
  appRoot: root,
  userData: path.join(root, 'user'),
  documentsDir: path.join(root, 'docs'),
  platform: 'linux',
  drives: [],
});
ok(by(found, 'blenderPath').value === blender && by(found, 'blenderPath').exists, 'env Blender is used when the file exists');
ok(by(found, 'pythonPath').value === py && by(found, 'pythonPath').source === 'env', 'env Python wins');
ok(by(found, 'tf3GameDir').value === game, 'env TF3 game folder is used when it exists');
ok(by(found, 'tf3ModDir').value === path.join(game, 'mods'), 'mods folder under the game is detected');
ok(by(found, 'treeExporterRoot').value === '' || by(found, 'treeExporterRoot').exists, 'tree exporter is empty or a real folder');

const pinned = appPaths.resolveAppPaths({
  config: { blenderPath: path.join(root, 'missing-blender.exe'), comfyModelsDir: comfy, modelsDir: path.join(root, 'weights') },
  env: { TIMBERLINE_BLENDER: blender },
  platform: 'linux',
  drives: [],
});
ok(by(pinned, 'blenderPath').value.endsWith('missing-blender.exe') && by(pinned, 'blenderPath').source === 'config' && by(pinned, 'blenderPath').exists === false, 'a saved path wins and is reported missing');
ok(by(pinned, 'comfyModelsDir').value === comfy && by(pinned, 'comfyModelsDir').exists, 'saved ComfyUI models folder is kept');
ok(by(pinned, 'modelsDir').source === 'config' && by(pinned, 'modelsDir').exists === false, 'a saved weights folder is not required to exist yet');

const fakeIo = {
  isDir(p) { return String(p).replace(/\//g, '\\').toLowerCase() === 'e:\\comfyui\\models'; },
  exists(p) { return this.isDir(p); },
  listDir() { return []; },
  readText() { return ''; },
};
const detected = appPaths.detectComfyModels({ io: fakeIo, platform: 'win32', home: 'C:\\Nobody', env: {}, drives: ['E:\\'] });
ok(detected.replace(/\//g, '\\').toLowerCase() === 'e:\\comfyui\\models', 'ComfyUI/models is detected only on a listed drive');
ok(appPaths.detectBlender({ env: {}, platform: 'linux' }) === '', 'Linux does not invent a Program Files Blender path');
ok(appPaths.isProtectedWrite(path.join(root, 'staging_area', 'mod'), []), 'a staging_area path is protected');
ok(!appPaths.isProtectedWrite(path.join(root, 'exports', 'rock'), [comfy]), 'an export outside configured roots is allowed');
ok(appPaths.isProtectedWrite(path.join(comfy, 'loras', 'x'), [comfy]), 'a write inside a configured models folder can be protected when that root is passed');

const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.cjs'), 'utf8');
ok(!mainSrc.includes('Rock Projects'), 'startup does not hard-code a Rock Projects path');
const banned = new RegExp(
  ['Users', '[\\\\/]+Darcy|F:', '[\\\\/]+Dev|D:', '[\\\\/]+ComfyUI|', '1610379', '291'].join(''),
);
ok(!banned.test(mainSrc), 'startup has no personal path');
ok(mainSrc.includes('export_rock.py was not found'), 'a missing rock script still explains itself');
ok(!mainSrc.includes('does not include export_rock.py'), 'rock export is not described as absent from the app');

const resources = path.join(root, 'resources');
fs.mkdirSync(path.join(resources, 'tree_exporter'), { recursive: true });
fs.writeFileSync(path.join(resources, 'tree_exporter', 'export_tree.py'), 'VERSION = "tree_exporter v2.9.6"\n');
const userPy = path.join(root, 'user', 'texgen-venv', 'Scripts', 'python.exe');
fs.mkdirSync(path.dirname(userPy), { recursive: true });
fs.writeFileSync(userPy, '');
const devPy = path.join(root, 'dev', 'texgen', '.venv', 'Scripts', 'python.exe');
fs.mkdirSync(path.dirname(devPy), { recursive: true });
fs.writeFileSync(devPy, '');
const packaged = appPaths.resolveAppPaths({
  config: {},
  env: {},
  appRoot: resources,
  resourcesPath: resources,
  userData: path.join(root, 'user'),
  platform: 'win32',
  drives: [],
});
fs.mkdirSync(path.join(resources, 'rock_exporter'), { recursive: true });
fs.writeFileSync(path.join(resources, 'rock_exporter', 'export_rock.py'), '# rock\n');
const packagedRock = appPaths.resolveAppPaths({
  config: {},
  env: {},
  appRoot: path.join(root, 'missing-app'),
  resourcesPath: resources,
  userData: path.join(root, 'user'),
  platform: 'win32',
  drives: [],
});
ok(by(packaged, 'treeExporterRoot').value === path.join(resources, 'tree_exporter') && by(packaged, 'treeExporterRoot').source === 'detected', 'a packaged tree exporter is the resources copy');
ok(by(packagedRock, 'exportScriptPath').value === path.join(resources, 'rock_exporter') && by(packagedRock, 'exportScriptPath').source === 'detected', 'a packaged rock exporter is the resources copy');
ok(by(packaged, 'pythonPath').value === userPy && by(packaged, 'pythonPath').source === 'detected', 'the app-data venv is found before a source venv');
const kept = appPaths.resolveAppPaths({
  config: {
    treeExporterRoot: path.join(root, 'own-exporter'),
    pythonPath: path.join(root, 'own-python.exe'),
    contentPackDir: path.join(root, 'packs', 'pnw'),
    libraryRoot: path.join(root, 'library'),
  },
  env: {},
  appRoot: resources,
  resourcesPath: resources,
  userData: path.join(root, 'user'),
  platform: 'win32',
  drives: [],
});
ok(by(kept, 'treeExporterRoot').value === path.join(root, 'own-exporter') && by(kept, 'treeExporterRoot').source === 'config', 'a saved tree exporter wins over the shipped copy');
const keptRock = appPaths.resolveAppPaths({
  config: { exportScriptPath: path.join(root, 'own-rock') },
  env: { TIMBERLINE_ROCK_EXPORT: path.join(resources, 'rock_exporter') },
  appRoot: resources,
  resourcesPath: resources,
  platform: 'win32',
  drives: [],
});
ok(by(keptRock, 'exportScriptPath').value === path.join(root, 'own-rock') && by(keptRock, 'exportScriptPath').source === 'config', 'a saved rock exporter wins over the shipped copy');
const noRockIo = {
  exists() { return false; },
  isDir() { return false; },
  listDir() { return []; },
  readText() { return ''; },
};
const noRock = appPaths.resolveAppPaths({
  config: {},
  env: {},
  io: noRockIo,
  appRoot: path.join(root, 'missing-app'),
  resourcesPath: path.join(root, 'no-resources'),
  platform: 'linux',
  drives: [],
});
ok(by(noRock, 'exportScriptPath').value === '' && by(noRock, 'exportScriptPath').source === 'empty', 'a missing rock exporter stays empty');
ok(by(kept, 'pythonPath').value === path.join(root, 'own-python.exe') && by(kept, 'pythonPath').source === 'config', 'a saved Python path wins over the app-data venv');
ok(by(kept, 'contentPackDir').source === 'config' && by(kept, 'libraryRoot').source === 'config', 'saved library and content pack stay put');

function walk(dir, hits) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === '.grok' || name === '.cursor') continue;
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walk(full, hits);
    else if (name === 'PUBLISHING.md') {
      // The release checklist names the strings it scans for.
    } else if (/\.(cjs|mjs|js|ts|tsx|py|json|md|txt)$/i.test(name)) {
      const text = fs.readFileSync(full, 'utf8');
      if (banned.test(text)) hits.push(full);
    }
  }
}
const hits = [];
walk(path.join(__dirname, '..'), hits);
ok(hits.length === 0, `personal paths remain in ${hits.join(', ')}`);

console.log('PASS', n, 'path config checks');
