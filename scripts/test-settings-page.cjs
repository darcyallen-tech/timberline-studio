/* Settings is a full-page sectioned view and keeps every path, model, and failed-run control.
   node scripts/test-settings-page.cjs
   CPU only. No Electron window. */
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const eb = require('esbuild');
const React = require('react');

const out = path.resolve('.backups/settings_page_tests');
fs.mkdirSync(out, { recursive: true });
let n = 0;
const ok = (v, m) => { assert.equal(Boolean(v), true, m); n++; };
const stacks = new Map();
let stack = null;
const effects = [];
function freshStacks() { stacks.clear(); effects.length = 0; }
const stub = {
  ...React,
  useState(v) {
    const mine = stack;
    const i = mine.cursor++;
    if (!(i in mine.cells)) mine.cells[i] = typeof v === 'function' ? v() : v;
    return [mine.cells[i], (next) => { mine.cells[i] = typeof next === 'function' ? next(mine.cells[i]) : next; }];
  },
  useRef(v) {
    const mine = stack;
    const i = mine.cursor++;
    if (!(i in mine.cells)) mine.cells[i] = { current: v };
    return mine.cells[i];
  },
  useEffect(f, deps) { effects.push({ f, deps }); },
  useMemo: (f) => f(),
  useCallback: (f) => f,
};
const listeners = { keydown: [] };
const calls = [];
const models = {
  ok: true,
  useCases: {
    foliage: { label: 'Default foliage model', suggested: 'flux2-klein-4b' },
    surface: { label: 'Default surface model', suggested: 'sd15' },
  },
  models: [
    { id: 'sd15', name: 'Stable Diffusion 1.5', runner: 'sd15', sizeGB: 4.27, vramGB: 4, licence: 'CreativeML Open RAIL-M', path: 'sd15', installed: true, removable: false, diskBytes: 4.2e9, suggestedFor: ['surface'], capabilities: { t2i: true, reference: false, tile: true, controlnet: true }, notes: 'fp16 checkpoint' },
    { id: 'flux2-klein-4b', name: 'FLUX.2 [klein] 4B', runner: 'klein', sizeGB: 8.1, vramGB: 10, licence: 'Apache-2.0', path: 'flux2-klein-4b', installed: false, source: { type: 'hf', repo: 'black-forest-labs/FLUX.2-klein-4B' }, suggestedFor: ['foliage'], capabilities: { t2i: true, reference: true, referenceVia: 'image', tile: true, controlnet: false }, notes: 'bf16 distilled' },
    { id: 'moss', name: 'MOSS-Image SFT', runner: 'moss', sizeGB: 16, vramGB: 12, licence: 'Apache-2.0', path: 'models/moss', installDir: path.join(os.tmpdir(), 'models', 'moss'), externalWeights: true, installed: true, removable: true, diskBytes: 16e9, loraInstalled: false, suggestedFor: [], capabilities: { t2i: true, reference: false, tile: false, controlnet: false }, memory: { ramTotalMinGB: 24, ramTotalGB: 32, ramFreeGB: 24, loadRamGB: 22, ceilingPct: 80 }, notes: 'SFT weights plus the 8-step DMD LoRA' },
  ],
};
global.localStorage = { getItem: () => null, setItem() {} };
global.window = {
  localStorage: global.localStorage,
  rockStudio: {
    texgenRun: async (cmd, args) => { calls.push({ cmd, args }); return cmd === 'models' ? models : { ok: true }; },
    failedRunsGet: async () => ({ ok: true, keep: 3, total: 2 }),
    failedRunsSetKeep: async (keep) => ({ ok: true, keep }),
    failedRunsClear: async () => ({ ok: true, removed: 2 }),
    selectFile: async () => 'C:/Blender/blender.exe',
    selectFolder: async () => 'D:/Rock_GN_Proof',
    sysStats: async () => null,
  },
  addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
  removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((item) => item !== fn); },
  dispatchEvent() {},
  setInterval: () => 0,
  clearInterval() {},
};
const file = path.join(out, 'settings.cjs');
eb.buildSync({ entryPoints: ['src/components/SettingsModal.tsx'], bundle: true, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic', loader: { '.css': 'empty' }, outfile: file });
const old = Module._load;
Module._load = function (id, ...args) { return id === 'react' ? stub : old.call(this, id, ...args); };
let Settings;
try { Settings = require(file); }
finally { Module._load = old; }
const Page = Settings.default;

let closed = 0;
let saved = null;
let rootSaved = null;
const project = { name: 'PNW', created: '2026-01-01', blenderPath: 'C:/old/blender.exe', exportScriptPath: 'D:/old/Rock_GN_Proof' };
let props = {
  project,
  libraryRoot: path.join(os.tmpdir(), 'library'),
  section: 'paths',
  onClose: () => { closed++; },
  onSaveProject: (next) => { saved = next; },
  onSaveLibraryRoot: async (root) => { rootSaved = root; },
};
let tree;
const render = () => { effects.length = 0; tree = callWithStack('Settings', () => expand(Page(props))); return tree; };
const walk = (node, fn) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((item) => walk(item, fn)); return; }
  fn(node);
  walk(node.props?.children, fn);
};
const textOf = (node) => {
  if (node == null || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.props?.children);
  return String(node);
};
const find = (pred, message) => {
  let hit;
  walk(tree, (node) => { if (!hit && pred(node)) hit = node; });
  assert.ok(hit, message || 'control not found');
  return hit;
};
const hasText = (needle) => {
  let hit = false;
  walk(tree, (node) => { if (textOf(node) === needle || (typeof node.props?.children === 'string' && node.props.children.includes(needle))) hit = true; });
  if (hit) return true;
  return textOf(tree).includes(needle);
};
const click = (label) => find((node) => node.type === 'button' && textOf(node.props.children).replace(/\s+/g, ' ').trim() === label, label).props.onClick();
const seenEffects = new Map();
function flush() {
  const pending = effects.splice(0);
  for (const effect of pending) {
    const id = String(effect.f);
    const dep = JSON.stringify(effect.deps ?? null);
    if (seenEffects.get(id) === dep) continue;
    seenEffects.set(id, dep);
    effect.f();
  }
}
function callWithStack(name, fn) {
  let mine = stacks.get(name);
  if (!mine) { mine = { cells: [], cursor: 0 }; stacks.set(name, mine); }
  mine.cursor = 0;
  const prev = stack;
  stack = mine;
  try { return fn(); }
  finally { stack = prev; }
}
function expand(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return node;
  if (Array.isArray(node)) return node.map((item) => expand(item, depth));
  if (typeof node.type === 'symbol') return expand(node.props?.children, depth);
  if (typeof node.type === 'function') {
    const name = node.type.displayName || node.type.name || `child-${depth}`;
    return expand(callWithStack(name, () => node.type(node.props || {})), depth + 1);
  }
  if (!node.props) return node;
  return { ...node, props: { ...node.props, children: expand(node.props.children, depth) } };
}

const css = fs.readFileSync('src/styles/global.css', 'utf8');
ok(/\.settings-page\s*\{[^}]*position:\s*fixed/.test(css), 'settings page is a full-screen layer');
ok(/\.settings-nav\b/.test(css) && /\.settings-model-grid\b/.test(css) && /\.settings-model-card\b/.test(css), 'section nav and model cards are styled');
ok(!/\.settings-page\s*\{[^}]*width:\s*min\(440px/.test(css), 'the settings page is not the narrow dialog width');

const settled = () => new Promise((resolve) => setImmediate(resolve));
(async () => {
render();
flush();
await settled();
render();
ok(find((node) => node.props?.['data-testid'] === 'settings-page').props.role === 'dialog', 'settings exposes a dialog landmark');
ok(hasText('Paths & Environment') && hasText('Texture Models') && hasText('Exports & Maintenance'), 'three sections are in the nav');
ok(find((node) => node.type === 'button' && textOf(node.props.children) === 'Paths & Environment').props['aria-current'] === 'page', 'paths opens selected');
ok(find((node) => node.type === 'input' && node.props['aria-label'] === 'Projects library root').props.value === path.join(os.tmpdir(), 'library'), 'library root is editable');
ok(find((node) => node.type === 'input' && node.props['aria-label'] === 'Blender executable').props.value === 'C:/old/blender.exe', 'blender path is editable');
ok(find((node) => node.type === 'input' && node.props['aria-label'] === 'Rock export folder').props.value === 'D:/old/Rock_GN_Proof', 'Rock export folder is editable');
ok(hasText('project.json') && hasText('user-level'), 'path storage hint is kept');
ok(!hasText('Stable Diffusion 1.5') && !hasText('Failed export runs'), 'other sections are not stacked on the paths page');

click('Texture Models');
render();
flush();
await settled();
render();
ok(find((node) => node.type === 'button' && textOf(node.props.children) === 'Texture Models').props['aria-current'] === 'page', 'models section is current');
ok(hasText('Stable Diffusion 1.5') && hasText('FLUX.2 [klein] 4B') && hasText('MOSS-Image SFT'), 'the three texture models are shown');
ok(find((node) => node.type === 'select' && node.props['aria-label'] === 'Default model for foliage'), 'foliage default selector remains');
ok(find((node) => node.type === 'select' && node.props['aria-label'] === 'Default model for surface'), 'surface default selector remains');
ok(hasText('Download') && hasText('Remove') && hasText('Download 8-step LoRA'), 'install, remove, and LoRA actions remain');
ok(hasText('4.27 GB') && hasText('about 10 GB') && hasText('CreativeML Open RAIL-M') && hasText('Apache-2.0'), 'size, VRAM, and licence stay on the cards');
ok(hasText('texgen/sd15') && hasText(path.join(os.tmpdir(), 'models', 'moss')), 'model paths stay on the cards');
ok(hasText('fp16 checkpoint') && hasText('8-step DMD LoRA') && hasText('MOSS-Image needs'), 'notes and the RAM requirement stay');
ok(hasText('native tiling') && hasText('reference photo') && hasText('silhouettes (ControlNet)'), 'capability notes stay');
ok(!hasText('Projects library root'), 'path fields are not mixed into the models section');

click('Exports & Maintenance');
render();
flush();
await settled();
render();
ok(find((node) => node.type === 'select' && node.props['aria-label'] === 'Failed runs to keep'), 'failed-run retention selector remains');
ok(hasText('Clear failed runs (2)') && hasText('Manual only (never auto-delete)') && hasText('Keep newest 3 (default)'), 'clear control and retention choices remain');
ok(hasText('last_failed') && hasText('exports\\.staging'), 'the failed-run explanation remains');

const keep = find((node) => node.type === 'select' && node.props['aria-label'] === 'Failed runs to keep');
keep.props.onChange({ target: { value: '1' } });
ok(calls.filter((c) => c.cmd === 'models').length >= 1, 'opening models still calls the model registry');

click('Paths & Environment');
render();
const blender = find((node) => node.type === 'input' && node.props['aria-label'] === 'Blender executable');
blender.props.onChange({ target: { value: 'C:/Blender/blender.exe' } });
render();
const browse = find((node) => node.type === 'button' && textOf(node.props.children) === 'Browse' && node.props.onClick);
browse.props.onClick();
click('Save');
ok(saved && saved.blenderPath === 'C:/Blender/blender.exe' && saved.exportScriptPath === 'D:/old/Rock_GN_Proof' && saved.name === 'PNW', 'Save still writes blender and Rock_GN_Proof onto the project');

click('Back');
ok(closed === 1, 'Back closes settings');
click('Cancel');
ok(closed === 2, 'Cancel still closes settings');
const escape = listeners.keydown.at(-1);
let prevented = 0;
escape({ key: 'Escape', preventDefault() { prevented++; }, stopPropagation() {} });
ok(closed === 3 && prevented === 1, 'Escape closes settings');

freshStacks();
seenEffects.clear();
props = { ...props, section: 'models' };
render();
ok(find((node) => node.type === 'button' && textOf(node.props.children) === 'Texture Models').props['aria-current'] === 'page', 'Settings > Models opens the Texture Models section');
ok(!hasText('Blender executable'), 'a models hint does not land on the path form');

console.log('PASS', n, 'settings page sections and preserved controls');
})().catch((err) => { console.error(err); process.exitCode = 1; });
