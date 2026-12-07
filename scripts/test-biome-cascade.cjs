/* Biome Generate New → Ground Surface cascade, plus the generator only applying it for a new destination.
   node scripts/test-biome-cascade.cjs
   CPU only. No generation. */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const eb = require('esbuild');

const out = path.resolve('.backups/biome_cascade_tests');
fs.mkdirSync(out, { recursive: true });
const bundle = (entry, name) => {
  const file = path.join(out, name);
  eb.buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', outfile: file });
  return require(file);
};
const S = bundle('src/lib/promptCascade.ts', 'cascade.cjs');
let n = 0;
const ok = (v, m) => { assert.equal(Boolean(v), true, m); n++; };

const target = (collectionName, slotLabel, slotRole, extra = {}) => ({ collectionName, slotLabel, slotRole, ...extra });
const ground = (collectionName, slotLabel, slotRole, extra) => S.cascadeForBiomeTarget(target(collectionName, slotLabel, slotRole, extra), S.CASCADE_DEFAULT).ground;

const starters = [
  ['Base Grass / Ground', 'ground', 'any', 'grass', 'turf', 'flat'],
  ['Dirt / Soil', 'dirt', 'any', 'soil', 'dark-loam', 'flat'],
  ['Forest Floor', 'forest', 'any', 'forest-floor', 'duff', 'flat'],
  ['Rock / Cliff', 'rock', 'any', 'bedrock', 'granite', 'cliff'],
  ['Scree / Talus', 'scree', 'any', 'gravel', 'scree', 'talus'],
  ['Shore / Sand', 'shore', 'any', 'sand', 'beach-sand', 'flat'],
  ['Sand / Beach', 'sand', 'any', 'sand', 'beach-sand', 'flat'],
  ['Snow / Alpine', 'snow', 'any', 'snow', 'fresh-snow', 'flat'],
  ['Snow / Ice', 'snow', 'any', 'snow', 'fresh-snow', 'flat'],
  ['Wetland / Mud', 'wetland', 'any', 'mud', 'mud', 'flat'],
  ['Gravel / Cobble', 'gravel', 'any', 'gravel', 'cobble-gravel', 'pebble'],
];
for (const [label, role, biome, surface, material, form] of starters) {
  const g = ground('Test', label, role);
  ok(g.biome === biome && g.surface === surface && g.material === material && g.form === form, `${label} → ${biome}/${surface}/${material}/${form} (got ${g.biome}/${g.surface}/${g.material}/${g.form})`);
}

const roles = [
  ['grass', 'Grass', 'grass', 'turf'],
  ['meadow', 'Meadow', 'grass', 'meadow-grass'],
  ['dirt', 'Dirt', 'soil', 'dark-loam'],
  ['soil', 'Soil', 'soil', 'dark-loam'],
  ['forest', 'Forest', 'forest-floor', 'duff'],
  ['rock', 'Rock', 'bedrock', 'granite'],
  ['cliff', 'Cliff', 'bedrock', 'granite'],
  ['scree', 'Scree', 'gravel', 'scree'],
  ['talus', 'Talus', 'gravel', 'talus'],
  ['gravel', 'Gravel', 'gravel', 'pebble'],
  ['sand', 'Sand', 'sand', 'beach-sand'],
  ['beach', 'Beach', 'sand', 'beach-sand'],
  ['snow', 'Snow', 'snow', 'fresh-snow'],
  ['ice', 'Ice', 'snow', 'ice'],
  ['mud', 'Mud', 'mud', 'mud'],
  ['peat', 'Peat', 'mud', 'wetland-peat'],
  ['moss', 'Moss', 'moss', 'carpet-moss'],
  ['riverbed', 'River bed', 'sand', 'river-sand'],
];
for (const [role, label, surface, material] of roles) {
  const g = ground('Test', label, role);
  ok(g.surface === surface && g.material === material, `TF3 role ${role} → ${surface}/${material} (got ${g.surface}/${g.material})`);
  if (role === 'cliff' || role === 'rock' && label === 'Cliff') ok(g.form === 'cliff', 'cliff role uses the fractured cliff form');
}
ok(ground('Test', 'Cliff', 'cliff').form === 'cliff', 'cliff form is fractured cliff');
ok(ground('Test', 'Talus', 'talus').form === 'talus' && ground('Test', 'Gravel', 'gravel').form === 'pebble', 'talus and gravel keep their forms');

const biomes = [
  ['Coastal', 'coastal'],
  ['Haida Gwaii Coastal', 'coastal'],
  ['Boreal', 'boreal'],
  ['Alpine', 'alpine'],
  ['Temperate Forest', 'temperate-forest'],
  ['Wetland', 'wetland'],
  ['Arid / Desert', 'arid'],
  ['High Desert', 'arid'],
  ['Subarctic / Tundra', 'subarctic'],
  ['Tundra', 'subarctic'],
  ['Volcanic', 'volcanic'],
  ['Riverbank / Shore', 'riverbank'],
  ['Meadow', 'meadow'],
];
for (const [name, id] of biomes) ok(S.biomeFromCollectionName(name) === id, `${name} → ${id}`);
for (const name of ['Test', 'My Mesa', 'PNW custom', 'General']) ok(S.biomeFromCollectionName(name) === 'any', `${name} falls back to Any`);

ok(ground('Alpine', 'Base Grass / Ground', 'ground').biome === 'alpine' && ground('Alpine', 'Base Grass / Ground', 'ground').material === 'alpine-turf', 'alpine collection picks alpine turf for base grass');
ok(ground('Boreal', 'Forest Floor', 'forest').material === 'needle-litter', 'boreal forest floor is needle litter');
ok(ground('Temperate Forest', 'Forest Floor', 'forest').material === 'leaf-litter', 'temperate forest floor is leaf litter');
ok(ground('Coastal', 'Shore / Sand', 'shore').biome === 'coastal' && ground('Coastal', 'Shore / Sand', 'shore').material === 'beach-sand', 'coastal shore is beach sand');
ok(ground('High Desert', 'Sand', 'sand').biome === 'arid' && ground('High Desert', 'Sand', 'sand').material === 'dune-sand', 'desert sand is dune sand');
ok(ground('Wetland', 'Peat', 'peat').biome === 'wetland' && ground('Wetland', 'Peat', 'peat').material === 'wetland-peat', 'wetland peat stays peat');
ok(ground('Riverbank', 'River bed', 'riverbed').material === 'river-sand', 'riverbed is river sand');
ok(ground('Boreal', 'Dirt / Soil', 'dirt').material === 'podzol', 'boreal dirt is podzol');
ok(ground('Test', 'Rock / Cliff', 'rock', { materialTarget: 'C:/climates/materials/pnw_cliff_basalt.tmat' }).material === 'basalt', 'material target names the rock when the label does not');
ok(ground('Test', 'Base Grass / Ground', 'ground', { materialTarget: 'C:/climates/materials/dark_loam.tmat' }).surface === 'grass', 'a specific grass label beats a soil material path');
const imported = ground('Test', 'terrain', 'terrain', { slotId: 'slot_9f', materialTarget: 'content/terrain/materials/pnw_cliff_granite.tmat' });
ok(imported.surface === 'bedrock' && imported.material === 'granite' && imported.form === 'cliff', 'imported TF3 material path fills a generic terrain label');

const prior = S.patchCascade(S.CASCADE_DEFAULT, { mode: 'foliage', foliage: { type: 'shrub', biome: 'coastal', variant: 'salal' }, ground: { biome: 'arid', surface: 'sand', material: 'dune-sand', details: ['wet'] } });
const priorJson = JSON.stringify(prior);
const next = S.cascadeForBiomeTarget(target('Test', 'Rock / Cliff', 'rock'), prior);
ok(JSON.stringify(prior) === priorJson, 'mapping does not mutate the previous cascade');
ok(next.mode === 'surface' && next.surfaceCategory === 'ground' && next.foliage.variant === prior.foliage.variant, 'mapping switches to ground and keeps the foliage branch');
ok(next.ground.details.length === 0 && next.ground.primary === 'natural' && next.ground.secondary === 'none', 'opt-in details and colours reset with the new slot');

const rock = S.cascadeForBiomeTarget(target('Test', 'Rock / Cliff', 'rock'));
for (const [model, family, prose] of [['sd15', 'sd15', false], ['flux2-klein-4b', 'flux2-klein-4b', true], ['moss', 'moss', true]]) {
  const compiled = S.compileCascade(rock, model);
  ok(compiled.family === family && /granite bedrock/i.test(compiled.text) && /fractured cliff/i.test(compiled.text) && !/dark loam/i.test(compiled.text), `${model} compiles the cliff prompt`);
  ok(prose ? /seamless tileable texture/i.test(compiled.text) && /albedo map for a 3d game/i.test(compiled.text) : !/seamless tileable/i.test(compiled.text), `${model} uses ${prose ? 'prose' : 'tags'}`);
}
const dirt = S.compileCascade(S.cascadeForBiomeTarget(target('Test', 'Dirt / Soil', 'dirt')), 'sd15');
ok(/dark loam soil/i.test(dirt.text), 'dirt slot compiles dark loam');

// Generator: apply on a new destination, then leave dropdown and Material edits alone.
const React = require('react');
let active = { cells: [], cursor: 0, effects: [] };
const cells = () => active.cells;
const stub = {
  ...React,
  useState(v) {
    const i = active.cursor++;
    if (!(i in cells())) cells()[i] = typeof v === 'function' ? v() : v;
    return [cells()[i], (next) => { cells()[i] = typeof next === 'function' ? next(cells()[i]) : next; }];
  },
  useRef(v) {
    const i = active.cursor++;
    if (!(i in cells())) cells()[i] = { current: v };
    return cells()[i];
  },
  useEffect(f, deps) { active.effects.push({ f, deps }); },
  useMemo: (f) => f(),
  useCallback: (f) => f,
};
const seen = new Map();
function flush() {
  const pending = active.effects.splice(0);
  for (const effect of pending) {
    const id = String(effect.f);
    const dep = JSON.stringify(effect.deps ?? null);
    if (seen.get(id) === dep) continue;
    seen.set(id, dep);
    effect.f();
  }
}
global.localStorage = { getItem: () => null, setItem() {} };
global.window = {
  localStorage: global.localStorage,
  rockStudio: {
    texgenRun: async () => ({ ok: true, models: [], useCases: { surface: { label: 'Surfaces', suggested: 'sd15' }, foliage: { label: 'Foliage', suggested: 'sd15' } } }),
    texgenStatus: async () => ({ ok: true, gpu: 'CPU', torch: '0', models: { sd15: true } }),
    texgenListGroundSlots: async () => ({ slots: [] }),
    grassListSlots: async () => ({ slots: [] }),
    grassPresets: async () => ({ presets: {} }),
    textureTree: async () => ({ tree: { path: '' } }),
    sysStats: async () => null,
  },
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
  setInterval: () => 0,
  clearInterval() {},
  setTimeout: () => 0,
  clearTimeout() {},
};
const panelFile = path.join(out, 'panel.cjs');
let code = fs.readFileSync('src/components/TextureGenPanel.tsx', 'utf8').replace(/\r\n/g, '\n');
const marker = '  return (\n    <div ref={pageRef}';
assert.ok(code.includes(marker));
code = code.replace(marker, '  globalThis.__cascadeGen = { subject, cascade, setSubject, chooseModel };\n' + marker);
eb.buildSync({ stdin: { contents: code, loader: 'tsx', resolveDir: path.resolve('src/components') }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic', loader: { '.css': 'empty' }, outfile: panelFile });
const oldLoad = Module._load;
Module._load = function (id, ...args) { return id === 'react' ? stub : oldLoad.call(this, id, ...args); };
let Panel;
try { Panel = require(panelFile).default; }
finally { Module._load = oldLoad; }

const rockTarget = { collectionId: 'c', collectionName: 'Test', slotId: 's', slotLabel: 'Rock / Cliff', slotRole: 'rock', requestKey: 1, scope: 'local', expectedCandidateSetId: null, affectedBiomeIds: ['c'], affectedBiomeNames: ['Test'] };
let props = { collectionDir: 'test', biomeTarget: rockTarget, onSaveAndAssign: async () => {} };
let tree;
const render = () => { active.cursor = 0; active.effects = []; tree = Panel(props); return global.__cascadeGen; };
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
const find = (pred) => {
  let hit;
  walk(tree, (node) => { if (!hit && pred(node)) hit = node; });
  assert.ok(hit, 'control not found');
  return hit;
};
const selectValue = (label) => find((node) => node.type === 'select' && node.props['aria-label'] === label).props.value;
const prompt = () => find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Material prompt').props.value;

let ui = render();
flush();
ui = render();
ok(selectValue('Biome') === 'any' && selectValue('Surface Type') === 'bedrock' && selectValue('Material') === 'granite' && selectValue('Form / Scale') === 'cliff', 'generator dropdowns follow the cliff slot');
ok(find((node) => node.type === 'button' && textOf(node.props.children) === 'Surface').props['aria-selected'] === true, 'Surface mode is selected');
ok(find((node) => node.type === 'button' && textOf(node.props.children) === 'Ground Surface').props['aria-pressed'] === true, 'Ground Surface is selected');
ok(/granite bedrock/i.test(prompt()) && /fractured cliff/i.test(prompt()) && !/dark loam/i.test(prompt()), 'Material box receives the compiled cliff prompt');
ok(textOf(tree).includes('Save & Assign to Test / Rock / Cliff'), 'Save & Assign stays on the destination');

find((node) => node.type === 'select' && node.props['aria-label'] === 'Material').props.onChange({ target: { value: 'basalt' } });
ui = render();
flush();
ui = render();
ok(selectValue('Material') === 'basalt' && /basalt/i.test(prompt()), 'a dropdown edit after landing is kept');
find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Material prompt').props.onChange({ target: { value: 'hand edited cliff' } });
ui = render();
flush();
ui = render();
ok(prompt() === 'hand edited cliff', 'a Material edit after landing is kept');
ui.chooseModel('moss');
ui = render();
ok(ui.subject === 'hand edited cliff', 'switching model does not replace a hand-edited Material box');

props = { ...props, biomeTarget: { ...rockTarget, requestKey: 2, slotLabel: 'Dirt / Soil', slotRole: 'dirt' } };
ui = render();
flush();
ui = render();
ok(selectValue('Surface Type') === 'soil' && selectValue('Material') === 'dark-loam' && /dark loam/i.test(prompt()) && prompt() !== 'hand edited cliff', 'a new biome destination replaces the previous prompt');
ui.chooseModel('moss');
ui = render();
ok(/seamless tileable/i.test(ui.subject) && /dark loam/i.test(ui.subject), 'the new destination recompiles for the selected MOSS model');

console.log('PASS', n, 'biome cascade mappings and generator auto-fill');
