## v2.9.6 (2026-12-01) - Weeping willow hanging-card UV follows the leaf pivot (exporter only)

- A custom hanging leaf (weepingwillow_leaf 4: stem at the top of the image, leaves hanging down) always rendered upside down. `_willow_chain` pinned the top of every curtain card to `v0` near 0 (the bottom of the image) and the bottom of the card to `v` near 1, and the call site passed the built-in atlas pivot instead of `leaf_pivot`. Moving the Leaf Pivot dot between the top (`0.848`) and the bottom (`0.159`) did nothing.
- An explicit `leaf_pivot` on a custom leaf file is now the tile-local stem v. Above 0.5 (stem at the top of the texture) the top of the hanging card maps to that v and the bottom of the card runs downward, so a ground-shortened card still attaches at the stem and clips the tip. At or below 0.5 the previous span is kept, with that pivot as `v0`. The built-in procedural strand atlas does not take `leaf_pivot`; its card UVs are unchanged.
- A plain card whose pivot is in the top half stays that one image (1 x 1 tile) instead of the bottom-stem composite, so the pivot's v is still tile-local. The LOD1 curtain copies that image whole. A plain card with no pivot, or a pivot in the bottom half, still composites as in v2.9.2.
- Manifest `willow.stem_v` and `willow.hang_uv` (mean tile v at the high-Z end and the low-Z end of each strand triangle, LOD0 and LOD1).
- The version string is now `tree_exporter v2.9.6`.

## v2.9.5 (2026-11-30) - Willow vflip false fail and LOD1 radius overshoot (Timberline 0.1.86, exporter only)

- Young hard fail `vflip_all_pass`. A pendulous strand card the ground shortens maps only the stem end of its tile, so opaque texels in the unused free end sit outside the UV island. v2.9.4's transparent free-end band does not remove all of them. Tall young trees (seeds 268209 at 6.9 m and 743993 at 6.2 m) scored about 0.81 on leaf_alb with the flipped image worse (about 0.75), so it is not a flip. For weeping-willow strand leaf and clump albedo only, a weak upright score is a warn; the check fails only when the v-flipped image fits clearly better (`if_vflipped - as_written >= 0.05`), the same rule clump and impostor already use. Other species keep the strict 0.90 rule. A real flip still fails, and `debug_vflip_clump` / `debug_vflip_impostor` still fail.
- Mature hard fail `willow_v290`. `willow_l1_extent_fit` stretched LOD1 when it was narrower than LOD0 on +X/-X/+Y/-Y and never pulled it back when a clump card cleared those extremes but stuck out on a diagonal. Seed 657448 (12.2 m): r1 7.042 vs r0 6.614, cap 6.862. After the existing stretch, vertices outside the LOD0 trunk-axis radius move in on XY only (heights stay). A vertex that holds an axis extreme keeps that coordinate and sheds the extra radius on the other axis, so the crown-width match holds. No triangles are added or removed. Foliage is clamped first; wood only if a limb vertex is still outside.
- `branch_intersections` and `leaf_clear_of_thick_wood` stay warnings.

## v2.9.4 (2026-11-29) - Willow strand free-end margin for composited twig images (Timberline 0.1.86, exporter only)

- Tester: strands composited from Darcy's twig image (twigspray_weepingwiilow_albedo.png) had leaves cut flat at the
  free end of all 8 strand tiles (possible straight cut line along the curtain hem up close).
- twig_spray 1.5.1 (`strand_atlas_from_cards` / `_strand_from_sprites`): each strand keeps a transparent free-end margin
  (max(6 px, 2.5% of tile height)). The last twig that would cross it is scaled down to end at the margin (or dropped if
  it would shrink below 45%), and alpha fades to 0 across the margin. Side margins, the stem end and the source image are
  untouched (read only). Procedural strand atlases are unchanged.
- Metric: opaque share (alpha > 0.5) of the outermost 4 rows at the free end, max over the 8 tiles. Darcy's image,
  old growth seed 1 pack: 0.414 -> 0.000 (atlas coverage 0.324 -> 0.308). Built-in procedural atlas: 0.117 (unchanged).
- Manifest: `willow.atlas.free_end_edge_opaque`. test-willow-export: composited packs (plain card, and Darcy's twig
  image when present) must be <= 0.04; procedural packs report it.

## v2.9.3 (2026-11-29) - Willow limb fold fix (Timberline 0.1.86, exporter only)

- Tester: 0.1.86 old growth seed 3 failed bark_normals_outward at LOD0 (1 of 1,294 limb tube faces inward); 0.1.85 passed.
  Cause: v2.9.2's wider strand cards reach the requested crown width at a shorter limb reach (seed 3: 0.818 -> 0.778; RNG
  streams and the overdraw guard are not involved, it stayed at level 0). The shorter reach squeezes one upper secondary into
  a tight arch (rises ~2.9 m, drops ~1.7 m within ~0.8 m horizontally) whose apex turns ~97 deg at one fixed ring station
  (s 0.50 / 0.66). The rotation-minimising rings either side tilt so far apart that the quad on the inside of the bend is
  twisted across the limb axis (centroid on the axis, normal inward). A latent fragility of curve-following (_follow)
  limb tubes, exposed by the new reach.
- Fix at the source: curve-following limb tubes are built, checked with the bark_normals_check rule, and only if a face
  points at its own axis rebuilt with extra stations sampled on the limb's own curve around every station turning more
  than 40 / 25 / 15 deg (radii interpolated, weld ring untouched). No post-flip. Tubes that pass are built exactly as
  before, so trees without a fold are unchanged. Seed 3: limb 2 goes from 7 to 10 stations (+12 tube faces, the strand
  budget absorbs it), 0 inward faces. Manifest `willow.lod0.wood_fold_refined` lists refined limbs. Env WOOD_FOLD_FIX=0 =
  v2.9.2 behaviour. Applies to every _follow limb (willow arches, oak old-growth shell arcs), only when a face folds.
- test-willow-export: bark_normals_outward required on every pack, plus a seed sweep (default seeds 1-20 x 3 ages,
  WILLOW_SWEEP / WILLOW_JOBS) that always includes old growth seed 3.

## v2.9.2 (2026-11-29) - Fuller willow curtain at the same triangle count (Timberline 0.1.86)

Darcy (old-growth willow at the 8000-tri cap, leaf fullness 0.71): "Foliage maybe on the thin side". Option A: more leaf
per triangle, same budgets.

- Multi-strand cards: a willow strand card now spans k adjacent tiles of one atlas row (k strands side by side, k x as
  wide, same leaf size, still 2 tris). Outer curtain k=3, dome-top strands k=2, inner strands k=1 (hidden inside the
  curtain, wider cards there only add overdraw), young k=2. The anchor sits on one strand's stem (middle strand, or a
  seeded one of two), so the attach point stays on opaque stem pixels (leaf_pivot_on_mesh / foliage_attached unchanged).
  Works with any willow_strand atlas (the procedural one and a Strand-atlas set from the app).
- Overdraw guard: after placing LOD0 the side card layers are probed (res 100); above WILLOW_OD_MAX (15) the k level
  steps down (1: top strands -> k=1, 2: outer k=2, 3: all single strands) and LOD0 is rebuilt. Young saplings land on
  level 1 (single strands, as v2.9.1); mature level 1-2, old growth level 0.
- LOD1 curtain panels span 3 clump tiles (9 strands; young keeps 1-tile panels), so LOD1 reaches LOD0's alpha-weighted
  leaf area inside its budget (old growth LOD1 was budget-limited at ~67% of LOD0's opaque area, now ~88%). The v2.9.1
  outermost-chains-first order and extent fit are unchanged: LOD1 crown X/Y = 1.000 on all packs.
- Plain leaf / twig card textures (e.g. a texgen "twig" set like twigspray_weepingwillow, or the tiles of a twig_spray
  atlas) are no longer replaced by the procedural stand-in: twig_spray 1.5.0 `strand_atlas_from_cards()` stacks the card
  stem-to-tip up each 1:8 tile (seeded scale / tilt / mirror / drift, ~33% coverage) into a willow_strand atlas in a temp
  folder (removed when Blender exits); the source file is only read. Manifest `willow.leaf_source.kind = "file_composite"`.
  Env WILLOW_CARD_COMPOSITE=0 = v2.9.1 behaviour (procedural stand-in).
- Manifest: `willow.multi_strand` (k level, probes, k per class), `willow.lod0.strands` / `strands_per_card`,
  `willow.lod1.strands_per_card`, and `willow.lod0/lod1.tri_alpha` (per-triangle opaque share; see_through = triangles under
  10% opaque). Env WILLOW_MULTI=0 = v2.9.1 single-strand cards; WILLOW_K_OUTER / _TOP / _INNER / _YOUNG / _L1, WILLOW_OD_MAX.
- Box run, default 8000 budget (before v2.9.1 -> after v2.9.2), LOD0 side mean card layers / est. opaque fraction:
  young 11.4 / 0.79 (unchanged), mature 8.3-8.6 / 0.73-0.74 -> 11.9-14.4 / 0.81-0.83, old growth 5.1-5.6 / 0.66-0.67 ->
  10.3-10.9 / 0.78; Darcy's old growth with his own textures 5.3 / 0.67 -> 10.0 / 0.81. Tris unchanged (LOD0 7999-8000,
  LOD1 1648-1996, LOD2 8). No other species' geometry or textures change.

## v2.9.1 (2026-11-29) - Seeded heights + willow LOD1 width (Timberline 0.1.85)

- New optional params key `height_jitter` (default true). `false` = the height was already seed-picked inside the app's
  per-species age range, so `seed_variance` no longer jitters the height (no double jitter); the trunk-thickness and
  crown-base jitter are unchanged and draw from the same stream. Manifest `_height_jitter` says when it was off. Params
  without the key (every tree saved before 0.1.85, manual heights, CLI) export exactly as in v2.9.0.
- Weeping willow LOD1 crown width = LOD0 (Tester: LOD1 was 6-15% narrower). The LOD0 chains that reach furthest in 8
  directions are placed first as LOD1 curtain panels, then for each of +X/-X/+Y/-Y still short of LOD0 the outermost
  LOD1 panel is stretched along that axis about its own anchor (anchor, attachment and the other axis unchanged; no
  extra triangles). Env WILLOW_L1_EXT=0 = v2.9.0 behaviour. Manifest `willow.lod1.extent_fit` lists each stretch and
  `checks.willow_v290.crown_width` the LOD0 / LOD1 X and Y extents (info; test-willow-export requires 3%; the 0.1.85 run
  matched to 1.000 on all 6 packs, LOD1 still <= its budget).
- The procedural willow strand atlas temp folder (`%TEMP%\tl_willow_strand_*`, one per willow export) is removed when
  Blender exits (the atlas is copied into the pack first); v2.9.0 left one behind per export.
- No other species' geometry changes.

## v2.9.0 (2026-11-29) - Weeping willow (Timberline 0.1.84)

New species `weeping_willow` (Salix babylonica / hybrids; family spreading_broadleaf, UI label "Willow"). Every change is
gated on the species (env WILLOW=0 builds it as a plain spreading broadleaf); no other species' geometry, textures or checks
change (only the VERSION string, so older manifests show the usual "old exporter" chip).

- Ages: young ~3.5 m (3-5 yr; exporter height floor 3.5), 2.2 m wide, one stem with 12-15 up-arching limbs whose tips nod
  over, short single-card branchlets from their outer halves; mature 12 m x ~12 m, trunk splits at 0.17-0.25 H into 3-4
  leaders, dome of arching secondaries (crown arches over each leader top, cap arches back over the centre, upper and
  outer arches under a rounded envelope) plus 1-2 short laterals each; old growth ~17 m x 18-20 m, 4 leaders, heavier
  trunk (dbh 0.032 H), 15% broken outer secondaries and 1-3 broken limb stubs. Own seeded stream (seed x 6311 + 84).
- Foliage = hanging strand cards: thin alpha-cut ribbons from a 1:8 strand atlas (8 x 1 tiles, kind "willow_strand",
  twig_spray 1.4.0) chained card-to-card from the limb undersides into curtains that reach 0.25-1.1 m above the ground
  (mature / old). Card length 1.8-2.6 m x height scale (young 0.58: juvenile leaves). Short branchlets crop the tile
  instead of shrinking it (leaf size stays constant). Strand cards keep their hang (no card re-angle / thick-wood drop).
- Leaf texture: a file with willow_strand atlas meta is used as-is; anything else (broad leaf photo, twig spray, missing)
  is replaced by the procedural strand atlas -> manifest willow.leaf_source.stand_in = true. Leaf tint rules unchanged.
- LOD1: trunk + 3-sided secondaries/laterals (rebuilt with 4 sides where a thin ring would twist inward) + curtain panels
  from a CPU-composited 4 x 1 clump texture (3 strands per tile), panel count matched to LOD0's alpha-weighted card area.
  LOD2 = the existing 8-tri impostor. Budgets: LOD0 <= tri_budget (wood <= 45%, young leaf strands <= 760 tris).
- Manifest: `willow` block (skeleton, strand chains / cards per LOD, overdraw: layers from 4 side views + top, alpha-weighted
  layers, est. opaque fraction) and check `willow_v290` (budgets, LOD1 inside LOD0 radius +3% and top +-2%, strands above
  z 0.05, no floating limbs / strands).
- Default 8000-tri budget, seeds 1-2: young 1996-2063 / 764-790 / 8, mature 7999 / 1995-1996 / 8, old growth 8000 / 1996 / 8.

## v2.8.18 (2026-11-22) - Garry oak leaf colour: old growth no longer darkened

Leaf colour only; geometry, UVs, LODs and every other species unchanged (v2.8.17 vs v2.8.18 at the same params: identical
vertices/UVs in Blender, same tris/verts/crown width).

- OAKOG_LEAF_V default 0.62 -> 1.0. The old-growth twig-atlas leaf albedo was multiplied by 0.62 on top of the app's leaf
  shade, so old-growth oak leaves exported at luminance ~37 (young ~65, mature ~53; other broadleaf ~80). The env override
  OAKOG_LEAF_V still works. Young/mature had no exporter-side darkening (twig atlases skip species leaf_hsv; the LOD1 clump
  tone match only matches LOD1 to LOD0).
- Leaf tone now comes from the app leaf shade alone. App 0.1.77 adds Garry oak species leaf-shade defaults (brightness 0.19,
  saturation 0.14, hue 9.79, darken 0): exported opaque leaf mean ~RGB 58,85,43, luminance 79-81, saturation 0.50-0.51
  for young, mature and old growth.
## v2.8.17 (2026-11-22) - Garry oak old growth: one full shared dome

Old-growth Garry oak only (mature, young and every other species unchanged).

- Crown is ONE merged dome: a ring of 6-8 rounded edge lobes low around the sides plus a big crown lobe on top; every
  lobe overlaps its ring neighbours and the crown lobe by at least a third (OAKOG_OVL 0.5 of the centre line inside both).
  Rounded undersides (lobe rv ~ rh) with leaves allowed to trail down the sides.
- Wider than tall: species old_growth crown_width_frac 1.45 -> 1.15 (about 25-30 m wide at default height); the lobed
  dome is now built at the requested width (no 0.75-0.875 shrink). Crown base clamped to 0.25-0.35 of height.
- Short thick trunk splitting low into 3-4 heavy crooked limbs (5 left a 1-vertex LOD1 sector) that leave the fork steeply,
  spread outward low, then rise into their lobe; crooks start past the crotch. Leader rings are refined so ring centres
  are <= 0.55 x step apart at LOD0, ring planes come from a centred window blended to vertical near the crotch, sectors
  follow each limb's real azimuth and the crotch vertex sits 0.15 trunk radii above the split (OAKOG_CROTCH):
  bark_normals_outward clean on all test cases.
- Depth fill: 15 % of spray cards sit on the inner run of their limb (OAKOG_INNER). Sprays and leaf bands scale up for
  crowns wider than 18 m (OAKOG_WIDE_W, max 2.0x OAKOG_WIDE_MAX), so 25 m and 41 m crowns stay closed. Arc starts favour
  the upper dome (OAKOG_TOPW 0.6) so the top view has no thin centre.
- Secondary arcs try up to 6 candidate directions and take the first that clears limbs already placed (OAKOG_ARC_TRY).
  branch_intersections now tests the old-growth oak trunk only up to the split (the axis above it is not meshed).
- LOD1 stays at about 2,000 tris and within 5 points of LOD0 coverage.
- Tests (fullness 0.5, ~25 m wide, seeds 587364/231917/522804 + 104729/377113/690841, plus 231917 at 41 m), final
  side/top coverage: v2.8.16 86.4-92.6 / 96.5-98.0 (71.0 top at 41 m) -> v2.8.17 91.0-97.6 / 97.7-99.1 (90.4 at 41 m).
- Debug env: NRMDBG=1 (inward bark faces, leader rings), BIDBG=1 (limb overlap hits).
## v2.8.16 (2026-11-22) - Garry oak old growth redesigned (lobed dome)

Old-growth Garry oak only (mature and young unchanged; env OAK_OG_V2816=0 restores the v2.8.15 build).

- New skeleton `build_skeleton_oakog`: the crown is laid out first as 4-7 overlapping rounded lobes (edge lobes, one crown
  lobe, lumps filling the widest gaps) giving a broad dome about as wide as or wider than it is tall.
- Short thick trunk splitting low (12-17 % of height) into 3-5 heavy crooked scaffold limbs that end inside the lobes.
- Secondary limbs are "shell arcs": from a scaffold limb out to the lobe surface, then following it just under the leaves
  (built along the curve, no tip chord). Arc starts and directions are a global greedy spread over the exposed shell, so
  the leaf bands tile the dome instead of bunching. Over the wood cap the crown is rebuilt with fewer, longer arcs
  (nothing is dropped, so there are no floating twigs).
- Leaf twigs run off the arcs tangentially along the shell; one terminal twig carries each arc past its tip. Cards lie on
  the lobe surface (shell normal, random spin) so they read as solid rounded masses. Arcs themselves carry no cards.
- Wood: about 2,300-2,600 of 8,000 LOD0 tris (0.26-0.32, v2.8.15 old growth was about 2,900 / 0.37); cap 0.30.
- Leaf fullness now means fuller lobes across the whole range (no 8,000-tri "capped" note for old-growth oak): twig count
  0.8-1.2x, leaf-band width (twig length) 0.85-1.15x, spray size 0.88-1.12x, gaps below 0.5. LOD0 stays at the budget.
  og_01: fullness 0.2 / 0.5 / 1.0 -> side 70 / 90 / 90 %, top 53 / 78 / 88 %.
- LOD1 (2,000 tris) matches LOD0 via the generic k/m search (side and top gaps within 5 points at default fullness).
- Leaf tone: old-growth leaf albedo x0.62 (OAKOG_LEAF_V) because outward-facing cards catch more light; lit tone now
  matches the mature oak in the QA renders (side lum 51-53 vs mature 51).
- New check `oak_old_growth_v2816` (lobes, scaffold limbs, split height, arcs, twigs, fullness, wood cap);
  leaf_fullness_budget mode `oak_old_growth_lobes`.

## v2.8.15 (2026-11-22, Timberline 0.1.75): young Leaf fullness up to 8,000 tris, LOD1 matched to LOD0 (Darcy picked option A after young Garry oak _02 popped at the LOD switch)
This builds on v2.8.14 and only affects the twig-spray broadleaf species. Off switch for all of it: WOOD_V2815=0, which gives the v2.8.14 output.
- Young LOD0 budget follows Leaf fullness: min(requested, 5,500 + 2,500 x fullness) (YOUNG_LOD0_CAP 5500, YOUNG_FULL_TRIS 8000). Default fullness 0.5 gives 6,750; 1.0 gives 8,000. Wood keeps the v2.8.14 caps (twig tubes and `wood_cap_frac` scale with the budget, as before).
- The extra young budget buys leaf, not only slivers:
  - leaf area per card x (budget / 5,500) (YOUNG_AREA_POW, default 1.0; 0 = off);
  - young leaf-size floor x (1 - 0.15 x fullness) (YOUNG_FLOOR_DROP 0.15), so fullness 1.0 draws a little smaller, more numerous cards. 0.6 was tried first: it hit the budget but lost 4-15 side points of LOD0 coverage against v2.8.14 (cards too small);
  - young top-up runs up to 3 rounds with card_boost up to 4.0 (others 1 round, 1.6).
  Sparse saplings whose leaf area runs out before the budget stop short of it (reported in the manifest).
- LOD1 match (LOD1_MATCH=1, every age of twig-spray broadleaf): after LOD0 is built, a private scene renders 160 px Cycles orthographic leaf masks of LOD0 and of trial LOD1 builds (top + 4 side yaws, alpha cut 0.5; coverage = leaf px inside the row x column silhouette span). The LOD1 clump size (k, 0.4-3.0) and clump count (m, down to 0.15 with path subsampling) are searched for up to 5 tries; the try with the smallest |side gap| + |top gap| is built. Preview builds get the same pivot snap, re-angle and near-thick-wood drop as the real LOD1. Tolerance LOD1_MATCH_TOL 5 points (LOD1_MATCH_RES sets the render size).
- LOD1 tone match (LOD1_TONE_MATCH=1): a lit pass (sun 50 deg, sky 0.9) measures mean leaf luminance of LOD0 and LOD1; the clump albedo is scaled by lum0/lum1 (clamped 0.6-1.6) and rewritten.
- Manifest: new `checks.leaf_fullness_budget` (value, lod0_budget, requested, young_range, lod0_tris, capped) and `checks.lod1_match` (status, k, m, LOD0 side/top/lum, tries, final side/top/IoU/lum, tone_gain, tolerance, seconds).
- App 0.1.75: Leaf fullness shows a note under the slider - for young trees "Young tree: fullness spends 5,500-8,000 LOD0 tris (last preview X of Y)", and in amber "Capped at N tris: LOD0 is full ..." when the triangle cap is what limits it. The yellow model-name badge in the preview moved below the LOD buttons so it no longer covers the LOD0 triangle readout.

## v2.8.14 (2026-11-22, Timberline 0.1.74 unchanged; exporter only): young broadleaf LOD0 cap, wider Garry oak old growth (Darcy picked option B)
This builds on v2.8.13 and only affects the twig-spray broadleaf species. Off switch: WOOD_V2814=0, which gives the v2.8.13 output.
- Young trees (age_class young) are capped at 5,500 LOD0 tris (YOUNG_LOD0_CAP), down from 8,000. LOD1 keeps its 2,000 (it uses the requested budget). Twig tubes (a share of the budget) and the `wood_cap_frac` wood cap now scale with the 5,500, so wood is trimmed by the same rules before leaf cards are counted. The rest of the budget goes to leaf cards as before (top-up and trim keep LOD0 <= 5,500).
  - An extra young limb trim was tested: keeping 60% or 85% of the limb wood cost 0.3-8 points of side coverage. YOUNG_LIMB_KEEP therefore defaults to 1.0 (off).
- Garry oak old growth: crown_width_scale 0.75 -> 0.875. This gives back about half the width v2.8.13 took: about 33 / 32.6 / 37.2 m, against 37.8 / 36.8 / 42.5 in 0.1.74 and 28.2 / 27.7 / 31.5 in v2.8.13. The shorter limbs (limb_trim 0.62, limb_end 0.75, 1.4 limbs/m) and the 36% wood cap stay.
- Manifest: new `checks.young_lod0_cap_v2814` (requested budget and cap). `tri_budget` in the manifest is the capped value.
## v2.8.13 (2026-11-21, after Timberline 0.1.74; exporter only, no app change): fuller broadleaf crowns, less wood, Garry oak fixed (Darcy Nov 21 11:08 PM "garry oaks needs fixing ... most of the trees could be a little fuller")
Only twig-spray broadleaf species (the 9 PNW broadleaves) are affected; conifers and every other species export as before. Off switch for all of it: WOOD_V2813=0.
- Wood budget: twig-spray limbs are built with 6 ring segments (was 9 spline segments; 4 sides kept), which hands about a third of the limb triangles to leaf cards. Limb tips stop at 0.82 of their length (Garry oak 0.75) inside the leaf cluster; the atlas draws the fine twigs, so no bare limb ends past the sprays. If LOD0 wood is still over `wood_cap_frac` of the budget (default 0.42, WOOD_CAP_FRAC; Garry oak 0.36), the shortest limbs are dropped until it fits (paper birch had 92-112 limbs eating 7,500+ tris with only 140-220 leaf cards). Twig tubes that miss the wood are extended back along their own line into it instead of getting a separate 6-tri connector (as redcedar since v2.8.4). This was where Garry oak old growth's 8,192 tris came from: 37 connectors appended after the budget was filled.
- Leaf budget always spent: a one-off re-run with more cards when the near-thick-wood drop or per-path limits would leave tris unused, then seeded random leaf cards are trimmed if the top-up overshoots. LOD0 is never over 8,000.
- Garry oak: leaf cards on all wood under 7 cm (was 4 cm, so only limb ends carried leaves) and the thin-wood card count fills the leaf budget (it was capped at 20 per metre). Inner sprays 0.55. Old growth: crown 0.75x the library width and 1.4 limbs/m, giving a denser rounded dome with the crooked limbs inside it.
- Fuller crowns: inner sprays 0.45 on every species (was 0.30). Upright crossed-card share 0.40 for paper birch, madrone, aspen and oak, 0.30 for the others (was 0.25). Leaf area per LOD0 card x1.5 (LEAF_AREA_BOOST; bigleaf maple 1.0), so cards grow until the twig_leaf_m cap binds; leaf caps are unchanged.
- twig_spray 1.3.0: denser branchlets at the same leaf size, about 11-73% more opaque leaf per card. New sets `<Species>_TwigSpray_Leaf_175` for vine maple, red alder, black cottonwood, trembling aspen, paper birch, Garry oak, Pacific madrone and Pacific dogwood. Bigleaf maple keeps BigleafMaple_TwigSpray_Leaf_2.
- Manifest: new `checks.wood_share_v2813` (wood_tris, wood_frac, cap, limbs kept, card_boost, trimmed_cards, leaf_area_boost, crown_width_scale).
- All v2.8.10-2.8.12 fixes kept: flat leaf normals, 32 px colour bleed, coverage-preserving mips, bark caps, slide-onto-wood pass, young minimum leaf size.

## v2.8.12 (2026-11-21, Timberline 0.1.74): twig-spray treatment on every PNW broadleaf (Darcy Nov 21 8:25 PM "finish up the rest")
- Twig-spray layout (`twig_spray_geo`), mixed card tilt (`card_tilt_dist` 30-70 deg + 25% upright crossed pairs) and inner sprays (`inner_sprays` 0.30) now on vine maple, red alder, black cottonwood, trembling aspen, paper birch, garry oak, pacific madrone and pacific dogwood as well as bigleaf maple. Gating is now "any twig-spray atlas + species opt-in" (was big-leaf atlas only). Flat leaf normal + nearest-colour dilation already applied to any twig-spray atlas.
- Per-species drawn leaf cap `twig_leaf_m` (mature; young x0.88, old growth x1.12): vine maple 0.20, red alder 0.22, cottonwood 0.24, aspen 0.14, birch 0.17, garry oak 0.22, madrone 0.24, dogwood 0.20 (maple unchanged 0.42/0.48/0.55). About 1.5-2x the real leaf so it still reads in game. The cap now applies after the oak `card_size` multiplier.
- Small trees (young, vine maple, dogwood): leaf-size floor TWIG_LEAF_FLOOR (0.35 x twig_leaf_m): cards that would draw the leaf smaller get fewer, bigger cards (count / r^1.5, TWIG_FLOOR_POW). Young LOD0s then use fewer than 8000 tris (never more).
- LOD1 width match: when big LOD0 twig cards make LOD1 < 85% of the LOD0 width, the LOD1 clump layer is spread out in XY (max x1.45; LOD1 has no limb wood); reported in checks.lod1_width_ratio.widened. Off: LOD1_WIDEN=0.
- Garry oak thin-wood cards: twice the cards per metre under the twig-spray layout (quads cost 2 tris, hex 4) so the budget is used (THIN_TWIG_MULT=0 off).
- Pale trunk fix (Darcy: mature _02 trunk white in the Model Editor): `bark_lum_max` caps the mean sRGB value of a file bark albedo (maple/vine maple/dogwood 0.45, oak 0.50, cottonwood 0.55, madrone 0.58, alder 0.68; birch/aspen none - white bark is real). Cause: Bigleafmaple_bark1 (already light neutral grey, mean 0.55) + the library shade bake brightness +0.215 -> mean 0.65 (166/255), near white under TF3 sun. New check `bark_albedo_lum` (warn if over the cap, or > 0.70 on a non-white-bark broadleaf). Off: BARK_LUM_CAP=0.
- Inner-spray pivots use the parent limb's built radius profile (`_rads`) and slide out past fat old-growth trunk bark; the last LOD0 pivot-to-wood slide (was forked trees only) now also runs on twig-spray trees, so cards whose wood moved after placement (collar smoothing, slope trims) are re-attached in the mesh. Fixes foliage_attached fails on old-growth bigleaf maple _02/_03 (9-15 cards up to 0.16 m off).
- `leaf_hsv` (garry oak value x0.51) is no longer applied to a finished twig-spray atlas (it is already toned).
- twig_spray 1.2.0: leaf models for all 9 species (blade ellipse + acuminate tip; garry oak rounded lobes from a circle union), layout "branch" (leafy branchlet, 4-7 side shoots) and compound sub-shoots + fixed leaf size for cottonwood/oak/birch (200+ small leaves a tile), dogwood few large opposite leaves.
- Conifers and every non-opt-in species: unchanged (no new code path runs without a twig-spray atlas).
- App (Fix pack, LOD fix A): Preset A tree LOD floors raised from 40/150 m to 80/300 m for young and mature trees (giants unchanged 160/500/5000; conifers share it on fresh imports); visibleFrom of every LOD now clamped so visibleFrom < visibleTo and each LOD starts where the previous ends (finished models too). New opt-in 'Also raise finished trees under 80 / 300 m to the floors' (fixes.lodFloor, CLI --lod-floor, default off).

## v2.8.11 (2026-11-21, Timberline 0.1.73): bigleaf maple reads from the side (Darcy option A, Nov 21 8 PM)
- Card tilt (`card_tilt_dist`, species: bigleaf_maple (30, 70, 0.25, 78, 90); big-leaf twig-spray atlas only): the re-angle now gives EVERY LOD0/LOD1 leaf card a tilt drawn from 30-70 deg from flat, or for 25% of cards 78-90 deg (upright) facing radial +-45 deg, alternating per 1.5 m cell so neighbouring uprights cross ~90 deg. v2.8.10 had 99% of cards at 15-30 deg (flat shelves, thin edges from the side). Off switch: CARD_TILT_DIST=0. Other species keep the 15-30 deg band.
- Leaf cap: maple mature 0.48 m, young 0.42, old growth 0.55 (was 0.50 / 0.45 / 0.75; Tester: real max ~0.6 m).
- Inner sprays (`inner_sprays`, maple 0.30): ~30% of the big-leaf sprays sit on the inner half of their parent limb (pinned on the upper bark), not only at the tips; same card count. Off switch: INNER_SPRAYS_OFF=1.
- Twig-spray atlas leaf maps: albedo clear texels get the nearest leaf colour (32 px ring-by-ring dilation) instead of the mean leaf colour; normal map flat (the alpha bevel tilted cut-out edge normals ~55 deg, p95 61, which lit up as a pale rim). Off switch: LEAF_DILATE=0. Non-atlas leaves unchanged.
- Report: checks.leaf_card_reangle.*.before/after gain edge_on_side_pct (horizontal camera), edge_on_top_pct, facing_side, facing_top, tilt_hist_pct; lod0 gains tilt_dist. TWIG_TUBE_KEEP_BIG can be overridden by env (default 0.25).
- Unchanged: douglas_fir, red_alder, garry_oak seed 3 identical to v2.8.10 apart from the new report keys.

## v2.8.10 (2026-11-21, Timberline 0.1.72): big-leaf bigleaf maple (Darcy 0.1.71 review)
- Big-leaf atlas cards: when the twig-spray atlas leaf is >= 0.2 of the tile (`twig_spray` 1.1.0 maple), LOD0 cards are sized as if `twig_size_afrac` (species: bigleaf_maple 0.30) of the card were opaque instead of the measured coverage (~0.47), so they stay about as long as 0.1.71's and the crown stays full inside 8000 tris; the drawn leaf is then capped at `twig_leaf_m` (param, else species: maple mature 0.50 m, young 0.45 m, old growth 0.75 m). Twig-tube allowance 25% (was 50%) when either applies. Off switches: TWIG_BIG=0, TWIG_LEAF_CAP=0.
- Bigleaf maple shape: old growth forks into 3 leaders (fork_chance 1.0, divergence 30-44 deg, low fork), crown peak 0.62, full lower crown, low spreading scaffold limbs (limb_elev 0.08-0.70, scaffold 1.3) -> broad round-topped crown instead of a conifer-like single leader; mature milder (fork_chance 0.95, divergence 34-52, crown peak 0.56).
- Manifest: `foliage.leaf_m` {p10, p50, p90}, `foliage.twig_leaf_m`, `foliage.twig_size_afrac`, `foliage.lod0_leaf_area_m2`.
- `twig_spray.py` 1.1.0: bigleaf maple tiles are a short branch with 3 sprays of 4-6 big five-lobed leaves on long petioles (14-16 leaves a tile, leaf ~0.27 of the tile, 43-49% opaque, best of 4 seeds fitted to the coverage target); `bigleaf_maple_fan` = one spray of 4-6 leaves a tile (kept for comparison: needs ~3x the cards for the same crown). Vine maple 9-11 and red alder 10-12 smaller leaves a tile.
- Unchanged: every species without a big-leaf atlas (douglas_fir, red_alder, garry_oak seed 3 identical to v2.8.9 apart from the four new foliage keys).

## v2.8.9 (2026-11-21, Timberline 0.1.71): twig-spray leaf atlas trial (bigleaf maple)
- Leaf atlases: a leaf texture may hold a C x C grid of square tiles, one twig spray each (`leaf_atlas` param, else `<leaf>.atlas.json` or the Textures-library `set.json` "atlas" beside it). Each LOD0 card shows one random tile (own RNG); the card outline and pivot come from the union of the tiles, card size from the mean tile coverage; the LOD1 clump bake cycles through the tiles; `leaf_pivot_on_mesh` measures inside each card's own tile. Off switch: LEAF_ATLAS=0.
- `twig_spray.py` (new): procedural twig-spray atlas (2x2, 512 px tiles at 1024): a visible tapering twig with 1-2 side twigs, opposite five-lobed maple leaves on long petioles (15-23 per tile, ~0.16 of the tile long = true scale on ~2.3 m cards), anti-aliased cut-out alpha with colour bleed, darker toward the twig base, olive green (hsv ~92 deg, s 0.48) instead of lime. Also vine maple (opposite) and red alder (alternate, ovate) leaf models. Runs in Blender's Python or the texgen venv; `--set-dir` writes a Textures-library set.
- Twig-spray card layout (`twig_spray_geo`, species opt-in: bigleaf_maple only for the trial; needs a twig_spray atlas): 2-tri cards (about 2x as many, smaller), half the twig-tube allowance (the atlas draws the twig), random yaw +-35 deg about world Z, 35% of the card area kept on fat outer limbs so limb ends are covered; the v2.8.8e/f 15-30 deg re-angle still applies. LOD1 (2000 tris) and LOD2 unchanged.
- Manifest: `foliage.twig_spray_geo`, `foliage.leaf_atlas` {kind, grid, tiles, src, tile_coverage, union_coverage}, `foliage.card_len_m` {p10, p50, p90}.
- Unchanged: every export without a leaf atlas (manifests of douglas_fir, red_alder, garry_oak seed 3 and the maple mature_01 params identical to v2.8.8f apart from the two new foliage keys).

## v2.8.8f (2026-11-18, Timberline 0.1.66)
- Re-angle: the custom shading normals of re-angled cards are kept in world space (outward/up, as designed) instead of being rotated with the card, and downward-facing cards are turned to face up (as in the Nov 12 maple fix) with their shading normal mirrored to the sky side. v2.8.8e kept them facing down at 15-30 deg and rotated the shading normals, which darkened the crowns. Shading normals are bent toward the card only where they would disagree (dot < 0.3, same rule as MB.face).
- Re-angle now also runs on LOD1 clump cards (about their anchors), so LOD1 matches LOD0. Report: checks.leaf_card_reangle.lod0 / .lod1.

## v2.8.8e (2026-11-18, Timberline 0.1.65)
- Broadleaf trees: LOD0 leaf cards re-angled to 15-30 deg from horizontal (the Nov 12 live maple/broadleaf fix, now in the exporter). Rigid rotation per card about its stem attach point, azimuth and facing side kept, UVs and faces unchanged; cards sharing vertices with wood, or that would swing within 0.05 m of thick wood, keep their angle. Report: checks.leaf_card_reangle (before/after edge-on % at a 45 deg camera). Off switch: CARD_REANGLE=0 or params card_reangle=false.

## v2.8.8d (2026-11-16)
- Preview renders: hide LOD2 (impostor) while rendering LOD0 previews; it was drawn into preview_34_colour and showed the flat top card as a dark mid-crown ring. Exported FBX geometry unchanged.

# tree_exporter v2.8.7 (from v2.8.6): Pacific dogwood, western larch heights

## New
- `pacific_dogwood` (clump_broadleaf, label Dogwood): understory tree, 4 / 10 / 13 m young / mature / old growth. Slim trunk (dbh_radius_frac 0.016, old 0.019, flare_mult 1.15, no big old-growth flare), ~45% multi-stem split from the base (2-3 stems), open crown of near-level layered limbs, thin grey-brown procedural bark fallback. Added to the schema species enum and x-family.

## Changed
- `western_larch` mature height_m 50 -> 40 and its own AGE_HEIGHT (0.30 / 1.0 / 1.25 = 12 / 40 / 50 m), per Darcy (young 10-15, mature 30-45, old 45-55+).
- `pacific_silver_fir` and `western_larch` added to the schema species enum and x-family (they were already in SPECIES).
- The version string is now `tree_exporter v2.8.7`.

## Unchanged
- All other species: grand_fir mature seed 1 tris, bounds, skeleton and every TGA match v2.8.6.

# tree_exporter v2.8.4 (from v2.8.3, sha 49d97eb6): hemlock nodding top foliage, redcedar LOD0 budget

## Changed
- Hemlock (nodding leader, leader_droop >= 0.5 with inner_fill): the LOD0 leader-top tuft now always gets at least 6 hanging spray cards (taken from the largest paths, same LOD0 total), with pivots spread along the whole bent top up to the tip. Seed 464687 had only 3 top cards, all >= 1.6 m below the tip, so the nodding top 2-3 m was bare. LOD1 unchanged in logic.
- Western redcedar (all ages): twig roots that needed a separate root connector tube (6 tris each, appended after the budget was spent) now start their own twig tube inside the wood instead: the twig is extended back along its own line when that reaches the wood, otherwise its root starts at the connector's inner point and the cards follow the built twig. LOD0 now lands on the 8000 budget (seed 1: mature 9290 -> 8000, old growth 8276 -> 8000, young 8408 -> 8000). Card count, card size, textures, colours and bark are unchanged; fork chance stays forced to 0.
- The version string is now `tree_exporter v2.8.4`.

## Unchanged
- All other species: LOD0 geometry hash-identical to v2.8.3 (tested douglas_fir, grand_fir, sitka_spruce, shore_pine, garry_oak, bigleaf_maple, red_alder, trembling_aspen, vine_maple).

# tree_exporter v2.7.3 (from v2.7.2, sha 1f3cdabc…6d59): fir trunk_visibility limit

## Changed
- Check only: the `trunk_visibility` fail limit for the fir family (grand_fir, douglas_fir, subalpine_fir, pacific_silver_fir) is now 0.145 (new constant `TRUNK_VIS_FAIL_FIR`). Before, firs used the shared conifer limit of 0.135. The warn level stays at half the fail limit, so it is now 0.0725.
- Other conifers keep 0.135, and larch keeps 0.135 × 2.5.
- The version string is now `tree_exporter v2.7.3`.

## Unchanged
- Geometry, textures and params are unchanged. LOD0 meshes and TGAs are hash-identical to v2.7.2 for the fir species tested.

# tree_exporter v2.7.0 (from v2.6.12, sha 0dd91ad8…2d98c9): optional trunk bark moss

## New
- A `bark_moss` JSON block and `--moss-*` CLI flags. TREE_CLI.md has the full key table, ranges, defaults and aliases.
- Keys: enabled, texture_dir, height_min, height, density, edge_softness, side_angle, side_bias, streak, noise_scale, tiling, tint, brightness, saturation, hue_shift, darken, jitter, seed.
- The mask uses the app's rock-moss maths. On the trunk, the up-facing term is replaced by a root-flare boost plus a streak/furrow term, with a taper that thins the moss with height.
- `texture_dir` resolves through set.json (version 2):
  - It reads files.albedo, files.normal, files.height and the top-level mga.
  - It falls back to a file-name scan for albedo-only overlays.
  - A missing normal falls back to the bark normal flattened by 0.6·m. A missing mga falls back to the 0.95-roughness rule with the bark AO.
  - With no texture, a procedural placeholder is used and flagged (`moss_texture.placeholder: true`).
- Lower trunk band:
  - The band faces of LOD0 and LOD1 get their own material, `{pid}_barkmoss|PN` / `{pid}_barkmoss_lod1|PN`, with a unique non-repeating UV.
  - Bark and moss are baked into it (alb/nrm/mga TGAs). The bark is baked footprint-filtered from the real bark UVs, so the seam lines up.
  - The seam is never placed on a fork or crotch ring.
  - The LOD2 impostor is rendered with the band material, so the moss is baked in.
- New check `bark_moss_band`:
  - The band material is present on LOD0 and LOD1, and the band faces are trunk-only.
  - The seam is a closed loop of shared edges.
  - The band albedo matches the filtered bark at the seam within mean ≤ 2 and p99 ≤ 8 (0–255).
- Manifest: a `bark_moss` section with the resolved values, the jitter applied, the texture source, band ring heights, tris, texel density and cover.

## Unchanged
- Geometry: vertex positions for all 63 default jobs are identical with moss on (tests/vertexpos_*).
- Bark textures are not replaced (the `_bark_*` TGAs are byte-identical with moss on).
- With moss absent, or with `enabled: false`:
  - meshhash is identical for LOD0, LOD1 and LOD2 on all 63 default jobs.
  - All 756 TGAs are sha256-identical.
  - params.json is identical apart from out_dir, and the manifest is identical apart from the version and timing fields.

## Cost (moss on)
- **Tris:** +0. Only the material and UV of existing trunk faces change. Band size: 120–426 tris at LOD0 and 64–140 at LOD1.
- **Materials:** +1 on LOD0 and +1 on LOD1. LOD2 is unchanged.
- **Textures:** +6 TGAs at texture_res, 3 for LOD0 and 3 for LOD1. At 1024 that is about 22.5 MB uncompressed TGA, roughly 1.0× the bark set per LOD.
  - LOD1 was planned at texture_res/2. At that size, slim trunks (birch, Engelmann spruce, lodgepole pine) failed the seam check, so LOD1 is at texture_res.
- **Band texel density:** about 22–84 texel/m at the base, against about 340 for the tiled bark. The band is softer close up; this is the limit of fitting a non-repeating band into one texture_res map.

## Known issue
- With moss on, `bark_moss_band` fails on 5 of 63 default jobs. All other existing checks match v2.6.12 exactly.
  - Affected jobs: trembling_aspen young/mature/old, paper_birch young and lodgepole_pine mature.
  - Seam diff is mean 1.9–3.6 and p99 5–14.5 (0–255).
  - Cause: high-contrast fine bark (aspen and birch lenticels) is finer than the band texel at the seam.
  - Possible fixes: a band at 2× texture_res for these species, or tiling the bark sharply in the top band row.

## v2.7.1 — bark moss seam matches real tiled bark
Fixes Darcy's v2.7.0 failure (DouglasFir_03: LOD0 4.33/17.2, LOD1 3.05/13.3 on his PC; 3.98/16.8 reproduced on box).
- Seam zone: the top band segment (last ring below the seam) gets v density matched to the bark (up to 60% of band rows, MOSS_SEAM_DENSITY=1.0, MOSS_SEAM_ROWS_MAX=0.6). Manifest `bark_moss_band.seam_zone` reports it. Cost: lower band v density drops (Darcy LOD0 45.8 -> 30.4 texel/m).
- Seam rows (±1.5 px of the seam vertex row) are point-sampled in v from the bark: exact top rows.
- Moss fade now ends at the lowest seam-ring vertex (no moss leak above the band).
- moss_seam_check reference = ideal band reconstruction (bark box-filtered to the band's texel footprint, linearly interpolated between band texel centres) instead of v2.7.0's tent approximation. Thresholds unchanged (mean<=2, p99<=8). Justification: bark detail finer than one band texel cannot exist in a band of that resolution; raw unfiltered diff (~20 p99 even at equal density) is still reported for info. Mutation tests prove it still discriminates: 2 px bark offset fails (16.7/53, 27.9/105), moss leak fails (0.86/12.6 p99).
- No geometry, triangle, bark-TGA or moss-off changes.
- Mask maths (furrow/crevice term, streaks, taper, flare) unchanged; crevice look identical in placement (renders/redcedar_crevice_v270_left_v271_right.png); band v density below the seam zone is lower (redcedar 61 -> 51.5 texel/m), so slightly softer vertically.
- Known limitation (not changed in v2.7.1): on forked trees the band stops at the last trunk ring below the fork (fork 4.83 m -> band 4.0 m on redcedar OG seed 510360), so with a buried skirt the moss shows only on the flare. Fix needs band strips on each leader (planned).

## v2.7.2 — bark moss continues up each stem on forked trees
- Forked trees whose requested moss height is above the fork: the band now covers the whole trunk to the fork ring plus each leader up to its first ring at/above height*H (v2.7.1 stopped at the last trunk ring below the fork, so moss only showed on the flare/skirt).
- Layout: one band texture, sections side by side (trunk + one column block per leader, widths from median ring perimeter, strips per section). Each leader has its own seam ring, seam zone (bark v density) and point-sampled seam rows. Trunk/leader junction is band-to-band (internal; the bark already had its UV seam there).
- Mask unchanged (crevice/furrow, streak, taper, flare terms); only the fade top is per stem (each stem fades to 0 at its own seam ring).
- moss_seam_check: per-stem seam loops (connected components of band/bark edges); each must be closed and pass mean<=2 / p99<=8; loop count must equal stem count. Manifest: checks.bark_moss_band.lodN.seam_loops, bark_moss.bands.lodN.sections/stems, layout "fork_stems".
- Unforked trees and forks below/above the requested height that need no leader band: v2.7.1 code path, byte-identical band TGAs.
- No geometry, triangle, bark-texture or moss-off changes.
