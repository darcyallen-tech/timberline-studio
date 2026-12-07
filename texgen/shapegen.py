"""shapegen: settings-driven foliage silhouette generator (white on black PNG).

Designed for 3D Asset Studio shape guides. One function, generate(params) -> PIL image.
CLI:  python shapegen.py --family fern --seed 4 --count 8 --out fern.png
      python shapegen.py --json preset.json --out my.png
      python shapegen.py --defaults   (prints every family's default settings as JSON)
Only dependency: Pillow.
"""
import argparse, json, math, random
from PIL import Image, ImageDraw, ImageFilter

FAMILIES = {
    # count, height(0-1 of usable), width(0-1 spread), curl(droop/arch), lean, density(leaves), jitter, anchor
    "short_tuft":    dict(count=40, height=0.45, width=0.22, curl=0.4, lean=0.0, density=0.0, jitter=0.45, anchor="bottom", fill=0.88),
    "tall_tuft":     dict(count=30, height=0.86, width=0.20, curl=0.4, lean=0.0, density=0.0, jitter=0.3,  anchor="bottom", fill=0.88),
    "low_bush":      dict(count=7,  height=0.36, width=0.30, curl=0.0, lean=0.0, density=140, jitter=0.5,  anchor="bottom", fill=None),
    "fern":          dict(count=8,  height=0.60, width=0.75, curl=0.35, lean=0.0, density=0.5, jitter=0.1, anchor="bottom", fill=0.88),
    "arching_canes": dict(count=5,  height=0.80, width=0.38, curl=0.85, lean=0.0, density=0.33, jitter=0.35, anchor="bottom", fill=None),  # count = arches (3-5)
    "flat_spray":    dict(count=5,  height=0.24, width=0.75, curl=0.12, lean=-0.25, density=0.55, jitter=0.0, anchor="left", fill=None),
    "upright_stalk": dict(count=4,  height=0.86, width=0.10, curl=0.0, lean=0.0, density=10, jitter=0.3,  anchor="bottom", fill=0.88),  # fill: tallest stalk stretched to 88% of the card (was ~70%, fireweed QA)
}

def _blade(d, S, x0, h, lean, w, bend=0.4):
    tipx, tipy, cx, cy = x0 + lean, S - h, x0 + lean * bend, S - h * 0.6
    prev = None
    for i in range(21):
        t = i / 20
        x = (1-t)**2*x0 + 2*(1-t)*t*cx + t*t*tipx
        y = (1-t)**2*S + 2*(1-t)*t*cy + t*t*tipy
        if prev: d.line([prev, (x, y)], fill=255, width=max(2, int(w*(1-t)+1)))
        prev = (x, y)

def _tuft(d, S, r, p):
    M = S*0.08
    for _ in range(int(p["count"])):
        x0 = S/2 + r.uniform(-S*0.12, S*0.12)
        h = p["height"] * (1 - r.uniform(0, p["jitter"])) * (S - M)
        lean = (r.uniform(-p["width"], p["width"]) + p["lean"]) * S
        _blade(d, S, x0, h, lean, r.uniform(5, 9), p["curl"])

def _bush(d, S, r, p):
    for _ in range(int(p["count"])):
        _blade(d, S, S/2 + r.uniform(-40, 40), S*0.18, r.uniform(-60, 60), 6)
    for _ in range(int(p["density"])):
        a, rr = r.uniform(0, math.pi), r.uniform(0.2, 1)
        x = S/2 + math.cos(a)*S*p["width"]*rr + p["lean"]*S*rr
        y = S*0.78 - math.sin(a)*S*p["height"]*rr
        L = r.uniform(16, 28) * (1 + r.uniform(-p["jitter"], p["jitter"])*0.5)
        if r.random() < .5: d.ellipse([x-L, y-L*0.45, x+L, y+L*0.45], fill=255)
        else: d.ellipse([x-L*0.45, y-L, x+L*0.45, y+L], fill=255)

def _fern(d, S, r, p):
    n = max(1, int(p["count"])); spread = p["width"] * 73
    for k in range(n):
        a = -spread + (2*spread)*k/(n-1) if n > 1 else 0
        ang = math.radians(a + p["lean"]*30 + r.uniform(-1, 1)*40*p["jitter"]); L = S*p["height"]
        pts = []
        for t in range(50):
            f = t/50
            x = S/2 + math.sin(ang)*L*f*(1+0.3*f)
            y = S-2 - math.cos(ang)*L*f + L*p["curl"]*f*f*abs(math.sin(ang))
            pts.append((x, y, f))
        for i in range(len(pts)-1): d.line([pts[i][:2], pts[i+1][:2]], fill=255, width=4)
        step = max(1, int(round(1/max(p["density"], 0.05))))
        nx, ny = math.cos(ang), math.sin(ang)
        for x, y, f in pts[5::step]:
            w = 16*(1-f)+3
            d.line([(x-nx*w, y-ny*w), (x+nx*w, y+ny*w)], fill=255, width=5)

def _canes(d, S, r, p, W=None, base=None):
    """3-5 thick tapering filled arches (dark canes, value 255) springing from a central crown, each tip touching the
    ground off to the side, with a leafy fill (value 190) along the top of each arch. W = canvas width (2:1 canvas)."""
    W = W or S
    form = str(p.get("form") or "cane")  # cane (Himalayan blackberry), trailing (flat low sprawl), arching (tall arches, tips stay up)
    wm, hm = float(p.get("widthM") or 0), float(p.get("heightM") or 0)
    ar = max(0.18, min(1.1, hm / wm)) if wm > 0 and hm > 0 else 0.6  # plant height / width from the species' Lua size
    if form == "trailing": ar = min(ar, 0.22)
    n = max(3, min(5, int(p["count"])))
    cx, base = W / 2, (S - 1 if base is None else base)
    leaf = max(0.0, min(1.0, float(p["density"]) * 2.4))  # leaf band thickness (0-1)
    arches = []
    for k in range(n):
        side = -1 if k % 2 == 0 else 1
        reach = (0.30 + 0.17 * (k // 2) + r.uniform(-0.05, 0.05) * p["jitter"]) * W * min(1.0, p["width"] / 0.38)
        reach = min(reach, W / 2 - 6)
        h = p["height"] * (0.82 + 0.18 * r.random() * (1 - p["jitter"])) * (S - S * 0.06) * (1 - 0.12 * (k // 2))
        if wm > 0 and hm > 0 or form == "trailing":  # height from the Lua aspect: tallest arch = ar x plant width (slider still scales it)
            h = ar * 2 * reach * (p["height"] / 0.8) * (0.9 + 0.1 * r.random())
        end = 0.0 if form != "arching" else 0.32  # arching form: tips hang free, they do not root
        x0 = cx + side * r.uniform(0, W * 0.03)
        pts = []
        for i in range(41):
            t = i / 40
            x = x0 + side * reach * t + p["lean"] * W * t
            if form == "trailing":  # low sprawl: short rise, long flat run along the ground
                y = base - h * (math.sin(math.pi * min(1.0, t * 2.4) ** 0.7) * (1 - t) if t < 0.42 else 0.06 * (1 - t))
            else:
                y = base - h * (end + (1 - end) * math.sin(math.pi * (t * (1 - end * 0.6)) ** 0.6) ** (0.75 + 0.5 * (1 - p["curl"])))  # rises near the crown
            pts.append((x, y, t))
        arches.append(pts)
    for pts in arches:  # leafy fill along the top of each arch (drawn first, canes on top)
        for x, y, t in pts[4:-3]:
            rad = (10 + 22 * leaf) * (1 - 0.6 * abs(t - 0.45)) * (S / 512)
            d.ellipse([x - rad, y - rad * 1.25, x + rad, y + rad * 0.35], fill=190)
    for pts in arches:  # thick tapering cane: filled polygon, wide at the crown, thin at the tip
        top, bot = [], []
        for i, (x, y, t) in enumerate(pts):
            w = (13 * (1 - t) + 3) * (S / 512)
            x2, y2 = pts[min(i + 1, len(pts) - 1)][:2]; x1, y1 = pts[max(i - 1, 0)][:2]
            dx, dy = x2 - x1, y2 - y1; L = math.hypot(dx, dy) or 1
            nx, ny = -dy / L, dx / L
            top.append((x + nx * w, y + ny * w)); bot.append((x - nx * w, y - ny * w))
        d.polygon(top + bot[::-1], fill=255)

def _spray(d, S, r, p):
    depth = min(8, max(1, int(p["count"])))  # count = branch depth, 3^depth lines: cap at 8
    side = 0.75*p["width"]/0.75
    def br(x, y, ang, L, dp):
        if dp == 0: return
        x2, y2 = x + math.cos(ang)*L, y - math.sin(ang)*L
        d.line([(x, y), (x2, y2)], fill=255, width=dp*3+2)
        j = r.uniform(-1, 1)*p["jitter"]*0.3
        for s in (-1, 1): br(x2, y2, ang + s*side - p["curl"] + j, L*p["density"], dp-1)
        br(x2, y2, ang - p["curl"]*1.25 + j, L*0.72, dp-1)
    br(0, S*0.25, p["lean"], S*p["height"], depth)

def _stalk(d, S, r, p):
    M = S*0.08
    for _ in range(int(p["count"])):
        x0 = S/2 + r.uniform(-50, 50)
        h = p["height"]*(1 - r.uniform(0, p["jitter"]*0.8))*(S-M)
        lean = (r.uniform(-0.08, 0.08) + p["lean"])*S
        _blade(d, S, x0, h, lean, 6, 0.4 + p["curl"])
        for t in [i/10 for i in range(5, 11)]:
            rad = 14*(1.1-t)+6
            d.ellipse([x0+lean*t-rad, S-h*t-rad, x0+lean*t+rad, S-h*t+rad], fill=255)
    for _ in range(int(p["density"])):
        _blade(d, S, S/2 + r.uniform(-40, 40), r.uniform(0.15, 0.3)*S, r.uniform(-0.2, 0.2)*S, 8)

DRAW = dict(short_tuft=_tuft, tall_tuft=_tuft, low_bush=_bush, fern=_fern,
            arching_canes=_canes, flat_spray=_spray, upright_stalk=_stalk)

def _fit(im, S, margin, fill, anchor):
    bb = im.getbbox()
    if not bb: return im
    c = im.crop(bb); w, h = c.size; M = int(S*margin)
    if anchor == "left":
        sc = min((S-M)/w, (S-2*M)/h, 1.0)
        c = c.resize((max(1, int(w*sc)), max(1, int(h*sc))))
        out = Image.new("L", (S, S), 0); out.paste(c, (0, min(max(M, bb[1]), S-M-c.size[1]))); return out
    sc = min((S-2*M)/w, (S-M)/h, 1.0); nw, nh = w*sc, h*sc
    if fill:  # stretch height (non-uniform) to reach target fill of the card height
        nh = max(nh, min(S*fill, S-M))
    c = c.resize((max(1, int(nw)), max(1, int(nh))))
    out = Image.new("L", (S, S), 0); out.paste(c, ((S-c.size[0])//2, S-c.size[1])); return out

def _fit_wide(im, margin, out=None):
    """Scale the drawing into the wide canvas (out = (W, H), default im.size), base on the bottom edge, centred, keeping its aspect."""
    W, H = out or im.size; bb = im.getbbox()
    if not bb: return Image.new("L", (W, H), 0)
    c = im.crop(bb); w, h = c.size; M = int(H * margin)
    sc = min((W - 2 * M) / w, (H - M) / h)
    c = c.resize((max(1, int(w * sc)), max(1, int(h * sc))), Image.NEAREST)
    out = Image.new("L", (W, H), 0); out.paste(c, ((W - c.size[0]) // 2, H - c.size[1])); return out

def generate(params):
    """params: dict with 'family' plus any overrides of FAMILIES[family]; also seed, size, margin, smooth."""
    fam = params.get("family", "short_tuft")
    if fam not in FAMILIES: raise ValueError(f"unknown family {fam!r}; choose from {list(FAMILIES)}")
    p = dict(FAMILIES[fam]); p.update({k: v for k, v in params.items() if v is not None})
    S = int(p.get("size", 512)); r = random.Random(p.get("seed", 1))
    if fam == "arching_canes":  # wide 2:1 canvas (768x384 at size 512); the card letterboxes it, nothing is squashed
        H = S * 3 // 4; W = H * 2
        big = Image.new("L", (W, H * 3), 0); _canes(ImageDraw.Draw(big), H, r, p, W, base=H * 3 - 1)  # tall scratch: tall forms are never clipped
        im = Image.new("L", (W, H), 0)
        return _fit_wide(big, p.get("margin", 0.08), (W, H))
    im = Image.new("L", (S, S), 0); DRAW[fam](ImageDraw.Draw(im), S, r, p)
    if fam == "flat_spray" or p.get("smooth"): im = im.filter(ImageFilter.MaxFilter(5))
    return _fit(im, S, p.get("margin", 0.08), p.get("fill"), p.get("anchor", "bottom"))

def coverage(im):
    h = im.histogram(); return sum(h[128:]) / (im.size[0]*im.size[1])

if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--family", choices=list(FAMILIES)); ap.add_argument("--json")
    ap.add_argument("--defaults", action="store_true"); ap.add_argument("--out", default="shape.png")
    for k in ["seed", "size"]: ap.add_argument("--"+k, type=int)
    for k in ["count", "height", "width", "curl", "lean", "density", "jitter", "margin", "fill"]: ap.add_argument("--"+k, type=float)
    ap.add_argument("--anchor", choices=["bottom", "left"])
    a = ap.parse_args()
    if a.defaults: print(json.dumps(FAMILIES, indent=2)); raise SystemExit
    params = json.load(open(a.json)) if a.json else {}
    params.update({k: v for k, v in vars(a).items() if v is not None and k not in ("json", "defaults", "out")})
    im = generate(params); im.save(a.out)
    print(json.dumps({"out": a.out, "coverage": round(coverage(im), 3), "bbox": im.getbbox()}))
