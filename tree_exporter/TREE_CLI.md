# Tree export CLI (`export_tree.py`, v2.5 – v2.7.2)

Same calling convention as `export_rock.py`.

```bash
blender -b -P export_tree.py -- --params params.json --out <root>
```

The pack is written to `<root>/<name>/`. Needs `tga_io.py` next to the script. No add-ons, no GPU
(Cycles CPU renders the LOD2 impostor and the previews; about 6-10 s per tree on the box).

## Flags (override keys in `--params`; see `tree_param_schema.json`)

`--name --species --seed --height-m --crown-width-m --crown-base --fork-chance --fork-height
--flare-radius-m --design-slope-deg --sink-m --tri-budget --texture-res --bark-texture --leaf-texture --no-previews
--trunk-kink 0..1 --age-class {young,mature,old_growth} --snag-top-chance --branch-texture --branch-texture-nrm --branch-texture-mga
--branch-density 0..1 --leaf-fullness 0..1 --growth-form {auto,sheltered,exposed,coastal_bluff}
--trunk-lean 0..1 --wind-sweep 0..1 --wind-dir DEG` (v2.4)

`lod_ratios`, `leaf_pivot`, `preview_res`, `render_samples` are params-JSON only.

**Leaf pivot convention:** `leaf_pivot` = `[u, v]` in UV space (Blender/FBX): u right, v up,
**v=0 at the stem end**. The manifest reports `foliage.leaf_pivot.uv` and `foliage.clump_pivot.uv` the same way.

**Headless only.** Running from Blender's Text Editor (where `__file__` is not a real file) makes the script look
next to itself for `tga_io.py`. If that still fails, it stops with:
`Run headless: blender -b -P export_tree.py -- --params p.json --out <root> (see TREE_CLI.md)`.

```bash
/workspace/blender/blender -b -P export_tree.py -- --params examples_params_western_redcedar_01.json --out out
/workspace/blender/blender -b -P export_tree.py -- --name wrc_fork --seed 2 --fork-chance 1 --tri-budget 3000 --out out
```

## Result

One stdout line `@@JSON@@{...}` (manifest minus the params echo). On failure
`@@JSON@@{"ok":false,"error":"...","trace":"..."}` and exit code 1. The full manifest is at
`<root>/<name>/manifest.json`, and the resolved inputs are in `params.json`.

## Python / MCP

```python
import export_tree
m = export_tree.run(params="params.json", out="/path/out")             # or
m = export_tree.run(name="wrc_02", seed=2, tri_budget=3000, out="/path/out")
```

## Budget behaviour

The skeleton (trunk, limb count and limb shape) depends only on species, seed and size. `tri_budget` only
changes the foliage: fewer, larger spray cards with the same total foliage area. Card length is capped
so that tips stay inside the limb envelope, which keeps the silhouette the same. With a budget under
about (wood + 6 cards per limb × 4 tris), the cards drop from 4-tri hexagons to 2-tri quads. Wood is about 1500 tris
(redcedar 35 m, unforked) and about 1700 tris when forked, so budgets below ~2000 put very little into foliage.


## Crown width
`crown_width_m` (metres; null = species `crown_width_frac` x height). The manifest reports top-level `crown_width_requested_m`, `crown_width_built_m` (mean X/Y span of LOD0 limbs+foliage, trunk/flare excluded) and `crown_bounds_m` {x_min,x_max,y_min,y_max,z_min,z_max}; `checks.crown_width_match.ok` requires built within +/-5%.

## Age class (v2.1)
`--age-class young|mature|old_growth` (default `mature` = v2.0 output, bit-for-bit same geometry). The preset only fills
params left null; any explicit `--crown-base`, `--crown-width-m`, `--flare-radius-m`, `--fork-chance`, `--snag-top-chance` wins.
`--snag-top-chance 0..1` (old_growth default 0.5): seeded dead spike top (bare candelabra leaders above the live crown, bark material).

```bash
blender -b -P export_tree.py -- --name wrc_og_01 --age-class old_growth --height-m 50 --seed 1 --out out
blender -b -P export_tree.py -- --name wrc_og_nosnag --age-class old_growth --snag-top-chance 0 --out out
blender -b -P export_tree.py -- --name wrc_young_01 --age-class young --height-m 15 --out out
```

## Branch texture (v2.1)
`--branch-texture branch.png [--branch-texture-nrm n.png] [--branch-texture-mga m.tga]`: trunk and branch bark are packed
into one atlas in the same `<name>_bark|PN` material (left half trunk, right half limbs + snag spikes). No extra draw call.
Branchlets are card-only (no wood mesh), so they carry leaf UVs only. Without it, limbs reuse the trunk bark (v2.0).

## Density, fullness and species (v2.4)
`--branch-density 0..1` (default 0.5 = v2.3): primary limbs x0.5..x2. `--leaf-fullness 0..1` (default 0.5 = v2.3):
foliage area x0.5..x2 at the same triangle count (higher = larger cards); below 0.5 a seeded share of branchlets is
left bare for an open, clumpy crown. With both at 0.5 the LOD0 geometry hash is identical to v2.3.
Budget order when tight: fold branchlets -> quads instead of hexes -> drop shortest whole limbs (warning + manifest).

Species (`--species`): `western_redcedar` (scale_spray), `shore_pine` (tufted_needle), `subalpine_fir` (flat_needle),
`ponderosa_pine` (tufted_needle; dead stubs on the clear trunk; old_growth flat top, kink cap x1.35).
The manifest reports `foliage_archetype` so the app can pick a matching `--leaf-texture`.

```bash
blender -b -P export_tree.py -- --species shore_pine --trunk-kink 1 --name shp_01 --out out
blender -b -P export_tree.py -- --species subalpine_fir --branch-density 0.8 --leaf-fullness 0.7 --out out
blender -b -P export_tree.py -- --species ponderosa_pine --age-class old_growth --leaf-fullness 0.1 --out out
```

### Shore pine growth forms (v2.4)
`--growth-form auto` (default; seeded 50/30/20) | `sheltered` (upright 10-20 m, single leader, narrow cone) |
`exposed` (moderate lean/sweep, mostly one leader) | `coastal_bluff` (strong lean, 2-4 leaders, flat pads).
`--trunk-lean`, `--wind-sweep`, `--wind-dir` override the preset. Lean is zero at z=0, so origin, base and sink
are unchanged. The manifest reports `growth_form`, `wind{}`, `crown_bounds_m` (real built crown) and `crown_offset_m`.
Shore pine skeleton jitter is 2.6x cedar (sheltered 1.5x, bluff 3x), so seeds vary much more.

## Orientation check: amber warn (v2.5)
`checks.vflip_check` entries are `pass | warn | fail | n/a`. Only the impostor albedo can be `warn`
(score 0.80-0.90 and flipped score >= 0.30 lower), e.g. `{"status": "warn", "reason": "edge-on pads, score 0.871 (flipped 0.41)"}`.
`checks.vflip_status` = pass/warn/fail (warn = amber), `checks.vflip_warnings` lists them; `vflip_all_pass` stays true on warn.
Ponderosa (v2.5): crown 0.48*h mature / 0.50*h old growth, level-droop-upturn limbs, larger dead stubs, stronger flat top on old growth.

### v2.5.1
- Cutout leaf albedo whose alpha fits both orientations: no longer a false `fail`. It is `n/a` if the nrm/mga sibling check passes, `warn` (shown in `checks.vflip_warnings`) if there is nothing to confirm with, and `fail` only if a sibling fails. See TREE_EXPORT_CONTRACT.md §v2.5.1.
- `checks.leaf_pivot_on_mesh.status`: pass if the gap is ≤ 0.10, warn if ≤ 0.20 (also listed in `checks.warnings`), otherwise fail, including when the pivot sits on transparent pixels. `at_stem_end` is kept but is legacy. See TREE_EXPORT_CONTRACT.md §"leaf_pivot_on_mesh tolerance".

### v2.5.2
- `checks.foliage_attached` {status, max_gap_m, floating_count}: fail if any LOD0/LOD1 card attach point is more than 0.05 m from bark. Branchlets now have thin bark tubes, and cards sit on the built wood. The redcedar default LOD0 hash changes, from `adaededa…` to `84cf7d42…`. See TREE_EXPORT_CONTRACT.md §v2.5.2.

## v2.6 — family + species picker

Two-level picker. `--family` (key or UI label) plus optional `--species` preset.
Resolution: family defaults → species preset → growth form → age class; explicit params/flags always win.

| UI label | family |
|---|---|
| Fir, Spruce, Pine, Hemlock, Cedar, Larch | same-named family |
| Maple, Oak, Madrone | spreading_broadleaf |
| Alder, Aspen, Vine maple, Birch | clump_broadleaf |
| Cottonwood | tall_broadleaf |

Species → family: grand_fir, subalpine_fir, douglas_fir → fir; engelmann_spruce, sitka_spruce → spruce;
ponderosa_pine, shore_pine, lodgepole_pine → pine; western_hemlock → hemlock; western_redcedar → cedar;
alpine_larch → larch; bigleaf_maple, garry_oak, pacific_madrone → spreading_broadleaf;
red_alder, trembling_aspen, vine_maple, paper_birch → clump_broadleaf; black_cottonwood → tall_broadleaf.

* species only → family derived from the table above.
* neither → legacy behaviour (western_redcedar, output byte-for-byte unchanged).
* family and species conflict → **species wins**, `checks.warnings.family_species_conflict` is added (no error).
* lodgepole_pine reuses shore_pine's needle texture and pivot (tall clear pole, short narrow crown); shore_pine output is unchanged.
* Default name: `<species|family>_<seed:02d>` (e.g. `garry_oak_01`).

New flags (all optional; omitted = family/species default, legacy species = no-op):

| flag | param | range |
|---|---|---|
| `--family` | family | enum / UI label |
| `--stem-count` | stem_count | 1–6 (stems share one flare) |
| `--stem-splay` | stem_splay | 0–45 deg |
| `--limb-crook` | limb_crook | 0–1 (elbowed limbs) |
| `--leader-droop` | leader_droop | 0–1 (nodding leader) |
| `--trunk-fork-height` | trunk_fork_height | 0–1 of height (forces fork_chance=1 unless given) |

```
blender -b -P export_tree.py -- --species garry_oak --out out
blender -b -P export_tree.py -- --family "Vine maple" --stem-count 4 --out out
blender -b -P export_tree.py -- --family pine --species lodgepole_pine --out out
```

**v2.6.2:** `manifest.json` has a `resolved` block reporting the values actually used for stem_count (stems built), stem_splay, limb_crook, leader_droop, trunk_fork_height and fork_chance, each with a `source` (explicit / preset / species / family / default). See TREE_EXPORT_CONTRACT.md. Geometry unchanged.

**v2.6.3:** `--bark-tile M` = metres of trunk per vertical bark texture repeat (0.1–10, default = species preset 1.0–2.0 m). Bark UVs now keep square texels: whole wraps around each ring segment (adapting to radius), v rate from circumference and the bark image's pixel aspect (read from the file; 1:1 if unknown). Same for limbs, leaders and twigs. Reported in `manifest.resolved.bark_tile`. Also: thick-limb broadleafs (maple/oak/madrone/cottonwood) no longer put leaf cards on scaffold limbs (cards on twigs only); multi-stem trees (alder/birch/vine maple) get non-intersecting offset stems (`form.stem_clearance_min_m`), ≥8 sides per stem for 2–4 stems, and lower crown bases. Example: `blender -b -P export_tree.py -- --species douglas_fir --age-class old_growth --height-m 70 --bark-texture bark.png --bark-tile 1.2`

## v2.6.4 notes
- `--bark-tile` unset now means a size-scaled default (~1.5 wraps at breast height; e.g. old-growth redcedar 35 m -> 4.9 m,
  vine maple 0.7 m). Per-species table: `tree_param_schema.json` `x-species-bark-tile-default`. Pass `--bark-tile` to override (0.1-10).
- Fork / multi-stem stems are no longer inside-out (outward normals); new manifest check `checks.bark_normals_outward`.
- Stem, fork and leader bark UVs keep square texels; no horizontal seams on the flare. vine_maple stem clearance >= 0.045 m.

## v2.6.5 — broadleaf shape tuning
Species-preset changes only (conifers, legacy species, alder/aspen/vine maple and family-only picks are hash-identical to v2.6.4).
New optional species keys (absent = no-op): `crown_fill` 0..1 (fuller dome profile for ellipse crowns), `limb_out` 0..1
(leader limbs pulled to the leader's outward side), `trunk_sinuous` 0..1 (seeded S-curved bole, base fixed),
`card_cluster`/`card_s_lo`/`card_droop` (even, drooping leaf cards along twigs instead of tip clumps), `card_quad` (2-tri leaf cards).
bigleaf_maple: broad rounded multi-leader dome; garry_oak: broad irregular crown, crooked near-horizontal limbs;
pacific_madrone: leaning sinuous trunk, open crown; black_cottonwood: larger upper crown on a straight bole;
paper_birch: finer, even, drooping foliage. Shapes come from the shape keys, so they hold with an explicit `--crown-width-m`.

## v2.6.6 — garry_oak form fix
- garry_oak only: single dominant bole (fork_chance 0 → no low V of leaders), crown base ~38% H, heavy crooked scaffold limbs at wide angles, broad dome crown (crown_fill_exp 4.0), denser foliage.
- New gated preset keys (default = old behaviour, other species unaffected): `crown_fill_exp`, `twig_s0`, `twig_from_surface`, `twig_rb_max`, `no_spire`, `card_pin`.
- Foliage-attached now passes for any `--limb-crook` 0..1 (fat-limb card pin reduced for oak; twigs start at the limb surface).
- New warn-only manifest check `checks.leaf_clear_of_thick_wood` (leaf faces within 5 cm of bark thicker than 4 cm).

### v2.6.6 (pass b) — garry_oak dense rounded crown
- garry_oak only. crown_width_frac 1.15 → 1.35, plus oak age classes: young 0.80, mature 0.90 (round, a bit taller than wide), old_growth 1.45 (wide).
- crown_base_frac 0.38 → 0.27, crown_fill_exp 4.0 → 2.2 (domed top), limb_elev (0.20,0.90) → (0.05,0.85) (near-level low scaffold limbs).
- twig_s0 0.50 → 0.35, twig_droop 0.05 → 0.25, card_quad True.
- New gated keys: `twig_up` (upward sub-branches), `card_size` (larger overlapping twig cards, same tri budget), `foliage_vbias` (card budget shifted toward the crown top).
- App proportion lock: recommended oak width/height ratios are young 0.80, mature 0.90 and old_growth 1.45.

## v2.6.7 — garry_oak pass c (fewer branches, fanned cards)
- garry_oak only: limbs_per_m 1.5 → 0.8, lower_sparse 0 → 0.5 (≈50% fewer limbs, fewest low ones), twigs_per_limb 7 → 5, twig_len 0.45 → 0.20 (short stubs), card_cluster 1 → 2, card_s_lo 0.50 → 0.55, card_size 1.35 → 1.6.
- New gated keys: `card_fan` (yaw about twig, pitch, roll spread → no stacked parallel plates), `card_clear` (drop LOD0 cards within 0.07 m of scaffold wood → leaf_clear_of_thick_wood passes), `twig_trim` (twig tube ends at 0.85, cards cover the tip → no bare spokes), `twig_r` (thicker tapered twig stubs from the parent radius), `limb_cards` (35% of a fat limb's cards on its outer section), `card_frac` (card-count scale; 1.0 for oak), `lod1_twigs` (LOD1 clumps spread over twig paths so LOD1 keeps the LOD0 silhouette).

### v2.6.7 (cont.) — card winding, twig tips, juvenile age class, 21 species
- **Card winding fix (all species, all LODs):** foliage/clump card triangles are now wound so the geometric (vertex-order) normal agrees with the stored card normal. Stored normals are unchanged (they already pointed up/outward). Before this fix, 100% of hemlock, fir and cedar card tris and about 87–98% of broadleaf card tris were wound backwards (dark from above, lit from below in viewers that use winding). New check `checks.card_normals_outward`: pass when winding agrees with the normal on 100% of card faces (`agreement_pct`); `inward_frac_info` is reported for information only.
- **Twig tips inside cards:** new check `checks.twig_tip_inside_card` fails if any carded wood path (twig or limb) has its built tip more than 0.05 m outside every one of its cards. Outside is measured along the card long axis past the far opaque edge, plus any sideways or out-of-plane miss. Shared fix: the outermost card on each path is aimed at the built tip and placed so the tip ends at about 85% of its length. With `card_clear` it is retried smaller, nearer the tip, before it is dropped. New oak key `limb_trim` 0.70 shortens the last tapered segment of fat scaffold limbs.
- **Juvenile layer (`JUVENILE` + `_juvenile`) for every young age class:**
  - Conifers: full cone from near the ground, wider than mature (crown width / height ratio), limbs ×1.25, upswept, no lower sparsing, no snag/flat top.
  - Broadleaves: narrow upright ovoid, steeper and fewer light limbs, low limbs sparse.
  - All species: trunk radius ×0.70, limb thickness ×0.65, foliage ×1.35.
  - Garry oak keeps its locked 0.80 width ratio (trunk ×0.8, limbs ×0.75).
  - Explicit crown_width_m and crown_base params still win over presets.
- Per-age old-growth tables for hemlock, alpine larch, bigleaf maple, vine maple, red alder, cottonwood, aspen, birch and madrone. Engelmann old-growth crown base 0.30 → 0.20. These are starting values, not cited.
- New species `pacific_silver_fir` (fir family) and `western_larch` (larch family). The exporter now has 21 species keys (Alfred's 20 plus `lodgepole_pine`).
- Table for Alfred: `v267/age_tables.json`.

### v2.6.7 young width order (final, supersedes the young widths above)
Young crown width/height, narrow to wide: subalpine 0.27 < engelmann 0.30, western larch 0.30, alpine larch 0.32, sitka 0.34 < lodgepole 0.40, ponderosa 0.42, shore pine 0.44 < pacific silver fir 0.46, grand fir 0.48, douglas-fir 0.50. Hemlock 0.42, redcedar 0.50. Mature/old values are unchanged. Explicit --params crown_width_m/crown_base override these presets.

## v2.6.9 — Darcy review pass
- Manifest `ok` is false and `failed_checks` lists every failed check; new checks `trunk_visibility` (conifers) and `branch_intersections` (all trees).
- Species defaults for sliders: a species may carry `default_<slider>` (e.g. black_cottonwood `default_leaf_fullness: 1.0`), used only when the app does not pass that slider explicitly. The app should mirror: cottonwood leaf_fullness default 1.0 at all ages.
- Constants: `HEMLOCK_OLD_WIDTH = 0.37` (old-growth hemlock crown_width_frac), `PINE_YOUNG_WIDTH = 0.62`.
- Mature western redcedar crown base default 0.24.
- Seed width jitter ±10 % for all species except the frozen list (keep the v2.6.8 seed factor): sitka, ponderosa, lodgepole, red alder, aspen, paper birch, madrone, black cottonwood, shore pine, redcedar old-growth.
- Shore pine previews/tables use `--growth-form none`.
- Per-species widths: see age_tables.txt (table frac + built metres over three seeds).

## v2.6.10: slope clearance, branch-root connectors, redcedar tips, preview crash fix
- Constants: `SLOPE_DEG = 30`, `FOLIAGE_FLOOR = 0.5` (m above the base), `SLOPE_HANG = 0.35`, `SLOPE_MARGIN = 0.05`, `REDCEDAR_TIP_HIDE = 0.30`.
- **Conifers, slope.** Limb paths and branchlet tips stay above a 30° slope plane through the uphill flare edge. Cards that still dip under it are swung up about their pivot, then shrunk, then dropped. New check `slope_ground_clearance` fails for conifers when any foliage is below the plane on LOD0/LOD1 or the lowest foliage is under 0.5 m; it is info for broadleaves.
- **Frozen (Darcy-approved) shapes, `FROZEN_V269`.** These species are built exactly as in v2.6.9, with no root connectors: douglas_fir, grand_fir, subalpine_fir, pacific_silver_fir, sitka_spruce, engelmann_spruce, ponderosa_pine, lodgepole_pine, shore_pine, vine_maple, paper_birch and trembling_aspen. `FROZEN_V269_AGES` adds garry_oak, black_cottonwood and red_alder at young and mature.
  - Firs, spruces and pines are rebuilt with the slope fit only when the v2.6.9 build fails `slope_ground_clearance`. The manifest then shows `frozen_fir_refit: true`.
- **Branch-root connectors.** New check `branch_roots_mesh` measures the signed distance of every LOD0 limb and branchlet root to the wood built before it. Roots that sit outside get a short connector tube into the parent wood.
  - Connectors are queued and appended after the whole LOD0 build, so budget, cards and crown are byte-for-byte the v2.6.9 decisions.
  - The count is in `branch_roots_mesh.connectors`. Env `ROOTFIX=0` measures only; frozen species report `info`.
- **Red alder.** Limb shapes are as in v2.6.9, and old alder gets connectors only. Env `ALDER_TREJ=1` turns on the experimental branchlet reject; it is off by default.
- **Trembling aspen young.** The shape is frozen. `crown_width_match` uses a 20 % tolerance for aspen young (check-only); the 0.5 m limb floors set the width.
- **Western redcedar mature/old (`tip_hide`).** The bare twig wood is pulled back so it ends inside the sprays, at the outermost card pivot + 0.30 × card length. It is reported under `twig_tip_inside_card.tip_hide`.
- **Missing texture files.** A texture path that does not exist falls back to the procedural default and adds a `texture …: file not found` warning. v2.6.9 raised a RuntimeError and exited 1.
- **Preview crash fix.** With the app's `leaf_pivot`, `card_winding_fix` deleted zero-area leaf faces. These are collinear 3-vertex slivers on the card base edge, about 1 in 4 leaf faces with the bigleaf app texture; deleting them leaves no visible gap.
  - The leaf-pivot verification then indexed stale face numbers and raised an IndexError, so the export exited 1. The pivot samples are now remapped, with a range guard.
- **Exit codes.** 0 = exported; check failures are reported as `ok:false` plus `failed_checks` in the `@@JSON@@` line and the manifest. 1 = exception, with `export_tree FAILED: <error>` and the traceback printed last on stderr. `--strict` makes check failures exit 2.
- **Material/World `use_nodes`.** These are set through `_set_use_nodes`, so the DeprecationWarning is no longer printed.

## v2.7.0: trunk bark moss (`bark_moss`)

This is optional and off by default. With the block absent or `"enabled": false`, the output is hash-identical to v2.6.12: the meshes are the same by meshhash, every TGA has the same sha256, and params.json/manifest.json are the same apart from the version and timing fields. Moss only goes on the lower trunk. The tree shape and the bark textures do not change.

```json
"bark_moss": {"enabled": true, "texture_dir": "/path/to/Coastal Wet Moss",
              "height": 0.3, "density": 0.7, "edge_softness": 0.25, "side_angle": 0, "side_bias": 0.4}
```

| key | range | default | meaning |
|---|---|---|---|
| enabled | bool | false | Turns moss on. |
| texture_dir | path | none | Moss texture set (see below). With none, a procedural placeholder is used and flagged. |
| height_min | 0–1 of H | 0 | Bottom of the moss band. Above 0, it fades in over 0.1. |
| height | 0–1 of H | 0.3 | Top of the moss band. It fades out over 0.1 and stops at the first trunk ring at or above this height. |
| density | 0–1 | 0.7 | Rock-moss `amount`. |
| edge_softness | 0–1 | 0.25 | Rock-moss `softness`: smoothstep(1−amount ± softness/2). |
| side_angle | 0–360° | 0 | Which side gets heavier moss. 0 = +X, counter-clockwise looking down. |
| side_bias | 0–1 | 0.4 | clamp(1 + bias·dot(n, dir), 0, 2). |
| streak | 0–1 | 0.5 | Mix between a uniform cover and vertical streaks/furrows. |
| noise_scale | 0.1–10 per m | 1.2 | fbm frequency. 3D noise, so there is no wrap seam. |
| tiling | 0.1–8 per m | 1 | Moss texture repeats per metre. |
| tint | hex, [r,g,b] or "r,g,b" | #ffffff | Multiplies the moss albedo. |
| brightness / saturation | ±0.5 | 0 | Same as the app's shade controls. |
| hue_shift | ±15° | 0 | Same as the app's shade controls. |
| darken | −0.5–0 | 0 | Same as the app's shade controls. Order is hue → sat → bright → darken, applied to the moss albedo before compositing. |
| jitter | bool | true | Per-seed variation: side_angle ±30°, height ×(1±0.08), density ±0.05, streak ±0.08. |
| seed | int | tree seed·7919+2700 | Moss noise seed. With jitter off and no seed given, the fixed value 2700 is used. |

**Aliases** (for the app's or rock's names): softness→edge_softness, angle/dir→side_angle, amount→density, hue→hue_shift, value→darken, scale→noise_scale.

**CLI flags:** `--moss` / `--no-moss`, `--moss-texture-dir DIR`, `--moss-<key-with-dashes> X` (for example `--moss-edge-softness 0.3`, `--moss-height-min 0.05`), `--moss-tint "#9fb070"`, `--moss-jitter true|false`, `--moss-seed N`. CLI values override the JSON.

**texture_dir:** the exporter reads `set.json` (version 2) as `files.albedo`, `files.normal`, `files.height` and a top-level `mga`. Any of these can be missing or null.
- If there is no set.json, or it has no usable albedo, the folder is scanned by file name (`*albedo*|*alb*|*color*`, `*normal*|*nrm*`, `*mga*`). This covers the old albedo-only overlays such as `Moss/moss_albedo.png`.
- With no moss normal, the bark normal is only flattened by 0.6·m.
- With no moss mga, gloss follows the 0.95-roughness rule and the bark AO is kept.
- The manifest records `bark_moss.moss_texture.{resolved_by, files, fallbacks}`.

**Mask (rock-moss maths, trunk variant):**
`mask = smoothstep(1−density−soft/2, 1−density+soft/2, term · band · side · fbm · 1.6)`
- term = flare + taper·((1−streak)·0.55 + streak·1.6·smoothstep(.42, .68, .75·streak_noise + .25·furrow))
- flare = 1.4·exp(−z/(0.5·flare_r+0.3))·(1−0.6·lobe). This gives a solid blanket on the root flare and between the ridges.
- taper = 1−0.75·rel^0.8. Moss thins patchily with height inside the band.

**Composite:**
- albedo = lerp(bark, moss·tint (shaded), m)
- roughness = rough·(1−m) + 0.95·m
- normal = bark flattened toward flat by 0.6·m, plus 0.4·m of moss normal detail when a moss normal exists

**Output:**
- LOD0 and LOD1 each get one extra material, `{pid}_barkmoss|PN` and `{pid}_barkmoss_lod1|PN`.
- They use their own non-repeating UVs on the band faces, with bark and moss baked into `{pid}_barkmoss[_lod1]_{alb,nrm,mga}.tga`. Both are at texture_res; see the cost notes in CHANGES.
- The geometry is unchanged, so there are 0 extra tris. The seam is the shared edge ring at the band top. On forked trees the seam never sits on the fork ring.
- The LOD2 impostor is rendered with the moss material, so the moss is baked into it.

**Check `bark_moss_band`:**
- The band material is on LOD0 and LOD1, and the band faces are trunk-only.
- The seam is a closed loop of shared edges, and the band albedo is compared with the footprint-filtered bark at the seam. It passes at mean ≤ 2 and p99 ≤ 8 (0–255).
- The unfiltered difference is reported for information.

## v2.9.0 — weeping willow (`--species weeping_willow`)

```bash
blender -b --factory-startup -P export_tree.py -- --species weeping_willow --age-class mature --seed 1 --name ww_m1 --out out
```

Hanging strand-card curtains (see CHANGES.md v2.9.0). Leaf texture: a `willow_strand` atlas (twig_spray.py
`--species weeping_willow --set-dir <dir>`, 8 x 1 tiles, 2048 px) or nothing -> the built-in procedural strand atlas.
Manifest `willow` reports strand chains/cards and overdraw per LOD; check `willow_v290`. Env: `WILLOW=0` (plain broadleaf
build), `WILLOW_WOOD_CAP` (0.45), `WILLOW_YOUNG_LEAF_TRIS` (760), `WILLOW_L1_AREA` (1.0), `WILLOW_L1_WSCALE` (1.0).

v2.9.2 (0.1.86): multi-strand cards (k atlas tiles per strand card: outer 3, dome top 2, inner 1, young 2; LOD1 panels 3
clump tiles) with an overdraw guard (`WILLOW_OD_MAX`, 15 side layers). A plain leaf / twig card as `leaf_texture` (no
willow_strand meta) is stacked into a strand atlas (twig_spray 1.5.0) instead of being replaced; `WILLOW_CARD_COMPOSITE=0`
restores the stand-in. Env: `WILLOW_MULTI=0` (v2.9.1 single-strand cards), `WILLOW_K_OUTER` / `_TOP` / `_INNER` /
`_YOUNG` / `_L1`. Manifest: `willow.multi_strand`, `willow.lod0.strands_per_card`, `willow.lod0/lod1.tri_alpha`.

v2.9.3: a curve-following limb tube whose arch apex folds a face inward is rebuilt with extra curve stations
(`willow.lod0.wood_fold_refined`); `WOOD_FOLD_FIX=0` disables it.

v2.9.4: strands composited from a twig image keep a transparent free-end margin (last twig tapered, alpha faded), reported
as `willow.atlas.free_end_edge_opaque` (outer 4 rows, alpha > 0.5, max over tiles).

v2.9.5: weeping-willow strand leaf and clump albedo fail `vflip_check` only when the v-flipped image fits clearly
better (a weak upright score is a warn; other species stay strict). LOD1 vertices outside the LOD0 trunk-axis radius
are pulled in on XY after the existing extent stretch (`willow.lod1.extent_fit` axis `"r"`), heights unchanged.

v2.9.6: an explicit `leaf_pivot` on a custom leaf is the tile-local stem. `v > 0.5` (stem at the top of the texture)
maps the top of each hanging card to that v and the bottom of the card downward, so the leaf points down; `v <= 0.5`
keeps the previous span. The built-in procedural atlas ignores `leaf_pivot` (its UVs stay as in v2.9.5). A plain card
with the pivot in the top half is one hanging tile, not the bottom-stem composite. `willow.hang_uv` is the mesh UV v
at the high-Z and low-Z ends of the strand triangles.
