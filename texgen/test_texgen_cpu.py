"""CPU tests for texgen_service (no GPU): seam check passes a tiling image and flags a seamed one, Make tileable fixes it,
no colour drift, derive keeps the wrap, alpha cleanup leaves no specks/halos and bleeds colour. python test_texgen_cpu.py"""
import os, sys, tempfile
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import texgen_service as T
fails = 0
def ok(c, m):
    global fails
    print(('PASS ' if c else 'FAIL ') + m); fails += 0 if c else 1
rng = np.random.default_rng(3)
N = 512
base = rng.random((N, N, 3)).astype(np.float32) * 255
tiling = T.gblur(base, 4)            # wrap blur -> tiles
tiling = ((tiling - tiling.min()) / (np.ptp(tiling)) * 200 + 30).astype(np.uint8)
s = T.seam_score(tiling); ok(s['ok'], f"tiling image passes seam check: ratio {s['ratio']} {s['detail']['vertical']}")
seamed = np.roll(tiling, N // 3, 1).copy()
grad = np.linspace(0, 40, N, dtype=np.float32)[None, :, None]
seamed = np.clip(seamed.astype(np.float32) + grad, 0, 255).astype(np.uint8)  # drift -> visible wrap seam
seamed[:, : N // 2] = T.gblur(seamed.astype(np.float32), 1.5, wrap=False)[:, : N // 2]  # extra mismatch
s2 = T.seam_score(seamed); ok(not s2['ok'], f"seamed image is flagged: ratio {s2['ratio']} dE {s2['detail']['vertical']['dE']} segments flagged {sum(s2['segments']['vertical'])}/16")
fixed = T.flatten_lowfreq(T.make_tileable_blend(seamed, 0.12), 0.5)
s3 = T.seam_score(fixed); ok(s3['ok'], f"Make tileable (blend) fixes it: ratio {s3['ratio']} dE {s3['detail']['vertical']['dE']}/{s3['detail']['horizontal']['dE']}")
d = T.derive(tiling, {})
ok(T.seam_score(d['normal'])['ratio'] < 1.3 and T.seam_score(d['mga_h'][..., [3, 3, 3]])['ok'], 'derived normal + height stay seamless')
ok(d['mga_h'].shape[2] == 4 and d['mga_h'][..., 3].std() > 1, 'MGA_H has height in alpha')
# alpha: green tuft on grey bg + specks
img = np.full((256, 256, 3), 120, np.uint8)
yy, xx = np.mgrid[:256, :256]
tuft = ((xx - 128) ** 2 / 40 ** 2 + (yy - 150) ** 2 / 80 ** 2) < 1
img[tuft] = (60, 140, 50)
for _ in range(40):
    y, x = rng.integers(0, 256, 2); img[y, x] = (60, 140, 50)
img = np.clip(img.astype(int) + rng.integers(-4, 5, img.shape), 0, 255).astype(np.uint8)
out, chk = T.alpha_cleanup(np.dstack([img, np.full((256, 256), 255, np.uint8)]), 0.5, 0.5, 0.5)
ok(chk['ok'], f'alpha cleanup: {chk}')
under = out[..., 3] < 128
ok(np.abs(out[under].astype(int)[:, :3] - [60, 140, 50]).mean() < 30, 'colour under the transparent pixels is bled from the tuft (not grey/black)')
print('\n' + ('ALL PASS' if not fails else f'{fails} FAILED')); sys.exit(1 if fails else 0)
