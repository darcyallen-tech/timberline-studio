// 0.1.81 hollow / decayed logs: numeric geometry checks (CPU only, no Blender or GPU).
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';
import {DEADWOOD_DEFAULTS as D,normalizeDeadwood as norm,deadwoodMesh as mesh} from '../shared/deadwood.mjs';
let count=0;const ok=(v,m)=>{assert(v,m);count++};
const sub=(a,b)=>a.map((v,i)=>v-b[i]),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0),len=v=>Math.hypot(...v);
// 1) Opt-in: defaults and old saved settings stay exactly as before (compared with the pre-0.1.81 backup module when present).
ok(D.hollow===false&&norm({}).hollow===false&&norm({hollow:'true'}).hollow===false,'hollow is off by default and only true when explicitly enabled');
ok(mesh(D).meshes.length===2&&mesh(D).meshes.every(m=>m.material!=='rot'),'default log has no rot mesh');
ok(norm({hollow:true,mode:'snag'}).hollow===false&&norm({hollow:true,form:'driftwood'}).hollow===false,'snags and driftwood never go hollow');
ok(norm({hollow:true,mode:'stump',hollowEnds:'a'}).hollowEnds==='b'&&norm({hollowEnds:'x'}).hollowEnds==='both','stumps open at the top only; invalid end option normalizes');
ok(norm({hollowAmount:5,hollowDepth:-1,rotAmount:9,boreRoughness:-3}).hollowAmount===0.8&&norm({hollowDepth:-1}).hollowDepth===0.2,'hollow ranges clamp');
const bdir=path.resolve('.backups');const legacyDir=fs.existsSync(bdir)?fs.readdirSync(bdir).filter(d=>/^hollow_logs_0181_/.test(d)).sort()[0]:null;
if(legacyDir&&fs.existsSync(path.join(bdir,legacyDir,'shared','deadwood.mjs'))){
 const old=await import(pathToFileURL(path.join(bdir,legacyDir,'shared','deadwood.mjs')).href);
 const legacy=[{},{mode:'stump'},{mode:'snag'},{form:'driftwood',twist:0.5,branchCount:2},{form:'knotted',knotStrength:1,branchCount:4,endA:'broken'},{mode:'stump',rootFlare:1,hillInsurance:0.5},{seed:7,length:12,diameter:2,taper:0.4,bend:0.3,crookedness:0.8}];
 for(const q of legacy)for(const lod of [0,1,2])ok(JSON.stringify(mesh({...D,...q},lod).meshes)===JSON.stringify(old.deadwoodMesh({...D,...q},lod).meshes),'legacy geometry byte-identical to 0.1.80 ('+JSON.stringify(q)+' LOD'+lod+')');
}else console.log('NOTE: no 0.1.80 backup module found; legacy byte-identity check skipped');
// 2) Hollow matrix.
const cases=[];
for(const seed of [0,7,42,90210,2147483647])for(const ends of ['a','b','both'])cases.push({mode:'log',seed,hollowEnds:ends});
for(const seed of [0,42,2147483647])cases.push({mode:'stump',seed});
cases.push({mode:'log',seed:29,hollowEnds:'both',form:'knotted',knotStrength:1,branchCount:5,branchLength:1,hollowAmount:0.8,rotAmount:1,boreRoughness:1,stubs:true});
cases.push({mode:'log',seed:3,hollowEnds:'both',form:'knotted',knotStrength:1,crookedness:0.75,endA:'broken',endB:'broken',breakRoughness:1,branchCount:4,stubs:true});
cases.push({mode:'log',seed:5,hollowEnds:'a',form:'natural',endA:'broken',breakRoughness:0.8,hillInsurance:0.6,rotAmount:1,boreRoughness:1,hollowAmount:0.8,hollowDepth:0.85});
cases.push({mode:'log',seed:11,hollowEnds:'b',diameter:4,length:20,taper:0.5,bend:0.35,sink:0.8,rotAmount:0,boreRoughness:0,hollowAmount:0.2,hollowDepth:0.2});
cases.push({mode:'log',seed:13,hollowEnds:'both',diameter:0.1,length:0.3,taper:0.5,rotAmount:1,boreRoughness:1,hollowAmount:0.8});
cases.push({mode:'stump',seed:17,rootFlare:1,height:4,diameter:4,hillInsurance:0.8,hollowAmount:0.8,hollowDepth:0.85,rotAmount:1,boreRoughness:1,endB:'broken',breakRoughness:1});
cases.push({mode:'stump',seed:19,height:0.1,diameter:0.1,hollowAmount:0.2,hollowDepth:0.2});
const lodTable=[];
for(const c of cases){
 const p=norm({...D,hollow:true,...c});ok(p.hollow,'hollow enabled');const axis=p.mode==='log'?0:2,L=p.mode==='log'?p.length:p.height,rad=p.diameter/2,wallMin=Math.max(0.015,rad*0.07);
 let prev=Infinity,prevRot=Infinity;const ref=mesh(p,0),refPts=ref.meshes.flatMap(m=>m.vertices);const tris=[];
 for(let lod=0;lod<3;lod++){
  const v=mesh(p,lod);ok(JSON.stringify(v)===JSON.stringify(mesh(p,lod)),'deterministic');ok(v.meshes.length===3&&v.meshes.map(m=>m.material).join()==='bark,wood,rot','bark, wood, rot meshes');
  const [bark,wood,rot]=v.meshes;ok(v.triangles<prev&&rot.faces.length<prevRot,'LOD budget decreases (overall and bore)');prev=v.triangles;prevRot=rot.faces.length;tris.push({lod,total:v.triangles,bark:bark.faces.length,wood:wood.faces.length,rot:rot.faces.length});
  const pts=v.meshes.flatMap(m=>m.vertices);for(let k=0;k<3;k++){ok(Math.abs(Math.min(...pts.map(q=>q[k]))-Math.min(...refPts.map(q=>q[k])))<1e-8&&Math.abs(Math.max(...pts.map(q=>q[k]))-Math.max(...refPts.map(q=>q[k])))<1e-8,'bounds identical to LOD0')}
  // Hollow never changes the outer bounds of the same non-hollow log.
  if(lod===0){const solid=mesh({...p,hollow:false},0).meshes.flatMap(m=>m.vertices);for(let k=0;k<3;k++)ok(Math.abs(Math.min(...pts.map(q=>q[k]))-Math.min(...solid.map(q=>q[k])))<1e-9&&Math.abs(Math.max(...pts.map(q=>q[k]))-Math.max(...solid.map(q=>q[k])))<1e-9,'hollow keeps solid bounds')}
  const edges=new Map();let vol=0;
  for(const m of v.meshes){ok(m.vertices.length===m.uvs.length&&m.vertices.length===m.normals.length,'per-vertex arrays align');ok(m.vertices.every(q=>q.every(Number.isFinite))&&m.uvs.every(q=>q.every(x=>x>=0&&x<=1)),'finite / UV in 0..1');ok(m.normals.every(q=>Math.abs(len(q)-1)<1e-6),'unit normals');
   for(const f of m.faces){const [a,b,c]=f.map(i=>m.vertices[i]);ok(len(cross(sub(b,a),sub(c,a)))>1e-12,'nondegenerate');vol+=dot(a,cross(b,c))/6;
    for(let i=0;i<3;i++){const ka=m.vertices[f[i]].map(x=>x.toFixed(7)).join(',').replaceAll('-0.0000000','0.0000000'),kb=m.vertices[f[(i+1)%3]].map(x=>x.toFixed(7)).join(',').replaceAll('-0.0000000','0.0000000'),k=[ka,kb].sort().join('|'),e=edges.get(k)||[0,0];e[0]++;e[1]+=ka<kb?1:-1;edges.set(k,e)}}}
  const bad=[...edges.values()].filter(([n,d])=>n!==2||d!==0).length;if(bad)console.log('BAD edges',JSON.stringify(c),lod,bad);
  ok(bad===0,'position-welded bark/wood/rot shell is closed, manifold and consistently wound');
  const solidVol=(()=>{let s=0;for(const m of mesh({...p,hollow:false},lod).meshes)for(const f of m.faces){const [a,b,cc]=f.map(i=>m.vertices[i]);s+=dot(a,cross(b,cc))/6}return s})();
  ok(vol>0&&vol<solidVol,'positive volume, smaller than the solid log (bore removes material)');
  // Bore wall: every side-wall face (and its custom vertex normals) points toward the bore axis, so single-sided TF3 materials show it from the open end.
  let wall=0,inward=0,vin=0,vtot=0;
  for(const f of rot.faces){const q=f.map(i=>rot.vertices[i]),n=cross(sub(q[1],q[0]),sub(q[2],q[0])),nn=n.map(x=>x/len(n));if(Math.abs(nn[axis])>0.7)continue;
   const lo=Math.min(...q.map(x=>x[axis]))-1e-9,hi=Math.max(...q.map(x=>x[axis]))+1e-9,ring=rot.vertices.filter(x=>x[axis]>=lo-(hi-lo)&&x[axis]<=hi+(hi-lo)),cen=ring.reduce((s,x)=>s.map((y,k)=>y+x[k]/ring.length),[0,0,0]),fc=q.reduce((s,x)=>s.map((y,k)=>y+x[k]/3),[0,0,0]),to=sub(cen,fc);to[axis]=0;
   wall++;if(dot(nn,to)>0)inward++;for(const i of f){vtot++;if(dot(rot.normals[i],to)>0)vin++}}
  ok(wall>0&&inward===wall,'all bore side-wall faces wound inward ('+inward+'/'+wall+')');ok(vin/vtot>0.98,'bore vertex normals face the axis ('+vin+'/'+vtot+')');
  // Outer bark keeps outward normals (main trunk; branch stubs have their own axes).
  if(!c.stubs){let bw=0,bo=0;for(const f of bark.faces){const q=f.map(i=>bark.vertices[i]),n=cross(sub(q[1],q[0]),sub(q[2],q[0])),nn=n.map(x=>x/len(n));if(Math.abs(nn[axis])>0.5)continue;const lo=Math.min(...q.map(x=>x[axis])),hi=Math.max(...q.map(x=>x[axis])),ring=bark.vertices.filter(x=>x[axis]>=lo-1e-9&&x[axis]<=hi+1e-9),cen=ring.reduce((s,x)=>s.map((y,k)=>y+x[k]/ring.length),[0,0,0]),fc=q.reduce((s,x)=>s.map((y,k)=>y+x[k]/3),[0,0,0]),from=sub(fc,cen);from[axis]=0;bw++;if(dot(nn,from)>0)bo++}
   ok(bw>0&&bo/bw>0.99,'outer bark faces outward ('+bo+'/'+bw+')')}
  // Wall thickness: no bore vertex comes within the minimum wall of the bark (nearest bark vertex in its slab).
  if(!c.stubs&&!p.hillInsurance){const ext=bark.vertices.map(x=>x[axis]),wk=new Set(wood.vertices.map(x=>x.map(y=>y.toFixed(6)).join(',')));let worst=Infinity;for(const r of rot.vertices){if(wk.has(r.map(y=>y.toFixed(6)).join(',')))continue;const near=bark.vertices.filter((x,i)=>Math.abs(ext[i]-r[axis])<L/[12,6,3][lod]*0.75);const d=Math.min(...near.map(x=>{const a=x.slice(),b=r.slice();a[axis]=b[axis]=0;return len(sub(a,b))}));worst=Math.min(worst,d)}ok(worst>=wallMin*0.5,'wall thickness >= half minimum wall ('+worst.toFixed(4)+' m vs '+wallMin.toFixed(4)+')')}
  // Nothing from the bark (including buried branch-stub roots) pokes into the bore cavity: point-in-polygon against the
  // bore cross-section interpolated at each bark vertex's axial position (white-box: bore rings are stored first).
  {const N=[48,24,12][lod],BS=[8,4,2][lod],rings=Array.from({length:BS+1},(_,j)=>rot.vertices.slice(j*(N+1),j*(N+1)+N)),o=[0,1,2].filter(k=>k!==axis);let intr=0;
   for(const bv of bark.vertices){const poly=[];for(let i=0;i<N;i++){let pt=null;for(let j=0;j<BS;j++){const A=rings[j][i],B=rings[j+1][i],lo=Math.min(A[axis],B[axis]),hi=Math.max(A[axis],B[axis]);if(bv[axis]>=lo&&bv[axis]<=hi&&hi>lo){const f=(bv[axis]-A[axis])/(B[axis]-A[axis]);pt=A.map((x,k)=>x+(B[k]-x)*f);break}}if(!pt)break;poly.push(pt)}
    if(poly.length<N)continue;let inside=false;for(let i=0,j=N-1;i<N;j=i++){const pi=poly[i],pj=poly[j];if((pi[o[1]]>bv[o[1]])!==(pj[o[1]]>bv[o[1]])&&bv[o[0]]<(pj[o[0]]-pi[o[0]])*(bv[o[1]]-pi[o[1]])/(pj[o[1]]-pi[o[1]])+pi[o[0]])inside=!inside}if(inside)intr++}
   if(intr)console.log('INTR',JSON.stringify(c),lod,intr);ok(intr===0,'no bark vertex inside the bore ('+intr+')')}
  // Opening stays visible at every LOD: open-end rot rim ring has a real radius.
  const ends=p.mode==='stump'?[1]:p.hollowEnds==='a'?[0]:p.hollowEnds==='b'?[1]:[0,1];
  for(const t of ends){const target=t===0?Math.min(...pts.map(x=>x[axis])):Math.max(...pts.map(x=>x[axis]));const near=rot.vertices.filter(x=>Math.abs(x[axis]-target)<Math.max(0.6*L,0.05));ok(near.length>=[48,24,12][lod],'opening has rot vertices near open end '+t)}
  // No z-fighting: a blind bore bottom stays well inside the closed end; only the welded mouth rings coincide with wood vertices.
  const woodKeys=new Set(wood.vertices.map(x=>x.map(y=>y.toFixed(6)).join(',')));const shared=rot.vertices.filter(x=>woodKeys.has(x.map(y=>y.toFixed(6)).join(','))).length;ok(shared===ends.length*([48,24,12][lod]+1),'only the mouth rim ring is shared with end grain ('+shared+')');
  if(ends.length===1&&p.mode==='log'){const closedEnd=ends[0]===0?Math.max(...pts.map(x=>x[axis])):Math.min(...pts.map(x=>x[axis]));const gap=Math.min(...rot.vertices.map(x=>Math.abs(x[axis]-closedEnd)));ok(gap>0.1*L*0.9,'blind bore bottom clear of closed end ('+gap.toFixed(3)+' m)')}
 }
 ok(JSON.stringify(mesh({...p,seed:p.seed===0?1:p.seed-1},0).meshes[2].vertices)!==JSON.stringify(ref.meshes[2].vertices),'seed changes the bore');
 lodTable.push({case:JSON.stringify(c),tris});
}
// Controls actually change the bore.
const base={...D,hollow:true,hollowEnds:'both'},rr=m=>m.meshes[2].vertices;
ok(JSON.stringify(rr(mesh({...base,hollowAmount:0.3})))!==JSON.stringify(rr(mesh({...base,hollowAmount:0.7}))),'hollow amount changes bore');
ok(JSON.stringify(rr(mesh({...base,boreRoughness:0})))!==JSON.stringify(rr(mesh({...base,boreRoughness:1}))),'roughness changes bore');
ok(JSON.stringify(rr(mesh({...base,rotAmount:0})))!==JSON.stringify(rr(mesh({...base,rotAmount:1}))),'rot amount erodes the mouth');
ok(mesh({...base,hollowEnds:'a'}).meshes[2].faces.length!==mesh(base).meshes[2].faces.length,'one-end bore differs from through bore');
const names=fs.readFileSync('src/lib/deadwoodNames.ts','utf8');ok(names.includes("_hollow"),'hollow variants get their own default prefix');
const show=[{mode:'log',hollowEnds:'both'},{mode:'log',hollowEnds:'a'},{mode:'stump'}].map(q=>({q:JSON.stringify(q),solid:[0,1,2].map(l=>mesh({...D,...q},l).triangles),hollow:[0,1,2].map(l=>{const m=mesh({...D,hollow:true,...q},l);return {total:m.triangles,rot:m.meshes[2].faces.length}})}));
console.log('LOD triangles (default size):');for(const s of show)console.log(' ',s.q,'solid',s.solid.join('/'),'hollow',s.hollow.map(h=>h.total).join('/'),'(rot',s.hollow.map(h=>h.rot).join('/')+')');
console.log(`PASS ${count} hollow-log geometry assertions across ${cases.length} cases x 3 LODs (manifold, winding, inward bore normals, outward bark, wall, bounds, LOD budgets, legacy identity); CPU only.`);
