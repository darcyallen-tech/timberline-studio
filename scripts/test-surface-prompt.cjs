/* Cascading Prompt Assistant: ground, bark, and foliage paths for SD 1.5, Klein and MOSS.
   node scripts/test-surface-prompt.cjs
   CPU only. No generation. */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const eb = require('esbuild');

const out = path.resolve('.backups/surface_prompt_tests');
fs.mkdirSync(out, { recursive: true });
const bundle = (entry, name) => {
  const file = path.join(out, name);
  eb.buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', outfile: file });
  return require(file);
};
const S = bundle('src/lib/promptCascade.ts', 'cascade.cjs');
const A = bundle('src/lib/treePromptAssistant.ts', 'tree.cjs');
const H = bundle('src/lib/mossRewriteHandoff.ts', 'handoff.cjs');
let n = 0;
const ok = (v, m) => { assert.equal(Boolean(v), true, m); n++; };
const labels = (options) => options.map((option) => option.label);
const ids = (options) => options.map((option) => option.id);
const DETAIL = /\b(mossy|wet|weathered|dry|cracked|lichen|fossils|pitting)\b/gi;
const detailHits = (text) => text.toLowerCase().match(DETAIL) || [];

ok(labels(S.BIOMES).join('|') === 'Any|Boreal|Temperate Forest|Alpine|Coastal|Wetland|Meadow|Arid / Desert|Volcanic|Subarctic / Tundra|Riverbank / Shore', 'biomes are the cascading list');
ok(labels(S.SURFACES).join('|') === 'Bedrock / Rock|Soil / Dirt|Grass / Turf|Forest Floor|Gravel / Scree|Sand / Shore|Mud / Peat|Snow / Ice|Moss / Lichen', 'surface types');
for (const label of ['Granite', 'Basalt', 'Slate', 'Dolomite', 'Limestone', 'Sandstone', 'Quartzite', 'Cobble']) ok(labels(S.materialsFor('any', 'bedrock')).includes(label), `bedrock material ${label}`);
for (const label of ['Dark Loam', 'Clay', 'Silt', 'Podzol', 'Forest Soil', 'Dry Earth']) ok(labels(S.materialsFor('any', 'soil')).includes(label), `soil material ${label}`);
for (const label of ['Flat / Even', 'Rolling / Clumped', 'Cracked / Layered', 'Fractured Cliff', 'Talus / Scree', 'Pebble / Gravel']) ok(labels(S.FORMS).includes(label), `form ${label}`);
ok(labels(S.primaryOptions('ground'))[0] === 'Natural / Auto' && labels(S.primaryOptions('tree'))[0] === 'Natural', 'primary colour defaults are named Natural');
for (const label of ['Grey', 'Black', 'Warm Brown', 'Reddish Brown', 'Dark Brown', 'Tan / Ochre', 'Olive', 'Deep Green', 'Pale / Cream', 'Charcoal', 'Slate Blue-Grey', 'Rust / Iron', 'White / Snow']) {
  ok(labels(S.primaryOptions('ground')).includes(label) && labels(S.secondaryOptions('natural')).includes(label), `colour ${label}`);
}
ok(labels(S.secondaryOptions('grey'))[0] === 'None' && !labels(S.secondaryOptions('grey')).includes('Grey'), 'secondary defaults to None and hides the primary colour');
ok(labels(S.CASCADE_DETAILS).join('|') === 'mossy|wet|weathered|dry|cracked|lichen|fossils|pitting', 'opt-in details');
ok(S.CASCADE_DEFAULT.ground.details.length === 0 && S.CASCADE_DEFAULT.bark.details.length === 0 && S.CASCADE_DEFAULT.foliage.details.length === 0, 'details default off');

const granite = 'Granite bedrock surface.';
const veins = 'thin quartz veins';
const caption = 'Seamless tileable granite bedrock with thin quartz veins, flat even light. Albedo map for a 3D game.';
ok(H.materialAfterRewrite({ rewrittenPrompt: '  ', subject: granite, extra: veins, presetKey: 'rock' }) == null, 'empty rewritten caption leaves Material alone');
const folded = H.foldMaterialExtra(granite, veins, 'rock');
ok(folded.includes(veins) && folded.startsWith(granite.trim()), 'extra details fold onto the rock prompt');
const handed = H.materialAfterRewrite({ rewrittenPrompt: `  ${caption}  `, subject: granite, extra: veins, presetKey: 'rock' });
ok(handed.subject === caption && handed.extra === '' && handed.clearedExtra, 'rewritten caption fills Material and clears folded extra');
const again = H.foldMaterialExtra(handed.subject, handed.extra, 'rock');
ok(again === caption && (again.match(/thin quartz veins/g) || []).length === 1, 'the next prompt does not append the extra a second time');
const kept = H.materialAfterRewrite({ rewrittenPrompt: caption, subject: 'bark texture', extra: veins, presetKey: 'bark' });
ok(kept.subject === caption && kept.extra === veins && !kept.clearedExtra, 'extra that was not folded stays put');
ok(H.materialAfterRewrite({ rewrittenPrompt: caption, subject: granite, extra: '   ', presetKey: 'rock' }).extra === '   ', 'blank extra is not treated as folded text');
const shore = 'wet shore sand, fine pale grains, shell flecks';
ok(H.verbatimRewrittenPrompt({ subject: shore, extra: '', presetKey: 'sand', caption: `  ${shore}  ` }) === shore, 'a rewritten caption is sent unchanged so the embed cache key matches');
ok(H.verbatimRewrittenPrompt({ subject: `${shore}, seamless tileable texture`, extra: '', presetKey: 'sand', caption: shore }) == null, 'camera tags glued onto the caption are not the cached key');
ok(H.verbatimRewrittenPrompt({ subject: shore, extra: 'quartz', presetKey: 'rock', caption: shore }) == null, 'extra details typed back in are not treated as the cached caption');
ok(H.verbatimRewrittenPrompt({ subject: caption, extra: '', presetKey: 'rock', caption }) === caption, 'the rock caption stays verbatim once extra is cleared');

ok(!ids(S.surfacesFor('arid')).includes('snow') && !ids(S.surfacesFor('arid')).includes('mud'), 'arid hides snow and wetland peat surfaces');
ok(ids(S.surfacesFor('alpine')).includes('bedrock') && ids(S.surfacesFor('alpine')).includes('gravel') && ids(S.surfacesFor('alpine')).includes('snow') && labels(S.materialsFor('alpine', 'grass')).includes('Alpine Turf'), 'alpine keeps bedrock, scree, snow and alpine turf');
const snowy = S.patchCascade(S.CASCADE_DEFAULT, { ground: { biome: 'alpine', surface: 'snow', material: 'ice', form: 'flat' } });
ok(snowy.ground.surface === 'snow' && snowy.ground.material === 'ice', 'alpine can select snow and ice');
const dried = S.patchCascade(snowy, { ground: { biome: 'arid' } });
ok(dried.ground.surface !== 'snow' && ids(S.surfacesFor('arid')).includes(dried.ground.surface) && dried.ground.material !== 'ice', 'switching to arid resets the snow surface and its material');
ok(!ids(S.materialsFor(dried.ground.biome, dried.ground.surface)).includes('wetland-peat'), 'arid cannot keep wetland peat');

const families = labels(S.familiesFor('north-america', 'conifer'));
for (const label of ['Spruce', 'Fir', 'Pine', 'Cedar', 'Hemlock', 'Larch']) ok(families.includes(label), `north american conifer family ${label}`);
for (const label of ['Maple', 'Oak', 'Birch', 'Alder', 'Aspen', 'Cottonwood', 'Dogwood', 'Madrone', 'Willow']) ok(labels(S.familiesFor('north-america', 'broadleaf')).includes(label), `north american broadleaf family ${label}`);
ok(labels(S.speciesFor('north-america', 'conifer', 'spruce')).includes('Alpine Spruce') && labels(S.speciesFor('north-america', 'conifer', 'spruce')).includes('Sitka Spruce') && labels(S.speciesFor('north-america', 'conifer', 'spruce')).includes('Engelmann Spruce') && labels(S.speciesFor('north-america', 'conifer', 'spruce')).includes('White Spruce'), 'spruce species include alpine, sitka, engelmann and white');
ok(labels(S.speciesFor('north-america', 'conifer', 'fir')).includes('Douglas-fir'), 'fir family keeps Douglas-fir');
ok(labels(S.speciesFor('north-america', 'broadleaf', 'willow')).includes('Weeping Willow'), 'willow keeps weeping willow');
const europeSpruce = S.patchCascade(S.CASCADE_DEFAULT, { surfaceCategory: 'bark', bark: { region: 'europe', group: 'conifer', family: 'spruce', species: 'picea-alpina' } });
ok(europeSpruce.bark.species !== 'picea-alpina' && ids(S.speciesFor('europe', 'conifer', 'spruce')).includes(europeSpruce.bark.species), 'european spruce cannot keep an alpine north-american species');

for (const row of S.TREE_SPECIES) {
  const hit = A.compileTreePrompt(`${row.query} bark`, 'sd15');
  ok(hit.matched && !hit.fallback, `${row.label} bark query resolves`);
  if (!row.generic) ok(!!hit.speciesId, `${row.label} keeps a species prompt`);
}
const alpineHit = A.compileTreePrompt('alpine spruce bark', 'sd15');
ok(alpineHit.speciesId === 'picea-alpina' && /fine loose scales/i.test(alpineHit.text), 'alpine spruce keeps its own bark prompt');

const ground = S.patchCascade(S.CASCADE_DEFAULT, { ground: { biome: 'boreal', surface: 'bedrock', material: 'granite', primary: 'grey', secondary: 'black', form: 'cliff', details: [] } });
ok(ground.ground.primary === 'grey' && ground.ground.secondary === 'black' && ground.ground.form === 'cliff', 'ground path keeps grey granite with black');
for (const family of ['sd15', 'flux2-klein-4b', 'moss']) {
  const compiled = S.compileCascade(ground, family);
  const full = family === 'sd15' ? `${compiled.text}, ${S.GROUND_SD_CAMERA}` : compiled.text;
  ok(compiled.family === (family === 'sd15' ? 'sd15' : family === 'moss' ? 'moss' : 'flux2-klein-4b') && compiled.card === 'rock', `${family} ground card`);
  ok(/grey granite bedrock/i.test(compiled.text) && /black flecks and veins/i.test(compiled.text) && /boreal/i.test(compiled.text) && /fractured cliff/i.test(compiled.text), `${family} compiles grey granite with black flecks in boreal`);
  ok(detailHits(full).length === 0, `${family} ground injects no optional details: ${full}`);
  ok(compiled.dropped.length === 0, `${family} ground keeps the selected terms`);
  if (family === 'sd15') ok(S.cascadeClipTokens(full) <= 75 && !/seamless tileable/i.test(compiled.text), 'SD ground subject stays inside 75 tokens and leaves the camera to the panel');
  else ok(/seamless tileable/i.test(compiled.text) && /albedo map for a 3d game/i.test(compiled.text), `${family} ground prose is a complete albedo prompt`);
}
const mossy = S.compileCascade(S.patchCascade(ground, { ground: { details: ['mossy', 'fossils'] } }), 'sd15');
ok(detailHits(mossy.text).sort().join('|') === 'fossils|mossy', 'checked ground details are the only detail words');
const cleared = S.compileCascade(S.patchCascade(mossy.state, { ground: { details: [] } }), 'moss');
ok(detailHits(cleared.text).length === 0, 'clearing details removes them from the MOSS prompt');

const bark = S.patchCascade(S.CASCADE_DEFAULT, { surfaceCategory: 'bark', bark: { region: 'north-america', group: 'conifer', family: 'spruce', species: 'picea-alpina', age: 'old-growth', primary: 'natural', secondary: 'none', details: [] } });
const leaf = S.patchCascade(bark, { mode: 'foliage', foliage: { type: 'tree', region: 'north-america', group: 'conifer', family: 'spruce', species: 'picea-alpina', age: 'old-growth', primary: 'natural', secondary: 'none', details: [] } });
for (const family of ['sd15', 'flux2-klein-4b', 'moss']) {
  const barkCompiled = S.compileCascade(bark, family);
  const leafCompiled = S.compileCascade(leaf, family);
  const barkFull = family === 'sd15' ? `${barkCompiled.text}, ${S.BARK_SD_CAMERA}` : barkCompiled.text;
  const leafFull = family === 'sd15' ? `${leafCompiled.text}, ${S.FOLIAGE_SD_CAMERA}` : leafCompiled.text;
  ok(/alpine spruce/i.test(barkCompiled.text) && /fine loose scales/i.test(barkCompiled.text) && /old growth/i.test(barkCompiled.text) && barkCompiled.card === 'bark' && barkCompiled.tree.speciesId === 'picea-alpina', `${family} bark path is old-growth alpine spruce`);
  ok(/alpine spruce/i.test(leafCompiled.text) && /short stiff four-sided/i.test(leafCompiled.text) && leafCompiled.card === 'fir' && leafCompiled.tree.speciesId === 'picea-alpina', `${family} foliage path keeps the spruce card and species`);
  ok(detailHits(barkFull).length === 0 && detailHits(leafFull).length === 0, `${family} tree paths inject no optional details`);
  ok(barkCompiled.text !== leafCompiled.text, `${family} bark and foliage differ`);
  if (family === 'sd15') ok(S.cascadeClipTokens(barkFull) <= 75 && S.cascadeClipTokens(leafFull) <= 75, `${family} tree prompts fit the camera budget`);
  else ok(/solid black background|pitch-black background/i.test(leafCompiled.text) && /left center/i.test(leafCompiled.text), `${family} spruce foliage keeps the left stem anchor`);
}
const mature = S.compileCascade(S.patchCascade(bark, { bark: { age: 'mature' } }), 'sd15');
ok(!/old growth|young smoother/i.test(mature.text), 'mature age does not inject young or old-growth wording');
for (const family of ['sd15', 'flux2-klein-4b', 'moss']) {
  const coloured = S.compileCascade(S.patchCascade(bark, { bark: { primary: 'warm-brown', secondary: 'black' } }), family);
  ok(/warm brown/i.test(coloured.text) && /black flecks/i.test(coloured.text) && /fine loose scales/i.test(coloured.text), `${family} bark keeps structure and adds both colours`);
}
const willow = S.compileCascade(S.patchCascade(S.CASCADE_DEFAULT, { mode: 'foliage', foliage: { type: 'tree', region: 'north-america', group: 'broadleaf', family: 'willow', species: 'salix-babylonica', age: 'mature' } }), 'moss');
ok(/top center/i.test(willow.text) && /pitch-black background/i.test(willow.text) && !/bottom center/i.test(willow.text) && willow.card === 'twig', 'weeping willow foliage still hangs from the top');

ok(!ids(S.variantsFor('shrub', 'arid')).includes('salal') && !ids(S.variantsFor('shrub', 'coastal')).includes('salal') && ids(S.variantsFor('shrub', 'arid')).includes('bigsagebrush'), 'public shrubs do not list salal');
S.setPackUnderstory([{ id: 'salal', label: 'Salal', type: 'shrub', phrase: 'leathery oval salal leaves, glossy dark green', biomes: ['temperate-forest', 'coastal', 'wetland'], card: 'salal' }]);
ok(ids(S.variantsFor('shrub', 'coastal')).includes('salal'), 'a loaded content pack puts salal back');
S.setPackUnderstory([]);
const sword = S.patchCascade(S.CASCADE_DEFAULT, { mode: 'foliage', foliage: { type: 'fern', biome: 'temperate-forest', variant: 'swordfern' } });
const aridFern = S.patchCascade(sword, { foliage: { biome: 'arid' } });
ok(aridFern.foliage.variant !== 'swordfern' && ids(S.variantsFor('fern', 'arid')).includes(aridFern.foliage.variant), 'arid fern resets off sword fern');
for (const family of ['sd15', 'flux2-klein-4b', 'moss']) {
  const fern = S.compileCascade(S.patchCascade(sword, { foliage: { biome: 'coastal', variant: 'swordfern', primary: 'deep-green', secondary: 'none', details: [] } }), family);
  const full = family === 'sd15' ? `${fern.text}, ${S.FOLIAGE_SD_CAMERA}` : fern.text;
  ok(/sword fern/i.test(fern.text) && /deep green/i.test(fern.text) && fern.card === 'fern' && detailHits(full).length === 0, `${family} sword fern compiles with its colour and no extra details`);
  if (family !== 'sd15') ok(/solid black background/i.test(fern.text) && /bottom center/i.test(fern.text) && /pitch-black background/i.test(fern.text), `${family} understory keeps the bottom anchor and black field`);
  else ok(S.cascadeClipTokens(full) <= 75, 'SD sword fern fits with the foliage camera');
}
const shrub = S.compileCascade(S.patchCascade(S.CASCADE_DEFAULT, { mode: 'foliage', foliage: { type: 'shrub', biome: 'coastal', variant: 'salmonberry', primary: 'natural', secondary: 'black' } }), 'sd15');
ok(/salmonberry/i.test(shrub.text) && /black accents/i.test(shrub.text) && shrub.card === 'lowbush', 'salmonberry keeps the low-bush card and secondary colour');

const React = require('react');
let slots = [], cursor = 0;
const stub = {
  ...React,
  useState(v) { const i = cursor++; if (!(i in slots)) slots[i] = typeof v === 'function' ? v() : v; return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
  useRef(v) { const i = cursor++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; },
  useMemo: (f) => f(),
  useCallback: (f) => f,
  useEffect() {},
};
global.localStorage = { getItem: () => null, setItem() {} };
global.window = { rockStudio: { texgenRun: async () => ({ ok: false, error: 'CPU test intercept' }) }, addEventListener() {}, removeEventListener() {} };
const marker = '  return (\n    <div ref={pageRef}';
let panel = fs.readFileSync('src/components/TextureGenPanel.tsx', 'utf8').replace(/\r\n/g, '\n');
assert(panel.includes(marker));
panel = panel.replace(marker, '  globalThis.__surface = { applyTreePrompt, applyPreset, chooseModel, setModels, setStatus, setSubject, setRockExtra, setCur, applyRewrittenPrompt, attachMossReference, subject, rockExtra, promptOut, isKlein, isMoss, presetKey, cascade, mossEnhancer, mossRef, mossRewriterMode, modelArgs };\n' + marker);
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
    { id: 'flux2-klein-4b', name: 'FLUX.2 klein', runner: 'klein', installed: true },
    { id: 'moss', name: 'MOSS-Image', runner: 'moss', installed: true },
  ],
};
let tree;
const render = () => { cursor = 0; tree = Panel({ collectionDir: 'CPU-only' }); return global.__surface; };
const walk = (node, fn) => { if (!node || typeof node !== 'object') return; if (Array.isArray(node)) { node.forEach((item) => walk(item, fn)); return; } fn(node); walk(node.props?.children, fn); };
const text = (node) => { if (node == null || typeof node === 'boolean') return ''; if (Array.isArray(node)) return node.map(text).join(''); if (typeof node === 'string' || typeof node === 'number') return String(node); return text(node.props?.children); };
const find = (fn) => { let hit; walk(tree, (node) => { if (!hit && fn(node)) hit = node; }); assert(hit, 'control not found'); return hit; };
const buttons = () => { const out = []; walk(tree, (node) => { if (node.type === 'button') out.push(text(node.props.children).replace(/\s+/g, ' ').trim()); }); return out; };
let ui = render();
ui.setModels(models);
ui = render();
const optionText = (label) => { const values = []; walk(find((node) => node.type === 'select' && node.props['aria-label'] === label), (node) => { if (node.type === 'option') values.push(text(node.props.children)); }); return values; };
const choose = (label, value) => { find((node) => node.type === 'select' && node.props['aria-label'] === label).props.onChange({ target: { value } }); ui = render(); };
const press = (label) => { find((node) => node.type === 'button' && text(node.props.children).replace(/\s+/g, ' ').trim() === label).props.onClick(); ui = render(); };

const removed = ['Ground', 'Beach sand', 'Cobble', 'Bark', 'Bark + moss', 'Rock / ground', 'Tree moss', 'Tree lichen', 'Ground moss'];
for (const label of removed) ok(!buttons().includes(label), `preset chip ${label} is gone`);
ok(buttons().includes('Surface') && buttons().includes('Foliage'), 'Surface | Foliage toggle remains');
ok(buttons().includes('Ground Surface') && buttons().includes('Bark Surface'), 'surface category toggle is inside the assistant');
ok(!text(tree).includes('Environment look'), 'environment look section is gone');
const chipRows = [];
walk(tree, (node) => { if (node.type === 'div' && node.props?.style?.gridTemplateColumns === '62px 1fr') chipRows.push(text(node.props.children?.[0])); });
ok(chipRows.length === 0, 'material, colour, condition and scale chip bank is gone');
ok(find((node) => node.type === 'textarea' && node.props['aria-label'] === 'Material prompt'), 'material prompt stays editable');
ok(S.detailsFor(ui.cascade).every((detail) => find((node) => node.type === 'input' && node.props['aria-label'] === `Opt-in detail ${detail.label}`).props.checked === false), 'visible detail checkboxes render off');

choose('Biome', 'alpine');
choose('Surface Type', 'snow');
ok(ui.cascade.ground.surface === 'snow' && /snow/i.test(ui.subject), 'alpine snow compiles');
choose('Biome', 'arid');
ok(!optionText('Surface Type').includes('Snow / Ice') && ui.cascade.ground.surface !== 'snow' && !/snow ice|fresh snow/i.test(ui.subject), 'arid dropdown drops snow and the prompt follows');
choose('Biome', 'boreal');
choose('Surface Type', 'bedrock');
choose('Material', 'granite');
choose('Primary Colour', 'grey');
choose('Secondary Colour', 'black');
choose('Form / Scale', 'cliff');
ok(/grey granite bedrock/i.test(ui.subject) && /black flecks and veins/i.test(ui.subject) && /boreal/i.test(ui.subject) && /fractured cliff/i.test(ui.subject) && /top-down orthographic/.test(ui.promptOut) && detailHits(ui.promptOut).length === 0, 'panel ground path compiles without optional details');
find((node) => node.type === 'input' && node.props['aria-label'] === 'Opt-in detail mossy').props.onChange();
ui = render();
ok(/\bmossy\b/i.test(ui.promptOut) && !/\bwet\b/i.test(ui.promptOut) && !/\bfossils\b/i.test(ui.promptOut), 'checking mossy adds only that detail');
ui.chooseModel('flux2-klein-4b');
ui = render();
ok(ui.isKlein && /seamless tileable/i.test(ui.promptOut) && /grey granite/i.test(ui.promptOut) && /\bmossy\b/i.test(ui.promptOut), 'Klein rebuilds the same cascade as prose');
ui.chooseModel('moss');
ui = render();
ok(ui.isMoss && /albedo map for a 3d game/i.test(ui.promptOut) && /\bmossy\b/i.test(ui.promptOut) && detailHits(ui.promptOut).filter((word) => word !== 'mossy').length === 0, 'MOSS keeps the checked detail and no others');
find((node) => node.type === 'input' && node.props['aria-label'] === 'Opt-in detail mossy').props.onChange();
ui = render();
ok(detailHits(ui.promptOut).length === 0, 'unchecking mossy removes it from the MOSS prompt');

press('Bark Surface');
choose('Region', 'north-america');
choose('Tree Group', 'conifer');
choose('Family', 'spruce');
choose('Species', 'picea-alpina');
choose('Age', 'old-growth');
ok(/fine loose scales/i.test(ui.subject) && /old growth/i.test(ui.subject) && ui.presetKey === 'bark' && detailHits(ui.promptOut).length === 0, 'bark assistant restores alpine spruce and switches to the bark card');
ui.chooseModel('sd15');
ui = render();
ok(/straight-on flat orthographic/.test(ui.promptOut) && !/top-down orthographic/.test(ui.promptOut), 'bark SD prompt uses the straight-on camera');

press('Foliage');
choose('Foliage Type', 'tree');
choose('Region', 'north-america');
choose('Tree Group', 'conifer');
choose('Family', 'spruce');
choose('Species', 'picea-alpina');
choose('Age', 'old-growth');
ok(ui.presetKey === 'fir' && /short stiff four-sided/i.test(ui.subject), 'foliage assistant switches to the spruce card');
ui.chooseModel('moss');
ui = render();
ok(/left center/i.test(ui.subject) && /pitch-black background/i.test(ui.subject) && ui.promptOut === ui.subject, 'MOSS foliage keeps the species anchor and is not framed twice');
choose('Foliage Type', 'shrub');
choose('Biome / Region', 'coastal');
choose('Species / Variant', 'salmonberry');
ok(/salmonberry/i.test(ui.subject) && ui.presetKey === 'lowbush', 'understory salmonberry uses the low-bush card');
choose('Biome / Region', 'arid');
ok(!optionText('Species / Variant').includes('Salmonberry') && ui.cascade.foliage.variant !== 'salmonberry', 'arid shrub list drops salmonberry and resets the variant');

const beforeTree = ui.subject;
ui.applyTreePrompt('western red cedar bark');
ui = render();
ok(ui.subject !== beforeTree && /fibrous|strips/i.test(ui.subject), 'tree Prompt Assistant still replaces the surface prompt');
ui.applyTreePrompt('western red cedar leaves');
ui = render();
ok(ui.presetKey === 'cedar' && /scale/i.test(ui.subject), 'foliage Prompt Assistant still switches cards');
ui.applyPreset('ground');
ui = render();
ok(/soil surface/i.test(ui.subject), 'preset reset still restores the ground card prompt');
const panelMod = require(path.join(out, 'panel.cjs'));
ok(S.GROUND_SD_CAMERA === panelMod.CAMERA && S.BARK_SD_CAMERA === panelMod.BARK_CAMERA && S.FOLIAGE_SD_CAMERA === panelMod.cameraFor('black'), 'cascade cameras match the panel');

const ownText = (node) => (typeof node.props?.children === 'string' ? node.props.children : '');
const ariaOrder = () => { const labels = []; walk(tree, (node) => { const label = node.props?.['aria-label']; if (label) labels.push(label); }); return labels; };
const negativeControls = () => { const hits = []; walk(tree, (node) => { if ((node.type === 'textarea' || node.type === 'input') && node.props?.['aria-label'] === 'Negative prompt') hits.push(node); }); return hits; };
ui.setStatus({ ok: true, gpu: 'Test GPU', torch: '0', models: { sd15: true, lcm: false, inpaint: false } });
ui = render();
let order = ariaOrder();
ok(order.indexOf('Material prompt') >= 0 && order.indexOf('Material prompt') < order.indexOf('Negative prompt'), 'negative prompt sits under Material');
ok(negativeControls().length === 1 && negativeControls()[0].type === 'input', 'SD has one negative prompt field');
ok(text(tree).includes('Negative \u2248') && /\/75 tokens/.test(text(tree)), 'SD negative token counter stays');
ok(!text(tree).includes('Negative prompt is not used'), 'SD uses the negative prompt');
ok(!ariaOrder().includes('Prompt Rewriter'), 'Prompt Rewriter is hidden until MOSS is selected');
ui.applyPreset('rock');
ui = render();
order = ariaOrder();
ok(order.indexOf('Material prompt') < order.indexOf('Extra details') && order.indexOf('Extra details') < order.indexOf('Negative prompt'), 'negative prompt follows Material and Extra details');
ui.chooseModel('moss');
ui = render();
const toggle = find((node) => node.type === 'input' && node.props['aria-label'] === 'Prompt Rewriter');
ok(toggle.props.type === 'checkbox' && toggle.props.checked === false, 'Prompt Rewriter defaults off');
ok(text(tree).includes('enhancer off'), 'status says enhancer off');
ok(negativeControls().length === 1 && negativeControls()[0].type === 'textarea', 'MOSS standard keeps one negative prompt box');
ok(!text(tree).includes('Negative prompt is not used'), 'MOSS standard still sends the negative prompt');
choose('MOSS sampler', 'fast');
const fastNote = find((node) => ownText(node) === '[Negative prompt is not used in MOSS Fast 8-step (CFG 1) mode]');
ok(fastNote.props.style.color === 'var(--warn)', 'MOSS fast notice is the yellow bracket');
ok(negativeControls().length === 1, 'MOSS fast still shows the negative prompt box');
toggle.props.onChange({ target: { checked: true } });
ui = render();
ok(find((node) => node.type === 'input' && node.props['aria-label'] === 'Prompt Rewriter').props.checked === true, 'Prompt Rewriter can be turned on');
ok(text(tree).includes('enhancer on'), 'status says enhancer on');
ui.chooseModel('flux2-klein-4b');
ui = render();
const kleinNote = find((node) => ownText(node) === '[Negative prompt is not used with FLUX.2 Klein]');
ok(kleinNote.props.style.color === 'var(--warn)', 'Klein notice is the yellow bracket');
ok(negativeControls().length === 1, 'Klein still shows the negative prompt box');
ok(!text(tree).includes('MOSS Fast 8-step'), 'Klein notice replaces the MOSS fast notice');
ok(!ariaOrder().includes('Prompt Rewriter'), 'Prompt Rewriter is not shown for Klein');
ui.chooseModel('sd15');
ui = render();
ok(text(tree).includes('Negative \u2248') && !text(tree).includes('Negative prompt is not used'), 'switching back to SD restores the token counter');

ui.chooseModel('moss');
ui = render();
press('Surface');
press('Ground Surface');
choose('Surface Type', 'bedrock');
choose('Material', 'granite');
ui = render();
ok(ui.presetKey === 'rock' && ui.subject.length > 0, 'granite bedrock is the rock card');
const assistantPrompt = ui.subject;
ui.setRockExtra('thin quartz veins');
ui = render();
ok(ui.promptOut.includes('thin quartz veins') && ui.promptOut.includes(assistantPrompt.slice(0, 24)), 'extra details are folded into the prompt sent to the rewriter');
const sent = ui.promptOut;
find((node) => node.type === 'input' && node.props['aria-label'] === 'Prompt Rewriter').props.onChange({ target: { checked: true } });
ui = render();
ok(ui.mossEnhancer === true, 'Prompt Rewriter is on before the caption comes back');
const mossCaption = 'Seamless tileable grey granite bedrock with thin quartz veins, flat even light. Albedo map for a 3D game.';
ok(ui.applyRewrittenPrompt('   ') == null && ui.subject === assistantPrompt, 'a blank rewritten caption does not touch Material');
ui = render();
ui.applyRewrittenPrompt(`  ${mossCaption}  `);
ui = render();
ok(ui.subject === mossCaption, 'Material prompt box shows the rewritten caption');
ok((ui.rockExtra || '') === '', 'folded extra details are cleared');
ok(ui.promptOut === mossCaption, 'the next generation sends the caption alone');
ui.applyRewrittenPrompt(shore);
ui = render();
ok(ui.subject === shore && ui.promptOut === shore, 'a short rewritten caption is not given camera tags');
ok(!ui.promptOut.includes('top-down orthographic view'), 'the SD camera suffix stays off the rewritten caption');
ui.applyRewrittenPrompt(mossCaption);
ui = render();
ok(!ui.promptOut.endsWith(sent.slice(sent.indexOf('thin quartz veins'))), 'the folded extra is not appended after the caption');
ok((ui.promptOut.match(/thin quartz veins/g) || []).length === 1, 'the quartz phrase appears once');
ok(ui.mossEnhancer === true, 'Prompt Rewriter stays checked');
ui.setCur({
  seed: 7,
  albedo: { png: 'cpu.png' },
  seam: { ok: true, ratio: 0, segments: { vertical: [], horizontal: [] }, detail: { vertical: { dE: 0 }, horizontal: { dE: 0 } } },
  urls: {},
  info: 'done',
  rewrittenPrompt: mossCaption,
});
ui = render();
const readout = text(find((node) => node.props && node.props['aria-label'] === 'Rewritten prompt'));
ok(readout.includes('Prompt Rewriter:') && readout.includes(mossCaption), 'Prompt Rewriter readout shows the caption under the result');
const beforeReset = ui.cascade;
press('Reset');
const restored = S.compileCascade(S.resetCascade(beforeReset), 'moss').text;
ok(ui.subject === restored && ui.subject !== mossCaption, 'Reset restores the current assistant prompt');
ok(find((node) => node.type === 'input' && node.props['aria-label'] === 'Prompt Rewriter').props.checked === true, 'Reset does not uncheck Prompt Rewriter');

const rewriterMode = find((node) => node.type === 'select' && node.props['aria-label'] === 'Prompt Rewriter mode');
ok(rewriterMode.props.value === 'auto', 'Prompt Rewriter mode defaults to Auto');
ok(optionText('Prompt Rewriter mode').join('|') === 'Auto|Fast (GPU)|Low VRAM (Layer stream)', 'Prompt Rewriter mode offers Auto, Fast GPU, and layer streaming');
ok(ui.modelArgs().rewriterMode === 'auto' && ui.modelArgs().enhancer === true && ui.modelArgs().reference == null, 'generate args keep Auto rewriter mode until a photo is attached');
choose('Prompt Rewriter mode', 'gpu');
ok(ui.mossRewriterMode === 'gpu' && ui.modelArgs().rewriterMode === 'gpu', 'Fast GPU rewriter mode is sent with the generation');
choose('Prompt Rewriter mode', 'stream');
ok(ui.modelArgs().rewriterMode === 'stream', 'Low VRAM layer stream is sent with the generation');
choose('Prompt Rewriter mode', 'auto');
ok(text(tree).includes('Prompt Rewriter') && text(tree).includes('vision tower'), 'MOSS says the reference photo goes through the Prompt Rewriter');
ui.attachMossReference('D:/refs/lichen-bark.png');
ui = render();
ok(ui.mossRef.endsWith('lichen-bark.png') && ui.mossEnhancer === true, 'attaching a reference photo turns the Prompt Rewriter on');
ok(ui.modelArgs().reference.endsWith('lichen-bark.png') && ui.modelArgs().enhancer === true, 'MOSS generate args include the reference photo and run the rewriter');
find((node) => node.type === 'input' && node.props['aria-label'] === 'Prompt Rewriter').props.onChange({ target: { checked: false } });
ui = render();
ok(ui.mossEnhancer === false && ui.modelArgs().enhancer === false && ui.modelArgs().reference == null, 'unchecking Prompt Rewriter ignores the attached reference photo');
ok(text(tree).includes('Reference photo is only used when Prompt Rewriter is on'), 'the panel says the photo is unused while Prompt Rewriter is off');
find((node) => node.type === 'button' && node.props['aria-label'] === 'Clear MOSS reference').props.onClick();
ui = render();
ok(ui.mossRef === '' && ui.modelArgs().reference == null && ui.modelArgs().enhancer === false, 'clearing the reference photo drops it from the generate args');
ui.chooseModel('flux2-klein-4b');
ui = render();
ok(!ariaOrder().includes('MOSS reference photo') && !ariaOrder().includes('Prompt Rewriter mode'), 'MOSS reference photo controls are hidden for Klein');

console.log('PASS', n, 'cascading prompt assistant assertions');
