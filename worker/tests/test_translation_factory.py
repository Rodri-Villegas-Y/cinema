"""`build_translator(config)`: one place that maps env to an engine (L40)."""

import unittest
from pathlib import Path

from cinema_worker.config import Config, load_config
from cinema_worker.translation.base import TranslationUnavailable
from cinema_worker.translation.chat import ChatTranslator
from cinema_worker.translation.factory import build_translator
from cinema_worker.translation.local import LocalTranslator

MODELS = "/models/opus"


def config(**env) -> Config:
    values = {"TRANSLATION_MODELS_DIR": MODELS}
    values.update(env)
    return load_config(values)


class LocalEngineTest(unittest.TestCase):
    def test_local_is_the_default_engine(self):
        translator = build_translator(config())

        self.assertIsInstance(translator, LocalTranslator)
        self.assertEqual(translator.engine, "local")
        self.assertEqual(translator.models_dir, Path(MODELS))

    def test_the_local_batch_size_defaults_to_the_engine_default(self):
        translator = build_translator(config())
        self.assertEqual(translator.batch_size, 16)

    def test_the_local_batch_size_and_threads_are_configurable(self):
        translator = build_translator(
            config(TRANSLATION_BATCH_SIZE="8", TRANSLATION_THREADS="3")
        )

        self.assertEqual(translator.batch_size, 8)
        self.assertEqual(translator.threads, 3)


class OffEngineTest(unittest.TestCase):
    def test_off_builds_no_engine(self):
        self.assertIsNone(build_translator(config(TRANSLATION_ENGINE="off")))

    def test_the_engine_name_is_case_insensitive(self):
        self.assertIsNone(build_translator(config(TRANSLATION_ENGINE=" OFF ")))


class OllamaEngineTest(unittest.TestCase):
    def test_ollama_uses_the_v1_endpoint_and_no_key(self):
        translator = build_translator(
            config(
                TRANSLATION_ENGINE="ollama",
                TRANSLATION_MODEL="llama3.1:8b",
                OLLAMA_BASE_URL="http://ollama:11434",
            )
        )

        self.assertIsInstance(translator, ChatTranslator)
        self.assertEqual(translator.engine, "ollama")
        self.assertEqual(translator.model, "llama3.1:8b")
        self.assertEqual(translator.base_url, "http://ollama:11434/v1")
        self.assertIsNone(translator.api_key)
        self.assertEqual(translator.batch_size, 40)

    def test_the_default_ollama_url_is_the_compose_service(self):
        translator = build_translator(
            config(TRANSLATION_ENGINE="ollama", TRANSLATION_MODEL="llama3")
        )
        self.assertEqual(translator.base_url, "http://ollama:11434/v1")

    def test_a_trailing_slash_is_not_doubled(self):
        translator = build_translator(
            config(
                TRANSLATION_ENGINE="ollama",
                TRANSLATION_MODEL="llama3",
                OLLAMA_BASE_URL="http://host:11434/",
            )
        )
        self.assertEqual(translator.base_url, "http://host:11434/v1")

    def test_ollama_without_a_model_is_unavailable(self):
        with self.assertRaises(TranslationUnavailable):
            build_translator(config(TRANSLATION_ENGINE="ollama"))


class OpenaiCompatibleEngineTest(unittest.TestCase):
    def test_the_base_url_and_key_are_used(self):
        translator = build_translator(
            config(
                TRANSLATION_ENGINE="openai-compatible",
                TRANSLATION_MODEL="gpt-4o-mini",
                OPENAI_BASE_URL="https://api.example.com/v1",
                OPENAI_API_KEY="sk-test",
            )
        )

        self.assertIsInstance(translator, ChatTranslator)
        self.assertEqual(translator.base_url, "https://api.example.com/v1")
        self.assertEqual(translator.api_key, "sk-test")
        self.assertEqual(translator.engine, "openai-compatible")

    def test_a_missing_base_url_is_unavailable(self):
        with self.assertRaises(TranslationUnavailable):
            build_translator(
                config(TRANSLATION_ENGINE="openai-compatible", TRANSLATION_MODEL="m")
            )

    def test_a_missing_model_is_unavailable(self):
        with self.assertRaises(TranslationUnavailable):
            build_translator(
                config(
                    TRANSLATION_ENGINE="openai-compatible",
                    OPENAI_BASE_URL="http://host/v1",
                )
            )

    def test_the_chat_batch_size_is_configurable(self):
        translator = build_translator(
            config(
                TRANSLATION_ENGINE="openai-compatible",
                TRANSLATION_MODEL="m",
                OPENAI_BASE_URL="http://host/v1",
                TRANSLATION_BATCH_SIZE="5",
            )
        )
        self.assertEqual(translator.batch_size, 5)


class UnknownEngineTest(unittest.TestCase):
    def test_an_unknown_engine_is_unavailable(self):
        with self.assertRaises(TranslationUnavailable):
            build_translator(Config(translation_engine="nope"))

    def test_the_models_dir_is_configurable(self):
        translator = build_translator(config(TRANSLATION_MODELS_DIR="/tmp/models"))
        self.assertEqual(translator.models_dir, Path("/tmp/models"))


if __name__ == "__main__":
    unittest.main()
