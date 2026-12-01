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


class SyncConfigTest(unittest.TestCase):
    """T12 (L36): how strict the validator is and how much quota it may spend."""

    def test_defaults_match_the_design(self):
        config = load_config({})
        self.assertEqual(config.subtitle_sync, "auto")
        self.assertTrue(config.sync_enabled)
        self.assertEqual(config.subtitle_min_score, 0.30)
        self.assertEqual(config.subtitle_max_candidates, 3)
        self.assertEqual(config.subtitle_sync_timeout_seconds, 900.0)
        self.assertEqual(config.vad_aggressiveness, 2)
        # L38: alass's own default split penalty moved cues on a real film.
        self.assertEqual(config.alass_split_penalty, 30.0)
        self.assertEqual(config.subtitle_max_moved_fraction, 0.005)

    def test_sync_can_be_switched_off(self):
        for value in ("off", " OFF ", "Off"):
            with self.subTest(value=value):
                config = load_config({"SUBTITLE_SYNC": value})
                self.assertEqual(config.subtitle_sync, "off")
                self.assertFalse(config.sync_enabled)

    def test_an_unknown_mode_falls_back_to_auto(self):
        for value in ("", "yes", "1", "sometimes"):
            with self.subTest(value=value):
                config = load_config({"SUBTITLE_SYNC": value})
                self.assertEqual(config.subtitle_sync, "auto")
                self.assertTrue(config.sync_enabled)

    def test_the_minimum_score_is_read_and_clamped(self):
        self.assertEqual(load_config({"SUBTITLE_MIN_SCORE": "0.62"}).subtitle_min_score, 0.62)
        self.assertEqual(load_config({"SUBTITLE_MIN_SCORE": "1.5"}).subtitle_min_score, 1.0)
        self.assertEqual(load_config({"SUBTITLE_MIN_SCORE": "-1"}).subtitle_min_score, 0.0)
        for value in ("", "abc", "nan"):
            with self.subTest(value=value):
                self.assertEqual(load_config({"SUBTITLE_MIN_SCORE": value}).subtitle_min_score, 0.30)

    def test_the_candidate_budget_is_read_and_never_zero(self):
        self.assertEqual(
            load_config({"SUBTITLE_MAX_CANDIDATES": "1"}).subtitle_max_candidates, 1
        )
        for value in ("0", "-2", "abc", ""):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"SUBTITLE_MAX_CANDIDATES": value}).subtitle_max_candidates, 3
                )

    def test_the_sync_timeout_is_read_and_positive(self):
        self.assertEqual(
            load_config({"SUBTITLE_SYNC_TIMEOUT_SECONDS": "120"}).subtitle_sync_timeout_seconds,
            120.0,
        )
        for value in ("0", "-5", "abc", ""):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"SUBTITLE_SYNC_TIMEOUT_SECONDS": value}).subtitle_sync_timeout_seconds,
                    900.0,
                )

    def test_the_vad_aggressiveness_is_clamped_to_its_range(self):
        for raw, expected in (("0", 0), ("1", 1), ("3", 3), ("9", 3), ("-1", 0), ("x", 2), ("", 2)):
            with self.subTest(raw=raw):
                self.assertEqual(
                    load_config({"VAD_AGGRESSIVENESS": raw}).vad_aggressiveness, expected
                )

    def test_the_alass_split_penalty_is_read_and_clamped_to_0_1000(self):
        self.assertEqual(
            load_config({"ALASS_SPLIT_PENALTY": "100"}).alass_split_penalty, 100.0
        )
        self.assertEqual(
            load_config({"ALASS_SPLIT_PENALTY": "0"}).alass_split_penalty, 0.0
        )
        self.assertEqual(
            load_config({"ALASS_SPLIT_PENALTY": "12.5"}).alass_split_penalty, 12.5
        )
        self.assertEqual(
            load_config({"ALASS_SPLIT_PENALTY": "5000"}).alass_split_penalty, 1000.0
        )
        self.assertEqual(
            load_config({"ALASS_SPLIT_PENALTY": "-5"}).alass_split_penalty, 0.0
        )
        for value in ("", "abc", "nan", "off"):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"ALASS_SPLIT_PENALTY": value}).alass_split_penalty, 30.0
                )

    def test_the_max_moved_fraction_is_read_and_clamped_to_0_1(self):
        self.assertEqual(
            load_config({"SUBTITLE_MAX_MOVED_FRACTION": "0.2"}).subtitle_max_moved_fraction,
            0.2,
        )
        self.assertEqual(
            load_config({"SUBTITLE_MAX_MOVED_FRACTION": "0"}).subtitle_max_moved_fraction,
            0.0,
        )
        self.assertEqual(
            load_config({"SUBTITLE_MAX_MOVED_FRACTION": "3"}).subtitle_max_moved_fraction,
            1.0,
        )
        self.assertEqual(
            load_config({"SUBTITLE_MAX_MOVED_FRACTION": "-1"}).subtitle_max_moved_fraction,
            0.0,
        )
        for value in ("", "abc", "nan"):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config(
                        {"SUBTITLE_MAX_MOVED_FRACTION": value}
                    ).subtitle_max_moved_fraction,
                    0.005,
                )


class TranslationConfigTest(unittest.TestCase):
    """T13 (L40): the engine, the model, the batch/threads/deadline knobs."""

    def test_defaults_match_the_design(self):
        config = load_config({})
        self.assertEqual(config.translation_engine, "local")
        self.assertTrue(config.translation_enabled)
        self.assertIsNone(config.translation_model)
        self.assertEqual(config.translation_batch_size, 0)
        self.assertEqual(config.translation_threads, 0)
        self.assertEqual(config.translation_max_seconds, 900.0)
        self.assertEqual(config.translation_models_dir, Path("/opt/models"))
        self.assertEqual(config.ollama_base_url, "http://ollama:11434")
        self.assertIsNone(config.openai_base_url)
        self.assertIsNone(config.openai_api_key)

    def test_every_supported_engine_is_accepted(self):
        for value in ("local", "ollama", "openai-compatible", "off"):
            with self.subTest(value=value):
                config = load_config({"TRANSLATION_ENGINE": value})
                self.assertEqual(config.translation_engine, value)

    def test_the_engine_is_case_insensitive_and_unknown_values_fall_back(self):
        self.assertEqual(
            load_config({"TRANSLATION_ENGINE": " OLLAMA "}).translation_engine, "ollama"
        )
        for value in ("", "google", "chat", "1"):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"TRANSLATION_ENGINE": value}).translation_engine,
                    "local",
                )

    def test_off_disables_translation(self):
        self.assertFalse(
            load_config({"TRANSLATION_ENGINE": "off"}).translation_enabled
        )

    def test_the_model_and_the_chat_endpoints_are_read(self):
        config = load_config(
            {
                "TRANSLATION_MODEL": " llama3.1:8b ",
                "OLLAMA_BASE_URL": "http://host:11434/",
                "OPENAI_BASE_URL": "https://api.example.com/v1/",
                "OPENAI_API_KEY": " sk-test ",
            }
        )
        self.assertEqual(config.translation_model, "llama3.1:8b")
        self.assertEqual(config.ollama_base_url, "http://host:11434")
        self.assertEqual(config.openai_base_url, "https://api.example.com/v1")
        self.assertEqual(config.openai_api_key, "sk-test")

    def test_the_batch_size_is_zero_by_default_and_clamped(self):
        self.assertEqual(
            load_config({"TRANSLATION_BATCH_SIZE": "12"}).translation_batch_size, 12
        )
        self.assertEqual(
            load_config({"TRANSLATION_BATCH_SIZE": "-4"}).translation_batch_size, 0
        )
        self.assertEqual(
            load_config({"TRANSLATION_BATCH_SIZE": "9999"}).translation_batch_size, 200
        )
        for value in ("", "abc"):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"TRANSLATION_BATCH_SIZE": value}).translation_batch_size,
                    0,
                )

    def test_the_threads_default_to_auto_and_are_clamped(self):
        self.assertEqual(
            load_config({"TRANSLATION_THREADS": "4"}).translation_threads, 4
        )
        self.assertEqual(
            load_config({"TRANSLATION_THREADS": "-1"}).translation_threads, 0
        )
        self.assertEqual(
            load_config({"TRANSLATION_THREADS": "400"}).translation_threads, 64
        )
        for value in ("", "many"):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"TRANSLATION_THREADS": value}).translation_threads, 0
                )

    def test_the_deadline_is_positive_and_defaults_to_fifteen_minutes(self):
        self.assertEqual(
            load_config({"TRANSLATION_MAX_SECONDS": "120"}).translation_max_seconds,
            120.0,
        )
        for value in ("0", "-5", "abc", ""):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"TRANSLATION_MAX_SECONDS": value}).translation_max_seconds,
                    900.0,
                )

    def test_the_models_dir_is_configurable(self):
        self.assertEqual(
            load_config({"TRANSLATION_MODELS_DIR": "/models"}).translation_models_dir,
            Path("/models"),
        )


class TranscriptionConfigTest(unittest.TestCase):
    """T14 (L43): the generation engine and its GPU-yield knobs."""

    def test_defaults_match_the_design(self):
        config = load_config({})
        self.assertEqual(config.transcription, "on")
        self.assertTrue(config.generation_enabled)
        self.assertEqual(config.transcription_device, "auto")
        self.assertEqual(config.transcription_model, "auto")
        self.assertEqual(config.transcription_language, "auto")
        self.assertEqual(config.transcription_max_seconds, 7200.0)
        self.assertEqual(config.transcription_yield, "wait")
        # Models download under STATE_DIR, so the volume is reused.
        self.assertEqual(
            config.transcription_models_dir, Path("/state/models")
        )

    def test_the_models_dir_follows_the_state_dir(self):
        config = load_config({"STATE_DIR": "/var/state"})
        self.assertEqual(config.transcription_models_dir, Path("/var/state/models"))

    def test_off_disables_generation(self):
        for value in ("off", " OFF ", "Off"):
            with self.subTest(value=value):
                config = load_config({"TRANSCRIPTION": value})
                self.assertEqual(config.transcription, "off")
                self.assertFalse(config.generation_enabled)

    def test_an_unknown_mode_falls_back_to_on(self):
        for value in ("", "yes", "1"):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"TRANSCRIPTION": value}).transcription, "on"
                )

    def test_the_device_is_case_insensitive_and_unknown_values_fall_back(self):
        self.assertEqual(
            load_config({"TRANSCRIPTION_DEVICE": " CUDA "}).transcription_device,
            "cuda",
        )
        for value in ("", "gpu", "mps"):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"TRANSCRIPTION_DEVICE": value}).transcription_device,
                    "auto",
                )

    def test_the_model_is_read_as_free_text(self):
        self.assertEqual(
            load_config({"TRANSCRIPTION_MODEL": " medium "}).transcription_model,
            "medium",
        )
        self.assertEqual(
            load_config({"TRANSCRIPTION_MODEL": ""}).transcription_model, "auto"
        )

    def test_the_language_is_read_as_free_text(self):
        self.assertEqual(
            load_config({"TRANSCRIPTION_LANGUAGE": " ko "}).transcription_language,
            "ko",
        )
        self.assertEqual(
            load_config({"TRANSCRIPTION_LANGUAGE": ""}).transcription_language,
            "auto",
        )

    def test_the_budget_defaults_to_two_hours_and_zero_disables_the_cap(self):
        self.assertEqual(
            load_config({"TRANSCRIPTION_MAX_SECONDS": "120"}).transcription_max_seconds,
            120.0,
        )
        self.assertEqual(
            load_config({"TRANSCRIPTION_MAX_SECONDS": "0"}).transcription_max_seconds,
            0.0,
        )
        for value in ("-5", "abc", ""):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config(
                        {"TRANSCRIPTION_MAX_SECONDS": value}
                    ).transcription_max_seconds,
                    7200.0,
                )

    def test_the_yield_mode_is_read_and_unknown_values_fall_back(self):
        self.assertEqual(
            load_config({"TRANSCRIPTION_YIELD": " off "}).transcription_yield, "off"
        )
        for value in ("", "cpu", "yes"):
            with self.subTest(value=value):
                self.assertEqual(
                    load_config({"TRANSCRIPTION_YIELD": value}).transcription_yield,
                    "wait",
                )
