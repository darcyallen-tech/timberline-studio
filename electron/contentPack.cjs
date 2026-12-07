'use strict';
/**
 * Optional content pack. The public app ships with generic names and no regional
 * textures. A pack folder (Settings → Content pack) can point at textures, grass
 * presets and a mod root the user already has. Nothing here moves those files.
 */
const fs = require('node:fs');
const path = require('node:path');

const GENERIC = {
  id: null,
  name: null,
  dir: null,
  exportPrefix: 'tl_',
  projectName: 'Terrain',
  collectionName: 'Main',
  styleSuffix: 'photorealistic natural environment, temperate North America',
  treeTextures: '',
  modRoot: '',
  installedRoot: '',
  installedMaterials: '',
  rockProof: '',
  bushRefs: '',
  kleinRefs: '',
  backupDir: '',
  textureIdPrefix: 'pack',
  grassPresets: {},
  tablesDir: '',
  prompts: null,
  foliageDir: '',
  foliageTree: null,
  error: null,
};

function sanitizePrefix(p) {
  const s = String(p || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!s) return GENERIC.exportPrefix;
  return s.endsWith('_') ? s : `${s}_`;
}

function abs(dir, p) {
  if (!p) return '';
  const s = String(p);
  return path.isAbsolute(s) ? s : path.join(dir, s);
}

function loadFromDir(dir) {
  if (!dir || !String(dir).trim()) return { ...GENERIC, grassPresets: {} };
  const root = path.resolve(String(dir).trim());
  const manifest = path.join(root, 'pack.json');
  if (!fs.existsSync(manifest)) return { ...GENERIC, dir: root, grassPresets: {}, error: 'pack.json not found' };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  } catch (e) {
    return { ...GENERIC, dir: root, grassPresets: {}, error: e.message || String(e) };
  }
  let grass = raw.grassPresets && typeof raw.grassPresets === 'object' ? { ...raw.grassPresets } : {};
  const grassPath = path.join(root, raw.grassFile || 'grass.json');
  if (fs.existsSync(grassPath)) {
    try {
      const extra = JSON.parse(fs.readFileSync(grassPath, 'utf8'));
      if (extra && typeof extra === 'object') grass = { ...grass, ...extra };
    } catch { /* keep manifest presets */ }
  }
  const id = raw.id || null;
  let prompts = null;
  const promptsPath = abs(root, raw.promptsFile || 'prompts.json');
  if (fs.existsSync(promptsPath)) {
    try { prompts = JSON.parse(fs.readFileSync(promptsPath, 'utf8')); } catch { prompts = null; }
  }
  const foliageDir = abs(root, raw.foliageDir || 'foliage');
  let foliageTree = null;
  const treePath = abs(root, raw.foliageTreeFile || 'foliage-tree.json');
  if (fs.existsSync(treePath)) {
    try { foliageTree = JSON.parse(fs.readFileSync(treePath, 'utf8')); } catch { foliageTree = null; }
  }
  return {
    ...GENERIC,
    id,
    name: raw.name || id,
    dir: root,
    exportPrefix: sanitizePrefix(raw.exportPrefix || (id === 'pnw' ? 'pnw_' : 'tl_')),
    projectName: raw.projectName || GENERIC.projectName,
    collectionName: raw.collectionName || GENERIC.collectionName,
    styleSuffix: raw.styleSuffix || GENERIC.styleSuffix,
    treeTextures: abs(root, raw.treeTextures),
    modRoot: abs(root, raw.modRoot),
    installedRoot: abs(root, raw.installedRoot),
    installedMaterials: abs(root, raw.installedMaterials),
    rockProof: abs(root, raw.rockProof),
    bushRefs: abs(root, raw.bushRefs || 'bush_refs'),
    kleinRefs: abs(root, raw.kleinRefs || 'klein_refs'),
    backupDir: abs(root, raw.backupDir),
    textureIdPrefix: raw.textureIdPrefix || (id === 'pnw' ? 'pnw' : 'pack'),
    grassPresets: grass,
    tablesDir: abs(root, raw.tablesDir || ''),
    prompts,
    foliageDir: fs.existsSync(foliageDir) ? foliageDir : '',
    foliageTree,
    error: null,
  };
}

module.exports = { GENERIC, sanitizePrefix, loadFromDir };
