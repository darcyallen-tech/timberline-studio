"""Download only qwen3.5_9b_w4a8_gptq.safetensors into the models folder passed on the command line.

HF_HOME is set under that folder. The caller chooses the folder.
"""
import os
import shutil
import sys

root = sys.argv[1]
os.environ["HF_HOME"] = os.path.join(root, ".hf-home")
os.environ["HF_HUB_CACHE"] = os.path.join(root, ".hf-home", "hub")
os.environ["HUGGINGFACE_HUB_CACHE"] = os.environ["HF_HUB_CACHE"]
from huggingface_hub import hf_hub_download

staging = os.path.join(root, "_moss_dl")
path = hf_hub_download("Comfy-Org/MOSS-Image", "text_encoders/qwen3.5_9b_w4a8_gptq.safetensors", local_dir=staging)
dest_dir = os.path.join(root, "text_encoders")
os.makedirs(dest_dir, exist_ok=True)
dest = os.path.join(dest_dir, "qwen3.5_9b_w4a8_gptq.safetensors")
if os.path.abspath(path) != os.path.abspath(dest):
    if os.path.isfile(dest):
        os.remove(dest)
    shutil.move(path, dest)
print(dest)
