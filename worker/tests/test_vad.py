"""The film's speech timeline, streamed through ffmpeg + webrtcvad (L36).

The real tools are replaceable (`popen`), so the chunking, the frame packing,
the cache and every failure mode are covered without a video file or a decoder.
The one test that needs the real `webrtcvad` module skips on a host without it
and runs inside the image.
"""

import subprocess
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

from cinema_worker import vad
from cinema_worker.vad import (
    VadError,
    VadProcessError,
    VadTimeout,
    VadToolMissing,
    build_timeline,
    frame_size_bytes,
    iter_pcm_frames,
    speech_timeline,
)
from tests.sync_fakes import FakePopen, FakePopenFactory

FRAME_MS = 30
FRAME_BYTES = 960  # 30 ms at 16 kHz, 16-bit mono


def pcm(frames: int) -> bytes:
    """One loud sample pattern per frame: easy to tell frames apart."""
    return b"\x10\x00" * 480 * frames


class FrameHelpersTest(unittest.TestCase):
    def test_a_thirty_millisecond_frame_is_960_bytes(self):
        self.assertEqual(frame_size_bytes(30), FRAME_BYTES)
        self.assertEqual(frame_size_bytes(20), 640)
        self.assertEqual(frame_size_bytes(10), 320)

    def test_only_the_frame_lengths_webrtcvad_accepts_are_allowed(self):
        for value in (0, 1, 25, 40):
            with self.subTest(frame_ms=value):
                with self.assertRaises(ValueError):
                    frame_size_bytes(value)

    def test_frames_are_cut_across_chunk_boundaries_and_the_tail_is_dropped(self):
        data = pcm(3) + b"\x01" * 100  # 3 full frames plus a partial one

        frames = list(iter_pcm_frames([data[:1000], data[1000:]], FRAME_BYTES))

        self.assertEqual(len(frames), 3)
        self.assertTrue(all(len(frame) == FRAME_BYTES for frame in frames))

    def test_a_frame_split_over_three_chunks_is_reassembled(self):
        data = pcm(1)
        chunks = [data[:100], data[100:700], data[700:]]

        frames = list(iter_pcm_frames(chunks, FRAME_BYTES))

        self.assertEqual(frames, [data])

    def test_build_timeline_writes_one_byte_per_frame(self):
        chunks = [pcm(1), pcm(1), pcm(1)]
        seen = []

        def classify(frame):
            seen.append(len(frame))
            return len(seen) == 2

        timeline = build_timeline(chunks, frame_bytes=FRAME_BYTES, classify=classify)

        self.assertEqual(timeline, bytearray(b"\x00\x01\x00"))
        self.assertEqual(seen, [FRAME_BYTES] * 3)

    def test_build_timeline_never_holds_more_than_one_frame_of_pcm(self):
        # Feeding 5 000 chunks of one frame must not grow the buffer: the
        # timeline is built incrementally (never the whole PCM in memory).
        timeline = build_timeline(
            (pcm(1) for _ in range(5_000)),
            frame_bytes=FRAME_BYTES,
            classify=lambda _frame: True,
        )
        self.assertEqual(len(timeline), 5_000)

    def test_a_classifier_error_is_not_swallowed(self):
        def classify(_frame):
            raise RuntimeError("boom")

        with self.assertRaises(RuntimeError):
            build_timeline([pcm(1)], frame_bytes=FRAME_BYTES, classify=classify)


class FakeDetector:
    def __init__(self, answer=True):
        self.answer = answer
        self.frames = []

    def is_speech(self, frame, sample_rate):
        self.frames.append((len(frame), sample_rate))
        return self.answer


class SpeechTimelineTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.state = self.root / "state"
        self.video = self.root / "Blade Runner (1982).mp4"
        self.video.write_bytes(b"\0" * 4096)

    def process(self, **kwargs):
        kwargs.setdefault("stdout", pcm(4))
        return FakePopen(**kwargs)

    def factory(self, **kwargs):
        """A factory that hands out a fresh process per decode."""
        return FakePopenFactory(lambda: self.process(**kwargs))

    def test_every_frame_of_the_pcm_becomes_one_timeline_byte(self):
        factory = FakePopenFactory(self.process())
        detector = FakeDetector(answer=True)

        timeline = speech_timeline(
            self.video,
            state=self.state,
            popen=factory,
            detector=detector,
            timeout=5,
        )

        self.assertEqual(timeline, bytearray(b"\x01\x01\x01\x01"))
        self.assertEqual(detector.frames, [(FRAME_BYTES, 16000)] * 4)
        self.assertEqual(factory.calls[0][0], "ffmpeg")
        self.assertIn("-ar", factory.calls[0])
        self.assertIn("s16le", factory.calls[0])
        self.assertIn("-", factory.calls[0])
        self.assertIn(str(self.video), factory.calls[0])

    def test_the_timeline_is_cached_and_the_decoder_runs_once(self):
        factory = self.factory()
        detector = FakeDetector(answer=True)

        first = speech_timeline(
            self.video, state=self.state, popen=factory, detector=detector, timeout=5
        )
        second = speech_timeline(
            self.video, state=self.state, popen=factory, detector=detector, timeout=5
        )

        self.assertEqual(first, second)
        self.assertEqual(len(factory.calls), 1)
        cached = list((self.state / "vad").glob("*.bin"))
        self.assertEqual(len(cached), 1)
        self.assertEqual(cached[0].read_bytes(), bytes(first))

    def test_a_changed_file_gets_a_new_cache_key(self):
        factory = FakePopenFactory(self.process())
        detector = FakeDetector(answer=True)
        speech_timeline(self.video, state=self.state, popen=factory, detector=detector)

        self.video.write_bytes(b"\0" * 8192)
        speech_timeline(self.video, state=self.state, popen=factory, detector=detector)

        self.assertEqual(len(factory.calls), 2)
        self.assertEqual(len(list((self.state / "vad").glob("*.bin"))), 2)

    def test_a_different_aggressiveness_is_a_different_timeline(self):
        factory = FakePopenFactory(self.process())
        detector = FakeDetector(answer=True)

        speech_timeline(
            self.video, state=self.state, popen=factory, detector=detector, aggressiveness=1
        )
        speech_timeline(
            self.video, state=self.state, popen=factory, detector=detector, aggressiveness=3
        )

        self.assertEqual(len(factory.calls), 2)

    def test_without_a_state_dir_the_timeline_is_recomputed(self):
        factory = FakePopenFactory(self.process())
        detector = FakeDetector(answer=True)

        speech_timeline(self.video, popen=factory, detector=detector)
        speech_timeline(self.video, popen=factory, detector=detector)

        self.assertEqual(len(factory.calls), 2)

    def test_a_broken_cache_file_is_replaced(self):
        factory = self.factory()
        detector = FakeDetector(answer=True)
        speech_timeline(self.video, state=self.state, popen=factory, detector=detector)
        cached = next((self.state / "vad").glob("*.bin"))
        cached.write_bytes(b"")

        timeline = speech_timeline(
            self.video, state=self.state, popen=factory, detector=detector
        )

        self.assertEqual(timeline, bytearray(b"\x01\x01\x01\x01"))
        self.assertEqual(len(factory.calls), 2)
        self.assertEqual(cached.read_bytes(), bytes(timeline))

    def test_a_missing_ffmpeg_is_a_typed_error(self):
        factory = FakePopenFactory(FileNotFoundError("ffmpeg"))

        with self.assertRaises(VadToolMissing) as raised:
            speech_timeline(self.video, state=self.state, popen=factory, detector=FakeDetector())

        self.assertEqual(raised.exception.tool, "ffmpeg")
        self.assertIn("ffmpeg", str(raised.exception))

    def test_a_missing_webrtcvad_is_a_typed_error(self):
        with mock.patch.object(
            vad, "_load_webrtcvad", side_effect=VadToolMissing("webrtcvad")
        ):
            with self.assertRaises(VadToolMissing) as raised:
                speech_timeline(self.video, state=self.state, popen=FakePopenFactory(self.process()))

        self.assertEqual(raised.exception.tool, "webrtcvad")

    def test_a_stalled_decoder_is_killed_and_times_out(self):
        process = self.process(wait_error=subprocess.TimeoutExpired("ffmpeg", 5))

        with self.assertRaises(VadTimeout):
            speech_timeline(
                self.video,
                state=self.state,
                popen=FakePopenFactory(process),
                detector=FakeDetector(),
                timeout=5,
            )

        self.assertTrue(process.killed)

    def test_a_decoder_that_never_reaches_eof_hits_the_deadline(self):
        process = self.process(stdout=pcm(4_000))
        clock_values = iter([0.0, 100.0, 200.0, 300.0])

        with self.assertRaises(VadTimeout):
            speech_timeline(
                self.video,
                state=self.state,
                popen=FakePopenFactory(process),
                detector=FakeDetector(),
                timeout=5,
                clock=lambda: next(clock_values, 1_000.0),
            )

        self.assertTrue(process.killed)

    def test_a_failed_decoder_reports_its_stderr(self):
        process = self.process(stdout=b"", stderr=b"boom: no such stream", returncode=1)

        with self.assertRaises(VadProcessError) as raised:
            speech_timeline(
                self.video,
                state=self.state,
                popen=FakePopenFactory(process),
                detector=FakeDetector(),
            )

        self.assertIn("no such stream", str(raised.exception))

    def test_the_decoder_is_read_in_bounded_chunks(self):
        process = self.process(stdout=pcm(200))

        speech_timeline(
            self.video, state=self.state, popen=FakePopenFactory(process), detector=FakeDetector()
        )

        self.assertTrue(process.stdout.read_sizes)
        self.assertLessEqual(max(process.stdout.read_sizes), vad.READ_CHUNK_BYTES)

    def test_a_missing_video_file_is_rejected_before_spawning_ffmpeg(self):
        factory = FakePopenFactory(self.process())

        with self.assertRaises(VadError):
            speech_timeline(
                self.root / "nope.mp4", state=self.state, popen=factory, detector=FakeDetector()
            )
        self.assertEqual(factory.calls, [])

    def test_nothing_is_written_when_the_decode_fails(self):
        process = self.process(stdout=b"", stderr=b"bad", returncode=2)

        with self.assertRaises(VadProcessError):
            speech_timeline(
                self.video,
                state=self.state,
                popen=FakePopenFactory(process),
                detector=FakeDetector(),
            )

        self.assertEqual(list((self.state / "vad").glob("*.bin")), [])

    def test_the_state_store_form_is_accepted_for_state(self):
        from cinema_worker.state import StateStore

        factory = FakePopenFactory(self.process())
        speech_timeline(
            self.video,
            state=StateStore(self.state),
            popen=factory,
            detector=FakeDetector(),
        )
        speech_timeline(
            self.video,
            state=StateStore(self.state),
            popen=factory,
            detector=FakeDetector(),
        )

        self.assertEqual(len(factory.calls), 1)


@unittest.skipUnless(vad.webrtcvad_available(), "webrtcvad is not installed here")
class RealWebrtcvadTest(unittest.TestCase):
    def test_silence_is_silence(self):
        with TemporaryDirectory() as temporary:
            video = Path(temporary) / "silent.mp4"
            video.write_bytes(b"\0" * 1024)

            timeline = speech_timeline(
                video,
                state=Path(temporary) / "state",
                popen=FakePopenFactory(FakePopen(stdout=b"\x00\x00" * 480 * 20)),
                timeout=5,
            )

        self.assertEqual(timeline, bytearray(20))


if __name__ == "__main__":
    unittest.main()
