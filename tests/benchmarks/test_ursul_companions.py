"""Companion schemas are not timed-event ground truth or video alignment."""
import io
from pathlib import Path
import runpy
import unittest
import zipfile

M = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/audit-ursul-companions.py"))
HEADER = ["time", "DeviceName", "AccX(g)", "AccY(g)", "AccZ(g)", "AsX(?/s)", "AsY(?/s)",
          "AsZ(?/s)", "AngleX(?)", "AngleY(?)", "AngleZ(?)", "Temperature(?C)", "Version()", "Battery level(%)"]


class UrsulCompanionTests(unittest.TestCase):
    def test_sensor_table_preserves_bad_widths_and_repeated_time_strings(self):
        row = ["same-time", "fixture-device"] + ["0"] * 12
        raw = ("\t".join(HEADER) + "\r\r\n" + "\t".join(row) + "\r\r\n" +
               "\t".join(row) + "\r\r\nshort\trow\r\r\n").encode()
        result = M["inspect_table"]("example.txt", raw)
        self.assertEqual(result["schemaKind"], "sensor_log_columns")
        self.assertEqual(result["rows"], 3)
        self.assertEqual(result["rowsWithWrongWidth"], 1)
        self.assertEqual(result["repeatedTimeStrings"], 1)
        self.assertNotIn("fixture-device", str(result))

    def test_known_csv_and_unknown_timed_columns_are_distinguished(self):
        raw = (",".join(M["CSV_FIELDS"]) + "\n1,2,3,4,5\n").encode()
        result = M["inspect_table"]("example.csv", raw)
        self.assertEqual(result["schemaKind"], "filtered_acceleration_columns")
        self.assertIsNone(result["repeatedTimeStrings"])
        unknown = M["inspect_table"]("other.csv", b"fall,start,end\n1,2,3\n")
        self.assertEqual(unknown["schemaKind"], "unrecognized")
        self.assertEqual(unknown["columns"], ["fall", "start", "end"])

    def test_invalid_encoding_or_duplicate_headers_are_not_silently_accepted(self):
        for raw in (b"", b"time,time\n1,2", b"\xff,b\n1,2"):
            with self.assertRaises((ValueError, UnicodeDecodeError)):
                M["inspect_table"]("example.csv", raw)
        result = M["inspect_table"]("example.csv", "a\ufffd,b\n1,2".encode())
        self.assertTrue(result["headerContainsReplacementCharacter"])

    def test_csv_pairing_uses_text_stem_without_asserting_video_alignment(self):
        parent = "VideoDataset/Fall/SBJ_01_LOC1/ACT1_B_1/"
        names = {parent + "metadata.json", parent + "123.mp4", parent + "124.txt",
                 "VideoDataset/Fall/all_csvs/124.csv"}
        result = M["pair_companions"](names, parent + "metadata.json")
        self.assertEqual(result["csv"], "VideoDataset/Fall/all_csvs/124.csv")
        self.assertFalse(result["videoAndTextStemsMatch"])
        self.assertFalse(result["temporalAlignmentVerified"])
        for changed in (names | {parent + "125.txt"}, names - {"VideoDataset/Fall/all_csvs/124.csv"}):
            with self.assertRaises(ValueError):
                M["pair_companions"](changed, parent + "metadata.json")

    def test_opt_in_text_reader_accepts_larger_logs_without_relaxing_json_default(self):
        buffer, raw = io.BytesIO(), b"synthetic sensor bytes\n" * 2000
        with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as z:
            z.writestr("folder/log.txt", raw)
        blob = buffer.getvalue()
        with zipfile.ZipFile(io.BytesIO(blob)) as z:
            info = z.getinfo("folder/log.txt")
        fetch = lambda start, length: blob[start:start + length]
        with self.assertRaisesRegex(ValueError, "Unsupported"):
            M["reader"]["read_member"](info, 0, fetch)
        self.assertEqual(M["reader"]["read_member"](info, 0, fetch, text_companion=True)[0], raw)

    def test_text_mode_still_refuses_video_and_oversized_payloads_before_fetch(self):
        for name, size in (("video.mp4", 10), ("metadata.json", 10), ("log.txt", 2 * 1024 * 1024 + 1)):
            info = zipfile.ZipInfo(name)
            info.file_size = info.compress_size = size
            with self.assertRaisesRegex(ValueError, "Unsupported"):
                M["reader"]["read_member"](info, 0, lambda *a: self.fail("Unexpected fetch"), text_companion=True)


if __name__ == "__main__":
    unittest.main()
