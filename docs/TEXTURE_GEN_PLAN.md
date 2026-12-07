# Tileable PBR texture generator - plan (prepare only, nothing built or downloaded)

Status: plan, 2026-10-27. Nothing large downloaded. Every download below needs Darcy's approval first.

## 1. What is on the PC (checked 2026-10-27)
- GPU: NVIDIA GeForce RTX 5070 Ti (Blackwell), 16303 MiB VRAM, ~3.6 GB in use at idle. Driver 617.42, CUDA UMD 13.4.
- Python: 3.14 (default `python`), 3.12 (`py -3.12`), uv CPython 3.13. **No torch in any of them.** numpy 2.5.1, pillow 12.3, onnxruntime 1.29 (CPU) are on 3.14.
- A separate ComfyUI install may exist on the machine, but this tool does **not** assume one.
- RTX 50 (sm_120) needs torch built for CUDA 12.8 or newer (cu128+ wheels). Use Python 3.12 in its own venv (3.14 torch wheels are not reliable yet).

## 2. Model choice (light, local, low VRAM)
- **Base: Stable Diffusion 1.5-class checkpoint, fp16 safetensors** (single file ~2.0 GB). Runs at 512 px in ~3-4 GB VRAM with fp16 + attention slicing + VAE tiling, so it fits beside the app and Blender. Target peak < 6 GB.
- Optional speed-up: **LCM-LoRA for SD 1.5** (~135 MB), 4-8 steps instead of 25-30.
- Runtime: `diffusers` + `transformers` + `safetensors` + `torch` cu128 in a venv at `rock-studio\texgen\.venv` (outside the app bundle, outside the PNW mod).
- Not chosen: SDXL (7 GB, 8-10 GB VRAM), Flux (far too heavy), ComfyUI (excluded).

### Downloads to approve (nothing fetched yet)
| Item | Size (approx.) |
|---|---|
| torch + torchvision cu128 wheels (Python 3.12) | ~3.0 GB |
| diffusers, transformers, accelerate, safetensors | ~60 MB |
| SD 1.5 fp16 checkpoint (`v1-5-pruned-emaonly-fp16.safetensors` or a texture fine-tune of the same size) | ~2.0 GB |
| CLIP tokenizer/config files | < 5 MB |
| LCM-LoRA SD 1.5 (optional) | ~135 MB |
| rembg/u2net or BiRefNet-lite ONNX for alpha cleanup (optional, runs on the onnxruntime already installed) | 45-180 MB |
| **Total** | **~5.2-5.4 GB** |

## 3. How seamless tiling is done
1. **Circular padding**: before sampling, set `padding_mode = 'circular'` on every `Conv2d` in the UNet **and** the VAE decoder. The latent wraps around, so the left/right and top/bottom edges are generated as neighbours. No post-blend needed in the common case.
2. Generate at 512 (optionally 768 with VAE tiling), upscale to 1024/2048 with a wrap-aware upscale (pad by wrap, resize, crop).
3. **Seam CHECK (seam score)**: shift the image by half (offset W/2, H/2) and measure
   - edge mismatch: mean abs difference between column 0 and column W-1 (and row 0 / H-1), compared with the median neighbour difference inside the image (ratio, 1.0 = invisible seam);
   - gradient spike on the centre cross of the offset image vs the rest;
   - colour drift: mean colour of a 16 px strip on each edge vs the opposite edge (delta E), plus a low-frequency luminance gradient across the tile.
   Pass if ratio <= 1.3 and delta E <= 2. Shown as a pass/fail check, same style as the grass Checks.
4. **FIX (Make tileable)** for textures that fail (including imported photos): offset by half, then either
   - blend: cross-fade a feathered band (default 12% of size) with the mirrored/wrapped copy, using a min-error cut so features are not ghosted, or
   - inpaint: mask the centre cross (band width slider) and re-generate only that band with the same model under circular padding (img2img/inpaint, strength 0.4-0.6),
   then shift back, remove low-frequency drift (high-pass flatten of a very blurred copy), and re-run the seam check.
5. Then the existing **"Generate from albedo"** step makes the normal and MGA maps; those use wrap sampling at the edges so they stay seamless too.

## 4. UI (Night Steel tokens only)
Lives as a "Generate" mode inside the Textures workspace; panels, buttons, hairlines and accents use the existing tokens (well, hairline, ash, mist, sap-light, brass). No new colours.
- **Big 3x3 tiled preview** of the current texture, with a toggle to a **flat ground patch** (the texture on the preview ground plane under the same light).
- **Seam overlay** toggle on the 3x3 preview: highlights mismatched edges (brass for a fail, nothing drawn for a pass). **Make tileable** button beside it fixes the seams (section 3.4) and refreshes the preview and the seam score.
- **Presets**: ground, beach sand, cobble, bark, rock, moss (also used for grass-ground underlays). Each preset = prompt + negative prompt + scale/tint defaults.
- **A few sliders**: scale, tint, roughness, variation. **Advanced** (collapsed): steps, CFG, seed, resolution, sampler, LCM on/off, blend band width, inpaint strength, VRAM mode.
- **Map strip**: albedo / normal / roughness / alpha thumbnails; clicking one swaps the big preview to that map.
- **Reroll** keeps all settings and only changes the seed; **pinned recent variations** (up to ~6) sit in a row to compare and restore.
- **One Export button** using the same naming and destination flow as the grass export (ExportConfirm, exports/<name>/, existing names, an overwrite moves the old folder to exports/.overwritten, nothing is written into the PNW mod).
- Status line shows peak VRAM of the last run (from torch.cuda.max_memory_allocated, cross-checked with nvidia-smi).

## 5. Use for grass / cobble / sand
- Ground under grass: the "ground" and "moss" presets make the soil/litter textures that sit under the Foliage > Grass layers (Coast, Cariboo, Kootenay, Okanagan tints).
- Cobble: "cobble" preset, higher normal strength in Generate from albedo, AO from height.
- Beach sand: "beach sand" preset, low variation, fine scale, low roughness variance (wet/dry toggle as a tint).
- Grass sprite textures themselves stay procedural (grassBuild.cjs). The generator only makes tileable ground/bark/rock surfaces.

## 6. Export formats
- **Grass textures only** (the existing grass export, not this tool): BC3 albedo_opacity, BC5 normal, BC1 translucency + metal_gloss_ao, full mips, edge bleed under the alpha.
- **Ground / terrain material format (Modder's spec)**: three 1024x1024 DDS textures, DX10 header, full mipmaps (11 levels, 1024 -> 1):
  - `<name>_albedo.dds` - BC1, no alpha.
  - `<name>_metal_gloss_ao_h.dds` - BC3, four channels: metal / gloss / AO in RGB, **height in the alpha channel**.
  - `<name>_nrml.dds` - BC5.
  - The material file references them as `detailColorTexture`, `detailMetalGlossAoHTexture` and `detailNormalTexture`, and reuses vanilla's shared overlay (no custom overlay texture).
  - `detailSize = 1/12`: one tile covers 12 m, so seams and repetition are judged at that scale (preview the 3x3 at 36 m across).
- **"Generate from albedo" must add a height channel** for the packed `_metal_gloss_ao_h` map (height into alpha), not only normal + MGA.
- The export writes a **ground slot pack the same way as the grass export** (overwrite an existing slot, pack under exports/, nothing written into the mod, texture paths validated).
- Seamless tiling and full mips stay requirements (Tester's spec).

## 7. Foliage alpha cleanup tool
Applies **only to grass and foliage** (cut-out sprite sources, photos or generated images, before they go into an atlas); ground textures have no alpha cleanup:
- **Background removal**: colour-key / luminance threshold for plain backgrounds; optional small ONNX matting model (u2net or BiRefNet-lite) on the existing CPU onnxruntime for photos. Slider: background removal strength.
- **Denoise**: remove isolated alpha specks (connected components smaller than N px), fill pinholes, then a light median on alpha. Slider: noise.
- **Edge softness**: alpha blur (sigma) + falloff curve tuned for the TF3 0.5 alpha cut (same curve as grass: a' = 1-(1-a)^k). Slider: edge softness.
- **Colour bleed** under transparent pixels (nearest-visible-colour fill like grassBuild's per-cell bleed), so there is no dark halo at the cut or in the mips.
- UI: a **before/after slider over a checkerboard**, with the three sliders above and a Checks row (specks, halo, bleed).

## 8. What Tester will check
- Peak VRAM via `nvidia-smi` during a run (target < 6 GB; 512 px, fp16).
- Seam check **passes** a texture that tiles and **flags** a deliberately seamed one; Make tileable turns the fail into a pass.
- No colour drift across tile edges (delta E on opposite edges <= 2, no low-frequency gradient over the 3x3 preview).
- Alpha cleanup leaves no specks or halos, and colour is bled under the transparent pixels.
- Ground maps: seamless at every mip (judged at the 12 m tile), 11-level mip chain, BC1 albedo / BC3 metal_gloss_ao_h / BC5 nrml at 1024.

## 9. jamestiotio/solvent - evaluated, not a fit
- "[WIP] AI-Assisted Texture Generation Toolkit in Blender": a Blender add-on wrapping Stable Diffusion v1.4 (diffusers, model as a git submodule). Last push 2022-09-18, 0 stars, GPL-2.0.
- Not a fit: it runs inside Blender (we don't run headless Blender for this, and the app is Electron), it's unmaintained and pinned to old diffusers/SD 1.4, and the GPL-2.0 licence would complicate bundling code. Its idea (SD + seamless tiling for textures) matches this plan, so we use the same approach (circular padding) in our own small Python sidecar and copy none of its code.

## 10. Build outline (later, after approval)
1. `texgen/` Python sidecar (venv, Python 3.12): `gen.py` (txt2img + circular padding), `tile.py` (seam score, make-tileable), `alpha.py` (cleanup). JSON over stdin/stdout, launched by electron main on demand. The model loads lazily and unloads when idle.
2. IPC `texgen:*` in main.cjs, UI as in section 4, export via the grass-style ExportConfirm flow.
3. Tests: `scripts/test-texgen-tile.py` (synthetic tiling vs seamed images, drift), alpha fixtures (specks, halos).
