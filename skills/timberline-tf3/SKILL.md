---
name: timberline-tf3
description: >-
  Place Timberline Studio outputs into a Transport Fever 3 mod: terrain
  materials, grass cards, tree and shrub FBX packs, LOD and material
  conventions, the tl_ prefix, content packs, and Fix-pack checks. Use when
  an agent must turn an app export into mod files, run the headless scan or
  fix scripts, or add a content pack.
---

# Timberline Studio → Transport Fever 3

Timberline Studio writes packs under the user’s project. It does not install them. Copying into a mod, and compiling FBX into `.mdl` / `.msh` / `.mtl`, happens outside the generator. The Model Editor is a TF3 tool. This repository does not compile meshes.

Read `INSTALL.txt` and `manifest.json` in the pack before you copy anything. Prefer those files over a remembered layout.

The app refuses to write inside the TF3 game directory, a configured mod root, a content-pack directory, or any path that contains `staging_area`.

## What the app writes

Exports land in `{collection}/exports/`. Ground export with no collection open uses `{libraryRoot}/texgen/exports/`. A replaced pack is moved to `exports/.overwritten/<name>_<timestamp>`. Nothing in `.overwritten` is deleted by the exporter.

### Terrain / ground material

`texgen:exportGround` (`electron/texgen.cjs`).

Three 1024×1024 DX10 DDS files, 11 mip levels:

| File | Format |
|---|---|
| `<id>_albedo.dds` | BC1 |
| `<id>_metal_gloss_ao_h.dds` | BC3, height in alpha |
| `<id>_nrml.dds` | BC5 |

Plus `<id>.tmat.lua`.

**Existing slot.** The slot must already be a directory in the materials folder (Settings / content pack `installedMaterials`) whose `<slot>.tmat.lua` contains `detailColorTexture`. The pack is:

```
exports/<slot>_pack/
  INSTALL.txt
  dds_verify.txt
  texgen_params.json
  content/terrain/materials/<slot>/
    <slot>.tmat.lua
    tex/<slot>_albedo.dds
    tex/<slot>_metal_gloss_ao_h.dds
    tex/<slot>_nrml.dds
```

The Lua is the installed file with only these replacements:

- `detailColorTexture` → `"tex/<slot>_albedo.dds"`
- `detailMetalGlossAoHTexture` → `"tex/<slot>_metal_gloss_ao_h.dds"`
- `detailNormalTexture` → `"tex/<slot>_nrml.dds"`
- `detailSize` → `1 / 12`

`overlayTexture` is left as the template wrote it. The checker expects `::/terrain/materials/shared/tex/overlay_0.dds`.

Copy `content/terrain/materials/<slot>/` over the same folder in the mod. Back up the old folder first.

**New name.** `id` matches `^[A-Za-z0-9_]+$`. The pack is flat:

```
exports/<id>/
  <id>.tmat.lua
  tex/<id>_albedo.dds
  tex/<id>_metal_gloss_ao_h.dds
  tex/<id>_nrml.dds
  INSTALL.txt
  dds_verify.txt
  texgen_params.json
```

The stub Lua is a `function data() return { ... } end` table with `categories = { "grass" }`, `priority = 1`, `detailSize = 1 / 12`, the vanilla overlay path, and a description string that still says `Rock Studio texture generator`. Fill `name`, `desc`, `icon`, and `categories` before the mod ships. Place the folder at `content/terrain/materials/<id>/` in the mod yourself.

**Tile size.** Biome slots store an integer metre size from 2 to 64. TF3 `detailSize` is `1 / metres`. Role defaults are 24 m (rock, cliff, bedrock, stone), 12 m (scree, sand, shore, beach, gravel, talus), and 16 m otherwise (`electron/biomeManifest.cjs`). The ground exporter always writes `1 / 12`. If the slot is not 12 m, edit `detailSize` in the copied `.tmat.lua` to `1 / <metres>` from the biome manifest. The manifest is not an installer.

### Biome manifest

Textures → Biomes → export. The user picks a path (default `{project}/biome-manifest.json`). The app also writes a sibling `.md`. Both describe the plan: slot id, label, role, `materialTarget`, `tileSizeMeters`, `detailSize`, `detailSizeFormula`, texture-set id, and map paths. `electron/biomes.cjs` states that this does not modify game or mod files. Texture sets live under `{libraryRoot}/Textures/`.

Importing a climate-tree Lua only snapshots `material_index_output` / background material paths into the checklist. It does not run the Lua.

### Grass and foliage cards

Procedural grass (`electron/grassBuild.cjs`) and a generated card share the same four maps.

| File | Card (512) | Procedural strip (default 1024) |
|---|---|---|
| `<name>_albedo_opacity.dds` | BC3, alpha | BC3, alpha |
| `<name>_normal.dds` | BC5 | BC5 |
| `<name>_translucency.dds` | BC1 | BC1 |
| `<name>_metal_gloss_ao.dds` | BC1 | BC1 |

Game DDS and TGA are vertically flipped (roots on the top edge) and the normal’s green channel is inverted. TGA is a preview twin of the DDS, not a substitute in the Lua. The Lua points at the DDS files only.

Standalone export (`grass:export`), name `^[A-Za-z0-9_-]+$`:

```
exports/<name>/
  <name>.grass.lua
  grass_params.json
  dds_verify.txt
  tex/<name>_albedo_opacity.dds
  tex/<name>_normal.dds
  tex/<name>_translucency.dds
  tex/<name>_metal_gloss_ao.dds
  tex/<name>_*.tga
```

The Lua header says this patch is not yet wired into a `.tmat`. Built-in preset names are `tl_grass_lush`, `tl_grass_wetland`, `tl_grass_meadow`, `tl_grass_dry`. A content pack’s `grass.json` is merged on top.

**Slot replacement** (`grass:exportSlot`) only updates a slot that already exists. The name must match `^pnw_[A-Za-z0-9_]+$`. A `tl_` mod fails that check. The pack is:

```
exports/<slot>_pack/content/terrain/materials/<slot>/
  <slot>.grass.lua
  tex/<slot>_*.dds
  tex/<slot>_*.tga
```

The cap tracked in the UI is 27 existing grass slots. Slot export never adds a grass type and never edits a `.tmat`. A generated foliage card must be 512×512 RGBA before this path runs. Alpha cleanup in the generator produces that card.

### Tree, shrub, rock, and deadwood meshes

These packs are FBX plus TGA for the Model Editor. They are not a `content/<model>/*.mdl` tree.

**Trees** (`tree_exporter/export_tree.py`, current `VERSION` string `tree_exporter v2.9.6`). One identity per folder:

```
exports/<id>/
  <id>_lod0.fbx
  <id>_lod1.fbx
  <id>_lod2.fbx
  <id>_bark_alb.tga  <id>_bark_nrm.tga  <id>_bark_mga.tga
  <id>_leaf_alb.tga  <id>_leaf_nrm.tga  <id>_leaf_mga.tga
  <id>_clump_alb.tga <id>_clump_nrm.tga <id>_clump_mga.tga
  <id>_impostor_alb.tga <id>_impostor_nrm.tga <id>_impostor_mga.tga
  params.json
  manifest.json
  preview_*.png
```

| | |
|---|---|
| Units | Metres. Blender Z-up. FBX `axis_forward=-Z`, `axis_up=Y`. Model Editor import uses the Blender coordinate system. |
| Origin | Trunk axis at ground centre. Lowest root-lobe point is z = 0. A buried skirt continues to `z = -sink_m` on every LOD, including the billboard. |
| Element name | `tree` in every LOD. No `_lod` in object or mesh names. Transforms baked to identity. |
| LOD0 | Bark tubes plus foliage cards. Budget at most 8000 tris. |
| LOD1 | Bark plus clump cards (`<id>_clump\|TN`). No live limb tubes. At most 2000 tris. |
| LOD2 | Three crossed billboards (0° / 60° / 120°), one impostor material, 6 tris. Mesh data and the FBX file must each be under 256 KB. |
| Fan palm | Species `fan_palm`, family `palm`. Palmate cards and an optional dead-frond skirt. LOD2 still uses the shared impostor billboard. `fan_palm.fill(lod=2)` is a test crown, not the shipped impostor. |

Materials (pipe suffix is required):

| Slot | Name | TF3 type |
|---|---|---|
| Bark | `<id>_bark\|PN` | Opaque, normal-mapped |
| Foliage LOD0 | `<id>_leaf\|TN` | Alpha-tested. Not `\|L`. |
| Clumps LOD1 | `<id>_clump\|TN` | Alpha-tested |
| Impostor LOD2 | `<id>_impostor\|TN` | Alpha-tested |

MGA is R = metal (0), G = gloss, B = AO. Normals are OpenGL (+Y). Leaf albedo is RGBA; alpha is the cutout.

`manifest.json` top-level `ok` is the exporter’s success flag. Read `checks` (`vflip_all_pass`, `vflip_status`, `lod2_under_256kb`, `foliage_attached`, `card_normals_outward`, `same_sink_all_lods`). `warn` does not fail `vflip_all_pass`. The long check list is `tree_exporter/TREE_EXPORT_CONTRACT.md`. Vertex hashes are valid only on the Blender build that produced them.

**Shrubs** (`tree_exporter/export_bush.py`, `export_bush v1.16.0`) use the same LOD files and the same `|PN` / `|TN` suffixes (bark, leaf, impostor). Presets are JSON files in `tree_exporter/presets/foliage/`. Reference photos are optional: `TIMBERLINE_BUSH_REFS`, a content pack’s `bushRefs`, or `texgen/bush_refs`.

Each preset’s `tf3` block is information for the modder. `model_path_info_only` is true on the generic fern preset: the path `content/assets/vegetation/shrubs/<name>_<n>/<name>_<n>.mdl` is not written by the exporter. `tf3_category` strings in the catalog are rewritten when the catalog loads. A leading `pnw_` or `tl_` immediately before `fl_`, `sp_`, or `flora` becomes the active prefix, so the public default of `pnw_fl_genericfern` is presented as `tl_fl_genericfern`. Object keys are not rewritten.

**Rocks** (`rock_exporter/export_rock.py`) ship with the app. A saved Rock script folder, `TIMBERLINE_ROCK_EXPORT`, or a content pack `rockProof` overrides that copy. If `export_rock.py` is missing, rock mesh export stays off and the app says so. Pack (`shared/EXPORT_CONTRACT.md`):

```
exports/<id>/
  <id>_lod0.fbx  <id>_lod1.fbx  <id>_lod2.fbx
  <id>_alb.tga   <id>_nrm.tga   <id>_mga.tga
  params.json    manifest.json
```

One mesh per LOD, element name `rock`, material `<id>|PN`. Origin is ground-centre XY. LOD2 mesh data should stay under 256 KB. MGA R is forced to 0 when the app re-bakes the pack.

**Deadwood** (`electron/deadwood_export.py`) writes `exports/<name>/` with LOD FBX files and bark / wood (and `rot` when hollow) albedo TGA. `manifest.schema` is `timberline.deadwood/1`. `gameValidated` is false. The note in the manifest says the Model Editor check is still required, and that normal and MGA maps are neutral placeholders. Hollow models add a unique `<name>_rot` material so the Model Editor writes its own `.mtl`.

### After the Model Editor

A mod folder the scanner understands:

```
<mod>/
  mod.json          { "modId": "...", "revision": <number> }
  content/
    <model>/
      <model>.mdl
      mat/*.mtl
      msh/*.msh
      tex/*
    terrain/materials/<slot>/
      <slot>.tmat.lua
      <slot>.grass.lua
      tex/*
```

Settings → New TF3 mod writes a new folder: `mod.json` (`modId`, `revision` 1), `mod.lua`, `strings.lua`, `content/terrain/materials/`, and `content/assets/vegetation/`. It refuses a game directory or a `staging_area`. Fix pack can add 1 to an existing `revision`. Scan pack only reads `mod.json`.

`.mdl` files are Lua (`function data() return { ... } end`) with `lods[].node.mesh`, `lods[].node.materials`, `visibleFrom`, `visibleTo`, `boundingInfo.bbMax`, and `metadata`. `.mtl` files reference textures with `fileName`. Opaque rock and bark use `PHYS_NRML_MAP`. Cut-out foliage uses `PHYS_TRANSPARENT_NRML_MAP` with `cutout = true` and a `two_sided` block.

Fresh Model Editor imports often have `metadata = { }`, dotted mesh names (`.001`), and box-filtered leaf mips. Fix pack is the cleanup for that. Finished models (metadata already filled) only receive fixes that are plainly wrong (uppercase names, missing two-sided). Menu order and LOD distances stay on finished models unless you pass `--lod-floor`.

## Naming and prefix

Public default prefix is `tl_` (`electron/contentPack.cjs`, `src/lib/exportPrefix.ts`). A content pack’s `exportPrefix` replaces it. The value is sanitized to letters, digits, `_`, and `-`, and gains a trailing `_` if it has none.

| Kind | Rule |
|---|---|
| Rocks | `withExportPrefix("rock_<type>_<shape>_<size>")` then `_NN`. Size is `small`, `medium`, `large`, or `massive`. Example: `tl_rock_granite_boulder_medium_01` when the preset type is `granite` and the shape is `boulder`. |
| Trees | PascalCase species label plus age: `GrandFir_mature`, `GrandFir_young`, `GrandFir_oldgrowth`, then `_NN`. A per-collection prefix in `export_settings.json` replaces the species prefix. The `tl_` prefix is not added automatically. |
| Deadwood | `tl_log_<form>`, `tl_snag`, `tl_snag_conifer`, `tl_snag_broadleaf`, `tl_driftwood`, then `_NN`. |
| Shrubs | FBX folder is the preset display name with spaces removed, then `_NN` (`Salmonberry_01`, `Fern_01`). The folder does not gain `tl_`. Category strings inside `tf3` do: a leading `pnw_` or `tl_` before `fl_`, `sp_`, or `flora` becomes the active prefix. |
| Grass presets | `tl_grass_lush` and the other three built-ins. Slot replacement requires the active prefix (`tl_`, or the pack prefix) plus letters, digits, and underscores, and the slot must already exist. | |

Collection export names never reuse a number that is already a folder under `exports/` or recorded in `library/<asset>/export.json`.

Fix pack lowercases file and folder names and rewrites `.mdl` / `.mtl` references to match. Mesh names turn `.001` into `_001`. Classify a model folder (lowercased) as:

- `conifer` if the mod folder name contains `conifer`, or the model folder starts with a prefix in `CONIFER_PREFIXES` inside `electron/tf3PackFix.cjs` (for example `grandfir`, `westernredcedar`, `lodgepolepine`).
- `broadleaf_tree` if the folder starts with a prefix in `BROADLEAF_TREE_PREFIXES` (`bigleafmaple_`, `garryoak_`, `vinemaple_mature`, and the rest of that list).
- `shrub` if the mod name contains `broadleaf` or `shrub` and the folder was not classified as a broadleaf tree.
- `ground` otherwise.

When the menu and metadata tables are empty, or the folder’s species is not in them, Fix pack uses a built-in species map (`electron/speciesCategory.cjs`). That map includes every built-in tree and shrub and classifies `fanpalm` as `palm` (a tree, with the same LOD floors as other trees). A `tl_` or pack prefix in front of the species name is stripped before the lookup. A species that is in a loaded table keeps the older prefix-list class.

## LOD distances Fix pack writes

Preset A (`presetA` in `electron/tf3PackFix.cjs`), from mesh height `h` = `bbMax.z`, and only in the direction the code allows (floors can raise a fresh tree; other distances are not increased):

| Class | LOD0 end | LOD1 end | LOD2 end |
|---|---|---|---|
| Conifer or broadleaf tree | `clamp(2.5 * h, 80, 160)` m | `clamp(8 * h, 300, 500)` m | min(current, 5000) m |
| Shrub | unchanged | unchanged | min(current, 400) m |
| Ground | unchanged unless `--halve-ground` on a fresh import | same | min(current, 800) if the folder matches `massive\|big\|large` or `beaverdam` / `beaverlodge`, else 400 |

`visibleFrom` of LOD0 is 0. Each later LOD starts at the previous LOD’s `visibleTo`. A LOD with `visibleFrom >= visibleTo` is clamped so it can be seen. Distances that change are rounded to 0.1 m.

`--lod-floor` raises a finished tree’s LOD0 / LOD1 ends up to 80 m and 300 m and does not lower them.

Broadleaf-tree leaf and clump albedo DDS can get alpha-coverage mips (levels 1–5) when a fresh import kept under 90% of the full-size cut-out coverage. Level 0 and the header stay byte-identical.

## Fix-pack tables

Shipped tables in `electron/` are empty (`bases: {}`, `species: {}`). Unknown species get menu order `9000 + 20 * (crc32(species) % 400)` and a warning to add them to the table. Categories on a fresh import are copied from a sibling of the same species and age, or from `tf3MetadataTemplates.json`. With the empty public table the category fill is manual.

A content pack `tablesDir` that contains `tf3MenuOrders.json` replaces the empty tables. `loadFixTables` also reads `tf3LodFarEnds.json` from that directory. `loadMetadataTable` reads `tf3MetadataTemplates.json` there. The private sample of a filled table is `scripts/pnw-pack-tables/`. Do not commit that data into a public mod you do not own. Copy the JSON shape, not someone else’s published orders, unless you have the right to reuse them.

Menu-order shape (`electron/tf3MenuOrder.cjs`): folder `<species>[_<age>]_<NN>` with age `young`, `mature`, or `oldgrowth`. Species without an age (shrubs, ground) use `base + NN - 1`.

## Content pack

Folder with `pack.json`, set in Settings or `contentPackDir` in `%APPDATA%\Rock Studio\config.json`. Empty means `exportPrefix` `tl_` and no extra textures.

Fields `electron/contentPack.cjs` reads:

| Field | Use |
|---|---|
| `id`, `name` | Display. |
| `exportPrefix` | Active prefix. `id: "pnw"` with no prefix becomes `pnw_`. Anything else defaults to `tl_`. |
| `projectName`, `collectionName` | Suggested names only. Existing projects are not renamed. |
| `styleSuffix` | Prompt suffix. |
| `grassFile` | Default `grass.json`. Merged over `grassPresets` in the manifest. |
| `tablesDir` | Fix-pack JSON. Default empty. |
| `treeTextures`, `bushRefs`, `kleinRefs`, `rockProof`, `backupDir` | Optional absolute or pack-relative paths. |
| `modRoot`, `installedRoot`, `installedMaterials` | Read-only roots for slot listing and the write guard. |
| `textureIdPrefix` | Id prefix for pack textures. Default `pack`. |

`packs/` is gitignored. Never commit it.

## Headless commands

Run these from the repo root. They do not start the Electron UI.

**Scan a mod** (read-only; writes nothing in the mod):

```bash
node electron/scanPack.cjs "D:/mods/my-mod"
node electron/scanPack.cjs "D:/mods/my-mod" --json
node electron/scanPack.cjs "D:/mods/staging" --history history.json --json
```

A folder with `mod.json` is one mod (`content/` if present, otherwise the folder itself). A folder whose children each have `mod.json` is a staging area. Anything else is a loose content folder and has no revision check.

Checks: lowercase names, `.mtl` placeholders / missing / shared materials, paths that resolve, stuck mesh normals, model categories, size under 500 MB (warn at 450 MB), revision bumped. Exit code 1 when status is fail and `--json` is set. Exit code 2 when the path is not a directory.

**Fix pack** (plan is read-only; apply writes):

```bash
node electron/tf3PackFix.cjs "D:/mods/my-mod"
node electron/tf3PackFix.cjs "D:/mods/my-mod" --apply --confirm --backup "D:/backups/my-mod"
node electron/tf3PackFix.cjs "D:/mods/my-mod" --apply --confirm --backup "D:/backups/my-mod" --revision --lod-floor
```

`--apply` without `--confirm` exits 2 and writes nothing. Apply copies every model folder it will touch, plus `mod.json`, into the backup and checks SHA-256 before it edits. It refuses when the process list cannot be read or when Transport Fever 3 or the Model Editor is running. `--halve-ground` halves LOD0 and LOD1 on a fresh ground import only.

**Trees:**

```bash
blender -b --factory-startup -P tree_exporter/export_tree.py -- --params params.json --out "D:/out"
blender -b --factory-startup -P tree_exporter/export_tree.py -- --species fan_palm --age-class mature --seed 1 --name FanPalm_mature_01 --out "D:/out" --no-previews
```

Stdout ends with `@@JSON@@{...}`. Failure is `ok: false` and exit code 1. The full manifest is `<out>/<name>/manifest.json`. Flags are listed in `tree_exporter/TREE_CLI.md`. Headless only.

**Shrubs:**

```bash
blender -b --factory-startup -P tree_exporter/export_bush.py -- --params p.json --out "D:/out" --name Shrub_01
```

Same `@@JSON@@` line. `--name` is the pack id.

**Rebuild an impostor** from an existing tree pack:

```bash
blender -b -P tree_exporter/rebuild_impostor.py -- --src "<pack dir>" --dst "<new pack dir>"
```

**Name collision scan** (read-only except the report paths you pass):

```bash
python scripts/check_name_collisions.py --names tl_rock_granite_boulder_medium_01 --report-json report.json
```

Default roots are `%USERPROFILE%\Rock Projects`, `%APPDATA%\Roaming\Transport Fever 3`, `TIMBERLINE_TF3_MODS` when set, and Steam library folders for the app id hardcoded in that script (`3493540`), including `staging_area`, workshop content, and the game `mods` folder. Matching is case-insensitive on a token with TF3 suffixes stripped (`_lod0`, `_alb`, `_bark`, …).

**Texture service** (what Electron spawns; one JSON object per line on stdin):

```bash
texgen/.venv/Scripts/python.exe texgen/texgen_service.py --serve
```

Commands the bridge accepts include `generate`, `seam`, `tileable`, `derive`, `alpha`, `models`, `modelDownload`, `modelStatus`, `modelUnload`. The app is the supported caller. A raw session has to speak the same JSON-lines protocol (`electron/texgen.cjs`).

There is no headless command that copies a pack into a mod. Do that copy yourself, then scan.

## Verification

1. Confirm the export directory is under the project `exports/` (or `{library}/texgen/exports/` for a ground pack with no collection), not under the game or `staging_area`.
2. Ground: `dds_verify.txt` shows DXGI 71 / 77 / 83, 1024², 11 mips, `end_ok=True`. `checkGroundLua` wants the three DDS files next to the Lua, `detailSize` equal to `1/12` with spaces removed, and the vanilla overlay path.
3. Grass: all four DDS paths in the Lua exist inside the slot folder, are relative, and do not use `::` or `..`. Card maps are 512². Roots sit on the top edge of the game files.
4. Trees and shrubs: `manifest.ok` is true, `checks.lod2_under_256kb` is true, `checks.foliage_attached` passed, and `checks.vflip_status` is `pass` or `warn`. Open LOD2 and confirm it is the billboard, not a second full mesh.
5. After you copy files, run `node electron/scanPack.cjs <mod> --json`. Resolve every `fail` before upload. A shared `.mtl` is a warning (Model Editor saves have rewritten shared materials before).
6. For a fresh Model Editor import, run Fix pack as a plan, read the action list, then apply with `--backup` and `--confirm` while the game and Model Editor are closed. Run scan again.
7. If the fingerprint changed and `revision` did not, increment `mod.json` `revision` (Fix pack `--revision`, or edit the number yourself) before upload.
8. Keep the mod under 500 MB.

## Pitfalls

- Export, Save, and Assign do not install mod files. A biome assign only stores a candidate texture id.
- Ground `detailSize` is always `1 / 12` in the exporter. The biome slider lives in the manifest until you edit the Lua.
- A new ground stub is categorised as `grass` and its description still says Rock Studio.
- Grass **slot** replacement accepts only `pnw_…` names that already exist. Standalone grass export is the path for a new `tl_` name, and it is not wired to a `.tmat`.
- Tree folders are `Species_age_NN`, not `tl_Species_…`. Fix-pack species lists are lowercase prefixes without `tl_`. A palm folder is not in those lists.
- Do not put `_lod` in mesh, object, or material names. LOD is the filename and the `.mdl` lods array.
- Foliage materials are `|TN` with `cutout = true`. `|L` is the wrong suffix. Conifer leaf and clump get `flipNormal = false`. Broadleaf tree leaf and clump get `flipNormal = true`. Shrubs are left alone.
- Two models must not share one `.mtl` if you will save them in the Model Editor.
- Placeholder albedo paths (`placeholder_albedo`) fail the material check.
- LOD2 over 256 KB fails the tree contract and is a known Atlas limit.
- Alpha-tested leaf mips that were box-filtered look patchy at distance. Coverage mips are a Fix-pack step on fresh broadleaf-tree imports.
- `visibleFrom >= visibleTo` makes a LOD invisible.
- MOSS will not load past the 80% RAM ceiling. Klein and SD 1.5 are separate families; loading one unloads the other.
- Rock mesh export stays off only when `export_rock.py` is missing from the shipped `rock_exporter/` folder and from any Rock script folder you set.
- Deadwood `gameValidated: false` means the pack has not been accepted by the Model Editor.
- Fix pack fails closed. An empty process list is a refusal, not permission.
- The public Fix-pack tables are empty. Menu order and categories for a new species are fallbacks until a content pack supplies tables.
- Do not commit `packs/`, `.env`, or weight files.
