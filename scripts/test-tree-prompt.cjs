// Prompt Assistant: cheat sheet retrieval, species overrides, fallback, templates, and the real panel Compile path.
const fs = require('fs'), path = require('path'), eb = require('esbuild'), assert = require('node:assert/strict'), Module = require('module');
const out = path.resolve('.backups/tree_prompt_tests');
fs.mkdirSync(out, { recursive: true });
function bundle(entry, name) {
  const f = path.join(out, name);
  eb.buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic', outfile: f });
  return require(f);
}
const A = bundle('src/lib/treePromptAssistant.ts', 'assistant.cjs');
const S = bundle('src/lib/texgenSettings.ts', 'settings.cjs');
const P = bundle('src/components/PlantPicker.tsx', 'picker.cjs');
let checks = 0;
const ok = (v, msg) => { if (!v) throw new Error(msg); checks++; };
const groups = A.treeGroups();
ok(groups.length >= 20 && groups.length <= 25, `genus groups are ${groups.length}, expected 20 to 25`);
const names = [
  ['western red cedar bark', 'thuja', 'thuja-plicata', 'bark'],
  ['western redcedar bark', 'thuja', 'thuja-plicata', 'bark'],
  ['western red-cedar leaves', 'thuja', 'thuja-plicata', 'foliage'],
  ['thuja plicata bark', 'thuja', 'thuja-plicata', 'bark'],
  ['canoe cedar bark', 'thuja', 'thuja-plicata', 'bark'],
  ['douglas fir foliage', 'pseudotsuga', 'pseudotsuga-menziesii', 'foliage'],
  ['douglass fir bark', 'pseudotsuga', 'pseudotsuga-menziesii', 'bark'],
  ['western hemlock needles', 'tsuga', 'tsuga-heterophylla', 'foliage'],
  ['sitka spruce bark', 'picea', 'picea-sitchensis', 'bark'],
  ['ponderosa pine bark', 'pinus', 'pinus-ponderosa', 'bark'],
  ['western white pine bark', 'pinus', 'pinus-monticola', 'bark'],
  ['bigleaf maple leaves', 'acer', 'acer-macrophyllum', 'foliage'],
  ['paper birch bark', 'betula', 'betula-papyrifera', 'bark'],
  ['yellow birch bark', 'betula', 'betula-alleghaniensis', 'bark'],
  ['garry oak bark', 'quercus', 'quercus-garryana', 'bark'],
  ['pacific madrone bark', 'arbutus', 'arbutus-menziesii', 'bark'],
  ['weeping willow leaves', 'salix', 'salix-babylonica', 'foliage'],
  ['quaking aspen bark', 'populus', 'populus-tremuloides', 'bark'],
];
for (const [query, group, species, target] of names) {
  const hit = A.compileTreePrompt(query, 'sd15');
  ok(hit.matched && hit.groupId === group && hit.speciesId === species && hit.target === target, `${query} resolved to ${hit.groupId}/${hit.speciesId}/${hit.target}`);
}
const plain = A.compileTreePrompt('western red cedar bark', 'sd15');
ok(!/moss/i.test(plain.text), 'moss stays off until asked: ' + plain.text);
ok(/fibrous|strips/i.test(plain.text), 'redcedar bark structure');
const mossy = A.compileTreePrompt('Thuja plicata bark mossy', 'moss');
ok(/moss/.test(mossy.text) && mossy.modifiers.includes('mossy') && mossy.family === 'moss', 'mossy is opt-in on the MOSS template');
const paper = A.compileTreePrompt('paper birch bark', 'sd15');
const yellow = A.compileTreePrompt('yellow birch bark', 'sd15');
ok(paper.text !== yellow.text && /white|cream/i.test(paper.text) && /bronze|yellow/i.test(yellow.text), 'birch species override colour');
const plated = A.compileTreePrompt('ponderosa pine bark', 'flux2-klein-4b');
const white = A.compileTreePrompt('eastern white pine bark', 'flux2-klein-4b');
ok(/plate/i.test(plated.text) && /smooth|fine|scale/i.test(white.text) && plated.text !== white.text, 'yellow pine and white pine bark differ');
const unknown = A.compileTreePrompt('baobab leaves', 'sd15');
ok(unknown.fallback && !unknown.matched && /baobab/.test(unknown.text) && /no cheat-sheet match/i.test(unknown.status), 'unknown species falls back with a status note');
for (const family of ['sd15', 'flux2-klein-4b', 'moss']) {
  const bark = A.compileTreePrompt('douglas fir bark', family);
  const leaf = A.compileTreePrompt('douglas fir foliage', family);
  ok(bark.text !== leaf.text, `${family} bark and foliage differ`);
  if (family !== 'sd15') ok(/seamless tileable|black background|albedo|orthographic/i.test(bark.text + leaf.text), `${family} uses prose`);
  ok(!/\b(mossy|weathered|young|wet|dry)\b/i.test(bark.text + leaf.text), `${family} base omits condition modifiers`);
}
const cedarKlein = A.compileTreePrompt('western red cedar leaves', 'flux2-klein-4b');
ok(/scale/.test(cedarKlein.text) && /black background/i.test(cedarKlein.text) && /left center/.test(cedarKlein.text) && !/moss cushion/.test(cedarKlein.text), 'cedar foliage prose matches the spray preset bar');
const willow = A.compileTreePrompt('weeping willow leaves', 'moss');
ok(/top center/.test(willow.text) && /slender drooping stem/.test(willow.text) && /solid black background/i.test(willow.text) && /pitch-black background/i.test(willow.text), 'weeping willow hangs from the top anchor: ' + willow.text);
ok(!/bottom center/.test(willow.text), 'weeping willow does not use the upright frame');
const pacific = A.compileTreePrompt('pacific willow leaves', 'flux2-klein-4b');
ok(/bottom center/.test(pacific.text) && !/top center/.test(pacific.text), 'upright willow stays bottom-anchored');
const maple = A.compileTreePrompt('bigleaf maple leaves', 'flux2-klein-4b');
ok(/bottom center/.test(maple.text), 'upright broadleaf uses the bottom frame');
ok(P.hasFraming(willow.text) && P.hasFraming(cedarKlein.text) && P.hasFraming(maple.text), 'tuned foliage prose already has framing');
ok(P.hasFraming('isolated on a pure uniform solid black background') && P.hasFraming('pitch-black background'), 'hasFraming sees solid black and pitch-black');
ok(!P.hasFraming('a woody twig with green leaves'), 'a bare subject still needs framing');
const unkMoss = A.compileTreePrompt('baobab bark', 'moss');
ok(unkMoss.fallback && /baobab/.test(unkMoss.text) && /furrowed/.test(unkMoss.text) && /orthographic/i.test(unkMoss.text), 'unknown bark keeps a generic MOSS template');
const saved = S.normalizeTexgenSettings({ preset: 'cedar', subject: cedarKlein.text, model: 'flux2-klein-4b', seed: 7, negExtra: '' });
ok(saved.subject === cedarKlein.text && saved.model === 'flux2-klein-4b' && saved.seed === 7, 'Regen settings keep the compiled subject');
const savedMoss = S.normalizeTexgenSettings({ preset: 'bark', subject: mossy.text, model: 'moss', seed: 9 });
ok(savedMoss.subject === mossy.text && savedMoss.model === 'moss', 'MOSS compiled subject survives settings normalize');

const React = require('react');
let slots = [], cursor = 0, restoreFn = null;
const stub = {
  ...React,
  useState(v) { const i = cursor++; if (!(i in slots)) slots[i] = typeof v === 'function' ? v() : v; return [slots[i], (x) => { slots[i] = typeof x === 'function' ? x(slots[i]) : x; }]; },
  useRef(v) { const i = cursor++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; },
  useMemo: (f) => f(),
  useEffect: (f) => { if (String(f).includes('normalizeTexgenSettings(initial)')) restoreFn = f; },
};
const calls = [];
global.localStorage = { getItem: () => null, setItem: () => {} };
global.window = { rockStudio: { texgenRun: async (cmd, args) => { calls.push({ cmd, args }); return { ok: false, error: 'CPU test intercept' }; } }, addEventListener: () => {}, removeEventListener: () => {} };
const panelSrcMarker = '  return (\n    <div ref={pageRef}';
let panelContents = fs.readFileSync('src/components/TextureGenPanel.tsx', 'utf8').replace(/\r\n/g, '\n');
if (!panelContents.includes(panelSrcMarker)) throw new Error('panel return marker moved');
panelContents = panelContents.replace(panelSrcMarker, '  globalThis.__textureTest = { generate, applyTreePrompt, applyPreset, chooseModel, chooseSchedule, subject, promptOut, assistNote, modelArgs, setModels, currentSettings, isMoss, isKlein, presetKey };\n' + panelSrcMarker);
const old = Module._load;
Module._load = function (id, ...args) { return id === 'react' ? stub : old.call(this, id, ...args); };
let Panel;
try {
  eb.buildSync({ stdin: { contents: panelContents, loader: 'tsx', resolveDir: path.resolve('src/components') }, bundle: true, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic', outfile: path.join(out, 'panel-hook.cjs') });
  Panel = require(path.join(out, 'panel-hook.cjs')).default;
} finally { Module._load = old; }
let props = { collectionDir: 'CPU-only' };
function render() { cursor = 0; Panel(props); return global.__textureTest; }
let t = render();
t.setModels({ ok: true, useCases: { surface: { suggested: 'sd15', label: 'Surfaces' }, foliage: { suggested: 'flux2-klein-4b', label: 'Foliage' } }, models: [
  { id: 'sd15', name: 'Stable Diffusion 1.5', runner: 'sd15', installed: true },
  { id: 'flux2-klein-4b', name: 'FLUX.2 klein', runner: 'klein', installed: true },
  { id: 'moss', name: 'MOSS-Image SFT', runner: 'moss', installed: true },
] });
t = render();
const before = calls.length;
t.applyTreePrompt('western red cedar bark');
t = render();
ok(calls.length === before, 'Compile does not generate');
ok(/fibrous|strips/i.test(t.subject) && !/moss cushion/i.test(t.subject), 'Compile writes the bark subject');
ok(t.assistNote && /western redcedar/i.test(t.assistNote.badge) && /bark/.test(t.assistNote.badge), 'match badge names the species and target');
t.applyTreePrompt('western red cedar leaves');
t = render();
ok(t.presetKey === 'cedar' && /scale/i.test(t.subject), 'leaf query switches to the cedar card and fills foliage');
ok(calls.filter((c) => c.cmd === 'generate').length === 0, 'foliage compile still does not generate');
t.applyTreePrompt('douglas fir bark');
t = render();
t.chooseModel('moss');
t = render();
t.applyTreePrompt('douglas fir bark');
t = render();
ok(t.isMoss && /seamless tileable/i.test(t.subject) && /orthographic straight-on/i.test(t.subject) && t.promptOut === t.subject, 'MOSS prose is the subject and is not wrapped with camera tags');
ok(t.modelArgs().enhancer === false && t.modelArgs().model === 'moss', 'generate args keep the enhancer off');
const mossNeg = t.modelArgs().negative;
ok(typeof mossNeg === 'string' && /worst quality/.test(mossNeg) && /curved trunk/.test(mossNeg) && /tree trunk/.test(mossNeg), 'MOSS standard sends the bark negative plus species avoids: ' + mossNeg);
const mossSettings = t.currentSettings(11, false);
t.chooseSchedule('fast');
t = render();
ok(t.modelArgs().negative === undefined, 'MOSS fast leaves the negative unset');
t.chooseSchedule('standard');
t = render();
t.applyTreePrompt('weeping willow leaves');
t = render();
ok(/top center/.test(t.subject) && t.promptOut === t.subject, 'compiled MOSS foliage is not given a second framing line');
t.chooseModel('moss');
t = render();
ok(t.isMoss && /watercolor/.test(t.modelArgs().negative || '') && /autumn/.test(t.modelArgs().negative || ''), `MOSS standard foliage negative includes species avoids: ${t.modelArgs().negative}`);
props = { ...props, initial: mossSettings, initialKey: 1 };
slots = [];
render();
restoreFn();
t = render();
ok(t.subject.includes('Douglas-fir') && t.promptOut === t.subject, 'restored MOSS subject stays verbatim for Regen');
const panelMod = require(path.join(out, 'panel-hook.cjs'));
ok(/top-down orthographic/.test(panelMod.CAMERA), 'ground and rock keep the top-down camera');
ok(/straight-on flat orthographic/.test(panelMod.BARK_CAMERA), 'bark camera is straight-on');
ok(panelMod.approxTokens(panelMod.NEG_T) <= 75, `NEG_T ${panelMod.approxTokens(panelMod.NEG_T)}`);
ok(panelMod.approxTokens(panelMod.NEG_F) <= 75, `NEG_F ${panelMod.approxTokens(panelMod.NEG_F)}`);
ok(/curved trunk, cylinder, illustration, painting/.test(panelMod.NEG_T), 'NEG_T gained the bark avoids that fit');
ok(/illustration, watercolor, botanical drawing/.test(panelMod.NEG_F), 'NEG_F gained the foliage avoids that fit');
let maxBark = 0, maxFol = 0, worst = '';
for (const g of A.treeGroups()) {
  const queries = g.species.length ? g.species : [g.genus];
  for (const name of queries) {
    const bark = A.compileTreePrompt(`${name} bark`, 'sd15');
    const fol = A.compileTreePrompt(`${name} leaves`, 'sd15');
    const nb = A.treeTokenEstimate(`${bark.text}, ${panelMod.BARK_CAMERA}`);
    const nf = A.treeTokenEstimate(`${fol.text}, ${panelMod.cameraFor('black')}`);
    if (nb > maxBark) maxBark = nb;
    if (nf > maxFol) { maxFol = nf; worst = `${name} ${nf}`; }
    ok(nb <= 75, `SD bark ${name} is ${nb} tokens`);
    ok(nf <= 75, `SD foliage ${name} is ${nf} :: ${fol.text}`);
  }
}
ok(maxBark <= 60 && maxFol <= 75, `SD budgets bark ${maxBark}, foliage ${maxFol} (${worst})`);
slots = [];
props = { collectionDir: 'CPU-only' };
t = render();
t.setModels({ ok: true, useCases: { surface: { suggested: 'sd15', label: 'Surfaces' }, foliage: { suggested: 'flux2-klein-4b', label: 'Foliage' } }, models: [
  { id: 'sd15', name: 'Stable Diffusion 1.5', runner: 'sd15', installed: true },
  { id: 'flux2-klein-4b', name: 'FLUX.2 klein', runner: 'klein', installed: true },
  { id: 'moss', name: 'MOSS-Image SFT', runner: 'moss', installed: true },
] });
t = render();
t.chooseModel('sd15');
t = render();
t.applyPreset('ground');
t = render();
ok(/top-down orthographic/.test(t.promptOut), 'ground SD prompt stays top-down: ' + t.promptOut);
t.applyPreset('rock');
t = render();
ok(/top-down orthographic/.test(t.promptOut), 'rock SD prompt stays top-down');
t.applyPreset('bark');
t = render();
ok(/straight-on flat orthographic/.test(t.promptOut) && !/top-down orthographic/.test(t.promptOut), 'bark SD prompt uses the straight-on camera: ' + t.promptOut);
t.applyPreset('twig');
t = render();
t.chooseModel('sd15');
t = render();
ok(/isolated on solid black background/.test(t.promptOut) && /crisp sharp edges/.test(t.promptOut), 'SD foliage uses the tuned camera line: ' + t.promptOut);
console.log(`PASS ${checks} tree prompt assertions; SD bark max ${maxBark}, foliage max ${maxFol} (${worst})`);
