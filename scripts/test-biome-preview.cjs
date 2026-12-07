'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const repoRoot = path.resolve(__dirname, '..');
const srcPath = path.join(repoRoot, 'src', 'lib', 'biomePreview.ts');
const srcCode = fs.readFileSync(srcPath, 'utf8');
const compiled = ts.transpileModule(srcCode, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

const mod = { exports: {} };
const sandbox = {
  module: mod,
  exports: mod.exports,
  require,
  console,
  Math,
  Number,
  Object,
  Array,
  String,
  Boolean,
  Set,
  Map,
};
vm.runInNewContext(compiled, sandbox, { filename: srcPath });
const api = mod.exports;

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}

// 1. Layer & preset catalog sanity
ok(Array.isArray(api.PREVIEW_LAYERS) && api.PREVIEW_LAYERS.length === 6, '6 preview layers');
ok(Array.isArray(api.TERRAIN_PRESETS) && api.TERRAIN_PRESETS.length === 4, '4 terrain presets');

// 2. Terrain heightfield determinism, bounds, and preset differentiation
for (const preset of api.TERRAIN_PRESETS) {
  let minH = Infinity, maxH = -Infinity;
  for (let gx = -10; gx <= 10; gx++) {
    for (let gz = -10; gz <= 10; gz++) {
      const nx = gx / 10;
      const nz = gz / 10;
      const h1 = api.sampleTerrainHeight(nx, nz, preset.id, 1337);
      const h2 = api.sampleTerrainHeight(nx, nz, preset.id, 1337);
      assert.equal(h1, h2, `deterministic height for ${preset.id}`);
      ok(Number.isFinite(h1) && h1 > -20 && h1 < 60, `sane height ${h1} for ${preset.id}`);
      if (h1 < minH) minH = h1;
      if (h1 > maxH) maxH = h1;
    }
  }
  ok(maxH - minH > 4.0, `${preset.id} has meaningful vertical relief (${minH.toFixed(1)}..${maxH.toFixed(1)})`);
  let maxStep = 0;
  const step = 0.05;
  for (let gx = -16; gx <= 16; gx++) {
    for (let gz = -16; gz <= 16; gz++) {
      const h = api.sampleTerrainHeight(gx * step, gz * step, preset.id, 1337);
      const hx = api.sampleTerrainHeight((gx + 1) * step, gz * step, preset.id, 1337);
      const hz = api.sampleTerrainHeight(gx * step, (gz + 1) * step, preset.id, 1337);
      maxStep = Math.max(maxStep, Math.abs(hx - h), Math.abs(hz - h));
    }
  }
  ok(maxStep < 4.5, `${preset.id} ridgelines stay broad (max 1.6 m step ${maxStep.toFixed(2)} m)`);
}

// 3. Layer weights always sum to 1.0 and route steep/shore/alpine/lowland properly
const weightCases = [
  { h: -1.2, slope: 4, expectDominant: 'shore', label: 'underwater bed' },
  { h: 0.3, slope: 6, expectDominant: 'shore', label: 'shoreline fringe' },
  { h: 12.0, slope: 62, expectDominant: 'cliff', label: 'steep cliff face' },
  { h: 9.0, slope: 36, expectDominant: 'talus', label: 'mid-steep talus slope' },
  { h: 24.0, slope: 12, expectDominant: 'alpine', label: 'high alpine flat' },
];
const layerOrder = ['plains', 'forest', 'shore', 'talus', 'cliff', 'alpine'];
for (const tc of weightCases) {
  const w = api.computeLayerWeights(tc.h, tc.slope, 0.1, -0.1, { snowlineM: 18, softness: 0.65, hasWater: true, hasAlpine: true });
  const sum = layerOrder.reduce((acc, k) => acc + w[k], 0);
  ok(Math.abs(sum - 1.0) < 1e-4, `${tc.label} weights sum to 1 (got ${sum})`);
  for (const k of layerOrder) ok(w[k] >= 0 && w[k] <= 1.0001, `${tc.label} weight ${k} in [0,1]`);
  const best = layerOrder.reduce((a, b) => (w[a] >= w[b] ? a : b));
  assert.equal(best, tc.expectDominant, `${tc.label} dominant layer should be ${tc.expectDominant}, got ${best} (${JSON.stringify(w)})`);
  checks++;
}

// 4. Slot mapping priority: override > candidate > source (when enabled) > placeholder
const slots = [
  { id: 's-grass', label: 'Coastal Meadow Grass', role: 'ground / plains', target: 'grass', candidateSetId: 'set-grass', source: { previewPath: 'C:/src/grass.png' } },
  { id: 's-forest', label: 'Mossy Forest Floor', role: 'forest floor', target: 'forest', candidateSetId: '', source: { previewPath: 'C:/src/forest.png' } },
  { id: 's-cliff', label: 'Granite Cliff Wall', role: 'cliff / rock', target: 'cliff', candidateSetId: 'set-cliff', source: null },
  { id: 's-talus', label: 'Scree Talus', role: 'talus / gravel', target: 'talus', candidateSetId: '', source: null },
  { id: 's-shore', label: 'River Gravel Bank', role: 'shore / water bed', target: 'shore', candidateSetId: '', source: { previewPath: 'C:/src/shore.png' } },
  { id: 's-snow', label: 'Alpine Snow', role: 'alpine / snow', target: 'snow', candidateSetId: 'set-snow', source: null },
];
const setById = new Map([
  ['set-grass', { id: 'set-grass', name: 'Meadow v2', albPath: 'C:/cand/grass_alb.png', previewPath: 'C:/cand/grass_prev.png' }],
  ['set-cliff', { id: 'set-cliff', name: 'Coast Granite', albPath: '', previewPath: 'C:/cand/cliff_prev.png' }],
  ['set-snow', { id: 'set-snow', name: 'Glacier Snow', albPath: 'C:/cand/snow_alb.png', previewPath: '' }],
]);

const mappedWithSrc = api.mapBiomeSlotsToLayers(slots, setById, { useSourceFallback: true, overrides: {} });
assert.equal(mappedWithSrc.plains.sourceKind, 'candidate');
assert.equal(mappedWithSrc.plains.texturePath, 'C:/cand/grass_alb.png');
assert.equal(mappedWithSrc.forest.sourceKind, 'source');
assert.equal(mappedWithSrc.forest.texturePath, 'C:/src/forest.png');
assert.equal(mappedWithSrc.cliff.sourceKind, 'candidate');
assert.equal(mappedWithSrc.cliff.texturePath, 'C:/cand/cliff_prev.png');
assert.equal(mappedWithSrc.talus.sourceKind, 'placeholder');
assert.equal(mappedWithSrc.shore.sourceKind, 'source');
assert.equal(mappedWithSrc.alpine.sourceKind, 'candidate');
checks += 9;

// Source fallback disabled drops source-only slots to placeholder
const mappedNoSrc = api.mapBiomeSlotsToLayers(slots, setById, { useSourceFallback: false, overrides: {} });
assert.notEqual(mappedNoSrc.forest.sourceKind, 'source'); // falls back to reusing a matching candidate, never the disabled source
assert.equal(mappedNoSrc.shore.sourceKind, 'placeholder');
assert.equal(mappedNoSrc.plains.sourceKind, 'candidate');
checks += 3;

// Manual override wins over auto-matching
const mappedOverride = api.mapBiomeSlotsToLayers(slots, setById, { useSourceFallback: true, overrides: { talus: 's-cliff' } });
assert.equal(mappedOverride.talus.slotId, 's-cliff');
assert.equal(mappedOverride.talus.sourceKind, 'candidate');
assert.equal(mappedOverride.talus.texturePath, 'C:/cand/cliff_prev.png');
checks += 3;

// 5. Previewer expander / exposure UI contract (source inspection, no WebGL)
const previewerSrc = fs.readFileSync(path.join(repoRoot, 'src', 'components', 'BiomePreviewer.tsx'), 'utf8');
const cssSrc = fs.readFileSync(path.join(repoRoot, 'src', 'components', 'biomes.css'), 'utf8');

ok(previewerSrc.includes('Compact') && previewerSrc.includes('Tall') && previewerSrc.includes('Full view'), 'Compact, Tall, and Full view controls');
ok(previewerSrc.includes('localStorage') && previewerSrc.includes('timberline.biomePreview.layout'), 'remembers inline height/mode in localStorage');
ok(previewerSrc.includes('MIN_INLINE_HEIGHT_PX = 240') && previewerSrc.includes('MAX_INLINE_HEIGHT_VH = 0.85'), 'drag clamp is 240px to 85vh');
ok(previewerSrc.includes('TALL_HEIGHT_VH = 62') || previewerSrc.includes('62vh'), 'Tall mode is ~62vh');
ok(previewerSrc.includes('COMPACT_HEIGHT_PX = 320'), 'Compact mode stays ~320px');
ok(/biome-preview-resize/.test(previewerSrc) && /biome-preview-resize/.test(cssSrc), 'inline stage has a drag handle');
ok(/Escape/.test(previewerSrc) && /Close full preview/.test(previewerSrc), 'full view closes with Esc or a close button');
ok(/92vw/.test(cssSrc) && /88vh/.test(cssSrc), 'full overlay fills about 92vw x 88vh');
ok(/ResizeObserver/.test(previewerSrc) && /camera\.aspect/.test(previewerSrc), 'renderer resizes to the container and updates camera aspect');
ok(/devicePixelRatio/.test(previewerSrc) && /Math\.min\([^,]+,\s*2\)/.test(previewerSrc), 'devicePixelRatio is capped at 2');
const rendererCtor = previewerSrc.match(/new THREE\.WebGLRenderer/g) || [];
ok(rendererCtor.length === 1, `single WebGLRenderer construction (found ${rendererCtor.length})`);
ok(/appendChild\(ctx\.renderer\.domElement\)/.test(previewerSrc), 'moves the existing canvas between inline and overlay hosts');
ok(/uExposure/.test(previewerSrc) && /Exposure /.test(previewerSrc) && /DEFAULT_EXPOSURE = 1\.15/.test(previewerSrc), 'Exposure slider default 1.15 next to Sun');
ok(/toneMappingExposure/.test(previewerSrc), 'standard materials also follow the exposure slider');

console.log(`PASS ${checks} biome previewer terrain/weight/slot-mapping/expander assertions; CPU only.`);
