# Timberline Studio

Timberline Studio is a Windows desktop tool for Transport Fever 3 modders. It generates tileable terrain and surface textures and foliage cards with local models, builds tree, shrub, grass, rock, and deadwood assets, previews a biome in 3D, and writes TF3-ready files you copy into a mod.

Generating a preview does not install anything. Export writes a pack under your project. Copying that pack into a mod folder is a separate step. See [docs/guide/surface-to-tf3.md](docs/guide/surface-to-tf3.md).

The app is MIT licensed. Model weights are not part of that grant and are not in the repository. They download on first use. See [Licence](#licence) and [docs/REDISTRIBUTION.md](docs/REDISTRIBUTION.md).

Source: https://github.com/darcyallen-tech/timberline-studio

## What it does

- **Surfaces.** Tileable ground, rock, and bark textures. Save them in the texture library, assign them to a biome slot, or export a terrain material pack (DDS plus `.tmat.lua`).
- **Foliage cards and grass.** Cut-out cards and procedural grass sheets, exported as `.grass.lua` plus DDS.
- **Trees, shrubs, rocks, logs, and snags.** Parametric meshes with LOD chains. Trees and shrubs include a billboard LOD2. Mesh export runs headless Blender and writes an FBX pack for the TF3 Model Editor.
- **Biomes.** Per-project collections, a 3D preview, and a manifest of slot, texture, and tile size. The manifest does not modify the game.
- **Pack checks.** Scan a mod folder before upload. Fix pack can re-apply a known set of Model Editor cleanups, with a backup, while the game and Model Editor are closed.

A content pack is optional. With none set, the asset prefix is `tl_` and no regional textures are bundled.

## Screenshots

These are the main screens. Development captures are not part of this repository.

| | |
|---|---|
| Projects | The library lists one card per project folder. A new install has none until you create one. |
| Generator | Textures → Generator. Surface or Foliage, a local model, a prompt, and a preview well. Export stays in the project. |
| Biomes | Slot cards (role, candidate texture, tile size in metres) and a 3D preview. Export writes a manifest only. |
| Settings | Paths & Environment, Texture Models, and Exports & Maintenance. Weights download from here. |

## System requirements

- **Windows 64-bit.** The packaged build is an electron-builder portable exe (`win` / `x64`). There is no macOS or Linux package in this repo.
- **NVIDIA GPU.** The status line reads the GPU with `nvidia-smi`. VRAM figures below are the peaks recorded in `texgen/models.json` on an RTX 5070 Ti, with CPU offload where that file notes it.

  | Model | Download (about) | VRAM note in `texgen/models.json` |
  |---|---|---|
  | Stable Diffusion 1.5 | 2.1 GB | 5.5 GB |
  | FLUX.2 [klein] 4B | 16 GB | 9.4 GB, model CPU offload |
  | MOSS-Image | DiT about 5.4 GB, Qwen encoder about 7.3 GB, small VAE about 0.25 GB | Listed peak 6 GB. Auto keeps the DiT on the GPU for 512 and 512×768 when about 12 GB is free, and uses block offload otherwise. |

- **System RAM for MOSS.** The registry asks for about 22 GB to load, treats 24 GB total as the floor and 32 GB as the comfortable size, and refuses a load that would push system RAM through an 80% ceiling.
- **Disk.** Every weight listed in `shared/model-manifest.json` is on the order of 40 GB. Klein is about 16 GB. The MOSS DiT, Qwen encoder, and VAE together are about 13 GB. SD 1.5 and its helpers (inpaint, LCM-LoRA, ControlNet scribble, IP-Adapter) add roughly 8 GB. The optional 8-step DMD LoRA is about 1.2 GB. The Python environment is extra and is not in that manifest. Exact byte counts and checksums are in the manifest and in [docs/REDISTRIBUTION.md](docs/REDISTRIBUTION.md).
- **Blender** is required for rock, tree, shrub, and log or snag meshes. It is not required to generate or export a surface texture. The app looks for `blender.exe` under `C:\Program Files\Blender Foundation\` when nothing is set. Tests in this repo use Blender 5.2.
- **Rock meshes** ship in `rock_exporter/` (`export_rock.py` and the modules it imports). The portable build puts that folder in extra resources and resolves it from `process.resourcesPath`, the same way as `tree_exporter/`. A saved Rock script folder, `TIMBERLINE_ROCK_EXPORT`, or a content pack `rockProof` path is used instead when it is set. Export stays off, and says so, only when `export_rock.py` is actually missing.
- **Tree, shrub, rock, and deadwood scripts** ship with the app. The portable build puts `tree_exporter/`, `rock_exporter/`, and the `texgen` Python sources in extra resources (`process.resourcesPath`). Those folders are the runtime sources, `requirements.txt`, and the schemas and presets the exporters read. A virtualenv, model weights, work folders, and export dumps are not in the exe. A saved tree-exporter folder or Rock script folder still wins.
- **ComfyUI is optional.** Leave it blank if you do not use it. MOSS weights can download into the folder you set under Settings, or into a ComfyUI `models` folder when that path is set.
- **Python** is required for texture generation. The app does not ship a torch environment. Settings → **Set up Python environment** looks for Python 3.12, creates a venv under `%APPDATA%\Rock Studio\texgen-venv`, and installs `texgen/requirements.txt` from the CUDA 12.8 wheel index. **Use existing Python** points at a `python.exe` you already have. A Python path already saved in config is not replaced.

## Install

### Portable exe

When a Release is published, download `TimberlineStudio-<version>-portable.exe`. The filename comes from `package.json` (`TimberlineStudio-${version}-portable.exe`). The version in this tree is **1.0.0**. v1.0 is unsigned. See [Windows SmartScreen](#windows-smartscreen).

Settings are stored in `%APPDATA%\Rock Studio\config.json`. The folder name is the original app id; the window title is Timberline Studio.

### From source

```bash
npm install
npm run dev
```

`npm run dev` starts the Vite renderer on `http://127.0.0.1:5173` and launches Electron against it.

```bash
npm run dist
```

writes `release/TimberlineStudio-<version>-portable.exe`. Packaging needs a Windows build of Electron.

Copy `.env.example` to `.env` only if you want machine paths in the environment. `.env` is gitignored. A blank line means that tool is unset.

## First run

1. Open **Settings** from the projects page.
2. **Projects library root.** A new install uses `Documents\Timberline Studio` until you pick a folder. If a library was already saved, that folder is kept. An existing `Rock Projects` folder is kept only when it already has projects. A `library.json` with no projects and no project folders does not replace Documents. Nothing is moved when you later set a content pack.
3. **Downloaded weights folder.** Suggested location is under the app data directory (`models`). The folder is created when a download starts. Weights are not in the app.
4. **Texture Models.** Download the models you will use. A single-file entry with a pinned SHA-256 is kept only when the digest matches. Multi-file snapshot repos (SD 1.5, Klein, and the SD helpers) are fetched by the texture service into its models folder. Cancel leaves a partial file so the next download can resume.
5. **Blender**, if you export meshes. Rock, tree, shrub, and deadwood scripts ship with the app. **Transport Fever 3** is optional. The app will not write into the game directory.
6. **Python**, if you generate textures. Use **Set up Python environment**, or **Use existing Python** if you already have one. A path you already saved is left alone.
7. **New TF3 mod**, if you do not have a mod yet. Settings asks for a folder, a name, an author, and a prefix, then writes `mod.json`, `mod.lua`, `strings.lua`, and `content/terrain/materials` plus `content/assets/vegetation`.

The projects page says when weights are still missing and links to Settings.

## Quick start: a surface texture in a TF3 mod

Full steps, including what the files are named and what you copy, are in [docs/guide/surface-to-tf3.md](docs/guide/surface-to-tf3.md). Short version:

1. **New Project.** The empty-library hint suggests the name Terrain. Create, then open it.
2. Open **Textures → Generator → Surface.** Pick a model that has finished downloading. Write a prompt (or use the prompt assistant). **Generate.**
3. The preview stays in the app. **Save to library** (Ctrl+S) stores a texture set under `{library}/Textures/`.
4. **Export ground** writes a pack under the collection `exports/` folder, or under `{library}/texgen/exports/` when no collection is open. It does not modify the mod.
   - **Existing slot:** the slot must already exist as `content/terrain/materials/<slot>/<slot>.tmat.lua` in the materials folder Settings or a content pack points at. The pack is `exports/<slot>_pack/content/terrain/materials/<slot>/` with three 1024 DDS files (11 mip levels) and a `.tmat.lua` whose three `detail*` lines and `detailSize` were replaced. `detailSize` is `1 / <metres>` from the biome tile slider (2–64). With no slider value it stays `1 / 12`.
   - **New name:** `exports/<name>/` with a stub `.tmat.lua`. The description says Timberline Studio. The category follows the surface (`rock`, `sand`, `grass`, or `dirt`).
5. Read `INSTALL.txt` in the pack. Copy `content/terrain/materials/<slot>/` over the same folder in a mod you own, after backing up the old folder. For a new name, place the folder at `content/terrain/materials/<name>/` yourself.
6. Bump `revision` in `mod.json` before you upload a changed mod. **Scan pack** in the Menu checks that, along with names, materials, paths, normals, categories, and the 500 MB size limit. You can create the mod folder from Settings → New TF3 mod if you do not have one yet.

Trees, shrubs, and grass cards: [docs/guide/foliage-to-tf3.md](docs/guide/foliage-to-tf3.md).

## Content packs

Settings → Paths → **Content pack** can point at a folder that contains `pack.json`. Leave it empty for the public defaults (`tl_`, no bundled textures). Setting it does not move projects or the library.

```json
{
  "id": "mypack",
  "name": "My pack",
  "exportPrefix": "mypack_",
  "projectName": "Terrain",
  "collectionName": "Main",
  "styleSuffix": "photorealistic natural environment",
  "grassFile": "grass.json",
  "tablesDir": "tables",
  "treeTextures": "textures/trees",
  "modRoot": "D:/mods/my-mod",
  "installedRoot": "D:/mods/staging/my-mod",
  "installedMaterials": "D:/mods/my-mod/content/terrain/materials",
  "rockProof": "D:/tools/rock_exporter",
  "bushRefs": "bush_refs",
  "kleinRefs": "klein_refs",
  "backupDir": "D:/backups/my-mod",
  "textureIdPrefix": "mypack"
}
```

Paths may be absolute, or relative to the pack folder. `grass.json` (or `grassPresets` inside `pack.json`) adds grass presets. `tables/tf3MenuOrders.json` supplies Fix-pack menu orders; without that file the app keeps the empty tables shipped in `electron/`. The same folder may include `tf3MetadataTemplates.json` and `tf3LodFarEnds.json`.

`prompts.json` (or `promptsFile`) replaces built-in generator prompts. The Pacific Northwest restore script writes the regional bark, cedar, fir, and salal prompts there, plus `foliage/salal.json` and a plant-picker entry, so those show up only while the pack is loaded. `modRoot`, `installedRoot`, and `installedMaterials` are read when listing existing ground or grass slots. The app still refuses to write inside those folders, inside the TF3 game directory, or inside a `staging_area` path.

Do not commit a `packs/` directory. Textures in a pack stay under the pack author’s licence.

## Naming

| Asset | Default name |
|---|---|
| Rocks | `tl_rock_<type>_<shape>_<size>_NN` (the active prefix replaces `tl_`) |
| Trees | `SpeciesName_mature_NN`, `…_young_NN`, or `…_oldgrowth_NN`, from the species label. A collection prefix replaces that. |
| Deadwood | `tl_log_…`, `tl_snag_…`, or `tl_driftwood_NN` |
| Shrubs | Display name with spaces removed, then `_NN` (`Salmonberry_01`, `Fern_01`). The `tl_` prefix is not added to the folder. It is applied to `tf3` category strings (`tl_fl_…`, `tl_sp_…`, `tl_flora`). |
| Grass presets | `tl_grass_lush`, `tl_grass_wetland`, `tl_grass_meadow`, `tl_grass_dry` |

`NN` is the next free two-digit number. Export does not overwrite an existing pack unless you confirm an update; a replaced pack is moved to `exports/.overwritten/`.

Tree names do not automatically gain the `tl_` prefix. Rock, deadwood, and shrub catalog ids do.

## Troubleshooting

- **Model will not load.** MOSS refuses when the load would pass 80% of system RAM. Unload the other model, or free RAM. One model family is resident at a time. The log is `%APPDATA%\Rock Studio\logs\texgen.log`.
- **Download deleted or rejected.** A pinned SHA-256 did not match. The file is not kept. Check [docs/REDISTRIBUTION.md](docs/REDISTRIBUTION.md) and retry from Settings.
- **Texture generation never starts.** Settings → Python is empty. Choose Set up Python environment (Python 3.12) or Use existing Python. The log is `%APPDATA%\Rock Studio\logs\texgen.log`.
- **Export ground says the slot is not an existing ground slot.** Slot export only replaces a `.tmat.lua` that is already in the materials directory. It never adds a material. Use a new name for a material that does not exist yet.
- **Grass slot export rejects the name.** The slot must already exist and its name must start with the active prefix (`tl_` unless a content pack sets another, such as `pnw_`) followed by letters, digits, and underscores. Standalone grass export (`exports/<name>/<name>.grass.lua`) does not use that pattern.
- **Rock export is off.** `export_rock.py` was not found in the app resources or in the Rock script folder you set. Point Settings at a folder that contains the script, or reinstall so `rock_exporter/` is in the app resources. A saved folder is used as-is.
- **Blender failed.** Set `blender.exe` in Settings. Tree export prints one `@@JSON@@` line; `ok: false` means the pack was not committed. The manifest’s `checks` are the pass/fail record for a pack that did write.
- **Fix pack will not write.** It runs only when it can read the process list and Transport Fever 3 and the Model Editor are closed. It requires a backup folder and an explicit confirm. Plan first (no `--apply`).
- **Scan pack says the revision is stale.** Files changed since the recorded revision and `mod.json` was not incremented. Bump `revision` before upload. The size limit is 500 MB (decimal); 450 MB warns.
- **The game did not change after Export.** That is the intended result. Copy the pack using `INSTALL.txt`, or import the FBX pack in the Model Editor.

## For agents

[skills/timberline-tf3/SKILL.md](skills/timberline-tf3/SKILL.md) describes the folders this app writes, `mod.json`, materials, LODs, prefixes, Fix-pack tables, content packs, and the headless commands an agent can run.

## Code signing policy

Status: **pending**. Signed builds are planned. v1.0 ships unsigned. The same page is [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).

Free code signing provided by SignPath.io, certificate by SignPath Foundation.

That sentence is the attribution SignPath requires. It describes the certificate this project intends to use. It is not a claim that this exe is signed. After SignPath Foundation approves the project, GitHub Actions can submit the tag build. The signing step in `.github/workflows/release.yml` stays commented out until then.

| Role | Who |
|---|---|
| Committers | Darcy Allen (GitHub [darcyallen-tech](https://github.com/darcyallen-tech)) |
| Reviewers | Darcy Allen (GitHub [darcyallen-tech](https://github.com/darcyallen-tech)) |
| Approvers | Darcy Allen (GitHub [darcyallen-tech](https://github.com/darcyallen-tech)) |

Approvers are the only people who may approve a signing request. Committers can push. Reviewers check the tag and the workflow run before that approval.

### Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

Model downloads come from Hugging Face only when the user asks. **Set up Python environment** downloads packages only when the user chooses it. The app does not send telemetry.

### Windows SmartScreen

v1.0 is unsigned. Windows may show "Windows protected your PC" when you open the portable exe. If you trust the download, choose **More info**, then **Run anyway**. A later signed build can still warn until the SignPath Foundation certificate has a reputation.

### Uninstall

The portable exe is not listed under Windows Settings → Apps.

1. Delete `TimberlineStudio-<version>-portable.exe`.
2. Delete `%APPDATA%\Rock Studio`. Settings and logs are there, and so is the optional Python environment at `%APPDATA%\Rock Studio\texgen-venv`.
3. Delete the library folder only if you do not want the projects. A new install uses `Documents\Timberline Studio`. A folder you chose in Settings, or a `Rock Projects` library the app kept, remains until you delete it.

## Support

If this tool saves you time, you can leave a tip:

[PayPal](https://www.paypal.com/donate/?business=B8KD4347C4F9L&no_recurring=0&currency_code=CAD)

## Licence

The application source is [MIT](LICENSE), copyright Darcy Allen, 2026.

Model weights are separate. Several are use-restricted (CreativeML Open RAIL-M and Open RAIL++-M) and must not be bundled. Apache-2.0 weights (MOSS, Qwen, FLUX.2 [klein] 4B, IP-Adapter, the small VAE) may be redistributed with their notices; this project still downloads them instead of committing them. FLUX.2-dev is non-commercial and is not used. The full table is [docs/REDISTRIBUTION.md](docs/REDISTRIBUTION.md). Package notices are in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Public-release notes are in [CHANGELOG.md](CHANGELOG.md).
