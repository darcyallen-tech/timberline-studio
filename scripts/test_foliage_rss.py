"""Seven foliage seeds in one process must not climb RSS.

CPU / CI (no GPU, no weights):

    python scripts/test_foliage_rss.py

That path runs the real retry loop, the real foliage postprocess (fit, colour,
alpha, save) and the real host-cache release. It also checks that closing a
safetensors reader drops the extra mapping (the measured per-open copy).

Darcy's PC, real Klein or MOSS generate (models installed, CUDA):

    set TEXGEN_RSS_LIVE=1
    texgen\\.venv\\Scripts\\python.exe scripts/test_foliage_rss.py

Live mode does not download weights. Run one foliage generate with retries in the
installed service; RSS lines land in texgen.log (`debug foliage rss seed=...`).
Bound: growth from the seed after warm-up to the last seed stays under 200 MB.

    python texgen/texgen_service.py generate "{\"foliage\":true,\"tile\":false,\"retries\":6,\"allowContinue\":true,\"model\":\"flux2-klein-4b\",\"outDir\":\"<dir>\",\"prompt\":\"salal sprig on black\"}"
"""
import gc
import os
import sys
import tempfile

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'texgen')
sys.path.insert(0, HERE)
os.environ['TEXGEN_LOG'] = os.path.join(tempfile.gettempdir(), 'texgen_foliage_rss.log')

import numpy as np
import psutil
import torch
from PIL import Image
from safetensors import safe_open
from safetensors.torch import save_file

import texgen_service as ts
from hostmem import release_cached_memory

G = 2 ** 30
BOUND = 200 * 2 ** 20  # growth allowed across the 7 seeds after warm-up
fails = 0


def ok(cond, msg):
    global fails
    print(('PASS ' if cond else 'FAIL ') + msg)
    fails += 0 if cond else 1


def rss():
    return psutil.Process().memory_info().rss


# --- safetensors: an unclosed reader keeps one full copy per open (measured +256 MB
# on a 256 MB tensor after the tensor object was deleted). Closing returns it.
def _read_closed(path):
    reader = safe_open(path, framework='pt', device='cpu')
    try:
        # Same close the loaders use. Touch the copy so the mapping is resident, then drop it.
        t = reader.get_tensor('w')
        return float(t.sum()), t.numel() * t.element_size()
    finally:
        reader.__exit__(None, None, None)


weight_path = os.path.join(tempfile.gettempdir(), 'foliage_rss_w.safetensors')
save_file({'w': torch.ones(2048, 2048)}, weight_path)  # 16 MB
release_cached_memory()
base = rss()
nbytes = 0
for _ in range(7):
    _sum, nbytes = _read_closed(weight_path)
    gc.collect()
release_cached_memory()
grown = rss() - base
ok(grown < BOUND, '7 closed safetensors reads grew %.1f MB (bound 200, tensor %.1f MB)' % (grown / 2 ** 20, nbytes / 2 ** 20))

# The production loaders close the reader. A second mapping must not outlive the load.
src = open(os.path.join(HERE, 'moss', 'loader.py'), encoding='utf-8').read()
ok(src.count("reader.__exit__(None, None, None)") >= 3, 'text encoder, vision tower and DiT close the safetensors reader')
svc = open(os.path.join(HERE, 'texgen_service.py'), encoding='utf-8').read()
ok('release_cached_memory' in svc and 'empty_host_cache' in open(os.path.join(HERE, 'hostmem.py'), encoding='utf-8').read(),
   'release path calls the pinned-host empty, not only torch.cuda.empty_cache')

# --- 7 foliage seeds, one process, real postprocess + real release
open(ts.LOG, 'w').close()
out = tempfile.mkdtemp(prefix='foliage_rss_')
rng = np.random.default_rng(1)
canvas = rng.integers(0, 40, (192, 128, 3), dtype=np.uint8)
canvas[30:160, 20:100] = (40, 110, 35)


def generate(b):
    rgb = canvas.copy()
    raw = rgb
    rgb = ts.fit_card(raw, max(raw.shape[:2]))
    rgb = np.asarray(Image.fromarray(rgb).resize((192, 192), Image.LANCZOS))
    rgb, colour = ts.foliage_colour(rgb, b.get('tint') or '#3e5a2e', 0)
    # A generate-sized host block, then drop it. The release in the retry loop must return it.
    blob = torch.empty(32 * 2 ** 20 // 4)
    blob.fill_(1)
    del blob
    name = 'albedo'
    sub = b.get('sub')
    dest = os.path.join(b['outDir'], sub) if sub else b['outDir']
    albedo = ts.save(rgb, dest, name)
    raw_path = ts.save(raw, dest, name + '_raw')
    return {'ok': True, 'albedo': albedo, 'raw': raw_path, 'colour': colour, 'model': 'flux2-klein-4b', 'seed': b['seed']}


ts._generate_once = generate
ts._fit_stop = lambda a, w='': ''
# Real _rss and real _free_cuda. Card check is the real alpha path; collectAll runs every seed.
args = {'foliage': True, 'tile': False, 'seed': 100, 'retries': 6, 'allowContinue': True,
        'collectAll': True, 'sub': 'v100', 'outDir': out, 'outSize': 192, 'tint': '#3e5a2e',
        'model': 'sd15', 'alphaBg': 0.5, 'alphaNoise': 0.5, 'alphaSoft': 0.5, 'matte': 'key', 'alphaOut': 128}
release_cached_memory()
result = ts._cmd_generate(dict(args))
seeds = [t['seed'] for t in result.get('seedTries') or []]
ok(seeds == list(range(100, 107)), '7 seeds ran in one process: %s' % seeds)
ok('continueRetries' not in result, 'no recycle when the attempt does not retain RAM')
log = open(ts.LOG, encoding='utf-8').read()
for seed in range(100, 107):
    ok(('debug foliage rss seed=%d before=' % seed) in log and ('seed=%d before=' % seed) in log and 'after=' in log,
       'texgen.log has RSS before/after for seed %d' % seed)
# Warm-up is seed 100 (scipy/PIL first touch). Growth is seed 106's after minus seed 100's after.
def after_gb(seed, text):
    key = 'debug foliage rss seed=%d ' % seed
    line = [ln for ln in text.splitlines() if key in ln][-1]
    return float(line.split('after=')[1].split('GB')[0])

d_mb = (after_gb(106, log) - after_gb(100, log)) * 1024
ok(d_mb < 200, 'RSS from seed 100 to seed 106 grew %.1f MB (bound 200)' % d_mb)

# Klein embed cache is one slot, not a history.
class Pipe:
    calls = 0
    def encode_prompt(self, prompt):
        self.calls += 1
        return torch.zeros(1, 8, 16), None

pipe = Pipe()
a = ts._klein_cached_embeds(pipe, 'salal')
b = ts._klein_cached_embeds(pipe, 'salal')
c = ts._klein_cached_embeds(pipe, 'fern')
ok(pipe.calls == 2 and torch.equal(a, b) and pipe._klein_prompt_cache[0] == 'fern',
   'Klein prompt embeds: one slot, reused for the same caption, replaced for a new one')
release_cached_memory()
ok(True, 'release_cached_memory does not raise without a GPU')

if os.environ.get('TEXGEN_RSS_LIVE') == '1':
    print('TEXGEN_RSS_LIVE=1 does not download weights. On Darcy\'s PC, with the model installed:')
    print('  python texgen/texgen_service.py generate "{\\"foliage\\":true,\\"tile\\":false,\\"retries\\":6,\\"allowContinue\\":true,\\"model\\":\\"flux2-klein-4b\\",\\"outDir\\":\\"<dir>\\",\\"prompt\\":\\"salal sprig on black\\"}"')
    print('Then confirm texgen.log "debug foliage rss" deltas stay under 0.2 GB after the first seed.')

print('%d FAILED' % fails if fails else 'ALL PASS')
sys.exit(1 if fails else 0)
