"""Config comes from the environment only (12-factor, container friendly)."""

import unittest
from pathlib import Path

from cinema_worker.config import parse_languages, load_config


class ParseLanguagesTest(unittest.TestCase):
    def test_single_language(self):
        self.assertEqual(parse_languages("es"), ("es",))

    def test_splits_trims_and_lowercases(self):
        self.assertEqual(parse_languages(" ES, en ,Es,"), ("es", "en"))

    def test_empty_is_empty(self):
        self.assertEqual(parse_languages(""), ())
        self.assertEqual(parse_languages("   ,  "), ())


class LoadConfigTest(unittest.TestCase):
    def test_defaults(self):
        config = load_config({})
        self.assertEqual(config.backend_url, "http://backend:8080")
        self.assertEqual(config.poll_seconds, 10.0)
        self.assertEqual(config.languages, ("es",))
        self.assertEqual(config.library_dir, Path("/library"))
        self.assertEqual(config.worker_token_file, Path("/data/worker.token"))
        self.assertIsNone(config.worker_token)

    def test_backend_url_override_drops_trailing_slash(self):
        config = load_config({"BACKEND_URL": "http://backend:9999/"})
        self.assertEqual(config.backend_url, "http://backend:9999")

    def test_token_from_env_wins(self):
        config = load_config(
            {"WORKER_TOKEN": "  s3cret  ", "WORKER_TOKEN_FILE": "/tmp/other.token"}
        )
        self.assertEqual(config.worker_token, "s3cret")
        self.assertEqual(config.worker_token_file, Path("/tmp/other.token"))

    def test_blank_env_token_means_read_the_file(self):
        config = load_config({"WORKER_TOKEN": "   "})
        self.assertIsNone(config.worker_token)

    def test_token_file_override(self):
        config = load_config({"WORKER_TOKEN_FILE": "/run/cinema/worker.token"})
        self.assertEqual(config.worker_token_file, Path("/run/cinema/worker.token"))

    def test_languages_override(self):
        config = load_config({"SUBTITLE_LANGUAGES": "ES, en"})
        self.assertEqual(config.languages, ("es", "en"))

    def test_blank_languages_falls_back_to_default(self):
        config = load_config({"SUBTITLE_LANGUAGES": "  "})
        self.assertEqual(config.languages, ("es",))

    def test_poll_seconds_override(self):
        config = load_config({"WORKER_POLL_SECONDS": "2.5"})
        self.assertEqual(config.poll_seconds, 2.5)

    def test_invalid_poll_seconds_falls_back_to_default(self):
        for value in ("abc", "", "0", "-3"):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"WORKER_POLL_SECONDS": value}).poll_seconds, 10.0
                )

    def test_library_dir_override(self):
        config = load_config({"LIBRARY_DIR": "/media/lib"})
        self.assertEqual(config.library_dir, Path("/media/lib"))


class OpensubtitlesConfigTest(unittest.TestCase):
    def test_state_dir_defaults_to_the_container_volume(self):
        self.assertEqual(load_config({}).state_dir, Path("/state"))

    def test_state_dir_override(self):
        self.assertEqual(
            load_config({"STATE_DIR": "/var/state"}).state_dir, Path("/var/state")
        )

    def test_the_base_url_defaults_to_the_public_api(self):
        config = load_config({})
        self.assertEqual(
            config.opensubtitles_base_url, "https://api.opensubtitles.com/api/v1"
        )

    def test_the_base_url_can_be_overridden_and_loses_trailing_slashes(self):
        config = load_config({"OPENSUBTITLES_BASE_URL": "http://127.0.0.1:9/api/v1/"})
        self.assertEqual(config.opensubtitles_base_url, "http://127.0.0.1:9/api/v1")

    def test_credentials_are_read_from_the_environment(self):
        config = load_config(
            {
                "OPENSUBTITLES_API_KEY": " key ",
                "OPENSUBTITLES_USERNAME": "user",
                "OPENSUBTITLES_PASSWORD": " password ",
            }
        )
        self.assertEqual(config.opensubtitles_api_key, "key")
        self.assertEqual(config.opensubtitles_username, "user")
        self.assertEqual(config.opensubtitles_password, "password")
        self.assertTrue(config.opensubtitles_configured)

    def test_a_missing_credential_disables_the_source(self):
        for key in (
            "OPENSUBTITLES_API_KEY",
            "OPENSUBTITLES_USERNAME",
            "OPENSUBTITLES_PASSWORD",
        ):
            with self.subTest(missing=key):
                values = {
                    "OPENSUBTITLES_API_KEY": "key",
                    "OPENSUBTITLES_USERNAME": "user",
                    "OPENSUBTITLES_PASSWORD": "password",
                }
                values[key] = ""
                self.assertFalse(load_config(values).opensubtitles_configured)

    def test_no_credentials_means_disabled(self):
        self.assertFalse(load_config({}).opensubtitles_configured)


if __name__ == "__main__":
    unittest.main()
