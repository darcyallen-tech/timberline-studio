"""Timberline Studio R4 'broadleaf rosette' + R5 'fern fountain' rigs (export_bush v1.10.0, rosette_r45 1.0.0).
Ground plants: 800-1,500 tris LOD0 (or the preset's own shrub budget), LOD1 ~1/4, LOD2 6-tri sprite.
Procedural 256x512 atlas drawn in code (no image inputs, no weights). Called from export_bush.run() ONLY for presets whose rig
is broadleaf_rosette / fern_fountain; R1/R2/R3/R6/R7 code paths are untouched.
Structure: every crown is a short sunk caudex stub (|PN). Leaf/frond cards start INSIDE the stub (so every card touches its
stem); stalked parts (Oregon grape stems, balsamroot flower stalks) are |PN tubes from the crown and their cards start on the tube.
Skunk cabbage spathes are solid tubes (|PN head material). Prickly pear pads are solid lens meshes (|PN), chained edge to edge,
spines/areoles painted in the pad texture only; its few flowers are |TN cards on the pad rims.
Modes (exporter.mode): fern | rosette | stems | pads."""
from __future__ import annotations
import json, math, time
from pathlib import Path
import numpy as np
import bpy

VERSION = "rosette_r45 1.1.0"   # 1.1 (0.1.58): mode "opuntia" (prickly pear rework); other modes unchanged
AW, AH = 256, 512
CELLS = {"A": (0, 0, 128, 256), "B": (128, 0, 128, 256), "C": (0, 256, 128, 256), "D": (128, 256, 128, 256)}
T30 = math.tan(math.radians(30))
DEF = {"mode": "rosette", "leaf_shape": "paddle", "leaf_rgb": [0.25, 0.42, 0.14], "leaf_rgb2": None, "vein_rgb": None,
       "accent_rgb": None, "accent_shape": None, "head_rgb": [0.85, 0.75, 0.15], "bark_rgb": [0.35, 0.25, 0.16], "gloss": 0.35,
       "crowns": 1, "crown_r": 0.03, "base_r": 0.06, "tilt_deg": [15, 60], "leaf_len": [0.6, 1.0], "leaf_w": 0.3, "arch": 0.25,
       "cup": 0.3, "rows": 6, "cols": 1, "rows1": 2, "stalks": 0, "stalk_h": [0.8, 1.0], "head_m": 0.1, "spathes": 0,
       "stems": 0, "leaf_start": 0.25, "lod0_budget": [800, 1500], "lod0_target": 1150, "dead_frac": 0.0}


def nrm(v):
    v = np.asarray(v, float); n = np.linalg.norm(v); return v / n if n > 1e-12 else v


# ------------------------------------------------------------------------------------------- atlas (drawn in code)
def _shape_w(shape, t):
    """half-width (0..1 of the cell half-width) of a leaf outline at t (0 = base/bottom, 1 = tip)."""
    if shape == "paddle":     # skunk cabbage: short petiole, broad paddle widest above the middle, round tip
        return 0.06 if t < 0.1 else 0.95 * math.sin(math.pi * min((t - 0.1) / 0.9, 1.0) ** 0.8) ** 0.55
    if shape == "arrow":      # balsamroot: sagittate - widest at the base lobes, straight taper to a point
        return 0.05 if t < 0.1 else 0.95 * (1 - (t - 0.1) / 0.9) ** 0.55 * min(1.0, 0.75 + 2.5 * (t - 0.1))
    if shape == "pad":        # prickly pear: obovate pad filling the cell
        return 0.97 * math.sqrt(max(0.0, 1 - ((t - 0.55) / 0.55) ** 2))
    return 0.5


def _paint_leaf(rgb, a, X, Y, Wc, Hc, shape, col, vein, rng):
    yy, xx = np.mgrid[Y:Y + Hc, X:X + Wc]
    t = 1.0 - (yy - Y + 0.5) / Hc                      # bottom row = base
    cx = X + Wc / 2 + Wc * 0.04 * np.sin(t * 3.0 + rng.uniform(0, 6))
    hw = np.vectorize(lambda tt: _shape_w(shape, tt))(t[:, 0])[:, None] * (Wc / 2 - 2)
    m = np.abs(xx - cx) <= hw
    d = np.abs(xx - cx) / np.maximum(hw, 1)
    c = np.asarray(col, np.float32)[None, None] * (0.82 + 0.25 * t[..., None]) * (1.0 - 0.18 * d[..., None] ** 2)
    c = c + rng.normal(0, 0.015, c.shape).astype(np.float32)
    if vein is not None:
        vm = (np.abs(xx - cx) < 1.6) | ((np.abs(((yy - Y) + np.abs(xx - cx) * 0.6) % (Hc * 0.11)) < 1.2) & (d < 0.85))
        c = np.where(vm[..., None], np.asarray(vein, np.float32), c)
    sr, sa = rgb[Y:Y + Hc, X:X + Wc], a[Y:Y + Hc, X:X + Wc]
    sr[m] = np.clip(c[m], 0, 1); sa[m] = 1.0
    if shape == "pad":   # areoles + spines as texture only
        for _ in range(60):
            px, py = rng.uniform(X + 6, X + Wc - 6), rng.uniform(Y + 6, Y + Hc - 6)
            if m[int(py - Y), int(px - X)]:
                rgb[int(py) - 1:int(py) + 2, int(px) - 1:int(px) + 2] = (0.72, 0.68, 0.5)


def _paint_frond(rgb, a, X, Y, Wc, Hc, col, rng, stipe=0.14, ss=2):
    """pinnate frond: green rachis + ~26 pairs of linear pinnae, bare stipe at the bottom (card base)."""
    cx = X + Wc / 2; by = Y + Hc - 1
    for yy in range(int(by - Hc * stipe), by + 1):   # stipe, thickening to a scaly base
        hw = 3 + int(5 * max(0.0, 1 - (by - yy) / (Hc * 0.06)))
        rgb[yy, int(cx) - hw:int(cx) + hw + 1] = np.asarray(col) * 0.75 if hw == 3 else (0.36, 0.26, 0.15); a[yy, int(cx) - hw:int(cx) + hw + 1] = 1
    n = 26
    for k in range(n):
        t = stipe + (1 - stipe) * (k + 0.5) / n
        y0 = by - t * (Hc - 4)
        L = (Wc / 2 - 3) * (math.sin(math.pi * min(0.15 + 0.85 * (t - stipe) / (1 - stipe), 1.0)) ** 0.6) * (1 - 0.35 * (t - stipe))
        cc = np.clip(np.asarray(col) * rng.uniform(0.85, 1.12), 0, 1)
        for sgn in (-1, 1):
            for s in np.linspace(0, 1, int(L) + 2):
                x = cx + sgn * s * L; y = y0 - s * L * 0.35
                w = max(1.0, 2.6 * ss / 2 * (1 - s) ** 0.5)
                ya, yb, xa, xb = int(y - w), int(y + w + 1), int(x - 0.8), int(x + 1.8)
                xa, xb = max(xa, X + 1), min(xb, X + Wc - 1); ya = max(ya, Y + 1)
                if yb > ya and xb > xa:
                    rgb[ya:yb, xa:xb] = cc * (0.9 + 0.2 * s); a[ya:yb, xa:xb] = 1
        rgb[int(y0) - 1:int(y0) + 1, int(cx) - 1:int(cx) + 2] = np.asarray(col) * 0.7; a[int(y0) - 1:int(y0) + 1, int(cx) - 1:int(cx) + 2] = 1


def _paint_frond_solid(rgb, a, X, Y, Wc, Hc, col, rng, stipe=0.14, ss=2):
    """1.0.2 (0.1.27, Darcy: ferns read see-through): one solid lance-shaped frond silhouette ("one brush stroke").
    Same envelope as the 26 pinna pairs of _paint_frond, but the alpha is FILLED out to a lightly scalloped edge, so the
    card keeps its coverage through every mip level (the thin 1-2 px pinnae with gaps averaged to < 50 % alpha at game
    distance and alpha-tested away). Pinnae are only hinted in colour (soft diagonal bands + darker rachis), no micro detail."""
    cx = X + Wc / 2; by = Y + Hc - 1
    for yy in range(int(by - Hc * stipe), by + 1):   # stipe, thickening to a scaly base (as before)
        hw = 3 + int(5 * max(0.0, 1 - (by - yy) / (Hc * 0.06)))
        rgb[yy, int(cx) - hw:int(cx) + hw + 1] = np.asarray(col) * 0.75 if hw == 3 else (0.36, 0.26, 0.15); a[yy, int(cx) - hw:int(cx) + hw + 1] = 1
    n = 26; col = np.asarray(col, np.float32)
    yy, xx = np.mgrid[Y:Y + Hc, X:X + Wc]
    t = (by - yy) / (Hc - 4)                                      # 0 at card base, 1 at the tip
    u = np.clip((t - stipe) / (1 - stipe), 0, 1)
    env = (Wc / 2 - 3) * (np.sin(np.pi * np.minimum(0.15 + 0.85 * u, 1.0)) ** 0.6) * (1 - 0.35 * u)
    dx = np.abs(xx - cx)
    env = env * 0.82                                              # sword-fern blade: a little narrower than the pinna fan
    ph = (u * n + dx / max(Wc, 1) * 1.4) % 1.0                    # pinna phase, pinnae angle up toward the tip
    edge = env * (0.6 + 0.4 * (1.0 - ph) ** 1.5)                  # comb edge: pinna tips reach the envelope, solid core ~60 %
    m = (t > stipe) & (t < 1.0) & (dx <= edge) & (env > 1.0)
    shade = 0.92 + 0.14 * np.cos(ph * 2 * np.pi) * np.clip(dx / np.maximum(env, 1), 0, 1) + 0.08 * u
    c = col[None, None] * shade[..., None] * (1.0 - 0.12 * np.clip(dx / np.maximum(env, 1), 0, 1)[..., None] ** 2)
    c = np.where((dx < 1.6)[..., None], col[None, None] * 0.7, c)  # rachis
    c = np.clip(c + rng.normal(0, 0.012, c.shape).astype(np.float32), 0, 1)
    sr, sa = rgb[Y:Y + Hc, X:X + Wc], a[Y:Y + Hc, X:X + Wc]
    sr[m] = c[m]; sa[m] = 1.0


def _paint_holly(rgb, a, X, Y, Wc, Hc, col, rng):
    """Oregon grape: compound leaf - rachis + 3-4 pairs of spiny holly leaflets + terminal leaflet."""
    cx = X + Wc / 2; by = Y + Hc - 1
    rgb[int(by - Hc * 0.95):by + 1, int(cx) - 1:int(cx) + 2] = np.asarray(col) * 0.7; a[int(by - Hc * 0.95):by + 1, int(cx) - 1:int(cx) + 2] = 1
    rgb[int(by - Hc * 0.06):by + 1, int(cx) - 7:int(cx) + 8] = np.asarray(col) * 0.6; a[int(by - Hc * 0.06):by + 1, int(cx) - 7:int(cx) + 8] = 1   # leaf base
    yy, xx = np.mgrid[Y:Y + Hc, X:X + Wc]
    pts = [(t, s) for t in (0.3, 0.48, 0.66, 0.82) for s in (-1, 1)] + [(0.93, 0)]
    for t, s in pts:
        lx = cx + s * Wc * 0.22; ly = by - t * Hc + (0 if s == 0 else Hc * 0.02)
        L, W = Hc * 0.1, Wc * 0.2
        ang = s * 0.5
        u = (xx - lx) * math.cos(ang) + (yy - ly) * math.sin(ang); v = -(xx - lx) * math.sin(ang) + (yy - ly) * math.cos(ang)
        rr = (u / W) ** 2 + (v / L) ** 2
        spike = 1 + 0.18 * np.cos(np.arctan2(v, u) * 7)
        m = rr <= spike
        cc = np.clip(np.asarray(col) * rng.uniform(0.85, 1.15) + rng.normal(0, 0.02, 3), 0, 1)
        rgb[Y:Y + Hc, X:X + Wc][m] = cc * (1.05 - 0.2 * np.clip(rr[m], 0, 1))[:, None]; a[Y:Y + Hc, X:X + Wc][m] = 1
        if s != 0:   # petiolule joins leaflet to the rachis
            for q in np.linspace(0, 1, 20):
                x = int(cx + (lx - cx) * q); y = int(ly)
                rgb[y - 1:y + 1, x:x + 1] = np.asarray(col) * 0.7; a[y - 1:y + 1, x:x + 1] = 1


def _paint_flower(rgb, a, X, Y, Wc, Hc, kind, col, rng, stalk_col):
    """C cell flowers. Stalk from the bottom edge to the bloom (card base sits on the plant's stem/stalk)."""
    cx = X + Wc / 2; by = Y + Hc - 1; fy = Y + Hc * 0.45
    rgb[int(fy):by + 1, int(cx) - 2:int(cx) + 3] = stalk_col; a[int(fy):by + 1, int(cx) - 2:int(cx) + 3] = 1
    rgb[int(by - Hc * 0.06):by + 1, int(cx) - 7:int(cx) + 8] = stalk_col; a[int(by - Hc * 0.06):by + 1, int(cx) - 7:int(cx) + 8] = 1   # sheath on the stalk
    yy, xx = np.mgrid[Y:Y + Hc, X:X + Wc]
    rgb, a = rgb[Y:Y + Hc, X:X + Wc], a[Y:Y + Hc, X:X + Wc]
    if kind == "daisy":       # balsamroot head: yellow rays + darker disc
        ang = np.arctan2(yy - fy, xx - cx); r = np.hypot(yy - fy, xx - cx)
        R = Wc * 0.44 * (0.75 + 0.25 * np.abs(np.cos(ang * 7)))
        m = r <= R; rgb[m] = np.asarray(col); a[m] = 1
        md = r <= Wc * 0.14; rgb[md] = (0.55, 0.38, 0.08)
    elif kind == "raceme":    # Oregon grape: upright cluster of yellow dots
        for k in range(70):
            t = rng.uniform(0, 1); x = cx + rng.normal(0, Wc * 0.13) * (1 - 0.5 * t); y = fy + Hc * 0.25 - t * Hc * 0.62
            r = rng.uniform(2.5, 4.5); m = (yy - y) ** 2 + (xx - x) ** 2 <= r * r
            rgb[m] = np.clip(np.asarray(col) * rng.uniform(0.85, 1.1), 0, 1); a[m] = 1
    elif kind == "cup":       # prickly pear flower: yellow cup
        m = ((xx - cx) / (Wc * 0.36)) ** 2 + ((yy - fy) / (Hc * 0.16)) ** 2 <= 1
        rgb[m] = np.asarray(col); a[m] = 1


def r45_atlas(q, rng):
    ss = 2; H2, W2 = AH * ss, AW * ss
    rgb = np.zeros((H2, W2, 3), np.float32); a = np.zeros((H2, W2), np.float32)
    col = np.asarray(q["leaf_rgb"], np.float32); col2 = np.asarray(q.get("leaf_rgb2") or (col * 1.12), np.float32)
    sh = q["leaf_shape"]; cells = {}
    for cn, (x, y, w, h) in CELLS.items():
        X, Y, Wc, Hc = x * ss, y * ss, w * ss, h * ss
        if cn in ("A", "B"):
            c = col if cn == "A" else col2
            if sh == "frond":
                (_paint_frond if q.get("frond_style") == "pinnae" else _paint_frond_solid)(rgb, a, X, Y, Wc, Hc, c, rng)
            elif sh == "holly":
                _paint_holly(rgb, a, X, Y, Wc, Hc, c, rng)
            else:
                _paint_leaf(rgb, a, X, Y, Wc, Hc, sh, c, q.get("vein_rgb"), rng)
            cells[cn] = (x, y, w, h)
        elif cn == "C" and q.get("accent_shape"):
            _paint_flower(rgb, a, X, Y, Wc, Hc, q["accent_shape"], q["accent_rgb"], rng, col * 0.8)
            cells[cn] = (x, y, w, h)
        elif cn == "D" and sh == "frond" and q.get("dead_frac", 0) > 0:   # older, browning fronds for the lower skirt
            (_paint_frond if q.get("frond_style") == "pinnae" else _paint_frond_solid)(rgb, a, X, Y, Wc, Hc, np.asarray([0.42, 0.33, 0.16], np.float32), rng)
            cells[cn] = (x, y, w, h)
    rgb = rgb.reshape(AH, ss, AW, ss, 3).mean((1, 3)); al = a.reshape(AH, ss, AW, ss).mean((1, 3))
    rgb = np.where(al[..., None] > 0, rgb / np.maximum(al[..., None], 1e-6), 0)
    return np.dstack([rgb, al]).astype(np.float32), cells, {"shape": sh, "accent": q.get("accent_shape")}


# ------------------------------------------------------------------------------------------- geometry
def _crowns(q, rng):
    n = int(q["crowns"]); out = []
    for i in range(n):
        if n == 1:
            c = np.zeros(2)
        else:
            a = 2 * math.pi * i / n + rng.uniform(-0.4, 0.4); c = np.array([math.cos(a), math.sin(a)]) * (q["base_r"] - q["crown_r"]) * rng.uniform(0.6, 1.0)
        out.append(c)
    return out


def _leaf_card(mb, EB, q, rng, lod, crown, sink, k, nk, cells, att, kind="leaf"):
    """One leaf/frond: base inside the crown stub, tilted out by golden-angle azimuth, arched; tip kept above ground."""
    lo_t, hi_t = q["tilt_deg"]
    az = (k * 2.39996 + rng.uniform(-0.25, 0.25)) % (2 * math.pi)
    f = rng.uniform(0, 1)
    tilt = math.radians(lo_t + (hi_t - lo_t) * f)
    L = q["height_m"] * rng.uniform(*q["leaf_len"]) * (1.0 + 0.25 * f)
    up = nrm([math.sin(tilt) * math.cos(az), math.sin(tilt) * math.sin(az), math.cos(tilt)])
    side = np.array([-math.sin(az), math.cos(az), 0.0])
    zb = rng.uniform(-0.3, 0.9) * q["_stub_h"]
    base = np.array([crown[0], crown[1], zb]) + up * 0.0
    bend = q["arch"] * (0.4 + 1.2 * f) * (1.0 if lod == 0 else 0.7)
    zt = zb + up[2] * L
    bend = float(min(bend, max(0.0, (zt - 0.03) / L)))      # tip never sinks into flat ground
    w = q["leaf_w"] * rng.uniform(0.85, 1.15) * (1.0 if lod == 0 else 1.3)
    rows = int(q["rows"]) if lod == 0 else int(q["rows1"]); cols = int(q["cols"]) if lod == 0 else 1
    names = ["A", "B"] + (["D"] if "D" in cells else [])
    cn = "D" if ("D" in cells and f > 1 - q.get("dead_frac", 0)) else names[k % 2]
    mb.cur_ax = None
    EB.card(mb, base, up, side, w, L, cells[cn], rows=rows, cols=cols, bend=bend, droop=q["cup"] if cols > 1 else 0.0, mat=q["_lm"])
    att.append(("leaf", base.copy(), np.array([crown[0], crown[1], -sink]), np.array([crown[0], crown[1], q["_stub_h"]]), q["crown_r"]))


def _flower_cards(mb, EB, q, rng, tip, cells, att, n=2, size=None):
    size = size or q["head_m"]
    a0 = rng.uniform(0, math.pi)
    for j in range(n):
        az = a0 + math.pi * j / n
        side = np.array([math.cos(az), math.sin(az), 0.0])
        up = nrm([0.25 * math.sin(az), -0.25 * math.cos(az), 1.0])
        base = tip - up * size * 0.45     # stalk drawn in the cell from the card's bottom edge to the bloom: it overlaps the plant stalk
        mb.cur_ax = None
        EB.card(mb, base, up, side, size, size * 2, cells["C"], rows=1, cols=1, mat=q["_lm"])
        att.append(("flower", base + up * size * 0.45, tip, tip, 0.006))


def build(q, cells, rng, lod, fill, sink, EB, ET):
    mb = ET.MB(); att = []; mode = q["mode"]; H = q["height_m"]
    if mode == "opuntia":
        return _build_opuntia(q, cells, rng, lod, fill, sink, EB, ET, att)
    if mode == "pads":
        return _build_pads(q, cells, rng, lod, fill, sink, EB, ET, att)
    crowns = _crowns(q, rng)
    for c in crowns:   # caudex stub per crown (|PN): from below the 30 deg plane to just above ground
        mb.cur_ax = None
        EB.tube(mb, np.array([[c[0], c[1], -sink], [c[0], c[1], q["_stub_h"]]]), q["crown_r"], q["crown_r"] * 0.8, 6 if lod == 0 else 4, mat=0, v_scale=6.0)
    stalk_pts = []
    ns = int(q["stems"]) if lod == 0 else max(1, int(q["stems"]) // 2) if q["stems"] else 0
    for i in range(ns):    # Oregon grape woody stems
        c = crowns[i % len(crowns)]; az = i * 2.39996 + rng.uniform(-0.3, 0.3); lean = rng.uniform(0.15, 0.5)
        hgt = H * rng.uniform(0.7, 1.0)
        top = np.array([c[0] + lean * hgt * math.cos(az), c[1] + lean * hgt * math.sin(az), hgt])
        b = np.array([c[0], c[1], q["_stub_h"] * 0.5])
        pts = np.array([b + (top - b) * t + [0, 0, 0.04 * math.sin(math.pi * t)] for t in np.linspace(0, 1, 5 if lod == 0 else 3)])
        mb.cur_ax = None
        EB.tube(mb, pts, 0.009, 0.005, 5 if lod == 0 else 3, mat=0, v_scale=6.0)
        stalk_pts.append(pts)
    nst = int(q["stalks"]) if lod == 0 else max(1, int(q["stalks"]) // 2) if q["stalks"] else 0
    for i in range(nst):   # balsamroot flower stalks (|PN) + head cards
        c = crowns[i % len(crowns)]; az = i * 2.39996 + 1.1 + rng.uniform(-0.3, 0.3); lean = rng.uniform(0.1, 0.3)
        hgt = H * rng.uniform(*q["stalk_h"])
        top = np.array([c[0] + lean * hgt * math.cos(az), c[1] + lean * hgt * math.sin(az), hgt])
        b = np.array([c[0], c[1], q["_stub_h"] * 0.5])
        pts = np.array([b + (top - b) * t + [0, 0, 0.0] for t in np.linspace(0, 1, 4 if lod == 0 else 2)])
        mb.cur_ax = None
        EB.tube(mb, pts, 0.005, 0.004, 4 if lod == 0 else 3, mat=0, v_scale=6.0)
        _flower_cards(mb, EB, q, rng, top, cells, att, n=2 if lod == 0 else 1)
    nsp = int(q["spathes"]) if lod == 0 else max(1, int(q["spathes"]) // 2) if q["spathes"] else 0
    for i in range(nsp):   # skunk cabbage spathe: solid yellow hood (2 tubes) rising out of the crown
        c = crowns[i % len(crowns)]; az = rng.uniform(0, 2 * math.pi); hgt = rng.uniform(0.22, 0.34)
        b = np.array([c[0], c[1], 0.0]); mid = b + [0.03 * math.cos(az), 0.03 * math.sin(az), hgt * 0.55]
        top = b + [0.06 * math.cos(az), 0.06 * math.sin(az), hgt]
        sd = 8 if lod == 0 else 4
        mb.cur_ax = None
        EB.tube(mb, np.array([b, b * 0.5 + mid * 0.5, mid]), 0.025, 0.05, sd, mat=2, v_scale=3.0)
        mb.cur_ax = None
        EB.tube(mb, np.array([mid, mid * 0.5 + top * 0.5, top]), 0.05, 0.006, sd, mat=2, v_scale=3.0)
    n = int(round(fill)); per = max(1, len(crowns))
    if stalk_pts:   # leaves along the stems (start on the stem centre line)
        for k in range(n):
            pts = stalk_pts[k % len(stalk_pts)]
            t = q["leaf_start"] + (1 - q["leaf_start"]) * ((k // len(stalk_pts)) * 0.618 % 1.0)
            Ls = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))]); s = t * Ls[-1]
            j = min(int(np.searchsorted(Ls, s)) - 1, len(pts) - 2); j = max(j, 0)
            p = pts[j] + (pts[j + 1] - pts[j]) * ((s - Ls[j]) / max(Ls[j + 1] - Ls[j], 1e-9))
            az = k * 2.39996 + rng.uniform(-0.4, 0.4); tilt = math.radians(rng.uniform(*q["tilt_deg"]))
            up = nrm([math.sin(tilt) * math.cos(az), math.sin(tilt) * math.sin(az), math.cos(tilt)])
            side = np.array([-math.sin(az), math.cos(az), 0.0])
            L = q["height_m"] * rng.uniform(*q["leaf_len"]); w = q["leaf_w"] * rng.uniform(0.85, 1.15) * (1.0 if lod == 0 else 1.3)
            bend = float(min(q["arch"], max(0.0, (p[2] + up[2] * L - 0.03) / L)))
            mb.cur_ax = None
            EB.card(mb, p, up, side, w, L, cells["AB"[k % 2]], rows=int(q["rows"]) if lod == 0 else int(q["rows1"]), cols=1, bend=bend, mat=q["_lm"])
            att.append(("leaf", p.copy(), pts[j], pts[j + 1], 0.009))
        for pts in stalk_pts:   # bloom racemes on the stem tips
            if "C" in cells:
                _flower_cards(mb, EB, q, rng, pts[-1], cells, att, n=2 if lod == 0 else 1)
    else:
        for k in range(n):
            _leaf_card(mb, EB, q, rng, lod, crowns[k % per], sink, k // per + (k % per) * 7, n, cells, att)
    mb._att = att
    return mb, att


def _lens(mb, c, ex, ey, en, w, l, th, ring, inner, mat, uvr):
    """solid pad: lens-shaped closed mesh (two domed faces), planar UV onto the pad cell."""
    x0, y0, cw, ch = uvr
    def uv(px, py):
        return ((x0 + (0.5 + 0.5 * px) * cw) / AW, 1.0 - (y0 + (0.5 - 0.5 * py) * ch) / AH)
    outer = []
    for k in range(ring):
        a = 2 * math.pi * k / ring; px, py = math.cos(a), math.sin(a)
        outer.append((mb.add_v(c + ex * w / 2 * px + ey * l / 2 * py), uv(px, py)))
    for sgn in (1, -1):
        cen = (mb.add_v(c + en * sgn * th / 2), uv(0, 0))
        prev = outer
        if inner:
            ir = []
            for k in range(ring):
                a = 2 * math.pi * k / ring; px, py = 0.6 * math.cos(a), 0.6 * math.sin(a)
                ir.append((mb.add_v(c + ex * w / 2 * px + ey * l / 2 * py + en * sgn * th * 0.4), uv(px, py)))
            for k in range(ring):
                k2 = (k + 1) % ring
                qd = [outer[k], outer[k2], ir[k2], ir[k]] if sgn > 0 else [outer[k2], outer[k], ir[k], ir[k2]]
                mb.face([i for i, _ in qd], [u for _, u in qd], mat=mat)
            prev = ir
        for k in range(ring):
            k2 = (k + 1) % ring
            tri = [prev[k], prev[k2], cen] if sgn > 0 else [prev[k2], prev[k], cen]
            mb.face([i for i, _ in tri], [u for _, u in tri], mat=mat)


def _build_pads(q, cells, rng, lod, fill, sink, EB, ET, att):
    """Prickly pear: root pads stand in the ground; each further pad grows from the upper rim of an earlier pad."""
    mb = ET.MB(); n = max(1, int(round(fill))); pads = []
    nroot = max(2, min(4, n // 5))
    for i in range(n):
        fit = False
        for _try in range(8):   # keep the clump inside the preset's height and spread (retry parent/angle)
            if i < nroot:
                az = 2 * math.pi * i / nroot + rng.uniform(-0.4, 0.4); r = q["base_r"] * rng.uniform(0.15, 0.5)
                foot = np.array([r * math.cos(az), r * math.sin(az), -sink]); tilt = math.radians(rng.uniform(10, 35)); parent = None
            else:
                j = int(rng.integers(max(0, len(pads) - 4), len(pads))) if rng.uniform() < 0.5 else int(rng.integers(0, len(pads)))
                pc, pex, pey, pen, pw, pl, _, _ = pads[j]
                a = rng.uniform(0.2, 0.8) * math.pi
                foot = pc + pex * pw / 2 * math.cos(a) * 0.85 + pey * pl / 2 * math.sin(a) * 0.85
                az = math.atan2(foot[1], foot[0]) + rng.uniform(-1.2, 1.2); tilt = math.radians(rng.uniform(10, 55)); parent = j
            l = q["height_m"] * rng.uniform(0.45, 0.65) * (1.0 if i < nroot else rng.uniform(0.7, 1.0)); w = l * rng.uniform(0.6, 0.75)
            ey = nrm([math.sin(tilt) * math.cos(az), math.sin(tilt) * math.sin(az), math.cos(tilt)])
            ex = nrm(np.cross(ey, [0, 0, 1.0]) if abs(ey[2]) < 0.99 else [1, 0, 0])
            rot = rng.uniform(-0.6, 0.6); ex = nrm(ex * math.cos(rot) + np.cross(ey, ex) * math.sin(rot)); en = nrm(np.cross(ex, ey))
            c = foot + ey * l / 2 * 0.95; tip = c + ey * l / 2
            if tip[2] <= q["height_m"] * 0.85 and math.hypot(tip[0], tip[1]) <= q["spread_m"] * 0.5 and c[2] - l * 0.3 > -sink:
                fit = True
                break
        if not fit and i >= nroot:   # no placement inside the preset envelope: put the pad flat-ish on the lowest pad instead
            pc, pex, pey, pen, pw, pl, _, _ = min(pads, key=lambda p_: p_[0][2]); parent = pads.index(min(pads, key=lambda p_: p_[0][2]))
            foot = pc + pex * pw / 2 * 0.85; az = math.atan2(foot[1], foot[0]); tilt = math.radians(70)
            ey = nrm([math.sin(tilt) * math.cos(az), math.sin(tilt) * math.sin(az), math.cos(tilt)])
            ex = nrm(np.cross(ey, [0, 0, 1.0])); en = nrm(np.cross(ex, ey)); l *= 0.8; w *= 0.8; c = foot + ey * l / 2 * 0.95
        _lens(mb, c, ex, ey, en, w, l, 0.025, 10 if lod == 0 else 8, lod == 0, 0, cells["A"])
        pads.append((c, ex, ey, en, w, l, foot, parent))
        if parent is not None:   # child foot must lie inside the parent pad outline (pads grow from the parent's rim)
            pc_, pex_, pey_, _, pw_, pl_, _, _ = pads[parent]
            att.append(("pad", foot, pc_, pc_, 0.5 * max(pw_, pl_)))
    nfl = int(q.get("flowers", 3)) if lod == 0 else 1
    for k in range(min(nfl, len(pads))):   # flowers on the rims of the highest pads (|TN cards)
        c, ex, ey, en, w, l, _, _ = sorted(pads, key=lambda p: -(p[0][2] + p[2][2] * p[5] / 2))[k]
        tip = c + ey * l / 2 * 0.9
        _flower_cards(mb, EB, q, rng, tip, cells, att, n=2 if lod == 0 else 1, size=0.05)
    mb._att = att
    return mb, att


def ntris(mb):
    return sum(max(len(fc) - 2, 1) for fc in mb.f)


def attach_ok(att, tol=0.02):
    """Every card base must lie on its stem: within the stem/stub radius (+tol) of the stem segment."""
    bad = 0; worst = 0.0
    for kind, p, a, b, r in att:
        ab = b - a; t = float(np.clip(np.dot(p - a, ab) / max(np.dot(ab, ab), 1e-12), 0, 1)); d = float(np.linalg.norm(p - (a + ab * t))) - r
        worst = max(worst, d)
        if d > tol:
            bad += 1
    return bad, worst


# ------------------------------------------------------------------------------------------- 1.1.0 (0.1.58): opuntia
# Prickly pear rework (0.1.57 review: brown bulky folded blobs with flat yellow discs). mode "opuntia":
#  * pads: thick-but-flat obovate SOLID meshes - domed faces + a narrow rim band, narrow at the base joint - chained
#    rim-to-base; 2-3 rooted pads, the rest lean out 35-80 deg so the clump stays low and spreading. Pad placement uses
#    only the seed, so LOD0 and LOD1 carry the identical pads (LOD1 = same outline, coarser lens, shared rim).
#  * own opaque |PN pad texture set ({id}_pad_alb/nrm/mga.tga): green with soft glaucous mottling, areoles in a quincunx
#    lattice with pale spine tufts - painted only, never modelled.
#  * flowers: green ovary tube on an upper pad rim + a cup of 8 obovate yellow petal cards (|TN, orange-flushed base) around
#    a stamen boss; flower axis kept within 30 deg of vertical so no petal faces the ground.
OP_CELLS = {"petal": (0, 0, 128, 256), "stamen": (128, 0, 128, 128)}
OP_DEF = {"pad_len": [0.075, 0.12], "pad_aspect": [0.72, 0.88], "pad_thick": 0.16, "roots": 4, "lean_deg": [40, 80], "upright_frac": 0.3, "max_children": 2,
          "pad_rgb": [0.33, 0.48, 0.24], "pad_rgb2": [0.43, 0.56, 0.33], "rim_rgb": [0.40, 0.40, 0.24], "areole_rgb": [0.30, 0.24, 0.16],
          "spine_rgb": [0.86, 0.82, 0.68], "petal_rgb": [0.97, 0.88, 0.40], "petal_base_rgb": [0.86, 0.56, 0.20],
          "stamen_rgb": [0.95, 0.90, 0.55], "stigma_rgb": [0.45, 0.62, 0.30], "flowers": 3, "petals": 8, "open_deg": [42, 58]}


def _op_sx(py):
    """obovate outline: width scale along the pad (py -1 = base joint, +1 = tip)."""
    return 0.55 + 0.45 * ((py + 1.0) / 2.0) ** 0.5


def opuntia_pad_tex(q, rng, res=256):
    yy, xx = np.mgrid[0:res, 0:res]; u = (xx + 0.5) / res * 2 - 1; v = 1 - (yy + 0.5) / res * 2   # v = +1 at the pad tip (top row)
    r = np.hypot(u / np.maximum(_op_sx(np.clip(v, -1, 1)), 1e-3), v)
    c1, c2 = np.asarray(q["pad_rgb"], np.float32), np.asarray(q["pad_rgb2"], np.float32)
    n = np.zeros((res, res), np.float32)
    for k, s in ((4, 0.5), (9, 0.3), (19, 0.2)):   # soft low-frequency mottling
        ph = rng.uniform(0, 6.3, 3)
        n += s * (np.sin(u * k + ph[0]) * np.sin(v * k * 1.3 + ph[1]) + np.sin((u + v) * k * 0.7 + ph[2])).astype(np.float32)
    g = np.clip(0.5 + 0.25 * n, 0, 1)[..., None]
    rgb = c1 * (1 - g) + c2 * g
    rgb = rgb * (0.92 + 0.10 * np.clip(1 - r, 0, 1))[..., None]
    rim = np.clip((r - 0.86) / 0.14, 0, 1)[..., None]
    rgb = rgb * (1 - rim * 0.6) + np.asarray(q["rim_rgb"], np.float32) * rim * 0.6
    h = (0.5 + 0.08 * n).astype(np.float32)
    step = res / 7.0
    for iy in range(-1, 9):
        for ix in range(-1, 9):
            cx = (ix + 0.5 * (iy % 2)) * step + rng.uniform(-2, 2); cy = iy * step + rng.uniform(-2, 2)
            pu, pv = cx / res * 2 - 1, 1 - cy / res * 2
            if not (0 <= cx < res and 0 <= cy < res) or math.hypot(pu / max(_op_sx(min(max(pv, -1.0), 1.0)), 1e-3), pv) > 0.9:
                continue
            m = (xx - cx) ** 2 + (yy - cy) ** 2 <= 2.6 ** 2
            rgb[m] = np.asarray(q["areole_rgb"], np.float32); h[m] += 0.35
            for _ in range(int(rng.integers(3, 6))):
                a = rng.uniform(0, 2 * math.pi); L = rng.uniform(4, 8)
                for t in np.linspace(0.3, 1.0, 8):
                    px, py = int(cx + math.cos(a) * L * t), int(cy + math.sin(a) * L * t)
                    if 0 <= px < res and 0 <= py < res:
                        rgb[py, px] = np.asarray(q["spine_rgb"], np.float32); h[py, px] += 0.15
    return np.clip(rgb, 0, 1).astype(np.float32), np.clip(h, 0, 1).astype(np.float32)


def opuntia_atlas(q, rng):
    O = dict(OP_DEF); O.update({k: v for k, v in q.items() if k in OP_DEF})
    ss = 2; H2, W2 = AH * ss, AW * ss
    rgb = np.zeros((H2, W2, 3), np.float32); a = np.zeros((H2, W2), np.float32)
    x, y, w, h = [k * ss for k in OP_CELLS["petal"]]
    yy, xx = np.mgrid[0:h, 0:w]; u = (xx + 0.5) / w * 2 - 1; t = 1 - (yy + 0.5) / h       # t 0 = petal base (bottom edge)
    hw = 0.18 + 0.78 * np.sin(np.pi * np.clip(t * 0.62, 0, 1)) ** 0.9
    hw = np.where(t > 0.80, hw * np.sqrt(np.clip(1 - ((t - 0.80) / 0.20) ** 2, 0, 1)), hw)   # rounded tip
    m = np.abs(u) < hw
    g = np.clip(t / 0.45, 0, 1)[..., None]
    col = np.asarray(O["petal_base_rgb"], np.float32) * (1 - g) + np.asarray(O["petal_rgb"], np.float32) * g
    col = col * (0.92 + 0.08 * np.cos(u * 9))[..., None] + rng.normal(0, 0.01, col.shape).astype(np.float32)
    rgb[y:y + h, x:x + w][m] = np.clip(col[m], 0, 1); a[y:y + h, x:x + w][m] = 1
    x, y, w, h = [k * ss for k in OP_CELLS["stamen"]]
    yy, xx = np.mgrid[0:h, 0:w]; u = (xx + 0.5) / w * 2 - 1; vv = (yy + 0.5) / h * 2 - 1
    r = np.hypot(u, vv); m = r < 0.98
    col = np.where((r < 0.22)[..., None], np.asarray(O["stigma_rgb"], np.float32), np.asarray(O["stamen_rgb"], np.float32)) * np.ones((h, w, 1), np.float32)
    dots = rng.random((h, w)) < 0.18
    col = np.where((dots & (r >= 0.22))[..., None], col * 0.82, col)
    rgb[y:y + h, x:x + w][m] = col[m]; a[y:y + h, x:x + w][m] = 1
    rgb = rgb.reshape(AH, ss, AW, ss, 3).mean((1, 3)); al = a.reshape(AH, ss, AW, ss).mean((1, 3))
    rgb = np.where(al[..., None] > 0, rgb / np.maximum(al[..., None], 1e-6), 0)
    return np.dstack([rgb, al]).astype(np.float32), dict(OP_CELLS), {"shape": "opuntia_pad", "accent": "petal_cup"}


def _op_pad(mb, c, ex, ey, en, w, l, th, lod, mat):
    """One thick-but-flat pad. LOD0 (96 tris): ring of 12, rings r 1.0 / 0.62 + centre on both faces (domed), joined by a rim band.
    LOD1 (20 tris): ring of 10 fanned to a domed centre on both faces, sharing the rim. UV: planar over the whole pad texture."""
    ring = 12 if lod == 0 else 10
    rs = (1.0, 0.62) if lod == 0 else (1.0,)
    def half(r):
        return th / 2 * (0.40 + 0.60 * math.sqrt(max(0.0, 1 - r * r)))
    def vert(r, k, off):
        an = -math.pi / 2 + 2 * math.pi * k / ring; px, py = math.cos(an) * r, math.sin(an) * r
        sx = _op_sx(py)
        return mb.add_v(c + ex * (w / 2) * px * sx + ey * (l / 2) * py + en * off), (0.5 + 0.5 * px * sx, 0.5 + 0.5 * py)
    shared = None if lod == 0 else [vert(1.0, k, 0.0) for k in range(ring)]
    faces_rings = {}
    for sgn in (1, -1):
        rings = []
        for r in rs:
            if r == 1.0 and shared is not None:
                rings.append(shared)
            else:
                rings.append([vert(r, k, sgn * half(r)) for k in range(ring)])
        cen = (mb.add_v(c + en * sgn * half(0.0)), (0.5, 0.5))
        for a_, b_ in zip(rings[:-1], rings[1:]):
            for k in range(ring):
                k2 = (k + 1) % ring
                qd = [a_[k], a_[k2], b_[k2], b_[k]] if sgn > 0 else [a_[k2], a_[k], b_[k], b_[k2]]
                mb.face([i for i, _ in qd], [uv for _, uv in qd], mat=mat)
        inner = rings[-1]
        for k in range(ring):
            k2 = (k + 1) % ring
            tri = [inner[k], inner[k2], cen] if sgn > 0 else [inner[k2], inner[k], cen]
            mb.face([i for i, _ in tri], [uv for _, uv in tri], mat=mat)
        faces_rings[sgn] = rings[0]
    if shared is None:   # rim band between the two outer rings
        f_, b_ = faces_rings[1], faces_rings[-1]
        for k in range(ring):
            k2 = (k + 1) % ring
            qd = [f_[k], b_[k], b_[k2], f_[k2]]
            mb.face([i for i, _ in qd], [uv for _, uv in qd], mat=mat)


def _build_opuntia(q, cells, rng, lod, fill, sink, EB, ET, att):
    O = dict(OP_DEF); O.update({k: v for k, v in q.items() if k in OP_DEF})
    mb = ET.MB(); n = max(1, int(round(fill))); pads = []
    H, R = q["height_m"], q["spread_m"] / 2; nroot = int(min(O["roots"], n)); Z = np.array([0, 0, 1.0])

    def frame(ey, roll):
        ex = nrm(np.cross(ey, Z)) if abs(ey[2]) < 0.995 else np.array([1.0, 0, 0])
        e2 = np.cross(ey, ex); ex = nrm(ex * math.cos(roll) + e2 * math.sin(roll))
        return ex, nrm(np.cross(ex, ey))

    def extent(c, ex, ey, en, w, l, th):
        pts = np.array([c + ex * (w / 2) * _op_sx(py) * px + ey * (l / 2) * py for py in (-1, -0.6, -0.2, 0.2, 0.6, 1) for px in (-1, 0, 1)])
        dz = abs(en[2]) * th / 2
        return float(pts[:, 2].min() - dz), float(pts[:, 2].max() + dz), float(np.hypot(pts[:, 0], pts[:, 1]).max())

    for i in range(n):
        placed = None
        for _try in range(14):
            l = rng.uniform(*O["pad_len"]); w = l * rng.uniform(*O["pad_aspect"])
            if i < nroot:   # root pads lean outward from the centre: the clump starts low and wide
                az = 2 * math.pi * i / nroot + rng.uniform(-0.5, 0.5); rr = q["base_r"] * rng.uniform(0.2, 0.8)
                base = np.array([rr * math.cos(az), rr * math.sin(az), -0.015]); tilt = math.radians(rng.uniform(20, 55) if i else rng.uniform(5, 25))
                parent = None; rim = None; roll = rng.uniform(-0.6, 0.6)
            else:   # branch: a pad with < max_children children, younger generations first (no single snake chain)
                cand = [k_ for k_, p_ in enumerate(pads) if p_["kids"] < int(O["max_children"]) and p_["gen"] < 3]
                if not cand:
                    break
                wts = np.array([1.0 / (1 + pads[k_]["gen"]) for k_ in cand]); j = int(cand[int(rng.choice(len(cand), p=wts / wts.sum()))])
                P_ = pads[j]; l *= rng.uniform(0.82, 1.0) ** max(P_["gen"], 1); w = l * rng.uniform(*O["pad_aspect"])
                aa = math.pi / 2 + rng.uniform(-1.05, 1.05); py, px = math.sin(aa), math.cos(aa)
                rim = P_["c"] + P_["ex"] * (P_["w"] / 2) * px * _op_sx(py) + P_["ey"] * (P_["l"] / 2) * py
                outv = nrm(rim - P_["c"])
                hor = np.array([rim[0], rim[1], 0.0])
                hor = nrm(hor) if np.linalg.norm(hor) > 1e-3 else nrm(np.array([outv[0], outv[1], 0.0]) + 1e-6)
                az = math.atan2(hor[1] * 0.7 + outv[1] * 0.3, hor[0] * 0.7 + outv[0] * 0.3) + rng.uniform(-0.5, 0.5)
                tilt = math.radians(rng.uniform(8, 30) if rng.uniform() < float(O["upright_frac"]) else rng.uniform(*O["lean_deg"])); parent = j; roll = rng.uniform(-0.9, 0.9)
            th = w * O["pad_thick"]
            ey = nrm([math.sin(tilt) * math.cos(az), math.sin(tilt) * math.sin(az), math.cos(tilt)])
            ex, en = frame(ey, roll)
            if parent is not None:
                base = rim - ey * l * 0.10        # the child's narrow base overlaps the parent's rim: a narrow joint
            c = base + ey * l / 2
            zlo, zhi, rxy = extent(c, ex, ey, en, w, l, th)
            if zhi > H * 0.98 or rxy > R or (parent is not None and zlo < 0.004):
                continue
            if any(np.linalg.norm(c - p_["c"]) < 0.55 * min(l, p_["l"]) for k_, p_ in enumerate(pads) if k_ != parent):
                continue
            placed = {"c": c, "ex": ex, "ey": ey, "en": en, "w": w, "l": l, "th": th, "base": base, "rim": rim, "parent": parent,
                      "gen": 0 if parent is None else pads[parent]["gen"] + 1, "kids": 0}
            break
        if placed is None:
            continue
        pads.append(placed)
        if placed["parent"] is not None:
            pads[placed["parent"]]["kids"] += 1
        _op_pad(mb, placed["c"], placed["ex"], placed["ey"], placed["en"], placed["w"], placed["l"], placed["th"], lod, 0)
        if placed["parent"] is None:   # sunk root stub: rooted on 0-30 deg slopes
            b0 = placed["base"]; top = b0 + placed["ey"] * 0.012; bot = np.array([b0[0], b0[1], -sink])
            mb.cur_ax = None
            EB.tube(mb, np.array([bot, top]), 0.008, 0.006, 4, mat=0, v_scale=4.0)
            att.append(("pad", b0, bot, top, 0.008))
        else:
            att.append(("pad", placed["base"], placed["rim"], placed["rim"], 0.0))
    nfl = int(O["flowers"]) if lod == 0 else max(1, int(O["flowers"]) // 2)
    tops = sorted(range(len(pads)), key=lambda k: -(pads[k]["c"][2] + pads[k]["ey"][2] * pads[k]["l"] / 2))
    npet = int(O["petals"]) if lod == 0 else 4
    c30 = math.cos(math.radians(30))
    for k in tops[:nfl]:
        P_ = pads[k]; aa = math.pi / 2 + rng.uniform(-0.5, 0.5)
        rp = P_["c"] + P_["ex"] * (P_["w"] / 2) * math.cos(aa) * _op_sx(math.sin(aa)) + P_["ey"] * (P_["l"] / 2) * math.sin(aa)
        ax = nrm(nrm(rp - P_["c"]) * 0.45 + Z)
        if ax[2] < c30:
            hz = np.array([ax[0], ax[1], 0.0]); hz = nrm(hz) if np.linalg.norm(hz) > 1e-6 else np.array([1.0, 0, 0])
            ax = nrm(hz * math.sin(math.radians(30)) + Z * c30)
        top = rp + ax * 0.022
        mb.cur_ax = None
        EB.tube(mb, np.array([rp - ax * 0.006, rp + ax * 0.011, top]), 0.006, 0.009, 5 if lod == 0 else 3, mat=0, v_scale=3.0)   # ovary
        ref = np.array([1.0, 0, 0]) if abs(ax[0]) < 0.9 else np.array([0, 1.0, 0])
        e1 = nrm(np.cross(ax, ref)); e2 = np.cross(ax, e1)
        opn = math.radians(rng.uniform(*O["open_deg"])); a0 = rng.uniform(0, 2 * math.pi)
        for j in range(npet):
            a = a0 + 2 * math.pi * j / npet + rng.uniform(-0.12, 0.12)
            rad = e1 * math.cos(a) + e2 * math.sin(a); tan = np.cross(ax, rad)
            up = nrm(ax * math.cos(opn) + rad * math.sin(opn))
            pl = rng.uniform(0.024, 0.030) * (1.0 if lod == 0 else 1.15)
            pb = top - ax * 0.004 + rad * 0.003
            mb.cur_ax = None
            EB.card(mb, pb, up, tan, pl * 0.62, pl, cells["petal"], rows=2 if lod == 0 else 1, cols=1, mat=q["_lm"])
            att.append(("flower", pb, rp, top, 0.009))
        up_in = nrm(np.cross(ax, ref)); side = np.cross(up_in, ax); sz = 0.016
        EB.card(mb, top + ax * 0.002 - up_in * sz / 2, up_in, side, sz, sz, cells["stamen"], rows=1, cols=1, normal=ax, mat=q["_lm"])
        att.append(("flower", top, rp, top, 0.009))
    mb._att = att; mb._pads = pads
    return mb, att


# ------------------------------------------------------------------------------------------- run
def run_r45(p, out, name, previews, EB, record):
    ET, BC = EB.ET, EB.BC
    t0 = time.time(); rig = record["rig"]
    q = dict(DEF); q.update(record.get("exporter", {})); q.update({k: v for k, v in p.items() if v is not None})
    kind = q["preset"]; mode = q["mode"]
    q["height_m"] = float(np.clip(q["height_m"], 0.1, 3.0)); q["spread_m"] = float(np.clip(q["spread_m"], 0.1, 3.0))
    q["density"] = float(np.clip(q.get("density", 1.0), 0.4, 2.0))
    seed = int(q.get("seed", 1)); rng = np.random.default_rng(seed)
    pid = name or q.get("name") or f"{kind}_s{seed}"
    pack = Path(out) / pid; pack.mkdir(parents=True, exist_ok=True)
    warnings = []
    EB.clear_scene()
    atlas, cells, cstats = (opuntia_atlas if mode == "opuntia" else r45_atlas)(q, np.random.default_rng(seed * 7 + 1))
    rgb = BC.bleed(atlas[..., :3], atlas[..., 3]); alpha = (atlas[..., 3] > 0.5).astype(np.float32)
    lum = rgb @ np.array([0.299, 0.587, 0.114]); rough = 1.0 - 0.5 * float(q["gloss"])
    leaf = {"alb": np.dstack([np.clip(rgb, 0.02, 1), alpha]), "nrm": np.dstack([ET.height_to_normal(lum, 1.5), np.ones_like(lum)]),
            "mga": np.dstack([np.zeros_like(lum), ET.gloss_from_rough(np.full_like(lum, rough)), np.clip(0.75 + 0.25 * lum, 0, 1)])}
    leaf_paths = ET.write_set(pack, pid, "leaf", leaf)
    brgb, bh = BC.bark_strip(np.asarray(q["bark_rgb"], np.float32), np.random.default_rng(seed + 99), 128, prickles=False)
    bark = {"alb": np.dstack([brgb, np.ones_like(bh)]), "nrm": np.dstack([ET.height_to_normal(bh, 3.0), np.ones_like(bh)]),
            "mga": np.dstack([np.zeros_like(bh), ET.gloss_from_rough(np.full_like(bh, 0.85)), np.clip(0.7 + 0.3 * bh, 0, 1)])}
    pad_paths = {}
    if mode == "opuntia":   # 1.1: own opaque pad texture set (areoles + spines painted only), |PN
        O_ = dict(OP_DEF); O_.update({k: v for k, v in q.items() if k in OP_DEF})
        prgb, ph = opuntia_pad_tex(O_, np.random.default_rng(seed * 13 + 3))
        one = np.ones_like(ph)
        pad = {"alb": np.dstack([prgb, one]), "nrm": np.dstack([ET.height_to_normal(ph, 2.0), one]),
               "mga": np.dstack([np.zeros_like(ph), ET.gloss_from_rough(np.full_like(ph, 0.55)), np.clip(0.8 + 0.2 * ph, 0, 1)])}
        pad_paths = ET.write_set(pack, pid, "pad", pad)
        bark_paths = {}; m_bark = ET.make_mat(f"{pid}_pad|PN", pad_paths)
    elif mode == "pads":   # solid pads: opaque |PN material on the pad atlas cell (spines are texture only)
        bark_paths = {}; m_bark = ET.make_mat(f"{pid}_pad|PN", leaf_paths)
    else:
        bark_paths = ET.write_set(pack, pid, "bark", bark); m_bark = ET.make_mat(f"{pid}_bark|PN", bark_paths)
    m_leaf = ET.make_mat(f"{pid}_leaf|TN", leaf_paths, alpha=True)
    mats = [m_bark, m_leaf]; head_paths = {}; q["_lm"] = 1
    if q["spathes"]:
        hrgb, hh_ = BC.bark_strip(np.asarray(q["head_rgb"], np.float32), np.random.default_rng(seed + 7), 64, prickles=False)
        head = {"alb": np.dstack([hrgb, np.ones_like(hh_)]), "nrm": np.dstack([ET.height_to_normal(hh_, 1.0), np.ones_like(hh_)]),
                "mga": np.dstack([np.zeros_like(hh_), ET.gloss_from_rough(np.full_like(hh_, 0.6)), np.ones_like(hh_)])}
        head_paths = ET.write_set(pack, pid, "head", head); mats.append(ET.make_mat(f"{pid}_spathe|PN", head_paths))
    H = q["height_m"]
    sink = float(q.get("sink_m") or (q["base_r"] * T30 + 0.04)); q["sink_m"] = round(sink, 4)
    q["_stub_h"] = float(q.get("stub_h", 0.03))
    brng = lambda: np.random.default_rng(seed * 31 + 5)
    bld = lambda lod, f: build(q, cells, brng(), lod, f, sink, EB, ET)
    lo, hi = q["lod0_budget"]; tgt = int(q["lod0_target"])
    unit0 = (ntris(bld(0, 1)[0]) - ntris(bld(0, 0)[0]) if mode != "pads" else ntris(bld(0, 2)[0]) - ntris(bld(0, 1)[0])) if mode != "opuntia" else max(1, (ntris(bld(0, 6)[0]) - ntris(bld(0, 3)[0])) // 3)
    wood0 = ntris(bld(0, 0)[0]); n0 = max(3, int((tgt - wood0) / max(unit0, 1)))
    for _ in range(10):
        t_ = ntris(bld(0, n0)[0])
        if abs(t_ - tgt) <= max(30, unit0):
            break
        n0 = max(3, n0 + int(round((tgt - t_) / max(unit0, 1))))
        if mode == "opuntia":
            n0 = min(n0, 40)
    tgt1 = int(0.25 * t_)
    if mode in ("pads", "opuntia"):
        n1 = n0                                   # same pads, coarser lens
    else:
        unit1 = max(ntris(bld(1, 1)[0]) - ntris(bld(1, 0)[0]), 1); n1 = max(3, int((tgt1 - ntris(bld(1, 0)[0])) / unit1))
        for _ in range(8):
            t1 = ntris(bld(1, n1)[0])
            if abs(t1 - tgt1) <= max(6, unit1):
                break
            n1 = max(3, n1 + int(round((tgt1 - t1) / unit1)))
    obs, lods, atts, padsl = {}, {}, {}, {}
    for lod, f in ((0, n0), (1, n1)):
        mb, at = bld(lod, f); atts[lod] = at; padsl[lod] = getattr(mb, "_pads", None)
        obs[lod] = mb.to_object(f"{pid}_lod{lod}", mats)
    b0min, b0max = ET.bounds(obs[0])
    # ----- impostor + LOD2 (3 crossed quads = 6 tris), as R3/R7
    cam = ET.setup_render(int(q.get("samples", 24)))
    obs[1].hide_render = True
    res = 256; wv = res // 3
    zlo_vis = max(float(b0min[2]), -0.02)
    zc = (zlo_vis + b0max[2]) / 2
    cxy = ((b0min[0] + b0max[0]) / 2, (b0min[1] + b0max[1]) / 2)
    span = float(max(b0max[0] - b0min[0], b0max[1] - b0min[1]))
    scale = max((b0max[2] - zlo_vis) * 1.02, span * 1.04 * res / wv)
    imp = np.zeros((res, res, 4), np.float32)
    vdir = pack / "previews" if previews else EB.imp_tmp("r45_imp_")
    vdir.mkdir(exist_ok=True)
    for k, az in enumerate((0, 60, 120)):
        arr = ET.render_view(cam, vdir / f"impostor_view_{k}.png", wv, res, az, zc, ortho_scale=scale, cxy=cxy)
        imp[:, k * wv:(k + 1) * wv] = arr
    am = imp[..., 3] > 0.5
    meanc = imp[..., :3][am].mean(0) if am.any() else np.array([0.2, 0.3, 0.15])
    irgb = np.where(am[..., None], imp[..., :3], meanc)
    impt = {"alb": np.dstack([np.maximum(irgb, 0.03), am.astype(np.float32)]),
            "nrm": np.dstack([np.full((res, res), 0.5), np.full((res, res), 0.5), np.ones((res, res)), np.ones((res, res))]),
            "mga": np.dstack([np.zeros((res, res)), np.full((res, res), float(ET.gloss_from_rough(np.array(0.8)))), np.ones((res, res))])}
    imp_paths = ET.write_set(pack, pid, "impostor", impt)
    m_imp = ET.make_mat(f"{pid}_impostor|TN", imp_paths, alpha=True)
    mb2 = ET.MB(); wq = scale * wv / res; cam_bot = zc - scale / 2
    zlo, zhi = -sink, float(b0max[2])
    for k, az in enumerate((0, 60, 120)):
        a = math.radians(az); ax = np.array([math.cos(a), math.sin(a), 0])
        v0, v1 = max(zlo_vis - cam_bot, 0) / scale, (zhi - cam_bot) / scale
        u0 = k * wv / res; u1 = (k + 1) * wv / res
        c = np.array([cxy[0], cxy[1], 0])
        qd = [c + ax * (-wq / 2) + [0, 0, zlo], c + ax * (wq / 2) + [0, 0, zlo], c + ax * (wq / 2) + [0, 0, zhi], c + ax * (-wq / 2) + [0, 0, zhi]]
        ids = [mb2.add_v(v) for v in qd]
        nrm_ = tuple(nrm(np.cross(ax, [0, 0, 1]) * 0.5 + [0, 0, 0.8]))
        mb2.face(ids, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)], mat=0, smooth=False, lnorm=nrm_)
    obs[2] = mb2.to_object(f"{pid}_lod2", [m_imp])
    fbx = {}
    for lod in (0, 1, 2):
        fp = pack / f"{pid}_lod{lod}.fbx"
        ET.export_fbx(obs[lod], fp); fbx[f"lod{lod}"] = fp.name
        ntri, nv, mbytes = ET.mesh_stats(obs[lod]); mn, mx = ET.bounds(obs[lod])
        lods[f"lod{lod}"] = {"tris": ntri, "verts": nv, "z_min": round(float(mn[2]), 4), "z_max": round(float(mx[2]), 4),
                             "fbx_bytes": fp.stat().st_size, "mesh_bytes_est": mbytes}
    tris = {k: v["tris"] for k, v in lods.items()}
    prev = {}
    if previews:
        obs[2].hide_render = True; obs[1].hide_render = True; obs[0].hide_render = False
        pd = pack / "previews"; dist = max(H, span) * 1.9
        gm = bpy.data.materials.new("ground_preview"); ET._set_use_nodes(gm)
        gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.32, 0.27, 0.2, 1)
        for nm_, az, el, deg in (("front", 0, 8, 0), ("three_quarter", 45, 25, 0), ("top", 0, 89, None), ("slope30_side", 0, 6, 30)):
            g = None
            if deg is not None:
                bpy.ops.mesh.primitive_plane_add(size=max(H, span) * 4)
                g = bpy.context.active_object; g.data.materials.append(gm); g.rotation_euler = (0, math.radians(deg), 0)
            ET.render_view(cam, pd / f"{nm_}.png", 640, 640, az, max(H * 0.45, 0.05) if nm_ != "top" else 0.0, persp_dist=dist, elev_deg=el, transparent=False)
            prev[nm_] = f"previews/{nm_}.png"
            if g is not None:
                bpy.data.objects.remove(g, do_unlink=True)
    # ----- checks
    checks = []
    def add(i, label, ok, detail, warn=False):
        checks.append({"id": i, "label": label, "pass": bool(ok), "warn": bool(warn and ok), "detail": detail})
    add("lod0", f"LOD0 tris {lo:,}-{hi:,}", lo <= tris["lod0"] <= hi, f"{tris['lod0']} (target {tgt})")
    r1 = tris["lod1"] / max(tris["lod0"], 1)
    add("lod1", "LOD1 ~1/4", 0.18 <= r1 <= 0.32, f"{tris['lod1']} = {r1:.2f} x LOD0")
    add("lod2", "LOD2 6-tri sprite", tris["lod2"] == 6, f"{tris['lod2']} tris")
    lod2_bytes = lods["lod2"]["fbx_bytes"]
    add("lod2file", "LOD2 FBX < 262,144 B", lod2_bytes < EB.LOD2_FILE_LIMIT, f"{lod2_bytes} B")
    br = q["base_r"]
    slope = EB.slope_rooting([np.array([br, 0, -sink]), np.array([-br, 0, -sink]), np.array([0, br, -sink]), np.array([0, -br, -sink])],
                             sink, [np.array([0, 0, b0max[2]])] * 4)
    add("slope", "Rooted on 0/15/30 deg (base ring under every slope plane)", all(v["ok"] for v in slope.values()), json.dumps(slope))
    add("sink", "Sink on LOD0/1", all(abs(lods[f"lod{k}"]["z_min"] + sink) < 0.03 for k in (0, 1)), f"sink {sink:.3f}; z_min " + ", ".join(str(v["z_min"]) for v in lods.values()))
    at = {f"lod{k}": attach_ok(atts[k]) for k in (0, 1)}
    add("attach", "Every card/pad starts on its stem (<= 2 cm)", all(v[0] == 0 for v in at.values()),
        ", ".join(f"{k}: {len(atts[int(k[-1])])} cards, {v[0]} off, worst {v[1]:.3f} m" for k, v in at.items()))
    mh = float(b0max[2]); mw = span
    add("size", "Height / width near preset", abs(mh - H) / H <= 0.35 and abs(mw - q["spread_m"]) / q["spread_m"] <= 0.5,
        f"height {mh:.2f} m (preset {H}), width {mw:.2f} m (preset {q['spread_m']})")
    down = {}
    for k in (0, 1):
        nz = [pl.normal[2] for pl in obs[k].data.polygons if pl.material_index == q["_lm"]]
        down[f"lod{k}"] = int(sum(1 for z in nz if z < -0.2))
    add("facing", "No leaf card faces down", all(v == 0 for v in down.values()), json.dumps(down))
    mnames = [m.name for m in mats] + [m_imp.name]
    used0 = sorted(set(pl.material_index for pl in obs[0].data.polygons))
    add("mats", "Materials |TN cards / |PN woody & solid", m_leaf.name.endswith("|TN") and m_imp.name.endswith("|TN") and all(mats[i].name.endswith("|PN") for i in used0 if i != q["_lm"]),
        ", ".join(mnames) + f"; LOD0 uses slots {used0}")
    from tga_io import load_tga
    la = load_tga(leaf_paths["alb"]); raw = Path(leaf_paths["alb"]).read_bytes()[:18]
    add("atlas", "Leaf atlas 256x512 uncompressed TGA + alpha", la.shape[:2] == (AH, AW) and la.shape[2] == 4 and raw[2] == 2 and raw[16] == 32,
        f"{la.shape}, imagetype {raw[2]}, bpp {raw[16]}")
    alp = la[..., 3] > 127; vf = []
    for cn, (x, y, w, h) in cells.items():
        cc = alp[y:y + h, x:x + w]
        if cc.mean() < 0.005:
            continue
        vf.append((cn, cc[-12:, int(w * 0.3):int(w * 0.7)].mean() > 0.03))
    add("vflip", "Card base on the bottom edge (no flipped textures)", all(v for _, v in vf), ", ".join(f"{a}:{b}" for a, b in vf))
    if mode == "opuntia":   # 1.1: pad form gates (thick-but-flat, narrow joints, low spreading, same pads on LOD0/LOD1)
        p0, p1 = padsl[0] or [], padsl[1] or []
        same = len(p0) == len(p1) and all(np.allclose(a_["c"], b_["c"]) for a_, b_ in zip(p0, p1))
        thr = [a_["th"] / a_["w"] for a_ in p0]; low = [a_ for a_ in p0 if a_["parent"] is not None and a_["ey"][2] < math.cos(math.radians(55))]
        joints = [float(np.linalg.norm(a_["base"] - a_["rim"])) for a_ in p0 if a_["parent"] is not None]
        add("pads", "Opuntia pads: >= 6 solid pads, thick-but-flat (thickness 10-25 % of width), same pads on LOD0/LOD1", len(p0) >= 6 and same and all(0.10 <= r_ <= 0.25 for r_ in thr),
            f"{len(p0)} pads LOD0, {len(p1)} LOD1, identical layout {same}, thickness/width {min(thr):.2f}-{max(thr):.2f}" if thr else "no pads")
        add("spread", "Low spreading clump (wider than tall, some pads leaning low)", mw >= 1.15 * mh and len(low) >= 2,
            f"width {mw:.2f} m vs height {mh:.2f} m, {len(low)} pads leaning > 55 deg")
        add("joints", "Child pads joined at narrow rim joints (<= 2 cm)", all(j_ <= 0.02 for j_ in joints), f"{len(joints)} joints, worst {max(joints) if joints else 0:.3f} m")
        manifest_extra = {"pads": [{"c": [round(float(x), 4) for x in a_["c"]], "w": round(a_["w"], 4), "l": round(a_["l"], 4), "th": round(a_["th"], 4), "parent": a_["parent"]} for a_ in p0]}
    else:
        manifest_extra = {}
    ok = all(c["pass"] for c in checks)
    tex = {s: {k: {"file": Path(v).name, "bytes": Path(v).stat().st_size} for k, v in pp.items()}
           for s, pp in (("leaf", leaf_paths), ("bark", bark_paths), ("pad", pad_paths), ("head", head_paths), ("impostor", imp_paths)) if pp}
    manifest = {"ok": ok, "exporter": EB.EXPORTER, "rig": rig, "rig_version": VERSION, "kind": "bush", "preset": kind, "name": pid, "seed": seed,
                "height_m": round(mh, 3), "width_m": round(mw, 3), "sink_m": round(sink, 4), "tris": tris, "lods": lods, "fbx": fbx, "textures": tex,
                "materials": mnames, "leaf_facing": down, "units": {"lod0": n0, "lod1": n1},
                "atlas": {"w": AW, "h": AH, "cells": cells, "source": "procedural (no image inputs)", **cstats},
                "lod2_file": {"file": fbx["lod2"], "bytes": lod2_bytes, "limit": EB.LOD2_FILE_LIMIT}, "slope": slope,
                "model_path": record.get("tf3", {}).get("model_path_pattern"), "folder": record.get("tf3", {}).get("model_path_pattern", "").split("/")[3:4],
                "bush_checks": checks, "previews": prev, "params": {k: v for k, v in q.items() if not k.startswith("_")}, "warnings": warnings, "elapsed_s": round(time.time() - t0, 1), **manifest_extra}
    (pack / "manifest.json").write_text(json.dumps(manifest, indent=1, default=str))
    return {"ok": ok, "exportOk": True, "packDir": str(pack), "name": pid, "tris": tris, "checks": checks, "warnings": warnings}
