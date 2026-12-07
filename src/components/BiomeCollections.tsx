import { useCallback, useEffect, useMemo, useState } from 'react';
import TextureBrowser, { SetThumb } from './TextureBrowser';
import BiomePreviewer, { LayerTileField } from './BiomePreviewer';
import { BIOME_FEATURES, biomeUsers, checklist, starterSlots, type BiomeCollection, type BiomeSlot, type BiomeState } from '../lib/biomes';
import type { TextureSetInfo } from '../types/api';
import './biomes.css';
type Props = { refreshKey?: number; initialCollectionId?: string; projectDir?: string | null; onGenerate: (slot: BiomeSlot, collection: BiomeCollection, candidate?: TextureSetInfo, affectedBiomes?: {id:string;name:string}[]) => void; onStatus: (message: string, tone?: 'ok'|'busy'|'err'|'idle') => void };
type Form = 'create'|'add'|'edit'|'share'|'assign'|'copy'|null;
type DraftSlot = { role: string; label: string };
export default function BiomeCollections({refreshKey=0,initialCollectionId,projectDir,onGenerate,onStatus}: Props) {
 const api=window.rockStudio;
 const scope=typeof projectDir==='string'&&projectDir?{projectDir}:{};
 const [state,setState]=useState<BiomeState|null>(null),[sets,setSets]=useState<TextureSetInfo[]>([]),[active,setActive]=useState(initialCollectionId||'general');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[query,setQuery]=useState(''),[missingOnly,setMissingOnly]=useState(false),[showPreview,setShowPreview]=useState(true);
 const [form,setForm]=useState<Form>(null),[selected,setSelected]=useState<BiomeSlot|null>(null),[name,setName]=useState(''),[role,setRole]=useState(''),[target,setTarget]=useState('');
 const [features,setFeatures]=useState<string[]>([]),[chosen,setChosen]=useState<string[]>([]),[draft,setDraft]=useState<DraftSlot[]>(()=>starterSlots());
 const [confirm,setConfirm]=useState<{title:string;body:string;run:()=>Promise<void>}|null>(null);
 const refresh=useCallback(async()=>{if(projectDir===null)return;try{const r=await api.biomeRun('get',scope);if(!r.ok||!r.state)throw Error(r.error||'Could not load biome collections');setState(r.state);setSets(r.sets||[]);setError('')}catch(e){setError(String((e as Error).message||e))}},[api,projectDir]);
 useEffect(()=>{void refresh()},[refresh,refreshKey]);
 async function change(command:string,args:Record<string,unknown>={}) {
  if(!state||busy||projectDir===null)return;setBusy(true);setError('');
  try{const r=await api.biomeRun(command,{...scope,...args,revision:state.revision});if(!r.ok||!r.state)throw Error(r.error||'Could not save biome collections');setState(r.state);setSets(r.sets||[]);if(!r.cancelled){setForm(null);setConfirm(null);onStatus('Biome checklist saved. No mod files changed.','ok')}return r.state}
  catch(e){const message=String((e as Error).message||e);setError(message);onStatus(message,'err')}
  finally{setBusy(false)}
 }
 const collection=state?.collections.find(c=>c.id===active)||state?.collections[0];
 const setById=useMemo(()=>new Map(sets.map(s=>[s.id,s])),[sets]);
 const rows=collection?.slotIds.map(k=>state!.slots[k]).filter(Boolean)||[];
 const assigned=rows.filter(v=>v.candidateSetId&&setById.has(v.candidateSetId)).length;
 const filtered=rows.filter(v=>(!missingOnly||!v.candidateSetId||!setById.has(v.candidateSetId))&&`${v.label} ${v.role} ${v.target||''} ${setById.get(v.candidateSetId||'')?.name||''}`.toLowerCase().includes(query.toLowerCase()));
 const biomes=state?.collections.filter(c=>c.id!=='general'&&c.kind!=='inventory')||[];
 function open(kind:Form,v?:BiomeSlot){setForm(kind);setSelected(v||null);setName(kind==='create'?'':(v?.label||''));setRole(v?.role||'terrain');setTarget(v?.target||'');setChosen(collection&&collection.id!=='general'&&collection.kind!=='inventory'?[collection.id]:biomes.length?[biomes[0].id]:[]);if(kind==='create'){setFeatures([]);setDraft(starterSlots())}}
 async function assign(v:BiomeSlot,setId:string|null){
  const affected=state?biomeUsers(state,v.id):[];
  const run=async()=>{await change('assign',{slotId:v.id,setId})};
  setForm(null);if(affected.length>1)setConfirm({title:'Change a shared texture reference?',body:`This changes the candidate for ${affected.map(c=>c.name).join(', ')}. It does not install a texture or change climate rules.`,run});else await run();
 }
 const toggle=(values:string[],value:string)=>values.includes(value)?values.filter(v=>v!==value):[...values,value];
 async function exportManifest(){
  if(!collection||busy||projectDir===null)return;setBusy(true);setError('');
  try{const r=await api.biomeRun('exportManifest',{...scope,collectionId:collection.id});if(!r.ok)throw Error(r.error||'Could not export the manifest');if(r.cancelled){onStatus('Manifest export cancelled.','idle');return}onStatus(`Wrote biome manifest to ${r.manifestPath}. No mod files changed.`,'ok')}
  catch(e){const message=String((e as Error).message||e);setError(message);onStatus(message,'err')}
  finally{setBusy(false)}
 }
 function setTileSize(slotId:string,meters:number){void change('setTileSize',{slotId,tileSizeMeters:meters})}
 function applyTileSize(meters:number){if(collection)void change('setTileSize',{collectionId:collection.id,tileSizeMeters:meters,applyAll:true})}
 const updateDraft=(index:number,patch:Partial<DraftSlot>)=>setDraft(rows=>rows.map((row,i)=>i===index?{...row,...patch}:row));
 if(projectDir===null)return <section className="biome-workspace" aria-label="Biome texture collections"><div className="biome-empty">Open a project to manage its biome collections. Each project keeps its own biomes, including a General collection for textures shared inside that project.</div></section>;
 return <section className="biome-workspace" aria-label="Biome texture collections">
  <aside className="biome-sidebar">
   <h2>Biome collections</h2><button type="button" disabled={busy} onClick={()=>open('create')}>New biome collection</button>
   <button type="button" className="ghost" disabled={busy||!state} onClick={()=>void change('importInventory')}>Import climate inventory...</button>
   <p className="biome-help">Reference saved textures without copying them. Import reads a source snapshot; it never executes Lua.</p>
   <nav aria-label="Biome collections">{state?.collections.map(c=><button type="button" key={c.id} aria-pressed={collection?.id===c.id} className={collection?.id===c.id?'active':''} onClick={()=>{setActive(c.id);setQuery('');setMissingOnly(false)}}><span>{c.name}</span><small>{c.slotIds.length} slots{c.kind==='inventory'?' / source inventory':''}</small></button>)}</nav>
  </aside>
  <main className="biome-main">
   {error&&<div role="alert" className="biome-error">{error}<button type="button" onClick={()=>void refresh()}>Refresh</button></div>}
   {!state&&!error?<p>Loading collections...</p>:null}
   {collection&&<>
    <header className="biome-heading"><div><h2>{collection.name}</h2><p>{assigned} of {rows.length} candidate textures{missingOnly?' / showing unassigned or missing':''}.</p><p className="hint">Points at a library texture. It does not write the mod.</p></div><div className="biome-heading-actions">{collection.kind!=='inventory'&&collection.id!=='general'&&<button type="button" className="ghost" onClick={()=>setShowPreview(p=>!p)}>{showPreview?'Hide 3D preview':'Show 3D preview'}</button>}<button type="button" className="ghost" disabled={busy||!rows.length} onClick={()=>void exportManifest()}>Export manifest</button><button type="button" disabled={busy||collection.kind==='inventory'} onClick={()=>open('add')}>Add texture slot</button></div></header>
    <div className="biome-note">{collection.id==='general'?'General contains only slots deliberately used by every current and future biome. Nothing imported from a climate is assumed universal.':collection.note||'Your selected texture checklist. Add or remove roles to match your climate design.'}</div>
    {showPreview&&collection.kind!=='inventory'&&collection.id!=='general'&&rows.length>0&&<BiomePreviewer collectionId={collection.id} collectionName={collection.name} slots={rows} setById={setById} onSetTileSize={setTileSize} onApplyTileSize={applyTileSize}/>}
    {collection.source&&<p className="biome-source">Source snapshot: {collection.source.path}. It is not a live installation check.</p>}
    <div className="biome-toolbar"><input aria-label="Filter texture slots" placeholder="Find a surface, material or candidate..." value={query} onChange={e=>setQuery(e.target.value)}/><label><input type="checkbox" checked={missingOnly} onChange={e=>setMissingOnly(e.target.checked)}/> Needs a candidate</label><button type="button" className="ghost" disabled={busy} onClick={()=>void refresh()}>Refresh</button></div>
    {!rows.length&&<div className="biome-empty">{collection.id==='general'?'No universal slots have been confirmed. Add a General slot only for a texture you intend to use in every biome. Imported and partly shared source materials stay outside General.':'This collection has no texture slots. Add a slot for any surface your biome uses.'}</div>}
    {rows.length>0&&!filtered.length&&<p>No slots match this filter.</p>}
    <div className="biome-rows">{filtered.map(v=>{const candidate=setById.get(v.candidateSetId||''),uses=biomeUsers(state!,v.id);return <article key={v.id} className="biome-row">
     <div className="biome-slot-title"><h3>{v.label}</h3><small>{v.role}</small><span className="biome-badge">{v.scope==='all'?'General / all biomes':v.scope==='inventory'?'Read-only source inventory':'Independent biome slot'}</span><div className="biome-usage">{uses.length?`Referenced by: ${uses.map(c=>c.name).join(', ')}`:'No linked biome collections; regional coverage is not inferred.'}</div><code title={v.target||''}>{v.target||'New material target not configured'}</code>{v.scope!=='inventory'&&<LayerTileField slot={v} disabled={busy} onCommit={setTileSize}/>}{v.sourceMaterialTarget&&<code title={v.sourceMaterialTarget}>Source material (unchanged): {v.sourceMaterialTarget}</code>}{v.note&&<details><summary>Source / installation note</summary>{v.note}</details>}{v.source?.nodeNames?.length?<details><summary>Source layers ({v.source.nodeNames.length})</summary>{v.source.nodeNames.map(n=><div key={n}>{n}</div>)}</details>:null}</div>
     <div className="biome-image"><SetThumb path={v.source?.previewPath}/><small>{v.source?'Source snapshot':'No source snapshot'}</small></div>
     <div className="biome-image"><SetThumb path={candidate?.previewPath||candidate?.albPath}/><small>{candidate?candidate.name:v.candidateSetId?'Candidate missing from library':'No candidate assigned'}</small>{candidate&&<span className="hint">Candidate / install not checked</span>}</div>
     <div className="biome-actions">{v.scope==='inventory'?<button type="button" className="primary" disabled={busy||!biomes.length} onClick={()=>open('copy',v)}>Create biome slot...</button>:<>
      <button type="button" className="primary" disabled={busy} onClick={()=>open('assign',v)}>{v.candidateSetId?'Replace candidate':'Assign texture'}</button>
      <button type="button" disabled={busy} onClick={()=>onGenerate(v,collection,undefined,uses)}>Generate New</button>
      <details className="biome-more">
        <summary>More</summary>
        {candidate?.generator&&<button type="button" className="ghost" disabled={busy} onClick={()=>onGenerate(v,collection,candidate,uses)}>Tweak saved texture</button>}
        <button type="button" className="ghost" disabled={busy} onClick={()=>open('copy',v)}>Copy slot to biome...</button>
        <button type="button" className="ghost" disabled={busy} onClick={()=>open('share',v)}>{v.scope==='all'?'Make biome-specific...':'Use in every biome...'}</button>
        <button type="button" className="ghost" disabled={busy} onClick={()=>open('edit',v)}>Edit role / target</button>
        {v.candidateSetId&&<button type="button" className="ghost" disabled={busy} onClick={()=>void assign(v,null)}>Clear candidate</button>}
        {v.scope==='local'&&<button type="button" className="ghost" disabled={busy} onClick={()=>setConfirm({title:'Remove this slot from the checklist?',body:'The saved texture, source inventory and all mod files stay untouched.',run:async()=>{await change('unlink',{slotId:v.id,collectionId:collection.id})}})}>Remove slot</button>}
      </details>
     </>}</div>
    </article>})}</div>
   </>}
  </main>
  {form&&<div className="biome-modal-backdrop"><section role="dialog" aria-modal="true" aria-label={form==='create'?'New biome collection':form==='assign'?'Assign texture':form==='share'?'Universal slot scope':form==='copy'?'Create independent biome slot':form==='edit'?'Edit texture slot':'Add texture slot'} className={`biome-dialog${form==='assign'?' biome-picker':''}`}>
   <header><h2>{form==='create'?'New biome collection':form==='assign'?`Assign: ${selected?.label}`:form==='share'?`Universal scope: ${selected?.label}`:form==='copy'?`Independent slot: ${selected?.label}`:form==='edit'?'Edit texture slot':'Add texture slot'}</h2><button type="button" disabled={busy} onClick={()=>setForm(null)}>Cancel</button></header>
   {form==='assign'&&<><p>Choose a saved texture. Shared-slot changes will list affected biomes before saving. Nothing is installed.</p><TextureBrowser mode="picker" canPick={!busy} activeSetId={selected?.candidateSetId} refreshKey={refreshKey} onChanged={()=>void refresh()} onStatus={onStatus} onPick={set=>{if(selected)void assign(selected,set.id)}}/></>}
   {form==='create'&&<form onSubmit={e=>{e.preventDefault();const rows=draft.filter(row=>row.label.trim()&&row.role.trim()).map(row=>({role:row.role.trim(),label:row.label.trim()}));const seen=new Set(rows.map(row=>row.role));const roles=[...rows,...checklist(features).filter(row=>!seen.has(row.role))];void change('create',{name,features,roles}).then(s=>{const c=s?.collections.find(c=>c.name===name.trim());if(c)setActive(c.id)})}}><label>Collection name<input autoFocus value={name} maxLength={160} onChange={e=>setName(e.target.value)} required placeholder="e.g. Coastal, Desert, My custom biome"/></label><p>Starter checklist for a biome with no textures yet. Edit or remove any row. These are fill-in-the-blank slots, not engine requirements. General references still appear in every new biome.</p><div className="biome-starter">{draft.map((row,index)=><div className="biome-starter-row" key={index}><input aria-label={`Starter slot label ${index+1}`} value={row.label} maxLength={160} onChange={e=>updateDraft(index,{label:e.target.value})} /><input aria-label={`Starter slot role ${index+1}`} value={row.role} maxLength={160} onChange={e=>updateDraft(index,{role:e.target.value})} /><button type="button" aria-label={`Remove starter slot ${index+1}`} onClick={()=>setDraft(rows=>rows.filter((_,i)=>i!==index))}>Remove</button></div>)}<button type="button" onClick={()=>setDraft(rows=>[...rows,{role:'terrain',label:''}])}>Add starter slot</button></div><p>Optional feature groups add more slots. Unselected groups add nothing.</p><div className="biome-features">{BIOME_FEATURES.map(f=><label key={f.id}><input type="checkbox" checked={features.includes(f.id)} onChange={()=>setFeatures(toggle(features,f.id))}/>{f.label}</label>)}</div><p>{draft.filter(row=>row.label.trim()&&row.role.trim()).length+checklist(features).filter(row=>!draft.some(slot=>slot.role.trim()===row.role)).length} slots ready.</p><footer><button disabled={busy||!name.trim()||!draft.some(row=>row.label.trim()&&row.role.trim())&&!checklist(features).length} type="submit">Create collection</button></footer></form>}
   {(form==='add'||form==='edit')&&<form onSubmit={e=>{e.preventDefault();void change(form==='edit'?'setTarget':'addSlot',{collectionId:collection?.id,slotId:selected?.id,label:name,role,target})}}><label>Surface label<input autoFocus value={name} maxLength={160} onChange={e=>setName(e.target.value)} required/></label><label>Surface type<input value={role} maxLength={160} onChange={e=>setRole(e.target.value)} required/></label><label>Material target (optional)<input value={target} maxLength={1024} onChange={e=>setTarget(e.target.value)} placeholder="Material identifier / path, not a destination folder"/></label><p>This stores a target reference only. It never changes a climate rule or writes into a mod. A slot added to General is explicitly universal and appears in every current and future biome.</p>{selected&&<p>Affected references: {biomeUsers(state!,selected.id).map(c=>c.name).join(', ')||'General only'}.</p>}<footer><button disabled={busy||!name.trim()||!role.trim()} type="submit">Save slot</button></footer></form>}
   {form==='share'&&selected&&<form onSubmit={e=>{e.preventDefault();void change(selected.scope==='all'?'makeIndependent':'makeUniversal',{slotId:selected.id})}}>
    <p>{selected.scope==='all'?'Create a separate, independently assignable slot for every biome. Existing candidates are preserved; the universal General reference is removed.':'Use this one slot in every current and future biome, and list it in General. Existing independent slots are not removed or merged.'}</p>
    <p>Affected biomes: {biomes.map(c=>c.name).join(', ')||'Any future biome collections'}.</p>
    <p>This changes the app plan only. Live material sharing and climate rules remain untouched.</p>
    <footer><button disabled={busy} type="submit">{selected.scope==='all'?'Create independent slots':'Use in all biomes'}</button></footer>
   </form>}
   {form==='copy'&&selected&&<form onSubmit={e=>{e.preventDefault();void change('copyToBiome',{slotId:selected.id,collectionId:chosen[0]}).then(s=>{if(s)setActive(chosen[0])})}}>
    <label>Destination biome<select value={chosen[0]||''} onChange={e=>setChosen([e.target.value])}>{biomes.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    <p>This creates an independent slot with its own candidate assignment. It retains source provenance without copying texture files or changing the live mod. Configure a new game material target separately.</p>
    <footer><button disabled={busy||!chosen[0]} type="submit">Create independent slot</button></footer>
   </form>}
  </section></div>}
  {confirm&&<div className="biome-modal-backdrop"><section role="dialog" aria-modal="true" aria-label={confirm.title} className="biome-dialog"><h2>{confirm.title}</h2><p>{confirm.body}</p><footer><button type="button" disabled={busy} onClick={()=>setConfirm(null)}>Cancel</button><button type="button" disabled={busy} onClick={()=>void confirm.run()}>Confirm</button></footer></section></div>}
 </section>
}
