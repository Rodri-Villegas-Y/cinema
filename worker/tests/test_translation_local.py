"""The local engine: OPUS-MT in CTranslate2, pair discovery, pivot (L40).

The two libraries are injected (`translator_factory`, `sentencepiece_factory`),
so the real discovery, caching, tokenisation, batching and pivot logic runs on
a host without `ctranslate2`/`sentencepiece` installed.
"""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker.translation.base import (
    TranslationFailed,
    TranslationUnavailable,
    UnsupportedPair,
)
from cinema_worker.translation.local import (
    DEFAULT_MAX_DECODING_LENGTH,
    DEFAULT_MODELS_DIR,
    LOCAL_BATCH_SIZE,
    LocalTranslator,
    available_pairs,
)
from tests.translation_fakes import (
    FakeCt2Backend,
    FakeSpBackend,
    model_dir,
    TOKEN_SEPARATOR,
)


class ModelsDirTestCase(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.models = Path(temporary.name)

    def translator(self, **kwargs):
        kwargs.setdefault("translator_factory", FakeCt2Backend())
        kwargs.setdefault("sentencepiece_factory", FakeSpBackend())
        return LocalTranslator(models_dir=self.models, **kwargs)


class DiscoveryTest(ModelsDirTestCase):
    def test_pairs_come_from_the_model_directories(self):
        model_dir(self.models, "en-es")
        model_dir(self.models, "ko-en")

        self.assertEqual(self.translator().pairs(), ("en-es", "ko-en"))
        self.assertEqual(available_pairs(self.models), ("en-es", "ko-en"))

    def test_a_directory_without_meta_json_still_yields_a_pair(self):
        model_dir(self.models, "en-es", meta=False)

        self.assertEqual(self.translator().pairs(), ("en-es",))

    def test_meta_json_is_authoritative_for_the_pair(self):
        path = model_dir(self.models, "en-es")
        (path / "meta.json").write_text(
            '{"pair": "en-es", "source": "en", "target": "es"}', encoding="utf-8"
        )

        self.assertTrue(self.translator().supports("en", "es"))

    def test_foreign_directories_are_ignored(self):
        model_dir(self.models, "en-es")
        (self.models / "not-a-model").mkdir()

        self.assertEqual(self.translator().pairs(), ("en-es",))

    def test_a_missing_models_dir_supports_nothing(self):
        translator = LocalTranslator(
            models_dir=self.models / "absent",
            translator_factory=FakeCt2Backend(),
            sentencepiece_factory=FakeSpBackend(),
        )

        self.assertEqual(translator.pairs(), ())
        self.assertFalse(translator.supports("en", "es"))

    def test_the_default_models_dir_is_the_image_path(self):
        self.assertEqual(DEFAULT_MODELS_DIR, Path("/opt/models"))


class SupportsTest(ModelsDirTestCase):
    def test_a_direct_pair_is_supported(self):
        model_dir(self.models, "en-es")
        translator = self.translator()

        self.assertTrue(translator.supports("en", "es"))
        self.assertFalse(translator.supports("es", "en"))

    def test_a_pivot_through_english_is_supported(self):
        model_dir(self.models, "ko-en")
        model_dir(self.models, "en-es")
        translator = self.translator()

        self.assertTrue(translator.supports("ko", "es"))
        self.assertTrue(translator.supports("ko", "en"))

    def test_two_missing_legs_are_not_supported(self):
        model_dir(self.models, "en-es")
        translator = self.translator()

        self.assertFalse(translator.supports("es", "ko"))

    def test_codes_are_case_insensitive(self):
        model_dir(self.models, "en-es")
        self.assertTrue(self.translator().supports("EN", "Es"))


class TranslateTest(ModelsDirTestCase):
    def test_a_direct_pair_translates_and_names_its_model(self):
        model_dir(self.models, "en-es")
        translator = self.translator()

        result = translator.translate(["Hello world"], "en", "es")

        self.assertEqual(result, [f"es{TOKEN_SEPARATOR}Hello es{TOKEN_SEPARATOR}world"])
        self.assertEqual(translator.model, "opus-mt-en-es")
        self.assertEqual(translator.engine, "local")

    def test_the_source_gets_the_end_of_sequence_token(self):
        model_dir(self.models, "en-es")
        backend = FakeCt2Backend()
        translator = self.translator(translator_factory=backend)

        translator.translate(["Hello world"], "en", "es")

        self.assertEqual(
            backend.instances[0].batches, [[["Hello", "world", "</s>"]]]
        )

    def test_beam_size_and_a_decoding_limit_are_used(self):
        model_dir(self.models, "en-es")
        backend = FakeCt2Backend()
        translator = self.translator(translator_factory=backend)

        translator.translate(["Hello"], "en", "es")

        options = backend.instances[0].options[0]
        self.assertEqual(options["beam_size"], 4)
        self.assertGreaterEqual(options["max_decoding_length"], 64)
        self.assertNotIn("no_repeat_ngram_size", options)

    def test_the_retry_option_reaches_ctranslate2(self):
        model_dir(self.models, "en-es")
        backend = FakeCt2Backend()
        translator = self.translator(translator_factory=backend)

        translator.translate(["Hello"], "en", "es", no_repeat_ngram_size=3)

        self.assertEqual(backend.instances[0].options[0]["no_repeat_ngram_size"], 3)

    def test_texts_are_batched_by_the_configured_size(self):
        model_dir(self.models, "en-es")
        backend = FakeCt2Backend()
        translator = self.translator(translator_factory=backend, batch_size=2)

        result = translator.translate(["one", "two", "three"], "en", "es")

        self.assertEqual(len(result), 3)
        self.assertEqual(
            [len(batch) for batch in backend.instances[0].batches], [2, 1]
        )

    def test_threads_and_int8_are_passed_to_ctranslate2(self):
        model_dir(self.models, "en-es")
        backend = FakeCt2Backend()
        translator = self.translator(translator_factory=backend, threads=3)

        translator.translate(["Hello"], "en", "es")

        self.assertEqual(
            backend.instances[0].kwargs,
            {"device": "cpu", "compute_type": "int8", "inter_threads": 1, "intra_threads": 3},
        )

    def test_zero_threads_means_automatic(self):
        model_dir(self.models, "en-es")
        backend = FakeCt2Backend()
        translator = self.translator(translator_factory=backend, threads=0)

        translator.translate(["Hello"], "en", "es")

        self.assertEqual(backend.instances[0].kwargs["intra_threads"], 0)

    def test_a_model_is_loaded_once_and_reused(self):
        model_dir(self.models, "en-es")
        backend = FakeCt2Backend()
        translator = self.translator(translator_factory=backend)

        translator.translate(["one"], "en", "es")
        translator.translate(["two"], "en", "es")

        self.assertEqual(backend.names, ["opus-mt-en-es"])

    def test_close_releases_the_models(self):
        model_dir(self.models, "en-es")
        backend = FakeCt2Backend()
        translator = self.translator(translator_factory=backend)

        translator.translate(["one"], "en", "es")
        translator.close()
        translator.translate(["two"], "en", "es")

        self.assertEqual(backend.names, ["opus-mt-en-es", "opus-mt-en-es"])

    def test_a_missing_model_is_an_unsupported_pair(self):
        model_dir(self.models, "en-es")
        translator = self.translator()

        with self.assertRaises(UnsupportedPair):
            translator.translate(["Hola"], "es", "ko")

    def test_an_empty_batch_is_a_no_op(self):
        model_dir(self.models, "en-es")
        translator = self.translator()

        self.assertEqual(translator.translate([], "en", "es"), [])


class PivotTest(ModelsDirTestCase):
    def setUp(self):
        super().setUp()
        model_dir(self.models, "ko-en")
        model_dir(self.models, "en-es")
        self.backend = FakeCt2Backend()
        self.translator = self.translator(translator_factory=self.backend)

    def test_a_missing_pair_goes_through_english(self):
        result = self.translator.translate(["안녕"], "ko", "es")

        self.assertEqual(
            self.backend.names, ["opus-mt-ko-en", "opus-mt-en-es"]
        )
        self.assertTrue(result[0].startswith(f"es{TOKEN_SEPARATOR}"))
        self.assertIn("en", result[0])

    def test_the_pivot_is_named_in_the_model_line(self):
        self.translator.translate(["안녕"], "ko", "es")

        self.assertEqual(translator_model(self.translator), "opus-mt-ko-en→opus-mt-en-es")

    def test_a_batch_keeps_its_order_through_both_legs(self):
        self.backend.instances.clear()
        result = self.translator.translate(["안녕", "고마워"], "ko", "es")

        self.assertEqual(len(result), 2)
        self.assertTrue(all(text.startswith(f"es{TOKEN_SEPARATOR}") for text in result))


def translator_model(translator: LocalTranslator) -> str | None:
    """`LocalTranslator.model` is a property: read it through a helper."""
    return translator.model


class FailureTest(ModelsDirTestCase):
    def test_a_backend_that_cannot_load_the_model_is_a_failure(self):
        model_dir(self.models, "en-es")
        translator = self.translator(
            translator_factory=FakeCt2Backend(failing={"opus-mt-en-es"})
        )

        with self.assertRaises(TranslationFailed):
            translator.translate(["Hello"], "en", "es")

    def test_a_missing_library_is_an_unavailable_engine(self):
        model_dir(self.models, "en-es")

        def missing(*_args, **_kwargs):
            raise ImportError("No module named 'ctranslate2'")

        translator = self.translator(translator_factory=missing)

        with self.assertRaises(TranslationUnavailable):
            translator.translate(["Hello"], "en", "es")


class ConstantsTest(unittest.TestCase):
    def test_the_local_batch_size_is_the_documented_one(self):
        self.assertEqual(LOCAL_BATCH_SIZE, 16)
        self.assertGreaterEqual(DEFAULT_MAX_DECODING_LENGTH, 128)


if __name__ == "__main__":
    unittest.main()
