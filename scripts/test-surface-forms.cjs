// CPU regression: real builder and real React panel callbacks, API calls intercepted (no generation).
const fs=require('fs'),path=require('path'),eb=require('esbuild'),assert=require('node:assert/strict'),Module=require('module');
const out=path.resolve('.backups/surface_forms_tests');fs.mkdirSync(out,{recursive:true});
function bundle(entry,name,plugins=[]){const f=path.join(out,name);let input={entryPoints:[entry]};if(plugins.length){let contents=fs.readFileSync(entry,'utf8').replace(/\r\n/g,'\n');const marker='  return (\n    <div ref={pageRef}';assert(contents.includes(marker));contents=contents.replace(marker,'  globalThis.__textureTest = { generate, currentSettings, applyPreset, chooseModel, setModels, setRockAnd, setSubject, setRockExtra, rock, rockEdited, subject, promptOut, modelArgs, presetKey, isKlein, negative, setCur, useCurrentAsReference, resultRef, refSel, refImage, setRefSel, setShapeSel, shapeSel, seed, working };\n'+marker);input={stdin:{contents,loader:'tsx',resolveDir:path.resolve(path.dirname(entry))}}}eb.buildSync({...input,bundle:true,platform:'node',format:'cjs',packages:'external',jsx:'automatic',outfile:f});return require(f);} 
const B=bundle('src/lib/rockSurfacePrompt.ts','builder.cjs'),S=bundle('src/lib/texgenSettings.ts','settings.cjs');
const cases=[];let checks=0;const ok=(v,msg)=>{assert(v,msg);checks++};
const forbidden=/fossil|pitt|vesicle|garnet|vein|lichen|moss|cross-bedding|conchoidal/i;
for(const [cls,types] of Object.entries(B.ROCK_TYPES))for(const type of Object.keys(types))for(const form of B.ROCK_FORMS){
 const r=B.changeRockForm({...B.ROCK_DEFAULT,cls,type},form);
 for(const klein of [false,true]){const text=B.buildRock(r,klein);ok(!forbidden.test(text),`${type}/${form} has no unselected decoration: ${text}`);ok(text.includes(type),'material retained');cases.push({text:klein?text:`${text}, ${B.ROCK_CAMERA}`,klein,n:B.rockClipTokens(`${text}, ${B.ROCK_CAMERA}`)});}
}
for(const d of B.ROCK_DETAILS)for(const klein of [false,true]){
 const r={...B.ROCK_DEFAULT,cls:'Sedimentary',type:'limestone',details:[d]},text=B.buildRock(r,klein);ok(!B.compileRock(r,klein).dropped.includes(d),'single optional detail fits');ok(text!==B.buildRock({...r,details:[]},klein),'detail changes prompt');
}
for(const cls of Object.keys(B.ROCK_TYPES))for(const type of Object.keys(B.ROCK_TYPES[cls]))for(const form of B.ROCK_FORMS){
 const r=B.changeRockForm({...B.ROCK_DEFAULT,cls,type,c1:'red-brown',c2:'purple-grey',details:B.ROCK_DETAILS,cond:B.ROCK_CONDITIONS,fragmentSize:'mixed',angularity:'subangular',coverage:'dense',soil:'abundant',region:['water-weathered surface','frost-weathered surface']},form);
 for(const klein of [false,true]){const c=B.compileRock(r,klein),text=klein?c.text:`${c.text}, ${B.ROCK_CAMERA}`;if(!klein)ok(B.rockClipTokens(text)<=75,'bounded content tokens');cases.push({text,klein,n:B.rockClipTokens(text)});}
}
const full={...B.ROCK_DEFAULT,form:'scree',details:['fossils','pitting'],fragmentSize:'mixed',angularity:'angular',coverage:'dense',soil:'trace'};
const norm=S.normalizeTexgenSettings({preset:'rock',subject:B.buildRock(full,false),seed:42,rockBuilder:full,rockExtra:'custom detail'});
ok(JSON.stringify(norm.rockBuilder)===JSON.stringify(full),'settings retain chip state');ok(norm.rockExtra==='custom detail','extra details retained');ok(!B.buildRock(B.changeRockForm(full,'bedrock'),true).includes('between stones'),'bedrock clears hidden scree settings');ok(B.normalizeRockState({cls:'bad',type:'bad',details:['bad'],form:'bad'}).type==='granite','invalid state safe');
// Hook harness runs the production component and its actual onClick/onChange/generate/save-settings callbacks.
let slots=[],cursor=0,restoreFn=null;const React=require('react');const stub={...React,useState(v){const i=cursor++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x}]},useRef(v){const i=cursor++;if(!(i in slots))slots[i]={current:v};return slots[i]},useMemo:f=>f(),useEffect:f=>{if(f.toString().includes('normalizeTexgenSettings(initial)'))restoreFn=f}};
const calls=[];global.localStorage={getItem:()=>null,setItem:()=>{}};global.window={rockStudio:{texgenRun:async(cmd,args)=>{calls.push({cmd,args});return {ok:false,error:'CPU test intercept; no model loaded'}}},addEventListener:()=>{},removeEventListener:()=>{}};
const old=Module._load;Module._load=function(id,...args){return id==='react'?stub:old.call(this,id,...args)};
const expose={name:'expose-test-callbacks',setup(b){b.onLoad({filter:/TextureGenPanel\.tsx$/},args=>{let contents=fs.readFileSync(args.path,'utf8');const marker='  return (\n    <div ref={pageRef}';assert(contents.includes(marker));contents=contents.replace(marker,'  globalThis.__textureTest = { generate, currentSettings, applyPreset, chooseModel, setModels, setRockAnd, setSubject, setRockExtra, rock, rockEdited, subject, promptOut, modelArgs, presetKey, isKlein, negative, setCur, useCurrentAsReference, resultRef, refSel, refImage, setRefSel, setShapeSel, shapeSel, seed, working };\n'+marker);return {contents,loader:'tsx',resolveDir:path.dirname(args.path)}})}};
let Panel;try{Panel=bundle('src/components/TextureGenPanel.tsx','panel.cjs',[expose]).default}finally{Module._load=old}
let props={collectionDir:'CPU-only'},tree;
function render(){cursor=0;tree=Panel(props);return global.__textureTest}
function walk(n,fn){if(!n||typeof n!=='object')return;if(Array.isArray(n)){n.forEach(x=>walk(x,fn));return}fn(n);walk(n.props?.children,fn)}
function text(n){if(n==null||typeof n==='boolean')return '';if(Array.isArray(n))return n.map(text).join('');if(typeof n==='string'||typeof n==='number')return String(n);return text(n.props?.children)}
function clickRow(label,item){let row;walk(tree,n=>{if(n.type==='div'&&Array.isArray(n.props.children)&&text(n.props.children[0])===label)row=n});assert(row,`row ${label}`);let chip;walk(row,n=>{if(text(n.props?.children)===item&&typeof n.props?.onClick==='function')chip=n});assert(chip,`chip ${label}/${item}`);assert(!chip.props.disabled,`${item} enabled`);chip.props.onClick();return render()}
(async()=>{
 let t=render();t.setModels({ok:true,useCases:{surface:{suggested:'sd15'},foliage:{suggested:'flux2-klein-4b'}},models:[{id:'sd15',runner:'sd15',installed:true},{id:'flux2-klein-4b',runner:'klein',installed:true}]});t=render();t.applyPreset('rock');t=render();t.setRockAnd({...t.rock,cls:'Sedimentary',type:'limestone'});t=render();ok(!forbidden.test(t.promptOut),'actual limestone default clean');
 for(const detail of ['fossils','pitting']){t.setRockAnd({...t.rock,details:[...t.rock.details,detail]});t=render();ok(t.subject.includes(detail==='fossils'?'fossil fragments':'pitted surface'),'real callback adds detail');t.setRockAnd({...t.rock,details:t.rock.details.filter((d)=>d!==detail)});t=render();ok(!forbidden.test(t.promptOut),'real callback removes detail');}
 t.setRockAnd(B.changeRockForm({...t.rock,fragmentSize:'mixed',angularity:'angular',coverage:'dense',soil:'trace'},'scree'));t=render();ok(t.promptOut.includes('limestone scree'),'limestone scree built');ok(t.promptOut.includes('trace soil between stones'),'scree soil assembled');
 for(const model of ['sd15','flux2-klein-4b','sd15']){t.chooseModel(model);t=render();ok(!t.rockEdited,'model switch preserves editable chips');await t.generate(42,0);t=render();const call=calls.filter(x=>x.cmd==='generate').at(-1);ok(call.args.prompt===t.promptOut,'actual Generate payload matches visible assembly');ok(call.args.seed===42,'seed unchanged');if(model.startsWith('flux'))ok(call.args.negative===undefined,'Klein receives no negative');cases.push({text:call.args.prompt,klein:t.isKlein,n:B.rockClipTokens(call.args.prompt)});}
 t.setRockExtra('custom detail');t=render();const saved=t.currentSettings(42,false);ok(saved.rockExtra==='custom detail','actual Save preserves extras');ok(saved.rockBuilder.form==='scree','actual Save preserves form');
 props={...props,initial:saved,initialKey:1};render();restoreFn();t=render();ok(!t.rockEdited&&t.rock.form==='scree','actual restore preserves editable chips');ok(t.promptOut.includes('custom detail'),'actual restore retains extra details');
 t.setRockAnd(B.changeRockForm(t.rock,'bedrock'));t=render();ok(!t.subject.includes('soil between stones')&&!t.rock.soil&&!t.rock.fragmentSize,'real form change clears hidden fragment fields');
 t.setSubject('manual limestone wording');t=render();ok(t.rockEdited,'manual edit protected');const oldSubject=t.subject;t.setRockAnd({...t.rock,details:['fossils']});t=render();ok(t.subject===oldSubject,'chips cannot overwrite manual edits');
 props={...props,initial:{preset:'rock',subject:'legacy fossil texture exactly as saved',seed:55},initialKey:2};render();restoreFn();t=render();ok(t.subject==='legacy fossil texture exactly as saved','legacy prompt preserved byte-for-byte');ok(t.rockExtra===undefined||!t.promptOut.includes('custom detail'),'legacy restore clears unrelated extra text');
 for(const [preset,term] of [['sand','shell fragments'],['ground','small twigs'],['cobble','sand between stones']]){
  t.applyPreset(preset);t=render();ok(!t.promptOut.includes(term),'general surface default has no optional '+term);
 }
 t.applyPreset('rock');t=render();t.setRockAnd({...t.rock,cond:['mossy']});t=render();ok(!t.negative.includes('moss'),'moss condition not opposed by hidden preset exclusion');ok(t.subject.includes('mossy'),'moss condition is opt-in on the positive prompt');t.setRockAnd({...t.rock,cond:[]});t=render();ok(!t.subject.includes('mossy'),'clearing the moss condition removes it');
 for(const preset of ['sand','tree_moss','rock']){t.applyPreset(preset);t=render();if(preset==='rock'){ok(!forbidden.test(t.promptOut),'preset reset clears details');ok(!t.rock.details.length&&t.rock.form==='bedrock','reset clears builder state');}}
 // Actual action, payload, save/restore and compatibility tests: no model or GPU.
 t.applyPreset('rock');t=render();t.setRockAnd({...t.rock,cls:'Sedimentary',type:'dolomite'});t=render();
 ok(t.subject.includes('dolomite')&&!forbidden.test(t.subject),'Dolomite is neutral and selectable');
 for(const id of ['sd15','flux2-klein-4b']){t.chooseModel(id);t=render();await t.generate(321,0);t=render();ok(calls.at(-1).args.prompt.includes('dolomite'),'both runners receive Dolomite');}
 const oldRun=window.rockStudio.texgenRun;window.rockStudio.texgenRun=async(cmd,args)=>{if(cmd==='useAsReference'){calls.push({cmd,args});return {ok:true,path:'C:/CPU-only/texture-references/stable.png'}}return oldRun(cmd,args)};
 const result={seam:{ok:true,ratio:0,detail:{vertical:{dE:0},horizontal:{dE:0}},segments:{vertical:[],horizontal:[]}},maps:{},seed:321,gen:'old',albedo:{png:'C:/CPU-only/texgen-work/v321/albedo.png'},urls:{albedo:'data:test'},info:'current image'};
 t.setCur(result);t.setShapeSel({mode:'custom',path:'shape-stays.png'});t=render();const before=t.seed,subject=t.subject,nb=calls.filter(x=>x.cmd==='generate').length;
 await t.useCurrentAsReference();t=render();ok(t.resultRef.seed===321&&t.refSel.path.endsWith('stable.png'),'current result copied and selected');
 ok(t.seed===before&&t.subject===subject&&calls.filter(x=>x.cmd==='generate').length===nb,'reference action never changes seed/prompt or auto-generates');
 ok(t.shapeSel.path==='shape-stays.png','look reference does not replace shape guide');
 await t.generate(321,0);t=render();const guided=calls.filter(x=>x.cmd==='generate').at(-1).args;ok(guided.reference.endsWith('stable.png'),'actual Klein Generate uses stable snapshot');ok(guided.sub.startsWith('v321_ref_'),'reference-led generation uses a new output directory, preserving the source result');ok(guided.extraReferences[0]==='shape-stays.png','shape guide still sent');
 const withRef=t.currentSettings(321,false);ok(withRef.resultReference.path.endsWith('stable.png'),'Save retains immutable reference');
 props={...props,initial:withRef,initialKey:3};render();restoreFn();t=render();ok(t.resultRef.path.endsWith('stable.png')&&t.refSel.mode==='custom','restore reinstates snapshot');
 t.chooseModel('sd15');t=render();let action;walk(tree,n=>{if(n.type==='button'&&text(n.props.children)==='Use as reference')action=n});ok(action.props.disabled,'unsupported SD tiled-surface reference action disabled');
 const count=calls.length;await t.useCurrentAsReference();ok(calls.length===count,'unsupported runner cannot silently accept a no-op reference');
 t.applyPreset('rock');t=render();ok(!t.resultRef&&!t.refImage&&t.refSel.mode==='default','preset reset clears prior result reference');
 props={...props,initial:{preset:'rock',subject:'legacy neutral',seed:55},initialKey:4};render();restoreFn();t=render();ok(!t.resultRef&&!t.refImage&&t.refSel.mode==='default','legacy restore does not inherit prior reference');
 fs.writeFileSync(path.join(out,'token_cases.json'),JSON.stringify(cases));console.log(`PASS ${checks} builder/state/actual panel callback assertions; ${cases.length} final prompts saved for exact tokenizer checks. No app, models, Blender or production files used.`);
})().catch(e=>{console.error(e);process.exitCode=1});
