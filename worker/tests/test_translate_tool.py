"""The translation CLI: `translate` one SRT, or list the local `pairs` (L40).

JSON on stdout (so it can be piped), human lines on stderr, non-zero exit on
failure — the same shape as `synctool`. The engine is injectable, so the CLI is
tested without `ctranslate2` or a chat server.
"""

import contextlib
import io
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker.config import load_config
from cinema_worker.translation.base import (
    TranslationFailed,
    TranslationUnavailable,
    UnsupportedPair,
)
from cinema_worker.translate_tool import main
from tests.translation_fakes import FakeTranslator, model_dir

SRT = (
    "1\n00:00:01,000 --> 00:00:02,000\nHello there\n\n"
    "2\n00:00:03,000 --> 00:00:04,000\n<i>Goodbye</i>\n"
)


class CliTestCase(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.source = self.root / "movie.en.srt"
        self.source.write_text(SRT, encoding="utf-8")
        self.target = self.root / "movie.es.srt"

    def run_cli(self, argv, **kwargs):
        out, err = io.StringIO(), io.StringIO()
        code = main(argv, out=out, err=err, **kwargs)
        return code, out.getvalue(), err.getvalue()


class TranslateCommandTest(CliTestCase):
    def test_a_subtitle_is_translated_and_the_stats_are_json_on_stdout(self):
        translator = FakeTranslator()

        code, stdout, _stderr = self.run_cli(
            [
                "translate",
                str(self.source),
                str(self.target),
                "--from",
                "en",
                "--to",
                "es",
            ],
            translator=translator,
        )

        self.assertEqual(code, 0)
        payload = json.loads(stdout)
        self.assertEqual(payload["cues"], 2)
        self.assertEqual(payload["translated"], 2)
        self.assertEqual(payload["kept_source"], 0)
        self.assertIn("seconds", payload)
        self.assertIn("cues_per_second", payload)
        self.assertEqual(payload["engine"], "fake")
        self.assertEqual(payload["model"], "fake-model")
        text = self.target.read_text(encoding="utf-8")
        self.assertIn("HELLO THERE", text)
        self.assertIn("<i>GOODBYE</i>", text)

    def test_logs_go_to_stderr_and_stdout_stays_parseable(self):
        _code, stdout, stderr = self.run_cli(
            ["translate", str(self.source), str(self.target), "--from", "en", "--to", "es"],
            translator=FakeTranslator(),
        )

        json.loads(stdout)
        self.assertIn("INFO", stderr)
        self.assertIn("translated", stderr)

    def test_the_batch_size_option_reaches_the_engine(self):
        translator = FakeTranslator()

        self.run_cli(
            [
                "translate",
                str(self.source),
                str(self.target),
                "--from",
                "en",
                "--to",
                "es",
                "--batch-size",
                "1",
            ],
            translator=translator,
        )

        self.assertEqual([len(batch) for batch in translator.batches], [1, 1])

    def test_an_unsupported_pair_exits_non_zero_and_writes_nothing(self):
        code, stdout, stderr = self.run_cli(
            ["translate", str(self.source), str(self.target), "--from", "es", "--to", "ko"],
            translator=FakeTranslator(error=UnsupportedPair("no model")),
        )

        self.assertEqual(code, 1)
        self.assertEqual(stdout, "")
        self.assertIn("no model", stderr)
        self.assertFalse(self.target.exists())

    def test_a_missing_input_file_exits_non_zero(self):
        code, _stdout, stderr = self.run_cli(
            [
                "translate",
                str(self.root / "absent.srt"),
                str(self.target),
                "--from",
                "en",
                "--to",
                "es",
            ],
            translator=FakeTranslator(),
        )

        self.assertEqual(code, 1)
        self.assertIn("does not exist", stderr)

    def test_an_engine_failure_exits_non_zero(self):
        code, _stdout, stderr = self.run_cli(
            ["translate", str(self.source), str(self.target), "--from", "en", "--to", "es"],
            translator=FakeTranslator(error=TranslationUnavailable("model exploded")),
        )

        self.assertEqual(code, 1)
        self.assertIn("model exploded", stderr)

    def test_a_run_that_translated_no_cue_fails_and_writes_nothing(self):
        code, _stdout, stderr = self.run_cli(
            ["translate", str(self.source), str(self.target), "--from", "en", "--to", "es"],
            translator=FakeTranslator(error=TranslationFailed("model exploded")),
        )

        self.assertEqual(code, 1)
        self.assertIn("translated none", stderr)
        self.assertFalse(self.target.exists())

    def test_the_language_options_are_required(self):
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as raised:
                main(["translate", str(self.source), str(self.target)])
        self.assertEqual(raised.exception.code, 2)

    def test_translation_off_is_an_error(self):
        code, _stdout, stderr = self.run_cli(
            ["translate", str(self.source), str(self.target), "--from", "en", "--to", "es"],
            config=load_config({"TRANSLATION_ENGINE": "off"}),
        )

        self.assertEqual(code, 1)
        self.assertIn("off", stderr.lower())

    def test_the_engine_option_overrides_the_environment(self):
        code, stdout, _stderr = self.run_cli(
            [
                "translate",
                str(self.source),
                str(self.target),
                "--from",
                "en",
                "--to",
                "es",
                "--engine",
                "ollama",
            ],
            config=load_config(
                {
                    "TRANSLATION_ENGINE": "off",
                    "TRANSLATION_MODEL": "llama3",
                    "OLLAMA_BASE_URL": "http://127.0.0.1:9",
                }
            ),
            translator=FakeTranslator(),
        )

        self.assertEqual(code, 0)
        self.assertEqual(json.loads(stdout)["cues"], 2)


class PairsCommandTest(CliTestCase):
    def test_the_available_local_pairs_are_listed_as_json(self):
        models = self.root / "models"
        model_dir(models, "en-es")
        model_dir(models, "ko-en")

        code, stdout, _stderr = self.run_cli(
            ["pairs"], config=load_config({"TRANSLATION_MODELS_DIR": str(models)})
        )

        self.assertEqual(code, 0)
        payload = json.loads(stdout)
        self.assertEqual(payload["models_dir"], str(models))
        self.assertEqual(payload["pairs"], ["en-es", "ko-en"])

    def test_an_empty_models_dir_is_not_an_error(self):
        models = self.root / "models"
        models.mkdir()

        code, stdout, _stderr = self.run_cli(
            ["pairs"], config=load_config({"TRANSLATION_MODELS_DIR": str(models)})
        )

        self.assertEqual(code, 0)
        self.assertEqual(json.loads(stdout)["pairs"], [])

    def test_pairs_needs_no_ctranslate2(self):
        models = self.root / "models"
        model_dir(models, "en-es")

        def missing(*_args, **_kwargs):
            raise AssertionError("the pairs command must not load a model")

        code, _stdout, _stderr = self.run_cli(
            ["pairs"],
            config=load_config({"TRANSLATION_MODELS_DIR": str(models)}),
            translator=missing,
        )

        self.assertEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
