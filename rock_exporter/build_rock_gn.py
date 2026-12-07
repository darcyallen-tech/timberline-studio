"""Build GN_Rock_Boulder_v01 — parametric CPU rock/boulder Geometry Nodes (Blender 5.2).

Paste/MCP contract: run(**kwargs) -> dict. Creates/updates the modifier-ready node group
with Seed, Preset menu, Size XYZ, Smooth↔Jagged, Overhang Bias, Crack Density, Face Budget.
"""
from __future__ import annotations

import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(__file__))
import _bpyx as bx  # noqa: E402

GROUP_NAME = "GN_Rock_Boulder_v01"
MAT_NAME = "M_Rock_Granite_Proof"
PRESETS = (
    "river_round_granite",
    "volcanic",
    "shale_slab",
    "cliff_overhang",
    "lumpy_boulder",
    "faceted_chunk",
)

# Preset gains mixed with the manual sliders (character DNA).
PRESET_JAGGED = {
    "river_round_granite": 0.35,
    "volcanic": 1.25,
    "shale_slab": 0.85,
    "cliff_overhang": 0.95,
    "lumpy_boulder": 0.30,
    "faceted_chunk": 1.10,
}
PRESET_OVERHANG = {
    "river_round_granite": 0.75,  # was 0.05 (outcrop update: slider now visible)
    "volcanic": 0.35,
    "shale_slab": 0.75,  # was 0.20
    "cliff_overhang": 1.35,
    "lumpy_boulder": 0.60,
    "faceted_chunk": 0.90,
}
PRESET_CRACK = {
    "river_round_granite": 0.25,
    "volcanic": 0.95,
    "shale_slab": 1.30,
    "cliff_overhang": 0.55,
    "lumpy_boulder": 0.12,
    "faceted_chunk": 1.60,
}
# Extra lateral stretch on noise domain (shale = layered slabs).
PRESET_ANISO_Z = {
    "river_round_granite": 1.0,
    "volcanic": 0.85,
    "shale_slab": 2.4,
    "cliff_overhang": 0.75,
    "lumpy_boulder": 1.15,
    "faceted_chunk": 0.95,
}


def _clear_group(nt: bpy.types.NodeTree) -> None:
    nt.nodes.clear()
    nt.interface.clear()


def _sock(nt, name, in_out, sock_type, default=None, min_v=None, max_v=None, desc=""):
    s = nt.interface.new_socket(name, in_out=in_out, socket_type=sock_type)
    if desc:
        s.description = desc
    if default is not None and hasattr(s, "default_value"):
        try:
            s.default_value = default
        except (TypeError, ValueError):
            pass
    if min_v is not None and hasattr(s, "min_value"):
        s.min_value = min_v
    if max_v is not None and hasattr(s, "max_value"):
        s.max_value = max_v
    return s


def _link(nt, a, b):
    nt.links.new(a, b)


def _N(nt, bl_idname, key, loc=(0, 0), **props):
    n = nt.nodes.new(bl_idname)
    n.name = n.label = key
    n.location = loc
    for k, v in props.items():
        setattr(n, k, v)
    return n


def ensure_material():
    mat = bpy.data.materials.get(MAT_NAME)
    if mat is None:
        mat = bpy.data.materials.new(MAT_NAME)
    # Blender 5.2: materials always have a node tree; avoid deprecated use_nodes.
    nt = mat.node_tree
    if nt is None:
        mat.use_nodes = True
        nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (300, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (0, 0)
    bsdf.inputs["Base Color"].default_value = (0.42, 0.41, 0.39, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.78
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.25
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def build_outcrop(nt, gi, eff_ovh, geo_in):
    """Hillside outcrop deformer (OVERHANG_OUTCROP_SPEC.md). Every term scales with
    o = eff_ovh, so o = 0 leaves positions bit-identical."""
    X0, Y0 = 1550, -700

    def M(op, a=None, b=None, key=None, c=None):
        m = _N(nt, "ShaderNodeMath", key or f"oc_{op.lower()}_{len(nt.nodes)}",
               (X0 + 60 * (len(nt.nodes) % 20), Y0 - 40 * (len(nt.nodes) % 12)), operation=op)
        for i, v in enumerate((a, b, c)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                m.inputs[i].default_value = float(v)
            else:
                _link(nt, v, m.inputs[i])
        return m.outputs["Value"]

    # downhill direction D: angle = 90deg + (rand - 0.5) * 70deg (Blender +Y +-35deg)
    zero_id = _N(nt, "FunctionNodeInputInt", "oc_id0", (X0, Y0))
    zero_id.integer = 0
    rseed = _N(nt, "ShaderNodeMath", "oc_seed913", (X0, Y0 - 80), operation="ADD")
    rseed.inputs[1].default_value = 913.0
    _link(nt, gi.outputs["Seed"], rseed.inputs[0])
    rv = _N(nt, "FunctionNodeRandomValue", "oc_rand", (X0 + 150, Y0), data_type="FLOAT")
    _link(nt, zero_id.outputs["Integer"], rv.inputs["ID"])
    _link(nt, rseed.outputs["Value"], rv.inputs["Seed"])
    import math
    ang = M("ADD", M("MULTIPLY", M("SUBTRACT", rv.outputs["Value"], 0.5), math.radians(70.0)),
            math.radians(90.0), key="oc_angle")
    dx = M("COSINE", ang, key="oc_dx")
    dy = M("SINE", ang, key="oc_dy")

    # unit-sphere direction n from the stored pre-scale position
    up = _N(nt, "GeometryNodeInputNamedAttribute", "oc_upos", (X0, Y0 - 200), data_type="FLOAT_VECTOR")
    up.inputs["Name"].default_value = "_upos"
    nv = _N(nt, "ShaderNodeVectorMath", "oc_norm", (X0 + 150, Y0 - 200), operation="NORMALIZE")
    _link(nt, up.outputs["Attribute"], nv.inputs[0])
    sn = _N(nt, "ShaderNodeSeparateXYZ", "oc_sep_n", (X0 + 300, Y0 - 200))
    _link(nt, nv.outputs["Vector"], sn.inputs["Vector"])
    t = M("MULTIPLY", M("ADD", sn.outputs["Z"], 1.0), 0.5, key="oc_t")
    side = M("ADD", M("MULTIPLY", sn.outputs["X"], dx), M("MULTIPLY", sn.outputs["Y"], dy), key="oc_side")
    front = M("MAXIMUM", side, 0.0, key="oc_front")
    back = M("MAXIMUM", M("MULTIPLY", side, -1.0), 0.0, key="oc_back")

    def smooth(v, lo, hi, key):
        mr = _N(nt, "ShaderNodeMapRange", key, (X0 + 450, Y0 - 300), interpolation_type="SMOOTHSTEP")
        mr.clamp = True
        mr.inputs["From Min"].default_value = lo
        mr.inputs["From Max"].default_value = hi
        mr.inputs["To Min"].default_value = 0.0
        mr.inputs["To Max"].default_value = 1.0
        _link(nt, v, mr.inputs["Value"])
        return mr.outputs["Result"]

    upper = smooth(t, 0.35, 0.85, "oc_upper")
    lower = M("SUBTRACT", 1.0, smooth(t, 0.15, 0.6, "oc_lower_s"), key="oc_lower")
    o = eff_ovh
    fu = M("MULTIPLY", front, upper, key="oc_fu")
    fl = M("MULTIPLY", front, lower, key="oc_fl")
    wedge = M("MULTIPLY", back, M("ADD", 0.4, M("MULTIPLY", back, 0.6)), key="oc_wedge")
    # signed unit offset along D: shelf +0.55, undercut -0.6, back wedge -0.9
    k = M("SUBTRACT", M("SUBTRACT", M("MULTIPLY", fu, 0.55), M("MULTIPLY", fl, 0.6)),
          M("MULTIPLY", wedge, 0.9), key="oc_k")
    ko = M("MULTIPLY", k, o, key="oc_ko")
    offx = M("MULTIPLY", M("MULTIPLY", ko, dx), gi.outputs["Size X"], key="oc_offx")
    offy = M("MULTIPLY", M("MULTIPLY", ko, dy), gi.outputs["Size Y"], key="oc_offy")

    pos = _N(nt, "GeometryNodeInputPosition", "oc_pos", (X0, Y0 - 400))
    sp = _N(nt, "ShaderNodeSeparateXYZ", "oc_sep_p", (X0 + 150, Y0 - 400))
    _link(nt, pos.outputs["Position"], sp.inputs["Vector"])
    z = sp.outputs["Z"]
    z_shelf = M("MULTIPLY", gi.outputs["Size Z"], 0.32, key="oc_zshelf")
    f_full = M("MINIMUM", M("MULTIPLY", M("MULTIPLY", fu, o), 0.7), 1.0, key="oc_f")
    above = M("GREATER_THAN", z, z_shelf, key="oc_above")
    # weight = 0.35 + 0.65*above
    f = M("MULTIPLY", f_full, M("ADD", 0.35, M("MULTIPLY", above, 0.65)), key="oc_fw")
    z1 = M("ADD", z, M("MULTIPLY", M("SUBTRACT", z_shelf, z), f), key="oc_z1")
    taper = M("SUBTRACT", 1.0, M("MULTIPLY", M("MULTIPLY", o, 0.55), M("MULTIPLY", back, back)), key="oc_taper")
    z2 = M("MULTIPLY", z1, taper, key="oc_z2")
    cmb = _N(nt, "ShaderNodeCombineXYZ", "oc_pos_out", (X0 + 900, Y0 - 400))
    _link(nt, M("ADD", sp.outputs["X"], offx, key="oc_x"), cmb.inputs["X"])
    _link(nt, M("ADD", sp.outputs["Y"], offy, key="oc_y"), cmb.inputs["Y"])
    _link(nt, z2, cmb.inputs["Z"])
    setp = _N(nt, "GeometryNodeSetPosition", "set_ovh", (1700, 0))
    _link(nt, geo_in, setp.inputs["Geometry"])
    _link(nt, cmb.outputs["Vector"], setp.inputs["Position"])
    return setp


def build_node_group(name: str = GROUP_NAME) -> bpy.types.NodeTree:
    """Create or replace the rock boulder Geometry Nodes group."""
    ensure_material()
    nt = bpy.data.node_groups.get(name)
    if nt is None:
        nt = bpy.data.node_groups.new(name, "GeometryNodeTree")
    _clear_group(nt)
    nt.is_modifier = True

    # --- Interface -----------------------------------------------------------
    _sock(nt, "Geometry", "INPUT", "NodeSocketGeometry")
    _sock(nt, "Seed", "INPUT", "NodeSocketInt", 42, 0, 1_000_000,
          "Deterministic seed for all noise / voronoi")
    _sock(nt, "Preset", "INPUT", "NodeSocketMenu",
          desc=" | ".join(PRESETS))
    _sock(nt, "Size X", "INPUT", "NodeSocketFloat", 1.0, 0.05, 50.0, "Metres (X)")
    _sock(nt, "Size Y", "INPUT", "NodeSocketFloat", 1.0, 0.05, 50.0, "Metres (Y)")
    _sock(nt, "Size Z", "INPUT", "NodeSocketFloat", 1.0, 0.05, 50.0, "Metres (Z)")
    _sock(nt, "Smooth Jagged", "INPUT", "NodeSocketFloat", 0.45, 0.0, 1.0,
          "0 = river-smooth, 1 = jagged")
    _sock(nt, "Overhang Bias", "INPUT", "NodeSocketFloat", 0.0, 0.0, 1.0,
          "Hillside outcrop: front shelf + undercut toward seeded downhill dir (+Y ±35°), back wedge to bury")
    _sock(nt, "Crack Density", "INPUT", "NodeSocketFloat", 0.25, 0.0, 1.0,
          "Facet / crack strength (Voronoi edge)")
    _sock(nt, "Face Budget", "INPUT", "NodeSocketInt", 5000, 200, 30000,
          "Target max faces (drives ico subdivisions)")
    _sock(nt, "Use Input Mesh", "INPUT", "NodeSocketBool", False,
          desc="Use the modifier's input mesh (unit-box base shape from rock_shapes.py) instead of the ico boulder")
    _sock(nt, "Geometry", "OUTPUT", "NodeSocketGeometry")

    gi = _N(nt, "NodeGroupInput", "in", (-1600, 0))
    go = _N(nt, "NodeGroupOutput", "out", (2200, 0))

    # --- Face budget → ico subdivisions (Blender 5.2 GN ico levels) ----------
    # level → faces: 2→80, 3→320, 4→1280, 5→5120, 6→20480
    bud = gi.outputs["Face Budget"]

    def cmp_ge(key, thr, loc):
        c = _N(nt, "FunctionNodeCompare", key, loc, data_type="INT", operation="GREATER_EQUAL")
        c.inputs["B"].default_value = thr
        _link(nt, bud, c.inputs["A"])
        return c

    c6 = cmp_ge("cmp6", 12000, (-1400, 400))
    c5 = cmp_ge("cmp5", 3000, (-1400, 250))
    c4 = cmp_ge("cmp4", 800, (-1400, 100))
    c3 = cmp_ge("cmp3", 200, (-1400, -50))

    def sw_int(key, loc):
        return _N(nt, "GeometryNodeSwitch", key, loc, input_type="INT")

    # nested: >=12k→6, >=3k→5, >=800→4, >=200→3, else→2
    sw6 = sw_int("sw6", (-1150, 400))
    sw6.inputs["True"].default_value = 6
    sw6.inputs["False"].default_value = 5
    _link(nt, c6.outputs["Result"], sw6.inputs["Switch"])

    sw5 = sw_int("sw5", (-1150, 250))
    sw5.inputs["False"].default_value = 4
    _link(nt, c5.outputs["Result"], sw5.inputs["Switch"])
    _link(nt, sw6.outputs["Output"], sw5.inputs["True"])

    sw4 = sw_int("sw4", (-1150, 100))
    sw4.inputs["False"].default_value = 3
    _link(nt, c4.outputs["Result"], sw4.inputs["Switch"])
    _link(nt, sw5.outputs["Output"], sw4.inputs["True"])

    sw3 = sw_int("sw3", (-1150, -50))
    sw3.inputs["False"].default_value = 2
    _link(nt, c3.outputs["Result"], sw3.inputs["Switch"])
    _link(nt, sw4.outputs["Output"], sw3.inputs["True"])
    subdiv_lvl = sw3.outputs["Output"]

    # --- Base ico (radius 0.5 → diameter 1, then scale by Size) ---------------
    ico = _N(nt, "GeometryNodeMeshIcoSphere", "ico", (-900, 0))
    ico.inputs["Radius"].default_value = 0.5
    _link(nt, subdiv_lvl, ico.inputs["Subdivisions"])

    comb_scale = _N(nt, "ShaderNodeCombineXYZ", "size_vec", (-900, -220))
    _link(nt, gi.outputs["Size X"], comb_scale.inputs["X"])
    _link(nt, gi.outputs["Size Y"], comb_scale.inputs["Y"])
    _link(nt, gi.outputs["Size Z"], comb_scale.inputs["Z"])

    base_sw = _N(nt, "GeometryNodeSwitch", "base_switch", (-800, 120), input_type="GEOMETRY")
    _link(nt, gi.outputs["Use Input Mesh"], base_sw.inputs["Switch"])
    _link(nt, ico.outputs["Mesh"], base_sw.inputs["False"])
    _link(nt, gi.outputs["Geometry"], base_sw.inputs["True"])
    # store unit-space position for the outcrop deformer (removed before output)
    st_upos = _N(nt, "GeometryNodeStoreNamedAttribute", "store_upos", (-760, 0),
                 data_type="FLOAT_VECTOR", domain="POINT")
    st_upos.inputs["Name"].default_value = "_upos"
    _link(nt, base_sw.outputs["Output"], st_upos.inputs["Geometry"])
    _link(nt, bx_pos := _N(nt, "GeometryNodeInputPosition", "pos0", (-900, 150)).outputs["Position"],
          st_upos.inputs["Value"])

    xform = _N(nt, "GeometryNodeTransform", "scale_size", (-700, 0))
    _link(nt, st_upos.outputs["Geometry"], xform.inputs["Geometry"])
    _link(nt, comb_scale.outputs["Vector"], xform.inputs["Scale"])

    # --- Preset: one Menu Switch → index, then Index Switches for gains ------
    # (Multiple Menu Switches on one group Menu input leave the enum empty in 5.2.)
    ms_idx = _N(nt, "GeometryNodeMenuSwitch", "preset_index", (-900, 900), data_type="FLOAT")
    ms_idx.enum_items.clear()
    for pname in PRESETS:
        ms_idx.enum_items.new(pname)
    _link(nt, gi.outputs["Preset"], ms_idx.inputs["Menu"])
    for i, pname in enumerate(PRESETS):
        ms_idx.inputs[pname].default_value = float(i)
    preset_idx = ms_idx.outputs["Output"]

    # FLOAT index → INT for Index Switch
    idx_to_int = _N(nt, "FunctionNodeFloatToInt", "preset_i", (-700, 900), rounding_mode="ROUND")
    _link(nt, preset_idx, idx_to_int.inputs["Float"])

    def index_float(key, mapping, loc_y):
        ix = _N(nt, "GeometryNodeIndexSwitch", key, (-500, loc_y), data_type="FLOAT")
        # Ensure 4 items (default starts with 2)
        while len(ix.index_switch_items) < len(PRESETS):
            ix.index_switch_items.new()
        _link(nt, idx_to_int.outputs["Integer"], ix.inputs["Index"])
        for i, pname in enumerate(PRESETS):
            ix.inputs[str(i)].default_value = float(mapping[pname])
        return ix.outputs["Output"]

    p_jag = index_float("preset_jagged", PRESET_JAGGED, 720)
    p_ovh = index_float("preset_overhang", PRESET_OVERHANG, 560)
    p_crk = index_float("preset_crack", PRESET_CRACK, 400)
    p_aniso = index_float("preset_aniso_z", PRESET_ANISO_Z, 240)

    # effective = clamp(slider * preset_gain, 0, 1.5) for jagged; 0..2 for others
    def mul(key, a, b, loc):
        m = _N(nt, "ShaderNodeMath", key, loc, operation="MULTIPLY")
        _link(nt, a, m.inputs[0])
        _link(nt, b, m.inputs[1])
        return m.outputs["Value"]

    def clamp01(key, v, loc, hi=1.0):
        m = _N(nt, "ShaderNodeClamp", key, loc)
        m.inputs["Min"].default_value = 0.0
        m.inputs["Max"].default_value = hi
        _link(nt, v, m.inputs["Value"])
        return m.outputs["Result"]

    eff_jag = clamp01("eff_jag", mul("mul_jag", gi.outputs["Smooth Jagged"], p_jag, (-550, 520)), (-400, 520), 1.0)
    eff_ovh = clamp01("eff_ovh", mul("mul_ovh", gi.outputs["Overhang Bias"], p_ovh, (-550, 720)), (-400, 720), 1.5)
    eff_crk = clamp01("eff_crk", mul("mul_crk", gi.outputs["Crack Density"], p_crk, (-550, 920)), (-400, 920), 1.0)

    # Seed as float W (INT→FLOAT implicit on Math Value sockets in 5.2)
    seed_f = _N(nt, "ShaderNodeMath", "seed_f", (-700, -400), operation="ADD")
    seed_f.inputs[1].default_value = 0.0
    _link(nt, gi.outputs["Seed"], seed_f.inputs[0])

    # --- Noise domain: position * (1,1,aniso) + seed offset ------------------
    pos = _N(nt, "GeometryNodeInputPosition", "pos", (-500, -200))
    sep_pos = _N(nt, "ShaderNodeSeparateXYZ", "sep_pos", (-350, -200))
    _link(nt, pos.outputs["Position"], sep_pos.inputs["Vector"])
    # z' = z / aniso  (larger aniso → flatter layers in Z for shale)
    div_z = _N(nt, "ShaderNodeMath", "div_z_aniso", (-200, -280), operation="DIVIDE")
    _link(nt, sep_pos.outputs["Z"], div_z.inputs[0])
    _link(nt, p_aniso, div_z.inputs[1])
    comb_dom = _N(nt, "ShaderNodeCombineXYZ", "noise_domain", (-50, -200))
    _link(nt, sep_pos.outputs["X"], comb_dom.inputs["X"])
    _link(nt, sep_pos.outputs["Y"], comb_dom.inputs["Y"])
    _link(nt, div_z.outputs["Value"], comb_dom.inputs["Z"])

    # Mean size for displacement amplitude in metres
    add_xy = _N(nt, "ShaderNodeMath", "add_xy", (-700, -520), operation="ADD")
    _link(nt, gi.outputs["Size X"], add_xy.inputs[0])
    _link(nt, gi.outputs["Size Y"], add_xy.inputs[1])
    add_xyz = _N(nt, "ShaderNodeMath", "add_xyz", (-550, -520), operation="ADD")
    _link(nt, add_xy.outputs["Value"], add_xyz.inputs[0])
    _link(nt, gi.outputs["Size Z"], add_xyz.inputs[1])
    mean_size = _N(nt, "ShaderNodeMath", "mean_size", (-400, -520), operation="DIVIDE")
    mean_size.inputs[1].default_value = 3.0
    _link(nt, add_xyz.outputs["Value"], mean_size.inputs[0])

    def noise_layer(key, scale, detail, roughness, w_off, loc_y):
        n = _N(nt, "ShaderNodeTexNoise", key, (100, loc_y),
               noise_dimensions="4D", noise_type="FBM")
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        n.inputs["Roughness"].default_value = roughness
        n.inputs["Distortion"].default_value = 0.0
        _link(nt, comb_dom.outputs["Vector"], n.inputs["Vector"])
        # W = seed + offset
        w = _N(nt, "ShaderNodeMath", key + "_w", (-50, loc_y - 80), operation="ADD")
        w.inputs[1].default_value = w_off
        _link(nt, seed_f.outputs[0], w.inputs[0])
        _link(nt, w.outputs["Value"], n.inputs["W"])
        # center noise Fac to -0.5..0.5
        c = _N(nt, "ShaderNodeMath", key + "_c", (280, loc_y), operation="SUBTRACT")
        c.inputs[1].default_value = 0.5
        _link(nt, n.outputs["Factor"], c.inputs[0])
        return c.outputs["Value"]

    n_large = noise_layer("noise_large", 1.2, 2.0, 0.35, 0.0, 200)
    n_med = noise_layer("noise_med", 3.8, 4.0, 0.55, 17.3, 0)
    n_fine = noise_layer("noise_fine", 11.0, 6.0, 0.70, 41.7, -200)

    # Weights: large always; med/fine scale with jagged
    # amp = mean_size * (0.10 + 0.22*jag) * large
    #     + mean_size * (0.06*jag) * med
    #     + mean_size * (0.035*jag) * fine
    def mix_amp(key, noise_out, base_k, jag_k, loc):
        # factor = base_k + jag_k * eff_jag
        jmul = _N(nt, "ShaderNodeMath", key + "_jm", loc, operation="MULTIPLY")
        jmul.inputs[1].default_value = jag_k
        _link(nt, eff_jag, jmul.inputs[0])
        addb = _N(nt, "ShaderNodeMath", key + "_ab", (loc[0] + 150, loc[1]), operation="ADD")
        addb.inputs[1].default_value = base_k
        _link(nt, jmul.outputs["Value"], addb.inputs[0])
        ms = _N(nt, "ShaderNodeMath", key + "_ms", (loc[0] + 300, loc[1]), operation="MULTIPLY")
        _link(nt, mean_size.outputs["Value"], ms.inputs[0])
        _link(nt, addb.outputs["Value"], ms.inputs[1])
        out = _N(nt, "ShaderNodeMath", key + "_out", (loc[0] + 450, loc[1]), operation="MULTIPLY")
        _link(nt, noise_out, out.inputs[0])
        _link(nt, ms.outputs["Value"], out.inputs[1])
        return out.outputs["Value"]

    a_large = mix_amp("amp_l", n_large, 0.10, 0.18, (400, 200))
    a_med = mix_amp("amp_m", n_med, 0.0, 0.10, (400, 0))
    a_fine = mix_amp("amp_f", n_fine, 0.0, 0.055, (400, -200))

    sum1 = _N(nt, "ShaderNodeMath", "sum_nm", (900, 80), operation="ADD")
    _link(nt, a_large, sum1.inputs[0])
    _link(nt, a_med, sum1.inputs[1])
    sum2 = _N(nt, "ShaderNodeMath", "sum_nf", (1050, 40), operation="ADD")
    _link(nt, sum1.outputs["Value"], sum2.inputs[0])
    _link(nt, a_fine, sum2.inputs[1])

    # Cracks: Voronoi distance-to-edge, subtract along normal
    vor = _N(nt, "ShaderNodeTexVoronoi", "voronoi", (100, -420),
             voronoi_dimensions="4D", feature="DISTANCE_TO_EDGE")
    vor.inputs["Scale"].default_value = 6.5
    vor.inputs["Randomness"].default_value = 0.85
    _link(nt, comb_dom.outputs["Vector"], vor.inputs["Vector"])
    vw = _N(nt, "ShaderNodeMath", "vor_w", (-50, -500), operation="ADD")
    vw.inputs[1].default_value = 91.0
    _link(nt, seed_f.outputs[0], vw.inputs[0])
    _link(nt, vw.outputs["Value"], vor.inputs["W"])
    # crack_disp = -(1 - dist) * crack * mean_size * 0.04  → carve grooves
    one_m = _N(nt, "ShaderNodeMath", "one_minus_d", (280, -420), operation="SUBTRACT")
    one_m.inputs[0].default_value = 1.0
    _link(nt, vor.outputs["Distance"], one_m.inputs[1])
    crk_a = _N(nt, "ShaderNodeMath", "crk_a", (430, -420), operation="MULTIPLY")
    _link(nt, one_m.outputs["Value"], crk_a.inputs[0])
    _link(nt, eff_crk, crk_a.inputs[1])
    crk_b = _N(nt, "ShaderNodeMath", "crk_b", (580, -420), operation="MULTIPLY")
    crk_b.inputs[1].default_value = 0.045
    _link(nt, crk_a.outputs["Value"], crk_b.inputs[0])
    crk_c = _N(nt, "ShaderNodeMath", "crk_c", (730, -420), operation="MULTIPLY")
    _link(nt, crk_b.outputs["Value"], crk_c.inputs[0])
    _link(nt, mean_size.outputs["Value"], crk_c.inputs[1])
    crk_neg = _N(nt, "ShaderNodeMath", "crk_neg", (880, -420), operation="MULTIPLY")
    crk_neg.inputs[1].default_value = -1.0
    _link(nt, crk_c.outputs["Value"], crk_neg.inputs[0])

    disp_total = _N(nt, "ShaderNodeMath", "disp_total", (1200, 0), operation="ADD")
    _link(nt, sum2.outputs["Value"], disp_total.inputs[0])
    _link(nt, crk_neg.outputs["Value"], disp_total.inputs[1])

    # Per-point damp from base shapes (attr absent on ico -> 0 -> factor exactly 1)
    damp = _N(nt, "GeometryNodeInputNamedAttribute", "damp_attr", (1000, 150), data_type="FLOAT")
    damp.inputs["Name"].default_value = "disp_damp"
    one_md = _N(nt, "ShaderNodeMath", "one_minus_damp", (1150, 150), operation="SUBTRACT")
    one_md.inputs[0].default_value = 1.0
    _link(nt, damp.outputs["Attribute"], one_md.inputs[1])
    disp_d = _N(nt, "ShaderNodeMath", "disp_damped", (1280, 60), operation="MULTIPLY")
    _link(nt, disp_total.outputs["Value"], disp_d.inputs[0])
    _link(nt, one_md.outputs["Value"], disp_d.inputs[1])

    # Offset = Normal * disp_total
    nrm = _N(nt, "GeometryNodeInputNormal", "normal", (1000, -200))
    scale_n = _N(nt, "ShaderNodeVectorMath", "scale_n", (1350, 0), operation="SCALE")
    _link(nt, nrm.outputs["Normal"], scale_n.inputs[0])
    _link(nt, disp_d.outputs["Value"], scale_n.inputs["Scale"])

    set_disp = _N(nt, "GeometryNodeSetPosition", "set_disp", (1550, 0))
    _link(nt, xform.outputs["Geometry"], set_disp.inputs["Geometry"])
    _link(nt, scale_n.outputs["Vector"], set_disp.inputs["Offset"])

    set_ovh = build_outcrop(nt, gi, eff_ovh, set_disp.outputs["Geometry"])

    # --- Ground: bottom-centre origin (min Z → 0, XY centred) ----------------
    # XY centre = bbox centre of the PRE-outcrop rock (origin stays where the rock
    # exits the slope); Z min from the final (post-outcrop) mesh.
    bbox = _N(nt, "GeometryNodeBoundBox", "bbox", (1900, 0))
    _link(nt, set_disp.outputs["Geometry"], bbox.inputs["Geometry"])
    bbox_f = _N(nt, "GeometryNodeBoundBox", "bbox_final", (1900, -500))
    _link(nt, set_ovh.outputs["Geometry"], bbox_f.inputs["Geometry"])
    sep_minf = _N(nt, "ShaderNodeSeparateXYZ", "sep_min_final", (2100, -500))
    _link(nt, bbox_f.outputs["Min"], sep_minf.inputs["Vector"])
    sep_min = _N(nt, "ShaderNodeSeparateXYZ", "sep_min", (2100, -120))
    sep_max = _N(nt, "ShaderNodeSeparateXYZ", "sep_max", (2100, -280))
    _link(nt, bbox.outputs["Min"], sep_min.inputs["Vector"])
    _link(nt, bbox.outputs["Max"], sep_max.inputs["Vector"])
    cx = _N(nt, "ShaderNodeMath", "cx", (2300, -120), operation="ADD")
    _link(nt, sep_min.outputs["X"], cx.inputs[0])
    _link(nt, sep_max.outputs["X"], cx.inputs[1])
    cx2 = _N(nt, "ShaderNodeMath", "cx2", (2450, -120), operation="MULTIPLY")
    cx2.inputs[1].default_value = 0.5
    _link(nt, cx.outputs["Value"], cx2.inputs[0])
    cy = _N(nt, "ShaderNodeMath", "cy", (2300, -280), operation="ADD")
    _link(nt, sep_min.outputs["Y"], cy.inputs[0])
    _link(nt, sep_max.outputs["Y"], cy.inputs[1])
    cy2 = _N(nt, "ShaderNodeMath", "cy2", (2450, -280), operation="MULTIPLY")
    cy2.inputs[1].default_value = 0.5
    _link(nt, cy.outputs["Value"], cy2.inputs[0])
    # offset = (-cx, -cy, -min_z)
    neg_cx = _N(nt, "ShaderNodeMath", "neg_cx", (2600, -120), operation="MULTIPLY")
    neg_cx.inputs[1].default_value = -1.0
    _link(nt, cx2.outputs["Value"], neg_cx.inputs[0])
    neg_cy = _N(nt, "ShaderNodeMath", "neg_cy", (2600, -280), operation="MULTIPLY")
    neg_cy.inputs[1].default_value = -1.0
    _link(nt, cy2.outputs["Value"], neg_cy.inputs[0])
    neg_cz = _N(nt, "ShaderNodeMath", "neg_cz", (2600, -440), operation="MULTIPLY")
    neg_cz.inputs[1].default_value = -1.0
    _link(nt, sep_minf.outputs["Z"], neg_cz.inputs[0])
    ground_off = _N(nt, "ShaderNodeCombineXYZ", "ground_off", (2800, -200))
    _link(nt, neg_cx.outputs["Value"], ground_off.inputs["X"])
    _link(nt, neg_cy.outputs["Value"], ground_off.inputs["Y"])
    _link(nt, neg_cz.outputs["Value"], ground_off.inputs["Z"])

    set_ground = _N(nt, "GeometryNodeSetPosition", "set_ground", (3000, 0))
    _link(nt, set_ovh.outputs["Geometry"], set_ground.inputs["Geometry"])
    _link(nt, ground_off.outputs["Vector"], set_ground.inputs["Offset"])

    shade = _N(nt, "GeometryNodeSetShadeSmooth", "shade", (3200, 0))
    shade.inputs["Shade Smooth"].default_value = True

    set_mat = _N(nt, "GeometryNodeSetMaterial", "set_mat", (3400, 0))
    set_mat.inputs["Material"].default_value = bpy.data.materials.get(MAT_NAME)
    rm1 = _N(nt, "GeometryNodeRemoveAttribute", "rm_upos", (3100, 100))
    rm1.inputs["Name"].default_value = "_upos"
    _link(nt, set_ground.outputs["Geometry"], rm1.inputs["Geometry"])
    rm2 = _N(nt, "GeometryNodeRemoveAttribute", "rm_damp", (3150, 100))
    rm2.inputs["Name"].default_value = "disp_damp"
    _link(nt, rm1.outputs["Geometry"], rm2.inputs["Geometry"])
    _link(nt, rm2.outputs["Geometry"], shade.inputs["Mesh"])
    _link(nt, shade.outputs["Mesh"], set_mat.inputs["Geometry"])
    _link(nt, set_mat.outputs["Geometry"], go.inputs["Geometry"])

    # Layout nudge for readability (coarse columns already set)
    return nt


def apply_to_object(ob, values: dict, nt=None):
    """Add/update Nodes modifier and set inputs via Blender 5.2 mod.properties.inputs."""
    nt = nt or bpy.data.node_groups.get(GROUP_NAME) or build_node_group()
    mod = next((m for m in ob.modifiers if m.type == "NODES" and m.node_group == nt), None)
    if mod is None:
        mod = ob.modifiers.new(GROUP_NAME, "NODES")
    mod.node_group = nt
    ids = {i.name: i.identifier for i in nt.interface.items_tree
           if getattr(i, "in_out", "") == "INPUT"}
    for k, v in values.items():
        if k not in ids:
            raise KeyError(f"modifier input {k!r} not in {list(ids)}")
        item = getattr(mod.properties.inputs, ids[k])
        item.value = v
    return mod


def run(rebuild: bool = True, **_):
    nt = build_node_group() if rebuild else (
        bpy.data.node_groups.get(GROUP_NAME) or build_node_group()
    )
    return {
        "ok": True,
        "group": nt.name,
        "nodes": len(nt.nodes),
        "links": len(nt.links),
        "inputs": [i.name for i in nt.interface.items_tree
                   if getattr(i, "in_out", "") == "INPUT"],
        "presets": list(PRESETS),
        "material": MAT_NAME,
    }


if __name__ == "__main__":
    p = bx.parser(__doc__)
    p.add_argument("--rebuild", action="store_true", default=True)
    bx.cli(run, p)
