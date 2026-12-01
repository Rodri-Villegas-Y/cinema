"""The `opensubtitles` stage: hash-first search, one download at a time (L24)."""

import logging
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker.config import load_config
from cinema_worker.moviehash import movie_hash
from cinema_worker.opensubtitles import OpensubtitlesClient
from cinema_worker.opensubtitles_stage import imdb_number, OpensubtitlesStage
from cinema_worker.pipeline import Pipeline, StageOutcome
from cinema_worker.state import OpensubtitlesState, StateStore
from tests.fake_opensubtitles import (
    candidate,
    FakeOpenSubtitles,
    HTML_BODY,
    iso_utc,
    LATIN1_SRT_BODY,
    SRT_BODY,
)

API_KEY = "api-key-abc123"
USERNAME = "viewer@example.com"
PASSWORD = "super-secret-password"
TOKEN = "session-token"
NOW = 1_700_000_000.0
BASE = "Blade Runner (1982)"


class StageTestCase(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.library = self.root / "library"
        self.folder = self.library / "media" / "movies" / BASE
        self.folder.mkdir(parents=True)
        self.video = self.folder / f"{BASE}.mp4"
        # 128 KiB exactly: the smallest file with a hash.
        self.video.write_bytes(b"\0" * 131072)
        self.state_dir = self.root / "state"
        self.fake = FakeOpenSubtitles(token=TOKEN).start()
        self.addCleanup(self.fake.close)
        self.sleeps: list[float] = []
        self.now = NOW

    # -- helpers -----------------------------------------------------------
    def config(self, **env):
        values = {
            "OPENSUBTITLES_API_KEY": API_KEY,
            "OPENSUBTITLES_USERNAME": USERNAME,
            "OPENSUBTITLES_PASSWORD": PASSWORD,
            "OPENSUBTITLES_BASE_URL": self.fake.base_url,
            "STATE_DIR": str(self.state_dir),
        }
        values.update(env)
        return load_config(values)

    def clock(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(round(seconds, 3))
        self.now += seconds

    def client(self, config=None) -> OpensubtitlesClient:
        return OpensubtitlesClient(
            config or self.config(),
            clock=self.clock,
            sleep=self.sleep,
            min_interval=0.0,
            logger=logging.getLogger("cinema_worker.opensubtitles"),
        )

    def stage(self, client=None, **kwargs) -> OpensubtitlesStage:
        return OpensubtitlesStage(
            client or self.client(),
            library_dir=self.library,
            languages=("es",),
            clock=self.clock,
            logger=logging.getLogger("cinema_worker.opensubtitles"),
            **kwargs,
        )

    def job(self, **overrides) -> dict:
        job = {
            "itemId": 42,
            "tmdbId": 78,
            "imdbId": "tt0083658",
            "title": "Blade Runner",
            "year": 1982,
            "filePath": str(self.video),
            "languages": ["es"],
        }
        job.update(overrides)
        return job

    def search_returns(self, hash_results=(), imdb_results=(), tmdb_results=()):
        mapping = {
            "moviehash": list(hash_results),
            "imdb_id": list(imdb_results),
            "tmdb_id": list(tmdb_results),
        }

        def handler(query):
            for key, results in mapping.items():
                if key in query:
                    return 200, {"total_count": len(results), "data": results}
            return 200, {"total_count": 0, "data": []}

        self.fake.search_handler = handler

    def srt(self, name: str) -> Path:
        return self.folder / name

    def remaining_files(self) -> list[str]:
        return sorted(path.name for path in self.folder.iterdir() if path != self.video)


class HashSearchTest(StageTestCase):
    def test_a_hash_hit_is_downloaded_once_and_written_next_to_the_video(self):
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(hash_results=[candidate(555, hash_match=True)])

        outcome = self.stage().run(self.job(), ("es",))

        self.assertIsInstance(outcome, StageOutcome)
        self.assertEqual(len(outcome.tracks), 1)
        track = outcome.tracks[0]
        self.assertEqual(track.language, "es")
        self.assertEqual(track.source, "opensubtitles")
        self.assertEqual(track.path, str(self.srt(f"{BASE}.es.srt")))
        self.assertEqual(self.fake.downloads, [555])
        self.assertEqual(self.fake.searches[0]["moviehash"], movie_hash(self.video))
        self.assertEqual(self.fake.searches[0]["languages"], "es")

        written = Path(track.path).read_text(encoding="utf-8")
        self.assertIn("Hola, señor.", written)
        self.assertNotIn("\r", written)

    def test_a_latin1_download_is_written_as_utf8(self):
        self.fake.serve_file(555, LATIN1_SRT_BODY)
        self.search_returns(hash_results=[candidate(555)])

        outcome = self.stage().run(self.job(), ("es",))

        written = Path(outcome.tracks[0].path).read_text(encoding="utf-8")
        self.assertIn("canción", written)
        self.assertIn("señor", written)
        self.assertEqual(written.encode("utf-8").decode("utf-8"), written)

    def test_the_cache_is_reused_without_paying_with_a_second_download(self):
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(hash_results=[candidate(555)])

        self.stage().run(self.job(), ("es",))
        self.assertEqual(self.fake.downloads, [555])

        second = self.stage().run(self.job(), ("es",))

        self.assertEqual(self.fake.downloads, [555])
        self.assertEqual(len(second.tracks), 1)
        self.assertTrue(self.srt(f"{BASE}.es.srt").exists())

    def test_a_cached_file_survives_the_download_being_gone(self):
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(hash_results=[candidate(555)])
        self.stage().run(self.job(), ("es",))

        self.fake.download_handler = lambda _file_id, _payload: (500, {"message": "down"})
        outcome = self.stage().run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)

    def test_a_file_below_128_kib_falls_back_to_the_imdb_id(self):
        small = self.library / "media" / "movies" / "Small" / "Small (2020).mp4"
        small.parent.mkdir(parents=True)
        small.write_bytes(b"\0" * 1024)
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(imdb_results=[candidate(555)])

        outcome = self.stage().run(self.job(filePath=str(small)), ("es",))

        self.assertEqual(len(outcome.tracks), 1)
        self.assertTrue((small.parent / "Small (2020).es.srt").exists())
        self.assertTrue(self.fake.searches)
        self.assertTrue(all("moviehash" not in query for query in self.fake.searches))
        self.assertEqual(self.fake.searches[0]["imdb_id"], "83658")

    def test_the_tmdb_id_is_the_last_search_step(self):
        self.search_returns(tmdb_results=[])
        self.stage().run(self.job(), ("es",))

        keys = [next(iter(query)) for query in self.fake.searches]
        self.assertEqual(keys[:3], ["moviehash", "imdb_id", "tmdb_id"])
        self.assertEqual(self.fake.searches[2]["tmdb_id"], "78")


class IdHelpersTest(unittest.TestCase):
    def test_imdb_ids_lose_the_prefix_and_leading_zeros(self):
        self.assertEqual(imdb_number("tt0083658"), "83658")
        self.assertEqual(imdb_number("83658"), "83658")

    def test_a_missing_or_bogus_imdb_id_is_none(self):
        for value in (None, "", "n/a", "tt", "ttabc", "tt0000000", 12):
            self.assertIsNone(imdb_number(value), value)


class RankingTest(StageTestCase):
    def test_the_best_candidate_is_the_one_downloaded(self):
        self.fake.serve_file(666, SRT_BODY)
        self.fake.serve_file(777, SRT_BODY)
        self.search_returns(
            imdb_results=[
                candidate(
                    666,
                    release="Some.Other.Movie.1999.720p.WEB-DL-GRP",
                    trusted=False,
                    download_count=999,
                ),
                candidate(
                    777,
                    release="Blade.Runner.1982.1080p.BluRay.x264-GRP",
                    trusted=True,
                    download_count=10,
                ),
            ]
        )

        self.stage().run(self.job(), ("es",))

        self.assertEqual(self.fake.downloads, [777])

    def test_duplicate_candidates_from_two_searches_are_downloaded_once(self):
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(
            hash_results=[candidate(555)],
            imdb_results=[candidate(555)],
        )

        self.stage().run(self.job(), ("es",))

        self.assertEqual(self.fake.downloads, [555])


class ValidationTest(StageTestCase):
    def test_an_html_candidate_is_skipped_and_the_next_one_is_used(self):
        self.fake.serve_file(555, HTML_BODY)
        self.fake.serve_file(556, SRT_BODY)
        self.search_returns(
            imdb_results=[candidate(555, download_count=999), candidate(556, download_count=1)]
        )

        outcome = self.stage().run(self.job(), ("es",))

        self.assertEqual(self.fake.downloads, [555, 556])
        self.assertEqual(len(outcome.tracks), 1)
        self.assertIn("Hola, señor.", Path(outcome.tracks[0].path).read_text(encoding="utf-8"))

    def test_an_empty_candidate_is_skipped(self):
        self.fake.serve_file(555, b"")
        self.fake.serve_file(556, SRT_BODY)
        self.search_returns(imdb_results=[candidate(555), candidate(556)])

        outcome = self.stage().run(self.job(), ("es",))

        self.assertEqual(self.fake.downloads, [555, 556])
        self.assertEqual(len(outcome.tracks), 1)

    def test_a_validator_hook_can_reject_a_candidate(self):
        self.fake.serve_file(555, SRT_BODY)
        self.fake.serve_file(556, SRT_BODY)
        self.search_returns(imdb_results=[candidate(555), candidate(556)])
        seen: list[str] = []

        def validator(path):
            seen.append(Path(path).name)
            # Reject the cached file of the first candidate only.
            return Path(path).name != "555.srt"

        outcome = self.stage(validator=validator).run(self.job(), ("es",))

        self.assertEqual(seen, ["555.srt", "556.srt"])
        self.assertEqual(self.fake.downloads, [555, 556])
        self.assertEqual(len(outcome.tracks), 1)

    def test_a_candidate_that_fails_validation_is_not_written_next_to_the_video(self):
        self.fake.serve_file(555, HTML_BODY)
        self.search_returns(imdb_results=[candidate(555)])

        outcome = self.stage().run(self.job(), ("es",))

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(self.remaining_files(), [])


class _Reporter:
    def __init__(self):
        self.calls = []

    def __call__(self, item_id, state, detail=None):
        self.calls.append((item_id, state, detail))

    @property
    def details(self):
        return [detail for _item, _state, detail in self.calls if detail]


class ProgressTest(StageTestCase):
    """T17b: search step, candidate verdicts and the quota are reported."""

    def test_a_hash_match_is_reported(self):
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(hash_results=[candidate(555, hash_match=True)])
        reporter = _Reporter()

        self.stage(reporter=reporter).run(self.job(), ("es",))

        self.assertIn("hash match found", reporter.details)

    def test_searching_by_imdb_id_is_reported_when_the_hash_misses(self):
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(imdb_results=[candidate(555)])
        reporter = _Reporter()

        self.stage(reporter=reporter).run(self.job(), ("es",))

        self.assertIn("searching by imdb id", reporter.details)
        self.assertNotIn("hash match found", reporter.details)

    def test_no_candidates_are_reported_when_nothing_is_found(self):
        self.search_returns()
        reporter = _Reporter()

        self.stage(reporter=reporter).run(self.job(), ("es",))

        self.assertIn("no candidates", reporter.details)

    def test_a_rejected_candidate_is_reported_with_its_position(self):
        self.fake.serve_file(555, HTML_BODY)
        self.fake.serve_file(556, SRT_BODY)
        self.search_returns(
            imdb_results=[
                candidate(555, download_count=900),
                candidate(556, download_count=1),
            ]
        )
        reporter = _Reporter()

        self.stage(reporter=reporter).run(self.job(), ("es",))

        self.assertIn("candidate 1/2: rejected (not a subtitle)", reporter.details)

    def test_a_quota_exhaustion_is_reported_with_the_retry_time(self):
        self.now = NOW
        self.fake.reset_at = NOW + 120
        self.fake.download_handler = lambda _file_id, _payload: (406, self.fake.quota_body())
        self.search_returns(imdb_results=[candidate(555), candidate(556)])
        reporter = _Reporter()

        self.stage(reporter=reporter).run(self.job(), ("es",))

        # NOW is 2023-11-14T22:13:20Z; the reset is two minutes later.
        self.assertIn("quota exhausted, retry at 22:15 UTC", reporter.details)

    def test_a_failing_reporter_does_not_lose_the_downloaded_track(self):
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(imdb_results=[candidate(555)])

        def reporter(*_args, **_kwargs):
            raise RuntimeError("backend down")

        outcome = self.stage(reporter=reporter).run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)


class QuotaTest(StageTestCase):
    def test_a_406_returns_a_retry_time_and_downloads_nothing_else(self):
        self.now = NOW
        self.fake.reset_at = NOW + 120
        self.fake.download_handler = lambda _file_id, _payload: (406, self.fake.quota_body())
        self.search_returns(
            imdb_results=[candidate(555), candidate(556), candidate(557)]
        )

        outcome = self.stage().run(self.job(), ("es",))

        # reset - now + 5 min = 120 + 300 s.
        self.assertEqual(outcome.retry_after_seconds, 420)
        self.assertEqual(outcome.tracks, ())
        self.assertEqual(self.fake.downloads, [555])
        self.assertIn("quota", (outcome.detail or "").lower())

    def test_zero_remaining_before_the_reset_never_calls_the_api(self):
        StateStore(self.state_dir).save(
            OpensubtitlesState(remaining=0, reset_at=NOW + 3600)
        )
        self.search_returns(imdb_results=[candidate(555)])

        outcome = self.stage().run(self.job(), ("es",))

        self.assertEqual(outcome.retry_after_seconds, 3900)
        self.assertEqual(self.fake.requests, [])
        self.assertEqual(outcome.tracks, ())

    def test_the_quota_is_refilled_after_the_reset(self):
        StateStore(self.state_dir).save(
            OpensubtitlesState(remaining=0, reset_at=NOW - 10)
        )
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(imdb_results=[candidate(555)])

        outcome = self.stage().run(self.job(), ("es",))

        self.assertEqual(len(outcome.tracks), 1)
        self.assertEqual(self.fake.downloads, [555])

    def test_a_429_is_honoured_and_the_search_continues(self):
        calls = []

        def handler(query):
            calls.append(query)
            if len(calls) == 1:
                return 429, {"message": "slow down"}, {"retry-after": "3"}
            return 200, {"total_count": 1, "data": [candidate(555)]}

        self.fake.search_handler = handler
        self.fake.serve_file(555, SRT_BODY)

        outcome = self.stage().run(self.job(), ("es",))

        self.assertIn(3.0, self.sleeps)
        self.assertEqual(len(outcome.tracks), 1)

    def test_a_transient_error_asks_for_a_retry_in_fifteen_minutes(self):
        self.fake.search_handler = lambda _query: (500, {"message": "boom"})

        outcome = self.stage().run(self.job(), ("es",))

        self.assertEqual(outcome.retry_after_seconds, 900)
        self.assertEqual(outcome.tracks, ())
        self.assertIn("unavailable", (outcome.detail or "").lower())


class CredentialsTest(StageTestCase):
    def test_a_rejected_login_is_not_retried_and_asks_for_an_hour(self):
        self.fake.login_handler = lambda _request: (401, {"message": "unauthorized"})
        self.search_returns(imdb_results=[candidate(555)])

        with self.assertLogs("cinema_worker.opensubtitles", level="WARNING") as logs:
            first = self.stage().run(self.job(), ("es",))
            second = self.stage().run(self.job(), ("es",))

        self.assertEqual(self.fake.login_count, 1)
        self.assertEqual(first.retry_after_seconds, 3600)
        self.assertEqual(second.retry_after_seconds, 3600)
        self.assertEqual(self.fake.downloads, [])
        joined = "\n".join(logs.output)
        self.assertNotIn(PASSWORD, joined)
        self.assertNotIn(API_KEY, joined)


class EnglishFallbackTest(StageTestCase):
    def test_english_is_downloaded_when_the_wanted_language_is_missing(self):
        self.fake.serve_file(888, SRT_BODY)
        self.search_returns(imdb_results=[])

        def handler(query):
            if query.get("languages") == "en":
                return 200, {"total_count": 1, "data": [candidate(888, language="en")]}
            return 200, {"total_count": 0, "data": []}

        self.fake.search_handler = handler

        outcome = self.stage().run(self.job(), ("es",))

        self.assertEqual([track.language for track in outcome.tracks], ["en"])
        self.assertEqual(outcome.tracks[0].source, "opensubtitles")
        # Marked as a fallback so the pipeline does not filter it away (rule 6).
        self.assertTrue(outcome.tracks[0].fallback)
        self.assertTrue(self.srt(f"{BASE}.en.srt").exists())
        self.assertEqual(self.fake.downloads, [888])
        self.assertIsNone(outcome.retry_after_seconds)

    def test_the_pipeline_keeps_the_english_fallback_track(self):
        self.fake.serve_file(888, SRT_BODY)
        self.search_returns(imdb_results=[])

        def handler(query):
            if query.get("languages") == "en":
                return 200, {"total_count": 1, "data": [candidate(888, language="en")]}
            return 200, {"total_count": 0, "data": []}

        self.fake.search_handler = handler
        pipeline = Pipeline([self.stage()], languages=("es",))

        result = pipeline.run(self.job())

        self.assertEqual(result.state, "ready")
        self.assertEqual([track.language for track in result.tracks], ["en"])
        self.assertIsNone(result.retry_after_seconds)

    def test_english_is_not_fetched_when_it_was_already_wanted(self):
        self.search_returns()

        outcome = self.stage().run(self.job(), ("es", "en"))

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(self.fake.downloads, [])
        self.assertTrue(
            all(query.get("languages") in ("es", "en") for query in self.fake.searches)
        )

    def test_nothing_found_is_a_plain_none_outcome(self):
        self.search_returns()

        outcome = self.stage().run(self.job(), ("es",))

        self.assertEqual(outcome, StageOutcome())


class FileSafetyTest(StageTestCase):
    def test_no_temporary_file_is_left_beside_the_video(self):
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(hash_results=[candidate(555)])

        self.stage().run(self.job(), ("es",))

        self.assertEqual(self.remaining_files(), [f"{BASE}.es.srt"])

    def test_the_subtitle_is_world_readable(self):
        import stat

        if os.name == "nt":
            self.skipTest("POSIX file modes are not enforced on Windows")
        self.fake.serve_file(555, SRT_BODY)
        self.search_returns(hash_results=[candidate(555)])

        self.stage().run(self.job(), ("es",))

        mode = stat.S_IMODE(self.srt(f"{BASE}.es.srt").stat().st_mode)
        self.assertEqual(mode, 0o644)

    def test_a_video_outside_the_library_is_never_touched(self):
        outside = self.root / "elsewhere" / f"{BASE}.mp4"
        outside.parent.mkdir(parents=True)
        outside.write_bytes(b"\0" * 131072)
        self.search_returns(imdb_results=[candidate(555)])

        outcome = self.stage().run(self.job(filePath=str(outside)), ("es",))

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(self.fake.requests, [])

    def test_a_job_without_a_file_path_is_ignored(self):
        self.assertEqual(self.stage().run(self.job(filePath=None), ("es",)).tracks, ())
        self.assertEqual(self.fake.requests, [])

    def test_a_job_without_ids_or_hash_searches_nothing(self):
        small = self.library / "media" / "movies" / "No Ids" / "No Ids.mkv"
        small.parent.mkdir(parents=True)
        small.write_bytes(b"\0" * 8)

        outcome = self.stage().run(
            {"itemId": 1, "filePath": str(small), "languages": ["es"]}, ("es",)
        )

        self.assertEqual(outcome.tracks, ())
        self.assertEqual(self.fake.requests, [])


class SecretLoggingTest(StageTestCase):
    def test_secrets_never_appear_in_the_stage_logs(self):
        self.fake.serve_file(555, HTML_BODY)
        self.fake.serve_file(556, SRT_BODY)
        self.search_returns(imdb_results=[candidate(555), candidate(556)])

        with self.assertLogs("cinema_worker", level="DEBUG") as logs:
            self.stage().run(self.job(), ("es",))

        joined = "\n".join(logs.output)
        self.assertNotIn(API_KEY, joined)
        self.assertNotIn(PASSWORD, joined)
        self.assertNotIn(TOKEN, joined)


if __name__ == "__main__":
    unittest.main()
