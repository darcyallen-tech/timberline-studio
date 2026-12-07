/* Phase 1 UX: New Project typing, species picker filters, library multi-assign, generator Save to.
   node scripts/test-ux-phase1.cjs
   CPU only. No Electron window. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');
const Module = require('module');
const eb = require('esbuild');

const out = path.resolve('.backups/ux_phase1_tests');
fs.mkdirSync(out, { recursive: true });
let n = 0;
const ok = (v, m) => { assert(v, m); n++; };
const R = require('react');
const stub = {
  ...R,
  useState(v) {
    const i = thisCursor();
    if (!(i in cells())) cells()[i] = typeof v === 'function' ? v() : v;
    return [cells()[i], (next) => { cells()[i] = typeof next === 'function' ? next(cells()[i]) : next; }];
  },
  useRef(v) {
    const i = thisCursor();
    if (!(i in cells())) cells()[i] = { current: v };
    return cells()[i];
  },
  useEffect(f) { effects().push(f); },
  useMemo: (f) => f(),
  useCallback: (f) => f,
};
let active = { cells: [], cursor: 0, effects: [] };
const cells = () => active.cells;
const effects = () => active.effects;
const thisCursor = () => active.cursor++;
function resetRender() { active = { cells: [], cursor: 0, effects: [] }; }
function walk(node, f) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((x) => walk(x, f)); return; }
  f(node);
  walk(node.props?.children, f);
}
function text(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(text).join('');
  return typeof node === 'object' ? text(node.props?.children) : String(node);
}
function find(tree, pred) {
  let hit;
  walk(tree, (node) => { if (!hit && pred(node)) hit = node; });
  assert(hit, 'control not found');
  return hit;
}
function load(entry, file, extra) {
  eb.buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    outfile: path.join(out, file),
  });
  const old = Module._load;
  Module._load = function (id, ...a) {
    if (id === 'react') return stub;
    if (id === 'react-dom') return { createPortal: (v) => v };
    return old.call(this, id, ...a);
  };
  try { return require(path.join(out, file)); }
  finally { Module._load = old; }
}

const disk = new Map();
global.localStorage = { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, v) };
global.window = {
  localStorage: global.localStorage,
  dispatchEvent() {},
  addEventListener() {},
  removeEventListener() {},
};
global.document = { activeElement: null, body: {} };

// --- New Project typing ---
const created = [];
let closed = 0;
const Modal = load('src/components/NewProjectModal.tsx', 'new-project.cjs').default;
let props = { libraryRoot: path.join(os.tmpdir(), 'library'), onClose: () => { closed++; }, onCreate: async ({ name }) => { created.push(name); } };
let tree;
function renderModal() { active.cursor = 0; active.effects = []; tree = Modal(props); return tree; }
renderModal();
let input = find(tree, (node) => node.type === 'input' && node.props['aria-label'] === 'Project name');
ok(input.props.value === 'Terrain', 'name field starts with the suggested project name');
ok(input.props.style.userSelect === 'text' && input.props.style.WebkitUserSelect === 'text', 'project name field forces text selection');
let prevented = 0;
input.props.onKeyDown({ key: 'w', stopPropagation() {}, preventDefault() { prevented++; } });
ok(prevented === 0, 'letter keydown is not swallowed');
input.props.onKeyDown({ key: 'Backspace', stopPropagation() {}, preventDefault() { prevented++; } });
ok(prevented === 0, 'Backspace is not swallowed');
input.props.onChange({ target: { value: 'Coastal rocks' } });
renderModal();
input = find(tree, (node) => node.type === 'input' && node.props['aria-label'] === 'Project name');
ok(input.props.value === 'Coastal rocks', 'typing updates the project name');
input.props.onChange({ target: { value: 'Coastal rock' } });
renderModal();
input = find(tree, (node) => node.type === 'input' && node.props['aria-label'] === 'Project name');
ok(input.props.value === 'Coastal rock', 'Backspace editing keeps the shorter name');
const form = find(tree, (node) => node.type === 'form');
form.props.onSubmit({ preventDefault() {} });
ok(created.length === 1 && created[0] === 'Coastal rock', 'Enter submits the typed project name');
input.props.onKeyDown({ key: 'Escape', stopPropagation() {}, preventDefault() { prevented++; } });
ok(closed === 1 && prevented === 1, 'Escape cancels the New Project dialog');

const css = fs.readFileSync('src/styles/global.css', 'utf8');
ok(/input,\s*\r?\ntextarea,\s*\r?\nselect,[\s\S]*?user-select:\s*text;[\s\S]*?-webkit-user-select:\s*text;/.test(css), 'text fields override the shell user-select:none rule');
ok(/\.tp-slot-tools\s*\{[^}]*flex-wrap:\s*wrap/.test(css), 'texture slot actions wrap instead of clipping Strand atlas');

const keysFile = path.join(out, 'keys.cjs');
eb.buildSync({
  stdin: {
    contents: "import { isTypingTarget } from './Controls';\nimport { isShortcutsKey } from './ShortcutsOverlay';\nexport { isTypingTarget, isShortcutsKey };\n",
    loader: 'ts',
    resolveDir: path.resolve('src/components'),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  outfile: keysFile,
});
const keys = require(keysFile);
const field = { tagName: 'INPUT', isContentEditable: false, closest: (sel) => (String(sel).includes('modal') ? {} : null) };
global.document.activeElement = field;
const letter = { key: 'p', ctrlKey: false, metaKey: false, altKey: false, repeat: false, target: field };
ok(keys.isTypingTarget(letter) && !keys.isShortcutsKey(letter), 'a focused project-name field is not a global shortcut');
ok(!keys.isShortcutsKey({ ...letter, key: '?' }), 'question mark while typing does not open shortcuts');

// --- multi-select Add from Library ---
resetRender();
const { SetPicker } = load('src/components/TexturePanel.tsx', 'picker.cjs');
const { assignSpeciesTexture, readSpeciesTextureAssignments } = load('src/lib/speciesTextureAssignments.ts', 'store.cjs');
const barkA = { id: 'Gen/willow-bark-a', name: 'Willow bark generated', kind: 'library', folder: 'Gen', albPath: 'a.png' };
const barkB = { id: 'Gen/willow-bark-b', name: 'Willow bark 2', kind: 'library', folder: 'Gen', albPath: 'b.png' };
const leafTex = { id: 'Gen/weepingwillow_leaf', name: 'weepingwillow_leaf', kind: 'library', folder: 'Gen', albPath: 'leaf.png' };
const otherBark = { id: 'pnw:BigleafMaple/bark1', name: 'BigleafMaple bark 1', kind: 'library', species: 'BigleafMaple', slot: 'bark', albPath: 'maple.png' };
const spec = { id: 'bark', label: 'Bark', accept: 'opaque', maps: ['alb'], emptyLabel: 'Procedural (exporter)' };
let assigned = [];
let picker;
const pickerProps = () => ({
  spec,
  sets: [barkA, barkB, leafTex, otherBark],
  value: null,
  scope: {
    label: 'Weeping Willow',
    test: (s) => s.id === barkA.id,
    allTest: (s) => s.slot !== 'leaf' && !/leaf/.test(s.name),
  },
  libraryAdd: {
    speciesLabel: 'Weeping Willow bark',
    slot: 'bark',
    assignedIds: [],
    onAssign: (sets) => {
      assigned = sets.map((s) => s.id);
      for (const set of sets) assignSpeciesTexture('weepingwillow', 'bark', set);
    },
  },
  onPick() {},
  onClose() {},
});
function renderPicker() { active.cursor = 0; active.effects = []; picker = SetPicker(pickerProps()); }
renderPicker();
find(picker, (node) => node.type === 'button' && text(node.props.children) === '+ Add from Library').props.onClick();
renderPicker();
const labels = [];
walk(picker, (node) => { if (node.type === 'input' && node.props.type === 'checkbox') labels.push(node.props['aria-label']); });
ok(labels.includes('Library texture Willow bark generated') && labels.includes('Library texture Willow bark 2'), 'Add from Library lists generated bark textures');
ok(!labels.includes('Library texture weepingwillow_leaf') && !labels.some((l) => l.includes('BigleafMaple')), 'Add from Library hides foliage and PNW packs');
for (const label of ['Library texture Willow bark generated', 'Library texture Willow bark 2']) {
  find(picker, (node) => node.type === 'input' && node.props['aria-label'] === label).props.onChange();
}
renderPicker();
const assignBtn = find(picker, (node) => node.type === 'button' && text(node.props.children) === 'Assign selected');
ok(!assignBtn.props.disabled, 'two selected library textures can be assigned together');
assignBtn.props.onClick();
const saved = readSpeciesTextureAssignments();
ok(assigned.length === 2 && saved.weepingwillow.bark.variants.map((v) => v.setId).join(',') === 'Gen/willow-bark-a,Gen/willow-bark-b', 'multi-select assigns both sets by id and does not copy files');
ok(saved.weepingwillow.bark.defaultSetId === 'Gen/willow-bark-a' && !saved.weepingwillow.leaf, 'first assigned bark becomes the default and foliage is untouched');

// --- generator Save to… ---
resetRender();
let saves = 0;
let assetAssigns = [];
const heard = [];
global.window.addEventListener = (type, fn) => { if (type === 'timberline:asset-texture-target') heard.push(fn); };
global.window.dispatchEvent = (e) => { for (const fn of heard) fn(e); };
global.window.rockStudio = {
  saveTextureSet: async () => {
    saves++;
    return { id: 'Gen/saved-' + saves, name: 'Saved bark ' + saves, folder: 'Gen', kind: 'library', albPath: 'saved-' + saves + '.png', dir: '/tmp/saved' };
  },
};
let code = fs.readFileSync('src/components/TextureGenPanel.tsx', 'utf8').replace(/\r\n/g, '\n');
const marker = '  return (\n    <div ref={pageRef}';
assert(code.includes(marker), 'generator return marker');
code = code.replace(marker, '  globalThis.__uxGen={setCur,setSaveName,saveToLibrary,saved,err,setSaveTargetKind,setSaveSpecies,setSaveTreeSlot,setDeadwoodMode};\n' + marker);
const panelFile = path.join(out, 'panel.cjs');
eb.buildSync({ stdin: { contents: code, loader: 'tsx', resolveDir: path.resolve('src/components') }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic', loader: { '.css': 'empty' }, outfile: panelFile });
const oldLoad = Module._load;
Module._load = function (id, ...a) { return id === 'react' ? stub : oldLoad.call(this, id, ...a); };
let Panel;
try { Panel = require(panelFile).default; }
finally { Module._load = oldLoad; }
let biomeAssigns = 0;
let genProps = { collectionDir: 'test', onAssignAsset: async (kind, set) => { assetAssigns.push([kind, set.id]); }, biomeTarget: { collectionId: 'c', collectionName: 'Coastal', slotId: 's', slotLabel: 'Bedrock', requestKey: 1, scope: 'local' }, onSaveAndAssign: async () => { biomeAssigns++; } };
let genTree;
function renderGen() { active.cursor = 0; active.effects = []; genTree = Panel(genProps); return global.__uxGen; }
const result = { seed: 7, albedo: { png: 'albedo.png' }, urls: { mga: 'data:image/png;base64,aA==' }, maps: Object.fromEntries(['normal', 'roughness', 'ao', 'height', 'mga'].map((k) => [k, { png: k + '.png' }])), seam: { ok: true, ratio: 1, detail: { vertical: { dE: 0 }, horizontal: { dE: 0 } }, segments: { vertical: [], horizontal: [] } } };
(async () => {
  let g = renderGen();
  g.setCur(result);
  g.setSaveName('Willow bark');
  g = renderGen();
  await g.saveToLibrary();
  g = renderGen();
  ok(saves === 1 && g.saved.ok && g.saved.text.includes('Nothing assigned automatically'), 'Library only keeps the existing save and assigns nothing');
  const beforeSpecies = disk.get('timberline.tree-textures.v1');
  g.setSaveTargetKind('tree');
  g.setSaveSpecies('weepingwillow');
  g.setSaveTreeSlot('bark');
  g = renderGen();
  ok(text(genTree).includes('Save & assign to Weeping Willow bark'), 'Save to Tree shows the species and slot on the button');
  await g.saveToLibrary();
  g = renderGen();
  const afterTree = readSpeciesTextureAssignments();
  ok(saves === 2 && afterTree.weepingwillow.bark.variants.some((v) => v.setId === 'Gen/saved-2') && g.saved.text.includes('nothing was copied again'), 'Save to Tree assigns the saved library set without another copy');
  g.setSaveTargetKind('rock');
  g = renderGen();
  await g.saveToLibrary();
  g = renderGen();
  const targets = JSON.parse(disk.get('timberline.asset-texture-targets.v1'));
  ok(saves === 3 && targets.rock.setId === 'Gen/saved-3' && assetAssigns.at(-1)[0] === 'rock' && assetAssigns.at(-1)[1] === 'Gen/saved-3', 'Save to Rock records the library id and notifies the rock bench');
  g.setSaveTargetKind('deadwood');
  g.setDeadwoodMode('stump');
  g = renderGen();
  await g.saveToLibrary();
  const targets2 = JSON.parse(disk.get('timberline.asset-texture-targets.v1'));
  ok(saves === 4 && targets2.stump.setId === 'Gen/saved-4' && targets2.rock.setId === 'Gen/saved-3', 'Save to Stump stores a reference and keeps the rock target');
  const speciesAfterAssets = disk.get('timberline.tree-textures.v1');
  g.setCur({ ...result, foliage: true });
  g.setSaveTargetKind('tree');
  g.setSaveSpecies('weepingwillow');
  g.setSaveTreeSlot('leaf');
  g = renderGen();
  await g.saveToLibrary();
  g = renderGen();
  ok(saves === 4 && g.err.includes('Re-clean') && disk.get('timberline.tree-textures.v1') === speciesAfterAssets, 'foliage save still refuses a missing alpha cleanup and does not assign');
  g.setCur(result);
  g.setSaveTargetKind('tree');
  g.setSaveSpecies('weepingwillow');
  g = renderGen();
  await g.saveToLibrary(true);
  g = renderGen();
  ok(biomeAssigns === 1 && saves === 4 && disk.get('timberline.tree-textures.v1') === speciesAfterAssets && g.saved.ok && g.saved.text.includes('Coastal'), 'biome Save & Assign ignores Save to and does not write a species assignment');
  ok(beforeSpecies !== speciesAfterAssets, 'the tree assignment was a real store write before the asset and biome checks');
  console.log('PASS', n, 'new-project typing, picker filters via css, multi-assign, generator Save to');
})().catch((e) => { console.error(e); process.exitCode = 1; });
