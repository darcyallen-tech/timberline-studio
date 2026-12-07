'use strict';
/**
 * IPC for Scan pack. The scan itself is read-only; the only file this writes is the app's own
 * history (userData\scan-pack-history.json), when the user presses "Mark as uploaded".
 */
const path = require('node:path');
const fsp = require('node:fs/promises');
const { Worker } = require('node:worker_threads');
const scan = require('./scanPack.cjs');
const packFix = require('./tf3PackFix.cjs');
const fs = require('node:fs');

// 0.1.66: the TF3 / Model Editor guard lives in tf3PackFix.apply() (shared with the CLI) and fails closed.

function register(ipcMain, { app }) {
  const histPath = () => path.join(app.getPath('userData'), 'scan-pack-history.json');
  const readHist = async () => {
    try {
      return JSON.parse(await fsp.readFile(histPath(), 'utf8'));
    } catch {
      return { uploaded: {}, lastScan: {}, lastFolder: null };
    }
  };
  const writeHist = async (h) => {
    await fsp.mkdir(path.dirname(histPath()), { recursive: true });
    const tmp = histPath() + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(h, null, 2), 'utf8');
    await fsp.rename(tmp, histPath());
  };
  let lastReport = null;

  const runWorker = (folder, history, packs) =>
    new Promise((resolve) => {
      let w;
      try {
        w = new Worker(path.join(__dirname, 'scanPackWorker.cjs'), { workerData: { folder, history, packs } });
      } catch {
        resolve(scan.scanPack(folder, { history, packs }));
        return;
      }
      w.once('message', (m) => resolve(m));
      w.once('error', (err) => resolve({ ok: false, error: String((err && err.message) || err) }));
    });

  ipcMain.handle('scanPack:info', async () => {
    const h = await readHist();
    return { lastFolder: h.lastFolder || null, uploaded: h.uploaded || {}, seeds: scan.SEED_REVISIONS, limitBytes: scan.SIZE_LIMIT_BYTES };
  });

  ipcMain.handle('scanPack:run', async (_e, { folder, packs } = {}) => {
    if (!folder) return { ok: false, error: 'Pick a mod folder first' };
    const h = await readHist();
    const uploaded = h.uploaded || {};
    const lastScan = h.lastScan || {};
    // Compare against the last upload record; fall back to the last scan record.
    const history = { ...Object.fromEntries(Object.entries(lastScan).map(([k, v]) => [k, { ...v, source: 'last scan' }])), ...uploaded };
    const r = await runWorker(folder, history, packs);
    if (r && r.ok) {
      lastReport = r;
      for (const p of r.packs) {
        if (p.loose || p.revision.current == null) continue;
        const prev = lastScan[p.revision.modId];
        // Keep the earliest fingerprint seen at this revision, so later edits without a bump still show.
        if (!prev || prev.revision !== p.revision.current) lastScan[p.revision.modId] = { revision: p.revision.current, fingerprint: p.fingerprint, at: r.scannedAt, folder: p.dir };
      }
      try { await writeHist({ ...h, lastScan, lastFolder: folder }); } catch { /* history is optional */ }
    }
    return r;
  });

  // Fix pack: plan is read-only; apply needs confirm, TF3 + Model Editor closed, and backs up first.
  ipcMain.handle('packFix:plan', async (_e, { folder, fixes } = {}) => {
    if (!folder) return { ok: false, error: 'Pick a mod folder first' };
    try {
      const r = packFix.plan(folder, { fixes });
      delete r._plans;
      return r;
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });
  ipcMain.handle('packFix:apply', async (_e, { folder, fixes, confirm } = {}) => {
    if (!folder) return { ok: false, error: 'Pick a mod folder first' };
    if (confirm !== true) return { ok: false, error: 'Not confirmed' };
    const ge = packFix.guardError();
    if (ge) return { ok: false, error: ge };
    const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
    let root = path.join(app.getPath('userData'), 'backups', 'packfix');
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8'));
      const pack = require('./contentPack.cjs').loadFromDir(cfg.contentPackDir || '');
      if (pack.backupDir && fs.existsSync(pack.backupDir)) root = pack.backupDir;
    } catch { /* generic backup folder */ }
    const backupDir = path.join(root, `tl_packfix_pre_${ts}`);
    try {
      const r = packFix.apply(folder, { fixes, backupDir, confirm: true });
      return { ...r, backupDir };
    } catch (err) {
      return { ok: false, error: `${String((err && err.message) || err)} (backup: ${backupDir})`, backupDir };
    }
  });

  ipcMain.handle('scanPack:markUploaded', async (_e, { modIds } = {}) => {
    if (!lastReport) return { ok: false, error: 'Run a scan first' };
    const h = await readHist();
    h.uploaded = h.uploaded || {};
    const done = [];
    for (const p of lastReport.packs) {
      if (p.loose || p.revision.current == null) continue;
      if (Array.isArray(modIds) && modIds.length && !modIds.includes(p.revision.modId)) continue;
      h.uploaded[p.revision.modId] = { revision: p.revision.current, fingerprint: p.fingerprint, at: new Date().toISOString(), source: 'marked as uploaded' };
      done.push(`${p.revision.modId} r${p.revision.current}`);
    }
    await writeHist(h);
    return { ok: true, recorded: done };
  });
}

module.exports = { register };
