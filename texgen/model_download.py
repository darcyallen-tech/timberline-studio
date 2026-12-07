"""Download one registry model (texgen/models.json) from Hugging Face. Resumable: snapshot_download keeps partial files
in <path>/.cache/huggingface and continues them on the next run. Only the registry 'allow' patterns are fetched
(diffusers files only for Klein). Progress JSON: models/.download_<id>.json  {state, bytes, total, pct, error}.
Started by texgen_service.py (cmd modelDownload) as a child process with HF_HUB_OFFLINE=0.

  python model_download.py <id>"""
import json, os, sys, threading, time
HERE = os.path.dirname(os.path.abspath(__file__))
os.environ['HF_HUB_OFFLINE'] = '0'
os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')


def dir_bytes(p):
    n = 0
    for root, _, files in os.walk(p):
        for f in files:
            try:
                n += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return n


def main(mid):
    reg = json.load(open(os.path.join(HERE, 'models.json'), encoding='utf-8'))
    m = next((x for x in reg['models'] if x['id'] == mid), None)
    prog = os.path.join(HERE, 'models', f'.download_{mid}.json')
    os.makedirs(os.path.dirname(prog), exist_ok=True)
    state = {'id': mid, 'state': 'starting', 'bytes': 0, 'total': 0, 'pct': 0, 'error': None, 'pid': os.getpid(), 'started': time.time()}

    def write():
        tmp = prog + '.tmp'
        with open(tmp, 'w') as f:
            json.dump(state, f)
        os.replace(tmp, prog)
    if not m or (m.get('source') or {}).get('type') != 'hf':
        state.update(state='error', error=f'{mid}: not in the registry or no Hugging Face source'); write(); return 2
    dest = os.path.normpath(os.path.join(HERE, m['path']))
    if not dest.startswith(os.path.join(HERE, 'models')):
        state.update(state='error', error='install path must be inside texgen/models'); write(); return 2
    state['total'] = int(float(m.get('sizeGB', 0)) * 1e9)
    state['state'] = 'downloading'; write()
    done = threading.Event()

    def poll():
        while not done.wait(1.0):
            state['bytes'] = dir_bytes(dest)
            state['pct'] = round(min(99.9, 100 * state['bytes'] / state['total']), 1) if state['total'] else 0
            write()
    threading.Thread(target=poll, daemon=True).start()
    try:
        from huggingface_hub import snapshot_download
        snapshot_download(m['source']['repo'], local_dir=dest, allow_patterns=m['source'].get('allow'), max_workers=4)
        done.set()
        state.update(state='done', bytes=dir_bytes(dest), pct=100.0)
    except Exception as e:  # noqa  (network error, cancelled: run again to resume)
        done.set()
        state.update(state='error', error=f'{type(e).__name__}: {e}', bytes=dir_bytes(dest))
    write()
    return 0 if state['state'] == 'done' else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1]))
