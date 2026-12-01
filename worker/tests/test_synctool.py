"""The calibration CLI (`python -m cinema_worker.synctool`, L36).

JSON on stdout, human lines on stderr, non-zero exit on failure. Tests inject
the speech timeline and the sync runner, so the CLI is exercised exactly as
the parent will run it against the real films.
"""

import contextlib
import io
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker import synctool
from cinema_worker.synctool import main
from cinema_worker.vad import VadToolMissing
from tests.sync_fakes import (
    CompletedProcess,
    cues_from_timeline,
    fails,
    FakeRunner,
    shifted,
    srt_from_cues,
    timeline_from_bursts,
    writes,
)

FRAME_MS = 30
SPEECH = timeline_from_bursts(
    [(2, 4), (7, 10), (13, 16)],
    int(round(30 * 1000 / FRAME_MS)),
    frame_ms=FRAME_MS,
)
GOOD_SRT = srt_from_cues(cues_from_timeline(SPEECH, frame_ms=FRAME_MS))
LATE_SRT = srt_from_cues(shifted(cues_from_timeline(SPEECH, frame_ms=FRAME_MS), 3.0))


class CliTestCase(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.state = self.root / "state"
        self.video = self.root / "Blade Runner (1982).mp4"
        self.video.write_bytes(b"\0" * 4096)
        self.srt = self.root / "in.srt"
        self.srt.write_text(LATE_SRT, encoding="utf-8", newline="\n")
        self.out = io.StringIO()
        self.err = io.StringIO()

    def speech(self, timeline=None, *, error=None):
        def provider(_video):
            if error is not None:
                raise error
            return timeline if timeline is not None else SPEECH

        return provider

    def run_cli(self, *args, speech=None, runner=None):
        return main(
            [str(arg) for arg in args],
            speech=speech or self.speech(),
            runner=runner or FakeRunner(),
            out=self.out,
            err=self.err,
            state_dir=None,
        )

    def json_out(self):
        return json.loads(self.out.getvalue())

    def metrics(self, payload):
        return {
            "overlap",
            "coverage",
            "f1",
            "best_lag_s",
            "peak_ratio",
            "cue_count",
            "speech_ratio",
        } <= set(payload["metrics"])


class AnalyseTest(CliTestCase):
    def test_analyse_prints_json_metrics_on_stdout(self):
        code = self.run_cli("analyse", self.video, self.srt, "--json")

        self.assertEqual(code, 0)
        payload = self.json_out()
        self.assertTrue(self.metrics(payload))
        self.assertFalse(payload["accepted"])
        self.assertEqual(payload["metrics"]["cue_count"], 3)
        self.assertAlmostEqual(payload["metrics"]["best_lag_s"], -3.0, delta=0.04)
        self.assertEqual(self.err.getvalue(), "")

    def test_a_good_subtitle_is_accepted(self):
        self.srt.write_text(GOOD_SRT, encoding="utf-8", newline="\n")

        code = self.run_cli("analyse", self.video, self.srt, "--json")

        self.assertEqual(code, 0)
        self.assertTrue(self.json_out()["accepted"])

    def test_the_human_summary_goes_to_stderr(self):
        code = self.run_cli("analyse", self.video, self.srt)

        self.assertEqual(code, 0)
        human = self.err.getvalue()
        self.assertIn("f1", human)
        self.assertIn("lag", human)
        self.assertTrue(self.metrics(self.json_out()))

    def test_the_threshold_can_be_passed_on_the_command_line(self):
        self.run_cli("analyse", self.video, self.srt, "--json", "--min-score", "0.1")

        self.assertEqual(self.json_out()["min_score"], 0.1)

    def test_a_missing_video_is_a_failure_with_a_message(self):
        code = self.run_cli("analyse", self.root / "nope.mp4", self.srt, "--json")

        self.assertEqual(code, 1)
        self.assertIn("nope.mp4", self.err.getvalue())
        self.assertEqual(self.out.getvalue(), "")

    def test_a_missing_subtitle_is_a_failure(self):
        code = self.run_cli("analyse", self.video, self.root / "nope.srt", "--json")

        self.assertEqual(code, 1)
        self.assertIn("nope.srt", self.err.getvalue())

    def test_a_missing_vad_toolchain_is_reported_cleanly(self):
        code = self.run_cli(
            "analyse",
            self.video,
            self.srt,
            "--json",
            speech=self.speech(error=VadToolMissing("webrtcvad")),
        )

        self.assertEqual(code, 1)
        self.assertIn("webrtcvad", self.err.getvalue())
        self.assertEqual(self.out.getvalue(), "")

    def test_empty_cue_text_fails_without_fake_metrics(self):
        self.srt.write_text("not a subtitle\n", encoding="utf-8")

        code = self.run_cli("analyse", self.video, self.srt, "--json")

        self.assertEqual(code, 1)
        self.assertIn("cue", self.err.getvalue().lower())


class ShiftStretchTest(CliTestCase):
    def test_shift_moves_every_cue_and_prints_the_summary(self):
        target = self.root / "out.srt"

        code = self.run_cli("shift", self.srt, target, "2.5")

        self.assertEqual(code, 0)
        payload = self.json_out()
        self.assertEqual(payload["cues"], 3)
        written = target.read_text(encoding="utf-8")
        self.assertIn("-->", written)
        self.assertNotEqual(written, LATE_SRT)
        self.assertIn("out.srt", self.err.getvalue())

    def test_stretch_scales_the_timestamps(self):
        target = self.root / "stretched.srt"

        code = self.run_cli("stretch", self.srt, target, "25/23.976")

        self.assertEqual(code, 0)
        self.assertGreater(self.json_out()["last_cue_s"], 0)

    def test_a_missing_input_is_a_failure(self):
        code = self.run_cli("shift", self.root / "nope.srt", self.root / "out.srt", "1")

        self.assertEqual(code, 1)
        self.assertIn("nope.srt", self.err.getvalue())


class SyncCommandTest(CliTestCase):
    def test_sync_alass_writes_the_synced_text_and_prints_before_and_after(self):
        target = self.root / "out.srt"
        runner = FakeRunner(writes(GOOD_SRT))

        code = self.run_cli(
            "sync", self.video, self.srt, target, "--method", "alass", "--json",
            runner=runner,
        )

        self.assertEqual(code, 0)
        payload = self.json_out()
        self.assertEqual(payload["method"], "alass")
        self.assertIn("before", payload)
        self.assertIn("after", payload)
        self.assertGreater(payload["after"]["f1"], payload["before"]["f1"])
        self.assertEqual(target.read_text(encoding="utf-8"), GOOD_SRT)
        self.assertEqual(runner.commands, ["alass"])

    def test_sync_auto_falls_back_to_ffsubsync(self):
        target = self.root / "out.srt"

        def handler(argv, _kwargs):
            if Path(argv[0]).name == "alass":
                return CompletedProcess(returncode=1, stderr="no subtitle stream")
            Path(argv[-1]).write_text(GOOD_SRT, encoding="utf-8", newline="\n")
            return CompletedProcess()

        code = self.run_cli(
            "sync",
            self.video,
            self.srt,
            target,
            "--method",
            "auto",
            "--json",
            runner=FakeRunner(handler),
        )

        self.assertEqual(code, 0)
        self.assertEqual(self.json_out()["method"], "ffsubsync")
        self.assertEqual(target.read_text(encoding="utf-8"), GOOD_SRT)

    def test_sync_fails_when_every_method_fails(self):
        code = self.run_cli(
            "sync",
            self.video,
            self.srt,
            self.root / "out.srt",
            "--method",
            "auto",
            "--json",
            runner=FakeRunner(fails("cannot sync")),
        )

        self.assertEqual(code, 1)
        self.assertIn("sync", self.err.getvalue().lower())
        self.assertFalse((self.root / "out.srt").exists())

    def test_the_split_penalty_reaches_alass(self):
        target = self.root / "out.srt"
        runner = FakeRunner(writes(GOOD_SRT))

        code = self.run_cli(
            "sync", self.video, self.srt, target, "--method", "alass",
            "--split-penalty", "100", "--json", runner=runner,
        )

        self.assertEqual(code, 0)
        argv, _kwargs = runner.calls[0]
        self.assertEqual(argv[1:3], ["--split-penalty", "100"])

    def test_the_split_penalty_defaults_to_the_calibrated_value(self):
        target = self.root / "out.srt"
        runner = FakeRunner(writes(GOOD_SRT))

        code = self.run_cli(
            "sync", self.video, self.srt, target, "--method", "alass", "--json",
            runner=runner,
        )

        self.assertEqual(code, 0)
        argv, _kwargs = runner.calls[0]
        self.assertEqual(argv[1:3], ["--split-penalty", "30"])

    def test_a_split_penalty_outside_0_1000_is_a_usage_error(self):
        for value in ("-1", "2500", "abc"):
            with self.subTest(value=value):
                with contextlib.redirect_stderr(io.StringIO()):
                    with self.assertRaises(SystemExit) as raised:
                        self.run_cli(
                            "sync",
                            self.video,
                            self.srt,
                            self.root / "o.srt",
                            "--split-penalty",
                            value,
                        )

                self.assertEqual(raised.exception.code, 2)

    def test_an_unknown_method_is_a_usage_error(self):
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as raised:
                self.run_cli(
                    "sync", self.video, self.srt, self.root / "o.srt", "--method", "x"
                )

        self.assertEqual(raised.exception.code, 2)


class SurfaceTest(unittest.TestCase):
    def test_the_state_dir_default_is_the_container_volume(self):
        self.assertEqual(synctool.DEFAULT_STATE_DIR, Path("/state"))

    def test_all_four_commands_exist(self):
        parser = synctool.build_parser()
        actions = [
            action for action in parser._actions if getattr(action, "choices", None)
        ]
        self.assertTrue(actions)
        self.assertEqual(
            set(actions[0].choices), {"analyse", "shift", "stretch", "sync"}
        )


if __name__ == "__main__":
    unittest.main()
