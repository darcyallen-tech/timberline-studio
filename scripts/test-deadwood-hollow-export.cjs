// 0.1.81 hollow logs: real CPU texture compositor -> real Blender preview+export packs -> independent FBX reimport QA + still sheets.
// Writes only inside .backups/deadwood_tests/hollow-*; never touches mod or game folders.
const fs=require('fs'),path=require('path'),assert=require('assert/strict'),zlib=require('zlib'),esbuild=require('esbuild'),{execFileSync}=require('child_process');
const BLENDER=process.env.BLENDER_EXE||'C:/Program Files/Blender Foundation/Blender 5.2/blender.exe';let n=0;const ok=(v,m)=>{assert(v,m);n++};
class Canvas{constructor(){this.width=1024;this.height=1024;this.data=null}getContext(){const c=this;const ensure=()=>c.data??=new Uint8ClampedArray(c.width*c.height*4);return {drawImage(im,...v){ensure();let [x,y,w,h]=v.length===2?[...v,im.width,im.height]:v;for(let yy=Math.max(0,Math.floor(y));yy<Math.min(c.height,y+h);yy++)for(let xx=Math.max(0,Math.floor(x));xx<Math.min(c.width,x+w);xx++){const sx=Math.min(im.width-1,Math.max(0,Math.floor((xx-x)/w*im.width))),sy=Math.min(im.height-1,Math.max(0,Math.floor((yy-y)/h*im.height))),a=(sy*im.width+sx)*4,b=(yy*c.width+xx)*4;for(let k=0;k<4;k++)c.data[b+k]=im.data[a+k]}},getImageData(){ensure();return {data:new Uint8ClampedArray(c.data),width:c.width,height:c.height}},putImageData(im){c.data=new Uint8ClampedArray(im.data)}}}}
const crc=b=>{let c=0xffffffff;for(const v of b){c^=v;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0)}return (c^0xffffffff)>>>0};
const chunk=(name,data)=>{const tag=Buffer.from(name),len=Buffer.alloc(4),tail=Buffer.alloc(4);len.writeUInt32BE(data.length);tail.writeUInt32BE(crc(Buffer.concat([tag,data])));return Buffer.concat([len,tag,data,tail])};
Canvas.prototype.toDataURL=function(){const ih=Buffer.alloc(13);ih.writeUInt32BE(this.width,0);ih.writeUInt32BE(this.height,4);ih[8]=8;ih[9]=6;const rows=Buffer.alloc(this.height*(this.width*4+1));for(let y=0;y<this.height;y++)Buffer.from(this.data.buffer,y*this.width*4,this.width*4).copy(rows,y*(this.width*4+1)+1);return 'data:image/png;base64,'+Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',zlib.deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]).toString('base64')};
global.document={createElement:()=>new Canvas};global.ImageData=class{constructor(data,width,height){Object.assign(this,{data,width,height})}};global.window={rockStudio:{}};
const root=path.resolve('.backups/deadwood_tests'),run=fs.mkdtempSync(path.join(root,'hollow-'));
const moss=new Uint8Array(64*64*4);for(let i=0;i<64*64;i++){const g=Math.sin(i*12.9898)*43758.5453,r=g-Math.floor(g);moss.set([40+30*r,85+60*r,30+20*r,255],i*4)}
global.__source={actualb:{data:new Uint8Array(fs.readFileSync(path.join(root,'actualb.rgba'))),width:1024,height:1024},actualw:{data:new Uint8Array(fs.readFileSync(path.join(root,'actualw.rgba'))),width:1024,height:1024},moss:{data:moss,width:64,height:64}};
const sets=Object.keys(global.__source).map(id=>({id,name:id,albPath:id}));
const handlers={};require('../electron/deadwood.cjs').register({handle:(k,f)=>handlers[k]=f});
(async()=>{
 await esbuild.build({entryPoints:['src/lib/deadwoodTextures.ts'],bundle:true,platform:'node',format:'cjs',outfile:path.join(run,'bundle.cjs'),plugins:[{name:'texture-fixture',setup(b){b.onResolve({filter:/loadPbrMaps$/},()=>({path:'fixture',namespace:'test'}));b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export async function loadTextureFile(api,path){return {image:global.__source[path],dispose(){}}}'}))}}]});
 const {deadwoodTextures:tex}=require(path.join(run,'bundle.cjs'));const D=(await import('../shared/deadwood.mjs')).DEADWOOD_DEFAULTS;
 // Rot texture contract (CPU).
 const b={...D,barkId:'actualb',woodId:'actualw',mossId:'moss',hollow:true};const plain=await tex(b,sets);
 ok(!('rot' in await tex({...b,hollow:false},sets)),'no rot texture unless hollow');ok(typeof plain.rot==='string'&&plain.rot.startsWith('data:image/png;base64,'),'hollow produces rot PNG');
 const png=Buffer.from(plain.rot.split(',')[1],'base64');ok(png.readUInt32BE(16)===1024&&png.readUInt32BE(20)===1024,'rot PNG is 1024x1024');
 ok(plain.rot===(await tex(b,sets)).rot,'rot deterministic');ok(plain.rot!==(await tex({...b,rotAmount:1},sets)).rot,'rot amount changes rot texture');ok(plain.rot!==(await tex({...b,woodTint:'#dba58f'},sets)).rot,'wood tint also tints rot');
 ok(plain.rot===(await tex({...b,mossEnabled:false,mossWood:1,mossBark:1},sets)).rot,'moss coverage ignored while moss layer is off (opt-in)');ok(plain.rot!==(await tex({...b,mossEnabled:true,mossWood:0.8},sets)).rot,'moss creeps into the opening when moss is on');
 ok(plain.bark===(await tex({...b,hollow:false},sets)).bark&&plain.wood===(await tex({...b,hollow:false},sets)).wood,'hollow does not change bark or end-grain textures');
 const common={barkId:'actualb',woodId:'actualw',mossId:'moss',woodTint:'#dba58f',woodBrightness:0.85,woodSaturation:1.1};
 const cases=[
  ['qa_hollow_s42_both',{mode:'log',form:'natural',seed:42,diameter:0.7,length:4,hollow:true,hollowEnds:'both',hollowAmount:0.6,rotAmount:0.6,boreRoughness:0.5,endA:'sawn',endB:'broken',breakRoughness:0.6,knotStrength:0.4,crookedness:0.3,branchCount:2,hillInsurance:0.12}],
  ['qa_hollow_s42_endA',{mode:'log',form:'natural',seed:42,diameter:0.7,length:4,hollow:true,hollowEnds:'a',hollowDepth:0.6,hollowAmount:0.6,rotAmount:0.6,boreRoughness:0.5,endA:'sawn',endB:'broken',breakRoughness:0.6,knotStrength:0.4,crookedness:0.3,branchCount:2,hillInsurance:0.12}],
  ['qa_hollow_s9173_both',{mode:'log',form:'sawn',seed:9173,diameter:0.9,length:3,hollow:true,hollowEnds:'both',hollowAmount:0.5,rotAmount:0.9,boreRoughness:0.8,mossEnabled:true,mossBark:0.4,mossWood:0.3,woodTint:'#fff1c9',woodBrightness:1.12,woodSaturation:0.8}],
  ['qa_hollow_s9173_endB',{mode:'log',form:'sawn',seed:9173,diameter:0.9,length:3,hollow:true,hollowEnds:'b',hollowDepth:0.7,hollowAmount:0.5,rotAmount:0.3,boreRoughness:0.8}],
  ['qa_hollow_stump',{mode:'stump',form:'natural',seed:77,diameter:1.1,height:1.2,hollow:true,hollowAmount:0.65,hollowDepth:0.7,rotAmount:0.7,boreRoughness:0.6,rootFlare:0.5,endB:'broken',breakRoughness:0.5}]];
 const out=[];
 for(const [name,c] of cases){const params={...D,...common,...c},images=await tex(params,sets);ok(!!images.rot,name+' has rot texture');fs.writeFileSync(path.join(run,name+'_rot_texture.png'),Buffer.from(images.rot.split(',')[1],'base64'));
  const opts={collectionDir:run,name,blenderPath:BLENDER,params,images};const pv=await handlers['deadwood:preview'](null,opts);assert(pv.ok,JSON.stringify(pv).slice(0,800));n++;
  ok(pv.models.textures.rot&&pv.models.lods.length===3,'preview returns rot TGA and 3 LODs for Exported 3D');if(params.mode==='log')ok(!!pv.previews.bore,'log preview has into-the-bore still');
  for(const [v,d] of Object.entries(pv.previews))fs.writeFileSync(path.join(run,name+'_'+v+'.png'),Buffer.from(d.split(',')[1],'base64'));
  const ex=await handlers['deadwood:export'](null,{...opts,previewToken:pv.previewToken});assert(ex.ok,JSON.stringify(ex).slice(0,800));n++;
  ok(ex.manifest.lods.every(l=>l.objects===3&&l.boreWallInward===l.boreWallFaces&&l.rotMaterial.startsWith(name+'_rot')),'export manifest: 3 objects, all bore faces inward, per-model rot material');
  ok(['rot_alb','rot_nrm','rot_mga'].every(s=>ex.manifest.files.includes(name+'_'+s+'.tga')),'per-model rot TGAs written');ok(/single-sided/.test(ex.manifest.note),'manifest notes the single-sided bore');
  out.push({name,lods:ex.manifest.lods});console.log(name,JSON.stringify(ex.manifest.lods.map(l=>({lod:l.lod,tris:l.triangles,inward:l.boreWallInward+'/'+l.boreWallFaces,mat:l.rotMaterial}))))}
 const r=execFileSync(BLENDER,['-b','--factory-startup','--python-exit-code','1','-P',path.resolve('scripts/hollow_qa_blender.py'),'--',run,...cases.map(c=>c[0])],{maxBuffer:1<<28}).toString();const line=r.split(/\r?\n/).find(l=>l.startsWith('@@JSON@@'));assert(line,r.slice(-2000));const qa=JSON.parse(line.slice(8));ok(qa.ok&&qa.results.length===cases.length,'independent reimport QA passed for every pack');n+=qa.results.length*3;
 fs.writeFileSync(path.join(run,'results.json'),JSON.stringify({export:out,qa:qa.results},null,2));fs.rmSync(path.join(run,'bundle.cjs'),{force:true});
 for(const q of qa.results)console.log('QA',q.name,JSON.stringify(q.lods.map(l=>[l.lod,l.triangles,l.rotTriangles,l.boreWallInward+'/'+l.boreWallFaces,l.cornerNormalsInward,l.zFightPairs])));
 console.log('PASS',n,'hollow export assertions,',cases.length,'real Blender preview+export packs,',cases.length*3,'FBX LODs reimported twice (exporter + independent QA):',run)})().catch(e=>{console.error(e);process.exitCode=1});
