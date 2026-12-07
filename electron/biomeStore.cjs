// Biome plans are app-owned metadata. Source inventories are read-only; General is universal only.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const tiles=require('./biomeManifest.cjs');
const id=()=>crypto.randomUUID();
const clean=(v,max=160)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>max)throw Error('Invalid name or role');return v.trim()};
const isBiome=c=>c.kind!=='general'&&c.kind!=='inventory';
function empty(){return {version:2,revision:0,collections:[{id:'general',name:'General',kind:'general',slotIds:[]}],slots:{}}}
function users(s,k){return s.collections.filter(c=>isBiome(c)&&c.slotIds.includes(k)).map(c=>({id:c.id,name:c.name}))}
function validate(s){
 if(!s||s.version!==2||!Number.isInteger(s.revision)||s.revision<0||!Array.isArray(s.collections)||!s.slots||Array.isArray(s.slots))throw Error('Invalid biome collection file; existing data was not reset');
 if(s.collections.length>500||Object.keys(s.slots).length>10000)throw Error('Biome collection limit exceeded');
 const ids=new Set();for(const c of s.collections){if(typeof c.id!=='string'||ids.has(c.id))throw Error('Invalid or duplicate collection ID');ids.add(c.id);clean(c.name);if(!['general','custom','imported','inventory'].includes(c.kind))throw Error('Invalid collection kind');if(!Array.isArray(c.slotIds)||new Set(c.slotIds).size!==c.slotIds.length)throw Error('Invalid slot references');for(const k of c.slotIds)if(!Object.hasOwn(s.slots,k))throw Error('Missing slot reference')}
 const general=s.collections.find(c=>c.id==='general');if(!general||general.kind!=='general'||s.collections.filter(c=>c.kind==='general').length!==1)throw Error('General collection is missing or invalid');
 for(const [k,v] of Object.entries(s.slots)){
  if(k!==v.id)throw Error('Invalid slot ID');clean(v.label);clean(v.role);if(!['local','all','inventory'].includes(v.scope))throw Error('Invalid sharing scope');if(v.target!=null&&(typeof v.target!=='string'||v.target.length>1024))throw Error('Invalid material target');if(v.candidateSetId!=null&&typeof v.candidateSetId!=='string')throw Error('Invalid texture reference');if(v.tileSizeMeters!=null&&(typeof v.tileSizeMeters!=='number'||!Number.isFinite(v.tileSizeMeters)))throw Error('Invalid tile size');
  const biomes=users(s,k),inGeneral=general.slotIds.includes(k),inventories=s.collections.filter(c=>c.kind==='inventory'&&c.slotIds.includes(k));
  if(v.scope==='local'&&(biomes.length!==1||inGeneral||inventories.length))throw Error('A biome-specific slot belongs to exactly one biome');
  if(v.scope==='all'&&(!inGeneral||inventories.length||s.collections.some(c=>isBiome(c)&&!c.slotIds.includes(k))))throw Error('General slots must be referenced by every biome');
  if(v.scope==='inventory'&&(!inventories.length||inGeneral||biomes.length))throw Error('Source inventory cannot be treated as a biome or General');
  if(v.sourceSlotId&&s.slots[v.sourceSlotId]?.scope!=='inventory')throw Error('Source inventory reference is missing');
 }
 return s;
}
function migrate(old){
 if(old?.version===2)return validate(old);
 if(old?.version!==1||!Array.isArray(old.collections)||!old.slots||!Number.isInteger(old.revision))throw Error('Unsupported or corrupt biome data; not reset');
 const source=structuredClone(old),s={version:2,revision:source.revision+1,collections:source.collections.map(c=>({...c,slotIds:[]})),slots:{}};
 const general=s.collections.find(c=>c.id==='general');if(!general)throw Error('General collection missing');
 const stable=(slotId,owner)=>'v2-'+crypto.createHash('sha256').update(slotId+'\0'+owner).digest('hex').slice(0,32);
 const originalCollections=new Map(source.collections.map(c=>[c.id,c]));
 for(const [k,v] of Object.entries(source.slots)){
  if(k!==v.id||!['local','selected','all'].includes(v.scope))throw Error('Invalid old slot');
  const inventories=source.collections.filter(c=>c.kind==='inventory'&&c.slotIds.includes(k));
  if(inventories.length){s.slots[k]={...v,scope:'inventory'};for(const inventory of inventories)s.collections.find(c=>c.id===inventory.id).slotIds.push(k)}
  const oldUsers=source.collections.filter(c=>isBiome(c)&&c.slotIds.includes(k));
  if(v.scope==='all'){
   const key=inventories.length?stable(k,'all'):k;s.slots[key]={...v,id:key,scope:'all',...(inventories.length?{sourceSlotId:k}:{})};general.slotIds.push(key);for(const c of s.collections.filter(isBiome))c.slotIds.push(key);
  }else if(oldUsers.length){
   for(const owner of oldUsers){const key=inventories.length||oldUsers.length>1?stable(k,owner.id):k;const independent={...v,id:key,scope:'local',...(inventories.length?{sourceSlotId:k}:{})};if(oldUsers.length>1){independent.sourceMaterialTarget=v.target;independent.target=null;independent.note='Independent planned slot. The source mod still shares its original material; a new material and targeted climate rule are needed for an independent in-game replacement.'}s.slots[key]=independent;s.collections.find(c=>c.id===owner.id).slotIds.push(key)}
  }else if(!inventories.length){
   // Preserve unlinked reusable work, but do not silently promote it to General.
   let recovered=s.collections.find(c=>c.id==='recovered-v1');if(!recovered){recovered={id:'recovered-v1',name:'Recovered unlinked slots',kind:'custom',slotIds:[],note:'Preserved from the previous reusable library; not universal.'};s.collections.push(recovered);for(const global of Object.values(s.slots).filter(x=>x.scope==='all'))recovered.slotIds.push(global.id)}s.slots[k]={...v,scope:'local'};recovered.slotIds.push(k);
  }
 }
 for(const c of s.collections)if(c.kind==='imported')c.note=(c.note||'Source-snapshot checklist.')+' Biome slots are independent plans; source material sharing is not changed in the live mod.';
 // A recovered collection may have been added after universal slots were processed.
 for(const global of Object.values(s.slots).filter(v=>v.scope==='all'))for(const c of s.collections.filter(isBiome))if(!c.slotIds.includes(global.id))c.slotIds.push(global.id);
 for(const c of source.collections)for(const k of c.slotIds)if(!source.slots[k])throw Error('Old data has a missing slot reference');
 return validate(s);
}
function mutate(current,command,a={},setIds=null){
 const s=structuredClone(validate(current)),collection=k=>{const c=s.collections.find(c=>c.id===k);if(!c)throw Error('Collection not found');return c},slot=k=>{const v=s.slots[k];if(!v)throw Error('Slot not found');return v},general=collection('general');
 const editable=v=>{if(v.scope==='inventory')throw Error('Source inventory is read-only; create an independent biome slot first')};
 const add=(c,r)=>{if(c.kind==='inventory')throw Error('Source inventory is read-only');const key=id(),role=clean(r.role),v={id:key,label:clean(r.label),role,target:r.target?clean(r.target,1024):null,scope:c.id==='general'?'all':'local',candidateSetId:null,tileSizeMeters:tiles.defaultTileSizeMeters(role)};s.slots[key]=v;c.slotIds.push(key);if(v.scope==='all')for(const other of s.collections.filter(isBiome))other.slotIds.push(key);return v};
 const copy=(v,c)=>{if(!isBiome(c))throw Error('Choose a biome collection');const key=id(),hasSource=v.scope==='inventory'||v.sourceSlotId;const result={...v,id:key,scope:'local',target:null,sourceMaterialTarget:v.sourceMaterialTarget||v.target||null,...(hasSource?{sourceSlotId:v.scope==='inventory'?v.id:v.sourceSlotId}:{}),note:'Independent planned slot. Source preview and material identity are historical references, not a new in-game material assignment.'};s.slots[key]=result;c.slotIds.push(key);return result};
 if(command==='create'){
  const name=clean(a.name);if(s.collections.some(c=>c.name.toLowerCase()===name.toLowerCase()))throw Error('A collection with that name already exists');if(!Array.isArray(a.roles)||a.roles.length>200)throw Error('Choose a valid checklist');
  const c={id:id(),name,kind:'custom',features:Array.isArray(a.features)?a.features.map(x=>clean(x)):[],note:'Checklist covers your selected features, not engine-mandatory terrain rules.',slotIds:Object.values(s.slots).filter(v=>v.scope==='all').map(v=>v.id)};s.collections.push(c);for(const role of a.roles)add(c,role);
 }else if(command==='addSlot')add(collection(a.collectionId),a);
 else if(command==='copyToBiome')copy(slot(a.slotId),collection(a.collectionId));
 else if(command==='assign'){
  const v=slot(a.slotId);editable(v);if(a.collectionId&&!collection(a.collectionId).slotIds.includes(v.id))throw Error('The original biome no longer contains this slot');if(a.expectedScope&&a.expectedScope!==v.scope)throw Error('Slot scope changed while generating; reopen it from Biomes');
  if(a.expectedCandidateSetId!==undefined&&v.candidateSetId!==a.expectedCandidateSetId&&v.candidateSetId!==a.setId)throw Error('The slot assignment changed while generating; the saved texture was kept');
  if(a.setId!==null&&(!setIds||!setIds.has(a.setId)))throw Error('Texture is no longer in the library; refresh and choose again');v.candidateSetId=a.setId;
 }else if(command==='rename'){
  const c=collection(a.collectionId),name=clean(a.name);if(c.id==='general')throw Error('General is a fixed collection');if(s.collections.some(x=>x.id!==c.id&&x.name.toLowerCase()===name.toLowerCase()))throw Error('A collection with that name already exists');c.name=name;
 }else if(command==='unlink'){
  const c=collection(a.collectionId),v=slot(a.slotId);editable(v);if(v.scope==='all'||!isBiome(c))throw Error('Universal slots must be made biome-specific first');c.slotIds=c.slotIds.filter(k=>k!==v.id);if(!users(s,v.id).length)delete s.slots[v.id];
 }else if(command==='makeUniversal'){
  const v=slot(a.slotId);editable(v);v.scope='all';v.note='Explicitly shared by every biome in this plan. No live mod material sharing was changed.';if(!general.slotIds.includes(v.id))general.slotIds.push(v.id);for(const c of s.collections.filter(isBiome))if(!c.slotIds.includes(v.id))c.slotIds.push(v.id);
 }else if(command==='makeIndependent'){
  const v=slot(a.slotId);if(v.scope!=='all')throw Error('Only universal slots need splitting');const owners=s.collections.filter(c=>isBiome(c)&&c.slotIds.includes(v.id));general.slotIds=general.slotIds.filter(k=>k!==v.id);for(const c of owners){c.slotIds=c.slotIds.filter(k=>k!==v.id);copy(v,c)}delete s.slots[v.id];
 }else if(command==='setTarget'){
  const v=slot(a.slotId);editable(v);v.target=a.target?clean(a.target,1024):null;if(a.label!==undefined)v.label=clean(a.label);if(a.role!==undefined)v.role=clean(a.role);
 }else if(command==='setTileSize'){
  const meters=tiles.clampTileSizeMeters(a.tileSizeMeters);
  if(a.applyAll){const c=collection(a.collectionId);if(c.kind==='inventory')throw Error('Source inventory is read-only');for(const k of c.slotIds){const v=slot(k);editable(v);v.tileSizeMeters=meters}}
  else{const v=slot(a.slotId);editable(v);v.tileSizeMeters=meters}
 }else throw Error('Unsupported biome action');
 s.revision++;return validate(s);
}
// Strip Lua comments without touching quoted text; never evaluate Lua.
function uncomment(text){let out='',q=null;for(let i=0;i<text.length;i++){const c=text[i];if(q){out+=c;if(c==='\\'){out+=text[++i]||''}else if(c===q)q=null;continue}if(c==='"'||c==="'"){q=c;out+=c;continue}if(c==='-'&&text[i+1]==='-'){if(text.slice(i+2,i+4)==='[['){const end=text.indexOf(']]',i+4);i=end<0?text.length:end+1}else{while(i<text.length&&text[i]!=='\n')i++;out+='\n'}continue}out+=c}return out}
function parseMaterialOutputs(lua){
 if(typeof lua!=='string'||lua.length>8*1024*1024)throw Error('Climate file is too large');const text=uncomment(lua),start=/\bnodes\s*=\s*\{/.exec(text);if(!start)throw Error('Expected a climate tree nodes table');
 let depth=1,q=null,begin=-1,blocks=[];
 for(let i=start.index+start[0].length;i<text.length&&depth;i++){const c=text[i];if(q){if(c==='\\')i++;else if(c===q)q=null;continue}if(c==='"'||c==="'"){q=c;continue}if(c==='{'){if(depth===1)begin=i;depth++}else if(c==='}'){depth--;if(depth===1&&begin>=0){blocks.push(text.slice(begin,i+1));begin=-1}}}
 const str=(b,k)=>{const m=new RegExp('\\b'+k+'\\s*=\\s*"((?:\\\\.|[^"\\\\])*)"').exec(b);return m?m[1].replace(/\\([\\"])/g,'$1'):null};
 if(depth||q)throw Error('Incomplete climate tree; no partial inventory imported');
 const records=new Map();for(const b of blocks){if(!['material_index_output','material_background_index_output'].includes(str(b,'layerType')))continue;const target=str(b,'materialType');if(!target)continue;if(target.includes('..'))throw Error('Unsafe material path');let r=records.get(target);if(!r){r={target,nodeNames:[],keys:[],background:str(b,'layerType')==='material_background_index_output'};records.set(target,r)}const name=str(b,'name'),key=str(b.slice(b.indexOf('params')),'key');if(name&&!r.nodeNames.includes(name))r.nodeNames.push(name);if(key&&!r.keys.includes(key))r.keys.push(key)}
 if(!records.size)throw Error('No terrain material outputs found');return [...records.values()];
}
function clampStoredTileSizes(state){
 let changed=false;
 for(const slot of Object.values(state.slots||{})){
  if(!slot||slot.tileSizeMeters==null)continue;
  const next=tiles.clampTileSizeMeters(slot.tileSizeMeters,slot.role||'');
  if(next!==slot.tileSizeMeters){slot.tileSizeMeters=next;changed=true}
 }
 return changed;
}
async function load(file){
 try{
  const state=migrate(JSON.parse(await fs.readFile(file,'utf8')));
  if(clampStoredTileSizes(state)){
   const temp=file+'.'+id()+'.tmp';
   try{await fs.writeFile(temp,JSON.stringify(state,null,2)+'\n','utf8');await fs.rename(temp,file)}finally{await fs.rm(temp,{force:true}).catch(()=>{})}
  }
  return state;
 }catch(e){if(e.code==='ENOENT')return empty();throw e}
}
async function save(file,state){validate(state);await fs.mkdir(path.dirname(file),{recursive:true});const temp=file+'.'+id()+'.tmp';try{await fs.writeFile(temp,JSON.stringify(state,null,2)+'\n','utf8');try{await fs.copyFile(file,file+'.bak')}catch(e){if(e.code!=='ENOENT')throw e}await fs.rename(temp,file)}finally{await fs.rm(temp,{force:true}).catch(()=>{})}}
function importRecords(current,records,source){
 const s=structuredClone(validate(current));if(!records.length||records.length>10000)throw Error('Invalid inventory size');if(s.collections.some(c=>c.kind==='inventory'&&c.source?.hash===source.hash))throw Error('That exact source inventory is already imported');let name=clean(source.name||'Climate inventory'),i=2,base=name;while(s.collections.some(c=>c.name.toLowerCase()===name.toLowerCase()))name=base+' '+i++;
 const c={id:id(),name,kind:'inventory',slotIds:[],source,note:'Complete source-snapshot material inventory, not universal requirements. Create independent slots in the biomes that need each material; geographic coverage is not inferred.'};s.collections.push(c);
 for(const r of records){const key=id(),token=r.target.split('/').pop().replace(/\.tmat$/i,'');s.slots[key]={id:key,label:token.replace(/^pnw_/,'').replace(/_/g,' '),role:'terrain',target:clean(r.target,1024),scope:'inventory',candidateSetId:null,source:{path:source.path,hash:source.hash,importedAt:source.importedAt,nodeNames:r.nodeNames,keys:r.keys,...(r.previewPath?{previewPath:r.previewPath}:{})}};c.slotIds.push(key)}s.revision++;return validate(s);
}
async function exists(file){try{await fs.access(file);return true}catch{return false}}
function normalizeProjectName(value){return String(value||'').trim().toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ')}
function isPacificNorthwest(projectDir, projectName){
 const folder=normalizeProjectName(path.basename(String(projectDir||'')));
 const name=normalizeProjectName(projectName);
 return name==='pacific northwest'||folder==='pacific northwest';
}
async function readProjectName(projectDir){
 try{const pj=JSON.parse(await fs.readFile(path.join(projectDir,'project.json'),'utf8'));if(pj&&typeof pj.name==='string'&&pj.name.trim())return pj.name.trim()}catch{}
 return path.basename(projectDir);
}
/** Give a project its own biome file. The legacy global file is copied, byte for byte, onto Pacific Northwest once. */
async function ensureProjectBiomes({projectDir,projectName,globalFile}={}){
 if(!projectDir)throw Error('Open a project folder before editing biomes');
 const dir=path.resolve(String(projectDir));
 const projectFile=path.join(dir,'biome_collections.json');
 if(!(await exists(path.join(dir,'project.json'))))throw Error('Open a project folder before editing biomes');
 if(globalFile&&path.resolve(projectFile)===path.resolve(globalFile))throw Error('Choose a library outside the mod/game folders');
 if(await exists(projectFile))return {projectFile,migrated:false,created:false,backup:null};
 const name=projectName||await readProjectName(dir);
 if(isPacificNorthwest(dir,name)&&globalFile&&await exists(globalFile)){
  const src=await fs.readFile(globalFile);
  const backup=globalFile+'.premigration.bak';
  if(!(await exists(backup))){
   await fs.writeFile(backup,src);
   const backed=await fs.readFile(backup);
   if(!backed.equals(src))throw Error('Biome backup did not match the original file');
  }
  await fs.mkdir(dir,{recursive:true});
  const tmp=projectFile+'.'+id()+'.tmp';
  try{await fs.writeFile(tmp,src);await fs.rename(tmp,projectFile)}finally{await fs.rm(tmp,{force:true}).catch(()=>{})}
  const marker=path.join(path.dirname(globalFile),'biome_collections.migrated.json');
  if(!(await exists(marker)))await fs.writeFile(marker,JSON.stringify({migratedTo:projectFile,projectDir:dir,backup,at:new Date().toISOString()},null,2)+'\n','utf8');
  return {projectFile,migrated:true,created:false,backup};
 }
 await save(projectFile,empty());
 return {projectFile,migrated:false,created:true,backup:null};
}
module.exports={empty,validate,migrate,users,mutate,parseMaterialOutputs,importRecords,load,save,clampStoredTileSizes,isPacificNorthwest,ensureProjectBiomes};
