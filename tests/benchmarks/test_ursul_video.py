"""Offline video reader and decoder failure checks; no PyAV install or footage."""
from fractions import Fraction
import io
from pathlib import Path
import runpy
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

M = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/audit-ursul-video.py"))


class Container:
    def __init__(self, pts=(1, 2, 3), declared=3, corrupt=False, fail=False, streams=1):
        self.streams = SimpleNamespace(video=[SimpleNamespace(codec_context=SimpleNamespace(name="h264"),
            frames=declared, time_base=Fraction(1, 30), duration=3)] * streams)
        self.pts, self.corrupt, self.fail = pts, corrupt, fail

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def decode(self, stream):
        for pts in self.pts:
            yield SimpleNamespace(pts=pts, time_base=Fraction(1, 30), width=1920, height=1080, is_corrupt=self.corrupt)
        if self.fail:
            raise ValueError("truncated packet")


class UrsulVideoTests(unittest.TestCase):
    def decode(self, **kwargs):
        with patch.dict("sys.modules", {"av": SimpleNamespace(open=lambda *a, **kw: Container(**kwargs))}):
            return M["decode"](Path("sample.mp4"))

    def test_nonzero_origin_is_preserved_not_a_failure(self):
        result = self.decode()
        self.assertTrue(result["timingCheckPassed"])
        self.assertEqual(result["firstPtsSeconds"], 1 / 30)
        self.assertTrue(result["declaredFrameCountMatches"])

    def test_missing_timestamps_do_not_bridge_deltas(self):
        result = M["clock_summary"]([0, None, 10, 11])
        self.assertEqual(result["missingPts"], 1)
        self.assertEqual(result["maximumConsecutiveDeltaSeconds"], 1)
        self.assertFalse(self.decode(pts=(0, None, 2))["timingCheckPassed"])

    def test_empty_duplicate_backwards_corrupt_and_short_decodes_fail_check(self):
        for options in ({"pts": ()}, {"pts": (1, 1, 2)}, {"pts": (2, 1, 3)},
                        {"corrupt": True}, {"declared": 4}):
            with self.subTest(options=options):
                self.assertFalse(self.decode(**options)["timingCheckPassed"])
        unknown = self.decode(declared=0)
        self.assertIsNone(unknown["declaredFrameCountMatches"])

    def test_partial_and_ambiguous_stream_decodes_remain_failures(self):
        partial = self.decode(fail=True)
        self.assertEqual(partial["frames"], 3)
        self.assertEqual(partial["status"], "decode_failed")
        self.assertIn("truncated", partial["error"])
        self.assertFalse(partial["timingCheckPassed"])
        for count in (0, 2):
            result = self.decode(streams=count)
            self.assertFalse(result["timingCheckPassed"])
            self.assertEqual(result["frames"], 0)

    def test_video_requires_explicit_mode_and_rejects_other_extensions(self):
        for name in ("clip.mp4", "clip.txt"):
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.writestr(name, b"payload")
            blob = buffer.getvalue()
            with zipfile.ZipFile(io.BytesIO(blob)) as archive:
                info = archive.getinfo(name)
            fetch = lambda start, length: blob[start:start + length]
            if name.endswith(".mp4"):
                self.assertEqual(M["reader"]["read_member"](info, 0, fetch, video_sample=True)[0], b"payload")
                with self.assertRaises(ValueError):
                    M["reader"]["read_member"](info, 0, fetch)
            else:
                with self.assertRaises(ValueError):
                    M["reader"]["read_member"](info, 0, fetch, video_sample=True)

    def test_video_caps_and_conflicting_modes_reject_before_fetch(self):
        for field in ("file_size", "compress_size"):
            info = zipfile.ZipInfo("clip.mp4")
            info.file_size = info.compress_size = 100
            setattr(info, field, M["reader"]["MAX_VIDEO_SAMPLE"] + 1)
            with self.assertRaises(ValueError):
                M["reader"]["read_member"](info, 0, lambda *a: self.fail("Unexpected fetch"), video_sample=True)
        with self.assertRaisesRegex(ValueError, "one member mode"):
            M["reader"]["read_member"](info, 0, lambda *a: self.fail("Unexpected fetch"), text_companion=True, video_sample=True)


if __name__ == "__main__":
    unittest.main()
