# Rock GN → TF3 Model Editor export contract

Contract for Alfred’s dark standalone app (#002387) and any headless caller of
`export_rock.py`. One pack = one rock identity (`{id}`).

## Pack layout

```
{out_dir}/{id}/
  {id}_lod0.fbx
  {id}_lod1.fbx
  {id}_lod2.fbx
  {id}_alb.tga
  {id}_nrm.tga
  {id}_mga.tga
  params.json          # round-trip inputs (see param_schema.json)
  manifest.json        # tris, paths, bake meta, mga_check
```

## Mesh / FBX

| Rule | Value |
|------|--------|
| Files | **One FBX per LOD**: `{id}_lod0.fbx`, `{id}_lod1.fbx`, `{id}_lod2.fbx` |
| Units | **Metres** (`FBX_SCALE_UNITS`, Blender unit scale 1.0) |
| Origin | **Ground centre XY** at (0,0,0). Mesh `z_min ≈ bury_depth` (default `0` = flush on ground; negative sinks, e.g. `-0.5` = half a metre buried for hillsides). Translation is baked into mesh data (transforms applied). |
| Up axis (source) | **Z-up** in Blender |
| FBX axes | `axis_forward="-Z"`, `axis_up="Y"` — Model Editor **Blender** coord import |
| Transforms | Applied (loc/rot/scale = identity on export) |
| Meshes per LOD | **1** mesh (≤2 hard cap for Atlas safety) |
| Element name | Exactly `rock` in **every** LOD FBX |
| Naming ban | **No `_lodX` in element / mesh datablock names** (LOD is filename only) |
| Material slot | `{id}\|PN` (opaque PBR normal-mapped) |

### LOD budgets

| LOD | Target | Notes |
|-----|--------|--------|
| LOD0 | ≈ `face_budget` (GN ico steps: ~5k small / ~15–20k cliff) | Realized GN mesh |
| LOD1 | ≈ LOD0 ÷ 4 | Decimate collapse |
| LOD2 | ≈ LOD0 ÷ 16, **≤ ~8–12k tris** | Atlas mesh-data ≤ **256 KB** (same lesson as trees) |

## Textures

| File | Content | TGA |
|------|---------|-----|
| `{id}_alb.tga` | Base Color (albedo), opaque | 32 bpp |
| `{id}_nrm.tga` | Tangent-space normal (OpenGL: +Y) | 32 bpp |
| `{id}_mga.tga` | Packed MGA | **24 bpp** |

### MGA packing (TF3)

| Channel | Meaning |
|---------|---------|
| **R** | Metallic (~0 for rock) |
| **G** | **Gloss = 1 − roughness** |
| **B** | Ambient occlusion |

Self-bake from procedural granite (no separate high-poly). Normal content comes from
material bump + mesh geometry (self-bake `NORMAL`).

## Node / naming rules (Model Editor)

1. FBX root mesh object name = `rock` (or `body` if a future pack uses that; v01 = `rock`).
2. Never embed LOD index in object, mesh, bone, or material names.
3. Material name must be exactly `{id}|PN` (pipe + `PN` suffix).
4. Texture stems must match `{id}_alb` / `{id}_nrm` / `{id}_mga` (no `bark_` / `card_` prefixes).

## Params round-trip

`params.json` in the pack is a valid instance of `param_schema.json` and must be
re-importable by the dark UI without loss of seed / preset / sizes / sliders.

## Out of contract (not produced by Slice 2)

- Billboard / impostor cards
- Game install paths / `.mdl` compile
- Overwriting Darcy’s source `.blend` files
