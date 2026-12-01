"""The VAD/cue overlap metric and the accept rule (T12, L36).

Table tests over synthetic timelines: the metric has to be predictable enough
that a real threshold can be calibrated on the five library films, so every
case below states the numbers it expects instead of "some score".
"""

import unittest

from cinema_worker import scoring
from cinema_worker.scoring import (
    ShiftDeviation,
    accept,
    analyse,
    parse_srt_cues,
    shift_deviation,
)
from tests.sync_fakes import (
    cues_from_timeline,
    shifted,
    srt_from_cues,
    timeline_from_bursts,
)

FRAME_MS = 30


def timeline(bursts, seconds=60):
    """A speech timeline of `seconds` with speech inside every burst."""
    frames = int(round(seconds * 1000 / FRAME_MS))
    return timeline_from_bursts(bursts, frames, frame_ms=FRAME_MS)


class ParseSrtCuesTest(unittest.TestCase):
    def test_a_plain_srt_is_parsed(self):
        text = (
            "1\n00:00:01,000 --> 00:00:03,500\nHola\n\n"
            "2\n00:01:02,250 --> 00:01:05,000\nAdiós\n"
        )
        self.assertEqual(parse_srt_cues(text), [(1.0, 3.5), (62.25, 65.0)])

    def test_a_bom_and_crlf_are_tolerated(self):
        text = "\ufeff1\r\n00:00:01,000 --> 00:00:02,000\r\nHola\r\n"
        self.assertEqual(parse_srt_cues(text), [(1.0, 2.0)])

    def test_dot_milliseconds_and_missing_ids_are_tolerated(self):
        text = "00:00:01.500 --> 00:00:02.750\nA\n\n00:00:04.000 --> 00:00:05.000\nB\n"
        self.assertEqual(parse_srt_cues(text), [(1.5, 2.75), (4.0, 5.0)])

    def test_webvtt_style_short_timestamps_are_tolerated(self):
        text = "WEBVTT\n\n00:01.000 --> 00:02.000\nA\n"
        self.assertEqual(parse_srt_cues(text), [(1.0, 2.0)])

    def test_position_coordinates_after_the_end_time_are_ignored(self):
        text = "1\n00:00:01,000 --> 00:00:02,000 X1:040 X2:600 Y1:460 Y2:520\nA\n"
        self.assertEqual(parse_srt_cues(text), [(1.0, 2.0)])

    def test_a_cue_line_with_the_index_glued_to_the_time_is_tolerated(self):
        text = "1 00:00:01,000 --> 00:00:02,000\nA\n"
        self.assertEqual(parse_srt_cues(text), [(1.0, 2.0)])

    def test_junk_lines_and_backwards_cues_are_skipped(self):
        text = "not a cue\n00:00:05,000 --> 00:00:04,000\nbackwards\n"
        self.assertEqual(parse_srt_cues(text), [])

    def test_empty_text_has_no_cues(self):
        for text in ("", "\n\n", "WEBVTT\n"):
            with self.subTest(text=text):
                self.assertEqual(parse_srt_cues(text), [])

    def test_html_is_not_a_subtitle(self):
        self.assertEqual(parse_srt_cues("<!DOCTYPE html><html></html>"), [])

    def test_cues_keep_their_file_order(self):
        text = (
            "00:00:05,000 --> 00:00:06,000\nB\n\n"
            "00:00:01,000 --> 00:00:02,000\nA\n"
        )
        self.assertEqual(parse_srt_cues(text), [(5.0, 6.0), (1.0, 2.0)])

    def test_a_file_written_by_srt_from_cues_round_trips(self):
        cues = [(1.0, 2.5), (10.25, 11.75)]
        self.assertEqual(parse_srt_cues(srt_from_cues(cues)), cues)


class AnalyseTimelineTest(unittest.TestCase):
    def setUp(self):
        self.speech = timeline([(5, 10), (20, 25), (40, 50)], seconds=60)
        self.cues = cues_from_timeline(self.speech)

    def test_perfect_alignment_scores_one_and_lag_zero(self):
        metrics = analyse(self.cues, self.speech, frame_ms=FRAME_MS)

        self.assertAlmostEqual(metrics["overlap"], 1.0, places=6)
        self.assertAlmostEqual(metrics["coverage"], 1.0, places=6)
        self.assertAlmostEqual(metrics["f1"], 1.0, places=6)
        self.assertEqual(metrics["best_lag_s"], 0.0)
        self.assertGreaterEqual(metrics["peak_ratio"], 1.0)
        self.assertEqual(metrics["cue_count"], 3)
        self.assertAlmostEqual(metrics["speech_ratio"], 20 / 60, delta=0.002)

    def test_cues_five_seconds_late_report_a_lag_of_minus_five(self):
        metrics = analyse(shifted(self.cues, 5.0), self.speech, frame_ms=FRAME_MS)

        self.assertAlmostEqual(metrics["best_lag_s"], -5.0, delta=FRAME_MS / 1000)
        self.assertFalse(accept(metrics, min_score=0.5))

    def test_cues_three_point_two_seconds_early_report_a_positive_lag(self):
        metrics = analyse(shifted(self.cues, -3.2), self.speech, frame_ms=FRAME_MS)

        self.assertAlmostEqual(metrics["best_lag_s"], 3.2, delta=FRAME_MS / 1000)
        self.assertFalse(accept(metrics, min_score=0.5))

    def test_cues_with_no_overlap_score_zero(self):
        metrics = analyse([(28.0, 32.0), (52.0, 56.0)], self.speech, frame_ms=FRAME_MS)

        self.assertEqual(metrics["overlap"], 0.0)
        self.assertEqual(metrics["coverage"], 0.0)
        self.assertEqual(metrics["f1"], 0.0)
        self.assertFalse(accept(metrics, min_score=0.5))

    def test_empty_cues_score_zero_and_keep_the_speech_numbers(self):
        metrics = analyse([], self.speech, frame_ms=FRAME_MS)

        self.assertEqual(metrics["cue_count"], 0)
        self.assertEqual(metrics["overlap"], 0.0)
        self.assertEqual(metrics["coverage"], 0.0)
        self.assertEqual(metrics["f1"], 0.0)
        self.assertEqual(metrics["best_lag_s"], 0.0)
        self.assertEqual(metrics["peak_ratio"], 0.0)
        self.assertAlmostEqual(metrics["speech_ratio"], 20 / 60, delta=0.002)
        self.assertFalse(accept(metrics, min_score=0.5))

    def test_empty_speech_scores_zero_instead_of_dividing_by_zero(self):
        silent = bytearray(len(self.speech))
        metrics = analyse(self.cues, silent, frame_ms=FRAME_MS)

        self.assertEqual(metrics["coverage"], 0.0)
        self.assertEqual(metrics["f1"], 0.0)
        self.assertEqual(metrics["speech_ratio"], 0.0)
        self.assertEqual(metrics["peak_ratio"], 0.0)

    def test_sparse_cues_are_covered_by_the_coverage_half_of_f1(self):
        # One cue covers one of the three bursts: 5 s of cue over 20 s of
        # speech, all of it over speech.
        metrics = analyse([(5.0, 10.0)], self.speech, frame_ms=FRAME_MS)

        self.assertAlmostEqual(metrics["overlap"], 1.0, places=6)
        self.assertAlmostEqual(metrics["coverage"], 5 / 20, delta=0.002)
        self.assertAlmostEqual(metrics["f1"], 2 * 1.0 * 0.25 / 1.25, delta=0.01)

    def test_long_gaps_do_not_dilute_the_lag_estimate(self):
        speech = timeline([(2, 4), (300, 302)], seconds=400)
        cues = [(2.5, 4.0), (300.5, 302.0)]

        metrics = analyse(cues, speech, frame_ms=FRAME_MS)

        self.assertEqual(metrics["best_lag_s"], 0.0)
        self.assertGreater(metrics["f1"], 0.5)

    def test_a_cue_may_run_past_the_end_of_the_video(self):
        speech = timeline([(55, 59)], seconds=60)
        metrics = analyse([(55.0, 500.0)], speech, frame_ms=FRAME_MS)

        # The cue is clipped at the end of the video: 5 s of cue, 4 s of it
        # over speech, and all of the speech is covered.
        self.assertAlmostEqual(metrics["overlap"], 4 / 5, delta=0.005)
        self.assertAlmostEqual(metrics["coverage"], 1.0, places=6)

    def test_the_search_window_bounds_the_lag(self):
        speech = timeline([(10, 12)], seconds=200)
        metrics = analyse([(190.0, 192.0)], speech, frame_ms=FRAME_MS, max_lag_s=20)

        self.assertLessEqual(abs(metrics["best_lag_s"]), 20.0)

    def test_a_lag_beyond_the_window_is_not_reported(self):
        speech = timeline([(5, 7)], seconds=200)
        metrics = analyse([(105.0, 107.0)], speech, frame_ms=FRAME_MS, max_lag_s=10)

        self.assertEqual(metrics["f1"], 0.0)
        self.assertLessEqual(abs(metrics["best_lag_s"]), 10.0)

    def test_the_metric_is_symmetric_in_scale(self):
        speech = timeline([(10, 20), (30, 40)], seconds=60)
        cues = shifted(cues_from_timeline(speech), 1.5)

        metrics = analyse(cues, speech, frame_ms=FRAME_MS)

        self.assertGreater(metrics["peak_ratio"], 1.0)
        self.assertLess(metrics["f1"], 1.0)

    def test_a_ten_hour_film_is_analysed_in_reasonable_time(self):
        import time

        frames = int(round(3_600 * 5 * 1000 / FRAME_MS))
        speech = bytearray(frames)
        speech[1000 : frames - 1000] = b"\1" * (frames - 2000)

        started = time.monotonic()
        metrics = analyse([(1.0, 1_800.0)], speech, frame_ms=FRAME_MS)
        elapsed = time.monotonic() - started

        self.assertIn("f1", metrics)
        self.assertLess(elapsed, 30.0)


class ShiftDeviationTest(unittest.TestCase):
    """L38: did a sync tool move cues independently instead of shifting them?"""

    def cues(self, count=775, start=120.0, step=4.0):
        return [(start + index * step, start + index * step + 2.0) for index in range(count)]

    def test_a_constant_shift_moves_no_cue_independently(self):
        source = srt_from_cues(self.cues(20))
        target = srt_from_cues(shifted(self.cues(20), 4.5))

        deviation = shift_deviation(source, target)

        self.assertIsInstance(deviation, ShiftDeviation)
        self.assertEqual(deviation.total, 20)
        self.assertEqual(deviation.moved, 0)
        self.assertFalse(deviation.mismatch)
        self.assertAlmostEqual(deviation.median_shift, 4.5, places=3)
        self.assertEqual(deviation.fraction, 0.0)

    def test_a_block_of_cues_displaced_by_a_minute_counts_as_moved(self):
        cues = self.cues(775)
        broken = list(cues)
        for index in range(14):  # what alass's own default did (L38)
            start, end = broken[index]
            broken[index] = (start - 61.46, end - 61.46)

        deviation = shift_deviation(srt_from_cues(cues), srt_from_cues(broken))

        self.assertEqual(deviation.total, 775)
        self.assertEqual(deviation.moved, 14)
        self.assertFalse(deviation.mismatch)
        self.assertAlmostEqual(deviation.fraction, 14 / 775, places=6)

    def test_jitter_inside_the_tolerance_is_not_a_move(self):
        cues = self.cues(10)
        noisy = [
            (start + (0.4 if index % 2 else -0.4), end + (0.4 if index % 2 else -0.4))
            for index, (start, end) in enumerate(cues)
        ]

        deviation = shift_deviation(srt_from_cues(cues), srt_from_cues(noisy))

        self.assertEqual(deviation.moved, 0)
        self.assertAlmostEqual(deviation.median_shift, 0.0, places=3)

    def test_the_tolerance_is_where_the_line_says(self):
        cues = self.cues(10)
        one_second = list(cues)
        one_second[3] = (cues[3][0] + 1.0, cues[3][1] + 1.0)

        self.assertEqual(
            shift_deviation(srt_from_cues(cues), srt_from_cues(one_second)).moved, 0
        )
        self.assertEqual(
            shift_deviation(
                srt_from_cues(cues), srt_from_cues(one_second), tolerance_s=0.5
            ).moved,
            1,
        )

    def test_a_changed_cue_count_is_a_mismatch(self):
        deviation = shift_deviation(
            srt_from_cues(self.cues(10)), srt_from_cues(self.cues(9))
        )

        self.assertTrue(deviation.mismatch)
        self.assertEqual(deviation.total, 0)
        self.assertEqual(deviation.moved, 0)
        self.assertEqual(deviation.fraction, 0.0)

    def test_empty_input_pair_has_nothing_to_compare(self):
        deviation = shift_deviation("", "")

        self.assertFalse(deviation.mismatch)
        self.assertEqual(deviation.total, 0)
        self.assertEqual(deviation.moved, 0)
        self.assertEqual(deviation.median_shift, 0.0)

    def test_an_empty_output_against_cues_is_a_mismatch(self):
        deviation = shift_deviation(srt_from_cues(self.cues(3)), "")

        self.assertTrue(deviation.mismatch)


class AcceptRuleTest(unittest.TestCase):
    def metrics(self, f1=0.9, lag=0.0):
        return {"f1": f1, "best_lag_s": lag, "overlap": f1, "coverage": f1}

    def test_well_synced_and_similar_enough_is_accepted(self):
        self.assertTrue(accept(self.metrics(f1=0.9, lag=0.0), min_score=0.5))

    def test_a_large_offset_is_rejected_even_with_a_good_score(self):
        self.assertFalse(accept(self.metrics(f1=0.95, lag=2.5), min_score=0.5))
        self.assertFalse(accept(self.metrics(f1=0.95, lag=-2.5), min_score=0.5))

    def test_the_lag_tolerance_is_where_the_line_says(self):
        self.assertTrue(accept(self.metrics(lag=0.5), min_score=0.5, max_abs_lag=0.5))
        self.assertFalse(accept(self.metrics(lag=0.6), min_score=0.5, max_abs_lag=0.5))
        self.assertTrue(accept(self.metrics(lag=0.9), min_score=0.5, max_abs_lag=1.0))

    def test_a_low_score_is_rejected(self):
        self.assertFalse(accept(self.metrics(f1=0.49), min_score=0.5))
        self.assertTrue(accept(self.metrics(f1=0.5), min_score=0.5))

    def test_a_candidate_without_metrics_is_rejected(self):
        for value in (None, {}, {"f1": 0.9}, {"best_lag_s": 0.0}):
            with self.subTest(value=value):
                self.assertFalse(accept(value, min_score=0.5))


class ModuleSurfaceTest(unittest.TestCase):
    def test_the_defaults_match_the_design(self):
        self.assertEqual(scoring.DEFAULT_FRAME_MS, 30)
        self.assertEqual(scoring.DEFAULT_MAX_LAG_S, 60.0)
        self.assertEqual(scoring.DEFAULT_MOVE_TOLERANCE_S, 1.0)
        self.assertEqual(scoring.DEFAULT_MAX_MOVED_FRACTION, 0.005)
        self.assertIs(scoring.accept, accept)


if __name__ == "__main__":
    unittest.main()
