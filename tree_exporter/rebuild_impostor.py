"""rebuild_impostor.py v1 (Timberline, Nov 11 2026)
Impostor-only refresh of an existing tree export: LOD0/LOD1 FBX and their textures are copied byte-for-byte;
the LOD2 far-view (impostor TGAs + lod2.fbx) is re-rendered from the exported LOD0 with export_tree.build_impostor
(v2.8.8: crown gap fill above the crown base, brightness matched to the leaf albedo, horizontal top card).
CLI: blender -b -P rebuild_impostor.py -- --src <pack dir> --dst <new pack dir>
"""
import sys, json, shutil, argparse, math, hashlib, traceback
from pathlib import Path
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import bpy
import numpy as np
import export_tree as ET

REBUILD_VERSION = "rebuild_impostor v1"
MARK = "@@JSON@@"


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest().upper()


def fill_at(arr_alpha, px):
    """coverage (%) of a silhouette after box-downsampling to px wide (far-view read), threshold 0.5"""
    h, w = arr_alpha.shape
    f = max(1, w // px)
    a = arr_alpha[:h // f * f, :w // f * f].reshape(h // f, f, w // f, f).mean((1, 3))
    return round(float((a >= 0.5).mean() * 100), 2)


def main(src, dst):
    src, dst = Path(src), Path(dst)
    man = json.loads((src / "manifest.json").read_text(encoding="utf-8"))
    params = json.loads((src / "params.json").read_text(encoding="utf-8"))
    pid = man["name"]
    if dst.exists():
        raise RuntimeError(f"destination exists: {dst}")
    dst.mkdir(parents=True)
    replaced = {f"{pid}_impostor_alb.tga", f"{pid}_impostor_mga.tga", f"{pid}_impostor_nrm.tga", f"{pid}_lod2.fbx",
                "manifest.json", "preview_lod2_front_silhouette.png"}
    kept = {}
    for f in src.iterdir():
        if f.is_file() and f.name not in replaced:
            shutil.copy2(f, dst / f.name); kept[f.name] = sha(f)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=str(src / f"{pid}_lod0.fbx"), axis_forward="-Z", axis_up="Y")
    obs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if len(obs) != 1:
        raise RuntimeError(f"expected 1 mesh in lod0.fbx, got {len(obs)}")
    lod0 = obs[0]
    bpy.context.view_layer.objects.active = lod0
    lod0.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    b0min, b0max = ET.bounds(lod0)
    want_min, want_max = np.array(man["bounds"]["min"]), np.array(man["bounds"]["max"])
    berr = float(max(np.abs(b0min - want_min).max(), np.abs(b0max - want_max).max()))
    if berr > 0.02:
        raise RuntimeError(f"imported LOD0 bounds differ from manifest by {berr:.4f} m (axis/scale mismatch)")
    # materials: rebuild exactly like the exporter (make_mat) from the exported TGAs, in manifest slot order
    names = man["materials"]["lod0"]
    if len(lod0.material_slots) != len(names):
        raise RuntimeError(f"slot count {len(lod0.material_slots)} != manifest {len(names)}")
    for i, mn in enumerate(names):
        tag = mn.split("|")[0][len(pid) + 1:]
        paths = {k: src / f"{pid}_{tag}_{k}.tga" for k in ("alb", "mga", "nrm")}
        for k, v in paths.items():
            if not v.exists():
                raise RuntimeError(f"missing texture {v.name}")
        lod0.material_slots[i].material = ET.make_mat(mn + "_r", paths, alpha=("leaf" in tag))
    leaf_tag = [n.split("|")[0][len(pid) + 1:] for n in names if "leaf" in n]
    leaf_alb = src / f"{pid}_{leaf_tag[0]}_alb.tga"

    cam = ET.setup_render(int(params.get("render_samples", 12)))
    p = dict(params)
    p["texture_res"] = int(p.get("texture_res", 1024))
    p["crown_base"] = float(man["crown_base_frac"])
    H = float(man["height_m"])
    live_top = float((man.get("snag_top") or {}).get("live_crown_top_m") or H)
    sink = float(man["sink_m"])
    zc_full = (b0min[2] + b0max[2]) / 2
    _cxy = ((float(b0min[0]) + float(b0max[0])) / 2, (float(b0min[1]) + float(b0max[1])) / 2)
    span_xy = float(max(b0max[0] - b0min[0], b0max[1] - b0min[1]))
    warnings = []
    ib = ET.build_impostor(cam, p, H, live_top, b0min, b0max, sink, dst, pid, leaf_alb, warnings, zc_full, _cxy, span_xy)
    lod2 = ib["lod2"]
    res, wv, wq, scale, cam_bot = ib["res"], ib["wv"], ib["wq"], ib["scale"], ib["cam_bot"]

    # orientation check (same as exporter)
    me = lod0.data; me.calc_loop_triangles()
    V = np.array([v.co[:] for v in me.vertices]); T = np.array([t.vertices[:] for t in me.loop_triangles])
    ptris = []
    for k, az in enumerate((0, 60, 120)):
        aa = math.radians(az)
        xx = (V[:, 0] - _cxy[0]) * math.cos(aa) + (V[:, 1] - _cxy[1]) * math.sin(aa)
        ptris.append(np.stack([(k * wv + (xx / wq + 0.5) * wv) / res, (V[:, 2] - cam_bot) / scale], 1)[T])
    if ib["imp_top"]:
        tsq = ib["top_sq"]
        ptris.append(np.stack([(3 * wv + ((V[:, 0] - _cxy[0]) / tsq + 0.5) * wv) / res,
                               1.0 - wv / res + ((V[:, 1] - _cxy[1]) / tsq + 0.5) * wv / res], 1)[T])
    imp_mask = ET.raster_uv(np.concatenate(ptris))
    vflip = ET.orientation_checks(ib["imp_paths"], imp_mask, True, "impostor")

    # silhouettes: LOD0 vs new LOD2, front and side, full res and far-view read (64 px wide)
    pr = int(p.get("preview_res", 512))
    pscale = max(float(b0max[2] - b0min[2]), span_xy) * 1.05
    sil = {}
    for nm, az in (("front", 0), ("side", 90)):
        lod2.hide_render = True; lod0.hide_render = False
        a0 = ET.render_view(cam, dst / "_s0.png", pr, pr, az, zc_full, ortho_scale=pscale)[..., 3]
        lod0.hide_render = True; lod2.hide_render = False
        a2 = ET.render_view(cam, dst / "_s2.png", pr, pr, az, zc_full, ortho_scale=pscale)[..., 3]
        if nm == "front":
            ET.save_png(dst / "preview_lod2_front_silhouette.png",
                        np.dstack([np.where(a2[..., None] > 0.5, 0.0, 1.0) * np.ones((1, 1, 3)), np.ones(a2.shape)]))
        sil[nm] = {"lod0_pct": round(float((a0 > 0.5).mean() * 100), 2), "lod2_pct": round(float((a2 > 0.5).mean() * 100), 2),
                   "lod0_far64_pct": fill_at(a0, 64), "lod2_far64_pct": fill_at(a2, 64)}
        sil[nm]["far64_ratio"] = round(sil[nm]["lod2_far64_pct"] / max(1e-6, sil[nm]["lod0_far64_pct"]), 3)
    lod0.hide_render = False
    # overhead: LOD0 vs LOD2 straight down
    for nm, ob in (("lod0", lod0), ("lod2", lod2)):
        lod0.hide_render = ob is not lod0; lod2.hide_render = ob is not lod2
        at = ET.render_view(cam, dst / "_st.png", 256, 256, 0, float(b0max[2]), ortho_scale=span_xy * 1.04, cxy=_cxy, top_down=True)[..., 3]
        sil.setdefault("top", {})[nm + "_pct"] = round(float((at > 0.5).mean() * 100), 2)
    for f in ("_s0.png", "_s2.png", "_st.png"):
        (dst / f).unlink(missing_ok=True)

    # export LOD2 with the exporter's FBX settings and element name
    lod0.name = ET.ELEMENT + "_src"
    lod2.name = ET.ELEMENT; lod2.data.name = ET.ELEMENT
    ET.export_fbx(lod2, dst / f"{pid}_lod2.fbx")
    l2_tris, l2_verts, l2_bytes = ET.mesh_stats(lod2)
    lod2_ok = l2_bytes < ET.LOD2_MAX_BYTES and (dst / f"{pid}_lod2.fbx").stat().st_size < ET.LOD2_MAX_BYTES
    a2b = ET.bounds(lod2)
    imp_ok = all(v.get("status") in ("pass", "n/a", "warn") for v in vflip.values())
    ok = bool(man.get("ok", True) and imp_ok and lod2_ok)

    man2 = dict(man)
    man2["ok"] = ok
    man2["impostor_rebuild"] = {"tool": REBUILD_VERSION, "exporter_lib": ET.VERSION, "src_pack": str(src),
                                "stats": ib["imp_stats"], "silhouettes": sil, "vflip": vflip,
                                "lod2": {"tris": l2_tris, "mesh_bytes_est": l2_bytes, "under_256kb": bool(lod2_ok),
                                         "z_min": round(float(a2b[0][2]), 4), "z_max": round(float(a2b[1][2]), 4)},
                                "lod0_bounds_err_m": round(berr, 5), "kept_files_sha256": kept, "warnings": warnings}
    man2.setdefault("textures", {})["impostor_v288"] = ib["imp_stats"]
    man2["lods"]["lod2"].update(tris=l2_tris, mesh_bytes_est=l2_bytes, fbx_bytes=(dst / f"{pid}_lod2.fbx").stat().st_size)
    man2["pack_dir"] = str(dst)
    (dst / "manifest.json").write_text(json.dumps(man2, indent=2, default=str), encoding="utf-8")
    return {"ok": ok, "name": pid, "dst": str(dst), "stats": ib["imp_stats"], "silhouettes": sil,
            "vflip": {k: v.get("status") for k, v in vflip.items()}, "lod2_tris": l2_tris, "warnings": warnings}


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(); ap.add_argument("--src", required=True); ap.add_argument("--dst", required=True)
    a = ap.parse_args(argv)
    try:
        r = main(a.src, a.dst)
    except Exception as e:
        r = {"ok": False, "error": str(e), "trace": traceback.format_exc()}
    print(MARK + json.dumps(r, separators=(",", ":"), default=str), flush=True)
