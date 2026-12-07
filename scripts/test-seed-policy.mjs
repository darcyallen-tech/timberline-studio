// Seed policy (src/lib/seedPolicy.ts, Node strips the TS types on import).
import { generateSeed, parseSeedInput, seedAfterResult, moreSeeds, AUTO_RETRIES } from '../src/lib/seedPolicy.ts';
import { readFileSync } from 'node:fs';
let f = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) f++; };
const rand = () => 777;
let g = generateSeed({ seed: 42, seedLock: false, seedPicked: true, hasResult: true, rand });
ok(g.seed === 42 && g.retries === 0, 'lock off + typed seed: attempt 0 uses it, auto-retries on (42, 43, ...)');
g = generateSeed({ seed: 42, seedLock: false, seedPicked: false, hasResult: false, rand });
ok(g.seed === 42 && g.retries === AUTO_RETRIES, 'first generate uses the seed in the field');
g = generateSeed({ seed: 42, seedLock: false, seedPicked: false, hasResult: true, rand });
ok(g.seed === 42 && g.retries === 0, 'Generate Again preserves the seed with no retries');
g = generateSeed({ seed: 42, seedLock: true, seedPicked: false, hasResult: true, rand });
ok(g.seed === 42 && g.retries === 0, 'lock on: exact seed, no auto-retries');
g = generateSeed({ seed: 42, seedLock: true, seedPicked: true, hasResult: true, rand });
ok(g.seed === 42 && g.retries === 0, 'lock on ignores the picked flag');
ok(parseSeedInput('') === null && parseSeedInput('   ') === null && parseSeedInput(null) === null && parseSeedInput('abc') === null && parseSeedInput('NaN') === null, 'empty, whitespace, NaN: null (random), never 0');
ok(parseSeedInput('0') === 0 && parseSeedInput(' 0 ') === 0, 'a typed 0 is a real seed');
ok(parseSeedInput('42.9') === 42 && parseSeedInput('-5') === 0 && parseSeedInput('99999999999') === 2 ** 31 - 1, 'whole numbers, clamped to 0..2^31-1');
g = generateSeed({ seed: 0, seedEmpty: true, seedLock: false, seedPicked: false, hasResult: false, rand });
ok(g.seed === 777 && g.retries === AUTO_RETRIES, 'empty field: random seed (not 0)');
g = generateSeed({ seed: 0, seedEmpty: false, seedLock: false, seedPicked: true, hasResult: true, rand });
ok(g.seed === 0, 'typed 0 is used');
const src = readFileSync(new URL('../src/components/TextureGenPanel.tsx', import.meta.url), 'utf8');
ok(/value=\{seedEmpty \? '' : seed\} placeholder="Random"/.test(src) && /::placeholder \{ color: \$\{T\.ash\}/.test(src), 'empty seed field shows greyed placeholder Random');
ok(/\(!alpha\.checks\.ok \|\| cardFailed\) && foliage/.test(src) && /setCardFailed\(!!foliage && !!g\.cardChecks && !g\.cardChecks\.ok\)/.test(src), 'Try 4 more seeds shows for any failed check (service card check too, locked or not)');
// Kara's rule: the field shows the seed of the card on screen
ok(seedAfterResult({ requested: 42, seedUsed: 45 }) === 45 && seedAfterResult({ requested: 42 }) === 42 && seedAfterResult({ requested: 7, seedUsed: 0 }) === 0, 'after a result the field shows the seed actually used (auto-retry seed, a 0 kept)');
ok(/setSeed\(seedAfterResult\(\{ requested: plan\.seed, seedUsed: g\.seedUsed \}\)\)/.test(src) && !/if \(used !== s && !seedLock\) setSeed/.test(src), 'generate writes the card seed back into the field after every result');
ok(/onClick=\{\(\) => \{ (?:set(?:Alpha|Saved)\(null\); )*setCur\(p\); setSeed\(p\.seed\); setSeedEmpty\(false\); seedPicked\.current = false; \}\}/.test(src), 'choosing a card (pin / Try 4 more seeds) writes its seed; that is not a typed seed');   // 0.1.85: also allows the alpha/saved resets the panel does first
const r1 = () => 9001;
let s1 = generateSeed({ seed: 45, seedEmpty: false, seedLock: false, seedPicked: false, hasResult: true, rand: r1 });
ok(s1.seed === 45 && s1.retries === 0, 'Generate Again preserves the shown seed');
ok(/setSeed\(plan\.seed\);/.test(src) && /onClick=\{\(\) => \{ const g = generateSeed\(/.test(src) && /void generate\(g\.seed, g\.retries\)/.test(src) && /onClick=\{\(\) => void generate\(newSeed\(\)\)/.test(src), 'Generate Again passes the field seed through generateSeed; Reroll calls generate(newSeed()); the requested seed is written into the field when the run starts');
s1 = generateSeed({ seed: 45, seedEmpty: false, seedLock: false, seedPicked: true, hasResult: true, rand: r1 });
ok(s1.seed === 45, 'a typed seed is used (once: generate clears the typed flag)');
ok(/seedPicked\.current = false; setSeedEmpty\(false\); setCardFailed\(false\)/.test(src), 'generate clears the typed flag');
// Try 4 more seeds: sequential, next unused, through the service retry path
ok(JSON.stringify(moreSeeds(22222)) === '[22223,22224,22225,22226]', 'Try 4 more seeds: card seed +1..+4');
ok(JSON.stringify(moreSeeds(22222, [22223, 22224, 22225, 22226])) === '[22227,22228,22229,22230]', 'clicked again: the next unused seeds');
ok(/retries: seeds\.length - 1, collectAll: true/.test(src) && !/base \+ i \* 13/.test(src), 'one job with collectAll (pre-check, recycle and continue like auto-retries); no +13 jumps');
console.log(f ? `${f} FAILED` : 'ALL PASS'); process.exit(f ? 1 : 0);

