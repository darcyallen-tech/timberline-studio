// Run from the Timberline project root. Test bundles and fixtures stay in .backups.
const esbuild=require('esbuild'),fs=require('fs'),assert=require('node:assert/strict');
esbuild.buildSync({entryPoints:['src/lib/params.ts'],bundle:true,platform:'node',format:'cjs',outfile:'.backups/_rock_params.cjs'});
esbuild.buildSync({entryPoints:['src/lib/rockSizing.ts'],bundle:true,platform:'node',format:'cjs',outfile:'.backups/_rock_sizing.cjs'});
const P=require(require('path').resolve('.backups/_rock_params.cjs')),S=require(require('path').resolve('.backups/_rock_sizing.cjs'));
const old={seed:42,preset:'volcanic',size_x:1.88,size_y:2.1,size_z:1,bury_depth:-.21,shape:'boulder',smooth_jagged:.995,overhang:0,cracks:.25,face_budget:5000};
let n=P.normalizeParams(old);for(const k in old)assert.deepEqual(n[k],old[k]);assert(!n.size_base);assert(!n.auto_sink);
n=P.normalizeParams({seed:0});assert.equal(n.size_x,1);assert.equal(n.size_y,1);assert.equal(n.size_z,1);assert.equal(n.bury_depth,0);
let fixtures=0,maxSink=0;
for(const size of S.ROCK_SIZES)for(const shape of P.SHAPES)for(let seed=0;seed<300;seed++){
 const q=S.applyRockSize({...old,seed,shape},size);const again=S.resolveRockSizing(q);assert.deepEqual(q,again);
 assert.deepEqual(P.normalizeParams(q),P.normalizeParams(P.normalizeParams(q)));
 assert(q.auto_sink);assert(q.size_base);assert(q.bury_depth<=0);assert(-q.bury_depth<=q.size_z*.35+.001);
 const fac=S.rockSizeFactors(seed,.15);fac.forEach(v=>assert(v>=.85&&v<=1.15));
 for(const key of ['size_x','size_y','size_z']) assert(q[key]>=.05&&q[key]<=50);
 const q0=S.updateRockSizing(q,'size_variation',0);assert.deepEqual([q0.size_x,q0.size_y,q0.size_z],q0.size_base);
 const m=S.updateRockSizing(q,'bury_depth',-.123);assert.equal(m.auto_sink,false);assert.equal(S.updateRockSizing(m,'seed',seed+1).bury_depth,-.123);
 const axis=S.updateRockSizing(q,'size_x',3.141);assert.equal(axis.size_x,3.141);assert.equal(S.resolveRockSizing(axis).size_x,3.141);
 assert.deepEqual(S.updateRockSizing(q,'seed',seed),q);
 maxSink=Math.max(maxSink,-q.bury_depth); fixtures++;
}
assert.notDeepEqual(S.rockSizeFactors(0),S.rockSizeFactors(1));assert(new Set(S.rockSizeFactors(42)).size===3);
const q=S.applyRockSize({...old,seed:0},'medium');assert.notDeepEqual(S.updateRockSizing(q,'seed',1).size_x,q.size_x);
assert.equal(S.rockExportPrefix(q),'tl_rock_volcanic_boulder_medium');
const manual=S.updateRockSizing(q,'size_y',4);assert.equal(S.updateRockSizing(manual,'shape','slab').size_y,4);
const slab=S.updateRockSizing(q,'shape','slab');assert(slab.size_base[2]<slab.size_base[0]);
const raw=fs.readFileSync('src/components/Controls.tsx','utf8');assert(raw.includes("seedRef.current.set('seed', randomSeed())"));assert(raw.includes('onChange(updateRockSizing(params, key, value))'));
console.log(JSON.stringify({pass:true,fixtures,maxSink,default:P.defaultParams(),legacy:n},null,2));
