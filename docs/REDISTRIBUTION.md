# Redistribution

The app licence is **MIT** (`LICENSE`), copyright Darcy Allen, 2026. Darcy confirmed that choice. Nothing in `package.json` forces a different app licence. Model weights are not part of that grant.

Weights are not committed. Single-file entries in `shared/model-manifest.json` carry the SHA-256 published by Hugging Face (the LFS oid, or the hash of the bytes from the official resolve URL for small git files). A download is kept only when that digest matches. Multi-file snapshot repos are still fetched by the texture service into `texgen/models`.

| Name | Source | Licence | Redistribute? | Action |
|---|---|---|---|---|
| Stable Diffusion 1.5 fp16 diffusers | https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5 | CreativeML Open RAIL-M | No | Download. Use-restricted. Do not bundle. |
| SD 1.5 inpaint | https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-inpainting | CreativeML Open RAIL-M | No | Download. Same restriction. Do not bundle. |
| LCM-LoRA SD 1.5 | https://huggingface.co/latent-consistency/lcm-lora-sdv1-5 | Open RAIL++-M | No | Download. Use-restricted. Do not bundle. |
| ControlNet scribble SD 1.5 | https://huggingface.co/lllyasviel/sd-controlnet-scribble | CreativeML OpenRAIL M (`license: openrail` on the model card; the README names that licence) | No | Download `diffusion_pytorch_model.safetensors` (SHA-256 `7cd97de1d493067965a77197d935ac38ead6af9d8174e0012f78de8d534a7762`, 1,445,157,124 bytes). That repo does not publish a separate fp16 file. Do not bundle. |
| IP-Adapter SD 1.5 | https://huggingface.co/h94/IP-Adapter/blob/main/models/ip-adapter_sd15.safetensors | Apache-2.0 (model card `license: apache-2.0`, which covers this file) | Yes, with the Apache-2.0 notice | Download, do not bundle. SHA-256 `289b45f16d043d0bf542e45831f971dcdaabe18b656f11e86d9dfba7e9ee3369`, 44,642,768 bytes. |
| IP-Adapter image encoder | https://huggingface.co/h94/IP-Adapter/blob/main/models/image_encoder/model.safetensors | Apache-2.0 on the IP-Adapter repo. Upstream OpenCLIP ViT-H-14 is MIT: https://huggingface.co/laion/CLIP-ViT-H-14-laion2B-s32B-b79K | Yes, with the Apache-2.0 and MIT notices | Download, do not bundle. SHA-256 `6ca9667da1ca9e0b0f75e46bb030f7e011f44f86cbfb8d5a36590fcd7507b030`, 2,528,373,448 bytes. |
| FLUX.2 [klein] 4B | https://huggingface.co/black-forest-labs/FLUX.2-klein-4B | Apache-2.0 | Yes, with the Apache-2.0 notice | Download, about 16 GB. Do not commit it. |
| FLUX.2-dev | https://huggingface.co/black-forest-labs/FLUX.2-dev | FLUX Non-Commercial License (`license_name: flux-non-commercial-license`) | No | Do not download and do not bundle. The app does not use this repo. |
| Qwen3.5-9B text encoder (W4A8 GPTQ) | https://huggingface.co/Comfy-Org/MOSS-Image/blob/main/text_encoders/qwen3.5_9b_w4a8_gptq.safetensors | Apache-2.0. Upstream https://huggingface.co/Qwen/Qwen3.5-9B ships an Apache-2.0 `LICENSE`. The Comfy-Org pack card is also `apache-2.0`. | Yes, with the Apache-2.0 notice | Download, do not bundle. 7,343,591,088 bytes. SHA-256 `4cc6a1543ad2061806da46f35f90cadb4801dcba246c44782cf42ec0feb6407c`. |
| Qwen3.5-9B tokenizer files | https://huggingface.co/Qwen/Qwen3.5-9B (`tokenizer.json`, `tokenizer_config.json`, `config.json`, `vocab.json`, `merges.txt`) | Apache-2.0 | Yes, with the Apache-2.0 notice | Download into `text_encoders/qwen3.5_9b_tokenizer/`. The Comfy-Org pack does not include this folder. Digests are in `shared/model-manifest.json`. Do not bundle. |
| MOSS-Image INT8 DiT | https://huggingface.co/Comfy-Org/MOSS-Image/blob/main/diffusion_models/moss_image_sft_int8_convrot.safetensors | Apache-2.0. Upstream https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT is Apache-2.0. | Yes, with the Apache-2.0 notice | Download, do not bundle. 5,413,698,958 bytes. SHA-256 `b4d1475bc7eeffd7b809e82ea13a1fba1fb85c4e18365af3813722faa5c0fe4f`. |
| FLUX.2 small VAE (MOSS pack) | https://huggingface.co/Comfy-Org/MOSS-Image/blob/main/vae/flux2-vae_small.safetensors | Apache-2.0. OpenMOSS describes this as the FLUX.2 small decoder bundled with the Apache-2.0 model. | Yes, with the Apache-2.0 notice | Download, do not bundle. 249,521,340 bytes. SHA-256 `d8d52ba036475f5fb07c8b435e176d3d97ebfa82f0d1a1c317f9cc1e25bd013b`. This file is not the FLUX.2-dev VAE. |
| MOSS-Image 8-step DMD LoRA | https://huggingface.co/lodestones/MOSS-Image-SFT-8-steps-dmd/blob/main/lora.safetensors | Apache-2.0 | Yes, with the Apache-2.0 notice | Optional download. 1,189,176,800 bytes. SHA-256 `4abb14e39c1a59018907581e609f43616ec6810126144ec2b1d2e6f8969628fe`. Do not bundle. |
| App icon, wordmark, silhouette PNGs, Klein shape refs | this repository (`build/icon.png`, `src/assets`, `texgen/silhouettes`, `texgen/klein/refs`) | MIT | Yes | Bundle. Darcy Allen confirmed these are his to publish. |
| Test FBX fixture | `scripts/fixtures/fbx_staging_lod2.fbx` | Project test data | Not in the portable build | Keep for tests only. |
| Content pack textures | a local `packs/` folder, gitignored | The pack author's licence | No, unless that pack says so | Never commit `packs/`. |

Red flags

- CreativeML Open RAIL-M, CreativeML OpenRAIL M, and Open RAIL++-M restrict use. SD 1.5, its inpaint weights, the LCM LoRA, and ControlNet scribble stay out of the git repo and out of the app bundle.
- FLUX.2-dev is non-commercial. Do not point a download at it. FLUX.2 [klein] 4B is the Apache-2.0 model the app lists.
- Apache-2.0 files (Qwen, MOSS, the small VAE, IP-Adapter, Klein) may be redistributed if the Apache notice stays with them. They are still downloaded rather than committed, because of size.
- The IP-Adapter image encoder's upstream OpenCLIP weights are MIT. Keep that notice with the file.
