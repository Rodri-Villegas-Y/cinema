"""Worker state: atomic file writes, the quota/login file and the download cache."""

import json
import os
import stat
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker.state import (
    STATE_FILENAME,
    OpensubtitlesState,
    StateStore,
    atomic_write_bytes,
    atomic_write_text,
    read_json,
)


class AtomicWriteTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def mode_of(self, path: Path) -> int:
        if os.name == "nt":
            self.skipTest("POSIX file modes are not enforced on Windows")
        return stat.S_IMODE(path.stat().st_mode)

    def leftovers(self) -> list[str]:
        return sorted(p.name for p in self.root.iterdir() if p.suffix == ".tmp")

    def test_writes_text_with_the_requested_mode(self):
        target = self.root / "a.srt"
        atomic_write_text(target, "hola\n", mode=0o644)
        self.assertEqual(target.read_text(encoding="utf-8"), "hola\n")
        self.assertEqual(self.mode_of(target), 0o644)
        self.assertEqual(self.leftovers(), [])

    def test_replaces_an_existing_file(self):
        target = self.root / "a.srt"
        atomic_write_text(target, "one\n")
        atomic_write_text(target, "two\n")
        self.assertEqual(target.read_text(encoding="utf-8"), "two\n")
        self.assertEqual(self.leftovers(), [])

    def test_writes_bytes_owner_only(self):
        target = self.root / "state.json"
        atomic_write_bytes(target, b"{}", mode=0o600)
        self.assertEqual(self.mode_of(target), 0o600)

    def test_creates_missing_parent_directories(self):
        target = self.root / "nested" / "dir" / "a.srt"
        atomic_write_text(target, "hola\n")
        self.assertTrue(target.exists())

    def test_a_failed_write_leaves_no_temp_file(self):
        target = self.root / "a.srt"
        with self.assertRaises(TypeError):
            atomic_write_text(target, "hola", mode="not-a-mode")  # type: ignore[arg-type]
        self.assertEqual(self.leftovers(), [])
        self.assertFalse(target.exists())


class JsonTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def test_a_missing_file_reads_as_empty(self):
        self.assertEqual(read_json(self.root / "nope.json"), {})

    def test_a_broken_file_reads_as_empty(self):
        path = self.root / "broken.json"
        path.write_text("{not json", encoding="utf-8")
        self.assertEqual(read_json(path), {})

    def test_a_valid_file_is_parsed(self):
        path = self.root / "ok.json"
        path.write_text(json.dumps({"remaining": 3}), encoding="utf-8")
        self.assertEqual(read_json(path), {"remaining": 3})


class StateStoreTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.store = StateStore(self.root / "state")

    def test_the_file_name_is_fixed(self):
        self.assertEqual(self.store.path.name, STATE_FILENAME)

    def test_missing_state_is_empty(self):
        state = self.store.load()
        self.assertIsNone(state.token)
        self.assertIsNone(state.remaining)
        self.assertIsNone(state.reset_at)
        self.assertIsNone(state.login_blocked_until)
        self.assertFalse(self.store.path.exists())

    def test_round_trips_login_and_quota(self):
        saved = OpensubtitlesState(
            token="session-token",
            token_expires_at=1_700_000_000.0,
            base_url="https://api.opensubtitles.com/api/v1",
            remaining=7,
            reset_at=1_700_090_000.0,
        )
        self.store.save(saved)
        loaded = self.store.load()
        self.assertEqual(loaded, saved)
        payload = json.loads(self.store.path.read_text(encoding="utf-8"))
        self.assertEqual(payload["remaining"], 7)

    def test_the_state_file_is_owner_only(self):
        self.store.save(OpensubtitlesState(token="sensitive"))
        if os.name == "nt":
            self.skipTest("POSIX file modes are not enforced on Windows")
        self.assertEqual(stat.S_IMODE(self.store.path.stat().st_mode), 0o600)

    def test_broken_json_is_empty(self):
        self.store.state_dir.mkdir(parents=True)
        self.store.path.write_text("{oops", encoding="utf-8")
        self.assertIsNone(self.store.load().token)

    def test_cache_dir_is_inside_the_state_dir(self):
        self.assertEqual(
            self.store.cache_dir, self.store.state_dir / "cache" / "opensubtitles"
        )
        self.assertFalse(self.store.cache_dir.exists())

    def test_cache_path_is_stable(self):
        self.assertEqual(self.store.cache_path(555).name, "555.srt")
        self.assertEqual(self.store.cache_path(555), self.store.cache_dir / "555.srt")

    def test_a_missing_cache_entry_is_none(self):
        self.assertIsNone(self.store.cached(555))

    def test_storing_a_cache_entry_returns_a_readable_file(self):
        path = self.store.store_cache(555, b"1\n00:00:01,000 --> 00:00:02,000\nhola\n")
        self.assertEqual(path.read_bytes(), b"1\n00:00:01,000 --> 00:00:02,000\nhola\n")
        self.assertEqual(self.store.cached(555), path)
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o644)

    def test_an_empty_cache_file_counts_as_missing(self):
        self.store.cache_dir.mkdir(parents=True)
        (self.store.cache_dir / "555.srt").write_bytes(b"")
        self.assertIsNone(self.store.cached(555))


class QuotaTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.store = StateStore(Path(temporary.name) / "state")

    def test_status_round_trips(self):
        state = OpensubtitlesState(remaining=20, reset_at=1_700_000_000.0)
        self.store.save(state)
        self.assertEqual(self.store.load().remaining, 20)

    def test_state_from_unknown_fields_is_ignored(self):
        self.store.state_dir.mkdir(parents=True)
        self.store.path.write_text(
            json.dumps({"remaining": 2, "something_new": True}), encoding="utf-8"
        )
        self.assertEqual(self.store.load().remaining, 2)

    def test_from_dict_ignores_wrong_types(self):
        state = OpensubtitlesState.from_dict({"remaining": "lots", "reset_at": "x"})
        self.assertIsNone(state.remaining)
        self.assertIsNone(state.reset_at)


if __name__ == "__main__":
    unittest.main()
