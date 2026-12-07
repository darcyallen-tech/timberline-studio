"""Export a rule-based TF3 tree (v1: western_redcedar) -> LOD0/1/2 FBX + TGA pack + manifest.

Headless:
  blender -b -P export_tree.py -- --params params.json --out <root>
Writes <root>/<name>/ and prints one @@JSON@@{...} result line (same contract as export_rock.py).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
import traceback
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

SCRIPT_DIR = Path(__file__).resolve().parent
_cands = []
if SCRIPT_DIR.is_dir() and (SCRIPT_DIR / Path(__file__).name).is_file():
    _cands.append(str(SCRIPT_DIR))
else:  # running from Blender's Text Editor: __file__ is not a real file on disk
    _env = os.environ.get("TIMBERLINE_TREE_EXPORTER")
    if _env:
        _cands.append(_env)
    if os.path.isdir("/workspace/tree_exporter"):
        _cands.append("/workspace/tree_exporter")
for _c in _cands:
    if _c not in sys.path:
        sys.path.insert(0, _c)
try:
    from tga_io import save_tga, load_tga  # noqa: E402
    from moss_join_seams import boundary_spec as _moss_boundary_spec, repair as _moss_repair_boundaries, reference as _moss_boundary_reference
except ImportError as _e:
    raise ImportError("Run headless: blender -b -P export_tree.py -- --params p.json --out <root> "
                      "(see TREE_CLI.md)") from _e

MARK = "@@JSON@@"
ELEMENT = "tree"            # same element/mesh name in every LOD (no _lodX)
LOD2_MAX_BYTES = 256 * 1024  # TF3 Model Editor hard limit (mesh data)
VERSION = "tree_exporter v2.9.6"


def log(m):
    print(m, flush=True)


# ---------------------------------------------------------------------------
# Species presets
# ---------------------------------------------------------------------------
SPECIES = {
    "western_redcedar": {
        "legacy": True, "family": "cedar",
        "height_m": 35.0,
        "crown_width_frac": 0.34,   # crown diameter / height
        "crown_base_frac": 0.10,    # crown starts low on open-grown trees
        "dbh_radius_frac": 0.022,   # trunk radius at breast height / height
        "flare_mult": 1.9,          # flare (lobe tip) radius / dbh radius
        "lobes": (5, 7),
        "limbs_per_m": 1.9,
        "limb_elev": (-0.40, 0.55), # start elevation (rad) bottom..top of crown
        "limb_droop": 0.36,
        "limb_hook": 0.24,          # J-hook tip upsweep
        "foliage_k": 2.6,           # foliage card area per limb = k * L^2
        "leaders": (2, 3),
        "bark_rough": 0.92,
        "leaf_rough": 0.70,
        "bark_tile_m": (1.6, 2.0),  # (circumference metres per u tile, metres per v tile)
        "fork_chance": 0.15,
        "snag_top_chance": 0.0,
        "buttress_base": 0.30,      # share of flare that is round (rest follows the root lobes)
        "limb_thick": 1.0,          # limb tube radius multiplier
        "lower_sparse": 0.0,        # max chance to drop a limb at the crown base (fades out by mid-crown)
        "snag_frac": (0.10, 0.16),  # dead spike length / height when a snag top is built
        # v2.4 per-species layout
        "foliage_archetype": "scale_spray",
        "twigs_per_limb": 4,        # 2nd-order branchlets per primary limb
        "twig_len": 0.42,           # branchlet length / limb length (at limb base)
        "twig_droop": 0.45,         # branchlet tip droop
        "twig_spread": 0.85,        # sideways component of branchlet direction (vs along limb)
        # per-age overrides of the keys above; 'mature' = the base table (v2.0 behaviour)
        "age_classes": {
            "mature": {},
            "young": {
                "crown_width_frac": 0.26, "crown_base_frac": 0.05, "flare_mult": 1.35,
                "dbh_radius_frac": 0.018, "lobes": (4, 5), "buttress_base": 0.45,
                "limb_droop": 0.26, "limb_hook": 0.26, "limb_thick": 0.8, "limbs_per_m": 2.2,
                "fork_chance": 0.05, "snag_top_chance": 0.0,
            },
            "old_growth": {
                "crown_width_frac": 0.40, "crown_base_frac": 0.47, "flare_mult": 2.6,
                "dbh_radius_frac": 0.030, "lobes": (6, 8), "buttress_base": 0.18,
                "limb_droop": 0.55, "limb_hook": 0.16, "limb_thick": 1.45, "limbs_per_m": 1.6,
                "lower_sparse": 0.45, "fork_chance": 0.30, "snag_top_chance": 0.5,
            },
        },
    },
    # v2.4: lodgepole/shore pine (Pinus contorta var. contorta): short, irregular, open, upswept limbs
    "shore_pine": {
        "legacy": True, "family": "pine",
        "height_m": 12.0, "crown_width_frac": 0.50, "crown_base_frac": 0.22, "dbh_radius_frac": 0.020,
        "flare_mult": 1.35, "lobes": (3, 5), "limbs_per_m": 2.4, "limb_elev": (0.05, 0.85),
        "limb_droop": 0.12, "limb_hook": 0.30, "foliage_k": 1.7, "leaders": (2, 4),   # multi-leader 2-4
        "bark_rough": 0.90, "leaf_rough": 0.62, "bark_tile_m": (1.0, 1.2), "fork_chance": 0.30,
        "snag_top_chance": 0.0, "buttress_base": 0.55, "limb_thick": 1.25, "lower_sparse": 0.30,
        "snag_frac": (0.08, 0.14),
        "foliage_archetype": "tufted_needle", "twigs_per_limb": 3, "twig_len": 0.38,
        "twig_droop": -0.10, "twig_spread": 0.75, "leaf_tex": "pine_brush", "pine_v268": True,
        "seed_var": 2.6,            # skeleton jitter multiplier vs cedar (1.0): shore pine is very irregular
        "wind_sweep": 0.35, "trunk_lean": 0.35,
        # growth_form presets (override base + age keys); 'auto' = seeded 50/30/20
        "growth_forms": {
            "sheltered": {"height_range": (10.0, 20.0), "crown_width_frac": 0.38, "crown_base_frac": 0.06, "dbh_radius_frac": 0.016,
                          "fork_chance": 0.0, "leaders": (1, 1), "wind_sweep": 0.03, "trunk_lean": 0.02,
                          "limb_elev": (0.0, 0.65), "limb_droop": 0.06, "limb_hook": 0.35, "limbs_per_m": 2.6,
                          "lower_sparse": 0.15, "seed_var": 1.5, "kink_mult": 0.5, "limb_thick": 1.0},
            "exposed": {"height_range": (7.0, 13.0), "crown_width_frac": 0.55, "crown_base_frac": 0.15, "fork_chance": 0.15,
                        "leaders": (2, 2), "wind_sweep": 0.40, "trunk_lean": 0.35, "seed_var": 2.6},
            "coastal_bluff": {"height_range": (4.0, 8.0), "crown_width_frac": 0.85, "crown_base_frac": 0.10, "dbh_radius_frac": 0.028, "limbs_per_m": 3.2,
                              "fork_chance": 1.0, "fork_height": 0.12, "leaders": (2, 4), "wind_sweep": 0.80,
                              "trunk_lean": 0.75, "limb_elev": (-0.15, 0.20), "limb_droop": 0.08, "limb_hook": 0.10,
                              "seed_var": 3.0, "tuft_flat": True, "limb_thick": 1.4},
        },
        "growth_form_weights": {"sheltered": 0.5, "exposed": 0.3, "coastal_bluff": 0.2},
        "age_classes": {"mature": {},
                        "young": {"crown_width_frac": 0.40, "crown_base_frac": 0.08, "dbh_radius_frac": 0.022,
                                  "limb_thick": 0.9, "fork_chance": 0.10, "lower_sparse": 0.0},
                        "old_growth": {"crown_width_frac": 0.60, "crown_base_frac": 0.35, "dbh_radius_frac": 0.038,
                                       "limb_thick": 1.5, "fork_chance": 0.45, "snag_top_chance": 0.25, "lower_sparse": 0.45}},
    },
    # v2.4: ponderosa pine: tall clear orange trunk, open crown in the upper ~55%, drooping limbs with
    # upturned tufted tips, a few dead stubs on the clear bole; old growth = flat-topped, wider
    "ponderosa_pine": {
        "legacy": True, "family": "pine",
        "height_m": 35.0, "crown_width_frac": 0.48, "crown_base_frac": 0.42, "dbh_radius_frac": 0.024,
        "flare_mult": 1.45, "lobes": (4, 6), "limbs_per_m": 1.15, "limb_elev": (-0.04, 0.32),
        "limb_droop": 0.62, "limb_hook": 0.62, "foliage_k": 1.9, "leaders": (2, 2),   # out level, droop, tips turn up
        "seed_var": 1.9,            # irregular crown
        "bark_rough": 0.88, "leaf_rough": 0.62, "bark_tile_m": (1.4, 1.8), "fork_chance": 0.04,
        "snag_top_chance": 0.0, "buttress_base": 0.50, "limb_thick": 1.35, "lower_sparse": 0.35,
        "snag_frac": (0.06, 0.10),
        "foliage_archetype": "tufted_needle", "twigs_per_limb": 4, "twig_len": 0.36,
        "twig_droop": 0.05, "twig_spread": 0.80, "leaf_tex": "pine_brush", "pine_v268": True,
        "dead_stubs": (4, 7),       # bare broken stubs on the clear trunk below the crown
        "stub_scale": 2.2,          # v2.5: stub length/thickness multiplier (visible at game distance)
        "flat_top": 0.0, "kink_mult": 1.0,
        "age_classes": {"mature": {},
                        "young": {"crown_width_frac": 0.30, "crown_base_frac": 0.15, "dbh_radius_frac": 0.020,
                                  "limbs_per_m": 1.8, "limb_droop": 0.15, "dead_stubs": (0, 2), "lower_sparse": 0.0},
                        "old_growth": {"crown_width_frac": 0.50, "crown_base_frac": 0.55, "dbh_radius_frac": 0.032,
                                       "limb_thick": 1.6, "limb_droop": 0.55, "lower_sparse": 0.40,
                                       "limb_elev": (-0.06, 0.18), "flat_top_exp": 9.0,
                                       "dead_stubs": (6, 10), "flat_top": 1.0, "kink_mult": 1.35,
                                       "snag_top_chance": 0.0}},
    },
    # v2.4: subalpine fir (Abies lasiocarpa): narrow spire, dense level tiers, short limbs to the ground
    "subalpine_fir": {
        "legacy": True, "family": "fir",
        "height_m": 22.0, "crown_width_frac": 0.22, "crown_base_frac": 0.03, "dbh_radius_frac": 0.016,
        "flare_mult": 1.30, "lobes": (3, 4), "limbs_per_m": 3.2, "limb_elev": (-0.22, 0.30),
        "limb_droop": 0.10, "limb_hook": 0.06, "foliage_k": 2.4, "leaders": (2, 2),
        "bark_rough": 0.80, "leaf_rough": 0.66, "bark_tile_m": (1.2, 1.6), "fork_chance": 0.02,
        "snag_top_chance": 0.0, "buttress_base": 0.65, "limb_thick": 0.75, "lower_sparse": 0.0,
        "snag_frac": (0.06, 0.10),
        "foliage_archetype": "flat_needle", "twigs_per_limb": 4, "twig_len": 0.40,
        "twig_droop": 0.04, "twig_spread": 0.95,
        "age_classes": {"mature": {},
                        "young": {"crown_width_frac": 0.20, "crown_base_frac": 0.0, "dbh_radius_frac": 0.013},
                        "old_growth": {"crown_width_frac": 0.17, "crown_base_frac": 0.15, "dbh_radius_frac": 0.020,
                                       "snag_top_chance": 0.2}},
    },
}
AGE_CLASSES = ("young", "mature", "old_growth")
_META_KEYS = ("age_classes", "growth_forms", "growth_form_weights", "legacy", "family", "label")
# ---------------------------------------------------------------------------
# v2.6 two-level picker: family (+ optional species preset)
# ---------------------------------------------------------------------------
V26_NOOPS = {   # v2.6 keys at values that reproduce v2.5.2 geometry exactly
    "stem_count": 1, "stem_splay": 20.0, "stem_arch": 0.0, "limb_crook": 0.0, "leader_droop": 0.0,
    "whorl": 0, "crown_shape": "cone", "crown_peak": 0.35, "scaffold": 0.0, "gap_chance": 0.0,
    "tip_hang": 0.0, "twig_on_built": False, "fork_div": (10.0, 25.0), "fork_kk": 0.16,
    "lead_phi_spread": 2.2, "bark_cols": None, "bark_fib": None, "leaf_cols": None, "lenticels": False, "v26": False,
}
# (param, min, max) for the v2.6 geometry params (null = family/species preset)
V26_RANGES = (("stem_count", 1, 6), ("stem_splay", 0.0, 45.0), ("limb_crook", 0.0, 1.0), ("leader_droop", 0.0, 1.0))

_GENERIC = {k: v for k, v in SPECIES["western_redcedar"].items() if k not in _META_KEYS}
_GENERIC.update(V26_NOOPS)
_GENERIC["twig_on_built"] = True
_GENERIC["v26"] = True   # v2.6 families: branchlets start on the built (piecewise) limb axis


def _fam(**kw):
    d = dict(_GENERIC); d.update(kw); return d


_GREY_BARK = ((0.42, 0.38, 0.34), (0.55, 0.52, 0.48), (0.12, 0.10, 0.09))
FAMILIES = {
    "fir": {"label": "Fir", "default_species": "grand_fir", "defaults": _fam(
        height_m=40.0, crown_width_frac=0.26, crown_base_frac=0.06, dbh_radius_frac=0.018, flare_mult=1.4,
        lobes=(3, 5), limbs_per_m=2.4, whorl=4, limb_elev=(-0.18, 0.18), limb_droop=0.10, limb_hook=0.26,
        foliage_k=2.4, leaders=(2, 2), bark_rough=0.80, leaf_rough=0.66, bark_tile_m=(1.2, 1.6), fork_chance=0.03,
        buttress_base=0.6, limb_thick=0.8, snag_frac=(0.06, 0.10), foliage_archetype="flat_needle",
        twigs_per_limb=4, twig_len=0.38, twig_droop=0.0, twig_spread=0.95, bark_cols=_GREY_BARK, bark_fib=(40, 90),
        age_classes={"mature": {}, "young": {"crown_width_frac": 0.24, "crown_base_frac": 0.02, "dbh_radius_frac": 0.014},
                     "old_growth": {"crown_width_frac": 0.22, "crown_base_frac": 0.35, "dbh_radius_frac": 0.024,
                                    "flat_top": 0.6, "flat_top_exp": 3.5, "lower_sparse": 0.3, "snag_top_chance": 0.2}})},
    "spruce": {"label": "Spruce", "default_species": "engelmann_spruce", "defaults": _fam(
        height_m=40.0, crown_width_frac=0.26, crown_base_frac=0.05, dbh_radius_frac=0.020, flare_mult=1.6,
        lobes=(4, 6), limbs_per_m=2.6, limb_elev=(-0.30, 0.35), limb_droop=0.30, limb_hook=0.22, foliage_k=2.4,
        leaders=(2, 2), bark_rough=0.85, leaf_rough=0.62, bark_tile_m=(1.2, 1.4), fork_chance=0.03, buttress_base=0.5,
        limb_thick=0.85, foliage_archetype="bottlebrush", twigs_per_limb=4, twig_len=0.40, twig_droop=0.35,
        twig_spread=0.80, bark_cols=((0.40, 0.30, 0.24), (0.50, 0.44, 0.38), (0.12, 0.08, 0.06)), bark_fib=(30, 40),
        age_classes={"mature": {}, "young": {"crown_base_frac": 0.0, "crown_width_frac": 0.28},
                     "old_growth": {"crown_base_frac": 0.30, "lower_sparse": 0.3, "dbh_radius_frac": 0.026}})},
    "pine": {"label": "Pine", "default_species": "ponderosa_pine", "defaults": _fam(
        height_m=25.0, crown_width_frac=0.45, crown_base_frac=0.35, dbh_radius_frac=0.022, flare_mult=1.4,
        lobes=(4, 6), limbs_per_m=1.4, limb_elev=(0.0, 0.5), limb_droop=0.3, limb_hook=0.45, foliage_k=1.9,
        leaders=(2, 2), bark_rough=0.88, leaf_rough=0.62, bark_tile_m=(1.4, 1.8), fork_chance=0.05,
        buttress_base=0.5, limb_thick=1.2, lower_sparse=0.3, foliage_archetype="tufted_needle", twigs_per_limb=3,
        twig_len=0.36, twig_droop=0.0, twig_spread=0.8, seed_var=1.6, leaf_tex="pine_brush", pine_v268=True,
        bark_cols=((0.55, 0.32, 0.18), (0.45, 0.36, 0.30), (0.12, 0.07, 0.05)), bark_fib=(14, 30))},
    "hemlock": {"label": "Hemlock", "default_species": "western_hemlock", "defaults": _fam(
        height_m=40.0, crown_width_frac=0.32, crown_base_frac=0.08, dbh_radius_frac=0.020, flare_mult=1.6,
        lobes=(4, 6), limbs_per_m=2.4, limb_elev=(-0.35, 0.25), limb_droop=0.40, limb_hook=0.08, foliage_k=2.6,
        leaders=(2, 2), bark_rough=0.85, leaf_rough=0.66, bark_tile_m=(1.2, 1.6), fork_chance=0.03,
        buttress_base=0.45, limb_thick=0.8, foliage_archetype="flat_needle", twigs_per_limb=4, twig_len=0.45,
        twig_droop=0.60, twig_spread=0.85, leader_droop=0.75, tip_hang=0.35,
        bark_cols=((0.36, 0.25, 0.19), (0.45, 0.38, 0.33), (0.11, 0.07, 0.05)), bark_fib=(22, 60))},
    "cedar": {"label": "Cedar", "default_species": "western_redcedar", "defaults": _fam(twig_on_built=False, v26=False)},
    "larch": {"label": "Larch", "default_species": "alpine_larch", "defaults": _fam(
        height_m=18.0, crown_width_frac=0.34, crown_base_frac=0.10, dbh_radius_frac=0.018, flare_mult=1.3,
        lobes=(3, 5), limbs_per_m=2.0, limb_elev=(-0.05, 0.45), limb_droop=0.15, limb_hook=0.25, foliage_k=1.6,
        leaders=(2, 2), fork_chance=0.05, buttress_base=0.6, limb_thick=0.8, foliage_archetype="tufted_needle",
        twigs_per_limb=3, twig_len=0.40, twig_droop=0.10, twig_spread=0.8, seed_var=2.2, gap_chance=0.35,
        limb_crook=0.25, leaf_cols=((0.20, 0.30, 0.08), (0.48, 0.58, 0.20)),
        # v2.6.7 larch rework: many short branches up the whole stem, needle tufts along the entire branch
        # (not tip clusters), narrow irregular spire, summer green (no yellow)
        larch_v267=True, leaf_tex="larch_tuft",   # v2.6.8: dedicated starburst tuft card
        bark_cols=((0.40, 0.26, 0.20), (0.48, 0.40, 0.34), (0.12, 0.07, 0.05)), bark_fib=(20, 40))},
    "spreading_broadleaf": {"label": "Maple / Oak / Madrone", "default_species": "bigleaf_maple", "defaults": _fam(
        height_m=22.0, crown_width_frac=0.80, crown_base_frac=0.15, dbh_radius_frac=0.030, flare_mult=1.6,
        lobes=(4, 6), limbs_per_m=0.9, limb_elev=(0.25, 0.95), limb_droop=0.15, limb_hook=0.10, foliage_k=2.2,
        leaders=(2, 3), fork_chance=0.85, fork_height=0.28, fork_div=(22.0, 40.0), fork_kk=0.30,
        bark_rough=0.85, leaf_rough=0.60, bark_tile_m=(1.2, 1.4), buttress_base=0.55, limb_thick=1.5,
        foliage_archetype="broadleaf", twigs_per_limb=6, twig_len=0.45, twig_droop=0.20, twig_spread=0.8,
        limb_crook=0.5, scaffold=0.8, crown_shape="ellipse", crown_peak=0.35, seed_var=1.6, lead_phi_spread=1.8,
        leaf_cols=((0.12, 0.24, 0.06), (0.32, 0.50, 0.14)), bark_cols=_GREY_BARK, bark_fib=(30, 30))},
    "clump_broadleaf": {"label": "Alder / Aspen / Vine maple / Birch", "default_species": "red_alder", "defaults": _fam(
        height_m=18.0, crown_width_frac=0.40, crown_base_frac=0.35, dbh_radius_frac=0.020, flare_mult=1.3,
        lobes=(3, 5), limbs_per_m=1.2, limb_elev=(0.35, 0.95), limb_droop=0.10, limb_hook=0.10, foliage_k=2.2,
        leaders=(2, 2), fork_chance=0.0, bark_rough=0.70, leaf_rough=0.58, bark_tile_m=(1.0, 1.0),
        buttress_base=0.6, limb_thick=1.0, foliage_archetype="broadleaf", twigs_per_limb=5, twig_len=0.45,
        twig_droop=0.15, twig_spread=0.8, stem_count=3, stem_splay=12.0, crown_shape="ellipse", crown_peak=0.45,
        lead_phi_spread=1.6, leaf_cols=((0.14, 0.26, 0.07), (0.36, 0.54, 0.16)),
        bark_cols=((0.70, 0.70, 0.66), (0.60, 0.62, 0.58), (0.25, 0.25, 0.23)), bark_fib=(60, 60))},
    "tall_broadleaf": {"label": "Cottonwood", "default_species": "black_cottonwood", "defaults": _fam(
        height_m=35.0, crown_width_frac=0.42, crown_base_frac=0.40, dbh_radius_frac=0.022, flare_mult=1.6,
        lobes=(4, 6), limbs_per_m=0.55, limb_elev=(0.6, 1.1), limb_droop=0.08, limb_hook=0.05, foliage_k=2.2,
        leaders=(2, 2), fork_chance=0.3, fork_height=0.45, fork_div=(12.0, 25.0), bark_rough=0.9, leaf_rough=0.6,
        bark_tile_m=(1.2, 1.2), buttress_base=0.5, limb_thick=1.7, foliage_archetype="broadleaf", twigs_per_limb=7,
        twig_len=0.50, twig_droop=0.25, twig_spread=0.8, limb_crook=0.35, scaffold=0.6, crown_shape="ellipse",
        crown_peak=0.5, lead_phi_spread=1.8, leaf_cols=((0.12, 0.22, 0.07), (0.30, 0.46, 0.15)),
        bark_cols=_GREY_BARK, bark_fib=(12, 60))},
}

# UI group label -> family
UI_LABELS = {"Fir": "fir", "Spruce": "spruce", "Pine": "pine", "Hemlock": "hemlock", "Cedar": "cedar", "Palm": "palm",
             "Larch": "larch", "Maple": "spreading_broadleaf", "Oak": "spreading_broadleaf",
             "Madrone": "spreading_broadleaf", "Alder": "clump_broadleaf", "Aspen": "clump_broadleaf",
             "Vine maple": "clump_broadleaf", "Birch": "clump_broadleaf", "Cottonwood": "tall_broadleaf"}

_LP = {k: v for k, v in SPECIES["shore_pine"].items() if k not in _META_KEYS}   # lodgepole = same species (Pinus contorta)
_LP.update({"family": "pine", "label": "Pine", "height_m": 25.0, "crown_width_frac": 0.20, "crown_base_frac": 0.62,
            "dbh_radius_frac": 0.013, "flare_mult": 1.25, "limbs_per_m": 3.4, "card_size": 1.35, "twigs_per_limb": 4, "limb_elev": (0.62, 0.78),
            "limb_droop": 0.04, "limb_hook": 0.12, "juv_taper": 1.0, "crown_shape": "cone", "leaders": (1, 1), "fork_chance": 0.02, "seed_var": 1.0,   # v2.6.9: these keys were inside the v2.6.8 comment (forked lodgepole); ~35-45 deg upswept limbs
            "wind_sweep": 0.0, "trunk_lean": 0.0, "kink_mult": 0.25, "lower_sparse": 0.0, "limb_thick": 0.8,
            "dead_stubs": (3, 6), "stub_scale": 1.0,
            "age_classes": {"mature": {}, "young": {"crown_base_frac": 0.30, "crown_width_frac": 0.26},
                            "old_growth": {"crown_base_frac": 0.70, "dbh_radius_frac": 0.016}}})

SITKA_MATURE_WIDTH = 0.36   # v2.6.8 (Darcy 02:17): mature Sitka W/H back to the approved 0.36 (0.23 = narrow trial); old scales with it
SPECIES.update({
    "grand_fir": {"family": "fir", "label": "Fir", "height_m": 45.0, "crown_width_frac": 0.27},
    "douglas_fir": {"family": "fir", "label": "Fir", "height_m": 50.0, "crown_width_frac": 0.24,   # v2.6.8c (Darcy abs widths): mature ~12 m, old ~14 m
                    "crown_base_frac": 0.22, "whorl": 0, "limbs_per_m": 2.0, "limb_elev": (-0.30, 0.30),
                    "limb_droop": 0.35, "limb_hook": 0.25, "dbh_radius_frac": 0.022, "flare_mult": 1.7, "seed_var": 1.4,
                    "bark_cols": ((0.34, 0.22, 0.15), (0.42, 0.33, 0.27), (0.09, 0.05, 0.04)), "bark_fib": (10, 40),
                    "age_classes": {"mature": {}, "young": {"crown_base_frac": 0.05, "crown_width_frac": 0.32},
                                    "old_growth": {"crown_base_frac": 0.62, "crown_width_frac": 0.25,
                                                   "lower_sparse": 0.5, "gap_chance": 0.3, "seed_var": 2.2,
                                                   "flat_top": 0.35, "dbh_radius_frac": 0.030, "snag_top_chance": 0.15}}},
    "engelmann_spruce": {"family": "spruce", "label": "Spruce", "height_m": 35.0, "crown_width_frac": 0.20,
                         "crown_base_frac": 0.03},
    "sitka_spruce": {"family": "spruce", "label": "Spruce", "height_m": 55.0, "crown_width_frac": SITKA_MATURE_WIDTH,
                     "crown_base_frac": 0.15, "limb_droop": 0.55, "limb_hook": 0.30, "twig_droop": 0.70,
                     "dbh_radius_frac": 0.028, "flare_mult": 2.0, "tip_hang": 0.2},
    "lodgepole_pine": _LP,
    "western_hemlock": {"family": "hemlock", "label": "Hemlock"},
    "alpine_larch": {"family": "larch", "label": "Larch", "crown_width_frac": 0.15, "limb_elev": (-0.05, 0.20), "seed_var": 1.6, "gap_chance": 0.40,
                     "limb_crook": 0.30, "kink_mult": 0.6, "leader_droop": 0.05, "trunk_lean": 0.0, "wind_sweep": 0.0, "sway_mult": 0.35},   # v2.6.7b: tall narrow ragged spire, crooked top
    # v2.6.7: added to match the 20-species presets list
    "pacific_silver_fir": {"family": "fir", "label": "Fir", "height_m": 45.0, "crown_width_frac": 0.24,
                           "crown_base_frac": 0.08, "limbs_per_m": 2.6, "dbh_radius_frac": 0.017},
    "western_larch": {"family": "larch", "label": "Larch", "height_m": 40.0,   # v2.8.7 (Darcy): mature 30-45 m
                      "crown_width_frac": 0.15,
                      "crown_base_frac": 0.40, "limbs_per_m": 1.6, "dbh_radius_frac": 0.020, "gap_chance": 0.25,
                      "age_classes": {"mature": {}, "young": {"crown_base_frac": 0.10, "crown_width_frac": 0.30},
                                      "old_growth": {"crown_base_frac": 0.60, "crown_width_frac": 0.13, "lower_sparse": 0.4, "kink_mult": 2.0, "leader_droop": 0.25, "dbh_radius_frac": 0.028}}},
    "bigleaf_maple": {"family": "spreading_broadleaf", "label": "Maple", "height_m": 25.0, "crown_width_frac": 0.85,
                      "fork_chance": 0.8, "fork_height": 0.30, "limb_crook": 0.4,
                      # v2.6.5: broad rounded dome, big ascending limbs that spread from the leaders
                      "limb_elev": (0.35, 0.75), "crown_peak": 0.50, "fork_div": (30.0, 48.0),
                      "crown_fill": 0.95, "limb_out": 0.4},
    "garry_oak": {"family": "spreading_broadleaf", "label": "Oak", "height_m": 18.0,
                  "fork_height": 0.30,
                  "scaffold": 1.0, "limb_thick": 1.8,
                  # v2.6.5: broad rounded/irregular crown, crooked near-horizontal spreading limbs
                  "crown_width_frac": 1.35, "limb_crook": 1.0,
                  # v2.6.6b: wider classic oak spread, scaled by age class
                  "age_classes": {"young": {"crown_width_frac": 0.80}, "mature": {"crown_width_frac": 0.90}, "old_growth": {"crown_width_frac": 1.15}}, "fork_div": (38.0, 58.0),
                  "crown_fill": 1.0, "crown_peak": 0.45, "limb_out": 0.3, "seed_var": 2.0,
                  # v2.6.6: single dominant bole to ~38% H, wide-angle heavy scaffold limbs, dense dome foliage on
                  # twigs held off the thick wood
                  "fork_chance": 0.0, "crown_base_frac": 0.27, "limb_elev": (0.05, 0.85), "limbs_per_m": 0.8,
                  "crown_fill_exp": 2.2, "twigs_per_limb": 5, "twig_len": 0.20, "twig_spread": 1.0, "twig_s0": 0.35,
                  "twig_droop": 0.25, "card_cluster": 2, "card_s_lo": 0.55, "foliage_k": 4.5,
                  "twig_from_surface": True, "twig_rb_max": 0.06, "no_spire": True, "twig_up": (1.4, 0.9, 2), "card_quad": True, "card_pin": 0.40, "card_size": 1.6, "foliage_vbias": 0.6,
                  # v2.6.7: ~half the branches (fewer low limbs), fanned/spread cards, trimmed bare twig tips
                  "lower_sparse": 0.5, "card_frac": 1.0, "card_fan": (1.2, 0.6, 0.9), "card_clear": True, "twig_trim": 0.85, "limb_trim": 0.70,
                  "twig_r": (0.8, 0.035, 0.010), "limb_cards": 0.35, "lod1_twigs": True,
                  "bark_cols": ((0.34, 0.32, 0.29), (0.45, 0.43, 0.40), (0.08, 0.07, 0.06)), "bark_fib": (25, 25)},
    "pacific_madrone": {"family": "spreading_broadleaf", "label": "Madrone", "height_m": 16.0, "crown_width_frac": 0.70,
                        "crown_base_frac": 0.20, "fork_chance": 0.7, "fork_height": 0.22, "limb_crook": 0.7,
                        "kink_mult": 1.5, "bark_rough": 0.55,
                        # v2.6.5: leaning sinuous trunk, irregular open crown
                        "crown_width_frac": 0.80, "trunk_lean": 0.60, "trunk_sinuous": 1.0, "gap_chance": 0.25,
                        "seed_var": 2.4, "crown_fill": 0.35, "limb_elev": (0.15, 0.85),
                        "bark_cols": ((0.62, 0.28, 0.14), (0.72, 0.45, 0.25), (0.30, 0.12, 0.06)), "bark_fib": (80, 80),
                        "leaf_cols": ((0.10, 0.22, 0.06), (0.26, 0.42, 0.12))},
    "red_alder": {"family": "clump_broadleaf", "label": "Alder", "height_m": 22.0, "crown_width_frac": 0.38,
                  "crown_base_frac": 0.28, "stem_count": 2, "stem_splay": 8.0},
    "trembling_aspen": {"family": "clump_broadleaf", "label": "Aspen", "height_m": 18.0, "crown_width_frac": 0.30,
                        "crown_base_frac": 0.42, "stem_count": 1, "crown_peak": 0.5, "lenticels": True,
                        "bark_cols": ((0.80, 0.82, 0.74), (0.72, 0.76, 0.66), (0.20, 0.20, 0.18)), "bark_fib": (80, 20),
                        "leaf_cols": ((0.16, 0.28, 0.08), (0.42, 0.58, 0.18))},
    "vine_maple": {"family": "clump_broadleaf", "label": "Vine maple", "height_m": 6.0, "crown_width_frac": 1.15,
                   "crown_base_frac": 0.15, "dbh_radius_frac": 0.025, "stem_count": 5, "stem_splay": 20.0,
                   "stem_arch": 0.35, "stem_gap_min_m": 0.045, "limb_crook": 0.3, "limbs_per_m": 2.5, "limb_elev": (0.2, 0.8),
                   "crown_peak": 0.55, "bark_cols": ((0.34, 0.38, 0.22), (0.40, 0.42, 0.30), (0.12, 0.13, 0.08)),
                   "leaf_cols": ((0.20, 0.34, 0.08), (0.46, 0.64, 0.20))},
    "paper_birch": {"family": "clump_broadleaf", "label": "Birch", "height_m": 20.0, "crown_width_frac": 0.42,
                    "crown_base_frac": 0.25, "stem_count": 3, "stem_splay": 10.0, "crown_peak": 0.45,
                    "lenticels": True,
                    # v2.6.5: fine, even, slightly drooping foliage (no tip clumps)
                    "limbs_per_m": 2.6, "twigs_per_limb": 4, "twig_droop": 0.70, "card_cluster": 1, "card_s_lo": 0.15, "card_droop": 0.30,
                    "card_quad": True, "crown_fill": 0.5,
                    "bark_cols": ((0.88, 0.86, 0.80), (0.80, 0.78, 0.72), (0.15, 0.13, 0.12)), "bark_fib": (80, 20)},
    "black_cottonwood": {"family": "tall_broadleaf", "label": "Cottonwood", "height_m": 38.0,
                         # v2.6.5: tall straight bole, narrow-ish but substantial upper crown
                         "crown_width_frac": 0.55, "crown_base_frac": 0.38, "limbs_per_m": 0.80,
                         "limb_elev": (0.50, 1.0), "crown_peak": 0.60, "foliage_k": 3.0, "crown_fill": 0.80,
                         "kink_mult": 0.4},
    # v2.8.7 (Darcy 2026-11-09): Pacific dogwood, understory 6-15 m; slim trunk with NO big old-growth flare
    # (Kara/Modder notes: often multi-stem, open layered crown, thin grey-brown bark)
    "pacific_dogwood": {"family": "clump_broadleaf", "label": "Dogwood", "height_m": 10.0, "crown_width_frac": 0.70,
                        "crown_base_frac": 0.26, "dbh_radius_frac": 0.016, "flare_mult": 1.15, "stem_count": 1,
                        "stem_splay": 10.0, "limb_crook": 0.35, "limbs_per_m": 1.6, "limb_elev": (-0.05, 0.35),   # layered, near-level limbs
                        "crown_peak": 0.45, "crown_fill": 0.50, "gap_chance": 0.30, "seed_var": 2.0, "limb_out": 0.35,
                        "bark_cols": ((0.36, 0.32, 0.28), (0.46, 0.42, 0.37), (0.12, 0.10, 0.09)), "bark_fib": (30, 30),
                        "leaf_cols": ((0.14, 0.28, 0.08), (0.36, 0.52, 0.16))},
})
# v2.6.7: per-age tables (young = mature base + JUVENILE layer; old_growth values are starting points, not cited)
_OG = {
    "western_hemlock": {"crown_base_frac": 0.35, "crown_width_frac": 0.30, "dbh_radius_frac": 0.028, "lower_sparse": 0.3},
    "alpine_larch": {"crown_base_frac": 0.22, "crown_width_frac": 0.40, "dbh_radius_frac": 0.030, "gap_chance": 0.50, "seed_var": 3.2,
                     "lower_sparse": 0.35, "kink_mult": 2.0, "trunk_lean": 0.15, "leader_droop": 0.25, "sway_mult": 1.0,
                     "limb_crook": 0.5, "limb_elev": (0.0, 0.45)},   # v2.6.8c (Darcy): old alpine larch broad (6-12 m), irregular, open   # v2.6.8b: crooked top, less trunk wander
    # v2.8.10 (Darcy, Nov 21: old-growth crown "tapers to a point like a conifer"): always split low into 3-4 wide-spreading
    # leaders (no single central leader), broad round top (limbs stay long high up), a few big low limbs held out flat
    "bigleaf_maple": {"crown_base_frac": 0.18, "crown_width_frac": 1.00, "dbh_radius_frac": 0.040, "limb_thick": 1.8,
                      "fork_chance": 1.0, "leaders": (3, 3), "fork_div": (30.0, 44.0), "fork_kk": 0.36,
                      "crown_peak": 0.62, "crown_fill": 1.0, "crown_fill_exp": 4.0, "limb_elev": (0.08, 0.70),
                      "scaffold": 1.3, "limb_out": 0.15, "lead_phi_spread": 2.6},
    "vine_maple": {"crown_width_frac": 1.30, "dbh_radius_frac": 0.030},
    "red_alder": {"crown_base_frac": 0.35, "crown_width_frac": 0.60, "dbh_radius_frac": 0.028, "seed_var": 2.6,
                  "gap_chance": 0.30, "crown_peak": 0.60, "flat_top": 0.25, "limb_crook": 0.6},
    "black_cottonwood": {"crown_base_frac": 0.45, "crown_width_frac": 0.62, "dbh_radius_frac": 0.030},
    "pacific_dogwood": {"crown_base_frac": 0.28, "crown_width_frac": 0.75, "dbh_radius_frac": 0.019},   # v2.8.7: modest old trunk (not exaggerated)
    "trembling_aspen": {"crown_base_frac": 0.48, "crown_width_frac": 0.34, "dbh_radius_frac": 0.024},
    "paper_birch": {"crown_base_frac": 0.30, "crown_width_frac": 0.62, "dbh_radius_frac": 0.028, "seed_var": 2.4,
                    "gap_chance": 0.30, "limb_crook": 0.6, "crown_peak": 0.55},
    "pacific_madrone": {"crown_base_frac": 0.22, "crown_width_frac": 0.95, "dbh_radius_frac": 0.040},
}
for _k, _v in _OG.items():
    SPECIES[_k]["age_classes"] = {"young": {}, "mature": {}, "old_growth": _v}
SPECIES["bigleaf_maple"]["age_classes"]["mature"] = {"fork_chance": 0.95, "crown_peak": 0.56, "crown_fill_exp": 3.2,   # v2.8.10: milder
                                                     "limb_elev": (0.22, 0.75), "fork_div": (34.0, 52.0)}                 # broad round top
SPECIES["engelmann_spruce"]["age_classes"] = {"mature": {}, "young": {},   # v2.6.7: old-growth crown base 0.30 -> 0.20
                                              "old_growth": {"crown_base_frac": 0.20, "crown_width_frac": 0.19, "lower_sparse": 0.3, "dbh_radius_frac": 0.026}}
SPECIES["sitka_spruce"]["age_classes"] = {"mature": {}, "young": {}, "old_growth": {"crown_base_frac": 0.30, "crown_width_frac": round(0.21 / 0.23 * SITKA_MATURE_WIDTH, 3),
                                          "lower_sparse": 0.3, "dbh_radius_frac": 0.034}}   # v2.6.8
for _k in ("bigleaf_maple", "black_cottonwood", "ponderosa_pine", "pacific_madrone"):   # v2.6.7b: LOD1 = more, smaller cards on the twigs
    SPECIES[_k]["lod1_twigs"] = True
SPECIES["black_cottonwood"]["spire_s0"] = 0.3
SPECIES["western_hemlock"].update(   # v2.6.9 (Darcy hemlock refs): wider broad-based cone, drooping limbs + hanging
    crown_width_frac=0.37, limb_elev=(-0.22, 0.02), limb_droop=0.58, limb_hook=0.0, twig_droop=0.90, twig_spread=0.80,
    leader_droop=0.95, tip_hang=0.55, foliage_k=2.8, card_size=1.15, card_droop=0.45, card_cluster=1,
    twig_s0=0.60, card_s_lo=0.60, ground_clear=0.50, inner_fill=0.33)   # same 8000/2000 budget: outer-40% sprays only, fewer larger drooping cards
HEMLOCK_OLD_WIDTH = 0.37   # v2.6.9: old-growth hemlock crown_width_frac held (Darcy deciding fir-vs-hemlock width order); change here only
SPECIES["western_hemlock"]["age_classes"]["old_growth"]["crown_width_frac"] = HEMLOCK_OLD_WIDTH
SPECIES["western_hemlock"]["old_width_ratio"] = 0.0   # constant above is authoritative (no 1.15x-mature old-growth rule)
SPECIES["garry_oak"].update(   # v2.6.9 (Darcy FAIL: 'bon bons' + ladder): low split into 3-5 crooked rising scaffold limbs,
    fork_chance=1.0, leaders=(2, 3), fork_height=0.35, fork_div=(24.0, 40.0), stem_arch=0.30, limb_crook=1.0,   # Darcy refs: V fork at 30-40% H
    crown_base_frac=0.20, twig_spread=1.2, kink_mult=1.6,
    limb_t_jit=0.45, limbs_per_m=1.0,   # irregular (non-rung) limb spacing
    card_cluster=1, twigs_per_limb=10, twig_len=0.38, twig_s0=0.20, card_s_lo=0.25, card_size=1.30, card_pin=0.15,
    card_fan=(1.5, 0.8, 1.1), crown_fill_exp=1.6, lower_sparse=0.20, foliage_vbias=0.85,
    thin_cards=(0.04, 10.0), thin_hw=1.5, thin_area=1.15, twig_share=0.16, leaf_share=1.08)   # v2.7.5 (Darcy 19:43): fuller crown, densest at the top; fewer twig tubes, more leaf cards   # v2.7.4 Pass A: cards on all wood thinner than 4 cm, 10 per metre, trimmed to the LOD0 budget   # flatter up-facing sprays: even top-down tone   # one continuous dome, cards along 2nd/3rd twigs
SPECIES["alpine_larch"]["limbs_per_m"] = round(SPECIES["alpine_larch"].get("limbs_per_m", 2.0) * 1.40, 3)   # v2.6.9 (Darcy slider 0.71 -> x1.34): no bare pole
SPECIES["alpine_larch"].update(trunk_scale=0.5, card_size=0.70, card_cluster=3)   # v2.6.9: half DBH+flare; many small spur-shoot tufts
for _k in ("alpine_larch", "western_larch"):   # v2.8.2 (Darcy): no stacked flat plates - cards tilted 25-60 deg (+/-, so tufts cross), random roll, drooping tips
    SPECIES[_k].update(card_tilt=(25.0, 60.0, 0.0, 0.0), card_droop=0.30)
SPECIES["black_cottonwood"]["default_leaf_fullness"] = 1.0   # v2.6.9 (Darcy): app should mirror this default
SPECIES["shore_pine"]["limb_reject"] = True   # v2.6.9 (Darcy): no limbs through limbs/leaning stems; rooted bases + collar
SPECIES["red_alder"].update(ms_below=0.28, ms_splay=6.0, ms_n=(2, 2), flare_mult=1.75, card_hand=True)   # v2.7.6 (Darcy tweak pass): ~28% split 0.3-0.5 m below ground, <15 deg apart; visible flare; one card handedness
SPECIES["pacific_dogwood"].update(ms_below=0.45, ms_splay=10.0, ms_n=(2, 3), card_hand=True)   # v2.8.7: often multi-stem from the base
SPECIES["paper_birch"].update(ms_below=0.40, ms_splay=6.0, ms_n=(2, 3), flare_mult=1.75, card_hand=True)   # v2.7.6: ~40% below-ground split
SPECIES["pacific_madrone"].update(card_tilt=(20.0, 60.0, 0.15, 0.40))
SPECIES["trembling_aspen"].update(fork_default=0.30, fork_default_h=0.70)   # v2.7.9 (Darcy 2026-11-01): default fork chance 0.30 (mature/old); fork height = app default 0.70
SPECIES["pacific_madrone"].update(card_tilt_up=True)   # v2.7.7: madrone only - tilt kept only while the card still faces up   # v2.7.6: cards tilted 20-60 deg, random roll, some flat on top
SPECIES["black_cottonwood"].update(card_tilt=(20.0, 60.0, 0.15, 0.40), card_backflip=(0.75, 0.45, 0.08))   # v2.7.6: + pale backs at the crown edge
SPECIES["bigleaf_maple"].update(lead_ptf=True, tip_grow=1.15, card_tilt=(10.0, 35.0, 0.0, 0.0), twig_trim=0.85)
SPECIES["bigleaf_maple"]["twig_leaf_m"] = 0.48   # cap on the drawn leaf (m). v2.8.11 (Darcy option A + Tester, Nov 21 8 PM): mature 0.48,
SPECIES["bigleaf_maple"]["age_classes"]["young"]["twig_leaf_m"] = 0.42          # young 0.42, old growth 0.55 (real max ~0.6 m; v2.8.10 had
SPECIES["bigleaf_maple"]["age_classes"]["old_growth"]["twig_leaf_m"] = 0.55     # 0.50 / 0.45 / 0.75)
SPECIES["bigleaf_maple"]["inner_sprays"] = 0.30   # v2.8.11: ~30% of big-leaf sprays on the inner half of their parent limb (not only tips)
SPECIES["bigleaf_maple"]["card_tilt_dist"] = (30.0, 70.0, 0.25, 78.0, 90.0)   # v2.8.11: re-angle targets: tilt 30-70 deg from flat, 25% upright
                                                                              # (78-90 deg) in crossed pairs per cluster (was 15-30 deg: flat shelves from the side)
SPECIES["bigleaf_maple"]["twig_size_afrac"] = 0.30   # v2.8.10 (Darcy, 0.1.71 review "maple leaves should be big"): big-leaf atlas cards
                                                     # sized as if 30% opaque (0.1.71 atlas 24%) -> about as long as 0.1.71's, fuller
SPECIES["bigleaf_maple"]["twig_spray_geo"] = True   # v2.8.9 trial (Darcy option B, Nov 21): twig-spray atlas -> more, smaller quad cards, random yaw   # v2.7.6: no leader UV twist, no edge sheets, no bare twig tips
# v2.8.12 (Timberline 0.1.74, Darcy Nov 21 8:25 PM "finish up the rest"): the v2.8.11 twig-spray treatment on every PNW
# broadleaf. twig_leaf_m = drawn leaf length cap (m), ~1.5-2x the real leaf so it still reads at TF3 distances (bigleaf maple
# 0.48 vs real 0.15-0.30); young x0.88, old growth x1.12. bark_lum_max = cap on the mean sRGB value of a file bark albedo
# (0-1): the pale maple trunk (bark1 + shade brightness +0.2 -> mean 0.65, near white in game) is scaled down to it.
_ROLL = {   # species: (twig_leaf_m mature, bark_lum_max)   real leaf length in the comment
    "vine_maple": (0.20, 0.45),        # 6-12 cm palmate
    "red_alder": (0.22, 0.68),         # 7-15 cm ovate (pale lichen-grey bark is real)
    "black_cottonwood": (0.24, 0.55),  # 8-15 cm ovate-lanceolate
    "trembling_aspen": (0.14, None),   # 3-7 cm round (white bark)
    "paper_birch": (0.17, None),       # 5-10 cm ovate (white bark)
    "garry_oak": (0.22, 0.50),         # 7-15 cm rounded-lobed
    "pacific_madrone": (0.24, 0.58),   # 7-15 cm elliptic, leathery
    "pacific_dogwood": (0.20, 0.45),   # 8-13 cm elliptic, opposite
}
for _k, (_lm, _bl) in _ROLL.items():
    _s = SPECIES[_k]
    _s.update(twig_spray_geo=True, twig_leaf_m=_lm, inner_sprays=0.30, card_tilt_dist=(30.0, 70.0, 0.25, 78.0, 90.0))
    if _bl:
        _s["bark_lum_max"] = _bl
    _ac = _s.setdefault("age_classes", {"young": {}, "mature": {}, "old_growth": {}})
    for _a, _f in (("young", 0.88), ("old_growth", 1.12)):
        _ac.setdefault(_a, {})["twig_leaf_m"] = round(_lm * _f, 3)
    _ac.setdefault("mature", {})
SPECIES["bigleaf_maple"]["bark_lum_max"] = 0.45
# v2.8.13 (Darcy Nov 21 11 PM): fuller crowns - more inner sprays everywhere, more upright crossed cards on the thin-looking species,
# garry oak: wood <= 36% of LOD0, denser smaller old-growth dome with the limbs hidden inside
if os.environ.get("WOOD_V2813", "1") != "0":
    for _k in list(_ROLL) + ["bigleaf_maple"]:
        SPECIES[_k]["inner_sprays"] = 0.45
        SPECIES[_k]["card_tilt_dist"] = (30.0, 70.0, 0.30, 78.0, 90.0)
    for _k in ("paper_birch", "pacific_madrone", "trembling_aspen", "garry_oak"):
        SPECIES[_k]["card_tilt_dist"] = (30.0, 70.0, 0.40, 78.0, 90.0)
    SPECIES["garry_oak"].update(wood_cap_frac=0.36, crown_width_scale={"old_growth": 0.80}, inner_sprays=0.55, limb_trim=0.62,
                                thin_cards=(0.07, 10.0), limb_end_twig=0.75)
    SPECIES["garry_oak"]["crown_width_scale"] = {"old_growth": 0.75}
    if os.environ.get("WOOD_V2814", "1") != "0":   # v2.8.14 (Darcy option B): old-growth oak crown gets back ~half the width it lost (0.75 -> 0.875; ~33/32/37 m)
        SPECIES["garry_oak"]["crown_width_scale"] = {"old_growth": 0.875}
    SPECIES["bigleaf_maple"]["leaf_area_boost"] = 1.0   # maple cards already sit at the leaf cap (young maple: wider than its crown)
    SPECIES["garry_oak"]["age_classes"].setdefault("old_growth", {})["limbs_per_m"] = 1.4   # more, shorter limbs -> rounded dome, not a star   # cards on wood under 7 cm (was 4 cm: only the limb ends carried leaves)
SPECIES["garry_oak"].update(leaf_hsv=(0.0, 1.0, 0.51))   # v2.7.6: leaf shade baked in (app brightness -0.38/darken 0.175 -> 0)
SPECIES["western_hemlock"]["leaf_hsv"] = (26.0, 0.63, 0.88)   # v2.7.6: green, less saturated (mean ~122 deg, s ~0.42), slightly darker; not teal
SPECIES["engelmann_spruce"]["leaf_hsv"] = (50.0, 0.50, 1.10)   # v2.8.1 (Darcy/Kara approved): dusty blue-green, a bit lighter and cooler than hemlock
SPECIES["western_redcedar"].update(fork_height_user=0.50, fork_lead_k_user=0.85)   # v2.7.7: only when the user sets fork chance (defaults = v2.7.5); no low thin twin leaders
SPECIES["red_alder"]["twig_reject"] = True   # v2.6.10 (Darcy): alder unfrozen; capsule reject + collar (via _BLFIX) and branchlets kept out of other stems/limbs
SPECIES["subalpine_fir"].update(   # v2.6.9 (Darcy fail: bare pole, flat sparse whorls): dense narrow dark spire
    crown_width_frac=0.20, limbs_per_m=4.5, twigs_per_limb=4, foliage_k=4.0, card_size=0.90, card_cluster=2, foliage_archetype="bottlebrush", card_droop=0.30,
    limb_droop=0.28, limb_hook=0.12, twig_droop=0.25, twig_spread=1.1, whorl=0, lod1_twigs=False, lod1_size=1.5,
    min_limb=0.20, min_twig=0.15, old_width_ratio=1.02,
    leaf_cols=((0.05, 0.13, 0.12), (0.14, 0.27, 0.25)), bark_cols=((0.30, 0.30, 0.29), (0.40, 0.39, 0.37), (0.10, 0.10, 0.10)))
SPECIES["subalpine_fir"]["age_classes"]["old_growth"]["crown_width_frac"] = 0.185
SPECIES["engelmann_spruce"].update(trunk_scale=0.5, crown_width_frac=0.171, old_width_ratio=1.05)   # v2.6.9 (Darcy): trunk 2x too thick; mature ~6.0 m, old ~6.3 m
SPECIES["engelmann_spruce"]["age_classes"]["old_growth"]["crown_width_frac"] = 0.16
for _k in ("alpine_larch", "red_alder", "trembling_aspen"):   # v2.6.9: LOD1 crown >= 0.85 of LOD0 width
    SPECIES[_k]["lod1_size"] = 1.8
SPECIES["sitka_spruce"].update(lod1_twigs=True, lod1_size=1.05)   # v2.6.9: Sitka LOD1 clumps on the twig paths, smaller (no blob)
SPECIES["douglas_fir"]["age_classes"]["mature"] = {"foliage_k": 4.6, "card_size": 1.9}   # v2.6.9: mature LOD0 was faint
_LPX = dict(foliage_k=_LP.get("foliage_k", 2.2) * 1.45, card_size=1.3, twigs_per_limb=7, limbs_per_m=4.2, limb_elev=(0.70, 1.0))   # v2.6.9 fuller upswept top crown (mature/old only)
_LP["age_classes"]["mature"] = dict(_LPX, crown_base_frac=0.56); _LP["age_classes"]["old_growth"] = dict(_LPX, **_LP["age_classes"]["old_growth"])
SPECIES["western_redcedar"]["age_classes"]["mature"].update(   # v2.6.9 (Darcy): bare lower trunk, full dense drooping-spray cone above
    crown_base_frac=0.24, limbs_per_m=2.8, twigs_per_limb=6, foliage_k=3.4, card_size=0.80, twig_droop=0.65)
SPECIES["pacific_silver_fir"].setdefault("age_classes", {}).setdefault("mature", {}).update(limbs_per_m=3.2, foliage_k=3.0)   # v2.6.9: new trunk_visibility check failed mature (0.15 > 0.135)
SPECIES["western_redcedar"]["label"] = "Cedar"; SPECIES["shore_pine"]["label"] = "Pine"
SPECIES["ponderosa_pine"]["label"] = "Pine"; SPECIES["subalpine_fir"]["label"] = "Fir"
for _k, _v in SPECIES.items():   # resolve-time check: every family key in the generic table
    assert _v["family"] in FAMILIES, _k


def resolve_family_species(p):
    """v2.6: family + optional species. Accepts family keys or UI labels ('Vine maple'). Species alone -> its
    family; family alone -> family defaults (species stays null); neither -> western_redcedar (v2.5 default)."""
    fam, spc = p.get("family"), p.get("species")
    if isinstance(fam, str):
        fam = UI_LABELS.get(fam, UI_LABELS.get(fam.strip().capitalize(), fam.strip().lower().replace(" ", "_")))
    if spc:
        spc = str(spc).strip().lower().replace(" ", "_").replace("-", "_")
        if spc not in SPECIES:
            raise ValueError(f"unknown species {spc!r}; supported: {list(SPECIES)}")
        if fam and SPECIES[spc]["family"] != fam:   # species wins; reported in checks.warnings
            p["_family_conflict"] = (f"family {fam!r} conflicts with species {spc!r} (family "
                                     f"{SPECIES[spc]['family']!r}); species wins")
        fam = SPECIES[spc]["family"]
    elif not fam:
        spc, fam = "western_redcedar", "cedar"
    if fam not in FAMILIES:
        raise ValueError(f"unknown family {fam!r}; supported: {list(FAMILIES)} (UI labels {list(UI_LABELS)})")
    p["family"], p["species"] = fam, spc or None
    p["ui_label"] = SPECIES[spc]["label"] if spc else FAMILIES[fam]["label"]

# v2.4 foliage archetypes: card placement / orientation / droop / clustering (see place_cards)
FOLIAGE_ARCHETYPES = {
    "scale_spray":   "cedar: flat drooping fans spread along the limb and branchlets (v2.3 layout)",
    "flat_needle":   "fir/hemlock: cards lie level along the twig in a flat two-ranked plane (comb), level tiers",
    "bottlebrush":   "spruce: cards radiate all round the twig axis",
    "tufted_needle": "pine/larch: crossed radial card clusters at the twig tips, bare inner branch",
    "broadleaf":     "maple/aspen/cottonwood/oak: leaf clusters at the twig tips, mostly face-up",
}

# v2.3 trunk kink: max bend angle (deg) per species at trunk_kink=1; unknown species -> KINK_CAP_DEFAULT
KINK_CAP_DEG = {
    "western_redcedar": 4.0, "western_hemlock": 4.0, "hemlock": 4.0, "grand_fir": 4.0,
    "pacific_silver_fir": 4.0, "subalpine_fir": 4.0, "fir": 4.0,
    "sitka_spruce": 6.0, "engelmann_spruce": 6.0, "spruce": 6.0, "douglas_fir": 6.0,
    "ponderosa_pine": 8.0, "ponderosa": 8.0,
    "trembling_aspen": 10.0, "aspen": 10.0, "black_cottonwood": 10.0, "cottonwood": 10.0,
    "shore_pine": 18.0, "lodgepole_pine": 18.0, "bigleaf_maple": 18.0, "maple": 18.0,
    "garry_oak": 18.0, "oak": 18.0,
    # v2.6 families / species
    "cedar": 4.0, "pine": 8.0, "larch": 10.0, "alpine_larch": 10.0, "spreading_broadleaf": 18.0,
    "clump_broadleaf": 10.0, "tall_broadleaf": 10.0, "pacific_madrone": 18.0, "red_alder": 8.0,
    "vine_maple": 18.0, "paper_birch": 8.0,
}
KINK_CAP_DEFAULT = 6.0


def trunk_kinks(p, H):
    """Seeded 0-3 gentle bends between 15% and 90% of H. Own RNG stream (no effect on other draws)."""
    amt = float(p.get("trunk_kink", 0.0))
    if amt <= 0:
        return []
    krng = np.random.default_rng(int(p["seed"]) * 104729 + 4242)
    cap = KINK_CAP_DEG.get(p.get("species") or p.get("family"), KINK_CAP_DEFAULT) * float(p.get("_sp", {}).get("kink_mult", 1.0))
    n = int(krng.integers(0, 4))
    zb = np.sort(krng.uniform(0.15, 0.90, n)) * H
    out = []
    for z in zb:
        ang = math.radians(cap * amt * krng.uniform(0.6, 1.0))
        az = krng.uniform(0, 2 * math.pi)
        w = max(0.6, 0.04 * H) * krng.uniform(0.8, 1.2)   # spread length (gradual, not a corner)
        w = min(w, 0.90 * H - z) if 0.90 * H - z > 0.3 else 0.3
        out.append({"z": float(z), "ang": float(ang), "az": float(az), "w": float(w)})
    return out


def kink_offset(kinks, z):
    """Horizontal (x, y) offset of the trunk centreline at height z; slope ramps by smoothstep over w."""
    ox = oy = 0.0
    for k in kinks:
        u = (z - k["z"]) / k["w"]
        if u <= 0:
            continue
        d = k["w"] * (u ** 3 - 0.5 * u ** 4) if u < 1 else k["w"] * 0.5 + (z - k["z"] - k["w"])
        t = math.tan(k["ang"]) * d
        ox += t * math.cos(k["az"]); oy += t * math.sin(k["az"])
    return ox, oy


GROWTH_FORMS = ("auto", "none", "sheltered", "exposed", "coastal_bluff")   # v2.6.7b: none = preset/age tables only


def resolve_growth_form(p):
    """v2.4: species with growth_forms pick one; 'auto' draws from an own seeded stream."""
    base = SPECIES.get(p.get("species") or "", {})
    gf = str(p.get("growth_form") or "auto").lower()
    if "growth_forms" not in base:
        return None
    if gf == "none":
        return None
    if gf == "auto":
        w = base["growth_form_weights"]; ks = list(w)
        u = np.random.default_rng(int(p["seed"]) * 577 + 3).random() * sum(w.values())
        acc = 0.0
        for k in ks:
            acc += w[k]
            if u < acc:
                return k
        return ks[-1]
    if gf not in base["growth_forms"]:
        raise ValueError(f"growth_form must be one of {GROWTH_FORMS}")
    return gf


_META = ("age_classes", "growth_forms", "growth_form_weights", "legacy", "family", "label")


def param_source(p, key):
    """v2.6.2: where a resolved value came from -> explicit | age_class | growth_form | species | family | default."""
    if key in (p.get("_explicit") or ()):
        return "explicit"
    fam = FAMILIES[p["family"]]
    base = SPECIES.get(p.get("species") or "", {})
    age = p.get("age_class", "mature")
    ages = base.get("age_classes") if "age_classes" in base else fam["defaults"].get("age_classes", {})
    if key in (ages or {}).get(age, {}):
        return "preset:age_class:" + age
    if p.get("_growth_form") and key in base.get("growth_forms", {}).get(p["_growth_form"], {}):
        return "preset:growth_form:" + p["_growth_form"]
    if key in base and key not in _META:
        return "species"
    if not base.get("legacy") and key in fam["defaults"] and key not in _META:
        return "family"
    return "default"


def species_for(p):
    """v2.6: family defaults -> species preset -> growth form -> age class (family age table only if the
    species has none). The 4 legacy (v2.5) species tables are complete, so they only get the no-op v2.6 keys
    and reproduce v2.5.2 geometry exactly."""
    fam = FAMILIES[p["family"]]
    base = SPECIES.get(p.get("species") or "", {})
    if base.get("legacy"):
        sp = dict(V26_NOOPS)
    else:
        sp = {k: v for k, v in fam["defaults"].items() if k not in _META}
    sp.update({k: v for k, v in base.items() if k not in _META})
    if p.get("_growth_form"):
        sp.update(base["growth_forms"][p["_growth_form"]])
    if sp.get("larch_v267"):
        sp.update(limbs_per_m=sp.get("limbs_per_m", 2.0) * 1.7, twigs_per_limb=6, twig_len=0.26, twig_s0=0.06,
                  twig_spread=0.9, card_cluster=1, card_s_lo=0.02, limb_droop=0.05, limb_hook=0.12,
                  limb_thick=0.55, whorl=3, limb_elev=(0.10, 0.38),   # v2.6.8: thin, slightly upswept, tiered, bottlebrush tufts to the trunk
                  leaf_cols=((0.14, 0.30, 0.08), (0.32, 0.52, 0.16)), foliage_k=sp.get("foliage_k", 1.6) * 1.45, card_size=1.15)   # v2.6.8b: bigger tufts (less bare)
    if sp.get("larch_v267") and p.get("species") == "alpine_larch" and p.get("age_class", "mature") != "young":   # v2.6.8b: more tufted branches (Alfred: near-bare pole)
        sp["limbs_per_m"] *= 1.35; sp["twigs_per_limb"] = 7
    if sp.get("pine_v268"):   # v2.6.8 pine: needle bundles on the outer ~60% of each branch, denser toward the tips
        sp["twig_s0"] = max(float(sp.get("twig_s0", 0.25)), 0.40); sp.setdefault("card_cluster", 2); sp.setdefault("card_s_lo", 0.40); sp.setdefault("card_s_pow_c", 1.6)
    age = p.get("age_class", "mature")
    if "age_classes" in base:
        sp.update(base["age_classes"].get(age, {}))
    else:
        sp.update(fam["defaults"].get("age_classes", {}).get(age, {}))
    if age == "young":
        _juvenile(sp, p.get("species") or p["family"], p["family"])
    if p.get("species") == "western_redcedar" and age in ("mature", "old_growth"):   # v2.6.10 (Darcy): no bare dark twig/limb
        sp["tip_hide"] = REDCEDAR_TIP_HIDE                                            # spikes past the scale sprays
    return sp


# v2.6.7: juvenile layer for every species' young age class (not a scaled-down mature tree).
# conifers: full bushy cone from (near) the ground, pointed leader; broadleaves: narrow upright ovoid, light limbs.
_CONIFER_FAM = ("fir", "spruce", "hemlock", "cedar", "pine", "larch")


def _mergefam(p):   # v2.8.2: broadleaf + redcedar get the merged-trunk fork (swell rings, soft crotch groove) - no rim at the split
    return p["family"] not in _CONIFER_FAM or (p["family"] == "cedar" and os.environ.get("CEDAR_MERGE", "1") != "0")
JUVENILE = {   # (crown_base_frac, crown_width_frac) per species; None = family rule below
    "western_redcedar": (0.02, 0.55), "western_hemlock": (0.02, 0.51), "sitka_spruce": (0.02, 0.52),
    "engelmann_spruce": (0.02, 0.40), "subalpine_fir": (0.0, 0.25), "grand_fir": (0.02, 0.56),
    "pacific_silver_fir": (0.02, 0.54), "douglas_fir": (0.03, 0.56), "ponderosa_pine": (0.06, 0.42),
    "shore_pine": (0.04, 0.44), "lodgepole_pine": (0.08, 0.40), "alpine_larch": (0.02, 0.22),
    "western_larch": (0.03, 0.22), "bigleaf_maple": (0.22, 0.48), "vine_maple": (0.10, 0.85),
    "red_alder": (0.20, 0.32), "black_cottonwood": (0.30, 0.34), "trembling_aspen": (0.30, 0.28),
    "paper_birch": (0.22, 0.36), "pacific_madrone": (0.20, 0.50), "pacific_dogwood": (0.12, 0.55),
}


PINE_YOUNG_WIDTH = 0.62   # v2.6.7b: young lodgepole/shore/ponderosa crown width/height (Darcy photo 0.55-0.65); one constant, change here
PINE_YOUNG_BASE = 0.02
# v2.6.8c (Darcy): height multiplier of the species height_m per age class (explicit --height-m wins).
# Absolute crown width (m) = W/H * height, so young < mature < old in metres for every species.
AGE_HEIGHT = {"_default": {"young": 0.22, "mature": 1.0, "old_growth": 1.10},
              "western_larch": {"young": 0.30, "mature": 1.0, "old_growth": 1.25},   # v2.8.7 (Darcy): 12 / 40 / 50 m
              "pacific_dogwood": {"young": 0.40, "mature": 1.0, "old_growth": 1.30},   # v2.8.7: 4 / 10 / 13 m
              "alpine_larch": {"young": 0.40, "mature": 1.0, "old_growth": 1.10},
              "garry_oak": {"young": 0.35, "mature": 1.0, "old_growth": 1.0},   # oak mature/old frozen (v2.6.6 hashes)
              "vine_maple": {"young": 0.45, "mature": 1.0, "old_growth": 1.10}}

JUV_EXTRA = {
    "vine_maple": {"stem_splay": 12.0, "stem_arch": 0.18},   # v2.6.9: young width was set by stem splay (built 3.1 m vs 2.87 asked; reach could not pull it in)
    "western_redcedar": {"whorl": 0, "limbs_per_m": 4.2, "twigs_per_limb": 6, "card_size": 0.70, "card_cluster": 2,
                         "foliage_k": 3.8, "limb_hook": 0.42, "twig_droop": 0.70, "card_droop": 0.40},   # v2.6.9 (Darcy photo): dense full cone, curtains, tips up/out
    "sitka_spruce": {"card_cluster": 1, "card_s_lo": 0.10, "twig_s0": 0.10, "limb_elev": (0.12, 0.60), "limb_droop": 0.05, "limb_hook": 0.10,
                     "twig_droop": 0.15, "tip_hang": 0.0, "juv_taper": 1.1, "lod1_twigs": True},   # v2.6.8: open LOD1 like LOD0
    "engelmann_spruce": {"limb_elev": (0.05, 0.45), "limb_droop": 0.08, "juv_taper": 1.0, "twig_droop": 0.15, "lod1_twigs": True},   # v2.6.8 stiff Christmas-tree cone
    "subalpine_fir": {"juv_taper": 1.35, "limb_elev": (-0.10, 0.30), "whorl": 0, "limbs_per_m": 6.0},   # v2.6.9: no stacked plates   # v2.6.8: cone, widest at the ground (not a column)   # Darcy photo: broad stiff upswept bushy cone   # v2.6.7b (Alfred): young broadleaves that must not read as a shrunk mature tree
    "douglas_fir": {"limb_elev": (-0.05, 0.70), "limb_droop": 0.10, "limb_hook": 0.40, "whorl": 0},   # v2.6.9 (Darcy): low ~level w/ upturned tips, mid ~20 deg, top ~35-40 deg; no flat shelves
    "red_alder": {"crown_shape": "cone", "juv_taper": 1.0, "crown_peak": 0.18, "crown_fill": 0.0, "stem_count": 1, "lower_sparse": 0.1, "limbs_per_m": 1.6, "limb_elev": (0.45, 1.0)},  # conical
    "paper_birch": {"crown_width_frac": 0.30, "stem_count": 1, "crown_peak": 0.40, "twig_droop": 0.3},
    "trembling_aspen": {"crown_width_frac": 0.32, "crown_base_frac": 0.20, "crown_peak": 0.62, "limbs_per_m": 1.6,
                        "limb_elev": (0.75, 1.15)},   # slim straight whip, short upswept limbs
}


# ---------------------------------------------------------------------------
# v2.9.0 Weeping willow (Timberline 0.1.84, Darcy Nov 29): Salix babylonica / hybrid weeping willow, planted (not PNW
# native). Short stout trunk -> 3-5 upward-arching main limbs -> outward-arching secondaries -> long pendulous
# branchlets drawn as hanging strand cards (thin alpha-cut ribbons from a 1:8 strand atlas, twig_spray 1.4.0) chained
# into curtains that reach nearly to the ground (mature / old). Everything is gated on the species (WILLOW=0 = plain
# spreading-broadleaf build of the same species table); no other species changes.
SPECIES["weeping_willow"] = {
    "family": "spreading_broadleaf", "label": "Willow", "height_m": 12.0,
    "crown_width_frac": 1.0, "crown_base_frac": 0.08, "dbh_radius_frac": 0.0217, "flare_mult": 1.45,
    "lobes": (4, 6), "fork_chance": 1.0, "leaders": (3, 4), "fork_height": 0.22, "limb_crook": 0.3,
    "bark_rough": 0.92, "leaf_rough": 0.55, "bark_tile_m": (1.2, 1.4), "buttress_base": 0.55,
    "foliage_archetype": "pendulous_strand", "card_reangle": False,
    # furrowed grey-black (old) / grey-brown bark; procedural only when no bark texture is assigned
    "bark_cols": ((0.33, 0.30, 0.27), (0.43, 0.40, 0.36), (0.09, 0.08, 0.07)), "bark_fib": (40, 22),
    "leaf_cols": ((0.30, 0.44, 0.12), (0.58, 0.70, 0.30)),
    "age_classes": {"mature": {}, "young": {"dbh_radius_frac": 0.019, "fork_chance": 0.0},
                    "old_growth": {"crown_width_frac": 1.12, "crown_base_frac": 0.06, "dbh_radius_frac": 0.032, "flare_mult": 1.6}},
}
JUVENILE["weeping_willow"] = (0.30, 0.62)                                  # young: ~3.5 m whip, 2.2 m wide, crown from 1 m
AGE_HEIGHT["weeping_willow"] = {"young": 0.25, "mature": 1.0, "old_growth": 1.42}   # 3 (floor 3.5) / 12 / 17 m
UI_LABELS["Willow"] = "spreading_broadleaf"
# Fan palm (generic North American Washingtonia / Sabal). Own family so the broadleaf card path never runs.
FAMILIES["palm"] = {"label": "Palm", "default_species": "fan_palm", "defaults": _fam(
    height_m=12.0, crown_width_frac=0.55, crown_base_frac=0.82, dbh_radius_frac=0.018, flare_mult=1.15,
    lobes=(1, 1), fork_chance=0.0, leaders=(1, 1), bark_tile_m=(0.45, 0.16), buttress_base=0.2,
    foliage_archetype="fan_frond", bark_cols=((0.45, 0.38, 0.28), (0.62, 0.52, 0.38), (0.22, 0.16, 0.10)),
    leaf_cols=((0.18, 0.32, 0.10), (0.42, 0.55, 0.16)),
    age_classes={"mature": {}, "young": {"crown_width_frac": 0.70, "crown_base_frac": 0.70, "dbh_radius_frac": 0.016},
                 "old_growth": {"crown_width_frac": 0.48, "crown_base_frac": 0.86, "dbh_radius_frac": 0.022}})}
SPECIES["fan_palm"] = {
    "family": "palm", "label": "Palm", "height_m": 12.0,
    "crown_width_frac": 0.55, "crown_base_frac": 0.82, "dbh_radius_frac": 0.018, "flare_mult": 1.15,
    "lobes": (1, 1), "fork_chance": 0.0, "leaders": (1, 1), "bark_tile_m": (0.45, 0.16),
    "foliage_archetype": "fan_frond", "card_reangle": False,
    "frond_count": 28, "skirt": 0.35, "trunk_lean": 0.06,
    "bark_cols": ((0.45, 0.38, 0.28), (0.62, 0.52, 0.38), (0.22, 0.16, 0.10)),
    "leaf_cols": ((0.18, 0.32, 0.10), (0.42, 0.55, 0.16)),
    "age_classes": {"mature": {}, "young": {"crown_width_frac": 0.70, "crown_base_frac": 0.70, "dbh_radius_frac": 0.016, "frond_count": 16, "skirt": 0.1},
                    "old_growth": {"crown_width_frac": 0.48, "crown_base_frac": 0.86, "dbh_radius_frac": 0.022, "frond_count": 34, "skirt": 0.55}},
}
JUVENILE["fan_palm"] = (0.70, 0.70)
AGE_HEIGHT["fan_palm"] = {"young": 0.45, "mature": 1.0, "old_growth": 1.45}   # ~5.4 / 12 / 17.4 m when height is left to the exporter
UI_LABELS["Palm"] = "palm"
FOLIAGE_ARCHETYPES["fan_frond"] = ("fan palm: palmate alpha-card fronds on a slender trunk, optional dead-frond skirt")
FOLIAGE_ARCHETYPES["pendulous_strand"] = ("weeping willow: long hanging strand cards (1:8 alpha-cut branchlet tiles) chained into "
                                          "curtains from the arching limbs nearly to the ground")


def _juvenile(sp, key, fam):
    if key == "fan_palm":   # young fan palm: one slender trunk, crown still at the top, not a scaled broadleaf
        sp["crown_base_frac"] = 0.70
        sp["crown_width_frac"] = 0.70
        sp["fork_chance"] = 0.0
        sp["leaders"] = (1, 1)
        sp["_juvenile"] = "fan palm"
        return
    if key == "garry_oak":   # v2.6.7b (Alfred): young oak narrow upright, not the 0.8 broad dome
        sp["limb_thick"] = sp.get("limb_thick", 1.0) * 0.6; sp["dbh_radius_frac"] = sp.get("dbh_radius_frac", 0.03) * 0.75
        sp["crown_width_frac"] = 0.80; sp["crown_base_frac"] = 0.22; sp["scaffold"] = sp.get("scaffold", 1.0) * 0.4   # v2.6.9: rounder young oak (age ratio 0.80)
        sp["leaders"] = (2, 3); sp["fork_height"] = 0.38
        e0, e1 = sp.get("limb_elev", (0.3, 0.9)); sp["limb_elev"] = (max(e0, 0.55), max(e1, 1.05))
        sp["crown_peak"] = 0.5; sp["limb_crook"] = sp.get("limb_crook", 1.0) * 0.5
        sp["_juvenile"] = "v2.6.9 oak round upright"; return
    cb, cw = JUVENILE.get(key, (0.03, 0.38) if fam in _CONIFER_FAM else (0.25, 0.40))
    sp["crown_base_frac"] = cb; sp["crown_width_frac"] = cw
    sp["dbh_radius_frac"] = sp.get("dbh_radius_frac", 0.02) * 0.70
    sp["limb_thick"] = sp.get("limb_thick", 1.0) * 0.65
    sp["foliage_k"] = sp.get("foliage_k", 2.2) * 1.35
    for k in ("snag_top_chance", "flat_top", "gap_chance"):
        if k in sp:
            sp[k] = 0.0
    sp["dead_stubs"] = (0, 0) if "dead_stubs" in sp else sp.get("dead_stubs", (0, 0))
    sp["fork_chance"] = min(sp.get("fork_chance", 0.0), 0.05 if fam in _CONIFER_FAM else 0.15)
    if fam in _CONIFER_FAM:   # full cone, limbs to the ground, upswept young limbs
        sp["lower_sparse"] = 0.0
        sp["limbs_per_m"] = sp.get("limbs_per_m", 2.0) * 1.25
        sp["limb_droop"] = sp.get("limb_droop", 0.3) * 0.5
        sp["crown_shape"] = "cone"
        # Christmas-tree look: symmetric cone, pointed single leader, regular whorled tiers
        sp["crown_base_frac"] = min(sp["crown_base_frac"], 0.03)
        sp["whorl"] = int(sp.get("whorl") or 5); sp["leaders"] = (1, 1); sp["fork_chance"] = 0.0
        sp["seed_var"] = sp.get("seed_var", 1.0) * (0.75 if fam == "larch" else 0.5)
        sp["trunk_lean"] = 0.0; sp["wind_sweep"] = min(sp.get("wind_sweep", 0.0), 0.05)
        sp["kink_mult"] = sp.get("kink_mult", 1.0) * 0.3; sp["limb_crook"] = 0.0
        sp["leader_droop"] = min(sp.get("leader_droop", 0.0), 0.8 if key == "western_hemlock" else 0.3)   # v2.6.9: hemlock nods at all ages
        sp["juv_taper"] = 1.3
        if fam == "pine":   # v2.6.7b young pine (Darcy photo): broad full cone to the ground, open whorled tiers with
            # sky gaps, upturned tips with needle tufts, single upright leader
            sp["crown_base_frac"] = PINE_YOUNG_BASE; sp["crown_width_frac"] = PINE_YOUNG_WIDTH
            sp["whorl"] = 5; sp["limbs_per_m"] = sp["limbs_per_m"] * 0.75; sp["limb_hook"] = 0.55
            sp["limb_elev"] = (0.40, 0.70); sp["limb_droop"] = 0.05; sp["juv_taper"] = 1.0; sp["limb_hook"] = 0.30
            sp["foliage_k"] *= 1.3; sp["twig_s0"] = 0.25; sp["tuft_flat"] = False; sp["twig_droop"] = -0.25; sp["twig_spread"] = 0.6
        sp["foliage_k"] *= 1.4; sp["twigs_per_limb"] = int(sp.get("twigs_per_limb", 3)) + 2; sp["twig_s0"] = 0.30 if fam == "larch" else (0.40 if sp.get("pine_v268") else 0.08)
        if fam == "pine":   # v2.6.8b young pine: cone widest at the base, foliage to the ground (no lollipop)
            sp["limb_elev"] = (0.12, 0.62); sp["limb_hook"] = 0.12; sp["twig_s0"] = 0.30; sp["card_s_lo"] = 0.28
            sp["juv_taper"] = 0.85; sp["limbs_per_m"] = sp["limbs_per_m"] * 1.3
            if key == "shore_pine":   # v2.6.9 (Darcy): ~2 whorls was too sparse -> 1-2 more tiers, short upturned low/mid limbs
                sp["limbs_per_m"] *= 1.8; sp["limb_hook"] = 0.30; sp["juv_taper"] = 1.0
        if fam == "larch":   # v2.6.8 young larch: narrow open cone, tufts along the whole (short) branch, some tier gaps
            sp["card_s_lo"] = 0.04; sp["twig_s0"] = 0.08; sp["gap_chance"] = 0.20; sp["foliage_k"] *= 1.1
            sp["limb_elev"] = (0.15, 0.45); sp["juv_taper"] = 1.0; sp["card_size"] = 2.7 if key == "western_larch" else 1.0; sp["foliage_k"] *= 1.8 if key == "western_larch" else 1.0
            if key == "western_larch":   # v2.6.9: reads at sheet scale (more tufts), still narrow
                sp["lod1_twigs"] = True; sp["lod1_size"] = 1.3   # v2.6.8b: denser, less faint
    else:                      # narrow upright ovoid, few light ascending limbs, no heavy low limbs
        sp["limbs_per_m"] = sp.get("limbs_per_m", 1.0) * 0.8
        e0, e1 = sp.get("limb_elev", (0.4, 0.9)); sp["limb_elev"] = (max(e0, 0.55), max(e1, 1.05))
        sp["lower_sparse"] = max(sp.get("lower_sparse", 0.0), 0.4)
        if "scaffold" in sp:
            sp["scaffold"] = sp["scaffold"] * 0.5
        sp["crown_shape"] = "ellipse"; sp["crown_peak"] = 0.5
    sp.update(JUV_EXTRA.get(key, {}))
    sp["_juvenile"] = "v2.6.7"

DEFAULTS = {
    "name": None, "out_dir": None, "species": None, "family": None,   # v2.6: null name = <species|family>_<seed:02d>
    "stem_count": None, "stem_splay": None, "limb_crook": None, "leader_droop": None, "trunk_fork_height": None,
    "seed": 1, "height_m": None, "crown_width_m": None, "crown_base": None,
    "age_class": "mature", "snag_top_chance": None,
    "fork_chance": None, "fork_height": 0.08, "flare_radius_m": None,
    "design_slope_deg": 25.0, "sink_m": None, "tri_budget": 8000,
    "lod_ratios": [1.0, 0.25, 0.05], "bark_texture": None, "leaf_texture": None,
    "branch_texture": None, "branch_texture_nrm": None, "branch_texture_mga": None,
    "bark_texture_nrm": None, "bark_texture_mga": None, "bark_tile": None,
    "leaf_atlas": None, "twig_spray_geo": None, "twig_leaf_m": None,   # v2.8.9: leaf atlas grid (else <leaf>.atlas.json / set.json "atlas"); twig-spray card layout on/off (null = species)
    "leaf_pivot": None, "texture_res": 1024, "preview_res": 512, "render_samples": 12,
    "previews": True, "trunk_kink": 0.5,
    "branch_density": 0.5, "leaf_fullness": 0.5,   # v2.4; 0.5 = v2.3 geometry
    "wind_sweep": None, "wind_dir": None, "trunk_lean": None, "growth_form": "auto",          # v2.4; null = species default sweep / seeded direction
    "trunk_thickness": 1.0,   # v2.6.12: trunk/DBH radius multiplier 0.6..1.6 (flare, auto sink, bark tile, taper follow)
    "seed_variance": 0.0,     # v2.6.12: 0..0.10 (relative to the species/age value); per-seed +-fraction jitter of trunk thickness, crown base and height (UI ~0.08)
}


def density_mult(d):
    """branch_density 0..1 -> primary-limb count multiplier 0.5x..2x (0.5 -> exactly 1.0)."""
    return 2.0 ** (2.0 * (float(d) - 0.5))


def fullness_mult(f):
    """leaf_fullness 0..1 -> foliage area multiplier 0.5x..2x (0.5 -> exactly 1.0); triangle count fixed."""
    return 2.0 ** (2.0 * (float(f) - 0.5))


def load_params(path, overrides: dict) -> dict:
    overrides = dict(overrides)
    _mcli = {k[5:]: overrides.pop(k) for k in [k for k in overrides if k.startswith("moss_")]}   # v2.7.0
    p = dict(DEFAULTS)
    if path:
        p.update(json.loads(Path(path).read_text(encoding="utf-8")))
    for k, v in overrides.items():
        if v is not None:
            p[k] = v
    p["_explicit"] = sorted(set((json.loads(Path(path).read_text(encoding="utf-8")) if path else {}).keys())
                            | {k for k, v in overrides.items() if v is not None})
    resolve_family_species(p)
    p["age_class"] = str(p.get("age_class") or "mature").lower().replace("-", "_")
    if p["age_class"] not in AGE_CLASSES:
        raise ValueError(f"age_class must be one of {AGE_CLASSES}")
    p["_growth_form"] = resolve_growth_form(p)
    sp = species_for(p)
    p["_sp"] = sp
    # v2.6 geometry params: null = preset; explicit wins (copied into the resolved species table)
    for k, lo, hi in V26_RANGES:
        if p.get(k) is None:
            p[k] = sp[k]
        v = float(np.clip(float(p[k]), lo, hi))
        p[k] = int(round(v)) if k == "stem_count" else v
        sp[k] = p[k]
    if sp.get("ms_below") and "stem_count" not in (p.get("_explicit") or ()) and os.environ.get("MSBELOW", "1") != "0":   # v2.7.6
        _mr = np.random.default_rng(int(p["seed"]) * 6151 + 97)
        if _mr.random() < float(sp["ms_below"]):
            _n0, _n1 = sp.get("ms_n", (2, 2))
            p["stem_count"] = sp["stem_count"] = int(_mr.integers(_n0, _n1 + 1))
            p["_ms_z"] = -float(_mr.uniform(0.3, 0.5)); sp["stem_splay"] = p["stem_splay"] = float(sp.get("ms_splay", sp["stem_splay"]))
        else:
            p["stem_count"] = sp["stem_count"] = 1
    if p.get("trunk_fork_height") is not None:   # explicit fork height: forces a fork unless fork_chance is explicit
        p["fork_height"] = float(np.clip(float(p["trunk_fork_height"]), 0.03, 0.6))
        sp["fork_height"] = p["fork_height"]
        if p.get("fork_chance") is None:
            p["fork_chance"] = 1.0
            p["_fork_chance_src"] = "forced_by_trunk_fork_height"
    if p.get("name") is None:
        p["name"] = f"{p.get('species') or p['family']}_{int(p['seed']):02d}"
    if p["height_m"] is None and "height_range" in sp:
        p["height_m"] = round(float(np.random.default_rng(int(p["seed"]) * 911 + 17).uniform(*sp["height_range"])), 2)
        p["_h_from_range"] = True
    if "fork_height" in sp and "fork_height" not in (p.get("_explicit") or ()):
        p["fork_height"] = sp["fork_height"]
    # preset values fill only keys the user left unset (null); explicit params win
    p["_preset_applied"] = sorted(k for k in ("crown_width_m", "crown_base", "flare_radius_m", "fork_chance", "snag_top_chance")
                                  if p.get(k) is None and not (k == "crown_width_m" and p.get("crown_width") is not None))
    if sp.get("fork_height_user") and p["fork_chance"] is not None and p.get("trunk_fork_height") is None \
            and "fork_height" not in (p.get("_explicit") or ()):   # v2.7.7: user turned forking on -> high fork, thicker leaders
        p["fork_height"] = sp["fork_height"] = float(sp["fork_height_user"])
        sp["fork_lead_k"] = float(sp.get("fork_lead_k_user", 0.74)); p["_fork_user_height"] = True
    if p["fork_chance"] is None and sp.get("fork_default") and p.get("age_class", "mature") != "young":   # v2.7.9 (Darcy): aspen forks ~30% by default, high fork
        p["fork_chance"] = float(sp["fork_default"])
        if p.get("trunk_fork_height") is None and "fork_height" not in (p.get("_explicit") or ()):
            p["fork_height"] = float(sp.get("fork_default_h", p["fork_height"]))
    if p["fork_chance"] is None:
        p["fork_chance"] = sp["fork_chance"]
    if p["snag_top_chance"] is None:
        p["snag_top_chance"] = sp["snag_top_chance"]
    p["snag_top_chance"] = float(np.clip(p["snag_top_chance"], 0, 1))
    _h_auto = p["height_m"] is None or p.get("_h_from_range")
    if p["height_m"] is None:
        p["height_m"] = sp["height_m"]
    _age = p.get("age_class", "mature"); _spc = p.get("species") or p.get("family")
    if _h_auto and "height_m" not in (p.get("_explicit") or ()):   # v2.6.8c: age-scaled height (absolute crown width grows with age)
        p["height_m"] = max(3.5, round(float(p["height_m"]) * AGE_HEIGHT.get(_spc, {}).get(_age, AGE_HEIGHT["_default"][_age]), 2))
    if _age == "old_growth" and _spc != "garry_oak":   # v2.6.8c: old crown >= 1.15x mature crown in metres
        _hm = AGE_HEIGHT.get(_spc, {}).get("old_growth", AGE_HEIGHT["_default"]["old_growth"])
        _fm = float(species_for(dict(p, age_class="mature"))["crown_width_frac"])
        sp["crown_width_frac"] = max(float(sp["crown_width_frac"]), float(sp.get("old_width_ratio", 1.15)) * _fm / _hm)
    p["trunk_thickness"] = float(np.clip(float(1.0 if p.get("trunk_thickness") is None else p["trunk_thickness"]), 0.6, 1.6))   # v2.6.12
    p["seed_variance"] = float(np.clip(float(p.get("seed_variance") or 0.0), 0.0, 0.10))
    # Validate the requested/preset height before seed jitter; valid boundary inputs
    # must not fail merely because the seeded variation crosses an export limit.
    if not (3.0 <= float(p["height_m"]) <= 90.0):
        raise ValueError("height_m must be 3..90")
    _sv = (0.0, 0.0, 0.0)
    if p["seed_variance"] > 0:   # v2.6.12: deterministic from seed (own stream: no other draw changes)
        _sv = tuple(float(x) for x in np.random.default_rng(int(p["seed"]) * 4099 + 2612).uniform(-1.0, 1.0, 3) * p["seed_variance"])
        if p.get("height_jitter", True) is False:   # v2.9.1 (Timberline 0.1.85): height already seed-picked inside the app's age range -> no second (height) jitter; trunk / crown base jitter unchanged
            _sv = (_sv[0], _sv[1], 0.0); p["_height_jitter"] = "off:height_from_age_range"
        p["height_m"] = float(np.clip(round(float(p["height_m"]) * (1.0 + _sv[2]), 2), 3.0, 90.0))
    p["_seed_var_mult"] = {"trunk": round(1.0 + _sv[0], 4), "crown_base": round(1.0 + _sv[1], 4), "height": round(1.0 + _sv[2], 4)}
    H = float(p["height_m"])
    if not (3.0 <= H <= 90.0):
        raise ValueError("height_m must be 3..90")
    if _spc == "vine_maple":   # v2.6.9 (Darcy): fuller leaves at every age, inner stems leafed (no bare sticks), same budget
        sp["foliage_k"] = float(sp.get("foliage_k", 2.0)) * 1.5; sp["card_size"] = float(sp.get("card_size", 1.0)) * 1.2
        sp["card_s_lo"] = 0.05; sp["twig_s0"] = 0.08; sp["twigs_per_limb"] = int(sp.get("twigs_per_limb", 4)) + 2
    if p.get("crown_width_m") is None and p.get("crown_width") is not None:  # legacy key
        p["crown_width_m"] = p["crown_width"]
    if p.get("crown_width_m") is None:
        p["crown_width_m"] = sp["crown_width_frac"] * H
        if True:   # v2.6.9: oak jitter enabled too (hash freeze lifted)   # v2.6.8c: deterministic per-seed width, +-10% (same factor for every age of a seed)
            if _spc in ("sitka_spruce", "ponderosa_pine", "lodgepole_pine", "red_alder", "trembling_aspen", "paper_birch", "pacific_madrone", "black_cottonwood", "shore_pine") or (_spc == "western_redcedar" and _age == "old_growth"):   # v2.6.9: Sitka, Ponderosa, Lodgepole frozen at v2.6.8 (Darcy pass) -> keep its v2.6.8 seed factor
                p["_cw_seed_mult"] = round(float(np.random.default_rng(int(p["seed"]) * 733 + 5).uniform(0.90, 1.10)), 4)
            else:   # v2.6.9: golden-ratio (low-discrepancy) sequence -> any few seeds span ~the full +-10% (uniform draws clustered)
                p["_cw_seed_mult"] = round(0.90 + 0.20 * ((int(p["seed"]) * 0.6180339887498949 + 0.006) % 1.0), 4)
            p["crown_width_m"] *= p["_cw_seed_mult"]
    p["crown_width_m"] = float(p["crown_width_m"]); p.pop("crown_width", None)
    if p["crown_base"] is None:
        p["crown_base"] = sp["crown_base_frac"]
    if _sv[1]:
        p["crown_base"] = float(p["crown_base"]) * (1.0 + _sv[1])
    p["crown_base"] = float(np.clip(p["crown_base"], 0.0, 0.8))
    p["fork_chance"] = float(np.clip(p["fork_chance"], 0, 1))
    p["fork_height"] = float(np.clip(p["fork_height"], 0, 1))
    if p.get("species") == "western_redcedar":   # v2.8.3 (Darcy 2026-11-01): western redcedar never splits - single stem regardless of Split Auto/Always
        p["fork_chance"] = 0.0; p["stem_count"] = 1; p["_fork_chance_src"] = "forced_single:western_redcedar"

    r_dbh = sp["dbh_radius_frac"] * H * float(sp.get("trunk_scale", 1.0))   # v2.6.9: trunk_scale (Engelmann 0.5) scales DBH, flare and taper
    _tt = p["trunk_thickness"] * (1.0 + _sv[0])   # v2.6.12
    if _tt != 1.0:
        r_dbh *= _tt
        if p["flare_radius_m"] is not None:   # explicit (app-computed) flare follows the trunk too
            p["flare_radius_m"] = float(p["flare_radius_m"]) * _tt
    p["_trunk_mult"] = round(_tt, 4)
    if p["flare_radius_m"] is None:
        p["flare_radius_m"] = sp["flare_mult"] * r_dbh
    p["_r_dbh"] = r_dbh
    p["_tex_missing"] = []   # v2.6.10: a texture path that does not exist (e.g. an app shade-cache file never written) no longer
    for _tk in ("bark_texture", "bark_texture_nrm", "bark_texture_mga", "leaf_texture",   # crashes the export (v2.6.9: RuntimeError
                "branch_texture", "branch_texture_nrm", "branch_texture_mga"):           # in images.load -> exit 1); falls back
        if p.get(_tk) and not os.path.isfile(str(p[_tk])):                                # to the procedural / default map + warning
            p["_tex_missing"].append(f"{_tk}: file not found, using procedural default ({p[_tk]})"); p[_tk] = None
    resolve_bark_uv(p)   # v2.6.4: after r_dbh (size-scaled bark_tile default)
    if p["sink_m"] is None:
        slope = math.radians(float(p["design_slope_deg"]))
        p["sink_m"] = (max(0.0125 * H, p["flare_radius_m"] * math.tan(slope)) + 0.05) * 1.2
        p["_sink_auto"] = True
        if sp.get("ms_below"):   # v2.7.7: deep enough that the buried root cone is steeper than 45 deg (no flat disc)
            _fr = float(p["flare_radius_m"]) * (float(sp.get("ms_ball", 1.3)) if p.get("_ms_z") is not None else 1.0)
            p["sink_m"] = max(p["sink_m"], (-p["_ms_z"] if p.get("_ms_z") is not None else 0.0) + 1.25 * _fr)
    else:
        p["_sink_auto"] = False
        if _tt != 1.0:   # v2.6.12: explicit sink is a floor; never shallower than the auto sink of the scaled flare
            slope = math.radians(float(p["design_slope_deg"]))
            p["sink_m"] = max(float(p["sink_m"]), (max(0.0125 * H, p["flare_radius_m"] * math.tan(slope)) + 0.05) * 1.2)
    p["tri_budget"] = int(p["tri_budget"])
    lr = list(p["lod_ratios"]) + [1.0, 0.25, 0.05][len(p["lod_ratios"]):]
    p["lod_ratios"] = [float(x) for x in lr[:3]]
    p["texture_res"] = int(p["texture_res"])
    p["trunk_kink"] = float(np.clip(float(p.get("trunk_kink") or 0.0), 0.0, 1.0))
    for k in ("branch_density", "leaf_fullness"):
        v = p.get(k)
        p[k] = float(np.clip(0.5 if v is None else float(v), 0.0, 1.0))
        if sp.get("default_" + k) is not None and k not in (p.get("_explicit") or ()):   # v2.6.9: per-species slider default
            p[k] = float(sp["default_" + k])
    p["foliage_archetype"] = sp.get("foliage_archetype", "scale_spray")
    if p.get("wind_sweep") is None:
        p["wind_sweep"] = sp.get("wind_sweep", 0.0)
    p["wind_sweep"] = float(np.clip(float(p["wind_sweep"]), 0.0, 1.0))
    if p.get("trunk_lean") is None:
        p["trunk_lean"] = sp.get("trunk_lean", 0.0)
    p["trunk_lean"] = float(np.clip(float(p["trunk_lean"]), 0.0, 1.0))
    p["_wind_dir_seeded"] = p.get("wind_dir") is None
    if p["_wind_dir_seeded"]:
        p["wind_dir"] = float(np.random.default_rng(int(p["seed"]) * 271 + 9).uniform(0, 360))
    p["wind_dir"] = float(p["wind_dir"]) % 360.0
    resolve_moss(p, _mcli)   # v2.7.0 (absent/disabled: p['_moss'] = None, nothing else changes)
    return p


# ---------------------------------------------------------------------------
# v2.7.0 optional trunk-only bark moss (bark_moss block). Disabled/absent -> nothing below runs (v2.6.12 outputs).
# Mask maths follows the app's rock moss layer: term * height band * side bias * fbm*1.6, smoothstep threshold;
# for the vertical trunk the rock's up-facing term is replaced by flare boost + streak term.
# ---------------------------------------------------------------------------
MOSS_KEYS = {   # key: (default, lo, hi)  (None lo/hi = not a float range)
    "enabled": (False, None, None), "texture_dir": (None, None, None),
    "height_min": (0.0, 0.0, 1.0), "height": (0.3, 0.0, 1.0), "density": (0.7, 0.0, 1.0),
    "edge_softness": (0.25, 0.0, 1.0), "side_angle": (0.0, 0.0, 360.0), "side_bias": (0.4, 0.0, 1.0),
    "streak": (0.5, 0.0, 1.0), "noise_scale": (1.2, 0.1, 10.0), "tiling": (1.0, 0.1, 8.0),
    "tint": ("#ffffff", None, None),
    "brightness": (0.0, -0.5, 0.5), "saturation": (0.0, -0.5, 0.5), "hue_shift": (0.0, -15.0, 15.0), "darken": (0.0, -0.5, 0.0),
    "jitter": (True, None, None), "seed": (None, None, None),
}
MOSS_ALIASES = {"softness": "edge_softness", "angle": "side_angle", "amount": "density", "hue": "hue_shift",
                "value": "darken", "dir": "side_angle", "scale": "noise_scale"}   # easy aliasing (app/rock names)
MOSS_SEED_SALT = (7919, 2700)   # own RNG stream: seed*7919+2700 (no other stream touched)
MOSS_SEAM_DENSITY = 1.0        # v2.7.1: seam-zone v texel density as a multiple of the bark's own (texel/m)
MOSS_SEAM_ROWS_MAX = 0.6        # v2.7.1: at most this share of the strip height goes to the seam zone
MOSS_BAND_PAD_PX = 2.5          # texel-centre inset of each band strip edge


def _moss_tint(t):
    if t is None:
        return (1.0, 1.0, 1.0)
    if isinstance(t, str) and "," in t:
        t = [float(x) for x in t.split(",")]
    if isinstance(t, str):
        s = t.strip().lstrip("#")
        if len(s) == 3:
            s = "".join(c * 2 for c in s)
        return tuple(int(s[i:i + 2], 16) / 255.0 for i in (0, 2, 4))
    v = [float(x) for x in t][:3]
    if max(v) > 1.0:
        v = [x / 255.0 for x in v]
    return tuple(float(np.clip(x, 0, 1)) for x in v)


def resolve_moss(p, cli):
    """-> p['_moss'] (resolved dict) or None. cli: moss_* CLI overrides. Only adds '_'-keys to p (params echo unchanged)."""
    blk = p.get("bark_moss")
    blk = dict(blk) if isinstance(blk, dict) else ({"enabled": bool(blk)} if isinstance(blk, bool) else {})
    blk = {MOSS_ALIASES.get(k, k): v for k, v in blk.items()}
    for k, v in cli.items():
        if v is not None:
            blk[k] = v
    if not blk.get("enabled"):
        p["_moss"] = None
        return
    m = {}
    for k, (d, lo, hi) in MOSS_KEYS.items():
        v = blk.get(k, d)
        if v is None:
            v = d
        if lo is not None:
            v = float(np.clip(float(v), lo, hi))
        m[k] = v
    m["enabled"] = True; m["jitter"] = bool(m["jitter"]) if not isinstance(m["jitter"], str) else m["jitter"].lower() in ("1", "true", "yes", "on")
    m["tint_rgb"] = _moss_tint(m["tint"])
    tree_seed = int(p["seed"])
    if m["seed"] is not None:
        m["seed"] = int(m["seed"]); m["_seed_src"] = "explicit"
    elif m["jitter"]:
        m["seed"] = tree_seed * MOSS_SEED_SALT[0] + MOSS_SEED_SALT[1]; m["_seed_src"] = "tree_seed*7919+2700"
    else:
        m["seed"] = MOSS_SEED_SALT[1]; m["_seed_src"] = "fixed (jitter off, no seed)"
    m["_jit"] = {}
    if m["jitter"]:   # per-seed jitter from the moss stream only
        jr = np.random.default_rng(int(m["seed"]) + 31)
        dj = jr.uniform(-1, 1, 4)
        m["_jit"] = {"side_angle_deg": round(float(dj[0] * 30), 3), "height_mult": round(float(1 + dj[1] * 0.08), 4),
                     "density_add": round(float(dj[2] * 0.05), 4), "streak_add": round(float(dj[3] * 0.08), 4)}
        m["side_angle"] = (m["side_angle"] + m["_jit"]["side_angle_deg"]) % 360.0
        m["height"] = float(np.clip(m["height"] * m["_jit"]["height_mult"], 0, 1))
        m["density"] = float(np.clip(m["density"] + m["_jit"]["density_add"], 0, 1))
        m["streak"] = float(np.clip(m["streak"] + m["_jit"]["streak_add"], 0, 1))
    m["height_min"] = min(m["height_min"], m["height"])
    p["_moss"] = m


def _rgb2hsv(c):
    r, g, b = c[..., 0], c[..., 1], c[..., 2]
    mx = np.max(c, -1); mn = np.min(c, -1); d = mx - mn
    h = np.zeros_like(mx); nz = d > 1e-10
    rr = nz & (mx == r); gg = nz & (mx == g) & ~rr; bb = nz & ~rr & ~gg
    h[rr] = ((g - b)[rr] / d[rr]) % 6; h[gg] = (b - r)[gg] / d[gg] + 2; h[bb] = (r - g)[bb] / d[bb] + 4
    return np.dstack([h / 6.0, np.where(mx > 1e-10, d / np.maximum(mx, 1e-10), 0), mx])


def _hsv2rgb(h):
    H, S, V = h[..., 0], h[..., 1], h[..., 2]
    K = np.array([1.0, 2 / 3, 1 / 3])
    pp = np.abs(((H[..., None] + K) % 1.0) * 6 - 3)
    return V[..., None] * (1 + (np.clip(pp - 1, 0, 1) - 1) * S[..., None])


def moss_shade(rgb, m):
    """Same maths/order as the app's treeShade (hue -> saturation -> brightness -> darken, HSV in sRGB)."""
    if not any(m[k] for k in ("brightness", "saturation", "hue_shift", "darken")):
        return rgb
    h = _rgb2hsv(np.clip(rgb, 0, 1))
    h[..., 0] = (h[..., 0] + m["hue_shift"] / 360.0) % 1.0
    h[..., 1] = np.clip(h[..., 1] * (1 + m["saturation"]), 0, 1)
    h[..., 2] = np.clip(h[..., 2] * (1 + m["brightness"]), 0, 1)
    h[..., 2] = np.clip(h[..., 2] * (1 + m["darken"]), 0, 1)
    return np.clip(_hsv2rgb(h), 0, 1)


def make_moss_tex(p, res):
    """Moss alb/nrm/mga from texture_dir: set.json (v2: files.albedo/normal/height + mga) else file-name scan; missing nrm/mga fall back (bark normal flattened 0.6*m, gloss from 0.95 rough); no albedo -> flagged procedural placeholder."""
    m = p["_moss"]; d = m.get("texture_dir"); found = {}; how = None
    if d and os.path.isdir(str(d)):
        sj = os.path.join(str(d), "set.json")
        if os.path.isfile(sj):   # v2.7.0: texture set (version 2): files.albedo/normal/height + top-level mga (any may be missing/null)
            try:
                js = json.load(open(sj)); fs = js.get("files") or {}
                for key, v in (("alb", fs.get("albedo")), ("nrm", fs.get("normal")), ("hgt", fs.get("height")), ("mga", js.get("mga"))):
                    if v and os.path.isfile(os.path.join(str(d), v)):
                        found[key] = os.path.join(str(d), v)
                how = "set.json v%s" % js.get("version")
            except Exception as e:
                print(f"[tree_exporter] bark_moss: bad set.json ({e}); scanning file names")
        if "alb" not in found:   # old albedo-only overlays (e.g. Moss/moss_albedo.png) or loose files
            found = {}; how = "file-name scan"
            for f in sorted(os.listdir(str(d))):
                fl = f.lower()
                if not fl.endswith((".tga", ".png")):
                    continue
                for key, pats in (("alb", ("alb", "albedo", "color", "colour", "diff", "base")), ("nrm", ("nrm", "normal")), ("mga", ("mga",)), ("hgt", ("height", "hgt", "disp"))):
                    if key not in found and any(s_ in fl for s_ in pats):
                        found[key] = os.path.join(str(d), f); break
    if "alb" in found:
        alb = _load_map(found["alb"], res)[..., :3]
        nrm = _load_map(found["nrm"], res)[..., :3] if "nrm" in found else None   # None -> bark normal only flattened by 0.6*m
        mga = _load_map(found["mga"], res)[..., :3] if "mga" in found else None   # None -> gloss from 0.95-rough rule, bark AO kept
        return {"alb": alb, "nrm": nrm, "mga": mga, "src": "file", "resolved_by": how,
                "files": {k: os.path.basename(v) for k, v in found.items()}, "placeholder": False,
                "fallbacks": [k for k in ("nrm", "mga") if k not in found]}
    rng = np.random.default_rng(int(m["seed"]) + 77)   # placeholder: clumpy cushion moss (periodic, tiles)
    clump = periodic_noise(res, rng, res / 24, res / 24)
    fine = periodic_noise(res, rng, res / 3, res / 3)
    h = np.clip(0.65 * clump + 0.35 * fine, 0, 1); h = (h - h.min()) / max(1e-6, np.ptp(h))
    dark = np.array([0.10, 0.16, 0.04]); lite = np.array([0.36, 0.46, 0.12])
    tint = periodic_noise(res, rng, res / 50, res / 50)[..., None]
    alb = dark + (lite - dark) * (h ** 0.8)[..., None]
    alb = alb * (0.88 + 0.24 * tint) + np.array([0.03, -0.02, 0.0]) * tint
    ao = np.clip(0.55 + 0.45 * blur(h, 2), 0, 1)
    return {"alb": np.clip(alb, 0.03, 1), "nrm": height_to_normal(h, 4.0), "mga": np.dstack([np.zeros_like(h), gloss_from_rough(np.full_like(h, 0.95)), ao]),
            "src": "procedural_placeholder", "files": {}, "placeholder": True}


def _hash3(ix, iy, iz, s):
    h = (ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791) ^ (s * 2654435761)
    h = (h ^ (h >> 13)) * 1274126177
    return ((h ^ (h >> 16)) & 0xFFFFFF).astype(np.float64) / float(0xFFFFFF)


def _vnoise3(x, y, z, s):
    xi, yi, zi = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64), np.floor(z).astype(np.int64)
    fx, fy, fz = x - xi, y - yi, z - zi
    fx, fy, fz = (fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy), fz * fz * (3 - 2 * fz))
    out = 0.0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (fx if dx else 1 - fx) * (fy if dy else 1 - fy) * (fz if dz else 1 - fz)
                out = out + w * _hash3(xi + dx, yi + dy, zi + dz, s)
    return out


def fbm3(x, y, z, s, oct=4):
    a, f, tot, nrm = 0.5, 1.0, 0.0, 0.0
    for o in range(oct):
        tot = tot + a * _vnoise3(x * f, y * f, z * f, s + 101 * o); nrm += a; a *= 0.5; f *= 2.0
    return tot / nrm


def _bilerp(img, uv):
    """img top-down HxWxC, uv Nx2 (v up); wraps."""
    h, w = img.shape[:2]
    x = np.mod(uv[:, 0], 1.0) * w - 0.5; y = (1.0 - np.mod(uv[:, 1], 1.0)) * h - 0.5
    x0 = np.floor(x).astype(int); y0 = np.floor(y).astype(int); tx = (x - x0)[:, None]; ty = (y - y0)[:, None]
    x0m, x1m, y0m, y1m = x0 % w, (x0 + 1) % w, y0 % h, (y0 + 1) % h
    return (img[y0m, x0m] * (1 - tx) * (1 - ty) + img[y0m, x1m] * tx * (1 - ty) + img[y1m, x0m] * (1 - tx) * ty + img[y1m, x1m] * tx * ty)


def _smooth(e0, e1, x):
    t = np.clip((x - e0) / np.maximum(e1 - e0, 1e-6), 0, 1)
    return t * t * (3 - 2 * t)


_FOOT = [(a / 8.0, b / 8.0) for a in (-3, -1, 1, 3) for b in (-3, -1, 1, 3)]   # 4x4 box over one band texel


_TENT = [((a, b), (1 - abs(a)) * (1 - abs(b)) / 4.0) for a in (-0.75, -0.25, 0.25, 0.75) for b in (-0.75, -0.25, 0.25, 0.75)]
_TENT = [(o, w / sum(x[1] for x in _TENT)) for o, w in _TENT]


_FOOT_U = [(a / 8.0, 0.0) for a in (-3, -1, 1, 3)]   # v2.7.1: the u taps of _FOOT


def _foot(bark, buv, J):
    out = [0.0, 0.0, 0.0, 0.0]
    for o in _FOOT:
        q = buv + J @ np.array(o)
        for i, k in enumerate(("alb", "nrm", "mga")):
            out[i] = out[i] + _bilerp(bark[k][..., :3], q) / len(_FOOT)
        out[3] = out[3] + _bilerp(bark.get("_live_alb", bark["alb"])[..., :3], q) / len(_FOOT)
    return out


def _moss_fork_layout(mb, rings, zs, z_req, res, bark):
    """v2.7.2: band on a forked tree = the whole trunk (base..fork ring) + each leader up to its first ring at/above
    the requested height. One texture: sections side by side (columns), each split into ring strips; every leader has
    its own seam ring (own seam zone + point-sampled seam rows). Trunk/leader junction is band-band (internal)."""
    pad = MOSS_BAND_PAD_PX; R_ = res - 2 * pad; bres = bark["alb"].shape[0]
    secs = []
    vt = {}
    for k, (z_, ids, n_) in enumerate(rings):
        for i, vid in enumerate(ids):
            vt[vid] = (k, i, n_)
    secs.append({"name": "trunk", "t": list(zs), "rings": [r[1] for r in rings], "v": vt, "seam": False, "kt": len(rings) - 1})
    for j, (lr, lc) in enumerate(mb._lead):
        if len(lr) < 2:
            return None   # v2.7.2: a leader without a ring above its base -> no per-stem seam possible; caller falls back
        t = [0.0]
        for k in range(1, len(lr)):
            t.append(t[-1] + (lc[k] - lc[k - 1]).length)
        kL = next((k for k in range(1, len(lr)) if lc[k].z >= z_req - 1e-6), len(lr) - 1)   # last ring: leader_tip faces above it stay bark
        vd = {}
        for k in range(kL + 1):
            for i, vid in enumerate(lr[k]):
                vd[vid] = (k, i, len(lr[k]))
        secs.append({"name": f"leader{j}", "t": t, "rings": lr[:kL + 1], "v": vd, "seam": True, "kt": kL, "lc": lc})
    # faces per section
    vlead = {}
    for si, S in enumerate(secs[1:], 1):
        for vid, (k, i, n_) in S["v"].items():
            vlead.setdefault(vid, set()).add(si)
    sec_faces = [[] for _ in secs]
    for fi in range(len(mb.f)):
        ax = mb.fax[fi]
        if ax is None or mb.mat[fi] != 0:
            continue
        ids = mb.f[fi]
        if ax[2] == "trunk":
            if all(v in vt for v in ids):
                sec_faces[0].append(fi)
        elif ax[2] == "leader":
            c = None
            for v in ids:
                c = set(vlead.get(v, ())) if c is None else c & vlead.get(v, set())
            if c:
                sec_faces[min(c)].append(fi)
    # columns: isotropic density d over all sections (W_s ~ perimeter, K_s strips ~ length)
    for si, S in enumerate(secs):
        S["P"] = max(float(np.median([_perim(mb, r_) for r_ in S["rings"][(0 if si == 0 else 1):]])), 1e-3)   # median ring: the buried/flared skirt does not starve the stems
        S["L"] = max(S["t"][S["kt"]] - S["t"][0], 1e-3)
    d = math.sqrt(res * R_ / sum(S["L"] * S["P"] for S in secs))
    for S in secs:
        S["K"] = int(max(1, min(8, round(d * S["L"] / R_))))
    tot = sum(S["K"] * S["P"] for S in secs)
    x = 0
    for si, S in enumerate(secs):
        S["W"] = max(8, int(res * S["P"] / tot))
    over = sum(S["K"] * S["W"] for S in secs) - res
    while over > 0:   # trim the widest strips to fit
        S = max(secs, key=lambda q: q["W"]); S["W"] -= 1; over -= S["K"]
    for S in secs:
        S["x0"] = x; x += S["K"] * S["W"]
        kt = S["kt"]; t = S["t"]; b = [0]
        for q in range(1, S["K"]):
            tq = t[0] + (t[kt] - t[0]) * q / S["K"]
            kk = min(range(b[-1] + 1, kt), key=lambda r: abs(t[r] - tq), default=None)
            if kk is not None and kk > b[-1]:
                b.append(kk)
        b.append(kt); S["b"] = b; S["K"] = len(b) - 1
    band_uv = {}; tri_attr = []; seamJ = {}; seam_cols = []; stems = []
    for si, S in enumerate(secs):
        t = S["t"]; b = S["b"]; K = S["K"]; W = S["W"]; vd = S["v"]; kt = S["kt"]
        cen = {}; rmn = {}; rmx = {}
        for k in range(kt + 1):
            P = np.array([mb.v[v] for v in S["rings"][k]]); c = P.mean(0); cen[k] = c
            rr = np.linalg.norm(P - c, axis=1); rmn[k], rmx[k] = float(rr.min()), float(rr.max())
        def strip_of(kmin, b=b, K=K):
            for q in range(K):
                if b[q] <= kmin < b[q + 1]:
                    return q
            return K - 1
        rows_top = None; zt_ = None; sK = K - 1; Db = 0.0
        if S["seam"] and kt - 1 > b[sK]:
            zt_ = t[kt - 1]; dn = []
            for fi in sec_faces[si]:
                ids = mb.f[fi]; ks_ = [vd[v][0] for v in ids]
                if max(ks_) == kt and min(ks_) == kt - 1:
                    vv_ = [mb.uv[fi][q][1] for q in range(len(ids))]
                    dn.append(abs(max(vv_) - min(vv_)) * bres / max(t[kt] - t[kt - 1], 1e-6))
            Db = max(dn) if dn else 0.0
            Lt = t[kt] - zt_; Ltot = t[kt] - t[b[sK]]
            want = min(MOSS_SEAM_ROWS_MAX * R_, Db * Lt * MOSS_SEAM_DENSITY)
            rows_top = want if want > R_ * Lt / max(Ltot, 1e-6) else None
        def vmap(tv, q, ta, tb, rows_top=rows_top, zt_=zt_, sK=sK):
            if q == sK and rows_top is not None:
                if tv >= zt_ - 1e-9:
                    return (R_ - rows_top) + (tv - zt_) / max(tb - zt_, 1e-6) * rows_top
                return (tv - ta) / max(zt_ - ta, 1e-6) * (R_ - rows_top)
            return (tv - ta) / max(tb - ta, 1e-6) * R_
        if S["seam"]:
            top_z = min(mb.v[v][2] for v in S["rings"][kt])
            seam_cols.append((S["x0"] + sK * W, S["x0"] + K * W))
            stems.append({"stem": S["name"], "seam_ring": kt, "seam_ring_n": len(S["rings"][kt]), "top_m": round(float(S["lc"][kt].z), 4),
                          "top_min_vertex_z_m": round(top_z, 4), "faces": len(sec_faces[si]), "strips": K, "col_px": [S["x0"], S["x0"] + K * W],
                          "seam_zone": None if rows_top is None else {"rows": round(rows_top, 1), "texel_per_m_v": round(rows_top / max(t[kt] - zt_, 1e-6), 1), "bark_texel_per_m_v": round(Db, 1)}})
            S["top_z"] = top_z
        for fi in sec_faces[si]:
            ids = mb.f[fi]; ks = [vd[v][0] for v in ids]; q = strip_of(min(ks))
            ta, tb = t[b[q]], t[b[q + 1]]
            th = [vd[v][1] / vd[v][2] for v in ids]
            if max(th) > 0.5 and min(th) == 0.0:
                th = [1.0 if x_ == 0.0 else x_ for x_ in th]
            uvs = [((S["x0"] + q * W + pad + tt * (W - 2 * pad)) / res, (pad + vmap(t[vd[v][0]], q, ta, tb)) / res) for v, tt in zip(ids, th)]
            band_uv[fi] = uvs
            lob = []
            for v in ids:
                k_ = vd[v][0]; r_ = float(np.linalg.norm(np.array(mb.v[v]) - cen[k_]))
                lob.append((r_ - rmn[k_]) / max(rmx[k_] - rmn[k_], 1e-6) if rmx[k_] - rmn[k_] > 1e-4 else 0.0)
            if S["seam"] and max(ks) == kt:
                _pxs = np.array(uvs) * res; _M = np.array([_pxs[1] - _pxs[0], _pxs[2] - _pxs[0]]).T
                _K = np.array([np.array(mb.uv[fi][1]) - mb.uv[fi][0], np.array(mb.uv[fi][2]) - mb.uv[fi][0]]).T
                if abs(np.linalg.det(_M)) > 1e-12:
                    _Jf = (_K @ np.linalg.inv(_M)).tolist()
                    for a_, b_ in zip(ids, list(ids[1:]) + [ids[0]]):
                        if vd[a_][0] == kt and vd[b_][0] == kt:
                            seamJ[(min(a_, b_), max(a_, b_))] = _Jf
            S.setdefault("tri", [])
            for jj in range(1, len(ids) - 1):
                qq = (0, jj, jj + 1)
                S["tri"].append((np.array([uvs[a] for a in qq]), np.array([mb.uv[fi][a] for a in qq]),
                                 np.array([mb.v[ids[a]][2] for a in qq]), np.array([th[a] for a in qq]) * 2 * math.pi, np.array([lob[a] for a in qq])))
    lead_tops = [S["top_z"] for S in secs if S["seam"]]
    for S in secs:
        tz = S.get("top_z", min(lead_tops) if lead_tops else zs[-1])
        for tr in S.get("tri", []):
            tri_attr.append(tr + (np.full(3, tz),))
    faces = [fi for fl_ in sec_faces for fi in fl_]
    info = {"sections": [{"name": S["name"], "strips": S["K"], "col_px": [S["x0"], S["x0"] + S["K"] * S["W"]], "faces": len(sec_faces[i]),
                          "texel_per_m_u": round(S["W"] / S["P"], 1), "texel_per_m_v": round(R_ / max(max(S["t"][S["b"][q + 1]] - S["t"][S["b"][q]] for q in range(S["K"])), 1e-3), 1)}
                         for i, S in enumerate(secs)], "stems": stems,
            "seam_ring_n": sum(x_["seam_ring_n"] for x_ in stems), "seam_ring_z": min(x_["top_m"] for x_ in stems) if stems else zs[-1],
            "band_top_m": round(min(lead_tops), 4) if lead_tops else round(zs[-1], 4)}
    return faces, band_uv, tri_attr, seamJ, seam_cols, info


def moss_band(mb, p, sk, lod, bark, moss, res):
    """Assign the lower trunk (base up to the first ring at/above height*H) a unique-UV band and bake bark+moss into it.
    Returns (band_faces, band_uv, info, tex) - mb itself is NOT modified (caller swaps mat/uv only for to_object)."""
    m = p["_moss"]; H = float(sk["H"]); rings = mb._rings; sink = float(p["sink_m"])
    z_req = m["height"] * H
    zs = [r[0] for r in rings]
    kb = next((k for k in range(1, len(rings)) if zs[k] >= z_req - 1e-6), len(rings) - 1)
    # the seam ring must have trunk faces above it (forked trees: never put the seam on the fork/crotch ring)
    _vk = {}
    for k in range(len(rings)):
        for vid in rings[k][1]:
            _vk[vid] = k
    _ok = set()
    for fi in range(len(mb.f)):
        if mb.fax[fi] is not None and mb.fax[fi][2] == "trunk" and mb.mat[fi] == 0:
            ks = {_vk.get(v) for v in mb.f[fi]}
            if None not in ks and len(ks) == 2:
                _ok.add(min(ks))
    _kmax = max([k for k in range(1, len(rings)) if (k in _ok) and (k - 1 in _ok)] or [1])   # ring k has trunk quads below AND above
    kb = min(max(kb, 1), _kmax)
    _fork = bool(sk["fork"]) and bool(getattr(mb, "_lead", None)) and kb == _kmax and z_req > zs[len(rings) - 1] + 1e-6   # v2.7.2: continue up each stem
    _fl = _moss_fork_layout(mb, rings, zs, z_req, res, bark) if _fork else None
    _fork = _fl is not None and len(_fl[5]["stems"]) == len(mb._lead) == int(sk.get("n_lead") or len(mb._lead))
    if _fork:
        faces, band_uv, tri_attr, seamJ, _seam_cols, _finfo = _fl
        pad = MOSS_BAND_PAD_PX; R_ = res - 2 * pad
    else:
        faces, band_uv, tri_attr, seamJ, _seam_cols, _finfo, pad, R_, kb, K, W, sK, bounds_, perims, rows_top, zt_, Db = _moss_trunk_layout(mb, rings, zs, kb, res, bark)
    return _moss_bake(mb, p, sk, lod, bark, moss, res, m, H, rings, zs, z_req, kb, faces, band_uv, tri_attr, seamJ, _seam_cols, _finfo, pad, R_,
                      None if _fork else (K, W, sK, bounds_, perims, rows_top, zt_, Db))


def _moss_trunk_layout(mb, rings, zs, kb, res, bark):
    """v2.7.1 layout (unchanged): base..ring kb of the trunk."""
    v2r = {}
    for k in range(kb + 1):
        for i, vid in enumerate(rings[k][1]):
            v2r[vid] = (k, i, rings[k][2])
    faces = [fi for fi in range(len(mb.f)) if mb.fax[fi] is not None and mb.fax[fi][2] == "trunk" and mb.mat[fi] == 0
             and all(v in v2r for v in mb.f[fi])]
    # Weld smoothing moves shared ring vertices above/below nominal ring heights.
    # Preserve ring-based atlas coordinates rather than allowing v > 1 to wrap to the foot.
    _weld_band = any(all(v in v2r for v in ids) for _, _, ids in getattr(mb, "_welds", []))
    # strips: K side-by-side columns, split at ring heights -> ~isotropic texels within texture_res x texture_res
    perims = [_perim(mb, rings[k][1]) for k in range(kb + 1)]
    L = zs[kb] - zs[0]; Cm = float(np.mean(perims))
    K = int(min(8, max(1, 2 ** round(math.log2(max(1.0, math.sqrt(L / max(perims[0], 1e-3))))))))   # u/v texel density ~equal at the base
    bounds_ = [0]
    for s in range(1, K):
        zt = zs[0] + L * s / K
        kk = min(range(bounds_[-1] + 1, kb), key=lambda q: abs(zs[q] - zt), default=None)
        if kk is not None and kk > bounds_[-1]:
            bounds_.append(kk)
    bounds_.append(kb); K = len(bounds_) - 1
    W = res // K
    def strip_of(kmin):
        for s in range(K):
            if bounds_[s] <= kmin < bounds_[s + 1]:
                return s
        return K - 1
    pad = MOSS_BAND_PAD_PX
    band_uv = {}
    seamJ = {}
    tri_attr = []   # (band uv 3x2, bark uv 3x2, z 3, theta 3, lobe 3)
    rmin = {}; rmax = {}
    cen = {}
    for k in range(kb + 1):
        P = np.array([mb.v[v] for v in rings[k][1]]); c = P[:, :2].mean(0); cen[k] = c
        rr = np.hypot(P[:, 0] - c[0], P[:, 1] - c[1]); rmin[k], rmax[k] = float(rr.min()), float(rr.max())
    # v2.7.1: seam zone. The top ring segment of the top strip gets the bark's own v texel density (rows taken from the
    # rest of the strip, which is compressed in v only - moss streaks are vertical). Breakpoint on a ring -> UVs stay linear per face.
    R_ = res - 2 * pad; sK = K - 1; zt_ = zs[kb - 1] if kb - 1 > bounds_[sK] else None; rows_top = None
    if zt_ is not None:
        _dens = []
        bres = bark["alb"].shape[0]
        for fi in faces:
            ids = mb.f[fi]; ks_ = [v2r[v][0] for v in ids]
            if max(ks_) == kb and min(ks_) == kb - 1:
                zz_ = [mb.v[v][2] for v in ids]; vv_ = [mb.uv[fi][j][1] for j in range(len(ids))]
                if max(zz_) - min(zz_) > 1e-6:
                    _dens.append(abs(max(vv_) - min(vv_)) * bres / (max(zz_) - min(zz_)))
        Db = max(_dens) if _dens else 0.0
        Lt = zs[kb] - zt_; Ltot = zs[kb] - zs[bounds_[sK]]
        lin = R_ * Lt / max(Ltot, 1e-6)
        want = min(MOSS_SEAM_ROWS_MAX * R_, Db * Lt * MOSS_SEAM_DENSITY)
        rows_top = want if want > lin else None
    def _vmap(z, s, za, zb):
        if s == sK and rows_top is not None:
            if z >= zt_ - 1e-9:
                return (R_ - rows_top) + (z - zt_) / max(zb - zt_, 1e-6) * rows_top
            return (z - za) / max(zt_ - za, 1e-6) * (R_ - rows_top)
        return (z - za) / max(zb - za, 1e-6) * R_
    for fi in faces:
        ids = mb.f[fi]; ks = [v2r[v][0] for v in ids]; s = strip_of(min(ks))
        za, zb = zs[bounds_[s]], zs[bounds_[s + 1]]
        th = [v2r[v][1] / v2r[v][2] for v in ids]
        if max(th) > 0.5 and min(th) == 0.0:
            th = [1.0 if t == 0.0 else t for t in th]
        uvs = []
        for v, t in zip(ids, th):
            z = mb.v[v][2]
            u = (s * W + pad + t * (W - 2 * pad)) / res
            _atlas_z = zs[v2r[v][0]] if _weld_band else z
            vv = (pad + _vmap(_atlas_z, s, za, zb)) / res
            uvs.append((u, vv))
        band_uv[fi] = uvs
        lob = []
        for v in ids:
            k_ = v2r[v][0]; c = cen[k_]; r_ = math.hypot(mb.v[v][0] - c[0], mb.v[v][1] - c[1])
            lob.append((r_ - rmin[k_]) / max(rmax[k_] - rmin[k_], 1e-6) if rmax[k_] - rmin[k_] > 1e-4 else 0.0)
        if max(ks) == kb:
            _pxs = np.array(uvs) * res; _M = np.array([_pxs[1] - _pxs[0], _pxs[2] - _pxs[0]]).T
            _K = np.array([np.array(mb.uv[fi][1]) - mb.uv[fi][0], np.array(mb.uv[fi][2]) - mb.uv[fi][0]]).T
            if abs(np.linalg.det(_M)) > 1e-12:
                _Jf = (_K @ np.linalg.inv(_M)).tolist()
                for a_, b_ in zip(ids, list(ids[1:]) + [ids[0]]):
                    if v2r[a_][0] == kb and v2r[b_][0] == kb:
                        seamJ[(min(a_, b_), max(a_, b_))] = _Jf
        for j in range(1, len(ids) - 1):
            q = (0, j, j + 1)
            tri_attr.append((np.array([uvs[a] for a in q]), np.array([mb.uv[fi][a] for a in q]),
                             np.array([mb.v[ids[a]][2] for a in q]), np.array([th[a] for a in q]) * 2 * math.pi, np.array([lob[a] for a in q])))
    return (faces, band_uv, tri_attr, seamJ, [(sK * W, (sK + 1) * W)], None, pad, R_, kb, K, W, sK, bounds_, perims, rows_top, zt_, Db if zt_ is not None else 0.0)


def _moss_bake(mb, p, sk, lod, bark, moss, res, m, H, rings, zs, z_req, kb, faces, band_uv, tri_attr, seamJ, seam_cols, finfo, pad, R_, tl):
    # rasterise texel centres
    A = np.zeros((res, res, 10)); valid = np.zeros((res, res), bool)   # bark u,v, z, theta, lobe
    for tr_ in tri_attr:
        buv, kuv, zz, tt, lb = tr_[:5]; tz_ = tr_[5] if len(tr_) > 5 else np.zeros(3)
        px = buv * res - 0.5   # pixel-centre coords (x right, y up)
        x0, x1 = int(math.floor(px[:, 0].min())), int(math.ceil(px[:, 0].max())); y0, y1 = int(math.floor(px[:, 1].min())), int(math.ceil(px[:, 1].max()))
        x0, y0 = max(0, x0), max(0, y0); x1, y1 = min(res - 1, x1), min(res - 1, y1)
        if x1 < x0 or y1 < y0:
            continue
        X, Y = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
        (ax, ay), (bx, by), (cx, cy) = px
        den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(den) < 1e-12:
            continue
        l1 = ((by - cy) * (X - cx) + (cx - bx) * (Y - cy)) / den; l2 = ((cy - ay) * (X - cx) + (ax - cx) * (Y - cy)) / den; l3 = 1 - l1 - l2
        ins = (l1 >= -1e-5) & (l2 >= -1e-5) & (l3 >= -1e-5)
        if not ins.any():
            continue
        L3 = np.stack([l1, l2, l3], -1)[ins]
        Mi = np.linalg.inv(np.array([px[1] - px[0], px[2] - px[0]]).T); J = np.array([kuv[1] - kuv[0], kuv[2] - kuv[0]]).T @ Mi   # bark uv per band px
        vals = np.concatenate([L3 @ kuv, (L3 @ zz)[:, None], (L3 @ tt)[:, None], (L3 @ lb)[:, None], (L3 @ tz_)[:, None],
                               np.repeat(J.ravel()[None], len(L3), 0)], 1)
        rows = res - 1 - Y[ins]; cols = X[ins]
        A[rows, cols] = vals; valid[rows, cols] = True
    for _ in range(int(pad) + 3):   # dilate into strip padding (nearest copy)
        if valid.all():
            break
        acc = np.zeros_like(A); cnt = np.zeros((res, res))
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            sv = np.roll(valid, (dy, dx), (0, 1)); sa = np.roll(A, (dy, dx), (0, 1))
            acc += sa * sv[..., None]; cnt += sv
        nv = (~valid) & (cnt > 0)
        A[nv] = acc[nv] / cnt[nv][:, None]; valid |= nv
    fl = A.reshape(-1, 10)
    buv = fl[:, :2]; Jf = fl[:, 6:10].reshape(-1, 2, 2).copy()
    # v2.7.1: seam rows. The seam vertex row sits on a texel-centre row; bake the rows within 1.5 px of it point-sampled
    # across the seam (exact bark row, footprint along the seam only) so the band row reproduces the tiled bark there.
    _yy = (res - 1 - np.arange(res))[:, None].repeat(res, 1).ravel().astype(float); _xx = np.tile(np.arange(res), res).astype(float)
    _seam_rows = np.zeros(res * res, bool)
    for (cx0_, cx1_) in seam_cols:
        _seam_rows |= (np.abs(_yy - (pad + R_ - 0.5)) <= 1.5) & (_xx >= cx0_) & (_xx < cx1_)
    Jf[_seam_rows, :, 1] = 0.0
    b_alb, b_nrm, b_mga, b_live = _foot(bark, buv, Jf)   # 3x3 footprint average over each band texel (filtered resample)
    z = fl[:, 2]; th = fl[:, 3]; lobe = fl[:, 4]
    # ---- mask (rock-moss maths; trunk term = flare boost + streak) ----
    sd = int(m["seed"]) % 1000003
    C13 = _perim(mb, rings[min(range(len(rings)), key=lambda q: abs(zs[q] - 1.3))][1]) if rings else 1.0
    R0 = C13 / (2 * math.pi)
    X, Y = R0 * np.cos(th), R0 * np.sin(th)
    ns = float(m["noise_scale"])
    n = fbm3(X * ns, Y * ns, z * ns, sd)                                     # fbm 0..1
    stk = fbm3(X * ns * 3.0, Y * ns * 3.0, z * ns * 0.35, sd + 7, oct=3)     # vertical streaks (stretched in z)
    lum = b_alb.mean(1); furrow = np.clip(1.0 - (lum - np.percentile(lum, 5)) / max(1e-6, np.percentile(lum, 95) - np.percentile(lum, 5)), 0, 1)
    flare_r = float(p["flare_radius_m"])
    flare = 1.4 * np.exp(-np.maximum(z, 0) / (0.5 * flare_r + 0.3)) * (1.0 - 0.6 * lobe)   # blanket on the flare, between root ridges
    hf = z / H
    hmin, hmax = m["height_min"], m["height"]
    rel = np.clip((hf - max(hmin, 0.0)) / max(hmax - max(hmin, 0.0), 1e-3), 0, 1)   # 0 at band foot, 1 at band top
    taper = 1.0 - 0.75 * rel ** 0.8                                                  # patchy thinning with height
    streak_term = 1.6 * _smooth(0.42, 0.68, 0.75 * stk + 0.25 * furrow)              # sparse vertical streaks / furrows
    term = np.clip(flare + taper * ((1 - m["streak"]) * 0.55 + m["streak"] * streak_term), 0, 2.0)
    if tl is None:   # v2.7.2 forked: per-texel stem top (slot 5) -> moss fades to 0 at each stem's own seam ring
        _top = np.minimum(hmax, fl[:, 5] / H)
    else:
        _top = min(hmax, min(zs[kb], min(mb.v[v][2] for v in rings[kb][1])) / H)   # v2.7.1: lowest seam vertex (kinked/leaning rings)   # band may stop early (fork / short bole): fade must reach 0 at the seam ring
    _fw = np.minimum(0.1, 0.5 * np.maximum(_top - max(hmin, 0.0), 1e-3)) if tl is None else min(0.1, 0.5 * max(_top - max(hmin, 0.0), 1e-3))
    band = (1 - _smooth(_top - _fw, _top, hf)) if hmax > 0 else np.zeros_like(hf)
    if hmin > 0:
        band = band * _smooth(hmin, hmin + 0.1, hf)
    a = math.radians(m["side_angle"])
    side = np.clip(1 + m["side_bias"] * (np.cos(th) * math.cos(a) + np.sin(th) * math.sin(a)), 0, 2)
    raw = term * band * side * n * 1.6
    amt, soft = m["density"], max(1e-3, m["edge_softness"])
    mk = _smooth(1 - amt - soft / 2, 1 - amt + soft / 2, raw)
    mk = np.where(z < 0, np.maximum(mk, _smooth(1 - amt - soft / 2, 1 - amt + soft / 2, term * side * n * 1.6)) if hmin <= 0 else mk, mk)
    mk = np.clip(mk, 0, 1)
    # ---- composite ----
    mres = moss["alb"].shape[0]
    kq = max(1, int(round(C13 * m["tiling"])))
    muv = np.stack([th / (2 * math.pi) * kq, z * kq / max(C13, 1e-3)], 1)
    m_raw = _bilerp(moss["alb"], muv) * np.array(m["tint_rgb"])
    m_alb = moss_shade(m_raw, m)
    m_nrm = _bilerp(moss["nrm"][..., :3], muv) if moss.get("nrm") is not None else None
    m_mga = _bilerp(moss["mga"][..., :3], muv) if moss.get("mga") is not None else None
    w = mk[:, None]
    alb = b_alb * (1 - w) + m_alb * w
    rough_b = 1.0 - (b_mga[:, 1] - 0.04) / 0.14
    rough = rough_b * (1 - mk) + 0.95 * mk
    ao = b_mga[:, 2] * (1 - mk) + m_mga[:, 2] * mk if m_mga is not None else b_mga[:, 2]
    mga = np.stack([b_mga[:, 0] * (1 - mk), gloss_from_rough(rough), ao], 1)
    nb_ = b_nrm * 2 - 1; nm_ = m_nrm * 2 - 1 if m_nrm is not None else None; flat = np.array([0, 0, 1.0])
    nn = nb_ + (flat - nb_) * (0.6 * w) + ((nm_ - flat) * (0.4 * w) if m_nrm is not None else 0.0)   # flatten toward flat by 0.6*m (+ moss normal detail 0.4*m)
    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-6)
    nrm = nn * 0.5 + 0.5
    sh = (res, res)
    tex = {"alb": np.dstack([np.maximum(alb.reshape(sh + (3,)), 0.03), np.ones(sh)]), "nrm": np.dstack([nrm.reshape(sh + (3,)), np.ones(sh)]),
           "mga": mga.reshape(sh + (3,)), "mask": mk.reshape(sh),
           "live_bark": b_live.reshape(sh + (3,)),
           "live_moss": np.dstack([m_raw.reshape(sh + (3,)), mk.reshape(sh)])}
    # Every actual band/bark edge needs the same padding and sampling rule:
    # ordinary upper rings, multiple stems, and welded branch openings alike.
    # Layer controls and all pixels outside the narrow boundary guard stay intact.
    _boundaries = _moss_boundary_spec(mb.f, mb.mat, mb.uv, mb.v, faces, band_uv, -float(p["sink_m"]) + 1e-4)
    _boundary_info = _moss_repair_boundaries(tex, bark, _boundaries, res)
    _boundary_info["expected_edges"] = [list(k) for k in sorted(_boundaries)]
    if tl is None:
        info = dict(finfo, lod=lod, band_top_frac=round(finfo["band_top_m"] / H, 4), requested_top_m=round(z_req, 4), band_bottom_m=round(zs[0], 4),
                    faces=len(faces), tris=sum(len(mb.f[f]) - 2 for f in faces), res=res, layout="fork_stems",
                    moss_cover_frac=round(float(mk[valid.ravel()].mean()), 4), moss_tile_repeats_around=kq, seam_J=seamJ)
        if _boundary_info is not None:
            info["boundary_guard"] = _boundary_info
        return faces, band_uv, info, tex
    K, W, sK, bounds_, perims, rows_top, zt_, Db = tl
    circ_px = W / max(perims[0], 1e-3); hpx = (res - 2 * pad) / max(max(zs[bounds_[s + 1]] - zs[bounds_[s]] for s in range(K)), 1e-3)
    info = {"lod": lod, "band_top_m": round(zs[kb], 4), "band_top_frac": round(zs[kb] / H, 4), "requested_top_m": round(z_req, 4),
            "band_bottom_m": round(zs[0], 4), "rings": kb + 1, "faces": len(faces), "tris": sum(len(mb.f[f]) - 2 for f in faces),
            "strips": K, "strip_ring_bounds": [round(zs[b], 3) for b in bounds_], "res": res,
            "texel_per_m_u_base": round(circ_px, 1), "texel_per_m_v_min": round(hpx if rows_top is None else (R_ - rows_top) / max(zt_ - zs[bounds_[sK]], 1e-6), 1),
            "seam_zone": None if rows_top is None else {"z_m": [round(zt_, 3), round(zs[kb], 3)], "rows": round(rows_top, 1), "texel_per_m_v": round(rows_top / max(zs[kb] - zt_, 1e-6), 1), "bark_texel_per_m_v": round(Db, 1)},
            "moss_cover_frac": round(float(mk[valid.ravel()].mean()), 4), "moss_tile_repeats_around": kq,
            "seam_ring_n": rings[kb][2], "seam_ring_z": zs[kb], "seam_J": seamJ}
    if _boundary_info is not None:
        info["boundary_guard"] = _boundary_info
    return faces, band_uv, info, tex


def moss_seam_check(ob, band_mat, bark_alb_path, band_alb_path, n_ring, z_floor, seamJ=None, n_loops=1, expected_edges=None):
    """Shipped mesh: strict shared-edge topology and per-loop adjacent-bark colour continuity.
    Legacy top-ring callers remain supported; new exports require the exact expected material-boundary edge set."""
    me = ob.data; uvl = me.uv_layers[0].data
    edge = {}
    for poly in me.polygons:
        li = list(poly.loop_indices)
        for a_, b_ in zip(li, li[1:] + li[:1]):
            va, vb = me.loops[a_].vertex_index, me.loops[b_].vertex_index
            key = (min(va, vb), max(va, vb))
            edge.setdefault(key, []).append((poly.material_index, {va: tuple(uvl[a_].uv), vb: tuple(uvl[b_].uv)}))
    seam = [(k, v) for k, v in edge.items() if any(x[0] == band_mat for x in v) and any(x[0] == 0 for x in v)
            and min(me.vertices[k[0]].co.z, me.vertices[k[1]].co.z) > z_floor]   # buried bottom cap excluded
    bark = load_tga(bark_alb_path).astype(np.float64)[..., :3] / 255.0; band = load_tga(band_alb_path).astype(np.float64)[..., :3] / 255.0
    diffs = []; raw = []; dloop = []
    for (va, vb), lst in seam:
        _d0 = len(diffs)
        bu = next(x[1] for x in lst if x[0] == band_mat); ku = next(x[1] for x in lst if x[0] == 0)
        for t in np.linspace(0.05, 0.95, 10):
            p_b = np.array(bu[va]) * (1 - t) + np.array(bu[vb]) * t; p_k = np.array(ku[va]) * (1 - t) + np.array(ku[vb]) * t
            vb_ = _bilerp(band, p_b[None])[0]
            raw.append(np.abs(vb_ - _bilerp(bark, p_k[None])[0]).max())
            Jm = np.array((seamJ or {}).get((va, vb), [[0, 0], [0, 0]]))
            # v2.7.1 reference = the ideal band at this point: the two band texel centres either side along the seam row,
            # each = bark box-filtered over one band texel along the seam (the seam row is point-sampled across it), mixed
            # with the same linear weights the GPU uses. Bark detail finer than one band texel cannot exist in the band.
            x_ = p_b[0] * band.shape[1] - 0.5; x0_ = math.floor(x_); fx_ = x_ - x0_
            fb = 0.0
            for dx_, w_ in ((x0_ - x_, 1 - fx_), (x0_ + 1 - x_, fx_)):
                fb = fb + w_ * sum(_bilerp(bark, (p_k + Jm @ np.array((dx_ + o[0], 0.0)))[None])[0] for o in _FOOT_U) / len(_FOOT_U)
            if expected_edges is not None:
                # Independent reference from the shipped adjacent bark UVs, using
                # all four GPU bilinear texels and an along-edge footprint.
                _bs = {"band_uv": np.array([bu[va], bu[vb]]), "bark_uv": np.array([ku[va], ku[vb]])}
                fb = _moss_boundary_reference(bark, p_b[None], p_k[None], _bs, band.shape[0])[0]
            diffs.append(np.abs(vb_ - fb).max())
        dloop.append((va, vb, _d0, len(diffs)))
    vs = set(v for (k, _) in seam for v in k)
    closed = len(seam) == n_ring and len(vs) == n_ring
    _degrees = {}
    for (va, vb), _ in seam:
        _degrees[va] = _degrees.get(va, 0) + 1; _degrees[vb] = _degrees.get(vb, 0) + 1
    if expected_edges is not None:
        _expected = {tuple(k) for k in expected_edges}
        closed = bool(_expected) and {k for k, _ in seam} == _expected and all(v == 2 for v in _degrees.values())
    # v2.7.2: per stem = per connected seam loop (union-find over seam edges); each loop must be closed and pass on its own
    par = {v: v for v in vs}
    def _f(x):
        while par[x] != x:
            par[x] = par[par[x]]; x = par[x]
        return x
    for (va, vb), _ in seam:
        par[_f(va)] = _f(vb)
    grp = {}
    for (va, vb, i0, i1) in dloop:
        g = grp.setdefault(_f(va), {"e": 0, "v": set(), "d": []}); g["e"] += 1; g["v"] |= {va, vb}; g["d"] += diffs[i0:i1]
    loops = []
    for g in sorted(grp.values(), key=lambda g: -g["e"]):
        dd = np.array(g["d"]) * 255
        lp = {"edges": g["e"], "closed": g["e"] == len(g["v"]), "mean": round(float(dd.mean()), 3), "p99": round(float(np.percentile(dd, 99)), 3)}
        lp["status"] = "pass" if (lp["closed"] and lp["mean"] <= 2.0 and lp["p99"] <= 8.0) else "fail"; loops.append(lp)
    if expected_edges is not None:
        # Exact source boundary edge set is mandatory: added/missing edges fail.
        # Weld openings are closed loops too; do not silently discard them.
        _ep = {v: v for e in _expected for v in e}
        def _ef(v):
            while _ep[v] != v:
                _ep[v] = _ep[_ep[v]]; v = _ep[v]
            return v
        for a, b in _expected:
            _ep[_ef(a)] = _ef(b)
        n_loops = len({_ef(v) for v in _ep})
    closed = closed and len(loops) == n_loops and all(lp["closed"] for lp in loops)
    d = np.array(diffs) * 255 if diffs else np.array([999.0]); r_ = np.array(raw) * 255 if raw else np.array([999.0])
    st = "pass" if (closed and float(d.mean()) <= 2.0 and float(np.percentile(d, 99)) <= 8.0 and all(lp["status"] == "pass" for lp in loops)) else "fail"
    return {"status": st, "seam_edges": len(seam), "ring_sides": n_ring, "closed_loop_shared_verts": bool(closed), "seam_loops": loops, "seam_loops_expected": n_loops,
            "boundary_mode": "exact_material_boundaries" if expected_edges is not None else "top_rings",
            "expected_boundary_edges": len(expected_edges) if expected_edges is not None else n_ring,
            "albedo_diff_255": {"mean": round(float(d.mean()), 3), "p99": round(float(np.percentile(d, 99)), 3), "max": round(float(d.max()), 3)},
            "albedo_diff_unfiltered_255_info": {"mean": round(float(r_.mean()), 3), "p99": round(float(np.percentile(r_, 99)), 3)},
            "tol": "ideal GPU-filtered adjacent bark reconstruction; exact shared-edge closed loops; mean <= 2, p99 <= 8 (0-255, max channel); unfiltered raw full-resolution difference is informational"}


# ---------------------------------------------------------------------------
# Mesh builder (verts + faces with per-loop UV, material, smooth flag)
# ---------------------------------------------------------------------------
class MB:
    def __init__(self):
        self.v, self.f, self.uv, self.mat, self.smooth, self.ln = [], [], [], [], [], []
        self.fax, self.cur_ax = [], None   # v2.6.4: per-face stem-axis segment (p0, p1) for the outward-normal check

    def add_v(self, co):
        self.v.append(tuple(co))
        return len(self.v) - 1

    def face(self, idx, uvs, mat=0, smooth=True, lnorm=None):
        if lnorm is not None and len(idx) >= 3:   # v2.6.7: card winding must agree with its custom (outward/up) normal
            P = [self.v[i] for i in idx]; nx = ny = nz = 0.0
            for i in range(len(P)):
                a_, b_ = P[i], P[(i + 1) % len(P)]
                nx += (a_[1] - b_[1]) * (a_[2] + b_[2]); ny += (a_[2] - b_[2]) * (a_[0] + b_[0]); nz += (a_[0] - b_[0]) * (a_[1] + b_[1])
            _d = nx * lnorm[0] + ny * lnorm[1] + nz * lnorm[2]
            if _d < 0:
                idx = list(idx)[::-1]; uvs = list(uvs)[::-1]; nx, ny, nz = -nx, -ny, -nz; _d = -_d
            _nl = math.sqrt(nx * nx + ny * ny + nz * nz); _ll = math.sqrt(sum(c * c for c in lnorm))
            if _nl > 1e-12 and _ll > 1e-12 and _d / (_nl * _ll) < 0.3:   # v2.6.9 root cause: edge-on card (stored normal ~in the card plane) -> bend it toward the winding normal
                _b = [lnorm[0] / _ll + 2 * nx / _nl, lnorm[1] / _ll + 2 * ny / _nl, lnorm[2] / _ll + 2 * nz / _nl]
                _bl = math.sqrt(sum(c * c for c in _b)); lnorm = tuple(c / _bl for c in _b)
        self.f.append(tuple(idx)); self.uv.append([tuple(u) for u in uvs])
        self.mat.append(mat); self.smooth.append(smooth); self.ln.append(lnorm); self.fax.append(self.cur_ax)

    def ntris(self):
        sk_ = getattr(self, "_skip", ())
        return sum(len(f) - 2 for i, f in enumerate(self.f) if i not in sk_)

    def to_object(self, name, mats):
        sk_ = getattr(self, "_skip", None)
        if sk_:   # v2.7.4 Pass B: trunk faces under welded limbs are removed (the limb's first ring uses their verts)
            keep = [i for i in range(len(self.f)) if i not in sk_]
            for at in ("f", "uv", "mat", "smooth", "ln", "fax"):
                setattr(self, at, [getattr(self, at)[i] for i in keep])
            self._skip = set()
        me = bpy.data.meshes.new(name)
        me.from_pydata(self.v, [], self.f)
        me.update()
        uvl = me.uv_layers.new(name="UVMap")
        flat_uv = [c for fu in self.uv for u in fu for c in u]
        uvl.data.foreach_set("uv", flat_uv)
        me.polygons.foreach_set("material_index", self.mat)
        me.polygons.foreach_set("use_smooth", self.smooth)
        for m in mats:
            me.materials.append(m)
        if any(n is not None for n in self.ln):
            me.update()
            # custom split normals: wood keeps its smooth normal, cards get the given normal
            ln = []
            for poly, n in zip(me.polygons, self.ln):
                for li in poly.loop_indices:
                    if n is None:
                        ln.append(None)
                    else:
                        ln.append(n)
            base = [0.0] * (len(me.loops) * 3)
            me.corner_normals.foreach_get("vector", base) if hasattr(me, "corner_normals") else None
            out = []
            for i, n in enumerate(ln):
                out.append(tuple(n) if n is not None else tuple(base[i * 3:i * 3 + 3]))
            try:
                me.normals_split_custom_set(out)
            except Exception as e:  # keep going without custom normals
                log(f"  custom normals skipped: {e}")
        me.validate(clean_customdata=False)
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        return ob


def frame(t: Vector):
    t = t.normalized()
    ref = Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0))
    a = t.cross(ref).normalized()
    b = a.cross(t).normalized()
    return a, b


# ---------------------------------------------------------------------------
# Skeleton (rule based)
# ---------------------------------------------------------------------------
class Axis:
    """Polyline axis with radius function."""
    def __init__(self, pts, radii):
        self.p = [Vector(x) for x in pts]
        self.r = list(radii)
        z = [q.z for q in self.p]
        self.z = z

    def at_z(self, z):
        z = min(max(z, self.z[0]), self.z[-1])
        for i in range(len(self.z) - 1):
            if self.z[i] <= z <= self.z[i + 1] + 1e-9:
                t = (z - self.z[i]) / max(1e-9, self.z[i + 1] - self.z[i])
                return self.p[i].lerp(self.p[i + 1], t), self.r[i] + (self.r[i + 1] - self.r[i]) * t
        return self.p[-1], self.r[-1]



# ---------------------------------------------------------------------------
# Trunk mesh (flare, buttress lobes, buried skirt, continuous fork)
# ---------------------------------------------------------------------------
def trunk_radius_fn(p, sk, rng):
    sp = p["_sp"]
    nl = int(rng.integers(sp["lobes"][0], sp["lobes"][1] + 1))
    ph = rng.uniform(0, 2 * math.pi)
    strength = rng.uniform(0.7, 1.0, nl)
    flare = float(p["flare_radius_m"])
    sink = float(p["sink_m"])

    def lobe(th):
        v = 0.0
        for k in range(nl):
            a = ph + 2 * math.pi * k / nl
            dd = math.atan2(math.sin(th - a), math.cos(th - a))
            v = max(v, strength[k] * math.exp(-(dd / (0.42 * 2 * math.pi / nl)) ** 2))
        return v

    # step-B test: uneven species lobes, short exponential flare, per-lobe buried depth (own stream: main rng draws unchanged)
    spc = p.get("species") or ""
    cls = ("cedar" if spc == "western_redcedar" else "chunky" if spc in ("garry_oak", "bigleaf_maple")
           else "subtle" if spc in ("red_alder", "paper_birch", "trembling_aspen") else "mod")
    lrng = np.random.default_rng(int(p["seed"]) * 7333 + 19)
    if cls == "cedar":
        nl = int(lrng.integers(6, 9))
    elif cls == "chunky":
        nl = int(lrng.integers(4, 6))
    strength = lrng.uniform(0.70 if cls == "cedar" else 0.45, 1.0, nl)
    lw = lrng.uniform(0.40, 0.65, nl) * (1.25 if cls == "chunky" else 1.0)
    la = [ph + 2 * math.pi * (k + lrng.uniform(-0.22, 0.22)) / nl for k in range(nl)]
    ldep = lrng.uniform(0.0, 0.25, nl)
    Fs = {"cedar": 1.0, "chunky": 1.15, "subtle": 0.5, "mod": 0.85}[cls]
    Fmax = {"cedar": 0.95, "chunky": 1.3, "subtle": 0.6, "mod": 1.1}[cls]
    bbB = {"cedar": 0.30, "chunky": 0.30, "subtle": 0.5, "mod": float(sp["buttress_base"])}[cls]

    def lobeB(th):
        v, kb = 0.0, 0
        for k in range(nl):
            dd = math.atan2(math.sin(th - la[k]), math.cos(th - la[k]))
            w = strength[k] * math.exp(-(dd / (lw[k] * 2 * math.pi / nl)) ** 2)
            if w > v:
                v, kb = w, k
        return v, kb

    def R0(zz, th, r0):
        Lf = float(np.clip(0.22 * r0 + 0.18, 0.18, 0.40)) * (0.8 if cls == "chunky" else 1.25 if cls == "cedar" else 1.0)
        F0 = min(Fmax, flare / max(r0, 1e-3) - 1.0) * Fs
        return r0 * (1 + max(0.0, F0) * math.exp(-zz / Lf) * (bbB + (1 - bbB) * lobeB(th)[0]))

    def depth(th, r0):
        """buried depth of the flare at th: below the deepest point a 30 deg slope reaches (lobes at their own depth)"""
        Dm = max(R0(0.0, 2 * math.pi * i / 48, r0) for i in range(48)) * math.tan(math.radians(30))
        lv, kb = lobeB(th)
        return Dm * (1.03 + ldep[kb] * lv)

    def ug(kind, th, r0):
        """-> (r, z) of a buried ring vertex: 'mid' / 'drop' continue the flare, 'cone' steps in to trunk width"""
        d = depth(th, r0) * R.dscale; lv = lobeB(th)[0]
        if kind == "dip":
            return R0(0.0, th, r0), -0.12 * d * lv
        zz = -0.45 * d if kind == "mid" else -d
        r = R0(0.0, th, r0) + (-zz) * 0.2 * (0.3 + 0.7 * lv)
        if kind == "cone":
            return r0, -d - 0.25 * (r - r0)
        return r, zz

    def R(z, th, base_r):
        """base_r = axis radius at max(z,0)."""
        if not sp.get("ms_below"):
            return R0(max(z, 0.0), th, base_r)
        zz = max(z, 0.0)
        r0 = base_r
        F = (flare / max(r0, 1e-3) - 1.0) * math.exp(-zz / max(0.6, 0.45 * flare))
        bb = sp["buttress_base"]
        r = r0 * (1 + F * (bb + (1 - bb) * lobe(th)))
        if z < 0 and sp.get("ms_below"):   # v2.7.7: buried root ball = cone to a point at -sink (no flat disc)
            _zt = min(0.0, float(p.get("_ms_z") or 0.0))
            _d = max(0.0, _zt - z) / max(1e-3, sink + _zt)
            r *= (float(sp.get("ms_ball", 1.3)) if p.get("_ms_z") is not None else 1.0) * max(0.05, 1.0 - _d)
        elif z < 0:  # buried skirt keeps flaring outward
            r += (-z) * (0.9 + 0.4 * lobe(th))
        return r
    R.cls = cls; R.ug = ug; R.dscale = 1.0; R.R0 = R0
    if not sp.get("ms_below"):   # sink must clear the cone; auto sink grows, explicit sink squeezes the depth instead
        r0 = sk["main"].at_z(0.0)[1]
        need = max(-ug("cone", 2 * math.pi * i / 48, r0)[1] for i in range(48)) + 0.06
        if need > sink:
            if p.get("_sink_auto", True):
                p["sink_m"] = round(need, 4); p["_sink_grown_B"] = True
            else:
                R.dscale = max(0.2, (sink - 0.06) / need)
    if cls == "subtle" or sp.get("ms_below"):
        pass
    return R, nl



# ---------------------------------------------------------------------------
# v2.6.3 bark UVs: square texels, integer wraps around every ring segment
BARK_TILE_RANGE = (0.1, 10.0)   # bark_tile: world metres per vertical texture repeat
_BARK_UV = {"trunk": (1.6, 1.0), "branch": (1.6, 1.0)}   # kind -> (tile_v_m, pixel aspect H/W); set per build


def _set_use_nodes(idb):
    """v2.6.10: Blender 5.x warns that Material/World.use_nodes goes away in 6.0. Set it quietly when it exists so the
    DeprecationWarning no longer sits on top of the real error output."""
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", DeprecationWarning)
        if hasattr(idb, "use_nodes"):
            idb.use_nodes = True


def _img_hw_aspect(path):
    """H/W of a PNG/TGA from its header (None if unknown)."""
    try:
        with open(path, "rb") as fh:
            b = fh.read(32)
        if b[:8] == b"\x89PNG\r\n\x1a\n":
            w, h = int.from_bytes(b[16:20], "big"), int.from_bytes(b[20:24], "big")
        elif str(path).lower().endswith(".tga"):
            w, h = int.from_bytes(b[12:14], "little"), int.from_bytes(b[14:16], "little")
        else:
            return None
        return h / w if w > 0 and h > 0 else None
    except Exception:
        return None


BARK_WRAPS_DBH = 1.5   # v2.6.4: default bark_tile = texture tile ~1.5 whole wraps around the trunk at breast height


def default_bark_tile(r_dbh, aspect=1.0):
    """v2.6.4 size-scaled preset: tile width = DBH circumference / 1.5 (1-2 wraps on the lower trunk), bark_tile (m per
    vertical repeat) = tile width * image aspect H/W, clamped to BARK_TILE_RANGE. DBH circumference uses the trunk
    radius at 1.3 m (~1.12 * dbh_radius_frac * height_m, see r_trunk)."""
    circ = 2 * math.pi * 1.12 * float(r_dbh)
    return float(np.clip(circ / BARK_WRAPS_DBH * aspect, *BARK_TILE_RANGE))


def resolve_bark_uv(p):
    sp = p["_sp"]
    at = _img_hw_aspect(p["bark_texture"]) if p.get("bark_texture") else None
    ab = _img_hw_aspect(p["branch_texture"]) if p.get("branch_texture") else at
    if p.get("bark_tile") is None:
        bt, src = default_bark_tile(p["_r_dbh"], at or 1.0), "preset:size_scaled(dbh_circumference/1.5*aspect)"
    else:
        bt, src = float(p["bark_tile"]), "explicit"
    bt = float(np.clip(bt, *BARK_TILE_RANGE))
    p["_bark_tile"] = bt; p["_bark_tile_src"] = src
    p["_bark_aspect"] = {"trunk": at or 1.0, "branch": ab or 1.0,
                         "trunk_src": "image" if at else "default_1:1", "branch_src": "image" if ab else "default_1:1"}
    _BARK_UV["trunk"] = (bt, at or 1.0)
    _BARK_UV["branch"] = (bt, ab or 1.0)


def bark_wraps(circ, nseg, kind):
    """-> (N whole texture wraps around a ring of nseg faces, metres of length per v repeat).
    N ~ circ / tile_width (tile_width = bark_tile / aspect), snapped to a divisor of nseg so tile edges fall on
    vertices (u restarts cleanly, no seam mismatch). v repeat = (circ/N) * aspect -> texels stay square."""
    bt, asp = _BARK_UV[kind]
    tw = bt / asp
    want = max(1.0, circ / tw)
    divs = [d for d in range(1, nseg + 1) if nseg % d == 0]
    N = min(divs, key=lambda d: (abs(math.log(d / want)), d))
    return N, max(1e-4, circ / N * asp)


def wrap_u(jf, face, nseg, N):
    """local u in [0,1] of position jf (in face units) for face index `face` on a ring with N wraps."""
    per = nseg / N
    tile = int(face // per)
    return min(1.0, max(0.0, (jf - tile * per) / per))


def _perim(mb, ids):
    pts = [Vector(mb.v[i]) for i in ids]
    return sum((pts[(i + 1) % len(pts)] - pts[i]).length for i in range(len(pts)))


def ring_pts(c, R, z, th_list, base_r):
    return [Vector((c.x + R(z, th, base_r) * math.cos(th), c.y + R(z, th, base_r) * math.sin(th), z))
            for th in th_list]


def build_trunk(mb, p, sk, R, lod):
    H = sk["H"]; sink = float(p["sink_m"]); main = sk["main"]
    tu, tv = p["_sp"]["bark_tile_m"]
    nb, nt = (12, 6) if lod == 0 else (8, 4)
    if lod == 0 and not sk.get("multistem") and os.environ.get("TRUNK8", "1") != "0":   # v2.7.4 Pass B (Darcy 18:41 'Give it 8 sides'): crown trunk >= 8 sides,
        nt = max(8, 6 * int(sk["n_lead"])) if sk["fork"] else 8   # forked: each leader ring (share + 2) >= 8 sides so limbs weld
        nb = 2 * nt if 2 * nt <= 24 else nt   # lower ring must be nt or 2 x nt
    if sk.get("multistem") and lod == 0 and int(sk["n_lead"]) <= 4:   # v2.6.3: >= 8 radial sides per stem
        # (stem ring = sector + 2). 5-6 thin shrub stems (vine maple) keep the v2.6 ring (budget goes to foliage)
        nb = max(nb, 6 * int(sk["n_lead"]))
    step = 1.0 if lod == 0 else 2.2
    lead_step = (1.3 if lod == 0 else 2.8) * max(1.0, sk["n_lead"] / 2.0)
    if sk.get("multistem"):
        lead_step = 1.0 if lod == 0 else 2.5
    _nB = not p["_sp"].get("ms_below") and hasattr(R, "ug")
    zflare = [0.0, 0.2, 0.45, 0.75, 1.1, 1.5, 2.0, 2.5, 3.0] if lod == 0 else [0.0, 0.5, 1.4, 3.0]
    if _nB:
        zflare = [0.0, 0.1, 0.22, 0.38, 0.6, 0.9, 1.4, 2.1, 3.0] if lod == 0 else [0.0, 0.2, 0.5, 1.4, 3.0]
    z_end = sk["z_f"] if sk["fork"] else H - 0.35
    zl = [-sink, -0.5 * sink] + [z for z in zflare if z < z_end - 0.05]
    _ugk = {}
    if _nB:   # buried rings: (key z) -> kind; per-vertex z/r from R.ug
        _r00 = main.at_z(0.0)[1]
        _m = lambda kd: sum(R.ug(kd, 2 * math.pi * i / 24, _r00)[1] for i in range(24)) / 24
        _ugk = {round(_m("cone"), 4): "cone", round(_m("drop"), 4): "drop"}
        if lod == 0:
            _ugk[round(_m("mid"), 4)] = "mid"
        _ugk[0.0] = "dip"
        zl = [-sink] + [k for k in _ugk if k < 0] + [z for z in zflare if z < z_end - 0.05]
    _swB = None
    if sk["fork"] and not sk.get("multistem") and sk.get("_forkB"):   # step-B fork: oval -> figure-8 swell below the crotch
        _rbf = main.at_z(sk["z_f"])[1]
        _Ls = min(1.5 * 2 * _rbf, max(0.0, sk["z_f"] - 3.3))
        if _Ls > 0.2:
            _swB = (sk["z_f"] - _Ls, _Ls)
            _swz = [sk["z_f"] - _Ls * f_ for f_ in ((0.8, 0.6, 0.4, 0.2) if lod == 0 and p.get("age_class", "mature") != "young" and _mergefam(p) else (0.66, 0.33) if lod == 0 else (0.5,))]   # v2.8.1: +2 rings through the swell (LOD0)
            zl += _swz
    _msb = z_end < 0   # v2.7.6 below-ground split: only the buried root ball is shared
    if _msb:
        zl = [-sink, 0.5 * (-sink + z_end)]
    if p["_sp"].get("ms_below"):   # v2.7.7: no ring at -sink; the cap is a cone whose tip is the -sink point
        _zt = z_end if _msb else 0.0
        zl = [_zt - 0.55 * (sink + _zt), _zt - 0.25 * (sink + _zt)] + [z for z in zl if z > _zt - 1e-6 or (not _msb and z >= 0)]
    z = 3.0 + step
    while z < z_end - 0.3 * step:
        zl.append(z); z += step
    zl.append(z_end)
    if sk.get("droop_z") is not None and not sk["fork"]:   # v2.6 nodding leader: denser rings so the bend stays on the axis
        zl += [float(x) for x in np.arange(sk["droop_z"], z_end, 0.4 if lod == 0 else 0.9)]
    zl = sorted(set(round(x, 4) for x in zl))
    if _swB is not None:   # v2.8.1: no regular ring within 0.2 m of a swell ring (sliver rings folded -> inward trunk face)
        _swr = [round(x, 4) for x in _swz]
        zl = [x for x in zl if x in _swr or x >= z_end - 1e-6 or x <= 3.0 + 1e-6 or min(abs(x - y) for y in _swr) > 0.2]
    u_tiles = 1   # v2.6.3: per-segment integer wraps (bark_wraps), u local per tile
    p["_u_tiles"] = u_tiles

    rings = []  # (z, idx list, n)
    for zz in zl:
        n = nb if zz <= 3.0 + 1e-6 else nt
        c, br = main.at_z(max(zz, 0.0))
        ths = [2 * math.pi * i / n for i in range(n)]
        if zz > 3.0 + 1e-6:
            rr = lambda z_, th, b: b
        else:
            rr = R
        pts = ring_pts(c, rr, zz, ths, br) if zz >= 0 or not _nB else None
        if _nB and round(zz, 4) in _ugk:
            kd = _ugk[round(zz, 4)]
            pts = []
            for th in ths:
                r_, z_ = R.ug(kd, th, br)
                pts.append(Vector((c.x + r_ * math.cos(th), c.y + r_ * math.sin(th), z_)))
        elif pts is None:   # bottom ring (-sink): straight down at trunk width
            pts = [Vector((c.x + br * math.cos(th), c.y + br * math.sin(th), zz)) for th in ths]
        if _nB and R.cls == "cedar" and n == nb and lod == 0 and zz < 2.6:   # fluting: alternate vertices pushed in
            fz = max(0.0, 1.0 - max(zz, 0.0) / 2.6) ** 1.3
            for i_ in range(1, n, 2):
                q = pts[i_]; dv = Vector((q.x - c.x, q.y - c.y, 0)) * (0.13 * fz)
                pts[i_] = q - dv
        if _swB is not None and _swB[0] - 1e-6 <= zz <= sk["z_f"] + 1e-6:
            t_ = (zz - _swB[0]) / _swB[1]
            angs = [ld["ang"] for ld in sk["leaders"]]
            for i_, th in enumerate(ths):
                lob = max(max(0.0, math.cos(th - a_)) for a_ in angs)
                sc = 1 + 0.30 * t_ * lob ** 2 - 0.22 * t_ ** 2 * (1 - lob) ** 3
                q = pts[i_]; pts[i_] = Vector((c.x + (q.x - c.x) * sc, c.y + (q.y - c.y) * sc, q.z))
        rings.append((zz, [mb.add_v(q) for q in pts], n))
    mb._rings = rings   # v2.7.0: ring metadata for the bark-moss band (no output change)
    mb._lead = []       # v2.7.2: per-leader (rings, centres) for the bark-moss band on forked stems (no output change)

    # v2.6.3: v accumulated ring by ring at the segment's own square-texel rate
    perims = [_perim(mb, ids) for _, ids, _ in rings]
    vring = {rings[0][0]: 0.0}
    seg = []
    # v2.6.4: ONE wrap count per side-count section (flare + lower trunk / upper trunk). v2.6.3 picked N per segment,
    # so on the flare N stepped 8->6->5 and the tile width jumped -> hard horizontal seams. With N fixed the tile width
    # follows the circumference smoothly and v (rate = local circumference/N * aspect) stays square and continuous.
    def _secN(nsides):
        ks = [k for k, (zz_, _, n_) in enumerate(rings) if n_ == nsides and zz_ >= 0.0]
        if not ks:
            ks = [k for k, (_, _, n_) in enumerate(rings) if n_ == nsides]
        kref = min(ks, key=lambda k: abs(rings[k][0] - 1.3))   # breast height (or the section's nearest ring)
        return bark_wraps(perims[kref], nsides, "trunk")[0]
    secN = {}
    for _, _, n_ in rings:
        if n_ not in secN:
            secN[n_] = _secN(n_)
    if nb in secN and nt in secN and nt % secN[nb] == 0:
        secN[nt] = secN[nb]   # keep the same wraps across the side-count change when it divides the upper ring
    asp_t = _BARK_UV["trunk"][1]
    for k in range(len(rings) - 1):
        (za, _, na), (zb, _, nbb) = rings[k], rings[k + 1]
        N = secN[min(na, nbb)]
        vrep = max(1e-4, 0.5 * (perims[k] + perims[k + 1]) / N * asp_t)
        seg.append(N)
        vring[zb] = vring[za] + (zb - za) / vrep
    zt_, _, nt_ = rings[-1]
    Ntop = secN[nt_]; vrep_top = max(1e-4, perims[-1] / Ntop * asp_t)
    p["_trunk_wraps"] = [min(seg), max(seg)] if seg else [1, 1]

    def v_of(z):
        if z in vring:
            return vring[z]
        return vring[zt_] + (z - zt_) / vrep_top   # above the top ring (tip / leaders: overridden below)

    def bridge(A, za, B, zb, na, nbb, N):
        if na == nbb:
            for i in range(na):
                i2 = (i + 1) % na
                u0, u1 = wrap_u(i, i, na, N), wrap_u(i + 1, i, na, N)
                mb.face([A[i], A[i2], B[i2], B[i]], [(u0, v_of(za)), (u1, v_of(za)), (u1, v_of(zb)), (u0, v_of(zb))], 0)
        elif na == 2 * nbb:
            for j in range(nbb):
                a0, a1, a2 = A[2 * j], A[2 * j + 1], A[(2 * j + 2) % na]
                b0, b1 = B[j], B[(j + 1) % nbb]
                u0, um, u1 = wrap_u(j, j, nbb, N), wrap_u(j + 0.5, j, nbb, N), wrap_u(j + 1, j, nbb, N)
                va, vb = v_of(za), v_of(zb)
                mb.face([a0, a1, b0], [(u0, va), (um, va), (u0, vb)], 0)
                mb.face([a1, a2, b1], [(um, va), (u1, va), (u1, vb)], 0)
                mb.face([a1, b1, b0], [(um, va), (u1, vb), (u0, vb)], 0)
        else:
            raise RuntimeError("ring mismatch")

    for k in range(len(rings) - 1):
        za, A, na = rings[k]; zb, B, nbb = rings[k + 1]
        c0_, c1_ = main.at_z(max(za, 0.0))[0], main.at_z(max(zb, 0.0))[0]
        mb.cur_ax = (Vector((c0_.x, c0_.y, za)), Vector((c1_.x, c1_.y, zb)), "trunk")
        bridge(A, za, B, zb, na, nbb, seg[k])
    # bottom cap (buried; closes the skirt)
    z0, A0, n0 = rings[0]
    cb = mb.add_v((0, 0, -sink))
    mb.cur_ax = None   # buried cap: not a stem side face
    for i in range(n0):
        # v2.6.4: flat-shaded so its downward normal is not averaged into the bottom flare ring (dark skirt band)
        mb.face([A0[(i + 1) % n0], A0[i], cb], [(0, 0), (0, 0), (0, 0)], 0, False)

    zt, AT, ntop = rings[-1]
    if not sk["fork"]:
        tip = mb.add_v(main.at_z(H)[0])
        mb.cur_ax = (main.at_z(zt)[0].copy(), main.at_z(H)[0].copy(), "trunk_tip")
        for i in range(ntop):
            u0, u1 = wrap_u(i, i, ntop, Ntop), wrap_u(i + 1, i, ntop, Ntop)
            mb.face([AT[i], AT[(i + 1) % ntop], tip], [(u0, v_of(zt)), (u1, v_of(zt)), ((u0 + u1) / 2, v_of(H))], 0)
        mb.cur_ax = None
        return
    # ---- continuous fork: split the top ring into sectors + shared crotch vertex ----
    nlead = sk["n_lead"]
    cfork, rbf = main.at_z(zt)
    if p["_sp"].get("ms_below") and p.get("_ms_z") is not None:   # v2.7.8: buried split - crotch sits just above the split ring, below the stems' ground rings
        crotch = mb.add_v(Vector((cfork.x, cfork.y, min(zt + 0.35 * rbf, zt + 0.5 * (0.0 - zt)))))   # (main.at_z clamps to z>=0, so the old crotch poked up through the z=0 rings -> inward faces)
    else:
        crotch = mb.add_v(cfork + Vector((0, 0, (OAKOG_CROTCH if sk.get("_oakog") else (0.8 if (lod == 0 and p.get("age_class", "mature") != "young" and _mergefam(p)) else 0.5) if sk.get("_forkB") else 0.35) * rbf)))
    sizes = [ntop // nlead + (1 if j < ntop % nlead else 0) for j in range(nlead)]
    a0 = sk["leaders"][0]["ang"] % (2 * math.pi)
    sec_off = int(round(a0 / (2 * math.pi) * ntop - sizes[0] / 2)) % ntop
    starts = [sec_off + sum(sizes[:j]) for j in range(nlead)]
    _lds = list(sk["leaders"])
    if sk.get("_oakog") and nlead >= 2:   # v2.8.17: each OG limb takes the top-ring sector it actually leaves through (sorted by the
        _az = []                           # limb's azimuth 1 m above the fork, boundaries half-way between limbs); a sector picked by list
        for ld in _lds:                    # order sent a limb out across the trunk top -> folded crotch faces
            q_ = ld["axis"].at_z(zt + 1.0)[0] - cfork
            _az.append(math.atan2(q_.y, q_.x) % (2 * math.pi))
        _ord = sorted(range(nlead), key=lambda j: _az[j]); _lds = [_lds[j] for j in _ord]; _as = [_az[j] for j in _ord]
        _bd = []
        for k in range(nlead):
            a_, b_ = _as[k], _as[(k + 1) % nlead] + (2 * math.pi if k == nlead - 1 else 0.0)
            _bd.append(int(round(0.5 * (a_ + b_) / (2 * math.pi) * ntop)))
        _st0 = [_bd[k - 1] - (ntop if k == 0 else 0) for k in range(nlead)]
        sizes = [max(2, _bd[k] - _st0[k]) for k in range(nlead)]
        while sum(sizes) > ntop:
            sizes[sizes.index(max(sizes))] -= 1
        while sum(sizes) < ntop:
            sizes[sizes.index(min(sizes))] += 1
        starts = [(_st0[0] + sum(sizes[:j])) % ntop for j in range(nlead)]
    for j, ld in enumerate(_lds):
        per = sizes[j]
        idx = [(starts[j] + q) % ntop for q in range(per + 1)]
        base = [AT[i] for i in idx] + [crotch]
        # v2.6.4: leader/stem UVs use the same per-segment rule as the trunk (whole wraps from the segment's own
        # perimeter, u by arc length so uneven crotch rings do not stretch, v rate from that segment -> square texels)
        ax = ld["axis"]
        m = len(base)
        bco = [Vector(mb.v[i]) for i in base]
        bc = sum(bco, Vector()) / m
        zz = list(np.arange(zt + lead_step, ld["top"] - 0.4, lead_step)) + [ld["top"] - 0.35]
        if _msb:   # v2.7.6: rings at/above ground carry each stem's own root flare
            zz = [0.0, 0.2, 0.5] + [x for x in np.arange(1.0, ld["top"] - 0.4, lead_step)] + [ld["top"] - 0.35]
        _soft = bool(sk.get("_forkB")) and lod == 0 and not _msb and p.get("age_class", "mature") != "young" and _mergefam(p)   # v2.8.1: soft groove at the crotch: 2 close rings + distance-based rounding
        if _soft:
            _z1 = [zt + 0.95 * rbf, zt + 1.5 * rbf]
            zz = [z_ for z_ in _z1 if z_ < zz[0] - 0.15 * rbf] + zz
        if sk.get("_oakog") and len(zz) > 1:   # v2.8.17: low-spreading OG oak leaders run near-flat at the start -> rings by height
            _zr = [zt]                          # were metres apart along the limb and the long chord folded faces inward; add rings
            _st = 0.55 * lead_step if lod == 0 else min(lead_step, 3.0)   # so ring centres are <= step apart in 3D (from the crotch up)
            for z_n in zz:
                za = _zr[-1]; ca = ax.at_z(za)[0]; cb = ax.at_z(z_n)[0]
                ns = int(math.ceil((cb - ca).length / _st))
                for i_ in range(1, ns):
                    _zr.append(za + (z_n - za) * i_ / ns)
                _zr.append(z_n)
            zz = _zr[1:]
        if os.environ.get("NRMDBG") and sk.get("_oakog"):
            print("LEADDBG", lod, round(zt, 2), [round(x, 2) for x in zz], [tuple(round(c_, 2) for c_ in q_) for q_ in ax.p])
        lrings = [base]; lcent = [bc]
        ang0 = None; _pa = None
        _lptf = bool(p["_sp"].get("lead_ptf")) or (p["family"] not in _CONIFER_FAM and not _frozen269(p))   # v2.8.1: maple twist fix on every (unfrozen) broadleaf
        for k, zk in enumerate(zz):
            c, rr = ax.at_z(zk)
            if _msb and zk < 1.5:
                rr = rr * (1.0 + float(p["_sp"].get("ms_flare", 0.35)) * math.exp(-max(zk, 0.0) / 0.35))
            t_, _ = ax.at_z(zk + 0.3)
            tan = (t_ - c).normalized() if (t_ - c).length > 1e-6 else Vector((0, 0, 1))
            if sk.get("_oakog"):   # v2.8.17: curved OG leaders: ring plane from a wide centred window (>= 2 radii) so neighbouring
                _h = max(0.5, 2.0 * rr)   # rings turn smoothly; the 0.3 m look-ahead jumped at polyline joints and folded the inner bend
                _tv = ax.at_z(zk + _h)[0] - ax.at_z(max(zt, zk - _h))[0]
                if _tv.length > 1e-6:
                    tan = _tv.normalized()
                _w = min(1.0, max(0.0, (zk - zt) / (2.5 * rbf)))   # rings near the crotch stay close to level (collar rising out of the trunk)
                tan = (Vector((0, 0, 1)) * (1 - _w) + tan * _w).normalized()
            a, b = frame(tan)
            if _lptf and _pa is not None:   # v2.7.6 maple: parallel-transported ring frame (frame() flips its reference
                _a2 = _pa - tan * _pa.dot(tan)  # axis at |tan.z| = 0.9 -> the ring start jumped -> twisted bark UVs)
                if _a2.length > 1e-6:
                    a = _a2.normalized(); b = a.cross(tan).normalized()
            _pa = a
            pts = []
            blend = min(1.0, (k + 1) / 2.0) if not _soft else min(1.0, max(0.0, (zk - zt) / (2.2 * rbf))) ** 0.7
            for q in range(m):
                dv = bco[q] - bc
                dv = dv - tan * dv.dot(tan)
                ab = math.atan2(dv.dot(b), dv.dot(a))
                if ang0 is None:
                    ang0 = ab
                # v2.6.4: frame() is left-handed (a x b = -tan), so the base ring (CCW about the stem) runs towards
                # DEcreasing angle; v2.6.3 used +, which reversed the rings above the crotch -> twisted, inward faces
                au = ang0 - 2 * math.pi * q / m
                ang = ab + blend * math.atan2(math.sin(au - ab), math.cos(au - ab))
                pts.append(c + (a * math.cos(ang) + b * math.sin(ang)) * rr)
            if sk.get("_oakog"):   # v2.8.17: keep each OG leader ring wound like the ring below and matched with the least twist
                _pv = [Vector(mb.v[i]) for i in lrings[-1]]   # (curved, low-spreading leaders could flip or half-turn a ring -> inward faces)
                def _nw(P):
                    n_ = Vector((0, 0, 0)); cc = sum(P, Vector()) / len(P)
                    for i_ in range(len(P)):
                        n_ += (P[i_] - cc).cross(P[(i_ + 1) % len(P)] - cc)
                    return n_
                if _nw(_pv).dot(_nw(pts)) < 0:
                    pts = pts[::-1]
                _bs = min(range(m), key=lambda s_: sum(((pts[(q + s_) % m] - c) - (_pv[q] - lcent[-1])).length_squared for q in range(m)))
                pts = pts[_bs:] + pts[:_bs]
            lrings.append([mb.add_v(x) for x in pts]); lcent.append(c)
        tipc = ax.at_z(ld["top"])[0]
        tip = mb.add_v(tipc)
        lper = [_perim(mb, ids) for ids in lrings]
        mb._lead.append((lrings, [Vector(c_) for c_ in lcent]))
        NL = bark_wraps(lper[min(1, len(lper) - 1)], m, "trunk")[0]   # v2.6.4: one wrap count per stem (no seams)
        v = v_of(zt)
        _du = 0.0
        if lod == 0 and os.environ.get("FORK_UVALIGN", "1") != "0":   # v2.8.2: leader bark u continues the trunk's top-ring u (no texture rim at the fork ring)
            _du = wrap_u(idx[0], idx[0], ntop, seg[-1] if seg else Ntop) - _arc_u(mb, lrings[0], NL)[0][0]
        for k in range(len(lrings) - 1):
            A, B = lrings[k], lrings[k + 1]
            ceff = 0.5 * (lper[k] + lper[k + 1])   # same rule as the trunk: segment mean perimeter
            N = NL; vrep = max(1e-4, ceff / N * asp_t)
            ua, ub = _arc_u(mb, A, N), _arc_u(mb, B, N)
            if _du:
                ua = [(x + _du, y + _du) for x, y in ua]; ub = [(x + _du, y + _du) for x, y in ub]
            v1 = v + (lcent[k + 1] - lcent[k]).length / vrep
            mb.cur_ax = (lcent[k].copy(), lcent[k + 1].copy(), "leader")
            for q in range(m):
                q2 = (q + 1) % m
                mb.face([A[q], A[q2], B[q2], B[q]],
                        [(ua[q][0], v), (ua[q][1], v), (ub[q][1], v1), (ub[q][0], v1)], 0)
            v = v1
        A = lrings[-1]
        N = NL; vrep = max(1e-4, lper[-1] / N * asp_t)
        ua = [(x + _du, y + _du) for x, y in _arc_u(mb, A, N)]
        vt = v + (tipc - lcent[-1]).length / vrep
        mb.cur_ax = (lcent[-1].copy(), tipc.copy(), "leader_tip")
        for q in range(m):
            mb.face([A[q], A[(q + 1) % m], tip],
                    [(ua[q][0], v), (ua[q][1], v), (0.5 * (ua[q][0] + ua[q][1]), vt)], 0)
        mb.cur_ax = None


def _arc_u(mb, ids, N):
    """v2.6.4: per edge (u_start, u_end) for a ring loop with N whole wraps; tile edges on vertices (multiples of
    len/N); inside a tile u follows arc length, so uneven rings (sector + crotch) keep square texels."""
    m = len(ids); per = m // N
    pts = [Vector(mb.v[i]) for i in ids]
    e = [(pts[(q + 1) % m] - pts[q]).length for q in range(m)]
    out = []
    for t in range(N):
        seg = e[t * per:(t + 1) * per]; tot = max(1e-9, sum(seg)); acc = 0.0
        for x in seg:
            out.append((acc / tot, min(1.0, (acc + x) / tot))); acc += x
    out[-1] = (out[-1][0], 1.0)
    return out


FORK_PHI_SPREAD = 2.9              # v2.6.4: +-rad around each fork leader's outward azimuth for its limbs
TWIG_BUDGET_SHARE = 0.20           # v2.5.2: max share of the LOD0 tri budget spent on twig tubes
TWIG_TUBE_KEEP = 0.5               # v2.8.9 twig-spray layout: share of the twig-tube allowance kept (the atlas draws the twig)
TWIG_TUBE_KEEP_BIG = float(os.environ.get("TWIG_TUBE_KEEP_BIG", "0.25"))   # v2.8.10 big-leaf atlas (twig_size_afrac set): fewer twig tubes still, their tris become leaf cards
TWIG_LEAF_FLOOR = float(os.environ.get("TWIG_LEAF_FLOOR", "0.35"))   # v2.8.12: min drawn leaf = this x twig_leaf_m on small trees (0 = off)
TWIG_FLOOR_POW = float(os.environ.get("TWIG_FLOOR_POW", "1.5"))     # card count / r^pow when the floor kicks in (2 = same leaf area; 1.5 = a bit fuller)
# v2.8.13 (Darcy Nov 21 11 PM "garry oaks need fixing ... most trees could be a little fuller"): twig-spray species only
WOOD_V2813 = os.environ.get("WOOD_V2813", "1") != "0"          # off switch for all of the v2.8.13 wood/foliage changes
WOOD_V2815 = os.environ.get("WOOD_V2815", "1") != "0"          # v2.8.15: young fullness budget 5500-8000, LOD1 match (off switch)
LOD1_TONE_MATCH = os.environ.get("LOD1_TONE_MATCH", "1") != "0"
LOD1_MATCH_TOL = float(os.environ.get("LOD1_MATCH_TOL", "5.0"))   # pass when LOD1 side and top leaf coverage are within this many points of LOD0
WOOD_CAP_FRAC = float(os.environ.get("WOOD_CAP_FRAC", "0.42"))  # max LOD0 wood share (trunk + limbs + twigs); species key wood_cap_frac
WOOD_SLIM_SS = [0.0, 0.15, 0.33, 0.50, 0.66, 0.83, 1.0]        # limb ring stations (was 10 -> 6 segments: a third of the limb tris to leaves)
LIMB_END_TWIG = float(os.environ.get("LIMB_END_TWIG", "0.82"))  # limb tips stop inside the leaf clusters (atlas draws the fine twigs)
_SLIM = [False]
YOUNG_FULL_TRIS = int(os.environ.get("YOUNG_FULL_TRIS", "8000"))   # v2.8.15: young LOD0 at leaf fullness 1.0 (never above the requested budget)
YOUNG_AREA_POW = float(os.environ.get("YOUNG_AREA_POW", "1.0"))   # v2.8.15: young leaf area x (LOD0 budget / 5,500)^this
YOUNG_FLOOR_DROP = float(os.environ.get("YOUNG_FLOOR_DROP", "0.15"))   # v2.8.15: young leaf-size floor x (1 - this x fullness) -> more, smaller cards
YOUNG_LOD0_CAP = int(os.environ.get("YOUNG_LOD0_CAP", "5500"))   # v2.8.14: young twig-spray broadleaf LOD0 tri cap (LOD1 unchanged)
YOUNG_LIMB_KEEP = float(os.environ.get("YOUNG_LIMB_KEEP", "1.0"))   # v2.8.14: extra young limb trim off by default (A/B: keeping 60% or 85% of limb wood cost 0.3-8 pts side coverage; twig tubes and the wood cap already scale with the 5500 budget)
LEAF_AREA_BOOST = float(os.environ.get("LEAF_AREA_BOOST", "1.5"))   # v2.8.13 leaf area per LOD0 card x this (cards grow until the leaf cap binds)
TWIG_LIMB_CARDS = 0.35             # v2.8.9 twig-spray layout: card share kept on fat outer limbs (as the oak), covers limb ends
TWIG_YAW_DEG = 35.0                # v2.8.9 twig-spray layout: random card yaw about world Z
TUBE_SS = [0.0, 0.33, 0.66, 1.0]   # ring stations of limb/stub/snag tubes
TWIG_SS = [0.0, 1.0]               # v2.5.2 twig tubes: 1 straight segment, 3 sides (6 tris)


def built_path(lb):
    """v2.5.2: piecewise-linear path through the tube ring centres, i.e. the axis of the geometry actually built.
    Foliage anchors are taken on this (not on the smooth design curve P), so cards sit on the visible wood."""
    ss = TWIG_SS if lb.get("twig") else (WOOD_SLIM_SS if lb.get("_follow") else TUBE_SS)   # v2.8.16: oak shell-arc limbs keep their curve
    pts = [lb["P"](s) for s in ss]
    if lb.get("_root_w") is not None and lb.get("twig"):   # v2.8.4 redcedar: twig tube root moved into the wood
        pts[0] = lb["_root_w"]
    if lb.get("limb_end") and not lb.get("twig"):
        pts[-1] = pts[-2].lerp(pts[-1], float(lb["limb_end"]))

    def Pw(s, ss=ss, pts=pts):
        s = min(1.0, max(0.0, s))
        for k in range(len(ss) - 1):
            if s <= ss[k + 1] or k == len(ss) - 2:
                f = (s - ss[k]) / (ss[k + 1] - ss[k])
                return pts[k].lerp(pts[k + 1], f)
    return Pw


# v2.6.10 slope ground clearance (conifers). Worst-case placement: terrain plane at SLOPE_DEG through the uphill edge of the
# root flare (z = (u.xy + flare_r) * tan(slope)); every foliage vertex must stay >= SLOPE_MARGIN above it and >= FOLIAGE_FLOOR
# above the base (z=0). The LOD0 trunk sink is unchanged; it is the downhill side.
SLOPE_DEG = 30.0
SLOPE_MARGIN = 0.05
SLOPE_HANG = 0.35        # extra wood clearance above the cone; cards still under it swing up about their pivot (8-88 deg),
                         # else shrink about the pivot (k >= 0.15), else are dropped (counted in the manifest)
FOLIAGE_FLOOR = 0.5
REDCEDAR_TIP_HIDE = 0.30   # v2.6.10: redcedar mature/old twig wood ends this fraction of the outermost card length past its pivot
FROZEN_FIRS = ("douglas_fir", "grand_fir", "subalpine_fir", "pacific_silver_fir", "sitka_spruce", "engelmann_spruce", "ponderosa_pine", "lodgepole_pine", "shore_pine")   # v2.6.10: Darcy approved fir, spruce + pine shapes
FROZEN_V269 = FROZEN_FIRS + ("vine_maple", "paper_birch", "trembling_aspen")   # v2.6.10: approved shapes, LOD0/1/2 hash-identical to v2.6.9 (no root connectors)
FROZEN_V269_AGES = {"garry_oak": ("young", "mature"), "black_cottonwood": ("young", "mature"), "red_alder": ("young", "mature")}
_TREJ = [False]   # alder old only   # v2.6.10: oak old keeps only the branch-base rooting fix


def _frozen269(p):
    sp = p.get("species")
    return sp in FROZEN_V269 or str(p.get("age_class")) in FROZEN_V269_AGES.get(sp, ())


_SLOPE_FORCE = [None]   # None = by family; False/True = forced (frozen firs: v2.6.9 build first, slope fit only if it fails)
_SLOPE = [False, 0.0, 0.35]    # [active, flare radius, wood hang allowance (adaptive per tree)]


def slope_floor(x, y, extra=0.0):
    """v2.6.10: minimum z for foliage at horizontal (x, y): max(FOLIAGE_FLOOR, (r + flare_r) * tan(SLOPE_DEG) + SLOPE_MARGIN) + extra."""
    r = math.hypot(x, y)
    return max(FOLIAGE_FLOOR, (r + _SLOPE[1]) * math.tan(math.radians(SLOPE_DEG)) + SLOPE_MARGIN) + extra


def slope_violation(mb, leaf_mat=1):
    """v2.6.10: max depth (m) of any foliage vertex under slope_floor (<= 0: clear)."""
    w = -1e9
    for f, m in zip(mb.f, mb.mat):
        if m == leaf_mat:
            for i in f:
                v = mb.v[i]; w = max(w, slope_floor(v[0], v[1]) - v[2])
    return w


def shrink_to_slope(mb, anchors, vids_list, kmin=0.15):
    """v2.6.10: cards with a vertex under slope_floor shrink about their attach pivot (stay attached) until clear;
    cards whose pivot is under the floor, or that would need k < kmin, are left for drop_below_slope. Returns count shrunk."""
    if not _SLOPE[0]:
        return 0
    n = 0
    for a, vids in zip(anchors, vids_list):
        if not any(mb.v[i][2] < slope_floor(mb.v[i][0], mb.v[i][1]) for i in vids):
            continue
        a = Vector(a)
        if a.z < slope_floor(a.x, a.y) + 0.01:
            continue
        orig = [Vector(mb.v[i]) for i in vids]
        _g = sum(orig, Vector()) / len(orig) - a; _ax = _g.cross(Vector((0, 0, 1)))
        _rot = None
        if _ax.length > 1e-6:   # first choice: swing the card up about its pivot (keeps size + attachment)
            for _deg in range(8, 92, 8):
                _R = Matrix.Rotation(math.radians(_deg), 3, _ax.normalized())
                if all((a + _R @ (o - a)).z >= slope_floor(*(a + _R @ (o - a))[:2]) for o in orig):
                    _rot = _R; break
        if _rot is not None:
            for i, o in zip(vids, orig):
                mb.v[i] = tuple(a + _rot @ (o - a))
            _vs = set(vids)
            for j, f in enumerate(mb.f):
                if mb.ln[j] is not None and f[0] in _vs:
                    mb.ln[j] = tuple(_rot @ Vector(mb.ln[j]))
            n += 1
            continue

        def ok(k):
            for o in orig:
                q = a + (o - a) * k
                if q.z < slope_floor(q.x, q.y):
                    return False
            return True
        lo, hi = 0.0, 1.0
        for _ in range(14):
            mid = 0.5 * (lo + hi)
            lo, hi = (mid, hi) if ok(mid) else (lo, mid)
        if lo < kmin:
            continue
        for i, o in zip(vids, orig):
            mb.v[i] = tuple(a + (o - a) * lo)
        n += 1
    return n


def drop_below_slope(mb, leaf_mat=1):
    """v2.6.10: delete foliage faces with any vertex under slope_floor (last resort after the skeleton clamp). Returns count."""
    if not _SLOPE[0]:
        return 0
    keep = []
    for j, (f, m) in enumerate(zip(mb.f, mb.mat)):
        if m == leaf_mat and any(mb.v[i][2] < slope_floor(mb.v[i][0], mb.v[i][1]) for i in f):
            continue
        keep.append(j)
    n = len(mb.f) - len(keep)
    if n:
        mb._remap = {old: new for new, old in enumerate(keep)}
        for k in ("f", "uv", "mat", "smooth", "ln", "fax"):
            L = getattr(mb, k); setattr(mb, k, [L[j] for j in keep])
    return n


def slope_clearance(obj_or_mb, flare_r, leaf_mat=1):
    """v2.6.10 check: worst foliage burial (m) under a terrain plane through the uphill flare edge at 15/30 deg (72 azimuths),
    and the lowest foliage z. Works on an MB."""
    V = np.array([obj_or_mb.v[i] for f, m in zip(obj_or_mb.f, obj_or_mb.mat) if m == leaf_mat for i in f]) if any(m == leaf_mat for m in obj_or_mb.mat) else np.zeros((0, 3))
    if not len(V):
        return {"foliage_z_min_m": None, "bury_15_m": 0.0, "bury_30_m": 0.0}
    out = {"foliage_z_min_m": round(float(V[:, 2].min()), 3)}
    for th in (15, 30):
        t = math.tan(math.radians(th)); w = -1e9
        for a in np.linspace(0, 2 * math.pi, 72, endpoint=False):
            w = max(w, float(((V[:, 0] * math.cos(a) + V[:, 1] * math.sin(a) + flare_r) * t - V[:, 2]).max()))
        out["bury_%d_m" % th] = round(max(0.0, w), 3); out["min_clear_%d_m" % th] = round(-w, 3)
    return out


_BLFIX = [False]   # v2.6.9: broadleaf (not Garry oak) limb fixes: parallel-transport frames, spline rings, rooted/no-cross limbs, no spikes


def _vax_query(mb, p, tan):
    """v2.7.4 Pass A: (v, seam_dir) of the nearest already-built bark axis segment at point p, or None.
    Built incrementally from per-face axes (mb.fax) + loop UVs, so it works for trunk, leaders and tubes."""
    st = getattr(mb, "_vax", None)
    if st is None:
        st = mb._vax = {"n": 0, "ax": {}, "order": []}
    ax = st["ax"]
    for fi in range(st["n"], len(mb.f)):
        a_ = mb.fax[fi]
        if mb.mat[fi] != 0 or a_ is None or len(mb.f[fi]) != 4:
            continue
        e = ax.get(id(a_))
        if e is None:
            e = ax[id(a_)] = [a_[0], a_[1], 1e9, -1e9, 9.0, None]; st["order"].append(e)
        for vi, (u_, v_) in zip(mb.f[fi], mb.uv[fi]):
            e[2] = min(e[2], v_); e[3] = max(e[3], v_)
            if u_ < e[4] - 1e-9:
                e[4] = u_; e[5] = vi
    st["n"] = len(mb.f)
    best = None
    for e in st["order"]:
        d = e[1] - e[0]; L2 = d.length_squared
        t = 0.0 if L2 < 1e-12 else max(0.0, min(1.0, (p - e[0]).dot(d) / L2))
        dd = (p - (e[0] + d * t)).length
        if best is None or dd < best[0]:
            best = (dd, e, t)
    if best is None or best[0] > 1.5:
        return None
    _, e, t = best
    v = e[2] + (e[3] - e[2]) * t
    sd = None
    if e[5] is not None:
        d = e[1] - e[0]
        q = Vector(mb.v[e[5]]); c = e[0] + d * (0.0 if d.length_squared < 1e-12 else max(0.0, min(1.0, (q - e[0]).dot(d) / d.length_squared)))
        sd = q - c
    return v, sd, (sd.length if sd is not None else None), e


_OAKCROWN = os.environ.get("OAKCROWN", "1") != "0"   # v2.7.5: OAKCROWN=0 -> v2.7.4 oak crown (no height weighting, 20% twig share)
_UVFIX = os.environ.get("UVFIX", "1") != "0"   # v2.7.4 Pass A: UVFIX=0 -> v2.7.3 tube UVs (measure only)
_UVSTAT = {"tubes": 0, "parented": 0, "jumps_m": []}


def _uvstat_print():
    import json as _j
    _jm = sorted(_UVSTAT["jumps_m"])
    _q = lambda f: round(_jm[min(len(_jm) - 1, int(f * len(_jm)))], 4) if _jm else 0.0
    print("@@WELD@@" + _j.dumps(_WSTAT), flush=True)
    print("@@UVSTAT@@" + _j.dumps({"uvfix": _UVFIX, "tubes": _UVSTAT["tubes"], "parented": _UVSTAT["parented"],
                                    "jump_m_median": _q(0.5), "jump_m_p95": _q(0.95), "jump_m_max": round(_jm[-1], 4) if _jm else 0.0}), flush=True)


import atexit as _atexit
_atexit.register(_uvstat_print)


def _tube(mb, pts, rads, n, ptf=False, ring0=None):
    _pq = _vax_query(mb, pts[0], pts[1] - pts[0])
    rings = []
    m = len(pts)
    _pa = None
    for k, (c, r) in enumerate(zip(pts, rads)):
        tan = (pts[min(k + 1, m - 1)] - pts[max(k - 1, 0)]).normalized()
        if ptf and _pa is not None:   # v2.6.9: rotation-minimising frame (no candy-cane roll of rings / bark U)
            a = (_pa - tan * _pa.dot(tan))
            a = a.normalized() if a.length > 1e-8 else frame(tan)[0]
            b = a.cross(tan).normalized()   # same handedness as frame(): b = a x t
        else:
            a, b = frame(tan)
        _pa = a
        if k == 0 and ring0 is not None:   # v2.7.4 Pass B weld: first ring = the trunk opening's verts
            rings.append(list(ring0)); continue
        rings.append([mb.add_v(c + (a * math.cos(2 * math.pi * i / n + 0.785) + b * math.sin(2 * math.pi * i / n + 0.785)) * r) for i in range(n)])
    kind = "branch" if _BARK_UV.get("_atlas") else "trunk"
    v0 = 0.0; i0 = 0
    _UVSTAT["tubes"] += 1
    _pv = None if _pq is None else float(_pq[0])
    if not _UVFIX:
        _pq = None
    if _pq is not None:   # v2.7.4: start at the parent's V, seam on the ring vertex nearest the parent's seam direction
        _UVSTAT["parented"] += 1
        v0 = float(_pq[0])
        if _pq[1] is not None:
            t0 = (pts[1] - pts[0]).normalized() if (pts[1] - pts[0]).length > 1e-9 else Vector((0, 0, 1))
            sd = _pq[1] - t0 * _pq[1].dot(t0)
            if sd.length > 1e-9:
                i0 = max(range(n), key=lambda i: (Vector(mb.v[rings[0][i]]) - pts[0]).dot(sd))
    for k in range(m - 1):
        A, B = rings[k], rings[k + 1]
        circ = n * 2 * math.sin(math.pi / n) * 0.5 * (rads[k] + rads[k + 1])   # v2.6.3: polygon perimeter
        if k == 0:   # v2.6.4: one wrap count per tube
            N = bark_wraps(circ, n, kind)[0]
        vrep = max(1e-4, circ / N * _BARK_UV[kind][1])
        if k == 0 and _pv is not None:   # fork V jump in metres of bark (0 = continuous)
            _UVSTAT["jumps_m"].append(abs(v0 - _pv) * vrep)
        v1 = v0 + (pts[k + 1] - pts[k]).length / vrep
        mb.cur_ax = (pts[k].copy(), pts[k + 1].copy(), "tube")
        for i in range(n):
            i2 = (i + 1) % n
            j = (i - i0) % n   # v2.7.4: u counted from the aligned seam vertex; u=1 closes the seam (split loop UVs)
            ua, ub = wrap_u(j, j, n, N), wrap_u(j + 1, j, n, N)
            # v2.6.4: wound outward (frame() rings run clockwise about the tube axis; v2.6.3 faces pointed inward)
            mb.face([A[i], B[i], B[i2], A[i2]], [(ua, v0), (ua, v1), (ub, v1), (ub, v0)], 0)
        v0 = v1
    if ptf:   # v2.6.9 broadleaf: rounded tip cap (no open/flat cut end)
        _t = (pts[-1] - pts[-2]).normalized(); _tip = mb.add_v(pts[-1] + _t * rads[-1] * 0.9)
        mb.cur_ax = (pts[-2].copy(), pts[-1] + _t * rads[-1], "tube")
        E_ = rings[-1]
        for i in range(n):
            i2 = (i + 1) % n
            j = (i - i0) % n
            ua = wrap_u(j, j, n, N); ub = wrap_u(j + 1, j, n, N)
            mb.face([E_[i], _tip, E_[i2]], [(ua, v0), (0.5 * (ua + ub), v0 + 0.05), (ub, v0)], 0)
    mb.cur_ax = None


def _seg_dist(p1, q1, p2, q2):
    d1 = q1 - p1; d2 = q2 - p2; r = p1 - p2; a = d1.dot(d1); e = d2.dot(d2); f = d2.dot(r)
    if a < 1e-12 and e < 1e-12:
        return (p1 - p2).length
    if a < 1e-12:
        s_, t_ = 0.0, min(1.0, max(0.0, f / e))
    else:
        c_ = d1.dot(r)
        if e < 1e-12:
            t_, s_ = 0.0, min(1.0, max(0.0, -c_ / a))
        else:
            b_ = d1.dot(d2); den = a * e - b_ * b_
            s_ = min(1.0, max(0.0, (b_ * f - c_ * e) / den)) if den > 1e-12 else 0.0
            t_ = (b_ * s_ + f) / e
            if t_ < 0:
                t_, s_ = 0.0, min(1.0, max(0.0, -c_ / a))
            elif t_ > 1:
                t_, s_ = 1.0, min(1.0, max(0.0, (b_ - c_) / a))
    return ((p1 + d1 * s_) - (p2 + d2 * t_)).length


def _limb_hits(pts, rb, own_ax, stems, caps, owner, own=False):
    """v2.6.9: True if the limb polyline (radius rb) intersects another stem or an accepted limb capsule.
    The first segment is skipped against its own stem (that is where it roots).
    v2.6.10 (own=True, alder): past its first two segments the limb axis must also be outside its OWN stem
    (steep upper limbs used to run inside the stem and poke out of it)."""
    for st in stems:
        for k in range(1, len(pts) - 1):   # first segment roots in/through the stem region
            if st is own_ax:
                if own and k >= 2:
                    for i in range(len(st.p) - 1):
                        if _seg_dist(pts[k], pts[k + 1], st.p[i], st.p[i + 1]) < st.r[i] + rb:
                            return True
                continue
            for i in range(len(st.p) - 1):
                if _seg_dist(pts[k], pts[k + 1], st.p[i], st.p[i + 1]) < rb + st.r[i] + 0.02:
                    return True
    for q, rq, ow in caps:
        for k in range(1, len(pts) - 1):
            for i in range(1, len(q) - 1):
                if _seg_dist(pts[k], pts[k + 1], q[i], q[i + 1]) < 0.7 * (rb + rq) + 0.02:
                    return True
    return False


def _trunk_to_split(main, z_f):
    """v2.8.17: the old-growth oak trunk mesh ends at the split (the limbs take over), so overlap tests use the trunk
    axis only up to just above the fork - the unmeshed axis above it is not wood."""
    k = max(2, sum(1 for q in main.p if q.z <= z_f + 0.5) + 1)
    return Axis([tuple(q) for q in main.p[:k]], main.r[:k])


def branch_intersections(limbs, sk):
    """v2.6.9 check: floating limb bases (base point outside every stem surface -> fail) and limb/limb or limb/stem
    capsule overlaps (-> warn)."""
    stems = [_trunk_to_split(sk["main"], sk["z_f"]) if sk.get("_oakog") else sk["main"]] + [l["axis"] for l in sk.get("leaders", []) if l.get("axis") is not None]
    tubes = [l for l in limbs if l.get("tube") and not l.get("twig") and not l.get("snag") and not l.get("stub")]
    floating = 0; overl = 0; worst = 0.0; caps = []
    for lb in tubes:
        p0 = lb["P"](0.0); best = 1e9
        for st in stems:
            for i in range(len(st.p) - 1):
                d = _seg_dist(p0, p0, st.p[i], st.p[i + 1]) - st.r[i]
                best = min(best, d)
        worst = max(worst, best)
        floating += int(best > 0.02)
        pts = [lb["P"](k / 4.0) for k in range(5)]
        _ow = int(lb.get("owner", 0) or 0); own = stems[_ow] if _ow < len(stems) else None
        if _limb_hits(pts, 0.6 * lb["rb"], own, stems, caps, _ow):
            overl += 1
            if os.environ.get("BIDBG"):
                for si_, st in enumerate(stems):
                    if _limb_hits(pts, 0.6 * lb["rb"], own, [st], [], _ow):
                        print("BIHIT stem", si_, "owner", _ow, "lid", lb.get("lid"), [tuple(round(c, 2) for c in q_) for q_ in pts])
                for ci_, cp in enumerate(caps):
                    if _limb_hits(pts, 0.6 * lb["rb"], own, [], [cp], _ow):
                        print("BIHIT cap", ci_, "owner", _ow, "/", cp[2], "lid", lb.get("lid"), [tuple(round(c, 2) for c in q_) for q_ in pts])
        caps.append((pts, 0.6 * lb["rb"], lb.get("owner")))
    return {"limbs": len(tubes), "floating_bases": floating, "max_base_gap_m": round(worst, 3), "overlaps": overl,
            "status": "fail" if floating else "warn" if overl else "pass",
            "measured": "v2.6.9: limb base (s=0) distance outside the nearest stem surface (> 0.02 m = floating, fail); "
                        "limb capsule (0.6 x base radius) overlaps with other limbs/stems (warn)"}


_ROOTS = {"on": True, "rows": [], "pend": []}   # v2.6.10 mesh root check/fix: rows (kind, gap_before, root_r, fixed)


def _root_fix(bvh, pts, rt, kind):
    """v2.6.10: signed distance of a tube's root centre to the wood already built (trunk / parent limbs); > 0 = outside.
    If the root centre is not inside the wood, slide it onto the nearest wood point and sink it max(0.01, 0.5 r) along -normal."""
    if bvh is None:
        return
    h = bvh.find_nearest(pts[0])
    if h[0] is None:
        return
    gap = h[3] if (pts[0] - h[0]).dot(h[1]) > 0 else -h[3]
    fixed = False
    con = None
    if (_ROOTS["on"] and gap > 0.0) or (_ROOTS.get("frz") and gap > max(0.02, rt)):   # v2.8.1: frozen species bridge only truly floating roots. bridge with a short connector tube (the branch itself is not moved, so cards/twigs stay attached)
        _a = h[0] - h[1].normalized() * max(0.01, 0.5 * rt)
        _d = pts[1] - pts[0]
        _b = pts[0] + (_d.normalized() * min(0.03, 0.3 * _d.length) if _d.length > 1e-6 else _d)
        con = (_a, _b, rt); fixed = True
    _ROOTS["rows"].append((kind, round(gap, 4), round(rt, 4), fixed))
    return con


def _con_tube(mb, con, sides):
    """v2.6.10: connectors are queued and appended after the whole LOD0 build (flush_connectors), so budget, card
    placement and every other decision are exactly as without them (crown shape/width/density unchanged)."""
    if con:
        _ROOTS["pend"].append((con, sides))


def flush_connectors(mb):
    n = 0
    for con, sides in _ROOTS["pend"]:
        _tube(mb, [con[0], con[1]], [con[2], con[2] * 0.95], sides); n += 1
    _ROOTS["pend"] = []
    return n


_WELD = os.environ.get("WELD", "1") != "0"   # v2.7.4 Pass B: WELD=0 -> v2.7.4 Pass A push-in joins (measure only)
_WELD_MIN_SIDES = int(os.environ.get("WELD_MIN_SIDES", "8"))   # spec: < 8 sides -> push-in join (env only to exercise the weld in tests)
_WCAP = [1.4]   # v2.8.1 (Kara/Tester): max weld/collar radius as a multiple of the BRANCH radius (pines 1.2, other conifers 1.3, broadleaf 1.4)
_WSTAT = {"max_base_ratio": 0.0, "welded": 0, "fallback_overlap": 0, "fallback_sides": 0, "fallback_size": 0, "fallback_miss": 0, "capped": 0, "smoothed_verts": 0}


def _weld_prep(mb):
    """Trunk/leader quads (with their ring side count) as weld targets."""
    sides = {}
    for fi, (f, a_) in enumerate(zip(mb.f, mb.fax)):
        if a_ is not None and a_[2] in ("trunk", "leader") and len(f) == 4 and mb.mat[fi] == 0:
            sides.setdefault(id(a_), []).append(fi)
    quads = []; nside = {}
    for ids in sides.values():
        for fi in ids:
            quads.append(fi); nside[fi] = len(ids)
    bvh = BVHTree.FromPolygons(mb.v, [mb.f[i] for i in quads], all_triangles=False, epsilon=0.0) if quads else None
    mb._skip = getattr(mb, "_skip", set()); mb._welds = []
    return {"bvh": bvh, "quads": quads, "nside": nside, "claimed": set()}


def _weld_try(mb, W, pts, rb, rbr=None):
    """Ray from the limb's second ring back to its root; weld onto the trunk/leader quad it exits through, or None."""
    if W is None or W["bvh"] is None:
        return None
    d = pts[0] - pts[1]
    if d.length < 1e-6:
        return None
    hit = W["bvh"].ray_cast(pts[1], d.normalized(), d.length + 2.0 * rb)
    if hit[0] is None:
        _WSTAT["fallback_miss"] += 1; return None
    fi = W["quads"][hit[2]]
    if W["nside"][fi] < _WELD_MIN_SIDES:
        _WSTAT["fallback_sides"] += 1; return None
    f = mb.f[fi]
    if fi in W["claimed"] or any(v_ in W.get("cverts", set()) for v_ in f):   # limbs overlap on a ring -> push-in join
        _WSTAT["fallback_overlap"] += 1; return None
    P = [Vector(mb.v[i]) for i in f]
    edge = max((P[i] - P[(i + 1) % 4]).length for i in range(4))
    if edge > 3.0 * 2.0 * rb or edge < 0.6 * rb:   # opening must fit the limb (no 1 m tall flare, no needle join)
        _WSTAT["fallback_size"] += 1; return None
    c = sum(P, Vector()) / 4
    if rbr is not None and sum((p_ - c).length for p_ in P) / 4 > _WCAP[0] * rbr:   # v2.8.1: trunk opening wider than the collar cap -> push-in join (no bulging web)
        _WSTAT["fallback_size"] += 1; return None
    W["claimed"].add(fi); W.setdefault("cverts", set()).update(f)
    t = (pts[1] - c); t = t.normalized() if t.length > 1e-9 else Vector((0, 0, 1))
    a, b = frame(t)
    order = sorted(range(4), key=lambda i: math.atan2((P[i] - c).dot(b), (P[i] - c).dot(a)) % (2 * math.pi))
    # match the tube ring phase (+0.785): rotate so vertex 0 is nearest angle 0.785
    ang = [math.atan2((P[i] - c).dot(b), (P[i] - c).dot(a)) % (2 * math.pi) for i in order]
    r0 = min(range(4), key=lambda k: abs(math.atan2(math.sin(ang[k] - 0.785), math.cos(ang[k] - 0.785))))
    order = order[r0:] + order[:r0]
    mb._skip.add(fi); _WSTAT["welded"] += 1
    ring0 = [f[i] for i in order]
    mb._welds.append((c.copy(), rb, list(ring0)))
    return c, ring0, sum((p_ - c).length for p_ in P) / 4


def smooth_collars(mb, n_trunk_v):
    """v2.7.4 Pass B item 4: light Laplacian on collar verts only (within 1.5 limb radii of each weld; weight 0.2 x 2,
    lighter than MTree's ~0.5). Trunk verts and the limb's first two rings near the weld; nothing else moves."""
    welds = getattr(mb, "_welds", [])
    if not welds:
        return 0
    sk_ = getattr(mb, "_skip", set())
    nb = {}
    for fi, f in enumerate(mb.f):
        if fi in sk_ or mb.mat[fi] != 0:
            continue
        for i in range(len(f)):
            a_, b_ = f[i], f[(i + 1) % len(f)]
            nb.setdefault(a_, set()).add(b_); nb.setdefault(b_, set()).add(a_)
    sel = set()
    for c, rb, ring0 in welds:
        rr = 1.5 * rb
        for vi in nb:
            if (Vector(mb.v[vi]) - c).length <= max(rr, 1.05 * max((Vector(mb.v[x]) - c).length for x in ring0)):
                sel.add(vi)
    for _ in range(2):
        new = {}
        for vi in sel:
            ns = nb.get(vi)
            if not ns:
                continue
            avg = sum((Vector(mb.v[x]) for x in ns), Vector()) / len(ns)
            new[vi] = Vector(mb.v[vi]).lerp(avg, 0.2)
        for vi, co in new.items():
            mb.v[vi] = tuple(co)
    _WSTAT["smoothed_verts"] += len(sel)
    return len(sel)


def build_limb_tubes(mb, limbs, lod):
    _bvh = wood_bvh(mb) if lod == 0 and mb.f else None   # v2.6.10: trunk/leaders only (limbs are built after)
    _W = _weld_prep(mb) if (lod == 0 and _WELD and mb.f) else None
    _build_limb_tubes(mb, limbs, lod, _bvh, _W)
    sk_ = getattr(mb, "_skip", None)
    if not sk_:
        return 0
    keep = [i for i in range(len(mb.f)) if i not in sk_]   # drop the welded trunk openings now (before twigs / cards)
    for at in ("f", "uv", "mat", "smooth", "ln", "fax"):
        setattr(mb, at, [getattr(mb, at)[i] for i in keep])
    n = len(sk_); mb._skip = set(); mb._vax = None
    return n


def _build_limb_tubes(mb, limbs, lod, _bvh, _W):
    for lb in limbs:
        if not lb["tube"] or (lod != 0 and not lb.get("snag")):
            continue
        pts = [lb["P"](s) for s in TUBE_SS]
        if lb.get("limb_end"):   # v2.6.7: shorten the bare tapered tip of fat limbs (last segment only)
            pts[-1] = pts[-2].lerp(pts[-1], float(lb["limb_end"]))
        rads = [lb["rb"], lb["rb"] * 0.7, lb["rb"] * 0.45, 0.012]
        if lb.get("collar"):   # v2.6.9: small root collar
            rads[0] = lb["rb"] * min(1.35, _WCAP[0])
        if lb.get("stub"):   # blunt broken stub
            rads = [lb["rb"], lb["rb"] * 0.85, lb["rb"] * 0.7, lb["rb"] * 0.55]
        _prim = lod == 0 and _WELD and not lb.get("stub") and not lb.get("snag") and not lb.get("twig")
        _cap = None
        _thin = _prim and 0.010 <= lb["rb"] < 0.028   # step-B: limbs under ~5.5 cm get a flared collar instead of a weld
        if _prim:   # v2.7.4 Pass B item 5: limb base radius <= 0.85 x parent (trunk/leader) radius at that height
            _pq = _vax_query(mb, pts[0], pts[1] - pts[0])
            if _pq is not None and _pq[2] and _pq[3][2] is not None:
                _cap = 0.85 * _pq[2]
                if rads[0] > _cap:
                    _WSTAT["capped"] += 1
                    rads[0] = _cap; rads[1] = min(rads[1], _cap)
        if _BLFIX[0] and not lb.get("stub") and not lb.get("snag"):   # v2.6.9 broadleaf: spline-sampled rings (no hard joints),
            _e = float(lb.get("limb_end", 1.0))            # bare tip ends inside the foliage (no spike), blunt tip radius
            _ss = list(WOOD_SLIM_SS) if _SLIM[0] else [0.0, 0.08, 0.18, 0.30, 0.43, 0.56, 0.68, 0.80, 0.90, 1.0]   # v2.8.13 twig-spray: 6 segments
            _p66 = lb["P"](0.66); _pe = _p66.lerp(lb["P"](1.0), _e)   # v2.6.8 tip chord kept (cards/twigs were placed against it)
            pts = [lb["P"](s) if s <= 0.66 else _p66.lerp(_pe, (s - 0.66) / 0.34) for s in _ss]
            if lb.get("_follow"):   # v2.8.16 oak old growth: shell-arc limbs are built along their curve (no tip chord)
                pts = [lb["P"](s) for s in _ss]
            _r0 = rads[0]
            rads = [float(np.interp(s, TUBE_SS, [_r0, lb["rb"] * 0.7, lb["rb"] * 0.45, max(0.018, lb["rb"] * 0.30)])) for s in _ss]
            if lb.get("collar"):
                rads[1] = max(rads[1], lb["rb"] * 1.05)
            if _prim:   # item 5 for the spline rings: cap the first rings too
                _cap0 = rads[0] if not lb.get("collar") else min(rads[0], max(rads[2], rads[0]))
                rads = [min(r_, _cap0) if i_ < 2 else r_ for i_, r_ in enumerate(rads)]
            if _thin:   # collar 1.3 x over the first ~1-2 diameters, base sunk into the parent
                _rb = lb["rb"]; rads[0] = min(1.3, _WCAP[0]) * _rb; rads[1] = max(rads[1], min(1.12, _WCAP[0]) * _rb)
                if _cap is not None:
                    rads[0] = min(rads[0], max(_cap, _rb)); rads[1] = min(rads[1], max(_cap, _rb))
                _dn = (pts[1] - pts[0]); pts[0] = pts[0] - _dn.normalized() * 0.35 * _rb if _dn.length > 2.0 * _rb else pts[0]
                lb["_collarB"] = True
            _wd = _weld_try(mb, _W, pts, rads[0], lb["rb"]) if (_prim and not _thin) else None
            if _wd is not None:
                pts[0] = _wd[0]; rads[0] = _wd[2]
                _WSTAT["max_base_ratio"] = max(_WSTAT["max_base_ratio"], rads[0] / lb["rb"], rads[1] / lb["rb"])
                if lb.get("_follow") and WOOD_FOLD_FIX:   # v2.9.3: tight arch apex -> refine the curve stations, never post-flip
                    _ss, pts, rads = _follow_tube(mb, lb, _ss, pts, rads, ring0=_wd[1])
                else:
                    _tube(mb, pts, rads, 4, ptf=True, ring0=_wd[1])
                lb["_rads"] = (list(_ss), list(rads)); lb["_welded"] = True
                continue
            if not lb.get("stub") and not lb.get("snag"):
                _c = _root_fix(_bvh, pts, rads[0], "limb")
            else:
                _c = None
            if lod == 0 and not lb.get("stub") and not lb.get("snag"):
                _WSTAT["max_base_ratio"] = max(_WSTAT["max_base_ratio"], rads[0] / lb["rb"], rads[1] / lb["rb"])
            if lb.get("_follow") and WOOD_FOLD_FIX:   # v2.9.3
                _ss, pts, rads = _follow_tube(mb, lb, _ss, pts, rads)
            else:
                _tube(mb, pts, rads, 4, ptf=True)
            lb["_rads"] = (list(_ss), list(rads))
            _con_tube(mb, _c, 4)
            continue
        _ssB = list(TUBE_SS)
        if _thin and (lb["P"](0.07) - pts[0]).length < 2.5 * lb["rb"]:   # v2.8.1: too short for a collar ring (folded faces) -> plain tube
            _thin = False
        if _thin:   # step-B collar on the plain 4-station tube: extra ring at s=0.07, base sunk into the parent
            _rb = lb["rb"]; _dn = (pts[1] - pts[0])
            _p0 = pts[0] - _dn.normalized() * 0.35 * _rb if _dn.length > 2.0 * _rb else pts[0]
            pts = [_p0, lb["P"](0.07)] + pts[1:]
            _c0, _c1 = min(1.3, _WCAP[0]) * _rb, 1.08 * _rb
            if _cap is not None:
                _c0 = min(_c0, max(_cap, _rb)); _c1 = min(_c1, max(_cap, _rb))
            rads = [_c0, _c1] + rads[1:]; _ssB = [0.0, 0.07] + _ssB[1:]
            lb["_collarB"] = True
        _wd = _weld_try(mb, _W, pts, rads[0], lb["rb"]) if (_prim and not _thin) else None
        if _wd is not None:
            pts[0] = _wd[0]; rads[0] = _wd[2]
            _WSTAT["max_base_ratio"] = max(_WSTAT["max_base_ratio"], rads[0] / lb["rb"], rads[1] / lb["rb"])
            _tube(mb, pts, rads, 4, ring0=_wd[1])
            lb["_rads"] = (list(TUBE_SS), list(rads)); lb["_welded"] = True
            continue
        _c = _root_fix(_bvh, pts, rads[0], "limb") if (lod == 0 and not lb.get("stub") and not lb.get("snag")) else None
        if lod == 0 and not lb.get("stub") and not lb.get("snag"):
            _WSTAT["max_base_ratio"] = max(_WSTAT["max_base_ratio"], rads[0] / lb["rb"], rads[1] / lb["rb"])
        _tube(mb, pts, rads, 4)
        lb["_rads"] = (_ssB, list(rads))
        _con_tube(mb, _c, 4)


def _twig_extend(bvh, pts, rt):
    """v2.8.4: first point on the twig's own line, back from its root, that sits max(0.01, 0.5 r) inside the wood (None = not found within 1.5 m)."""
    d = pts[0] - pts[-1]
    if d.length < 1e-6:
        return None
    d = d.normalized(); sink = max(0.01, 0.5 * rt)
    for i in range(1, 151):
        q = pts[0] + d * (0.01 * i)
        h = bvh.find_nearest(q)
        if h[0] is not None and (q - h[0]).dot(h[1]) < 0 and h[3] >= sink:
            return q
    return None


def build_twig_tubes(mb, twigs):
    """v2.5.2: thin 3-sided bark tubes for the 2nd-order branchlets that carry foliage (LOD0 only).
    Before v2.5.2 branchlets had no geometry, so their tip tufts floated up to ~0.8 m off any wood."""
    _bvh = wood_bvh(mb) if twigs else None   # v2.6.10: trunk + limb tubes (twigs root on these)
    for lb in twigs:
        pts = [lb["P"](s) for s in TWIG_SS]
        if lb.get("tube_end"):   # v2.6.7 oak: no bare twig tip past the outermost leaf card
            pts[-1] = pts[0].lerp(pts[-1], float(lb["tube_end"]))
        r0 = lb.get("rb_parent", 0.03)
        rads = [max(0.010, 0.45 * r0), 0.006]
        if lb.get("twig_r"):   # v2.6.7 oak: short, thicker stubs tapered from the parent limb (no wire spokes)
            _f, _cap, _tip = lb["twig_r"]
            rads = [max(0.010, min(float(_cap), float(_f) * r0)), float(_tip)]
        _v0 = len(mb.v)
        _p0 = pts[0].copy()
        _c = _root_fix(_bvh, pts, rads[0], "twig")
        if _c and _ROOTS.get("merge_twig"):   # v2.8.4 redcedar: extend the (straight) twig tube back along its own line into the wood instead of a separate connector (-6 tris/twig, LOD0 <= budget; twig line + cards unchanged)
            _e = _twig_extend(_bvh, pts, rads[0])
            if _e is not None:
                pts = [_e] + pts[1:]; _c = None
            else:   # root starts at the connector's inner point; cards follow the built twig (built_path)
                pts = [_c[0]] + pts[1:]; lb["_root_w"] = _c[0].copy(); _c = None; lb.pop("_Pw", None)
            _p0 = pts[0].copy()
        _tube(mb, pts, rads, 3)
        lb["_tring"] = (_v0 + 3, _v0 + 6, _p0, pts[-1].copy())   # v2.6.7: end ring, so place_cards can trim a bare tip
        _con_tube(mb, _c, 3)


# ---------------------------------------------------------------------------
# Foliage cards
# ---------------------------------------------------------------------------
def card_shape(leaf_alpha, pivot, side, quad=False):
    """Return canonical card polygon (list of (cu,cv)) tight around alpha, plus helpers.

    canonical space: cv = growth axis (0 at stem side), cu = across. All in 0-1.
    """
    A = leaf_alpha > 0.5
    h, w = A.shape
    y = (np.arange(h) + 0.5) / h; x = (np.arange(w) + 0.5) / w
    X, Y = np.meshgrid(x, y)
    cu, cv = to_canon(X, Y, side)
    cu, cv = cu[A], cv[A]
    pu, pv = to_canon(np.array(pivot[0]), np.array(pivot[1]), side)
    pu, pv = float(pu), float(pv)
    if cu.size == 0:
        return [(0, 0), (1, 0), (1, 1), (0, 1)], (0.5, 0.0), 1.0, 1.0
    v0, v1 = min(cv.min(), pv), cv.max()
    if quad:
        u0, u1 = cu.min(), cu.max()
        poly = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
        return poly, (pu, pv), v1 - v0, float(A.mean())
    nb = 24
    bins = np.clip(((cv - v0) / max(1e-6, v1 - v0) * nb).astype(int), 0, nb - 1)
    lo = np.full(nb, np.nan); hi = np.full(nb, np.nan)
    for b in range(nb):
        s = bins == b
        if s.any():
            lo[b] = cu[s].min(); hi[b] = cu[s].max()
    lo = np.where(np.isnan(lo), pu, lo); hi = np.where(np.isnan(hi), pu, hi)
    tb = (np.arange(nb) + 0.5) / nb
    pad = 1.0 / nb
    hp, lp = hi + pad, lo - pad

    def side_env(vals, sign, i):
        # piecewise-linear edge through vertex (tm, e_m) containing all bins
        tm = tb[i]; em = vals[i]
        em = float(vals.max() if sign > 0 else vals.min())  # mid vertex at the widest extent
        e0 = e1 = (-np.inf if sign > 0 else np.inf)
        for k in range(nb):
            t = tb[k]
            if t < tm:
                f = t / tm
                need = (vals[k] - em * f) / max(1e-3, 1 - f)
            elif t > tm:
                f = (t - tm) / (1 - tm)
                need = (vals[k] - em * (1 - f)) / max(1e-3, f)
            else:
                continue
            if t < tm:
                e0 = max(e0, need) if sign > 0 else min(e0, need)
            else:
                e1 = max(e1, need) if sign > 0 else min(e1, need)
        if not np.isfinite(e0): e0 = em
        if not np.isfinite(e1): e1 = em
        ok = -1e-6 <= e0 <= 1 + 1e-6 and -1e-6 <= e1 <= 1 + 1e-6
        e0 = float(np.clip(e0, 0, 1)); e1 = float(np.clip(e1, 0, 1))
        return e0, em, e1, tm, ok

    best = None
    for i in range(1, nb - 1):  # choose the mid-vertex height that minimises card area
        r0, rm, r1, tm, okr = side_env(hp, +1, i)
        l0, lm, l1, _, okl = side_env(lp, -1, i)
        if not (okr and okl):
            continue
        area = tm * ((r0 - l0) + (rm - lm)) / 2 + (1 - tm) * ((rm - lm) + (r1 - l1)) / 2
        if best is None or area < best[0]:
            best = (area, r0, rm, r1, l0, lm, l1, tm)
    if best is None:  # nothing fits inside the image: bounding box (still contains all alpha)
        u0, u1 = float(cu.min()), float(cu.max())
        best = (0, u1, u1, u1, u0, u0, u0, 0.5)
    _, r0, rm, r1, l0, lm, l1, tm = best
    vm = v0 + tm * (v1 - v0)
    poly = [(l0, v0), (r0, v0), (rm, vm), (r1, v1), (l1, v1), (lm, vm)]
    poly = [(float(np.clip(a, 0, 1)), float(np.clip(b, 0, 1))) for a, b in poly]
    return poly, (pu, pv), v1 - v0, float(A.mean())


def to_canon(X, Y, side):
    """image coords (x right, y DOWN, 0-1) -> canonical (cu, cv) with stem at cv=0."""
    if side == "bottom":
        return X, 1 - Y
    if side == "top":
        return 1 - X, Y
    if side == "left":
        return Y, X
    return 1 - Y, 1 - X  # right


def canon_to_uv(cu, cv, side):
    """canonical -> Blender UV (u, v) where v = 1 - image_y."""
    if side == "bottom":
        x, y = cu, 1 - cv
    elif side == "top":
        x, y = 1 - cu, cv
    elif side == "left":
        x, y = cv, cu
    else:
        x, y = 1 - cv, 1 - cu
    return (x, 1 - y)


def detect_pivot(alpha):
    A = alpha > 0.5
    if A.sum() < 16:
        return (0.5, 1.0), "bottom", "default"
    ys, xs = np.nonzero(A)
    h, w = A.shape
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    bh, bw = max(1, int((y1 - y0) * 0.06)), max(1, int((x1 - x0) * 0.06))
    cov = {
        "bottom": A[y1 - bh:y1 + 1, x0:x1 + 1].any(0).mean(),
        "top": A[y0:y0 + bh + 1, x0:x1 + 1].any(0).mean(),
        "left": A[y0:y1 + 1, x0:x0 + bw + 1].any(1).mean(),
        "right": A[y0:y1 + 1, x1 - bw:x1 + 1].any(1).mean(),
    }
    side = min(cov, key=lambda k: cov[k] if cov[k] > 0 else 9)
    if side == "bottom":
        px = xs[ys >= y1 - max(1, bh // 3)].mean() / w; py = (y1 + 1) / h
    elif side == "top":
        px = xs[ys <= y0 + max(1, bh // 3)].mean() / w; py = y0 / h
    elif side == "left":
        py = ys[xs <= x0 + max(1, bw // 3)].mean() / h; px = x0 / w
    else:
        py = ys[xs >= x1 - max(1, bw // 3)].mean() / h; px = (x1 + 1) / w
    return (float(px), float(py)), side, "auto"


_LEAFA = [None]   # v2.6.11: (opaque mask, side, pivot) of the leaf card, for the redcedar tip spine / bare-tip measure


def card_spine(alpha, pivot, side):
    """v2.6.11: from the pivot, the canonical direction (du, dv) to the spray's opaque mass and the dense run along it
    [t_in, t_out] (canonical units). Any leaf_pivot: corner pivots aim the twig through the spray, not up the card edge."""
    A = alpha > 0.5
    h, w = A.shape
    y = (np.arange(h) + 0.5) / h; x = (np.arange(w) + 0.5) / w
    X, Y = np.meshgrid(x, y)
    cu, cv = to_canon(X, Y, side)
    pu, pv = to_canon(np.array(pivot[0]), np.array(pivot[1]), side); pu, pv = float(pu), float(pv)
    if A.sum() < 16:
        return 0.0, 1.0, 0.0, 1.0
    du, dv = float(cu[A].mean()) - pu, float(cv[A].mean()) - pv
    L = math.hypot(du, dv)
    du, dv = (0.0, 1.0) if L < 1e-6 else (du / L, dv / L)
    D = blur(A.astype(np.float64), max(1, int(0.015 * w))) > 0.5
    ts = np.arange(0.0, 1.5, 1.0 / w); run = []
    for t in ts:
        qu, qv = pu + du * t, pv + dv * t
        if not (0 <= qu < 1 and 0 <= qv < 1):
            if run: break
            continue
        X_, Y_ = canon_to_uv(qu, qv, side); Y_ = 1 - Y_
        if D[min(h - 1, int(Y_ * h)), min(w - 1, int(X_ * w))]:
            run.append(t)
        elif run and t - run[-1] > 0.04:
            break
    if not run:
        return du, dv, 0.0, L
    return du, dv, float(run[0]), float(run[-1])


def covered_by_cards(P, frames, tol=0.03):
    """v2.6.11: True if world point P lies on an opaque texel of any card frame (P0, g, across, S, pu, pv)."""
    m = _LEAFA[0]
    if m is None:
        return True
    A, side = m[0], m[1]; h, w = A.shape
    for P0, g, ac, S, pu, pv in frames:
        d = P - P0; nn = ac.cross(g)
        if abs(d.dot(nn)) > tol:
            continue
        qu, qv = pu + d.dot(ac) / S, pv + d.dot(g) / S
        if not (0 <= qu < 1 and 0 <= qv < 1):
            continue
        X_, Y_ = canon_to_uv(qu, qv, side); Y_ = 1 - Y_
        if A[min(h - 1, int(Y_ * h)), min(w - 1, int(X_ * w))]:
            return True
    return False


def side_of_pivot(pv):
    x, y = pv
    d = {"bottom": 1 - y, "top": y, "left": x, "right": 1 - x}
    return min(d, key=d.get)



# ---------------------------------------------------------------------------
# Textures
# ---------------------------------------------------------------------------
def periodic_noise(res, rng, sx, sy):
    n = rng.normal(0, 1, (res, res))
    F = np.fft.fft2(n)
    fy = np.fft.fftfreq(res)[:, None] * res
    fx = np.fft.fftfreq(res)[None, :] * res
    filt = np.exp(-((fx / sx) ** 2 + (fy / sy) ** 2))
    out = np.real(np.fft.ifft2(F * filt))
    out -= out.min(); out /= max(1e-9, out.max())
    return out


def height_to_normal(h, strength):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5 * h.shape[1] / 256.0
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5 * h.shape[0] / 256.0
    # rows are top-down; OpenGL normal: +Y = up in image (decreasing row)
    nx = -dx * strength; ny = dy * strength; nz = np.ones_like(h)
    l = np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.dstack([nx / l * 0.5 + 0.5, ny / l * 0.5 + 0.5, nz / l * 0.5 + 0.5])


def blur(a, r):
    if r < 1:
        return a
    k = np.ones(2 * r + 1) / (2 * r + 1)
    a = np.apply_along_axis(lambda m: np.convolve(np.concatenate([m[-r:], m, m[:r]]), k, "valid"), 1, a)
    a = np.apply_along_axis(lambda m: np.convolve(np.concatenate([m[-r:], m, m[:r]]), k, "valid"), 0, a)
    return a


def gloss_from_rough(r):
    return 0.04 + 0.14 * (1.0 - np.clip(r, 0, 1))


_ATLAS = [None]   # v2.8.9: active leaf atlas {"grid": (C, R), "tiles": n, "pivot": (u, v), "kind": str, "src": str}


def leaf_atlas_meta(p):
    """v2.8.9: a leaf texture holding C x C square tiles (one twig spray each). Source, in order: params leaf_atlas,
    <leaf_texture stem>.atlas.json, or set.json "atlas" beside it (Textures library set whose files.albedo is the leaf).
    Off switch: LEAF_ATLAS=0. Returns None for a normal single-spray leaf texture."""
    if os.environ.get("LEAF_ATLAS", "1") == "0":
        return None
    m, src = p.get("leaf_atlas"), "param"
    lt = p.get("leaf_texture")
    if not m and lt:
        lt = Path(lt)
        try:
            sc = lt.with_suffix(".atlas.json")
            if sc.is_file():
                m, src = json.loads(sc.read_text(encoding="utf-8")), "sidecar"
            elif (lt.parent / "set.json").is_file():
                j = json.loads((lt.parent / "set.json").read_text(encoding="utf-8"))
                if isinstance(j.get("atlas"), dict) and str((j.get("files") or {}).get("albedo", "")).lower() == lt.name.lower():
                    m, src = j["atlas"], "set.json"
        except Exception as e:
            log(f"leaf atlas meta ignored: {e}")
            m = None
    if not isinstance(m, dict) or not m.get("grid"):
        return None
    C, R = int(m["grid"][0]), int(m["grid"][1])
    if str(m.get("kind", "")) == "willow_strand":   # v2.9.0: weeping willow strand atlas, tall tiles (8 x 1 = 1:8) on a square texture
        if not (1 <= C <= 16 and 1 <= R <= 4 and C >= R):
            raise ValueError(f"willow_strand atlas grid must be C x R with 1 <= R <= C <= 16 (tall tiles), got {C}x{R}")
    elif C != R or not 1 <= C <= 4:
        raise ValueError(f"leaf_atlas grid must be square 1x1..4x4 (square tiles on a square texture), got {C}x{R}")
    n = max(1, min(C * R, int(m.get("tiles") or C * R)))
    pv = m.get("pivot") or [0.5, 0.015]
    return {"grid": (C, R), "tiles": n, "pivot": (float(pv[0]), float(pv[1])), "kind": str(m.get("kind", "atlas")),
            "src": src, "generator": m.get("generator"), "leaf_len_frac": m.get("leaf_len_frac")}


def atlas_tiles(alpha, A):
    """Per-tile alpha arrays (row-major from the top-left tile), image rows top-down."""
    C, R = A["grid"]; h, w = alpha.shape; th, tw = h // R, w // C
    return [alpha[(k // C) * th:(k // C + 1) * th, (k % C) * tw:(k % C + 1) * tw] for k in range(A["tiles"])]


def atlas_uv(uv, tile):
    """Tile-local Blender UV (v up) -> atlas UV. Tile 0 is the top-left cell."""
    C, R = _ATLAS[0]["grid"]
    return ((tile % C + uv[0]) / C, (R - 1 - tile // C + uv[1]) / R)


def atlas_local(u, v):
    """v2.8.9: atlas UV -> tile-local UV (identity without an atlas)."""
    if not _ATLAS[0]:
        return u, v
    C, R = _ATLAS[0]["grid"]
    return (u * C) % 1.0, (v * R) % 1.0


def atlas_union(a):
    """v2.8.9: union of the tiles of an atlas-sized 2-D array (identity without an atlas)."""
    return np.maximum.reduce(atlas_tiles(a, _ATLAS[0])) if _ATLAS[0] else a


def load_png_topdown(path, res):
    im = bpy.data.images.load(str(path))
    if tuple(im.size) != (res, res):
        im.scale(res, res)
    w, h = im.size
    a = np.empty(w * h * 4, np.float32)
    im.pixels.foreach_get(a)
    return a.reshape(h, w, 4)[::-1].copy()  # top-down (img_pixels pattern)


def _load_map(path, res):
    if str(path).lower().endswith(".tga"):
        a = load_tga(path).astype(np.float32) / 255.0
        if a.shape[0] != res:
            yi = (np.arange(res) * a.shape[0] / res).astype(int); xi = (np.arange(res) * a.shape[1] / res).astype(int)
            a = a[yi][:, xi]
        return a
    return load_png_topdown(path, res)


def make_branch(p, rng):
    """Branch bark set from branch_texture (+ optional nrm / mga maps, TF3 layouts)."""
    t = make_bark(dict(p, bark_texture=p["branch_texture"], _bark_key="branch"), rng)
    res = p["texture_res"]
    if p.get("branch_texture_nrm"):
        n = _load_map(p["branch_texture_nrm"], res)
        t["nrm"] = np.dstack([n[..., :3], np.ones(n.shape[:2])])
    if p.get("branch_texture_mga"):
        t["mga"] = _load_map(p["branch_texture_mga"], res)[..., :3]
    t["src"] = "file"
    return t


def _squash(a):
    """Half-width resample (average column pairs)."""
    return 0.5 * (a[:, 0::2] + a[:, 1::2])


def atlas_bark(trunk, branch):
    """Trunk bark -> left half (u 0..0.5), branch bark -> right half (u 0.5..1); same res, same material."""
    out = {}
    for k in ("alb", "nrm", "mga"):
        a, b = trunk[k], branch[k]
        c = min(a.shape[-1], b.shape[-1])
        out[k] = np.concatenate([_squash(a[..., :c]), _squash(b[..., :c])], axis=1)
    out["src"] = {"trunk": trunk["src"], "branch": branch["src"]}
    if "_live_alb" in trunk and "_live_alb" in branch:
        out["_live_alb"] = np.concatenate([_squash(trunk["_live_alb"]), _squash(branch["_live_alb"])], axis=1)
    return out


ATLAS_PAD = 0.01  # u inset inside each half (bilinear / mip bleed)


def atlas_uvs(mb, f_trunk, f_wood, p):
    """Remap wood UVs into the bark atlas. Faces [0,f_trunk) = trunk, [f_trunk,f_wood) = limb/snag tubes.
    Trunk: one texture tile around the circumference, v rescaled for square texels; tubes: u 0..1 -> right half."""
    # v2.6.3: builders already emit local u in [0,1] per tile and v in texture repeats (square texels)
    w = 0.5 - 2 * ATLAS_PAD
    for fi in range(f_wood):
        if mb.mat[fi] != 0:
            continue
        if fi < f_trunk:
            mb.uv[fi] = [(ATLAS_PAD + min(1.0, max(0.0, u)) * w, v) for u, v in mb.uv[fi]]
        else:
            mb.uv[fi] = [(0.5 + ATLAS_PAD + min(1.0, max(0.0, u)) * w, v) for u, v in mb.uv[fi]]


_BARK_ALPHA = {}
_BARK_LUM = {}   # v2.8.12: per bark source {lum_in, cap, scale, lum_out} (mean sRGB 0-1 of the albedo)


def make_bark(p, rng):
    res = p["texture_res"]; sp = p["_sp"]
    if p.get("bark_texture"):
        img = load_png_topdown(p["bark_texture"], res)
        alb = img[..., :3]
        if img.shape[-1] >= 4:   # v2.6.5: source alpha is ignored (bark is always opaque); report it
            _a = img[..., 3]; _BARK_ALPHA[p.get("_bark_key", "bark")] = {"min": round(float(_a.min()), 3), "frac_lt_0.99": round(float((_a < 0.99).mean()), 4)}
        h = blur(alb.mean(-1), 2)
        h = (h - h.min()) / max(1e-6, np.ptp(h))
        src = "file"
        _bl = sp.get("bark_lum_max"); _li = float(alb.mean())   # v2.8.12: pale-trunk guard (maple bark1 + bright shade bake -> near white)
        _sc = (_bl / _li) if (_bl and _li > _bl and os.environ.get("BARK_LUM_CAP", "1") != "0") else 1.0
        if _sc < 1.0:
            alb = alb * _sc
        _BARK_LUM[p.get("_bark_key", "bark")] = {"lum_in": round(_li, 3), "cap": _bl, "scale": round(_sc, 3), "lum_out": round(float(alb.mean()), 3)}
    else:
        # stringy redcedar bark: long vertical fibres (periodic -> tiles in u and v)
        _bf = sp.get("bark_fib") or (18, 220)
        fib = periodic_noise(res, rng, res / _bf[0], res / _bf[1])
        fine = periodic_noise(res, rng, res / 5, res / 60)
        h = np.clip(0.75 * fib + 0.25 * fine, 0, 1)
        h = (h - h.min()) / np.ptp(h)
        ridge = np.clip((h - 0.30) / 0.45, 0, 1) ** 0.8
        tint = periodic_noise(res, rng, res / 40, res / 40)[..., None]
        red = np.array([0.43, 0.25, 0.16]); grey = np.array([0.50, 0.45, 0.40]); dark = np.array([0.13, 0.075, 0.05])
        if sp.get("bark_cols"):   # v2.6 per-family/species bark tint
            red, grey, dark = (np.array(c) for c in sp["bark_cols"])
        top = red * (1 - 0.55 * tint) + grey * 0.55 * tint
        alb = dark + (top - dark) * ridge[..., None]
        alb = alb * (0.9 + 0.2 * fine[..., None])
        if sp.get("lenticels"):   # v2.6 birch/aspen: dark horizontal lenticel dashes on pale bark
            lrng = np.random.default_rng(4242)
            lm = np.zeros((res, res), np.float32)
            for _ in range(int(160 * (res / 1024) ** 2) + 20):
                y0, x0 = int(lrng.integers(0, res)), int(lrng.integers(0, res))
                ln_, th_ = int(lrng.integers(res // 40, res // 10)), max(1, int(lrng.integers(1, 4) * res / 1024))
                xs_ = np.arange(x0, x0 + ln_) % res
                lm[y0:y0 + th_, xs_] = 1.0
            alb = alb * (1 - 0.8 * lm[..., None]) + np.array([0.08, 0.07, 0.06]) * 0.8 * lm[..., None]
            h = np.clip(h - 0.8 * lm, 0, 1)
        src = "procedural"
    nrm = height_to_normal(h, 5.0)
    ao = np.clip(0.45 + 0.55 * blur(h, 3) ** 0.7, 0, 1)
    rough = np.full_like(h, sp["bark_rough"]) - 0.05 * h
    mga = np.dstack([np.zeros_like(h), gloss_from_rough(rough), ao])
    alb = np.clip(alb * (0.6 + 0.4 * ao[..., None]), 0, 1)
    alb = np.maximum(alb, 0.045)  # never pure black
    result = {"alb": np.dstack([alb, np.ones_like(h)]), "nrm": np.dstack([nrm, np.ones_like(h)]), "mga": mga, "src": src}
    originals = p.get("_viewport_bark_sources")
    if isinstance(originals, dict):
        key = "branch_texture" if p.get("_bark_key") == "branch" else "bark_texture"
        source = originals.get(key)
        if source and os.path.isfile(str(source)):
            if str(source) == str(p.get("bark_texture")):
                result["_live_alb"] = result["alb"][..., :3]
            else:
                neutral_p = dict(p, bark_texture=source)
                neutral_p.pop("_viewport_bark_sources", None)
                # File-backed make_bark consumes no RNG; use identical AO/floor processing,
                # starting from the untouched original rather than trying to undo a clipped bake.
                result["_live_alb"] = make_bark(neutral_p, rng)["alb"][..., :3]
        elif not source and not p.get("bark_texture"):
            result["_live_alb"] = result["alb"][..., :3]
    return result


def capsules(res, segs):
    """segs: list (x0,y0,x1,y1,r0,r1) in pixel coords -> coverage mask + shade."""
    m = np.zeros((res, res), np.float32)
    for (x0, y0, x1, y1, r0, r1) in segs:
        pad = max(r0, r1) + 2
        xa, xb = int(max(0, min(x0, x1) - pad)), int(min(res, max(x0, x1) + pad + 1))
        ya, yb = int(max(0, min(y0, y1) - pad)), int(min(res, max(y0, y1) + pad + 1))
        if xa >= xb or ya >= yb:
            continue
        Y, X = np.mgrid[ya:yb, xa:xb].astype(np.float32)
        dx, dy = x1 - x0, y1 - y0
        L2 = dx * dx + dy * dy + 1e-6
        t = np.clip(((X - x0) * dx + (Y - y0) * dy) / L2, 0, 1)
        d = np.hypot(X - (x0 + t * dx), Y - (y0 + t * dy))
        r = r0 + (r1 - r0) * t
        cov = np.clip(r - d + 0.5, 0, 1)
        m[ya:yb, xa:xb] = np.maximum(m[ya:yb, xa:xb], cov)
    return m



def _needle_card(res, rng, kind):
    """v2.6.8: dedicated conifer card masks. Stem end at bottom-centre (pivot), narrow at the stem (v-flip detectable).
    larch_tuft: thin spur stem with starburst rosettes of short soft needles spaced along its whole length.
    pine_brush: stiff shoot clothed in long forward-swept needle bundles, fuller toward the upturned tip."""
    sc = res / 1024.0
    base = (res * 0.5, res * 0.985); tipy = res * 0.05
    stem, segs, fine = [], [], []
    n = 14
    prev = base
    for i in range(1, n + 1):
        t = i / n
        pt = (res * 0.5 + res * 0.02 * math.sin(t * 3.1), base[1] + (tipy - base[1]) * t)
        w = (6 if kind == "larch_tuft" else 9) * sc * (1 - 0.5 * t)
        segs.append((prev[0], prev[1], pt[0], pt[1], w, w * 0.95)); stem.append((t, pt)); prev = pt
    if kind == "larch_tuft":
        nt = 7
        for j in range(nt):
            t = 0.12 + 0.86 * j / (nt - 1)
            y = base[1] + (tipy - base[1]) * t
            x = res * 0.5 + res * 0.02 * math.sin(t * 3.1) + (res * 0.05 * (1 if j % 2 else -1) if j < nt - 1 else 0)
            fine.append((res * 0.5 + res * 0.02 * math.sin(t * 3.1), y, x, y - res * 0.02, 4 * sc, 3 * sc))   # short spur
            R = res * (0.085 + 0.06 * t) * rng.uniform(0.9, 1.1)
            for q in range(22):
                a = 2 * math.pi * q / 22 + rng.normal(0, 0.12)
                L = R * rng.uniform(0.6, 1.0)
                if math.sin(a) > 0.6:   # fewer needles pointing back down at the stem end
                    L *= 0.6
                fine.append((x, y - res * 0.02, x + math.cos(a) * L, y - res * 0.02 - math.sin(a) * L * 0.9, 3.2 * sc, 1.6 * sc))
    else:
        for (t, pt) in stem[1:]:
            if t < 0.12:
                continue
            for q in range(5):
                u = t - q * 0.012
                env = 0.55 + 0.45 * min(1.0, (t - 0.12) / 0.5)   # fuller toward the tip
                L = res * 0.24 * env * rng.uniform(0.85, 1.05)
                for sgn in (-1, 1):
                    a = math.radians(rng.uniform(22, 48)) * sgn
                    y = base[1] + (tipy - base[1]) * u
                    fine.append((pt[0], y, pt[0] + math.sin(a) * L, y - math.cos(a) * L, 3.6 * sc, 2.0 * sc))
        tx, ty = stem[-1][1]
        for q in range(9):   # terminal tuft
            a = math.radians(-35 + 70 * q / 8)
            fine.append((tx, ty + res * 0.02, tx + math.sin(a) * res * 0.07, ty + res * 0.02 - math.cos(a) * res * 0.07, 3.6 * sc, 2.0 * sc))
    return capsules(res, segs), capsules(res, fine)

def _leaf_hsv(rgb, dh_deg, s_mul, v_mul):
    rgb = np.clip(np.asarray(rgb, np.float32), 0, 1)
    mx = rgb.max(-1); mn = rgb.min(-1); d = mx - mn
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    h = np.zeros_like(mx); dd = np.where(d > 1e-6, d, 1.0)
    h = np.where(mx == r, ((g - b) / dd) % 6, h); h = np.where(mx == g, (b - r) / dd + 2, h); h = np.where(mx == b, (r - g) / dd + 4, h)
    h = np.where(d > 1e-6, h, 0.0) / 6.0
    s = np.where(mx > 1e-6, d / np.maximum(mx, 1e-6), 0.0); v = mx
    h = (h + dh_deg / 360.0) % 1.0; s = np.clip(s * s_mul, 0, 1); v = np.clip(v * v_mul, 0, 1)
    i = np.floor(h * 6).astype(int) % 6; f = h * 6 - np.floor(h * 6)
    p_, q_, t_ = v * (1 - s), v * (1 - f * s), v * (1 - (1 - f) * s)
    out = np.stack([np.choose(i, [v, q_, p_, p_, t_, v]), np.choose(i, [t_, v, v, q_, p_, p_]), np.choose(i, [p_, p_, t_, v, v, q_])], -1)
    return out.astype(np.float32)


def _dilate_rgb(x, known, iters, fill):
    """v2.8.11: push opaque texel colours outward into clear texels, ring by ring (8-neighbour mean of known texels)."""
    rgb = np.array(x[..., :3], np.float32); k = np.array(known, bool)
    rgb[~k] = 0.0
    for _ in range(int(iters)):
        if k.all():
            break
        kf = k.astype(np.float32); acc = np.zeros_like(rgb); cnt = np.zeros(k.shape, np.float32)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
            acc += np.roll(rgb * kf[..., None], (dy, dx), (0, 1)); cnt += np.roll(kf, (dy, dx), (0, 1))
        new = (~k) & (cnt > 0)
        rgb[new] = acc[new] / cnt[new][:, None]; k = k | new
    rgb[~k] = np.asarray(fill, np.float32)
    return rgb


def make_leaf(p, rng):
    res = p["texture_res"]; sp = p["_sp"]
    if _WILLOW[0]:   # v2.9.0: strand atlas (file with willow_strand meta, else the procedural one)
        _willow_leaf_prep(p)
    if p.get("leaf_texture"):
        img = load_png_topdown(p["leaf_texture"], res)
        alb, alpha = img[..., :3], img[..., 3]
        src = "file"
    elif sp.get("leaf_tex") in ("larch_tuft", "pine_brush"):
        m_stem, m_n = _needle_card(res, rng, sp["leaf_tex"])
        m = np.maximum(m_stem, m_n)
        alpha = (m > 0.5).astype(np.float32)
        h = blur(m, 1)
        g = periodic_noise(res, rng, res / 40, res / 40)
        dark = np.array([0.10, 0.22, 0.07]); light = np.array([0.26, 0.44, 0.14])
        if sp.get("leaf_cols"):
            dark, light = (np.array(c) for c in sp["leaf_cols"])
        alb = dark + (light - dark) * (0.40 + 0.60 * h)[..., None] * (0.85 + 0.3 * g[..., None])
        stemc = np.array([0.30, 0.22, 0.14]) if sp["leaf_tex"] == "larch_tuft" else np.array([0.22, 0.18, 0.10])
        sw = np.clip(m_stem - m_n, 0, 1)[..., None]
        alb = alb * (1 - sw) + stemc * sw
        src = "procedural:" + sp["leaf_tex"]
    else:
        # flat, drooping redcedar spray: rachis from bottom-centre, pinnate scale-leaf branchlets
        s = res / 1024.0
        segs, fine = [], []
        base = (res * 0.5, res * 0.985)
        tipy = res * 0.07
        n = 15
        prev = base
        stem = []
        for i in range(1, n + 1):
            t = i / n
            pt = (res * 0.5 + res * 0.04 * math.sin(t * 2.6), base[1] + (tipy - base[1]) * t)
            segs.append((prev[0], prev[1], pt[0], pt[1], 9 * s * (1 - 0.6 * t), 9 * s * (1 - 0.6 * (t + 1 / n))))
            stem.append(pt); prev = pt
        for i, pt in enumerate(stem[1:-1], 1):
            t = i / n
            env = (t ** 1.6) * (1 - t) ** 0.35 / 0.62  # obovate: narrow stem end (bottom), widest ~80% up
            L = res * 0.33 * env
            for sgn in (-1, 1):
                ang = math.radians(62 - 22 * t) * sgn
                d = (math.sin(ang), -math.cos(ang))
                e = (pt[0] + d[0] * L, pt[1] + d[1] * L)
                segs.append((pt[0], pt[1], e[0], e[1], 13 * s, 8 * s))
                for q in (0.18, 0.36, 0.54, 0.72, 0.88):
                    b = (pt[0] + d[0] * L * q, pt[1] + d[1] * L * q)
                    for sg2 in (-1, 1):
                        a2 = ang + sg2 * math.radians(42)
                        L2 = L * 0.36 * (1.15 - q)
                        fine.append((b[0], b[1], b[0] + math.sin(a2) * L2, b[1] - math.cos(a2) * L2, 11 * s, 6 * s))
        m = np.maximum(capsules(res, segs), capsules(res, fine))
        alpha = (m > 0.5).astype(np.float32)
        h = blur(m, 2)
        g = periodic_noise(res, rng, res / 30, res / 30)
        dark = np.array([0.10, 0.20, 0.07]); light = np.array([0.24, 0.40, 0.13])
        if sp.get("leaf_cols"):
            dark, light = (np.array(c) for c in sp["leaf_cols"])
        alb = dark + (light - dark) * (0.35 + 0.65 * h)[..., None] * (0.8 + 0.4 * g[..., None])
        src = "procedural"
    a = alpha > 0.5
    _twig_atl = False
    if p.get("leaf_texture") and os.environ.get("LEAF_DILATE", "1") != "0":
        try:
            _twig_atl = (leaf_atlas_meta(p) or {}).get("kind") in ("twig_spray", "willow_strand")   # v2.9.0 + willow strands
        except Exception:
            _twig_atl = False
    def _bleed(x):
        mean = x[a].mean(0) if a.any() else np.array([0.15, 0.3, 0.1])
        if _twig_atl:   # v2.8.11: nearest-leaf colour dilated 32 px into the clear texels (no flat mean, no light rim in any mip)
            return np.maximum(_dilate_rgb(x, a, 32, mean), 0.04)
        return np.maximum(np.where(a[..., None], x, mean[None, None, :]), 0.04)  # colour bleed (no black halos)
    raw = None
    _is_twig = False
    if p.get("leaf_texture"):
        try:
            _is_twig = (leaf_atlas_meta(p) or {}).get("kind") in ("twig_spray", "willow_strand")   # v2.9.0 + willow strands
        except Exception:
            _is_twig = False
    if sp.get("leaf_hsv") and os.environ.get("LEAFHSV", "1") != "0" and not _is_twig:   # v2.7.6 (v2.8.12: a twig-spray atlas is already toned): per-species leaf hue/sat/value (file + procedural)
        raw = _bleed(alb)
        alb = _leaf_hsv(alb, *sp["leaf_hsv"])
    if _is_twig and OAKOG_LEAF_V != 1.0 and _oakog_on(p, True):   # v2.8.16: old-growth oak cards face out of the dome (more sun) -> same lit
        alb = np.clip(alb * OAKOG_LEAF_V, 0.0, 1.0)      # tone as the mature oak (Darcy: OG shade = mature, not lighter)
    alb = _bleed(alb)
    h = blur(alpha.astype(np.float32), 2)
    nrm = height_to_normal(h, 2.0)
    if _twig_atl:   # v2.8.11: flat normal on twig-spray atlases. The alpha bevel tilted cut-out edge normals up to ~64 deg, which
        nrm = np.dstack([np.full_like(h, 0.5), np.full_like(h, 0.5), np.ones_like(h)])   # catch the sun/sky as a pale rim (Darcy's ME shots)
    ao = np.clip(0.75 + 0.25 * h, 0, 1)
    rough = np.full_like(h, sp["leaf_rough"])
    mga = np.dstack([np.zeros_like(h), gloss_from_rough(rough), ao])
    return {"alb": np.dstack([alb, alpha]), "nrm": np.dstack([nrm, np.ones_like(h)]), "mga": mga,
            "alpha": alpha, "src": src, **({"_alb_raw": np.dstack([raw, alpha])} if raw is not None else {})}


def write_set(pack, pid, tag, t):
    paths = {}
    for key, bpp in (("alb", 32), ("nrm", 32), ("mga", 24)):
        fp = pack / f"{pid}_{tag}_{key}.tga"
        arr = t[key] if key != "mga" else t[key][..., :3]
        save_tga(fp, arr.astype(np.float32), bpp=bpp)
        paths[key] = fp
    # Optional viewport-only neutral bark atlas; never referenced by game materials.
    if tag == "bark" and "_live_alb" in t:
        save_tga(pack / f"{pid}_bark_live_alb.tga", t["_live_alb"].astype(np.float32), bpp=24)
    # Optional viewport-only source layers. Game materials still use the baked maps above.
    if tag.startswith("barkmoss") and "live_moss" in t:
        for key, bpp in (("live_bark", 24), ("live_moss", 32)):
            save_tga(pack / f"{pid}_{tag}_{key}.tga", t[key].astype(np.float32), bpp=bpp)
    return paths


# ---------------------------------------------------------------------------
# Materials
# ---------------------------------------------------------------------------
def make_mat(name, paths, alpha=False):
    m = bpy.data.materials.new(name)
    _set_use_nodes(m)
    nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    ta = nt.nodes.new("ShaderNodeTexImage"); ta.image = bpy.data.images.load(str(paths["alb"]))
    nt.links.new(ta.outputs["Color"], bsdf.inputs["Base Color"])
    if alpha:
        nt.links.new(ta.outputs["Alpha"], bsdf.inputs["Alpha"])
        try:
            m.surface_render_method = "DITHERED"
        except Exception:
            pass
    tm = nt.nodes.new("ShaderNodeTexImage"); tm.image = bpy.data.images.load(str(paths["mga"]))
    tm.image.colorspace_settings.name = "Non-Color"
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(tm.outputs["Color"], sep.inputs["Color"])
    inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1.0
    nt.links.new(sep.outputs["Green"], inv.inputs[1])
    nt.links.new(sep.outputs["Red"], bsdf.inputs["Metallic"])
    nt.links.new(inv.outputs["Value"], bsdf.inputs["Roughness"])
    tn = nt.nodes.new("ShaderNodeTexImage"); tn.image = bpy.data.images.load(str(paths["nrm"]))
    tn.image.colorspace_settings.name = "Non-Color"
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return m


# ---------------------------------------------------------------------------
# v2.8.15 LOD1 match (Darcy Nov 22 11:38 AM option A): LOD0 -> LOD1 switch must not pop.
# A private scene renders small ortho masks (TF3-like cutout at alpha 0.5) of LOD0 and trial LOD1 builds:
# leaf coverage top + 4 side yaws, then a lit pass for mean leaf tone. The exporter scales the LOD1 clump card size
# until the coverage matches, then scales the clump albedo so the lit leaf tone matches.
# ---------------------------------------------------------------------------
LOD1_MATCH = os.environ.get("LOD1_MATCH", "1") != "0"
LOD1_MATCH_RES = int(os.environ.get("LOD1_MATCH_RES", "160"))
_LM = {}


def _lm_scene():
    if _LM.get("sc") is not None and _LM["sc"].name in bpy.data.scenes:
        return _LM["sc"]
    sc = bpy.data.scenes.new("_lod1match")
    sc.render.engine = "CYCLES"; sc.cycles.device = "CPU"; sc.cycles.use_denoising = False
    sc.cycles.max_bounces = 3; sc.cycles.transparent_max_bounces = 64
    sc.render.image_settings.file_format = "PNG"; sc.render.image_settings.color_mode = "RGB"
    sc.view_settings.view_transform = "Standard"
    sc.render.resolution_x = sc.render.resolution_y = LOD1_MATCH_RES; sc.render.resolution_percentage = 100
    w = bpy.data.worlds.new("_lm_w"); _set_use_nodes(w); sc.world = w
    sun = bpy.data.lights.new("_lm_sun", "SUN"); sun.energy = 3.5; sun.angle = 0.2
    so = bpy.data.objects.new("_lm_sun", sun); sc.collection.objects.link(so); so.rotation_euler = (math.radians(50), 0, math.radians(35))
    cd = bpy.data.cameras.new("_lm_cam"); co = bpy.data.objects.new("_lm_cam", cd); sc.collection.objects.link(co); sc.camera = co; cd.clip_end = 3000
    _LM.update(sc=sc, cam=co, sun=so, mats={})
    return sc


def _lm_mat(kind, alb, mode):
    key = (kind, str(alb), mode)
    m = _LM["mats"].get(key)
    if m is not None:
        return m
    m = bpy.data.materials.new(f"_lm_{kind}_{mode}"); _set_use_nodes(m); nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    if mode == "mask":
        sh = nt.nodes.new("ShaderNodeEmission"); sh.inputs[0].default_value = (0, 0, 1, 1) if kind == "bark" else (1, 0, 0, 1); sh.inputs[1].default_value = 1.0
    else:
        sh = nt.nodes.new("ShaderNodeBsdfPrincipled"); sh.inputs["Roughness"].default_value = 0.85 if kind == "bark" else 0.6
        if kind == "bark":
            sh.inputs["Base Color"].default_value = (0.0, 0.0, 0.0, 1.0)   # tone is measured on leaf pixels only
    if kind != "bark":
        ta = nt.nodes.new("ShaderNodeTexImage"); ta.image = bpy.data.images.load(str(alb), check_existing=True); ta.interpolation = "Closest"
        gt = nt.nodes.new("ShaderNodeMath"); gt.operation = "GREATER_THAN"; gt.inputs[1].default_value = 0.5
        nt.links.new(ta.outputs["Alpha"], gt.inputs[0])
        if mode != "mask":
            nt.links.new(ta.outputs["Color"], sh.inputs["Base Color"])
        tr = nt.nodes.new("ShaderNodeBsdfTransparent"); mx = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(gt.outputs[0], mx.inputs[0]); nt.links.new(tr.outputs[0], mx.inputs[1]); nt.links.new(sh.outputs[0], mx.inputs[2])
        nt.links.new(mx.outputs[0], out.inputs["Surface"])
    else:
        nt.links.new(sh.outputs[0], out.inputs["Surface"])
    _LM["mats"][key] = m
    return m


def _lm_measure(ob, leaf_alb, H, R, tag, tone=False):
    """Coverage (top + side yaws 0/45/90/135) and, with tone=True, mean lit leaf luminance (side 0 + top) of one LOD object.
    Coverage = leaf px / crown silhouette px (row span AND column span of leaf+wood), as Timberline's render173 check."""
    sc = _lm_scene(); co = _LM["cam"]; RES = LOD1_MATCH_RES
    tmp = ob.copy(); tmp.data = ob.data.copy(); sc.collection.objects.link(tmp); tmp.hide_render = False
    kinds = []
    for s in tmp.material_slots:
        n = (s.material.name if s.material else "").lower()
        kinds.append("leaf" if ("_leaf" in n or "_clump" in n) else "bark")
    zc = 0.5 * H; span = 1.15 * max(2 * R, H)
    views = [("top", (0, 0, H + 80), (0, 0.001, 0), 1.1 * 2 * R)] + \
            [(f"side{k}", (150 * math.sin(k * math.pi / 4), -150 * math.cos(k * math.pi / 4), zc), (0, 0, zc), span) for k in range(4)]
    tmpdir = Path(os.environ.get("TEMP", "/tmp")); res = {"masks": {}}
    def shoot(name, pos, tgt, osc):
        co.location = Vector(pos); co.rotation_euler = (Vector(tgt) - Vector(pos)).to_track_quat("-Z", "Y").to_euler()
        co.data.type = "ORTHO"; co.data.ortho_scale = osc
        fp = str(tmpdir / f"_lm_{os.getpid()}_{tag}_{name}.png"); sc.render.filepath = fp
        bpy.ops.render.render(write_still=True, scene=sc.name)
        im = bpy.data.images.load(fp); a = np.array(im.pixels[:], np.float32).reshape(RES, RES, 4); bpy.data.images.remove(im)
        try: os.remove(fp)
        except OSError: pass
        return a
    try:
        for i, s in enumerate(tmp.material_slots):
            s.link = "OBJECT"; s.material = _lm_mat(kinds[i], leaf_alb[i] if kinds[i] == "leaf" else None, "mask")
        _LM["sc"].world.node_tree.nodes["Background"].inputs[1].default_value = 0.0
        sc.cycles.samples = 1; sc.cycles.filter_width = 0.01; _LM["sun"].hide_render = True
        side = []
        for name, pos, tgt, osc in views:
            a = shoot(name, pos, tgt, osc)
            leaf = a[..., 0] > 0.5; wood = (a[..., 2] > 0.5) & ~leaf; obj = leaf | wood
            ys, xs = np.nonzero(obj)
            if len(ys) == 0:
                c = 0.0
            else:
                rows = np.zeros_like(obj); cols = np.zeros_like(obj)
                for y in np.unique(ys):
                    xx = xs[ys == y]; rows[y, xx.min():xx.max() + 1] = True
                for x in np.unique(xs):
                    yy = ys[xs == x]; cols[yy.min():yy.max() + 1, x] = True
                sil = rows & cols; c = 100.0 * float((leaf & sil).sum()) / max(1, int(sil.sum()))
            res["masks"][name] = leaf
            if name == "top": res["top"] = c
            else: side.append(c)
        res["side"] = float(np.mean(side)); res["obj_px"] = int(obj.sum())
        if tone:
            for i, s in enumerate(tmp.material_slots):
                s.material = _lm_mat(kinds[i], leaf_alb[i] if kinds[i] == "leaf" else None, "lit")
            bgn = _LM["sc"].world.node_tree.nodes["Background"]; bgn.inputs[0].default_value = (0.72, 0.80, 0.90, 1); bgn.inputs[1].default_value = 0.9
            sc.cycles.samples = 16; sc.cycles.filter_width = 1.5; _LM["sun"].hide_render = False
            lum = []
            for name, pos, tgt, osc in (views[0], views[1]):
                a = shoot("lit_" + name, pos, tgt, osc); m = res["masks"][name]
                if m.any():
                    px = np.clip(a[..., :3][m], 0, 1); lum.append(float((0.2126 * px[:, 0] + 0.7152 * px[:, 1] + 0.0722 * px[:, 2]).mean()) * 255)
            res["lum"] = float(np.mean(lum)) if lum else None
    finally:
        me = tmp.data; bpy.data.objects.remove(tmp, do_unlink=True); bpy.data.meshes.remove(me)
    return res


def _lm_iou(a, b):
    out = []
    for k in a["masks"]:
        x, y = a["masks"][k], b["masks"].get(k)
        if y is not None:
            out.append(100.0 * float((x & y).sum()) / max(1, int((x | y).sum())))
    return round(float(np.mean(out)), 1) if out else None


# ---------------------------------------------------------------------------
# Rendering (Cycles CPU; previews + LOD2 impostor)
# ---------------------------------------------------------------------------
def setup_render(samples):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = samples
    sc.cycles.use_denoising = False
    sc.cycles.max_bounces = 3
    sc.cycles.transparent_max_bounces = 64
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    if sc.world is None:
        sc.world = bpy.data.worlds.new("W")
    _set_use_nodes(sc.world)
    bg = sc.world.node_tree.nodes.get("Background")
    bg.inputs[0].default_value = (0.75, 0.82, 0.9, 1); bg.inputs[1].default_value = 0.9
    sun = bpy.data.lights.new("sun", "SUN"); sun.energy = 3.5; sun.angle = 0.2
    so = bpy.data.objects.new("sun", sun); sc.collection.objects.link(so)
    so.rotation_euler = (math.radians(50), 0, math.radians(35))
    cam = bpy.data.cameras.new("cam"); co = bpy.data.objects.new("cam", cam)
    sc.collection.objects.link(co); sc.camera = co
    return co


def render_view(co, path, rx, ry, az_deg, zc, ortho_scale=None, persp_dist=None, elev_deg=0, transparent=True, cxy=(0.0, 0.0), top_down=False):
    sc = bpy.context.scene
    sc.render.resolution_x, sc.render.resolution_y = rx, ry
    sc.render.resolution_percentage = 100
    sc.render.film_transparent = transparent
    a = math.radians(az_deg)
    if ortho_scale and top_down:   # v2.8.8: straight down, image up = +Y, image right = +X
        co.data.type = "ORTHO"; co.data.ortho_scale = ortho_scale
        co.location = (cxy[0], cxy[1], zc + 200.0)
        co.rotation_euler = (0.0, 0.0, 0.0)
        co.data.clip_end = 1000
    elif ortho_scale:
        co.data.type = "ORTHO"; co.data.ortho_scale = ortho_scale
        D = 200.0
        co.location = (cxy[0] + math.sin(a) * D, cxy[1] - math.cos(a) * D, zc)
        co.rotation_euler = (math.pi / 2, 0, a)
        co.data.clip_end = 1000
    else:
        co.data.type = "PERSP"; co.data.lens = 50
        e = math.radians(elev_deg)
        co.location = (math.sin(a) * persp_dist * math.cos(e), -math.cos(a) * persp_dist * math.cos(e),
                       zc + persp_dist * math.sin(e))
        co.rotation_euler = (math.pi / 2 - e, 0, a)
        co.data.clip_end = 2000
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    im = bpy.data.images.load(str(path))
    w, h = im.size
    px = np.empty(w * h * 4, np.float32); im.pixels.foreach_get(px)
    arr = px.reshape(h, w, 4)[::-1].copy()
    bpy.data.images.remove(im)
    return arr


def _box_mean(a, r):
    """v2.8.8: fast clamped-edge box mean (no wrap) over a (2r+1)^2 window."""
    if r < 1:
        return a.astype(np.float64)
    h, w = a.shape
    p_ = np.pad(a.astype(np.float64), r, mode="edge")
    c = np.cumsum(np.cumsum(p_, 0), 1)
    c = np.pad(c, ((1, 0), (1, 0)))
    k = 2 * r + 1
    return (c[k:k + h, k:k + w] - c[:h, k:k + w] - c[k:k + h, :w] + c[:h, :w]) / (k * k)


IMP_FILL_WIN_M = 0.45     # v2.8.8: gaps narrower than ~this read as solid crown at impostor distance
IMP_FILL_MAX_GAIN = 1.12  # v2.8.8b: side outline may gain at most 12% over the raw LOD0 render (Tester target 20%)
IMP_FILL_COVER = 0.30     # local foliage cover above which a crown pixel is filled
IMP_LEAF_LUMA = 0.90      # impostor crown luminance target as a fraction of the LOD0 leaf albedo mean
IMP_GAIN_MAX = 1.8


def impostor_densify(rgb, mask, crown_rows, win_px, max_add=None):
    """v2.8.8 (Darcy/Kara/Tester, Nov 11): far-view crowns read as sticks. Inside the live crown only,
    fill pixels whose local foliage cover >= IMP_FILL_COVER (gaps smaller than the window close; the
    outer outline moves out by < half a window); filled pixels take the local mean colour, 12% darker
    (interior self-shadow). Bare trunk below the crown base is untouched."""
    r = max(1, int(round(win_px / 2)))
    m = mask.astype(np.float64)
    cov = _box_mean(m, r)
    # v2.8.8b: only gaps ENCLOSED left and right on their own row (foliage within r on both sides) are
    # filled, so the outer outline and the gaps between whorls keep their tufty edge (no smooth blob).
    cs = np.concatenate([np.zeros((m.shape[0], 1)), np.cumsum(m, 1)], 1)
    xi = np.arange(m.shape[1])
    left = (cs[:, xi] - cs[:, np.clip(xi - r, 0, None)]) > 0
    right = (cs[:, np.clip(xi + r + 1, None, m.shape[1])] - cs[:, xi + 1]) > 0
    fill = (cov >= IMP_FILL_COVER) & left & right & crown_rows[:, None] & ~mask
    if max_add is not None and int(fill.sum()) > max_add:
        # v2.8.8b: cap the fill (sparse broadleaf/shore pine must not turn solid) - keep the most enclosed gaps
        cv = np.where(fill, cov, -1.0).ravel()
        keep = np.zeros(cv.size, bool)
        if max_add > 0:
            keep[np.argpartition(-cv, max_add - 1)[:max_add]] = True
        fill = fill & keep.reshape(fill.shape)
    if fill.any():
        num = np.dstack([_box_mean(rgb[..., c] * m, r) for c in range(3)])
        col = num / np.maximum(cov, 1e-6)[..., None] * 0.80
        rgb = np.where(fill[..., None], col, rgb)
    return rgb, mask | fill, int(fill.sum())


def build_impostor(cam, p, sk_H, live_top, b0min, b0max, sink, pack, pid, leaf_alb_path, warnings, zc_full, _cxy, span_xy):
    """v2.8.8: far-view LOD2 (3 crossed billboards + optional top card) rendered from the visible LOD0.
    Shared by run() and rebuild_impostor.py (impostor-only refresh of an existing export)."""
    res = p["texture_res"]
    imp_top = bool(p.get("impostor_top_card", True))   # v2.8.8: 4th column = top-down card (square, top of column 3)
    wv = res // 4 if imp_top else res // 3
    scale = max((b0max[2] - b0min[2]) * 1.02, span_xy * 1.04 * res / wv)
    imp_cols = []
    for k, az in enumerate((0, 60, 120)):
        arr = render_view(cam, pack / f"_imp_{k}.png", wv, res, az, zc_full, ortho_scale=scale, cxy=_cxy)
        imp_cols.append(arr)
    atlas = np.zeros((res, res, 4), np.float32)
    for k, a_ in enumerate(imp_cols):
        atlas[:, k * wv:(k + 1) * wv] = a_
    for k in range(3):
        (pack / f"_imp_{k}.png").unlink(missing_ok=True)
    top_sq = span_xy * 1.04
    if imp_top:
        arr = render_view(cam, pack / "_imp_top.png", wv, wv, 0, float(b0max[2]), ortho_scale=top_sq, cxy=_cxy, top_down=True)
        atlas[0:wv, 3 * wv:4 * wv] = arr
        (pack / "_imp_top.png").unlink(missing_ok=True)
    amask = atlas[..., 3] > 0.5
    rgb = atlas[..., :3].astype(np.float64)
    # v2.8.8: fuller far-view crowns + brightness matched to the LOD0 leaf albedo
    _H_ = float(b0max[2] - b0min[2])
    cb_z = float(p["crown_base"]) * sk_H - 0.03 * _H_
    zrow = (zc_full - scale / 2) + (1.0 - (np.arange(res) + 0.5) / res) * scale
    crown_rows = zrow >= cb_z
    px_m = scale / res
    imp_stats = {"raw_side_cover_pct": round(float(amask[:, :3 * wv].mean() * 100), 2)}
    rgb_s, m_s, nf = impostor_densify(rgb[:, :3 * wv], amask[:, :3 * wv], crown_rows, IMP_FILL_WIN_M / px_m,
                                        max_add=int(amask[:, :3 * wv].sum() * (IMP_FILL_MAX_GAIN - 1.0)))
    rgb[:, :3 * wv] = rgb_s; amask[:, :3 * wv] = m_s
    imp_stats["filled_side_px"] = nf
    if imp_top:
        _tq = rgb[0:wv, 3 * wv:4 * wv]; _tm = amask[0:wv, 3 * wv:4 * wv]
        _tq, _tm, nft = impostor_densify(_tq, _tm, np.ones(wv, bool), IMP_FILL_WIN_M / (top_sq / wv))
        rgb[0:wv, 3 * wv:4 * wv] = _tq; amask[0:wv, 3 * wv:4 * wv] = _tm
        imp_stats["filled_top_px"] = nft
        imp_stats["top_cover_pct"] = round(float(_tm.mean() * 100), 2)
    imp_stats["side_cover_pct"] = round(float(amask[:, :3 * wv].mean() * 100), 2)
    _lw = np.array([0.2126, 0.7152, 0.0722])
    try:
        _la = load_tga(leaf_alb_path).astype(np.float64) / 255.0
        _lm = _la[..., 3] > 0.5 if _la.shape[2] == 4 else np.ones(_la.shape[:2], bool)
        leaf_luma = float((_la[..., :3] @ _lw)[_lm].mean()) if _lm.any() else None
    except Exception as _e:   # never block an export on the brightness match
        leaf_luma = None; warnings.append(f"impostor brightness match skipped: {_e}")
    crown_px = amask & np.repeat(crown_rows[:, None], res, 1)
    if imp_top:
        crown_px[0:wv, 3 * wv:4 * wv] = amask[0:wv, 3 * wv:4 * wv]
    # the rendered pixel values are written to the albedo TGA as-is, so compare them directly with the leaf TGA
    if leaf_luma and crown_px.any():
        cur = float((np.clip(rgb, 0, 1) @ _lw)[crown_px].mean())
        gain_s = float(np.clip(IMP_LEAF_LUMA * leaf_luma / max(cur, 1e-4), 1.0, IMP_GAIN_MAX))
        rgb = np.where(crown_px[..., None], np.clip(rgb * gain_s, 0, 1), rgb)
        imp_stats.update(leaf_luma=round(leaf_luma, 4), crown_luma_before=round(cur, 4), gain=round(gain_s, 3),
                         crown_luma_after=round(float((rgb @ _lw)[crown_px].mean()), 4))
    imp_stats.update(top_card=imp_top, columns=4 if imp_top else 3, fill_window_m=IMP_FILL_WIN_M, fill_cover=IMP_FILL_COVER, fill_max_gain=IMP_FILL_MAX_GAIN,
                     measured="v2.8.8: % of the 3 side columns with alpha>0.5 before/after crown fill; luma = sRGB Rec.709 mean")
    rgb = rgb.astype(np.float32)
    # un-premultiply / bleed
    meanc = rgb[amask].mean(0) if amask.any() else np.array([0.2, 0.3, 0.15])
    rgb = np.where(amask[..., None], rgb, meanc)
    imp = {"alb": np.dstack([np.maximum(rgb, 0.03), amask.astype(np.float32)]),
           "nrm": np.dstack([np.full((res, res), 0.5), np.full((res, res), 0.5), np.ones((res, res)), np.ones((res, res))]),
           "mga": np.dstack([np.zeros((res, res)), np.full((res, res), float(gloss_from_rough(np.array(0.8)))),
                             np.ones((res, res))])}
    imp_paths = write_set(pack, pid, "impostor", imp)
    if p.get("debug_vflip_impostor"):   # test hook: deliberately v-flip the impostor TGAs on disk
        for _fp in imp_paths.values():
            _a = load_tga(_fp); save_tga(_fp, np.ascontiguousarray(_a[::-1]))
        warnings.append("debug_vflip_impostor: impostor textures deliberately v-flipped (test only)")
    m_imp = make_mat(f"{pid}_impostor|TN", imp_paths, alpha=True)

    # ---------- LOD2: 3 crossed billboards (+ v2.8.8 horizontal top card) ----------
    mb2 = MB()
    wq = scale * wv / res
    zlo, zhi = -sink, b0max[2]
    cam_bot = zc_full - scale / 2
    for k, az in enumerate((0, 60, 120)):
        a = math.radians(az)
        ax = Vector((math.cos(a), math.sin(a), 0))
        vs = [(zlo - cam_bot) / scale, (zhi - cam_bot) / scale]
        # v2.6.7: crop each billboard to LOD0's projected extent along its axis so the LOD2 XY bbox
        # centre matches LOD0 (leaning/asymmetric crowns); origin and UV mapping unchanged
        corners = [(-wq / 2, zlo), (wq / 2, zlo), (wq / 2, zhi), (-wq / 2, zhi)]
        ids, uvs = [], []
        for (x, z) in corners:
            ids.append(mb2.add_v(ax * x + Vector((_cxy[0], _cxy[1], z))))
            u = (k * wv + (x / wq + 0.5) * wv) / res
            v = (z - cam_bot) / scale
            uvs.append((u, v))
        nrm = Vector((-math.sin(a), -math.cos(a), 0)) * -1  # both sides; FBX keeps quad normal
        mb2.face(ids, uvs, 0, False)
    top_z = None
    if imp_top:
        # horizontal card through the crown (crown base + 40% of the live crown), footprint = LOD0 XY extent
        _cb = float(p["crown_base"]) * sk_H; _lt = live_top
        top_z = _cb + 0.40 * max(0.0, _lt - _cb)
        hq = top_sq / 2
        ids, uvs = [], []
        for (dx, dy) in ((-hq, -hq), (hq, -hq), (hq, hq), (-hq, hq)):   # CCW from above -> normal +Z
            ids.append(mb2.add_v((_cxy[0] + dx, _cxy[1] + dy, top_z)))
            uvs.append(((3 * wv + (dx / top_sq + 0.5) * wv) / res, 1.0 - wv / res + (dy / top_sq + 0.5) * wv / res))
        mb2.face(ids, uvs, 0, False)
        imp_stats["top_card_z_m"] = round(top_z, 3)
    lod2 = mb2.to_object(ELEMENT + "_tmp2", [m_imp])
    return {"res": res, "imp_top": imp_top, "wv": wv, "wq": wq, "scale": scale, "cam_bot": cam_bot,
            "imp": imp, "imp_paths": imp_paths, "m_imp": m_imp, "lod2": lod2, "imp_stats": imp_stats, "top_sq": top_sq}


def save_png(path, arr):
    h, w = arr.shape[:2]
    im = bpy.data.images.new("tmp_png", w, h, alpha=True)
    rgba = arr if arr.shape[2] == 4 else np.dstack([arr, np.ones((h, w))])
    im.pixels.foreach_set(rgba[::-1].astype(np.float32).ravel())
    im.filepath_raw = str(path); im.file_format = "PNG"; im.save()
    bpy.data.images.remove(im)


# ---------------------------------------------------------------------------
# Checks
# ---------------------------------------------------------------------------
def mesh_stats(ob):
    me = ob.data
    me.calc_loop_triangles()
    ntri = len(me.loop_triangles)
    uv = me.uv_layers[0].data
    keys = set()
    for poly in me.polygons:
        for li in poly.loop_indices:
            l = me.loops[li]
            co = me.vertices[l.vertex_index].co
            u = uv[li].uv
            keys.add((l.vertex_index, round(u.x, 5), round(u.y, 5), poly.material_index, poly.use_smooth or poly.index))
    nverts = len(keys)
    # TF3 .msh-style estimate: pos(12)+normal(12)+tangent(16)+uv(8)=48 B/vertex + 3x uint32 indices
    return ntri, nverts, nverts * 48 + ntri * 12


def uv_samples(ob, mat_index, rng, per_tri=3, max_tris=6000):
    me = ob.data; me.calc_loop_triangles()
    uv = me.uv_layers[0].data
    tris = [t for t in me.loop_triangles if t.material_index == mat_index]
    if len(tris) > max_tris:
        tris = [tris[i] for i in rng.choice(len(tris), max_tris, replace=False)]
    pts = []
    for t in tris:
        a, b, c = (uv[i].uv for i in t.loops)
        for _ in range(per_tri):
            r1, r2 = rng.random(), rng.random()
            if r1 + r2 > 1:
                r1, r2 = 1 - r1, 1 - r2
            pts.append((a.x + (b.x - a.x) * r1 + (c.x - a.x) * r2, a.y + (b.y - a.y) * r1 + (c.y - a.y) * r2))
    return np.array(pts) if pts else np.zeros((0, 2))


def sample_img(img_td, uv, flip=False):
    """img_td: top-down HxWxC; uv: Nx2 Blender UV (v up). Wraps (tiling)."""
    h, w = img_td.shape[:2]
    u = np.mod(uv[:, 0], 1.0); v = np.mod(uv[:, 1], 1.0)
    if flip:
        v = 1.0 - v
    col = np.clip((u * w).astype(int), 0, w - 1)
    row = np.clip(((1.0 - v) * h).astype(int), 0, h - 1)
    return img_td[row, col]



# ---------------------------------------------------------------------------
# FBX
# ---------------------------------------------------------------------------


def skeleton_will_fork(fork_chance: float, seed: int, leaders) -> tuple[bool, int]:
    """Mirror of the Quick-preview / build_skeleton fork gate (PCG64 first draw + leaders).
    Used by focused parity tests; build_skeleton keeps the live rng.random() roll for stream identity.
    """
    import numpy as _np
    fc = float(fork_chance)
    lo, hi = int(leaders[0]), int(leaders[1])
    if fc <= 0.0:
        return False, 1
    if fc >= 1.0:
        return True, 2 if hi < 2 else max(2, lo)
    fork = bool(_np.random.default_rng(int(seed)).random() < fc)
    if not fork:
        return False, 1
    if hi < 2:
        return False, 1
    return True, max(2, lo)

# ---------------------------------------------------------------------------
# v2.8.16 (Darcy option B, Nov 22 12:51 PM): Garry oak OLD GROWTH redesigned from scratch, crown first.
# A broad lumpy dome of 4-7 overlapping rounded lobes; a short, very thick trunk that splits low into 3-5 heavy
# crooked scaffold limbs, each growing into its own lobe (the wood ends inside the leaves); a few secondary limbs
# per lobe; leaf-carrying twigs only in the outer shell of each lobe (the part not buried in a neighbour lobe), so
# the crown reads as solid rounded masses with a sparse inside. Mature and young oak are unchanged.
# OAK_OG_V2816=0 -> the v2.8.15 old-growth oak.
# ---------------------------------------------------------------------------
OAK_OG_V2816 = os.environ.get("OAK_OG_V2816", "1") != "0"
OAKOG_TWIGS = int(os.environ.get("OAKOG_TWIGS", "100"))          # leaf twigs at Leaf fullness 0.5 (x 0.6 .. 1.4 over 0 .. 1)
OAKOG_SHELL = float(os.environ.get("OAKOG_SHELL", "0.93"))       # exposure test radius (fraction of the lobe radius)
OAKOG_CARD_OUT = float(os.environ.get("OAKOG_CARD_OUT", "0.35"))   # cards lift this much off the shell plane (outward)
OAKOG_CARD_TILT = float(os.environ.get("OAKOG_CARD_TILT", "0.35"))  # random roll of a card about its long axis (rad)
OAKOG_AREA_M = float(os.environ.get("OAKOG_AREA_M", "14.0"))   # leaf-area weight per metre of arc/twig (cards reach the leaf-size cap)
OAKOG_ARC = (0.7, 2.0)   # shell arc length of a secondary limb (rad)
OAKOG_BAND = float(os.environ.get("OAKOG_BAND", "12.0"))   # leaf band width along an arc (m): arcs are spaced about this far apart
OAKOG_LEAF_V = float(os.environ.get("OAKOG_LEAF_V", "1.0"))   # leaf albedo scale for old growth; v2.8.18: 1.0 (was 0.62 - OG leaves exported at ~37 brightness vs ~80 for other broadleaf); tone comes from the app leaf shade
OAKOG_OVL = float(os.environ.get("OAKOG_OVL", "0.5"))       # v2.8.17: min share of the centre line inside both lobes (= overlap >= 1/3 of a lobe)
OAKOG_LEAD_K = float(os.environ.get("OAKOG_LEAD_K", "0.80"))   # v2.8.17: scaffold limb base radius / trunk radius at the split (3 limbs)
OAKOG_INNER = float(os.environ.get("OAKOG_INNER", "0.15"))   # v2.8.17: share of spray cards moved onto the inner part of their limb (depth fill)
OAKOG_WIDE_W = float(os.environ.get("OAKOG_WIDE_W", "18.0"))   # v2.8.17: crowns wider than this get proportionally bigger sprays (max 1.3x)
OAKOG_TOPW = float(os.environ.get("OAKOG_TOPW", "0.6"))   # v2.8.17: arc starts favour the upper dome (top view had a thin centre on some seeds)
OAKOG_ARC_TRY = int(os.environ.get("OAKOG_ARC_TRY", "6"))   # v2.8.17: candidate arcs tried per secondary limb to avoid limb/limb overlaps
OAKOG_CROTCH = float(os.environ.get("OAKOG_CROTCH", "0.15"))   # v2.8.17: crotch vertex height above the split ring (x trunk radius)
OAKOG_CB = (0.25, 0.35)   # v2.8.17: old-growth Garry oak crown base (fraction of height) - lowest leaves of the shared dome
OAKOG_WIDE_MAX = float(os.environ.get("OAKOG_WIDE_MAX", "2.0"))
OAKOG_SEC = int(os.environ.get("OAKOG_SEC", "20"))              # secondary (shell-arc) limbs at Leaf fullness 0.5
OAKOG_TWIG_MAX = float(os.environ.get("OAKOG_TWIG_MAX", "4.4"))  # longest leaf twig (m)
OAKOG_WOOD_CAP = float(os.environ.get("OAKOG_WOOD_CAP", "0.30"))  # LOD0 wood share cap at fullness 0.5 (0.34 at 0, 0.24 at 1)
_OAKOG = [False, 0.5, {}]   # on, leaf fullness, stats of the last build


_OAKOG_LOBES = [None]   # v2.8.16: (centre, rh, rv) of the current oak old-growth crown lobes (card orientation)


def _oakog_on(p, twig_geo):
    return bool(OAK_OG_V2816 and WOOD_V2813 and twig_geo and p.get("species") == "garry_oak" and p.get("age_class") == "old_growth")


def _oakog_wsc(p):
    """v2.8.17: width scale for wide old-growth oak crowns (1.0 up to OAKOG_WIDE_W, max OAKOG_WIDE_MAX)."""
    return float(np.clip(float(p["crown_width_m"]) / OAKOG_WIDE_W, 1.0, OAKOG_WIDE_MAX))


def _oakog_sp(sp):
    """Species overrides for the lobe design (a copy: SPECIES itself is not touched)."""
    sp = dict(sp)
    for k in ("thin_cards", "thin_hw", "thin_area", "card_frac", "leaf_share", "limb_trim", "foliage_vbias", "twig_up"):
        sp.pop(k, None)
    sp.pop("inner_sprays", None)
    if OAKOG_INNER > 0:   # v2.8.17: depth fill - some sprays sit on the inner run of their limb (inside the lobe), not only the skin
        sp["inner_sprays"] = OAKOG_INNER
    sp.update(limb_end_twig=1.0, card_size=1.0, card_cluster=1, card_s_lo=0.08, lod1_twigs=True,
              limb_cards=1.0, card_clear=True, lower_sparse=0.0, card_fan=(1.4, 0.7, 1.1))
    return sp


def _fib_dirs(n):
    out = []
    ga = math.pi * (3.0 - math.sqrt(5.0))
    for i in range(n):
        z = 1.0 - 2.0 * (i + 0.5) / n; r = math.sqrt(max(0.0, 1 - z * z)); th = ga * i
        out.append(Vector((r * math.cos(th), r * math.sin(th), z)))
    return out


def _ell_d(q, lb):
    d = q - lb["c"]
    return math.sqrt((d.x / lb["rh"]) ** 2 + (d.y / lb["rh"]) ** 2 + (d.z / lb["rv"]) ** 2)


def _poly_at(pts, rads, u):
    u = min(1.0, max(0.0, u)) * (len(pts) - 1); i = min(len(pts) - 2, int(u)); t = u - i
    return pts[i].lerp(pts[i + 1], t), rads[i] + (rads[i + 1] - rads[i]) * t


def build_skeleton_oakog(p, rng, reach=1.0, limb_keep=None):
    sp = p["_sp"]; H = float(p["height_m"]); r_dbh = float(p["_r_dbh"]); full = float(_OAKOG[1])
    orng = np.random.default_rng(int(p["seed"]) * 7331 + 16)      # own stream: lobes, leaders, limbs, twigs
    n_lead = min(4, int(orng.integers(3, 6)))   # v2.8.17: 3-4 thick limbs (5 left LOD1 a 1-vertex sector -> flat 2-sided leader)
    z_f = H * float(orng.uniform(0.12, 0.17))
    Wt = 0.5 * float(p["crown_width_m"]) * reach
    lean = orng.normal(0, 0.12, 2) * r_dbh
    zs = np.linspace(0, H, 24)

    def r_trunk(z):
        return max(0.035, 1.12 * r_dbh * max(0.0, 1 - z / H) ** 0.9)
    main = Axis([(float(lean[0] * (z / H) ** 2), float(lean[1] * (z / H) ** 2), float(z)) for z in zs], [r_trunk(z) for z in zs])
    # ---- v2.8.17 lobes: ONE shared dome. A ring of 6 (5-7) rounded edge lobes low around the sides + a big crown lobe on
    # top; every lobe overlaps its neighbours by >= 1/3 (raised / widened until it does), undersides are round (rv ~ rh)
    hc = max(4.0, H - z_f)
    _wsc = _oakog_wsc(p)   # v2.8.17: wide crowns -> wider leaf bands / longer sprays (same budget)
    BAND = OAKOG_BAND * _wsc ** 0.8
    rh_c = Wt * float(orng.uniform(0.54, 0.60)); rv_c = float(np.clip(0.34 * hc, 0.62 * rh_c, 0.95 * rh_c))
    crown_lobe = {"c": Vector((float(orng.uniform(-0.06, 0.06)) * Wt, float(orng.uniform(-0.06, 0.06)) * Wt, H - rv_c)), "rh": rh_c, "rv": rv_c,
                  "lead": [], "kind": "crown"}
    n_e = 5 if Wt < 8 else 6 if Wt < 17 else 7
    phase = float(orng.uniform(0, 2 * math.pi))
    e_angs = [phase + 2 * math.pi * (j + 0.5) / n_e + float(orng.uniform(-0.16, 0.16)) for j in range(n_e)]
    z_lo = max(1.8, 0.75 * z_f, float(np.clip(p.get("crown_base") or 0.30, OAKOG_CB[0], OAKOG_CB[1])) * H)   # lowest leaves: crown base 0.25-0.35 H (v2.8.17)

    def _ovl(a, b):   # fraction of the centre-to-centre segment inside both lobes
        n_in = 0
        for t in np.linspace(0, 1, 41):
            q = a["c"].lerp(b["c"], float(t))
            if _ell_d(q, a) < 1.0 and _ell_d(q, b) < 1.0:
                n_in += 1
        return n_in / 41.0
    lobes = []
    for j, a in enumerate(e_angs):
        rh = Wt * float(orng.uniform(0.42, 0.48)); rv = float(np.clip(0.36 * hc, 0.85 * rh, 1.15 * rh))
        dc = max(0.25 * Wt, Wt - 0.97 * rh)
        zc = max(z_lo + 0.85 * rv, crown_lobe["c"].z - 1.6 * rv_c - 0.4 * rv)
        lobes.append({"c": Vector((dc * math.cos(a), dc * math.sin(a), zc)), "rh": rh, "rv": rv, "lead": [], "kind": "edge", "ang": a})
    for _it in range(30):   # >= 1/3 overlap with the crown lobe (raise the edge lobe) and with ring neighbours (widen it)
        moved = False
        for j, lb_ in enumerate(lobes):
            if _ovl(lb_, crown_lobe) < OAKOG_OVL and lb_["c"].z < crown_lobe["c"].z - 0.3:
                lb_["c"].z += 0.25; moved = True
            nb = lobes[(j + 1) % n_e]
            if _ovl(lb_, nb) < OAKOG_OVL and lb_["rh"] < 0.60 * Wt:
                for l_ in (lb_, nb):
                    l_["rh"] *= 1.03; l_["rv"] *= 1.03
                    d_ = Wt - 0.97 * l_["rh"]; d_ = max(0.25 * Wt, d_)
                    l_["c"].x, l_["c"].y = d_ * math.cos(l_["ang"]), d_ * math.sin(l_["ang"])
                moved = True
        if not moved:
            break
    lobes.append(crown_lobe)
    _OAKOG_OVL_STAT = [round(min(_ovl(lobes[j], lobes[(j + 1) % n_e]) for j in range(n_e)), 2), round(min(_ovl(l, crown_lobe) for l in lobes[:n_e]), 2)]
    # ---- scaffold limbs: a few thick crooked limbs that spread outward LOW, then rise into their edge lobe ----
    angs = []
    step_ = n_e / float(n_lead)
    for j in range(n_lead):
        li_ = int(round(j * step_)) % n_e
        angs.append(lobes[li_]["ang"]); lobes[li_]["lead"].append(j)
    for li_ in range(n_e):   # lobes without their own scaffold limb hang off the nearest one
        if not lobes[li_]["lead"]:
            a = lobes[li_]["ang"]
            lobes[li_]["lead"] = [min(range(n_lead), key=lambda q: abs(math.atan2(math.sin(angs[q] - a), math.cos(angs[q] - a))))]
    crown_lobe["lead"] = list(range(n_lead))
    c_f, _ = main.at_z(z_f); rbf = r_trunk(z_f)
    kk = OAKOG_LEAD_K * (1.0 if n_lead <= 3 else 0.92 if n_lead == 4 else 0.85)
    leaders = []
    for j, a in enumerate(angs):
        lb_ = lobes[[i for i in range(n_e) if j in lobes[i]["lead"]][0]]
        d = Vector((math.cos(a), math.sin(a), 0.0))
        base = Vector((c_f.x, c_f.y, z_f)) + d * (0.42 * rbf)
        T = lb_["c"] - Vector((lb_["c"].x, lb_["c"].y, 0.0)).normalized() * (0.25 * lb_["rh"]) - Vector((0, 0, 0.30 * lb_["rv"]))
        hv = Vector((T.x - base.x, T.y - base.y, 0.0)); hl = hv.length; hd = hv.normalized() if hl > 1e-6 else d
        side = Vector((-hd.y, hd.x, 0.0)); dz = T.z - z_f; Ll = math.hypot(hl, dz)
        e1 = side * float(orng.choice([-1, 1]) * orng.uniform(0.10, 0.16)) * Ll
        e2 = side * float(orng.normal(0, 1)) * 0.07 * Ll + hd * float(orng.normal(0, 1)) * 0.05 * Ll
        pts, rad = [], []
        _a0 = min(0.55, 1.0 * hl / max(dz, 1e-3))
        for i in range(22):
            u = i / 21.0
            out = hl * (1 - (1 - u) ** 1.7)          # outward first (low spread) ...
            zz = z_f + dz * (_a0 * u + (1 - _a0) * u ** 1.15)   # ... then up into the lobe
            _s = min(1.0, max(0.0, (zz - z_f) / (2.4 * rbf))); _e = _s * (2 - _s)
            out *= 0.08 + 0.92 * _e   # leaves the fork steeply for ~1.6 trunk radii (a flat start folded the crotch ring inward)
            off = (e1 * math.sin(math.pi * min(1.0, u / 0.6)) * (1 if u < 0.6 else 0) + e2 * math.sin(2 * math.pi * u) * (u ** 0.5)) * _e   # crooks start past the crotch
            pts.append(base + hd * out + off + Vector((0, 0, zz - z_f)))
            rad.append(max(0.10, kk * rbf * (1 - u) ** 0.45 + 0.07 * u))
        leaders.append({"axis": Axis(pts, rad), "dir": d, "ang": a, "top": float(pts[-1].z), "div_deg": round(math.degrees(math.atan2(hl, dz)), 1),
                        "_pts": pts, "_rad": rad})
    # ---- exposed shell of each lobe (outside every other lobe): where the leaves go ----
    dense = _fib_dirs(420)
    expo = []
    for li_, lb_ in enumerate(lobes):
        pts_ = []
        for v in dense:
            q = lb_["c"] + Vector((v.x * lb_["rh"], v.y * lb_["rh"], v.z * lb_["rv"])) * OAKOG_SHELL
            if q.z < 1.2 or any(_ell_d(q, o) < 0.97 for k, o in enumerate(lobes) if k != li_):
                continue
            pts_.append(v)
        area = 4 * math.pi * ((lb_["rh"] ** 2 * 2 + lb_["rv"] ** 2) / 3.0)   # ~ellipsoid surface
        expo.append((pts_, area * len(pts_) / len(dense)))
    A_shell = sum(a for _, a in expo)

    def _shell(lb_, v, f_):
        return lb_["c"] + Vector((v.x * lb_["rh"], v.y * lb_["rh"], v.z * lb_["rv"])) * f_
    # ---- secondary limbs: from the lobe's scaffold limb up to the shell, then along it (an arc just under the leaves) ----
    n_sec = max(len(lobes) * 2, int(round(OAKOG_SEC * (0.85 + 0.3 * full))))
    if limb_keep is not None:   # v2.8.16: over the wood cap -> rebuild with fewer, longer arcs spread over the same shell
        n_sec = max(4, min(n_sec, int(limb_keep)))
    limbs = []; lid = 0; covered = []
    def _gap(q):
        return min(BAND, min(((q - c_).length for c_ in covered), default=BAND))
    _allc = [(li_, d_) for li_, (dirs_, a_) in enumerate(expo) for d_ in dirs_]
    _lcnt = [0] * len(lobes)

    def _starts():
        # v2.8.16: global greedy spread - each arc starts where the exposed crown shell (any lobe) is least covered by
        # earlier arcs and runs towards the emptiest shell, so the leaf bands tile the whole dome instead of bunching
        for _n in range(n_sec if _allc else 0):
            idx = orng.choice(len(_allc), min(260, len(_allc)), replace=False)
            li_, v = max((_allc[i] for i in idx), key=lambda e_: _gap(_shell(lobes[e_[0]], e_[1], 0.86)) * (1.0 if e_[1].z > -0.45 else 0.75) * (1.0 + OAKOG_TOPW * max(0.0, e_[1].z) * (1.0 if lobes[e_[0]]["kind"] == "crown" else 0.5)))
            _lcnt[li_] += 1
            yield li_, v, _lcnt[li_] - 1
    _bi_st = [_trunk_to_split(main, z_f)] + [ld_["axis"] for ld_ in leaders]; _bi_caps = []
    for _g in (0,):
        for li_, v, q_i in _starts():
            lb_ = lobes[li_]
            j = lb_["lead"][q_i % len(lb_["lead"])]
            ld = leaders[j]
            u0 = float(orng.uniform(0.60, 0.97)) if lb_["kind"] == "crown" else float(orng.uniform(0.50, 0.98)) if lb_["kind"] == "edge" else float(orng.uniform(0.40, 0.75))
            C, r_l = _poly_at(ld["_pts"], ld["_rad"], u0)
            r_e = max(1.0, (_shell(lb_, v, 0.86) - lb_["c"]).length)
            _ang = float(np.clip(A_shell / (BAND * n_sec) / r_e * float(orng.uniform(0.85, 1.15)), OAKOG_ARC[0], OAKOG_ARC[1]))
            cands = []
            for _try in range(12):
                ax_ = v.cross(Vector(orng.normal(0, 1, 3))).normalized()
                v2c = (Matrix.Rotation(_ang, 3, ax_) @ v).normalized()
                sc = 0.0
                for k_ in range(1, 7):
                    d_ = v.slerp(v2c, k_ / 6.0); q = _shell(lb_, d_, 0.86)
                    if d_.z < -0.80 or q.z < 1.5 or any(_ell_d(q, o) < 0.97 for kk_, o in enumerate(lobes) if kk_ != li_):
                        sc -= BAND
                    else:
                        sc += _gap(q)
                cands.append((sc, v2c))
            cands.sort(key=lambda c_: -c_[0])
            E = _shell(lb_, v, 0.86)
            dv = E - C
            if dv.length < 1.0:
                continue
            S = C + dv.normalized() * (0.6 * r_l)
            mid = S.lerp(E, 0.5) + Vector((0, 0, 0.10 * (E - S).length))
            L1 = (E - S).length
            pick = None
            for _ci, (_sc, v2) in enumerate(cands[:OAKOG_ARC_TRY]):   # v2.8.17: first well-scored arc that clears the limbs/stems already
                if _ci and _sc < 0.5 * cands[0][0]:                    # placed (branch_intersections), else the best-scored one
                    break
                arc = sum((_shell(lb_, v.slerp(v2, k / 8.0), 0.86) - _shell(lb_, v.slerp(v2, (k + 1) / 8.0), 0.86)).length for k in range(8))
                L = L1 + arc; s1 = L1 / L

                def P(s, S=S, E=E, mid=mid, v=v, v2=v2, lb_=lb_, s1=s1):
                    if s <= s1:
                        t = s / s1
                        return (S * (1 - t) ** 2 + mid * (2 * t * (1 - t)) + E * t * t)
                    t = (s - s1) / (1 - s1)
                    return _shell(lb_, v.slerp(v2, t), 0.86)
                rb = float(np.clip(0.035 + 0.008 * L, 0.06, min(0.16, 0.55 * r_l)))
                _pts = [P(k / 4.0) for k in range(5)]
                cand = (v2, arc, L, s1, P, rb, _pts)
                if pick is None:
                    pick = cand
                if not _limb_hits(_pts, 0.6 * rb, ld["axis"], _bi_st, _bi_caps, j + 1):
                    pick = cand; break
            v2, arc, L, s1, P, rb, _pts = pick
            _bi_caps.append((_pts, 0.6 * rb, j + 1))
            for k_ in range(0, 9):
                covered.append(_shell(lb_, v.slerp(v2, k_ / 8.0), 0.86))
            tl = float(np.clip((S.z - z_f) / max(1e-3, H - z_f), 0.0, 1.0))
            limbs.append({"P": P, "L": L, "rb": rb, "z": S.z, "t": tl, "owner": j + 1, "area": OAKOG_AREA_M * arc, "tube": True, "lid": lid,
                          "collar": True, "_lobe": li_, "_s_lo": s1, "_arc": (v, v2), "_s1": s1, "_follow": True})
            lid += 1
    # ---- leaf twigs: off the arcs, along the shell (tangent), so the cards tile the lobe surface ----
    n_tw_tot = max(12, int(round(OAKOG_TWIGS * (0.8 + 0.4 * full))))
    _tlen = OAKOG_TWIG_MAX * (0.85 + 0.30 * full) * _wsc ** 0.8   # fuller -> wider leaf bands (lobes close up)
    arcs = [l for l in limbs if l.get("_arc")]
    A_arc = sum(l["area"] for l in arcs)   # (all arcs carry the same area per metre)
    n_twig = 0
    for lb in arcs:
        lb_ = lobes[lb["_lobe"]]; v, v2 = lb["_arc"]; s1 = lb["_s1"]
        n = max(1, int(round(n_tw_tot * lb["area"] / max(1e-6, A_arc))))
        for k in range(n):
            t = (k + 0.5) / n
            s = s1 + (1 - s1) * (0.10 + 0.88 * t)
            o = lb.setdefault("_Pw", built_path(lb))(s); vn = v.slerp(v2, (s - s1) / (1 - s1)).normalized()
            nrm_ = Vector((vn.x / lb_["rh"], vn.y / lb_["rh"], vn.z / lb_["rv"])).normalized()   # ellipsoid normal
            tan = (lb["_Pw"](min(1.0, s + 0.02)) - lb["_Pw"](max(0.0, s - 0.02))); tan = tan.normalized() if tan.length > 1e-6 else Vector((1, 0, 0))
            sg = 1 if (k + lb["lid"]) % 2 == 0 else -1
            dvec = (nrm_.cross(tan) * sg + tan * float(orng.uniform(-0.35, 0.35)) + nrm_ * 0.18).normalized()
            Lt = float(orng.uniform(0.65, 1.0)) * _tlen
            rbp = float(np.interp(s, TUBE_SS, [lb["rb"], lb["rb"] * 0.7, lb["rb"] * 0.45, 0.012]))
            o2_ = o + dvec * (0.7 * rbp)

            def PB(s_, o=o2_, d=dvec, Lt=Lt, nrm_=nrm_):
                return o + d * (Lt * s_) - nrm_ * (0.10 * Lt * s_ * s_)   # bends back towards the shell
            tl = float(np.clip((o.z - z_f) / max(1e-3, H - z_f), 0.0, 1.0))
            limbs.append({"P": PB, "L": Lt, "rb": 0, "z": o.z, "t": tl, "owner": lb["owner"], "area": OAKOG_AREA_M * Lt, "tube": False, "twig": True,
                          "lid": lb["lid"], "rb_parent": min(0.8 * rbp, 0.06), "tube_end": 0.85, "twig_r": (0.8, 0.035, 0.010), "_lobe": lb["_lobe"]})
            n_twig += 1
        # terminal twig: carries the arc on past its blunt tip, so the limb tip ends inside leaves
        o = lb["_Pw"](0.97); tan = (lb["_Pw"](1.0) - lb["_Pw"](0.93)).normalized()
        vn = v2; nrm_ = Vector((vn.x / lb_["rh"], vn.y / lb_["rh"], vn.z / lb_["rv"])).normalized()
        dvec = (tan + nrm_ * 0.15).normalized(); Lt = 0.75 * _tlen
        rbp = float(np.interp(0.97, TUBE_SS, [lb["rb"], lb["rb"] * 0.7, lb["rb"] * 0.45, 0.012]))

        def PB(s_, o=o, d=dvec, Lt=Lt, nrm_=nrm_):
            return o + d * (Lt * s_) - nrm_ * (0.10 * Lt * s_ * s_)
        limbs.append({"P": PB, "L": Lt, "rb": 0, "z": o.z, "t": float(np.clip((o.z - z_f) / max(1e-3, H - z_f), 0.0, 1.0)), "owner": lb["owner"],
                      "area": OAKOG_AREA_M * Lt, "tube": False, "twig": True, "lid": lb["lid"], "rb_parent": min(0.8 * max(rbp, 0.02), 0.06),
                      "tube_end": 0.85, "twig_r": (0.8, 0.035, 0.010), "_lobe": lb["_lobe"]})
        n_twig += 1
        lb["area"] = 0.0   # the arc itself carries no cards (its twigs do): no bare limb tip past a card
    n_budget_drop = 0
    if limb_keep is not None:   # wood over the cap: drop the shortest secondary limbs; their twigs move to the scaffold tip
        tubes = [l for l in limbs if l["tube"]]
        if len(tubes) > limb_keep:
            drop = {l["lid"] for l in sorted(tubes, key=lambda l: l["L"])[:len(tubes) - limb_keep]}
            limbs = [l for l in limbs if l["lid"] not in drop]   # v2.8.16: a dropped arc takes its twigs with it (no floating twigs)
            n_budget_drop = len(drop)
    _OAKOG_LOBES[0] = [(l["c"].copy(), l["rh"], l["rv"]) for l in lobes]
    _OAKOG[2] = {"lobes": [{"kind": l["kind"], "c": [round(l["c"].x, 2), round(l["c"].y, 2), round(l["c"].z, 2)], "rh": round(l["rh"], 2), "rv": round(l["rv"], 2)} for l in lobes],
                 "scaffold_limbs": n_lead, "split_m": round(z_f, 2), "secondary_limbs": sum(1 for l in limbs if l["tube"]), "twigs": n_twig,
                 "twigs_target": n_tw_tot, "limbs_dropped_for_wood_cap": n_budget_drop,
                 "edge_lobes": n_e, "min_overlap_ring": _OAKOG_OVL_STAT[0], "min_overlap_crown": _OAKOG_OVL_STAT[1], "design": "v2.8.17 shared dome"}
    return {"ldroop": 0.0, "H": H, "fork": True, "z_f": z_f, "n_lead": n_lead, "main": main, "leaders": leaders, "limbs": limbs,
            "Rc": Wt, "snag": False, "_forkB": True, "snag_len_m": 0.0, "stem_clearance_m": None, "live_top_m": round(H, 3), "snag_spikes": 0,
            "limbs_dropped": 0, "limbs_dropped_budget": n_budget_drop, "dead_stubs": 0, "arch": p.get("foliage_archetype", "broadleaf"),
            "multistem": False, "droop_z": None, "v26": bool(sp.get("v26")), "scaffold": float(sp.get("scaffold", 0.0)), "tip_hang": 0.0,
            **({k: sp[k] for k in ("card_cluster", "card_s_lo", "card_pin", "card_size", "card_fan", "limb_cards", "card_tilt", "card_tilt_up",
                                   "card_hand", "tip_grow", "inner_sprays", "card_tilt_dist") if k in sp}),
            "lean_top_m": 0.0, "kinks": [], "_oakog": True}


def build_skeleton(p, rng, reach=1.0, limb_keep=None):
    if _WILLOW[0]:   # v2.9.0 weeping willow
        return build_skeleton_willow(p, rng, reach, limb_keep)
    if _OAKOG[0]:   # v2.8.16 old-growth Garry oak: lobe-first design
        return build_skeleton_oakog(p, rng, reach, limb_keep)
    sp = p["_sp"]
    H = float(p["height_m"])
    r_dbh = p["_r_dbh"]
    fork = rng.random() < p["fork_chance"]
    _fhj = float(np.random.default_rng(int(p["seed"]) * 9173 + 5).uniform(-0.22, 0.22))   # step-B: more fork-height variance (own stream)
    z_f = float(np.clip(p["fork_height"] * (1 + _fhj), 0.03, 0.6)) * H if fork else None
    n_lead = int(rng.integers(sp["leaders"][0], sp["leaders"][1] + 1)) if fork else 1
    if fork and n_lead < 2:   # v2.8.1: a 1-leader "fork" (young conifers, some shore pines) is not a fork
        # Split/Always (chance>=1) must still produce a real multi-leader split even when the
        # growth-form leaders table is (1,1) (sheltered shore pine). Auto mid-chance keeps the cancel.
        if float(p["fork_chance"]) >= 1.0:
            n_lead = 2
        else:
            fork, z_f = False, None
    n_stem = int(sp.get("stem_count", 1))
    multistem = n_stem > 1
    if multistem:   # v2.6: 2-6 stems from one shared root flare / bury (continuous low fork)
        fork, n_lead = True, n_stem
        z_f = float(max(0.35, min(0.9, 0.035 * H)))
        if p.get("_ms_z") is not None:   # v2.7.6: split below ground
            z_f = float(p["_ms_z"])
    sv = float(sp.get("seed_var", 1.0))
    sway = rng.normal(0, 0.012 * H, 2) * (sv if sv != 1.0 else 1) * float(sp.get("sway_mult", 1.0))   # v2.6.8b sway_mult (narrow larch)
    ws = float(p.get("wind_sweep", 0.0)); wd = math.radians(float(p.get("wind_dir", 0.0)))
    # age-class extras use their own seeded stream so 'mature' draws stay identical to v2.0
    arng = np.random.default_rng(int(p["seed"]) * 7919 + 313)
    snag = bool(arng.random() < p["snag_top_chance"])
    snag_len = float(arng.uniform(*sp["snag_frac"])) * H if snag else 0.0

    def r_trunk(z, top):
        return max(0.035, 1.12 * r_dbh * max(0.0, 1 - z / top) ** 0.9)

    kinks = trunk_kinks(p, H)
    zs = np.linspace(0, H, 24) if not kinks else np.linspace(0, H, 120)  # denser axis so bends stay smooth
    def _kx(z):
        return kink_offset(kinks, z)
    z24 = np.linspace(0, H, 24)   # sway sampled exactly as v2.2, then linearly resampled -> base unchanged
    sx = np.interp(zs, z24, sway[0] * (z24 / H) ** 2); sy = np.interp(zs, z24, sway[1] * (z24 / H) ** 2)
    tlean = float(p.get("trunk_lean", 0.0))
    if tlean > 0:   # lean towards wind_dir: zero offset at z=0 (origin/base/sink unchanged), quadratic to 0.40*H*trunk_lean at the top
        lean = 0.40 * H * tlean * (zs / H) ** 2
        sx = sx + lean * math.cos(wd); sy = sy + lean * math.sin(wd)
    snu = float(sp.get("trunk_sinuous", 0.0))
    if snu > 0:   # v2.6.5 madrone: S-curved bole, own RNG stream, zero offset at z=0 (base/sink unchanged)
        srng_ = np.random.default_rng(int(p["seed"]) * 5527 + 41)
        ph1, ph2, a2 = srng_.uniform(0, 2 * math.pi, 3)
        uz = zs / H
        amp = snu * 0.05 * H * np.sin(math.pi * np.clip(uz / 0.9, 0, 1)) * np.minimum(1.0, uz / 0.15)
        wav = np.sin(2.6 * math.pi * uz + ph1)
        sx = sx + amp * wav * math.cos(a2) + 0.5 * amp * np.sin(4.1 * math.pi * uz + ph2) * -math.sin(a2)
        sy = sy + amp * wav * math.sin(a2) + 0.5 * amp * np.sin(4.1 * math.pi * uz + ph2) * math.cos(a2)
    ldroop = float(sp.get("leader_droop", 0.0))
    droop_z = None
    if ldroop > 0 and not fork:   # v2.6 nodding leader (hemlock): top bends over, own RNG stream
        Ld = max(1.5, 0.09 * H); droop_z = H - Ld
        dz_ = np.random.default_rng(int(p["seed"]) * 3301 + 11).uniform(0, 2 * math.pi)
        zs = np.union1d(zs, np.linspace(droop_z, H, 16))
        sx = np.interp(zs, z24, sway[0] * (z24 / H) ** 2); sy = np.interp(zs, z24, sway[1] * (z24 / H) ** 2)
        if tlean > 0:
            lean = 0.40 * H * tlean * (zs / H) ** 2
            sx = sx + lean * math.cos(wd); sy = sy + lean * math.sin(wd)
        u_ = np.clip((zs - droop_z) / Ld, 0, 1)
        sx = sx + 0.9 * ldroop * Ld * u_ ** 2 * math.cos(dz_); sy = sy + 0.9 * ldroop * Ld * u_ ** 2 * math.sin(dz_)
    main = Axis([(float(sx[i]) + _kx(z)[0], float(sy[i]) + _kx(z)[1], z) for i, z in enumerate(zs)],
                [r_trunk(z, H) for z in zs])
    leaders = []
    if fork:
        phase = rng.uniform(0, 2 * math.pi)
        base, rb = main.at_z(z_f)
        if z_f < 0:
            base = Vector(base); base.z = z_f
        for j in range(n_lead):
            ang = phase + 2 * math.pi * (j + 0.5) / n_lead
            d = Vector((math.cos(ang), math.sin(ang), 0))
            if multistem:
                top = H * rng.uniform(0.72, 1.0) if j else H
                div = math.radians(float(sp.get("stem_splay", 12.0)) * rng.uniform(0.75, 1.15))
            else:
                top = H * rng.uniform(0.86, 1.0) if j else H
                div = math.radians(rng.uniform(*sp.get("fork_div", (10, 25))))   # divergence at the crotch
            kk = sp.get("fork_kk", 0.16) * H                              # out-then-up: candelabra curve length
            arch = float(sp.get("stem_arch", 0.0))
            pts, rad = [], []
            # v2.6.3: stems start on offset footprints of the shared flare, far enough apart that neighbouring stem
            # circles do not overlap (centre spacing 2*o*sin(pi/n) >= 1.1 * (r_i + r_j)), and lean away from the centroid
            o_ms = max(0.45 * rb, 1.1 * (1.25 / math.sqrt(n_lead)) * rb / math.sin(math.pi / n_lead)) if multistem else 0.0
            if multistem and sp.get("stem_gap_min_m"):   # v2.6.4: absolute minimum surface gap between neighbouring stems
                o_ms = max(o_ms, (2 * (1.25 / math.sqrt(n_lead)) * rb + float(sp["stem_gap_min_m"])) / (2 * math.sin(math.pi / n_lead)))
            for z in np.linspace(z_f, top, 22):
                dz = z - z_f
                if multistem:   # near-straight splayed stems; stem_arch bows them outward towards the tip
                    out = o_ms + math.tan(div) * dz * (1 + arch * dz / max(1e-3, top - z_f))
                    k = 1.25 / math.sqrt(n_lead)
                else:
                    _Lfz = 3.0 * rb   # step-B: nearly parallel off the crotch, curving apart after a fused length ~ thickness
                    out = 0.42 * rb + math.tan(div) * kk * (1 - math.exp(-dz / kk)) * (dz / (dz + _Lfz))
                    k = 0.70 if n_lead == 2 else 0.62
                    if sp.get("fork_lead_k"):
                        k = float(sp["fork_lead_k"]) * (1.0 if n_lead == 2 else 0.84)
                pts.append(base + d * out + Vector((0, 0, dz)))
                rad.append(max(0.03, k * rb * max(0.0, 1 - dz / (top - z_f)) ** 0.9))
            leaders.append({"axis": Axis(pts, rad), "dir": d, "ang": ang, "top": top,
                            "div_deg": round(math.degrees(div), 1)})
    stem_clear = None
    if multistem:   # v2.6.3 min-separation check: surface clearance between every stem pair along the stems
        stem_clear = 1e9
        for a_ in range(n_lead):
            for b_ in range(a_ + 1, n_lead):
                A_, B_ = leaders[a_], leaders[b_]
                for z in np.linspace(z_f, min(A_["top"], B_["top"]) - 0.3, 40):
                    ca, ra = A_["axis"].at_z(z); cb_, rb_ = B_["axis"].at_z(z)
                    stem_clear = min(stem_clear, (ca - cb_).length - ra - rb_)
        stem_clear = round(float(stem_clear), 4)
    Hl = H - snag_len                    # live crown top (= H unless snag top)
    for ld in leaders:
        if snag:
            ld["live_top"] = ld["top"] - snag_len
    cb = p["crown_base"] * H
    n_dropped = 0
    n_budget_drop = 0
    Rc = 0.5 * float(p["crown_width_m"]) * reach
    n_limbs = max(8, int(round(sp["limbs_per_m"] * density_mult(p.get("branch_density", 0.5))
                               * (Hl - cb) * (1.25 if fork else 1.0) * (1.4 if multistem else 1.0))))   # step-B: +40% = inner limbs on split trees
    irng = np.random.default_rng(int(p["seed"]) * 6833 + 71)
    limbs = []
    _caps = []; _n_rej = [0]; _n_trej = [0]; _n_tmir = [0]   # v2.6.9 shore pine: accepted limb capsules (pts, r, owner)
    _stems = [main] + [l["axis"] for l in leaders if l.get("axis") is not None]
    golden = math.radians(137.5)
    phi0 = rng.uniform(0, 2 * math.pi)
    whorl = int(sp.get("whorl", 0))
    crook = float(sp.get("limb_crook", 0.0))
    grng = np.random.default_rng(int(p["seed"]) * 4409 + 29)   # v2.6 extras: own stream (gaps, crook elbows)
    for i in range(n_limbs):
        if whorl > 0:   # v2.6 fir: flat layered whorls, evenly spaced azimuths per tier
            ntier = max(1, -(-n_limbs // whorl)); tier = i // whorl
            t = (tier + 0.5 + rng.uniform(-0.06, 0.06)) / ntier
            phi = phi0 + tier * 0.9 + 2 * math.pi * (i % whorl) / whorl + rng.normal(0, 0.15)
        else:
            t = (i + rng.uniform(0.25, 0.75)) / n_limbs
            if sp.get("limb_t_jit"):   # v2.6.9 oak: no regular rung spacing (own stream)
                t = float(np.clip(t + grng.uniform(-1, 1) * float(sp["limb_t_jit"]) / n_limbs, 0.0, 1.0))
            phi = phi0 + i * golden + rng.normal(0, 0.2)
        z = cb + t * (Hl - cb) * 0.95
        _innerB = False
        if fork and z > z_f + 0.5:
            j = i % n_lead
            ld = leaders[j]
            if z > ld.get("live_top", ld["top"]) - 0.4:
                ld = leaders[0]; j = 0
            ax = ld["axis"]
            _ps = sp.get("lead_phi_spread", 2.2)
            if not multistem:   # v2.6.4: forked crowns also grow limbs into the fork gap / towards the viewer (was outward only)
                _ps = max(_ps, FORK_PHI_SPREAD)
            phi = ld["ang"] + rng.uniform(-_ps, _ps)
            if sp.get("limb_out"):   # v2.6.5: pull leader limbs towards the leader's outward side (spreading crown)
                phi = ld["ang"] + (phi - ld["ang"]) * (1.0 - float(sp["limb_out"]))
            _innerB = multistem and irng.random() < 0.4 / 1.4
            if _innerB:   # step-B: inner limb into the split's centre, slightly shorter
                phi = ld["ang"] + math.pi + irng.uniform(-0.8, 0.8)
            tl = min(1.0, (z - cb) / max(1e-3, ld.get("live_top", ld["top"]) - cb))
            Rloc = Rc * (0.60 if multistem else 0.80 if n_lead == 2 else 0.72)
            owner = j + 1
        else:
            ax = main; tl = t; Rloc = Rc; owner = 0
        prof = (1 - tl) ** 0.80 * (0.80 + 0.20 * min(1.0, tl / 0.05))
        if sp.get("juv_taper"):   # v2.6.7 young conifer: even straight taper, widest at the ground (full low cone)
            prof = (1 - tl) ** float(sp["juv_taper"])
        ft = sp.get("flat_top", 0.0)
        if ft:   # flat/rounded top: keep limbs long nearly to the apex
            fe = sp.get("flat_top_exp", 3.5)
            prof = (1 - ft) * prof + ft * (1 - tl ** fe) ** (0.6 if fe <= 3.5 else 0.35) * (0.80 + 0.20 * min(1.0, tl / 0.05))
        if sp.get("crown_shape") == "ellipse":   # v2.6 broadleaf: rounded/oval crown, widest at crown_peak
            pk = float(sp.get("crown_peak", 0.35))
            dd_ = (tl - pk) / (1 - pk) if tl > pk else (pk - tl) / pk
            prof = 0.35 * (1 - tl) + 0.65 * max(0.0, 1 - dd_ * dd_) ** 0.5
            cf = float(sp.get("crown_fill", 0.0))
            if cf > 0:   # v2.6.5: fuller dome - limbs stay long from the crown base to high up, rounded top
                prof = (1 - cf) * prof + cf * (0.55 + 0.45 * min(1.0, tl / 0.25)) * max(0.0, 1 - tl ** float(sp.get("crown_fill_exp", 2.6))) ** 0.5
        c, r_here = ax.at_z(z)
        jit = rng.uniform(0.88, 1.1)
        if sv != 1.0:
            jit = 1.0 + (jit - 0.99) * sv
        if ws > 0:  # downwind limbs longer, windward stunted; azimuth drawn towards downwind
            phi += 0.45 * ws * math.sin(wd - phi)
            jit *= 1.0 + 0.45 * ws * math.cos(phi - wd)
        L = max(sp.get("min_limb", 0.15 if sp.get("larch_v267") else 0.5), (Rloc * prof - r_here) * max(0.3, jit))
        if fork and z > z_f + 0.5 and _innerB:
            L *= 0.8
        if sp.get("larch_v267"):   # v2.6.8 larch: short limbs allowed (very narrow spire, 0.13-0.22 W/H)
            L = max(L, (0.15 + 0.5 * r_here) * min(1.0, reach))   # v2.6.8b: floor follows the width iteration
        elif sp.get("v26") and not sp.get("juv_taper"):   # v2.6: limbs always reach well clear of a fat trunk (no buried stub limbs)
            L = max(L, float(sp.get("limb_floor", 0.5)) + 2.0 * r_here)
        elif sp.get("juv_taper"):
            L = max(0.25 + 1.5 * r_here, L)
        e0 = sp["limb_elev"][0] + (sp["limb_elev"][1] - sp["limb_elev"][0]) * tl ** 1.2
        if sp.get("crown_shape") == "ellipse" and L * math.sin(e0) > 0.97 * H - z:   # keep upright limbs under H
            e0 = math.asin(max(-0.2, min(1.0, (0.97 * H - z) / L)))
        droop = sp["limb_droop"] * (1 - tl)
        hook = sp["limb_hook"] * (1 - 0.5 * tl)
        d = Vector((math.cos(phi), math.sin(phi), 0))
        side = Vector((-d.y, d.x, 0))
        bend = rng.normal(0, 0.06) * (sv if sv != 1.0 else 1)

        def P(s, c=c, d=d, side=side, L=L, e0=e0, droop=droop, hook=hook, bend=bend, r_here=r_here):
            x = L * s * math.cos(e0) * (1 - 0.08 * s)
            zz = L * (math.sin(e0) * s - droop * math.sin(math.pi * s) * s + hook * s ** 3)
            return c + d * (r_here * 0.6 + x) + side * (bend * L * s * s) + Vector((0, 0, zz))
        if crook > 0:   # v2.6 elbowed limbs: offsets at the tube stations (s=0.33/0.66) -> visible elbows
            o1 = Vector(grng.normal(0, 1, 3)); o2 = Vector(grng.normal(0, 1, 3))
            o1.z *= 0.6; o2.z *= 0.6
            o1 = o1.normalized() * crook * 0.16 * L; o2 = (o2.normalized() - o1.normalized() * 0.6).normalized() * crook * 0.13 * L

            def P(s, P0=P, o1=o1, o2=o2):
                if s <= 0.33:
                    off = o1 * (s / 0.33)
                elif s <= 0.66:
                    off = o1.lerp(o2, (s - 0.33) / 0.33)
                else:
                    off = o2 * (1 - 0.5 * (s - 0.66) / 0.34)
                return P0(s) + off
        def P(s, P0=P):   # v2.6.8: drooping low limbs never dip below ground (LOD0 z_min = -sink on every LOD)
            q = P0(s)
            _gc = float(sp.get("ground_clear", 0.12))   # v2.6.9 hemlock 0.5 m
            if _SLOPE[0]:   # v2.6.10 conifers: wood stays above the 30 deg uphill ground cone (+ card hang allowance)
                _gc = max(_gc, slope_floor(q.x, q.y, _SLOPE[2]))
            if q.z < _gc:
                q = Vector((q.x, q.y, _gc - 0.04 * (1 - math.exp((q.z - _gc) / 0.3))))
            return q
        rb = max(0.025, 0.012 + 0.016 * L) * sp["limb_thick"]
        if sp.get("scaffold", 0.0) > 0:   # v2.6 heavy low scaffold limbs
            rb *= 1.0 + sp["scaffold"] * (1 - tl) ** 2
        A = sp["foliage_k"] * L * L
        if sp.get("foliage_vbias"):   # v2.6.6b oak: card budget biased to the crown top / upper shell, open low limb tips
            A *= (1.0 - float(sp["foliage_vbias"])) + float(sp["foliage_vbias"]) * 2.2 * tl ** 0.8
        if sp["lower_sparse"] > 0 and tl < 0.5 and arng.random() < sp["lower_sparse"] * (1 - tl / 0.5):
            n_dropped += 1
            continue
        if sp.get("gap_chance", 0.0) > 0 and grng.random() < sp["gap_chance"] * (1 - 0.6 * tl):   # v2.6 gappy crown
            n_dropped += 1
            continue
        lid = i
        if sp.get("limb_reject") or _BLFIX[0] or (fork and not multistem):   # step-B: forked crowns too. v2.6.9: capsule test vs other stems and accepted limbs; rotate (+-25/50 deg) or reject
            _ok = None
            for _dphi in (0.0, 0.44, -0.44, 0.87, -0.87):
                if _dphi:
                    _d2 = Vector((math.cos(phi + _dphi), math.sin(phi + _dphi), 0)); _s2 = Vector((-_d2.y, _d2.x, 0))
                    _ca = Vector((c.x, c.y, z))
                    _P1 = (lambda s, Pf=P, ca=_ca, ang=_dphi: ca + Matrix.Rotation(ang, 3, "Z") @ (Pf(s) - ca))
                else:
                    _P1 = P
                _pts = [_P1(k / 4.0) for k in range(5)]
                if not _limb_hits(_pts, rb, ax, _stems, _caps, owner, own=bool(sp.get("twig_reject")) and _TREJ[0]):
                    _ok = (_P1, _pts); break
            if _ok is None:
                _n_rej[0] += 1; n_dropped += 1
                continue
            P = _ok[0]; _caps.append((_ok[1], rb, owner))
        limbs.append({"P": P, "L": L, "rb": rb, "z": z, "t": tl, "owner": owner,
                      "area": A * 0.4, "tube": True, "lid": lid, **({"collar": True} if (sp.get("limb_reject") or _BLFIX[0]) else {})})
        # 2nd-order branchlets: short, drooping, alternate sides; carry sprays only (no tube)
        nb = int(sp.get("twigs_per_limb", 4))
        Pt = built_path({"P": P}) if sp.get("twig_on_built") else P   # v2.6: twigs start on the built limb wood
        for b in range(nb):
            _s0 = float(sp.get("twig_s0", 0.25))   # v2.6.6: twigs only on the outer limb (oak)
            sb = _s0 + (0.85 - _s0) * (b + 0.5) / nb
            o = Pt(sb)
            tan = (Pt(min(1, sb + 0.03)) - Pt(sb - 0.03)).normalized()
            _tws = sp.get("twig_from_surface")
            hz = Vector((-tan.y, tan.x, 0))
            hz = hz.normalized() if hz.length > 1e-6 else side
            sg = 1 if b % 2 == 0 else -1
            bdir = (tan * 0.55 + hz * sg * sp.get("twig_spread", 0.85)).normalized()
            lb = max(sp.get("min_twig", 0.15 if sp.get("larch_v267") else 0.4), sp.get("twig_len", 0.42) * L * (1 - 0.45 * sb))
            dr = sp.get("twig_droop", 0.45) * (1 - 0.5 * tl)
            _tu = sp.get("twig_up")
            if _tu and b % int(_tu[2]) == 0:   # v2.6.6b oak: upward secondary sub-branches from the limb's upper side (domed top)
                bdir = (tan * 0.35 + hz * sg * 0.35 + Vector((0, 0, float(_tu[0])))).normalized()
                lb = lb * float(_tu[1]) * (1.0 + 0.5 * (1 - tl)); dr = 0.0
            _upf = bool(_tu and b % int(_tu[2]) == 0)
            if _tws:   # v2.6.6 oak: twig starts just inside the limb bark surface, not on the fat limb's axis
                o = o + bdir * (0.85 * float(np.interp(sb, TUBE_SS, [rb, rb * 0.7, rb * 0.45, 0.012])))

            _tgc = max(0.30, float(sp.get("ground_clear", 0.0)))
            if _SLOPE[0]:   # v2.6.10 conifers: twig tip above the 30 deg uphill ground cone at the tip's radius
                _te = o + bdir * lb; _tgc = max(_tgc, slope_floor(_te.x, _te.y, _SLOPE[2]))
            if o.z + lb * (bdir.z - dr) < _tgc:   # v2.6.8: branchlets on ground-level limbs (young hemlock/cedar) droop less, never into the ground
                dr = max(-0.3, (o.z + lb * bdir.z - _tgc) / lb)

            def PB(s, o=o, bdir=bdir, lb=lb, dr=dr):
                return o + bdir * (lb * s) + Vector((0, 0, -dr * lb * s * s))
            if sp.get("twig_reject") and _TREJ[0]:   # v2.6.10 alder: branchlet tubes must not pass through another stem or limb
                _own_cap = _caps[:-1]   # current limb's own capsule is the last one appended
                _rt = 0.03
                _hit = _limb_hits([PB(k / 4.0) for k in range(5)], _rt, ax, _stems, _own_cap, owner)
                if _hit:   # mirror to the other side of the limb, else drop the branchlet
                    _bd2 = (tan * 0.55 - hz * sg * sp.get("twig_spread", 0.85)).normalized() if not _upf else bdir

                    def PB2(s, o=o, bdir=_bd2, lb=lb, dr=dr):
                        return o + bdir * (lb * s) + Vector((0, 0, -dr * lb * s * s))
                    if _limb_hits([PB2(k / 4.0) for k in range(5)], _rt, ax, _stems, _own_cap, owner):
                        _n_trej[0] += 1
                        continue
                    PB = PB2; _n_tmir[0] += 1
            limbs.append({"P": PB, "L": lb, "rb": 0, "z": o.z, "t": tl, "owner": owner,
                          "area": A * 0.6 / nb, "tube": False, "twig": True, "lid": lid,
                          "rb_parent": min(rb * 0.8, float(sp["twig_rb_max"])) if sp.get("twig_rb_max") else rb * 0.8,
                          "pad": bool(sp.get("tuft_flat")), **({"up_twig": True} if _upf else {}),
                          **({"tube_end": float(sp["twig_trim"])} if sp.get("twig_trim") else {}),
                          **({"twig_r": tuple(sp["twig_r"])} if sp.get("twig_r") else {})})
    # v2.4 budget guard (last resort, after branchlets were folded and cards went to quads):
    # drop the shortest whole limbs (with their branchlets), never the skeleton RNG stream.
    if limb_keep is not None:
        tubes = [l for l in limbs if l["tube"]]
        if len(tubes) > limb_keep:
            drop = {l["lid"] for l in sorted(tubes, key=lambda l: l["L"])[:len(tubes) - limb_keep]}
            limbs = [l for l in limbs if l.get("lid") not in drop]
            n_budget_drop = len(drop)
    # v2.4 dead stubs on the clear bole (own RNG stream; bark tubes, no foliage)
    n_stubs = 0
    ds = sp.get("dead_stubs")
    if ds and cb > 2.0:
        srng = np.random.default_rng(int(p["seed"]) * 6151 + 77)
        for q in range(int(srng.integers(ds[0], ds[1] + 1))):
            z0 = float(srng.uniform(0.35, 0.97)) * cb
            c0, r0 = main.at_z(z0)
            a = srng.uniform(0, 2 * math.pi)
            dd = Vector((math.cos(a), math.sin(a), 0))
            ln = float(srng.uniform(0.25, 0.9)) * (H / 35.0) ** 0.5 * sp.get("stub_scale", 1.0)
            el = float(srng.uniform(-0.35, 0.15))

            def PD(s, c0=c0, dd=dd, ln=ln, el=el, r0=r0):
                return c0 + dd * (r0 * 0.6 + ln * s * math.cos(el)) + Vector((0, 0, ln * s * math.sin(el)))
            limbs.append({"P": PD, "L": ln, "rb": max(0.025, 0.09 * r0 * sp.get("stub_scale", 1.0)), "z": z0, "t": 0.0, "owner": -3,
                          "area": 0.0, "tube": True, "snag": True, "stub": True})
            n_stubs += 1
    tops = leaders if fork else [{"axis": main, "top": H}]
    n_snag_spikes = 0
    if snag:
        for ld in tops:
            ax, top = ld["axis"], ld["top"]
            zl = ld["live_top"] if "live_top" in ld else top - snag_len
            ns = int(arng.integers(2, 5))
            ph = arng.uniform(0, 2 * math.pi)
            for q in range(ns):
                z0 = zl + (top - zl) * arng.uniform(0.0, 0.45)
                c0, r0 = ax.at_z(z0)
                ang = ph + 2 * math.pi * q / ns + arng.normal(0, 0.3)
                dd = Vector((math.cos(ang), math.sin(ang), 0))
                ztop = min(top - 0.3, z0 + (top - z0) * arng.uniform(0.55, 0.95))
                ln = max(0.6, ztop - z0)
                out = ln * arng.uniform(0.15, 0.35)

                def PS(s, c0=c0, dd=dd, ln=ln, out=out):  # candelabra: out, then straight up
                    return c0 + dd * (out * (1 - (1 - s) ** 2)) + Vector((0, 0, ln * s))
                limbs.append({"P": PS, "L": ln, "rb": max(0.04, 0.55 * r0), "z": z0, "t": 1.0, "owner": -2,
                              "area": 0.0, "tube": True, "snag": True})
                n_snag_spikes += 1
    for ld in tops:
        if snag or sp.get("no_spire"):
            continue  # dead top: no live spire foliage (v2.6.6 oak: dome from the limbs, no leader-top tuft on thick wood)
        ax, top = ld["axis"], ld["top"]
        span = 0.11 * H * (1 - (0.85 if sp.get("flat_top_exp", 0) > 3.5 else 0.6) * sp.get("flat_top", 0.0))
        def P(s, ax=ax, top=top, span=span):
            c, _ = ax.at_z(top - span * (1 - s))
            return c
        limbs.append({"P": P, "L": span, "rb": 0, "z": top - span, "t": 1.0, "owner": -1,
                      "area": 0.7 * span * span, "tube": False, "spire": True})
    return {"ldroop": ldroop, "H": H, "fork": fork, "z_f": z_f, "n_lead": n_lead, "main": main,
            "leaders": leaders, "limbs": limbs, "Rc": Rc, "snag": snag, "_forkB": bool(fork and not multistem),
            "snag_len_m": round(snag_len, 3), "stem_clearance_m": stem_clear, "live_top_m": round(H - snag_len, 3), "snag_spikes": n_snag_spikes,
            "limbs_dropped": n_dropped, "limbs_dropped_budget": n_budget_drop, "dead_stubs": n_stubs,
            "arch": p.get("foliage_archetype", "scale_spray"), "multistem": multistem, "droop_z": droop_z, "v26": bool(sp.get("v26")), "scaffold": float(sp.get("scaffold", 0.0)),
            "tip_hang": float(sp.get("tip_hang", 0.0)),
            **({k: sp[k] for k in ("inner_fill", "card_cluster", "card_s_lo", "card_droop", "card_pin", "card_size", "card_fan", "card_clear", "tip_hide", "limb_cards", "card_frac", "thin_cards", "thin_hw", "thin_area", "leaf_share", "spire_s0", "card_s_pow", "card_s_pow_c", "leaf_tex", "card_hand", "card_tilt", "card_tilt_up", "card_backflip", "tip_grow", "inner_sprays", "card_tilt_dist") if k in sp}),
            "lean_top_m": round(0.40 * H * float(p.get("trunk_lean", 0.0)), 3),
            "kinks": [{"z_m": round(k["z"], 2), "angle_deg": round(math.degrees(k["ang"]), 2),
                       "azimuth_deg": round(math.degrees(k["az"]) % 360, 1), "spread_m": round(k["w"], 2)} for k in kinks]}


def _ring(tan):
    """Two unit vectors perpendicular to tan."""
    a = Vector((0, 0, 1)) if abs(tan.z) < 0.9 else Vector((1, 0, 0))
    u = tan.cross(a).normalized()
    return u, tan.cross(u).normalized()


def _arch_dir(arch, tan, k, csz, sign, lb, rng):
    """v2.4 archetype card frame: returns (g = card stem->tip direction, fixed_across or None)."""
    u, w = _ring(tan)
    if arch == "flat_needle":
        # comb: card lies level along the twig, two-ranked (alternate sides), no hang
        horiz = Vector((-tan.y, tan.x, 0))
        horiz = horiz.normalized() if horiz.length > 1e-6 else Vector((1, 0, 0))
        th = Vector((tan.x, tan.y, 0))
        th = th.normalized() if th.length > 1e-6 else horiz.cross(Vector((0, 0, 1)))
        g = th * 0.75 + horiz * sign * rng.uniform(0.35, 0.65)
        g.z = rng.uniform(-0.04, 0.06) - lb.get("_hang", 0.0)
        return g, None                      # across = horizontal (card plane level), tiny roll
    if arch == "bottlebrush":
        a = rng.uniform(0, 2 * math.pi)
        rv = u * math.cos(a) + w * math.sin(a)
        g = tan * 0.55 + rv * 0.85
        g.z -= 0.08 + lb.get("_hang", 0.0)
        return g, tan.cross(rv)             # card plane tangent to the twig cylinder
    if arch == "tufted_needle" and lb.get("pad"):
        # coastal_bluff: flat horizontal foliage pads at the twig tips
        a = 2 * math.pi * (k % csz) / csz + rng.uniform(-0.5, 0.5)
        g = tan * 0.5 + (u * math.cos(a) + w * math.sin(a)) * 0.8
        g.z = rng.uniform(0.02, 0.24)       # pads tilt a little up/out (reads flat, not edge-on to the impostor)
        return g, None
    if arch == "tufted_needle":
        # crossed radial planes through the twig axis, tuft pointing forward and up
        j = k % csz
        a = math.pi * j / csz + (k // csz) * 0.7
        g = tan * 0.85 + rng.normal(0, 0.08) * u
        g.z += 0.35
        return g, u * math.cos(a) + w * math.sin(a)
    if arch == "broadleaf":
        a = 2 * math.pi * (k % csz) / csz + rng.uniform(-0.4, 0.4)
        g = tan * 0.6 + (u * math.cos(a) + w * math.sin(a)) * 0.7
        g.z += 0.15 - 0.1 * (1.0 - lb["t"])
        return g, None
    return tan, None



def bark_normals_check(mb):
    """v2.6.4: every bark side face must face away from its stem axis (Newell normal . (centroid - nearest axis
    point) > 0). Inward faces are invisible with backface culling (TF3 / viewer) -> see-through stems."""
    n_chk = n_bad = 0; by = {}
    for f, ax in zip(mb.f, mb.fax):
        if ax is None:
            continue
        P = [Vector(mb.v[i]) for i in f]
        nrm = Vector((0, 0, 0))
        for i in range(len(P)):
            a_, b_ = P[i], P[(i + 1) % len(P)]
            nrm += Vector(((a_.y - b_.y) * (a_.z + b_.z), (a_.z - b_.z) * (a_.x + b_.x), (a_.x - b_.x) * (a_.y + b_.y)))
        if nrm.length < 1e-12:
            continue
        cen = sum(P, Vector()) / len(P)
        p0, p1, kind = ax; d = p1 - p0
        by.setdefault(kind, [0, 0])[0] += 1
        t = 0.0 if d.length < 1e-9 else max(0.0, min(1.0, (cen - p0).dot(d) / d.length_squared))
        n_chk += 1
        if nrm.dot(cen - (p0 + d * t)) <= 0:
            n_bad += 1; by[kind][1] += 1
            if os.environ.get("NRMDBG"): print("NRMBAD", kind, tuple(round(x, 3) for x in cen), len(f), tuple(round(x, 3) for x in p0), tuple(round(x, 3) for x in p1), [tuple(round(x, 2) for x in q_) for q_ in P])
    return {"faces_checked": n_chk, "inward": n_bad, "ok": n_bad == 0, "by_part": {k: {"faces": a, "inward": b} for k, b_ in by.items() for a, b in [b_]},
            "measured": "Newell normal of each bark side face . (face centroid - nearest point on its stem/limb axis segment) > 0"}


def _newell64(P):
    """v2.6.12: Newell normal in float64 about the face centroid. The v2.6.7 form summed products of raw float32
    world coordinates (~10-60 m) and lost all precision on the zero-area collinear slivers that card_shape leaves in
    hex cards when the leaf texture has straight/opaque sides (area 1e-7..1e-6 m2): their 'winding normal' was noise.
    Same orientation as Blender's poly.normal (and the renderer)."""
    Q = np.asarray(P, np.float64); Q = Q - Q.mean(0)
    return np.cross(Q, np.roll(Q, -1, 0)).sum(0)


CARD_REANGLE_BAND = (15.0, 30.0)   # v2.8.8e (Kara/Modder Nov 12): broadleaf LOD0 leaf cards tilted 15-30 deg from horizontal


def card_edge_metrics(normals, areas):
    """Modder's leaf-card metrics (maple_reangle, Nov 12): tilt from horizontal, % in band, % downward, and the share of
    card AREA seen edge-on (|n . view| < sin 15 deg) from a 45-degree camera, averaged over 12 yaws."""
    n = np.asarray(normals, float); A = np.asarray(areas, float)
    if not len(n) or A.sum() <= 0:
        return {"cards": 0}
    lo, hi = CARD_REANGLE_BAND
    tilt = np.degrees(np.arccos(np.clip(np.abs(n[:, 2]), 0, 1)))
    v = np.array([0.7071, 0.0, 0.7071]); fr = []
    for yaw in np.linspace(0, np.pi, 12, endpoint=False):
        R = np.array([[np.cos(yaw), -np.sin(yaw), 0], [np.sin(yaw), np.cos(yaw), 0], [0, 0, 1]])
        fr.append(A[np.abs(n @ (R @ v)) < np.sin(np.radians(15))].sum() / A.sum())
    return {"cards": int(len(n)), "median_tilt_deg": round(float(np.median(tilt)), 2),
            "in_band_pct": round(100 * float(((tilt >= lo - 1e-3) & (tilt <= hi + 1e-3)).mean()), 2),
            "downward_pct": round(100 * float((n[:, 2] < 0).mean()), 2), "edge_on_45_pct": round(100 * float(np.mean(fr)), 2),
            "tilt_min": round(float(tilt.min()), 2), "tilt_max": round(float(tilt.max()), 2),
            # v2.8.11: horizontal (side) and straight-down (top) cameras: edge-on card area and mean |cos| (how open the cards face it)
            "edge_on_side_pct": round(100 * float(np.mean([A[np.abs(n @ np.array([np.cos(y_), np.sin(y_), 0.0])) < np.sin(np.radians(15))].sum() / A.sum() for y_ in np.linspace(0, np.pi, 12, endpoint=False)])), 2),
            "edge_on_top_pct": round(100 * float(A[np.abs(n[:, 2]) < np.sin(np.radians(15))].sum() / A.sum()), 2),
            "facing_side": round(float(np.mean([(A * np.abs(n @ np.array([np.cos(y_), np.sin(y_), 0.0]))).sum() / A.sum() for y_ in np.linspace(0, np.pi, 12, endpoint=False)])), 3),
            "facing_top": round(float((A * np.abs(n[:, 2])).sum() / A.sum()), 3),
            "tilt_hist_pct": {f"{a_}-{b_}": round(100 * float(((tilt >= a_) & (tilt < b_ + (1e-6 if b_ == 90 else 0))).mean()), 1) for a_, b_ in ((0, 15), (15, 30), (30, 50), (50, 70), (70, 80), (80, 90))}}


def _card_groups(mb, leaf_mat=1):
    """Leaf cards of a MeshBuilder: leaf faces joined by shared vertices. Returns (groups of face ids, bad group flags)."""
    sk_ = getattr(mb, "_skip", ()) or ()
    leaf = [i for i, m in enumerate(mb.mat) if m == leaf_mat and i not in sk_]
    par = {}
    def find(a):
        while par.setdefault(a, a) != a:
            par[a] = par[par[a]]; a = par[a]
        return a
    for fi in leaf:
        f = mb.f[fi]; r0 = find(f[0])
        for vi in f[1:]:
            r1 = find(vi)
            if r1 != r0:
                par[r1] = r0
    groups = {}
    for fi in leaf:
        groups.setdefault(find(mb.f[fi][0]), []).append(fi)
    other = set()
    for i, (f, m) in enumerate(zip(mb.f, mb.mat)):
        if m != leaf_mat and i not in sk_:
            other.update(f)
    out = list(groups.values())
    bad = [len(g) > 8 or any(vi in other for fi in g for vi in mb.f[fi]) for g in out]
    return out, bad


def _card_frame(mb, faces):
    n = np.zeros(3); c = np.zeros(3); A = 0.0
    for fi in faces:
        P = np.array([mb.v[i] for i in mb.f[fi]], float)
        for k in range(1, len(P) - 1):
            cr = np.cross(P[k] - P[0], P[k + 1] - P[0]); a = 0.5 * np.linalg.norm(cr)
            n += 0.5 * cr; c += a * (P[0] + P[k] + P[k + 1]) / 3.0; A += a
    nl = np.linalg.norm(n)
    return (n / nl if nl > 1e-12 else np.array([0.0, 0.0, 1.0])), (c / A if A > 1e-12 else np.zeros(3)), A


def _rodrigues(a, b):
    v = np.cross(a, b); cth = float(a @ b); s_ = np.linalg.norm(v)
    if s_ < 1e-12:
        return np.eye(3)
    k = v / s_; K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]]); ang = np.arctan2(s_, cth)
    return np.eye(3) + np.sin(ang) * K + (1 - np.cos(ang)) * K @ K


def card_reangle(mb, seed, leaf_mat=1, pivots=None, vpivots=None, dist=None):
    """v2.8.8e: the Nov 12 live broadleaf fix, moved into the exporter. Each LOD0 leaf card is rotated rigidly about its
    stem attach point (pivots: face -> P0 from place_cards; else the card's stem-end edge, UV v minimum) so its tilt from horizontal lies in 15-30 deg (steeper -> 27-30, flatter -> 15-18, in-band
    untouched), keeping its azimuth; v2.8.8f: downward-facing cards are turned to face up. Positions and the card's custom
    normal rotate together; UVs, faces and vertex order are unchanged. Cards sharing vertices with wood are skipped."""
    lo, hi = CARD_REANGLE_BAND
    groups, bad = _card_groups(mb, leaf_mat)
    rng = np.random.default_rng(int(seed) * 7 + 20261112)
    fr = [_card_frame(mb, g) for g in groups]
    n0 = np.array([f[0] for f in fr]) if fr else np.zeros((0, 3)); A = np.array([f[2] for f in fr])
    before = card_edge_metrics(n0, A)
    jit = rng.uniform(0, 3, len(groups))
    changed = skipped = kept_wood = bent = flipped = 0; rot = []
    # v2.8.11 (dist = (lo, hi, upright_frac, up_lo, up_hi), big-leaf maple): EVERY card gets a target tilt drawn from lo-hi,
    # or (upright_frac) up_lo-up_hi facing out +-45 deg from radial, alternating per ~1.5 m cell so neighbours cross (~90 deg).
    _drng = np.random.default_rng(int(seed) * 13 + 20261121) if dist else None
    _cell_side = {}; n_up = 0
    fat = []   # thick wood, same rule as leaf_near_thick: a card must not swing to within 0.05 m of it
    for f, m, ax in zip(mb.f, mb.mat, mb.fax):
        if m != 0 or ax is None:
            continue
        P = [Vector(mb.v[i]) for i in f]; cen_ = sum(P, Vector()) / len(P)
        p0, p1, _k = ax; d = p1 - p0
        t_ = 0.0 if d.length < 1e-9 else max(0.0, min(1.0, (cen_ - p0).dot(d) / d.length_squared))
        if (cen_ - (p0 + d * t_)).length > FAT_LIMB_RB:
            fat.append(f)
    bvh = BVHTree.FromPolygons(mb.v, fat, all_triangles=False, epsilon=0.0) if fat else None
    def _near(pts):
        if bvh is None:
            return False
        for q in pts:
            h = bvh.find_nearest(Vector(q))
            if h[0] is not None and h[3] < 0.05:
                return True
        return False
    for gi, g in enumerate(groups):
        n, c, _a = fr[gi]
        tilt = math.degrees(math.acos(min(1.0, abs(float(n[2])))))
        _up = False
        if dist:
            if bad[gi]:
                skipped += 1; continue
            _up = bool(_drng.random() < float(dist[2]))
            tgt = float(_drng.uniform(dist[3], dist[4])) if _up else float(_drng.uniform(dist[0], dist[1]))
        else:
            if lo - 1e-6 <= tilt <= hi + 1e-6 and n[2] >= 0:
                continue
            if bad[gi]:
                skipped += 1; continue
            tgt = hi - jit[gi] if tilt > hi else (lo + jit[gi] if tilt < lo else tilt)
        h = n[:2].copy(); hn = np.linalg.norm(h)
        if hn < 1e-4:
            h = c[:2].copy(); hn = np.linalg.norm(h)
        if hn < 1e-9:
            h = np.array([1.0, 0.0]); hn = 1.0
        az = h / hn; t = math.radians(tgt)
        if _up:   # crossed upright cards: radial +-45 deg, the sign alternating within a 1.5 m cell
            rad = c[:2] / max(1e-6, float(np.linalg.norm(c[:2]))) if np.linalg.norm(c[:2]) > 1e-3 else az
            key = tuple(int(math.floor(x / 1.5)) for x in c)
            sg = _cell_side.get(key, 1 if _drng.random() < 0.5 else -1); _cell_side[key] = -sg
            ca, sa = math.cos(sg * math.pi / 4), math.sin(sg * math.pi / 4)
            az = np.array([rad[0] * ca - rad[1] * sa, rad[0] * sa + rad[1] * ca]); n_up += 1
        flip_up = n[2] < 0   # v2.8.8f: downward cards are turned to face up (maple run, Nov 12); kept facing down they
        sz = 1.0             # end up 15-30 deg from facing the ground and render dark (oak QA, 0.1.65)
        nn = np.array([az[0] * math.sin(t), az[1] * math.sin(t), sz * math.cos(t)])
        R = _rodrigues(n, nn)
        c = next((np.array(pivots[fi], float) for fi in g if pivots and fi in pivots), None)
        if c is None and vpivots:   # LOD1 clumps: the card's anchor (attach point on the wood)
            c = next((np.array(vpivots[vi], float) for fi in g for vi in mb.f[fi] if vi in vpivots), None)
        if c is None:   # stem end of the card: vertices at the lowest UV v (v = 0 at the stem)
            vv = [(uv[1], vi) for fi in g for vi, uv in zip(mb.f[fi], mb.uv[fi])]
            vmin = min(x[0] for x in vv)
            c = np.mean([mb.v[vi] for v_, vi in vv if v_ <= vmin + 1e-4], axis=0)
        vids = sorted({vi for fi in g for vi in mb.f[fi]})
        new_co = {vi: tuple(R @ (np.array(mb.v[vi], float) - c) + c) for vi in vids}
        if _near(new_co.values()) and not _near([mb.v[vi] for vi in vids]):
            kept_wood += 1; continue   # re-angling would push this card into thick wood: keep its old angle
        for vi in vids:
            mb.v[vi] = new_co[vi]
        # v2.8.8f: the custom shading normal is the designed world-space outward/up normal, NOT the card normal
        # (median 38 deg apart). v2.8.8e rotated it with the card, which pointed more of them down (oak 11% -> 15% of
        # leaf corners) and darkened the crown. Keep it; only bend it the way MB.face() does if the re-angled card
        # would now disagree with it (dot < 0.3), so winding and shading still agree.
        for fi in g:
            ln_ = mb.ln[fi]
            if ln_ is None:
                continue
            if flip_up and ln_[2] < 0:   # keep the outward part of the designed normal, but sky-facing like the card
                ln_ = (ln_[0], ln_[1], -ln_[2]); mb.ln[fi] = ln_
            P = [np.array(mb.v[i], float) for i in mb.f[fi]]
            fn = np.zeros(3)
            for k in range(len(P)):
                fn += np.cross(P[k], P[(k + 1) % len(P)])
            fl = np.linalg.norm(fn); l0 = np.array(ln_, float); ll = np.linalg.norm(l0)
            if fl > 1e-12 and ll > 1e-12 and float(fn @ l0) / (fl * ll) < 0.3:
                b_ = l0 / ll + 2 * fn / fl; mb.ln[fi] = tuple(float(x) for x in b_ / np.linalg.norm(b_)); bent += 1
        changed += 1; flipped += int(flip_up); rot.append(math.degrees(math.acos(max(-1.0, min(1.0, (np.trace(R) - 1) / 2)))))
    n1 = np.array([_card_frame(mb, g)[0] for g in groups]) if groups else np.zeros((0, 3))
    return {"status": "pass", "band_deg": [lo, hi] if not dist else [float(dist[0]), float(dist[1])], **({"tilt_dist": {"band_deg": [float(dist[0]), float(dist[1])], "upright_frac": float(dist[2]), "upright_deg": [float(dist[3]), float(dist[4])], "upright_cards": n_up}} if dist else {}), "cards": len(groups), "changed": changed, "skipped_touching_wood_or_large": skipped, "kept_clear_of_thick_wood": kept_wood, "shading_normals_bent": bent, "turned_up": flipped,
            "rot_median_deg": round(float(np.median(rot)), 1) if rot else 0.0, "rot_max_deg": round(max(rot), 1) if rot else 0.0,
            "before": before, "after": card_edge_metrics(n1, A),
            "measured": "v2.8.8e: area-weighted card normals; edge-on = card area with |n.view| < sin 15 deg from a 45 deg camera over 12 yaws (Modder Nov 12 metric)"}


def card_normals_check(mb):
    """v2.6.7: every foliage card face: Newell (winding) normal must agree with its custom normal, and the custom
    normal must face outward/up ((n . radial_out) + n.z > 0, radial from the trunk axis x=y=0)."""
    n = flip = inward = 0
    for f, ln in zip(mb.f, mb.ln):
        if ln is None:
            continue
        P = [Vector(mb.v[i]) for i in f]; nrm = Vector(_newell64([mb.v[i] for i in f]))   # v2.6.12
        if nrm.length < 1e-12:
            continue
        L = Vector(ln); cen = sum(P, Vector()) / len(P); r = Vector((cen.x, cen.y, 0))
        r = r.normalized() if r.length > 1e-4 else Vector((0, 0, 0))
        n += 1; flip += int(nrm.dot(L) < 0); inward += int((L.dot(r) + L.z) < 0)
    return {"faces": n, "winding_vs_normal_flipped": flip, "normal_inward_down": inward,
            "agreement_pct": round(100.0 * (n - flip) / max(n, 1), 3), "inward_frac_info": round(inward / max(n, 1), 4), "ok": flip == 0}


def card_normals_check_ob(ob, leaf_mat=1):
    """v2.6.11: card_normals_check on the FINAL Blender mesh (after card_winding_fix bent/deleted cards), same metric."""
    me = ob.data; cn = np.empty(len(me.loops) * 3, np.float32); me.corner_normals.foreach_get("vector", cn); cn = cn.reshape(-1, 3)
    co = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
    n = flip = inward = 0
    for poly in me.polygons:
        if poly.material_index != leaf_mat:
            continue
        P = [Vector(co[i]) for i in poly.vertices]; nrm = Vector(_newell64(co[list(poly.vertices)]))   # v2.6.12
        if nrm.length < 1e-12:
            continue
        L = Vector(cn[list(poly.loop_indices)].mean(0)); cen = sum(P, Vector()) / len(P); r = Vector((cen.x, cen.y, 0))
        r = r.normalized() if r.length > 1e-4 else Vector((0, 0, 0))
        n += 1; flip += int(nrm.dot(L) < 0); inward += int((L.dot(r) + L.z) < 0)
    return {"faces": n, "winding_vs_normal_flipped": flip, "normal_inward_down": inward,
            "agreement_pct": round(100.0 * (n - flip) / max(n, 1), 3), "inward_frac_info": round(inward / max(n, 1), 4), "ok": flip == 0,
            "on": "final mesh after card_winding_fix"}


def _card_is_sliver(points, area):
    P = np.asarray(points, np.float64)
    longest_sq = float(np.max(np.sum((P - np.roll(P, 1, axis=0)) ** 2, axis=1)))
    return float(area) < 1e-3 * longest_sq


def card_winding_fix(ob, leaf_mat=1, min_cos=0.3, min_area=1e-7):
    """v2.6.9: after any post-build vertex edit (ground clamp, LOD1 top z-remap) a card's winding normal can end up
    perpendicular to (or flipped from) its stored custom normal, or the card can collapse to ~zero area. Degenerate
    cards are deleted; cards whose stored normal is < min_cos from the winding normal get it bent toward the winding
    normal. Meshes with no such card are left byte-identical."""
    me = ob.data
    nl = len(me.loops); cn = np.empty(nl * 3, np.float32); me.corner_normals.foreach_get("vector", cn); cn = cn.reshape(-1, 3)
    co = np.empty(len(me.vertices) * 3, np.float64); me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
    bad, degen = [], []
    for poly in me.polygons:
        if poly.material_index != leaf_mat:
            continue
        if poly.area < min_area or _card_is_sliver(co[list(poly.vertices)], poly.area):
            degen.append(poly.index); continue
        li = list(poly.loop_indices); L = Vector(cn[li].mean(0))
        if L.length < 1e-6 or Vector(poly.normal).dot(L.normalized()) < min_cos:
            bad.append(poly.index)
    if bad:
        fn = me.polygons
        out = [tuple(c) for c in cn]
        for fi in bad:
            pn = Vector(fn[fi].normal); L = Vector(cn[list(fn[fi].loop_indices)].mean(0))
            L = L.normalized() if L.length > 1e-6 else pn
            if pn.dot(L) < 0:
                L = -L if pn.dot(-L) > 0 else pn
            n2 = (L + 2.0 * pn).normalized()
            for li in fn[fi].loop_indices:
                out[li] = tuple(n2)
        me.normals_split_custom_set(out)
    if degen:
        import bmesh
        bm = bmesh.new(); bm.from_mesh(me); bm.faces.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[bm.faces[i] for i in degen], context="FACES_KEEP_BOUNDARY")
        bm.to_mesh(me); bm.free(); me.update()
    _dg = set(degen); _nf = 0; remap = {}
    for _i in range(nl and (len(me.polygons) + len(degen))):
        if _i not in _dg:
            remap[_i] = _nf; _nf += 1
    return {"bent": len(bad), "degenerate_removed": len(degen), "_remap": remap if degen else None}


def card_winding_check(ob, leaf_mat=1, min_cos=0.25, min_area=1e-7):
    """v2.6.9: on the final mesh, every leaf/clump face: area > min_area and cos(winding normal, mean stored corner
    normal) >= min_cos (no degenerate, perpendicular or flipped cards)."""
    me = ob.data; cn = np.empty(len(me.loops) * 3, np.float32); me.corner_normals.foreach_get("vector", cn); cn = cn.reshape(-1, 3)
    co = np.empty(len(me.vertices) * 3, np.float64); me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
    n = n_sl = 0; degen, perp, worst = [], [], 1.0
    for poly in me.polygons:
        if poly.material_index != leaf_mat:
            continue
        n += 1
        if poly.area < min_area or _card_is_sliver(co[list(poly.vertices)], poly.area):
            degen.append(poly.index); continue
        L = Vector(cn[list(poly.loop_indices)].mean(0)); c = Vector(poly.normal).dot(L.normalized()) if L.length > 1e-6 else -1.0
        worst = min(worst, c)
        if c < min_cos:
            perp.append(poly.index)
    return {"faces": n, "degenerate": degen[:20], "perpendicular_or_flipped": perp[:20], "n_bad": len(degen) + len(perp),
            "min_cos": round(float(worst), 4), "slivers_skipped": n_sl, "ok": not degen and not perp}


TRUNK_VIS_FAIL = 0.135   # v2.6.9 calibrated: Darcy-failed v2.6.8 subalpine 0.146; passed grand fir 0.122, Douglas 0.117
TRUNK_VIS_FAIL_FIR = 0.145   # v2.7.3: fir family (grand, Douglas, subalpine, Pacific silver) check limit; check-only, no output change


def trunk_visibility(mb, sk, z0, z1, leaf_mat=1, views=8, rows=24, fail=0.40, crown_w=None):
    """v2.6.9: how much trunk shows through the crown. For 8 horizontal view directions and `rows` heights between
    z0 and z1 (crown zone), cast a ray from the trunk surface toward the viewer; the sample is visible if it hits no
    leaf/clump face. Geometric (card alpha ignored, so it under-reports gaps)."""
    fs = [f for f, m in zip(mb.f, mb.mat) if m == leaf_mat]
    if not fs or z1 <= z0:
        return {"visible_frac": None, "per_view": [], "status": "pass"}
    bvh = BVHTree.FromPolygons(mb.v, fs, all_triangles=False, epsilon=0.0)
    per = []; area = 0.0; dz = (z1 - z0) / rows
    for k in range(views):
        a = 2 * math.pi * k / views; d = Vector((math.cos(a), math.sin(a), 0.0)); vis = 0
        side = Vector((-d.y, d.x, 0.0))
        for j in range(rows):
            z = z0 + (z1 - z0) * (j + 0.5) / rows
            c, r = sk["main"].at_z(z)
            hv = 0
            for u in (-0.6, 0.0, 0.6):   # across the trunk width
                o = Vector((c.x, c.y, z)) + side * (u * float(r)) + d * (float(r) + 0.01)
                hv += int(bvh.ray_cast(o, d, 200.0)[0] is None)
            vis += hv / 3.0; area += (hv / 3.0) * 2 * float(r) * dz
        per.append(round(vis / rows, 3))
    m = sum(per) / len(per)
    cw_ = float(crown_w or 1.0); area_frac = area / views / max(1e-6, 0.5 * cw_ * (z1 - z0))
    return {"visible_frac": round(m, 3), "visible_area_frac": round(area_frac, 4), "max_view": max(per), "per_view": per, "z_range_m": [round(z0, 2), round(z1, 2)],
            "tol": {"warn_area": 0.5 * fail, "fail_area": fail}, "status": "fail" if area_frac > fail else "warn" if area_frac > 0.5 * fail else "pass",
            "measured": "v2.6.9: fraction of trunk samples (8 views x 24 heights, crown base..0.9 H) with an unobstructed "
                        "horizontal line of sight past all foliage cards (geometric, alpha ignored)"}


def wood_bvh(mb):
    """BVH of the bark (mat 0) faces of a mesh builder: trunk, limbs, twigs, stubs, snags."""
    fs = [f for f, m in zip(mb.f, mb.mat) if m == 0]
    return BVHTree.FromPolygons(mb.v, fs, all_triangles=False, epsilon=0.0)


def foliage_attach(anchors, bvh, tol=0.05):
    """v2.5.2: distance from every card attach point (pivot) to the nearest wood surface."""
    if not anchors:
        return {"cards": 0, "max_gap_m": None, "mean_gap_m": None, "floating_count": 0}
    dirs = [Vector((0.577, 0.577, 0.577)), Vector((-0.80, 0.36, 0.48)), Vector((0.30, -0.90, 0.31))]
    g = []
    for a in anchors:
        a = Vector(a)
        hit = bvh.find_nearest(a)
        d = hit[3] if hit[0] is not None else 1e9
        if 0 < d < 0.3:   # embedded in the wood (e.g. on a thick limb's axis) counts as 0: ray parity, majority of 3
            ins = 0
            for dv in dirs:
                n, o = 0, a.copy()
                for _ in range(16):
                    h = bvh.ray_cast(o, dv, 1.0)
                    if h[0] is None:
                        break
                    n += 1; o = h[0] + dv * 1e-4
                ins += n % 2
            if ins >= 2:
                d = 0.0
        g.append(d)
        if os.environ.get("FADBG") and d > tol: print("FAFLOAT", len(g) - 1, round(d, 4))
    g = np.array(g)
    return {"cards": int(len(g)), "max_gap_m": round(float(g.max()), 4), "mean_gap_m": round(float(g.mean()), 4),
            "p95_gap_m": round(float(np.percentile(g, 95)), 4), "floating_count": int((g > tol).sum())}

def drop_near_thick(mb, leaf_mat=1, tol=0.05):
    """v2.6.9 broadleaf: delete leaf/clump faces touching thick wood (clears leaf_clear_of_thick_wood). Returns count."""
    fat = []
    for f, m, ax in zip(mb.f, mb.mat, mb.fax):
        if m != 0 or ax is None:
            continue
        P = [Vector(mb.v[i]) for i in f]; cen = sum(P, Vector()) / len(P)
        p0, p1, _k = ax; d = p1 - p0
        t = 0.0 if d.length < 1e-9 else max(0.0, min(1.0, (cen - p0).dot(d) / d.length_squared))
        if (cen - (p0 + d * t)).length > FAT_LIMB_RB:
            fat.append(f)
    if not fat:
        return 0
    bvh = BVHTree.FromPolygons(mb.v, fat, all_triangles=False, epsilon=0.0)
    keep = []
    for j, (f, m) in enumerate(zip(mb.f, mb.mat)):
        bad = False
        if m == leaf_mat:
            for i in f:
                h = bvh.find_nearest(Vector(mb.v[i]))
                if h[0] is not None and h[3] < tol + 0.005:
                    bad = True; break
        if not bad:
            keep.append(j)
    n = len(mb.f) - len(keep)
    mb._remap = {old: new for new, old in enumerate(keep)}
    for k in ("f", "uv", "mat", "smooth", "ln", "fax"):
        L = getattr(mb, k); setattr(mb, k, [L[j] for j in keep])
    return n


def leaf_near_thick(mb, leaf_mat=1, tol=0.05, rmin=None):
    """v2.6.6: leaf/clump card faces with any vertex within tol of THICK wood (bark faces of trunk/leaders/limbs whose
    distance to their own stem axis > FAT_LIMB_RB, i.e. scaffold wood, not twigs). Cards should hang off twigs/shoots."""
    rmin = FAT_LIMB_RB if rmin is None else rmin
    fat = []
    for f, m, ax in zip(mb.f, mb.mat, mb.fax):
        if m != 0 or ax is None:
            continue
        P = [Vector(mb.v[i]) for i in f]; cen = sum(P, Vector()) / len(P)
        p0, p1, _k = ax; d = p1 - p0
        t = 0.0 if d.length < 1e-9 else max(0.0, min(1.0, (cen - p0).dot(d) / d.length_squared))
        if (cen - (p0 + d * t)).length > rmin:
            fat.append(f)
    nleaf = sum(1 for m in mb.mat if m == leaf_mat)
    if not fat:
        return {"leaf_faces": nleaf, "near_thick": 0, "tol_m": tol}
    bvh = BVHTree.FromPolygons(mb.v, fat, all_triangles=False, epsilon=0.0)
    n = 0
    for f, m in zip(mb.f, mb.mat):
        if m != leaf_mat:
            continue
        for i in f:
            h = bvh.find_nearest(Vector(mb.v[i]))
            if h[0] is not None and h[3] < tol:
                n += 1; break
    return {"leaf_faces": nleaf, "near_thick": n, "tol_m": tol}


FAT_LIMB_RB = 0.04   # v2.6.3: limb tube base radius above which broadleaf cards leave the limb
FAT_S_LO = 0.85      # v2.6.3: fat limbs without twigs: cards only on the outer shoot


def _tip_over(tip, crd):
    """v2.6.7: distance of a wood tip outside one card (along its long axis past the far opaque edge, sideways, out of plane)."""
    P0, g, ac, far, u0, u1 = crd
    dv = tip - P0; bu = dv.dot(ac)
    return max(0.0, dv.dot(g) - far) + max(0.0, u0 - bu, bu - u1) + max(0.0, abs(dv.dot(g.cross(ac))) - 0.10)


def place_cards(mb, limbs, sk, shape, side, n_total, rng, mat, size_boost=1.0, lod=0, cap=0.8, anchors=None, atlas=False):
    poly, (pu, pv), vlen, afrac = shape
    _atl = _ATLAS[0] if atlas else None   # v2.8.9: each LOD0 leaf card shows one atlas tile (own RNG: other species unchanged)
    _trng = np.random.default_rng(7717 + 31 * len(limbs) + 13 * lod) if _atl else None
    _tsg = bool(sk.get("_twig_geo")) and lod == 0   # v2.8.9 twig-spray layout: random yaw about world Z
    _yrng = np.random.default_rng(4243 + 17 * len(limbs)) if _tsg else None
    _tile_use = [0] * (_atl["tiles"] if _atl else 0)
    _lf = float((_atl or {}).get("leaf_len_frac") or 0.0)   # v2.8.10: leaf length / tile
    _lfm = float(sk.get("_twig_leaf_m") or 0.0) if (_tsg and _lf > 0) else 0.0   # optional leaf-size cap (param twig_leaf_m)
    _saf = float(sk.get("_twig_size_afrac") or 0.0) if _tsg else 0.0   # v2.8.10: size big-leaf cards as if this opaque
    ntri = len(poly) - 2
    arch = sk.get("arch", "scale_spray")
    if sk.get("card_clear"):
        sk.pop("_fatbvh", None); sk.pop("_n_clear_skip", None)
    # v2.6.3: broadleaf scaffold fix. Fat (rb > FAT_LIMB_RB) limb/leader tubes carry NO cards when they have
    # foliage twigs: their card area moves onto those twigs (cards on twigs / outer shoots only). Fat limbs without
    # twigs (e.g. LOD1, where twigs are not built) keep cards only on the thin outer shoot (s >= FAT_S_LO).
    fat_ids = set()
    if sk.get("v26") and arch == "broadleaf" and sk.get("scaffold", 0.0) > 0:   # thick-limb families only
        tw_area = {}
        for lb in limbs:
            if lb.get("twig"):
                tw_area[lb.get("lid")] = tw_area.get(lb.get("lid"), 0.0) + lb["area"]
        new_l = []
        for lb in limbs:
            if lb.get("tube") and not lb.get("twig") and not lb.get("spire") and lb["rb"] > FAT_LIMB_RB:
                if tw_area.get(lb.get("lid"), 0.0) > 0 and sk.get("limb_cards"):   # v2.6.7 oak: keep some cards on the outer limb
                    _lc = float(sk["limb_cards"])
                    lb = dict(lb, area=lb["area"] * _lc, _fat_moved=lb["area"] * (1 - _lc))
                    fat_ids.add(len(new_l))
                elif tw_area.get(lb.get("lid"), 0.0) > 0:
                    lb = dict(lb, area=0.0, _fat_moved=lb["area"])
                else:
                    fat_ids.add(len(new_l))
            new_l.append(lb)
        moved = {}
        for lb in new_l:
            if lb.get("_fat_moved"):
                moved[lb.get("lid")] = moved.get(lb.get("lid"), 0.0) + lb["_fat_moved"]
        limbs = [dict(lb, area=lb["area"] * (1.0 + moved.get(lb.get("lid"), 0.0) / tw_area[lb.get("lid")]))
                 if (lb.get("twig") and lb.get("lid") in moved) else lb for lb in new_l]
    _thin = sk.get("thin_cards") if (lod == 0 and not os.environ.get("THIN_NOFIX")) else None
    _s_thin = {}
    if _thin:   # v2.7.4 Pass A (Garry oak): clump cards on every wood segment thinner than r_thr, n per metre, within n_total
        r_thr, dens = float(_thin[0]), float(_thin[1])
        if _tsg and os.environ.get("THIN_TWIG_MULT", "1") != "0":   # v2.8.12: twig-spray quads cost 2 tris (hex 4) -> twice the cards per metre in the same budget
            dens *= float(os.environ.get("THIN_TWIG_MULT_X", "2.0"))
        A_tot = float(sum(lb["area"] for lb in limbs))
        tl = []
        for i, lb in enumerate(limbs):
            if lb.get("spire") or lb.get("snag") or lb.get("stub") or not (lb.get("tube") or lb.get("twig")):
                tl.append(None); continue
            if lb.get("twig"):
                tl.append(float(lb["L"]) * float(lb.get("tube_end") or 1.0)); continue
            ss_, rr_ = lb.get("_rads") or (TUBE_SS, [lb["rb"], lb["rb"] * 0.7, lb["rb"] * 0.45, 0.012])
            s_t = 1.0
            for a0, a1, r0_, r1_ in zip(ss_, ss_[1:], rr_, rr_[1:]):
                if r1_ < r_thr:
                    s_t = a0 if r0_ < r_thr else a0 + (a1 - a0) * (r0_ - r_thr) / max(1e-9, r0_ - r1_); break
            if rr_[0] < r_thr:
                s_t = 0.0
            _s_thin[i] = s_t
            tl.append(float(lb["L"]) * float(lb.get("limb_end", 1.0)) * (1.0 - s_t))
        L_thin = sum(x for x in tl if x)
        if L_thin > 0:
            A_fix = sum(lb["area"] for lb, x in zip(limbs, tl) if x is None)
            limbs = [lb if x is None else dict(lb, area=(A_tot - A_fix) * x / L_thin) for lb, x in zip(limbs, tl)]
            _hw = float(sk.get("thin_hw", 0.0)) if _OAKCROWN else 0.0
            if _hw > 0:   # v2.7.5: height-weighted density (cards per metre x (1 + hw * crown height fraction)), mean-normalised
                zs = [None if x is None else float(lb["P"](0.5 * (1.0 + _s_thin.get(i, 0.0)) if not lb.get("twig") else 0.5).z) for i, (lb, x) in enumerate(zip(limbs, tl))]
                zv = [z for z in zs if z is not None]; z0_, z1_ = min(zv), max(zv)
                hf = [None if z is None else 1.0 + _hw * max(0.0, min(1.0, (z - z0_) / max(1e-6, z1_ - z0_))) for z in zs]
                _mh = sum(h * x for h, x in zip(hf, tl) if h is not None and x) / max(1e-9, L_thin)
                hf = [None if h is None else h / _mh for h in hf]
                _ab = float(sk.get("thin_area", 1.0))   # bigger cards up top (area ~ h^1.5, card count ~ h) and a fuller crown overall
                _ma = sum(h ** 1.25 * x for h, x in zip(hf, tl) if h is not None and x) / max(1e-9, L_thin)
                limbs = [lb if h is None else dict(lb, area=lb["area"] * _ab * h ** 1.25 / _ma) for lb, h in zip(limbs, hf)]
            else:
                hf = [1.0] * len(tl)
            want = np.array([0 if x is None else max(1, int(round(dens * x * hf[i]))) if x > 1e-3 else 0 for i, x in enumerate(tl)], float)
            fixed = np.array([lb["area"] if x is None else 0.0 for lb, x in zip(limbs, tl)])
            n_fix = int(round(n_total * fixed.sum() / max(1e-9, A_tot)))
            room = max(0, n_total - n_fix)
            if _SLIM[0] and 0 < want.sum() < room:   # v2.8.13: fill the leaf budget (was capped at the per-metre density -> bare inner limbs)
                want = np.where(want > 0, np.floor(want * room / want.sum()), 0)
            if want.sum() > room:   # trim to the existing tri budget
                want = np.where(want > 0, np.maximum(1, np.floor(want * room / want.sum())), 0)
                while want.sum() > room and want.max() > 1:
                    want[int(np.argmax(want))] -= 1
            sk["_thin_stat"] = {"r_thr_m": r_thr, "per_m": dens, "thin_len_m": round(L_thin, 2), "paths": int((want > 0).sum()),
                                "cards_wanted": int(sum(max(1, round(dens * x)) for x in tl if x and x > 1e-3)), "cards_thin": int(want.sum())}
            import json as _jt; print("@@THIN@@" + _jt.dumps(sk["_thin_stat"]), flush=True)
    areas = np.array([lb["area"] for lb in limbs])
    raw = areas / areas.sum() * n_total
    cnt = np.where(areas > 0, np.maximum(1, np.floor(raw)), 0).astype(int)
    rem = n_total - cnt.sum()
    if _thin and "_thin_stat" in sk and L_thin > 0:
        _fx = np.array([x is None for x in tl])
        cnt = np.where(_fx, cnt, want.astype(int)); rem = 0
        while cnt.sum() > n_total and cnt.max() > 1:
            cnt[int(np.argmax(cnt))] -= 1
    if rem > 0:
        for i in np.argsort(-(raw - np.floor(raw)))[:rem]:
            cnt[i] += 1
    _nod0 = lod == 0 and float(sk.get("ldroop", 0.0)) >= 0.5 and float(sk.get("inner_fill") or 0.0) > 0 and not os.environ.get("NOD284_OFF")
    if _nod0:   # v2.8.4 hemlock: the nodding top always gets >= 6 hanging sprays (seed 464687 had 3, all >= 1.6 m below the tip); same LOD0 total
        for i, lb in enumerate(limbs):
            if lb.get("spire") and cnt[i] < 6:
                cnt[i] = 6
        while cnt.sum() > n_total and cnt.max() > 6:
            cnt[int(np.argmax(cnt))] -= 1
    if lod == 1:   # v2.6.7b: LOD1 leader tops get a small tuft of cards, not one big flag card
        for i, lb in enumerate(limbs):
            if lb.get("spire") and cnt[i] < 5:
                cnt[i] = 5
        while cnt.sum() > n_total and cnt.max() > 5:   # keep the LOD1 budget: take the extra cards from the biggest paths
            cnt[int(np.argmax(cnt))] -= 1
    poly_uv = [canon_to_uv(a, b, side) for a, b in poly]
    samples = []
    s_lo0 = {"tufted_needle": 0.72, "broadleaf": 0.55}.get(arch, 0.05)  # bare inner branch for tip clusters
    csz = {"tufted_needle": 3, "broadleaf": 3}.get(arch, 1)            # cards per tip cluster
    if "card_cluster" in sk:   # v2.6.5 birch: even foliage along the twig instead of tip clumps
        csz = int(sk["card_cluster"]); s_lo0 = float(sk.get("card_s_lo", s_lo0))
    if lod == 0:
        sk["_tipchk"] = []; sk.pop("_tip_hide", None); sk.pop("_bare", None)
    _vmax = max(cv_ for _, cv_ in poly)
    _inf = float(sk.get("inner_fill") or 0.0) if not os.environ.get("INNER_NOFIX") else 0.0   # v2.8.1 hemlock: ~1/3 of sprays onto the inner half of the parent limb
    _ins = float(sk.get("inner_sprays") or 0.0) if (_tsg and not os.environ.get("INNER_SPRAYS_OFF")) else 0.0   # v2.8.11 maple; v2.8.12 any twig-spray species
    _par = {lb_.get("lid"): lb_ for lb_ in limbs if lb_.get("tube") and not lb_.get("twig") and not lb_.get("spire")} if (_inf or _ins) else {}
    _irng = np.random.default_rng(int(float(sk.get("H", 0.0)) * 1000) + 31 * len(limbs) + 8101 + 17 * lod)
    for li, (lb, n) in enumerate(zip(limbs, cnt)):
        if n <= 0:
            continue
        _tipm = lod == 0 and (lb.get("twig") or lb.get("tube")) and not lb.get("spire") and not lb.get("snag")
        _tip_s = float(lb.get("tube_end") or 1.0); _best = None; _kout = None; _cards = []
        s_lo = max(s_lo0, FAT_S_LO) if li in fat_ids else s_lo0
        if lb.get("_s_lo") is not None:   # v2.8.16 oak old growth: shell-arc limbs carry cards along the arc only
            s_lo = float(lb["_s_lo"])
        if li in _s_thin:   # v2.7.4: cards only where the wood is under the radius threshold
            s_lo = max(s_lo, _s_thin[li])
        A_card = lb["area"] / n
        S = math.sqrt(A_card / max(0.02, afrac)) * size_boost
        if _saf > 0:   # v2.8.10: big-leaf atlas (afrac ~0.47): card sized for _saf -> as long as the 0.1.71 sprays, more leaf on each
            S = math.sqrt(A_card / max(0.02, _saf)) * size_boost
        S = min(S, cap * max(lb["L"], 2.0) / max(0.3, vlen))
        if lod == 1 and lb.get("spire"):
            S = min(S, 0.32 * lb["L"] / max(0.3, vlen))
        if "card_size" in sk and lb.get("twig"):   # v2.6.6b oak: fewer-but-larger overlapping leaf cards on twigs
            S *= float(sk["card_size"])
        if _lfm > 0:   # v2.8.10: twig-spray atlas -> cap the card so the drawn leaf is ~twig_leaf_m long (v2.8.12: after card_size)
            S = min(S, _lfm / _lf)
            _flr = float(sk.get("_leaf_floor", TWIG_LEAF_FLOOR))   # v2.8.15: young trees lower the floor with leaf fullness
            _smin = _flr * _lfm / _lf
            if _flr > 0 and S < _smin and n >= 1:   # v2.8.12: small trees -> fewer, bigger cards (leaf >= floor x twig_leaf_m)
                _r = _smin / max(S, 1e-6)
                n = max(1, int(round(n / _r ** TWIG_FLOOR_POW))); S = _smin
                sk["_n_floor"] = sk.get("_n_floor", 0) + 1
        clen = S * vlen / max(lb["L"], 0.5)
        s_end = max(0.5, 1.0 - 0.5 * clen)
        _far = (_vmax - pv) * S
        _spn = _LEAFA[0][3] if (_tipm and sk.get("tip_hide") and _LEAFA[0] is not None) else None   # v2.6.11 redcedar
        _cfr = []; _fx = _spn is not None and not os.environ.get("V2611_NOFIX")   # V2611_NOFIX=1: v2.6.10 geometry, measure only
        if _tipm and not os.environ.get("TT_NOFIX"):   # v2.6.7: outermost card is aimed along the twig and covers its tip
            _ss = []
            for k in range(n):
                if csz > 1:
                    ncl = max(1, -(-n // csz)); ci = k // csz; s_top = max(s_lo, 1.0 - 0.35 * clen)
                    _ss.append(s_top - (s_top - s_lo) * ((ci + 0.5) / ncl if ncl > 1 else 0.0))
                else:
                    _ss.append(s_lo + (s_end - s_lo) * (k + 0.5) / n)
            _kout = int(np.argmax(_ss))
        _S_path = S
        for k in range(n):
            if _inf:   # v2.8.1: per-card size changes (inner cards) do not carry over to the next card
                S = _S_path
            if lb.get("spire"):
                s = (k + 0.5) / n * (1.0 - 0.3 * clen)
                if _nod0:   # v2.8.4: pivots spread along the whole bent top, up to the tip (cards hang down from them)
                    s = 1.0 - 0.85 * (1.0 - (k + 0.5) / n)
                if sk.get("spire_s0"):   # v2.6.7b cottonwood: spire pivots start above the thin forked-leader base (FA)
                    s = float(sk["spire_s0"]) + (1.0 - float(sk["spire_s0"])) * s
            elif csz > 1:
                ncl = max(1, -(-n // csz)); ci = k // csz
                s_top = max(s_lo, 1.0 - 0.35 * clen)
                s = s_top - (s_top - s_lo) * (((ci + 0.5) / ncl) ** float(sk.get("card_s_pow_c", 1.0)) if ncl > 1 else 0.0)
            else:
                s = s_lo + (s_end - s_lo) * ((k + 0.5) / n) ** float(sk.get("card_s_pow", 1.0))
                if sk.get("card_s_pow"):   # v2.6.8 pine: bias toward the tip (pow<1 -> fuller outer shell)
                    s = s_end - (s_end - s_lo) * (1.0 - (k + 0.5) / n) ** (1.0 / float(sk["card_s_pow"]))
            if lb.get("tube_end"):
                s = min(s, 0.97 * float(lb["tube_end"]))
            Pc = lb["P"] if lb.get("spire") else lb.setdefault("_Pw", built_path(lb))   # v2.5.2: on the built wood
            _inner = False; _lbp = lb
            if (_inf or _ins) and not lb.get("spire") and not lb.get("snag") and not lb.get("stub") and k != _kout and n >= 2 and _irng.random() < (_inf or _ins):
                _lbp = _par.get(lb.get("lid"), lb) if lb.get("twig") else lb
                if _lbp.get("tube") and not _lbp.get("twig"):
                    Pc = _lbp.setdefault("_Pw", built_path(_lbp)); _inner = True
                    s = float(_irng.uniform(0.06, 0.18)) if _irng.random() < 0.2 else float(_irng.uniform(0.18, 0.5))   # a few near the trunk, the rest along the inner half
                else:
                    _lbp = lb
            if k == _kout:
                _Lb = max(1e-3, (Pc(_tip_s) - Pc(0.0)).length)
                s = max(0.0 if lb.get("twig") else max(s_lo, 0.5), min(s, _tip_s - 0.85 * _far / _Lb))
            P0 = Pc(s)
            tan = Pc(min(1.0, s + 0.02)) - Pc(max(0.0, s - 0.02))
            tan = tan.normalized() if tan.length > 1e-6 else Vector((0, 0, 1))
            if _inner:   # pivot on the upper bark of the parent limb (attached), smaller cards near the trunk
                _ssr, _rrr = _lbp.get("_rads") or (TUBE_SS, [_lbp["rb"], _lbp["rb"] * 0.7, _lbp["rb"] * 0.45, 0.012])   # v2.8.12: the built radius profile
                for _ in range(10):   # v2.8.12: limb root still buried in a fat old-growth trunk -> slide out past the trunk bark
                    _tc, _tr = sk["main"].at_z(min(P0.z, sk["H"]))
                    if Vector((P0.x - _tc.x, P0.y - _tc.y, 0)).length > _tr + 0.02 or s >= 0.6:
                        break
                    s = min(0.6, s + 0.05); P0 = Pc(s)
                tan = Pc(min(1.0, s + 0.02)) - Pc(max(0.0, s - 0.02))
                tan = tan.normalized() if tan.length > 1e-6 else Vector((0, 0, 1))
                rr = float(np.interp(s, _ssr, _rrr))
                up = Vector((0, 0, 1)) - tan * tan.z
                if up.length > 1e-6:
                    P0 = P0 + up.normalized() * (0.6 * rr)
            elif sk.get("v26") and lb.get("tube") and not lb.get("twig") and lb["rb"] > 0.04:
                # v2.6: on fat (scaffold) limbs pin the card on the upper bark surface, not buried on the axis
                rr = float(np.interp(s, TUBE_SS, [lb["rb"], lb["rb"] * 0.7, lb["rb"] * 0.45, 0.012]))
                up = Vector((0, 0, 1)) - tan * tan.z
                if up.length > 1e-6:
                    P0 = P0 + up.normalized() * (float(sk.get("card_pin", 0.74)) * rr)
            sign = 1 if k % 2 == 0 else -1
            fixed_across = None
            if lb.get("spire"):
                ang = rng.uniform(0, 2 * math.pi)
                g = Vector((math.cos(ang), math.sin(ang), 0.6 + 0.8 * s)).normalized()
                g.z += rng.uniform(-0.6, 0.2)
                if float(sk.get("ldroop", 0.0)) >= 0.5 and _inf:   # v2.8.2 hemlock: top tuft hangs with the nodding leader (an upright flag card read as a straight top)
                    g = Vector((math.cos(ang), math.sin(ang), -(0.25 + 0.5 * s))).normalized()
            elif arch == "scale_spray":
                horiz = Vector((-tan.y, tan.x, 0))
                horiz = horiz.normalized() if horiz.length > 1e-6 else Vector((1, 0, 0))
                g = tan + horiz * rng.uniform(0.3, 1.0) * sign
                # sprays angled both up and down, overall drooping
                g.z += rng.uniform(-0.75, 0.45) - 0.15 * (1.0 - lb["t"])
            else:
                if sk.get("tip_hang"):   # v2.6 hemlock/sitka: hanging spray tips (more towards the limb tip)
                    lb["_hang"] = sk["tip_hang"] * s
                g, fixed_across = _arch_dir(arch, tan, k, csz, sign, lb, rng)
                if sk.get("card_droop") and lb.get("twig"):   # v2.6.5 birch: leaves hang slightly off the twig
                    g = g.normalized(); g.z -= float(sk["card_droop"]) * (0.5 + 0.5 * s)
            _topz = _inf and P0.z > float(sk["H"]) * 0.85   # v2.8.2: the nodding top keeps its v2.8.0 hanging sprays
            if _inf and not _topz and not lb.get("spire") and k != _kout:   # v2.8.1 hemlock: drooping tiers - pitch 15-30 deg down, random yaw/roll below
                _h = Vector((g.x, g.y, 0.0)); _h = _h.normalized() if _h.length > 1e-6 else Vector((tan.x, tan.y, 0.0)).normalized() if Vector((tan.x, tan.y, 0)).length > 1e-6 else Vector((1, 0, 0))
                _h = (Matrix.Rotation(float(_irng.uniform(-0.5, 0.5)), 3, Vector((0, 0, 1))) @ _h).normalized()
                _pt = math.radians(float(_irng.uniform(15.0, 30.0)))
                g = _h * math.cos(_pt) - Vector((0, 0, 1)) * math.sin(_pt)
                fixed_across = None; lb["_inroll"] = float(_irng.uniform(-0.6, 0.6))
                if _inner:
                    S = S * float(_irng.uniform(0.6, 0.85))
            if lb.get("up_twig"):   # v2.6.6b oak: leaves on upward sub-branches spread outward, not in vertical fans
                g = g.normalized(); g.z *= 0.25
                g = g + Vector((P0.x - sk["main"].at_z(min(P0.z, sk["H"]))[0].x, P0.y - sk["main"].at_z(min(P0.z, sk["H"]))[0].y, 0)).normalized() * 0.5
            if _tsg and not lb.get("spire") and k != _kout:   # v2.8.9: random yaw (+-YAW deg) so tip clusters do not line up
                g = (Matrix.Rotation(math.radians(float(_yrng.uniform(-TWIG_YAW_DEG, TWIG_YAW_DEG))), 3, Vector((0, 0, 1))) @ g)
            g = g.normalized()
            _fan = sk.get("card_fan")
            if _fan and lb.get("twig"):   # v2.6.7 oak: fan cards around the twig axis, random pitch -> no coplanar plates
                g = (Matrix.Rotation(rng.uniform(-float(_fan[0]), float(_fan[0])), 3, tan) @ g).normalized()
                g.z += rng.uniform(-float(_fan[1]), float(_fan[1])); g = g.normalized()
            if lb.get("_lobe") is not None and _OAKOG_LOBES[0] and k != _kout and not os.environ.get("OAKOG_ORIENT_OFF"):
                # v2.8.16 oak old growth: the card lies on the lobe shell (normal ~ shell normal, random spin), so the
                # sprays tile the lobe surface instead of crossing into balls
                _c, _rh, _rv = _OAKOG_LOBES[0][int(lb["_lobe"])]
                _d = P0 - _c
                _sn = Vector((_d.x / _rh ** 2, _d.y / _rh ** 2, _d.z / _rv ** 2))
                _sn = _sn.normalized() if _sn.length > 1e-9 else Vector((0, 0, 1))
                _t1 = _sn.cross(Vector((0, 0, 1)) if abs(_sn.z) < 0.95 else Vector((1, 0, 0))).normalized()
                _a = float(rng.uniform(0, 2 * math.pi))
                g = (_t1 * math.cos(_a) + _sn.cross(_t1) * math.sin(_a) + _sn * float(rng.uniform(0.0, OAKOG_CARD_OUT))).normalized()
                fixed_across = _sn.cross(g)
                fixed_across = (Matrix.Rotation(float(rng.uniform(-OAKOG_CARD_TILT, OAKOG_CARD_TILT)), 3, g) @ fixed_across).normalized()
            # keep sprays out of the ground: tilt up until the card's lowest point clears 0.3 m
            for _ in range(6):
                lowest = P0.z + min(0.0, (min(cv_ for _, cv_ in poly) - pv) * S * g.z,
                                    (max(cv_ for _, cv_ in poly) - pv) * S * g.z) - 0.5 * S * (1 - abs(g.z))
                if lowest >= 0.3:
                    break
                g.z += 0.35; g = g.normalized()
            if k == _kout:   # v2.6.7: aim the outermost card at the built wood tip so the tip ends inside it
                _tv = Pc(_tip_s) - P0
                if _tv.length > 1e-4:
                    g = _tv.normalized()
                    _ext = (max(cv_ for _, cv_ in poly) - pv) * S
                    if lb.get("tube") and not lb.get("twig") and _ext > 1e-4 and _tv.length > 0.85 * _ext:   # v2.6.8b: limb tip card grows (<=1.6x) to cover the wood tip
                        S *= min(float(sk.get("tip_grow", 1.6)), _tv.length / (0.85 * _ext))
            across = Vector((0, 0, 1)).cross(g)
            across = across.normalized() if across.length > 1e-6 else Vector((1, 0, 0))
            if lb.get("spire") or arch == "scale_spray":
                across = (Matrix.Rotation(rng.uniform(-0.9, 0.9), 3, g) @ across).normalized()
            elif fixed_across is not None:
                across = (fixed_across - g * fixed_across.dot(g))
                across = across.normalized() if across.length > 1e-6 else Vector((0, 0, 1)).cross(g).normalized()
            elif _fan and lb.get("twig"):
                across = (Matrix.Rotation(rng.uniform(-float(_fan[2]), float(_fan[2])), 3, g) @ across).normalized()
            else:
                roll = (sign * rng.uniform(0.25, 0.45)) if (arch == "flat_needle" or lb.get("pad")) else rng.uniform(-0.15, 0.15)
                if _inf and not lb.get("spire") and k != _kout and "_inroll" in lb:
                    roll = lb.pop("_inroll", roll)
                across = (Matrix.Rotation(roll, 3, g) @ across).normalized()   # flat_needle: slight shingle, still level
            nrm = across.cross(g).normalized()
            if nrm.z < 0:
                nrm = -nrm
            _lowz = min((across * ((cu_ - pu) * S) + g * ((cv_ - pv) * S)).z for (cu_, cv_) in poly)
            if P0.z + _lowz < 0.02 and _lowz < 0 and P0.z > 0.03 and k != _kout:   # v2.6.8: shrink about the pivot so no card corner goes below ground
                S *= max(0.2, (P0.z - 0.02) / -_lowz)
            ctr, _ = sk["main"].at_z(min(P0.z, sk["H"]))
            radial = Vector((P0.x - ctr.x, P0.y - ctr.y, float(os.environ.get("CARDNRM_UP", "0.35"))))   # CARDNRM_UP: preview variant only (default 0.35 unchanged)
            radial = radial.normalized() if radial.length > 1e-6 else Vector((0, 0, 1))
            ln = (nrm * 0.35 + radial * 0.65).normalized()
            _S_card = S
            if sk.get("card_clear"):   # v2.6.7 oak: drop cards that would touch scaffold wood (LOD0 + LOD1)
                if "_fatbvh" not in sk:
                    _fat = []
                    for _f, _m, _ax in zip(mb.f, mb.mat, mb.fax):
                        if _m != 0 or _ax is None:
                            continue
                        _P = [Vector(mb.v[i]) for i in _f]; _c = sum(_P, Vector()) / len(_P)
                        _p0, _p1, _k = _ax; _d = _p1 - _p0
                        _t = 0.0 if _d.length < 1e-9 else max(0.0, min(1.0, (_c - _p0).dot(_d) / _d.length_squared))
                        if (_c - (_p0 + _d * _t)).length > FAT_LIMB_RB:
                            _fat.append(_f)
                    sk["_fatbvh"] = BVHTree.FromPolygons(mb.v, _fat, all_triangles=False, epsilon=0.0) if _fat else None
                _bv = sk["_fatbvh"]
                if _bv is not None:
                    _cv = [P0 + across * ((cu_ - pu) * S) + g * ((cv_ - pv) * S) for (cu_, cv_) in poly]
                    _hit = lambda cv_list: any((_h := _bv.find_nearest(v_))[0] is not None and _h[3] < 0.07 for v_ in cv_list)
                    if _hit(_cv) and k == _kout:   # v2.6.7: tip card retried smaller, nearer the tip, before dropping
                        _S0 = S
                        for _f in (0.6, 0.4, 0.25, 0.15, 0.1):
                            _S = _S0 * _f; _s2 = max(0.0, _tip_s - 0.85 * _far * _f / max(1e-3, (Pc(_tip_s) - Pc(0.0)).length))
                            _P2 = Pc(_s2); _tv = Pc(_tip_s) - _P2
                            if _tv.length < 1e-4:
                                continue
                            _g2 = _tv.normalized(); _a2 = Vector((0, 0, 1)).cross(_g2)
                            _a2 = _a2.normalized() if _a2.length > 1e-6 else Vector((1, 0, 0))
                            _cv2 = [_P2 + _a2 * ((cu_ - pu) * _S) + _g2 * ((cv_ - pv) * _S) for (cu_, cv_) in poly]
                            if not _hit(_cv2):
                                P0, g, across, _cv = _P2, _g2, _a2, _cv2
                                S = _S; break
                    if _hit(_cv):
                        n_skip = sk.setdefault("_n_clear_skip", [0]); n_skip[0] += 1
                        continue
            if sk.get("card_tilt") or sk.get("card_backflip") or sk.get("card_hand"):   # v2.7.6 (own RNG per card position)
                _tr = np.random.default_rng(int(abs(P0.x) * 1e4) * 73856093 ^ int(abs(P0.y) * 1e4) * 19349663 ^ int(abs(P0.z) * 1e4) * 83492791 ^ (k * 2654435761) % (2 ** 32))
                _ctr = sk["main"].at_z(min(P0.z, sk["H"]))[0]
                if sk.get("multistem") and sk.get("card_hand"):   # radial from the nearest stem, not the shared centre
                    _cs = [ld_["axis"].at_z(min(P0.z, ld_["top"]))[0] for ld_ in sk["leaders"]]
                    _ctr = min(_cs, key=lambda c_: (c_.x - P0.x) ** 2 + (c_.y - P0.y) ** 2)
                _rad = Vector((P0.x - _ctr.x, P0.y - _ctr.y, 0.35)); _rad = _rad.normalized() if _rad.length > 1e-6 else Vector((0, 0, 1))
                if sk.get("card_tilt") and not lb.get("spire") and k != _kout:
                    _t0, _t1, _ftop, _fodd = sk["card_tilt"]
                    if P0.z > sk["H"] * (1.0 - _ftop) and _tr.random() < _fodd:
                        _th = math.radians(_tr.uniform(-6.0, 6.0))
                    else:
                        _th = math.radians(_tr.uniform(_t0, _t1)) * (1 if _tr.random() < 0.5 else -1)
                    _rl = _tr.uniform(-0.35, 0.35)   # random roll of the card about its normal
                    _a0, _g0 = across, g
                    for _thc in ((_th, -_th, 0.6 * _th, -0.6 * _th, 0.3 * _th, -0.3 * _th, 0.0) if sk.get("card_tilt_up") else (_th,)):   # v2.7.7: keep the tilt only if the card still faces up
                        across = (Matrix.Rotation(_thc, 3, _g0) @ _a0).normalized()
                        _nn = across.cross(_g0).normalized()
                        g = (Matrix.Rotation(_rl, 3, _nn) @ _g0).normalized(); across = (Matrix.Rotation(_rl, 3, _nn) @ across).normalized()
                        _nu = across.cross(g).normalized(); _nu = -_nu if _nu.z < 0 else _nu
                        _lt = (_nu * 0.35 + _rad * 0.65).normalized()
                        if (_nu if _nu.dot(_lt) > 0 else -_nu).z >= 0.05:
                            break
                nrm = across.cross(g).normalized()
                if nrm.z < 0:
                    nrm = -nrm
                ln = (nrm * 0.35 + _rad * 0.65).normalized()
                if sk.get("card_backflip"):
                    _e, _po, _pi = sk["card_backflip"]
                    _dh = math.hypot(P0.x - _ctr.x, P0.y - _ctr.y) / max(1e-3, float(sk.get("Rc") or 1.0))
                    if _tr.random() < (_po if _dh > _e else _pi):   # back face shown: brighter, sky-facing normal
                        across = -across; ln = (Vector((0, 0, 1)) * 0.7 + _rad * 0.3).normalized()
                if sk.get("card_hand"):   # one UV handedness: mirror the card instead of letting face() reverse it
                    (_u0, _v0), (_u1, _v1), (_u2, _v2) = poly[0], poly[1], poly[2]
                    _det = (_u1 - _u0) * (_v2 - _v0) - (_u2 - _u0) * (_v1 - _v0)
                    if across.cross(g).dot(ln) * _det > 0:   # face() then always reverses -> the det- handedness every other species uses
                        across = -across
            vid = [mb.add_v(P0 + across * ((cu_ - pu) * S) + g * ((cv_ - pv) * S)) for (cu_, cv_) in poly]
            f0 = len(mb.f)
            _puv = poly_uv
            if _atl:
                _tl = int(_trng.integers(_atl["tiles"])); _tile_use[_tl] += 1
                _puv = [atlas_uv(_u, _tl) for _u in poly_uv]
            if lod == 0:
                sk.setdefault("_card_len", []).append(float(S) * float(vlen))
                sk["_opaque_m2"] = sk.get("_opaque_m2", 0.0) + float(S) * float(S) * float(afrac)   # v2.8.10: drawn leaf area (alpha > 0.5)
                if _lf > 0:
                    sk.setdefault("_leaf_m", []).append(_lf * float(S))
            for t in range(ntri):
                tri = [0, t + 1, t + 2]
                mb.face([vid[i] for i in tri], [_puv[i] for i in tri], mat, True, tuple(ln))
            if lod == 0:
                sk.setdefault("_cards_s", []).append((lb.get("lid", -1), round(float(s), 3), bool(lb.get("twig")), bool(lb.get("spire")), tuple(P0)))
            if anchors is not None:
                anchors.append(tuple(P0))
                if lod == 1:
                    sk.setdefault("_anc_vids1", []).append(list(vid))
                else:
                    sk.setdefault("_anc_vids0", []).append(list(vid))
                if os.environ.get("FADBG"): print("FADBG", len(anchors) - 1, round(s, 3), lb.get("twig"), lb.get("tube"), lb.get("spire"), round(lb["L"], 2), lb.get("rb"), lb.get("tube_end"))
            if _tipm and k == _kout and os.environ.get("TT_DBG"):
                print("TTDBG", lb.get("twig"), round(_tip_s,3), round(s,3), round(_far,3), round((Pc(_tip_s) - P0).length,3), round((Pc(_tip_s) - P0).normalized().dot(g),3), n, round(lb["L"],2))
            if _tipm and not _inner:
                _far = (_vmax - pv) * S
                _ac = (across - g * across.dot(g)).normalized()
                _crd = (P0.copy(), g.copy(), _ac, _far, (min(cu_ for cu_, _ in poly) - pu) * S, (max(cu_ for cu_, _ in poly) - pu) * S)
                _cards.append(_crd)
                _cfr.append((P0.copy(), g.copy(), across.copy(), S, pu, pv, k == _kout))
                _o = _tip_over(Pc(_tip_s), _crd)
                _best = _o if _best is None else min(_best, _o)
            if k == _kout and sk.get("card_clear"):
                S = _S_card; _far = (_vmax - pv) * S
            if k == 0 and sum(1 for q_ in samples if not q_.get("x")) < 60:
                samples.append({"P0": tuple(P0), "face": f0})
            elif lod == 0:   # v2.7.6: every other LOD0 card too (per-card pivot report; legacy 60-sample stats unchanged)
                samples.append({"P0": tuple(P0), "face": f0, "x": 1, "k": int(k), "s": round(float(s), 3), "twig": bool(lb.get("twig"))})
        if _tipm and os.environ.get("TT_DBG") and (_best is None or _best > 0.05):
            print("TTBAD", sorted(k_ for k_ in lb if not callable(lb[k_])), lb.get("rb"), lb.get("tube"), _kout, n, None if _best is None else round(_best, 3), round(lb["L"], 2), round(_far, 3), lod)
        if _tipm and sk.get("tip_hide") and lb.get("_tring") and _cards:   # v2.6.10 redcedar: wood ends inside the dense part of the
            _a0, _a1, _tb, _tt = lb["_tring"]; _d = _tt - _tb; _Lt = _d.length   # outermost spray (cards' alpha gaps showed bare sticks)
            if _Lt > 1e-4:
                _d = _d / _Lt
                _co = max(_cards, key=lambda c_: (c_[0] - _tb).dot(_d))
                _keep = (_co[0] - _tb).dot(_d) + float(sk["tip_hide"]) * max(0.0, _co[3])
                _sh = max(0.0, min(_Lt - 0.02, _Lt - _keep))
                sk.setdefault("_tip_hide", []).append(_sh)
                if _sh > 0:
                    for _vi in range(_a0, _a1):
                        mb.v[_vi] = tuple(Vector(mb.v[_vi]) - _d * _sh)
                    lb["_tring"] = (_a0, _a1, _tb, _tt - _d * _sh)
                    _best = min(_tip_over(_tt - _d * _sh, c_) for c_ in _cards)
        if _tipm and _best is not None and _best > 0.04 and lb.get("_tring") and not os.environ.get("TT_NOFIX"):
            # v2.6.7: twig still pokes out -> pull its built tip ring back along the twig until it ends inside a card
            _a0, _a1, _tb, _tt = lb["_tring"]; _d = _tt - _tb; _Lt = _d.length
            if _Lt > 1e-4:
                _d = _d / _Lt; _sh = 0.0
                # v2.6.7b: never pull the tip back past a card pivot (keeps foliage_attached)
                _shmax = min(0.7 * _Lt, max(0.0, _Lt - max((c_[0] - _tb).dot(_d) for c_ in _cards) - 0.01))
                while _best > 0.04 and _sh < _shmax:
                    _sh = min(_shmax, _sh + 0.05)
                    _best = min(_tip_over(_tt - _d * _sh, c_) for c_ in _cards)
                for _vi in range(_a0, _a1):
                    mb.v[_vi] = tuple(Vector(mb.v[_vi]) - _d * _sh)
        if _fx and _cfr and lb.get("_tring"):   # v2.6.11 redcedar: cards stay put; the twig tip is pulled back along the twig
            _a0, _a1, _tb, _tt = lb["_tring"]   # until it ends on an opaque texel of one of its cards (any leaf_pivot: the
            _ctr = sum((Vector(mb.v[_vi]) for _vi in range(_a0, _a1)), Vector()) / max(1, _a1 - _a0)   # v2.6.10 cut assumed the
            _dd = _tb - _ctr; _Ld = _dd.length                                                          # preset bottom-centre pivot)
            if _Ld > 1e-4:
                _dd = _dd / _Ld; _fr = [c_[:6] for c_ in _cfr]
                _lim = max(0.0, min(_Ld - 0.02, _Ld - max((c_[0] - _tb).dot(-_dd) for c_ in _cfr) - 0.01))   # never past a card pivot
                _sh = 0.0
                while _sh < _lim and not covered_by_cards(_ctr + _dd * _sh, _fr):
                    _sh = min(_lim, _sh + 0.01)
                if not covered_by_cards(_ctr + _dd * _sh, _fr):
                    _sh = _lim
                if _sh > 0:
                    for _vi in range(_a0, _a1):
                        mb.v[_vi] = tuple(Vector(mb.v[_vi]) + _dd * _sh)
                    lb["_tring"] = (_a0, _a1, _tb, _tt + _dd * _sh)
                    sk.setdefault("_cov_cut", []).append(_sh)
        if _spn is not None and _cfr and lb.get("_tring"):   # v2.6.11: bare wood past the sprays' opaque texels
            _a0, _a1, _tb, _tt = lb["_tring"]
            _ctr = sum((Vector(mb.v[_vi]) for _vi in range(_a0, _a1)), Vector()) / max(1, _a1 - _a0)
            _fr = [c_[:6] for c_ in _cfr]; _dd = _tb - _ctr; _Ld = _dd.length; _bare = _Ld
            for _i in range(int(_Ld / 0.01) + 1):
                if covered_by_cards(_ctr + _dd * (min(_Ld, _i * 0.01) / max(_Ld, 1e-9)), _fr):
                    _bare = _i * 0.01; break
            sk.setdefault("_bare", []).append(_bare)
        if _tipm and _best is not None:
            sk["_tipchk"].append(("twig" if lb.get("twig") else "limb", float(max(0.0, _best))))
    return int(cnt.sum()) - sk.get("_n_clear_skip", [0])[0], ntri, samples


def raster_uv(tris, res=256):
    """tris: (N,3,2) Blender UVs (v up). Returns top-down bool mask res x res. Wraps nothing."""
    m = np.zeros((res, res), bool)
    if len(tris) == 0:
        return m
    t = np.round(np.asarray(tris, np.float64), 5)
    t = np.unique(t.reshape(len(t), 6), axis=0).reshape(-1, 3, 2)
    for tri in t:
        px = tri[:, 0] * res; py = (1.0 - tri[:, 1]) * res
        x0, x1 = int(max(0, np.floor(px.min()))), int(min(res, np.ceil(px.max()) + 1))
        y0, y1 = int(max(0, np.floor(py.min()))), int(min(res, np.ceil(py.max()) + 1))
        if x0 >= x1 or y0 >= y1:
            continue
        Y, X = np.mgrid[y0:y1, x0:x1] + 0.5
        (ax_, ay), (bx, by), (cx, cy) = zip(px, py)
        den = (by - cy) * (ax_ - cx) + (cx - bx) * (ay - cy)
        if abs(den) < 1e-12:
            continue
        l1 = ((by - cy) * (X - cx) + (cx - bx) * (Y - cy)) / den
        l2 = ((cy - ay) * (X - cx) + (ax_ - cx) * (Y - cy)) / den
        l3 = 1 - l1 - l2
        e = -0.5 / res * 4
        m[y0:y1, x0:x1] |= (l1 >= e) & (l2 >= e) & (l3 >= e)
    return m


def down(img, res=256):
    h, w = img.shape[:2]
    ys = (np.arange(res) * h // res); xs = (np.arange(res) * w // res)
    return img[ys][:, xs]


def _hp(a, r=4):
    return a - blur(a, r)


def _corr(a, b):
    a = a.ravel() - a.mean(); b = b.ravel() - b.mean()
    d = math.sqrt(float((a * a).sum() * (b * b).sum()))
    return float((a * b).sum() / d) if d > 1e-12 else 0.0



def pivot_tolerance(pc):
    """v2.5.1 leaf_pivot_on_mesh rule. gap = attach growth coord to the nearest alpha end.
    opaque (alpha_at_attach_frac >= 0.9) and gap <= 0.10 -> pass; opaque and gap <= 0.20 -> warn; else fail."""
    rng, g, fr = pc.get("alpha_growth_range"), pc.get("attach_growth_coord"), pc.get("alpha_at_attach_frac") or 0.0
    if not pc.get("cards_checked") or rng is None or g is None:
        return {"status": "fail", "gap": None, "reason": "no attach samples / empty alpha"}
    gap = round(max(0.0, min(abs(g - rng[0]), abs(rng[1] - g))), 4)
    if fr < 0.9:
        return {"status": "fail", "gap": gap, "reason": f"pivot on transparent pixels (alpha_at_attach_frac {fr})"}
    if gap <= 0.10:
        return {"status": "pass", "gap": gap}
    if gap <= 0.20:
        return {"status": "warn", "gap": gap, "reason": f"pivot {gap:.3f} up the stem; stub below may show"}
    return {"status": "fail", "gap": gap, "reason": f"pivot {gap:.3f} from the nearest alpha end (> 0.20)"}

BAKED_LABELS = ("impostor", "clump")   # v2.6.1: atlases baked per tree from LOD0 geometry

def orientation_checks(tex_paths, island_mask, alpha_tex, label, strand=False):
    """Read the TGAs back from disk and test orientation in a way a v-flip would fail.

    alpha textures: alpha must sit inside the rasterised LOD UV-island mask (containment),
    with a clear margin over the v-flipped image. Full-coverage maps: nrm (G = d/dv) and
    mga (B = AO) must correlate with the albedo/alpha structure as written, clearly better
    than when flipped; constant maps are reported n/a.
    strand (v2.9.5, weeping-willow pendulous strand albedo only): a weak upright score is a
    warn. A fail is only when the v-flipped image fits clearly better. Other species stay strict.
    """
    out = {}
    imgs = {k: down(load_tga(v).astype(np.float32) / 255.0) for k, v in tex_paths.items()}
    alb = imgs["alb"]
    ref = alb[..., 3] if alpha_tex else alb[..., :3].mean(-1)
    MARGIN = 0.05
    for key, fp in tex_paths.items():
        name = Path(fp).name
        im = imgs[key]
        if key == "alb":
            if not alpha_tex:
                out[name] = {"status": "n/a", "reason": "n/a - full coverage (tiling bark, no empty space to land in)"}
                continue
            a = im[..., 3] > 0.5
            af = a[::-1]
            mf = island_mask[::-1]
            sym = float((mf & island_mask).sum() / max(1, (mf | island_mask).sum()))
            if sym > 0.97:
                out[name] = {"status": "n/a", "reason": f"n/a - UV islands are v-flip symmetric (IoU {sym:.3f}, quad cards); "
                             "orientation covered by checks.leaf_pivot_on_mesh"}
                continue
            cw = float((a & island_mask).sum() / max(1, a.sum()))
            cf = float((af & island_mask).sum() / max(1, af.sum()))
            ok = cw >= 0.9 and cw - cf >= MARGIN
            st = "pass" if ok else "fail"
            extra = {}
            # v2.6.1: per-tree-baked atlases (impostor/clump) -> island size varies with seed/geometry; a real
            # v-flip makes the FLIPPED image fit clearly better. Only that is a fail; weak-but-upright is amber.
            # v2.9.5: willow pendulous-strand leaf/clump albedo too. Strand tiles are mostly empty, and a card
            # the ground shortens only maps the stem end, so upright containment can sit near 0.81 while the
            # flipped image fits worse. That is not a flip. Other species' leaves stay on the strict 0.90 rule.
            if not ok and (label in BAKED_LABELS or strand) and not (cw >= 0.9 and cf >= 0.9):
                if cf - cw >= MARGIN:
                    st = "fail"; extra["reason"] = f"v-flipped image fits the islands better ({cf:.3f} vs {cw:.3f})"
                else:
                    st = "warn"; extra["reason"] = f"weak containment {cw:.3f} (flipped {cf:.3f}); not flipped"
            # v2.5: impostor/far-view albedo only -> amber 'warn' when slightly under threshold but clearly not flipped
            if not ok and st == "fail" and label == "impostor" and 0.80 <= cw < 0.90 and cw - cf >= 0.30:
                st = "warn"
                extra["reason"] = f"edge-on pads, score {cw:.3f} (flipped {cf:.2f})"
            if not ok and cw >= 0.9 and cf >= 0.9:
                st = "inconclusive"   # v2.5.1: resolved below from the sibling nrm/mga checks
            out[name] = {"status": st, **extra, "metric": "alpha inside rasterised UV islands",
                         "as_written": round(cw, 4), "if_vflipped": round(cf, 4), "margin_req": MARGIN,
                         "island_px": int(island_mask.sum())}
            continue
        if key == "nrm":
            feat = im[..., 1]
            r = ref
            target = np.roll(r, -1, 0) - np.roll(r, 1, 0)   # d/d(row): matches G encoding
            target = blur(target, 1)
        else:  # mga -> AO channel vs reference
            feat = im[..., 2]
            target = ref
        if float(feat.std()) < 1e-3:
            out[name] = {"status": "n/a", "reason": "n/a - constant map (orientation-free)"}
            continue
        cw = _corr(_hp(feat), _hp(target)); cf = _corr(_hp(feat[::-1]), _hp(target))
        ok = cw >= 0.3 and cw - cf >= 0.1
        st = "pass" if ok else "fail"
        if not ok and label in BAKED_LABELS and cf - cw < 0.1:   # v2.6.1: weak corr, not flipped -> amber
            st = "warn"
        out[name] = {"status": st, **({"reason": f"weak correlation {cw:.3f} (flipped {cf:.3f}); not flipped"} if st == "warn" else {}),
                     "metric": ("nrm G vs d/dv of " if key == "nrm" else "mga B(AO) vs ") + ("alb alpha" if alpha_tex else "alb luminance"),
                     "corr_as_written": round(cw, 4), "corr_if_vflipped": round(cf, 4), "margin_req": 0.1}
    # v2.5.1: alpha fits both ways (e.g. full-height spray filling the card) -> the containment test cannot see a flip.
    # n/a if a sibling nrm/mga passes; fail if a sibling fails; warn if siblings are missing/constant/n/a.
    for name, e in out.items():
        if e["status"] != "inconclusive":
            continue
        sib = [Path(fp).name for k, fp in tex_paths.items() if k in ("nrm", "mga")]
        st_sib = [out.get(n, {}).get("status") for n in sib]
        if "fail" in st_sib:   # a failing sibling always wins
            e["status"] = "fail"
            e["reason"] = "inconclusive - alpha fits both ways and the nrm/mga sibling check failed"
        elif "pass" in st_sib:
            e["status"] = "n/a"
            e["reason"] = "inconclusive - alpha fits both ways (symmetric card); orientation proven by nrm/mga"
        else:   # siblings missing / constant / n/a: nothing can prove orientation -> amber
            e["status"] = "warn"
            e["reason"] = "inconclusive - alpha fits both ways, no nrm/mga to confirm"
    return out


def black_pct(tex_path, uvpts, alpha_tex):
    img = load_tga(tex_path).astype(np.float32) / 255.0
    s = sample_img(img, uvpts)
    lum = s[:, :3].mean(1)
    inside = s[:, 3] > 0.5 if alpha_tex else np.ones(len(s), bool)
    return float((lum[inside] < 0.03).mean() * 100) if inside.any() else 100.0


def mesh_uv_tris(ob, mat_index):
    me = ob.data; me.calc_loop_triangles()
    uv = me.uv_layers[0].data
    return np.array([[tuple(uv[i].uv) for i in t.loops] for t in me.loop_triangles if t.material_index == mat_index])


def bake_clump(p, cam, leaf_mat, shape, side, pack, pid, rng):
    """Bake a clump atlas from LOD0 spray cards: a fan of real LOD0 cards (leaf material) rendered top-down."""
    res = p["texture_res"]
    poly, (pu, pv), vlen, afrac = shape
    mb = MB()
    n = 7   # v2.6.7: open sprig fan (LOD0 card texture, varied lengths) instead of a solid wedge
    for k in range(n):
        f = (k + 0.5) / n
        ang = math.radians(-34 + 68 * f + rng.normal(0, 2.0))
        base = Vector((0, 0.0, 0.001 * k))  # all stems meet at the clump origin -> wedge, wide at the tips
        g = Vector((math.sin(ang), math.cos(ang), 0))
        across = Vector((g.y, -g.x, 0))
        S = (0.80 - 0.30 * abs(f - 0.5) * 2) * rng.uniform(0.85, 1.0)
        vid = [mb.add_v(base + across * ((cu - pu) * S) + g * ((cv - pv) * S)) for cu, cv in poly]
        uvs = [canon_to_uv(a, b, side) for a, b in poly]
        if _ATLAS[0]:   # v2.8.9: the clump fan cycles through the atlas tiles
            uvs = [atlas_uv(_u, k % _ATLAS[0]["tiles"]) for _u in uvs]
        for t in range(len(poly) - 2):
            tri = [0, t + 1, t + 2]
            mb.face([vid[i] for i in tri], [uvs[i] for i in tri], 0, True)
    # central spray on top
    ob = mb.to_object("clump_bake", [leaf_mat])
    a = np.array(mb.v)
    x0, y0 = a[:, 0].min(), a[:, 1].min(); x1, y1 = a[:, 0].max(), a[:, 1].max()
    sc_ = max(x1 - x0, y1 - y0) * 1.22
    cx = (x0 + x1) / 2; cy = y0 - 0.02 * sc_ + sc_ / 2  # fan origin hugs the bottom edge
    scn = bpy.context.scene
    scn.render.resolution_x = scn.render.resolution_y = res
    scn.render.film_transparent = True
    cam.data.type = "ORTHO"; cam.data.ortho_scale = sc_
    cam.location = (cx, cy, 50); cam.rotation_euler = (0, 0, 0)
    fp = pack / "_clump.png"
    scn.render.filepath = str(fp)
    bpy.ops.render.render(write_still=True)
    im = bpy.data.images.load(str(fp)); w, h = im.size
    px = np.empty(w * h * 4, np.float32); im.pixels.foreach_get(px)
    arr = px.reshape(h, w, 4)[::-1].copy(); bpy.data.images.remove(im); fp.unlink(missing_ok=True)
    bpy.data.objects.remove(ob)
    alpha = (arr[..., 3] > 0.5).astype(np.float32)
    # trim the pointed spray tips above the widest row: the clump becomes a wedge (narrow at the
    # stem, widest near the top), which reads the same at LOD1 distance but makes a v-flip detectable
    wid = alpha.sum(1); rows = np.where(wid > 0)[0]
    if rows.size:
        r_w = int(np.argmax(wid)); cut = max(int(rows[0]), r_w - int(0.06 * (rows[-1] - rows[0])))
        pass   # v2.6.7: no flat-top trim (kept the sprig tips; fan is still narrow at the stem -> v-flip detectable)
    rgb = arr[..., :3]
    mean = rgb[alpha > 0].mean(0) if (alpha > 0).any() else np.array([0.15, 0.3, 0.1])
    rgb = np.where(alpha[..., None] > 0, rgb / np.maximum(arr[..., 3:4], 1e-3), mean)
    rgb = np.clip(np.maximum(rgb, 0.04), 0, 1)
    hh = blur(alpha, 2)
    t = {"alb": np.dstack([rgb, alpha]), "nrm": np.dstack([height_to_normal(hh, 2.0), np.ones_like(hh)]),
         "mga": np.dstack([np.zeros_like(hh), gloss_from_rough(np.full_like(hh, p["_sp"]["leaf_rough"])),
                           np.clip(0.7 + 0.3 * hh, 0, 1)]), "alpha": alpha}
    # stem end of the clump = fan origin (0,0) in image coords (y down)
    piv = (float((0 - cx) / sc_ + 0.5), float(1 - ((0 - cy) / sc_ + 0.5)))
    return t, piv


def export_fbx(ob, path):
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    ob.select_set(True); bpy.context.view_layer.objects.active = ob
    bpy.ops.export_scene.fbx(filepath=str(path), use_selection=True, apply_scale_options="FBX_SCALE_UNITS",
                             path_mode="STRIP", use_custom_props=False, mesh_smooth_type="FACE",
                             use_tspace=True, add_leaf_bones=False, bake_anim=False,
                             axis_forward="-Z", axis_up="Y")


def bounds(ob):
    a = np.array([v.co[:] for v in ob.data.vertices])
    return a.min(0), a.max(0)


# ---------------------------------------------------------------------------
# Pipeline
# ---------------------------------------------------------------------------

def form_checks_v268(p, sk):
    """v2.6.8 cheap form checks from the LOD0 card placement record (sk['_cards_s'] = (path, s, twig, spire, P0))."""
    out = {}
    cs = [c for c in sk.get("_cards_s", []) if not c[3]]
    fam, spc = p["family"], p.get("species")
    if not cs:
        return out
    def _rad(q):
        c_, _ = sk["main"].at_z(min(float(q[2]), sk["H"])); return math.hypot(q[0] - c_.x, q[1] - c_.y)
    tipr = {}
    for lb in sk["limbs"]:
        if lb.get("tube") and not lb.get("twig") and not lb.get("snag") and not lb.get("spire") and "lid" in lb:
            tipr[lb["lid"]] = max(_rad(lb["P"](1.0)), 1e-3)
    # position along the parent branch, 0 = trunk, 1 = branch tip (twig cards projected radially onto their limb)
    cs = [(li, min(1.2, _rad(q) / tipr[li]), tw, sp_, q) for li, s_, tw, sp_, q in cs if li in tipr]
    if not cs:
        return out
    if fam == "larch":
        byp = {}
        for li, s_, tw, _, _ in cs:
            byp.setdefault(li, []).append(s_)
        occ = []; smin = []
        for v in byp.values():
            if len(v) >= 3:
                occ.append(len({min(4, int(x * 5)) for x in v}) / 5.0); smin.append(min(v))
        mo = float(np.mean(occ)) if occ else 0.0; ms = float(np.mean(smin)) if smin else 1.0
        out["larch_tuft_coverage"] = {"status": "pass" if mo >= 0.55 and ms <= 0.25 else "warn", "mean_bin_occupancy": round(mo, 3),
                                      "mean_first_tuft_s": round(ms, 3), "paths": len(occ),
                                      "measured": "per primary branch (>=3 tufts incl. its twigs): share of 5 equal bins of radial position trunk->branch tip holding a tuft; target >=0.55 and first tuft <=0.25 (0 = trunk axis, so the bark surface itself sits at ~0.1-0.2)"}
    if fam == "pine":
        ss = np.array([c[1] for c in cs])
        f_in = float((ss < 0.30).mean()); f_out = float((ss >= 0.5).mean())
        out["pine_needle_coverage"] = {"status": "pass" if f_in <= 0.10 and f_out >= 0.6 else "warn", "frac_cards_inner_30pct": round(f_in, 3),
                                       "frac_cards_outer_half": round(f_out, 3), "s_min_p05": round(float(np.percentile(ss, 5)), 3),
                                       "measured": "card pivot radial position along its primary branch (0 trunk, 1 branch tip; twig cards included); target <=10% inside 0.3 and >=60% beyond 0.5"}
    if spc == "lodgepole_pine":
        P = np.array([c[4] for c in cs]); ctr = []
        for q in P:
            c_, _ = sk["main"].at_z(min(float(q[2]), sk["H"])); ctr.append((c_.x, c_.y))
        r = np.hypot(P[:, 0] - np.array(ctr)[:, 0], P[:, 1] - np.array(ctr)[:, 1]); z = P[:, 2]
        bins = np.linspace(z.min(), z.max() + 1e-6, 11); rel = np.zeros_like(r)
        for i in range(10):
            m = (z >= bins[i]) & (z < bins[i + 1])
            if m.any():
                rel[m] = r[m] / max(1e-3, r[m].max())
        fo = float((rel >= 2 / 3).mean())
        out["lodgepole_outer_third"] = {"status": ("pass" if fo >= 0.5 else "warn") if p.get("age_class") != "young" else "info", "frac_cards_outer_third": round(fo, 3),
                                        "measured": "card pivots with radius >= 2/3 of the max radius in their 10%-height band; target >=0.5"}
        ang = []
        for lb in sk["limbs"]:
            if lb.get("tube") and not lb.get("twig") and not lb.get("snag") and not lb.get("spire"):
                d = lb["P"](1.0) - lb["P"](0.0)
                ang.append(math.degrees(math.atan2(d.z, math.hypot(d.x, d.y))))
        if ang:
            ma = float(np.mean(ang))
            out["lodgepole_branch_angle"] = {"status": "pass" if 25 <= ma <= 50 else "warn", "mean_deg": round(ma, 1),
                                             "p10_p90_deg": [round(float(np.percentile(ang, 10)), 1), round(float(np.percentile(ang, 90)), 1)],
                                             "measured": "primary limb chord base->tip elevation above horizontal; target mean 25-50 deg"}
    return out

# ---------------------------------------------------------------------------
# v2.9.0 Weeping willow (Timberline 0.1.84): skeleton, strand curtains, LOD1 curtain panels, overdraw report
# ---------------------------------------------------------------------------
_WILLOW = [False, {}]
WILLOW_CARD_M = (1.8, 2.6)        # one strand card (one atlas branchlet) length range; leaves ~ 0.34 x card width = 8-13 cm
WILLOW_L1_CARD_M = (3.0, 3.8)     # LOD1 curtain panel length range (3 branchlets per clump tile)
WILLOW_YAW_DEG = 35.0             # strand card yaw about Z around "facing out of the crown"
WILLOW_GAP_M = (0.25, 1.10)       # mature/old: curtain bottom above ground (x sqrt(H/12))
WILLOW_STEP_M = 0.035             # candidate anchor spacing along a limb (the budget takes a seeded subset)
WILLOW_MIN_CANDS = 1800           # at least this many candidate anchors (spacing shrinks on small trees, >= 6 mm)
WILLOW_YOUNG_CARD = 0.58          # young strand card length x (leaves follow: juvenile ~5-8 cm)
# v2.9.2 (Timberline 0.1.86, Darcy: "foliage on the thin side" at the 8000-tri cap): multi-strand cards. One strand card
# spans k adjacent atlas tiles side by side (k strands, k x as wide, same leaf size, same 2 tris) -> about k x the leaf
# cover per triangle. Outer curtain k=3, dome top k=2, inner k=1 (hidden; wider there = overdraw only), young k=2;
# LOD1 panels span 3 clump tiles (9 strands), so LOD1 reaches LOD0's alpha-weighted area inside its budget.
WILLOW_MULTI = os.environ.get("WILLOW_MULTI", "1") != "0"          # 0 = v2.9.1 single-strand cards
WILLOW_K_OUTER = int(os.environ.get("WILLOW_K_OUTER", "3"))
WILLOW_K_TOP = int(os.environ.get("WILLOW_K_TOP", "2"))       # dome-top strands lying out over the crown (top cover)
WILLOW_K_INNER = int(os.environ.get("WILLOW_K_INNER", "1"))   # inner strands (hidden inside the curtain: wider cards there only add overdraw)
WILLOW_K_YOUNG = int(os.environ.get("WILLOW_K_YOUNG", "2"))
WILLOW_K_L1 = int(os.environ.get("WILLOW_K_L1", "3"))
WILLOW_CARD_COMPOSITE = os.environ.get("WILLOW_CARD_COMPOSITE", "1") != "0"   # v2.9.2: plain leaf / twig card -> strand atlas from it
WILLOW_OD_MAX = float(os.environ.get("WILLOW_OD_MAX", "15"))   # v2.9.2: LOD0 side mean card layers above this -> step the k level down


def willow_strands_per_card(pl, n_cols, lod=0):
    """v2.9.2: atlas tiles (strands) per card for one chain."""
    if not WILLOW_MULTI:
        return 1
    lev = int(_WILLOW[1].get("k_level", 0))   # overdraw guard: 0 full, 1 top -> inner k, 2 outer k-1, 3 single strands
    if lod:   # young LOD1 keeps 1-tile panels (a 3-tile panel is wider than a sapling's curtain)
        k = 1 if pl.get("young") else WILLOW_K_L1
    elif lev >= 3:
        k = 1
    elif pl.get("young"):
        k = WILLOW_K_YOUNG if lev == 0 else 1
    elif pl["out"] > 0.5:
        k = WILLOW_K_OUTER if lev < 2 else WILLOW_K_OUTER - 1
    else:
        k = WILLOW_K_TOP if (pl.get("top") and lev == 0) else WILLOW_K_INNER
    return max(1, min(int(k), int(n_cols)))


def willow_card_scale(H):
    """Strand card length x by tree height (leaf size follows): young sapling WILLOW_YOUNG_CARD, mature 1.0 (leaves
    ~8-13 cm), old growth ~1.2 (10-15 cm)."""
    if float(H) < 6.0:
        return WILLOW_YOUNG_CARD
    return float(np.clip(math.sqrt(float(H) / 12.0), 0.9, 1.22))


def _willow_on(p):
    return p.get("species") == "weeping_willow" and os.environ.get("WILLOW", "1") != "0"


def _palm_on(p):
    return p.get("species") == "fan_palm" and os.environ.get("PALM", "1") != "0"


def _willow_leaf_prep(p):
    """v2.9.0: the willow needs a strand atlas (kind willow_strand, 1:8 tiles). A leaf texture without that meta (a broad
    leaf photo, a twig spray, a missing file) is replaced by the built-in procedural strand atlas (twig_spray 1.4.0) -> manifest note."""
    meta = None
    try:
        meta = leaf_atlas_meta(p)
    except Exception as e:
        meta = None; log(f"willow: leaf atlas meta ignored ({e})")
    if meta and meta.get("kind") == "willow_strand" and p.get("leaf_texture"):
        _WILLOW[1]["leaf_source"] = {"kind": "file", "path": str(p["leaf_texture"]), "atlas_src": meta.get("src")}
        return
    # v2.9.6: a single card whose stem sits in the top half (leaf_pivot v > 0.5, e.g. weepingwillow_leaf 4,
    # stem at the top of the photo, leaves hanging down) is that hanging image. The bottom-stem composite
    # would anchor the leaf tips and the pivot's v would no longer be tile-local. Keep one tile instead.
    _lp = p.get("leaf_pivot")
    _pv = None
    if _lp and p.get("leaf_texture") and Path(str(p["leaf_texture"])).is_file():
        try:
            _pv = float(_lp[1])
        except (TypeError, ValueError, IndexError):
            _pv = None
    if _pv is not None and _pv > 0.5:
        p["leaf_atlas"] = {"kind": "willow_strand", "grid": [1, 1], "tiles": 1,
                           "pivot": [float(_lp[0]), _pv], "generator": VERSION}
        _WILLOW[1]["leaf_source"] = {"kind": "file", "path": str(p["leaf_texture"]), "atlas_src": "leaf_pivot",
                                     "stand_in": False,
                                     "note": "v2.9.6: leaf_pivot is in the top half of a single card -> one hanging tile (stem at that v); not the bottom-stem strand composite"}
        return
    import tempfile
    sys.path.insert(0, str(SCRIPT_DIR))
    import twig_spray
    res = max(512, int(p["texture_res"]))
    _lt = p.get("leaf_texture")
    if WILLOW_CARD_COMPOSITE and _lt and Path(_lt).is_file() and hasattr(twig_spray, "strand_atlas_from_cards"):
        # v2.9.2: a plain leaf / twig card (texgen "twig" set, or the tiles of a twig_spray atlas) -> willow strand atlas
        # stacked from it (the user's own leaves; the source file is only read)
        try:
            im = bpy.data.images.load(str(_lt), check_existing=False)
            w_, h_ = im.size
            px = np.empty(w_ * h_ * 4, np.float32); im.pixels.foreach_get(px)
            bpy.data.images.remove(im)
            img = px.reshape(h_, w_, 4)[::-1].copy()
            cards = [img]
            if meta and meta.get("grid") and tuple(meta["grid"]) != (1, 1):
                C_, R_ = meta["grid"]; th_, tw_ = h_ // R_, w_ // C_
                cards = [img[(k // C_) * th_:(k // C_ + 1) * th_, (k % C_) * tw_:(k % C_ + 1) * tw_] for k in range(int(meta["tiles"]))]
            rgba, m = twig_spray.strand_atlas_from_cards(cards, res, None, 1)
            d = Path(tempfile.mkdtemp(prefix="tl_willow_strand_"))
            import atexit, shutil
            atexit.register(shutil.rmtree, str(d), True)
            fp = d / f"weepingwillow_strand_card_{res}.png"
            twig_spray.save(rgba, m, str(fp))
            _WILLOW[1]["leaf_source"] = {"kind": "file_composite", "path": str(_lt), "stand_in": False, "generator": m.get("generator"),
                                         "cards": m.get("cards"), "coverage_mean": m.get("coverage_mean"),
                                         "note": "v2.9.2: leaf texture is a plain leaf / twig card -> strand atlas stacked from it (source file unchanged)"}
            p["leaf_texture"] = str(fp)
            p["leaf_atlas"] = {k: m[k] for k in ("kind", "grid", "tiles", "pivot", "generator", "leaf_len_frac") if k in m}
            return
        except Exception as e:
            log(f"willow: leaf card composite failed ({e}) -> procedural strand atlas")
    rgba, m = twig_spray.make_atlas("weeping_willow", res, None, 1)
    d = Path(tempfile.mkdtemp(prefix="tl_willow_strand_"))   # per export (parallel exports never share the file)
    import atexit, shutil
    atexit.register(shutil.rmtree, str(d), True)   # v2.9.1: the atlas is copied into the pack; drop the temp dir when Blender exits
    fp = d / f"weepingwillow_strand_{res}.png"
    twig_spray.save(rgba, m, str(fp))
    _WILLOW[1]["leaf_source"] = {"kind": "procedural", "generator": m.get("generator"), "stand_in": True,
                                 "replaced": str(p.get("leaf_texture") or "") or None,
                                 "note": "leaf texture is not a willow strand atlas -> built-in procedural strand atlas (twig_spray weeping_willow)"}
    p["leaf_texture"] = str(fp)
    p["leaf_atlas"] = {k: m[k] for k in ("kind", "grid", "tiles", "pivot", "generator", "leaf_len_frac") if k in m}


def _bez(P0, P1, P2, P3):
    def P(s):
        s = min(1.0, max(0.0, s)); t = 1.0 - s
        return P0 * (t * t * t) + P1 * (3 * t * t * s) + P2 * (3 * t * s * s) + P3 * (s * s * s)
    return P


def _arc_len(P, n=24):
    return sum((P((k + 1) / n) - P(k / n)).length for k in range(n))


def build_skeleton_willow(p, rng, reach=1.0, limb_keep=None):
    """v2.9.0: weeping willow wood. young: one upright stem with light up-arching limbs. mature / old growth: short stout
    trunk, split at ~0.15-0.25 H into 3-5 upward-arching leaders that bend outward near the top; secondaries leave the
    leaders and arch up-and-out, then droop at the tip (the strand curtains hang from them). Old growth: wider, heavier,
    plus 1-3 broken limb stubs and a few broken (shortened) secondaries. Own random stream (seed * 6311 + 84)."""
    sp = p["_sp"]; H = float(p["height_m"]); r_dbh = float(p["_r_dbh"])
    age = p.get("age_class", "mature"); young = age == "young"; old = age == "old_growth"
    wr = np.random.default_rng(int(p["seed"]) * 6311 + 84)
    Wt = 0.5 * float(p["crown_width_m"]) * reach
    dens = density_mult(p["branch_density"])
    hs = (H / 12.0) ** 0.8
    lean = wr.normal(0, 0.10, 2) * r_dbh * (2.5 if old else 1.0)
    up = Vector((0, 0, 1))
    limbs = []; lid = 0; leaders = []; n_stub = 0; n_broken = 0
    if young:
        zs = np.linspace(0, H, 16)

        def r_tr(z):
            return max(0.010, 1.10 * r_dbh * max(0.0, 1 - z / H) ** 0.85)
        main = Axis([(float(lean[0] * (z / H) ** 2), float(lean[1] * (z / H) ** 2), float(z)) for z in zs], [r_tr(z) for z in zs])
        fork, z_f, n_lead = False, None, 1
        n = max(6, int(round(float(wr.uniform(12, 15)) * dens ** 0.5)))
        if limb_keep is not None:
            n = max(4, min(n, int(limb_keep)))
        ph = float(wr.uniform(0, 2 * math.pi)); cb = max(0.8, float(p["crown_base"]) * H)
        for k in range(n):
            tr = (k + float(wr.uniform(0.2, 0.8))) / n
            z0 = cb + (0.90 * H - cb) * tr
            az = ph + 2.39996 * k + float(wr.uniform(-0.25, 0.25))
            hd = Vector((math.cos(az), math.sin(az), 0.0))
            C, r_l = main.at_z(z0)
            hr = Wt * float(wr.uniform(0.70, 1.0)) * (0.62 + 0.38 * math.sin(math.pi * min(1.0, 0.15 + 0.95 * tr)))   # widest mid-crown (rounded young head, not a cone)
            rise = min(hr * float(wr.uniform(0.6, 1.1)), 0.99 * H - z0)
            droop = hr * float(wr.uniform(0.30, 0.55))
            S = C + hd * (0.5 * r_l)
            P = _bez(S, S + hd * (0.25 * hr) + up * (0.70 * rise), S + hd * (0.70 * hr) + up * (1.0 * rise),
                     S + hd * hr + up * (0.75 * rise - droop))   # up-and-out, the tip nods over (first weeping shoots)
            L = _arc_len(P)
            rb = float(np.clip(0.006 + 0.010 * L, 0.010, min(0.026, 0.70 * r_l)))
            limbs.append({"P": P, "L": L, "rb": rb, "z": S.z, "t": float(np.clip(tr, 0, 1)), "owner": 0,
                          "area": 0.0, "tube": True, "lid": lid, "collar": True, "_follow": True, "_wkind": "outer", "_hd": hd})
            lid += 1
    else:
        n_lead = 4 if old else int(wr.integers(3, 5))
        z_f = max(1.6, H * float(wr.uniform(0.14, 0.20) if old else wr.uniform(0.17, 0.25)))
        zs = np.linspace(0, H, 24)

        def r_tr(z):
            return max(0.035, 1.10 * r_dbh * max(0.0, 1 - z / H) ** 0.9)
        main = Axis([(float(lean[0] * (z / H) ** 2), float(lean[1] * (z / H) ** 2), float(z)) for z in zs], [r_tr(z) for z in zs])
        fork = True
        c_f, _ = main.at_z(z_f); rbf = r_tr(z_f)
        kk = {3: 0.72, 4: 0.64, 5: 0.58}.get(n_lead, 0.58)
        ph = float(wr.uniform(0, 2 * math.pi))
        for j in range(n_lead):
            a = ph + 2 * math.pi * (j + float(wr.uniform(-0.15, 0.15))) / n_lead
            d = Vector((math.cos(a), math.sin(a), 0.0))
            top = H * (float(wr.uniform(0.90, 0.97)) if j == 0 else float(wr.uniform(0.72, 0.90) if old else wr.uniform(0.78, 0.92)))
            hl = Wt * (float(wr.uniform(0.22, 0.32)) if j == 0 else float(wr.uniform(0.32, 0.50)))
            dz = top - z_f
            side = Vector((-d.y, d.x, 0.0)); e1 = side * float(wr.normal(0, 1)) * 0.05 * dz * (2.0 if old else 1.0)
            base = Vector((c_f.x, c_f.y, z_f)) + d * (0.40 * rbf)
            pts, rad = [], []
            for i in range(22):
                u = i / 21.0
                zz = z_f + dz * (u * (1.7 - 0.7 * u))
                _s = min(1.0, max(0.0, (zz - z_f) / (2.4 * rbf))); _e = _s * (2 - _s)
                out = hl * (0.45 * u + 0.55 * u ** 1.6) * (0.08 + 0.92 * _e)   # leaves the split steeply, bends outward high up
                off = e1 * math.sin(math.pi * u) * _e
                pts.append(base + d * out + off + Vector((0, 0, zz - z_f)))
                rad.append(max(0.05 if not old else 0.07, kk * rbf * (1 - u) ** 0.55 + 0.05 * u))
            leaders.append({"axis": Axis(pts, rad), "dir": d, "ang": a, "top": float(pts[-1].z),
                            "div_deg": round(math.degrees(math.atan2(hl, dz)), 1), "_pts": pts, "_rad": rad})
        n_sec = max(8, int(round((24 if old else 20) * dens ** 0.5)))
        if limb_keep is not None:
            n_sec = max(6, min(n_sec, int(limb_keep)))
        zc = (0.45 if old else 0.50) * H

        def z_env(rho):   # rounded dome envelope of the arch peaks (crown top H, edge ~zc)
            return zc + (H - zc) * math.sqrt(max(0.0, 1.0 - (min(rho, 1.04) / 1.05) ** 2))
        specs = []
        for j, ld in enumerate(leaders):   # crown arches: every leader carries on over the top and droops outward
            specs.append(("crown", j, ld["ang"] + float(wr.uniform(-0.3, 0.3)), float(wr.uniform(0.975, 0.995)), Wt * float(wr.uniform(0.38, 0.60))))
        for j, ld in enumerate(leaders):   # cap arches (every other leader): back over the crown centre (no bare V between leaders)
            if j % 2 == 0:
                specs.append(("cap", j, ld["ang"] + math.pi + float(wr.uniform(-0.5, 0.5)), float(wr.uniform(0.93, 0.985)), Wt * float(wr.uniform(0.12, 0.30))))
        ph2 = float(wr.uniform(0, 2 * math.pi))
        for k in range(n_sec):
            az = ph2 + 2.39996 * k + float(wr.uniform(-0.18, 0.18))
            upper = (k % 3 == 0)
            j = min(range(n_lead), key=lambda q: abs(math.atan2(math.sin(leaders[q]["ang"] - az), math.cos(leaders[q]["ang"] - az))))
            specs.append(("upper" if upper else "outer", j, az, float(wr.uniform(0.66, 0.95)) if upper else float(wr.uniform(0.25, 0.80)),
                          Wt * (float(wr.uniform(0.36, 0.58)) if upper else float(wr.uniform(0.62, 0.80)))))
        for kind, j, az, u0, rt in specs:
            ld = leaders[j]
            C, r_l = _poly_at(ld["_pts"], ld["_rad"], u0)
            hd0 = Vector((math.cos(az), math.sin(az), 0.0))
            hv = hd0 * rt - Vector((C.x, C.y, 0.0))
            if kind == "cap":
                if hv.length < 0.8:
                    hv = hv.normalized() * 0.8 if hv.length > 1e-6 else hd0 * 0.8
            elif hv.length < 0.8 or hv.dot(hd0) < 0.2 * hv.length:
                hv = hd0 * max(0.8, 0.5 * rt)
            hr = hv.length; hd = hv / hr
            S = C + hd * (0.55 * r_l)
            Tx = S + hd * hr
            rho_p = math.hypot(*(S + hd * (0.55 * hr)).xy) / Wt; rho_t = math.hypot(*Tx.xy) / Wt
            if kind == "cap":
                zpk = min(0.995 * H, max(S.z + 0.25 * hs, H * float(wr.uniform(0.96, 0.99))))
                zt = zpk - float(wr.uniform(0.3, 0.7)) * hs
            elif kind == "crown":
                zpk = min(0.995 * H, max(S.z + 0.2 * hs, z_env(rho_p) * float(wr.uniform(0.97, 1.0))))
                zt = zpk - float(wr.uniform(0.6, 1.4)) * hs
            else:
                zpk = min(0.99 * H, max(S.z + 0.3 * hs, z_env(rho_p) * float(wr.uniform(0.92, 1.0))))
                if kind == "outer":
                    zt = min(zpk - 0.4 * hs, z_env(rho_t) * float(wr.uniform(0.80, 0.93)))
                else:
                    zt = zpk - float(wr.uniform(0.4, 1.2)) * hs
            zt = max(0.35 * H, zt)
            # control height c (P1.z = P2.z = c) so the arch peaks at zpk
            lo_, hi_ = min(S.z, zpk), zpk + 2.0 * (zpk - min(S.z, zt)) + 1.0
            for _ in range(30):
                c_ = 0.5 * (lo_ + hi_)
                zmax = max((1 - t_) ** 3 * S.z + 3 * (1 - t_) * t_ * c_ + t_ ** 3 * zt for t_ in np.linspace(0, 1, 25))
                lo_, hi_ = (c_, hi_) if zmax < zpk else (lo_, c_)
            c_ = 0.5 * (lo_ + hi_)
            P1 = S + hd * (0.25 * hr); P1.z = c_
            P2 = S + hd * (0.68 * hr); P2.z = c_
            P3 = Tx.copy(); P3.z = zt
            P = _bez(S, P1, P2, P3)
            L = _arc_len(P)
            rb = float(np.clip(0.022 + 0.0055 * L, 0.032, min(0.11 if old else 0.09, 0.55 * r_l)))
            lb = {"P": P, "L": L, "rb": rb, "z": S.z, "t": float(np.clip((S.z - z_f) / max(1e-3, H - z_f), 0, 1)), "owner": j + 1,
                  "area": 0.0, "tube": True, "lid": lid, "collar": True, "_follow": True, "_wkind": kind, "_hd": hd}
            if old and kind == "outer" and wr.random() < 0.15:   # broken secondary: shorter, blunt, no curtain past the break
                cut = float(wr.uniform(0.45, 0.70)); P0_ = P
                lb["P"] = (lambda s, P0_=P0_, cut=cut: P0_(s * cut)); lb["L"] = L * cut; lb["_broken"] = round(cut, 3); n_broken += 1
            limbs.append(lb); lid += 1
        if old:   # 1-3 broken limb stubs low on the leaders (irregular old-growth outline)
            for q in range(int(wr.integers(1, 4))):
                ld = leaders[int(wr.integers(0, n_lead))]
                C, r_l = _poly_at(ld["_pts"], ld["_rad"], float(wr.uniform(0.12, 0.45)))
                az = ld["ang"] + float(wr.uniform(-1.2, 1.2)); hd = Vector((math.cos(az), math.sin(az), 0.0))
                Ls = float(wr.uniform(0.5, 1.3)) * hs
                dvec = (hd + up * float(wr.uniform(0.2, 0.8))).normalized()
                S = C + hd * (0.3 * r_l)
                rbs = float(np.clip(0.45 * r_l, 0.06, 0.16))
                limbs.append({"P": (lambda s, S=S, dvec=dvec, Ls=Ls: S + dvec * (Ls * s)), "L": Ls, "rb": rbs, "z": S.z,
                              "t": float(np.clip((S.z - z_f) / max(1e-3, H - z_f), 0, 1)), "owner": 1, "area": 0.0, "tube": True,
                              "lid": lid, "stub": True, "_wkind": "stub"})
                lid += 1; n_stub += 1
    n_drop = 0
    if limb_keep is not None:
        tubes = [l for l in limbs if l["tube"] and not l.get("stub")]
        if len(tubes) > limb_keep:
            drop = {l["lid"] for l in sorted(tubes, key=lambda l: l["L"])[:len(tubes) - int(limb_keep)]}
            limbs = [l for l in limbs if l["lid"] not in drop]; n_drop = len(drop)
    n_lat = 0
    for lb in [l for l in limbs if l.get("tube") and not l.get("stub") and l.get("_wkind") in ("outer", "upper", "crown", "cap")]:
        nl = 2 if (lb.get("_wkind") == "outer" and not young) else 1
        for q in range(nl):
            s0 = float(wr.uniform(0.45, 0.85)) if not lb.get("_broken") else float(wr.uniform(0.35, 0.75))
            S = lb["P"](s0); tg = lb["P"](min(1.0, s0 + 0.03)) - lb["P"](max(0.0, s0 - 0.03))
            th = Vector((tg.x, tg.y, 0.0)); th = th.normalized() if th.length > 1e-6 else lb["_hd"]
            sgn = 1.0 if (q == 0) == bool(wr.random() < 0.5) else -1.0
            d = Matrix.Rotation(sgn * math.radians(float(wr.uniform(35, 70))), 3, "Z") @ th
            Ll = float(wr.uniform(0.12, 0.24)) * Wt
            Pl = _bez(S, S + d * (0.35 * Ll) + up * (0.15 * Ll), S + d * (0.75 * Ll) + up * (0.10 * Ll), S + d * Ll - up * (0.15 * Ll))
            r_par = lb["rb"] * (1.0 - 0.6 * s0)
            limbs.append({"P": Pl, "L": _arc_len(Pl), "rb": float(np.clip(0.45 * r_par, 0.010 if young else 0.012, 0.035)), "z": S.z,
                          "t": lb["t"], "owner": lb["owner"], "area": 0.0, "tube": False, "lid": lid, "_wlat": True,
                          "_wkind": lb.get("_wkind", "outer"), "_hd": d, "_parent": lb["lid"]})
            lid += 1; n_lat += 1
    _WILLOW[1]["skeleton"] = {"leaders": n_lead if fork else 0, "split_m": round(z_f, 2) if z_f else None,
                              "secondaries": sum(1 for l in limbs if l["tube"] and not l.get("stub")), "stubs": n_stub, "broken": n_broken, "laterals": n_lat,
                              "limbs_dropped_for_budget": n_drop, "half_width_m": round(Wt, 3), "reach": round(reach, 4)}
    sk = {"ldroop": 0.0, "H": H, "fork": fork, "z_f": z_f, "n_lead": n_lead, "main": main, "leaders": leaders, "limbs": limbs,
          "Rc": Wt, "snag": False, "_forkB": fork, "snag_len_m": 0.0, "stem_clearance_m": None, "live_top_m": round(H, 3), "snag_spikes": 0,
          "limbs_dropped": 0, "limbs_dropped_budget": n_drop, "dead_stubs": n_stub, "arch": "pendulous_strand",
          "multistem": False, "droop_z": None, "v26": bool(sp.get("v26")), "scaffold": float(sp.get("scaffold", 0.0)), "tip_hang": 0.0,
          "lean_top_m": round(float(math.hypot(lean[0], lean[1])), 3), "kinks": [], "_willow": True}
    if fork:
        sk["_oakog"] = True   # reuse the v2.8.17 curved-leader ring handling at the split (arching leaders)
    return sk


def _willow_paths(sk, limbs):
    """Strand-bearing wood: secondaries (built tube axis: ring centres at lb['_rads'] stations) + the upper leaders /
    the young stem top. -> list of (kind, pts, rads)."""
    out = []
    for lb in limbs:
        if lb.get("_wlat"):
            ss, rr = lb.get("_rads") or ([0.0, 0.5, 1.0], [lb["rb"], 0.7 * lb["rb"], 0.010])
            out.append((lb.get("_wkind", "outer"), [lb["P"](s) for s in ss], list(rr), 0.2, 1.0, lb))
            continue
        if not lb.get("tube") or lb.get("stub") or lb.get("snag"):
            continue
        ss, rr = lb.get("_rads") or (TUBE_SS, [lb["rb"], lb["rb"] * 0.7, lb["rb"] * 0.45, 0.012])
        pts = [lb["P"](s) for s in ss]
        s_lo = 0.22 if lb.get("_wkind") in ("upper", "cap", "crown") else 0.30
        if not sk.get("fork"):
            s_lo = 0.40   # young: branchlets hang from the outer half of the arching limbs (fountain head)
        out.append((lb.get("_wkind", "outer"), pts, list(rr), s_lo, 1.0, lb))
    for ld in sk.get("leaders", []):
        out.append(("leader", ld["_pts"], ld["_rad"], 0.62, 1.0, None))
    if not sk.get("fork"):
        m = sk["main"]; H = sk["H"]
        k0 = [i for i, q in enumerate(m.p) if q.z >= 0.80 * H]   # young: only the stem top carries strands (no spire of curtains)
        if len(k0) >= 2:
            out.append(("leader", m.p[k0[0]:], m.r[k0[0]:], 0.0, 0.92, None))
    return out


def _willow_plan(p, sk, limbs, mbw, rng):
    """Seeded strand chains in priority order (the budget takes a prefix): anchor on the underside of the built wood,
    length rule (outer curtain nearly to the ground, inner / top strands shorter), first-card droop, yaw, sway."""
    H = float(sk["H"]); Wt = max(0.5, float(sk["Rc"])); young = p.get("age_class") == "young"
    full = float(p["leaf_fullness"]); lsc = 0.85 + 0.30 * full
    bvh = wood_bvh(mbw)
    cands = []
    _wp = _willow_paths(sk, limbs)
    _tl = sum(sum((pts[i + 1] - pts[i]).length for i in range(len(pts) - 1)) * (s_hi - s_lo) for _, pts, _, s_lo, s_hi, _ in _wp)
    step = float(np.clip(_tl / WILLOW_MIN_CANDS, 0.006, WILLOW_STEP_M))   # small trees: closer anchors (enough chains for the budget)
    for kind, pts, rr, s_lo, s_hi, lb in _wp:
        segl = [(pts[i + 1] - pts[i]).length for i in range(len(pts) - 1)]
        tot = sum(segl)
        if tot < 0.2:
            continue
        n = max(1, int(tot * (s_hi - s_lo) / step))
        for q in range(n):
            s = s_lo + (s_hi - s_lo) * (q + 0.5) / n
            u = s * (len(pts) - 1); i = min(len(pts) - 2, int(u)); t = u - i
            A = pts[i].lerp(pts[i + 1], t); r = rr[i] + (rr[i + 1] - rr[i]) * t
            tan = (pts[i + 1] - pts[i]); tan = tan.normalized() if tan.length > 1e-9 else Vector((1, 0, 0))
            cands.append((kind, A, r, tan, lb))
    order = rng.permutation(len(cands))
    plans = []
    for oi in order:
        kind, A, r, tan, lb = cands[int(oi)]
        rad = math.hypot(A.x, A.y) / Wt
        hd = Vector((A.x, A.y, 0.0)); hd = hd.normalized() if hd.length > 1e-6 else Vector((1, 0, 0))
        th = Vector((tan.x, tan.y, 0.0))
        if th.length > 0.2 and th.normalized().dot(hd) > -0.3:
            hd = (hd + th.normalized()).normalized()
        # underside anchor, inside the bark (d < 0.3 r from the surface): attach check reads 0
        a = A - Vector((0, 0, 0.65 * r))
        h_ = bvh.find_nearest(a)
        if h_[0] is not None and h_[3] > max(0.04, 0.9 * r):
            a = h_[0] - Vector((0, 0, 0.01))
        f_out = float(np.clip((rad - 0.40) / 0.40, 0.0, 1.0)); f_out = f_out * f_out * (3 - 2 * f_out)
        if young:   # emerging pendulous branchlets: one card each (never cropped), hang nearly straight down from the nodding limb ends
            _ymin = 0.8 * 0.5 * (WILLOW_CARD_M[0] + WILLOW_CARD_M[1]) * WILLOW_YOUNG_CARD
            Lm = a.z - 0.30
            if Lm < _ymin:
                continue
            L = min(Lm, max(_ymin, float(rng.uniform(0.95, 1.5)) * lsc))
            th0 = float(rng.uniform(62, 86))
        else:
            zb = float(rng.uniform(*WILLOW_GAP_M)) * math.sqrt(H / 12.0)
            Lm = max(0.4, a.z - zb)
            if kind == "leader":
                L = Lm * float(rng.uniform(0.18, 0.40))
            else:
                L = Lm * (f_out * float(rng.uniform(0.82, 1.0)) + (1 - f_out) * float(rng.uniform(0.22, 0.55)))
            L = max(0.6, min(Lm, L * (0.94 + 0.06 * lsc)))
            th0 = float(rng.uniform(68, 86) if f_out > 0.5 else rng.uniform(32, 62))
            if (a.z > 0.72 * H and rad < 0.75) or kind == "cap":   # dome top: the first branchlet lies out over the crown (top cover), the rest hang
                th0 = float(rng.uniform(10, 34))
        psi = math.radians(float(rng.uniform(-WILLOW_YAW_DEG, WILLOW_YAW_DEG)))
        plans.append({"A": a, "hd": hd, "L": float(L), "th0": th0, "psi": psi, "sway": float(rng.normal(0, 0.06)),
                      "flip": bool(rng.random() < 0.5), "tiles": [int(x) for x in rng.integers(0, 64, 8)], "kind": kind,
                      "out": f_out, "rad": rad, "lsc": lsc, "young": young,
                      "top": bool(not young and ((a.z > 0.72 * H and rad < 0.75) or kind == "cap"))})
    return plans


def _willow_stem_v(p, atlas):
    """(tile u, tile v, honor) for the stem. Blender UV, v up.
    A custom willow_strand file, or a single top-pivoted card kept as one tile, uses leaf_pivot. The built-in
    procedural atlas and a bottom-stem composite keep the atlas pivot, so those card UVs do not move."""
    lp = p.get("leaf_pivot")
    src = (_WILLOW[1].get("leaf_source") or {}).get("kind")
    if lp and src == "file":
        try:
            return float(lp[0]), float(lp[1]), True
        except (TypeError, ValueError, IndexError):
            pass
    pv = atlas["pivot"]
    return float(pv[0]), float(pv[1]), False


def _willow_card_v(v0, span, piv_v, honor):
    """(v at the top of the hanging card, v at the bottom). span = min(1, Lk/Lc): 1 maps the whole run,
    less keeps the stem and clips the free tip (a card the ground shortens).
    honor and piv_v > 0.5: the stem is at the top of the texture, so TL/TR take that v and BL/BR run down
    toward v = 0. Otherwise the built-in mapping (TL/TR at v0, BL/BR at span). An explicit bottom pivot
    supplies v0 = max(0.002, piv_v); the procedural atlas passes v0 through unchanged."""
    span = min(1.0, max(0.0, float(span)))
    if honor and piv_v is not None and float(piv_v) > 0.5:
        vt = min(0.998, float(piv_v))
        return vt, max(0.0, vt * (1.0 - span))
    if honor and piv_v is not None:
        return max(0.002, float(piv_v)), span
    return float(v0), span


def _willow_chain(mb, pl, lod, n_tiles, tile_aspect, mat, uvfn, card_m, wscale=1.0, v0=0.004, ref_m=None, yaw_k=1.0, kk=1, n_cols=None, piv_v=None, honor=False, piv_u=None):
    """Build one hanging chain of strand cards. Returns (n_cards, tris, vids, first_face, P0).
    v2.9.2: kk > 1 = each card spans kk adjacent tiles of one atlas row (kk strands side by side, kk x as wide, same leaf
    size); the anchor sits on one strand's stem (middle strand, or a seeded one of two), so the attach point stays opaque.
    v2.9.6: an explicit top leaf_pivot (stem in the top half of the tile) maps the top of the card to that v and the
    bottom of the card downward, so a hanging photo points down. Bottom pivots and the built-in atlas keep the old span."""
    L = pl["L"]
    Lnom = 0.5 * (card_m[0] + card_m[1])
    nc = max(1, int(round(L / Lnom)))
    Lc = L / nc
    if L < 0.8 * Lnom:   # short branchlet: crop the tile (stem end + first leaves) instead of shrinking it -> same leaf size
        nc, Lc = 1, Lnom
    w = Lc / tile_aspect * wscale * (0.92 + 0.16 * pl["lsc"] - 0.08)
    hd = pl["hd"]
    across = Vector((-hd.y, hd.x, 0.0))
    across = Matrix.Rotation(pl["psi"] * yaw_k, 3, "Z") @ across
    T = pl["A"].copy(); vids = []; first = None; th0 = math.radians(pl["th0"])
    if ref_m:   # LOD1: longer panels keep the LOD0 chain's outward offset after its first card (same silhouette)
        _r0 = L / max(1, int(round(L / (0.5 * (ref_m[0] + ref_m[1])))))
        th0 = math.acos(min(1.0, max(0.0, _r0 / Lc * math.cos(th0))))
    zfloor = 0.12
    prev_tile = -1
    C_ = max(1, int(n_cols or n_tiles)); R_ = max(1, n_tiles // C_)
    kk = max(1, min(int(kk), C_))
    j_ = (kk - 1) // 2 if kk % 2 else int(pl["tiles"][7] % 2)
    xl, xr = -(j_ + 0.5) * w, (kk - j_ - 0.5) * w
    for k in range(nc):
        th = math.pi / 2 - (math.pi / 2 - th0) * (0.38 ** k)
        d = (Vector((0, 0, -1)) * math.sin(th) + hd * math.cos(th) + across * (pl["sway"] * (k + 1))).normalized()
        Lk = Lc
        B = T + d * Lk
        if k == nc - 1 and L < 0.8 * Lnom:
            Lk = L; B = T + d * Lk
        if B.z < zfloor:
            if d.z < -1e-3:
                Lk = max(0.15, (T.z - zfloor) / -d.z); B = T + d * Lk
        if kk == 1:
            tile = pl["tiles"][k % len(pl["tiles"])] % n_tiles
            if tile == prev_tile:
                tile = (tile + 1) % n_tiles
        else:   # v2.9.2: kk-tile window inside one atlas row
            nwin = C_ - kk + 1
            col = pl["tiles"][k % len(pl["tiles"])] % nwin; row = (pl["tiles"][(k + 3) % len(pl["tiles"])] // 8) % R_
            tile = row * C_ + col
            if tile == prev_tile:
                col = (col + 1) % nwin; tile = row * C_ + col
            if tile + kk - 1 >= n_tiles:
                tile = col
        prev_tile = tile
        nrm = across.cross(d)
        if nrm.dot(hd) < 0:
            nrm = -nrm
        nrm = (nrm.normalized() + Vector((0, 0, 0.25))).normalized()
        TL, TR, BR, BL = T + across * xl, T + across * xr, B + across * xr, B + across * xl
        u0, u1 = (float(kk), 0.0) if pl["flip"] else (0.0, float(kk))
        if honor and piv_u is not None and kk == 1:
            # The chain anchors on the middle of the top edge. Put the stem's u there (a narrow twig is not at u=0.5).
            _du = float(piv_u) - 0.5
            u0, u1 = (u0 + _du, u1 + _du)
        _span = min(1.0, Lk / Lc) if Lc > 1e-9 else 1.0
        vt, vb = _willow_card_v(v0, _span, piv_v, honor)
        uvs = [uvfn((u0, vt), tile), uvfn((u1, vt), tile), uvfn((u1, vb), tile), uvfn((u0, vb), tile)]
        vv = [mb.add_v(TL), mb.add_v(TR), mb.add_v(BR), mb.add_v(BL)]
        vids += vv
        f0 = len(mb.f)
        mb.face([vv[0], vv[1], vv[2]], [uvs[0], uvs[1], uvs[2]], mat, True, tuple(nrm))
        mb.face([vv[0], vv[2], vv[3]], [uvs[0], uvs[2], uvs[3]], mat, True, tuple(nrm))
        if first is None:
            first = f0
        if B.z <= zfloor + 1e-3 or Lk < Lc * 0.999 or k == nc - 1:
            nc = k + 1
            break
        T = B - d * (0.06 * Lk)
    return nc, 2 * nc, vids, first, tuple(pl["A"])


def _willow_cost(pl, card_m):
    return 2 * max(1, int(round(pl["L"] / (0.5 * (card_m[0] + card_m[1])))))


WILLOW_YOUNG_LEAF_TRIS = int(os.environ.get("WILLOW_YOUNG_LEAF_TRIS", "760"))   # young: a few emerging branchlets, not a full curtain


def place_willow_strands(mb, plans, budget_tris, lod, anchors, vids_key, sk, n_tiles, tile_aspect, mat, uvfn, card_m, wscale=1.0,
                         v0=0.004, ref_m=None, yaw_k=1.0, area_cap=None, cov=1.0, n_cols=None, piv_v=None, honor=False, piv_u=None):
    """Take plans in priority order while the tri budget lasts (and, for LOD1, until the alpha-weighted card area matches
    LOD0's: area_cap = sum(LOD0 card area) x LOD0 tile coverage). Returns stats + pivot samples."""
    used = 0; ncards = 0; nch = 0; samples = []; outer = 0; area = 0.0; ext = {}; kh = {}
    for _pi, pl in enumerate(plans):
        if area_cap is not None and area * cov >= area_cap:
            break
        c = _willow_cost(pl, card_m)
        if used + c > budget_tris:
            if used + 2 <= budget_tris and c > 2:
                continue
            break
        f_s = len(mb.f)
        _kk = willow_strands_per_card(pl, n_cols or n_tiles, lod)
        n, t, vids, f0, P0 = _willow_chain(mb, pl, lod, n_tiles, tile_aspect, mat, uvfn, card_m, wscale, v0, ref_m, yaw_k, _kk, n_cols, piv_v=piv_v, honor=honor, piv_u=piv_u)
        kh[_kk] = kh.get(_kk, 0) + n
        area += _faces_area(mb, f_s)
        used += t; ncards += n; nch += 1; outer += 1 if pl["out"] > 0.5 else 0
        anchors.append(P0); sk.setdefault(vids_key, []).append(vids)
        samples.append({"P0": P0, "face": f0})
        if lod == 0 and vids:   # v2.9.1: chains that reach furthest in 8 directions (LOD1 takes these first -> same crown width)
            for _k8 in range(8):
                _ca, _sa = math.cos(_k8 * math.pi / 4), math.sin(_k8 * math.pi / 4)
                _m = max(mb.v[i][0] * _ca + mb.v[i][1] * _sa for i in vids)
                if _k8 not in ext or _m > ext[_k8][0]:
                    ext[_k8] = (_m, _pi)
    st = {"chains": nch, "cards": ncards, "tris": used, "outer_chains": outer, "card_area_m2": round(area, 2),
          "strands_per_card": {str(k_): v_ for k_, v_ in sorted(kh.items())},
          "strands": int(sum(k_ * v_ for k_, v_ in kh.items()))}
    if lod == 0:
        st["_ext_plans"] = sorted({v[1] for v in ext.values()})
    return st, samples


def _willow_pull_to_radius(x, y, limit, pin_x, pin_y):
    """Pull (x, y) onto the disk of radius `limit` about the trunk axis. A vertex that holds one
    axis extreme keeps that coordinate (it already lies inside the disk after the stretch) and
    sheds the extra radius on the other axis, so the crown-width match is not undone."""
    r = math.hypot(x, y)
    if r <= limit or limit <= 0.0:
        return x, y
    if pin_x and pin_y:
        # Corner of the crown box. Keep the longer extreme and fit the other onto the disk.
        if abs(x) >= abs(y) and abs(x) <= limit:
            pin_y = False
        elif abs(y) <= limit:
            pin_x = False
    if pin_x and abs(x) <= limit:
        room = math.sqrt(max(0.0, limit * limit - x * x))
        return x, math.copysign(min(abs(y), room), y)
    if pin_y and abs(y) <= limit:
        room = math.sqrt(max(0.0, limit * limit - y * y))
        return math.copysign(min(abs(x), room), x), y
    s = limit / r
    return x * s, y * s


def _willow_radial_clamp(mb, limit, only, floor):
    """v2.9.5: vertices outside the LOD0 trunk-axis radius move in on XY only (heights stay).
    An axis extreme is snapped back to the LOD0 extreme when it sticks out past it, and is never
    pulled further inside that extreme (`floor` = xlo, xhi, ylo, yhi). Returns how many moved.
    Triangle count is unchanged."""
    if limit <= 1e-6 or not mb.v or not only:
        return 0
    xs = [v[0] for v in mb.v]; ys = [v[1] for v in mb.v]
    xlo, xhi = min(xs), max(xs); ylo, yhi = min(ys), max(ys)
    fx0, fx1, fy0, fy1 = floor
    n = 0
    for i in only:
        x, y, z = mb.v[i]
        ox, oy = x, y
        hi_x, lo_x = x >= xhi - 1e-3, x <= xlo + 1e-3
        hi_y, lo_y = y >= yhi - 1e-3, y <= ylo + 1e-3
        if hi_x and x > fx1:
            x = fx1
        elif lo_x and x < fx0:
            x = fx0
        if hi_y and y > fy1:
            y = fy1
        elif lo_y and y < fy0:
            y = fy0
        if math.hypot(x, y) > limit + 1e-4:
            x, y = _willow_pull_to_radius(x, y, limit, hi_x or lo_x, hi_y or lo_y)
        # The pull may slide an extreme inside the LOD0 box. Put that coordinate back on the box
        # and shed the radius on the other axis instead.
        if hi_x:
            x = max(x, fx1)
        elif lo_x:
            x = min(x, fx0)
        if hi_y:
            y = max(y, fy1)
        elif lo_y:
            y = min(y, fy0)
        if (hi_x or lo_x) and math.hypot(x, y) > limit + 1e-4 and abs(x) <= limit:
            room = math.sqrt(max(0.0, limit * limit - x * x))
            y = math.copysign(min(abs(y), room), y)
        if (hi_y or lo_y) and math.hypot(x, y) > limit + 1e-4 and abs(y) <= limit:
            room = math.sqrt(max(0.0, limit * limit - y * y))
            x = math.copysign(min(abs(x), room), x)
            if hi_x:
                x = max(x, fx1)
            elif lo_x:
                x = min(x, fx0)
        if abs(x - ox) > 1e-12 or abs(y - oy) > 1e-12:
            mb.v[i] = (x, y, z)
            n += 1
    return n


def willow_l1_extent_fit(mb0, mb1, chains, anchors, smax=2.5):
    """v2.9.1 (0.1.85, Tester: LOD1 crown 6-15% narrower than LOD0): for each of +X, -X, +Y, -Y where the LOD1 crown
    falls short of LOD0, take the LOD1 curtain panel reaching furthest that way and stretch it along that axis about its
    own anchor (the anchor and the panel's attachment stay put; a 1-D scale keeps the quad planar and leaves the other
    axis untouched). v2.9.5: the inverse. A wide LOD1 clump card can match those four extremes and still stick out on
    a diagonal, so the trunk-axis radius exceeds LOD0 (willow_v290). Vertices outside that radius are pulled in
    toward the trunk axis; heights stay, and an axis extreme keeps its coordinate. Returns what was stretched."""
    V0 = np.array(mb0.v, dtype=float); out = []
    for ax in (0, 1):
        for sg in (1.0, -1.0):
            want = float((sg * V0[:, ax]).max()); have = float(max(sg * v[ax] for v in mb1.v))
            rec = {"axis": "xy"[ax], "sign": int(sg), "lod0_m": round(want, 3), "lod1_m": round(have, 3), "scale": 1.0}
            if have < want - 1e-3:
                best = None
                for ci, vids in enumerate(chains):
                    if not vids or ci >= len(anchors):
                        continue
                    m = max(sg * mb1.v[i][ax] for i in vids)
                    if best is None or m > best[0]:
                        best = (m, ci)
                if best is not None:
                    m, ci = best; a = float(anchors[ci][ax]); reach = m - sg * a
                    if reach > 0.05:
                        sc = min(smax, (want - sg * a) / reach)
                        for i in set(chains[ci]):
                            v = list(mb1.v[i]); v[ax] = a + sc * (v[ax] - a); mb1.v[i] = tuple(v)
                        rec.update(scale=round(sc, 4), chain=ci, lod1_after_m=round(float(max(sg * v[ax] for v in mb1.v)), 3))
            elif have > want + 1e-3:
                # v2.9.5 inverse: every chain past LOD0 on this axis shrinks about its own anchor (the stretch above
                # only grows a short side). The extreme lands on LOD0; the anchor and the other axis stay put.
                shrunk = False
                for ci, vids in enumerate(chains):
                    if not vids or ci >= len(anchors):
                        continue
                    m = max(sg * mb1.v[i][ax] for i in vids)
                    if m <= want + 1e-3:
                        continue
                    a = float(anchors[ci][ax]); reach = m - sg * a
                    if reach > 0.05:
                        sc = (want - sg * a) / reach
                        if 0.02 < sc < 1.0:
                            for i in set(vids):
                                v = list(mb1.v[i]); v[ax] = a + sc * (v[ax] - a); mb1.v[i] = tuple(v)
                            shrunk = True
                if shrunk:
                    rec.update(scale=round(float(max(sg * v[ax] for v in mb1.v) / max(have, 1e-9)), 4),
                               lod1_after_m=round(float(max(sg * v[ax] for v in mb1.v)), 3))
            out.append(rec)
    # v2.9.5: diagonal overshoot. Foliage first; wood only if a limb vertex is still outside LOD0.
    r0 = float(np.max(np.hypot(V0[:, 0], V0[:, 1]))) if len(V0) else 0.0
    floor = (float(V0[:, 0].min()), float(V0[:, 0].max()), float(V0[:, 1].min()), float(V0[:, 1].max())) if len(V0) else (0.0, 0.0, 0.0, 0.0)
    r_before = float(max((math.hypot(v[0], v[1]) for v in mb1.v), default=0.0))
    leaf = {i for f, m in zip(mb1.f, mb1.mat) if m == 1 for i in f}
    n = _willow_radial_clamp(mb1, r0, leaf, floor)
    r_mid = float(max((math.hypot(v[0], v[1]) for v in mb1.v), default=0.0))
    if r_mid > r0 + 1e-3:
        n += _willow_radial_clamp(mb1, r0, [i for i in range(len(mb1.v)) if i not in leaf], floor)
    r_after = float(max((math.hypot(v[0], v[1]) for v in mb1.v), default=0.0))
    out.append({"axis": "r", "sign": 0, "lod0_m": round(r0, 3), "lod1_m": round(r_before, 3),
                "scale": round(r0 / r_before, 4) if r_before > 1e-6 else 1.0,
                "lod1_after_m": round(r_after, 3), "vertices": n})
    return out


def _faces_area(mb, f0, mat=None):
    a = 0.0
    for fi in range(f0, len(mb.f)):
        if mat is not None and mb.mat[fi] != mat:
            continue
        P = [Vector(mb.v[i]) for i in mb.f[fi]]
        for t in range(len(P) - 2):
            a += 0.5 * (P[t + 1] - P[0]).cross(P[t + 2] - P[0]).length
    return a


def _tube_ok(mb, f0):
    """True if every bark face from f0 on faces away from its axis segment (same rule as bark_normals_check)."""
    for f, ax in zip(mb.f[f0:], mb.fax[f0:]):
        if ax is None:
            continue
        P = [Vector(mb.v[i]) for i in f]
        nrm = Vector((0, 0, 0))
        for i in range(len(P)):
            a_, b_ = P[i], P[(i + 1) % len(P)]
            nrm += Vector(((a_.y - b_.y) * (a_.z + b_.z), (a_.z - b_.z) * (a_.x + b_.x), (a_.x - b_.x) * (a_.y + b_.y)))
        if nrm.length < 1e-12:
            continue
        cen = sum(P, Vector()) / len(P); p0, p1, _k = ax; d = p1 - p0
        t = 0.0 if d.length < 1e-9 else max(0.0, min(1.0, (cen - p0).dot(d) / d.length_squared))
        if nrm.dot(cen - (p0 + d * t)) <= 0:
            return False
    return True


def _tube_safe(mb, pts, rads, n):
    """_tube with a fallback: a ring segment that twisted inward at a sharp bend (thin 3-sided LOD1 tubes) is rebuilt
    without the parallel-transport frame, then with 4 sides."""
    for ptf, sides in ((True, n), (False, n), (True, max(4, n)), (False, max(4, n))):
        v0, f0 = len(mb.v), len(mb.f)
        _tube(mb, pts, rads, sides, ptf=ptf)
        if _tube_ok(mb, f0):
            return sides
        del mb.v[v0:]
        for at in ("f", "uv", "mat", "smooth", "ln", "fax"):
            del getattr(mb, at)[f0:]
        mb._vax = None
    _tube(mb, pts, rads, max(4, n), ptf=True)
    return max(4, n)


WOOD_FOLD_FIX = os.environ.get("WOOD_FOLD_FIX", "1") != "0"   # v2.9.3


def _turn_deg(pts, k):
    """Turn angle (deg) of the polyline at station k (0 at the ends)."""
    if k <= 0 or k >= len(pts) - 1:
        return 0.0
    a = pts[k] - pts[k - 1]; b = pts[k + 1] - pts[k]
    if a.length < 1e-9 or b.length < 1e-9:
        return 0.0
    return math.degrees(math.acos(max(-1.0, min(1.0, a.normalized().dot(b.normalized())))))


def _follow_tube(mb, lb, ss, pts, rads, ring0=None):
    """v2.9.3 (Tester, 0.1.86 old growth seed 3: 1 of 1294 LOD0 limb faces inward). A curve-following limb (_follow:
    willow arches, oak shell arcs) sampled at fixed s stations can turn ~90 deg at one station when its arch apex is
    tight (an upper willow secondary rising ~3 m and dropping back within ~0.8 m). The rotation-minimising rings on
    either side of that station then tilt so far apart that the ring-to-ring quad on the inside of the bend is twisted
    across the axis (centroid on the axis, normal inward). Build the tube; if any of its faces points at its own axis
    (same rule as bark_normals_check), remove it and rebuild with extra stations sampled on the limb's own curve around
    every station that turns more than 40 / 25 / 15 deg (first ring / weld untouched, radii interpolated); a tube that
    already passes is built exactly as before. Returns the (stations, points, radii) actually built."""
    sts = [(list(ss), list(pts), list(rads))]
    for thr in (40.0, 25.0, 15.0):
        s_, p_, r_ = sts[-1]
        add = set()
        for k in range(1, len(p_) - 1):
            if _turn_deg(p_, k) > thr:
                add.update((k - 1, k))
        if not add:
            continue
        ns, npt, nr = [s_[0]], [p_[0]], [r_[0]]
        for k in range(len(p_) - 1):
            if k in add:
                sm = 0.5 * (s_[k] + s_[k + 1])
                ns.append(sm); npt.append(lb["P"](sm)); nr.append(0.5 * (r_[k] + r_[k + 1]))
            ns.append(s_[k + 1]); npt.append(p_[k + 1]); nr.append(r_[k + 1])
        sts.append((ns, npt, nr))
    for i, (s_, p_, r_) in enumerate(sts):
        v0, f0 = len(mb.v), len(mb.f)
        _tube(mb, p_, r_, 4, ptf=True, ring0=ring0)
        if _tube_ok(mb, f0) or i == len(sts) - 1:
            if i:   # reported in manifest willow.lod0.wood_fold_refined
                mb.__dict__.setdefault("_fold", []).append({"lid": lb.get("lid"), "stations": len(s_), "pass": bool(_tube_ok(mb, f0))})
            return s_, p_, r_
        del mb.v[v0:]
        for at in ("f", "uv", "mat", "smooth", "ln", "fax"):
            del getattr(mb, at)[f0:]
        mb._vax = None
    return sts[-1]


def willow_lateral_tubes(mb, limbs, lod):
    """Short lateral branchlets off the secondaries (they fill the wedge gaps between limbs; strands hang from them):
    LOD0 3-sided 2-segment tubes, LOD1 3-sided 1-segment."""
    n = 0
    for lb in limbs:
        if not lb.get("_wlat"):
            continue
        ss = [0.0, 0.5, 1.0] if lod == 0 else [0.0, 1.0]
        pts = [lb["P"](s_) for s_ in ss]
        rr = [lb["rb"], 0.7 * lb["rb"], 0.010] if lod == 0 else [lb["rb"], 0.010]
        _tube_safe(mb, pts, rr, 3)
        if lod == 0:
            lb["_rads"] = (list(ss), list(rr))
        n += 1
    return n


def willow_limb_tubes_lod1(mb, limbs):
    """LOD1 wood under the curtains: every secondary as a 3-sided 4-segment tube along its curve + the laterals
    (strands never float at LOD1)."""
    n = 0
    for lb in limbs:
        if not lb.get("tube") or lb.get("snag") or lb.get("stub"):
            continue
        ss = [0.0, 0.22, 0.48, 0.74, 1.0]
        pts = [lb["P"](s) for s in ss]
        rads = [float(np.interp(s, TUBE_SS, [lb["rb"] * 1.05, lb["rb"] * 0.7, lb["rb"] * 0.45, max(0.015, lb["rb"] * 0.3)])) for s in ss]
        _tube_safe(mb, pts, rads, 3)
        n += 1
    return n + willow_lateral_tubes(mb, limbs, 1)


def _willow_hang_uv(mb, mat, local):
    """Mean tile-local v on the high-Z end and the low-Z end of each strand triangle, read off the mesh UVs.
    A bottom-stem card has the smaller v up high. A top-stem card has the larger v up high, so the leaf tip hangs down."""
    hi, lo = [], []
    for f, uv, m in zip(mb.f, mb.uv, mb.mat):
        if m != mat or len(f) < 3 or len(uv) < len(f):
            continue
        zs = [mb.v[i][2] for i in f]
        vs = []
        for k in range(len(f)):
            v = float(uv[k][1])
            if local and _ATLAS[0]:
                _R = int(_ATLAS[0]["grid"][1])
                _tv = v * _R
                # v = 1 is the top edge of the top tile. % 1 would report it as the stem end.
                v = 1.0 if _tv >= _R - 1e-4 else (_tv % 1.0)
            vs.append(v)
        ih = max(range(len(f)), key=lambda k: zs[k])
        il = min(range(len(f)), key=lambda k: zs[k])
        if zs[ih] - zs[il] < 1e-3:
            continue
        hi.append(vs[ih]); lo.append(vs[il])
    if not hi:
        return None
    return {"z_high_v": round(float(np.mean(hi)), 4), "z_low_v": round(float(np.mean(lo)), 4), "tris": len(hi)}


def willow_curtain_clump(leaf, p, rng):
    """v2.9.0 LOD1 'clump' texture without a Cycles bake: 4 x 1 tall tiles (1:4), each composited on the CPU from three
    strand tiles of the LOD0 atlas (stems at the bottom, seeded heights 0.72-1.0) -> wider curtain panels for LOD1.
    v2.9.6: a 1 x 1 hanging card is copied whole, so the curtain's v matches the leaf pivot (a 4-wide cell would keep
    only the left strip of a square photo)."""
    alb = leaf["alb"]; Hh, Wd = alb.shape[:2]
    C, R = _ATLAS[0]["grid"]; tw, th = Wd // C, Hh // R
    tiles = [alb[(k // C) * th:(k // C + 1) * th, (k % C) * tw:(k % C + 1) * tw] for k in range(_ATLAS[0]["tiles"])]
    if int(C) == 1 and int(R) == 1 and tiles:
        src = np.array(tiles[0], np.float64)
        if src.shape[0] != Hh or src.shape[1] != Wd:
            yi = np.clip((np.arange(Hh) * max(1, src.shape[0]) / Hh).astype(int), 0, max(0, src.shape[0] - 1))
            xi = np.clip((np.arange(Wd) * max(1, src.shape[1]) / Wd).astype(int), 0, max(0, src.shape[1] - 1))
            src = src[yi][:, xi]
        src = np.array(src, np.float64)
        if src.shape[2] < 4:
            src = np.dstack([src[..., :3], np.ones(src.shape[:2])])
        src[:2, :, 3] = 0; src[-2:, :, 3] = 0; src[:, :2, 3] = 0; src[:, -2:, 3] = 0
        alpha = (src[..., 3] > 0.5).astype(np.float32)
        known = alpha > 0
        mean = src[..., :3][known].mean(0) if known.any() else np.array([0.3, 0.45, 0.15])
        rgb = np.maximum(_dilate_rgb(src[..., :3], known, 32, mean), 0.04)
        hh_ = blur(alpha, 2)
        t = {"alb": np.dstack([rgb, alpha]), "nrm": np.dstack([np.full_like(hh_, 0.5), np.full_like(hh_, 0.5), np.ones_like(hh_), np.ones_like(hh_)]),
             "mga": np.dstack([np.zeros_like(hh_), gloss_from_rough(np.full_like(hh_, p["_sp"]["leaf_rough"])), np.clip(0.75 + 0.25 * hh_, 0, 1)]),
             "alpha": alpha}
        cov = [round(float((alpha > 0.5).mean()), 4)]
        return t, {"grid": [1, 1], "tile_aspect": round(Hh / max(1, Wd), 3), "coverage": cov}
    nC = 4; cw = Wd // nC
    out = np.zeros((Hh, Wd, 4), np.float64)
    for c in range(nC):
        canvas = np.zeros((Hh, cw, 4))
        for q in range(3):
            t = tiles[int(rng.integers(0, len(tiles)))].astype(np.float64)
            sc = float(rng.uniform(0.72, 1.0)) if q else 1.0
            hh = max(8, int(round(th * sc)))
            yi = np.clip((np.arange(hh) / max(1, hh - 1) * (th - 1)).astype(int), 0, th - 1)
            ts = t[yi]
            x0 = int(round((cw - tw) * (0.5 + (q - 1) * 0.5) if tw < cw else 0))
            x0 = int(np.clip(x0 + int(rng.integers(-tw // 8, tw // 8 + 1)), 0, max(0, cw - tw)))
            y0 = Hh - hh
            reg = canvas[y0:y0 + hh, x0:x0 + min(tw, cw)]
            src = ts[:, :min(tw, cw)]
            a = src[..., 3:4]
            reg[..., :3] = reg[..., :3] * (1 - a) + src[..., :3] * a
            reg[..., 3:4] = np.maximum(reg[..., 3:4], a)
        canvas[:, :2, 3] = 0; canvas[:, -2:, 3] = 0; canvas[:2, :, 3] = 0
        out[:, c * cw:(c + 1) * cw] = canvas
    alpha = (out[..., 3] > 0.5).astype(np.float32)
    known = alpha > 0
    mean = out[..., :3][known].mean(0) if known.any() else np.array([0.3, 0.45, 0.15])
    rgb = np.maximum(_dilate_rgb(out[..., :3], known, 32, mean), 0.04)
    hh_ = blur(alpha, 2)
    t = {"alb": np.dstack([rgb, alpha]), "nrm": np.dstack([np.full_like(hh_, 0.5), np.full_like(hh_, 0.5), np.ones_like(hh_), np.ones_like(hh_)]),
         "mga": np.dstack([np.zeros_like(hh_), gloss_from_rough(np.full_like(hh_, p["_sp"]["leaf_rough"])), np.clip(0.75 + 0.25 * hh_, 0, 1)]),
         "alpha": alpha}
    cov = [round(float((alpha[:, c * cw:(c + 1) * cw] > 0.5).mean()), 4) for c in range(nC)]
    return t, {"grid": [nC, 1], "tile_aspect": round(Hh / cw, 3), "coverage": cov}


def willow_overdraw(mb, mat, cov, res=160):
    """v2.9.0 overdraw estimate: leaf/strand faces rasterised (orthographic) from 4 side yaws + top. Per view: card
    layers over the covered pixels (mean / p95 / max) and the alpha-weighted mean (layers x mean tile coverage)."""
    tris = []
    for f, m in zip(mb.f, mb.mat):
        if m != mat:
            continue
        P = [mb.v[i] for i in f]
        for t in range(len(P) - 2):
            tris.append((P[0], P[t + 1], P[t + 2]))
    if not tris:
        return {"faces": 0}
    T = np.array(tris, np.float64)
    out = {}
    views = [("side_%d" % az, math.radians(az)) for az in (0, 45, 90, 135)] + [("top", None)]
    for nm, a in views:
        if a is None:
            X = T[..., 0]; Y = T[..., 1]
        else:
            X = T[..., 0] * math.cos(a) + T[..., 1] * math.sin(a); Y = T[..., 2]
        x0, x1, y0, y1 = X.min(), X.max(), Y.min(), Y.max()
        px = max(x1 - x0, y1 - y0) / res
        W_ = int((x1 - x0) / px) + 2; H_ = int((y1 - y0) / px) + 2
        cnt = np.zeros((H_, W_), np.int32)
        gx = (X - x0) / px; gy = (Y - y0) / px
        for k in range(len(T)):
            xa, ya = gx[k], gy[k]
            i0, i1 = int(max(0, math.floor(xa.min()))), int(min(W_ - 1, math.ceil(xa.max())))
            j0, j1 = int(max(0, math.floor(ya.min()))), int(min(H_ - 1, math.ceil(ya.max())))
            if i1 < i0 or j1 < j0:
                continue
            xs = np.arange(i0, i1 + 1) + 0.5; ys = np.arange(j0, j1 + 1) + 0.5
            Xg, Yg = np.meshgrid(xs, ys)
            (ax, bx, cx), (ay, by, cy) = xa, ya
            d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
            if abs(d) < 1e-12:
                continue
            l1 = ((by - cy) * (Xg - cx) + (cx - bx) * (Yg - cy)) / d
            l2 = ((cy - ay) * (Xg - cx) + (ax - cx) * (Yg - cy)) / d
            ins = (l1 >= 0) & (l2 >= 0) & (l1 + l2 <= 1)
            cnt[j0:j1 + 1, i0:i1 + 1] += ins
        c = cnt[cnt > 0]
        out[nm] = {"covered_m2": round(float(c.size * px * px), 2), "mean_layers": round(float(c.mean()), 2) if c.size else 0.0,
                   "p95_layers": int(np.percentile(c, 95)) if c.size else 0, "max_layers": int(c.max()) if c.size else 0,
                   "alpha_weighted_mean": round(float(c.mean() * cov), 2) if c.size else 0.0,
                   "est_opaque_frac": round(float((1 - (1 - cov) ** c).mean()), 3) if c.size else 0.0}
    sides = [out[k] for k in out if k.startswith("side_")]
    out["summary"] = {"faces": len(tris), "tile_alpha_coverage": round(float(cov), 4),
                      "side_mean_layers": round(float(np.mean([s["mean_layers"] for s in sides])), 2),
                      "side_alpha_weighted": round(float(np.mean([s["alpha_weighted_mean"] for s in sides])), 2),
                      "side_p95_layers": int(max(s["p95_layers"] for s in sides)), "top_mean_layers": out["top"]["mean_layers"],
                      "side_est_opaque_frac": round(float(np.mean([s["est_opaque_frac"] for s in sides])), 3)}
    return out


WILLOW_WOOD_CAP = float(os.environ.get("WILLOW_WOOD_CAP", "0.45"))   # max LOD0 wood share; over it the shortest secondaries go
WILLOW_L1_WSCALE = float(os.environ.get("WILLOW_L1_WSCALE", "1.0"))   # LOD1 panel width x
WILLOW_L1_AREA = float(os.environ.get("WILLOW_L1_AREA", "1.0"))   # LOD1 alpha-weighted card area / LOD0 (coverage match)
WILLOW_L1_EXT = os.environ.get("WILLOW_L1_EXT", "1") != "0"   # v2.9.1: LOD1 crown width = LOD0 (outermost chains first + panel extent fit)


def willow_tri_alpha(mb, mat, alpha, n=10):
    """v2.9.2: per leaf triangle, the opaque share (alpha > 0.5) of the texels inside its UV triangle (barycentric grid).
    see_through = triangles under 10 % opaque (cards that cost fill but show almost nothing)."""
    a = np.asarray(alpha) > 0.5; h, w = a.shape
    B = np.array([(1 - i / n - j / n, i / n, j / n) for i in range(n + 1) for j in range(n + 1 - i)])
    sh = []
    for f, m, uv in zip(mb.f, mb.mat, mb.uv):
        if m != mat or len(uv) < 3:
            continue
        for t in range(1, len(uv) - 1):
            U = np.array([uv[0], uv[t], uv[t + 1]], float) @ np.eye(2)
            q = B @ U
            c = np.clip((q[:, 0] * w).astype(int), 0, w - 1); r = np.clip(((1 - q[:, 1]) * h).astype(int), 0, h - 1)
            sh.append(float(a[r, c].mean()))
    s = np.array(sh) if sh else np.zeros(1)
    return {"tris": len(sh), "mean_opaque_share": round(float(s.mean()), 4), "see_through_tris": int((s < 0.10).sum()),
            "see_through_frac": round(float((s < 0.10).mean()), 4), "under20_frac": round(float((s < 0.20).mean()), 4)}


def willow_report(p, sk, mb0, mb1, lods, budget, t1, A0, cm, leaf, imp_stats, bba, fa):
    """v2.9.0 manifest block: strand/card counts, tris per LOD, overdraw (layers) per LOD, budgets, bounds."""
    tiles = atlas_tiles(leaf["alpha"], A0)
    cov0 = float(np.mean([(t_ > 0.5).mean() for t_ in tiles]))
    cov1 = float(np.mean(cm["coverage"]))
    od0 = willow_overdraw(mb0, 1, cov0); od1 = willow_overdraw(mb1, 1, cov1)
    _sk1 = getattr(mb1, "_skip", set()) or set()
    def _tris(mb, mat):
        return int(sum(len(f) - 2 for i, (f, m) in enumerate(zip(mb.f, mb.mat)) if m == mat and i not in getattr(mb, "_skip", set())))
    V0 = np.array([mb0.v[i] for f, m in zip(mb0.f, mb0.mat) if m == 1 for i in f]) if any(m == 1 for m in mb0.mat) else np.zeros((1, 3))
    V1 = np.array([mb1.v[i] for f, m in zip(mb1.f, mb1.mat) if m == 1 for i in f]) if any(m == 1 for m in mb1.mat) else np.zeros((1, 3))
    A0v = np.array(mb0.v); A1v = np.array(mb1.v)
    r0 = float(np.max(np.hypot(A0v[:, 0], A0v[:, 1]))); r1 = float(np.max(np.hypot(A1v[:, 0], A1v[:, 1])))
    _span = lambda A: [float(A[:, 0].max() - A[:, 0].min()), float(A[:, 1].max() - A[:, 1].min())]   # v2.9.1 crown width per axis
    sp0, sp1 = _span(A0v), _span(A1v)
    crown_ratio = [round(b / a, 4) if a > 1e-6 else 1.0 for a, b in zip(sp0, sp1)]
    st0 = _WILLOW[1].get("lod0_strands", {}); st1 = _WILLOW[1].get("lod1_strands", {})
    lod2_tris = int(lods["lod2"]["tris"])
    bounds_ok = r1 <= r0 * 1.03 + 0.05 and abs(lods["lod1"]["z_max"] - lods["lod0"]["z_max"]) <= 0.02 * lods["lod0"]["z_max"] + 0.05
    budget_ok = lods["lod0"]["tris"] <= budget and lods["lod1"]["tris"] <= t1
    ground_ok = float(V0[:, 2].min()) >= 0.05 and float(V1[:, 2].min()) >= 0.05
    chk = {"status": "pass" if (budget_ok and bounds_ok and ground_ok and bba.get("status") != "fail" and fa.get("status") != "fail") else "fail",
           "budgets": {"lod0": [lods["lod0"]["tris"], budget], "lod1": [lods["lod1"]["tris"], t1], "ok": budget_ok},
           "bounds": {"lod0_r_max_m": round(r0, 3), "lod1_r_max_m": round(r1, 3), "lod0_top_m": lods["lod0"]["z_max"], "lod1_top_m": lods["lod1"]["z_max"], "ok": bool(bounds_ok)},
           "crown_width": {"lod0_xy_m": [round(x, 3) for x in sp0], "lod1_xy_m": [round(x, 3) for x in sp1], "lod1_over_lod0": crown_ratio,
                           "ok": bool(all(abs(r - 1.0) <= 0.03 for r in crown_ratio)), "measured": "v2.9.1: LOD1 X / Y extent within 3% of LOD0 (info)"},
           "strands_above_ground": {"lod0_z_min_m": round(float(V0[:, 2].min()), 3), "lod1_z_min_m": round(float(V1[:, 2].min()), 3), "ok": bool(ground_ok)},
           "branch_base_attached": bba.get("status"), "foliage_attached": fa.get("status"),
           "measured": "v2.9.0: LOD0 <= tri budget, LOD1 <= budget x lod_ratios[1]; LOD1 within the LOD0 radius (+3%) and top (+-2%); "
                       "strand cards above z=0.05 m; no floating limbs (branch_base_attached) or strands (foliage_attached)"}
    rep = {"version": "v2.9.2", "age_class": p.get("age_class"), "skeleton": _WILLOW[1].get("skeleton"),
           "leaf_source": _WILLOW[1].get("leaf_source"), "stem_v": _WILLOW[1].get("stem_v"),
           "hang_uv": {"lod0": _willow_hang_uv(mb0, 1, True), "lod1": _willow_hang_uv(mb1, 1, False)},
           "multi_strand": _WILLOW[1].get("multi"),
           "atlas": {"grid": list(A0["grid"]), "kind": A0.get("kind"), "tile_alpha_coverage": round(cov0, 4),
                     # v2.9.4 (Tester): opaque share of the outermost 4 rows at each strand tile's free (top) end, max over tiles
                     "free_end_edge_opaque": round(float(max((t_[:4] > 0.5).mean(1).max() for t_ in tiles)), 4) if tiles else None},
           "lod1_curtain_texture": {"grid": cm["grid"], "tile_aspect": cm["tile_aspect"], "tile_alpha_coverage": [float(c) for c in cm["coverage"]]},
           "lod0": {"tris": lods["lod0"]["tris"], "wood_tris": _tris(mb0, 0), "strand_tris": _tris(mb0, 1), "strand_chains": st0.get("chains"),
                    "strand_cards": st0.get("cards"), "outer_curtain_chains": st0.get("outer_chains"), "strands": st0.get("strands"),
                    "strands_per_card": st0.get("strands_per_card"), "tri_alpha": willow_tri_alpha(mb0, 1, leaf["alpha"]),
                    "wood_fold_refined": list(getattr(mb0, "_fold", [])), "overdraw": od0},
           "lod1": {"tris": lods["lod1"]["tris"], "wood_tris": _tris(mb1, 0), "panel_tris": _tris(mb1, 1), "panel_chains": st1.get("chains"),
                    "panel_cards": st1.get("cards"), "strands_per_card": st1.get("strands_per_card"), "extent_fit": st1.get("extent_fit"),
                    "tri_alpha": willow_tri_alpha(mb1, 1, _WILLOW[1]["_clump_alpha"]) if _WILLOW[1].get("_clump_alpha") is not None else None,
                    "overdraw": od1},
           "lod2": {"tris": lod2_tris, "impostor": {k: v for k, v in (imp_stats or {}).items() if isinstance(v, (int, float, str, bool))}},
           "plans": _WILLOW[1].get("plans"), "card_m": _WILLOW[1].get("card_m"), "lod1_card_m": _WILLOW[1].get("lod1_card_m"),
           "controls": {"leaf_fullness": "strand length/width x (0.85 + 0.3 f)", "branch_density": "secondary limb count x sqrt(density mult)",
                        "tri_budget": "strand chains taken in seeded priority order until LOD0 = budget (LOD1 = budget x lod_ratios[1])"},
           "_check": chk}
    return rep


def export_one(p):
    t0 = time.time()
    pid = p["name"]
    root = Path(p.get("out_dir") or (SCRIPT_DIR / "out")).resolve()
    pack = root / pid; pack.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.unit_settings.system = "METRIC"; sc.unit_settings.scale_length = 1.0
    seed = int(p["seed"])
    rng = np.random.default_rng(seed)
    log(f"BEGIN tree {pid} family={p['family']} species={p['species']} seed={seed} budget={p['tri_budget']}")
    _willow = _willow_on(p); _WILLOW[0] = _willow; _WILLOW[1] = {}   # v2.9.0 weeping willow
    _palm = _palm_on(p)

    # textures
    trng = np.random.default_rng(seed + 7777)
    _BARK_ALPHA.clear(); _BARK_LUM.clear()
    bark = make_bark(p, trng); leaf = make_leaf(p, trng)
    if p.get("bark_texture_nrm"):
        _n = _load_map(p["bark_texture_nrm"], p["texture_res"])
        bark["nrm"] = np.dstack([_n[..., :3], np.ones(_n.shape[:2])])
    if p.get("bark_texture_mga"):
        bark["mga"] = _load_map(p["bark_texture_mga"], p["texture_res"])[..., :3]
    use_atlas = bool(p.get("branch_texture"))
    _BARK_UV["_atlas"] = use_atlas
    if use_atlas:
        bark = atlas_bark(bark, make_branch(p, np.random.default_rng(seed + 8888)))
    bark_paths = write_set(pack, pid, "bark", bark)
    leaf_paths = write_set(pack, pid, "leaf", leaf)

    # leaf pivot
    _snap = None
    if p.get("leaf_pivot"):
        pivot = (float(p["leaf_pivot"][0]), 1.0 - float(p["leaf_pivot"][1]))  # param is UV (v up) -> image rows
        side = side_of_pivot(pivot); pmode = "param"
        _snap = None
        if p.get("species") == "western_redcedar":   # v2.6.11: an off-spray picker pivot (transparent texel, or far from the
            _Am = leaf["alpha"] > 0.5; _h, _w = _Am.shape   # spray's stem end) snaps to the preset auto-detect stem end
            _ix, _iy = min(_w - 1, int(pivot[0] * _w)), min(_h - 1, int(pivot[1] * _h))
            _r = max(1, int(0.01 * _w)); _op = _Am[max(0, _iy - _r):_iy + _r + 1, max(0, _ix - _r):_ix + _r + 1].mean() >= 0.5
            _ap, _as, _am = detect_pivot(leaf["alpha"])
            _far_se = math.hypot(pivot[0] - _ap[0], pivot[1] - _ap[1]) > 0.15
            if (not _op or _far_se) and _am == "auto":
                _snap = {"uv_given": [round(float(p["leaf_pivot"][0]), 4), round(float(p["leaf_pivot"][1]), 4)],
                         "uv_snapped": [round(_ap[0], 4), round(1 - _ap[1], 4)],
                         "reason": ("alpha < 0.5 at pivot" if not _op else "") + (" and " if (not _op and _far_se) else "") + ("> 0.15 from the stem end" if _far_se else "")}
                pivot, side, pmode = _ap, _as, "param_snapped"
    elif str(leaf.get("src", "")).startswith("procedural:"):   # v2.6.8 needle cards: stem end is bottom-centre by construction
        _A = leaf["alpha"] > 0.5; _ys, _xs = np.nonzero(_A); _y1 = _ys.max(); _h, _w = _A.shape
        pivot, side, pmode = (float(_xs[_ys >= _y1 - 2].mean() / _w), float((_y1 + 1) / _h)), "bottom", "procedural"
    else:
        pivot, side, pmode = detect_pivot(leaf["alpha"])
    _ATLAS[0] = leaf_atlas_meta(p)
    _cardA = leaf["alpha"]; _atlas_info = None
    if _ATLAS[0]:   # v2.8.9: card outline/pivot from the union of the tiles (tile-local); coverage = mean tile coverage
        _tiles = atlas_tiles(leaf["alpha"], _ATLAS[0])
        _cardA = np.maximum.reduce(_tiles)
        pivot, side, pmode, _snap = (_ATLAS[0]["pivot"][0], 1.0 - _ATLAS[0]["pivot"][1]), "bottom", "atlas", None
        _tcov = [float((t_ > 0.5).mean()) for t_ in _tiles]
        _atlas_info = {"kind": _ATLAS[0]["kind"], "grid": list(_ATLAS[0]["grid"]), "tiles": _ATLAS[0]["tiles"], "src": _ATLAS[0]["src"],
                       "generator": _ATLAS[0]["generator"], "tile_coverage": [round(c_, 4) for c_ in _tcov],
                       "union_coverage": round(float((_cardA > 0.5).mean()), 4)}
    shape_hex = card_shape(_cardA, pivot, side, quad=False)
    shape_quad = card_shape(_cardA, pivot, side, quad=True)
    if _ATLAS[0]:
        _mc = float(np.mean(_tcov))
        shape_hex = shape_hex[:3] + (_mc,); shape_quad = shape_quad[:3] + (_mc,)
    _A11 = blur((_cardA > 0.5).astype(np.float64), max(1, int(0.004 * _cardA.shape[1]))) > 0.25
    _LEAFA[0] = (_A11, side, pivot, card_spine(_cardA, pivot, side))
    # v2.8.9 twig-spray layout (Darcy option B, Nov 21): only with a twig_spray atlas on a species that opts in
    _tw = p.get("twig_spray_geo")
    _twig_geo = bool(_ATLAS[0] and _ATLAS[0]["kind"] == "twig_spray" and (p["_sp"].get("twig_spray_geo") if _tw is None else _tw)
                     and os.environ.get("TWIG_GEO", "1") != "0")
    _oakog = _oakog_on(p, _twig_geo)   # v2.8.16: old-growth Garry oak lobe design
    _OAKOG[0] = _oakog; _OAKOG[1] = min(1.0, max(0.0, float(p["leaf_fullness"]))); _OAKOG[2] = {}
    if _oakog:
        p["_sp"] = _oakog_sp(p["_sp"])

    m_bark = make_mat(f"{pid}_bark|PN", bark_paths)
    m_leaf = make_mat(f"{pid}_leaf|TN", leaf_paths, alpha=True)
    _moss = p.get("_moss"); moss_tex = None; moss_info = {}
    if _moss:   # v2.7.0
        moss_tex = make_moss_tex(p, p["texture_res"])
    budget = p["tri_budget"]
    _budget_l1 = budget   # v2.8.14: LOD1 keeps the requested budget's ratio (2000) when the young LOD0 cap applies
    _young_cap = None
    _young15 = bool(_twig_geo and WOOD_V2813 and WOOD_V2815 and os.environ.get("WOOD_V2814", "1") != "0" and p.get("age_class") == "young")
    _yfull = min(1.0, max(0.0, float(p["leaf_fullness"])))
    _ycap = YOUNG_LOD0_CAP
    if _young15:   # v2.8.15 (Darcy option A): young leaf fullness spends 5,500 (0) .. 8,000 (1) LOD0 tris; default 0.5 -> 6,750
        _ycap = int(round(YOUNG_LOD0_CAP + (YOUNG_FULL_TRIS - YOUNG_LOD0_CAP) * _yfull))
    if (_twig_geo and WOOD_V2813 and os.environ.get("WOOD_V2814", "1") != "0" and p.get("age_class") == "young"
            and budget > _ycap):   # v2.8.14 (Darcy option B): young broadleaf LOD0 ~5500 (wood cap is a share of it -> wood trimmed first)
        _young_cap = dict(status="info", requested=budget, cap=_ycap, **({"fullness": _yfull, "range": [YOUNG_LOD0_CAP, YOUNG_FULL_TRIS]} if _young15 else {}))
        budget = _ycap
    warnings = [f"texture {_m}" for _m in p.get("_tex_missing", [])]
    # ---------- LOD0 (iterate limb reach so the real XY bounds meet crown_width) ----------
    _cws = (p["_sp"].get("crown_width_scale") or {}).get(p.get("age_class")) if (_twig_geo and WOOD_V2813) else None
    if _oakog and not os.environ.get("OAKOG_CWS"):   # v2.8.17: the lobed dome is built at the requested width (default now ~1.12 x height)
        _cws = None
    if _cws:   # v2.8.13 garry oak old growth: denser rounded crown (same cards over a smaller dome)
        p["crown_width_m"] = float(p["crown_width_m"]) * float(_cws)
    target_w = float(p["crown_width_m"])
    reach, width_iter = 1.0, []
    _SLIM[0] = bool(_twig_geo and WOOD_V2813); _wood_info = {"status": "info", "on": _SLIM[0], "crown_width_scale": _cws}
    _card_boost = 1.0; _topup = [0]; _tu_max = 3 if _young15 else 1; _tu_cap = 4.0 if _young15 else 1.6
    fm = fullness_mult(p["leaf_fullness"])
    if _SLIM[0]:   # v2.8.13: more leaf area per card (bigger cards up to the twig_leaf_m cap) -> fuller crowns at the same card count
        fm = fm * float(p["_sp"].get("leaf_area_boost", LEAF_AREA_BOOST)); _wood_info["leaf_area_boost"] = float(p["_sp"].get("leaf_area_boost", LEAF_AREA_BOOST))
    if _young15 and YOUNG_AREA_POW > 0:   # v2.8.15: the extra young budget (5,500 -> up to 8,000) buys more leaf, not just more slivers
        _ya = (budget / float(YOUNG_LOD0_CAP)) ** YOUNG_AREA_POW; fm = fm * _ya; _wood_info["young_area_mult"] = round(_ya, 3)
    if _oakog:   # v2.8.16: oak old growth - leaf area per card 0.7x (fullness 0) .. 1.3x (1); twig count and wood share follow fullness too
        fm = (0.70 + 0.60 * _OAKOG[1]) * float(p["_sp"].get("leaf_area_boost", LEAF_AREA_BOOST))
    limb_keep = None
    _SLOPE[0] = (p["family"] in _CONIFER_FAM) if _SLOPE_FORCE[0] is None else bool(_SLOPE_FORCE[0]); _SLOPE[1] = float(p["flare_radius_m"]); _SLOPE[2] = SLOPE_HANG   # v2.6.10
    for it in range(0 if (_willow or _palm) else (11 if _young15 else 8)):   # v2.8.15: young top-up rounds need room for the width iterations (v2.9.0 willow: own loop below)
        rng = np.random.default_rng(seed)
        _BLFIX[0] = ("broadleaf" in str(p["family"])) and p.get("species") not in ("red_alder", "trembling_aspen"); _TREJ[0] = bool(os.environ.get("ALDER_TREJ"))   # v2.6.10 final: alder limb shapes as v2.6.9 (Darcy: no silhouette change); old alder gets joint connectors only   # v2.6.9: oak included; aspen frozen. v2.6.10: red alder unfrozen (limbs through limbs, bases through trunk)
        sk = build_skeleton(p, rng, reach, limb_keep)
        sk["_twig_geo"] = _twig_geo
        if _young15 and TWIG_LEAF_FLOOR > 0:
            sk["_leaf_floor"] = TWIG_LEAF_FLOOR * (1.0 - YOUNG_FLOOR_DROP * _yfull)
        sk["_twig_leaf_m"] = ((p.get("twig_leaf_m") if p.get("twig_leaf_m") is not None else p["_sp"].get("twig_leaf_m"))
                              if _twig_geo and os.environ.get("TWIG_LEAF_CAP", "1") != "0" else None)   # v2.8.10 optional leaf cap
        if _OAKOG[0] and sk["_twig_leaf_m"]:   # v2.8.16 oak old growth: fullness also sets the spray size (0.88x at 0 .. 1.12x at 1)
            sk["_twig_leaf_m"] = float(sk["_twig_leaf_m"]) * (0.88 + 0.24 * _OAKOG[1])
            _wsc = _oakog_wsc(p)   # v2.8.17: wide crowns -> bigger sprays (same card count)
            sk["_twig_leaf_m"] *= _wsc; _OAKOG[2]["wide_spray_scale"] = round(_wsc, 3)
        sk["_twig_size_afrac"] = (p["_sp"].get("twig_size_afrac") if _twig_geo and _ATLAS[0].get("leaf_len_frac") and float(_ATLAS[0]["leaf_len_frac"]) >= 0.2
                                  and os.environ.get("TWIG_BIG", "1") != "0" else None)   # v2.8.10 big-leaf atlas only (leaf >= 0.2 of the tile)
        if _twig_geo and not sk.get("limb_cards"):   # v2.8.9: smaller cards leave limb ends bare -> keep a share of the cards on the outer limbs
            sk["limb_cards"] = TWIG_LIMB_CARDS
        R, n_lobes = trunk_radius_fn(p, sk, rng)
        limbs = sk["limbs"]
        n_limb_tubes = sum(1 for l in limbs if l["tube"] and not l.get("snag"))
        mb0 = MB(); _ROOTS["rows"] = []; _ROOTS["pend"] = []; _ROOTS["on"] = os.environ.get("ROOTFIX", "1") != "0" and not _frozen269(p); _WCAP[0] = {"pine": 1.2}.get(SPECIES.get(p.get("species"), {}).get("family"), 1.3 if SPECIES.get(p.get("species"), {}).get("family") in ("fir", "spruce", "cedar", "hemlock") else 1.4); _WSTAT["max_base_ratio"] = 0.0; _ROOTS["merge_twig"] = p.get("species") == "western_redcedar" or _SLIM[0]; _ROOTS["frz"] = _frozen269(p) and os.environ.get("ROOTFIX", "1") != "0" and os.environ.get("BBA_LEGACY") != "1"   # ROOTFIX=0: measure only; frozen species keep v2.6.9 wood
        build_trunk(mb0, p, sk, R, 0)
        trunk_tris = mb0.ntris(); n_trunk_v = len(mb0.v); f_trunk0 = len(mb0.f)
        if p["_sp"].get("limb_trim"):
            for _lb in limbs:
                if _lb.get("tube") and not _lb.get("twig") and not _lb.get("snag") and not _lb.get("stub") and _lb["rb"] > FAT_LIMB_RB:
                    _lb["limb_end"] = float(p["_sp"]["limb_trim"])
        if _SLIM[0]:   # v2.8.13: every limb tip stops inside its leaf cluster (no bare upper limbs past the sprays)
            for _lb in limbs:
                if _lb.get("tube") and not _lb.get("twig") and not _lb.get("snag") and not _lb.get("stub"):
                    _lb["limb_end"] = min(float(_lb.get("limb_end", 1.0)), float(p["_sp"].get("limb_end_twig", LIMB_END_TWIG)))
        f_trunk0 -= build_limb_tubes(mb0, limbs, 0)   # v2.7.4: welded trunk faces removed
        wood_tris = mb0.ntris()
        left = budget - wood_tris
        cardpaths = [l for l in limbs if not l.get("snag")]
        if left / 4 < 2 * len(limbs) and left / 2 < 1.5 * len(limbs):  # low budget: fold branchlet sprays back onto their parent limb
            cardpaths = [dict(l, area=l["area"] / 0.4) if l["tube"] else l for l in limbs if not l.get("twig") and not l.get("snag")]
        if p["leaf_fullness"] < 0.5:   # open, clumpy crown: strip foliage off a seeded share of branchlets
            crng = np.random.default_rng(seed * 31 + 5)
            frac = (0.5 - p["leaf_fullness"]) * 1.4
            cardpaths = [l for l in cardpaths if not (l.get("twig") and crng.random() < frac)]
        # v2.5.2: foliage-bearing branchlets get real (thin) bark tubes, paid for out of the card budget
        twigs0 = [l for l in cardpaths if l.get("twig")]
        max_tw = int((float(p["_sp"]["twig_share"]) if (_OAKCROWN and p["_sp"].get("twig_share")) else TWIG_BUDGET_SHARE) * budget // 6)
        if _twig_geo:   # v2.8.9: the atlas draws the twig, so fewer 3-D twig tubes; their tris become leaf cards
            max_tw = int(max_tw * (TWIG_TUBE_KEEP_BIG if (sk.get("_twig_leaf_m") or sk.get("_twig_size_afrac")) else TWIG_TUBE_KEEP))
        n_twig_folded = 0
        if _oakog:   # v2.8.16: every lobe twig gets its (6-tri) tube; the twig count already follows the budget
            max_tw = len(twigs0)
        if len(twigs0) > max_tw:   # too many to pay for: keep the longest, fold the rest onto their parent limb tube
            keep = {id(l) for l in sorted(twigs0, key=lambda l: -l["L"])[:max_tw]}
            fold = [l for l in twigs0 if id(l) not in keep]
            add = {}
            for l in fold:
                add[l["lid"]] = add.get(l["lid"], 0.0) + l["area"]
            cardpaths = [dict(l, area=l["area"] + add.get(l["lid"], 0.0)) if (l["tube"] and l.get("lid") in add) else l
                         for l in cardpaths if id(l) not in {id(f) for f in fold}]
            twigs0 = [l for l in twigs0 if id(l) in keep]
            n_twig_folded = len(fold)
        build_twig_tubes(mb0, twigs0)
        wood_tris = mb0.ntris()
        _wcap = float(p["_sp"].get("wood_cap_frac", WOOD_CAP_FRAC))
        if _oakog:   # v2.8.16: wood cap 0.35 (fullness 0) .. 0.30 (0.5) .. 0.25 (1): fuller crown = triangles moved from wood to leaves
            _wcap = OAKOG_WOOD_CAP   # v2.8.16: constant (a lower cap at high fullness removed arcs -> 1.0 read thinner than 0.5)
        _wlim = _wcap * budget
        if _young_cap and YOUNG_LIMB_KEEP < 1.0:   # v2.8.14: young cap -> trim limb wood first (shortest limbs), keeping >= YOUNG_LIMB_KEEP of the limb tris
            _wlim = min(_wlim, max(wood_tris * budget / float(_young_cap["requested"]), trunk_tris + YOUNG_LIMB_KEEP * (wood_tris - trunk_tris)))
        if _SLIM[0] and limb_keep is None and wood_tris > _wlim + (30 if _young_cap else 0) and n_limb_tubes > 4:   # v2.8.13: wood <= cap, the rest are leaf cards
            _per = max(1.0, (wood_tris - trunk_tris) / max(1, n_limb_tubes))
            limb_keep = max(4, int((_wlim - trunk_tris) // _per))
            if limb_keep < n_limb_tubes:
                _wood_info.update(wood_before_cap=wood_tris, limbs_before=n_limb_tubes, limbs_kept=limb_keep)
                continue
            limb_keep = None
        if use_atlas:
            atlas_uvs(mb0, f_trunk0, len(mb0.f), p)
        left = budget - wood_tris
        shape0 = shape_hex if left / 4 >= 2 * len(cardpaths) else shape_quad
        if p["_sp"].get("card_quad") or _twig_geo:   # v2.6.5 birch: 2-tri cards -> twice as many, smaller leaf cards (finer crown); v2.8.9 twig sprays too
            shape0 = shape_quad
        ct = len(shape0[0]) - 2
        # v2.4: small detail (branchlets, then hexes->quads) already trimmed; only now drop whole limbs
        if left < len(cardpaths) * ct and limb_keep is None:
            n_t = max(1, n_limb_tubes)
            per = (wood_tris - trunk_tris) / n_t + ct
            limb_keep = max(4, int(0.97 * (budget - trunk_tris) // per))
            if limb_keep < n_t:
                warnings.append(f"tri_budget {budget}: dropped {n_t - limb_keep} shortest limbs to fit (branch_density {p['branch_density']})")
                continue
        if fm != 1.0:   # leaf_fullness: same card count (budget), more area per card -> larger cards
            cardpaths = [dict(l, area=l["area"] * fm) for l in cardpaths]
        n_cards0 = max(len(cardpaths), left // ct)
        if sk.get("card_frac"):   # v2.6.7 oak: fewer, better-spread cards (no stacked layers)
            n_cards0 = max(len(cardpaths), int(n_cards0 * float(sk["card_frac"])))
        if _OAKCROWN and sk.get("leaf_share"):   # v2.7.5 oak: spend the tris card_clear would leave unused on leaves (LOD0 stays <= budget)
            n_cards0 = max(len(cardpaths), int(n_cards0 * float(sk["leaf_share"])))
        if _card_boost != 1.0:   # v2.8.13: cards that card_clear / near-thick drops / per-path caps would leave unspent
            n_cards0 = max(len(cardpaths), int(n_cards0 * _card_boost))
        anchors0 = []; sk["_anc_vids0"] = []
        sk.pop("_card_len", None); sk.pop("_leaf_m", None); sk.pop("_opaque_m2", None)
        nc0, _, pivot_samples = place_cards(mb0, cardpaths, sk, shape0, side, n_cards0,
                                            np.random.default_rng(seed + 99), 1, lod=0,
                                            cap=0.8 * (math.sqrt(fm) if fm > 1 else 1.0), anchors=anchors0, atlas=bool(_ATLAS[0]))
        if _SLIM[0] and _topup[0] < _tu_max:   # v2.8.13: one re-run with more cards when the leaf budget would be left unspent (v2.8.15 young: up to 3)
            _leaf_t = mb0.ntris() - wood_tris; _dr = 0.0
            if _BLFIX[0] or (p.get("species") == "trembling_aspen" and sk.get("fork")):
                _nt = leaf_near_thick(mb0); _dr = _nt["near_thick"] / max(1, _nt["leaf_faces"])
            _eff = _leaf_t * (1.0 - _dr); _tgt = budget - wood_tris - 8
            _topup[0] += 1
            if _eff < _tgt - 60 and _leaf_t > 0 and _card_boost < _tu_cap:
                _card_boost = min(_tu_cap, _card_boost * _tgt / max(1.0, _eff)); _wood_info["card_boost"] = round(_card_boost, 3)
                continue
        va = np.array(mb0.v[n_trunk_v:])  # crown only: limbs + foliage, no trunk/flare
        w_now = float(np.mean([np.ptp(va[:, 0]), np.ptp(va[:, 1])]))
        crown_bounds = {"x_min": round(float(va[:, 0].min()), 4), "x_max": round(float(va[:, 0].max()), 4),
                        "y_min": round(float(va[:, 1].min()), 4), "y_max": round(float(va[:, 1].max()), 4),
                        "z_min": round(float(va[:, 2].min()), 4), "z_max": round(float(va[:, 2].max()), 4)}
        width_iter.append([round(reach, 4), round(w_now, 3)])
        if abs(w_now / target_w - 1) < 0.015:
            break
        reach *= target_w / w_now
    if _willow:   # v2.9.0 weeping willow LOD0: wood (reach iterated to the crown width) + hanging strand curtains
        _BLFIX[0] = True; _TREJ[0] = False
        _wA = _ATLAS[0]; _wnt = int(_wA["tiles"]); _wasp = float(_wA["grid"][0]) / float(_wA["grid"][1])   # tile height / width
        _WILLOW[1]["k_level"] = 0; _wod = []   # v2.9.2 multi-strand cards: overdraw guard level + probes
        for it in range(14):
            rng = np.random.default_rng(seed)
            sk = build_skeleton(p, rng, reach, limb_keep)
            sk["_twig_geo"] = False
            R, n_lobes = trunk_radius_fn(p, sk, rng)
            limbs = sk["limbs"]
            n_limb_tubes = sum(1 for l in limbs if l["tube"] and not l.get("snag"))
            mb0 = MB(); _ROOTS["rows"] = []; _ROOTS["pend"] = []; _ROOTS["on"] = os.environ.get("ROOTFIX", "1") != "0"; _WCAP[0] = 1.4; _WSTAT["max_base_ratio"] = 0.0; _ROOTS["merge_twig"] = False; _ROOTS["frz"] = False
            build_trunk(mb0, p, sk, R, 0)
            trunk_tris = mb0.ntris(); n_trunk_v = len(mb0.v); f_trunk0 = len(mb0.f)
            _SLIM[0] = True   # 6-segment limb tubes (as the v2.8.13 slim wood); reset right after
            try:
                f_trunk0 -= build_limb_tubes(mb0, limbs, 0)
            finally:
                _SLIM[0] = False
            willow_lateral_tubes(mb0, limbs, 0)
            wood_tris = mb0.ntris()
            _wlim = WILLOW_WOOD_CAP * budget
            if wood_tris > _wlim and limb_keep is None and n_limb_tubes > 6:   # wood over its share: fewer secondaries (shortest first)
                _per = max(1.0, (wood_tris - trunk_tris) / max(1, n_limb_tubes))
                limb_keep = max(6, int((_wlim - trunk_tris) // _per))
                if limb_keep < n_limb_tubes:
                    _wood_info.update(wood_before_cap=wood_tris, limbs_before=n_limb_tubes, limbs_kept=limb_keep)
                    continue
                limb_keep = None
            if use_atlas:
                atlas_uvs(mb0, f_trunk0, len(mb0.f), p)
            left = budget - wood_tris - sum(2 * int(_sd) for _, _sd in _ROOTS["pend"])   # root connectors are appended after the cards
            _left_leaf = min(left, WILLOW_YOUNG_LEAF_TRIS) if p.get("age_class") == "young" else left
            twigs0 = []; n_twig_folded = 0; ct = 2
            cardpaths = [l for l in limbs if l.get("tube") and not l.get("stub") and not l.get("snag")]
            anchors0 = []; sk["_anc_vids0"] = []
            _wplans = _willow_plan(p, sk, limbs, mb0, np.random.default_rng(seed + 99))
            _csc = willow_card_scale(sk["H"]); _wcard0 = tuple(x * _csc for x in WILLOW_CARD_M); _wcard1 = tuple(x * _csc for x in WILLOW_L1_CARD_M)
            _piv_u, _piv_v, _piv_honor = _willow_stem_v(p, _wA)
            _WILLOW[1]["stem_v"] = {"tile_u": round(float(_piv_u), 4), "tile_v": round(float(_piv_v), 4),
                                    "from_leaf_pivot": bool(_piv_honor),
                                    "end": "top" if (_piv_honor and float(_piv_v) > 0.5) else "bottom"}
            _wst0, pivot_samples = place_willow_strands(mb0, _wplans, _left_leaf, 0, anchors0, "_anc_vids0", sk, _wnt, _wasp, 1, atlas_uv, _wcard0,
                                                        v0=max(0.002, float(_wA["pivot"][1])), n_cols=int(_wA["grid"][0]),
                                                        piv_v=_piv_v, honor=_piv_honor, piv_u=_piv_u)
            nc0 = _wst0["cards"]
            if WILLOW_MULTI and WILLOW_OD_MAX > 0:   # v2.9.2: wider cards must not pile up layers (fill cost): probe, step k down
                _odq = float(willow_overdraw(mb0, 1, 1.0, res=100)["summary"].get("side_mean_layers", 0.0))
                _wod.append([int(_WILLOW[1]["k_level"]), round(_odq, 2)])
                if _odq > WILLOW_OD_MAX and _WILLOW[1]["k_level"] < 3:
                    _WILLOW[1]["k_level"] += 1
                    continue
            va = np.array(mb0.v[n_trunk_v:])
            w_now = float(np.mean([np.ptp(va[:, 0]), np.ptp(va[:, 1])]))
            crown_bounds = {"x_min": round(float(va[:, 0].min()), 4), "x_max": round(float(va[:, 0].max()), 4),
                            "y_min": round(float(va[:, 1].min()), 4), "y_max": round(float(va[:, 1].max()), 4),
                            "z_min": round(float(va[:, 2].min()), 4), "z_max": round(float(va[:, 2].max()), 4)}
            width_iter.append([round(reach, 4), round(w_now, 3)])
            if abs(w_now / target_w - 1) < 0.02:
                break
            reach *= target_w / w_now
        _WILLOW[1]["multi"] = {"on": WILLOW_MULTI, "k_level": int(_WILLOW[1]["k_level"]), "od_max_side_layers": WILLOW_OD_MAX, "probes": _wod,
                               "k": {"outer": WILLOW_K_OUTER, "top": WILLOW_K_TOP, "inner": WILLOW_K_INNER, "young": WILLOW_K_YOUNG, "lod1": WILLOW_K_L1}}
        _WILLOW[1]["lod0_strands"] = _wst0; _WILLOW[1]["plans"] = len(_wplans); _WILLOW[1]["card_m"] = [round(x, 3) for x in _wcard0]; _WILLOW[1]["lod1_card_m"] = [round(x, 3) for x in _wcard1]
    if _palm:   # fan palm: own trunk + palmate cards (fan_palm.py). The generic limb/card loop is skipped.
        import fan_palm
        _BLFIX[0] = False
        mb0 = MB()
        _pinfo = fan_palm.fill(mb0, p, 0, Vector)
        sk = {"ldroop": 0.0, "H": float(p["height_m"]), "fork": False, "z_f": None, "n_lead": 1, "main": None,
              "leaders": [], "limbs": [], "Rc": _pinfo["plan"]["reach"], "snag": False, "_forkB": False,
              "snag_len_m": 0.0, "stem_clearance_m": None, "live_top_m": round(float(p["height_m"]), 3), "snag_spikes": 0,
              "limbs_dropped": 0, "dead_stubs": 0, "multistem": False, "droop_z": None, "v26": False, "scaffold": 0.0,
              "tip_hang": 0.0, "_palm": True, "_anc_vids0": _pinfo["anchor_ids"]}
        limbs = []
        R = None
        n_trunk_v = _pinfo["n_trunk_v"]
        anchors0 = _pinfo["anchors"]
        pivot_samples = []
        cardpaths = []
        ct = 2
        wood_tris = _pinfo["wood_tris"]
        trunk_tris = _pinfo["trunk_tris"]
        f_trunk0 = _pinfo["f_trunk"]
        nc0 = _pinfo["cards"]
        n_lobes = 0
        n_twig_folded = 0
        left = max(0, budget - _pinfo["tris"])
        reach = 1.0
        width_iter = [[1.0, _pinfo["crown_width"]]]
        crown_bounds = _pinfo["bounds"]
    if left < len(cardpaths) * ct and not _willow and not _palm:
        warnings.append(f"tri_budget {budget} below wood+1 card/path; LOD0 exceeds budget")
    _tc = sk.get("_tipchk", []); _mx = max([o for _, o in _tc] or [0.0])
    _ttc = {"status": "pass" if _mx <= 0.05 else "fail", "max_overshoot_m": round(_mx, 4), "paths": len(_tc),
            "over_tol": int(sum(o > 0.05 for _, o in _tc)), "tol_m": 0.05,
            "max_by_kind": {k: round(max([o for kk, o in _tc if kk == k] or [0.0]), 4) for k in ("twig", "limb")},
            "measured": "per carded wood path: min over its cards of (built tip - card pivot) . card long axis - far opaque edge"}
    if sk.get("_tip_hide") is not None:   # v2.6.10 redcedar mature/old
        _th = sk["_tip_hide"]
        _ttc["tip_hide"] = {"frac": float(sk["tip_hide"]), "twigs": len(_th), "shortened": int(sum(x > 0 for x in _th)),
                            "mean_cut_m": round(float(np.mean(_th)) if _th else 0.0, 4), "max_cut_m": round(max(_th or [0.0]), 4)}
        _bb = sk.get("_bare", [])
        if _bb:   # v2.6.11
            _sp11 = _LEAFA[0][3]
            _ttc["bare_tip"] = {"twigs": len(_bb), "max_m": round(max(_bb), 4), "mean_m": round(float(np.mean(_bb)), 4),
                                "over_5cm": int(sum(b > 0.05 for b in _bb)), "spine": [round(x, 4) for x in _sp11],
                                "measured": "v2.6.11: built twig tip back along the twig to the first point on an opaque texel of one of its LOD0 cards"}
    if _BLFIX[0] or sk.get("_forkB"):   # v2.8.1: + forked trees (curved fork stems). v2.6.9: broadleaf LOD0 card pivots that sit > 0.045 m off the (spline-smoothed) wood slide back onto it
        _bvh0s = wood_bvh(mb0); _mv0 = {}
        for _ai, _vids in enumerate(sk.get("_anc_vids0", [])):
            if _ai >= len(anchors0):
                break
            _a = Vector(anchors0[_ai]); _h = _bvh0s.find_nearest(_a)
            if _h[0] is not None and _h[3] > 0.045:
                _dv = (_h[0] - _a) * (1.0 - 0.02 / _h[3])
                for _vi in _vids:
                    mb0.v[_vi] = tuple(Vector(mb0.v[_vi]) + _dv)
                _mv0[tuple(anchors0[_ai])] = tuple(_a + _dv); anchors0[_ai] = tuple(_a + _dv)
        pivot_samples[:] = [dict(smp, P0=_mv0.get(tuple(smp["P0"]), smp["P0"])) for smp in pivot_samples]
    _aspfork = p.get("species") == "trembling_aspen" and bool(sk.get("fork"))   # v2.7.9: forked aspens drop cards buried in thick wood (unforked aspens stay frozen)
    _dropped_thick = [drop_near_thick(mb0) if ((_BLFIX[0] or _aspfork) and not _willow) else 0]   # v2.9.0: strands hang from the limb undersides by design
    if _dropped_thick[0]:   # keep the pivot samples pointing at the same (surviving) faces
        pivot_samples[:] = [dict(smp, face=mb0._remap[smp["face"]]) for smp in pivot_samples if smp["face"] in mb0._remap]
    _rr = list(_ROOTS["rows"])   # v2.6.10: mesh root check (rows of the final LOD0 iteration)
    def _rsum(kind):
        g = [r for r in _rr if r[0] == kind]
        return {"roots": len(g), "outside_before_fix": sum(1 for r in g if r[1] > 0.0),
                "floating_before_fix": sum(1 for r in g if r[1] > r[2]), "max_gap_before_m": round(max([r[1] for r in g] or [0.0]), 4),
                "fixed": sum(1 for r in g if r[3])}
    _roots_chk = {"limb": _rsum("limb"), "twig": _rsum("twig"), "status": ("info" if _frozen269(p) else "pass" if (_ROOTS["on"] or not any(r[1] > 0.0 for r in _rr)) else "fail"),
                  "measured": "v2.6.10: signed distance of each LOD0 limb/twig tube root-ring centre to the bark mesh built before it "
                              "(trunk for limbs; trunk + limbs for twigs; > 0 = outside the wood, > root radius = floating). "
                              "Roots not inside get a short connector tube from max(0.01 m, 0.5 r) inside the nearest wood to the branch root (branch itself not moved, so cards stay attached)."}
    _bba_bad = [r for r in _rr if r[1] > max(0.02, r[2]) and not r[3]]   # v2.8.1: branch_base_attached
    _bba_chk = {"status": "fail" if _bba_bad else "pass", "roots": len(_rr), "floating_unbridged": len(_bba_bad),
                "max_gap_m": round(max([r[1] for r in _bba_bad] or [0.0]), 4), "bridged": sum(1 for r in _rr if r[3]),
                "tol": "max(0.02 m, root radius)",
                "measured": "v2.8.1: every LOD0 limb/twig tube base must sit on (or be bridged to) the wood it grows from; a base further than tol off its parent wood with no connector = floating branch"}
    _slope_shrunk = [shrink_to_slope(mb0, anchors0, sk.get("_anc_vids0", []))]
    _slope_drop = [drop_below_slope(mb0)]   # v2.6.10
    if _slope_drop[0]:
        pivot_samples[:] = [dict(smp, face=mb0._remap[smp["face"]]) for smp in pivot_samples if smp["face"] in mb0._remap]
    smooth_collars(mb0, n_trunk_v)
    _roots_chk["connectors"] = flush_connectors(mb0)   # v2.6.10: appended last (face indices of everything else unchanged)
    if sk.get("_forkB") or sk.get("_twig_geo"):   # v2.8.12: + twig-spray trees (inner sprays). v2.8.1: last pass on forked trees - LOD0 pivots still > 0.045 m off the final wood slide back onto it
        _bvhL = wood_bvh(mb0)
        for _ai, _vids in enumerate(sk.get("_anc_vids0", [])):
            if _ai >= len(anchors0):
                break
            _a = Vector(anchors0[_ai]); _h = _bvhL.find_nearest(_a)
            if _h[0] is not None and _h[3] > 0.045:
                _dv = (_h[0] - _a) * (1.0 - 0.02 / _h[3])
                for _vi in _vids:
                    mb0.v[_vi] = tuple(Vector(mb0.v[_vi]) + _dv)
                pivot_samples[:] = [dict(smp, P0=tuple(_a + _dv)) if tuple(smp["P0"]) == tuple(anchors0[_ai]) else smp for smp in pivot_samples]
                anchors0[_ai] = tuple(_a + _dv)
    if _SLIM[0] and mb0.ntris() > budget:   # v2.8.13: the card top-up overshot -> drop random leaf cards (seeded) back to the budget
        _over = mb0.ntris() - budget; _lids = [j for j, m_ in enumerate(mb0.mat) if m_ == 1]
        _rem = set(); _acc = 0
        for _oi in np.random.default_rng(seed + 4242).permutation(len(_lids)):
            _j = _lids[int(_oi)]; _rem.add(_j); _acc += len(mb0.f[_j]) - 2
            if _acc >= _over:
                break
        _keep = [j for j in range(len(mb0.f)) if j not in _rem]
        mb0._remap = {old: new for new, old in enumerate(_keep)}
        for _k in ("f", "uv", "mat", "smooth", "ln", "fax"):
            _L = getattr(mb0, _k); setattr(mb0, _k, [_L[j] for j in _keep])
        pivot_samples[:] = [dict(smp, face=mb0._remap[smp["face"]]) for smp in pivot_samples if smp["face"] in mb0._remap]
        _wood_info["trimmed_cards"] = len(_rem)
    _reangle_chk = {"status": "info", "note": "not a broadleaf tree (or CARD_REANGLE=0 / card_reangle=false)"}
    if _willow:
        _reangle_chk = {"status": "info", "note": "v2.9.0 weeping willow: strand cards keep their hang (no re-angle)"}
    if "broadleaf" in str(p["family"]) and not _willow and os.environ.get("CARD_REANGLE", "1") != "0" and p.get("card_reangle", True) is not False:   # v2.8.8e
        _tdist = p["_sp"].get("card_tilt_dist") if (sk.get("_twig_geo") and os.environ.get("CARD_TILT_DIST", "1") != "0") else None   # v2.8.11; v2.8.12 any twig-spray species
        _reangle_chk = card_reangle(mb0, int(p.get("seed", 0)), pivots={smp["face"]: smp["P0"] for smp in pivot_samples},
                                    vpivots={_vi: anchors0[_ai] for _ai, _vids in enumerate(sk.get("_anc_vids0", [])) if _ai < len(anchors0) for _vi in _vids}, dist=_tdist)
        _reangle_chk = {"status": _reangle_chk["status"], "lod0": _reangle_chk}
    _slope_chk = {"lod0": slope_clearance(mb0, float(p["flare_radius_m"]))}
    nrm_chk0 = bark_normals_check(mb0); cn_chk0 = card_normals_check(mb0)
    if _moss:   # v2.7.0: lower trunk -> own material + unique UV band (mb0 restored after to_object: checks see v2.6.12 data)
        _bf0, _buv0, moss_info["lod0"], _mt0 = moss_band(mb0, p, sk, 0, bark, moss_tex, p["texture_res"])
        moss_paths0 = write_set(pack, pid, "barkmoss", _mt0)
        m_moss0 = make_mat(f"{pid}_barkmoss|PN", moss_paths0)
        _sv0 = (list(mb0.mat), list(mb0.uv))
        for _fi in _bf0:
            mb0.mat[_fi] = 2; mb0.uv[_fi] = _buv0[_fi]
        lod0 = mb0.to_object(ELEMENT, [m_bark, m_leaf, m_moss0])
        mb0.mat, mb0.uv = _sv0
    else:
        lod0 = mb0.to_object(ELEMENT, [m_bark, m_leaf])
    _co0 = np.empty(len(lod0.data.vertices) * 3, np.float32); lod0.data.vertices.foreach_get("co", _co0); _co0 = _co0.reshape(-1, 3)
    if float(_co0[:, 2].min()) < -float(p["sink_m"]) - 1e-4:   # v2.6.8: last-resort guard, LOD0 never below the shared sink (as LOD1)
        _co0[:, 2] = np.maximum(_co0[:, 2], -float(p["sink_m"])); lod0.data.vertices.foreach_set("co", _co0.ravel()); lod0.data.update()
    cw_fix0 = card_winding_fix(lod0)
    _cwr = cw_fix0.pop("_remap", None)
    if _cwr is not None:   # v2.6.10 crash fix: deleted degenerate cards shift face indices; keep pivot samples on their faces
        pivot_samples[:] = [dict(smp, face=_cwr[smp["face"]]) for smp in pivot_samples if smp["face"] in _cwr]
    if p["family"] in _CONIFER_FAM:
        _cbz = float(sk["H"]) * max(0.03, float(p["_sp"].get("crown_base_frac", 0.1)))
        trunk_vis = trunk_visibility(mb0, sk, _cbz, 0.9 * float(sk["H"]), fail=(TRUNK_VIS_FAIL_FIR if p["family"] == "fir" else TRUNK_VIS_FAIL * (2.5 if p["family"] == "larch" else 1.0)), crown_w=p["crown_width_m"])
    else:
        trunk_vis = {"status": "n/a", "note": "conifers only"}

    # ---------- clump atlas baked from LOD0 spray cards ----------
    cam = setup_render(int(p["render_samples"]))
    lod0.hide_render = True
    _m_bake, _raw_paths = m_leaf, None
    if leaf.get("_alb_raw") is not None:   # v2.7.7: bake with the v2.7.5 leaf colours (Cycles' edge alpha depends on colour -> LOD1 shape)
        _raw_paths = write_set(pack, pid, "_leafraw_tmp", {"alb": leaf["_alb_raw"], "nrm": leaf["nrm"], "mga": leaf["mga"]})
        _m_bake = make_mat(f"{pid}_leafraw_tmp|TN", _raw_paths, alpha=True)
    if _willow:   # v2.9.0: LOD1 curtain-panel texture composited from the strand atlas (no Cycles bake)
        clump, _wcm = willow_curtain_clump(leaf, p, np.random.default_rng(seed + 5)); cpiv = (0.5, 1.0)
        _WILLOW[1]["_clump_alpha"] = clump["alpha"]   # v2.9.2: per-triangle opaque share of the LOD1 panels
    else:
        clump, cpiv = bake_clump(p, cam, _m_bake, shape_hex, side, pack, pid, np.random.default_rng(seed + 5))
    if _raw_paths is not None:   # temp bake inputs: release + remove (exporter's own temp files, like _clump.png)
        for _im in [i for i in bpy.data.images if any(str(Path(_fp_).name) in (i.filepath or "") for _fp_ in _raw_paths.values())]:
            bpy.data.images.remove(_im)
        bpy.data.materials.remove(_m_bake)
        for _fp_ in _raw_paths.values():
            Path(_fp_).unlink(missing_ok=True)
        _cm0 = clump["alpha"] > 0.5
        clump["alb"][..., :3] = np.where(_cm0[..., None], _leaf_hsv(clump["alb"][..., :3], *p["_sp"]["leaf_hsv"]), clump["alb"][..., :3])
    # v2.6.7: match the clump albedo mean to the LOD0 leaf albedo (top-down bake reads lighter than LOD0 cards)
    _la = leaf["alb"]; _lm = _la[..., 3] > 0.5; _cm = clump["alpha"] > 0.5
    if _lm.any() and _cm.any():
        _g = _la[..., :3][_lm].mean(0) / np.maximum(clump["alb"][..., :3][_cm].mean(0), 1e-3)
        clump["alb"][..., :3] = np.clip(clump["alb"][..., :3] * _g, 0.03, 1)
    lod0.hide_render = False
    clump_paths = write_set(pack, pid, "clump", clump)
    if p.get("debug_vflip_clump"):   # v2.6.1 test hook: deliberately v-flip the clump TGAs on disk
        for _fp in clump_paths.values():
            _a = load_tga(_fp); save_tga(_fp, np.ascontiguousarray(_a[::-1]))
        warnings.append("debug_vflip_clump: clump textures deliberately v-flipped (test only)")
    m_clump = make_mat(f"{pid}_clump|TN", clump_paths, alpha=True)
    shape_clump = card_shape(clump["alpha"], cpiv, "bottom", quad=True)   # v2.6.7: intact quad cards

    # ---------- LOD1: clump cards on the main limb paths + simpler trunk ----------
    t1 = int(_budget_l1 * p["lod_ratios"][1])
    def _l1_build(mb1, k, m=1.0):   # v2.8.15: LOD1 build as a function so the LOD1 match can try clump sizes (k) before the real build
        if _palm:
            import fan_palm
            info = fan_palm.fill(mb1, p, 1, Vector)
            sk["_anc_vids1"] = info["anchor_ids"]
            return info["f_trunk"], info["cards"], info["anchors"]
        if _willow:   # v2.9.0: LOD1 trunk + 3-sided secondaries + the first (priority) LOD0 chains as wide curtain panels
            build_trunk(mb1, p, sk, R, 1)
            f_t1 = len(mb1.f)
            willow_limb_tubes_lod1(mb1, limbs)
            if use_atlas:
                atlas_uvs(mb1, f_t1, len(mb1.f), p)
            anc = []; sk["_anc_vids1"] = []
            _nC = int(_wcm["grid"][0])
            _cuv = lambda uv, tile, _nC=_nC: ((tile % _nC + uv[0]) / _nC, uv[1])
            _cov0 = float(np.mean([(t_ > 0.5).mean() for t_ in atlas_tiles(leaf["alpha"], _ATLAS[0])]))
            _ext = _wst0.get("_ext_plans", []) if WILLOW_L1_EXT else []   # v2.9.1: LOD0's outermost chains first (LOD1 crown width = LOD0)
            _l1plans = [_wplans[i] for i in _ext] + [pl for i, pl in enumerate(_wplans) if i not in set(_ext)]
            st1, _ = place_willow_strands(mb1, _l1plans, max(0, t1 - mb1.ntris() - 4), 1, anc, "_anc_vids1", sk, _nC, float(_wcm["tile_aspect"]), 1,
                                          _cuv, _wcard1, wscale=WILLOW_L1_WSCALE, v0=0.004, ref_m=_wcard0, yaw_k=0.5,
                                          area_cap=_wst0["card_area_m2"] * _cov0 * WILLOW_L1_AREA, cov=float(np.mean(_wcm["coverage"])), n_cols=_nC,
                                          piv_v=_piv_v, honor=_piv_honor, piv_u=_piv_u)
            _WILLOW[1]["lod1_strands"] = st1
            return f_t1, st1["cards"], anc
        build_trunk(mb1, p, sk, R, 1)
        f_t1 = len(mb1.f)
        build_limb_tubes(mb1, limbs, 1)  # snag spikes only
        if use_atlas:
            atlas_uvs(mb1, f_t1, len(mb1.f), p)
        paths1 = [dict(l, area=l["area"] / 0.4 * fm) if l["tube"] else dict(l, area=l["area"] * fm) for l in limbs if not l.get("twig") and not l.get("snag")]
        if p["_sp"].get("lod1_twigs"):   # v2.6.7 oak: LOD1 clumps spread over the twig paths too (LOD0 silhouette, no big slabs)
            paths1 = [dict(l, area=l["area"] * fm) for l in limbs if not l.get("snag") and ((l.get("twig") and (l.get("_tring") or p["_sp"].get("card_clear"))) or (not l["tube"] and not l.get("twig")))] + \
                     [dict(l, area=l["area"] * fm * 0.3) for l in limbs if l["tube"] and not l.get("twig") and not l.get("snag")]
        if p["_sp"].get("lod1_twigs"):   # v2.6.7b: never more paths than the LOD1 card budget (each path takes >= 1 card)
            _nmax = max(8, (t1 - mb1.ntris()) // (len(shape_clump[0]) - 2))
            if len(paths1) > _nmax:
                paths1 = sorted(paths1, key=lambda l: -l["area"])[:_nmax]
        if m < 0.999:   # v2.8.15 LOD1 match: fewer clumps -> also fewer paths (oak puts one clump on nearly every twig path)
            paths1 = sorted(paths1, key=lambda l: -l["area"])[:max(8, int(round(len(paths1) * m)))]
        left1 = max(4 * len(paths1), t1 - mb1.ntris())
        anc = []
        nc1, _, _ = place_cards(mb1, paths1, sk, shape_clump, "bottom", max(len(paths1), int(left1 // (len(shape_clump[0]) - 2) * m)),
                                np.random.default_rng(seed + 99), 1, float(p["_sp"].get("lod1_size", 1.0)) * k, lod=1,
                                cap=0.9 * (math.sqrt(fm) if fm > 1 else 1.0) * max(1.0, k), anchors=anc)
        return f_t1, nc1, anc
    _l1k = 1.0; _l1m = 1.0; lod1_match = {"status": "info", "on": False}
    if LOD1_MATCH and _twig_geo and WOOD_V2813 and WOOD_V2815:   # v2.8.15: match LOD1 coverage to LOD0 (no pop at the switch)
        _lm_t = time.time()
        try:
            _b0 = bounds(lod0); _H = float(_b0[1][2]); _R = float(max(abs(_b0[0][0]), abs(_b0[0][1]), _b0[1][0], _b0[1][1]))
            _alb0 = [leaf_paths["alb"] if "_leaf" in (s.material.name if s.material else "") else None for s in lod0.material_slots]
            _r0 = _lm_measure(lod0, _alb0, _H, _R, "l0")
            _c0 = 0.5 * (_r0["side"] + _r0["top"])
            _tries = []; _k = 1.0; _m = 1.0
            for _it in range(5):
                _mbt = MB(); _, _, _anct = _l1_build(_mbt, _k, _m)
                _bvt = wood_bvh(mb0)
                for _ai, _vids in enumerate(sk.get("_anc_vids1", [])):   # same pivot snap + re-angle + near-thick drop as the real LOD1
                    _a = Vector(_anct[_ai]); _h = _bvt.find_nearest(_a)
                    if _h[0] is not None and _h[3] > 0.05:
                        _dv = (_h[0] - _a) * (1.0 - 0.02 / _h[3])
                        for _vi in _vids:
                            _mbt.v[_vi] = tuple(Vector(_mbt.v[_vi]) + _dv)
                        _anct[_ai] = tuple(_a + _dv)
                if _reangle_chk.get("lod0"):
                    card_reangle(_mbt, int(p.get("seed", 0)) + 1, vpivots={_vi: _anct[_ai] for _ai, _vids in enumerate(sk.get("_anc_vids1", [])) if _ai < len(_anct) for _vi in _vids}, dist=_tdist)
                if _BLFIX[0] or _aspfork:
                    drop_near_thick(_mbt)
                sk.pop("_anc_vids1", None)
                _obt = _mbt.to_object(ELEMENT + "_l1try", [m_bark, m_clump])
                _r1 = _lm_measure(_obt, [clump_paths["alb"] if "_clump" in (s.material.name if s.material else "") else None for s in _obt.material_slots], _H, _R, f"l1_{_it}")
                _me = _obt.data; bpy.data.objects.remove(_obt, do_unlink=True); bpy.data.meshes.remove(_me)
                _c1 = 0.5 * (_r1["side"] + _r1["top"]); _err = abs(_r1["side"] - _r0["side"]) + abs(_r1["top"] - _r0["top"])
                _tries.append({"k": round(_k, 3), "m": round(_m, 3), "side": round(_r1["side"], 1), "top": round(_r1["top"], 1), "err": round(_err, 1), "iou": _lm_iou(_r0, _r1)})
                if _err < 3.0:
                    break
                # coverage ~ 1 - exp(-a * area); card area ~ k^2 -> k' = k * sqrt(ln(1-c0) / ln(1-c1))
                _q = math.log(max(1e-3, 1 - min(_c0, 99.5) / 100)) / math.log(max(1e-3, 1 - min(max(_c1, 0.5), 99.5) / 100))
                _a = (_k * _k * _m) * max(0.05, _q) ** (1.0 if _it == 0 else 0.85)   # card area x count (k^2 m)
                _a = min(9.0, max(0.024, _a))
                _kn, _mn = (min(3.0, math.sqrt(_a)), 1.0) if _a >= 0.16 else (0.4, max(0.15, _a / 0.16))   # shrink cards to 0.4x, then use fewer clumps
                if abs(_kn - _k) < 0.02 and abs(_mn - _m) < 0.02:
                    break
                _k, _m = _kn, _mn
            _best = min(_tries, key=lambda t: t["err"]); _l1k = float(_best["k"]); _l1m = float(_best["m"])
            lod1_match = {"status": "info", "on": True, "k": _l1k, "m": _l1m, "lod0": {"side": round(_r0["side"], 1), "top": round(_r0["top"], 1)},
                          "tries": _tries, "_r0": _r0, "_H": _H, "_R": _R}
        except Exception as _e:   # never block an export on the match pass
            lod1_match = {"status": "warn", "on": False, "error": f"{type(_e).__name__}: {_e}"}
            warnings.append(f"lod1_match skipped: {_e}")
        lod1_match["seconds"] = round(time.time() - _lm_t, 1)
    mb1 = MB()
    f_trunk1, nc1, anchors1 = _l1_build(mb1, _l1k, _l1m)
    # v2.5.2 foliage attachment: LOD0 against its own wood; LOD1 (trunk + clump cards, no limb tubes) against the
    # shared skeleton's wood (= LOD0 wood, measured before the LOD1 top z-remap)
    _bvh0 = wood_bvh(mb0)
    _snap1 = 0
    for _ai, _vids in enumerate(sk.get("_anc_vids1", [])):   # v2.6.9: LOD1 clump pivots that drifted > 0.05 m off the shared wood slide back onto it
        _a = Vector(anchors1[_ai]); _h = _bvh0.find_nearest(_a)
        if _h[0] is not None and _h[3] > 0.05:
            _dv = (_h[0] - _a) * (1.0 - 0.02 / _h[3])
            for _vi in _vids:
                mb1.v[_vi] = tuple(Vector(mb1.v[_vi]) + _dv)
            anchors1[_ai] = tuple(_a + _dv); _snap1 += 1
    fa0 = foliage_attach(anchors0, _bvh0); fa1 = foliage_attach(anchors1, _bvh0)
    _fmax = max(v for v in (fa0["max_gap_m"], fa1["max_gap_m"], 0.0) if v is not None)
    foliage_attached = {"status": "pass" if fa0["floating_count"] + fa1["floating_count"] == 0 else "fail",
                        "max_gap_m": round(_fmax, 4), "floating_count": fa0["floating_count"] + fa1["floating_count"],
                        "tol_m": 0.05, "lod0": fa0, "lod1": fa1,
                        "measured": "card attach point (pivot) to nearest bark surface; LOD1 vs the shared skeleton wood"}
    if foliage_attached["status"] == "fail":
        foliage_attached["reason"] = f"{foliage_attached['floating_count']} cards > 0.05 m off wood (max {_fmax:.3f} m)"
    if _reangle_chk.get("lod0"):   # v2.8.8f: LOD1 clump cards get the same 15-30 deg re-angle (about their anchors)
        _reangle_chk["lod1"] = card_reangle(mb1, int(p.get("seed", 0)) + 1,
                                            vpivots={_vi: anchors1[_ai] for _ai, _vids in enumerate(sk.get("_anc_vids1", [])) if _ai < len(anchors1) for _vi in _vids}, dist=_tdist)
    _dropped_thick.append(drop_near_thick(mb1) if ((_BLFIX[0] or _aspfork) and not _willow) else 0)
    if _willow and WILLOW_L1_EXT:   # v2.9.1 stretch + v2.9.5 radial clamp (after the pivot snap + re-angle, before the slope pass)
        _WILLOW[1].setdefault("lod1_strands", {})["extent_fit"] = willow_l1_extent_fit(mb0, mb1, sk.get("_anc_vids1", []), anchors1)
    _slope_shrunk.append(shrink_to_slope(mb1, anchors1, sk.get("_anc_vids1", []))); _slope_drop.append(drop_below_slope(mb1)); _slope_chk["lod1"] = slope_clearance(mb1, float(p["flare_radius_m"]))   # v2.6.10
    _sc_bad = [k for k in ("lod0", "lod1") if (_slope_chk[k]["bury_30_m"] > 0 or (_slope_chk[k]["foliage_z_min_m"] or 9) < FOLIAGE_FLOOR - 1e-3)]
    slope_chk = dict(_slope_chk, dropped_faces=_slope_drop, shrunk_cards=_slope_shrunk, wood_hang_m=round(_SLOPE[2], 3), slope_fit=bool(_SLOPE[0]), frozen_fir_refit=bool(p.get("_slope_refit")), flare_radius_m=float(p["flare_radius_m"]),
                     status=("fail" if _sc_bad else "pass") if p["family"] in _CONIFER_FAM else "info",
                     measured="v2.6.10: terrain plane through the uphill root-flare edge, z=(u.xy+flare_r)*tan(slope), 72 azimuths; "
                              "bury = max depth of any foliage vertex under it; conifers must have bury_30 = 0 and foliage z_min >= 0.5 m "
                              "(broadleaf: info only)")
    _nt0 = leaf_near_thick(mb0); _nt1 = leaf_near_thick(mb1)
    leaf_clear = {"status": "pass" if _nt0["near_thick"] + _nt1["near_thick"] == 0 else "warn", "lod0": _nt0, "lod1": _nt1,
                  "dropped_cards_v269": _dropped_thick,
                  "measured": "v2.6.6: leaf/clump faces with a vertex within 0.05 m of thick wood (trunk/leader/limb bark "
                              "> 0.04 m from its axis); warn only"}
    _cap1 = 0   # step-B: hard LOD1 cap - drop trailing clump cards until LOD1 <= its budget (0.1.5 QA saw 2002)
    mb1._skip = getattr(mb1, "_skip", set())
    _fi1 = len(mb1.f) - 1
    while mb1.ntris() > t1 and _fi1 >= 0:
        if mb1.mat[_fi1] == 1 and _fi1 not in mb1._skip:
            mb1._skip.add(_fi1); _cap1 += 1
        _fi1 -= 1
    p["_lod1_capped_cards"] = _cap1
    nrm_chk1 = bark_normals_check(mb1); cn_chk1 = card_normals_check(mb1)
    if _moss:   # v2.7.0: LOD1 gets its own (half-res) band bake matching its own bark UVs at the seam
        _bf1, _buv1, moss_info["lod1"], _mt1 = moss_band(mb1, p, sk, 1, bark, moss_tex, p["texture_res"])
        moss_paths1 = write_set(pack, pid, "barkmoss_lod1", _mt1)
        m_moss1 = make_mat(f"{pid}_barkmoss_lod1|PN", moss_paths1)
        _sv1 = (list(mb1.mat), list(mb1.uv))
        for _fi in _bf1:
            mb1.mat[_fi] = 2; mb1.uv[_fi] = _buv1[_fi]
        lod1 = mb1.to_object(ELEMENT + "_tmp1", [m_bark, m_clump, m_moss1])
        mb1.mat, mb1.uv = _sv1
    else:
        lod1 = mb1.to_object(ELEMENT + "_tmp1", [m_bark, m_clump])

    b0min, b0max = bounds(lod0)
    # LOD1 clump cards are flat-topped wedges, so the LOD1 apex drifts from LOD0 (+-1 m). Remap the
    # upper 40% of LOD1 in Z (smooth, monotonic, trunk and clumps together) so the tops match exactly.
    _b1min, _b1max = bounds(lod1)
    if float(_b1min[2]) < -float(p["sink_m"]) - 1e-4:   # v2.6.7b: low LOD1 clumps (young cones) never dip below the shared sink
        _co = np.empty(len(lod1.data.vertices) * 3, np.float32); lod1.data.vertices.foreach_get("co", _co)
        _co = _co.reshape(-1, 3); _co[:, 2] = np.maximum(_co[:, 2], -float(p["sink_m"]))
        lod1.data.vertices.foreach_set("co", _co.ravel()); lod1.data.update()
        _b1min, _b1max = bounds(lod1)
    top0, top1 = float(b0max[2]), float(_b1max[2])
    lod1_height_fix = {"lod1_top_before_m": round(top1, 4)}
    if top1 > 0 and abs(top1 - top0) > 1e-4:
        z0 = 0.6 * min(top0, top1)
        k = (top0 - z0) / max(1e-6, top1 - z0)
        co = np.empty(len(lod1.data.vertices) * 3, np.float32); lod1.data.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3); hi = co[:, 2] > z0
        co[hi, 2] = z0 + (co[hi, 2] - z0) * k
        lod1.data.vertices.foreach_set("co", co.ravel()); lod1.data.update()
        lod1_height_fix["z_remap"] = {"above_m": round(z0, 3), "scale": round(float(k), 4)}
    cw_fix1 = card_winding_fix(lod1); cw_fix1.pop("_remap", None)
    _bl0 = bounds(lod0); _bl1 = bounds(lod1)
    _w0 = float(np.mean(_bl0[1][:2] - _bl0[0][:2])); _w1 = float(np.mean(_bl1[1][:2] - _bl1[0][:2]))
    _w1fix = None
    if _twig_geo and _w1 < 0.85 * _w0 and os.environ.get("LOD1_WIDEN", "1") != "0":   # v2.8.12: big LOD0 twig cards on small trees
        _f = min(1.45, 0.95 * _w0 / max(_w1, 1e-6))   # -> LOD1 clump layer spread out to ~95% of the LOD0 width (LOD1 has no limb wood)
        _co = np.empty(len(lod1.data.vertices) * 3, np.float32); lod1.data.vertices.foreach_get("co", _co); _co = _co.reshape(-1, 3)
        _cl = set()
        for _pg in lod1.data.polygons:
            if _pg.material_index == 1:
                _cl.update(_pg.vertices)
        _ix = np.array(sorted(_cl), int)
        if len(_ix):
            _cx = 0.5 * (_bl1[0][:2] + _bl1[1][:2])
            _co[_ix, :2] = _cx + (_co[_ix, :2] - _cx) * _f
            lod1.data.vertices.foreach_set("co", _co.ravel()); lod1.data.update()
            _w1o = _w1; _bl1 = bounds(lod1); _w1 = float(np.mean(_bl1[1][:2] - _bl1[0][:2]))
            _w1fix = {"scale_xy": round(float(_f), 3), "lod1_w_before_m": round(_w1o, 3), "clump_verts": int(len(_ix))}
    lod1_width = {"lod0_w_m": round(_w0, 3), "lod1_w_m": round(_w1, 3), "ratio": round(_w1 / max(_w0, 1e-6), 3), "min": 0.85,
                  "status": "pass" if _w1 >= 0.85 * _w0 else "warn", **({"widened": _w1fix} if _w1fix else {}),
                  "measured": "v2.6.9: mean X/Y bbox span of LOD1 vs LOD0 (whole mesh)"}
    if lod1_match.get("on"):   # v2.8.15: final LOD1 vs LOD0 coverage + lit leaf tone; clump albedo gain so the tone matches
        _lm_t = time.time()
        try:
            _r0 = lod1_match.pop("_r0"); _H = lod1_match.pop("_H"); _R = lod1_match.pop("_R")
            _r0t = _lm_measure(lod0, [leaf_paths["alb"] if "_leaf" in (s.material.name if s.material else "") else None for s in lod0.material_slots], _H, _R, "l0t", tone=True)
            _alb1 = [clump_paths["alb"] if "_clump" in (s.material.name if s.material else "") else None for s in lod1.material_slots]
            _r1 = _lm_measure(lod1, _alb1, _H, _R, "l1f", tone=True)
            _fin = {"side": round(_r1["side"], 1), "top": round(_r1["top"], 1), "iou": _lm_iou(_r0t, _r1),
                    "lum0": round(_r0t["lum"], 1) if _r0t.get("lum") else None, "lum1": round(_r1["lum"], 1) if _r1.get("lum") else None}
            if _r0t.get("lum") and _r1.get("lum") and LOD1_TONE_MATCH:
                _g = float(np.clip(_r0t["lum"] / _r1["lum"], 0.6, 1.6))
                if abs(_g - 1.0) > 0.02:
                    _cm = clump["alpha"] > 0.5
                    clump["alb"][..., :3] = np.where(_cm[..., None], np.clip(clump["alb"][..., :3] * _g, 0.0, 1.0), clump["alb"][..., :3])
                    clump_paths = write_set(pack, pid, "clump", clump)
                    for _im in bpy.data.images:
                        if _im.filepath and Path(bpy.path.abspath(_im.filepath)).name in {Path(str(v_)).name for v_ in clump_paths.values()}:
                            _im.reload()
                    _r1b = _lm_measure(lod1, _alb1, _H, _R, "l1g", tone=True)
                    _fin.update(tone_gain=round(_g, 3), lum1_after=round(_r1b["lum"], 1) if _r1b.get("lum") else None)
            lod1_match["final"] = _fin
            lod1_match["lod0"].update(lum=_fin["lum0"])
            _ds = abs(_fin["side"] - lod1_match["lod0"]["side"]); _dt = abs(_fin["top"] - lod1_match["lod0"]["top"])
            _dl = abs((_fin.get("lum1_after") or _fin["lum1"] or 0) - (_fin["lum0"] or 0))
            lod1_match["status"] = "pass" if (_ds <= LOD1_MATCH_TOL and _dt <= LOD1_MATCH_TOL and _dl <= 6.0) else "warn"
            lod1_match["tol"] = {"cov_pts": LOD1_MATCH_TOL, "lum": 6.0}
        except Exception as _e:
            lod1_match.update(status="warn", final_error=f"{type(_e).__name__}: {_e}")
        lod1_match.pop("_r0", None); lod1_match.pop("_H", None); lod1_match.pop("_R", None)
        lod1_match["seconds"] = round(lod1_match.get("seconds", 0) + time.time() - _lm_t, 1)
        lod1_match["measured"] = ("v2.8.15: Cycles ortho masks at %d px, leaf alpha cut at 0.5 (TF3 cutout): leaf px / crown silhouette, top + 4 side yaws; "
                                  "tone = mean lit leaf luminance (sun 50 deg, sky 0.9), side 0 + top; k = LOD1 clump size factor" % LOD1_MATCH_RES)
    cw_chk = {"lod0": card_winding_check(lod0), "lod1": card_winding_check(lod1), "fix": {"lod0": cw_fix0, "lod1": cw_fix1}}
    for _nm, _ob, _fx_ in (("lod0", lod0, cw_fix0), ("lod1", lod1, cw_fix1)):   # v2.6.11: the v2.6.7 check ran on the builder mesh
        if _fx_["bent"] or _fx_["degenerate_removed"]:                           # BEFORE the winding fix (bent/deleted cards counted
            _pre = cn_chk0 if _nm == "lod0" else cn_chk1                          # as flipped); re-measure the shipped mesh
            _new = dict(card_normals_check_ob(_ob), pre_fix=_pre)
            if _nm == "lod0":
                cn_chk0 = _new
            else:
                cn_chk1 = _new
    cw_chk["status"] = "pass" if cw_chk["lod0"]["ok"] and cw_chk["lod1"]["ok"] else "fail"
    cw_chk["measured"] = "v2.6.9: final meshes, every leaf/clump face: area > 1e-7 m2 and cos(winding normal, stored corner normal) >= 0.25; v2.6.12: collinear slivers (area < 1e-3 x longest edge^2, zero coverage) skipped and counted"
    sink = float(p["sink_m"])
    H = sk["H"]

    # ---------- renders: impostor + previews ----------
    lod1.hide_render = True
    zc_full = (b0min[2] + b0max[2]) / 2
    # v2.6.7: impostor camera + LOD2 billboards centred on LOD0's XY bbox centre (leaning/asymmetric crowns),
    # so every LOD shares the bbox centre; origin (trunk at 0,0, z=0) and sink unchanged
    _cxy = ((float(b0min[0]) + float(b0max[0])) / 2, (float(b0min[1]) + float(b0max[1])) / 2)
    span_xy = float(max(b0max[0] - b0min[0], b0max[1] - b0min[1])) * 1.0
    _ib = build_impostor(cam, p, float(sk["H"]), float(sk.get("live_top_m", b0max[2])), b0min, b0max, sink, pack, pid,
                         leaf_paths["alb"], warnings, zc_full, _cxy, span_xy)
    res, imp_top, wv, wq, scale, cam_bot = _ib["res"], _ib["imp_top"], _ib["wv"], _ib["wq"], _ib["scale"], _ib["cam_bot"]
    imp_paths, m_imp, lod2, imp_stats = _ib["imp_paths"], _ib["m_imp"], _ib["lod2"], _ib["imp_stats"]

    # previews (LOD0)
    # v2.8.8d: LOD2 (crossed billboards + the v2.8.8 horizontal top card at crown_base + 40% of the live crown)
    # stays render-hidden for the LOD0 previews; it was left visible, so the top card showed in
    # preview_34_colour as a flat dark disc at ~half height. The LOD0 mesh itself never contained it.
    lod2.hide_render = True
    previews = {}
    if p.get("previews", True):
        pr = int(p["preview_res"])
        pscale = max(b0max[2] - b0min[2], span_xy) * 1.05
        for nm, az in (("front", 0), ("side", 90)):
            arr = render_view(cam, pack / f"_prev_{nm}.png", pr, pr, az, zc_full, ortho_scale=pscale)
            sil = np.where(arr[..., 3:4] > 0.5, 0.0, 1.0) * np.ones((1, 1, 3))
            fp = pack / f"preview_{nm}_silhouette.png"
            save_png(fp, np.dstack([sil, np.ones(sil.shape[:2])]))
            (pack / f"_prev_{nm}.png").unlink(missing_ok=True)
            previews[nm] = fp.name
            previews[nm + "_fill_pct"] = round(float((arr[..., 3] > 0.5).mean() * 100), 2)
            silm = arr[..., 3] > 0.5
            cols = ((np.arange(pr) + 0.5) / pr - 0.5) * pscale
            zz = zc_full + pscale / 2 - (np.arange(pr) + 0.5) / pr * pscale
            Xg, Zg = np.meshgrid(cols, zz)
            cbz = p["crown_base"] * H
            tz = (Zg - cbz) / (sk["live_top_m"] - cbz)
            cone = (tz >= 0) & (tz <= 1) & (np.abs(Xg) <= 0.5 * float(p["crown_width_m"]) * (1 - tz))
            midup = cone & (tz >= 0.35) & (tz <= 0.9)
            previews[nm + "_cone_fill_pct"] = round(float((silm & cone).sum() / max(1, cone.sum()) * 100), 2)
            previews[nm + "_mid_upper_cone_fill_pct"] = round(float((silm & midup).sum() / max(1, midup.sum()) * 100), 2)
        dist = (b0max[2] - b0min[2]) * 1.55
        arr = render_view(cam, pack / "preview_34_colour.png", pr, pr, 45, zc_full * 0.95, persp_dist=dist,
                          elev_deg=8, transparent=False)
        previews["colour_34"] = "preview_34_colour.png"
        # LOD2 front silhouette for comparison
        lod0.hide_render = True
        lod2.hide_render = False
        arr = render_view(cam, pack / "_prev_l2.png", pr, pr, 0, zc_full, ortho_scale=pscale)
        lod2.hide_render = True
        save_png(pack / "preview_lod2_front_silhouette.png",
                 np.dstack([np.where(arr[..., 3:4] > 0.5, 0.0, 1.0) * np.ones((1, 1, 3)), np.ones(arr.shape[:2])]))
        (pack / "_prev_l2.png").unlink(missing_ok=True)
        lod0.hide_render = False
        previews["lod2_front"] = "preview_lod2_front_silhouette.png"
    lod2.hide_render = False   # v2.8.8d: restore (render-visibility only; FBX export unaffected)

    # ---------- checks ----------
    srng = np.random.default_rng(1234)
    black_bark = black_pct(bark_paths["alb"], uv_samples(lod0, 0, srng), False)
    black_leaf = black_pct(leaf_paths["alb"], uv_samples(lod0, 1, srng), True)
    black_clump = black_pct(clump_paths["alb"], uv_samples(lod1, 1, srng), True)
    black_imp = black_pct(imp_paths["alb"], uv_samples(lod2, 0, srng, per_tri=400), True)
    leaf_mask = raster_uv(mesh_uv_tris(lod0, 1))
    clump_mask = raster_uv(mesh_uv_tris(lod1, 1))
    me = lod0.data; me.calc_loop_triangles()
    V = np.array([v.co[:] for v in me.vertices]); T = np.array([t.vertices[:] for t in me.loop_triangles])
    ptris = []
    for k, az in enumerate((0, 60, 120)):
        aa = math.radians(az)
        xx = (V[:, 0] - _cxy[0]) * math.cos(aa) + (V[:, 1] - _cxy[1]) * math.sin(aa)
        uvv = np.stack([(k * wv + (xx / wq + 0.5) * wv) / res, (V[:, 2] - cam_bot) / scale], 1)
        ptris.append(uvv[T])
    if imp_top:   # v2.8.8: LOD0 seen from above -> top square of column 3
        _tsq = span_xy * 1.04
        uvt = np.stack([(3 * wv + ((V[:, 0] - _cxy[0]) / _tsq + 0.5) * wv) / res,
                        1.0 - wv / res + ((V[:, 1] - _cxy[1]) / _tsq + 0.5) * wv / res], 1)
        ptris.append(uvt[T])
    imp_mask = raster_uv(np.concatenate(ptris))
    vflip = {}
    vflip.update(orientation_checks(bark_paths, None, False, "bark"))
    for _k, _pks in (("nrm", ("branch_texture_nrm", "bark_texture_nrm")), ("mga", ("branch_texture_mga", "bark_texture_mga"))):
        if any(p.get(_x) for _x in _pks) and _k in bark_paths:  # user maps: no albedo-derived structure to correlate against
            _n = Path(bark_paths[_k]).name
            vflip[_n] = {"status": "n/a", "reason": "n/a - user-supplied map; rows read top-down for TGA and PNG alike, "
                         "but its structure needn't match the albedo, so correlation can't prove orientation",
                         "prior": vflip.get(_n)}
    _strand = bool(_willow and isinstance(_ATLAS[0], dict) and _ATLAS[0].get("kind") == "willow_strand")
    vflip.update(orientation_checks(leaf_paths, leaf_mask, True, "leaf", strand=_strand))
    vflip.update(orientation_checks(clump_paths, clump_mask, True, "clump", strand=_strand))
    vflip.update(orientation_checks(imp_paths, imp_mask, True, "impostor"))
    vflip_note = ("TGAs read back from disk (load_tga honours the origin bit). Cutout albedo: fraction of alpha>0.5 "
                  "inside the UV islands rasterised from the mesh (leaf: LOD0, clump: LOD1, impostor: LOD0 geometry "
                  "projected into each billboard column) must be >=0.90 and beat the v-flipped image by >=0.05. "
                  "nrm (G vs d/dv) and mga (AO) are correlated with the albedo/alpha structure, as written vs flipped "
                  "(>=0.3 and margin >=0.1). Full-coverage bark albedo and constant maps are n/a.")
    if _strand:   # v2.9.5: empty strand tiles + a ground-shortened card. Upright-but-under-0.90 is a warn, not a fail.
        vflip_note += (" Willow pendulous-strand leaf and clump albedo fail only when the v-flipped image fits clearly "
                       "better (if_vflipped - as_written >= 0.05); a weak upright score is a warn.")

    # ---------- leaf pivot verification on the real Blender mesh ----------
    uvl = me.uv_layers[0].data
    limg = load_tga(leaf_paths["alb"])
    hh, ww = limg.shape[:2]
    hits, cvs, uvs_ = 0, [], []
    _pv_bad, _pv_n = [], 0   # v2.7.6: per-card pivot report over every LOD0 card
    _a_cv_all = None
    _pv_only_x = bool(pivot_samples) and all(s_.get("x") for s_ in pivot_samples)
    for smp in pivot_samples:
        if not (0 <= smp["face"] < len(me.polygons)):
            continue
        if smp.get("x"):
            poly = me.polygons[smp["face"]]; li = list(poly.loop_indices)
            Pp = [me.vertices[me.loops[l].vertex_index].co.copy() for l in li]; Uu = [uvl[l].uv.copy() for l in li]
            e1, e2, dd = Pp[1] - Pp[0], Pp[2] - Pp[0], Vector(smp["P0"]) - Pp[0]
            m11, m12, m22 = e1.dot(e1), e1.dot(e2), e2.dot(e2); det = m11 * m22 - m12 * m12
            if abs(det) < 1e-12:
                continue
            b1, b2 = dd.dot(e1), dd.dot(e2)
            al = (m22 * b1 - m12 * b2) / det; be = (m11 * b2 - m12 * b1) / det
            uvp = Uu[0] + (Uu[1] - Uu[0]) * al + (Uu[2] - Uu[0]) * be
            col = int(np.clip(uvp.x * ww, 0, ww - 1)); row = int(np.clip((1 - uvp.y) * hh, 0, hh - 1)); r = max(3, hh // 100)
            _pv_n += 1
            _op = limg[max(0, row - r):row + r + 1, max(0, col - r):col + r + 1, 3].max() > 127
            _lu, _lv = atlas_local(uvp.x, uvp.y)   # v2.8.9: growth coord inside the card's own atlas tile
            _cv1 = float(to_canon(np.array(_lu), np.array(1 - _lv), side)[1])
            if _a_cv_all is None:
                _ua = atlas_union(limg[..., 3]); _uh, _uw = _ua.shape
                _a_cv_all = float(to_canon(*np.meshgrid((np.arange(_uw) + .5) / _uw, (np.arange(_uh) + .5) / _uh), side)[1][_ua > 127].min())
            _off = abs((Vector(smp["P0"]) - Pp[0]).dot(e1.cross(e2).normalized())) if e1.cross(e2).length > 1e-12 else 0.0
            if (not _op) or _cv1 - _a_cv_all > 0.20 or _off > 0.02:
                _pv_bad.append({"face": int(smp["face"]), "k": smp.get("k"), "s": smp.get("s"), "twig": smp.get("twig"),
                                "opaque": bool(_op), "growth_coord": round(_cv1, 3), "off_plane_m": round(float(_off), 4)})
            if not _pv_only_x:   # v2.8.1: when every plain clump sample was dropped (thick-wood clearance), the per-card pivots feed the main check
                continue
        poly = me.polygons[smp["face"]]
        li = list(poly.loop_indices)
        Pp = [me.vertices[me.loops[l].vertex_index].co.copy() for l in li]
        Uu = [uvl[l].uv.copy() for l in li]
        e1, e2, dd = Pp[1] - Pp[0], Pp[2] - Pp[0], Vector(smp["P0"]) - Pp[0]
        m11, m12, m22 = e1.dot(e1), e1.dot(e2), e2.dot(e2)
        det = m11 * m22 - m12 * m12
        if abs(det) < 1e-12:
            continue
        b1, b2 = dd.dot(e1), dd.dot(e2)
        al = (m22 * b1 - m12 * b2) / det; be = (m11 * b2 - m12 * b1) / det
        uvp = Uu[0] + (Uu[1] - Uu[0]) * al + (Uu[2] - Uu[0]) * be
        uvs_.append((uvp.x, uvp.y))
        col = int(np.clip(uvp.x * ww, 0, ww - 1)); row = int(np.clip((1 - uvp.y) * hh, 0, hh - 1))
        r = max(3, hh // 100)
        if limg[max(0, row - r):row + r + 1, max(0, col - r):col + r + 1, 3].max() > 127:
            hits += 1
        _lu, _lv = atlas_local(uvp.x, uvp.y)   # v2.8.9
        cvs.append(float(to_canon(np.array(_lu), np.array(1 - _lv), side)[1]))
    _ua = atlas_union(limg[..., 3]); _uh, _uw = _ua.shape
    a_cv = to_canon(*np.meshgrid((np.arange(_uw) + .5) / _uw, (np.arange(_uh) + .5) / _uh), side)[1][_ua > 127]
    pivot_check = {
        "cards_checked": len(uvs_),
        "attach_uv_mean_vup": [round(float(np.mean([u[0] for u in uvs_])), 4), round(float(np.mean([u[1] for u in uvs_])), 4)] if uvs_ else None,
        "alpha_at_attach_frac": round(hits / max(1, len(uvs_)), 3),
        "attach_growth_coord": round(float(np.mean(cvs)), 4) if cvs else None,
        "alpha_growth_range": [round(float(a_cv.min()), 4), round(float(a_cv.max()), 4)] if a_cv.size else None,
    }
    pivot_check["at_stem_end"] = bool(uvs_ and pivot_check["alpha_at_attach_frac"] >= 0.9
                                      and pivot_check["attach_growth_coord"] <= pivot_check["alpha_growth_range"][0] + 0.05)
    pivot_check.update(pivot_tolerance(pivot_check))
    pivot_check["all_cards"] = {"checked": _pv_n + len(uvs_), "bad": len(_pv_bad), "bad_k": sorted({int(b_["k"] or 0) for b_ in _pv_bad}),
                                "examples": _pv_bad[:8]}   # v2.7.6 per-card pivot report (does not change status)   # v2.5.1: status/reason/gap (at_stem_end kept for compat)

    moss_chk = None
    if _moss:   # v2.7.0 bark-moss band check (shipped meshes + TGAs read back from disk)
        _zf = -float(p["sink_m"]) + 1e-4
        moss_chk = {"lod0": moss_seam_check(lod0, 2, bark_paths["alb"], moss_paths0["alb"], moss_info["lod0"]["seam_ring_n"], _zf, moss_info["lod0"]["seam_J"], max(1, len(moss_info["lod0"].get("stems") or [0])), moss_info["lod0"].get("boundary_guard", {}).get("expected_edges")),
                    "lod1": moss_seam_check(lod1, 2, bark_paths["alb"], moss_paths1["alb"], moss_info["lod1"]["seam_ring_n"], _zf, moss_info["lod1"]["seam_J"], max(1, len(moss_info["lod1"].get("stems") or [0])), moss_info["lod1"].get("boundary_guard", {}).get("expected_edges"))}
        _mx = {"lod0": [m.name for m in lod0.data.materials], "lod1": [m.name for m in lod1.data.materials]}
        _faces = {k: int(sum(1 for pl in ob_.data.polygons if pl.material_index == 2)) for k, ob_ in (("lod0", lod0), ("lod1", lod1))}
        _limb_band = 0   # band faces must be trunk only: every band face centroid within the band height and on the trunk rings
        moss_chk["band_material_exists"] = bool(m_moss0.name in _mx["lod0"] and m_moss1.name in _mx["lod1"] and _faces["lod0"] > 0 and _faces["lod1"] > 0)
        moss_chk["band_faces"] = _faces; moss_chk["materials"] = _mx
        moss_chk["black_in_uv_pct"] = {"lod0": round(black_pct(moss_paths0["alb"], uv_samples(lod0, 2, np.random.default_rng(4321)), False), 3),
                                       "lod1": round(black_pct(moss_paths1["alb"], uv_samples(lod1, 2, np.random.default_rng(4321)), False), 3)}
        moss_chk["status"] = "pass" if (moss_chk["band_material_exists"] and moss_chk["lod0"]["status"] == "pass" and moss_chk["lod1"]["status"] == "pass"
                                        and max(moss_chk["black_in_uv_pct"].values()) < 3.0) else "fail"
        moss_chk["measured"] = ("v2.8.6: top rings plus every welded branch opening when present; exact expected shared edges, closed degree-2 loops, no missing/additional boundary edges; "
                                "each loop must match the ideal filtered reconstruction of adjacent tiled bark, mean <= 2 and p99 <= 8 (0-255)")
        for _sv_ in moss_info.values():
            _sv_.pop("seam_J", None)
        if moss_tex["placeholder"]:
            warnings.append("bark_moss: no moss texture set found (texture_dir) - procedural placeholder moss used")
    lods = {}
    for i, ob in enumerate((lod0, lod1, lod2)):
        nt, nv, nbytes = mesh_stats(ob)
        bmin, bmax = bounds(ob)
        lods[f"lod{i}"] = {"tris": nt, "verts_est": nv, "mesh_bytes_est": nbytes,
                           "mesh_kb_est": round(nbytes / 1024, 1), "z_min": round(float(bmin[2]), 4),
                           "z_max": round(float(bmax[2]), 4),
                           "xy_centre": [round(float(bmin[0] + bmax[0]) / 2, 4), round(float(bmin[1] + bmax[1]) / 2, 4)]}
    same_sink = all(abs(lods[k]["z_min"] + sink) < 2e-3 for k in lods)
    _c0 = lods["lod0"]["xy_centre"]
    form_chk = form_checks_v268(p, sk)
    lod_xy_centre_err = {k: round(max(abs(lods[k]["xy_centre"][0] - _c0[0]), abs(lods[k]["xy_centre"][1] - _c0[1])), 4) for k in ("lod1", "lod2")}
    _t0 = lods["lod0"]["z_max"]
    _hm = {k: round((lods[k]["z_max"] - _t0) / max(1e-6, _t0) * 100, 3) for k in ("lod1", "lod2")}
    lod_height_match = {"lod0_top_m": _t0, "lod1_top_m": lods["lod1"]["z_max"], "lod2_top_m": lods["lod2"]["z_max"],
                        "err_pct_vs_lod0": _hm, "tol_pct": 2.0, "ok": bool(all(abs(v) <= 2.0 for v in _hm.values())),
                        **lod1_height_fix}

    # gloss stats
    def gstats(t):
        g = t["mga"][..., 1]
        return {"mean": round(float(g.mean()), 4), "min": round(float(g.min()), 4), "max": round(float(g.max()), 4)}
    gloss = {"bark": gstats(bark), "leaf": gstats(leaf), "clump": gstats(clump), "impostor": gstats(_ib["imp"])}

    # ---------- export ----------
    fbx = {}
    for i, ob in enumerate((lod0, lod1, lod2)):
        ob.name = ELEMENT if i else ob.name
        for o in (lod0, lod1, lod2):
            if o is not ob and o.name == ELEMENT:
                o.name = ELEMENT + f"_hold{i}"
        ob.name = ELEMENT; ob.data.name = ELEMENT
        fp = pack / f"{pid}_lod{i}.fbx"
        export_fbx(ob, fp)
        fbx[f"lod{i}"] = fp.name
        lods[f"lod{i}"]["fbx_bytes"] = fp.stat().st_size

    lod2_ok = lods["lod2"]["mesh_bytes_est"] < LOD2_MAX_BYTES and lods["lod2"]["fbx_bytes"] < LOD2_MAX_BYTES
    echo = {k: v for k, v in p.items() if not k.startswith("_")}
    (pack / "params.json").write_text(json.dumps(echo, indent=2), encoding="utf-8")
    zmin_lobe = 0.0
    manifest = {
        "ok": True, "name": pid, "species": p["species"], "family": p["family"], "ui_label": p["ui_label"],
        "seed": seed, "exporter": VERSION,
        "form": {"stem_count": p["stem_count"], "stem_splay_deg": p["stem_splay"], "limb_crook": p["limb_crook"],
                 "leader_droop": p["leader_droop"], "trunk_fork_height": p.get("trunk_fork_height"),
                 "fork_height_resolved": (p["fork_height"] if p["stem_count"] <= 1 else None),
                 "whorl_limbs": int(p["_sp"].get("whorl", 0)), "crown_shape": p["_sp"].get("crown_shape", "cone"),
                 "multistem_built": bool(sk.get("multistem")),
                 "stem_clearance_min_m": sk.get("stem_clearance_m"),
                 "stem_clearance_ok": (None if sk.get("stem_clearance_m") is None else bool(sk["stem_clearance_m"] > 0))},
        "resolved": {   # v2.6.2: values actually used by the builder + their source
            "stem_count": {"value": int(sk["n_lead"]) if sk.get("multistem") else 1, "requested": p["stem_count"],
                           "source": param_source(p, "stem_count")},
            "stem_splay": {"value": p["stem_splay"], "unit": "deg", "source": param_source(p, "stem_splay")},
            "limb_crook": {"value": p["limb_crook"], "source": param_source(p, "limb_crook")},
            "leader_droop": {"value": p["leader_droop"], "applied": sk.get("droop_z") is not None,
                             "source": param_source(p, "leader_droop")},
            "trunk_fork_height": {"value": p["fork_height"], "fork_built": bool(sk["fork"]) and not sk.get("multistem"),
                                  "fork_z_m": (round(float(sk["z_f"]), 4) if sk["fork"] and sk.get("z_f") is not None and not sk.get("multistem") else None),
                                  "source": ("explicit" if p.get("trunk_fork_height") is not None
                                             else ("explicit:fork_height" if "fork_height" in (p.get("_explicit") or ()) else param_source(p, "fork_height")))},
            "fork_chance": {"value": p["fork_chance"],
                            "source": p.get("_fork_chance_src") or param_source(p, "fork_chance")},
            "bark_tile": {"value": round(p["_bark_tile"], 4), "unit": "m per vertical texture repeat",
                          "range": list(BARK_TILE_RANGE), "source": p["_bark_tile_src"],
                          "pixel_aspect_hw": {k: (round(v, 4) if isinstance(v, float) else v) for k, v in p["_bark_aspect"].items()},
                          "tile_width_m_trunk": round(p["_bark_tile"] / p["_bark_aspect"]["trunk"], 4),
                          "trunk_wraps_min_max": p.get("_trunk_wraps"),
                          "rule": "v2.6.4: one N per trunk side-count section (chosen at breast height), one N per stem/leader "
                                  "and per limb tube: N = whole wraps ~ circumference/tile_width snapped to a divisor of the "
                                  "ring's side count (tile edges on vertices, no horizontal seams); each segment's v repeat = "
                                  "(segment circumference/N) * aspect -> square texels, v continuous along each stem",
                          "default_rule": "size-scaled: bark_tile = 2*pi*1.12*dbh_radius_frac*height_m / 1.5 * aspect "
                                          "(~1.5 wraps at breast height), clamp 0.1-10"}},
        "element_name": ELEMENT, "units": "metres",
        "origin": "ground-centre XY (trunk axis at z=0); lowest root-lobe point at z=0; skirt to z=-sink on every LOD",
        "up": "Z (Blender); FBX axis_up=Y / axis_forward=-Z for Model Editor",
        "age_class": p["age_class"],
        "snag_top": {"built": sk["snag"], "chance": p["snag_top_chance"], "spikes": sk["snag_spikes"],
                     "dead_length_m": sk["snag_len_m"], "live_crown_top_m": sk["live_top_m"], "material": m_bark.name},
        "trunk_kink": {"amount": p["trunk_kink"], "cap_deg": round(KINK_CAP_DEG.get(p.get("species") or p.get("family"), KINK_CAP_DEFAULT) * float(p["_sp"].get("kink_mult", 1.0)), 3), "bends": sk["kinks"]},
        "foliage_archetype": p["foliage_archetype"],
        "foliage_archetype_desc": FOLIAGE_ARCHETYPES.get(p["foliage_archetype"], ""),
        "branch_density": {"value": p["branch_density"], "limb_mult": round(density_mult(p["branch_density"]), 4),
                           "limbs_dropped_for_budget": sk["limbs_dropped_budget"]},
        "growth_form": p["_growth_form"], "growth_form_requested": p.get("growth_form"),
        "wind": {"sweep": p["wind_sweep"], "trunk_lean": p["trunk_lean"], "dir_deg": round(p["wind_dir"], 2), "dir_seeded": p["_wind_dir_seeded"],
                 "lean_top_m": sk["lean_top_m"], "convention": "direction the crown leans/sweeps towards, deg CCW from +X (Blender)"},
        "crown_offset_m": {"x": round((crown_bounds["x_min"] + crown_bounds["x_max"]) / 2, 3),
                           "y": round((crown_bounds["y_min"] + crown_bounds["y_max"]) / 2, 3),
                           "note": "centre of crown_bounds_m relative to the trunk base (origin); real built crown, not trunk-centred"},
        "leaf_fullness": {"value": p["leaf_fullness"], "area_mult": round(fm, 4)},
        "age_preset": {"applied_to": p["_preset_applied"], "lower_crown_limbs_dropped": sk["limbs_dropped"]},
        "height_m": H, "crown_width_requested_m": float(p["crown_width_m"]), "crown_width_built_m": width_iter[-1][1], "crown_bounds_m": crown_bounds, "crown_base_frac": p["crown_base"],
        "flare_radius_m": round(float(p["flare_radius_m"]), 4), "root_lobes": n_lobes,
        "sink_m": round(sink, 4), "sink_auto": p["_sink_auto"], "lowest_root_lobe_z": zmin_lobe,
        "design_slope_deg": float(p["design_slope_deg"]),
        "fork": {"forked": sk["fork"], "leaders": sk["n_lead"], "fork_z_m": sk["z_f"], "divergence_deg": [l["div_deg"] for l in sk["leaders"]]},
        "skeleton": {"dead_stubs": sk["dead_stubs"], "limbs": n_limb_tubes, "branchlets": sum(1 for l in limbs if l.get("twig")), "spire_tops": sum(1 for l in limbs if l.get("spire"))},
        "foliage": {"lod0_cards": nc0, "lod0_tris_per_card": ct, "lod1_clumps": nc1,
                    "leaf_pivot": {"uv": [round(pivot[0], 4), round(1 - pivot[1], 4)],
                               "convention": "UV space (Blender/FBX): u right, v up, v=0 at the stem end"},
                    "leaf_pivot_side": side, "clump_pivot": {"uv": [round(cpiv[0], 4), round(1 - cpiv[1], 4)], "convention": "UV space, v=0 at the stem end"},
                    "lod0_paths": len(cardpaths), "twig_paths": sum(1 for l in cardpaths if l.get("twig")), "twig_tubes": len(twigs0), "twigs_folded_for_budget": n_twig_folded,
                    "leaf_pivot_mode": pmode, **({"leaf_pivot_snap": _snap} if _snap else {}),
                    "twig_spray_geo": _twig_geo, **({"leaf_atlas": _atlas_info} if _atlas_info else {}),
                    "card_len_m": ({q: round(float(np.percentile(sk["_card_len"], v_)), 3) for q, v_ in (("p10", 10), ("p50", 50), ("p90", 90))}
                                   if sk.get("_card_len") else None),
                    "leaf_m": ({q: round(float(np.percentile(sk["_leaf_m"], v_)), 3) for q, v_ in (("p10", 10), ("p50", 50), ("p90", 90))}
                               if sk.get("_leaf_m") else None),
                    "twig_leaf_m": sk.get("_twig_leaf_m"), "twig_size_afrac": sk.get("_twig_size_afrac"),
                    "lod0_leaf_area_m2": round(float(sk.get("_opaque_m2", 0.0)), 1)},
        "tri_budget": budget, "trunk_tris_lod0": trunk_tris, "wood_tris_lod0": wood_tris,
        "lods": lods,
        "tris": {k: v["tris"] for k, v in lods.items()},
        "bounds": {"min": [round(float(x), 4) for x in b0min], "max": [round(float(x), 4) for x in b0max]},
        "materials": {"bark": m_bark.name, "leaf": m_leaf.name, "clump": m_clump.name, "impostor": m_imp.name,
                      "lod0": [m_bark.name, m_leaf.name], "lod1": [m_bark.name, m_clump.name], "lod2": [m_imp.name]},
        "textures": {"bark": {k: Path(v).name for k, v in bark_paths.items()},
                     "leaf": {k: Path(v).name for k, v in leaf_paths.items()},
                     "clump": {k: Path(v).name for k, v in clump_paths.items()},
                     "impostor": {k: Path(v).name for k, v in imp_paths.items()},
                     "impostor_v288": imp_stats,
                     "source": {"bark": bark["src"], "leaf": leaf["src"]}, "res": res,
                     "bark_atlas": ({"layout": "u 0..0.5 trunk bark, u 0.5..1 branch bark (same material)",
                                     "pad_u": ATLAS_PAD, "trunk_tiles_around": "per ring segment, see resolved.bark_tile", "branch_texture": str(p["branch_texture"])}
                                    if use_atlas else None),
                     "mga_layout": "R=metal(0) G=gloss=0.04+0.14*(1-roughness) B=AO"},
        "checks": {
            "lod2_under_256kb": bool(lod2_ok),
            "lod_height_match": lod_height_match,
            "black_in_uv_pct": {"bark": round(black_bark, 3), "leaf": round(black_leaf, 3), "clump": round(black_clump, 3), "impostor": round(black_imp, 3)},
            "twig_tip_inside_card": _ttc,
            "branch_intersections": branch_intersections(sk["limbs"], sk),
            "slope_ground_clearance": slope_chk,
            "leaf_card_reangle": _reangle_chk,
            "branch_roots_mesh": _roots_chk,
            "branch_base_attached": _bba_chk,
            "branch_collar_ratio": {"status": "fail" if _WSTAT["max_base_ratio"] > 1.5 + 1e-6 else "pass", "max_ratio": round(_WSTAT["max_base_ratio"], 3), "cap": _WCAP[0], "tol": 1.5,
                                    "measured": "v2.8.1: max (limb base / weld ring radius) / branch radius over LOD0 limb tubes; trunk openings wider than the cap fall back to a push-in join"},
            "card_normals_outward": {"status": "pass" if cn_chk0["ok"] and cn_chk1["ok"] else "fail", "lod0": cn_chk0, "lod1": cn_chk1,
                                     "measured": "v2.6.12: float64 centroid-relative winding (Newell) normal . stored card normal > 0 on every foliage/clump face (target 100%); inward_frac_info = stored normal facing in/down (info only)"},
            "bark_normals_outward": {"lod0": nrm_chk0, "lod1": nrm_chk1, "ok": bool(nrm_chk0["ok"] and nrm_chk1["ok"])},
            "bark_albedo_lum": {"sources": dict(_BARK_LUM), "status": "warn" if any((v["cap"] and v["lum_out"] > v["cap"] + 1e-3) or (not v["cap"] and v["lum_out"] > 0.70 and "broadleaf" in str(p["family"]) and p.get("species") not in ("paper_birch", "trembling_aspen")) for v in _BARK_LUM.values()) else "pass",
                                "note": "mean sRGB of each file bark albedo before AO; capped at the species bark_lum_max (v2.8.12 pale-trunk fix)"},
            "bark_texture_alpha": {"sources": dict(_BARK_ALPHA),
                                   "status": "warn" if any(v["frac_lt_0.99"] > 0 for v in _BARK_ALPHA.values()) else "pass",
                                   "note": "bark/branch source alpha is ignored; packed bark albedo alpha = 1 and the bark material is opaque (no alpha link). Warn only."},
            "black_in_uv_ok": bool(max(black_bark, black_leaf, black_clump, black_imp) < 3.0),
            "crown_width_match": {"crown_width_requested_m": target_w, "crown_width_built_m": width_iter[-1][1],
                                  "err_pct": round(100 * (width_iter[-1][1] / target_w - 1), 2),
                                  "ok": bool(abs(width_iter[-1][1] / target_w - 1) <= (0.20 if (p.get("species") == "trembling_aspen" and p["age_class"] == "young") else 0.05)),
                                  "tol_pct": 20 if (p.get("species") == "trembling_aspen" and p["age_class"] == "young") else 5,   # v2.6.10: aspen young check-only (0.5 m limb floors set the width; shape frozen)
                                  "measured": "crown_width_built_m = mean of the X and Y spans of LOD0 limbs+foliage (trunk and flare excluded)", "iterations": width_iter},
            "leaf_pivot_on_mesh": pivot_check,
            "foliage_attached": foliage_attached,
            "card_winding": cw_chk,
            "trunk_visibility": trunk_vis,
            "lod1_width_ratio": lod1_width,
            "young_lod0_cap_v2814": (_young_cap or dict(status="info", requested=budget, cap=None)),
            "leaf_fullness_budget": {"status": "info", "value": round(_yfull, 4), "lod0_budget": budget, "requested": int(p["tri_budget"]),
                                     "young_range": [YOUNG_LOD0_CAP, YOUNG_FULL_TRIS] if _young15 else None,
                                     "lod0_tris": int(mb0.ntris()), "capped": bool(mb0.ntris() >= budget - 100 and budget >= int(p["tri_budget"]) and not _oakog),
                                     **({"mode": "oak_old_growth_lobes", "note": "v2.8.16: fullness sets twig count (0.8-1.2x), leaf-band width (twig length 0.85-1.15x), spray size (0.88-1.12x) and gaps below 0.5; LOD0 stays at the 8,000 budget"} if _oakog else {}),
                                     "measured": "v2.8.15: capped = LOD0 within 100 tris of the requested tri budget (more fullness can only enlarge cards)"},
            "lod1_match": lod1_match,
            "oak_old_growth_v2816": dict(_OAKOG[2], status="info", on=True, fullness=_OAKOG[1], leaf_area_mult=round(fm, 3),
                                         wide_spray_scale=round(_oakog_wsc(p), 3),
                                         wood_cap=round(OAKOG_WOOD_CAP, 3)) if _oakog else {"status": "info", "on": False},
            "wood_share_v2813": dict(_wood_info, wood_tris=wood_tris, wood_frac=round(wood_tris / float(budget), 3),
                                     cap=float(p["_sp"].get("wood_cap_frac", WOOD_CAP_FRAC)) if _SLIM[0] else None,
                                     measured="v2.8.13: LOD0 trunk+limb+twig tris / tri budget; twig-spray limbs 6 segments, tips stop at 0.82 inside the leaf cluster, shortest limbs dropped to the cap"),
            "leaf_clear_of_thick_wood": leaf_clear,
            "warnings": {**({"leaf_pivot_on_mesh": {"status": "warn", "reason": pivot_check["reason"]}}
                            if pivot_check["status"] == "warn" else {}),
                         **({"family_species_conflict": {"status": "warn", "reason": p["_family_conflict"]}}
                            if p.get("_family_conflict") else {})},
            "same_sink_all_lods": bool(same_sink),
            "lod_xy_centre_err_m": lod_xy_centre_err,
            "form_v268": form_chk,
            "gloss": gloss,
            "vflip_check": vflip,
            "vflip_all_pass": bool(all(v["status"] != "fail" for v in vflip.values())),
            "vflip_status": ("fail" if any(v["status"] == "fail" for v in vflip.values())
                             else "warn" if any(v["status"] == "warn" for v in vflip.values()) else "pass"),
            "vflip_warnings": {k: {"status": "warn", "reason": v["reason"]} for k, v in vflip.items() if v["status"] == "warn"},
            "vflip_note": vflip_note,
            **({"bark_moss_band": moss_chk} if moss_chk else {}),
        },
        "warnings": warnings,
        "previews": previews,
        "fbx": fbx, "pack_dir": str(pack),
        "params": echo,
        "blender": bpy.app.version_string,
    }
    if _willow:   # v2.9.0 weeping willow report (card counts, overdraw per LOD) + check
        manifest["willow"] = willow_report(p, sk, mb0, mb1, lods, budget, t1, _ATLAS[0], _wcm, leaf, imp_stats, _bba_chk, foliage_attached)
        manifest["checks"]["willow_v290"] = manifest["willow"].pop("_check")
    # v2.6.9: every failed check -> ok:false + a warning; warn-status checks -> a warning only
    _fails = []
    for _k, _v in manifest["checks"].items():
        if _k in ("warnings", "vflip_warnings", "vflip_note", "gloss", "black_in_uv_pct", "vflip_check"):
            continue
        if _v is False:
            _fails.append(_k)
        elif isinstance(_v, dict):
            if _v.get("status") == "fail" or _v.get("ok") is False or _v.get("st") == "fail":
                _fails.append(_k)
            elif _v.get("status") == "warn":
                warnings.append(f"check {_k}: warn")
            for _kk, _vv in _v.items():   # nested per-LOD / per-form sub-checks
                if isinstance(_vv, dict) and (_vv.get("status") == "fail" or _vv.get("st") == "fail") and _k not in _fails:
                    _fails.append(f"{_k}.{_kk}")
    if _fails:
        manifest["ok"] = False
        warnings.extend(f"check failed: {_f}" for _f in _fails)
    if _moss:   # v2.7.0
        manifest["bark_moss"] = {"resolved": {k: v for k, v in _moss.items() if not k.startswith("_") and k != "tint_rgb"},
                                 "tint_rgb": [round(x, 4) for x in _moss["tint_rgb"]], "seed_source": _moss["_seed_src"], "jitter_applied": _moss["_jit"],
                                 "moss_texture": {"source": moss_tex["src"], "files": moss_tex["files"], "placeholder": moss_tex["placeholder"], "resolved_by": moss_tex.get("resolved_by"), "fallbacks": moss_tex.get("fallbacks", [])},
                                 "bands": moss_info, "textures": {"lod0": {k: Path(v).name for k, v in moss_paths0.items()},
                                                                  "lod1": {k: Path(v).name for k, v in moss_paths1.items()}},
                                 "materials": {"lod0": m_moss0.name, "lod1": m_moss1.name}}
        manifest["materials"]["lod0"] = manifest["materials"]["lod0"] + [m_moss0.name]
        manifest["materials"]["lod1"] = manifest["materials"]["lod1"] + [m_moss1.name]
    manifest["failed_checks"] = _fails
    manifest["warnings"] = warnings
    manifest["elapsed_s"] = round(time.time() - t0, 2)
    (pack / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    manifest["files"] = sorted(x.name for x in pack.iterdir() if x.is_file())
    (pack / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    log(f"DONE {pid} {manifest['tris']} in {manifest['elapsed_s']}s")
    return manifest


def run(params=None, out=None, **kw):
    try:
        p = load_params(params, kw)
        if out:
            p["out_dir"] = out
        if p.get("species") in FROZEN_FIRS:   # v2.6.10: approved fir shapes stay v2.6.9 unless the 30 deg ground-clip check needs the slope fit
            _SLOPE_FORCE[0] = False
            r = export_one(p)
            if "slope_ground_clearance" not in (r.get("failed_checks") or []):
                return r
            log("frozen fir buried on the 30 deg slope -> rebuilding with the v2.6.10 slope fit")
            _SLOPE_FORCE[0] = True
            p = load_params(params, kw)
            if out:
                p["out_dir"] = out
            p["_slope_refit"] = True
        _SLOPE_FORCE[0] = None
        return export_one(p)
    except Exception as e:
        err = {"ok": False, "error": f"{type(e).__name__}: {e}", "trace": traceback.format_exc()}
        log(err["trace"])
        return err


def _argparser():
    a = argparse.ArgumentParser(description="Export rule-based TF3 tree")
    a.add_argument("--params"); a.add_argument("--out")
    a.add_argument("--name"); a.add_argument("--species"); a.add_argument("--seed", type=int)
    a.add_argument("--family", help="family key or UI label (e.g. fir, 'Vine maple')")
    a.add_argument("--stem-count", dest="stem_count", type=int)
    a.add_argument("--stem-splay", dest="stem_splay", type=float)
    a.add_argument("--limb-crook", dest="limb_crook", type=float)
    a.add_argument("--leader-droop", dest="leader_droop", type=float)
    a.add_argument("--trunk-fork-height", dest="trunk_fork_height", type=float)
    a.add_argument("--height-m", dest="height_m", type=float)
    a.add_argument("--crown-width-m", "--crown-width", dest="crown_width_m", type=float)
    a.add_argument("--crown-base", dest="crown_base", type=float)
    a.add_argument("--fork-chance", dest="fork_chance", type=float)
    a.add_argument("--age-class", dest="age_class", choices=list(AGE_CLASSES))
    a.add_argument("--snag-top-chance", dest="snag_top_chance", type=float)
    a.add_argument("--trunk-kink", dest="trunk_kink", type=float)
    a.add_argument("--branch-density", dest="branch_density", type=float)
    a.add_argument("--leaf-fullness", dest="leaf_fullness", type=float)
    a.add_argument("--wind-sweep", dest="wind_sweep", type=float)
    a.add_argument("--wind-dir", dest="wind_dir", type=float)
    a.add_argument("--trunk-lean", dest="trunk_lean", type=float)
    a.add_argument("--growth-form", dest="growth_form", choices=list(GROWTH_FORMS))
    a.add_argument("--fork-height", dest="fork_height", type=float)
    a.add_argument("--flare-radius-m", dest="flare_radius_m", type=float)
    a.add_argument("--design-slope-deg", dest="design_slope_deg", type=float)
    a.add_argument("--sink-m", dest="sink_m", type=float)
    a.add_argument("--tri-budget", dest="tri_budget", type=int)
    a.add_argument("--texture-res", dest="texture_res", type=int)
    a.add_argument("--trunk-thickness", dest="trunk_thickness", type=float, help="v2.6.12: trunk radius x 0.6..1.6 (default 1.0)")
    a.add_argument("--seed-variance", dest="seed_variance", type=float, help="v2.6.12: per-seed +- jitter 0..0.10 of trunk, crown base, height (default 0)")
    a.add_argument("--bark-texture", dest="bark_texture"); a.add_argument("--branch-texture", dest="branch_texture")
    a.add_argument("--branch-texture-nrm", dest="branch_texture_nrm"); a.add_argument("--branch-texture-mga", dest="branch_texture_mga")
    a.add_argument("--bark-tile", dest="bark_tile", type=float); a.add_argument("--bark-texture-nrm", dest="bark_texture_nrm"); a.add_argument("--bark-texture-mga", dest="bark_texture_mga")
    a.add_argument("--leaf-texture", dest="leaf_texture")
    # v2.7.0 bark moss (override keys of the bark_moss params block)
    a.add_argument("--moss", dest="moss_enabled", action="store_const", const=True, help="v2.7.0: enable trunk bark moss")
    a.add_argument("--no-moss", dest="moss_enabled", action="store_const", const=False)
    a.add_argument("--moss-texture-dir", dest="moss_texture_dir")
    for _k in ("height_min", "height", "density", "edge_softness", "side_angle", "side_bias", "streak", "noise_scale", "tiling",
               "brightness", "saturation", "hue_shift", "darken"):
        a.add_argument("--moss-" + _k.replace("_", "-"), dest="moss_" + _k, type=float)
    a.add_argument("--moss-tint", dest="moss_tint", help="hex (#rrggbb) or r,g,b")
    a.add_argument("--moss-jitter", dest="moss_jitter", type=lambda s: s.lower() in ("1", "true", "yes", "on"))
    a.add_argument("--moss-seed", dest="moss_seed", type=int)
    a.add_argument("--no-previews", dest="previews", action="store_const", const=False)
    a.add_argument("--strict", action="store_true", help="exit 2 when a check fails (default: exit 0, ok:false in the JSON)")
    return a


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    args = vars(_argparser().parse_args(argv))
    params, out = args.pop("params"), args.pop("out")
    strict = args.pop("strict", False)
    result = run(params=params, out=out, **args)
    slim = {k: v for k, v in result.items() if k not in ("params",)}
    print(MARK + json.dumps(slim, separators=(",", ":"), default=str), flush=True)
    if result.get("error"):   # v2.6.10: the real exception is the LAST thing on stderr (not hidden behind warnings)
        print("\nexport_tree FAILED: " + str(result["error"]) + "\n" + str(result.get("trace", "")), file=sys.stderr, flush=True)
        if bpy.app.background:
            sys.exit(1)
    elif not result.get("ok") and strict and bpy.app.background:   # v2.6.10: check failures exit 0 (ok:false + failed_checks
        sys.exit(2)                                                 # in the JSON / manifest) unless --strict
