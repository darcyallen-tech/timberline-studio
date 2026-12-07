"""Jagged fractured rocks v2 for Timberline Studio.

Upgrades over 0.1.65 rock_fracture.py:
  1. Solid, grounded interlocking rock masses (no floating or detached pieces; every base block
     and tilted plate is bisected flat at z=0 so it sits solidly on the ground).
  2. Real geometric V-fissures & stepped cleavage shelves driven by `cracks` (meandering fracture
     planes that carve crisp crevices and fault steps across broad faces).
  3. Dedicated grounded silhouettes:
     - boulder: solid faceted basalt mass + 1-2 tightly embedded angular shoulder steps
     - cliff_chunk: thick, overlapping tilted angular plates cut flat at z=0
     - spire: broad-based pyramidal peak from 3-4 fused vertical buttresses + grounded base boulders
     - stacked_ledge & other multi-piece shapes: preserves rock_shapes piece layout with sharp planar
       fracture + geometric fissures & stepped cleavage (no exploding into scattered chunks).
  4. Broad planar faces stay crisp; ridge-concentrated chipping/spalling softens only sharp edges.
  5. Per-corner normals (ByPolygonVertex) guaranteed for TF3 Model Editor compatibility.
"""
from __future__ import annotations

import math
import random

import bmesh
import bpy
from mathutils import Vector, Matrix, noise

import rock_shapes

FRACTURE_SALT = 0x5F3A2
SHARP_ANGLE_DEG = 28.0


def _hull_bm(points):
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in points]
    r = bmesh.ops.convex_hull(bm, input=vs, use_existing_faces=False)
    junk = [
        g
        for g in set(r.get("geom_interior", [])) | set(r.get("geom_unused", []))
        if isinstance(g, bmesh.types.BMVert)
    ]
    if junk:
        bmesh.ops.delete(bm, geom=junk, context="VERTS")
    return bm


def _pts(bm):
    return [v.co.copy() for v in bm.verts]


def _cut(points, n: Vector, d: float):
    bm = _hull_bm(points)
    geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
    bmesh.ops.bisect_plane(
        bm, geom=geom, dist=1e-6, plane_co=n * d, plane_no=n, clear_outer=True, clear_inner=False
    )
    out = _pts(bm)
    bm.free()
    return out if len(out) >= 4 else points


def _rand_dir(rng, base_ok=False, steep_bias=0.0):
    while True:
        u = rng.uniform(-1, 1)
        if steep_bias > 0.0 and rng.random() < steep_bias:
            u = rng.uniform(-0.20, 0.55)
        w = rng.uniform(0, 2 * math.pi)
        r = math.sqrt(max(0.0, 1 - u * u))
        n = Vector((r * math.cos(w), r * math.sin(w), u)).normalized()
        if base_ok or n.z > -0.25:
            return n


def _bbox(points):
    lo = Vector([min(p[i] for p in points) for i in range(3)])
    hi = Vector([max(p[i] for p in points) for i in range(3)])
    return lo, hi


def _refit(points, lo0, hi0):
    lo, hi = _bbox(points)
    out = []
    for p in points:
        out.append(
            Vector(
                [
                    lo0[i] + (p[i] - lo[i]) / max(hi[i] - lo[i], 1e-9) * (hi0[i] - lo0[i])
                    for i in range(3)
                ]
            )
        )
    return out


def _ellipsoid_pts(rng, rx=0.5, ry=0.5, rz=0.5, count=26, asym=0.22):
    pts = []
    for _ in range(count):
        u, w = rng.uniform(-1, 1), rng.uniform(0, 2 * math.pi)
        r = math.sqrt(max(0.0, 1 - u * u))
        k = 1.0 - rng.uniform(0, asym)
        pts.append(Vector((r * math.cos(w) * k * rx, r * math.sin(w) * k * ry, u * k * rz)))
    return pts


def _pyramid_pts(rng, rx=0.5, ry=0.5, h=1.0, top_taper=0.14, count=28):
    """Broad grounded base at z=0 tapering to a narrow jagged summit at z=h."""
    pts = []
    # Base ring at z = 0
    for i in range(8):
        ang = (i / 8.0) * 2 * math.pi + rng.uniform(-0.2, 0.2)
        k = rng.uniform(0.80, 1.05)
        pts.append(Vector((math.cos(ang) * rx * k, math.sin(ang) * ry * k, 0.0)))
    # Mid-to-top tapered points
    for _ in range(count - 8):
        t = rng.uniform(0.12, 1.0)
        rad = (1.0 - t) * (1.0 - top_taper) + top_taper
        ang = rng.uniform(0, 2 * math.pi)
        k = rng.uniform(0.75, 1.08)
        pts.append(Vector((math.cos(ang) * rx * rad * k, math.sin(ang) * ry * rad * k, t * h)))
    return pts


def _ground_flat(points, z_floor=0.0):
    """Clip any geometry below z_floor flat against the ground plane, or shift up if above."""
    lo, hi = _bbox(points)
    if lo.z < z_floor and hi.z > z_floor + 0.05:
        clipped = _cut(points, Vector((0.0, 0.0, -1.0)), -z_floor)
        if len(clipped) >= 4:
            return clipped
    return [Vector((p.x, p.y, p.z - lo.z + z_floor)) for p in points]


def fracture(points, rng, planes: int, depth: float, steep_bias: float = 0.0, refit: bool = True):
    """Shave a convex piece with seeded planes; includes 2-3 bold primary cleavage cuts for crisp basalt faces."""
    lo0, hi0 = _bbox(points)
    c = (lo0 + hi0) / 2
    orig = [p - c for p in points]
    pts = list(orig)
    n_primary = min(3, max(2, planes // 3))
    for i in range(planes):
        n = _rand_dir(rng, steep_bias=steep_bias)
        hi = max(p.dot(n) for p in orig)
        if i < n_primary:
            t = rng.uniform(0.76 - 0.16 * depth, 0.88 - 0.06 * depth)
        else:
            t = rng.uniform(0.92 - 0.26 * depth, 0.97 - 0.06 * depth)
        pts = _cut(pts, n, hi * t)
    res = [p + c for p in pts]
    return _refit(res, lo0, hi0) if refit else res


def _build_spire_pieces(rng, jag: float):
    """Broad-based pyramidal fractured peak (ref5): 1 main summit core + 3-4 fused buttresses + 2-3 base blocks."""
    pieces = []
    # Main central pyramidal summit
    core = _pyramid_pts(rng, rx=0.44, ry=0.42, h=1.0, top_taper=0.10, count=30)
    core = fracture(core, rng, rng.randint(9, 13), depth=0.65 + 0.30 * jag, steep_bias=0.55, refit=False)
    core = _ground_flat(core, 0.0)
    pieces.append(core)

    # 3-4 tall fused buttress fins around the core (anchored at z=0, staggered heights 50-85%)
    n_fins = rng.randint(3, 4)
    base_az = rng.uniform(0, 2 * math.pi)
    for i in range(n_fins):
        ang = base_az + (i / n_fins) * 2 * math.pi + rng.uniform(-0.35, 0.35)
        h = rng.uniform(0.48, 0.84)
        rx = rng.uniform(0.24, 0.34)
        ry = rng.uniform(0.20, 0.30)
        fin = _pyramid_pts(rng, rx=rx, ry=ry, h=h, top_taper=0.16, count=22)
        # Slight inward lean toward summit (5-12 deg) so it locks into the main spire
        lean = math.radians(rng.uniform(4, 11))
        rot = Matrix.Rotation(ang, 3, "Z") @ Matrix.Rotation(lean, 3, "Y")
        fin = [rot @ p for p in fin]
        fin = fracture(fin, rng, rng.randint(7, 10), depth=0.65, steep_bias=0.50, refit=False)
        dist = rng.uniform(0.14, 0.24)
        fin = [p + Vector((math.cos(ang) * dist, math.sin(ang) * dist, -0.04)) for p in fin]
        fin = _ground_flat(fin, 0.0)
        pieces.append(fin)

    # 2-3 chunky grounded base boulders nestled tightly into the foot (25-35% embedded, never floating)
    n_base = rng.randint(2, 3)
    for i in range(n_base):
        ang = base_az + ((i + 0.5) / n_base) * 2 * math.pi + rng.uniform(-0.4, 0.4)
        rx = rng.uniform(0.16, 0.24)
        ry = rng.uniform(0.15, 0.22)
        rz = rng.uniform(0.12, 0.20)
        blk = _ellipsoid_pts(rng, rx, ry, rz, count=18, asym=0.22)
        blk = fracture(blk, rng, rng.randint(7, 10), depth=0.68, steep_bias=0.25, refit=False)
        dist = rng.uniform(0.26, 0.36)
        blk = [p + Vector((math.cos(ang) * dist, math.sin(ang) * dist, rz * 0.45)) for p in blk]
        blk = _ground_flat(blk, 0.0)
        pieces.append(blk)

    return pieces


def _build_cliff_outcrop_pieces(rng, jag: float):
    """Ref4 style: heavy, wide, grounded jagged outcrop of 4-5 thick overlapping tilted angular plates."""
    pieces = []
    az = rng.uniform(0, 2 * math.pi)
    dip_dir = Vector((math.cos(az), math.sin(az), 0.0))
    strike_dir = Vector((-math.sin(az), math.cos(az), 0.0))
    tilt = math.radians(rng.uniform(18, 34))

    n_plates = rng.randint(4, 5)
    for i in range(n_plates):
        frac = (i / max(1, n_plates - 1)) - 0.5  # -0.5 .. +0.5
        # Asymmetric jagged ridge profile (one taller peak, dipping down, secondary shoulder peak)
        h = rng.uniform(0.55, 1.0) if i in (0, 1, n_plates - 1) else rng.uniform(0.45, 0.78)
        w = rng.uniform(0.42, 0.62)
        thick = rng.uniform(0.26, 0.38)
        plate = _pyramid_pts(rng, rx=thick, ry=w, h=h, top_taper=0.28, count=24)
        rot = Matrix.Rotation(az, 3, "Z") @ Matrix.Rotation(tilt * rng.uniform(0.8, 1.2), 3, "Y")
        plate = [rot @ p for p in plate]
        plate = fracture(plate, rng, rng.randint(8, 12), depth=0.68 + 0.25 * jag, steep_bias=0.50, refit=False)
        # Tightly overlapping along dip_dir (stride 0.42 total so thick plates fuse solidly!)
        pos = (
            dip_dir * (frac * 0.52)
            + strike_dir * rng.uniform(-0.14, 0.14)
            + Vector((0.0, 0.0, -0.06))
        )
        plate = [p + pos for p in plate]
        plate = _ground_flat(plate, 0.0)
        pieces.append(plate)

    return pieces


def _add_wedged_shoulders(main_pts, rng, jag: float):
    """Add 1-2 tightly embedded angular shoulder blocks to a boulder so it has real concave steps (ref1/ref3)."""
    lo, hi = _bbox(main_pts)
    span = hi - lo
    center = (lo + hi) * 0.5
    n_sub = 1 if jag < 0.5 else 2
    out = []
    for _ in range(n_sub):
        ang = rng.uniform(0, 2 * math.pi)
        rx = span.x * rng.uniform(0.30, 0.44)
        ry = span.y * rng.uniform(0.30, 0.44)
        rz = span.z * rng.uniform(0.28, 0.44)
        pts = _ellipsoid_pts(rng, rx, ry, rz, count=20, asym=0.22)
        cut = fracture(pts, rng, rng.randint(7, 11), depth=0.58 + 0.32 * jag, steep_bias=0.35)
        shift = Vector((
            math.cos(ang) * span.x * rng.uniform(0.15, 0.24),
            math.sin(ang) * span.y * rng.uniform(0.15, 0.24),
            -span.z * rng.uniform(0.05, 0.16),
        ))
        placed = [p + center + shift for p in cut]
        out.append(_ground_flat(placed, lo.z))
    return out


def _raw_pieces(shape: str, seed: int, piece_count: int, split_gap, cluster_spread, split_angle):
    if shape == "boulder":
        rng = random.Random(int(seed) * 1000003 + rock_shapes.SHAPE_SALT["boulder"])
        pts = _ellipsoid_pts(rng, 0.5, 0.5, 0.5, count=28, asym=0.18)
        return [pts]
    rng = random.Random(int(seed) * 1000003 + rock_shapes.SHAPE_SALT[shape])
    if shape == "split_boulder":
        pieces = rock_shapes._split(rng, split_gap, split_angle)
    elif shape == "boulder_cluster":
        pieces = rock_shapes._cluster(rng, int(piece_count or 0), cluster_spread)
    else:
        pieces = rock_shapes.RECIPES[shape](rng, int(piece_count or 0))
    return [[Vector(p) for p in v] for v, _f in pieces]


def _subdivide_to(bm, face_budget: int):
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    area = sum(f.calc_area() for f in bm.faces)
    L = math.sqrt(4.0 * area / (math.sqrt(3.0) * max(200, face_budget)))
    for _ in range(10):
        if len(bm.faces) >= face_budget * 0.72:
            break
        long = [e for e in bm.edges if e.calc_length() > 1.45 * L]
        if not long:
            break
        bmesh.ops.subdivide_edges(bm, edges=long, cuts=1, use_grid_fill=False, use_single_edge=False)
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        if len(bm.faces) > face_budget * 1.25:
            break


def _apply_fissures_and_detail(bm, rng, size: Vector, jag: float, cracks: float, sharp_angle: float, seed: int):
    """Carve real geometric V-fissures + fault steps across the mesh, plus ridge-concentrated chipping."""
    bm.normal_update()
    max_s = max(size)
    off = Vector((seed % 97 * 1.37, seed % 89 * 2.11, seed % 83 * 0.73))

    lim = math.radians(sharp_angle)
    ridge_verts = set()
    for e in bm.edges:
        if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > lim:
            ridge_verts.add(e.verts[0].index)
            ridge_verts.add(e.verts[1].index)
    bm.verts.ensure_lookup_table()
    near_ridge = set(ridge_verts)
    for vi in ridge_verts:
        for e in bm.verts[vi].link_edges:
            near_ridge.add(e.other_vert(bm.verts[vi]).index)

    n_fissures = 0 if cracks <= 0.02 else int(round(2 + 4 * cracks))
    fissures = []
    lo = Vector([min(v.co[i] for v in bm.verts) for i in range(3)])
    hi = Vector([max(v.co[i] for v in bm.verts) for i in range(3)])
    center = (lo + hi) * 0.5
    for i in range(n_fissures):
        fn = _rand_dir(rng, base_ok=True, steep_bias=0.35)
        fp = center + Vector((
            rng.uniform(-0.26, 0.26) * size.x,
            rng.uniform(-0.26, 0.26) * size.y,
            rng.uniform(-0.20, 0.28) * size.z,
        ))
        width = max_s * rng.uniform(0.025, 0.048) * (0.7 + 0.45 * cracks)
        depth = max_s * rng.uniform(0.018, 0.040) * (0.5 + 0.85 * cracks)
        step = max_s * rng.uniform(0.006, 0.018) * (0.4 + 0.6 * jag) * (1 if rng.random() < 0.5 else -1)
        warp_off = off + Vector((i * 7.31, i * 3.19, i * 5.77))
        fissures.append((fp, fn, width, depth, step, warp_off))

    warp_freq = 2.4 / max(0.3, max_s)
    grain_freq = 5.5 / max(0.3, max_s)
    chip_freq = 3.8 / max(0.3, max_s)
    flat_amp = 0.0032 * max_s * (0.6 + 0.6 * jag)
    chip_amp = 0.011 * max_s * (0.5 + 0.8 * jag)
    z_floor = lo.z

    moves = []
    for v in bm.verts:
        p = v.co
        # Keep the flat grounded underside anchored so rocks never lift off the ground
        ground_fade = max(0.0, min(1.0, (p.z - z_floor) / max(0.08 * size.z, 0.05)))
        vn = v.normal
        disp = Vector((0.0, 0.0, 0.0))

        for fp, fn, width, depth, step, woff in fissures:
            w = noise.fractal(p * warp_freq + woff, 0.5, 2.0, 3, noise_basis="PERLIN_ORIGINAL")
            d = (p - fp).dot(fn) + w * (width * 1.25)
            ad = abs(d)
            if ad < width:
                t = 1.0 - (ad / width)
                disp -= vn * (depth * (t ** 1.55))
            s_t = max(-1.0, min(1.0, d / max(width * 0.8, 1e-6)))
            disp += vn * (step * 0.5 * s_t)

        g = noise.fractal(p * grain_freq + off, 0.55, 2.1, 3, noise_basis="PERLIN_ORIGINAL")
        disp += vn * (g * flat_amp)

        if v.index in near_ridge:
            c_n = noise.fractal(p * chip_freq + off * 1.7, 0.5, 2.2, 3, noise_basis="PERLIN_ORIGINAL")
            chip_w = 1.0 if v.index in ridge_verts else 0.55
            disp += vn * ((c_n - 0.16) * chip_amp * chip_w)

        moves.append((v, disp * ground_fade))

    for v, d in moves:
        v.co += d


def _mark_sharp(bm, angle_deg: float):
    lim = math.radians(angle_deg)
    for f in bm.faces:
        f.smooth = True
    n_sharp = 0
    for e in bm.edges:
        sharp = (not e.is_manifold) or (len(e.link_faces) == 2 and e.calc_face_angle(0.0) > lim)
        e.smooth = not sharp
        n_sharp += sharp
    return n_sharp


def ensure_corner_normals(ob) -> str:
    me = ob.data
    dom = me.normals_domain
    if dom == "POINT" and len(me.loops):
        me.normals_split_custom_set([tuple(n.vector) for n in me.corner_normals])
        me.update()
    return dom


def build_jagged_v2_object(p: dict, name: str = "rock") -> tuple[bpy.types.Object, dict]:
    shape = p.get("shape", "boulder")
    seed = int(p["seed"])
    rng = random.Random(seed * 7919 + FRACTURE_SALT + rock_shapes.SHAPE_SALT.get(shape, 0))
    jag = max(0.0, min(1.0, float(p.get("smooth_jagged", 0.55))))
    cracks = max(0.0, min(1.0, float(p.get("cracks", 0.45))))
    sharp_angle = float(p.get("sharp_angle", SHARP_ANGLE_DEG))
    slab_mode = str(p.get("jagged_slabs", "auto"))

    pieces = []
    if shape == "spire" and slab_mode != "off":
        pieces = _build_spire_pieces(rng, jag)
    elif shape == "cliff_chunk" and slab_mode != "off":
        pieces = _build_cliff_outcrop_pieces(rng, jag)
    else:
        raw = _raw_pieces(
            shape,
            seed,
            int(p.get("piece_count", 0)),
            p.get("split_gap", 0.16),
            float(p.get("cluster_spread", rock_shapes.CLUSTER_SPREAD_DEFAULT)),
            float(p.get("split_angle", 0.0)),
        )
        for pts in raw:
            hull = _pts(_hull_bm(pts)) if len(pts) >= 4 else pts
            size_est = max((max(v[i] for v in hull) - min(v[i] for v in hull)) for i in range(3))
            big = 1.0 if len(raw) == 1 else min(1.0, 0.50 + size_est)
            planes = int(round(7 + 8 * jag * big + rng.uniform(-1, 1)))
            cut = fracture(hull, rng, max(7, min(15, planes)), 0.52 + 0.48 * jag, steep_bias=0.22)
            pieces.append(cut)
            if shape == "boulder" and jag >= 0.30:
                pieces.extend(_add_wedged_shoulders(cut, rng, jag))

    # Build unified bmesh of all pieces
    bm = bmesh.new()
    for q in pieces:
        h = _hull_bm(q)
        tmp = bpy.data.meshes.new("_tmp_piece")
        h.to_mesh(tmp)
        h.free()
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)

    # Normalize to unit box then scale to metres
    lo = Vector([min(v.co[i] for v in bm.verts) for i in range(3)])
    hi = Vector([max(v.co[i] for v in bm.verts) for i in range(3)])
    size = Vector((float(p["size_x"]), float(p["size_y"]), float(p["size_z"])))
    for v in bm.verts:
        for i in range(3):
            v.co[i] = ((v.co[i] - (lo[i] + hi[i]) / 2) / max(hi[i] - lo[i], 1e-6)) * size[i]

    budget = int(p.get("face_budget", 5000))
    coarse_faces = len(bm.faces)
    _subdivide_to(bm, budget)

    _apply_fissures_and_detail(bm, rng, size, jag, cracks, sharp_angle, seed)

    # Ground z_min = 0
    zmin = min(v.co.z for v in bm.verts)
    for v in bm.verts:
        v.co.z -= zmin

    bm.normal_update()
    n_sharp = _mark_sharp(bm, sharp_angle)

    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.update()

    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    dom = ensure_corner_normals(ob)

    info = {
        "style": "jagged_v2",
        "pieces": len(pieces),
        "coarse_faces": coarse_faces,
        "tris": len(me.polygons),
        "sharp_edges": n_sharp,
        "normals_domain": me.normals_domain,
        "normals_before": dom,
    }
    return ob, info

def apply_sharp_edges(ob, angle_deg: float = SHARP_ANGLE_DEG) -> int:
    """Mark sharp edges on an existing Blender mesh object (used after LOD decimation)."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    sharp = _mark_sharp(bm, angle_deg)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()
    return sharp


build_jagged_object = build_jagged_v2_object


def build_jagged_bake_material(base_mat, size_max: float, cracks: float):
    """Add Kara's edge wear (brighter convex edges), light crack darkening and nothing else to the granite
    bake material's Base Color. Bevel + Ambient Occlusion shader nodes are evaluated by the Cycles colour bake."""
    nt = base_mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bc = bsdf.inputs["Base Color"]
    src = bc.links[0].from_socket if bc.is_linked else None
    if src is None:
        return base_mat
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    bev = nt.nodes.new("ShaderNodeBevel")
    bev.samples = 8
    bev.inputs["Radius"].default_value = max(0.01, 0.015 * size_max)
    dot = nt.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    nt.links.new(bev.outputs["Normal"], dot.inputs[0])
    nt.links.new(geo.outputs["Normal"], dot.inputs[1])
    edge = nt.nodes.new("ShaderNodeMapRange")
    edge.inputs["From Min"].default_value = 0.97
    edge.inputs["From Max"].default_value = 0.80
    edge.inputs["To Min"].default_value = 0.0
    edge.inputs["To Max"].default_value = 1.0
    edge.clamp = True
    nt.links.new(dot.outputs["Value"], edge.inputs["Value"])
    pt = nt.nodes.new("ShaderNodeMath")
    pt.operation = "GREATER_THAN"
    pt.inputs[1].default_value = 0.5
    nt.links.new(geo.outputs["Pointiness"], pt.inputs[0])
    convex = nt.nodes.new("ShaderNodeMath")
    convex.operation = "MULTIPLY"
    nt.links.new(edge.outputs["Result"], convex.inputs[0])
    nt.links.new(pt.outputs["Value"], convex.inputs[1])
    wear_k = nt.nodes.new("ShaderNodeMath")
    wear_k.operation = "MULTIPLY"
    wear_k.inputs[1].default_value = 0.85
    nt.links.new(convex.outputs["Value"], wear_k.inputs[0])
    # Lift base granite brightness so jagged v2 rocks target ~135-140/255 mean albedo.
    lift = nt.nodes.new("ShaderNodeHueSaturation")
    lift.inputs["Value"].default_value = 0.88
    nt.links.new(src, lift.inputs["Color"])
    bright = nt.nodes.new("ShaderNodeMix")
    bright.data_type = "RGBA"
    bright.blend_type = "SCREEN"
    bright.inputs["B"].default_value = (0.45, 0.44, 0.41, 1.0)
    nt.links.new(wear_k.outputs["Value"], bright.inputs["Factor"])
    nt.links.new(lift.outputs["Color"], bright.inputs["A"])
    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.only_local = True
    ao.samples = 8
    ao.inputs["Distance"].default_value = max(0.02, 0.05 * size_max)
    cav = nt.nodes.new("ShaderNodeMath")
    cav.operation = "SUBTRACT"
    cav.inputs[0].default_value = 1.0
    nt.links.new(ao.outputs["AO"], cav.inputs[1])
    ck = nt.nodes.new("ShaderNodeMath")
    ck.operation = "MULTIPLY"
    ck.inputs[1].default_value = 0.14 + 0.28 * max(0.0, min(1.0, cracks))
    nt.links.new(cav.outputs["Value"], ck.inputs[0])
    dark = nt.nodes.new("ShaderNodeMix")
    dark.data_type = "RGBA"
    dark.blend_type = "MULTIPLY"
    dark.inputs["B"].default_value = (0.58, 0.57, 0.55, 1.0)
    nt.links.new(ck.outputs["Value"], dark.inputs["Factor"])
    nt.links.new(bright.outputs["Result"], dark.inputs["A"])
    nt.links.new(dark.outputs["Result"], bc)
    return base_mat

