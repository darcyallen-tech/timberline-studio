# Tree age acceptance checklist (young / mature / old growth), 20 species

Generated 2026-10-24 (MDT). Read-only review; no code or PNW mod changes.

## Darcy rules (2026-10-24)

These override the per-species tables below where they conflict.

1. **Young conifers are a full "Christmas tree" cone:** branches nearly to the ground (crown base ≈ 0–0.1), a straight pointed top, and an even taper. The seed varies how strong the effect is.
2. **Young crown width, narrowest to widest:** larch (alpine and western) < subalpine fir < spruce < pines < grand fir, Pacific silver fir and Douglas-fir (widest).
3. **Sitka spruce mature and old growth:** keep as is (Darcy approved them).
4. **Larch colour:** summer green; gold is for fall only.
5. **Larch has the narrowest crown** at both young and mature ages.

**Reference photos:** `/workspace/trees/refs` has young lodgepole (crown width ≈ 0.6 of height), young Sitka (≈ 0.7–0.85) and the alpine larch mix. The large 'Sitka' photo looks like a blue spruce, so use it for shape only.

Generated 2026-10-24 (MDT). Read-only review; no code or PNW mod changes.

**Needle / foliage notes (Darcy rules, added 2026-10-25):**
- **Larch (alpine, western):** soft needle tufts on spur shoots along the *whole* branch, from near the trunk to the tip, not only at the tips and not hugging the trunk. Summer green; gold for fall only. Narrowest crown of all conifers at every age.
- **Pines (lodgepole, shore, ponderosa):** bottlebrush needles on the outer ~60% of each branch, biased toward the tip. Branches angle up 30–45°. The inner crown is thinner and more see-through. Firs keep flat sprays.
- **Width order check (young):** larch < subalpine fir < spruce < pines < grand fir, Pacific silver fir and Douglas-fir. v2.6.8 has young pines at 0.62, which is wider than the firs (0.54–0.56). **This contradicts rule 2 and needs Darcy's decision.**

**Sources and tags**
- **[S]** `PNW mod\docs\tree_species_shapes.md` (same as the box copy). Each species section cites its BC Tree Species Compendium page, plus E-Flora BC, USFS FEIS or USDA Silvics where noted. The file itself says its ratios are interpretations, not measured values.
- **[P]** `tree_species_presets.json`, which has only one (mature) value per species and **no age fields**.
- **[E]** The installed exporter `export_tree.py` v2.6.6 (`species_for`): a species' own `age_classes` table, otherwise the family table.
- **[A]** The app's `src/lib/treeParams.ts`: `AGE_PRESETS` (redcedar only), `ageRatios` (Garry oak, v2.6.6 only), and `ageHeight` (young = 0.6 × the minimum of the height range).
- **[G]** General botanical or forestry knowledge, with no document behind it. Treat these as estimates to tune by eye.
- No reference photos were found: there are no images in `PNW mod\docs` or the app folders, and only `build/icon.png`.

Columns: **CBHR** is crown base ÷ height, so the clear bole share is about CBHR. **CWR** is crown diameter ÷ height. Angles are degrees from horizontal (+ means upswept).

**General acceptance rules for every species** [G, from Darcy's brief]:
1. Young must not be a uniform scale of mature. For conifers, young CWR > mature CWR, young CBHR ≤ about 0.1 with no clear bole, and the crown reaches near the ground.
2. Young trunk radius ÷ height should be ≤ mature (a thinner trunk), with little or no flare.
3. Old growth has a higher CBHR, a longer clear bole, gaps or lower_sparse, and a broken, flat or reiterated top where the species does that.
4. Foliage archetype per species: tufts *along* spur shoots for larch, tip clusters for oak, maple, madrone and pine, sprays along the whole branch for hemlock, cedar and fir, and bottlebrush for spruce.


## douglasfir — *Pseudotsuga menziesii*

Class: conical → (old) narrow-domed/flat irregular [S]. Source: BC Compendium – Douglas-fir (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0.05–0.15 [S] | 0.40 [S] | full cone to ground, pointed leader [S] | moderate taper, short clear bole ≤15% [S/G] | lower −10° drooping then up-turned tips, mid 0°, top +20° [P]; lower branches longest [S] |
| mature | 0.30–0.50 [S]; preset 0.35 [P] | 0.28 [S/P] | conical, layered tiers [S] | straight, slow taper; clear 30–50% [S] | as above, gaps between tiers [S] |
| old growth | 0.60–0.70 [S] | 0.25 [S] | narrow, flat or broken top, reiterated tops [S] | buttressed base, 50–70% clear bole [S] | few long heavy limbs high up, irregular [S] |

- **Foliage:** layered sprays, ~25% see-through, gaps between tiers; clump ~0.8 m [S/P]
- **Age tells:** Y: pyramid to ground, thin stem, pointed leader. M: crown lifted to 1/3–1/2. O: tall clear column, small flat-topped crown in top third. [S/G]
- **Current exporter [E]:** own age table: Y cw 0.32 / cb 0.05 · M 0.30 / 0.22 · O 0.30 / 0.62 (+flat_top 0.35, gaps, snag 0.15); dbh frac 0.022 at all ages except O 0.030
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** Partial: exporter Y cw 0.32 is barely wider than M 0.30 (ref 0.40 vs 0.28); young trunk not thinner (dbh frac same as M). App: no Douglas-fir age table → young shown as scaled mature.

## westernhemlock — *Tsuga heterophylla*

Class: conical (feathery, nodding top) [S]. Source: BC Compendium – Western hemlock (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | ~0 [S] | 0.45 [S] | broad soft cone to ground, nodding leader [S] | thin, little clear bole [S/G] | −20° low / −5° mid / +10° top, drooping with upturned tips [P] |
| mature | 0.10–0.30 [S]; preset 0.15 [P] | 0.30 [S/P] | narrow cone, nodding top [S] | moderate taper; clear 10–30% [S] | slender, drooping, evenly tapering length [S] |
| old growth | 0.30–0.50 [S] | ~0.28 [G] | irregular, top may break [S] | clear 30–50%, stilted/mound base possible [S] | longer, drooping, some gaps [G] |

- **Foliage:** fine flat sprays, dense (~15% see-through), along the full branch length [S]
- **Age tells:** Y: dense skirt to ground, wide. M: long crown (LCR ~0.85). O: crown lifted, broken/reiterated top. [S/G]
- **Current exporter [E]:** hemlock family: NO age table → cw 0.32 / cb 0.08 / dbh 0.020 at every age
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: exporter has no age table (young = scaled mature); app likewise.

## westernredcedar — *Thuja plicata*

Class: pyramidal (J-hook branches); old candelabra [S]. Source: BC Compendium – Western redcedar (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0 [S] | 0.50 [S] | broad pyramid to ground, drooping leader [S] | flared but small, no clear bole [S/G] | −25° low / −10° mid / +15° top, J-hook droop 0.7 [P] |
| mature | 0.10–0.20 [S]; preset 0.10 [P] | 0.40 [S/P] | pyramidal, concave taper [S] | strong flare, rapid basal taper, fluted [S]; clear 10–20% | longest low, hanging sprays [S] |
| old growth | 0.30 [S] | ~0.40 [G] | candelabra/spike top, forks at 0.6–0.8 H [S] | massive buttress; clear ~30% [S] | reiterated vertical leaders from upper limbs [S] |

- **Foliage:** flat scale-leaf sprays hanging in heavy drooping clumps from J-branches, ~15% see-through [S]
- **Age tells:** Y: wide, soft, to the ground. M: big pyramidal skirt. O: dead spike/candelabra tops, fluted buttress. [S/G]
- **Current exporter [E]:** own age table: Y cw 0.26 / cb 0.05 / dbh 0.018 · M 0.34 / 0.10 / 0.022 · O 0.40 / 0.47 / 0.030 (snag 0.5, fork 0.3)
- **App [A]:** AGE_PRESETS mirrors exporter
- **Verdict:** FLAG (inverted): exporter/app young cw 0.26 is NARROWER than mature 0.34 (ref young 0.50 > mature 0.40). Old cb 0.47 vs ref 0.30.

## sitkaspruce — *Picea sitchensis*

Class: pyramidal (wide), old open irregular [S]. Source: BC Compendium – Sitka spruce (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0 [S] | 0.50 [S] | dense wide pyramid to ground [S] | stout but short, no clear bole [S/G] | −5° low / +5° mid / +30° top, whorled [P/S] |
| mature | 0.20–0.30 [S]; preset 0.25 [P] | 0.38 [S/P] | compact pyramidal [S] | strong taper, buttressed [S]; clear 20–30% | stout horizontal, drooping branchlets [S] |
| old growth | 0.40 [S] | ~0.38 [G] | open, irregular, broken/reiterated top [S] | massive, buttressed, wind lean [S]; clear ~40% | open gaps [S] |

- **Foliage:** stiff brushy needles all round twig (bottlebrush), ~25% see-through [S]
- **Age tells:** Y: broad bushy cone to ground. M: wide pyramid. O: ragged gappy crown, massive buttress. [S/G]
- **Current exporter [E]:** spruce family age table: Y cw 0.28 / cb 0.0 · M 0.36 / 0.15 · O 0.36 / 0.30 (lower_sparse 0.3); dbh 0.028 at Y and M
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG (inverted): young cw 0.28 < mature 0.36 (ref 0.50 > 0.38); young trunk not thinner. App: no age table.

## engelmannspruce — *Picea engelmannii*

Class: narrow spire [S]. Source: BC Compendium – Engelmann spruce (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0 [S] | 0.35 [S] | dense cone to ground [S] | thin, no clear bole [G] | −15° low / 0° mid / +25° top [P] |
| mature | 0–0.15 [S]; preset 0.05 [P] | 0.22 [S/P] | narrow spire, skirt [S] | straight, moderate taper [S] | short, whorled, drooping low [S] |
| old growth | 0.20 [S] | 0.22 [S] | spire kept [S] | clear ~20% [S] | lower may layer [S] |

- **Foliage:** dense blue-green bottlebrush, ~10% see-through [S]
- **Age tells:** Y: wider squat cone. M/O: narrow spire, skirt persists. [S/G]
- **Current exporter [E]:** spruce family age table: Y cw 0.28 / cb 0.0 · M 0.22 / 0.03 · O 0.22 / 0.30
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** OK direction in exporter (Y wider, cb 0); young dbh not reduced. Old cb 0.30 vs ref 0.20. App: no age table → scaled mature.

## subalpinefir — *Abies lasiocarpa*

Class: narrow spire (cylindrical) [S]. Source: BC Compendium – Subalpine fir (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0 [S] | 0.25 [S] | small dense cone [S] | thin, no clear bole [G] | −20° low / +5° mid / +30° top [P] |
| mature | 0.0 [S/P] | 0.15 [S/P] | narrow spire [S] | low taper [S] | short, constant length then fast taper at top third [S] |
| old growth | 0.10 + ground skirt [S] | 0.15 [S] | spire, layered skirt [S] | snow lean at treeline [S] | lower branches layer [S] |

- **Foliage:** dense upturned needles, ~10% see-through [S]
- **Age tells:** Y: stubby cone. M: very narrow spire. O: same spire plus layered skirt. [S/G]
- **Current exporter [E]:** own age table: Y cw 0.20 / cb 0.0 / dbh 0.013 · M 0.22 / 0.03 / 0.016 · O 0.15 / 0.15 / 0.020
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG (inverted): young cw 0.20 < mature 0.22 (ref 0.25 > 0.15); mature cw 0.22 vs ref 0.15. App: no age table.

## grandfir — *Abies grandis*

Class: conical (Y) → columnar, rounded top [S]. Source: BC Compendium – Grand fir (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0 [S] | 0.40 [S] | conical [S] | thin, no clear bole [G] | −10° low / 0° mid / +15° top [P] |
| mature | 0.30 [S/P] | 0.28 [S/P] | columnar/oval [S] | straight, moderate taper [S] | horizontal flat sprays, whorled [S] |
| old growth | 0.50 [S] | ~0.25 [G] | rounded 'stork-nest' top [S] | clear ~50% [S] | dome-like upper crown [S] |

- **Foliage:** flat two-ranked layered sprays, ~20% see-through [S]
- **Age tells:** Y: cone to ground. M: column with lifted crown. O: flat/rounded top. [S/G]
- **Current exporter [E]:** fir family age table: Y cw 0.24 / cb 0.02 / dbh 0.014 · M 0.27 / 0.06 / 0.018 · O 0.22 / 0.35 / 0.024 (flat top 0.6)
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG (inverted): young cw 0.24 < mature 0.27 (ref 0.40 > 0.28). Mature cb 0.06 vs ref 0.30. App: no age table.

## pacificsilverfir — *Abies amabilis*

Class: conical, shelf-like tiers [S]. Source: BC Compendium – Amabilis fir (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0 [S] | ~0.35 [G] | dense cone, flat tiers [S/G] | thin, no clear bole [G] | 0° low / 0° mid / +15° top, perpendicular [P] |
| mature | 0.20 [S/P] | 0.25 [S/P] | narrow conical [S] | smooth, low taper [S] | stiff flat tiers, strongly whorled [S] |
| old growth | 0.35 [S] | ~0.25 [G] | top rounded [S] | clear ~35% [S] | tiers persist [S] |

- **Foliage:** dense flat sprays, silvery undersides, ~15% see-through [S]
- **Age tells:** Y: dense tiered cone. M: narrow tiered cone. O: rounded top. [S/G]
- **Current exporter [E]:** no exporter species entry in v2.6.6 (only a kink cap); if exported via the fir family it gets the grand-fir rows above
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: no age data anywhere (presets json has none; app has none) → young = scaled mature.

## ponderosapine — *Pinus ponderosa*

Class: conical; veteran open/flat-topped [S]. Source: BC Compendium + USDA Silvics – Ponderosa pine (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0.10 [S] | 0.45 [S] | bushy cone ('bull pine'), pointed [S/G] | black-bark, moderate taper, little clear bole [S/G] | +5° low / +10° mid / +30° top [P] |
| mature | 0.40 [S]; preset 0.5 [P] | 0.32 [S/P] | conical [S] | straight thick, slow taper; clear ~40–50% [S] | heavy, few, widely spaced whorls [S] |
| old growth | 0.60 [S] | ~0.35 [G] | open, flat/broad-rounded top (inferred) [S] | long clear orange bole ~60% [S] | few heavy limbs, droop-then-upturn [S] |

- **Foliage:** long needles in big tufts at branch ENDS, bare inner branch, ~45% see-through [S]
- **Age tells:** Y: dense, wide, dark bark. M: clear bole, conical. O: flat top on orange puzzle-bark column. [S/G]
- **Current exporter [E]:** own age table: Y cw 0.30 / cb 0.15 / dbh 0.020 · M 0.48 / 0.42 / 0.024 · O 0.50 / 0.55 / 0.032
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG (inverted): young cw 0.30 < mature 0.48 (ref 0.45 > 0.32); mature cw 0.48 vs ref 0.32. App: no age table.

## shorepine — *Pinus contorta var. contorta*

Class: irregular_open (bonsai-like) [S]. Source: BC Compendium – Lodgepole pine; E-Flora BC (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | ~0.05 [G] | 0.60 [S] | bushy, rounded [S] | crooked, short, no clear bole [G] | +10° low / +25° mid / +40° top [P] |
| mature | 0.10 [P] | 0.60 [S/P] | irregular, contorted [S] | crooked, leaning, fast taper [S] | upswept, crooked, persistent, long [S] |
| old growth | ~0.2 [G] | ~0.65 [G] | flat-topped, gnarled [S] | twisted, forked [S] | gnarled, some dead [G] |

- **Foliage:** short paired needles in dense tufts at branch tips, ~35% see-through [S]
- **Age tells:** Y: bushy ball. M: contorted. O: flat-topped bonsai. [S/G]
- **Current exporter [E]:** own age table: Y cw 0.40 / cb 0.08 / dbh 0.022 · M 0.50 / 0.22 / 0.020 · O 0.60 / 0.35 / 0.038 (plus growth forms)
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** Minor: young cw 0.40 narrower than mature 0.50 (ref equal 0.60); young dbh frac higher than mature (thicker, opposite of brief). App: no age table.

## westernlarch — *Larix occidentalis*

Class: narrow_conical, crown in top 1/3–1/2 [S]. Source: BC Compendium – Western larch (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0.20 [S] | 0.30 [S] | open narrow cone [S] | slender, some clear bole [S/G] | 0° low / +5° mid / +20° top [P] |
| mature | 0.50 [S/P] | 0.20 [S/P] | short narrow crown on clear stem [S] | very straight, slow taper; clear ~50% [S] | short horizontal, slightly drooping, sparse [S] |
| old growth | 0.60 [S] | 0.18 [S] | small crown, may lose top (brooms) [S] | clear ~60%, thick cinnamon plates [S] | sparse, gaps [S] |

- **Foliage:** tufts on spur shoots ALONG each branch (not tip-only), sparse ~55% see-through; deciduous [S]
- **Age tells:** Y: open cone. M: short crown high on clear stem. O: tiny crown, broomed/broken top. [S/G]
- **Current exporter [E]:** no exporter species entry in v2.6.6
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: no age data in exporter/app → young = scaled mature.

## alpinelarch — *Larix lyallii*

Class: irregular_open, ragged broad [S]. Source: BC Compendium – Subalpine larch; USFS FEIS (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | ~0.05 [G] | 0.45 [S] | bushy irregular cone [S/G] | short sturdy, no clear bole [S/G] | −5° low / +10° mid / +30° top [P] |
| mature | 0.10 [P] | 0.50 [S/P] | ragged broad irregular [S] | short, sturdy, tapering, single bole [S] | long, gnarled, unequal, extend low [S] |
| old growth | ~0.15 [G] | 0.55 [S] | dead/broken top 0.4 [S] | braided/twisted bole [S] | broken limbs, gaps [S] |

- **Foliage:** soft needle tufts on spur shoots ALONG each branch, woolly twigs, ~55% see-through [S]
- **Age tells:** Y: small bushy cone. M: ragged broad crown, never tall-skinny. O: dead top, twisted bole. [S/G]
- **Current exporter [E]:** larch family: NO age table → cw 0.34 / cb 0.10 / dbh 0.018 at every age
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: no age table (young = scaled mature); family cw 0.34 also below ref 0.50.

## bigleafmaple — *Acer macrophyllum*

Class: rounded (Y vase-like) [S]. Source: BC Compendium – Bigleaf maple (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | ~0.15 [G] | ~0.6 [G] | vase-like, ascending [S] | thin, multi-stem, no clear bole [S/G] | +35° low / +45° mid / +55° top [P] |
| mature | 0.30 [P] | 0.80–0.85 [S/P] | broad rounded dome [S] | fork at 0.2–0.35 H, multi-stem [S] | large ascending decurrent limbs, widest mid [S] |
| old growth | ~0.3 [G] | ~0.9 [G] | broad irregular, broken limbs [S] | massive, mossy [S] | heavy, broken, fern/moss-loaded [S] |

- **Foliage:** huge leaves in big clumps at branch/twig ends, dense ~15% see-through [S]
- **Age tells:** Y: narrow vase. M: big dome on forks. O: irregular, broken limbs, mossy. [S/G]
- **Current exporter [E]:** spreading_broadleaf: NO age table → cw 0.85 / cb 0.15 at every age
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: no age table → young = scaled mature.

## vinemaple — *Acer circinatum*

Class: vase / sprawling [S]. Source: E-Flora BC (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | ~0.1 [G] | ~0.7 [G] | small upright clump [S] | few thin stems [G] | +30° / +45° / +60° [P] |
| mature | 0.15 [P] | 1.0 [S/P] | arching thicket [S] | 5–15 crooked stems, lean 15–40° [S] | long thin arching, may layer [S] |
| old growth | ~0.15 [G] | ~1.2 [G] | wide sprawling [S] | more stems, layered [S] | arching to ground [S] |

- **Foliage:** palmate leaves in horizontal layers, ~45% see-through [S]
- **Age tells:** Y: few-stem clump. M: arching thicket. O: wide sprawl. [S/G]
- **Current exporter [E]:** clump_broadleaf: NO age table → cw 1.15 / cb 0.15 at every age
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: no age table → young = scaled mature.

## redalder — *Alnus rubra*

Class: rounded/ovoid (Y conical) [S]. Source: BC Compendium – Red alder (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0.20 [S] | ~0.35 [G] | conical, pointed [S] | slender, little clear bole [G] | +35° / +45° / +55° [P] |
| mature | 0.45 [S/P] | 0.40 [S/P] | rounded/ovoid [S] | straight, slight lean, clear ~45% [S] | short ascending, self-pruning [S] |
| old growth | ~0.5 [G] | ~0.45 [G] | open, broken [S] | lichen-patched [S] | broken limbs [S] |

- **Foliage:** medium-dense, ~30% see-through, at twig tips [S/E]
- **Age tells:** Y: conical with leader. M: rounded on clear stem. O: open, broken. [S/G]
- **Current exporter [E]:** clump_broadleaf: NO age table → cw 0.38 / cb 0.28 at every age
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: no age table → young = scaled mature.

## blackcottonwood — *Populus trichocarpa*

Class: columnar (narrow) [S]. Source: BC Compendium – Black cottonwood (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | ~0.3 [G] | 0.25 [S] | narrow, excurrent leader [S] | slender [G] | +30° / +40° / +50° [P] |
| mature | 0.50 [P] | 0.30 [S/P] | narrow columnar [S] | long straight bole, fork 0.4–0.6 H [S] | few large upswept limbs [S] |
| old growth | ~0.5 [G] | ~0.4 [G] | wider irregular, snags [S] | broken top [S] | broken limbs, gaps [S] |

- **Foliage:** large leaves clumped at branch ends, ~35% see-through [S]
- **Age tells:** Y: narrow with leader. M: column, few big limbs. O: broken, wider. [S/G]
- **Current exporter [E]:** tall_broadleaf: NO age table → cw 0.55 / cb 0.38 at every age
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: no age table → young = scaled mature.

## tremblingaspen — *Populus tremuloides*

Class: columnar (short rounded) [S]. Source: BC Compendium – Trembling aspen (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | 0.30 [S] | ~0.3 [G] | narrow [G] | slender [S] | +35° / +45° / +55° [P] |
| mature | 0.55 [S/P] | 0.30 [S/P] | short rounded upper crown [S] | minimal taper, clear ~55% [S] | short ascending, upper half only [S] |
| old growth | 0.60 [S] | ~0.3 [G] | thinning crown [G] | black knot scars [S] | sparse [G] |

- **Foliage:** small fluttering leaves, light ~45% see-through [S]
- **Age tells:** Mostly height/stem-girth differences; crown base rises with age. [S/G]
- **Current exporter [E]:** clump_broadleaf: NO age table → cw 0.30 / cb 0.42 at every age
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: no age table → young = scaled mature.

## paperbirch — *Betula papyrifera*

Class: rounded/narrow oval (Y conical) [S]. Source: BC Compendium – Paper birch (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | ~0.2 [G] | ~0.35 [G] | conical [S] | slender [S] | +40° / +45° / +50° [P] |
| mature | 0.35 [P] | 0.45 [S/P] | narrow oval [S] | 2–4 stems, slight lean [S] | slender ascending, drooping twig tips [S] |
| old growth | ~0.4 [G] | ~0.5 [G] | open irregular [S] | peeling, scarred [G] | broken [G] |

- **Foliage:** small leaves, fine texture, ~40% see-through [S]
- **Age tells:** Y: conical. M: oval multi-stem. O: open irregular. [S/G]
- **Current exporter [E]:** clump_broadleaf: NO age table → cw 0.42 / cb 0.25 at every age
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: no age table → young = scaled mature.

## garryoak — *Quercus garryana*

Class: rounded, spreading (Y narrow) [S]. Source: BC Compendium – Garry oak (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | ~0.2 [G] | narrower than M [S]; exporter 0.80 [E] | narrow, upright [S] | short, slender [G] | +20° / +30° / +45° [P] |
| mature | 0.25 [P]; exporter 0.27 | 0.90 [S/P/E] | broad dome [S] | short stout, forked [S] | heavy crooked twisting limbs [S] |
| old growth | ~0.3 [G] | 1.45 [E] | gnarled, broken limbs [S] | stout, leaning [S] | wide spreading, gaps [S] |

- **Foliage:** dense leaf clusters at branch TIPS, ~25% see-through [S/E]
- **Age tells:** Y: narrow upright. M: broad dome. O: very wide, gnarled. [S/G]
- **Current exporter [E]:** species age table (cw only): Y 0.80 · M 0.90 · O 1.45; cb 0.27 at all ages
- **App [A]:** ageRatios mirrors exporter widths (v2.6.6 only)
- **Verdict:** OK direction on width (only v2.6.6); crown base and trunk girth not age-dependent. App mirrors via ageRatios.

## pacificmadrone — *Arbutus menziesii*

Class: irregular_open (umbrella) [S]. Source: BC Compendium – Arbutus (via [S]/[P]).

| age | CBHR | CWR | silhouette | trunk taper / clear bole | branch angle & length |
|---|---|---|---|---|---|
| young | ~0.2 [G] | ~0.5 [G] | leaning, narrow [S] | slender, leaning [S] | +25° / +40° / +50° [P] |
| mature | 0.30 [P] | 0.75 [S/P] | irregular umbrella [S] | strong lean, low fork, curving [S] | sinuous contorted [S] |
| old growth | ~0.3 [G] | ~0.8 [G] | twisted, dieback limbs [S] | twisted [S] | dead limbs [S] |

- **Foliage:** thick glossy leaves clumped at branch ends, ~30% see-through [S]
- **Age tells:** Y: leaning slender. M: umbrella. O: twisted with dieback. [S/G]
- **Current exporter [E]:** spreading_broadleaf: NO age table → cw 0.80 / cb 0.20 at every age
- **App [A]:** no age table: only height changes, ratios = mature (young is a scaled-down mature in the UI display)
- **Verdict:** FLAG: no age table → young = scaled mature.

## Flag summary

| species | issue |
|---|---|
| douglasfir | Partial: exporter Y cw 0.32 is barely wider than M 0.30 (ref 0.40 vs 0.28); young trunk not thinner (dbh frac same as M). App: no Douglas-fir age table → young shown as scaled mature. |
| westernhemlock | FLAG: exporter has no age table (young = scaled mature); app likewise. |
| westernredcedar | FLAG (inverted): exporter/app young cw 0.26 is NARROWER than mature 0.34 (ref young 0.50 > mature 0.40). Old cb 0.47 vs ref 0.30. |
| sitkaspruce | FLAG (inverted): young cw 0.28 < mature 0.36 (ref 0.50 > 0.38); young trunk not thinner. App: no age table. |
| engelmannspruce | OK direction in exporter (Y wider, cb 0); young dbh not reduced. Old cb 0.30 vs ref 0.20. App: no age table → scaled mature. |
| subalpinefir | FLAG (inverted): young cw 0.20 < mature 0.22 (ref 0.25 > 0.15); mature cw 0.22 vs ref 0.15. App: no age table. |
| grandfir | FLAG (inverted): young cw 0.24 < mature 0.27 (ref 0.40 > 0.28). Mature cb 0.06 vs ref 0.30. App: no age table. |
| pacificsilverfir | FLAG: no age data anywhere (presets json has none; app has none) → young = scaled mature. |
| ponderosapine | FLAG (inverted): young cw 0.30 < mature 0.48 (ref 0.45 > 0.32); mature cw 0.48 vs ref 0.32. App: no age table. |
| shorepine | Minor: young cw 0.40 narrower than mature 0.50 (ref equal 0.60); young dbh frac higher than mature (thicker, opposite of brief). App: no age table. |
| westernlarch | FLAG: no age data in exporter/app → young = scaled mature. |
| alpinelarch | FLAG: no age table (young = scaled mature); family cw 0.34 also below ref 0.50. |
| bigleafmaple | FLAG: no age table → young = scaled mature. |
| vinemaple | FLAG: no age table → young = scaled mature. |
| redalder | FLAG: no age table → young = scaled mature. |
| blackcottonwood | FLAG: no age table → young = scaled mature. |
| tremblingaspen | FLAG: no age table → young = scaled mature. |
| paperbirch | FLAG: no age table → young = scaled mature. |
| garryoak | OK direction on width (only v2.6.6); crown base and trunk girth not age-dependent. App mirrors via ageRatios. |
| pacificmadrone | FLAG: no age table → young = scaled mature. |

All ages, every species: the app (`treeParams.ts`) has per-age ratios only for western redcedar and Garry oak. The other 18 species show young as the mature ratios at a smaller height. Locked sliders send null, so the real export uses the exporter's table, where one exists.
