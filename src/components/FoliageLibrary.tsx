import { useEffect, useState } from 'react';
import type { BushLibraryEntry } from '../types/api';
function Thumb({path,revision}:{path:string|null;revision:number}) {
 const [src,setSrc]=useState<string|null>(null);
 useEffect(()=>{let live=true;setSrc(null);if(path)void window.rockStudio?.thumbAsDataUrl(path).then(s=>{if(live)setSrc(s)}).catch(()=>{});return()=>{live=false}},[path,revision]);
 return <div className="thumb">{src?<img src={src} alt="" draggable={false}/>:<span className="hint">Preview unavailable</span>}</div>;
}
export default function FoliageLibrary({entries,selected,revision,disabled,onOpen,onRefresh,onDeselect}:{entries:BushLibraryEntry[];selected:string|null;revision:number;disabled:boolean;onOpen:(name:string)=>void;onRefresh:()=>void;onDeselect:()=>void}) {
 const [query,setQuery]=useState('');const shown=entries.filter(e=>e.name.toLowerCase().includes(query.toLowerCase()));
 return <div className="panel right" style={{flex:1,minHeight:0,display:'flex',flexDirection:'column'}}>
 <div className="panel-header"><span>Library</span><button type="button" disabled={disabled} onClick={onRefresh}>Refresh</button></div>
 <input type="search" aria-label="Search foliage exports" placeholder="Search exports" value={query} onChange={e=>setQuery(e.target.value)}/>
 {selected&&<div className="hint" style={{padding:8}}>{selected}<button type="button" disabled={disabled} onClick={onDeselect}>Deselect</button></div>}
 <div className="panel-body" style={{overflow:'auto',minHeight:0}}>
 {!shown.length?<p className="hint">{entries.length?'No matching exports.':'Export foliage to see it here. Select a card to edit and update that same export.'}</p>:<div className="library-grid">{shown.map(e=><button type="button" key={e.name} className={`library-card${selected===e.name?' selected':''}`} aria-pressed={selected===e.name} disabled={disabled||!e.params} title={e.error||e.name} onClick={()=>onOpen(e.name)}>
 <Thumb path={e.thumbPath} revision={revision}/><div className="meta"><div className="name">{e.name}</div><div className="sub" style={!e.hasExport?{color:'var(--warn)'}:undefined}>{e.params?.preset??'Settings unavailable'} · {e.hasExport?'exported':'Incomplete ? needs re-export'}</div>{e.params&&<div className="card-seed">seed {e.params.seed}</div>}</div>
 </button>)}</div>}
 </div></div>;
}
