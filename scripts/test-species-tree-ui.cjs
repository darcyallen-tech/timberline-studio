const fs=require('fs'),path=require('path'),assert=require('assert/strict'),eb=require('esbuild'),Module=require('module');let checks=0;const ok=(v,m)=>{assert(v,m);checks++};
let cells=[],cursor=0,effects=[];const R=require('react'),stub={...R,useState(v){const i=cursor++;if(!(i in cells))cells[i]=typeof v==='function'?v():v;return[cells[i],v=>cells[i]=typeof v==='function'?v(cells[i]):v]},useRef(v){const i=cursor++;if(!(i in cells))cells[i]={current:v};return cells[i]},useEffect:f=>effects.push(f),useMemo:f=>f(),useCallback:f=>f};
const bark={id:'Bark/dogwood',name:'Dogwood Bark',kind:'library',folder:'Bark',albPath:'bark.png',nrmPath:'bark_nrm.png',mgaPath:'bark_mga.png'},leaf={id:'Foliage/flowers',name:'Flowers',kind:'library',albPath:'flowers.png'},manual={...leaf,id:'Foliage/manual',name:'Manual',albPath:'manual.png'};
const local=new Map([['timberline.tree-textures.v1',JSON.stringify({schema:1,species:{pacificdogwood:{bark:{setId:bark.id,name:bark.name},leaf:{setId:leaf.id,name:leaf.name}}}})]]);
global.localStorage={getItem:k=>local.get(k)??null,setItem:(k,v)=>local.set(k,v)};
let previewArgs,writeArgs,exportArgs,exists=true;const statuses=[];
const api={onTreeProgress:()=>()=>{},pathExists:async p=>exists&&!p.includes('preview_34'),treePreview:async p=>{previewArgs=p;return{ok:true,exportOk:true,packDir:'preview'}},writeAsset:async p=>{writeArgs=p;return{name:p.name}},treeExport:async p=>{exportArgs=p;return{ok:true,exportOk:true,packDir:'export',name:p.exportName}},textureTree:async()=>({sets:[bark,leaf,manual]})};
global.window={localStorage:global.localStorage,rockStudio:api,dispatchEvent(){},addEventListener(){},removeEventListener(){},setInterval:()=>1,clearInterval(){}};
let code=fs.readFileSync('src/components/TreeWorkspace.tsx','utf8').replace(/\r\n/g,'\n');const marker='  return (\n    <>\n      <div className="left-stack">';assert(code.includes(marker));
code=code.replace(marker,'  globalThis.__tree={ui,setUi,setInfo,setPnwSets,pnwDefaults,pickSpecies,pickAge,params,tex,canRun,handlePreview,handleExport,setOpenedAsset,setAssignmentLibraryReady,setAssignmentLibrary,missingTexture,speciesTextureError,assignmentLibraryReady,texPanel,speciesTextures,panelSlotsAll,speciesPickerScope};\n'+marker);
const dir=path.resolve('.backups/species_assignment_tests');fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'tree.cjs');
eb.buildSync({stdin:{contents:code,loader:'tsx',resolveDir:path.resolve('src/components')},bundle:true,platform:'node',format:'cjs',packages:'external',jsx:'automatic',loader:{'.css':'empty'},outfile:file});
const old=Module._load;Module._load=function(id,...a){return id==='react'?stub:old.call(this,id,...a)};let Tree;try{Tree=require(file).default}finally{Module._load=old}
let props={nav:null,collectionDir:'test-collection',blenderPath:'blender',assets:[],refreshAssets:async()=>{},texSets:[bark,leaf,manual],onStatus:(...v)=>statuses.push(v),collections:[],activeCollection:null,onSwitchCollection:async()=>{},onCreateCollection:async()=> 'test-collection'};
function render(){cursor=0;effects=[];Tree(props);return global.__tree}
(async()=>{let t=render();t.setInfo({scriptExists:true,tgaIoExists:true,supportedSpecies:['pacific_dogwood','lodgepole_pine'],supportsFamily:true,families:['clump_broadleaf','pine'],exporterVersion:'tree_exporter v2.8.7'});t.setAssignmentLibraryReady(true);t=render();t.pickSpecies('pacificdogwood');t=render();
ok(t.ui.barkSetId===bark.id&&t.ui.leafSetId===leaf.id,'actual species callback selects assigned material sets');
ok(t.params.bark_texture==='bark.png'&&t.params.bark_texture_nrm==='bark_nrm.png'&&t.params.bark_texture_mga==='bark_mga.png'&&t.params.leaf_texture==='flowers.png','actual tree params resolve full bark set and foliage atlas');
for(const age of ['young','mature','old_growth']){t.pickAge(age);t=render();ok(t.params.leaf_texture===leaf.albPath&&t.params.bark_texture_mga===bark.mgaPath,'actual age '+age+' keeps assigned set');}
t.setUi(u=>({...u,leafSetId:manual.id}));t=render();t.pickAge('mature');t=render();ok(t.params.leaf_texture===manual.albPath,'manual per-tree choice survives age change');
t.setUi(u=>({...u,...t.pnwDefaults(u,{key:'pacificdogwood',label:'Pacific Dogwood',scriptSpecies:'pacific_dogwood'},true)}));t=render();ok(t.params.leaf_texture===leaf.albPath,'explicit apply species defaults restores mapping');
await t.handlePreview();t=render();ok(previewArgs?.params.leaf_texture===leaf.albPath&&previewArgs.params.bark_texture_nrm===bark.nrmPath,'actual preview IPC receives selected maps');
await t.handleExport({name:'Dogwood_test',overwrite:false});t=render();ok(writeArgs?.params.leaf_texture===leaf.albPath&&writeArgs.params.bark_texture_mga===bark.mgaPath&&exportArgs?.exportName==='Dogwood_test','actual export callbacks persist same complete selection');
// Exercise the real multi-variant controls and assignment reconciliation effect.
const runDefaultEffect=()=>{const fn=effects.find(f=>String(f).includes('appliedAssignment'));assert(fn);fn()};
function walk(n,f){if(!n||typeof n!=='object')return;if(Array.isArray(n))return n.forEach(v=>walk(v,f));f(n);walk(n.props?.children,f);walk(n.props?.footer,f)}
function control(label){let found;for(const slot of t.panelSlotsAll)walk(slot.tools,n=>{if(!found&&n.props?.['aria-label']===label)found=n});assert(found,label);return found}
function reloadDefaults(){const data=JSON.parse(local.get('timberline.tree-textures.v1')).species;for(const k of Object.keys(t.speciesTextures.data))delete t.speciesTextures.data[k];Object.assign(t.speciesTextures.data,data)}
t.setOpenedAsset(null);t=render();runDefaultEffect();t=render();
const smooth={...bark,id:'Bark/smooth',name:'Smooth bark',albPath:'smooth.png',nrmPath:'smooth_nrm.png',mgaPath:'smooth_mga.png'};
t.speciesTextures.data.pacificdogwood.bark.variants.push({setId:smooth.id,name:smooth.name});local.set('timberline.tree-textures.v1',JSON.stringify({schema:2,species:t.speciesTextures.data}));t.setAssignmentLibrary([bark,smooth,leaf,manual]);t=render();runDefaultEffect();t=render();
t.panelSlotsAll.find(s=>s.spec.id==='bark').onPick(smooth.id);t.panelSlotsAll.find(s=>s.spec.id==='leaf').onPick(leaf.id);t=render();
ok(t.params.bark_texture==='smooth.png'&&t.params.bark_texture_nrm==='smooth_nrm.png'&&t.params.bark_texture_mga==='smooth_mga.png','actual assigned variant selector switches entire bark set');
ok(t.speciesTextures.data.pacificdogwood.bark.defaultSetId===bark.id,'selecting variant does not make it the species default');

// Render the real standard thumbnail picker with the workspace's membership scope.
const pickerFile=path.join(dir,'native-picker.cjs');eb.buildSync({entryPoints:['src/components/TexturePanel.tsx'],bundle:true,platform:'node',format:'cjs',packages:'external',jsx:'automatic',outfile:pickerFile});
let pickerCells=[],pickerCursor=0;
const pickerReact={...R,useState(v){const i=pickerCursor++;if(!(i in pickerCells))pickerCells[i]=typeof v==='function'?v():v;return[pickerCells[i],v=>pickerCells[i]=typeof v==='function'?v(pickerCells[i]):v]},useRef:v=>({current:v}),useEffect(){},useMemo:f=>f()};
Module._load=function(id,...a){if(id==='react')return pickerReact;if(id==='react-dom')return{createPortal:v=>v};return old.call(this,id,...a)};let Picker;try{Picker=require(pickerFile).SetPicker}finally{Module._load=old}
global.document={body:{}};let pickerTree,pickedId=null;const slot=t.panelSlotsAll.find(s=>s.spec.id==='bark');
const ownBuiltin={id:'pnw:PacificDogwood/bark1',name:'PacificDogwood bark1',kind:'pnw',species:'PacificDogwood',slot:'bark',albPath:'native.png'},other={id:'pnw:LodgepolePine/bark1',name:'LodgepolePine bark1',kind:'pnw',species:'LodgepolePine',slot:'bark',albPath:'pine.png'},unassigned={id:'Unrelated/plain',name:'Plain surface',kind:'library',albPath:'plain.png'};
let pp={spec:slot.spec,sets:[...slot.sets,ownBuiltin,other,unassigned],value:smooth.id,scope:slot.scope,initialQuery:slot.pickerQuery,onPick:id=>{pickedId=id;slot.onPick(id)},onClose(){}};
const renderPicker=()=>{pickerCursor=0;pickerTree=Picker(pp);return pickerTree};
const pickerFind=f=>{let found;walk(pickerTree,n=>{if(!found&&f(n))found=n});assert(found,'picker control');return found};
const containsTitle=title=>{let yes=false;walk(pickerTree,n=>{if(n.type==='button'&&n.props.title===title)yes=true});return yes};
renderPicker();ok(!slot.scope.test({...leaf,name:'PacificDogwood flowers'}),'foliage-only assignments do not leak into Bark through filename matching');
ok(slot.pickerQuery===''&&slot.scope.label.toLowerCase().includes('dogwood'),'species membership replaces filename pre-search');
ok(containsTitle('Bark/Smooth bark')&&containsTitle('Bark/Dogwood Bark'),'all assigned bark variants render as standard thumbnail cards despite unrelated names');
ok(containsTitle(ownBuiltin.name)&&!containsTitle(other.name)&&!containsTitle('Plain surface'),'existing species textures appear alongside assigned sets, not other species or unrelated surfaces');
const card=pickerFind(n=>n.type==='button'&&n.props.title==='Bark/Smooth bark');ok(card.props.className.includes('active'),'standard card selection highlight retained');
let thumb;walk(card,n=>{if(n.props?.size===96)thumb=n});ok(thumb?.props.path==='smooth.png','assigned card uses standard 96px thumbnail and real source image');
card.props.onClick();t=render();ok(pickedId===smooth.id&&t.params.bark_texture_nrm==='smooth_nrm.png','normal thumbnail card drives actual whole-set tree selection');
pickerFind(n=>n.type==='button'&&n.props.role==='tab'&&n.props.children==='All').props.onClick();renderPicker();ok(containsTitle(other.name)&&containsTitle('Plain surface'),'All tab still permits deliberate cross-species browsing');
pickerFind(n=>n.type==='input'&&n.props.type==='search').props.onChange({target:{value:'does-not-exist'}});renderPicker();ok(!containsTitle('Bark/Smooth bark'),'explicit user search remains respected');
pickerCells=[];const leafSlot=t.panelSlotsAll.find(s=>s.spec.id==='leaf');pp={...pp,spec:leafSlot.spec,sets:[...leafSlot.sets,{...unassigned,id:'bad-jpg',albPath:'bad.jpg'}],scope:leafSlot.scope,value:leaf.id,initialQuery:leafSlot.pickerQuery};renderPicker();ok(containsTitle('Flowers')&&!containsTitle('Plain surface'),'assigned foliage renders through normal alpha-compatible cards');
ok(!code.includes('Assigned ${label} variant'),'separate variant dropdown removed from workspace');

t.setUi(u=>({...u,leafSetId:manual.id}));t=render();t.speciesTextures.data.pacificdogwood.bark.variants.push({setId:'Bark/third',name:'Third'});runDefaultEffect();t=render();ok(t.ui.barkSetId===smooth.id&&t.ui.leafSetId===manual.id,'appending another variant preserves both current selections');
control('Make Bark variant default').props.onClick();reloadDefaults();t=render();runDefaultEffect();t=render();
ok(JSON.parse(local.get('timberline.tree-textures.v1')).species.pacificdogwood.bark.defaultSetId===smooth.id,'real Make default callback persists chosen variant');
ok(t.ui.leafSetId===manual.id,'changing bark default does not reset a manual foliage choice');
await t.handlePreview();t=render();ok(previewArgs.params.bark_texture==='smooth.png'&&previewArgs.params.bark_texture_mga==='smooth_mga.png','selected alternate variant reaches actual preview IPC');
await t.handleExport({name:'Smooth_test',overwrite:false});t=render();ok(writeArgs.params.bark_texture==='smooth.png'&&writeArgs.params.bark_texture_mga==='smooth_mga.png','selected alternate variant reaches export params');
control('Unassign Bark variant').props.onClick();reloadDefaults();t=render();runDefaultEffect();t=render();ok(!t.speciesTextures.data.pacificdogwood.bark.variants.some(v=>v.setId===smooth.id)&&t.ui.barkSetId===bark.id,'actual unassign removes only variant and selects surviving default');
t.setUi(u=>({...u,leafSetId:'missing'}));t=render();ok(!t.canRun&&t.missingTexture.includes('Foliage'),'missing reference blocks preview/export');const previous=previewArgs;await t.handlePreview();ok(previous===previewArgs,'missing reference does not submit a preview');
t.setUi(u=>({...u,leafSetId:leaf.id}));t=render();exists=false;previewArgs=null;await t.handlePreview();t=render();ok(!previewArgs&&statuses.some(s=>s[0].includes('texture file(s) missing')),'missing map file blocks before job');await t.handlePreview(true);ok(previewArgs&&previewArgs.allowMissingTextures===true,'Export anyway (use placeholder) submits with allowMissingTextures');exists=true;
t.pickSpecies('lodgepolepine');t=render();ok(t.ui.leafSetId!==leaf.id&&t.ui.barkSetId!==bark.id,'assigned textures never leak to another species');
const pnw=(species,slot,n)=>({id:`pnw:${species}/${slot}${n}`,name:`${species} ${slot} ${n}`,kind:'library',species,slot,albPath:`${species}_${slot}${n}.png`,folder:`PNW/${species}`});
const willowLeaf={id:'Library/weepingwillow_leaf',name:'weepingwillow_leaf',kind:'library',folder:'Library',albPath:'weepingwillow_leaf.png'};
const willowBark={id:'Library/weepingwillow_bark',name:'weepingwillow_bark',kind:'library',folder:'Library',albPath:'weepingwillow_bark.png'};
t.setInfo({scriptExists:true,tgaIoExists:true,supportedSpecies:['pacific_dogwood','lodgepole_pine','western_redcedar','weeping_willow'],supportsFamily:true,families:['clump_broadleaf','pine','cedar','spreading_broadleaf'],exporterVersion:'tree_exporter v2.9.0'});
t=render();t.pickSpecies('westernredcedar');t=render();
let scope=t.speciesPickerScope('bark');
ok(scope.test(pnw('WesternRedcedar','bark',1))&&scope.test(pnw('WesternRedcedar','bark',2)),'Western Redcedar species tab keeps only its bark');
ok(!scope.test(pnw('DouglasFir','bark',1))&&!scope.test(pnw('BigleafMaple','bark',1))&&!scope.test(pnw('BlackCottonwood','bark',1))&&!scope.test(willowLeaf),'Western Redcedar bark tab excludes other species and leaf textures');
ok(scope.allTest(pnw('DouglasFir','bark',1))&&scope.allTest(pnw('BigleafMaple','bark',2))&&!scope.allTest(pnw('WesternRedcedar','leaf',1))&&!scope.allTest(willowLeaf),'Western Redcedar All tab browses every bark and no foliage');
t.pickSpecies('weepingwillow');t=render();scope=t.speciesPickerScope('bark');
ok(scope.test(willowBark)&&!scope.test(willowLeaf),'Weeping Willow bark tab keeps willow bark and drops weepingwillow_leaf');
ok(!scope.test(pnw('BigleafMaple','bark',1))&&!scope.test(pnw('BigleafMaple','bark',3))&&!scope.test(pnw('BlackCottonwood','bark',1))&&!scope.test(pnw('BlackCottonwood','bark',3))&&!scope.test(pnw('DouglasFir','bark',1))&&!scope.test(pnw('DouglasFir','bark',3)),'Weeping Willow species tab does not list fallback maple, cottonwood or fir bark');
ok(scope.allTest(pnw('DouglasFir','bark',1))&&scope.allTest(willowBark)&&!scope.allTest(willowLeaf),'Weeping Willow All tab is still every bark of the slot');
const leafScope=t.speciesPickerScope('leaf');
ok(leafScope.test(willowLeaf)&&!leafScope.test(willowBark)&&!leafScope.test(pnw('BigleafMaple','bark',1)),'Weeping Willow leaf tab is willow foliage only');
ok(leafScope.allTest(willowLeaf)&&!leafScope.allTest(willowBark)&&leafScope.allTest(pnw('WesternRedcedar','leaf',1)),'Weeping Willow leaf All tab stays on foliage');
const branchScope=t.speciesPickerScope('branch');
ok(!branchScope.test(pnw('DouglasFir','branch',1))&&!branchScope.test(willowLeaf)&&branchScope.allTest(pnw('DouglasFir','branch',1)),'branch species tab does not inherit another species, All stays on branch');
t.setOpenedAsset('saved-asset');t.setUi(u=>({...u,species:'pacificdogwood',barkSetId:bark.id,leafSetId:manual.id}));t=render();
const effect=effects.find(f=>String(f).includes('appliedAssignment'));assert(effect);effect();t=render();ok(t.ui.leafSetId===manual.id,'actual assignment effect preserves opened asset snapshot');
console.log('PASS',checks,'real tree species/age/manual/default/preview/export/missing-map/snapshot callbacks; mocked IPC, CPU only');
})().catch(e=>{console.error(e);process.exitCode=1});