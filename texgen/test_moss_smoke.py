"""Headless MOSS-Image smoke test at 512 and 1024. Does not launch Electron. Weights stay on D:."""
import json
import os
import subprocess
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.environ.setdefault("HF_HUB_OFFLINE", "1")

OUT = os.path.join(os.path.dirname(HERE), ".backups", "moss_smoke")
os.makedirs(OUT, exist_ok=True)


def nvidia_row():
    text = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=memory.used,memory.free,memory.total", "--format=csv,noheader,nounits"],
        text=True,
    ).strip()
    used, free, total = [int(float(part.strip())) for part in text.split(",")]
    return {"usedMiB": used, "freeMiB": free, "totalMiB": total}


def ram_row():
    import psutil
    vm = psutil.virtual_memory()
    return {"usedPct": round(100 * (1 - vm.available / vm.total), 1), "freeGB": round(vm.available / 2 ** 30, 2)}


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
        self._thread.start()
        return self

    def __exit__(self, *exc):
        self._stop.set()
        self._thread.join(timeout=2)


def main():
    import texgen_service as svc
    print("BEFORE", json.dumps({"nvidia": nvidia_row(), "ram": ram_row()}), flush=True)
    base = {
        "model": "moss",
        "prompt": "Seamless tileable close-up of Douglas-fir bark, deep furrowed corky ridges, grey-brown, flat even light, no leaves.",
        "tile": True, "seed": 1, "mossSteps": 8, "mossGuidance": 3.0,
        "enhancer": False, "keepLoaded": True, "outDir": OUT,
    }
    results = {}
    with PeakWatch() as watch:
        for size, name in ((512, "moss512"), (1024, "moss1024")):
            args = dict(base, size=size, outSize=size, name=name)
            res = svc.run("generate", args)
            summary = {k: res.get(k) for k in (
                "ok", "error", "ms", "steps", "size", "peakVramMB", "peakReservedMB", "offload", "enhancer", "madeTileable", "surfaceChecks")}
            print(f"GENERATE{size}", json.dumps(summary, default=str), flush=True)
            if res.get("moss"):
                print(f"STAGES{size}", json.dumps(res["moss"], default=str)[:2000], flush=True)
            print(f"RESIDENT{size}", json.dumps({"nvidia": nvidia_row(), "ram": ram_row()}), flush=True)
            results[size] = res
            if not res.get("ok"):
                print("STOP", res.get("error"), flush=True)
                svc.run("modelUnload", {})
                print("AFTER UNLOAD", json.dumps({"nvidia": nvidia_row(), "ram": ram_row()}), flush=True)
                return 1
        print("PEAK WATCH", json.dumps({"nvidiaUsedMiB": watch.peak_used, "ramPct": watch.peak_ram}), flush=True)
    unloaded = svc.run("modelUnload", {})
    print("UNLOAD", json.dumps({k: unloaded.get(k) for k in ("ok", "loaded", "modelId", "freedBytes")}, default=str), flush=True)
    print("AFTER UNLOAD", json.dumps({"nvidia": nvidia_row(), "ram": ram_row()}), flush=True)
    return 0 if all(results[s].get("ok") for s in results) else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        import traceback
        traceback.print_exc()
        raise
