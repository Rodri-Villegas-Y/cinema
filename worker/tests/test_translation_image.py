"""The real OPUS-MT model: only the worker image has it (T13, design L40).

The image build runs `python -m cinema_worker.translation.smoke` before the unit
suite, which is the hard gate. This test adds the same guarantee to the suite
(`docker compose run --rm worker python -m unittest discover -s tests`) and
skips cleanly on a host without `ctranslate2`/`sentencepiece` or without the
converted models.
"""

import os
import unittest
from pathlib import Path

from cinema_worker.translation.local import (
    DEFAULT_MODELS_DIR,
    LocalTranslator,
    available_pairs,
)

MODELS_DIR = Path(os.environ.get("TRANSLATION_MODELS_DIR") or DEFAULT_MODELS_DIR)
PAIRS = available_pairs(MODELS_DIR)


def _libraries_available() -> bool:
    try:
        import ctranslate2  # noqa: F401
        import sentencepiece  # noqa: F401
    except ImportError:
        return False
    return True


@unittest.skipUnless(
    PAIRS and _libraries_available(),
    "the local OPUS-MT models and ctranslate2 only exist in the worker image",
)
class RealModelTest(unittest.TestCase):
    def test_english_to_spanish_says_hola(self):
        if "en-es" not in PAIRS:
            self.skipTest("this image was built without the en-es pair")

        translator = LocalTranslator(models_dir=MODELS_DIR, threads=2)
        try:
            output = translator.translate(["Hello, how are you?"], "en", "es")
        finally:
            translator.close()

        self.assertEqual(len(output), 1)
        self.assertIn("hola", output[0].lower(), output[0])

    def test_every_built_pair_loads(self):
        translator = LocalTranslator(models_dir=MODELS_DIR, threads=1)
        try:
            for pair in PAIRS:
                with self.subTest(pair=pair):
                    self.assertTrue(translator.supports(*pair.split("-")))
        finally:
            translator.close()


if __name__ == "__main__":
    unittest.main()
