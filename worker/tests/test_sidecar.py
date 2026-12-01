"""Sidecar subtitle discovery: files that already sit next to the video."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker.sidecar import SidecarStage, find_sidecar_tracks

BASE = "Blade Runner (1982)"
SRT = "1\n00:00:01,000 --> 00:00:02,000\nhello\n"


class SidecarTestCase(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.folder = self.root / "media" / "movies" / BASE
        self.folder.mkdir(parents=True)
        self.video = self.folder / f"{BASE}.mkv"
        self.video.write_bytes(b"\0" * 16)

    def touch(self, name: str) -> Path:
        path = self.folder / name
        path.write_text(SRT, encoding="utf-8")
        return path

    def find(self, languages=("es",)):
        return find_sidecar_tracks(
            self.video, library_dir=self.root, languages=languages
        )


class FindSidecarTracksTest(SidecarTestCase):
    def test_language_suffix_is_used(self):
        path = self.touch(f"{BASE}.es.srt")
        tracks = self.find(["es"])
        self.assertEqual(len(tracks), 1)
        track = tracks[0]
        self.assertEqual(track.language, "es")
        self.assertEqual(track.path, str(path))
        self.assertEqual(track.source, "sidecar")
        self.assertFalse(track.auto_generated)

    def test_vtt_extension_is_accepted(self):
        self.touch(f"{BASE}.en.vtt")
        self.assertEqual([t.language for t in self.find(["en"])], ["en"])

    def test_bare_subtitle_is_und(self):
        self.touch(f"{BASE}.srt")
        self.assertEqual([t.language for t in self.find(["es"])], ["und"])

    def test_forced_subtitle_is_skipped(self):
        self.touch(f"{BASE}.es.forced.srt")
        self.assertEqual(self.find(["es"]), [])

    def test_bare_forced_is_skipped(self):
        self.touch(f"{BASE}.forced.srt")
        self.assertEqual(self.find(["es"]), [])

    def test_forced_does_not_hide_a_plain_sidecar(self):
        self.touch(f"{BASE}.es.forced.srt")
        plain = self.touch(f"{BASE}.es.srt")
        tracks = self.find(["es"])
        self.assertEqual([t.path for t in tracks], [str(plain)])

    def test_unrequested_language_is_dropped(self):
        self.touch(f"{BASE}.fr.srt")
        self.assertEqual(self.find(["es"]), [])

    def test_requested_languages_keep_their_priority(self):
        self.touch(f"{BASE}.en.srt")
        self.touch(f"{BASE}.es.srt")
        self.touch(f"{BASE}.srt")
        self.assertEqual(
            [t.language for t in self.find(["es", "en"])], ["es", "en", "und"]
        )

    def test_language_code_is_case_insensitive(self):
        self.touch(f"{BASE}.ES.srt")
        self.assertEqual([t.language for t in self.find(["es"])], ["es"])

    def test_one_track_per_language_srt_preferred(self):
        srt = self.touch(f"{BASE}.es.srt")
        self.touch(f"{BASE}.es.vtt")
        tracks = self.find(["es"])
        self.assertEqual([t.path for t in tracks], [str(srt)])

    def test_three_letter_code_is_accepted(self):
        self.touch(f"{BASE}.spa.srt")
        self.assertEqual([t.language for t in self.find(["spa"])], ["spa"])

    def test_long_name_is_not_a_language(self):
        self.touch(f"{BASE}.spanish.srt")
        self.assertEqual(self.find(["es"]), [])

    def test_unrelated_files_are_ignored(self):
        self.touch(f"{BASE}.nfo")
        self.touch(f"{BASE}.es.txt")
        self.touch(f"Other Movie.es.srt")
        self.assertEqual(self.find(["es"]), [])

    def test_paths_outside_the_library_are_rejected(self):
        with TemporaryDirectory() as other:
            outside = Path(other) / BASE
            outside.mkdir()
            video = outside / f"{BASE}.mkv"
            video.write_bytes(b"\0")
            (outside / f"{BASE}.es.srt").write_text(SRT, encoding="utf-8")
            self.assertEqual(
                find_sidecar_tracks(video, library_dir=self.root, languages=["es"]),
                [],
            )

    def test_missing_video_returns_nothing(self):
        self.touch(f"{BASE}.es.srt")
        missing = self.folder / "Not Downloaded.mkv"
        self.assertEqual(
            find_sidecar_tracks(missing, library_dir=self.root, languages=["es"]),
            [],
        )


class SidecarStageTest(SidecarTestCase):
    def test_run_reads_file_path_from_the_job(self):
        path = self.touch(f"{BASE}.es.srt")
        stage = SidecarStage(library_dir=self.root, languages=("es",))
        self.assertEqual(stage.name, "sidecar")
        self.assertEqual(stage.state, "searching")
        tracks = stage.run({"filePath": str(self.video)}, ["es"])
        self.assertEqual([t.path for t in tracks], [str(path)])

    def test_job_without_file_path_yields_nothing(self):
        stage = SidecarStage(library_dir=self.root, languages=("es",))
        self.assertEqual(stage.run({"filePath": None}, ["es"]), [])
        self.assertEqual(stage.run({}, ["es"]), [])


class _Reporter:
    def __init__(self):
        self.calls = []

    def __call__(self, item_id, state, detail=None):
        self.calls.append((item_id, state, detail))


class SidecarProgressTest(SidecarTestCase):
    """T17b: the stage says what it found, through the backend reporter."""

    def stage(self, **kwargs) -> SidecarStage:
        return SidecarStage(self.root, ("es",), **kwargs)

    def job(self, languages=("es",)) -> dict:
        return {
            "itemId": 5,
            "filePath": str(self.video),
            "languages": list(languages),
        }

    def test_a_found_sidecar_is_reported_with_its_language(self):
        self.touch(f"{BASE}.es.srt")
        reporter = _Reporter()

        self.stage(reporter=reporter).run(self.job(), ["es"])

        self.assertEqual(reporter.calls, [(5, "searching", "found es")])

    def test_every_found_language_is_reported_together(self):
        self.touch(f"{BASE}.es.srt")
        self.touch(f"{BASE}.en.srt")
        reporter = _Reporter()

        self.stage(reporter=reporter).run(self.job(("es", "en")), ["es", "en"])

        self.assertEqual(reporter.calls, [(5, "searching", "found es, en")])

    def test_a_video_without_sidecar_is_reported(self):
        reporter = _Reporter()

        self.stage(reporter=reporter).run(self.job(), ["es"])

        self.assertEqual(reporter.calls, [(5, "searching", "no sidecar subtitles")])

    def test_a_failing_reporter_does_not_lose_the_track(self):
        path = self.touch(f"{BASE}.es.srt")

        def reporter(*_args, **_kwargs):
            raise RuntimeError("backend down")

        tracks = self.stage(reporter=reporter).run(self.job(), ["es"])

        self.assertEqual([track.path for track in tracks], [str(path)])


if __name__ == "__main__":
    unittest.main()
