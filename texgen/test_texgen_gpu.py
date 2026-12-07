"""GPU test: cobble generation passes the seam check, a seamed image is flagged, Make tileable (inpaint) re-check,
derive maps, peak VRAM (torch + nvidia-smi sampling). Writes work/test/*.png|.rgba for scripts/test-texgen.cjs.
.venv\\Scripts\\python.exe test_texgen_gpu.py"""
import os, sys, json, subprocess, threading, time
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import texgen_service as T
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'work', 'test')
fails, res = 0, {}
def ok(c, m):
    global fails
    print(('PASS ' if c else 'FAIL ') + m, flush=True); fails += 0 if c else 1
smi_peak, stop = [0], [False]
base = int(subprocess.run(['nvidia-smi', '--query-gpu=memory.used', '--format=csv,noheader,nounits'], capture_output=True, text=True).stdout.split()[0])
def sample():
    while not stop[0]:
        try:
            v = int(subprocess.run(['nvidia-smi', '--query-gpu=memory.used', '--format=csv,noheader,nounits'], capture_output=True, text=True).stdout.split()[0])
            smi_peak[0] = max(smi_peak[0], v)
        except Exception:
            pass
        time.sleep(0.25)
th = threading.Thread(target=sample, daemon=True); th.start()
print('ping', json.dumps(T.cmd_ping({})))
peaks = []
g = T.cmd_generate({'outDir': OUT, 'name': 'cobble', 'seed': 7, 'prompt': 'seamless cobblestone street texture, top down, rounded granite cobbles, photographic, even overcast lighting', 'outSize': 1024})
peaks.append(g.get('peakReservedMB', 0))
ok(g['ok'] and g['seam']['ok'], f"cobble seed 7 ({g['ms']} ms, lcm={g['lcm']}, {g['steps']} steps) seam check: ratio {g['seam']['ratio']} {g['seam']['detail']}")
g2 = T.cmd_generate({'outDir': OUT, 'name': 'cobble_warm', 'seed': 7, 'prompt': 'seamless cobblestone street texture, top down', 'outSize': 1024})
ok(g2['ms'] < g['ms'] * 2, f"warm generate {g2['ms']} ms")
rgb = T.load_rgba(g['albedo']['png'])[..., :3]
seamed = np.roll(rgb, 300, 1).astype(np.float32)
seamed = seamed[:, ::-1] * 0 + seamed  # keep
cut = rgb.copy(); cut[:, :512] = np.roll(rgb, 512, 0)[:, :512]  # left half from a different place -> wrap seam at x=0 and a seam at 512
seamed_img = np.clip(np.roll(cut, 256, 1).astype(np.float32) + np.linspace(0, 30, 1024)[None, :, None], 0, 255).astype(np.uint8)
sp = T.save(seamed_img, OUT, 'seamed')
s = T.seam_score(seamed_img)
ok(not s['ok'], f"deliberately seamed image flagged: ratio {s['ratio']} {s['detail']}")
t = T.cmd_tileable({'path': sp['png'], 'outDir': OUT, 'name': 'seamed_fixed', 'mode': 'inpaint', 'seed': 3})
peaks.append(t.get('peakReservedMB', 0))
ok(t['seam']['ok'], f"Make tileable (inpaint) fixes it: ratio {t['before']['ratio']} -> {t['seam']['ratio']} dE {t['seam']['detail']}")
d = T.cmd_derive({'path': g['albedo']['png'], 'outDir': OUT})
ok(d['seamNormal']['ok'], f"derived normal tiles: ratio {d['seamNormal']['ratio']}")
stop[0] = True; th.join()
res = {'torchPeakAllocatedMB': max(g.get('peakVramMB', 0), t.get('peakVramMB', 0)), 'torchPeakReservedMB': max(peaks), 'nvidiaSmiPeakMB': smi_peak[0], 'nvidiaSmiBaselineMB': base,
       'processDeltaMB': smi_peak[0] - base}
ok(res['torchPeakReservedMB'] < 6144 and res['processDeltaMB'] < 6144, f"peak VRAM under 6 GB: {res}")
json.dump({'vram': res, 'cobble': g, 'seamed': s, 'tileable': t, 'derive': d}, open(os.path.join(OUT, 'gpu_results.json'), 'w'), indent=1, default=str)
print('\n' + ('ALL PASS' if not fails else f'{fails} FAILED')); sys.exit(1 if fails else 0)
