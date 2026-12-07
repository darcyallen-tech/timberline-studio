#!/usr/bin/env node
/**
 * Restore the Pacific Northwest content pack on Darcy's machine.
 *
 *   node scripts/restore-pnw-pack.mjs
 *
 * Writes a gitignored packs/pnw/ folder. Does not move a mod or a project
 * library. Optional paths come from the environment (no machine defaults):
 *   TIMBERLINE_PNW_TEXTURES, TIMBERLINE_PNW_MOD, TIMBERLINE_PNW_ROCK,
 *   TIMBERLINE_PNW_BACKUP, TIMBERLINE_TF3_STAGING, TIMBERLINE_TF3_MATERIALS
 * Reference photos that used to ship in this repo are checked out of
 * 931b3a3 (0.1.102) into the pack. Settings are updated only by setting
 * contentPackDir when the Rock Studio config.json already exists.
 * libraryRoot and project files are left alone. An existing pack.json keeps
 * path keys that are not supplied by the environment this time.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = '931b3a3c2e9e84d31831d7ffab4aada6bb91bae8';
const packDir = path.join(root, 'packs', 'pnw');
const candidates = {
  treeTextures: process.env.TIMBERLINE_PNW_TEXTURES || '',
  modRoot: process.env.TIMBERLINE_PNW_MOD || '',
  rockProof: process.env.TIMBERLINE_PNW_ROCK || '',
  backupDir: process.env.TIMBERLINE_PNW_BACKUP || '',
  installedRoot: process.env.TIMBERLINE_TF3_STAGING || '',
  installedMaterials: process.env.TIMBERLINE_TF3_MATERIALS || '',
};
const klein = [
  'texgen/klein/refs/ref_fir.jpg',
  'texgen/klein/refs/ref_fir_crop.png',
  'texgen/klein/refs/ref_cedar.jpg',
  'texgen/klein/refs/ref_cedar_crop.png',
  'texgen/klein/refs/ref_fern.jpg',
  'texgen/klein/refs/ref_fern_crop.png',
  'texgen/klein/refs/ref_bark.jpg',
  'texgen/klein/refs/ref_bark_crop.png',
  'texgen/klein/refs/ref_rock.jpg',
  'texgen/klein/refs/ref_rock_crop.png',
];

function exists(p) {
  try { return fs.existsSync(p); } catch { return false; }
}
function gitShow(spec) {
  return execFileSync('git', ['show', `${SOURCE}:${spec}`], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
}
function checkoutFile(spec, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, gitShow(spec));
}
function checkoutDir(spec, dest) {
  const list = execFileSync('git', ['ls-tree', '-r', '--name-only', SOURCE, spec], { cwd: root, encoding: 'utf8' });
  for (const rel of list.split('\n').filter(Boolean)) {
    const out = path.join(dest, path.relative(spec, rel));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, gitShow(rel));
  }
}

fs.mkdirSync(packDir, { recursive: true });
const grassSrc = path.join(root, 'scripts', 'pnw-pack-grass.json');
fs.copyFileSync(grassSrc, path.join(packDir, 'grass.json'));
const tablesSrc = path.join(root, 'scripts', 'pnw-pack-tables');
const tablesDest = path.join(packDir, 'tables');
fs.cpSync(tablesSrc, tablesDest, { recursive: true });
fs.copyFileSync(path.join(root, 'scripts', 'pnw-pack-prompts.json'), path.join(packDir, 'prompts.json'));
fs.cpSync(path.join(root, 'scripts', 'pnw-pack-foliage'), path.join(packDir, 'foliage'), { recursive: true });
fs.copyFileSync(path.join(root, 'scripts', 'pnw-pack-foliage-tree.json'), path.join(packDir, 'foliage-tree.json'));

const bushDest = path.join(packDir, 'bush_refs');
if (!exists(path.join(bushDest, 'salmonberry_canes_grey.jpg'))) {
  checkoutDir('texgen/bush_refs', bushDest);
}
const kleinDest = path.join(packDir, 'klein_refs');
fs.mkdirSync(kleinDest, { recursive: true });
for (const rel of klein) {
  const dest = path.join(kleinDest, path.basename(rel));
  if (!exists(dest)) checkoutFile(rel, dest);
}

const present = {};
const missing = [];
for (const [key, value] of Object.entries(candidates)) {
  if (!value) {
    missing.push(`${key}: not set (see the environment variables in the script header)`);
    continue;
  }
  if (exists(value)) present[key] = value;
  else missing.push(`${key}: ${value}`);
}
let previous = {};
const packJsonPath = path.join(packDir, 'pack.json');
if (exists(packJsonPath)) {
  try { previous = JSON.parse(fs.readFileSync(packJsonPath, 'utf8')); } catch { previous = {}; }
}
const pack = {
  ...previous,
  id: 'pnw',
  name: previous.name || 'Pacific Northwest',
  exportPrefix: 'pnw_',
  textureIdPrefix: 'pnw',
  projectName: previous.projectName || 'PNW Flora',
  collectionName: previous.collectionName || 'coastal volcanic',
  styleSuffix: previous.styleSuffix || 'Pacific Northwest British Columbia temperate rainforest look, photorealistic',
  bushRefs: 'bush_refs',
  kleinRefs: 'klein_refs',
  grassFile: 'grass.json',
  tablesDir: 'tables',
  promptsFile: 'prompts.json',
  foliageDir: 'foliage',
  foliageTreeFile: 'foliage-tree.json',
  ...present,
};
fs.writeFileSync(packJsonPath, JSON.stringify(pack, null, 2));

const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const configPath = path.join(appData, 'Rock Studio', 'config.json');
let settings = 'no config.json found; set the pack folder in Settings → Paths → Content pack';
if (exists(configPath)) {
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const libraryRoot = cfg.libraryRoot;
  cfg.contentPackDir = packDir;
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2));
  settings = `set contentPackDir in ${configPath} (libraryRoot left as ${libraryRoot || 'unset'})`;
}

console.log(`PNW pack written to ${packDir}`);
console.log(settings);
if (missing.length) {
  console.log('These paths were not written into pack.json:');
  for (const line of missing) console.log('  ' + line);
}
console.log('Existing projects, the texture library and saved settings other than contentPackDir were not moved.');
