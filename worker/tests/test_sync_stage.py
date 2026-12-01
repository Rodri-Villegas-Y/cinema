"""The `opensubtitles` stage with sync/validation wired in (T12, design L36).

The real `SyncValidator` runs against a synthetic speech timeline and a fake
`runner`, and the real `OpensubtitlesStage` runs against the fake OpenSubtitles
server: the whole per-candidate flow — trusted hash match, as-is accept, alass,
ffsubsync, next candidate, candidate budget, VAD fallback — is exercised over a
socket, not with a stubbed verdict.
"""

import logging
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker import __main__ as worker_main
from cinema_worker.config import load_config
from cinema_worker.opensubtitles_stage import OpensubtitlesStage
from cinema_worker.sync_validator import METHOD_ALASS, METHOD_FFSUBSYNC, SyncValidator
from cinema_worker.vad import VadToolMissing
from tests.fake_opensubtitles import HTML_BODY, candidate
from tests.test_opensubtitles_stage import BASE, StageTestCase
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
    [(2, 4), (7, 10), (13, 16), (20, 23), (30, 33)],
    int(round(60 * 1000 / FRAME_MS)),
    frame_ms=FRAME_MS,
)
GOOD_CUES = cues_from_timeline(SPEECH, frame_ms=FRAME_MS)
GOOD_SRT = srt_from_cues(GOOD_CUES)
LATE_SRT = srt_from_cues(shifted(GOOD_CUES, 4.0))
ALASS_SRT = GOOD_SRT.replace("Line ", "Alass ")
FFSUBSYNC_SRT = GOOD_SRT.replace("Line ", "Ffsubsync ")


class _Reporter:
    def __init__(self):
        self.calls = []

    def __call__(self, item_id, state, detail=None):
        self.calls.append((item_id, state, detail))

    @property
    def states(self):
        return [state for _item, state, _detail in self.calls]


class SyncStageTestCase(StageTestCase):
    def setUp(self):
        super().setUp()
        # Rejected candidates log one warning per tool; tests that want to see
        # them opt back in with `assertLogs`.
        logging.getLogger("cinema_worker").setLevel(logging.ERROR)
        self.addCleanup(logging.getLogger("cinema_worker").setLevel, logging.NOTSET)
        self.speech = RecordingSpeech(SPEECH)
        self.state_dir = self.root / "state"

    def sync_stage(
        self,
        *,
        runner=None,
        speech=None,
        max_candidates=3,
        reporter=None,
        min_score=0.5,
        client=None,
    ) -> OpensubtitlesStage:
        return OpensubtitlesStage(
            client or self.client(),
            library_dir=self.library,
            languages=("es",),
            verdict_provider=SyncValidator(
                speech=speech or self.speech,
                state_dir=self.state_dir,
                runner=runner or FakeRunner(),
                min_score=min_score,
            ),
            max_candidates=max_candidates,
            reporter=reporter,
            clock=self.clock,
            logger=logging.getLogger("cinema_worker.opensubtitles"),
        )

    def serve(self, file_id: int, body) -> None:
        data = body if isinstance(body, bytes) else body.encode("utf-8")
        self.fake.serve_file(file_id, data)

    def delivered(self) -> str:
        return self.srt(f"{BASE}.es.srt").read_text(encoding="utf-8")

    def cached(self, file_id: int) -> Path:
        return self.state_dir / "cache" / "opensubtitles" / f"{file_id}.srt"


class HashMatchIsValidatedTest(SyncStageTestCase):
    """L37: an exact-hash candidate ranks first but is NOT trusted any more."""

    def test_a_hash_match_is_analysed_like_any_other_candidate(self):
        self.serve(555, GOOD_SRT)
        self.search_returns(hash_results=[candidate(555, hash_match=True)])
        speech = RecordingSpeech(SPEECH)

        with self.assertLogs("cinema_worker.opensubtitles", level="INFO") as logs:
            outcome = self.sync_stage(speech=speech).run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)
        self.assertNotEqual(speech.calls, [])
        joined = "\n".join(logs.output)
        self.assertIn("file_id=555", joined)
        self.assertIn("hash_match=yes", joined)
        self.assertNotIn("method=hash-match", joined)
        self.assertIn("verdict=accepted", joined)

    def test_a_badly_timed_hash_match_is_rejected_and_the_next_one_used(self):
        # Right hash, wrong timing (nothing at the speech): must not be
        # delivered just because the hash matched.
        self.serve(555, "1\n00:00:59,000 --> 00:01:00,000\nHola\n")
        self.serve(556, GOOD_SRT)
        self.search_returns(
            hash_results=[candidate(555, hash_match=True), candidate(556)]
        )

        outcome = self.sync_stage(speech=RecordingSpeech(SPEECH)).run(
            self.job(), ("es",)
        )

        self.assertEqual(self.fake.downloads, [555, 556])
        self.assertEqual(len(outcome.tracks), 1)
        self.assertNotIn("Hola", self.delivered())

    def test_a_hash_match_still_has_to_be_a_subtitle(self):
        self.serve(555, HTML_BODY)
        self.serve(556, GOOD_SRT)
        self.search_returns(
            hash_results=[candidate(555, hash_match=True), candidate(556)]
        )

        outcome = self.sync_stage().run(self.job(), ("es",))

        self.assertEqual(self.fake.downloads, [555, 556])
        self.assertEqual(len(outcome.tracks), 1)


class AsIsTest(SyncStageTestCase):
    def test_a_well_synced_candidate_is_delivered_without_a_sync_tool(self):
        self.serve(555, GOOD_SRT)
        self.search_returns(imdb_results=[candidate(555)])
        runner = FakeRunner()

        outcome = self.sync_stage(runner=runner).run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)
        self.assertEqual(self.delivered(), GOOD_SRT)
        self.assertEqual(runner.calls, [])


class SyncToolTest(SyncStageTestCase):
    def test_alass_fixes_a_late_candidate_and_its_text_is_delivered(self):
        self.serve(555, LATE_SRT)
        self.search_returns(imdb_results=[candidate(555)])
        runner = FakeRunner(writes(ALASS_SRT))

        outcome = self.sync_stage(runner=runner).run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)
        self.assertIn("Alass ", self.delivered())
        self.assertNotIn("Line ", self.delivered())
        # The raw download stays cached, the delivered file is the synced one.
        self.assertIn("Line ", self.cached(555).read_text(encoding="utf-8"))

    def test_alass_failing_falls_through_to_ffsubsync(self):
        self.serve(555, LATE_SRT)
        self.search_returns(imdb_results=[candidate(555)])

        def handler(argv, _kwargs):
            if Path(argv[0]).name == "alass":
                return CompletedProcess(returncode=1, stderr="no reference subtitle")
            Path(argv[-1]).write_text(FFSUBSYNC_SRT, encoding="utf-8", newline="\n")
            return CompletedProcess()

        runner = FakeRunner(handler)

        outcome = self.sync_stage(runner=runner).run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)
        self.assertEqual(runner.commands, ["alass", "ffs"])
        self.assertIn("Ffsubsync ", self.delivered())

    def test_both_tools_failing_moves_to_the_next_candidate(self):
        self.serve(555, LATE_SRT)
        self.serve(556, GOOD_SRT)
        self.search_returns(
            imdb_results=[candidate(555, download_count=900), candidate(556, download_count=1)]
        )
        runner = FakeRunner(fails("cannot sync"))

        outcome = self.sync_stage(runner=runner).run(self.job(), ("es",))

        self.assertEqual(self.fake.downloads, [555, 556])
        self.assertEqual(len(outcome.tracks), 1)
        self.assertEqual(self.delivered(), GOOD_SRT)
        self.assertEqual(runner.commands, ["alass", "ffs"])


class CandidateBudgetTest(SyncStageTestCase):
    def test_only_the_configured_number_of_candidates_is_downloaded(self):
        for file_id in (551, 552, 553, 554, 555):
            self.serve(file_id, LATE_SRT)
        self.search_returns(
            imdb_results=[
                candidate(551, download_count=900),
                candidate(552, download_count=800),
                candidate(553, download_count=700),
                candidate(554, download_count=600),
                candidate(555, download_count=500),
            ]
        )
        runner = FakeRunner(fails("cannot sync"))

        outcome = self.sync_stage(runner=runner, max_candidates=3).run(self.job(), ("es",))

        self.assertEqual(self.fake.downloads, [551, 552, 553])
        self.assertEqual(outcome.tracks, ())
        self.assertIsNone(outcome.retry_after_seconds)
        self.assertRegex(outcome.detail or "", r"^best score \d\.\d\d \(")
        self.assertIn("over 3 candidates", outcome.detail)

    def test_the_budget_pays_once_for_a_cached_candidate(self):
        self.serve(555, LATE_SRT)
        self.search_returns(imdb_results=[candidate(555)])
        stage = self.sync_stage(runner=FakeRunner(fails("cannot sync")))

        stage.run(self.job(), ("es",))
        second = stage.run(self.job(), ("es",))

        # The cache paid once; the second run analyses the same candidate
        # without spending quota again.
        self.assertEqual(self.fake.downloads, [555])
        self.assertRegex(second.detail or "", r"over \d+ candidates?$")
        self.assertEqual(second.tracks, ())

    def test_a_quota_exhaustion_still_asks_for_a_retry(self):
        self.fake.download_handler = lambda _file_id, _payload: (406, self.fake.quota_body())
        self.fake.reset_at = self.now + 120
        self.search_returns(imdb_results=[candidate(555), candidate(556)])

        outcome = self.sync_stage().run(self.job(), ("es",))

        self.assertEqual(outcome.retry_after_seconds, 420)
        self.assertEqual(outcome.tracks, ())
        self.assertEqual(self.fake.downloads, [555])


class ProgressTest(SyncStageTestCase):
    def test_syncing_is_reported_while_the_validator_works(self):
        self.serve(555, GOOD_SRT)
        self.search_returns(imdb_results=[candidate(555)])
        reporter = _Reporter()

        self.sync_stage(reporter=reporter).run(self.job(), ("es",))

        # T17b added the `searching` detail lines around it; `syncing` is
        # still reported exactly once.
        self.assertEqual(
            [state for _item, state, _detail in reporter.calls if state == "syncing"],
            ["syncing"],
        )
        self.assertEqual(reporter.calls[0][0], 42)

    def test_syncing_is_reported_once_even_with_several_candidates(self):
        self.serve(555, LATE_SRT)
        self.serve(556, GOOD_SRT)
        self.search_returns(
            imdb_results=[candidate(555, download_count=900), candidate(556, download_count=1)]
        )
        reporter = _Reporter()

        self.sync_stage(
            reporter=reporter, runner=FakeRunner(fails("cannot sync"))
        ).run(self.job(), ("es",))

        self.assertEqual(
            [state for _item, state, _detail in reporter.calls if state == "syncing"],
            ["syncing"],
        )

    def test_a_failing_reporter_does_not_lose_the_job(self):
        self.serve(555, GOOD_SRT)
        self.search_returns(imdb_results=[candidate(555)])

        def reporter(*_args, **_kwargs):
            raise RuntimeError("backend down")

        outcome = self.sync_stage(reporter=reporter).run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)


class CandidateProgressTest(SyncStageTestCase):
    """T17b: one line per candidate, with its score and the sync method."""

    def details(self, reporter):
        return [detail for _item, _state, detail in reporter.calls if detail]

    def candidates(self, reporter):
        return [
            detail for detail in self.details(reporter) if detail.startswith("candidate ")
        ]

    def test_an_accepted_candidate_reports_its_score_and_sync_method(self):
        self.serve(555, LATE_SRT)
        self.search_returns(imdb_results=[candidate(555)])
        reporter = _Reporter()

        self.sync_stage(runner=FakeRunner(writes(ALASS_SRT)), reporter=reporter).run(
            self.job(), ("es",)
        )

        self.assertRegex(
            self.candidates(reporter)[-1],
            r"^candidate 1/1: score \d\.\d\d, synced with alass, accepted$",
        )

    def test_each_candidate_reports_its_position_and_verdict(self):
        self.serve(555, LATE_SRT)
        self.serve(556, GOOD_SRT)
        self.search_returns(
            imdb_results=[
                candidate(555, download_count=900),
                candidate(556, download_count=1),
            ]
        )
        reporter = _Reporter()

        self.sync_stage(
            runner=FakeRunner(fails("cannot sync")), reporter=reporter
        ).run(self.job(), ("es",))

        details = self.candidates(reporter)
        self.assertRegex(
            details[0], r"^candidate 1/2: score \d\.\d\d, (synced with \S+, )?rejected$"
        )
        self.assertRegex(
            details[1], r"^candidate 2/2: score \d\.\d\d, (synced with \S+|already in sync), accepted$"
        )


class VadFallbackTest(SyncStageTestCase):
    def test_a_broken_vad_toolchain_falls_back_to_t11_instead_of_rejecting(self):
        self.serve(555, GOOD_SRT)
        self.search_returns(imdb_results=[candidate(555)])
        speech = RecordingSpeech(SPEECH, error=VadToolMissing("webrtcvad"))
        reporter = _Reporter()

        with self.assertLogs("cinema_worker", level="WARNING") as logs:
            outcome = self.sync_stage(speech=speech, reporter=reporter).run(
                self.job(), ("es",)
            )

        self.assertEqual(len(outcome.tracks), 1)
        self.assertEqual(self.delivered(), GOOD_SRT)
        joined = "\n".join(logs.output)
        self.assertEqual(joined.count("sync validation unavailable"), 1, joined)
        self.assertIn("webrtcvad", joined)

    def test_the_fallback_applies_for_the_rest_of_the_job_and_does_not_reject(self):
        self.serve(555, HTML_BODY)
        self.serve(556, GOOD_SRT)
        self.search_returns(
            imdb_results=[candidate(555, download_count=900), candidate(556, download_count=1)]
        )
        speech = RecordingSpeech(SPEECH, error=VadToolMissing("ffmpeg"))

        with self.assertLogs("cinema_worker", level="WARNING") as logs:
            outcome = self.sync_stage(speech=speech).run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)
        self.assertEqual(self.delivered(), GOOD_SRT)
        joined = "\n".join(logs.output)
        self.assertEqual(joined.count("sync validation unavailable"), 1, joined)


class SyncOffTest(unittest.TestCase):
    """`SUBTITLE_SYNC=off` is exactly T11 (L36)."""

    def env(self, **extra):
        values = {
            "BACKEND_URL": "http://backend:8080",
            "WORKER_TOKEN": "test-token",
            "STATE_DIR": "/tmp/cinema-worker-sync-test",
            "OPENSUBTITLES_API_KEY": "key",
            "OPENSUBTITLES_USERNAME": "user",
            "OPENSUBTITLES_PASSWORD": "password",
        }
        values.update(extra)
        return load_config(values)

    class _Reporter:
        def progress(self, *_args, **_kwargs):
            return None

    def opensubtitles_stage(self, config) -> OpensubtitlesStage:
        stages = worker_main.build_pipeline(config, self._Reporter()).stages
        return next(stage for stage in stages if stage.name == "opensubtitles")

    def test_off_builds_a_stage_without_a_verdict_provider(self):
        stage = self.opensubtitles_stage(self.env(SUBTITLE_SYNC="off"))

        self.assertIsNone(stage.verdict_provider)
        self.assertIsNone(stage.max_candidates)

    def test_auto_builds_the_sync_validator_and_the_budget(self):
        stage = self.opensubtitles_stage(
            self.env(SUBTITLE_MIN_SCORE="0.62", SUBTITLE_MAX_CANDIDATES="2")
        )

        self.assertIsInstance(stage.verdict_provider, SyncValidator)
        self.assertEqual(stage.verdict_provider.min_score, 0.62)
        self.assertEqual(stage.max_candidates, 2)

    def test_off_keeps_the_t11_validation_and_spends_no_extra_download(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            library = root / "library"
            folder = library / "media" / "movies" / BASE
            folder.mkdir(parents=True)
            video = folder / f"{BASE}.mp4"
            video.write_bytes(b"\0" * 131072)

            stage = OpensubtitlesStage(
                _NullClient(),
                library_dir=library,
                languages=("es",),
                logger=logging.getLogger("cinema_worker.opensubtitles"),
            )
            subtitle = folder / f"{BASE}.es.srt"
            subtitle.write_text(GOOD_SRT, encoding="utf-8", newline="\n")

            self.assertIsNone(stage.verdict_provider)
            self.assertTrue(stage.validator(subtitle))
            self.assertFalse(stage.validator(video))


class _NullClient:
    """Only the quota call is used before a real client would be needed."""

    class state:
        @staticmethod
        def cached(_file_id):
            return None

    def quota(self):
        return None, None


class SecretsTest(SyncStageTestCase):
    def test_secrets_never_appear_in_the_sync_logs(self):
        self.serve(555, LATE_SRT)
        self.search_returns(imdb_results=[candidate(555)])

        with self.assertLogs("cinema_worker", level="DEBUG") as logs:
            self.sync_stage(runner=FakeRunner(writes(ALASS_SRT))).run(
                self.job(), ("es",)
            )

        joined = "\n".join(logs.output)
        for secret in ("api-key-abc123", "super-secret-password", "session-token"):
            self.assertNotIn(secret, joined)

    def test_each_candidate_is_logged_with_its_scores_and_verdict(self):
        self.serve(555, LATE_SRT)
        self.serve(556, GOOD_SRT)
        self.search_returns(
            imdb_results=[candidate(555, download_count=900), candidate(556, download_count=1)]
        )

        with self.assertLogs("cinema_worker.opensubtitles", level="INFO") as logs:
            self.sync_stage(runner=FakeRunner(fails("cannot sync"))).run(
                self.job(), ("es",)
            )

        joined = "\n".join(logs.output)
        self.assertIn("file_id=555", joined)
        self.assertIn("file_id=556", joined)
        self.assertIn("hash_match=no", joined)
        self.assertIn("verdict=rejected", joined)
        self.assertIn("verdict=accepted", joined)
        self.assertIn("method=as-is", joined)
        self.assertIn("score_before=", joined)
        self.assertIn("score_after=", joined)


if __name__ == "__main__":
    unittest.main()
