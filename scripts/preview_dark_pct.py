# Timberline 0.1.67 QA helper: Tester's crown-darkness measure on the exporter preview.
#   python scripts/preview_dark_pct.py <pack folder> [more ...]
# % of ALL pixels of preview_34_colour.png with Rec.709 luminance < 0.08 (this reproduces Tester's oak 8.2% -> 10.8%,
# 0.1.64 -> 0.1.65, on garryoak_s199910). Also prints the same threshold over the tree pixels only (background removed).
import sys, os
import numpy as np
from PIL import Image

for d in sys.argv[1:]:
    f = os.path.join(d, "preview_34_colour.png")
    im = np.asarray(Image.open(f).convert("RGBA")).astype(float) / 255
    rgb, a = im[..., :3], im[..., 3]
    L = rgb @ np.array([0.2126, 0.7152, 0.0722])
    obj = (np.abs(rgb - rgb[0, 0]).sum(-1) > 0.03) if a.min() > 0.99 else (a > 0.5)
    print(f"{os.path.basename(os.path.normpath(d))}: all pixels L<0.08 {100 * (L < 0.08).mean():.1f}% | tree pixels L<0.08 {100 * (L[obj] < 0.08).mean():.1f}%")
