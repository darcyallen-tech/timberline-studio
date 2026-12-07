"""Pre-attempt recycle check in texgen_service._cmd_generate with generation stubbed out (no model, no torch work)."""
import os, sys, types
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'texgen'))
os.environ['TEXGEN_LOG'] = os.path.join(os.environ.get('TEMP', '/tmp'), 'texgen_test_precheck.log')
import texgen_service as ts
DEFAULT_CEIL = ts.RAM_CEIL
G = 2 ** 30
fails = 0
def ok(c, m):
    global fails
    print(('PASS ' if c else 'FAIL ') + m)
    fails += 0 if c else 1
state = {}
def setup(leak, spike, avail, good=None, load=0, rss=17 * G, total=int(63.5 * G), settle=0):
    state.update(rss=rss, leak=leak, spike=spike, avail=avail, ran=[], subs=[], peakseen=0, load=load, total=total, settle=settle)
    ts._PROC_PEAK_RSS = 0; ts._klein = None; ts._job = None; ts._LOAD_SETTLE = False
    ts.ATTEMPT_GROW = int(1.5 * G)
    ts._rss = lambda: state['rss']
    ts._free_cuda = lambda: None
    ts._trim_ws = lambda: 0
    ts._private_bytes = lambda: state['rss']
    ts._fit_stop = lambda a, w='': ''
    ts._POST_LOAD_RSS = 17 * G
    def gen(b):
        state['ran'].append(b['seed']); state['subs'].append(b.get('sub'))
        if state['load']:  # first call loads the model (what get_klein does); under offload RSS is still climbing when it returns
            st = state['settle']
            state['rss'] += state['load'] - st; state['avail'] -= state['load']; state['load'] = 0
            ts._LOADED_RSS = state['rss']; ts._ATTEMPT_PEAK = state['rss']; ts._LOAD_SETTLE = True
            state['rss'] += st; ts._note_peak()  # paging transient before step 1
            ts._step_cb(None, 0, None, {})  # first step: the attempt's peak starts here
        r0 = state['rss']; state['rss'] = r0 + state['spike']; ts._note_peak(); state['rss'] = r0 + state['leak']; state['avail'] -= state['leak']
        return {'ok': True, 'seed': b['seed']}
    ts._generate_once = gen
    okf = (lambda sd: sd in good) if isinstance(good, set) else (lambda sd: sd == good)
    ts._card_check = lambda a, cur: {'ok': okf(cur['seed']), 'fail': [] if okf(cur['seed']) else ['tips']}
    import psutil
    psutil.virtual_memory = lambda: types.SimpleNamespace(available=state['avail'], total=state['total'])
base = {'foliage': True, 'tile': False, 'seed': 100, 'retries': 6, 'allowContinue': True}
setup(leak=int(1.5 * G), spike=int(2 * G), avail=40 * G)
r = ts._cmd_generate(dict(base))
ok(state['ran'] == [100] and r.get('continueRetries', {}).get('nextSeed') == 101, 'leak 1.5 GB: recycles before attempt 1 (attempt not run in the leaky process)')
ok(r['continueRetries']['expectLeak'] >= int(1.5 * G) and r['continueRetries']['expectPeak'] >= 2 * G, 'measured leak and peak are carried to the next process')
ok(r['seedTries'][0]['peakGB'] == 2.0 and r['seedTries'][0]['leakGB'] == 1.5, 'per-attempt peak and leak are recorded')
setup(leak=int(0.1 * G), spike=int(0.2 * G), avail=40 * G)
ts.ATTEMPT_GROW = int(0.2 * G)
ts.PEAK_SAFETY = 1.0
r = ts._cmd_generate(dict(base))
ts.PEAK_SAFETY = 1.25
ok(len(state['ran']) == 7 and 'continueRetries' not in r and r['seedTries'][-1]['seed'] == 106, 'small leak: all 7 attempts in one process, seeds 100..106')
setup(leak=int(0.1 * G), spike=int(3 * G), avail=int(5 * G))
ts.RAM_CEIL = 0  # margin check on its own (the 60% ceiling is tested below)
r = ts._cmd_generate(dict(base))
ts.RAM_CEIL = 0.6
ok(state['ran'] == [100] and r.get('ramStop') == ts.RETRY_STOP and 'continueRetries' not in r, 'spike 3 GB with 5 GB free, no leak to give back: retry refused (won\'t fit with the 2.5 GB margin), Kara\'s wording')
setup(leak=int(1.5 * G), spike=int(2 * G), avail=40 * G)
r = ts._cmd_generate(dict(base, seed=101, seed0=100, priorTries=[{'n': 0, 'seed': 100, 'ok': False, 'fail': ['tips']}], expectLeak=int(1.5 * G)))
ok(state['ran'] == [101] and r['continueRetries']['nextSeed'] == 102 and [t['n'] for t in r['seedTries']] == [0, 1], 'fresh process runs its first attempt, then rechecks; numbering continues')
setup(leak=int(1.5 * G), spike=int(2 * G), avail=40 * G, good=100)
r = ts._cmd_generate(dict(base))
ok(state['ran'] == [100] and 'continueRetries' not in r, 'a passing card ends the chain without a recycle')
# ---- 16:55 QA: the first attempt's model load is not a leak; baseline is set after the load
setup(leak=int(0.02 * G), spike=int(1.84 * G), avail=50 * G, load=int(16.26 * G), rss=int(0.51 * G))
ts._POST_LOAD_RSS = None
r = ts._cmd_generate(dict(base))
t0 = r['seedTries'][0]
ok(t0['loadGB'] == 16.28 and t0['leakGB'] == 0.0 and t0['peakGB'] == 1.82, 'attempt 0: load 16.28 GB recorded as load (baseline = settled RSS after the attempt), leak 0, peak 1.82 GB')
ok(len(state['ran']) == 7 and 'continueRetries' not in r, 'no false "16.25 GB over baseline" recycle: all retries run in one process')
# ---- in-attempt swing vs the 60% system ceiling (Blender ~18.7 GB + Python 16.85 GB on 63.5 GB)
setup(leak=int(0.02 * G), spike=int(1.84 * G), avail=int(63.5 * G - 37.5 * G), rss=int(16.85 * G))
r = ts._cmd_generate(dict(base))
ok(state['ran'] == [100] and r.get('ramStop') == ts.RETRY_STOP and 'continueRetries' not in r, 'ceiling override 60%: used 37.5 GB + measured peak x1.25 > 60%: retry refused before it runs (a recycle would not fix it)')
setup(leak=int(0.02 * G), spike=int(1.84 * G), avail=int(63.5 * G - 37.5 * G), rss=int(19.85 * G))
ts._POST_LOAD_RSS = int(16.85 * G)
r = ts._cmd_generate(dict(base))
ok(state['ran'] == [100] and 'continueRetries' in r and not r.get('ramStop'), '3 GB leak is what pushes it over: recycle instead of refusing')
setup(leak=int(0.02 * G), spike=int(1.84 * G), avail=int(63.5 * G - 30 * G), rss=int(16.85 * G))
ts._POST_LOAD_RSS = int(16.85 * G)
r = ts._cmd_generate(dict(base))
ok(len(state['ran']) == 7 and not r.get('ramStop'), 'plenty of headroom (47%): retries run normally')
ok(ts.PEAK_SAFETY == 1.25 and DEFAULT_CEIL == 0, 'defaults: peak x1.25, ceiling off (TEXGEN_RAM_CEIL_PCT=0; optional override)')
ts.RAM_CEIL = 0.6
src = open(ts.__file__, encoding='utf-8').read()
ok('time.sleep(0.2)' in src and 'def sampler' in src, 'peak sampler runs every 0.2 s while a job runs')
# ---- 17:19 QA
# 1) cold start: get_klein returns with RSS at 7.79 GB of 16.28; the old mark made it 8.47 GB 'leak' and a 74% projection
setup(leak=int(0.02 * G), spike=int(1.84 * G), avail=int(63.5 * G * 0.92), load=int(16.26 * G), rss=int(0.51 * G), settle=int(8.47 * G))
ts._POST_LOAD_RSS = None; ts.RAM_CEIL = 0.57
r = ts._cmd_generate(dict(base))
t0 = r['seedTries'][0]
ok(t0['leakGB'] == 0.0 and t0['loadGB'] == 16.28 and t0['peakGB'] == 1.82, 'cold start, RSS still paging after the load: leak 0, load 16.28 GB, peak 1.82 GB (not 8.47 / 7.79)')
ok(len(state['ran']) == 7 and not r.get('ramStop') and 'continueRetries' not in r, 'cold chain at ~34% used is not stopped before retry 1')
# 2) process-wide peak: an earlier generate peaked at 18.6 GB; RSS now 16.85, system 54% -> warm generate projects from 18.6
setup(leak=0, spike=int(0.1 * G), avail=int(63.5 * G * 0.46), rss=int(16.85 * G))
ts._PROC_PEAK_RSS = int(18.6 * G); ts._klein = object(); ts._POST_LOAD_RSS = int(16.85 * G)
r = ts._cmd_generate(dict(base))
ok(state['ran'][:1] == [100] and r.get('ramStop') == ts.RETRY_STOP, 'no hard cap on Generate: warm first attempt at 54% runs; only retry 1 is stopped by the ceiling')
setup(leak=0, spike=int(0.1 * G), avail=int(63.5 * G * 0.46), rss=int(16.85 * G))
ts._PROC_PEAK_RSS = int(18.6 * G); ts._klein = object(); ts._POST_LOAD_RSS = int(16.85 * G)
try:
    ts._cmd_generate(dict(base, seed=501, retries=3, collectAll=True, sub='v501')); refused = ''
except ts.Refusal as e:
    refused = str(e)
ok(state['ran'] == [] and refused == ts.TRY_MORE_STOP, 'Try 4 more seeds: highest peak this process (+1.75 GB x1.25) over 57%: first seed refused before it runs')
setup(leak=0, spike=int(0.1 * G), avail=int(63.5 * G * 0.46), rss=int(16.85 * G))
ts._PROC_PEAK_RSS = int(18.6 * G); ts._klein = object(); ts._POST_LOAD_RSS = int(16.85 * G); ts.RAM_CEIL = 0
r = ts._cmd_generate(dict(base, seed=501, retries=3, collectAll=True, sub='v501'))
ts.RAM_CEIL = 0.57
ok(state['ran'] == [501, 502, 503, 504], 'TEXGEN_RAM_CEIL_PCT=0 turns the ceiling off for Try 4 more seeds and retries')
src0 = open(ts.__file__, encoding='utf-8').read()
ok("warm_first = collect and n == n0" in src0 and "os.environ.get('TEXGEN_RAM_CEIL_PCT', '0')" in src0, 'first attempt of a Generate only has the won\'t-fit check; ceiling stays env-adjustable')
setup(leak=0, spike=int(0.1 * G), avail=int(63.5 * G * 0.6), rss=int(16.85 * G))
ts._PROC_PEAK_RSS = int(18.6 * G); ts._klein = object(); ts._POST_LOAD_RSS = int(16.85 * G)
r = ts._cmd_generate(dict(base))
ok(len(state['ran']) == 7 and ts._PROC_PEAK_RSS >= int(18.6 * G), 'with headroom (40%) it runs; the process peak is kept across chains')
setup(leak=0, spike=int(0.1 * G), avail=int(63.5 * G * 0.48), rss=int(16.85 * G))
ts._PROC_PEAK_RSS = int(19.6 * G); ts._klein = None; ts._POST_LOAD_RSS = int(16.85 * G)
r = ts._cmd_generate(dict(base, retries=2))
ok(state['ran'] == [100] and r.get('ramStop') == ts.RETRY_STOP, 'retry projection uses the process peak (19.6 GB) too, not only this chain')
# 3) Try 4 more seeds: one collectAll job, sequential seeds, every passing card kept in its own sub folder
setup(leak=0, spike=int(0.1 * G), avail=40 * G, good={502, 504})
r = ts._cmd_generate(dict(base, seed=501, retries=3, collectAll=True, sub='v501'))
ok(state['ran'] == [501, 502, 503, 504] and [p['seed'] for p in r['passed']] == [502, 504], 'Try 4 more seeds: seeds 501..504 in order, both passing cards returned')
ok(state['subs'] == ['v501', 'v502', 'v503', 'v504'] and not r.get('warning'), 'each seed has its own output folder; no failure warning when some passed')
setup(leak=int(1.5 * G), spike=int(0.2 * G), avail=40 * G, good={501})
r = ts._cmd_generate(dict(base, seed=501, retries=3, collectAll=True, sub='v501'))
c = r.get('continueRetries') or {}
ok(state['ran'] == [501] and c.get('nextSeed') == 502 and [p['seed'] for p in c.get('priorPassed', [])] == [501], 'Try 4 more seeds recycles like auto-retries and carries the passed cards')
setup(leak=0, spike=int(0.1 * G), avail=40 * G, good={503})
r = ts._cmd_generate(dict(base, seed=502, seed0=501, retries=3, collectAll=True, priorTries=[{'n': 0, 'seed': 501, 'ok': True, 'fail': []}], priorPassed=[{'seed': 501}]))
ok(state['ran'] == [502, 503, 504] and [p['seed'] for p in r['passed']] == [501, 503], 'continuation finishes the 4 seeds and merges passed cards')
cj = open(os.path.join(os.path.dirname(__file__), '..', 'electron', 'texgen.cjs'), encoding='utf-8').read()
ok('priorPassed: c.priorPassed' in cj, 'Electron continuation forwards priorPassed')
# ---- 17:45 QA: ceiling off by default; won't-fit + leak recycle; one projection; clean refusals
ts.RAM_CEIL = DEFAULT_CEIL
setup(leak=0, spike=int(0.1 * G), avail=int(63.5 * G * 0.42), rss=int(16.85 * G))  # 58% used, 26.7 GB free
ts._POST_LOAD_RSS = int(16.85 * G)
r = ts._cmd_generate(dict(base))
ok(len(state['ran']) == 7 and not r.get('ramStop'), 'ceiling off (default): at 58% used with 26.7 GB free, retries run (the 17:45 false stops)')
setup(leak=0, spike=int(0.1 * G), avail=int(3.5 * G), rss=int(16.85 * G))
ts._POST_LOAD_RSS = int(16.85 * G)
r = ts._cmd_generate(dict(base))
ok(state['ran'] == [100] and r.get('ramStop') == RS, 'won\'t fit (3.5 GB free - 1.88 GB growth < 2.5 GB margin): "Stopped retries. ..."') if (RS := ts.RETRY_STOP) else None
setup(leak=0, spike=int(0.1 * G), avail=int(3.5 * G), rss=int(16.85 * G))
ts._PROC_PEAK_RSS = int(16.9 * G); ts._klein = object(); ts._POST_LOAD_RSS = int(16.85 * G)
try:
    ts._cmd_generate(dict(base, seed=501, retries=3, collectAll=True, sub='v501')); refused = ''
except ts.Refusal as e:
    refused = str(e)
ok(state['ran'] == [] and refused == ts.TRY_MORE_STOP, 'same numbers for Try 4 more seeds: "Skipped the extra seeds. ..."')
setup(leak=int(1.2 * G), spike=int(0.2 * G), avail=40 * G)
r = ts._cmd_generate(dict(base))
ok(state['ran'] == [100] and 'over baseline' in r['continueRetries']['reason'], 'leak recycle at 1.0 GB still applies with the ceiling off')
ok(ts.RETRY_STOP == 'Stopped retries. Not enough free memory right now. Unload the model or close an app, then try again.' and ts.TRY_MORE_STOP == 'Skipped the extra seeds. Not enough free memory right now. Unload the model or close an app, then try again.', "Kara's refusal wording")
import io, contextlib
open(ts.LOG, 'w').close() if hasattr(ts, 'LOG') else None
ts.CMDS['__ref'] = lambda a: (_ for _ in ()).throw(ts.Refusal(ts.TRY_MORE_STOP))
rr = ts.run('__ref', {})
lg = open(ts.LOG, encoding='utf-8').read() if hasattr(ts, 'LOG') else ''
ok(rr == {'ok': False, 'error': ts.TRY_MORE_STOP, 'refused': True, 'ramStop': ts.TRY_MORE_STOP} and 'Traceback' not in lg and 'RuntimeError' not in rr['error'] and lg.count('refused __ref') == 1, 'expected refusal: plain message, no "RuntimeError:" prefix, no traceback, one log line')
src1 = open(ts.__file__, encoding='utf-8').read()
ok(src1.count('_project(') == 2 and 'def _project(' in src1, 'retries and Try 4 more seeds share one projection function')
ok('retry %d failed' not in src1 and "raise Refusal('%s (loading" in src1, 'model-load won\'t-fit is a clean refusal too')
pn = open(os.path.join(os.path.dirname(__file__), '..', 'src', 'components', 'TextureGenPanel.tsx'), encoding='utf-8').read()
ok('setModelSt(r); setErr(null);' in pn and 'if (gx.ramStop) setErr(gx.ramStop);' in pn and 'if (stop) throw new Error(stop);' in pn, 'UI shows the wording as-is and clears the error line on Unload (and at each generate start)')
# Try 4 more seeds, warm first seed: a check that decides recycle must recycle before that same seed runs (QA 18:12: 22224 ran in the old process)
setup(leak=0, spike=int(0.2 * G), avail=40 * G, rss=int(17.53 * G))
ts._PROC_PEAK_RSS = int(18.6 * G); ts._klein = object(); ts._POST_LOAD_RSS = int(17.0 * G)
r = ts._cmd_generate(dict(base, seed=22224, retries=3, collectAll=True, sub='v22224', expectLeak=int(1.5 * G)))
c = r.get('continueRetries') or {}
ok(state['ran'] == [] and c.get('nextSeed') == 22224 and c.get('nextAttempt') == 0 and r.get('emptyContinuation') and r['seedTries'] == [] and r.get('passed') == [],
   'Try 4 more seeds: recycle decided before the warm first seed -> that seed is not run here; continuation starts at the same seed')
setup(leak=0, spike=int(0.2 * G), avail=40 * G, rss=int(17.53 * G))
ts._klein = None  # fresh process after the recycle: model not resident, no warm check -> the seed runs
r2 = ts._cmd_generate(dict(base, seed=22224, seed0=22224, retries=3, collectAll=True, priorTries=[], expectLeak=int(1.5 * G), priorPassed=[]))
ok(state['ran'][:1] == [22224] and r2['seedTries'][0]['seed'] == 22224, 'fresh process runs that same seed first')
cj = open(os.path.join(os.path.dirname(__file__), '..', 'electron', 'texgen.cjs'), encoding='utf-8').read()
ok('res.emptyContinuation' in cj and 'no card was made' in cj, 'Electron handles a zero-try continuation (no card if the continuation fails)')
print('%d FAILED' % fails if fails else 'ALL PASS')
sys.exit(1 if fails else 0)
