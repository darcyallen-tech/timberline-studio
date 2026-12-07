# Timberline Studio – foliage prompt tree (v0.1.0)

Data: `foliage-tree.json` (built by `build.py`). Model: FLUX.2 Klein 4B, so every fragment is a positive description and assembled prompts stay well under 512 tokens. Spelling: Canadian (en-CA).

## Levels
category → growthForm → sizeDensity → structure → leaf → reproductive → species (optional) → state

- Each category holds its own option lists under `levels`. Each node's `next` lists the ids that are valid at the next level, which is how one pick filters the next.
- Every node has `id`, `level`, `label`, `prompt` and `allowCustom: true`.
- `sets.lua` = {widthM, heightM, density, category}. The categories are low_bush, tall_shrub, fern, grass, groundcover, leaf_card and needle_card. `sets.shapeGuide` = a shapegen family: arching_canes, low_bush, fern, flat_spray, upright_stalk, tall_tuft or short_tuft (build.py asserts every node uses one). State nodes may carry `requires.reproductive` (e.g. no ripeness after flowers); extras modifiers may carry `categories`.
- Species nodes carry `implies` (the full path), `aliases` (search terms) and their own lua/shapeGuide. Searching "blackberry" fills the whole path.
- A reproductive node with no matching species has `next: ["@skipToState"]`, so the picker goes straight to state.

## Counts
8 categories · 28 growth forms · 25 size/density · 29 structure · 41 leaf · 39 fruit/flower/cone · 47 species · 32 states · 20 modifiers in 5 groups (age, health, season, density, extras). 275 unique ids (0.1.84: + leaf card "Hanging strand" growth form, "Narrow lance (willow)" leaf, Weeping willow species).

## Assembly order
style_prefix, category, growthForm, sizeDensity, structure, leaf, reproductive, species, state, age, health, season, density, extras, style_suffix. Fragments are joined with ", ". Empty levels are dropped, custom text goes in its level's slot, and words/phrases already used earlier in the prompt are removed. The framing (`assembly.framing`, plain solid black background) is always appended last.

## Example: Himalayan blackberry, mostly ripe (+ summer, dew)
Side view of a living wild plant, a woody broadleaf shrub, arching biennial canes forming a sprawling thicket, very large dense impenetrable thicket, stout canes armed with hooked prickles, palmately compound leaves of three to five oval toothed leaflets, dense clusters of aggregate berries, Himalayan blackberry, Rubus armeniacus, mostly ripe glossy fruit with a few red unripe berries, high summer, beaded with morning dew, Pacific Northwest British Columbia temperate rainforest look, photorealistic
