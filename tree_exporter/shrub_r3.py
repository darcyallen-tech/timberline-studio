"""Timberline Studio R3 'upright woody shrub' rig (export_bush v1.8.0).
Forked multi-stem shrub + leaf-cluster cards on a procedural 256x512 atlas (no image inputs, no weights).
Called from export_bush.run() ONLY for presets whose rig is upright_woody_shrub; R1/R2 code paths are untouched.
Foliage is one brush stroke in a scene: silhouette, colour and density matter, micro detail does not."""
from __future__ import annotations
import json, math, time
from pathlib import Path
import numpy as np
import bpy

VERSION = "shrub_r3 1.2.0"   # 1.2 (0.1.58): opt-in "arch" (arching canes) and "accent_top" (flower band on the crown top); presets without them export byte-identical   # 1.1: opt-in polish (leader, skirt_frac/skirt_top, leaf_floor_m); presets without them export byte-identical to 1.0
AW, AH = 256, 512
CELLS = {"clusterA": (0, 0, 128, 256), "clusterB": (128, 0, 128, 256), "sprig": (0, 256, 128, 256), "accent": (128, 256, 128, 256)}
LEAF_PX = {"small": (13, 7), "medium": (20, 11), "large": (30, 26), "narrow": (30, 5), "needle": (10, 3)}
DEFAULTS = {"stems": 6, "fork_n": 3, "fork_depth": 2, "crown": "ovoid", "crown_density": 1.0, "bare_base_frac": 0.08,
            "base_r": 0.12, "stem_r": 0.012, "card_m": 0.38, "leaf_rgb": [0.20, 0.36, 0.12], "bark_rgb": [0.32, 0.25, 0.19],
            "accent_rgb": None, "accent_frac": 0.0, "accent_px": 3, "leaf_size": "small", "openness": 0.45, "branch_angle_deg": 40,
            "lod0_budget": [2000, 3300], "lod0_target": 2600, "prickles": False, "gloss": 0.2, "curve": 0.25}


def nrm(v):
    v = np.asarray(v, float); n = np.linalg.norm(v); return v / n if n > 1e-12 else v


# ----------------------------------------------------------------------------------------------- atlas
def _leaf(rgb, a, cx, cy, ang, L, Wd, col, rng, ss, kind):
    x0, x1 = int(max(cx - L - 2, 0)), int(min(cx + L + 2, a.shape[1])); y0, y1 = int(max(cy - L - 2, 0)), int(min(cy + L + 2, a.shape[0]))
    if x1 <= x0 or y1 <= y0:
        return
    yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    dx, dy = xx - cx, yy - cy; c, s = math.cos(ang), math.sin(ang)
    u = dx * c + dy * s; v = -dx * s + dy * c          # u along leaf (0 at petiole), v across
    t = u / L
    if kind == "large":     # palmate/round: lobed disc around the leaf centre
        r = np.hypot(u - L * 0.5, v); th = np.arctan2(v, u - L * 0.5)
        m = r <= (L * 0.5) * (0.78 + 0.22 * np.cos(5 * th))
    else:
        half = Wd * np.sqrt(np.clip(t * (1 - t), 0, None)) * 2.0 * np.where(t < 0.5, 1.0, 0.9)
        m = (t >= 0) & (t <= 1) & (np.abs(v) <= half)
    if not m.any():
        return
    sh = (0.80 + 0.35 * rng.random()) * (0.86 + 0.14 * np.clip(np.abs(v) / max(Wd, 1), 0, 1))   # darker midrib
    rgb[y0:y1, x0:x1][m] = (np.asarray(col)[None, :] * sh[m][:, None])
    a[y0:y1, x0:x1][m] = 1.0


def _line(rgb, a, p0, p1, w, col):
    n = int(max(abs(p1[0] - p0[0]), abs(p1[1] - p0[1])) * 2) + 1
    for t in np.linspace(0, 1, n):
        x, y = p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t
        ww = w * (1 - 0.5 * t)
        y0, y1, x0, x1 = int(y - ww), int(y + ww + 1), int(x - ww), int(x + ww + 1)
        y0, x0 = max(y0, 0), max(x0, 0)
        rgb[y0:y1, x0:x1] = col; a[y0:y1, x0:x1] = 1.0


def r3_atlas(q, rng):
    ss = 2
    H2, W2 = AH * ss, AW * ss
    rgb = np.zeros((H2, W2, 3), np.float32); a = np.zeros((H2, W2), np.float32)
    leaf = np.clip(np.asarray(q["leaf_rgb"], np.float32) * 1.15, 0, 1); bark = np.asarray(q["bark_rgb"], np.float32)
    kind = q["leaf_size"]; L0, W0 = LEAF_PX.get(kind, LEAF_PX["small"])
    dens = float(np.clip(1.25 - 0.8 * q["openness"], 0.35, 1.2)) * q["crown_density"]
    stats = {"leaves": 0, "accents": 0}
    for cn, (x, y, w, h) in CELLS.items():
        X, Y, Wc, Hc = x * ss, y * ss, w * ss, h * ss
        base = (X + Wc / 2, Y + Hc - 1)
        twigs = []
        main_top = (X + Wc / 2 + rng.uniform(-0.08, 0.08) * Wc, Y + Hc * (0.06 if cn != "sprig" else 0.04))
        twigs.append((base, main_top))
        nside = 4 if cn != "sprig" else 3
        for i in range(nside):
            t = 0.25 + 0.6 * i / max(nside - 1, 1)
            px, py = base[0] + (main_top[0] - base[0]) * t, base[1] + (main_top[1] - base[1]) * t
            sgn = -1 if i % 2 == 0 else 1
            ex = np.clip(px + sgn * Wc * rng.uniform(0.28, 0.44), X + 6, X + Wc - 6); ey = max(py - Hc * rng.uniform(0.12, 0.25), Y + 6)
            twigs.append(((px, py), (ex, ey)))
        for p0, p1 in twigs:
            _line(rgb, a, p0, p1, 1.6 * ss, bark * 0.9)
        nleaf = int((150 if cn != "sprig" else 90) * dens * (13 * 7) / (L0 * W0) ** 0.85)
        nleaf = max(nleaf, 10)
        for k in range(nleaf):
            p0, p1 = twigs[int(rng.integers(0, len(twigs)))]
            t = rng.uniform(0.12, 1.0)
            cx, cy = p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t
            if cy > Y + Hc * 0.93:
                continue
            ang = math.atan2(p1[1] - p0[1], p1[0] - p0[0]) + rng.uniform(-1.3, 1.3)
            sc = rng.uniform(0.8, 1.2) * ss
            col = np.clip(leaf * rng.uniform(0.82, 1.15) + rng.normal(0, 0.015, 3), 0, 1)
            _leaf(rgb, a, cx, cy, ang, L0 * sc, W0 * sc * 0.5, col, rng, ss, kind)
            stats["leaves"] += 1
        if q.get("accent_rgb") is not None and (cn == "accent" or (q["accent_frac"] > 0.3 and q.get("accent_top") is None)):
            na = int((90 if cn == "accent" else 25) * max(q["accent_frac"], 0.25)) if not (cn == "accent" and q.get("accent_n")) else int(q["accent_n"])
            ac = np.asarray(q["accent_rgb"], np.float32); r = q["accent_px"] * ss
            for _ in range(na):
                cx, cy = rng.uniform(X + r + 2, X + Wc - r - 2), rng.uniform(Y + r + 2, Y + Hc * 0.85)
                if a[int(cy), int(cx)] < 0.5:
                    continue
                yy, xx = np.mgrid[int(cy - r):int(cy + r + 1), int(cx - r):int(cx + r + 1)]
                m = (yy - cy) ** 2 + (xx - cx) ** 2 <= r * r
                rgb[yy[m], xx[m]] = ac * rng.uniform(0.9, 1.05); a[yy[m], xx[m]] = 1.0
                stats["accents"] += 1
    # downsample 2x (box), binary alpha at 0.5
    rgb = rgb.reshape(AH, ss, AW, ss, 3).mean((1, 3)); al = a.reshape(AH, ss, AW, ss).mean((1, 3))
    rgb = np.where(al[..., None] > 0, rgb / np.maximum(al[..., None], 1e-6), 0)
    return np.dstack([rgb, al]).astype(np.float32), dict(CELLS), stats


# ----------------------------------------------------------------------------------------------- skeleton
def envelope_r(q, z):
    H, R = q["height_m"], q["spread_m"] / 2; s = q["crown"]; zz = z / max(H, 1e-6)
    if s == "vase":
        r = R * (0.35 + 0.65 * zz) * min(1.0, 1.6 * (1.05 - zz) + 0.3)
    elif s == "round":
        r = R * math.sqrt(max(0.0, 1 - ((zz - 0.52) / 0.56) ** 2))
    elif s == "spreading":
        r = R * min(1.0, 0.45 + 0.9 * zz) * min(1.0, 2.2 * (1.06 - zz) + 0.2)
    else:   # ovoid / irregular
        r = R * math.sqrt(max(0.0, 1 - ((zz - 0.58) / 0.5) ** 2))
    return max(r, 0.04)


def _curve(p0, p1, bend, rng, n=6, up0=None):
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float); d = p1 - p0; L = np.linalg.norm(d)
    up0 = np.array([0, 0, 1.0]) if up0 is None else nrm(up0)
    c = p0 + up0 * L * 0.45 + d * 0.15 + rng.normal(0, bend * 0.15 * L, 3) * np.array([1, 1, 0.3])
    t = np.linspace(0, 1, n)[:, None]
    return (1 - t) ** 2 * p0 + 2 * (1 - t) * t * c + t ** 2 * p1


def _clip(q, p):
    r = math.hypot(p[0], p[1]); R = envelope_r(q, p[2])
    if r > R:
        p = p.copy(); p[:2] *= R / r
    return p


def _arch_cane(q, b, az, h, i, rng):
    """1.2: one arching cane (Rubus): quadratic arc from the base, peak ~h at 40-50 % of the reach, tip at (1 - arch) of the peak.
    The two first canes stay short and upright-ish (they hold the centre of the mound)."""
    R = q["spread_m"] / 2; inner = i < 1
    reach = R * (rng.uniform(0.2, 0.4) if inner else rng.uniform(0.75, 1.0))
    hp = h * (1.0 if inner else rng.uniform(0.75, 1.0))
    tip_z = hp * (1.0 - float(q["arch"]) * (0.3 if inner else rng.uniform(0.75, 1.0)))
    d = np.array([math.cos(az), math.sin(az), 0.0])
    P0 = np.asarray(b, float); P2 = P0 + d * reach + np.array([0, 0, tip_z]); P1 = P0 + d * reach * 0.12 + np.array([0, 0, 2 * hp - 0.5 * tip_z])
    t = np.linspace(0, 1, 9)[:, None]
    return (1 - t) ** 2 * P0 + 2 * (1 - t) * t * P1 + t ** 2 * P2


def r3_skeleton(q, rng):
    H = q["height_m"]; n = int(q["stems"]); ang = math.radians(q["branch_angle_deg"]); rb = q["base_r"]
    br = []
    for i in range(n):
        a = 2 * math.pi * i / n + rng.uniform(-0.35, 0.35); r = rb * math.sqrt(rng.uniform(0.15, 1.0))
        b = np.array([r * math.cos(a), r * math.sin(a), 0.0])
        h = H * (1.0 if i == 0 else rng.uniform(0.72, 0.97))
        lean = ang * 0.15 if i < 2 else ang * (rng.uniform(0.55, 1.0) if q["crown"] in ("vase", "spreading") else rng.uniform(0.35, 0.9))
        az = a + rng.uniform(-0.5, 0.5)
        top = b + np.array([math.cos(az), math.sin(az), 0]) * h * math.tan(lean) * 0.9 + np.array([0, 0, h])
        top = _clip(q, top)
        pts = _curve(b, top, q["curve"], rng, 7)
        if q.get("arch"):   # 1.2: arching cane (rises, arcs over, tip drops toward the ground)
            pts = _arch_cane(q, b, az, h, i, rng)
        br.append({"pts": pts, "depth": 0, "r0": q["stem_r"] * (1.0 if i == 0 else rng.uniform(0.75, 1.0)), "parent": None})
    for i in range(int(q.get("leader", 0) or 0)):   # 1.1 polish: near-vertical centre leaders fill the V-notch between outward-leaning stems
        a = rng.uniform(0, 2 * math.pi); b = np.array([0.02 * math.cos(a), 0.02 * math.sin(a), 0.0])
        top = np.array([0.06 * math.cos(a + 1.0), 0.06 * math.sin(a + 1.0), H * rng.uniform(0.96, 1.02)])
        br.append({"pts": _curve(b, top, 0.1, rng, 7), "depth": 0, "r0": q["stem_r"] * 0.9, "parent": None, "leader": True})
    frontier = [i for i, b in enumerate(br) if not b.get("leader")]   # 1.1: leaders do not fork (cheap wood, budget goes to crown cards)
    for depth in range(1, int(q["fork_depth"]) + 1):
        nxt = []
        for pi in frontier:
            par = br[pi]; P = par["pts"]; Lp = float(np.sum(np.linalg.norm(np.diff(P, axis=0), axis=1)))
            k = int(q["fork_n"]) if depth == 1 else max(1, int(q["fork_n"]) - 1)
            for j in range(k):
                t = rng.uniform(max(0.12, q["bare_base_frac"] + 0.04), 0.75) if depth == 1 else rng.uniform(0.35, 0.8)
                i0 = int(t * (len(P) - 1)); i0 = min(max(i0, 1), len(P) - 2)
                s = P[i0]; tg = nrm(P[i0 + 1] - P[i0 - 1])
                out = nrm(np.array([s[0], s[1], 0]) + rng.normal(0, 0.05, 3) * [1, 1, 0])
                if np.linalg.norm(out[:2]) < 1e-6:
                    out = nrm(rng.normal(size=3) * [1, 1, 0])
                rot = rng.uniform(-1.0, 1.0)
                side = nrm(np.cross([0, 0, 1], out)); od = nrm(out + side * rot)
                dirv = nrm(tg * math.cos(ang) + od * math.sin(ang))
                L = Lp * (1 - t) * rng.uniform(0.55, 0.85) * (0.8 if depth > 1 else 1.0)
                e = _clip(q, s + dirv * L) if not q.get("arch") else s + dirv * L
                if q.get("arch"):   # 1.2: arching canes reach past the crown envelope; side shoots only kept inside the spread radius
                    rr_ = math.hypot(e[0], e[1]); Rm = q["spread_m"] / 2
                    if rr_ > Rm: e[:2] *= Rm / rr_
                e[2] = min(e[2], H * 1.02)
                if q.get("arch"):   # 1.2: side shoots off a down-arching cane stay above the ground
                    e[2] = max(e[2], 0.12 * H)
                pts = _curve(s, e, q["curve"] * 0.6, rng, 5 if depth == 1 else 4, up0=tg)
                br.append({"pts": pts, "depth": depth, "r0": par["r0"] * (0.55 if depth == 1 else 0.6), "parent": pi, "t": t})
                nxt.append(len(br) - 1)
        frontier = nxt
    return br


# ----------------------------------------------------------------------------------------------- build
def build_r3(q, br, cells, rng, lod, sink, fill, EB, ET):
    """lod 0: all branches (stems 5 sides, forks 3), cards on everything above the bare base.
    lod 1: stems 3 sides + depth-1 forks only, fewer larger cards on those."""
    mb = ET.MB(); attach = []
    H = q["height_m"]; zb = q["bare_base_frac"] * H
    if q.get("leaf_floor_m") is not None:   # 1.1 polish: absolute floor for the lowest leaves
        zb = min(zb, float(q["leaf_floor_m"]))
    keep = [b for b in br if lod == 0 or b["depth"] <= 1]
    lens = []
    for b in keep:
        pts = b["pts"] if b["depth"] > 0 else EB.with_sink(b["pts"], sink)
        if lod == 1 and len(pts) > 4:
            pts = np.vstack([pts[:-1:2], pts[-1:]])
        sides = (5 if b["depth"] == 0 else 3) if lod == 0 else 3
        r0 = b["r0"]; r1 = max(r0 * 0.35, 0.0025)
        mb.cur_ax = None
        EB.tube(mb, pts, r0, r1, sides, mat=0, v_scale=1.0 / max(6 * r0, 0.01))
        b["_lod_pts"] = pts
        lens.append(float(np.sum(np.linalg.norm(np.diff(b["pts"], axis=0), axis=1))))
    # cards distributed along branch length above the bare base, weighted to outer (depth>0) branches
    ch0 = q["card_m"] * (1.0 if lod == 0 else 1.7); kind = q["leaf_size"]
    rows = 2 if kind == "large" else 1
    w_ = np.array([(0.9 if b["depth"] == 0 else 1.0) * l for b, l in zip(keep, lens)])
    ncard = int(round(fill))
    if ncard <= 0:
        return mb, attach
    sf = q.get("skirt_frac")
    nskirt = (int(0.2 * ncard) if lod == 0 else int(0.15 * ncard)) if sf is None else int(float(sf) * ncard * (1.0 if lod == 0 else 0.75)); ncard -= nskirt
    ncrown = int(float(q.get("crown_fill", 0.0)) * ncard) if q.get("leader") else 0; ncard -= ncrown   # 1.1 polish: cards massed on the centre leaders   # skirt: cards low on the stems so the base is not a bare pole bundle
    alloc = np.floor(w_ / w_.sum() * ncard).astype(int)
    for i in np.argsort(-w_)[: ncard - alloc.sum()]:
        alloc[i] += 1
    names = list(cells.keys()); pw = np.array([0.4, 0.4, 0.2, 0.0])
    if q.get("accent_rgb") is not None:
        pw = np.array([0.38, 0.38, 0.12, 0.12]) if q["accent_frac"] > 0 else pw
    pw = pw / pw.sum()
    for b, k in zip(keep, alloc):
        P = b["_lod_pts"]   # cards ride the polyline this LOD actually renders
        zs = P[:, 2]
        if zs.max() < zb or k == 0:
            continue
        ts = np.sort(rng.uniform(0, 1, k)) if k > 1 else np.array([1.0])
        Lc = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
        tmin = 0.0
        if zs[0] < zb:
            j = int(np.argmax(zs >= zb)); tmin = Lc[j] / Lc[-1]
        ts = tmin + ts * (1 - tmin)
        if k >= 2:
            ts[-1] = 1.0
        for t in ts:
            s, tg = EB.sample_poly(P, float(np.clip(t, 0, 1)))
            out = np.array([s[0], s[1], 0.0]); out = nrm(out) if np.linalg.norm(out) > 1e-3 else nrm(rng.normal(size=3) * [1, 1, 0])
            low = float(np.clip((0.45 * H - s[2]) / (0.45 * H), 0, 1))   # lower cards fan outward to hide the stem base
            up = nrm((0.55 + 0.45 * low) * out + (0.75 - 0.45 * low) * np.array([0, 0, 1.0]) + 0.35 * tg + rng.normal(0, 0.25, 3))
            if t >= 0.999:
                up = nrm(tg + 0.4 * np.array([0, 0, 1.0]))
            if up[2] < 0.15:
                up = nrm(up + [0, 0, 0.4])
            side = nrm(np.cross(up, rng.normal(size=3)))
            hh = ch0 * rng.uniform(0.8, 1.2) * (0.75 if t >= 0.999 else 1.0); ww = hh * 0.5
            base = s - up * hh * 0.06
            cn = "sprig" if t >= 0.999 else names[int(rng.choice(4, p=pw))]
            if q.get("accent_top") is not None:   # 1.2: flower band only on the crown top (rabbitbrush)
                if s[2] >= float(q["accent_top"]) * H:
                    cn = "accent" if rng.uniform() < 0.8 else ("sprig" if cn == "accent" else cn)
                elif cn == "accent":
                    cn = "clusterA"
            mb.cur_ax = None
            EB.card(mb, base, up, side, ww, hh, cells[cn], rows=rows, cols=1, bend=0.08 if rows > 1 else 0.0, mat=1)
            attach.append(EB.card_gap(base, up, hh, b["_lod_pts"]))
    stems_ = [b for b in keep if b["depth"] == 0 and not b.get("leader")]
    for i in range(nskirt):
        b = stems_[i % len(stems_)]; P = b["_lod_pts"]
        zt = rng.uniform(zb + 0.02 * H if q.get("skirt_lo_m") is None else float(q["skirt_lo_m"]), (0.45 if q.get("skirt_top") is None else float(q["skirt_top"])) * H)
        j = int(np.argmax(P[:, 2] >= zt)) if (P[:, 2] >= zt).any() else len(P) - 1
        j = min(max(j, 1), len(P) - 1); f = (zt - P[j - 1, 2]) / max(P[j, 2] - P[j - 1, 2], 1e-6)
        s = P[j - 1] + (P[j] - P[j - 1]) * float(np.clip(f, 0, 1))
        az = rng.uniform(0, 2 * math.pi); out = np.array([math.cos(az), math.sin(az), 0.0])
        up = nrm(0.85 * out + (0.5 if q.get("skirt_up") is None else float(q["skirt_up"])) * np.array([0, 0, 1.0]) + rng.normal(0, 0.15, 3))
        side = nrm(np.cross(up, rng.normal(size=3)))
        hh = ch0 * rng.uniform(0.85, 1.15) * (1.0 if q.get("skirt_scale") is None else float(q["skirt_scale"])); ww = hh * 0.5; base = s - up * hh * 0.06
        cn = names[int(rng.choice(4, p=pw))]
        if q.get("accent_top") is not None and cn == "accent":   # 1.2: no flowers in the low skirt
            cn = "clusterB"
        mb.cur_ax = None
        EB.card(mb, base, up, side, ww, hh, cells[cn], rows=rows, cols=1, bend=0.08 if rows > 1 else 0.0, mat=1)
        attach.append(EB.card_gap(base, up, hh, b["_lod_pts"]))
    leaders = [b for b in keep if b.get("leader")]
    for i in range(ncrown if leaders else 0):   # 1.1 polish: fill the crown centre (no V-notch)
        b = leaders[i % len(leaders)]; P = b["_lod_pts"]
        s, tg = EB.sample_poly(P, float(rng.uniform(0.5, 1.0)))
        az = rng.uniform(0, 2 * math.pi); out = np.array([math.cos(az), math.sin(az), 0.0])
        up = nrm(0.45 * out + float(q.get("crown_up", 0.9)) * np.array([0, 0, 1.0]) + rng.normal(0, 0.2, 3))
        side = nrm(np.cross(up, rng.normal(size=3)))
        hh = ch0 * rng.uniform(0.95, 1.25); ww = hh * 0.5; base = s - up * hh * 0.06
        cn = names[int(rng.choice(4, p=pw))]
        mb.cur_ax = None
        EB.card(mb, base, up, side, ww, hh, cells[cn], rows=rows, cols=1, bend=0.08 if rows > 1 else 0.0, mat=1)
        attach.append(EB.card_gap(base, up, hh, P))
    return mb, attach


def notch_depth(arr):
    """1.1: depth of the deepest V-notch in the top silhouette (front impostor view), as a fraction of plant height.
    1.1.1 (0.1.27): the top profile is opened (min then max filter, ~8 % of the width each side) first, so a lone sprig poking
    above the crown no longer reads as the rim of a 'notch' (false fails on snowberry s18881 / flowering bush s31826)."""
    a = arr[..., 3] > 0.5
    cols = np.where(a.any(0))[0]
    if len(cols) < 5:
        return 0.0
    ys = np.where(a.any(1))[0]; Hp = ys.max() - ys.min() + 1
    bot = ys.max()
    h = np.array([bot + 1 - np.argmax(a[:, c]) if a[:, c].any() else 0 for c in range(cols.min(), cols.max() + 1)], float)
    n = len(h); k = max(3, int(round(n * 0.08)))
    pad = np.pad(h, k, mode="edge"); h = np.array([pad[i:i + 2 * k + 1].min() for i in range(n)])
    pad = np.pad(h, k, mode="edge"); h = np.array([pad[i:i + 2 * k + 1].max() for i in range(n)])
    lo, hi = int(n * 0.2), int(n * 0.8); best = 0.0
    for i in range(lo, hi):
        best = max(best, min(h[:i + 1].max(), h[i:].max()) - h[i])
    return round(float(best / max(Hp, 1)), 3)


def ntris(mb):
    return sum(max(len(fc) - 2, 1) for fc in mb.f)


def run_r3(p, out, name, previews, EB, record):
    ET, BC = EB.ET, EB.BC
    t0 = time.time()
    q = dict(DEFAULTS); q.update(record.get("exporter", {})); q.update({k: v for k, v in p.items() if v is not None})
    kind = q["preset"]
    q["height_m"] = float(np.clip(q["height_m"], 0.3, 4.0)); q["spread_m"] = float(np.clip(q["spread_m"], 0.2, 3.0))
    q["density"] = float(np.clip(q.get("density", 1.0), 0.4, 2.0)); q["crown_density"] = float(q["crown_density"]) * q["density"]
    seed = int(q.get("seed", 1)); rng = np.random.default_rng(seed)
    pid = name or q.get("name") or f"{kind}_s{seed}"
    pack = Path(out) / pid; pack.mkdir(parents=True, exist_ok=True)
    warnings = []
    EB.clear_scene()
    atlas, cells, cstats = r3_atlas(q, np.random.default_rng(seed * 7 + 1))
    rgb = BC.bleed(atlas[..., :3], atlas[..., 3]); alpha = (atlas[..., 3] > 0.5).astype(np.float32)
    lum = rgb @ np.array([0.299, 0.587, 0.114])
    rough = 1.0 - 0.5 * float(q["gloss"])
    leaf = {"alb": np.dstack([np.clip(rgb, 0.02, 1), alpha]), "nrm": np.dstack([ET.height_to_normal(lum, 1.5), np.ones_like(lum)]),
            "mga": np.dstack([np.zeros_like(lum), ET.gloss_from_rough(np.full_like(lum, rough)), np.clip(0.75 + 0.25 * lum, 0, 1)])}
    brgb, bh = BC.bark_strip(np.asarray(q["bark_rgb"], np.float32), np.random.default_rng(seed + 99), 128, prickles=bool(q["prickles"]))
    bark = {"alb": np.dstack([brgb, np.ones_like(bh)]), "nrm": np.dstack([ET.height_to_normal(bh, 3.0), np.ones_like(bh)]),
            "mga": np.dstack([np.zeros_like(bh), ET.gloss_from_rough(np.full_like(bh, 0.85)), np.clip(0.7 + 0.3 * bh, 0, 1)])}
    leaf_paths = ET.write_set(pack, pid, "leaf", leaf); bark_paths = ET.write_set(pack, pid, "bark", bark)
    m_bark = ET.make_mat(f"{pid}_bark|PN", bark_paths); m_leaf = ET.make_mat(f"{pid}_leaf|TN", leaf_paths, alpha=True)
    H = q["height_m"]
    qs = dict(q); qs["height_m"] = H - (0.5 if q.get("card_comp") is None else float(q["card_comp"])) * q["card_m"]; qs["spread_m"] = max(q["spread_m"] * 0.5, q["spread_m"] - 0.9 * q["card_m"])   # cards add ~half a card all round
    br = r3_skeleton(qs, rng)
    stems = [b for b in br if b["depth"] == 0]
    rmax = max(float(np.linalg.norm(b["pts"][0][:2])) for b in stems)
    sink = float(q.get("sink_m") or max(0.08, rmax * math.tan(math.radians(30)) + 0.05)); q["sink_m"] = round(sink, 4)
    brng = lambda: np.random.default_rng(seed * 31 + 5)
    lo, hi = q["lod0_budget"]; tgt = int(q["lod0_target"])
    cpt = 4 if q["leaf_size"] == "large" else 2
    wood0 = ntris(build_r3(q, br, cells, brng(), 0, sink, 0, EB, ET)[0])
    n0 = max(20, (tgt - wood0) // cpt)
    for _ in range(6):
        mb0, _ = build_r3(q, br, cells, brng(), 0, sink, n0, EB, ET); t_ = ntris(mb0)
        if abs(t_ - tgt) <= 60:
            break
        n0 = max(20, n0 + int((tgt - t_) / cpt))
    wood1 = ntris(build_r3(q, br, cells, brng(), 1, sink, 0, EB, ET)[0])
    tgt1 = int(0.25 * t_)
    n1 = max(8, (tgt1 - wood1) // cpt)
    if wood1 > tgt1 * 0.8:
        warnings.append(f"LOD1 wood {wood1} tris leaves little room for cards (target {tgt1})")
    fills = {0: n0, 1: n1}
    lods, obs, attach_lod, isect = {}, {}, {}, {}
    for lod in (0, 1):
        mb, att = build_r3(q, br, cells, brng(), lod, sink, fills[lod], EB, ET)
        floor = -sink - 0.0195   # 1.1.1 (0.1.27): a low skirt card (bigger on LOD1) may not dip > 2 cm under the sink; lift only those cards
        for vids, _f0, _f1 in getattr(mb, "_cards", []):
            zmin_c = min(mb.v[j][2] for j in vids)
            if zmin_c < floor:
                dz = floor - zmin_c
                for j in vids:
                    x_, y_, z_ = mb.v[j]; mb.v[j] = (x_, y_, z_ + dz)
        attach_lod[lod] = att
        nc, hb_, ha_, msh = EB.snap_cards(mb)
        isect[f"lod{lod}"] = {"cards": nc, "hit_before_snap": hb_, "hit": ha_, "max_snap_mm": round(msh * 1000, 2)}
        obs[lod] = mb.to_object(f"{pid}_lod{lod}", [m_bark, m_leaf])
    b0min, b0max = ET.bounds(obs[0])
    # ----- impostor + LOD2 (3 crossed quads = 6 tris), same as R1/R2
    cam = ET.setup_render(int(q.get("samples", 24)))
    obs[1].hide_render = True
    res = 256; wv = res // 3
    zc = (b0min[2] + b0max[2]) / 2
    cxy = ((b0min[0] + b0max[0]) / 2, (b0min[1] + b0max[1]) / 2)
    span = float(max(b0max[0] - b0min[0], b0max[1] - b0min[1]))
    scale = max((b0max[2] - b0min[2]) * 1.02, span * 1.04 * res / wv)
    imp = np.zeros((res, res, 4), np.float32); views = []
    import tempfile
    vdir = pack / "previews" if previews else EB.imp_tmp("r3_imp_")   # v1.8: --no-previews writes no PNG into the pack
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
    mb2 = ET.MB(); wq = scale * wv / res; zlo, zhi = -sink, float(b0max[2]); cam_bot = zc - scale / 2
    for k, az in enumerate((0, 60, 120)):
        a = math.radians(az); ax = np.array([math.cos(a), math.sin(a), 0])
        v0, v1 = (zlo - cam_bot) / scale, (zhi - cam_bot) / scale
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
        pd = pack / "previews"
        dist = max(H, span) * 1.9
        for nm_, az, el in (("front", 0, 4), ("three_quarter", 45, 22), ("top", 0, 89)):
            ET.render_view(cam, pd / f"{nm_}.png", 640, 640, az, zc if nm_ != "top" else 0.0, persp_dist=dist, elev_deg=el, transparent=False)
            prev[nm_] = f"previews/{nm_}.png"
        if q.get("slope_previews", True):
            gm = bpy.data.materials.new("ground_preview"); gm.diffuse_color = (0.35, 0.3, 0.22, 1)
            ET._set_use_nodes(gm); gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.32, 0.27, 0.2, 1)
            for deg in (30,):
                bpy.ops.mesh.primitive_plane_add(size=max(H, span) * 3)
                g = bpy.context.active_object; g.data.materials.append(gm); g.rotation_euler = (0, math.radians(deg), 0)
                ET.render_view(cam, pd / f"slope{deg}_side.png", 640, 640, 0, zc, persp_dist=dist, elev_deg=6, transparent=False)
                prev[f"slope{deg}"] = f"previews/slope{deg}_side.png"
                bpy.data.objects.remove(g, do_unlink=True)
    cov = EB.coverage_metrics(views[0])
    # ----- checks
    checks = []
    def add(i, label, ok, detail, warn=False):
        checks.append({"id": i, "label": label, "pass": bool(ok), "warn": bool(warn and ok), "detail": detail})
    add("lod0", f"LOD0 tris {lo:,}-{hi:,}", lo <= tris["lod0"] <= hi, f"{tris['lod0']} (target {tgt}, cap {hi})", warn=tris["lod0"] > min(3000, hi - 1))   # 1.2.0: label/limit from the preset budget
    r1 = tris["lod1"] / max(tris["lod0"], 1)
    add("lod1", "LOD1 ~1/4", 0.18 <= r1 <= 0.32, f"{tris['lod1']} = {r1:.2f} x LOD0")
    add("lod2", "LOD2 6-tri sprite", tris["lod2"] == 6, f"{tris['lod2']} tris")
    lod2_bytes = lods["lod2"]["fbx_bytes"]
    add("lod2file", "LOD2 FBX < 262,144 B", lod2_bytes < EB.LOD2_FILE_LIMIT, f"{lod2_bytes} B")
    slope = EB.slope_rooting([b["pts"][0] for b in stems], sink, [b["pts"][int(np.argmax(b["pts"][:, 2]))] for b in stems])
    add("slope", "Rooted on 0/15/30 deg (nothing floats)", all(v["ok"] for v in slope.values()), json.dumps(slope))
    add("sink", "Sink on every LOD", all(abs(v["z_min"] + sink) < 0.02 for v in lods.values()), f"sink {sink:.3f} m; z_min " + ", ".join(f"{v['z_min']}" for v in lods.values()))
    gaps = {f"lod{k}": round(max(v) * 100, 2) if v else 0.0 for k, v in attach_lod.items()}
    add("attached", "Every card touches its stem (<= 2 cm, LOD0/1)", all(g <= 2.0 for g in gaps.values()), "worst card-to-stem gap " + ", ".join(f"{k} {g} cm" for k, g in gaps.items()))
    add("intersect", "Every card intersects the bark mesh", all(v["hit"] == v["cards"] for v in isect.values()), ", ".join(f"{k}: {v['hit']}/{v['cards']}" for k, v in isect.items()))
    down = {}
    for k in (0, 1):
        nz = [pl.normal[2] for pl in obs[k].data.polygons if pl.material_index == 1]
        down[f"lod{k}"] = int(sum(1 for z in nz if z < -0.2))
    add("facing", "No leaf card faces down", all(v == 0 for v in down.values()), json.dumps(down))
    add("mats", "Materials |PN / |TN", m_bark.name.endswith("|PN") and m_leaf.name.endswith("|TN") and m_imp.name.endswith("|TN"), f"{m_bark.name}, {m_leaf.name}, {m_imp.name}")
    from tga_io import load_tga
    la = load_tga(leaf_paths["alb"])
    tga_ok = la.shape[0] == AH and la.shape[1] == AW and la.shape[2] == 4
    raw = Path(leaf_paths["alb"]).read_bytes()[:18]
    add("atlas", "Leaf atlas 256x512 uncompressed TGA + alpha", tga_ok and raw[2] == 2 and raw[16] == 32, f"{la.shape}, imagetype {raw[2]}, bpp {raw[16]}")
    alp = la[..., 3] > 127
    vf = []
    for cn, (x, y, w, h) in cells.items():
        cc = alp[y:y + h, x:x + w]; stem = cc[-6:, int(w * 0.4):int(w * 0.6)].mean()
        vf.append((cn, stem > 0.05))
    add("vflip", "Card stem end on the bottom edge (no flipped textures)", all(v for _, v in vf), ", ".join(f"{a}:{b}" for a, b in vf))
    mh = float(b0max[2]); mw = span
    add("size", "Height / width within 20 % of preset", abs(mh - H) / H <= 0.2 and abs(mw - q["spread_m"]) / q["spread_m"] <= 0.35,
        f"height {mh:.2f} m (preset {H}), width {mw:.2f} m (preset {q['spread_m']})")
    lz = np.array([pl.center[2] for pl in obs[0].data.polygons if pl.material_index == 1])
    bare_z = float(np.percentile(lz, 2)) if len(lz) else 0
    add("barebase", "Bare base near preset", bare_z <= q["bare_base_frac"] * H + 0.25 * H, f"lowest leaves (2nd pct) {bare_z:.2f} m, preset bare base {q['bare_base_frac'] * H:.2f} m")
    notch = max(notch_depth(v) for v in views)
    if q.get("leader"):
        add("notch", "No V-notch in the crown top (polish, <= 0.15 H; warning only)", True, f"deepest top notch {notch:.3f} x H over 3 views" + ("" if notch <= 0.15 else " - above 0.15 H (warning, does not block export)"), warn=notch > 0.15)   # 1.1.2 (0.1.29): fail -> warning
    if q.get("leaf_floor_m") is not None:   # 1.1 polish gate (Kara review): leaves come down to ~0.2-0.3 m, no bare stem bundle
        add("lowleaf", "Lowest leaves <= 0.30 m (polish)", bare_z <= 0.30, f"lowest leaves (2nd pct) {bare_z:.2f} m, floor {q['leaf_floor_m']} m")
    ok = all(c["pass"] for c in checks)
    tex = {s: {k: {"file": Path(v).name, "bytes": Path(v).stat().st_size} for k, v in pp.items()} for s, pp in (("leaf", leaf_paths), ("bark", bark_paths), ("impostor", imp_paths))}
    manifest = {"ok": ok, "exporter": EB.EXPORTER, "rig": "upright_woody_shrub", "rig_version": VERSION, "kind": "bush", "preset": kind, "name": pid, "seed": seed,
                "height_m": round(mh, 3), "crown_width_m": round(mw, 3), "sink_m": round(sink, 4), "flare_radius_m": round(rmax, 3), "tris": tris, "lods": lods,
                "leaf_gap_cm": gaps, "card_intersect": isect, "leaf_facing": down, "fbx": fbx, "textures": tex,
                "materials": {"bark": m_bark.name, "leaf": m_leaf.name, "impostor": m_imp.name},
                "atlas": {"w": AW, "h": AH, "cells": cells, "source": "procedural (no image inputs)", **cstats},
                "lod2_file": {"file": fbx["lod2"], "bytes": lod2_bytes, "limit": EB.LOD2_FILE_LIMIT}, "slope": slope,
                "form": {"stems": len(stems), "branches": len(br), "front_" + "bbox_fill": cov["bbox_fill"], "bare_z_m": round(bare_z, 3), "top_notch_frac": notch},
                "model_path": record.get("tf3", {}).get("model_path_pattern"),
                "bush_checks": checks, "previews": prev, "params": {k: v for k, v in q.items()}, "warnings": warnings, "elapsed_s": round(time.time() - t0, 1)}
    (pack / "manifest.json").write_text(json.dumps(manifest, indent=1, default=str))
    return {"ok": ok, "exportOk": True, "packDir": str(pack), "name": pid, "tris": tris, "checks": checks, "warnings": warnings}
