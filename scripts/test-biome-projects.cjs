/* Per-project biomes: isolation, lossless PNW migration, default General, starter slots.
   node scripts/test-biome-projects.cjs
   CPU only. No Electron window. Does not write game or mod files. */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Module = require('module');
const eb = require('esbuild');
const B = require('../electron/biomeStore.cjs');
const { register } = require('../electron/biomes.cjs');

let n = 0;
const ok = (v, m) => { assert(v, m); n++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'biome-projects-'));
const lib = path.join(tmp, 'library');
const textures = path.join(lib, 'Textures');
const globalFile = path.join(textures, 'biome_collections.json');
const modRoot = path.join(tmp, 'mod');
const installed = path.join(tmp, 'installed');
fs.mkdirSync(textures, { recursive: true });

const NAMES = ['Insular', 'Coastal', 'Interior', 'Columbia', 'Rockies', 'Kootenay', 'Fisher', 'Cariboo', 'Okanagan'];
let state = B.empty();
state = B.mutate(state, 'addSlot', { collectionId: 'general', label: 'Shared duff', role: 'shared_surface' });
const shared = Object.keys(state.slots)[0];
state = B.mutate(state, 'assign', { slotId: shared, setId: 'tex/duff' }, new Set(['tex/duff']));
for (const name of NAMES) state = B.mutate(state, 'create', { name, roles: [{ role: 'ground', label: `${name} ground` }] });
const coastal = state.collections.find((c) => c.name === 'Coastal');
const coastalGround = coastal.slotIds.find((id) => state.slots[id].role === 'ground');
state = B.mutate(state, 'assign', { slotId: coastalGround, setId: 'tex/coast-ground' }, new Set(['tex/duff', 'tex/coast-ground']));
const lua = 'return { nodes = { { layerType="material_index_output", name="insular rock", params={key="rock", materialType="custom::/terrain/materials/rock/pnw_rock.tmat"} } } }';
const records = B.parseMaterialOutputs(lua);
records[0].previewPath = 'C:/previews/pnw_rock_preview.tga';
state = B.importRecords(state, records, { path: 'C:/climates/pnw.tree.lua', hash: 'pnw-snapshot', importedAt: '2026-05-01T00:00:00.000Z', name: 'PNW source inventory' });
B.validate(state);
const originalText = JSON.stringify(state, null, 2) + '\n';
fs.writeFileSync(globalFile, originalText);
const originalBytes = fs.readFileSync(globalFile);

function writeProject(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ name, version: 2 }));
}
const pnwDir = path.join(lib, 'Pacific_Northwest');
const desertDir = path.join(lib, 'High_Desert');
const emptyDir = path.join(lib, 'Blank_Range');
writeProject(pnwDir, 'Pacific Northwest');
writeProject(desertDir, 'High Desert');
writeProject(emptyDir, 'Blank Range');

const library = [
  { id: 'tex/duff', name: 'Shared duff', albPath: 'C:/textures/duff_alb.png', previewPath: 'C:/textures/duff_preview.png' },
  { id: 'tex/coast-ground', name: 'Coast ground', albPath: 'C:/textures/coast_alb.png' },
  { id: 'tex/starter', name: 'Starter grass', albPath: 'C:/textures/starter_alb.png' },
];
const inside = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const handlers = {};
register({ handle: (name, fn) => { handlers[name] = fn; } }, {
  texturesRoot: async () => textures,
  scanTextures: async () => ({ sets: library }),
  isInside: inside,
  PNW_MOD_ROOT: modRoot,
  PNW_INSTALLED_ROOT: installed,
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
});
const run = (command, args = {}) => handlers['biomes:run']({}, { command, args });

(async () => {
  try {
    const pnw = await run('get', { projectDir: pnwDir });
    ok(pnw.ok && pnw.state.collections.map((c) => c.name).join('|') === ['General', ...NAMES, 'PNW source inventory'].join('|'), 'PNW project receives the global collections in order');
    const backup = globalFile + '.premigration.bak';
    ok(fs.existsSync(backup) && fs.readFileSync(backup).equals(originalBytes), 'original global file is backed up before the migration write');
    ok(fs.readFileSync(globalFile).equals(originalBytes), 'global biome file is left unchanged');
    ok(fs.readFileSync(path.join(pnwDir, 'biome_collections.json')).equals(originalBytes), 'PNW biome file is a byte copy of the original');
    const marker = JSON.parse(fs.readFileSync(path.join(textures, 'biome_collections.migrated.json'), 'utf8'));
    ok(marker.projectDir === pnwDir && marker.backup === backup, 'migration marker records the PNW project and the backup');
    const coast = pnw.state.collections.find((c) => c.name === 'Coastal');
    const coastSlot = coast.slotIds.find((id) => pnw.state.slots[id].role === 'ground');
    ok(pnw.state.slots[shared].candidateSetId === 'tex/duff' && pnw.state.slots[coastSlot].candidateSetId === 'tex/coast-ground', 'candidate assignments survive migration');
    const inventory = pnw.state.collections.find((c) => c.kind === 'inventory');
    const sourceSlot = pnw.state.slots[inventory.slotIds[0]];
    ok(inventory.source.path === 'C:/climates/pnw.tree.lua' && sourceSlot.source.previewPath === 'C:/previews/pnw_rock_preview.tga' && sourceSlot.target.endsWith('pnw_rock.tmat'), 'inventory paths and preview paths survive migration');

    const previewOut = path.join(tmp, 'preview.cjs');
    eb.buildSync({ entryPoints: ['src/lib/biomePreview.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: previewOut });
    const { mapBiomeSlotsToLayers } = require(previewOut);
    const coastSlots = coast.slotIds.map((id) => pnw.state.slots[id]);
    const setById = new Map(library.map((set) => [set.id, set]));
    const layers = mapBiomeSlotsToLayers(coastSlots, setById);
    ok(layers.plains.texturePath === 'C:/textures/coast_alb.png' && layers.plains.sourceKind === 'candidate', '3D preview still resolves the migrated candidate texture');

    const desert = await run('get', { projectDir: desertDir });
    ok(desert.ok && desert.state.collections.length === 1 && desert.state.collections[0].name === 'General' && desert.state.collections[0].slotIds.length === 0, 'another project starts with an empty General collection');
    ok(!desert.state.collections.some((c) => NAMES.includes(c.name)), 'desert project does not inherit PNW biomes');
    const desertEdited = await run('addSlot', { projectDir: desertDir, revision: desert.state.revision, collectionId: 'general', label: 'Desert sand', role: 'sand' });
    ok(desertEdited.ok && desertEdited.state.collections.length === 1 && Object.values(desertEdited.state.slots).some((slot) => slot.label === 'Desert sand'), 'desert edits stay in the desert project');
    ok(fs.readFileSync(path.join(pnwDir, 'biome_collections.json')).equals(originalBytes), 'editing another project does not rewrite PNW biomes');
    const pnwAgain = await run('get', { projectDir: pnwDir });
    ok(!Object.values(pnwAgain.state.slots).some((slot) => slot.label === 'Desert sand'), 'PNW does not see the desert slot');
    const desertAgain = await run('get', { projectDir: desertDir });
    ok(!desertAgain.state.collections.some((c) => c.name === 'Insular'), 'desert still has no PNW collections after a refresh');

    const blank = await run('get', { projectDir: emptyDir });
    ok(blank.ok && blank.state.collections.length === 1 && blank.state.collections[0].id === 'general' && blank.state.collections[0].kind === 'general', 'an empty project gets a default General collection');
    const fresh = path.join(lib, 'Fresh_Project');
    writeProject(fresh, 'Fresh Project');
    const ensured = await B.ensureProjectBiomes({ projectDir: fresh, projectName: 'Fresh Project', globalFile });
    ok(ensured.created && !ensured.migrated, 'creating a non-PNW project writes General instead of copying the global file');
    const freshState = await B.load(ensured.projectFile);
    ok(freshState.collections.length === 1 && freshState.collections[0].name === 'General', 'new project file contains only General');

    fs.writeFileSync(globalFile, originalText.replace('Shared duff', 'Changed global'));
    const pnwStable = await run('get', { projectDir: pnwDir });
    ok(pnwStable.state.slots[shared].label === 'Shared duff', 'a later global edit does not overwrite the migrated PNW file');
    ok(fs.readFileSync(backup).equals(originalBytes), 'the premigration backup stays the original bytes');
    fs.writeFileSync(globalFile, originalText);

    const modProject = path.join(modRoot, 'Pacific_Northwest');
    writeProject(modProject, 'Pacific Northwest');
    const refused = await run('get', { projectDir: modProject });
    ok(!refused.ok && refused.error.includes('outside') && !fs.existsSync(path.join(modProject, 'biome_collections.json')), 'biome files are not written inside the mod folder');

    const out = path.resolve('.backups/biome_project_tests');
    fs.mkdirSync(out, { recursive: true });
    let code = fs.readFileSync('src/components/BiomeCollections.tsx', 'utf8');
    const hook = ' return <section className="biome-workspace"';
    const at = code.lastIndexOf(hook);
    assert(at > 0);
    code = code.slice(0, at) + ' globalThis.__biome={refresh,change,open,setActive,state,collection,rows,draft,features};\n' + code.slice(at);
    const bundled = path.join(out, 'panel.cjs');
    eb.buildSync({ stdin: { contents: code, loader: 'tsx', resolveDir: path.resolve('src/components') }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic', loader: { '.css': 'empty' }, outfile: bundled });
    let slots = [], cursor = 0;
    const React = require('react');
    const stub = { ...React, useState(v) { const i = cursor++; if (!(i in slots)) slots[i] = typeof v === 'function' ? v() : v; return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; }, useCallback: (f) => f, useMemo: (f) => f(), useEffect() {} };
    const calls = [];
    let pending = Promise.resolve();
    global.window = { rockStudio: { biomeRun: (command, args) => { calls.push({ command, args }); pending = run(command, args); return pending; } } };
    const old = Module._load;
    Module._load = function (id, ...args) { return id === 'react' ? stub : old.call(this, id, ...args); };
    let Panel;
    try { Panel = require(bundled).default; } finally { Module._load = old; }
    let props = { projectDir: pnwDir, onGenerate() {}, onStatus() {} };
    let tree;
    const render = () => { cursor = 0; tree = Panel(props); return global.__biome; };
    const walk = (node, fn) => { if (!node || typeof node !== 'object') return; if (Array.isArray(node)) { node.forEach((item) => walk(item, fn)); return; } fn(node); walk(node.props?.children, fn); };
    const text = (node) => { if (node == null || typeof node === 'boolean') return ''; if (Array.isArray(node)) return node.map(text).join(''); if (typeof node === 'string' || typeof node === 'number') return String(node); return text(node.props?.children); };
    const find = (fn) => { let hit; walk(tree, (node) => { if (!hit && fn(node)) hit = node; }); assert(hit, 'control not found'); return hit; };
    const button = (label) => find((node) => node.type === 'button' && text(node.props.children) === label);
    let view = render();
    await view.refresh();
    view = render();
    ok(view.state.collections.some((c) => c.name === 'Cariboo') && view.state.collections.some((c) => c.name === 'Rockies'), 'open PNW project shows its own biome list');
    ok(calls.at(-1).args.projectDir === pnwDir, 'biome refresh is scoped to the active project');
    props = { projectDir: desertDir, onGenerate() {}, onStatus() {} };
    slots = [];
    view = render();
    await view.refresh();
    view = render();
    ok(view.state.collections.length === 1 && view.state.collections[0].name === 'General' && !text(tree).includes('Cariboo'), 'switching projects shows only that project\'s biomes');
    props = { projectDir: null, onGenerate() {}, onStatus() {} };
    slots = [];
    render();
    ok(text(tree).includes('Open a project'), 'biomes wait for a project instead of showing the global file');

    props = { projectDir: emptyDir, onGenerate() {}, onStatus() {} };
    slots = [];
    view = render();
    await view.refresh();
    view = render();
    button('New biome collection').props.onClick();
    render();
    const starterLabels = ['Base Grass / Ground', 'Dirt / Soil', 'Forest Floor', 'Rock / Cliff', 'Scree / Talus', 'Shore / Sand', 'Snow / Alpine'];
    starterLabels.forEach((label, index) => ok(find((node) => node.type === 'input' && node.props['aria-label'] === `Starter slot label ${index + 1}`).props.value === label, `starter row ${label}`));
    find((node) => node.type === 'input' && node.props['aria-label'] === 'Starter slot label 1').props.onChange({ target: { value: 'Turf' } });
    render();
    find((node) => node.type === 'button' && node.props['aria-label'] === 'Remove starter slot 7').props.onClick();
    render();
    find((node) => node.type === 'input' && node.props.placeholder?.startsWith('e.g.')).props.onChange({ target: { value: 'Starter basin' } });
    render();
    const forest = find((node) => node.type === 'label' && text(node.props.children) === 'Forest');
    ok(forest.props.children[0].props.checked === false, 'feature groups stay opt-in');
    forest.props.children[0].props.onChange();
    render();
    find((node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
    await pending;
    view = render();
    const created = view.state.collections.find((c) => c.name === 'Starter basin');
    const labels = created.slotIds.map((id) => view.state.slots[id].label);
    ok(labels.includes('Turf') && !labels.includes('Snow / Alpine') && labels.includes('Forest Floor') && created.slotIds.some((id) => view.state.slots[id].role === 'moss'), 'starter rows are editable, removable, and feature groups still add their own slots');
    ok(text(tree).includes('Add texture slot') && text(tree).includes('Import climate inventory...'), 'Add texture slot and Import climate inventory stay available');
    view.setActive?.(created.id);
    view = render();
    const turf = created.slotIds.map((id) => view.state.slots[id]).find((slot) => slot.label === 'Turf');
    await view.change('setTarget', { slotId: turf.id, collectionId: created.id, label: 'Base turf', role: 'ground' });
    view = render();
    ok(view.state.slots[turf.id].label === 'Base turf' && view.state.slots[turf.id].role === 'ground', 'starter slot stays editable after it is created');
    await view.change('assign', { slotId: turf.id, setId: 'tex/starter' });
    view = render();
    ok(view.state.slots[turf.id].candidateSetId === 'tex/starter', 'Assign texture stores a candidate on a starter slot');
    const starterSlots = created.slotIds.map((id) => view.state.slots[id]);
    const starterLayers = mapBiomeSlotsToLayers(starterSlots, setById);
    ok(starterLayers.plains.slotLabel === 'Base turf' && starterLayers.plains.texturePath === 'C:/textures/starter_alb.png', '3D preview maps an assigned starter slot');
    ok(starterLayers.forest.slotLabel === 'Forest Floor' && starterLayers.shore.slotLabel === 'Shore / Sand' && starterLayers.cliff.slotLabel === 'Rock / Cliff' && starterLayers.talus.slotLabel === 'Scree / Talus' && !starterLayers.alpine.slotId, 'starter roles reach the preview layers, and a removed snow slot leaves alpine empty');
    const dirt = starterSlots.find((slot) => slot.label === 'Dirt / Soil');
    const dirtLayer = mapBiomeSlotsToLayers(starterSlots, setById, { overrides: { talus: dirt.id } });
    ok(dirtLayer.talus.slotId === dirt.id, 'every starter slot can be shown in the 3D preview');
    const beforeUnlink = view.state.slots[dirt.id];
    await view.change('unlink', { slotId: dirt.id, collectionId: created.id });
    view = render();
    ok(!view.state.slots[dirt.id] && beforeUnlink.label === 'Dirt / Soil', 'a starter slot can be removed without touching other projects');
    ok(fs.readFileSync(path.join(pnwDir, 'biome_collections.json')).equals(originalBytes), 'starter edits in a new project leave the PNW file intact');
    ok(!fs.existsSync(path.join(modRoot, 'biome_collections.json')), 'tests never created a biome file in the mod root');

    console.log('PASS', n, 'per-project biome isolation, PNW migration, General default and starter-slot assertions');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
