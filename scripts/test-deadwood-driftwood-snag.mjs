import assert from 'assert/strict';import {deadwoodMesh,normalizeDeadwood} from '../shared/deadwood.mjs';
const old=await import(new URL('../'+process.argv[2]+'/shared/deadwood.mjs',import.meta.url));
let checks=0;const ok=(c,m)=>{assert(c,m);checks++};
// 1) Legacy logs and stumps: byte-identical geometry to 0.1.60 across random seeds/forms/ends.
for(let s=0;s<120;s++){const r=x=>{const v=Math.sin(s*91.7+x*13.1)*43758.5;return v-Math.floor(v)};
 const raw={mode:s%2?'stump':'log',seed:s*7919,form:['sawn','natural','knotted'][s%3],endA:r(1)>.5?'broken':'sawn',endB:r(2)>.5?'broken':'sawn',diameter:0.15+r(3)*2,length:0.5+r(4)*12,height:0.2+r(5)*2,taper:r(6)*.5,bend:r(7)*.3,rootFlare:r(8),knotStrength:r(9),crookedness:r(10),branchCount:Math.floor(r(11)*6),branchLength:.1+r(12)*.9,breakRoughness:r(13),hillInsurance:r(14)*.5,sink:r(15)*.3};
 for(let l=0;l<3;l++)ok(JSON.stringify(deadwoodMesh(raw,l).meshes)===JSON.stringify(old.deadwoodMesh(raw,l).meshes),'legacy mismatch '+s+' lod'+l);}
const finite=m=>m.meshes.every(x=>x.vertices.flat().every(Number.isFinite)&&x.normals.flat().every(Number.isFinite));
const area=(m)=>Math.min(...m.meshes.flatMap(x=>x.faces.map(f=>{const[a,b,c]=f.map(i=>x.vertices[i]);const u=b.map((v,k)=>v-a[k]),w=c.map((v,k)=>v-a[k]);return Math.hypot(u[1]*w[2]-u[2]*w[1],u[2]*w[0]-u[0]*w[2],u[0]*w[1]-u[1]*w[0])/2})));
const bounds=m=>{const v=m.meshes.flatMap(x=>x.vertices);return [0,1,2].map(k=>[Math.min(...v.map(p=>p[k])),Math.max(...v.map(p=>p[k]))])};
// 2) Driftwood: rounded tapered ends, smooth (no jag), no moss, legacy end settings forced to rounded.
for(let s=0;s<40;s++){const raw={mode:'log',form:'driftwood',seed:s*31+5,diameter:0.2+(s%7)*0.3,length:1+(s%9)*1.5,endA:'broken',endB:'broken',branchCount:s%3,knotStrength:0.2,crookedness:0.3};
 const p=normalizeDeadwood(raw);ok(p.form==='driftwood'&&p.endA==='sawn'&&p.endB==='sawn','driftwood ends');
 const lods=[0,1,2].map(l=>deadwoodMesh(raw,l));const b0=JSON.stringify(bounds(lods[0]).map(a=>a.map(v=>v.toFixed(4))));
 for(const m of lods){ok(finite(m),'finite');ok(area(m)>1e-9,'degenerate '+area(m));ok(JSON.stringify(bounds(m).map(a=>a.map(v=>v.toFixed(4))))===b0,'lod bounds')}
 const bark=lods[0].meshes[0],ends=bark.vertices.slice(0,49),mid=bark.vertices.slice(Math.floor(bark.vertices.length/2/49)*49,Math.floor(bark.vertices.length/2/49)*49+49);
 const rr=vs=>Math.max(...vs.map(v=>Math.hypot(v[1]-vs[0][1]*0,v[2]*0)))
 const radial=vs=>{const cy=vs.reduce((a,v)=>a+v[1],0)/vs.length,cz=vs.reduce((a,v)=>a+v[2],0)/vs.length;return Math.max(...vs.map(v=>Math.hypot(v[1]-cy,v[2]-cz)))};
 ok(radial(ends)<0.4*radial(mid),'rounded end '+radial(ends)/radial(mid));
 ok(new Set(ends.map(v=>v[0].toFixed(9))).size===1,'end ring smooth/no jag');
 ok(lods[0].triangles>lods[1].triangles&&lods[1].triangles>lods[2].triangles,'lod tris');}
ok(normalizeDeadwood({mode:'stump',form:'driftwood'}).form==='natural','driftwood stump falls back');
// 3) Snags: standing, requested height, broken top, stubs in upper trunk, flare at base.
for(let s=0;s<40;s++){const H=2+s*0.7,raw={mode:'snag',form:'natural',seed:s*101,snagHeight:H,diameter:0.3+(s%5)*0.25,taper:0.3,endB:'broken',breakRoughness:0.8,rootFlare:0.35,branchCount:1+s%5,branchLength:0.5,sink:0.06};
 const lods=[0,1,2].map(l=>deadwoodMesh(raw,l));const b=bounds(lods[0]);
 ok(lods[0].params.mode==='snag','mode');ok(b[2][1]>H*0.85&&b[2][1]<H*1.08+0.1,'height '+b[2][1]+' vs '+H);ok(b[2][0]<0,'buried base');
 ok(Math.max(b[0][1]-b[0][0],b[1][1]-b[1][0])<b[2][1]-b[2][0],'standing');
 for(const m of lods){ok(finite(m),'finite');ok(area(m)>1e-9,'degenerate')}
 const v=lods[0].meshes[0].vertices.slice(0,49),top=lods[0].meshes[0].vertices;const baseR=Math.max(...v.map(p=>Math.hypot(p[0],p[1])));ok(baseR>raw.diameter/2*1.05,'root flare');
 const topZ=lods[0].meshes[1].vertices.slice(51,100).map(p=>p[2]);ok(Math.max(...topZ)-Math.min(...topZ)>0.02,'jagged broken top');}
ok(normalizeDeadwood({mode:'snag',snagHeight:99}).snagHeight===30&&normalizeDeadwood({mode:'snag',snagHeight:0}).snagHeight===2,'snag clamp');
ok(normalizeDeadwood({}).bleach===0&&normalizeDeadwood({bleach:5}).bleach===1,'bleach clamp');
// 4) Worn buck cuts keep a flat face with softened edges; twist spirals; lean tilts snags.
for(let s=0;s<20;s++){const raw={mode:'log',form:'driftwood',seed:s*17+3,diameter:0.6,length:3+s*0.3,driftEndA:'buck',driftEndB:s%2?'buck':'worn',twist:(s%5)/4,knotStrength:0.6,crookedness:0.5,branchCount:2};
 for(let l=0;l<3;l++){const m=deadwoodMesh(raw,l);ok(finite(m)&&area(m)>1e-9,'buck mesh');}
 const m=deadwoodMesh(raw,0),bv=m.meshes[0].vertices,ring=bv.slice(0,49),cy=ring.reduce((a,v)=>a+v[1],0)/49,cz=ring.reduce((a,v)=>a+v[2],0)/49,er=Math.max(...ring.map(v=>Math.hypot(v[1]-cy,v[2]-cz)));ok(er>0.5*0.3&&er<0.3*1.2,'buck face radius '+er);}
const t0=deadwoodMesh({mode:'log',form:'driftwood',seed:5,twist:0},0).meshes[0].vertices,t1=deadwoodMesh({mode:'log',form:'driftwood',seed:5,twist:1},0).meshes[0].vertices;ok(JSON.stringify(t0)!==JSON.stringify(t1),'twist changes surface');
{const up=bounds(deadwoodMesh({mode:'snag',seed:9,snagHeight:10,lean:0},0)),lean=bounds(deadwoodMesh({mode:'snag',seed:9,snagHeight:10,lean:15},0));ok(Math.max(lean[0][1]-lean[0][0],lean[1][1]-lean[1][0])>Math.max(up[0][1]-up[0][0],up[1][1]-up[1][0])+1.5,'lean offsets top');
 for(let l=0;l<3;l++)ok(JSON.stringify(bounds(deadwoodMesh({mode:'snag',seed:9,snagHeight:10,lean:15},l)).map(a=>a.map(v=>v.toFixed(4))))===JSON.stringify(lean.map(a=>a.map(v=>v.toFixed(4)))),'lean lod bounds');}console.log('PASS driftwood/snag',checks,'checks (240 legacy LOD meshes byte-identical to 0.1.60)');
