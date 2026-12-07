"""CPU-only policy + real cmd_generate tests, with memory/model/clock calls mocked."""
import ast,sys,time,types
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'texgen'))
from resident_policy import resident_recycle_policy
GB=2**30
n=0
def check(v,msg):
 global n
 assert v,msg
 n+=1
base=dict(rss=int(18.63*GB),baseline=int(16.8*GB),available=38*GB,total=64*GB,expected_peak=int(1.875*GB),margin=int(2.5*GB),growth_threshold=GB)
def policy(**k):return resident_recycle_policy(**(base|k))
check(not policy()['recycle'],'observed 1.83 GB RSS growth does not force restart with ample headroom')
check(policy(available=2*GB)['recycle'],'low available memory still recycles')
check(policy(available=13*GB)['recycle'],'projected total RAM over 80% recycles')
check(policy(available=18*GB,ceiling=.7)['recycle'],'stricter configured cap honoured')
check(policy(available=13*GB,ceiling=.99)['recycle'],'configuration cannot exceed user 80% ceiling')
check(policy(available=0,total=0)['recycle'],'unknown headroom retains conservative growth safeguard')
check(not policy(available=0,total=0,rss=17*GB)['recycle'],'unknown headroom without excess growth follows previous conservative policy')
source=(Path(__file__).resolve().parents[1]/'texgen/texgen_service.py').read_text(encoding='utf-8-sig')
node=next(x for x in ast.parse(source).body if isinstance(x,ast.FunctionDef) and x.name=='cmd_generate')
ns={'time':time,'_fit_stop':lambda *a:'','_rss':lambda:18*GB,'_last_grow':16*GB,'_ATTEMPT_PEAK':0,'_PROC_PEAK_RSS':0,'_POST_LOAD_RSS':None,'_POST_LOAD_MODEL_ID':None,'ATTEMPT_GROW':int(1.5*GB),'PEAK_SAFETY':1.25,'GEN_MARGIN':int(2.5*GB),'RECYCLE_GROW':GB,'RAM_CEIL':0,'_free_cuda':lambda:None,'log':lambda s:None}
state={'rss':int(16.8*GB),'loaded':True,'modelId':'klein','available':38*GB,'unloads':0,'generations':0}
def generate(a):state['generations']+=1;return {'ok':True}
def status(a):return {'loaded':state['loaded'],'rssBytes':state['rss'],'modelId':state['modelId']}
def unload():state['unloads']+=1;state['loaded']=False;ns['_POST_LOAD_RSS']=None;ns['_POST_LOAD_MODEL_ID']=None
ns.update(_cmd_generate=generate,cmd_model_status=status,_unload_all=unload)
fake=types.ModuleType('psutil');fake.virtual_memory=lambda:types.SimpleNamespace(total=64*GB,available=state['available'])
old=sys.modules.get('psutil');sys.modules['psutil']=fake
try:
 exec(compile(ast.Module(body=[node],type_ignores=[]),'cmd_generate','exec'),ns)
 run=ns['cmd_generate']
 check(not run({'keepLoaded':True}).get('recycle'),'first run baseline does not count model weight load as next-attempt growth')
 state['rss']=int(18.63*GB)
 check(not run({'keepLoaded':True}).get('recycle'),'real wrapper keeps observed warm model resident')
 check(ns['_POST_LOAD_RSS']==int(16.8*GB),'baseline not repeatedly moved to disguise growth')
 state['modelId']='sd15';state['rss']=3*GB
 run({'keepLoaded':True});check(ns['_POST_LOAD_RSS']==3*GB,'model switch resets baseline')
 state['available']=12*GB
 res=run({'keepLoaded':True});check(res['recycle'] and bool(res['recycleInfo']['reason']),'real wrapper reports pressure reason')
 ns['_POST_LOAD_RSS']=None;run({'keepLoaded':True});check(run({'keepLoaded':True})['recycle'],'first loaded baseline cannot bypass pressure safeguard')
 state['available']=38*GB
 res=run({'keepLoaded':False});check(state['unloads']==1 and not res['modelStatus']['loaded'],'keep-off still unloads')
 before=state['generations'];ns['_fit_stop']=lambda *a:'not enough memory';res=run({});check(not res['ok'] and state['generations']==before,'existing preflight refusal preserved')
finally:
 if old is None:sys.modules.pop('psutil',None)
 else:sys.modules['psutil']=old
print('PASS',n,'resident-policy/actual service-wrapper assertions; no models loaded.')
