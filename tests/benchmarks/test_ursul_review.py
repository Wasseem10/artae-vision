"""Offline review input checks; do not interpret draft labels as ground truth."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest

M = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/build-ursul-review.py"))


class UrsulReviewTests(unittest.TestCase):
    def fixture(self, root):
        raw = b"synthetic video bytes"
        (root / "clip-00.mp4").write_bytes(raw)
        return {"rows": [{"localFile": "clip-00.mp4", "bytes": len(raw), "sha256": M["sha"](raw),
                          "decode": {"timingCheckPassed": True}}]}

    def test_verified_bytes_required(self):
        with tempfile.TemporaryDirectory(prefix="artae-review-test-") as folder:
            root = Path(folder); report = self.fixture(root)
            self.assertEqual(M["verified_inputs"](root, report), [root / "clip-00.mp4"])
            (root / "clip-00.mp4").write_bytes(b"tampered video bytes!")
            with self.assertRaisesRegex(ValueError, "differs"):
                M["verified_inputs"](root, report)

    def test_traversal_duplicate_missing_or_failed_audit_rejected(self):
        with tempfile.TemporaryDirectory(prefix="artae-review-test-") as folder:
            root = Path(folder)
            for name in ("../clip-00.mp4", "C:/clip-00.mp4", "clip-01.mp4"):
                report = self.fixture(root); report["rows"][0]["localFile"] = name
                with self.subTest(name=name), self.assertRaises(ValueError):
                    M["verified_inputs"](root, report)
            report = self.fixture(root); report["rows"] *= 2
            with self.assertRaisesRegex(ValueError, "duplicate"):
                M["verified_inputs"](root, report)
            report = self.fixture(root); report["rows"][0]["decode"]["timingCheckPassed"] = False
            with self.assertRaisesRegex(ValueError, "timing"):
                M["verified_inputs"](root, report)

    def test_embedded_json_cannot_close_script(self):
        value = {"archivePath": '</script><script>alert("source")</script>'}
        html = M["render"](value)
        encoded = html.split('<script id="packet" type="application/json">')[1].split('</script>')[0]
        self.assertNotIn('<', encoded)
        self.assertEqual(json.loads(encoded), value)

    def test_manifest_digest_is_order_independent(self):
        self.assertEqual(M["sha"](M["canonical"]({"b": 1, "a": 2})),
                         M["sha"](M["canonical"]({"a": 2, "b": 1})))


if __name__ == "__main__":
    unittest.main()
