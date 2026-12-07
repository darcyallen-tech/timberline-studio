"""CPU-only flower/tint regression. No model loads or generation. Run python test_foliage_colour.py."""
import os, sys
from pathlib import Path
import numpy as np
from PIL import Image
import texgen_service as T

def check(c, text):
    if not c: raise AssertionError(text)
    print('PASS '+text)

samples = {
 'white': (250,250,250), 'cream': (245,240,215), 'grey twig': (128,126,123),
 'brown stem': (120,85,55), 'red stem': (150,60,55), 'pink flower': (230,80,160),
 'yellow flower': (230,200,40), 'blue flower': (60,100,220), 'near-neutral green cast': (240,242,240),
 'pale green leaf': (205,225,200), 'green leaf': (70,140,50), 'blue-green leaf': (65,135,120),
}
im=np.zeros((160, len(samples)*48+32, 3),np.uint8)
for i,c in enumerate(samples.values()): im[32:128,16+i*48:16+(i+1)*48]=c
leafmask=T.foliage_leaf_mask(im)
for amount in (0,0.3,1):
 out,stats=T.foliage_colour(im,'#34502a',amount)
 for i,(name,c) in enumerate(samples.items()):
  rgb=out[80,40+i*48]
  leaf='leaf' in name
  check(bool(leafmask[80,40+i*48])==leaf, f'{name} eligibility tint {amount}')
  check(not np.array_equal(rgb,c) if leaf else np.array_equal(rgb,c), f'{name} '+('tinted' if leaf else 'preserved exactly')+f' tint {amount}')
 check(np.array_equal(out[~leafmask],im[~leafmask]),f'no colour bleed outside green mask tint {amount}')
 check(np.array_equal(T.foliage_colour(im,'#34502a',amount)[0],out),'deterministic')
# Klein, MOSS-Image, and SD each finish foliage cards with the shared function.
# The surface path keeps its generic tint and skips it for foliage, so a card is not tinted twice.
src=Path(T.__file__).read_text(encoding='utf-8')
check(src.count("rgb, colour = foliage_colour(rgb, a.get('tint') or '#3e5a2e', a.get('tintAmount', 0))")==3,'Klein, MOSS, and SD use the shared foliage finish')
check(src.count("if ta > 0 and not (not tile and a.get('foliage')):")==3,'surface tint unchanged, no double foliage tint')
# Real saved regression; keep user's outputs untouched. Reproduce both fit routes.
root=Path(os.environ['APPDATA'])/'Rock Studio'/'texgen-work'/'v572754391'
raw=np.array(Image.open(root/'albedo_raw.png').convert('RGB'))
folder=Path('.backups/flower_colour_tests'); folder.mkdir(parents=True,exist_ok=True)
for anchor in ('left','centred'):
 fitted=T.fit_card_left(raw,max(raw.shape[:2])) if anchor=='left' else T.fit_card(raw,max(raw.shape[:2]),bottom_flush=False)
 fitted=np.array(Image.fromarray(fitted).resize((1024,1024),Image.Resampling.LANCZOS))
 mask=T.foliage_leaf_mask(fitted)
 f=fitted.astype(float); white=(f.min(-1)>180)&((f.max(-1)-f.min(-1))<10)
 check(white.sum()>1000,f'{anchor} real raw has white blooms')
 for amount in (0,0.3,1):
  out,_=T.foliage_colour(fitted,'#34502a',amount)
  check(np.array_equal(out[white],fitted[white]),f'{anchor} real white blooms byte-identical tint {amount}')
  check(np.array_equal(out[~mask],fitted[~mask]),f'{anchor} all non-green pixels unchanged tint {amount}')
  card,checks=T.alpha_cleanup(np.dstack([out,np.full(out.shape[:2],255,np.uint8)]),0.5,0.5,0.5,'key',512,'black','one')
  visible_white=(card[..., :3].min(-1)>180)&((card[..., :3].max(-1).astype(int)-card[..., :3].min(-1))<10)&(card[...,3]>200)
  check(visible_white.sum()>300,f'{anchor} white blooms survive alpha cleanup tint {amount}')
  Image.fromarray(out).save(folder/f'{anchor}_tint_{amount}.png')
  Image.fromarray(card).save(folder/f'{anchor}_card_{amount}.png')
print('ALL PASS')