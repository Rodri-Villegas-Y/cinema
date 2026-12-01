"""OpenSubtitles client: login, search, download, quota and rate limits (L24)."""

import logging
import unittest
import urllib.error
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker.config import load_config
from cinema_worker.opensubtitles import (
    normalise_base_url,
    AuthenticationFailed,
    OpensubtitlesClient,
    QuotaExceeded,
    Transient,
)
from cinema_worker.state import StateStore
from tests.fake_opensubtitles import FakeOpenSubtitles, candidate, unused_port

API_KEY = "api-key-abc123"
USERNAME = "viewer@example.com"
PASSWORD = "super-secret-password"
TOKEN = "session-token"


class ClientTestCase(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.state_dir = self.root / "state"
        self.fake = FakeOpenSubtitles(token=TOKEN).start()
        self.addCleanup(self.fake.close)
        self.sleeps: list[float] = []
        self.now = 1_700_000_000.0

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

    def client(self, *, config=None, opener=None, min_interval=0.0):
        kwargs = {
            "clock": self.clock,
            "sleep": self.sleep,
            "min_interval": min_interval,
        }
        if opener is not None:
            kwargs["opener"] = opener
        return OpensubtitlesClient(
            config or self.config(), logger=logging.getLogger("cinema_worker.opensubtitles"), **kwargs
        )

    def state(self) -> StateStore:
        return StateStore(self.state_dir)

    def search_body(self, *results):
        self.fake.search_handler = lambda _query: (
            200,
            {"total_count": len(results), "data": list(results)},
        )


class LoginTest(ClientTestCase):
    def test_login_caches_the_token_expiry_and_returned_base_url(self):
        client = self.client()

        token = client.login()

        self.assertEqual(token, TOKEN)
        self.assertEqual(self.fake.login_count, 1)
        state = self.state().load()
        self.assertEqual(state.token, TOKEN)
        self.assertEqual(state.base_url, self.fake.base_url)
        self.assertGreater(state.token_expires_at or 0, self.now)

    def test_a_cached_token_is_reused_without_another_login(self):
        client = self.client()
        client.login()
        client.login()
        self.assertEqual(self.fake.login_count, 1)

    def test_a_token_from_an_earlier_process_is_reused(self):
        self.client().login()
        second = self.client()
        second.login()
        self.assertEqual(self.fake.login_count, 1)

    def test_the_returned_base_url_is_used_for_later_requests(self):
        self.fake.login_handler = lambda _request: (
            200,
            {
                "token": TOKEN,
                "base_url": self.fake.base_url + "/",
                "user": {"remaining_downloads": 20},
            },
        )
        self.search_body(candidate(1))
        client = self.client()

        client.search({"languages": "es"})

        self.assertEqual(client._base, self.fake.base_url)
        self.assertIn("/api/v1/subtitles", self.fake.requests[-1].route)

    def test_a_rejected_login_blocks_those_credentials_for_an_hour(self):
        self.fake.login_handler = lambda _request: (401, {"message": "unauthorized"})
        client = self.client()

        with self.assertLogs("cinema_worker.opensubtitles", level="WARNING") as logs:
            with self.assertRaises(AuthenticationFailed):
                client.login()

        state = self.state().load()
        self.assertIsNotNone(state.login_blocked_until)
        self.assertAlmostEqual(state.login_blocked_until or 0, self.now + 3600, delta=2)
        self.assertEqual(self.fake.login_count, 1)
        joined = "\n".join(logs.output)
        self.assertNotIn(PASSWORD, joined)
        self.assertNotIn(API_KEY, joined)

    def test_a_blocked_login_does_not_reach_the_api_again(self):
        self.fake.login_handler = lambda _request: (401, {"message": "unauthorized"})
        client = self.client()
        with self.assertRaises(AuthenticationFailed):
            client.login()

        with self.assertRaises(AuthenticationFailed):
            client.login()

        self.assertEqual(self.fake.login_count, 1)

    def test_the_block_expires_after_an_hour(self):
        self.fake.login_handler = lambda _request: (401, {"message": "unauthorized"})
        client = self.client()
        with self.assertRaises(AuthenticationFailed):
            client.login()

        self.now += 3601
        self.fake.login_handler = None
        self.assertEqual(client.login(), TOKEN)
        self.assertEqual(self.fake.login_count, 2)

    def test_a_server_error_during_login_is_transient(self):
        self.fake.login_handler = lambda _request: (503, {"message": "maintenance"})
        with self.assertRaises(Transient):
            self.client().login()

    def test_the_credentials_never_reach_the_logs(self):
        client = self.client()
        with self.assertLogs("cinema_worker.opensubtitles", level="DEBUG") as logs:
            client.login()
            self.search_body(candidate(555))
            client.search({"languages": "es"})
            self.fake.remaining = 5
            client.download(555)
        joined = "\n".join(logs.output)
        self.assertNotIn(API_KEY, joined)
        self.assertNotIn(PASSWORD, joined)
        self.assertNotIn(TOKEN, joined)


class SearchTest(ClientTestCase):
    def test_search_returns_the_data_array(self):
        self.search_body(candidate(1), candidate(2))
        results = self.client().search({"languages": "es"})
        self.assertEqual([r["attributes"]["files"][0]["file_id"] for r in results], [1, 2])

    def test_search_sends_the_contract_headers(self):
        self.search_body()
        self.client().search({"moviehash": "abc", "languages": "es"})
        self.client().login()  # cached: no new request

        request = self.fake.requests[-1]
        self.assertEqual(request.header("api-key"), API_KEY)
        self.assertEqual(request.header("user-agent"), "Cinema v0.1.0")
        self.assertEqual(request.header("accept"), "application/json")
        self.assertEqual(request.header("authorization"), f"Bearer {TOKEN}")

    def test_search_params_are_url_encoded(self):
        self.search_body()
        self.client().search({"imdb_id": "83658", "languages": "es,en"})
        self.assertEqual(self.fake.searches[-1], {"imdb_id": "83658", "languages": "es,en"})

    def test_a_server_error_is_transient(self):
        self.fake.search_handler = lambda _query: (500, {"message": "boom"})
        with self.assertRaises(Transient):
            self.client().search({"languages": "es"})

    def test_an_unreachable_host_is_transient(self):
        config = self.config(
            OPENSUBTITLES_BASE_URL=f"http://127.0.0.1:{unused_port()}/api/v1"
        )
        with self.assertRaises(Transient):
            self.client(config=config).search({"languages": "es"})

    def test_a_401_relogins_once_and_retries_the_search(self):
        calls = []

        def handler(_query):
            calls.append(True)
            if len(calls) == 1:
                return 401, {"message": "token expired"}
            return 200, {"total_count": 1, "data": [candidate(555)]}

        self.fake.search_handler = handler
        results = self.client().search({"languages": "es"})

        self.assertEqual(len(results), 1)
        self.assertEqual(self.fake.login_count, 2)
        self.assertEqual(len(calls), 2)

    def test_a_persistent_401_is_an_authentication_failure(self):
        self.fake.search_handler = lambda _query: (401, {"message": "nope"})
        with self.assertRaises(AuthenticationFailed):
            self.client().search({"languages": "es"})

    def test_429_honours_retry_after(self):
        calls = []

        def handler(_query):
            calls.append(True)
            if len(calls) == 1:
                return 429, {"message": "slow down"}, {"retry-after": "2"}
            return 200, {"total_count": 1, "data": [candidate(555)]}

        self.fake.search_handler = handler
        results = self.client().search({"languages": "es"})

        self.assertEqual(len(results), 1)
        self.assertIn(2.0, self.sleeps)


class PacingTest(ClientTestCase):
    def test_requests_are_paced_to_four_per_second(self):
        self.search_body()
        client = self.client(min_interval=0.25)

        client.login()  # the first request never waits
        client.search({"languages": "es"})
        client.search({"languages": "es", "moviehash": "x"})
        client.search({"languages": "es", "imdb_id": "1"})

        self.assertEqual(self.sleeps, [0.25, 0.25, 0.25])

    def test_no_extra_sleep_when_the_interval_already_passed(self):
        self.search_body()
        client = self.client(min_interval=0.25)
        client.login()
        self.now += 1.0
        client.search({"languages": "es"})
        self.assertEqual(self.sleeps, [])


class DownloadTest(ClientTestCase):
    def test_download_returns_the_link_and_updates_the_quota(self):
        self.fake.remaining = 20
        link = self.client().download(555)

        self.assertTrue(link.link.endswith("/files/555.srt"))
        self.assertEqual(link.remaining, 19)
        self.assertAlmostEqual(link.reset_at or 0, self.fake.reset_at, delta=2)
        self.assertEqual(self.state().load().remaining, 19)
        self.assertEqual(self.fake.requests[-1].json(), {"file_id": 555, "sub_format": "srt"})

    def test_quota_exhausted_is_typed_and_records_the_reset_time(self):
        self.fake.download_handler = lambda _file_id, _payload: (
            406,
            self.fake.quota_body(),
        )

        with self.assertRaises(QuotaExceeded) as caught:
            self.client().download(555)

        self.assertAlmostEqual(caught.exception.reset_at or 0, self.fake.reset_at, delta=2)
        state = self.state().load()
        self.assertEqual(state.remaining, 0)
        self.assertAlmostEqual(state.reset_at or 0, self.fake.reset_at, delta=2)

    def test_fetching_the_link_returns_the_raw_bytes(self):
        client = self.client()
        link = client.download(555)
        body = client.fetch_subtitle(link.link)
        self.assertIn(b"-->", body)

    def test_a_file_server_error_is_transient(self):
        class BrokenOpener:
            def __call__(self, request, timeout=None):
                raise urllib.error.HTTPError(
                    request.full_url, 503, "down", {}, None  # type: ignore[arg-type]
                )

        client = self.client(opener=BrokenOpener())
        with self.assertRaises(Transient):
            client.fetch_subtitle(f"{self.fake.url}/files/555.srt")

    def test_a_missing_link_file_is_an_api_error(self):
        from cinema_worker.opensubtitles import ApiError

        with self.assertRaises(ApiError):
            self.client().fetch_subtitle(f"{self.fake.url}/no-such-file")




class NormaliseBaseUrlTest(unittest.TestCase):
    """The live API answers /login with a bare host, not a URL (seen live)."""

    FALLBACK = "https://api.opensubtitles.com/api/v1"

    def test_bare_host_from_the_real_api_becomes_the_https_api_url(self):
        self.assertEqual(
            normalise_base_url("api.opensubtitles.com", self.FALLBACK),
            "https://api.opensubtitles.com/api/v1",
        )

    def test_host_with_scheme_but_no_path_gets_the_api_path(self):
        self.assertEqual(
            normalise_base_url("https://vip-api.opensubtitles.com/", self.FALLBACK),
            "https://vip-api.opensubtitles.com/api/v1",
        )

    def test_a_full_url_is_kept(self):
        self.assertEqual(
            normalise_base_url("http://127.0.0.1:8123/api/v1/", self.FALLBACK),
            "http://127.0.0.1:8123/api/v1",
        )

    def test_blank_or_unusable_values_fall_back(self):
        self.assertEqual(normalise_base_url("   ", self.FALLBACK), self.FALLBACK)
        self.assertEqual(normalise_base_url("https://", self.FALLBACK), self.FALLBACK)


if __name__ == "__main__":
    unittest.main()
