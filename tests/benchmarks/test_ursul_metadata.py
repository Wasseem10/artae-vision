"""Offline metadata-member and sample interpretation checks."""
import io
import json
from pathlib import Path
import runpy
import struct
import tempfile
import unittest
import zipfile

M = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/audit-ursul-metadata.py"))
NAME = "VideoDataset/Fall/SBJ_01_LOC2/ACT6_R_1/metadata.json"
DATA = {"subjectId": 1, "locationId": 2, "actionId": 6, "side": "R", "attempt": 1}


def member(method=zipfile.ZIP_DEFLATED, raw=None):
    raw = json.dumps(DATA).encode() if raw is None else raw
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=method) as archive:
        archive.writestr(NAME, raw)
    blob = buffer.getvalue()
    with zipfile.ZipFile(io.BytesIO(blob)) as archive:
        info = archive.getinfo(NAME)
    return info, blob, raw


class UrsulMetadataTests(unittest.TestCase):
    def test_reads_stored_and_deflated_members_with_exact_payload(self):
        for method in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            info, blob, raw = member(method)
            actual, transferred = M["read_member"](info, 0, lambda start, length: blob[start:start + length])
            self.assertEqual(actual, raw)
            self.assertLess(transferred, len(blob))

    def test_changed_name_header_and_payload_are_rejected(self):
        for position in (0, 6, 8, 14, 30, 30 + len(NAME)):
            info, blob, _ = member(zipfile.ZIP_STORED)
            changed = bytearray(blob); changed[position] ^= 1
            with self.subTest(position=position), self.assertRaises(ValueError):
                M["read_member"](info, 0, lambda start, length: bytes(changed[start:start + length]))

    def test_unsupported_or_large_members_fail_before_fetch(self):
        for field, value in (("filename", "video.mp4"), ("flag_bits", 1), ("compress_type", 12),
                             ("file_size", M["MAX_MEMBER"] + 1), ("compress_size", 0)):
            info, _, _ = member()
            setattr(info, field, value)
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "Unsupported"):
                M["read_member"](info, 0, lambda *args: self.fail("Unexpected fetch"))

    def test_truncated_member_and_trailing_compressed_bytes_are_rejected(self):
        info, blob, _ = member()
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            M["read_member"](info, 0, lambda start, length: blob[start:start + length - 1])
        info.compress_size += 1
        changed = bytearray(blob)
        struct.pack_into("<L", changed, 18, info.compress_size)
        with self.assertRaisesRegex(ValueError, "deflate stream"):
            M["read_member"](info, 0, lambda start, length: bytes(changed[start:start + length]))
        # A false small size in both headers cannot bypass the decompression cap.
        info, blob, _ = member(raw=b"a" * (M["MAX_MEMBER"] + 100))
        info.file_size = 1
        changed = bytearray(blob)
        struct.pack_into("<L", changed, 22, 1)
        with self.assertRaisesRegex(ValueError, "deflate stream|size or CRC"):
            M["read_member"](info, 0, lambda start, length: bytes(changed[start:start + length]))
        # A stored-member CRC can be correct while sizes do not match: reject it.
        info, blob, _ = member(zipfile.ZIP_STORED)
        info.file_size -= 1
        with self.assertRaisesRegex(ValueError, "sizes or CRC"):
            M["read_member"](info, 0, lambda start, length: blob[start:start + length])

    def test_selection_is_order_independent_and_includes_filename_warnings(self):
        rows = [{"name": f"VideoDataset/{category}/SBJ_01_LOC2/{activity}/123.mp4",
                 "subjectId": "01", "categoryFromPath": category, "filenameNeedsReview": flagged}
                for category, activity, flagged in (("Fall", "ACT6_R_1", False), ("Fall", "ACT9_R_1", True),
                                                    ("Fall", "ACT7_R_1", False), ("ADL", "ACT19_L_1", False))]
        expected = M["select_metadata"](rows)
        self.assertEqual(expected, M["select_metadata"](list(reversed(rows))))
        self.assertEqual(len(expected), 3)
        self.assertTrue(any("ACT9" in name for name in expected))
        self.assertFalse(any("ACT7" in name for name in expected))

    def test_field_mismatch_missing_fields_and_extra_annotations_remain_visible(self):
        result = M["describe"](NAME, json.dumps(DATA).encode())
        self.assertEqual(result["disagreements"], [])
        self.assertEqual(result["additionalKeys"], [])
        changed = {**DATA, "subjectId": True, "actionId": 19, "start": 1.5}
        del changed["side"]
        result = M["describe"](NAME, json.dumps(changed).encode())
        self.assertEqual(result["disagreements"], ["subjectId", "actionId", "side"])
        self.assertEqual(result["additionalKeys"], ["start"])
        with self.assertRaisesRegex(ValueError, "object"):
            M["describe"](NAME, b"[]")

    def test_existing_output_rejected_without_fetching(self):
        with tempfile.TemporaryDirectory(prefix="artae-metadata-test-") as folder:
            with self.assertRaisesRegex(ValueError, "new output"):
                M["run"](Path("does-not-exist"), Path(folder))
            cache = Path(folder)
            (cache / "central-directory.bin").write_bytes(b"changed index")
            (cache / "end-record.bin").write_bytes(b"changed end record")
            with self.assertRaisesRegex(ValueError, "committed source pins"):
                M["run"](cache, cache / "new-output")
            self.assertFalse((cache / "new-output").exists())


if __name__ == "__main__":
    unittest.main()
