// App-owned metadata only. Import reads an explicitly selected source; no Lua is run.
const path=require('node:path'),fs=require('node:fs/promises'),crypto=require('node:crypto');const store=require('./biomeStore.cjs');const manifest=require('./biomeManifest.cjs');const appVersion=require('../package.json').version;
const blocked=(file,isInside,mod,installed)=>isInside(file,mod)||isInside(file,installed)||/staging_area/i.test(file);
function register(ipcMain,{texturesRoot,scanTextures,isInside,PNW_MOD_ROOT,PNW_INSTALLED_ROOT,dialog}){
 let queue=Promise.resolve();
 const run=async(command,a={})=>{
  const root=await texturesRoot(),globalFile=path.join(root,'biome_collections.json');
  let file=globalFile;
  if(a.projectDir){
   const projectDir=path.resolve(String(a.projectDir));
   file=path.join(projectDir,'biome_collections.json');
   if(blocked(projectDir,isInside,PNW_MOD_ROOT,PNW_INSTALLED_ROOT)||blocked(file,isInside,PNW_MOD_ROOT,PNW_INSTALLED_ROOT)||path.resolve(file)===path.resolve(globalFile))throw Error('Choose a library outside the mod/game folders');
   await store.ensureProjectBiomes({projectDir,globalFile});
  }else if(blocked(file,isInside,PNW_MOD_ROOT,PNW_INSTALLED_ROOT))throw Error('Choose a library outside the mod/game folders');
  const state=await store.load(file);const {sets}=await scanTextures(root);
  if(command==='get')return {ok:true,state,sets};
  if(command==='exportManifest'){
   const collection=state.collections.find(c=>c.id===a.collectionId);if(!collection)throw Error('Collection not found');
   const slots=collection.slotIds.map(k=>state.slots[k]).filter(Boolean);
   const doc=manifest.buildBiomeManifest({collection,slots,sets,appVersion,exportedAt:new Date().toISOString()});
   if(!dialog||typeof dialog.showSaveDialog!=='function')throw Error('Save dialog is unavailable');
   const suggested=a.projectDir?path.join(path.resolve(String(a.projectDir)),'biome-manifest.json'):path.join(root,'biome-manifest.json');
   const picked=await dialog.showSaveDialog({title:'Export biome manifest',defaultPath:suggested,filters:[{name:'JSON',extensions:['json']}]});
   if(picked.canceled||!picked.filePath)return {ok:true,state,sets,cancelled:true};
   const dest=path.resolve(picked.filePath);
   if(blocked(dest,isInside,PNW_MOD_ROOT,PNW_INSTALLED_ROOT)||blocked(path.dirname(dest),isInside,PNW_MOD_ROOT,PNW_INSTALLED_ROOT))throw Error('Choose a folder outside the mod and game files');
   const mdPath=dest.toLowerCase().endsWith('.json')?dest.slice(0,-5)+'.md':dest+'.md';
   await fs.mkdir(path.dirname(dest),{recursive:true});
   await fs.writeFile(dest,JSON.stringify(doc,null,2)+'\n','utf8');
   await fs.writeFile(mdPath,manifest.renderBiomeManifestMd(doc),'utf8');
   return {ok:true,state,sets,manifestPath:dest,manifestMdPath:mdPath};
  }
  if(a.revision!==state.revision)throw Error('Biome collections changed; refresh before saving');
  let next;
  if(command==='importInventory'){
   if(!dialog)throw Error('File picker is unavailable');
   const picked=await dialog.showOpenDialog({title:'Import terrain material inventory (read-only source snapshot)',properties:['openFile'],filters:[{name:'Climate tree Lua',extensions:['lua']}]});
   if(picked.canceled||!picked.filePaths?.[0])return {ok:true,state,sets,cancelled:true};
   const sourcePath=picked.filePaths[0],stat=await fs.stat(sourcePath);if(!stat.isFile()||stat.size>8*1024*1024)throw Error('Choose a climate tree Lua file smaller than 8 MB');
   const text=await fs.readFile(sourcePath,'utf8'),records=store.parseMaterialOutputs(text);
   // Discover only direct, relative material previews; do not search the computer or run the source.
   const res=path.resolve(path.dirname(sourcePath),'..','..');
   for(const r of records){const rel=r.target.split('::/')[1];if(!rel||rel.includes('..')||rel.includes('\\'))continue;const preview=path.join(res,rel.replace(/\.tmat$/i,'_preview.tga'));if(isInside(preview,res)){try{if((await fs.stat(preview)).isFile())r.previewPath=preview}catch{}}}
   next=store.importRecords(state,records,{path:sourcePath,name:'Inventory: '+path.basename(sourcePath).replace(/\.tree\.lua$/i,''),hash:crypto.createHash('sha256').update(text).digest('hex'),importedAt:new Date().toISOString()});
  }else next=store.mutate(state,command,a,new Set(sets.map(x=>x.id)));
  await store.save(file,next);return {ok:true,state:next,sets};
 };
 ipcMain.handle('biomes:run',(_e,{command,args}={})=>{const job=queue.then(()=>run(command,args)).catch(e=>({ok:false,error:String(e.message||e)}));queue=job.then(()=>{});return job});
}
module.exports={register};
