"""OpenSubtitles hash: size + first/last 64 KiB as little-endian uint64 (L24)."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cinema_worker.moviehash import MOVIEHASH_MIN_BYTES, movie_hash

#: 128 KiB, the smallest file that has a hash.
CHUNK = 64 * 1024


class MovieHashTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def write(self, name: str, data: bytes) -> Path:
        path = self.root / name
        path.write_bytes(data)
        return path

    def test_a_128_kib_zero_file_hashes_to_its_size(self):
        path = self.write("zero.mkv", b"\0" * (2 * CHUNK))
        # 131072 == 0x20000, padded to 16 hex digits.
        self.assertEqual(movie_hash(path), "0000000000020000")

    def test_the_first_eight_bytes_are_summed(self):
        data = bytearray(2 * CHUNK)
        data[0:8] = bytes([1, 0, 0, 0, 0, 0, 0, 0])
        self.assertEqual(movie_hash(self.write("first.mkv", bytes(data))), "0000000000020001")

    def test_the_last_eight_bytes_are_summed(self):
        data = bytearray(2 * CHUNK)
        data[-8:] = bytes([2, 0, 0, 0, 0, 0, 0, 0])
        self.assertEqual(movie_hash(self.write("last.mkv", bytes(data))), "0000000000020002")

    def test_size_first_and_last_are_added_together(self):
        data = bytearray(3 * CHUNK)
        data[0:8] = bytes([1, 0, 0, 0, 0, 0, 0, 0])
        data[-8:] = bytes([2, 0, 0, 0, 0, 0, 0, 0])
        # 3 * 65536 = 196608 == 0x30000, plus 1 plus 2.
        self.assertEqual(movie_hash(self.write("both.mkv", bytes(data))), "0000000000030003")

    def test_the_hash_is_little_endian(self):
        data = bytearray(2 * CHUNK)
        data[1] = 1  # the second byte is the second-least-significant one
        self.assertEqual(movie_hash(self.write("le.mkv", bytes(data))), "0000000000020100")

    def test_a_file_below_128_kib_has_no_hash(self):
        path = self.write("short.mkv", b"\0" * (MOVIEHASH_MIN_BYTES - 1))
        self.assertIsNone(movie_hash(path))

    def test_a_missing_file_has_no_hash(self):
        self.assertIsNone(movie_hash(self.root / "nope.mkv"))

    def test_hash_has_no_prefix_and_sixteen_digits(self):
        path = self.write("zero.mkv", b"\0" * (2 * CHUNK))
        digest = movie_hash(path) or ""
        self.assertEqual(len(digest), 16)
        self.assertFalse(digest.startswith("0x"))


if __name__ == "__main__":
    unittest.main()
