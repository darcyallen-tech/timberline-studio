"""RAM budget for loading the MOSS Qwen encoder. Pure except `read_system_ram`.

`sample_moss` loads the W4A8 text tower, encodes the prompt, then deletes the encoder.
The dequantized DiT stays in system RAM between generations (the ~19 GB the status
bar shows). The old preflight charged `os.path.getsize(text encoder) + 1 GiB` on
every generation:

    qwen3.5_9b_w4a8_gptq.safetensors is 7,343,591,088 bytes.
    model.language_model.*  4,926,677,456  copied into private RAM (packed W4A8 / int8)
    lm_head.*                1,018,112,072  left on disk
    model.visual.*             912,020,960  left on disk
    mtp.*                      486,581,248  left on disk
    header                         199,352

That is 8,417,332,912 bytes of imagined growth. On a machine at 44/63 GiB it
projects to 82%, which is already over the 80% ceiling, and the same formula
prints 87% once committed RAM is 46.97 GiB. `load_text_encoder` only copies
`model.language_model.*`. The safetensors map is file cache: standby pages are
inside `available` and are not a second private copy.

Unchanged prompts reuse the cached embeddings, so a reroll does not load Qwen
and adds nothing. A resident encoder is not charged again. A real load is
charged the text-tower bytes plus a small working margin. The 80% ceiling still
rejects a load that would actually cross it.

Prompt Rewriter (enhancer) is off unless the panel asks for it. Off, the charge
stays `model.language_model.*` and `lm_head.*` stays on disk. On, the charge
adds `lm_head.*` the first time that head is copied. A reference photo also adds
`model.visual.*` the first time. Those weights are one cache shared with the
text tower: Keep model loaded retains the copy, and turning it off releases it.
A later rewrite of the same pieces adds nothing. With no reference photo the
vision tower stays on disk. A cached prompt, including a cached rewrite, still
adds nothing.
"""
from __future__ import annotations

import json
import os
import sys

GiB = 1 << 30
QWEN_RAM_CEILING = 0.80
# Tokenizer, hidden states, and allocator slack on top of the bytes that are copied.
QWEN_ENCODE_HEADROOM = 1 << 29
# Header unreadable: keep the historical whole-file charge, including its 1 GiB pad.
UNKNOWN_FILE_HEADROOM = 1 << 30
TEXT_TOWER_PREFIX = "model.language_model."
LM_HEAD_PREFIX = "lm_head."
VISUAL_PREFIX = "model.visual."

_HEADER_CACHE: dict = {}


def committed_bytes(total: int, available: int) -> int:
    """Bytes that are not free for a new allocation.

    `available` is Node `os.freemem` / `GlobalMemoryStatusEx.ullAvailPhys` /
    psutil `available`. On Windows that includes standby and the file cache.
    Those pages are reusable, so they are not committed. `virtual_memory().percent`
    and a `used` figure that treats cache as committed are not consulted.
    """
    total = max(0, int(total or 0))
    available = max(0, int(available or 0))
    if available > total:
        available = total
    return total - available


def qwen_load_extra(
    *,
    file_bytes: int,
    text_tower_bytes: int | None,
    encoder_resident: bool = False,
    embeddings_cached: bool = False,
    headroom: int = QWEN_ENCODE_HEADROOM,
) -> dict:
    """Incremental private RAM a Qwen load will add. Zero when nothing is loaded."""
    if embeddings_cached:
        return {"extraBytes": 0, "source": "cached-embeddings"}
    if encoder_resident:
        return {"extraBytes": 0, "source": "resident-encoder"}
    if text_tower_bytes is not None and int(text_tower_bytes) > 0:
        return {"extraBytes": int(text_tower_bytes) + int(headroom), "source": "text-tower"}
    return {"extraBytes": max(0, int(file_bytes or 0)) + UNKNOWN_FILE_HEADROOM, "source": "file"}


def qwen_ram_decision(
    *,
    total: int,
    available: int,
    file_bytes: int = 0,
    text_tower_bytes: int | None = None,
    encoder_resident: bool = False,
    embeddings_cached: bool = False,
    ceiling: float = QWEN_RAM_CEILING,
    headroom: int = QWEN_ENCODE_HEADROOM,
    enhancer: bool = False,
    visual: bool = False,
) -> dict:
    """Project committed RAM after the incremental load. A zero-byte load is allowed.

    Exactly `ceiling` is allowed (`>` blocks), matching `assert_ram_ceiling`.
    """
    total_n = max(0, int(total or 0))
    ceiling_f = float(ceiling if ceiling is not None else QWEN_RAM_CEILING)
    load = qwen_load_extra(
        file_bytes=file_bytes,
        text_tower_bytes=text_tower_bytes,
        encoder_resident=encoder_resident,
        embeddings_cached=embeddings_cached,
        headroom=headroom,
    )
    extra = int(load["extraBytes"])
    used = committed_bytes(total_n, available)
    avail = total_n - used
    projected = used + extra
    ratio = (projected / total_n) if total_n else (1.0 if extra else 0.0)
    allow = extra == 0 or (total_n > 0 and ratio <= ceiling_f)
    pct_text = "100" if total_n <= 0 else f"{100 * projected / total_n:.0f}"
    message = ""
    if not allow:
        message = (
            f"Loading the Qwen encoder would push system RAM to {pct_text}% "
            f"(ceiling {100 * ceiling_f:.0f}%)."
        )
        if load["source"] == "text-tower" and text_tower_bytes:
            weights = (
                f" ({int(text_tower_bytes) / GiB:.1f} GB of weights plus {int(headroom) / GiB:.1f} GB of working space)."
            )
            free = f" {avail / GiB:.1f} GB is free."
            if enhancer and visual:
                message += (
                    f" The text tower, the LM head, and the vision tower need {extra / GiB:.1f} GB"
                    f"{weights} The MTP head stays on disk.{free}"
                )
            elif visual:
                message += (
                    f" The text tower and the vision tower need {extra / GiB:.1f} GB"
                    f"{weights} The MTP head and the LM head stay on disk.{free}"
                )
            elif enhancer:
                message += (
                    f" The text tower and the LM head need {extra / GiB:.1f} GB"
                    f"{weights} The vision tower and the MTP head stay on disk.{free}"
                )
            else:
                message += (
                    f" The text tower needs {extra / GiB:.1f} GB"
                    f"{weights} The vision tower, MTP head, and LM head stay on disk.{free}"
                )
        elif load["source"] == "file":
            message += (
                f" The encoder file is {max(0, int(file_bytes or 0)) / GiB:.1f} GB"
                f" plus {UNKNOWN_FILE_HEADROOM / GiB:.1f} GB of working space."
                f" {avail / GiB:.1f} GB is free."
            )
        message += " Unload MOSS-Image or close another app."
    return {
        "allow": allow,
        "block": not allow,
        "source": load["source"],
        "usedBytes": used,
        "availableBytes": avail,
        "extraBytes": extra,
        "projectedBytes": projected,
        "projectedRatio": ratio,
        "projectedPctText": pct_text,
        "ceiling": ceiling_f,
        "totalBytes": total_n,
        "message": message,
    }


def assert_qwen_load_fits(
    measure,
    *,
    file_bytes: int,
    text_tower_bytes: int | None,
    encoder_resident: bool = False,
    embeddings_cached: bool = False,
    collect=None,
    ceiling: float = QWEN_RAM_CEILING,
    headroom: int = QWEN_ENCODE_HEADROOM,
    enhancer: bool = False,
    visual: bool = False,
) -> dict:
    """Measure, and if a real load would cross the ceiling, gc once and measure again.

    `measure` returns `(total, available)`. `collect` runs only when the first
    projection blocks, so a cached prompt does not flush the allocator. Still
    over the ceiling raises RuntimeError with the decision message.
    """

    def decide():
        total, available = measure()
        return qwen_ram_decision(
            total=total,
            available=available,
            file_bytes=file_bytes,
            text_tower_bytes=text_tower_bytes,
            encoder_resident=encoder_resident,
            embeddings_cached=embeddings_cached,
            ceiling=ceiling,
            headroom=headroom,
            enhancer=enhancer,
            visual=visual,
        )

    decision = decide()
    decision["collected"] = False
    if decision["allow"]:
        return decision
    if collect is not None:
        collect()
        decision = decide()
        decision["collected"] = True
        if decision["allow"]:
            return decision
    raise RuntimeError(decision["message"])


def reference_identity(path) -> str:
    """Cache identity of a reference photo: path, mtime, and size.

    Empty when no photo is attached. A missing file still gets a distinct id so
    it cannot reuse a caption that was rewritten from a different photo.
    """
    if path is None:
        return ""
    text = str(path).strip()
    if not text:
        return ""
    try:
        st = os.stat(text)
    except OSError:
        return "missing:" + os.path.normcase(os.path.abspath(text))
    mtime = getattr(st, "st_mtime_ns", int(st.st_mtime * 1_000_000_000))
    return f"{os.path.normcase(os.path.abspath(text))}|{int(mtime)}|{int(st.st_size)}"


def resolve_sample_flags(enhancer, reference) -> tuple[bool, str]:
    """Prompt Rewriter is the only switch. A reference photo cannot turn it on.

    `enhancer` must be the boolean True. Anything else, including a still-attached
    photo, leaves the rewriter and the vision tower off and drops the photo from
    the embed-cache key.
    """
    if enhancer is not True:
        return False, ""
    if isinstance(reference, (list, tuple)):
        reference = reference[0] if reference else ""
    text = "" if reference is None else str(reference).strip()
    return True, text


def prompt_embed_key(encoder_path: str, prompt, negative, do_cfg: bool, max_length: int = 1024, enhancer: bool = False, reference: str = ""):
    """Identity of a cached encode. Seed is not part of it. Negative is ignored at CFG 1.

    `enhancer` is part of the key so a rewritten caption is not reused for the raw prompt.
    `reference` is the photo identity from `reference_identity`. Swapping or clearing
    the photo is a different key. The caller passes that string; this function does not stat.
    """
    path = os.path.normcase(os.path.abspath(encoder_path)) if encoder_path else ""
    text = "" if prompt is None else str(prompt)
    neg = str(negative or "") if do_cfg else ""
    ref = "" if reference is None else str(reference)
    return (path, text, neg, bool(do_cfg), int(max_length), bool(enhancer), ref)


def _cached_entry(pipe, key):
    """`(embeds, mask, caption or None)` for this key, or None."""
    if pipe is None:
        return None
    cache = getattr(pipe, "_moss_embed_cache", None)
    if isinstance(cache, dict):
        stored = cache.get(key)
        if not stored or len(stored) < 2 or stored[0] is None or stored[1] is None:
            return None
        return stored
    if getattr(pipe, "_moss_embed_key", None) != key:
        return None
    stored = getattr(pipe, "_moss_embeds", None)
    if not stored or len(stored) != 2 or stored[0] is None or stored[1] is None:
        return None
    text = getattr(pipe, "_moss_rewritten", None)
    caption = text if isinstance(text, str) and text else None
    return (stored[0], stored[1], caption)


def cached_prompt_embeds(pipe, key):
    """Return `(embeds, mask)` stored on the resident pipe, or None."""
    entry = _cached_entry(pipe, key)
    if entry is None:
        return None
    return entry[0], entry[1]


def _rewrite_caption(rewritten) -> str | None:
    if not isinstance(rewritten, str):
        return None
    text = rewritten.strip()
    return text or None


def store_prompt_embeds(pipe, key, embeds, mask, rewritten=None) -> None:
    """Remember this encode. A rewrite also indexes the caption itself.

    The resident pipe keeps one generation. Storing a new encode replaces it.
    When `rewritten` is a caption and `key` is enhancer=True, the same tensors
    are stored under three keys so the next click does not reload Qwen:

    1. `(original prompt, enhancer=True)` — this key, the request that rewrote.
    2. `(rewritten prompt, enhancer=False)` — Material now holds the caption and
       Prompt Rewriter is unchecked.
    3. `(rewritten prompt, enhancer=True)` — the box holds the caption and the
       checkbox is still on, so a second rewrite must not start.

    A reference photo is the last field of the key. The same tensors are also
    stored with an empty photo id, so clearing the photo and rerolling the
    caption — rewriter on or off — is still a hit. A different photo is not.

    An edited caption is a different key and misses. CFG and the negative stay
    in the key, so a schedule change still encodes.
    """
    if pipe is None or embeds is None or mask is None:
        return
    detach = getattr(embeds, "detach", None)
    if detach:
        embeds = detach()
    detach = getattr(mask, "detach", None)
    if detach:
        mask = detach()
    caption = _rewrite_caption(rewritten)
    cache = {key: (embeds, mask, caption)}
    if caption and isinstance(key, tuple) and len(key) >= 6 and key[5]:
        path, _text, neg, do_cfg, max_length = key[0], key[1], key[2], key[3], key[4]
        ref = key[6] if len(key) >= 7 and key[6] else ""
        photos = [ref] if not ref else [ref, ""]
        for photo in photos:
            cache[(path, caption, neg, do_cfg, max_length, False, photo)] = (embeds, mask, None)
            cache[(path, caption, neg, do_cfg, max_length, True, photo)] = (embeds, mask, caption)
    pipe._moss_embed_cache = cache
    pipe._moss_embed_key = key
    pipe._moss_embeds = (embeds, mask)
    pipe._moss_rewritten = caption


def cached_rewritten_prompt(pipe, key):
    """Caption stored with this embed key, or None when this key was not rewritten."""
    entry = _cached_entry(pipe, key)
    if entry is None or len(entry) < 3:
        return None
    text = entry[2]
    if not isinstance(text, str) or not text:
        return None
    return text


def classify_embed_lookup(pipe, key, *, enhancer: bool) -> dict:
    """What `sample_moss` does before it loads Qwen.

    A hit reports `cached-embeddings` and 0 extra bytes: no encoder reload and
    no rewrite. enhancer=True without a stored caption is a miss, so a raw
    encode is not treated as a rewrite. enhancer=False drops any stored caption.
    """
    cached = cached_prompt_embeds(pipe, key)
    caption = cached_rewritten_prompt(pipe, key) if cached is not None else None
    if enhancer and cached is not None and not caption:
        cached = None
        caption = None
    if cached is None:
        return {"hit": False, "embeds": None, "mask": None, "rewritten": None, "source": None, "extraBytes": None}
    if not enhancer:
        caption = None
    load = qwen_load_extra(file_bytes=0, text_tower_bytes=None, embeddings_cached=True)
    return {
        "hit": True,
        "embeds": cached[0],
        "mask": cached[1],
        "rewritten": caption,
        "source": load["source"],
        "extraBytes": int(load["extraBytes"]),
    }


def encoder_is_resident(pipe) -> bool:
    """True when this pipe already holds the Qwen tower, so a load would be a second copy."""
    if pipe is None:
        return False
    return getattr(pipe, "_qwen_encoder", None) is not None and getattr(pipe, "_qwen_tokenizer", None) is not None


def text_tower_bytes(path: str) -> int | None:
    """Private bytes `load_text_encoder` copies when the rewriter is off.

    None when the header cannot be read or it has no `model.language_model.*`
    tensors. The caller then charges the whole file. The weight bytes are not mapped.
    """
    return encoder_load_bytes(path, enhancer=False)


def lm_head_bytes(path: str) -> int | None:
    """Bytes in `lm_head.*`, or None when the header has no LM head."""
    groups = _safetensors_groups(path)
    if not groups:
        return None
    size = int(groups.get(LM_HEAD_PREFIX) or 0)
    return size if size > 0 else None


def visual_bytes(path: str) -> int | None:
    """Bytes in `model.visual.*`, or None when the header has no vision tower."""
    groups = _safetensors_groups(path)
    if not groups:
        return None
    size = int(groups.get(VISUAL_PREFIX) or 0)
    return size if size > 0 else None


def encoder_load_bytes(path: str, *, enhancer: bool = False, visual: bool = False) -> int | None:
    """Private bytes a Qwen load copies from one safetensors file.

    enhancer=False is `model.language_model.*` only. enhancer=True adds `lm_head.*`.
    visual=True adds `model.visual.*`, which is loaded only for a reference photo.
    None when the header cannot be read, the text tower is absent, the rewriter
    was requested and this file has no LM head, or a reference photo was requested
    and this file has no vision tower.
    """
    groups = _safetensors_groups(path)
    if not groups:
        return None
    text = int(groups.get(TEXT_TOWER_PREFIX) or 0)
    if text <= 0:
        return None
    total = text
    if enhancer:
        head = int(groups.get(LM_HEAD_PREFIX) or 0)
        if head <= 0:
            return None
        total += head
    if visual:
        vis = int(groups.get(VISUAL_PREFIX) or 0)
        if vis <= 0:
            return None
        total += vis
    return total


def qwen_bill_bytes(encoder_path: str, *, enhancer: bool = False, enhancer_path: str = "", visual: bool = False) -> int | None:
    """Bytes sample_moss passes as the text-tower charge.

    A separate enhancer file adds its `lm_head.*` (or the whole file when the header
    has weights but no `lm_head.*` names) on top of the language-model tower.
    visual=True adds the encoder file's `model.visual.*`.
    """
    if not enhancer and not visual:
        return encoder_load_bytes(encoder_path, enhancer=False, visual=False)
    if enhancer and enhancer_path:
        base = encoder_load_bytes(encoder_path, enhancer=False, visual=visual)
        head = lm_head_bytes(enhancer_path)
        if head is None:
            groups = _safetensors_groups(enhancer_path)
            if groups and sum(int(v) for v in groups.values()) > 0:
                try:
                    head = os.path.getsize(enhancer_path)
                except OSError:
                    head = 0
        if base is None or not head:
            return None
        return int(base) + int(head)
    return encoder_load_bytes(encoder_path, enhancer=enhancer, visual=visual)


def visual_unavailable_message(encoder_path: str) -> str:
    """Empty when a reference photo can use `model.visual`. Otherwise the rewriter did not run."""
    name = os.path.basename(encoder_path) if encoder_path else "the Qwen text encoder"
    if visual_bytes(encoder_path):
        return ""
    return (
        f"Prompt Rewriter reference image needs the Qwen vision tower, but model.visual weights are missing from {name}. "
        "The rewriter did not run."
    )


def enhancer_unavailable_message(encoder_path: str, *, separate_rel: str = "", separate_path: str = "") -> str:
    """Empty when Prompt Rewriter can run. Otherwise it says the rewriter did not run."""
    if separate_rel:
        name = separate_rel.replace("\\", "/").split("/")[-1] or separate_rel
        if not separate_path or not os.path.isfile(separate_path):
            return (
                f"Prompt Rewriter is on, but the enhancer weights are not on disk ({name}). "
                "The rewriter did not run."
            )
        groups = _safetensors_groups(separate_path)
        if not groups or sum(int(v) for v in groups.values()) <= 0:
            return (
                f"Prompt Rewriter is on, but {os.path.basename(separate_path)} has no readable enhancer weights. "
                "The rewriter did not run."
            )
        return ""
    name = os.path.basename(encoder_path) if encoder_path else "the Qwen text encoder"
    if lm_head_bytes(encoder_path):
        return ""
    return (
        f"Prompt Rewriter is on, but the Qwen lm_head weights are missing from {name}. "
        "The rewriter did not run. Turn Prompt Rewriter off, or restore qwen3.5_9b_w4a8_gptq.safetensors."
    )


def _safetensors_groups(path: str):
    if not path:
        return None
    try:
        st = os.stat(path)
    except OSError:
        return None
    key = (os.path.abspath(path), getattr(st, "st_mtime_ns", st.st_mtime), st.st_size)
    cached = _HEADER_CACHE.get(key)
    if cached is not None:
        return cached
    groups = _read_safetensors_groups(path)
    if groups is not None:
        _HEADER_CACHE[key] = groups
    return groups


def _read_safetensors_groups(path: str):
    try:
        with open(path, "rb") as handle:
            raw_len = handle.read(8)
            if len(raw_len) < 8:
                return None
            size = int.from_bytes(raw_len, "little")
            if size <= 0 or size > 32_000_000:
                return None
            header = json.loads(handle.read(size))
    except (OSError, json.JSONDecodeError, UnicodeError, ValueError):
        return None
    if not isinstance(header, dict):
        return None
    groups: dict[str, int] = {}
    for name, info in header.items():
        if name == "__metadata__" or not isinstance(info, dict):
            continue
        offsets = info.get("data_offsets")
        if not isinstance(offsets, (list, tuple)) or len(offsets) != 2:
            return None
        try:
            start, end = int(offsets[0]), int(offsets[1])
        except (TypeError, ValueError):
            return None
        if end < start:
            return None
        if name.startswith(TEXT_TOWER_PREFIX):
            bucket = TEXT_TOWER_PREFIX
        elif name.startswith(VISUAL_PREFIX):
            bucket = VISUAL_PREFIX
        elif name.startswith("mtp."):
            bucket = "mtp."
        elif name.startswith("lm_head."):
            bucket = "lm_head."
        else:
            bucket = "other"
        groups[bucket] = groups.get(bucket, 0) + (end - start)
    return groups


def read_system_ram() -> tuple[int, int]:
    """`(total, available)` for the preflight.

    Windows uses `GlobalMemoryStatusEx.ullAvailPhys`, the same counter as Node
    `os.freemem` behind the status bar, so standby is available on both. Other
    platforms use psutil's `available`, which already excludes reclaimable cache
    from the committed side (`MemAvailable` on Linux).
    """
    if sys.platform == "win32":
        got = _windows_phys()
        if got is not None:
            return got
    import psutil
    vm = psutil.virtual_memory()
    return int(vm.total), int(vm.available)


def _windows_phys():
    import ctypes
    from ctypes import wintypes

    class MEMORYSTATUSEX(ctypes.Structure):
        _fields_ = [
            ("dwLength", wintypes.DWORD),
            ("dwMemoryLoad", wintypes.DWORD),
            ("ullTotalPhys", ctypes.c_ulonglong),
            ("ullAvailPhys", ctypes.c_ulonglong),
            ("ullTotalPageFile", ctypes.c_ulonglong),
            ("ullAvailPageFile", ctypes.c_ulonglong),
            ("ullTotalVirtual", ctypes.c_ulonglong),
            ("ullAvailVirtual", ctypes.c_ulonglong),
            ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
        ]

    stat = MEMORYSTATUSEX()
    stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GlobalMemoryStatusEx.argtypes = [ctypes.POINTER(MEMORYSTATUSEX)]
    kernel.GlobalMemoryStatusEx.restype = wintypes.BOOL
    if not kernel.GlobalMemoryStatusEx(ctypes.byref(stat)):
        return None
    if stat.ullTotalPhys <= 0:
        return None
    return int(stat.ullTotalPhys), int(stat.ullAvailPhys)
