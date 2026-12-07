// node scripts/test-conflicts.mjs : plant-picker conflict rule (src/lib/conflicts.ts) on Kara's data + blackberry guide params.
// Node 24 strips the TS types on import. Data is read as-is (never modified).
import fs from 'node:fs';
import { clashes, firstClash } from '../src/lib/conflicts.ts';
import { speciesToEditor } from '../src/lib/shapeParams.ts';
const tree = JSON.parse(fs.readFileSync(new URL('../src/data/foliage-tree.json', import.meta.url), 'utf8'));
let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };
const byId = new Map();
const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { if (typeof o.id === 'string' && !byId.has(o.id)) byId.set(o.id, o); Object.values(o).forEach(walk); } };
walk(tree);
const N = (id) => { const n = byId.get(id); if (!n) throw new Error('missing ' + id); return n; };
const bb = tree.categories.flatMap((c) => c.levels.species).find((s) => s.id === 'himalayan_blackberry');
const states = bb.next.map(N);
const season = tree.modifiers.groups.find((g) => g.id === 'mod_season').options;
const S = Object.fromEntries(season.map((o) => [o.label, o]));
const grey = (o, active) => !!firstClash(o, active);
for (const id of ['bush_sa_mostly_ripe', 'bush_sa_fully_ripe']) {
  ok(grey(N(id), [S.Winter]), `Winter greys out ${N(id).label}`);
  ok(grey(S.Winter, [N(id)]), `${N(id).label} greys out Winter`);
}
ok(!grey(S.Autumn, [N('bush_sa_mostly_ripe')]), 'Mostly ripe leaves Autumn enabled');
ok(!grey(S.Summer, [N('bush_sa_mostly_ripe')]), 'Mostly ripe leaves Summer enabled');
const greyedByRipe = season.filter((o) => grey(o, [N('bush_sa_mostly_ripe')])).map((o) => o.label).sort();
ok(JSON.stringify(greyedByRipe) === JSON.stringify(['Spring', 'Winter']), `Mostly ripe greys exactly the rows listing it: ${greyedByRipe.join(', ')}`);
const wList = states.filter((n) => grey(n, [S.Winter])).map((n) => n.id).sort();
const wWant = states.filter((n) => S.Winter.conflicts.includes(n.id)).map((n) => n.id).sort();
ok(JSON.stringify(wList) === JSON.stringify(wWant), `Winter greys blackberry states = its row: ${wList.join(', ')}`);
const seed = N('forb_sa_seed');
ok(/seed/i.test(seed.label), `forb_sa_seed is "${seed.label}"`);
ok(grey(seed, [S.Spring]), 'Spring greys out Gone to seed');
ok(grey(S.Spring, [seed]), 'Gone to seed greys out Spring');
ok(!grey(N('bush_sa_unripe'), [S.Spring]), 'Spring leaves Unripe enabled');
ok(grey(S.Autumn, [N('bush_sa_unripe')]) && !grey(S.Spring, [N('bush_sa_unripe')]), 'Unripe greys Autumn (its row lists it), not Spring');
let asym = 0;
for (const a of byId.values()) for (const id of a.conflicts ?? []) { const b = byId.get(id); if (b && clashes(a, b) !== clashes(b, a)) asym++; }
ok(asym === 0, 'clashes() is symmetric for every conflicts entry');
const ed = speciesToEditor(bb.sets.shapeGuideParams);
ok(ed.jitter === 0.455 && !('randomness' in ed), `blackberry guide randomness -> jitter ${ed.jitter}`);
console.log(fail ? `${fail} FAILED` : 'ALL PASS');
process.exit(fail ? 1 : 0);