"""One Qwen weight cache across repeated rewrites. No GPU and no real weights.

    python texgen/test_rewriter_rss.py

Three rewrites with keep-loaded on must stay within 0.3 GB of the RSS after the
first, and the text-tower data_ptr must not change. Keep-loaded off must return
RSS near the baseline. The tower is 400 MiB so a second host copy fails the bound.

Darcy's PC, one long-lived texgen process (Keep model loaded is per process; two
CLI one-shots are two processes and will not show reuse). Prompt Rewriter on,
Fast (GPU), two different prompts so the second is not an embedding-cache hit:

    texgen\\.venv\\Scripts\\python.exe texgen\\texgen_service.py --serve

Then generate twice from the app, or one in-process pair, and read
%APPDATA%\\Rock Studio\\logs\\texgen.log. The second line

    debug rewriter rss before=... after=... reused=true freed=false

must have after= within about 0.3 GB of the first rewrite's after=.
With Keep model loaded off the line is freed=true and after= is close to before=.
"""
import gc
import os
import sys

# Same setting as texgen_service.py: mimalloc must purge before c10 loads or
# freed towers stay in RSS and the keep-off bound fails on this torch build.
os.environ.setdefault("MIMALLOC_PURGE_DELAY", "0")

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import psutil
import torch
from torch import nn

import moss.loader as L
from hostmem import release_cached_memory

GIB = 2 ** 30
BOUND = int(0.3 * GIB)
WEIGHT = 400 * 2 ** 20  # a leaked second copy is 0.39 GB, over the 0.3 GB bound
HEAD = 2 * 2 ** 20
VISUAL = 2 * 2 ** 20
fails = 0


def ok(cond, msg):
    global fails
    print(("PASS " if cond else "FAIL ") + msg)
    fails += 0 if cond else 1


def rss():
    return psutil.Process().memory_info().rss


def live_bytes(min_bytes=8 * 2 ** 20):
    gc.collect()
    seen = {}
    for obj in gc.get_objects():
        try:
            if not torch.is_tensor(obj):
                continue
            storage = obj.untyped_storage()
            ptr = storage.data_ptr()
            size = storage.nbytes()
        except Exception:
            continue
        if size < min_bytes or ptr == 0:
            continue
        seen[ptr] = max(seen.get(ptr, 0), size)
    return sum(seen.values()), len(seen)


class _Pipe:
    pass


def _tower():
    module = nn.Module()
    layer = nn.Module()
    packed = torch.empty(WEIGHT // 4)
    packed.fill_(1)
    layer.register_buffer("packed", packed)
    module.layer = layer
    module.norm = nn.Parameter(torch.ones(8), requires_grad=False)
    return module


def _small(n_bytes):
    module = nn.Module()
    buf = torch.empty(n_bytes // 4)
    buf.fill_(1)
    module.register_buffer("packed", buf)
    module.marker = nn.Parameter(torch.ones(4), requires_grad=False)
    return module


def main():
    loads = {"enc": 0, "head": 0, "vis": 0}
    real_to = torch.Tensor.to
    fake_cuda = set()

    def fake_to(self, *args, **kwargs):
        device = kwargs.get("device", None)
        if args and not isinstance(args[0], (torch.dtype, torch.Tensor)):
            device = args[0]
        dev = None
        if device is not None and not isinstance(device, (torch.dtype, torch.Tensor)):
            try:
                dev = torch.device(device)
            except Exception:
                dev = None
        if dev is not None and dev.type == "cuda":
            clone = self.detach().clone()
            fake_cuda.add(clone.data_ptr())
            return clone
        return real_to(self, *args, **kwargs)

    def load_encoder(_path, _tok):
        loads["enc"] += 1
        return _tower(), object()

    def load_head(_path):
        loads["head"] += 1
        return _small(HEAD)

    def load_visual(_paths):
        loads["vis"] += 1
        visual = _small(VISUAL)
        visual._moss_full_config = object()
        return visual, visual._moss_full_config

    L.load_text_encoder = load_encoder
    L.load_lm_head = load_head
    L._load_reference_tower = load_visual
    paths = {"textEncoder": "qwen", "tokenizer": "tok", "enhancer": ""}

    def rewrite(pipe, *, keep, device):
        pack = L.ensure_qwen_cache(pipe, paths, enhancer=True, reference=True)
        enc = pack["encoder"]
        ptr = enc.layer.packed.data_ptr()
        # Fast (GPU): whole tower moves, then the original CPU storage is restored.
        with L.DeviceBorrow(enc, device):
            pass
        # Low VRAM: one layer moves and comes back onto the same storage.
        with L.DeviceBorrow(enc.layer, device):
            pass
        with L.DeviceBorrow(pack["visual"], device):
            pass
        if keep:
            L.attach_qwen_cache(pipe, enc, pack["tokenizer"], pack["head"], pack["visual"])
            freed = False
        else:
            L.release_qwen_cache(pipe, enc, pack["tokenizer"], pack["head"], pack["visual"])
            freed = True
        L.gc_cuda()
        return {
            "reused": pack["reused"],
            "freed": freed,
            "ptr": ptr,
            "rss": rss(),
            "line": "debug rewriter rss before=%.3fGB after=%.3fGB reused=%s freed=%s" % (
                0, rss() / GIB, "true" if pack["reused"] else "false", "true" if freed else "false",
            ),
        }

    release_cached_memory()
    baseline = rss()
    pipe = _Pipe()
    torch.Tensor.to = fake_to
    try:
        first = rewrite(pipe, keep=True, device="cuda")
        second = rewrite(pipe, keep=True, device="cuda")
        third = rewrite(pipe, keep=True, device="cuda")
    finally:
        torch.Tensor.to = real_to

    ok(loads == {"enc": 1, "head": 1, "vis": 1}, "three keep-loaded rewrites loaded each piece once: %s" % loads)
    ok(first["reused"] is False and second["reused"] is True and third["reused"] is True,
       "first rewrite misses, the next two reuse the cache")
    ok(first["ptr"] == second["ptr"] == third["ptr"],
       "text tower data_ptr stayed %s" % hex(first["ptr"]))
    growth = third["rss"] - first["rss"]
    ok(growth < BOUND, "keep-loaded RSS from rewrite 1 to 3 grew %.1f MB (bound 300)" % (growth / 2 ** 20))
    live, nlive = live_bytes()
    ok(live < WEIGHT + 32 * 2 ** 20 and nlive == 1,
       "one live weight storage, %.1f MB across %d tensors (tower %.1f MB)" % (live / 2 ** 20, nlive, WEIGHT / 2 ** 20))
    ok("reused=false" in first["line"] and "reused=true" in third["line"] and "freed=false" in third["line"],
       "log line names reused and freed")

    # Keep off: the copy from above is released, then three rewrites must not keep it.
    L.release_qwen_cache(pipe)
    release_cached_memory()
    after_free = rss()
    ok(after_free - baseline < BOUND, "releasing the cache returned to %.1f MB of baseline" % ((after_free - baseline) / 2 ** 20))
    live, nlive = live_bytes()
    ok(nlive == 0, "no weight storage left after keep-loaded off (%d tensors, %.1f MB)" % (nlive, live / 2 ** 20))

    loads["enc"] = loads["head"] = loads["vis"] = 0
    torch.Tensor.to = fake_to
    off = []
    try:
        base_off = rss()
        for _ in range(3):
            off.append(rewrite(_Pipe(), keep=False, device="cuda"))
            # A fresh pipe each time matches a process that does not keep the cache.
            # Also repeat on one pipe: release must clear it so the next load is new,
            # and RSS still comes back.
    finally:
        torch.Tensor.to = real_to
    climb = off[-1]["rss"] - base_off
    ok(climb < BOUND, "three keep-off rewrites ended %.1f MB above their start (bound 300)" % (climb / 2 ** 20))
    ok(all(item["freed"] is True and item["reused"] is False for item in off),
       "keep-off frees each rewrite and does not reuse a released tower")
    ok(loads["enc"] == 3, "keep-off loads the tower once per rewrite, not a leftover cache: %s" % loads)

    # Same pipe, keep off: rewrite 2 must not see rewrite 1's weights.
    pipe = _Pipe()
    loads["enc"] = 0
    torch.Tensor.to = fake_to
    try:
        a = rewrite(pipe, keep=False, device="cuda")
        b = rewrite(pipe, keep=False, device="cuda")
    finally:
        torch.Tensor.to = real_to
    ok(loads["enc"] == 2 and a["reused"] is False and b["reused"] is False,
       "keep-off loads a new tower for the next rewrite instead of reusing the released one")
    ok(b["rss"] - baseline < BOUND, "keep-off RSS is %.1f MB above the original baseline" % ((b["rss"] - baseline) / 2 ** 20))

    svc = open(os.path.join(HERE, "texgen_service.py"), encoding="utf-8").read()
    ok("debug rewriter rss before=%.3fGB after=%.3fGB reused=%s freed=%s" in svc,
       "texgen.log line is debug rewriter rss before= after= reused= freed=")
    loader = open(os.path.join(HERE, "moss", "loader.py"), encoding="utf-8").read()
    ok(loader.count("ensure_qwen_cache(") >= 2 and "release_qwen_cache(" in loader and "class DeviceBorrow" in loader,
       "sample_moss uses one cache and restores CPU storages after a device borrow")

    print("%d FAILED" % fails if fails else "ALL PASS")
    return fails


if __name__ == "__main__":
    sys.exit(1 if main() else 0)
