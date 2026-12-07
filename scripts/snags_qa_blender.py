"""0.1.83 snag reimport QA: independent re-import of exported FBX LODs (Conifer/Broadleaf), geometry checks,
an independent floating-branch check and hero + LOD0/1/2 stills. Factory background Blender; writes only into the test run folder."""
import bpy,bmesh,sys,json,math
from pathlib import Path
from mathutils import Vector
from mathutils.bvhtree import BVHTree
args=sys.argv[sys.argv.index('--')+1:];run=Path(args[0]);names=args[1:]
def clear():
 for ob in list(bpy.data.objects):bpy.data.objects.remove(ob,do_unlink=True)
 for coll in (bpy.data.meshes,bpy.data.materials,bpy.data.images,bpy.data.cameras,bpy.data.lights):
  for x in list(coll):
   if x.users==0:coll.remove(x)
def base(n):return n.split('.')[0] if n.rsplit('.',1)[-1].isdigit() else n
def imp(fp):
 before=set(bpy.data.objects);bpy.ops.import_scene.fbx(filepath=str(fp));return [o for o in bpy.data.objects if o not in before and o.type=='MESH']
out=[]
for name in names:
 pack=run/'exports'/name;man=json.loads((pack/'manifest.json').read_text(encoding='utf-8'));lods=[]
 for lod in range(3):
  clear();obs=imp(pack/f'{name}_lod{lod}.fbx')
  mats=sorted(base(s.material.name) for o in obs for s in o.material_slots if s.material);want=sorted([f'{name}_bark|PN',f'{name}_wood|PN'])
  assert len(obs)==2,f'{name} LOD{lod}: expected 2 objects, got {len(obs)}';assert mats==want,f'{name} LOD{lod}: materials {mats} != {want}'
  tris=sum(len(p.vertices)-2 for o in obs for p in o.data.polygons)
  assert tris==man['lods'][lod]['triangles'],f'{name} LOD{lod}: reimported {tris} tris != manifest'
  # one world-space bmesh: weld coincident bark/wood seams, then check closure + winding per loose part
  bm=bmesh.new()
  for o in obs:
   me=o.data.copy();me.transform(o.matrix_world);bm.from_mesh(me);bpy.data.meshes.remove(me)
  bmesh.ops.remove_doubles(bm,verts=bm.verts,dist=1e-5);bm.verts.ensure_lookup_table();bm.faces.ensure_lookup_table()
  nonman=sum(1 for e in bm.edges if len(e.link_faces)!=2);flipped=0
  for e in bm.edges:
   if len(e.link_faces)==2:
    l0=[l for l in e.link_loops];flipped+=l0[0].vert==l0[1].vert
  coords=[v.co.copy() for v in bm.verts];lo=Vector([min(c[k] for c in coords) for k in range(3)]);hi=Vector([max(c[k] for c in coords) for k in range(3)])
  # loose parts
  part=[-1]*len(bm.verts);parts=[]
  for v in bm.verts:
   if part[v.index]>=0:continue
   stack=[v];part[v.index]=len(parts);mem=[]
   while stack:
    a=stack.pop();mem.append(a.index)
    for e in a.link_edges:
     b=e.other_vert(a)
     if part[b.index]<0:part[b.index]=len(parts);stack.append(b)
   parts.append(mem)
  pf=[[] for _ in parts]
  for f in bm.faces:pf[part[f.verts[0].index]].append([v.index for v in f.verts])
  vols=[];trees=[];boxes=[]
  for i,mem in enumerate(parts):
   vol=0.0
   for f in pf[i]:
    a=coords[f[0]]
    for j in range(1,len(f)-1):vol+=a.dot(coords[f[j]].cross(coords[f[j+1]]))/6
   vols.append(vol);trees.append(BVHTree.FromPolygons(coords,pf[i]))
   pts=[coords[k] for k in mem];boxes.append((Vector([min(q[k] for q in pts) for k in range(3)]),Vector([max(q[k] for q in pts) for k in range(3)])))
  trunk=min(range(len(parts)),key=lambda i:boxes[i][0].z)
  # independent floating-branch check: every part must have a vertex inside (or within 0.5 mm of) another part, and the host chain must reach the trunk
  # A part is attached to every other part it reaches into (a vertex inside, or within 0.5 mm of its surface); the
  # resulting undirected graph must connect every limb back to the trunk (a group of limbs touching only each other fails).
  links={i:set() for i in range(len(parts))};depth={}
  for i,mem in enumerate(parts):
   if i==trunk:continue
   best=-1e9
   for j in range(len(parts)):
    if j==i:continue
    b0,b1=boxes[j];a0,a1=boxes[i]
    if any(a0[k]>b1[k]+0.01 or a1[k]<b0[k]-0.01 for k in range(3)):continue
    dj=-1e9
    for k in mem:
     q=coords[k]
     if any(q[c]<b0[c]-0.01 or q[c]>b1[c]+0.01 for c in range(3)):continue
     hit=trees[j].find_nearest(q)
     if hit[0] is None:continue
     d=hit[3] if (q-hit[0]).dot(hit[1])<0 else -hit[3]
     dj=max(dj,d)
    if dj>-0.0005:links[i].add(j);links[j].add(i)
    best=max(best,dj)
   depth[i]=best
  floating=[i for i in links if i!=trunk and not links[i]]
  seen={trunk};stack=[trunk]
  while stack:
   c=stack.pop()
   for x in links[c]:
    if x not in seen:seen.add(x);stack.append(x)
  unreached=[i for i in range(len(parts)) if i not in seen]
  worst=min(depth.values()) if depth else 0
  lods.append({'lod':lod,'triangles':tris,'dims':[round(hi[k]-lo[k],4) for k in range(3)],'minZ':round(lo.z,4),'parts':len(parts),'nonManifoldEdges':nonman,'flippedEdges':flipped,'negativeVolumeParts':sum(1 for v in vols if v<=0),'volume':round(sum(vols),4),'floating':len(floating),'unreachedTrunk':len(unreached),'worstRootDepthCm':round(worst*100,2),'materials':mats})
  assert nonman==0,f'{name} LOD{lod}: {nonman} open/non-manifold edges'
  assert flipped==0,f'{name} LOD{lod}: {flipped} edges with inconsistent winding'
  assert all(v>0 for v in vols),f'{name} LOD{lod}: inward-facing (negative volume) part'
  assert not floating and not unreached,f'{name} LOD{lod}: floating parts {floating} unreached {unreached}'
  assert len(parts)>3,f'{name} LOD{lod}: expected trunk plus limbs, got {len(parts)} parts'
  bm.free()
 for l in lods[1:]:
  assert all(abs(a-b)<=max(0.003,b*0.005) for a,b in zip(l['dims'],lods[0]['dims'])),f'{name}: LOD{l["lod"]} bounds differ {l["dims"]} vs {lods[0]["dims"]}'
 # Stills: hero (LOD0, perspective 3/4) and LOD0/1/2 side by side; textured, backface culling on (single-sided like TF3).
 scene=bpy.context.scene;scene.render.engine='BLENDER_WORKBENCH';sh=scene.display.shading;sh.light='STUDIO';sh.color_type='TEXTURE';sh.show_backface_culling=True;sh.show_shadows=True;sh.show_cavity=True;scene.render.image_settings.file_format='PNG'
 def shoot(fp,w,h,d,persp):
  obs=[o for o in bpy.data.objects if o.type=='MESH'];bpy.context.view_layer.update();cs=[o.matrix_world@v.co for o in obs for v in o.data.vertices]
  lo=Vector([min(c[k] for c in cs) for k in range(3)]);hi=Vector([max(c[k] for c in cs) for k in range(3)]);ce=(lo+hi)/2;rad=(hi-lo).length
  cam=bpy.data.objects.new('qa_cam',bpy.data.cameras.new('qa_cam'));scene.collection.objects.link(cam);scene.camera=cam;cam.data.clip_end=rad*20;cam.data.clip_start=0.01
  cam.location=ce+d.normalized()*rad*(2.2 if persp else 3);cam.rotation_euler=(ce-cam.location).to_track_quat('-Z','Y').to_euler();scene.render.resolution_x=w;scene.render.resolution_y=h;bpy.context.view_layer.update()
  inv=cam.matrix_world.inverted();pc=[inv@c for c in cs]
  if persp:
   cam.data.type='PERSP';cam.data.lens_unit='FOV';fx=max(abs(q.x/-q.z) for q in pc);fy=max(abs(q.y/-q.z) for q in pc);asp=w/h;cam.data.sensor_fit='HORIZONTAL';cam.data.angle=2*math.atan(max(fx,fy*asp)*1.06)
  else:
   cam.data.type='ORTHO';x0=min(q.x for q in pc);x1=max(q.x for q in pc);y0=min(q.y for q in pc);y1=max(q.y for q in pc);cam.data.ortho_scale=max(x1-x0,(y1-y0)*w/h)*1.06;cam.data.shift_x=(x0+x1)/2/cam.data.ortho_scale;cam.data.shift_y=(y0+y1)/2/cam.data.ortho_scale
  scene.render.filepath=str(fp);bpy.ops.render.render(write_still=True);bpy.data.objects.remove(cam,do_unlink=True)
 clear();imp(pack/f'{name}_lod0.fbx');shoot(run/f'{name}_qa_hero.png',1000,1400,Vector((1,-1.4,0.55)),True)
 clear();wid=max(lods[0]['dims'][0],lods[0]['dims'][1])*1.15
 for lod in range(3):
  for o in imp(pack/f'{name}_lod{lod}.fbx'):
   if o.parent is None:o.location.x+=lod*wid
 shoot(run/f'{name}_qa_lods.png',1800,1100,Vector((0,-1,0.12)),False)
 out.append({'name':name,'lods':lods,'hero':f'{name}_qa_hero.png','sheet':f'{name}_qa_lods.png'})
print('@@JSON@@'+json.dumps({'ok':True,'results':out}),flush=True)
