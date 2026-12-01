"""The chat engine: one OpenAI-compatible client for Ollama and OpenAI (L40).

The tests run against a real HTTP server on an ephemeral port, so the urllib
code, the headers, the JSON body and the response parsing are exercised over a
socket — the same way the OpenSubtitles tests do it.
"""

import logging
import unittest

from cinema_worker.translation.base import (
    TranslationFailed,
    TranslationTimeout,
    TranslationUnavailable,
)
from cinema_worker.translation.chat import (
    CONTEXT_CUES,
    DEFAULT_BATCH_SIZE,
    ChatTranslator,
)
from tests.translation_fakes import FakeChatServer, chat_answer

SECRET = "sk-super-secret-key"


def last_cues(request):
    """The cue array the client put on the last line of the user message."""
    return request.cues


class ChatTestCase(unittest.TestCase):
    responder = None

    def setUp(self):
        self.server = FakeChatServer(responder=self.responder).start()
        self.addCleanup(self.server.close)

    def translator(self, **kwargs):
        kwargs.setdefault("engine", "ollama")
        kwargs.setdefault("base_url", f"{self.server.base_url}/v1")
        kwargs.setdefault("model", "llama3")
        return ChatTranslator(**kwargs)


class ValidAnswerTest(ChatTestCase):
    def test_a_json_array_answer_is_used_in_order(self):
        result = self.translator().translate(["Hi", "Hello"], "en", "es")

        self.assertEqual(result, ["HI", "HELLO"])
        self.assertEqual(len(self.server.requests), 1)

    def test_the_request_is_an_openai_chat_completion(self):
        self.translator().translate(["Hi"], "en", "es")

        request = self.server.requests[0]
        self.assertEqual(request.path, "/v1/chat/completions")
        self.assertEqual(request.body["model"], "llama3")
        self.assertFalse(request.body["stream"])
        self.assertEqual(request.body["temperature"], 0)
        system = request.body["messages"][0]
        self.assertEqual(system["role"], "system")
        self.assertIn("JSON array", system["content"])
        self.assertEqual(request.body["messages"][-1]["role"], "user")
        self.assertEqual(last_cues(request), ["Hi"])

    def test_the_api_key_travels_in_the_header_and_never_in_the_logs(self):
        translator = self.translator(engine="openai-compatible", api_key=SECRET)

        with self.assertLogs("cinema_worker.translation.chat", level="DEBUG") as logs:
            translator.translate(["Hi"], "en", "es")

        self.assertEqual(
            self.server.requests[0].authorization, f"Bearer {SECRET}"
        )
        self.assertNotIn(SECRET, "\n".join(logs.output))

    def test_ollama_sends_no_authorization_header(self):
        self.translator().translate(["Hi"], "en", "es")

        self.assertIsNone(self.server.requests[0].authorization)

    def test_a_json_array_wrapped_in_markdown_fences_is_accepted(self):
        server = FakeChatServer(
            responder=lambda request: (
                200,
                {
                    "choices": [
                        {
                            "message": {
                                "content": "```json\n"
                                + chat_answer()(request)[1]["choices"][0]["message"]["content"]
                                + "\n```"
                            }
                        }
                    ]
                },
            )
        ).start()
        self.addCleanup(server.close)
        translator = ChatTranslator(
            engine="ollama", base_url=f"{server.base_url}/v1", model="llama3"
        )

        self.assertEqual(translator.translate(["Hi"], "en", "es"), ["HI"])

    def test_content_split_into_parts_is_joined(self):
        def responder(request):
            return 200, {
                "choices": [
                    {
                        "message": {
                            "content": [
                                {"type": "text", "text": '["HI"'},
                                {"type": "text", "text": "]"},
                            ]
                        }
                    }
                ]
            }

        self.server.responder = responder

        self.assertEqual(self.translator().translate(["Hi"], "en", "es"), ["HI"])

    def test_empty_input_makes_no_request(self):
        self.assertEqual(self.translator().translate([], "en", "es"), [])
        self.assertEqual(self.server.requests, [])


class ContextTest(ChatTestCase):
    def test_the_batch_carries_the_three_preceding_cues(self):
        self.translator(batch_size=1).translate(
            ["one", "two", "three", "four", "five"],
            "en",
            "es",
            context=("cue a", "cue b", "cue c", "cue d"),
        )

        messages = [request.body["messages"][-1]["content"] for request in self.server.requests]
        self.assertIn("cue b", messages[0])
        self.assertIn("cue d", messages[0])  # the last three cues travel
        self.assertNotIn("cue a", messages[0])  # the oldest one is dropped
        # Later batches use the cues of this request as context.
        self.assertIn("one", messages[1])
        self.assertNotIn("cue a", messages[1])
        self.assertIn("five", messages[-1])

    def test_batches_never_exceed_the_batch_size(self):
        self.translator(batch_size=2).translate(
            ["one", "two", "three", "four", "five"], "en", "es"
        )

        self.assertEqual(
            [len(last_cues(request)) for request in self.server.requests], [2, 2, 1]
        )

    def test_the_default_batch_size_is_the_documented_one(self):
        self.assertEqual(DEFAULT_BATCH_SIZE, 40)
        self.assertEqual(CONTEXT_CUES, 3)


class WrongLengthTest(ChatTestCase):
    def responder(self, request):
        cues = last_cues(request)
        if len(cues) > 1:
            return 200, {"choices": [{"message": {"content": '["only one"]'}}]}
        return 200, {"choices": [{"message": {"content": f'["{cues[0].upper()}"]'}}]}

    def test_an_answer_of_the_wrong_length_halves_the_batch(self):
        result = self.translator().translate(["one", "two"], "en", "es")

        self.assertEqual(result, ["ONE", "TWO"])
        self.assertEqual(
            [len(last_cues(request)) for request in self.server.requests], [2, 1, 1]
        )

    def test_a_single_cue_that_still_answers_wrong_raises(self):
        self.server.responder = lambda request: (
            200,
            {"choices": [{"message": {"content": '["one", "two"]'}}]},
        )

        with self.assertRaises(TranslationFailed):
            self.translator().translate(["one"], "en", "es")

    def test_an_answer_that_is_not_json_raises_for_one_cue(self):
        self.server.responder = lambda request: (
            200,
            {"choices": [{"message": {"content": "I cannot help with that."}}]},
        )

        with self.assertRaises(TranslationFailed):
            self.translator().translate(["one"], "en", "es")


class HttpErrorTest(ChatTestCase):
    def test_a_server_error_is_retried_per_cue(self):
        def responder(request):
            if len(last_cues(request)) > 1:
                return 500, {"error": "overloaded"}
            return 200, {"choices": [{"message": {"content": f'["{last_cues(request)[0].upper()}"]'}}]}

        self.server.responder = responder

        self.assertEqual(
            self.translator().translate(["one", "two"], "en", "es"), ["ONE", "TWO"]
        )

    def test_a_server_error_on_a_single_cue_is_a_failure(self):
        self.server.responder = lambda request: (500, {"error": "overloaded"})

        with self.assertRaises(TranslationFailed):
            self.translator().translate(["one"], "en", "es")

    def test_rejected_credentials_are_an_unavailable_engine(self):
        self.server.responder = lambda request: (401, {"error": "bad key"})

        with self.assertRaises(TranslationUnavailable):
            self.translator(api_key=SECRET).translate(["one"], "en", "es")

    def test_a_missing_endpoint_is_an_unavailable_engine(self):
        translator = ChatTranslator(
            engine="openai-compatible",
            base_url=f"{self.server.base_url}/v1",
            model="llama3",
            api_key=SECRET,
        )
        self.server.responder = lambda request: (404, {"error": "no such model"})

        with self.assertRaises(TranslationUnavailable):
            translator.translate(["one"], "en", "es")

    def test_a_body_that_is_not_json_is_a_failure(self):
        self.server.responder = lambda request: (200, b"not json")  # type: ignore[return-value]

        with self.assertRaises(TranslationFailed):
            self.translator().translate(["one"], "en", "es")

    def test_a_response_without_choices_is_a_failure(self):
        self.server.responder = lambda request: (200, {"error": "nope"})

        with self.assertRaises(TranslationFailed):
            self.translator().translate(["one"], "en", "es")


class TimeoutTest(ChatTestCase):
    def test_a_slow_server_raises_a_translation_timeout(self):
        import time

        def slow(request):
            time.sleep(0.25)
            return 200, {"choices": [{"message": {"content": '["HO"]'}}]}

        self.server.responder = slow
        translator = self.translator(request_timeout=0.05)

        with self.assertRaises(TranslationTimeout):
            translator.translate(["one"], "en", "es")


class SupportsTest(ChatTestCase):
    def test_a_chat_engine_claims_every_pair(self):
        translator = self.translator()
        self.assertTrue(translator.supports("en", "es"))
        self.assertTrue(translator.supports("ko", "es"))

    def test_the_engine_and_model_are_reported(self):
        translator = self.translator()
        self.assertEqual(translator.engine, "ollama")
        self.assertEqual(translator.model, "llama3")
        self.assertIsNone(translator.close())

    def test_logging_does_not_include_the_prompt_or_the_key(self):
        translator = self.translator(engine="openai-compatible", api_key=SECRET)
        logger = logging.getLogger("cinema_worker.translation.chat")

        with self.assertLogs(logger, level="DEBUG") as logs:
            translator.translate(["a private line"], "en", "es")

        joined = "\n".join(logs.output)
        self.assertNotIn(SECRET, joined)
        self.assertNotIn("a private line", joined)


if __name__ == "__main__":
    unittest.main()
