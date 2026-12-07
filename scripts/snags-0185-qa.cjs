// 0.1.85 Broadleaf snag rework QA (derived from test-deadwood-snags-export.cjs): real CPU texture compositor -> real Blender
// preview+export packs (Broadleaf, 2 sizes x 2 seeds + a broken-leader variant) -> independent FBX reimport QA (closed, wound,
// no floating limbs, LOD bounds) + hero / LOD stills + crotch close-ups (scripts/snags_0185_closeup.py).
// Writes only inside .backups/deadwood_tests/snags-*; never touches mod or game folders.
const fs=require('fs'),path=require('path'),assert=require('assert/strict'),zlib=require('zlib'),esbuild=require('esbuild'),{execFileSync}=require('child_process');
const BLENDER=process.env.BLENDER_EXE||'C:/Program Files/Blender Foundation/Blender 5.2/blender.exe';let n=0;const ok=(v,m)=>{assert(v,m);n++};
class Canvas{constructor(){this.width=1024;this.height=1024;this.data=null}getContext(){const c=this;const ensure=()=>c.data??=new Uint8ClampedArray(c.width*c.height*4);return {drawImage(im,...v){ensure();let [x,y,w,h]=v.length===2?[...v,im.width,im.height]:v;for(let yy=Math.max(0,Math.floor(y));yy<Math.min(c.height,y+h);yy++)for(let xx=Math.max(0,Math.floor(x));xx<Math.min(c.width,x+w);xx++){const sx=Math.min(im.width-1,Math.max(0,Math.floor((xx-x)/w*im.width))),sy=Math.min(im.height-1,Math.max(0,Math.floor((yy-y)/h*im.height))),a=(sy*im.width+sx)*4,b=(yy*c.width+xx)*4;for(let k=0;k<4;k++)c.data[b+k]=im.data[a+k]}},getImageData(){ensure();return {data:new Uint8ClampedArray(c.data),width:c.width,height:c.height}},putImageData(im){c.data=new Uint8ClampedArray(im.data)}}}}
const crc=b=>{let c=0xffffffff;for(const v of b){c^=v;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0)}return (c^0xffffffff)>>>0};
const chunk=(name,data)=>{const tag=Buffer.from(name),len=Buffer.alloc(4),tail=Buffer.alloc(4);len.writeUInt32BE(data.length);tail.writeUInt32BE(crc(Buffer.concat([tag,data])));return Buffer.concat([len,tag,data,tail])};
Canvas.prototype.toDataURL=function(){const ih=Buffer.alloc(13);ih.writeUInt32BE(this.width,0);ih.writeUInt32BE(this.height,4);ih[8]=8;ih[9]=6;const rows=Buffer.alloc(this.height*(this.width*4+1));for(let y=0;y<this.height;y++)Buffer.from(this.data.buffer,y*this.width*4,this.width*4).copy(rows,y*(this.width*4+1)+1);return 'data:image/png;base64,'+Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',zlib.deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]).toString('base64')};
global.document={createElement:()=>new Canvas};global.ImageData=class{constructor(data,width,height){Object.assign(this,{data,width,height})}};global.window={rockStudio:{}};
const root=path.resolve('.backups/deadwood_tests'),run=fs.mkdtempSync(path.join(root,'snags0185-'));
const moss=new Uint8Array(64*64*4);for(let i=0;i<64*64;i++){const g=Math.sin(i*12.9898)*43758.5453,r=g-Math.floor(g);moss.set([40+30*r,85+60*r,30+20*r,255],i*4)}
global.__source={actualb:{data:new Uint8Array(fs.readFileSync(path.join(root,'actualb.rgba'))),width:1024,height:1024},actualw:{data:new Uint8Array(fs.readFileSync(path.join(root,'actualw.rgba'))),width:1024,height:1024},moss:{data:moss,width:64,height:64}};
const sets=Object.keys(global.__source).map(id=>({id,name:id,albPath:id}));
const handlers={};require('../electron/deadwood.cjs').register({handle:(k,f)=>handlers[k]=f});
(async()=>{
 await esbuild.build({entryPoints:['src/lib/deadwoodTextures.ts'],bundle:true,platform:'node',format:'cjs',outfile:path.join(run,'bundle.cjs'),plugins:[{name:'texture-fixture',setup(b){b.onResolve({filter:/loadPbrMaps$/},()=>({path:'fixture',namespace:'test'}));b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export async function loadTextureFile(api,path){return {image:global.__source[path],dispose(){}}}'}))}}]});
 const {deadwoodTextures:tex}=require(path.join(run,'bundle.cjs'));const DW=await import('../shared/deadwood.mjs'),D=DW.DEADWOOD_DEFAULTS;
 const common={barkId:'actualb',woodId:'actualw',mossId:'moss',woodTint:'#dba58f',woodBrightness:0.85,woodSaturation:1.1,mode:'snag',hillInsurance:0.12};
 const bl={snagType:'broadleaf',taper:0.25,rootFlare:0.45,branchDensity:0.5,branchLength:0.6,brokenFraction:0.5,knotStrength:0.5,crookedness:0.5,twist:0.1,lean:4,barkSlough:0.3};
 const cases=[
  ['qa_bl0185_12m_s42',{...bl,seed:42,snagHeight:12,diameter:0.8,limbCount:3}],
  ['qa_bl0185_12m_s9173',{...bl,seed:9173,snagHeight:12,diameter:0.8,limbCount:4}],
  ['qa_bl0185_20m_s42',{...bl,seed:42,snagHeight:20,diameter:1.3,limbCount:5,branchDensity:0.8,branchLength:0.8,lean:7}],
  ['qa_bl0185_20m_s9173',{...bl,seed:9173,snagHeight:20,diameter:1.3,limbCount:3,brokenFraction:0.3,crookedness:0.8,lean:2}],
  ['qa_bl0185_leader_s7',{...bl,seed:7,snagHeight:14,diameter:0.9,limbCount:3,broadleafTop:'leader',brokenCrown:true}]];
 const out=[];
 for(const [name,c] of cases){const params=DW.normalizeDeadwood({...D,...common,...c}),images=await tex(params,sets);ok(!images.rot,name+' has no rot texture');
  const js=[0,1,2].map(l=>DW.deadwoodMesh(params,l).triangles);ok(js[0]<=8000&&js[1]<=js[0]*0.45&&js[2]<=js[1]*0.45,name+' LOD budgets '+js.join('/'));
  const opts={collectionDir:run,name,blenderPath:BLENDER,params,images};const pv=await handlers['deadwood:preview'](null,opts);assert(pv.ok,JSON.stringify(pv).slice(0,800));n++;
  ok(pv.models.lods.length===3,'preview returns 3 LODs for Exported 3D');
  for(const [v,d] of Object.entries(pv.previews))fs.writeFileSync(path.join(run,name+'_'+v+'.png'),Buffer.from(d.split(',')[1],'base64'));
  const ex=await handlers['deadwood:export'](null,{...opts,previewToken:pv.previewToken});assert(ex.ok,JSON.stringify(ex).slice(0,800));n++;
  ok(ex.manifest.lods.every((l,i)=>l.objects===2&&l.triangles===js[i]),'export manifest: 2 objects per LOD, tris match the app mesh');
  ok(['bark_alb','bark_nrm','bark_mga','wood_alb','wood_nrm','wood_mga'].every(s=>ex.manifest.files.includes(name+'_'+s+'.tga')),'per-model bark/wood TGAs written');
  const meta=DW.deadwoodMesh(params,0),tr=meta.trunk,bv=meta.meshes[0].vertices,ring=bv.slice((tr.rings-1)*(tr.sides+1),(tr.rings-1)*(tr.sides+1)+tr.sides),cx=ring.reduce((s,q)=>s.map((x,k)=>x+q[k]/ring.length),[0,0,0]),lowest=Math.min(...meta.limbs.filter(l=>l.kind==='major').map(l=>l.start[2]));
  fs.writeFileSync(path.join(run,'exports',name,'qa_limbs.json'),JSON.stringify({limbs:meta.limbs.length,crotch:{c:[cx[0],cx[1],(cx[2]+lowest)/2+0.3*params.diameter],r:Math.max(1.4*params.diameter,(cx[2]-lowest)/2+1.3*params.diameter)},mains:meta.limbs.filter(l=>l.kind==='major').map(l=>({z:l.start[2],baseRatio:l.baseRatio,tip:l.tip})),trunk:{fork_m:tr.length,top_m:tr.top,top:tr.top_type}}));
  out.push({name,lods:ex.manifest.lods});console.log(name,JSON.stringify(ex.manifest.lods.map(l=>({lod:l.lod,tris:l.triangles,dims:l.dimensions}))))}
 const r=execFileSync(BLENDER,['-b','--factory-startup','--python-exit-code','1','-P',path.resolve('scripts/snags_qa_blender.py'),'--',run,...cases.map(c=>c[0])],{maxBuffer:1<<28}).toString();const line=r.split(/\r?\n/).find(l=>l.startsWith('@@JSON@@'));assert(line,r.slice(-3000));const qa=JSON.parse(line.slice(8));ok(qa.ok&&qa.results.length===cases.length,'independent reimport QA passed for every pack');n+=qa.results.length*3*5;
 execFileSync(BLENDER,['-b','--factory-startup','--python-exit-code','1','-P',path.resolve('scripts/snags_0185_closeup.py'),'--',run,...cases.map(c=>c[0])],{maxBuffer:1<<28});ok(cases.every(c=>fs.existsSync(path.join(run,c[0]+'_qa_crotch.png'))),'crotch close-ups rendered');
 fs.writeFileSync(path.join(run,'results.json'),JSON.stringify({export:out,qa:qa.results},null,2));fs.rmSync(path.join(run,'bundle.cjs'),{force:true});
 for(const q of qa.results)console.log('QA',q.name,JSON.stringify(q.lods.map(l=>({lod:l.lod,tris:l.triangles,parts:l.parts,floating:l.floating,maxGapCm:l.worstRootDepthCm,nonManifold:l.nonManifoldEdges,flipped:l.flippedEdges,vol:l.volume}))));
 console.log('PASS',n,'broadleaf 0.1.85 QA assertions,',cases.length,'real Blender preview+export packs,',cases.length*3,'FBX LODs reimported twice (exporter + independent QA):',run)})().catch(e=>{console.error(e);process.exitCode=1});
