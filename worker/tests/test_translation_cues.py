"""Cue-aware translation: SRT round-trip and the text handling rules (L40).

Everything here is pure: a fake translator records what it was asked and the
tests assert the text going in, the text coming out, the guards around it and
the stats the stage and the CLI report.
"""

import logging
import unittest

from cinema_worker.translation.base import (
    TranslationFailed,
    TranslationTimeout,
    UnsupportedPair,
)
from cinema_worker.translation.cues import (
    is_degenerate,
    parse_srt,
    render_srt,
    repeated_ngram,
    split_sentences,
    translate_srt,
    wrap_text,
)
from tests.translation_fakes import FakeTranslator

SRT = (
    "1\n00:00:01,000 --> 00:00:02,500\nHello there\n\n"
    "2\n00:00:03,000 --> 00:00:04,000\n- Hi\n- Hello\n\n"
    "3\n00:00:05,000 --> 00:00:06,000\n<i>Italic line</i>\n"
)


def one(*lines, start="00:00:01,000", end="00:00:02,000", number="1"):
    """One-cue SRT document."""
    return f"{number}\n{start} --> {end}\n" + "\n".join(lines) + "\n"


def body(text, *, cue=0):
    """The text lines of cue `cue` of a rendered SRT."""
    return list(parse_srt(text)[cue].lines)


class ParseRenderTest(unittest.TestCase):
    def test_a_document_round_trips_with_ids_times_and_blank_lines(self):
        self.assertEqual(render_srt(parse_srt(SRT)), SRT)

    def test_cue_fields_are_kept_as_written(self):
        cues = parse_srt(SRT)
        self.assertEqual(len(cues), 3)
        self.assertEqual(cues[1].number, "2")
        self.assertEqual(cues[1].timing, "00:00:03,000 --> 00:00:04,000")
        self.assertEqual(cues[1].lines, ("- Hi", "- Hello"))

    def test_a_cue_without_a_number_round_trips(self):
        text = "00:00:01,000 --> 00:00:02,000\nHello\n"
        cues = parse_srt(text)
        self.assertIsNone(cues[0].number)
        self.assertEqual(render_srt(cues), text)

    def test_position_hints_stay_on_the_timing_line(self):
        text = "1\n00:00:01,000 --> 00:00:02,000 X1:040 X2:600\nHello\n"
        self.assertEqual(render_srt(parse_srt(text)), text)

    def test_a_webvtt_header_is_preserved(self):
        text = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nHello\n"
        cues = parse_srt(text)
        self.assertIsNone(cues[0].timing)
        self.assertEqual(render_srt(cues), text)

    def test_crlf_is_normalised_and_the_result_ends_with_one_newline(self):
        cues = parse_srt("1\r\n00:00:01,000 --> 00:00:02,000\r\nHello\r\n")
        self.assertEqual(render_srt(cues), "1\n00:00:01,000 --> 00:00:02,000\nHello\n")

    def test_empty_text_has_no_cues(self):
        self.assertEqual(parse_srt(""), [])
        self.assertEqual(render_srt([]), "")


class WrapTest(unittest.TestCase):
    def test_a_short_line_stays_one_line(self):
        self.assertEqual(wrap_text("Hola"), ["Hola"])

    def test_two_lines_are_balanced(self):
        self.assertEqual(
            wrap_text("one two three four five six", width=20),
            ["one two three", "four five six"],
        )

    def test_never_more_than_two_lines_when_a_balanced_split_fits(self):
        lines = wrap_text("Esta línea fue cortada por el autor y sigue aquí mismo")
        self.assertEqual(len(lines), 2)
        self.assertTrue(all(len(line) <= 42 for line in lines), lines)

    def test_a_word_longer_than_the_width_is_not_broken(self):
        self.assertEqual(wrap_text("x" * 60), ["x" * 60])

    def test_whitespace_is_collapsed(self):
        self.assertEqual(wrap_text("  hola   mundo  "), ["hola mundo"])


class SplitSentencesTest(unittest.TestCase):
    """The sentence splitter of T13b, on the examples measured live (L41)."""

    def test_the_real_multi_sentence_cues_split_into_every_sentence(self):
        table = [
            ("A tortoise? What's that?", ["A tortoise?", "What's that?"]),
            ("No. Four. Two, two, four.", ["No.", "Four.", "Two, two, four."]),
            (
                "Stop right where you are! You know the score, pal.",
                ["Stop right where you are!", "You know the score, pal."],
            ),
            (
                "Cold! Those are my eyes! Freezing!",
                ["Cold!", "Those are my eyes!", "Freezing!"],
            ),
            (
                "You wouldn't have come if I just asked you to. Sit down, pal.",
                [
                    "You wouldn't have come if I just asked you to.",
                    "Sit down, pal.",
                ],
            ),
        ]
        for text, expected in table:
            with self.subTest(text=text):
                self.assertEqual(split_sentences(text), expected)

    def test_a_terminator_run_ends_one_sentence(self):
        self.assertEqual(split_sentences("Really?! Yes."), ["Really?!", "Yes."])
        self.assertEqual(split_sentences("Stop!! Now."), ["Stop!!", "Now."])

    def test_titles_and_abbreviations_do_not_end_a_sentence(self):
        table = [
            ("Mr. Deckard has 3 kids", ["Mr. Deckard has 3 kids"]),
            (
                "Ask Dr. Smith and Mrs. Jones about it.",
                ["Ask Dr. Smith and Mrs. Jones about it."],
            ),
            (
                "Ms. Lane met Prof. Tyrell yesterday.",
                ["Ms. Lane met Prof. Tyrell yesterday."],
            ),
            ("He is Sr. Jones Jr. today.", ["He is Sr. Jones Jr. today."]),
            ("Bring tape, glue, etc. Then go.", ["Bring tape, glue, etc. Then go."]),
            (
                "The fight was Smith vs. Jones. Then it ended.",
                ["The fight was Smith vs. Jones.", "Then it ended."],
            ),
            (
                "It was built by St. Peter. Then it burned.",
                ["It was built by St. Peter.", "Then it burned."],
            ),
        ]
        for text, expected in table:
            with self.subTest(text=text):
                self.assertEqual(split_sentences(text), expected)

    def test_no_followed_by_a_number_is_not_a_sentence_end(self):
        self.assertEqual(split_sentences("No. 5 is missing."), ["No. 5 is missing."])
        self.assertEqual(
            split_sentences("No. Four. Two, two, four."),
            ["No.", "Four.", "Two, two, four."],
        )

    def test_single_letter_initials_are_not_a_sentence_end(self):
        self.assertEqual(
            split_sentences("J.F. Sebastian built them."),
            ["J.F. Sebastian built them."],
        )
        self.assertEqual(
            split_sentences("J. F. Sebastian built them."),
            ["J. F. Sebastian built them."],
        )
        self.assertEqual(
            split_sentences("He fought in the U.S. Army."),
            ["He fought in the U.S. Army."],
        )

    def test_a_decimal_is_not_a_sentence_end(self):
        self.assertEqual(
            split_sentences("It costs 3.5 million. That's a lot."),
            ["It costs 3.5 million.", "That's a lot."],
        )
        self.assertEqual(split_sentences("It costs 3.5 million"), ["It costs 3.5 million"])

    def test_an_ellipsis_is_a_hesitation_not_an_end(self):
        self.assertEqual(
            split_sentences("Well... I guess you're right."),
            ["Well... I guess you're right."],
        )
        self.assertEqual(split_sentences("I can't believe it..."), ["I can't believe it..."])
        self.assertEqual(split_sentences("Wait... What?"), ["Wait...", "What?"])
        self.assertEqual(
            split_sentences("I don't know\u2026 Maybe."),
            ["I don't know\u2026", "Maybe."],
        )

    def test_a_closing_quote_stays_with_its_sentence(self):
        self.assertEqual(
            split_sentences('He said "Stop." Then he left.'),
            ['He said "Stop."', "Then he left."],
        )

    def test_spanish_openers_start_a_sentence(self):
        self.assertEqual(
            split_sentences("\u00bfQu\u00e9 haces? \u00a1Cuidado!"),
            ["\u00bfQu\u00e9 haces?", "\u00a1Cuidado!"],
        )
        self.assertEqual(
            split_sentences("\u00bfVienes? S\u00ed."), ["\u00bfVienes?", "S\u00ed."]
        )

    def test_a_dash_dialogue_marker_starts_a_sentence(self):
        self.assertEqual(
            split_sentences("Stop. - No, wait."), ["Stop.", "- No, wait."]
        )

    def test_a_lowercase_word_after_the_terminator_does_not_split(self):
        self.assertEqual(
            split_sentences("A tortoise? what's that?"), ["A tortoise? what's that?"]
        )

    def test_a_single_short_sentence_is_one_unit(self):
        self.assertEqual(split_sentences("Hello."), ["Hello."])
        self.assertEqual(split_sentences("Hola"), ["Hola"])

    def test_empty_and_whitespace_have_no_sentences(self):
        self.assertEqual(split_sentences(""), [])
        self.assertEqual(split_sentences("   \t\n "), [])

    def test_joining_the_sentences_gives_back_the_normalised_text(self):
        table = [
            "A tortoise? What's that?",
            "No. Four. Two, two, four.",
            "Mr. Deckard has 3 kids",
            "J. F. Sebastian built them.",
            "It costs 3.5 million. That's a lot.",
            "Well... I guess you're right.",
            'He said "Stop." Then he left.',
            "\u00bfQu\u00e9 haces? \u00a1Cuidado!",
            "  lots   of   space.   Then   more.  ",
            "Hola",
        ]
        for text in table:
            with self.subTest(text=text):
                sentences = split_sentences(text)
                self.assertEqual(" ".join(sentences), " ".join(text.split()))
                self.assertTrue(all(sentence for sentence in sentences), sentences)


class GuardTest(unittest.TestCase):
    def test_empty_output_is_degenerate(self):
        self.assertTrue(is_degenerate("Hello", ""))
        self.assertTrue(is_degenerate("Hello", "   "))

    def test_more_than_four_times_the_source_length_is_degenerate(self):
        self.assertTrue(is_degenerate("Hello", "x" * 21))

    def test_exactly_four_times_the_source_length_is_accepted(self):
        self.assertFalse(is_degenerate("Hello", "x" * 20))

    def test_a_repeated_ngram_loop_is_degenerate(self):
        self.assertTrue(is_degenerate("Hello", "muy muy muy muy"))
        self.assertTrue(is_degenerate("Hello", "que si que si que si que si"))

    def test_a_normal_translation_is_not_degenerate(self):
        self.assertFalse(is_degenerate("Hello there", "Hola a todos"))

    def test_repeated_ngram_reports_what_repeats(self):
        self.assertEqual(repeated_ngram("no no no no"), "no")
        self.assertEqual(repeated_ngram("a b a b a b a b"), "a b")
        self.assertIsNone(repeated_ngram("la la la"))
        self.assertIsNone(repeated_ngram("Hola a todos"))


class TranslateSrtTest(unittest.TestCase):
    def setUp(self):
        # The fallback paths log warnings on purpose; keep the suite readable.
        logging.getLogger("cinema_worker.translation").setLevel(logging.ERROR)
        self.addCleanup(
            logging.getLogger("cinema_worker.translation").setLevel, logging.NOTSET
        )

    def translate(self, text, translator=None, **kwargs):
        translator = translator or FakeTranslator()
        return translate_srt(text, "en", "es", translator, **kwargs), translator

    def test_every_cue_is_translated_in_one_batch_and_the_srt_keeps_its_shape(self):
        (result, stats), translator = self.translate(SRT)

        self.assertEqual(translator.batches, [["Hello there", "Hi", "Hello", "Italic line"]])
        self.assertIn("HELLO THERE", result)
        self.assertIn("- HI", result)
        self.assertEqual(
            [cue.number for cue in parse_srt(result)], ["1", "2", "3"]
        )
        self.assertEqual(parse_srt(result)[0].timing, "00:00:01,000 --> 00:00:02,500")
        self.assertEqual(stats.cues, 3)
        self.assertEqual(stats.units, 4)
        self.assertEqual(stats.translated, 4)
        self.assertEqual(stats.kept_source, 0)
        self.assertEqual(stats.engine, "fake")
        self.assertEqual(stats.model, "fake-model")
        self.assertGreaterEqual(stats.seconds, 0.0)

    def test_formatting_tags_are_stripped_translated_and_reapplied(self):
        (result, _stats), translator = self.translate(one("<i>Hello there</i>"))

        self.assertEqual(translator.batches, [["Hello there"]])
        self.assertEqual(body(result), ["<i>HELLO THERE</i>"])

    def test_bold_underline_and_a_position_marker_survive(self):
        (result, _stats), translator = self.translate(
            one("{\\an8}<b><u>Watch out</u></b>")
        )

        self.assertEqual(translator.batches, [["Watch out"]])
        self.assertEqual(body(result), ["{\\an8}<b><u>WATCH OUT</u></b>"])

    def test_italic_across_two_lines_wraps_the_whole_cue(self):
        (result, _stats), translator = self.translate(
            one("<i>This is a long line", "wrapped in italics</i>")
        )

        self.assertEqual(
            translator.batches, [["This is a long line wrapped in italics"]]
        )
        self.assertEqual(body(result), ["<i>THIS IS A LONG LINE WRAPPED IN ITALICS</i>"])

    def test_dialogue_dash_lines_are_translated_per_line_and_keep_their_dash(self):
        (result, _stats), translator = self.translate(one("- Hi", "- Hello"))

        self.assertEqual(translator.batches, [["Hi", "Hello"]])
        self.assertEqual(body(result), ["- HI", "- HELLO"])

    def test_soft_wrapped_lines_are_joined_for_translation(self):
        (result, _stats), translator = self.translate(
            one("This line was wrapped by the author", "and it continues here")
        )

        self.assertEqual(
            translator.batches,
            [["This line was wrapped by the author and it continues here"]],
        )
        self.assertTrue(len(body(result)) <= 2, body(result))
        self.assertEqual(
            " ".join(body(result)),
            "THIS LINE WAS WRAPPED BY THE AUTHOR AND IT CONTINUES HERE",
        )

    def test_the_translation_is_rewrapped_to_two_lines_of_about_42_chars(self):
        spanish = "Esta línea fue cortada por el autor y sigue aquí mismo"
        (result, _stats), _translator = self.translate(
            one("This line was wrapped by the author", "and it continues here"),
            FakeTranslator(lambda _text: spanish),
        )

        lines = body(result)
        self.assertEqual(len(lines), 2)
        self.assertTrue(all(len(line) <= 42 for line in lines), lines)
        self.assertEqual(" ".join(lines), spanish)

    def test_a_music_line_is_kept_and_never_sent_to_the_engine(self):
        (result, stats), translator = self.translate(one("♪"))

        self.assertEqual(translator.calls, [])
        self.assertEqual(body(result), ["♪"])
        self.assertEqual(stats.cues, 1)
        self.assertEqual(stats.units, 0)
        self.assertEqual(stats.kept_source, 0)

    def test_music_notes_next_to_words_are_kept_verbatim(self):
        (result, _stats), translator = self.translate(one("♪ La la ♪"))

        # The notes never reach the engine: a live OPUS-MT run answered `*…*`.
        self.assertEqual(translator.batches, [["La la"]])
        self.assertEqual(body(result), ["♪ LA LA ♪"])

    def test_music_notes_are_kept_even_when_the_engine_rewrites_them(self):
        (result, _stats), _translator = self.translate(
            one("♪ La la ♪"), FakeTranslator(lambda _text: "* La la *")
        )

        self.assertEqual(body(result), ["♪ * La la * ♪"])

    def test_notes_around_a_bracketed_line_are_all_kept(self):
        (result, _stats), translator = self.translate(one("♪ [door slams] ♪"))

        self.assertEqual(translator.batches, [["door slams"]])
        self.assertEqual(body(result), ["♪ [DOOR SLAMS] ♪"])

    def test_bracketed_text_is_translated_with_the_brackets_kept(self):
        (result, _stats), translator = self.translate(one("[door slams]"))

        self.assertEqual(translator.batches, [["door slams"]])
        self.assertEqual(body(result), ["[DOOR SLAMS]"])

    def test_parenthesised_text_is_translated_with_the_parentheses_kept(self):
        (result, _stats), translator = self.translate(one("(phone rings)"))

        self.assertEqual(translator.batches, [["phone rings"]])
        self.assertEqual(body(result), ["(PHONE RINGS)"])

    def test_numbers_and_names_are_left_to_the_engine(self):
        (result, _stats), translator = self.translate(one("Mr. Deckard has 3 kids"))

        self.assertEqual(translator.batches, [["Mr. Deckard has 3 kids"]])
        self.assertEqual(body(result), ["MR. DECKARD HAS 3 KIDS"])

    # -- sentences (T13b, defect L41) ---------------------------------------

    def test_every_sentence_of_a_cue_is_its_own_engine_item(self):
        (result, stats), translator = self.translate(one("A tortoise? What's that?"))

        # The engine used to answer only the first sentence and the rest of the
        # cue vanished; each sentence is one item now.
        self.assertEqual(translator.batches, [["A tortoise?", "What's that?"]])
        self.assertEqual(body(result), ["A TORTOISE? WHAT'S THAT?"])
        self.assertEqual((stats.cues, stats.units), (1, 2))

    def test_the_real_multi_sentence_cues_keep_every_sentence_in_the_output(self):
        for text in [
            "A tortoise? What's that?",
            "No. Four. Two, two, four.",
            "Stop right where you are! You know the score, pal.",
            "Cold! Those are my eyes! Freezing!",
            "You wouldn't have come if I just asked you to. Sit down, pal.",
        ]:
            with self.subTest(text=text):
                translator = FakeTranslator()
                result, stats = translate_srt(one(text), "en", "es", translator)
                sentences = split_sentences(text)
                self.assertGreaterEqual(len(sentences), 2)
                self.assertEqual(translator.batches, [sentences])
                self.assertEqual(" ".join(body(result)), " ".join(sentences).upper())
                self.assertEqual((stats.units, stats.kept_source), (len(sentences), 0))

    def test_a_dialogue_dash_line_with_two_sentences_sends_both(self):
        (result, stats), translator = self.translate(one("- Stop! Wait!", "- Go."))

        self.assertEqual(translator.batches, [["Stop!", "Wait!", "Go."]])
        self.assertEqual(body(result), ["- STOP! WAIT!", "- GO."])
        self.assertEqual(stats.units, 3)

    def test_an_italic_two_sentence_cue_wraps_the_tags_around_the_whole_text(self):
        (result, _stats), translator = self.translate(
            one("<i>A tortoise? What's that? It's not a tortoise at all.</i>")
        )

        self.assertEqual(
            translator.batches,
            [["A tortoise?", "What's that?", "It's not a tortoise at all."]],
        )
        lines = body(result)
        self.assertEqual(len(lines), 2)
        self.assertTrue(lines[0].startswith("<i>"), lines)
        self.assertTrue(lines[-1].endswith("</i>"), lines)
        self.assertEqual(
            " ".join(lines).removeprefix("<i>").removesuffix("</i>"),
            "A TORTOISE? WHAT'S THAT? IT'S NOT A TORTOISE AT ALL.",
        )

    def test_brackets_wrap_a_split_sentence_list(self):
        (result, _stats), translator = self.translate(
            one("[phone rings. Nobody answers.]")
        )

        self.assertEqual(translator.batches, [["phone rings.", "Nobody answers."]])
        self.assertEqual(body(result), ["[PHONE RINGS. NOBODY ANSWERS.]"])

    def test_music_notes_wrap_a_two_sentence_line(self):
        (result, _stats), translator = self.translate(
            one("♪ Hello there. How are you? ♪")
        )

        self.assertEqual(translator.batches, [["Hello there.", "How are you?"]])
        self.assertEqual(body(result), ["♪ HELLO THERE. HOW ARE YOU? ♪"])

    def test_a_music_line_between_two_sentences_still_splits_the_prose(self):
        (result, _stats), translator = self.translate(
            one("One. Two.", "♪", "Three. Four.")
        )

        self.assertEqual(translator.batches, [["One.", "Two.", "Three.", "Four."]])
        self.assertEqual(body(result), ["ONE. TWO.", "♪", "THREE. FOUR."])

    def test_the_original_timings_and_numbers_are_untouched(self):
        (result, _stats), _translator = self.translate(SRT)

        self.assertEqual(
            [cue.timing for cue in parse_srt(result)],
            [cue.timing for cue in parse_srt(SRT)],
        )
        self.assertEqual(render_srt(parse_srt(result)).count("\n\n"), 2)


class EmptyOutputGuardTest(unittest.TestCase):
    def setUp(self):
        logging.getLogger("cinema_worker.translation").setLevel(logging.ERROR)
        self.addCleanup(
            logging.getLogger("cinema_worker.translation").setLevel, logging.NOTSET
        )

    def test_an_empty_output_is_retried_once_with_a_ngram_limit(self):
        translator = FakeTranslator(lambda text: "" if len(translator.calls) == 1 else "HOLA")
        # Bind after construction so the mapper can look at the call count.
        result, stats = translate_srt(one("Hello"), "en", "es", translator)

        self.assertEqual(len(translator.calls), 2)
        self.assertIsNone(translator.calls[0].no_repeat_ngram_size)
        self.assertEqual(translator.calls[1].no_repeat_ngram_size, 3)
        self.assertEqual(body(result), ["HOLA"])
        self.assertEqual(stats.kept_source, 0)

    def test_a_second_degenerate_answer_keeps_the_source_text(self):
        translator = FakeTranslator(lambda _text: "")
        result, stats = translate_srt(one("Hello"), "en", "es", translator)

        self.assertEqual(len(translator.calls), 2)
        self.assertEqual(body(result), ["Hello"])
        self.assertEqual(stats.kept_source, 1)
        self.assertEqual(stats.translated, 0)

    def test_an_output_four_times_too_long_keeps_the_source_text(self):
        translator = FakeTranslator(lambda _text: "x" * 200)
        result, stats = translate_srt(one("Hello"), "en", "es", translator)

        self.assertEqual(body(result), ["Hello"])
        self.assertEqual(stats.kept_source, 1)

    def test_a_repeated_ngram_loop_keeps_the_source_text(self):
        translator = FakeTranslator(lambda _text: "muy muy muy muy")
        result, stats = translate_srt(one("Hello"), "en", "es", translator)

        self.assertEqual(body(result), ["Hello"])
        self.assertEqual(stats.kept_source, 1)

    def test_only_the_failing_cue_keeps_its_source_text(self):
        def mapper(text):
            return "" if text == "bad" else text.upper()

        translator = FakeTranslator(mapper)
        text = one("good one") + "\n" + one("bad", number="2")
        result, stats = translate_srt(text, "en", "es", translator)

        self.assertEqual(body(result, cue=0), ["GOOD ONE"])
        self.assertEqual(body(result, cue=1), ["bad"])
        self.assertEqual(stats.cues, 2)
        self.assertEqual(stats.kept_source, 1)
        self.assertEqual(stats.translated, 1)

    def test_a_kept_cue_still_keeps_its_original_tags_and_lines(self):
        translator = FakeTranslator(lambda _text: "")
        result, _stats = translate_srt(
            one("<i>Hello</i>", "and goodbye"), "en", "es", translator
        )

        self.assertEqual(body(result), ["<i>Hello</i>", "and goodbye"])

    # -- the same guards, per sentence (T13b) -------------------------------

    def test_a_degenerate_sentence_is_retried_alone_and_the_cue_is_translated(self):
        seen = []

        def mapper(text):
            seen.append(text)
            return "" if text == "Bad." and seen.count("Bad.") == 1 else text.upper()

        translator = FakeTranslator(mapper)
        result, stats = translate_srt(one("Good. Bad."), "en", "es", translator)

        self.assertEqual(translator.batches, [["Good.", "Bad."], ["Bad."]])
        self.assertEqual(translator.calls[1].no_repeat_ngram_size, 3)
        self.assertEqual(body(result), ["GOOD. BAD."])
        self.assertEqual((stats.units, stats.kept_source), (2, 0))

    def test_a_sentence_that_stays_bad_keeps_its_whole_cue_as_source(self):
        def mapper(text):
            return "" if text == "Bad." else text.upper()

        translator = FakeTranslator(mapper)
        text = one("Good. Bad.") + "\n" + one("Fine.", number="2")
        result, stats = translate_srt(text, "en", "es", translator)

        self.assertEqual(translator.batches, [["Good.", "Bad.", "Fine."], ["Bad."]])
        self.assertEqual(body(result, cue=0), ["Good. Bad."])
        self.assertEqual(body(result, cue=1), ["FINE."])
        self.assertEqual((stats.cues, stats.units), (2, 3))
        self.assertEqual((stats.kept_source, stats.translated), (2, 1))

    def test_the_ratio_guard_uses_the_sentence_not_the_whole_cue(self):
        # `Hi!` is 3 characters: 13 is over 4x the sentence (the item the engine
        # was given) and only a third of the 31-character cue.
        def mapper(text):
            return "x" * 13 if text == "Hi!" else text.upper()

        translator = FakeTranslator(mapper)
        result, stats = translate_srt(
            one("Hi! This is the second sentence."), "en", "es", translator
        )

        self.assertEqual(translator.batches, [["Hi!", "This is the second sentence."], ["Hi!"]])
        self.assertEqual(body(result), ["Hi! This is the second sentence."])
        self.assertEqual((stats.units, stats.kept_source), (2, 2))


class BatchingTest(unittest.TestCase):
    def setUp(self):
        logging.getLogger("cinema_worker.translation").setLevel(logging.ERROR)
        self.addCleanup(
            logging.getLogger("cinema_worker.translation").setLevel, logging.NOTSET
        )

    def document(self, count):
        blocks = [
            one(f"cue {index}", number=str(index), start=f"00:00:0{index},000",
                end=f"00:00:0{index},500")
            for index in range(1, count + 1)
        ]
        return "\n".join(blocks)

    def test_cues_are_sent_in_batches_of_the_requested_size(self):
        translator = FakeTranslator()
        translate_srt(self.document(5), "en", "es", translator, batch_size=2)

        self.assertEqual([len(batch) for batch in translator.batches], [2, 2, 1])

    def test_each_batch_carries_the_three_preceding_cues_as_context(self):
        translator = FakeTranslator()
        translate_srt(self.document(4), "en", "es", translator, batch_size=1)

        self.assertEqual(translator.calls[0].context, [])
        self.assertEqual(translator.calls[1].context, ["cue 1"])
        self.assertEqual(translator.calls[3].context, ["cue 1", "cue 2", "cue 3"])

    def test_a_batch_failure_is_retried_cue_by_cue(self):
        def error(texts):
            return TranslationFailed("batch too large") if len(texts) > 1 else None

        translator = FakeTranslator(error=error)
        result, stats = translate_srt(self.document(3), "en", "es", translator)

        self.assertEqual(len(translator.calls), 4)  # one batch + three single cues
        self.assertEqual(stats.kept_source, 0)
        self.assertEqual(body(result, cue=2), ["CUE 3"])

    def test_a_cue_that_fails_alone_keeps_its_source_text(self):
        def error(texts):
            return TranslationFailed("nope") if "cue 2" in texts else None

        translator = FakeTranslator(error=error)
        result, stats = translate_srt(self.document(3), "en", "es", translator)

        self.assertEqual(body(result, cue=1), ["cue 2"])
        self.assertEqual(stats.kept_source, 1)
        self.assertEqual(stats.translated, 2)

    def test_sentence_units_keep_cue_order_across_batches(self):
        translator = FakeTranslator()
        text = "\n".join(
            [
                one("One? Two.", number="1"),
                one("Three!", number="2"),
                one("Four. Five.", number="3"),
            ]
        )
        result, stats = translate_srt(text, "en", "es", translator, batch_size=1)

        self.assertEqual(
            translator.batches, [["One?", "Two."], ["Three!"], ["Four.", "Five."]]
        )
        self.assertEqual(
            [unit for batch in translator.batches for unit in batch],
            ["One?", "Two.", "Three!", "Four.", "Five."],
        )
        self.assertEqual(stats.units, 5)
        self.assertEqual(
            [body(result, cue=index) for index in range(3)],
            [["ONE? TWO."], ["THREE!"], ["FOUR. FIVE."]],
        )

    def test_a_cue_is_never_split_across_two_calls(self):
        translator = FakeTranslator()
        text = "\n".join(one("A? B.", number=str(index)) for index in range(1, 6))

        translate_srt(text, "en", "es", translator, batch_size=2)

        self.assertEqual([len(batch) for batch in translator.batches], [4, 4, 2])


class DeadlineTest(unittest.TestCase):
    def test_a_passed_deadline_raises_before_another_batch(self):
        now = 0.0

        def clock():
            return now

        translator = FakeTranslator()
        answer = translator.translate

        def translate(texts, src, tgt, **kwargs):
            nonlocal now
            now += 10.0
            return answer(texts, src, tgt, **kwargs)

        translator.translate = translate  # type: ignore[method-assign]

        with self.assertRaises(TranslationTimeout):
            translate_srt(
                one("one") + "\n" + one("two", number="2"),
                "en",
                "es",
                translator,
                batch_size=1,
                deadline=5.0,
                clock=clock,
            )

    def test_a_deadline_that_is_not_reached_finishes_normally(self):
        translator = FakeTranslator()
        result, _stats = translate_srt(
            one("Hello"), "en", "es", translator, deadline=10.0, clock=lambda: 0.0
        )
        self.assertEqual(body(result), ["HELLO"])


class FailureTest(unittest.TestCase):
    def setUp(self):
        logging.getLogger("cinema_worker.translation").setLevel(logging.ERROR)
        self.addCleanup(
            logging.getLogger("cinema_worker.translation").setLevel, logging.NOTSET
        )

    def test_the_same_language_is_not_a_translation(self):
        with self.assertRaises(UnsupportedPair):
            translate_srt(one("Hello"), "es", "es", FakeTranslator())

    def test_a_translator_returning_the_wrong_number_of_texts_keeps_the_source(self):
        translator = FakeTranslator()
        translator.translate = (  # type: ignore[method-assign]
            lambda texts, src, tgt, **kwargs: []
        )

        result, stats = translate_srt(one("Hello", "there"), "en", "es", translator)

        self.assertEqual(body(result), ["Hello", "there"])
        self.assertEqual(stats.kept_source, 1)

    def test_a_translator_that_is_unavailable_propagates(self):
        from cinema_worker.translation.base import TranslationUnavailable

        translator = FakeTranslator(error=TranslationUnavailable("no model"))
        with self.assertRaises(TranslationUnavailable):
            translate_srt(one("Hello"), "en", "es", translator)

    def test_a_translator_timeout_propagates(self):
        translator = FakeTranslator(error=TranslationTimeout("too slow"))
        with self.assertRaises(TranslationTimeout):
            translate_srt(one("Hello"), "en", "es", translator)

    def test_a_subtitle_without_cues_is_returned_unchanged(self):
        translator = FakeTranslator()
        result, stats = translate_srt("", "en", "es", translator)

        self.assertEqual(result, "")
        self.assertEqual(stats.cues, 0)
        self.assertEqual(translator.calls, [])


class StatsTest(unittest.TestCase):
    def test_stats_report_the_engine_and_the_rate(self):
        translator = FakeTranslator(engine="local", model="opus-mt-en-es")
        _result, stats = translate_srt(SRT, "en", "es", translator)

        self.assertEqual(stats.engine, "local")
        self.assertEqual(stats.model, "opus-mt-en-es")
        self.assertEqual(stats.cues, 3)
        self.assertEqual(stats.units, 4)
        self.assertGreaterEqual(stats.cues_per_second, 0.0)
        payload = stats.to_payload()
        self.assertEqual(
            sorted(payload),
            sorted(
                [
                    "cues",
                    "units",
                    "translated",
                    "kept_source",
                    "seconds",
                    "engine",
                    "model",
                    "cues_per_second",
                ]
            ),
        )
        self.assertEqual(payload["units"], 4)


if __name__ == "__main__":
    unittest.main()
