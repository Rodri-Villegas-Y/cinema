"""The verdict a candidate gets: as-is, alass, ffsubsync, or rejected (L36).

The real scoring runs on synthetic timelines and the real sync wrappers run
against a fake `runner`, so the whole decision path of the stage is covered:
score before → alass → score after → ffsubsync → score after → verdict.
"""

import logging
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker.scoring import accept
from cinema_worker.sync_validator import (
    METHOD_ALASS,
    METHOD_ASIS,
    METHOD_FFSUBSYNC,
    SyncValidator,
    Verdict,
)
from cinema_worker.syncers import shift_srt
from cinema_worker.vad import VadTimeout, VadToolMissing
from tests.sync_fakes import (
    CompletedProcess,
    cues_from_timeline,
    fails,
    FakeRunner,
    RecordingSpeech,
    shifted,
    srt_from_cues,
    timeline_from_bursts,
    writes,
)

FRAME_MS = 30
SPEECH = timeline_from_bursts(
    [(1, 3), (6, 9), (12, 15), (18, 21)], int(round(30 * 1000 / FRAME_MS))
)
GOOD_CUES = cues_from_timeline(SPEECH, frame_ms=FRAME_MS)
GOOD_SRT = srt_from_cues(GOOD_CUES)
LATE_SRT = srt_from_cues(shifted(GOOD_CUES, 4.0))
ES_SRT = "1\n00:00:01,000 --> 00:00:03,000\nEl señor canta.\n"


def moves_a_block(cues, *, block=1, seconds=60.0):
    """`block` leading cues pushed `seconds` away from the rest (L38)."""
    moved = list(cues)
    for index in range(block):
        start, end = moved[index]
        moved[index] = (start + seconds, end + seconds)
    return moved


BLOCK_MOVED_SRT = srt_from_cues(
    moves_a_block([(1.0, 3.0), *GOOD_CUES[1:]])
)  # what alass's own default did


def writes_per_command(texts):
    """A runner handler that writes `texts[command]` and succeeds."""

    def handler(argv, _kwargs):
        Path(argv[-1]).write_text(
            texts[Path(argv[0]).name], encoding="utf-8", newline="\n"
        )
        return CompletedProcess()

    return handler


class ValidatorTestCase(unittest.TestCase):
    def setUp(self):
        # A rejected candidate logs one line per tool; the tests that assert
        # those lines opt back in with `assertLogs`.
        logging.getLogger("cinema_worker").setLevel(logging.ERROR)
        self.addCleanup(logging.getLogger("cinema_worker").setLevel, logging.NOTSET)
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.state = self.root / "state"
        self.work = self.root / "work"
        self.video = self.root / "Blade Runner (1982).mp4"
        self.video.write_bytes(b"\0" * 4096)
        self.subtitle = self.state / "cache" / "opensubtitles" / "555.srt"

    def write(self, text: str) -> Path:
        self.subtitle.parent.mkdir(parents=True, exist_ok=True)
        self.subtitle.write_text(text, encoding="utf-8", newline="\n")
        return self.subtitle

    def validator(self, *, runner=None, speech=None, **kwargs):
        return SyncValidator(
            speech=speech or RecordingSpeech(SPEECH),
            state_dir=self.state,
            runner=runner or FakeRunner(),
            work_dir=self.work,
            **kwargs,
        )


class AsIsTest(ValidatorTestCase):
    def test_a_well_synced_subtitle_is_accepted_without_running_a_tool(self):
        runner = FakeRunner()

        verdict = self.validator(runner=runner)(self.video, self.write(GOOD_SRT))

        self.assertTrue(verdict.accepted)
        self.assertEqual(verdict.method, METHOD_ASIS)
        self.assertEqual(verdict.text, GOOD_SRT)
        self.assertEqual(runner.calls, [])
        self.assertGreater(verdict.score_after, 0.9)
        self.assertGreaterEqual(verdict.metrics["peak_ratio"], 1.0)
        self.assertIn("in sync", verdict.detail)

    def test_the_raw_file_is_not_rewritten_when_it_is_already_good(self):
        path = self.write(GOOD_SRT)

        verdict = self.validator()(self.video, path)

        self.assertEqual(verdict.text, GOOD_SRT)
        self.assertEqual(path.read_text(encoding="utf-8"), GOOD_SRT)

    def test_metrics_carry_every_documented_key(self):
        verdict = self.validator()(self.video, self.write(GOOD_SRT))

        self.assertEqual(
            set(verdict.metrics),
            {
                "overlap",
                "coverage",
                "f1",
                "best_lag_s",
                "peak_ratio",
                "cue_count",
                "speech_ratio",
            },
        )


class AlassTest(ValidatorTestCase):
    def test_a_shifted_subtitle_is_fixed_by_alass(self):
        runner = FakeRunner(writes(GOOD_SRT))

        verdict = self.validator(runner=runner)(self.video, self.write(LATE_SRT))

        self.assertTrue(verdict.accepted)
        self.assertEqual(verdict.method, METHOD_ALASS)
        self.assertEqual(verdict.text, GOOD_SRT)
        self.assertEqual(runner.commands, ["alass"])
        self.assertLess(verdict.score_before, 0.5)
        self.assertGreater(verdict.score_after, 0.9)
        self.assertAlmostEqual(verdict.metrics["best_lag_s"], 0.0)
        self.assertIn("alass", verdict.detail)

    def test_the_tools_receive_a_utf8_copy_of_the_candidate(self):
        seen = {}

        def handler(argv, _kwargs):
            # `alass --split-penalty 30 <video> <in> <out>`: the paths are last.
            seen["input"] = Path(argv[-2]).read_text(encoding="utf-8")
            Path(argv[-1]).write_text(
                shift_srt(seen["input"], -4.0), encoding="utf-8", newline="\n"
            )
            return CompletedProcess()

        # A Latin-1 file that is also 4 s late: it must fail the as-is check
        # (measured lag) so that a sync tool actually runs and receives it.
        late_latin1 = LATE_SRT.rstrip("\n") + (
            "\n\n99\n00:09:00,000 --> 00:09:02,000\nEl señor canta.\n"
        )
        self.subtitle.parent.mkdir(parents=True, exist_ok=True)
        self.subtitle.write_bytes(late_latin1.encode("latin-1"))

        verdict = self.validator(runner=FakeRunner(handler))(self.video, self.subtitle)

        self.assertIn("El señor canta.", seen["input"])
        self.assertTrue(verdict.accepted)

    def test_a_synced_variant_that_does_not_improve_enough_falls_through(self):
        # alass writes the same late text back: still rejected, so ffsubsync runs.
        runner = FakeRunner(writes(LATE_SRT))

        verdict = self.validator(runner=runner)(self.video, self.write(LATE_SRT))

        self.assertFalse(verdict.accepted)
        self.assertEqual(runner.commands, ["alass", "ffs"])

    def test_an_alass_failure_is_logged_and_ffsubsync_still_runs(self):
        def handler(argv, _kwargs):
            if Path(argv[0]).name == "alass":
                return CompletedProcess(returncode=1, stderr="no subtitle track")
            Path(argv[-1]).write_text(GOOD_SRT, encoding="utf-8", newline="\n")
            return CompletedProcess()

        runner = FakeRunner(handler)

        with self.assertLogs("cinema_worker", level="WARNING") as logs:
            verdict = self.validator(runner=runner)(self.video, self.write(LATE_SRT))

        self.assertTrue(verdict.accepted)
        self.assertEqual(verdict.method, METHOD_FFSUBSYNC)
        self.assertEqual(runner.commands, ["alass", "ffs"])
        self.assertIn("alass", "\n".join(logs.output))

    def test_a_missing_binary_is_skipped_silently_enough(self):
        def handler(argv, _kwargs):
            if Path(argv[0]).name == "alass":
                raise FileNotFoundError("alass")
            Path(argv[-1]).write_text(GOOD_SRT, encoding="utf-8", newline="\n")
            return CompletedProcess()

        verdict = self.validator(runner=FakeRunner(handler))(
            self.video, self.write(LATE_SRT)
        )

        self.assertTrue(verdict.accepted)
        self.assertEqual(verdict.method, METHOD_FFSUBSYNC)


class MovedCueGuardTest(ValidatorTestCase):
    """L38: global metrics cannot see a tool that re-times blocks of cues."""

    def test_an_alass_output_that_moves_a_block_is_rejected_and_ffsubsync_wins(self):
        runner = FakeRunner(
            writes_per_command({"alass": BLOCK_MOVED_SRT, "ffs": GOOD_SRT})
        )

        with self.assertLogs("cinema_worker", level="WARNING") as logs:
            verdict = self.validator(runner=runner)(self.video, self.write(LATE_SRT))

        self.assertTrue(verdict.accepted)
        self.assertEqual(verdict.method, METHOD_FFSUBSYNC)
        self.assertEqual(verdict.text, GOOD_SRT)
        self.assertEqual(runner.commands, ["alass", "ffs"])
        self.assertIn("alass moved 1/4 cues independently", verdict.detail)
        self.assertIn("alass moved 1/4 cues independently", "\n".join(logs.output))

    def test_when_both_tools_move_a_block_the_candidate_is_rejected(self):
        runner = FakeRunner(
            writes_per_command({"alass": BLOCK_MOVED_SRT, "ffs": BLOCK_MOVED_SRT})
        )

        verdict = self.validator(runner=runner)(self.video, self.write(LATE_SRT))

        self.assertFalse(verdict.accepted)
        self.assertIsNone(verdict.text)
        self.assertTrue(verdict.detail.startswith("best score "), verdict.detail)
        self.assertIn("alass moved 1/4 cues independently", verdict.detail)
        self.assertIn("ffsubsync moved 1/4 cues independently", verdict.detail)

    def test_a_uniform_output_is_accepted_and_the_guard_is_silent(self):
        runner = FakeRunner(writes(GOOD_SRT))

        verdict = self.validator(runner=runner)(self.video, self.write(LATE_SRT))

        self.assertTrue(verdict.accepted)
        self.assertEqual(verdict.method, METHOD_ALASS)
        self.assertNotIn("independently", verdict.detail)

    def test_a_changed_cue_count_is_a_mismatch_and_the_next_tool_runs(self):
        fewer = srt_from_cues(GOOD_CUES[:-1])
        runner = FakeRunner(writes_per_command({"alass": fewer, "ffs": GOOD_SRT}))

        verdict = self.validator(runner=runner)(self.video, self.write(LATE_SRT))

        self.assertTrue(verdict.accepted)
        self.assertEqual(verdict.method, METHOD_FFSUBSYNC)
        self.assertEqual(runner.commands, ["alass", "ffs"])
        self.assertIn("alass changed the cue count", verdict.detail)

    def test_the_threshold_is_the_configured_fraction(self):
        # One cue of four is 25%: allowed by 0.25, refused by the 0.005 default.
        runner = FakeRunner(
            writes_per_command({"alass": BLOCK_MOVED_SRT, "ffs": BLOCK_MOVED_SRT})
        )

        lenient = self.validator(runner=runner, max_moved_fraction=0.25)(
            self.video, self.write(LATE_SRT)
        )
        strict = self.validator(runner=runner)(self.video, self.write(LATE_SRT))

        self.assertTrue(lenient.accepted)
        self.assertEqual(lenient.method, METHOD_ALASS)
        self.assertFalse(strict.accepted)
        self.assertIn("moved 1/4 cues independently", strict.detail)


class RejectTest(ValidatorTestCase):
    def test_when_both_tools_fail_the_candidate_is_rejected(self):
        runner = FakeRunner(fails("nothing to align"))

        verdict = self.validator(runner=runner)(self.video, self.write(LATE_SRT))

        self.assertFalse(verdict.accepted)
        self.assertIsNone(verdict.text)
        self.assertEqual(runner.commands, ["alass", "ffs"])
        self.assertTrue(verdict.detail.startswith("best score "), verdict.detail)
        self.assertIn(METHOD_ASIS, verdict.detail)
        self.assertIsNotNone(verdict.metrics)

    def test_a_badly_incomplete_subtitle_is_rejected(self):
        sparse = srt_from_cues([(1.0, 3.0)])

        verdict = self.validator(min_score=0.8)(self.video, self.write(sparse))

        self.assertFalse(verdict.accepted)
        self.assertIsNone(verdict.text)

    def test_the_threshold_is_the_configured_one(self):
        cues = srt_from_cues(shifted(GOOD_CUES, 0.6))
        verdict = self.validator(min_score=0.2)(self.video, self.write(cues))

        self.assertFalse(verdict.accepted)  # lag 0.6 s > 0.5 s tolerance
        self.assertFalse(accept(verdict.metrics, min_score=0.2))

    def test_a_higher_score_threshold_rejects_a_mediocre_subtitle(self):
        half = srt_from_cues(GOOD_CUES[:2])

        lenient = self.validator(min_score=0.3)(self.video, self.write(half))
        strict = self.validator(min_score=0.95)(self.video, self.write(half))

        self.assertTrue(lenient.accepted)
        self.assertFalse(strict.accepted)

    def test_both_tools_unavailable_still_gives_a_verdict(self):
        def handler(argv, _kwargs):
            raise FileNotFoundError(Path(argv[0]).name)

        verdict = self.validator(runner=FakeRunner(handler))(
            self.video, self.write(LATE_SRT)
        )

        self.assertFalse(verdict.accepted)
        self.assertIn("best score", verdict.detail)


class FailureTest(ValidatorTestCase):
    def test_a_missing_vad_tool_propagates_so_the_stage_can_fall_back(self):
        speech = RecordingSpeech(SPEECH, error=VadToolMissing("webrtcvad"))

        with self.assertRaises(VadToolMissing):
            self.validator(speech=speech)(self.video, self.write(GOOD_SRT))

    def test_a_decode_timeout_propagates(self):
        speech = RecordingSpeech(SPEECH, error=VadTimeout("too slow"))

        with self.assertRaises(VadTimeout):
            self.validator(speech=speech)(self.video, self.write(GOOD_SRT))

    def test_an_empty_candidate_is_rejected_instead_of_crashing(self):
        self.subtitle.parent.mkdir(parents=True, exist_ok=True)
        self.subtitle.write_bytes(b"")

        verdict = self.validator()(self.video, self.subtitle)

        self.assertFalse(verdict.accepted)
        self.assertIsNone(verdict.text)

    def test_no_temporary_files_are_left_behind(self):
        self.validator(runner=FakeRunner(writes(GOOD_SRT)))(
            self.video, self.write(LATE_SRT)
        )

        self.assertTrue(self.work.exists())
        self.assertEqual(list(self.work.iterdir()), [])

    def test_the_speech_provider_is_called_once_per_candidate(self):
        speech = RecordingSpeech(SPEECH)

        self.validator(speech=speech, runner=FakeRunner(writes(GOOD_SRT)))(
            self.video, self.write(LATE_SRT)
        )

        self.assertEqual(len(speech.calls), 2)  # before and after the sync


class VerdictShapeTest(unittest.TestCase):
    def test_the_documented_fields_come_first(self):
        verdict = Verdict(True, "text", "detail", {"f1": 1.0})

        self.assertTrue(verdict.accepted)
        self.assertEqual(verdict.text, "text")
        self.assertEqual(verdict.detail, "detail")
        self.assertEqual(verdict.metrics, {"f1": 1.0})

    def test_defaults_are_safe_for_rejection(self):
        verdict = Verdict(False, None, "nope")

        self.assertIsNone(verdict.metrics)
        self.assertEqual(verdict.method, METHOD_ASIS)


if __name__ == "__main__":
    unittest.main()
