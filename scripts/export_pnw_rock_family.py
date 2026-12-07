"""Regional PNW rock families on top of Modder's Rock_GN_Proof export_rock.py (unchanged).

Headless (one rock per call):
  blender --background --factory-startup --python-exit-code 1 --python export_pnw_rock_family.py -- \
      --spec spec.json --name pnw_rock_coast_mid_01 --out <exports root>

What this adds over plain export_rock.py (lessons from the near-black PNW rocks, pnw_flora rev 12):
  * family bake materials: coast mossy granite, kootenay grey/tan granite, okanagan tan sandstone + lichen
  * albedo: Rec.709 luminance mean held in [ALB_MIN, ALB_MAX] (sRGB 0-255)
  * AO: only a light crevice AO kept (AO_KEEP of the baked darkening, floor AO_FLOOR)
  * gloss: dry rock, capped (never wet-looking)
  * normals: soften toward flat until the mean tilt is <= NRM_TILT_MAX deg
  * every map pull-push dilated across all UV gutters (no black texels bleeding into mips)
Monkeypatches export_rock.build_granite_bake_material and export_rock.pack_and_save_tgas at runtime;
the Rock_GN_Proof files are not modified.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

import bpy
import numpy as np

_rgp = os.environ.get("ROCK_GN_PROOF", "").strip()
if not _rgp:
    raise SystemExit("Set ROCK_GN_PROOF to the Rock_GN_Proof folder. This script does not assume a path.")
RGP = Path(_rgp)
if str(RGP) not in sys.path:
    sys.path.insert(0, str(RGP))
import export_rock as er  # noqa: E402
from tga_io import save_tga  # noqa: E402

ALB_MIN, ALB_TARGET, ALB_MAX = 108.0, 118.0, 140.0
ALB_GAIN_MAX = 2.1
AO_KEEP, AO_FLOOR = 0.35, 175 / 255.0
GLOSS_MIN, GLOSS_MAX = 0.04, 0.20          # 10..51 /255, cap well under Modder's 70
NRM_TILT_MAX = 10.0                        # mean tilt (deg) after softening
NRM_P90_MAX = 20.0

FAMILY = {"name": None}


# ---------------------------------------------------------------------------
# Family bake materials
# ---------------------------------------------------------------------------

def _n(nt, t, **kw):
    n = nt.nodes.new(t)
    for k, v in kw.items():
        setattr(n, k, v)
    return n


def _ramp(nt, stops):
    r = _n(nt, "ShaderNodeValToRGB")
    els = r.color_ramp.elements
    els[0].position, els[0].color = stops[0][0], (*stops[0][1], 1)
    els[1].position, els[1].color = stops[-1][0], (*stops[-1][1], 1)
    for pos, col in stops[1:-1]:
        e = els.new(pos)
        e.color = (*col, 1)
    return r


def _mix(nt, fac, a, b):
    m = _n(nt, "ShaderNodeMix", data_type="RGBA")
    m.blend_type = "MIX"
    L = nt.links
    if isinstance(fac, float):
        m.inputs["Factor"].default_value = fac
    else:
        L.new(fac, m.inputs["Factor"])
    for sock, v in (("A", a), ("B", b)):
        if isinstance(v, tuple):
            m.inputs[sock].default_value = (*v, 1)
        else:
            L.new(v, m.inputs[sock])
    return m.outputs["Result"]


def _math(nt, op, a, b=None, clamp=False):
    m = _n(nt, "ShaderNodeMath", operation=op)
    m.use_clamp = clamp
    for i, v in enumerate((a, b)):
        if v is None:
            continue
        if isinstance(v, (int, float)):
            m.inputs[i].default_value = float(v)
        else:
            nt.links.new(v, m.inputs[i])
    return m.outputs["Value"]


def _maprange(nt, v, a, b):
    m = _n(nt, "ShaderNodeMapRange", clamp=True)
    nt.links.new(v, m.inputs["Value"])
    m.inputs["From Min"].default_value = a
    m.inputs["From Max"].default_value = b
    return m.outputs["Result"]


def build_family_material(name: str = "M_Rock_Family_Bake", seed: int = 42) -> bpy.types.Material:
    fam = FAMILY["name"]
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    nt = mat.node_tree
    nt.nodes.clear()
    L = nt.links
    out = _n(nt, "ShaderNodeOutputMaterial")
    bsdf = _n(nt, "ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.2
    L.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = _n(nt, "ShaderNodeTexCoord")
    mp = _n(nt, "ShaderNodeMapping")
    s = (seed % 997) * 0.013
    mp.inputs["Location"].default_value = (s, s * 0.7, s * 1.3)
    L.new(tc.outputs["Object"], mp.inputs["Vector"])
    vec = mp.outputs["Vector"]
    geo = _n(nt, "ShaderNodeNewGeometry")
    sep = _n(nt, "ShaderNodeSeparateXYZ")
    L.new(geo.outputs["Normal"], sep.inputs["Vector"])
    up = sep.outputs["Z"]

    def noise(scale, detail=6.0, rough=0.55, w=None):
        n = _n(nt, "ShaderNodeTexNoise")
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        n.inputs["Roughness"].default_value = rough
        L.new(vec, n.inputs["Vector"])
        return n.outputs["Fac"]

    def vor(scale, feat="F1"):
        v = _n(nt, "ShaderNodeTexVoronoi", feature=feat)
        v.inputs["Scale"].default_value = scale
        L.new(vec, v.inputs["Vector"])
        return v.outputs["Distance"]

    n_big = noise(2.2, 4.0)
    n_mid = noise(7.0, 8.0)
    n_fine = noise(28.0, 3.0, 0.6)
    speck = vor(38.0)

    if fam == "coast":
        # cool blue-grey granite
        r = _ramp(nt, [(0.25, (0.20, 0.215, 0.235)), (0.55, (0.31, 0.33, 0.355)), (0.85, (0.45, 0.47, 0.50))])
        L.new(n_mid, r.inputs["Fac"])
        col = r.outputs["Color"]
        dark = _math(nt, "LESS_THAN", speck, 0.12)
        col = _mix(nt, _math(nt, "MULTIPLY", dark, 0.6), col, (0.11, 0.11, 0.10))
        # moss on up-facing surfaces, broken by noise
        top = _maprange(nt, up, 0.25, 0.75)
        brk = _maprange(nt, n_big, 0.42, 0.58)
        moss = _math(nt, "MULTIPLY", top, brk, clamp=True)
        mcol = _mix(nt, n_fine, (0.030, 0.080, 0.018), (0.060, 0.125, 0.030))  # deep green moss
        col = _mix(nt, moss, col, mcol)
        # pale grey-green crust lichen dots
        lich = _math(nt, "MULTIPLY", _math(nt, "LESS_THAN", vor(14.0), 0.08), _maprange(nt, n_mid, 0.45, 0.6))
        col = _mix(nt, _math(nt, "MULTIPLY", lich, 0.7), col, (0.42, 0.45, 0.38))
        rough = _math(nt, "ADD", _math(nt, "MULTIPLY", moss, 0.08), 0.84)
    elif fam == "kootenay":
        grey = _ramp(nt, [(0.3, (0.26, 0.26, 0.255)), (0.8, (0.44, 0.44, 0.43))])
        L.new(n_mid, grey.inputs["Fac"])
        tan = _ramp(nt, [(0.3, (0.34, 0.29, 0.22)), (0.8, (0.52, 0.45, 0.35))])
        L.new(n_mid, tan.inputs["Fac"])
        col = _mix(nt, _maprange(nt, n_big, 0.22, 0.48), grey.outputs["Color"], tan.outputs["Color"])  # mostly tan
        feld = _math(nt, "GREATER_THAN", speck, 0.42)
        col = _mix(nt, _math(nt, "MULTIPLY", feld, 0.55), col, (0.62, 0.60, 0.56))
        bio = _math(nt, "LESS_THAN", vor(55.0), 0.10)
        col = _mix(nt, _math(nt, "MULTIPLY", bio, 0.7), col, (0.10, 0.10, 0.10))
        # rust streaks: noise stretched along Z (vertical runs) + broad rust patches
        mp2 = _n(nt, "ShaderNodeMapping")
        mp2.inputs["Scale"].default_value = (6.0, 6.0, 0.7)
        mp2.inputs["Location"].default_value = (s * 1.7, s * 0.3, 0.0)
        L.new(tc.outputs["Object"], mp2.inputs["Vector"])
        ns = _n(nt, "ShaderNodeTexNoise")
        ns.inputs["Scale"].default_value = 2.5
        ns.inputs["Detail"].default_value = 3.0
        L.new(mp2.outputs["Vector"], ns.inputs["Vector"])
        streak = _math(nt, "MULTIPLY", _maprange(nt, ns.outputs["Fac"], 0.56, 0.68), 0.6)
        col = _mix(nt, streak, col, (0.46, 0.25, 0.10))
        rust = _math(nt, "MULTIPLY", _maprange(nt, n_big, 0.62, 0.75), 0.35)
        col = _mix(nt, rust, col, (0.44, 0.28, 0.15))
        rough = _math(nt, "ADD", _math(nt, "MULTIPLY", n_fine, 0.06), 0.84)
    elif fam == "okanagan":
        # bedded sandstone: bands along Z, distorted
        wave = _n(nt, "ShaderNodeTexWave", wave_type="BANDS", bands_direction="Z")
        wave.inputs["Scale"].default_value = 2.2
        wave.inputs["Distortion"].default_value = 7.0
        wave.inputs["Detail"].default_value = 3.0
        L.new(vec, wave.inputs["Vector"])
        r = _ramp(nt, [(0.2, (0.50, 0.38, 0.22)), (0.5, (0.62, 0.49, 0.31)), (0.85, (0.74, 0.62, 0.42))])  # ochre/buff
        bands = _math(nt, "ADD", _math(nt, "MULTIPLY", wave.outputs["Fac"], 0.22), _math(nt, "MULTIPLY", n_mid, 0.78))
        L.new(bands, r.inputs["Fac"])
        col = r.outputs["Color"]
        # lichen: orange (Xanthoria) + pale green-grey crusts, more on top
        v1 = vor(9.0)
        top = _maprange(nt, up, -0.1, 0.8)
        orange = _math(nt, "MULTIPLY", _math(nt, "LESS_THAN", v1, 0.16), _maprange(nt, n_big, 0.5, 0.62))
        col = _mix(nt, _math(nt, "MULTIPLY", orange, top), col, (0.55, 0.30, 0.07))
        green = _math(nt, "MULTIPLY", _math(nt, "LESS_THAN", vor(5.5), 0.22), _maprange(nt, n_big, 0.35, 0.48))
        col = _mix(nt, _math(nt, "MULTIPLY", green, 0.85), col, (0.40, 0.44, 0.30))
        rough = _math(nt, "ADD", _math(nt, "MULTIPLY", n_fine, 0.05), 0.88)
    else:
        raise ValueError(f"unknown family {fam!r}")

    L.new(col, bsdf.inputs["Base Color"])
    L.new(rough, bsdf.inputs["Roughness"])
    # moderate bump; post step softens to <= NRM_TILT_MAX mean tilt (old rocks: 25-38 deg)
    b1 = _n(nt, "ShaderNodeBump")
    b1.inputs["Strength"].default_value = 0.6
    b1.inputs["Distance"].default_value = 0.12
    L.new(n_mid, b1.inputs["Height"])
    b2 = _n(nt, "ShaderNodeBump")
    b2.inputs["Strength"].default_value = 0.35
    b2.inputs["Distance"].default_value = 0.04
    L.new(n_fine, b2.inputs["Height"])
    L.new(b2.outputs["Normal"], b1.inputs["Normal"])
    L.new(b1.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


# ---------------------------------------------------------------------------
# UV mask + pull-push dilation
# ---------------------------------------------------------------------------

def uv_mask(ob, res: int) -> np.ndarray:
    """Top-down (row 0 = v=1) coverage mask of the UV triangles, grown by 1 px."""
    me = ob.data
    me.calc_loop_triangles()
    uvl = me.uv_layers.active.data
    uv = np.empty(len(uvl) * 2, np.float64)
    uvl.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    tl = np.empty(len(me.loop_triangles) * 3, np.int64)
    me.loop_triangles.foreach_get("loops", tl)
    tri = uv[tl.reshape(-1, 3)]                     # (T,3,2)
    px = np.stack([tri[..., 0] * res - 0.5, (1.0 - tri[..., 1]) * res - 0.5], -1)
    m = np.zeros((res, res), bool)
    for t in px:
        x0, y0 = np.floor(t.min(0)).astype(int) - 1
        x1, y1 = np.ceil(t.max(0)).astype(int) + 1
        x0, y0 = max(x0, 0), max(y0, 0)
        x1, y1 = min(x1, res - 1), min(y1, res - 1)
        if x1 < x0 or y1 < y0:
            continue
        ys, xs = np.mgrid[y0:y1 + 1, x0:x1 + 1]
        (ax, ay), (bx, by), (cx, cy) = t
        d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(d) < 1e-12:
            continue
        l1 = ((by - cy) * (xs - cx) + (cx - bx) * (ys - cy)) / d
        l2 = ((cy - ay) * (xs - cx) + (ax - cx) * (ys - cy)) / d
        l3 = 1 - l1 - l2
        e = 1.0 / max(abs(d) ** 0.5, 1.0) + 0.02   # ~1 px conservative edge
        inside = (l1 >= -e) & (l2 >= -e) & (l3 >= -e)
        m[y0:y1 + 1, x0:x1 + 1] |= inside
    # grow 1 px
    g = m.copy()
    g[1:] |= m[:-1]; g[:-1] |= m[1:]; g[:, 1:] |= m[:, :-1]; g[:, :-1] |= m[:, 1:]
    return g


def pull_push(img: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Fill every pixel outside mask from the surrounding island colours (all mip levels)."""
    levels = [(img * mask[..., None], mask.astype(np.float64))]
    while levels[-1][1].shape[0] > 1:
        c, w = levels[-1]
        h2 = c.shape[0] // 2
        c2 = c.reshape(h2, 2, h2, 2, -1).sum((1, 3))
        w2 = w.reshape(h2, 2, h2, 2).sum((1, 3))
        levels.append((c2, w2))
    # normalise
    norm = [(c / np.maximum(w, 1e-9)[..., None], w > 0) for c, w in levels]
    cur = norm[-1][0]
    for c, valid in reversed(norm[:-1]):
        up = np.repeat(np.repeat(cur, 2, 0), 2, 1)
        cur = np.where(valid[..., None], c, up)
    return np.where(mask[..., None], img, cur)


# ---------------------------------------------------------------------------
# Post-processed pack (replaces er.pack_and_save_tgas)
# ---------------------------------------------------------------------------

def lum709_srgb255(rgb01_linear: np.ndarray) -> np.ndarray:
    # baked basecolor image is sRGB-tagged; Blender stores float pixels in linear -> to sRGB
    a = np.clip(rgb01_linear, 0, 1)
    s = np.where(a <= 0.0031308, a * 12.92, 1.055 * np.power(a, 1 / 2.4) - 0.055)
    return s


def tilt_stats(n01: np.ndarray, mask: np.ndarray) -> dict:
    x = n01[..., 0] * 2 - 1
    y = n01[..., 1] * 2 - 1
    z = np.sqrt(np.clip(1 - x * x - y * y, 0, 1))
    t = np.degrees(np.arccos(z))[mask]
    return {"tilt_mean_deg": float(t.mean()), "tilt_p90_deg": float(np.percentile(t, 90)),
            "frac_tilt_gt30": float((t > 30).mean())}


def pack_and_save_family(images: dict, out_dir: Path, pid: str) -> dict:
    res = images["basecolor"].size[0]
    ob = bpy.data.objects.get(er.MESH_ELEMENT_NAME)
    mask = uv_mask(ob, res)
    bc = er.img_pixels(images["basecolor"])[..., :3].astype(np.float64)
    nrm = er.img_pixels(images["normal"])[..., :3].astype(np.float64)
    rough = er.img_pixels(images["roughness"])[..., 0].astype(np.float64)
    ao = er.img_pixels(images["ao"])[..., 0].astype(np.float64)

    # Blender returns basecolor pixels as linear floats for sRGB images? Check by range of
    # known ramp values; img.pixels are stored in the image's colour space (sRGB) for byte
    # buffers but linear for float buffers. Bake images are byte images -> sRGB values.
    srgb = bc if not images["basecolor"].is_float else lum709_srgb255(bc)

    # texels inside the UV layout that the bake left empty (degenerate / overlapping faces on
    # multi-piece shapes) are treated as gutter too, so they get filled instead of staying black
    holes = mask & (srgb.max(-1) < 0.02)
    mask = mask & ~holes

    def lum(a):
        return float((0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2])[mask].mean() * 255)

    raw = {"alb_lum_mean": lum(srgb), "ao_mean": float(ao[mask].mean()),
           "gloss_mean": float((1 - rough)[mask].mean()), **{f"nrm_{k}": v for k, v in tilt_stats(nrm, mask).items()}}

    # albedo (v2): small per-rock hue shift, then the luminance gain is solved after gutter fill so
    # the full-texture 8-bit Rec.709 mean hits the per-rock target and never drops below the v1 floor
    L0 = raw["alb_lum_mean"]
    hue = FAMILY.get("hue_shift") or [1.0, 1.0, 1.0]
    alb0 = np.clip(srgb * np.array(hue, np.float64), 0, 1)
    tgt = FAMILY.get("lum_target")
    floor = FAMILY.get("lum_floor")
    if tgt is not None and floor is not None:
        tgt = max(float(tgt), float(floor) + 0.3)
    gain = 1.0
    # AO: light crevice AO only
    ao2 = np.maximum(1 - (1 - np.clip(ao, 0, 1)) * AO_KEEP, AO_FLOOR)
    # gloss: dry rock band
    gloss = np.clip(1 - rough, GLOSS_MIN, GLOSS_MAX)
    metal = np.zeros_like(gloss)

    # normals: soften toward flat until mean tilt <= NRM_TILT_MAX
    v = nrm * 2 - 1
    soften = 1.0
    for _ in range(12):
        xy = v[..., :2] * soften
        z = np.sqrt(np.clip(1 - (xy ** 2).sum(-1), 0, 1))
        n01 = np.dstack([xy, z]) * 0.5 + 0.5
        st = tilt_stats(n01, mask)
        if st["tilt_mean_deg"] <= NRM_TILT_MAX and st["tilt_p90_deg"] <= NRM_P90_MAX:
            break
        soften *= 0.85
    nrm2 = n01

    # dilate every map across the UV gutters
    alb0 = pull_push(alb0, mask)

    def lum8(a):
        a8 = np.clip(np.floor(a * 255 + 0.5), 0, 255)
        return float((0.2126 * a8[..., 0] + 0.7152 * a8[..., 1] + 0.0722 * a8[..., 2]).mean())
    if tgt is None:  # v1 behaviour: hold luminance in [ALB_MIN, ALB_MAX]
        if L0 < ALB_MIN:
            gain = min(ALB_TARGET / max(L0, 1e-3), ALB_GAIN_MAX)
        elif L0 > ALB_MAX:
            gain = ALB_MAX / L0
    else:
        lo, hi = 0.3, 3.0
        for _ in range(40):
            gain = 0.5 * (lo + hi)
            if lum8(alb0 * gain) < tgt:
                lo = gain
            else:
                hi = gain
        gain = hi
    alb = np.clip(alb0 * gain, 0, 1)
    mga = pull_push(np.dstack([metal, gloss, ao2]), mask)
    nrm2 = pull_push(nrm2, mask)
    xy = nrm2[..., :2] * 2 - 1                       # re-normalise after averaging
    nrm2 = np.dstack([xy, np.sqrt(np.clip(1 - (xy ** 2).sum(-1), 0, 1))]) * 0.5 + 0.5

    p_alb, p_nrm, p_mga = (out_dir / f"{pid}_{k}.tga" for k in ("alb", "nrm", "mga"))
    one = np.ones((res, res, 1))
    save_tga(p_alb, np.concatenate([alb, one], -1).astype(np.float32), bpp=32)
    save_tga(p_nrm, np.concatenate([nrm2, one], -1).astype(np.float32), bpp=32)
    save_tga(p_mga, mga.astype(np.float32), bpp=24)

    a8 = np.clip(np.floor(alb * 255 + 0.5), 0, 255)
    final = {
        "alb_lum_mean": float((0.2126 * a8[..., 0] + 0.7152 * a8[..., 1] + 0.0722 * a8[..., 2]).mean()),
        "alb_rgb_mean": float(a8.mean()),
        "alb_gain": round(gain, 4), "alb_lum_target": tgt, "alb_lum_floor_v1": floor, "hue_shift": hue,
        "alb_black_px_frac": float((a8.max(-1) < 16).mean()),
        "ao_mean_255": float(ao2[mask].mean() * 255), "ao_min_255": float(ao2.min() * 255),
        "gloss_mean_255": float(gloss.mean() * 255), "gloss_max_255": float(gloss.max() * 255),
        "metal_max": 0,
        "nrm_soften": round(soften, 4),
        **{f"nrm_{k}": v for k, v in tilt_stats(nrm2, np.ones_like(mask)).items()},
        "uv_coverage": float(mask.mean()), "bake_holes_filled_px": int(holes.sum()),
    }
    check = {"metal_mean": 0.0, "gloss_mean": float(gloss.mean()), "ao_mean": float(ao2.mean()),
             "rough_mean": float(1 - gloss.mean()), "raw_bake": raw, "final": final,
             "note": f"family={FAMILY['name']}; AO keep {AO_KEEP} floor {AO_FLOOR*255:.0f}; "
                     f"gloss {GLOSS_MIN}-{GLOSS_MAX}; normals softened x{soften:.3f}; pull-push gutter fill"}
    er.log(f"  family post {json.dumps(final)}")
    return {"alb": str(p_alb), "nrm": str(p_nrm), "mga": str(p_mga), "mga_check": check}


er.build_granite_bake_material = build_family_material
er.pack_and_save_tgas = pack_and_save_family


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--spec", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    spec = json.loads(Path(a.spec).read_text(encoding="utf-8"))
    item = next(r for r in spec["rocks"] if r["name"] == a.name)
    FAMILY["name"] = item["family"]
    for k in ("lum_target", "lum_floor", "hue_shift"):
        FAMILY[k] = item.get(k)
    params = {k: v for k, v in item.items() if k not in ("family", "size_class", "region", "notes", "lum_target", "lum_floor", "hue_shift")}
    params["out_dir"] = a.out
    tmp = Path(a.out) / f"_params_{a.name}.json"
    tmp.write_text(json.dumps(params), encoding="utf-8")
    try:
        ns = argparse.Namespace(**{k: None for k in (
            "seed", "preset", "size_x", "size_y", "size_z", "smooth_jagged", "overhang", "cracks",
            "face_budget", "name", "out", "texture_res", "bake_samples", "bury_depth", "shape",
            "piece_count", "split_gap", "cluster_spread", "split_angle")})
        p = er.load_params(str(tmp), ns)
    finally:
        tmp.unlink(missing_ok=True)
    try:
        m = er.export_one(p)
        man = Path(m["pack_dir"]) / "manifest.json"
        d = json.loads(man.read_text(encoding="utf-8"))
        d.update({"family": item["family"], "region": item.get("region"), "size_class": item.get("size_class"),
                  "exporter": "rock-studio/scripts/export_pnw_rock_family.py over Rock_GN_Proof/export_rock.py"})
        man.write_text(json.dumps(d, indent=2), encoding="utf-8")
        print("@@JSON@@" + json.dumps({"ok": True, "name": a.name, "tris": m["tris"], "final": m["mga_check"]["final"]}))
    except Exception as e:  # noqa: BLE001
        import traceback
        traceback.print_exc()
        print("@@JSON@@" + json.dumps({"ok": False, "name": a.name, "error": str(e)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
