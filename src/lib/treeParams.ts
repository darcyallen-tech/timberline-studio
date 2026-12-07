import { numpyDefaultRngRandom } from './numpyRng';
import type { TreeInfo } from '../types/api';

/** One species entry for the picker (from docs/tree_species_presets.json). */
export type TreeSpecies = {
  key: string;
  label: string;
  latin?: string;
  heightRange: [number, number];
  defaultHeight: number;
  /** Crown diameter / height. */
  crownWidthRatio: number;
  /** Lowest limb height / height (crown_base is this fraction). */
  crownBaseRatio: number;
  /** Flare (root-lobe tip) radius / height = flare_mult × dbh_radius_frac. */
  flareRatio: number;
  forkChance: number;
  forkHeight: number;
  /** Chance of a dead snag top (export_tree.py v2.1 snag_top_chance preset). */
  snagChance: number;
  alpine: boolean;
  /** Species id export_tree.py accepts, or null when the exporter has no preset for it yet. */
  scriptSpecies: string | null;
  /** v2.6 generic: family-only export (species null, family = this). */
  familyOnly?: string;
  /** Exporter per-age-class overrides (version-gated, e.g. v2.6.6 Garry oak crown width); applied by speciesForAge. */
  ageRatios?: Partial<Record<AgeClass, Partial<TreeSpecies>>>;
};

export const DEFAULT_SPECIES = 'westernredcedar';
/** Exporter v1 redcedar constants (export_tree.py SPECIES): dbh 0.022·H × flare_mult 1.9. */
const EXPORTER_FLARE_RATIO = 0.022 * 1.9;
const EXPORTER_OVERRIDES: Record<string, Partial<TreeSpecies>> = {
  // Defaults that reproduce the sample pack (examples_out/western_redcedar_01).
  western_redcedar: { defaultHeight: 35, crownWidthRatio: 0.34, crownBaseRatio: 0.1, forkChance: 0.15, forkHeight: 0.08 },
};
/** export_tree.py SPECIES crown_width_frac / crown_base_frac that differ from tree_species_presets.json (display of locked
 *  values only; locked sliders send null). v2.6.5 changed these; older exporters keep the v2.6.4 values. */
const EXPORTER_RATIOS_V264: Record<string, Partial<TreeSpecies>> = {
  bigleaf_maple: { crownWidthRatio: 0.75 },
  garry_oak: { crownWidthRatio: 0.95 },
  pacific_madrone: { crownWidthRatio: 0.7 },
  black_cottonwood: { crownWidthRatio: 0.42, crownBaseRatio: 0.4 },
  paper_birch: { crownWidthRatio: 0.42 },
};
const EXPORTER_RATIOS_V265: Record<string, Partial<TreeSpecies>> = {
  bigleaf_maple: { crownWidthRatio: 0.85 },
  garry_oak: { crownWidthRatio: 1.15 },
  pacific_madrone: { crownWidthRatio: 0.8 },
  black_cottonwood: { crownWidthRatio: 0.55, crownBaseRatio: 0.38 },
  paper_birch: { crownWidthRatio: 0.42 },
};
/** v2.6.6: Garry oak crown_base_frac 0.27; crown_width_frac by age class (mature 0.90 here, young/old in the age table). */
const EXPORTER_RATIOS_V266: Record<string, Partial<TreeSpecies>> = {
  ...EXPORTER_RATIOS_V265,
  garry_oak: { crownWidthRatio: 0.9, crownBaseRatio: 0.27 },
};
const EXPORTER_AGE_RATIOS_V266: Record<string, Partial<Record<AgeClass, Partial<TreeSpecies>>>> = {
  garry_oak: { young: { crownWidthRatio: 0.8 }, mature: { crownWidthRatio: 0.9 }, old_growth: { crownWidthRatio: 1.45 } },
};
/** v2.6.7 (staged by Modder 2026-10-24, age_tables.json): base = mature; per-age crown_width_frac / crown_base_frac for all 21 species. */
const EXPORTER_RATIOS_V267: Record<string, Partial<TreeSpecies>> = {
  ...EXPORTER_RATIOS_V266,
  western_redcedar: { crownWidthRatio: 0.34, crownBaseRatio: 0.1 },
  shore_pine: { crownWidthRatio: 0.5, crownBaseRatio: 0.22 },
  ponderosa_pine: { crownWidthRatio: 0.48, crownBaseRatio: 0.42 },
  subalpine_fir: { crownWidthRatio: 0.22, crownBaseRatio: 0.03 },
  grand_fir: { crownWidthRatio: 0.27, crownBaseRatio: 0.06 },
  douglas_fir: { crownWidthRatio: 0.3, crownBaseRatio: 0.22 },
  engelmann_spruce: { crownWidthRatio: 0.22, crownBaseRatio: 0.03 },
  sitka_spruce: { crownWidthRatio: 0.36, crownBaseRatio: 0.15 },
  lodgepole_pine: { crownWidthRatio: 0.2, crownBaseRatio: 0.62 },
  western_hemlock: { crownWidthRatio: 0.32, crownBaseRatio: 0.08 },
  alpine_larch: { crownWidthRatio: 0.34, crownBaseRatio: 0.1 },
  pacific_silver_fir: { crownWidthRatio: 0.24, crownBaseRatio: 0.08 },
  western_larch: { crownWidthRatio: 0.22, crownBaseRatio: 0.4 },
  bigleaf_maple: { crownWidthRatio: 0.85, crownBaseRatio: 0.15 },
  garry_oak: { crownWidthRatio: 0.9, crownBaseRatio: 0.27 },
  pacific_madrone: { crownWidthRatio: 0.8, crownBaseRatio: 0.2 },
  red_alder: { crownWidthRatio: 0.38, crownBaseRatio: 0.28 },
  trembling_aspen: { crownWidthRatio: 0.3, crownBaseRatio: 0.42 },
  vine_maple: { crownWidthRatio: 1.15, crownBaseRatio: 0.15 },
  paper_birch: { crownWidthRatio: 0.42, crownBaseRatio: 0.25 },
  black_cottonwood: { crownWidthRatio: 0.55, crownBaseRatio: 0.38 },
};
const EXPORTER_AGE_RATIOS_V267: Record<string, Partial<Record<AgeClass, Partial<TreeSpecies>>>> = {
  western_redcedar: { young: { crownWidthRatio: 0.5, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.34, crownBaseRatio: 0.1 }, old_growth: { crownWidthRatio: 0.4, crownBaseRatio: 0.47 } },
  shore_pine: { young: { crownWidthRatio: 0.44, crownBaseRatio: 0.03 }, mature: { crownWidthRatio: 0.5, crownBaseRatio: 0.22 }, old_growth: { crownWidthRatio: 0.6, crownBaseRatio: 0.35 } },
  ponderosa_pine: { young: { crownWidthRatio: 0.42, crownBaseRatio: 0.03 }, mature: { crownWidthRatio: 0.48, crownBaseRatio: 0.42 }, old_growth: { crownWidthRatio: 0.5, crownBaseRatio: 0.55 } },
  subalpine_fir: { young: { crownWidthRatio: 0.27, crownBaseRatio: 0.0 }, mature: { crownWidthRatio: 0.22, crownBaseRatio: 0.03 }, old_growth: { crownWidthRatio: 0.15, crownBaseRatio: 0.15 } },
  grand_fir: { young: { crownWidthRatio: 0.48, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.27, crownBaseRatio: 0.06 }, old_growth: { crownWidthRatio: 0.22, crownBaseRatio: 0.35 } },
  douglas_fir: { young: { crownWidthRatio: 0.5, crownBaseRatio: 0.03 }, mature: { crownWidthRatio: 0.3, crownBaseRatio: 0.22 }, old_growth: { crownWidthRatio: 0.3, crownBaseRatio: 0.62 } },
  engelmann_spruce: { young: { crownWidthRatio: 0.3, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.22, crownBaseRatio: 0.03 }, old_growth: { crownWidthRatio: 0.22, crownBaseRatio: 0.2 } },
  sitka_spruce: { young: { crownWidthRatio: 0.34, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.36, crownBaseRatio: 0.15 }, old_growth: { crownWidthRatio: 0.36, crownBaseRatio: 0.3 } },
  lodgepole_pine: { young: { crownWidthRatio: 0.4, crownBaseRatio: 0.03 }, mature: { crownWidthRatio: 0.2, crownBaseRatio: 0.62 }, old_growth: { crownWidthRatio: 0.2, crownBaseRatio: 0.7 } },
  western_hemlock: { young: { crownWidthRatio: 0.42, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.32, crownBaseRatio: 0.08 }, old_growth: { crownWidthRatio: 0.3, crownBaseRatio: 0.35 } },
  alpine_larch: { young: { crownWidthRatio: 0.32, crownBaseRatio: 0.03 }, mature: { crownWidthRatio: 0.34, crownBaseRatio: 0.1 }, old_growth: { crownWidthRatio: 0.36, crownBaseRatio: 0.2 } },
  pacific_silver_fir: { young: { crownWidthRatio: 0.46, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.24, crownBaseRatio: 0.08 }, old_growth: { crownWidthRatio: 0.22, crownBaseRatio: 0.35 } },
  western_larch: { young: { crownWidthRatio: 0.3, crownBaseRatio: 0.03 }, mature: { crownWidthRatio: 0.22, crownBaseRatio: 0.4 }, old_growth: { crownWidthRatio: 0.2, crownBaseRatio: 0.6 } },
  bigleaf_maple: { young: { crownWidthRatio: 0.48, crownBaseRatio: 0.22 }, mature: { crownWidthRatio: 0.85, crownBaseRatio: 0.15 }, old_growth: { crownWidthRatio: 1.0, crownBaseRatio: 0.18 } },
  garry_oak: { young: { crownWidthRatio: 0.8, crownBaseRatio: 0.27 }, mature: { crownWidthRatio: 0.9, crownBaseRatio: 0.27 }, old_growth: { crownWidthRatio: 1.45, crownBaseRatio: 0.27 } },
  pacific_madrone: { young: { crownWidthRatio: 0.5, crownBaseRatio: 0.2 }, mature: { crownWidthRatio: 0.8, crownBaseRatio: 0.2 }, old_growth: { crownWidthRatio: 0.95, crownBaseRatio: 0.22 } },
  red_alder: { young: { crownWidthRatio: 0.38, crownBaseRatio: 0.25 }, mature: { crownWidthRatio: 0.38, crownBaseRatio: 0.28 }, old_growth: { crownWidthRatio: 0.45, crownBaseRatio: 0.35 } },
  trembling_aspen: { young: { crownWidthRatio: 0.28, crownBaseRatio: 0.3 }, mature: { crownWidthRatio: 0.3, crownBaseRatio: 0.42 }, old_growth: { crownWidthRatio: 0.34, crownBaseRatio: 0.48 } },
  vine_maple: { young: { crownWidthRatio: 0.85, crownBaseRatio: 0.1 }, mature: { crownWidthRatio: 1.15, crownBaseRatio: 0.15 }, old_growth: { crownWidthRatio: 1.3, crownBaseRatio: 0.15 } },
  paper_birch: { young: { crownWidthRatio: 0.36, crownBaseRatio: 0.22 }, mature: { crownWidthRatio: 0.42, crownBaseRatio: 0.25 }, old_growth: { crownWidthRatio: 0.48, crownBaseRatio: 0.3 } },
  black_cottonwood: { young: { crownWidthRatio: 0.34, crownBaseRatio: 0.3 }, mature: { crownWidthRatio: 0.55, crownBaseRatio: 0.38 }, old_growth: { crownWidthRatio: 0.62, crownBaseRatio: 0.45 } },
};
/** v2.6.8 FINAL (installed 2026-10-25 ~3:15 AM MDT; export_tree.py sha256 f63a3c22…, age_tables.json sha256 6f34b701…): base = mature; per-age widths/crown bases, 21 species.
 *  Not mirrored: the exporter's deterministic per-seed width jitter (±10%, v2.6.8c) — the app shows the table (unjittered) width. */
const EXPORTER_RATIOS_V268: Record<string, Partial<TreeSpecies>> = {
  ...EXPORTER_RATIOS_V267,
  western_redcedar: { crownWidthRatio: 0.34, crownBaseRatio: 0.1 },
  shore_pine: { crownWidthRatio: 0.5, crownBaseRatio: 0.22 },
  ponderosa_pine: { crownWidthRatio: 0.48, crownBaseRatio: 0.42 },
  subalpine_fir: { crownWidthRatio: 0.22, crownBaseRatio: 0.03 },
  grand_fir: { crownWidthRatio: 0.27, crownBaseRatio: 0.06 },
  douglas_fir: { crownWidthRatio: 0.24, crownBaseRatio: 0.22 },
  engelmann_spruce: { crownWidthRatio: 0.2, crownBaseRatio: 0.03 },
  sitka_spruce: { crownWidthRatio: 0.36, crownBaseRatio: 0.15 },
  lodgepole_pine: { crownWidthRatio: 0.2, crownBaseRatio: 0.56 },
  western_hemlock: { crownWidthRatio: 0.32, crownBaseRatio: 0.08 },
  alpine_larch: { crownWidthRatio: 0.15, crownBaseRatio: 0.1 },
  pacific_silver_fir: { crownWidthRatio: 0.24, crownBaseRatio: 0.08 },
  western_larch: { crownWidthRatio: 0.15, crownBaseRatio: 0.4 },
  bigleaf_maple: { crownWidthRatio: 0.85, crownBaseRatio: 0.15 },
  garry_oak: { crownWidthRatio: 0.9, crownBaseRatio: 0.27 },
  pacific_madrone: { crownWidthRatio: 0.8, crownBaseRatio: 0.2 },
  red_alder: { crownWidthRatio: 0.38, crownBaseRatio: 0.28 },
  trembling_aspen: { crownWidthRatio: 0.3, crownBaseRatio: 0.42 },
  vine_maple: { crownWidthRatio: 1.15, crownBaseRatio: 0.15 },
  paper_birch: { crownWidthRatio: 0.42, crownBaseRatio: 0.25 },
  black_cottonwood: { crownWidthRatio: 0.55, crownBaseRatio: 0.38 },
};
const EXPORTER_AGE_RATIOS_V268: Record<string, Partial<Record<AgeClass, Partial<TreeSpecies>>>> = {
  western_redcedar: { young: { crownWidthRatio: 0.5, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.34, crownBaseRatio: 0.1 }, old_growth: { crownWidthRatio: 0.419, crownBaseRatio: 0.47 } },
  shore_pine: { young: { crownWidthRatio: 0.62, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.5, crownBaseRatio: 0.22 }, old_growth: { crownWidthRatio: 0.629, crownBaseRatio: 0.35 } },
  ponderosa_pine: { young: { crownWidthRatio: 0.62, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.48, crownBaseRatio: 0.42 }, old_growth: { crownWidthRatio: 0.526, crownBaseRatio: 0.55 } },
  subalpine_fir: { young: { crownWidthRatio: 0.34, crownBaseRatio: 0.0 }, mature: { crownWidthRatio: 0.22, crownBaseRatio: 0.03 }, old_growth: { crownWidthRatio: 0.241, crownBaseRatio: 0.15 } },
  grand_fir: { young: { crownWidthRatio: 0.56, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.27, crownBaseRatio: 0.06 }, old_growth: { crownWidthRatio: 0.296, crownBaseRatio: 0.35 } },
  douglas_fir: { young: { crownWidthRatio: 0.56, crownBaseRatio: 0.03 }, mature: { crownWidthRatio: 0.24, crownBaseRatio: 0.22 }, old_growth: { crownWidthRatio: 0.263, crownBaseRatio: 0.62 } },
  engelmann_spruce: { young: { crownWidthRatio: 0.4, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.2, crownBaseRatio: 0.03 }, old_growth: { crownWidthRatio: 0.219, crownBaseRatio: 0.2 } },
  sitka_spruce: { young: { crownWidthRatio: 0.52, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.36, crownBaseRatio: 0.15 }, old_growth: { crownWidthRatio: 0.394, crownBaseRatio: 0.3 } },
  lodgepole_pine: { young: { crownWidthRatio: 0.62, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.2, crownBaseRatio: 0.56 }, old_growth: { crownWidthRatio: 0.219, crownBaseRatio: 0.7 } },
  western_hemlock: { young: { crownWidthRatio: 0.44, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.32, crownBaseRatio: 0.08 }, old_growth: { crownWidthRatio: 0.35, crownBaseRatio: 0.35 } },
  alpine_larch: { young: { crownWidthRatio: 0.22, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.15, crownBaseRatio: 0.1 }, old_growth: { crownWidthRatio: 0.419, crownBaseRatio: 0.22 } },
  pacific_silver_fir: { young: { crownWidthRatio: 0.54, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.24, crownBaseRatio: 0.08 }, old_growth: { crownWidthRatio: 0.263, crownBaseRatio: 0.35 } },
  western_larch: { young: { crownWidthRatio: 0.22, crownBaseRatio: 0.03 }, mature: { crownWidthRatio: 0.15, crownBaseRatio: 0.4 }, old_growth: { crownWidthRatio: 0.164, crownBaseRatio: 0.6 } },
  bigleaf_maple: { young: { crownWidthRatio: 0.48, crownBaseRatio: 0.22 }, mature: { crownWidthRatio: 0.85, crownBaseRatio: 0.15 }, old_growth: { crownWidthRatio: 1.048, crownBaseRatio: 0.18 } },
  garry_oak: { young: { crownWidthRatio: 0.5, crownBaseRatio: 0.22 }, mature: { crownWidthRatio: 0.9, crownBaseRatio: 0.27 }, old_growth: { crownWidthRatio: 1.45, crownBaseRatio: 0.27 } },
  pacific_madrone: { young: { crownWidthRatio: 0.5, crownBaseRatio: 0.2 }, mature: { crownWidthRatio: 0.8, crownBaseRatio: 0.2 }, old_growth: { crownWidthRatio: 0.995, crownBaseRatio: 0.22 } },
  red_alder: { young: { crownWidthRatio: 0.32, crownBaseRatio: 0.2 }, mature: { crownWidthRatio: 0.38, crownBaseRatio: 0.28 }, old_growth: { crownWidthRatio: 0.629, crownBaseRatio: 0.35 } },
  trembling_aspen: { young: { crownWidthRatio: 0.32, crownBaseRatio: 0.2 }, mature: { crownWidthRatio: 0.3, crownBaseRatio: 0.42 }, old_growth: { crownWidthRatio: 0.356, crownBaseRatio: 0.48 } },
  vine_maple: { young: { crownWidthRatio: 0.85, crownBaseRatio: 0.1 }, mature: { crownWidthRatio: 1.15, crownBaseRatio: 0.15 }, old_growth: { crownWidthRatio: 1.362, crownBaseRatio: 0.15 } },
  paper_birch: { young: { crownWidthRatio: 0.3, crownBaseRatio: 0.22 }, mature: { crownWidthRatio: 0.42, crownBaseRatio: 0.25 }, old_growth: { crownWidthRatio: 0.65, crownBaseRatio: 0.3 } },
  black_cottonwood: { young: { crownWidthRatio: 0.34, crownBaseRatio: 0.3 }, mature: { crownWidthRatio: 0.55, crownBaseRatio: 0.38 }, old_growth: { crownWidthRatio: 0.65, crownBaseRatio: 0.45 } },
};
/** v2.6.9 (installed 2026-10-25 4:01 PM MDT; age_tables.json sha256 3F424C9B…9ABA): base = mature; per-age table widths/crown bases, 21 species.
 *  The exporter's per-seed width jitter (±10%) is still not mirrored; the app shows the table width. */
const EXPORTER_RATIOS_V269: Record<string, Partial<TreeSpecies>> = {
  western_redcedar: { crownWidthRatio: 0.34, crownBaseRatio: 0.24 },
  shore_pine: { crownWidthRatio: 0.5, crownBaseRatio: 0.22 },
  ponderosa_pine: { crownWidthRatio: 0.48, crownBaseRatio: 0.42 },
  subalpine_fir: { crownWidthRatio: 0.2, crownBaseRatio: 0.03 },
  grand_fir: { crownWidthRatio: 0.27, crownBaseRatio: 0.06 },
  douglas_fir: { crownWidthRatio: 0.24, crownBaseRatio: 0.22 },
  engelmann_spruce: { crownWidthRatio: 0.171, crownBaseRatio: 0.03 },
  sitka_spruce: { crownWidthRatio: 0.36, crownBaseRatio: 0.15 },
  lodgepole_pine: { crownWidthRatio: 0.2, crownBaseRatio: 0.56 },
  western_hemlock: { crownWidthRatio: 0.37, crownBaseRatio: 0.08 },
  alpine_larch: { crownWidthRatio: 0.15, crownBaseRatio: 0.1 },
  pacific_silver_fir: { crownWidthRatio: 0.24, crownBaseRatio: 0.08 },
  western_larch: { crownWidthRatio: 0.15, crownBaseRatio: 0.4 },
  bigleaf_maple: { crownWidthRatio: 0.85, crownBaseRatio: 0.15 },
  garry_oak: { crownWidthRatio: 0.9, crownBaseRatio: 0.2 },
  pacific_madrone: { crownWidthRatio: 0.8, crownBaseRatio: 0.2 },
  red_alder: { crownWidthRatio: 0.38, crownBaseRatio: 0.28 },
  trembling_aspen: { crownWidthRatio: 0.3, crownBaseRatio: 0.42 },
  vine_maple: { crownWidthRatio: 1.15, crownBaseRatio: 0.15 },
  paper_birch: { crownWidthRatio: 0.42, crownBaseRatio: 0.25 },
  black_cottonwood: { crownWidthRatio: 0.55, crownBaseRatio: 0.38 },
  pacific_dogwood: { crownWidthRatio: 0.7, crownBaseRatio: 0.26 },
  weeping_willow: { crownWidthRatio: 1.0, crownBaseRatio: 0.08 }, // 0.1.84 / exporter v2.9.0
  fan_palm: { crownWidthRatio: 0.55, crownBaseRatio: 0.82 },
};
const EXPORTER_AGE_RATIOS_V269: Record<string, Partial<Record<AgeClass, Partial<TreeSpecies>>>> = {
  western_redcedar: { young: { crownWidthRatio: 0.55, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.34, crownBaseRatio: 0.24 }, old_growth: { crownWidthRatio: 0.4, crownBaseRatio: 0.47 } },
  shore_pine: { young: { crownWidthRatio: 0.62, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.5, crownBaseRatio: 0.22 }, old_growth: { crownWidthRatio: 0.6, crownBaseRatio: 0.35 } },
  ponderosa_pine: { young: { crownWidthRatio: 0.62, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.48, crownBaseRatio: 0.42 }, old_growth: { crownWidthRatio: 0.5, crownBaseRatio: 0.55 } },
  subalpine_fir: { young: { crownWidthRatio: 0.25, crownBaseRatio: 0 }, mature: { crownWidthRatio: 0.2, crownBaseRatio: 0.03 }, old_growth: { crownWidthRatio: 0.185, crownBaseRatio: 0.15 } },
  grand_fir: { young: { crownWidthRatio: 0.56, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.27, crownBaseRatio: 0.06 }, old_growth: { crownWidthRatio: 0.22, crownBaseRatio: 0.35 } },
  douglas_fir: { young: { crownWidthRatio: 0.56, crownBaseRatio: 0.03 }, mature: { crownWidthRatio: 0.24, crownBaseRatio: 0.22 }, old_growth: { crownWidthRatio: 0.25, crownBaseRatio: 0.62 } },
  engelmann_spruce: { young: { crownWidthRatio: 0.4, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.171, crownBaseRatio: 0.03 }, old_growth: { crownWidthRatio: 0.16, crownBaseRatio: 0.2 } },
  sitka_spruce: { young: { crownWidthRatio: 0.52, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.36, crownBaseRatio: 0.15 }, old_growth: { crownWidthRatio: 0.329, crownBaseRatio: 0.3 } },
  lodgepole_pine: { young: { crownWidthRatio: 0.62, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.2, crownBaseRatio: 0.56 }, old_growth: { crownWidthRatio: 0.2, crownBaseRatio: 0.7 } },
  western_hemlock: { young: { crownWidthRatio: 0.51, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.37, crownBaseRatio: 0.08 }, old_growth: { crownWidthRatio: 0.37, crownBaseRatio: 0.35 } },
  alpine_larch: { young: { crownWidthRatio: 0.22, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.15, crownBaseRatio: 0.1 }, old_growth: { crownWidthRatio: 0.4, crownBaseRatio: 0.22 } },
  pacific_silver_fir: { young: { crownWidthRatio: 0.54, crownBaseRatio: 0.02 }, mature: { crownWidthRatio: 0.24, crownBaseRatio: 0.08 }, old_growth: { crownWidthRatio: 0.24, crownBaseRatio: 0.08 } },
  western_larch: { young: { crownWidthRatio: 0.22, crownBaseRatio: 0.03 }, mature: { crownWidthRatio: 0.15, crownBaseRatio: 0.4 }, old_growth: { crownWidthRatio: 0.13, crownBaseRatio: 0.6 } },
  bigleaf_maple: { young: { crownWidthRatio: 0.48, crownBaseRatio: 0.22 }, mature: { crownWidthRatio: 0.85, crownBaseRatio: 0.15 }, old_growth: { crownWidthRatio: 1, crownBaseRatio: 0.18 } },
  garry_oak: { young: { crownWidthRatio: 0.8, crownBaseRatio: 0.22 }, mature: { crownWidthRatio: 0.9, crownBaseRatio: 0.2 }, old_growth: { crownWidthRatio: 1.45, crownBaseRatio: 0.2 } },
  pacific_madrone: { young: { crownWidthRatio: 0.5, crownBaseRatio: 0.2 }, mature: { crownWidthRatio: 0.8, crownBaseRatio: 0.2 }, old_growth: { crownWidthRatio: 0.95, crownBaseRatio: 0.22 } },
  red_alder: { young: { crownWidthRatio: 0.32, crownBaseRatio: 0.2 }, mature: { crownWidthRatio: 0.38, crownBaseRatio: 0.28 }, old_growth: { crownWidthRatio: 0.6, crownBaseRatio: 0.35 } },
  trembling_aspen: { young: { crownWidthRatio: 0.32, crownBaseRatio: 0.2 }, mature: { crownWidthRatio: 0.3, crownBaseRatio: 0.42 }, old_growth: { crownWidthRatio: 0.34, crownBaseRatio: 0.48 } },
  vine_maple: { young: { crownWidthRatio: 0.85, crownBaseRatio: 0.1 }, mature: { crownWidthRatio: 1.15, crownBaseRatio: 0.15 }, old_growth: { crownWidthRatio: 1.3, crownBaseRatio: 0.15 } },
  paper_birch: { young: { crownWidthRatio: 0.3, crownBaseRatio: 0.22 }, mature: { crownWidthRatio: 0.42, crownBaseRatio: 0.25 }, old_growth: { crownWidthRatio: 0.62, crownBaseRatio: 0.3 } },
  black_cottonwood: { young: { crownWidthRatio: 0.34, crownBaseRatio: 0.3 }, mature: { crownWidthRatio: 0.55, crownBaseRatio: 0.38 }, old_growth: { crownWidthRatio: 0.62, crownBaseRatio: 0.45 } },
  pacific_dogwood: { young: { crownWidthRatio: 0.55, crownBaseRatio: 0.12 }, mature: { crownWidthRatio: 0.7, crownBaseRatio: 0.26 }, old_growth: { crownWidthRatio: 0.75, crownBaseRatio: 0.28 } },
  weeping_willow: { young: { crownWidthRatio: 0.62, crownBaseRatio: 0.3 }, mature: { crownWidthRatio: 1.0, crownBaseRatio: 0.08 }, old_growth: { crownWidthRatio: 1.12, crownBaseRatio: 0.06 } }, // 0.1.84 / v2.9.0
  fan_palm: { young: { crownWidthRatio: 0.7, crownBaseRatio: 0.7 }, mature: { crownWidthRatio: 0.55, crownBaseRatio: 0.82 }, old_growth: { crownWidthRatio: 0.48, crownBaseRatio: 0.86 } },
};
/** v2.6.9 age_tables constants: per-species leaf_fullness default (others 0.5). */
export const SPECIES_LEAF_FULLNESS: Record<string, number> = { black_cottonwood: 1 };
export const leafFullnessDefault = (scriptSpecies: string | null | undefined) => SPECIES_LEAF_FULLNESS[String(scriptSpecies ?? '')] ?? 0.5;
/** Species v2.6.7 adds that the presets file may lack a height range for (general knowledge, not cited). */
const V267_PRESET_FALLBACK: Record<string, Record<string, unknown>> = { lodgepolepine: { height_m: [15, 30] } };
const V267_NEW_SPECIES = ['lodgepole_pine', 'western_larch', 'pacific_silver_fir'];

/** true when "tree_exporter vX.Y.Z" is >= want. */
export function exporterAtLeast(label: string | null | undefined, want: [number, number, number]): boolean {
  const m = /v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(label ?? ''));
  if (!m) return false;
  const v = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  for (let i = 0; i < 3; i++) if (v[i] !== want[i]) return v[i] > want[i];
  return true;
}
export function exporterAtLeast265(label: string | null | undefined): boolean {
  return exporterAtLeast(label, [2, 6, 5]);
}
/** v2.8.17: old-growth Garry oak is one merged dome ~1.15 x height wide with its crown base at 0.3 (exporter clamps 0.25-0.35). */
const EXPORTER_AGE_RATIOS_V2817: typeof EXPORTER_AGE_RATIOS_V269 = {
  ...EXPORTER_AGE_RATIOS_V269,
  garry_oak: { ...EXPORTER_AGE_RATIOS_V269.garry_oak, old_growth: { crownWidthRatio: 1.15, crownBaseRatio: 0.3 } },
};
function exporterRatioTables(label: string | null | undefined) {
  if (exporterAtLeast(label, [2, 8, 17])) return { base: EXPORTER_RATIOS_V269, age: EXPORTER_AGE_RATIOS_V2817 };
  if (exporterAtLeast(label, [2, 6, 9])) return { base: EXPORTER_RATIOS_V269, age: EXPORTER_AGE_RATIOS_V269 };
  if (exporterAtLeast(label, [2, 6, 8])) return { base: EXPORTER_RATIOS_V268, age: EXPORTER_AGE_RATIOS_V268 };
  if (exporterAtLeast(label, [2, 6, 7])) return { base: EXPORTER_RATIOS_V267, age: EXPORTER_AGE_RATIOS_V267 };
  if (exporterAtLeast(label, [2, 6, 6])) return { base: EXPORTER_RATIOS_V266, age: EXPORTER_AGE_RATIOS_V266 };
  return { base: exporterAtLeast265(label) ? EXPORTER_RATIOS_V265 : EXPORTER_RATIOS_V264, age: {} as typeof EXPORTER_AGE_RATIOS_V266 };
}
export type AgeClass = 'young' | 'mature' | 'old_growth';
export const AGE_CLASSES: { id: AgeClass; label: string }[] = [
  { id: 'young', label: 'Young' },
  { id: 'mature', label: 'Mature' },
  { id: 'old_growth', label: 'Old growth' },
];
/** Mirrors export_tree.py v2.1 SPECIES[sp].age_classes (mature = base table). Only drives UI display of locked values;
 *  locked sliders send null so the exporter's own preset is what actually applies. */
const AGE_PRESETS: Record<string, Partial<Record<AgeClass, Partial<TreeSpecies>>>> = {
  western_redcedar: {
    young: { crownWidthRatio: 0.26, crownBaseRatio: 0.05, flareRatio: 0.018 * 1.35, forkChance: 0.05, snagChance: 0 },
    mature: {},
    old_growth: { crownWidthRatio: 0.4, crownBaseRatio: 0.47, flareRatio: 0.03 * 2.6, forkChance: 0.3, snagChance: 0.5 },
  },
};
/** Typical height per age class. Neither export_tree.py nor tree_species_presets.json has per-age heights, so:
 *  mature = species default (exporter height_m or presets range midpoint), young = 60% of the range minimum,
 *  old growth = the range maximum (never below mature). */
/** Darcy's per-age heights (m) where the range rule above is wrong for the species. Key = normalised base key. */
export const AGE_HEIGHT_M: Record<string, Record<AgeClass, number>> = {
  westernlarch: { young: 12, mature: 40, old_growth: 50 },
  weepingwillow: { young: 3.5, mature: 12, old_growth: 17 }, // 0.1.84: young 3-5 yr ~3 m (exporter floor 3.5), mature 15-25 yr ~12 m, old 40+ yr ~17 m
  pacificdogwood: { young: 4, mature: 10, old_growth: 13 }, // understory 6-15 m // Darcy 2026-11-09: young 10-15, mature 30-45, old 45-55+
};
/** 0.1.85 (Darcy, approved Nov 29 2026, app only): per-species Young (post-sapling) / Mature / Old growth height ranges (m).
 *  Source: docs/species_height_ranges_draft.json (BC Tree Book / BC Tree Species Compendium; Darcy's redcedar example).
 *  Contiguous: young.max == mature.min, mature.max == old.min. The seed picks the height inside the chosen age's range
 *  (seededHeight). Key = normalised base species key. Species not listed (generic family chips) keep the legacy rule. */
export const AGE_HEIGHT_RANGES_M: Record<string, Record<AgeClass, [number, number]>> = {
  douglasfir: { young: [15, 40], mature: [40, 70], old_growth: [70, 85] },
  westernhemlock: { young: [12, 30], mature: [30, 50], old_growth: [50, 70] },
  westernredcedar: { young: [10, 35], mature: [35, 50], old_growth: [50, 70] },
  sitkaspruce: { young: [15, 40], mature: [40, 70], old_growth: [70, 85] },
  engelmannspruce: { young: [10, 25], mature: [25, 40], old_growth: [40, 50] },
  subalpinefir: { young: [8, 20], mature: [20, 35], old_growth: [35, 45] },
  grandfir: { young: [12, 40], mature: [40, 60], old_growth: [60, 75] },
  pacificsilverfir: { young: [12, 30], mature: [30, 50], old_growth: [50, 65] },
  ponderosapine: { young: [10, 25], mature: [25, 40], old_growth: [40, 50] },
  shorepine: { young: [3, 8], mature: [8, 15], old_growth: [15, 20] },
  lodgepolepine: { young: [8, 20], mature: [20, 30], old_growth: [30, 40] },
  westernlarch: { young: [12, 30], mature: [30, 50], old_growth: [50, 60] },
  alpinelarch: { young: [5, 10], mature: [10, 15], old_growth: [15, 25] },
  bigleafmaple: { young: [8, 15], mature: [15, 30], old_growth: [30, 36] },
  vinemaple: { young: [3, 6], mature: [6, 8], old_growth: [8, 12] },
  redalder: { young: [8, 20], mature: [20, 30], old_growth: [30, 35] },
  blackcottonwood: { young: [12, 30], mature: [30, 50], old_growth: [50, 60] },
  tremblingaspen: { young: [8, 15], mature: [15, 25], old_growth: [25, 30] },
  paperbirch: { young: [8, 15], mature: [15, 25], old_growth: [25, 30] },
  garryoak: { young: [6, 12], mature: [12, 20], old_growth: [20, 25] },
  pacificmadrone: { young: [6, 12], mature: [12, 25], old_growth: [25, 30] },
  pacificdogwood: { young: [4, 8], mature: [8, 15], old_growth: [15, 20] },
  weepingwillow: { young: [3, 8], mature: [8, 15], old_growth: [15, 20] },
  fanpalm: { young: [4, 8], mature: [8, 15], old_growth: [15, 20] },
};
/** export_tree.py raises any auto height below this (max(3.5, ...)); the seeded pick respects it too. */
export const EXPORT_MIN_HEIGHT_M = 3.5;
/** The age range the seed picks from (low end raised to the exporter's 3.5 m minimum), or null (legacy rule). */
export function heightRangeFor(sp: TreeSpecies, age: AgeClass | undefined): [number, number] | null {
  const r = AGE_HEIGHT_RANGES_M[normKey(String(sp.key).split('_')[0])] ?? AGE_HEIGHT_RANGES_M[normKey(sp.scriptSpecies ?? '')];
  if (!r) return null;
  const [lo, hi] = r[age ?? 'mature'];
  return [Math.max(EXPORT_MIN_HEIGHT_M, lo), Math.min(90, hi)];
}
/** Deterministic 0..1 from (seed, salt): golden-ratio scrambled seed + FNV-1a of the salt, two murmur3 finaliser rounds
 *  (neighbouring seeds land far apart). */
export function seedUnit(seed: number, salt: string): number {
  let h = 2166136261;
  for (let i = 0; i < salt.length; i++) h = Math.imul(h ^ salt.charCodeAt(i), 16777619);
  let x = (Math.imul(Math.max(0, Math.floor(Number(seed) || 0)) >>> 0, 0x9e3779b1) + h) >>> 0;
  for (let r = 0; r < 2; r++) {
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
    x = (x ^ (x >>> 16)) >>> 0;
  }
  return x / 4294967296;
}
/** 0.1.85: the seed's height (0.1 m steps) inside the species' age range; null when the species has no range. */
export function seededHeight(sp: TreeSpecies, age: AgeClass | undefined, seed: number): number | null {
  const r = heightRangeFor(sp, age);
  if (!r) return null;
  const u = seedUnit(seed, `${normKey(String(sp.key).split('_')[0])}|${age ?? 'mature'}`);
  return Math.min(r[1], Math.max(r[0], Math.round((r[0] + u * (r[1] - r[0])) * 10) / 10));
}
/** Height default for an age class. With a seed (0.1.85): the seeded pick inside the species' age range. Without a seed,
 *  or for species without a range: the legacy single value (used to recognise untouched trees saved before 0.1.85). */
export function ageHeight(sp: TreeSpecies, age: AgeClass | undefined, seed?: number): number {
  if (seed !== undefined) {
    const h = seededHeight(sp, age, seed);
    if (h !== null) return h;
  }
  const fixed = AGE_HEIGHT_M[normKey(String(sp.key).split('_')[0])] ?? AGE_HEIGHT_M[normKey(sp.scriptSpecies ?? '')];
  if (fixed) return fixed[age ?? 'mature'];
  const [lo, hi] = sp.heightRange;
  const h = age === 'young' ? Math.round(lo * 0.6) : age === 'old_growth' ? Math.max(hi, sp.defaultHeight) : sp.defaultHeight;
  return Math.min(90, Math.max(3, h));
}
export function speciesForAge(sp: TreeSpecies, age: AgeClass | undefined, seed?: number): TreeSpecies {
  const o = sp.scriptSpecies ? AGE_PRESETS[sp.scriptSpecies]?.[age ?? 'mature'] : undefined;
  const a = sp.ageRatios?.[age ?? 'mature'];
  return { ...sp, ...(o ?? {}), ...(a ?? {}), defaultHeight: ageHeight(sp, age, seed) };
}
const ALPINE = /^(alpinelarch|subalpinefir|engelmannspruce|mountainhemlock|whitebarkpine)/;

const LABELS: Record<string, string> = {
  douglasfir: 'Douglas-fir',
  westernhemlock: 'Western hemlock',
  westernredcedar: 'Western redcedar',
  sitkaspruce: 'Sitka spruce',
  engelmannspruce: 'Engelmann spruce',
  subalpinefir: 'Subalpine fir',
  grandfir: 'Grand fir',
  pacificsilverfir: 'Pacific silver fir',
  ponderosapine: 'Ponderosa pine',
  shorepine: 'Shore pine',
  lodgepolepine: 'Lodgepole pine',
  westernlarch: 'Western larch',
  alpinelarch: 'Alpine larch',
  bigleafmaple: 'Bigleaf maple',
  vinemaple: 'Vine maple',
  redalder: 'Red alder',
  blackcottonwood: 'Black cottonwood',
  tremblingaspen: 'Trembling aspen',
  paperbirch: 'Paper birch',
  garryoak: 'Garry oak',
  pacificmadrone: 'Pacific madrone',
  pacificdogwood: 'Pacific dogwood',
  weepingwillow: 'Weeping willow',
  fanpalm: 'Fan palm',
};

export function labelFor(key: string): string {
  const [base, variant] = key.split('_');
  const b = LABELS[base] ?? base;
  return variant ? `${b} (${variant})` : b;
}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** One TreeSpecies from a presets entry (also used for chips the presets file lacks). */
export function buildSpeciesEntry(key: string, v: Record<string, unknown>, script: string | null): TreeSpecies {
  const hr = Array.isArray(v.height_m) ? (v.height_m as number[]) : [10, 30];
  const range: [number, number] = [num(hr[0], 10), num(hr[1], 30)];
  const t: TreeSpecies = {
    key,
    label: labelFor(key),
    latin: typeof v.latin === 'string' ? v.latin : undefined,
    heightRange: range,
    defaultHeight: Math.round((range[0] + range[1]) / 2),
    crownWidthRatio: num(v.crown_width_ratio, 0.34),
    crownBaseRatio: num(v.crown_base_height_ratio, 0.1),
    flareRatio: EXPORTER_FLARE_RATIO,
    forkChance: num(v.trunk_fork_probability, 0.15),
    forkHeight: num(v.fork_height_ratio, 0.08),
    snagChance: 0,
    alpine: ALPINE.test(key),
    scriptSpecies: script,
  };
  return script && EXPORTER_OVERRIDES[script] ? { ...t, ...EXPORTER_OVERRIDES[script] } : t;
}

export function buildSpecies(info: TreeInfo | null): TreeSpecies[] {
  const v24 = Boolean(info?.supportsV24);
  const supported = info?.supportedSpecies ?? ['western_redcedar'];
  const sp = info?.presets?.species ?? {};
  const variants = info?.presets?.windswept_variants ?? {};
  const entries: [string, Record<string, unknown>][] = Object.entries(sp);
  for (const [k, v] of Object.entries(variants)) {
    const base = sp[String(v.base ?? '')] ?? {};
    entries.push([k, { ...base, ...v }]);
  }
  // Species the exporter itself lists but the presets file lacks (e.g. v2.4 shore_pine) still get an entry.
  const have = new Set(entries.map(([k]) => k.replace(/_/g, '')));
  for (const s of supported) if (!have.has(s.replace(/_/g, ''))) entries.push([s.replace(/_/g, ''), {}]);
  const v267 = exporterAtLeast(info?.exporterVersion, [2, 6, 7]);
  if (v267) {
    for (const s of V267_NEW_SPECIES) if (!entries.some(([k]) => normKey(k) === normKey(s))) entries.push([s.replace(/_/g, ''), {}]);
    for (let i = 0; i < entries.length; i++) {
      const fb = V267_PRESET_FALLBACK[normKey(entries[i][0])];
      if (fb && !Array.isArray(entries[i][1].height_m)) entries[i] = [entries[i][0], { ...fb, ...entries[i][1] }];
    }
  }
  if (v24) for (const s of V24_SPECIES) if (!entries.some(([k]) => normKey(k) === normKey(s))) entries.push([s.replace(/_/g, ''), {}]);
  if (!entries.length) entries.push([DEFAULT_SPECIES, { height_m: [30, 60], crown_width_ratio: 0.4, crown_base_height_ratio: 0.1 }]);
  const list = entries.map(([key, v]) => {
    const script = supported.find((s) => s === key || s.replace(/_/g, '') === key) ?? (v267 ? V267_NEW_SPECIES.find((s) => s.replace(/_/g, '') === key) : undefined) ?? (v24 && isV24Species(key) ? V24_SPECIES.find((s) => normKey(s) === normKey(key)) ?? null : null);
    const e = buildSpeciesEntry(key, v, script);
    if (!script) return e;
    const tbl = exporterRatioTables(info?.exporterVersion);
    const ar = tbl.age[script];
    // Override species (redcedar) keep their base values but still take a newer exporter's age table (v2.6.7+).
    if (EXPORTER_OVERRIDES[script]) return ar ? { ...e, ageRatios: ar } : e;
    const r = tbl.base[script];
    return r || ar ? { ...e, ...(r ?? {}), ...(ar ? { ageRatios: ar } : {}) } : e;
  });
  // Below v2.4 the new species are hidden.
  return v24 ? list : list.filter((s) => !isV24Species(s.key));
}

import { DEFAULT_VARIANTS, DEFAULT_VARIETY, resolveShade, type Shade, type ShadeGroup } from './treeShade';

export type LockField = 'crown_width' | 'crown_base' | 'flare' | 'fork_chance' | 'snag' | 'trunk_lean' | 'wind_sweep' | 'wind_dir' | 'trunk_thickness';

/** export_tree.py v2.4 additions (ranges confirmed by Modder). null = preset; null wind_dir = seeded direction. */
export type GrowthForm = 'auto' | 'sheltered' | 'exposed' | 'coastal_bluff';
export const GROWTH_FORMS: GrowthForm[] = ['auto', 'sheltered', 'exposed', 'coastal_bluff'];
export const V24_RANGES = {
  trunk_lean: { min: 0, max: 1, step: 0.005 }, // trunk top shifts 0.40 x height x lean
  wind_sweep: { min: 0, max: 1, step: 0.005 },
  wind_dir: { min: 0, max: 360, step: 1 }, // degrees CCW from +X
};
/** Species that need exporter v2.4 (hidden below it). */
export const V24_SPECIES = ['shore_pine', 'subalpine_fir', 'ponderosa_pine'];
export const normKey = (k: string) => k.toLowerCase().replace(/[^a-z]/g, '');
export function isV24Species(key: string) {
  return V24_SPECIES.some((s) => normKey(s) === normKey(key));
}
/** Shore pine trunk_lean presets per growth_form (auto: unknown, treated as 0 in the proxy). */
export const SHORE_PINE_LEAN: Record<GrowthForm, number> = { auto: 0, sheltered: 0.02, exposed: 0.35, coastal_bluff: 0.75 };
export function isShorePine(sp: { key: string; scriptSpecies: string | null }) {
  return normKey(sp.scriptSpecies ?? sp.key) === 'shorepine';
}

/** Shore pine growth_forms table (export_tree.py SPECIES['shore_pine'].growth_forms) — fork/leaders only. */
export const SHORE_PINE_GROWTH: Record<Exclude<GrowthForm, 'auto'>, { forkChance: number; leaders: [number, number]; forkHeight?: number }> = {
  sheltered: { forkChance: 0.0, leaders: [1, 1] },
  exposed: { forkChance: 0.15, leaders: [2, 2] },
  coastal_bluff: { forkChance: 1.0, leaders: [2, 4], forkHeight: 0.12 },
};
const SHORE_PINE_GROWTH_WEIGHTS: [Exclude<GrowthForm, 'auto'>, number][] = [
  ['sheltered', 0.5],
  ['exposed', 0.3],
  ['coastal_bluff', 0.2],
];

/** Resolve shore pine growth_form the same way as export_tree.resolve_growth_form (PCG64 auto pick). */
export function resolveShorePineGrowthForm(seed: number, gf: GrowthForm | undefined): Exclude<GrowthForm, 'auto'> | null {
  const g = gf ?? 'auto';
  if (g !== 'auto') return g;
  const total = SHORE_PINE_GROWTH_WEIGHTS.reduce((s, [, w]) => s + w, 0);
  // export_tree: np.random.default_rng(int(seed) * 577 + 3).random() * sum(w)
  const u = numpyDefaultRngRandom(Math.trunc(seed) * 577 + 3) * total;
  let acc = 0;
  for (const [k, w] of SHORE_PINE_GROWTH_WEIGHTS) {
    acc += w;
    if (u < acc) return k;
  }
  return SHORE_PINE_GROWTH_WEIGHTS[SHORE_PINE_GROWTH_WEIGHTS.length - 1][0];
}

export type ProxyForkResolved = {
  fork_chance: number;
  fork_height: number;
  leaders: [number, number];
  growth_form: Exclude<GrowthForm, 'auto'> | null;
};

/** Everything the Trees panel edits; stored as params.ui in the library asset. */
export type SplitMode = 'auto' | 'never' | 'always';
export const SPLIT_MODES: { key: SplitMode; label: string }[] = [
  { key: 'auto', label: 'Auto / Random' },
  { key: 'never', label: 'Single / Never' },
  { key: 'always', label: 'Split / Always' },
];
/** Species whose below-ground split roll is separate from fork chance (exporter ms_below). */
const MS_BELOW_SPECIES = new Set(['red_alder', 'paper_birch']);

/** fork_chance sent to the exporter: never = 0, always = 1, auto = existing behaviour (null when locked = preset). */
/** Western redcedar never splits (exporter v2.8.3 forces one stem too): Single is the only split mode. */
export function isRedcedar(species: string | null | undefined): boolean {
  return !!species && species.replace(/_/g, '').toLowerCase().startsWith('westernredcedar');
}
export function effectiveSplitMode(ui: TreeUi): SplitMode {
  return isRedcedar(ui.species) ? 'never' : (ui.split_mode ?? 'auto');
}
export function forkChanceParam(ui: TreeUi): number | null {
  const m = effectiveSplitMode(ui);
  if (m === 'never') return 0;
  if (m === 'always') return 1;
  return isLocked(ui, 'fork_chance') ? null : round(ui.fork_chance, 4);
}

/** Single (never): pin stem_count 1 for every species (multi-stem presets such as vine maple, alder, birch grow one trunk;
 *  an explicit stem_count also skips the exporter's below-ground split roll). Auto keeps the preset stems. */
function splitNeverExtras(ui: TreeUi, _sp: TreeSpecies, _v26: Partial<Record<V26Key, number>>): { stem_count?: number } {
  return effectiveSplitMode(ui) === 'never' ? { stem_count: 1 } : {};
}
/** Exporter conifer families (export_tree.py _CONIFER_FAM): young conifers never fork (single pointed leader). */
export const CONIFER_FAMILIES = new Set(['fir', 'spruce', 'hemlock', 'cedar', 'pine', 'larch']);
export function splitAlwaysUnavailable(age: AgeClass | undefined, family: string | null | undefined): boolean {
  return (age ?? 'mature') === 'young' && !!family && CONIFER_FAMILIES.has(family);
}
/** Always is disabled for young conifers; treat sticky Always state as Auto for preview/export UI. */
export function effectiveSplitModeForFamily(ui: TreeUi, family: string | null | undefined): SplitMode {
  const m = effectiveSplitMode(ui);
  if (m === 'always' && splitAlwaysUnavailable(ui.age_class, family)) return 'auto';
  return m;
}
/** Quick-preview fork chance — young conifers always 0 (export_tree._juvenile). */
export function proxyForkChance(ui: TreeUi, family: string | null | undefined, resolvedForkChance: number): number {
  return resolveProxyFork(ui, family, resolvedForkChance, ui.fork_height).fork_chance;
}

/**
 * Effective Quick-preview fork params matching export_tree.load_params + skeleton_will_fork inputs:
 * young conifer / redcedar / Single→0, Split→1, Auto uses explicit slider or growth-form/species preset.
 */
export function resolveProxyFork(
  ui: TreeUi,
  family: string | null | undefined,
  resolvedForkChance: number,
  forkHeight: number,
  speciesIsShorePine = false,
): ProxyForkResolved {
  const seed = Math.max(0, Math.round(ui.seed));
  const gf = speciesIsShorePine ? resolveShorePineGrowthForm(seed, ui.growth_form) : null;
  const gfFork = gf ? SHORE_PINE_GROWTH[gf] : null;
  const leaders: [number, number] = gfFork ? gfFork.leaders : [2, 2];
  // Prefer the UI fork_height (always sent explicit to the exporter); fall back to growth-form override.
  const fork_height = Number.isFinite(forkHeight) ? forkHeight : (gfFork?.forkHeight ?? 0.08);

  if (splitAlwaysUnavailable(ui.age_class, family)) {
    return { fork_chance: 0, fork_height, leaders: [1, 1], growth_form: gf };
  }
  const m = effectiveSplitModeForFamily(ui, family);
  if (m === 'never') return { fork_chance: 0, fork_height, leaders: [1, 1], growth_form: gf };
  if (m === 'always') return { fork_chance: 1, fork_height, leaders: leaders[1] < 2 ? [2, 2] : leaders, growth_form: gf };

  const explicit = forkChanceParam(ui);
  // Locked Auto: exporter fills from species after growth_form merge — not the presets JSON alone.
  const fork_chance = explicit ?? (gfFork ? gfFork.forkChance : resolvedForkChance);
  return { fork_chance, fork_height, leaders, growth_form: gf };
}

export type HeightSource = 'range' | 'manual' | 'stored';
export type TreeUi = {
  species: string;
  age_class: AgeClass;
  seed: number;
  height_m: number;
  /** Proportion lock (on by default). */
  lockAll: boolean;
  /** Per-slider unlocks (only meaningful while lockAll is on). */
  unlocked: Partial<Record<LockField, boolean>>;
  crown_width: number;
  crown_base: number;
  fork_chance: number;
  fork_height: number;
  /** Split control: auto = fork chance (slider / preset), never = single trunk, always = forked. Absent = auto. */
  split_mode?: SplitMode;
  snag_top_chance: number;
  /** Flare: auto follows height (species ratio) unless overridden. */
  flareAuto: boolean;
  flare_radius_m: number;
  design_slope_deg: number;
  sinkAuto: boolean;
  sink_m: number;
  tri_budget: number;
  barkSetId: string | null;
  leafSetId: string | null;
  /** Optional branch bark set; null = branches use the trunk bark. */
  branchSetId: string | null;
  /** Custom MGA image (Texture set id) for bark / branch; null/absent = auto (built from roughness). */
  barkMgaSetId?: string | null;
  branchMgaSetId?: string | null;
  /** Albedo shade per group (optional: older saved assets lack it). */
  shade?: Partial<Record<ShadeGroup, Partial<Shade>>>;
  /** 0..1 seed variety amount; variant count 1..4 (variant = seed mod N). */
  shadeVariety?: number;
  shadeVariants?: number;
  /** export_tree.py v2.3 trunk_kink (0..1, default 0.5); stripped by treeExport.cjs for older exporters. */
  trunk_kink?: number;
  /** v2.4 (sent only to exporter >= 2.4). */
  branch_density?: number;
  leaf_fullness?: number;
  growth_form?: GrowthForm;
  trunk_lean?: number;
  wind_sweep?: number;
  wind_dir?: number;
  /** Legacy (pre-v2.6 builds): paper_birch stems; migrated into v26.stem_count when != 1. */
  stem_count?: number;
  /** v2.6.12 (sent only to exporter >= 2.6.12): trunk thickness multiplier (0.70-1.30 locked, up to 1.60 unlocked) and per-seed variance 0-0.10. Absent = 1.0 / 0.05. */
  trunk_thickness?: number;
  seed_variance?: number;
  /** 0.1.85: where height_m came from. 'range' = the seed's pick inside the age range (exporter height jitter off);
   *  'manual' = slider; 'stored' = a tree saved before 0.1.85 (kept exactly, never recomputed). Absent = legacy default. */
  height_src?: HeightSource;
  /** Bark moss layer (absent = off; old saves load with moss off). Sent as params.bark_moss; treeExport.cjs strips it when off or below MOSS_MIN_EXPORTER. */
  bark_moss?: Partial<BarkMoss>;
  /** Fan palm only. Absent = species default (28 live fronds, skirt 0.35). */
  palm_fronds?: number;
  palm_skirt?: number;
  /** v2.6 geometry overrides; absent key = exporter preset (not sent). Reset to species clears them. */
  v26?: Partial<Record<V26Key, number>>;
};

/** export_tree.py v2.6 geometry sliders (ranges come from the installed schema at runtime). */
export type V26Key = 'stem_count' | 'stem_splay' | 'limb_crook' | 'leader_droop' | 'trunk_fork_height' | 'bark_tile';
/** section 'trunk' = shown in the Trunk section instead of under Species; unset = slider position when no preset is known. */
export const V26_SLIDERS: { key: V26Key; label: string; step: number; fmt: (v: number) => string; section?: 'trunk'; unset?: number; presetHint?: string; fixedStep?: boolean }[] = [
  { key: 'stem_count', label: 'Stems', step: 1, fmt: (v) => `${Math.round(v)}${Math.round(v) === 1 ? ' (single trunk)' : ''}` },
  { key: 'stem_splay', label: 'Stem splay (deg)', step: 0.5, fmt: (v) => `${v.toFixed(1)} deg` },
  { key: 'limb_crook', label: 'Limb crook', step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: 'leader_droop', label: 'Leader droop', step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: 'trunk_fork_height', label: 'Trunk fork height (fraction)', step: 0.005, fmt: (v) => v.toFixed(3) },
  // v2.6.3: metres of trunk per vertical bark repeat (UVs only). Preset = species bark_tile_m[1], 1.0-2.0 m.
  { key: 'bark_tile', label: 'Bark tiling (m per repeat)', step: 0.05, fmt: (v) => `${v.toFixed(2)} m`, section: 'trunk', unset: 1.5, presetHint: 'species 1.0-2.0 m', fixedStep: true },
];
/** Mirrors export_tree.py v2.6.1 V26_NOOPS / FAMILIES / SPECIES (display only; unset keys are never sent). */
const V26_NOOP: Record<V26Key, number | null> = { stem_count: 1, stem_splay: 20, limb_crook: 0, leader_droop: 0, trunk_fork_height: null, bark_tile: null };
const V26_FAMILY: Record<string, Partial<Record<V26Key, number>>> = {
  hemlock: { leader_droop: 0.75 },
  larch: { limb_crook: 0.25 },
  spreading_broadleaf: { limb_crook: 0.5 },
  clump_broadleaf: { stem_count: 3, stem_splay: 12 },
  tall_broadleaf: { limb_crook: 0.35 },
};
const V26_SPECIES: Record<string, Partial<Record<V26Key, number>>> = {
  bigleaf_maple: { limb_crook: 0.4 },
  garry_oak: { limb_crook: 0.8 },
  pacific_madrone: { limb_crook: 0.7 },
  red_alder: { stem_count: 2, stem_splay: 8 },
  trembling_aspen: { stem_count: 1 },
  vine_maple: { stem_count: 5, stem_splay: 20, limb_crook: 0.3 },
  paper_birch: { stem_count: 3, stem_splay: 10 },
  pacific_dogwood: { stem_count: 1, stem_splay: 10, limb_crook: 0.35 },
};
const LEGACY_V26 = new Set(['western_redcedar', 'shore_pine', 'ponderosa_pine', 'subalpine_fir']);
export function v26Preset(species: string | null, family: string | null): Record<V26Key, number | null> {
  if (species && LEGACY_V26.has(species)) return { ...V26_NOOP };
  return { ...V26_NOOP, ...(family ? V26_FAMILY[family] ?? {} : {}), ...(species ? V26_SPECIES[species] ?? {} : {}) };
}
/** Keys the user touched (plus a legacy birch stem_count), rounded; treeExport.cjs drops them for older exporters. */
export function v26Params(ui: TreeUi, sp: TreeSpecies): Partial<Record<V26Key, number>> {
  const legacy = normKey(sp.scriptSpecies ?? sp.key) === 'paperbirch' && ui.stem_count && ui.stem_count !== 1 ? { stem_count: ui.stem_count } : {};
  const out: Partial<Record<V26Key, number>> = {};
  for (const [k, v] of Object.entries({ ...legacy, ...(ui.v26 ?? {}) })) if (typeof v === 'number' && Number.isFinite(v)) out[k as V26Key] = k === 'stem_count' ? Math.round(v) : round(v, k === 'bark_tile' ? 2 : 4);
  return out;
}

export function findSpecies(list: TreeSpecies[], key: string): TreeSpecies {
  return list.find((s) => s.key === key) ?? list.find((s) => s.key === DEFAULT_SPECIES) ?? list[0];
}

export function defaultTreeUi(base: TreeSpecies, age: AgeClass = 'mature', seed = 1, legacyHeight = false): TreeUi {
  const sp = speciesForAge(base, age, legacyHeight ? undefined : seed);
  const H = sp.defaultHeight;
  const ranged = !legacyHeight && heightRangeFor(base, age) !== null;
  return {
    species: sp.key,
    age_class: age,
    seed,
    height_m: H,
    ...(ranged ? { height_src: 'range' as const } : {}),
    lockAll: true,
    unlocked: {},
    crown_width: round(sp.crownWidthRatio * H, 2),
    crown_base: sp.crownBaseRatio,
    fork_chance: sp.forkChance,
    fork_height: sp.forkHeight,
    snag_top_chance: sp.snagChance,
    flareAuto: true,
    flare_radius_m: round(sp.flareRatio * H, 3),
    design_slope_deg: sp.alpine ? 35 : 25,
    sinkAuto: true,
    sink_m: 0,
    tri_budget: 8000,
    barkSetId: null,
    leafSetId: null,
    branchSetId: null,
    barkMgaSetId: null,
    branchMgaSetId: null,
    shade: {},
    shadeVariety: DEFAULT_VARIETY,
    shadeVariants: DEFAULT_VARIANTS,
    trunk_kink: 0.5,
    branch_density: 0.5,
    leaf_fullness: leafFullnessDefault(base.scriptSpecies),
    growth_form: 'auto',
    trunk_lean: 0,
    wind_sweep: 0,
    wind_dir: 0,
    trunk_thickness: 1,
    seed_variance: 0.05,
  };
}

/** params.json "bark_moss" block (key names fixed by the exporter owner). */
export type BarkMoss = {
  enabled: boolean;
  texture_dir: string;
  /** 0..1 fraction of tree height where moss starts (<= height). */
  height_min: number;
  /** 0..1 fraction of tree height the moss climbs to. */
  height: number;
  density: number;
  edge_softness: number;
  /** 0..360 deg: side the moss favours. */
  side_angle: number;
  side_bias: number;
  streak: number;
  /** Pattern noise frequency (1/m), 0.1..10. */
  noise_scale: number;
  /** Moss texture repeats per metre, 0.1..8. */
  tiling: number;
  /** #rrggbb multiply on the moss texture. */
  tint: string;
  /** Vary per tree (seeded). */
  jitter: boolean;
  /** Optional 0..999 pattern seed; omitted when unset. */
  seed?: number;
  /** Shade, same ranges as bark/leaf shade (SHADE_RANGE): brightness/saturation -0.5..0.5, hue_shift -15..15 deg, darken -0.5..0. */
  brightness: number;
  saturation: number;
  hue_shift: number;
  darken: number;
};
/** Defaults from reference photos: heavy at root flare, streaky one-sided climb, broken top edge. */
export const BARK_MOSS_DEFAULTS: BarkMoss = {
  enabled: false,
  texture_dir: '',
  height_min: 0,
  height: 0.35,
  density: 0.6,
  edge_softness: 0.25,
  side_angle: 0,
  side_bias: 0.4,
  streak: 0.5,
  noise_scale: 1.2,
  tiling: 1,
  tint: '#ffffff',
  jitter: true,
  brightness: 0,
  saturation: 0,
  hue_shift: 0,
  darken: 0,
};
const clampN = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
export function barkMossParams(m: Partial<BarkMoss> | undefined): BarkMoss {
  const d = BARK_MOSS_DEFAULTS;
  const x = m ?? {};
  const height = round(clampN(x.height, 0, 1, d.height), 3);
  const seed = typeof x.seed === 'number' && Number.isFinite(x.seed) ? Math.round(clampN(x.seed, 0, 999, 0)) : undefined;
  return {
    enabled: x.enabled === true,
    texture_dir: typeof x.texture_dir === 'string' ? x.texture_dir : '',
    height_min: round(Math.min(height, clampN(x.height_min, 0, 1, d.height_min)), 3),
    height,
    density: round(clampN(x.density, 0, 1, d.density), 3),
    edge_softness: round(clampN(x.edge_softness, 0, 1, d.edge_softness), 3),
    side_angle: round(clampN(x.side_angle, 0, 360, d.side_angle), 1),
    side_bias: round(clampN(x.side_bias, 0, 1, d.side_bias), 3),
    streak: round(clampN(x.streak, 0, 1, d.streak), 3),
    noise_scale: round(clampN(x.noise_scale, 0.1, 10, d.noise_scale), 3),
    tiling: round(clampN(x.tiling, 0.1, 8, d.tiling), 3),
    tint: typeof x.tint === 'string' && /^#[0-9a-f]{6}$/i.test(x.tint) ? x.tint.toLowerCase() : d.tint,
    brightness: round(clampN(x.brightness, -0.5, 0.5, 0), 3),
    saturation: round(clampN(x.saturation, -0.5, 0.5, 0), 3),
    hue_shift: round(clampN(x.hue_shift, -15, 15, 0), 2),
    darken: round(clampN(x.darken, -0.5, 0, 0), 3),
    jitter: x.jitter !== false,
    ...(seed !== undefined ? { seed } : {}),
  };
}

export const TRUNK_THICKNESS_MIN = 0.7;
export const TRUNK_THICKNESS_MAX_LOCKED = 1.3;
export const TRUNK_THICKNESS_MAX = 1.6;
/** Firs fail trunk-visibility checks earlier: lower locked max for these species ids (preset keys douglas_fir, grand_fir, pacific_silver_fir). */
export const TRUNK_THICKNESS_FIR_SPECIES = ['douglas_fir', 'grand_fir', 'pacific_silver_fir'];
export const TRUNK_THICKNESS_MAX_LOCKED_FIR = 1.2;
/** Fir locked max for mature / old_growth (young keeps TRUNK_THICKNESS_MAX_LOCKED_FIR). */
export const TRUNK_THICKNESS_MAX_LOCKED_FIR_OLD = 1.05;
const FIR_NORM = new Set(TRUNK_THICKNESS_FIR_SPECIES.map((s) => s.replace(/[^a-z]/g, '')));
/** Locked trunk_thickness max for a species (accepts 'douglas_fir' or UI key 'douglasfir'). */
export function trunkThicknessLockedMax(age: AgeClass | null | undefined, ...ids: (string | null | undefined)[]): number {
  if (!ids.some((id) => FIR_NORM.has(String(id ?? '').toLowerCase().replace(/[^a-z]/g, '')))) return TRUNK_THICKNESS_MAX_LOCKED;
  // Firs are age-aware: young 1.20, mature / old_growth 1.05 (missing age = mature).
  return age === 'young' ? TRUNK_THICKNESS_MAX_LOCKED_FIR : TRUNK_THICKNESS_MAX_LOCKED_FIR_OLD;
}

export function round(v: number, d: number) {
  const k = Math.pow(10, d);
  return Math.round(v * k) / k;
}

export function isLocked(ui: TreeUi, f: LockField): boolean {
  return ui.lockAll && !ui.unlocked[f];
}

/** sink = (max(1.25% H, flare·tan(slope)) + 0.05) × 1.2 — same as export_tree.py. */
export function autoSink(H: number, flare: number, slopeDeg: number): number {
  return (Math.max(0.0125 * H, flare * Math.tan((slopeDeg * Math.PI) / 180)) + 0.05) * 1.2;
}

export type ResolvedTree = {
  height_m: number;
  crown_width: number;
  crown_base: number;
  flare_radius_m: number;
  fork_chance: number;
  snag_top_chance: number;
  sink_auto_m: number;
  sink_m: number;
};

/** Apply the proportion lock / auto rules to get the effective values (sp = age-adjusted species). */
export function resolveTree(ui: TreeUi, sp: TreeSpecies): ResolvedTree {
  const H = ui.height_m;
  const crown_width = isLocked(ui, 'crown_width') ? round(sp.crownWidthRatio * H, 3) : ui.crown_width;
  const crown_base = isLocked(ui, 'crown_base') ? sp.crownBaseRatio : ui.crown_base;
  const flareFollows = ui.flareAuto && isLocked(ui, 'flare');
  const flare_radius_m = flareFollows ? round(sp.flareRatio * H, 4) : ui.flare_radius_m;
  const sink_auto_m = autoSink(H, flare_radius_m, ui.design_slope_deg);
  return {
    height_m: H,
    crown_width,
    crown_base,
    flare_radius_m,
    fork_chance: isLocked(ui, 'fork_chance') ? sp.forkChance : ui.fork_chance,
    snag_top_chance: isLocked(ui, 'snag') ? sp.snagChance : ui.snag_top_chance,
    sink_auto_m,
    sink_m: ui.sinkAuto ? sink_auto_m : ui.sink_m,
  };
}

/** Library params.json for a tree asset: export_tree.py keys + ui (ignored by the script). */
export function treeParamsFor(
  ui: TreeUi,
  sp: TreeSpecies,
  tex: {
    bark: string | null;
    leaf: string | null;
    pivot: [number, number] | null;
    branch?: string | null;
    barkNrm?: string | null;
    barkMga?: string | null;
    branchNrm?: string | null;
    branchMga?: string | null;
  },
  name: string,
  /** Exporter family (treeGroups.ts mapping); written next to species. */
  family: string | null = null,
) {
  const r = resolveTree(ui, sp);
  return {
    kind: 'tree' as const,
    name,
    // v2.6 generic = family-only (species null).
    species: sp.familyOnly ? null : sp.scriptSpecies ?? sp.key,
    family: sp.familyOnly ?? family,
    seed: Math.max(0, Math.round(ui.seed)),
    height_m: round(r.height_m, 3),
    age_class: ui.age_class ?? 'mature',
    // crown_width_m is METRES (crown diameter); null = exporter preset (age-class frac × height).
    crown_width_m: isLocked(ui, 'crown_width') ? null : round(r.crown_width, 3),
    // crown_base is a FRACTION of height (0–0.8); null = exporter default (0.10 redcedar).
    crown_base: isLocked(ui, 'crown_base') ? null : round(r.crown_base, 4),
    // Locked = null so the exporter's age-class preset applies.
    fork_chance: forkChanceParam(ui),
    snag_top_chance: isLocked(ui, 'snag') ? null : round(ui.snag_top_chance, 4),
    fork_height: round(ui.fork_height, 4),
    flare_radius_m: ui.flareAuto && isLocked(ui, 'flare') ? null : round(r.flare_radius_m, 4),
    design_slope_deg: ui.design_slope_deg,
    // null = let the exporter apply the same auto rule (manifest then says sink_auto)
    sink_m: ui.sinkAuto ? null : round(ui.sink_m, 4),
    tri_budget: Math.max(1500, Math.round(ui.tri_budget)),
    trunk_kink: round(Math.min(1, Math.max(0, ui.trunk_kink ?? 0.5)), 4),
    // v2.4 (treeExport.cjs strips these for older exporters). Locked overrides = null so the preset applies.
    branch_density: round(Math.min(1, Math.max(0, ui.branch_density ?? 0.5)), 4),
    leaf_fullness: round(Math.min(1, Math.max(0, ui.leaf_fullness ?? 0.5)), 4),
    growth_form: isShorePine(sp) ? ui.growth_form ?? 'auto' : null,
    trunk_lean: isLocked(ui, 'trunk_lean') ? null : round(Math.min(1, Math.max(0, ui.trunk_lean ?? 0)), 4),
    wind_sweep: isLocked(ui, 'wind_sweep') ? null : round(ui.wind_sweep ?? 0, 4),
    wind_dir: isLocked(ui, 'wind_dir') ? null : round(ui.wind_dir ?? 0, 1),
    // v2.6.12 (treeExport.cjs strips these for exporters < 2.6.12). No app-side jitter: the exporter seeds the variance.
    trunk_thickness: round(Math.min(isLocked(ui, 'trunk_thickness') ? trunkThicknessLockedMax(ui.age_class ?? 'mature', ui.species, sp.scriptSpecies) : TRUNK_THICKNESS_MAX, Math.max(TRUNK_THICKNESS_MIN, ui.trunk_thickness ?? 1)), 3),
    seed_variance: round(Math.min(0.1, Math.max(0, ui.seed_variance ?? 0.05)), 3),
    // 0.1.85: a seed-picked height is already the seed's variation -> exporter (v2.9.1) skips its seed_variance height
    // jitter (trunk / crown base jitter stay). Absent for manual, stored (pre-0.1.85) and legacy heights: unchanged output.
    ...(ui.height_src === 'range' ? { height_jitter: false } : {}),
    // Bark moss: only once the user touched the section (keeps untouched saves identical).
    ...(ui.bark_moss ? { bark_moss: barkMossParams(ui.bark_moss) } : {}),
    // v2.6 geometry: only keys the user touched (absent = exporter preset).
    ...v26Params(ui, sp),
    ...splitNeverExtras(ui, sp, v26Params(ui, sp)),
    ...(sp.scriptSpecies === 'fan_palm' ? {
      frond_count: Math.round(Math.min(64, Math.max(8, ui.palm_fronds ?? 28))),
      skirt: Math.min(1, Math.max(0, ui.palm_skirt ?? 0.35)),
      trunk_lean: round(Math.min(1, Math.max(0, ui.trunk_lean ?? 0.06)), 4),
    } : {}),
    lod_ratios: [1, 0.25, 0.05],
    bark_texture: tex.bark,
    leaf_texture: tex.leaf,
    // export_tree.py v2.2: optional trunk bark normal / MGA (null = derived from the albedo).
    bark_texture_nrm: tex.bark ? tex.barkNrm ?? null : null,
    bark_texture_mga: tex.bark ? tex.barkMga ?? null : null,
    branch_texture: tex.branch ?? null,
    branch_texture_nrm: tex.branch ? tex.branchNrm ?? null : null,
    branch_texture_mga: tex.branch ? tex.branchMga ?? null : null,
    leaf_pivot: tex.leaf ? tex.pivot : null,
    texture_res: 1024,
    previews: true,
    // App-owned shading: main.cjs bakes shaded copies of bark/branch/leaf albedos from ui.shade_resolved at
    // Preview/Export (electron/shadeBake.cjs) and swaps those paths in; this file keeps the original paths.
    ui: { ...ui, shade_resolved: resolveShade(ui, ui.seed) },
  };
}

export type TreeParams = ReturnType<typeof treeParamsFor>;

export function treeAssetName(ui: TreeUi): string {
  return `${ui.species}_s${Math.max(0, Math.round(ui.seed))}`;
}

export function randomSeed() {
  return Math.floor(Math.random() * 999_999) + 1;
}
