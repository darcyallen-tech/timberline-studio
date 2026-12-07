"""Headless QA for rock packs: reimport each LOD FBX, measure, and render LOD0 in neutral daylight.

blender --background --factory-startup --python-exit-code 1 --python qa_render_rocks.py -- \
    --exports <exports dir> --qa <qa dir> [--res 512]
Writes <qa>/qa_results.json and <qa>/renders/<name>.png
"""
import argparse, json, math, sys
from pathlib import Path
import bpy
import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--exports", required=True)
ap.add_argument("--qa", required=True)
ap.add_argument("--res", type=int, default=512)
ap.add_argument("--only", nargs="*")
a = ap.parse_args(argv)
EXP, QA = Path(a.exports), Path(a.qa)
(QA / "renders").mkdir(parents=True, exist_ok=True)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_fbx(p):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.fbx(filepath=str(p))  # Blender defaults: -Z forward, Y up (matches export)
    return [o for o in bpy.data.objects if o not in before]


def mesh_stats(ob):
    me = ob.data
    me.calc_loop_triangles()
    n = len(me.vertices)
    co = np.empty(n * 3); me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
    mw = np.array(ob.matrix_world)
    cw = co @ mw[:3, :3].T + mw[:3, 3]
    tri = np.empty(len(me.loop_triangles) * 3, np.int64); me.loop_triangles.foreach_get("vertices", tri)
    t = cw[tri.reshape(-1, 3)]
    cr = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    vol = float((t[:, 0] * cr).sum() / 6.0)           # signed volume (>0 = outward normals if closed)
    cen = cw.mean(0)
    fn = cr / np.maximum(np.linalg.norm(cr, axis=1, keepdims=True), 1e-12)
    out = ((t.mean(1) - cen) * fn).sum(1)
    uv = None
    if me.uv_layers:
        u = np.empty(len(me.uv_layers.active.data) * 2); me.uv_layers.active.data.foreach_get("uv", u)
        u = u.reshape(-1, 2); uv = [float(u.min()), float(u.max())]
    lo, hi = cw.min(0), cw.max(0)
    # ground contact: fraction of the footprint at/below z=0 (verts within 2 cm of z_min region)
    below = float((cw[:, 2] <= 0.0).mean())
    return {
        "obj": ob.name, "mesh": me.name, "tris": len(me.loop_triangles),
        "scale": [round(s, 4) for s in ob.scale], "rot_deg": [round(math.degrees(r), 2) for r in ob.rotation_euler],
        "dims": [round(float(x), 3) for x in (hi - lo)], "z_min": round(float(lo[2]), 4), "z_max": round(float(hi[2]), 4),
        "xy_centre": [round(float((lo[0] + hi[0]) / 2), 3), round(float((lo[1] + hi[1]) / 2), 3)],
        "signed_volume_m3": round(vol, 4), "frac_faces_outward": round(float((out > 0).mean()), 3),
        "frac_verts_below_ground": round(below, 3),
        "uv_range": uv, "uv_layers": len(me.uv_layers),
        "materials": [m.name for m in me.materials if m],
        "frac_smooth_faces": round(sum(p.use_smooth for p in me.polygons) / max(len(me.polygons), 1), 3),
    }


def build_mat(pack, name):
    m = bpy.data.materials.new("qa_" + name)
    nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial"); bs = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bs.outputs["BSDF"], out.inputs["Surface"])
    def tex(k, data):
        n = nt.nodes.new("ShaderNodeTexImage"); n.image = bpy.data.images.load(str(pack / f"{name}_{k}.tga"))
        if data: n.image.colorspace_settings.name = "Non-Color"
        return n
    ta, tm, tn = tex("alb", False), tex("mga", True), tex("nrm", True)
    sep = nt.nodes.new("ShaderNodeSeparateColor"); nt.links.new(tm.outputs["Color"], sep.inputs["Color"])
    ao = nt.nodes.new("ShaderNodeMix"); ao.data_type = "RGBA"; ao.blend_type = "MULTIPLY"
    ao.inputs["Factor"].default_value = 1.0
    nt.links.new(ta.outputs["Color"], ao.inputs["A"]); nt.links.new(sep.outputs["Blue"], ao.inputs["B"])
    nt.links.new(ao.outputs["Result"], bs.inputs["Base Color"])
    inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1.0
    nt.links.new(sep.outputs["Green"], inv.inputs[1]); nt.links.new(inv.outputs["Value"], bs.inputs["Roughness"])
    nt.links.new(sep.outputs["Red"], bs.inputs["Metallic"])
    nm = nt.nodes.new("ShaderNodeNormalMap"); nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bs.inputs["Normal"])
    return m


def render(obj, name, dims):
    sc = bpy.context.scene
    try:
        sc.render.engine = "BLENDER_EEVEE"
    except TypeError:
        sc.render.engine = "CYCLES"
    sc.render.resolution_x = sc.render.resolution_y = a.res
    try:
        sc.view_settings.view_transform = "Standard"
    except TypeError:
        pass
    w = bpy.data.worlds.new("qa_world"); sc.world = w
    bg = w.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.55, 0.62, 0.72, 1); bg.inputs["Strength"].default_value = 0.6
    sun_d = bpy.data.lights.new("sun", "SUN"); sun_d.energy = 3.0; sun_d.angle = math.radians(2)
    sun = bpy.data.objects.new("sun", sun_d); sc.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(40), 0, math.radians(35))
    # ground plane, neutral grey, 1 m checker lines via nothing fancy
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, 0))
    g = bpy.context.active_object
    gm = bpy.data.materials.new("ground"); gb = gm.node_tree.nodes.get("Principled BSDF")
    gb.inputs["Base Color"].default_value = (0.30, 0.29, 0.26, 1); gb.inputs["Roughness"].default_value = 1.0
    g.data.materials.append(gm)
    # 1 m scale post
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0))
    post = bpy.context.active_object
    s = max(dims[0], dims[1])
    post.scale = (0.05, 0.05, 1.0); post.location = (s * 0.5 + 0.35, -s * 0.5 - 0.1, 0.5)
    pm = bpy.data.materials.new("post"); pb = pm.node_tree.nodes.get("Principled BSDF")
    pb.inputs["Base Color"].default_value = (0.8, 0.1, 0.05, 1); post.data.materials.append(pm)
    cam_d = bpy.data.cameras.new("cam"); cam_d.lens = 50
    cam = bpy.data.objects.new("cam", cam_d); sc.collection.objects.link(cam); sc.camera = cam
    r = max(dims) * 1.0 + 0.6
    dist = r * 2.6
    el, az = math.radians(32), math.radians(-40)
    tgt = Vector((0, 0, dims[2] * 0.4))
    cam.location = tgt + Vector((math.cos(el) * math.sin(az), -math.cos(el) * math.cos(az), math.sin(el))) * dist
    cam.rotation_euler = (tgt - cam.location).to_track_quat("-Z", "Y").to_euler()
    if sc.render.engine == "CYCLES":
        sc.cycles.samples = 48; sc.cycles.device = "CPU"
    sc.render.filepath = str(QA / "renders" / f"{name}.png")
    bpy.ops.render.render(write_still=True)
    return sc.render.engine


results = []
packs = sorted(p for p in EXP.iterdir() if p.is_dir())
if a.only:
    packs = [p for p in packs if p.name in a.only]
for pack in packs:
    name = pack.name
    r = {"name": name, "lods": {}, "textures": {}, "ok": True, "issues": []}
    for k in ("alb", "nrm", "mga"):
        f = pack / f"{name}_{k}.tga"
        if not f.exists():
            r["issues"].append(f"missing {f.name}"); continue
        im = bpy.data.images.load(str(f)); w, h = im.size
        r["textures"][k] = {"size": [w, h], "pow2": (w & (w - 1)) == 0 and w == h}
        bpy.data.images.remove(im)
    for L in (0, 1, 2):
        reset()
        f = pack / f"{name}_lod{L}.fbx"
        if not f.exists():
            r["issues"].append(f"missing lod{L}"); continue
        objs = [o for o in import_fbx(f) if o.type == "MESH"]
        if len(objs) != 1:
            r["issues"].append(f"lod{L}: {len(objs)} mesh objects")
        st = mesh_stats(objs[0]); r["lods"][f"lod{L}"] = st
        if any(abs(s - 1) > 1e-3 for s in st["scale"]): r["issues"].append(f"lod{L} scale {st['scale']}")
        if st["signed_volume_m3"] <= 0: r["issues"].append(f"lod{L} inward normals (volume {st['signed_volume_m3']})")
        if not st["uv_range"] or st["uv_range"][0] < -0.001 or st["uv_range"][1] > 1.001: r["issues"].append(f"lod{L} uv range {st['uv_range']}")
        if st["z_min"] > 0.001: r["issues"].append(f"lod{L} floating z_min {st['z_min']}")
        if not any(m.endswith("|PN") or "|PN" in m for m in st["materials"]): r["issues"].append(f"lod{L} material {st['materials']}")
        if st["obj"].split(".")[0] != "rock": r["issues"].append(f"lod{L} node name {st['obj']}")
    if "lod0" in r["lods"] and "lod2" in r["lods"]:
        d0, d2 = r["lods"]["lod0"]["dims"], r["lods"]["lod2"]["dims"]
        r["lod2_vs_lod0_dims_pct"] = [round(100 * (b - a_) / a_, 1) for a_, b in zip(d0, d2)]
    # render lod0
    reset()
    ob = [o for o in import_fbx(pack / f"{name}_lod0.fbx") if o.type == "MESH"][0]
    ob.data.materials.clear(); ob.data.materials.append(build_mat(pack, name))
    r["render_engine"] = render(ob, name, r["lods"]["lod0"]["dims"])
    r["ok"] = not r["issues"]
    results.append(r)
    print("QA", name, "ok" if r["ok"] else r["issues"], flush=True)
(QA / ("qa_results.json" if not a.only else "qa_results_partial.json")).write_text(json.dumps(results, indent=2), encoding="utf-8")
print("@@JSON@@" + json.dumps({"n": len(results), "fail": [r["name"] for r in results if not r["ok"]]}))
