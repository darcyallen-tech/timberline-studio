"""GPU-resident rewriter selection and the KV-cache decode loop. No weights.

The decode stand-in is a tiny object with a shape, so this runs on CPU without CUDA.
"""
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from moss.modes import (  # noqa: E402
    REWRITER_FAST_FREE_MB,
    choose_rewriter_after_offload,
    resolve_rewriter_mode,
)
from moss.rewriter import (  # noqa: E402
    CPU_LOGIT_ROWS,
    GPU_LOGIT_ROWS,
    GPU_LOGIT_ROWS_WIDE,
    HYBRID_CACHE_NAMES,
    bound_image_size,
    cached_greedy_decode,
    expand_image_token_ids,
    fit_context_ids,
    fit_reference_grid,
    inject_vision_placeholders,
    iter_logit_rows,
    logit_chunk_rows,
    make_qwen_cache,
    mrope_position_rows,
    pack_reference_pixels,
    reference_user_text,
    ENHANCER_SYSTEM_REFERENCE,
)


class Step:
    """Synthetic token block. Only the sequence length matters to the decode loop."""

    def __init__(self, length):
        self.shape = (1, length, 4)
        self.length = length


class HybridCache:
    def __init__(self, config=None):
        self.config = config
        self.layers = []
        self.seen = 0

    def get_seq_length(self):
        return self.seen


class RewriterPathTest(unittest.TestCase):
    def test_auto_uses_gpu_only_when_nine_gb_is_free_after_the_dit_is_parked(self):
        self.assertEqual(REWRITER_FAST_FREE_MB, 9 * 1024)
        calls = []

        def park():
            calls.append("park")

        def free_mb():
            calls.append("free")
            return 10 * 1024

        fast = choose_rewriter_after_offload("auto", park=park, free_mb=free_mb, cuda=True)
        self.assertEqual(calls, ["park", "free"])
        self.assertEqual(fast["mode"], "gpu")
        self.assertEqual(fast["requested"], "auto")
        self.assertGreaterEqual(fast["freeMB"], REWRITER_FAST_FREE_MB)

        tight = resolve_rewriter_mode("auto", 8 * 1024, cuda=True)
        self.assertEqual(tight["mode"], "stream")
        self.assertIn("under", tight["reason"])
        exact = resolve_rewriter_mode("auto", REWRITER_FAST_FREE_MB, cuda=True)
        self.assertEqual(exact["mode"], "gpu")
        self.assertEqual(resolve_rewriter_mode("Fast (GPU)", 1000, cuda=True)["mode"], "gpu")
        self.assertEqual(resolve_rewriter_mode("low-vram", 20 * 1024, cuda=True)["mode"], "stream")
        self.assertEqual(resolve_rewriter_mode("gpu", 20 * 1024, cuda=False)["mode"], "stream")
        self.assertIn("CUDA is not available", resolve_rewriter_mode("auto", 20 * 1024, cuda=False)["reason"])

    def test_cached_decode_prefills_once_then_one_token_on_the_same_hybrid_cache(self):
        cache = HybridCache(config={"layers": 32})
        seen = []

        def forward(inputs, got):
            self.assertIs(got, cache)
            seen.append(inputs.length)
            cache.seen += inputs.length
            return Step(1), cache

        tokens = iter([7, 8, 9, 0])

        def score(_hidden):
            return next(tokens)

        produced, returned = cached_greedy_decode(
            forward, score, Step(5), lambda token: Step(1), {0}, 8, cache, max_length=1024, width=5,
        )
        # The stop token is scored, then discarded. Prefill is the only full-length step.
        self.assertEqual(seen, [5, 1, 1, 1])
        self.assertEqual(produced, [7, 8, 9])
        self.assertIs(returned, cache)
        self.assertEqual(cache.seen, 8)
        self.assertIn("Qwen3_5DynamicCache", HYBRID_CACHE_NAMES)

    def test_make_qwen_cache_prefers_the_hybrid_class(self):
        class Modeling:
            Qwen3_5DynamicCache = HybridCache

        made = make_qwen_cache({"hidden": 8}, module=Modeling)
        self.assertIsInstance(made, HybridCache)
        self.assertEqual(made.config, {"hidden": 8})

        class Older:
            Qwen3_5HybridCache = HybridCache

        older = make_qwen_cache(None, module=Older)
        self.assertIsInstance(older, HybridCache)

        try:
            fallback = make_qwen_cache(None, module=object())
        except RuntimeError as exc:
            self.assertIn("cache", str(exc).lower())
        else:
            self.assertIsNotNone(fallback)

    def test_gpu_logit_chunks_are_8192_or_16384_and_cpu_stays_2048(self):
        self.assertEqual(logit_chunk_rows("cpu"), CPU_LOGIT_ROWS)
        self.assertEqual(logit_chunk_rows("cuda", free_bytes=(4 << 30) - 1), GPU_LOGIT_ROWS)
        self.assertEqual(logit_chunk_rows("cuda", free_bytes=4 << 30), GPU_LOGIT_ROWS_WIDE)
        rows = list(iter_logit_rows(20_000, GPU_LOGIT_ROWS))
        self.assertEqual(rows[0], (0, GPU_LOGIT_ROWS))
        self.assertEqual(rows[1], (GPU_LOGIT_ROWS, GPU_LOGIT_ROWS * 2))
        self.assertEqual(rows[-1][1], 20_000)

    def test_reference_prompt_keeps_texture_constraints_and_bounds_the_photo(self):
        surface = reference_user_text("grey granite, seamless", foliage=False)
        foliage = reference_user_text("sword fern", foliage=True)
        self.assertIn("seamless tileable top-down", surface)
        self.assertIn("no scene, sky, horizon, or text", surface)
        self.assertIn("colour palette", surface)
        self.assertIn("leaf shape", surface)
        self.assertIn("isolated foliage cutout", foliage)
        self.assertIn("lichen", foliage)
        self.assertIn("sword fern", foliage)
        for phrase in ("colour palette", "surface structure", "grain", "wear", "lichen", "moss", "leaf shape", "sky", "horizon"):
            self.assertIn(phrase, ENHANCER_SYSTEM_REFERENCE)
        self.assertIn("seamless tileable top-down", ENHANCER_SYSTEM_REFERENCE)
        self.assertIn("isolated foliage cutout", ENHANCER_SYSTEM_REFERENCE)

        wide, tall = bound_image_size(4000, 3000)
        self.assertLessEqual(max(wide, tall), 448)
        self.assertEqual(wide % 32, 0)
        self.assertEqual(tall % 32, 0)
        fitted = fit_reference_grid(4000, 3000)
        self.assertGreater(fitted["tokens"], 0)
        self.assertLessEqual(fitted["tokens"], 14 * 14)
        self.assertEqual(fitted["grid"][0], 1)
        small = fit_reference_grid(64, 64)
        self.assertEqual(small["tokens"], 4)

        import numpy as np
        rgb = np.zeros((32, 32, 3), dtype=np.float32)
        rgb[0, 0] = (1, 0, 0)
        packed = pack_reference_pixels(rgb, patch=16, temporal=2)
        self.assertEqual(packed.shape, (4, 3 * 2 * 16 * 16))
        self.assertEqual(float(packed[0, 0]), 1.0)

    def test_image_tokens_match_the_vision_count_and_survive_the_context_cap(self):
        rendered = "<|im_start|>user\nGrey granite.<|im_end|>"
        injected = inject_vision_placeholders(rendered, 4)
        self.assertEqual(injected.count("<|image_pad|>"), 4)
        self.assertIn("<|vision_start|>", injected)
        expanded = inject_vision_placeholders(injected.replace("<|image_pad|>" * 4, "<|image_pad|>", 1), 4)
        self.assertEqual(expanded.count("<|image_pad|>"), 4)
        ids = expand_image_token_ids([1, 9, 2], 3, 9, 7, 8)
        self.assertEqual(ids, [1, 9, 9, 9, 2])
        missing = expand_image_token_ids([1, 2], 2, 9, 7, 8)
        self.assertEqual(missing[:4], [7, 9, 9, 8])
        fitted = fit_context_ids([1, 2, 9, 9, 3, 4, 5], 5, 9)
        self.assertEqual(fitted.count(9), 2)
        self.assertLessEqual(len(fitted), 5)
        rows = mrope_position_rows([1, 9, 9, 9, 9, 2], 9, (1, 4, 4), 2)
        self.assertEqual(len(rows), 6)
        self.assertEqual(rows[0], (0, 0, 0, 0))
        self.assertEqual(rows[1][0], 1)
        self.assertEqual(rows[1][2:], (1, 1))
        self.assertEqual(rows[4][0], 4)
        self.assertEqual(rows[4][2:], (2, 2))
        self.assertEqual(rows[5][0], 5)
        self.assertEqual(rows[5][1:], (3, 3, 3))


if __name__ == "__main__":
    unittest.main()
