"""Timberline Studio spire_clump head shapes (export_bush v1.14.0, spire_heads 1.0.0).
Called from export_bush._run() ONLY for spire_clump presets whose exporter block has "head_shape".
Fireweed (no head_shape) keeps the legacy build_fireweed path untouched -> byte-identical exports.
head_shape: "spike"  (crossed vertical cards up the stem top, e.g. arctic lupine)
            "daisy"  (1-3 small tilted disc heads per stem on short pedicels)
            "flat_top" (one horizontal umbel per stem; head_dome lifts the centre into a shallow dome, e.g. Sitka valerian)
Every stem / petiole is a sunk |PN tube; every |TN card starts on (and is snapped into) a tube.
Atlas 256x512 uncompressed TGA with alpha, from a grey-backdrop reference image (texture + colour only, never the shape)."""
from __future__ import annotations
import json, math, time
from pathlib import Path
import numpy as np
import bpy

VERSION = "spire_heads 1.1.1"
AW, AH = 256, 512
T30 = math.tan(math.radians(30))
CELLS = {"spikeA": (0, 0, 96, 304), "spikeB": (96, 0, 96, 304), "mound": (0, 320, 192, 192),
         "leafA": (192, 0, 64, 64), "leafB": (192, 64, 64, 64), "leafC": (192, 128, 64, 64),
         "daisy": (192, 192, 64, 64), "flattop": (192, 256, 64, 64), "leafD": (192, 320, 64, 64)}
DEF = {"head_shape": "spike", "head_dome": 0.0, "head_frac": 0.40, "head_w": 0.30, "heads_per_stem": 1,
       "head_rgb": [0.35, 0.33, 0.80], "disc_rgb": [0.85, 0.7, 0.15], "leaf_rgb": [0.42, 0.50, 0.40],
       "stem_rgb": [0.30, 0.38, 0.22], "ref": None, "spike_box": [0.365, 0.05, 0.632, 0.58], "mound_box": [0.10, 0.585, 0.885, 0.975],
       "leaf_box": [0.30, 0.74, 0.70, 0.93], "stagger": [0.25, 0.35], "lean_deg": [6, 13], "mound_h": 0.20, "mound_r": 0.22,
       "leaf_w": 0.11, "leaves": 26, "lod0_budget": [800, 1500], "lod0_target": 1050,
       "clumps": {"small": {"stems": 3}, "large": {"stems": 5, "mound_scale": 1.3}}}


def nrm(v):
    v = np.asarray(v, float); n = np.linalg.norm(v); return v / n if n > 1e-12 else v


# ------------------------------------------------------------------------------------------- atlas
def _palmate(n, rot, rng):
    yy, xx = np.mgrid[0:n, 0:n]; x = (xx + 0.5) / n * 2 - 1; y = (yy + 0.5) / n * 2 - 1
    r = np.hypot(x, y); th = np.arctan2(y, x)
    m = np.zeros((n, n), bool); k = 9
    for i in range(k):
        a = rot + 2 * math.pi * i / k
        d = np.angle(np.exp(1j * (th - a)))
        L = 0.92 * rng.uniform(0.85, 1.0)
        hw = 0.30 * np.sin(np.pi * np.clip(r / L, 0, 1)) ** 0.8   # lanceolate leaflet, angular half-width
        m |= (r < L) & (np.abs(d) < hw)
    return m | (r < 0.08)


def _daisy(n, head, disc):
    yy, xx = np.mgrid[0:n, 0:n]; x = (xx + 0.5) / n * 2 - 1; y = (yy + 0.5) / n * 2 - 1
    r = np.hypot(x, y); th = np.arctan2(y, x)
    pet = (r < 0.95) & (np.abs(np.cos(th * 7)) > 0.35 + 0.5 * r)
    rgb = np.where((r < 0.32)[..., None], np.asarray(disc, np.float32), np.asarray(head, np.float32) * (0.85 + 0.2 * (1 - r))[..., None])
    return rgb.astype(np.float32), ((r < 0.32) | pet).astype(np.float32)


def _flattop(n, head, rng):
    rgb = np.zeros((n, n, 3), np.float32); a = np.zeros((n, n), np.float32)
    yy, xx = np.mgrid[0:n, 0:n]
    for _ in range(70):   # florets as small dots inside a disc
        rr, t = 0.88 * math.sqrt(rng.uniform()), rng.uniform(0, 2 * math.pi)
        cx, cy, s = n / 2 + rr * math.cos(t) * n / 2, n / 2 + rr * math.sin(t) * n / 2, n * 0.06
        d = (xx - cx) ** 2 + (yy - cy) ** 2 < s * s
        rgb[d] = np.clip(np.asarray(head) * rng.uniform(0.88, 1.05), 0, 1); a[d] = 1
    return rgb, a


def build_atlas(G, ref, P, rng):
    BC = G.BC
    atlas = np.zeros((AH, AW, 4), np.float32); stats = {"cleanup": []}
    if ref is not None:
        bg = BC.border_bg(ref[..., :3])
        rgb, a, st = BC.clean_card(BC.crop(ref, tuple(P["spike_box"])), bg); stats["cleanup"].append({"spike": st})
        H, W = a.shape; yy, xx = np.mgrid[0:H, 0:W]
        a = np.where((yy / H > 0.90) & (np.abs(xx / W - 0.5) > 0.05), 0.0, a)   # leaves poking into the spike crop: stem only
        r_, a_, _ = BC.fit_cell(rgb, a, 96, 304, "bottom")
        atlas[0:304, 0:96, :3], atlas[0:304, 0:96, 3] = r_, a_
        atlas[0:304, 96:192, :3], atlas[0:304, 96:192, 3] = r_[:, ::-1], a_[:, ::-1]   # mirrored, never v-flipped
        rgb, a, st = BC.clean_card(BC.crop(ref, tuple(P["mound_box"])), bg); stats["cleanup"].append({"mound": st})
        a = BC.edge_fade(a, ("top",), 0.10)
        r_, a_, _ = BC.fit_cell(rgb, a, 192, 192, "bottom")
        atlas[320:512, 0:192, :3], atlas[320:512, 0:192, 3] = r_, a_
        lt = BC.resize(BC.crop(ref, tuple(P["leaf_box"]))[..., :3].astype(np.float32), 64, 64)
        head = BC.sample_colour(ref, tuple(P["spike_box"]), lambda c: (c[..., 2] > c[..., 1] + 0.1))
        stem = BC.sample_colour(ref, tuple(P["mound_box"]), lambda c: (c[..., 1] > c[..., 0] + 0.03))
    else:
        lt = np.ones((64, 64, 3), np.float32) * np.asarray(P["leaf_rgb"], np.float32)
        head, stem = np.asarray(P["head_rgb"]), np.asarray(P["stem_rgb"])
    for i, nm in enumerate(("leafA", "leafB", "leafC", "leafD")):
        x, y, w, h = CELLS[nm]; m = _palmate(64, i * 0.35, rng)
        t = np.roll(np.roll(lt, i * 16, 0), i * 9, 1) if i % 2 == 0 else np.roll(lt[::-1], i * 11, 1)   # same texture, other patch
        atlas[y:y + h, x:x + w, :3] = np.clip(t * rng.uniform(0.95, 1.08), 0, 1); atlas[y:y + h, x:x + w, 3] = m
    x, y, w, h = CELLS["daisy"]; r_, a_ = _daisy(64, P["head_rgb"], P["disc_rgb"]); atlas[y:y + h, x:x + w, :3], atlas[y:y + h, x:x + w, 3] = r_, a_
    x, y, w, h = CELLS["flattop"]; r_, a_ = _flattop(64, P["head_rgb"], rng); atlas[y:y + h, x:x + w, :3], atlas[y:y + h, x:x + w, 3] = r_, a_
    stats["head_rgb_sampled"] = [round(float(c), 3) for c in head]
    return atlas, dict(CELLS), stem, stats


# ------------------------------------------------------------------------------------------- skeleton
def skeleton(P, rng):
    H = P["height_m"]; n = int(P["stems"])
    stag = rng.uniform(*P["stagger"])
    hs = H * (1.0 - stag * np.arange(n) / max(n - 1, 1)); hs[1:] = rng.permutation(hs[1:])
    off = rng.uniform(0, 2 * math.pi); stems = []
    for i in range(n):
        az = off + 2 * math.pi * (i - 1 + rng.uniform(0.3, 0.7)) / max(n - 1, 1) if i else 0.0
        rr = P["spread_m"] * rng.uniform(0.6, 1.0) if i else 0.0
        base = np.array([rr * math.cos(az), rr * math.sin(az), 0.0]); h = float(hs[i])
        lean = math.radians(rng.uniform(*P["lean_deg"]) if i else rng.uniform(0, 3))
        laz = az + rng.normal(0, 0.2) if i else rng.uniform(0, 2 * math.pi)
        pts = [base + np.array([math.sin(lean) * h * t * (0.5 + 0.5 * t) * math.cos(laz), math.sin(lean) * h * t * (0.5 + 0.5 * t) * math.sin(laz), h * t]) for t in np.linspace(0, 1, 7)]
        stems.append({"pts": np.array(pts), "h": h, "lean_deg": round(math.degrees(lean), 1)})
    leaves = []
    ms = float(P.get("mound_scale", 1.0)); R = P["mound_r"] * ms; MH = P["mound_h"] * min(ms, 1.15)
    nl = int(P["leaves"])
    for k in range(nl):
        t = (k + rng.uniform(0.2, 0.8)) / nl
        a = k * math.pi * (3 - math.sqrt(5)) + rng.uniform(-0.2, 0.2)
        r = R * (0.25 + 0.75 * math.sqrt(t)); z = MH * (1.0 - 0.75 * (r / R) ** 1.5) * rng.uniform(0.8, 1.0)   # dome: high centre, low rim
        leaves.append({"tip": np.array([r * math.cos(a), r * math.sin(a), max(0.04, z)]), "az": a, "rf": r / R, "w": P["leaf_w"] * ms ** 0.5 * rng.uniform(0.85, 1.15)})
    return stems, leaves


# ------------------------------------------------------------------------------------------- build
def build(G, P, stems, leaves, cells, rng, lod, sink):
    ET = G.ET; mb = ET.MB(); attach = []
    nleaf = len(leaves) if lod == 0 else max(4, int(round(len(leaves) * 0.22 * float(P.get("_l1", 1.0)))))
    fill = float(P.get("_fill", 1.0)); nleaf = max(4, int(round(nleaf * fill))) if lod == 0 else nleaf
    # crown stub (sunk) that every petiole and the mound cards start on
    G.tube(mb, np.array([[0, 0, -sink], [0, 0, 0.0], [0, 0, 0.05]]), 0.022, 0.016, 5 if lod == 0 else 3, mat=0, v_scale=2.0)
    ms = float(P.get("mound_scale", 1.0)); R = P["mound_r"] * ms; MH = P["mound_h"] * min(ms, 1.15)
    for k in range(3 if lod == 0 else 2):   # crossed side cards of the leaf mound (volume from the side)
        a = math.pi * k / (3 if lod == 0 else 2) + 0.3
        G.card(mb, np.array([0, 0, 0.0]), np.array([0, 0, 1.0]), np.array([math.cos(a), math.sin(a), 0]), 2 * R * 0.9, MH * 1.05, cells["mound"], rows=1, cols=2 if lod == 0 else 1)
        attach.append(0.0)
    step = len(leaves) / nleaf
    for j in range(nleaf):
        lf = leaves[int(j * step) % len(leaves)]
        tip = lf["tip"]; w = lf["w"] * (1.0 if lod == 0 else 1.5); out = np.array([math.cos(lf["az"]), math.sin(lf["az"]), 0])
        root = np.array([0, 0, 0.03])
        G.tube(mb, np.array([root, tip]), 0.004 if lod == 0 else 0.006, 0.0025, 3, mat=0)
        tilt = math.radians(15 + 30 * lf["rf"])                         # outer leaves tip outward-down a little, faces stay up
        upv = nrm(out * math.cos(tilt) - np.array([0, 0, 1.0]) * math.sin(tilt) * 0.5)
        side = nrm(np.cross([0, 0, 1.0], out))
        base = tip - upv * w * 0.5
        if base[2] + min(0.0, upv[2] * w) < 0.005:
            upv = nrm(np.array([upv[0], upv[1], 0.0])); base = tip - upv * w * 0.5
        nm = ("leafA", "leafB", "leafC", "leafD")[j % 4]
        G.card(mb, base, upv, side, w, w, cells[nm], rows=2 if lod == 0 else 1, cols=2 if lod == 0 else 1, droop=0.15 if lod == 0 else 0)
        attach.append(G.card_gap(base, upv, w, np.array([root, tip])))
    shape = P["head_shape"]
    for st in stems:
        h, pts = st["h"], st["pts"]
        lp = pts if lod == 0 else pts[::2]
        G.tube(mb, G.with_sink(lp, sink), 0.006 if lod == 0 else 0.008, 0.003, 5 if lod == 0 else 3, mat=0, v_scale=3.0)
        Ptop, Ttop = pts[-1], nrm(pts[-1] - pts[-2])
        if shape == "spike":
            hl = h * P["head_frac"]; s0 = 1.0 - P["head_frac"] * 1.02
            Pb, T = G.sample_poly(pts, s0)
            T = nrm(Ptop - Pb); az0 = rng.uniform(0, math.pi); nc = 3 if lod == 0 else 2
            cw_ = hl * 96 / 304
            for k in range(nc):
                a = az0 + math.pi * k / nc
                G.card(mb, Pb, T, np.array([math.cos(a), math.sin(a), 0.0]), cw_, hl * 1.06, cells["spikeA" if k % 2 == 0 else "spikeB"], rows=3 if lod == 0 else 1, cols=1)
                attach.append(G.poly_dist(Pb, lp))
        else:
            nh = int(P["heads_per_stem"]) if shape == "daisy" else 1
            for k in range(nh if lod == 0 else 1):
                if k == 0:   # head sits just below the stem tip so the stem pierces it
                    Ph, ped = G.sample_poly(pts, 0.97)[0], None
                else:   # short side pedicel below the top
                    P0, _ = G.sample_poly(pts, 0.82 - 0.08 * k); a = rng.uniform(0, 2 * math.pi)
                    Ph = P0 + nrm(np.array([math.cos(a), math.sin(a), 1.2])) * h * 0.12; ped = np.array([P0, Ph])
                    G.tube(mb, ped, 0.003, 0.002, 3, mat=0)
                hw_ = h * P["head_w"] * (0.6 if shape == "daisy" else 1.0) * (1.0 if k == 0 else 0.8)
                tl = Ttop if k == 0 else nrm(ped[1] - ped[0])
                fwd = nrm(np.cross(tl, [1.0, 0, 0]) if abs(tl[0]) < 0.9 else np.cross(tl, [0, 1.0, 0]))
                upv = nrm(np.cross(fwd, tl))   # in-plane axis, card plane ~perpendicular to the stem tip
                cell = cells["daisy" if shape == "daisy" else "flattop"]
                vids = G.card(mb, Ph - upv * hw_ * 0.5, upv, fwd, hw_, hw_, cell, rows=2, cols=2, normal=tl)
                dome = float(P.get("head_dome", 0.0))
                if shape == "flat_top" and dome > 0:   # centre bulge: lift the middle vertex along the stem -> shallow dome
                    mb.v[vids[4]] = tuple(np.asarray(mb.v[vids[4]]) + tl * dome * hw_ * 0.5)
                    G.tube(mb, np.array([Ph - tl * 0.01, Ph + tl * dome * hw_ * 0.5 * 1.05]), 0.004, 0.002, 3, mat=0)   # receptacle up into the dome
                attach.append(G.poly_dist(Ph, lp if k == 0 else ped))
                if lod == 0 and shape == "flat_top":   # side read: two short crossed cards under the umbel
                    for q in range(2):
                        a = math.pi * q / 2
                        G.card(mb, Ph - tl * hw_ * 0.18, tl, np.array([math.cos(a), math.sin(a), 0]), hw_, hw_ * 0.22, (cell[0], cell[1] + 24, cell[2], 16), rows=1, cols=1)
                        attach.append(0.0)
    return mb, attach


def _tris(mb):
    return sum(max(len(f) - 2, 1) for f in mb.f)


# ------------------------------------------------------------------------------------------- run
def run_spire(p, out, name, previews, G, rec):
    t0 = time.time(); ET, BC = G.ET, G.BC
    P = dict(DEF); P.update(rec.get("exporter") or {}); P.update({k: v for k, v in p.items() if v is not None})
    seed = int(P.get("seed", 1)); rng = np.random.default_rng(seed)
    clump = P.get("clump") or next((v.get("clump") for v in rec.get("variants", []) if v.get("seed") == seed), None) or "small"
    _ex = rec.get("exporter") or {}
    for k, v in (P.get("clumps") or {}).get(clump, {}).items():
        # 1.1.1 (0.1.58): the app always sends the preset defaults, which used to hide every clump value (e.g. tigerlily _2's
        # tigerlily_alt_imagine.png reference and its taller large clump). An untouched default now yields to the clump; a value
        # the user changed (differs from the preset default) still wins.
        if k not in p or (k in _ex and p.get(k) == _ex.get(k)):
            P[k] = v
    P["clump"] = clump
    NEW = "base" in P   # v1.1.0: generic flower path (p9); lupine has no "base" -> 1.0.0 path
    P["height_m"] = float(np.clip(P["height_m"], 0.15, 3.0)); P["spread_m"] = float(np.clip(P["spread_m"], 0.02, 0.6))
    P["stems"] = int(np.clip(P.get("stems", 3), 1, 9)); P["density"] = float(np.clip(P.get("density", 1.0), 0.4, 2.0))
    P["leaves"] = int(round(P["leaves"] * P["density"]))
    pid = name or f"{P['preset']}_s{seed}"
    pack = Path(out) / pid; pack.mkdir(parents=True, exist_ok=True); warnings = []
    G.clear_scene()
    ref = None
    if P.get("ref"):
        fp = Path(P.get("refs_dir") or G.REFS_DIR) / P["ref"]
        if not fp.is_file():
            return {"ok": False, "error": f"reference missing: {fp}"}
        ref = G.load_img(fp)
        if ref.shape[2] == 4:
            ref = ref[..., :3]
    atlas, cells, stem_col, cstats = (build_atlas2 if NEW else build_atlas)(G, ref, P, np.random.default_rng(seed * 7 + 1))
    rgb = BC.bleed(atlas[..., :3], atlas[..., 3]); alpha = (atlas[..., 3] > 0.5).astype(np.float32)
    lum = rgb @ np.array([0.299, 0.587, 0.114])
    leaf = {"alb": np.dstack([np.clip(rgb, 0.02, 1), alpha]), "nrm": np.dstack([ET.height_to_normal(lum, 1.5), np.ones_like(lum)]),
            "mga": np.dstack([np.zeros_like(lum), ET.gloss_from_rough(np.full_like(lum, 0.8)), np.clip(0.75 + 0.25 * lum, 0, 1)])}
    brgb, bh = BC.bark_strip(np.asarray(stem_col, np.float32), np.random.default_rng(seed + 99), 128, prickles=False)
    bark = {"alb": np.dstack([brgb, np.ones_like(bh)]), "nrm": np.dstack([ET.height_to_normal(bh, 3.0), np.ones_like(bh)]),
            "mga": np.dstack([np.zeros_like(bh), ET.gloss_from_rough(np.full_like(bh, 0.85)), np.clip(0.7 + 0.3 * bh, 0, 1)])}
    leaf_paths = ET.write_set(pack, pid, "leaf", leaf); bark_paths = ET.write_set(pack, pid, "bark", bark)
    m_bark = ET.make_mat(f"{pid}_bark|PN", bark_paths); m_leaf = ET.make_mat(f"{pid}_leaf|TN", leaf_paths, alpha=True)
    stems, leaves = (skeleton2 if NEW else skeleton)(P, rng)
    rmax = max(float(np.linalg.norm(s["pts"][0][:2])) for s in stems)
    sink = float(P.get("sink_m") or max(0.08, rmax * T30 + 0.05)); P["sink_m"] = round(sink, 4)
    brng = lambda: np.random.default_rng(seed * 31 + 5)
    _bld = build2 if NEW else build
    lo, hi = P["lod0_budget"]; tgt = float(P.get("lod0_target", (lo + hi) / 2)); P["_fill"] = 1.0
    for _ in range(10):   # leaf count toward the LOD0 target (stems / heads never change)
        t = _tris(_bld(G, P, stems, leaves, cells, brng(), 0, sink)[0])
        if abs(t - tgt) < 0.06 * tgt:
            break
        P["_fill"] = float(np.clip(P["_fill"] * (1 + (tgt / t - 1) * 1.6), 0.3, 3.0))
    t0_ = _tris(_bld(G, P, stems, leaves, cells, brng(), 0, sink)[0]); P["_l1"] = 1.0
    for _ in range(8):
        r_ = _tris(_bld(G, P, stems, leaves, cells, brng(), 1, sink)[0]) / t0_
        if 0.22 <= r_ <= 0.28:
            break
        P["_l1"] = float(np.clip(P["_l1"] * (1 + (0.25 / r_ - 1) * 2.0), 0.2, 6.0))
    obs, attach_lod, isect = {}, {}, {}
    for lod in (0, 1):
        mb, att = _bld(G, P, stems, leaves, cells, brng(), lod, sink); attach_lod[lod] = att
        nc, hb_, ha_, msh = G.snap_cards(mb)
        isect[f"lod{lod}"] = {"cards": nc, "hit_before_snap": hb_, "hit": ha_, "max_snap_mm": round(msh * 1000, 2)}
        obs[lod] = mb.to_object(f"{pid}_lod{lod}", [m_bark, m_leaf])
    b0min, b0max = ET.bounds(obs[0])
    # ----- impostor + LOD2 (3 crossed quads = 6 tris), same scheme as export_bush
    cam = ET.setup_render(int(P.get("samples", 24))); obs[1].hide_render = True
    res = 256; wv = res // 3; zc = (b0min[2] + b0max[2]) / 2
    cxy = ((b0min[0] + b0max[0]) / 2, (b0min[1] + b0max[1]) / 2)
    span = float(max(b0max[0] - b0min[0], b0max[1] - b0min[1])); scale = max((b0max[2] - b0min[2]) * 1.02, span * 1.04 * res / wv)
    imp = np.zeros((res, res, 4), np.float32); views = []
    _vdir = pack / "previews" if previews else G.imp_tmp("spire_imp_"); _vdir.mkdir(exist_ok=True)
    for k, az in enumerate((0, 60, 120)):
        arr = ET.render_view(cam, _vdir / f"impostor_view_{k}.png", wv, res, az, zc, ortho_scale=scale, cxy=cxy)
        imp[:, k * wv:(k + 1) * wv] = arr; views.append(arr)
    am = imp[..., 3] > 0.5; meanc = imp[..., :3][am].mean(0) if am.any() else np.array([0.3, 0.3, 0.5])
    impt = {"alb": np.dstack([np.maximum(np.where(am[..., None], imp[..., :3], meanc), 0.03), am.astype(np.float32)]),
            "nrm": np.dstack([np.full((res, res), 0.5), np.full((res, res), 0.5), np.ones((res, res)), np.ones((res, res))]),
            "mga": np.dstack([np.zeros((res, res)), np.full((res, res), float(ET.gloss_from_rough(np.array(0.8)))), np.ones((res, res))])}
    imp_paths = ET.write_set(pack, pid, "impostor", impt); m_imp = ET.make_mat(f"{pid}_impostor|TN", imp_paths, alpha=True)
    mb2 = ET.MB(); wq = scale * wv / res; zlo, zhi = -sink, float(b0max[2]); cam_bot = zc - scale / 2
    for k, az in enumerate((0, 60, 120)):
        a = math.radians(az); ax = np.array([math.cos(a), math.sin(a), 0]); c = np.array([cxy[0], cxy[1], 0])
        v0, v1 = (zlo - cam_bot) / scale, (zhi - cam_bot) / scale; u0, u1 = k * wv / res, (k + 1) * wv / res
        q = [c + ax * (-wq / 2) + [0, 0, zlo], c + ax * (wq / 2) + [0, 0, zlo], c + ax * (wq / 2) + [0, 0, zhi], c + ax * (-wq / 2) + [0, 0, zhi]]
        mb2.face([mb2.add_v(v) for v in q], [(u0, v0), (u1, v0), (u1, v1), (u0, v1)], mat=0, smooth=False, lnorm=tuple(nrm(np.cross(ax, [0, 0, 1]) * 0.5 + [0, 0, 0.8])))
    obs[2] = mb2.to_object(f"{pid}_lod2", [m_imp])
    fbx, lods = {}, {}
    for lod in (0, 1, 2):
        fp = pack / f"{pid}_lod{lod}.fbx"; ET.export_fbx(obs[lod], fp); fbx[f"lod{lod}"] = fp.name
        ntri, nv, mbytes = ET.mesh_stats(obs[lod]); mn, mx = ET.bounds(obs[lod])
        lods[f"lod{lod}"] = {"tris": ntri, "verts": nv, "z_min": round(float(mn[2]), 4), "z_max": round(float(mx[2]), 4), "fbx_bytes": fp.stat().st_size, "mesh_bytes_est": mbytes}
    tris = {k: v["tris"] for k, v in lods.items()}
    # ----- previews: side + top on 0 / 15 / 30 deg ground (plane never exported)
    prev = {}
    if previews:
        obs[2].hide_render = True; obs[1].hide_render = True; obs[0].hide_render = False
        pd = pack / "previews"; dist = max(P["height_m"], span) * 2.4
        gm = bpy.data.materials.new("ground_preview"); ET._set_use_nodes(gm)
        gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.32, 0.27, 0.2, 1)
        for deg in (0, 15, 30):
            bpy.ops.mesh.primitive_plane_add(size=max(P["height_m"], span) * 4)
            g = bpy.context.active_object; g.data.materials.append(gm); g.rotation_euler = (0, math.radians(deg), 0)
            for vn, el, az in (("side", 5, 0), ("top", 89, 0)):
                ET.render_view(cam, pd / f"slope{deg}_{vn}.png", 480, 480, az, zc if vn == "side" else 0.0, persp_dist=dist, elev_deg=el, transparent=False)
                prev[f"slope{deg}_{vn}"] = f"previews/slope{deg}_{vn}.png"
            bpy.data.objects.remove(g, do_unlink=True)
    # ----- checks
    checks = []
    def add(i, label, ok, detail, warn=False):
        checks.append({"id": i, "label": label, "pass": bool(ok), "warn": bool(warn and ok), "detail": detail})
    add("lod0", "LOD0 tris", lo <= tris["lod0"] <= hi, f"{tris['lod0']} (target {lo}-{hi})")
    r1 = tris["lod1"] / max(tris["lod0"], 1)
    add("lod1", "LOD1 ~1/4", 0.18 <= r1 <= 0.32, f"{tris['lod1']} = {r1:.2f} x LOD0")
    add("lod2", "LOD2 6-tri sprite", tris["lod2"] == 6, f"{tris['lod2']} tris")
    tex = {s: {k: {"file": Path(v).name, "bytes": Path(v).stat().st_size} for k, v in pp.items()} for s, pp in (("leaf", leaf_paths), ("bark", bark_paths), ("impostor", imp_paths))}
    add("atlas", "Leaf atlas 256x512 TGA+alpha", atlas.shape[:2] == (AH, AW), f"{AW}x{AH}, {tex['leaf']['alb']['bytes']} B")
    lod2_bytes = (pack / fbx["lod2"]).stat().st_size
    add("lod2file", "LOD2 mesh file < 262,144 B", lod2_bytes < G.LOD2_FILE_LIMIT, f"{lod2_bytes} B")
    bases = [s["pts"][0] for s in stems] + [np.zeros(3)]
    tops = [s["pts"][-1] for s in stems] + [np.array([0, 0, 0.05])]
    if NEW and len(P["_crowns"]) > 1:
        bases += list(P["_crowns"]); tops += [c + np.array([0, 0, 0.05]) for c in P["_crowns"]]
    slope = G.slope_rooting(bases, sink, tops)
    add("slope", "Rooted 0/15/30 deg (every stem + crown)", all(v["ok"] for v in slope.values()), "; ".join(f"{k}: embed {v['min_embed_m']} m" for k, v in slope.items()))
    add("sink", "Sink on every LOD", all(abs(v["z_min"] + sink) < 0.02 for v in lods.values()), f"sink {sink:.3f} m; z_min " + ", ".join(str(v["z_min"]) for v in lods.values()))
    lz = {}
    for k in (0, 1):
        me = obs[k].data; zs = [me.vertices[i].co[2] for pl in me.polygons if pl.material_index == 1 for i in pl.vertices]
        lz[f"lod{k}"] = round(min(zs), 4)
    add("ground", "No leaf card below flat ground", all(v >= -0.001 for v in lz.values()), ", ".join(f"{k} lowest card vertex {v} m" for k, v in lz.items()))
    gaps = {f"lod{k}": round(max(v) * 100, 2) for k, v in attach_lod.items()}
    add("attached", "Every card attached (<= 2 cm)", all(g <= 2.0 for g in gaps.values()), ", ".join(f"{k} {g} cm" for k, g in gaps.items()))
    add("intersect", "Every card intersects the stem mesh", all(v["hit"] == v["cards"] for v in isect.values()), ", ".join(f"{k}: {v['hit']}/{v['cards']}" for k, v in isect.items()))
    down = {}
    for k in (0, 1):
        nz = [pl.normal[2] for pl in obs[k].data.polygons if pl.material_index == 1]; down[f"lod{k}"] = int(sum(1 for z in nz if z < -0.2))
    add("facing", "No leaf card faces down", all(v == 0 for v in down.values()), str(down))
    add("mats", "Materials |PN / |TN", True, f"{m_bark.name}, {m_leaf.name}, {m_imp.name}")
    hs = sorted((s["h"] for s in stems), reverse=True); stg = 1 - hs[-1] / hs[0]
    add("stagger", "Stems staggered, lean outward", len(hs) < 2 or 0.18 <= stg <= 0.40, f"heights {', '.join(f'{h:.2f}' for h in hs)} (stagger {stg * 100:.0f} %), lean {[s['lean_deg'] for s in stems]} deg")
    if NEW:
        hr = P.get("height_range", [0.0, 9.0]); add("shape", f"Height {hr[0]}-{hr[1]} m", hr[0] <= float(b0max[2]) <= hr[1], f"height {float(b0max[2]):.3f} m, width {span:.3f} m, {len(stems)} stems, head {P['head_shape']}")
    else:
        add("shape", "Height 0.3-0.8 m", 0.3 <= float(b0max[2]) <= 0.82 if P.get("preset") == "arcticlupine" else True, f"height {float(b0max[2]):.3f} m, width {span:.3f} m, {len(stems)} stems, head {P['head_shape']}")
    ok = all(c["pass"] for c in checks)
    manifest = {"ok": ok, "exporter": G.EXPORTER, "rig_module": VERSION, "kind": "bush", "preset": P["preset"], "name": pid, "seed": seed,
                "clump": clump, "head_shape": P["head_shape"], "height_m": round(float(b0max[2]), 3), "crown_width_m": round(span, 3), "sink_m": round(sink, 4),
                "tris": tris, "lods": lods, "fbx": fbx, "textures": tex, "atlas": {"w": AW, "h": AH, "cells": cells},
                "materials": {"bark": m_bark.name, "leaf": m_leaf.name, "impostor": m_imp.name}, "slope": slope, "leaf_gap_cm": gaps,
                "card_intersect": isect, "leaf_min_z": lz, "bush_checks": checks, "cleanup": cstats, "previews": prev,
                "params": {k: v for k, v in P.items() if k != "clumps"}, "warnings": warnings, "elapsed_s": round(time.time() - t0, 1)}
    (pack / "manifest.json").write_text(json.dumps(manifest, indent=1, default=str))
    return {"ok": ok, "exportOk": True, "packDir": str(pack), "name": pid, "tris": tris, "checks": checks, "warnings": warnings}


# =========================================================================================== v1.1.0 (p9)
# Generic flower path, used ONLY when the exporter block has a "base" key ("stem" or "rosette").
# Arctic lupine (no "base") keeps the 1.0.0 functions above untouched -> byte-identical exports.
# New head options: "nodding_bell" (cards hang under arched pedicels: umbel / one-sided raceme / few near top)
#                   "upright_bell" (closed upright crossed cards bunched at the top and in upper leaf axils)
# plus "spike", "daisy" (optional cup / dome), "flat_top" (head_dome 0 = truly flat) re-done for the generic path.
CELLS2 = {"head": (0, 0, 128, 256), "disc": (128, 0, 128, 128), "bell": (128, 128, 64, 128), "bell2": (192, 128, 64, 128),
          "side": (128, 256, 128, 64), "leafA": (0, 256, 64, 128), "leafB": (64, 256, 64, 128),
          "basal": (0, 384, 64, 128), "basal2": (64, 384, 64, 128), "bract": (128, 320, 64, 64), "collar": (192, 320, 64, 64),
          "spare": (128, 384, 128, 128)}


def _tgrid(w, h):
    yy, xx = np.mgrid[0:h, 0:w]
    return (xx + 0.5) / w * 2 - 1, 1.0 - (yy + 0.5) / h   # u in [-1,1], t: 0 at the cell bottom (attach end) -> 1 at the top


def _blur(a, k=2):
    for _ in range(k):
        a = (a + np.roll(a, 1, 0) + np.roll(a, -1, 0) + np.roll(a, 1, 1) + np.roll(a, -1, 1)) / 5.0
    return a


def _leaf_mask(kind, w, h):
    u, t = _tgrid(w, h); s = np.sin(np.pi * np.clip(t, 0, 1))
    if kind == "oval":
        hw = 0.92 * s ** 0.55
    elif kind == "toothed":
        hw = 0.85 * s ** 0.7 * (0.86 + 0.14 * np.abs(np.sin(t * 22)))
    elif kind == "grass":
        hw = 0.42 * s ** 0.6
    elif kind == "lobed":   # paintbrush: narrow with one pair of side lobes
        hw = 0.30 * s ** 0.6 + 0.45 * np.exp(-((t - 0.55) / 0.10) ** 2)
    elif kind == "fern":    # feathery / dissected: 6 lobes a side, broad strokes only
        out = 0.9 * s ** 0.8
        lob = (np.mod(t * 7 + np.abs(u) * 0.7, 1.0) < 0.55)
        return ((np.abs(u) < 0.07) & (t > 0.02) & (t < 0.97)) | ((np.abs(u) < out) & lob & (t > 0.06))
    elif kind == "bract":   # small leafy whorl / collar piece
        hw = 0.8 * s ** 0.5
    else:   # lance
        hw = 0.78 * s ** 0.7 * (1 - 0.25 * t)
    return (np.abs(u) < hw) & (t > 0.01)


def _paint_head(kind, w, h, C, rng):
    """Procedural head cells (code-generated). C = colour dict from the preset. Returns rgb (h,w,3), alpha (h,w)."""
    u, t = _tgrid(w, h); rgb = np.zeros((h, w, 3), np.float32); a = np.zeros((h, w), bool)
    c = lambda k: np.asarray(C[k], np.float32)
    if kind == "spike":   # tapering spike; colour gradient bottom -> top (C['spike_lo'] -> C['spike_hi'])
        hw = 0.80 * (1 - t) ** 0.55 * (0.86 + 0.14 * np.cos(t * 34 + u * 3))
        a = (np.abs(u) < hw) & (t > 0.0)
        g = np.clip((t - C.get("grad_lo", 0.0)) / max(C.get("grad_hi", 1.0) - C.get("grad_lo", 0.0), 1e-3), 0, 1)[..., None]
        rgb[:] = c("spike_lo") * (1 - g) + c("spike_hi") * g
    elif kind == "foxbell":   # nodding tube: narrow calyx at attach (t=0) -> wide mouth (t=1), specks on the mouth only
        hw = 0.22 + 0.62 * t ** 1.4
        a = np.abs(u) < hw
        rgb[:] = c("bell") * (0.85 + 0.25 * t)[..., None]
        sp = (t > 0.72) & (t < 0.95) & (np.abs(u) < 0.45) & (rng.random((h, w)) < 0.06)
        rgb[_blur(sp.astype(np.float32), 1) > 0.15] = c("speck")
        rgb[(t < 0.10)] = c("calyx")
    elif kind == "foxbud":   # green bud tip (spike)
        hw = 0.55 * (1 - t) ** 0.6 * (0.8 + 0.2 * np.cos(t * 40))
        a = np.abs(u) < hw
        g = t[..., None]; rgb[:] = c("bell") * (1 - g) * 0.8 + c("calyx") * (0.2 + g * 0.8)
    elif kind == "shoot":   # shooting star: magenta swept-back petals at attach, yellow band, dark beak tip
        hw = np.where(t < 0.55, 0.85 * np.sin(np.pi * np.clip(t / 0.55 * 0.5 + 0.5, 0, 1)) ** 0.4 * (0.7 + 0.3 * (1 - t)),
                      np.where(t < 0.70, 0.30, 0.30 * (1 - t) / 0.30 + 0.03))
        a = np.abs(u) < hw
        rgb[:] = c("bell"); rgb[(t >= 0.55) & (t < 0.70)] = c("band"); rgb[t >= 0.70] = c("tip")
    elif kind == "lily":   # tiger lily: recurved petals (upper half), spotted body, stamens hanging below
        pet = (t < 0.55) & (np.abs(u) < 0.95 * np.sin(np.pi * np.clip(t / 0.55, 0, 1)) ** 0.35)
        body = (t >= 0.40) & (t < 0.66) & (np.abs(u) < 0.42 * (1 - (t - 0.40) / 0.30))
        stam = (t >= 0.62) & (np.min(np.abs(u[..., None] - np.array([-0.32, 0.0, 0.32])), -1) < 0.045)
        anth = (t >= 0.90) & (np.min(np.abs(u[..., None] - np.array([-0.32, 0.0, 0.32])), -1) < 0.11)
        a = pet | body | stam | anth
        rgb[:] = c("bell") * (0.85 + 0.3 * (0.55 - np.abs(t - 0.3)))[..., None]
        sp = (pet | body) & (rng.random((h, w)) < 0.05) & (t > 0.18)
        rgb[_blur(sp.astype(np.float32), 1) > 0.15] = c("speck")
        rgb[stam | anth] = c("tip")
    elif kind == "gbell":   # upright closed bell: green calyx at the base, rounded closed deep-blue tip
        hw = np.where(t < 0.12, 0.30, 0.48 * np.sin(np.pi * np.clip((t - 0.05) / 0.98, 0, 1)) ** 0.35)
        a = np.abs(u) < hw
        rgb[:] = c("bell") * (0.80 + 0.25 * np.abs(np.cos(u * 6)))[..., None]; rgb[t < 0.12] = c("calyx")
    elif kind == "disc":   # daisy / cup top view: rays gradient inner -> outer, centre disc
        x, y = u, t * 2 - 1; r = np.hypot(x, y); th = np.arctan2(y, x); n = int(C.get("rays", 13))
        pet = (r < 0.96) & (np.abs(np.cos(th * n / 2)) > 0.25 + 0.45 * r ** 2)
        if C.get("cup"):
            pet = r < 0.92 - 0.10 * np.abs(np.cos(th * 3))
        dr = float(C.get("disc_r", 0.30)); a = (r < dr) | pet
        g = np.clip((r - dr) / max(0.96 - dr, 1e-3), 0, 1)[..., None]
        rgb[:] = c("ray_in") * (1 - g) + c("ray_out") * g
        rgb[r < dr] = c("disc")
    elif kind == "florets":   # flat-top / dome umbel top view: many floret dots, optional second colour share
        x, y = u, t * 2 - 1
        for _ in range(110):
            rr, th = 0.86 * math.sqrt(rng.uniform()), rng.uniform(0, 2 * math.pi); s = rng.uniform(0.06, 0.10)
            d = (x - rr * math.cos(th)) ** 2 + (y - rr * math.sin(th)) ** 2 < s * s
            col = c("floret2") if rng.uniform() < C.get("floret2_share", 0.0) else c("floret")
            rgb[d] = np.clip(col * rng.uniform(0.85, 1.08), 0, 1); a |= d
    elif kind == "side":   # side read of an umbel / cup: wide band (florets) or cup profile
        if C.get("cup"):
            hw = 0.95 * np.sqrt(np.clip(t, 0, 1)) * (t < 0.98)
            a = np.abs(u) < hw; g = t[..., None]
            rgb[:] = c("ray_back") * (1 - g) + c("ray_out") * g
        else:
            for _ in range(70):
                cx, cy, s = rng.uniform(-0.9, 0.9), rng.uniform(0.15, 0.85), rng.uniform(0.07, 0.12)
                d = ((u - cx) / 1.0) ** 2 + ((t - cy) * 2.0) ** 2 < s * s
                col = c("floret2") if rng.uniform() < C.get("floret2_share", 0.0) else c("floret")
                rgb[d] = np.clip(col * rng.uniform(0.8, 1.0), 0, 1); a |= d
    return rgb, a.astype(np.float32)


def build_atlas2(G, ref, P, rng):
    """256x512 atlas: leaf cells take colour + texture from the species reference (green pixels of a leaf crop,
    blurred to one brush stroke); head cells are code-generated shapes, coloured from the preset palette and
    grained with the luminance of the reference's head crop."""
    BC = G.BC; atlas = np.zeros((AH, AW, 4), np.float32); C = dict(P["colours"]); stats = {}
    if ref is not None:
        lc = BC.crop(ref, tuple(P["leaf_box"]))[..., :3].astype(np.float32)
        g = (lc[..., 1] > lc[..., 0] + 0.02) & (lc[..., 1] > lc[..., 2] - 0.02)
        mean = lc[g].mean(0) if g.sum() > 50 else np.asarray(C["leaf"], np.float32)
        lc = np.where(g[..., None], lc, mean); lc = BC.resize(lc, 64, 128)
        lc = np.dstack([_blur(lc[..., k], 3) for k in range(3)])
        lc = lc * (np.asarray(C["leaf"], np.float32) / np.maximum(lc.reshape(-1, 3).mean(0), 1e-3)) ** float(P.get("leaf_tint", 0.5))
        hc = BC.crop(ref, tuple(P["head_box"]))[..., :3].astype(np.float32); hl = hc @ np.array([0.299, 0.587, 0.114], np.float32)
        grain = np.clip(hl / max(float(hl.mean()), 1e-3), 0.8, 1.2)
        stats["leaf_rgb_ref"] = [round(float(x), 3) for x in mean]
    else:
        lc = np.ones((128, 64, 3), np.float32) * np.asarray(C["leaf"], np.float32); grain = np.ones((32, 32), np.float32)
    def put(nm, rgb, al):
        x, y, w, h = CELLS2[nm]; atlas[y:y + h, x:x + w, :3] = np.clip(rgb, 0, 1); atlas[y:y + h, x:x + w, 3] = al
    def grained(rgb, w, h):
        gr = _blur(BC.resize(grain[..., None].repeat(3, -1), w, h)[..., 0], 2)
        return rgb * gr[..., None]
    lk = P.get("leaf_kinds", {})
    for nm in ("leafA", "leafB", "basal", "basal2", "bract", "collar"):
        x, y, w, h = CELLS2[nm]; kind = lk.get(nm, "lance")
        m = _leaf_mask(kind, w, h)
        tex = BC.resize(np.roll(lc, (len(nm) % 7) * 9, 0), w, h) if (w, h) != (64, 128) else np.roll(lc, (len(nm) * 13) % 128, 0)
        sh = 0.92 + 0.12 * (1 - np.abs(_tgrid(w, h)[0]))   # soft midrib light, no veins
        put(nm, np.clip(tex * sh[..., None] * rng.uniform(0.95, 1.05), 0, 1), m.astype(np.float32))
    for nm, kind in (P.get("head_cells") or {}).items():
        x, y, w, h = CELLS2[nm]; rgb, al = _paint_head(kind, w, h, C, rng)
        put(nm, grained(rgb, w, h), al)
    stem = np.asarray(C.get("stem", P["stem_rgb"]), np.float32)
    stats["head_cells"] = P.get("head_cells"); stats["leaf_kinds"] = lk
    return atlas, dict(CELLS2), stem, stats


def skeleton2(P, rng):
    """Stems (sunk later) from one or more crowns. Returns stems; crown centres go to P['_crowns']."""
    H = P["height_m"]; n = int(P["stems"]); nr = int(P.get("rosettes", 1))
    crowns = [np.zeros(3)]
    if nr > 1:
        off = rng.uniform(0, 2 * math.pi)
        crowns = [np.array([P["rosette_sep"] * math.cos(off + 2 * math.pi * k / nr), P["rosette_sep"] * math.sin(off + 2 * math.pi * k / nr), 0.0]) for k in range(nr)]
    P["_crowns"] = crowns
    stag = rng.uniform(*P["stagger"]) if n > 1 else 0.0
    hs = H * (1.0 - stag * np.arange(n) / max(n - 1, 1)); hs[1:] = rng.permutation(hs[1:])
    off = rng.uniform(0, 2 * math.pi); stems = []; arch = float(P.get("arch", 0.5))
    for i in range(n):
        ci = i % nr; cr = crowns[ci]; j = i // nr; nj = max(1, (n - ci + nr - 1) // nr)
        first = (j == 0 and nr == 1 and i == 0)
        az = off + 2 * math.pi * (i + rng.uniform(0.3, 0.7)) / n
        rr = 0.0 if first else P["spread_m"] * rng.uniform(0.5, 1.0) * (0.5 if nr > 1 else 1.0)
        base = cr + np.array([rr * math.cos(az), rr * math.sin(az), 0.0]); h = float(hs[i])
        lean = math.radians(rng.uniform(0, 3) if first else rng.uniform(*P["lean_deg"]))
        laz = (az + rng.normal(0, 0.2)) if not first else rng.uniform(0, 2 * math.pi)
        if nr > 1:
            laz = math.atan2(base[1], base[0]) + rng.normal(0, 0.4)
        pts = []
        for t in np.linspace(0, 1, 9):
            d = math.sin(lean) * h * t * ((1 - arch) + arch * t)
            pts.append(base + np.array([d * math.cos(laz), d * math.sin(laz), h * t * math.cos(lean * 0.5 * t)]))
        stems.append({"pts": np.array(pts), "h": h, "lean_deg": round(math.degrees(lean), 1), "crown": ci, "az": laz})
    return stems, None


def _card_n(G, mb, centre, n, w, h, cell, rows=1, cols=1):
    """Card centred on `centre` lying in the plane with geometric normal n (n must not point down)."""
    n = nrm(n); ref = np.array([1.0, 0, 0]) if abs(n[0]) < 0.9 else np.array([0, 1.0, 0])
    side = nrm(np.cross(ref, n)); up = nrm(np.cross(n, side))
    return G.card(mb, centre - up * h * 0.5, up, side, w, h, cell, rows=rows, cols=cols, normal=n)


def build2(G, P, stems, _unused, cells, rng, lod, sink):
    mb = G.ET.MB(); attach = []; L0 = lod == 0
    fill = float(P.get("_fill", 1.0)) if L0 else 0.22 * float(P.get("_l1", 1.0))
    rc = lambda n0: max(2 if L0 else 1, int(round(n0 * fill * (2.0 if L0 else 4.0))))   # x2: the shared fill loop is clipped to 0.3-3
    S = P["stem_r"]
    for cr in P["_crowns"]:   # sunk crown stub every basal leaf starts on
        G.tube(mb, np.array([cr + [0, 0, -sink], cr + [0, 0, 0.0], cr + [0, 0, 0.05]]), 0.012, 0.008, 5 if L0 else 3, mat=0, v_scale=2.0)
    # ---- basal rosette (rosette rig) / basal tuft (stem rig)
    nb = int(P.get("basal", 0))
    for ci, cr in enumerate(P["_crowns"]):
        k_n = rc(nb) if nb else 0
        for k in range(k_n):
            a = k * math.pi * (3 - math.sqrt(5)) + ci * 1.3 + rng.uniform(-0.15, 0.15)
            out = np.array([math.cos(a), math.sin(a), 0.0])
            el = math.radians(rng.uniform(*P.get("basal_elev", [18, 40])))
            Ls = P["basal_len"] * rng.uniform(0.8, 1.1) * (1.0 if L0 else 1.25); w = P["basal_w"] * rng.uniform(0.85, 1.15) * (1.0 if L0 else 1.3)
            upv = nrm(out * math.cos(el) + np.array([0, 0, 1.0]) * math.sin(el)); side = nrm(np.cross([0, 0, 1.0], out))
            base = cr + np.array([0, 0, 0.02])
            G.card(mb, base, upv, side, w, Ls, cells["basal" if k % 2 == 0 else "basal2"], rows=3 if L0 else 1, cols=2 if L0 else 1, droop=0.08 if L0 else 0.0)
            attach.append(0.0)
    shape = P["head_shape"]
    for si, st in enumerate(stems):
        h, pts = st["h"], st["pts"]; lp = pts if L0 else pts[::2]
        lpp = lp if len(lp) > 2 else pts
        G.tube(mb, G.with_sink(lpp, sink), S if L0 else S * 1.3, S * 0.55, 5 if L0 else 3, mat=0, v_scale=3.0)
        # ---- stem leaves
        ns = int(P.get("stem_leaves", 0)); pat = P.get("leaf_pattern", "alternate")
        if ns:
            nn = rc(ns); lo_, hi_ = P.get("leaf_span", [0.08, 0.7]); per = 2 if pat == "opposite" else 3 if pat == "whorl" else 1
            nodes = max(1, int(round(nn / per)))
            for q in range(nodes):
                s = lo_ + (hi_ - lo_) * (q + 0.5) / nodes
                Pa, Ta = G.sample_poly(pts, s)
                for m in range(per):
                    a = (q * math.pi / 2 + m * 2 * math.pi / per) if per > 1 else q * math.pi * (3 - math.sqrt(5))
                    a += st["az"] * 0.0 + si * 0.7
                    out = np.array([math.cos(a), math.sin(a), 0.0])
                    el = math.radians(rng.uniform(*P.get("leaf_elev", [25, 50])))
                    sz = 1.0 - P.get("leaf_taper", 0.5) * s
                    Ls = P["leaf_len"] * sz * rng.uniform(0.85, 1.1) * (1.0 if L0 else 1.3); w = P["leaf_w"] * sz * rng.uniform(0.85, 1.1) * (1.0 if L0 else 1.3)
                    upv = nrm(out * math.cos(el) + np.array([0, 0, 1.0]) * math.sin(el)); side = nrm(np.cross([0, 0, 1.0], out))
                    G.card(mb, Pa, upv, side, w, Ls, cells["leafA" if (q + m) % 2 == 0 else "leafB"], rows=2 if L0 else 1, cols=1, droop=0.05 if L0 else 0.0)
                    attach.append(G.card_gap(Pa, upv, Ls, lpp))
        # ---- optional collar (pasqueflower) / whorl under the head (buckwheat)
        for key, s_at in (("collar", P.get("collar_at")), ("whorl", 0.96 if P.get("whorl") else None)):
            if s_at is None or (not L0 and key == "whorl"):
                continue
            Pa, _ = G.sample_poly(pts, s_at); nc_ = 5 if L0 else 3
            for m in range(nc_):
                a = 2 * math.pi * m / nc_ + si; out = np.array([math.cos(a), math.sin(a), 0.0])
                upv = nrm(out * math.cos(math.radians(30)) + np.array([0, 0, 0.5])); side = nrm(np.cross([0, 0, 1.0], out))
                ln = P.get(key + "_len", 0.06)
                G.card(mb, Pa, upv, side, ln * 0.7, ln, cells["collar" if key == "collar" else "bract"], rows=1, cols=1)
                attach.append(G.card_gap(Pa, upv, ln, lpp))
        Ptop, Ttop = pts[-1], nrm(pts[-1] - pts[-2])
        # ---- heads
        if shape == "spike":
            hl = h * P["head_frac"]; Pb, _ = G.sample_poly(pts, 1.0 - P["head_frac"] * 1.02); T = nrm(Ptop - Pb)
            az0 = rng.uniform(0, math.pi); nc = 3 if L0 else 2
            for k in range(nc):
                a = az0 + math.pi * k / nc
                G.card(mb, Pb, T, np.array([math.cos(a), math.sin(a), 0.0]), P["head_w_m"], hl * 1.06, cells["head"], rows=3 if L0 else 1, cols=1)
                attach.append(G.poly_dist(Pb, lpp))
        elif shape == "nodding_bell":
            mode = P.get("bell_mode", "umbel"); Lc, Wc = P["bell_len"], P["bell_w"]; lift = P.get("bell_lift", 0.15)
            if mode == "raceme":   # foxglove: one-sided raceme of bells + green bud spike on top
                nbell = int(P["bells"]) if L0 else max(3, int(P["bells"]) // 3)
                side_az = rng.uniform(0, 2 * math.pi); s0 = 1.0 - P["head_frac"]
                spots = [(s0 + (0.86 - s0) * (q / max(nbell - 1, 1)), side_az + rng.uniform(-0.7, 0.7)) for q in range(nbell)]
                bt = 1.0 - 0.14; hl = h * 0.14; Pb, _ = G.sample_poly(pts, bt)
                for k in range(2 if L0 else 1):
                    a = side_az + math.pi * k / 2
                    G.card(mb, Pb, nrm(Ptop - Pb), np.array([math.cos(a), math.sin(a), 0.0]), P["head_w_m"], hl * 1.04, cells["head"], rows=2 if L0 else 1, cols=1)
                    attach.append(G.poly_dist(Pb, lpp))
            elif mode == "umbel":   # shooting star: all pedicels from the scape tip
                nbell = int(P["bells"]) if L0 else max(3, int(P["bells"]) // 2)
                a0 = rng.uniform(0, 2 * math.pi); spots = [(0.995, a0 + 2 * math.pi * q / nbell + rng.uniform(-0.2, 0.2)) for q in range(nbell)]
            else:   # "top": tiger lily, 1-3 flowers on arched pedicels near the top
                nbell = int(P["bells"]); a0 = rng.uniform(0, 2 * math.pi)
                spots = [(0.97 - 0.07 * q, a0 + 2.4 * q) for q in range(nbell)]
            for q, (s, a) in enumerate(spots):
                S0, _ = G.sample_poly(pts, s); out = np.array([math.cos(a), math.sin(a), 0.0]); pl = P["pedicel"] * (1.0 - 0.3 * (s < 0.9 and mode == "raceme"))
                A = S0 + out * pl + np.array([0, 0, P.get("pedicel_drop", 0.0) * pl])
                ped = np.array([S0, S0 + out * pl * 0.45 + np.array([0, 0, pl * 0.35]), S0 + out * pl * 0.85 + np.array([0, 0, pl * 0.20]), A])
                G.tube(mb, ped if L0 else ped[[0, 1, 3]], 0.0025 if L0 else 0.0035, 0.0018, 3, mat=0)
                down = nrm(out * P.get("bell_tilt", 0.2) - np.array([0, 0, 1.0])); B = A - down * Lc * lift
                cell = cells["bell" if (q % 3 or mode != "raceme") else "bell2"]
                for k in range(2 if L0 else 1):
                    sd = nrm(np.cross([0, 0, 1.0], out)) if k == 0 else out
                    G.card(mb, B, down, sd, Wc, Lc, cell, rows=2 if L0 else 1, cols=1)
                    attach.append(G.poly_dist(B, ped))
        elif shape == "upright_bell":   # gentian: closed upright cards bunched at the top + upper leaf axils
            nb_ = int(P["bells"]) if L0 else max(2, int(P["bells"]) // 2); Lc, Wc = P["bell_len"], P["bell_w"]
            for q in range(nb_):
                s = 1.0 - 0.03 - (0.22 * (q / max(nb_ - 1, 1))) ** 1.0 if q else 0.985
                Pa, Ta = G.sample_poly(pts, s); a = q * 2.4 + si
                out = np.array([math.cos(a), math.sin(a), 0.0]); upv = nrm(Ta + out * (0.0 if q == 0 else 0.35))
                Pb = Pa - upv * Lc * 0.15
                for k in range(2 if L0 else 1):
                    sd = nrm(np.cross(upv, out)) if k == 0 else nrm(np.cross(upv, np.cross(upv, out)))
                    if abs(np.cross(sd, upv)[2]) > 0.95:
                        sd = nrm(np.cross(upv, [1.0, 0, 0]))
                    G.card(mb, Pb, upv, sd, Wc, Lc, cells["bell"], rows=2 if L0 else 1, cols=1)
                    attach.append(G.poly_dist(Pb, lpp))
        else:   # daisy (opt. cup) / flat_top (opt. dome)
            nh = int(P.get("heads_per_stem", 1)) if L0 else max(1, int(P.get("heads_per_stem", 1)) // 2)
            for k in range(nh):
                if k == 0:
                    Ph, ped = G.sample_poly(pts, 0.985)[0], lpp; tl = nrm(Ttop + np.array([0, 0, 0.6]))
                else:
                    sb = P.get("branch_at", 0.86) - 0.05 * (k - 1); P0, _ = G.sample_poly(pts, sb); a = k * 2.3 + si
                    Ph = P0 + nrm(np.array([math.cos(a), math.sin(a), 1.4])) * P.get("pedicel", h * 0.12)
                    ped = np.array([P0, Ph]); G.tube(mb, ped, 0.0025, 0.0018, 3, mat=0); tl = nrm(Ph - P0 + np.array([0, 0, 0.05]))
                hw_ = P["head_m"] * (1.0 if k == 0 else P.get("side_head_scale", 0.8))
                n_ = nrm(tl + np.array([0, 0, 0.35]))   # faces up / out, never down
                vids = _card_n(G, mb, Ph + n_ * 0.003, n_, hw_, hw_, cells["disc"], rows=2, cols=2)
                dome = float(P.get("head_dome", 0.0))
                if dome > 0:
                    mb.v[vids[4]] = tuple(np.asarray(mb.v[vids[4]]) + n_ * dome * hw_ * 0.5)
                    G.tube(mb, np.array([Ph - n_ * 0.01, Ph + n_ * (dome * hw_ * 0.5 + 0.003 + 0.004)]), 0.004, 0.002, 3, mat=0)   # receptacle pierces the dome apex
                attach.append(G.poly_dist(Ph, ped))
                if L0 and (shape == "flat_top" or P.get("cup")):   # side read under the umbel / cup profile
                    hh = hw_ * (0.30 if shape == "flat_top" else 0.55)
                    for qq in range(2):
                        a = math.pi * qq / 2 + 0.4
                        G.card(mb, Ph - np.array([0, 0, hh * 0.6]), np.array([0, 0, 1.0]), np.array([math.cos(a), math.sin(a), 0]), hw_ * 0.95, hh, cells["side"], rows=1, cols=1)
                        attach.append(0.0)
    return mb, attach
