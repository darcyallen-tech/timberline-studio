"""Give freed host memory back to the OS.

Foliage retries run in one long-lived process. PyTorch's pinned-host cache keeps
every `.to("cpu")` and offload staging block until an explicit empty: deleting the
tensor only moves it onto the allocator free list, and `torch.cuda.empty_cache`
does not touch that list. `torch._C._host_emptyCache` is the old CUDA-only name
and is missing on current builds, so a bare call there is a no-op. glibc likewise
keeps large arenas until `malloc_trim`. PyTorch links mimalloc, which ignores
`_heapmin`; `MIMALLOC_PURGE_DELAY=0` has to be set before c10 loads (the service
does that) or a freed tower stays in RSS.
"""
import ctypes
import gc
import os


def release_cached_memory():
    """Drop unreferenced host and device cache blocks. Safe with no GPU."""
    gc.collect()
    try:
        import torch
    except Exception:
        torch = None
    if torch is not None:
        try:
            cuda = getattr(torch, "cuda", None)
            if cuda is not None and cuda.is_available():
                cuda.synchronize()
                cuda.empty_cache()
                ipc = getattr(cuda, "ipc_collect", None)
                if ipc is not None:
                    ipc()
        except Exception:
            pass
        acc = getattr(torch, "accelerator", None)
        empty_host = getattr(acc, "empty_host_cache", None) if acc is not None else None
        if empty_host is not None:
            try:
                empty_host()
            except Exception:
                pass
        for name in ("_host_emptyCache", "_accelerator_emptyHostCache"):
            fn = getattr(getattr(torch, "_C", None), name, None)
            if fn is None:
                continue
            try:
                fn()
            except Exception:
                pass
    if os.name == "nt":
        try:
            ctypes.CDLL("ucrtbase")._heapmin()
        except Exception:
            pass
    else:
        try:
            ctypes.CDLL("libc.so.6").malloc_trim(0)
        except Exception:
            pass


def park_modules(pipe):
    """Move accelerator parameters back to CPU without reinstalling offload hooks.

    `maybe_free_model_hooks` removes the hooks and calls `enable_model_cpu_offload`
    again, which allocates a fresh host copy. A module that is already on CPU is
    left on its existing storage.
    """
    if pipe is None:
        return
    try:
        import torch
    except Exception:
        return
    for name in ("text_encoder", "transformer", "vae", "unet", "text_encoder_2"):
        mod = getattr(pipe, name, None)
        if mod is None or not hasattr(mod, "parameters"):
            continue
        try:
            device = next(mod.parameters()).device
        except (StopIteration, Exception):
            continue
        if device.type in ("cpu", "meta"):
            continue
        try:
            mod.to("cpu")
        except Exception:
            pass
    release_cached_memory()
