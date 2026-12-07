const fs=require('fs'),path=require('path'),assert=require('assert/strict'),eb=require('esbuild'),Module=require('module');
const out=path.resolve('.backups/species_assignment_tests');fs.mkdirSync(out,{recursive:true});
let count=0;const ok=(v,m)=>{assert(v,m);count++};
let disk=new Map(),failWrite=false,events=[];
const storage={getItem:k=>disk.get(k)??null,setItem:(k,v)=>{if(failWrite)throw Error('disk full');disk.set(k,v)}};
global.localStorage=storage;global.window={localStorage:storage,dispatchEvent:e=>events.push(e.type),addEventListener(){},removeEventListener(){},rockStudio:{thumbAsDataUrl:async()=>''}};
eb.buildSync({entryPoints:['src/lib/speciesTextureAssignments.ts'],bundle:true,platform:'node',format:'cjs',packages:'external',outfile:path.join(out,'store.cjs')});
const S=require(path.join(out,'store.cjs'));
const bark={id:'Bark/dogwood',name:'Dogwood bark',kind:'library',folder:'Bark',dir:'test',albPath:'bark.png',nrmPath:'bark_nrm.png',mgaPath:'bark_mga.png'};
const leaf={id:'Foliage/flowers',name:'White flowers',kind:'library',dir:'test',albPath:'flowers.png',previewPath:'flowers.png'};
ok(Object.keys(S.readSpeciesTextureAssignments()).length===0,'empty defaults');
S.assignSpeciesTexture('pacificdogwood','bark',bark);S.assignSpeciesTexture('pacificdogwood','leaf',leaf);
let saved=S.readSpeciesTextureAssignments();ok(saved.pacificdogwood.bark.defaultSetId===bark.id&&saved.pacificdogwood.leaf.defaultSetId===leaf.id,'independent saved slots');
const reopened=JSON.parse(JSON.stringify([...disk]));disk=new Map(reopened);ok(S.readSpeciesTextureAssignments().pacificdogwood.leaf.defaultSetId===leaf.id,'reopen persistence');
const original={barkSetId:'old',leafSetId:'oldleaf',barkMgaSetId:'custom',age_class:'young'};
let mapped=S.applySpeciesTextureDefaults(original,saved,'pacificdogwood',{barkSetId:null,leafSetId:null},false);
ok(mapped.barkSetId===bark.id&&mapped.leafSetId===leaf.id&&mapped.barkMgaSetId===null,'defaults replace slots and clear stale MGA override');
ok(original.barkSetId==='old'&&original.barkMgaSetId==='custom','original state not mutated');
for(const age of ['young','mature','oldgrowth'])ok(S.applySpeciesTextureDefaults({...original,age_class:age},saved,'pacificdogwood',{barkSetId:null,leafSetId:null},false).leafSetId===leaf.id,'default applies across '+age);
ok(S.applySpeciesTextureDefaults(original,saved,'pacificdogwood',{barkSetId:null,leafSetId:null},true)===original,'opened asset snapshot preserved');
ok(S.applySpeciesTextureDefaults(original,saved,'lodgepolepine',{barkSetId:'pine',leafSetId:'needles'},false).leafSetId==='needles','species isolation');
for(const [species,slot,set] of [['bad','leaf',leaf],['pacificdogwood','bad',leaf],['pacificdogwood','leaf',{...leaf,albPath:'bad.jpg'}],['pacificdogwood','bark',{...bark,folder:'Overlays'}],['pacificdogwood','leaf',{...leaf,kind:'bake'}]]){assert.throws(()=>S.assignSpeciesTexture(species,slot,set));count++;}
S.remapSpeciesTextures('Foliage','Leaves');ok(S.readSpeciesTextureAssignments().pacificdogwood.leaf.defaultSetId==='Leaves/flowers','folder move remaps nested references');
S.remapSpeciesTextures('Leaves/flowers','Leaves/blooms','Blooms');ok(S.readSpeciesTextureAssignments().pacificdogwood.leaf.variants[0].name==='Blooms','set rename preserves assignment');
S.assignSpeciesTexture('pacificdogwood','leaf',null);ok(!S.readSpeciesTextureAssignments().pacificdogwood.leaf&&!!S.readSpeciesTextureAssignments().pacificdogwood.bark,'reset one slot keeps other');
const before=storage.getItem(S.SPECIES_TEXTURE_KEY);failWrite=true;assert.throws(()=>S.assignSpeciesTexture('pacificdogwood','leaf',leaf),/disk full/);count++;ok(storage.getItem(S.SPECIES_TEXTURE_KEY)===before,'failed persistence leaves prior data');failWrite=false;
storage.setItem(S.SPECIES_TEXTURE_KEY,'{bad');assert.throws(()=>S.assignSpeciesTexture('pacificdogwood','leaf',leaf));count++;ok(storage.getItem(S.SPECIES_TEXTURE_KEY)==='{bad','corrupt storage not silently replaced');disk.clear();
ok(events.every(e=>e===S.SPECIES_TEXTURE_EVENT),'changes publish same-window refresh');
const legacy=JSON.stringify({schema:1,species:{pacificdogwood:{bark:{setId:bark.id,name:bark.name},leaf:{setId:leaf.id,name:leaf.name}}}});
storage.setItem(S.SPECIES_TEXTURE_KEY,legacy);const migrated=S.readSpeciesTextureAssignments();ok(migrated.pacificdogwood.bark.variants.length===1&&migrated.pacificdogwood.leaf.defaultSetId===leaf.id,'schema1 migrates both slots and defaults in memory');ok(storage.getItem(S.SPECIES_TEXTURE_KEY)===legacy,'read-only migration never writes live data');
const bark2={...bark,id:'Bark/smooth',name:'Smooth'},bark3={...bark,id:'Bark/rough',name:'Rough'},green={...leaf,id:'Foliage/green',name:'Green'};
S.assignSpeciesTexture('pacificdogwood','bark',bark2);S.assignSpeciesTexture('pacificdogwood','bark',bark3);S.assignSpeciesTexture('pacificdogwood','leaf',green);
saved=S.readSpeciesTextureAssignments();ok(saved.pacificdogwood.bark.variants.length===3&&saved.pacificdogwood.leaf.variants.length===2,'several bark and foliage variants coexist');ok(saved.pacificdogwood.bark.defaultSetId===bark.id&&saved.pacificdogwood.leaf.defaultSetId===leaf.id,'append preserves both defaults');ok(storage.getItem(S.SPECIES_TEXTURE_KEY+'.pre-variants')===legacy,'original single-slot storage backed up before schema2 save');
S.assignSpeciesTexture('pacificdogwood','bark',bark2);ok(S.readSpeciesTextureAssignments().pacificdogwood.bark.variants.length===3,'repeated add is idempotent');
S.setSpeciesTextureDefault('pacificdogwood','bark',bark2.id);saved=S.readSpeciesTextureAssignments();ok(saved.pacificdogwood.bark.defaultSetId===bark2.id&&saved.pacificdogwood.bark.variants.length===3&&saved.pacificdogwood.leaf.defaultSetId===leaf.id,'default changes independently without dropping choices');
assert.throws(()=>S.setSpeciesTextureDefault('pacificdogwood','bark','not-assigned'));count++;
S.remapSpeciesTextures('Bark','Trunks');saved=S.readSpeciesTextureAssignments();ok(saved.pacificdogwood.bark.variants.every(v=>v.setId.startsWith('Trunks/'))&&saved.pacificdogwood.bark.defaultSetId==='Trunks/smooth','folder moves remap every variant and default');
S.removeSpeciesTextureVariant('pacificdogwood','bark','Trunks/rough');saved=S.readSpeciesTextureAssignments();ok(saved.pacificdogwood.bark.variants.length===2&&saved.pacificdogwood.bark.defaultSetId==='Trunks/smooth','unassign nondefault keeps default');
S.removeSpeciesTextureVariant('pacificdogwood','bark','Trunks/smooth');saved=S.readSpeciesTextureAssignments();ok(saved.pacificdogwood.bark.defaultSetId==='Trunks/dogwood','unassign default uses first surviving variant');
S.removeSpeciesTextureVariant('pacificdogwood','bark','Trunks/dogwood');saved=S.readSpeciesTextureAssignments();ok(!saved.pacificdogwood.bark&&saved.pacificdogwood.leaf.variants.length===2,'last variant removes only its slot');
const corrupt=JSON.stringify({schema:2,species:{pacificdogwood:{leaf:{variants:[{setId:'x',name:'x'}],defaultSetId:'absent'}}}});storage.setItem(S.SPECIES_TEXTURE_KEY,corrupt);assert.throws(()=>S.readSpeciesTextureAssignments());count++;ok(storage.getItem(S.SPECIES_TEXTURE_KEY)===corrupt,'invalid default rejected without overwriting');disk.clear();

let cells=[],cursor=0,effects=[];
const R=require('react');const stub={...R,useState(v){const i=cursor++;if(!(i in cells))cells[i]=typeof v==='function'?v():v;return[cells[i],v=>cells[i]=typeof v==='function'?v(cells[i]):v]},useRef(v){const i=cursor++;if(!(i in cells))cells[i]={current:v};return cells[i]},useEffect(f){effects.push(f)},useMemo:f=>f(),useCallback:f=>f};
function load(entry,file,contents){eb.buildSync({...(contents?{stdin:{contents,loader:'tsx',resolveDir:path.resolve('src/components')}}:{entryPoints:[entry]}),bundle:true,platform:'node',format:'cjs',packages:'external',jsx:'automatic',loader:{'.css':'empty'},outfile:path.join(out,file)});const old=Module._load;Module._load=function(id,...a){return id==='react'?stub:old.call(this,id,...a)};try{return require(path.join(out,file)).default}finally{Module._load=old}}
const Dialog=load('src/components/AssignSpeciesTexture.tsx','dialog.cjs');let tree,assigned=[],closed=0,props={source:leaf,sets:[bark,leaf],onAssigned:m=>assigned.push(m),onClose:()=>closed++};
function render(){cursor=0;effects=[];tree=Dialog(props);return tree}
function walk(n,f){if(!n||typeof n!=='object')return;if(Array.isArray(n))return n.forEach(x=>walk(x,f));f(n);walk(n.props?.children,f)}
function text(n){if(n==null||typeof n==='boolean')return '';if(Array.isArray(n))return n.map(text).join('');return typeof n==='object'?text(n.props?.children):String(n)}
function find(f){let n;walk(tree,x=>{if(!n&&f(x))n=x});assert(n,'control not found');return n}
function select(label,value){find(n=>n.type==='select'&&n.props['aria-label']===label).props.onChange({target:{value}});render()}
function button(label){return find(n=>n.type==='button'&&text(n.props.children)===label)}
render();ok(button('Add variant').props.disabled,'no assignment before choosing species');select('Tree family','dogwood');select('Tree species','pacificdogwood');ok(text(tree).includes('Pacific Dogwood')&&!button('Add variant').props.disabled,'requested hierarchy resolves exact species');
button('Cancel').props.onClick();ok(closed===1&&storage.getItem(S.SPECIES_TEXTURE_KEY)===null,'cancel never writes');
button('Add variant').props.onClick();ok(closed===2&&assigned[0].includes('Pacific Dogwood')&&S.readSpeciesTextureAssignments().pacificdogwood.leaf.defaultSetId===leaf.id,'actual confirm persists and closes');
cells=[];render();select('Tree family','dogwood');select('Tree species','pacificdogwood');ok(text(tree).includes('Current default')&&button('Already assigned').props.disabled,'duplicate assignment visibly blocked');
props={...props,source:{...leaf,id:'Foliage/green',name:'Green leaves'}};cells=[];render();select('Tree family','dogwood');select('Tree species','pacificdogwood');button('Add variant').props.onClick();ok(S.readSpeciesTextureAssignments().pacificdogwood.leaf.variants.length===2&&S.readSpeciesTextureAssignments().pacificdogwood.leaf.defaultSetId===leaf.id,'real Add variant callback appends and keeps existing default');
render();
select('Tree family','pine');ok(find(n=>n.type==='select'&&n.props['aria-label']==='Tree species').props.value==='','family change clears stale species');
props={...props,source:{...leaf,id:'invalid',albPath:'bad.jpg'}};cells=[];render();select('Tree family','dogwood');select('Tree species','pacificdogwood');ok(button('Add variant').props.disabled&&text(tree).includes('Foliage requires'),'incompatible foliage rejected in UI');
console.log('PASS',count,'store/persistence/isolation/age/rename/failure and real React assignment dialog checks (CPU only)');