"""CPU checks for the MOSS registry and weight paths. Does not load the DiT or the text encoder."""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from moss.paths import moss_installed, resolve_moss_weights
from moss.loader import regular_hadamard, unpack_int4
import torch
import texgen_service as svc


def main():
    reg = svc.load_registry()
    moss = next(m for m in reg["models"] if m["id"] == "moss")
    assert moss["runner"] == "moss"
    assert moss["licence"] == "Apache-2.0"
    assert moss["defaults"]["enhancer"] is False
    assert "moss" not in reg["useCases"]["surface"]["suggested"]
    assert reg["useCases"]["surface"]["suggested"] == "sd15"
    assert reg["useCases"]["foliage"]["suggested"] == "flux2-klein-4b"
    assert moss["removable"] is False
    assert "moss" in svc.RUNNERS
    paths = resolve_moss_weights(moss)
    assert moss_installed(moss), paths
    assert paths["transformer"].lower().endswith("moss_image_sft_int8_convrot.safetensors")
    assert paths["vae"].lower().endswith("flux2-vae_small.safetensors")
    assert paths["textEncoder"].lower().endswith("qwen3.5_9b_w4a8_gptq.safetensors")
    assert os.path.isfile(os.path.join(paths["tokenizer"], "tokenizer.json"))
    assert os.path.isfile(paths["transformer"])
    h = regular_hadamard(256, "cpu")
    eye = h @ h.T
    err = (eye - torch.eye(256)).abs().max().item()
    assert err < 1e-4, err
    packed = torch.tensor([[0x21, 0x43]], dtype=torch.int8)
    codes = unpack_int4(packed)
    assert codes.tolist() == [[1, 2, 3, 4]], codes.tolist()
    entry = svc.model_entry("moss")
    assert svc.model_installed(entry)
    from moss.modes import (
        DMD_GUIDANCE, DMD_STEPS, MOSS_LOAD_RAM_BYTES, MOSS_RAM_CEILING, MOSS_RAM_FREE_MIN_GB,
        MOSS_RAM_FREE_OK_GB, MOSS_RAM_TOTAL_MIN_GB, MOSS_RAM_TOTAL_OK_GB, resolve_dit_mode,
        resolve_schedule, moss_ram_status,
    )
    from moss.lora import attach_lora_linear, classify_lora_key, clear_dmd_lora
    from moss.paths import resolve_moss_lora
    mem = moss["memory"]
    assert mem["loadRamGB"] == 22 and mem["ramTotalMinGB"] == MOSS_RAM_TOTAL_MIN_GB
    assert mem["ramTotalGB"] == MOSS_RAM_TOTAL_OK_GB and mem["ramFreeMinGB"] == MOSS_RAM_FREE_MIN_GB
    assert mem["ramFreeGB"] == MOSS_RAM_FREE_OK_GB and mem["ceilingPct"] == int(MOSS_RAM_CEILING * 100)
    assert moss["defaults"]["ditMode"] == "auto" and moss["defaults"]["schedule"] == "standard"
    assert moss["lora"]["licence"] == "Apache-2.0" and moss["lora"]["steps"] == DMD_STEPS
    assert moss["lora"]["guidance"] == DMD_GUIDANCE
    assert moss["lora"]["repo"] == "lodestones/MOSS-Image-SFT-8-steps-dmd"
    gpu = (13000, 16303)
    assert resolve_dit_mode("auto", 512, 512, *gpu)["mode"] == "resident"
    assert resolve_dit_mode("auto", 768, 512, *gpu)["mode"] == "resident"
    assert resolve_dit_mode("auto", 1024, 1024, 16000, 16303)["mode"] == "block"
    assert resolve_dit_mode("auto", 512, 512, 13000, 12288)["mode"] == "block"
    assert resolve_dit_mode("auto", 512, 512, 8000, 16303)["mode"] == "block"
    assert resolve_dit_mode("resident", 1024, 1024, 20000, 24576)["mode"] == "block"
    assert resolve_dit_mode("resident", 512, 512, 11000, 16303)["mode"] == "block"
    assert resolve_dit_mode("block", 512, 512, *gpu)["mode"] == "block"
    assert resolve_dit_mode("low-vram", 512, 512, *gpu)["mode"] == "block"
    assert resolve_dit_mode("auto", 512, 512, 13000, 16303, lora=True)["mode"] == "block"
    assert resolve_dit_mode("auto", 512, 512, 14000, 16303, lora=True)["mode"] == "resident"
    missing = resolve_schedule("fast", False)
    assert missing["schedule"] == "standard" and missing["steps"] == 20 and missing["fallback"]
    fast = resolve_schedule("fast", True)
    assert fast["steps"] == DMD_STEPS and fast["guidance"] == DMD_GUIDANCE and fast["lora"] and not fast["fallback"]
    standard = resolve_schedule("standard", True, 20, 3)
    assert standard["lora"] is False and standard["steps"] == 20
    GiB = 1 << 30
    assert moss_ram_status(16 * GiB, 8 * GiB)["level"] == "block"
    assert moss_ram_status(24 * GiB, 2 * GiB)["level"] == "block"
    tight = moss_ram_status(32 * GiB, 30 * GiB)
    assert tight["level"] == "warn" and tight["ok"]
    crowded = moss_ram_status(32 * GiB, 20 * GiB)
    assert crowded["block"] and crowded["projectedPct"] > 80
    roomy = moss_ram_status(64 * GiB, 40 * GiB)
    assert roomy["level"] == "ok" and roomy["loadGB"] == MOSS_LOAD_RAM_BYTES / GiB
    low_free = moss_ram_status(64 * GiB, 22 * GiB)
    assert low_free["level"] == "block" and low_free["projectedPct"] > 80
    loaded = moss_ram_status(64 * GiB, 20 * GiB, loaded=True)
    assert loaded["level"] == "ok"
    loaded_high = moss_ram_status(64 * GiB, 10 * GiB, loaded=True)
    assert loaded_high["level"] == "block"
    assert classify_lora_key("diffusion_model.layers.3.proj.q.lora_down.weight") == {"layer": 3, "proj": "q", "kind": "down"}
    assert classify_lora_key("diffusion_model.layers.0.proj.ffn_up_gate.alpha")["proj"] == "ffn_up_gate"
    assert classify_lora_key("time_embedding.0.weight") is None
    linear = torch.nn.Linear(2, 2, bias=False)
    torch.nn.init.zeros_(linear.weight)
    attach_lora_linear(linear, torch.tensor([[1.0, 0.0]]), torch.tensor([[0.0], [2.0]]), alpha=1.0, strength=1.0)
    got = linear(torch.tensor([[1.0, 0.0]])).tolist()
    assert got == [[0.0, 2.0]], got
    assert clear_dmd_lora(linear) == 1
    assert linear(torch.tensor([[1.0, 0.0]])).abs().sum().item() == 0
    lora = resolve_moss_lora(moss)
    if lora:
        assert lora.lower().endswith("moss_image_sft_8step_dmd.safetensors")
        from moss.download_lora import header_ok
        assert header_ok(lora) >= 200
    stop = svc._fit_stop({"model": "moss", "prompt": "bark"}, "Generate")
    assert stop == "", stop
    print("PASS moss wiring", os.path.basename(paths["textEncoder"]), "hadamard", round(err, 6), "lora", bool(lora))


if __name__ == "__main__":
    main()
