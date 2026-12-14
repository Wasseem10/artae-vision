"""Build a local exact-frame review packet from the pinned development videos."""
import argparse
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
REPORT = ROOT / "docs/benchmarks/ursul-video-2026-12-05.json"
TEMPLATE = ROOT / "scripts/templates/ursul-review.html"


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def verified_inputs(media, report):
    paths, names = [], set()
    for row in report["rows"]:
        name = row["localFile"]
        if not re.fullmatch(r"clip-\d{2}\.mp4", name) or name in names:
            raise ValueError("Unsafe or duplicate video filename")
        names.add(name)
        path = media / name
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Missing or linked video: {name}")
        raw = path.read_bytes()
        if len(raw) != row["bytes"] or sha(raw) != row["sha256"]:
            raise ValueError(f"Video differs from committed audit: {name}")
        if not row["decode"]["timingCheckPassed"]:
            raise ValueError(f"Video failed source timing audit: {name}")
        paths.append(path)
    return paths


def render(packet):
    # JSON is data, never HTML: prevent an archive path from closing the script.
    data = canonical(packet).decode().replace("<", "\\u003c")
    return TEMPLATE.read_text(encoding="utf-8").replace("__PACKET_JSON__", data)


def build(media, output):
    import av
    if output.exists():
        raise ValueError("Choose a new output directory")
    report = json.loads(REPORT.read_text())
    paths = verified_inputs(media, report)
    # Validate every input before writing anything. No network or model calls.
    output.mkdir(parents=True, exist_ok=False)
    clips = []
    for number, (row, path) in enumerate(zip(report["rows"], paths)):
        frames = []
        with av.open(str(path), options={"err_detect": "explode"}) as container:
            if len(container.streams.video) != 1:
                raise ValueError("Expected exactly one video stream")
            for index, frame in enumerate(container.decode(container.streams.video[0])):
                if frame.pts is None or frame.is_corrupt:
                    raise ValueError(f"Unusable decoded frame: {path.name}/{index}")
                seconds = float(frame.pts * frame.time_base)
                if frames and seconds <= frames[-1]["ptsSeconds"]:
                    raise ValueError("Non-increasing presentation timestamps")
                filename = f"clip-{number:02}-frame-{index:03}.jpg"
                image = frame.to_image()
                image.thumbnail((960, 540))
                image.save(output / filename, quality=85)
                frames.append({"index": index, "pts": frame.pts, "timeBase": str(frame.time_base),
                               "ptsSeconds": seconds, "file": filename,
                               "sha256": sha((output / filename).read_bytes())})
        if len(frames) != row["decode"]["frames"] or not frames:
            raise ValueError(f"Frame count differs from audit: {path.name}")
        clips.append({"id": f"clip-{number:02}", "archivePath": row["archivePath"],
                      "videoSha256": row["sha256"], "frames": frames})
    content = {"schemaVersion": 1, "purpose": "Development annotation draft; not independent ground truth",
               "auditJsonSha256": sha(canonical(report)), "decoderVersion": av.__version__,
               "builderSha256": sha(Path(__file__).read_bytes()), "templateSha256": sha(TEMPLATE.read_bytes()),
               "clips": clips}
    packet = {**content, "packetId": sha(canonical(content))}
    (output / "packet.json").write_bytes(canonical(packet) + b"\n")
    # Written last: an interrupted extraction does not leave a usable-looking viewer.
    (output / "index.html").write_text(render(packet), encoding="utf-8")
    return {"packetId": packet["packetId"], "clips": len(clips), "frames": sum(len(c["frames"]) for c in clips),
            "labelsVerified": False, "newInference": False, "promoted": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("media", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.media, args.output)))
