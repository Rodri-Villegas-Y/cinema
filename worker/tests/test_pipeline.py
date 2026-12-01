"""The stage runner: report progress, stop at the first usable track set."""

import unittest

from cinema_worker.pipeline import JobResult, Pipeline, Track, select_tracks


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
            reported, [(11, "searching", None), (11, "syncing", None)]
        )

    def test_a_failing_progress_report_does_not_fail_the_job(self):
        def broken_reporter(*_args, **_kwargs):
            raise RuntimeError("backend hiccup")

        stage = FakeStage([track("es")])
        pipeline = Pipeline([stage], languages=("es",), reporter=broken_reporter)

        result = pipeline.run({"itemId": 12, "languages": ["es"]})

        self.assertEqual(result.state, "ready")
        self.assertEqual(len(result.tracks), 1)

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


if __name__ == "__main__":
    unittest.main()
