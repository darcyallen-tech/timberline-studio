# Timberline 0.1.67 QA helper: % of foliage shading (corner) normals facing down, per pack, per LOD, per material.
#   blender -b -P scripts/measure_leaf_normals.py -- <exports folder or pack folder> [more ...]
# Foliage materials are matched by their SUFFIX (<pack>_leaf, <pack>_clump), not by substring: "bigleaf_maple_bark"
# contains "leaf", and counting it made the maple LOD0 look 21% down-facing when its leaf cards are ~0.2%.
# Normals are taken in world space (object matrix applied), so the FBX axis conversion doesn't matter.
import bpy, sys, os, re, json, glob
import numpy as np

FOLIAGE = re.compile(r"_(leaf|clump)$", re.I)


def mat_base(name):
    return (name or "").split("|")[0]


def measure(fp):
    rows = []
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=fp)
    for ob in [o for o in bpy.data.objects if o.type == "MESH"]:
        me = ob.data
        mw = np.array(ob.matrix_world)[:3, :3]
        cn = np.zeros(len(me.loops) * 3)
        me.corner_normals.foreach_get("vector", cn)
        cn = cn.reshape(-1, 3) @ mw.T
        for mi, m in enumerate(me.materials):
            base = mat_base(m.name if m else "")
            if not FOLIAGE.search(base):
                continue
            idx = [li for p in me.polygons if p.material_index == mi for li in p.loop_indices]
            if not idx:
                continue
            z = cn[idx, 2]
            rows.append({"pack": os.path.basename(os.path.dirname(fp)), "file": os.path.basename(fp), "material": base,
                         "corners": int(len(z)), "down_pct": round(100.0 * float((z < 0).mean()), 2)})
    return rows


args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
files = []
for a in args:
    files += sorted(glob.glob(os.path.join(a, "*_lod[01].fbx"))) + sorted(glob.glob(os.path.join(a, "*", "*_lod[01].fbx")))
for fp in files:
    for r in measure(fp):
        print(json.dumps(r))
