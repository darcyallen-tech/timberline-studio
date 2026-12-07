"""Timberline Studio R6 'mat' + R7 'tussock' rigs (export_bush v1.9.0, ground_r67 1.0.0).
Ground plants: 800-1,500 tris LOD0, LOD1 ~1/4, LOD2 6-tri sprite. Procedural 256x512 atlas (no image inputs, no weights).
Called from export_bush.run() ONLY for presets whose rig is mat / tussock; R1/R2/R3 code paths are untouched.
Mats: overlapping domed pads + a leafy rim whose cards run down into the ground (to -(r*tan30)), so the mat
never floats on a 30 deg slope (on flat ground the sunk part is simply buried).
Tussock: crossed, arched tuft cards from a tight sunk base; rod mode (horsetail) and cattail (rods + 6-sided seed heads |PN).
1.1.0 (export_bush 1.10.0), all opt-in per preset so every other R6/R7 preset stays byte-identical:
  mats "lobes": 2-3 creeping lobes -> uneven, lobed outline seen from above (kinnikinnick, juniper, dwarf willow);
  rods "loose_stems": separate thin horsetail stems spread over base_r with gaps (single-stem crossed cards);
  cattail "straps": more strap leaves per atlas cell, all leaf cards are straps, reaching up around the heads.
1.2.0 (export_bush 1.11.0, Kara's shape polish), opt-in per preset again: mats lobe_style "creep" (soft lobe tips, varied lobe
  lengths); horsetail/cattail use preset values only (no code change for them)."""
from __future__ import annotations
import json, math, time, tempfile
from pathlib import Path
import numpy as np
import bpy
import shrub_r3 as SR3

VERSION = "ground_r67 1.5.1"
AW, AH = 256, 512
CELLS = {"A": (0, 0, 128, 256), "B": (128, 0, 128, 256), "C": (0, 256, 128, 256), "D": (128, 256, 128, 256)}
T30 = math.tan(math.radians(30))
MAT_DEF = {"leaf_rgb": [0.2, 0.36, 0.12], "bark_rgb": [0.4, 0.28, 0.2], "accent_rgb": None, "accent_frac": 0.0, "accent_px": 3,
           "leaf_size": "small", "openness": 0.2, "crown_density": 1.0, "gloss": 0.3, "card_m": 0.22, "rim_frac": 0.3,
           "runners": 5, "lod0_budget": [800, 1500], "lod0_target": 1150, "dome": 0.6}
TUS_DEF = {"blade_rgb": [0.34, 0.48, 0.2], "tip_rgb": [0.62, 0.6, 0.38], "seed_rgb": None, "mode": "blades", "splay_deg": 35,
           "arch": 0.15, "base_r": 0.05, "card_w": 0.16, "gloss": 0.25, "head_rgb": [0.33, 0.2, 0.11], "rods": 0,
           "lod0_budget": [800, 1500], "lod0_target": 1150}


def nrm(v):
    v = np.asarray(v, float); n = np.linalg.norm(v); return v / n if n > 1e-12 else v


# ------------------------------------------------------------------------------------------- atlases
CLIP = None


def _blade(rgb, a, x0, y0, x1, y1, w, col, tipcol, n=None, curve=0.0):
    """Tapered blade from (x0,y0) (base) to (x1,y1) (tip), quadratic curve sideways; colour fades to tipcol."""
    L = math.hypot(x1 - x0, y1 - y0); n = n or int(L * 1.5) + 2
    for t in np.linspace(0, 1, n):
        x = x0 + (x1 - x0) * t + curve * L * t * t; y = y0 + (y1 - y0) * t
        ww = max(w * (1 - t) ** 0.7, 0.6)
        if CLIP is not None:   # keep the blade inside its own atlas cell (no bleeding into neighbours / no wrap-around slices)
            x = min(max(x, CLIP[0] + ww + 1), CLIP[2] - ww - 2); y = min(max(y, CLIP[1] + ww + 1), CLIP[3] - ww - 2)
        ya, yb, xa, xb = int(y - ww), int(y + ww + 1), int(x - ww), int(x + ww + 1)
        ya, xa = max(ya, 0), max(xa, 0)
        if yb <= ya or xb <= xa:
            continue
        c = np.asarray(col) * (1 - 0.6 * t * t) + np.asarray(tipcol) * 0.6 * t * t
        rgb[ya:yb, xa:xb] = c; a[ya:yb, xa:xb] = 1.0


def _dot(rgb, a, cx, cy, r, col):
    yy, xx = np.mgrid[int(cy - r):int(cy + r + 1), int(cx - r):int(cx + r + 1)]
    m = ((yy - cy) ** 2 + (xx - cx) ** 2 <= r * r) & (yy >= 0) & (xx >= 0) & (yy < a.shape[0]) & (xx < a.shape[1])
    rgb[yy[m], xx[m]] = col; a[yy[m], xx[m]] = 1.0


def tussock_atlas(q, rng):
    ss = 2; H2, W2 = AH * ss, AW * ss
    rgb = np.zeros((H2, W2, 3), np.float32); a = np.zeros((H2, W2), np.float32)
    bl = np.asarray(q["blade_rgb"], np.float32); tip = np.asarray(q["tip_rgb"], np.float32)
    stats = {"blades": 0, "heads": 0}
    for cn, (x, y, w, h) in CELLS.items():
        X, Y, Wc, Hc = x * ss, y * ss, w * ss, h * ss
        bx, by = X + Wc / 2, Y + Hc - 1
        mode = q["mode"]
        global CLIP
        CLIP = (X, Y, X + Wc, Y + Hc)
        if cn == "D" and mode == "rods":       # horsetail: jointed rod with whorls of thin branches (bottlebrush)
            for k in range(1 if q.get("loose_stems") else 3):   # 1.1.0 loose stems: ONE centred stem per card
                rx = (X + Wc * 0.5 if q.get("loose_stems") else X + Wc * (0.3 + 0.2 * k) + rng.uniform(-4, 4)); top = Y + Hc * rng.uniform(0.03, 0.15)
                _blade(rgb, a, rx, by, rx + rng.uniform(-6, 6), top, 2.2 * ss, bl * 0.9, bl * 1.05)
                for yy in np.arange(by - Hc * 0.18, top + 10, -Hc * 0.06):
                    sp = Wc * 0.22 * (0.4 + 0.6 * (yy - top) / max(by - top, 1))
                    for sgn in (-1, 1):
                        _blade(rgb, a, rx, yy, rx + sgn * sp, yy - sp * 0.5, 0.7 * ss, bl * 1.1, bl * 1.2)
                    rgb[int(yy) - 1:int(yy) + 2, int(rx) - 3:int(rx) + 4] = bl * 0.4      # dark node band
                stats["blades"] += 1
            continue
        if cn == "D" and mode == "cattail":    # broad strap leaves, few, nearly upright
            for k in range(int(q.get("straps") or 5)):
                _blade(rgb, a, bx + rng.uniform(-10, 10), by, X + Wc * rng.uniform(0.15, 0.85), Y + Hc * rng.uniform(0.02, 0.2),
                       3.2 * ss, np.clip(bl * rng.uniform(0.85, 1.1), 0, 1), tip, curve=rng.uniform(-0.1, 0.1))
                stats["blades"] += 1
            continue
        nb = 34 if cn != "C" else 26
        for k in range(nb):
            ang = rng.normal(0, 0.42 if mode != "rods" else 0.15); ln = Hc * rng.uniform(0.55, 0.97)
            ex = np.clip(bx + math.sin(ang) * ln, X + 3, X + Wc - 3); ey = max(by - math.cos(ang) * ln, Y + 3)
            col = np.clip(bl * rng.uniform(0.75, 1.2) + rng.normal(0, 0.02, 3), 0, 1)
            if mode == "rods":
                _blade(rgb, a, bx + rng.uniform(-8, 8), by, ex, ey, 1.6 * ss, col, col * 0.8)
            else:
                _blade(rgb, a, bx + rng.uniform(-6, 6), by, ex, ey, rng.uniform(1.6, 2.6) * ss, col, tip,
                       curve=float(np.sign(ang)) * q["arch"] * rng.uniform(0.3, 1.0))
            stats["blades"] += 1
            if cn == "C" and q.get("seed_rgb") is not None and k % 3 == 0:   # seed heads on taller culms
                sc = np.asarray(q["seed_rgb"], np.float32); top = Y + Hc * 0.02
                cx = np.clip(bx + math.sin(ang) * Hc * 0.6, X + 6, X + Wc - 6)
                _blade(rgb, a, bx, by, cx, top + 30, 0.9 * ss, col, sc)
                for j in range(9):
                    _dot(rgb, a, cx + (j % 2 * 2 - 1) * 2.5, top + 30 - j * 4, 2.2 * ss / 2 + 1, sc * rng.uniform(0.85, 1.05))
                stats["heads"] += 1
    CLIP = None
    rgb = rgb.reshape(AH, ss, AW, ss, 3).mean((1, 3)); al = a.reshape(AH, ss, AW, ss).mean((1, 3))
    rgb = np.where(al[..., None] > 0, rgb / np.maximum(al[..., None], 1e-6), 0)
    return np.dstack([rgb, al]).astype(np.float32), dict(CELLS), stats


# 1.4.0 (0.1.26, Darcy-approved): dedicated mat painter. Kinnikinnick / generic mat = small glossy oval leaves on trailing
# sprigs (sparse red berries), juniper = short needle sprays (blue-green), dwarf willow = small matte ovals,
# heather (0.1.26b) = fine short needle sprigs, dark green, a few pink-to-white bells. Sprigs fan out
# sideways from the card base so pads read flat and lying outward from above.
MAT_STYLE = {"kinnikinnick": "kinni", "genericgroundcovermat": "kinni", "commonjuniper": "juniper", "dwarfwillow": "willow", "heathermat": "heather"}


def _oval(rgb, a, cx, cy, ang, L, Wd, col, gloss, rng):
    """Flat oval leaf, petiole at (cx, cy) pointing along ang; gloss adds a soft highlight on one half."""
    R = L * 0.5 + 2
    mx, my = cx + math.cos(ang) * L * 0.5, cy + math.sin(ang) * L * 0.5
    x0, x1 = int(max(mx - R, 0)), int(min(mx + R + 1, a.shape[1])); y0, y1 = int(max(my - R, 0)), int(min(my + R + 1, a.shape[0]))
    if x1 <= x0 or y1 <= y0:
        return 0
    yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    dx, dy = xx - mx, yy - my; c, s_ = math.cos(ang), math.sin(ang)
    u = (dx * c + dy * s_) / (L * 0.5); v = (-dx * s_ + dy * c) / (Wd * 0.5)
    m = u * u + v * v <= 1.0
    if not m.any():
        return 0
    rim = np.clip(u * u + v * v, 0, 1)
    sh = 0.78 + 0.22 * (1 - rim) - 0.10 * np.exp(-(v * 4) ** 2)          # rounded body, darker midrib
    hl = gloss * np.exp(-(((u + 0.15) / 0.45) ** 2 + ((v + 0.35) / 0.3) ** 2))  # glossy highlight off the midrib
    col = np.asarray(col, np.float32)
    out = col[None, :] * sh[m][:, None] + hl[m][:, None] * np.array([0.55, 0.6, 0.5], np.float32)
    rgb[y0:y1, x0:x1][m] = np.clip(out, 0, 1); a[y0:y1, x0:x1][m] = 1.0
    return 1


def _sprig_path(base, ang, L, bend, n=14):
    pts = []; x, y = base; a0 = ang
    for i in range(n):
        pts.append((x, y)); a0 += bend / n
        x += math.cos(a0) * L / n; y += math.sin(a0) * L / n
    return pts


def mat_atlas(q, rng):
    """1.4.0: per-species mat painter (see MAT_STYLE); other mats reuse the R3 leaf-cluster painter as before."""
    style = MAT_STYLE.get(q.get("preset"))
    if style is None:
        qa = dict(q); qa["openness"] = q["openness"]
        atlas, cells, st = SR3.r3_atlas(qa, rng)
        return atlas, {"A": cells["clusterA"], "B": cells["clusterB"], "C": cells["sprig"], "D": cells["accent"]}, st
    ss = 2; H2, W2 = AH * ss, AW * ss
    rgb = np.zeros((H2, W2, 3), np.float32); a = np.zeros((H2, W2), np.float32)
    leaf = np.clip(np.asarray(q["leaf_rgb"], np.float32) * 1.15, 0, 1); bark = np.asarray(q["bark_rgb"], np.float32)
    if style == "juniper":
        leaf = np.clip(0.85 * (leaf * np.array([0.94, 1.0, 1.06], np.float32) + np.array([0.0, 0.02, 0.03], np.float32)) + 0.15 * leaf.mean(), 0, 1)   # blue-green, less minty (0.1.26b)
    if style == "willow":
        leaf = np.clip(0.85 * leaf + 0.15 * leaf.mean(), 0, 1)   # slightly greyed, matte
    if style == "heather":
        leaf = np.clip(leaf * np.array([0.82, 0.86, 0.8], np.float32), 0, 1)   # dark green
    # juniper (0.1.26b): darker, greyer blue-green patches (per sprig) for variation
    patch = np.clip(0.5 * leaf + 0.5 * leaf.mean() + np.array([-0.01, 0.0, 0.02], np.float32), 0, 1) * 0.8
    gloss = {"kinni": 0.45 * float(q.get("gloss") or 0.6) / 0.6, "willow": 0.06, "juniper": 0.0, "heather": 0.0}[style]
    dens = float(np.clip(1.25 - 0.8 * q["openness"], 0.35, 1.2)) * float(q["crown_density"])
    stats = {"leaves": 0, "accents": 0, "painter": "mat_" + style}
    cells = {"A": SR3.CELLS["clusterA"], "B": SR3.CELLS["clusterB"], "C": SR3.CELLS["sprig"], "D": SR3.CELLS["accent"]}
    for cn, (x, y, w, h) in cells.items():
        X, Y, Wc, Hc = x * ss, y * ss, w * ss, h * ss
        base = (X + Wc / 2, Y + Hc - 2)
        # trailing sprig network (space-colonisation lite): jittered targets over the cell, each joined to the nearest
        # existing node, so the cell fills evenly with creeping sprigs instead of a few upright stalks
        gx, gy = (4, 7) if cn != "C" else (3, 6)
        if style == "heather":   # finer sprigs -> more of them so the mat stays closed from above
            gx, gy = (6, 10) if cn != "C" else (5, 9)
        tg = [(X + Wc * (i + 0.5 + rng.uniform(-0.35, 0.35)) / gx, Y + Hc * (0.06 + 0.86 * (j + 0.5 + rng.uniform(-0.35, 0.35)) / gy))
              for i in range(gx) for j in range(gy)]
        tg.sort(key=lambda t: (t[1] - base[1]) ** 2 + (t[0] - base[0]) ** 2)
        nodes = [base]; sprigs = []
        for t in tg:
            p0 = min(nodes, key=lambda n_: (n_[0] - t[0]) ** 2 + (n_[1] - t[1]) ** 2)
            d = math.hypot(t[0] - p0[0], t[1] - p0[1])
            if d < 4:
                continue
            ang = math.atan2(t[1] - p0[1], t[0] - p0[0]); bend = rng.uniform(-0.6, 0.6)
            pts = _sprig_path((p0[0], p0[1]), ang - bend / 2, d * 1.05, bend, n=max(3, int(d / (5 * ss))))
            pts = [(float(np.clip(px, X + 4, X + Wc - 4)), float(np.clip(py, Y + 4, Y + Hc - 2))) for px, py in pts]
            sprigs.append(pts); nodes.extend(pts[1:])
            for q0, q1 in zip(pts[:-1], pts[1:]):
                SR3._line(rgb, a, q0, q1, (1.2 if style != "juniper" else 1.0) * ss, bark * 0.9)
        if style in ("juniper", "heather"):
            hz = style == "heather"
            nl, nw, sl0 = ((4, 6), 1.4, (5, 9)) if hz else ((7, 10), 2.0, (8, 13))
            for pts in sprigs:
                base_c = patch if (not hz and rng.random() < 0.4) else leaf
                tone = lambda: np.clip(base_c * rng.uniform(0.85, 1.12) + rng.normal(0, 0.012, 3), 0, 1)
                for k in range(1, len(pts) - 1):
                    p0, p1 = np.array(pts[k - 1]), np.array(pts[k]); d = p1 - p0; da = math.atan2(d[1], d[0])
                    for sgn in (-1, 1):   # short side sprays every node
                        if rng.random() > 0.85 * min(dens, 1.3) / 1.3 + 0.1:
                            continue
                        sa = da + sgn * rng.uniform(0.5, 0.9); sl = rng.uniform(*sl0) * ss
                        q1 = (float(np.clip(p1[0] + math.cos(sa) * sl, X + 3, X + Wc - 3)), float(np.clip(p1[1] + math.sin(sa) * sl, Y + 3, Y + Hc - 2)))
                        SR3._line(rgb, a, tuple(p1), q1, 0.8 * ss, bark * 0.8)
                        for j in range(7):
                            tt = (j + 1) / 7.5; cx = p1[0] + (q1[0] - p1[0]) * tt; cy = p1[1] + (q1[1] - p1[1]) * tt
                            for s2 in (-1, 1):
                                col = tone()
                                stats["leaves"] += _oval(rgb, a, cx, cy, sa + s2 * rng.uniform(0.45, 0.75), rng.uniform(*nl) * ss, nw * ss, col, 0.0, rng)
                # tip needles
                for k in range(len(pts) - 1):
                    cx, cy = pts[k]; da = math.atan2(pts[k + 1][1] - cy, pts[k + 1][0] - cx)
                    for s2 in (-1, 1):
                        col = tone()
                        stats["leaves"] += _oval(rgb, a, cx, cy, da + s2 * rng.uniform(0.4, 0.7), rng.uniform(*nl) * ss, nw * ss, col, 0.0, rng)
        else:
            Lf, Wf = ((12, 8) if style == "kinni" else (13, 7))
            step = 1
            for pts in sprigs:
                for k in range(1, len(pts), step):
                    cx, cy = pts[k]; p2 = pts[min(k + 1, len(pts) - 1)]
                    da = math.atan2(p2[1] - cy, p2[0] - cx) if p2 != (cx, cy) else -math.pi / 2
                    for s2 in (-1, 1):   # alternate pairs, leaning forward along the trailing sprig
                        la = da + s2 * rng.uniform(0.6, 1.1)
                        sc = rng.uniform(0.85, 1.15) * ss * (0.8 if k > len(pts) - 3 else 1.0)
                        col = np.clip(leaf * rng.uniform(0.8, 1.12) + rng.normal(0, 0.015, 3), 0, 1)
                        stats["leaves"] += _oval(rgb, a, cx, cy, la, Lf * sc, Wf * sc, col, gloss, rng)
                tx, ty = pts[-1]; tp = pts[-2]
                stats["leaves"] += _oval(rgb, a, tx, ty, math.atan2(ty - tp[1], tx - tp[0]), Lf * 0.8 * ss, Wf * 0.8 * ss, leaf * 0.95, gloss, rng)
        # base crown so the card root sits on the bottom edge
        for _ in range(10):
            ang = rng.uniform(-math.pi * 0.95, -math.pi * 0.05)
            col = np.clip(leaf * rng.uniform(0.75, 1.0), 0, 1)
            if style in ("juniper", "heather"):
                stats["leaves"] += _oval(rgb, a, base[0] + rng.uniform(-6, 6) * ss, base[1] - rng.uniform(0, 3) * ss, ang, 9 * ss, 2.2 * ss, col, 0.0, rng)
            else:
                stats["leaves"] += _oval(rgb, a, base[0] + rng.uniform(-8, 8) * ss, base[1] - rng.uniform(0, 4) * ss, ang, 10 * ss, 6 * ss, col, gloss, rng)
        # sparse accents (kinnikinnick berries, juniper berries, willow catkins): accent cell + a couple elsewhere
        if q.get("accent_rgb") is not None and q["accent_frac"] > 0:
            na = int(round((9 if cn == "D" else 2) * min(q["accent_frac"] / 0.25, 1.5))) if style != "heather" else (8 if cn == "D" else 3)
            ac = np.asarray(q["accent_rgb"], np.float32); r = float(q["accent_px"]) * ss * (1.0 if style != "willow" else 0.8)
            tries = 0
            while na > 0 and tries < 200:
                tries += 1
                cx, cy = rng.uniform(X + r + 3, X + Wc - r - 3), rng.uniform(Y + Hc * 0.2, Y + Hc * 0.9)
                if a[int(cy), int(cx)] < 0.5:
                    continue
                if style == "heather":   # small nodding bell: white at the top fading to pink at the mouth
                    rb = r * 1.5
                    yy, xx = np.mgrid[int(cy - 1.4 * rb):int(cy + 1.4 * rb + 1), int(cx - rb):int(cx + rb + 1)]
                    m = ((yy - cy) / (1.3 * rb)) ** 2 + ((xx - cx) / (rb * (0.7 + 0.15 * np.clip((yy - cy) / rb + 1, 0, 2)))) ** 2 <= 1
                    tt = np.clip((yy - cy) / (2.6 * rb) + 0.5, 0, 1)[..., None]
                    white = np.array([0.95, 0.9, 0.92], np.float32); mix = float(rng.uniform(0.0, 0.6))
                    colb = (1 - tt) * (white * 0.95) + tt * (ac * (1 - mix) + white * mix)
                    rgb[yy[m], xx[m]] = np.clip(colb[m], 0, 1); a[yy[m], xx[m]] = 1.0
                    stats["accents"] += 1; na -= 1
                    continue
                if style == "willow":   # small upright catkin
                    yy, xx = np.mgrid[int(cy - 2 * r):int(cy + 2 * r + 1), int(cx - r):int(cx + r + 1)]
                    m = ((yy - cy) / (2 * r)) ** 2 + ((xx - cx) / r) ** 2 <= 1
                else:
                    yy, xx = np.mgrid[int(cy - r):int(cy + r + 1), int(cx - r):int(cx + r + 1)]
                    m = (yy - cy) ** 2 + (xx - cx) ** 2 <= r * r
                dd = np.hypot(yy - cy + r * 0.35, xx - cx + r * 0.35) / max(r, 1)
                shade = (0.8 + 0.2 * (1 - np.clip(dd, 0, 1)))[..., None] * ac + (0.25 if style == "kinni" else 0.08) * np.exp(-(dd * 2.5) ** 2)[..., None]
                rgb[yy[m], xx[m]] = np.clip(shade[m], 0, 1); a[yy[m], xx[m]] = 1.0
                stats["accents"] += 1; na -= 1
    rgb = rgb.reshape(AH, ss, AW, ss, 3).mean((1, 3)); al = a.reshape(AH, ss, AW, ss).mean((1, 3))
    rgb = np.where(al[..., None] > 0, rgb / np.maximum(al[..., None], 1e-6), 0)
    return np.dstack([rgb, al]).astype(np.float32), cells, stats


# ------------------------------------------------------------------------------------------- mesh builds
SKIRT_MIN, SKIRT_MAX = 0.30, 0.56   # 1.4.2: mat skirt depth kept within 0.30-0.56 m


def build_mat(q, cells, rng, lod, fill, EB, ET):
    """Pads (domed 2x2 cards, near-horizontal) over the disc + rim cards that lean out and run into the ground.
    + a few |PN runners (3-sided, sunk). fill = number of leaf units."""
    mb = ET.MB(); H, R = q["height_m"], q["spread_m"] / 2; s0 = q["card_m"] * (1.0 if lod == 0 else float(q.get("lod1_card_scale", 1.8)))   # 1.1.0: opt-in LOD1 card scale
    rim_bases = []
    RF = _lobe_fn(q, R) if q.get("lobes") else None   # 1.1.0: lobed outline (radius per azimuth)
    nrun = int(q["runners"]) if lod == 0 else max(2, int(q["runners"]) // 2)
    for i in range(nrun):
        az = 2 * math.pi * i / nrun + rng.uniform(-0.3, 0.3); rr = R * rng.uniform(0.55, 0.85)
        if RF is not None:   # runners creep out along the lobes
            az = RF.dirs[i % len(RF.dirs)] + rng.uniform(-0.25, 0.25); rr = RF(az) * rng.uniform(0.7, 0.9)
        d = np.array([math.cos(az), math.sin(az), 0])
        pts = np.array([d * rr * t + [0, 0, H * 0.2 * math.sin(math.pi * t) - (0.04 + rr * t * T30) * t ** 3 - 0.03] for t in np.linspace(0, 1, 5)])
        if q.get("skirt_depth_m") is not None:   # 1.4.5: opt-in fixed mat sink (runners never deeper than it)
            pts[:, 2] = np.maximum(pts[:, 2], -float(q["skirt_depth_m"]))
        pts[0, 2] = -0.06
        mb.cur_ax = None
        EB.tube(mb, pts, 0.008 + 0.004 * H, 0.004, 3, mat=0, v_scale=8.0)
        rim_bases.append(pts[-1])
    n = int(round(fill))
    if n <= 0:
        return mb, rim_bases
    rf = q["rim_frac"] if lod == 0 or q.get("rim_frac_lod1") is None else float(q["rim_frac_lod1"])   # 1.1.0: opt-in LOD1 rim share
    nrim = int(rf * n); npad = n - nrim
    names = list(cells.keys()); pw = np.array([0.45, 0.45, 0.1, 0.0])
    if q.get("accent_rgb") is not None and q["accent_frac"] > 0:
        pw = np.array([0.38, 0.38, 0.1, 0.14])
    pw = pw / pw.sum()
    # pads: sunflower spiral (even cover), height follows a low dome
    for i in range(npad):
        r = R * 0.92 * math.sqrt((i + 0.5) / npad) + rng.uniform(-0.03, 0.03); th = i * 2.39996 + rng.uniform(-0.2, 0.2)
        if RF is not None:
            r = r * RF(th) / R
        c = np.array([r * math.cos(th), r * math.sin(th), 0.0])
        zt = H * (1 - q["dome"] * (r / (R if RF is None else RF(th))) ** 2) * rng.uniform(0.75, 1.0)
        az = rng.uniform(0, 2 * math.pi); u = nrm([math.cos(az), math.sin(az), rng.uniform(0.15, 0.4)])
        side = nrm(np.cross(u, [0, 0, 1.0]))
        sz = s0 * rng.uniform(0.8, 1.2)
        if lod == 1:   # 1.4.2: LOD1 pads are larger; keep their overhang inside the rim so rim cards stay the outermost geometry
            lim = 0.95 * (R if RF is None else RF(th)) - 0.5 * sz * math.hypot(u[0], u[1])
            if r > lim:
                c = c * max(lim, 0.02) / max(r, 1e-6)
        base = c - u * sz * 0.5 + [0, 0, zt - 0.5 * sz * u[2]]
        mb.cur_ax = None
        EB.card(mb, base, u, side, sz, sz, cells[names[int(rng.choice(4, p=pw))]], rows=2 if lod == 0 else 1, cols=2 if lod == 0 else 1,
                bend=0.12, droop=(0.12 if q.get("skirt_mode") else 0.25), mat=q["_lm"])   # 1.5.0 hidden skirt: less pad droop (no down-facing edges)
    # rim: cards around the edge, top at the mat edge height, base sunk to below the 30 deg slope plane at that radius
    for i in range(nrim):
        th = 2 * math.pi * i / max(nrim, 1) + rng.uniform(-0.15, 0.15); r = R * rng.uniform(0.82, 1.0)
        if RF is not None:   # lobed: rim cards spaced by outline length (more on the long lobes), so every sector touches ground
            th = RF.at_arc((i + 0.5) / max(nrim, 1)) + rng.uniform(-0.04, 0.04)
            r = r * RF(th) / R
        out = np.array([math.cos(th), math.sin(th), 0.0])
        top = out * r + [0, 0, H * (1 - q["dome"]) * rng.uniform(0.7, 1.0) + 0.01]
        bot = out * (r - 0.1 * (R if RF is None else r)) + [0, 0, -(float(q["skirt_depth_m"]) if q.get("skirt_depth_m") is not None else float(np.clip(r * T30 + 0.04, SKIRT_MIN, SKIRT_MAX)))]
        if q.get("skirt_mode") == "hidden":  # 1.5.0 (0.1.31) opt-in hidden skirt: leaf rim stays shallow; a hidden ring (below) does the slope contact
            bot = out * (r - 0.1 * r) + [0, 0, -float(q.get("vis_sink_m", 0.08))]
        up = nrm(top - bot); hh = float(np.linalg.norm(top - bot))
        side = nrm(np.cross(up, out))
        if q.get("skirt_mode"):   # 1.5.0 hidden skirt: pick the winding whose face normal points up/out
            _g = np.cross(side, up)
            if _g[2] < 0: side = -side
        ww = s0 * rng.uniform(0.9, 1.3)
        mb.cur_ax = None
        EB.card(mb, bot, up, side, ww, hh, cells[names[int(rng.choice(2))]], rows=1, cols=1, mat=q["_lm"], normal=(None if q.get("skirt_mode") else nrm(out * 0.7 + [0, 0, 0.7])))   # 1.5.0 hidden skirt: geometric up-facing normal
    if q.get("skirt_mode") == "hidden":   # 1.5.0 (0.1.31) opt-in hidden skirt: 12 ground-coloured |PN cards, one per 30 deg sector, under the canopy edge
        _V = np.array([mb.v[k] for k in range(len(mb.v))], float); _r = np.hypot(_V[:, 0], _V[:, 1])
        _sec = ((np.arctan2(_V[:, 1], _V[:, 0]) + math.pi) / (2 * math.pi) * 12).astype(int) % 12
        _RS = [float(_r[_sec == k].max()) * 1.02 if (_sec == k).any() else R for k in range(12)]   # real sector radius so far
        for i in range(12):
            th = 2 * math.pi * (i + 0.5) / 12 - math.pi
            Rt = _RS[int(((th + math.pi) / (2 * math.pi) * 12)) % 12]; ri = float(q.get("skirt_in", 0.56)) * Rt
            out = np.array([math.cos(th), math.sin(th), 0.0])
            bot = out * ri + [0, 0, -(ri * T30 + 0.03)]; top = out * (0.78 * Rt) + [0, 0, 0.01]
            up = nrm(top - bot); side = nrm(np.cross(up, out)); hh = float(np.linalg.norm(top - bot))
            mb.cur_ax = None
            EB.card(mb, bot, up, side, max(0.12, 2 * math.pi * ri / 12 * 1.1), hh, cells[names[0]], rows=1, cols=1, mat=0, normal=nrm(out * 0.7 + [0, 0, 0.7]))
    return mb, rim_bases


def _rsec(RF, R, th):
    """1.5.0 hidden skirt: outer radius of the 30 deg check sector holding th (max lobe radius over the sector, + pad overhang)."""
    if RF is None:
        return R * 1.06
    s = int(((th + math.pi) / (2 * math.pi) * 12)) % 12; a0 = -math.pi + s * math.pi / 6
    return 1.06 * max(RF(a0 + k * (math.pi / 6) / 30) for k in range(31))


def _lobe_fn(q, R):
    """2-3 creeping lobes: radius(az) = R * (floor + bump toward each lobe direction) + gentle wobble. Own RNG (seed-based)."""
    lr = np.random.default_rng(int(q.get("seed", 1)) * 13 + 3)
    k = int(q["lobes"]); a0 = lr.uniform(0, 2 * math.pi)
    dirs = [a0 + 2 * math.pi * j / k + lr.uniform(-0.5, 0.5) for j in range(k)]
    wid = [lr.uniform(0.45, 0.75) for _ in range(k)]; lng = [lr.uniform(0.8, 1.0) for _ in range(k)]
    ph = lr.uniform(0, 2 * math.pi); floor = float(q.get("lobe_floor", 0.42))
    if q.get("lobe_style") == "creep":   # 1.2.0 (Kara): rounded lobe ends, clearly different lobe lengths, soft notches
        return _creep_fn(q, R, k)
    def f(th):
        b = max(l_ * math.exp(-((math.atan2(math.sin(th - d), math.cos(th - d))) / w) ** 2) for d, w, l_ in zip(dirs, wid, lng))
        return R * (floor + (1.0 - floor) * b) * (1 + 0.08 * math.sin(5 * th + ph))
    return _LF(f, dirs)


def _creep_fn(q, R, k):
    """1.2.0 opt-in (lobe_style "creep"): creeping outline. Lobe lengths spread over lobe_len (longest = 1.0, shortest ~lobe_len[0]),
    flat-topped bumps (power 4: blunt, rounded tips instead of spikes), soft-max between lobes (no hard V notch),
    and a low 2-harmonic wobble so the edge does not look stamped. Own RNG."""
    lr = np.random.default_rng(int(q.get("seed", 1)) * 17 + 11)
    a0 = lr.uniform(0, 2 * math.pi); lo = float((q.get("lobe_len") or [0.55, 1.0])[0])
    dirs = [a0 + 2 * math.pi * j / k + lr.uniform(-0.45, 0.45) for j in range(k)]
    lng = list(np.linspace(1.0, lo, k) * lr.uniform(0.93, 1.0, k)); lng[0] = 1.0; lr.shuffle(lng)
    wid = [lr.uniform(0.42, 0.58) * (0.8 + 0.3 * l_) for l_ in lng]
    floor = float(q.get("lobe_floor", 0.42)); ph1, ph2 = lr.uniform(0, 2 * math.pi, 2); sk = 14.0
    def f(th):
        bs = [l_ * math.exp(-(abs(math.atan2(math.sin(th - d), math.cos(th - d))) / w) ** 4) for d, w, l_ in zip(dirs, wid, lng)]
        b = math.log(sum(math.exp(sk * x) for x in bs)) / sk - math.log(k) / sk * 0.5   # soft max
        b = min(max(b, 0.0), 1.0)
        return R * (floor + (1.0 - floor) * b) * (1 + 0.05 * math.sin(3 * th + ph1) + 0.035 * math.sin(7 * th + ph2))
    return _LF(f, dirs)


class _LF:
    def __init__(self, f, dirs):
        self.f, self.dirs = f, dirs
        g = np.linspace(0, 2 * math.pi, 721); rr = np.array([f(t) for t in g])
        dl = np.hypot(rr[1:] * np.diff(g), np.diff(rr)); self._g, self._c = g, np.concatenate([[0], np.cumsum(dl)]) / dl.sum()

    def at_arc(self, u):
        return float(np.interp(u, self._c, self._g))

    def __call__(self, th):
        return self.f(th)


def build_tussock(q, cells, rng, lod, fill, sink, EB, ET):
    mb = ET.MB(); H, Rb = q["height_m"], q["base_r"]; spl = math.radians(q["splay_deg"])
    mode = q["mode"]; n = int(round(fill)); rows = 3 if lod == 0 else 1
    rods = []
    if mode == "cattail":
        nr = int(q["rods"]) if lod == 0 else max(2, int(q["rods"]) // 2)
        for i in range(nr):
            a = rng.uniform(0, 2 * math.pi); r = Rb * math.sqrt(rng.uniform(0, 1)); b = np.array([r * math.cos(a), r * math.sin(a), -sink])
            hgt = H * rng.uniform(0.85, 1.0); lean = rng.uniform(0, 0.08)
            top = b + [lean * hgt * math.cos(a), lean * hgt * math.sin(a), hgt + sink]
            pts = np.array([b + (top - b) * t for t in np.linspace(0, 1, 4 if lod == 0 else 2)])
            mb.cur_ax = None
            EB.tube(mb, pts, 0.008, 0.005, 4 if lod == 0 else 3, mat=0, v_scale=4.0)
            h0 = top - (top - b) * (0.22 / np.linalg.norm(top - b)) * 1.0      # seed head: brown cylinder 0.06 m below tip
            hp = np.array([h0 - (top - b) / np.linalg.norm(top - b) * (0.18 * t + 0.06) for t in (1.0, 0.0)])[::-1]
            hp = np.array([hp[1], hp[0]]) if hp[0][2] > hp[1][2] else hp
            mb.cur_ax = None
            EB.tube(mb, hp, 0.022, 0.022, 6 if lod == 0 else 4, mat=2, v_scale=2.0)
            rods.append((b, top))
        # 1.3.0: base crown (|PN stem material) - a low cone over the blade ring so every blade roots into woody/stem geometry
        cr0 = Rb + 0.02; ch = sink + float(q.get("crown_h", 0.06))
        mb.cur_ax = None
        EB.tube(mb, np.array([[0, 0, -sink - 0.005], [0, 0, -sink - 0.005 + ch]]), cr0, 0.02, 8 if lod == 0 else 6, mat=0, v_scale=1.0)
    names = list(cells.keys())
    if mode == "cattail":
        pw = np.array([0.15, 0.15, 0.0, 0.7])
    elif mode == "rods":
        pw = np.array([0.15, 0.15, 0.0, 0.7])
    else:
        pw = np.array([0.4, 0.4, 0.2 if q.get("seed_rgb") is not None else 0.2, 0.0])
    pw = pw / pw.sum()
    if mode == "rods" and q.get("loose_stems"):   # 1.1.0: separate thin stems, spread out with gaps (2 crossed narrow cards each)
        for i in range(n):
            r = min(Rb, Rb * math.sqrt((i + 0.5) / max(n, 1)) * rng.uniform(0.85, 1.1)); a = i * 2.39996 + rng.uniform(-0.3, 0.3)
            sk = r * T30 + 0.04                                  # each stem sunk below the 30 deg plane at its own radius
            b = np.array([r * math.cos(a), r * math.sin(a), -sk])
            tilt = spl * rng.uniform(0.2, 1.0) * (0.5 + r / max(Rb, 1e-6)); az = a + rng.uniform(-0.5, 0.5)
            up = nrm([math.sin(tilt) * math.cos(az), math.sin(tilt) * math.sin(az), math.cos(tilt)])
            hh = (H * rng.uniform(0.6, 1.0) + sk) / max(math.cos(tilt), 0.6)
            ww = q["card_w"] * rng.uniform(0.85, 1.15) * (1.0 if lod == 0 else 1.4)
            for j in range(2 if lod == 0 else 1):
                sa = az + math.pi / 2 * j + rng.uniform(-0.2, 0.2)
                side = np.array([-math.sin(sa), math.cos(sa), 0.0])
                mb.cur_ax = None
                EB.card(mb, b, up, side, ww, hh, cells["D"], rows=rows, cols=1, mat=q["_lm"])
        return mb, rods
    if mode == "cattail" and q.get("straps"):
        pw = np.array([0.0, 0.0, 0.0, 1.0])
    for i in range(n):
        a = rng.uniform(0, 2 * math.pi); r = Rb * math.sqrt(rng.uniform(0, 1))
        b = np.array([r * math.cos(a), r * math.sin(a), -sink])
        az = (i * 2.39996 + rng.uniform(-0.3, 0.3)) % (2 * math.pi)
        tilt = spl * rng.uniform(0.15, 1.0) if mode != "rods" else spl * rng.uniform(0, 1)
        up = nrm([math.sin(tilt) * math.cos(az), math.sin(tilt) * math.sin(az), math.cos(tilt)])
        side = np.array([-math.sin(az), math.cos(az), 0.0])   # horizontal: card bottom edge stays at the sunk base
        hh = (H * rng.uniform(0.72, 1.05) + sink) * (1 / max(math.cos(tilt), 0.6)) * (0.95 if mode != "cattail" else float(q.get("strap_h", 0.8)))
        ww = q["card_w"] * rng.uniform(0.85, 1.2) * (1.0 if lod == 0 else 1.5)
        bnd = min(q["arch"], 0.5 * math.cos(tilt))
        hh *= 1.0 + 0.9 * bnd   # arched blades: lengthen so the droop does not shorten the clump
        cn = names[int(rng.choice(4, p=pw))]
        mb.cur_ax = None
        EB.card(mb, b, up, side, ww, hh, cells[cn], rows=rows, cols=1, bend=bnd * (1.0 if lod == 0 else 0.0), mat=q["_lm"])
    return mb, rods


def ntris(mb):
    return sum(max(len(fc) - 2, 1) for fc in mb.f)


# ------------------------------------------------------------------------------------------- run
def slope_float(ob, sink_ok=True, rmin_frac=0.5, lobed=False):
    """Mat float test: plane through the origin tilted 0/15/30 deg in 8 directions. In every 30 deg azimuth sector of the
    outer half of the footprint, some geometry must reach the ground (z - g <= 0), and the top must stay above it."""
    V = np.array([v.co[:] for v in ob.data.vertices])
    r = np.hypot(V[:, 0], V[:, 1]); R = r.max(); res = {}
    sec = ((np.arctan2(V[:, 1], V[:, 0]) + math.pi) / (2 * math.pi) * 12).astype(int) % 12
    if lobed:   # 1.1.0: lobed outline -> "outer half" is judged per sector (its own outermost radius), not the global max
        Rs = np.array([r[sec == s].max() if (sec == s).any() else R for s in range(12)]); R = Rs[sec]
    for deg in (0, 15, 30):
        tn = math.tan(math.radians(deg)); ok = True; worst = -1e9
        for k in range(8):
            ang = 2 * math.pi * k / 8; d = np.array([math.cos(ang), math.sin(ang)])
            g = V[:, :2] @ d * tn; dz = V[:, 2] - g
            for s in range(12):
                m = (sec == s) & (r > rmin_frac * R)
                if m.any():
                    lo = float(dz[m].min()); worst = max(worst, lo)
                    if lo > 0.0:
                        ok = False
            if dz.max() <= 0.02:
                ok = False
        res[f"{deg}deg"] = {"ok": ok, "worst_sector_lowest_above_ground_m": round(worst, 4)}
    return res


def run_r67(p, out, name, previews, EB, record):
    ET, BC = EB.ET, EB.BC
    t0 = time.time(); rig = record["rig"]
    q = dict(MAT_DEF if rig == "mat" else TUS_DEF); q.update(record.get("exporter", {})); q.update({k: v for k, v in p.items() if v is not None})
    kind = q["preset"]
    q["height_m"] = float(np.clip(q["height_m"], 0.05, 3.0)); q["spread_m"] = float(np.clip(q["spread_m"], 0.1, 3.0))
    q["density"] = float(np.clip(q.get("density", 1.0), 0.4, 2.0))
    if rig == "tussock" and kind == "grassclump":   # 1.4.4 (0.1.29): Clump spread drives the tussock footprint (base ring + splay)
        sp0 = float(record.get("exporter", {}).get("spread_m", q["spread_m"])); sf = q["spread_m"] / sp0 if sp0 > 0 else 1.0
        if abs(sf - 1.0) > 1e-9:   # default spread: nothing touched -> byte-identical to 0.1.28
            q["base_r"] = round(float(np.clip(float(q["base_r"]) * sf, 0.015, 0.2)), 4)
            q["splay_deg"] = round(float(np.clip(float(q["splay_deg"]) * sf ** 0.75, 8.0, 55.0)), 3)
            q["sink_m"] = None   # re-derived from the new base_r below, so the base ring stays under the 30 deg plane
    seed = int(q.get("seed", 1)); rng = np.random.default_rng(seed)
    pid = name or q.get("name") or f"{kind}_s{seed}"
    pack = Path(out) / pid; pack.mkdir(parents=True, exist_ok=True)
    warnings = []
    EB.clear_scene()
    arng = np.random.default_rng(seed * 7 + 1)
    if rig == "mat":
        q["crown_density"] = float(q["crown_density"]) * q["density"]
        atlas, cells, cstats = mat_atlas(q, arng)
    else:
        atlas, cells, cstats = tussock_atlas(q, arng)
    rgb = BC.bleed(atlas[..., :3], atlas[..., 3]); alpha = (atlas[..., 3] > 0.5).astype(np.float32)
    lum = rgb @ np.array([0.299, 0.587, 0.114]); rough = 1.0 - 0.5 * float(q["gloss"])
    leaf = {"alb": np.dstack([np.clip(rgb, 0.02, 1), alpha]), "nrm": np.dstack([ET.height_to_normal(lum, 1.5), np.ones_like(lum)]),
            "mga": np.dstack([np.zeros_like(lum), ET.gloss_from_rough(np.full_like(lum, rough)), np.clip(0.75 + 0.25 * lum, 0, 1)])}
    leaf_paths = ET.write_set(pack, pid, "leaf", leaf)
    mats = []
    woody = rig == "mat" or q["mode"] == "cattail"
    if woody:
        bcol = q["bark_rgb"] if rig == "mat" else [c * 0.9 for c in q["blade_rgb"]]
        brgb, bh = BC.bark_strip(np.asarray(bcol, np.float32), np.random.default_rng(seed + 99), 128, prickles=False)
        bark = {"alb": np.dstack([brgb, np.ones_like(bh)]), "nrm": np.dstack([ET.height_to_normal(bh, 3.0), np.ones_like(bh)]),
                "mga": np.dstack([np.zeros_like(bh), ET.gloss_from_rough(np.full_like(bh, 0.85)), np.clip(0.7 + 0.3 * bh, 0, 1)])}
        bark_paths = ET.write_set(pack, pid, "bark", bark)
        m_bark = ET.make_mat(f"{pid}_{'bark' if rig == 'mat' else 'stem'}|PN", bark_paths)
    else:
        bark_paths = {}; m_bark = None   # pure-blade tussock: no woody part, leaf |TN is the only material
    m_leaf = ET.make_mat(f"{pid}_leaf|TN", leaf_paths, alpha=True)
    mats = [m_bark, m_leaf] if woody else [m_leaf]; head_paths = {}; q["_lm"] = 1 if woody else 0
    if rig == "tussock" and q["mode"] == "cattail":
        hrgb, hh_ = BC.bark_strip(np.asarray(q["head_rgb"], np.float32), np.random.default_rng(seed + 7), 64, prickles=False)
        head = {"alb": np.dstack([hrgb, np.ones_like(hh_)]), "nrm": np.dstack([ET.height_to_normal(hh_, 1.0), np.ones_like(hh_)]),
                "mga": np.dstack([np.zeros_like(hh_), ET.gloss_from_rough(np.full_like(hh_, 0.9)), np.ones_like(hh_)])}
        head_paths = ET.write_set(pack, pid, "head", head); mats.append(ET.make_mat(f"{pid}_head|PN", head_paths))
    H = q["height_m"]
    sink = float(q.get("sink_m") or (max(0.04, q.get("base_r", 0.05) * T30 + 0.04) if rig == "tussock" else 0.06)); q["sink_m"] = round(sink, 4)
    brng = lambda: np.random.default_rng(seed * 31 + 5)
    build = (lambda lod, f: build_mat(q, cells, brng(), lod, f, EB, ET)) if rig == "mat" else (lambda lod, f: build_tussock(q, cells, brng(), lod, f, sink, EB, ET))
    lo, hi = q["lod0_budget"]; tgt = int(q["lod0_target"])
    cpt = (8 if rig == "mat" else 12 if q.get("loose_stems") else 6)
    wood0 = ntris(build(0, 0)[0]); n0 = max(10, (tgt - wood0) // cpt)
    for _ in range(8):
        t_ = ntris(build(0, n0)[0])
        if abs(t_ - tgt) <= 30:
            break
        n0 = max(10, n0 + int((tgt - t_) / cpt))
    wood1 = ntris(build(1, 0)[0]); tgt1 = int(0.25 * t_); cpt1 = 2
    n1 = max(6, (tgt1 - wood1) // cpt1)
    for _ in range(6):
        t1 = ntris(build(1, n1)[0])
        if abs(t1 - tgt1) <= 6:
            break
        n1 = max(6, n1 + int((tgt1 - t1) / cpt1))
    obs, lods, extra = {}, {}, {}
    for lod, f in ((0, n0), (1, n1)):
        mb, ex = build(lod, f); extra[lod] = ex
        obs[lod] = mb.to_object(f"{pid}_lod{lod}", mats)
    b0min, b0max = ET.bounds(obs[0])
    # ----- impostor + LOD2 (3 crossed quads = 6 tris), as R3
    cam = ET.setup_render(int(q.get("samples", 24)))
    obs[1].hide_render = True
    res = 256; wv = res // 3
    zlo_vis = max(float(b0min[2]), -0.02) if rig == "mat" else float(b0min[2])   # mats: impostor shows the visible (above-ground) part
    zc = (zlo_vis + b0max[2]) / 2
    cxy = ((b0min[0] + b0max[0]) / 2, (b0min[1] + b0max[1]) / 2)
    span = float(max(b0max[0] - b0min[0], b0max[1] - b0min[1]))
    scale = max((b0max[2] - zlo_vis) * 1.02, span * 1.04 * res / wv)
    imp = np.zeros((res, res, 4), np.float32); views = []
    vdir = pack / "previews" if previews else EB.imp_tmp("r67_imp_")
    vdir.mkdir(exist_ok=True)
    for k, az in enumerate((0, 60, 120)):
        arr = ET.render_view(cam, vdir / f"impostor_view_{k}.png", wv, res, az, zc, ortho_scale=scale, cxy=cxy)
        imp[:, k * wv:(k + 1) * wv] = arr; views.append(arr)
    am = imp[..., 3] > 0.5
    meanc = imp[..., :3][am].mean(0) if am.any() else np.array([0.2, 0.3, 0.15])
    irgb = np.where(am[..., None], imp[..., :3], meanc)
    impt = {"alb": np.dstack([np.maximum(irgb, 0.03), am.astype(np.float32)]),
            "nrm": np.dstack([np.full((res, res), 0.5), np.full((res, res), 0.5), np.ones((res, res)), np.ones((res, res))]),
            "mga": np.dstack([np.zeros((res, res)), np.full((res, res), float(ET.gloss_from_rough(np.array(0.8)))), np.ones((res, res))])}
    imp_paths = ET.write_set(pack, pid, "impostor", impt)
    m_imp = ET.make_mat(f"{pid}_impostor|TN", imp_paths, alpha=True)
    mb2 = ET.MB(); wq = scale * wv / res; cam_bot = zc - scale / 2
    zlo, zhi = (zlo_vis - (span / 2) * T30 if rig == "mat" else -sink), float(b0max[2])   # mat sprite foot runs to the 30 deg plane
    if rig == "mat" and q.get("skirt_mode") == "hidden":   # 1.5.1 (0.1.31): hidden skirt -> sprite foot at the leaf sink, not the 30 deg plane
        zlo = -float(q.get("vis_sink_m", 0.08))
    for k, az in enumerate((0, 60, 120)):
        a = math.radians(az); ax = np.array([math.cos(a), math.sin(a), 0])
        v0, v1 = max((zlo_vis if rig == "mat" else zlo) - cam_bot, 0) / scale, (zhi - cam_bot) / scale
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
            if deg is not None:   # ground plane: mats/tussocks are judged sitting on soil (buried parts hidden)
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
    if rig == "mat":
        sl = {f"lod{k}": slope_float(obs[k], lobed=bool(q.get("lobes"))) for k in (0, 1)}
        add("slope", "Mat touches ground on 0/15/30 deg in every sector (no float)", all(v["ok"] for d in sl.values() for v in d.values()), json.dumps(sl))
        V = np.array([v.co[:] for v in obs[0].data.vertices]); vis = V[V[:, 2] > -0.005]
        mh = float(vis[:, 2].max()); mw = float(max(np.ptp(vis[:, 0]), np.ptp(vis[:, 1])))
        add("hug", "Hugs the ground (visible height <= 1.6 x preset, <= 0.5 m)", mh <= max(1.6 * H, H + 0.05) and mh <= 0.5, f"visible height {mh:.2f} m (preset {H})")
        slope = sl
        # 1.3.0: report the real depth. Runners/rim cards are a deliberate slope skirt down to the 30 deg plane at the rim.
        zmin_real = -min(float(lods[f"lod{k}"]["z_min"]) for k in (0, 1))
        skirt = {"core_sink_m": round(sink, 4), "skirt_depth_m": round(zmin_real, 4), "reason": "rim runners/cards run down to the 30 deg slope plane at the mat edge (no float on slopes)"}
        sink = zmin_real
    else:
        skirt = None
    if rig != "mat":
        bases = [np.array([0, 0, -sink])]
        slope = EB.slope_rooting([np.array([q["base_r"], 0, -sink]), np.array([-q["base_r"], 0, -sink]), np.array([0, q["base_r"], -sink]), np.array([0, -q["base_r"], -sink])],
                                 sink, [np.array([0, 0, b0max[2]])] * 4)
        add("slope", "Rooted on 0/15/30 deg (base ring under every slope plane)", all(v["ok"] for v in slope.values()), json.dumps(slope))
        add("sink", "Sink on LOD0/1", all(abs(lods[f"lod{k}"]["z_min"] + sink) < 0.03 for k in (0, 1)), f"sink {sink:.3f}; z_min " + ", ".join(str(v["z_min"]) for v in lods.values()))
        mh = float(b0max[2]); mw = span
    wref = q["spread_m"]
    if rig != "mat" and q.get("splay_deg") is not None:   # 1.4.3 (0.1.27): tussock width comes from base_r + splay + card width, not spread_m
        wref = max(wref, 2 * (float(q["base_r"]) + H * math.sin(math.radians(float(q["splay_deg"])))) + float(q.get("card_w") or 0.0))
    add("size", "Height / width near preset", abs(mh - H) / H <= 0.35 and abs(mw - wref) / wref <= 0.5,
        f"height {mh:.2f} m (preset {H}), width {mw:.2f} m (expected {wref:.2f})")
    down = {}
    for k in (0, 1):
        nz = [pl.normal[2] for pl in obs[k].data.polygons if pl.material_index == q["_lm"]]
        down[f"lod{k}"] = int(sum(1 for z in nz if z < -0.2))
    add("facing", "No leaf card faces down", all(v == 0 for v in down.values()), json.dumps(down))
    mnames = [m.name for m in mats] + [m_imp.name]
    used0 = sorted(set(pl.material_index for pl in obs[0].data.polygons))
    add("mats", "Materials |TN cards / |PN woody", m_leaf.name.endswith("|TN") and m_imp.name.endswith("|TN") and all(mats[i].name.endswith("|PN") for i in used0 if i != q["_lm"]),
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
    ok = all(c["pass"] for c in checks)
    tex = {s: {k: {"file": Path(v).name, "bytes": Path(v).stat().st_size} for k, v in pp.items()}
           for s, pp in (("leaf", leaf_paths), ("bark", bark_paths), ("head", head_paths), ("impostor", imp_paths)) if pp}
    manifest = {"ok": ok, "exporter": EB.EXPORTER, "rig": rig, "rig_version": VERSION, "kind": "bush", "preset": kind, "name": pid, "seed": seed,
                "height_m": round(mh, 3), "width_m": round(mw, 3), "sink_m": round(sink, 4), **({"sink_skirt": skirt} if skirt else {}), "tris": tris, "lods": lods, "fbx": fbx, "textures": tex,
                "materials": mnames, "leaf_facing": down,
                "atlas": {"w": AW, "h": AH, "cells": cells, "source": "procedural (no image inputs)", **cstats},
                "lod2_file": {"file": fbx["lod2"], "bytes": lod2_bytes, "limit": EB.LOD2_FILE_LIMIT}, "slope": slope,
                "model_path": record.get("tf3", {}).get("model_path_pattern"), "folder": record.get("tf3", {}).get("model_path_pattern", "").split("/")[3:4],
                "bush_checks": checks, "previews": prev, "params": {k: v for k, v in q.items() if not k.startswith("_")}, "warnings": warnings, "elapsed_s": round(time.time() - t0, 1)}
    (pack / "manifest.json").write_text(json.dumps(manifest, indent=1, default=str))
    return {"ok": ok, "exportOk": True, "packDir": str(pack), "name": pid, "tris": tris, "checks": checks, "warnings": warnings}
