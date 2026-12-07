"""0.1.85: export_tree.load_params with bpy/mathutils stubbed (no Blender): height_jitter on/off. Used by test-tree-heights.cjs."""
import sys, types, json, os, tempfile
for m in ('bpy', 'bmesh', 'mathutils', 'mathutils.bvhtree', 'mathutils.kdtree', 'bpy_extras'):
    sys.modules[m] = types.ModuleType(m)
sys.modules['mathutils'].Vector = tuple; sys.modules['mathutils'].Matrix = object; sys.modules['mathutils.bvhtree'].BVHTree = object
sys.path.insert(0, sys.argv[1]); sys.argv = ['probe']
import export_tree as E
out = {}
for name, extra in (('jit', {}), ('nojit', {'height_jitter': False})):
    d = {'species': 'western_redcedar', 'seed': 12345, 'height_m': 57.3, 'age_class': 'old_growth', 'seed_variance': 0.05, **extra}
    f = tempfile.NamedTemporaryFile('w', suffix='.json', delete=False); json.dump(d, f); f.close()
    try:
        p = E.load_params(f.name, {})
    finally:
        os.unlink(f.name)
    out[name] = {'height_m': p['height_m'], 'mult': p['_seed_var_mult'], 'crown_base': p['crown_base'], 'flag': p.get('_height_jitter')}
print('@@PROBE@@' + json.dumps(out))
