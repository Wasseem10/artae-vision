"""Fetch and fully decode the fixed development sample; no detector inference."""
from concurrent.futures import ThreadPoolExecutor
import argparse
import io
import json
from pathlib import Path
import runpy
import zipfile

ROOT = Path(__file__).resolve().parents[1]
reader = runpy.run_path(str(ROOT / "scripts/audit-ursul-metadata.py"))
source = reader["inventory"]


def clock_summary(times):
    valid = [value for value in times if value is not None]
    # Never bridge missing timestamps to manufacture a consecutive delta.
    deltas = [b - a for a, b in zip(times, times[1:]) if a is not None and b is not None]
    return {"frames": len(times), "missingPts": len(times) - len(valid),
            "firstPtsSeconds": valid[0] if valid else None, "lastPtsSeconds": valid[-1] if valid else None,
            "nonIncreasingPts": sum(delta <= 0 for delta in deltas),
            "minimumConsecutiveDeltaSeconds": min(deltas) if deltas else None,
            "maximumConsecutiveDeltaSeconds": max(deltas) if deltas else None}


def decode(path):
    import av
    times, shapes, corrupt = [], set(), 0
    result = {"status": "decode_failed", "error": None}
    try:
        with av.open(str(path), options={"err_detect": "explode"}) as container:
            if len(container.streams.video) != 1:
                raise ValueError("Expected one video stream")
            stream = container.streams.video[0]
            result.update({"codec": stream.codec_context.name, "declaredFrames": stream.frames,
                           "streamTimeBase": str(stream.time_base),
                           "declaredDurationSeconds": float(stream.duration * stream.time_base) if stream.duration is not None else None})
            for frame in container.decode(stream):
                times.append(float(frame.pts * frame.time_base) if frame.pts is not None else None)
                shapes.add((frame.width, frame.height))
                corrupt += int(frame.is_corrupt)
            result["status"] = "decoded_to_end"
    except Exception as error:
        result["error"] = str(error).replace(str(path), path.name)[:1000]
    result.update(clock_summary(times))
    result["corruptFrames"] = corrupt
    result["dimensions"] = sorted([list(shape) for shape in shapes])
    result["declaredFrameCountMatches"] = (len(times) == result["declaredFrames"] if result.get("declaredFrames", 0) > 0 else None)
    result["timingCheckPassed"] = (result["status"] == "decoded_to_end" and bool(times) and
                                   not result["missingPts"] and not result["nonIncreasingPts"] and
                                   corrupt == 0 and result["declaredFrameCountMatches"] is not False)
    return result


def run(cache, output):
    import av
    if output.exists():
        raise ValueError("Choose a new output directory")
    pins = json.loads((ROOT / "docs/benchmarks/ursul-source-inventory-2026-11-29.json").read_text())
    sample_path = ROOT / "docs/benchmarks/ursul-companions-2026-12-03.json"
    sample = json.loads(sample_path.read_text())
    central, end = (cache / "central-directory.bin").read_bytes(), (cache / "end-record.bin").read_bytes()
    if source["sha"](central) != pins["centralDirectorySha256"] or source["sha"](end) != pins["endRecordSha256"]:
        raise ValueError("Changed cached index")
    with zipfile.ZipFile(io.BytesIO(central + end)) as archive:
        infos = {info.filename: info for info in archive.infolist()}
    selected = sorted({pair["video"] for pair in sample["pairs"]})
    if len(selected) != 43:
        raise ValueError("Development sample changed; review selection before fetching")
    def fetch(name):
        raw, transferred = reader["read_member"](infos[name], pins["centralDirectoryOffset"], source["fetch_range"], video_sample=True)
        return name, raw, transferred
    # Each payload must pass the recorded ZIP CRC before any media is decoded.
    with ThreadPoolExecutor(max_workers=4) as pool:
        payloads = list(pool.map(fetch, selected))
    output.mkdir(parents=True, exist_ok=False)
    rows = []
    for index, (name, raw, transferred) in enumerate(payloads):
        local = output / f"clip-{index:02}.mp4"
        local.write_bytes(raw)
        rows.append({"archivePath": name, "localFile": local.name, "sha256": source["sha"](raw),
                     "bytes": len(raw), "archiveBytesFetched": transferred, "crc32": f"{infos[name].CRC:08x}",
                     "categoryFromPath": name.split("/")[1], "decode": decode(local)})
    result = {"schemaVersion": 1, "purpose": "Development video payload and decoder-clock audit, not fall detection evaluation",
              "sampleJsonSha256": source["sha"](json.dumps(sample, sort_keys=True, separators=(",", ":")).encode()),
              "centralDirectorySha256": pins["centralDirectorySha256"], "archiveUrl": source["FILE_URL"],
              "sourceSha256": {path.name: source["sha"](path.read_bytes()) for path in
                  [Path(__file__), ROOT / "scripts/audit-ursul-metadata.py", ROOT / "scripts/inventory-ursul-source.py"]},
              "decoder": {"pyav": av.__version__, "libraries": av.library_versions},
              "videoPayloadsFetched": len(rows), "archiveBytesFetched": sum(row["archiveBytesFetched"] for row in rows),
              "decodedToEnd": sum(row["decode"]["status"] == "decoded_to_end" for row in rows),
              "timingChecksPassed": sum(row["decode"]["timingCheckPassed"] for row in rows),
              "newInference": False, "promoted": False, "fullArchiveHashVerified": False,
              "limitations": ["Source path categories are not independently verified action labels or event intervals.",
                              "Decoder PTS checks do not verify browser playback, sensor alignment, person count or negative exposure.",
                              "This selected development sample is not a frozen independent evaluation; no detector ran."], "rows": rows}
    (output / "report.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    return {key: result[key] for key in ("videoPayloadsFetched", "archiveBytesFetched", "decodedToEnd", "timingChecksPassed")}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    print(json.dumps(run(args.cache, args.output)))
