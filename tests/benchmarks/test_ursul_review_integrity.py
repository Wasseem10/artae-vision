"""Synthetic byte-integrity fixtures; passing never verifies action annotations."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest

M = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/verify-ursul-review.py"))


def fixture(root):
    frame = {"index": 0, "file": "clip-00-frame-000.jpg", "ptsSeconds": 0.033,
             "sha256": M["sha"](b"fixture image bytes")}
    (root / frame["file"]).write_bytes(b"fixture image bytes")
    content = {"clips": [{"id": "clip-00", "frames": [frame]}], "auditJsonSha256": "audit",
               "builderSha256": "builder", "templateSha256": "template"}
    packet = {**content, "packetId": M["sha"](M["canonical"](content))}
    raw = M["canonical"](packet) + b"\n"
    (root / "packet.json").write_bytes(raw)
    (root / "index.html").write_bytes(b"fixture viewer bytes")
    pins = {key: packet[key] for key in ("packetId", "auditJsonSha256", "builderSha256", "templateSha256")}
    pins.update({"packetFileSha256": M["sha"](raw), "viewerFileSha256": M["sha"](b"fixture viewer bytes"),
                 "clipCount": 1, "frameCount": 1,
                 "clips": [{"clipId": "clip-00", "frames": 1, "firstPtsSeconds": 0.033, "lastPtsSeconds": 0.033}]})
    return pins, packet


class ReviewIntegrityTests(unittest.TestCase):
    def test_complete_bytes_pass_without_verifying_labels(self):
        with tempfile.TemporaryDirectory(prefix="artae-integrity-") as folder:
            root = Path(folder); pins, _ = fixture(root)
            result = M["verify"](root, pins)
            self.assertEqual(result["framesChecked"], 1)
            self.assertTrue(result["byteIntegrityVerified"])
            self.assertFalse(result["labelsVerified"])
            self.assertFalse(result["newInference"])
            self.assertFalse(result["promoted"])

    def test_changed_or_missing_image_is_rejected(self):
        with tempfile.TemporaryDirectory(prefix="artae-integrity-") as folder:
            root = Path(folder); pins, _ = fixture(root)
            image = root / "clip-00-frame-000.jpg"
            image.write_bytes(b"different scene")
            with self.assertRaisesRegex(ValueError, "Frame bytes differ"):
                M["verify"](root, pins)
            image.unlink()
            with self.assertRaisesRegex(ValueError, "Missing or linked"):
                M["verify"](root, pins)

    def test_self_consistent_replacement_cannot_replace_trusted_record(self):
        with tempfile.TemporaryDirectory(prefix="artae-integrity-") as folder:
            root = Path(folder); pins, packet = fixture(root)
            (root / "clip-00-frame-000.jpg").write_bytes(b"other scene")
            packet["clips"][0]["frames"][0]["sha256"] = M["sha"](b"other scene")
            packet["packetId"] = M["sha"](M["canonical"]({k: v for k, v in packet.items() if k != "packetId"}))
            (root / "packet.json").write_bytes(M["canonical"](packet) + b"\n")
            with self.assertRaisesRegex(ValueError, "manifest differs"):
                M["verify"](root, pins)

    def test_changed_viewer_or_timestamp_manifest_is_rejected(self):
        with tempfile.TemporaryDirectory(prefix="artae-integrity-") as folder:
            root = Path(folder); pins, _ = fixture(root)
            (root / "index.html").write_bytes(b"different embedded timeline")
            with self.assertRaisesRegex(ValueError, "Viewer differs"):
                M["verify"](root, pins)
            pins, packet = fixture(root)
            packet["clips"][0]["frames"][0]["ptsSeconds"] = 12
            (root / "packet.json").write_text(json.dumps(packet))
            with self.assertRaisesRegex(ValueError, "manifest differs"):
                M["verify"](root, pins)

    def test_linked_frame_is_rejected_even_with_matching_bytes(self):
        with tempfile.TemporaryDirectory(prefix="artae-integrity-") as folder:
            root = Path(folder); pins, _ = fixture(root)
            frame = root / "clip-00-frame-000.jpg"
            target = root / "target.jpg"; target.write_bytes(frame.read_bytes()); frame.unlink()
            try: frame.symlink_to(target)
            except OSError: self.skipTest("Symlink privilege unavailable on this host")
            with self.assertRaisesRegex(ValueError, "linked"):
                M["verify"](root, pins)

    def test_paths_and_read_sizes_are_bounded(self):
        with tempfile.TemporaryDirectory(prefix="artae-integrity-") as folder:
            root = Path(folder); fixture(root)
            for name in ("../image.jpg", "C:/image.jpg", "sub/image.jpg", ".."):
                with self.subTest(name=name), self.assertRaisesRegex(ValueError, "Unsafe"):
                    M["read_file"](root, name, 100)
            with self.assertRaisesRegex(ValueError, "Oversized"):
                M["read_file"](root, "index.html", 1)

    def test_existing_output_is_never_overwritten(self):
        with tempfile.TemporaryDirectory(prefix="artae-integrity-") as folder:
            output = Path(folder) / "result.json"; output.write_text("keep")
            with self.assertRaisesRegex(ValueError, "new output"):
                M["run"](Path("missing-input"), output)
            self.assertEqual(output.read_text(), "keep")

    def test_failed_verification_does_not_write_a_result(self):
        with tempfile.TemporaryDirectory(prefix="artae-integrity-") as folder:
            root = Path(folder); fixture(root)
            output = root / "result.json"
            # This synthetic manifest must not pass the CLI's real committed pins.
            with self.assertRaisesRegex(ValueError, "manifest differs"):
                M["run"](root, output)
            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
