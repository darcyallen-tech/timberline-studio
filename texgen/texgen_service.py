"""3D Asset Studio texture generator service (no ComfyUI).

Run:  python texgen_service.py --serve            JSON lines on stdin/stdout (used by electron main)
      python texgen_service.py <cmd> '<json>'     one-shot (tests)

Commands
  ping                       -> torch/cuda info
  generate   {prompt, negative, seed, steps, cfg, size, outSize, scale, tint, tintAmount, variation, lcm, outDir}
  seam       {path}          -> seam score + per-edge segment flags + colour drift
  tileable   {path, mode: blend|inpaint, band, outDir}
  derive     {path, roughLevel, roughContrast, strength, blur, heightContrast, outDir}   (normal, roughness, ao, height, mga_h)
  alpha      {path, bg, noise, softness, outDir}   (grass / foliage only)
  models          -> registry (models.json) + installed / size on disk / download progress / loaded
  modelDownload   {id}            start a resumable HF download (child process, diffusers files only)
  modelCancel     {id}            stop a running download (partial files kept; Download again resumes)
  modelRemove     {id, confirm}   delete a removable model folder (confirm must be true; the UI asks first)
  modelStatus     -> {loaded, modelId, modelName, rssBytes, bootRssBytes, baselineRssBytes}
shutdown        -> answers, then the process exits (Electron respawns it on the next request)  which pipeline is resident + this process's RSS (psutil)
  (--serve also writes texgen_mem.json every 1 s: RSS, resident model, job step/total/etaS for the status bar)
  modelUnload     drop every resident pipeline (Klein + SD1.5), gc.collect, torch.cuda.empty_cache; returns modelStatus
  generate {keepLoaded: false} unloads the pipelines after that generate (RAM back to baseline; next generate reloads).

Models: generate {model: <registry id>} routes to that model's runner (RUNNERS); no model = sd15 (unchanged).
Only one model family is resident: loading Klein unloads the SD1.5 pipes and vice versa (VRAM stays < 12 GB).

Every command that touches the GPU reports peakVramMB (torch max_memory_allocated) and peakReservedMB.
Outputs: PNG for preview + .rgba raw (W*H*4, top-left origin) for the Node DDS encoder.
"""
import os
# PyTorch's mimalloc keeps freed host blocks committed. _heapmin does not purge
# them, so Keep model loaded off still shows the tower in RSS. Set before c10 loads.
os.environ.setdefault("MIMALLOC_PURGE_DELAY", "0")
import json, sys, time, math, gc, shutil, subprocess
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, 'models')
SD_DIR = os.path.join(MODELS, 'sd15')
LCM_DIR = os.path.join(MODELS, 'lcm-lora-sdv1-5')
INPAINT_DIR = os.path.join(MODELS, 'sd15-inpaint')
_inp = None


def have(d):
    return os.path.isfile(os.path.join(d, 'model_index.json')) and os.path.isfile(os.path.join(d, 'unet', 'diffusion_pytorch_model.fp16.safetensors'))
# The app passes TEXGEN_LOG (userData\logs\texgen.log); running the script by hand still logs next to it.
LOG = os.environ.get('TEXGEN_LOG') or os.path.join(HERE, 'texgen.log')

_pipe = None
_lcm_loaded = False


def log(msg):
    os.makedirs(os.path.dirname(LOG) or '.', exist_ok=True)
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(time.strftime('%Y-%m-%d %H:%M:%S ') + msg + '\n')


# ---------------------------------------------------------------- image io
def load_rgba(path):
    with Image.open(path) as im:  # close the file handle and the decoded source right away
        return np.asarray(im.convert('RGBA'), dtype=np.uint8).copy()


def save(arr, out_dir, name):
    os.makedirs(out_dir, exist_ok=True)
    arr = np.ascontiguousarray(arr.astype(np.uint8))
    if arr.ndim == 2:
        arr = np.stack([arr, arr, arr, np.full_like(arr, 255)], -1)
    if arr.shape[2] == 3:
        arr = np.concatenate([arr, np.full(arr.shape[:2] + (1,), 255, np.uint8)], -1)
    png = os.path.join(out_dir, name + '.png')
    Image.fromarray(arr, 'RGBA').save(png)
    raw = os.path.join(out_dir, name + '.rgba')
    with open(raw, 'wb') as f:
        f.write(arr.tobytes())
    return {'png': png, 'rgba': raw, 'w': int(arr.shape[1]), 'h': int(arr.shape[0])}


def wrap_resize(rgb, size):
    """Resize a tileable image without breaking the wrap: pad by wrap, resize, crop."""
    h, w = rgb.shape[:2]
    p = max(8, w // 16)
    padded = np.pad(rgb, ((p, p), (p, p), (0, 0)), mode='wrap')
    s = size / w
    big = Image.fromarray(padded).resize((round(padded.shape[1] * s), round(padded.shape[0] * s)), Image.LANCZOS)
    big = np.asarray(big)
    q = round(p * s)
    return big[q:q + size, q:q + size].copy()


def gblur(a, sigma, wrap=True):
    from scipy.ndimage import gaussian_filter
    return gaussian_filter(a, sigma=(sigma, sigma) + ((0,) if a.ndim == 3 else ()), mode='wrap' if wrap else 'nearest')


# ---------------------------------------------------------------- model
def gpu_stats():
    import torch
    if not torch.cuda.is_available():
        return {}
    return {'peakVramMB': round(torch.cuda.max_memory_allocated() / 2**20), 'peakReservedMB': round(torch.cuda.max_memory_reserved() / 2**20)}


def set_circular(model, mode='circular'):
    import torch
    n = 0
    for m in model.modules():
        if isinstance(m, torch.nn.Conv2d):
            m.padding_mode = mode
            n += 1
    return n


def get_pipe(lcm=True):
    global _pipe, _lcm_loaded
    import torch
    _unload_klein()  # one model family on the GPU at a time
    _unload_moss()
    from diffusers import StableDiffusionPipeline, LCMScheduler, DPMSolverMultistepScheduler
    if _pipe is None:
        _pipe = StableDiffusionPipeline.from_pretrained(SD_DIR, variant='fp16', torch_dtype=torch.float16, safety_checker=None, requires_safety_checker=False)
        _pipe.to('cuda')
        _pipe.enable_attention_slicing()
        c = set_circular(_pipe.unet) + set_circular(_pipe.vae)
        _pipe._base_sched = _pipe.scheduler.config
        log(f'pipe loaded, circular convs={c}')
    if lcm and os.path.isdir(LCM_DIR):
        if not _lcm_loaded:
            _pipe.load_lora_weights(LCM_DIR, adapter_name='lcm')
            _lcm_loaded = True
        _pipe.set_adapters(['lcm'], adapter_weights=[1.0])
        _pipe.scheduler = LCMScheduler.from_config(_pipe._base_sched)
    else:
        if _lcm_loaded:
            _pipe.set_adapters(['lcm'], adapter_weights=[0.0])
        _pipe.scheduler = DPMSolverMultistepScheduler.from_config(_pipe._base_sched, algorithm_type='dpmsolver++', solver_order=2, use_karras_sigmas=True)  # DPM++ 2M Karras
    return _pipe


# ---------------------------------------------------------------- model registry (models.json) + runners
REGISTRY = os.path.join(HERE, 'models.json')
_klein = None
_klein_id = None
_dl = {}  # id -> Popen (downloads started by this service process)


def load_registry():
    with open(REGISTRY, encoding='utf-8') as f:
        return json.load(f)


def model_entry(mid):
    return next((m for m in load_registry()['models'] if m['id'] == mid), None)


def model_dir(m):
    if m.get('weights'):
        from moss.paths import resolve_moss_weights
        found = resolve_moss_weights(m)['root']
        return found or os.path.normpath(os.path.join(HERE, m['path']))
    return os.path.normpath(os.path.join(HERE, m['path']))


def model_weight_bytes(m):
    """RAM estimate for a load. External MOSS weights are the three files, not the whole ComfyUI folder."""
    if m.get('weights'):
        from moss.paths import moss_bytes
        return int(moss_bytes(m) * 1.08) + (1 << 30)
    return _load_bytes(model_dir(m))


def model_installed(m):
    if m.get('weights'):
        from moss.paths import moss_installed
        return moss_installed(m)
    d = model_dir(m)
    return all(os.path.isfile(os.path.join(d, c)) for c in m.get('check', ['model_index.json']))


def resolve_model(a):
    """generate {model}: registry entry (default sd15 = the original path). Raises if unknown or not installed."""
    mid = a.get('model') or 'sd15'
    m = model_entry(mid)
    if m is None:
        raise ValueError(f'unknown model {mid} (not in models.json)')
    if m['runner'] not in RUNNERS:
        raise ValueError(f'model {mid}: no runner "{m["runner"]}" in texgen_service.py')
    if not model_installed(m):
        raise RuntimeError(f'{m["name"]} is not installed (Settings > Models > Download)')
    return m


def _free_cuda():
    """gc, then return pinned-host and glibc/CRT blocks to the OS.

    `torch.cuda.empty_cache` only frees the device pool. Offload `.to('cpu')`
    copies sit in the pinned-host cache until `empty_host_cache` (the old
    `_host_emptyCache` symbol is absent on current builds, so calling it alone
    leaked ~1.5 GB per foliage retry).
    """
    from hostmem import release_cached_memory
    release_cached_memory()


def _trim_ws():
    """Windows: EmptyWorkingSet on this process after gc/empty_cache. Pages out what is resident but not in use; it lowers
    working-set RSS for a moment, it does not free private commit (offload copies stay allocated). Returns bytes trimmed."""
    if os.name != 'nt':
        return 0
    try:
        import ctypes
        before = _rss()
        h = ctypes.windll.kernel32.GetCurrentProcess()
        ctypes.windll.psapi.EmptyWorkingSet(h)
        return max(0, before - _rss())
    except Exception:  # noqa
        return 0


def _private_bytes():
    try:
        import psutil
        mi = psutil.Process().memory_info()
        return int(getattr(mi, 'private', 0) or getattr(mi, 'vms', 0))
    except Exception:  # noqa
        return 0


def _unload_sd():
    """Drop every SD1.5 pipe (base, inpaint, ControlNet, IP-Adapter state) so another model family fits in VRAM."""
    global _pipe, _lcm_loaded, _inp, _cn, _cn_pipe, _ipa_on
    if _pipe is None and _inp is None and globals().get('_cn') is None:
        return
    _pipe = _inp = _cn = _cn_pipe = None
    _lcm_loaded = False
    _ipa_on = False
    _free_cuda()
    log('unloaded SD1.5 pipes')


def _unload_klein():
    global _klein, _klein_id
    if _klein is None:
        return
    _klein = None
    _klein_id = None
    _free_cuda()
    log('unloaded Klein')


_moss = None
_moss_id = None


def _release_module(mod):
    """Drop parameter storage even if another frame still points at the module or at a view of the same storage."""
    if mod is None:
        return
    try:
        import torch
        seen = set()
        tensors = list(mod.parameters()) + list(mod.buffers())
        for tensor in tensors:
            try:
                storage = tensor.untyped_storage()
                key = storage.data_ptr()
                if key not in seen and storage.size() > 0:
                    seen.add(key)
                    storage.resize_(0)
            except Exception:  # noqa
                pass
            try:
                tensor.data = torch.empty(0, device='cpu')
            except Exception:  # noqa
                pass
    except Exception:  # noqa
        pass


def _unload_moss():
    global _moss, _moss_id
    pipe = _moss
    _moss = None
    _moss_id = None
    if pipe is not None:
        try:
            from moss.lora import clear_dmd_lora
            clear_dmd_lora(getattr(pipe, 'transformer', None))
        except Exception:  # noqa
            pass
        try:
            from moss.loader import release_qwen_cache
            release_qwen_cache(pipe)
        except Exception:  # noqa
            pass
        _release_module(getattr(pipe, 'transformer', None))
        _release_module(getattr(pipe, 'vae', None))
        _release_module(getattr(pipe, 'text_encoder', None))
        pipe.transformer = pipe.vae = pipe.text_encoder = None
        del pipe
    gc.collect()
    try:
        import torch
        torch._C._host_emptyCache()
    except Exception:  # noqa
        pass
    _free_cuda()
    _trim_ws()
    log('unloaded MOSS-Image')


# TEXGEN_RAM_CAP (a hard % of total RAM) is gone: it refused runs that fit (see _fit_stop). Only available memory counts.


def _ram_guard(path, name):
    """Refuse to load a model when its weights (they sit in system RAM under CPU offload) would push the machine past
    what is available (plus GEN_MARGIN). Cheap: file sizes + psutil, nothing is loaded."""
    try:
        import psutil
    except Exception:
        return
    need = _load_bytes(path) + GEN_MARGIN
    vm = psutil.virtual_memory()
    if need > vm.available:
        raise Refusal('%s (loading %s needs about %.1f GB, %.1f GB is available).' % (NO_FIT_MSG, name, need / 2 ** 30, vm.available / 2 ** 30))


NO_FIT_MSG = 'Not enough free memory, close an app or unload a model'
GEN_MARGIN = int(float(os.environ.get('TEXGEN_MARGIN_GB', '2.5')) * 2 ** 30)  # working memory a generate needs with the model resident


def _load_bytes(path):
    """RAM a model load takes (weights sit in system RAM under CPU offload): file sizes + ~8% + 1 GB. Nothing is loaded."""
    need = 0
    for root, _, files in os.walk(path):
        need += sum(os.path.getsize(os.path.join(root, f)) for f in files if f.endswith(('.safetensors', '.bin')))
    return int(need * 1.08) + (1 << 30)


_BOOT_RSS = 0          # RSS when --serve started (set in main)
_POST_LOAD_MODEL_ID = None
_POST_LOAD_RSS = None  # RSS after the first generate with the model resident (leak baseline)
RECYCLE_GROW = int(float(os.environ.get('TEXGEN_RECYCLE_GB', '1.0')) * 2 ** 30)
ATTEMPT_GROW = int(float(os.environ.get('TEXGEN_ATTEMPT_GB', '1.5')) * 2 ** 30)  # expected per-attempt growth until measured
_ATTEMPT_PEAK = 0  # highest RSS seen during the running attempt (step callback + 0.2 s sampler while a job runs)
_PROC_PEAK_RSS = 0  # highest attempt peak RSS seen in this process (all chains / generates; warm creep shows here)
_LOAD_SETTLE = False  # a model was just loaded: offload is still paging weights, the baseline waits for the attempt to finish
_LOADED_RSS = None  # RSS right after the last model load finished (per-attempt leak/peak are measured from here)
PEAK_SAFETY = float(os.environ.get('TEXGEN_PEAK_SAFETY', '1.25'))  # measured in-attempt peak x this
RAM_CEIL = float(os.environ.get('TEXGEN_RAM_CEIL_PCT', '0')) / 100  # optional override: retries / extra seeds never push system RAM past this (0 = off, default)


RETRY_STOP = 'Stopped retries. Not enough free memory right now. Unload the model or close an app, then try again.'
TRY_MORE_STOP = 'Skipped the extra seeds. Not enough free memory right now. Unload the model or close an app, then try again.'


class Refusal(Exception):
    """An expected refusal (not enough memory): the UI shows the message as-is, texgen.log gets one line, no traceback."""


def _project(rss, base, leak=None, exp_peak=0):
    """The one projection for auto-retries and Try 4 more seeds (same numbers, same messages).
    Won't-fit: available - projected peak (largest of the measured in-attempt peak, the measured leak, ATTEMPT_GROW and the
    highest peak this process has had above current RSS, x PEAK_SAFETY) < GEN_MARGIN. Optional ceiling
    (TEXGEN_RAM_CEIL_PCT, 0 = off). A measured hold (last attempt retained >= RECYCLE_GROW, or RSS is still that far
    above baseline after the host cache was released) recycles too: a fresh process gives the pinned blocks back.
    The unmeasured ATTEMPT_GROW guess does not. A recycle is chosen when a fresh process would pass; otherwise it is a refusal."""
    import psutil
    vm = psutil.virtual_memory()
    avail, total = vm.available, vm.total
    grow = ATTEMPT_GROW if leak is None else leak
    proc_extra = max(0, _PROC_PEAK_RSS - rss)
    peak = int(max(exp_peak, grow, ATTEMPT_GROW, proc_extra) * PEAK_SAFETY)
    leaked = max(0, rss - base)
    used = total - avail
    over = leaked + grow > RECYCLE_GROW
    short = avail - peak < GEN_MARGIN
    ceil = RAM_CEIL > 0 and (used + peak) / total > RAM_CEIL
    real_leak = leaked >= (1 << 28)  # a recycle only helps with a real leak (>= 0.25 GB)
    fix_short = real_leak and avail + leaked - peak >= GEN_MARGIN
    fix_ceil = real_leak and (used - leaked + peak) / total <= RAM_CEIL
    refuse = (short and not fix_short) or (ceil and not fix_ceil)
    # Expected next-attempt growth (ATTEMPT_GROW, before anything is measured) is not a recycle.
    # A measured hold is: this process is still RECYCLE_GROW above baseline after the host cache
    # was released, or the last attempt itself retained that much. A fresh worker gives it back.
    measured_hold = leak is not None and leak >= RECYCLE_GROW
    rss_hold = leaked >= RECYCLE_GROW
    hold = measured_hold or rss_hold
    recycle = not refuse and (short or ceil or hold)
    held = leak if measured_hold else leaked
    reason = ('retained %.2f GB over baseline (threshold %.2f GB)' % (held / 2 ** 30, RECYCLE_GROW / 2 ** 30)) if hold else \
             ('projected %.2f GB over baseline (threshold %.2f GB)' % ((leaked + grow) / 2 ** 30, RECYCLE_GROW / 2 ** 30)) if over else \
             ('expected peak +%.2f GB would leave less than the %.1f GB margin' % (peak / 2 ** 30, GEN_MARGIN / 2 ** 30)) if short else \
             ('expected peak +%.2f GB would push system RAM past the %.0f%% ceiling' % (peak / 2 ** 30, 100 * RAM_CEIL)) if ceil else ''
    detail = 'rss %.2f GB baseline %.2f GB +%.2f GB expected = %.2f GB over (threshold %.2f GB); peak +%.2f GB vs available %.1f GB (margin %.1f GB)%s; system %.1f%% -> %s' % (
        rss / 2 ** 30, base / 2 ** 30, grow / 2 ** 30, (leaked + grow) / 2 ** 30, RECYCLE_GROW / 2 ** 30, peak / 2 ** 30, avail / 2 ** 30, GEN_MARGIN / 2 ** 30,
        (', ceiling %.0f%%' % (100 * RAM_CEIL)) if RAM_CEIL > 0 else '', 100 * used / total,
        ('refuse: ' + reason) if refuse else ('recycle: ' + reason) if recycle else 'ok')
    return {'refuse': refuse, 'recycle': recycle, 'over': over, 'hold': hold, 'short': short, 'ceil': ceil, 'peak': peak, 'leak': grow, 'reason': reason, 'detail': detail}


def _note_peak():
    global _ATTEMPT_PEAK
    try:
        r = _rss()
        if r > _ATTEMPT_PEAK:
            _ATTEMPT_PEAK = r
    except Exception:  # noqa
        pass


def _post_decode_free():
    """Right after the VAE decode: drop the latents / activations before post-processing so the attempt peak is lower."""
    gc.collect()
    try:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:  # noqa
        pass


def _is_loaded(m):
    return (m['runner'] == 'klein' and _klein is not None and _klein_id == m['id']) or (m['runner'] == 'moss' and _moss is not None and _moss_id == m['id']) or (m['runner'] == 'sd15' and _pipe is not None)


def _fit_stop(a, what='Generate'):
    """'' to go on, or NO_FIT_MSG + numbers when the run genuinely does not fit. No percentage cap: RAM needs GEN_MARGIN
    (plus the load size when the model is not resident) of psutil *available*; VRAM needs the registry vramGB free
    (torch.cuda.mem_get_info, which sees other apps), or 1 GB for a resident SD1.5 (it lives on the GPU)."""
    try:
        m = resolve_model(a)
    except Exception:  # noqa  (generate reports the real error)
        return ''
    loaded = _is_loaded(m)
    try:
        import psutil
        vm = psutil.virtual_memory()
        if m.get('runner') == 'moss':
            from moss.modes import moss_ram_status
            ram = moss_ram_status(vm.total, vm.available, loaded=loaded and m['runner'] == 'moss')
            if ram['block']:
                log('fit: moss ram %s' % ram['reason'])
                return '%s. %s' % (NO_FIT_MSG, ram['reason'])
        rss = _rss()
        load = model_weight_bytes(m)
        # Measured, never the flag alone: a resident model must show in this process's RSS (boot + about half the load
        # at least, offload keeps weights in RAM); otherwise the load is counted, minus RSS already above boot.
        if loaded and m['runner'] == 'klein' and rss < _BOOT_RSS + load * 0.5:
            loaded = False
        grow = 0 if loaded else max(0, _BOOT_RSS + load - rss)
        need = GEN_MARGIN + grow
        if vm.available < need:
            log('fit: rss %.1f GB boot %.1f GB available %.1f GB need %.1f GB' % (rss / 2 ** 30, _BOOT_RSS / 2 ** 30, vm.available / 2 ** 30, need / 2 ** 30))
            return '%s. %s needs about %.1f GB of RAM%s, %.1f GB is available.' % (NO_FIT_MSG, what, need / 2 ** 30, '' if loaded else ' (includes loading ' + m.get('name', m['id']) + ')', vm.available / 2 ** 30)
    except ImportError:
        pass
    try:
        import torch
        if torch.cuda.is_available():
            free, _tot = torch.cuda.mem_get_info()
            needv = (1 << 30) if (loaded and m['runner'] == 'sd15') else int(float(m.get('vramGB', 4)) * 2 ** 30)
            if free < needv:
                return '%s. %s needs about %.1f GB of free VRAM, %.1f GB is free.' % (NO_FIT_MSG, what, needv / 2 ** 30, free / 2 ** 30)
    except Exception:  # noqa
        pass
    return ''


def get_klein(m):
    """FLUX.2 [klein]: bf16 + model CPU offload (text encoder and transformer take turns on the GPU), loaded lazily."""
    global _klein, _klein_id
    if _klein is not None and _klein_id == m['id']:
        return _klein
    _unload_klein()
    _unload_sd()
    _unload_moss()
    import torch
    from diffusers import Flux2KleinPipeline
    d = m.get('defaults', {})
    _ram_guard(model_dir(m), m.get('name', m['id']))
    if _job is not None:
        _job['state'] = 'loading'
    t0 = time.time()
    p = Flux2KleinPipeline.from_pretrained(model_dir(m), torch_dtype=getattr(torch, d.get('dtype', 'bfloat16')))
    off = d.get('offload', 'model')
    if off == 'model':
        p.enable_model_cpu_offload()
    elif off == 'seq':
        p.enable_sequential_cpu_offload()
    else:
        p.to('cuda')
    _klein, _klein_id = p, m['id']
    global _LOADED_RSS, _ATTEMPT_PEAK, _LOAD_SETTLE
    # Not a baseline: under CPU offload RSS keeps climbing for seconds after from_pretrained (cold start read 7.79 GB here,
    # 16.85 GB once settled). The attempt's baseline is its RSS after it completes; its peak restarts at the first step.
    _LOADED_RSS = _rss()
    _ATTEMPT_PEAK = _LOADED_RSS
    _LOAD_SETTLE = True
    log(f"klein loaded {m['id']} offload={off} {time.time() - t0:.1f}s")
    return p


def quad_gradient(rgb):
    """Lighting gradient: mean luminance of the 4 quadrants; maxQuadDiffPct = (max - min) / mean * 100."""
    l = rgb[..., :3].astype(np.float32).mean(-1)
    h, w = l.shape
    q = [l[:h // 2, :w // 2].mean(), l[:h // 2, w // 2:].mean(), l[h // 2:, :w // 2].mean(), l[h // 2:, w // 2:].mean()]
    pct = float((max(q) - min(q)) / max(1e-3, l.mean()) * 100)
    return {'quadMeans': [round(float(x), 1) for x in q], 'maxQuadDiff': round(float(max(q) - min(q)), 1), 'maxQuadDiffPct': round(pct, 1), 'ok': pct <= GRADIENT_MAX}


GRADIENT_MAX = 8.0  # % quadrant luminance spread after Make tileable (SD1.5 tile mode 0.3-5.4, known-good fellfield export 3.0)
KLEIN_REF_FOLIAGE = ', match the leaf colour, texture and lighting of the reference photo, but show only this plant isolated'
KLEIN_REF_SURFACE = ', match the colour and texture of the reference photo'
KLEIN_REF_SHAPE_2 = ', follow the overall outline and branching layout of the second image, a rough shape guide'
KLEIN_REF_SHAPE_1 = ', follow the overall outline and branching layout of the reference image, a rough shape guide, with real detailed leaves'


KLEIN_REF_SHAPE_CANES = ', the canes spread out to both sides and curve back down to the ground, a wide low arching mound, wider than tall'
COV_MIN = 8.0
COV_MIN_FAM = {'upright_stalk': 4.0, 'arching_canes': 4.0}  # canes: 2:1 canvas letterboxed onto the square card, content is half the card so the floor is halved  # a slim single stalk (fireweed) on a square card covers ~4-7%


def shape_family(a):
    """Family of the first generated shape guide (shapegen sidecar <png>.json), else ''."""
    for r in (a.get('extraReferences') or []):
        try:
            with open(str(r) + '.json', encoding='utf-8') as fh:
                return str(json.load(fh).get('family', ''))
        except (OSError, ValueError):
            continue
    return ''


KREFS = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'klein', 'refs')
# Klein per-preset defaults (applied only when the caller did not set the key; generate {kleinPreset: <panel preset key>}).
KLEIN_PRESET_DEFAULTS = {
    'fir': {'anchor': 'left', 'twigHide': True},  # pale central twig blended into the needle colour
    'cedar': {'anchor': 'left', 'reference': 'ref_cedar_crop.png', 'extraReferences': ['shape_flat_spray.png']},  # photo = real scale fronds, shape = asymmetric spray
    'lowbush': {'extraReferences': ['shape_low_mounded_bush.png'], 'kleinCanvas': 'square', 'shapeSquash': 0.6, 'bottomFlush': True},  # low wide mound: square canvas, guide squashed to 60%, base on the bottom edge
    'salal': {'extraReferences': ['shape_low_mounded_bush.png'], 'kleinCanvas': 'square', 'shapeSquash': 0.7},  # low wide shrub: square canvas, shape guide squashed to 70% height
    'bark': {'reference': 'ref_bark_crop.png'},
}


def klein_defaults(a):
    d = KLEIN_PRESET_DEFAULTS.get(a.get('kleinPreset') or '', {})
    out = dict(a)
    if out.get('extraReferences'):  # user shape guide: no preset squash
        d = {k: v for k, v in d.items() if k != 'shapeSquash'}
    for k, v in d.items():
        if k in out and out[k] not in (None, '', []):
            continue
        if (k == 'reference' and out.get('refOff')) or (k in ('extraReferences', 'shapeSquash') and out.get('shapeOff')):
            continue  # panel chose None for this default
        if k in ('reference',):
            v = os.path.join(KREFS, v)
            if not os.path.isfile(v):
                continue
        elif k == 'extraReferences':
            v = [os.path.join(KREFS, x) for x in v if os.path.isfile(os.path.join(KREFS, x))]
            if not v:
                continue
        out[k] = v
    return out


KLEIN_REF_LABELS = {'ref_cedar_crop.png': 'Cedar reference', 'ref_bark_crop.png': 'Bark reference',
                    'shape_flat_spray.png': 'Spray shape guide', 'shape_low_mounded_bush.png': 'Low-bush shape guide'}


def cmd_klein_defaults(a):
    """Per-preset default reference photo and shape guides (for the panel cards)."""
    out = {}
    for k, d in KLEIN_PRESET_DEFAULTS.items():
        e = {}
        if d.get('reference') and os.path.isfile(os.path.join(KREFS, d['reference'])):
            e['reference'] = {'path': os.path.join(KREFS, d['reference']), 'label': KLEIN_REF_LABELS.get(d['reference'], d['reference'])}
        if d.get('extraReferences'):
            e['shapes'] = [{'path': os.path.join(KREFS, x), 'label': KLEIN_REF_LABELS.get(x, x)} for x in d['extraReferences']]
        if e:
            out[k] = e
    return {'ok': True, 'presets': out}


def cmd_ref_preview(a):
    """128 px PNG thumbnail of any reference / shape image, written to outDir (the panel can only read work-dir PNGs)."""
    src = a.get('path') or ''
    if not os.path.isfile(src):
        return {'ok': False, 'error': f'missing {src}'}
    import hashlib
    os.makedirs(a['outDir'], exist_ok=True)
    dst = os.path.join(a['outDir'], hashlib.sha1(f"{src}|{os.path.getmtime(src)}".encode()).hexdigest()[:16] + '.png')
    if not os.path.isfile(dst):
        im = Image.open(src).convert('RGBA'); im.thumbnail((128, 128)); im.save(dst)
    return {'ok': True, 'png': dst}


# Mirrors SHAPE_MIN / SHAPE_MAX in TextureGenPanel.tsx: Kara's floors so every family fills >= ~5%.
# flat_spray count = branch depth (3^n lines, hangs above ~12).
SHAPEGEN_MIN = {'short_tuft': {'count': 12, 'width': 0.08}, 'tall_tuft': {'count': 12, 'width': 0.08},
                'low_bush': {'density': 60, 'count': 6, 'width': 0.3, 'height': 0.3}, 'fern': {'count': 6, 'height': 0.5, 'width': 0.3, 'density': 0.3},
                'arching_canes': {'count': 3, 'width': 0.3, 'height': 0.5, 'density': 0.3, 'curl': 0.4}, 'upright_stalk': {'count': 3, 'height': 0.6, 'density': 6},
                'flat_spray': {'count': 5, 'height': 0.22, 'width': 0.4, 'density': 0.45}}
SHAPEGEN_MAX = {'flat_spray': {'count': 8}, 'arching_canes': {'count': 5}}  # canes: count = arches (3-5)
SHAPEGEN_MAX_ALL = {'margin': 0.15, 'jitter': 0.6}  # every family (Tester's limits)
SHAPEGEN_SPARSE = 0.05
SHAPEGEN_SPARSE_FAM = {'flat_spray': 0.008, 'low_bush': 0.025, 'arching_canes': 0.03, 'upright_stalk': 0.025, 'fern': 0.03}  # Kara's per-family cutoffs


def shapegen_clamp(prm):
    fam = prm.get('family', '')
    for k, lo in SHAPEGEN_MIN.get(fam, {}).items():
        if prm.get(k) is not None:
            prm[k] = max(lo, float(prm[k]))
    for k, hi in {**SHAPEGEN_MAX_ALL, **SHAPEGEN_MAX.get(fam, {})}.items():
        if prm.get(k) is not None:
            prm[k] = min(hi, float(prm[k]))
    return prm


def cmd_shapegen(a):
    """Kara's parameterised shape-guide generator (texgen/shapegen.py). op 'defaults' -> FAMILIES;
    otherwise render params to outDir (preview) and return the PNG path + coverage. Output is white on black like klein/refs/shape_*.png."""
    import shapegen
    if a.get('op') == 'defaults':
        return {'ok': True, 'families': shapegen.FAMILIES}
    prm = dict(a.get('params') or {})
    shapegen_clamp(prm)
    cut = SHAPEGEN_SPARSE_FAM.get(prm.get('family'), SHAPEGEN_SPARSE)
    try:
        im = shapegen.generate(prm)
        cov = float(shapegen.coverage(im)); rerolled = False
        if cov < cut:  # safety net: one reroll with the next seed
            prm['seed'] = int(prm.get('seed') or 1) + 1; im = shapegen.generate(prm); cov = float(shapegen.coverage(im)); rerolled = True
    except Exception as e:
        return {'ok': False, 'error': str(e)}
    import hashlib
    os.makedirs(a['outDir'], exist_ok=True)
    dst = os.path.join(a['outDir'], 'shape_' + hashlib.sha1(json.dumps(a.get('params') or {}, sort_keys=True).encode()).hexdigest()[:12] + '.png')
    im.save(dst)
    try:  # sidecar so the generate step knows the family of a generated guide (stalk stretch, canes canvas, coverage floor)
        with open(dst + '.json', 'w', encoding='utf-8') as fh:
            json.dump({'family': prm.get('family', '')}, fh)
    except OSError:
        pass
    return {'ok': True, 'png': dst, 'coverage': round(cov, 4), 'sparse': cov < cut, 'cutoff': cut, 'rerolled': rerolled, 'seedUsed': prm.get('seed', 1), 'params': prm}


def delight(rgb, amount=1.0, sigma_frac=0.125):
    """Light de-lighting for reference-led surfaces: divide out the very-low-frequency luminance (the photo's lighting
    falloff) and keep colour and detail. amount 0 = off."""
    from scipy import ndimage as ndi
    f = rgb.astype(np.float32)
    l = f.mean(-1)
    s = max(4.0, sigma_frac * min(l.shape))
    low = ndi.gaussian_filter(l, s, mode='wrap')
    gain = (l.mean() / np.maximum(low, 1.0)) ** amount
    return np.clip(f * gain[..., None], 0, 255).astype(np.uint8)


def _letterbox(im, w, h):
    """Fit an image into w x h keeping its aspect, base on the bottom edge, padded with its corner colour."""
    sc = min(w / im.size[0], h / im.size[1])
    r = im.resize((max(1, int(im.size[0] * sc)), max(1, int(im.size[1] * sc))), Image.LANCZOS)
    out = Image.new('RGB', (w, h), tuple(int(v) for v in np.asarray(im.convert('RGB'))[0, 0]))
    out.paste(r, ((w - r.size[0]) // 2, h - r.size[1])); return out


def _klein_cached_embeds(pipe, prompt):
    """One CPU copy of this caption's Qwen embeds. A new caption replaces it."""
    import torch
    slot = getattr(pipe, "_klein_prompt_cache", None)
    if isinstance(slot, tuple) and len(slot) == 2 and slot[0] == prompt and torch.is_tensor(slot[1]):
        return slot[1]
    if not hasattr(pipe, "encode_prompt"):
        return None
    with torch.inference_mode():
        embeds, _ids = pipe.encode_prompt(prompt)
    embeds = embeds.detach()
    if embeds.device.type != "cpu":
        embeds = embeds.to("cpu")
    pipe._klein_prompt_cache = (prompt, embeds)
    return embeds


def _generate_klein(a, m):
    """Klein runner. Foliage: 512x768 canvas -> fit_card (bottom flush for planted shapes) -> outSize -> natural colour (same as SD).
    Surfaces: generated at 1024 (or 512), then ALWAYS Make tileable (blend + flatten + relax, the app default) with the
    seam score before/after and the quadrant lighting-gradient check. No negative prompt; reference via image=[ref]."""
    import torch
    a = klein_defaults(a)
    torch.cuda.reset_peak_memory_stats()
    t0 = time.time()
    d = m.get('defaults', {})
    pipe = get_klein(m)
    tile = a.get('tile', True) is not False
    foliage = not tile and bool(a.get('foliage'))
    steps = int(a.get('kleinSteps', d.get('steps', 4)))
    cfg = float(d.get('guidance', 1.0))
    seed = int(a.get('seed', 1))
    prompt = a.get('prompt', 'rounded granite cobblestones, grey and brown, tight joints, top-down orthographic view, flat even lighting')
    lk = a.get('reference', '') or []
    lk = [r for r in ([lk] if isinstance(lk, str) else list(lk)) if r and os.path.isfile(r)]
    sh = [r for r in (a.get('extraReferences') or []) if r and os.path.isfile(r)]  # shape guides (silhouette init images) after the look photo
    refs = lk + sh
    ref = refs[0] if refs else ''
    look, shape = bool(lk), bool(sh)
    if look and refs:
        prompt += KLEIN_REF_FOLIAGE if not tile else KLEIN_REF_SURFACE
    fam = shape_family(a) if shape and not tile else ''
    if fam == 'arching_canes' and not a.get('kleinCanvasUser'):
        a['kleinCanvas'] = 'wide'  # wide arching thicket on a 2:1 canvas (768x384); a tall/square canvas pushed it into a dome
    if fam == 'arching_canes' and not a.get('cropExempt'):
        a['cropExempt'] = 'bottom'  # grounded: cane tips and crown sit on the bottom edge
    if shape and not tile:
        prompt += KLEIN_REF_SHAPE_2 if look else KLEIN_REF_SHAPE_1
        if fam == 'arching_canes':
            prompt += KLEIN_REF_SHAPE_CANES
    out_size = int(a.get('outSize', 1024))
    if tile:
        gw = gh = 1024 if out_size >= 1024 else 512
    else:
        gw, gh = {'square': (512, 512), 'wide': (768, 384)}.get(a.get('kleinCanvas'), (512, 768))  # tall for upright shapes; square for low wide shrubs (salal)
    ims = []
    for r in refs:  # closed copies: no open file handles / lazy decoders kept alive between generates
        with Image.open(r) as _im:
            ims.append(_im.convert('RGB'))
    sq = float(a.get('shapeSquash') or 0)
    if sq and shape and not tile:  # squash the shape guide(s) to sq * height, bottom-aligned on the guide's own background
        for i in range(len(lk), len(ims)):
            im = ims[i]; W, H = im.size
            bg = Image.new('RGB', (W, H), tuple(int(v) for v in np.asarray(im)[0, 0]))
            bg.paste(im.resize((W, max(1, int(H * sq))), Image.LANCZOS), (0, H - max(1, int(H * sq))))
            ims[i] = bg
    if fam == 'upright_stalk' and gh > gw:  # square stalk guide stretched to the tall canvas so the stalk fills most of the frame height
        for i in range(len(lk), len(ims)):
            ims[i] = ims[i].resize((gw, gh), Image.LANCZOS)
    if fam == 'arching_canes':  # 2:1 guide drawn at the canvas size; resize only if a user guide differs
        for i in range(len(lk), len(ims)):
            if ims[i].size != (gw, gh):
                ims[i] = _letterbox(ims[i], gw, gh)
    kw = {'image': ims} if refs else {}
    kw.update(_progress_kw(pipe, steps))
    # Same caption across foliage retries. Caching the Qwen embeds skips the text-encoder
    # offload on every seed after the first; that ping-pong was a ~1.5 GB pinned-host block
    # the device cache does not return. One slot, replaced when the prompt changes.
    embed_kw = {}
    call_prompt = prompt
    try:
        cached = _klein_cached_embeds(pipe, prompt)
        if cached is not None:
            embed_kw['prompt_embeds'] = cached
            call_prompt = None
    except Exception as exc:  # noqa
        log('klein prompt cache unavailable (%s); encoding inside the pipeline' % exc)
    with torch.inference_mode():
        img = pipe(prompt=call_prompt, height=gh, width=gw, guidance_scale=cfg, num_inference_steps=steps,
                   generator=torch.Generator('cuda').manual_seed(seed), **embed_kw, **kw).images[0]
    _post_decode_free()
    rgb = np.array(img.convert('RGB'))  # own copy: the PIL output and the reference images are dropped right away
    for _im in ims:
        _im.close()
    img.close()
    del img, ims, kw
    # Do not call maybe_free_model_hooks here: the pipeline already did, and a second
    # call reinstalls CPU-offload hooks (a fresh host copy of whatever is still on GPU).
    from hostmem import park_modules
    park_modules(pipe)
    _free_cuda()
    extra = {}
    raw = None
    colour = None
    if tile:
        extra['seamBefore'] = seam_score(rgb)
        extra['gradientRaw'] = quad_gradient(rgb)
        if look and float(a.get('delight', 1.0)) > 0:  # reference-led surfaces only: the photo's lighting falloff carries over
            rgb = delight(rgb, float(a.get('delight', 1.0)))
            extra['delighted'] = True
        rgb = relax_seam(flatten_lowfreq(make_tileable_blend(rgb, 0.12), 0.5))
        extra['madeTileable'] = True
        scale = float(a.get('scale', 1.0))
        reps = max(1, min(4, round(1 / scale))) if scale < 1 else 1
        if reps > 1:
            rgb = np.tile(rgb, (reps, reps, 1))
        rgb = wrap_resize(rgb, out_size) if rgb.shape[0] != out_size else rgb
        rgb = flatten_lowfreq(rgb, 1 - float(a.get('variation', 0.6)))
    else:
        raw = rgb
        if foliage:
            if a.get('anchor') == 'left':
                rgb = fit_card_left(raw, max(raw.shape[:2]))
                if a.get('twigHide'):
                    rgb, extra['twigPct'] = hide_twig(rgb)
            else:
                rgb = fit_card(raw, max(raw.shape[:2]), bottom_flush=a.get('cropExempt') == 'bottom' or bool(a.get('bottomFlush')), trim_bottom=bool(a.get('bottomFlush')))
        rgb = np.asarray(Image.fromarray(rgb).resize((out_size, out_size), Image.LANCZOS))
        if foliage:
            rgb, colour = foliage_colour(rgb, a.get('tint') or '#3e5a2e', a.get('tintAmount', 0))
    ta = float(a.get('tintAmount', 0))
    if ta > 0 and not (not tile and a.get('foliage')):
        t = hex_rgb(a.get('tint'))
        f = rgb.astype(np.float32)
        lum = f.mean(-1, keepdims=True)
        rgb = np.clip(f * (1 - ta) + (lum / 128.0) * t * ta, 0, 255).astype(np.uint8)
    out = save(rgb, a['outDir'], a.get('name', 'albedo'))
    res = {'ok': True, 'albedo': out, 'ms': round((time.time() - t0) * 1000), 'lcm': False, 'steps': steps, 'cfg': cfg, 'size': max(gw, gh),
           'promptTokens': 0, 'negativeTokens': 0, 'truncated': False, 'model': m['id'], 'modelName': m['name'], 'reference': look, 'shapeGuide': shape, 'shapeFamily': fam, 'anchor': a.get('anchor', ''), **gpu_stats(), **extra}
    res['seam'] = seam_score(rgb)
    if tile:
        g = quad_gradient(rgb)
        res['gradient'] = g
        fail = ([] if res['seam'].get('ok') else ['seam']) + ([] if g['ok'] else ['lighting gradient'])
        res['surfaceChecks'] = {'ok': not fail, 'fail': fail, 'seamBefore': extra['seamBefore']['ratio'], 'seamAfter': res['seam']['ratio'],
                                'gradientPct': g['maxQuadDiffPct'], 'gradientRawPct': extra['gradientRaw']['maxQuadDiffPct']}
    if raw is not None:
        res['raw'] = save(raw, a['outDir'], a.get('name', 'albedo') + '_raw')
        res['canvas'] = [int(raw.shape[1]), int(raw.shape[0])]
    if colour:
        res['colour'] = colour
    log(f"klein generate seed={seed} tile={tile} ref={os.path.basename(lk[0]) if lk else 'none'} shape={','.join(os.path.basename(x) for x in sh) or 'none'} steps={steps} peak={res.get('peakVramMB')}MB reserved={res.get('peakReservedMB')}MB {res['ms']}ms")
    return res


def _moss_ram_refusal():
    """None when MOSS-Image may load, otherwise a refusal dict. Nothing is loaded."""
    try:
        import psutil
        from moss.modes import moss_ram_status
        vm = psutil.virtual_memory()
    except Exception:
        return None
    ram = moss_ram_status(vm.total, vm.available, loaded=_moss is not None)
    if ram['block']:
        return {'ok': False, 'error': '%s. %s' % (NO_FIT_MSG, ram['reason']), 'ramCheck': ram}
    return None


def _download_moss_encoder(m):
    """Fetch only the W4A8 text encoder into the configured models folder."""
    refused = _moss_ram_refusal()
    if refused:
        return refused
    from moss.paths import resolve_moss_weights
    paths = resolve_moss_weights(m)
    if paths['textEncoder']:
        return {'ok': True, 'installed': True, 'path': paths['textEncoder']}
    root = (paths['roots'] or [''])[0]
    if not root or not os.path.isdir(root):
        return {'ok': False, 'error': 'Set the ComfyUI models folder in Settings before downloading MOSS weights.'}
    running = _dl.get(m['id'])
    if running is not None and running.poll() is None:
        return {'ok': True, 'running': True}
    env = dict(os.environ)
    env.update(HF_HOME=os.path.join(root, '.hf-home'), HF_HUB_CACHE=os.path.join(root, '.hf-home', 'hub'), HF_HUB_OFFLINE='0', PYTHONUNBUFFERED='1')
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    errf = open(os.path.join(HERE, f".download_{m['id']}.log"), 'a', encoding='utf-8')
    _dl[m['id']] = subprocess.Popen([sys.executable, os.path.join(HERE, 'moss', 'download_encoder.py'), root], cwd=HERE, env=env,
                                    stdin=subprocess.DEVNULL, stdout=errf, stderr=errf, creationflags=flags)
    log(f"moss encoder download started pid={_dl[m['id']].pid}")
    return {'ok': True, 'running': True, 'pid': _dl[m['id']].pid}


def _download_moss_lora(m):
    """Fetch the 8-step DMD LoRA into the configured ComfyUI models folder."""
    from moss.paths import resolve_moss_lora, resolve_moss_weights
    found = resolve_moss_lora(m)
    if found:
        return {'ok': True, 'installed': True, 'path': found}
    refused = _moss_ram_refusal()
    if refused:
        return refused
    paths = resolve_moss_weights(m)
    root = (paths['roots'] or [''])[0]
    if not root or not os.path.isdir(root):
        return {'ok': False, 'error': 'Set the ComfyUI models folder in Settings before downloading the DMD LoRA.'}
    key = m['id'] + '-dmd'
    running = _dl.get(key)
    if running is not None and running.poll() is None:
        return {'ok': True, 'running': True}
    env = dict(os.environ)
    env.update(HF_HOME=os.path.join(root, '.hf-home'), HF_HUB_CACHE=os.path.join(root, '.hf-home', 'hub'),
               HUGGINGFACE_HUB_CACHE=os.path.join(root, '.hf-home', 'hub'), TRANSFORMERS_CACHE=os.path.join(root, '.hf-home', 'transformers'),
               HF_HUB_DISABLE_TELEMETRY='1', HF_HUB_OFFLINE='0', PYTHONUNBUFFERED='1')
    progress = os.path.join(MODELS, f'.download_{key}.json')
    try:
        json.dump({'state': 'starting', 'bytes': 0, 'total': 1189176800, 'pct': 0, 'error': None}, open(progress, 'w', encoding='utf-8'))
    except Exception:  # noqa
        pass
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    errf = open(os.path.join(HERE, f'.download_{key}.log'), 'a', encoding='utf-8')
    _dl[key] = subprocess.Popen([sys.executable, os.path.join(HERE, 'moss', 'download_lora.py'), root, progress], cwd=HERE, env=env,
                                stdin=subprocess.DEVNULL, stdout=errf, stderr=errf, creationflags=flags)
    log(f"moss dmd lora download started pid={_dl[key].pid}")
    return {'ok': True, 'running': True, 'pid': _dl[key].pid}


def _generate_moss(a, m):
    """MOSS-Image runner. Prompt Rewriter is opt-in. Encoder and DiT take turns on the GPU. Surfaces match Klein's tileable checks; foliage does not tile."""
    global _moss, _moss_id
    import torch
    _unload_klein()
    _unload_sd()
    from moss.ram_preflight import resolve_sample_flags
    enhancer, reference = resolve_sample_flags(a.get('enhancer'), a.get('reference'))
    from moss.paths import resolve_moss_lora, resolve_moss_weights
    from moss.loader import sample_moss
    paths = resolve_moss_weights(m)
    lora_path = resolve_moss_lora(m)
    missing = [key for key in ('transformer', 'vae', 'textEncoder', 'tokenizer') if not paths[key]]
    if missing:
        raise RuntimeError('MOSS-Image is missing %s under %s' % (', '.join(missing), ', '.join(paths['roots'])))
    torch.cuda.reset_peak_memory_stats()
    t0 = time.time()
    d = m.get('defaults', {})
    steps = int(a.get('mossSteps', d.get('steps', 20)))
    cfg = float(a.get('mossGuidance', d.get('guidance', 3.0)))
    dit_mode = a.get('ditMode') or d.get('ditMode') or 'auto'
    rewriter_mode = a.get('rewriterMode') or a.get('rewriter_mode') or d.get('rewriterMode') or 'auto'
    schedule = a.get('mossSchedule') or a.get('schedule') or d.get('schedule') or 'standard'
    seed = int(a.get('seed', 1))
    tile = a.get('tile', True) is not False
    foliage = not tile and bool(a.get('foliage'))
    out_size = int(a.get('outSize', 1024))
    if tile:
        req = int(a.get('mossSize') or a.get('size') or 512)
        gw = gh = 1024 if req >= 1024 else 512
    else:
        gw, gh = {'square': (512, 512), 'wide': (768, 384)}.get(a.get('kleinCanvas'), (512, 768))
    vae_config = os.path.join(HERE, 'models', 'flux2-klein-4b', 'vae')
    prompt = a.get('prompt', 'tree bark texture, flat even light')
    negative = (a.get('negative') or '').strip()
    pipe, img, stages = sample_moss(paths, prompt, gh, gw, steps, cfg, seed, vae_config, negative=negative, device='cuda', pipe=_moss, dit_mode=dit_mode, schedule=schedule, lora_path=lora_path, enhancer=enhancer, reference=reference, rewriter_mode=rewriter_mode, foliage=foliage, keep_loaded=a.get('keepLoaded', True) is not False)
    steps = int(stages.get('steps', steps))
    cfg = float(stages.get('guidance', cfg))
    _moss, _moss_id = pipe, m['id']
    from hostmem import park_modules
    park_modules(pipe)
    _free_cuda()
    rgb = np.array(img.convert('RGB'))
    img.close()
    extra = {'moss': stages}
    raw = None
    colour = None
    if tile:
        extra['seamBefore'] = seam_score(rgb)
        extra['gradientRaw'] = quad_gradient(rgb)
        rgb = relax_seam(flatten_lowfreq(make_tileable_blend(rgb, 0.12), 0.5))
        extra['madeTileable'] = True
        scale = float(a.get('scale', 1.0))
        reps = max(1, min(4, round(1 / scale))) if scale < 1 else 1
        if reps > 1:
            rgb = np.tile(rgb, (reps, reps, 1))
        rgb = wrap_resize(rgb, out_size) if rgb.shape[0] != out_size else rgb
        rgb = flatten_lowfreq(rgb, 1 - float(a.get('variation', 0.6)))
    else:
        raw = rgb
        if foliage:
            if a.get('anchor') == 'left':
                rgb = fit_card_left(raw, max(raw.shape[:2]))
            else:
                rgb = fit_card(raw, max(raw.shape[:2]), bottom_flush=a.get('cropExempt') == 'bottom' or bool(a.get('bottomFlush')), trim_bottom=bool(a.get('bottomFlush')))
        rgb = np.asarray(Image.fromarray(rgb).resize((out_size, out_size), Image.LANCZOS))
        if foliage:
            rgb, colour = foliage_colour(rgb, a.get('tint') or '#3e5a2e', a.get('tintAmount', 0))
    ta = float(a.get('tintAmount', 0))
    if ta > 0 and not (not tile and a.get('foliage')):
        t = hex_rgb(a.get('tint'))
        f = rgb.astype(np.float32)
        lum = f.mean(-1, keepdims=True)
        rgb = np.clip(f * (1 - ta) + (lum / 128.0) * t * ta, 0, 255).astype(np.uint8)
    out = save(rgb, a['outDir'], a.get('name', 'albedo'))
    res = {'ok': True, 'albedo': out, 'ms': round((time.time() - t0) * 1000), 'lcm': False, 'steps': steps, 'cfg': cfg, 'size': max(gw, gh),
           'promptTokens': 0, 'negativeTokens': 0, 'truncated': False, 'model': m['id'], 'modelName': m['name'], 'reference': bool(stages.get('reference')),
           'enhancer': bool(stages.get('enhancer')), 'rewrittenPrompt': stages.get('rewrittenPrompt') or '',
           'embedCache': stages.get('embedCache') or '',
           'offload': stages.get('offload'), 'ditMode': stages.get('ditMode'), 'ditRequested': stages.get('ditRequested'),
           'schedule': stages.get('schedule'), 'scheduleFallback': stages.get('scheduleFallback') or '', 'lora': stages.get('lora'), **gpu_stats(), **extra}
    res['seam'] = seam_score(rgb)
    if tile:
        g = quad_gradient(rgb)
        res['gradient'] = g
        fail = ([] if res['seam'].get('ok') else ['seam']) + ([] if g['ok'] else ['lighting gradient'])
        res['surfaceChecks'] = {'ok': not fail, 'fail': fail, 'seamBefore': extra['seamBefore']['ratio'], 'seamAfter': res['seam']['ratio'],
                                'gradientPct': g['maxQuadDiffPct'], 'gradientRawPct': extra['gradientRaw']['maxQuadDiffPct']}
    if raw is not None:
        res['raw'] = save(raw, a['outDir'], a.get('name', 'albedo') + '_raw')
        res['canvas'] = [int(raw.shape[1]), int(raw.shape[0])]
    if colour:
        res['colour'] = colour
    log(
        "moss stages cache=%s encode=%ss ditPark=%ss ditMove=%ss diffusion=%ss decode=%ss sample=%ss "
        "enhancer=%s reference=%s rewriter=%s"
        % (
            stages.get('embedCache') or '',
            stages.get('encodeS'), stages.get('ditParkS'), stages.get('ditMoveS'),
            stages.get('diffusionS'), stages.get('decodeS'), stages.get('sampleS'),
            bool(stages.get('enhancer')), bool(stages.get('reference')), stages.get('rewriterMode'),
        )
    )
    rr = stages.get('rewriterRss')
    if rr:
        log('debug rewriter rss before=%.3fGB after=%.3fGB reused=%s freed=%s' % (
            (rr.get('before') or 0) / 2 ** 30, (rr.get('after') or 0) / 2 ** 30,
            'true' if rr.get('reused') else 'false', 'true' if rr.get('freed') else 'false'))
    log(f"moss generate seed={seed} tile={tile} offload={stages.get('offload')} schedule={stages.get('schedule')} encoder={stages.get('encoder')} enhancer={bool(stages.get('enhancer'))} rewriter={stages.get('rewriterMode')} reference={bool(stages.get('reference'))} steps={steps} cfg={cfg} peak={res.get('peakVramMB')}MB reserved={res.get('peakReservedMB')}MB ram={stages.get('ramAfterSample', {}).get('usedPct')}% {res['ms']}ms")
    return res


RUNNERS = {'sd15': None, 'klein': _generate_klein, 'moss': _generate_moss}  # None = the built-in SD1.5 path in _generate_once


def _dir_bytes(p):
    n = 0
    for root, _, files in os.walk(p):
        for f in files:
            try:
                n += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return n


def _dl_progress(mid):
    f = os.path.join(MODELS, f'.download_{mid}.json')
    if not os.path.isfile(f):
        return None
    try:
        with open(f) as fh:
            st = json.load(fh)
    except Exception:  # noqa  (being rewritten)
        return None
    proc = _dl.get(mid)
    running = proc is not None and proc.poll() is None
    st['running'] = running
    if st.get('state') in ('starting', 'downloading') and not running and time.time() - os.path.getmtime(f) > 10:
        st['state'] = 'interrupted'  # app closed mid-download: Download resumes it
    return st


def cmd_models(a):
    reg = load_registry()
    out = []
    for m in reg['models']:
        if m.get('weights'):
            from moss.paths import moss_bytes, resolve_moss_weights
            paths = resolve_moss_weights(m)
            d = paths['root']
            disk = moss_bytes(m)
        else:
            d = model_dir(m)
            disk = _dir_bytes(d) if os.path.isdir(d) else 0
        item = dict(m, installed=model_installed(m), runnerOk=m['runner'] in RUNNERS, diskBytes=disk,
                    installDir=d, download=_dl_progress(m['id']), loaded=(m['id'] == _klein_id) or (m['id'] == _moss_id) or (m['runner'] == 'sd15' and _pipe is not None))
        if m.get('runner') == 'moss':
            from moss.modes import moss_ram_status
            from moss.paths import resolve_moss_lora
            lora_path = resolve_moss_lora(m)
            item['loraInstalled'] = bool(lora_path)
            item['loraPath'] = lora_path
            item['loraDownload'] = _dl_progress(m['id'] + '-dmd')
            try:
                import psutil
                vm = psutil.virtual_memory()
                item['ramCheck'] = moss_ram_status(vm.total, vm.available, loaded=bool(item['loaded']))
            except Exception:
                item['ramCheck'] = None
        out.append(item)
    return {'ok': True, 'useCases': reg.get('useCases', {}), 'models': out, 'registry': REGISTRY}


def cmd_model_download(a):
    m = model_entry(a.get('id', ''))
    if m is None:
        return {'ok': False, 'error': f"unknown model {a.get('id')}"}
    if m.get('weights'):
        if a.get('part') in ('dmd-lora', 'lora', 'dmd'):
            return _download_moss_lora(m)
        return _download_moss_encoder(m)
    if (m.get('source') or {}).get('type') != 'hf':
        return {'ok': False, 'error': f"{m['name']} has no download source"}
    p = _dl.get(m['id'])
    if p is not None and p.poll() is None:
        return {'ok': True, 'running': True}
    env = dict(os.environ, HF_HUB_OFFLINE='0', PYTHONUNBUFFERED='1')
    os.makedirs(MODELS, exist_ok=True)
    errf = open(os.path.join(MODELS, f".download_{m['id']}.log"), 'a', encoding='utf-8')
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    _dl[m['id']] = subprocess.Popen([sys.executable, os.path.join(HERE, 'model_download.py'), m['id']], cwd=HERE, env=env,
                                    stdin=subprocess.DEVNULL, stdout=errf, stderr=errf, creationflags=flags)
    log(f"download started {m['id']} pid={_dl[m['id']].pid}")
    return {'ok': True, 'running': True, 'pid': _dl[m['id']].pid}


def cmd_model_cancel(a):
    p = _dl.get(a.get('id', ''))
    if p is None or p.poll() is not None:
        return {'ok': True, 'running': False}
    p.terminate()
    try:
        p.wait(10)
    except Exception:  # noqa
        p.kill()
    f = os.path.join(MODELS, f".download_{a['id']}.json")
    try:
        st = json.load(open(f))
        st.update(state='cancelled')
        json.dump(st, open(f, 'w'))
    except Exception:  # noqa
        pass
    return {'ok': True, 'running': False}


def cmd_model_remove(a):
    """Deletes the model folder. Only for removable entries, only inside texgen/models, only with confirm=True (UI asks first)."""
    m = model_entry(a.get('id', ''))
    if m is None:
        return {'ok': False, 'error': f"unknown model {a.get('id')}"}
    if a.get('confirm') is not True:
        return {'ok': False, 'error': 'confirm required'}
    if not m.get('removable', False):
        return {'ok': False, 'error': f"{m['name']} is required by the generator and can't be removed here"}
    p = _dl.get(m['id'])
    if p is not None and p.poll() is None:
        return {'ok': False, 'error': 'download running: cancel it first'}
    d = model_dir(m)
    root = os.path.normpath(MODELS)
    if os.path.dirname(d) != root or d == root:
        return {'ok': False, 'error': f'refusing to remove {d} (not a folder directly inside texgen/models)'}
    if m['id'] == _klein_id:
        _unload_klein()
    if m['id'] == _moss_id:
        _unload_moss()
    freed = _dir_bytes(d) if os.path.isdir(d) else 0
    if os.path.isdir(d):
        shutil.rmtree(d)
    for suf in ('.json', '.log'):
        f = os.path.join(MODELS, f".download_{m['id']}{suf}")
        if os.path.isfile(f):
            os.remove(f)
    log(f"removed model {m['id']} {freed} bytes")
    return {'ok': True, 'freedBytes': freed}


NEG_T = ('perspective, horizon, sky, vanishing point, depth of field, blur, shadows, harsh light, specular highlights, vignette, '
         'border, frame, text, watermark, logo, signature, people, objects, centered composition, seam, lowres, jpeg artifacts')


def count_tokens(pipe, text):
    """CLIP tokens excluding BOS/EOS; SD1.5 reads 75 (77 with BOS/EOS), the rest is truncated by diffusers."""
    return len(pipe.tokenizer(text, truncation=False).input_ids) - 2


def hex_rgb(h):
    h = (h or '#808080').lstrip('#')
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], np.float32)


def flatten_lowfreq(rgb, amount):
    """Remove large-scale brightness/colour drift (amount 0..1)."""
    if amount <= 0:
        return rgb
    f = rgb.astype(np.float32)
    low = gblur(f, f.shape[0] / 8)
    mean = f.reshape(-1, 3).mean(0)
    return np.clip(f - (low - mean) * amount, 0, 255).astype(np.uint8)


def _rgb2hsv(f):
    f = f / 255.0
    mx = f.max(-1); mn = f.min(-1); d = mx - mn
    r, g, b = f[..., 0], f[..., 1], f[..., 2]
    dd = np.maximum(d, 1e-6)
    h = np.where(mx == r, ((g - b) / dd) % 6, np.where(mx == g, (b - r) / dd + 2, (r - g) / dd + 4)) * 60
    h = np.where(d < 1e-6, 0, h)
    return h, np.where(mx > 1e-6, d / np.maximum(mx, 1e-6), 0), mx


def _hsv2rgb(h, s, v):
    c = v * s; hp = (h % 360) / 60; x = c * (1 - np.abs(hp % 2 - 1)); z = np.zeros_like(h)
    i = np.floor(hp).astype(int) % 6
    rgb = np.select([i[..., None] == k for k in range(6)],
                    [np.stack(t, -1) for t in ((c, x, z), (x, c, z), (z, c, x), (z, x, c), (x, z, c), (c, z, x))])
    return np.clip((rgb + (v - c)[..., None]) * 255, 0, 255)


def skin_mask(f, fg, h, sat, v):
    """Hue-aware skin check (a hand or finger in the shot). A pixel counts only if it is in the skin band (hue 8-32, moderate
    saturation, bright enough, R > G > B with a clear R-B gap) AND sits in a thick compact blob (fingers/palms; thin brown twigs,
    stems, midribs and red leaf edges drop out), AND the blob is not just the plant's own warm colour: blobs whose hue
    distribution matches the plant's dominant non-green hue (red-leaf / bronze presets) are ignored when that warm hue is
    spread over the whole plant rather than one lump."""
    from scipy import ndimage as ndi
    band = fg & (h >= 8) & (h <= 32) & (sat >= 0.2) & (sat <= 0.55) & (v >= 0.45) & (f[..., 0] > f[..., 1]) & (f[..., 1] > f[..., 2]) & ((f[..., 0] - f[..., 2]) > 30)
    if not band.any():
        return band
    k = max(2, int(round(min(f.shape[:2]) / 170)))  # ~3 px at 512, 6 px at 1024: a finger is far thicker
    thick = ndi.binary_opening(band, structure=np.ones((3, 3), bool), iterations=k)
    lab, n = ndi.label(thick)
    if not n:
        return thick
    sizes = ndi.sum(thick, lab, range(1, n + 1))
    fga = max(1, int(fg.sum()))
    keep = np.zeros(n + 1, bool)
    for i, sz in enumerate(sizes, 1):
        if sz < 0.002 * fga:
            continue  # specks: berries, flower centres, bud tips
        keep[i] = True
    out = keep[lab]
    # warm plant: if the band covers many separate blobs spread across the plant (bronze leaves, red stems), it is plant colour
    if n >= 6 and band.sum() > 0.04 * fga and out.sum() < 0.5 * band.sum():
        return np.zeros_like(out)
    return out


def foliage_leaf_mask(rgb):
    """Colour-based eligibility, not semantic segmentation: only visibly green foliage is recoloured.
    Preserve neutrals (white/cream blooms, grey wood) and non-green flowers/fruit/wood.
    Low saturation green is included, but a neutral with a tiny green cast is not.
    """
    f = rgb.astype(np.float32)
    h, sat, v = _rgb2hsv(f)
    return ((h >= 55) & (h <= 175) & (sat >= 0.06) & (v > 0.04)
            & (f[..., 1] - f[..., 0] > 2) & (f[..., 1] - f[..., 2] > 2))


def foliage_colour(rgb, palette, tint_amount=0):
    """Shared Klein/SD foliage finish: palette correction and optional tint use the original green mask."""
    leaves = foliage_leaf_mask(rgb)
    out, stats = natural_colour(rgb, palette, skin_v2=True)
    amount = max(0.0, min(1.0, float(tint_amount)))
    if amount > 0:
        f = out.astype(np.float32)
        lum = f.mean(-1, keepdims=True)
        tinted = np.clip(f * (1 - amount) + (lum / 128.0) * hex_rgb(palette) * amount, 0, 255).astype(np.uint8)
        out = np.where(leaves[..., None], tinted, out)
    stats['leafTintPct'] = round(float(leaves.mean()) * 100, 2)
    return out, stats


def natural_colour(rgb, palette='#3e5a2e', hue_win=28.0, sat_max=0.62, skin_v2=False):
    """Foliage cards: pull hue toward the preset palette (within +-hue_win deg), clamp saturation, and recolour pink/magenta
    artefacts within the eligible green mask. Non-green flowers, wood and backdrop pixels are preserved."""
    from scipy import ndimage as ndi
    f = rgb.astype(np.float32)
    h_, w_ = f.shape[:2]
    r = max(4, h_ // 64)
    ring = np.zeros((h_, w_), bool); ring[:r] = ring[-r:] = True; ring[:, :r] = ring[:, -r:] = True
    bgc = np.median(f[ring], 0)
    fg = np.linalg.norm(f - bgc, axis=-1) > 40
    fg = ndi.binary_opening(fg, iterations=1)
    pr = np.array(hex_rgb(palette), np.float32)[None, None]
    ph, ps, _ = _rgb2hsv(pr); ph = float(ph[0, 0])
    h, sat, v = _rgb2hsv(f)
    dh = (h - ph + 180) % 360 - 180
    # Accent colours (flowers, berries, red stems: hue more than 2*hue_win from the palette) keep their own hue and
    # saturation; only foliage-hued texels are pulled toward the palette. Pink/magenta texels are recoloured only when
    # they are a small share of the plant (thin Klein stem/midrib artefacts), never when they are the flowers (fireweed).
    pink = (h >= 260) & (h <= 345) & (sat > 0.15)
    accent = (np.abs(dh) > 2 * hue_win) & (sat > 0.2)
    if fg.any() and float(pink[fg].mean()) > 0.03:
        pink = np.zeros_like(pink)
    accent &= ~pink
    h2 = np.where(pink, ph, np.where(accent, h, ph + np.clip(dh, -hue_win, hue_win)))
    s2 = np.where(accent, np.minimum(sat, 0.95), np.minimum(np.where(pink, sat * 0.5, sat), sat_max))
    _, _, pv = _rgb2hsv(pr)
    cap = max(0.6, min(0.85, float(pv[0, 0]) * 1.9))  # soft knee on value: neon / blown highlights come back to leaf brightness
    v2 = np.where(v > cap, cap + (v - cap) * 0.35, v)
    out = _hsv2rgb(h2, s2, v2)
    # Never bleed palette correction into flowers, wood or the backdrop.
    leaves = foliage_leaf_mask(rgb) & fg
    wgt = (ndi.gaussian_filter(leaves.astype(np.float32), 1.0) * leaves)[..., None]
    skin_old = fg & (h >= 5) & (h <= 35) & (sat >= 0.15) & (sat <= 0.6) & (v >= 0.35) & (f[..., 0] > f[..., 1]) & (f[..., 1] > f[..., 2])
    skin = skin_mask(f, fg, h, sat, v) if skin_v2 else skin_old  # hue-aware check: Klein runner (SD 1.5 keeps the legacy check)
    stats = {'skinPct': round(float(skin[fg].mean() * 100), 2) if fg.any() else 0.0, 'skinPctLegacy': round(float(skin_old[fg].mean() * 100), 2) if fg.any() else 0.0, 'satP95Before': round(float(np.percentile(sat[fg], 95)), 3) if fg.any() else 0.0,
             'pinkPct': round(float(pink[fg].mean() * 100), 2) if fg.any() else 0.0, 'accentPct': round(float(accent[fg].mean() * 100), 2) if fg.any() else 0.0}
    res = np.clip(f * (1 - wgt) + out * wgt, 0, 255).astype(np.uint8)
    _, s3, _ = _rgb2hsv(res.astype(np.float32))
    stats['satP95After'] = round(float(np.percentile(s3[fg], 95)), 3) if fg.any() else 0.0
    return res, stats


def _generate_once(a):
    m = resolve_model(a)
    if RUNNERS[m['runner']] is not None:
        return RUNNERS[m['runner']](a, m)
    _unload_klein()
    import torch
    torch.cuda.reset_peak_memory_stats()
    t0 = time.time()
    lcm = bool(a.get('lcm', False)) and os.path.isfile(os.path.join(LCM_DIR, 'pytorch_lora_weights.safetensors'))
    pipe = get_pipe(lcm)
    # tile=False (foliage cards): plain zero padding so the subject sits on a plain background instead of wrapping
    tile = a.get('tile', True) is not False
    set_circular(pipe.unet, 'circular' if tile else 'zeros')
    set_circular(pipe.vae, 'circular' if tile else 'zeros')
    size = int(a.get('size', 512))
    steps = int(a.get('steps', 6 if lcm else 25))
    cfg = float(a.get('cfg', 1.5 if lcm else 6.5))
    g = torch.Generator('cuda').manual_seed(int(a.get('seed', 1)))
    # defaults per SD15-Texture-Foliage-Prompting-Guide: tag prompts, subject first, NEG-T, DPM++ 2M Karras 25 steps CFG 6.5, 512
    prompt = a.get('prompt', 'rounded granite cobblestones, grey and brown, tight joints, seamless tileable texture, top-down orthographic view, flat even lighting, no shadows, high detail, sharp focus, photographic texture')
    neg = a.get('negative', NEG_T)
    if size not in (512, 768):
        size = 512  # SD1.5 native; above 768 duplicates content
    tall = not tile and a.get('canvas') == 'tall'
    gw, gh = (512, 768) if tall else (size, size)
    ptok, ntok = count_tokens(pipe, prompt), count_tokens(pipe, neg)
    res_sil = None
    res_sil_card = None
    sil_name = '' if tile else a.get('silhouette', '')
    ref = '' if tile else a.get('reference', '')
    kw = {}
    gp = _guided_pipe(pipe, bool(sil_name), ref)  # loads/unloads outside inference_mode
    with torch.inference_mode():
        if ref:
            gp.set_ip_adapter_scale(float(a.get('ipaScale', 0.6)))
            kw['ip_adapter_image'] = Image.open(ref).convert('RGB')
        if sil_name:
            gw, gh = (512, 768) if (tall or sil_is_tall(sil_name)) else (512, 512)  # 512x512 PNG placed base-down, never stretched  # canvas follows the shape
            smask = silhouette(sil_name, gw, gh, int(a.get('seed', 1)))
            kw.update(image=sil_control(smask, (_sil_entry(sil_name) or {}).get('controlMode', 'outline')), controlnet_conditioning_scale=float(a.get('cnStrength', (_sil_entry(sil_name) or {}).get('strength', CN_DEFAULT))))
            res_sil = smask
        img = gp(prompt, negative_prompt=neg, num_inference_steps=steps, guidance_scale=cfg, height=gh, width=gw, generator=g, **kw).images[0]
    _post_decode_free()
    rgb = np.array(img.convert('RGB'))  # own copy, then drop the PIL output and per-call kwargs (control / IP-Adapter images)
    img.close()
    for _v in (kw or {}).values():
        if hasattr(_v, 'close'):
            try:
                _v.close()
            except Exception:  # noqa
                pass
    del img, kw, g
    try:  # SD stays resident on the GPU. Offload hooks, if any, only drop the last module's activations.
        gp.maybe_free_model_hooks()
    except Exception:  # noqa
        pass
    # scale: repeat the tile n x n (scale < 1 = smaller features); always stays tileable
    scale = float(a.get('scale', 1.0)) if tile else 1.0
    reps = max(1, min(4, round(1 / scale))) if scale < 1 else 1
    if reps > 1:
        rgb = np.tile(rgb, (reps, reps, 1))
    out_size = int(a.get('outSize', 1024))
    raw = None
    if not tile and a.get('foliage'):
        raw = rgb
        sil_bottom = bool(a.get('silhouette')) and (_sil_entry(a.get('silhouette')) or {}).get('anchor', 'bottom') == 'bottom'
        flush = a.get('cropExempt') == 'bottom' or sil_bottom
        rgb = fit_card(raw, max(raw.shape[:2]), bottom_flush=flush)
        if res_sil is not None:  # same transform for the shape, in card space (for the optional cut-to-shape matte)
            res_sil_card = fit_card(np.stack([res_sil.astype(np.uint8) * 255] * 3, -1), max(raw.shape[:2]), bottom_flush=flush, bgc=np.zeros(3))[..., 0] > 127
    # upscale (512/768 -> outSize) with Lanczos; wrap-aware for tileable textures
    rgb = wrap_resize(rgb, out_size) if tile else np.asarray(Image.fromarray(rgb).resize((out_size, out_size), Image.LANCZOS))
    # variation: 1 = keep the model's large-scale variation, 0 = flatten it
    if tile:
        rgb = flatten_lowfreq(rgb, 1 - float(a.get('variation', 0.6)))
    colour = None
    if not tile and a.get('foliage'):
        rgb, colour = foliage_colour(rgb, a.get('tint') or '#3e5a2e', a.get('tintAmount', 0))
    ta = float(a.get('tintAmount', 0))
    if ta > 0 and not (not tile and a.get('foliage')):
        t = hex_rgb(a.get('tint'))
        f = rgb.astype(np.float32)
        lum = f.mean(-1, keepdims=True)
        rgb = np.clip(f * (1 - ta) + (lum / 128.0) * t * ta, 0, 255).astype(np.uint8)
    out = save(rgb, a['outDir'], a.get('name', 'albedo'))
    res = {'ok': True, 'albedo': out, 'ms': round((time.time() - t0) * 1000), 'lcm': lcm, 'steps': steps, 'cfg': cfg, 'size': size,
           'promptTokens': ptok, 'negativeTokens': ntok, 'truncated': ptok > 75 or ntok > 75, **gpu_stats()}
    res['seam'] = seam_score(rgb)
    if raw is not None:
        res['raw'] = save(raw, a['outDir'], a.get('name', 'albedo') + '_raw')
        res['canvas'] = [int(raw.shape[1]), int(raw.shape[0])]
    if res_sil is not None:
        res['silhouette'] = save(res_sil.astype(np.uint8) * 255, a['outDir'], a.get('name', 'albedo') + '_sil')
        res['silhouetteName'] = sil_name
        res['silhouetteCard'] = save(res_sil_card.astype(np.uint8) * 255, a['outDir'], a.get('name', 'albedo') + '_silcard')
    if colour:
        res['colour'] = colour
    log(f"generate seed={a.get('seed')} lcm={lcm} steps={steps} peak={res.get('peakVramMB')}MB reserved={res.get('peakReservedMB')}MB {res['ms']}ms")
    return res


def _touching(a8, exempt):
    v = a8 >= 128
    sides = {'top': v[:2].any(0).mean(), 'bottom': v[-2:].any(0).mean(), 'left': v[:, :2].any(1).mean(), 'right': v[:, -2:].any(1).mean()}
    sides = {k: float(x * 100) for k, x in sides.items()}
    if exempt == 'bottom':
        sides.pop('bottom')
    elif exempt == 'one' and sides:
        sides.pop(max(sides, key=sides.get))
    return {k: round(x, 1) for k, x in sides.items() if x > 2.0}


STEM_EDGE_MAX = float(os.environ.get('TEXGEN_STEM_EDGE_PCT', '8.0'))  # one narrow crossing = the branch's cut stem


def _stem_edge(touch):
    """A single edge touched by a narrow run (<= STEM_EDGE_MAX % of that edge) is the cut stem of a branch card, not a crop."""
    if len(touch) == 1:
        (side, pct), = touch.items()
        if pct <= STEM_EDGE_MAX:
            return side
    return ''


def _card_check(a, res):
    """Card check = cleanup on the fitted card + tip-crop check on the raw generated canvas (the fitted card always has a margin)."""
    ab, an, asf, mt = float(a.get('alphaBg', 0.5)), float(a.get('alphaNoise', 0.5)), float(a.get('alphaSoft', 0.5)), a.get('matte', 'key')
    card, chk = alpha_cleanup(load_rgba(res['albedo']['png']), ab, an, asf, mt, int(a.get('alphaOut', 512)), a.get('backdrop'), a.get('cropExempt', ''), a.get('shape', ''),
                              repair=str(res.get('model', '')).startswith('flux2-klein'), cov_min=COV_MIN_FAM.get(shape_family(a)))
    chk['coverageMin'] = COV_MIN_FAM.get(shape_family(a), COV_MIN)
    if a.get('silCut') and res.get('silhouetteCard'):
        card, sc = sil_cut(card, load_rgba(res['silhouetteCard']['png'])[..., 0] > 127, float(a.get('silGrow', SIL_GROW)))
        chk.update(sc)
        if sc['shapeCutPct'] > SHAPE_CUT_MAX:
            chk['fail'].append('shape cut')
    chk['cardSize'] = list(card.shape[:2])
    touch = {}
    if res.get('raw'):
        rc, _ = alpha_cleanup(load_rgba(res['raw']['png']), ab, an, asf, mt, 384, a.get('backdrop'), a.get('cropExempt', ''))
        ex = a.get('cropExempt', '') or ('bottom' if a.get('silhouette') else '')  # silhouette bases sit on the bottom edge
        touch = _touching(rc[..., 3], ex)
    stem = _stem_edge(touch)
    if stem:
        chk['stemEdge'] = stem
        touch = {}
    chk['tipsTouch'] = touch
    if res.get('silhouette') and res.get('raw'):
        iou, stray, holes = sil_match(rc[..., 3], load_rgba(res['silhouette']['png'])[..., 0] > 127)
        chk.update(silIoU=iou, silStrayPct=stray, silHolePct=holes)
        if iou < SIL_IOU_MIN or stray > SIL_STRAY_MAX or holes > SIL_HOLE_MAX:
            chk['fail'].append('silhouette mismatch')
    chk['fail'] = [f for f in chk['fail'] if f != 'cropped'] + (['cropped'] if touch or (chk.get('cropPct', 0) > 2.0 and not stem) else [])
    skin = (res.get('colour') or {}).get('skinPct', 0)
    chk['skinPct'] = skin
    if skin > float(a.get('skinMax', SKIN_MAX)):  # species-aware: red-tinted presets (oregon grape) pass a higher limit
        chk['fail'].append('skin tones')
    chk['ok'] = not chk['fail']
    return chk


def _rss():
    try:
        import psutil
        return psutil.Process().memory_info().rss
    except Exception:
        return 0


GEN_GROW_MIN = 1.6 * 2 ** 30  # measured per-generate growth of the service with Klein resident (QA 10:21 build)
_last_grow = 0.0


# Job progress for the status bar (read by the memory-file thread; written from the serve loop only).
_job = None


def _step_cb(pipe, i, t, kw):
    j = _job
    if j is not None:
        j['step'] = i + 1
        j['state'] = 'generating'
    global _LOAD_SETTLE, _ATTEMPT_PEAK
    if _LOAD_SETTLE:  # cold start: paging the weights in before step 1 is load, not an attempt peak
        _LOAD_SETTLE = False
        _ATTEMPT_PEAK = _rss()
    else:
        _note_peak()
    return kw


def _progress_kw(pipe, steps):
    """diffusers callback_on_step_end when the pipeline has it (cheap), else nothing: the bar then shows 'Generating...'."""
    try:
        import inspect
        if 'callback_on_step_end' not in inspect.signature(pipe.__call__).parameters:
            return {}
    except Exception:  # noqa
        return {}
    if _job is not None:
        _job.update(step=0, total=int(steps), tStep=time.time())
    return {'callback_on_step_end': _step_cb}


def _mem_file_loop(path):
    """Every second: RSS, resident model, job state -> small JSON the Electron main process polls (no torch, no IPC queue)."""
    import threading
    def loop():
        while True:
            try:
                st = cmd_model_status({})
                if _job:
                    _note_peak()
                j = dict(_job) if _job else None
                if j and j.get('total') and j.get('step'):
                    el = time.time() - j.get('tStep', time.time())
                    j['etaS'] = round(el / j['step'] * (j['total'] - j['step']))
                st.update(job=j, ts=time.time(), pid=os.getpid(), ppid=os.getppid())  # ppid = venv launcher = Electron's child
                tmp = path + '.tmp'
                with open(tmp, 'w', encoding='utf-8') as f:
                    json.dump(st, f)
                os.replace(tmp, path)
            except Exception:  # noqa
                pass
            time.sleep(1.0)
    threading.Thread(target=loop, daemon=True).start()

    def sampler():  # Klein runs ~4 steps per attempt and RSS swings 9-19 GB under offload: 1 s / per-step samples miss the peak
        while True:
            if _job:
                _note_peak()
            time.sleep(0.2)
    threading.Thread(target=sampler, daemon=True).start()

def cmd_generate(a):
    """foliage=True (tile off): check the card with the same alpha cleanup the app runs; if it fails, retry seed+1 (max `retries`).
    No inpaint/outpaint fallback (Darcy, 7:11 PM): taller canvas + strict tip-crop check + retry only."""
    global _last_grow, _ATTEMPT_PEAK, _PROC_PEAK_RSS
    global _job
    stop = _fit_stop(a, 'Generate')
    if stop:
        log('ram: ' + stop)
        return {'ok': False, 'error': stop, 'ramStop': stop}
    _ATTEMPT_PEAK = _rss()
    _job = {'state': 'generating', 'step': 0, 'total': None, 't0': time.time()}
    try:
        res = _cmd_generate(a)
    finally:
        _job = None  # free per-request garbage (latents, CPU tensors, PIL images) whatever happened
        if a.get('keepLoaded', True) is False:  # "Keep model loaded" off: back to baseline RAM, next generate reloads
            _unload_all()
        _free_cuda()
    _PROC_PEAK_RSS = max(_PROC_PEAK_RSS, _ATTEMPT_PEAK)
    global _POST_LOAD_RSS, _POST_LOAD_MODEL_ID
    if isinstance(res, dict):
        st = cmd_model_status({})
        if a.get('keepLoaded', True) is not False and st['loaded'] and st['rssBytes']:
            if _POST_LOAD_RSS is None or _POST_LOAD_MODEL_ID != st.get('modelId'):
                _POST_LOAD_MODEL_ID = st.get('modelId')
                _POST_LOAD_RSS = st['rssBytes']
                log(f"leak baseline {_POST_LOAD_RSS / 2 ** 30:.2f} GB")
            from resident_policy import resident_recycle_policy
            try:
                import psutil
                vm = psutil.virtual_memory()
                available, total = vm.available, vm.total
            except Exception:
                available = total = 0
            peak = int(max(ATTEMPT_GROW, max(0, _PROC_PEAK_RSS - st['rssBytes'])) * PEAK_SAFETY)
            decision = resident_recycle_policy(rss=st['rssBytes'], baseline=_POST_LOAD_RSS,
                available=available, total=total, expected_peak=peak, margin=GEN_MARGIN,
                growth_threshold=RECYCLE_GROW, ceiling=RAM_CEIL or 0.8)
            if decision['recycle']:
                res['recycle'] = True
                res['recycleInfo'] = {'rssBytes': st['rssBytes'], 'baselineBytes': _POST_LOAD_RSS,
                    'thresholdBytes': RECYCLE_GROW, **decision}
                log('recycle: ' + decision['reason'])
            elif st['rssBytes'] - _POST_LOAD_RSS > RECYCLE_GROW:
                log('keep loaded: RSS growth %.2f GB; adequate headroom for next generation' % ((st['rssBytes'] - _POST_LOAD_RSS) / 2 ** 30))
        res['modelStatus'] = st
    return res


def _unload_all():
    global _POST_LOAD_RSS, _POST_LOAD_MODEL_ID
    _POST_LOAD_RSS = None
    _POST_LOAD_MODEL_ID = None
    _unload_klein()
    _unload_moss()
    _unload_sd()


def cmd_model_status(a):
    """Resident pipeline + process RSS. The serve loop is serial, so this (and modelUnload) only runs between generates."""
    mid, name = None, None
    if _klein is not None:
        mid = _klein_id
        try:
            name = model_entry(mid).get('name') or mid
        except Exception:  # noqa
            name = mid
    elif _moss is not None:
        mid = _moss_id
        try:
            name = model_entry(mid).get('name') or mid
        except Exception:  # noqa
            name = mid
    elif _pipe is not None or _inp is not None or globals().get('_cn_pipe') is not None:
        mid, name = 'sd15', 'SD 1.5'
    rss = None
    try:
        rss = int(_rss())
    except Exception:  # noqa
        pass
    return {'ok': True, 'loaded': mid is not None, 'modelId': mid, 'modelName': name, 'rssBytes': rss, 'bootRssBytes': int(_BOOT_RSS), 'baselineRssBytes': _POST_LOAD_RSS}


def cmd_model_unload(a):
    before = _rss()
    _unload_all()
    _free_cuda()
    st = cmd_model_status({})
    st['freedBytes'] = max(0, int(before - (st['rssBytes'] or before)))
    log(f"modelUnload freed {st['freedBytes'] / 2 ** 30:.1f} GB")
    return st


def _cmd_generate(a):
    """Main path and foliage auto-retry share one cleanup: every try's PIL images / arrays are dropped inside the runner
    (close + del + maybe_free_model_hooks + _free_cuda); between tries only the small result dict of the last *kept* try
    survives. A refused or failed retry is reported in res['error'] / res['warning'] (the UI shows it, never a silent ok)."""
    global _last_grow
    if not a.get('foliage') or a.get('tile', True) is not False:
        before = _rss()
        res = _generate_once(a)
        _last_grow = max(_last_grow * 0.5, _rss() - before)
        return res
    # Continuation (Electron restarted the service mid-retries): seed0 / priorTries carry the seeds and attempt numbers.
    seed0 = int(a.get('seed0', a.get('seed', 1)))
    prior = list(a.get('priorTries') or [])
    n0 = len(prior)
    tries = []
    res = chk = last = None
    grow = 0.0
    ram_stop = ''
    global _ATTEMPT_PEAK
    cont = None
    base = _POST_LOAD_RSS
    chain = a.get('chainId') or ''
    exp_leak = int(a.get('expectLeak') or 0)  # measured in earlier processes of this chain (Electron carries it over)
    exp_peak = int(a.get('expectPeak') or 0)
    collect = bool(a.get('collectAll'))  # Try 4 more seeds: run every seed, keep each passing card (own sub folder)
    passed = list(a.get('priorPassed') or [])
    global _PROC_PEAK_RSS
    for n in range(n0, int(a.get('retries', 6)) + 1):
        # No hard RAM cap on a Generate: its first attempt is only blocked by the won't-fit check in _generate_once. Retries,
        # and every seed of Try 4 more seeds (collectAll; its first seed too once the model is resident and measured), go
        # through _project.
        warm_first = collect and n == n0 and _PROC_PEAK_RSS > 0 and _klein is not None
        if n > n0 or warm_first:
            trimmed = 0
            if n > n0:  # one pipeline for every retry; drop the last try's data before the next
                _free_cuda()
                trimmed = _trim_ws()
            rss = _rss()
            if base is None:
                base = rss
            measured = bool(tries or prior or a.get('expectLeak') is not None)
            pj = _project(rss, base, exp_leak if measured else None, exp_peak)
            log('%s %d%s: %s; private %.2f GB; trim freed %.2f GB' % ('extra seed' if collect else 'retry', n, ' [' + chain + ']' if chain else '', pj['detail'], _private_bytes() / 2 ** 30, trimmed / 2 ** 30))
            # A recycle decided here happens before this same seed runs (warm first seed of Try 4 more seeds included):
            # the seed goes to the fresh process as the continuation's first attempt.
            stop = pj['refuse'] or (pj['recycle'] and not a.get('allowContinue') and (pj['short'] or pj['ceil']))
            if stop:
                ram_stop = TRY_MORE_STOP if collect else RETRY_STOP
                if last is None:
                    raise Refusal(ram_stop)
                break
            # warm first seed: only when this process really leaked (>= 0.25 GB); a fresh process would start at the same RSS
            if pj['recycle'] and a.get('allowContinue') and (not warm_first or rss - base >= (1 << 28)):
                cont = {'seed0': seed0, 'nextSeed': seed0 + n, 'nextAttempt': n, 'priorTries': prior + tries, 'expectLeak': exp_leak, 'expectPeak': exp_peak, 'priorPassed': passed, 'reason': pj['reason']}
                log('retry recycle: ' + cont['reason'] + '; fresh process reloads the model and continues at seed %d' % (seed0 + n))
                break
        global _LOADED_RSS
        before = _rss()
        _ATTEMPT_PEAK = before
        global _LOAD_SETTLE
        _LOADED_RSS = None
        _LOAD_SETTLE = False
        b = dict(a, seed=seed0 + n)
        if collect:
            b['sub'] = 'v%d' % (seed0 + n)
        try:
            cur = _generate_once(b)
            cchk = _card_check(a, cur)
        except Exception as e:  # a failed retry keeps the last card and says so; a failed first try is a plain error
            if last is None:
                raise
            ram_stop = f'Retry with seed {seed0 + n} failed: {type(e).__name__}: {e}'
            log('retry failed: ' + ram_stop)
            break
        finally:
            b = None
            _free_cuda()  # pinned-host cache + malloc_trim, after the runner's own free
        after = _rss()
        log('debug foliage rss seed=%d before=%.3fGB after=%.3fGB delta=%+.3fGB' % (
            seed0 + n, before / 2 ** 30, after / 2 ** 30, (after - before) / 2 ** 30))
        loaded = _LOADED_RSS is not None
        _LOAD_SETTLE = False
        ref = after if loaded else before  # this attempt loaded the model: baseline = settled RSS once it completed, leak 0
        loadb = max(0, ref - before)
        _ATTEMPT_PEAK = max(_ATTEMPT_PEAK, after)
        _PROC_PEAK_RSS = max(_PROC_PEAK_RSS, _ATTEMPT_PEAK)
        grow = max(grow, after - ref)
        _last_grow = max(_last_grow * 0.5, grow)
        exp_leak = max(exp_leak, after - ref)
        exp_peak = max(exp_peak, _ATTEMPT_PEAK - ref)
        if loadb and n == n0:
            base = after  # baseline = steady RSS after the first attempt that loaded the model
        if base is None and n == n0:
            base = _rss()  # first try of this process: the model is resident now
        tries.append({'n': n, 'seed': seed0 + n, 'ok': cchk['ok'], 'fail': cchk['fail'], 'pid': os.getpid(),
                      'leakGB': round((after - ref) / 2 ** 30, 2), 'peakGB': round((_ATTEMPT_PEAK - ref) / 2 ** 30, 2), 'loadGB': round(loadb / 2 ** 30, 2)})
        if collect and cchk['ok']:
            passed.append({'seed': seed0 + n, 'albedo': cur.get('albedo'), 'seam': cur.get('seam'), 'ms': cur.get('ms')})
        last, chk = cur, cchk  # replaces (and frees) the previous try's result
        cur = cchk = None
        if chk['ok'] and not collect:
            break
    if last is None and cont:  # recycled before this process ran any seed: zero-try continuation, no card yet
        cont['expectLeak'], cont['expectPeak'] = exp_leak, exp_peak
        log(f"foliage generate seed={seed0} recycle before seed {cont['nextSeed']} (no seed run in this process) -> continue")
        return {'ok': True, 'emptyContinuation': True, 'seedUsed': None, 'seedTries': list(prior), 'cardChecks': None,
                **({'passed': passed} if collect else {}), 'continueRetries': cont}
    res = last
    last = None
    res.update(seedUsed=tries[-1]['seed'], seedTries=prior + tries, cardChecks=chk)
    if collect:
        res['passed'] = passed
    if cont:
        cont['expectLeak'], cont['expectPeak'] = exp_leak, exp_peak
        res['continueRetries'] = cont  # partial: Electron restarts the service and sends the rest (one job in the UI)
        log(f"foliage generate seed={seed0} partial tries={prior + tries} -> continue at {cont['nextSeed']}")
        return res
    if ram_stop:
        res['ramStop'] = ram_stop
        res['error'] = ram_stop
    if not chk['ok'] and not (collect and passed):
        res['warning'] = 'Card failed its checks (%s) after %d %s; the last card is shown.' % (', '.join(chk['fail']) or 'unknown', len(prior + tries), 'try' if len(prior + tries) == 1 else 'tries')
    log(f"foliage generate seed={seed0} -> {res['seedUsed']} tries={tries}{' stop=' + ram_stop if ram_stop else ''}")
    return res

# ---------------------------------------------------------------- seam check
def _lab(rgb):
    c = rgb.astype(np.float32) / 255
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    M = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]], np.float32)
    xyz = c @ M.T / np.array([0.95047, 1.0, 1.08883], np.float32)
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def seam_score(rgb, segments=16):
    """Half-offset seam score.

    ratio  = mean |difference across the wrap edge| / median |difference across interior lines| (1.0 = invisible).
             Measured on the half-offset image (the wrap seams land on the centre cross), both axes.
    drift  = max CIELAB dE between 3 px strips on either side of the wrap edge, averaged along the edge in
             windows (segments), relative to the 90th percentile of the same measure on 32 interior lines.
    Pass: ratio <= 1.3 and seam dE <= max(2, 1.5 * interior dE).
    """
    f = rgb[..., :3].astype(np.float32)
    h, w = f.shape[:2]

    def line_diffs(img, axis):
        # difference between consecutive columns (axis=1) or rows (axis=0), averaged along the line -> per line
        d = np.abs(np.diff(img, axis=axis, append=np.take(img, [0], axis=axis))).mean(-1)
        return d.mean(axis=0 if axis == 1 else 1), d

    res = {}
    seg_flags = {}
    worst_ratio = 0
    worst_de = 0
    lab = _lab(f)
    for axis, name in ((1, 'vertical'), (0, 'horizontal')):
        per_line, d = line_diffs(f, axis)
        n = per_line.shape[0]
        edge = per_line[n - 1]  # last -> first (the wrap)
        interior = float(np.median(per_line[:-1])) + 1e-6
        ratio = float(edge / interior)
        # per segment along the edge
        dd = d[:, n - 1] if axis == 1 else d[n - 1, :]
        segs = np.array_split(dd, segments)
        med_line = np.median(d, axis=axis)
        seg_ratio = [float(s.mean() / (np.median(per_line[:-1]) + 1e-6)) for s in segs]
        # colour drift
        k = 3
        L = lab if axis == 1 else lab.transpose(1, 0, 2)  # lines along axis 1
        win = max(8, L.shape[0] // segments)

        def windowed(x):
            m = len(x) // win
            return x[:m * win].reshape(m, win, 3).mean(1)

        def de_at(c):  # colour step across the line between column c-1 and c (wrapping)
            A = L[:, [(c - 1 - j) % n for j in range(k)]].mean(1)
            B = L[:, [(c + j) % n for j in range(k)]].mean(1)
            return float(np.linalg.norm(windowed(A) - windowed(B), axis=-1).max())
        de_edge = de_at(0)
        # interior reference: 90th percentile over 32 interior lines (one line alone is too noisy on cobble/grout)
        de_int = float(np.percentile([de_at(c) for c in np.linspace(n * 0.1, n * 0.9, 32).astype(int)], 90))
        res[name] = {'ratio': round(ratio, 3), 'dE': round(de_edge, 2), 'dEInterior': round(de_int, 2)}
        seg_flags[name] = [r > 1.5 for r in seg_ratio]
        worst_ratio = max(worst_ratio, ratio)
        worst_de = max(worst_de, de_edge - max(2.0, 1.5 * de_int) + 2.0)
    # gradient spike on the centre cross of the half-offset image
    off = np.roll(np.roll(f, h // 2, 0), w // 2, 1).mean(-1)
    gx = np.abs(np.diff(off, axis=1))
    spike = float(gx[:, w // 2 - 1].mean() / (np.median(gx.mean(0)) + 1e-6))
    res['offsetSpike'] = round(spike, 3)
    ok = worst_ratio <= 1.3 and all(res[k]['dE'] <= max(2.0, 1.5 * res[k]['dEInterior']) for k in ('vertical', 'horizontal'))
    return {'ok': bool(ok), 'ratio': round(worst_ratio, 3), 'detail': res, 'segments': seg_flags}


def cmd_seam(a):
    return {'ok': True, 'seam': seam_score(load_rgba(a['path']))}


# ---------------------------------------------------------------- make tileable
RESTORE_CONTRAST = True  # match edge-band detail to the interior after Make tileable


def smooth_weight(n, band):
    """1 in the middle, ramps to 0 at both ends over `band` px (smoothstep)."""
    x = np.arange(n, dtype=np.float32)
    d = np.minimum(x + 0.5, n - x - 0.5) / max(1.0, band)
    t = np.clip(d, 0, 1)
    return t * t * (3 - 2 * t)


def make_tileable_blend(rgb, band_frac=0.12):
    f = rgb.astype(np.float32)
    h, w = f.shape[:2]
    band = band_frac * w
    wx = smooth_weight(w, band)[None, :, None]
    wy = smooth_weight(h, band)[:, None, None]
    sx = np.roll(f, w // 2, 1)
    sy = np.roll(f, h // 2, 0)
    sxy = np.roll(sx, h // 2, 0)
    # Each copy is weighted so that at every wrap edge only a copy whose edge is interior contributes.
    out = f * wx * wy + sx * (1 - wx) * wy + sy * wx * (1 - wy) + sxy * (1 - wx) * (1 - wy)
    # restore contrast lost by averaging in the blended band (match local std)
    weight = np.clip(np.maximum(band_mask(w, band)[None, :], band_mask(h, band)[:, None]), 0, 1)
    return restore_contrast(np.clip(out, 0, 255), weight) if RESTORE_CONTRAST else np.clip(out, 0, 255).astype(np.uint8)


def band_mask(n, band):
    """1 at the wrap edges, falling to 0 at `band` px inside (smooth)."""
    x = np.arange(n, dtype=np.float32)
    d = np.minimum(x, n - 1 - x)
    t = np.clip(1 - d / max(1.0, band), 0, 1)
    return t * t * (3 - 2 * t)


def restore_contrast(img, weight, max_gain=1.8):
    """Match the local detail (std) inside the weighted band to the interior's, so fixed seams are not a soft stripe."""
    f = img.astype(np.float32)
    wgt = weight[..., None] if weight.ndim == 2 else weight
    mean = np.stack([gblur(f[..., i], 6) for i in range(3)], -1)
    d = f - mean
    lum_d = d.mean(-1)
    var = gblur(lum_d * lum_d, 6)
    sd = np.sqrt(np.maximum(var, 1e-6))
    interior = wgt[..., 0] < 0.02
    target = float(np.median(sd[interior])) if interior.any() else float(np.median(sd))
    gain = np.clip(target / sd, 1.0, max_gain)[..., None]
    # keep the gain at 1 right at the wrap line (taper over 16 px) so boosting detail does not re-open the seam
    h, w = f.shape[:2]
    taper = np.minimum((1 - band_mask(h, 16))[:, None], (1 - band_mask(w, 16))[None, :])[..., None]
    out = mean + d * (1 + (gain - 1) * wgt * taper)
    return np.clip(out, 0, 255).astype(np.uint8)


def _get_inpaint():
    import torch
    from diffusers import StableDiffusionInpaintPipeline, DPMSolverMultistepScheduler
    global _inp
    pipe = get_pipe(lcm=False)
    if _inp is None and have(INPAINT_DIR):
        _inp = StableDiffusionInpaintPipeline.from_pretrained(INPAINT_DIR, variant='fp16', torch_dtype=torch.float16, text_encoder=pipe.text_encoder,
                                                              tokenizer=pipe.tokenizer, vae=pipe.vae, safety_checker=None, requires_safety_checker=False)
        _inp.to('cuda')
        _inp.enable_attention_slicing()
        set_circular(_inp.unet)
        _inp.scheduler = DPMSolverMultistepScheduler.from_config(_inp.scheduler.config, algorithm_type='dpmsolver++', solver_order=2, use_karras_sigmas=True)
    return _inp


IPA_DIR = os.path.join(MODELS, 'ip-adapter')
CN_DIR = os.path.join(MODELS, 'controlnet-scribble')
_cn = None
_cn_pipe = None
_ipa_on = False
SIL_MARGIN = 0.08  # top/sides margin of the canvas; only the base touches the bottom edge
SIL_DIR = os.path.join(HERE, 'silhouettes') if 'HERE' in globals() else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'silhouettes')
CN_DEFAULT = 0.4  # loose: shape guide, not a stencil (Darcy)


def sil_manifest():
    """texgen/silhouettes/manifest.json: {"silhouettes": [{"key", "label", "file", "canvas": "tall"|"square", "presets": [...]}]}. PNG: white shape on black (or alpha), base on the bottom edge."""
    f = os.path.join(SIL_DIR, 'manifest.json')
    if not os.path.isfile(f):
        return []
    with open(f, encoding='utf-8') as fh:
        items = json.load(fh).get('silhouettes', [])
    out = []
    for it in items:
        png = os.path.join(SIL_DIR, it.get('file', it['key'] + '.png'))
        if os.path.isfile(png):
            c = os.path.join(SIL_DIR, it['control']) if it.get('control') else ''
            out.append(dict(it, png=png, controlPng=c if c and os.path.isfile(c) else ''))
    return out


def cmd_silhouettes(a):
    return {'ok': True, 'dir': SIL_DIR, 'silhouettes': sil_manifest(), 'cnDefault': CN_DEFAULT}


def _sil_entry(name):
    return next((it for it in sil_manifest() if it['key'] == name), None)


def sil_is_tall(name):
    e = _sil_entry(name)
    return (e.get('canvas') == 'tall') if e else name in SIL_TALL


SIL_TALL = ('tall_grass', 'fern_fan', 'upright_stalk')
SILHOUETTES = ('low_tuft', 'tall_grass', 'mounded_shrub', 'arching_canes', 'fern_fan', 'flat_spray', 'upright_stalk')


def silhouette(name, w, h, seed):
    """Filled silhouette mask (h,w bool), base on the bottom edge. Per seed: random flip, scale 0.8-1.0 and nudge, clamped so it never crosses the margin."""
    rng = np.random.default_rng(int(seed) & 0xFFFFFFFF)
    e = _sil_entry(name)
    if e:
        return _place_native(_load_mask(e.get('controlPng') or e['png']), w, h, rng, e.get('anchor', 'bottom'))
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = (xx / w - 0.5) * 2  # -1..1 across
    v = (1 - yy / h) * h / w * 2  # 0 at bottom; same units as u (square)
    m = np.zeros((h, w), bool)
    def blade(x0, lean, height, width):
        t = np.clip(v / height, 0, 1)
        cx = x0 + lean * t ** 1.6
        return (v <= height) & (np.abs(u - cx) <= width * (1 - t) + 0.008)
    if name in ('low_tuft', 'tall_grass'):
        n, hgt = (14, 0.7) if name == 'low_tuft' else (9, 2.6)
        for i in range(n):
            x0 = rng.uniform(-0.25, 0.25); m |= blade(x0, x0 * 1.6 + rng.uniform(-0.35, 0.35), hgt * rng.uniform(0.7, 1.0), 0.035)
    elif name == 'mounded_shrub':
        m = ((u / 0.95) ** 2 + ((v - 0.05) / 1.0) ** 2 <= 1) & (v >= 0)
        m[(v < 0.06) & (np.abs(u) > 0.15)] = False
    elif name == 'arching_canes':
        for i in range(6):
            ang = rng.uniform(-1, 1); r = rng.uniform(0.55, 0.9)
            side = 1 if i % 2 else -1
            t = np.linspace(0, 1, 120); px = side * r * t * rng.uniform(0.6, 1.0); py = r * 3.0 * (1.4 * t - t ** 2) * rng.uniform(0.7, 1.0)
            for x, y in zip(px[::3], py[::3]):
                m |= ((u - x) ** 2 + (v - y) ** 2) < 0.03 ** 2
            for x, y in zip(px[30::12], py[30::12]):
                m |= ((u - x) ** 2 + (v - y) ** 2) < 0.06 ** 2  # leaves along the cane
    elif name == 'fern_fan':
        for ang in np.linspace(-0.6, 0.6, 7):
            ln = 2.0 - 0.6 * abs(ang)
            t = np.linspace(0, 1, 160); px = np.sin(ang) * ln * t + 0.08 * np.sign(ang) * t ** 2; py = np.cos(ang) * ln * t - 0.15 * abs(ang) * t ** 2
            for x, y, tt in zip(px[::4], py[::4], t[::4]):
                wd = 0.13 * np.sin(np.pi * min(1, tt * 1.1)) + 0.01
                m |= ((u - x) ** 2 + (v - y) ** 2) < wd ** 2
    elif name == 'flat_spray':
        stem = (np.abs(u) < 0.025) & (v < 0.7)
        body = ((u / 0.95) ** 2 + ((v - 0.85 + 0.3 * u ** 2) / 0.32) ** 2 <= 1)  # flat fan, drooping tips
        m = stem | body
    elif name == 'upright_stalk':
        for i in range(3):
            x0 = (i - 1) * 0.3 + rng.uniform(-0.05, 0.05); top = rng.uniform(1.8, 2.5)
            m |= (np.abs(u - x0) < 0.02) & (v < top)
            m |= ((u - x0) / 0.1) ** 2 + ((v - top + 0.35) / 0.4) ** 2 <= 1  # flower spike / head
            for yy0 in (0.5, 0.9, 1.3):
                m |= ((u - x0 - 0.12) / 0.12) ** 2 + ((v - yy0) / 0.05) ** 2 <= 1
                m |= ((u - x0 + 0.12) / 0.12) ** 2 + ((v - yy0 - 0.15) / 0.05) ** 2 <= 1
        m |= ((u / 0.5) ** 2 + (v / 0.3) ** 2 <= 1)
    else:
        raise ValueError(f'unknown silhouette {name}')
    m &= v >= 0
    return _place(m, w, h, rng)


def _load_mask(png):
    arr = np.asarray(Image.open(png).convert('RGBA'))
    lum = arr[..., :3].mean(-1)
    return (arr[..., 3] > 127) & (lum > 127) if arr[..., 3].min() < 255 else lum > 127


def _place_native(m, w, h, rng, anchor='bottom'):
    """Team PNGs are drawn at their final size: paste base-down (or stem-left) on the canvas WITHOUT stretching.
    Per seed: flip, scale 0.9-1.0 about the base/stem, nudge; clamped inside SIL_MARGIN (only the anchor edge may touch)."""
    if anchor == 'left':
        if rng.random() < 0.5:
            m = m[::-1]
    elif rng.random() < 0.5:
        m = m[:, ::-1]
    sw = m.shape[1]
    sc = (w / sw) * rng.uniform(0.9, 1.0)  # canvas width / PNG width (1.0 for 512 PNGs on a 512-wide canvas), never stretched in one axis
    nh, nw = max(1, round(m.shape[0] * sc)), max(1, round(m.shape[1] * sc))
    m = np.asarray(Image.fromarray(m.astype(np.uint8) * 255).resize((nw, nh), Image.NEAREST)) > 127
    ys, xs = np.nonzero(m)
    out = np.zeros((h, w), bool)
    if not len(xs):
        return out
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    mx, my = int(w * SIL_MARGIN), int(h * SIL_MARGIN)
    if anchor == 'left':
        dx = -x0  # stem on the left edge
        lo, hi = my - y0, (h - 1 - my) - y1
        dy = int(np.clip((h - nh) // 2 + rng.uniform(-0.06, 0.06) * h, min(lo, hi), max(lo, hi)))
    else:
        dy = (h - 1) - y1  # base on the bottom edge
        lo, hi = mx - x0, (w - 1 - mx) - x1
        dx = int(np.clip((w - nw) // 2 + rng.uniform(-0.06, 0.06) * w, min(lo, hi), max(lo, hi)))
    yy, xx = ys + dy, xs + dx
    ok = (yy >= 0) & (yy < h) & (xx >= 0) & (xx < w)
    out[yy[ok], xx[ok]] = True
    return out


def _place(m, w, h, rng, anchor='bottom'):
    if anchor == 'bottom' and rng.random() < 0.5:  # left-anchored sprays keep their stem on the left edge
        m = m[:, ::-1]
    elif anchor == 'left' and rng.random() < 0.5:
        m = m[::-1]
    # scale + nudge, clamped inside the margin box (base stays on the bottom edge)
    ys, xs = np.nonzero(m)
    if not len(xs):
        return m
    box = m[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    bw, bh = box.shape[1], box.shape[0]
    maxw, maxh = w * (1 - 2 * SIL_MARGIN), h * (1 - SIL_MARGIN)
    sc = min(maxw / bw, maxh / bh, 1e9) * rng.uniform(0.8, 1.0)
    nw, nh = max(1, int(bw * sc)), max(1, int(bh * sc))
    box = np.asarray(Image.fromarray(box.astype(np.uint8) * 255).resize((nw, nh), Image.NEAREST)) > 127
    if anchor == 'left':  # stem on the left edge, margin top/right/bottom
        sc2 = min(w * (1 - SIL_MARGIN) / bw, h * (1 - 2 * SIL_MARGIN) / bh) * rng.uniform(0.8, 1.0)
        nw, nh = max(1, int(bw * sc2)), max(1, int(bh * sc2))
        box = np.asarray(Image.fromarray(box.astype(np.uint8) * 255).resize((nw, nh), Image.NEAREST)) > 127 if (nw, nh) != box.shape[::-1] else box
        lo, hi = int(h * SIL_MARGIN), int(h * (1 - SIL_MARGIN)) - nh
        y0 = int(np.clip((h - nh) // 2 + rng.uniform(-0.08, 0.08) * h, lo, max(lo, hi)))
        out = np.zeros((h, w), bool); out[y0:y0 + nh, :nw] = box
        return out
    lo, hi = int(w * SIL_MARGIN), int(w * (1 - SIL_MARGIN)) - nw
    x0 = int(np.clip((w - nw) // 2 + rng.uniform(-0.08, 0.08) * w, lo, max(lo, hi)))
    out = np.zeros((h, w), bool); out[h - nh:, x0:x0 + nw] = box
    return out


def sil_control(mask, mode='filled'):
    """Control image. filled (default for the team set): solid white shape on black, edge softened 2 px; outline: white strokes on black."""
    from scipy import ndimage as ndi
    if mode == 'filled':
        img = (ndi.gaussian_filter(mask.astype(np.float32), 2.0) * 255).clip(0, 255).astype(np.uint8)
        return Image.fromarray(np.stack([img] * 3, -1))
    edge = mask & ~ndi.binary_erosion(mask, iterations=3)
    img = (ndi.gaussian_filter(edge.astype(np.float32), 1.5) * 255 * 2).clip(0, 255).astype(np.uint8)
    return Image.fromarray(np.stack([img] * 3, -1))


def sil_match(alpha8, mask):
    """IoU of the card alpha vs its silhouette, plus strays outside it and holes inside it (% of the alpha / silhouette area)."""
    from scipy import ndimage as ndi
    if alpha8.shape != mask.shape:
        mask = np.asarray(Image.fromarray(mask.astype(np.uint8) * 255).resize(alpha8.shape[::-1], Image.NEAREST)) > 127
    a = alpha8 >= 128
    k = max(2, mask.shape[1] // 40)
    loose = ndi.binary_dilation(mask, iterations=k)
    solid = ndi.binary_erosion(mask, iterations=k)
    iou = (a & mask).sum() / max(1, (a | mask).sum())
    stray = (a & ~loose).sum() / max(1, a.sum()) * 100
    holes = (solid & ~ndi.binary_closing(a, iterations=k)).sum() / max(1, solid.sum()) * 100
    return round(float(iou), 3), round(float(stray), 1), round(float(holes), 1)


SIL_IOU_MIN, SIL_STRAY_MAX, SIL_HOLE_MAX = 0.35, 10.0, 45.0
SIL_GROW, SHAPE_CUT_MAX = 0.03, 4.0  # cut-to-shape: grow the placed shape by 3% of the card width; fail if >4% of its border cuts through foliage


def sil_cut(rgba, mask, grow=SIL_GROW):
    """Optional mode: alpha *= grown silhouette (soft 1 px edge). shapeCutPct = share of the grown shape's border that cuts through opaque foliage."""
    from scipy import ndimage as ndi
    h, w = rgba.shape[:2]
    if mask.shape != (h, w):
        mask = np.asarray(Image.fromarray(mask.astype(np.uint8) * 255).resize((w, h), Image.NEAREST)) > 127
    g = ndi.binary_dilation(mask, iterations=max(1, int(grow * w)))
    edge = g & ~ndi.binary_erosion(g, iterations=1)
    edge[-2:] = False  # the base on the bottom edge is not a cut
    a = rgba[..., 3]
    cut = (edge & (a >= 128)).sum() / max(1, edge.sum()) * 100
    soft = ndi.gaussian_filter(g.astype(np.float32), 0.7)
    out = rgba.copy(); out[..., 3] = (a.astype(np.float32) * soft).round().clip(0, 255).astype(np.uint8)
    removed = ((a >= 128) & (out[..., 3] < 128)).sum() / max(1, (a >= 128).sum()) * 100
    return out, {'shapeCutPct': round(float(cut), 2), 'shapeRemovedPct': round(float(removed), 2)}


def _guided_pipe(pipe, use_cn, ref):
    """ControlNet (scribble) pipe sharing the base components, and IP-Adapter on the shared UNet; both off when unused (defaults unchanged)."""
    import torch
    global _cn, _cn_pipe, _ipa_on
    if ref and not _ipa_on:
        from diffusers.models.attention_processor import AttnProcessor2_0
        pipe.unet.set_attn_processor(AttnProcessor2_0())  # IP-Adapter can't wrap sliced attention; SDPA is memory-efficient
        pipe.load_ip_adapter(IPA_DIR, subfolder='models', weight_name='ip-adapter_sd15.safetensors', image_encoder_folder='models/image_encoder', torch_dtype=torch.float16)
        _ipa_on = True
        _cn_pipe = None  # rebuild so it carries the image encoder
    elif not ref and _ipa_on:
        pipe.unload_ip_adapter(); _ipa_on = False
        pipe.enable_attention_slicing()  # back to the default processors
        _cn_pipe = None
    if not use_cn:
        return pipe
    from diffusers import ControlNetModel, StableDiffusionControlNetPipeline
    if _cn is None:
        _cn = ControlNetModel.from_pretrained(CN_DIR, variant='fp16', torch_dtype=torch.float16).to('cuda')
    if _cn_pipe is None or _cn_pipe.unet is not pipe.unet:
        _cn_pipe = StableDiffusionControlNetPipeline(vae=pipe.vae, text_encoder=pipe.text_encoder, tokenizer=pipe.tokenizer, unet=pipe.unet, controlnet=_cn,
                                                     scheduler=pipe.scheduler, safety_checker=None, feature_extractor=pipe.feature_extractor,
                                                     image_encoder=getattr(pipe, 'image_encoder', None), requires_safety_checker=False)
    _cn_pipe.scheduler = pipe.scheduler
    return _cn_pipe


def border_colour(rgb):
    h, w = rgb.shape[:2]; r = max(4, h // 64)
    ring = np.zeros((h, w), bool); ring[:r] = ring[-r:] = True; ring[:, :r] = ring[:, -r:] = True
    return np.median(rgb[ring].astype(np.float32), 0)


def fit_card(rgb, size, margin=0.07, bottom_flush=False, bgc=None, trim_bottom=False):
    """Fit a (tall) generated foliage canvas into a square card with an empty margin of backdrop colour (bottom flush for grass)."""
    bgc = border_colour(rgb) if bgc is None else bgc
    if trim_bottom:  # low shrubs: drop empty backdrop rows under the plant so its base lands on the card's bottom edge
        fg = np.linalg.norm(rgb.astype(np.float32) - np.asarray(bgc, np.float32), axis=-1) > 40
        rows = np.where(fg.mean(1) > 0.01)[0]
        if len(rows):
            rgb = rgb[:rows[-1] + 1]
    h, w = rgb.shape[:2]
    inner = int(size * (1 - 2 * margin))
    sc = inner / max(h, w)
    nw, nh = max(1, round(w * sc)), max(1, round(h * sc))
    img = np.asarray(Image.fromarray(rgb.astype(np.uint8)).resize((nw, nh), Image.LANCZOS))
    out = np.empty((size, size, 3), np.uint8); out[:] = np.clip(bgc, 0, 255).astype(np.uint8)
    x0 = (size - nw) // 2
    y0 = size - nh if bottom_flush else (size - nh) // 2
    out[y0:y0 + nh, x0:x0 + nw] = img
    return out


def hide_twig(rgb, bgc=None):
    """Fir on Klein: the pale bare twig reads through the needles. Pixels inside the foliage that are pale and not green
    (low green dominance, brighter than the needles) are replaced by the blurred colour of the surrounding needles, darkened
    a little so they read as shaded needle mass. Returns (rgb, % of foliage recoloured)."""
    from scipy import ndimage as ndi
    bgc = border_colour(rgb) if bgc is None else bgc
    f = rgb.astype(np.float32)
    fg = np.linalg.norm(f - np.asarray(bgc, np.float32), axis=-1) > 40
    if fg.sum() < 50:
        return rgb, 0.0
    r, g, b = f[..., 0], f[..., 1], f[..., 2]
    lum = f.mean(-1)
    gd = g - np.maximum(r, b)
    med = float(np.median(lum[fg]))
    twig = fg & (gd < 0.12 * np.maximum(g, 1)) & (lum > 0.8 * med)
    twig = ndi.binary_dilation(twig, iterations=2) & fg
    keep = (fg & ~twig).astype(np.float32)
    s = max(3.0, 0.012 * rgb.shape[0])
    num = np.stack([ndi.gaussian_filter(f[..., i] * keep, s) for i in range(3)], -1)
    den = ndi.gaussian_filter(keep, s)[..., None]
    fill = num / np.maximum(den, 1e-3) * 0.85
    # bare stub at the left edge (no needles around it): shade it to dark needle green so it reads as a shadowed stem
    dark = np.median(f[fg & ~twig], 0) * 0.72 if (fg & ~twig).any() else np.asarray([40, 55, 30], np.float32)
    w = np.clip((den - 0.02) / 0.2, 0, 1)
    fill = fill * w + dark * (1 - w)
    out = np.where(twig[..., None], fill, f)
    return np.clip(out, 0, 255).astype(np.uint8), round(float(twig.sum() / fg.sum() * 100), 1)


def fit_card_left(rgb, size, margin=0.08, bgc=None):
    """Hanging spray (fir / cedar on Klein): the cut stem attaches at the LEFT edge. Crop away bare stem on the left (columns
    before the foliage starts), crop to the foliage bbox, then place it flush left with an 8% margin top / right / bottom."""
    from scipy import ndimage as ndi
    bgc = border_colour(rgb) if bgc is None else bgc
    f = rgb.astype(np.float32)
    fg = ndi.binary_opening(np.linalg.norm(f - np.asarray(bgc, np.float32), axis=-1) > 40, iterations=1)
    if fg.sum() < 50:
        return fit_card(rgb, size, bgc=bgc)
    ys, xs = np.nonzero(fg)
    col = fg.sum(0).astype(np.float32)
    thr = 0.15 * col.max()
    x_start = int(np.argmax(col >= thr))  # first column that is foliage, not just the bare stem
    x1 = int(xs.max()) + 1
    sub = fg[:, x_start:x1]
    rows = np.nonzero(sub.any(1))[0]
    y0c, y1c = int(rows.min()), int(rows.max()) + 1
    crop = rgb[y0c:y1c, x_start:x1]
    ch, cw = crop.shape[:2]
    sc = min(size * (1 - margin) / cw, size * (1 - 2 * margin) / ch)
    nw, nh = max(1, int(cw * sc)), max(1, int(ch * sc))
    img = np.asarray(Image.fromarray(crop.astype(np.uint8)).resize((nw, nh), Image.LANCZOS))
    out = np.empty((size, size, 3), np.uint8); out[:] = np.clip(bgc, 0, 255).astype(np.uint8)
    y0 = (size - nh) // 2
    out[y0:y0 + nh, 0:nw] = img
    return out


def make_tileable_inpaint(rgb, band_frac=0.12, seed=1, strength=0.55):
    import torch
    from diffusers import StableDiffusionInpaintPipeline
    global _inp
    from diffusers import DPMSolverMultistepScheduler
    pipe = get_pipe(lcm=os.path.isdir(LCM_DIR))
    steps, cfg = 8, 1.5
    if have(INPAINT_DIR):
        # dedicated 9-channel SD1.5 inpaint UNet; shares the loaded text encoder + VAE (keeps VRAM low)
        if _inp is None:
            _inp = StableDiffusionInpaintPipeline.from_pretrained(INPAINT_DIR, variant='fp16', torch_dtype=torch.float16, text_encoder=pipe.text_encoder,
                                                                  tokenizer=pipe.tokenizer, vae=pipe.vae, safety_checker=None, requires_safety_checker=False)
            _inp.to('cuda')
            _inp.enable_attention_slicing()
            set_circular(_inp.unet)
            _inp.scheduler = DPMSolverMultistepScheduler.from_config(_inp.scheduler.config, algorithm_type='dpmsolver++', solver_order=2, use_karras_sigmas=True)
        inp, steps, cfg = _inp, 20, 6.0
    else:
        inp = StableDiffusionInpaintPipeline(**pipe.components)
    h, w = rgb.shape[:2]
    work = 512
    small = wrap_resize(rgb[..., :3], work)
    off = np.roll(np.roll(small, work // 2, 0), work // 2, 1)
    m = np.zeros((work, work), np.uint8)
    b = max(8, int(band_frac * work / 2))
    m[:, work // 2 - b:work // 2 + b] = 255
    m[work // 2 - b:work // 2 + b, :] = 255
    g = torch.Generator('cuda').manual_seed(int(seed))
    with torch.inference_mode():
        r = inp(prompt='seamless texture, same material, top down', image=Image.fromarray(off), mask_image=Image.fromarray(m), strength=strength,
                num_inference_steps=steps, guidance_scale=cfg, generator=g, height=work, width=work).images[0]
    r = np.asarray(r.convert('RGB')).astype(np.float32)
    mm = gblur(m.astype(np.float32) / 255, 3)[..., None]
    mixed = (off * (1 - mm) + r * mm).astype(np.uint8)
    back = np.roll(np.roll(mixed, -work // 2, 0), -work // 2, 1)
    # keep the original detail outside the band at full res: upscale only the fixed band
    up = wrap_resize(back, w).astype(np.float32)
    mfull = np.asarray(Image.fromarray((np.roll(np.roll(mm[..., 0], -work // 2, 0), -work // 2, 1) * 255).astype(np.uint8)).resize((w, h), Image.BILINEAR)).astype(np.float32)[..., None] / 255
    out = np.clip(rgb[..., :3] * (1 - mfull) + up * mfull, 0, 255)
    return restore_contrast(out, mfull[..., 0]) if RESTORE_CONTRAST else out.astype(np.uint8)


def relax_seam(rgb, target=1.0):
    """Last step of Make tileable: soften only the 2 texel lines touching each wrap edge (1-2-1 across the wrap),
    with the smallest amount that brings that edge's step down to the interior median (ratio ~1.0). Never sharpens."""
    f = rgb[..., :3].astype(np.float32)
    for ax in (1, 0):
        n = f.shape[ax]
        def ratio(img):
            d = np.abs(np.diff(img, axis=ax, append=np.take(img, [0], axis=ax))).mean(-1)
            per = d.mean(axis=0 if ax == 1 else 1)
            return per[n - 1] / (np.median(per[:-1]) + 1e-6)
        if ratio(f) <= target:
            continue
        sf = np.roll(f, n // 2, ax)
        bl = (np.roll(sf, 1, ax) + 2 * sf + np.roll(sf, -1, ax)) / 4
        line = np.zeros(n, np.float32); line[n // 2 - 1] = line[n // 2] = 1
        line = line[None, :, None] if ax == 1 else line[:, None, None]
        best = f
        for amt in np.linspace(0.1, 1.0, 10):
            cand = np.roll(sf * (1 - line * amt) + bl * line * amt, -(n // 2), ax)
            best = cand
            if ratio(cand) <= target:
                break
        f = best
    return np.clip(f + 0.5, 0, 255).astype(np.uint8)


def cmd_tileable(a):
    import_torch = a.get('mode', 'blend') == 'inpaint'
    if import_torch:
        import torch
        torch.cuda.reset_peak_memory_stats()
    rgb = load_rgba(a['path'])[..., :3]
    before = seam_score(rgb)
    band = float(a.get('band', 0.12))
    if a.get('mode') == 'inpaint':
        # blend first (removes low-frequency drift across the wrap), then inpaint the band for fresh detail
        out = make_tileable_inpaint(make_tileable_blend(rgb, band), band, a.get('seed', 1), float(a.get('strength', 0.6)))
    else:
        out = make_tileable_blend(rgb, band)
    out = flatten_lowfreq(out, float(a.get('flatten', 0.5)))
    out = relax_seam(out)
    after = seam_score(out)
    o = save(out, a['outDir'], a.get('name', 'albedo_tileable'))
    return {'ok': True, 'albedo': o, 'before': before, 'seam': after, **(gpu_stats() if import_torch else {})}


# ---------------------------------------------------------------- derive (port of src/lib/textureSetTools.ts deriveFromAlbedo + height for MGA_H)
def box_blur_wrap(v, r):
    if r < 1:
        return v
    k = 2 * r + 1
    out = v.copy()
    for ax in (1, 0):
        acc = np.zeros_like(out)
        for s in range(-r, r + 1):
            acc += np.roll(out, -s, ax)
        out = acc / k
    return out


def derive(rgb, o):
    f = rgb[..., :3].astype(np.float32) / 255
    h, w = f.shape[:2]
    lum = 0.2126 * f[..., 0] + 0.7152 * f[..., 1] + 0.0722 * f[..., 2]
    mean = float(lum.mean())
    hb = box_blur_wrap(lum, int(round(o.get('blur', 1))))
    height = (hb - mean) * float(o.get('heightContrast', 1.2)) + 0.5
    H = lambda dx, dy: np.roll(np.roll(height, -dy, 0), -dx, 1)
    dx = H(1, -1) + 2 * H(1, 0) + H(1, 1) - (H(-1, -1) + 2 * H(-1, 0) + H(-1, 1))
    dy = H(-1, 1) + 2 * H(0, 1) + H(1, 1) - (H(-1, -1) + 2 * H(0, -1) + H(1, -1))
    k = float(o.get('strength', 3)) * (max(w, h) / 1024)
    nx, ny, nz = -dx * k, dy * k, np.ones_like(dx)
    if o.get('invertG'):
        ny = -ny
    L = np.sqrt(nx * nx + ny * ny + nz * nz)
    nrm = np.stack([(nx / L * 0.5 + 0.5), (ny / L * 0.5 + 0.5), (nz / L * 0.5 + 0.5)], -1)
    rough = float(o.get('roughLevel', 0.8)) + (mean - lum) * float(o.get('roughContrast', 0.6))
    wide = box_blur_wrap(height, max(2, round(max(w, h) / 128)))
    # aoStrength 1 = previous behaviour; raise it when cavities (cobble joints) read too light
    ao = 1 - np.maximum(0, wide - height) * 3 * float(o.get('aoStrength', 1.0))
    to8 = lambda x: np.round(np.clip(x, 0, 1) * 255).astype(np.uint8)
    # TF3 ground MGA_H: R metal 0, G gloss = 1 - roughness, B AO, A height
    mgah = np.stack([np.zeros_like(lum), 1 - np.clip(rough, 0, 1), ao, height], -1)
    mga = mgah.copy()
    mga[..., 3] = 1  # library MGA (opaque): R metal, G gloss, B AO
    return {'normal': to8(nrm), 'roughness': to8(rough), 'ao': to8(ao), 'height': to8(height), 'mga_h': to8(mgah), 'mga': to8(mga)}


def cmd_derive(a):
    rgb = load_rgba(a['path'])
    d = derive(rgb, a)
    out = {k: save(v, a['outDir'], k) for k, v in d.items()}
    return {'ok': True, 'maps': out, 'seamNormal': seam_score(d['normal'])}


# ---------------------------------------------------------------- alpha cleanup (grass / foliage only)
def matte_key(rgb, bg=0.5):
    """Colour-key matte: background colour from the border ring (any colour: black, magenta, white), key on distance.
    Returns (alpha 0..1, bg colour or None, border share that matches the bg)."""
    h, w = rgb.shape[:2]
    r = max(4, h // 64)
    ring = np.zeros((h, w), bool)
    ring[:r] = ring[-r:] = True
    ring[:, :r] = ring[:, -r:] = True
    border = rgb[ring]
    # 3-means on the border; the background is the biggest cluster (foliage touching the edge is ignored)
    cents = np.percentile(border, [10, 50, 90], axis=0)
    for _ in range(8):
        lab_b = np.argmin(np.linalg.norm(border[:, None] - cents[None], axis=-1), 1)
        cents = np.array([border[lab_b == k].mean(0) if (lab_b == k).any() else cents[k] for k in range(3)])
    k = int(np.argmax(np.bincount(lab_b, minlength=3)))
    bgc = np.median(border[lab_b == k], 0)
    db = np.linalg.norm(border - bgc, axis=-1)
    spread = min(40.0, float(np.percentile(db[lab_b == k], 90))) + 1
    # plain = border texels within a generous tolerance of the bg colour (dark borders at RGB 25-38 count as plain)
    bg_share = float((db <= max(48.0, 2 * spread)).mean())
    dist = np.linalg.norm(rgb - bgc, axis=-1)
    hist, edges = np.histogram(dist, 256, (0, max(1.0, float(dist.max()))))
    p_ = hist / max(1, hist.sum()); c = np.cumsum(p_); mu = np.cumsum(p_ * edges[:-1]); mt = mu[-1]
    sb = (mt * c - mu) ** 2 / np.maximum(c * (1 - c), 1e-9)
    otsu = float(edges[int(np.argmax(sb))])
    thr = max(otsu, spread * 1.2) * (0.7 + 0.6 * bg)
    a = np.clip((dist - thr * 0.75) / (thr * 0.5 + 1e-6), 0, 1)
    # plain = the non-foliage part of the border is uniform (grass blades may run off the edge; that is not 'not plain')
    nf = a[ring] < 0.5
    if nf.mean() >= 0.25:
        bg_share = float((db[nf] <= max(48.0, 2 * spread)).mean())
    return a, bgc, bg_share


ISNET_PATH = os.path.join(HERE, 'models', 'isnet', 'isnet-general-use.onnx')
_isnet = None


def matte_ml(rgb, bg=0.5):
    """IS-Net (rembg isnet-general-use, ONNX, CPU only: 0 VRAM) saliency matte, refined by the normal cleanup.
    Falls back to the colour key when the model or onnxruntime is missing."""
    global _isnet
    a_key, bgc, share = matte_key(rgb, bg)
    if not os.path.isfile(ISNET_PATH):
        return a_key, bgc, share
    try:
        import onnxruntime as ort
    except ImportError:
        return a_key, bgc, share
    if _isnet is None:
        _isnet = ort.InferenceSession(ISNET_PATH, providers=['CPUExecutionProvider'])
    h, w = rgb.shape[:2]
    x = np.asarray(Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8)).resize((1024, 1024), Image.LANCZOS), np.float32) / 255 - 0.5
    pred = _isnet.run(None, {_isnet.get_inputs()[0].name: x.transpose(2, 0, 1)[None]})[0][0, 0]
    pred = (pred - pred.min()) / max(1e-6, float(pred.max() - pred.min()))
    a = np.asarray(Image.fromarray((pred * 255).astype(np.uint8)).resize((w, h), Image.LANCZOS), np.float32) / 255
    # refine: the model finds the plant, the colour key sharpens thin blades/needles inside the model's region
    a = np.clip((a - 0.3) / 0.4, 0, 1)
    a = np.maximum(np.minimum(a, np.clip(a_key * 1.5, 0, 1)), np.where(a > 0.9, a, 0))
    return a, bgc, share


# Matte providers: 'key' = colour key (built in); 'ml' = IS-Net ONNX on CPU (models\isnet, falls back to key if absent).
MATTES = {'key': matte_key, 'ml': matte_ml}


def _hard_clean(a, min_area):
    """Connected-component cleanup on the 0.5 cut: drop islands < min_area (and their soft fringe), fill holes < min_area."""
    from scipy import ndimage as ndi
    solid = a >= 0.5
    lab, n = ndi.label(solid)
    removed = 0
    if n:
        sizes = ndi.sum(solid, lab, range(1, n + 1))
        small = np.where(sizes < min_area)[0] + 1
        removed = len(small)
        if removed:
            a[np.isin(lab, small)] = 0
            keep = a >= 0.5
            a[(a < 0.5) & ~ndi.binary_dilation(keep, iterations=3)] = 0  # orphan soft fringe of dropped islands
    holes = ndi.binary_fill_holes(a >= 0.5) & ~(a >= 0.5)
    hl, hn = ndi.label(holes)
    if hn:
        hs = ndi.sum(holes, hl, range(1, hn + 1))
        a[np.isin(hl, np.where(hs < min_area)[0] + 1)] = 1
    return a, removed


def _drop_far(a, frac_area=0.1, frac_dist=0.04):
    """Remove small components far from the main mass (scribbled text, signatures, stray marks)."""
    from scipy import ndimage as ndi
    solid = a >= 0.5
    lab, n = ndi.label(solid)
    if n < 2:
        return a, 0
    sizes = ndi.sum(solid, lab, range(1, n + 1))
    big = int(np.argmax(sizes)) + 1
    dist = ndi.distance_transform_edt(lab != big)
    mind = ndi.minimum(dist, lab, range(1, n + 1))
    far = [i + 1 for i in range(n) if i + 1 != big and sizes[i] < frac_area * sizes[big - 1] and mind[i] > frac_dist * a.shape[1]]
    if far:
        a[np.isin(lab, far)] = 0
        a[(a < 0.5) & ~ndi.binary_dilation(a >= 0.5, iterations=3)] = 0
    return a, len(far)


def border_stats(rgb, a, r):
    """Background plainness beyond the mean colour: luminance spread of 16 border segments (4 per side) over
    non-foliage texels, so gradients and vignettes are caught; plus the backdrop luminance."""
    lum = rgb.astype(np.float32).mean(-1)
    h, w = lum.shape
    segs, sds = [], []
    for side in range(4):
        for k in range(4):
            if side == 0: L, A = lum[:r, k * w // 4:(k + 1) * w // 4], a[:r, k * w // 4:(k + 1) * w // 4]
            elif side == 1: L, A = lum[-r:, k * w // 4:(k + 1) * w // 4], a[-r:, k * w // 4:(k + 1) * w // 4]
            elif side == 2: L, A = lum[k * h // 4:(k + 1) * h // 4, :r], a[k * h // 4:(k + 1) * h // 4, :r]
            else: L, A = lum[k * h // 4:(k + 1) * h // 4, -r:], a[k * h // 4:(k + 1) * h // 4, -r:]
            m = A < 0.5
            if m.mean() >= 0.5:
                segs.append(float(L[m].mean())); sds.append(float(L[m].std()))
    if len(segs) < 4:
        return 0.0, float(lum.mean()), 0.0
    return float(max(segs) - min(segs)), float(np.median(segs)), float(np.median(sds))


def hard_cut(rgb, a8):
    """Stacked strips / sliced cards: a single row boundary with a long straight alpha edge (>= 12% of the width), or a luminance step
    across the visible card far above the typical row-to-row step. Returns (score %, kind)."""
    v = a8 >= 128
    h, w = v.shape
    e = (v[2:h - 3] != v[3:h - 2])                      # horizontal alpha edges per row boundary
    best = 0
    for row in e[e.sum(1) > 0.04 * w]:                   # longest straight run (leaflet tips are short, cuts are long)
        d = np.diff(np.concatenate([[0], row.astype(np.int8), [0]]))
        st, en = np.where(d == 1)[0], np.where(d == -1)[0]
        best = max(best, int((en - st).max()))
    alpha_score = best / w * 100
    lum = rgb.astype(np.float32).mean(-1)
    both = v[2:h - 3] & v[3:h - 2]
    d = np.abs(lum[2:h - 3] - lum[3:h - 2])
    cnt = both.sum(1)
    rowd = np.where(cnt > 0.08 * w, (d * both).sum(1) / np.maximum(cnt, 1), np.nan)
    ok = ~np.isnan(rowd)
    lum_ratio = float(np.nanmax(rowd) / (np.nanmedian(rowd) + 2.0)) if ok.sum() > 8 else 0.0
    return round(alpha_score, 1), round(lum_ratio, 2)


def shape_stats(a8):
    """Largest visible component: circularity 4*pi*A/P^2 (P = boundary length from 4-neighbour edges, ~1 for a disk, lower for ragged),
    and the biggest enclosed hole as % of the outline (donut rings)."""
    from scipy import ndimage as ndi
    v = a8 >= 128
    lab, n = ndi.label(v)
    if not n:
        return 0.0, 0.0
    sizes = ndi.sum(v, lab, range(1, n + 1))
    m = lab == (int(np.argmax(sizes)) + 1)
    p = float((m[1:] != m[:-1]).sum() + (m[:, 1:] != m[:, :-1]).sum()) * (np.pi / 4)  # 4-neighbour edge count -> euclidean length
    circ = float(4 * np.pi * m.sum() / max(p, 1) ** 2)
    filled = ndi.binary_fill_holes(m)
    hl, hn = ndi.label(filled & ~m)
    hole = float(ndi.sum(filled & ~m, hl, range(1, hn + 1)).max() / filled.sum() * 100) if hn else 0.0
    return round(circ, 3), round(hole, 2)


def crop_touch(a8, exempt=''):
    """% of each image side covered by the visible card (alpha >= 128) in the outermost 2 px; returns the worst side.
    exempt='bottom': grass is rooted on the bottom edge, so that side does not count."""
    v = a8 >= 128
    sides = [v[:2].any(0), v[:, :2].any(1), v[:, -2:].any(1)] + ([] if exempt == 'bottom' else [v[-2:].any(0)])
    pct = sorted((float(s.mean() * 100) for s in sides), reverse=True)
    if exempt == 'one':  # stem / branch attachment: exactly one side may be touched, any other side counts
        pct = pct[1:]
    elif len(pct) > 1 and pct[0] <= STEM_EDGE_MAX and pct[1] <= 2.0:  # 0.1.52: one narrow crossing is the cut stem
        pct = pct[1:]
    return round(pct[0], 2)


def edge_halo(rgb, a8):
    """Tester metric: % of edge texels (visible, touching the cut) darker than 0.7x the local interior luminance."""
    from scipy import ndimage as ndi
    lum = rgb.astype(np.float32).mean(-1)
    v = a8 >= 128
    edge = v & ~ndi.binary_erosion(v)
    core = ndi.binary_erosion(v, iterations=3)
    if not edge.any() or not core.any():
        return 0, 0.0
    num = ndi.gaussian_filter(lum * core, 4, mode='nearest'); den = ndi.gaussian_filter(core.astype(np.float32), 4, mode='nearest')
    local = np.where(den > 1e-3, num / np.maximum(den, 1e-3), lum[core].mean())
    dark = edge & (lum < 0.7 * local)
    return int(dark.sum()), round(float(dark.sum() / edge.sum() * 100), 2)


def _rim_and_bleed(rgb, a, core=None, bgc=None):
    """Edge erode + bleed: rim texels darker than 0.85x their local interior take the nearest core colour,
    and every texel under the 0.5 cut takes the (5x5 smoothed) nearest core colour."""
    from scipy import ndimage as ndi
    v = a >= 0.5
    if core is None:
        core = ndi.binary_erosion(v, iterations=2)
    if not core.any():
        core = v
    if not core.any():
        return rgb
    lum = rgb.mean(-1)
    num = ndi.gaussian_filter(lum * core, 4, mode='nearest'); den = ndi.gaussian_filter(core.astype(np.float32), 4, mode='nearest')
    local = np.where(den > 1e-3, num / np.maximum(den, 1e-3), lum[core].mean())
    # leaf texels only: core texels that are not dark/backdrop-mixed (fuzzy moss and salal edges keep mixed texels in the core)
    leaf = core & (lum >= 0.85 * local)
    if bgc is not None:
        cm = ndi.uniform_filter(rgb * leaf[..., None], size=(9, 9, 1)) / np.maximum(ndi.uniform_filter(leaf.astype(np.float32), 9), 1e-3)[..., None]
        leaf &= np.linalg.norm(rgb - bgc, axis=-1) > 0.5 * np.linalg.norm(cm - bgc, axis=-1)
    if leaf.sum() < 0.3 * core.sum():
        leaf = core
    _, (iy, ix) = ndi.distance_transform_edt(~leaf, return_indices=True)
    nearest = rgb[iy, ix]
    rim = v & ~core & (lum < 0.85 * local)
    if bgc is not None:  # fringe texels that look more like the backdrop than the leaf (soft edge grown by the blur)
        rim |= v & ~core & (np.linalg.norm(rgb - bgc, axis=-1) < np.linalg.norm(rgb - nearest, axis=-1))
    rgb = np.where(rim[..., None], nearest, rgb)
    # fill under the cut: leaf-weighted average (never mixes in backdrop/rim texels), nearest leaf colour beyond its reach
    lw = leaf.astype(np.float32)
    acc = ndi.gaussian_filter(rgb * lw[..., None], (2, 2, 0), mode='nearest'); wsum = ndi.gaussian_filter(lw, 2, mode='nearest')
    near_leaf = (wsum > 0.05)[..., None]
    field = np.where(near_leaf, acc / np.maximum(wsum, 1e-3)[..., None], ndi.uniform_filter(nearest, size=(5, 5, 1)))
    return np.where(v[..., None], rgb, field)


BG_RANGE_MAX = 28.0   # border luminance spread (gradient / vignette)
BG_BLACK_MAX = 70.0   # black backdrop that came out grey/light
SKIN_MAX = 2.0        # % of the subject in skin hues (a finger or hand in the shot), measured before the colour pass
INNER_HOLE_MAX = 8.0  # one enclosed see-through hole bigger than this % of the outline (donut / ring); leaflet gaps are small
ROUND_MAX = 0.55      # clump cards: balls, caps and orbs are near-circular and smooth; moss cushions are ragged
BG_TEX_MAX = 9.0      # textured border (moss / ground filling the frame): median per-segment luminance std


HOLE_MAX_FRAC = 0.005   # enclosed see-through holes below 0.5% of the leaf area are filled (real gaps between leaves are larger)
SPECK_MAX_FRAC = 0.0005  # near-black solid specks inside a leaf below 0.05% of the leaf area are repainted from their surroundings


def _fill_small_holes_and_despeckle(a, rgb, bgc):
    """Foliage cards: (1) fill small enclosed alpha holes (the black-key matte punched dark leaf texels), colour from the
    surrounding leaf; (2) light despeckle: tiny near-black spots with solid alpha inside a leaf are repainted with a local median."""
    from scipy import ndimage as ndi
    fixes = {'holesFilled': 0, 'holePx': 0, 'specksFixed': 0, 'speckPx': 0}
    solid = a >= 0.5
    leaf = int(solid.sum())
    if leaf < 100:
        return a, rgb, fixes
    holes = ndi.binary_fill_holes(solid) & ~solid
    lab, n = ndi.label(holes)
    med = None
    if n:
        sz = ndi.sum(holes, lab, range(1, n + 1))
        small = np.zeros(n + 1, bool); small[1:] = sz < HOLE_MAX_FRAC * leaf
        fill = small[lab]
        if fill.any():
            _, (iy, ix) = ndi.distance_transform_edt(~solid, return_indices=True)
            rgb = rgb.copy(); rgb[fill] = rgb[iy[fill], ix[fill]]
            a = a.copy(); a[fill] = 1.0
            fixes['holesFilled'] = int(small.sum()); fixes['holePx'] = int(fill.sum())
            solid = a >= 0.5
    lum = rgb[..., :3].mean(-1)
    inner = ndi.binary_erosion(solid, iterations=2)
    dark = inner & (lum < 28)
    lab2, n2 = ndi.label(dark)
    if n2:
        sz2 = ndi.sum(dark, lab2, range(1, n2 + 1))
        sm = np.zeros(n2 + 1, bool); sm[1:] = sz2 < max(4, SPECK_MAX_FRAC * leaf)
        spk = sm[lab2]
        if spk.any():
            med = np.dstack([ndi.median_filter(rgb[..., c], size=7) for c in range(3)])
            # median can itself be dark on dense speckle: take the brighter of median and nearest non-dark leaf texel
            ok = solid & ~dark
            _, (iy, ix) = ndi.distance_transform_edt(~ok, return_indices=True)
            near = rgb[iy, ix]
            rep = np.where((med.mean(-1) >= 28)[..., None], med, near)
            rgb = rgb.copy(); rgb[spk] = rep[spk]
            fixes['specksFixed'] = int(sm.sum()); fixes['speckPx'] = int(spk.sum())
    return a, rgb, fixes


def alpha_cleanup(rgba, bg=0.5, noise=0.5, softness=0.5, matte='key', out_size=0, expect_bg=None, crop_exempt='', shape='', repair=False, cov_min=None):
    from scipy import ndimage as ndi
    f = rgba.astype(np.float32)
    rgb = f[..., :3].copy()
    h, w = rgb.shape[:2]
    a = f[..., 3] / 255
    bg_share, bgc = 1.0, None
    if a.min() > 0.99:
        a, bgc, bg_share = MATTES.get(matte, matte_key)(rgb, bg)
    else:
        lo = 0.5 * bg
        a = np.clip((a - lo) / max(1e-3, 1 - lo), 0, 1)
    holes_src = holes_fixed = 0.0
    if bgc is not None:
        # key only the backdrop connected to the image edge: enclosed regions that do not look like the backdrop are leaf (glossy highlights, veins)
        bgish = np.linalg.norm(rgb - bgc, axis=-1) < 24  # near-exact backdrop only
        outline = ndi.binary_fill_holes(a >= 0.5)
        enclosed = outline & (a < 0.5)
        holes_src = float((outline & ndi.binary_dilation(bgish, iterations=2)).sum())  # real see-through gaps in the source (+2 px antialiasing)
        fill = enclosed & ~bgish
        a = np.where(fill, 1.0, a)
        holes_fixed = float(fill.sum())
    a_key = a.copy()
    bg_range, bg_lum, bg_tex = border_stats(rgb, a_key, max(4, h // 64))
    min_area = int(2 + noise * 0.0004 * h * w)
    a, removed = _hard_clean(a, min_area)
    if noise > 0:
        a = ndi.median_filter(a, size=3)
    # decontaminate: un-mix the background out of soft key texels, fg = (I - (1-a) bg) / a
    if bgc is not None:
        soft = (a_key > 0.05) & (a_key < 0.98)
        ak = np.maximum(a_key, 0.25)[..., None]
        unmixed = np.clip((rgb - (1 - ak) * bgc) / ak, 0, 255)
        rgb = np.where(soft[..., None], unmixed, rgb)
        if bgc[0] > 150 and bgc[2] > 150 and bgc[1] < 110:  # magenta despill: R,B may not both exceed G
            m = np.minimum(rgb[..., 0], rgb[..., 2])
            sp = np.clip(m - rgb[..., 1], 0, None)
            rgb[..., 0] -= sp; rgb[..., 2] -= sp
    solid = a >= 0.5
    core = ndi.binary_erosion(solid, iterations=2)
    if not core.any():
        core = solid
    if softness > 0:
        a = ndi.gaussian_filter(a, 0.3 + 1.5 * softness)
    kexp = 1.5 + 2.5 * (1 - softness)
    a = 1 - (1 - np.clip(a, 0, 1)) ** kexp
    a, r2 = _hard_clean(a, min_area)  # blur + falloff can lift tiny bumps over the cut again
    removed += r2
    a, far = _drop_far(a)
    removed += far
    rgb = _rim_and_bleed(rgb, a, core, bgc)
    if out_size and out_size != h:
        # grass cards are 512: Lanczos RGB and A separately (PIL premultiplies RGBA), then redo rim + bleed at the export size
        rgb = np.asarray(Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8), 'RGB').resize((out_size, out_size), Image.LANCZOS), np.float32)
        a = np.asarray(Image.fromarray(np.round(np.clip(a, 0, 1) * 255).astype(np.uint8), 'L').resize((out_size, out_size), Image.LANCZOS), np.float32) / 255
        min_area = max(2, int(min_area * (out_size / h) ** 2))
        a, r3 = _hard_clean(a, min_area)
        removed += r3
        rgb = _rim_and_bleed(rgb, a, None, bgc)
    a, rgb, fixes = _fill_small_holes_and_despeckle(a, rgb, bgc) if repair else (a, rgb, {})  # Klein cards only
    a8 = np.round(a * 255).astype(np.uint8)
    out = np.dstack([np.clip(rgb, 0, 255).astype(np.uint8), a8])
    # checks (the app's ok flag)
    v = a8 >= 128
    lab2, n2 = ndi.label(v)
    specks = 0
    if n2:
        specks = int((ndi.sum(v, lab2, range(1, n2 + 1)) < min_area).sum())
    halo, halo_pct = edge_halo(out[..., :3], a8)
    lum = out[..., :3].astype(np.float32).mean(-1)
    mean_l = float(lum[v].mean()) if v.any() else 0
    # colour bleed: texels just under the cut carry the colour of their nearest visible texel (not the backdrop, not black)
    under = (~v) & ndi.binary_dilation(v, iterations=2)
    bleed_ok = bool(v.any())
    if v.any() and under.any():
        _, (iy, ix) = ndi.distance_transform_edt(~v, return_indices=True)
        fo3 = out[..., :3].astype(np.float32)
        d_near = np.linalg.norm(fo3 - fo3[iy, ix], axis=-1)[under]
        d_bg = np.linalg.norm(fo3[under] - bgc, axis=-1).mean() if bgc is not None else 255.0
        bleed_ok = bool(d_near.mean() < max(40.0, 0.35 * d_bg))  # textured leaves (moss) vary; it must still be far from the backdrop
    cov = round(float(v.mean()) * 100, 1)
    ring = (v & ~ndi.binary_erosion(v)) | ((~v) & ndi.binary_dilation(v, iterations=4))
    fo = out[..., :3].astype(np.float32)
    mag = (np.minimum(fo[..., 0], fo[..., 2]) - fo[..., 1]) > 30
    mag_pct = round(float(mag[ring].mean() * 100), 2) if ring.any() else 0.0
    magenta_bg = bgc is not None and bgc[0] > bgc[1] + 60 and bgc[2] > bgc[1] + 60  # only a magenta backdrop can leave a magenta fringe
    cropped = crop_touch(a8, crop_exempt)
    outline8 = ndi.binary_fill_holes(v)
    holes_out = float((outline8 & ~v).sum()) * (h / a8.shape[0]) ** 2
    hole_grow = holes_out > 1.5 * holes_src + 0.01 * float(outline8.sum()) * (h / a8.shape[0]) ** 2 if bgc is not None else False
    cut_alpha, cut_lum = hard_cut(out[..., :3], a8)
    circ, inner_hole = shape_stats(a8)
    not_plain = matte == 'key' and (bg_share < 0.6 or bg_range > BG_RANGE_MAX or bg_tex > BG_TEX_MAX or (expect_bg == 'black' and bg_lum > BG_BLACK_MAX))
    reasons = [x for x, bad in (('cropped', cropped > 2.0), ('hard cut', cut_alpha >= 15 or cut_lum >= 6), ('holes in leaf', hole_grow), ('inner hole', inner_hole > (3.0 if shape == 'clump' else INNER_HOLE_MAX)), ('too round', shape == 'clump' and circ > ROUND_MAX), ('specks', specks > 0), ('dark edges', halo_pct >= 3), ('colour bleed', not bleed_ok),
                                ('coverage', not (COV_MIN if cov_min is None else cov_min) <= cov <= 95), ('background not plain', not_plain), ('magenta fringe', magenta_bg and mag_pct >= 0.5)) if bad]
    return out, {**fixes, 'specksRemoved': removed, 'specks': specks, 'halo': halo, 'haloPct': halo_pct, 'bleedOk': bleed_ok, 'coverage': cov,
                 'bgPlain': round(bg_share, 2), 'bgRange': round(bg_range, 1), 'bgTex': round(bg_tex, 1), 'bgLum': round(bg_lum, 1), 'cropPct': cropped, 'circularity': circ, 'innerHolePct': inner_hole, 'holesSrcPct': round(holes_src / (h * w) * 100, 2), 'holesOutPct': round(holes_out / (h * w) * 100, 2), 'holesFilledPct': round(holes_fixed / (h * w) * 100, 2), 'cutAlpha': cut_alpha, 'cutLum': cut_lum, 'farRemoved': far, 'magentaPct': mag_pct, 'bg': None if bgc is None else [int(x) for x in bgc], 'matte': matte,
                 'fail': reasons, 'ok': not reasons}


def cmd_alpha(a):
    t0 = time.time()
    rgba = load_rgba(a['path'])
    out, chk = alpha_cleanup(rgba, float(a.get('bg', 0.5)), float(a.get('noise', 0.5)), float(a.get('softness', 0.5)), a.get('matte', 'key'), int(a.get('outSize', 0) or 0), a.get('backdrop'), a.get('cropExempt', ''), a.get('shape', ''), repair=bool(a.get('repair')), cov_min=COV_MIN_FAM.get(shape_family(a)))
    if a.get('silCut') and a.get('silMask') and os.path.isfile(a['silMask']):
        out, sc = sil_cut(out, load_rgba(a['silMask'])[..., 0] > 127, float(a.get('silGrow', SIL_GROW)))
        chk.update(sc)
        if sc['shapeCutPct'] > SHAPE_CUT_MAX:
            chk['fail'] = chk.get('fail', []) + ['shape cut']; chk['ok'] = False
    nm = a.get('name', 'alpha_clean')
    return {'ok': True, 'before': save(rgba, a['outDir'], nm + '_before'), 'image': save(out, a['outDir'], nm), 'checks': chk, 'ms': round((time.time() - t0) * 1000)}


def cmd_ping(a):
    info = {'ok': True, 'python': sys.version.split()[0], 'models': {'sd15': have(SD_DIR), 'inpaint': have(INPAINT_DIR), 'lcm': os.path.isfile(os.path.join(LCM_DIR, 'pytorch_lora_weights.safetensors'))}}
    try:
        info['registry'] = {m['id']: model_installed(m) for m in load_registry()['models']}
    except Exception as e:  # noqa
        info['registryError'] = str(e)
    try:
        import torch
        info.update(torch=torch.__version__, cuda=torch.version.cuda, gpu=torch.cuda.get_device_name(0) if torch.cuda.is_available() else None)
    except Exception as e:  # noqa
        info.update(torch=None, error=str(e))
    return info


CMDS = {'ping': cmd_ping, 'generate': cmd_generate, 'seam': cmd_seam, 'tileable': cmd_tileable, 'derive': cmd_derive, 'alpha': cmd_alpha, 'silhouettes': cmd_silhouettes, 'kleinDefaults': cmd_klein_defaults, 'refPreview': cmd_ref_preview, 'shapegen': cmd_shapegen,
        'models': cmd_models, 'modelDownload': cmd_model_download, 'modelCancel': cmd_model_cancel, 'modelRemove': cmd_model_remove,
        'modelStatus': cmd_model_status, 'modelUnload': cmd_model_unload}


def run(cmd, args):
    try:
        if cmd not in CMDS:
            return {'ok': False, 'error': f'unknown command {cmd}'}
        return CMDS[cmd](args or {})
    except Refusal as e:  # expected (not enough memory): one log line, the message as-is
        log('refused %s: %s' % (cmd, e))
        return {'ok': False, 'error': str(e), 'refused': True, 'ramStop': str(e)}
    except Exception as e:  # report, never crash the server
        import traceback
        log(traceback.format_exc())
        return {'ok': False, 'error': f'{type(e).__name__}: {e}'}
    finally:  # gc.collect + torch.cuda.empty_cache after each GPU request
        if cmd in ('generate', 'tileable', 'derive'):
            _free_cuda()


import threading as _threading
_RUN_LOCK = _threading.Lock()
_LAST_ACT = [time.time()]
SD_IDLE_S = float(os.environ.get('TEXGEN_SD_IDLE_S') or 300)


def _sd_idle_tick(now=None):
    """Free SD1.5's ~2 GB of VRAM after SD_IDLE_S idle seconds. Klein already offloads to system RAM after each generate."""
    now = time.time() if now is None else now
    sd = _pipe is not None or _inp is not None or globals().get('_cn_pipe') is not None
    if not sd or _job or SD_IDLE_S <= 0 or now - _LAST_ACT[0] < SD_IDLE_S:
        return False
    if not _RUN_LOCK.acquire(blocking=False):
        return False
    try:
        if _job or now - _LAST_ACT[0] < SD_IDLE_S:
            return False
        _unload_sd()
        log('SD1.5 idle %.0f s: VRAM released' % (now - _LAST_ACT[0]))
        return True
    finally:
        _RUN_LOCK.release()


def _sd_idle_loop():
    def loop():
        while True:
            time.sleep(15)
            try:
                _sd_idle_tick()
            except Exception:  # noqa
                pass
    _threading.Thread(target=loop, daemon=True).start()


def main():
    if len(sys.argv) > 1 and sys.argv[1] == '--serve':
        global _BOOT_RSS
        _BOOT_RSS = _rss()
        _sd_idle_loop()
        _mem_file_loop(os.environ.get('TEXGEN_MEMFILE') or os.path.join(os.path.dirname(LOG), 'texgen_mem.json'))
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except Exception:
                continue
            if req.get('cmd') == 'shutdown':  # Electron restart (Unload / keep-loaded off / recycle): answer, then exit
                log('shutdown requested (%s), rss %.2f GB' % ((req.get('args') or {}).get('reason', '?'), _rss() / 2 ** 30))
                sys.stdout.write(json.dumps({'ok': True, 'id': req.get('id'), 'shutdown': True}) + '\n')
                sys.stdout.flush()
                os._exit(0)  # no torch teardown: the OS takes the whole address space back at once
            with _RUN_LOCK:
                res = run(req.get('cmd'), req.get('args'))
                _LAST_ACT[0] = time.time()
            res.setdefault('pid', os.getpid())
            res['id'] = req.get('id')
            sys.stdout.write(json.dumps(res) + '\n')
            sys.stdout.flush()
    elif len(sys.argv) > 1:
        args = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
        print(json.dumps(run(sys.argv[1], args), indent=1))
    else:
        print(__doc__)


if __name__ == '__main__':
    main()
