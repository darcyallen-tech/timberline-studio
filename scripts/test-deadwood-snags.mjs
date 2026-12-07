// 0.1.83 Snags (0.1.85: Conifer identity vs 0.1.84 + reworked Broadleaf checks): Pole (legacy) identity + Conifer / Broadleaf limb geometry, LODs, bounds and floating-branch checks. CPU only.
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';
import {DEADWOOD_DEFAULTS as D,normalizeDeadwood as norm,deadwoodMesh as mesh,snagTrunkLength} from '../shared/deadwood.mjs';
let count=0;const ok=(v,m)=>{assert(v,m);count++};
const sub=(a,b)=>a.map((v,i)=>v-b[i]),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0),len=v=>Math.hypot(...v),cen=pts=>pts.reduce((s,q)=>s.map((v,k)=>v+q[k]/pts.length),[0,0,0]);
// 1) Defaults / legacy.
ok(D.snagType==='pole'&&norm({mode:'snag'}).snagType==='pole'&&norm({mode:'snag',snagType:'x'}).snagType==='pole','old saved snags (no snagType) load as Pole');
ok(norm({mode:'log',snagType:'conifer'}).snagType==='pole','snag type only applies to snags');
ok(norm({limbCount:9}).limbCount===5&&norm({limbCount:1.7}).limbCount===2&&norm({topType:'?'}).topType==='spike'&&norm({brokenCrown:'yes'}).brokenCrown===false,'new controls normalize');
const bdir=path.resolve('.backups'),legacyDir=fs.existsSync(bdir)?fs.readdirSync(bdir).filter(d=>/^snags_0183_/.test(d)).sort()[0]:null;
if(legacyDir){const old=await import(pathToFileURL(path.join(bdir,legacyDir,'shared','deadwood.mjs')).href);
 for(let s=0;s<80;s++){const r=x=>{const v=Math.sin(s*91.7+x*13.1)*43758.5;return v-Math.floor(v)};const raw={mode:s%4===3?(s%8===3?'log':'stump'):'snag',seed:s*7919,form:['sawn','natural','knotted'][s%3],endB:r(2)>.5?'broken':'sawn',snagHeight:2+r(3)*28,diameter:0.2+r(4)*2,taper:r(5)*0.5,rootFlare:r(6),lean:r(7)*20,branchCount:Math.floor(r(8)*6),branchLength:0.1+r(9)*0.9,knotStrength:r(10),crookedness:r(11),twist:r(12),hillInsurance:r(13)*0.5,sink:r(14)*0.5,bleach:r(15)};
  for(const l of [0,1,2])ok(JSON.stringify(mesh(raw,l).meshes)===JSON.stringify(old.deadwoodMesh(raw,l).meshes),'Pole / legacy geometry byte-identical to 0.1.82 (case '+s+' LOD'+l+')')}}
else console.log('NOTE: no 0.1.82 backup module found; legacy identity skipped');
// 2) Conifer / Broadleaf matrix.
const cases=[];for(const seed of [0,42,9173,2147483647])for(const topType of ['spike','broken','candelabra'])cases.push({snagType:'conifer',seed,topType});
for(const seed of [0,42,9173,2147483647])for(const limbCount of [2,3,5])cases.push({snagType:'broadleaf',seed,limbCount});
cases.push({snagType:'conifer',seed:7,snagHeight:30,diameter:1.4,branchDensity:1,branchLength:1,brokenFraction:0,big:true});
cases.push({snagType:'conifer',seed:8,snagHeight:2,diameter:0.1,branchDensity:1,brokenFraction:1,lean:20,twist:1,knotStrength:1,crookedness:1,rootFlare:1,sink:0.8,hillInsurance:0.8});
cases.push({snagType:'conifer',seed:9,snagHeight:30,diameter:4,branchDensity:0,branchLength:0.1,topType:'candelabra',lean:12,taper:0.5});
cases.push({snagType:'broadleaf',seed:10,snagHeight:30,diameter:2.5,limbCount:5,branchDensity:1,branchLength:1,brokenFraction:0,crookedness:1,twist:1,knotStrength:1});
cases.push({snagType:'broadleaf',seed:11,snagHeight:2,diameter:0.1,limbCount:4,brokenCrown:true,brokenFraction:1,lean:20,sink:0.8,hillInsurance:0.8,breakRoughness:1});
cases.push({snagType:'broadleaf',seed:12,snagHeight:14,diameter:0.9,branchDensity:0,brokenCrown:true,endB:'broken'});
for(const seed of [0,42,9173])for(const limbCount of [2,4])cases.push({snagType:'broadleaf',seed,limbCount,broadleafTop:'leader'});
cases.push({snagType:'broadleaf',seed:13,snagHeight:30,diameter:2.5,limbCount:5,branchDensity:1,broadleafTop:'leader',lean:20,crookedness:1});
const table=[];
for(const c of cases){const p=norm({...D,mode:'snag',...c}),n=lod=>[48,24,12][lod];ok(p.snagType===c.snagType,'type kept');let prev=Infinity;const ref=mesh(p,0),refPts=ref.meshes.flatMap(m=>m.vertices);const tris=[];
 for(let lod=0;lod<3;lod++){const v=mesh(p,lod);ok(JSON.stringify(v)===JSON.stringify(mesh(p,lod)),'deterministic');ok(v.meshes.length===2&&v.meshes.map(m=>m.material).join()==='bark,wood','two materials (bark, end grain)');
  ok(v.triangles<prev,'LOD budget decreases');if(lod>0)ok(v.triangles<=prev*0.45,'about 1/4 per LOD step (<=0.45): '+v.triangles+' vs '+prev);prev=v.triangles;tris.push(v.triangles);if(lod===0)ok(v.triangles<=8000,'LOD0 under 8k triangles ('+v.triangles+')');
  const pts=v.meshes.flatMap(m=>m.vertices);for(let k=0;k<3;k++)ok(Math.abs(Math.min(...pts.map(q=>q[k]))-Math.min(...refPts.map(q=>q[k])))<1e-8&&Math.abs(Math.max(...pts.map(q=>q[k]))-Math.max(...refPts.map(q=>q[k])))<1e-8,'bounds identical to LOD0');
  ok(Math.max(...pts.map(q=>q[2]))<=p.snagHeight*1.12+0.5,'height stays near the set snag height');
  if(lod===1)ok(v.limbs.every(l=>l.cls!=='small'),'LOD1 drops small branches');if(lod===2)ok(v.limbs.every(l=>l.cls==='major'||l.cls==='spar'),'LOD2 = trunk + major limbs');
  if(c.snagType==='broadleaf')ok(v.limbs.filter(l=>l.kind==='major').length===p.limbCount,'broadleaf keeps every main limb at every LOD');
  const edges=new Map(),cents=new Set();let vol=0,dup=0;
  for(const m of v.meshes){ok(m.vertices.length===m.uvs.length&&m.vertices.length===m.normals.length,'arrays align');ok(m.vertices.every(q=>q.every(Number.isFinite))&&m.uvs.every(q=>q.every(x=>x>=0&&x<=1)),'finite / UV 0..1');ok(m.normals.every(q=>Math.abs(len(q)-1)<1e-6),'unit normals');
   for(const f of m.faces){const [a,b,cc]=f.map(i=>m.vertices[i]);{const ar=len(cross(sub(b,a),sub(cc,a)));if(ar<=1e-12)console.log('DEGEN',JSON.stringify(c),lod,m.material,f.join(),ar);ok(ar>1e-12,'nondegenerate')};vol+=dot(a,cross(b,cc))/6;const ck=cen([a,b,cc]).map(x=>x.toFixed(6)).join();if(cents.has(ck))dup++;cents.add(ck);
    for(let i=0;i<3;i++){const ka=m.vertices[f[i]].map(x=>x.toFixed(7)).join(',').replaceAll('-0.0000000','0.0000000'),kb=m.vertices[f[(i+1)%3]].map(x=>x.toFixed(7)).join(',').replaceAll('-0.0000000','0.0000000'),k=[ka,kb].sort().join('|'),e=edges.get(k)||[0,0];e[0]++;e[1]+=ka<kb?1:-1;edges.set(k,e)}}}
  const bad=[...edges.values()].filter(([q,d])=>q!==2||d!==0).length;if(bad)console.log('BAD',JSON.stringify(c),lod,bad);ok(bad===0,'every shell closed, manifold and consistently wound');ok(vol>0,'positive outward volume');ok(dup===0,'no duplicated / coincident faces (z-fighting)');
  // Limb side faces point away from the limb axis.
  const bark=v.meshes[0];let sf=0,so=0;for(const l of v.limbs){const rc=Array.from({length:l.rings},(_,j)=>cen(bark.vertices.slice(l.ringStart+j*(l.sides+1),l.ringStart+j*(l.sides+1)+l.sides)));
   for(let j=1;j<l.rings-1;j++)for(let i=0;i<l.sides;i++){const a=l.ringStart+j*(l.sides+1)+i,cc=a+l.sides+1,q=[bark.vertices[a],bark.vertices[a+1],bark.vertices[cc+1]],nn=cross(sub(q[1],q[0]),sub(q[2],q[0])),ax=cen([rc[j],rc[j+1]]);sf++;if(dot(nn,sub(cen(q),ax))>0)so++}}
  ok(sf===0||so/sf>0.99,'limb faces point outward ('+so+'/'+sf+')');
  // Floating-branch check: every kept limb's buried base lies inside (or within 1 mm of) its parent at this LOD.
  const N=v.trunk.sides??n(lod),R=v.trunk.rings??(v.trunk.barkVertices-4*(N+1))/(N+1);/* 0.1.85 broadleaf reports its own trunk ring layout */ok(Number.isInteger(R)&&R>=2,'trunk tube layout');const trc=Array.from({length:R},(_,j)=>cen(bark.vertices.slice(j*(N+1),j*(N+1)+N)));
  const inTrunk=P=>{let j=0;while(j<R-2&&trc[j+1][2]<P[2])j++;const f=(P[2]-trc[j][2])/(trc[j+1][2]-trc[j][2]||1);if(f<-0.02||f>1.02)return 1;const ff=Math.max(0,Math.min(1,f)),C=trc[j].map((x,k)=>x+(trc[j+1][k]-x)*ff),a=Math.atan2(P[1]-C[1],P[0]-C[0]),i=((Math.round(a/(2*Math.PI)*N)%N)+N)%N,rr=jj=>{const q=bark.vertices[jj*(N+1)+i];return Math.hypot(q[0]-trc[jj][0],q[1]-trc[jj][1])};return Math.hypot(P[0]-C[0],P[1]-C[1])-(rr(j)+(rr(j+1)-rr(j))*ff)};
  const byId=new Map(v.limbs.map(l=>[l.id,l]));let worst=-Infinity;
  for(const l of v.limbs){const P=bark.vertices[l.root];let gap;if(l.parent<0)gap=inTrunk(P);else{const pl=byId.get(l.parent);ok(!!pl,'parent limb kept at this LOD');const rc=Array.from({length:pl.rings},(_,j)=>{const ring=bark.vertices.slice(pl.ringStart+j*(pl.sides+1),pl.ringStart+j*(pl.sides+1)+pl.sides),cc=cen(ring);return {c:cc,r:ring.reduce((s,q)=>s+len(sub(q,cc)),0)/ring.length}});gap=Infinity;
    for(let j=0;j<rc.length-1;j++){const A=rc[j].c,B=rc[j+1].c,AB=sub(B,A),t=Math.max(0,Math.min(1,dot(sub(P,A),AB)/(dot(AB,AB)||1))),Q=A.map((x,k)=>x+AB[k]*t),r=rc[j].r+(rc[j+1].r-rc[j].r)*t;gap=Math.min(gap,len(sub(P,Q))-r)}}
   worst=Math.max(worst,gap);if(gap>0.001)console.log('FLOAT',JSON.stringify(c),lod,l.id,l.kind,gap.toFixed(4));}
  ok(worst<=0.001,'no branch floats off its parent (worst gap '+worst.toFixed(4)+' m)');
  ok(v.limbs.every(l=>bark.vertices.slice(l.ringStart,l.root+1).every(q=>q[2]>-p.sink-0.01)),'limbs stay above ground');
 }
 table.push({case:JSON.stringify(c),tris});
}
// 0.1.85: Conifer byte-identical to 0.1.84 (Darcy approved it); the pre-0.1.85 module is in the heights_snag_0185 backup.
const cdir=fs.existsSync(bdir)?fs.readdirSync(bdir).filter(d=>/^heights_snag_0185_/.test(d)).sort()[0]:null;
if(cdir){const old=await import(pathToFileURL(path.join(bdir,cdir,'shared','deadwood.mjs')).href);let cc=0;
 for(let s=0;s<40;s++){const r=x=>{const v=Math.sin(s*57.3+x*11.7)*43758.5;return v-Math.floor(v)};const raw={mode:'snag',snagType:'conifer',seed:s*104729+3,topType:['spike','broken','candelabra'][s%3],snagHeight:2+r(1)*28,diameter:0.1+r(2)*2.4,taper:r(3)*0.5,rootFlare:r(4),lean:r(5)*20,branchDensity:r(6),branchLength:0.1+r(7)*0.9,brokenFraction:r(8),knotStrength:r(9),crookedness:r(10),twist:r(11),hillInsurance:r(12)*0.5,sink:r(13)*0.5,breakRoughness:r(14),barkSlough:r(15),limbCount:2+Math.floor(r(16)*4),brokenCrown:r(17)>0.5};
  for(const l of [0,1,2]){ok(JSON.stringify(mesh(raw,l).meshes)===JSON.stringify(old.deadwoodMesh(raw,l).meshes),'Conifer geometry byte-identical to 0.1.84 (case '+s+' LOD'+l+')');cc++}}
 for(let s=0;s<20;s++){const raw={mode:'snag',seed:s*31+1,snagHeight:3+s,diameter:0.3+s*0.05,endB:s%2?'broken':'sawn',branchCount:s%4,lean:s%7};for(const l of [0,1,2])ok(JSON.stringify(mesh(raw,l).meshes)===JSON.stringify(old.deadwoodMesh(raw,l).meshes),'Pole byte-identical to 0.1.84')}
 console.log('Conifer/Pole identity vs '+cdir+': '+cc+' conifer meshes');}
else console.log('NOTE: no heights_snag_0185 backup module found; conifer identity skipped');
/* point-in-trunk by ray parity (Moller-Trumbore); the ray points down so it never needs the leader stub's end-grain cap */
const insideMesh=(P,V,F)=>{let c=0;const d=[0.3127,0.1931,-0.93];for(const [a,b,e] of F){const A=V[a],B=V[b],C=V[e],e1=[B[0]-A[0],B[1]-A[1],B[2]-A[2]],e2=[C[0]-A[0],C[1]-A[1],C[2]-A[2]],h=[d[1]*e2[2]-d[2]*e2[1],d[2]*e2[0]-d[0]*e2[2],d[0]*e2[1]-d[1]*e2[0]],det=e1[0]*h[0]+e1[1]*h[1]+e1[2]*h[2];if(Math.abs(det)<1e-12)continue;const f=1/det,s=[P[0]-A[0],P[1]-A[1],P[2]-A[2]],u=f*(s[0]*h[0]+s[1]*h[1]+s[2]*h[2]);if(u<0||u>1)continue;const q=[s[1]*e1[2]-s[2]*e1[1],s[2]*e1[0]-s[0]*e1[2],s[0]*e1[1]-s[1]*e1[0]],w=f*(d[0]*q[0]+d[1]*q[1]+d[2]*q[2]);if(w<0||u+w>1)continue;if(f*(e2[0]*q[0]+e2[1]*q[1]+e2[2]*q[2])>1e-9)c++}return c%2===1};
/* nearest point on a triangle (Ericson) -> how far a limb point sits outside the trunk */
const ptTri=(p,a,b,c)=>{const sub=(x,y)=>x.map((v,k)=>v-y[k]),dot=(x,y)=>x[0]*y[0]+x[1]*y[1]+x[2]*y[2],add=(x,y)=>x.map((v,k)=>v+y[k]),mul=(x,s)=>x.map(v=>v*s);const ab=sub(b,a),ac=sub(c,a),ap=sub(p,a),d1=dot(ab,ap),d2=dot(ac,ap);if(d1<=0&&d2<=0)return a;const bp=sub(p,b),d3=dot(ab,bp),d4=dot(ac,bp);if(d3>=0&&d4<=d3)return b;const vc=d1*d4-d3*d2;if(vc<=0&&d1>=0&&d3<=0)return add(a,mul(ab,d1/(d1-d3)));const cp=sub(p,c),d5=dot(ab,cp),d6=dot(ac,cp);if(d6>=0&&d5<=d6)return c;const vb=d5*d2-d1*d6;if(vb<=0&&d2>=0&&d6<=0)return add(a,mul(ac,d2/(d2-d6)));const va=d3*d6-d5*d4;if(va<=0&&(d4-d3)>=0&&(d5-d6)>=0)return add(b,mul(sub(c,b),(d4-d3)/((d4-d3)+(d5-d6))));const den=1/(va+vb+vc);return add(a,add(mul(ab,vb*den),mul(ac,vc*den)))};
const outDist=(q,V,F)=>{if(insideMesh(q,V,F))return 0;let best=1e9;for(const [a,b,c] of F){const r=ptTri(q,V[a],V[b],V[c]);best=Math.min(best,Math.hypot(q[0]-r[0],q[1]-r[1],q[2]-r[2]))}return best};
// 0.1.85 Broadleaf rework: fork / leader top, staggered thick main limbs with collars, thicker secondaries, tertiaries.
ok(norm({broadleafTop:'leader'}).broadleafTop==='leader'&&norm({}).broadleafTop==='fork'&&norm({broadleafTop:'x'}).broadleafTop==='fork','broadleaf top normalizes (fork default, leader opt-in)');
for(const c of [{seed:42},{seed:9173,limbCount:5,snagHeight:18,diameter:1.2},{seed:7,limbCount:2},{seed:3,limbCount:4,broadleafTop:'leader'},{seed:11,limbCount:3,brokenCrown:true,broadleafTop:'leader'},{seed:5,limbCount:5,branchDensity:1,snagHeight:24,diameter:1.6}]){
 const p={...D,mode:'snag',snagType:'broadleaf',...c},v=mesh(p,0),tr=v.trunk,mains=v.limbs.filter(l=>l.kind==='major'),secs=v.limbs.filter(l=>l.kind==='minor'),ter=v.limbs.filter(l=>l.kind==='small'&&l.parent>=0);const tag=JSON.stringify(c);
 ok(mains.length===p.limbCount&&mains.every(l=>l.baseRatio>=0.57&&l.baseRatio<=0.82),tag+': every main limb base radius 0.6-0.8 x trunk ('+mains.map(l=>l.baseRatio).join(',')+')');
 ok(mains.every(l=>l.collarRadius>l.baseRadius*1.05),tag+': swollen collar where each main limb leaves the trunk');
 ok(mains.every(l=>l.rootTrunkRatio>0&&l.rootTrunkRatio<=0.9+1e-9),tag+': buried limb root at most 0.9 x the trunk radius ('+mains.map(l=>l.rootTrunkRatio).join(',')+')');
 {const B=v.meshes[0].vertices,TF=v.meshes[0].faces.filter(f=>f.every(i=>i<tr.barkVertices)),out=mains.map(l=>B.slice(l.ringStart,l.ringStart+l.sides).filter(q=>!insideMesh(q,B,TF)).length);ok(out.every(x=>x===0),tag+': every main limb root ring is buried inside the trunk (no sleeve or lip at the crotch) '+out.join(','));const rr=(l,j)=>{const R=B.slice(l.ringStart+j*(l.sides+1),l.ringStart+j*(l.sides+1)+l.sides),c=R.reduce((s,q)=>s.map((x,k)=>x+q[k]/R.length),[0,0,0]);return R.reduce((s,q)=>s+Math.hypot(q[0]-c[0],q[1]-c[1],q[2]-c[2])/R.length,0)};ok(mains.every(l=>rr(l,0)>=rr(l,1)*0.995),tag+': main limb is no thinner at its buried root than where it leaves the trunk (no shoulder)');const NN=v.meshes[0].normals;ok(v.limbs.every(l=>{const R=B.slice(l.ringStart,l.ringStart+l.sides),c=R.reduce((s,q)=>s.map((x,k)=>x+q[k]/R.length),[0,0,0]);return R.every((q,i)=>{const d=[0,1,2].map(k=>q[k]-c[k]),L=Math.hypot(...d),n=NN[l.ringStart+i];return (n[0]*d[0]+n[1]*d[1]+n[2]*d[2])/L>0.98})}),tag+': limb root rings carry radial normals (no dark sleeve shading toward the buried root)');
  /* crotch envelope: the sides (front / back) of each main limb's buried stretch stay inside the swollen trunk */
  const poke=mains.map(l=>{const n=l.sides+1,R0=B.slice(l.ringStart,l.ringStart+l.sides),R1=B.slice(l.ringStart+n,l.ringStart+n+l.sides),cn=R=>R.reduce((s,q)=>s.map((x,k)=>x+q[k]/R.length),[0,0,0]),c0=cn(R0),c1=cn(R1),hl=Math.hypot(c1[0]-c0[0],c1[1]-c0[1])||1,pp=[-(c1[1]-c0[1])/hl,(c1[0]-c0[0])/hl],r=Math.hypot(...R0[0].map((x,k)=>x-c0[k]));let w=0;
   for(let i=0;i<l.sides;i++){const dv=R0[i].map((x,k)=>x-c0[k]);if(Math.abs(dv[0]*pp[0]+dv[1]*pp[1])/Math.hypot(...dv)<0.7)continue;for(const f of [0.25,0.5,0.75])w=Math.max(w,outDist(R0[i].map((x,k)=>x+(R1[i][k]-x)*f),B,TF))}return w/r});
  ok(poke.every(x=>x<=0.12),tag+': main limbs do not poke through the trunk before they leave it (worst '+poke.map(x=>x.toFixed(3)).join(',')+' x limb radius)')}
 const zs=mains.map(l=>l.start[2]).sort((a,b)=>a-b);ok(p.limbCount<3||zs[zs.length-1]-zs[0]>0.12*tr.length&&zs.every((z,i)=>i===0||z-zs[i-1]>0.02*tr.length),tag+': main limbs at staggered heights ('+zs.map(z=>z.toFixed(2)).join(',')+')');
 ok(secs.length>0&&secs.every(l=>l.baseRatio>=0.45&&l.baseRatio<=0.65),tag+': secondaries 0.45-0.65 x their parent (fewer, thicker)');
 ok(secs.length<=mains.length*3,tag+': at most 3 secondaries per main limb');
 if(p.branchDensity>=0.5)ok(ter.length>0&&ter.every(l=>secs.some(s=>s.id===l.parent)),tag+': tertiary forks on the secondaries');
 const wood=v.meshes[1].vertices,top=tr.top,cx=v.meshes[0].vertices.slice((tr.rings-1)*(tr.sides+1),(tr.rings-1)*(tr.sides+1)+tr.sides).reduce((s,q)=>s.map((x,k)=>x+q[k]/tr.sides),[0,0,0]);
 if(p.broadleafTop==='fork'){ok(tr.domeRings>0&&!wood.some(q=>Math.hypot(q[0]-cx[0],q[1]-cx[1],q[2]-cx[2])<1.2*p.diameter),tag+': fork top has no cut cap (no end grain near the crotch)');ok(Math.abs(top-tr.length)<1e-9,tag+': trunk ends at the fork')}
 else ok(top>tr.length+0.5&&wood.some(q=>Math.abs(q[2]-(cx[2]))<p.diameter),tag+': broken leader stub above the fork, end grain on the stub');
 if(p.brokenCrown)ok(mains.every(l=>l.tip==='broken'),tag+': broken crown snaps every main limb');
}
{const b0={...D,mode:'snag',snagType:'broadleaf',seed:42};ok(JSON.stringify(mesh({...b0,broadleafTop:'leader'}).meshes)!==JSON.stringify(mesh(b0).meshes),'top choice changes the broadleaf');
 for(const [k,a,b] of [['branchLength',0.2,1],['crookedness',0,1],['knotStrength',0,1],['twist',0,1],['lean',0,15],['rootFlare',0,1]])ok(JSON.stringify(mesh({...b0,[k]:a}).meshes)!==JSON.stringify(mesh({...b0,[k]:b}).meshes),'broadleaf control works: '+k);
 ok(mesh({...b0,branchDensity:0.1}).limbs.length<mesh({...b0,branchDensity:1}).limbs.length,'broadleaf branch density adds branches');
 ok(mesh({...b0,brokenFraction:0}).limbs.filter(l=>l.tip==='broken').length<mesh({...b0,brokenFraction:1}).limbs.filter(l=>l.tip==='broken').length,'broadleaf broken fraction snaps more tips');}
// 3) Controls change the model.
const b={...D,mode:'snag',seed:42},L=q=>mesh({...b,...q}).limbs;
ok(L({snagType:'conifer',branchDensity:0.1}).length<L({snagType:'conifer',branchDensity:1}).length,'branch density adds spars');
ok(L({snagType:'conifer',brokenFraction:0}).filter(l=>l.tip==='broken').length<L({snagType:'conifer',brokenFraction:1}).filter(l=>l.tip==='broken').length,'broken fraction snaps more spars');
ok(L({snagType:'broadleaf',limbCount:2}).filter(l=>l.kind==='major').length===2&&L({snagType:'broadleaf',limbCount:5}).filter(l=>l.kind==='major').length===5,'limb count sets main limbs');
ok(L({snagType:'broadleaf',brokenCrown:true}).filter(l=>l.kind==='major').every(l=>l.tip==='broken'),'broken crown snaps every main limb');
ok(JSON.stringify(mesh({...b,snagType:'conifer',twist:0}).meshes[0].vertices.slice(0,500))!==JSON.stringify(mesh({...b,snagType:'conifer',twist:1}).meshes[0].vertices.slice(0,500)),'twist spirals the trunk');
ok(L({snagType:'conifer',topType:'candelabra'}).filter(l=>l.kind==='major').length>=2&&L({snagType:'conifer',topType:'spike'}).every(l=>l.kind!=='major'),'candelabra adds leaders');
ok(Math.abs(snagTrunkLength({...b,snagType:'broadleaf'})-mesh({...b,snagType:'broadleaf'}).trunk.length)<1e-12&&snagTrunkLength({...b,snagType:'broadleaf'})<b.snagHeight*0.6,'broadleaf trunk forks below 60% of height');
ok(JSON.stringify(mesh({...b,seed:43,snagType:'conifer'}).limbs)!==JSON.stringify(mesh({...b,snagType:'conifer'}).limbs),'seed changes limbs');
const show=[['pole (Snag defaults)',{}],['conifer default',{snagType:'conifer'}],['conifer 30 m x 1.2 m',{snagType:'conifer',snagHeight:30,diameter:1.2}],['conifer candelabra',{snagType:'conifer',topType:'candelabra'}],['broadleaf default',{snagType:'broadleaf'}],['broadleaf 12 m (0.1.83: 2948/994/378)',{snagType:'broadleaf',snagHeight:12}],['broadleaf leader',{snagType:'broadleaf',broadleafTop:'leader'}],['broadleaf 5 limbs 20 m',{snagType:'broadleaf',limbCount:5,snagHeight:20}]];
console.log('Triangles LOD0/LOD1/LOD2:');for(const [k,q] of show)console.log('  '+k.padEnd(24),[0,1,2].map(l=>mesh({...b,...q},l).triangles).join(' / '));
console.log(`PASS ${count} snag assertions: Pole legacy identity + ${cases.length} Conifer/Broadleaf cases x 3 LODs (manifold, outward, bounds, LOD budgets, floating-branch, ground); CPU only.`);
