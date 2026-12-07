"""Base-shape families for GN_Rock_Boulder_v01 (Use Input Mesh path).

build_base_mesh(shape, seed, face_budget, piece_count, split_gap) -> bpy Mesh
  * normalised to the unit box [-0.5, 0.5]^3 (Size X/Y/Z in GN = final bbox)
  * voxel-remeshed so overlapping pieces fuse into one watertight shell and the
    density tracks face_budget (~face_budget tris)
  * point attribute `disp_damp` (0..1) = how much GN noise displacement is
    suppressed (flat cliff backs, small debris, crisp basalt / terrace facets)
'boulder' never comes here: it is the original ico path, unchanged.
"""
from __future__ import annotations

import math
import random

import bmesh
import bpy
from mathutils import Matrix, Vector

SHAPES = (
    "boulder", "slab", "columnar_basalt", "talus", "tor", "split_boulder",
    "cliff_chunk", "spire", "stepped_block", "stacked_ledge", "pebble_pile",
    "boulder_cluster", "rubble_scatter",
)
# shapes whose separate islands are snapped to the ground individually
GROUND_EACH_ISLAND = {"talus", "split_boulder", "pebble_pile", "boulder_cluster", "rubble_scatter"}
SHAPE_SALT = {s: i * 7919 + 13 for i, s in enumerate(SHAPES)}


# ---------------------------------------------------------------------------
# piece primitives (each returns list[(verts, faces)])
# ---------------------------------------------------------------------------

def _from_bm(bm):
    bm.verts.ensure_lookup_table()
    v = [tuple(x.co) for x in bm.verts]
    f = [tuple(x.index for x in face.verts) for face in bm.faces]
    bm.free()
    return v, f


def hull(points):
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in points]
    r = bmesh.ops.convex_hull(bm, input=vs)
    junk = list(set(r.get("geom_interior", [])) | set(r.get("geom_unused", [])))
    junk = [g for g in junk if isinstance(g, bmesh.types.BMVert)]
    if junk:
        bmesh.ops.delete(bm, geom=junk, context="VERTS")
    bm.verts.index_update()
    return _from_bm(bm)


def rand_hull(rng, n, size, center, jitter=0.25, clip=None):
    """Faceted chunk: hull of n jittered points on an ellipsoid."""
    sx, sy, sz = size
    pts = []
    for _ in range(n):
        u, w = rng.uniform(-1, 1), rng.uniform(0, 2 * math.pi)
        r = math.sqrt(1 - u * u)
        k = 1.0 - rng.uniform(0, jitter)
        p = [r * math.cos(w) * k * sx * 0.5, r * math.sin(w) * k * sy * 0.5, u * k * sz * 0.5]
        if clip:
            p = clip(p)
        pts.append((p[0] + center[0], p[1] + center[1], p[2] + center[2]))
    return hull(pts)


def ellipsoid(size, center, subdiv=3, rot_z=0.0):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=0.5)
    m = Matrix.Translation(center) @ Matrix.Rotation(rot_z, 4, "Z") @ Matrix.Diagonal((*size, 1.0))
    bmesh.ops.transform(bm, matrix=m, verts=bm.verts)
    return _from_bm(bm)


def box(lo, hi, rot_z=0.0):
    c = [(a + b) / 2 for a, b in zip(lo, hi)]
    s = [b - a for a, b in zip(lo, hi)]
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    m = Matrix.Translation(c) @ Matrix.Rotation(rot_z, 4, "Z") @ Matrix.Diagonal((*s, 1.0))
    bmesh.ops.transform(bm, matrix=m, verts=bm.verts)
    return _from_bm(bm)


def hex_prism(r, h, cx, cy, tilt=(0.0, 0.0)):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=6,
                          radius1=r, radius2=r, depth=h)
    for v in bm.verts:
        v.co.z += h / 2
        if v.co.z > h * 0.5:
            v.co.z += v.co.x * tilt[0] + v.co.y * tilt[1]
        v.co.x += cx
        v.co.y += cy
    return _from_bm(bm)


def on_ground(piece):
    v, f = piece
    zmin = min(p[2] for p in v)
    return [(p[0], p[1], p[2] - zmin) for p in v], f


# ---------------------------------------------------------------------------
# shape recipes (unit-ish space, z >= 0; normalised afterwards)
# ---------------------------------------------------------------------------

def _slab(rng, n):
    layers = n or rng.randint(3, 4)
    out, z = [], 0.0
    for i in range(layers):
        th = rng.uniform(0.16, 0.24)
        sh = 1.0 - 0.07 * i
        p = rand_hull(rng, 18, (1.0 * sh, 0.85 * sh, th * 2.2), (rng.uniform(-.05, .05), rng.uniform(-.05, .05), 0),
                      jitter=0.18, clip=lambda q, th=th: [q[0], q[1], max(-th / 2, min(th / 2, q[2]))])
        v, f = on_ground(p)
        out.append(([(a, b, c + z) for a, b, c in v], f))
        z += th * 0.92
    return out


def _columnar(rng, n):
    n = max(3, min(19, n or 7))
    r = 0.16
    ap = r * math.cos(math.pi / 6)
    cells = [(0.0, 0.0)]
    for ring in (1, 2):
        for k in range(6):
            a0 = math.radians(30 + 60 * k)
            a1 = math.radians(30 + 60 * (k + 1))
            for j in range(ring):
                t = j / ring
                x = (math.cos(a0) * (1 - t) + math.cos(a1) * t) * ring * 2 * ap
                y = (math.sin(a0) * (1 - t) + math.sin(a1) * t) * ring * 2 * ap
                cells.append((x, y))
    out = []
    for cx, cy in cells[:n]:
        d = math.hypot(cx, cy)
        h = rng.uniform(0.75, 1.0) * (1.0 - 0.35 * d)
        out.append(hex_prism(r * 0.985, h, cx, cy, (rng.uniform(-.25, .25), rng.uniform(-.25, .25))))
    return out


def _talus(rng, n):
    n = max(1, min(6, n or 1))
    out = [on_ground(rand_hull(rng, 9, (1.0, 0.8, 0.6), (0, 0, 0), jitter=0.35))]
    for i in range(1, n):
        a = rng.uniform(0, 2 * math.pi)
        rad = rng.uniform(0.55, 0.8)
        s = rng.uniform(0.3, 0.5)
        v, f = on_ground(rand_hull(rng, 8, (s, s * 0.8, s * 0.6), (0, 0, 0), jitter=0.35))
        out.append(([(x + math.cos(a) * rad, y + math.sin(a) * rad, z) for x, y, z in v], f))
    return out


def _tor(rng, n):
    n = max(2, min(4, n or 3))
    out, z = [], 0.0
    for i in range(n):
        w = 1.0 - 0.18 * i
        h = 0.36 - 0.03 * i
        pts = []
        for _ in range(60):  # rounded-cube cloud: superellipsoid-ish
            p = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1)))
            p = Vector([math.copysign(abs(c) ** 0.45, c) for c in p.normalized()])
            pts.append((p.x * w * 0.5, p.y * w * 0.42, p.z * h * 0.5))
        v, f = on_ground(hull(pts))
        ox, oy, rz = rng.uniform(-.08, .08), rng.uniform(-.08, .08), rng.uniform(-.4, .4)
        rot = Matrix.Rotation(rz, 3, "Z")
        v = [tuple(rot @ Vector(p) + Vector((ox, oy, z))) for p in v]
        out.append((v, f))
        z += h * 0.88
    return out


SPLIT_ANGLE_DEFAULT = 12.0


def _split(rng, gap, angle_deg=0.0):
    """Two halves; angle_deg > 0 pivots each half by +-angle/2 about a hinge line on
    the split plane at ground level (z=0), so the crack is a V open at the top."""
    angle_deg = max(0.0, min(30.0, float(angle_deg or 0.0)))
    gap = (0.16 if angle_deg == 0 else 0.0) if gap is None else gap
    tilt = rng.uniform(-0.35, 0.35)
    ax = Vector((math.cos(tilt), math.sin(tilt), 0.0))
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=0.5)
    base = [Vector((v.co.x, v.co.y * 0.85, v.co.z * 0.75)) for v in bm.verts]
    bm.free()
    out = []
    for sgn in (1, -1):
        pts = []
        for p in base:
            d = p.dot(ax) * sgn
            q = p if d >= 0 else p - ax * (p.dot(ax))  # project onto split plane
            pts.append(tuple(q + ax * sgn * gap * 0.5 + Vector((0, 0, 0))))
        v, f = on_ground(hull(pts))
        if angle_deg > 0:
            hinge = Vector((-ax.y, ax.x, 0.0))
            piv = ax * sgn * gap * 0.5
            R = Matrix.Rotation(math.radians(angle_deg) * 0.5 * sgn, 3, hinge)
            v = [tuple(R @ (Vector(p) - piv) + piv) for p in v]
            v, f = on_ground((v, f))
        out.append((v, f))
    return out


def _cliff(rng, n):
    back = -0.22
    p = rand_hull(rng, 40, (1.0, 0.9, 1.0), (0, 0, 0), jitter=0.3,
                  clip=lambda q: [q[0], max(back, q[1]), q[2]])
    return [on_ground(p)]


def _spire(rng, n):
    pts = []
    rings = 7
    for i in range(rings):
        t = i / (rings - 1)
        r = 0.5 * (1 - t) ** 1.25 + 0.02
        for k in range(7):
            a = rng.uniform(0, 2 * math.pi)
            rr = r * rng.uniform(0.75, 1.0)
            pts.append((rr * math.cos(a) + 0.08 * t, rr * math.sin(a) * 0.85, t * 2.2 * rng.uniform(0.97, 1.0)))
    pts.append((0.12 + rng.uniform(-.05, .05), rng.uniform(-.05, .05), 2.3))
    return [on_ground(hull(pts))]


def _stepped(rng, n):
    n = max(2, min(4, n or 3))
    out = []
    for i in range(n):
        y0 = -0.5 + i * (0.9 / n)
        h = 1.0 - i * (0.75 / n)
        out.append(box((-0.5 + rng.uniform(0, .06), y0, 0.0),
                       (0.5 - rng.uniform(0, .06), 0.5 + rng.uniform(-.03, .03), h),
                       rot_z=rng.uniform(-0.06, 0.06)))
    return out


def _ledge(rng, n):
    n = max(2, min(3, n or rng.randint(2, 3)))
    out, z = [], 0.0
    for i in range(n):
        th = rng.uniform(0.25, 0.32)
        v, f = on_ground(rand_hull(rng, 20, (1.0 - 0.08 * i, 0.8 + 0.1 * i, th * 2), (0, 0, 0), jitter=0.15,
                                   clip=lambda q, th=th: [q[0], q[1], max(-th / 2, min(th / 2, q[2]))]))
        oy = 0.12 * i  # each layer juts further downhill (+Y)
        out.append(([(x + rng.uniform(-.04, .04), y + oy, zz + z) for x, y, zz in v], f))
        z += th * 0.9
    return out


def _pebbles(rng, n):
    n = max(2, min(4, n or rng.randint(2, 4)))
    out = []
    a0 = rng.uniform(0, 2 * math.pi)
    for i in range(n):
        s = rng.uniform(0.45, 0.65) if i else 0.7
        a = a0 + i * 2 * math.pi / max(n - 1, 1)
        rad = 0.0 if i == 0 else s * 0.62 + 0.25
        size = (s, s * rng.uniform(0.7, 0.9), s * rng.uniform(0.4, 0.55))
        out.append(on_ground(ellipsoid(size, (rad * math.cos(a), rad * math.sin(a), 0), 3, rng.uniform(0, 3))))
    return out


CLUSTER_SPREAD_DEFAULT = 0.5


def _cluster(rng, n, spread=CLUSTER_SPREAD_DEFAULT):
    """Main boulder + satellites placed around it. spread scales the centre distance
    relative to the nominal touching distance (r_main + r_sat): k = 0.85*(0.45 + 0.6*spread)
    0 -> fused lump, 0.5 (default) -> separate boulders touching / slightly overlapping at
    the base, 1 -> small gaps between boulders."""
    n = max(3, min(5, n or rng.randint(3, 5)))
    spread = max(0.0, min(1.0, float(spread)))
    k = 0.85 * (0.45 + 0.6 * spread)  # 0.85: hull points sit inside the nominal ellipsoid
    main = (0.8, 0.7, 0.7)
    out = [on_ground(rand_hull(rng, 22, main, (0, 0, 0)))]
    a0 = rng.uniform(0, 2 * math.pi)
    for i in range(1, n):
        a = a0 + (i - 1) * 2 * math.pi / (n - 1) + rng.uniform(-0.35, 0.35)  # even ring, jittered
        s = rng.uniform(0.45, 0.65)
        r_main = 0.5 * (abs(math.cos(a)) * main[0] + abs(math.sin(a)) * main[1])
        rad = (r_main + 0.5 * s * 0.95) * k
        v, f = on_ground(rand_hull(rng, 20, (s, s * 0.9, s * 0.8), (0, 0, 0)))
        out.append(([(x + rad * math.cos(a), y + rad * math.sin(a), z) for x, y, z in v], f))
    return out


def _rubble(rng, n):
    n = max(3, min(16, n or 8))
    out = [on_ground(rand_hull(rng, 24, (0.75, 0.65, 0.6), (0, 0, 0)))]
    for i in range(n):
        a = 2 * math.pi * i / n + rng.uniform(-0.3, 0.3)
        rad = rng.uniform(0.6, 0.85)
        s = rng.uniform(0.11, 0.2)
        v, f = on_ground(rand_hull(rng, 8, (s, s * 0.85, s * 0.7), (0, 0, 0), jitter=0.35))
        out.append(([(x + rad * math.cos(a), y + rad * math.sin(a), z) for x, y, z in v], f))
    return out


RECIPES = {
    "slab": _slab, "columnar_basalt": _columnar, "talus": _talus, "tor": _tor,
    "cliff_chunk": _cliff, "spire": _spire, "stepped_block": _stepped,
    "stacked_ledge": _ledge, "pebble_pile": _pebbles, "boulder_cluster": _cluster,
    "rubble_scatter": _rubble,
}
# base displacement damp per shape (keep crisp facets readable)
BASE_DAMP = {"columnar_basalt": 0.55, "stepped_block": 0.45, "talus": 0.35, "spire": 0.2,
             "slab": 0.25, "split_boulder": 0.5, "stacked_ledge": 0.25, "cliff_chunk": 0.15}


def _damp_fn(shape, co):
    d = BASE_DAMP.get(shape, 0.0)
    if shape == "cliff_chunk":  # flat back (−Y, into the terrain) must stay flat
        d = max(d, min(1.0, max(0.0, 1.0 - (co.y + 0.5) / 0.12)))
    if shape == "rubble_scatter" and math.hypot(co.x * 1.7, co.y * 1.7) > 0.6:
        d = 0.75  # small debris: no blobbing
    return d


# ---------------------------------------------------------------------------

def build_base_mesh(shape: str, seed: int, face_budget: int, piece_count: int = 0,
                    split_gap: float | None = None,
                    cluster_spread: float = CLUSTER_SPREAD_DEFAULT,
                    split_angle: float = 0.0) -> bpy.types.Mesh:
    if shape not in RECIPES and shape != "split_boulder":
        raise ValueError(f"shape {shape!r} has no base recipe")
    rng = random.Random(int(seed) * 1000003 + SHAPE_SALT[shape])
    if shape == "split_boulder":
        pieces = _split(rng, split_gap, split_angle)
    elif shape == "boulder_cluster":
        pieces = _cluster(rng, int(piece_count or 0), cluster_spread)
    else:
        pieces = RECIPES[shape](rng, int(piece_count or 0))

    verts, faces = [], []
    for v, f in pieces:
        o = len(verts)
        verts += v
        faces += [tuple(i + o for i in face) for face in f]
    # normalise to unit box, bottom at z=-0.5
    lo = [min(p[i] for p in verts) for i in range(3)]
    hi = [max(p[i] for p in verts) for i in range(3)]
    verts = [tuple((p[i] - (lo[i] + hi[i]) / 2) / max(hi[i] - lo[i], 1e-6) for i in range(3)) for p in verts]

    raw = bpy.data.meshes.new("_shape_raw")
    raw.from_pydata(verts, [], faces)
    raw.validate()
    bm = bmesh.new()
    bm.from_mesh(raw)
    area = sum(f.calc_area() for f in bm.faces)
    bm.free()
    ob = bpy.data.objects.new("_shape_raw", raw)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new("vox", "REMESH")
    mod.mode = "VOXEL"
    mod.voxel_size = max(0.006, math.sqrt(area / max(face_budget / 2.0, 50)))
    mod.adaptivity = 0.0
    deps = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(deps), depsgraph=deps)
    tri = 2 * len(me.polygons)
    if tri > 1.15 * face_budget or tri < 0.7 * face_budget:  # one corrective pass
        bpy.data.meshes.remove(me)
        mod.voxel_size = max(0.006, mod.voxel_size * math.sqrt(tri / float(face_budget)))
        bpy.context.view_layer.update()
        deps = bpy.context.evaluated_depsgraph_get()
        me = bpy.data.meshes.new_from_object(ob.evaluated_get(deps), depsgraph=deps)
    bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.meshes.remove(raw)
    # re-normalise (voxels grow the bbox by ~half a voxel)
    vs = me.vertices
    lo = [min(v.co[i] for v in vs) for i in range(3)]
    hi = [max(v.co[i] for v in vs) for i in range(3)]
    for v in vs:
        v.co = Vector([(v.co[i] - (lo[i] + hi[i]) / 2) / max(hi[i] - lo[i], 1e-6) for i in range(3)])
    att = me.attributes.new("disp_damp", "FLOAT", "POINT")
    att.data.foreach_set("value", [_damp_fn(shape, v.co) for v in vs])
    me.name = f"_base_{shape}"
    me.update()
    return me
