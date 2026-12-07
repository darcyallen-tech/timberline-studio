# Rock export CLI / bpy entrypoint

## Headless command (Alfred app should call this)

```bash
blender --background --python rock_exporter/export_rock.py -- \
  --params /path/to/params.json \
  --out /path/to/out_dir
```

Box validation binary:

```bash
blender --background --python rock_exporter/export_rock.py -- \
  --params /path/to/params.json \
  --out /path/to/out
```

`--out` is the **root**; the pack is written to `{out}/{name}/`.

## Flat CLI flags (mirror `param_schema.json`)

All flags override matching keys from `--params` when supplied:

| Flag | Schema key |
|------|------------|
| `--name` | `name` |
| `--seed` | `seed` |
| `--preset` | `preset` |
| `--size-x` / `--size-y` / `--size-z` | `size_x` / `size_y` / `size_z` |
| `--smooth-jagged` | `smooth_jagged` |
| `--overhang` | `overhang` |
| `--cracks` | `cracks` |
| `--face-budget` | `face_budget` |
| `--texture-res` | `texture_res` |
| `--bake-samples` | `bake_samples` |
| `--out` | `out_dir` |
| `--params` | (load JSON first) |

Example without JSON:

```bash
blender --background --python export_rock.py -- \
  --name rock_river_round --preset river_round_granite --seed 101 \
  --size-x 0.85 --size-y 0.75 --size-z 0.55 \
  --smooth-jagged 0.2 --overhang 0 --cracks 0.15 --face-budget 5000 \
  --texture-res 1024 --bake-samples 24 --out out
```

## Result on stdout

Blender logs noise to stdout/stderr. The **machine-readable result** is one line:

```
@@JSON@@{"ok":true,"name":"rock_river_round","tris":{"lod0":5120,...},...}
```

Parse the line starting with `@@JSON@@` (strip the prefix, then `json.loads`).
On failure: `@@JSON@@{"ok":false,"error":"..."}` and process exit code `1`.

The same payload is written to `{out}/{name}/manifest.json`.

### Success fields (subset)

- `ok`, `name`, `preset`, `seed`
- `tris.lod0` / `lod1` / `lod2`
- `texture_res`, `bake_samples`
- `textures` + `mga_check` (metal/gloss/ao means)
- `fbx`, `files`, `pack_dir`, `elapsed_s`, `blender`

## bpy / MCP import

```python
import export_rock
result = export_rock.run(params="/path/params.json", out="/path/out")
# or flat:
result = export_rock.run(
    name="rock_river_round", preset="river_round_granite", seed=101,
    size_x=0.85, size_y=0.75, size_z=0.55,
    smooth_jagged=0.2, overhang=0.0, cracks=0.15, face_budget=5000,
    out="/path/out",
)
```

## Face-budget guidance

| Use | `face_budget` | Typical LOD0 tris | LOD2 aim |
|-----|---------------|-------------------|----------|
| Small river / volcanic / shale | ~5000 | ~5120 | ~300–400 |
| Cliff overhang | 15000–20000 | ~20480 | ≤ ~8–12k (script caps soft ≤8k) |

Keep bake samples modest (16–32) for a faster bake; raise them for final art.

## `--bury-depth` (metres, typically ≤ 0)

Sinks the rock into the ground. Origin stays ground-centre XY at (0,0,0); after grounding (z_min=0) the mesh is translated by `(0,0,bury_depth)`, so `z_min ≈ bury_depth`. `0` (default) = flush; `-0.5` = half a metre buried. Range `-20..2` (clamped). Also accepted as `"bury_depth"` in params JSON (optional; old JSON without it = 0). Written to pack `params.json` and `manifest.json` (`bury_depth`, `bounds_z`).

```bash
blender --background --python rock_exporter/export_rock.py -- \
  --params params.json --name rock_river_buried --bury-depth -0.5 --out out
```
