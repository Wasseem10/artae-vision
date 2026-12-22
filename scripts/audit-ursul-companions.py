"""Inspect text/CSV structure for the previously selected metadata folders."""
from concurrent.futures import ThreadPoolExecutor
import argparse
import csv
import io
import json
from pathlib import Path
import runpy
import zipfile

ROOT = Path(__file__).resolve().parents[1]
reader = runpy.run_path(str(ROOT / "scripts/audit-ursul-metadata.py"))
source = reader["inventory"]
CSV_FIELDS = ["AccX_filtered_i", "AccY_filtered_i", "AccZ_filtered_i", "Corrected_AccZ_i", "Acc_magnitude_i"]


def inspect_table(name, raw):
    text = raw.decode("utf-8-sig")  # Do not silently replace invalid byte sequences.
    rows = [row for row in csv.reader(io.StringIO(text, newline=None), delimiter="\t" if name.endswith(".txt") else ",") if any(cell.strip() for cell in row)]
    if not rows or not rows[0] or len(set(rows[0])) != len(rows[0]):
        raise ValueError("Missing or duplicate column names")
    header, data = rows[0], rows[1:]
    sensor = (len(header) == 14 and header[:5] == ["time", "DeviceName", "AccX(g)", "AccY(g)", "AccZ(g)"]
              and all(header[i].startswith(prefix) for i, prefix in enumerate(
                  ["AsX(", "AsY(", "AsZ(", "AngleX(", "AngleY(", "AngleZ(", "Temperature(", "Version(", "Battery level("], 5)))
    kind = "filtered_acceleration_columns" if header == CSV_FIELDS else "sensor_log_columns" if sensor else "unrecognized"
    times = [row[0] for row in data if len(row) == len(header) and row[0]] if sensor else []
    return {"name": name, "sha256": source["sha"](raw), "columns": header, "rows": len(data),
            "rowsWithWrongWidth": sum(len(row) != len(header) for row in data),
            "schemaKind": kind, "headerContainsReplacementCharacter": "\ufffd" in "".join(header),
            "repeatedTimeStrings": len(times) - len(set(times)) if sensor else None}


def pair_companions(names, metadata_name):
    parent = metadata_name.rsplit("/", 1)[0] + "/"
    children = sorted(name for name in names if name.startswith(parent) and "/" not in name[len(parent):])
    text = [name for name in children if name.endswith(".txt")]
    video = [name for name in children if name.endswith(".mp4")]
    if len(text) != 1 or len(video) != 1:
        raise ValueError("Ambiguous or missing companion files; do not guess a pairing")
    category = metadata_name.split("/")[1]
    csv_name = f"VideoDataset/{category}/all_csvs/{Path(text[0]).stem}.csv"
    if csv_name not in names:
        raise ValueError("No CSV with the text-file stem")
    return {"metadata": metadata_name, "video": video[0], "text": text[0], "csv": csv_name,
            "videoAndTextStemsMatch": Path(video[0]).stem == Path(text[0]).stem,
            "temporalAlignmentVerified": False}


def run(cache, output):
    if output.exists():
        raise ValueError("Choose a new output directory")
    pins = json.loads((ROOT / "docs/benchmarks/ursul-source-inventory-2026-11-29.json").read_text())
    sample_path = ROOT / "docs/benchmarks/ursul-metadata-2026-12-02.json"
    sample = json.loads(sample_path.read_text())
    central, end = (cache / "central-directory.bin").read_bytes(), (cache / "end-record.bin").read_bytes()
    if source["sha"](central) != pins["centralDirectorySha256"] or source["sha"](end) != pins["endRecordSha256"]:
        raise ValueError("Changed cached index")
    with zipfile.ZipFile(io.BytesIO(central + end)) as archive:
        infos = {info.filename: info for info in archive.infolist()}
    pairs = [pair_companions(infos, row["name"]) for row in sample["rows"]]
    selected = sorted({pair[key] for pair in pairs for key in ("text", "csv")})
    def fetch(name):
        raw, transferred = reader["read_member"](infos[name], pins["centralDirectoryOffset"], source["fetch_range"], text_companion=True)
        return inspect_table(name, raw), raw, transferred
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(fetch, selected))
    report = {"schemaVersion": 1, "purpose": "Companion schema audit of the frozen 43-folder metadata sample",
              "sampleManifestJsonSha256": source["sha"](json.dumps(sample, sort_keys=True, separators=(",", ":")).encode()),
              "centralDirectorySha256": pins["centralDirectorySha256"], "archiveUrl": source["FILE_URL"],
              "sourceSha256": {path.name: source["sha"](path.read_bytes()) for path in
                  [Path(__file__), ROOT / "scripts/audit-ursul-metadata.py", ROOT / "scripts/inventory-ursul-source.py"]},
              "filesInspected": len(results), "archiveBytesFetched": sum(n for _, _, n in results),
              "videoPayloadsFetched": 0, "newInference": False, "promoted": False,
              "fullArchiveHashVerified": False, "pairs": pairs, "tables": [row for row, _, _ in results],
              "limitations": ["This sample does not establish what every companion or other annotation source contains.",
                              "Sensor timestamps and matching filenames are not verified video alignment or fall event intervals.",
                              "No video decoding, duration, person count, negative exposure, split or accuracy result is supplied."]}
    output.mkdir(parents=True, exist_ok=False)
    for i, (row, raw, _) in enumerate(results):
        (output / f"companion-{i:02}{Path(row['name']).suffix}").write_bytes(raw)
    (output / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return {"filesInspected": len(results), "archiveBytesFetched": report["archiveBytesFetched"],
            "schemaCounts": {kind: sum(row["schemaKind"] == kind for row, _, _ in results)
                for kind in ("sensor_log_columns", "filtered_acceleration_columns", "unrecognized")},
            "differentVideoTextStems": sum(not pair["videoAndTextStemsMatch"] for pair in pairs)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    print(json.dumps(run(args.cache, args.output)))
