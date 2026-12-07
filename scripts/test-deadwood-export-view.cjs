// Loads every real exported deadwood pack through the same FBX/TGA path the Exported 3D view uses.
const {build}=require('esbuild'),fs=require('fs'),path=require('path');
(async()=>{const tmp=fs.mkdtempSync(path.join(path.resolve('.backups'),'export-view-'));const out=path.join(tmp,'view.cjs');
await build({entryPoints:['src/components/DeadwoodExportView.tsx'],bundle:true,platform:'node',format:'cjs',outfile:out,external:['react'],logLevel:'error'});
const v=require(out);const roots=process.argv.slice(2);let n=0,packs=0;const ok=(c,m)=>{if(!c)throw Error('FAIL '+m);n++};
for(const root of roots)for(const dir of fs.readdirSync(root)){const pack=path.join(root,dir),mf=path.join(pack,'manifest.json');if(!fs.existsSync(mf))continue;const m=JSON.parse(fs.readFileSync(mf,'utf8'));packs++;
 const models={lods:[0,1,2].map(l=>({lod:l,fbx:fs.readFileSync(path.join(pack,`${m.name}_lod${l}.fbx`)).toString('base64')})),textures:{bark:fs.readFileSync(path.join(pack,`${m.name}_bark_alb.tga`)).toString('base64'),wood:fs.readFileSync(path.join(pack,`${m.name}_wood_alb.tga`)).toString('base64')}};
 const tex={bark:v.tgaTexture(models.textures.bark),wood:v.tgaTexture(models.textures.wood)};for(const k of ['bark','wood']){ok(tex[k].image.width===1024&&tex[k].image.height===1024&&tex[k].image.data.length===1024*1024*4,m.name+' '+k+' TGA decodes 1024 RGBA')}
 for(const want of m.lods){const r=v.loadExportLod(models,want.lod,tex,true);ok(r.triangles===want.triangles,`${m.name} LOD${want.lod} triangles ${r.triangles}/${want.triangles}`);ok(r.meshes===2&&r.materials.join()==='bark,wood',m.name+' two meshes bark/wood');
  r.dimensions.forEach((d,i)=>ok(Math.abs(d-want.dimensions[i])<=Math.max(.003,want.dimensions[i]*.01),`${m.name} LOD${want.lod} axis ${i} ${d.toFixed(4)} vs ${want.dimensions[i].toFixed(4)}`));
  let mapped=0;r.root.traverse(o=>{if(o.isMesh&&o.material.map===tex[o.material.name])mapped++});ok(mapped===2,m.name+' exported textures assigned');
  const g=v.loadExportLod(models,want.lod,tex,false);let grey=0;g.root.traverse(o=>{if(o.isMesh&&!o.material.map)grey++});ok(grey===2,m.name+' untextured toggle')}}
ok(packs>=5,'at least five real packs checked');ok(v.GROUNDS.some(g=>g.deg===30&&g.axis==='y')&&v.GROUNDS.some(g=>g.deg===15&&g.axis==='x'),'slope grounds');
fs.rmSync(tmp,{recursive:true,force:true});console.log(`PASS ${n} Exported 3D view assertions across ${packs} real exported FBX packs; CPU only, no Blender or GUI`)})().catch(e=>{console.error(e.message);process.exit(1)});
