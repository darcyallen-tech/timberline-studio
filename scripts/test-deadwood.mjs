import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import {createRequire} from 'node:module';import {DEADWOOD_DEFAULTS as D,normalizeDeadwood as norm,deadwoodMesh as mesh} from '../shared/deadwood.mjs';
const require=createRequire(import.meta.url);let count=0;const ok=(v,m)=>{assert(v,m);count++};
const sub=(a,b)=>a.map((v,i)=>v-b[i]),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
for(const mode of ['log','stump'])for(const seed of [0,42,2147483647])for(const extreme of [false,true]) {
 const p=norm({...D,mode,seed,...(extreme?{diameter:4,length:20,height:4,taper:.5,bend:.35,rootFlare:1,sink:.8}:{})});let prev=Infinity;
 for(let lod=0;lod<3;lod++){
  const v=mesh(p,lod),edges=new Map();if(lod>0){const a=v.meshes.flatMap(m=>m.vertices),b=mesh(p,0).meshes.flatMap(m=>m.vertices);ok([0,1,2].every(k=>Math.abs(Math.min(...a.map(v=>v[k]))-Math.min(...b.map(v=>v[k])))<1e-8&&Math.abs(Math.max(...a.map(v=>v[k]))-Math.max(...b.map(v=>v[k])))<1e-8),'all LODs preserve exact bounds and sink placement')};let vol=0;ok(JSON.stringify(v)===JSON.stringify(mesh(p,lod)),'determinism');ok(v.triangles<prev,'decreasing LOD budget');prev=v.triangles;
  for(const m of v.meshes){ok(m.vertices.every(v=>v.every(Number.isFinite))&&m.uvs.every(v=>v.every(n=>n>=0&&n<=1)),'finite coordinates / single end-grain UV image');
   for(const f of m.faces){const [a,b,c]=f.map(i=>m.vertices[i]);ok(Math.hypot(...cross(sub(b,a),sub(c,a)))>1e-10,'nondegenerate triangle');vol+=dot(a,cross(b,c))/6;
    for(let i=0;i<3;i++){const a=m.vertices[f[i]].map(v=>v.toFixed(7)).join(','),b=m.vertices[f[(i+1)%3]].map(v=>v.toFixed(7)).join(',');const aa=a.replaceAll('-0.0000000','0.0000000'),bb=b.replaceAll('-0.0000000','0.0000000'),k=[aa,bb].sort().join('|'),x=edges.get(k)||[0,0];x[0]++;x[1]+=aa<bb?1:-1;edges.set(k,x)}
   }
  }
  if([...edges.values()].some(([n,d])=>n!==2||d!==0))console.log('BAD',mode,seed,extreme,lod,[...edges.entries()].filter(([,v])=>v[0]!==2||v[1]!==0).slice(0,10));ok([...edges.values()].every(([n,d])=>n===2&&d===0),'position-welded bark/wood shell is manifold and consistently wound');ok(vol>0,'positive outward volume');
  const wood=v.meshes[1];for(const f of wood.faces){const pts=f.map(i=>wood.vertices[i]);const n=cross(sub(pts[1],pts[0]),sub(pts[2],pts[0]));const axis=mode==='log'?0:2;ok(Math.abs(n[axis])/Math.hypot(...n)>.99999,'saw cuts planar, normal along trunk axis')}
 }
 ok(JSON.stringify(mesh({...p,seed:seed===0?1:seed-1}))!==JSON.stringify(mesh(p)),'seed changes silhouette');
}
ok(norm({diameter:NaN,woodTint:'bad',mossEnabled:'true'}).diameter===D.diameter&&norm({mossEnabled:'true'}).mossEnabled===false,'invalid values normalize safely');
ok(mesh(D,.5).triangles===mesh(D,0).triangles,'fractional LOD normalized');
const h={};require('../electron/deadwood.cjs').register({handle:(n,f)=>h[n]=f});const root=fs.mkdtempSync(path.join((await import('node:os')).tmpdir(),'deadwood-cpu-'));
try{const call=(k,a)=>h['deadwood:'+k](null,a);const p={collectionDir:root,name:'test_log',params:D};ok((await call('save',p)).ok,'real settings IPC saved');const before=fs.readFileSync(path.join(root,'deadwood/test_log.json'));ok(!(await call('save',{...p,params:{...D,seed:3}})).ok,'existing saved variant not overwritten');ok(fs.readFileSync(path.join(root,'deadwood/test_log.json')).equals(before),'original settings preserved');ok((await call('list',{collectionDir:root}))[0].params.seed===D.seed,'saved settings list');ok(!(await call('save',{...p,name:'../escape'})).ok,'traversal name rejected');ok(!(await call('save',{...p,collectionDir:path.join(root,'PNW mod')})).ok,'mod-named destination rejected before filesystem access');
 fs.mkdirSync(path.join(root,'exports','existing'),{recursive:true});ok(!(await call('export',{...p,name:'existing'})).ok,'existing export collision fails before Blender');ok(!(await call('export',{...p,name:'invalid_png',images:{bark:'data:image/png;base64,aA=='}})).ok,'short PNG rejected cleanly');
}finally{fs.rmSync(root,{recursive:true,force:true})}
console.log(`PASS ${count} deadwood numeric / deterministic / winding / topology / UV / settings IPC assertions; no Blender or GPU launched.`);
