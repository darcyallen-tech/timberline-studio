/**
 * Texture generator bridge (docs/TEXTURE_GEN_PLAN.md).
 *  - Spawns texgen/texgen_service.py (Python 3.12 venv, SD1.5 fp16 + LCM-LoRA, circular padding) as a JSON-lines sidecar.
 *  - Ground export: 1024 DX10 DDS, full 11-mip chain: <n>_albedo BC1, <n>_metal_gloss_ao_h BC3 (height in A), <n>_nrml BC5,
 *    plus a .tmat.lua (installed slot text with only the three detail* lines and detailSize = 1 / 12 replaced).
 *  - Never writes inside the PNW mod or the installed staging_area (read only).
 */
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const { spawn, execFile } = require('node:child_process');
const { countKleinTokens } = require('./kleinTokens.cjs');
const grassBuild = require('./grassBuild.cjs');
const { bundledTexgen } = require('./bundledResources.cjs');
const { detailSizeForMeters } = require('./biomeManifest.cjs');

const GROUND_JOBS = [
  ['albedo', 'BC1', false, 'albedo'],
  ['metal_gloss_ao_h', 'BC3', false, 'mga_h'],
  ['nrml', 'BC5', true, 'normal'],
];
const DETAIL_KEYS = { detailColorTexture: 'albedo', detailMetalGlossAoHTexture: 'metal_gloss_ao_h', detailNormalTexture: 'nrml' };
const GROUND_N = 1024;

function texgenDir(app) {
  const home = path.join(os.homedir(), 'rock-studio', 'texgen');
  let proposed = null;
  try { proposed = require('./migrateDevPaths.cjs').proposedNewPath(home); } catch { /* keep looking */ }
  const bundled = bundledTexgen({
    resourcesPath: process.resourcesPath || '',
    appRoot: path.join(__dirname, '..'),
  });
  const c = [process.env.ROCK_TEXGEN, bundled, path.join(__dirname, '..', 'texgen'), proposed, home].filter(Boolean);
  const seen = new Set();
  for (const d of c) {
    const key = String(d).replace(/\//g, '\\').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (fs.existsSync(path.join(d, 'texgen_service.py'))) return d;
  }
  return proposed || bundled || home;
}

function userVenvPython(userData) {
  if (!userData) return '';
  const win = path.join(userData, 'texgen-venv', 'Scripts', 'python.exe');
  const nix = path.join(userData, 'texgen-venv', 'bin', 'python');
  if (fs.existsSync(win)) return win;
  if (fs.existsSync(nix)) return nix;
  return '';
}

/**
 * Persistent sidecar: one python process, requests matched by id. Freeing RAM = ending the process (torch/CRT never
 * hand ~17 GB of offloaded Klein weights back): restart() sends {cmd:'shutdown'}, waits for the exit, kills only this
 * child's PID after SHUTDOWN_MS, and the next run() respawns it lazily. Requests made while it is stopping wait for the
 * exit and then go to the new process; requests in flight on a process that dies get an error (never hang).
 */
const SHUTDOWN_MS = 8000;
class Service {
  constructor(dir, userPython = '') { this.dir = dir; this.userPython = userPython; this.proc = null; this.buf = ''; this.wait = new Map(); this.seq = 0; this.lastErr = ''; this.stopping = null; this.busy = 0; this.pendingRestart = null; this.log = () => {}; this.pyPid = null; this.gen = 0; }
  /** The venv python.exe is a launcher: Electron's child PID is the launcher, the interpreter (which writes texgen_mem.json)
   *  is its child. A status record belongs to the current child when its pid or ppid matches. */
  owns(j) { const c = this.proc; return !!(c && j && (j.pid === c.pid || j.ppid === c.pid || (this.pyPid && j.pid === this.pyPid))); }
  python() {
    const configured = process.env.TIMBERLINE_PYTHON && String(process.env.TIMBERLINE_PYTHON).trim();
    if (configured && fs.existsSync(configured)) return configured;
    if (this.userPython && fs.existsSync(this.userPython)) return this.userPython;
    const beside = path.join(this.dir, '.venv', 'Scripts', 'python.exe');
    if (fs.existsSync(beside)) return beside;
    const nix = path.join(this.dir, '.venv', 'bin', 'python');
    return fs.existsSync(nix) ? nix : beside;
  }
  running() { return !!this.proc && !this.stopping; }
  start() {
    if (this.proc) return;
    const py = fs.existsSync(this.python()) ? this.python() : path.join(this.dir, '.venv', 'bin', 'python');
    const proc = spawn(py, [path.join(this.dir, 'texgen_service.py'), '--serve'], { cwd: this.dir, windowsHide: true, env: { ...process.env, PYTHONUNBUFFERED: '1', HF_HUB_OFFLINE: '1', MIMALLOC_PURGE_DELAY: process.env.MIMALLOC_PURGE_DELAY || '0', ...(process.env.TIMBERLINE_COMFY_MODELS ? { TIMBERLINE_COMFY_MODELS: process.env.TIMBERLINE_COMFY_MODELS, TIMBERLINE_MOSS_ROOT: process.env.TIMBERLINE_MOSS_ROOT || process.env.TIMBERLINE_COMFY_MODELS } : {}), ...(this.logPath ? { TEXGEN_LOG: this.logPath } : {}) } });
    this.proc = proc; this.buf = ''; this.lastErr = ''; this.pyPid = null; this.gen++;
    this.log(`spawned texgen service child ${proc.pid} (#${this.gen})`);
    proc.stdout.on('data', (d) => {
      if (this.proc !== proc) return;
      this.buf += d.toString();
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        if (msg.pid && !this.pyPid) this.pyPid = msg.pid;
        const w = this.wait.get(msg.id); if (w) { this.wait.delete(msg.id); w(msg); }
      }
    });
    proc.stderr.on('data', (d) => { if (this.proc === proc) this.lastErr = (this.lastErr + d.toString()).slice(-4000); });
    let done = false;
    const fail = (why) => {
      if (done) return; done = true;
      if (this.proc !== proc) return; // an older process; its requests were already failed
      this.proc = null;
      const planned = !!this.stopping;
      for (const w of this.wait.values()) w({ ok: false, error: planned ? 'texgen service restarted, try again' : why });
      this.wait.clear();
    };
    proc.on('exit', (code) => fail(`texgen service exited (${code}). ${this.lastErr.split('\n').filter(Boolean).slice(-3).join(' | ')}`));
    proc.on('error', (e) => fail(`texgen service failed to start: ${e.message}`));
  }
  async run(cmd, args) {
    while (this.stopping) await this.stopping; // a restart in progress: wait for the old process to exit
    this.start();
    const id = ++this.seq;
    this.busy++;
    try {
      return await new Promise((resolve) => { this.wait.set(id, resolve); try { this.proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n'); } catch (e) { this.wait.delete(id); resolve({ ok: false, error: String(e.message || e) }); } });
    } finally {
      this.busy--;
      if (!this.busy && this.pendingRestart) { const r = this.pendingRestart; this.pendingRestart = null; void this.restart(r); }
    }
  }
  /** Graceful stop of the current child only: shutdown command, then kill(pid) after SHUTDOWN_MS. Resolves when it exited. */
  restart(reason = 'restart') {
    if (this.stopping) return this.stopping;
    const proc = this.proc;
    if (!proc) return Promise.resolve({ restarted: false });
    if (this.busy) { this.pendingRestart = reason; return Promise.resolve({ restarted: false, deferred: true }); } // recycle when idle
    const t0 = Date.now();
    this.log(`restart (${reason}) pid ${proc.pid}`);
    this.stopping = new Promise((resolve) => {
      let killed = false;
      const timer = setTimeout(() => { if (proc.exitCode === null && proc.signalCode === null) { killed = true; this.log(`restart: pid ${proc.pid} did not exit in ${SHUTDOWN_MS} ms, killing it`); this.killTree(proc); } }, SHUTDOWN_MS);
      const finish = () => { clearTimeout(timer); if (this.proc === proc) this.proc = null; this.stopping = null; this.log(`restart (${reason}) done in ${Date.now() - t0} ms${killed ? ' (killed)' : ''}`); resolve({ restarted: true, killed, ms: Date.now() - t0 }); };
      if (proc.exitCode !== null || proc.signalCode !== null) { finish(); return; }
      proc.once('exit', finish);
      try { proc.stdin.write(JSON.stringify({ id: ++this.seq, cmd: 'shutdown', args: { reason } }) + '\n'); proc.stdin.end(); } catch { /* exit or timer handles it */ }
    });
    return this.stopping;
  }
  /** Kill this child and its own descendants only (launcher + interpreter); never anything else. */
  killTree(proc) {
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => { try { proc.kill(); } catch { /* gone */ } });
    else try { proc.kill('SIGKILL'); } catch { /* gone */ }
  }
  stop() { void this.restart('quit'); }
}

/** Retry recycle: the service ended a foliage request early (RSS over baseline or RAM short) with the partial result and
 *  continueRetries {seed0, nextSeed, nextAttempt, priorTries}. Restart the service, send the remaining retries with the same
 *  seeds/attempt numbers to the fresh process; the renderer sees one generate. A failed continuation keeps the last card. */
const GB = (b) => ((b || 0) / 2 ** 30).toFixed(2);
async function continueRetries(svc, a, res) {
  const chain = a.chainId || '';
  let restarts = 0; const reasons = [];
  for (let hop = 0; res && res.ok !== false && res.continueRetries && hop < 12; hop++) {
    const c = res.continueRetries;
    reasons.push(c.reason);
    svc.log(`retry recycle [${chain}]: ${c.reason}; restarting, continuing at attempt ${c.nextAttempt} seed ${c.nextSeed}`);
    await svc.restart('retry recycle');
    restarts++;
    const nx = await svc.run('generate', { ...a, chainId: chain, seed: c.nextSeed, seed0: c.seed0, priorTries: c.priorTries, expectLeak: c.expectLeak, expectPeak: c.expectPeak, priorPassed: c.priorPassed, allowContinue: true });
    if (!nx || nx.ok === false) {
      delete res.continueRetries;
      res.error = nx?.refused ? nx.error : `Retry with seed ${c.nextSeed} failed after the service restart: ${nx?.error || 'no answer'}`;
      res.ramStop = nx?.ramStop || res.error;
      if (res.emptyContinuation) { res.ok = false; delete res.emptyContinuation; if (nx?.refused) res.refused = true; } // no card was made before the recycle
      break;
    }
    res = nx;
  }
  if (res && res.continueRetries) {
    delete res.continueRetries;
    if (res.emptyContinuation) { res.ok = false; res.error = res.error || 'Retries stopped after too many service restarts; no card was made.'; }
    else res.warning = res.warning || 'Retries stopped after too many service restarts; the last card is shown.';
  }
  if (res) delete res.emptyContinuation;
  if (res) res.serviceRestarts = restarts;
  const t = (res && res.seedTries) || [];
  if (t.length > 1 || restarts) {
    const pids = [...new Set(t.map((x) => x.pid).filter(Boolean))];
    svc.log(`chain summary [${chain}]: ${t.length} attempt(s) ${t.map((x) => `#${x.n ?? '?'} seed ${x.seed} ${x.ok ? 'ok' : 'fail'}${x.leakGB != null ? ` +${x.leakGB}/peak ${x.peakGB} GB` : ''}`).join(', ')}; ${restarts} service restart(s) across ${pids.length || 1} process(es)${reasons.length ? ` (${reasons.join('; ')})` : ''}; result seed ${res?.seedUsed ?? '?'}${res?.error ? `; error: ${res.error}` : ''}`);
  }
  return res;
}

const NOT_LOADED = { ok: true, loaded: false, modelId: null, modelName: null, rssBytes: 0, bootRssBytes: 0, baselineRssBytes: null, job: null, stopped: true };
/** Status-bar record for the current child: the file's record only if written by this child's interpreter (pid/ppid),
 *  'not started' only when no child exists, starting/restarting while a child is coming up or going away. */
function texgenStatus(svc, j, nowS = Date.now() / 1000) {
  let t = null;
  if (svc.owns(j) && nowS - j.ts < 5) { t = j; if (!svc.pyPid) svc.pyPid = j.pid; }
  if (!svc.proc) return { ...NOT_LOADED, ts: nowS };
  if (svc.stopping) return { ...(t || NOT_LOADED), stopped: false, restarting: true, loaded: false, job: t?.job ?? null };
  return t || { ...NOT_LOADED, stopped: false, starting: true, rssBytes: null };
}

function readRgba(file, N) {
  const b = fs.readFileSync(file);
  if (b.length !== N * N * 4) throw new Error(`${path.basename(file)} is ${b.length} bytes, expected ${N}x${N} RGBA`);
  return b;
}

/** Builds + verifies the 3 ground DDS from service maps (albedo.rgba, mga_h.rgba, normal.rgba). */
function buildGroundDds(maps) {
  const out = {}, verify = [];
  for (const [suffix, fmt, isNormal, src] of GROUND_JOBS) {
    const img = readRgba(maps[src], GROUND_N);
    const { buf, levels } = grassBuild.encodeDds(img, GROUND_N, fmt, isNormal);
    const v = grassBuild.verifyDds(suffix, fmt, buf, levels);
    const fmtOk = v.dxgi === { BC1: 71, BC3: 77, BC5: 83 }[fmt];
    verify.push({ suffix, fmt, dxgi: v.dxgi, w: v.w, h: v.h, mips: v.mips, ok: fmtOk && v.mips === 11 && v.w === GROUND_N && v.h === GROUND_N && v.endOk, line: grassBuild.verifyLine(v) });
    out[suffix] = buf;
  }
  return { dds: out, verify, ok: verify.every((x) => x.ok) };
}

/** Tile metres from the biome slider (2-64). Missing or invalid stays 12, the previous hard-coded tile. */
function groundDetail(meters) {
  const asked = Number(meters);
  const fallback = !Number.isFinite(asked);
  const detail = detailSizeForMeters(fallback ? 12 : asked);
  return { meters: fallback ? 12 : Math.min(64, Math.max(2, Math.round(asked))), formula: detail.formula };
}

/** Terrain category for a new stub. Slot replacements keep the installed categories. */
function terrainCategory(meta = {}) {
  const explicit = String(meta.category || '').trim().toLowerCase();
  if (/^[a-z][a-z0-9_]*$/.test(explicit)) return explicit;
  const blob = `${meta.preset || ''} ${meta.role || ''} ${meta.slotRole || ''}`.toLowerCase();
  const has = (...words) => words.some((word) => new RegExp(`\\b${word}\\b`).test(blob));
  if (has('rock', 'cobble', 'stone', 'granite', 'basalt', 'bedrock', 'cliff', 'gravel', 'pebble', 'scree', 'talus')) return 'rock';
  if (has('sand', 'dune', 'beach', 'shore')) return 'sand';
  if (has('grass', 'meadow', 'moss')) return 'grass';
  return 'dirt';
}

/** Installed tmat text with only the 3 detail texture lines + detailSize replaced. */
function groundLua(templateText, name, opts = {}) {
  const detail = groundDetail(opts.meters);
  const category = terrainCategory(opts);
  let t = templateText;
  if (!t) {
    t = ['function data()', 'return {', `\tname = _("${name}"),`, `\tdesc = _("${name} (Timberline Studio)"),`, '',
      '\tdetailColorTexture = "",', '\tdetailMetalGlossAoHTexture = "",', '\tdetailNormalTexture = "",',
      '\toverlayTexture = "::/terrain/materials/shared/tex/overlay_0.dds",', '', `\tdetailSize = ${detail.formula},`, '\toverlaySize = 0.015,',
      '\toverlayStrength = 0.5,', '', `\tcategories = { "${category}" },`, '\tpriority = 1,', '}', 'end', ''].join('\n');
  }
  for (const [k, suf] of Object.entries(DETAIL_KEYS)) {
    const re = new RegExp(`(\\b${k}\\s*=\\s*)"[^"]*"`);
    if (!re.test(t)) throw new Error(`template has no ${k} line`);
    t = t.replace(re, `$1"tex/${name}_${suf}.dds"`);
  }
  if (/\bdetailSize\s*=\s*[^,\n]+/.test(t)) t = t.replace(/(\bdetailSize\s*=\s*)[^,\n]+/, `$1${detail.formula}`);
  else throw new Error('template has no detailSize line');
  return t;
}

function checkGroundLua(luaPath, opts = {}) {
  const formula = groundDetail(opts.meters).formula.replace(/\s/g, '');
  const t = fs.readFileSync(luaPath, 'utf8'), dir = path.dirname(luaPath), items = [];
  for (const k of Object.keys(DETAIL_KEYS)) {
    const m = t.match(new RegExp(`\\b${k}\\s*=\\s*"([^"]*)"`));
    if (!m) { items.push({ key: k, ok: false, problem: 'missing' }); continue; }
    const p = path.join(dir, m[1]);
    items.push({ key: k, path: m[1], ok: fs.existsSync(p), problem: fs.existsSync(p) ? '' : 'file not in pack' });
  }
  const ds = t.match(/\bdetailSize\s*=\s*([^,\n]+)/);
  items.push({ key: 'detailSize', path: ds ? ds[1].trim() : '', ok: !!ds && ds[1].replace(/\s/g, '') === formula, problem: ds ? '' : 'missing' });
  items.push({ key: 'overlayTexture', path: (t.match(/overlayTexture\s*=\s*"([^"]*)"/) || [])[1] || '', ok: /overlayTexture\s*=\s*"::\/terrain\/materials\/shared\/tex\/overlay_0\.dds"/.test(t), problem: 'expects the vanilla shared overlay' });
  return { ok: items.every((i) => i.ok), items };
}

function register(ipcMain, deps) {
  const { app, PNW_MOD_ROOT, PNW_INSTALLED_ROOT, PNW_INSTALLED_MATERIALS, isInside, fixLegacyPath, ensureDir, pathExists, writeJson } = deps;
  const dir = texgenDir(app);
  const svc = new Service(dir, userVenvPython(app.getPath('userData')));
  // texgen.log lives in userData\logs, not in the app/texgen folder.
  svc.logPath = path.join(app.getPath('userData'), 'logs', 'texgen.log');
  try { fs.mkdirSync(path.dirname(svc.logPath), { recursive: true }); } catch { /* service creates it too */ }
  svc.log = (m) => { try { fs.appendFileSync(svc.logPath, `${new Date().toISOString()} [main] ${m}\n`); } catch { /* ignore */ } };
  app.on('before-quit', () => svc.stop());
  const forbidden = (p) => {
    const extra = typeof deps.guardRoots === 'function' ? deps.guardRoots() : [];
    return isInside(p, PNW_MOD_ROOT) || isInside(p, PNW_INSTALLED_ROOT) || extra.some((root) => root && isInside(p, root)) || /[\\/]staging_area([\\/]|$)/i.test(path.resolve(String(p || '')));
  };
  const destRoot = (collectionDir) => {
    if (collectionDir) return fixLegacyPath(collectionDir);
    const lib = typeof deps.libraryRoot === 'function' ? String(deps.libraryRoot() || '') : '';
    const base = lib || path.join(app.getPath('documents'), 'Timberline Studio');
    return path.join(base, 'texgen');
  };
  const workDir = () => path.join(app.getPath('userData'), 'texgen-work');

  async function listGroundSlots(materialsDir = PNW_INSTALLED_MATERIALS) {
    const slots = [];
    let names = [];
    try { names = await fsp.readdir(materialsDir, { withFileTypes: true }); } catch (e) { return { materialsDir, slots, error: String(e.message || e) }; }
    for (const d of names) {
      if (!d.isDirectory()) continue;
      const f = path.join(materialsDir, d.name, `${d.name}.tmat.lua`);
      if (fs.existsSync(f) && /detailColorTexture/.test(await fsp.readFile(f, 'utf8'))) slots.push(d.name);
    }
    slots.sort();
    return { materialsDir, slots, count: slots.length };
  }

  // ---- Status-bar meter: cheap poll from main (no torch). CPU from os.cpus deltas, RAM os.totalmem/freemem (Windows
  // free = available), GPU from nvidia-smi (cached, at most one call in flight), texgen RSS/model/job from the file the
  // service rewrites every second (texgen_mem.json next to texgen.log), disk free of the export drive via statfs.
  let cpuPrev = null;
  let gpuCache = null; let gpuBusy = false; let gpuAt = 0;
  const cpuPct = () => {
    const t = os.cpus().reduce((a, c) => { const s = Object.values(c.times).reduce((x, y) => x + y, 0); return { idle: a.idle + c.times.idle, total: a.total + s }; }, { idle: 0, total: 0 });
    const p = cpuPrev; cpuPrev = t;
    if (!p || t.total <= p.total) return null;
    return Math.round(100 * (1 - (t.idle - p.idle) / (t.total - p.total)));
  };
  const pollGpu = () => {
    if (gpuBusy || Date.now() - gpuAt < 1200) return;
    gpuBusy = true; gpuAt = Date.now();
    execFile('nvidia-smi', ['--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,name', '--format=csv,noheader,nounits'], { timeout: 2500, windowsHide: true }, (err, out) => {
      gpuBusy = false;
      if (err) { gpuCache = { error: String(err.code || err.message) }; return; }
      const [util, temp, used, total, ...name] = String(out).split(/\r?\n/)[0].split(',').map((s) => s.trim());
      gpuCache = { util: Number(util), tempC: Number(temp), usedBytes: Number(used) * 2 ** 20, totalBytes: Number(total) * 2 ** 20, name: name.join(',') };
    });
  };
  ipcMain.handle('sys:stats', async (_e, { exportDir } = {}) => {
    pollGpu();
    const total = os.totalmem(); const free = os.freemem();
    let texgen = null;
    try {
      const j = JSON.parse(await fsp.readFile(path.join(path.dirname(svc.logPath), 'texgen_mem.json'), 'utf8'));
      texgen = j;
    } catch { /* file not written yet */ }
    texgen = texgenStatus(svc, texgen); // follows the current child PID on every respawn
    let disk = null;
    try { const dir = exportDir ? fixLegacyPath(exportDir) : destRoot(null); let d = dir; while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d); const s = await fsp.statfs(d); disk = { path: dir, root: path.parse(d).root, freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize }; } catch { /* ignore */ }
    return { ok: true, cpuPct: cpuPct(), ram: { totalBytes: total, availableBytes: free, usedBytes: total - free }, gpu: gpuCache, texgen, disk };
  });

  ipcMain.handle('texgen:status', async () => {
    const r = await svc.run('ping', {});
    return { ...r, dir, workDir: workDir() };
  });
  /** cmd: generate | seam | tileable | derive | alpha | silhouettes | kleinDefaults | refPreview | shapegen | models | modelDownload | modelCancel | modelRemove | modelStatus | modelUnload (registry: texgen/models.json). outDir defaults to the work dir. */
  ipcMain.handle('texgen:run', async (_e, { cmd, args = {} } = {}) => {
    if (!['useAsReference', 'generate', 'seam', 'tileable', 'derive', 'alpha', 'silhouettes', 'kleinDefaults', 'refPreview', 'shapegen', 'models', 'modelDownload', 'modelCancel', 'modelRemove', 'modelStatus', 'modelUnload'].includes(cmd)) return { ok: false, error: `bad cmd ${cmd}` };
    if (cmd === 'modelStatus' && !svc.running()) return { ...NOT_LOADED }; // lazy: never spawn Python just to say nothing is loaded
    if (cmd === 'modelUnload') { // end the process: the only way the RAM really comes back
      if (!svc.proc) return { ...NOT_LOADED, freedBytes: 0 };
      if (svc.busy) return { ok: false, error: 'Wait for the generate to finish' };
      let before = 0; try { before = JSON.parse(await fsp.readFile(path.join(path.dirname(svc.logPath), 'texgen_mem.json'), 'utf8')).rssBytes || 0; } catch { /* unknown */ }
      const r = await svc.restart('unload');
      return { ...NOT_LOADED, freedBytes: before, ...r };
    }
    if (cmd === 'useAsReference') {
      try {
        const src = await fsp.realpath(String(args.path || ''));
        const root = await fsp.realpath(workDir());
        if (!isInside(src, root) || forbidden(src) || path.extname(src).toLowerCase() !== '.png') return { ok: false, error: 'Choose a generated PNG from the texture preview' };
        const stat = await fsp.stat(src);
        if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return { ok: false, error: 'Reference PNG is too large' };
        const bytes = await fsp.readFile(src);
        if (!bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return { ok: false, error: 'The generated result is not a PNG' };
        const hash = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
        const dest = path.join(app.getPath('userData'), 'texture-references', hash + '.png');
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        // Content-addressed snapshot, not the mutable work/seed output path.
        await fsp.writeFile(dest, bytes, { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
        return { ok: true, path: dest };
      } catch (e) { return { ok: false, error: String(e.message || e) }; }
    }
    if (cmd === 'models' || cmd === 'modelDownload' || cmd === 'modelCancel' || cmd === 'modelRemove') return svc.run(cmd, args); // no outDir; downloads run in a child process of the service
    const a = { ...args, outDir: args.outDir || path.join(workDir(), args.sub || 'current') };
    if (forbidden(a.outDir)) return { ok: false, error: 'Refusing to write inside the PNW mod or the installed mod' };
    if (cmd === 'generate') a.chainId = a.chainId || `g${Date.now().toString(36)}`;
    let res = await svc.run(cmd, cmd === 'generate' ? { ...a, allowContinue: true } : a);
    if (cmd === 'generate') res = await continueRetries(svc, a, res);
    if (cmd === 'generate' && res) {
      if (a.keepLoaded === false) { void svc.restart('keep-loaded off'); res.modelStatus = { ...NOT_LOADED }; }
      else if (res.recycle) { const ri = res.recycleInfo || {}; svc.log(`memory recycle [${a.chainId}]: ${ri.reason || 'memory safeguard'}; service RSS ${GB(ri.rssBytes)} GB`); void svc.restart('memory recycle'); res.modelStatus = { ...NOT_LOADED }; }
    }
    return res;
  });
  /** Exact Klein prompt token count (local tokenizer.json, no Python). */
  ipcMain.handle('texgen:countTokens', async (_e, text) => {
    try { return countKleinTokens(dir, String(text ?? '').slice(0, 20000)); } catch (e) { return { ok: false, error: String(e.message || e) }; }
  });
  ipcMain.handle('texgen:readPng', async (_e, file) => {
    try {
      if (!file) return null;
      const real = await fsp.realpath(file);
      const roots = [workDir(), path.join(app.getPath('userData'), 'texture-references')];
      const safe = await Promise.all(roots.map(async root => { try { return isInside(real, await fsp.realpath(root)); } catch { return false; } }));
      if (!safe.some(Boolean) || forbidden(real) || path.extname(real).toLowerCase() !== '.png') return null;
      const stat = await fsp.stat(real);
      if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return null;
      return 'data:image/png;base64,' + (await fsp.readFile(real)).toString('base64');
    } catch { return null; }
  });
  ipcMain.handle('texgen:listGroundSlots', async (_e, opts = {}) => listGroundSlots(opts.materialsDir || PNW_INSTALLED_MATERIALS));
  /**
   * Export a ground set. slot = existing installed ground slot (pack: exports/<slot>_pack/content/terrain/materials/<slot>/),
   * or name = free name (exports/<name>/ with a stub tmat). Re-exports move the old pack to exports/.overwritten/ (never deleted).
   * maps: { albedo, mga_h, normal } .rgba files from the service (1024).
   */
  ipcMain.handle('texgen:exportGround', async (_e, { collectionDir, slot, name, overwrite = false, maps, meta = {} } = {}) => {
    try {
      const id = slot || name;
      if (!/^[A-Za-z0-9_]+$/.test(String(id || ''))) return { ok: false, error: `Invalid name: ${id}` };
      let template = null, info = null;
      if (slot) {
        info = await listGroundSlots();
        if (!info.slots.includes(slot)) return { ok: false, error: `${slot} is not an existing ground slot in ${info.materialsDir}. Slot export never adds a material.` };
        template = await fsp.readFile(path.join(info.materialsDir, slot, `${slot}.tmat.lua`), 'utf8');
      }
      const outRoot = path.join(destRoot(collectionDir), 'exports');
      const packName = slot ? `${slot}_pack` : id;
      const pack = path.join(outRoot, packName);
      if (forbidden(pack)) return { ok: false, error: `Refusing to write inside the PNW mod or the installed mod: ${pack}` };
      const built = buildGroundDds(maps);
      if (await pathExists(pack)) {
        if (!overwrite) return { ok: false, error: `${packName} already exists in exports. Nothing was exported.` };
        const bak = path.join(outRoot, '.overwritten');
        await ensureDir(bak);
        await fsp.rename(pack, path.join(bak, `${packName}_${new Date().toISOString().replace(/[:.]/g, '-')}`));
      }
      const target = slot ? path.join(pack, 'content', 'terrain', 'materials', slot) : pack;
      const texDir = path.join(target, 'tex');
      await ensureDir(texDir);
      const files = [];
      for (const [suf] of GROUND_JOBS) { const f = path.join(texDir, `${id}_${suf}.dds`); await fsp.writeFile(f, built.dds[suf]); files.push(f); }
      const detailMeters = meta.tileSizeMeters ?? meta.detailMeters;
      const detail = groundDetail(detailMeters);
      const lua = path.join(target, `${id}.tmat.lua`);
      await fsp.writeFile(lua, groundLua(template, id, { meters: detailMeters, ...meta }));
      files.push(lua);
      await fsp.writeFile(path.join(pack, 'dds_verify.txt'), built.verify.map((v) => v.line).join('\n') + '\n');
      await writeJson(path.join(pack, 'texgen_params.json'), { id, slot: slot || null, detailSize: detail.formula, ...meta });
      const luaCheck = checkGroundLua(lua, { meters: detailMeters });
      await fsp.writeFile(path.join(pack, 'INSTALL.txt'), [
        slot ? `Ground slot replacement: ${slot}` : `Ground material: ${id}`,
        slot ? `Copy content/terrain/materials/${slot}/ over the same folder in the mod (back up the old one first). Only the three detail textures and detailSize changed.` : 'Stub tmat.lua is ready to copy into a mod. The description names Timberline Studio and the category follows the surface.',
        `Textures: ${id}_albedo.dds BC1, ${id}_metal_gloss_ao_h.dds BC3 (height in alpha), ${id}_nrml.dds BC5; 1024, 11 mips, DX10. detailSize = ${detail.formula}.`,
        info ? `Source materials dir (read only): ${info.materialsDir}` : '',
        `Lua check: ${luaCheck.ok ? 'all paths exist in this pack' : luaCheck.items.filter((i) => !i.ok).map((i) => `${i.key}: ${i.problem}`).join('; ')}`, ''].join('\n'));
      const ok = built.ok && luaCheck.ok;
      return { ok, error: ok ? undefined : 'DDS or Lua check failed (see dds_verify.txt)', dir: pack, lua, files, verify: built.verify, luaCheck };
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
  });
  return { svc, dir };
}

module.exports = { register, buildGroundDds, groundLua, checkGroundLua, groundDetail, terrainCategory, GROUND_JOBS, texgenDir, userVenvPython, Service, continueRetries, texgenStatus };
