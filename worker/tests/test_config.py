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


if __name__ == "__main__":
    unittest.main()
