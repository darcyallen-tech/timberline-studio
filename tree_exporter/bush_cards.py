"""Bush / plant card atlases for export_bush.py (Timberline Studio 0.1.11).

numpy only (runs inside Blender's Python). Images are float32 HxWx3/4, TOP-DOWN rows, 0..1.
Sources are Darcy's own grey-backdrop references in texgen/bush_refs (or a generated card PNG).

Cleanup rules (Darcy):
  * soft key against the grey backdrop (border-sampled), so pale buds and white stamens survive;
  * the red/magenta strip touches ONLY the edge / alpha-fringe halo and only where the subject behind
    that fringe is NOT itself red/magenta (never on leaf / flower / berry colours);
  * berries and flowers are sparse accents painted onto leaf cards (never geometry);
  * optional preview-only flower shift toward violet-pink (off by default, never in an export).
"""
from __future__ import annotations
import math
import numpy as np

VERSION = "bush_cards 1.0.0"
ATLAS_W, ATLAS_H = 256, 512

# --------------------------------------------------------------------------- basics

def resize(a, w, h):
    """Box-prefiltered bilinear resize (top-down HxWxC float)."""
    H, W = a.shape[:2]
    fx, fy = W / w, H / h
    k = int(max(1, math.floor(min(fx, fy))))
    if k > 1:
        c = np.cumsum(np.cumsum(np.pad(a, ((1, 0), (1, 0), (0, 0))), 0), 1)
        hh, ww = (H // k) * k, (W // k) * k
        s = c[k:hh + 1:k, k:ww + 1:k] - c[0:hh + 1 - k:k, k:ww + 1:k] - c[k:hh + 1:k, 0:ww + 1 - k:k] + c[0:hh + 1 - k:k, 0:ww + 1 - k:k]
        a = s / (k * k)
        H, W = a.shape[:2]
    ys = np.clip((np.arange(h) + 0.5) * H / h - 0.5, 0, H - 1)
    xs = np.clip((np.arange(w) + 0.5) * W / w - 0.5, 0, W - 1)
    y0 = np.floor(ys).astype(int); x0 = np.floor(xs).astype(int)
    y1 = np.minimum(y0 + 1, H - 1); x1 = np.minimum(x0 + 1, W - 1)
    wy = (ys - y0)[:, None, None]; wx = (xs - x0)[None, :, None]
    return ((a[y0][:, x0] * (1 - wx) + a[y0][:, x1] * wx) * (1 - wy) + (a[y1][:, x0] * (1 - wx) + a[y1][:, x1] * wx) * wy).astype(np.float32)


def crop(img, box):
    H, W = img.shape[:2]
    x0, y0, x1, y1 = box
    return img[int(y0 * H):int(y1 * H), int(x0 * W):int(x1 * W)].copy()


def hsv(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = rgb.max(-1); mn = rgb.min(-1); d = mx - mn + 1e-6
    h = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) * 60.0
    s = np.where(mx > 1e-6, (mx - mn) / (mx + 1e-6), 0)
    return h % 360, s, mx


def shift(a, dy, dx, fill=0):
    out = np.full_like(a, fill)
    H, W = a.shape[:2]
    ys, yd = (slice(0, H - dy), slice(dy, H)) if dy >= 0 else (slice(-dy, H), slice(0, H + dy))
    xs, xd = (slice(0, W - dx), slice(dx, W)) if dx >= 0 else (slice(-dx, W), slice(0, W + dx))
    out[yd, xd] = a[ys, xs]
    return out


def dilate(m, r=1):
    o = m.copy()
    for _ in range(r):
        o = o | shift(o, 1, 0, False) | shift(o, -1, 0, False) | shift(o, 0, 1, False) | shift(o, 0, -1, False)
    return o


def propagate(rgb, known, steps=64):
    """Fill unknown texels with the nearest known colour (iterative 4-neighbour average). Returns rgb, filled mask."""
    rgb = rgb.copy(); known = known.copy()
    for _ in range(steps):
        if known.all():
            break
        acc = np.zeros_like(rgb); n = np.zeros(known.shape, np.float32)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            k = shift(known, dy, dx, False)
            acc += np.where(k[..., None], shift(rgb, dy, dx, 0), 0); n += k
        new = (~known) & (n > 0)
        rgb[new] = acc[new] / n[new][:, None]
        known = known | new
    if not known.all() and known.any():
        rgb[~known] = rgb[known].mean(0)
    return rgb, known


def is_redmag(rgb):
    h, s, v = hsv(rgb)
    return ((h < 25) | (h > 285)) & (s > 0.28) & (v > 0.18)

# --------------------------------------------------------------------------- key / cleanup

def border_bg(img):
    H, W = img.shape[:2]
    b = max(3, int(min(H, W) * 0.02))
    ring = np.concatenate([img[:b].reshape(-1, 3), img[-b:].reshape(-1, 3), img[:, :b].reshape(-1, 3), img[:, -b:].reshape(-1, 3)])
    return np.median(ring, 0)


def grey_key(rgb, bg, t0=0.045, t1=0.13):
    """Soft key vs a grey backdrop: luminance difference + chroma (bg is ~neutral), smoothstep(t0..t1)."""
    lum = rgb @ np.array([0.299, 0.587, 0.114], np.float32)
    bl = float(bg @ np.array([0.299, 0.587, 0.114], np.float32))
    ch = rgb.max(-1) - rgb.min(-1) - float(bg.max() - bg.min())
    d = np.sqrt((lum - bl) ** 2 + (1.6 * np.maximum(ch, 0)) ** 2)
    x = np.clip((d - t0) / (t1 - t0), 0, 1)
    return (x * x * (3 - 2 * x)).astype(np.float32)


def clean_card(rgba_or_rgb, bg=None, keep_alpha=False):
    """-> (rgb, alpha, stats). Fringe-only unmix + fringe-only red/magenta halo strip + colour bleed."""
    rgb = rgba_or_rgb[..., :3].astype(np.float32)
    if bg is None:
        bg = border_bg(rgb)
    if keep_alpha and rgba_or_rgb.shape[2] == 4 and (rgba_or_rgb[..., 3] < 0.5).mean() > 0.05:
        a = rgba_or_rgb[..., 3].astype(np.float32)
    else:
        a = grey_key(rgb, bg)
    core = a >= 0.98
    fringe = (a > 0.01) & ~core
    fringe |= core & dilate(~core, 1)   # 1px ring just inside the soft edge
    # unmix the backdrop out of partial-alpha texels (fringe only)
    am = np.maximum(a, 0.2)[..., None]
    unm = np.clip((rgb - (1 - am) * bg) / am, 0, 1)
    out = np.where(fringe[..., None], unm, rgb)
    # nearest subject (core) colour for every fringe texel
    near, _ = propagate(np.where(core[..., None], out, 0), core, steps=6)
    rm_f = fringe & is_redmag(out) & ~is_redmag(near)
    out[rm_f] = near[rm_f]
    stats = {"bg": [round(float(c) * 255, 1) for c in bg], "fringe_px": int(fringe.sum()), "halo_fixed_px": int(rm_f.sum()),
             "core_redmag_px_untouched": int((core & is_redmag(rgb)).sum())}
    return out, a, stats


def bleed(rgb, a):
    out, _ = propagate(np.where((a > 0.5)[..., None], rgb, 0), a > 0.5, steps=24)
    return np.where((a > 0.5)[..., None], rgb, out)

# --------------------------------------------------------------------------- accents (berries / flowers)

def accent_masks(rgb, a):
    h, s, v = hsv(rgb)
    solid = a > 0.6
    berry = solid & ((h < 42) | (h > 340)) & (s > 0.42) & (v > 0.30) & (rgb[..., 0] > rgb[..., 1] + 0.12)
    flower = solid & (h > 275) & (h <= 340) & (s > 0.18) & (v > 0.32)
    return berry, flower


def remove_accents(rgb, a, kinds=("berry", "flower")):
    """Strip berries / flowers out of a leaf crop. Removed texels are re-grown only where leaves surround them
    (holes inside the foliage close; accents on the silhouette edge become transparent, no ghost blobs)."""
    berry, flower = accent_masks(rgb, a)
    m = np.zeros_like(berry)
    if "berry" in kinds:
        m |= berry
    if "flower" in kinds:
        m |= flower
    m = dilate(m, 2) & (a > 0.02)
    leaf = (a > 0.6) & ~m
    fill, _ = propagate(np.where(leaf[..., None], rgb, 0), leaf, steps=40)
    out = np.where(m[..., None], fill * 0.92, rgb)
    a = np.where(m, 0.0, a).astype(np.float32)
    solid = a > 0.6
    for _ in range(10):
        n = sum(shift(solid, dy, dx, False).astype(np.int8) for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)))
        grow = m & ~solid & (n >= 3)
        if not grow.any():
            break
        solid = solid | grow
    a = np.where(m & solid, 1.0, a).astype(np.float32)
    return out, a, int(m.sum())


def components(mask, min_px, max_px):
    """4-connected components (python BFS on a small mask). -> list of (ys, xs)."""
    H, W = mask.shape
    seen = np.zeros_like(mask)
    comps = []
    pts = np.argwhere(mask)
    for y, x in pts:
        if seen[y, x]:
            continue
        stack = [(y, x)]; seen[y, x] = True; ys = []; xs = []
        while stack:
            cy, cx = stack.pop(); ys.append(cy); xs.append(cx)
            for ny, nx in ((cy + 1, cx), (cy - 1, cx), (cy, cx + 1), (cy, cx - 1)):
                if 0 <= ny < H and 0 <= nx < W and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True; stack.append((ny, nx))
            if len(ys) > max_px * 4:
                break
        if min_px <= len(ys) <= max_px:
            comps.append((np.array(ys), np.array(xs)))
    return comps


def extract_sprites(img, kind, scale, max_n=12):
    """Cut round berry ('gold'/'ruby') or 'flower' sprites out of a reference -> list of RGBA (already at `scale`)."""
    rgb = img[..., :3]
    bg = border_bg(rgb)
    a = grey_key(rgb, bg)
    h, s, v = hsv(rgb)
    if kind == "ruby":
        m = ((h > 340) | (h < 10)) & (s > 0.55) & (v > 0.35)
    elif kind == "gold":
        m = (h > 14) & (h < 40) & (s > 0.55) & (v > 0.55)
    else:
        m = (h > 285) & (h < 335) & (s > 0.25) & (v > 0.40)
    m &= a > 0.6
    m = dilate(m, 1)
    H, W = m.shape
    sub = 2
    ms = m[::sub, ::sub]
    lo, hi = (60, 900) if kind != "flower" else (120, 2500)
    comps = components(ms, lo // (sub * sub), hi // (sub * sub))
    out = []
    for ys, xs in comps:
        y0, y1, x0, x1 = ys.min() * sub, (ys.max() + 1) * sub, xs.min() * sub, (xs.max() + 1) * sub
        hh, ww = y1 - y0, x1 - x0
        fill = len(ys) * sub * sub / max(1, hh * ww)
        if not (0.6 < ww / max(hh, 1) < 1.6) or fill < (0.55 if kind != "flower" else 0.35):
            continue
        pad = 2
        y0, x0 = max(0, y0 - pad), max(0, x0 - pad); y1, x1 = min(H, y1 + pad), min(W, x1 + pad)
        rr = rgb[y0:y1, x0:x1]; mm = dilate(m[y0:y1, x0:x1], 1).astype(np.float32) * a[y0:y1, x0:x1]
        sw, sh = max(3, int(round((x1 - x0) * scale))), max(3, int(round((y1 - y0) * scale)))
        spr = resize(np.dstack([rr, mm]), sw, sh)
        out.append((len(ys), spr))
    out.sort(key=lambda t: -t[0])
    return [s for _, s in out[:max_n]]


def paste(rgb, a, spr, cx, cy):
    sh, sw = spr.shape[:2]
    H, W = a.shape
    x0, y0 = int(cx - sw / 2), int(cy - sh / 2)
    if x0 < 0 or y0 < 0 or x0 + sw > W or y0 + sh > H:
        return False
    sa = spr[..., 3:4]
    rgb[y0:y0 + sh, x0:x0 + sw] = rgb[y0:y0 + sh, x0:x0 + sw] * (1 - sa) + spr[..., :3] * sa
    a[y0:y0 + sh, x0:x0 + sw] = np.maximum(a[y0:y0 + sh, x0:x0 + sw], spr[..., 3])
    return True

# --------------------------------------------------------------------------- cell fitting / masks

def fit_cell(rgb, a, cw, ch, anchor="center"):
    """Scale (keep aspect) into cw x ch; anchor 'bottom' puts the stem end on the bottom edge."""
    H, W = a.shape
    s = min(cw / W, ch / H)
    w, h = max(1, int(round(W * s))), max(1, int(round(H * s)))
    r = resize(np.dstack([rgb, a]), w, h)
    out = np.zeros((ch, cw, 4), np.float32)
    x0 = (cw - w) // 2
    y0 = (ch - h) if anchor == "bottom" else (ch - h) // 2
    out[y0:y0 + h, x0:x0 + w] = r
    return out[..., :3], out[..., 3], s


def edge_fade(a, inner_side=None, width=0.22):
    """Soft-kill the alpha toward crop sides that cut through foliage (keeps leaf structure: threshold on the ramp)."""
    H, W = a.shape
    yy, xx = np.mgrid[0:H, 0:W]
    u, v = (xx + 0.5) / W, (yy + 0.5) / H
    ramp = np.ones_like(a)
    for side in inner_side or ():
        d = {"left": u, "right": 1 - u, "top": v, "bottom": 1 - v}[side]
        ramp = np.minimum(ramp, np.clip(d / width, 0, 1))
    # ellipse cap on the corners so no straight cut lines remain
    e = ((u - 0.5) / 0.52) ** 2 + ((v - 0.5) / 0.52) ** 2
    ramp = np.minimum(ramp, np.clip((1.0 - e) / 0.18, 0, 1))
    return np.where(a * ramp > 0.5, a, a * ramp * 0.9)


def pods_variant(rgb, a, rng):
    """Fireweed mid-season: lower flowers spent (dull red-brown, smaller) + slender seed pods from the stem."""
    rgb = rgb.copy(); a = a.copy()
    H, W = a.shape
    yy = np.mgrid[0:H, 0:W][0] / H
    h, s, v = hsv(rgb)
    fl = (a > 0.3) & (h > 275) & (h <= 345) & (s > 0.18)
    low = fl & (yy > 0.52)
    lum = (rgb @ np.array([0.299, 0.587, 0.114], np.float32))[..., None]
    spent = np.clip(np.dstack([lum[..., 0] * 1.05 + 0.08, lum[..., 0] * 0.62, lum[..., 0] * 0.66]), 0, 1)
    k = np.clip((yy - 0.52) / 0.12, 0, 1)[..., None]
    rgb = np.where(low[..., None], rgb * (1 - k) + spent * k, rgb)
    # pods: thin lines from the stem column, 25-40 deg off vertical
    col = np.array([0.50, 0.24, 0.30], np.float32)
    cx = W / 2
    for i in range(14):
        y = H * (0.60 + 0.30 * i / 13) + rng.uniform(-3, 3)
        side = 1 if i % 2 else -1
        ang = math.radians(rng.uniform(22, 40))
        L = W * rng.uniform(0.22, 0.32)
        for t in np.linspace(0, 1, int(L * 2)):
            px, py = cx + side * math.sin(ang) * L * t, y - math.cos(ang) * L * t
            ix, iy = int(px), int(py)
            if 0 <= ix < W - 1 and 0 <= iy < H:
                for dx in (0, 1):
                    rgb[iy, ix + dx] = col * (0.85 + 0.3 * t)
                    a[iy, ix + dx] = 1.0
    return rgb, a


def violet_shift(rgb, a, amount):
    """Preview-only: move magenta / pink flower texels `amount` (0..1) toward violet-pink. Leaves untouched."""
    if amount <= 0:
        return rgb
    h, s, v = hsv(rgb)
    m = (a > 0.05) & (h > 280) & (h <= 345) & (s > 0.18)
    target = np.array([0.72, 0.38, 0.86], np.float32) * v[..., None]
    return np.where(m[..., None], rgb * (1 - amount) + target * amount, rgb)

# --------------------------------------------------------------------------- bark strips

def bark_strip(base, rng, res=128, prickles=False):
    H = W = res
    n = rng.random((H // 4, W // 2)).astype(np.float32)
    n = resize(n[..., None], W, H)[..., 0]
    streak = resize(rng.random((1, W)).astype(np.float32)[..., None], W, H)[..., 0]
    l = 0.82 + 0.22 * n + 0.18 * (streak - 0.5)
    rgb = np.clip(base[None, None, :] * l[..., None], 0, 1)
    hgt = 0.5 * n + 0.5 * streak
    if prickles:
        for _ in range(26):
            y, x = int(rng.integers(0, H)), int(rng.integers(1, W - 2))
            rgb[y:y + 2, x:x + 2] *= 0.45; hgt[y:y + 2, x:x + 2] += 0.6
    return rgb.astype(np.float32), hgt


def sample_colour(img, box, pred=None):
    c = crop(img[..., :3], box)
    bg = border_bg(img[..., :3])
    a = grey_key(c, bg)
    m = a > 0.95
    if pred is not None:
        m &= pred(c)
    return np.median(c[m], 0) if m.sum() > 20 else np.array([0.45, 0.33, 0.22], np.float32)

# --------------------------------------------------------------------------- presets

def _place_accents(rgb, a, sprites, n, rng):
    if not sprites or n <= 0:
        return 0
    H, W = a.shape
    solid = np.argwhere(a > 0.95)
    if len(solid) == 0:
        return 0
    k = 0
    for _ in range(n * 6):
        if k >= n:
            break
        y, x = solid[int(rng.integers(0, len(solid)))]
        if y < H * 0.12 or y > H * 0.9:
            continue
        if paste(rgb, a, sprites[int(rng.integers(0, len(sprites)))], x, y):
            k += 1
    return k


def salmonberry_atlas(refs, rng, berry="gold", season="berries", leaf_override=None):
    """Atlas 256x512: 4 leaf clusters (128^2, rows 0-256) + 2 drooping tip sprays (128x256)."""
    C, D = refs["canes"], refs["dense"]
    atlas = np.zeros((ATLAS_H, ATLAS_W, 4), np.float32)
    cells = {}
    stats = {"cleanup": [], "accents": 0, "removed_px": 0}
    jobs = [  # (name, src, box, inner sides, cell rect x,y,w,h, anchor)
        ("cluster0", C, (0.02, 0.27, 0.23, 0.50), ("right",), (0, 0, 128, 128), "center"),
        ("cluster1", C, (0.77, 0.27, 0.98, 0.50), ("left",), (128, 0, 128, 128), "center"),
        ("cluster2", D, (0.01, 0.35, 0.21, 0.57), ("right",), (0, 128, 128, 128), "center"),
        ("cluster3", D, (0.79, 0.35, 0.99, 0.57), ("left",), (128, 128, 128, 128), "center"),
        ("tip0", C, (0.30, 0.04, 0.46, 0.34), ("bottom",), (0, 256, 128, 256), "bottom"),
        ("tip1", C, (0.54, 0.05, 0.70, 0.35), ("bottom",), (128, 256, 128, 256), "bottom"),
    ]
    # accent sprites from the references (one berry colour per plant; flowers OR berries)
    scale_guess = 128 / (0.21 * C.shape[1])
    if season == "flowers":
        sprites = extract_sprites(C, "flower", scale_guess) + extract_sprites(D, "flower", scale_guess)
    else:
        sprites = extract_sprites(C if berry == "ruby" else D, berry, scale_guess)
    stats["sprites"] = len(sprites)
    for name, src, box, inner, (x, y, w, h), anchor in jobs:
        if leaf_override is not None and name.startswith("cluster"):
            c = leaf_override
        else:
            c = crop(src, box)
        rgb, a, st = clean_card(c, border_bg(src[..., :3]) if leaf_override is None or not name.startswith("cluster") else None,
                                keep_alpha=leaf_override is not None and name.startswith("cluster"))
        stats["cleanup"].append({name: st})
        rgb, a, nrem = remove_accents(rgb, a)
        stats["removed_px"] += nrem
        a = edge_fade(a, inner)
        r2, a2, _ = fit_cell(rgb, a, w, h, anchor)
        # sparse accents: ~half the cells get 1-2, tips get 1
        n = int(rng.integers(0, 3)) if name.startswith("cluster") else int(rng.integers(0, 2))
        stats["accents"] += _place_accents(r2, a2, sprites, n, rng)
        tone = 0.86 if name in ("cluster2", "cluster3") else (1.06 if name.startswith("tip") else 1.0)   # darker base / lighter tips
        atlas[y:y + h, x:x + w, :3] = np.clip(r2 * tone, 0, 1); atlas[y:y + h, x:x + w, 3] = a2
        cells[name] = (x, y, w, h)
    cane = sample_colour(C, (0.38, 0.72, 0.62, 0.92))
    return atlas, cells, cane, stats


def fireweed_atlas(refs, rng, pods=False, flower_shift=0.0, spike_override=None):
    """Atlas 256x512: spike A (128x384) + spike B (128x384, mirrored or mid-season pods) + leaf band (256x128)."""
    F = refs["fireweed"]
    atlas = np.zeros((ATLAS_H, ATLAS_W, 4), np.float32)
    stats = {"cleanup": []}
    bg = border_bg(F[..., :3])
    if spike_override is not None:
        rgb, a, st = clean_card(spike_override, None, keep_alpha=True)
    else:
        rgb, a, st = clean_card(crop(F, (0.31, 0.0, 0.70, 0.66)), bg)
    stats["cleanup"].append({"spike": st})
    H, W = a.shape
    yy, xx = np.mgrid[0:H, 0:W]
    # leaves poking into the bottom of the spike crop: keep only the stem column in the last 14 %
    low = (yy / H > 0.86) & (np.abs(xx / W - 0.5) > 0.06)
    a = np.where(low, a * np.clip((0.96 - yy / H) / 0.1, 0, 1), a)
    sa_rgb, sa_a, _ = fit_cell(rgb, a, 128, 384, "bottom")
    if pods:
        sb_rgb, sb_a = pods_variant(sa_rgb, sa_a, rng)
    else:
        sb_rgb, sb_a = sa_rgb[:, ::-1].copy(), sa_a[:, ::-1].copy()   # mirrored left-right (never v-flipped)
    if flower_shift > 0:
        sa_rgb = violet_shift(sa_rgb, sa_a, flower_shift); sb_rgb = violet_shift(sb_rgb, sb_a, flower_shift)
    atlas[0:384, 0:128, :3], atlas[0:384, 0:128, 3] = sa_rgb, sa_a
    atlas[0:384, 128:256, :3], atlas[0:384, 128:256, 3] = sb_rgb, sb_a
    rgb, a, st = clean_card(crop(F, (0.03, 0.60, 0.97, 1.0)), bg)
    stats["cleanup"].append({"leafband": st})
    rgb, a, _ = remove_accents(rgb, a, ("flower",))   # flowers belong to the spike cards only
    a = edge_fade(a, ("bottom",), 0.12)
    lr, la, _ = fit_cell(rgb, a, 256, 128, "bottom")
    atlas[384:512, :, :3], atlas[384:512, :, 3] = lr, la
    cells = {"spikeA": (0, 0, 128, 384), "spikeB": (128, 0, 128, 384), "band": (0, 384, 256, 128)}
    stem = sample_colour(F, (0.47, 0.70, 0.53, 0.98), lambda c: (c[..., 1] > 0.15))
    return atlas, cells, stem, stats


def bc3_bytes(w, h, mips=True):
    n = 128
    while True:
        n += max(1, (w + 3) // 4) * max(1, (h + 3) // 4) * 16
        if not mips or (w == 1 and h == 1):
            return n
        w, h = max(1, w // 2), max(1, h // 2)

