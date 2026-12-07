"""Export GN_Rock_Boulder_v01 → TF3-ready LOD FBXs + PBR TGA pack (self-bake).

Headless (paths come from arguments; nothing is hard-coded):
  blender --background --python export_rock.py -- --params params.json --out out
  blender --background --python export_rock.py -- --name rock_river --preset river_round_granite \\
      --seed 101 --size-x 0.85 --size-y 0.75 --size-z 0.55 --face-budget 5000 --out out

Prints one @@JSON@@{...} result line (paths, tris/LOD, bake res, ok/error).
Also writes {out}/{name}/manifest.json + params.json.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
import traceback
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import _bpyx as bx  # noqa: E402
import build_rock_gn as rock  # noqa: E402
import rock_shapes  # noqa: E402
import rock_fracture  # noqa: E402  (Timberline 0.1.65 jagged style)
from tga_io import save_tga  # noqa: E402

PRESETS = list(rock.PRESETS)
SHAPES = list(rock_shapes.SHAPES)
MESH_ELEMENT_NAME = "rock"  # shared across LODs — never include _lodX
DEFAULT_TEX_RES = 1024
DEFAULT_SAMPLES = 24
# Atlas LOD2 mesh-data budget proxy (single mesh; trees taught ≤256 KB).
LOD2_MAX_TRIS = 10000
LOD2_SOFT_TRIS = 8000


def log(msg: str) -> None:
    print(msg, flush=True)

def safe_select(*objs, active=None):
    """Deselect all; select objs. Tolerates empty/factory view layers (Blender 5.2)."""
    objs = [o for o in objs if o is not None]
    for o in list(bpy.context.view_layer.objects):
        if o is not None:
            try:
                o.select_set(False)
            except Exception:
                pass
    for o in objs:
        o.select_set(True)
    if active is None and objs:
        active = objs[0]
    if active is not None:
        bpy.context.view_layer.objects.active = active
    return active


def tris(ob) -> int:
    me = ob.data
    me.calc_loop_triangles()
    return len(me.loop_triangles)


def ensure_dir(p: Path) -> Path:
    p.mkdir(parents=True, exist_ok=True)
    return p


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def img_pixels(im) -> np.ndarray:
    w, h = im.size
    a = np.empty(w * h * 4, np.float32)
    im.pixels.foreach_get(a)
    # Blender stores rows bottom-up; return top-down so save_tga's TGA flip is correct.
    return a.reshape(h, w, 4)[::-1].copy()


# ---------------------------------------------------------------------------
# Params
# ---------------------------------------------------------------------------

BURY_MIN = -20.0
BURY_MAX = 2.0


def apply_bury_depth(ob: bpy.types.Object, bury_depth: float) -> None:
    """Translate grounded mesh (z_min=0) by (0,0,bury_depth) in mesh data (applied, origin stays 0,0,0)."""
    if abs(bury_depth) < 1e-9:
        return
    me = ob.data
    for v in me.vertices:
        v.co.z += bury_depth
    me.update()


def load_params(path: str | None, cli: argparse.Namespace) -> dict:
    data: dict = {}
    if path:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    # CLI overrides JSON when provided (None means "not set")
    overrides = {
        "seed": cli.seed,
        "preset": cli.preset,
        "size_x": cli.size_x,
        "size_y": cli.size_y,
        "size_z": cli.size_z,
        "smooth_jagged": cli.smooth_jagged,
        "overhang": cli.overhang,
        "cracks": cli.cracks,
        "face_budget": cli.face_budget,
        "name": cli.name,
        "out_dir": cli.out,
        "texture_res": cli.texture_res,
        "bake_samples": cli.bake_samples,
        "bury_depth": cli.bury_depth,
        "shape": getattr(cli, "shape", None),
        "piece_count": getattr(cli, "piece_count", None),
        "split_gap": getattr(cli, "split_gap", None),
        "cluster_spread": getattr(cli, "cluster_spread", None),
        "split_angle": getattr(cli, "split_angle", None),
        "rock_style": getattr(cli, "rock_style", None),
        "jagged_slabs": getattr(cli, "jagged_slabs", None),
        "sharp_angle": getattr(cli, "sharp_angle", None),
    }
    for k, v in overrides.items():
        if v is not None:
            data[k] = v

    # defaults
    data.setdefault("seed", 42)
    data.setdefault("preset", "river_round_granite")
    data.setdefault("size_x", 1.0)
    data.setdefault("size_y", 1.0)
    data.setdefault("size_z", 1.0)
    data.setdefault("smooth_jagged", 0.45)
    data.setdefault("overhang", 0.0)
    data.setdefault("cracks", 0.25)
    data.setdefault("face_budget", 5000)
    data.setdefault("texture_res", DEFAULT_TEX_RES)
    data.setdefault("bake_samples", DEFAULT_SAMPLES)
    data.setdefault("bury_depth", 0.0)
    data.setdefault("shape", "boulder")
    # Timberline 0.1.65: "jagged" = fractured planes + crisp 30 deg edges (Kara's plan). Saved rocks without the
    # key keep the original GN look, so re-exporting an existing library rock gives the same rock.
    data.setdefault("rock_style", "classic")
    if data["rock_style"] not in ("classic", "jagged"):
        raise ValueError(f"rock_style {data['rock_style']!r} not in ('classic', 'jagged')")
    data.setdefault("jagged_slabs", "auto")
    if data["jagged_slabs"] not in ("auto", "on", "off"):
        data["jagged_slabs"] = "auto"
    data["sharp_angle"] = max(10.0, min(60.0, float(data.get("sharp_angle", rock_fracture.SHARP_ANGLE_DEG))))
    data.setdefault("piece_count", 0)
    data.setdefault("split_angle", rock_shapes.SPLIT_ANGLE_DEFAULT)
    data["split_angle"] = max(0.0, min(30.0, float(data["split_angle"])))
    # wedge (angle>0) defaults to a closed base; angle 0 keeps the old 0.16 gap
    data.setdefault("split_gap", 0.16 if data["split_angle"] == 0 else 0.0)
    # `slope_deg` (Rock Studio preview tilt) and any other unknown keys are kept in
    # the dict but never read by the export: the rock is always authored upright.
    if data["shape"] not in SHAPES:
        raise ValueError(f"shape {data['shape']!r} not in {SHAPES}")
    data["piece_count"] = max(0, min(16, int(data["piece_count"])))
    data["split_gap"] = max(0.0, min(0.3, float(data["split_gap"])))
    data.setdefault("cluster_spread", rock_shapes.CLUSTER_SPREAD_DEFAULT)
    data["cluster_spread"] = max(0.0, min(1.0, float(data["cluster_spread"])))
    bd = float(data["bury_depth"])
    if not (BURY_MIN <= bd <= BURY_MAX):
        log(f"  WARN bury_depth={bd} outside [{BURY_MIN},{BURY_MAX}] -> clamped")
        bd = max(BURY_MIN, min(BURY_MAX, bd))
    data["bury_depth"] = bd
    if not data.get("name"):
        data["name"] = f"rock_{data['preset']}_{int(data['seed'])}"
    # sanitize name for files
    data["name"] = "".join(c if c.isalnum() or c in "-_" else "_" for c in str(data["name"]))
    if data["preset"] not in PRESETS:
        raise ValueError(f"preset {data['preset']!r} not in {PRESETS}")
    return data


def mod_values(p: dict) -> dict:
    return {
        "Seed": int(p["seed"]),
        "Preset": p["preset"],
        "Size X": float(p["size_x"]),
        "Size Y": float(p["size_y"]),
        "Size Z": float(p["size_z"]),
        "Smooth Jagged": float(p["smooth_jagged"]),
        "Overhang Bias": float(p["overhang"]),
        "Crack Density": float(p["cracks"]),
        "Face Budget": int(p["face_budget"]),
        "Use Input Mesh": p.get("shape", "boulder") != "boulder",
    }


# ---------------------------------------------------------------------------
# Mesh build / realize / UV / LOD
# ---------------------------------------------------------------------------

def spawn_gn_rock(p: dict) -> bpy.types.Object:
    nt = rock.build_node_group()
    shape = p.get("shape", "boulder")
    if shape == "boulder":
        me = bpy.data.meshes.new("_rock_carrier")
    else:
        me = rock_shapes.build_base_mesh(shape, int(p["seed"]), int(p["face_budget"]),
                                         int(p.get("piece_count", 0)), float(p.get("split_gap", 0.16)),
                                         float(p.get("cluster_spread", rock_shapes.CLUSTER_SPREAD_DEFAULT)),
                                         float(p.get("split_angle", 0.0)))
    ob = bpy.data.objects.new("_rock_carrier", me)
    bpy.context.scene.collection.objects.link(ob)
    rock.apply_to_object(ob, mod_values(p), nt=nt)
    bpy.context.view_layer.update()
    return ob


def realize_mesh(ob: bpy.types.Object, name: str = MESH_ELEMENT_NAME) -> bpy.types.Object:
    """Apply GN → real mesh object named `rock`, origin at ground centre."""
    deps = bpy.context.evaluated_depsgraph_get()
    eo = ob.evaluated_get(deps)
    me = bpy.data.meshes.new_from_object(eo, preserve_all_data_layers=True, depsgraph=deps)
    # Remove carrier
    bpy.data.objects.remove(ob, do_unlink=True)
    # Drop old realized if any
    old = bpy.data.objects.get(name)
    if old is not None:
        bpy.data.objects.remove(old, do_unlink=True)
    old_me = bpy.data.meshes.get(name)
    if old_me is not None and old_me.users == 0:
        bpy.data.meshes.remove(old_me)
    me.name = name
    out = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(out)
    out.location = (0.0, 0.0, 0.0)
    out.rotation_euler = (0.0, 0.0, 0.0)
    out.scale = (1.0, 1.0, 1.0)
    safe_select(out, active=out)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    # Belt+suspenders: z_min=0. XY is NOT re-centred here: GN centres XY on the
    # pre-outcrop rock so the origin stays where the rock exits the slope.
    zs = [v.co.z for v in me.vertices]
    if zs:
        zmin = min(zs)
        if zmin != 0.0:
            for v in me.vertices:
                v.co.z -= zmin
            me.update()
    return out


def mesh_islands(me) -> np.ndarray:
    """Connected-component label per vertex (union-find over edges)."""
    n = len(me.vertices)
    e = np.empty(len(me.edges) * 2, np.int64)
    me.edges.foreach_get("vertices", e)
    e = e.reshape(-1, 2)
    parent = np.arange(n)

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a
    for a, b in e:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb
    return np.array([find(i) for i in range(n)])


def ground_islands(ob, snap: bool) -> list[dict]:
    """Optionally drop every separate piece so its own min z = 0; report pieces."""
    me = ob.data
    co = np.empty(len(me.vertices) * 3, np.float64)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    lab = mesh_islands(me)
    pieces = []
    for L in np.unique(lab):
        m = lab == L
        zmin = co[m, 2].min()
        if snap:
            co[m, 2] -= zmin
        pieces.append({"verts": int(m.sum()), "z_min": round(float(co[m, 2].min()), 6),
                       "z_max": round(float(co[m, 2].max()), 4)})
    if snap:
        me.vertices.foreach_set("co", co.ravel().astype(np.float32))
        me.update()
    pieces.sort(key=lambda d: -d["verts"])
    return pieces


def smart_uv(ob: bpy.types.Object, island_margin: float = 0.02) -> None:
    safe_select(ob, active=ob)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=1.15192,  # ~66 deg in radians (Blender 4+/5 uses radians)
        island_margin=island_margin,
        area_weight=0.0,
        correct_aspect=True,
        scale_to_bounds=False,
    )
    bpy.ops.object.mode_set(mode="OBJECT")


def duplicate_mesh_obj(src: bpy.types.Object, name: str) -> bpy.types.Object:
    me = src.data.copy()
    me.name = name
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = src.location.copy()
    return ob


def decimate_to_target(ob: bpy.types.Object, target_tris: int) -> int:
    """Decimate in place toward target_tris. Returns final tris."""
    cur = tris(ob)
    if cur <= 0 or target_tris <= 0 or cur <= target_tris:
        return cur
    ratio = max(0.01, min(1.0, float(target_tris) / float(cur)))
    mod = ob.modifiers.new("DecimateLOD", "DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = ratio
    safe_select(ob, active=ob)
    bpy.ops.object.modifier_apply(modifier=mod.name)
    # Second pass if still well over target (collapse ratio is approximate)
    cur2 = tris(ob)
    if cur2 > target_tris * 1.15 and cur2 > 64:
        ratio2 = max(0.05, float(target_tris) / float(cur2))
        mod2 = ob.modifiers.new("DecimateLOD2", "DECIMATE")
        mod2.decimate_type = "COLLAPSE"
        mod2.ratio = ratio2
        bpy.ops.object.modifier_apply(modifier=mod2.name)
    return tris(ob)


def lod_targets(lod0_tris: int, face_budget: int) -> dict[int, int]:
    """LOD0 = realized; LOD1 ≈ ÷4; LOD2 ≈ ÷16, Atlas-capped."""
    t0 = max(lod0_tris, 1)
    t1 = max(int(round(t0 / 4.0)), 200)
    t2 = max(int(round(t0 / 16.0)), 100)
    # Prefer face_budget steps when they land softer
    if face_budget >= 12000:
        t1 = min(t1, 5000)
        t2 = min(t2, LOD2_SOFT_TRIS)
    t2 = min(t2, LOD2_MAX_TRIS, LOD2_SOFT_TRIS if t0 > 8000 else t2)
    return {0: t0, 1: t1, 2: t2}


# ---------------------------------------------------------------------------
# Procedural granite material (bake source)
# ---------------------------------------------------------------------------

def build_granite_bake_material(name: str = "M_Rock_Granite_Bake", seed: int = 42) -> bpy.types.Material:
    """Procedural granite-ish Principled for self-bake (colour + bump + roughness)."""
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    if nt is None:
        mat.use_nodes = True
        nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (700, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (400, 0)
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.2

    # Base granite colour via layered noise
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-900, 0)
    mapn = nt.nodes.new("ShaderNodeMapping")
    mapn.location = (-700, 0)
    # Seed offsets the mapping location for variety
    s = (seed % 997) * 0.013
    mapn.inputs["Location"].default_value = (s, s * 0.7, s * 1.3)
    mapn.inputs["Scale"].default_value = (1.8, 1.8, 1.8)
    nt.links.new(tex_coord.outputs["Object"], mapn.inputs["Vector"])

    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.location = (-480, 120)
    noise.inputs["Scale"].default_value = 6.5
    noise.inputs["Detail"].default_value = 8.0
    noise.inputs["Roughness"].default_value = 0.55
    nt.links.new(mapn.outputs["Vector"], noise.inputs["Vector"])

    vor = nt.nodes.new("ShaderNodeTexVoronoi")
    vor.location = (-480, -160)
    vor.feature = "F1"
    vor.inputs["Scale"].default_value = 9.0
    nt.links.new(mapn.outputs["Vector"], vor.inputs["Vector"])

    # Mix greys
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.location = (-220, 120)
    ramp.color_ramp.elements[0].position = 0.25
    ramp.color_ramp.elements[0].color = (0.28, 0.27, 0.25, 1)
    ramp.color_ramp.elements[1].position = 0.85
    ramp.color_ramp.elements[1].color = (0.55, 0.54, 0.51, 1)
    mid = ramp.color_ramp.elements.new(0.55)
    mid.color = (0.40, 0.39, 0.37, 1)
    nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])

    # Speckle dark (biotite) from voronoi distance
    speckle = nt.nodes.new("ShaderNodeMath")
    speckle.location = (-220, -160)
    speckle.operation = "GREATER_THAN"
    speckle.inputs[1].default_value = 0.72
    # Invert distance-ish: use Color intensity
    nt.links.new(vor.outputs["Distance"], speckle.inputs[0])

    mix = nt.nodes.new("ShaderNodeMix")
    mix.location = (80, 80)
    mix.data_type = "RGBA"
    mix.inputs["Factor"].default_value = 0.15
    # Factor from speckle
    nt.links.new(speckle.outputs["Value"], mix.inputs["Factor"])
    nt.links.new(ramp.outputs["Color"], mix.inputs["A"])
    mix.inputs["B"].default_value = (0.12, 0.11, 0.10, 1)
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness variation
    rmul = nt.nodes.new("ShaderNodeMath")
    rmul.location = (80, -160)
    rmul.operation = "MULTIPLY"
    rmul.inputs[1].default_value = 0.25
    nt.links.new(noise.outputs["Fac"], rmul.inputs[0])
    radd = nt.nodes.new("ShaderNodeMath")
    radd.location = (240, -160)
    radd.operation = "ADD"
    radd.inputs[1].default_value = 0.62
    nt.links.new(rmul.outputs["Value"], radd.inputs[0])
    nt.links.new(radd.outputs["Value"], bsdf.inputs["Roughness"])

    # Bump from noise → Normal (gives self-bake normal content)
    bump = nt.nodes.new("ShaderNodeBump")
    bump.location = (240, -360)
    bump.inputs["Strength"].default_value = 0.45
    bump.inputs["Distance"].default_value = 0.08
    nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    # Fine crack bump from voronoi
    bump2 = nt.nodes.new("ShaderNodeBump")
    bump2.location = (80, -360)
    bump2.inputs["Strength"].default_value = 0.25
    bump2.inputs["Distance"].default_value = 0.03
    nt.links.new(vor.outputs["Distance"], bump2.inputs["Height"])
    nt.links.new(bump2.outputs["Normal"], bump.inputs["Normal"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def assign_material(ob: bpy.types.Object, mat: bpy.types.Material) -> None:
    me = ob.data
    me.materials.clear()
    me.materials.append(mat)


def make_export_material(mat_name: str, alb: Path, mga: Path, nrm: Path) -> bpy.types.Material:
    """TF3-style opaque |PN material wired to baked TGAs (for FBX material slot name)."""
    existing = bpy.data.materials.get(mat_name)
    if existing:
        bpy.data.materials.remove(existing)
    m = bpy.data.materials.new(mat_name)
    nt = m.node_tree
    if nt is None:
        m.use_nodes = True
        nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (500, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (200, 0)
    ta = nt.nodes.new("ShaderNodeTexImage")
    ta.location = (-200, 200)
    ta.image = bpy.data.images.load(str(alb))
    nt.links.new(ta.outputs["Color"], bsdf.inputs["Base Color"])
    tm = nt.nodes.new("ShaderNodeTexImage")
    tm.location = (-200, 0)
    tm.image = bpy.data.images.load(str(mga))
    try:
        tm.image.colorspace_settings.name = "Non-Color"
    except Exception:
        pass
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    sep.location = (0, 0)
    nt.links.new(tm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Red"], bsdf.inputs["Metallic"])
    inv = nt.nodes.new("ShaderNodeMath")
    inv.location = (0, -120)
    inv.operation = "SUBTRACT"
    inv.inputs[0].default_value = 1.0
    nt.links.new(sep.outputs["Green"], inv.inputs[1])
    nt.links.new(inv.outputs["Value"], bsdf.inputs["Roughness"])
    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.location = (-200, -220)
    tn.image = bpy.data.images.load(str(nrm))
    try:
        tn.image.colorspace_settings.name = "Non-Color"
    except Exception:
        pass
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.location = (0, -220)
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return m


# ---------------------------------------------------------------------------
# Bake (self-bake, Cycles CPU-friendly)
# ---------------------------------------------------------------------------

NATIVE = {"normal": "NORMAL", "ao": "AO", "roughness": "ROUGHNESS"}
OVERRIDE = {"basecolor": "Base Color", "metallic": "Metallic"}


def _set_cycles_cpu(sc, samples: int) -> str:
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = int(samples)
    sc.cycles.use_denoising = False
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "NONE"
    except Exception:
        pass
    return "CPU"


def _signal_override(mats, key: str):
    undo = []
    for mat in mats:
        nt = mat.node_tree
        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output), None)
        if out is None:
            continue
        prev = out.inputs["Surface"].links[0].from_socket if out.inputs["Surface"].is_linked else None
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Strength"].default_value = 1.0
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        col = em.inputs["Color"]
        if key in OVERRIDE and bsdf:
            s = bsdf.inputs[OVERRIDE[key]]
            if s.is_linked:
                nt.links.new(s.links[0].from_socket, col)
            else:
                v = s.default_value
                col.default_value = tuple(v) if hasattr(v, "__len__") else (v, v, v, 1)
        nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
        undo.append((nt, em, out, prev))
    return undo


def _restore(undo):
    for nt, node, out, prev in reversed(undo):
        nt.nodes.remove(node)
        if out is not None and prev is not None:
            nt.links.new(prev, out.inputs["Surface"])


def _target_node(ob, img):
    nodes = []
    if not ob.data.materials:
        ob.data.materials.append(bpy.data.materials.new(f"M_{ob.name}"))
    for slot in ob.material_slots:
        if slot.material is None:
            slot.material = bpy.data.materials.new(f"M_{ob.name}")
        nt = slot.material.node_tree
        n = nt.nodes.new("ShaderNodeTexImage")
        n.image = img
        n.label = "BAKE_TARGET"
        for o in nt.nodes:
            o.select = False
        n.select = True
        nt.nodes.active = n
        nodes.append((nt, n))
    return nodes


def bake_pbr(ob: bpy.types.Object, res: int, samples: int) -> dict[str, bpy.types.Image]:
    """Self-bake basecolor, normal, roughness, metallic, ao → images dict."""
    sc = bpy.context.scene
    prev_engine = sc.render.engine
    device = _set_cycles_cpu(sc, samples)
    log(f"  bake device={device} res={res} samples={samples}")
    bake = sc.render.bake
    bake.margin = 8
    bake.margin_type = "EXTEND"
    bake.use_selected_to_active = False
    bake.cage_extrusion = 0.0
    bake.max_ray_distance = 0.0
    bake.use_cage = False
    bake.normal_space = "TANGENT"
    bake.normal_r, bake.normal_g, bake.normal_b = "POS_X", "POS_Y", "POS_Z"
    bake.target = "IMAGE_TEXTURES"
    bake.use_clear = True

    mats = {s.material for s in ob.material_slots if s.material}
    safe_select(ob, active=ob)
    images: dict[str, bpy.types.Image] = {}
    maps = ["basecolor", "normal", "roughness", "metallic", "ao"]
    try:
        for key in maps:
            is_data = key not in ("basecolor",)
            img = bpy.data.images.new(f"_bake_{key}", res, res, alpha=False, is_data=is_data)
            img.colorspace_settings.name = "Non-Color" if is_data else "sRGB"
            if key == "normal":
                img.generated_color = (0.5, 0.5, 1.0, 1.0)
            targets = _target_node(ob, img)
            undo = []
            try:
                if key in NATIVE:
                    btype = NATIVE[key]
                    r = bpy.ops.object.bake(type=btype)
                else:
                    undo = _signal_override(mats, key)
                    r = bpy.ops.object.bake(type="EMIT")
                if r != {"FINISHED"}:
                    raise RuntimeError(f"bake {key} failed: {r}")
            finally:
                _restore(undo)
                for nt, n in targets:
                    nt.nodes.remove(n)
            images[key] = img
            log(f"  baked {key}")
    finally:
        sc.render.engine = prev_engine
    return images


def pack_and_save_tgas(images: dict, out_dir: Path, pid: str, ao_strength: float = 1.0) -> dict[str, str]:
    """Pack MGA (R=metal, G=1−rough, B=AO) and write alb/nrm/mga TGA."""
    res = images["basecolor"].size[0]
    bc = img_pixels(images["basecolor"])
    nrm = img_pixels(images["normal"])
    rough = img_pixels(images["roughness"])[..., 0]
    metal = img_pixels(images["metallic"])[..., 0]
    ao = img_pixels(images["ao"])[..., 0]

    alb = np.dstack([bc[..., :3], np.ones((res, res), np.float32)])
    nrm_out = np.dstack([nrm[..., :3], np.ones((res, res), np.float32)])
    # Clamp metal near 0 for rock; keep baked signal lightly
    metal_c = np.clip(metal, 0.0, 0.05)
    gloss = np.clip(1.0 - rough, 0.0, 1.0)
    ao_c = np.clip(ao, 0.0, 1.0)
    if ao_strength < 1.0:  # jagged: light baked AO (Kara), so crevices don't go black in game
        ao_c = 1.0 - ao_strength * (1.0 - ao_c)
    mga = np.stack([metal_c, gloss, ao_c], -1)

    p_alb = out_dir / f"{pid}_alb.tga"
    p_nrm = out_dir / f"{pid}_nrm.tga"
    p_mga = out_dir / f"{pid}_mga.tga"
    save_tga(p_alb, alb, bpp=32)
    save_tga(p_nrm, nrm_out, bpp=32)
    save_tga(p_mga, mga, bpp=24)

    # Spot-check packing
    mga_check = {
        "metal_mean": float(metal_c.mean()),
        "gloss_mean": float(gloss.mean()),
        "ao_mean": float(ao_c.mean()),
        "rough_mean": float(rough.mean()),
    }
    log(f"  mga check {mga_check}")
    return {
        "alb": str(p_alb),
        "nrm": str(p_nrm),
        "mga": str(p_mga),
        "mga_check": mga_check,
    }


# ---------------------------------------------------------------------------
# FBX export
# ---------------------------------------------------------------------------

def export_lod_fbx(ob: bpy.types.Object, path: Path) -> None:
    """Export single mesh FBX (metres / Blender→ME defaults)."""
    safe_select(ob, active=ob)
    bpy.ops.export_scene.fbx(
        filepath=str(path),
        use_selection=True,
        apply_scale_options="FBX_SCALE_UNITS",
        path_mode="STRIP",
        use_custom_props=False,
        mesh_smooth_type="FACE",
        use_tspace=True,
        add_leaf_bones=False,
        bake_anim=False,
        # Blender defaults (-Z forward, Y up) = Model Editor Blender coord import
        axis_forward="-Z",
        axis_up="Y",
    )


def rename_for_export(ob: bpy.types.Object, element: str = MESH_ELEMENT_NAME) -> None:
    """Ensure object + mesh datablock are `rock` with no _lod suffix."""
    ob.name = element
    ob.data.name = element


# ---------------------------------------------------------------------------
# Pipeline
# ---------------------------------------------------------------------------

def export_one(params: dict) -> dict:
    t0 = time.time()
    pid = params["name"]
    out_root = Path(params.get("out_dir") or (SCRIPT_DIR / "out"))
    pack_dir = ensure_dir(out_root / pid)
    res = int(params["texture_res"])
    samples = int(params["bake_samples"])

    log(f"BEGIN rock export name={pid} preset={params['preset']} seed={params['seed']}")
    clear_scene()
    # Scene units: metres
    bpy.context.scene.unit_settings.system = "METRIC"
    bpy.context.scene.unit_settings.scale_length = 1.0

    rock.run(rebuild=True)
    style = params.get("rock_style", "classic")
    fracture_info = None
    if style == "jagged":
        lod0, fracture_info = rock_fracture.build_jagged_object(params, name=MESH_ELEMENT_NAME)
        log(f"  jagged fracture {fracture_info}")
    else:
        carrier = spawn_gn_rock(params)
        lod0 = realize_mesh(carrier, name=MESH_ELEMENT_NAME)
    shape = params.get("shape", "boulder")
    pieces = ground_islands(lod0, snap=shape in rock_shapes.GROUND_EACH_ISLAND)
    log(f"  shape={shape} pieces={len(pieces)} piece_zmin_max={max(abs(p['z_min']) for p in pieces):.2e}")
    bury = float(params.get("bury_depth", 0.0))
    apply_bury_depth(lod0, bury)
    lod0_zmin = min((v.co.z for v in lod0.data.vertices), default=0.0)
    lod0_zmax = max((v.co.z for v in lod0.data.vertices), default=0.0)
    log(f"  bury_depth={bury} -> z_min={lod0_zmin:.4f} z_max={lod0_zmax:.4f}")
    lod0_tris = tris(lod0)
    log(f"  LOD0 realized tris={lod0_tris}")

    smart_uv(lod0)
    bake_mat = build_granite_bake_material(seed=int(params["seed"]))
    if style == "jagged":
        size_max = max(float(params["size_x"]), float(params["size_y"]), float(params["size_z"]))
        rock_fracture.build_jagged_bake_material(bake_mat, size_max, float(params.get("cracks", 0.25)))
    assign_material(lod0, bake_mat)

    images = bake_pbr(lod0, res=res, samples=samples)
    tex_paths = pack_and_save_tgas(images, pack_dir, pid, ao_strength=0.55 if style == "jagged" else 1.0)

    mat_name = f"{pid}|PN"
    exp_mat = make_export_material(mat_name, Path(tex_paths["alb"]), Path(tex_paths["mga"]), Path(tex_paths["nrm"]))

    targets = lod_targets(lod0_tris, int(params["face_budget"]))
    lod_objs: dict[int, bpy.types.Object] = {}
    lod_tris: dict[str, int] = {}
    fbx_paths: dict[str, str] = {}

    # LOD0: reassign export material, keep as-is
    assign_material(lod0, exp_mat)
    rename_for_export(lod0)
    lod_objs[0] = lod0
    lod_tris["lod0"] = tris(lod0)

    for L in (1, 2):
        # Duplicate from LOD0 mesh; keep temp names until export isolation
        src_me = lod0.data.copy()
        tmp_name = f"_lod{L}_build"
        src_me.name = tmp_name
        tmp = bpy.data.objects.new(tmp_name, src_me)
        bpy.context.scene.collection.objects.link(tmp)
        assign_material(tmp, exp_mat)
        final_t = decimate_to_target(tmp, targets[L])
        if style == "jagged":
            rock_fracture.apply_sharp_edges(tmp, float(params.get("sharp_angle", rock_fracture.SHARP_ANGLE_DEG)))
        lod_objs[L] = tmp
        lod_tris[f"lod{L}"] = final_t
        log(f"  LOD{L} target={targets[L]} actual_tris={final_t}")

    # Per-corner normals for every LOD (Model Editor collapses ByVertice FBX normals to one normal).
    normals_before = {f"lod{L}": rock_fracture.ensure_corner_normals(o) for L, o in lod_objs.items()}
    # Export each LOD in isolation: temporarily rename others away
    for L in (0, 1, 2):
        for K, o in lod_objs.items():
            if K == L:
                o.name = MESH_ELEMENT_NAME
                o.data.name = MESH_ELEMENT_NAME
                o.hide_set(False)
            else:
                o.name = f"_hidden_lod{K}"
                o.data.name = f"_hidden_lod{K}"
                o.hide_set(True)
        fbx = pack_dir / f"{pid}_lod{L}.fbx"
        export_lod_fbx(lod_objs[L], fbx)
        fbx_paths[f"lod{L}"] = str(fbx)
        seg = fbx.read_bytes()
        i = seg.find(b"LayerElementNormal")
        normals_map = "ByPolygonVertex" if b"ByPolygonVertex" in seg[i:i + 400] else ("ByVertice" if b"ByVertice" in seg[i:i + 400] else "unknown")
        if normals_map != "ByPolygonVertex":
            raise RuntimeError(f"{fbx.name}: FBX normals are {normals_map}; the TF3 Model Editor needs ByPolygonVertex")
        log(f"  wrote {fbx.name} ({fbx.stat().st_size} bytes) tris={lod_tris[f'lod{L}']}")

    # params.json copy (round-trip for dark UI)
    params_out = {
        "seed": int(params["seed"]),
        "preset": params["preset"],
        "size_x": float(params["size_x"]),
        "size_y": float(params["size_y"]),
        "size_z": float(params["size_z"]),
        "smooth_jagged": float(params["smooth_jagged"]),
        "overhang": float(params["overhang"]),
        "cracks": float(params["cracks"]),
        "face_budget": int(params["face_budget"]),
        "name": pid,
        "out_dir": str(out_root),
        "texture_res": res,
        "bake_samples": samples,
        "bury_depth": bury,
        "shape": shape,
        "piece_count": int(params.get("piece_count", 0)),
        "split_gap": float(params.get("split_gap", 0.16)),
        "cluster_spread": float(params.get("cluster_spread", rock_shapes.CLUSTER_SPREAD_DEFAULT)),
        "split_angle": float(params.get("split_angle", 0.0)),
        "rock_style": style,
        "jagged_slabs": params.get("jagged_slabs", "auto"),
        "sharp_angle": float(params.get("sharp_angle", rock_fracture.SHARP_ANGLE_DEG)),
    }
    params_path = pack_dir / "params.json"
    params_path.write_text(json.dumps(params_out, indent=2), encoding="utf-8")

    manifest = {
        "ok": True,
        "name": pid,
        "preset": params["preset"],
        "seed": int(params["seed"]),
        "material": mat_name,
        "element_name": MESH_ELEMENT_NAME,
        "units": "metres",
        "origin": "ground_centre_xy; z_min = bury_depth (0 = flush)",
        "bury_depth": bury,
        "shape": shape,
        "pieces": {"count": len(pieces), "ground_each_island": shape in rock_shapes.GROUND_EACH_ISLAND,
                   "per_piece_before_bury": pieces[:32]},
        "bounds_xy": {"x": [round(min(v.co.x for v in lod0.data.vertices), 4), round(max(v.co.x for v in lod0.data.vertices), 4)],
                      "y": [round(min(v.co.y for v in lod0.data.vertices), 4), round(max(v.co.y for v in lod0.data.vertices), 4)]},
        "bounds_z": {"z_min": round(lod0_zmin, 5), "z_max": round(lod0_zmax, 5)},
        "up": "Z (Blender); FBX axis_up=Y / axis_forward=-Z for ME",
        "tris": lod_tris,
        "lod_targets": {f"lod{k}": v for k, v in targets.items()},
        "texture_res": res,
        "bake_samples": samples,
        "textures": {
            "alb": f"{pid}_alb.tga",
            "nrm": f"{pid}_nrm.tga",
            "mga": f"{pid}_mga.tga",
            "mga_layout": "R=metallic G=gloss(1-roughness) B=AO",
        },
        "mga_check": tex_paths.get("mga_check"),
        "rock_style": style,
        "fracture": fracture_info,
        "normals": {"domain_before": normals_before, "fbx_mapping": "ByPolygonVertex", "tangents": "FBX use_tspace=True"},
        "fbx": {k: Path(v).name for k, v in fbx_paths.items()},
        "pack_dir": str(pack_dir),
        "elapsed_s": round(time.time() - t0, 2),
        "blender": bpy.app.version_string,
    }
    (pack_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    manifest["files"] = sorted(p.name for p in pack_dir.iterdir() if p.is_file())
    (pack_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    log(f"DONE {pid} in {manifest['elapsed_s']}s")
    return manifest


def run(**kwargs) -> dict:
    """MCP / import entry: pass params path or flat fields."""
    # Build a namespace-like object from kwargs for load_params
    class NS:
        pass
    cli = NS()
    for k in ("seed", "preset", "size_x", "size_y", "size_z", "smooth_jagged",
              "overhang", "cracks", "face_budget", "name", "texture_res", "bake_samples", "bury_depth",
              "shape", "piece_count", "split_gap", "cluster_spread", "split_angle", "rock_style", "jagged_slabs", "sharp_angle"):
        setattr(cli, k, kwargs.get(k))
    cli.out = kwargs.get("out") or kwargs.get("out_dir")
    params_path = kwargs.get("params")
    try:
        params = load_params(params_path, cli)
        if kwargs.get("out") or kwargs.get("out_dir"):
            params["out_dir"] = kwargs.get("out") or kwargs.get("out_dir")
        return export_one(params)
    except Exception as e:
        err = {"ok": False, "error": f"{type(e).__name__}: {e}", "trace": traceback.format_exc()}
        log(json.dumps(err, indent=2))
        return err


def _build_argparser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Export GN rock → TF3 LOD FBX + PBR TGA")
    p.add_argument("--params", default=None, help="path to params JSON")
    p.add_argument("--out", default=None, help="output root (creates out/{name}/)")
    p.add_argument("--name", default=None)
    p.add_argument("--seed", type=int, default=None)
    p.add_argument("--preset", default=None, choices=PRESETS)
    p.add_argument("--size-x", dest="size_x", type=float, default=None)
    p.add_argument("--size-y", dest="size_y", type=float, default=None)
    p.add_argument("--size-z", dest="size_z", type=float, default=None)
    p.add_argument("--smooth-jagged", dest="smooth_jagged", type=float, default=None)
    p.add_argument("--overhang", type=float, default=None)
    p.add_argument("--cracks", type=float, default=None)
    p.add_argument("--face-budget", dest="face_budget", type=int, default=None)
    p.add_argument("--texture-res", dest="texture_res", type=int, default=None)
    p.add_argument("--bake-samples", dest="bake_samples", type=int, default=None)
    p.add_argument("--bury-depth", dest="bury_depth", type=float, default=None,
                   help="metres; 0=flush on ground, negative sinks (e.g. -0.5). Range -20..2")
    p.add_argument("--shape", default=None, choices=SHAPES, help="base shape family (default boulder)")
    p.add_argument("--piece-count", dest="piece_count", type=int, default=None,
                   help="pieces/layers/columns for multi-piece shapes; 0 = auto")
    p.add_argument("--cluster-spread", dest="cluster_spread", type=float, default=None,
                   help="boulder_cluster only: 0 = fused lump, 0.5 = touching (default), 1 = small gaps")
    p.add_argument("--split-gap", dest="split_gap", type=float, default=None,
                   help="split_boulder base gap, fraction of width (0..0.3; default 0.16 if split angle is 0, else 0)")
    p.add_argument("--split-angle", dest="split_angle", type=float, default=None,
                   help="split_boulder wedge opening in degrees (0..30, default 8); halves hinge at the base")
    p.add_argument("--rock-style", dest="rock_style", default=None, choices=("classic", "jagged"),
                   help="classic = original GN look; jagged = fractured planes with crisp edges (0.1.65)")
    p.add_argument("--jagged-slabs", dest="jagged_slabs", default=None, choices=("auto", "on", "off"),
                   help="jagged only: layered tilted slabs (auto = spire and stacked_ledge)")
    p.add_argument("--sharp-angle", dest="sharp_angle", type=float, default=None, help="jagged only: crisp edge angle, degrees (default 30)")
    return p


if __name__ == "__main__":
    parser = _build_argparser()
    args = parser.parse_args(bx.argv())
    result = run(
        params=args.params,
        out=args.out,
        name=args.name,
        seed=args.seed,
        preset=args.preset,
        size_x=args.size_x,
        size_y=args.size_y,
        size_z=args.size_z,
        smooth_jagged=args.smooth_jagged,
        overhang=args.overhang,
        cracks=args.cracks,
        face_budget=args.face_budget,
        texture_res=args.texture_res,
        bake_samples=args.bake_samples,
        bury_depth=args.bury_depth,
        shape=args.shape,
        piece_count=args.piece_count,
        split_gap=args.split_gap,
        cluster_spread=args.cluster_spread,
        split_angle=args.split_angle,
        rock_style=args.rock_style,
        jagged_slabs=args.jagged_slabs,
        sharp_angle=args.sharp_angle,
    )
    bx.emit(result)
    if not result.get("ok", False) and bpy.app.background:
        sys.exit(1)
