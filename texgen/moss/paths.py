"""Resolve MOSS-Image weights without importing torch.

The folder comes from TIMBERLINE_MOSS_ROOT, TIMBERLINE_COMFY_MODELS, the
registry roots, or a ComfyUI/models directory that already exists. Nothing
is downloaded until the user starts a download.
"""
import os
import string


def autodetect_roots():
    """Existing ComfyUI model folders. Missing drives are skipped."""
    found = []
    home = os.path.expanduser("~")
    for candidate in (
        os.path.join(home, "ComfyUI", "models"),
        os.path.join(home, "Documents", "ComfyUI", "models"),
    ):
        if os.path.isdir(candidate):
            found.append(os.path.normpath(candidate))
    if os.name == "nt":
        for letter in string.ascii_uppercase:
            candidate = f"{letter}:\\ComfyUI\\models"
            if os.path.isdir(candidate):
                found.append(os.path.normpath(candidate))
    return found


def resolve_moss_weights(entry):
    """Return absolute paths for the DiT, VAE, W4A8 encoder and tokenizer. Missing files are empty strings."""
    spec = (entry or {}).get("weights") or {}
    roots = []
    for env_name in (spec.get("rootEnv") or "TIMBERLINE_MOSS_ROOT", "TIMBERLINE_COMFY_MODELS"):
        env = os.environ.get(env_name, "").strip()
        if env:
            roots.append(env)
    roots.extend(spec.get("roots") or [])
    roots.extend(autodetect_roots())
    seen = []
    for root in roots:
        root = os.path.normpath(root)
        if root not in seen:
            seen.append(root)

    def find_file(rel):
        rel = (rel or "").replace("/", os.sep)
        if not rel:
            return ""
        if os.path.isabs(rel) and os.path.isfile(rel):
            return os.path.normpath(rel)
        for root in seen:
            path = os.path.normpath(os.path.join(root, rel))
            if os.path.isfile(path):
                return path
        return ""

    def find_dir(rel):
        rel = (rel or "").replace("/", os.sep)
        if not rel:
            return ""
        for root in seen:
            path = os.path.normpath(os.path.join(root, rel))
            if os.path.isfile(os.path.join(path, "tokenizer.json")) and os.path.isfile(os.path.join(path, "config.json")):
                return path
        return ""

    transformer = find_file(spec.get("transformer", ""))
    enhancer_rel = (spec.get("enhancer") or "").replace("\\", "/")
    return {
        "roots": seen,
        "root": os.path.dirname(os.path.dirname(transformer)) if transformer else (seen[0] if seen else ""),
        "transformer": transformer,
        "vae": find_file(spec.get("vae", "")),
        "textEncoder": find_file(spec.get("textEncoder", "")),
        "tokenizer": find_dir(spec.get("tokenizerDir", "")),
        "upsampler": find_file(spec.get("upsampler", "")),
        "enhancer": find_file(enhancer_rel) if enhancer_rel else "",
        "enhancerRel": enhancer_rel,
    }


def resolve_moss_lora(entry):
    """Absolute path of the 8-step DMD LoRA, or '' when it has not been downloaded."""
    spec = (entry or {}).get("lora") or {}
    paths = resolve_moss_weights(entry)
    rel = (spec.get("dest") or os.path.join("loras", "moss_image_sft_8step_dmd.safetensors")).replace("/", os.sep)
    env = os.environ.get("TIMBERLINE_MOSS_LORA", "").strip()
    candidates = []
    if env:
        candidates.append(env)
    for root in paths["roots"]:
        candidates.append(os.path.join(root, rel))
    for path in candidates:
        path = os.path.normpath(path)
        if os.path.isfile(path) and os.path.getsize(path) > (1 << 30):
            return path
    return ""


def moss_installed(entry):
    paths = resolve_moss_weights(entry)
    return bool(paths["transformer"] and paths["vae"] and paths["textEncoder"])


def moss_bytes(entry):
    paths = resolve_moss_weights(entry)
    total = 0
    for key in ("transformer", "vae", "textEncoder"):
        if paths[key] and os.path.isfile(paths[key]):
            total += os.path.getsize(paths[key])
    return total
