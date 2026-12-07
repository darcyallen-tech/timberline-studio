'use strict';
// Per-slot tile size persistence and biome-manifest.json export. CPU only. No game files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const B = require('../electron/biomeStore.cjs');
const M = require('../electron/biomeManifest.cjs');
const { register } = require('../electron/biomes.cjs');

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
const tiles = loadTs('src/lib/biomeTiles.ts');

const roles = ['rock', 'cliff', 'bedrock', 'ground', 'forest', 'dirt', 'grass', 'scree', 'sand', 'shore', 'beach', 'snow', 'terrain'];
for (const role of roles) {
  assert.equal(tiles.defaultTileSizeMeters(role), M.defaultTileSizeMeters(role), `tile default agrees for ${role}`);
  checks++;
}
ok(tiles.defaultTileSizeMeters('rock') === 24 && tiles.defaultTileSizeMeters('cliff') === 24, 'rock and cliff default to 24 m');
ok(tiles.defaultTileSizeMeters('ground') === 16 && tiles.defaultTileSizeMeters('forest') === 16 && tiles.defaultTileSizeMeters('dirt') === 16, 'ground, forest and dirt default to 16 m');
ok(tiles.defaultTileSizeMeters('scree') === 12 && tiles.defaultTileSizeMeters('sand') === 12, 'scree and sand default to 12 m');
assert.equal(tiles.clampTileSizeMeters(1), 2);
assert.equal(tiles.clampTileSizeMeters(99), 64);
assert.equal(tiles.clampTileSizeMeters(24.2), 24);
assert.equal(M.clampTileSizeMeters(1), 2);
checks += 4;
const detail = tiles.detailSizeForMeters(24);
assert.equal(detail.value, Number((1 / 24).toFixed(6)));
assert.equal(detail.formula, '1 / 24');
assert.equal(detail.value, M.detailSizeForMeters(24).value);
checks += 3;
ok(tiles.slotTileSizeMeters({ role: 'rock' }) === 24, 'missing tile size uses the rock default');
ok(tiles.slotTileSizeMeters({ role: 'ground', tileSizeMeters: 20 }) === 20, 'a stored tile size wins over the role default');

let state = B.empty();
state = B.mutate(state, 'create', { name: 'Coastal', roles: [
  { role: 'ground', label: 'Base Grass / Ground' },
  { role: 'rock', label: 'Rock / Cliff' },
  { role: 'scree', label: 'Scree / Talus' },
] });
const coastal = state.collections.find((c) => c.name === 'Coastal');
const ground = coastal.slotIds.find((id) => state.slots[id].role === 'ground');
const rock = coastal.slotIds.find((id) => state.slots[id].role === 'rock');
const scree = coastal.slotIds.find((id) => state.slots[id].role === 'scree');
ok(state.slots[ground].tileSizeMeters === 16 && state.slots[rock].tileSizeMeters === 24 && state.slots[scree].tileSizeMeters === 12, 'new slots store a role-appropriate tile size');
state = B.mutate(state, 'setTileSize', { slotId: rock, tileSizeMeters: 30 });
ok(state.slots[rock].tileSizeMeters === 30 && state.slots[ground].tileSizeMeters === 16, 'one slot can change size without touching the others');
state = B.mutate(state, 'setTileSize', { slotId: rock, tileSizeMeters: 1 });
ok(state.slots[rock].tileSizeMeters === 2, 'tile size clamps to 2 m');
state = B.mutate(state, 'setTileSize', { slotId: rock, tileSizeMeters: 80 });
ok(state.slots[rock].tileSizeMeters === 64, 'tile size clamps to 64 m');
state = B.mutate(state, 'setTileSize', { collectionId: coastal.id, tileSizeMeters: 18, applyAll: true });
ok(coastal.slotIds.every((id) => state.slots[id].tileSizeMeters === 18), 'apply to all writes every slot in the collection');
state = B.mutate(state, 'setTileSize', { slotId: rock, tileSizeMeters: 24 });
const sized = B.mutate(state, 'setTileSize', { slotId: ground, tileSizeMeters: 32 });
const sizedCollection = sized.collections.find((c) => c.id === coastal.id);
const sliderRow = M.buildBiomeManifest({
  collection: sizedCollection,
  slots: [sized.slots[ground]],
  sets: [],
  appVersion: '0.1.98',
  exportedAt: '2026-12-04T00:00:00.000Z',
}).slots[0];
assert.equal(sliderRow.tileSizeMeters, 32);
assert.equal(sliderRow.detailSizeFormula, '1 / 32');
assert.equal(sliderRow.detailSize, Number((1 / 32).toFixed(6)));
checks += 3;
ok(state.slots[ground].tileSizeMeters === 18, 'reading a slider value for the manifest leaves the saved plan unchanged');
ok(tiles.previewTileMeters({ role: 'ground', tileSizeMeters: 16 }, 32, 12) === 32, 'a live slider value drives the preview tile');
ok(tiles.previewTileMeters({ role: 'ground', tileSizeMeters: 16 }, undefined, 12) === 16, 'without a drag value the stored size is used');
ok(tiles.previewTileMeters(undefined, undefined, 99) === 64, 'placeholder layers use the All slider, clamped to 64 m');
ok(tiles.previewTileMeters(undefined, undefined, 1) === 2, 'placeholder layers clamp the All slider to 2 m');
ok(tiles.TILE_SIZE_MIN === 2 && tiles.TILE_SIZE_MAX === 64 && tiles.TILE_SIZE_STEP === 1, 'the slider stays on integer metres from 2 to 64');
const before = JSON.stringify(state);
assert.throws(() => B.mutate(state, 'setTileSize', { slotId: 'missing', tileSizeMeters: 16 }));
ok(JSON.stringify(state) === before, 'a failed tile-size edit leaves the store intact');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'biome-manifest-'));
const file = path.join(tmp, 'biome_collections.json');
const { save, load } = B;
awaitSave(save, file, state).then(async () => {
  const loaded = await load(file);
  ok(loaded.slots[rock].tileSizeMeters === 24 && loaded.slots[ground].tileSizeMeters === 18, 'tile size survives save and load');
  const setId = 'Gen/granite';
  loaded.slots[rock].candidateSetId = setId;
  const sets = [{
    id: setId,
    name: 'Coast Granite',
    albPath: path.join(tmp, 'granite_albedo.png'),
    nrmPath: path.join(tmp, 'granite_normal.png'),
    mgaPath: path.join(tmp, 'granite_mga.png'),
    files: {
      albedo: path.join(tmp, 'granite_albedo.png'),
      normal: path.join(tmp, 'granite_normal.png'),
      roughness: path.join(tmp, 'granite_roughness.png'),
      ao: path.join(tmp, 'granite_ao.png'),
      height: path.join(tmp, 'granite_height.png'),
    },
    generator: { model: 'moss', seed: 42, prompt: 'grey granite cliff', seamScore: 0.031 },
  }];
  const manifest = M.buildBiomeManifest({
    collection: loaded.collections.find((c) => c.id === coastal.id),
    slots: coastal.slotIds.map((id) => loaded.slots[id]),
    sets,
    appVersion: '0.1.96',
    exportedAt: '2026-12-03T00:00:00.000Z',
  });
  ok(manifest.id === coastal.id && manifest.name === 'Coastal' && manifest.appVersion === '0.1.96' && manifest.exportedAt === '2026-12-03T00:00:00.000Z', 'manifest carries collection metadata');
  const rockRow = manifest.slots.find((slot) => slot.slotId === rock);
  ok(rockRow.slotLabel === 'Rock / Cliff' && rockRow.slotRole === 'rock' && rockRow.tileSizeMeters === 24, 'manifest names the rock slot and its tile size');
  assert.equal(rockRow.detailSize, Number((1 / 24).toFixed(6)));
  assert.equal(rockRow.detailSizeFormula, '1 / 24');
  checks += 2;
  ok(rockRow.textureSetId === setId && rockRow.textureSetLabel === 'Coast Granite', 'manifest records the assigned texture set');
  ok(rockRow.maps.albedo.endsWith('granite_albedo.png') && rockRow.maps.normal.endsWith('granite_normal.png') && rockRow.maps.roughness.endsWith('granite_roughness.png') && rockRow.maps.ao.endsWith('granite_ao.png') && rockRow.maps.height.endsWith('granite_height.png') && rockRow.maps.mga_h.endsWith('granite_mga.png'), 'manifest resolves every available map path');
  ok(rockRow.generation.model === 'moss' && rockRow.generation.seed === 42 && rockRow.generation.prompt === 'grey granite cliff' && rockRow.generation.seamScore === 0.031, 'manifest keeps generation metadata when the set has it');
  const grassRow = manifest.slots.find((slot) => slot.slotId === ground);
  ok(grassRow.textureSetId == null && grassRow.maps.albedo == null && !grassRow.generation, 'an unassigned slot exports tile size without invented maps');
  const md = M.renderBiomeManifestMd(manifest);
  ok(md.includes('1 / 24') && md.includes('does not modify live game or mod files') && md.includes('Coast Granite'), 'markdown manifest repeats the formula and stays read-only');

  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'project.json'), JSON.stringify({ name: 'Coastal Project' }));
  await save(path.join(project, 'biome_collections.json'), loaded);
  const modRoot = path.join(tmp, 'mod');
  fs.mkdirSync(modRoot);
  const handlers = {};
  let savedTo = '';
  register({ handle: (name, fn) => { handlers[name] = fn; } }, {
    texturesRoot: async () => path.join(tmp, 'library'),
    scanTextures: async () => ({ sets }),
    isInside: (child, parent) => { const rel = path.relative(parent, child); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); },
    PNW_MOD_ROOT: modRoot,
    PNW_INSTALLED_ROOT: path.join(tmp, 'installed'),
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: savedTo }) },
  });
  savedTo = path.join(project, 'biome-manifest.json');
  const wrote = await handlers['biomes:run']({}, { command: 'exportManifest', args: { projectDir: project, collectionId: coastal.id } });
  ok(wrote.ok && !wrote.cancelled && wrote.manifestPath === savedTo, 'export dialog writes the manifest beside the project');
  const onDisk = JSON.parse(fs.readFileSync(savedTo, 'utf8'));
  ok(onDisk.slots.find((slot) => slot.slotRole === 'rock').detailSizeFormula === '1 / 24', 'written manifest keeps detailSize = 1 / tileSizeMeters');
  ok(fs.existsSync(wrote.manifestMdPath), 'export also writes the concise markdown manifest');
  const revisionAfter = JSON.parse(fs.readFileSync(path.join(project, 'biome_collections.json'), 'utf8')).revision;
  ok(revisionAfter === loaded.revision, 'export does not rewrite the biome plan');
  ok(!fs.existsSync(path.join(modRoot, 'biome-manifest.json')), 'export does not create a file inside the mod root');
  savedTo = path.join(modRoot, 'biome-manifest.json');
  const blocked = await handlers['biomes:run']({}, { command: 'exportManifest', args: { projectDir: project, collectionId: coastal.id } });
  ok(!blocked.ok && /mod and game/.test(blocked.error) && !fs.existsSync(savedTo), 'a save path inside the mod is refused and nothing is written');
  savedTo = '';
  handlers['biomes:run'] = null;
  register({ handle: (name, fn) => { handlers[name] = fn; } }, {
    texturesRoot: async () => path.join(tmp, 'library'),
    scanTextures: async () => ({ sets }),
    isInside: () => false,
    PNW_MOD_ROOT: modRoot,
    PNW_INSTALLED_ROOT: path.join(tmp, 'installed'),
    dialog: { showSaveDialog: async () => ({ canceled: true, filePath: '' }) },
  });
  const cancelled = await handlers['biomes:run']({}, { command: 'exportManifest', args: { projectDir: project, collectionId: coastal.id } });
  ok(cancelled.ok && cancelled.cancelled, 'cancelling the save dialog writes nothing');
  const raw = JSON.parse(fs.readFileSync(path.join(project, 'biome_collections.json'), 'utf8'));
  const bak = path.join(project, 'biome_collections.json.bak');
  if (fs.existsSync(bak)) fs.rmSync(bak);
  raw.slots[rock].tileSizeMeters = 0.4;
  raw.slots[ground].tileSizeMeters = 120;
  delete raw.slots[scree].tileSizeMeters;
  const clampFile = path.join(tmp, 'clamp.json');
  fs.writeFileSync(clampFile, JSON.stringify(raw));
  const beforeBytes = fs.readFileSync(clampFile);
  const clamped = await load(clampFile);
  ok(clamped.slots[rock].tileSizeMeters === 2, 'load clamps a tile size below 2 m');
  ok(clamped.slots[ground].tileSizeMeters === 64, 'load clamps a tile size above 64 m');
  ok(clamped.slots[scree].tileSizeMeters == null, 'load leaves a missing tile size missing so the role default still applies');
  ok(clamped.revision === raw.revision, 'clamping on load does not bump the revision');
  const rewritten = JSON.parse(fs.readFileSync(clampFile, 'utf8'));
  ok(rewritten.slots[rock].tileSizeMeters === 2 && rewritten.slots[ground].tileSizeMeters === 64, 'the saved collection is rewritten with clamped tile sizes');
  ok(!fs.existsSync(clampFile + '.bak'), 'clamping on load does not replace the metadata backup');
  const untouched = JSON.parse(fs.readFileSync(path.join(project, 'biome_collections.json'), 'utf8'));
  ok(untouched.slots[rock].tileSizeMeters === 24 && untouched.slots[ground].tileSizeMeters === 18, 'an in-range collection is not rewritten');
  ok(beforeBytes.equals(fs.readFileSync(clampFile)) === false, 'an out-of-range file changes on disk');
  const clampManifest = M.buildBiomeManifest({
    collection: clamped.collections.find((c) => c.id === coastal.id),
    slots: [clamped.slots[rock], clamped.slots[scree]],
    sets: [],
    appVersion: '0.1.98',
    exportedAt: '2026-12-04T00:00:00.000Z',
  });
  assert.equal(clampManifest.slots[0].detailSizeFormula, '1 / 2');
  assert.equal(clampManifest.slots[1].detailSizeFormula, '1 / 12');
  checks += 2;
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`PASS ${checks} tile size and biome manifest assertions; CPU only.`);
}).catch((err) => { console.error(err); process.exitCode = 1; });

function awaitSave(save, file, value) { return save(file, value); }
