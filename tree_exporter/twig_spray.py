"""twig_spray.py - procedural broadleaf twig-spray leaf atlas (Timberline 0.1.71, tree_exporter v2.8.9).

Draws a C x R grid of different short twig sprays (one per square tile): a visible tapering twig from the
bottom-centre stem end, opposite (maple) or alternate leaf pairs on long petioles at true relative scale,
40-50 % transparent space, anti-aliased cut-out alpha (no square card edges), darker toward the twig base,
per-leaf colour variation toned toward the conifer greens. Pure numpy (runs in Blender's Python and the
texgen venv); writes RGBA PNG plus a sidecar <name>.atlas.json the exporter reads:

  {"kind": "twig_spray", "grid": [C, R], "tiles": C*R, "pivot": [0.5, 0.015],   # tile-local UV, v up, v=0 at stem
   "leaf_len_frac": ..., "spray_len_frac": ..., "coverage": [...], "species": "bigleaf_maple", ...}

CLI:  python twig_spray.py --out F:/.../Bigleafmaple_twigspray1.png [--species bigleaf_maple] [--res 1024] [--grid 2 2] [--seed 1]

1.4.0 (Timberline 0.1.84): weeping_willow uses layout "strand": a square texture split into 8 x 1 tall tiles (1:8), each one
long pendulous yellow-green branchlet with alternate linear-lanceolate, finely serrate leaves (some showing the paler
grey-green underside). Sidecar kind "willow_strand", grid [8, 1], pivot [0.5, 0.004] (stem end at the bottom, v up).
Leaves sit in the green hue band (75-100 deg) and the twig is yellow-green (~65 deg), so the green-only tint rules
treat the whole strand as foliage (no brown wood in the atlas).

1.5.0 (Timberline 0.1.86): strand_atlas_from_cards() builds the same willow_strand atlas from a plain leaf / twig card
(a texgen twig set, or twig_spray tiles): the card is stacked stem-to-tip up each tall tile, so the exporter can use the
user's own leaf texture for the willow instead of the procedural stand-in.

1.5.1 (Tester, exporter v2.9.4): the card stack no longer runs off the free end of the tile (leaves were cut flat at the
tile edge -> a straight line along the curtain bottom). The last card is scaled down so its tip stays below a free-end
margin (2.5 % of the tile height) and the alpha fades out across that margin; meta free_end_edge_opaque reports the
outermost 4 rows (max over tiles, alpha > 0.5).
"""
import json, math, os, struct, sys, zlib
import numpy as np

VERSION = "twig_spray 1.5.1"

# Leaf models. lobes: (angle deg from midrib, length rel, half-width deg). arrangement opposite|alternate.
SPECIES = {
    # 1.1.0 (Darcy, 0.1.71 review: "bigleaf maple leaves should be big"): big five-lobed leaves in sprays of 4-6
    # (1-3 opposite pairs + terminal) fanned on long petioles; each tile is a short branch carrying 2-3 such sprays, the
    # leaf size fitted per tile to ~50% opaque. 3 sprays per tile keep the cards as big (and the crown as full) as 0.1.71
    # inside the 8000-tri LOD0 budget (a single 4-6 leaf spray per tile needs ~3x the cards; layout "fan", species bigleaf_maple_fan).
    "bigleaf_maple": {"arr": "opposite", "lobes": [(0, 1.00, 40), (54, 0.90, 36), (-54, 0.90, 36), (108, 0.55, 30), (-108, 0.55, 30)],
                      "core": 0.32, "teeth": (5, 0.07), "petiole": (0.30, 0.45), "layout": "cluster",
                      "fan": [(2, True), (3, False), (2, False), (2, True)],   # (opposite pairs, terminal) -> 5, 6, 4, 5 leaves a spray
                      "sprays": [3, 3, 3, 3],                                  # sprays per tile
                      "leaf_len": 0.26, "hsv": (95.0, 0.50, 0.44), "vein": 0.10, "coverage_target": 0.52},
    "bigleaf_maple_fan": None,   # filled below: one 4-6 leaf spray per tile (Modder's suggestion; needs ~3x the LOD0 cards)
    "vine_maple": {"arr": "opposite", "lobes": [(0, 1.0, 24), (40, 0.95, 22), (-40, 0.95, 22), (80, 0.85, 20), (-80, 0.85, 20), (120, 0.6, 18), (-120, 0.6, 18)],
                   "core": 0.38, "teeth": (11, 0.05), "petiole": (0.45, 0.7), "pairs": ((2, 3), (3, 3)), "leaf_len": 0.24,
                   "side": (1, 1), "side_nodes": (1, 2), "hsv": (92.0, 0.52, 0.42), "vein": 0.08, "coverage_target": 0.50},
    "red_alder": {"arr": "alternate", "lobes": [(0, 1.0, 95)], "core": 0.55, "teeth": (18, 0.035), "petiole": (0.18, 0.28),
                  "pairs": ((5, 6), (6, 7)), "leaf_len": 0.22, "ovate": True, "side": (1, 1), "side_nodes": (2, 3),
                  "hsv": (100.0, 0.50, 0.36), "vein": 0.08, "coverage_target": 0.50},
}


SPECIES["bigleaf_maple_fan"] = dict(SPECIES["bigleaf_maple"], layout="fan", leaf_len=0.48)

# 1.2.0 (Timberline 0.1.74 broadleaf rollout, Darcy Nov 21): every PNW broadleaf gets a twig-spray atlas. Small-leaf
# species use layout "branch": one leafy branchlet per tile (main twig + 4-6 alternating side shoots, each carrying
# 4-8 leaves), so the leaf is ~0.12-0.18 of the tile and a ~1.2-2 m card shows 30-70 leaves at near-real size.
# blade = (a, b, c0, tip): ellipse semi-axes along / across the midrib, centre offset from the petiole end, acuminate tip.
_BR = {"layout": "branch", "ovate": True, "coverage_target": 0.46}
SPECIES.update({
    "vine_maple": dict(SPECIES["vine_maple"], layout="branch", coverage_target=0.46, shoots=(4, 5), shoot_nodes=(3, 4), leaf_len=0.15),
    "red_alder": dict(SPECIES["red_alder"], **_BR, blade=(0.56, 0.36, 0.44, 0.06), shoots=(5, 6), shoot_nodes=(5, 7), leaf_len=0.14),
    "black_cottonwood": dict(_BR, fixed_len=True, sub_nodes=(5, 7), sub=(3, 4), arr="alternate", lobes=[(0, 1.0, 90)], core=0.5, blade=(0.56, 0.30, 0.45, 0.28), teeth=(24, 0.02),
                             petiole=(0.30, 0.45), shoots=(6, 7), shoot_nodes=(5, 7), leaf_len=0.085, hsv=(102.0, 0.55, 0.33), vein=0.07),
    "trembling_aspen": dict(_BR, arr="alternate", lobes=[(0, 1.0, 90)], core=0.5, blade=(0.50, 0.46, 0.47, 0.14), teeth=(14, 0.03),
                            petiole=(0.60, 0.90), shoots=(5, 6), shoot_nodes=(5, 7), leaf_len=0.11, hsv=(84.0, 0.55, 0.47), vein=0.06),
    "paper_birch": dict(_BR, fixed_len=True, sub_nodes=(5, 7), sub=(3, 4), arr="alternate", lobes=[(0, 1.0, 90)], core=0.5, blade=(0.55, 0.36, 0.45, 0.22), teeth=(20, 0.04),
                        petiole=(0.25, 0.35), shoots=(6, 7), shoot_nodes=(5, 7), leaf_len=0.09, hsv=(88.0, 0.52, 0.42), vein=0.08),
    "garry_oak": dict(_BR, fixed_len=True, sub_nodes=(5, 7), sub=(3, 4), arr="alternate", lobes=[(0, 1.0, 90)], core=0.5, blade=(0.50, 0.15, 0.50, 0.0),
                      circles=[(0.20, 0.13, 0.09), (0.42, 0.20, 0.12), (0.63, 0.19, 0.12), (0.82, 0.10, 0.11), (0.88, 0.0, 0.12)],
                      teeth=(1, 0.0), petiole=(0.08, 0.15), tip_cluster=True,
                      shoots=(6, 7), shoot_nodes=(4, 6), leaf_len=0.10, hsv=(96.0, 0.45, 0.31), vein=0.07),
    "pacific_madrone": dict(_BR, arr="alternate", lobes=[(0, 1.0, 90)], core=0.5, blade=(0.55, 0.30, 0.48, 0.05), teeth=(1, 0.0),
                            petiole=(0.15, 0.25), tip_cluster=True, shoots=(4, 5), shoot_nodes=(5, 7), leaf_len=0.16, hsv=(106.0, 0.55, 0.30), vein=0.06),
    "pacific_dogwood": dict(_BR, fixed_len=True, arr="opposite", lobes=[(0, 1.0, 90)], core=0.5, blade=(0.55, 0.36, 0.48, 0.20), teeth=(1, 0.0),
                            petiole=(0.10, 0.18), shoots=(2, 2), shoot_nodes=(1, 2), leaf_len=0.30, hsv=(100.0, 0.45, 0.38), vein=0.09),
})


# 1.3.0 (Darcy Nov 21 11 PM "most of the trees could be a little fuller"): denser branchlets - more side shoots / leaf nodes at the
# same leaf size (fixed-length species keep leaf_len; fitted species aim at 0.55 opaque) -> 11-73% more opaque leaf per card.
_DENSE = {"garry_oak": dict(shoots=(8, 9), shoot_nodes=(6, 8), sub=(4, 5)), "pacific_dogwood": dict(shoots=(3, 3), shoot_nodes=(2, 3)),
          "paper_birch": dict(shoots=(8, 9), sub=(4, 5)), "black_cottonwood": dict(shoots=(8, 9)),
          "pacific_madrone": dict(shoots=(6, 7), shoot_nodes=(6, 8), coverage_target=0.55),
          "trembling_aspen": dict(shoots=(7, 8), shoot_nodes=(6, 8), coverage_target=0.55),
          "red_alder": dict(shoots=(7, 8), shoot_nodes=(6, 8), coverage_target=0.55),
          "vine_maple": dict(shoots=(5, 6), shoot_nodes=(4, 5), coverage_target=0.55)}
for _k, _v in _DENSE.items():
    SPECIES[_k] = dict(SPECIES[_k], **_v)


# 1.4.0 weeping willow (Salix babylonica / hybrid): long hanging strand tiles (layout "strand"). Leaves 7.5-15 cm,
# alternate, linear-lanceolate (length:width ~7:1), finely serrate, light green above / paler grey-green below.
SPECIES["weeping_willow"] = {"layout": "strand", "arr": "alternate", "lobes": [(0, 1.0, 90)], "core": 0.5, "ovate": True,
                             "blade": (0.52, 0.060, 0.49, 0.45), "teeth": (52, 0.012), "petiole": (0.05, 0.09),
                             "leaf_len": 0.34,          # of the tile WIDTH (tiles are 1:8, so ~1/27 of the strand length)
                             "hsv": (80.0, 0.56, 0.64), "under_hsv": (88.0, 0.24, 0.72), "under_frac": 0.28,
                             "twig_hsv": (62.0, 0.58, 0.58), "vein": 0.05, "coverage_target": 0.34, "grid": (8, 1)}


def write_png(path, rgba8):
    h, w, _ = rgba8.shape
    raw = b"".join(b"\x00" + rgba8[y].tobytes() for y in range(h))
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))


def hsv2rgb(h, s, v):
    h = (h % 360) / 60.0; i = int(h) % 6; f = h - int(h)
    p, q, t = v * (1 - s), v * (1 - f * s), v * (1 - (1 - f) * s)
    return np.array([(v, t, p), (q, v, p), (p, v, t), (p, q, v), (t, p, v), (v, p, q)][i], np.float32)


def smooth_noise(shape, rng, cell):
    h, w = shape
    gh, gw = max(2, int(h / cell) + 2), max(2, int(w / cell) + 2)
    g = rng.random((gh, gw)).astype(np.float32)
    y = np.linspace(0, gh - 1.001, h); x = np.linspace(0, gw - 1.001, w)
    y0 = y.astype(int); x0 = x.astype(int); fy = (y - y0)[:, None]; fx = (x - x0)[None, :]
    fy = fy * fy * (3 - 2 * fy); fx = fx * fx * (3 - 2 * fx)
    a = g[y0][:, x0]; b = g[y0][:, x0 + 1]; c = g[y0 + 1][:, x0]; d = g[y0 + 1][:, x0 + 1]
    return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy


def seg_dist(X, Y, x0, y0, x1, y1):
    dx, dy = x1 - x0, y1 - y0; L2 = dx * dx + dy * dy + 1e-12
    t = np.clip(((X - x0) * dx + (Y - y0) * dy) / L2, 0, 1)
    return np.hypot(X - (x0 + t * dx), Y - (y0 + t * dy)), t


class Canvas:
    def __init__(self, T):
        self.T = T
        self.rgb = np.zeros((T, T, 3), np.float32); self.a = np.zeros((T, T), np.float32)
        yy, xx = np.mgrid[0:T, 0:T].astype(np.float32) + 0.5
        self.X, self.Y = xx, yy

    def over(self, box, alpha, col):
        y0, y1, x0, x1 = box
        a = np.clip(alpha, 0, 1)
        sl = (slice(y0, y1), slice(x0, x1))
        self.rgb[sl] = self.rgb[sl] * (1 - a[..., None]) + col * a[..., None]
        self.a[sl] = np.maximum(self.a[sl], a)

    def box(self, cx, cy, r):
        T = self.T
        return (max(0, int(cy - r)), min(T, int(cy + r) + 1), max(0, int(cx - r)), min(T, int(cx + r) + 1))

    def stroke(self, pts, w0, w1, col, shade=None):
        """tapered polyline (capsules), w in px (full width)."""
        n = len(pts) - 1
        for i in range(n):
            (xa, ya), (xb, yb) = pts[i], pts[i + 1]
            wa = w0 + (w1 - w0) * i / n; wb = w0 + (w1 - w0) * (i + 1) / n
            r = max(wa, wb) / 2 + 2
            bx = (max(0, int(min(ya, yb) - r)), min(self.T, int(max(ya, yb) + r) + 1), max(0, int(min(xa, xb) - r)), min(self.T, int(max(xa, xb) + r) + 1))
            if bx[0] >= bx[1] or bx[2] >= bx[3]:
                continue
            X = self.X[bx[0]:bx[1], bx[2]:bx[3]]; Y = self.Y[bx[0]:bx[1], bx[2]:bx[3]]
            d, t = seg_dist(X, Y, xa, ya, xb, yb)
            hw = (wa + (wb - wa) * t) / 2
            al = np.clip(hw - d + 0.5, 0, 1)
            c = np.broadcast_to(col, X.shape + (3,)).copy()
            c = c * (0.80 + 0.30 * np.clip(1 - d / np.maximum(hw, 0.5), 0, 1))[..., None]   # rounded stem highlight
            sl = (slice(bx[0], bx[1]), slice(bx[2], bx[3]))
            self.rgb[sl] = self.rgb[sl] * (1 - al[..., None]) + c * al[..., None]
            self.a[sl] = np.maximum(self.a[sl], al)


def leaf_radius(theta, spec, rng_teeth):
    """radius (rel to leaf length) of the blade outline at polar angle theta (0 = along the midrib, radians)."""
    r = np.full_like(theta, 0.0)
    if spec.get("ovate"):   # alder: ovate, widest below the middle, doubly serrate
        c = np.cos(theta); s = np.abs(np.sin(theta))
        # ellipse with origin near the base: centre at 0.45, semi-axes 0.55 x 0.36
        a_, b_, c0, _tip = spec.get("blade", (0.56, 0.36, 0.44, 0.0))
        # ray from origin intersecting the ellipse ((x-c0)/a)^2 + (y/b)^2 = 1
        A = (c / a_) ** 2 + (s / b_) ** 2; B = -2 * c0 * c / a_ ** 2; C = (c0 / a_) ** 2 - 1
        r = (-B + np.sqrt(np.maximum(B * B - 4 * A * C, 0))) / (2 * A)
        if _tip:   # 1.2.0: acuminate tip (cottonwood, birch, dogwood)
            r = r * (1.0 + _tip * np.clip(c, 0, 1) ** 10)
        for cu, cv_, rr in spec.get("circles", ()):   # 1.2.0 garry oak: rounded pinnate lobes (circle union, ray far hit)
            for sv in ((cv_, -cv_) if cv_ else (0.0,)):
                dc = c * cu + np.sin(theta) * sv
                disc = dc * dc - (cu * cu + sv * sv) + rr * rr
                r = np.maximum(r, np.where(disc > 0, dc + np.sqrt(np.maximum(disc, 0)), 0.0))
    else:
        for ang, L, hw in spec["lobes"]:
            d = np.abs(np.angle(np.exp(1j * (theta - math.radians(ang)))))
            hwr = math.radians(hw)
            prof = np.where(d < hwr, L * np.clip(1 - d / hwr, 0, 1) ** spec.get("lobe_pow", 0.55), 0.0)
            r = np.maximum(r, prof)
        core = spec["core"]
        back = np.abs(np.angle(np.exp(1j * (theta - math.pi))))   # cordate base: notch at the petiole
        r = np.maximum(r, core * np.clip(back / math.radians(70), 0, 1) ** 0.8)
    nt, amp = spec["teeth"]
    k = nt * (len(spec["lobes"]) if not spec.get("ovate") else 2)
    teeth = amp * np.abs(np.sin(k * theta * 0.5 + rng_teeth)) ** 0.6
    return r * (1 - amp + teeth)


def draw_leaf(cv, spec, x0, y0, ang, L, col, rng, depth_dark):
    """blade with its base at (x0, y0), midrib pointing at angle ang (image coords, radians, 0 = +x, y down)."""
    R = L * 1.15
    cx, cy = x0 + math.cos(ang) * L * 0.5, y0 + math.sin(ang) * L * 0.5
    bx = cv.box(cx, cy, R)
    if bx[0] >= bx[1] or bx[2] >= bx[3]:
        return
    X = cv.X[bx[0]:bx[1], bx[2]:bx[3]] - x0; Y = cv.Y[bx[0]:bx[1], bx[2]:bx[3]] - y0
    ca, sa = math.cos(-ang), math.sin(-ang)
    u = X * ca - Y * sa; v = X * sa + Y * ca          # u along the midrib
    v = v * (1.0 + rng.uniform(-0.08, 0.08))           # slight asymmetry
    rho = np.hypot(u, v) / L; th = np.arctan2(v, u)
    rad = leaf_radius(th, spec, rng.uniform(0, 6.28))
    al = np.clip((rad - rho) * L + 0.5, 0, 1)           # 1 px anti-aliased edge
    if not (al > 0).any():
        return
    # shading: darker at the base/centre and edges, veins lighter, light from the upper left, fine noise
    edge = np.clip((rad - rho) * L / (0.06 * L), 0, 1)
    shade = 0.80 + 0.22 * np.clip(rho / np.maximum(rad, 1e-3), 0, 1) ** 0.7
    shade *= 0.88 + 0.12 * edge
    lx = (u * math.cos(ang) - v * math.sin(ang)) / L; ly = (u * math.sin(ang) + v * math.cos(ang)) / L
    shade *= 1.0 + 0.10 * (-0.6 * lx - 0.8 * ly)
    nz = smooth_noise(al.shape, rng, max(2.0, L / 9.0)); shade *= 0.92 + 0.16 * nz
    vein = np.zeros_like(al)
    lobes = spec["lobes"] if not spec.get("ovate") else [(0, 1.0, 0)]
    for la, ll, _ in lobes:
        d = np.abs(np.sin(th - math.radians(la))) * rho * L
        fwd = np.cos(th - math.radians(la)) > 0
        vein = np.maximum(vein, np.where(fwd & (rho < 0.92 * ll), np.clip(1.4 - d / max(0.8, 0.008 * L), 0, 1), 0))
    if spec.get("ovate"):   # pinnate secondary veins
        for k in range(1, 9):
            t0 = k / 9.5
            for sg in (-1, 1):
                d, tt = seg_dist(u / L, v / L, t0, 0.0, t0 + 0.30, sg * 0.30)
                vein = np.maximum(vein, np.clip(1.2 - d * L / max(0.7, 0.005 * L), 0, 1) * 0.6)
    c = col[None, None, :] * shade[..., None] * depth_dark
    vc = np.array([0.62, 0.66, 0.36], np.float32) * depth_dark
    c = c * (1 - spec["vein"] * 3 * vein[..., None]) + vc * (spec["vein"] * 3 * vein[..., None])
    # contact shadow on whatever is already underneath, just outside this blade
    sl = (slice(bx[0], bx[1]), slice(bx[2], bx[3]))
    sh = np.clip((rad * 1.06 - rho) * L / (0.05 * L), 0, 1) * (1 - al)
    cv.rgb[sl] *= (1 - 0.35 * sh[..., None] * (cv.a[sl] > 0)[..., None])
    cv.rgb[sl] = cv.rgb[sl] * (1 - al[..., None]) + c * al[..., None]
    cv.a[sl] = np.maximum(cv.a[sl], al)


def _shoot(pts0, ang0, length, curve, n=20):
    pts = [pts0]
    for i in range(1, n + 1):
        a = ang0 + curve * (i / n)
        px, py = pts[-1]
        pts.append((px + math.cos(a) * length / n, py + math.sin(a) * length / n))
    return pts


def _nodes_on(pts, spec, rng, nodes, t0, t1, Lmax, t_glob0, t_glob1, skip=()):
    """opposite (or alternate) leaves at `nodes` points along a shoot polyline -> leaf records."""
    n = len(pts) - 1; out = []
    alt = spec["arr"] == "alternate"
    for j in range(nodes):
        t = t0 + (t1 - t0) * (j / max(1, nodes - 1)) if nodes > 1 else 0.5 * (t0 + t1)
        i = min(n, int(round(t * n))); px, py = pts[i]
        qx, qy = pts[min(n, i + 1)]; ox, oy = pts[max(0, i - 1)]
        tang = math.atan2(qy - oy, qx - ox)
        tg = t_glob0 + (t_glob1 - t_glob0) * t
        size = (1.0 - 0.30 * t) * rng.uniform(0.88, 1.06)
        sides = ((1 if j % 2 else -1),) if alt else (-1, 1)
        for sgn in sides:
            if (j, sgn) in skip:
                continue
            spread = math.radians((88 - 40 * t) * rng.uniform(0.85, 1.12))
            pa = tang + sgn * spread
            L = Lmax * size
            plen = L * rng.uniform(*spec["petiole"]) * (1.0 - 0.3 * t)
            ex, ey = px + math.cos(pa) * plen, py + math.sin(pa) * plen
            la = pa - sgn * math.radians(rng.uniform(5, 22))   # blade turns a little back toward the tip
            out.append((tg, (px, py), (ex, ey), la, L))
    tx, ty = pts[-1]; ta = math.atan2(pts[-1][1] - pts[-3][1], pts[-1][0] - pts[-3][0])
    Lt = Lmax * 0.62 * rng.uniform(0.9, 1.05)                    # terminal leaf
    pl = Lt * spec["petiole"][0] * 0.6
    out.append((t_glob1, (tx, ty), (tx + math.cos(ta) * pl, ty + math.sin(ta) * pl), ta, Lt))
    return out


def draw_spray(T, spec, rng, variant):
    """One branchlet per tile: a main twig with opposite leaf pairs and 1-2 side twigs (each its own small spray)."""
    cv = Canvas(T)
    base = (T * 0.5, T * 0.985)
    Lmax = spec["leaf_len"] * T
    main_len = T * rng.uniform(0.78, 0.84)
    lean = math.radians(rng.uniform(-8, 8)); bend = rng.uniform(-0.18, 0.18)
    main = _shoot(base, -math.pi / 2 + lean, main_len, bend)
    lo, hi = spec["pairs"][variant % 2]
    nodes = int(rng.integers(lo, hi + 1))
    if spec.get("side"):
        n_side = int(rng.integers(spec["side"][0], spec["side"][1] + 1))
    else:
        n_side = 2 if variant % 2 == 0 else 1 + int(rng.random() < 0.6)
    side_nodes = sorted(rng.choice(np.arange(0, max(2, nodes - 1)), size=min(n_side, max(1, nodes - 1)), replace=False).tolist())
    skip, sides = set(), []
    for q, j in enumerate(side_nodes):
        sgn = -1 if q % 2 == 0 else 1
        if variant % 3 == 1:
            sgn = -sgn
        skip.add((j, sgn))
        t = 0.22 + 0.62 * (j / max(1, nodes - 1))
        n = len(main) - 1; i = min(n, int(round(t * n)))
        tang = math.atan2(main[min(n, i + 1)][1] - main[max(0, i - 1)][1], main[min(n, i + 1)][0] - main[max(0, i - 1)][0])
        sa = tang + sgn * math.radians(rng.uniform(50, 66))
        sl = main_len * rng.uniform(0.40, 0.50) * (1.0 - 0.30 * t)
        sp = _shoot(main[i], sa, sl, -sgn * rng.uniform(0.15, 0.35), n=12)
        sides.append((sp, t))
    leaves = _nodes_on(main, spec, rng, nodes, 0.22, 0.84, Lmax, 0.0, 1.0, skip)
    for sp, t in sides:
        sn = spec.get("side_nodes", (2, 3))
        leaves += _nodes_on(sp, spec, rng, int(rng.integers(sn[0], sn[1] + 1)), 0.30, 0.80, Lmax * 0.92, t, min(1.0, t + 0.35))
    cv.stroke(main, T * 0.020, T * 0.007, np.array([0.33, 0.27, 0.20], np.float32))
    for sp, t in sides:
        cv.stroke(sp, T * 0.011, T * 0.005, np.array([0.35, 0.29, 0.21], np.float32))
    hsv = spec["hsv"]
    for (t, p0, p1, la, L) in sorted(leaves, key=lambda q: q[0]):   # base leaves first: tip leaves sit on top
        h = hsv[0] + rng.uniform(-6, 6); s = hsv[1] * rng.uniform(0.85, 1.15); v = hsv[2] * rng.uniform(0.85, 1.12)
        col = hsv2rgb(h, min(1, s), min(1, v))
        depth = 0.70 + 0.30 * t   # darker toward the twig base (crown depth)
        cv.stroke([p0, p1], T * 0.0045, T * 0.0035, np.array([0.42, 0.40, 0.20], np.float32) * depth)
        draw_leaf(cv, spec, p1[0], p1[1], la, L, col, rng, depth)
    cv.n_leaves = len(leaves)
    return cv


def _fan_on(main, spec, rng, pairs, term, Lmax, t0=0.0, depth_t=(0.55, 0.95)):
    """leaf records for one spray: `pairs` opposite pairs along the outer part of shoot `main`, optional terminal leaf."""
    n = len(main) - 1; leaves = []
    for j in range(pairs):
        t = (0.32 + 0.58 * (j / max(1, pairs - 1)) if pairs > 1 else 0.85) if term else (0.38 + 0.62 * (j / max(1, pairs - 1)) if pairs > 1 else 1.0)
        t = t0 + (1 - t0) * t
        i = min(n, int(round(t * n))); px, py = main[i]
        tang = math.atan2(main[min(n, i + 1)][1] - main[max(0, i - 1)][1], main[min(n, i + 1)][0] - main[max(0, i - 1)][0])
        rot = rng.uniform(-0.12, 0.12)
        for sgn in (-1, 1):
            spread = math.radians((66 - 22 * (j / max(1, pairs - 1)) if pairs > 1 else 55) * rng.uniform(0.90, 1.08))
            pa = tang + sgn * spread + rot
            L = Lmax * (1.0 - 0.10 * j / max(1, pairs - 1)) * rng.uniform(0.90, 1.05)
            plen = L * rng.uniform(*spec["petiole"])
            ex, ey = px + math.cos(pa) * plen, py + math.sin(pa) * plen
            la = pa - sgn * math.radians(rng.uniform(4, 16))
            leaves.append((depth_t[0] + (depth_t[1] - depth_t[0]) * t + 0.01 * (sgn > 0), (px, py), (ex, ey), la, L))
    if term:
        tx, ty = main[-1]; ta = math.atan2(main[-1][1] - main[-3][1], main[-1][0] - main[-3][0]) + rng.uniform(-0.2, 0.2)
        Lt = Lmax * rng.uniform(0.88, 1.0); pl = Lt * spec["petiole"][0] * 0.8
        leaves.append((depth_t[1] + 0.04, (tx, ty), (tx + math.cos(ta) * pl, ty + math.sin(ta) * pl), ta, Lt))
    return leaves


def _paint(cv, T, spec, rng, shoots, leaves, petiole_w=(0.0065, 0.0045)):
    for pts, w0, w1 in shoots:
        cv.stroke(pts, T * w0, T * w1, np.array([0.33, 0.27, 0.20], np.float32))
    hsv = spec["hsv"]
    for (t, p0, p1, la, L) in sorted(leaves, key=lambda q: q[0]):
        h = hsv[0] + rng.uniform(-6, 6); s_ = hsv[1] * rng.uniform(0.85, 1.15); v = hsv[2] * rng.uniform(0.85, 1.12)
        col = hsv2rgb(h, min(1, s_), min(1, v))
        depth = 0.70 + 0.30 * min(1.0, t)
        cv.stroke([p0, p1], T * petiole_w[0], T * petiole_w[1], np.array([0.42, 0.40, 0.20], np.float32) * depth)
        draw_leaf(cv, spec, p1[0], p1[1], la, L, col, rng, depth)
    cv.n_leaves = len(leaves)
    return cv


def draw_cluster(T, spec, rng, variant, scale=1.0):
    """bigleaf maple (1.1.0): a short branch splitting into 2-3 shoots, each ending in a spray of 4-6 big leaves."""
    cv = Canvas(T)
    ns = spec["sprays"][variant % len(spec["sprays"])]
    base = (T * 0.5, T * 0.985)
    Lmax = spec["leaf_len"] * T * scale
    main_len = T * rng.uniform(0.22, 0.27)
    main = _shoot(base, -math.pi / 2 + math.radians(rng.uniform(-4, 4)), main_len, rng.uniform(-0.08, 0.08), n=12)
    angs = {2: (-30.0, 30.0), 3: (-44.0, 0.0, 44.0)}[ns]
    shoots = [(main, 0.026, 0.016)]; leaves = []
    for q, a0 in enumerate(angs):
        start = main[-1] if a0 == 0.0 else main[int(len(main) * rng.uniform(0.70, 0.95))]
        a = -math.pi / 2 + math.radians(a0 + rng.uniform(-7, 7))
        ln = T * (rng.uniform(0.36, 0.42) if a0 == 0.0 else rng.uniform(0.30, 0.37))
        sh = _shoot(start, a, ln, (1 if a0 < 0 else -1) * rng.uniform(0.0, 0.25) if a0 else rng.uniform(-0.1, 0.1), n=16)
        shoots.append((sh, 0.016, 0.008))
        pairs, term = spec["fan"][(variant + q) % len(spec["fan"])]
        leaves += _fan_on(sh, spec, rng, pairs, term, Lmax * rng.uniform(0.92, 1.05), t0=0.0 if a0 else 0.2, depth_t=(0.45 + 0.1 * q, 0.95))
    return _paint(cv, T, spec, rng, shoots, leaves)


def draw_branch(T, spec, rng, variant, scale=1.0):
    """1.2.0 small-leaf species: one leafy branchlet per tile - main twig plus alternating side shoots, each with
    `shoot_nodes` leaf nodes (alternate or opposite) and a terminal leaf; tip_cluster (oak, madrone) crowds the leaves
    toward the shoot ends."""
    cv = Canvas(T)
    base = (T * 0.5, T * 0.985)
    Lmax = spec["leaf_len"] * T * scale
    main_len = T * rng.uniform(0.80, 0.86)
    main = _shoot(base, -math.pi / 2 + math.radians(rng.uniform(-6, 6)), main_len, rng.uniform(-0.15, 0.15), n=24)
    ns = int(rng.integers(spec["shoots"][0], spec["shoots"][1] + 1))
    sn = spec["shoot_nodes"]; tc = bool(spec.get("tip_cluster"))
    shoots = [(main, 0.020, 0.006)]; leaves = []
    n = len(main) - 1
    sg0 = 1 if (variant % 2) else -1
    for q in range(ns):
        t = 0.16 + 0.62 * (q / max(1, ns - 1))
        i = min(n, int(round(t * n)))
        tang = math.atan2(main[min(n, i + 1)][1] - main[max(0, i - 1)][1], main[min(n, i + 1)][0] - main[max(0, i - 1)][0])
        sgn = sg0 * (1 if q % 2 == 0 else -1)
        sa = tang + sgn * math.radians(rng.uniform(38, 58))
        sl = main_len * rng.uniform(0.40, 0.52) * (1.0 - 0.45 * t)
        sp = _shoot(main[i], sa, sl, -sgn * rng.uniform(0.10, 0.35), n=14)
        shoots.append((sp, 0.011, 0.004))
        k = int(rng.integers(sn[0], sn[1] + 1))
        leaves += _nodes_on(sp, spec, rng, k, 0.45 if tc else 0.22, 0.92, Lmax * (1.0 - 0.15 * t), t, min(1.0, t + 0.3))
        if spec.get("sub"):   # 1.2.0 compound branchlet (cottonwood, oak, birch): sub-shoots along each side shoot -> many small leaves
            ns2 = int(rng.integers(spec["sub"][0], spec["sub"][1] + 1)); m2 = len(sp) - 1
            for q2 in range(ns2):
                t2 = 0.25 + 0.55 * (q2 / max(1, ns2 - 1)); i2 = min(m2, int(round(t2 * m2)))
                tg2 = math.atan2(sp[min(m2, i2 + 1)][1] - sp[max(0, i2 - 1)][1], sp[min(m2, i2 + 1)][0] - sp[max(0, i2 - 1)][0])
                sg2 = 1 if q2 % 2 == 0 else -1
                sp2 = _shoot(sp[i2], tg2 + sg2 * math.radians(rng.uniform(35, 55)), sl * rng.uniform(0.38, 0.50) * (1.0 - 0.3 * t2), -sg2 * rng.uniform(0.05, 0.25), n=10)
                shoots.append((sp2, 0.006, 0.003))
                k2 = int(rng.integers(spec["sub_nodes"][0], spec["sub_nodes"][1] + 1))
                leaves += _nodes_on(sp2, spec, rng, k2, 0.40 if tc else 0.20, 0.92, Lmax * 0.9 * (1.0 - 0.15 * t), t, min(1.0, t + 0.3))
    k = int(rng.integers(sn[0], sn[1] + 1))
    leaves += _nodes_on(main, spec, rng, k, 0.70 if tc else 0.55, 0.95, Lmax * 0.95, 0.6, 1.0)
    return _paint(cv, T, spec, rng, shoots, leaves, petiole_w=(0.0045, 0.0030))


def draw_fan(T, spec, rng, variant, scale=1.0):
    """bigleaf maple (1.1.0): short stout twig, 1-3 opposite pairs of big leaves on long petioles fanned out, optional terminal leaf."""
    cv = Canvas(T)
    pairs, term = spec["fan"][variant % len(spec["fan"])]
    base = (T * 0.5, T * 0.985)
    Lmax = spec["leaf_len"] * T * scale
    main_len = T * rng.uniform(0.40, 0.46)
    lean = math.radians(rng.uniform(-4, 4))
    main = _shoot(base, -math.pi / 2 + lean, main_len, rng.uniform(-0.08, 0.08))
    n = len(main) - 1; leaves = []
    for j in range(pairs):
        t = (0.32 + 0.58 * (j / max(1, pairs - 1)) if pairs > 1 else 0.85) if term else (0.38 + 0.62 * (j / max(1, pairs - 1)) if pairs > 1 else 1.0)
        i = min(n, int(round(t * n))); px, py = main[i]
        tang = math.atan2(main[min(n, i + 1)][1] - main[max(0, i - 1)][1], main[min(n, i + 1)][0] - main[max(0, i - 1)][0])
        rot = rng.uniform(-0.12, 0.12)   # the pair is not perfectly mirrored (seen at an angle)
        for sgn in (-1, 1):
            spread = math.radians((66 - 22 * (j / max(1, pairs - 1)) if pairs > 1 else 55) * rng.uniform(0.92, 1.06))
            pa = tang + sgn * spread + rot
            L = Lmax * (1.0 - 0.10 * j / max(1, pairs - 1)) * rng.uniform(0.90, 1.05)
            plen = L * rng.uniform(*spec["petiole"])
            ex, ey = px + math.cos(pa) * plen, py + math.sin(pa) * plen
            la = pa - sgn * math.radians(rng.uniform(4, 16))   # the blade turns a little back toward the tip
            leaves.append((0.55 + 0.4 * t + 0.01 * (sgn > 0), (px, py), (ex, ey), la, L))
    if term:
        tx, ty = main[-1]; ta = math.atan2(main[-1][1] - main[-3][1], main[-1][0] - main[-3][0]) + rng.uniform(-0.2, 0.2)
        Lt = Lmax * rng.uniform(0.88, 1.0); pl = Lt * spec["petiole"][0] * 0.8
        leaves.append((1.0, (tx, ty), (tx + math.cos(ta) * pl, ty + math.sin(ta) * pl), ta, Lt))
    cv.stroke(main, T * 0.026, T * 0.012, np.array([0.33, 0.27, 0.20], np.float32))
    hsv = spec["hsv"]
    for (t, p0, p1, la, L) in sorted(leaves, key=lambda q: q[0]):
        h = hsv[0] + rng.uniform(-6, 6); s_ = hsv[1] * rng.uniform(0.85, 1.15); v = hsv[2] * rng.uniform(0.85, 1.12)
        col = hsv2rgb(h, min(1, s_), min(1, v))
        depth = 0.70 + 0.30 * t
        cv.stroke([p0, p1], T * 0.0065, T * 0.0045, np.array([0.42, 0.40, 0.20], np.float32) * depth)
        draw_leaf(cv, spec, p1[0], p1[1], la, L, col, rng, depth)
    cv.n_leaves = len(leaves)
    return cv


def draw_tile(T, spec, seed_k, variant, tries=4):
    """Best of `tries` random layouts (each leaf-size fitted, see _fit_tile): the one closest to coverage_target."""
    best = None
    for q in range(tries if spec.get("coverage_target") else 1):
        cv = _fit_tile(T, spec, seed_k + 104729 * q, variant)
        c = float((cv.a > 0.5).mean())
        if best is None or abs(c - spec.get("coverage_target", c)) < abs(best[1] - spec.get("coverage_target", best[1])):
            best = (cv, c)
    return best[0]


def _fit_tile(T, spec, seed_k, variant):
    """Leaf size fitted per tile: largest scale (<= 1.25) whose opaque share stays at/below coverage_target and whose
    alpha never touches the 3 px tile border."""
    fn = {"fan": draw_fan, "cluster": draw_cluster, "branch": draw_branch}.get(spec.get("layout"), draw_spray)
    tgt = spec.get("coverage_target")
    if spec.get("fixed_len"):   # 1.2.0: leaf size fixed (species leaf / card ratio), shrunk only if the alpha touches the tile border
        tgt = None
    best = None; lo, hi = (0.35, 1.6) if spec.get("layout") == "branch" else (0.45, 1.25); sc = 1.0
    for it in range(9):
        cv = fn(T, spec, np.random.default_rng(seed_k), variant, sc) if fn is not draw_spray else _spray_scaled(T, spec, seed_k, variant, sc)
        a = cv.a; _c0, _c1 = int(0.40 * T), int(0.60 * T)   # the twig base itself sits on the bottom edge (pivot)
        touch = (a[:3, :] > 0.02).any() or (a[-3:, :_c0] > 0.02).any() or (a[-3:, _c1:] > 0.02).any() or (a[:, :3] > 0.02).any() or (a[:, -3:] > 0.02).any()
        cov = float((a > 0.5).mean())
        ok = not touch and (tgt is None or cov <= tgt + 0.01)
        if ok:
            best = (cv, sc, cov); lo = sc
        else:
            hi = sc
        if tgt is None and it == 0 and ok:
            break
        sc = 0.5 * (lo + hi)
        if hi - lo < 0.01:
            break
    if best is None:
        cv = fn(T, spec, np.random.default_rng(seed_k), variant, lo) if fn is not draw_spray else _spray_scaled(T, spec, seed_k, variant, lo)
        best = (cv, lo, float((cv.a > 0.5).mean()))
    best[0].scale = best[1]
    return best[0]


def _spray_scaled(T, spec, seed_k, variant, sc):
    sp2 = dict(spec); sp2["leaf_len"] = spec["leaf_len"] * sc
    return draw_spray(T, sp2, np.random.default_rng(seed_k), variant)


class RectCanvas:
    """1.4.0: a W x H (non-square) tile canvas with the same drawing API as Canvas (draw_leaf / stroke)."""
    def __init__(self, W, H):
        self.W, self.H, self.T = W, H, max(W, H)
        self.rgb = np.zeros((H, W, 3), np.float32); self.a = np.zeros((H, W), np.float32)
        yy, xx = np.mgrid[0:H, 0:W].astype(np.float32) + 0.5
        self.X, self.Y = xx, yy

    def box(self, cx, cy, r):
        return (max(0, int(cy - r)), min(self.H, int(cy + r) + 1), max(0, int(cx - r)), min(self.W, int(cx + r) + 1))

    def stroke(self, pts, w0, w1, col):
        n = len(pts) - 1
        for i in range(n):
            (xa, ya), (xb, yb) = pts[i], pts[i + 1]
            wa = w0 + (w1 - w0) * i / n; wb = w0 + (w1 - w0) * (i + 1) / n
            r = max(wa, wb) / 2 + 2
            bx = (max(0, int(min(ya, yb) - r)), min(self.H, int(max(ya, yb) + r) + 1), max(0, int(min(xa, xb) - r)), min(self.W, int(max(xa, xb) + r) + 1))
            if bx[0] >= bx[1] or bx[2] >= bx[3]:
                continue
            X = self.X[bx[0]:bx[1], bx[2]:bx[3]]; Y = self.Y[bx[0]:bx[1], bx[2]:bx[3]]
            d, t = seg_dist(X, Y, xa, ya, xb, yb)
            hw = (wa + (wb - wa) * t) / 2
            al = np.clip(hw - d + 0.5, 0, 1)
            c = np.broadcast_to(col, X.shape + (3,)).copy()
            c = c * (0.80 + 0.30 * np.clip(1 - d / np.maximum(hw, 0.5), 0, 1))[..., None]
            sl = (slice(bx[0], bx[1]), slice(bx[2], bx[3]))
            self.rgb[sl] = self.rgb[sl] * (1 - al[..., None]) + c * al[..., None]
            self.a[sl] = np.maximum(self.a[sl], al)


def _strand_path(x0, y0, length, wob, rng, n=48, drift=0.0):
    """Hanging branchlet drawn tip-up: from the stem end (x0, y0) at the tile bottom toward the top, gentle S-wobble."""
    ph = rng.uniform(0, 6.28); ph2 = rng.uniform(0, 6.28)
    pts = []
    for i in range(n + 1):
        t = i / n
        x = x0 + wob * (math.sin(ph + 2.1 * math.pi * t) * 0.7 + 0.3 * math.sin(ph2 + 5.3 * math.pi * t)) * t ** 0.6 + drift * t * t
        pts.append((x, y0 - length * t))
    return pts


def draw_strand(W, Hh, spec, rng, variant, scale=1.0):
    """1.4.0 weeping willow: one pendulous branchlet per tall tile - a main yellow-green twig from the bottom-centre stem
    end to near the top, 1-3 side branchlets leaving low and hanging alongside it, alternate narrow leaves pointing toward
    the tip (up in the tile). Leaf length = leaf_len x tile width (x0.75 toward the tip)."""
    cv = RectCanvas(W, Hh)
    x0, y0 = W * 0.5, Hh - 1.0
    Lmax = spec["leaf_len"] * W * scale
    main_len = Hh * rng.uniform(0.93, 0.975)
    main = _strand_path(x0, y0, main_len, W * rng.uniform(0.06, 0.11), rng)
    shoots = [(main, 0.0, 1.0, max(1.2, W * 0.030), max(0.8, W * 0.010))]
    n_side = int(rng.integers(1, 4)) if variant % 3 else 2
    for q in range(n_side):
        t0 = rng.uniform(0.06, 0.40)
        i0 = int(t0 * (len(main) - 1)); sx, sy = main[i0]
        sgn = -1 if (q + variant) % 2 == 0 else 1
        ln = (main_len * (1.0 - t0)) * rng.uniform(0.55, 0.92)
        sp = _strand_path(sx, sy, ln, W * rng.uniform(0.04, 0.08), rng, n=32, drift=sgn * W * rng.uniform(0.18, 0.30))
        shoots.append((sp, t0, 1.0, max(1.0, W * 0.020), max(0.7, W * 0.008)))
    th = spec.get("twig_hsv", (64.0, 0.55, 0.50))
    leaves = []
    for k, (pts, t0, t1, w0, w1) in enumerate(shoots):
        m = len(pts) - 1
        Ls = sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(m))
        step = Lmax * rng.uniform(0.30, 0.38)          # alternate leaves, crowded (~3 per leaf length)
        nodes = max(3, int(Ls / step))
        for j in range(nodes):
            t = (j + rng.uniform(0.2, 0.8)) / nodes
            if t < 0.03:
                continue
            i = min(m - 1, int(t * m)); px, py = pts[i]; qx, qy = pts[i + 1]
            tang = math.atan2(qy - py, qx - px)         # toward the tip (up in the tile)
            sgn = 1 if j % 2 else -1
            spread = math.radians(rng.uniform(14, 34))
            L = Lmax * (1.0 - 0.25 * t) * rng.uniform(0.80, 1.08) * (0.9 if k else 1.0)
            pl = L * rng.uniform(*spec["petiole"])
            pa = tang + sgn * math.radians(rng.uniform(40, 60))
            ex, ey = px + math.cos(pa) * pl, py + math.sin(pa) * pl
            la = tang + sgn * spread
            under = rng.random() < spec.get("under_frac", 0.25)
            leaves.append((t0 + (t1 - t0) * t, (px, py), (ex, ey), la, L, under))
        tl = pts[-1]; ta = math.atan2(pts[-1][1] - pts[-3][1], pts[-1][0] - pts[-3][0])
        leaves.append((t1, tl, tl, ta, Lmax * 0.6, False))   # terminal leaf
    for pts, t0, t1, w0, w1 in shoots:
        col = hsv2rgb(th[0] + rng.uniform(-4, 4), th[1], th[2] * rng.uniform(0.92, 1.05))
        cv.stroke(pts, w0, w1, col)
    hsv = spec["hsv"]; uh = spec.get("under_hsv", hsv)
    for (t, p0, p1, la, L, under) in sorted(leaves, key=lambda q: (q[0], q[5])):
        b = uh if under else hsv
        col = hsv2rgb(b[0] + rng.uniform(-5, 5), min(1, b[1] * rng.uniform(0.85, 1.15)), min(1, b[2] * rng.uniform(0.88, 1.10)))
        depth = 0.78 + 0.22 * min(1.0, t)
        if p1 != p0:
            cv.stroke([p0, p1], max(0.8, W * 0.012), max(0.6, W * 0.008), hsv2rgb(th[0], th[1], th[2]) * depth)
        draw_leaf(cv, spec, p1[0], p1[1], la, L, col, rng, depth)
    cv.n_leaves = len(leaves)
    return cv


def make_strand_atlas(species="weeping_willow", res=1024, grid=None, seed=1):
    """1.4.0: C x R tall tiles on a square texture (default 8 x 1 -> 1:8 tiles), one hanging strand per tile.
    The leaf size is fitted per tile toward coverage_target (alpha > 0.5 share of the tile)."""
    spec = SPECIES[species]
    C, R = grid or spec.get("grid", (8, 1))
    W, Hh = res // C, res // R
    rgba = np.zeros((Hh * R, W * C, 4), np.float32)
    cov, nl, lf = [], [], []
    for k in range(C * R):
        sk = seed * 1009 + k * 7919
        sc, cv = 1.0, None
        for _ in range(5):   # fit the leaf size so the tile sits near the coverage target (thin strands read as sticks)
            cv = draw_strand(W, Hh, spec, np.random.default_rng(sk), k, sc)
            c_ = float((cv.a > 0.5).mean())
            if abs(c_ - spec["coverage_target"]) < 0.03:
                break
            sc = float(np.clip(sc * (spec["coverage_target"] / max(c_, 1e-3)) ** 0.6, 0.6, 1.6))
        lf.append(round(float(spec["leaf_len"] * sc * W / Hh), 4))
        cv.a[:, :2] = 0; cv.a[:, -2:] = 0; cv.a[:2, :] = 0   # clear side/top margins (mip bleed); the stem end touches the bottom
        a = cv.a; m = a > 0.5
        mean = cv.rgb[m].mean(0) if m.any() else np.array([0.3, 0.4, 0.15])
        rgb = np.where(a[..., None] > 0.02, np.minimum(cv.rgb, 1.0), mean)
        r_, c_i = divmod(k, C)
        rgba[r_ * Hh:(r_ + 1) * Hh, c_i * W:(c_i + 1) * W, :3] = rgb
        rgba[r_ * Hh:(r_ + 1) * Hh, c_i * W:(c_i + 1) * W, 3] = a
        cov.append(round(float(m.mean()), 4)); nl.append(int(cv.n_leaves))
    meta = {"kind": "willow_strand", "generator": VERSION, "species": species, "grid": [C, R], "tiles": C * R,
            "tile_px": [W, Hh], "pivot": [0.5, round(1.0 / Hh * 4, 4)], "pivot_convention": "tile-local UV, u right, v up, v=0 at the stem end (strand attach point)",
            "arrangement": spec["arr"], "leaf_len_frac": round(float(np.mean(lf)), 4), "leaf_len_frac_tiles": lf, "coverage": cov,
            "leaves_per_tile": nl, "coverage_mean": round(float(np.mean(cov)), 4), "seed": seed, "tile_aspect": round(Hh / W, 3)}
    return rgba, meta


def make_atlas(species="bigleaf_maple", res=1024, grid=(2, 2), seed=1):
    spec = SPECIES[species]
    if spec.get("layout") == "strand":   # 1.4.0 weeping willow
        return make_strand_atlas(species, res, None if grid in (None, (2, 2), [2, 2]) else tuple(grid), seed)
    C, R = grid
    T = res // max(C, R)
    rgba = np.zeros((T * R, T * C, 4), np.float32)
    cov, nl, lf = [], [], []
    for k in range(C * R):
        cv = draw_tile(T, spec, seed * 1009 + k * 7919, k)
        lf.append(round(float(spec["leaf_len"] * cv.scale), 4))
        # never let the alpha touch the tile border (mip bleed / neighbour tiles): 2 px clear margin
        cv.a[:2, :] = 0; cv.a[-2:, :] = 0; cv.a[:, :2] = 0; cv.a[:, -2:] = 0
        a = cv.a; m = a > 0.5
        mean = cv.rgb[m].mean(0) if m.any() else np.array([0.2, 0.3, 0.15])
        rgb = np.where(a[..., None] > 0.02, cv.rgb / np.maximum(a[..., None], 1e-3) * (a[..., None] > 0.02), mean)  # bleed: no dark halos
        rgb = np.where(a[..., None] > 0.02, np.minimum(rgb, 1.0), mean)
        r_, c_ = divmod(k, C)
        rgba[r_ * T:(r_ + 1) * T, c_ * T:(c_ + 1) * T, :3] = rgb
        rgba[r_ * T:(r_ + 1) * T, c_ * T:(c_ + 1) * T, 3] = a
        cov.append(round(float(m.mean()), 4)); nl.append(int(cv.n_leaves))
    meta = {"kind": "twig_spray", "generator": VERSION, "species": species, "grid": [C, R], "tiles": C * R,
            "tile_px": T, "pivot": [0.5, round(1 - 0.985, 4)], "pivot_convention": "tile-local UV, u right, v up, v=0 at the stem end",
            "arrangement": spec["arr"], "leaf_len_frac": round(float(np.mean(lf)), 4), "leaf_len_frac_tiles": lf, "coverage": cov, "leaves_per_tile": nl,
            "coverage_mean": round(float(np.mean(cov)), 4), "seed": seed}
    return rgba, meta


def save(rgba, meta, out):
    out = os.path.abspath(out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    write_png(out, (np.clip(rgba, 0, 1) * 255 + 0.5).astype(np.uint8))
    side = os.path.splitext(out)[0] + ".atlas.json"
    with open(side, "w", encoding="utf-8", newline="\n") as f:
        json.dump(dict(meta, albedo=os.path.basename(out)), f, indent=2)
    return out, side


def save_set(rgba, meta, set_dir, name=None):
    """Textures-library set: <species>_twigspray_albedo.png + .atlas.json + thumb.png + set.json (version 2, "atlas")."""
    import datetime
    os.makedirs(set_dir, exist_ok=True)
    base = meta["species"].replace("_", "") + ("_strand" if meta.get("kind") == "willow_strand" else "_twigspray")
    alb, side = save(rgba, meta, os.path.join(set_dir, base + "_albedo.png"))
    a = np.clip(rgba, 0, 1); h, w = a.shape[:2]; k = max(1, w // 256)
    sm = a[: h // k * k, : w // k * k].reshape(h // k, k, w // k, k, 4).mean((1, 3))
    bg = np.array([0.74, 0.77, 0.80], np.float32)
    th = sm[..., :3] * sm[..., 3:4] + bg * (1 - sm[..., 3:4])
    write_png(os.path.join(set_dir, "thumb.png"), np.dstack([(th * 255 + 0.5).astype(np.uint8), np.full(th.shape[:2], 255, np.uint8)]))
    atlas = {k_: meta[k_] for k_ in ("kind", "grid", "tiles", "pivot", "pivot_convention", "species", "arrangement", "leaf_len_frac", "coverage", "leaves_per_tile", "generator", "seed") if k_ in meta}
    sj = {"name": name or os.path.basename(os.path.normpath(set_dir)), "created": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
          "version": 2, "files": {"albedo": os.path.basename(alb)}, "thumb": "thumb.png", "atlas": atlas,
          "generator": {"version": 1, "preset": ("willow_strand" if meta.get("kind") == "willow_strand" else "twig_spray"), "procedural": VERSION, "species": meta["species"], "seed": meta["seed"]}}
    with open(os.path.join(set_dir, "set.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(sj, f, indent=2)
    return alb, side



# ---------------------------------------------------------------------------------------------------------------------
# 1.5.0 (Timberline 0.1.86): willow strand atlas composited from a plain leaf / twig card (e.g. a texgen "twig" set such
# as Darcy's twigspray_weepingwillow, or the tiles of a twig_spray atlas). The card is cut to its opaque box and stacked
# stem-to-tip up each tall tile (seeded scale / tilt / mirror / drift, overlapping like the leaf runs of a hanging
# branchlet), so a willow export shows the user's own leaves instead of the procedural stand-in. Source files are only read.
# ---------------------------------------------------------------------------------------------------------------------
def _card_sprite(img):
    """img: float RGBA, rows top-down, stem end at the bottom. -> (cropped sprite, stem-end x in the sprite) or None."""
    a = img[..., 3]; m = a > 0.5
    ys, xs = np.nonzero(m)
    if len(ys) < 40:
        return None
    y0, y1, x0, x1 = int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1
    spr = np.array(img[y0:y1, x0:x1], np.float32)
    hb = max(2, (y1 - y0) // 25)
    bx = float(xs[ys >= y1 - hb].mean()) - x0
    return spr, bx


def _paste_sprite(rgb, al, spr, bx, ox, oy, scale, ang, mirror):
    """Premultiplied 'over' of sprite (stem end (bx, h-1)) at canvas (ox, oy), scaled, rotated by ang (rad, +ccw on screen)."""
    Hc, Wc = al.shape; hs, ws = spr.shape[:2]
    c, s = math.cos(ang), math.sin(ang)
    corners = []
    for sx, sy in ((0, 0), (ws, 0), (0, hs), (ws, hs)):
        dx, dy = (sx - bx) * scale, (sy - (hs - 1)) * scale
        if mirror:
            dx = -dx
        corners.append((ox + c * dx + s * dy, oy - s * dx + c * dy))
    xa = int(max(0, math.floor(min(p[0] for p in corners)))); xb = int(min(Wc - 1, math.ceil(max(p[0] for p in corners))))
    ya = int(max(0, math.floor(min(p[1] for p in corners)))); yb = int(min(Hc - 1, math.ceil(max(p[1] for p in corners))))
    if xb < xa or yb < ya:
        return
    X, Y = np.meshgrid(np.arange(xa, xb + 1) + 0.5, np.arange(ya, yb + 1) + 0.5)
    dx, dy = X - ox, Y - oy
    ux = c * dx - s * dy; uy = s * dx + c * dy          # inverse rotation
    if mirror:
        ux = -ux
    sx = ux / scale + bx - 0.5; sy = uy / scale + (hs - 1) - 0.5
    ok = (sx > -1) & (sx < ws) & (sy > -1) & (sy < hs)
    x0 = np.floor(sx).astype(int); y0 = np.floor(sy).astype(int); fx = sx - x0; fy = sy - y0
    pm = np.dstack([spr[..., :3] * spr[..., 3:4], spr[..., 3:4]])
    def tap(yy, xx):
        inb = (yy >= 0) & (yy < hs) & (xx >= 0) & (xx < ws)
        v = pm[np.clip(yy, 0, hs - 1), np.clip(xx, 0, ws - 1)]
        return v * inb[..., None]
    v = (tap(y0, x0) * ((1 - fx) * (1 - fy))[..., None] + tap(y0, x0 + 1) * (fx * (1 - fy))[..., None] +
         tap(y0 + 1, x0) * ((1 - fx) * fy)[..., None] + tap(y0 + 1, x0 + 1) * (fx * fy)[..., None]) * ok[..., None]
    a = v[..., 3]
    sl = (slice(ya, yb + 1), slice(xa, xb + 1))
    rgb[sl] = v[..., :3] + rgb[sl] * (1 - a)[..., None]
    al[sl] = a + al[sl] * (1 - a)


def _free_end_margin(Hh):
    """1.5.1: clear band at the free (top) end of a strand tile: no leaf reaches the tile edge."""
    return max(6, int(round(0.025 * Hh)))


def _sprite_top(spr, bx, oy, scale, ang):
    """Highest canvas y (smallest row) the rotated, scaled sprite reaches, relative to its stem end at row oy."""
    hs, ws = spr.shape[:2]; c, s = math.cos(ang), math.sin(ang)
    return min(oy - s * ((sx - bx) * scale * m) + c * ((sy - (hs - 1)) * scale) for sx in (0, ws) for sy in (0, hs) for m in (1, -1))


def _strand_from_sprites(W, Hh, sprites, rng, wf):
    rgb = np.zeros((Hh, W, 3), np.float32); al = np.zeros((Hh, W), np.float32)
    ox, oy = W * 0.5, Hh - 1.0; ang = 0.0; placed = []
    n = 0; mtop = _free_end_margin(Hh)
    while oy > Hh * 0.03 and n < 64:
        spr, bx = sprites[int(rng.integers(0, len(sprites)))]
        hs, ws = spr.shape[:2]
        t = 1.0 - oy / Hh
        scale = W * wf * (1.0 - 0.22 * t) * rng.uniform(0.88, 1.04) / ws
        ang = float(np.clip(ang * 0.4 + math.radians(rng.uniform(-8, 8)), -0.17, 0.17))
        mir = bool(rng.random() < 0.5)
        top = _sprite_top(spr, bx, oy, scale, ang)
        if top < mtop:   # 1.5.1: the last card would run off the free end -> scale it down to end at the margin
            f = (oy - mtop) / max(1e-6, oy - top)
            if f < 0.45:
                break
            placed.append((spr, bx, ox, oy, scale * f, ang, mir))
            n += 1
            break
        placed.append((spr, bx, ox, oy, scale, ang, mir))
        step = hs * scale * rng.uniform(0.56, 0.70)
        ox = float(np.clip(ox - math.sin(ang) * step + W * rng.uniform(-0.03, 0.03), W * 0.46, W * 0.54)); oy -= math.cos(ang) * step
        n += 1
    for q in reversed(placed):   # tip first, so the twigs nearer the attach point lie on top
        _paste_sprite(rgb, al, *q)
    return rgb, al, n


def free_end_edge_opaque(alpha, C, R, rows=4):
    """1.5.1: max over tiles of the opaque share (alpha > 0.5) of the outermost `rows` rows at the free (top) end of each
    strand tile (rows top-down). The built-in procedural strands and v2.9.4 composites stay low; v2.9.2-v2.9.3 composites
    cut leaves flat there."""
    a = np.asarray(alpha) > 0.5; H, Wd = a.shape; th, tw = H // R, Wd // C
    return round(float(max(a[r * th:r * th + rows, c * tw:(c + 1) * tw].mean(1).max() for r in range(R) for c in range(C))), 4)


def strand_atlas_from_cards(images, res=1024, grid=None, seed=1, coverage_target=0.36):
    """1.5.0: C x R tall strand tiles (default 8 x 1) built from plain leaf / twig card images (float RGBA, rows top-down,
    stem end at the bottom). Same meta contract as make_strand_atlas (kind willow_strand, pivot at the stem end)."""
    sprites = [s for s in (_card_sprite(np.asarray(im, np.float32)) for im in images) if s is not None]
    if not sprites:
        raise ValueError("leaf card has no opaque pixels")
    C, R = grid or (8, 1)
    W, Hh = res // C, res // R
    rgba = np.zeros((Hh * R, W * C, 4), np.float32)
    cov, nt = [], []
    for k in range(C * R):
        sk = seed * 1009 + k * 7919 + 5
        wf, out = 0.9, None
        for _ in range(4):   # fit the card width toward the coverage target (same idea as the procedural strands)
            rgb, al, n = _strand_from_sprites(W, Hh, sprites, np.random.default_rng(sk), wf)
            c_ = float((al > 0.5).mean())
            out = (rgb, al, n)
            if abs(c_ - coverage_target) < 0.03:
                break
            nwf = float(np.clip(wf * (coverage_target / max(c_, 1e-3)) ** 0.7, 0.55, 0.92))
            if abs(nwf - wf) < 1e-3:
                break
            wf = nwf
        rgb, al, n = out
        _xe = np.arange(W, dtype=np.float32); al *= np.clip((np.minimum(_xe, W - 1 - _xe) - 1.5) / 6.0, 0, 1)[None, :]   # leaf tips fade at the tile sides
        _mt = _free_end_margin(Hh); _ye = np.arange(Hh, dtype=np.float32)
        al *= np.clip((_ye - 2.0) / max(1.0, _mt - 2.0), 0, 1)[:, None]   # 1.5.1: and across the free-end margin (no flat cut)
        al[:, :2] = 0; al[:, -2:] = 0; al[:2, :] = 0
        m = al > 0.5
        col = np.where(al[..., None] > 0.02, rgb / np.maximum(al[..., None], 1e-3), 0)
        mean = col[m].mean(0) if m.any() else np.array([0.3, 0.4, 0.15], np.float32)
        col = np.where(al[..., None] > 0.02, np.clip(col, 0, 1), mean)
        r_, c_i = divmod(k, C)
        rgba[r_ * Hh:(r_ + 1) * Hh, c_i * W:(c_i + 1) * W, :3] = col
        rgba[r_ * Hh:(r_ + 1) * Hh, c_i * W:(c_i + 1) * W, 3] = al
        cov.append(round(float(m.mean()), 4)); nt.append(int(n))
    meta = {"kind": "willow_strand", "generator": VERSION, "species": "weeping_willow", "source": "card_composite",
            "grid": [C, R], "tiles": C * R, "tile_px": [W, Hh], "pivot": [0.5, round(1.0 / Hh * 4, 4)],
            "pivot_convention": "tile-local UV, u right, v up, v=0 at the stem end (strand attach point)",
            "cards": len(sprites), "cards_per_tile": nt, "coverage": cov, "coverage_mean": round(float(np.mean(cov)), 4),
            "free_end_edge_opaque": free_end_edge_opaque(rgba[..., 3], C, R),
            "seed": seed, "tile_aspect": round(Hh / W, 3)}
    return rgba, meta


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--out"); ap.add_argument("--set-dir", dest="set_dir")
    ap.add_argument("--species", default="bigleaf_maple", choices=sorted(SPECIES))
    ap.add_argument("--res", type=int, default=None); ap.add_argument("--grid", type=int, nargs=2, default=None)
    ap.add_argument("--seed", type=int, default=1)
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]   # Blender: args after --
    a = ap.parse_args(argv)
    try:
        if not (a.out or a.set_dir):
            raise SystemExit("--out or --set-dir required")
        _strand = SPECIES[a.species].get("layout") == "strand"
        res = a.res or (2048 if _strand else 1024)   # 1.4.0: willow strands are 1:8 tiles -> 256 x 2048 px each at 2048
        rgba, meta = make_atlas(a.species, res, tuple(a.grid) if a.grid else (None if _strand else (2, 2)), a.seed)
        o, s = save_set(rgba, meta, a.set_dir) if a.set_dir else save(rgba, meta, a.out)
        print("@@JSON@@" + json.dumps({"ok": True, "albedo": o, "atlas": s, **meta}), flush=True)
    except Exception as e:
        print("@@JSON@@" + json.dumps({"ok": False, "error": str(e)}), flush=True)
        sys.exit(1)
