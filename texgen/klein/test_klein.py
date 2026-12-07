"""FLUX.2 [klein] 4B standalone texgen test (NOT wired into the app).
Uses the existing texgen .venv (diffusers 0.42.1 already has Flux2KleinPipeline) and the service's own checks
(fit_card, _card_check = alpha cleanup + tip-crop + plain-background + skin, cmd_alpha export, seam_score, make_tileable_blend).
Weights: texgen\\models\\flux2-klein-4b (diffusers layout).  Outputs: %TEMP%\\texgen_klein\\<part>\\ (or KLEIN_OUT).

  python klein\\test_klein.py compare   # the 43-card seeded comparison vs SD1.5 run17b/run15 (5 panel presets, same seeds, black, retry seed+1 x6)
  python klein\\test_klein.py presets   # 10 presets x 2 seeds, with and without the reference photo
  python klein\\test_klein.py surfaces  # rock, bark (+ref) and ground at 1024: seam before/after Make tileable, lighting gradient
Runs through texgen_service generate {model: 'flux2-klein-4b'} (the app path). Klein prompt overrides come from the panel (preset klein: {subject, tint}).
Env: KLEIN_VARIANT (best default|panel|v2|guide|team), KLEIN_ONLY (preset keys), KLEIN_SIZES (surfaces), KLEIN_STEPS (4), KLEIN_SEEDS, KLEIN_RETRIES (6), KLEIN_OFFLOAD (model|seq|none, default model)."""
import os, re, sys, json, time, tempfile
import numpy as np
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__)); TG = os.path.dirname(HERE)
sys.path.insert(0, TG)
import texgen_service as S

PART = sys.argv[1] if len(sys.argv) > 1 else 'compare'
OUT = os.path.join(os.environ.get('KLEIN_OUT') or os.path.join(tempfile.gettempdir(), 'texgen_klein'), PART)
os.makedirs(OUT, exist_ok=True)
MODEL = os.path.join(TG, 'models', 'flux2-klein-4b')
REFS = os.path.join(HERE, 'refs')
STEPS = int(os.environ.get('KLEIN_STEPS', 4))

# ---- prompts: the 5 foliage presets exactly as the panel builds them (Klein has no negative prompt; negExtra is dropped)
src = open(os.path.join(TG, '..', 'src', 'components', 'TextureGenPanel.tsx'), encoding='utf-8').read()
cam = re.search(r"const cameraFor = \(bg: string\) => `([^`]*)`", src).group(1).replace('${bg}', 'black')
cam_t = re.search(r"const CAMERA = '([^']*)'", src).group(1)
P = {}
for m in re.finditer(r"\n  (\w+): \{ label: '([^']*)', subject: '([^']*)', negExtra: '([^']*)', scale: [\d.]+, tint: '(#\w+)', tintAmount: ([\d.]+)[^\n]*?foliage: \{ bg: '(\w+)'([^}]*)\}", src):
    k, label, subj, nx, tint, ta, bg, rest = m.groups()
    P[k] = dict(label=label, subject=subj, tint=tint, ta=float(ta))
    ko = re.search(r"klein: \{ subject: '([^']*)'(?:, tint: '(#\w+)')?(, full: true)?", m.group(0) + rest)
    if ko:
        P[k]['subject'] = ko.group(1); P[k]['tint'] = ko.group(2) or tint; P[k]['full'] = bool(ko.group(3))
assert len(P) == 5, P.keys()
# exemptions per the brief: bottom edge for planted shapes, one side for the cedar/fir sprays
EX = {'fern': 'bottom', 'grass': 'bottom', 'salal': 'bottom', 'cedar': 'one', 'fir': 'one'}
# 5 extra presets (NOT in the panel: the panel only has the 5 above). Written in the same subject style.
X = {'balsamroot': ('Arrowleaf balsamroot', 'arrowleaf balsamroot clump, large silvery-green arrow-shaped leaves, bright yellow sunflower-like flower heads on upright stalks, whole plant in frame', '#6b7a45', 0.15),
     'fireweed': ('Fireweed', 'dense clump of fireweed, five leafy upright stalks side by side, many narrow willow-like green leaves, magenta-pink flower spikes at the tops, bushy full plant, whole clump in frame', '#4a6a35', 0.1),
     'lowbush': ('Low bush', 'low mounded evergreen shrub, small dense oval leaves, rounded dome shape, dark green, whole shrub in frame', '#3a5a2a', 0.2),
     'thimbleberry': ('Thimbleberry canes', 'thimbleberry shrub, arching canes, large soft maple-shaped leaves, bright green, whole plant in frame', '#4a6a30', 0.15),
     'oregongrape': ('Oregon grape', 'low oregon grape plant, glossy holly-like pinnate leaves with spiny edges, dark green with some red tints, whole plant in frame', '#2f4a26', 0.2)}
for k, (label, subj, tint, ta) in X.items():
    P[k] = dict(label=label, subject=subj, tint=tint, ta=ta); EX[k] = 'bottom'
P['oregongrape']['skinMax'] = 12.0  # red leaf tints are real, not a hand (species-aware skin limit)

# ---- prompt variants (KLEIN_VARIANT): v2 = klein2 wording (subject + camera tags), guide = Prompty's FLUX.2 Klein guide (full prose),
# team = team spray / thicket wording (cedar, fir, lowbush; others fall back to guide). panel = whatever the panel preset says (default).
GUIDE = {'grass': 'A tight clump of wild meadow grass, dozens of thin upright blades with a few curling tips and seed heads, fresh green with pale yellow-green tips, living. A single isolated grass clump centred on a plain solid black background, base touching the bottom edge, growing straight up, every tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'fern': 'A western sword fern, a full rosette of long arching fronds with many paired, finely toothed leaflets, deep glossy green with darker midribs, living and lush. A single isolated fern centred on a plain solid black background, base touching the bottom edge, fronds arching up and outward, every frond tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'salal': 'A salal shrub branch, thick leathery oval leaves with pointed tips arranged alternately along reddish-green stems, deep glossy dark green, living. A single isolated salal plant centred on a plain solid black background, base touching the bottom edge, growing upright and bushy, every leaf fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'cedar': 'A western redcedar branch spray, flat lacy fronds of tiny overlapping scale-like leaves, rich fresh green with a slight yellow-green sheen, green stems, living tree. A single isolated spray on a plain solid black background, the cut stem entering from the left edge and the spray fanning out to the right and drooping slightly, every tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'fir': 'A living Douglas fir branch tip, dense flat rows of short needles, deep forest green with a slight blue cast, brighter fresh green new growth at the tips, slim green-brown twig hidden under the needles, healthy living tree. A single isolated branch on a plain solid black background, the cut stem entering from the left edge and the branch fanning out to the right, every needle tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'balsamroot': 'An arrowleaf balsamroot plant, a clump of large silvery-green arrow-shaped leaves with several tall stems topped by bright golden-yellow daisy-like flowers, living. A single isolated plant centred on a plain solid black background, base touching the bottom edge, growing upright, every flower and leaf fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'fireweed': 'A lush, full clump of fireweed, five to seven tall stems crowded together, each densely covered in narrow green willow-like leaves and topped by a long, full spike of many vivid magenta-pink flowers, living and vigorous. A single isolated clump centred on a plain solid black background, base touching the bottom edge, growing straight up, the tallest flower tips fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'lowbush': 'A low rounded native shrub, dense mass of small oval green leaves on many fine branching brown stems, varied mid and dark greens, living and full. A single isolated shrub centred on a plain solid black background, base touching the bottom edge, wider than tall, every leaf fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'thimbleberry': 'A thimbleberry plant, several upright stems with very large soft maple-like five-lobed leaves, fresh bright green, a few small white flowers and red berries, living. A single isolated plant centred on a plain solid black background, base touching the bottom edge, growing upright, every leaf fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'oregongrape': 'A tall Oregon grape plant, glossy holly-like leaves with spiny edges along upright stems, deep green with some red and bronze tints on older leaves, a cluster of dusty blue berries, living. A single isolated plant centred on a plain solid black background, base touching the bottom edge, growing upright, every leaf fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.'}
TEAM = {'cedar': 'Western red cedar, a flat branching spray, one main stem with alternating side branchlets, asymmetric, drooping tips, scale-like fronds, deep green, living tree. A single isolated spray on a plain solid black background, the cut stem entering from the left edge, every tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'fir': 'A living Douglas fir branch tip, a flat branching spray, one main stem with alternating side branchlets, asymmetric, drooping tips, dense short needles, deep forest green with a slight blue cast, slim green-brown twig hidden under the needles. A single isolated branch on a plain solid black background, the cut stem entering from the left edge, every needle tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'lowbush': 'A sprawling irregular salal thicket, uneven lumpy outline, leaning stems, gaps between leaf clusters, wider than tall, glossy dark green oval leaves on reddish-green stems, living. A single isolated plant centred on a plain solid black background, base touching the bottom edge, every leaf fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.'}
TEAM_TINT = {'cedar': '#3A5A2E', 'fir': '#34502A'}
# klein4 look pass: fir (Kara), asymmetric cedar spray, irregular low shrub; used with the service per-preset defaults (anchor left, shape guides)
K4 = {'fir': 'A living Douglas fir branch tip only, deep forest green needles with brighter yellow-green new tips, dense needles hiding the stem, healthy living tree. A single isolated hanging spray on a plain solid black background, the cut stem entering from the left edge and the branch fanning out to the right, every needle tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'cedar': 'Western red cedar, an asymmetric flat branching spray, one main stem curving out from the left with uneven alternating side branchlets of different lengths, lopsided and irregular, drooping tips, scale-like fronds, deep green, living tree. A single isolated hanging spray on a plain solid black background, the cut stem entering from the left edge, the spray longer on one side than the other, every tip fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.', 'lowbush': 'A sprawling, strongly irregular low native shrub, ragged broken outline with jutting branches, uneven clumps of small oval green leaves separated by dark gaps, leaning stems, one side lower than the other, wider than tall, not round, varied mid and dark greens, living. A single isolated shrub on a plain solid black background, base touching the bottom edge, every leaf fully inside the frame. Botanical cutout photo, flat even soft light, sharp detail, game foliage texture.'}
K4_SURF = {'bark': 'Seamless tileable tree bark texture, viewed straight on, perfectly flat orthographic view. Irregular deep furrows, ridges of uneven width, broken and interlocking, weathered Douglas fir bark, uniform dark grey-brown and mid brown, matte. Uniform evenly lit surface with flat diffuse overcast light, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.', 'ground': 'Seamless tileable Pacific Northwest forest floor texture, viewed straight down from directly overhead, perfectly flat orthographic view. Random forest floor, mixed needles, small twigs, moss patches of varied size, dark brown soil showing between, no repeating pattern. Uniform evenly lit surface with flat diffuse overcast light, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.'}  # bark without reference (no plank stripes), forest-floor ground (no polka dots)
SURF_GUIDE = {'rock': 'Seamless tileable rock texture, viewed straight down from directly overhead, perfectly flat orthographic view. Weathered grey granite surface with fine grain, subtle cracks, scattered flecks of black and white mineral, a few small patches of pale lichen. Uniform evenly lit surface with flat diffuse overcast light, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.', 'bark': 'Seamless tileable tree bark texture, viewed straight on, perfectly flat orthographic view. Thick deeply furrowed Douglas fir bark with long vertical ridges, reddish-brown and dark brown with grey weathered edges. Uniform evenly lit surface with flat diffuse overcast light, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.', 'ground': 'Seamless tileable alpine fellfield ground texture, viewed straight down from directly overhead, perfectly flat orthographic view. Sparse rocky ground of grey gravel and angular stone chips with tiny cushion plants, low moss tufts and patches of dry tan soil. Uniform evenly lit surface with flat diffuse overcast light, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.'}
VARIANT = os.environ.get('KLEIN_VARIANT', 'best')
# klein3 winners (vs klein2): v2 = klein2 wording kept. Panel presets carry the same choice.
BEST = {'grass': 'guide', 'fern': 'guide', 'salal': 'v2', 'cedar': 'k4', 'fir': 'k4', 'balsamroot': 'guide', 'fireweed': 'guide',
        'lowbush': 'k4', 'thimbleberry': 'guide', 'oregongrape': 'v2'}
ONLY = [x for x in os.environ.get('KLEIN_ONLY', '').split(',') if x]
V2_SUBJ = {'fir': 'Douglas fir branch tip, dense flat dark blue-green needles, fresh new growth, living tree, whole branch in frame',
           'cedar': 'western red cedar, flat fan-shaped scale-leaf spray, drooping lacy tips, no needles, deep yellow-green, paler underside, evergreen, whole branch in frame',
           'fern': 'single western sword fern frond, entire frond within frame, pinnate leaflets, dark green, glossy, shaded forest understory',
           'grass': 'clump of tall wild grass blades, upright, narrow blades, muted sage green, front view'}  # klein2 wording (panel now holds full prose)
V2 = {k: f"{V2_SUBJ.get(k, P[k]['subject'])}, {cam}" for k in P}
def prompt_for(k):
    if VARIANT == 'best':
        b = BEST.get(k, 'v2')
        return GUIDE[k] if b == 'guide' else TEAM[k] if b == 'team' else K4[k] if b == 'k4' else V2[k]
    if VARIANT == 'guide': return GUIDE[k]
    if VARIANT == 'team': return TEAM.get(k, GUIDE[k])
    if VARIANT == 'v2' or not P[k].get('full'): return V2[k]
    return P[k]['subject']  # panel full-prose Klein prompt
if VARIANT in ('team', 'best'):
    for k, t in TEAM_TINT.items(): P[k]['tint'] = t
SEEDS = [1, 7, 12345, 2026, 99999, 2062074742]
EXTRA = {'fern': [1410163807], 'grass': [892592944, 1427718570], 'salal': [464978703, 13195387],
         'cedar': [1427718570, 2991276077, 1314979605, 981017803], 'fir': [1314979605, 1427718570, 2991276077, 981017803]}

# ---- through the service runner (generate {model: flux2-klein-4b}) so the test covers the app path: lazy load,
# SD unload, foliage retry seed+1, _card_check (tip crop / background / coverage / skin), then cmd_alpha 512 export.
MID = 'flux2-klein-4b'
PEAK = {'alloc': 0, 'reserved': 0}
def card(k, prompt, seed, name, ref=None, retries=0):
    p = P[k]; ce = EX[k]
    a = {'model': MID, 'prompt': prompt, 'seed': seed, 'tile': False, 'foliage': True, 'retries': retries, 'outSize': 1024, 'outDir': OUT, 'name': name,
         'tint': p['tint'], 'tintAmount': p['ta'], 'backdrop': 'black', 'cropExempt': ce, 'alphaOut': 512, 'matte': 'key', 'kleinSteps': STEPS,
         **({'skinMax': p['skinMax']} if p.get('skinMax') else {}), **({'reference': ref} if ref else {}),
         **({} if os.environ.get('KLEIN_NODEFAULTS') else {'kleinPreset': k})}
    res = S.cmd_generate(a)
    if not res.get('ok'):
        raise RuntimeError(res)
    chk = res.get('cardChecks') or S._card_check(a, res)
    PEAK['alloc'] = max(PEAK['alloc'], res.get('peakVramMB', 0)); PEAK['reserved'] = max(PEAK['reserved'], res.get('peakReservedMB', 0))
    r = S.cmd_alpha({'path': res['albedo']['png'], 'outDir': OUT, 'name': name + '_card', 'matte': 'key', 'bg': 0.5, 'noise': 0.5, 'softness': 0.5, 'outSize': 512, 'backdrop': 'black', 'cropExempt': ce, 'repair': True})
    exp = list(S.load_rgba(r['image']['png']).shape[:2])
    ok = bool(chk['ok']) and bool(r['checks']['ok']) and exp == [512, 512]
    tries = res.get('seedTries') or [{'seed': seed, 'ok': chk['ok'], 'fail': chk['fail']}]
    return {'ok': ok, 'fail': sorted(set(chk['fail'] + (r['checks'].get('fail') or []))), 'tipsTouch': chk.get('tipsTouch'), 'bgPlain': chk.get('bgPlain'),
            'skinPct': chk.get('skinPct'), 'coverage': chk.get('coverage'), 'sec': round(res['ms'] / 1000, 2), 'peakAllocMB': res.get('peakVramMB'), 'peakReservedMB': res.get('peakReservedMB'),
            'exportSize': exp, 'card': r['image']['png'], 'raw': res['raw']['png'], 'tries': tries, 'seedUsed': res.get('seedUsed', seed)}

def gen(prompt, seed, w, h, ref=None):  # surfaces part: raw image straight from the loaded pipe
    import torch
    pipe = S.get_klein(S.model_entry(MID))
    torch.cuda.synchronize(); torch.cuda.reset_peak_memory_stats(); t = time.time()
    kw = {'image': [Image.open(ref).convert('RGB')]} if ref else {}
    im = pipe(prompt=prompt, height=h, width=w, guidance_scale=1.0, num_inference_steps=STEPS, generator=torch.Generator('cuda').manual_seed(int(seed)), **kw).images[0]
    torch.cuda.synchronize()
    PEAK['alloc'] = max(PEAK['alloc'], torch.cuda.max_memory_allocated() // 2**20); PEAK['reserved'] = max(PEAK['reserved'], torch.cuda.max_memory_reserved() // 2**20)
    return im, round(time.time() - t, 2), torch.cuda.max_memory_allocated() // 2**20, torch.cuda.max_memory_reserved() // 2**20

rows = []
def emit(row):
    rows.append(row); print(('PASS ' if row['ok'] else 'FAIL ') + json.dumps(row), flush=True)

if PART == 'compare':
    R = int(os.environ.get('KLEIN_RETRIES', 6))
    for k in ('fern', 'cedar', 'fir', 'salal', 'grass'):
        if ONLY and k not in ONLY: continue
        prompt = prompt_for(k)
        for seed in SEEDS + EXTRA[k]:
            c = card(k, prompt, seed, f'black_key_{k}_{seed}', retries=R)
            emit({'preset': P[k]['label'], 'key': k, 'seed': seed, 'seedUsed': c['seedUsed'], 'tries': c['tries'], 'ok': c['ok'], 'cardFail': c['fail'], 'tipsTouch': c['tipsTouch'],
                  'skinPct': c['skinPct'], 'exportSize': c['exportSize'], 'card': c['card'], 'raw': c['raw'], 'peakReservedMB': c['peakReservedMB'], 'peakAllocMB': c['peakAllocMB'],
                  'secTotal': c['sec'], 'secPerImage': round(c['sec'] / len(c['tries']), 2)})
elif PART == 'presets':
    REFK = {'fir': 'ref_fir_crop.png', 'cedar': 'ref_cedar_crop.png'}  # per-preset reference when present (refs/SOURCES.txt), else the sword fern photo
    for k in ('grass', 'fern', 'salal', 'cedar', 'fir', 'balsamroot', 'fireweed', 'lowbush', 'thimbleberry', 'oregongrape'):
        if ONLY and k not in ONLY: continue
        ref = os.path.join(REFS, REFK[k]) if k in REFK and os.path.isfile(os.path.join(REFS, REFK[k])) else os.path.join(REFS, 'ref_fern_crop.png')
        for useref in (False, True):
            prompt = prompt_for(k)  # the service runner appends the reference hint
            for seed in [int(s) for s in os.environ.get('KLEIN_SEEDS', '1,12345').split(',')]:
                c = card(k, prompt, seed, f"{k}_{seed}_{'ref' if useref else 'noref'}", ref if useref else None)
                emit({'preset': P[k]['label'], 'key': k, 'seed': seed, 'ref': useref, 'refFile': os.path.basename(ref) if useref else '', **c})
elif PART == 'surfaces':
    def quad_grad(rgb):
        l = rgb[..., :3].astype(np.float32).mean(-1); h, w = l.shape
        q = [l[:h // 2, :w // 2].mean(), l[:h // 2, w // 2:].mean(), l[h // 2:, :w // 2].mean(), l[h // 2:, w // 2:].mean()]
        return {'quadMeans': [round(float(x), 1) for x in q], 'maxQuadDiff': round(float(max(q) - min(q)), 1), 'maxQuadDiffPct': round(float((max(q) - min(q)) / max(1e-3, l.mean()) * 100), 1)}
    def tileable(rgb):  # app 'Make tileable' default (blend mode), same steps as service cmd_tileable
        out = S.make_tileable_blend(rgb, 0.12); out = S.flatten_lowfreq(out, 0.5); return S.relax_seam(out)
    SURF = {'rock': ('grey granite rock surface, speckled feldspar, fine cracks, lichen patches', 'ref_rock_crop.png'),
            'bark': ('douglas fir bark, deep vertical furrows, thick corky ridges, reddish brown', 'ref_bark_crop.png'),
            'ground': ('alpine fellfield ground, coarse grey gravel and small angular stones, sparse low cushion plants, patches of lichen', None)}
    for k, (subj, refn) in SURF.items():
        for useref in ([False, True] if refn else [False]):
            for size in [int(x) for x in os.environ.get('KLEIN_SIZES', '1024,512').split(',')]:
                for seed in (1, 12345):
                    im, sec, pa, pr = gen((K4_SURF.get(k, SURF_GUIDE[k]) if VARIANT == 'best' else SURF_GUIDE[k]) if VARIANT in ('guide', 'team', 'best') else f'{subj}, {cam_t}', seed, size, size, os.path.join(REFS, refn) if useref else None)
                    rgb = np.asarray(im.convert('RGB'))
                    dl = S.delight(rgb, float(os.environ.get('KLEIN_DELIGHT', 1.0))) if useref else rgb  # service: reference-led surfaces are de-lit before Make tileable
                    before = S.seam_score(rgb); tl = tileable(dl); after = S.seam_score(tl)
                    name = f"{k}_{size}_{seed}_{'ref' if useref else 'noref'}"
                    S.save(rgb, OUT, name); S.save(tl, OUT, name + '_tileable')
                    emit({'surface': k, 'size': size, 'seed': seed, 'ref': useref, 'ok': bool(after.get('ok', after['ratio'] <= 1.3)), 'sec': sec, 'peakAllocMB': pa, 'peakReservedMB': pr,
                          'seamBefore': before, 'seamAfter': after, 'gradRaw': quad_grad(rgb), 'gradTileable': quad_grad(tl), 'png': os.path.join(OUT, name + '.png')})
print('VRAM peak (whole run) MB allocated', PEAK['alloc'], 'reserved', PEAK['reserved'])
json.dump(rows, open(os.path.join(OUT, 'results.json'), 'w'), indent=1)
print(f"DONE {PART}: {sum(r['ok'] for r in rows)}/{len(rows)} ok")
