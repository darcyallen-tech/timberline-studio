"""Download the MOSS-Image SFT 8-step DMD LoRA onto the ComfyUI disk.

HF_HOME is forced onto that disk before huggingface_hub is imported. Weights are not written to C:.
"""
import hashlib
import os
import shutil
import sys

REPO = "lodestones/MOSS-Image-SFT-8-steps-dmd"
REMOTE = "lora.safetensors"
DEST_NAME = "moss_image_sft_8step_dmd.safetensors"


def assert_not_c(path):
    drive = os.path.splitdrive(os.path.abspath(path))[0].upper()
    if drive in ("C:", "C"):
        raise SystemExit("refusing to write model weights on C:")


def header_ok(path):
    """Count matching projection keys from the safetensors header. Does not load the weights."""
    import json
    with open(path, "rb") as handle:
        size = int.from_bytes(handle.read(8), "little")
        if size <= 0 or size > 8_000_000:
            return 0
        header = json.loads(handle.read(size))
    matched = 0
    for key in header:
        if key == "__metadata__":
            continue
        if key.endswith(".lora_down.weight") and ".layers." in key and ".proj." in key:
            matched += 1
    return matched


def main():
    root = sys.argv[1]
    json_path = sys.argv[2] if len(sys.argv) > 2 else ""
    assert_not_c(root)
    home = os.path.join(root, ".hf-home")
    os.environ["HF_HOME"] = home
    os.environ["HF_HUB_CACHE"] = os.path.join(home, "hub")
    os.environ["HUGGINGFACE_HUB_CACHE"] = os.environ["HF_HUB_CACHE"]
    os.environ["TRANSFORMERS_CACHE"] = os.path.join(home, "transformers")
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    dest_dir = os.path.join(root, "loras")
    dest = os.path.join(dest_dir, DEST_NAME)
    assert_not_c(dest)
    os.makedirs(dest_dir, exist_ok=True)
    if os.path.isfile(dest) and header_ok(dest) >= 200:
        print(dest)
        return
    if json_path:
        _write(json_path, {"state": "downloading", "bytes": 0, "total": 1288490188, "pct": 0, "error": None})
    from huggingface_hub import hf_hub_download
    staging = os.path.join(root, "_moss_dl")
    assert_not_c(staging)
    path = hf_hub_download(REPO, REMOTE, local_dir=staging)
    if os.path.abspath(path) != os.path.abspath(dest):
        if os.path.isfile(dest):
            os.remove(dest)
        shutil.move(path, dest)
    matched = header_ok(dest)
    if matched < 200:
        os.remove(dest)
        raise SystemExit("downloaded LoRA matched %d projections; refusing to keep it" % matched)
    digest = hashlib.sha256()
    with open(dest, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    print(dest)
    print("sha256", digest.hexdigest())
    print("projections", matched)
    if json_path:
        _write(json_path, {"state": "done", "bytes": os.path.getsize(dest), "total": os.path.getsize(dest), "pct": 100, "error": None})


def _write(path, payload):
    import json
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(payload, handle)
    os.replace(tmp, path)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        if len(sys.argv) > 2 and sys.argv[2]:
            _write(sys.argv[2], {"state": "error", "bytes": 0, "total": 0, "pct": 0, "error": str(exc)})
        raise
