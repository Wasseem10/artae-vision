"""Offline index/transport regressions; no real videos or network calls."""
import io
from pathlib import Path
import runpy
import struct
import tempfile
import unittest
import zipfile

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/inventory-ursul-source.py"
module = runpy.run_path(str(SCRIPT))


class Response:
    def __init__(self, status=206, content_range=None, body=b"1234"):
        self.status = status
        self.headers = {"Content-Range": content_range or f"bytes 10-13/{module['ARCHIVE_BYTES']}"}
        self.body, self.reads = body, 0
    def __enter__(self):
        return self
    def __exit__(self, *args):
        pass
    def read(self, length):
        self.reads += 1
        return self.body[:length]


class UrsulInventoryTests(unittest.TestCase):
    def test_exact_range_is_bounded_and_partial_response_required(self):
        good = Response()
        self.assertEqual(module["fetch_range"](10, 4, lambda *a, **k: good), b"1234")
        for response in (Response(status=200), Response(content_range="bytes 0-3/9")):
            with self.assertRaisesRegex(ValueError, "exact byte range"):
                module["fetch_range"](10, 4, lambda *a, **k: response)
            self.assertEqual(response.reads, 0, "Never consume an unexpected full archive response")
        for body in (b"1", b"12345"):
            with self.assertRaisesRegex(ValueError, "range response"):
                module["fetch_range"](10, 4, lambda *a, **k: Response(body=body))

    def test_invalid_ranges_fail_before_network(self):
        def no_network(*args, **kwargs):
            self.fail("Invalid range made a request")
        for start, length in ((-1, 1), (0, 0), (0, module["MAX_INDEX_BYTES"] + 1),
                              (module["ARCHIVE_BYTES"] - 1, 2)):
            with self.assertRaises(ValueError):
                module["fetch_range"](start, length, no_network)

    def test_real_zip_directory_can_be_inspected_without_payload(self):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("synthetic.mp4", b"synthetic payload")
        raw = data.getvalue()
        offset, length, count = module["central_directory_range"](raw[-22:], len(raw))
        self.assertEqual(count, 1)
        with zipfile.ZipFile(io.BytesIO(raw[offset:offset + length] + raw[-22:])) as index:
            self.assertEqual(index.namelist(), ["synthetic.mp4"])

    def test_unsupported_and_inconsistent_end_records_are_rejected(self):
        valid = [b"PK\x05\x06", 0, 0, 1, 1, 100, 50, 0]
        for field, value in ((0, b"oops"), (1, 1), (2, 1), (3, 2), (4, 65535),
                              (5, module["MAX_INDEX_BYTES"] + 1), (6, 49), (7, 1)):
            row = valid[:]; row[field] = value
            with self.assertRaises(ValueError):
                module["central_directory_range"](struct.pack("<4s4H2LH", *row), 172)

    def test_inventory_separates_subject_clips_compilations_resource_forks_and_suspect_files(self):
        prefix = "VideoDataset/Fall/SBJ_01_LOC1/ACT1_B_1/"
        names = [prefix + "20240911_172950.mp4", prefix + "20240911172951.broken.mp4",
                 prefix + "metadata.json", "VideoDataset/ADL/SBJ_29_LOC5/ACT19_L_1/1.mp4",
                 "VideoDataset/timelapse.mp4", "VideoDataset/Fall/timelapse_20x.mp4",
                 "__MACOSX/VideoDataset/Fall/._timelapse.mp4", "nested.zip"]
        result = module["inventory"]([{"name": name} for name in names])
        self.assertEqual(result["subjectGroupedVideoCandidates"], 3)
        self.assertEqual(result["nonResourceForkMp4Entries"], 5)
        self.assertEqual(result["categoryCountsFromPaths"], {"Fall": 2, "ADL": 1})
        self.assertEqual(result["subjects"], [{"subjectId": "01", "ADL": 0, "Fall": 2},
                                              {"subjectId": "29", "ADL": 1, "Fall": 0}])
        self.assertEqual(len(result["filenameReviewCandidates"]), 1)
        self.assertEqual(len(result["clipsWithoutCompanionMetadata"]), 1)

    def test_duplicate_names_fail_and_repeated_recording_ids_are_disclosed(self):
        rows = [{"name": f"VideoDataset/Fall/SBJ_0{i}_LOC1/ACT1_B_1/123.mp4"} for i in (1, 2)]
        self.assertEqual(module["inventory"](rows)["repeatedRecordingIds"], ["123"])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            module["inventory"](rows + rows)
        with self.assertRaisesRegex(ValueError, "No subject-grouped"):
            module["inventory"]([{"name": "VideoDataset/timelapse.mp4"}])

    def test_existing_output_is_preserved_before_network(self):
        with tempfile.TemporaryDirectory(prefix="artae-ursul-test-") as folder:
            marker = Path(folder) / "marker.txt"
            marker.write_text("preserve")
            with self.assertRaisesRegex(ValueError, "existing evidence"):
                module["run"](Path(folder))
            self.assertEqual(marker.read_text(), "preserve")


if __name__ == "__main__":
    unittest.main()
