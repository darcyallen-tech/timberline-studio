// 0.1.83: Snags tab + Pole/Conifer/Broadleaf chips. Renders the actual DeadwoodWorkspace JSX (mocked hooks, CPU only).
const fs=require('fs'),path=require('path'),assert=require('assert/strict'),Module=require('module'),eb=require('esbuild');let count=0;const ok=(v,m)=>{assert(v,m);count++};
const tmp=fs.mkdtempSync(path.join(path.resolve('.backups'),'snags-ui-'));let cells=[],cursor=0;const R=require('react'),stub={...R,useState(v){const i=cursor++;if(!(i in cells))cells[i]=typeof v==='function'?v():v;return [cells[i],v=>{cells[i]=typeof v==='function'?v(cells[i]):v}]},useRef(v){const i=cursor++;if(!(i in cells))cells[i]={current:v};return cells[i]},useEffect:()=>{},useMemo:f=>f()};
global.localStorage={getItem:()=>null,setItem(){}};global.window={rockStudio:{deadwoodList:async()=>[]}};
// App + main process wiring (source level: App.tsx is too large to render headless).
const app=fs.readFileSync('src/App.tsx','utf8'),main=fs.readFileSync('electron/main.cjs','utf8');
ok(/GENERATIVE_CATEGORIES\s*=\s*new Set\(\[[^\]]*'Snags'/.test(main),'main: Snags is a generative category (no "soon" badge)');
ok(app.includes("'Snags'")&&/kind=\{activeCategory === 'Snags' \? 'snags' : 'logs'\}/.test(app.replace(/\s+/g,' ')),'App routes the Snags tab to DeadwoodWorkspace kind="snags"');
ok(/activeCategory === 'Logs' \|\| activeCategory === 'Snags'/.test(app.replace(/\s+/g,' ')),'App renders the deadwood workspace for Logs and Snags');
let code=fs.readFileSync('src/components/DeadwoodWorkspace.tsx','utf8'),at=code.indexOf(' return <><div className="left-stack">');assert(at>0);code=code.slice(0,at)+'globalThis.__dead={p,update,setP,setSaved,defaultPrefix};\n'+code.slice(at);
eb.buildSync({stdin:{contents:code,loader:'tsx',resolveDir:path.resolve('src/components')},bundle:true,platform:'node',format:'cjs',packages:'external',jsx:'automatic',outfile:path.join(tmp,'panel.cjs'),logLevel:'error'});
const old=Module._load;Module._load=function(id,...a){return id==='react'?stub:old.call(this,id,...a)};let Panel;try{Panel=require(path.join(tmp,'panel.cjs')).default}finally{Module._load=old}
let props,tree;const render=()=>{cursor=0;tree=Panel(props);return global.__dead};const fresh=kind=>{cells=[];props={nav:null,collectionDir:null,blenderPath:'',sets:[],onStatus:()=>{},...(kind?{kind}:{})};return render()};
const kids=e=>{const c=e?.props?.children;return (Array.isArray(c)?c.flat(Infinity):[c]).filter(x=>x!=null&&x!==false&&x!==true&&x!=='')};
const text=e=>typeof e==='string'||typeof e==='number'?String(e):e&&e.props?kids(e).map(text).join(''):'';
const walk=(e,f)=>{if(!e||typeof e!=='object')return;if(Array.isArray(e)){for(const x of e)walk(x,f);return}f(e);for(const k of kids(e))walk(k,f)};
const find=pred=>{const r=[];walk(tree,e=>{if(pred(e))r.push(e)});return r};
const button=label=>find(e=>e.type==='button'&&text(e)===label)[0];const has=s=>text({props:{children:tree}}).includes(s);const label=l=>find(e=>e.props?.['aria-label']===l)[0];
const legacy={mode:'snag',form:'natural',seed:42,diameter:0.6,snagHeight:9,taper:0.3,rootFlare:0.35,branchCount:3,branchLength:0.5,breakRoughness:0.7,endB:'broken',lean:4};
(async()=>{try{
 // Logs tab: Log + Stump only.
 let t=fresh();ok(has('Logs & Stumps')&&!has('Logs, Stumps'),'Logs header no longer mentions snags');ok(!!button('Log')&&!!button('Stump'),'Logs tab has Log and Stump');ok(!button('Snag')&&!button('Conifer')&&!button('Pole'),'Logs tab has no Snag button or snag chips');ok(t.p.mode==='log','Logs tab starts on a log');
 t=fresh('logs');ok(!button('Snag'),'explicit kind="logs" has no Snag button');
 // Legacy saved snag loads in the Logs tab (as a Pole, labelled legacy).
 t.setSaved([{name:'pnw_snag_001',params:legacy},{name:'pnw_log_natural_001',params:{mode:'log',form:'natural'}}]);t=render();const sel=label('Load saved settings');ok(!!sel,'saved-settings picker shows');ok(text(sel).includes('pnw_snag_001 (legacy snag)')&&text(sel).includes('pnw_log_natural_001'),'Logs picker lists logs and labels legacy snags');
 sel.props.onChange({target:{value:'pnw_snag_001'}});t=render();ok(t.p.mode==='snag'&&t.p.snagType==='pole'&&t.p.snagHeight===9&&t.p.seed===42,'legacy snag settings load as a Pole with their values');ok(has('Legacy snag settings loaded'),'legacy note shown');ok(t.defaultPrefix==='tl_snag','legacy Pole keeps the snag name');ok(!!button('Saw-cut'),'legacy snag keeps the old form presets');ok(has('Snapped branch stubs'),'legacy snag keeps the old stub controls');
 button('Log').props.onClick();t=render();ok(t.p.mode==='log'&&!has('Legacy snag settings loaded'),'can switch a legacy snag back to Log');
 // Snags tab.
 t=fresh('snags');ok(has('Snags')&&!has('Logs & Stumps'),'Snags header');ok(!button('Log')&&!button('Stump'),'Snags tab has no Log/Stump');ok(['Pole','Conifer','Broadleaf'].every(l=>!!button(l)),'Pole / Conifer / Broadleaf chips');
 ok(t.p.mode==='snag'&&t.p.snagType==='conifer','Snags tab starts on Conifer');ok(button('Conifer').props['aria-pressed']===true&&button('Pole').props['aria-pressed']===false,'Conifer chip pressed');ok(t.defaultPrefix==='tl_snag_conifer','conifer prefix');
 ok(!!label('Snag top')&&!has('Form presets')&&!button('Hollow')&&!has('Main limbs'),'conifer: top select, no form presets / hollow / limb count');['Branch density','Branch length','Broken branches','Twist / spiral grain','Bark sloughing','Knot swellings','Crooked character','Lean (degrees)','Root flare','Ground sink','Snag height (m)','Diameter (m)'].forEach(s=>ok(has(s),`conifer control: ${s}`));
 ok(!find(e=>e.type==='label'&&text(e).startsWith('Top ')&&e.key==='endB').length,'no pole top select for conifer');
 label('Snag top').props.onChange({target:{value:'candelabra'}});t=render();ok(t.p.topType==='candelabra','top select changes topType');
 button('Broadleaf').props.onClick();t=render();ok(t.p.snagType==='broadleaf'&&t.defaultPrefix==='tl_snag_broadleaf','Broadleaf chip + prefix');ok(has('Main limbs')&&!!label('Broken crown')&&!label('Snag top'),'broadleaf: limb count + broken crown, no conifer top select');
 ok(!!label('Broadleaf top')&&t.p.broadleafTop==='fork','0.1.85 broadleaf: Top select, Fork by default (leader is opt-in)');label('Broadleaf top').props.onChange({target:{value:'leader'}});t=render();ok(t.p.broadleafTop==='leader','broadleaf top select picks the broken leader');label('Broadleaf top').props.onChange({target:{value:'fork'}});t=render();
 label('Broken crown').props.onChange({target:{checked:true}});t=render();ok(t.p.brokenCrown===true,'broken crown toggles');
 const before={...t.p};button('Pole').props.onClick();t=render();ok(t.p.snagType==='pole'&&t.defaultPrefix==='tl_snag','Pole chip + tl_snag prefix');ok(t.p.endB==='broken'&&t.p.taper>=0.3&&t.p.branchCount===(before.branchCount||3)&&t.p.branchLength>=0.5&&t.p.breakRoughness>=0.7,'Pole applies the old Snag preset');ok(has('Form presets')&&has('Snapped branch stubs')&&!has('Main limbs')&&!label('Snag top'),'Pole shows the old pole controls');
 button('Conifer').props.onClick();t=render();ok(t.p.snagType==='conifer'&&!has('Form presets'),'back to Conifer');
 // Snags picker lists only snags.
 t.setSaved([{name:'pnw_snag_001',params:legacy},{name:'pnw_log_natural_001',params:{mode:'log',form:'natural'}},{name:'pnw_snag_broadleaf_001',params:{...legacy,snagType:'broadleaf'}}]);t=render();const s2=text(label('Load saved settings'));ok(s2.includes('pnw_snag_001')&&s2.includes('pnw_snag_broadleaf_001')&&!s2.includes('pnw_log')&&!s2.includes('(legacy snag)'),'Snags picker lists only snags');
 label('Load saved settings').props.onChange({target:{value:'pnw_snag_broadleaf_001'}});t=render();ok(t.p.snagType==='broadleaf'&&button('Broadleaf').props['aria-pressed']===true,'saved broadleaf loads and presses its chip');
 console.log('PASS',count,'Snags tab / type chips / legacy-load assertions on the actual DeadwoodWorkspace JSX plus App/main wiring; mocked hooks, CPU only');
}finally{fs.rmSync(tmp,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
