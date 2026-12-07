"""0.1.81 hollow-log reimport QA: independent re-import of exported FBX LODs, checks and a single-sided still sheet.
Factory background Blender only; reads the test packs, writes PNG/JSON into the test run folder. Never touches mod files."""
import bpy,sys,json,math
from pathlib import Path
from mathutils import Vector
from mathutils.kdtree import KDTree
args=sys.argv[sys.argv.index('--')+1:];run=Path(args[0]);names=args[1:]
def clear():
 for ob in list(bpy.data.objects):bpy.data.objects.remove(ob,do_unlink=True)
 for coll in (bpy.data.meshes,bpy.data.materials,bpy.data.images):
  for x in list(coll):
   if x.users==0:coll.remove(x)
def base(n):return n.split('.')[0] if n.rsplit('.',1)[-1].isdigit() else n
out=[]
for name in names:
 pack=run/'exports'/name;man=json.loads((pack/'manifest.json').read_text(encoding='utf-8'));pp=man['params'];axis=0 if pp['mode']=='log' else 2;lods=[]
 for lod in range(3):
  clear();bpy.ops.import_scene.fbx(filepath=str(pack/f'{name}_lod{lod}.fbx'));obs=[o for o in bpy.data.objects if o.type=='MESH']
  mats=sorted(base(s.material.name) for o in obs for s in o.material_slots if s.material)
  want=sorted([f'{name}_bark|PN',f'{name}_wood|PN',f'{name}_rot|PN'])
  assert len(obs)==3,f'{name} LOD{lod}: expected 3 objects, got {len(obs)}'
  assert mats==want,f'{name} LOD{lod}: materials {mats} != {want}'
  tris=sum(len(p.vertices)-2 for o in obs for p in o.data.polygons)
  coords=[o.matrix_world@v.co for o in obs for v in o.data.vertices];lo=[min(c[k] for c in coords) for k in range(3)];hi=[max(c[k] for c in coords) for k in range(3)]
  rot=next(o for o in obs if any(base(s.material.name)==f'{name}_rot|PN' for s in o.material_slots));wood=next(o for o in obs if any(base(s.material.name)==f'{name}_wood|PN' for s in o.material_slots))
  mw=rot.matrix_world;nm=mw.to_3x3().inverted().transposed();vs=[mw@v.co for v in rot.data.vertices];wall=inward=0;cn_in=cn_tot=0
  me=rot.data
  for poly in me.polygons:
   n=(nm@poly.normal).normalized()
   if abs(n[axis])>0.7:continue
   pts=[vs[i] for i in poly.vertices];a=min(q[axis] for q in pts);b=max(q[axis] for q in pts);span=b-a
   ring=[q for q in vs if a-span-1e-6<=q[axis]<=b+span+1e-6];cen=sum(ring,Vector())/len(ring);fc=sum(pts,Vector())/len(pts);to=cen-fc;to[axis]=0
   wall+=1;inward+=n.dot(to)>0
   for li in poly.loop_indices:
    cn=(nm@Vector(me.corner_normals[li].vector)).normalized();cn_tot+=1;cn_in+=cn.dot(to)>0
  # z-fighting: no rot face coplanar with and on top of an end-grain face
  wmw=wood.matrix_world;wnm=wmw.to_3x3().inverted().transposed();kd=KDTree(len(wood.data.polygons));wn=[]
  for i,p in enumerate(wood.data.polygons):kd.insert(wmw@p.center,i);wn.append((wnm@p.normal).normalized())
  kd.balance();zf=0
  for p in me.polygons:
   c=mw@p.center;n=(nm@p.normal).normalized()
   for (_co,i,d) in kd.find_range(c,0.004):
    if abs(n.dot(wn[i]))>0.999:zf+=1
  lods.append({'lod':lod,'triangles':tris,'rotTriangles':sum(len(p.vertices)-2 for p in me.polygons),'dims':[round(hi[k]-lo[k],4) for k in range(3)],'boreWallFaces':wall,'boreWallInward':inward,'cornerNormalsInward':round(cn_in/max(1,cn_tot),4),'zFightPairs':zf,'materials':mats})
  assert wall>0 and inward==wall,f'{name} LOD{lod}: bore faces inward {inward}/{wall}'
  assert cn_in/max(1,cn_tot)>0.98,f'{name} LOD{lod}: corner normals inward {cn_in}/{cn_tot}'
  assert zf==0,f'{name} LOD{lod}: {zf} coplanar rot/wood overlaps'
 for l in lods[1:]:
  assert all(abs(a-b)<=max(0.003,b*0.005) for a,b in zip(l['dims'],lods[0]['dims'])),f'{name}: LOD{l["lod"]} bounds differ'
 # Still: LOD0/1/2 side by side, textured, BACKFACE CULLING ON (single-sided like TF3), viewed into the open end.
 clear();scene=bpy.context.scene;spacing=0
 ext=None
 for lod in range(3):
  before=set(bpy.data.objects);bpy.ops.import_scene.fbx(filepath=str(pack/f'{name}_lod{lod}.fbx'));new=[o for o in bpy.data.objects if o not in before]
  for o in new:
   if o.parent is None:o.location.y+=lod*(max(pp['diameter']*2.2,1.0))
 bpy.context.view_layer.update()
 obs=[o for o in bpy.data.objects if o.type=='MESH'];coords=[o.matrix_world@v.co for o in obs for v in o.data.vertices]
 low=Vector([min(c[k] for c in coords) for k in range(3)]);high=Vector([max(c[k] for c in coords) for k in range(3)]);center=(low+high)/2;rad=(high-low).length
 if pp['mode']=='stump':d=Vector((0.35,-1,1.25))
 elif pp.get('hollowEnds')=='b':d=Vector((1,-0.55,0.42))
 else:d=Vector((-1,-0.55,0.42))
 cam=bpy.data.objects.new('qa_cam',bpy.data.cameras.new('qa_cam'));scene.collection.objects.link(cam);scene.camera=cam;cam.data.type='ORTHO';cam.data.ortho_scale=rad*0.78
 cam.location=center+d.normalized()*rad*3;cam.rotation_euler=(center-cam.location).to_track_quat('-Z','Y').to_euler();cam.data.clip_end=rad*10
 bpy.context.view_layer.update();inv=cam.matrix_world.inverted();pc=[inv@c for c in coords];x0=min(q.x for q in pc);x1=max(q.x for q in pc);y0=min(q.y for q in pc);y1=max(q.y for q in pc)
 asp=1400/700;cam.data.ortho_scale=max(x1-x0,(y1-y0)*asp)*1.06;cam.data.shift_x=(x0+x1)/2/cam.data.ortho_scale;cam.data.shift_y=(y0+y1)/2/cam.data.ortho_scale
 scene.render.engine='BLENDER_WORKBENCH';sh=scene.display.shading;sh.light='STUDIO';sh.color_type='TEXTURE';sh.show_backface_culling=True;sh.show_shadows=True;sh.show_cavity=True
 scene.render.resolution_x=1400;scene.render.resolution_y=700;scene.render.image_settings.file_format='PNG';fp=run/f'{name}_qa_lods_culled.png';scene.render.filepath=str(fp);bpy.ops.render.render(write_still=True)
 out.append({'name':name,'params':{k:pp[k] for k in ['mode','seed','hollowEnds','hollowAmount','hollowDepth','rotAmount','boreRoughness','diameter','length','height']},'lods':lods,'sheet':fp.name})
print('@@JSON@@'+json.dumps({'ok':True,'results':out}),flush=True)
