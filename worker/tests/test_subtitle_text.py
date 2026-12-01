"""Subtitle text handling: decode ladder, normalisation, validation (L24 rule 3)."""

import unittest

from cinema_worker.subtitle_text import (
    MAX_SUBTITLE_BYTES,
    SubtitleTextError,
    decode_subtitle,
    looks_like_html,
    looks_like_subtitle,
    normalize_newlines,
    validate_subtitle,
)

#: A Spanish SRT encoded as Latin-1 (one byte per accented character).
SPANISH_LATIN1 = (
    "1\r\n"
    "00:00:01,000 --> 00:00:03,000\r\n"
    "El señor canta una canción.\r\n"
    "\r\n"
    "2\r\n"
    "00:00:04,000 --> 00:00:06,000\r\n"
    "¿Dónde está?\r\n"
).encode("latin-1")

SPANISH = (
    "1\n00:00:01,000 --> 00:00:03,000\nEl señor canta una canción.\n"
)

VTT = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHola\n"


class DecodeLadderTest(unittest.TestCase):
    def test_utf8_is_the_first_choice(self):
        data = "1\n00:00:01,000 --> 00:00:02,000\ncanción\n".encode("utf-8")
        self.assertIn("canción", decode_subtitle(data))

    def test_a_bom_is_stripped(self):
        data = "1\n00:00:01,000 --> 00:00:02,000\nhola\n".encode("utf-8-sig")
        text = decode_subtitle(data)
        self.assertFalse(text.startswith("\ufeff"))
        self.assertTrue(text.startswith("1"))

    def test_latin1_bytes_come_out_as_correct_utf8(self):
        text = decode_subtitle(SPANISH_LATIN1)
        self.assertIn("canción", text)
        self.assertIn("señor", text)
        self.assertIn("¿Dónde está?", text)
        # The result is real Unicode, not mojibake.
        self.assertNotIn("Ã", text)
        self.assertEqual(text.encode("utf-8").decode("utf-8"), text)

    def test_cp1252_wins_over_latin1_for_smart_quotes(self):
        data = (
            "1\n00:00:01,000 --> 00:00:02,000\n\u201cmúsica\u201d\n".encode("cp1252")
        )
        text = decode_subtitle(data)
        self.assertIn("\u201cmúsica\u201d", text)

    def test_undecodable_input_is_a_typed_error(self):
        # latin-1 accepts every byte, so the ladder only fails on the type.
        with self.assertRaises(SubtitleTextError):
            decode_subtitle("not bytes")  # type: ignore[arg-type]


class NormalizeTest(unittest.TestCase):
    def test_crlf_and_cr_become_lf(self):
        self.assertEqual(normalize_newlines("a\r\nb\rc\n"), "a\nb\nc\n")

    def test_a_bom_is_stripped(self):
        self.assertEqual(normalize_newlines("\ufeffWEBVTT\n"), "WEBVTT\n")


class ValidateTest(unittest.TestCase):
    def test_a_latin1_srt_is_valid(self):
        self.assertTrue(validate_subtitle(SPANISH_LATIN1))

    def test_a_utf8_srt_and_a_vtt_are_valid(self):
        self.assertTrue(validate_subtitle(SPANISH.encode("utf-8")))
        self.assertTrue(validate_subtitle(VTT.encode("utf-8")))

    def test_html_is_rejected(self):
        self.assertTrue(looks_like_html("<!DOCTYPE html><html></html>"))
        for body in (
            b"<!DOCTYPE html><html><body>Blocked</body></html>",
            b"<html>\n<body>403</body>\n</html>",
            b"<head><title>nope</title></head>",
        ):
            self.assertFalse(validate_subtitle(body), body)

    def test_an_html_page_with_cue_arrows_is_still_rejected(self):
        body = b"<html><body>00:00:01,000 --> 00:00:02,000</body></html>"
        self.assertFalse(validate_subtitle(body))

    def test_empty_and_binary_bodies_are_rejected(self):
        for body in (b"", b"   \n\n", b"\xff\xfe\x00\x01"):
            self.assertFalse(validate_subtitle(body), body)

    def test_a_body_without_cues_is_rejected(self):
        self.assertFalse(validate_subtitle(b"just some text\nnothing else\n"))

    def test_a_body_over_two_megabytes_is_rejected(self):
        cue = "1\n00:00:01,000 --> 00:00:02,000\nhola\n"
        body = (cue.encode("utf-8") * (MAX_SUBTITLE_BYTES // len(cue) + 10))
        self.assertGreater(len(body), MAX_SUBTITLE_BYTES)
        self.assertFalse(validate_subtitle(body))

    def test_markup_inside_a_cue_is_not_html(self):
        body = "1\n00:00:01,000 --> 00:00:02,000\n<i>hola</i>\n".encode("utf-8")
        self.assertTrue(validate_subtitle(body))

    def test_looks_like_subtitle_accepts_text_too(self):
        self.assertTrue(looks_like_subtitle(SPANISH))
        self.assertFalse(looks_like_subtitle("no cues here"))


if __name__ == "__main__":
    unittest.main()
