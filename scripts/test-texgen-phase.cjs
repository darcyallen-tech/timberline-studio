'use strict';
// Negative-prompt editing, batch plans, slot gallery, and preview pan. CPU only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const eb = require('esbuild');
const ts = require('typescript');
const vm = require('node:vm');

let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };

function loadTs(rel) {
  const srcPath = path.join(__dirname, '..', rel);
  const compiled = ts.transpileModule(fs.readFileSync(srcPath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(compiled, { module: mod, exports: mod.exports, require, console, Math, Number, Object, Array, String, Boolean, Set, Map }, { filename: srcPath });
  return mod.exports;
}

const neg = loadTs('src/lib/mossNegatives.ts');
const batch = loadTs('src/lib/texgenBatch.ts');
const pan = loadTs('src/lib/previewPan.ts');

const ground = neg.defaultMossNegative('ground');
ok(neg.negativeHasForbiddenGroundTerm(ground) == null, `ground default stays clear of bark and foliage terms: ${ground}`);
for (const term of ['ground', 'curved trunk', 'cylinder', 'tree silhouette', 'leaves', 'branches']) {
  ok(!ground.toLowerCase().includes(term), `ground default does not contain "${term}"`);
}
ok(neg.defaultMossNegative('bark').includes('curved trunk') && neg.defaultMossNegative('bark').includes('leaves') && neg.defaultMossNegative('bark').includes('branches'), 'bark default keeps trunk and foliage avoids');
ok(neg.defaultMossNegative('foliage').includes('ground') && neg.defaultMossNegative('foliage').toLowerCase().includes('leaves'), 'foliage default keeps its own avoids');
ok(!neg.NEG_GROUND.includes('curved trunk') && !neg.NEG_GROUND.includes('cylinder'), 'SD ground base drops bark-only trunk terms');

const seeds = batch.distinctSeeds(4, 11, (() => { let n = 0; return () => 100 + (n++); })());
ok(seeds.join(',') === '11,100,101,102', 'batch seeds keep the requested seed first and then distinct values');
const quiet = batch.planBatchRuns({ count: 4, seeds, rewriteFirstOnly: true, rewriterEnabled: true, referenceAttached: true });
ok(quiet.length === 4 && quiet[0].useRewriter && quiet[0].useReference && quiet[0].progressLabel === 'Generating 1 / 4...', 'run 1 keeps the rewriter and reference');
ok(quiet.slice(1).every((run) => !run.useRewriter && !run.useReference), 'runs 2..N turn the rewriter and reference vision off');
ok(quiet[1].progressLabel === 'Generating 2 / 4...' && quiet[3].progressLabel === 'Generating 4 / 4...', 'batch progress names the current run');
const loud = batch.planBatchRuns({ count: 2, seeds: [1, 2], rewriteFirstOnly: false, rewriterEnabled: true, referenceAttached: true });
ok(loud.every((run) => run.useRewriter && run.useReference), 'turning the first-run switch off rewrites every run');
const single = batch.planBatchRuns({ count: 1, seeds: [7], rewriteFirstOnly: true, rewriterEnabled: true, referenceAttached: false });
ok(single.length === 1 && single[0].useRewriter && single[0].progressLabel === 'Generating\u2026', 'a single run still uses the rewriter and the original status');
const photo = 'D:/refs/beachsandtx.webp';
for (const firstOnly of [true, false]) {
  const off = batch.planBatchRuns({ count: 4, seeds, rewriteFirstOnly: firstOnly, rewriterEnabled: false, referenceAttached: true });
  ok(off.length === 4 && off.every((run) => {
    const args = batch.mossRunArgs(run, photo);
    return run.useRewriter === false && args.enhancer === false && args.reference == null;
  }), `rewriter off keeps enhancer and the reference out of every batch run (first-only ${firstOnly})`);
}
const gated = batch.planBatchRuns({ count: 4, seeds, rewriteFirstOnly: true, rewriterEnabled: false, referenceAttached: false });
ok(gated.every((run) => !run.useRewriter && !run.useReference && batch.mossRunArgs(run, photo).reference == null), 'first-run-only is ignored when the MOSS rewriter is off');
const kleinRef = batch.planBatchRuns({ count: 4, seeds, rewriteFirstOnly: true, rewriterEnabled: false, referenceAttached: true });
ok(kleinRef[0].useReference && kleinRef.slice(1).every((run) => !run.useReference), 'Klein first-run-only still limits a look reference');
ok(batch.mossRunArgs({ useRewriter: true, useReference: true }, photo).reference === photo && batch.mossRunArgs({ useRewriter: true, useReference: false }, photo).reference == null, 'a checked rewriter sends the photo only on runs that ask for it');

const rock = { id: 'a', slotKey: 'biome:coast:rock', seed: 1 };
const grass = { id: 'b', slotKey: 'biome:coast:grass', seed: 2 };
const rock2 = { id: 'c', slotKey: 'biome:coast:rock', seed: 3 };
const shots = batch.rememberShot(batch.rememberShot(batch.rememberShot([], rock), grass), rock2);
ok(batch.galleryForSlot(shots, 'biome:coast:rock').map((shot) => shot.seed).join(',') === '1,3', 'the gallery lists only the active slot');
ok(batch.galleryForSlot(shots, 'biome:coast:grass').length === 1 && batch.galleryForSlot(shots, 'standalone').length === 0, 'switching slots switches the gallery');
ok(batch.latestForSlot(shots, 'biome:coast:rock').seed === 3, 'the latest run for the slot is the default preview');
ok(batch.slotGalleryKey(null) === 'standalone' && batch.slotGalleryKey({ collectionId: 'coast', slotId: 'rock' }) === 'biome:coast:rock', 'standalone generations do not share a biome slot key');
const capped = [];
for (let i = 0; i < 33; i++) capped.push({ id: String(i), slotKey: 'standalone', seed: i });
const kept = batch.rememberShot(capped.slice(0, 32), capped[32]);
ok(kept.length === 32 && kept[0].seed === 1 && kept[kept.length - 1].seed === 32, 'the session gallery drops the oldest shot past the cap');

const centered = pan.clampPreviewPan({ x: 40, y: -20 }, 1, 400, 300, 720, 720);
ok(centered.x === 0 && centered.y === 0, 'zoom at 1 clears pan');
const clamped = pan.clampPreviewPan({ x: 5000, y: -5000 }, 2, 400, 300, 400, 300);
ok(clamped.x < 5000 && clamped.x > 0 && clamped.y < 0 && clamped.y > -5000, 'a zoomed pan stays on screen');
ok(clamped.x < 700 && Math.abs(clamped.y) < 500, 'the image cannot be dragged completely off the preview');

const out = path.resolve('.backups/texgen_phase_tests');
fs.mkdirSync(out, { recursive: true });
const React = require('react');
let slots = [];
let cursor = 0;
const stub = {
  ...React,
  useState(v) { const i = cursor++; if (!(i in slots)) slots[i] = typeof v === 'function' ? v() : v; return [slots[i], (x) => { slots[i] = typeof x === 'function' ? x(slots[i]) : x; }]; },
  useRef(v) { const i = cursor++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; },
  useMemo: (f) => f(),
  useCallback: (f) => f,
  useEffect() {},
};
global.localStorage = { getItem: () => null, setItem() {} };
global.window = { rockStudio: { texgenRun: async () => ({ ok: false, error: 'CPU test intercept' }) }, addEventListener() {}, removeEventListener() {} };
let panel = fs.readFileSync('src/components/TextureGenPanel.tsx', 'utf8').replace(/\r\n/g, '\n');
const marker = '  return (\n    <div ref={pageRef}';
assert.ok(panel.includes(marker));
panel = panel.replace(marker, '  globalThis.__phase = { mossNegative, setMossNegOverride, presetKey, batchCount, setBatchCount, rewriteFirstOnly, chooseModel, setModels, setStatus, attachMossReference, modelArgs, mossEnhancer, mossRef };\n' + marker);
const old = Module._load;
Module._load = function (id, ...args) { return id === 'react' ? stub : old.call(this, id, ...args); };
let Panel;
try {
  eb.buildSync({ stdin: { contents: panel, loader: 'tsx', resolveDir: path.resolve('src/components') }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic', outfile: path.join(out, 'panel.cjs') });
  Panel = require(path.join(out, 'panel.cjs')).default;
} finally { Module._load = old; }

const models = {
  ok: true,
  useCases: { surface: { suggested: 'sd15', label: 'Surfaces' }, foliage: { suggested: 'flux2-klein-4b', label: 'Foliage' } },
  models: [
    { id: 'sd15', name: 'Stable Diffusion 1.5', runner: 'sd15', installed: true },
    { id: 'moss', name: 'MOSS-Image', runner: 'moss', installed: true },
  ],
};
let tree;
const render = () => { cursor = 0; tree = Panel({ collectionDir: 'CPU-only' }); return global.__phase; };
const walk = (node, fn) => { if (!node || typeof node !== 'object') return; if (Array.isArray(node)) { node.forEach((item) => walk(item, fn)); return; } fn(node); walk(node.props?.children, fn); };
const text = (node) => { if (node == null || typeof node === 'boolean') return ''; if (Array.isArray(node)) return node.map(text).join(''); if (typeof node === 'string' || typeof node === 'number') return String(node); return text(node.props?.children); };
const find = (fn) => { let hit; walk(tree, (node) => { if (!hit && fn(node)) hit = node; }); assert.ok(hit, 'control not found'); return hit; };
const negativeBox = () => find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Negative prompt');

let ui = render();
ui.setModels(models);
ui.setStatus({ ok: true, gpu: 'Test GPU', torch: '0', models: { sd15: true } });
ui = render();
ui.chooseModel('moss');
ui = render();
const original = negativeBox().props.value;
ok(typeof original === 'string' && original.length > 20, 'MOSS standard shows a negative prompt');
ok(neg.negativeHasForbiddenGroundTerm(original) == null, `the visible ground negative does not contain forbidden terms: ${original}`);
const edited = original.replace('watermark', 'watermar');
negativeBox().props.onChange({ target: { value: edited } });
ui = render();
const after = negativeBox().props.value;
ok(after === edited, `backspace keeps the edited negative, got ${after}`);
ok((after.match(/worst quality/g) || []).length === 1, 'editing does not duplicate the MOSS prefix');
find((node) => node.type === 'button' && node.props['aria-label'] === 'Reset negative prompt').props.onClick();
ui = render();
ok(negativeBox().props.value === original, 'Reset restores the ground default negative');
find((node) => node.type === 'button' && text(node.props.children).trim() === 'Bark Surface').props.onClick();
ui = render();
ok(/curved trunk/.test(negativeBox().props.value) && /leaves/.test(negativeBox().props.value), 'bark surface restores the bark negative');
find((node) => node.type === 'button' && text(node.props.children).trim() === 'Ground Surface').props.onClick();
ui = render();
ok(neg.negativeHasForbiddenGroundTerm(negativeBox().props.value) == null, 'returning to ground drops the bark terms again');

ui.setBatchCount(4);
ui = render();
ok(find((node) => node.type === 'button' && text(node.props.children).trim() === 'x4').props['aria-pressed'] === true, 'batch x4 is selected');
find((node) => node.type === 'input' && node.props['aria-label'] === 'Prompt Rewriter').props.onChange({ target: { checked: true } });
ui = render();
const toggle = find((node) => node.type === 'input' && node.props['aria-label'] === 'Rewrite / ref on first run only');
ok(toggle.props.checked === true && toggle.props.disabled !== true, 'rewrite / ref on first run only defaults on for a batch');
ui.attachMossReference(photo);
ui = render();
find((node) => node.type === 'input' && node.props['aria-label'] === 'Prompt Rewriter').props.onChange({ target: { checked: false } });
ui = render();
const locked = find((node) => node.type === 'input' && node.props['aria-label'] === 'Rewrite / ref on first run only');
ok(locked.props.disabled === true, 'first-run-only is disabled when Prompt Rewriter is unchecked');
ok(ui.mossEnhancer === false && ui.mossRef.endsWith('beachsandtx.webp'), 'the reference photo stays attached after the rewriter is unchecked');
ok(ui.modelArgs().enhancer === false && ui.modelArgs().reference == null, 'generate args ignore the photo and first-run-only while the rewriter is off');
ok(ui.rewriteFirstOnly === true, 'the disabled checkbox keeps its value without applying it');
ok(find((node) => node.props && node.props['aria-label'] === 'Slot gallery'), 'the slot gallery sits beside the preview');
ok(/grab/.test(panel) && panel.includes('clampPreviewPan') && panel.includes('batchStop'), 'pan and batch cancel are wired into the generator');

console.log(`PASS ${checks} negative prompt, batch, gallery, and pan assertions; CPU only.`);
