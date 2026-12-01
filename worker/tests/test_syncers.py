"""Wrappers around `alass` and `ffsubsync`, plus the pure SRT timing edits.

The real CLIs are `alass <video> <in> <out>` (alass-cli 2.0.0) and
`ffs <video> -i <in> -o <out>` (ffsubsync 0.5.1); both are checked against
their `--help` in the image smoke test. Here a fake `runner` stands in for
`subprocess.run`, so argv, timeouts, error mapping and the output validation
are covered without the binaries.
"""

import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker.scoring import parse_srt_cues
from cinema_worker.syncers import (
    ALASS_BINARY,
    DEFAULT_ALASS_SPLIT_PENALTY,
    FFSUBSYNC_BINARY,
    SyncError,
    SyncFailed,
    SyncTimeout,
    SyncUnavailable,
    run_alass,
    run_ffsubsync,
    shift_srt,
    split_penalty_text,
    stretch_srt,
)
from tests.sync_fakes import CompletedProcess, FakeRunner, fails, writes, writes_bytes

SRT = (
    "1\n00:00:01,000 --> 00:00:03,500\nHola\n\n"
    "2\n00:01:02,250 --> 00:01:05,000\nAdiós\n"
)


class ShiftSrtTest(unittest.TestCase):
    def test_every_cue_moves_by_the_given_seconds(self):
        shifted = shift_srt(SRT, 1.5)

        self.assertEqual(parse_srt_cues(shifted), [(2.5, 5.0), (63.75, 66.5)])
        self.assertIn("Hola", shifted)
        self.assertIn("Adiós", shifted)

    def test_a_negative_shift_moves_cues_earlier(self):
        self.assertEqual(
            parse_srt_cues(shift_srt(SRT, -0.05)), [(0.95, 3.45), (62.2, 64.95)]
        )

    def test_a_negative_result_clamps_at_zero_and_keeps_the_order(self):
        shifted = shift_srt("1\n00:00:00,500 --> 00:00:01,000\nA\n", -5)

        self.assertEqual(parse_srt_cues(shifted), [(0.0, 0.0)])

    def test_ids_and_line_breaks_are_preserved(self):
        shifted = shift_srt(SRT, 1)

        self.assertTrue(shifted.startswith("1\n00:00:02,000 --> 00:00:04,500\nHola\n"))
        self.assertNotIn("\r", shifted)

    def test_dot_millis_and_crlf_are_normalised(self):
        shifted = shift_srt("00:00:01.500 --> 00:00:02.750\r\nA\r\n", 1)

        self.assertEqual(parse_srt_cues(shifted), [(2.5, 3.75)])
        self.assertIn("-->", shifted)
        self.assertIn(",", shifted)

    def test_an_empty_or_non_subtitle_text_is_returned_unchanged(self):
        for text in ("", "<!DOCTYPE html><html></html>"):
            with self.subTest(text=text):
                self.assertEqual(shift_srt(text, 2), text)

    def test_a_zero_shift_changes_nothing_but_the_separator_style(self):
        self.assertEqual(shift_srt(SRT, 0), SRT)


class StretchSrtTest(unittest.TestCase):
    def test_a_25_to_23_976_ratio_moves_cues_later(self):
        factor = 25 / 23.976
        stretched = stretch_srt(SRT, factor)
        cues = parse_srt_cues(stretched)

        self.assertAlmostEqual(cues[0][0], 1.0 * factor, places=3)
        self.assertAlmostEqual(cues[1][1], 65.0 * factor, places=3)

    def test_a_factor_of_one_is_a_no_op(self):
        self.assertEqual(parse_srt_cues(stretch_srt(SRT, 1.0)), parse_srt_cues(SRT))

    def test_a_nonsense_factor_is_refused(self):
        for factor in (0, -1):
            with self.subTest(factor=factor):
                with self.assertRaises(ValueError):
                    stretch_srt(SRT, factor)


class RunAlassTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.video = self.root / "Blade Runner (1982).mp4"
        self.video.write_bytes(b"\0" * 16)
        self.srt_in = self.root / "in.srt"
        self.srt_in.write_text(SRT, encoding="utf-8")
        self.srt_out = self.root / "out.srt"

    def test_the_argv_is_the_documented_alass_cli(self):
        runner = FakeRunner(writes(SRT))

        text = run_alass(self.video, self.srt_in, self.srt_out, runner=runner)

        argv, kwargs = runner.calls[0]
        self.assertEqual(Path(argv[0]).name, ALASS_BINARY)
        self.assertEqual(argv[1:3], ["--split-penalty", "30"])
        self.assertEqual(argv[3], str(self.video))
        self.assertEqual(argv[4], str(self.srt_in))
        self.assertEqual(argv[5], str(self.srt_out))
        self.assertEqual(kwargs.get("timeout"), 900)
        self.assertTrue(kwargs.get("capture_output"))
        self.assertEqual(text, SRT)

    def test_the_split_penalty_is_configurable_and_clamped(self):
        for value, expected in (
            (100, "100"),
            (1, "1"),
            (30.0, "30"),
            (12.5, "12.5"),
            (0, "0"),
            (2500, "1000"),
            (-5, "0"),
        ):
            with self.subTest(value=value):
                runner = FakeRunner(writes(SRT))

                run_alass(
                    self.video,
                    self.srt_in,
                    self.srt_out,
                    runner=runner,
                    split_penalty=value,
                )

                argv, _kwargs = runner.calls[0]
                self.assertEqual(argv[1:3], ["--split-penalty", expected])

    def test_the_output_file_is_what_is_returned(self):
        synced = "1\n00:00:02,000 --> 00:00:04,000\nHola\n"
        runner = FakeRunner(writes(synced))

        self.assertEqual(
            run_alass(self.video, self.srt_in, self.srt_out, runner=runner), synced
        )
        self.assertEqual(self.srt_out.read_text(encoding="utf-8"), synced)

    def test_a_missing_binary_is_a_typed_error(self):
        runner = FakeRunner(lambda _argv, _kwargs: FileNotFoundError(ALASS_BINARY))

        with self.assertRaises(SyncUnavailable) as raised:
            run_alass(self.video, self.srt_in, self.srt_out, runner=runner)

        self.assertEqual(raised.exception.method, "alass")
        self.assertIsInstance(raised.exception, SyncError)

    def test_a_non_zero_exit_reports_the_stderr(self):
        runner = FakeRunner(fails("error: couldn't find any subtitles"))

        with self.assertRaises(SyncFailed) as raised:
            run_alass(self.video, self.srt_in, self.srt_out, runner=runner)

        self.assertIn("couldn't find any subtitles", str(raised.exception))
        self.assertEqual(raised.exception.method, "alass")

    def test_a_timeout_is_typed_and_the_runner_gets_the_limit(self):
        runner = FakeRunner(
            lambda _argv, _kwargs: subprocess.TimeoutExpired(ALASS_BINARY, 30)
        )

        with self.assertRaises(SyncTimeout) as raised:
            run_alass(self.video, self.srt_in, self.srt_out, runner=runner, timeout=30)

        self.assertEqual(raised.exception.method, "alass")
        self.assertEqual(runner.calls[0][1]["timeout"], 30)

    def test_an_unchanged_or_empty_output_is_a_failure(self):
        for handler in (None, writes_bytes(b""), writes_bytes(b"  \n"), writes("not a cue")):
            with self.subTest(handler=handler):
                if self.srt_out.exists():
                    self.srt_out.unlink()
                with self.assertRaises(SyncFailed):
                    run_alass(
                        self.video, self.srt_in, self.srt_out, runner=FakeRunner(handler)
                    )

    def test_an_output_that_is_not_utf8_is_a_failure(self):
        runner = FakeRunner(writes_bytes(b"1\n00:00:01,000 --> 00:00:02,000\nHola \xf1\n"))

        with self.assertRaises(SyncFailed) as raised:
            run_alass(self.video, self.srt_in, self.srt_out, runner=runner)

        self.assertIn("utf-8", str(raised.exception).lower())

    def test_stderr_as_bytes_is_decoded_in_the_error(self):
        runner = FakeRunner(
            lambda _argv, _kwargs: CompletedProcess(returncode=2, stderr=b"bad input")
        )

        with self.assertRaises(SyncFailed) as raised:
            run_alass(self.video, self.srt_in, self.srt_out, runner=runner)

        self.assertIn("bad input", str(raised.exception))


class RunFfsubsyncTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.video = self.root / "movie.mp4"
        self.video.write_bytes(b"\0" * 16)
        self.srt_in = self.root / "in.srt"
        self.srt_in.write_text(SRT, encoding="utf-8")
        self.srt_out = self.root / "out.srt"

    def test_the_argv_is_the_documented_ffs_cli(self):
        runner = FakeRunner(writes(SRT))

        text = run_ffsubsync(self.video, self.srt_in, self.srt_out, runner=runner)

        argv, _kwargs = runner.calls[0]
        self.assertEqual(Path(argv[0]).name, FFSUBSYNC_BINARY)
        self.assertEqual(argv[1], str(self.video))
        self.assertEqual(argv[2], "-i")
        self.assertEqual(argv[3], str(self.srt_in))
        self.assertEqual(argv[4], "-o")
        self.assertEqual(argv[5], str(self.srt_out))
        self.assertEqual(text, SRT)

    def test_the_synced_text_is_returned(self):
        synced = "1\n00:00:01,500 --> 00:00:03,000\nHola\n"
        self.assertEqual(
            run_ffsubsync(
                self.video, self.srt_in, self.srt_out, runner=FakeRunner(writes(synced))
            ),
            synced,
        )

    def test_a_missing_binary_is_a_typed_error(self):
        runner = FakeRunner(lambda _argv, _kwargs: FileNotFoundError("ffs"))

        with self.assertRaises(SyncUnavailable) as raised:
            run_ffsubsync(self.video, self.srt_in, self.srt_out, runner=runner)

        self.assertEqual(raised.exception.method, "ffsubsync")

    def test_a_timeout_is_a_typed_error(self):
        runner = FakeRunner(
            lambda _argv, _kwargs: subprocess.TimeoutExpired("ffs", 900)
        )

        with self.assertRaises(SyncTimeout):
            run_ffsubsync(self.video, self.srt_in, self.srt_out, runner=runner)

    def test_a_failure_without_output_is_not_accepted(self):
        with self.assertRaises(SyncFailed):
            run_ffsubsync(
                self.video, self.srt_in, self.srt_out, runner=FakeRunner(fails("killed"))
            )


class SplitPenaltyTest(unittest.TestCase):
    def test_the_default_is_the_calibrated_one(self):
        self.assertEqual(DEFAULT_ALASS_SPLIT_PENALTY, 30.0)
        self.assertEqual(split_penalty_text(DEFAULT_ALASS_SPLIT_PENALTY), "30")

    def test_nonsense_falls_back_to_the_default(self):
        for value in ("abc", "", "nan", "inf"):
            with self.subTest(value=value):
                self.assertEqual(split_penalty_text(value), "30")


class DefaultRunnerTest(unittest.TestCase):
    def test_the_syncer_never_uses_a_shell(self):
        calls = []

        def runner(argv, **kwargs):
            calls.append((argv, kwargs))
            Path(argv[-1]).write_text(SRT, encoding="utf-8")
            return CompletedProcess()

        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            video = root / "movie.mp4"
            video.write_bytes(b"\0")
            srt_in = root / "in.srt"
            srt_in.write_text(SRT, encoding="utf-8")
            run_alass(video, srt_in, root / "a.srt", runner=runner)
            run_ffsubsync(video, srt_in, root / "b.srt", runner=runner)

        for argv, kwargs in calls:
            self.assertIsInstance(argv, list)
            self.assertNotIn("shell", kwargs)
            self.assertFalse(kwargs.get("shell", False))


if __name__ == "__main__":
    unittest.main()
