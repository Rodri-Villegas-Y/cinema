"""Candidate ranking: pure, order-stable, tested without any HTTP (L24 rule 2)."""

import unittest

from cinema_worker.ranking import (
    name_similarity,
    rank_candidates,
    result_file_id,
    result_release_name,
)

VIDEO = "Blade Runner (1982).mp4"


def entry(file_id: int, **attributes) -> dict:
    """A search result shaped like the API's `data[]` entries."""
    attrs = {
        "language": "es",
        "download_count": 100,
        "from_trusted": True,
        "hearing_impaired": False,
        "ai_translated": False,
        "machine_translated": False,
        "moviehash_match": False,
        "release": "Blade.Runner.1982.1080p.BluRay.x264-GRP",
        "files": [{"file_id": file_id, "file_name": f"{file_id}.srt"}],
    }
    attrs.update(attributes)
    return {"id": str(file_id), "type": "subtitle", "attributes": attrs}


def order(results, *, video=VIDEO, language="es") -> list[int]:
    return [result_file_id(item) for item in rank_candidates(results, video, language)]


class ResultShapeTest(unittest.TestCase):
    def test_reads_file_id_and_release(self):
        item = entry(555)
        self.assertEqual(result_file_id(item), 555)
        self.assertEqual(result_release_name(item), "Blade.Runner.1982.1080p.BluRay.x264-GRP")

    def test_falls_back_to_the_file_name_for_the_release(self):
        item = entry(555, release="")
        self.assertEqual(result_release_name(item), "555.srt")

    def test_a_result_without_files_has_no_file_id(self):
        self.assertIsNone(result_file_id({"attributes": {"files": []}}))
        self.assertIsNone(result_file_id({}))


class RankTest(unittest.TestCase):
    def test_hash_match_wins_over_everything(self):
        good_but_not_hash = entry(
            111,
            release="Blade.Runner.1982.1080p.BluRay.x264-GRP",
            download_count=999,
            from_trusted=True,
        )
        hash_match = entry(
            222,
            release="Totally.Other.Release",
            download_count=0,
            from_trusted=False,
            hearing_impaired=True,
            moviehash_match=True,
        )
        self.assertEqual(order([good_but_not_hash, hash_match]), [222, 111])

    def test_machine_translated_is_dropped_when_something_else_exists(self):
        human = entry(111, download_count=1)
        machine = entry(222, machine_translated=True, download_count=999)
        ai = entry(333, ai_translated=True, download_count=999)
        self.assertEqual(order([machine, ai, human]), [111])

    def test_translated_is_kept_when_it_is_all_there_is(self):
        machine = entry(222, machine_translated=True, download_count=5)
        ai = entry(333, ai_translated=True, download_count=9)
        self.assertEqual(order([machine, ai]), [333, 222])

    def test_trusted_beats_untrusted(self):
        untrusted = entry(111, from_trusted=False, download_count=999)
        trusted = entry(222, from_trusted=True, download_count=0)
        self.assertEqual(order([untrusted, trusted]), [222, 111])

    def test_hearing_impaired_is_demoted(self):
        normal = entry(111, hearing_impaired=False, download_count=1)
        impaired = entry(222, hearing_impaired=True, download_count=999)
        self.assertEqual(order([impaired, normal]), [111, 222])

    def test_release_name_similarity_beats_the_download_count(self):
        matching = entry(111, release="Blade.Runner.1982.1080p.BluRay.x264-GRP", download_count=1)
        unrelated = entry(222, release="Some.Other.Movie.1999.720p.WEB-DL-GRP", download_count=999)
        self.assertEqual(order([unrelated, matching]), [111, 222])

    def test_download_count_breaks_a_similarity_tie(self):
        popular = entry(111, download_count=500)
        unpopular = entry(222, download_count=5)
        self.assertEqual(order([unpopular, popular]), [111, 222])

    def test_equal_candidates_keep_their_original_order(self):
        first = entry(111)
        second = entry(222)
        third = entry(333)
        self.assertEqual(order([first, second, third]), [111, 222, 333])
        self.assertEqual(order([third, first, second]), [333, 111, 222])

    def test_a_language_mismatch_ranks_last(self):
        wrong = entry(111, language="en", download_count=999, moviehash_match=True)
        right = entry(222, language="es", download_count=0)
        self.assertEqual(order([wrong, right]), [222, 111])

    def test_an_empty_result_list_is_empty(self):
        self.assertEqual(rank_candidates([], VIDEO, "es"), [])

    def test_ranking_does_not_mutate_the_input_order(self):
        items = [entry(222), entry(111)]
        rank_candidates(items, VIDEO, "es")
        self.assertEqual([result_file_id(item) for item in items], [222, 111])


class SimilarityTest(unittest.TestCase):
    def test_shared_tokens_score_positive(self):
        self.assertGreater(
            name_similarity("Blade.Runner.1982.1080p.BluRay.x264-GRP", VIDEO), 0
        )

    def test_an_unrelated_release_scores_zero(self):
        self.assertEqual(name_similarity("Amelie.2001.720p.WEB-DL", VIDEO), 0)

    def test_technical_tokens_weigh_more(self):
        # The video name carries the rip data the subtitle must match.
        video = "Blade Runner (1982) 1080p BluRay x264-GRP.mkv"
        plain = name_similarity("Blade.Runner.1982", video)
        technical = name_similarity("Blade.Runner.1982.1080p.BluRay.x264", video)
        self.assertGreater(technical, plain)

    def test_the_matching_release_scores_higher_than_another_movie(self):
        matching = name_similarity("Blade.Runner.1982.1080p.BluRay.x264-GRP", VIDEO)
        other = name_similarity("Some.Other.Movie.1999.720p.WEB-DL-GRP", VIDEO)
        self.assertGreater(matching, other)


if __name__ == "__main__":
    unittest.main()
