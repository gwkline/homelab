import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib


class Pilot(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        directory = Path(temp.name)
        self.source = directory / "private-source"
        self.command("created", "create", self.source)
        self.a, self.b = directory / "one", directory / "two"
        for album in (self.a, self.b):
            album.mkdir()
            for account in ("A", "B"):
                shutil.copyfile(self.source / account / "shared.png", album / (account + ".png"))

    def command(self, status, *args):
        run = subprocess.run([sys.executable, "-B", "pilot.py", *args], capture_output=True,
                             text=True, check=False)
        self.assertEqual(run.stderr, "")
        self.assertEqual(run.returncode, int(status not in ("created", "album_matched")))
        self.assertEqual(json.loads(run.stdout), {"status": status})

    def test_distinct_pngs_and_no_overwrite(self):
        images = {path.read_bytes() for path in self.source.glob("*/*.png")}
        self.assertEqual(len(images), 4)
        for image in images:
            self.assertEqual(image[:8], bytes.fromhex("89504e470d0a1a0a"))
            self.assertEqual(struct.unpack(">II", image[16:24]), (480, 320))
            length = int.from_bytes(image[33:37], "big")
            self.assertEqual(len(zlib.decompress(image[41:41+length])), 320 * (480 * 3 + 1))
        self.command("review", "create", self.source)
        self.command("review", "create", self.a / "test.photoslibrary")
        self.command("album_matched", "check-album", self.a, self.b)

    def test_private_and_duplicate_files(self):
        unexpected = self.b / "renamed.png"
        shutil.copyfile(self.source / "A/private.png", unexpected)
        self.command("private_fixture_found", "check-album", self.a, self.b)
        unexpected.unlink()
        shutil.copyfile(self.a / "A.png", self.b / "B.png")
        self.command("review", "check-album", self.a, self.b)

    def test_missing_shared_and_linked_files(self):
        self.command("review", "check-album", self.a, self.a)
        self.command("review", "check-album", self.a, self.a.parent)
        second = self.b / "B.png"
        second.unlink()
        self.command("review", "check-album", self.a, self.b)
        os.link(self.a / "B.png", second)
        self.command("review", "check-album", self.a, self.b)
        second.unlink()
        second.symlink_to(self.a / "B.png")
        self.command("review", "check-album", self.a, self.b)
