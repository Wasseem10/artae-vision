"""Compare two unverified review drafts; never turn agreement into ground truth."""
import argparse
from collections import Counter
from fractions import Fraction
import json
from pathlib import Path
import runpy

INTEGRITY = runpy.run_path(str(Path(__file__).with_name("verify-ursul-review.py")))
PINS = INTEGRITY["PINS"]
FIELDS = {"clipId", "label", "coverage", "maximumPeople", "startFrame", "endFrame", "notes"}


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key}")
        result[key] = value
    return result


def read_draft(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError("Expected an ordinary draft file")
    with path.open("rb") as handle:
        raw = handle.read(1_000_001)
    if len(raw) > 1_000_000:
        raise ValueError("Draft exceeds 1 MB")
    return raw, json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)


def validate(draft, packet):
    if (type(draft) is not dict or set(draft) != {"schemaVersion", "packetId", "labelsVerified", "reviews"}
            or type(draft["schemaVersion"]) is not int or draft["schemaVersion"] != 1
            or draft["packetId"] != packet["packetId"] or draft["labelsVerified"] is not False
            or type(draft["reviews"]) is not list or len(draft["reviews"]) != len(packet["clips"])):
        raise ValueError("Draft does not match the packet schema")
    clips = {clip["id"]: clip for clip in packet["clips"]}
    reviews = {}
    for row in draft["reviews"]:
        if (type(row) is not dict or set(row) != FIELDS or type(row["clipId"]) is not str
                or row["clipId"] not in clips or row["clipId"] in reviews):
            raise ValueError("Unknown, missing or duplicate clip/fields")
        if (type(row["label"]) is not str or row["label"] not in ("fall", "nonfall", "uncertain", "unreviewed")
                or type(row["coverage"]) is not str or row["coverage"] not in ("complete", "truncated", "uncertain", "unknown")
                or type(row["notes"]) is not str or len(row["notes"]) > 4000):
            raise ValueError("Invalid review fields")
        count = row["maximumPeople"]
        if count is not None and (type(count) is not int or count < 0 or count > 2**53 - 1):
            raise ValueError("People count must be a nonnegative safe integer or null")
        start, end = row["startFrame"], row["endFrame"]
        for value in (start, end):
            if value is not None and (type(value) is not int or not 0 <= value < len(clips[row["clipId"]]["frames"])):
                raise ValueError("Interval frame is outside the clip")
        if ((start is None) != (end is None) or
                (start is not None and (row["label"] != "fall" or start > end))):
            raise ValueError("Invalid fall interval")
        reviews[row["clipId"]] = row
    return reviews


def compare(packet, left, right):
    left, right = validate(left, packet), validate(right, packet)
    counts = Counter({"actionAgreements": 0, "actionDisagreements": 0, "actionUnresolved": 0, "actionInconsistent": 0})
    rows = []
    for clip in packet["clips"]:
        a, b = left[clip["id"]], right[clip["id"]]
        # A fall-visible answer contradicts an explicit count of zero people.
        # Preserve both answers for adjudication; never repair the count or label.
        issues = {side: ["fall_with_zero_people"] if row["label"] == "fall" and row["maximumPeople"] == 0 else []
                  for side, row in (("left", a), ("right", b))}
        inconsistent = any(issues.values())
        labeled = a["label"] in ("fall", "nonfall") and b["label"] in ("fall", "nonfall")
        if inconsistent:
            action = "inconsistent"
        elif not labeled:
            action = "unresolved"
        else:
            action = "agreement" if a["label"] == b["label"] else "disagreement"
        counts[{"agreement": "actionAgreements", "disagreement": "actionDisagreements",
                "unresolved": "actionUnresolved", "inconsistent": "actionInconsistent"}[action]] += 1
        different = [key for key in ("label", "coverage", "maximumPeople", "startFrame", "endFrame") if a[key] != b[key]]
        unresolved = []
        if not labeled:
            unresolved.append("action")
        if a["coverage"] not in ("complete", "truncated") or b["coverage"] not in ("complete", "truncated"):
            unresolved.append("coverage")
        if a["maximumPeople"] is None or b["maximumPeople"] is None:
            unresolved.append("maximumPeople")
        overlap = None
        deltas = None
        if a["label"] == b["label"] == "fall":
            if a["startFrame"] is None or b["startFrame"] is None:
                unresolved.append("fallInterval")
            else:
                # Both endpoints are included. A shared endpoint is one observed frame.
                shared = max(0, min(a["endFrame"], b["endFrame"]) - max(a["startFrame"], b["startFrame"]) + 1)
                union = sum(row["endFrame"] - row["startFrame"] + 1 for row in (a, b)) - shared
                overlap = {"sharedFrames": shared, "unionFrames": union, "frameIoU": shared / union}
                deltas = {}
                for key in ("startFrame", "endFrame"):
                    fa, fb = clip["frames"][a[key]], clip["frames"][b[key]]
                    delta = fb["pts"] * Fraction(fb["timeBase"]) - fa["pts"] * Fraction(fa["timeBase"])
                    deltas[key] = {"rightMinusLeftFrames": b[key] - a[key], "rightMinusLeftSeconds": float(delta)}
        rows.append({"clipId": clip["id"], "left": a, "right": b, "actionComparison": action,
                     "differentFields": different, "unresolvedFields": unresolved,
                     "consistencyIssues": issues, "boundaryDeltas": deltas, "intervalOverlap": overlap,
                     "needsAdjudication": bool(inconsistent or different or unresolved)})
    return {"schemaVersion": 2, "packetId": packet["packetId"], "labelsVerified": False,
            "reviewerIndependenceVerified": False, "newInference": False, "promoted": False,
            "summary": {"clips": len(rows), **counts, "actionComparable": counts["actionAgreements"] + counts["actionDisagreements"],
                        "needsAdjudication": sum(row["needsAdjudication"] for row in rows)}, "clips": rows}


def run(folder, left_path, right_path, output):
    if output.exists():
        raise ValueError("Choose a new output file")
    if left_path.resolve() == right_path.resolve():
        raise ValueError("Choose two separate draft files")
    pins = json.loads(PINS.read_text(encoding="utf-8"))
    integrity = INTEGRITY["verify"](folder, pins)
    packet_raw = INTEGRITY["read_file"](folder, "packet.json", 2 * 1024 * 1024)
    if INTEGRITY["sha"](packet_raw) != integrity["packetFileSha256"]:
        raise ValueError("Packet changed during verification")
    left_raw, left = read_draft(left_path)
    right_raw, right = read_draft(right_path)
    result = compare(json.loads(packet_raw), left, right)
    result.update({"packetIntegrity": integrity, "leftDraftSha256": INTEGRITY["sha"](left_raw),
                   "rightDraftSha256": INTEGRITY["sha"](right_raw), "identicalDraftBytes": left_raw == right_raw,
                   "buildRecordJsonSha256": INTEGRITY["sha"](INTEGRITY["canonical"](pins)),
                   "comparatorSha256": INTEGRITY["sha"](Path(__file__).read_bytes())})
    with output.open("x", encoding="utf-8", newline="\n") as handle:
        handle.write(json.dumps(result, indent=2, allow_nan=False) + "\n")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("packet_directory", "left_draft", "right_draft", "output"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    result = run(args.packet_directory, args.left_draft, args.right_draft, args.output)
    print(json.dumps({"summary": result["summary"], "labelsVerified": False, "reviewerIndependenceVerified": False}))
