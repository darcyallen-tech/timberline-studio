"""Foliage card GPU check: 5 foliage presets x 5 seeds (incl. 12345), UI prompts parsed from TextureGenPanel.tsx.
Writes only to %TEMP%\\texgen_foliage_check. Reports coverage at the 0.5 cut, colour bleed under transparent texels, halo, VRAM.
Also: Make tileable edge-band detail ratio (band std / interior std) with and without contrast restore."""
import os, re, sys, json, tempfile, time
import numpy as np
from scipy import ndimage as ndi
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import texgen_service as S

OUT = os.environ.get('FOLIAGE_OUT') or os.path.join(tempfile.gettempdir(), 'texgen_foliage_check')
os.makedirs(OUT, exist_ok=True)
src = open(os.path.join(HERE, '..', 'src', 'components', 'TextureGenPanel.tsx'), encoding='utf-8').read()
cam = re.search(r"const cameraFor = \(bg: string\) => `([^`]*)`", src).group(1)
negf = re.search(r"const NEG_F = '([^']*)'", src).group(1)
presets = {}
for m in re.finditer(r"\n  (\w+): \{ label: '([^']*)', subject: '([^']*)', negExtra: '([^']*)', scale: [\d.]+, tint: '(#\w+)', tintAmount: ([\d.]+)[^\n]*?foliage: \{ bg: '(\w+)'([^}]*)\}", src):
    k, label, subj, nx, tint, ta, bg, rest = m.groups()
    ce = re.search(r"cropExempt: '(\w+)'", rest); cv = re.search(r"canvas: '(\w+)'", rest)
    presets[k] = (label, subj, nx, bg, tint, float(ta), ce.group(1) if ce else '', cv.group(1) if cv else '')
assert len(presets) == 5, presets.keys()
ONLY = os.environ.get('FOLIAGE_PRESETS', '')
if ONLY: presets = {k: v for k, v in presets.items() if k in ONLY.split(',')}
SEEDS = [int(x) for x in os.environ.get('FOLIAGE_SEEDS', '1,7,12345,2026,99999,2062074742').split(',')]
# Darcy's GUI seeds per preset (cedar/fir: his 4 conifer seeds)
SIL_SUGGEST = {'fern': 'fern_rosette', 'cedar': 'drooping_spray', 'fir': 'drooping_spray', 'salal': 'low_bush', 'grass': 'tall_tuft'}
REF = os.environ.get('FOLIAGE_REF', '')
def GUIDE(k):
    d = {}
    if os.environ.get('FOLIAGE_SIL'): d.update(silhouette=SIL_SUGGEST[k], **({'cnStrength': float(os.environ['FOLIAGE_CN'])} if os.environ.get('FOLIAGE_CN') else {}), silCut=bool(os.environ.get('FOLIAGE_SILCUT')))  # default: manifest strength
    if REF: d.update(reference=REF, ipaScale=0.6)
    return d
EXTRA = {'fern': [1410163807], 'grass': [892592944, 1427718570], 'salal': [464978703, 13195387],
         'cedar': [1427718570, 2991276077, 1314979605, 981017803], 'fir': [1314979605, 1427718570, 2991276077, 981017803]}
BACKDROPS = (sys.argv[1] if len(sys.argv) > 1 else 'black,magenta').split(',')

def magenta_tint(card):
    """% of edge + under-cut texels with a magenta cast (R and B both > G + 30), on the card and on every 2x2-box mip down to 1x1."""
    def frac(rgb, sel):
        f = rgb.astype(np.float32); m = (np.minimum(f[..., 0], f[..., 2]) - f[..., 1]) > 30
        return float(m[sel].mean() * 100) if sel.any() else 0.0
    v = card[..., 3] >= 128
    ring = (v & ~ndi.binary_erosion(v)) | ((~v) & ndi.binary_dilation(v, iterations=4))
    res = {'edgeUnder': round(frac(card[..., :3], ring), 2), 'mips': []}
    m = card.astype(np.float32)
    while m.shape[0] > 1:
        m = m.reshape(m.shape[0] // 2, 2, m.shape[1] // 2, 2, 4).mean((1, 3))
        res['mips'].append(round(frac(m[..., :3], np.ones(m.shape[:2], bool)), 2))
    res['maxMip'] = max(res['mips']); res['ok'] = res['edgeUnder'] < 0.5 and res['maxMip'] < 0.5
    return res

def bleed(card, bgc):
    rgb = card[..., :3].astype(np.float32); a = card[..., 3]
    v = a >= 128
    if not v.any():
        return None
    # each texel under the cut vs the colour of its nearest visible texel: must be closer to that than to the background
    _, (iy, ix) = ndi.distance_transform_edt(~v, return_indices=True)
    under = (~v) & ndi.binary_dilation(v, iterations=3)
    u = rgb[under]; near = rgb[iy, ix][under]
    d_near = np.linalg.norm(u - near, axis=1); d_bg = np.linalg.norm(u - bgc, axis=1)
    halo = float(((d_bg < d_near) & (d_bg < 40)).mean() * 100)
    # Tester's texgen3 metric: transparent texels within 4 px vs nearest visible; lean = how much closer to the backdrop than the leaf is
    u4 = (~v) & ndi.binary_dilation(v, iterations=4)
    d4 = np.linalg.norm(rgb[u4] - rgb[iy, ix][u4], axis=1)
    lean = float(np.linalg.norm(rgb[iy, ix][u4] - bgc, axis=1).mean() - np.linalg.norm(rgb[u4] - bgc, axis=1).mean())
    return {'dNear': round(float(d_near.mean()), 1), 'dBg': round(float(d_bg.mean()), 1), 'bgHaloPct': round(halo, 2), 'bleed4': round(float(d4.mean()), 1),
            'leanToBg': round(lean, 1), 'ok': bool(halo < 1.0)}

import torch
rows, fails, summary = [], 0, {}
for bd in BACKDROPS:
    backdrop, matte = (bd.split(':') + ['key'])[:2]
    run = f'{backdrop}:{matte}'
    summary[run] = {'pass': 0, 'firstSeedPass': 0, 'retried': 0}
    for k, (label, subj, nx, _bg, tint, ta, ce, cv) in presets.items():
        prompt = f'{subj}, {cam.replace("${bg}", backdrop)}'
        neg = f'{negf}, {nx}' if nx else negf
        for seed in SEEDS + EXTRA.get(k, []):
            torch.cuda.reset_peak_memory_stats(); t_m = time.time()
            # same call as the panel: foliage=True -> service checks the card and retries seed+1 (max 3)
            g = S.cmd_generate({'prompt': prompt, 'negative': neg, 'seed': seed, 'tile': False, 'outDir': OUT, 'name': f'{backdrop}_{k}_{seed}', 'outSize': 1024, 'matte': matte,
                                'foliage': True, 'retries': 6, 'alphaBg': 0.5, 'alphaNoise': 0.5, 'alphaSoft': 0.5,
                                'tint': tint, 'tintAmount': ta, 'backdrop': backdrop, 'cropExempt': ce, 'canvas': cv, **GUIDE(k)})
            r = S.cmd_alpha({'path': g['albedo']['png'], 'outDir': OUT, 'name': f'{backdrop}_{matte}_{k}_{seed}_card', 'matte': matte, 'bg': 0.5, 'noise': 0.5, 'softness': 0.5, 'outSize': 512, 'backdrop': backdrop, 'cropExempt': ce,
                              **({'silCut': True, 'silMask': g['silhouetteCard']['png']} if os.environ.get('FOLIAGE_SILCUT') and g.get('silhouetteCard') else {})})
            c = r['checks']; alpha_ms = r['ms']
            card = S.load_rgba(r['image']['png'])
            bgc = np.array(c['bg'] or [0, 0, 0], np.float32)
            exportSize = list(card.shape[:2])  # exported card must stay 512x512
            cov512 = round(float((card[..., 3] >= 128).mean() * 100), 1)
            b = bleed(card, bgc)
            _, halo512 = S.edge_halo(card[..., :3], card[..., 3])  # Tester's dark-rim metric on the exported 512 card too
            mg = magenta_tint(card)
            if backdrop != 'magenta':
                mg['ok'] = True; mg['note'] = 'reported only: a magenta fringe needs a magenta backdrop (purple salal leaves are real colour)'
            cc = g['cardChecks']
            ok = exportSize == [512, 512] and mg['ok'] and bool(c['ok']) and bool(cc['ok']) and cov512 > 0 and b is not None and b['ok'] and halo512 < 3  # app ok flag is the gate
            fails += not ok
            sm = summary[run]; sm['pass'] += ok; sm['firstSeedPass'] += g['seedTries'][0]['ok']; sm['retried'] += len(g['seedTries']) > 1
            row = {'backdrop': run, 'preset': label, 'seed': seed, 'seedUsed': g['seedUsed'], 'tries': g['seedTries'], 'bg': c['bg'], 'bgPlain': c['bgPlain'],
                   'cropPct': c.get('cropPct'), 'tipsTouch': cc.get('tipsTouch'), 'sil': g.get('silhouetteName'), 'shapeCutPct': cc.get('shapeCutPct'), 'shapeRemovedPct': cc.get('shapeRemovedPct'), 'cardSize': cc.get('cardSize'), 'raw': (g.get('raw') or {}).get('png'), 'silPng': (g.get('silhouette') or {}).get('png'), 'albedoPng': g['albedo']['png'], 'silIoU': cc.get('silIoU'), 'silStray': cc.get('silStrayPct'), 'silHole': cc.get('silHolePct'), 'peakMB': g.get('peakReservedMB'), 'tokens': g.get('promptTokens'), 'canvas': g.get('canvas'), 'cardFail': cc['fail'], 'skinPct': cc.get('skinPct'), 'bgTex': c.get('bgTex'), 'innerHolePct': c.get('innerHolePct'), 'holesOutPct': c.get('holesOutPct'), 'cutAlpha': c.get('cutAlpha'), 'bgRange': c.get('bgRange'), 'bgLum': c.get('bgLum'), 'farRemoved': c.get('farRemoved'), 'colour': g.get('colour'),
                   'coverage': c['coverage'], 'coverage512': cov512, 'exportSize': exportSize, 'exportShapeCut': c.get('shapeCutPct'), 'specks': c['specks'], 'specksRemoved': c['specksRemoved'], 'haloPct': c['haloPct'],
                   'haloPct512': halo512, 'magenta': mg, 'bleed': b, 'appOk': c['ok'], 'fail': c['fail'], 'ok': ok, 'ms': g['ms'], 'matteMs': alpha_ms, 'peakReservedMB': g.get('peakReservedMB'),
                   'tokens': [g['promptTokens'], g['negativeTokens']]}
            rows.append(row)
            print(('PASS ' if ok else 'FAIL ') + json.dumps(row), flush=True)
print('SUMMARY', json.dumps(summary))

# Make tileable band detail (ground preset, seed 12345)
cam_t = re.search(r"const CAMERA = '([^']*)'", src).group(1)
g = S.cmd_generate({'prompt': 'dark forest soil, humus, scattered conifer needles, small twigs, pacific northwest coast, damp dark green and grey, ' + cam_t, 'seed': 12345, 'outDir': OUT, 'name': 'ground_12345'})
rgb = S.load_rgba(g['albedo']['png'])[..., :3]
def band_ratio(img):
    l = img.astype(np.float32).mean(-1); hp = l - ndi.gaussian_filter(l, 4, mode='wrap'); n = l.shape[0]; b = int(0.04 * n)
    edge = np.concatenate([hp[:, :b], hp[:, -b:], hp[:b].T, hp[-b:].T], 1).std()
    inner = hp[n // 4:3 * n // 4, n // 4:3 * n // 4].std()
    return round(float(edge / inner), 3)
res = {}
for flag in (False, True):
    S.RESTORE_CONTRAST = flag
    out = S.make_tileable_inpaint(S.make_tileable_blend(rgb, 0.12), 0.12, 12345, 0.6)
    res['restore' if flag else 'old'] = {'bandDetail': band_ratio(out), 'seam': S.seam_score(out)['ratio']}
print('TILEABLE', json.dumps({'before': band_ratio(rgb), **res}))
print('VRAM peak reserved MB', torch.cuda.max_memory_reserved() // 2**20)
print(f'{len(rows) - fails}/{len(rows)} foliage runs pass the app ok flag' + ('' if not fails else f', {fails} FAILED'))
json.dump(rows, open(os.path.join(OUT, 'foliage_results.json'), 'w'), indent=1)
sys.exit(1 if fails else 0)
