"""Prompt Rewriter policy that does not import torch.

The GPU path keeps one Qwen3.5 hybrid cache for the whole caption: prefill runs
once, and every later step feeds a single new token so the linear-attention
recurrent state stays in that cache. Layer streaming is the low-VRAM fallback
and does not use this loop.
"""
from __future__ import annotations

# CPU dequant chunks stay small. The GPU path scores 8192 rows, or 16384 when
# several GB are still free after the language model is resident.
CPU_LOGIT_ROWS = 2048
GPU_LOGIT_ROWS = 8192
GPU_LOGIT_ROWS_WIDE = 16384
GPU_WIDE_FREE_BYTES = 4 << 30

# Longest side of a reference photo. 448 keeps the merged vision tokens at or
# under 14x14 for the default 16x2 Qwen patch, which is the whole point of the bound.
REFERENCE_MAX_SIDE = 448

# Same contract as the text-only rewriter, plus the photo is evidence for
# material detail and is not a scene to copy.
ENHANCER_SYSTEM_REFERENCE = (
    "You are the MOSS-Image prompt rewriter for a game texture generator. "
    "A reference photo is attached. Read the photo for visible material and foliage detail only: "
    "colour palette, surface structure, grain, wear, lichen, moss, and leaf shape. "
    "Rewrite the user's texture or foliage caption into one detailed caption that can go straight into the image model.\n\n"
    "Output only the caption. No title, preamble, explanation, alternatives, questions, or code fences.\n\n"
    "The caption describes the finished picture. Preserve every constraint already in the prompt: "
    "the subject, colours, counts, seamless tiling, camera, lighting, background, and anything the prompt says to avoid. "
    "Keep a seamless tileable top-down ground or bark surface as a flat texture map. "
    "Keep an isolated foliage cutout card isolated. "
    "Do not add people, animals, readable text, logos, sky, a horizon, or a new medium. "
    "Do not turn a flat texture map into a scene, and do not turn an isolated plant card into a landscape. "
    "Do not copy the photo's framing, sky, ground plane, or background.\n\n"
    "Use the photo to fill in visible material detail the user left open. If the prompt is already a complete caption, "
    "keep its meaning and only make the wording more concrete."
)

HYBRID_CACHE_NAMES = ("Qwen3_5DynamicCache", "Qwen3_5HybridCache")


def logit_chunk_rows(device, *, free_bytes=None) -> int:
    """Row count for one LM-head score. CUDA uses 8192, or 16384 when 4 GB is still free."""
    kind = getattr(device, "type", device)
    if str(kind) != "cuda":
        return CPU_LOGIT_ROWS
    free = GPU_WIDE_FREE_BYTES - 1 if free_bytes is None else int(free_bytes)
    if free >= GPU_WIDE_FREE_BYTES:
        return GPU_LOGIT_ROWS_WIDE
    return GPU_LOGIT_ROWS


def iter_logit_rows(n_rows: int, chunk: int):
    n = max(0, int(n_rows))
    step = max(1, int(chunk))
    start = 0
    while start < n:
        end = min(n, start + step)
        yield start, end
        start = end


def cached_greedy_decode(forward, score, prefill, next_inputs, stop_ids, max_new_tokens, cache, *, max_length=1024, width=0):
    """Prefill `prefill` once, then call `forward` with one new token at a time.

    `forward(inputs, cache)` returns `(hidden, cache)`. The same cache object is
    the linear-attention recurrent state: replacing it would recompute the prompt.
    `next_inputs(token)` must be that single new token, not the whole sequence.
    `score(hidden)` reads the last position and returns a token id.
    """
    produced = []
    inputs = prefill
    step_width = int(width or 0)
    limit = max(1, int(max_new_tokens))
    stops = set(stop_ids or ())
    for _ in range(limit):
        if step_width >= int(max_length):
            break
        hidden, cache = forward(inputs, cache)
        token = int(score(hidden))
        if token in stops:
            break
        produced.append(token)
        inputs = next_inputs(token)
        step_width += 1
    return produced, cache


def make_qwen_cache(config, module=None):
    """The installed Qwen3.5 hybrid cache, which holds KV and linear-attention state.

    `Qwen3_5DynamicCache` / `Qwen3_5HybridCache` win when that transformers build
    still has them. Newer builds fold the same state into `DynamicCache(config=...)`.
    """
    source = module if module is not None else _import_qwen_modeling()
    if source is not None:
        for name in HYBRID_CACHE_NAMES:
            cls = getattr(source, name, None)
            if cls is None:
                continue
            try:
                return cls(config=config)
            except TypeError:
                return cls()
    dynamic = _dynamic_cache_class()
    if dynamic is None:
        raise RuntimeError(
            "Prompt Rewriter fast path needs the transformers Qwen3.5 cache. The rewriter did not run."
        )
    try:
        return dynamic(config=config)
    except TypeError:
        return dynamic()


def _import_qwen_modeling():
    try:
        from transformers.models.qwen3_5 import modeling_qwen3_5 as modeling
    except Exception:
        return None
    return modeling


def _dynamic_cache_class():
    try:
        from transformers.cache_utils import DynamicCache
    except Exception:
        return None
    return DynamicCache


def reference_user_text(prompt, *, foliage: bool) -> str:
    """User turn. The photo supplies material detail; the caption keeps the texture contract."""
    body = "" if prompt is None else str(prompt)
    if foliage:
        kind = (
            "an isolated foliage cutout card. Take colour palette, surface structure, grain, wear, "
            "lichen, moss, and leaf shape from the photo. Keep the plant isolated on its plain background. "
            "Do not describe a landscape, scene, sky, horizon, or text."
        )
    else:
        kind = (
            "a seamless tileable top-down ground or bark surface. Take colour palette, surface structure, "
            "grain, wear, lichen, moss, and leaf shape from the photo. Keep it a flat texture map with no "
            "scene, sky, horizon, or text."
        )
    return f"The attached photo is a material reference for {kind}\n\n{body}"


def inject_vision_placeholders(rendered: str, n_tokens: int) -> str:
    """Put `<|image_pad|>` tokens in the user turn. One existing pad is expanded to `n_tokens`."""
    n = max(0, int(n_tokens))
    span = "<|vision_start|>" + ("<|image_pad|>" * n) + "<|vision_end|>"
    text = "" if rendered is None else str(rendered)
    pads = text.count("<|image_pad|>")
    if pads == n and n > 0:
        return text
    if pads == 1:
        return text.replace("<|image_pad|>", "<|image_pad|>" * n, 1)
    needle = "<|im_start|>user\n"
    if needle in text:
        return text.replace(needle, needle + span, 1)
    return span + "\n" + text


def fit_context_ids(token_ids, max_length, image_id=None):
    """Keep the image-pad run inside `max_length`. Text is what gets cut."""
    ids = [int(x) for x in token_ids]
    limit = int(max_length)
    if len(ids) <= limit:
        return ids
    if image_id is None:
        return ids[:limit]
    image_id = int(image_id)
    positions = [i for i, value in enumerate(ids) if value == image_id]
    if not positions:
        return ids[:limit]
    first, last = positions[0], positions[-1]
    image = ids[first:last + 1]
    if len(image) >= limit:
        raise RuntimeError("The reference photo is too large for the Prompt Rewriter context. The rewriter did not run.")
    tail = ids[last + 1:]
    head = ids[:first]
    budget = limit - len(image)
    if len(tail) >= budget:
        return image + tail[-budget:]
    return head[-(budget - len(tail)):] + image + tail


def mrope_position_rows(token_ids, image_id, grid, merge: int):
    """One (text, temporal, height, width) row per token.

    Text tokens share one position across all four axes. Image tokens keep the
    Qwen3.5 grid: time stays put, height and width walk the merged patch grid.
    """
    ids = [int(x) for x in token_ids]
    t, h, w = [int(x) for x in grid]
    step = max(1, int(merge))
    llm_h = max(1, h // step)
    llm_w = max(1, w // step)
    rows = []
    current = 0
    index = 0
    pad = None if image_id is None else int(image_id)
    while index < len(ids):
        if pad is not None and ids[index] == pad:
            end = index
            while end < len(ids) and ids[end] == pad:
                end += 1
            count = end - index
            vis = []
            for tt in range(max(1, t)):
                for hh in range(llm_h):
                    for ww in range(llm_w):
                        vis.append((current + tt, current + hh, current + ww))
            if len(vis) < count:
                vis.extend([(current, current, current)] * (count - len(vis)))
            for temporal, height, width in vis[:count]:
                # Row 0 is the causal-mask index. The other three are M-RoPE.
                rows.append((len(rows), temporal, height, width))
            current += max(llm_h, llm_w)
            index = end
        else:
            rows.append((len(rows), current, current, current))
            current += 1
            index += 1
    return rows


def expand_image_token_ids(token_ids, n_tokens, image_id, start_id=None, end_id=None):
    """Make the image-pad run exactly `n_tokens` long. Returns a new list of ids."""
    ids = [int(x) for x in token_ids]
    n = max(0, int(n_tokens))
    if image_id is None or n <= 0:
        return ids
    image_id = int(image_id)
    positions = [i for i, value in enumerate(ids) if value == image_id]
    if len(positions) == n:
        return ids
    if len(positions) == 1:
        index = positions[0]
        return ids[:index] + [image_id] * n + ids[index + 1:]
    if len(positions) > 1:
        first, last = positions[0], positions[-1]
        return ids[:first] + [image_id] * n + ids[last + 1:]
    block = [image_id] * n
    if start_id is not None and end_id is not None:
        block = [int(start_id)] + block + [int(end_id)]
    # No pad survived tokenization. Prepend the span so the photo is still in the user turn.
    return block + ids


def insert_ids_at(token_ids, index: int, block) -> list:
    ids = [int(x) for x in token_ids]
    at = max(0, min(int(index), len(ids)))
    extra = [int(x) for x in block]
    return ids[:at] + extra + ids[at:]


def bound_image_size(width: int, height: int, *, factor: int = 32, max_side: int = REFERENCE_MAX_SIDE):
    """Snap a reference photo so both sides are multiples of `factor` and the long side fits."""
    factor = max(1, int(factor))
    max_side = max(factor, int(max_side))
    w = max(1, int(width))
    h = max(1, int(height))
    long_side = max(w, h)
    if long_side > max_side:
        scale = max_side / float(long_side)
        w = max(1, int(round(w * scale)))
        h = max(1, int(round(h * scale)))

    def snap(n):
        return max(factor, int(round(n / factor)) * factor)

    w, h = snap(w), snap(h)
    while max(w, h) > max_side:
        if w >= h and w > factor:
            w -= factor
        elif h > factor:
            h -= factor
        else:
            break
    return w, h


def fit_reference_grid(width: int, height: int, *, patch: int = 16, merge: int = 2, temporal: int = 2, max_side: int = REFERENCE_MAX_SIDE):
    """Bounded size, patch grid, and merged vision-token count for one still photo.

    `temporal` is the Conv3d kernel depth (the frame is repeated inside each patch).
    The grid's time axis stays 1, which is what Qwen3.5's image path expects.
    """
    patch = max(1, int(patch))
    merge = max(1, int(merge))
    factor = patch * merge
    w, h = bound_image_size(width, height, factor=factor, max_side=max_side)
    grid_h = h // patch
    grid_w = w // patch
    tokens = (grid_h // merge) * (grid_w // merge)
    return {
        "width": w,
        "height": h,
        "grid": (1, grid_h, grid_w),
        "tokens": int(tokens),
        "patch": patch,
        "merge": merge,
        "temporal": max(1, int(temporal)),
    }


def pack_reference_pixels(rgb, *, patch: int = 16, temporal: int = 2):
    """Pack HWC RGB into Qwen's Conv3d patch layout: `(patches, C * T * P * P)`.

    `rgb` is already resized to a multiple of `patch` and normalized. The view
    order matches `hidden.view(-1, C, temporal, patch, patch)`.
    """
    import numpy as np

    arr = np.asarray(rgb, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[2] != 3:
        raise ValueError(f"reference image must be HWC RGB, got {getattr(arr, 'shape', None)}")
    height, width, _channels = arr.shape
    patch = int(patch)
    if patch < 1 or height % patch or width % patch:
        raise ValueError(f"reference image {width}x{height} is not divisible by patch {patch}")
    temporal = max(1, int(temporal))
    grid_h = height // patch
    grid_w = width // patch
    frames = np.stack([arr] * temporal, axis=0)
    packed = frames.reshape(temporal, grid_h, patch, grid_w, patch, 3)
    packed = np.transpose(packed, (1, 3, 5, 0, 2, 4))
    return np.ascontiguousarray(packed.reshape(grid_h * grid_w, -1))


def normalize_rgb(rgb):
    """Qwen vision mean/std of 0.5, so pixels land in [-1, 1]."""
    import numpy as np

    arr = np.asarray(rgb, dtype=np.float32)
    if arr.max(initial=0) > 1.5:
        arr = arr / 255.0
    return (arr - 0.5) / 0.5
