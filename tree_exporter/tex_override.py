"""Timberline Studio foliage texture overrides (export_bush v1.11.0, tex_override 1.0.0).
params["textures"] = {"leaf": slot, "bark": slot}; slot = {"source": "default"|"library"|"file", "path": str,
  "hue": deg (-180..180), "sat": x (0..2), "val": x (0..2), "alpha": "builtin"|"image"}.
A slot is ACTIVE only if source != default (with a readable image) or the tint is not identity. With no active slot this
module patches nothing, so every export stays byte-identical to v1.10.0. Only the albedo (alb) TGA of the leaf atlas / bark strip
is replaced; size, uncompressed 32 bpp TGA, the |TN / |PN materials and the normal/MGA maps stay as the rig wrote them.
Leaf atlas: the image is resized to the rig's atlas (256x512) and must follow the same 2x2 cell layout; alpha is the built-in
cutout unless alpha == "image" and the image has its own alpha (then thresholded at 0.5, like the built-in cards)."""
from __future__ import annotations
import colorsys, os
import numpy as np

VERSION = "tex_override 1.0.0"
SLOTS = ("leaf", "bark")


def _num(v, lo, hi, d):
    try:
        v = float(v)
    except (TypeError, ValueError):
        return d
    return d if v != v else min(hi, max(lo, v))


def norm_slot(s):
    if not isinstance(s, dict):
        return None
    src = s.get("source") if s.get("source") in ("default", "library", "file") else "default"
    out = {"source": src, "hue": _num(s.get("hue"), -180, 180, 0.0), "sat": _num(s.get("sat"), 0, 2, 1.0), "val": _num(s.get("val"), 0, 2, 1.0),
           "alpha": "image" if s.get("alpha") == "image" else "builtin"}
    if src != "default":
        out["path"] = str(s.get("path") or "")
    return out


def active(s):
    return bool(s) and (s["source"] != "default" or s["hue"] != 0 or s["sat"] != 1 or s["val"] != 1)


def active_slots(p):
    t = p.get("textures") if isinstance(p, dict) else None
    if not isinstance(t, dict):
        return {}
    out = {}
    for k in SLOTS:
        s = norm_slot(t.get(k))
        if active(s):
            out[k] = s
    return out


def retint(rgb, hue, sat, val):
    """HSV retint, same maths as the UI preview (src/lib/foliageTextures.ts): h += hue/360, s *= sat, v *= val."""
    if hue == 0 and sat == 1 and val == 1:
        return rgb
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = np.max(rgb, axis=-1); mn = np.min(rgb, axis=-1); d = mx - mn
    h = np.zeros_like(mx); nz = d > 1e-9
    rc = np.where(nz, (mx - r) / np.where(nz, d, 1), 0); gc = np.where(nz, (mx - g) / np.where(nz, d, 1), 0); bc = np.where(nz, (mx - b) / np.where(nz, d, 1), 0)
    h = np.where(r == mx, bc - gc, np.where(g == mx, 2.0 + rc - bc, 4.0 + gc - rc)); h = np.where(nz, (h / 6.0) % 1.0, 0.0)
    s = np.where(mx > 1e-9, d / np.where(mx > 1e-9, mx, 1), 0.0); v = mx
    h = (h + hue / 360.0) % 1.0; s = np.clip(s * sat, 0, 1); v = np.clip(v * val, 0, 1)
    i = np.floor(h * 6.0).astype(int) % 6; f = h * 6.0 - np.floor(h * 6.0)
    p_ = v * (1 - s); q_ = v * (1 - s * f); t_ = v * (1 - s * (1 - f))
    sel = [(v, t_, p_), (q_, v, p_), (p_, v, t_), (p_, q_, v), (t_, p_, v), (v, p_, q_)]
    out = np.zeros_like(rgb)
    for k, (a, b_, c) in enumerate(sel):
        m = i == k
        out[..., 0] = np.where(m, a, out[..., 0]); out[..., 1] = np.where(m, b_, out[..., 1]); out[..., 2] = np.where(m, c, out[..., 2])
    return out


def _resize(img, h, w):
    """area-average / nearest resample to h x w (numpy only)."""
    H, W = img.shape[:2]
    if (H, W) == (h, w):
        return img.astype(np.float32)
    ys = (np.arange(h) + 0.5) * H / h; xs = (np.arange(w) + 0.5) * W / w
    if H >= h and W >= w:   # box filter
        yi = np.minimum((np.arange(h + 1) * H / h).astype(int), H); xi = np.minimum((np.arange(w + 1) * W / w).astype(int), W)
        c = np.cumsum(np.cumsum(np.pad(img.astype(np.float64), ((1, 0), (1, 0), (0, 0))), 0), 1)
        y0, y1 = yi[:-1], np.maximum(yi[1:], yi[:-1] + 1); x0, x1 = xi[:-1], np.maximum(xi[1:], xi[:-1] + 1)
        s = c[y1][:, x1] - c[y0][:, x1] - c[y1][:, x0] + c[y0][:, x0]
        return (s / ((y1 - y0)[:, None, None] * (x1 - x0)[None, :, None])).astype(np.float32)
    return img[np.minimum(ys.astype(int), H - 1)][:, np.minimum(xs.astype(int), W - 1)].astype(np.float32)


def load_any(path, load_img, load_tga):
    """-> float32 HxWx4 top-down (alpha 1 if the image has none), or None."""
    if not path or not os.path.isfile(path):
        return None
    if path.lower().endswith(".tga"):
        try:
            return load_tga(path).astype(np.float32) / 255.0
        except Exception:
            pass
    a = load_img(path)
    return a if a.shape[2] == 4 else np.dstack([a, np.ones(a.shape[:2], np.float32)])


def install(p, ET, load_img, load_tga, warnings):
    """Wrap ET.write_set for the active slots. Returns (restore_fn, report) - restore_fn() puts the original back."""
    sl = active_slots(p)
    if not sl:
        return (lambda: None), None
    orig = ET.write_set
    report = {"version": VERSION, "slots": {}}
    imgs = {}
    for k, s in sl.items():
        if s["source"] != "default":
            im = load_any(s.get("path"), load_img, load_tga)
            if im is None:
                warnings.append(f"texture override ({k}): image not found, kept the built-in texture: {s.get('path')}")
            imgs[k] = im
        report["slots"][k] = dict(s)

    def write_set(pack, pid, tag, t):
        s = sl.get(tag)
        if s is not None:
            alb = np.asarray(t["alb"], np.float32); h, w = alb.shape[:2]
            im = imgs.get(tag)
            if im is not None:
                src = _resize(im, h, w); rgb = src[..., :3]
                if tag == "leaf":
                    a = (src[..., 3] > 0.5).astype(np.float32) if s["alpha"] == "image" and (im[..., 3] < 0.99).any() else alb[..., 3]
                else:
                    a = alb[..., 3]
            else:
                rgb, a = alb[..., :3], alb[..., 3]
            rgb = np.clip(retint(np.clip(rgb, 0, 1), s["hue"], s["sat"], s["val"]), 0.02, 1.0)
            t = dict(t); t["alb"] = np.dstack([rgb, a]).astype(np.float32)
            report["slots"][tag].update({"applied": True, "size": [w, h], "image_used": im is not None})
        return orig(pack, pid, tag, t)

    ET.write_set = write_set

    def restore():
        ET.write_set = orig
    return restore, report
