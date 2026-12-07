import {useEffect,useMemo,useRef,useState} from 'react';
import * as THREE from 'three';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {FBXLoader} from 'three/examples/jsm/loaders/FBXLoader.js';
import {TGALoader} from 'three/examples/jsm/loaders/TGALoader.js';
import type {DeadwoodExportModels} from '../types/api';

// Interactive view of the ACTUAL exported FBX LODs and albedo TGAs from the checked export-preview pack.
export function b64(s:string){const bin=atob(s),u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return u.buffer}
export function tgaTexture(s:string){const d=new TGALoader().parse(b64(s)) as unknown as {data:Uint8Array<ArrayBuffer>;width:number;height:number;flipY?:boolean};const t=new THREE.DataTexture(d.data,d.width,d.height,THREE.RGBAFormat);t.flipY=!!d.flipY;t.colorSpace=THREE.SRGBColorSpace;t.wrapS=t.wrapT=THREE.RepeatWrapping;t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;t.generateMipmaps=true;t.anisotropy=4;t.needsUpdate=true;return t}
const stub={setPath(){return stub},setCrossOrigin(){return stub},load(){return new THREE.Texture()}};
export function loadExportLod(models:DeadwoodExportModels,lod:number,textures:Partial<Record<'bark'|'wood'|'rot',THREE.Texture>>,textured:boolean){
 const entry=models.lods.find(l=>l.lod===lod);if(!entry)throw Error('Missing exported LOD '+lod);
 const manager=new THREE.LoadingManager();manager.addHandler(/\.tga$/i,stub as unknown as THREE.Loader);
 const fbx=new FBXLoader(manager).parse(b64(entry.fbx),'');
 // Blender FBX is centimetres with Y up; the app and TF3 contract are metres with Z up.
 fbx.scale.setScalar(0.01);fbx.rotation.x=Math.PI/2;
 let triangles=0;const materials=new Set<string>();let meshes=0;
 fbx.traverse(o=>{const m=o as THREE.Mesh;if(!m.isMesh)return;meshes++;const g=m.geometry;triangles+=(g.index?g.index.count:g.attributes.position.count)/3;
  const olds=Array.isArray(m.material)?m.material:[m.material];const matName=olds.map(x=>x.name).join(' ');for(const old of olds){(old as THREE.MeshPhongMaterial).map?.dispose();old.dispose()}
  const key:'bark'|'wood'|'rot'=/bark$/i.test(matName)||m.name==='bark'?'bark':/_rot(\|PN)?(\.\d+)?$/i.test(matName)||/^rot(\.\d+)?$/.test(m.name)?'rot':'wood';materials.add(key);const map=textured?textures[key]||null:null;
  // Single-sided like TF3: the hollow bore is only visible because its faces are wound toward the axis.
  m.material=new THREE.MeshStandardMaterial({name:key,map,color:map?0xffffff:key==='rot'?0x5c4a3a:0x92999c,roughness:0.88,side:THREE.FrontSide})});
 const root=new THREE.Group();root.add(fbx);root.updateMatrixWorld(true);
 const size=new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
 return {root,triangles,meshes,materials:[...materials].sort(),dimensions:[size.x,size.y,size.z]};
}
function disposeRoot(o:THREE.Object3D){o.removeFromParent();o.traverse(x=>{const m=x as THREE.Mesh;if(!m.isMesh)return;m.geometry.dispose();for(const mat of Array.isArray(m.material)?m.material:[m.material])mat.dispose()})}
export const GROUNDS=[{id:'flat',label:'Flat ground',deg:0,axis:'x'},{id:'across15',label:'15-degree slope, across',deg:15,axis:'x'},{id:'across30',label:'30-degree slope, across',deg:30,axis:'x'},{id:'along15',label:'15-degree slope, along',deg:15,axis:'y'},{id:'along30',label:'30-degree slope, along',deg:30,axis:'y'},{id:'none',label:'No ground',deg:0,axis:'x'}] as const;

export default function DeadwoodExportView({models,manifestLods}:{models:DeadwoodExportModels;manifestLods:{lod:number;triangles:number;dimensions:number[]}[]}){
 const el=useRef<HTMLDivElement>(null),st=useRef<{scene:THREE.Scene;holder:THREE.Group;ground:THREE.Mesh;camera:THREE.PerspectiveCamera;controls:OrbitControls;fit:()=>void}|null>(null),framed=useRef(false);
 const [lod,setLod]=useState(0),[ground,setGround]=useState<string>('flat'),[textured,setTextured]=useState(true),[info,setInfo]=useState(''),[err,setErr]=useState('');
 const textures=useMemo(()=>{try{return {bark:tgaTexture(models.textures.bark),wood:tgaTexture(models.textures.wood),...(models.textures.rot?{rot:tgaTexture(models.textures.rot)}:{})} as Partial<Record<'bark'|'wood'|'rot',THREE.Texture>>}catch{return {} as Partial<Record<'bark'|'wood'|'rot',THREE.Texture>>}},[models]);
 useEffect(()=>()=>{for(const t of Object.values(textures))t?.dispose()},[textures]);
 useEffect(()=>{
  const host=el.current!;const scene=new THREE.Scene();scene.background=new THREE.Color('#202c30');
  const renderer=new THREE.WebGLRenderer({antialias:true});renderer.setPixelRatio(Math.min(2,devicePixelRatio));host.appendChild(renderer.domElement);
  const camera=new THREE.PerspectiveCamera(42,1,0.01,500);camera.up.set(0,0,1);camera.position.set(5,-6,4);
  const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;
  const holder=new THREE.Group();scene.add(holder,new THREE.HemisphereLight(0xe8f0ff,0x645546,2));const sun=new THREE.DirectionalLight(0xffffff,2.4);sun.position.set(2,-4,8);scene.add(sun);
  const groundMat=new THREE.MeshStandardMaterial({color:0x5b6b55,roughness:1,transparent:true,opacity:0.72,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1});
  const groundMesh=new THREE.Mesh(new THREE.PlaneGeometry(14,14,14,14),groundMat);scene.add(groundMesh);
  const grid=new THREE.GridHelper(14,14,0x7d9095,0x3c4a4e);grid.rotation.x=Math.PI/2;groundMesh.add(grid);grid.rotation.set(Math.PI/2,0,0);grid.position.z=0.002;
  const fit=()=>{const box=new THREE.Box3().setFromObject(holder);if(box.isEmpty())return;const center=box.getCenter(new THREE.Vector3()),r=Math.max(.3,box.getSize(new THREE.Vector3()).length());controls.target.copy(center);camera.position.copy(center).add(new THREE.Vector3(.9,-1,.65).normalize().multiplyScalar(r*1.55));controls.update()};
  st.current={scene,holder,ground:groundMesh,camera,controls,fit};
  const resize=()=>{const w=host.clientWidth,h=host.clientHeight;if(!w||!h)return;renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix()};const ro=new ResizeObserver(resize);ro.observe(host);resize();
  let id=0;const loop=()=>{id=requestAnimationFrame(loop);controls.update();renderer.render(scene,camera)};loop();host.addEventListener('dblclick',fit);
  return()=>{host.removeEventListener('dblclick',fit);ro.disconnect();cancelAnimationFrame(id);controls.dispose();for(const o of [...holder.children])disposeRoot(o);grid.geometry.dispose();(grid.material as THREE.Material).dispose();groundMesh.geometry.dispose();groundMat.dispose();renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();st.current=null};
 },[]);
 useEffect(()=>{const s=st.current;if(!s)return;for(const o of [...s.holder.children])disposeRoot(o);setErr('');
  try{const r=loadExportLod(models,lod,textures,textured);s.holder.add(r.root);const want=manifestLods.find(l=>l.lod===lod);
   const match=!!want&&want.triangles===r.triangles&&r.dimensions.every((d,i)=>Math.abs(d-want.dimensions[i])<=Math.max(0.003,want.dimensions[i]*0.01));
   setInfo(`LOD ${lod} loaded from the exported FBX: ${r.triangles} triangles, ${r.materials.length} materials, ${r.dimensions.map(d=>d.toFixed(2)).join(' x ')} m${match?' (matches the export manifest)':' (does NOT match the export manifest)'}.`);
   if(!framed.current){s.fit();framed.current=true}}catch(e){setErr('Could not load exported FBX: '+String((e as Error).message))}
 },[models,lod,textures,textured,manifestLods]);
 useEffect(()=>{const s=st.current;if(!s)return;const g=GROUNDS.find(x=>x.id===ground)||GROUNDS[0];s.ground.visible=g.id!=='none';const a=THREE.MathUtils.degToRad(g.deg);s.ground.rotation.set(g.axis==='x'?a:0,g.axis==='y'?a:0,0)},[ground]);
 return <><div className="btn-row" style={{padding:'0 10px'}}>{[0,1,2].map(l=><button key={l} aria-pressed={lod===l} onClick={()=>setLod(l)}>LOD {l}</button>)}<select aria-label="Ground" value={ground} onChange={e=>setGround(e.target.value)}>{GROUNDS.map(g=><option key={g.id} value={g.id}>{g.label}</option>)}</select><label><input type="checkbox" checked={textured} onChange={e=>setTextured(e.target.checked)}/>Exported textures</label><button onClick={()=>st.current?.fit()}>Fit preview</button><span className="hint">wheel zoom / drag orbit / right-drag pan</span></div>
  <div ref={el} style={{flex:1,minHeight:220,overflow:'hidden'}}/>
  {err?<p role="alert" style={{color:'var(--warn)',padding:'4px 8px'}}>{err}</p>:<p className="hint" style={{padding:'4px 8px'}}>{info} The slope ground pivots at the model origin so you can see where it floats or clips. It's a viewing aid, not TF3 terrain.</p>}</>;
}
