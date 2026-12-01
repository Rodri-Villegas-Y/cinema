"""The `generate` stage: transcription → translation → delivery, GPU yield (L43)."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from cinema_worker.generate_stage import (
    YIELD_RETRY_SECONDS,
    GenerateStage,
    make_yield_check,
)
from cinema_worker.transcribe import (
    LanguageNotTrusted,
    Segment,
    Transcription,
    TranscriptionFailed,
    TranscriptionUnavailable,
    TranscriptionYielded,
)
from cinema_worker.translation.base import UnsupportedPair


def fake_stats(cues=5, translated=5):
    return SimpleNamespace(
        cues=cues,
        units=cues,
        translated=translated,
        kept_source=0,
        seconds=1.0,
        engine="local",
        model="opus-mt",
    )


class FakeTranscriber:
    def __init__(
        self, device="cpu", language="es", segments=None, error=None, model_name="small"
    ):
        self.device = device
        self.language = language
        self.model_name = model_name
        self.error = error
        self.transcription = Transcription(
            language=language,
            segments=tuple(segments or [Segment(1.0, 2.0, "hola")]),
        )
        self.calls = []

    def transcribe(self, video, **kwargs):
        self.calls.append((video, kwargs))
        if self.error is not None:
            raise self.error
        return self.transcription


class StageTestCase(unittest.TestCase):
    """Shared fixtures: a fresh library tree and the stage constructor."""

    def setUp(self):
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.folder = self.root / "media" / "movies" / "Hope (2026)"
        self.folder.mkdir(parents=True)
        self.video = self.folder / "Hope (2026).mkv"
        self.video.write_bytes(b"\0" * 8)

    def job(self, languages=("es",)):
        return {"itemId": 7, "filePath": str(self.video), "languages": list(languages)}

    def build(
        self,
        transcriber,
        *,
        translator=None,
        transcode_active=None,
        yield_enabled=True,
        languages=("es",),
        reporter=None,
    ):
        return GenerateStage(
            transcriber,
            translator,
            library_dir=self.root,
            languages=languages,
            transcode_active=transcode_active,
            yield_enabled=yield_enabled,
            reporter=reporter,
        )


class GenerateStageTest(StageTestCase):
    def test_delivers_the_transcription_directly_when_the_language_matches(self):
        transcriber = FakeTranscriber(device="cpu", language="es")
        stage = self.build(transcriber)

        outcome = stage.run(self.job(), ["es"])

        self.assertIsNone(outcome.retry_after_seconds)
        self.assertEqual(len(outcome.tracks), 1)
        track = outcome.tracks[0]
        self.assertEqual(track.language, "es")
        self.assertEqual(track.source, "generated")
        self.assertTrue(track.auto_generated)
        self.assertFalse(track.fallback)
        self.assertEqual(track.path, str(self.folder / "Hope (2026).es.srt"))
        self.assertTrue(Path(track.path).is_file())
        self.assertIn("generated from transcription", outcome.detail)
        content = Path(track.path).read_text(encoding="utf-8")
        self.assertIn("00:00:01,000 --> 00:00:02,000", content)
        self.assertIn("hola", content)

    def test_translates_the_transcription_into_the_wanted_language(self):
        transcriber = FakeTranscriber(
            device="cpu", language="ko", segments=[Segment(1.0, 2.0, "안녕")]
        )
        stage = self.build(transcriber, translator=object())
        with patch(
            "cinema_worker.generate_stage.translate_srt",
            return_value=(
                "1\n00:00:01,000 --> 00:00:02,000\nhola\n",
                fake_stats(),
            ),
        ) as translate:
            outcome = stage.run(self.job(), ["es"])

        translate.assert_called_once()
        args = translate.call_args.args
        self.assertEqual(args[1], "ko")  # source language
        self.assertEqual(args[2], "es")  # target language
        self.assertEqual(len(outcome.tracks), 1)
        track = outcome.tracks[0]
        self.assertEqual(track.language, "es")
        self.assertEqual(track.source, "generated")
        self.assertTrue(track.auto_generated)
        self.assertTrue(Path(track.path).is_file())
        # The transcription source is also written for reuse.
        self.assertTrue(
            (self.folder / "Hope (2026).ko.srt").is_file()
        )

    def test_transcribes_in_the_tmdb_original_language(self):
        transcriber = FakeTranscriber(device="cpu", language="ko")
        stage = self.build(transcriber)
        job = self.job()
        job["originalLanguage"] = "ko"

        stage.run(job, ["es"])

        self.assertEqual(transcriber.calls[0][1]["language"], "ko")

    def test_an_unknown_original_language_falls_back_to_auto_detection(self):
        transcriber = FakeTranscriber(device="cpu", language="es")
        stage = self.build(transcriber)
        for value in (None, "", "xx"):
            transcriber.calls.clear()
            job = self.job()
            job["originalLanguage"] = value
            stage.run(job, ["es"])
            self.assertIsNone(transcriber.calls[0][1]["language"], value)

    def test_yields_before_transcribing_when_cuda_and_a_transcode_is_active(self):
        transcriber = FakeTranscriber(device="cuda", language="es")
        stage = self.build(transcriber, transcode_active=lambda: True)

        outcome = stage.run(self.job(), ["es"])

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(outcome.retry_after_seconds, YIELD_RETRY_SECONDS)
        self.assertIn("transcoding", outcome.detail)
        self.assertEqual(transcriber.calls, [])

    def test_defers_when_the_gpu_is_yielded_mid_transcription(self):
        transcriber = FakeTranscriber(
            device="cuda", language="es", error=TranscriptionYielded("yield")
        )
        stage = self.build(transcriber, transcode_active=lambda: False)

        outcome = stage.run(self.job(), ["es"])

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(outcome.retry_after_seconds, YIELD_RETRY_SECONDS)
        self.assertIn("transcoding", outcome.detail)

    def test_cpu_never_yields_even_when_a_transcode_is_active(self):
        transcriber = FakeTranscriber(device="cpu", language="es")
        stage = self.build(transcriber, transcode_active=lambda: True)

        outcome = stage.run(self.job(), ["es"])

        self.assertIsNone(outcome.retry_after_seconds)
        self.assertEqual(len(outcome.tracks), 1)
        self.assertEqual(len(transcriber.calls), 1)

    def test_yield_off_runs_the_gpu_transcription_anyway(self):
        transcriber = FakeTranscriber(device="cuda", language="es")
        stage = self.build(
            transcriber, transcode_active=lambda: True, yield_enabled=False
        )

        outcome = stage.run(self.job(), ["es"])

        self.assertIsNone(outcome.retry_after_seconds)
        self.assertEqual(len(outcome.tracks), 1)

    def test_transcription_unavailable_ends_none_with_a_detail(self):
        transcriber = FakeTranscriber(
            device="cpu", language="es", error=TranscriptionUnavailable("no model")
        )
        stage = self.build(transcriber)

        outcome = stage.run(self.job(), ["es"])

        self.assertEqual(outcome.tracks, ())
        self.assertIsNone(outcome.retry_after_seconds)
        self.assertIn("unavailable", outcome.detail)

    def test_transcription_failed_ends_none_with_a_detail(self):
        transcriber = FakeTranscriber(
            device="cpu", language="es", error=TranscriptionFailed("no speech")
        )
        stage = self.build(transcriber)

        outcome = stage.run(self.job(), ["es"])

        self.assertEqual(outcome.tracks, ())
        self.assertIsNone(outcome.retry_after_seconds)
        self.assertIn("failed", outcome.detail)

    def test_keeps_the_transcription_as_fallback_when_translation_fails(self):
        transcriber = FakeTranscriber(
            device="cpu", language="ko", segments=[Segment(1.0, 2.0, "안녕")]
        )
        stage = self.build(transcriber, translator=object())
        with patch(
            "cinema_worker.generate_stage.translate_srt",
            side_effect=UnsupportedPair("no ko-es pair"),
        ):
            outcome = stage.run(self.job(), ["es"])

        self.assertEqual(len(outcome.tracks), 1)
        track = outcome.tracks[0]
        self.assertEqual(track.language, "ko")
        self.assertTrue(track.fallback)
        self.assertTrue(track.auto_generated)

    def test_no_wanted_language_means_no_work(self):
        transcriber = FakeTranscriber(device="cpu", language="es")
        stage = self.build(transcriber, languages=())

        outcome = stage.run(self.job(), [])

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(transcriber.calls, [])


class _Reporter:
    def __init__(self):
        self.calls = []

    def __call__(self, item_id, state, detail=None):
        self.calls.append((item_id, state, detail))

    @property
    def details(self):
        return [detail for _item, _state, detail in self.calls if detail]


class GenerateProgressTest(StageTestCase):
    """T17b: what the stage is doing, in a short human line (L51)."""

    def test_transcribing_is_reported_with_language_model_and_device(self):
        transcriber = FakeTranscriber(device="cpu", language="ko")
        reporter = _Reporter()
        job = dict(self.job(), originalLanguage="ko")

        self.build(transcriber, reporter=reporter).run(job, ["es"])

        self.assertIn((7, "generating", "transcribing in ko (model small, cpu)"), reporter.calls)

    def test_the_transcription_is_reported_with_its_cue_count(self):
        transcriber = FakeTranscriber(
            device="cpu",
            language="es",
            segments=[Segment(1.0, 2.0, "hola"), Segment(3.0, 4.0, "adios")],
        )
        reporter = _Reporter()

        self.build(transcriber, reporter=reporter).run(self.job(), ["es"])

        self.assertIn((7, "generating", "transcribed: 2 cues"), reporter.calls)

    def test_waiting_for_a_running_playback_is_reported(self):
        transcriber = FakeTranscriber(device="cuda", language="es")
        reporter = _Reporter()

        outcome = self.build(
            transcriber, transcode_active=lambda: True, reporter=reporter
        ).run(self.job(), ["es"])

        self.assertEqual(outcome.retry_after_seconds, YIELD_RETRY_SECONDS)
        self.assertIn((7, "generating", "waiting: playback is transcoding"), reporter.calls)

    def test_a_mid_transcription_yield_is_also_reported_as_waiting(self):
        transcriber = FakeTranscriber(
            device="cuda", language="es", error=TranscriptionYielded("yield")
        )
        reporter = _Reporter()

        self.build(
            transcriber, transcode_active=lambda: False, reporter=reporter
        ).run(self.job(), ["es"])

        self.assertIn((7, "generating", "waiting: playback is transcoding"), reporter.calls)

    def test_an_untrusted_language_detection_is_reported(self):
        error = LanguageNotTrusted(
            "the language of Hope (2026).mkv was detected as 'de' with only 52% "
            "confidence; not trusting it",
            language="de",
            probability=0.52,
        )
        transcriber = FakeTranscriber(device="cpu", language="es", error=error)
        reporter = _Reporter()

        outcome = self.build(transcriber, reporter=reporter).run(self.job(), ["es"])

        self.assertIn((7, "generating", "language detection not trusted: de 52%"), reporter.calls)
        self.assertIn("transcription failed", outcome.detail or "")

    def test_a_failing_reporter_does_not_lose_the_transcription(self):
        transcriber = FakeTranscriber(device="cpu", language="es")

        def reporter(*_args, **_kwargs):
            raise RuntimeError("backend down")

        outcome = self.build(transcriber, reporter=reporter).run(self.job(), ["es"])

        self.assertEqual(len(outcome.tracks), 1)


class YieldCheckTest(unittest.TestCase):
    def test_throttles_the_probe_to_the_interval(self):
        calls = []

        def probe():
            calls.append(True)
            return True

        ticks = iter([0.0, 10.0, 30.0, 60.0])
        check = make_yield_check(probe, clock=lambda: next(ticks), interval=30.0)

        self.assertTrue(check())  # first call probes
        self.assertFalse(check())  # 10 s later, within the window
        self.assertTrue(check())  # 30 s later, window passed
        self.assertEqual(calls, [True, True])

    def test_a_probe_failure_is_fail_open(self):
        def probe():
            raise RuntimeError("backend down")

        check = make_yield_check(probe, clock=lambda: 0.0, interval=30.0)
        self.assertFalse(check())


if __name__ == "__main__":
    unittest.main()
