// 0.1.82: Hollow chip in the Form presets row. Renders the actual DeadwoodWorkspace JSX (mocked hooks, CPU only) and clicks the real chip.
const fs=require('fs'),path=require('path'),assert=require('assert/strict'),Module=require('module'),eb=require('esbuild');let count=0;const ok=(v,m)=>{assert(v,m);count++};
const tmp=fs.mkdtempSync(path.join(path.resolve('.backups'),'hollow-ui-'));let cells=[],cursor=0;const R=require('react'),stub={...R,useState(v){const i=cursor++;if(!(i in cells))cells[i]=typeof v==='function'?v():v;return [cells[i],v=>{cells[i]=typeof v==='function'?v(cells[i]):v}]},useRef(v){const i=cursor++;if(!(i in cells))cells[i]={current:v};return cells[i]},useEffect:()=>{},useMemo:f=>f()};
global.localStorage={getItem:()=>null,setItem(){}};global.window={rockStudio:{deadwoodList:async()=>[]}};
let code=fs.readFileSync('src/components/DeadwoodWorkspace.tsx','utf8'),at=code.indexOf(' return <><div className="left-stack">');assert(at>0);code=code.slice(0,at)+'globalThis.__dead={p,update,setForm};\n'+code.slice(at);
eb.buildSync({stdin:{contents:code,loader:'tsx',resolveDir:path.resolve('src/components')},bundle:true,platform:'node',format:'cjs',packages:'external',jsx:'automatic',outfile:path.join(tmp,'panel.cjs'),logLevel:'error'});
const old=Module._load;Module._load=function(id,...a){return id==='react'?stub:old.call(this,id,...a)};let Panel;try{Panel=require(path.join(tmp,'panel.cjs')).default}finally{Module._load=old}
const props={nav:null,collectionDir:null,blenderPath:'',sets:[],onStatus:()=>{}};let tree;const render=()=>{cursor=0;tree=Panel(props);return global.__dead};
const kids=e=>{const c=e?.props?.children;return (Array.isArray(c)?c.flat(Infinity):[c]).filter(x=>x!=null&&x!==false&&x!==true&&x!=='')};
const text=e=>typeof e==='string'||typeof e==='number'?String(e):e&&e.props?kids(e).map(text).join(''):'';
const walk=(e,f,parent=null)=>{if(!e||typeof e!=='object')return;if(Array.isArray(e)){for(const x of e)walk(x,f,parent);return}f(e,parent);for(const k of kids(e))walk(k,f,e)};
const find=pred=>{const r=[];walk(tree,(e,p)=>{if(pred(e))r.push({e,p})});return r};
const chipRow=()=>find(e=>e.type==='div'&&e.props.className==='btn-row'&&kids(e).some(k=>k.type==='button'&&text(k)==='Saw-cut'))[0];
const chip=()=>{const r=chipRow();return r&&kids(r.e).find(k=>k.type==='button'&&text(k)==='Hollow')};
const controlsDirectlyUnderChips=()=>{const r=chipRow(),sib=kids(r.p),i=sib.indexOf(r.e),next=sib[i+1];return !!next&&next.type==='div'&&next.props.className==='hollow-controls'};
(async()=>{try{
 let t=render();ok(t.p.hollow===false,'hollow off by default');const c0=chip();ok(!!c0,'Hollow chip is in the Form presets chip row');ok(c0.props['aria-pressed']===false,'chip shows unpressed while hollow is off');
 ok(!find(e=>e.props?.className==='hollow-controls').length,'hollow controls hidden while off');ok(!find(e=>text(e)==='Hollow / decayed core'&&e.props?.className==='section-title').length,'old section near Ground sink removed');
 const before={...t.p};c0.props.onClick();t=render();ok(t.p.hollow===true,'clicking the chip turns hollow on');ok(['form','endA','endB','knotStrength','crookedness','branchCount','breakRoughness','mode'].every(k=>t.p[k]===before[k]),'chip changes nothing else (form, ends, presets)');
 ok(chip().props['aria-pressed']===true,'chip pressed while hollow is on');ok(controlsDirectlyUnderChips(),'hollow controls render directly under the chip row');
 const ctl=find(e=>e.props?.className==='hollow-controls')[0].e,ct=text(ctl);ok(['Open ends','Hollow amount','Rot amount','Bore roughness','Real inner wall'].every(s=>ct.includes(s)),'open ends, amount, rot, roughness and hint present');ok(!ct.includes('Bore depth'),'bore depth hidden for a through-bore');
 ok(find(e=>e.props?.['aria-label']==='Open ends').length===1&&find(e=>text(e).startsWith('Rot amount')&&e.type==='div').length===1,'controls not duplicated');
 t.update({hollowEnds:'a'});t=render();ok(text(find(e=>e.props?.className==='hollow-controls')[0].e).includes('Bore depth (fraction of length)'),'bore depth shown for one open end');
 t.setForm('natural');t=render();ok(t.p.hollow===true&&t.p.form==='natural','picking a form preset keeps hollow');t.setForm('knotted');t=render();ok(t.p.hollow===true,'knotted keeps hollow');t.setForm('sawn');t=render();ok(t.p.hollow===true,'saw-cut keeps hollow');
 t.update({mode:'stump'});t=render();ok(t.p.hollow===true&&!!chip()&&controlsDirectlyUnderChips(),'stump keeps hollow, chip and controls');ok(text(find(e=>e.props?.className==='hollow-controls')[0].e).includes('Stumps are hollow from the top'),'stump hint replaces open-ends');
 t.update({mode:'log'});t=render();chip().props.onClick();t=render();ok(t.p.hollow===false&&!find(e=>e.props?.className==='hollow-controls').length,'second click turns hollow off and hides controls');chip().props.onClick();t=render();
 t.setForm('driftwood');t=render();ok(t.p.form==='driftwood'&&t.p.hollow===false&&!chip()&&!find(e=>e.props?.className==='hollow-controls').length,'driftwood hides chip/controls and clears hollow as before');
 t.setForm('natural');t=render();t.update({hollow:true});t=render();t.update({mode:'snag'});t=render();ok(!chip()&&!find(e=>e.props?.className==='hollow-controls').length,'snag shows no Hollow chip');
 console.log('PASS',count,'Hollow chip / form-preset independence / controls-under-chips assertions on the actual DeadwoodWorkspace JSX; mocked hooks, CPU only');
}finally{fs.rmSync(tmp,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
