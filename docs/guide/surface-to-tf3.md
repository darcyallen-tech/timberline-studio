# From a surface in Timberline Studio to a file in a TF3 mod

This is the path from a generated ground texture to `content/terrain/materials/` in a Transport Fever 3 mod. Export writes a pack in your project. You copy it. The game files stay untouched until that copy.

A biome checklist and its 3D preview are a plan. Exporting the manifest does not install a material.

## Before you start

- Windows, and a model downloaded under Settings → Texture Models. Weights are not in the app. A pinned SHA-256 file is kept only when the hash matches.
- A project under the library root. A new install uses `Documents\Timberline Studio` until you choose another folder.
- A TF3 mod you own, with `mod.json` (`modId` and a numeric `revision`) and `content/terrain/materials/`. This app does not create that mod.
- Optional: Settings → Transport Fever 3, and a content pack whose `installedMaterials` points at `content/terrain/materials` if you want to replace a slot that already exists.

Blender is not required for this path. ComfyUI is not required.

## 1. Generate

1. Open the project.
2. **Textures → Generator → Surface.**
3. Choose a downloaded model. Stable Diffusion 1.5 is the suggested surface model. The ground preset suggests FLUX.2 [klein] 4B. MOSS-Image is available when its weights are installed and RAM is under the 80% ceiling.
4. Write the material prompt, or use the prompt assistant (Ground Surface or Bark Surface).
5. **Generate.** The image stays in the preview. Nothing is written to the mod.

**Save to library** (Ctrl+S) stores the set under `{library}/Textures/`. Do this if a biome slot should reference the texture. Saving does not export DDS.

## 2. Decide the tile size

TF3 repeats a terrain detail texture with `detailSize = 1 / metres` in the `.tmat.lua`. One tile covers that many metres.

On **Textures → Biomes**, each slot has a tile size from 2 m to 64 m. Defaults are 24 m for rock, cliff, and bedrock, 12 m for scree, sand, and shore, and 16 m for other roles. Exporting the biome writes `biome-manifest.json` and a `.md` file beside it. Read `detailSizeFormula` there (`1 / 16`, for example). That number is not copied into the material by the ground exporter.

The ground exporter writes `detailSize = 1 / <metres>` from the biome tile slider (2–64 m). With no slider value it stays `1 / 12`.

## 3. Export ground

In the generator, **Export ground**.

**Replace an existing slot.** Pick the slot. It must already exist as `<materials>/<slot>/<slot>.tmat.lua` with a `detailColorTexture` line. The app reads that file and does not write back to it.

The pack is:

```
{collection}/exports/<slot>_pack/content/terrain/materials/<slot>/
  <slot>.tmat.lua
  tex/<slot>_albedo.dds
  tex/<slot>_metal_gloss_ao_h.dds
  tex/<slot>_nrml.dds
```

With no collection open, the same tree is under `{library}/texgen/exports/`.

The three DDS files are 1024×1024, DX10, 11 mip levels: albedo BC1, metal/gloss/AO plus height BC3, normal BC5. The Lua is the installed text with only the three `detail*` paths and `detailSize` replaced. `dds_verify.txt` records the check. `INSTALL.txt` says what to copy.

**New material.** Leave the slot empty and set a name of letters, digits, and underscores. The field starts empty and the placeholder is `rs_ground_<preset>` (for example `rs_ground_ground`). The `tl_` prefix is not added for you. The pack is `{collection}/exports/<name>/` (flat, not under `content/`). The stub `.tmat.lua` names Timberline Studio, sets the category from the surface (`rock`, `sand`, `grass`, or `dirt`), keeps `priority = 1`, and uses the shared overlay `::/terrain/materials/shared/tex/overlay_0.dds`. If you do not have a mod yet, Settings → New TF3 mod creates one.

If the folder already exists, Export stops unless you confirm overwrite. The old pack moves to `exports/.overwritten/`.

## 4. Check the pack

Open `INSTALL.txt` and `dds_verify.txt`. You want:

- three DDS files beside the Lua, at the paths the Lua names
- `end_ok=True`, 1024×1024, 11 mips
- `detailSize` written as `1 / <tile metres>` (12 when the biome slider was not used)
- `overlayTexture` still the vanilla shared overlay, unless you are deliberately changing it

## 5. Put it in the mod

Close Transport Fever 3.

Back up the destination folder.

**Slot replacement.** Copy `content/terrain/materials/<slot>/` from the pack onto the same folder in the mod.

**New name.** Copy the pack folder to `content/terrain/materials/<name>/` in the mod (the `.tmat.lua` and the `tex` directory together).

If the biome slot is not 12 m, set `detailSize` in the copied `.tmat.lua` to the formula from the manifest, for example `detailSize = 1 / 16,`. The rest of a slot replacement should stay as the installed file had it.

Increase `revision` in `mod.json` by 1 when the mod’s files changed and you will upload it.

## 6. Scan

Menu → **Scan pack…**, or from a checkout of this repo:

```bash
node electron/scanPack.cjs "D:/mods/your-mod"
```

The scan is read-only. It checks lowercase names, material files, paths, mesh normals, categories, size (500 MB limit), and whether `revision` moved after the files did. Fix any failure before you upload.

## What this path does not do

- It does not write `.mdl` files. Terrain materials are Lua plus DDS.
- It does not run the game.
- It does not apply the biome tile size for you.
- It does not add a ground slot that the materials folder does not already have, unless you used a new name and copied the stub in yourself.
