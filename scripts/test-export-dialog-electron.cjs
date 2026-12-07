'use strict';
/**
 * 0.1.68 headless driver for the real Electron app's missing-texture dialog (Cancel / Export anyway).
 * Starts the built app (dist/ + electron/main.cjs) with TL_TEST_HOOK=1 and --remote-debugging-port, then drives
 * window.__tlTest over the DevTools protocol: open a scratch project + the Trees tab, open the dialog, click the real
 * Cancel and Export anyway buttons.
 * Needs a display: run under xvfb-run on Linux (CI / the agent box). It opens a window, so it is NOT run on Darcy's PC.
 *   xvfb-run -a node scripts/test-export-dialog-electron.cjs [path-to-electron]
 */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const appDir = path.join(__dirname, '..');
const electronBin = process.argv[2] ? path.resolve(process.argv[2]) : require(path.join(appDir, 'node_modules', 'electron'));
const port = 9300 + Math.floor(Math.random() * 500);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-e2e-'));
const env = { ...process.env, TL_TEST_HOOK: '1', XDG_CONFIG_HOME: path.join(tmp, 'config'), APPDATA: path.join(tmp, 'appdata'), HOME: path.join(tmp, 'home') };
fs.mkdirSync(env.HOME, { recursive: true });
const child = spawn(electronBin, [appDir, `--remote-debugging-port=${port}`, '--no-sandbox', '--disable-gpu'], { env, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (d) => (out += d));
child.stderr.on('data', (d) => (out += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (u) => new Promise((res, rej) => http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(500);
    try {
      target = (await getJson(`http://127.0.0.1:${port}/json`)).find((t) => t.type === 'page');
    } catch { /* not up yet */ }
  }
  assert.ok(target, `no renderer page on the DevTools port\n${out}`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } };
  const ev = (expr) => new Promise((res, rej) => {
    const n = ++id;
    pending.set(n, (msg) => (msg.result && msg.result.exceptionDetails ? rej(new Error(JSON.stringify(msg.result.exceptionDetails).slice(0, 600))) : res(msg.result && msg.result.result && msg.result.result.value)));
    ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  });
  const waitFor = async (expr, what, tries = 60) => {
    for (let i = 0; i < tries; i++) { if (await ev(expr)) return; await sleep(250); }
    throw new Error(`timed out waiting for ${what}; status: ${await ev('window.__tlTest && window.__tlTest.status && window.__tlTest.status()')}`);
  };
  await waitFor('!!(window.__tlTest && window.__tlTest.openProject)', 'test hook');
  const lib = path.join(tmp, 'Rock Projects');
  await ev(`window.rockStudio.setLibraryRoot(${JSON.stringify(lib)})`);
  const proj = await ev(`window.rockStudio.createProject({ name: 'Dialog Test' }).then((r) => r.projectDir)`);
  assert.ok(proj && fs.existsSync(proj), `project created (${proj})`);
  await ev(`window.__tlTest.openProject(${JSON.stringify(proj)})`);
  await waitFor(`window.__tlTest.projectDir() === ${JSON.stringify(proj)}`, 'project open');
  await ev('window.__tlTest.openTrees()');
  await waitFor('!!window.__tlTest.treeDialog', 'Trees tab (TreeWorkspace hook)');
  const missing = [{ key: 'bark_texture', role: 'bark albedo', path: '/nowhere/bark.png', reason: 'file not found' }];
  // Cancel
  await ev(`window.__tlTest.showMissingDialog('export', ${JSON.stringify(missing)}, { name: 'dialogtest_01', overwrite: true })`);
  await waitFor('!!document.querySelector(\'[role="alertdialog"][aria-label="Missing textures"]\')', 'dialog rendered');
  const txt = await ev('document.querySelector(\'[role="alertdialog"]\').innerText');
  assert.ok(/1 texture file\(s\) missing/.test(txt) && /bark albedo/.test(txt), `dialog text: ${txt}`);
  assert.strictEqual(await ev('!!document.querySelector(\'[data-testid="tl-missing-leaf-warning"]\')'), false, 'no leaf warning when only bark is missing');
  assert.strictEqual(await ev('window.__tlTest.clickCancel()'), true, 'Cancel button found and clicked');
  await waitFor('window.__tlTest.treeDialog() === null && !document.querySelector(\'[role="alertdialog"]\')', 'dialog closed by Cancel');
  assert.deepStrictEqual(await ev('window.__tlTest.treeCalls()'), [], 'Cancel starts no export');
  // Export anyway
  await ev(`window.__tlTest.showMissingDialog('export', ${JSON.stringify(missing)}, { name: 'dialogtest_01', overwrite: true })`);
  await waitFor('!!document.querySelector(\'[data-testid="tl-missing-export-anyway"]\')', 'dialog rendered again');
  const disabled = await ev('document.querySelector(\'[data-testid="tl-missing-export-anyway"]\').disabled');
  assert.strictEqual(disabled, false, 'Export anyway enabled');
  assert.strictEqual(await ev('window.__tlTest.clickExportAnyway()'), true, 'Export anyway clicked');
  await waitFor('window.__tlTest.treeCalls().length > 0', 'export started');
  const calls = await ev('window.__tlTest.treeCalls()');
  assert.deepStrictEqual(calls[0], { fn: 'export', allowMissing: true, opts: { name: 'dialogtest_01', overwrite: true } }, `Export anyway re-runs export with allowMissingTextures (${JSON.stringify(calls)})`);
  // preview dialog: Export anyway -> preview with allowMissing
  await ev(`window.__tlTest.showMissingDialog('preview', ${JSON.stringify(missing)})`);
  await waitFor('!!document.querySelector(\'[data-testid="tl-missing-export-anyway"]\') && !document.querySelector(\'[data-testid="tl-missing-export-anyway"]\').disabled', 'preview dialog', 120);
  await ev('window.__tlTest.clickExportAnyway()');
  await waitFor('window.__tlTest.treeCalls().some((c) => c.fn === "preview")', 'preview started');
  const pc = (await ev('window.__tlTest.treeCalls()')).find((c) => c.fn === 'preview');
  assert.strictEqual(pc.allowMissing, true, 'preview Export anyway passes allowMissing');
  // 0.1.69 leaf colour missing: thinner-crown warning in the dialog
  await ev('window.__tlTest.clickCancel()');
  await ev(`window.__tlTest.showMissingDialog('export', ${JSON.stringify([{ key: 'leaf_texture', role: 'leaf albedo', path: '/nowhere/leaf.png', reason: 'file not found' }])}, { name: 'dialogtest_01', overwrite: false })`);
  await waitFor('!!document.querySelector(\'[data-testid="tl-missing-leaf-warning"]\')', 'leaf warning');
  const lw = await ev('document.querySelector(\'[data-testid="tl-missing-leaf-warning"]\').innerText');
  assert.ok(/procedural leaves/.test(lw) && /noticeably thinner/.test(lw), `leaf warning text: ${lw}`);
  await ev('window.__tlTest.clickCancel()');
  // 0.1.69 failed-run retention IPC in the real main process
  const g0 = await ev('window.rockStudio.failedRunsGet()');
  assert.ok(g0.ok && g0.keep === 3, `default keep 3 (${JSON.stringify(g0)})`);
  const s0 = await ev('window.rockStudio.failedRunsSetKeep(0)');
  assert.ok(s0.ok && s0.keep === 0 && (await ev('window.rockStudio.failedRunsGet()')).keep === 0, 'keep 0 (manual only) saved');
  const c0 = await ev('window.rockStudio.failedRunsClear()');
  assert.ok(c0.ok, 'Clear failed runs runs');
  ws.close();
  console.log(`test-export-dialog-electron: OK (real Electron app, headless: dialog rendered, Cancel closes it with no export, Export anyway re-runs export / preview with allowMissingTextures, leaf warning, failed-run keep/clear IPC)`);
}
main()
  .catch((e) => { console.error(e.stack || e); console.error(out.slice(-3000)); process.exitCode = 1; })
  .finally(() => { try { child.kill(); } catch { /* gone */ } });
