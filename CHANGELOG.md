# Changelog

Public-release notes for Timberline Studio. Older internal bumps are not listed one by one. The version field in `package.json` is **1.0.0**.

## 1.0.0

First public release. The source repository is https://github.com/darcyallen-tech/timberline-studio. The Windows portable exe is unsigned. Signed builds follow SignPath Foundation approval.

- A `library.json` with no projects and no project folders is not a legacy library. A fresh profile uses `Documents\Timberline Studio` instead of adopting an empty `Rock Projects` folder. A folder that still has a project directory, or a `library.json` that names a project, is kept.
- The portable exe no longer packs a virtualenv, model weights, work or output folders, caches, logs, or exporter dumps. The 0.1.105 exe was 990,386,402 bytes. `tree_exporter` and `rock_exporter` were copied with `**/*` (only `__pycache__` and `*.pyc` left out). electron-builder packages the working tree, not git, so gitignored files in those folders were included: export dumps, backups, `examples_out`, `_v288`, `texgen_bush_refs`, and any `.venv` or weight file placed there. The old texgen filter did not select `.venv` or `models/*.safetensors`; it did select every PNG under `output/` and the test scripts. No unpacked asar from that build is in this tree. The 0.1.104 exe, before the extra resources, was 75,958,798 bytes. What ships now is 1,970,342 bytes of runtime Python, `requirements.txt`, schemas, presets, and the silhouette and Klein reference images (about 728 KB after LZMA). The expected portable exe is about 77 MB: 76,686,942 bytes for the 0.1.104 exe plus that payload, and a little more for application code added since that build. `npm run dist` runs `scripts/test-extra-resources.cjs` first and fails if a filter would ship `.venv`, `*.safetensors`, `*.ckpt`, `*.pt`, or the same kind of file.
- GitHub Actions (`.github/workflows/release.yml`) builds the portable exe on `windows-latest` from a `v*` tag, uploads it as a workflow artifact, and attaches it to a draft release. No signing secret is configured. electron-builder skips signing when no certificate is present. The SignPath submit step is commented out until the foundation approves the project.
- Code signing policy, privacy statement, Windows SmartScreen note for the unsigned v1.0 exe, and uninstall instructions are in the README and `docs/CODE_SIGNING.md`. Publishing steps are in `docs/PUBLISHING.md`: public orphan commit, MFA, `v1.0.0` tag, CI draft release, publish, then the SignPath application.

Public-install behaviour included in 1.0.0:

- The portable build ships `tree_exporter`, `rock_exporter`, and the texgen Python sources as extra resources and resolves them from `process.resourcesPath`. A saved `treeExporterRoot`, Rock script folder, or `pythonPath` still wins.
- Settings can set up a Python 3.12 venv in app data from `texgen/requirements.txt` (CUDA 12.8 torch index), with progress and plain-sentence errors, or use an existing Python. A saved Python path is not replaced.
- Grass slot replacement accepts the active prefix (`tl_` by default, the pack prefix when a pack is loaded).
- Fix pack uses a built-in species-to-category map, including fan palm, when the public tables are empty or do not name the folder. Palms are not classified as ground.
- Ground export writes `detailSize` from the biome tile slider (2–64 m). With no slider value it stays `1 / 12`.
- A new ground stub says Timberline Studio. Its category follows the surface.
- Built-in generator prompts are generic North American. Pacific Northwest prompts, the salal card, and the salal foliage preset live in the PNW content pack (`scripts/pnw-pack-*`, restored by `scripts/restore-pnw-pack.mjs`).
- Rock mesh export ships in `rock_exporter/` and is on by default. A saved Rock script folder, `TIMBERLINE_ROCK_EXPORT`, or a content pack `rockProof` still wins. The off message remains only when `export_rock.py` is missing.
- Settings can create a new TF3 mod (`mod.json`, `mod.lua`, `strings.lua`, and the content folders exporters expect).
- Weight checksums are stored in app data, keyed by path, size, and mtime, so a restart does not report them as unchecked.
- Choosing MOSS shows whether the Prompt Rewriter is off or on.

## 0.1.104

Documentation for the public repository, written against main `d2260b3`, plus the public-tree work that landed after the 0.1.103 version stamp.

- README, a surface-to-mod guide, a foliage and tree guide, a TF3 agent skill (`skills/timberline-tf3/SKILL.md`), and this changelog.
- Configurable paths for Blender, ComfyUI, Transport Fever 3, Python, weights, and the library. Hard-coded personal paths and a Steam user id were removed from the working tree. History was not rewritten.
- First-run weight downloads. Single-file entries in `shared/model-manifest.json` are kept only when the pinned SHA-256 matches. Snapshot repos are still fetched by the texture service.
- MIT licence, `THIRD_PARTY_NOTICES`, `docs/REDISTRIBUTION.md`, and `docs/PUBLISHING.md` (the public repo is a new repository and one squashed commit).
- Settings: one model list with download progress, Paths grouped, export hints that follow the library, and cached weight checksums.

## 0.1.103

- Public defaults. New projects use generic names and the export prefix `tl_`. Regional textures, extra grass presets, and a private mod path belong in an optional content pack (`packs/<name>/pack.json`), which is not part of the app.
- Fix-pack menu, LOD, and metadata tables ship empty. A loaded content pack can supply `tf3MenuOrders.json`, `tf3LodFarEnds.json`, and `tf3MetadataTemplates.json`. Foliage category tokens use `tl_fl_` and `tl_flora` unless the pack prefix replaces them.
- Fan palm (`fan_palm`): a slender trunk, palmate cards, an optional dead-frond skirt, and the same LOD2 impostor billboard as the other trees.
- An existing library is kept when `libraryRoot` is unset. Only a machine with no saved library and no legacy library opens `Documents/Timberline Studio`.

## Already in this line

These behaviours were in the app before the public-release commits. They are the contract the guides describe.

- Local texture models: MOSS-Image, FLUX.2 [klein] 4B, and Stable Diffusion 1.5, with seam and tile checks on surfaces and alpha cleanup on foliage cards.
- Biome collections per project, a 3D preview, tile size in metres, and a manifest that does not install mod files.
- Tree, shrub, rock, and deadwood FBX packs for the TF3 Model Editor, including a billboard LOD2 on trees and shrubs.
- Scan pack (read-only) and Fix pack (backup, game and Model Editor closed) for a mod folder you already have.
