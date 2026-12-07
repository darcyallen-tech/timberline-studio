"""Shared-mesh deadwood prototype. Factory background scene only; never edits an existing blend."""
import argparse,json,sys,os,math
from pathlib import Path
import bpy
from mathutils import Vector

def main():
 a=argparse.ArgumentParser();a.add_argument('--params',required=True);a.add_argument('--out',required=True);a.add_argument('--name',required=True);args=a.parse_args(sys.argv[sys.argv.index('--')+1:])
 data=json.loads(Path(args.params).read_text(encoding='utf-8-sig'));name=args.name;out=Path(args.out)/name;out.mkdir(exist_ok=False)
 # This CLI always starts a dedicated background Blender process, never Darcy's open scene.
 for ob in list(bpy.data.objects):bpy.data.objects.remove(ob,do_unlink=True)
 bpy.context.scene.unit_settings.system='METRIC';bpy.context.scene.unit_settings.scale_length=1
 mats={};files=[]
 # Optional hollow core adds a third, per-model rot material (<name>_rot) so the Model Editor writes its own .mtl for it.
 keys=['bark','wood']+(['rot'] if any(m['material']=='rot' for lod in data['lods'] for m in lod['meshes']) else [])
 if 'rot' in keys and 'rot' not in data['images']:raise ValueError('Hollow log needs a rot texture')
 for key in keys:
  mat=bpy.data.materials.new(name+'_'+key+'|PN');mat.use_nodes=True;nodes=mat.node_tree.nodes;bs=next(n for n in nodes if n.type=='BSDF_PRINCIPLED');bs.inputs['Roughness'].default_value=0.95 if key=='rot' else 0.88
  for suffix,color in [('alb',None),('nrm',(0.5,0.5,1,1)),('mga',(0,0.12,1,1))]:
   fn=f'{name}_{key}_{suffix}.tga';fp=out/fn
   if color is None:
    source=bpy.data.images.load(data['images'][key],check_existing=False);pixels=list(source.pixels)
    if not pixels:raise ValueError('Source image has no pixels: '+data['images'][key])
    im=bpy.data.images.new(fn,source.size[0],source.size[1]);im.colorspace_settings.name=source.colorspace_settings.name;im.pixels=pixels
   else:
    im=bpy.data.images.new(fn,4,4);im.colorspace_settings.name='Non-Color';im.pixels=list(color)*16
   im.filepath_raw=str(fp);im.file_format='TARGA';im.save();files.append(fn)
   if suffix=='alb':
    tex=nodes.new('ShaderNodeTexImage');tex.image=im;mat.node_tree.links.new(tex.outputs['Color'],bs.inputs['Base Color'])
  mats[key]=mat
 report=[]
 for level,lod in enumerate(data['lods']):
  obs=[];triangles=0;allcoords=[]
  for mesh in lod['meshes']:
   me=bpy.data.meshes.new(name+'_'+mesh['material']);me.from_pydata(mesh['vertices'],[],mesh['faces']);me.update();me.materials.append(mats[mesh['material']]);uv=me.uv_layers.new(name='UVMap')
   for poly in me.polygons:
    poly.use_smooth=mesh['material'] in ('bark','rot')
    for idx in poly.loop_indices:uv.data[idx].uv=mesh['uvs'][me.loops[idx].vertex_index]
   me.normals_split_custom_set_from_vertices(mesh['normals'])
   # 0.1.65 guard: a POINT normals domain makes FBX write ByVertice normals, which the TF3 Model Editor collapses to one
   # shared normal. Blender 5.2 already stores these per corner (verified); this only matters if that ever changes.
   if me.normals_domain=='POINT':me.normals_split_custom_set([tuple(n.vector) for n in me.corner_normals])
   ob=bpy.data.objects.new(mesh['material'],me);bpy.context.collection.objects.link(ob);obs.append(ob);triangles+=len(mesh['faces']);allcoords+=mesh['vertices']
  # QA before export: finite vertices, valid triangles, positive area, source/Blender dimensions.
  if not all(math.isfinite(v) for xyz in allcoords for v in xyz):raise ValueError('Non-finite coordinates')
  for ob in obs:
   for poly in ob.data.polygons:
    if poly.area<1e-10:raise ValueError('Degenerate triangle')
  dims=[max(v[k] for v in allcoords)-min(v[k] for v in allcoords) for k in range(3)]
  bpy.ops.object.select_all(action='DESELECT')
  for ob in obs:ob.select_set(True)
  bpy.context.view_layer.objects.active=obs[0]
  fn=f'{name}_lod{level}.fbx';fp=out/fn
  bpy.ops.export_scene.fbx(filepath=str(fp),use_selection=True,object_types={'MESH'},axis_forward='-Z',axis_up='Y',apply_unit_scale=True,bake_space_transform=False,use_mesh_modifiers=True,mesh_smooth_type='FACE',use_tspace=True,add_leaf_bones=False,bake_anim=False,path_mode='RELATIVE')
  files.append(fn);expected=dims[:]
  # Reimport an independent copy and verify roundtrip dimensions/material counts before committing.
  before=set(bpy.data.objects);bpy.ops.import_scene.fbx(filepath=str(fp));imported=[o for o in bpy.data.objects if o not in before and o.type=='MESH'];coords=[o.matrix_world@v.co for o in imported for v in o.data.vertices]
  actual=[max(v[k] for v in coords)-min(v[k] for v in coords) for k in range(3)]
  if any(abs(a-b)>max(0.002,b*0.002) for a,b in zip(actual,expected)):raise ValueError('FBX dimension roundtrip mismatch')
  if len(imported)!=len(lod['meshes']):raise ValueError('FBX material/mesh count mismatch')
  entry={'lod':level,'triangles':triangles,'dimensions':dims,'roundtripDimensions':actual,'objects':len(obs),'materials':len(obs),'bytes':fp.stat().st_size}
  rot=[o for o in imported if any(s.material and s.material.name.startswith(name+'_rot') for s in o.material_slots)]
  if 'rot' in keys:
   # TF3 materials are single-sided: the reimported bore side walls must face the bore axis or the hollow looks see-through.
   if len(rot)!=1:raise ValueError('Rot material missing from reimported FBX')
   axis=0 if data['params']['mode']=='log' else 2;ob=rot[0];me=ob.data;mw=ob.matrix_world;nm=mw.to_3x3().inverted().transposed()
   vs=[mw@v.co for v in me.vertices];wall=inward=0
   for poly in me.polygons:
    n=(nm@poly.normal).normalized()
    if abs(n[axis])>0.7:continue
    pts=[vs[i] for i in poly.vertices];lo=min(q[axis] for q in pts);hi=max(q[axis] for q in pts);span=hi-lo
    ring=[q for q in vs if lo-span-1e-6<=q[axis]<=hi+span+1e-6];cen=sum(ring,Vector())/len(ring);fc=sum(pts,Vector())/len(pts);to=cen-fc;to[axis]=0
    wall+=1;inward+=1 if n.dot(to)>0 else 0
   if wall==0 or inward<wall:raise ValueError(f'Bore wall faces not all inward after FBX roundtrip ({inward}/{wall})')
   entry.update({'boreWallFaces':wall,'boreWallInward':inward,'rotMaterial':rot[0].material_slots[0].material.name.split('.')[0]})
  report.append(entry)
  for ob in list(bpy.data.objects):bpy.data.objects.remove(ob,do_unlink=True)
  for me in list(bpy.data.meshes):
   if me.users==0:bpy.data.meshes.remove(me)
 previews={}
 if data.get('preview'):
  # Render the actual reimported LOD0 FBX, not a separate procedural approximation.
  bpy.ops.import_scene.fbx(filepath=str(out/f'{name}_lod0.fbx'))
  obs=[o for o in bpy.data.objects if o.type=='MESH'];coords=[o.matrix_world@v.co for o in obs for v in o.data.vertices]
  low=Vector([min(v[k] for v in coords) for k in range(3)]);high=Vector([max(v[k] for v in coords) for k in range(3)]);center=(low+high)*0.5;radius=max((high-low).length,0.5)
  scene=bpy.context.scene;scene.render.engine='CYCLES';scene.cycles.samples=12;scene.cycles.device='CPU';scene.render.threads_mode='FIXED';scene.render.threads=6;scene.render.resolution_x=640;scene.render.resolution_y=640;scene.render.resolution_percentage=100;scene.render.image_settings.file_format='PNG'
  scene.world.use_nodes=True;scene.world.node_tree.nodes.get('Background').inputs[0].default_value=(.18,.22,.24,1);scene.world.node_tree.nodes.get('Background').inputs[1].default_value=.65
  camera=bpy.data.objects.new('preview_camera',bpy.data.cameras.new('preview_camera'));scene.collection.objects.link(camera);scene.camera=camera;camera.data.type='ORTHO';camera.data.ortho_scale=radius*1.12
  lamp=bpy.data.objects.new('preview_key',bpy.data.lights.new('preview_key','AREA'));scene.collection.objects.link(lamp);lamp.location=center+Vector((radius,-radius,radius*2));lamp.data.energy=100*radius**2;lamp.data.shape='DISK';lamp.data.size=radius*1.5
  ground_mat=bpy.data.materials.new('preview_ground');ground_mat.diffuse_color=(.10,.13,.12,1)
  ground_mesh=bpy.data.meshes.new('preview_ground');extent=radius*4;ground_mesh.from_pydata([(-extent,-extent,0),(extent,-extent,0),(extent,extent,0),(-extent,extent,0)],[],[(0,1,2,3)]);ground_mesh.materials.append(ground_mat);ground=bpy.data.objects.new('preview_ground',ground_mesh);scene.collection.objects.link(ground)
  views=[('hero',(1,-1,.7)),('opposite',(-1,1,.6)),('top',(.01,-.01,1)),('slope15',(1,-1,.65)),('slope30',(1,-1,.65))]
  pp=data['params']
  if pp.get('hollow') and pp.get('mode')=='log':views.append(('bore',(-1,-.18,.16) if pp.get('hollowEnds')!='b' else (1,-.18,.16)))
  for view,direction in views:
   camera.data.ortho_scale=max(high.y-low.y,high.z-low.z)*1.7 if view=='bore' else radius*1.12
   ground.rotation_euler.y=math.radians(15) if view=='slope15' else math.radians(30) if view=='slope30' else 0
   camera.location=center+Vector(direction).normalized()*radius*3;camera.rotation_euler=(center-camera.location).to_track_quat('-Z','Y').to_euler();fn=f'{name}_preview_{view}.png';scene.render.filepath=str(out/fn);bpy.ops.render.render(write_still=True);previews[view]=fn;files.append(fn)
 manifest={'ok':True,'schema':'timberline.deadwood/1','name':name,'params':data['params'],'lods':report,'files':files,'previews':previews,'gameValidated':False,'note':'Prototype; TF3 Model Editor check still required. Z-up metres, ground pivot; enable Use Blender Coordinate System. Normal/MGA are neutral placeholders, not derived bark maps. Hill insurance is extra underside geometry, not automatic terrain conformance. Snapped branch roots are closed and intentionally overlap the trunk.'}
 if data['params'].get('hollow'):manifest['note']+=f" Hollow core: bore walls are separate single-sided faces wound toward the bore axis; rot material '{name}_rot' is unique to this model (Model Editor writes its own .mtl). Rot normal/MGA are neutral placeholders."
 (out/'manifest.json').write_text(json.dumps(manifest,indent=2),encoding='utf-8');(out/'params.json').write_text(json.dumps(data['params'],indent=2),encoding='utf-8')
 (out/'README.txt').write_text(manifest['note'],encoding='utf-8')
 print('@@JSON@@'+json.dumps({'ok':True,'packDir':str(out),'name':name}),flush=True)
try:main()
except Exception as e:
 import traceback;traceback.print_exc();print('@@JSON@@'+json.dumps({'ok':False,'error':str(e)}),flush=True);sys.exit(1)
