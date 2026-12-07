// One deterministic metre/Z-up mesh contract for instant preview and Blender export.
export const DEADWOOD_DEFAULTS = {mode:'log',seed:42,diameter:0.65,length:4,height:0.65,taper:0.12,bend:0.06,rootFlare:0.4,sink:0.06,barkId:'',woodId:'',mossId:'',woodTint:'#ffffff',woodSaturation:1,woodBrightness:1,mossEnabled:false,mossBark:0.35,mossWood:0,barkTile:1.5,form:'sawn',endA:'sawn',endB:'sawn',breakRoughness:0.5,knotStrength:0,crookedness:0,branchCount:0,branchLength:0.35,hillInsurance:0,snagHeight:9,bleach:0,driftEndA:'worn',driftEndB:'worn',twist:0,lean:0,hollow:false,hollowEnds:'both',hollowAmount:0.55,hollowDepth:0.6,rotAmount:0.5,boreRoughness:0.4,snagType:'pole',topType:'spike',branchDensity:0.6,brokenFraction:0.4,limbCount:3,brokenCrown:false,barkSlough:0,broadleafTop:'fork'};
export function normalizeDeadwood(raw={}) {
 const p={...DEADWOOD_DEFAULTS,...raw}; const num=(k,a,b)=>{p[k]=Number.isFinite(Number(p[k]))?Math.min(b,Math.max(a,Number(p[k]))):DEADWOOD_DEFAULTS[k]};
 p.mode=p.mode==='stump'||p.mode==='snag'?p.mode:'log'; num('seed',0,2147483647);p.seed=Math.floor(p.seed);
 for(const [k,a,b] of [['diameter',0.1,4],['length',0.3,20],['height',0.1,4],['taper',0,0.5],['bend',0,0.35],['rootFlare',0,1],['sink',0,0.8],['woodSaturation',0,2],['woodBrightness',0.2,2],['mossBark',0,1],['mossWood',0,1],['barkTile',0.2,5],['breakRoughness',0,1],['knotStrength',0,1],['crookedness',0,1],['branchCount',0,5],['branchLength',0.1,1],['hillInsurance',0,0.8],['snagHeight',2,30],['bleach',0,1],['twist',0,1],['lean',0,20],['hollowAmount',0.2,0.8],['hollowDepth',0.2,0.85],['rotAmount',0,1],['boreRoughness',0,1],['branchDensity',0,1],['brokenFraction',0,1],['limbCount',2,5],['barkSlough',0,1]])num(k,a,b);
 for(const k of ['barkId','woodId','mossId'])p[k]=typeof p[k]==='string'?p[k]:'';
 p.form=['natural','knotted'].includes(p.form)||(p.form==='driftwood'&&p.mode==='log')?p.form:p.form==='driftwood'?'natural':'sawn';p.endA=p.endA==='broken'?'broken':'sawn';p.endB=p.endB==='broken'?'broken':'sawn';p.branchCount=Math.floor(p.branchCount);if(p.form==='driftwood'){p.endA='sawn';p.endB='sawn'}p.driftEndA=p.driftEndA==='buck'?'buck':'worn';p.driftEndB=p.driftEndB==='buck'?'buck':'worn';
 p.woodTint=/^#[0-9a-f]{6}$/i.test(p.woodTint)?p.woodTint:'#ffffff';p.mossEnabled=p.mossEnabled===true;
 // Hollow / decayed core is strictly opt-in: logs and stumps only (not snags or rounded driftwood). Stumps open at the top.
 p.hollow=p.hollow===true&&(p.mode==='log'||p.mode==='stump')&&p.form!=='driftwood';// 0.1.83 snag types: Pole is the legacy snag (default for old saved settings); Conifer / Broadleaf add real limbs.
 p.snagType=p.mode==='snag'&&['conifer','broadleaf'].includes(p.snagType)?p.snagType:'pole';p.topType=['broken','candelabra'].includes(p.topType)?p.topType:'spike';p.limbCount=Math.floor(p.limbCount);p.brokenCrown=p.brokenCrown===true;p.broadleafTop=p.broadleafTop==='leader'?'leader':'fork';
 p.hollowEnds=p.mode==='stump'?'b':['a','b','both'].includes(p.hollowEnds)?p.hollowEnds:'both';return p;
}
export function deadwoodMesh(raw,lod=0) {
 const level=Math.min(2,Math.max(0,Math.floor(Number(lod)||0))),p=normalizeDeadwood(raw);if(p.mode==='snag'&&p.snagType!=='pole'&&!p._trunk)return snagTreeMesh(p,level);const n=[48,24,12][level],baseSteps=[12,6,3][level];
 const make=material=>({material,vertices:[],uvs:[],faces:[]}),bark=make('bark'),wood=make('wood'),rad=p.diameter/2,L=p.mode==='log'?p.length:p.mode==='snag'?(p._trunkL||p.snagHeight):p.height,phase=(p.seed*0.61803398875)%(Math.PI*2);
 // Driftwood gets extra rings for water-worn rounded ends; snags get extra base rings for the root flare. Legacy logs/stumps keep the original uniform rings.
 const drift=p.mode==='log'&&p.form==='driftwood',snag=p.mode==='snag',zone=drift?Math.min(0.45,1.25*rad/L):snag?Math.min(0.4,1.6*p.diameter/L):0,extra=[4,2,1][level],ts=[];
 for(let j=0;j<=baseSteps;j++)ts.push(j/baseSteps);
 if(zone>0){for(let k=1;k<=extra;k++){const s=zone*(1-Math.cos(k/(extra+1)*Math.PI/2));ts.push(s);if(drift)ts.push(1-s,0.3*s,1-0.3*s)}ts.push(zone);if(drift)ts.push(1-zone,0.3*zone,1-0.3*zone);if(p._spikeTop)ts.push(...[[0.8,0.86,0.91,0.95,0.98],[0.84,0.92,0.97],[0.9]][level])}
 const T=zone>0?[...new Set(ts.map(t=>Math.round(t*1e9)/1e9))].sort((a,b)=>a-b):ts,steps=T.length-1;
 // Worn natural ends round to a blunt tip; old buck cuts keep a flat face with soft, worn edges.
 const roundEnd=t=>{const s=Math.min(t,1-t),buck=(t<0.5?p.driftEndA:p.driftEndB)==='buck',z=buck?zone*0.3:zone,floor=buck?0.8:0.24;if(s>=z)return 1;const q=1-s/z;return floor+(1-floor)*Math.sqrt(Math.max(0,1-q*q))};
 const tw=t=>p.twist*t*L/Math.max(p.diameter,0.1)*0.6;
 const random=i=>{const x=Math.sin(p.seed*0.00037+i*12.9898)*43758.5453;return x-Math.floor(x)};
 const knots=Array.from({length:5},(_,i)=>({t:(i+1)/6,a:random(i+4)*Math.PI*2}));
 const broken=t=>t<0.5?(p.mode==='log'&&p.endA==='broken'):p.endB==='broken';
 const jag=(t,a)=>broken(t)?(t<0.5?-1:1)*Math.min(rad*0.5,L*0.12)*p.breakRoughness*(0.55+0.45*Math.sin(a*5+phase)+0.25*Math.cos(a*9-phase)):0;
 const spike=t=>t<0.72?1:Math.max(0.1,1-0.9*Math.pow((t-0.72)/0.28,1.2));
 const profile=(t,a)=>{const waves=drift||p._twistSnag?1+(drift?0.4:1)*(0.025*Math.sin((a+tw(t))*3+phase)+0.015*Math.cos((a+tw(t))*5-phase))+p.twist*0.035*Math.sin((a+tw(t))*6+phase):1+0.025*Math.sin(a*3+phase)+0.015*Math.cos(a*5-phase);const flare=p.mode==='stump'?p.rootFlare*Math.pow(1-t,3)*(0.5+0.5*Math.pow(Math.cos(a*5+phase),2)):snag?p.rootFlare*Math.pow(Math.max(0,1-t/zone),3)*(0.5+0.5*Math.pow(Math.cos(a*5+phase),2)):0;const bumps=knots.reduce((v,k)=>v+Math.exp(-Math.pow((t-k.t)/0.09,2)-Math.pow(Math.atan2(Math.sin(a-k.a),Math.cos(a-k.a))/0.38,2)),0)*p.knotStrength*0.38;return rad*((1-p.taper*t)*waves+flare+bumps)*(drift?roundEnd(t):p._spikeTop?spike(t):1)};
 const xyz0=(t,a,r)=>{const end=t===0||t===1?jag(t,a):0,walk=p.crookedness*rad*Math.sin(t*Math.PI);return p.mode==='log'?[(t-0.5)*L+end,r*Math.cos(a)+Math.sin(t*Math.PI)*p.bend*rad+walk*Math.sin(t*Math.PI*2+phase),rad*1.045+r*Math.sin(a)-p.sink+walk*0.45*Math.cos(t*Math.PI*3+phase)-p.hillInsurance*Math.pow(Math.max(0,-Math.sin(a)),3)]:[r*Math.cos(a)+walk*0.4*Math.cos(phase),r*Math.sin(a)+walk*0.4*Math.sin(phase),t*L-p.sink+end-p.hillInsurance*Math.pow(1-t,5)]};
 // Snag lean: shear from the ground line in a seeded direction (legacy stumps untouched).
 const xyz=snag&&p.lean>0?(t,a,r)=>{const q=xyz0(t,a,r),k=Math.tan(p.lean*Math.PI/180)*(q[2]+p.sink);return [q[0]+k*Math.cos(phase),q[1]+k*Math.sin(phase),q[2]]}:xyz0;
 for(let j=0;j<=steps;j++)for(let i=0;i<=n;i++){const t=T[j],a=i===n?0:i/n*Math.PI*2;bark.vertices.push(xyz(t,a,profile(t,a)));bark.uvs.push([i/n,0.05+0.95*t])}
 for(let j=0;j<steps;j++)for(let i=0;i<n;i++){const a=j*(n+1)+i,b=a+1,c=a+n+1,d=c+1;bark.faces.push([a,b,d],[a,d,c])}
 // Both modes use theta followed by axial height, giving outward bark winding.

 // Optional hollow core: a separate single-sided rot surface wound toward the bore axis (TF3 materials are single-sided).
 const rot=make('rot'),rotWrap=[],hollowA=p.hollow&&p.mode==='log'&&p.hollowEnds!=='b',hollowB=p.hollow&&(p.mode==='stump'||p.hollowEnds!=='a'),mouthRings={};
 if(p.hollow){
  const boreSteps=[8,4,2][level],R=p.boreRoughness,wallMin=Math.max(0.015,rad*0.07),ph=[61,62,63].map(k=>random(k)*Math.PI*2),ecc=0.09*R*(0.4+0.6*random(64)),eccA=random(65)*Math.PI*2;
  const coreR=(t,a)=>rad*(1-p.taper*t)*(1+0.025*Math.sin(a*3+phase)+0.015*Math.cos(a*5-phase));
  const mouthDist=t=>Math.min(hollowA?t*L:Infinity,hollowB?(1-t)*L:Infinity);
  const rIn=(t,a)=>{const s=t*L/Math.max(p.diameter,0.1),irr=1+R*(0.10*Math.sin(a*2+ph[0]+0.9*s)+0.07*Math.cos(a*3-ph[1]+1.7*s)+0.05*Math.sin(a*5+ph[2]-2.3*s))+ecc*Math.cos(a-eccA),flare=1+0.22*p.rotAmount*Math.exp(-mouthDist(t)/(0.8*rad));return Math.max(rad*0.05,Math.min(p.hollowAmount*coreR(t,a)*irr*flare,profile(t,a)*0.96-wallMin))};
  const jagAmp=Math.min(rad*0.5,L*0.12)*p.breakRoughness,inset=t=>Math.min(L*0.08,Math.max(0.02,rad*(1-p.hollowAmount)*(0.35+0.5*p.rotAmount),broken(t)?0.3*jagAmp+0.02:0))/L;
  const t0=hollowA?inset(0):1-p.hollowDepth,t1=hollowB?1-inset(1):p.hollowDepth,step=(t1-t0)/boreSteps,vmax=hollowA&&hollowB?L/2:Math.max(1e-6,(t1-t0)*L);
  // Punky mouths erode unevenly: the first bore ring sits a little deeper at some angles (never past the next ring).
  const jit=a=>0.4*Math.min(inset(0),inset(1),step)*p.rotAmount*(0.5+0.5*Math.sin(a*3+ph[1]));
  for(let j=0;j<=boreSteps;j++){const base=rot.vertices.length;for(let i=0;i<=n;i++){const a=i===n?0:i/n*Math.PI*2;let t=t0+step*j;if(j===0&&hollowA)t+=jit(a);if(j===boreSteps&&hollowB)t-=jit(a);rot.vertices.push(xyz(t,a,rIn(t,a)));rot.uvs.push([i/n,0.08+0.92*Math.min(1,mouthDist(t)/vmax)])}rotWrap.push([base,base+n])}
  for(let j=0;j<boreSteps;j++)for(let i=0;i<n;i++){const a=j*(n+1)+i,b=a+1,c=a+n+1,d=c+1;rot.faces.push([a,d,b],[a,c,d])}
  // Mouth rims: a rot bevel from the end face down to the bore; the matching end-grain annulus is added with the caps.
  for(const t of [0,1]){if(t===0?!hollowA:!hollowB)continue;const ring=t===0?0:boreSteps*(n+1),m=rot.vertices.length,rimR=[];
   for(let i=0;i<=n;i++){const a=i===n?0:i/n*Math.PI*2,outer=profile(t,a)*0.96,inner=rIn(t,a),r=inner+(outer-inner)*(0.2+0.3*p.rotAmount);rimR.push(r);rot.vertices.push(xyz(t,a,r));rot.uvs.push([i/n,0])}
   rotWrap.push([m,m+n]);mouthRings[t]=rimR;
   for(let i=0;i<n;i++){if(t===0){const a=m+i,b=a+1,c=ring+i,d=c+1;rot.faces.push([a,d,b],[a,c,d])}else{const a=ring+i,b=a+1,c=m+i,d=c+1;rot.faces.push([a,d,b],[a,c,d])}}
  }
  // A blind bore ends in a slightly dished rotten bottom, facing back toward its open mouth.
  if(!(hollowA&&hollowB)){const blindT=hollowA?t1:t0,ring=hollowA?boreSteps*(n+1):0,ring0=rot.vertices.slice(ring,ring+n),mean=ring0.reduce((v,q)=>v.map((x,k)=>x+q[k]/n),[0,0,0]),dish=0.25*rad*p.hollowAmount*(hollowA?1:-1),axis=p.mode==='log'?0:2,c=rot.vertices.length;mean[axis]+=dish;rot.vertices.push(mean);rot.uvs.push([0.5,1]);
   for(let i=0;i<n;i++)rot.faces.push(hollowA?[c,ring+i+1,ring+i]:[c,ring+i,ring+i+1]);void blindT}
 }
 for(const t of [0,1]){
  if(p.hollow&&(t===0?hollowA:hollowB)){
   // Open end: bark sliver as before, then an end-grain annulus whose inner edge welds to the rot rim.
   const start=wood.vertices.length,rim=bark.vertices.length,rimR=mouthRings[t];
   for(let i=0;i<=n;i++){const a=i===n?0:i/n*Math.PI*2,r=profile(t,a);wood.vertices.push(xyz(t,a,r*0.96),xyz(t,a,rimR[i]));const k=rimR[i]/(r*0.96);wood.uvs.push([0.5+0.5*Math.cos(a),0.5+0.5*Math.sin(a)],[0.5+0.5*k*Math.cos(a),0.5+0.5*k*Math.sin(a)]);bark.vertices.push(xyz(t,a,r),xyz(t,a,r*0.96));bark.uvs.push([i/n,0],[i/n,0.05])}
   const outward=t===1;
   for(let i=0;i<n;i++){
    const O=start+i*2,M=O+1,fs=[[M,O,O+2],[M,O+2,M+2]];for(const f of fs)wood.faces.push(outward?f:[f[0],f[2],f[1]]);
    const a=rim+i*2,bs=[[a,a+2,a+3],[a,a+3,a+1]];for(const f of bs)bark.faces.push(outward?f:[f[0],f[2],f[1]]);
   }
   continue;
  }
  const start=wood.vertices.length;const center=xyz(t,0,0);const axis=p.mode==='log'?0:2;if(broken(t))center[axis]=(p.mode==='log'?(t-0.5)*L:t*L-p.sink)+(t===0?1:-1)*Math.min(rad*.1,L*.03);wood.vertices.push(center);wood.uvs.push([0.5,0.5]);
  const rim=bark.vertices.length;
  for(let i=0;i<=n;i++){const a=i===n?0:i/n*Math.PI*2,r=profile(t,a);wood.vertices.push(xyz(t,a,r*0.96));wood.uvs.push([0.5+0.5*Math.cos(a),0.5+0.5*Math.sin(a)]);bark.vertices.push(xyz(t,a,r),xyz(t,a,r*0.96));bark.uvs.push([i/n,0],[i/n,0.05])}
  const outward=t===1;
  for(let i=0;i<n;i++){
   const f=[start,start+1+i,start+2+i];wood.faces.push(outward?f:[f[0],f[2],f[1]]);
   const a=rim+i*2,fs=[[a,a+2,a+3],[a,a+3,a+1]];for(const f of fs)bark.faces.push(outward?f:[f[0],f[2],f[1]]);
  }
 }

 // Short closed branch remnants, with deliberately buried root caps. Same seeded anchors at every LOD.
 const wrapPairs=[];
 const add=(a,b)=>a.map((v,k)=>v+b[k]),mul=(v,n)=>v.map(x=>x*n),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],unit=v=>mul(v,1/(Math.hypot(...v)||1));
 for(let b=0;b<p.branchCount;b++){
  const t=snag?0.35+0.45*(b+0.5)/p.branchCount:0.16+0.68*(b+0.5)/p.branchCount,a=p.mode==='log'?Math.PI*(0.12+0.76*random(b+21)):Math.PI*2*random(b+21),surface=xyz(t,a,profile(t,a));
  const normal=p.mode==='log'?[0,Math.cos(a),Math.sin(a)]:[Math.cos(a),Math.sin(a),0],tangent=p.mode==='log'?[0,-Math.sin(a),Math.cos(a)]:[-Math.sin(a),Math.cos(a),0];
  const axis=unit(add(normal,[p.mode==='log'?0.15:0,0,0.25])),u=unit(add(tangent,mul(axis,-tangent.reduce((v,x,k)=>v+x*axis[k],0)))),v=cross(axis,u),r=Math.min(rad*(0.12+random(b+30)*0.13),L*0.18),length=Math.min(p.diameter*p.branchLength*(0.65+random(b+40)*0.6),L*0.65);
  const sides=[12,8,6][level],rings=[3,2,1][level],base=bark.vertices.length,bury=p.hollow?Math.min(r*0.8,Math.max(0.005,(1-p.hollowAmount)*rad*0.35)):r*0.8; // hollow walls: keep buried stub roots out of the bore
  for(let j=0;j<=rings;j++){
   const q=j/rings,center=add(surface,mul(axis,q*length-r*0.8+(1-q)*(r*0.8-bury))),radius=r*(1.32-0.5*q);
   for(let i=0;i<=sides;i++){const theta=i===sides?0:i/sides*Math.PI*2,rough=q===1?Math.min(r*(0.18+0.3*p.breakRoughness),length*0.18)*(Math.sin(theta*3+b+phase)+0.35*Math.cos(theta*5-phase)):0;bark.vertices.push(add(add(center,mul(axis,rough)),add(mul(u,Math.cos(theta)*radius),mul(v,Math.sin(theta)*radius))));bark.uvs.push([i/sides,0.06+q*0.9])}
   wrapPairs.push([base+j*(sides+1),base+j*(sides+1)+sides]);
  }
  for(let j=0;j<rings;j++)for(let i=0;i<sides;i++){const a=base+j*(sides+1)+i,c=a+sides+1;bark.faces.push([a,a+1,c+1],[a,c+1,c])}
  const root=bark.vertices.length;bark.vertices.push(add(surface,mul(axis,-bury)));bark.uvs.push([0.5,0.5]);for(let i=0;i<sides;i++)bark.faces.push([root,base+i+1,base+i]);
  const start=wood.vertices.length,tip=base+rings*(sides+1);wood.vertices.push(add(surface,mul(axis,length-r*.8-r*.12)));wood.uvs.push([.5,.5]);
  for(let i=0;i<=sides;i++){const theta=i===sides?0:i/sides*Math.PI*2;wood.vertices.push(bark.vertices[tip+i].slice());wood.uvs.push([.5+.5*Math.cos(theta),.5+.5*Math.sin(theta)])}
  for(let i=0;i<sides;i++)wood.faces.push([start,start+i+1,start+i+2]);
 }
 // Coarser root lobes must not shrink the footprint or change ground placement.
 if(level>0){const reference=deadwoodMesh(p,0).meshes.flatMap(m=>m.vertices),points=[...bark.vertices,...wood.vertices,...rot.vertices];for(let k=0;k<3;k++){const lo=Math.min(...points.map(v=>v[k])),hi=Math.max(...points.map(v=>v[k])),rlo=Math.min(...reference.map(v=>v[k])),rhi=Math.max(...reference.map(v=>v[k]));if(hi>lo)for(const v of points)v[k]=rlo+(v[k]-lo)*(rhi-rlo)/(hi-lo)}}
 // Preserve a smooth bark wrap without smoothing its flat saw-cut rim into the trunk.
 for(const m of p.hollow?[bark,wood,rot]:[bark,wood]){
  const sums=m.vertices.map(()=>[0,0,0]);
  for(const f of m.faces){const [a,b,c]=f.map(i=>m.vertices[i]),u=b.map((x,k)=>x-a[k]),v=c.map((x,k)=>x-a[k]),q=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];for(const i of f)for(let k=0;k<3;k++)sums[i][k]+=q[k]}
  if(m===bark)for(const [a,b] of wrapPairs){const q=sums[a].map((x,k)=>x+sums[b][k]);sums[a]=q;sums[b]=q.slice()}
  if(m===rot)for(const [a,b] of rotWrap){const q=sums[a].map((x,k)=>x+sums[b][k]);sums[a]=q;sums[b]=q.slice()}
  if(m===bark)for(let j=0;j<=steps;j++){const a=j*(n+1),b=a+n,q=sums[a].map((x,k)=>x+sums[b][k]);sums[a]=q;sums[b]=q.slice()}
  m.normals=sums.map(q=>{const length=Math.hypot(...q)||1;return q.map(x=>x/length)})
 }
 const result={params:p,meshes:p.hollow?[bark,wood,rot]:[bark,wood],triangles:bark.faces.length+wood.faces.length+rot.faces.length};
 // Internal only (Conifer / Broadleaf trunks): LOD0 surface functions used to root limbs. Never set for Pole/logs/stumps.
 if(p._expose)Object.assign(result,{surfaceAt:(t,a)=>xyz(t,a,profile(t,a)),axisAt:t=>xyz(t,0,0),radiusAt:(t,a)=>profile(t,a)});
 return result;
}

// ---------------------------------------------------------------------------------------------------------------
// 0.1.83 Conifer / Broadleaf snags: the legacy snag trunk (exact same code path, with internal twist / spike-top hooks)
// plus seeded, LOD-independent limbs. Every limb is a closed, outward-wound bark tube rooted INSIDE its parent, with a
// pointed (knotted) tip or a snapped tip capped in end grain. LOD1 drops small branches, LOD2 keeps trunk + major limbs.
export function snagTrunkLength(raw){const p=normalizeDeadwood(raw);if(p.mode!=='snag')return p.mode==='log'?p.length:p.height;if(p.snagType==='broadleaf'){const x=Math.sin(p.seed*0.00037+101*12.9898)*43758.5453;return p.snagHeight*(0.32+0.22*(x-Math.floor(x)))}return p.snagType==='conifer'&&p.topType==='candelabra'?p.snagHeight*0.86:p.snagHeight}
const LIMB_LOD={major:{sides:[10,7,5],segs:[6,4,2]},spar:{sides:[6,5,4],segs:[4,2,1]},minor:{sides:[6,4,0],segs:[3,1,0]},small:{sides:[5,0,0],segs:[2,0,0]}};
function snagTreeMesh(p,level){
 if(p.snagType==='broadleaf')return snagBroadleafMesh(p,level);// 0.1.85: own generator (below); this function is now Conifer only
 const H=p.snagHeight,conifer=p.snagType==='conifer',random=i=>{const x=Math.sin(p.seed*0.00037+i*12.9898)*43758.5453;return x-Math.floor(x)},phase=(p.seed*0.61803398875)%(Math.PI*2);
 const trunkL=snagTrunkLength(p),candelabra=conifer&&p.topType==='candelabra';
 const tp={...p,snagType:'pole',_trunk:true,_trunkL:trunkL,_twistSnag:true,_spikeTop:conifer&&p.topType==='spike',branchCount:0,endB:conifer?(p.topType==='spike'?'sawn':'broken'):(p.brokenCrown?'broken':'sawn')};
 const t0=deadwoodMesh({...tp,_expose:true},0),tl=level===0?t0:deadwoodMesh(tp,level);
 const copy=m=>({material:m.material,vertices:m.vertices.map(v=>v.slice()),uvs:m.uvs.map(v=>v.slice()),faces:m.faces.map(f=>f.slice()),normals:m.normals.map(v=>v.slice())});
 const bark=copy(tl.meshes[0]),wood=copy(tl.meshes[1]),trunkBark=bark.vertices.length,trunkWood=wood.vertices.length;
 const add=(a,b)=>a.map((v,k)=>v+b[k]),mul=(v,s)=>v.map(x=>x*s),sub=(a,b)=>a.map((v,k)=>v-b[k]),dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2],cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],unit=v=>mul(v,1/(Math.hypot(...v)||1));
 const dirOf=(az,el)=>[Math.cos(el)*Math.cos(az),Math.cos(el)*Math.sin(az),Math.sin(el)];
 const rTrunk=(t,a)=>t0.radiusAt(Math.min(1,Math.max(0,t)),a);
 // A limb: start S (inside its parent), straight through the parent for `inside` metres, then a bending, crooked path.
 const limbs=[];
 const makeLimb=o=>{const N=32,Ltot=o.inside+o.len,pts=[o.S.slice()],k=limbs.length;let P=o.S.slice(),az=o.az,el=o.el;
  for(let i=1;i<=N;i++){const s=i/N,d=s*Ltot,q=Math.max(0,(d-o.inside)/Math.max(1e-6,o.len));const e=o.el-o.droop*Math.pow(q,1.3)+o.rise*Math.pow(q,0.8)+o.crook*0.25*Math.sin(q*Math.PI*2.2+o.ph),a=o.az+o.crook*0.55*Math.sin(q*Math.PI*1.7+o.ph*1.3);P=add(P,mul(dirOf(a,Math.max(-1.45,Math.min(1.5,e))),Ltot/N));pts.push(P.slice());az=a;el=e}
  return {...o,id:k,Ltot,pts,bf:o.inside/Ltot}};
 const at=(l,s)=>{const x=Math.min(1,Math.max(0,s))*(l.pts.length-1),i=Math.min(l.pts.length-2,Math.floor(x)),f=x-i;return add(l.pts[i],mul(sub(l.pts[i+1],l.pts[i]),f))};
 const radiusOf=(l,s)=>{const q=Math.max(0,(s-l.bf)/(1-l.bf)),knot=1+p.knotStrength*0.28*Math.exp(-Math.pow((q-0.35-0.3*((l.id*0.618)%1))/0.07,2));return l.r0*(1-(1-l.tipRatio)*q)*knot};
 const minZ=l=>Math.min(...l.pts.map(q=>q[2]));
 const settle=o=>{let l=makeLimb(o);for(let k=0;k<8&&minZ(l)<Math.max(0.12,0.3*o.S[2]);k++){o={...o,droop:o.droop*0.7,len:o.len*0.88};l=makeLimb(o)}return l};
 if(conifer){
  const dens=p.branchDensity,top=p.topType==='spike'?0.95:0.92,start=0.12+0.12*random(201),zSpan=(top-start)*trunkL;
  let spacing=(1.15-0.7*dens)*Math.pow(Math.max(2,H)/20,0.3),whorls=Math.max(2,Math.round(zSpan/spacing));const per=k=>3+Math.floor(random(300+k)*3);
  let total=0;for(let w=0;w<whorls;w++)total+=per(w);while(total>90&&whorls>2){whorls--;total-=per(whorls)}
  const maxLen=Math.min(H*0.24,7)*(0.35+0.85*p.branchLength);
  for(let w=0;w<whorls;w++){const tw=start+(top-start)*(w+0.5*random(400+w)*0.6)/whorls,u=(tw-start)/(top-start),cnt=per(w),base=w*2.39996+phase+p.twist*tw*trunkL*0.35;
   for(let c=0;c<cnt;c++){const key=1000+w*8+c,R=rand=>random(key*7+rand);if(u>0.82&&R(1)<(u-0.82)/0.18*0.85)continue;
    const a=base+c*Math.PI*2/cnt+(R(2)-0.5)*0.6,rt=rTrunk(tw,a),axis=t0.axisAt(tw);let len=Math.max(0.08+0.12*R(3),maxLen*Math.pow(1-u,0.9)*(0.7+0.55*R(4)));
    const broken=R(5)<p.brokenFraction*(0.6+0.8*(1-u));if(broken)len*=0.35+0.4*R(6);
    const r0=Math.min(rt*0.3,0.025+len*0.03)*(0.8+0.4*R(7)),S=add(axis,mul([Math.cos(a),Math.sin(a),0],rt*0.45));
    limbs.push(settle({kind:'spar',parent:-1,S,az:a,el:(5+30*u+(R(8)-0.5)*14)*Math.PI/180,droop:(48-40*u)*(0.6+0.8*R(9))*Math.PI/180,rise:0,crook:p.crookedness*0.5,ph:R(10)*6.283,inside:rt*0.55,len,r0,tipRatio:broken?0.55:0.2,tip:broken?'broken':'point'}))}}
  if(candelabra){const cnt=2+Math.floor(random(501)*2);for(let c=0;c<cnt;c++){const tw=0.74+0.12*random(510+c),a=phase+c*Math.PI*2/cnt+(random(520+c)-0.5)*0.5,rt=rTrunk(tw,a),axis=t0.axisAt(tw),S=add(axis,mul([Math.cos(a),Math.sin(a),0],rt*0.3)),reach=H*(0.93+0.06*random(530+c))-S[2];
   limbs.push(makeLimb({kind:'major',parent:-1,S,az:a,el:0.55,droop:0,rise:0.95,crook:p.crookedness*0.3,ph:random(540+c)*6.283,inside:rt*0.7,len:Math.max(0.5,reach*1.12),r0:rt*0.55,tipRatio:0.35,tip:random(550+c)<0.5+p.brokenFraction*0.5?'broken':'point'}))}}
 }
 // Class per limb: majors (and whatever defines the outer bounds) survive to LOD2; LOD1 drops the small half.
 const tipOf=l=>l.pts[l.pts.length-1],ext=[];for(const [k,sg] of [[0,1],[0,-1],[1,1],[1,-1],[2,1]]){let best=null,v=-Infinity;for(const l of limbs){const x=sg*tipOf(l)[k];if(x>v){v=x;best=l}}if(best)ext.push(best.id)}
 const sized=limbs.filter(l=>l.kind==='spar'||l.kind==='minor').sort((a,b)=>b.len*b.r0-a.len*a.r0),majorIds=new Set([...limbs.filter(l=>l.kind==='major').map(l=>l.id),...sized.slice(0,conifer?14:0).map(l=>l.id),...ext]);
 const lens=sized.map(l=>l.len).sort((a,b)=>a-b),median=lens.length?lens[Math.floor(lens.length*0.45)]:0;
 for(const l of limbs){l.cls=majorIds.has(l.id)?(l.kind==='major'?'major':'spar'):l.kind==='small'||l.len<median?'small':'minor'}
 // A limb whose parent is dropped at this LOD is dropped too.
 const kept=l=>LIMB_LOD[l.cls].sides[level]>0&&(l.parent<0||kept(limbs[l.parent]));
 const wrap=[],info=[],sampled=new Map();
 // A child follows its parent's sampled (LOD) centreline, so coarse parents never leave a child root outside them.
 const shiftOf=l=>{if(l.parent<0)return [0,0,0];const ps=sampled.get(l.parent),x=l.attachS;let j=0;while(j<ps.ss.length-2&&ps.ss[j+1]<x)j++;const f=Math.max(0,Math.min(1,(x-ps.ss[j])/((ps.ss[j+1]-ps.ss[j])||1))),Q=ps.P[j].map((v,k)=>v+(ps.P[j+1][k]-v)*f);return sub(Q,l.S)};
 for(const l of limbs){if(!kept(l))continue;const sides=LIMB_LOD[l.cls].sides[level],segs=LIMB_LOD[l.cls].segs[level],ss=l.bf>0?[0,l.bf]:[0];for(let j=1;j<=segs;j++)ss.push(l.bf+(1-l.bf)*j/segs);
  const dl=shiftOf(l),P=ss.map(s=>add(at(l,s),dl));sampled.set(l.id,{ss,P});const Tn=ss.map((s,j)=>unit(sub(at(l,Math.min(1,s+0.02)),at(l,Math.max(0,s-0.02))))),U=[];let u0=unit(cross(Tn[0],Math.abs(Tn[0][2])<0.9?[0,0,1]:[1,0,0]));
  for(let j=0;j<ss.length;j++){if(j>0){const t=Tn[j];u0=unit(sub(u0,mul(t,dot(u0,t))))}U.push(u0)}
  const base=bark.vertices.length,rough=l.tip==='broken'?radiusOf(l,1)*(0.35+0.6*p.breakRoughness):0;
  for(let j=0;j<ss.length;j++){const r=radiusOf(l,ss[j]),V=cross(Tn[j],U[j]);for(let i=0;i<=sides;i++){const th=i===sides?0:i/sides*Math.PI*2,jag=j===ss.length-1&&rough?rough*0.6*(Math.sin(th*3+l.id+phase)+0.35*Math.cos(th*5-phase)):0;bark.vertices.push(add(add(P[j],mul(Tn[j],jag)),add(mul(U[j],Math.cos(th)*r),mul(V,Math.sin(th)*r))));bark.uvs.push([i/sides,Math.min(0.96,0.06+0.9*ss[j]*l.Ltot/Math.max(trunkL,0.5))])}wrap.push([base+j*(sides+1),base+j*(sides+1)+sides])}
  for(let j=0;j<ss.length-1;j++)for(let i=0;i<sides;i++){const a=base+j*(sides+1)+i,c=a+sides+1;bark.faces.push([a,a+1,c+1],[a,c+1,c])}
  const root=bark.vertices.length;bark.vertices.push(P[0].slice());void dl;bark.uvs.push([0.5,0.06]);for(let i=0;i<sides;i++)bark.faces.push([root,base+i+1,base+i]);
  const tipRing=base+(ss.length-1)*(sides+1),Tt=Tn[ss.length-1];
  if(l.tip==='broken'){const start=wood.vertices.length;wood.vertices.push(add(P[ss.length-1],mul(Tt,-radiusOf(l,1)*0.12)));wood.uvs.push([0.5,0.5]);for(let i=0;i<=sides;i++){const th=i===sides?0:i/sides*Math.PI*2;wood.vertices.push(bark.vertices[tipRing+i].slice());wood.uvs.push([0.5+0.5*Math.cos(th),0.5+0.5*Math.sin(th)])}for(let i=0;i<sides;i++)wood.faces.push([start,start+i+1,start+i+2])}
  else{const apex=bark.vertices.length;bark.vertices.push(add(P[ss.length-1],mul(Tt,radiusOf(l,1)*2.2)));bark.uvs.push([0.5,0.96]);for(let i=0;i<sides;i++)bark.faces.push([apex,tipRing+i,tipRing+i+1])}
  info.push({id:l.id,parent:l.parent,kind:l.kind,cls:l.cls,tip:l.tip,sides,rings:ss.length,ringStart:base,root,start:l.S.map(x=>+x.toFixed(6)),length:+l.len.toFixed(4),baseRadius:+l.r0.toFixed(4)})}
 // Keep LOD bounds identical to LOD0 (tiny stretch only: the bounds-defining limbs exist at every LOD).
 if(level>0){const ref=snagTreeMesh(p,0).meshes.flatMap(m=>m.vertices),pts=[...bark.vertices,...wood.vertices];for(let k=0;k<3;k++){const lo=Math.min(...pts.map(v=>v[k])),hi=Math.max(...pts.map(v=>v[k])),rlo=Math.min(...ref.map(v=>v[k])),rhi=Math.max(...ref.map(v=>v[k]));if(hi>lo)for(const v of pts)v[k]=rlo+(v[k]-lo)*(rhi-rlo)/(hi-lo)}}
 // Limb normals (trunk normals are kept exactly as the trunk generator produced them).
 for(const [m,from] of [[bark,trunkBark],[wood,trunkWood]]){const sums=m.vertices.map(()=>[0,0,0]);for(const f of m.faces){if(f[0]<from)continue;const [a,b,c]=f.map(i=>m.vertices[i]),q=cross(sub(b,a),sub(c,a));for(const i of f)for(let k=0;k<3;k++)sums[i][k]+=q[k]}
  if(m===bark)for(const [a,b] of wrap){const q=add(sums[a],sums[b]);sums[a]=q;sums[b]=q.slice()}
  for(let i=from;i<m.vertices.length;i++){const q=sums[i],len=Math.hypot(...q)||1;m.normals[i]=q.map(x=>x/len)}}
 return {params:p,meshes:[bark,wood],triangles:bark.faces.length+wood.faces.length,limbs:info,trunk:{barkVertices:trunkBark,woodVertices:trunkWood,length:trunkL}};
}

// ---------------------------------------------------------------------------------------------------------------
// 0.1.85 Broadleaf snag rework (Darcy: "a pole with branches glued to it"). A dead broadleaf: a gently tapered, leaning,
// crooked trunk with a swollen crotch that ends in a fork (bark dome buried inside the fork limbs, no cut cap) or, opt-in,
// a stubby broken leader. 2-5 main limbs split from the trunk at staggered heights (base radius 0.6-0.8 x trunk radius),
// each with a swollen collar where it leaves its parent, tapering continuously, curving out and up, forking again into
// fewer-but-thicker secondaries and short tertiaries, with broken (end-grain) or pointed tips. Every piece is a closed,
// outward-wound bark shell (single-sided safe) rooted inside its parent. Seeded and LOD-independent; LOD1 drops tertiaries
// and stubs, LOD2 keeps the trunk, main limbs and bounds-defining secondaries. Conifer and Pole never reach this code.
const BL_LOD={trunk:{sides:[28,14,8],rings:[11,6,3],dome:[3,2,1]},major:{sides:[10,7,5],segs:[7,4,2],collar:[3,1,0]},spar:{sides:[7,5,4],segs:[4,2,1],collar:[2,1,0]},minor:{sides:[7,5,0],segs:[4,2,0],collar:[2,1,0]},small:{sides:[5,0,0],segs:[2,0,0],collar:[1,0,0]}};
function snagBroadleafMesh(p,level){
 const H=p.snagHeight,rad=p.diameter/2,random=i=>{const x=Math.sin(p.seed*0.00037+i*12.9898)*43758.5453;return x-Math.floor(x)},phase=(p.seed*0.61803398875)%(Math.PI*2);
 const add=(a,b)=>a.map((v,k)=>v+b[k]),mul=(v,s)=>v.map(x=>x*s),sub=(a,b)=>a.map((v,k)=>v-b[k]),dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2],cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],unit=v=>mul(v,1/(Math.hypot(...v)||1));
 const leader=p.broadleafTop==='leader',forkL=snagTrunkLength(p);
 const stub=leader?Math.min(0.22*H,Math.max(0.6,2.2*rad+0.07*H*random(1201))):0,Ltr=forkL+stub,tf=forkL/Ltr;
 // ---- trunk: centreline, radius ----
 const zone=Math.min(0.4,1.6*p.diameter/Ltr),tw=t=>p.twist*t*Ltr/Math.max(p.diameter,0.1)*0.6;
 const e1=[Math.cos(phase+1.3),Math.sin(phase+1.3),0],e2=[Math.cos(phase+2.9),Math.sin(phase+2.9),0],ph1=random(1210)*6.283,ph2=random(1211)*6.283;
 const knots=Array.from({length:4},(_,i)=>({t:0.18+0.6*random(1220+i),a:random(1230+i)*Math.PI*2}));
 const axisAt=t=>{const bow=rad*(0.22+1.1*p.crookedness)*Math.sin(Math.PI*Math.min(1,t)*0.9+ph1*0.1),wig=rad*0.7*p.crookedness*Math.sin(Math.PI*2.6*t+ph2);let q=add(mul(e1,bow*(t>0?1:0)*Math.min(1,t*4)),mul(e2,wig*Math.min(1,t*4)));const z=t*Ltr-p.sink-p.hillInsurance*Math.pow(Math.max(0,1-t),5);const k=Math.tan(p.lean*Math.PI/180)*(z+p.sink);return [q[0]+k*Math.cos(phase),q[1]+k*Math.sin(phase),z]};
 const swell=t=>leader?1+0.10*Math.exp(-Math.pow((t-tf)/0.07,2)):1+0.08*Math.pow(Math.min(1,Math.max(0,(t-0.78)/0.22)),2);
 const rMean=t=>rad*(1-p.taper*Math.min(1,t))*swell(t);
 const profile=(t,a)=>{const b=a+tw(t),waves=1+0.03*Math.sin(b*3+phase)+0.018*Math.cos(b*5-phase)+p.twist*0.035*Math.sin(b*6+phase),flare=p.rootFlare*Math.pow(Math.max(0,1-t/zone),3)*(0.5+0.5*Math.pow(Math.cos(a*5+phase),2)),bumps=knots.reduce((v,k)=>v+Math.exp(-Math.pow((t-k.t)/0.06,2)-Math.pow(Math.atan2(Math.sin(a-k.a),Math.cos(a-k.a))/0.4,2)),0)*p.knotStrength*0.22;return rad*((1-p.taper*Math.min(1,t))*swell(t)*waves+flare+bumps)};
 const trunkPt=(t,a,r)=>{const c=axisAt(t);return [c[0]+r*Math.cos(a),c[1]+r*Math.sin(a),c[2]]};
 const trunkSurfR=(z,a)=>{// trunk (with fork dome) radius at height z, for finding where a limb leaves the trunk
  const t=(z+p.sink)/Ltr;if(t<=1)return profile(Math.max(0,t),a);if(leader)return 0;const r1=rMean(1),h=(z-axisAt(1)[2])/r1;return h>=0.82?0:profile(1,a)*Math.sqrt(Math.max(0,1-Math.pow(h/0.82,2)))};
 // ---- limbs ----
 const limbs=[];const N=36;
 const dirOf=(az,el)=>[Math.cos(el)*Math.cos(az),Math.cos(el)*Math.sin(az),Math.sin(el)];
 const makePath=o=>{const pts=[o.S.slice()];let P=o.S.slice();const Lt=o.inside+o.len;
  for(let i=1;i<=N;i++){const d=i/N*Lt,q=Math.max(0,(d-o.inside)/Math.max(1e-6,o.len));const e=o.elEnd+(o.el0-o.elEnd)*Math.exp(-q/o.bendQ)+o.rise*q*q-o.droop*Math.pow(q,1.6)+o.crook*0.22*Math.sin(q*Math.PI*2.4+o.ph),az=o.az+o.crook*0.45*Math.sin(q*Math.PI*1.8+o.ph*1.3)+o.curl*q;
   P=add(P,mul(dirOf(az,Math.max(-1.2,Math.min(1.52,d<o.inside?o.el0:e))),Lt/N));pts.push(P.slice())}
  return {...o,Ltot:Lt,pts}};
 const at=(l,s)=>{const x=Math.min(1,Math.max(0,s))*(l.pts.length-1),i=Math.min(l.pts.length-2,Math.floor(x)),f=x-i;return add(l.pts[i],mul(sub(l.pts[i+1],l.pts[i]),f))};
 const tanAt=(l,s)=>unit(sub(at(l,Math.min(1,s+0.02)),at(l,Math.max(0,s-0.02))));
 // Where the centreline leaves the parent surface (fraction of Ltot); the collar swells from there.
 const exitOf=(l,parentR)=>{for(let i=0;i<=N;i++){const s=i/N;if(parentR(at(l,s))<=0)return Math.max(s,1/N)}return 0.5};
 const finish=(o,parentR)=>{let l=makePath(o);for(let k=0;k<3&&o.targetZ!==undefined;k++){const tip=l.pts[N][2],gain=tip-o.S[2];if(gain<0.05)break;const want=o.targetZ-o.S[2];o={...o,len:Math.min(o.maxLen??Infinity,Math.max(0.25,o.len*Math.min(1.6,Math.max(0.5,want/gain))))};l=makePath(o)}
  for(let k=0;k<8&&Math.min(...l.pts.map(q=>q[2]))<Math.max(0.15,0.25*o.S[2]);k++){o={...o,droop:o.droop*0.6,elEnd:o.elEnd+0.12,len:o.len*0.9};l=makePath(o)}
  l.bf=exitOf(l,parentR);return l};
 const radiusOf=(l,s)=>{const d=s*l.Ltot,de=l.bf*l.Ltot,K=l.collar,rc=l.r0*(1+K);
  if(d<de)return Math.min(rc,l.rootR+(rc-l.rootR)*Math.min(1,d/Math.max(1e-6,de)));
  const q=Math.min(1,(d-de)/Math.max(1e-6,l.Ltot-de)),knot=1+p.knotStrength*0.22*Math.exp(-Math.pow((q-0.3-0.35*((l.id*0.618)%1))/0.06,2));
  return l.r0*(1-(1-l.tipRatio)*Math.pow(q,0.85))*(1+K*Math.exp(-(d-de)/(1.6*l.r0)))*knot};
 // Point-in-parent tests (signed: >0 inside), used to find exits.
 const inTrunk=P=>{const t=(P[2]+p.sink)/Ltr;if(t<0)return 1;const c=axisAt(Math.min(1,t)),a=Math.atan2(P[1]-c[1],P[0]-c[0]),r=trunkSurfR(P[2],a);return r-Math.hypot(P[0]-c[0],P[1]-c[1])};
 const inLimb=l=>P=>{let best=-Infinity;for(let i=0;i<N;i++){const A=l.pts[i],B=l.pts[i+1],AB=sub(B,A),t=Math.max(0,Math.min(1,dot(sub(P,A),AB)/(dot(AB,AB)||1))),Q=add(A,mul(AB,t)),s=(i+t)/N;best=Math.max(best,radiusOf(l,s)-Math.hypot(...sub(P,Q)))}return best};
 const cnt=p.limbCount;
 for(let c=0;c<cnt;c++){const R=k=>random(1300+c*17+k),fork=c<2;
  const tFk=leader?tf-0.02:1-Math.min(0.4,2.0*rMean(1)/Ltr),tAtt=fork?tFk:Math.min(tf,tFk)*(1-(0.17+0.07*R(1))*(c-1)),tC=Math.max(0.3,Math.min(1,tAtt));
  const az=c===0?phase+(R(2)-0.5)*0.4:c===1?phase+Math.PI+(R(2)-0.5)*0.6:phase+c*2.39996+p.twist*tC*Ltr*0.25+(R(2)-0.5)*0.5;
  const rt=rMean(tC)/swell(tC),tS=c===1?tC-0.45*rt/Ltr:tC,rLoc=rMean(tS)*0.95,S=axisAt(tS);// rooted on the trunk axis: the limb grows out of the trunk, no sleeve
  const r0=(fork?0.66+0.1*R(3):Math.max(0.6,0.7-0.04*(c-2))*(0.95+0.1*R(3)))*rt;
  const el0=(fork?(leader?58:64)+8*R(4):52+12*R(4))*Math.PI/180,elEnd=(fork?38+16*R(5):32+16*R(5))*Math.PI/180;
  let tip=R(6)<0.15+0.75*p.brokenFraction?'broken':'point';const zTop=fork?H*(0.9+0.1*R(7)):Math.min(H*(0.74+0.14*R(7)),S[2]+0.7*(H-S[2]));let targetZ=zTop;
  if(tip==='broken')targetZ=S[2]+(zTop-S[2])*(0.6+0.25*R(8));if(p.brokenCrown){tip='broken';targetZ=S[2]+(zTop-S[2])*(0.45+0.25*R(9))}
  // Collar: the swelling is capped so the buried part (constant radius up to the exit) stays inside the trunk -> the limb
  // emerges from the bark as one continuous swollen tube (no shoulder or lip where it meets the trunk).
  const K=Math.max(0.08,Math.min(fork?0.24:0.34,(fork?0.9:0.88)*rLoc/r0-1)),rootR=r0*(1+K);
  limbs.push({...finish({kind:'major',parent:-1,S,az,el0,elEnd,bendQ:fork?0.28:0.2,rise:0.12,droop:fork?0.05:0.12+0.1*R(10),crook:0.25+0.8*p.crookedness,curl:(R(11)-0.5)*0.5,ph:R(12)*6.283,inside:0,len:Math.max(0.5,(targetZ-S[2])*1.25),targetZ,maxLen:Math.min(0.62*H,1.55*(H-S[2]))},inTrunk),id:limbs.length,r0,collar:K,rootR,tipRatio:tip==='broken'?0.42:0.16,tip,attachS:0,baseRatio:r0/rt,rootTrunkRatio:r0*(1+K)/rLoc})}
 // Secondaries: fewer, thicker; tertiaries: short. Each rooted on its parent's centreline.
 const child=(m,c,kind,key)=>{const R=k=>random(key*7+k),s=m.bf+(1-m.bf)*(kind==='minor'?0.28+0.5*(c+0.3+0.5*R(1))/Math.max(1,m.nKids):0.35+0.45*R(1));const P=at(m,s),Tn=tanAt(m,s);
  const up=unit(sub([0,0,1],mul(Tn,Tn[2]))),side=cross(Tn,up),psi=(c%2?1:-1)*(0.7+0.9*R(2))+(R(3)-0.5)*0.4,perp=unit(add(mul(up,Math.cos(psi)),mul(side,Math.sin(psi)))),beta=(kind==='minor'?34+24*R(4):38+22*R(4))*Math.PI/180;
  const d=unit(add(mul(Tn,Math.cos(beta)),mul(perp,Math.sin(beta)))),az=Math.atan2(d[1],d[0]),el=Math.asin(Math.max(-1,Math.min(1,d[2])));
  const pr=radiusOf(m,s),r0=pr*(kind==='minor'?0.48+0.14*R(5):0.45+0.12*R(5)),rem=(1-s)*m.Ltot;let len=Math.max(0.15,rem*(kind==='minor'?0.5+0.25*R(6):0.42+0.22*R(6))*(0.55+0.6*p.branchLength));
  const tip=R(7)<0.1+0.8*p.brokenFraction?'broken':'point';if(tip==='broken')len*=0.45+0.35*R(8);const K=0.3;
  const l=finish({kind,parent:m.id,attachS:s,S:P,az,el0:el,elEnd:Math.max(el-0.25,0.15+0.35*R(9)),bendQ:0.35,rise:0.15,droop:0.1+0.2*R(10),crook:0.2+0.6*p.crookedness,curl:(R(11)-0.5)*0.6,ph:R(12)*6.283,inside:0,len},inLimb(m));
  return {...l,id:limbs.length,r0,collar:K,rootR:Math.max(0.004,Math.min(r0*(1+K),pr*0.85)),tipRatio:tip==='broken'?0.45:0.18,tip,baseRatio:r0/pr}};
 const mains=limbs.slice();
 for(const m of mains){m.nKids=1+Math.round(p.branchDensity*2);for(let c=0;c<m.nKids;c++)limbs.push(child(m,c,'minor',1500+m.id*11+c))}
 const secs=limbs.filter(l=>l.kind==='minor');
 for(const s2 of secs){const k=Math.round(p.branchDensity*1.6);s2.nKids=k;for(let c=0;c<k;c++)limbs.push(child(s2,c,'small',1800+s2.id*7+c))}
 // Old branch stubs on the trunk (seeded by branch density, like 0.1.83).
 const nStub=Math.round(p.branchDensity*3);for(let c=0;c<nStub;c++){const R=k=>random(2100+c*7+k),t=0.25+0.5*R(1),a=R(2)*6.283,rt=rMean(t),S=axisAt(t),r0=Math.min(rt*0.24,0.04+0.05*R(3));
  limbs.push({...finish({kind:'small',parent:-1,S,az:a,el0:(R(4)-0.1)*0.6,elEnd:(R(4)-0.1)*0.6,bendQ:0.5,rise:0,droop:0.05,crook:0.1,curl:0,ph:R(5)*6.283,inside:0,len:rt+0.12+0.25*R(6)},inTrunk),id:limbs.length,r0,collar:0.35,rootR:Math.min(r0*1.35,rt*0.6),tipRatio:0.7,tip:'broken',attachS:0})}
 // Class per limb: main limbs (and the secondaries that define the outer bounds) survive to LOD2; LOD1 drops tertiaries/stubs.
 const tipOf=l=>l.pts[N],ext=new Set();for(const [k,sg] of [[0,1],[0,-1],[1,1],[1,-1],[2,1]]){let best=null,v=-Infinity;for(const l of limbs){if(l.kind!=='major'&&l.kind!=='minor')continue;const x=sg*tipOf(l)[k];if(x>v){v=x;best=l}}if(best)ext.add(best.id)}
 for(const l of limbs)l.cls=l.kind==='major'?'major':l.kind==='minor'?(ext.has(l.id)?'spar':'minor'):'small';
 const kept=l=>BL_LOD[l.cls].sides[level]>0&&(l.parent<0||kept(limbs[l.parent]));
 // ---- crotch envelope: the trunk swells around each main limb's buried root (spheres along the limb from its root
 // to where it leaves the trunk), so a limb 0.6-0.8x the trunk's radius never pokes through the trunk's front or back
 // and leaves a swollen, blended crotch instead of a sleeve. Exit detection above still uses the plain trunk.
 const envS=[];for(const l of limbs){if(l.kind!=='major')continue;for(let k=0;k<=8;k++){const s=l.bf*k/8,c=at(l,s);if(inTrunk(c)>0)envS.push([c,radiusOf(l,s)*1.05])}}
 const envR=(A,a,r)=>{if(!envS.length)return r;const u=[Math.cos(a),Math.sin(a)];let e=0;// A = ring centre (its z = the ring height)
  for(const [c,rs] of envS){const dz=c[2]-A[2],r2=rs*rs-dz*dz;if(r2<=0)continue;const w=[c[0]-A[0],c[1]-A[1]],b=w[0]*u[0]+w[1]*u[1],d=b*b-(w[0]*w[0]+w[1]*w[1])+r2;if(d<0)continue;e=Math.max(e,b+Math.sqrt(d))}
  if(e<=0)return r;const k=0.12*r;return (r+e+Math.sqrt((r-e)*(r-e)+k*k))/2};
 const profileM=(t,a)=>envR(axisAt(t),a,profile(t,a));
 // extra trunk rings through each main limb's junction (LOD0: half-way to the exit and at the exit; LOD1: half-way)
 const envT=[];for(const l of limbs){if(l.kind!=='major')continue;const t0=(l.S[2]+p.sink)/Ltr,t1=(at(l,l.bf)[2]+p.sink)/Ltr;if(level<2)envT.push((t0+t1)/2);if(level===0)envT.push(t1)}
 // Bark V runs at one density (metres) over trunk and limbs, U follows girth, so the bark looks the same everywhere.
 const make=material=>({material,vertices:[],uvs:[],faces:[]}),bark=make('bark'),wood=make('wood'),wrap=[];
 const T=[];for(let j=0;j<=BL_LOD.trunk.rings[level];j++)T.push(j/BL_LOD.trunk.rings[level]);for(let k=1;k<=[4,2,1][level];k++)T.push(zone*(1-Math.cos(k/([4,2,1][level]+1)*Math.PI/2)));T.push(zone);
 if(leader)T.push(tf,Math.min(0.995,tf+0.5*(1-tf)));else T.push(0.9,0.96);
 for(const t of envT)if(t>0.02&&t<0.995&&T.every(x=>Math.abs(x-t)>0.012))T.push(t);
 const Ts=[...new Set(T.map(t=>Math.round(t*1e9)/1e9))].filter(t=>t>=0&&t<=1).sort((a,b)=>a-b);
 const n=BL_LOD.trunk.sides[level],vk=0.9/Math.max(H*1.1,0.5);
 const jagAmp=Math.min(rad*0.5,Ltr*0.1)*p.breakRoughness;
 for(const t of Ts){const base=bark.vertices.length;for(let i=0;i<=n;i++){const a=i===n?0:i/n*Math.PI*2,top=leader&&t===1?jagAmp*(0.55+0.45*Math.sin(a*5+phase)+0.25*Math.cos(a*9-phase))-jagAmp*0.4:0;const q=trunkPt(t,a,profileM(t,a));q[2]+=top;bark.vertices.push(q);bark.uvs.push([i/n,Math.min(0.97,0.03+(t*Ltr)*vk)])}wrap.push([base,base+n])}
 for(let j=0;j<Ts.length-1;j++)for(let i=0;i<n;i++){const a=j*(n+1)+i,c=a+n+1;bark.faces.push([a,a+1,c+1],[a,c+1,c])}
 const ring=j=>j*(n+1),lastRing=Ts.length-1;
 // Base: buried bark fan (below the ground line).
 {const c=bark.vertices.length,q=axisAt(0);q[2]-=Math.min(rad*0.2,0.05);bark.vertices.push(q);bark.uvs.push([0.5,0.01]);for(let i=0;i<n;i++)bark.faces.push([c,ring(0)+i+1,ring(0)+i])}
 if(!leader){// Fork: a bark dome over the top ring, buried inside the fork limbs' collars (no cut cap anywhere).
  const r1=rMean(1),dz=[[0.3,0.55,0.72],[0.38,0.68],[0.55]][level],rf=[[0.82,0.55,0.25],[0.75,0.35],[0.5]][level],c1=axisAt(1);
  let prev=ring(lastRing);
  for(let k=0;k<dz.length;k++){const base=bark.vertices.length;for(let i=0;i<=n;i++){const a=i===n?0:i/n*Math.PI*2,q=trunkPt(1,a,envR([c1[0],c1[1],c1[2]+r1*dz[k]],a,profile(1,a)*rf[k]));q[2]+=r1*dz[k];bark.vertices.push(q);bark.uvs.push([i/n,Math.min(0.98,0.03+(Ltr+r1*dz[k])*vk)])}wrap.push([base,base+n]);for(let i=0;i<n;i++){const a=prev+i,c=base+i;bark.faces.push([a,a+1,c+1],[a,c+1,c])}prev=base}
  const ap=bark.vertices.length;bark.vertices.push([c1[0],c1[1],c1[2]+r1*0.82]);bark.uvs.push([0.5,Math.min(0.99,0.03+(Ltr+r1)*vk)]);for(let i=0;i<n;i++)bark.faces.push([ap,prev+i,prev+i+1]);
 }else{// Stubby broken leader: jagged top ring capped in end grain (shares the ring's exact positions -> closed shell).
  const start=wood.vertices.length,c1=axisAt(1);wood.vertices.push([c1[0],c1[1],c1[2]-Math.min(rad*0.1,0.04)]);wood.uvs.push([0.5,0.5]);
  for(let i=0;i<=n;i++){const th=i===n?0:i/n*Math.PI*2;wood.vertices.push(bark.vertices[ring(Ts.length-1)+i].slice());wood.uvs.push([0.5+0.48*Math.cos(th),0.5+0.48*Math.sin(th)])}
  for(let i=0;i<n;i++)wood.faces.push([start,start+i+1,start+i+2]);
 }
 const trunkBark=bark.vertices.length,trunkWood=wood.vertices.length,trunkRings=Ts.length;
 const info=[],sampled=new Map(),Rbase=Math.max(rMean(0.5),0.02),rootN=[];// rootN: radial normals for each limb's buried root ring
 const shiftOf=l=>{if(l.parent<0)return [0,0,0];const ps=sampled.get(l.parent),x=l.attachS;let j=0;while(j<ps.ss.length-2&&ps.ss[j+1]<x)j++;const f=Math.max(0,Math.min(1,(x-ps.ss[j])/((ps.ss[j+1]-ps.ss[j])||1))),Q=ps.P[j].map((v,k)=>v+(ps.P[j+1][k]-v)*f);return sub(Q,l.S)};
 for(const l of limbs){if(!kept(l))continue;const L=BL_LOD[l.cls],sides=L.sides[level],segs=L.segs[level],nc=L.collar[level];
  const ss=[0,l.bf];for(let k=1;k<=nc;k++){const x=l.bf+[0.6,1.5,3][k-1]*l.r0/l.Ltot;if(x<l.bf+(1-l.bf)*0.5)ss.push(x)}
  for(let j=1;j<=segs;j++)ss.push(l.bf+(1-l.bf)*j/segs);const S2=[...new Set(ss.map(x=>Math.round(x*1e9)/1e9))].sort((a,b)=>a-b);
  const dl=shiftOf(l),P=S2.map(s=>add(at(l,s),dl));sampled.set(l.id,{ss:S2,P});const Tn=S2.map(s=>tanAt(l,s)),U=[];let u0=unit(cross(Tn[0],Math.abs(Tn[0][2])<0.9?[0,0,1]:[1,0,0]));
  for(let j=0;j<S2.length;j++){if(j>0){const t=Tn[j];u0=unit(sub(u0,mul(t,dot(u0,t))))}U.push(u0)}
  const base=bark.vertices.length,rTip=radiusOf(l,1),rough=l.tip==='broken'?rTip*(0.35+0.6*p.breakRoughness):0,uw=Math.min(1,Math.max(0.15,l.r0*(1+l.collar)/Rbase)),u0f=random(2400+l.id)*(1-uw);
  for(let j=0;j<S2.length;j++){const r=radiusOf(l,S2[j]),V=cross(Tn[j],U[j]),vv=Math.min(0.98,0.04+S2[j]*l.Ltot*vk);for(let i=0;i<=sides;i++){const th=i===sides?0:i/sides*Math.PI*2,jag=j===S2.length-1&&rough?rough*0.6*(Math.sin(th*3+l.id+phase)+0.35*Math.cos(th*5-phase)):0;bark.vertices.push(add(add(P[j],mul(Tn[j],jag)),add(mul(U[j],Math.cos(th)*r),mul(V,Math.sin(th)*r))));bark.uvs.push([u0f+uw*i/sides,Math.max(0,vv)])}wrap.push([base+j*(sides+1),base+j*(sides+1)+sides])}
  for(let j=0;j<S2.length-1;j++)for(let i=0;i<sides;i++){const a=base+j*(sides+1)+i,c=a+sides+1;bark.faces.push([a,a+1,c+1],[a,c+1,c])}
  for(let i=0;i<=sides;i++){const th=i===sides?0:i/sides*Math.PI*2;rootN.push([base+i,add(mul(U[0],Math.cos(th)),mul(cross(Tn[0],U[0]),Math.sin(th)))])}
  const root=bark.vertices.length;bark.vertices.push(P[0].slice());bark.uvs.push([u0f+uw*0.5,0.03]);for(let i=0;i<sides;i++)bark.faces.push([root,base+i+1,base+i]);
  const tipRing=base+(S2.length-1)*(sides+1),Tt=Tn[S2.length-1];
  if(l.tip==='broken'){const start=wood.vertices.length;wood.vertices.push(add(P[S2.length-1],mul(Tt,-rTip*0.12)));wood.uvs.push([0.5,0.5]);for(let i=0;i<=sides;i++){const th=i===sides?0:i/sides*Math.PI*2;wood.vertices.push(bark.vertices[tipRing+i].slice());wood.uvs.push([0.5+0.48*Math.cos(th),0.5+0.48*Math.sin(th)])}for(let i=0;i<sides;i++)wood.faces.push([start,start+i+1,start+i+2])}
  else{const apex=bark.vertices.length;bark.vertices.push(add(P[S2.length-1],mul(Tt,rTip*2.2)));bark.uvs.push([u0f+uw*0.5,Math.min(0.99,bark.uvs[tipRing][1]+0.01)]);for(let i=0;i<sides;i++)bark.faces.push([apex,tipRing+i,tipRing+i+1])}
  info.push({id:l.id,parent:l.parent,kind:l.kind,cls:l.cls,tip:l.tip,sides,rings:S2.length,ringStart:base,root,start:l.S.map(x=>+x.toFixed(6)),length:+(l.Ltot*(1-l.bf)).toFixed(4),baseRadius:+l.r0.toFixed(4),exitAt:+l.bf.toFixed(4),collar:l.collar,baseRatio:l.baseRatio===undefined?null:+l.baseRatio.toFixed(4),collarRadius:+radiusOf(l,Math.min(1,l.bf+0.3*l.r0/l.Ltot)).toFixed(4),rootTrunkRatio:l.rootTrunkRatio===undefined?null:+l.rootTrunkRatio.toFixed(4)})}
 // LOD bounds identical to LOD0 (tiny stretch only: the bounds-defining limbs exist at every LOD).
 if(level>0){const ref=snagBroadleafMesh(p,0).meshes.flatMap(m=>m.vertices),pts=[...bark.vertices,...wood.vertices];for(let k=0;k<3;k++){const lo=Math.min(...pts.map(v=>v[k])),hi=Math.max(...pts.map(v=>v[k])),rlo=Math.min(...ref.map(v=>v[k])),rhi=Math.max(...ref.map(v=>v[k]));if(hi>lo)for(const v of pts)v[k]=rlo+(v[k]-lo)*(rhi-rlo)/(hi-lo)}}
 for(const m of [bark,wood]){const sums=m.vertices.map(()=>[0,0,0]);for(const f of m.faces){const [a,b,c]=f.map(i=>m.vertices[i]),q=cross(sub(b,a),sub(c,a));for(const i of f)for(let k=0;k<3;k++)sums[i][k]+=q[k]}
  if(m===bark)for(const [a,b] of wrap){const q=add(sums[a],sums[b]);sums[a]=q;sums[b]=q.slice()}
  m.normals=sums.map(q=>{const len=Math.hypot(...q)||1;return q.map(x=>x/len)})}
 // The root ring's averaged normal would mix in the buried root fan and shade the whole buried-to-exit stretch dark (a
 // visible 'sleeve'); the side faces there are a straight tube, so its true normal is radial.
 for(const [i,nv] of rootN)bark.normals[i]=unit(nv);
 return {params:p,meshes:[bark,wood],triangles:bark.faces.length+wood.faces.length,limbs:info,trunk:{barkVertices:trunkBark,woodVertices:trunkWood,length:forkL,top:Ltr,rings:trunkRings,sides:n,domeRings:leader?0:BL_LOD.trunk.dome[level],ringsAt:Ts.map(t=>+t.toFixed(6)),top_type:leader?'leader':'fork'}};
}
