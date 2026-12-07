"""SD1.5 baseline for the Klein surface test: same rock/bark/ground subjects through the app service (tile=True, 512 -> outSize 1024),
seam before/after Make tileable (blend) + lighting gradient; plus the known-good SD1.5 pnw_alpine_fellfield ground export (albedo.dds, read-only)."""
import os, sys, json, tempfile, re
import numpy as np
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__)); TG = os.path.dirname(HERE); sys.path.insert(0, TG); sys.path.insert(0, HERE)
import texgen_service as S
OUT = os.path.join(os.environ.get('KLEIN_OUT') or os.path.join(tempfile.gettempdir(), 'texgen_klein'), 'sd15_surfaces'); os.makedirs(OUT, exist_ok=True)
src = open(os.path.join(TG, '..', 'src', 'components', 'TextureGenPanel.tsx'), encoding='utf-8').read()
cam_t = re.search(r"const CAMERA = '([^']*)'", src).group(1)
def quad_grad(rgb):
    l = rgb[..., :3].astype(np.float32).mean(-1); h, w = l.shape
    q = [l[:h // 2, :w // 2].mean(), l[:h // 2, w // 2:].mean(), l[h // 2:, :w // 2].mean(), l[h // 2:, w // 2:].mean()]
    return {'quadMeans': [round(float(x), 1) for x in q], 'maxQuadDiff': round(float(max(q) - min(q)), 1), 'maxQuadDiffPct': round(float((max(q) - min(q)) / max(1e-3, l.mean()) * 100), 1)}
def tileable(rgb):
    out = S.make_tileable_blend(rgb, 0.12); out = S.flatten_lowfreq(out, 0.5); return S.relax_seam(out)
SURF = {'rock': 'grey granite rock surface, speckled feldspar, fine cracks, lichen patches',
        'bark': 'douglas fir bark, deep vertical furrows, thick corky ridges, reddish brown',
        'ground': 'alpine fellfield ground, coarse grey gravel and small angular stones, sparse low cushion plants, patches of lichen'}
rows = []
for k, subj in SURF.items():
    for seed in (1, 12345):
        g = S.cmd_generate({'prompt': f'{subj}, {cam_t}', 'seed': seed, 'outDir': OUT, 'name': f'{k}_{seed}', 'outSize': 1024})
        rgb = S.load_rgba(g['albedo']['png'])[..., :3]; tl = tileable(rgb)
        S.save(tl, OUT, f'{k}_{seed}_tileable')
        a = S.seam_score(tl)
        r = {'surface': k, 'seed': seed, 'gen': '512 -> 1024 (service, circular padding)', 'sec': round(g['ms'] / 1000, 2), 'peakReservedMB': g.get('peakReservedMB'),
             'seamBefore': S.seam_score(rgb), 'seamAfter': a, 'gradRaw': quad_grad(rgb), 'gradTileable': quad_grad(tl), 'ok': a['ok'], 'png': g['albedo']['png']}
        rows.append(r); print('ROW ' + json.dumps(r), flush=True)
dds = os.environ.get('FELLFIELD_DDS', '').strip()
try:
    if not dds:
        raise FileNotFoundError('Set FELLFIELD_DDS to compare a known-good albedo. No default path is assumed.')
    rgb = np.asarray(Image.open(dds).convert('RGB')); S.save(rgb, OUT, 'fellfield_export_albedo')
    r = {'surface': 'fellfield_export (known-good SD1.5)', 'size': list(rgb.shape[:2]), 'seam': S.seam_score(rgb), 'grad': quad_grad(rgb), 'src': dds}
except Exception as e:
    r = {'surface': 'fellfield_export', 'error': repr(e), 'src': dds}
rows.append(r); print('ROW ' + json.dumps(r), flush=True)
json.dump(rows, open(os.path.join(OUT, 'results.json'), 'w'), indent=1)
