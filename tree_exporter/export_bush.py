"""Timberline Studio bush / plant exporter (salmonberry, fireweed) for Transport Fever 3.

Headless:  blender -b -P export_bush.py -- --params p.json --out <root> --name <id>
Emits one '@@JSON@@{...}' line (same contract as export_tree.py) and <root>/<id>/manifest.json.
Pack: {id}_lod0/1/2.fbx, {id}_bark_*.tga (stems/canes |PN), {id}_leaf_*.tga (cards |TN),
      {id}_impostor_*.tga (LOD2 6-tri sprite |TN), previews/*.png.
Reuses export_tree.py helpers (MB, make_mat, render_view, export_fbx, ...) WITHOUT changing it,
so tree exports are byte-for-byte what they were.
"""
from __future__ import annotations
import json, math, os, sys, time, traceback
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402
from mathutils.bvhtree import BVHTree  # noqa: E402
import export_tree as ET  # noqa: E402  (main-guarded: importing runs nothing)
import bush_cards as BC  # noqa: E402
import shrub_r3 as SR3  # noqa: E402  (v1.8: R3 upright woody shrub rig)
import ground_r67 as GR  # noqa: E402  (v1.9: R6 mat + R7 tussock rigs)
import rosette_r45 as RR  # noqa: E402  (v1.10: R4 broadleaf rosette + R5 fern fountain rigs)
from tga_io import save_tga, load_tga  # noqa: E402
import tex_override as TXO  # noqa: E402  (v1.11: per-preset leaf/bark texture overrides; inactive = byte-identical)
import spire_heads as SH  # noqa: E402  (v1.14: spire_clump head shapes spike/daisy/flat_top; fireweed path unchanged)

EXPORTER = "export_bush v1.16.0"
MARK = "@@JSON@@"
def _refs_dir():
    env = os.environ.get("TIMBERLINE_BUSH_REFS")
    if env and os.path.isdir(env):
        return os.path.normpath(env)
    pack = os.path.normpath(os.path.join(HERE, "..", "packs", "pnw", "bush_refs"))
    if os.path.isdir(pack):
        return pack
    return os.path.normpath(os.path.join(HERE, "..", "texgen", "bush_refs"))
REFS_DIR = _refs_dir()
REF_FILES = {"canes": "salmonberry_canes_grey.jpg", "dense": "salmonberry_dense_grey.jpg", "fireweed": "fireweed_spire_grey.jpg"}
ATLAS_LIMIT = 256 * 1024
MESH_LIMIT = 256 * 1024
LOD2_FILE_LIMIT = 262144

PRESETS_DIR = os.path.join(HERE, "presets", "foliage")
# v1.7: legacy built-ins, used only if presets/foliage/*.json is missing (identical to the JSON "exporter" blocks).
_BUILTIN_PRESETS = {
    "salmonberry": {"preset": "salmonberry", "label": "Salmonberry", "height_m": 1.8, "spread_m": 0.40, "density": 1.0,
                     "leaf_droop": 0.55, "seed": 11, "berry": "gold", "season": "berries", "lod0_budget": [2000, 3000]},
    "fireweed": {"preset": "fireweed", "label": "Fireweed", "height_m": 1.6, "spread_m": 0.16, "density": 1.0,
                  "leaf_droop": 0.35, "seed": 7, "season": "bloom", "pods": False, "flower_shift": 0.0, "lod0_budget": [800, 1500]},
}
BUILT_RIGS = {"cane_mound": "salmonberry", "spire_clump": "fireweed", "upright_woody_shrub": "r3", "mat": "r6", "tussock": "r7", "broadleaf_rosette": "r4", "fern_fountain": "r5"}   # rig -> generator path in run() (v1.8: + R3)


def load_preset_catalog(d=PRESETS_DIR):
    """v1.7: data-driven presets. Every presets/foliage/*.json is one species/generic (schema timberline.foliage_preset/1).
    Only enabled entries with an "exporter" block can be exported; the rest are 'coming soon' stubs."""
    cat = {}
    try:
        for f in sorted(os.listdir(d)):
            if f.endswith(".json"):
                try:
                    r = json.loads(Path(d, f).read_text(encoding="utf-8"))
                    cat[r["id"]] = r
                except Exception as e:  # noqa: BLE001
                    print(f"[export_bush] bad preset file {f}: {e}", flush=True)
    except FileNotFoundError:
        pass
    return cat


PRESET_CATALOG = load_preset_catalog()
_extra_presets = os.environ.get("TIMBERLINE_FOLIAGE_PRESETS", "").strip()
if _extra_presets and os.path.isdir(_extra_presets):
    PRESET_CATALOG.update(load_preset_catalog(_extra_presets))
PRESETS = {k: dict(r["exporter"]) for k, r in PRESET_CATALOG.items()
           if r.get("enabled") and isinstance(r.get("exporter"), dict) and r.get("rig") in BUILT_RIGS} or dict(_BUILTIN_PRESETS)



def log(m):
    print("[bush] " + str(m), flush=True)


def load_img(path):
    im = bpy.data.images.load(str(path))
    w, h = im.size
    px = np.empty(w * h * 4, np.float32); im.pixels.foreach_get(px)
    bpy.data.images.remove(im)
    a = px.reshape(h, w, 4)[::-1].copy()   # top-down
    return a if (a[..., 3] < 0.99).any() else a[..., :3].copy()


def clear_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.cameras, bpy.data.lights):
        for b in list(coll):
            coll.remove(b)


def rnd_unit(rng):
    v = rng.normal(size=3); return v / (np.linalg.norm(v) + 1e-9)


def nrm(v):
    v = np.asarray(v, float); n = np.linalg.norm(v); return v / n if n > 1e-12 else v

# --------------------------------------------------------------------------- geometry helpers

def tube(mb, pts, r0, r1, sides, mat=0, v_scale=1.0):
    """Closed-ring tube along pts (Nx3); u around (0..1), v along length (tiles)."""
    pts = np.asarray(pts, float)
    mb.__dict__.setdefault("_tubes", []).append(pts.copy())   # v1.7: centre lines for the bare-twig metric
    N = len(pts)
    T = np.gradient(pts, axis=0); T = T / np.linalg.norm(T, axis=1)[:, None]
    ref = np.array([1.0, 0, 0]) if abs(T[0][2]) > 0.9 else np.array([0, 0, 1.0])
    U = nrm(np.cross(T[0], ref)); rings = []
    L = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))])
    for i in range(N):
        U = nrm(U - T[i] * np.dot(U, T[i])); V = np.cross(T[i], U)
        r = r0 + (r1 - r0) * (L[i] / max(L[-1], 1e-9))
        ring = []
        for k in range(sides):
            a = 2 * math.pi * k / sides
            ring.append(mb.add_v(pts[i] + r * (math.cos(a) * U + math.sin(a) * V)))
        rings.append(ring)
    for i in range(N - 1):
        v0, v1 = L[i] * v_scale, L[i + 1] * v_scale
        for k in range(sides):
            k2 = (k + 1) % sides
            u0, u1 = k / sides, (k + 1) / sides
            mb.face([rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k]], [(u0, v0), (u1, v0), (u1, v1), (u0, v1)], mat=mat)
    return L[-1]


def card(mb, base, up, side, w, h, uvr, rows=1, cols=1, bend=0.0, droop=0.0, mat=1, normal=None, atlas=(256, 512)):
    """Grid card: bottom-centre at base, extends h along up and +-w/2 along side.
    bend: centre-line sag along the card normal (droops toward -Z) by bend*h*t^2; droop: outer columns drop.
    uvr = pixel rect (x, y, w, h) in the top-down atlas -> v = 1 - y/H."""
    AW, AH = atlas
    x, y, cw, ch = uvr
    up = nrm(up); side = nrm(side)
    if normal is None and np.cross(side, up)[2] < 0:   # v1.4: flip the card so its face never points at the ground
        side = -side
    n = nrm(np.cross(side, up)) if normal is None else nrm(normal)
    f_start = len(mb.f)
    grid = []
    for r in range(rows + 1):
        t = r / rows
        row = []
        for c in range(cols + 1):
            s = c / cols - 0.5
            p = np.asarray(base, float) + up * (h * t) + side * (w * s)
            p = p + np.array([0, 0, -1.0]) * (bend * h * t * t) + np.array([0, 0, -1.0]) * (droop * w * abs(s) * 2 * 0.35)
            u = (x + (s + 0.5) * cw) / AW
            v = 1.0 - (y + (1 - t) * ch) / AH
            row.append((mb.add_v(p), (u, v)))
        grid.append(row)
    ln = tuple(nrm(n * 0.6 + np.array([0, 0, 0.8])))   # foliage normals: out + up (as trees)
    for r in range(rows):
        for c in range(cols):
            q = [grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]]
            mb.face([i for i, _ in q], [uv for _, uv in q], mat=mat, smooth=False, lnorm=ln)
    if mat == 1:   # v1.7: card registry -> every card is tested (and snapped) against the bark mesh
        mb.__dict__.setdefault("_cards", []).append(([grid[r][c][0] for r in range(rows + 1) for c in range(cols + 1)], f_start, len(mb.f)))
    return [grid[r][c][0] for r in range(rows + 1) for c in range(cols + 1)]

def _bvh(mb, mat):
    polys = [f for f, m in zip(mb.f, mb.mat) if m == mat]
    return BVHTree.FromPolygons([Vector(v) for v in mb.v], polys)


def _card_bvh(mb, vids, f0, f1):
    loc = {v: i for i, v in enumerate(vids)}
    return BVHTree.FromPolygons([Vector(mb.v[v]) for v in vids], [[loc[i] for i in f] for f in mb.f[f0:f1]])


def card_hits(mb, bark=None):
    """v1.7: per card, does any card face intersect a bark (cane/stem) face?"""
    bark = bark or _bvh(mb, 0)
    return [bool(_card_bvh(mb, vids, f0, f1).overlap(bark)) for vids, f0, f1 in getattr(mb, "_cards", [])]


def snap_cards(mb):
    """v1.7: a card that only touches (or misses by a few mm) its stem is slid onto it so it really pierces the bark mesh.
    Returns (cards, hit_before, hit_after, max_shift_m)."""
    bark = _bvh(mb, 0)
    cards = getattr(mb, "_cards", [])
    hits = card_hits(mb, bark); before = sum(hits); mx = 0.0
    for ci, ((vids, f0, f1), ok) in enumerate(zip(cards, hits)):
        if ok:
            continue
        V = np.array([mb.v[v] for v in vids])
        samp = [V[i] * (1 - t) + V[j] * t for i in range(len(V)) for j in range(i, len(V)) for t in (0.0, 0.25, 0.5, 0.75)]
        best = None
        for c in samp:
            q, _n, _i, d = bark.find_nearest(Vector(c))
            if q is not None and (best is None or d < best[2]):
                best = (np.asarray(c), np.array(q[:]), d, np.array(_n[:]))
        if best is None:
            continue
        c, q, d, fn = best
        tries = [((q - c), (q - c) / d if d > 1e-6 else -fn, pu) for pu in (0.0015, 0.0008, 0.003, 0.0004)] + [((q - c), -fn, pu) for pu in (0.0015, 0.003, 0.0006, 0.005)]
        cc = V.mean(0); qc, nc_, _i, _d = bark.find_nearest(Vector(cc))
        if qc is not None:   # fallback: put the card centre itself onto the nearest bark point
            tries += [(np.array(qc[:]) - cc, -np.array(nc_[:]), pu) for pu in (0.0015, 0.0008, 0.003)]
        for base_sh, dirv, push in tries:
            sh = base_sh + dirv * push
            for v, p0 in zip(vids, V):
                mb.v[v] = tuple(p0 + sh)
            if _card_bvh(mb, vids, f0, f1).overlap(bark):
                mx = max(mx, float(np.linalg.norm(sh))); break
        else:
            for v, p0 in zip(vids, V):
                mb.v[v] = tuple(p0)
            log(f"snap failed: card {ci} centre {np.round(V.mean(0), 3)} nearest bark {d * 1000:.1f} mm, faces {f1 - f0}")
    after = sum(card_hits(mb, bark))
    return len(cards), before, after, mx


def bare_twig_m(mb, zmin=0.0):
    """v1.7: how far bark stands clear of any leaf card: max over bark vertices (z >= zmin) of the distance to the nearest leaf face."""
    leaf = _bvh(mb, 1)
    ids = sorted({i for f, m in zip(mb.f, mb.mat) if m == 0 for i in f})
    best, at = 0.0, None
    for i in ids:
        v = mb.v[i]
        if v[2] < zmin:
            continue
        d = leaf.find_nearest(Vector(v))[3]
        if d is not None and d > best:
            best, at = d, v
    return best, at

def bare_run_m(mb, clear=0.03, step=0.01):
    """v1.7: longest run of twig/cane centre line (above ground) standing more than `clear` from every leaf card."""
    leaf = _bvh(mb, 1); best, at = 0.0, None
    for pts in getattr(mb, "_tubes", []):
        L = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))])
        run_, start = 0.0, None
        for x in np.arange(0, L[-1] + 1e-9, step):
            q = sample_poly(pts, x / max(L[-1], 1e-9))[0]
            if q[2] < 0.0:
                run_ = 0.0; continue
            d = leaf.find_nearest(Vector(q))[3]
            if d is not None and d > clear:
                run_ += step
                if run_ > best:
                    best, at = run_, q
            else:
                run_ = 0.0
    return best, at

# --------------------------------------------------------------------------- plant skeletons

def salmonberry_skeleton(p, rng):
    H, R = p["height_m"], p["spread_m"]
    n = int(rng.integers(8, 13))       # v1.5: fewer, shorter canes; side shoots + leaves make the bulk
    golden = math.pi * (3 - math.sqrt(5))
    canes = []
    n_in = max(2, n // 4)
    off = rng.uniform(0, 2 * math.pi)
    order = rng.permutation(n - n_in)
    for i in range(n):
        if i < n_in:
            az = i * golden + rng.uniform(-0.35, 0.35)
        else:   # outer canes: stratified directions so the fountain arches out all the way round
            az = off + 2 * math.pi * (order[i - n_in] + rng.uniform(0.25, 0.75)) / (n - n_in)
        rr = R * (0.12 + 0.33 * math.sqrt(rng.uniform(0.05, 1.0)))   # v1.5: tight base patch (~0.3 m)
        base = np.array([rr * math.cos(az), rr * math.sin(az), 0.0])
        inner = i < n_in
        lean_az = az + (rng.normal(0, 0.30) if inner else rng.uniform(-0.15, 0.15))
        th0 = math.radians(rng.uniform(3, 10) if inner else rng.uniform(6, 14))
        lf = rng.uniform(0.70, 1.0)                    # cane size: longer canes arch further over
        # v1.3: outer canes rise for ~2/3 of their length, peak, then the outer third curves past horizontal
        # (end angle ~178-202 deg, curl held to the outer third -> tip ~20-30 % of the cane height below its peak,
        # horizontal reach ~0.7 x height so curled tips stay above a 30 deg slope); short inner canes stay upright
        # v1.5 (bushy mound): outer canes ~60 % of the v1.4 length, gentle roll-over (end angle ~125-145 deg ->
        # tip 5-12 % below peak, reach ~0.75 x cane height); inner canes near-upright and set the plant height
        kexp = 1.6 if inner else 2.8
        th1 = math.radians((18 + 10 * p["leaf_droop"] + rng.uniform(-6, 6)) if inner
                           else (125 + 18 * (lf - 0.70) / 0.30 + 8 * (p["leaf_droop"] - 0.55) + rng.uniform(-2, 2)))
        steps = 10
        pts = [base.copy()]
        for k in range(steps):
            s = (k + 0.5) / steps
            th = th0 + (th1 - th0) * s ** kexp         # near-constant curvature: a fountain arc, tip droops past horizontal
            d = np.array([math.sin(th) * math.cos(lean_az), math.sin(th) * math.sin(lean_az), math.cos(th)])
            pts.append(pts[-1] + d / steps)
        pts = np.array(pts)
        zt = H * (0.56 * lf if not inner else 0.80 + 0.04 * (lf - 0.70) / 0.30)   # v1.7: inner canes set a ~1.75 m crown (preset 1.8 m)
        pts = base + (pts - base) * (zt / max(float(pts[:, 2].max()), 1e-6))   # uniform scale keeps the arc shape
        canes.append({"pts": pts, "az": lean_az, "inner": inner})
    return canes


def fireweed_skeleton(p, rng):
    H, R = p["height_m"], p["spread_m"]
    n = int(rng.integers(3, 8))
    stems = []
    # v1.7: staggered clump: the centre stem is the tallest, the others step down to ~72-78 % of it (a 22-28 % stagger)
    stag = rng.uniform(0.22, 0.28)
    hs = H * (1.0 - stag * np.arange(n) / max(n - 1, 1) + np.r_[0.0, rng.uniform(-0.02, 0.02, n - 1)])
    hs = np.clip(hs, 1.0, 2.0); hs[0] = min(2.0, max(float(hs.max()), H))
    hs[1:] = rng.permutation(hs[1:])
    for i in range(n):
        az = rng.uniform(0, 2 * math.pi)
        rr = R * math.sqrt(rng.uniform(0.15, 1)) if i else R * 0.15
        base = np.array([rr * math.cos(az), rr * math.sin(az), 0.0])
        h = float(hs[i])
        short = float(np.clip((hs[0] - h) / max(hs[0] * 0.28, 1e-6), 0, 1))   # 0 = tallest .. 1 = shortest
        # v1.7: shorter stems lean slightly outward (away from the clump centre), up to ~11 deg; the tallest stays near-upright
        lean = math.radians(rng.uniform(0, 3) + 8.0 * short) if i else math.radians(rng.uniform(0, 3))
        laz = (az + rng.normal(0, 0.25)) if i else rng.uniform(0, 2 * math.pi)
        pts = []
        for k in range(11):
            t = k / 10
            off = math.sin(lean) * h * t * (0.6 + 0.4 * t)
            pts.append(base + np.array([off * math.cos(laz), off * math.sin(laz), h * t]))
        stems.append({"pts": np.array(pts), "h": h})
    return stems


def poly_dist(q, pts):
    """Shortest distance from point q to polyline pts."""
    a, b = pts[:-1], pts[1:]; ab = b - a
    t = np.clip(np.einsum("ij,ij->i", q - a, ab) / np.maximum(np.einsum("ij,ij->i", ab, ab), 1e-12), 0, 1)
    return float(np.min(np.linalg.norm(a + ab * t[:, None] - q, axis=1)))


def card_gap(base, upv, h, pts):
    """Leaf-to-stem gap: closest point of the card's centre line (base -> base + up*h) to the stem the LOD renders."""
    return min(poly_dist(base + upv * h * t, pts) for t in np.linspace(0, 1, 201))


def sample_poly(pts, s):
    L = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))])
    x = s * L[-1]
    i = int(np.clip(np.searchsorted(L, x) - 1, 0, len(pts) - 2))
    f = (x - L[i]) / max(L[i + 1] - L[i], 1e-9)
    return pts[i] * (1 - f) + pts[i + 1] * f, nrm(pts[i + 1] - pts[i])

# --------------------------------------------------------------------------- mesh builds

def with_sink(pts, sink):
    b = pts[0]
    return np.vstack([[b[0], b[1], -sink], pts])


def build_salmonberry(p, canes, cells, rng, lod, sink):
    mb = ET.MB()
    attach = []
    sides, sub = (3, 1) if lod == 0 else (3, 3)     # v1.6: canes are mostly hidden now -> 3-sided tubes (budget for leaves)
    lpts = []
    for ci, c in enumerate(canes):
        pts = c["pts"][::sub] if lod else c["pts"]
        if lod and not np.allclose(pts[-1], c["pts"][-1]):
            pts = np.vstack([pts, c["pts"][-1]])
        lpts.append(pts)
        tube(mb, with_sink(pts, sink), 0.013 if lod == 0 else 0.016, 0.004, sides, mat=0, v_scale=2.0)
    H = p["height_m"]
    for ci, c in enumerate(canes):
        pts = lpts[ci]          # v1.4: leaves ride the same (drooped, LOD-decimated) curve the cane tube is built on
        fl_ = float(p.get("_fill", 1.0))
        dm = p["density"] * min(fl_, 1.3)     # v1.6: past 1.3x, extra fill goes to the gap-filler shoots (rounder top view)
        gx = max(1.0, fl_ / 1.3)
        n = int(round(dm * rng.uniform(9, 13))) if not c["inner"] else int(round(dm * rng.uniform(10, 14)))
        out = nrm([math.cos(c["az"]), math.sin(c["az"]), 0])
        Lc = float(np.sum(np.linalg.norm(np.diff(pts, axis=0), axis=1)))
        s_lo = min(0.5, 0.24 / max(Lc, 1e-6))              # v1.5: leaves from ~20 cm up to the tip, light tip bias
        jobs = []
        for k in range(n):
            jobs.append((pts, 1.0 - (1.0 - s_lo) * rng.uniform(0, 1) ** (1.25 if c["inner"] else 1.1), k, None))
        if c["inner"]:   # v1.7: the taller crown keeps leaves in the 1.0-1.3 m band too
            for k in range(5):
                jobs.append((pts, 0.60 + 0.36 * (k + rng.uniform(0.2, 0.8)) / 5, n + k, None))   # stratified 0.60-0.96
        # v1.5: short leafy side shoots (from ~20 cm up) fill the gaps between canes
        nsh = int(rng.integers(3, 6))
        for j in range(nsh):
            s0 = s_lo + (0.75 - s_lo) * (j + rng.uniform(0.0, 0.6)) / nsh   # lowest shoot near 20 cm
            P0, T0 = sample_poly(pts, s0)
            a = c["az"] + rng.choice([-1, 1]) * rng.uniform(0.6, 1.6)
            dsh = nrm(np.array([math.cos(a), math.sin(a), 0]) * 0.75 + T0 * 0.35 + np.array([0, 0, 0.35]))
            ls = rng.uniform(0.18, 0.32)
            sp = np.array([P0, P0 + dsh * ls * 0.5 + np.array([0, 0, 0.02]), P0 + dsh * ls])
            if lod:
                sp = sp[[0, 2]]
            keep = lod == 0 or j % 2 == 0          # LOD1 keeps every other shoot
            if keep:
                tube(mb, sp[[0, 2]] if lod == 0 else sp, 0.006, 0.002, 3, mat=0, v_scale=2.0)
            n2 = int(rng.integers(2, 4))
            for k2 in range(n2 if lod == 0 else (1 if keep else 0)):
                jobs.append((sp, rng.uniform(0.45, 1.0), k2 * 2, "shoot"))
        # v1.6: low skirt shoots (8-14 cm up, angled out and down-ish) hide the bare cane base from the side
        for j in range(3):
            zt_ = rng.uniform(0.08, 0.15)
            s0 = min(0.4, zt_ / max(float(pts[:, 2].max() - pts[0, 2]), 0.3))
            P0, T0 = sample_poly(pts, s0)
            a = c["az"] + (j - 1) * rng.uniform(1.6, 2.4) + rng.uniform(-0.3, 0.3)   # out, left, right: covers every side view
            dsh = nrm(np.array([math.cos(a), math.sin(a), 0.12]))
            ls = rng.uniform(0.22, 0.30)
            sp = np.array([P0, P0 + dsh * ls * 0.5, P0 + dsh * ls])
            if lod == 0:   # v1.6: skirt shoots are LOD0-only (close-up detail)
                tube(mb, sp[[0, 2]], 0.005, 0.002, 3, mat=0, v_scale=2.0)
            for k2 in range(2 if lod == 0 else 0):
                jobs.append((sp, rng.uniform(0.35, 1.0) if lod == 0 else 0.8, 0, "skirt"))
        # v1.6: gap-filler shoots: from mid-cane out toward the gap before the next cane (azimuth), so the top view closes up
        _nb = [((c2["az"] - c["az"]) % (2 * math.pi), c2) for c2 in canes if c2 is not c and not c2["inner"]]
        nxt, cn_ = min(_nb, key=lambda t: t[0]) if _nb else (math.pi, c)
        ngf = (2 if nxt < 0.6 else 3) + (1 if gx > 1.5 else 0)
        Rbar = float(np.mean([np.linalg.norm(c2["pts"][-1][:2]) for c2 in canes if not c2["inner"]] or [0.6]))
        for j in range(ngf):
            s0 = rng.uniform(0.30, 0.55)
            P0, T0 = sample_poly(pts, s0)
            a = c["az"] + nxt * (j + 1) / (ngf + 1) + rng.uniform(-0.12, 0.12)
            r_loc = 0.5 * (float(np.linalg.norm(pts[-1][:2])) + float(np.linalg.norm(cn_["pts"][-1][:2]))) if not c["inner"] else Rbar
            reach = max(0.25, max(r_loc, Rbar) * rng.uniform(0.95, 1.1))
            tgt = np.array([math.cos(a) * reach, math.sin(a) * reach, P0[2] + rng.uniform(-0.05, 0.12)])
            dv = tgt - P0; ls = float(np.clip(np.linalg.norm(dv), 0.3, 0.8)); dsh = nrm(dv)
            sp = np.array([P0, P0 + dsh * ls * 0.5 + np.array([0, 0, 0.04]), P0 + dsh * ls])
            sp = sp[[0, 2]]
            if lod == 0 or j == 0:
                tube(mb, sp, 0.006, 0.002, 3, mat=0, v_scale=2.0)
            for k2 in range(int(round(3 * gx)) if lod == 0 else (1 if j == 0 else 0)):
                jobs.append((sp, rng.uniform(0.4, 1.0) if lod == 0 else 0.9, 0, "gap"))
        if c["inner"]:   # v1.6: crown shoots from the inner canes close the central pocket seen from above
            for j in range(4):
                P0, T0 = sample_poly(pts, rng.uniform(0.45, 0.92))
                a = c["az"] + math.pi * (0.5 + j * 0.4) + rng.uniform(-0.4, 0.4)   # spread round, toward the centre
                sp = np.array([P0, P0 + nrm(np.array([math.cos(a), math.sin(a), 0.75])) * rng.uniform(0.25, 0.4)])   # v1.7: steeper
                if lod == 0 or j == 0:
                    tube(mb, sp, 0.005, 0.002, 3, mat=0, v_scale=2.0)
                for k2 in range(3 if lod == 0 else (1 if j == 0 else 0)):
                    jobs.append((sp, rng.uniform(0.3, 1.0) if lod == 0 else 0.8, 0, "gap"))
        for spts, s, k, kind_ in jobs:
            P, T = sample_poly(spts, s)
            pts_ = spts
            name = f"cluster{int(rng.integers(2, 4)) if (s < 0.72 or kind_) else int(rng.integers(0, 2))}"   # darker base, lighter tips
            w = H * rng.uniform(0.15, 0.22) * {None: 1.0, "shoot": 0.85, "gap": 0.9, "skirt": 0.7}[kind_] * (1.35 if lod else 1.0)
            side = nrm(np.cross(T, [0, 0, 1])) if abs(T[2]) < 0.95 else nrm(np.cross(out, [0, 0, 1]))
            rot = rng.uniform(-1.4, 1.4)
            side = nrm(side * math.cos(rot) + np.cross(T, side) * math.sin(rot))
            upv = nrm(T * 0.6 + out * 0.25 + rnd_unit(rng) * 0.35 + np.array([0, 0, -0.25 * p["leaf_droop"]]))
            if kind_ == "skirt":     # v1.6: skirt leaves stand up-and-out so they never dip into the ground
                upv = nrm(T * 0.6 + np.array([0, 0, 0.8]) + rnd_unit(rng) * 0.2)
            base = P - upv * w * (0.12 if kind_ == "skirt" else 0.35)          # card straddles the cane point: attached, never floating
            wl_ = w * (1.5 if (lod and kind_ not in ("gap", "skirt")) else 1.0)
            if base[2] + min(0.0, upv[2] * wl_) - abs(side[2]) * wl_ / 2 < 0.0:   # v1.7: a tilted card corner would dip below the ground: level it
                side = nrm(np.array([side[0], side[1], 0.0])) if np.linalg.norm(side[:2]) > 1e-6 else np.array([1.0, 0, 0])
            if lod == 0 and kind_ in ("gap", "skirt"):   # v1.6: filler leaves are single quads (budget)
                card(mb, base, upv, side, w, w, cells[name], rows=1, cols=1)
                attach.append(card_gap(base, upv, w, pts_))
            elif lod == 0:
                # 1-column card: the edge droop lowers the whole card, so lift it back onto the stem point
                card(mb, base + np.array([0, 0, 0.3 * p["leaf_droop"] * w * 0.35]), upv, side, w, w, cells[name], rows=2, cols=1,
                     bend=0.12 * p["leaf_droop"], droop=0.3 * p["leaf_droop"])
                attach.append(card_gap(base, upv, w, pts_))
            elif k % 2 == 0 or kind_ in ("gap", "skirt"):
                card(mb, base, upv, side, w * 1.5, w * 1.5, cells[name], rows=1, cols=1)
                attach.append(card_gap(base, upv, w * 1.5, pts_))
        # drooping tip spray
        P, T = sample_poly(pts, 0.86)
        h = H * rng.uniform(0.18, 0.24)
        side = nrm(np.cross(T, [0, 0, 1])) if abs(T[2]) < 0.95 else nrm(np.cross(out, [0, 0, 1]))
        tname = f"tip{int(rng.integers(0, 2))}"
        card(mb, P - T * 0.02, T, side, h * 0.5, h, cells[tname], rows=3 if lod == 0 else 1, cols=1, bend=0.10 * p["leaf_droop"])
        if lod == 0:
            card(mb, P - T * 0.02, T, np.cross(T, side), h * 0.5, h, cells[tname], rows=3, cols=1, bend=0.10 * p["leaf_droop"])
        attach.append(card_gap(P - T * 0.02, T, h, pts))
    if lod == 0:
        cover_twigs(mb, attach, cells, rng, H)
    return mb, attach


TWIG_CLEAR_MAX = 0.065   # v1.7: no twig (above 5 cm) may stand more than ~8 cm clear of a leaf card


def cover_twigs(mb, attach, cells, rng, H, zmin=0.05, cap=60):
    """v1.7: sample every twig / cane centre line; where it stands > TWIG_CLEAR_MAX clear of the leaves, add one leaf
    card on the twig (greedy, worst first). Leaves are only added, never moved, so the lowest leaves stay where they are."""
    samp = []
    for pts in getattr(mb, "_tubes", []):
        L = float(np.sum(np.linalg.norm(np.diff(pts, axis=0), axis=1)))
        for x in np.arange(0.0, L + 1e-9, 0.02):
            q, T = sample_poly(pts, x / max(L, 1e-9))
            if q[2] >= zmin:
                samp.append((q, T, pts))
    if not samp:
        return 0
    added = 0
    for _ in range(cap):
        leaf = _bvh(mb, 1)
        d = np.array([leaf.find_nearest(Vector(q))[3] or 0.0 for q, _, _ in samp])
        i = int(np.argmax(d))
        if d[i] <= TWIG_CLEAR_MAX:
            break
        P, T, pts = samp[i]
        w = H * rng.uniform(0.13, 0.17)
        side = nrm(np.cross(T, [0, 0, 1])) if abs(T[2]) < 0.95 else np.array([1.0, 0, 0])
        upv = nrm(T * 0.5 + np.array([0, 0, 0.8]) + rnd_unit(rng) * 0.2)
        base = P - upv * w * 0.3
        card(mb, base, upv, side, w, w, cells[f"cluster{int(rng.integers(2, 4))}"], rows=1, cols=1)
        attach.append(card_gap(base, upv, w, pts)); added += 1
    mb._twig_cards = added
    return added


def build_fireweed(p, stems, cells, rng, lod, sink):
    mb = ET.MB()
    attach = []
    for st in stems:
        st["_lp"] = st["pts"] if lod == 0 else st["pts"][::2]
    for st in stems:
        h, pts = st["h"], st["pts"]
        # leaf bands stepping up the lower 2/3 of the stem
        fill = float(p.get("_fill", 1.0))
        nb0 = max(3, int(round(5 * p["density"])))
        nb = max(3, int(round(nb0 * min(fill, 2.2)))) if lod == 0 else max(3, int(round(3 * min(fill, 2.2) ** 0.8 * float(p.get("_l1", 1.0)))))
        z0, z1 = 0.03, 0.62
        bh = (z1 - z0) / nb0 * 1.15
        for b in range(nb):
            s0 = z0 + (z1 - z0) * b / nb
            P, T = sample_poly(pts, s0)
            hh = min(h * bh, 0.22) * (1.0 - 0.25 * b / max(nb - 1, 1))
            w = hh * 2.0
            ncross = 3 if (lod == 0 and fill > 1.3) else 2
            az0 = rng.uniform(0, math.pi) + b * 0.9   # each band turned: leaves step around the stem
            for k in range(ncross):
                a = az0 + math.pi * k / ncross
                side = np.array([math.cos(a), math.sin(a), 0.0])
                card(mb, P, T, side, w, hh, cells["band"], rows=2 if lod == 0 else 1, cols=2 if lod == 0 else 1,
                     droop=p["leaf_droop"] * 0.5 if lod == 0 else 0)
            attach.append(poly_dist(P, st["_lp"]))
        # flower spike: own crossed cards over the top third
        P, T = sample_poly(pts, 0.57)
        sh = h * 0.45
        nm = "spikeB" if p.get("season") == "mid" or p.get("pods") else ("spikeA" if rng.uniform() < 0.5 else "spikeB")
        az0 = rng.uniform(0, math.pi)
        # v1.6: split spike. Flowers (lower half of the cell) are stretched up the spike; the bud section (upper cell rows,
        # sparse buds + the pink/green transition) is squeezed into ~9 cm on 4 crossed cards, so it reads short, dense and full.
        cx, cy, cw, ch = cells[nm]
        yf = cy + int(ch * 0.50); yb0 = cy + int(ch * 0.125); yb1 = cy + int(ch * 0.52)
        hf = sh * 0.62; hb = 0.10
        for k in range(3):
            a = az0 + math.pi * k / 3
            side = np.array([math.cos(a), math.sin(a), 0.0])
            card(mb, P, T, side, sh / 3.0, hf, (cx, yf, cw, cy + ch - yf), rows=3 if lod == 0 else 1, cols=1)
        Pb = P + T * (hf - 0.012)
        nbud = 4 if lod == 0 else 2
        for k in range(nbud):
            a = az0 + math.pi * (k + 0.5) / nbud
            side = np.array([math.cos(a), math.sin(a), 0.0])
            card(mb, Pb, T, side, sh / 3.0 * 0.7, hb, (cx, yb0, cw, yb1 - yb0), rows=2 if lod == 0 else 1, cols=1)
        attach.append(poly_dist(P, st["_lp"])); attach.append(poly_dist(Pb, st["_lp"]))
        vis = float(p.get("_spike_vis", {}).get(nm, 1.0))
        first = cy + (1.0 - vis) * ch                       # first opaque row of the bud tip in the cell
        bud_len = hb * (1.0 - max(0.0, first - yb0) / (yb1 - yb0))
        L_ = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))])
        st["_budtop"] = 0.57 * L_[-1] + hf - 0.012 + bud_len
        st["_budlen"] = bud_len
        s_cut = min(1.0, (st["_budtop"] - 0.015) / L_[-1])
        st["_cut"] = s_cut
        cut = [q for q, l in zip(st["_lp"], L_[::1 if lod == 0 else 2]) if l < s_cut * L_[-1] - 1e-6]
        cut.append(sample_poly(pts, s_cut)[0])
        tube(mb, with_sink(np.array(cut), sink), 0.007 if lod == 0 else 0.009, 0.0006, 6 if lod == 0 else 3, mat=0, v_scale=3.0)
    return mb, attach

# --------------------------------------------------------------------------- checks

def slope_rooting(bases, sink, top_pts):
    """Every stem base (at z=-sink) must be under a 0/15/30 deg slope plane through the origin (8 directions),
    and the stem must come back above that plane (no floating, no buried plant)."""
    res = {}
    for deg in (0, 15, 30):
        tn = math.tan(math.radians(deg)); worst = 1e9; ok = True
        for k in range(8):
            a = 2 * math.pi * k / 8; d = np.array([math.cos(a), math.sin(a)])
            for b, top in zip(bases, top_pts):
                g = float(np.dot(b[:2], d) * tn)          # ground height at the stem base
                margin = g - (-sink)                       # how far the base sits under the ground
                worst = min(worst, margin)
                if margin <= 0.005 or top[2] <= float(np.dot(top[:2], d) * tn):
                    ok = False
        res[f"{deg}deg"] = {"ok": ok, "min_embed_m": round(worst, 4)}
    return res


def form_metrics(kind, skel, H):
    tips = np.array([c["pts"][-1] for c in skel]); bases = np.array([c["pts"][0] for c in skel])
    az = np.arctan2(tips[:, 1], tips[:, 0])
    sectors = len(set(((az + math.pi) / (2 * math.pi) * 8).astype(int) % 8))
    R = np.abs(np.mean(np.exp(1j * az)))     # 0 = all around, 1 = one-sided fan
    base_spread = float(np.max(np.linalg.norm(bases[:, None, :2] - bases[None, :, :2], axis=2)))
    allp = np.vstack([c["pts"] for c in skel])
    width = float(max(np.ptp(allp[:, 0]), np.ptp(allp[:, 1])))
    return {"stems": len(skel), "tip_sectors_of_8": sectors, "tip_direction_bias": round(float(R), 3),
            "base_patch_m": round(base_spread, 3), "width_m": round(width, 3), "height_m": round(float(allp[:, 2].max()), 3),
            "width_over_height": round(width / max(float(allp[:, 2].max()), 1e-6), 3)}


def coverage_metrics(arr):
    a = arr[..., 3] > 0.5
    if not a.any():
        return {"bbox_fill": 0, "lower40_fill": 0, "upper_fill": 0}
    ys, xs = np.where(a)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    box = a[y0:y1, x0:x1]
    hh = box.shape[0]
    return {"bbox_fill": round(float(box.mean()), 3), "upper_fill": round(float(box[:int(hh * 0.6)].mean()), 3),
            "lower40_fill": round(float(box[int(hh * 0.6):].mean()), 3)}

def _hull_area(pts):
    pts = sorted(set(map(tuple, np.round(pts, 4))))
    if len(pts) < 3:
        return 0.0
    def cr(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lo, up = [], []
    for q in pts:
        while len(lo) >= 2 and cr(lo[-2], lo[-1], q) <= 0: lo.pop()
        lo.append(q)
    for q in reversed(pts):
        while len(up) >= 2 and cr(up[-2], up[-1], q) <= 0: up.pop()
        up.append(q)
    h = np.array(lo[:-1] + up[:-1])
    return 0.5 * abs(float(np.dot(h[:, 0], np.roll(h[:, 1], -1)) - np.dot(h[:, 1], np.roll(h[:, 0], -1))))


def silhouette_samples(me, la, n=9):
    """v1.6: alpha-aware sample points of a mesh: (xyz, is_leaf). Leaf texels with alpha < 0.5 are dropped (see-through)."""
    uvl = me.uv_layers.active.data
    AH, AW = la.shape
    bb = [(i, j) for i in range(n + 1) for j in range(n + 1 - i)]
    B = np.array([[i / n, j / n, 1 - (i + j) / n] for i, j in bb])
    P, L = [], []
    for pl in me.polygons:
        vi = list(pl.vertices); li = list(pl.loop_indices)
        for t in range(1, len(vi) - 1):
            tri = np.array([me.vertices[vi[0]].co[:], me.vertices[vi[t]].co[:], me.vertices[vi[t + 1]].co[:]])
            xyz = B @ tri
            if pl.material_index == 1:
                uv = B @ np.array([uvl[li[0]].uv[:], uvl[li[t]].uv[:], uvl[li[t + 1]].uv[:]])
                px = np.clip((uv[:, 0] * AW).astype(int), 0, AW - 1); py = np.clip(((1 - uv[:, 1]) * AH).astype(int), 0, AH - 1)
                xyz = xyz[la[py, px]]
                P.append(xyz); L.append(np.ones(len(xyz), bool))
            elif pl.material_index == 0:
                P.append(xyz); L.append(np.zeros(len(xyz), bool))
    return np.vstack(P), np.concatenate(L)


def bare_base_m(P, L, H, cell=0.01):
    """Lowest height above which side-view cane pixels are mostly hidden by leaves (front x-z and side y-z views)."""
    out = {}
    for nm, ax in (("front", 0), ("side", 1)):
        keep = P[:, 2] >= 0
        q = P[keep]; l = L[keep]
        ix = np.floor((q[:, ax] - q[:, ax].min()) / cell).astype(int); iz = np.floor(q[:, 2] / cell).astype(int)
        nx, nz = ix.max() + 1, iz.max() + 1
        leaf = np.zeros((nz, nx), bool); bark = np.zeros((nz, nx), bool)
        leaf[iz[l], ix[l]] = True; bark[iz[~l], ix[~l]] = True
        bare = 0.0
        for z in range(min(nz, int(0.6 * H / cell))):
            b = bark[z].sum()
            vis = (bark[z] & ~leaf[z]).sum()
            if b and vis / b > 0.5:
                bare = (z + 1) * cell
            elif z * cell > bare + 0.06:
                break
        out[nm] = round(bare, 3)
    return out


def top_fill(P, cell=0.02):
    """Top-view outline: filled area / convex-hull area, lobe depth of the radial outline, and the empty share of the centre."""
    q = P[:, :2]
    ij = np.unique(np.floor(q / cell).astype(int), axis=0)
    occ = set(map(tuple, ij))
    # close 1-cell cracks (4 cm) so the metric reads the outline, not texel noise
    clo = set(occ)
    for (i, j) in list(occ):
        for di, dj in ((2, 0), (0, 2), (2, 2), (2, -2)):
            if (i + di, j + dj) in occ:
                clo.add((i + di // 2, j + dj // 2))
    ij2 = np.array(sorted(clo)); area = len(clo) * cell * cell
    ctr = ij2.mean(0)
    hull = _hull_area((ij2 + 0.5) * cell)
    rel = ij2 - ctr; az = np.arctan2(rel[:, 1], rel[:, 0]); rr = np.linalg.norm(rel, axis=1) * cell
    rb = np.zeros(72)
    for k, r in zip(((az + math.pi) / (2 * math.pi) * 72).astype(int) % 72, rr):
        rb[k] = max(rb[k], r)
    rs = (np.roll(rb, 1) + rb + np.roll(rb, -1)) / 3
    lobe = float((np.percentile(rs, 90) - np.percentile(rs, 10)) / max(np.percentile(rs, 90), 1e-6))
    Rm = float(np.percentile(rs, 50)) * 0.35
    cx = []
    for i in range(int(-Rm / cell), int(Rm / cell) + 1):
        for j in range(int(-Rm / cell), int(Rm / cell) + 1):
            if (i * cell) ** 2 + (j * cell) ** 2 <= Rm * Rm:
                cx.append((int(round(ctr[0])) + i, int(round(ctr[1])) + j) not in clo)
    return {"top_fill": round(area / max(hull, 1e-9), 3), "lobe_depth": round(lobe, 3), "centre_empty": round(float(np.mean(cx)) if cx else 0.0, 3)}

# --------------------------------------------------------------------------- run

IMP_DIRS = []   # v1.9: impostor scratch folders THIS process created (only these are ever removed)


def imp_tmp(prefix):
    """v1.9: per-export impostor scratch folder under %TEMP%/timberline_imp/ (own parent; never touches other folders)."""
    import tempfile
    base = Path(tempfile.gettempdir()) / "timberline_imp"
    base.mkdir(exist_ok=True)
    d = Path(tempfile.mkdtemp(prefix=prefix, dir=str(base)))
    IMP_DIRS.append(d)
    return d


def _drop_imp_dirs():
    import shutil
    while IMP_DIRS:
        d = IMP_DIRS.pop()
        if d.parent.name == "timberline_imp" and d.is_dir():
            shutil.rmtree(d, ignore_errors=True)


def _note_override(r, rep, warn_):
    """v1.11: record the texture override in the manifest (only when one was active)."""
    pk = r.get("packDir")
    mp = Path(pk) / "manifest.json" if pk else None
    r["texture_override"] = rep
    if mp and mp.is_file():
        m = json.loads(mp.read_text()); m["texture_override"] = rep; m.setdefault("warnings", []).extend(warn_)
        mp.write_text(json.dumps(m, indent=1))


def run(params, out, name=None, previews=True):
    """v1.9: wrapper - after a successful export, remove only the impostor scratch folder this run created."""
    p_ = json.loads(Path(params).read_text()) if isinstance(params, (str, Path)) else dict(params)
    warn_ = []
    restore, rep = TXO.install(p_, ET, load_img, load_tga, warn_)   # v1.11: no active override -> nothing patched
    try:
        r = _run(params, out, name, previews)
    finally:
        restore()
    if rep is not None and isinstance(r, dict) and r.get("packDir"):
        _note_override(r, rep, warn_)
    if isinstance(r, dict) and r.get("exportOk"):
        _drop_imp_dirs()
    return r


def _run(params, out, name=None, previews=True):
    t0 = time.time()
    p = json.loads(Path(params).read_text()) if isinstance(params, (str, Path)) else dict(params)
    kind = p.get("preset", "salmonberry")
    if kind not in PRESETS:
        r_ = PRESET_CATALOG.get(kind)
        if r_ is not None:
            return {"ok": False, "error": f"bush preset {kind} ({r_.get('rig')}) is coming soon - not built yet"}
        return {"ok": False, "error": f"unknown bush preset {kind}"}
    if PRESETS[kind].get("generator") == "r3":   # v1.16 (0.1.58): procedural R3 generator for cane-mound species without photo references (Himalayan blackberry, generic berry bush); arching canes via the preset's "arch"
        import types
        return SR3.run_r3(p, out, name, previews, types.SimpleNamespace(**globals()), PRESET_CATALOG[kind])
    if PRESET_CATALOG.get(kind, {}).get("rig") == "upright_woody_shrub":   # v1.8: R3 has its own generator; R1/R2 below unchanged
        import types
        return SR3.run_r3(p, out, name, previews, types.SimpleNamespace(**globals()), PRESET_CATALOG[kind])
    if PRESET_CATALOG.get(kind, {}).get("rig") in ("mat", "tussock"):   # v1.9: R6/R7 ground plants (own module)
        import types
        return GR.run_r67(p, out, name, previews, types.SimpleNamespace(**globals()), PRESET_CATALOG[kind])
    if PRESET_CATALOG.get(kind, {}).get("rig") == "broadleaf_rosette" and "head_shape" in PRESETS[kind]:   # v1.15: rosette flower species with a head shape (spire_heads 1.1); balsamroot has none -> R4 unchanged
        import types
        return SH.run_spire(p, out, name, previews, types.SimpleNamespace(**globals()), PRESET_CATALOG[kind])
    if PRESET_CATALOG.get(kind, {}).get("rig") in ("broadleaf_rosette", "fern_fountain"):   # v1.10: R4/R5 (own module)
        import types
        return RR.run_r45(p, out, name, previews, types.SimpleNamespace(**globals()), PRESET_CATALOG[kind])
    if PRESET_CATALOG.get(kind, {}).get("rig") == "spire_clump" and "head_shape" in PRESETS[kind]:   # v1.14: head-shape spire species (own module)
        import types
        return SH.run_spire(p, out, name, previews, types.SimpleNamespace(**globals()), PRESET_CATALOG[kind])
    q = dict(PRESETS[kind]); q.update({k: v for k, v in p.items() if v is not None}); p = q
    p["height_m"] = float(np.clip(p["height_m"], 0.5, 3.0)); p["spread_m"] = float(np.clip(p["spread_m"], 0.05, 1.2))
    p["density"] = float(np.clip(p["density"], 0.4, 2.0)); p["leaf_droop"] = float(np.clip(p["leaf_droop"], 0.0, 1.0))
    seed = int(p.get("seed", 1)); rng = np.random.default_rng(seed)
    pid = name or p.get("name") or f"{kind}_s{seed}"
    pack = Path(out) / pid; pack.mkdir(parents=True, exist_ok=True)
    warnings = []
    clear_scene()
    refs = {}
    for k, f in REF_FILES.items():
        fp = Path(p.get("refs_dir") or REFS_DIR) / f
        if (kind == "fireweed") == (k == "fireweed"):
            if not fp.is_file():
                return {"ok": False, "error": f"reference missing: {fp}"}
            refs[k] = load_img(fp)
    crng = np.random.default_rng(seed * 7 + 1)
    ov = p.get("card_source")
    ov_img = load_img(ov) if ov and os.path.isfile(ov) else None
    if ov and ov_img is None:
        warnings.append(f"card_source not found, used references: {ov}")
    if kind == "salmonberry":
        atlas, cells, bark_col, cstats = BC.salmonberry_atlas(refs, crng, p.get("berry", "gold"), "flowers" if p.get("season") == "flowers" else "berries", ov_img)
        skel = salmonberry_skeleton(p, rng)
    else:
        atlas, cells, bark_col, cstats = BC.fireweed_atlas(refs, crng, bool(p.get("pods") or p.get("season") == "mid"), float(p.get("flower_shift", 0.0)), ov_img)
        skel = fireweed_skeleton(p, rng)
        p["_spike_vis"] = {}
        for cn in ("spikeA", "spikeB"):   # v1.5: how far up each spike cell the bud tip reaches (centre columns)
            x_, y_, w_, h_ = cells[cn]
            col = atlas[y_:y_ + h_, x_ + int(w_ * 0.4):x_ + int(w_ * 0.6), 3].max(axis=1) > 0.5
            first = int(np.argmax(col)) if col.any() else 0
            p["_spike_vis"][cn] = round(1.0 - first / h_, 4)
    if float(p.get("flower_shift", 0) or 0) > 0:
        warnings.append(f"flower_shift {p['flower_shift']}: PREVIEW-ONLY colour shift (Export always uses 0)")
    # ----- textures
    rgb = BC.bleed(atlas[..., :3], atlas[..., 3]); alpha = (atlas[..., 3] > 0.5).astype(np.float32)
    lum = rgb @ np.array([0.299, 0.587, 0.114])
    leaf = {"alb": np.dstack([np.clip(rgb, 0.02, 1), alpha]), "nrm": np.dstack([ET.height_to_normal(lum, 1.5), np.ones_like(lum)]),
            "mga": np.dstack([np.zeros_like(lum), ET.gloss_from_rough(np.full_like(lum, 0.75)), np.clip(0.75 + 0.25 * lum, 0, 1)])}
    brgb, bh = BC.bark_strip(np.asarray(bark_col, np.float32), np.random.default_rng(seed + 99), 128, prickles=(kind == "salmonberry"))
    bark = {"alb": np.dstack([brgb, np.ones_like(bh)]), "nrm": np.dstack([ET.height_to_normal(bh, 3.0), np.ones_like(bh)]),
            "mga": np.dstack([np.zeros_like(bh), ET.gloss_from_rough(np.full_like(bh, 0.85)), np.clip(0.7 + 0.3 * bh, 0, 1)])}
    leaf_paths = ET.write_set(pack, pid, "leaf", leaf); bark_paths = ET.write_set(pack, pid, "bark", bark)   # uncompressed TGA, same as tree packs
    m_bark = ET.make_mat(f"{pid}_bark|PN", bark_paths); m_leaf = ET.make_mat(f"{pid}_leaf|TN", leaf_paths, alpha=True)
    # ----- geometry
    H = p["height_m"]
    bases = [c["pts"][0] for c in skel]
    rmax = max(float(np.linalg.norm(b[:2])) for b in bases)
    sink = float(p.get("sink_m") or max(0.08, rmax * math.tan(math.radians(30)) + 0.05))
    p["sink_m"] = round(sink, 4)
    builder = build_salmonberry if kind == "salmonberry" else build_fireweed
    lods, obs, attach_lod = {}, {}, {}
    # fill toward the LOD0 budget: small clumps (few canes/stems) get more cards, never more stems
    lo_b0 = p["lod0_budget"][0]
    if kind == "salmonberry":     # v1.5: fill a bushy clump toward ~2,700 tris (still capped at the 3,000 top)
        lo_b0 = int(p["lod0_budget"][0] + 0.6 * (p["lod0_budget"][1] - p["lod0_budget"][0]))
    if kind == "salmonberry":   # v1.5: nudge cane reach so the clump lands near 1.35 x as wide as tall
        for _ in range(3):
            p["_fill"] = 1.0
            _o = builder(p, skel, cells, np.random.default_rng(seed * 31 + 5), 0, sink)[0]
            vv = np.array(_o.v); wh_ = float(max(np.ptp(vv[:, 0]), np.ptp(vv[:, 1]))) / max(float(vv[:, 2].max()), 1e-6)
            if 1.24 <= wh_ <= 1.40:
                break
            k_ = 1.0 + (1.31 / wh_ - 1.0) * 1.3   # v1.7: aim 1.31 (taller crown, outer canes stay short)
            for c in skel:
                if c["inner"]:
                    continue   # v1.7: inner canes stay upright (they set the height; stretching them only adds length)
                c["pts"][:, :2] = c["pts"][0, :2] + (c["pts"][:, :2] - c["pts"][0, :2]) * k_
    p["_fill"] = 0.0
    _mb, _ = builder(p, skel, cells, np.random.default_rng(seed * 31 + 5), 0, sink)
    _base_t = sum(max(len(fc) - 2, 1) for fc in _mb.f)     # tris that do not scale with fill (stems, tip sprays)
    p["_fill"] = 1.0
    for _ in range(12):
        mb, _a = builder(p, skel, cells, np.random.default_rng(seed * 31 + 5), 0, sink)
        t = sum(max(len(fc) - 2, 1) for fc in mb.f)
        hi_b0 = p["lod0_budget"][1]
        if t > hi_b0:              # v1.3: many-cane clumps scale leaves down so LOD0 stays inside the budget
            p["_fill"] = max(0.2, p["_fill"] * (hi_b0 * 0.94 - _base_t) / max(t - _base_t, 1))
            continue
        if t >= lo_b0 or p["_fill"] >= 2.6:
            break
        p["_fill"] = min(2.6, p["_fill"] * (lo_b0 * 1.04 / max(t, 1)))
    log(f"fill {p['_fill']:.3f} base_t {_base_t} t {t}")
    if kind == "fireweed":   # v1.3: size LOD1 leaf bands so LOD1 lands near 1/4 of LOD0
        mb0, _ = builder(p, skel, cells, np.random.default_rng(seed * 31 + 5), 0, sink)
        t0_ = sum(max(len(fc) - 2, 1) for fc in mb0.f)
        p["_l1"] = 1.0
        for _ in range(5):
            mb1, _ = builder(p, skel, cells, np.random.default_rng(seed * 31 + 5), 1, sink)
            r_ = sum(max(len(fc) - 2, 1) for fc in mb1.f) / max(t0_, 1)
            if 0.22 <= r_ <= 0.29:
                break
            p["_l1"] = float(np.clip(p["_l1"] * (1 + (0.25 / r_ - 1) * 1.6), 0.5, 6.0))
    isect, bare = {}, {}
    for lod in (0, 1):
        mb, attach = builder(p, skel, cells, np.random.default_rng(seed * 31 + 5), lod, sink)
        attach_lod[lod] = attach
        nc, hb_, ha_, msh = snap_cards(mb)
        isect[f"lod{lod}"] = {"cards": nc, "hit_before_snap": hb_, "hit": ha_, "max_snap_mm": round(msh * 1000, 2)}
        bt_, at_ = bare_twig_m(mb, 0.05); br_, bat_ = bare_run_m(mb); bg_, _ = bare_twig_m(mb, 0.0)
        bare[f"lod{lod}"] = {"clear_cm": round(bt_ * 100, 1), "at": [round(float(x), 3) for x in at_] if at_ else None,
                             "run_cm": round(br_ * 100, 1), "clear_incl_ground_cm": round(bg_ * 100, 1), "twig_cards_added": int(getattr(mb, "_twig_cards", 0)), "run_at": [round(float(x), 3) for x in bat_] if bat_ is not None else None}
        log(f"lod{lod} isect {isect[f'lod{lod}']} bare {bare[f'lod{lod}']}")
        ob = mb.to_object(f"{pid}_lod{lod}", [m_bark, m_leaf]); obs[lod] = ob
    b0min, b0max = ET.bounds(obs[0])
    # ----- impostor + LOD2 (3 crossed quads = 6 tris)
    cam = ET.setup_render(int(p.get("samples", 24)))
    obs[1].hide_render = True
    res = 256; wv = res // 3
    zc = (b0min[2] + b0max[2]) / 2
    cxy = ((b0min[0] + b0max[0]) / 2, (b0min[1] + b0max[1]) / 2)
    span = float(max(b0max[0] - b0min[0], b0max[1] - b0min[1]))
    scale = max((b0max[2] - b0min[2]) * 1.02, span * 1.04 * res / wv)
    imp = np.zeros((res, res, 4), np.float32); views = []
    import tempfile
    _vdir = pack / "previews" if previews else imp_tmp("bush_imp_")   # v1.8: --no-previews writes no PNG into the pack (same renders -> same TGA/FBX)
    for k, az in enumerate((0, 60, 120)):
        _vdir.mkdir(exist_ok=True)
        arr = ET.render_view(cam, _vdir / f"impostor_view_{k}.png", wv, res, az, zc, ortho_scale=scale, cxy=cxy)
        imp[:, k * wv:(k + 1) * wv] = arr; views.append(arr)
    am = imp[..., 3] > 0.5
    meanc = imp[..., :3][am].mean(0) if am.any() else np.array([0.2, 0.3, 0.15])
    irgb = np.where(am[..., None], imp[..., :3], meanc)
    impt = {"alb": np.dstack([np.maximum(irgb, 0.03), am.astype(np.float32)]),
            "nrm": np.dstack([np.full((res, res), 0.5), np.full((res, res), 0.5), np.ones((res, res)), np.ones((res, res))]),
            "mga": np.dstack([np.zeros((res, res)), np.full((res, res), float(ET.gloss_from_rough(np.array(0.8)))), np.ones((res, res))])}
    imp_paths = ET.write_set(pack, pid, "impostor", impt)
    m_imp = ET.make_mat(f"{pid}_impostor|TN", imp_paths, alpha=True)
    mb2 = ET.MB(); wq = scale * wv / res; zlo, zhi = -sink, float(b0max[2]); cam_bot = zc - scale / 2
    for k, az in enumerate((0, 60, 120)):
        a = math.radians(az); ax = np.array([math.cos(a), math.sin(a), 0])
        v0, v1 = (zlo - cam_bot) / scale, (zhi - cam_bot) / scale
        u0, u1 = k / 3, (k + 1) / 3 * (wv * 3 / res)
        u0 = k * wv / res; u1 = (k + 1) * wv / res
        c = np.array([cxy[0], cxy[1], 0])
        q = [c + ax * (-wq / 2) + [0, 0, zlo], c + ax * (wq / 2) + [0, 0, zlo], c + ax * (wq / 2) + [0, 0, zhi], c + ax * (-wq / 2) + [0, 0, zhi]]
        ids = [mb2.add_v(v) for v in q]
        nrm_ = tuple(nrm(np.cross(ax, [0, 0, 1]) * 0.5 + [0, 0, 0.8]))
        mb2.face(ids, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)], mat=0, smooth=False, lnorm=nrm_)
    obs[2] = mb2.to_object(f"{pid}_lod2", [m_imp])
    # ----- FBX + stats
    fbx = {}
    for lod in (0, 1, 2):
        fp = pack / f"{pid}_lod{lod}.fbx"
        ET.export_fbx(obs[lod], fp); fbx[f"lod{lod}"] = fp.name
        ntri, nv, mbytes = ET.mesh_stats(obs[lod]); mn, mx = ET.bounds(obs[lod])
        lods[f"lod{lod}"] = {"tris": ntri, "verts": nv, "z_min": round(float(mn[2]), 4), "z_max": round(float(mx[2]), 4),
                             "fbx_bytes": fp.stat().st_size, "mesh_bytes_est": mbytes}
    tris = {k: v["tris"] for k, v in lods.items()}
    # ----- previews (front / three-quarter / top) + form metrics
    prev = {}
    if previews:
        obs[2].hide_render = True; obs[1].hide_render = True; obs[0].hide_render = False
        pd = pack / "previews"; pd.mkdir(exist_ok=True)
        dist = max(H, span) * 1.9
        for nm_, az, el in (("front", 0, 4), ("three_quarter", 45, 22), ("top", 0, 89)):
            arr = ET.render_view(cam, pd / f"{nm_}.png", 640, 640, az, zc if nm_ != "top" else 0.0, persp_dist=dist, elev_deg=el, transparent=False)
            prev[nm_] = f"previews/{nm_}.png"
        if p.get("slope_previews"):   # verification only: LOD0 on a 15 / 30 deg ground plane (plane is never exported)
            gm = bpy.data.materials.new("ground_preview"); gm.diffuse_color = (0.35, 0.3, 0.22, 1)
            ET._set_use_nodes(gm); gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.32, 0.27, 0.2, 1)
            for deg in (15, 30):
                bpy.ops.mesh.primitive_plane_add(size=max(H, span) * 3)
                g = bpy.context.active_object; g.data.materials.append(gm); g.rotation_euler = (0, math.radians(deg), 0)
                arr = ET.render_view(cam, pd / f"slope{deg}_side.png", 640, 640, 0, zc, persp_dist=dist, elev_deg=6, transparent=False)
                prev[f"slope{deg}"] = f"previews/slope{deg}_side.png"
                bpy.data.objects.remove(g, do_unlink=True)
        cov = coverage_metrics(views[0])
    else:
        cov = coverage_metrics(views[0])
    form = form_metrics(kind, skel, H); form.update({"front_" + k: v for k, v in cov.items()})
    slope = slope_rooting([c["pts"][0] for c in skel], sink, [c["pts"][int(np.argmax(c["pts"][:, 2]))] for c in skel])
    # ----- checks
    checks = []
    def add(i, label, ok, detail, warn=False):
        checks.append({"id": i, "label": label, "pass": bool(ok), "warn": bool(warn and ok), "detail": detail})
    lo_b, hi_b = p["lod0_budget"]
    add("lod0", "LOD0 tris", tris["lod0"] <= hi_b * 1.1, f"{tris['lod0']} (target {lo_b}-{hi_b})", warn=not (lo_b * 0.7 <= tris["lod0"] <= hi_b))
    r1 = tris["lod1"] / max(tris["lod0"], 1)
    add("lod1", "LOD1 ~1/4", 0.12 <= r1 <= 0.40, f"{tris['lod1']} = {r1:.2f} x LOD0", warn=not (0.18 <= r1 <= 0.32))
    add("lod2", "LOD2 6-tri sprite", tris["lod2"] == 6, f"{tris['lod2']} tris")
    tex = {}
    for setn, paths in (("leaf", leaf_paths), ("bark", bark_paths), ("impostor", imp_paths)):
        tex[setn] = {k: {"file": Path(v).name, "bytes": Path(v).stat().st_size} for k, v in paths.items()}
    ah, aw = atlas.shape[:2]
    bc3 = BC.bc3_bytes(aw, ah)
    add("atlas", "Leaf atlas", aw <= 512 and ah <= 512,
        f"leaf atlas {aw}x{ah}, uncompressed TGA {tex['leaf']['alb']['bytes']} B; impostor {res}x{res} {tex['impostor']['alb']['bytes']} B")
    # TF3 Model Editor: the LOD2 (Atlas LOD / far sprite) mesh it ingests must be < 262,144 B
    lod2_bytes = (pack / fbx["lod2"]).stat().st_size
    add("lod2file", "LOD2 mesh file < 262,144 B", lod2_bytes < LOD2_FILE_LIMIT, f"{fbx['lod2']} {lod2_bytes} B (Model Editor Atlas-LOD limit)")
    add("mesh", "Mesh <= 256 KB", all(v["mesh_bytes_est"] <= MESH_LIMIT for v in lods.values()), ", ".join(f"{k} {v['mesh_bytes_est']} B" for k, v in lods.items()))
    add("slope", "Rooted 0/15/30 deg", all(v["ok"] for v in slope.values()), "; ".join(f"{k}: embed {v['min_embed_m']} m" for k, v in slope.items()))
    if kind == "salmonberry":   # v1.3: cane droop (tip below peak) and curved tips clear of a 30 deg slope
        dr = []
        for c in skel:
            z = c["pts"][:, 2]; hgt = float(z.max() - z[0])
            L = float(np.sum(np.linalg.norm(np.diff(c["pts"], axis=0), axis=1)))
            dr.append({"inner": bool(c["inner"]), "len_m": round(L, 3), "height_m": round(hgt, 3),
                       "peak_at": round(int(np.argmax(z)) / (len(z) - 1), 2), "tip_drop_frac": round(float(z.max() - z[-1]) / max(hgt, 1e-6), 3)})
        form["canes"] = dr
        outer = [d for d in dr if not d["inner"]]
        add("droop", "Cane tips droop below peak", all(0.03 <= d["tip_drop_frac"] <= 0.20 for d in outer) and all(d["tip_drop_frac"] < 0.12 for d in dr if d["inner"]),
            "outer drop " + ", ".join(f"{d['tip_drop_frac']:.2f}@{d['len_m']:.2f}m" for d in sorted(outer, key=lambda d: d["len_m"])) +
            "; inner " + ", ".join(f"{d['tip_drop_frac']:.2f}@{d['len_m']:.2f}m" for d in dr if d["inner"]))
        tc = 1e9
        for k in range(8):
            a = 2 * math.pi * k / 8; dv = np.array([math.cos(a), math.sin(a)])
            for c in skel:
                tp = c["pts"][-1]; tc = min(tc, float(tp[2] - np.dot(tp[:2], dv) * math.tan(math.radians(30))))
        form["tip_clear_30deg_m"] = round(tc, 3)
        add("tipslope", "Cane tips above 30 deg ground", tc > 0.05, f"min tip clearance {tc:.3f} m over 8 slope directions")
    add("sink", "Sink on every LOD", all(abs(v["z_min"] + sink) < 0.02 for v in lods.values()), f"sink {sink:.3f} m; z_min " + ", ".join(f"{v['z_min']}" for v in lods.values()))
    gaps = {f"lod{k}": round(max(v) * 100, 2) if v else 0.0 for k, v in attach_lod.items()}
    gaps_over = {f"lod{k}": int(sum(1 for g in v if g > 0.02)) for k, v in attach_lod.items()}
    add("attached", "Every leaf attached (every LOD, <= 2 cm)", all(g <= 2.0 for g in gaps.values()),
        "worst card-to-stem gap " + ", ".join(f"{k} {g:.2f} cm ({len(attach_lod[int(k[3])])} cards, {gaps_over[k]} > 2 cm)" for k, g in gaps.items()) + "; LOD2 is a sprite (no cards)")
    add("intersect", "Every leaf card intersects the bark mesh (LOD0/LOD1)", all(v["hit"] == v["cards"] for v in isect.values()),
        ", ".join(f"{k}: {v['hit']}/{v['cards']} cards (max snap {v['max_snap_mm']} mm)" for k, v in isect.items()))
    # v1.4: no leaf card may face the ground (geometric face normal of every leaf-material face, LOD0 + LOD1)
    down = {}
    for k in (0, 1):
        me = obs[k].data; nz = [pl.normal[2] for pl in me.polygons if pl.material_index == 1]
        down[f"lod{k}"] = {"min_nz": round(min(nz), 3) if nz else 1.0, "down_faces": int(sum(1 for z in nz if z < -0.2))}
    add("facing", "No leaf card faces down", all(v["down_faces"] == 0 for v in down.values()),
        ", ".join(f"{k}: {v['down_faces']} leaf faces with normal z < -0.2 (min z {v['min_nz']})" for k, v in down.items()))
    add("mats", "Materials |PN / |TN", True, f"{m_bark.name}, {m_leaf.name}, {m_imp.name}")
    # read the written leaf TGA back (viewer orientation) and test that every card cell is upright:
    # spikes: bud tips (thin) at the top, wide flower band lower; sprays: stem end on the bottom edge
    la = load_tga(leaf_paths["alb"])[..., 3] > 127
    vf = []
    for cn, (x, y, w, h) in cells.items():
        cc = la[y:y + h, x:x + w]
        top, bot = cc[: h // 5].mean(), cc[-h // 5:].mean()
        if cn.startswith("spike"):
            mid = cc[int(h * 0.45):int(h * 0.75)].mean(); vf.append((cn, bool(top < mid * 0.6), f"top {top:.2f} < flowers {mid:.2f}"))
        elif cn.startswith("tip") or cn == "band":
            stem = cc[-max(4, h // 8):, int(w * 0.3):int(w * 0.7)].mean(); vf.append((cn, bool(stem > 0.02 and bot >= top * 0.8), f"base row {stem:.2f}, bottom {bot:.2f} / top {top:.2f}"))
    add("vflip", "No flipped textures", all(v[1] for v in vf), "; ".join(f"{a}: {c}" for a, _, c in vf) + " (leaf TGA read back; v = 1 - y/H)")
    if kind == "salmonberry":
        # v1.5: one bushy mound, width 1.2-1.5 x height, loose (not a smooth dome), canes all round
        mw = float(max(b0max[0] - b0min[0], b0max[1] - b0min[1])); mh = float(b0max[2]); wh = mw / max(mh, 1e-6)
        form.update({"mesh_width_m": round(mw, 3), "mesh_height_m": round(mh, 3), "mesh_w_over_h": round(wh, 3)})
        add("wh", "Width 1.2-1.5 x height", 1.2 <= wh <= 1.5, f"width {mw:.2f} m, height {mh:.2f} m, ratio {wh:.2f}")
        smooth = form["front_bbox_fill"] > 0.80
        lc = np.array([pl.center[:] for pl in obs[0].data.polygons if pl.material_index == 1])
        laz = np.arctan2(lc[:, 1] - (b0min[1] + b0max[1]) / 2, lc[:, 0] - (b0min[0] + b0max[0]) / 2)
        sec = np.bincount((((laz + math.pi) / (2 * math.pi) * 8).astype(int) % 8), minlength=8)
        lsec = int((sec >= 0.04 * len(lc)).sum()); form["leaf_sectors_of_8"] = lsec
        add("shape", "One loose mound, not a smooth dome", (not smooth) and lsec >= 7 and form["tip_sectors_of_8"] >= 4 and form["tip_direction_bias"] < 0.35,
            f"canes {form['stems']}, leaves in {lsec}/8 sectors, cane tips in {form['tip_sectors_of_8']}/8 sectors, bias {form['tip_direction_bias']}, base patch {form['base_patch_m']} m, "
            f"front fill {form['front_bbox_fill']} (upper 60 %: {form['front_upper_fill']}, lower 40 %: {form['front_lower40_fill']})")
        # v1.5: leaf coverage starts ~20 cm up and runs to the top (replaces the bare-lower rule)
        me = obs[0].data
        lz = np.array([pl.center[2] for pl in me.polygons if pl.material_index == 1])
        lo_z = float(np.percentile(lz, 1)); bands = np.linspace(0.20, mh * 0.85, 8)
        cnt = [int(((lz >= a) & (lz < b)).sum()) for a, b in zip(bands[:-1], bands[1:])]
        form.update({"leaf_z_p1_m": round(lo_z, 3), "leaf_band_counts": cnt})
        add("cover", "Leaves from ~20 cm to the top", 0.10 <= lo_z <= 0.35 and min(cnt) >= max(4, 0.02 * len(lz)),
            f"lowest leaves (1st pct) {lo_z:.2f} m; leaf faces per height band 0.20-{mh * 0.85:.2f} m: {cnt}")
        # v1.6: side-silhouette bare base and top-view outline fill (alpha-aware: see-through texels do not count)
        Ps, Ls = silhouette_samples(obs[0].data, la)
        bb_ = bare_base_m(Ps, Ls, mh); tf_ = top_fill(Ps)
        form.update({"bare_base_m": bb_, **tf_})
        add("barebase", "Bare cane base ~15-20 cm (side silhouette)", max(bb_.values()) <= 0.22,
            f"visible bare base front {bb_['front'] * 100:.0f} cm, side {bb_['side'] * 100:.0f} cm (lowest height where leaves hide most cane pixels)")
        add("topfill", "Top view one rounded mass", tf_["top_fill"] >= 0.72 and tf_["lobe_depth"] <= 0.25 and tf_["centre_empty"] <= 0.10,
            f"outline fill {tf_['top_fill']:.2f} of convex hull (>= 0.72), lobe depth {tf_['lobe_depth']:.2f} (<= 0.25), centre empty {tf_['centre_empty']:.2f} (<= 0.10)")
        add("twigs", "No bare twig > 8 cm clear of leaves", bare["lod0"]["clear_cm"] <= 8.0,
            f"LOD0 worst twig-to-leaf distance {bare['lod0']['clear_cm']} cm above 5 cm ({bare['lod0']['twig_cards_added']} twig cards added); "
            f"longest cane {max(d['len_m'] for d in dr):.2f} m")
        add("accents", "Berries / flowers on cards", cstats.get("sprites", 0) > 0, f"{p['season']} ({p.get('berry')}) sprites {cstats.get('sprites')}, placed {cstats.get('accents')}")
    else:
        bt = []
        for st in skel:   # v1.5: stem must end inside the top bud, not poke past the spike
            L_ = float(np.sum(np.linalg.norm(np.diff(st["pts"], axis=0), axis=1)))
            bt.append(round((st["_budtop"] - st["_cut"] * L_) * 100, 1))
        add("budtip", "Stem ends in the bud tip", all(0.5 <= x <= 5.0 for x in bt), "bud tip above stem end (cm): " + ", ".join(str(x) for x in bt))
        bl = [round(st["_budlen"] * 100, 1) for st in skel]; form["bud_len_cm"] = bl
        add("budlen", "Bud section 8-10 cm", all(8.0 <= x <= 10.0 for x in bl), "visible bud section above the flowers (cm): " + ", ".join(str(x) for x in bl))
        hh_ = sorted((c["h"] for c in skel), reverse=True); stg = 1.0 - hh_[-1] / hh_[0]
        form["stem_stagger"] = round(stg, 3)
        add("stagger", "Stem heights staggered ~20-30 %", len(hh_) < 2 or 0.18 <= stg <= 0.32,
            f"shortest stem {hh_[-1]:.2f} m = {100 * (1 - stg):.0f} % of tallest {hh_[0]:.2f} m (stagger {100 * stg:.0f} %)")
        add("shape", "Clump 3-7 stems, 1-2 m", 3 <= form["stems"] <= 7 and 0.95 <= form["height_m"] <= 2.05, f"stems {form['stems']}, heights " + ", ".join(f"{c['h']:.2f}" for c in skel))
    halo = sum(list(d.values())[0]["halo_fixed_px"] for d in cstats["cleanup"])
    keep = sum(list(d.values())[0]["core_redmag_px_untouched"] for d in cstats["cleanup"])
    add("cleanup", "Fringe-only halo strip", True, f"halo texels fixed {halo}; red/magenta subject texels untouched {keep}")
    ok = all(c["pass"] for c in checks)
    manifest = {"ok": ok, "exporter": EXPORTER, "cards": BC.VERSION, "kind": "bush", "preset": kind, "name": pid, "seed": seed,
                "height_m": round(float(b0max[2]), 3), "crown_width_m": round(span, 3), "sink_m": round(sink, 4), "sink_auto": not p.get("sink_m_user"),
                "flare_radius_m": round(rmax, 3), "tris": tris, "lods": lods, "leaf_gap_cm": gaps, "leaf_gap_over_2cm": gaps_over, "leaf_facing": down, "card_intersect": isect, "bare_twig": bare, "fbx": fbx, "textures": tex,
                "materials": {"bark": m_bark.name, "leaf": m_leaf.name, "impostor": m_imp.name},
                "atlas": {"w": aw, "h": ah, "bc3_bytes": bc3, "cells": cells}, "lod2_file": {"file": fbx["lod2"], "bytes": lod2_bytes, "limit": LOD2_FILE_LIMIT}, "form": form, "slope": slope,
                "bush_checks": checks, "cleanup": cstats, "previews": prev, "params": p, "warnings": warnings,
                "elapsed_s": round(time.time() - t0, 1)}
    (pack / "manifest.json").write_text(json.dumps(manifest, indent=1, default=str))
    return {"ok": ok, "exportOk": True, "packDir": str(pack), "name": pid, "tris": tris, "checks": checks, "warnings": warnings}


if __name__ == "__main__":
    import argparse
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--params", required=True); ap.add_argument("--out", required=True); ap.add_argument("--name")
    ap.add_argument("--no-previews", dest="previews", action="store_false")
    ap.add_argument("--presets", action="store_true")
    a = ap.parse_args(argv)
    try:
        r = run(a.params, a.out, a.name, a.previews)
    except Exception as e:
        r = {"ok": False, "exportOk": False, "error": str(e), "trace": traceback.format_exc()}
    print(MARK + json.dumps(r, separators=(",", ":"), default=str), flush=True)
    if r.get("error"):
        print("export_bush FAILED: " + r["error"] + "\n" + r.get("trace", ""), file=sys.stderr, flush=True)
        sys.exit(1)
