# Contributing

Timberline Studio is MIT licensed. See [LICENSE](LICENSE). Model weights are not part of that grant ([docs/REDISTRIBUTION.md](docs/REDISTRIBUTION.md)).

## Setup

Windows, Node.js, and npm. `npm install`, then `npm run dev`. Texture generation needs the Python environment described in the README. Mesh export needs Blender on your machine.

Do not commit `packs/`, `.env`, model weights, or a personal library. Paths belong in Settings or in `.env` (copied from `.env.example`).

## Changes

- Match the behaviour the code already has. The export contracts are `shared/EXPORT_CONTRACT.md`, `tree_exporter/TREE_EXPORT_CONTRACT.md`, and `electron/texgen.cjs` / `electron/grassBuild.cjs`.
- Keep exports out of the game directory and out of `staging_area`. The write guards in `electron/texgen.cjs` and `electron/main.cjs` are intentional.
- A content pack is optional. The public default prefix stays `tl_` when no pack is loaded. Do not put regional textures back into the repository.
- `package.json` version bumps are a separate change. Do not mix a version bump into an unrelated patch.
- User-facing docs that describe export paths should be updated in the same change when those paths change. The public pages are `README.md`, `docs/guide/`, and `skills/timberline-tf3/SKILL.md`.

## Checks

Run the script that covers the area you touched. Examples:

```bash
npm run test-app-paths
npm run test-model-download
npm run test-biomes
npm run test-scan-pack
npm run typecheck
```

`npm test` is not a single suite. The script names are in `package.json`. Some tests expect Blender or a Python venv and will not run in a bare checkout.

## Publishing

The public repository is https://github.com/darcyallen-tech/timberline-studio. It was cut with the steps in [docs/PUBLISHING.md](docs/PUBLISHING.md): a new repository and one squashed commit. That procedure does not rewrite private history.

## Conduct

Issues and pull requests are for the tool: bugs, export mismatches, and docs. Do not send personal paths, Steam ids, or unpublished mod files.
