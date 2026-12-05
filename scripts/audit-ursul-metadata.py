"""Inspect a deterministic metadata sample; no video download or inference."""
from concurrent.futures import ThreadPoolExecutor
import argparse
import io
import json
from pathlib import Path
import re
import runpy
import struct
import zipfile
import zlib

ROOT = Path(__file__).resolve().parents[1]
inventory = runpy.run_path(str(ROOT / "scripts/inventory-ursul-source.py"))
MAX_MEMBER = 16384
MAX_TEXT_COMPANION = 2 * 1024 * 1024
MAX_VIDEO_SAMPLE = 3 * 1024 * 1024
FIELDS = ("subjectId", "locationId", "actionId", "side", "attempt")


def read_member(info, directory_offset, fetch, *, text_companion=False, video_sample=False):
    """Read only bounded stored/deflated metadata and verify its name/size/CRC."""
    if text_companion and video_sample:
        raise ValueError("Choose exactly one member mode")
    limit = MAX_VIDEO_SAMPLE if video_sample else MAX_TEXT_COMPANION if text_companion else MAX_MEMBER
    suffixes = (".mp4",) if video_sample else (".txt", ".csv") if text_companion else ("/metadata.json",)
    if (not info.filename.endswith(suffixes) or info.flag_bits & 1
            or info.compress_type not in (0, 8) or not 0 < info.file_size <= limit
            or not 0 < info.compress_size <= limit):
        raise ValueError("Unsupported or oversized companion member")
    start = info.header_offset + directory_offset
    header = fetch(start, 30)
    if len(header) != 30:
        raise ValueError("Incomplete local header")
    signature, version, flags, method, time, date, crc, compressed, size, name_length, extra_length = struct.unpack("<4s5H3L2H", header)
    if (signature != b"PK\x03\x04" or flags != info.flag_bits or method != info.compress_type
            or not 0 < name_length <= 4096 or name_length + extra_length > 4096):
        raise ValueError("Local header differs from the index or exceeds limits")
    if not flags & 8 and (crc, compressed, size) != (info.CRC, info.compress_size, info.file_size):
        raise ValueError("Local header sizes or CRC differ from the index")
    tail = fetch(start + 30, name_length + extra_length + info.compress_size)
    if len(tail) != name_length + extra_length + info.compress_size:
        raise ValueError("Incomplete member response")
    name = tail[:name_length].decode("utf-8" if flags & 0x800 else "cp437")
    if name != info.filename:
        raise ValueError("Local member name differs from the index")
    payload = tail[name_length + extra_length:]
    if method == 8:
        decoder = zlib.decompressobj(-15)
        data = decoder.decompress(payload, limit + 1)
        if not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
            raise ValueError("Invalid or oversized deflate stream")
    else:
        data = payload
    if len(data) != info.file_size or len(data) > limit or zlib.crc32(data) != info.CRC:
        raise ValueError("Metadata size or CRC mismatch")
    return data, len(header) + len(tail)


def select_metadata(clips):
    # One lexically first clip for every source subject/category pair, plus
    # filename warnings. Selection uses no inference result or video appearance.
    groups, selected = set(), set()
    for clip in sorted(clips, key=lambda row: row["name"]):
        group = clip["subjectId"], clip["categoryFromPath"]
        if group not in groups or clip["filenameNeedsReview"]:
            selected.add(clip["name"].rsplit("/", 1)[0] + "/metadata.json")
        groups.add(group)
    return sorted(selected)


def describe(name, raw):
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("Metadata must be an object")
    match = re.fullmatch(r"VideoDataset/(ADL|Fall)/SBJ_([0-9]+)_LOC([0-9]+)/ACT([0-9]+)_([A-Z]+)_([0-9]+)/metadata.json", name)
    if not match:
        raise ValueError("Unsupported metadata path")
    category, subject, location, action, side, attempt = match.groups()
    expected = dict(zip(FIELDS, [int(subject), int(location), int(action), side, int(attempt)]))
    disagreements = [key for key in FIELDS if type(data.get(key)) is not type(expected[key]) or data.get(key) != expected[key]]
    return {"name": name, "categoryFromPath": category, "sha256": inventory["sha"](raw),
            "keys": sorted(data), "pathFields": expected,
            "metadataFields": {key: data.get(key) for key in FIELDS}, "disagreements": disagreements,
            "additionalKeys": sorted(set(data) - set(FIELDS))}


def run(cache, output):
    if output.exists():
        raise ValueError("Choose a new output directory")
    pins = json.loads((ROOT / "docs/benchmarks/ursul-source-inventory-2026-11-29.json").read_text())
    central = (cache / "central-directory.bin").read_bytes()
    end = (cache / "end-record.bin").read_bytes()
    if inventory["sha"](central) != pins["centralDirectorySha256"] or inventory["sha"](end) != pins["endRecordSha256"]:
        raise ValueError("Cached archive index differs from the committed source pins")
    offset, length, count = inventory["central_directory_range"](end, pins["archiveBytesAsPublished"])
    if len(central) != length or offset != pins["centralDirectoryOffset"]:
        raise ValueError("Cached index geometry differs from the source pins")
    with zipfile.ZipFile(io.BytesIO(central + end)) as archive:
        infos = archive.infolist()
    if len(infos) != count or len({f.filename for f in infos}) != count:
        raise ValueError("Invalid index coverage")
    clips = inventory["inventory"]([{"name": f.filename} for f in infos])["clips"]
    by_name = {f.filename: f for f in infos}
    selected = select_metadata(clips)
    def fetch(name):
        raw, transferred = read_member(by_name[name], offset, inventory["fetch_range"])
        return describe(name, raw), raw, transferred
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(fetch, selected))
    rows = [row for row, _, _ in results]
    report = {"schemaVersion": 1, "purpose": "Deterministic companion-metadata sample, not an annotation audit of all clips",
              "selection": "Lexical first path per subject/category plus filename-review candidates; no model output used",
              "archiveUrl": inventory["FILE_URL"], "centralDirectorySha256": pins["centralDirectorySha256"],
              "scriptSha256": inventory["sha"](Path(__file__).read_bytes()),
              "rangeReaderSha256": inventory["sha"]((ROOT / "scripts/inventory-ursul-source.py").read_bytes()),
              "metadataFilesInspected": len(rows), "archiveBytesFetched": sum(n for _, _, n in results),
              "filesWithPathDisagreements": sum(bool(row["disagreements"]) for row in rows),
              "filesWithAdditionalKeys": sum(bool(row["additionalKeys"]) for row in rows),
              "videoPayloadsFetched": 0, "newInference": False, "promoted": False,
              "fullArchiveHashVerified": False, "rows": rows,
              "limitations": ["Only this deterministic sample was inspected; other metadata and text/CSV companions remain unexamined.",
                              "Matching path fields do not verify actions, timed intervals, person identity or negative exposure.",
                              "No video was decoded and no evaluation split or accuracy result was produced."]}
    output.mkdir(parents=True, exist_ok=False)
    for index, (_, raw, _) in enumerate(results):
        (output / f"metadata-{index:02}.json").write_bytes(raw)
    (output / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return {key: report[key] for key in ("metadataFilesInspected", "archiveBytesFetched", "filesWithPathDisagreements", "filesWithAdditionalKeys")}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path, help="Verified inventory artifact directory")
    parser.add_argument("output", type=Path, help="New local artifact directory")
    args = parser.parse_args()
    print(json.dumps(run(args.cache, args.output)))
