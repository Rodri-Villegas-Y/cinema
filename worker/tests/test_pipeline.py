"""The stage runner: report progress, stop at the first usable track set."""

import unittest

from cinema_worker.pipeline import (
    MAX_DETAIL_CHARS,
    JobResult,
    Pipeline,
    StageOutcome,
    Track,
    report_progress,
    select_tracks,
)


class FakeStage:
    def __init__(self, tracks=(), state="searching", name=None, error=None):
        self.name = name or f"fake-{state}"
        self.state = state
        self.calls = 0
        self._tracks = list(tracks)
        self._error = error

    def run(self, job, wanted):
        self.calls += 1
        if self._error is not None:
            raise self._error
        return list(self._tracks)


def track(language, path=None, source="sidecar"):
    return Track(
        language=language, path=path or f"/library/{language}.srt", source=source
    )


class PipelineRunTest(unittest.TestCase):
    def test_first_stage_with_tracks_wins(self):
        first = FakeStage([track("es", "/library/a.es.srt")])
        second = FakeStage([track("es", "/library/b.es.srt")], state="syncing")
        pipeline = Pipeline([first, second], languages=("es",))

        result = pipeline.run({"itemId": 3, "languages": ["es"]})

        self.assertEqual(result.state, "ready")
        self.assertEqual([t.path for t in result.tracks], ["/library/a.es.srt"])
        self.assertEqual(first.calls, 1)
        self.assertEqual(second.calls, 0)
        self.assertIsNone(result.error)

    def test_tracks_for_another_language_do_not_stop_the_run(self):
        first = FakeStage([track("fr")])
        second = FakeStage([track("es", "/library/from-second.es.srt")], state="syncing")
        pipeline = Pipeline([first, second], languages=("es",))

        result = pipeline.run({"itemId": 3, "languages": ["es"]})

        self.assertEqual(result.state, "ready")
        self.assertEqual([t.path for t in result.tracks], ["/library/from-second.es.srt"])
        self.assertEqual(first.calls, 1)
        self.assertEqual(second.calls, 1)

    def test_und_tracks_count_as_usable(self):
        stage = FakeStage([track("und", "/library/movie.srt")])
        result = Pipeline([stage], languages=("es",)).run({"languages": ["es"]})
        self.assertEqual(result.state, "ready")
        self.assertEqual([t.language for t in result.tracks], ["und"])

    def test_no_stage_produces_tracks(self):
        pipeline = Pipeline(
            [FakeStage(), FakeStage(state="syncing")], languages=("es",)
        )
        result = pipeline.run({"itemId": 5, "languages": ["es"]})
        self.assertEqual(result.state, "none")
        self.assertEqual(tuple(result.tracks), ())
        self.assertIsNone(result.error)

    def test_stage_exception_becomes_a_failed_result(self):
        broken = FakeStage(error=RuntimeError("sidecar exploded"))
        after = FakeStage([track("es")], state="syncing")
        pipeline = Pipeline([broken, after], languages=("es",))

        result = pipeline.run({"itemId": 7, "languages": ["es"]})

        self.assertEqual(result.state, "failed")
        self.assertIn("sidecar exploded", result.error or "")
        self.assertIn(broken.name, result.error or "")
        self.assertEqual(after.calls, 0)

    def test_progress_is_reported_per_stage_before_each_run(self):
        """T17b: each stage start keeps `detail=None`; a stage that ends with
        no track then adds one `<stage> found nothing` line, same state."""
        reported = []

        def reporter(item_id, state, detail=None):
            reported.append((item_id, state, detail))

        pipeline = Pipeline(
            [FakeStage(), FakeStage(state="syncing")],
            languages=("es",),
            reporter=reporter,
        )
        pipeline.run({"itemId": 11, "languages": ["es"]})

        self.assertEqual(
            reported,
            [
                (11, "searching", None),
                (11, "searching", "fake-searching found nothing"),
                (11, "syncing", None),
                (11, "syncing", "fake-syncing found nothing"),
            ],
        )

    def test_a_failing_progress_report_does_not_fail_the_job(self):
        def broken_reporter(*_args, **_kwargs):
            raise RuntimeError("backend hiccup")

        stage = FakeStage([track("es")])
        pipeline = Pipeline([stage], languages=("es",), reporter=broken_reporter)

        result = pipeline.run({"itemId": 12, "languages": ["es"]})

        self.assertEqual(result.state, "ready")
        self.assertEqual(len(result.tracks), 1)

    def test_a_stage_that_ends_empty_is_reported_as_found_nothing(self):
        reported = []
        stages = [
            FakeStage(name="sidecar"),
            FakeStage(name="translate", state="translating"),
        ]
        pipeline = Pipeline(
            stages,
            languages=("es",),
            reporter=lambda item_id, state, detail=None: reported.append(
                (item_id, state, detail)
            ),
        )

        pipeline.run({"itemId": 21, "languages": ["es"]})

        self.assertIn((21, "searching", "sidecar found nothing"), reported)
        self.assertIn((21, "translating", "translate found nothing"), reported)

    def test_a_stage_that_delivered_a_track_is_not_reported_as_empty(self):
        reported = []
        pipeline = Pipeline(
            [FakeStage(name="sidecar", tracks=[track("es")])],
            languages=("es",),
            reporter=lambda item_id, state, detail=None: reported.append(
                (item_id, state, detail)
            ),
        )

        pipeline.run({"itemId": 22, "languages": ["es"]})

        self.assertEqual(reported, [(22, "searching", None)])

    def test_job_languages_missing_falls_back_to_config(self):
        stage = FakeStage([track("es")])
        pipeline = Pipeline([stage], languages=("es", "en"))

        self.assertEqual(pipeline.run({"itemId": 13}).state, "ready")
        self.assertEqual(pipeline.run({"itemId": 14, "languages": []}).state, "ready")

    def test_wanted_languages_are_normalised(self):
        stage = FakeStage([track("es")])
        pipeline = Pipeline([stage], languages=("en",))

        result = pipeline.run({"itemId": 15, "languages": [" ES "]})

        self.assertEqual(result.state, "ready")
        self.assertEqual(result.tracks[0].language, "es")


class SelectTracksTest(unittest.TestCase):
    def test_orders_by_wanted_language_and_puts_und_last(self):
        tracks = [track("und"), track("en"), track("es")]
        selected = select_tracks(tracks, ("es", "en"))
        self.assertEqual([t.language for t in selected], ["es", "en", "und"])

    def test_drops_unwanted_languages(self):
        selected = select_tracks([track("fr"), track("es")], ("es",))
        self.assertEqual([t.language for t in selected], ["es"])

    def test_keeps_a_marked_fallback_track(self):
        fallback = Track(
            language="en",
            path="/library/a.en.srt",
            source="opensubtitles",
            fallback=True,
        )
        selected = select_tracks([fallback], ("es",))
        self.assertEqual([t.language for t in selected], ["en"])

    def test_a_fallback_comes_after_the_wanted_languages_and_und(self):
        fallback = Track(
            language="en", path="/library/a.en.srt", fallback=True
        )
        selected = select_tracks([fallback, track("und"), track("es")], ("es",))
        self.assertEqual([t.language for t in selected], ["es", "und", "en"])

    def test_a_fallback_track_payload_has_no_extra_field(self):
        fallback = Track(
            language="en", path="/library/a.en.srt", source="opensubtitles", fallback=True
        )
        self.assertEqual(
            fallback.to_payload(),
            {
                "language": "en",
                "path": "/library/a.en.srt",
                "source": "opensubtitles",
                "autoGenerated": False,
            },
        )

    def test_keeps_one_track_per_language(self):
        selected = select_tracks(
            [track("es", "/library/a.es.srt"), track("es", "/library/b.es.vtt")],
            ("es",),
        )
        self.assertEqual([t.path for t in selected], ["/library/a.es.srt"])

    def test_wanted_languages_are_case_insensitive(self):
        self.assertEqual(len(select_tracks([track("es")], ("ES",))), 1)  # type: ignore[arg-type]


class JobResultPayloadTest(unittest.TestCase):
    def test_ready_payload_matches_the_contract(self):
        result = JobResult("ready", (track("es", "/library/a.es.srt"),))
        self.assertEqual(
            result.to_payload(),
            {
                "state": "ready",
                "tracks": [
                    {
                        "language": "es",
                        "path": "/library/a.es.srt",
                        "source": "sidecar",
                        "autoGenerated": False,
                    }
                ],
            },
        )

    def test_none_payload_has_an_empty_track_list(self):
        self.assertEqual(
            JobResult("none").to_payload(), {"state": "none", "tracks": []}
        )

    def test_failed_payload_carries_the_error(self):
        self.assertEqual(
            JobResult("failed", (), "sidecar: boom").to_payload(),
            {"state": "failed", "tracks": [], "error": "sidecar: boom"},
        )


class StageOutcomeTest(unittest.TestCase):
    """L24 rules 6 and 7: keep earlier tracks, stop when covered, report retries."""

    def test_tracks_from_earlier_stages_are_kept(self):
        first = FakeStage([track("es", "/library/a.es.srt")])
        second = FakeStage([track("en", "/library/b.en.srt")], state="syncing")
        pipeline = Pipeline([first, second], languages=("es", "en"))

        result = pipeline.run({"itemId": 1, "languages": ["es", "en"]})

        self.assertEqual(result.state, "ready")
        self.assertEqual([t.path for t in result.tracks], ["/library/a.es.srt", "/library/b.en.srt"])

    def test_a_partial_language_set_does_not_stop_the_run(self):
        first = FakeStage([track("es")])
        second = FakeStage([track("en", "/library/b.en.srt")], state="syncing")
        pipeline = Pipeline([first, second], languages=("es", "en"))

        result = pipeline.run({"itemId": 1, "languages": ["es", "en"]})

        self.assertEqual(second.calls, 1)
        self.assertEqual([t.language for t in result.tracks], ["es", "en"])

    def test_every_wanted_language_covered_stops_the_run(self):
        first = FakeStage([track("es"), track("en", "/library/b.en.srt")])
        second = FakeStage([track("ko")], state="syncing")
        pipeline = Pipeline([first, second], languages=("es", "en"))

        result = pipeline.run({"itemId": 1, "languages": ["es", "en"]})

        self.assertEqual(second.calls, 0)
        self.assertEqual([t.language for t in result.tracks], ["es", "en"])

    def test_a_stage_outcome_is_accepted_instead_of_a_track_list(self):
        stage = type(
            "OutcomeStage",
            (),
            {
                "name": "opensubtitles",
                "state": "searching",
                "run": lambda self, job, wanted: StageOutcome((track("es"),)),
            },
        )()

        result = Pipeline([stage], languages=("es",)).run({"itemId": 1})

        self.assertEqual(result.state, "ready")
        self.assertEqual(len(result.tracks), 1)

    def test_a_retry_outcome_without_a_wanted_language_is_forwarded(self):
        stage = type(
            "RetryStage",
            (),
            {
                "name": "opensubtitles",
                "state": "searching",
                "run": lambda self, job, wanted: StageOutcome(
                    (), retry_after_seconds=420, detail="quota exhausted"
                ),
            },
        )()

        result = Pipeline([stage], languages=("es",)).run({"itemId": 1})

        self.assertEqual(result.state, "none")
        self.assertEqual(result.retry_after_seconds, 420)
        self.assertEqual(result.detail, "quota exhausted")
        self.assertEqual(
            result.to_payload(),
            {
                "state": "none",
                "tracks": [],
                "detail": "quota exhausted",
                "retryAfterSeconds": 420,
            },
        )

    def test_a_retry_outcome_is_dropped_when_a_wanted_language_arrived(self):
        first = FakeStage([track("es")])
        second = type(
            "RetryStage",
            (),
            {
                "name": "opensubtitles",
                "state": "searching",
                "run": lambda self, job, wanted: StageOutcome(
                    (), retry_after_seconds=900, detail="unavailable"
                ),
            },
        )()

        result = Pipeline([first, second], languages=("es", "en")).run(
            {"itemId": 1, "languages": ["es", "en"]}
        )

        self.assertEqual(result.state, "ready")
        self.assertIsNone(result.retry_after_seconds)
        self.assertEqual(len(result.tracks), 1)

    def test_retry_seconds_are_clamped_to_the_backend_range(self):
        def outcome(seconds):
            stage = type(
                "RetryStage",
                (),
                {
                    "name": "opensubtitles",
                    "state": "searching",
                    "run": lambda self, job, wanted: StageOutcome(
                        (), retry_after_seconds=seconds
                    ),
                },
            )()
            return Pipeline([stage], languages=("es",)).run({"itemId": 1})

        self.assertEqual(outcome(5).retry_after_seconds, 60)
        self.assertEqual(outcome(10_000_000).retry_after_seconds, 172_800)

    def test_a_ready_result_carries_no_retry(self):
        stage = type(
            "BothStage",
            (),
            {
                "name": "opensubtitles",
                "state": "searching",
                "run": lambda self, job, wanted: StageOutcome(
                    (track("es"),), retry_after_seconds=60
                ),
            },
        )()

        result = Pipeline([stage], languages=("es",)).run({"itemId": 1})

        self.assertEqual(result.state, "ready")
        self.assertIsNone(result.retry_after_seconds)
        self.assertNotIn("retryAfterSeconds", result.to_payload())


class StageOutcomePayloadTest(unittest.TestCase):
    def test_detail_alone_is_sent(self):
        self.assertEqual(
            JobResult("none", (), detail="3 candidates rejected").to_payload(),
            {
                "state": "none",
                "tracks": [],
                "detail": "3 candidates rejected",
            },
        )

    def test_a_plain_none_payload_is_unchanged(self):
        self.assertEqual(
            JobResult("none").to_payload(), {"state": "none", "tracks": []}
        )


class DetailLimitTest(unittest.TestCase):
    def test_a_detail_is_trimmed_to_the_contract_limit(self):
        calls = []
        report_progress(
            lambda item_id, state, detail=None: calls.append((item_id, state, detail)),
            3,
            "searching",
            "x" * (MAX_DETAIL_CHARS + 100),
        )

        self.assertEqual(len(calls), 1)
        self.assertEqual(len(calls[0][2]), MAX_DETAIL_CHARS)

    def test_a_report_without_a_usable_item_id_is_dropped(self):
        calls = []
        reporter = lambda item_id, state, detail=None: calls.append(item_id)
        report_progress(reporter, None, "searching", "sidecar found nothing")
        report_progress(reporter, "42", "searching", "sidecar found nothing")
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
