"""Check a local review packet against the committed build record, not its own claims."""
import argparse
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
PINS = ROOT / "docs/benchmarks/ursul-review-2026-12-06.json"


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def read_file(folder, name, limit):
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", name) or name in (".", ".."):
        raise ValueError("Unsafe packet filename")
    path = folder / name
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Missing or linked packet file: {name}")
    # Bound reads even if a file changes between stat and open.
    with path.open("rb") as handle:
        raw = handle.read(limit + 1)
    if len(raw) > limit:
        raise ValueError(f"Oversized packet file: {name}")
    return raw


def verify(folder, pins):
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError("Expected an ordinary packet directory")
    raw = read_file(folder, "packet.json", 2 * 1024 * 1024)
    if sha(raw) != pins["packetFileSha256"]:
        raise ValueError("Packet manifest differs from committed build record")
    packet = json.loads(raw)
    content = {key: value for key, value in packet.items() if key != "packetId"}
    if packet["packetId"] != pins["packetId"] or sha(canonical(content)) != pins["packetId"]:
        raise ValueError("Packet identity differs from committed build record")
    for field in ("auditJsonSha256", "builderSha256", "templateSha256"):
        if packet[field] != pins[field]:
            raise ValueError(f"Changed provenance: {field}")
    viewer = read_file(folder, "index.html", 2 * 1024 * 1024)
    if sha(viewer) != pins["viewerFileSha256"]:
        raise ValueError("Viewer differs from committed build record")
    # The viewer embeds the manifest, so the independently pinned viewer hash
    # also binds the displayed timeline and controls to the recorded version.
    if len(packet["clips"]) != pins["clipCount"] or len(pins["clips"]) != pins["clipCount"]:
        raise ValueError("Clip count differs from committed build record")
    checked, seen, clips = 0, set(), []
    for number, (clip, expected) in enumerate(zip(packet["clips"], pins["clips"])):
        if clip["id"] != f"clip-{number:02}" or clip["id"] != expected["clipId"]:
            raise ValueError("Clip sequence differs from committed build record")
        frames = clip["frames"]
        if len(frames) != expected["frames"] or not frames:
            raise ValueError(f"Frame count differs: {clip['id']}")
        if (frames[0]["ptsSeconds"] != expected["firstPtsSeconds"] or
                frames[-1]["ptsSeconds"] != expected["lastPtsSeconds"]):
            raise ValueError(f"Frame endpoints differ: {clip['id']}")
        for index, frame in enumerate(frames):
            name = frame["file"]
            if frame["index"] != index or name != f"{clip['id']}-frame-{index:03}.jpg" or name in seen:
                raise ValueError("Unsafe or duplicate frame sequence")
            seen.add(name)
            if sha(read_file(folder, name, 2 * 1024 * 1024)) != frame["sha256"]:
                raise ValueError(f"Frame bytes differ: {name}")
            checked += 1
        clips.append({"clipId": clip["id"], "framesChecked": len(frames)})
    if checked != pins["frameCount"]:
        raise ValueError("Total frame count differs from committed build record")
    return {"schemaVersion": 1, "packetId": pins["packetId"], "packetFileSha256": sha(raw),
            "viewerFileSha256": sha(viewer), "clipsChecked": len(clips), "framesChecked": checked,
            "byteIntegrityVerified": True, "labelsVerified": False, "newInference": False,
            "promoted": False, "clips": clips}


def run(folder, output):
    if output.exists():
        raise ValueError("Choose a new output file")
    pins = json.loads(PINS.read_text(encoding="utf-8"))
    result = verify(folder, pins)
    result["buildRecordJsonSha256"] = sha(canonical(pins))
    result["verifierSha256"] = sha(Path(__file__).read_bytes())
    # Exclusive creation preserves existing output even if it appears mid-check.
    with output.open("x", encoding="utf-8", newline="\n") as handle:
        handle.write(json.dumps(result, indent=2) + "\n")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packet_directory", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    result = run(args.packet_directory, args.output)
    print(json.dumps({key: result[key] for key in ("packetId", "clipsChecked", "framesChecked", "byteIntegrityVerified", "labelsVerified")}))
