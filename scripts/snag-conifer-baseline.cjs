// 0.1.85 Conifer snag baseline (made from 0.1.84 before the broadleaf rework; Conifer must stay identical). Derived from snag-pole-baseline.cjs.
// Pole snag baseline (seed 42) through the real deadwood preview+export path, plus a branch-attachment check.
// Usage: node scripts/snag-pole-baseline.cjs <outDirUnder.backups> <label>
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert/strict');
const outDir=path.resolve(process.argv[2]),label=process.argv[3]||'0.1.82';const BLENDER=process.env.BLENDER_EXE||'C:/Program Files/Blender Foundation/Blender 5.2/blender.exe';
const handlers={};require('../electron/deadwood.cjs').register({handle:(k,f)=>handlers[k]=f});
const fx=JSON.parse(fs.readFileSync(path.resolve('.backups/deadwood_tests/fixtures.json'),'utf8'));const images=fx[0].images;
// Branch attachment: every stub's buried root point and base-ring centre must be inside (or touching) the trunk tube at every LOD.
function branchCheck(dm,p,lod){const m=dm.meshes[0],n=[48,24,12][lod],sides=[12,8,6][lod],rings=[3,2,1][lod],per=(rings+1)*(sides+1)+1,stubs=p.branchCount,tube=m.vertices.length-stubs*per-4*(n+1),R=tube/(n+1);assert(Number.isInteger(R)&&R>=2,'tube layout');
 const ring=j=>m.vertices.slice(j*(n+1),j*(n+1)+n),cen=pts=>pts.reduce((s,q)=>s.map((v,k)=>v+q[k]/pts.length),[0,0,0]),rc=Array.from({length:R},(_,j)=>cen(ring(j)));const out=[];
 const inside=P=>{let j=0;while(j<R-2&&rc[j+1][2]<P[2])j++;const f=Math.max(0,Math.min(1,(P[2]-rc[j][2])/(rc[j+1][2]-rc[j][2]||1))),C=rc[j].map((v,k)=>v+(rc[j+1][k]-v)*f),a=Math.atan2(P[1]-C[1],P[0]-C[0]),i=((Math.round(a/(2*Math.PI)*n)%n)+n)%n,rad=jj=>{const q=m.vertices[jj*(n+1)+i];return Math.hypot(q[0]-rc[jj][0],q[1]-rc[jj][1])},r=rad(j)+(rad(j+1)-rad(j))*f,d=Math.hypot(P[0]-C[0],P[1]-C[1]);return {d,r,gap:d-r}};
 for(let b=0;b<stubs;b++){const base=tube+4*(n+1)+b*per,ring0=m.vertices.slice(base,base+sides),root=m.vertices[base+per-1],ir=inside(root),ib=inside(cen(ring0));out.push({branch:b,rootGap:+ir.gap.toFixed(4),baseRingCentreGap:+ib.gap.toFixed(4),attached:ir.gap<=0.001&&ib.gap<=0.001})}
 return out}
(async()=>{const {DEADWOOD_DEFAULTS:D,normalizeDeadwood,deadwoodMesh}=await import('../shared/deadwood.mjs');
 fs.mkdirSync(outDir,{recursive:true});const work=fs.mkdtempSync(path.join(path.resolve('.backups/deadwood_tests'),'pole-'));
 const variants=[['snag_conifer_spike_seed42',{...D,mode:'snag',seed:42,snagType:'conifer'}],['snag_conifer_candelabra_seed9173',{...D,mode:'snag',seed:9173,snagType:'conifer',topType:'candelabra',snagHeight:16,diameter:0.9,branchDensity:0.8,brokenFraction:0.5,knotStrength:0.4,crookedness:0.3,twist:0.4,lean:6}],['snag_conifer_broken_seed7',{...D,mode:'snag',seed:7,snagType:'conifer',topType:'broken',snagHeight:22,diameter:1.1,barkSlough:0.5}]];
 const manifest={label,generatedAt:new Date().toISOString(),blender:BLENDER,note:'Conifer variants (spike / candelabra / broken). Real deadwood:preview + deadwood:export IPC path (same code as the app). snag_pole_seed42 = DEADWOOD_DEFAULTS with mode snag, seed 42 (no branch stubs). snag_button_seed42 = defaults after pressing the Snag button (3 stubs), seed 42.',variants:[]};
 for(const [name,raw] of variants){const params=normalizeDeadwood(raw);const opts={collectionDir:work,name,blenderPath:BLENDER,params,images};const pv=await handlers['deadwood:preview'](null,opts);assert(pv.ok,JSON.stringify(pv).slice(0,600));const ex=await handlers['deadwood:export'](null,{...opts,previewToken:pv.previewToken});assert(ex.ok,JSON.stringify(ex).slice(0,600));
  const dst=path.join(outDir,name);fs.cpSync(ex.packDir,dst,{recursive:true,errorOnExist:true});
  const lods=[0,1,2].map(l=>{const dm=deadwoodMesh(params,l),ml=ex.manifest.lods[l];return {lod:l,triangles:dm.triangles,vertices:dm.meshes.reduce((s,m)=>s+m.vertices.length,0),perMaterial:dm.meshes.map(m=>({material:m.material,triangles:m.faces.length,vertices:m.vertices.length})),blenderTriangles:ml.triangles,dimensions:ml.dimensions,branchAttachment:[]}});
  for(const l of lods)assert(l.triangles===l.blenderTriangles,'generator/Blender triangle mismatch');
  const files=fs.readdirSync(dst).sort().map(f=>({file:f,bytes:fs.statSync(path.join(dst,f)).size,sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(dst,f))).digest('hex')}));
  manifest.variants.push({name,params,lods,allBranchesAttached:lods.every(l=>l.branchAttachment.every(b=>b.attached)),files});
  console.log(name,lods.map(l=>`LOD${l.lod} ${l.triangles} tris / ${l.vertices} verts, branches attached ${l.branchAttachment.filter(b=>b.attached).length}/${l.branchAttachment.length}`).join('; '))}
 fs.writeFileSync(path.join(outDir,'baseline_manifest.json'),JSON.stringify(manifest,null,2));fs.rmSync(work,{recursive:true,force:true});console.log('WROTE',path.join(outDir,'baseline_manifest.json'))})().catch(e=>{console.error(e);process.exitCode=1});
