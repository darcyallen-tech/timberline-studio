"""RAM preflight for the MOSS Qwen encoder. No weights and no torch.

The byte totals are the safetensors header of Comfy-Org/MOSS-Image
text_encoders/qwen3.5_9b_w4a8_gptq.safetensors (7,343,591,088 bytes).
"""
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from moss.ram_preflight import (  # noqa: E402
    GiB,
    QWEN_ENCODE_HEADROOM,
    QWEN_RAM_CEILING,
    UNKNOWN_FILE_HEADROOM,
    assert_qwen_load_fits,
    cached_prompt_embeds,
    cached_rewritten_prompt,
    classify_embed_lookup,
    committed_bytes,
    encoder_is_resident,
    encoder_load_bytes,
    enhancer_unavailable_message,
    prompt_embed_key,
    qwen_bill_bytes,
    qwen_load_extra,
    qwen_ram_decision,
    reference_identity,
    resolve_sample_flags,
    store_prompt_embeds,
    text_tower_bytes,
    visual_bytes,
    visual_unavailable_message,
)

# Header data_offsets of the published W4A8 file. Weight bytes were not loaded.
W4A8_FILE = 7_343_591_088
W4A8_TEXT = 4_926_677_456
W4A8_LM_HEAD = 1_018_112_072
W4A8_VISUAL = 912_020_960
W4A8_MTP = 486_581_248
W4A8_HEADER = 199_352


def _old_extra():
    """What sample_moss used to pass to assert_ram_ceiling."""
    return W4A8_FILE + (1 << 30)


class QwenRamPreflightTest(unittest.TestCase):
    def test_published_file_splits_into_the_text_tower_and_unread_parts(self):
        self.assertEqual(W4A8_TEXT + W4A8_LM_HEAD + W4A8_VISUAL + W4A8_MTP + W4A8_HEADER, W4A8_FILE)
        self.assertLess(W4A8_TEXT, W4A8_FILE * 0.7)

    def test_darcy_44_of_63_full_file_charge_is_82_percent_and_blocks(self):
        """Status bar 44/63 GiB. The old charge is the whole file plus 1 GiB, which prints 82%."""
        total = 63 * GiB
        available = total - 44 * GiB
        decision = qwen_ram_decision(
            total=total, available=available, file_bytes=W4A8_FILE, text_tower_bytes=None,
        )
        self.assertEqual(decision["source"], "file")
        self.assertEqual(decision["extraBytes"], _old_extra())
        self.assertEqual(decision["usedBytes"], 44 * GiB)
        self.assertFalse(decision["allow"])
        self.assertEqual(decision["projectedPctText"], "82")
        self.assertIn("Loading the Qwen encoder would push system RAM to 82% (ceiling 80%).", decision["message"])

    def test_darcy_44_of_63_text_tower_fits_under_the_ceiling(self):
        total = 63 * GiB
        available = total - 44 * GiB
        decision = qwen_ram_decision(
            total=total, available=available, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT,
        )
        self.assertEqual(decision["source"], "text-tower")
        self.assertEqual(decision["extraBytes"], W4A8_TEXT + QWEN_ENCODE_HEADROOM)
        self.assertLess(decision["extraBytes"], _old_extra() - (W4A8_VISUAL + W4A8_MTP + W4A8_LM_HEAD))
        self.assertTrue(decision["allow"])
        self.assertLessEqual(decision["projectedRatio"], QWEN_RAM_CEILING)
        self.assertEqual(decision["projectedPctText"], "78")
        self.assertEqual(decision["message"], "")
        # The resident DiT is already inside the 44 GiB. It stays charged, because it is
        # still in system RAM while the encoder is loaded.
        self.assertEqual(decision["usedBytes"], 44 * GiB)

    def test_reported_87_percent_is_the_same_formula_at_a_higher_baseline(self):
        """46.97/63 GiB plus the old charge formats as 87%. A same-prompt reroll adds nothing.

        A changed prompt still has to pay the text tower. At this baseline that crosses 80%,
        so it stays blocked.
        """
        total = 63 * GiB
        used = int(round(0.87 * total - _old_extra()))
        available = total - used
        old = qwen_ram_decision(total=total, available=available, file_bytes=W4A8_FILE, text_tower_bytes=None)
        self.assertEqual(old["projectedPctText"], "87")
        self.assertFalse(old["allow"])
        self.assertTrue(old["message"].startswith(
            "Loading the Qwen encoder would push system RAM to 87% (ceiling 80%)."
        ))
        changed = qwen_ram_decision(
            total=total, available=available, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT,
        )
        self.assertFalse(changed["allow"])
        self.assertIn("text tower", changed["message"])
        self.assertIn("Unload MOSS-Image or close another app.", changed["message"])
        cached = qwen_ram_decision(
            total=total, available=available, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT,
            embeddings_cached=True,
        )
        self.assertTrue(cached["allow"])
        self.assertEqual(cached["extraBytes"], 0)
        self.assertEqual(cached["source"], "cached-embeddings")
        resident = qwen_ram_decision(
            total=total, available=available, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT,
            encoder_resident=True,
        )
        self.assertTrue(resident["allow"])
        self.assertEqual(resident["extraBytes"], 0)
        self.assertEqual(resident["source"], "resident-encoder")

    def test_standby_inside_available_is_not_committed(self):
        total = 63 * GiB
        in_use = 40 * GiB
        # 8 GiB of the remainder is standby. available already includes it.
        available = total - in_use
        decision = qwen_ram_decision(
            total=total, available=available, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT,
        )
        self.assertEqual(decision["usedBytes"], in_use)
        self.assertEqual(committed_bytes(total, available), in_use)
        self.assertTrue(decision["allow"])
        counted_as_used = in_use + 8 * GiB
        false_positive = qwen_ram_decision(
            total=total, available=total - counted_as_used, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT,
        )
        self.assertFalse(false_positive["allow"])

    def test_low_headroom_still_blocks(self):
        total = 63 * GiB
        available = 8 * GiB
        decision = qwen_ram_decision(
            total=total, available=available, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT,
        )
        self.assertFalse(decision["allow"])
        self.assertGreater(decision["projectedRatio"], QWEN_RAM_CEILING)
        self.assertIn("text tower needs", decision["message"])
        self.assertIn("vision tower", decision["message"])

    def test_exact_ceiling_is_allowed_and_a_byte_over_is_not(self):
        extra = W4A8_TEXT + QWEN_ENCODE_HEADROOM
        total = 63 * GiB
        used = int(QWEN_RAM_CEILING * total - extra)
        on_line = qwen_ram_decision(
            total=total, available=total - used, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT,
        )
        self.assertLessEqual(on_line["projectedRatio"], QWEN_RAM_CEILING)
        self.assertTrue(on_line["allow"])
        over = qwen_ram_decision(
            total=total, available=total - (used + 1), file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT,
        )
        self.assertFalse(over["allow"])

    def test_cached_embeddings_win_over_a_resident_encoder_flag(self):
        decision = qwen_ram_decision(
            total=63 * GiB, available=10 * GiB, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT,
            embeddings_cached=True, encoder_resident=True,
        )
        self.assertEqual(decision["source"], "cached-embeddings")
        self.assertEqual(decision["extraBytes"], 0)
        self.assertTrue(decision["allow"])

    def test_unknown_header_keeps_the_historical_file_charge(self):
        decision = qwen_ram_decision(
            total=63 * GiB, available=63 * GiB - 44 * GiB, file_bytes=W4A8_FILE, text_tower_bytes=0,
        )
        self.assertEqual(decision["source"], "file")
        self.assertEqual(decision["extraBytes"], W4A8_FILE + UNKNOWN_FILE_HEADROOM)
        self.assertEqual(UNKNOWN_FILE_HEADROOM, 1 << 30)

    def test_gc_retries_once_and_a_real_shortfall_still_raises(self):
        total = 63 * GiB
        state = {"available": 8 * GiB, "collects": 0}

        def measure():
            return total, state["available"]

        def collect():
            state["collects"] += 1
            state["available"] = total - 44 * GiB

        fit = assert_qwen_load_fits(
            measure, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT, collect=collect,
        )
        self.assertTrue(fit["allow"])
        self.assertTrue(fit["collected"])
        self.assertEqual(state["collects"], 1)

        state["available"] = 8 * GiB
        state["collects"] = 0

        def collect_noop():
            state["collects"] += 1

        with self.assertRaises(RuntimeError) as raised:
            assert_qwen_load_fits(
                measure, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT, collect=collect_noop,
            )
        self.assertEqual(state["collects"], 1)
        self.assertIn("Loading the Qwen encoder would push system RAM to ", str(raised.exception))
        self.assertIn("(ceiling 80%).", str(raised.exception))

        calls = {"n": 0}

        def collect_unused():
            calls["n"] += 1

        ok = assert_qwen_load_fits(
            lambda: (total, total - 44 * GiB),
            file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT, collect=collect_unused,
        )
        self.assertTrue(ok["allow"])
        self.assertFalse(ok["collected"])
        self.assertEqual(calls["n"], 0)

        cached = assert_qwen_load_fits(
            lambda: (total, 8 * GiB),
            file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT, embeddings_cached=True, collect=collect_unused,
        )
        self.assertTrue(cached["allow"])
        self.assertEqual(calls["n"], 0)

    def test_prompt_cache_ignores_seed_and_cfg1_negative(self):
        path = os.path.join("models", "text_encoders", "qwen3.5_9b_w4a8_gptq.safetensors")
        fast = prompt_embed_key(path, "oak bark", "blurry", False)
        reroll = prompt_embed_key(path, "oak bark", "a different negative", False)
        self.assertEqual(fast, reroll)
        standard = prompt_embed_key(path, "oak bark", "blurry", True)
        changed_neg = prompt_embed_key(path, "oak bark", "watermark", True)
        self.assertNotEqual(standard, changed_neg)
        self.assertNotEqual(fast, standard)
        self.assertNotEqual(prompt_embed_key(path, "pine bark", "blurry", True), standard)

        class Pipe:
            pass

        pipe = Pipe()
        self.assertIsNone(cached_prompt_embeds(pipe, fast))
        self.assertFalse(encoder_is_resident(pipe))

        class Tensor:
            def __init__(self):
                self.detached = False

            def detach(self):
                self.detached = True
                return self

        embeds, mask = Tensor(), Tensor()
        store_prompt_embeds(pipe, fast, embeds, mask)
        self.assertTrue(embeds.detached and mask.detached)
        hit = cached_prompt_embeds(pipe, fast)
        self.assertIs(hit[0], embeds)
        self.assertIsNone(cached_prompt_embeds(pipe, standard))
        self.assertIsNone(cached_prompt_embeds(None, fast))
        pipe._qwen_encoder = object()
        self.assertFalse(encoder_is_resident(pipe))
        pipe._qwen_tokenizer = object()
        self.assertTrue(encoder_is_resident(pipe))
        store_prompt_embeds(pipe, fast, None, mask)
        self.assertIs(cached_prompt_embeds(pipe, fast)[0], embeds)

    def test_header_counts_only_the_language_model(self):
        tensors = {
            "model.language_model.embed_tokens.weight": 500,
            "model.language_model.layers.0.mlp.gate_proj.weight": 1000,
            "model.visual.blocks.0.attn.proj.weight": 800,
            "mtp.fc.weight": 200,
            "lm_head.weight": 300,
            "somewhere.else": 50,
        }
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "qwen.safetensors")
            _write_header(path, tensors)
            self.assertEqual(text_tower_bytes(path), 1500)
            decision = qwen_ram_decision(
                total=63 * GiB, available=63 * GiB - 44 * GiB,
                file_bytes=os.path.getsize(path), text_tower_bytes=text_tower_bytes(path),
            )
            self.assertEqual(decision["extraBytes"], 1500 + QWEN_ENCODE_HEADROOM)
            self.assertTrue(decision["allow"])
            self.assertLess(decision["extraBytes"], os.path.getsize(path) + UNKNOWN_FILE_HEADROOM)

            unread = os.path.join(tmp, "vision-only.safetensors")
            _write_header(unread, {"model.visual.proj.weight": 400, "lm_head.weight": 100})
            self.assertIsNone(text_tower_bytes(unread))
            fallback = qwen_ram_decision(
                total=63 * GiB, available=63 * GiB - 44 * GiB,
                file_bytes=os.path.getsize(unread), text_tower_bytes=text_tower_bytes(unread),
            )
            self.assertEqual(fallback["source"], "file")
            self.assertEqual(fallback["extraBytes"], os.path.getsize(unread) + UNKNOWN_FILE_HEADROOM)

            broken = os.path.join(tmp, "broken.safetensors")
            with open(broken, "wb") as handle:
                handle.write(b"not a header")
            self.assertIsNone(text_tower_bytes(broken))
            self.assertIsNone(text_tower_bytes(""))
            self.assertIsNone(text_tower_bytes(os.path.join(tmp, "missing.safetensors")))

    def test_enhancer_bills_lm_head_and_cache_key_keeps_it_apart(self):
        """Rewriter on pays for the language model and the LM head. Off, and a cache hit, do not."""
        total = 63 * GiB
        available = total - 44 * GiB
        off = qwen_ram_decision(
            total=total, available=available, file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT, enhancer=False,
        )
        on = qwen_ram_decision(
            total=total, available=available, file_bytes=W4A8_FILE,
            text_tower_bytes=W4A8_TEXT + W4A8_LM_HEAD, enhancer=True,
        )
        self.assertEqual(off["extraBytes"], W4A8_TEXT + QWEN_ENCODE_HEADROOM)
        self.assertEqual(on["extraBytes"], W4A8_TEXT + W4A8_LM_HEAD + QWEN_ENCODE_HEADROOM)
        self.assertGreater(on["extraBytes"], off["extraBytes"])
        self.assertTrue(on["allow"])
        self.assertEqual(on["projectedPctText"], "79")
        self.assertLessEqual(on["projectedRatio"], QWEN_RAM_CEILING)
        blocked = qwen_ram_decision(
            total=total, available=8 * GiB, file_bytes=W4A8_FILE,
            text_tower_bytes=W4A8_TEXT + W4A8_LM_HEAD, enhancer=True,
        )
        self.assertFalse(blocked["allow"])
        self.assertIn("text tower and the LM head", blocked["message"])
        self.assertNotIn("LM head stay on disk", blocked["message"])
        self.assertIn("vision tower", blocked["message"])
        cached = qwen_ram_decision(
            total=total, available=8 * GiB, file_bytes=W4A8_FILE,
            text_tower_bytes=W4A8_TEXT + W4A8_LM_HEAD, embeddings_cached=True, enhancer=True,
        )
        self.assertEqual(cached["extraBytes"], 0)
        self.assertEqual(cached["source"], "cached-embeddings")
        self.assertTrue(cached["allow"])

        path = os.path.join("models", "text_encoders", "qwen3.5_9b_w4a8_gptq.safetensors")
        raw = prompt_embed_key(path, "oak bark", "blurry", True, enhancer=False)
        rewritten = prompt_embed_key(path, "oak bark", "blurry", True, enhancer=True)
        self.assertNotEqual(raw, rewritten)
        self.assertNotEqual(
            prompt_embed_key(path, "oak bark", "blurry", False, enhancer=True),
            prompt_embed_key(path, "oak bark", "ignored", False, enhancer=False),
        )
        self.assertEqual(prompt_embed_key(path, "oak bark", "blurry", True), raw)

        class Pipe:
            pass

        class Tensor:
            def detach(self):
                return self

        pipe = Pipe()
        embeds, mask = Tensor(), Tensor()
        store_prompt_embeds(pipe, rewritten, embeds, mask, "seamless oak bark, flat even light")
        self.assertEqual(cached_rewritten_prompt(pipe, rewritten), "seamless oak bark, flat even light")
        self.assertIs(cached_prompt_embeds(pipe, rewritten)[0], embeds)
        self.assertIsNone(cached_prompt_embeds(pipe, raw))
        self.assertIsNone(cached_rewritten_prompt(pipe, raw))
        store_prompt_embeds(pipe, raw, embeds, mask)
        self.assertIsNone(cached_rewritten_prompt(pipe, raw))
        self.assertIsNone(cached_rewritten_prompt(pipe, rewritten))

        with tempfile.TemporaryDirectory() as tmp:
            weights = os.path.join(tmp, "qwen3.5_9b_w4a8_gptq.safetensors")
            _write_header(weights, {
                "model.language_model.layers.0.mlp.gate_proj.weight": 1500,
                "lm_head.weight": 300,
                "model.visual.proj.weight": 800,
                "mtp.fc.weight": 40,
            })
            self.assertEqual(text_tower_bytes(weights), 1500)
            self.assertEqual(encoder_load_bytes(weights, enhancer=False), 1500)
            self.assertEqual(encoder_load_bytes(weights, enhancer=True), 1800)
            self.assertEqual(qwen_bill_bytes(weights, enhancer=False), 1500)
            self.assertEqual(qwen_bill_bytes(weights, enhancer=True), 1800)
            billed = qwen_ram_decision(
                total=total, available=available, file_bytes=os.path.getsize(weights),
                text_tower_bytes=encoder_load_bytes(weights, enhancer=True), enhancer=True,
            )
            self.assertEqual(billed["extraBytes"], 1800 + QWEN_ENCODE_HEADROOM)
            plain = qwen_ram_decision(
                total=total, available=available, file_bytes=os.path.getsize(weights),
                text_tower_bytes=encoder_load_bytes(weights, enhancer=False), enhancer=False,
            )
            self.assertEqual(plain["extraBytes"], 1500 + QWEN_ENCODE_HEADROOM)
            self.assertEqual(enhancer_unavailable_message(weights), "")

            no_head = os.path.join(tmp, "language-only.safetensors")
            _write_header(no_head, {"model.language_model.embed_tokens.weight": 1500, "model.visual.proj.weight": 10})
            self.assertIsNone(encoder_load_bytes(no_head, enhancer=True))
            self.assertEqual(encoder_load_bytes(no_head, enhancer=False), 1500)
            missing = enhancer_unavailable_message(no_head)
            self.assertIn("lm_head", missing)
            self.assertIn("did not run", missing)
            self.assertIn("language-only.safetensors", missing)

            separate = enhancer_unavailable_message(
                weights, separate_rel="text_encoders/moss_enhancer.safetensors", separate_path="",
            )
            self.assertIn("moss_enhancer.safetensors", separate)
            self.assertIn("not on disk", separate)
            self.assertIn("did not run", separate)
            self.assertEqual(
                enhancer_unavailable_message(weights, separate_rel="text_encoders/moss_enhancer.safetensors", separate_path=weights),
                "",
            )

    def test_rewrite_cache_handoff_serves_caption_without_qwen(self):
        """enhancer=True stores the encoded caption for both checkbox states.

        Reroll of that caption, rewriter on or off, is a 0-byte cache hit.
        Editing the caption misses and would load Qwen again.
        """
        path = os.path.join("models", "text_encoders", "qwen3.5_9b_w4a8_gptq.safetensors")
        original = "granite bedrock. thin quartz veins."
        caption = "Seamless granite bedrock with thin quartz veins, flat even light."
        negative = "blurry"
        original_on = prompt_embed_key(path, original, negative, True, enhancer=True)
        caption_off = prompt_embed_key(path, caption, negative, True, enhancer=False)
        caption_on = prompt_embed_key(path, caption, negative, True, enhancer=True)
        edited = prompt_embed_key(path, caption + " plus a fresh crack", negative, True, enhancer=False)
        edited_on = prompt_embed_key(path, caption + " plus a fresh crack", negative, True, enhancer=True)

        class Pipe:
            pass

        class Tensor:
            def detach(self):
                return self

        pipe = Pipe()
        embeds, mask = Tensor(), Tensor()
        store_prompt_embeds(pipe, original_on, embeds, mask, "  " + caption + "  ")
        self.assertEqual(cached_rewritten_prompt(pipe, original_on), caption)
        self.assertIs(cached_prompt_embeds(pipe, original_on)[0], embeds)

        for key, enhancer in ((caption_off, False), (caption_on, True)):
            hit = classify_embed_lookup(pipe, key, enhancer=enhancer)
            self.assertTrue(hit["hit"], key)
            self.assertIs(hit["embeds"], embeds)
            self.assertIs(hit["mask"], mask)
            self.assertEqual(hit["source"], "cached-embeddings")
            self.assertEqual(hit["extraBytes"], 0)
            self.assertEqual(qwen_load_extra(file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT + W4A8_LM_HEAD, embeddings_cached=True)["extraBytes"], 0)
            decision = qwen_ram_decision(
                total=63 * GiB, available=8 * GiB, file_bytes=W4A8_FILE,
                text_tower_bytes=W4A8_TEXT + W4A8_LM_HEAD, embeddings_cached=True, enhancer=enhancer,
            )
            self.assertEqual(decision["extraBytes"], 0)
            self.assertEqual(decision["source"], "cached-embeddings")
            self.assertTrue(decision["allow"])
        self.assertIsNone(classify_embed_lookup(pipe, caption_off, enhancer=False)["rewritten"])
        self.assertEqual(classify_embed_lookup(pipe, caption_on, enhancer=True)["rewritten"], caption)
        # A raw encode of the caption must not satisfy enhancer=True. The handoff stores the caption.
        self.assertTrue(classify_embed_lookup(pipe, caption_on, enhancer=True)["hit"])

        for key, enhancer in ((edited, False), (edited_on, True)):
            miss = classify_embed_lookup(pipe, key, enhancer=enhancer)
            self.assertFalse(miss["hit"])
            self.assertIsNone(cached_prompt_embeds(pipe, key))
            self.assertIsNone(miss["source"])
            self.assertIsNone(miss["extraBytes"])
        reload = qwen_load_extra(file_bytes=W4A8_FILE, text_tower_bytes=W4A8_TEXT, embeddings_cached=False)
        self.assertGreater(reload["extraBytes"], 0)
        self.assertNotEqual(reload["source"], "cached-embeddings")

        fast_on = prompt_embed_key(path, original, "ignored negative", False, enhancer=True)
        fast_caption_off = prompt_embed_key(path, caption, "other negative", False, enhancer=False)
        fast_caption_on = prompt_embed_key(path, caption, "other negative", False, enhancer=True)
        store_prompt_embeds(pipe, fast_on, embeds, mask, caption)
        self.assertEqual(classify_embed_lookup(pipe, fast_caption_off, enhancer=False)["extraBytes"], 0)
        self.assertEqual(classify_embed_lookup(pipe, fast_caption_on, enhancer=True)["extraBytes"], 0)
        self.assertFalse(classify_embed_lookup(pipe, prompt_embed_key(path, "a different bark", "x", False, enhancer=False), enhancer=False)["hit"])
        # A later encode of a different request replaces the handoff. The old caption is gone.
        store_prompt_embeds(pipe, edited, embeds, mask)
        self.assertIsNone(cached_prompt_embeds(pipe, caption_on))
        self.assertIsNone(cached_rewritten_prompt(pipe, original_on))

    def test_reference_photo_is_in_the_cache_key_and_the_vision_bill(self):
        """A different photo misses. Clearing it, with the rewriter on or off, still hits the caption."""
        total = 63 * GiB
        available = total - 44 * GiB
        with tempfile.TemporaryDirectory() as tmp:
            weights = os.path.join(tmp, "qwen3.5_9b_w4a8_gptq.safetensors")
            _write_header(weights, {
                "model.language_model.layers.0.mlp.gate_proj.weight": W4A8_TEXT,
                "lm_head.weight": W4A8_LM_HEAD,
                "model.visual.proj.weight": W4A8_VISUAL,
                "mtp.fc.weight": W4A8_MTP,
            })
            self.assertEqual(visual_bytes(weights), W4A8_VISUAL)
            self.assertEqual(encoder_load_bytes(weights, enhancer=True, visual=False), W4A8_TEXT + W4A8_LM_HEAD)
            self.assertEqual(encoder_load_bytes(weights, enhancer=True, visual=True), W4A8_TEXT + W4A8_LM_HEAD + W4A8_VISUAL)
            self.assertEqual(qwen_bill_bytes(weights, enhancer=True, visual=True), W4A8_TEXT + W4A8_LM_HEAD + W4A8_VISUAL)
            bare = os.path.join(tmp, "language-only.safetensors")
            _write_header(bare, {"model.language_model.embed_tokens.weight": 1500, "lm_head.weight": 30})
            self.assertIsNone(visual_bytes(bare))
            self.assertIsNone(encoder_load_bytes(bare, enhancer=True, visual=True))
            missing = visual_unavailable_message(bare)
            self.assertIn("model.visual", missing)
            self.assertIn("did not run", missing)
            self.assertEqual(visual_unavailable_message(weights), "")

            text_only = qwen_ram_decision(
                total=total, available=8 * GiB, file_bytes=W4A8_FILE,
                text_tower_bytes=W4A8_TEXT + W4A8_LM_HEAD, enhancer=True, visual=False,
            )
            self.assertFalse(text_only["allow"])
            self.assertIn("vision tower and the MTP head stay on disk", text_only["message"])
            with_photo = qwen_ram_decision(
                total=total, available=available, file_bytes=W4A8_FILE,
                text_tower_bytes=W4A8_TEXT + W4A8_LM_HEAD + W4A8_VISUAL, enhancer=True, visual=True,
            )
            self.assertFalse(with_photo["allow"])
            self.assertIn("vision tower", with_photo["message"])
            self.assertIn("MTP head stays on disk", with_photo["message"])
            self.assertNotIn("vision tower and the MTP head stay on disk", with_photo["message"])
            room = qwen_ram_decision(
                total=total, available=total - 40 * GiB, file_bytes=W4A8_FILE,
                text_tower_bytes=W4A8_TEXT + W4A8_LM_HEAD + W4A8_VISUAL, enhancer=True, visual=True,
            )
            self.assertTrue(room["allow"])
            self.assertGreater(room["extraBytes"], text_only["extraBytes"])

            photo = os.path.join(tmp, "lichen.png")
            with open(photo, "wb") as handle:
                handle.write(b"png-a")
            first = reference_identity(photo)
            self.assertIn(os.path.basename(photo).lower(), first.lower())
            self.assertTrue(first.endswith("|5") or first.endswith(str(os.path.getsize(photo))))
            with open(photo, "wb") as handle:
                handle.write(b"png-bb")
            os.utime(photo, (1_700_000_000, 1_700_000_000))
            second = reference_identity(photo)
            self.assertNotEqual(first, second)
            self.assertEqual(reference_identity(""), "")
            self.assertEqual(reference_identity(None), "")
            missing_id = reference_identity(os.path.join(tmp, "gone.png"))
            self.assertNotEqual(missing_id, "")
            self.assertNotEqual(missing_id, first)

        path = os.path.join("models", "text_encoders", "qwen3.5_9b_w4a8_gptq.safetensors")
        original = "granite bedrock"
        caption = "Seamless granite bedrock, flat even light."
        negative = "blurry"
        with_ref = prompt_embed_key(path, original, negative, True, enhancer=True, reference=first)
        other_ref = prompt_embed_key(path, original, negative, True, enhancer=True, reference=second)
        no_ref = prompt_embed_key(path, original, negative, True, enhancer=True, reference="")
        self.assertNotEqual(with_ref, other_ref)
        self.assertNotEqual(with_ref, no_ref)
        self.assertEqual(prompt_embed_key(path, original, negative, True, enhancer=True), no_ref)

        class Pipe:
            pass

        class Tensor:
            def detach(self):
                return self

        pipe = Pipe()
        embeds, mask = Tensor(), Tensor()
        store_prompt_embeds(pipe, with_ref, embeds, mask, caption)
        caption_same = prompt_embed_key(path, caption, negative, True, enhancer=True, reference=first)
        caption_cleared_off = prompt_embed_key(path, caption, negative, True, enhancer=False, reference="")
        caption_cleared_on = prompt_embed_key(path, caption, negative, True, enhancer=True, reference="")
        caption_swapped = prompt_embed_key(path, caption, negative, True, enhancer=True, reference=second)
        self.assertTrue(classify_embed_lookup(pipe, with_ref, enhancer=True)["hit"])
        self.assertEqual(classify_embed_lookup(pipe, with_ref, enhancer=True)["rewritten"], caption)
        self.assertTrue(classify_embed_lookup(pipe, caption_same, enhancer=True)["hit"])
        self.assertTrue(classify_embed_lookup(pipe, caption_cleared_off, enhancer=False)["hit"])
        self.assertEqual(classify_embed_lookup(pipe, caption_cleared_off, enhancer=False)["extraBytes"], 0)
        self.assertTrue(classify_embed_lookup(pipe, caption_cleared_on, enhancer=True)["hit"])
        self.assertEqual(classify_embed_lookup(pipe, caption_cleared_on, enhancer=True)["rewritten"], caption)
        self.assertFalse(classify_embed_lookup(pipe, caption_swapped, enhancer=True)["hit"])
        self.assertFalse(classify_embed_lookup(pipe, other_ref, enhancer=True)["hit"])

    def test_rewriter_off_batch_hits_caption_cache(self):
        """A rewritten batch stores the caption. The next batch, rewriter off, must hit it.

        Material holds the caption and the prompt text is unchanged. Run 1 of that
        batch is enhancer=False with no reference, so Qwen is not loaded. Gluing the
        SD camera suffix onto the caption is a different key and would reload Qwen.
        A still-attached photo must not turn the rewriter or the vision tower back on.
        """
        path = os.path.join("models", "text_encoders", "qwen3.5_9b_w4a8_gptq.safetensors")
        original = "Seamless tileable texture, macro shot of beach sand, flat."
        caption = "wet shore sand, fine pale grains, shell flecks"
        negative = "blurry, horizon"
        photo = os.path.join("refs", "beachsandtx.webp")
        glued = caption + ", seamless tileable texture, top-down orthographic view"
        ref = "photo-id|1|9"

        self.assertEqual(resolve_sample_flags(False, photo), (False, ""))
        self.assertEqual(resolve_sample_flags(None, photo), (False, ""))
        self.assertEqual(resolve_sample_flags(True, ["  " + photo + "  "]), (True, photo))
        self.assertEqual(resolve_sample_flags(True, ""), (True, ""))

        class Pipe:
            pass

        class Tensor:
            def detach(self):
                return self

        pipe = Pipe()
        embeds, mask = Tensor(), Tensor()
        rewritten_key = prompt_embed_key(path, original, negative, True, enhancer=True, reference=ref)
        store_prompt_embeds(pipe, rewritten_key, embeds, mask, caption)

        run1 = prompt_embed_key(path, caption, negative, True, enhancer=False, reference="")
        hit = classify_embed_lookup(pipe, run1, enhancer=False)
        self.assertTrue(hit["hit"])
        self.assertEqual(hit["extraBytes"], 0)
        self.assertEqual(hit["source"], "cached-embeddings")
        self.assertIsNone(hit["rewritten"])
        self.assertIs(hit["embeds"], embeds)

        forced = resolve_sample_flags(False, photo)
        self.assertEqual(forced, (False, ""))
        self.assertFalse(classify_embed_lookup(
            pipe,
            prompt_embed_key(path, glued, negative, True, enhancer=False, reference=""),
            enhancer=False,
        )["hit"])
        self.assertFalse(classify_embed_lookup(
            pipe,
            prompt_embed_key(path, caption, negative, True, enhancer=True, reference="other-photo"),
            enhancer=True,
        )["hit"])


def _write_header(path, sizes):
    header = {"__metadata__": {"format": "pt"}}
    offset = 0
    blob = bytearray()
    for name, nbytes in sizes.items():
        header[name] = {"dtype": "U8", "shape": [nbytes], "data_offsets": [offset, offset + nbytes]}
        blob.extend(b"\0" * nbytes)
        offset += nbytes
    raw = json.dumps(header).encode()
    with open(path, "wb") as handle:
        handle.write(len(raw).to_bytes(8, "little"))
        handle.write(raw)
        handle.write(blob)


if __name__ == "__main__":
    unittest.main()
