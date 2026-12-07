"""Load Comfy-Org MOSS-Image INT8 DiT + W4A8 Qwen3.5 and sample with the upstream pipeline.

The prompt rewriter is off unless sample_moss is called with enhancer=True or a
reference photo. Off, the LM head stays on disk and the text encoder is moved one
layer at a time. On, the same tower plus lm_head rewrites the positive prompt
first. Auto keeps that tower on the GPU, with the Qwen3.5 hybrid cache, when
about 9 GB is free after the DiT is offloaded. Smaller GPUs keep the layer stream.
A reference photo uses model.visual for that rewrite. The tower, LM head, and
vision weights are one cached copy, shared with the text encoder. Keep model
loaded retains that copy; turning it off releases it after the rewrite and the
encode. A GPU round trip restores those CPU storages instead of allocating a
second host copy on the way back. The embeddings of that caption are cached for
the original request and for the caption with the rewriter on or off, so the
next reroll does not load Qwen again.
"""
from __future__ import annotations

import json
import math
import os
import re

import torch
from torch import nn
from torch.nn import functional as F

_HADAMARD = {}


def regular_hadamard(size: int, device, dtype=torch.float32) -> torch.Tensor:
    """Normalized regular Hadamard used by Comfy ConvRot (powers of 4)."""
    key = (size, str(device), dtype)
    cached = _HADAMARD.get(key)
    if cached is not None:
        return cached
    if size < 4 or (size & (size - 1)) or math.log(size, 4) % 1 != 0:
        raise ValueError(f"ConvRot group size must be a power of 4, got {size}")
    h4 = torch.tensor([[1, 1, 1, -1], [1, 1, -1, 1], [1, -1, 1, 1], [-1, 1, 1, 1]], dtype=dtype, device=device)
    h = h4
    n = 4
    while n < size:
        h = torch.kron(h, h4)
        n *= 4
    h = h / (size ** 0.5)
    _HADAMARD[key] = h
    return h


def unrotate(weight: torch.Tensor, group_size: int) -> torch.Tensor:
    """Invert W_rot = W @ H^T. H is symmetric and orthogonal, so the same multiply restores W."""
    out_f, in_f = weight.shape
    if in_f % group_size:
        raise ValueError(f"in_features {in_f} is not divisible by convrot group {group_size}")
    h = regular_hadamard(group_size, weight.device, torch.float32)
    grouped = weight.float().reshape(out_f, in_f // group_size, group_size)
    return (grouped @ h.T).reshape(out_f, in_f)


def _marker(blob: torch.Tensor) -> dict:
    return json.loads(bytes(int(x) for x in blob.flatten().tolist()).decode())


def dequant_int8(weight: torch.Tensor, scale: torch.Tensor, convrot: bool, group_size: int) -> torch.Tensor:
    w = weight.float() * scale.float().reshape(-1, 1)
    if convrot:
        w = unrotate(w, group_size)
    return w


def unpack_int4(packed: torch.Tensor) -> torch.Tensor:
    raw = packed.to(torch.int32) & 0xFF
    codes = torch.empty(packed.shape[0], packed.shape[1] * 2, dtype=torch.int32, device=packed.device)
    codes[:, 0::2] = raw & 0x0F
    codes[:, 1::2] = (raw >> 4) & 0x0F
    return codes


def dequant_w4a8(packed, codebook, s_channel, s_rel, group_size: int, convrot: bool, convrot_gs: int) -> torch.Tensor:
    codes = unpack_int4(packed)
    vals = codebook.float()[codes.long()]
    scale = s_channel.float().reshape(-1, 1) * s_rel.float().repeat_interleave(group_size, dim=1)
    if scale.shape != vals.shape:
        raise ValueError(f"W4A8 scale {tuple(scale.shape)} does not match values {tuple(vals.shape)}")
    w = vals * scale
    if convrot:
        w = unrotate(w, convrot_gs)
    return w


class PackedLinear(nn.Module):
    """Quantized Linear. The stored codes stay packed; one matmul is dequantized at a time."""

    def __init__(self, kind: str, packed, scale, codebook, s_channel, s_rel, group_size, convrot, convrot_gs, bias):
        super().__init__()
        self.kind = kind
        self.group_size = int(group_size)
        self.convrot = bool(convrot)
        self.convrot_gs = int(convrot_gs)
        self.register_buffer("packed", packed)
        self.register_buffer("scale", scale if scale is not None else torch.empty(0))
        self.register_buffer("codebook", codebook if codebook is not None else torch.empty(0))
        self.register_buffer("s_channel", s_channel if s_channel is not None else torch.empty(0))
        self.register_buffer("s_rel", s_rel if s_rel is not None else torch.empty(0))
        if bias is not None:
            self.bias = nn.Parameter(bias, requires_grad=False)
        else:
            self.register_parameter("bias", None)

    def forward(self, x):
        # inference_mode: the dequantized weight must not stay reachable from an autograd graph
        with torch.inference_mode():
            if self.kind == "int8":
                w = dequant_int8(self.packed, self.scale, self.convrot, self.convrot_gs)
            else:
                w = dequant_w4a8(self.packed, self.codebook, self.s_channel, self.s_rel, self.group_size, self.convrot, self.convrot_gs)
            return F.linear(x, w.to(dtype=x.dtype), None if self.bias is None else self.bias.to(dtype=x.dtype))


class ConvRotEmbedding(nn.Module):
    def __init__(self, weight, scale, group_size: int):
        super().__init__()
        self.group_size = group_size
        self.register_buffer("weight", weight)
        self.register_buffer("scale", scale.float().reshape(-1, 1))

    def forward(self, input_ids):
        rows = self.weight[input_ids].float() * self.scale[input_ids]
        flat = unrotate(rows.reshape(-1, rows.shape[-1]), self.group_size)
        return flat.reshape(*input_ids.shape, -1).to(torch.bfloat16)


def _assign(module, tensor):
    module.weight = nn.Parameter(tensor.detach(), requires_grad=False)


def _linear_from_reader(reader, prefix: str):
    marker = _marker(reader.get_tensor(prefix + ".comfy_quant")) if prefix + ".comfy_quant" in reader.keys() else None
    weight = reader.get_tensor(prefix + ".weight")
    bias = reader.get_tensor(prefix + ".bias") if prefix + ".bias" in reader.keys() else None
    if marker is None:
        return None, weight, bias
    kind = marker.get("format")
    convrot = bool(marker.get("convrot"))
    gs = int(marker.get("convrot_groupsize") or 256)
    if kind == "int8_tensorwise":
        return PackedLinear("int8", weight, reader.get_tensor(prefix + ".weight_scale"), None, None, None, 0, convrot, gs, bias if bias is not None and bias.dtype != torch.uint8 else None), None, None
    if kind == "asym_w4a8_int8":
        return PackedLinear(
            "w4a8", weight, torch.empty(0), reader.get_tensor(prefix + ".weight_codebook"),
            reader.get_tensor(prefix + ".weight_s_channel"), reader.get_tensor(prefix + ".weight_s_rel"),
            int(marker.get("group_size") or 16), convrot, gs, None,
        ), None, None
    raise ValueError(f"unsupported quant format {kind} at {prefix}")


def _fill_linear(module: nn.Linear, reader, prefix: str):
    packed, weight, bias = _linear_from_reader(reader, prefix)
    if packed is not None:
        return packed
    _assign(module, weight)
    if bias is not None and module.bias is not None:
        module.bias = nn.Parameter(bias.detach(), requires_grad=False)
    return module


def load_text_encoder(encoder_path: str, tokenizer_dir: str):
    """Qwen3.5-9B text tower only. Vision, MTP and the prompt upsampler are not loaded."""
    from accelerate import init_empty_weights
    from safetensors import safe_open
    from transformers import AutoConfig, AutoTokenizer
    from transformers.models.qwen3_5.modeling_qwen3_5 import Qwen3_5TextModel, Qwen3_5TextRotaryEmbedding

    tokenizer = AutoTokenizer.from_pretrained(tokenizer_dir, local_files_only=True)
    config = AutoConfig.from_pretrained(tokenizer_dir, local_files_only=True)
    text_config = config.text_config
    with init_empty_weights():
        model = Qwen3_5TextModel(text_config)
    model.rotary_emb = Qwen3_5TextRotaryEmbedding(text_config)
    reader = safe_open(encoder_path, framework="pt", device="cpu")
    try:
        return _finish_text_encoder(reader, model, tokenizer)
    finally:
        # get_tensor storage stays valid after close. Leaving the reader open keeps a second mapping.
        reader.__exit__(None, None, None)


def _finish_text_encoder(reader, model, tokenizer):
    prefix = "model.language_model"
    embed_mark = _marker(reader.get_tensor(prefix + ".embed_tokens.comfy_quant"))
    model.embed_tokens = ConvRotEmbedding(
        reader.get_tensor(prefix + ".embed_tokens.weight"),
        reader.get_tensor(prefix + ".embed_tokens.weight_scale"),
        int(embed_mark.get("convrot_groupsize") or 256),
    )
    _assign(model.norm, reader.get_tensor(prefix + ".norm.weight"))
    for index, layer in enumerate(model.layers):
        base = f"{prefix}.layers.{index}"
        _assign(layer.input_layernorm, reader.get_tensor(base + ".input_layernorm.weight"))
        _assign(layer.post_attention_layernorm, reader.get_tensor(base + ".post_attention_layernorm.weight"))
        for name in ("gate_proj", "up_proj", "down_proj"):
            setattr(layer.mlp, name, _fill_linear(getattr(layer.mlp, name), reader, f"{base}.mlp.{name}") or getattr(layer.mlp, name))
        if layer.block_type == "linear_attention":
            attn = layer.linear_attn
            root = base + ".linear_attn"
            for name in ("in_proj_qkv", "in_proj_z", "out_proj"):
                setattr(attn, name, _fill_linear(getattr(attn, name), reader, f"{root}.{name}"))
            for name in ("in_proj_a", "in_proj_b"):
                _assign(getattr(attn, name), reader.get_tensor(f"{root}.{name}.weight"))
            _assign(attn.conv1d, reader.get_tensor(root + ".conv1d.weight"))
            attn.A_log = nn.Parameter(reader.get_tensor(root + ".A_log"), requires_grad=False)
            attn.dt_bias = nn.Parameter(reader.get_tensor(root + ".dt_bias"), requires_grad=False)
            _assign(attn.norm, reader.get_tensor(root + ".norm.weight"))
        else:
            attn = layer.self_attn
            root = base + ".self_attn"
            for name in ("q_proj", "k_proj", "v_proj", "o_proj"):
                setattr(attn, name, _fill_linear(getattr(attn, name), reader, f"{root}.{name}"))
            _assign(attn.q_norm, reader.get_tensor(root + ".q_norm.weight"))
            _assign(attn.k_norm, reader.get_tensor(root + ".k_norm.weight"))
    missing = [name for name, param in model.named_parameters() if param.is_meta]
    if missing:
        raise RuntimeError("text encoder still has empty weights: " + ", ".join(missing[:8]))
    model.eval()
    return model, tokenizer


def _encode_ids(model, input_ids, attention_mask, device="cuda", inputs_embeds=None, position_ids=None):
    """One full forward, one decoder layer at a time. Hidden states return on CPU.

    `inputs_embeds` is the reference-photo path: image features are already scattered
    in, so the token embedding is not run again. Text-only calls leave it empty and
    rebuild the same 4-row positions as before.
    """
    with torch.inference_mode():
        return _encode_ids_infer(model, input_ids, attention_mask, device, inputs_embeds, position_ids)


def _encode_ids_infer(model, input_ids, attention_mask, device="cuda", inputs_embeds=None, position_ids=None):
    from transformers.masking_utils import create_causal_mask, create_recurrent_attention_mask

    dev = torch.device(device)
    hidden = model.embed_tokens(input_ids) if inputs_embeds is None else inputs_embeds
    length = hidden.shape[1]
    if position_ids is None:
        position_ids = torch.arange(length, device=hidden.device).view(1, 1, -1).expand(4, hidden.shape[0], -1)
    elif position_ids.shape[0] == 3:
        text = torch.arange(length, device=position_ids.device).view(1, 1, -1).expand(1, position_ids.shape[1], length)
        position_ids = torch.cat([text, position_ids], dim=0)
    text_position_ids = position_ids[0]
    spatial_ids = position_ids[1:]
    mask_kwargs = {
        "config": model.config, "inputs_embeds": hidden, "attention_mask": attention_mask,
        "past_key_values": None, "position_ids": text_position_ids,
    }
    masks = {
        "full_attention": create_causal_mask(**mask_kwargs),
        "linear_attention": create_recurrent_attention_mask(**mask_kwargs),
    }
    for index, layer in enumerate(model.layers):
        with DeviceBorrow(layer, dev):
            current = hidden.to(dev)
            rope = model.rotary_emb(current, spatial_ids.to(dev))
            attn = masks[model.config.layer_types[index]]
            if torch.is_tensor(attn):
                attn = attn.to(dev)
            current = layer(
                current, position_embeddings=rope, attention_mask=attn,
                position_ids=text_position_ids.to(dev), past_key_values=None, use_cache=False,
            )
            if not torch.is_tensor(current):
                current = current[0]
            hidden = current.to("cpu")
            del current
    with DeviceBorrow(model.norm, dev):
        hidden = model.norm(hidden.to(dev)).to("cpu")
    return hidden


def _module_device(module):
    try:
        return next(module.parameters()).device
    except StopIteration:
        pass
    try:
        return next(module.buffers()).device
    except StopIteration:
        return torch.device("cpu")


def _cpu_aliases(module):
    """CPU tensors that own the weights right now.

    `module.to(device)` gives every parameter and buffer a new storage. Keeping
    these objects and putting them back is what stops a GPU round trip from
    leaving a second host copy behind.
    """
    saved = []
    if module is None:
        return saved
    for name, param in module.named_parameters(recurse=True):
        if param is None or param.numel() == 0 or param.device.type != "cpu":
            continue
        saved.append(("param", name, param.data))
    for name, buf in module.named_buffers(recurse=True):
        if buf is None or buf.numel() == 0 or buf.device.type != "cpu":
            continue
        saved.append(("buffer", name, buf))
    return saved


def _restore_cpu_aliases(module, saved):
    if module is None or not saved:
        return
    for kind, name, tensor in saved:
        parent_name, _, attr = name.rpartition(".")
        parent = module.get_submodule(parent_name) if parent_name else module
        if kind == "param":
            param = parent._parameters.get(attr)
            if param is not None:
                param.data = tensor
        elif attr in parent._buffers:
            parent._buffers[attr] = tensor


class DeviceBorrow:
    """Put a module on `device` for the context, then restore its CPU storages.

    Restoring the tensors captured before the move drops the device copy.
    `module.to("cpu")` would allocate a fresh host copy instead, which is the
    extra resident tower a later rewrite was keeping.
    """

    def __init__(self, module, device):
        self.module = module
        self.device = device if isinstance(device, torch.device) else torch.device(device)
        self.saved = None
        self.moved = False
        self.did_move = False

    def __enter__(self):
        if self.module is None or self.device.type == "cpu":
            return self
        if _module_device(self.module).type == self.device.type:
            self.moved = True
            return self
        self.saved = _cpu_aliases(self.module)
        try:
            self.module.to(self.device)
            self.moved = True
            self.did_move = True
        except Exception as exc:
            _restore_cpu_aliases(self.module, self.saved)
            self.saved = None
            self.moved = False
            self.did_move = False
            if not _is_oom(exc):
                raise
        return self

    def __exit__(self, exc_type, exc, tb):
        if self.saved is not None:
            _restore_cpu_aliases(self.module, self.saved)
            self.saved = None
        if self.did_move and self.device.type == "cuda" and torch.cuda.is_available():
            try:
                torch.cuda.empty_cache()
            except Exception:
                pass
        return False


def _drop_runtime_cache(module):
    """Drop a KV cache the forward attached to the module. Weights are not touched."""
    if module is None:
        return
    params = getattr(module, "_parameters", {})
    buffers = getattr(module, "_buffers", {})
    for name in ("past_key_values", "_past_key_values", "cache"):
        if name in params or name in buffers or not hasattr(module, name):
            continue
        value = getattr(module, name, None)
        if value is None or callable(value):
            continue
        try:
            setattr(module, name, None)
        except Exception:
            pass


def _proc_rss():
    try:
        import psutil
        return int(psutil.Process().memory_info().rss)
    except Exception:
        return 0


def _cached_piece(pipe, name):
    if pipe is None:
        return None
    return getattr(pipe, name, None)


def ensure_qwen_cache(pipe, paths, *, enhancer, reference):
    """One text tower, one LM head, and one vision tower.

    A piece that is already on `pipe` is returned as-is (`reused` stays true
    only when every requested piece was already there). Missing pieces are
    loaded once.
    """
    reused = True
    encoder = _cached_piece(pipe, "_qwen_encoder")
    tokenizer = _cached_piece(pipe, "_qwen_tokenizer")
    if encoder is None or tokenizer is None:
        encoder, tokenizer = load_text_encoder(paths.get("textEncoder") or "", paths["tokenizer"])
        reused = False
    head = None
    if enhancer:
        head = _cached_piece(pipe, "_qwen_lm_head")
        if head is None:
            head = load_lm_head(_enhancer_weight_path(paths))
            reused = False
    visual = None
    mm_config = None
    if reference:
        visual = _cached_piece(pipe, "_qwen_visual")
        if visual is None:
            visual, mm_config = _load_reference_tower(paths)
            reused = False
        else:
            mm_config = getattr(visual, "_moss_full_config", None)
    return {
        "encoder": encoder,
        "tokenizer": tokenizer,
        "head": head,
        "visual": visual,
        "mm": mm_config,
        "reused": reused,
    }


def attach_qwen_cache(pipe, encoder, tokenizer, head=None, visual=None):
    if pipe is None:
        return
    pipe._qwen_encoder = encoder
    pipe._qwen_tokenizer = tokenizer
    if head is not None:
        pipe._qwen_lm_head = head
    if visual is not None:
        pipe._qwen_visual = visual


def _release_tensor_storage(tensor):
    if tensor is None or not torch.is_tensor(tensor):
        return
    try:
        storage = tensor.untyped_storage()
        if storage.size() > 0:
            storage.resize_(0)
    except Exception:
        pass
    try:
        tensor.data = torch.empty(0, device="cpu")
    except Exception:
        pass


def _release_module_storage(module):
    if module is None or not hasattr(module, "parameters"):
        return
    seen = set()
    tensors = []
    try:
        tensors.extend(module.parameters())
        tensors.extend(module.buffers())
    except Exception:
        return
    for tensor in tensors:
        try:
            ptr = tensor.untyped_storage().data_ptr()
        except Exception:
            ptr = id(tensor)
        if ptr in seen:
            continue
        seen.add(ptr)
        _release_tensor_storage(tensor)


def release_qwen_cache(pipe=None, encoder=None, tokenizer=None, head=None, visual=None):
    """Drop the rewriter's tower, LM head, vision weights, and their storages.

    The embedding cache on the pipe is left alone. Tokenizer objects are dropped
    but not resized; they are the small piece.
    """
    modules = [encoder, head, visual]
    if pipe is not None:
        for name in ("_qwen_encoder", "_qwen_lm_head", "_qwen_visual"):
            modules.append(getattr(pipe, name, None))
            setattr(pipe, name, None)
        pipe._qwen_tokenizer = None
    for module in modules:
        _release_module_storage(module)
    gc_cuda()


def missing_qwen_bill(pipe, paths, *, enhancer, reference) -> dict:
    """Bytes a rewrite will actually copy. Pieces already on `pipe` are not charged again."""
    need_enc = _cached_piece(pipe, "_qwen_encoder") is None or _cached_piece(pipe, "_qwen_tokenizer") is None
    need_head = bool(enhancer) and _cached_piece(pipe, "_qwen_lm_head") is None
    need_vis = bool(reference) and _cached_piece(pipe, "_qwen_visual") is None
    if not need_enc and not need_head and not need_vis:
        return {"resident": True, "bytes": 0, "known": True, "enhancer": False, "visual": False}
    from .ram_preflight import qwen_bill_bytes
    bill = 0
    known = True
    if need_enc:
        part = qwen_bill_bytes(paths.get("textEncoder") or "", enhancer=False, visual=False)
        if not part:
            known = False
        else:
            bill += int(part)
    if need_head:
        part = _lm_head_bill(paths) or 0
        if not part:
            known = False
        else:
            bill += int(part)
    if need_vis:
        part = _visual_bill(paths) or 0
        if not part:
            known = False
        else:
            bill += int(part)
    return {
        "resident": False,
        "bytes": bill,
        "known": known,
        "enhancer": need_head,
        "visual": need_vis,
    }


def qwen_cache_ready(pipe, *, enhancer, reference) -> bool:
    """True when a load would be a second copy of every piece this rewrite needs."""
    if pipe is None:
        return False
    if getattr(pipe, "_qwen_encoder", None) is None or getattr(pipe, "_qwen_tokenizer", None) is None:
        return False
    if enhancer and getattr(pipe, "_qwen_lm_head", None) is None:
        return False
    if reference and getattr(pipe, "_qwen_visual", None) is None:
        return False
    return True


def _encode_resident(model, input_ids, attention_mask):
    """One full forward with the language model already on one device. Hidden states return on CPU."""
    dev = _module_device(model)
    with torch.inference_mode():
        out = model(input_ids=input_ids.to(dev), attention_mask=attention_mask.to(dev), use_cache=False)
    hidden = out.last_hidden_state if hasattr(out, "last_hidden_state") else out[0]
    return hidden.detach().to("cpu")


def encode_prompts(model, tokenizer, prompts, device="cuda", max_length=1024, *, resident=False):
    """Encode prompts. `resident` keeps the tower where it already is, which is the fast GPU path.

    Otherwise the tower moves one decoder layer at a time so it never shares the GPU with the DiT.
    """
    rows = []
    dev = torch.device(device)
    for value in prompts:
        formatted = tokenizer.apply_chat_template(
            [{"role": "user", "content": value}], tokenize=False, add_generation_prompt=True, enable_thinking=True,
        )
        batch = tokenizer(formatted, return_tensors="pt", truncation=True, max_length=max_length)
        if resident:
            hidden = _encode_resident(model, batch["input_ids"], batch["attention_mask"])
        else:
            hidden = _encode_ids(model, batch["input_ids"], batch["attention_mask"], device=device)
            if dev.type == "cuda":
                torch.cuda.empty_cache()
        rows.append(hidden[0])
    width = max(row.shape[0] for row in rows)
    embeds = rows[0].new_zeros(len(rows), width, rows[0].shape[-1])
    mask = torch.zeros(len(rows), width, dtype=torch.bool)
    for index, row in enumerate(rows):
        embeds[index, :row.shape[0]] = row
        mask[index, :row.shape[0]] = True
    return embeds, mask


# Comfy's MOSS template asks Qwen to expand a short request into a finished-picture caption.
# Texture prompts are already captions, so this keeps that contract (caption only, no preamble)
# and refuses to turn a tile or a cutout card into a scene.
ENHANCER_SYSTEM = (
    "You are the MOSS-Image prompt rewriter for a game texture generator. "
    "Rewrite the user's texture or foliage caption into one detailed caption that can go straight into the image model.\n\n"
    "Output only the caption. No title, preamble, explanation, alternatives, questions, or code fences.\n\n"
    "The caption describes the finished picture. Preserve every constraint already in the prompt: "
    "the subject, colours, counts, seamless tiling, camera, lighting, background, and anything the prompt says to avoid. "
    "Do not add people, animals, readable text, logos, sky, a horizon, or a new medium. "
    "Do not turn a flat texture map into a scene, and do not turn an isolated plant card into a landscape.\n\n"
    "Expand only visible material detail the user left open, such as grain, wear, colour variation, "
    "and how a repeating surface meets its edges. If the prompt is already a complete caption, "
    "keep its meaning and only make the wording more concrete."
)
# Each new token reruns the tower one layer at a time. 320 is a full caption without a 4096-token decode.
ENHANCER_MAX_NEW = 320
_LOGIT_ROWS = 2048


def _chat_prompt(tokenizer, messages, thinking: bool):
    try:
        return tokenizer.apply_chat_template(
            messages, tokenize=False, add_generation_prompt=True, enable_thinking=thinking,
        )
    except TypeError:
        return tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)


def _stop_ids(tokenizer):
    ids = set()
    eos = getattr(tokenizer, "eos_token_id", None)
    if isinstance(eos, int):
        ids.add(eos)
    elif isinstance(eos, (list, tuple)):
        ids.update(int(x) for x in eos if isinstance(x, int))
    unk = getattr(tokenizer, "unk_token_id", None)
    for piece in ("<|im_end|>", "<|endoftext|>"):
        try:
            value = tokenizer.convert_tokens_to_ids(piece)
        except Exception:
            value = None
        if isinstance(value, int) and value >= 0 and value != unk:
            ids.add(value)
    return ids


def _caption_from_ids(tokenizer, token_ids):
    text = tokenizer.decode(token_ids, skip_special_tokens=True)
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL)
    text = text.replace("<think>", "").replace("</think>", "")
    return text.strip()


def _on_device(tensor, device):
    if tensor is None or device is None:
        return tensor
    dev = torch.device(device)
    if getattr(tensor, "device", None) == dev:
        return tensor
    return tensor.to(dev)


def _row_weight(module, start: int, end: int, device=None) -> torch.Tensor:
    """Dequantize output rows [start:end]. The full vocab matrix is never built.

    On CUDA the slice is moved first, so the dequant matmul stays on the GPU.
    The layer-stream path leaves `device` empty and dequantizes on CPU.
    """
    if isinstance(module, PackedLinear):
        if module.kind == "int8":
            weight = dequant_int8(
                _on_device(module.packed[start:end], device),
                _on_device(module.scale[start:end], device),
                module.convrot, module.convrot_gs,
            )
        elif module.kind == "w4a8":
            weight = dequant_w4a8(
                _on_device(module.packed[start:end], device),
                _on_device(module.codebook, device),
                _on_device(module.s_channel[start:end], device),
                _on_device(module.s_rel[start:end], device),
                module.group_size, module.convrot, module.convrot_gs,
            )
        else:
            raise RuntimeError(f"Prompt Rewriter cannot read LM head format {module.kind}. The rewriter did not run.")
        return weight
    weight = getattr(module, "weight", None)
    if weight is None:
        raise RuntimeError("Prompt Rewriter LM head has no weight matrix. The rewriter did not run.")
    return _on_device(weight[start:end], device).float()


def _greedy_token(lm_head, hidden, device=None, chunk=None) -> int:
    """Argmax of the last token. CUDA scores 8192 or 16384 rows; the stream path stays at 2048 on CPU."""
    from .rewriter import logit_chunk_rows

    dev = torch.device(device) if device is not None else hidden.device
    if chunk is None:
        free = None
        if dev.type == "cuda" and torch.cuda.is_available():
            try:
                free = int(torch.cuda.mem_get_info()[0])
            except Exception:
                free = None
        chunk = logit_chunk_rows(dev, free_bytes=free)
    row = hidden.reshape(-1, hidden.shape[-1])[-1:].to(device=dev, dtype=torch.float32)
    if isinstance(lm_head, PackedLinear):
        out = int(lm_head.packed.shape[0])
    else:
        out = int(lm_head.weight.shape[0])
    best_val = None
    best_idx = 0
    bias = getattr(lm_head, "bias", None)
    step = max(1, int(chunk))
    for start in range(0, out, step):
        end = min(out, start + step)
        weight = _row_weight(lm_head, start, end, device=dev).float()
        scores = F.linear(row, weight).reshape(-1)
        if bias is not None and torch.is_tensor(bias) and int(bias.numel()) >= end:
            scores = scores + bias[start:end].to(device=dev, dtype=torch.float32).reshape(-1)
        local = int(torch.argmax(scores).item())
        val = float(scores[local].item())
        if best_val is None or val > best_val:
            best_val = val
            best_idx = start + local
        del weight, scores
    return best_idx


def _reference_path(value) -> str:
    if isinstance(value, (list, tuple)):
        value = value[0] if value else ""
    return "" if value is None else str(value).strip()


def _special_id(tokenizer, config, token, attr):
    unk = getattr(tokenizer, "unk_token_id", None)
    try:
        value = tokenizer.convert_tokens_to_ids(token)
    except Exception:
        value = None
    if isinstance(value, int) and value >= 0 and value != unk:
        return int(value)
    value = getattr(config, attr, None) if config is not None else None
    return int(value) if isinstance(value, int) else None


def _fill_visual(module, reader, prefix: str):
    """Copy `model.visual.*`. Plain weight/bias and Comfy quantized linears both work."""
    keys = set(reader.keys())
    quant = sorted(
        (key[: -len(".comfy_quant")] for key in keys if key.startswith(prefix + ".") and key.endswith(".comfy_quant")),
        key=len, reverse=True,
    )
    quant_set = set(quant)
    for full in quant:
        rel = full[len(prefix) + 1:]
        parent_name, _, attr = rel.rpartition(".")
        parent = module.get_submodule(parent_name) if parent_name else module
        child = getattr(parent, attr)
        if not isinstance(child, nn.Linear):
            child = nn.Linear(1, 1, bias=False)
        setattr(parent, attr, _fill_linear(child, reader, full))
    skip_tail = (".comfy_quant", ".weight_scale", ".weight_codebook", ".weight_s_channel", ".weight_s_rel")
    for key in keys:
        if not key.startswith(prefix + ".") or key.endswith(skip_tail):
            continue
        if any(key.startswith(full + ".") for full in quant_set):
            continue
        rel = key[len(prefix) + 1:]
        parts = rel.split(".")
        tensor_name = parts[-1]
        if tensor_name not in ("weight", "bias"):
            continue
        mod_path = ".".join(parts[:-1])
        target = module.get_submodule(mod_path) if mod_path else module
        tensor = reader.get_tensor(key)
        if tensor_name == "weight":
            _assign(target, tensor)
        elif hasattr(target, "bias"):
            target.bias = nn.Parameter(tensor.detach(), requires_grad=False)


def load_vision_tower(encoder_path: str, tokenizer_dir: str):
    """Qwen3.5 vision tower from the same safetensors file as the text encoder.

    Called only when a reference photo is attached. Plain `weight`/`bias` tensors
    and quantized visual linears are both accepted. The caller deletes this module
    before the DiT is loaded.
    """
    from accelerate import init_empty_weights
    from safetensors import safe_open
    from transformers import AutoConfig

    name = os.path.basename(encoder_path) if encoder_path else "the Qwen text encoder"
    try:
        from transformers.models.qwen3_5.modeling_qwen3_5 import Qwen3_5VisionModel, Qwen3_5VisionRotaryEmbedding
    except Exception as exc:
        raise RuntimeError(
            "Prompt Rewriter reference image needs the Qwen3.5 vision tower, but this transformers build does not have it. "
            "The rewriter did not run."
        ) from exc
    config = AutoConfig.from_pretrained(tokenizer_dir, local_files_only=True)
    vision_config = getattr(config, "vision_config", None)
    if vision_config is None:
        raise RuntimeError(
            "Prompt Rewriter reference image needs a Qwen vision config in the tokenizer folder. The rewriter did not run."
        )
    with init_empty_weights():
        visual = Qwen3_5VisionModel(vision_config)
    try:
        visual.rotary_pos_emb = Qwen3_5VisionRotaryEmbedding(vision_config)
    except Exception:
        pass
    reader = safe_open(encoder_path, framework="pt", device="cpu")
    try:
        if not any(key.startswith("model.visual.") for key in reader.keys()):
            raise RuntimeError(
                f"Prompt Rewriter reference image needs the Qwen vision tower, but model.visual weights are missing from {name}. "
                "The rewriter did not run."
            )
        _fill_visual(visual, reader, "model.visual")
        missing = [param_name for param_name, param in visual.named_parameters() if getattr(param, "is_meta", False)]
        if missing:
            raise RuntimeError("vision tower still has empty weights: " + ", ".join(missing[:8]))
        visual.eval()
        visual._moss_full_config = config
        visual._moss_vision_config = vision_config
        return visual
    finally:
        reader.__exit__(None, None, None)


def prepare_reference_tensors(path: str, vision_config=None):
    """Resize a reference photo and pack it the way Qwen3.5's Conv3d patch embed views it."""
    import numpy as np
    from PIL import Image

    from .rewriter import fit_reference_grid, normalize_rgb, pack_reference_pixels

    patch = int(getattr(vision_config, "patch_size", 16) or 16)
    merge = int(getattr(vision_config, "spatial_merge_size", 2) or 2)
    temporal = int(getattr(vision_config, "temporal_patch_size", 2) or 2)
    image = Image.open(path).convert("RGB")
    try:
        grid = fit_reference_grid(image.width, image.height, patch=patch, merge=merge, temporal=temporal)
        image = image.resize((grid["width"], grid["height"]), Image.Resampling.BICUBIC)
        pixels = pack_reference_pixels(normalize_rgb(np.asarray(image)), patch=patch, temporal=temporal)
    finally:
        image.close()
    return torch.from_numpy(pixels), torch.tensor([list(grid["grid"])], dtype=torch.long), grid


def _vision_features(visual, pixel_values, grid_thw, device):
    dev = torch.device(device)
    with DeviceBorrow(visual, dev):
        with torch.no_grad():
            out = visual(pixel_values.to(device=dev, dtype=torch.float32), grid_thw=grid_thw.to(dev))
        features = getattr(out, "pooler_output", None)
        if features is None:
            features = out[0] if isinstance(out, (tuple, list)) else out
        if isinstance(features, (tuple, list)):
            features = torch.cat([item for item in features], dim=0)
        return features.detach().to("cpu")


def encode_reference_features(visual, path: str, device="cpu"):
    """Run `model.visual` once. The features stay on CPU so the tower can be freed next."""
    pixels, grid_thw, grid = prepare_reference_tensors(path, getattr(visual, "_moss_vision_config", None))
    try:
        features = _vision_features(visual, pixels, grid_thw, device)
    except Exception as exc:
        if str(device) != "cpu" and _is_oom(exc):
            gc_cuda()
            features = _vision_features(visual, pixels, grid_thw, "cpu")
        else:
            raise
    return features, grid_thw, grid


def _tokenize_reference(tokenizer, rendered, *, n_tokens, image_id, start_id, end_id):
    from .rewriter import expand_image_token_ids, fit_context_ids

    kwargs = {"return_tensors": "pt", "truncation": False, "add_special_tokens": False}
    mapping = None
    try:
        batch = tokenizer(rendered, return_offsets_mapping=True, **kwargs)
        mapping = batch.get("offset_mapping")
    except Exception:
        batch = tokenizer(rendered, **kwargs)
    ids = batch["input_ids"][0].tolist()
    if image_id is not None and sum(1 for value in ids if value == image_id) != n_tokens:
        replaced = False
        if mapping is not None and "<|vision_start|>" in rendered:
            start_char = rendered.find("<|vision_start|>")
            end_char = rendered.find("<|vision_end|>")
            end_char = len(rendered) if end_char < 0 else end_char + len("<|vision_end|>")
            keep = []
            insert_at = None
            for index, pair in enumerate(mapping[0].tolist()):
                begin, end = int(pair[0]), int(pair[1])
                if end <= start_char or begin >= end_char:
                    keep.append(ids[index])
                elif insert_at is None:
                    insert_at = len(keep)
            if insert_at is None:
                insert_at = len(keep)
            block = [image_id] * n_tokens
            if start_id is not None:
                block = [start_id] + block
            if end_id is not None:
                block = block + [end_id]
            ids = keep[:insert_at] + block + keep[insert_at:]
            replaced = True
        if not replaced:
            ids = expand_image_token_ids(ids, n_tokens, image_id, start_id, end_id)
    ids = fit_context_ids(ids, 1024, image_id)
    input_ids = torch.tensor([ids], dtype=torch.long)
    return input_ids, torch.ones_like(input_ids)


def _scatter_image(embeds, input_ids, features, image_id):
    mask = input_ids.to(embeds.device) == int(image_id)
    count = int(mask.sum().item())
    if count != int(features.shape[0]):
        raise RuntimeError(
            f"Reference photo produced {int(features.shape[0])} vision tokens but the prompt has {count}. "
            "The rewriter did not run."
        )
    flat = mask.unsqueeze(-1).expand_as(embeds)
    source = features.to(device=embeds.device, dtype=embeds.dtype).reshape(-1)
    return embeds.masked_scatter(flat, source)


def _cache_argument(model) -> str:
    import inspect
    try:
        params = inspect.signature(model.forward).parameters
    except (TypeError, ValueError):
        return "cache"
    if "cache" in params:
        return "cache"
    if "past_key_values" in params:
        return "past_key_values"
    return "cache"


def _forward_cached(model, cache, *, input_ids=None, inputs_embeds=None, attention_mask=None, position_ids=None):
    """One prefill or one-token decode. `use_cache` keeps KV and linear-attention state in `cache`."""
    kwargs = {
        "input_ids": None if input_ids is None else input_ids,
        "inputs_embeds": inputs_embeds,
        "attention_mask": attention_mask,
        "use_cache": True,
    }
    if position_ids is not None:
        kwargs["position_ids"] = position_ids
    kwargs[_cache_argument(model)] = cache
    with torch.no_grad():
        out = model(**kwargs)
    hidden = getattr(out, "last_hidden_state", None)
    if hidden is None:
        hidden = out[0]
    new_cache = getattr(out, "cache", None) or getattr(out, "past_key_values", None)
    if new_cache is None and not torch.is_tensor(out):
        try:
            new_cache = out[1]
        except Exception:
            new_cache = None
    return hidden, new_cache if new_cache is not None else cache


def _prepare_rewrite_batch(model, tokenizer, prompt, *, reference, foliage, image_features, image_grid, config):
    """Text-only matches the original chat tokenization. A photo inserts vision tokens and mrope positions."""
    from .rewriter import ENHANCER_SYSTEM_REFERENCE, inject_vision_placeholders, mrope_position_rows, reference_user_text

    if not reference:
        messages = [
            {"role": "system", "content": ENHANCER_SYSTEM},
            {"role": "user", "content": "" if prompt is None else str(prompt)},
        ]
        formatted = _chat_prompt(tokenizer, messages, False)
        batch = tokenizer(formatted, return_tensors="pt", truncation=True, max_length=1024)
        return batch["input_ids"], batch["attention_mask"], None, None
    n_tokens = int(image_features.shape[0])
    user = reference_user_text(prompt, foliage=bool(foliage))
    messages = [
        {"role": "system", "content": ENHANCER_SYSTEM_REFERENCE},
        {"role": "user", "content": user},
    ]
    rendered = inject_vision_placeholders(_chat_prompt(tokenizer, messages, False), n_tokens)
    image_id = _special_id(tokenizer, config, "<|image_pad|>", "image_token_id")
    start_id = _special_id(tokenizer, config, "<|vision_start|>", "vision_start_token_id")
    end_id = _special_id(tokenizer, config, "<|vision_end|>", "vision_end_token_id")
    if image_id is None:
        raise RuntimeError("Prompt Rewriter could not find the Qwen image token. The rewriter did not run.")
    input_ids, attention_mask = _tokenize_reference(
        tokenizer, rendered, n_tokens=n_tokens, image_id=image_id, start_id=start_id, end_id=end_id,
    )
    embeds = model.embed_tokens(input_ids.to(_module_device(model)))
    embeds = _scatter_image(embeds, input_ids, image_features, image_id)
    grid = image_grid.get("grid") if isinstance(image_grid, dict) else image_grid
    merge = int(image_grid.get("merge", 2)) if isinstance(image_grid, dict) else 2
    rows = mrope_position_rows(input_ids[0].tolist(), image_id, grid, merge)
    position_ids = torch.tensor(rows, dtype=torch.long).transpose(0, 1).reshape(4, 1, -1)
    return input_ids, attention_mask, embeds, position_ids


def _rewrite_stream(model, lm_head, input_ids, attention_mask, embeds, position_ids, stop, device, limit):
    produced = []
    for _ in range(limit):
        if int(attention_mask.shape[1]) >= 1024:
            break
        hidden = _encode_ids(
            model, input_ids, attention_mask, device=device, inputs_embeds=embeds, position_ids=position_ids,
        )
        nxt = _greedy_token(lm_head, hidden[:, -1:, :])
        del hidden
        if nxt in stop:
            break
        produced.append(nxt)
        step = torch.tensor([[nxt]], dtype=input_ids.dtype)
        input_ids = torch.cat([input_ids, step], dim=1)
        attention_mask = torch.cat([attention_mask, torch.ones(1, 1, dtype=attention_mask.dtype)], dim=1)
        if embeds is not None:
            token = model.embed_tokens(step.to(_module_device(model)))
            embeds = torch.cat([embeds, token.to(dtype=embeds.dtype, device=embeds.device)], dim=1)
        if position_ids is not None:
            nxt_pos = int(position_ids.shape[-1])
            column = torch.full((position_ids.shape[0], position_ids.shape[1], 1), nxt_pos, dtype=position_ids.dtype)
            position_ids = torch.cat([position_ids, column], dim=-1)
    return produced


def _rewrite_gpu(model, lm_head, input_ids, attention_mask, embeds, position_ids, stop, device, limit, cache_factory=None):
    """Prefill once on the resident tower, then score one new token per step."""
    from .rewriter import cached_greedy_decode, make_qwen_cache

    dev = torch.device(device)
    input_ids = input_ids.to(dev)
    attention_mask = attention_mask.to(dev)
    if embeds is not None:
        embeds = embeds.to(dev)
    if position_ids is not None:
        position_ids = position_ids.to(dev)
    config = getattr(model, "config", None)
    cache = cache_factory(config) if cache_factory is not None else make_qwen_cache(config)
    state = {
        "mask": attention_mask, "pos": position_ids, "first": True,
        "next": None if position_ids is None else int(position_ids.shape[-1]),
    }

    def forward(inputs, cache):
        if state["first"] and embeds is not None:
            hidden, cache = _forward_cached(
                model, cache, inputs_embeds=inputs, attention_mask=state["mask"], position_ids=state["pos"],
            )
        else:
            hidden, cache = _forward_cached(
                model, cache, input_ids=inputs, attention_mask=state["mask"],
                position_ids=None if state["pos"] is None else state["pos"],
            )
        state["first"] = False
        return hidden, cache

    def next_inputs(token):
        state["mask"] = torch.cat([state["mask"], torch.ones(1, 1, dtype=state["mask"].dtype, device=dev)], dim=1)
        if state["pos"] is not None:
            nxt = int(state["next"])
            state["next"] = nxt + 1
            state["pos"] = torch.full((state["pos"].shape[0], 1, 1), nxt, dtype=state["pos"].dtype, device=dev)
        return torch.tensor([[token]], dtype=input_ids.dtype, device=dev)

    prefill = embeds if embeds is not None else input_ids
    try:
        produced, cache = cached_greedy_decode(
            forward, lambda hidden: _greedy_token(lm_head, hidden, device=dev),
            prefill, next_inputs, stop, limit, cache, max_length=1024, width=int(attention_mask.shape[1]),
        )
        return produced
    finally:
        cache = None
        state.clear()
        _drop_runtime_cache(model)


def rewrite_prompt(
    model, lm_head, tokenizer, prompt, device="cuda", max_new_tokens=ENHANCER_MAX_NEW, *,
    mode="stream", reference="", visual=None, image_features=None, image_grid=None, foliage=False,
    cache_factory=None, mm_config=None,
):
    """Greedy caption rewrite. The same prompt and photo always yield the same caption.

    `mode="gpu"` prefills once with the Qwen3.5 hybrid cache and then decodes one token
    at a time. `mode="stream"` recomputes the full sequence, one layer at a time.
    A reference photo is read by `visual` (or by `image_features` when the caller
    already ran the tower and freed it).
    """
    reference = _reference_path(reference)
    if reference and image_features is None:
        if visual is None:
            raise RuntimeError("Prompt Rewriter reference image was passed without the vision tower. The rewriter did not run.")
        image_features, _grid_thw, image_grid = encode_reference_features(visual, reference, device if mode == "gpu" else "cpu")
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    config = mm_config or (getattr(visual, "_moss_full_config", None) if visual is not None else getattr(model, "_moss_full_config", None))
    input_ids, attention_mask, embeds, position_ids = _prepare_rewrite_batch(
        model, tokenizer, prompt, reference=bool(reference), foliage=foliage,
        image_features=image_features, image_grid=image_grid, config=config,
    )
    stop = _stop_ids(tokenizer)
    limit = max(1, int(max_new_tokens))
    borrow = None
    if mode == "gpu" and torch.cuda.is_available() and str(device).startswith("cuda"):
        borrow = DeviceBorrow(model, device)
        borrow.__enter__()
        if not borrow.moved:
            mode = "stream"
        elif embeds is not None and _module_device(model).type == "cuda":
            embeds = embeds.to(device)
    try:
        if mode == "gpu":
            produced = _rewrite_gpu(
                model, lm_head, input_ids, attention_mask, embeds, position_ids, stop, device, limit, cache_factory,
            )
        else:
            produced = _rewrite_stream(
                model, lm_head, input_ids, attention_mask, embeds, position_ids, stop, device, limit,
            )
    finally:
        _drop_runtime_cache(model)
        if borrow is not None:
            borrow.__exit__(None, None, None)
    text = _caption_from_ids(tokenizer, produced)
    if not text:
        raise RuntimeError("Prompt Rewriter ran but returned an empty caption. The original prompt was not substituted.")
    return text


def load_lm_head(encoder_path: str):
    """LM head only. Missing or unreadable weights raise; the caller does not pretend the rewrite ran."""
    from safetensors import safe_open

    name = os.path.basename(encoder_path) if encoder_path else "the Qwen text encoder"
    if not encoder_path or not os.path.isfile(encoder_path):
        raise RuntimeError(f"Prompt Rewriter is on, but the enhancer weights are not on disk ({name}). The rewriter did not run.")
    with safe_open(encoder_path, framework="pt", device="cpu") as reader:
        if "lm_head.weight" not in reader.keys():
            raise RuntimeError(
                f"Prompt Rewriter is on, but the Qwen lm_head weights are missing from {name}. "
                "The rewriter did not run."
            )
        try:
            packed, weight, bias = _linear_from_reader(reader, "lm_head")
        except ValueError as exc:
            raise RuntimeError(
                f"Prompt Rewriter is on, but the Qwen lm_head weights could not be read ({exc}). The rewriter did not run."
            ) from exc
        if packed is not None:
            packed.eval()
            return packed
        layer = nn.Linear(int(weight.shape[1]), int(weight.shape[0]), bias=bias is not None)
        _assign(layer, weight)
        if bias is not None and layer.bias is not None:
            layer.bias = nn.Parameter(bias.detach(), requires_grad=False)
        layer.eval()
        return layer


def _dequant_dit_linear(reader, prefix: str) -> torch.Tensor:
    marker = _marker(reader.get_tensor(prefix + ".comfy_quant"))
    weight = dequant_int8(
        reader.get_tensor(prefix + ".weight"), reader.get_tensor(prefix + ".weight_scale"),
        bool(marker.get("convrot")), int(marker.get("convrot_groupsize") or 256),
    )
    return weight.to(torch.bfloat16)


def load_transformer(path: str):
    from safetensors import safe_open
    from .pipeline_moss_image import MOSSImageTransformer

    with torch.device("meta"):
        model = MOSSImageTransformer()
    reader = safe_open(path, framework="pt", device="cpu")
    try:
        return _finish_transformer(reader, model)
    finally:
        reader.__exit__(None, None, None)


def _finish_transformer(reader, model):
    def bf16(key):
        return reader.get_tensor(key).to(torch.bfloat16)

    def take(module, key, bias_key=None):
        _assign(module, bf16(key))
        if bias_key and getattr(module, "bias", None) is not None:
            module.bias = nn.Parameter(bf16(bias_key), requires_grad=False)

    take(model.video_embedder, "video_embedder.weight", "video_embedder.bias")
    take(model.text_embedder.proj, "text_embedder.proj.weight", "text_embedder.proj.bias")
    for block in range(2):
        root = f"text_embedder.blocks.{block}"
        mod = model.text_embedder.blocks[block]
        for name in ("qkv", "proj", "ffn_gate", "ffn_up", "ffn_down"):
            take(getattr(mod, name), f"{root}.{name}.weight", f"{root}.{name}.bias")
        for name in ("norm1", "norm2", "q_norm", "k_norm"):
            _assign(getattr(mod, name), bf16(f"{root}.{name}.weight"))
    take(model.time_embedding[0], "time_embedding.0.weight", "time_embedding.0.bias")
    take(model.time_embedding[2], "time_embedding.2.weight", "time_embedding.2.bias")
    take(model.shared_block_modulation, "shared_block_modulation.weight", "shared_block_modulation.bias")
    take(model.video_head_modulation, "video_head_modulation.weight", "video_head_modulation.bias")
    _assign(model.final_norm_video, bf16("final_norm_video.weight"))
    _assign(model.final_linear_video, bf16("final_linear_video.weight"))
    for index, layer in enumerate(model.layers):
        root = f"layers.{index}"
        for name in ("norm1", "norm2", "q_norm", "k_norm"):
            _assign(getattr(layer, name), bf16(f"{root}.{name}.weight"))
        qkv = _dequant_dit_linear(reader, root + ".proj.qkv")
        q, k, v = qkv.chunk(3, 0)
        _assign(layer.proj["q"], q)
        _assign(layer.proj["k"], k)
        _assign(layer.proj["v"], v)
        _assign(layer.proj["o"], _dequant_dit_linear(reader, root + ".proj.o"))
        _assign(layer.proj["ffn_up_gate"], _dequant_dit_linear(reader, root + ".proj.ffn_up_gate"))
        _assign(layer.proj["ffn_down"], _dequant_dit_linear(reader, root + ".proj.ffn_down"))
        del qkv, q, k, v
    missing = [name for name, param in model.named_parameters() if param.is_meta]
    if missing:
        raise RuntimeError("DiT still has empty weights: " + ", ".join(missing[:8]))
    model.eval()
    return model


def load_vae(vae_path: str, config_dir: str):
    """flux2-vae_small uses the FLUX.2 encoder widths and a narrower decoder (96, 192, 384, 384)."""
    from diffusers import AutoencoderKLFlux2
    from safetensors.torch import load_file

    config = AutoencoderKLFlux2.load_config(config_dir)
    config["block_out_channels"] = [128, 256, 512, 512]
    config["decoder_block_out_channels"] = [96, 192, 384, 384]
    vae = AutoencoderKLFlux2.from_config(config)
    state = load_file(vae_path, device="cpu")
    missing, unexpected = vae.load_state_dict(state, strict=False)
    real_missing = [key for key in missing if not key.endswith("num_batches_tracked")]
    if real_missing or unexpected:
        raise RuntimeError(f"FLUX.2 small VAE mismatch, missing={real_missing[:6]} unexpected={unexpected[:6]}")
    vae.eval()
    return vae


def ram_snapshot():
    import psutil
    vm = psutil.virtual_memory()
    return {"usedPct": round(100 * (1 - vm.available / vm.total), 1), "availableGB": round(vm.available / 2 ** 30, 2), "totalGB": round(vm.total / 2 ** 30, 2)}


def assert_ram_ceiling(extra_bytes: int, what: str, ceiling=0.80):
    import psutil
    vm = psutil.virtual_memory()
    projected = (vm.total - vm.available) + extra_bytes
    if projected / vm.total > ceiling:
        raise RuntimeError(
            f"{what} would push system RAM to {100 * projected / vm.total:.0f}% (ceiling {100 * ceiling:.0f}%)."
        )


def _is_oom(exc):
    name = type(exc).__name__
    if name in ("OutOfMemoryError", "CudaOutOfMemoryError"):
        return True
    return "out of memory" in str(exc).lower()


def _refuse_missing_enhancer(paths):
    from .ram_preflight import enhancer_unavailable_message
    message = enhancer_unavailable_message(
        paths.get("textEncoder") or "",
        separate_rel=paths.get("enhancerRel") or "",
        separate_path=paths.get("enhancer") or "",
    )
    if message:
        raise RuntimeError(message)


def _refuse_missing_visual(paths):
    from .ram_preflight import visual_unavailable_message
    message = visual_unavailable_message(paths.get("textEncoder") or "")
    if message:
        raise RuntimeError(message)


def _enhancer_weight_path(paths):
    return paths.get("enhancer") or paths.get("textEncoder") or ""


def _lm_head_bill(paths):
    """Bytes the rewriter adds when the text tower is already resident."""
    from .ram_preflight import lm_head_bytes
    head = lm_head_bytes(_enhancer_weight_path(paths))
    if head:
        return head
    if paths.get("enhancer"):
        size = os_size(paths["enhancer"])
        return size or None
    return None


def _visual_bill(paths):
    from .ram_preflight import visual_bytes
    return visual_bytes(paths.get("textEncoder") or "")


def _load_reference_tower(paths):
    """Vision weights. One cached copy; Keep model loaded decides whether it stays."""
    visual = load_vision_tower(paths.get("textEncoder") or "", paths["tokenizer"])
    return visual, getattr(visual, "_moss_full_config", None)


def sample_moss(paths, prompt, height, width, steps, guidance, seed, vae_config, negative="", device="cuda", pipe=None, *, dit_mode="auto", schedule="standard", lora_path="", enhancer=False, reference="", rewriter_mode="auto", foliage=False, keep_loaded=True):
    """Encode Qwen, then sample.

    enhancer=False leaves lm_head and the vision tower on disk, and ignores a reference
    photo. enhancer=True rewrites the positive prompt with the LM head. A reference
    photo loads model.visual for that rewrite. The text tower, LM head, and vision
    weights are one cache, shared with the text encoder. keep_loaded retains that
    copy; keep_loaded false releases it after the rewrite and the encode. Auto keeps
    Qwen on the GPU with its hybrid cache when about 9 GB is free after the DiT is
    parked; otherwise the text tower still streams one layer at a time. Resident DiT
    keeps the dequantized bf16 transformer on the GPU for 512 and 512x768 when enough
    VRAM is free. A resident pipe is parked on CPU only when embeddings miss, so a
    cache hit does not move the DiT before sampling. The same prompt, rewriter flag,
    and reference photo reuse cached embeddings. A rewrite also caches the caption
    with the rewriter on or off and with the photo cleared, so the next batch of
    that caption is a cache hit.
    """
    import time
    from .lora import apply_lora_file, clear_dmd_lora, dmd_attached
    from .modes import choose_rewriter_after_offload, resolve_dit_mode, resolve_schedule
    from .pipeline_moss_image import MOSSImagePipeline, MOSSImageScheduler
    from .ram_preflight import (
        assert_qwen_load_fits, classify_embed_lookup,
        prompt_embed_key, qwen_bill_bytes, read_system_ram, reference_identity, resolve_sample_flags,
        store_prompt_embeds,
    )

    import psutil
    vm = psutil.virtual_memory()
    ram = moss_ram_gate(vm.total, vm.available, loaded=pipe is not None)
    if ram["block"] and pipe is None:
        raise RuntimeError(ram["reason"])
    plan = resolve_schedule(schedule, bool(lora_path), steps, guidance)
    steps = int(plan["steps"])
    guidance = float(plan["guidance"])
    use_lora = bool(plan["lora"])
    fallback = plan["fallback"]
    do_cfg = guidance != 1
    enhancer, reference = resolve_sample_flags(enhancer, reference)
    foliage = bool(foliage)
    ref_id = reference_identity(reference) if reference else ""
    prompts = [prompt] + ([negative or ""] if do_cfg else [])
    embed_key = prompt_embed_key(paths.get("textEncoder") or "", prompt, negative, do_cfg, enhancer=enhancer, reference=ref_id)
    before = _vram()
    t_encode = time.time()
    lookup = classify_embed_lookup(pipe, embed_key, enhancer=enhancer)
    rewritten = lookup["rewritten"]
    cached = (lookup["embeds"], lookup["mask"]) if lookup["hit"] else None
    rewriter_ran = False
    dit_park_s = 0.0
    rewriter_rss = None
    held_qwen = None
    keep_loaded = keep_loaded is not False
    rewriter = {
        "mode": "stream", "requested": "auto", "freeMB": 0,
        "reason": "Embeddings were cached, so Qwen was not loaded.",
    }
    if cached is None:
        # Park the DiT before reading free VRAM. It stays in system RAM, so the RAM
        # preflight still counts it; it just does not share the GPU with Qwen.
        def park():
            if pipe is None:
                return
            if getattr(pipe, "transformer", None) is not None:
                pipe.transformer.to("cpu")
            if getattr(pipe, "vae", None) is not None:
                pipe.vae.to("cpu")
            gc_cuda()

        cuda = torch.cuda.is_available() and str(device).startswith("cuda")
        t_park = time.perf_counter()
        rewriter = choose_rewriter_after_offload(
            rewriter_mode, park=park, free_mb=lambda: _cuda_budget()[0], cuda=cuda,
        )
        dit_park_s = time.perf_counter() - t_park
        if enhancer:
            _refuse_missing_enhancer(paths)
        if reference:
            if not os.path.isfile(reference):
                raise RuntimeError(f"Prompt Rewriter reference image was not found ({reference}). The rewriter did not run.")
            _refuse_missing_visual(paths)
    if cached is not None:
        embeds, mask = cached
        encoder_source = lookup["source"]
        qwen_preflight = assert_qwen_load_fits(
            read_system_ram, file_bytes=0, text_tower_bytes=None, embeddings_cached=True,
        )
    else:
        rss_before = _proc_rss()
        missing = missing_qwen_bill(pipe, paths, enhancer=enhancer, reference=bool(reference))
        if missing["resident"]:
            encoder_source = "resident-encoder"
            qwen_preflight = assert_qwen_load_fits(
                read_system_ram, file_bytes=0, text_tower_bytes=None, encoder_resident=True,
            )
        elif missing["known"]:
            qwen_preflight = assert_qwen_load_fits(
                read_system_ram,
                file_bytes=0,
                text_tower_bytes=missing["bytes"] or None,
                encoder_resident=not missing["bytes"],
                enhancer=missing["enhancer"],
                visual=missing["visual"],
                collect=gc_cuda,
            )
            encoder_source = qwen_preflight["source"]
        else:
            encoder_path = paths.get("textEncoder") or ""
            separate = paths.get("enhancer") or ""
            qwen_preflight = assert_qwen_load_fits(
                read_system_ram,
                file_bytes=os_size(encoder_path) + (os_size(separate) if enhancer and separate else 0),
                text_tower_bytes=qwen_bill_bytes(encoder_path, enhancer=enhancer, enhancer_path=separate, visual=bool(reference)),
                enhancer=enhancer,
                visual=bool(reference),
                collect=gc_cuda,
            )
            encoder_source = qwen_preflight["source"]
        pack = ensure_qwen_cache(pipe, paths, enhancer=enhancer, reference=bool(reference))
        encoder, tokenizer = pack["encoder"], pack["tokenizer"]
        head, visual, mm_config = pack["head"], pack["visual"], pack["mm"]
        reused = bool(pack["reused"])
        if reused:
            encoder_source = "resident-encoder"
        on_gpu = False
        image_features = None
        image_grid = None
        if enhancer and reference:
            # Vision uses the GPU first, then its CPU storage is restored, so it
            # does not sit beside the text tower.
            image_features, _grid_thw, image_grid = encode_reference_features(
                visual, reference, device if rewriter.get("mode") == "gpu" else "cpu",
            )
        borrow = DeviceBorrow(encoder, device if rewriter.get("mode") == "gpu" else "cpu")
        try:
            borrow.__enter__()
            on_gpu = bool(borrow.moved) and _module_device(encoder).type == "cuda"
            if rewriter.get("mode") == "gpu" and not on_gpu:
                rewriter = {
                    **rewriter, "mode": "stream",
                    "reason": rewriter.get("reason", "") + " GPU residency ran out of VRAM and fell back to layer streaming.",
                }
            if enhancer:
                rewritten = rewrite_prompt(
                    encoder, head, tokenizer, prompt, device=device,
                    mode="gpu" if on_gpu else "stream", reference=reference, visual=visual,
                    image_features=image_features, image_grid=image_grid, foliage=foliage,
                    mm_config=mm_config,
                )
                rewriter_ran = True
                prompts = [rewritten] + ([negative or ""] if do_cfg else [])
            embeds, mask = encode_prompts(
                encoder, tokenizer, prompts, device=device, resident=on_gpu,
            )
        finally:
            borrow.__exit__(None, None, None)
            _drop_runtime_cache(encoder)
            freed = False
            if keep_loaded:
                if pipe is not None:
                    attach_qwen_cache(pipe, encoder, tokenizer, head, visual)
                else:
                    held_qwen = (encoder, tokenizer, head, visual)
            else:
                release_qwen_cache(pipe, encoder, tokenizer, head, visual)
                freed = True
            if not freed:
                gc_cuda()
            if rewriter_ran:
                rewriter_rss = {
                    "before": rss_before,
                    "after": _proc_rss(),
                    "reused": reused,
                    "freed": freed,
                }
    encode_s = round(time.time() - t_encode, 2)
    after_encode = _vram()
    ram_after_encode = ram_snapshot()
    if pipe is None:
        assert_ram_ceiling(os_size(paths["transformer"]) * 2 + (1 << 30), "Loading the MOSS DiT")
        transformer = load_transformer(paths["transformer"])
        vae = load_vae(paths["vae"], vae_config)
        pipe = MOSSImagePipeline(transformer, MOSSImageScheduler(), vae=vae)
        pipe._dmd_path = ""
    if held_qwen is not None and keep_loaded:
        attach_qwen_cache(pipe, *held_qwen)
        held_qwen = None
    if not lookup["hit"]:
        # A hit already holds the rewrite handoff keys. Storing this one key again
        # would drop the caption aliases the next checkbox state still needs.
        store_prompt_embeds(pipe, embed_key, embeds, mask, rewritten if enhancer else None)
    transformer, vae = pipe.transformer, pipe.vae
    if use_lora:
        try:
            if not dmd_attached(transformer) or getattr(pipe, "_dmd_path", "") != lora_path:
                clear_dmd_lora(transformer)
                pipe._dmd_info = apply_lora_file(transformer, lora_path, float(plan["strength"]))
                pipe._dmd_path = lora_path
        except Exception as exc:
            clear_dmd_lora(transformer)
            pipe._dmd_path = ""
            use_lora = False
            steps, guidance = 20, 3.0
            do_cfg = True
            fallback = "8-step DMD LoRA could not be applied (%s). Using the standard 20-step sampler." % exc
            if embeds.shape[0] == 1:
                # The fast path encoded only the positive prompt. Re-encode is not possible: the encoder is gone.
                # CFG 3 needs a negative row, so stay at CFG 1 for this image and say so.
                guidance = 1.0
                do_cfg = False
                fallback += " CFG stays at 1 for this image because the text encoder was already dropped."
    elif dmd_attached(transformer):
        clear_dmd_lora(transformer)
        pipe._dmd_path = ""
    free_mb, total_mb = _cuda_budget()
    decision = resolve_dit_mode(dit_mode, height, width, free_mb, total_mb, lora=use_lora)
    dit_bytes = sum(p.numel() * p.element_size() for p in transformer.parameters())
    generator = torch.Generator(device=device if torch.cuda.is_available() else "cpu").manual_seed(int(seed))
    pos, pos_mask = embeds[:1], mask[:1]
    neg = neg_mask = None
    if do_cfg and embeds.shape[0] > 1:
        neg, neg_mask = embeds[1:], mask[1:]
    elif do_cfg:
        guidance = 1.0
        do_cfg = False

    dit_move_s = 0.0

    def run(mode):
        nonlocal dit_move_s
        if mode == "resident":
            import psutil
            vm = psutil.virtual_memory()
            projected = (vm.total - vm.available) + (2 << 30)
            if vm.total and projected / vm.total > 0.80:
                return None
            pipe._block_offload = None
            pipe._resident_device = device
            transformer._block_offload = None
            t_move = time.perf_counter()
            transformer.to(device)
            dit_move_s = time.perf_counter() - t_move
        else:
            pipe._resident_device = None
            pipe._block_offload = device
            transformer._block_offload = device
            t_move = time.perf_counter()
            if any(p.device.type != "cpu" for p in transformer.parameters()):
                transformer.to("cpu")
                gc_cuda()
            dit_move_s = time.perf_counter() - t_move
        return pipe(
            prompt_embeds=pos, prompt_attention_mask=pos_mask,
            negative_prompt_embeds=neg, negative_prompt_attention_mask=neg_mask,
            height=height, width=width, num_inference_steps=int(steps), guidance_scale=float(guidance),
            generator=generator,
        ).images[0]

    oom_fallback = False
    t_sample = time.time()
    try:
        image = run(decision["mode"])
        if image is None:
            decision = {
                "mode": "block", "requested": decision["requested"],
                "reason": decision["reason"] + " Resident DiT would pass the 80% RAM ceiling, so block offload is used.",
            }
            image = run("block")
    except Exception as exc:
        if decision["mode"] != "resident" or not _is_oom(exc):
            raise
        oom_fallback = True
        gc_cuda()
        try:
            transformer.to("cpu")
        except Exception:
            pass
        gc_cuda()
        decision = {
            "mode": "block", "requested": decision["requested"],
            "reason": decision["reason"] + " Resident DiT ran out of VRAM and fell back to block offload.",
        }
        generator = torch.Generator(device=device if torch.cuda.is_available() else "cpu").manual_seed(int(seed))
        image = run("block")
    sample_s = round(time.time() - t_sample, 2)
    stage_s = getattr(pipe, "_moss_stage_s", None) or {}
    transformer.to("cpu")
    if vae is not None:
        vae.to("cpu")
    gc_cuda()
    after = _vram()
    reference_used = bool(reference) and rewriter_ran
    return pipe, image, {
        "offload": decision["mode"], "ditMode": decision["mode"], "ditRequested": decision["requested"],
        "ditReason": decision["reason"], "schedule": "fast" if use_lora else "standard",
        "scheduleRequested": plan["requested"], "scheduleFallback": fallback, "lora": use_lora,
        "loraApplied": int((getattr(pipe, "_dmd_info", None) or {}).get("applied") or 0) if use_lora else 0,
        "steps": int(steps), "guidance": float(guidance), "enhancer": rewriter_ran,
        "embedCache": "hit" if lookup["hit"] else "miss",
        "rewrittenPrompt": rewritten or "", "reference": reference_used,
        "rewriterMode": rewriter.get("mode"), "rewriterRequested": rewriter.get("requested"),
        "rewriterReason": rewriter.get("reason") or "", "rewriterFreeMB": rewriter.get("freeMB"),
        "oomFallback": oom_fallback,
        "encodeS": encode_s, "sampleS": sample_s,
        "ditParkS": round(dit_park_s, 3), "ditMoveS": round(dit_move_s, 3),
        "diffusionS": stage_s.get("diffusion", 0), "decodeS": stage_s.get("decode", 0),
        "vramBefore": before, "vramAfterEncode": after_encode,
        "vramAfterSample": after, "ramAfterEncode": ram_after_encode, "ramAfterSample": ram_snapshot(),
        "ramCheck": ram, "freeMB": free_mb, "totalMB": total_mb, "ditBytes": dit_bytes,
        "encoder": encoder_source, "qwenPreflight": qwen_preflight,
        "rewriterRss": rewriter_rss,
    }


def moss_ram_gate(total, available, *, loaded=False):
    from .modes import moss_ram_status
    return moss_ram_status(total, available, loaded=loaded)


def _cuda_budget():
    if not torch.cuda.is_available():
        return 0, 0
    free, total = torch.cuda.mem_get_info()
    return round(free / 2 ** 20), round(total / 2 ** 20)


def os_size(path):
    import os
    return os.path.getsize(path) if path else 0


def _vram():
    if not torch.cuda.is_available():
        return {}
    free, total = torch.cuda.mem_get_info()
    return {"freeMB": round(free / 2 ** 20), "totalMB": round(total / 2 ** 20),
            "allocatedMB": round(torch.cuda.memory_allocated() / 2 ** 20),
            "reservedMB": round(torch.cuda.memory_reserved() / 2 ** 20)}


def gc_cuda():
    from hostmem import release_cached_memory
    release_cached_memory()
