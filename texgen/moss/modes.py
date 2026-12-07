"""MOSS-Image speed and memory policy. Pure functions, no torch.

The same thresholds live in src/lib/mossModes.ts. Tests check both.
"""
from __future__ import annotations

GiB = 1 << 30

# 16 GB cards report a little under 16384 MiB. A 5070 Ti reports 16303.
RESIDENT_MIN_TOTAL_MB = 15 * 1024
RESIDENT_MIN_FREE_MB = 12 * 1024
RESIDENT_LORA_MIN_FREE_MB = 13 * 1024

STANDARD_STEPS = 20
STANDARD_GUIDANCE = 3.0
DMD_STEPS = 8
DMD_GUIDANCE = 1.0
DMD_STRENGTH = 1.0

# Dequantized bf16 DiT plus the W4A8 encoder, before the encoder is dropped.
MOSS_LOAD_RAM_BYTES = 22 * GiB
MOSS_RAM_TOTAL_MIN_GB = 24
MOSS_RAM_TOTAL_OK_GB = 32
MOSS_RAM_FREE_MIN_GB = 20
MOSS_RAM_FREE_OK_GB = 24
MOSS_RAM_CEILING = 0.80


def resolution_allows_resident(height, width):
    """512x512 and 512x768 only. 1024 stays on block offload."""
    pair = tuple(sorted((int(height), int(width))))
    return pair in {(512, 512), (512, 768)}


# Packed W4A8 Qwen3.5-9B plus a chunked LM head is about 5.5 GB, and the DiT is
# off the GPU while Qwen runs. 9 GB free leaves room for activations and the KV cache.
REWRITER_FAST_FREE_MB = 9 * 1024


def resolve_rewriter_mode(requested, free_mb, *, cuda=True):
    """`gpu` keeps Qwen resident and decodes with the hybrid cache. `stream` is one layer at a time.

    Auto uses the GPU path only when CUDA is up and at least `REWRITER_FAST_FREE_MB` is free.
    The caller measures that after the resident DiT has been moved off the GPU.
    """
    raw = (requested or "auto").strip().lower().replace("_", " ").replace("-", " ")
    raw = raw.replace("(", " ").replace(")", " ")
    raw = " ".join(raw.split())
    aliases = {
        "auto": "auto",
        "fast": "gpu", "gpu": "gpu", "fast gpu": "gpu", "resident": "gpu",
        "stream": "stream", "low vram": "stream", "lowvram": "stream", "layer": "stream",
        "layer stream": "stream", "cpu": "stream",
    }
    choice = aliases.get(raw, "auto")
    free_mb = int(free_mb or 0)
    if not cuda:
        if choice == "gpu":
            reason = "Fast GPU was requested, but CUDA is not available, so the Prompt Rewriter streams one layer at a time."
        elif choice == "stream":
            reason = "Low-VRAM layer streaming selected."
        else:
            reason = "CUDA is not available, so the Prompt Rewriter streams one layer at a time."
        requested_name = choice if choice in {"gpu", "stream"} else "auto"
        return {"mode": "stream", "requested": requested_name, "reason": reason}
    if choice == "stream":
        return {"mode": "stream", "requested": "stream", "reason": "Low-VRAM layer streaming selected."}
    if choice == "gpu":
        return {
            "mode": "gpu", "requested": "gpu",
            "reason": "Fast GPU Prompt Rewriter selected. Qwen stays on the GPU for the rewrite and the prompt encode, with KV cache.",
        }
    if free_mb >= REWRITER_FAST_FREE_MB:
        return {
            "mode": "gpu", "requested": "auto",
            "reason": "Auto: %.1f GB free after the DiT is offloaded, so the Prompt Rewriter stays on the GPU." % (free_mb / 1024),
        }
    return {
        "mode": "stream", "requested": "auto",
        "reason": "Auto: %.1f GB free is under %d GB, so the Prompt Rewriter streams one layer at a time." % (free_mb / 1024, REWRITER_FAST_FREE_MB // 1024),
    }


def choose_rewriter_after_offload(requested, *, park, free_mb, cuda=True):
    """Park the resident DiT, then read free VRAM and choose the rewriter path."""
    if park is not None:
        park()
    free = int(free_mb() if free_mb is not None else 0)
    decision = resolve_rewriter_mode(requested, free, cuda=cuda)
    decision["freeMB"] = free
    return decision


def resolve_dit_mode(requested, height, width, free_mb, total_mb, *, lora=False):
    """Return resident or block. Auto and an explicit Resident request both fall back instead of OOMing."""
    raw = (requested or "auto").strip().lower().replace("_", "-")
    aliases = {
        "low-vram": "block", "lowvram": "block", "offload": "block", "block-offload": "block", "block": "block",
        "resident": "resident", "auto": "auto",
    }
    choice = aliases.get(raw, "auto")
    small = resolution_allows_resident(height, width)
    free_mb = int(free_mb or 0)
    total_mb = int(total_mb or 0)
    need_free = RESIDENT_LORA_MIN_FREE_MB if lora else RESIDENT_MIN_FREE_MB
    big_gpu = total_mb >= RESIDENT_MIN_TOTAL_MB
    enough_free = free_mb >= need_free
    if choice == "block":
        return {"mode": "block", "requested": "block", "reason": "Low-VRAM block offload selected."}
    if choice == "resident":
        if not small:
            return {"mode": "block", "requested": "resident", "reason": "Resident DiT is only used at 512 and 512x768. This size uses block offload so it does not run out of VRAM."}
        if not enough_free:
            return {"mode": "block", "requested": "resident", "reason": "Resident DiT needs about %d GB free VRAM%s. %d MB is free, so block offload is used." % (need_free // 1024, " with the 8-step LoRA" if lora else "", free_mb)}
        return {"mode": "resident", "requested": "resident", "reason": "Resident DiT selected."}
    if small and big_gpu and enough_free:
        return {"mode": "resident", "requested": "auto", "reason": "Auto: Resident DiT for 512 / 512x768 on a 16 GB GPU."}
    if not small:
        return {"mode": "block", "requested": "auto", "reason": "Auto: 1024 uses block offload."}
    if not big_gpu:
        return {"mode": "block", "requested": "auto", "reason": "Auto: a GPU under 16 GB uses block offload."}
    return {"mode": "block", "requested": "auto", "reason": "Auto: under about %d GB free VRAM uses block offload." % (need_free // 1024)}


def resolve_schedule(requested, lora_present, steps=None, guidance=None):
    """Fast is 8 steps at CFG 1 with the DMD LoRA. Missing weights fall back to the standard 20-step sampler."""
    raw = (requested or "standard").strip().lower().replace("_", "-")
    fast = raw in {"fast", "dmd", "8-step", "8step", "lora"}
    if fast:
        if not lora_present:
            return {
                "schedule": "standard", "requested": "fast", "steps": STANDARD_STEPS, "guidance": STANDARD_GUIDANCE,
                "lora": False, "strength": 0.0,
                "fallback": "8-step DMD LoRA is not downloaded. Using the standard 20-step sampler.",
            }
        return {
            "schedule": "fast", "requested": "fast", "steps": DMD_STEPS, "guidance": DMD_GUIDANCE,
            "lora": True, "strength": DMD_STRENGTH, "fallback": "",
        }
    use_steps = STANDARD_STEPS if steps is None else int(steps)
    use_guidance = STANDARD_GUIDANCE if guidance is None else float(guidance)
    if use_steps < 1:
        use_steps = STANDARD_STEPS
    if use_guidance < 0:
        use_guidance = STANDARD_GUIDANCE
    return {
        "schedule": "standard", "requested": "standard", "steps": use_steps, "guidance": use_guidance,
        "lora": False, "strength": 0.0, "fallback": "",
    }


def moss_ram_status(total_bytes, available_bytes, *, loaded=False, ceiling=MOSS_RAM_CEILING):
    """Block under 24 GB, under 20 GB free, or when a cold load would pass the 80% ceiling.

    A 32 GB machine is warned. 64 GB with enough free is ok. `loaded` means the DiT is already in this process.
    """
    total = max(0, int(total_bytes or 0))
    available = max(0, int(available_bytes or 0))
    total_gb = total / GiB if total else 0.0
    available_gb = available / GiB if total else 0.0
    extra = 0 if loaded else MOSS_LOAD_RAM_BYTES
    projected = (total - available) + extra
    projected_pct = (projected / total) if total else 1.0
    min_free = 2.5 if loaded else float(MOSS_RAM_FREE_MIN_GB)
    reasons = []
    level = "ok"

    def raise_to(next_level, text):
        nonlocal level
        rank = {"ok": 0, "warn": 1, "block": 2}
        if rank[next_level] >= rank[level]:
            level = next_level
        reasons.append(text)

    if not total:
        raise_to("block", "System RAM could not be read. MOSS-Image needs 24-32 GB.")
    elif total_gb < 23:
        raise_to("block", "MOSS-Image needs 24-32 GB of system RAM. This PC has %.0f GB." % total_gb)
    elif total_gb < 48:
        raise_to("warn", "MOSS-Image is sized for 32 GB of system RAM or more. This PC has %.0f GB." % total_gb)
    if total and available_gb < min_free:
        if loaded:
            raise_to("block", "MOSS-Image needs about %.1f GB free while it is loaded. %.1f GB is free." % (min_free, available_gb))
        else:
            raise_to("block", "MOSS-Image needs about %d GB free before it loads (the DiT stays in system RAM). %.1f GB is free." % (MOSS_RAM_FREE_MIN_GB, available_gb))
    elif total and not loaded and available_gb < MOSS_RAM_FREE_OK_GB:
        raise_to("warn", "MOSS-Image wants about %d GB free. %.1f GB is free." % (MOSS_RAM_FREE_OK_GB, available_gb))
    if total and projected_pct > ceiling:
        raise_to("block", "Loading MOSS-Image would put system RAM at %.0f%% (ceiling %.0f%%)." % (100 * projected_pct, 100 * ceiling))
    return {
        "level": level,
        "ok": level != "block",
        "warn": level == "warn",
        "block": level == "block",
        "reason": " ".join(reasons),
        "totalGB": round(total_gb, 1),
        "availableGB": round(available_gb, 1),
        "needTotalGB": MOSS_RAM_TOTAL_OK_GB,
        "minTotalGB": MOSS_RAM_TOTAL_MIN_GB,
        "needFreeGB": MOSS_RAM_FREE_OK_GB if not loaded else 2.5,
        "minFreeGB": min_free,
        "loadGB": 0 if loaded else round(MOSS_LOAD_RAM_BYTES / GiB, 1),
        "projectedPct": round(100 * projected_pct, 1),
        "ceilingPct": round(100 * ceiling, 0),
    }
