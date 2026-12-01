"""The `translate` stage: one more language out of the tracks we have (L40).

The stage runs after `sidecar`/`opensubtitles`, looks at what those stages left
next to the video, and translates a track it can read into every wanted
language that is still missing — preferring English as the source. It never
raises: an engine failure ends the job with the source-language track and a
`detail` instead of losing it.
"""

import logging
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker.pipeline import Pipeline, StageOutcome, Track
from cinema_worker.translation.base import (
    TranslationFailed,
    TranslationTimeout,
    TranslationUnavailable,
)
from cinema_worker.translation.stage import TRACK_SOURCE, TranslationStage
from tests.translation_fakes import FakeTranslator

BASE = "Blade Runner (1982)"
EN_SRT = "1\n00:00:01,000 --> 00:00:02,000\nHello there\n"
ES_SRT = "1\n00:00:01,000 --> 00:00:02,000\nHola\n"


class _Reporter:
    def __init__(self):
        self.calls = []

    def __call__(self, item_id, state, detail=None):
        self.calls.append((item_id, state, detail))

    @property
    def states(self):
        return [state for _item, state, _detail in self.calls]


class StageTestCase(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.library = self.root / "library"
        self.folder = self.library / "media" / "movies" / BASE
        self.folder.mkdir(parents=True)
        self.video = self.folder / f"{BASE}.mp4"
        self.video.write_bytes(b"\0" * 64)
        self.now = 0.0
        # Warnings are noise inside the suite; tests that want them opt in.
        logging.getLogger("cinema_worker.translation").setLevel(logging.ERROR)
        self.addCleanup(
            logging.getLogger("cinema_worker.translation").setLevel, logging.NOTSET
        )

    # -- helpers -----------------------------------------------------------
    def clock(self) -> float:
        return self.now

    def path(self, language: str) -> Path:
        return self.folder / f"{BASE}.{language}.srt"

    def provide(self, language: str, text: str = EN_SRT) -> Path:
        target = self.path(language)
        target.write_text(text, encoding="utf-8")
        return target

    def stage(self, translator=None, **kwargs) -> TranslationStage:
        return TranslationStage(
            translator or FakeTranslator(),
            library_dir=self.library,
            languages=("es",),
            clock=self.clock,
            logger=logging.getLogger("cinema_worker.translation.stage"),
            **kwargs,
        )

    def job(self, **overrides) -> dict:
        job = {
            "itemId": 42,
            "tmdbId": 78,
            "title": "Blade Runner",
            "year": 1982,
            "filePath": str(self.video),
            "languages": ["es"],
        }
        job.update(overrides)
        return job

    def delivered(self, language: str) -> str:
        return self.path(language).read_text(encoding="utf-8")


class NothingToDoTest(StageTestCase):
    def test_a_wanted_language_that_is_already_there_is_not_translated(self):
        self.provide("es", ES_SRT)
        translator = FakeTranslator()

        outcome = self.stage(translator).run(self.job(), ("es",))

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(translator.calls, [])
        self.assertEqual(self.delivered("es"), ES_SRT)

    def test_no_source_language_means_nothing_to_translate(self):
        translator = FakeTranslator()

        outcome = self.stage(translator).run(self.job(), ("es",))

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(translator.calls, [])

    def test_an_unknown_language_track_is_not_a_source(self):
        # `<basename>.srt` is `und`: we cannot claim to translate "unknown".
        (self.folder / f"{BASE}.srt").write_text(EN_SRT, encoding="utf-8")
        translator = FakeTranslator()

        outcome = self.stage(translator).run(self.job(), ("es",))

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(translator.calls, [])

    def test_a_video_outside_the_library_is_refused(self):
        outside = self.root / "elsewhere"
        outside.mkdir()
        video = outside / "movie.mp4"
        video.write_bytes(b"\0" * 16)
        (outside / "movie.en.srt").write_text(EN_SRT, encoding="utf-8")
        translator = FakeTranslator()

        outcome = self.stage(translator).run(self.job(filePath=str(video)), ("es",))

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(translator.calls, [])
        self.assertFalse((outside / "movie.es.srt").exists())

    def test_a_job_without_a_file_path_is_skipped(self):
        self.assertEqual(self.stage().run({"itemId": 1}, ("es",)).tracks, ())
        self.assertEqual(self.stage().run({}, ("es",)).tracks, ())


class TranslateTest(StageTestCase):
    def test_an_english_track_becomes_the_wanted_language(self):
        source = self.provide("en")
        translator = FakeTranslator()
        reporter = _Reporter()

        outcome = self.stage(translator, reporter=reporter).run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)
        track = outcome.tracks[0]
        self.assertEqual(track.language, "es")
        self.assertEqual(track.path, str(self.path("es")))
        self.assertEqual(track.source, TRACK_SOURCE)
        self.assertTrue(track.auto_generated)
        self.assertEqual(
            track.to_payload(),
            {
                "language": "es",
                "path": str(self.path("es")),
                "source": "translated",
                "autoGenerated": True,
            },
        )
        self.assertEqual(translator.calls[0].src, "en")
        self.assertEqual(translator.calls[0].tgt, "es")
        self.assertIn("HELLO THERE", self.delivered("es"))
        self.assertTrue(source.exists())
        # T17b: the state is still reported once; the detail lines follow it.
        self.assertEqual(
            [
                detail
                for _item, _state, detail in reporter.calls
                if detail is None
            ],
            [None],
        )
        self.assertEqual(reporter.calls[0], (42, "translating", None))

    def test_the_timings_of_the_source_are_copied(self):
        self.provide("en")

        self.stage().run(self.job(), ("es",))

        delivered = self.delivered("es")
        self.assertIn("00:00:01,000 --> 00:00:02,000", delivered)
        self.assertTrue(delivered.startswith("1\n00:00:01,000"))

    def test_english_is_preferred_over_another_source_language(self):
        self.provide("en")
        self.provide("fr")
        translator = FakeTranslator()

        self.stage(translator).run(self.job(), ("es",))

        self.assertEqual(translator.calls[0].src, "en")

    def test_another_supported_language_is_used_when_english_is_missing(self):
        self.provide("ko")
        translator = FakeTranslator()

        self.stage(translator).run(self.job(), ("es",))

        self.assertEqual(len(translator.calls), 1)
        self.assertEqual(translator.calls[0].src, "ko")
        self.assertTrue(self.path("es").exists())

    def test_every_missing_wanted_language_is_translated(self):
        self.provide("en")
        translator = FakeTranslator()

        outcome = self.stage(translator).run(self.job(), ("es", "fr"))

        self.assertEqual([track.language for track in outcome.tracks], ["es", "fr"])
        self.assertTrue(self.path("es").exists())
        self.assertTrue(self.path("fr").exists())

    def test_a_covered_language_is_skipped_and_the_other_translated(self):
        self.provide("es", ES_SRT)
        self.provide("en")
        translator = FakeTranslator()

        outcome = self.stage(translator).run(self.job(), ("es", "fr"))

        self.assertEqual([track.language for track in outcome.tracks], ["fr"])
        self.assertEqual(self.delivered("es"), ES_SRT)

    @unittest.skipIf(os.name != "posix", "POSIX file modes are not enforced on Windows")
    def test_the_translated_file_is_world_readable(self):
        self.provide("en")

        self.stage().run(self.job(), ("es",))

        self.assertEqual(self.path("es").stat().st_mode & 0o777, 0o644)

    def test_one_info_line_reports_cues_kept_source_seconds_and_engine(self):
        self.provide("en")

        with self.assertLogs(
            "cinema_worker.translation.stage", level="INFO"
        ) as logs:
            self.stage().run(self.job(), ("es",))

        joined = "\n".join(logs.output)
        self.assertIn("cues=1", joined)
        self.assertIn("kept_source=0", joined)
        self.assertIn("seconds=", joined)
        self.assertIn("engine=fake", joined)

    def test_a_failing_reporter_does_not_lose_the_translation(self):
        self.provide("en")

        def reporter(*_args, **_kwargs):
            raise RuntimeError("backend down")

        outcome = self.stage(reporter=reporter).run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)

    def test_the_translation_is_reported_with_its_cues_in_and_out(self):
        self.provide("en")
        reporter = _Reporter()

        self.stage(reporter=reporter).run(self.job(), ("es",))

        details = [detail for _item, _state, detail in reporter.calls if detail]
        self.assertEqual(details[0], "translating en → es (1 cue)")
        self.assertRegex(details[1], r"^translated: 1 cue in \d+\.\d s$")

    def test_every_cue_of_the_source_is_counted_before_translating(self):
        self.provide(
            "en",
            "1\n00:00:01,000 --> 00:00:02,000\nHello there\n\n"
            "2\n00:00:03,000 --> 00:00:04,000\nGeneral Kenobi\n",
        )
        reporter = _Reporter()

        self.stage(reporter=reporter).run(self.job(), ("es",))

        details = [detail for _item, _state, detail in reporter.calls if detail]
        self.assertEqual(details[0], "translating en → es (2 cues)")

    def test_an_empty_job_language_list_uses_the_configured_languages(self):
        self.provide("en")

        outcome = self.stage().run({"itemId": 7, "filePath": str(self.video)}, None)

        self.assertEqual([track.language for track in outcome.tracks], ["es"])


class NotSupportedTest(StageTestCase):
    def test_an_unsupported_pair_is_skipped(self):
        self.provide("en")
        translator = FakeTranslator(pairs={("fr", "es")})

        with self.assertLogs("cinema_worker.translation.stage", level="INFO") as logs:
            outcome = self.stage(translator).run(self.job(), ("es",))

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(translator.calls, [])
        self.assertFalse(self.path("es").exists())
        self.assertIn("no source language", "\n".join(logs.output).lower())

    def test_each_target_uses_the_best_available_source(self):
        self.provide("ko")
        self.provide("fr")
        translator = FakeTranslator(pairs={("fr", "es"), ("ko", "ja")})

        outcome = self.stage(translator).run(self.job(), ("es", "ja"))

        self.assertEqual(
            [track.language for track in outcome.tracks], ["es", "ja"], outcome.detail
        )
        self.assertEqual(translator.calls[0].src, "fr")
        self.assertEqual(translator.calls[1].src, "ko")


class EngineFailureTest(StageTestCase):
    def test_a_failing_engine_keeps_the_source_track_and_explains_itself(self):
        self.provide("en")
        translator = FakeTranslator(error=TranslationFailed("model exploded"))

        outcome = self.stage(translator).run(self.job(), ("es",))

        self.assertEqual(outcome.tracks, ())
        self.assertIsNone(outcome.retry_after_seconds)
        self.assertIn("translation failed", (outcome.detail or "").lower())
        self.assertTrue(self.path("en").exists())
        self.assertFalse(self.path("es").exists())

    def test_an_unavailable_engine_ends_the_stage_without_raising(self):
        self.provide("en")
        translator = FakeTranslator(error=TranslationUnavailable("no ctranslate2"))

        outcome = self.stage(translator).run(self.job(), ("es",))

        self.assertEqual(outcome.tracks, ())
        self.assertIn("unavailable", (outcome.detail or "").lower())

    def test_an_unexpected_error_never_escapes_the_stage(self):
        self.provide("en")
        translator = FakeTranslator(error=RuntimeError("boom"))

        outcome = self.stage(translator).run(self.job(), ("es",))

        self.assertEqual(outcome.tracks, ())
        self.assertIn("translation failed", (outcome.detail or "").lower())

    def test_the_deadline_is_reported_as_a_timeout(self):
        self.provide("en")
        translator = FakeTranslator()
        answer = translator.translate

        def translate(texts, src, tgt, **kwargs):
            self.now += 1000.0
            return answer(texts, src, tgt, **kwargs)

        translator.translate = translate  # type: ignore[method-assign]

        outcome = self.stage(translator, max_seconds=1).run(
            self.job(), ("es", "ko")
        )

        # What was already translated is delivered; the rest is reported.
        self.assertEqual([track.language for track in outcome.tracks], ["es"])
        self.assertIn("timeout", (outcome.detail or "").lower())


class PipelineTest(StageTestCase):
    """The pipeline keeps the source track and stops once everything is covered."""

    def test_the_source_language_track_is_kept_next_to_the_translated_one(self):
        source = self.provide("en")

        class Sidecar:
            name = "sidecar"
            state = "searching"

            def run(self, job, wanted):
                return [
                    Track(language="en", path=str(source), source="opensubtitles", fallback=True)
                ]

        pipeline = Pipeline(
            [Sidecar(), self.stage()], languages=("es",)
        )

        result = pipeline.run(self.job())

        self.assertEqual(result.state, "ready")
        self.assertEqual(
            [(track.language, track.source) for track in result.tracks],
            [("es", "translated"), ("en", "opensubtitles")],
        )

    def test_a_job_that_is_already_covered_never_reaches_the_stage(self):
        self.provide("es", ES_SRT)
        translator = FakeTranslator()

        subtitle = str(self.path("es"))

        class Sidecar:
            name = "sidecar"
            state = "searching"

            def run(self, job, wanted):
                return [Track(language="es", path=subtitle)]

        pipeline = Pipeline([Sidecar(), self.stage(translator)], languages=("es",))

        result = pipeline.run(self.job())

        self.assertEqual(result.state, "ready")
        self.assertEqual(translator.calls, [])


if __name__ == "__main__":
    unittest.main()
