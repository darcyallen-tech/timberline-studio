'use strict';
/**
 * Folders that ship beside a packaged app (electron-builder extraResources).
 * A saved config path is applied by appPaths before this is consulted.
 * Dev runs keep the copies next to the source tree.
 */
const fs = require('node:fs');
const path = require('node:path');

function markerExists(dir, marker) {
  if (!dir || !marker) return false;
  try {
    return fs.existsSync(path.join(dir, marker));
  } catch {
    return false;
  }
}

/**
 * First directory that contains `marker`. resourcesPath is the packaged
 * extraResources root. appRoot is the source tree in dev.
 */
function bundledDir(name, marker, { resourcesPath = '', appRoot = '', ioExists } = {}) {
  const exists = typeof ioExists === 'function'
    ? (dir) => ioExists(path.join(dir, marker))
    : (dir) => markerExists(dir, marker);
  const candidates = [];
  if (resourcesPath) candidates.push(path.join(resourcesPath, name));
  if (appRoot) candidates.push(path.join(appRoot, name));
  candidates.push(path.join(__dirname, '..', name));
  for (const dir of candidates) {
    if (exists(dir)) return dir;
  }
  return '';
}

function bundledTreeExporter(opts) {
  return bundledDir('tree_exporter', 'export_tree.py', opts);
}

function bundledRockExporter(opts) {
  return bundledDir('rock_exporter', 'export_rock.py', opts);
}

function bundledTexgen(opts) {
  return bundledDir('texgen', 'texgen_service.py', opts);
}

module.exports = { bundledDir, bundledTreeExporter, bundledRockExporter, bundledTexgen };
