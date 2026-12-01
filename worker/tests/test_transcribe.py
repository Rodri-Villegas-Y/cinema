"""faster-whisper transcriber: capability, SRT formatting, transcription (L43)."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from cinema_worker.transcribe import (
    Capability,
    LanguageNotTrusted,
    Segment,
    Transcriber,
    Transcription,
    TranscriptionFailed,
    TranscriptionUnavailable,
    TranscriptionYielded,
    format_timestamp,
    whisper_language,
    resolve_capability,
    segments_to_srt,
)


class CapabilityTest(unittest.TestCase):
    def test_auto_device_probes_cuda(self):
        self.assertEqual(
            resolve_capability("auto", "auto", probe=lambda: True),
            Capability("cuda", "large-v3", "int8_float16"),
        )
        self.assertEqual(
            resolve_capability("auto", "auto", probe=lambda: False),
            Capability("cpu", "small", "int8"),
        )

    def test_explicit_device_never_probes(self):
        def probe():
            raise AssertionError("must not be called")

        self.assertEqual(
            resolve_capability("cpu", "auto", probe=probe),
            Capability("cpu", "small", "int8"),
        )
        self.assertEqual(
            resolve_capability("cuda", "auto", probe=probe),
            Capability("cuda", "large-v3", "int8_float16"),
        )

    def test_explicit_model_is_respected(self):
        self.assertEqual(
            resolve_capability("cuda", "medium", probe=lambda: True),
            Capability("cuda", "medium", "int8_float16"),
        )
        self.assertEqual(
            resolve_capability("cpu", "large-v3", probe=lambda: False),
            Capability("cpu", "large-v3", "int8"),
        )

    def test_unknown_model_falls_back_to_the_per_device_default(self):
        self.assertEqual(
            resolve_capability("cuda", "huge", probe=lambda: True),
            Capability("cuda", "large-v3", "int8_float16"),
        )
        self.assertEqual(
            resolve_capability("cpu", "huge", probe=lambda: False),
            Capability("cpu", "small", "int8"),
        )


class WhisperLanguageTest(unittest.TestCase):
    def test_tmdb_codes_map_to_whisper_codes(self):
        self.assertEqual(whisper_language("ko"), "ko")
        self.assertEqual(whisper_language(" EN "), "en")
        # TMDB uses `cn` for Cantonese; Whisper calls it `yue`.
        self.assertEqual(whisper_language("cn"), "yue")

    def test_unknown_or_no_language_means_auto_detection(self):
        for value in (None, "", "xx", "  ", "auto"):
            self.assertIsNone(whisper_language(value), value)


class FormatTimestampTest(unittest.TestCase):
    def test_typical_values(self):
        self.assertEqual(format_timestamp(0), "00:00:00,000")
        self.assertEqual(format_timestamp(1.5), "00:00:01,500")
        self.assertEqual(format_timestamp(123.456), "00:02:03,456")

    def test_hours_roll_over(self):
        self.assertEqual(format_timestamp(3_723.999), "01:02:03,999")

    def test_negative_clamps_to_zero(self):
        self.assertEqual(format_timestamp(-5), "00:00:00,000")


class SegmentsToSrtTest(unittest.TestCase):
    def test_renders_cues_with_1_based_index(self):
        text = segments_to_srt(
            [
                Segment(1.0, 2.5, "first"),
                Segment(3.0, 4.0, "second"),
            ]
        )
        self.assertEqual(
            text,
            "1\n00:00:01,000 --> 00:00:02,500\nfirst\n\n"
            "2\n00:00:03,000 --> 00:00:04,000\nsecond\n\n",
        )

    def test_empty_and_whitespace_text_is_skipped(self):
        text = segments_to_srt([Segment(1.0, 2.0, "  "), Segment(3.0, 4.0, "ok")])
        self.assertEqual(text, "1\n00:00:03,000 --> 00:00:04,000\nok\n\n")

    def test_no_segments_is_an_empty_document(self):
        self.assertEqual(segments_to_srt([]), "")


def make_model(segments, info):
    """A `WhisperModel` double: a factory that records every instance it builds."""
    created = []

    class FakeModel:
        def __init__(self, name, **kwargs):
            self.name = name
            self.kwargs = kwargs
            self.calls = []
            created.append(self)

        def transcribe(self, path, **kwargs):
            self.calls.append((path, kwargs))
            return iter(segments), info

    factory = FakeModel
    factory.created = created  # type: ignore[attr-defined]
    return factory


def make_segment(start, end, text):
    return SimpleNamespace(start=start, end=end, text=text)


class TranscriberTest(unittest.TestCase):
    def make_video(self, root):
        video = Path(root) / "movie.mkv"
        video.write_bytes(b"\0" * 8)
        return video

    def build(self, *, segments, info, model_factory, video, **kwargs):
        transcriber = Transcriber(
            model="small",
            device="cpu",
            compute_type="int8",
            models_dir="/state/models",
            model_factory=model_factory,
            **kwargs,
        )
        return transcriber

    def test_loads_the_model_lazily_and_transcribes(self):
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)
            model = make_model(
                [make_segment(1.0, 2.0, "  hello  "), make_segment(3.0, 4.0, "world")],
                SimpleNamespace(language="ko", duration=120.0),
            )
            transcriber = self.build(
                segments=[],
                info=None,
                model_factory=model,
                video=video,
            )
            result = transcriber.transcribe(video)

        self.assertEqual(result.language, "ko")
        self.assertEqual(result.duration, 120.0)
        self.assertEqual(
            result.segments,
            (Segment(1.0, 2.0, "hello"), Segment(3.0, 4.0, "world")),
        )
        built = model.created[0]
        # VAD is always on, the language is auto-detected.
        self.assertEqual(built.calls[0][1]["vad_filter"], True)
        self.assertEqual(built.calls[0][1]["language"], None)
        # The model was built with the resolved device/compute type.
        self.assertEqual(built.kwargs["device"], "cpu")
        self.assertEqual(built.kwargs["compute_type"], "int8")
        self.assertEqual(built.kwargs["download_root"], "/state/models")

    def test_auto_detection_looks_at_several_segments(self):
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)
            model = make_model(
                [make_segment(1.0, 2.0, "hi")],
                SimpleNamespace(language="en", duration=5.0, language_probability=0.95),
            )
            transcriber = self.build(
                segments=[], info=None, model_factory=model, video=video
            )
            transcriber.transcribe(video)
        kwargs = model.created[0].calls[0][1]
        self.assertIsNone(kwargs["language"])
        self.assertGreater(kwargs["language_detection_segments"], 1)

    def test_a_forced_language_skips_detection_and_is_passed_through(self):
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)
            model = make_model(
                [make_segment(1.0, 2.0, "안녕")],
                SimpleNamespace(language="ko", duration=5.0, language_probability=1.0),
            )
            transcriber = self.build(
                segments=[], info=None, model_factory=model, video=video
            )
            transcriber.transcribe(video, language="ko")
        self.assertEqual(model.created[0].calls[0][1]["language"], "ko")

    def test_a_low_confidence_detected_language_is_refused(self):
        # An English clip detected as German (L49) must not become a track.
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)
            model = make_model(
                [make_segment(1.0, 2.0, "Zeichnosecken")],
                SimpleNamespace(language="de", duration=5.0, language_probability=0.31),
            )
            transcriber = self.build(
                segments=[], info=None, model_factory=model, video=video
            )
            with self.assertRaises(TranscriptionFailed):
                transcriber.transcribe(video)

    def test_the_untrusted_language_failure_carries_language_and_probability(self):
        # T17b: the `generate` stage reports `language detection not trusted:
        # de 52%`, so the failure has to carry both numbers.
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)
            model = make_model(
                [make_segment(1.0, 2.0, "Zeichnosecken")],
                SimpleNamespace(language="de", duration=5.0, language_probability=0.52),
            )
            transcriber = self.build(
                segments=[], info=None, model_factory=model, video=video
            )
            with self.assertRaises(LanguageNotTrusted) as caught:
                transcriber.transcribe(video)

        self.assertEqual(caught.exception.language, "de")
        self.assertAlmostEqual(caught.exception.probability, 0.52)

    def test_a_low_confidence_is_accepted_when_the_language_was_forced(self):
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)
            model = make_model(
                [make_segment(1.0, 2.0, "x")],
                SimpleNamespace(language="ko", duration=5.0, language_probability=0.2),
            )
            transcriber = self.build(
                segments=[], info=None, model_factory=model, video=video
            )
            result = transcriber.transcribe(video, language="ko")
        self.assertEqual(result.language, "ko")

    def test_skips_segments_with_no_text(self):
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)
            model = make_model(
                [make_segment(1.0, 2.0, "   "), make_segment(3.0, 4.0, "ok")],
                SimpleNamespace(language="en", duration=10.0),
            )
            transcriber = self.build(
                segments=[], info=None, model_factory=model, video=video
            )
            result = transcriber.transcribe(video)
        self.assertEqual([segment.text for segment in result.segments], ["ok"])

    def test_no_speech_is_a_failure(self):
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)
            model = make_model([], SimpleNamespace(language="en", duration=1.0))
            transcriber = self.build(
                segments=[], info=None, model_factory=model, video=video
            )
            with self.assertRaises(TranscriptionFailed):
                transcriber.transcribe(video)

    def test_a_missing_model_is_unavailable(self):
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)

            def factory(*_args, **_kwargs):
                raise TranscriptionUnavailable("no faster-whisper")

            transcriber = self.build(
                segments=[], info=None, model_factory=factory, video=video
            )
            with self.assertRaises(TranscriptionUnavailable):
                transcriber.transcribe(video)

    def test_a_model_that_cannot_load_is_unavailable(self):
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)

            def factory(*_args, **_kwargs):
                raise RuntimeError("no CUDA device")

            transcriber = self.build(
                segments=[], info=None, model_factory=factory, video=video
            )
            with self.assertRaises(TranscriptionUnavailable):
                transcriber.transcribe(video)

    def test_pause_check_fires_a_yield(self):
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)
            model = make_model(
                [make_segment(1.0, 2.0, "x")],
                SimpleNamespace(language="en", duration=1.0),
            )
            transcriber = self.build(
                segments=[], info=None, model_factory=model, video=video
            )
            with self.assertRaises(TranscriptionYielded):
                transcriber.transcribe(video, pause_check=lambda: True)

    def test_deadline_fires_a_failure(self):
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)
            model = make_model(
                [
                    make_segment(1.0, 2.0, "a"),
                    make_segment(3.0, 4.0, "b"),
                ],
                SimpleNamespace(language="en", duration=4.0),
            )
            transcriber = self.build(
                segments=[], info=None, model_factory=model, video=video
            )
            ticks = iter([0.0, 100.0])
            with self.assertRaises(TranscriptionFailed):
                transcriber.transcribe(
                    video, deadline=50.0, clock=lambda: next(ticks)
                )

    def test_an_error_while_consuming_segments_is_a_transcription_failure(self):
        # faster-whisper's segment iterator is lazy: a decoder/CUDA failure can
        # surface on iteration, not at the `transcribe` call. It must still
        # surface as TranscriptionFailed so the generate stage ends `none`.
        with TemporaryDirectory() as temporary:
            video = self.make_video(temporary)

            class BrokenModel:
                def __init__(self, *_args, **_kwargs):
                    pass

                def transcribe(self, _path, **_kwargs):
                    def segments():
                        yield make_segment(1.0, 2.0, "ok")
                        raise RuntimeError("CUDA decode failed")

                    return segments(), SimpleNamespace(language="en", duration=2.0)

            transcriber = self.build(
                segments=[], info=None, model_factory=BrokenModel, video=video
            )
            with self.assertRaises(TranscriptionFailed):
                transcriber.transcribe(video)

    def test_missing_video_is_a_failure_before_transcribing(self):
        with TemporaryDirectory() as temporary:
            model = make_model([], SimpleNamespace(language="en", duration=1.0))
            transcriber = self.build(
                segments=[], info=None, model_factory=model, video=Path(temporary)
            )
            with self.assertRaises(TranscriptionFailed):
                transcriber.transcribe(Path(temporary) / "missing.mkv")
        self.assertEqual(model.created, [])


if __name__ == "__main__":
    unittest.main()
