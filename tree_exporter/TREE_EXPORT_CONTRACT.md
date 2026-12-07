# Tree → TF3 Model Editor export contract (v1)

One pack = one tree identity `{id}` (= `name`).

## Pack layout
```
{out}/{id}/
  {id}_lod0.fbx  {id}_lod1.fbx  {id}_lod2.fbx
  {id}_bark_alb.tga  {id}_bark_nrm.tga  {id}_bark_mga.tga
  {id}_leaf_alb.tga (RGBA, alpha = cutout)  {id}_leaf_nrm.tga  {id}_leaf_mga.tga
  {id}_impostor_alb.tga (RGBA)  {id}_impostor_nrm.tga  {id}_impostor_mga.tga   (LOD2 only)
  preview_front_silhouette.png  preview_side_silhouette.png  preview_34_colour.png
  preview_lod2_front_silhouette.png
  params.json  manifest.json
```

## Mesh / FBX
| Rule | Value |
|---|---|
| Files | One FBX per LOD |
| Units | Metres (`FBX_SCALE_UNITS`, unit scale 1.0) |
| Axes | Blender Z-up; FBX `axis_forward=-Z`, `axis_up=Y` (Model Editor "Blender" import) |
| Origin | Ground-centre XY = trunk axis at z=0. The lowest root-lobe point is z=0 |
| Buried skirt | Trunk and flare continue below z=0, flaring outward to `z = -sink_m`, closed with a cap. Same sink and origin on **every** LOD (LOD2 billboards also start at -sink) |
| Element name | `tree` in every LOD (no `_lodX`) |
| Meshes per LOD | 1 object. LOD0/1 have 2 material slots, LOD2 has 1 |
| Transforms | Identity, baked into the vertices |

## Materials
| Slot | Name | Textures |
|---|---|---|
| Bark (LOD0, LOD1) | `{id}_bark\|PN` | `_bark_alb/_nrm/_mga` (tiles in U and V) |
| Foliage (LOD0, LOD1) | `{id}_leaf\|TN` (alpha-tested; **not** `\|L`) | `_leaf_alb` (alpha), `_leaf_nrm`, `_leaf_mga` |
| Impostor (LOD2) | `{id}_impostor\|TN` | `_impostor_*` (3 baked views in one square atlas) |

MGA: R = metal (0), G = gloss = 0.04 + 0.14·(1−roughness) (matte), B = AO. Normals are OpenGL style (+Y up).
TGAs are uncompressed with a bottom-left origin. The arrays are top-down (`img_pixels` pattern), and `save_tga` flips them.
The bark furrows exist only in the normal/AO maps (they are not modelled). Foliage cards have custom normals (65% radial from the crown axis) for soft crown lighting.

## Geometry rules (redcedar)
- Rule-based skeleton: about 1.15 limbs per metre of crown, golden-angle phyllotaxis, cone/spire crown profile, and J-hook limbs (droop, then the tip sweeps up).
- Trunk: 12 sides up to 3 m with 5-7 buttress lobes, 6 sides above, a 12→6 stitched transition. Limbs have 4 sides with 3 segments.
- Fork (`fork_chance`): 2-3 leaders. The top trunk ring is split into sectors plus a shared crotch vertex, so the Y is one continuous watertight mesh (no intersecting tubes).
- LOD0: spray cards (4-tri hexagon cut tight to the alpha, or a 2-tri quad at low budgets) pinned at `leaf_pivot`, oriented along growth with droop.
- LOD1: no limb tubes; merged clumps (2-tri quads, larger) on the same limb paths; trunk 8/4 sides. Target `tri_budget*lod_ratios[1]`.
- LOD2: 3 crossed billboards at 0/60/120°, each mapped to its own Cycles ortho render of LOD0. Hard limit: mesh data < 256 KB.

## Manifest checks
`lods.lodN.{tris, verts_est, mesh_bytes_est (48 B/vert + 12 B/tri), fbx_bytes, z_min, z_max}`, `sink_m`, `flare_radius_m`,
`bounds`, `materials`, `textures`, `files`, `params`, `blender`, plus `checks`:
- `lod2_under_256kb`: estimated mesh data **and** the FBX file are both < 256 KB.
- `black_in_uv_pct`: % of albedo samples (inside alpha for cutouts) with luminance < 0.03, sampled at the mesh UVs. Must be < 3.
- `same_sink_all_lods`: every LOD has z_min = −sink_m (±2 mm).
- `gloss`: G-channel mean/min/max per texture set.
- `vflip_check`: one entry per TGA, read **back from disk** and sampled at the LOD0 UVs (LOD2 UVs for the impostor). Cutout albedo: coverage alpha > 0.5 (≥ 0.30 leaf, ≥ 0.08 impostor). Others: rgb > 0.02 (≥ 97%). A texture also fails if the v-flipped image would cover the UVs better than the file as written. `vflip_all_pass` is the AND of all entries.


## Pass 2 additions
- Species `western_redcedar`: limbs_per_m 1.9 (~60 limbs at 35 m), each limb gets 4 drooping 2nd-order branchlets (card paths only, no tube); sprays pitched up/down, kept >=0.3 m above ground.
- Forks: leaders splay 10-25 deg from the crotch on an out-then-up curve; each leader carries its own sub-crown (limbs x1.25).
- Crown width: LOD0 is rebuilt (up to 6 iterations scaling limb reach) until the mean X/Y extent is within 1.5% of `crown_width`; `checks.crown_width_match` must be within +/-5%.
- LOD1: `<name>_clump|TN` material with `_clump_alb/_nrm/_mga.tga` baked top-down from a fan of real LOD0 spray cards; LOD1 cards are 4-tri hexagons of that atlas.
- Leaf pivot: UV space, u right, v up, v=0 at the stem end (`foliage.leaf_pivot.uv`, `foliage.clump_pivot.uv`). `checks.leaf_pivot_on_mesh` reads the real LOD0 mesh UVs at each card attach point and requires the attach point to sit at the stem end of the alpha.
- `checks.vflip_check` (per texture, read back from disk): alpha maps are compared against a mask rasterised from the mesh UV triangles of their LOD (containment as written >=0.90 and better than the v-flipped image by >=0.05); nrm/mga are high-pass correlated against their albedo/height source (>=0.3, margin >=0.1); full-coverage bark albedo and constant maps report `n/a` with a reason. `vflip_all_pass` = no `fail`.
- Previews also report cone fill (`*_cone_fill_pct`, `*_mid_upper_cone_fill_pct`) inside the ideal cone defined by crown_base/crown_width/height.

## v2.0 manifest notes for consumers (3D Asset Studio)
- `exporter` = `tree_exporter v2.0`. Overall success = top-level `ok`.
- `checks.vflip_check[<file>]` entries use `status` = `"pass" | "fail" | "n/a"` (no boolean `pass` key any more).
  `n/a` is NOT a failure. Use `checks.vflip_all_pass` (true unless any status == "fail").
- `materials` has 4 keys: `bark` (`<name>_bark|PN`), `leaf` (`<name>_leaf|TN`), `clump` (`<name>_clump|TN`),
  `impostor` (`<name>_impostor|TN`); per LOD: lod0 = [bark|PN, leaf|TN], lod1 = [bark|PN, clump|TN], lod2 = [impostor|TN].
- `checks.lod_height_match`: LOD1/LOD2 bounds top vs LOD0 within `tol_pct` (2%); `ok` bool.

## v2.1 additions (age_class, snag top, branch atlas)
- `exporter` = `tree_exporter v2.1`. All v2.0 keys/checks unchanged; `age_class: "mature"` reproduces v2.0 geometry.
- New params: `age_class` (`young|mature|old_growth`, default `mature`), `snag_top_chance` (null = preset),
  `branch_texture`, `branch_texture_nrm`, `branch_texture_mga` (null = v2.0). `fork_chance` default is now null (= preset; mature 0.15).
- Species table: `SPECIES[sp]["age_classes"][age]` overrides base keys. Presets fill only null params; explicit params win.
- Manifest top-level:
  - `age_class`: string.
  - `snag_top`: `{built: bool, chance, spikes: int, dead_length_m, live_crown_top_m, material: "<name>_bark|PN"}`.
  - `age_preset`: `{applied_to: [param keys taken from the preset], lower_crown_limbs_dropped: int}`.
  - `textures.bark_atlas`: null, or `{layout, pad_u, trunk_tiles_around, branch_texture}` when `branch_texture` is set;
    `textures.source.bark` is then `{trunk, branch}`.
- Snag spikes: bark-material tubes in LOD0 **and** LOD1 (LOD1 still has no live limb tubes); no foliage on them.
  Height stays `height_m` (spikes reach the top); `crown_width_built_m` and the preview cone use the live crown.
- `skeleton.limbs` counts live limbs only (snag spikes are in `snag_top.spikes`).
- Bark atlas: same `<name>_bark_alb/_nrm/_mga.tga` names and size; trunk UVs u in [0.01,0.49] (1 tile around, v scaled for
  square texels), limb/snag UVs u in [0.51,0.99]. Material count unchanged (lod0 = [bark|PN, leaf|TN]).

## v2.5 additions (amber vflip warn, ponderosa tuning)
- `exporter` = `tree_exporter v2.5`. v2.4 species/params unchanged; redcedar defaults still reproduce the v2.3 geometry hash.
- `checks.vflip_check[<file>].status` is now `"pass" | "warn" | "fail" | "n/a"`.
  - `warn` applies **only to the impostor (far-view) albedo** (`<name>_impostor_alb.tga`): containment score
    0.80 <= score < 0.90 **and** the v-flipped image scores at least 0.30 lower (clearly not flipped; usually edge-on pads/cards
    in the billboard view). Entry carries `{"status": "warn", "reason": "edge-on pads, score 0.871 (flipped 0.41)", ...metrics}`.
  - Every other map (bark/leaf/clump albedo, all nrm/mga) keeps strict pass/fail. An impostor below 0.80 or with a smaller
    flip margin still fails; a really flipped impostor fails.
- Summary keys: `checks.vflip_all_pass` (bool, true unless any `fail`; `warn` does not fail it),
  `checks.vflip_status` (`"pass" | "warn" | "fail"`, show `warn` as amber), and
  `checks.vflip_warnings` = `{<file>: {"status": "warn", "reason": "..."}}` (empty when none).
- Test hook (params JSON only): `debug_vflip_impostor: true` v-flips the impostor TGAs after writing (must produce `fail`).

## v2.5.1 — cutout-albedo alpha tie

When a cutout albedo's alpha fits the UV islands both ways (`as_written >= 0.90` **and** `if_vflipped >= 0.90`), the alpha alone cannot tell which way is up. The result then depends on the sibling `nrm`/`mga` checks for the same LOD:

| sibling nrm/mga | alb entry |
|---|---|
| at least one `pass` (and none fail) | `{"status":"n/a","reason":"inconclusive - alpha fits both ways (symmetric card); orientation proven by nrm/mga"}` |
| any `fail` | `fail`, reason `"inconclusive - alpha fits both ways and the nrm/mga sibling check failed"` |
| missing / constant / n/a | `{"status":"warn","reason":"inconclusive - alpha fits both ways, no nrm/mga to confirm"}`, which is listed in `checks.vflip_warnings`, so `checks.vflip_status` = `warn` |

A real flip (`as_written < 0.90`) still fails. The v2.5 impostor warn rule and the symmetric-island n/a rule (IoU > 0.97, which runs first) are unchanged.

## v2.5.1 — leaf_pivot_on_mesh tolerance

`checks.leaf_pivot_on_mesh` now has `status`, `gap` and `reason` (on warn/fail). `gap` is the distance from `attach_growth_coord` to the nearest end of `alpha_growth_range`.

| condition | status |
|---|---|
| `alpha_at_attach_frac >= 0.9` and `gap <= 0.10` | `pass` (pivot a short way up the stem; the stub below tucks into the branch) |
| opaque and `0.10 < gap <= 0.20` | `{"status":"warn","reason":"pivot X up the stem; stub below may show"}` |
| anything else (gap > 0.20, or pivot on transparent pixels) | `fail` |

A warn is also copied to `checks.warnings` as `{"leaf_pivot_on_mesh": {"status","reason"}}`. `at_stem_end` (the old strict ≤ 0.05 rule) is kept as-is for compatibility; read `status` instead.

## v2.5.2 — foliage attachment

`checks.foliage_attached` = `{status, max_gap_m, floating_count, tol_m: 0.05, lod0:{cards,max_gap_m,mean_gap_m,p95_gap_m,floating_count}, lod1:{...}, reason?}`. It measures each card's attach point (pivot) to the nearest bark surface, and an attach point embedded in the wood counts as 0. LOD1 has no limb tubes, so its clump cards are measured against the shared skeleton's wood (the LOD0 bark), before the LOD1 top z-remap. `fail` if any card is more than 0.05 m off.

Root cause, fixed in v2.5.2:
1. 2nd-order branchlets had no geometry, so their tufts floated 0.2–0.8 m off any wood.
2. Cards were anchored on the smooth design curve, while the 4-ring tubes are piecewise linear. On drooping or upturned limbs (ponderosa) the gap reached 1.8 m.

Now foliage-bearing branchlets get 3-sided, 1-segment bark tubes (6 tris, LOD0 only). The tubes are capped at 20% of the LOD0 budget; beyond that, the shortest branchlets fold their foliage onto the parent limb (`foliage.twigs_folded_for_budget`). All cards are anchored on the axis of the built tube. Budgets are unchanged (LOD0 is at most 8000 tris; card-size granularity can leave it 2 tris under). The LOD0 mesh changes for every species, so the v2.3 redcedar hash no longer applies.

## v2.6 — family / species

* Manifest adds `family`, `species`, `ui_label` and `form` (resolved stem_count, stem_splay, limb_crook, leader_droop, trunk_fork_height, …).
* `checks.warnings.family_species_conflict` (status `warn`) when the given family disagrees with the species; species wins.
* Budgets unchanged: LOD0 ≤ 8000 tris, LOD1 ≤ 2000, LOD2 billboard (6 tris, < 256 KB). All prior checks unchanged; foliage_attached must pass with 0 floating.
  For v2.6 (non-legacy) species, cards on fat limbs (rb > 0.04 m) are anchored on the upper bark surface (0.74·r off-axis) instead of on the limb axis.
* Backward compatibility: any params.json without family/species (or with one of the 4 legacy species) gives identical output to v2.5.2.

### LOD0 regression hash (exact method)

Reference: default redcedar (no args, `--species western_redcedar`, or `examples_params_western_redcedar_01.json`)
→ `@@H 9434 84cf7d428443601257850f6f36ac93e7634a61e3`.

Procedure (`kink_test/vhash.py`):
1. `blender -b -P kink_test/vhash.py -- <out>/<name>/<name>_lod0.fbx`
2. `bpy.ops.wm.read_factory_settings(use_empty=True)`, then `bpy.ops.import_scene.fbx(filepath=...)` with default import options.
3. For every object in `bpy.data.objects` (in that order) whose type is `MESH`, for every vertex in `o.data.vertices` order:
   feed `('%.5f,%.5f,%.5f' % tuple(v.co)).encode()` (local coords, 5 decimals, comma-separated, no separator between vertices) into one running SHA-1.
4. Print `@@H <vertex count> <sha1 hex>`.

So it's the SHA-1 of the concatenated 5-decimal vertex positions of the re-imported LOD0 FBX meshes (it doesn't cover the raw file bytes, UVs, normals or textures). Blender used: /workspace/blender/blender (box).

## v2.6.1 — vflip_check and hash baselines

- **vflip_check, per-tree-baked atlases (impostor, clump):** these atlases are baked per tree from LOD0 geometry, so how well their alpha fits the UV islands changes with seed, crown width and crown base. A check is now a **fail** only when the v-flipped image fits clearly better than the texture as written: alpha containment `if_vflipped - as_written >= 0.05`, or nrm/mga correlation `corr_if_vflipped - corr_as_written >= 0.1`. A weak result that is still upright is a **warn**, not a fail. Bark and leaf checks keep the strict v2.6 rules. The test hooks `debug_vflip_impostor` and `debug_vflip_clump` must still produce `vflip_status: fail`. Geometry output is unchanged.
- **Hash baselines are only valid on the machine and Blender build that produced them.** Vertex hashes (for example western_redcedar 9434 verts / `84cf7d42…`) come from the box's `/workspace/blender/blender`. Another PC, OS or Blender build can give different float results, so compare hashes only against a baseline made on the same machine and build. Anywhere else, use the vertex counts and the manifest checks.

## v2.9.5 — willow strand albedo and LOD1 radius

- Weeping-willow `willow_strand` leaf and clump albedo use the v2.6.1 baked-atlas rule: `fail` only when `if_vflipped - as_written >= 0.05`. A weaker upright score is `warn` (`vflip_all_pass` stays true). Bark, impostor, and every other species' leaf albedo are unchanged. `debug_vflip_impostor` and `debug_vflip_clump` still fail.
- `willow_l1_extent_fit` still stretches a short LOD1 side out to LOD0. It then pulls vertices whose trunk-axis radius exceeds LOD0 back onto that radius (XY only, Z unchanged). An axis extreme keeps its coordinate. Triangle counts are unchanged. `willow.lod1.extent_fit` includes an `axis: "r"` record.

## v2.6.2 — `manifest.resolved` (values actually used + their source)

Geometry is unchanged from v2.6.1 (all vertex hashes identical). The manifest adds a top-level `resolved` block.
Each entry has `value` (what the builder actually used) and `source`:

| source | meaning |
|---|---|
| `explicit` | set by the caller (CLI flag or params JSON) |
| `explicit:fork_height` | (trunk_fork_height only) caller set legacy `fork_height` rather than `trunk_fork_height` |
| `forced_by_trunk_fork_height` | (fork_chance only) `trunk_fork_height` was set and `fork_chance` was not, so it was forced to 1.0 |
| `preset:age_class:<age>` / `preset:growth_form:<form>` | species/family age-class or growth-form preset |
| `species` | species table |
| `family` | family defaults |
| `default` | built-in exporter default (legacy species get the v2.6 no-op values) |

Fields:
- `stem_count` {`value` = number of stems actually built (1 unless the multi-stem path ran), `requested` = resolved param after clamp 1..6, `source`}
- `stem_splay` {`value` deg, `unit`:"deg", `source`} — only affects geometry when stems > 1
- `limb_crook` {`value`, `source`}
- `leader_droop` {`value`, `applied` (false if the tree forked/multi-stemmed, so no nodding leader was built), `source`}
- `trunk_fork_height` {`value` = resolved fork height fraction, `fork_built` (single-trunk fork actually built), `fork_z_m` (fork height in metres or null), `source`}
- `fork_chance` {`value` 0..1 after clamp, `source`}

Example (paper_birch, `--stem-count 3`):
```json
"resolved": {
  "stem_count": {"value": 3, "requested": 3, "source": "explicit"},
  "stem_splay": {"value": 10.0, "unit": "deg", "source": "species"},
  "limb_crook": {"value": 0.0, "source": "family"},
  "leader_droop": {"value": 0.0, "applied": false, "source": "family"},
  "trunk_fork_height": {"value": 0.08, "fork_built": false, "fork_z_m": null, "source": "default"},
  "fork_chance": {"value": 0.0, "source": "family"}
}
```
The older `form` block is kept unchanged for compatibility; prefer `resolved`.

## v2.6.3 — bark UVs (square texels), broadleaf scaffold foliage, multi-stem bases

**Bark UVs (all species; geometry unchanged, UVs change).**
- Param `bark_tile` (number|null, metres per *vertical* texture repeat, range 0.1–10, default null = species preset `bark_tile_m[1]`, 1.0–2.0 m). CLI `--bark-tile`.
- Pixel aspect H/W is read from the `bark_texture` / `branch_texture` file header (PNG/TGA); unknown/procedural = 1:1. Tile width = bark_tile × W/H.
- Every trunk ring segment, fork leader and limb/twig tube: N = whole texture wraps around the circumference ≈ circumference / tile width, snapped to a divisor of that ring's side count so tile edges land on vertices (no u seam mismatch); u is local 0..1 per tile. V rate per segment = (circumference/N) × H/W → texels square; v is accumulated ring to ring (continuous, no vertical seam). Thin stems/twigs (N=1) shrink the texture with the radius instead of squashing it. Where N changes between segments (e.g. flare ring 12 sides → 6 sides above 3 m) the horizontal scale steps at that ring.
- Atlas (branch_texture set): trunk u → [0.01, 0.49], tubes → [0.51, 0.99]; v unbounded (tiles vertically).
- `manifest.resolved.bark_tile` = {value, unit, range, source, pixel_aspect_hw{trunk,branch,…_src}, tile_width_m_trunk, trunk_wraps_min_max, rule}. `textures.bark_atlas.trunk_tiles_around` now says "per ring segment".

**Broadleaf scaffold foliage (thick-limb families only: spreading_broadleaf maple/oak/madrone, tall_broadleaf cottonwood — families with `scaffold` > 0).**
LOD0: limb tubes with base radius > 0.04 m that have foliage twigs carry no cards; their card area is moved onto those twigs. Fat limbs without twigs (LOD1 clumps) only carry cards on the outer shoot (s ≥ 0.85). Cards never cover the trunk or main scaffold limbs. foliage_attached floating_count stays 0. clump_broadleaf (vine maple, alder, birch, aspen) and conifers unchanged by this rule.

**Multi-stem (stem_count > 1).** Stems start at offset footprints on the shared flare: offset o = max(0.45·rb, 1.1·r_stem / sin(π/n)) so neighbouring stems never overlap, and lean outward from the centroid by stem_splay. Min-separation check reported as `form.stem_clearance_min_m` / `form.stem_clearance_ok` (surface clearance between every stem pair, must be > 0). LOD0 stems of 2–4-stem trees get ≥ 8 radial sides (trunk ring = 6 × stems); 5–6-stem shrubs (vine maple) keep the v2.6 ring. Crown base lowered: red_alder 0.45→0.28, paper_birch 0.35→0.25, trembling_aspen 0.55→0.42.

**Hashes.** Vertex-position hashes identical to v2.6.2 for the 4 legacy + conifer species and all regression cases except `r_conflict` (it resolves to garry_oak, a fixed species). Changed: bigleaf_maple, garry_oak, pacific_madrone, black_cottonwood (cards), red_alder, paper_birch, vine_maple (stem offsets), trembling_aspen (crown base).

## v2.6.4 — stem/fork bark UVs, outward normals, seamless flare, size-scaled bark_tile
- **Fork / multi-stem stems were inside-out.** `frame()` is left-handed, and leader rings above the crotch ran the opposite way to
  the crotch ring, so stems twisted after the split and their faces pointed inward (see-through with backface culling). Limb/twig
  tubes were wound inward too. Fixed: leader rings follow the crotch ring direction (geometry change on forked and multi-stem trees);
  tube faces re-wound (same vertices).
- **Stem/leader UVs** now follow the trunk rule: one whole wrap count per stem, chosen from the stem's own perimeter (v2.6.3 forced
  exactly 1 wrap), u by arc length (uneven crotch rings no longer stretch), v rate per segment = mean perimeter / wraps * aspect
  (v2.6.3 used the top ring's ideal circle, so it drifted on tapering leaders). v is continuous from the trunk into each stem.
- **No flare seams:** one wrap count per trunk side-count section (picked at 1.3 m); it changes only where the ring side count
  changes (z = 3 m, and only if the lower count does not divide the upper ring). One wrap count per limb tube.
- **bark_tile default** (when null) is size-scaled: `2*pi*1.12*dbh_radius_frac*height_m / 1.5 * aspect`, clamped 0.1-10 (~1.5 wraps
  at breast height). Per-species values: `tree_param_schema.json` -> `x-species-bark-tile-default`. Manifest
  `resolved.bark_tile.source` = `preset:size_scaled(...)` or `explicit`.
- **Bottom cap flat-shaded** so it no longer darkens the bottom flare ring's normals.
- **Forked crowns:** limbs on each fork leader spread +-2.9 rad around its outward azimuth (was +-2.2), so the fork gap / front fills in.
- **vine_maple:** `stem_gap_min_m` 0.045 -> stem surface clearance 0.045 m (was 0.018).
- New check `checks.bark_normals_outward` {lod0, lod1, ok}: every bark side face's normal points away from its stem/limb axis.
