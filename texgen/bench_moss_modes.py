"""Headless MOSS-Image mode comparison. Does not launch Electron."""
import json
import os
import subprocess
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.environ.setdefault("HF_HUB_OFFLINE", "1")
_models = os.environ.get("TIMBERLINE_COMFY_MODELS", "").strip()
if _models:
    os.environ.setdefault("HF_HOME", os.path.join(_models, ".hf-home"))

OUT = os.path.join(os.path.dirname(HERE), ".backups", "moss_fast_bench")
os.makedirs(OUT, exist_ok=True)
SURFACE = "Seamless tileable close-up of Douglas-fir bark, deep furrowed corky ridges, grey-brown, flat even light, no leaves."
FOLIAGE = "A single western red cedar sprig, flat fan sprays of scale leaves, isolated, even light, no ground."


def nvidia_row():
    text = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=memory.used,memory.free,memory.total", "--format=csv,noheader,nounits"],
        text=True,
    ).strip().splitlines()[0]
    used, free, total = [int(float(part.strip())) for part in text.split(",")]
    return {"usedMiB": used, "freeMiB": free, "totalMiB": total}


def ram_row():
    import psutil
    vm = psutil.virtual_memory()
    return {"usedPct": round(100 * (1 - vm.available / vm.total), 1), "freeGB": round(vm.available / 2 ** 30, 2), "totalGB": round(vm.total / 2 ** 30, 2)}


class PeakWatch:
    def __init__(self):
        self.peak_used = 0
        self.peak_ram = 0.0
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        while not self._stop.is_set():
            try:
                row = nvidia_row()
                self.peak_used = max(self.peak_used, row["usedMiB"])
                self.peak_ram = max(self.peak_ram, ram_row()["usedPct"])
            except Exception:
                pass
            self._stop.wait(0.4)

    def __enter__(self):
        self.peak_used = 0
        self.peak_ram = 0.0
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, *exc):
        self._stop.set()
        self._thread.join(timeout=2)


def main():
    import texgen_service as svc
    print("BEFORE", json.dumps({"nvidia": nvidia_row(), "ram": ram_row()}), flush=True)
    if ram_row()["usedPct"] > 75:
        print("STOP ram already high", flush=True)
        return 1
    jobs = [
        ("512-block-20", dict(tile=True, mossSize=512, ditMode="block", mossSchedule="standard", name="s512_block20")),
        ("512-resident-20", dict(tile=True, mossSize=512, ditMode="resident", mossSchedule="standard", name="s512_resident20")),
        ("512-fast", dict(tile=True, mossSize=512, ditMode="auto", mossSchedule="fast", name="s512_fast")),
        ("768-resident-20", dict(tile=False, foliage=True, retries=0, ditMode="resident", mossSchedule="standard", name="f768_resident20")),
        ("768-fast", dict(tile=False, foliage=True, retries=0, ditMode="auto", mossSchedule="fast", name="f768_fast")),
        ("1024-auto-20", dict(tile=True, mossSize=1024, ditMode="auto", mossSchedule="standard", name="s1024_auto20")),
    ]
    results = []
    for label, extra in jobs:
        ram = ram_row()
        if ram["usedPct"] > 78:
            print("STOP", label, "ram", json.dumps(ram), flush=True)
            break
        args = dict(model="moss", prompt=FOLIAGE if extra.get("foliage") else SURFACE, seed=7, enhancer=False,
                    keepLoaded=True, outDir=OUT, outSize=1024, **extra)
        print("START", label, json.dumps({"nvidia": nvidia_row(), "ram": ram}), flush=True)
        with PeakWatch() as watch:
            res = svc.run("generate", args)
        moss = res.get("moss") or {}
        summary = {
            "label": label, "ok": res.get("ok"), "error": res.get("error"), "ms": res.get("ms"),
            "steps": res.get("steps"), "cfg": res.get("cfg"), "size": res.get("size"),
            "offload": res.get("offload"), "ditRequested": res.get("ditRequested"), "schedule": res.get("schedule"),
            "scheduleFallback": res.get("scheduleFallback"), "lora": res.get("lora"),
            "peakVramMB": res.get("peakVramMB"), "peakReservedMB": res.get("peakReservedMB"),
            "sampleS": moss.get("sampleS"), "encodeS": moss.get("encodeS"), "ditReason": moss.get("ditReason"),
            "oomFallback": moss.get("oomFallback"), "freeMB": moss.get("freeMB"),
            "surfaceChecks": res.get("surfaceChecks"), "nvidiaPeakMiB": watch.peak_used, "ramPeakPct": watch.peak_ram,
            "ramAfter": moss.get("ramAfterSample"), "nvidiaAfter": nvidia_row(), "ramNow": ram_row(),
        }
        results.append(summary)
        print("DONE", json.dumps(summary, default=str), flush=True)
        if not res.get("ok"):
            break
    unloaded = svc.run("modelUnload", {})
    after = {"nvidia": nvidia_row(), "ram": ram_row(), "loaded": unloaded.get("loaded"), "freedBytes": unloaded.get("freedBytes")}
    print("UNLOAD", json.dumps(after), flush=True)
    with open(os.path.join(OUT, "summary.json"), "w", encoding="utf-8") as handle:
        json.dump({"results": results, "unload": after}, handle, indent=2)
    return 0 if results and all(item.get("ok") for item in results) and after["loaded"] is False else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        import traceback
        traceback.print_exc()
        raise
