"""Inventory the public Ursul v2 ZIP index without downloading video payloads."""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import io
import json
from pathlib import Path
import re
import struct
import urllib.request
import zipfile

METADATA_URL = "https://api.figshare.com/v2/articles/28596332"
FILE_URL = "https://ndownloader.figshare.com/files/52990358"
ARCHIVE_BYTES = 2529520868
PUBLISHED_MD5 = "c784167d08f2fa94e3afd36cec758e1f"
MAX_INDEX_BYTES = 4 * 1024 * 1024


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fetch_range(start: int, length: int, opener=urllib.request.urlopen) -> bytes:
    if not (0 <= start < ARCHIVE_BYTES and 0 < length <= MAX_INDEX_BYTES and start + length <= ARCHIVE_BYTES):
        raise ValueError("Invalid bounded archive range")
    request = urllib.request.Request(FILE_URL, headers={"Range": f"bytes={start}-{start + length - 1}"})
    with opener(request, timeout=30) as response:
        expected = f"bytes {start}-{start + length - 1}/{ARCHIVE_BYTES}"
        if response.status != 206 or response.headers.get("Content-Range") != expected:
            raise ValueError("Server did not honor the exact byte range; refusing a full download")
        data = response.read(length + 1)
        if len(data) != length:
            raise ValueError("Incomplete or oversized range response")
        return data


def central_directory_range(end: bytes, archive_size: int) -> tuple[int, int, int]:
    if len(end) != 22:
        raise ValueError("Expected a 22-byte ZIP end record")
    signature, disk, cd_disk, disk_count, count, length, offset, comment = struct.unpack("<4s4H2LH", end)
    if (signature != b"PK\x05\x06" or disk or cd_disk or disk_count != count or comment
            or count in (0, 65535) or offset == 0xFFFFFFFF or length == 0xFFFFFFFF):
        raise ValueError("Unsupported ZIP end record: require single-disk, non-ZIP64, no comment")
    if not (0 < length <= MAX_INDEX_BYTES and 0 <= offset and offset + length == archive_size - 22):
        raise ValueError("Invalid or oversized central directory")
    return offset, length, count


def inventory(entries: list[dict]) -> dict:
    names = [entry["name"] for entry in entries]
    if len(names) != len(set(names)):
        raise ValueError("Duplicate archive entry names")
    subjects: dict[str, Counter] = {}
    clips, excluded = [], []
    for entry in entries:
        name = entry["name"]
        if name.startswith("__MACOSX/") or not name.lower().endswith(".mp4"):
            continue
        match = re.fullmatch(r"VideoDataset/(ADL|Fall)/SBJ_([0-9]+)_LOC([0-9]+)/([^/]+)/([^/]+)\.mp4", name)
        if not match:
            excluded.append({"name": name, "reason": "No subject/location/activity clip path; exclude pending review"})
            continue
        category, subject, location, activity, recording = match.groups()
        row = {**entry, "categoryFromPath": category, "subjectId": subject,
               "locationId": location, "activityId": activity, "recordingId": recording,
               "filenameNeedsReview": ".broken" in recording.lower(),
               "companionMetadataPresent": name.rsplit("/", 1)[0] + "/metadata.json" in names}
        clips.append(row)
        subjects.setdefault(subject, Counter())[category] += 1
    if not clips:
        raise ValueError("No subject-grouped video candidates")
    recordings = [clip["recordingId"] for clip in clips]
    duplicates = sorted(key for key, count in Counter(recordings).items() if count > 1)
    return {
        "archiveEntries": len(entries), "nonResourceForkMp4Entries": len(clips) + len(excluded),
        "subjectGroupedVideoCandidates": len(clips), "categoryCountsFromPaths": dict(Counter(c["categoryFromPath"] for c in clips)),
        "subjectIds": len(subjects), "locationIds": sorted(set(c["locationId"] for c in clips)),
        "subjects": [{"subjectId": key, "ADL": value["ADL"], "Fall": value["Fall"]}
                     for key, value in sorted(subjects.items(), key=lambda item: int(item[0]))],
        "excludedVideos": excluded, "repeatedRecordingIds": duplicates, "clips": clips,
        "filenameReviewCandidates": [c["name"] for c in clips if c["filenameNeedsReview"]],
        "clipsWithoutCompanionMetadata": [c["name"] for c in clips if not c["companionMetadataPresent"]],
    }


def run(output: Path) -> dict:
    if output.exists():
        raise ValueError("Choose a new output directory; existing evidence is never overwritten")
    with urllib.request.urlopen(METADATA_URL, timeout=30) as response:
        metadata_bytes = response.read(1024 * 1024 + 1)
    if len(metadata_bytes) > 1024 * 1024:
        raise ValueError("Metadata exceeds the bounded response size")
    metadata = json.loads(metadata_bytes)
    files = [item for item in metadata["files"] if item["id"] == 52990358]
    if (metadata["id"] != 28596332 or metadata["version"] != 2 or len(files) != 1
            or files[0]["size"] != ARCHIVE_BYTES or files[0]["computed_md5"] != PUBLISHED_MD5
            or files[0]["download_url"] != FILE_URL):
        raise ValueError("Published archive metadata changed; review before updating source pins")
    end = fetch_range(ARCHIVE_BYTES - 22, 22)
    offset, length, expected_count = central_directory_range(end, ARCHIVE_BYTES)
    central = fetch_range(offset, length)
    # ZipFile adjusts the prepended-data offset. Only inspect directory entries;
    # never call read/extract on this index-only buffer.
    with zipfile.ZipFile(io.BytesIO(central + end)) as archive:
        entries = [{"name": f.filename, "bytes": f.file_size, "compressedBytes": f.compress_size,
                    "crc32": f"{f.CRC:08x}"} for f in archive.infolist()]
    if len(entries) != expected_count:
        raise ValueError("Central-directory entry count mismatch")
    result = inventory(entries)
    result.update({"schemaVersion": 1, "source": METADATA_URL, "doi": metadata["doi"],
                   "licenseAsPublished": metadata["license"], "archiveUrl": FILE_URL,
                   "archiveBytesAsPublished": ARCHIVE_BYTES, "archiveMd5AsPublished": PUBLISHED_MD5,
                   "fullArchiveHashVerified": False, "videoPayloadsFetched": 0,
                   "newInference": False, "promoted": False, "annotationContentsInspected": False,
                   "metadataSha256": sha(metadata_bytes), "centralDirectorySha256": sha(central),
                   "endRecordSha256": sha(end), "archiveBytesFetched": len(central) + len(end),
                   "centralDirectoryOffset": offset, "scriptSha256": sha(Path(__file__).read_bytes()),
                   "limitations": ["Path categories and subject IDs are source metadata, not independently verified labels or identities.",
                                   "ZIP CRCs and index hashes do not verify video payloads. No video duration, person count or event interval was measured.",
                                   "No split is frozen and no generalization or field-reliability claim follows from this inventory."]})
    output.mkdir(parents=True, exist_ok=False)
    (output / "publisher-metadata.json").write_bytes(metadata_bytes)
    (output / "central-directory.bin").write_bytes(central)
    (output / "end-record.bin").write_bytes(end)
    (output / "inventory.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    summary = {key: value for key, value in result.items() if key != "clips"}
    (output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New local artifact directory")
    args = parser.parse_args()
    summary = run(args.output)
    print(json.dumps({key: summary[key] for key in ("subjectGroupedVideoCandidates", "categoryCountsFromPaths",
        "subjectIds", "archiveBytesFetched", "videoPayloadsFetched")}))
