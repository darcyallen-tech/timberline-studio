// App-owned deadwood prototypes. Never writes into game/mod folders; exports commit only after success.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{pathToFileURL}=require('node:url'),{randomUUID,createHash}=require('node:crypto');
const {runTreeCli}=require('./treeExport.cjs');
// Blender and Node ESM need real files outside the packaged ASAR virtual filesystem.
const runtimeDir=__dirname.replace('app.asar','app.asar.unpacked');
const forbidden=p=>/([\\/])PNW mod([\\/]|$)|staging_area/i.test(path.resolve(p));
const validName=n=>/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(String(n||''));
async function checkedDir(dir){if(typeof dir!=='string'||forbidden(dir))throw Error('Choose a project collection, not a game or mod folder');const real=await fs.realpath(dir);if(forbidden(real))throw Error('Game/mod destinations are not allowed');return real}
async function childDir(dir,name,create=true){const child=path.join(dir,name);if(create)await fs.mkdir(child,{recursive:true});const real=await fs.realpath(child),rel=path.relative(dir,real);if(forbidden(real)||rel.startsWith('..')||path.isAbsolute(rel))throw Error('Collection subfolder must not redirect outside its project');return real}
async function geometry(){return import(pathToFileURL(path.join(runtimeDir,'../shared/deadwood.mjs')).href)}
function register(ipcMain){
 let busy=false,cached=null;
 const signature=async(opts,dir)=>{const {normalizeDeadwood}=await geometry();return createHash('sha256').update(JSON.stringify({dir,name:opts.name,blenderPath:opts.blenderPath,params:normalizeDeadwood(opts.params),images:opts.images})).digest('hex')};
 ipcMain.handle('deadwood:list',async(_e,{collectionDir}={})=>{try{const dir=await checkedDir(collectionDir),root=await childDir(dir,'deadwood',false);const entries=await fs.readdir(root).catch(()=>[]),out=[];for(const f of entries.filter(f=>f.endsWith('.json'))){try{const v=JSON.parse(await fs.readFile(path.join(root,f),'utf8'));out.push({name:f.slice(0,-5),params:v.params})}catch{}}return out}catch{return []}});
 ipcMain.handle('deadwood:save',async(_e,{collectionDir,name,params}={})=>{try{if(!validName(name))throw Error('Use letters, digits, underscores or hyphens for the name');const dir=await checkedDir(collectionDir),{normalizeDeadwood}=await geometry(),root=await childDir(dir,'deadwood');const file=path.join(root,name+'.json');await fs.writeFile(file,JSON.stringify({schema:'timberline.deadwood/1',params:normalizeDeadwood(params)},null,2),{encoding:'utf8',flag:'wx'});return {ok:true,path:file}}catch(e){return {ok:false,error:e.message}}});
 const run=async(opts={},preview=false)=>{
  if(busy)return {ok:false,error:'A deadwood export is already running'};busy=true;
  try{
   const {name,blenderPath}=opts;if(!validName(name))throw Error('Invalid export name');const dir=await checkedDir(opts.collectionDir),out=preview?null:await childDir(dir,'exports'),key=await signature(opts,dir);
   const target=out?path.join(out,name):null;if(target)try{await fs.access(target);throw Error('That export already exists. Choose a new name; nothing was overwritten.')}catch(e){if(e.code!=='ENOENT')throw e}
   if(!preview&&opts.previewToken&&(!cached||cached.token!==opts.previewToken||cached.key!==key))throw Error('Export preview is out of date. Render Export Preview again.');
   if(!preview&&opts.previewToken&&cached){await commit(cached.pack,cached.job,target,cached.manifest);return {ok:true,packDir:target,manifest:cached.manifest,reusedPreview:true}}
   const {normalizeDeadwood,deadwoodMesh}=await geometry(),params=normalizeDeadwood(opts.params),job=await fs.mkdtemp(path.join(os.tmpdir(),'timberline-deadwood-'));
   const images={},keys=params.hollow?['bark','wood','rot']:['bark','wood'];for(const k of keys){const data=opts.images?.[k];if(typeof data!=='string'||!data.startsWith('data:image/png;base64,')||data.length>24*1024*1024)throw Error('Missing or invalid '+k+' preview texture');const b=Buffer.from(data.split(',')[1],'base64');if(b.length<24||!b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||b.readUInt32BE(16)!==1024||b.readUInt32BE(20)!==1024)throw Error('Invalid PNG');images[k]=path.join(job,k+'.png');await fs.writeFile(images[k],b)}
   const payload={params,preview,lods:[0,1,2].map(l=>deadwoodMesh(params,l)),images};const pp=path.join(job,'params.json');await fs.writeFile(pp,JSON.stringify(payload));
   const r=await runTreeCli({blenderPath,scriptPath:path.join(runtimeDir,'deadwood_export.py'),paramsPath:pp,outDir:job,name});await fs.writeFile(path.join(job,'export_log.txt'),String(r.stdout||'')+'\n'+String(r.stderr||''),'utf8');
   if(!r.ok)throw Error((r.error||'Blender export failed')+'; log: '+path.join(job,'export_log.txt'));
   const pack=path.join(job,name),manifest=JSON.parse(await fs.readFile(path.join(pack,'manifest.json'),'utf8'));
   for(const file of manifest.files){const st=await fs.stat(path.join(pack,file));if(!st.size)throw Error('Empty export file '+file)}
   if(preview){
    const previews={};for(const [view,file] of Object.entries(manifest.previews||{})){if(path.basename(file)!==file)throw Error('Invalid preview image');previews[view]='data:image/png;base64,'+(await fs.readFile(path.join(pack,file))).toString('base64')}
    if(!previews.hero)throw Error('Blender did not return an export preview');
    const models={lods:[],textures:{}};for(const l of [0,1,2]){const f=name+'_lod'+l+'.fbx';if(!manifest.files.includes(f))throw Error('Missing exported '+f);models.lods.push({lod:l,fbx:(await fs.readFile(path.join(pack,f))).toString('base64')})}
    for(const k of keys){const f=name+'_'+k+'_alb.tga';if(!manifest.files.includes(f))throw Error('Missing exported '+f);models.textures[k]=(await fs.readFile(path.join(pack,f))).toString('base64')}
    const old=cached;cached={token:randomUUID(),key,job,pack,manifest};if(old&&old.job!==job)await fs.rm(old.job,{recursive:true,force:true}).catch(()=>{});
    return {ok:true,previewToken:cached.token,previews,manifest,models};
   }
   await commit(pack,job,target,manifest);
   return {ok:true,packDir:target,manifest};
  }catch(e){return {ok:false,error:e.message}}finally{busy=false}
 };
 async function commit(pack,job,target,manifest){
  for(const file of manifest.files){if(path.basename(file)!==file||!(await fs.stat(path.join(pack,file))).size)throw Error('Incomplete preview pack')}
  await fs.mkdir(target);try{for(const file of await fs.readdir(pack))await fs.cp(path.join(pack,file),path.join(target,file),{recursive:true,errorOnExist:true,force:false});await fs.copyFile(path.join(job,'export_log.txt'),path.join(target,'export_log.txt'))}catch(e){throw Error('Pack copy incomplete; source retained at '+pack+': '+e.message)}
 }
 ipcMain.handle('deadwood:preview',(_e,opts)=>run(opts,true));
 ipcMain.handle('deadwood:export',(_e,opts)=>run(opts,false));
}
module.exports={register,validName,forbidden};
