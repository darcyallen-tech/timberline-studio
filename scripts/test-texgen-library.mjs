/* Generated sets in the texture library + foliage card slot export: node scripts/test-texgen-library.mjs
 * Loads electron/main.cjs with a stubbed electron (all writes in %TEMP%; installed mod read only). No GPU / Python. */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { normalizeTexgenSettings, DEFAULT_TEXGEN_SETTINGS } from '../src/lib/texgenSettings.ts';

const require = createRequire(import.meta.url);
const Module = require('node:module');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const hash = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
const canon = (o) => JSON.stringify(o, Object.keys(o || {}).sort());
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'texgen-lib-test-'));
const libRoot = path.join(tmp, 'library');
const W = path.join(ROOT, 'texgen', 'work', 'test');
const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);

function loadMain() {
  const paths = { appData: path.join(tmp, 'appData'), documents: path.join(tmp, 'documents'), temp: path.join(tmp, 'temp'), userData: path.join(tmp, 'userData'), home: tmp };
  const handlers = {};
  const noop = () => {};
  const app = { getPath: (k) => paths[k] ?? path.join(tmp, k), setPath: (k, v) => { paths[k] = v; }, whenReady: () => new Promise(noop), on: noop, quit: noop, isPackaged: false, getAppPath: () => ROOT };
  const stub = { app, ipcMain: { handle: (k, f) => { handlers[k] = f; }, on: noop }, BrowserWindow: class { static getAllWindows() { return []; } }, dialog: {}, shell: {},
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) } };
  const orig = Module._load;
  Module._load = function (req, ...rest) { return req === 'electron' ? stub : orig.call(this, req, ...rest); };
  try {
    for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'electron'))) delete require.cache[k];
    require(path.join(ROOT, 'electron', 'main.cjs'));
  } finally { Module._load = orig; }
  fs.mkdirSync(paths.userData, { recursive: true });
  fs.writeFileSync(path.join(paths.userData, 'config.json'), JSON.stringify({ libraryRoot: libRoot }));
  return handlers;
}

const G = { version: 1, preset: 'rock', subject: 'grey granite rock surface, speckled feldspar, fine cracks, lichen patches, cool grey', negExtra: 'moss, snow', seed: 1234567891,
  scale: 0.5, tint: '#7a6b5c', tintAmount: 0.35, roughness: 0.81, variation: 0.25, steps: 28, cfg: 7.5, size: 768, fast: false, normalStrength: 4.2, heightContrast: 1.65,
  aoStrength: 1.8, fixMode: 'blend', madeTileable: true, prompt: 'grey granite rock surface, ..., seamless tileable texture', negative: 'perspective, horizon, moss, snow' };

(async () => {
  // --- settings round-trip (what Regen restores) ---
  ok(canon(normalizeTexgenSettings(JSON.parse(JSON.stringify(G)))) === canon(G), 'generator settings round-trip exactly (seed, prompt, preset, sliders)');
  ok(normalizeTexgenSettings(null).seed === DEFAULT_TEXGEN_SETTINGS.seed && normalizeTexgenSettings({ seed: 'x', size: 1000 }).size === 512, 'bad/missing settings fall back to defaults');
  const panel = fs.readFileSync(path.join(ROOT, 'src', 'components', 'TextureGenPanel.tsx'), 'utf8');
  const restoreBlock = panel.slice(panel.indexOf('const g = normalizeTexgenSettings(initial)'), panel.indexOf('setRestored(g)') + 200);
  const saveBlock = panel.slice(panel.indexOf('function currentSettings'), panel.indexOf('async function saveToLibrary'));
  const keys = Object.keys(G).filter((k) => !['version', 'prompt', 'negative'].includes(k));
  const missR = keys.filter((k) => !new RegExp(`\\(g\\.${k}\\)`).test(restoreBlock));
  const missS = keys.filter((k) => !new RegExp(`\\b${k}\\b`).test(saveBlock));
  ok(!missR.length, `TextureGenPanel restores every setting from a generated card${missR.length ? ': missing ' + missR : ''}`);
  ok(!missS.length, `TextureGenPanel saves every setting to the library${missS.length ? ': missing ' + missS : ''}`);

  // --- save a generated set into a folder ---
  let h = loadMain();
  await h['textures:createFolder']({}, { parent: '', name: 'Ground' });
  const files = { albedo: path.join(W, 'cobble.png'), normal: path.join(W, 'normal.png'), roughness: path.join(W, 'roughness.png'), ao: path.join(W, 'ao.png'), height: path.join(W, 'height.png') };
  const mgaPng = fs.readFileSync(path.join(W, 'mga_h.png'));
  const saved = await h['textures:saveSet']({}, { name: 'Rock 1234567891', files, mgaPng: ab(mgaPng), folder: 'Ground', generator: G });
  ok(saved && saved.folder === 'Ground', `saved into the open folder: ${saved?.folder}`);
  ok(canon(saved.generator) === canon(G), 'saved set reports its generator settings (card shows the generated tag)');
  const setJson = () => JSON.parse(fs.readFileSync(path.join(saved.dir, 'set.json'), 'utf8'));
  const snap = () => Object.fromEntries(fs.readdirSync(saved.dir).filter((f) => f !== 'set.json').map((f) => [f, hash(path.join(saved.dir, f))]));
  const before = snap();
  ok(['albedo', 'normal', 'roughness', 'ao', 'height'].every((k) => setJson().files[k]) && setJson().mga, `set.json lists albedo/normal/roughness/ao/height + mga (${Object.keys(before).length} files)`);

  // --- export (ground pack into a temp collection) ---
  const col = path.join(tmp, 'collection');
  fs.mkdirSync(col, { recursive: true });
  const ex = await h['texgen:exportGround']({}, { collectionDir: col, name: 'rs_ground_rock_test', maps: { albedo: path.join(W, 'cobble.rgba'), mga_h: path.join(W, 'mga_h.rgba'), normal: path.join(W, 'normal.rgba') }, meta: G });
  ok(ex.ok, `ground export ran: ${ex.error || ex.dir}`);
  ok(canon(snap()) === canon(before), 'export left every library file byte-identical');
  ok(canon(setJson().generator) === canon(G), 'export left generator settings intact');

  // --- old-style map Regen (updateSetMaps) and rename keep the settings ---
  await h['textures:updateSetMaps']({}, { setId: saved.id, mgaPng: ab(mgaPng) });
  await h['textures:renameSet']({}, { setId: saved.id, name: 'Rock renamed' });
  ok(canon(setJson().generator) === canon(G), 'map Regen + rename keep generator settings');

  // --- re-open: fresh main.cjs ---
  h = loadMain();
  const listed = await h['textures:listSets']({}, { folder: 'Ground' });
  const arr = Array.isArray(listed) ? listed : listed?.sets ?? [];
  const re = arr.find((s) => s.id === saved.id) ?? (await h['textures:tree']({}))?.sets?.find((s) => s.id === saved.id);
  ok(!!re, `set still listed after re-open (${arr.length} in Ground)`);
  ok(re && ['albPath', 'nrmPath', 'mgaPath'].every((k) => re[k] && fs.existsSync(re[k])), 'albedo / normal / MGA paths resolve after re-open');
  const restored = normalizeTexgenSettings(re?.generator);
  ok(canon(restored) === canon(G), `Regen restores exact settings: seed ${restored.seed}, preset ${restored.preset}, cfg ${restored.cfg}, steps ${restored.steps}, sliders ${restored.scale}/${restored.tintAmount}/${restored.roughness}/${restored.variation}/${restored.normalStrength}/${restored.heightContrast}/${restored.aoStrength}`);
  const plain = await h['textures:saveSet']({}, { name: 'Plain', files: { albedo: files.albedo }, folder: 'Ground' });
  ok(plain.generator === null, 'plain library sets carry no generator settings (no tag, normal Regen)');

  // --- foliage card -> existing grass slot only ---
  const N = 512, card = Buffer.alloc(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const i = (y * N + x) * 4, inside = Math.abs(x - 256) < 60 + (y % 40); card[i] = 60; card[i + 1] = 110; card[i + 2] = 40; card[i + 3] = inside ? 255 : 0; }
  const cardPath = path.join(tmp, 'card.rgba'); fs.writeFileSync(cardPath, card);
  const slots = await h['grass:listSlots']({}, {});
  const slot = slots.slots[0];
  const r = await h['grass:exportSlot']({}, { collectionDir: col, slot, params: { preset: 'okanagan' }, card: { rgba: cardPath } });
  ok(r.ok, `card export to existing slot ${slot}: ${r.error || r.dir}`);
  const v = Object.fromEntries((r.checks?.dds?.files ?? []).map((f) => [f.name, f]));
  ok(v.albedo_opacity?.fmt === 'BC3' && v.normal?.fmt === 'BC5' && v.translucency?.fmt === 'BC1' && v.metal_gloss_ao?.fmt === 'BC1' && r.checks.dds.ok, `card DDS: ${Object.values(v).map((f) => `${f.name} ${f.fmt} mips ${f.mips}`).join(', ')}`);
  const dds = fs.readFileSync(path.join(r.dir, 'content', 'terrain', 'materials', slot, 'tex', `${slot}_albedo_opacity.dds`));
  ok(dds.readUInt32LE(12) === 512 && dds.readUInt32LE(16) === 512, 'card albedo DDS is 512x512');
  ok(r.luaCheck?.ok, 'grass.lua texture paths resolve in the pack');
  const bad = await h['grass:exportSlot']({}, { collectionDir: col, slot: 'pnw_grass_brand_new', params: {}, card: { rgba: cardPath } });
  ok(!bad.ok, `new grass slot refused: ${bad.error}`);
  const bad2 = await h['grass:exportSlot']({}, { collectionDir: path.join(tmp, 'staging_area', 'x'), slot, params: {}, card: { rgba: cardPath } });
  ok(!bad2.ok, 'write into PNW mod refused');
  const small = path.join(tmp, 'small.rgba'); fs.writeFileSync(small, Buffer.alloc(256 * 256 * 4));
  const bad3 = await h['grass:exportSlot']({}, { collectionDir: col, slot, overwrite: true, params: {}, card: { rgba: small } });
  ok(!bad3.ok && /512/.test(bad3.error), 'non-512 card refused');

  console.log(`\ntemp ${tmp}`);
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
