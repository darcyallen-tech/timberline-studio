// Service restart / retry-recycle / PID-switch tests: a fake sidecar (plain JS named texgen_service.py, run by node). No Python, no models.
const path = require('node:path'); const fs = require('node:fs'); const os = require('node:os');
const { Service, continueRetries, texgenStatus } = require('../electron/texgen.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-restart-'));
fs.writeFileSync(path.join(dir, 'texgen_service.py'), `
const rl = require('readline').createInterface({ input: process.stdin });
const ignoreShutdown = process.env.FAKE_IGNORE === '1'; if (ignoreShutdown) setInterval(() => {}, 1000); // simulates a stuck service
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
rl.on('line', (l) => { const r = JSON.parse(l); const a = r.args || {};
  if (r.cmd === 'shutdown') { if (ignoreShutdown) return; out({ id: r.id, ok: true }); process.exit(0); }
  if (r.cmd === 'generate') { // 3 tries per process at most, then ask for a recycle (like the RSS-over-baseline check)
    if (a.priorTries && process.env.FAKE_FAILCONT === '1') return out({ id: r.id, ok: false, error: 'boom' });
    const seed0 = a.seed0 ?? a.seed, prior = a.priorTries || [], tries = [];
    for (let n = prior.length; n <= a.retries; n++) { if (n > prior.length && tries.length >= 2) {
        return out({ id: r.id, ok: true, pid: process.pid, card: seed0 + n - 1, seedTries: prior.concat(tries), continueRetries: { seed0, nextSeed: seed0 + n, nextAttempt: n, priorTries: prior.concat(tries), reason: 'test', expectLeak: 1.5 * 2 ** 30, expectPeak: 2 * 2 ** 30 } }); }
      tries.push({ n, seed: seed0 + n, ok: seed0 + n === a.goodSeed, pid: process.pid, chain: a.chainId, gotLeak: a.expectLeak ?? null, leakGB: 1.5, peakGB: 2 }); if (seed0 + n === a.goodSeed) break; }
    const all = prior.concat(tries); return out({ id: r.id, ok: true, pid: process.pid, card: all[all.length - 1].seed, seedTries: all });
  }
  setTimeout(() => out({ id: r.id, ok: true, pid: process.pid }), r.cmd === 'slow' ? 400 : 0); });`);
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const mk = () => { const s = new Service(dir); s.python = () => process.execPath; return s; };
(async () => {
  const s = mk();
  ok(!s.proc, 'lazy: no process before the first request');
  const a = await s.run('ping'); ok(a.ok && a.pid, 'first request spawns');
  const r = await s.restart('unload'); ok(r.restarted && !r.killed && !s.proc, 'graceful shutdown exits, no kill');
  const b = await s.run('ping'); ok(b.ok && b.pid !== a.pid, 'next request respawns a new process');
  const slow = s.run('slow'); const d = await s.restart('recycle'); ok(d.deferred, 'restart while busy is deferred');
  const sr = await slow; ok(sr.ok && sr.pid === b.pid, 'in-flight request finishes on the old process');
  await new Promise((z) => setTimeout(z, 300)); ok(!s.proc, 'deferred restart ran when idle');
  const c = await s.run('ping'); ok(c.ok && c.pid !== b.pid, 'respawn after deferred restart');
  const st = s.restart('x'); const q = s.run('ping'); await st; const qr = await q; ok(qr.ok && qr.pid !== c.pid, 'request during stopping waits and goes to the new process');

  // ---- PID switch (status bar). The venv launcher is Electron's child; the interpreter writing the file is its child.
  await s.restart('pid'); const now = Date.now() / 1000;
  ok(texgenStatus(s, null, now).stopped === true, 'no child: not started');
  await s.run('ping'); const launcher = s.proc.pid, interp = launcher + 100000; s.pyPid = null;
  const rec = (pid, ppid, rss) => ({ pid, ppid, ts: now, loaded: true, modelId: 'klein', rssBytes: rss });
  const t1 = texgenStatus(s, rec(interp, launcher, 17e9), now); ok(!t1.stopped && t1.rssBytes === 17e9 && s.pyPid === interp, 'record from the interpreter (ppid = child) is followed');
  const oldLauncher = launcher; await s.restart('unload'); await s.run('ping'); const nl = s.proc.pid;
  const t2 = texgenStatus(s, rec(oldLauncher + 100000, oldLauncher, 17e9), now); ok(t2.starting && !t2.stopped && !t2.loaded, 'old PID record after respawn is ignored (starting, not "not started")');
  const t3 = texgenStatus(s, { ...rec(nl + 100000, nl, 0.4e9), loaded: false }, now); ok(t3.rssBytes === 0.4e9 && !t3.loaded && !t3.starting, 'new PID record is read right after the respawn');
  ok(texgenStatus(s, { ...rec(nl + 100000, nl, 1e9), ts: now - 10 }, now).starting, 'stale record from the current child is not trusted');

  // ---- Retry recycle: partial result + continueRetries -> restart -> remaining retries, same seeds and attempt numbers.
  const g0 = await s.run('generate', { seed: 10, retries: 6, goodSeed: 15, allowContinue: true });
  ok(!!g0.continueRetries && g0.seedTries.length === 2, 'service ends the request early with the partial and a continue marker');
  const logs = []; s.log = (m) => logs.push(m);
  const pidBefore = s.proc.pid; const g = await continueRetries(s, { seed: 10, retries: 6, goodSeed: 15, chainId: 'gTEST' }, g0);
  ok(g.ok && !g.continueRetries && g.card === 15, 'one job: final card comes from the continued retries');
  ok(JSON.stringify(g.seedTries.map((x) => x.seed)) === JSON.stringify([10, 11, 12, 13, 14, 15]) && g.seedTries.every((x, i) => x.n === i), 'same seeds and attempt numbering across restarts');
  ok(g.serviceRestarts === 2 && new Set(g.seedTries.map((x) => x.pid)).size === 3 && s.proc.pid !== pidBefore, 'each continuation ran in a fresh process');
  ok(g.seedTries.slice(2).every((x) => x.chain === 'gTEST' && x.gotLeak === 1.5 * 2 ** 30), 'chain id and the measured leak are passed to every continuation');
  const sum = logs.find((l) => l.startsWith('chain summary [gTEST]')) || '';
  ok(/6 attempt\(s\)/.test(sum) && /#0 seed 10 fail/.test(sum) && /#5 seed 15 ok/.test(sum) && /2 service restart\(s\) across 3 process\(es\)/.test(sum) && /result seed/.test(sum), 'one texgen.log summary covers the whole chain: ' + sum.slice(0, 90));
  ok(logs.filter((l) => l.startsWith('retry recycle [gTEST]')).length === 2, 'each recycle is logged with the chain id and its reason');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'texgen.cjs'), 'utf8');
  ok(!/grew over 2 GB/.test(src) && src.includes('memory recycle [') && src.includes("ri.reason || 'memory safeguard'"), 'main recycle log prints the actual safety reason, not a fixed RSS-growth claim');
  const s3 = mk(); const p0 = await s3.run('generate', { seed: 1, retries: 6, goodSeed: 99 }); process.env.FAKE_FAILCONT = '1';
  await s3.restart('env'); const p1 = await s3.run('generate', { seed: 1, retries: 6, goodSeed: 99 }); const f = await continueRetries(s3, { seed: 1, retries: 6, goodSeed: 99 }, p1);
  ok(f.card === p1.card && /failed after the service restart: boom/.test(f.error) && !f.continueRetries, 'failed continuation keeps the last card and reports an error');
  delete process.env.FAKE_FAILCONT; await s3.restart('end'); void p0;

  process.env.FAKE_IGNORE = '1'; const s2 = mk();
  await s2.run('ping'); const k = await s2.restart('hung'); ok(k.killed && !s2.proc, 'hung child is killed after the timeout (own process tree only)');
  delete process.env.FAKE_IGNORE;
  await s.restart('end');
  console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
})();
