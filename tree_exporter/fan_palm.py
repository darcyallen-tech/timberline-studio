"""Generic North American fan palm (Washingtonia / Sabal palmetto style).

Tall slender trunk, slightly tapered, with a repeating leaf-base ring UV. Crown of
palmate fan fronds as alpha cards. Optional skirt of dead fronds. Bottom of the
trunk is the origin (z = 0); a sink, when set, is the only geometry below ground.
One seeded plan feeds LOD 0 and LOD 1 meshes. export_tree.py fills an MB with those
and uses the same impostor billboard for LOD 2 as the other species. fill(lod=2)
is the coarse geometric crown (tested here) and is not the shipped impostor.
"""
from __future__ import annotations

import math
import random

# Live crown: leaflets per frond at each LOD. LOD2 is a few whole-frond cards.
LEAFLETS = {0: 9, 1: 3, 2: 1}
# How many live fronds to keep, as a fraction of the seeded count.
FROND_KEEP = {0: 1.0, 1: 0.55, 2: 0.28}
SKIRT_LEAFLETS = {0: 5, 1: 1, 2: 1}
TRUNK_SIDES = {0: 12, 1: 8, 2: 6}
TRUNK_STEP = {0: 0.42, 1: 1.15, 2: 2.4}

DEFAULT_FRONDS = 28
DEFAULT_SKIRT = 0.35
DEFAULT_LEAN = 0.06
DEFAULT_HEIGHT = 12.0
BARK_TILE_V = 0.16  # metres per leaf-base ring repeat


def _clamp(v, lo, hi):
    return max(lo, min(hi, v))


def _f(p, key, default, lo, hi):
    v = p.get(key) if isinstance(p, dict) else None
    if v is None:
        v = default
    try:
        v = float(v)
    except (TypeError, ValueError):
        v = float(default)
    return _clamp(v, lo, hi)


def _vec(x, y, z, Vector):
    return Vector((float(x), float(y), float(z))) if Vector is not None else (float(x), float(y), float(z))


def _xyz(v):
    if isinstance(v, (tuple, list)):
        return float(v[0]), float(v[1]), float(v[2])
    return float(v.x), float(v.y), float(v.z)


def _sub(a, b):
    ax, ay, az = _xyz(a)
    bx, by, bz = _xyz(b)
    return ax - bx, ay - by, bz - bz


def _add(a, b, s=1.0):
    ax, ay, az = a
    bx, by, bz = b
    return (ax + bx * s, ay + by * s, az + bz * s)


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _norm(a):
    l = math.sqrt(_dot(a, a)) or 1.0
    return (a[0] / l, a[1] / l, a[2] / l)


def _newell(pts):
    nx = ny = nz = 0.0
    n = len(pts)
    for i in range(n):
        a, b = pts[i], pts[(i + 1) % n]
        nx += (a[1] - b[1]) * (a[2] + b[2])
        ny += (a[2] - b[2]) * (a[0] + b[0])
        nz += (a[0] - b[0]) * (a[1] + b[1])
    return (nx, ny, nz)


class _MB:
    """Stand-in for export_tree.MB, enough for tri counts and winding checks."""

    def __init__(self):
        self.v, self.f, self.uv, self.mat, self.smooth, self.ln, self.fax = [], [], [], [], [], [], []
        self.cur_ax = None

    def add_v(self, co):
        self.v.append(_xyz(co))
        return len(self.v) - 1

    def face(self, idx, uvs, mat=0, smooth=True, lnorm=None):
        self.f.append(tuple(idx))
        self.uv.append([tuple(u) for u in uvs])
        self.mat.append(mat)
        self.smooth.append(smooth)
        self.ln.append(lnorm)
        self.fax.append(self.cur_ax)

    def ntris(self):
        return sum(len(f) - 2 for f in self.f)


def plan_palm(p):
    """Seeded palm, independent of LOD. Heights are metres. Origin is the trunk base."""
    seed = int(p.get("seed") or 1)
    rng = random.Random(seed * 7907 + 17)
    H = _f(p, "height_m", DEFAULT_HEIGHT, 3.0, 90.0)
    crown_w = p.get("crown_width_m")
    if crown_w is None:
        crown_w = 0.55 * H
    crown_w = _clamp(float(crown_w), 1.2, 40.0)
    reach = 0.5 * crown_w
    base_n = int(round(_f(p, "frond_count", DEFAULT_FRONDS, 8, 64)))
    n_live = int(_clamp(round(base_n * float(rng.uniform(0.88, 1.12))), 8, 64))
    skirt = _f(p, "skirt", DEFAULT_SKIRT, 0.0, 1.0)
    n_skirt = int(round(skirt * 0.45 * n_live))
    lean = _f(p, "trunk_lean", DEFAULT_LEAN, 0.0, 1.0)
    lean *= float(rng.uniform(0.75, 1.25))
    lean = _clamp(lean, 0.0, 1.0)
    lean_dir = float(rng.uniform(0, 2 * math.pi))
    r_base = _clamp(0.018 * H * float(rng.uniform(0.92, 1.08)), 0.08, 0.55)
    r_top = r_base * float(rng.uniform(0.62, 0.78))
    phase = float(rng.uniform(0, 2 * math.pi))
    sink = _clamp(float(p.get("sink_m") or 0.0), 0.0, 2.0)
    fronds = []
    for i in range(n_live):
        az = phase + 2 * math.pi * i / n_live + float(rng.uniform(-0.08, 0.08))
        elev = math.radians(float(rng.uniform(18, 58)))
        length = reach * float(rng.uniform(0.78, 1.08))
        fan = math.radians(float(rng.uniform(95, 125)))
        fronds.append({"skirt": False, "az": az, "elev": elev, "length": length, "fan": fan,
                       "order": i})
    for i in range(n_skirt):
        az = phase + 2 * math.pi * (i + 0.5) / max(1, n_skirt) + float(rng.uniform(-0.2, 0.2))
        elev = math.radians(float(rng.uniform(-75, -25)))
        length = reach * float(rng.uniform(0.55, 0.9))
        fan = math.radians(float(rng.uniform(70, 100)))
        fronds.append({"skirt": True, "az": az, "elev": elev, "length": length, "fan": fan,
                       "order": n_live + i})
    return {
        "seed": seed, "height_m": H, "crown_width_m": crown_w, "reach": reach,
        "frond_count": n_live, "skirt_count": n_skirt, "skirt": skirt,
        "lean": lean, "lean_dir": lean_dir, "r_base": r_base, "r_top": r_top,
        "sink_m": sink, "fronds": fronds, "origin": "bottom",
    }


def _axis_at(pl, z):
    """Trunk centre and radius at height z. Offset is 0 at z = 0 (bottom origin)."""
    H = pl["height_m"]
    u = 0.0 if H <= 0 else _clamp(z / H, 0.0, 1.0)
    r = pl["r_base"] + (pl["r_top"] - pl["r_base"]) * u
    # Same lean rule as the other species: 0.40 * H * lean at the top, quadratic, zero at the base.
    off = 0.40 * H * pl["lean"] * u * u
    x = off * math.cos(pl["lean_dir"])
    y = off * math.sin(pl["lean_dir"])
    return (x, y, z), r


def _ring(pl, z, sides):
    c, r = _axis_at(pl, z)
    pts = []
    for j in range(sides):
        th = 2 * math.pi * j / sides
        pts.append((c[0] + r * math.cos(th), c[1] + r * math.sin(th), z))
    return pts, c, r


def _add_quad(mb, pts, uvs, mat, normal, Vector):
    """pts: 4 xyz tuples. Flip so the geometric normal agrees with `normal`."""
    n = _newell(pts)
    if _dot(n, normal) < 0:
        pts = [pts[0], pts[3], pts[2], pts[1]]
        uvs = [uvs[0], uvs[3], uvs[2], uvs[1]]
        n = _newell(pts)
    ids = [mb.add_v(_vec(*q, Vector)) for q in pts]
    ln = _vec(*_norm(n), Vector) if Vector is not None else _norm(n)
    mb.face(ids, uvs, mat=mat, smooth=(mat == 0), lnorm=None if mat == 0 else ln)
    return ids


def _trunk(mb, pl, lod, Vector):
    H = pl["height_m"]
    sink = pl["sink_m"]
    sides = TRUNK_SIDES[lod]
    step = TRUNK_STEP[lod]
    zs = []
    if sink > 0.02:
        zs.append(-sink)
    z = 0.0
    while z < H - 0.05:
        zs.append(round(z, 4))
        z += step
    zs.append(round(H, 4))
    zs = sorted(set(zs))
    rings = []
    for z in zs:
        pts, c, r = _ring(pl, z, sides)
        rings.append(pts)
    n0 = len(mb.v)
    # Side quads. cur_ax is the stem segment so the exporter's outward-normal check can run.
    for i in range(len(rings) - 1):
        c0, _ = _axis_at(pl, zs[i])
        c1, _ = _axis_at(pl, zs[i + 1])
        mb.cur_ax = (_vec(*c0, Vector), _vec(*c1, Vector), "trunk")
        for j in range(sides):
            j2 = (j + 1) % sides
            a, b = rings[i][j], rings[i][j2]
            d, c = rings[i + 1][j], rings[i + 1][j2]
            outward = _norm(_add(_add(a, b), _add(c, d)))
            # outward from the axis, not from the world origin
            mid = ((a[0] + b[0] + c[0] + d[0]) / 4, (a[1] + b[1] + c[1] + d[1]) / 4, (a[2] + b[2] + c[2] + d[2]) / 4)
            axis_mid = ((c0[0] + c1[0]) / 2, (c0[1] + c1[1]) / 2, (c0[2] + c1[2]) / 2)
            outward = _norm(_sub(mid, axis_mid))
            u0, u1 = j / sides, (j + 1) / sides
            v0, v1 = zs[i] / BARK_TILE_V, zs[i + 1] / BARK_TILE_V
            _add_quad(mb, [a, b, c, d], [(u0, v0), (u1, v0), (u1, v1), (u0, v1)], 0, outward, Vector)
    # Cap the top so the crown does not show an open pipe. No stem axis: the cap faces the sky.
    top = rings[-1]
    mb.cur_ax = None
    center = mb.add_v(_vec(*_axis_at(pl, zs[-1])[0], Vector))
    ring_ids = [mb.add_v(_vec(*q, Vector)) for q in top]
    for j in range(sides):
        j2 = (j + 1) % sides
        mb.face((center, ring_ids[j], ring_ids[j2]), [(0.5, 0.5), (j / sides, 0.0), (j2 / sides, 0.0)], mat=0, smooth=True, lnorm=None)
    return n0, len([f for f in mb.f]), zs[-1]


def _frond_cards(mb, pl, fr, lod, Vector):
    """Palmate fan: leaflets share a petiole and spread in the frond plane."""
    H = pl["height_m"]
    origin, r_top = _axis_at(pl, H * 0.985)
    # Petiole leaves the trunk just inside the bark.
    az, elev = fr["az"], fr["elev"]
    heading = (math.cos(az) * math.cos(elev), math.sin(az) * math.cos(elev), math.sin(elev))
    side = _norm((-math.sin(az), math.cos(az), 0.0))
    up = _norm(_cross(side, heading))
    attach = _add(origin, heading, r_top * 0.15)
    petiole = fr["length"] * (0.42 if not fr["skirt"] else 0.35)
    fan_root = _add(attach, heading, petiole)
    n_leaf = SKIRT_LEAFLETS[lod] if fr["skirt"] else LEAFLETS[lod]
    fan = fr["fan"]
    length = fr["length"] * (0.85 if fr["skirt"] else 1.0)
    ids = []
    for k in range(n_leaf):
        t = 0.5 if n_leaf == 1 else k / (n_leaf - 1)
        ang = (t - 0.5) * fan
        ca, sa = math.cos(ang), math.sin(ang)
        direction = _norm((heading[0] * ca + side[0] * sa, heading[1] * ca + side[1] * sa, heading[2] * ca + side[2] * sa))
        # Leaflets overlap along the costa and reach the tip of the fan.
        base = _add(fan_root, direction, length * 0.02)
        tip = _add(fan_root, direction, length * (0.55 if lod == 2 else 1.0))
        half = length * (0.16 if lod < 2 else 0.28) * (0.55 if fr["skirt"] else 1.0)
        right = _norm(_cross(direction, up if not fr["skirt"] else (up[0], up[1], up[2] - 0.4)))
        a = _add(base, right, -half)
        b = _add(base, right, half)
        c = _add(tip, right, half * 0.22)
        d = _add(tip, right, -half * 0.22)
        normal = up if not fr["skirt"] else _norm((up[0], up[1], up[2] - 1.2))
        ids += _add_quad(mb, [a, b, c, d], [(0, 0), (1, 0), (1, 1), (0, 1)], 1, normal, Vector)
    return attach, ids


def fill(mb, p, lod, Vector=None):
    """Write one LOD into mb. Returns counts the exporter and the tests both read."""
    lod = int(lod)
    pl = plan_palm(p)
    before = len(mb.f)
    trunk_v0, _f0, _top = _trunk(mb, pl, lod, Vector)
    n_trunk_v = len(mb.v)
    trunk_tris = mb.ntris()
    live = [f for f in pl["fronds"] if not f["skirt"]]
    skirt = [f for f in pl["fronds"] if f["skirt"]]
    keep_n = max(4 if lod < 2 else 3, int(round(len(live) * FROND_KEEP[lod])))
    # Stable subset: lowest order indexes, so LOD1/2 are the same crown seen coarser.
    live_k = live[:keep_n]
    skirt_k = skirt[:max(0, int(round(len(skirt) * FROND_KEEP[lod])))] if lod < 2 or pl["skirt"] > 0 else []
    if lod == 2:
        skirt_k = skirt[:min(3, len(skirt))]
    anchors = []
    anchor_ids = []
    for fr in live_k + skirt_k:
        attach, ids = _frond_cards(mb, pl, fr, lod, Vector)
        anchors.append(attach)
        anchor_ids.append(ids[:1])
    cards = sum(1 for m in mb.mat[before:] if m == 1)
    # Crown width from the leaf vertices only.
    leaf_v = [mb.v[i] for f, m in zip(mb.f, mb.mat) if m == 1 for i in f]
    if leaf_v:
        xs = [v[0] for v in leaf_v]
        ys = [v[1] for v in leaf_v]
        zs = [v[2] for v in leaf_v]
        bounds = {"x_min": min(xs), "x_max": max(xs), "y_min": min(ys), "y_max": max(ys),
                  "z_min": min(zs), "z_max": max(zs)}
        width = 0.5 * ((max(xs) - min(xs)) + (max(ys) - min(ys)))
    else:
        bounds = {"x_min": 0, "x_max": 0, "y_min": 0, "y_max": 0, "z_min": 0, "z_max": pl["height_m"]}
        width = 0.0
    trunk_z = [mb.v[i][2] for f, m in zip(mb.f, mb.mat) if m == 0 for i in f]
    return {
        "plan": pl,
        "tris": mb.ntris(),
        "wood_tris": trunk_tris,
        "trunk_tris": trunk_tris,
        "cards": cards,
        "f_trunk": sum(1 for m in mb.mat if m == 0),
        "n_trunk_v": n_trunk_v,
        "anchors": anchors,
        "anchor_ids": anchor_ids,
        "bounds": {k: round(float(v), 4) for k, v in bounds.items()},
        "crown_width": round(float(width), 4),
        "trunk_z_min": round(min(trunk_z) if trunk_z else 0.0, 4),
        "trunk_z_max": round(max(trunk_z) if trunk_z else 0.0, 4),
        "lod": lod,
        "live_fronds": len(live_k),
        "skirt_fronds": len(skirt_k),
    }


def tri_counts(p):
    out = {}
    for lod in (0, 1, 2):
        info = fill(_MB(), p, lod)
        out[f"lod{lod}"] = {"tris": info["tris"], "wood_tris": info["wood_tris"], "cards": info["cards"],
                            "live_fronds": info["live_fronds"], "skirt_fronds": info["skirt_fronds"]}
    return out


def _self_test():
    p = {"species": "fan_palm", "height_m": 12, "seed": 7, "frond_count": 28, "skirt": 0.35, "trunk_lean": 0.06, "sink_m": 0.0}
    a = plan_palm(p)
    b = plan_palm(p)
    assert a["frond_count"] == b["frond_count"] and a["fronds"][0]["az"] == b["fronds"][0]["az"], "seed stable"
    c = plan_palm({**p, "seed": 8})
    assert (c["fronds"][0]["az"] != a["fronds"][0]["az"]) or c["frond_count"] != a["frond_count"] or c["lean_dir"] != a["lean_dir"], "seed changes the crown"
    assert a["frond_count"] >= 8 and a["skirt_count"] >= 1, "fronds and skirt"
    assert abs(a["height_m"] - 12) < 1e-6
    counts = {}
    for lod in (0, 1, 2):
        mb = _MB()
        info = fill(mb, p, lod)
        counts[lod] = info
        assert info["trunk_z_min"] >= -1e-4, f"lod{lod} trunk below the origin"
        assert info["trunk_z_max"] <= p["height_m"] + 0.05
        # Trunk side faces point outward.
        bad = 0
        for f, ax, mat in zip(mb.f, mb.fax, mb.mat):
            if mat != 0 or ax is None:
                continue
            pts = [mb.v[i] for i in f]
            n = _newell(pts)
            p0, p1, _k = ax
            # ax stored as tuples when Vector is None
            p0, p1 = _xyz(p0), _xyz(p1)
            cen = tuple(sum(q[i] for q in pts) / len(pts) for i in range(3))
            axis = tuple((p0[i] + p1[i]) / 2 for i in range(3))
            if _dot(n, _sub(cen, axis)) <= 0:
                bad += 1
        assert bad == 0, f"lod{lod} inward trunk faces {bad}"
        assert info["tris"] > info["wood_tris"] >= 12
        assert info["cards"] >= 3
    assert counts[0]["tris"] > counts[1]["tris"] > counts[2]["tris"], "LOD chain gets coarser"
    # Skirt off removes dead fronds.
    bare = plan_palm({**p, "skirt": 0})
    assert bare["skirt_count"] == 0
    # Lean stays on the base.
    leaned = plan_palm({**p, "trunk_lean": 0.4, "seed": 3})
    base, _ = _axis_at(leaned, 0)
    top, _ = _axis_at(leaned, leaned["height_m"])
    assert abs(base[0]) < 1e-6 and abs(base[1]) < 1e-6 and math.hypot(top[0], top[1]) > 0.2
    report = {
        "height_m": a["height_m"],
        "frond_count": a["frond_count"],
        "skirt_count": a["skirt_count"],
        "lean": round(a["lean"], 4),
        "r_base_m": round(a["r_base"], 3),
        "r_top_m": round(a["r_top"], 3),
        "crown_width_m": round(a["crown_width_m"], 2),
        "lod0_tris": counts[0]["tris"],
        "lod1_tris": counts[1]["tris"],
        "lod2_tris": counts[2]["tris"],
        "lod0_wood": counts[0]["wood_tris"],
        "lod0_cards": counts[0]["cards"],
        "lod1_cards": counts[1]["cards"],
        "lod2_cards": counts[2]["cards"],
        "origin": "bottom",
    }
    print("FAN_PALM " + __import__("json").dumps(report))
    return report


if __name__ == "__main__":
    _self_test()
