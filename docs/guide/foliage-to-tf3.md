# From a tree, shrub, or grass card to a file in a TF3 mod

Mesh packs and grass packs are written under the project. The Model Editor (a Transport Fever 3 tool) turns an FBX pack into `.mdl`, `.msh`, and `.mtl`. Timberline Studio does not compile those. Grass Lua and DDS can be copied without the Model Editor.

Close the game before you copy files or run Fix pack.

## Trees

Blender is required. Settings → Blender, or `TIMBERLINE_BLENDER`. The exporter script ships in `tree_exporter/export_tree.py`.

1. Open a project. Choose the **Trees** category and a collection.
2. Pick a species and an age (young, mature, old growth). The fan palm is species `fan_palm`.
3. Set height, seed, and the other parameters. The viewport proxy is not the export.
4. Read the next export name. The default is the species label in PascalCase plus the age, then `_NN`: `GrandFir_mature_01`, `FanPalm_young_02`. Old growth uses `oldgrowth` with no extra underscore. A prefix saved on the collection replaces the species prefix. The public `tl_` prefix is not added to tree names.
5. **Export.** The pack is `{collection}/exports/<name>/`:

   - `<name>_lod0.fbx`, `_lod1.fbx`, `_lod2.fbx`
   - bark, leaf, and clump TGA sets, plus an impostor set for LOD2
   - `params.json`, `manifest.json`, and preview PNGs

6. Open `manifest.json`. `ok` must be true. LOD2 is three crossed billboards (6 tris), and both the mesh estimate and the FBX file must be under 256 KB. Foliage cards must sit on the wood (`foliage_attached`). `vflip_status` of `warn` is acceptable. `fail` is not.

Materials inside the FBX:

| LOD | Materials |
|---|---|
| 0 | `<name>_bark\|PN`, `<name>_leaf\|TN` |
| 1 | `<name>_bark\|PN`, `<name>_clump\|TN` |
| 2 | `<name>_impostor\|TN` |

`|TN` is alpha-tested. Do not rename it to `|L`. The mesh object is named `tree` in every LOD. Units are metres, Blender Z-up, FBX forward −Z and up +Y.

7. In the TF3 Model Editor, import each LOD FBX with the Blender coordinate system. Save into the mod as `content/<folder>/`. The folder name should be the lowercase export name (`grandfir_mature_01`). Mesh names must not contain a dot (`.001`).
8. Plan Fix pack, then apply it with a backup while the game and Model Editor are closed:

   ```bash
   node electron/tf3PackFix.cjs "D:/mods/your-mod"
   node electron/tf3PackFix.cjs "D:/mods/your-mod" --apply --confirm --backup "D:/backups/your-mod" --revision
   ```

   On a fresh import (`metadata = { }`) this lowercases names, sets two-sided cut-out on foliage (`flipNormal` false on conifer leaf and clump, true on broadleaf tree leaf and clump), fills categories when a sibling or a table has them, and sets LOD distances. Tree floors are 80 m (end of LOD0) and 300 m (end of LOD1), capped at 160 m and 500 m. The far LOD stays at most 5000 m.

   The tables shipped in `electron/` are empty. A species that is not in a content-pack table gets a fallback menu order. Classification uses the built-in species map, including fan palm (`palm`, treated as a tree) and a `tl_` prefix in front of a species name. A content pack can still supply its own menu, LOD, and metadata tables.

9. Scan the mod (`node electron/scanPack.cjs` or Menu → Scan pack). Bump `mod.json` `revision` if the scan says the files changed and the revision did not.

Headless, without the UI:

```bash
blender -b --factory-startup -P tree_exporter/export_tree.py -- --species fan_palm --age-class mature --seed 1 --name FanPalm_mature_01 --out "D:/out" --no-previews
```

The last stdout line is `@@JSON@@{...}`. The full report is `manifest.json`.

## Shrubs

**Foliage**, bush / plant. Presets live in `tree_exporter/presets/foliage/`. Export uses `export_bush.py` and the same three-LOD FBX layout as trees: bark `|PN`, leaf `|TN`, impostor `|TN` on a 6-tri LOD2.

The active prefix (`tl_`, or the content pack’s prefix) rewrites `tf3` category strings that start with `tl_` or `pnw_` before `fl_`, `sp_`, or `flora`. The FBX folder name is the preset’s display name with spaces removed (`Salmonberry_01`, `Fern_01`). Reference photos are optional (`bushRefs` on the pack, or `TIMBERLINE_BUSH_REFS`).

Import and Fix pack are the same steps as trees. Shrub two-sided flags are left as the published packs had them. Shrub LOD2 distance is capped at 400 m; LOD0 and LOD1 distances are not given the tree floors.

```bash
blender -b --factory-startup -P tree_exporter/export_bush.py -- --params p.json --out "D:/out" --name Shrub_01
```

## Grass sheets and foliage cards

### A generated card into an existing grass slot

1. **Textures → Generator → Foliage.** Generate a card.
2. Run **alpha cleanup**. The card used for export is 512×512 RGBA. Colour-key or the IS-Net matte (CPU) both end in that size.
3. Pick an existing grass slot and export.

The slot name must start with the active prefix (`tl_`, or the content pack’s prefix) plus letters, digits, and underscores, and `<slot>.grass.lua` must already exist under the mod’s `content/terrain/materials/`. Slot export never creates a new grass type. If you do not have a mod yet, Settings → New TF3 mod writes `mod.json`, `mod.lua`, `strings.lua`, and the content folders.

The pack is:

```
exports/<slot>_pack/content/terrain/materials/<slot>/
  <slot>.grass.lua
  tex/<slot>_albedo_opacity.dds
  tex/<slot>_normal.dds
  tex/<slot>_translucency.dds
  tex/<slot>_metal_gloss_ao.dds
  tex/<slot>_*.tga
```

Albedo is BC3 with alpha. Normal is BC5. Translucency and metal/gloss/AO are BC1. The game files are stored with roots on the top edge, and the normal’s green channel is inverted. The Lua points at the four DDS files, which must stay inside the slot folder.

Copy that folder over the same folder in the mod. Back up first. The cap shown in the app is 27 existing slots.

### A new grass material

Foliage → grass layer, presets **Lush**, **Wetland**, **Meadow**, and **Dry** (`tl_grass_lush` and the same pattern for the others). A content pack can add presets through `grass.json`.

Export writes:

```
exports/<name>/
  <name>.grass.lua
  grass_params.json
  dds_verify.txt
  tex/<name>_*.dds
  tex/<name>_*.tga
```

`<name>` is letters, digits, underscores, and hyphens. The Lua header says the patch is not yet wired into a `.tmat`. Copy the folder to `content/terrain/materials/<name>/` and reference it from the terrain material yourself. The procedural sheet is 1024 px square (2048 when the params ask for it), one strip that every card draws whole.

## Logs, stumps, and snags

The project categories are **Logs & Stumps** and **Snags**. Export writes an FBX pack with the same “copy after a preview” rule as trees. The manifest schema is `timberline.deadwood/1`. `gameValidated` is false until you have checked it in the Model Editor. Normal and MGA maps are neutral placeholders. A hollow model adds a `<name>_rot` material so the Model Editor can write a separate `.mtl`.

Default names use the active prefix: `tl_log_…_NN`, `tl_snag_NN`, `tl_driftwood_NN`.

## After either path

Scan the mod. Shared `.mtl` files are warned about because a Model Editor save can rewrite a material that several models use. Placeholder albedo paths fail. Keep the mod under 500 MB, and make `revision` newer than the last upload when the files changed.
