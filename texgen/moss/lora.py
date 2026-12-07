"""Attach the lodestones MOSS-Image SFT 8-step DMD LoRA onto dequantized linears.

The INT8 ConvRot checkpoint is unrotated back to the bf16 SFT layout before this runs.
Kohya keys look like diffusion_model.layers.N.proj.{q,k,v,o,ffn_up_gate,ffn_down}.{lora_down,lora_up,alpha}.
The stock Euler scheduler is unchanged: 8 steps, CFG 1, shift 5. The separate time-embedding file is not used.
"""
from __future__ import annotations

import torch
from torch import nn
from torch.nn import functional as F

_TARGETS = {"q", "k", "v", "o", "ffn_up_gate", "ffn_down"}
_PREFIXES = ("diffusion_model.", "transformer.", "base_model.model.")


def classify_lora_key(key):
    name = str(key)
    for prefix in _PREFIXES:
        if name.startswith(prefix):
            name = name[len(prefix):]
            break
    kind = None
    for suffix, label in ((".lora_down.weight", "down"), (".lora_up.weight", "up"), (".alpha", "alpha")):
        if name.endswith(suffix):
            kind = label
            name = name[:-len(suffix)]
            break
    if kind is None:
        return None
    parts = name.split(".")
    if len(parts) == 4 and parts[0] == "layers" and parts[2] == "proj" and parts[3] in _TARGETS and parts[1].isdigit():
        return {"layer": int(parts[1]), "proj": parts[3], "kind": kind}
    return None


def attach_lora_linear(linear, down, up, alpha, strength=1.0):
    """y = Wx + strength * (alpha / rank) * up(down(x)). Buffers move with block offload and .to(device)."""
    if down.ndim != 2 or up.ndim != 2:
        raise ValueError("LoRA tensors must be matrices")
    rank = int(down.shape[0])
    if rank < 1 or int(up.shape[1]) != rank:
        raise ValueError("LoRA rank does not match")
    if int(down.shape[1]) != int(linear.in_features) or int(up.shape[0]) != int(linear.out_features):
        raise ValueError(
            "LoRA shape down %s up %s does not match linear in=%s out=%s"
            % (tuple(down.shape), tuple(up.shape), linear.in_features, linear.out_features)
        )
    scale = float(strength) * (float(alpha) / float(rank))
    if getattr(linear, "_dmd_orig_forward", None) is None:
        linear._dmd_orig_forward = linear.forward

        def forward(x, _linear=linear):
            y = _linear._dmd_orig_forward(x)
            delta = F.linear(F.linear(x.float(), _linear._dmd_down), _linear._dmd_up)
            return y + (delta * _linear._dmd_scale).to(dtype=y.dtype)

        linear.forward = forward
    else:
        for name in ("_dmd_down", "_dmd_up"):
            if name in linear._buffers:
                del linear._buffers[name]
    linear.register_buffer("_dmd_down", down.detach().float().contiguous())
    linear.register_buffer("_dmd_up", up.detach().float().contiguous())
    linear._dmd_scale = scale
    return scale


def clear_dmd_lora(module):
    cleared = 0
    if module is None:
        return 0
    for linear in module.modules():
        orig = getattr(linear, "_dmd_orig_forward", None)
        if orig is None:
            continue
        linear.forward = orig
        del linear._dmd_orig_forward
        linear._dmd_scale = 0.0
        for name in ("_dmd_down", "_dmd_up"):
            if name in getattr(linear, "_buffers", {}):
                del linear._buffers[name]
        cleared += 1
    return cleared


def dmd_attached(module):
    if module is None:
        return False
    return any(getattr(item, "_dmd_orig_forward", None) is not None for item in module.modules())


def apply_lora_file(transformer, path, strength=1.0):
    """Merge nothing permanently. A half-matched file is removed again and reported as incompatible."""
    from safetensors import safe_open

    grouped = {}
    skipped = 0
    with safe_open(path, framework="pt", device="cpu") as reader:
        for key in reader.keys():
            info = classify_lora_key(key)
            if info is None:
                skipped += 1
                continue
            grouped.setdefault((info["layer"], info["proj"]), {})[info["kind"]] = reader.get_tensor(key)
    applied = 0
    layers = len(getattr(transformer, "layers", []))
    try:
        for (index, proj), parts in grouped.items():
            if index >= layers or "down" not in parts or "up" not in parts:
                skipped += 1
                continue
            linear = transformer.layers[index].proj[proj]
            alpha = parts.get("alpha")
            alpha_v = float(alpha.flatten()[0].item()) if torch.is_tensor(alpha) else float(parts["down"].shape[0])
            attach_lora_linear(linear, parts["down"], parts["up"], alpha_v, strength)
            applied += 1
    except Exception:
        clear_dmd_lora(transformer)
        raise
    finally:
        grouped.clear()
    if applied < 200:
        clear_dmd_lora(transformer)
        raise RuntimeError("DMD LoRA matched %d projections. It does not fit this DiT." % applied)
    return {"applied": applied, "skipped": skipped, "strength": float(strength)}
