"""Model-name collision check for PNW / TF3 exports.

Fails (exit 1) if any candidate model name already exists as a model folder,
.mdl, mesh, material, texture or FBX pack anywhere under the scanned roots
(PNW mod tree, TF3 staging_area / mods / workshop folders, previous Rock
Projects exports), or if a candidate appears twice in the candidate list.

Matching is case-insensitive on a normalised "model token":
  * directory names, and
  * file stems with TF3/export suffixes removed (_lod0.., _alb/_nrm/_mga/_albo/..,
    .msh.blob, .mdl, .mtl, .fbx, .dds, .tga, .png ...), also inside .zip files.
Near misses (existing token starts with "<candidate>_" or "<candidate>#") are
reported as warnings, not failures.

Usage (Windows):
  python check_name_collisions.py --names pnw_rock_coast_small_01 pnw_rock_coast_mid_01
  python check_name_collisions.py --names-file names.txt --exclude "C:\\...\\_rocks_20261112" \
      --report-json report.json --report-md report.md
  python check_name_collisions.py --from-exports "C:\\...\\_rocks_20261112\\exports" ...

Read-only: it never writes anywhere except the report paths you pass.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import zipfile
from pathlib import Path

HOME = Path(os.environ.get("USERPROFILE", str(Path.home())))
DEFAULT_ROOTS = [
    HOME / "Rock Projects",
    HOME / "AppData" / "Roaming" / "Transport Fever 3",
]
extra = os.environ.get("TIMBERLINE_TF3_MODS", "").strip()
if extra:
    DEFAULT_ROOTS.append(Path(extra))
STEAM_APPID = "3493540"
SKIP_DIRS = {"node_modules", ".git", "__pycache__", "texture_cache", ".vscode"}
EXT_CHAIN = (".msh.blob", ".msh", ".mdl", ".mtl", ".fbx", ".dds", ".tga", ".png", ".jpg",
             ".json", ".lua", ".blend", ".obj", ".glb", ".gltf", ".ani", ".txt", ".csv")
SUFFIX_RE = re.compile(
    r"(_lod\d+|_alb|_albo|_nrm|_mga|_cdr|_uv1_ao|_impostor(_alb|_nrm|_mga)?|_bark|_wood|_leaves)+$")


def steam_roots() -> list[Path]:
    """TF3 staging_area / workshop / install mods folders from every Steam library."""
    out: list[Path] = []
    steam = Path(r"C:\Program Files (x86)\Steam")
    libs = {steam}
    vdf = steam / "steamapps" / "libraryfolders.vdf"
    if vdf.exists():
        for m in re.finditer(r'"path"\s+"([^"]+)"', vdf.read_text(encoding="utf-8", errors="ignore")):
            libs.add(Path(m.group(1).replace("\\\\", "\\")))
    ud = steam / "userdata"
    if ud.exists():
        for u in ud.iterdir():
            p = u / STEAM_APPID / "local"
            if p.exists():
                out.append(p)  # contains staging_area and any local mods
    for lib in libs:
        for p in (lib / "steamapps" / "workshop" / "content" / STEAM_APPID,
                  lib / "steamapps" / "common" / "Transport Fever 3" / "mods"):
            if p.exists():
                out.append(p)
    return out


def norm_token(name: str) -> str:
    n = name.lower()
    for ext in EXT_CHAIN:
        if n.endswith(ext):
            n = n[: -len(ext)]
            break
    n = n.split("#", 1)[0]
    n = SUFFIX_RE.sub("", n)
    return n


def scan(roots: list[Path], excludes: list[Path]) -> tuple[dict[str, list[str]], dict]:
    index: dict[str, list[str]] = {}
    stats = {"dirs": 0, "files": 0, "zips": 0, "zip_entries": 0, "roots": []}
    ex = [str(e.resolve()).lower() for e in excludes]

    def add(tok: str, where: str):
        if tok:
            lst = index.setdefault(tok, [])
            if len(lst) < 5:
                lst.append(where)

    for root in roots:
        if not root.exists():
            stats["roots"].append({"root": str(root), "exists": False})
            continue
        stats["roots"].append({"root": str(root), "exists": True})
        for dp, dns, fns in os.walk(root):
            low = dp.lower()
            if any(low == e or low.startswith(e + os.sep) for e in ex):
                dns[:] = []
                continue
            dns[:] = [d for d in dns if d not in SKIP_DIRS]
            for d in dns:
                stats["dirs"] += 1
                add(norm_token(d), os.path.join(dp, d))
                # TF3 bulk-import folder names like vehicle-bus-my_bus / a+b
                for part in re.split(r"[-+]", d):
                    if part != d:
                        add(norm_token(part), os.path.join(dp, d))
            for f in fns:
                stats["files"] += 1
                full = os.path.join(dp, f)
                add(norm_token(f), full)
                if f.lower().endswith(".zip"):
                    try:
                        with zipfile.ZipFile(full) as z:
                            stats["zips"] += 1
                            for zi in z.namelist():
                                stats["zip_entries"] += 1
                                for seg in zi.strip("/").split("/"):
                                    add(norm_token(seg), f"{full}::{zi}")
                    except (zipfile.BadZipFile, OSError):
                        pass
    return index, stats


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--names", nargs="*", default=[])
    ap.add_argument("--names-file")
    ap.add_argument("--from-exports", help="folder whose sub-folders are the candidate model names")
    ap.add_argument("--root", action="append", default=[], help="extra root to scan (repeatable)")
    ap.add_argument("--no-default-roots", action="store_true")
    ap.add_argument("--exclude", action="append", default=[], help="folder to skip (e.g. the new export itself)")
    ap.add_argument("--report-json")
    ap.add_argument("--report-md")
    a = ap.parse_args(argv)

    names = list(a.names)
    if a.names_file:
        names += [l.strip() for l in Path(a.names_file).read_text(encoding="utf-8").splitlines() if l.strip()]
    if a.from_exports:
        names += sorted(p.name for p in Path(a.from_exports).iterdir() if p.is_dir())
    if not names:
        ap.error("no candidate names")

    roots = [] if a.no_default_roots else DEFAULT_ROOTS + steam_roots()
    roots += [Path(r) for r in a.root]
    t0 = time.time()
    index, stats = scan(roots, [Path(e) for e in a.exclude])

    problems, warnings, seen = [], [], {}
    for n in names:
        tok = n.lower()
        bad = []
        if not re.fullmatch(r"[a-z0-9_]+", n):
            bad.append("name must be lowercase a-z, 0-9, underscore")
        if SUFFIX_RE.search(tok) or "#" in n or "|" in n or "%" in n:
            bad.append("name ends in a reserved suffix (_lodN/_alb/_nrm/_mga/...) or has # | %")
        if tok in seen:
            bad.append("duplicate in candidate list")
        seen[tok] = True
        hits = index.get(tok, [])
        if hits:
            bad.append(f"exists already ({len(hits)}+ hits)")
        near = [t for t in index if t.startswith(tok + "_")][:5]
        if near:
            warnings.append({"name": n, "near": near})
        if bad:
            problems.append({"name": n, "reasons": bad, "hits": hits})

    result = {
        "ok": not problems,
        "checked": names,
        "clashes": problems,
        "warnings": warnings,
        "tokens_indexed": len(index),
        "scan": stats,
        "elapsed_s": round(time.time() - t0, 2),
        "time": time.strftime("%Y-%m-%d %H:%M:%S %z"),
    }
    if a.report_json:
        Path(a.report_json).write_text(json.dumps(result, indent=2), encoding="utf-8")
    if a.report_md:
        lines = [f"# Name-collision check ({result['time']})", "",
                 f"Result: **{'PASS' if result['ok'] else 'FAIL'}** - {len(names)} names checked against "
                 f"{len(index)} existing model tokens ({stats['dirs']} folders, {stats['files']} files, "
                 f"{stats['zip_entries']} zip entries).", "", "## Roots scanned"]
        lines += [f"- `{r['root']}`" + ("" if r["exists"] else " (missing)") for r in stats["roots"]]
        if a.exclude:
            lines += ["", "Excluded: " + ", ".join(f"`{e}`" for e in a.exclude)]
        lines += ["", "## Names", "| name | result |", "|---|---|"]
        bad = {p["name"]: p for p in problems}
        for n in names:
            lines.append(f"| {n} | {'CLASH: ' + '; '.join(bad[n]['reasons']) if n in bad else 'ok'} |")
        for p in problems:
            lines += ["", f"### {p['name']}"] + [f"- `{h}`" for h in p["hits"]]
        if warnings:
            lines += ["", "## Near misses (warning only)"]
            lines += [f"- {w['name']}: {', '.join(w['near'])}" for w in warnings]
        Path(a.report_md).write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps({k: result[k] for k in ("ok", "clashes", "warnings", "tokens_indexed", "elapsed_s")}, indent=1))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
