'use strict';
// Biome tile-size sliders. CPU only. No Electron window, no game files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const eb = require('esbuild');

const out = path.resolve('.backups/biome_tile_slider_tests');
fs.mkdirSync(out, { recursive: true });

let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };

const React = require('react');
let cells = [];
let cursor = 0;
const stub = {
  ...React,
  useState(v) {
    const i = cursor++;
    if (!(i in cells)) cells[i] = typeof v === 'function' ? v() : v;
    return [cells[i], (next) => { cells[i] = typeof next === 'function' ? next(cells[i]) : next; }];
  },
  useRef(v) {
    const i = cursor++;
    if (!(i in cells)) cells[i] = { current: v };
    return cells[i];
  },
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  useEffect() {},
  useLayoutEffect() {},
};

global.localStorage = { getItem: () => null, setItem() {} };
global.window = {
  localStorage: global.localStorage,
  innerHeight: 900,
  devicePixelRatio: 1,
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
};

const oldLoad = Module._load;
Module._load = function (id, ...args) {
  if (id === 'react') return stub;
  if (id === 'react-dom') return { createPortal: (node) => node };
  return oldLoad.call(this, id, ...args);
};
let ui;
try {
  eb.buildSync({
    entryPoints: [path.join(__dirname, '..', 'src', 'components', 'BiomePreviewer.tsx')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    jsx: 'automatic',
    outfile: path.join(out, 'preview.cjs'),
  });
  ui = require(path.join(out, 'preview.cjs'));
} finally {
  Module._load = oldLoad;
}

const { LayerTileField } = ui;
const Preview = ui.default;

function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((item) => walk(item, fn)); return; }
  fn(node);
  walk(node.props?.children, fn);
}
function text(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(text).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return text(node.props?.children);
}
function find(tree, pred) {
  let hit;
  walk(tree, (node) => { if (!hit && pred(node)) hit = node; });
  assert.ok(hit, 'control not found');
  return hit;
}
function findAll(tree, pred) {
  const hits = [];
  walk(tree, (node) => { if (pred(node)) hits.push(node); });
  return hits;
}

const grass = {
  id: 'slot-grass',
  label: 'Plains / Grass',
  role: 'grass',
  target: null,
  scope: 'local',
  candidateSetId: null,
  tileSizeMeters: 16,
};

const live = [];
const commits = [];
let fieldTree;
const renderField = () => {
  cursor = 0;
  fieldTree = LayerTileField({
    slot: grass,
    onLive: (id, meters) => live.push([id, meters]),
    onCommit: (id, meters) => { commits.push([id, meters]); grass.tileSizeMeters = meters; },
  });
  return fieldTree;
};
const slider = () => find(fieldTree, (node) => node.type === 'input' && node.props.type === 'range');

renderField();
const first = slider();
ok(first.props.min === 2 && first.props.max === 64 && first.props.step === 1, 'slot slider is integer metres from 2 to 64');
ok(first.props.value === 16 && first.props['aria-valuetext'] === '16 m, detailSize 1/16', 'slot slider reads the stored size and the TF3 detailSize');
ok(text(fieldTree).includes('16 m') && text(fieldTree).includes('detailSize 1/16'), 'the slot card shows the metres and detailSize');
ok(find(fieldTree, (node) => node.type === 'button').props.disabled === true, 'reset stays quiet when the slot is already on its role default');
ok(!findAll(fieldTree, (node) => node.type === 'input' && node.props.type === 'number').length, 'the slot card has no number box');

first.props.onChange({ target: { value: '20' } });
renderField();
ok(slider().props.value === 20 && text(fieldTree).includes('detailSize 1/20'), 'dragging the slider updates the readout');
ok(live.at(-1)[0] === 'slot-grass' && live.at(-1)[1] === 20, 'dragging publishes the size for the 3D preview');
slider().props.onPointerUp();
renderField();
ok(commits.some((entry) => entry[0] === 'slot-grass' && entry[1] === 20), 'releasing the slider commits the value for the manifest');

slider().props.onChange({ target: { value: '80' } });
renderField();
ok(slider().props.value === 64, 'the slider clamps above 64 m');
slider().props.onChange({ target: { value: '1' } });
renderField();
ok(slider().props.value === 2 && text(fieldTree).includes('detailSize 1/2'), 'the slider clamps below 2 m');

slider().props.onChange({ target: { value: '30' } });
renderField();
find(fieldTree, (node) => node.type === 'button' && node.props['aria-label'] === 'Reset tile size for Plains / Grass').props.onClick();
renderField();
ok(slider().props.value === 16 && text(fieldTree).includes('detailSize 1/16'), 'the reset icon restores the grass default of 16 m');
ok(commits.at(-1)[1] === 16, 'reset commits the role default');

slider().props.onChange({ target: { value: '24' } });
renderField();
slider().props.onDoubleClick({ preventDefault() {} });
renderField();
ok(slider().props.value === 16, 'double-click restores the role default');

const slots = [
  grass,
  { id: 'slot-forest', label: 'Forest / Moss', role: 'forest', target: null, scope: 'local', candidateSetId: null, tileSizeMeters: 16 },
  { id: 'slot-shore', label: 'Shore / Bed', role: 'shore', target: null, scope: 'local', candidateSetId: null, tileSizeMeters: 12 },
  { id: 'slot-talus', label: 'Talus / Gravel', role: 'talus', target: null, scope: 'local', candidateSetId: null, tileSizeMeters: 12 },
  { id: 'slot-cliff', label: 'Cliff / Bedrock', role: 'cliff', target: null, scope: 'local', candidateSetId: null, tileSizeMeters: 24 },
  { id: 'slot-alpine', label: 'Alpine / Snow', role: 'snow', target: null, scope: 'local', candidateSetId: null, tileSizeMeters: 16 },
];
const applied = [];
let preview;
const renderPreview = (reset) => {
  cursor = 0;
  if (reset) cells = [];
  preview = Preview({
    collectionId: 'coast',
    collectionName: 'Coastal',
    slots,
    setById: new Map(),
    onSetTileSize: () => {},
    onApplyTileSize: (meters) => applied.push(meters),
  });
};
renderPreview(true);
const all = () => find(preview, (node) => node.type === 'input' && node.props['aria-label'] === 'Tile size for all slots');
ok(all().props.type === 'range' && all().props.min === 2 && all().props.max === 64 && all().props.step === 1 && all().props.value === 16, 'the All control is the same 2–64 m slider');
ok(!findAll(preview, (node) => node.type === 'input' && node.props.type === 'number').length, 'the preview bar no longer uses a tile-size number box');
all().props.onChange({ target: { value: '48' } });
renderPreview(false);
ok(all().props.value === 48 && text(preview).includes('48 m'), 'the All slider updates its readout');
all().props.onChange({ target: { value: '100' } });
renderPreview(false);
ok(all().props.value === 64, 'Apply uses the clamped All slider');
find(preview, (node) => node.type === 'button' && text(node.props.children).trim() === 'Apply to all').props.onClick();
ok(applied.at(-1) === 64, 'Apply to all sends the clamped slider value');
const fields = findAll(preview, (node) => typeof node.type === 'function' && node.type.name === 'LayerTileField');
ok(fields.length === 6 && fields.every((node) => typeof node.props.onLive === 'function' && typeof node.props.onCommit === 'function'), 'each preview slot card drives the live preview and the saved size');

console.log(`PASS ${checks} biome tile slider assertions; CPU only.`);
