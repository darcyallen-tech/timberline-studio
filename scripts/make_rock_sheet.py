"""Compose QA renders into one labelled contact sheet. python make_rock_sheet.py <qa dir> <out.png>"""
import json, sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
qa = Path(sys.argv[1]); out = Path(sys.argv[2])
res = {r["name"]: r for r in json.loads((qa / "qa_results.json").read_text(encoding="utf-8"))}
fams = ["coast", "kootenay", "okanagan"]; cols = ["small_01", "small_02", "mid_01", "mid_02", "big_01", "big_02"]
T = 360; H = 44
try:
    f = ImageFont.truetype(r"C:\Windows\Fonts\arial.ttf", 15); fb = ImageFont.truetype(r"C:\Windows\Fonts\arialbd.ttf", 20)
except OSError:
    f = fb = ImageFont.load_default()
W = 150 + T * len(cols); sheet = Image.new("RGB", (W, 50 + (T + H) * len(fams)), (32, 32, 32))
d = ImageDraw.Draw(sheet)
d.text((10, 12), "PNW rocks 2026-11-12 - LOD0, neutral daylight (sun + sky), Standard view; red post = 1 m", font=fb, fill=(235, 235, 235))
for i, fam in enumerate(fams):
    y = 50 + i * (T + H)
    d.text((10, y + T // 2), fam, font=fb, fill=(235, 235, 235))
    for j, c in enumerate(cols):
        n = f"pnw_rock_{fam}_{c}"; x = 150 + j * T
        p = qa / "renders" / f"{n}.png"
        if p.exists():
            sheet.paste(Image.open(p).convert("RGB").resize((T, T)), (x, y))
        r = res.get(n, {}); l = r.get("lods", {})
        dims = l.get("lod0", {}).get("dims", [0, 0, 0])
        tr = "/".join(str(l.get(f"lod{k}", {}).get("tris", "?")) for k in range(3))
        d.text((x + 4, y + T + 2), n.replace("pnw_rock_", ""), font=f, fill=(235, 235, 235))
        d.text((x + 4, y + T + 21), f"{dims[0]:.1f}x{dims[1]:.1f}x{dims[2]:.1f} m  tris {tr}", font=f, fill=(190, 190, 190))
sheet.save(out)
print(out, sheet.size)
