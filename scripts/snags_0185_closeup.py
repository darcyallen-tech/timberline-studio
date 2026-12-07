"""0.1.85 broadleaf snag crotch close-ups from the exported LOD0 FBX (textured Workbench, backface culling = single-sided
like TF3). Two angles per pack. Factory background Blender; writes only into the QA run folder."""
import bpy, sys, json, math
from pathlib import Path
from mathutils import Vector
args = sys.argv[sys.argv.index('--') + 1:]; run = Path(args[0])
scene = bpy.context.scene; scene.render.engine = 'BLENDER_WORKBENCH'; sh = scene.display.shading
sh.light = 'STUDIO'; sh.color_type = 'TEXTURE'; sh.show_backface_culling = True; sh.show_shadows = True; sh.show_cavity = True
scene.render.image_settings.file_format = 'PNG'; scene.render.resolution_x = 900; scene.render.resolution_y = 900
for name in args[1:]:
    for ob in list(bpy.data.objects): bpy.data.objects.remove(ob, do_unlink=True)
    pack = run / 'exports' / name; info = json.loads((pack / 'qa_limbs.json').read_text(encoding='utf-8'))['crotch']
    bpy.ops.import_scene.fbx(filepath=str(pack / f'{name}_lod0.fbx'))
    c = Vector(info['c']); r = float(info['r'])
    for k, d in enumerate((Vector((1, -1.4, 0.25)), Vector((-1.3, -0.6, 0.55)))):
        cam = bpy.data.objects.new('cc', bpy.data.cameras.new('cc')); scene.collection.objects.link(cam); scene.camera = cam
        cam.location = c + d.normalized() * r * 3.2; cam.rotation_euler = (c - cam.location).to_track_quat('-Z', 'Y').to_euler()
        cam.data.lens_unit = 'FOV'; cam.data.angle = 2 * math.atan(1.0 / 3.2 * 1.1); cam.data.clip_start = 0.01; cam.data.clip_end = r * 50
        scene.render.filepath = str(run / f'{name}_qa_crotch{"" if k == 0 else "_b"}.png'); bpy.ops.render.render(write_still=True)
        bpy.data.objects.remove(cam, do_unlink=True)
print('@@CLOSEUP@@ok', flush=True)
