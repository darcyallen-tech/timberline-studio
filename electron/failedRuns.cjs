'use strict';
/**
 * 0.1.69 failed / rolled-back run folders the app keeps for inspection:
 *   - last_failed/<name>_<stamp>/           (treeExport.keepFailedRun: failed exports and previews)
 *   - <collection>/exports/.staging/<name>_<ts>/   (overwrite runs that failed a check or could not be put in place)
 * Every such folder gets a marker file when the app creates it. Auto-prune and "Clear failed runs" only ever
 * touch folders that carry the marker, so nothing the app didn't create itself is removed.
 * keep = number of newest marked runs kept per folder; 0 = never auto-prune (manual "Clear failed runs" only).
 */
const fsp = require('node:fs/promises');
const path = require('node:path');

const MARKER = '.timberline_run.json';
const DEFAULT_KEEP = 3;

function normKeep(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_KEEP;
}

async function writeMarker(dir, info = {}) {
  await fsp.mkdir(dir, { recursive: true });
  const body = { app: 'Timberline Studio', created: new Date().toISOString(), ...info };
  await fsp.writeFile(path.join(dir, MARKER), JSON.stringify(body, null, 2), 'utf8');
  return body;
}

/** Marked run folders directly under root, newest first. */
async function listRuns(root) {
  const out = [];
  for (const e of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    const dir = path.join(root, e.name);
    let m = null;
    try {
      m = JSON.parse(await fsp.readFile(path.join(dir, MARKER), 'utf8'));
    } catch {
      m = null;
    }
    if (!m || m.app !== 'Timberline Studio') continue;
    const t = Date.parse(m.created) || (await fsp.stat(dir)).mtimeMs;
    out.push({ dir, name: e.name, created: t, kind: m.kind || null });
  }
  out.sort((a, b) => b.created - a.created || (a.name < b.name ? 1 : -1));
  return out;
}

async function removeRun(dir) {
  // re-check the marker right before removing
  try {
    const m = JSON.parse(await fsp.readFile(path.join(dir, MARKER), 'utf8'));
    if (!m || m.app !== 'Timberline Studio') return false;
  } catch {
    return false;
  }
  await fsp.rm(dir, { recursive: true, force: true });
  return true;
}

/** Keep the newest `keep` marked runs under root; keep 0 = never auto-prune. Returns removed folder paths. */
async function pruneRuns(root, keep) {
  const k = normKeep(keep);
  if (k === 0) return [];
  const removed = [];
  for (const r of (await listRuns(root)).slice(k)) if (await removeRun(r.dir).catch(() => false)) removed.push(r.dir);
  await fsp.rmdir(root).catch(() => undefined); // only when empty
  return removed;
}

/** "Clear failed runs": every marked run under each root. */
async function clearRuns(roots) {
  const removed = [];
  for (const root of roots) {
    for (const r of await listRuns(root)) if (await removeRun(r.dir).catch(() => false)) removed.push(r.dir);
    await fsp.rmdir(root).catch(() => undefined);
  }
  return removed;
}

module.exports = { MARKER, DEFAULT_KEEP, normKeep, writeMarker, listRuns, pruneRuns, clearRuns, removeRun };
