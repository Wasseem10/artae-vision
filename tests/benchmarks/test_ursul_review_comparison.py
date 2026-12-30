"""Synthetic review disagreements, never real action annotations or accuracy evidence."""
import copy
import json
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

M = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/compare-ursul-reviews.py"))
I = M["INTEGRITY"]


def fixture(root=None):
    clips = []
    for n in range(3):
        frames = []
        for index, pts in enumerate((100, 130, 180, 260)):
            name = f"clip-{n:02}-frame-{index:03}.jpg"
            raw = f"synthetic {n}/{index}".encode()
            if root:
                (root / name).write_bytes(raw)
            frames.append({"index": index, "pts": pts, "timeBase": "1/1000", "ptsSeconds": pts / 1000,
                           "file": name, "sha256": I["sha"](raw)})
        clips.append({"id": f"clip-{n:02}", "frames": frames})
    content = {"clips": clips, "auditJsonSha256": "audit", "builderSha256": "builder", "templateSha256": "template"}
    packet = {**content, "packetId": I["sha"](I["canonical"](content))}
    draft = {"schemaVersion": 1, "packetId": packet["packetId"], "labelsVerified": False,
             "reviews": [{"clipId": c["id"], "label": "unreviewed", "coverage": "unknown", "maximumPeople": None,
                          "startFrame": None, "endFrame": None, "notes": ""} for c in clips]}
    if root:
        raw = I["canonical"](packet)
        (root / "packet.json").write_bytes(raw)
        (root / "index.html").write_bytes(b"synthetic viewer")
        pins = {key: packet[key] for key in ("packetId", "auditJsonSha256", "builderSha256", "templateSha256")}
        pins.update({"packetFileSha256": I["sha"](raw), "viewerFileSha256": I["sha"](b"synthetic viewer"),
                     "clipCount": 3, "frameCount": 12,
                     "clips": [{"clipId": c["id"], "frames": 4, "firstPtsSeconds": .1, "lastPtsSeconds": .26} for c in clips]})
        (root / "pins.json").write_text(json.dumps(pins), encoding="utf-8")
    return packet, draft, copy.deepcopy(draft)


class ReviewComparisonTests(unittest.TestCase):
    def test_blank_and_uncertain_pairs_never_count_as_agreement(self):
        packet, a, b = fixture()
        a["reviews"][0]["label"] = b["reviews"][0]["label"] = "uncertain"
        result = M["compare"](packet, a, b)
        self.assertEqual(result["summary"], {"clips": 3, "actionAgreements": 0, "actionDisagreements": 0,
                                          "actionUnresolved": 3, "actionInconsistent": 0,
                                          "actionComparable": 0, "needsAdjudication": 3})
        for key in ("labelsVerified", "reviewerIndependenceVerified", "newInference", "promoted"):
            self.assertFalse(result[key])

    def test_pair_by_clip_id_preserve_notes_and_separate_disagreement_from_missing(self):
        packet, a, b = fixture()
        for draft in (a, b):
            draft["reviews"][0].update(label="nonfall", coverage="complete", maximumPeople=0)
        a["reviews"][0]["notes"] = "No people visible"
        a["reviews"][1]["label"] = "fall"
        b["reviews"][1]["label"] = "nonfall"
        a["reviews"][2]["label"] = "nonfall"
        b["reviews"].reverse()
        result = M["compare"](packet, a, b)
        self.assertEqual(result["summary"]["actionAgreements"], 1)
        self.assertEqual(result["summary"]["actionDisagreements"], 1)
        self.assertEqual(result["summary"]["actionUnresolved"], 1)
        self.assertEqual(result["summary"]["actionComparable"], 2)
        self.assertEqual(result["clips"][0]["left"]["notes"], "No people visible")
        self.assertFalse(result["clips"][0]["needsAdjudication"])
        self.assertIn("label", result["clips"][1]["differentFields"])

    def test_boundary_deltas_use_pts_not_fps_or_zero_clock_origin(self):
        packet, a, b = fixture()
        a["reviews"][0].update(label="fall", startFrame=0, endFrame=3)
        b["reviews"][0].update(label="fall", startFrame=1, endFrame=2)
        deltas = M["compare"](packet, a, b)["clips"][0]["boundaryDeltas"]
        self.assertEqual(deltas["startFrame"], {"rightMinusLeftFrames": 1, "rightMinusLeftSeconds": .03})
        self.assertEqual(deltas["endFrame"], {"rightMinusLeftFrames": -1, "rightMinusLeftSeconds": -.08})

    def test_inclusive_frame_overlap_is_symmetric_and_excludes_gaps(self):
        for left, right, shared, union in [
            ((1, 1), (1, 1), 1, 1),
            ((0, 1), (1, 3), 1, 4),
            ((0, 0), (3, 3), 0, 2),
            ((0, 3), (1, 2), 2, 4),
        ]:
            with self.subTest(left=left, right=right):
                packet, a, b = fixture()
                for draft, (start, end) in ((a, left), (b, right)):
                    draft["reviews"][0].update(label="fall", coverage="complete", maximumPeople=1,
                                               startFrame=start, endFrame=end)
                for first, second in ((a, b), (b, a)):
                    row = M["compare"](packet, first, second)["clips"][0]
                    self.assertEqual(row["intervalOverlap"], {
                        "sharedFrames": shared, "unionFrames": union, "frameIoU": shared / union})
                    self.assertEqual(row["needsAdjudication"], left != right)

    def test_no_overlap_score_without_two_marked_falls(self):
        packet, a, b = fixture()
        a["reviews"][0].update(label="fall", startFrame=0, endFrame=1)
        for label in ("fall", "nonfall", "uncertain", "unreviewed"):
            b["reviews"][0]["label"] = label
            self.assertIsNone(M["compare"](packet, a, b)["clips"][0]["intervalOverlap"])

    def test_matching_contradictions_never_count_as_action_agreement(self):
        packet, a, b = fixture()
        for draft in (a, b):
            draft["reviews"][0].update(label="fall", coverage="complete", maximumPeople=0, startFrame=0, endFrame=2)
        originals = copy.deepcopy((a, b))
        result = M["compare"](packet, a, b)
        self.assertEqual(result["schemaVersion"], 2)
        self.assertEqual(result["summary"]["actionComparable"], 0)
        self.assertEqual(result["summary"]["actionAgreements"], 0)
        self.assertEqual(result["summary"]["actionInconsistent"], 1)
        row = result["clips"][0]
        self.assertEqual(row["actionComparison"], "inconsistent")
        self.assertEqual(row["differentFields"], [])
        self.assertEqual(row["unresolvedFields"], [])
        self.assertEqual(row["consistencyIssues"], {"left": ["fall_with_zero_people"], "right": ["fall_with_zero_people"]})
        self.assertTrue(row["needsAdjudication"])
        self.assertEqual((a, b), originals)
        self.assertFalse(result["labelsVerified"])

    def test_one_contradictory_draft_is_excluded_regardless_of_side_or_other_action(self):
        for side in (0, 1):
            for other_label in ("fall", "nonfall", "uncertain", "unreviewed"):
                with self.subTest(side=side, other_label=other_label):
                    packet, a, b = fixture()
                    (a, b)[side]["reviews"][0].update(label="fall", maximumPeople=0)
                    (a, b)[1 - side]["reviews"][0].update(label=other_label, maximumPeople=1)
                    result = M["compare"](packet, a, b)
                    self.assertEqual(result["summary"]["actionInconsistent"], 1)
                    self.assertEqual(result["summary"]["actionComparable"], 0)
                    self.assertEqual(result["summary"]["actionUnresolved"], 2)
                    self.assertEqual(sum(result["summary"][k] for k in
                                         ("actionAgreements", "actionDisagreements", "actionUnresolved", "actionInconsistent")), 3)
                    self.assertEqual(result["clips"][0]["consistencyIssues"]["left" if side == 0 else "right"], ["fall_with_zero_people"])

    def test_unknown_people_are_not_zero_and_consistent_actions_remain_comparable(self):
        packet, a, b = fixture()
        for draft in (a, b):
            draft["reviews"][0].update(label="fall", maximumPeople=None)
            draft["reviews"][1].update(label="nonfall", maximumPeople=0)
            draft["reviews"][2].update(label="fall", maximumPeople=2)
        result = M["compare"](packet, a, b)
        self.assertEqual(result["summary"]["actionAgreements"], 3)
        self.assertEqual(result["summary"]["actionComparable"], 3)
        self.assertEqual(result["summary"]["actionInconsistent"], 0)
        self.assertIn("maximumPeople", result["clips"][0]["unresolvedFields"])
        self.assertTrue(result["clips"][0]["needsAdjudication"])

    def test_matching_actions_do_not_hide_coverage_people_or_missing_boundaries(self):
        packet, a, b = fixture()
        a["reviews"][0].update(label="fall", coverage="complete", maximumPeople=1, startFrame=0, endFrame=2)
        b["reviews"][0].update(label="fall", coverage="truncated", maximumPeople=2)
        row = M["compare"](packet, a, b)["clips"][0]
        self.assertEqual(row["actionComparison"], "agreement")
        self.assertTrue(row["needsAdjudication"])
        self.assertIn("maximumPeople", row["differentFields"])
        self.assertIn("coverage", row["differentFields"])
        self.assertIn("fallInterval", row["unresolvedFields"])
        self.assertIsNone(row["boundaryDeltas"])

    def test_invalid_packet_identity_or_schema_rejected(self):
        packet, a, _ = fixture()
        for key, value in (("schemaVersion", True), ("packetId", "other"), ("labelsVerified", True),
                           ("reviews", []), ("extra", "unsupported")):
            broken = copy.deepcopy(a); broken[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                M["validate"](broken, packet)
        for clip_id in ("clip-01", "unknown", None):
            broken = copy.deepcopy(a); broken["reviews"][0]["clipId"] = clip_id
            with self.subTest(clip_id=clip_id), self.assertRaises(ValueError):
                M["validate"](broken, packet)

    def test_invalid_fields_counts_and_intervals_rejected(self):
        packet, a, _ = fixture()
        changes = [{"label": []}, {"coverage": "yes"}, {"notes": "x" * 4001}]
        changes += [{"maximumPeople": x} for x in (True, -1, .5, float("nan"), 2**53)]
        changes += [{"label": "fall", "startFrame": s, "endFrame": e} for s, e in
                    ((True, 2), (-1, 2), (0, 4), (2, 1), (0, None), (None, 2), (.5, 2))]
        changes += [{"label": "nonfall", "startFrame": 0, "endFrame": 2}]
        for change in changes:
            broken = copy.deepcopy(a); broken["reviews"][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                M["validate"](broken, packet)

    def test_duplicate_json_keys_and_oversized_drafts_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "draft.json"
            path.write_text('{"label":"fall","label":"nonfall"}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Duplicate JSON"):
                M["read_draft"](path)
            path.write_bytes(b" " * 1_000_001)
            with self.assertRaisesRegex(ValueError, "exceeds"):
                M["read_draft"](path)

    def test_end_to_end_verifies_packet_and_preserves_output(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); _, a, b = fixture(root)
            left, right, output = [root / name for name in ("left.json", "right.json", "result.json")]
            left.write_text(json.dumps(a), encoding="utf-8"); right.write_text(json.dumps(b), encoding="utf-8")
            with patch.dict(M["run"].__globals__, PINS=root / "pins.json"):
                result = M["run"](root, left, right, output)
                self.assertEqual(result["packetIntegrity"]["framesChecked"], 12)
                self.assertTrue(result["identicalDraftBytes"])
                self.assertFalse(result["reviewerIndependenceVerified"])
                self.assertEqual(json.loads(output.read_text()), result)
                raw = output.read_bytes()
                with self.assertRaisesRegex(ValueError, "new output"):
                    M["run"](root, left, right, output)
                self.assertEqual(output.read_bytes(), raw)

    def test_changed_evidence_or_invalid_draft_writes_no_report(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); _, a, b = fixture(root)
            left, right, output = [root / name for name in ("left.json", "right.json", "result.json")]
            left.write_text(json.dumps(a), encoding="utf-8"); right.write_text(json.dumps(b), encoding="utf-8")
            with patch.dict(M["run"].__globals__, PINS=root / "pins.json"):
                with self.assertRaisesRegex(ValueError, "separate draft"):
                    M["run"](root, left, left, output)
                b["labelsVerified"] = True
                right.write_text(json.dumps(b), encoding="utf-8")
                with self.assertRaises(ValueError):
                    M["run"](root, left, right, output)
                self.assertFalse(output.exists())
                (root / "clip-00-frame-000.jpg").write_bytes(b"changed")
                with self.assertRaisesRegex(ValueError, "Frame bytes differ"):
                    M["run"](root, left, right, output)
                self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
