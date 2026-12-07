'use strict';
/**
 * 0.1.68 tree:export flow (was inline in main.cjs; injected deps so it is testable without Electron).
 *
 * Order (nothing in exports/ is moved or written until the run succeeded):
 *   1. name + overwrite rules (an existing pack without overwrite -> refused)
 *   2. texture preflight on the library params: missing and not "Export anyway" -> blocked, nothing touched
 *   3. "Export anyway": missing roles replaced by placeholders (texturePlaceholders.cjs), then the shade bake
 *   4. replacing an existing pack (overwrite, or "Lowercase on export" of a legacy mixed-case pack): Blender writes into
 *      exports/.staging/<name>_<ts>/ ; only when the run is ok (export + every check) is the old pack moved to
 *      exports/.overwritten/<name>_<ts> and the new one moved into place. If that second move fails the old pack is
 *      moved back. Failed / cancelled runs leave the old pack where it was (failed runs are also kept in last_failed).
 *      A run that exported but failed a check stays in the staging folder for inspection (reported as stagedPackDir).
 * 0.1.69: success = exporter ok AND no failed checks AND no error; FBX absolute texture paths are repointed from .staging
 *   to the final folder (like a normal export); a locked old pack is reported as "not moved" and no empty .overwritten
 *   is left; kept staging runs carry a marker and are auto-pruned to the newest failedRunsKeep (0 = never).
 */
const path = require('node:path');
const fsp = require('node:fs/promises');
const failedRuns = require('./failedRuns.cjs');
const fbxPaths = require('./fbxPaths.cjs');

function tsNow(d = new Date()) {
  return d.toISOString().replace(/[:.]/g, '-');
}

function replaceDeep(v, from, to) {
  if (typeof v === 'string') return v.split(from).join(to);
  if (Array.isArray(v)) return v.map((x) => replaceDeep(x, from, to));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = replaceDeep(x, from, to);
    return o;
  }
  return v;
}

/** Point the pack's JSON files (manifest.json pack_dir/fbx/previews, params.json out_dir) at the final folder. */
async function repointJson(dir, fromRoot, toRoot) {
  const pairs = [
    [JSON.stringify(fromRoot).slice(1, -1), JSON.stringify(toRoot).slice(1, -1)],
    [fromRoot.replace(/\\/g, '/'), toRoot.replace(/\\/g, '/')],
  ];
  const walk = async (d) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) await walk(f);
      else if (/\.json$/i.test(e.name)) {
        const t = await fsp.readFile(f, 'utf8');
        let u = t;
        for (const [a, b] of pairs) u = u.split(a).join(b);
        if (u !== t) await fsp.writeFile(f, u, 'utf8');
      }
    }
  };
  await walk(dir);
}

/**
 * 0.1.70: the pack's run log (export_log.txt / preview_log.txt) was written while the pack sat in .staging; point every
 * path in it at the final folder (raw, JSON-escaped and forward-slash forms) and end it with the final pack folder.
 */
async function repointLogs(dir, fromRoot, toRoot, finalDir) {
  const pairs = [
    [JSON.stringify(fromRoot).slice(1, -1), JSON.stringify(toRoot).slice(1, -1)],
    [fromRoot, toRoot],
    [fromRoot.replace(/\\/g, '/'), toRoot.replace(/\\/g, '/')],
  ];
  const done = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isFile() || !/_log\.txt$/i.test(e.name)) continue;
    const f = path.join(dir, e.name);
    const t = await fsp.readFile(f, 'utf8');
    let u = t;
    for (const [a, b] of pairs) u = u.split(a).join(b);
    u = `${u.replace(/\s*$/, '')}\n--- pack folder: ${finalDir} ---\n`;
    if (u !== t) { await fsp.writeFile(f, u, 'utf8'); done.push(f); }
  }
  return done;
}

async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * deps: { readJson, safeJoin, planExportName, toPascal, missingTextures, substitutePlaceholders, placeholderDir,
 *         withShadeBakes, exportTree, treeRoot, assignExportName, pruneShadeCache, clearPreviewRoot,
 *         onChild?, isCancelled?, rename? (tests), now? }
 */
async function runTreeExport(opts = {}, deps) {
  const { blenderPath, scriptRoot, collectionDir, assetName, saveAsNew = false, speciesPrefix, exportName: wantName = null, overwrite = false, lowercaseLegacy = false, allowMissingTextures = false } = opts;
  const rename = deps.rename || fsp.rename;
  const isCancelled = deps.isCancelled || (() => false);
  if (!collectionDir || !assetName) return { ok: false, error: 'collectionDir and assetName required' };
  const assetDir = deps.safeJoin(collectionDir, 'library', String(assetName));
  const libParams = path.join(assetDir, 'params.json');
  let params;
  try {
    params = await deps.readJson(libParams);
  } catch {
    return { ok: false, error: `params.json not found: ${libParams}` };
  }
  const outRoot = path.join(collectionDir, 'exports');
  let plan = await deps.planExportName(collectionDir, assetName, !!saveAsNew, undefined, speciesPrefix || deps.toPascal(String(params.species || '').replace(/_/g, ' ')));
  // 0.1.65: new tree packs are lowercase (TF3 rule). An asset with an assigned (legacy) name keeps it.
  if (plan.isNew) plan = { ...plan, name: plan.name.toLowerCase() };
  /** Existing pack folders replaced by this run (moved aside only after success). */
  const aside = [];
  if (wantName != null) {
    if (!/^[A-Za-z0-9_-]+$/.test(String(wantName))) return { ok: false, error: `Invalid export name: ${wantName}` };
    plan = { name: overwrite ? String(wantName) : String(wantName).toLowerCase(), isNew: !overwrite };
    const target = path.join(outRoot, plan.name);
    if (await exists(target)) {
      if (!overwrite) return { ok: false, error: `${plan.name} already exists in exports. Nothing was exported.` };
      aside.push(target);
    }
  }
  // 0.1.66: a legacy mixed-case pack keeps its name unless "Lowercase on export" was ticked.
  let legacyName = null;
  if (!plan.isNew && /[A-Z]/.test(plan.name)) {
    if (lowercaseLegacy === true) {
      const oldDir = path.join(outRoot, plan.name);
      if ((await exists(oldDir)) && !aside.some((a) => a.toLowerCase() === oldDir.toLowerCase())) aside.push(oldDir);
      legacyName = { from: plan.name, to: plan.name.toLowerCase(), renamed: true };
      plan = { ...plan, name: plan.name.toLowerCase() };
    } else {
      legacyName = { from: plan.name, to: plan.name.toLowerCase(), renamed: false };
    }
  }
  const extra = { isNew: plan.isNew, legacyName };
  // Texture preflight in the main process, before anything is moved or written.
  const missing = await deps.missingTextures(params);
  if (missing.length && allowMissingTextures !== true) {
    return {
      ok: false,
      exportOk: false,
      blocked: 'textures',
      name: plan.name,
      missingTextures: missing,
      error: `Export blocked: ${missing.length} texture file(s) missing. Nothing was exported or moved.`,
      oldPackKept: aside.length ? aside : undefined,
      ...extra,
    };
  }
  let placeholders = [];
  if (missing.length) ({ params, placeholders } = await deps.substitutePlaceholders(params, missing, deps.placeholderDir));
  try {
    params = await deps.withShadeBakes(params);
  } catch (err) {
    return { ok: false, exportOk: false, error: `Shade bake failed: ${err?.message ?? err}`, oldPackKept: aside.length ? aside : undefined, ...extra };
  }
  const ts = tsNow(deps.now ? deps.now() : new Date());
  const stagingRoot = path.join(outRoot, '.staging');
  const staging = aside.length ? path.join(stagingRoot, `${plan.name}_${ts}`) : null;
  const keep = () => failedRuns.normKeep(typeof deps.failedRunsKeep === 'function' ? deps.failedRunsKeep() : deps.failedRunsKeep);
  if (staging) {
    // 0.1.69: marker = "created by the app", so auto-prune / Clear failed runs only ever touch these folders
    await failedRuns.writeMarker(staging, { kind: 'staging', name: plan.name, replaces: aside });
    if (typeof deps.noteStagingRoot === 'function') await Promise.resolve(deps.noteStagingRoot(stagingRoot)).catch(() => undefined);
  }
  let result;
  try {
    result = await deps.exportTree({
      blenderPath,
      scriptRoot: deps.treeRoot(scriptRoot),
      params,
      paramsPath: path.join(assetDir, 'export_params.json'),
      outRoot: staging || outRoot,
      name: plan.name,
      onChild: deps.onChild,
      isCancelled,
      allowMissingTextures: allowMissingTextures === true,
      placeholders,
    });
  } catch (err) {
    result = { ok: false, exportOk: false, error: `Export failed: ${err?.message ?? err}` };
  }
  const cancelled = !!result.cancelled || isCancelled();
  if (cancelled) result = { ...result, ok: false, cancelled: true, error: 'Export cancelled' };
  if (staging) {
    const newDir = path.join(staging, plan.name);
    const finalDir = path.join(outRoot, plan.name);
    /** Keep a staging run for inspection, then auto-prune older marked ones (keep 0 = never). */
    const keepStaged = async () => {
      result = { ...result, stagedPackDir: newDir, prunedRuns: await failedRuns.pruneRuns(stagingRoot, keep()).catch(() => []) };
    };
    // 0.1.69: success = exporter ok AND no failed checks AND no error, before the old pack is touched
    const failedList = Array.isArray(result.failedChecks) ? result.failedChecks : [];
    const success = !cancelled && result.ok === true && result.exportOk === true && failedList.length === 0 && !result.error;
    if (!success) {
      if (result.exportOk && !cancelled) {
        result = { ...result, ok: false, error: `${result.error || (failedList.length ? `Failed checks: ${failedList.join(', ')}` : 'Run failed')}. The old pack was left in place; the new run is in ${newDir}` };
        await keepStaged();
      } else {
        // keep the run log where failed runs normally leave it (exports/<name>_log.txt) before the staging run goes
        if (result.logPath && path.resolve(result.logPath).toLowerCase().startsWith(path.resolve(staging).toLowerCase())) {
          const dest = path.join(outRoot, `${plan.name}_log.txt`);
          try {
            await fsp.copyFile(result.logPath, dest);
            result = replaceDeep(result, result.logPath, dest);
          } catch {
            /* log optional */
          }
        }
        await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined);
        await fsp.rmdir(stagingRoot).catch(() => undefined);
      }
      await deps.pruneShadeCache(collectionDir).catch(() => undefined);
      return { ...result, oldPackKept: aside, ...extra };
    }
    // success: old pack(s) aside, new pack in place, roll back on failure
    const bakDir = path.join(outRoot, '.overwritten');
    const bakExisted = await exists(bakDir);
    const moved = [];
    try {
      await fsp.mkdir(bakDir, { recursive: true });
      for (const a of aside) {
        const dest = path.join(bakDir, `${path.basename(a)}_${ts}`);
        await rename(a, dest);
        moved.push([a, dest]);
      }
      await rename(newDir, finalDir);
    } catch (err) {
      const rb = [];
      for (const [a, dest] of moved.slice().reverse()) {
        try {
          await rename(dest, a);
        } catch (e2) {
          rb.push(`${dest} -> ${a}: ${e2.message}`);
        }
      }
      // never leave an empty .overwritten behind that this run created
      if (!bakExisted) await fsp.rmdir(bakDir).catch(() => undefined);
      let msg;
      if (rb.length) msg = `Could not put the new pack in place (${err.message}) and could not move the old pack back: ${rb.join('; ')}`;
      else if (!moved.length) msg = `The old pack could not be moved aside (${err.message}; is a file in it open?). The old pack was not moved. New run kept in ${newDir}`;
      else msg = `Could not put the new pack in place (${err.message}); the old pack was moved back. New run kept in ${newDir}`;
      await keepStaged();
      await deps.pruneShadeCache(collectionDir).catch(() => undefined);
      return { ...result, ok: false, oldPackKept: rb.length ? undefined : aside, error: msg, ...extra };
    }
    await repointJson(finalDir, staging, outRoot).catch(() => undefined);
    await repointLogs(finalDir, staging, outRoot, finalDir).catch(() => undefined);
    // 0.1.69: Blender writes absolute texture paths into the FBX (like every normal export); point them at the final folder
    const fbx = await fbxPaths.repointFbxFolder(finalDir, staging, outRoot).catch((e) => ({ files: 0, strings: 0, errors: [e.message] }));
    await fsp.unlink(path.join(staging, failedRuns.MARKER)).catch(() => undefined);
    await fsp.rmdir(staging).catch(() => undefined);
    await fsp.rmdir(stagingRoot).catch(() => undefined);
    result = { ...replaceDeep(result, staging, outRoot), overwritten: moved.map(([, d]) => d), fbxRepointed: fbx };
    if (fbx.errors.length) result.warnings = [...(result.warnings || []), `FBX texture paths not updated: ${fbx.errors.join('; ')}`];
  }
  if (result.blocked === 'textures') return { ...result, ...extra };
  // The pack exists once Blender succeeded, so the name is taken even if a check failed.
  if (result.exportOk && !cancelled) await deps.assignExportName(collectionDir, assetName, plan.name);
  await deps.pruneShadeCache(collectionDir).catch(() => undefined);
  if (result.exportOk && !cancelled) await deps.clearPreviewRoot();
  return { ...result, ...extra };
}

module.exports = { runTreeExport, repointJson, repointLogs, replaceDeep };
